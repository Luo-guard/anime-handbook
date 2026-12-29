from __future__ import annotations

from pathlib import Path
from typing import Any
from http.server import ThreadingHTTPServer
import hashlib
import os
import sys
import threading
import urllib.request
import webbrowser
from .concurrency import ReadWriteGate
from .observability import configure_logging, close_logging, record_failure
from .assets import run_housekeeping
from .common import (DATA_ROOT, DEFAULT_DATA_ROOT, HOST, PORT, migrate_legacy_backgrounds, path_identity)
from .database import HandbookDB
from .metadata import SyncService
from .related import AgeRelatedService
from .profiles import ProfileManager
from .sharing import SharingService
from .webdav import WebDAVSyncService
from .control import DesktopHTTPServer

PROFILE_GATE = ReadWriteGate()
PROFILES = ProfileManager()
DATABASE = HandbookDB(PROFILES.database_path())
SYNC = SyncService(DATABASE)
AGE = AgeRelatedService(DATABASE, SYNC)
SHARING = SharingService(PROFILES)
WEBDAV = WebDAVSyncService(PROFILES)

def activate_profile(profile_id: str) -> dict[str, Any]:
    """Switch the in-process data services to the selected local profile."""
    global DATABASE, SYNC, AGE
    with PROFILE_GATE.write():
        # Build first; a failed initialization must not partially switch globals.
        new_database = HandbookDB(PROFILES.database_path(profile_id))
        new_sync = SyncService(new_database)
        new_age = AgeRelatedService(new_database, new_sync)
        profile = PROFILES.activate(profile_id)
        DATABASE, SYNC, AGE = new_database, new_sync, new_age
        return profile


def service_snapshot():
    return {"database": DATABASE, "sync": SYNC, "age": AGE}


def active_profile_write_issue(*, bind_unbound: bool = True) -> str | None:
    """Return a friendly reason when this computer must not edit the profile.

    A shared snapshot deliberately has no local Kazumi binding, so it is always
    read-only.  Local profiles may write only when their saved Kazumi file is
    the same file discovered on this computer.  This check lives on the server
    side so a stale browser UI cannot bypass it.
    """
    profile = PROFILES.profile()
    if bool(profile.get("shared")):
        return "这是好友共享账号，只能查看；请切换回绑定本机 Kazumi 的账号后再修改。"
    local_kazumi = SyncService.find_kazumi_database()
    if local_kazumi is None:
        return None if not profile.get("kazumi_path") else "已绑定的 Kazumi 数据库暂不可用。"
    bound = str(profile.get("kazumi_path") or "").strip()
    if not bound:
        if bind_unbound:
            PROFILES.update(str(profile["id"]), kazumi_path=str(local_kazumi))
            return None
        return "当前账号尚未绑定 Kazumi 数据库，不能修改。"
    if path_identity(bound) != path_identity(local_kazumi):
        return "当前账号绑定的 Kazumi 路径与本机不一致，不能修改。"
    return None


def require_active_profile_write_access(*, bind_unbound: bool = True) -> None:
    issue = active_profile_write_issue(bind_unbound=bind_unbound)
    if issue:
        raise PermissionError(issue)


# 进程内只保留一份引用：互斥量句柄一释放，别的进程就能拿到。
_INSTANCE_LOCK: Any = None
_MUTEX_NAME = "Local\\AnimeHandbook.SingleInstance"


def _instance_names(isolated: bool, root: Path, port: int) -> tuple[str, ...]:
    # Different ports must never write to the same database. Keep the original
    # primary mutex for compatibility with already running desktop releases.
    path_key = hashlib.sha256(os.path.normcase(str(root.resolve())).encode()).hexdigest()
    shared = (f"{_MUTEX_NAME}.port.{port}", f"{_MUTEX_NAME}.data.{path_key}")
    return shared if isolated and port != 43127 else (_MUTEX_NAME, *shared)


def acquire_single_instance(*, isolated: bool = False) -> bool:
    """抢一个进程级互斥量，保证同时只有一个实例在跑。

    Windows 的 SO_REUSEADDR 允许两个进程绑同一个端口，健康检查又是「先查后用」，
    两次启动撞在一起时两边都会绑上，请求被随机分到不同进程——设置改了「没生效」、
    这边判失败那边还在下，都是这么来的。

    用命名互斥量而不是锁文件：文件锁要求先 truncate 再写 pid，而截断会把刚锁上的
    区间释放掉（实测两个进程都能拿到锁），互斥量没这个问题，进程退出也会自动释放。
    """
    global _INSTANCE_LOCK
    if _INSTANCE_LOCK is not None:
        return True
    if os.name == "nt":
        import ctypes

        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
        handles = []
        for name in _instance_names(isolated, DATA_ROOT, PORT):
            ctypes.set_last_error(0)
            handle = kernel32.CreateMutexW(None, False, name)
            if handle:
                handles.append(handle)
            if not handle or ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
                for opened in handles:
                    kernel32.CloseHandle(opened)
                return False
        _INSTANCE_LOCK = handles
        return True
    # 非 Windows：退回文件锁（flock 在进程退出时同样自动释放）。
    path = Path(DATA_ROOT) / ".instance.lock"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(path, "a+b")
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    _INSTANCE_LOCK = handle
    return True


def server_is_running() -> bool:
    try:
        with urllib.request.urlopen(
            f"http://{HOST}:{PORT}/api/health", timeout=1
        ) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def should_open_browser(
    argv: list[str] | None = None,
    environ: dict[str, str] | None = None,
) -> bool:
    """Decide whether launching should also open a browser window.

    A scratch instance (tests, screenshots, diagnosing a copy of the data) must
    never steal focus or cover whatever the person is looking at.  Such runs are
    recognisable by ``ANIME_HANDBOOK_DATA_DIR``: the launcher never sets it, so
    normal double-click startup still opens the handbook.  ``--browser`` forces
    the window back for anyone using a custom data directory on purpose.
    """
    args = list(sys.argv[1:] if argv is None else argv)
    env = os.environ if environ is None else environ
    if "--browser" in args:
        return True
    if "--no-browser" in args:
        return False
    if str(env.get("ANIME_HANDBOOK_NO_BROWSER") or "").strip().lower() in {"1", "true", "yes", "on"}:
        return False
    if str(env.get("ANIME_HANDBOOK_DATA_DIR") or "").strip():
        return False
    return True


def _startup_repairs(database: HandbookDB, sync: SyncService) -> None:
    """Repair legacy rows and sweep assets *after* the window is already open.

    These steps used to run before the port was bound.  The episode-key repair
    calls Bangumi for every mismatch, so a slow or offline network left the
    launcher on a blank screen for tens of seconds.  None of it is needed to
    render the first page; when it finishes we bump the revision so the page
    reloads the collection exactly once.
    """
    try:
        migrate_legacy_backgrounds()
    except Exception as error:
        record_failure("startup_repair", error)
    try:
        database.recover_progress_from_watch_events(
            [int(item["id"]) for item in database.list_anime()]
        )
    except Exception as error:
        record_failure("startup_repair", error)
    try:
        sync.repair_legacy_watch_episode_keys()
    except Exception as error:
        record_failure("startup_repair", error)
    try:
        accounts = {str(profile.get("id") or "") for profile in PROFILES.list_profiles()}
        accounts.add("local")
        accounts.discard("")
        run_housekeeping(
            database,
            database.get_settings(),
            accounts,
            profile_paths={account: PROFILES.database_path(account) for account in accounts},
            backup_root=DATA_ROOT / "backups",
        )
    except Exception as error:
        record_failure("startup_repair", error)
    try:
        database._touch_revision()
    except Exception as error:
        record_failure("startup_repair", error)


def quick_record_binding(settings):
    """取「快速写记录」当前绑定的第一个按键；关掉开关就当没绑定。"""
    shortcuts = settings.get("keyboard_shortcuts") or {}
    if shortcuts.get("enabled") is False:
        return ""
    binding = (shortcuts.get("bindings") or {}).get("quick_record") or {}
    if binding.get("enabled") is False:
        return ""
    keys = binding.get("keys") or ["Ctrl+Shift+Enter"]
    return keys[0] if keys else ""


def trigger_quick_record() -> bool:
    """全局快捷键 / 页面里的入口：一律弹独立的「写记录」窗口。

    以前页面开着就复用页面内的弹窗，用户看到的其实是浏览器里的一个对话框；
    现在统一走 Qt 无边框窗口（重复触发只会把已有窗口叫到前面）。
    """
    from .global_hotkey import open_quick_record_window

    # 用 127.0.0.1 而不是 localhost：服务只监听 IPv4，localhost 有些环境先解析到 ::1 会连不上
    return open_quick_record_window(f"http://127.0.0.1:{PORT}/?window=quick&chrome=qt#quick-record")


def refresh_hotkey_scope() -> None:
    """按设置登记 / 撤销全局快捷键。设置页保存后会重新调用。"""
    from .global_hotkey import SERVICE
    try:
        settings = DATABASE.get_settings()
    except Exception as error:
        record_failure("hotkey_settings", error)
        return
    key = quick_record_binding(settings) if str(settings.get("hotkey_scope") or "app") == "global" else ""
    if not key:
        SERVICE.stop()
        return
    SERVICE.start(key, trigger_quick_record)


def set_collection_status(anime_id: int, status: int) -> dict[str, Any]:
    """手机端改收藏状态：和电脑上点「换收藏夹」走同一条路（写库 + 排队回写 Kazumi）。

    只写 handbook 的库不够——下次从 Kazumi 导入会把状态覆盖回去，
    所以必须经过 change_collection_status / save_collection，它们会顺带写 kazumi_outbox。
    """
    from .collection import save_collection

    database = DATABASE
    if database.get_settings().get("kazumi_read_only"):
        raise PermissionError("已开启只读 Kazumi 数据，先到设置里关闭后再改收藏")
    anime = database.change_collection_status(anime_id, status)
    if anime is None:
        # 本机还没有这条番（手机「找番」刚加的）：先从 Bangumi 取条目再入库。
        subject = SYNC.fetch_bgm(anime_id)
        if int(subject.get("id") or 0) != anime_id:
            raise ValueError("资料来源返回的番剧编号不一致")
        with database.transaction():
            anime = save_collection(database, subject, status)
            if anime.get("episode_count") is None:
                rating = subject.get("rating") or {}
                database.update_bgm_metadata(
                    anime_id,
                    episode_count=int(subject.get("total_episodes") or subject.get("eps") or 0),
                    rating_score=rating.get("score"),
                    rating_rank=rating.get("rank"),
                    rating_total=rating.get("total"),
                    rating_synced=True,
                )
    return {"anime": anime}


_AS_SERVICE = None
_AS_CALENDAR = None


def schedule_week(week: str = "") -> dict[str, Any]:
    """给手机用的精简周表：只要「周几 / 几点 / 番名 / 是否在追」，不带简介等富文本。

    一周原始数据 200 KB 上下，精简后 20 KB 左右，手机端才缓存得下整季。
    """
    global _AS_CALENDAR
    from .animeschedule import AnimeScheduleService
    from .as_calendar import ASCalendar

    # 复用同一个 service/calendar：每次新建会各起一套刷新线程和缓存，手机连点几下就打架。
    global _AS_SERVICE
    if _AS_SERVICE is None:
        _AS_SERVICE = AnimeScheduleService(DATABASE.asset_root / "animeschedule")
        _AS_CALENDAR = ASCalendar(_AS_SERVICE)
    service = _AS_SERVICE
    document = _AS_CALENDAR.get("", week=str(week or ""))
    # 关键：把「这条番在不在我的收藏里」贴上去，手机端才知道哪些要标「在追」。
    from schedule import attach_collection
    document = attach_collection(document, DATABASE.list_anime())
    raw_items = document.get("items") or []
    buckets: dict[int, list[dict[str, Any]]] = {day: [] for day in range(1, 8)}
    for row in raw_items:
        try:
            day = int(row.get("bj_weekday") or row.get("weekday") or 0)
        except (TypeError, ValueError):
            continue
        if day not in buckets:
            continue
        title = str(row.get("title") or "").strip()
        if not title:
            continue
        buckets[day].append({
            "t": str(row.get("bj_time") or ""),
            "title": title,
            "bgm": int(row["local_id"]) if str(row.get("local_id") or "").isdigit() else None,
            "mine": int(row.get("collection_type") or 0),
            "delayed": bool(row.get("delayed")),
        })
    for rows in buckets.values():
        rows.sort(key=lambda item: (item["t"] or "99:99", item["title"]))
    monday = str(document.get("week_monday") or "")
    days = []
    for day in range(1, 8):
        date = ""
        if monday:
            try:
                from datetime import date as _date, timedelta as _delta
                base = _date.fromisoformat(monday)
                date = (base + _delta(days=day - 1)).isoformat()
            except ValueError:
                date = ""
        days.append({"day": day, "date": date, "items": buckets[day]})
    return {
        "week": str(document.get("week") or ""),
        "monday": monday,
        "fetched_at": document.get("fetched_at") or 0,
        "total": sum(len(rows) for rows in buckets.values()),
        "days": days,
    }


def main(*, open_browser: bool = True) -> None:
    configure_logging(DATA_ROOT)
    # 给浏览器用 localhost 而不是 127.0.0.1：Edge 157 起禁止扩展往 IP 字面量源注入脚本，
    # 超分扩展（NijiLucid 等）在 127.0.0.1 上会被判 "Blocked"，换域名即可正常注入。
    # 监听地址仍是 HOST，两个域名指向同一台本机服务。
    url = f"http://localhost:{PORT}"
    # ANIME_HANDBOOK_SANDBOX=1：测试/临时实例开关。复制正式数据做验证时，
    # 复制出来的待写回队列和坚果云凭据会把测试改动写进真实的 Kazumi 与云端，
    # 所以沙箱里既不写回 Kazumi，也不做 WebDAV 自动同步。
    sandbox = os.environ.get("ANIME_HANDBOOK_SANDBOX") == "1"
    data_root, default_root = DATA_ROOT.resolve(), DEFAULT_DATA_ROOT.resolve()
    isolated = sandbox and not data_root.is_relative_to(default_root) and not default_root.is_relative_to(data_root)
    if isolated:
        from . import offline_config
        paths = offline_config.resolved(offline_config.load(DATA_ROOT))
        isolated = all(Path(path).resolve().is_relative_to(data_root) for path in paths.values())
    if not acquire_single_instance(isolated=isolated) or server_is_running():
        if open_browser:
            webbrowser.open(url)
        close_logging()
        return
    server = DesktopHTTPServer((HOST, PORT), busy=lambda: bool(SYNC.status.get("running")), isolated_regression=isolated)
    from .kazumi_writeback import start_worker
    writeback_stop = threading.Event()
    if not sandbox:
        start_worker(writeback_stop)
    # An isolated regression server must not resume downloads or advertise
    # a temporary library to phones on the same LAN.
    offline_stop = threading.Event()
    if not isolated:
        from .offline_service import start_background_worker as start_offline_worker
        offline_stop = start_offline_worker(lambda: DATABASE)
        # 手机看图：另开一个只读端口监听局域网，主服务仍然只听 127.0.0.1。
        try:
            from . import mobile_gallery

            from . import mobile_library

            mobile_gallery.apply(
                str(DATABASE.get_settings().get("mobile_gallery_mode") or "lan"),
                lambda: str(DATABASE.asset_root),
                video_provider=lambda: mobile_library.library(DATABASE),
                video_file=lambda file_id: mobile_library.file_entry(DATABASE, file_id),
                # 手机远程触发同步：只是「替你点了下同步按钮」，冲突仍要回电脑处理。
                sync_provider=lambda: WEBDAV.sync(DATABASE),
                sync_status=lambda: WEBDAV.status(),
                set_status=set_collection_status,
                schedule_week=schedule_week,
            )
            # 局域网里每 3 秒喊一声，手机 App 打开时能自己找到电脑，不用手填地址。
            mobile_gallery.start_beacon(lambda: str(DATABASE.asset_root))
        except Exception:  # noqa: BLE001 - 端口被占/没有网卡时不该影响主程序启动
            pass
    SYNC.start_background()
    SHARING.start_resident_refresh()
    if not sandbox:
        WEBDAV.start_background(lambda: DATABASE, profile_gate=PROFILE_GATE)
    else:
        print("沙箱模式：Kazumi 写回与 WebDAV 自动同步已禁用（ANIME_HANDBOOK_SANDBOX=1）")
    # 全局快捷键要抢用户的一个组合键，沙箱里不登记，免得测试实例把正式实例的键顶掉。
    if not sandbox:
        refresh_hotkey_scope()
    # The window must come up first; repairs and asset sweeps run behind it.
    threading.Thread(
        target=_startup_repairs,
        args=(DATABASE, SYNC),
        name="handbook-startup-repairs",
        daemon=True,
    ).start()
    if open_browser:
        threading.Timer(0.35, lambda: webbrowser.open(url)).start()
    print(f"动漫手账已启动：{url}")
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        writeback_stop.set()
        offline_stop.set()
        try:
            from .global_hotkey import SERVICE as _hotkey_service
            _hotkey_service.stop()
        except Exception:
            pass
        # Stop periodic writers before waiting for outstanding requests/tasks.
        WEBDAV._stop.set()
        WEBDAV._wake.set()
        SHARING._stop.set()
        server.server_close()
        try:
            from . import mobile_gallery as _mobile_gallery
            _mobile_gallery.stop()
            _mobile_gallery.stop_beacon()
        except Exception:  # noqa: BLE001
            pass
        if WEBDAV._thread:
            WEBDAV._thread.join()
        if SHARING._thread:
            SHARING._thread.join()
        with SYNC._lock:
            pass
        close_logging()


