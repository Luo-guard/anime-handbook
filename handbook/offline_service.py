"""离线下载的业务编排：搜索 → 提交 → 同步进度 → 删除。

这一层只做「把几个零件接起来」，不解析 HTML、不碰 UI。所有对外方法都返回
可以直接塞进 JSON 的结构，错误统一抛 ``OfflineError``，由 HTTP 层翻译成
中文提示。
"""
from __future__ import annotations

import hashlib
import os
import json
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path, PureWindowsPath
import re
from typing import Any

from . import media as media_tools
from . import follow_policy as fp
from .builtin_bt import Builtin
from . import mikan, offline_config, offline_tasks as tasks, web_download
from .torrent_meta import TorrentMetaError, torrent_infohash, torrent_name
from .offline import ACTIVE_STATUSES, OfflineStore
from .subscription_match import SubscriptionMatch
from .common import now_iso
from .qbittorrent import QBError, Client, normalise_base


class OfflineError(RuntimeError):
    """离线功能里的可读错误；消息直接给用户看。"""


class ArchiveAlreadyInLibrary(OfflineError):
    """这一集已经在媒体库里了。

    归档前的「别重复写」守卫会碰到它：文件行可能挂在别的任务号下（重下、换种子），
    这时正确的结果是「本任务也完成」，不是失败——以前这里抛普通错误，被当成
    归档失败自动重试 5 次，媒体库里明明能播，界面却挂着「1 集失败」。
    """

    def __init__(
        self, message: str, *, file_id: int = 0, file_path: str = "", owner_media_id: int = 0,
    ) -> None:
        super().__init__(message)
        self.file_id = int(file_id or 0)
        self.file_path = str(file_path or "")
        self.owner_media_id = int(owner_media_id or 0)


# qB 的状态名不少，这里只关心它对「进度」的意义。
_DONE_STATES = {
    "uploading",
    "stalledUP",
    "queuedUP",
    "pausedUP",
    "forcedUP",
    "checkingUP",
}
_ERROR_STATES = {"error", "missingFiles"}
_BUSY_STATES = {"moving", "checkingResumeData"}
# qB 4 叫 pausedDL，qB 5 改名成 stoppedDL（做种那边同理 pausedUP/stoppedUP）。
_PAUSED_STATES = {"pausedDL", "stoppedDL", "pausedUP", "stoppedUP"}


def is_paused_state(state: str) -> bool:
    """这个 qB 状态是不是「用户按了暂停」。

    以前暂停这件事是写进 ``error`` 字段传出去的（前端看 ``live.state`` 兜底），
    结果 ``error`` 语义被混用、下一次同步又被清空。现在单独判一次，走
    ``live.paused`` 明确传出去。
    """
    return str(state or "").strip() in _PAUSED_STATES


def map_qb_state(state: str, progress: float) -> str:
    """把 qB 状态和进度折成手账自己的六种状态。"""
    name = str(state or "").strip()
    ratio = float(progress or 0)
    if name in _ERROR_STATES:
        return "failed"
    if ratio >= 0.999:
        # 到 100% 之后 qB 还会校验/做种，手账这边就算「下完了」，等归档。
        return "processing"
    if name in _BUSY_STATES:
        return "processing"
    if name in _DONE_STATES:
        return "downloading"
    return "downloading"


def _seconds_stale(iso_text: str) -> float:
    try:
        from datetime import datetime

        return max(0.0, time.time() - datetime.fromisoformat(str(iso_text)).timestamp())
    except (TypeError, ValueError):
        return 0.0


def _is_within(path: Path, root: Path) -> bool:
    """路径是否在 root 之下；Windows 下按不区分大小写比较。"""
    child = os.path.normcase(os.path.normpath(str(path)))
    parent = os.path.normcase(os.path.normpath(str(root)))
    return child == parent or child.startswith(parent + os.sep)


# 归档（remux）放在后台线程做：一季 12 集串行封装要几十秒，不能卡住 GET。
CHECK_INTERVAL_SECONDS = 6 * 3600

# 归档失败的自动重试上限：文件晚就绪、qB 慢半拍这类临时问题几次内就能恢复；
# 真正坏掉的（文件缺失、名字认不出）重试再多次也没用，到顶后停下来等手动重试。
MAX_ARCHIVE_RETRIES = 5


# 后台心跳的间隔：下载进度 5 秒刷新一次足够顺滑，qB 的压力也可忽略。
WORKER_INTERVAL_SECONDS = 5.0

# 正在归档的 (库, 任务号)：只按任务号认会串库（不同库的 #3 是不同的记录）。
_ARCHIVING: set[tuple[str, int]] = set()
_ARCHIVE_LOCK = threading.Lock()
# 用户删掉任务时要让正在跑的归档立刻停手，并且不许再往媒体库里写。
# 用独立的锁：归档主流程持有 _ARCHIVE_LOCK 时也要能读到这个标记，不能被自己卡住。
_ARCHIVE_ABORTS: set[tuple[str, int]] = set()
_ABORT_LOCK = threading.Lock()

# 正在换媒体库目录的是哪一个库（owner）。换目录期间归档线程要等一等，
# 否则它按旧目录算好的路径会把文件写回旧媒体库；新的下载不受影响（它们写在下载目录）。
_MIGRATION_LOCK = threading.Lock()
_MIGRATION_OWNER = ""
_MIGRATION_WAIT_SECONDS = 120.0


class _ArchiveCancelled(Exception):
    """用户在归档途中删掉了任务：安静退出，不写库、不报失败。"""
_SUBMISSION_CHECK_LOCK = threading.Lock()
_AUTO_CHECK_LOCK = threading.Lock()
_AUTO_CHECK_RUNNING = False
# Limit failed feed retries as well as successful subscription checks.
AUTO_CHECK_RETRY_SECONDS = 60.0
_AUTO_CHECK_NEXT: dict[str, float] = {}


def _release_episode(item: dict[str, Any]) -> int:
    """条目对应的正片集数；特别篇或无法识别的标题返回 0。

    判新不能只看发布时间：蜜柑有的镜像不给 pubDate（历史 bug 就是因此永远判不出
    新集），但标题里的集数一直都有，所以以「集数是否超过已有最大集」为主判据。
    """
    try:
        kind, number = media_tools.episode_identity(str(item.get("title") or ""))
        return number if kind == 0 else 0
    except (TypeError, ValueError):
        return 0


# 批量下载的进度必须跨 HTTP 请求共享：服务端每个请求都会新建一个
# OfflineService，状态如果放在实例上，别的请求（比如媒体库 3 秒一次的轮询）
# 看到的是一张空名单，会把「还在排队」的集当成重启遗留的孤儿直接判失败。
# 2026-12-06 的「15 集同时失败、进度 0%」就是这个原因。
_BATCH_LOCK = threading.Lock()
_WEB_JOB_LOCK = threading.Lock()
_TORRENT_PICK_LOCK = threading.Lock()
_WEB_BATCH_PENDING: set[int] = set()      # 活批次正在排的集
_BATCH_THREADS: list[threading.Thread] = []
_BATCH_EPOCH = 0                          # 切账号 / 测试收尾时 +1，旧批次看到就停手


def stop_web_batches(timeout: float = 15.0) -> None:
    """叫停所有批次：代 +1 让在跑的线程自己退，然后等它们收尾、清空名单。"""
    global _BATCH_EPOCH
    with _BATCH_LOCK:
        _BATCH_EPOCH += 1
        threads = list(_BATCH_THREADS)
        _BATCH_THREADS.clear()
    for thread in threads:
        thread.join(timeout)
    with _BATCH_LOCK:
        _WEB_BATCH_PENDING.clear()


def web_resolver(ref: dict[str, Any]) -> Any:
    """按任务里记下的「规则 + 片源 + 线路」造一个解析器，返回 (url, kind, headers)。

    放在这里而不是 HTTP 层：启动续排（没人点按钮）也要用同一套解析。
    """
    from . import playback_rules, playback_stream

    rule = playback_rules.installed_rule(str(ref["rule"]))

    def resolve(episode_id: str):
        issued = playback_rules.play(
            str(ref["rule"]), rule, str(ref.get("catalogue") or ""),
            str(ref.get("source") or ""), str(episode_id or ref["episode"]),
        )
        token = str(issued.get("url") or "").split("/stream/", 1)[-1].split("/")[0]
        playback = playback_stream.lookup(token)
        if playback is None:
            raise OfflineError("这一集的解析结果已失效")
        url, kind = playback_stream.main_resource(playback)
        return url, kind, playback.headers

    return resolve


class OfflineService:
    def __init__(self, db: Any) -> None:
        self.db = db
        self.asset_root = Path(db.asset_root)
        self.store = OfflineStore(db)

    # 老代码/测试还在用实例属性访问，这里转接到模块级状态，避免两边各存一份。
    @property
    def _batch_epoch(self) -> int:
        return _BATCH_EPOCH

    @property
    def _batch_threads(self) -> list[threading.Thread]:
        return _BATCH_THREADS

    @property
    def _web_batch_pending(self) -> set[int]:
        return _WEB_BATCH_PENDING

    @property
    def _web_batch_lock(self) -> threading.Lock:
        return _BATCH_LOCK

    def stop_web_batches(self, timeout: float = 15.0) -> None:
        stop_web_batches(timeout)

    # ---- 基础设施 -----------------------------------------------------

    def config(self) -> dict[str, Any]:
        return offline_config.load(self.asset_root)

    def client(self, config: dict[str, Any] | None = None) -> Client:
        current = config or self.config()
        return Client(normalise_base(str(current.get("qb_host") or ""), current.get("qb_port")))

    def paths(self) -> dict[str, Any]:
        config = self.config()
        return offline_config.ensure_dirs(config)

    def _migration_running(self) -> bool:
        with _MIGRATION_LOCK:
            return bool(_MIGRATION_OWNER) and _MIGRATION_OWNER == self._web_owner()

    def _enter_migration(self) -> None:
        global _MIGRATION_OWNER
        with _MIGRATION_LOCK:
            if _MIGRATION_OWNER:
                raise OfflineError("媒体库正在换目录，请等它完成")
            _MIGRATION_OWNER = self._web_owner()

    def _leave_migration(self) -> None:
        global _MIGRATION_OWNER
        with _MIGRATION_LOCK:
            if _MIGRATION_OWNER == self._web_owner():
                _MIGRATION_OWNER = ""

    def _wait_for_migration(self) -> None:
        """归档线程在换目录期间等一等，等完再按新目录算路径。"""
        deadline = time.monotonic() + _MIGRATION_WAIT_SECONDS
        while self._migration_running():
            if time.monotonic() >= deadline:
                raise OfflineError("媒体库正在换目录，等它完成后再归档")
            time.sleep(0.2)

    def _ensure_idle_for_migration(self) -> None:
        """换目录前确认没有任务在跑：下载中/整理中的文件会落在旧目录，统计也会对不上。"""
        active = [
            job for job in self.store.jobs_for_sync()
            if str(job.get("status") or "") in ACTIVE_STATUSES
        ]
        if active:
            raise OfflineError(
                f"还有 {len(active)} 集在下载或整理，等它们完成后再换目录"
            )
        with _ARCHIVE_LOCK:
            running = [key for key in _ARCHIVING if key[0] == self._web_owner()]
        if running:
            raise OfflineError("有归档正在整理，等它完成后再换目录")

    def _archive_slot(self, media_id: int) -> tuple[str, int]:
        return (self._web_owner(), int(media_id))

    def _abort_archive(self, media_id: int) -> None:
        with _ABORT_LOCK:
            _ARCHIVE_ABORTS.add(self._archive_slot(media_id))

    def _clear_archive_abort(self, media_id: int) -> None:
        with _ABORT_LOCK:
            _ARCHIVE_ABORTS.discard(self._archive_slot(media_id))

    def _archive_cancelled(self, media_id: int) -> bool:
        with _ABORT_LOCK:
            aborted = self._archive_slot(media_id) in _ARCHIVE_ABORTS
        # 任务记录都没了，说明已经被删掉：同样算取消。
        return aborted or self.store.job(int(media_id)) is None

    def _release_abort_if_idle(self, media_id: int) -> None:
        """没有归档线程在跑时把停止标记撤掉，避免它一直占着一个任务号。"""
        with _ARCHIVE_LOCK:
            running = (self._web_owner(), int(media_id)) in _ARCHIVING
        if not running:
            self._clear_archive_abort(int(media_id))

    def _purge_job_outputs(self, media_id: int) -> None:
        """清掉这条任务已经产出的成品（文件 + 记录）。"""
        media_id = int(media_id)
        for row in self.store.all_files():
            if int(row.get("media_id") or 0) != media_id:
                continue
            for field in ("file_path", "subtitle_path"):
                target = Path(str(row.get(field) or ""))
                if target.is_file():
                    try:
                        target.unlink()
                    except OSError:
                        pass
            try:
                self.store.delete_file(int(row["anime_id"]), str(row["episode_key"]))
            except Exception:  # noqa: BLE001 - 记录已经不在就跳过
                pass

    def _web_owner(self) -> str:
        """当前库的标识：下载任务按库隔离，切账号后任务号不会串。"""
        return str(self.db.path)

    def _web_folder(self, media_id: int) -> Path:
        """网站资源的落地目录：按任务号隔离，归档成功后整目录删掉。"""
        root = Path(offline_config.resolved(self.config())["download_root"])
        return root / f".web-{int(media_id)}"

    def download_web(
        self,
        *,
        anime_id: int,
        url: str,
        kind: str = "",
        headers: dict[str, str] | None = None,
        episode_key: str = "",
        title: str = "",
        group_name: str = "",
        ref: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """从播放器解析出的网站地址发起下载（m3u8 或直链）。

        和 BT 的唯一区别是「谁在搬字节」：这里由进程内线程负责，进度同样写回
        local_media，归档复用同一段代码，媒体库看到的成品没有区别。
        """
        anime_id = int(anime_id or 0)
        key = str(episode_key or "").strip()
        if anime_id <= 0:
            raise OfflineError("缺少番剧信息，没法归档到媒体库")
        if not key:
            raise OfflineError("不知道这一集是第几集，暂时不能下载")
        if not str(url or "").strip():
            raise OfflineError("没有拿到可下载的地址，请重新播放后再试")
        paths = offline_config.ensure_dirs(self.config())
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可用"))
        with _WEB_JOB_LOCK:
            job, fresh = self._web_job_for(anime_id, key, title, group_name, status="downloading", ref=ref)
            if not fresh:
                return {"ok": True, "job": job, "reused": True}
            self._clear_archive_abort(int(job["id"]))
            if tasks.web_ref(job):
                until = self._cooldown(tasks.web_ref(job)["rule"])
                if until > time.time() and self._defer_web(job, until, attempted=False):
                    return {"ok": True, "job": self.store.job(job["id"]), "reused": False}
            try:
                web_download.set_segment_workers(self._segment_workers())
                web_download.start(
                    self._web_owner(), int(job["id"]), str(url), str(kind or ""), dict(headers or {}),
                    self._web_folder(int(job["id"])),
                )
            except Exception as error:
                self.store.set_status(int(job["id"]), "failed", error=f"下载启动失败：{error}",
                                      allow_from=("downloading",))
                raise OfflineError(f"下载启动失败：{error}") from error
        return {"ok": True, "job": job, "reused": False}

    def web_ref(self, media_id: int) -> dict[str, Any]:
        """取出这条任务记下的片源信息；没有就抛给用户一句能照做的话。"""
        job = self.store.job(int(media_id))
        if not job:
            raise OfflineError("下载记录不存在")
        if str(job.get("source_kind") or "") != "web":
            raise OfflineError("这不是网站资源任务")
        ref = self._parse_web_ref(job)
        if not ref:
            raise OfflineError("这条任务没有留下片源信息，请回到播放器重新点一次「下载」")
        return ref

    _parse_web_ref = staticmethod(tasks.web_ref)

    def _cooldown(self, rule_id):
        return max((tasks.waiting_until(j) for j in self.store.active_jobs()
                    if tasks.waiting_until(j) and tasks.web_ref(j)["rule"] == rule_id), default=0)

    def _defer_web(self, job, deadline, *, attempted=True):
        ref = tasks.web_ref(job)
        if not ref:
            return False
        count = int(ref.get("limit_count") or 0) + int(attempted)
        if count > 3:
            return False
        ref.update(retry_at=int(deadline), limit_count=count)
        with self.db.connect() as db:
            changed = db.execute(
                "UPDATE local_media SET status='queued', source_ref=?, error='', updated_at=? "
                "WHERE id=? AND status IN ('queued','downloading') AND source_ref=?",
                (json.dumps(ref), now_iso(), job["id"], job["source_ref"]),
            ).rowcount
        return bool(changed)


    def _can_rearchive_web(self, job):
        if (job.get("source_kind") != "web" or job.get("status") != "failed"
                or not str(job.get("error") or "").startswith("归档失败")):
            return False
        folder = self._web_folder(int(job["id"]))
        return any((folder / name).is_file() for name in (web_download.DIRECT_NAME, web_download.PLAYLIST_NAME))

    def retry_web(self, media_id: int, resolve: Any = None) -> dict[str, Any]:
        """立即返回排队结果，解析、备用线路和下载都复用批量任务。"""
        job = self.store.job(int(media_id))
        if not job:
            raise OfflineError("下载记录不存在")
        if job["status"] != "failed":
            raise OfflineError("任务已在处理或已完成，请刷新后再试")
        if self._can_rearchive_web(job):
            return self.retry_archive(media_id)
        self.web_ref(media_id)

        def resolve_one(item):
            return (resolve or web_resolver(item["ref"]))(item["episode_id"])

        result = self.retry_web_batch(job["anime_id"], resolve_one, only_id=int(media_id))
        return {**result, "job": result["jobs"][0]}

    def _web_job_for(
        self, anime_id: int, key: str, title: str, group_name: str, *, status: str,
        ref: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any], bool]:
        """按「番 + 集」复用网站资源任务；返回 (任务, 是否需要重新下载)。

        同集已经在排队、下载或已入库时不再新建：批量选集里重复点、或先单集后
        批量，都不该在媒体库里叠出两条一模一样的记录。
        """
        name = f"网站资源 · {media_tools.label_for_key(key) or '单集'}"
        existing = next(
            (
                job
                for job in self.store.jobs_for_anime(int(anime_id))
                if str(job.get("source_kind") or "") == "web"
                and str(job.get("episode_key") or "") == key
            ),
            None,
        )
        if existing and str(existing.get("status") or "") in ("queued", "downloading", "processing"):
            current = str(existing.get("status") or "")
            if current == "queued":
                if tasks.waiting_until(existing):
                    return existing, False
                # 排队中、但已经不在任何活批次名单里（重启/崩溃遗留）：用户这次主动点下载
                # 就直接接管重排，别让他在 90 秒宽限期里看到一句「已经在下载了」。
                with _BATCH_LOCK:
                    live = int(existing["id"]) in _WEB_BATCH_PENDING
                if live or _seconds_stale(existing.get("updated_at") or "") <= 5:
                    return existing, False
            else:
                return existing, False
        if existing and str(existing.get("status") or "") in ("ready", "failed"):
            # 「已完成」必须有文件撑腰：任务行可能是删掉文件后留下的空壳，
            # 这种任务一旦被复用，用户点了下载却什么都不发生，只得到一句
            # 「已经下载或已入库」。空壳就当没完成，走下面的重下分支。
            row = self.store.file_for(int(anime_id), key)
            if row and Path(str(row.get("file_path") or "")).is_file():
                return existing, False
        if existing:
            job = self.store.update_job(
                int(existing["id"]),
                status=status,
                error="",
                progress=0,
                torrent_name=name,
                source_title=str(title or existing.get("source_title") or ""),
                group_name=str(group_name or existing.get("group_name") or ""),
                **({"source_ref": json.dumps(ref, ensure_ascii=True)} if ref else {}),
            ) or existing
            folder = self._web_folder(int(job["id"]))
            # 上次可能只留下半截分片：已有成品就留着等归档，没有就清干净重下。
            if not any(
                (folder / item).is_file()
                for item in (web_download.DIRECT_NAME, web_download.PLAYLIST_NAME)
            ):
                web_download.clear_folder(folder)
            return job, True
        paths = offline_config.ensure_dirs(self.config())
        job = self.store.create_job(
            anime_id=int(anime_id),
            source_kind="web",
            torrent_name=name,
            source_title=str(title or ""),
            group_name=str(group_name or ""),
            episode_key=key,
            save_path=str(paths["download_root"]),
            status=status,
            source_ref=json.dumps(ref, ensure_ascii=True) if ref else "",
        )
        return job, True

    def _episode_title(self, title: str, key: str, *, drop_stale: bool = False) -> str:
        """批量下载时传进来的标题是照「当前播放的那一集」拼的。

        不改的话，一批 8~13 集的任务全都写着「第 8 集」，媒体库里原视频名整列一样。
        这里把集号换成这一集自己的；``drop_stale`` 时连「第 8 集」后面那句本集标题
        一并丢掉——那句话属于原来那一集，留在别的集上就是错的。
        """
        label = media_tools.label_for_key(key)
        if not label:
            return title
        parts = [part.strip() for part in str(title or "").split(" · ")]
        if len(parts) >= 3 and re.fullmatch(r"第\s*\d+(?:\.\d+)?\s*集", parts[1]):
            # 「番名 · 第 N 集 · [本集标题] · 线路」：保留番名和线路，换掉中间那段。
            if drop_stale and len(parts) > 3:
                return " · ".join([parts[0], label, parts[-1]])
            return " · ".join([parts[0], label, *parts[2:]])
        if not re.search(r"第\s*\d+(?:\.\d+)?\s*集", title or ""):
            return title
        return re.sub(r"第\s*\d+(?:\.\d+)?\s*集", label, title, count=1)

    def download_web_batch(
        self,
        *,
        anime_id: int,
        items: list[dict[str, Any]],
        resolve: Any,
        title: str = "",
        group_name: str = "",
    ) -> dict[str, Any]:
        """批量下载：先排进队列，再一集一集地解析、下载。

        Kazumi 的选集下载就是这个模型——一次点十几集，真正解析和下载是串行的，
        免得同时开十几路把源站惹毛。``resolve(episode_id)`` 由 HTTP 层传入
        （它知道用哪条规则、哪个线路解析），解析失败只让那一集失败，不拖累整批。
        """
        anime_id = int(anime_id or 0)
        if anime_id <= 0:
            raise OfflineError("缺少番剧信息，没法归档到媒体库")
        # 后台心跳也会接手排队任务，写入到登记批次之间不能被抢走。
        with _WEB_JOB_LOCK:
            return self._queue_web_downloads(anime_id, items, resolve, title, group_name)

    def _queue_web_downloads(self, anime_id, items, resolve, title, group_name):
        queue: list[dict[str, Any]] = []
        skipped = 0
        for item in items or []:
            key = str((item or {}).get("episode_key") or "").strip()
            episode_id = str((item or {}).get("episode_id") or "").strip()
            if not key or not episode_id:
                continue
            item_title = str((item or {}).get("title") or "").strip() or self._episode_title(title, key)
            job, fresh = self._web_job_for(
                anime_id, key, item_title, group_name,
                status="queued", ref=(item or {}).get("ref") or None,
            )
            if not fresh:
                skipped += 1
                continue
            self._clear_archive_abort(int(job["id"]))
            queue.append({
                "media_id": int(job["id"]),
                "episode_id": episode_id,
                "key": key,
                "ref": (item or {}).get("ref") or {},
            })
        if not queue:
            raise OfflineError("选中的集都已经在下载或已入库了" if skipped else "没有选中任何一集")
        epoch = self._batch_epoch
        with self._web_batch_lock:
            self._web_batch_pending.update(int(item["media_id"]) for item in queue)
        worker = threading.Thread(
            target=self._run_web_batch, args=(queue, resolve, epoch),
            name="handbook-web-batch", daemon=True,
        )
        with self._web_batch_lock:
            _BATCH_THREADS[:] = [thread for thread in _BATCH_THREADS if thread.is_alive()]
            _BATCH_THREADS.append(worker)
        self._start_web_batch(worker, queue, epoch)
        jobs = [self.store.job(int(item["media_id"])) or {} for item in queue]
        return {"ok": True, "jobs": jobs, "queued": len(queue), "skipped": skipped}

    def retry_web_batch(self, anime_id: int, resolve_item: Any, *, only_id=None) -> dict[str, Any]:
        anime_id = int(anime_id or 0)
        if anime_id <= 0:
            raise OfflineError("缺少番剧信息，没法重试")
        paths = offline_config.ensure_dirs(self.config())
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可用"))
        # 与播放器重新下载互斥，避免单集和批量请求重复领取同一失败任务。
        with _WEB_JOB_LOCK:
            return self._queue_web_retries(anime_id, resolve_item, only_id)

    def _queue_web_retries(self, anime_id, resolve_item, only_id):
        queue: list[dict[str, Any]] = []
        skipped = 0
        # jobs_for_anime 是「新→旧」，重试要按当初的入队顺序来（旧→新），
        # 否则会从最后一集往前下，看着像倒着补番。
        jobs = self.store.jobs_for_anime(anime_id)
        self._classify_jobs(anime_id, jobs, self._annotate_files(self.store.files_for_anime(anime_id)))
        for job in sorted(jobs, key=lambda row: int(row["id"])):
            media_id = int(job["id"])
            if only_id is not None and media_id != only_id:
                continue
            if str(job.get("source_kind") or "") != "web":
                continue
            if str(job.get("status") or "") != "failed":
                continue
            with self._web_batch_lock:
                if media_id in self._web_batch_pending:
                    skipped += 1
                    continue
            if self._can_rearchive_web(job) or (job.get("history_reason") and not (
                    only_id and job["history_reason"] == "同集其他尝试")):
                continue
            ref = self._parse_web_ref(job)
            if not ref:
                skipped += 1
                continue
            if "limit_count" in ref:
                ref.pop("limit_count", None)
                ref.pop("retry_at", None)
                self.store.update_job(media_id, source_ref=json.dumps(ref))
            updated = self.store.set_status(
                media_id, "queued", error="", progress=0, archive_retries=0, allow_from=("failed",),
            )
            if not updated or str(updated.get("status") or "") != "queued":
                skipped += 1
                continue
            self._clear_archive_abort(media_id)
            queue.append({
                "media_id": media_id,
                "episode_id": str(ref.get("episode") or ""),
                "key": str(job.get("episode_key") or ""),
                "ref": ref,
            })
        if not queue:
            raise OfflineError("没有可重试的任务，请刷新状态或回播放器重新选择片源")
        epoch = self._batch_epoch
        with self._web_batch_lock:
            self._web_batch_pending.update(int(item["media_id"]) for item in queue)
        worker = threading.Thread(
            target=self._run_web_batch, args=(queue, resolve_item, epoch), kwargs={"by_item": True},
            name="handbook-web-retry", daemon=True,
        )
        with self._web_batch_lock:
            _BATCH_THREADS[:] = [thread for thread in _BATCH_THREADS if thread.is_alive()]
            _BATCH_THREADS.append(worker)
        self._start_web_batch(worker, queue, epoch)
        jobs = [self.store.job(int(item["media_id"])) or {} for item in queue]
        return {"ok": True, "jobs": jobs, "queued": len(queue), "skipped": skipped}

    def resume_queued_web_jobs(self) -> dict[str, Any]:
        """把「排队中但没人接手」的网站任务重新排一个批次（启动/切账号后用）。

        以前这类任务只能等 90 秒后被判失败、让用户回去一集一集点。源信息
        （规则 + 片源 + 线路 + 集 ID）本来就存在任务行里，直接重新解析继续下就行。
        已经有批次在跑时不动——避免和正在跑的队列抢同一批任务。
        """
        with _WEB_JOB_LOCK:
            return self._resume_queued_web_jobs()

    def _resume_queued_web_jobs(self):
        with self._web_batch_lock:
            if any(thread.is_alive() for thread in _BATCH_THREADS):
                return {"resumed": 0, "reason": "batch-running"}
            busy_ids = set(_WEB_BATCH_PENDING)
        queue: list[dict[str, Any]] = []
        for job in self.store.active_jobs():
            media_id = int(job["id"])
            if media_id in busy_ids:
                continue
            if str(job.get("source_kind") or "") != "web":
                continue
            if str(job.get("status") or "") != "queued" or tasks.waiting_until(job) > time.time():
                continue
            try:
                ref = self.web_ref(media_id)
            except OfflineError as error:
                self.store.set_status(media_id, "failed", error=str(error), allow_from=("queued",))
                continue
            queue.append({
                "media_id": media_id,
                "episode_id": str(ref.get("episode") or ""),
                "key": str(job.get("episode_key") or ""),
                "ref": ref,
            })
        if not queue:
            return {"resumed": 0}
        epoch = self._batch_epoch
        with self._web_batch_lock:
            _WEB_BATCH_PENDING.update(int(item["media_id"]) for item in queue)
        worker = threading.Thread(
            target=self._run_web_batch,
            args=(queue, lambda item: web_resolver(item["ref"])(str(item.get("episode_id") or "")), epoch),
            kwargs={"by_item": True},
            name="handbook-web-resume", daemon=True,
        )
        with self._web_batch_lock:
            _BATCH_THREADS[:] = [thread for thread in _BATCH_THREADS if thread.is_alive()]
            _BATCH_THREADS.append(worker)
        self._start_web_batch(worker, queue, epoch)
        return {"resumed": len(queue)}

    def _start_web_batch(self, worker, queue, epoch):
        try:
            worker.start()
        except RuntimeError as error:
            self._fail_pending_batch(queue, epoch)
            raise OfflineError("下载队列启动失败，请稍后重试") from error

    def _fail_pending_batch(self, queue, epoch):
        with self._web_batch_lock:
            if epoch != self._batch_epoch or not Path(self.db.path).exists():
                return
            for item in queue:
                media_id = int(item["media_id"])
                if media_id in self._web_batch_pending:
                    self._web_batch_pending.discard(media_id)
                    self.store.set_status(media_id, "failed", error="下载队列中断，请重试",
                                          allow_from=("queued",))

    def _run_web_batch(self, queue: list[dict[str, Any]], resolve: Any, epoch: int, *, by_item: bool = False) -> None:
        try:
            self._run_web_batch_inner(queue, resolve, epoch, by_item=by_item)
        except Exception:  # noqa: BLE001 - 切账号/删库后不再写回
            self._fail_pending_batch(queue, epoch)

    def _parallel_episodes(self) -> int:
        """一次批量同时下几集（设置 › 媒体库 › 同时下载集数，1 = 串行）。"""
        try:
            return max(1, min(web_download.MAX_RUNNING_TASKS, int(self.config().get("parallel_episodes") or 1)))
        except (TypeError, ValueError):
            return 1

    def _segment_workers(self) -> int:
        """单集内同时抓几个分片（设置 › 媒体库 › 分片并发数）。"""
        try:
            return max(1, min(web_download.MAX_SEGMENT_WORKERS, int(self.config().get("segment_workers") or 4)))
        except (TypeError, ValueError):
            return 4

    def _run_web_batch_inner(
        self, queue: list[dict[str, Any]], resolve: Any, epoch: int, *, by_item: bool = False,
    ) -> None:
        parallel = min(self._parallel_episodes(), max(1, len(queue)))
        if parallel <= 1:
            for item in queue:
                if not self._run_web_item(item, resolve, epoch, by_item):
                    return
            return
        # 并行下几集：多个工人从同一份队列里取，取完就退。顺序不再严格保证，
        # 所以默认值是 1（串行）——想要快就自己在设置里调，出了乱子也能调回来。
        cursor = {"next": 0}
        cursor_lock = threading.Lock()
        stop = threading.Event()

        def worker() -> None:
            while not stop.is_set():
                with cursor_lock:
                    if cursor["next"] >= len(queue):
                        return
                    item = queue[cursor["next"]]
                    cursor["next"] += 1
                if not self._run_web_item(item, resolve, epoch, by_item):
                    stop.set()
                    return

        threads = [threading.Thread(target=worker, daemon=True) for _ in range(parallel)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

    def _run_web_item(self, item: dict[str, Any], resolve: Any, epoch: int, by_item: bool) -> bool:
        """处理队列里的一集；返回 False 表示整批该停手（切账号/删库）。"""
        owner = Path(self.db.path)
        # 批次跑着的时候用户切了账号 / 删了库：立刻停手，别把旧任务写进新库，
        # 也别让两个库的任务号撞在一起。
        if epoch != self._batch_epoch or not owner.exists():
            return False
        media_id = int(item["media_id"])
        # 「名单里有它」= 这个任务归本批持有，从排队一直算到交出去为止。
        # 以前是解析前就把它摘掉：解析要联网、要几秒，这期间状态还是「排队」，
        # 而 updated_at 是旧的，别的请求一来按「排队太久」直接判死
        # （2026-12-07 续排实测：resume 后 1 秒内就被判失败）。交给 finally 收尾。
        try:
            job = self.store.job(media_id)
            # 排队期间被用户移除或改过状态：跳过，不把删掉的任务又拉起来。
            if not job or str(job.get("status") or "") != "queued":
                return True
            folder = self._web_folder(media_id)
            original = tasks.web_ref(job) or {}
            rule = original.get("rule")
            deadline = self._cooldown(rule) if rule else 0
            if deadline > time.time():
                self._defer_web(job, deadline, attempted=False)
                return True
            if tasks.waiting_until(job):
                row = self.store.file_for(job["anime_id"], job["episode_key"])
                if row and Path(row["file_path"]).is_file():
                    self.store.set_status(media_id, "failed", error="等待期间本集已由其他任务入库",
                                          allow_from=("queued",))
                    return True
            limited = 0

            def attempts():
                nonlocal limited, last_error
                yield original, "", lambda: resolve(item if by_item else item["episode_id"])
                if not limited:
                    try:
                        alternatives = self._web_candidates(item)
                    except Exception as error:
                        wait = tasks.limit_seconds(error)
                        if not wait:
                            raise
                        limited = time.time() + wait + 1
                        last_error = str(error)
                        alternatives = []
                    for ref in alternatives:
                        if limited:
                            break
                        yield ref, "", lambda ref=ref: web_resolver(ref)("")
                if rule and self.config().get("web_fallback") and epoch == self._batch_epoch and owner.exists():
                    anime = self.db.get_anime(job["anime_id"]) or {}
                    for alt, name in tasks.other_sites(anime, job["episode_key"], rule,
                                                        lambda r: self._cooldown(r) > time.time()):
                        yield alt, name, lambda alt=alt: web_resolver(alt)("")

            last_error = ""
            tried = 0
            for candidate, name, attempt in attempts():
                if epoch != self._batch_epoch or not owner.exists():
                    return False
                if not self.store.job(media_id):
                    return True
                try:
                    url, kind, headers = attempt()
                except Exception as error:  # noqa: BLE001 - 单集失败不该中断整批
                    last_error = f"解析这一集失败：{error}"
                    tried += 1
                    if getattr(error, "code", "") == "captcha":
                        break
                    wait = tasks.limit_seconds(error)
                    if wait and not name:
                        if not rule:
                            break
                        limited = time.time() + wait + 1
                    continue
                if epoch != self._batch_epoch or not owner.exists():
                    return False
                with _WEB_JOB_LOCK:
                    updated = self.store.set_status(
                        media_id, "downloading", error="", progress=0, allow_from=("queued", "downloading"),
                    )
                    if (updated or {}).get("status") != "downloading":
                        return True
                    if name:
                        if original.get("limit_count"):
                            candidate = dict(candidate, limit_count=original["limit_count"])
                        job = self.store.update_job(media_id, source_ref=json.dumps(candidate), group_name=name)
                        limited = 0
                    web_download.set_segment_workers(self._segment_workers())
                    web_download.clear_folder(folder)
                    web_download.start(
                        self._web_owner(), media_id, str(url), str(kind or ""), dict(headers or {}), folder,
                    )
                if self._await_web_task(media_id, epoch):
                    return True
                tried += 1
                last_error = self._web_failure_reason(media_id) or last_error or "下载中断"
                wait = tasks.limit_seconds(last_error)
                if wait:
                    limited = time.time() + wait + 1
            if epoch != self._batch_epoch or not owner.exists():
                return False
            if limited and self._defer_web(job, limited):
                return True
            self.store.set_status(
                media_id, "failed",
                error=(f"已试 {tried} 条线路都失败：{last_error}" if tried > 1 else last_error or "下载失败"),
                allow_from=("queued", "downloading"),
            )
            return True
        except Exception as error:  # noqa: BLE001 - 单集异常必须留下状态，也不能卡住整批
            if epoch != self._batch_epoch or not owner.exists():
                return False
            self.store.set_status(media_id, "failed", error=f"下载任务处理失败：{error}",
                                  allow_from=("queued", "downloading"))
            return True
        finally:
            with self._web_batch_lock:
                self._web_batch_pending.discard(media_id)

    def _web_candidates(self, item: dict[str, Any]) -> list[dict[str, Any]]:
        """重新匹配同集，只在首选失败后读取线路。旧任务里的按位置候选不再使用。"""
        from . import playback_rules

        ref = item.get("ref") or {}
        rule_id, catalogue, source, episode = (str(ref.get(key) or "") for key in ("rule", "catalogue", "source", "episode"))
        if not all((rule_id, catalogue, source, episode)):
            return []
        try:
            rule = playback_rules.installed_rule(rule_id)
            alternatives = playback_rules.alternative_lines(rule_id, rule, catalogue, source, episode)
        except Exception as error:  # noqa: BLE001 - 限流需要交给队列，其余保留原失败原因
            if tasks.limit_seconds(error):
                raise
            return []
        return [{"rule": rule_id, "catalogue": catalogue, "source": str(alt["source"]),
                 "episode": str(alt["episode"])} for alt in alternatives]

    def _web_failure_reason(self, media_id: int) -> str:
        """失败原因要在任务被清掉前抓一次，否则只剩一句「下载中断」。"""
        try:
            task = web_download.get(self._web_owner(), media_id)
        except Exception:  # noqa: BLE001
            return ""
        if task is None:
            return ""
        return str(task.snapshot().get("error") or "").strip()

    def _await_web_task(self, media_id: int, epoch: int) -> bool:
        """等这一集下完。返回 True=下完了；False=失败/任务没了/批次被叫停。"""
        owner = Path(self.db.path)
        while True:
            if epoch != self._batch_epoch or not owner.exists():
                return False
            task = web_download.get(self._web_owner(), media_id)
            if task is None:
                return False
            status = str(task.snapshot().get("status") or "")
            if status == "failed":
                return False
            if status == "done":
                # 归档可能已经被心跳抢先在跑，甚至已经置成 ready：只在还在下载时推进。
                updated = self.store.set_status(
                    media_id, "processing", progress=100, error="",
                    allow_from=("queued", "downloading"),
                )
                if str((updated or {}).get("status") or "") == "processing":
                    self._schedule_archive(media_id)
                return True
            time.sleep(0.5)

    # ---- 搜索 ---------------------------------------------------------

    def search(self, keyword: str, limit: int = 40, anime_id: int = 0) -> dict[str, Any]:
        config = self.config()
        try:
            result = mikan.search(
                keyword,
                prefer=str(config.get("mikan_host") or ""),
                limit=limit,
            )
        except mikan.MikanError as error:
            raise OfflineError(str(error)) from error
        if result["base"] != config.get("mikan_host"):
            # 记住这次能用的主机，下次省掉一次必然失败的尝试。只写这一个键：
            # 整份写回会把同时发生的字幕组记忆或设置页保存覆盖掉。
            config["mikan_host"] = result["base"]
            offline_config.patch(self.asset_root, mikan_host=result["base"])
        items = list(result["items"])
        preferred = str((config.get("last_group") or {}).get(str(anime_id)) or "")
        if preferred:
            # 上次给这部番选过的字幕组排前面，其余保持蜜柑原有顺序。
            items.sort(key=lambda item: 0 if item.get("group") == preferred else 1)
        return {
            "ok": True,
            "host": result["base"],
            "items": items,
            "truncated": result["truncated"],
            "preferred_group": preferred,
        }

    # ---- 提交下载 -----------------------------------------------------

    def download(
        self,
        *,
        anime_id: int,
        torrent_url: str,
        title: str,
        episode_key: str = "",
        group_name: str = "",
        resolution: str = "",
        codec: str = "",
        follow=None,
    ) -> dict[str, Any]:
        config = self.config()
        paths = offline_config.ensure_dirs(config)
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可用"))
        try:
            payload = (follow or {}).get("payload") or mikan.fetch_torrent(torrent_url)
        except mikan.MikanError as error:
            raise OfflineError(str(error)) from error
        # infohash 是种子自身的身份，先算出来；提交后用它认回任务最可靠。
        # 之前只按标签查，qB 刚 add 完还没注册完就会查不到，误报「没接住」。
        try:
            infohash = torrent_infohash(payload)
        except TorrentMetaError:
            infohash = ""
        display_name = torrent_name(payload) or str(title or "")
        if follow:
            if not infohash:
                raise OfflineError("无法验证种子编号")
            old = self.store.job_by_hash(infohash)
            builtin = follow["engine"] == "builtin"
            if old and (old["anime_id"] != anime_id or (old.get("source_kind") == "builtin") != builtin
                        or old.get("episode_key") not in ("", None, episode_key)):
                raise OfflineError("种子已关联其他任务，请核对或移除旧任务")
            if old and follow["ref"].split(":")[1] == str(old["id"]):
                raise OfflineError("该版本已在库中")
            if builtin:
                client = Builtin(paths["download_root"])
                client.add(infohash, payload)
                if old and old["status"] == "failed":
                    client.resume([infohash])
                return self._register_job(
                    follow=follow, anime_id=anime_id, task=client.torrent(infohash),
                    title=title, display_name=display_name, episode_key=episode_key,
                    group_name=group_name, resolution=resolution, codec=codec,
                    download_root=paths["download_root"], reused=bool(old))
        tag = "hb" + uuid.uuid4().hex[:10]
        client = self.client(config)
        client.ensure_running()

        # 同一个种子已经在 qB 里时不要重复提交：qB 会直接回 "Fails."，
        # 之前把它当成失败，用户就会反复点、反复报错。
        existing = client.torrent(infohash) if infohash else None
        if existing:
            return self._register_job(follow=follow,
                anime_id=anime_id,
                task=existing,
                title=title,
                display_name=display_name,
                episode_key=episode_key,
                group_name=group_name,
                resolution=resolution,
                codec=codec,
                download_root=paths["download_root"],
                reused=True,
            )
        try:
            client.add_torrent(
                payload,
                f"{tag}.torrent",
                save_path=paths["download_root"],
                category=str(config.get("qb_category") or ""),
                tags=("handbook", tag),
                paused=False,
            )
        except QBError as error:
            # "Fails." 最常见的原因就是重复种子；再按 infohash 找一次，
            # 找得到就当复用，找不到才把原始错误交给用户。
            if infohash:
                existing = client.torrent(infohash)
                if existing:
                    return self._register_job(follow=follow,
                        anime_id=anime_id,
                        task=existing,
                        title=title,
                        display_name=display_name,
                        episode_key=episode_key,
                        group_name=group_name,
                        resolution=resolution,
                        codec=codec,
                        download_root=paths["download_root"],
                        reused=True,
                    )
            raise OfflineError(
                f"{error}（常见原因：下载器里已有一条相同任务，或保存目录不可写）"
            ) from error
        # qB 的 add 返回「Ok.」时任务可能还没进列表，短轮询等它出现。
        task: dict[str, Any] | None = None
        for _ in range(12):
            if infohash:
                task = client.torrent(infohash)
            if task:
                break
            found = client.torrents(tag=tag)
            if found:
                task = found[0]
                break
            time.sleep(0.2)
        if not task:
            raise OfflineError(
                "种子已经提交给 qBittorrent，但没能确认任务编号。"
                "请到 qB 里看一下是不是被合并进已有任务了，或稍后点一下刷新。"
            )
        return self._register_job(follow=follow,
            anime_id=anime_id,
            task=task,
            title=title,
            display_name=display_name,
            episode_key=episode_key,
            group_name=group_name,
            resolution=resolution,
            codec=codec,
            download_root=paths["download_root"],
            reused=False,
        )

    def preview_torrent(self, *, torrent_url: str) -> dict[str, Any]:
        """先把种子暂停着加进去，拿到文件树给用户挑，再决定下哪些。

        对应「磁力手动选资源」：以前 add 时就开跑，整个 40GB 全下。
        """
        config = self.config()
        paths = offline_config.ensure_dirs(config)
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可用"))
        try:
            payload = mikan.fetch_torrent(torrent_url)
        except mikan.MikanError as error:
            raise OfflineError(str(error)) from error
        try:
            infohash = torrent_infohash(payload)
        except TorrentMetaError:
            infohash = ""
        if not infohash:
            raise OfflineError("这个种子的信息不完整，换一个资源试试")
        client = self.client(config)
        client.ensure_running()
        if client.torrent(infohash):
            raise OfflineError("qBittorrent 里已有这个种子，请在下载器中管理原任务")
        preview_tag = "hbpreview-" + uuid.uuid4().hex
        files: list[dict[str, Any]] = []
        try:
            client.add_torrent(
                payload,
                f"{preview_tag}.torrent",
                save_path=paths["download_root"],
                category=str(config.get("qb_category") or ""),
                tags=("handbook", preview_tag),
                paused=True,
            )
            for _ in range(40):
                task = client.torrent(infohash)
                if task and not self._owns_torrent_preview(task, infohash, preview_tag):
                    raise OfflineError("qBittorrent 里已有这个种子，请在下载器中管理原任务")
                if task:
                    files = client.files(infohash)
                    if files:
                        break
                time.sleep(0.5)
            else:
                raise OfflineError("还没拿到种子的文件列表，稍后再试一次")
        except QBError as error:
            self.discard_preview(torrent_hash=infohash, preview_tag=preview_tag)
            raise OfflineError(str(error)) from error
        except OfflineError:
            self.discard_preview(torrent_hash=infohash, preview_tag=preview_tag)
            raise
        return {
            "ok": True,
            "hash": infohash,
            "name": str((task or {}).get("name") or ""),
            "size": int((task or {}).get("size") or 0),
            "preview_tag": preview_tag,
            "files": [
                {
                    "index": int(item.get("index", position)),
                    "name": str(item.get("name") or ""),
                    "size": int(item.get("size") or 0),
                    "progress": float(item.get("progress") or 0),
                }
                for position, item in enumerate(files)
            ],
        }

    @staticmethod
    def _owns_torrent_preview(task: dict[str, Any], torrent_hash: str, preview_tag: str) -> bool:
        tags = str(task.get("tags") or "").split(",")
        return (
            task.get("hash") == torrent_hash
            and preview_tag.startswith("hbpreview-")
            and preview_tag in {tag.strip() for tag in tags}
        )

    def discard_preview(self, *, torrent_hash: str, preview_tag: str) -> dict[str, Any]:
        """用户取消挑文件：把刚才暂停加入的种子删掉，别在 qB 里留一条孤儿任务。"""
        if not torrent_hash or not preview_tag:
            return {"ok": True}
        client = self.client(self.config())
        try:
            with _TORRENT_PICK_LOCK:
                task = client.torrent(torrent_hash)
                if (
                    task
                    and self._owns_torrent_preview(task, torrent_hash, preview_tag)
                    and task.get("state") in {"pausedDL", "stoppedDL", "pausedUP", "stoppedUP"}
                ):
                    client.delete([torrent_hash], delete_files=False)
        except QBError:
            # 删不掉也不该挡住用户，只是 qB 里多一条暂停任务
            return {"ok": False}
        return {"ok": True}

    def commit_torrent(
        self,
        *,
        anime_id: int,
        torrent_hash: str,
        preview_tag: str,
        files: list[int],
        title: str = "",
        episode_key: str = "",
        group_name: str = "",
        resolution: str = "",
        codec: str = "",
    ) -> dict[str, Any]:
        """按用户挑的文件设优先级，然后开始下载并登记任务。"""
        config = self.config()
        paths = offline_config.ensure_dirs(config)
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可用"))
        if not torrent_hash:
            raise OfflineError("缺少任务标识，请重新选一次资源")
        client = self.client(config)
        client.ensure_running()
        with _TORRENT_PICK_LOCK:
            task = client.torrent(torrent_hash)
            if not task or not self._owns_torrent_preview(task, torrent_hash, preview_tag):
                raise OfflineError("选文件会话已失效，请重新选一次资源")
            listing = client.files(torrent_hash)
            all_ids = {int(item.get("index", position)) for position, item in enumerate(listing)}
            keep = {int(value) for value in files} & all_ids
            if not keep:
                raise OfflineError("没有选中任何文件")
            client.set_file_priorities(torrent_hash, sorted(all_ids - keep), 0)
            client.set_file_priorities(torrent_hash, sorted(keep), 1)
            client.resume([torrent_hash])
            result = self._register_job(
                anime_id=anime_id,
                task=task,
                title=title,
                display_name=str(task.get("name") or ""),
                episode_key=episode_key,
                group_name=group_name,
                resolution=resolution,
                codec=codec,
                download_root=paths["download_root"],
                reused=False,
            )
            try:
                client.remove_tag(torrent_hash, preview_tag)
            except QBError:
                # 下载已经启动并登记，清理标签失败不应报成下载失败。
                pass
            return result

    def _register_job(
        self,
        *,
        anime_id: int,
        task: dict[str, Any],
        title: str,
        display_name: str,
        episode_key: str,
        group_name: str,
        resolution: str,
        codec: str,
        download_root: str,
        reused: bool,
        follow=None,
    ) -> dict[str, Any]:
        job = self.store.create_job(
            source_kind="builtin" if follow and follow["engine"] == "builtin" else "",
            source_ref=follow["ref"] if follow else "",
            anime_id=int(anime_id),
            torrent_hash=str(task.get("hash") or ""),
            torrent_name=str(task.get("name") or display_name),
            source_title=str(title or ""),
            episode_key=str(episode_key or ""),
            group_name=str(group_name or ""),
            resolution=str(resolution or ""),
            codec=str(codec or ""),
            save_path=str(download_root),
        )
        if follow and job.get("source_ref") != follow["ref"]:
            job = self.store.update_job(job["id"], source_ref=follow["ref"])
        if group_name and not follow:
            offline_config.remember_group(self.asset_root, anime_id, group_name)
        return {
            "ok": True,
            "job": job,
            "download_root": download_root,
            "reused": reused,
            "task_state": str(task.get("state") or ""),
        }

    # ---- 进度同步 -----------------------------------------------------

    def _task_client(self, job):
        if job.get("source_kind") == "builtin":
            return Builtin(job["save_path"])
        return self.client()

    def _sync(self, jobs: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
        """刷新任务状态，并顺手把「速度、剩余时间、qB 原始状态」带回去给界面。"""
        active = [job for job in jobs if job.get("status") in ("queued", "downloading", "processing")]
        live: dict[int, dict[str, Any]] = {}
        # 网站资源的进度来自进程内线程，和 qBittorrent 没有关系，先单独推进。
        web_jobs = [job for job in active if str(job.get("source_kind") or "") == "web"]
        for job in web_jobs:
            # 限流的任务持久化为排队中；由心跳到期后重新派发。旧下载线程的快照不能覆盖它。
            if tasks.waiting_until(job):
                continue
            media_id = int(job["id"])
            task = web_download.get(self._web_owner(), media_id)
            if task is None:
                current = str(job.get("status") or "")
                with self._web_batch_lock:
                    owned = media_id in self._web_batch_pending
                stale = _seconds_stale(job.get("updated_at") or "")
                # 名单里有它 = 批次正拿着（排队 / 正在解析 / 刚起下载，任务还没注册）。
                # 这个空档里状态可能还停在「排队」或刚变成「下载中」，都不该判死；
                # 串行批量下载时，后面的集可能等上数小时。由持有队列的线程负责收尾。
                if owned and current in ("queued", "downloading"):
                    continue
                if current == "queued":
                    # 名单里没有也不立刻判死：跨进程的请求可能慢半拍。给 90 秒宽限。
                    if stale > 90:
                        self.store.set_status(
                            media_id, "failed",
                            error="排队太久没有开始，可能被打断了，请回到播放器重新点下载",
                            allow_from=("queued",),
                        )
                    continue
                if current == "processing":
                    # 归档线程接手后会从注册表摘掉任务，这不是中断。
                    # 但进程重启后归档线程已经没了，任务会永远停在「正在整理」：
                    # 只有确认没有归档在跑，才补排一次（归档会自己认出「已入库」）。
                    with _ARCHIVE_LOCK:
                        archiving = (self._web_owner(), media_id) in _ARCHIVING
                    if not archiving:
                        self._schedule_archive(media_id)
                    continue
                # 进程重启后线程没了，地址也只活在内存里，只能让人重新点一次。
                from .observability import LOG

                LOG.warning(
                    "web job lost: id=%s progress=%s pending=%s threads=%s",
                    media_id, job.get("progress"), media_id in self._web_batch_pending,
                    sum(1 for t in _BATCH_THREADS if t.is_alive()),
                )
                self.store.set_status(
                    media_id, "failed",
                    error="下载已中断（程序重启或任务被清理），请回到播放器重新点「下载」",
                    allow_from=("downloading",),
                )
                continue
            snap = task.snapshot()
            speed = float(snap.get("speed") or 0)
            remaining = max(0, int(snap.get("bytes") or 0))
            total_bytes = int(task.total_bytes or 0)
            if total_bytes:
                remaining = max(0, total_bytes - int(snap.get("bytes") or 0))
            live[media_id] = {
                "dlspeed": int(speed),
                "upspeed": 0,
                "eta": int(remaining / speed) if speed > 0 and remaining else 0,
                "state": str(snap.get("status") or ""),
                "paused": bool(snap.get("paused")),
                "seeds": 0,
                "size": total_bytes,
                # 已下载字节与分片进度：界面要显示「12/48 分片」而不只是百分比。
                "downloaded": int(snap.get("bytes") or 0),
                "segments": int(snap.get("segments") or 0),
                "done_segments": int(snap.get("done_segments") or 0),
            }
            if snap.get("status") == "failed":
                with self._web_batch_lock:
                    # 批次可能还有备用线路，只有负责换线的线程知道何时最终失败。
                    if media_id not in self._web_batch_pending and web_download.get(self._web_owner(), media_id) is task:
                        wait = tasks.limit_seconds(snap.get("error"))
                        if wait and self._defer_web(job, time.time() + wait + 1):
                            continue
                        if not wait and self.config().get("web_fallback") and tasks.web_ref(job):
                            if self._defer_web(job, time.time(), attempted=False):
                                continue
                        self.store.set_status(
                            media_id, "failed",
                            error=str(snap.get("error") or "下载失败"),
                            progress=float(snap.get("progress") or 0),
                            allow_from=("queued", "downloading"),
                        )
            elif snap.get("status") == "done":
                # 这一拍拿到的 job 可能是归档前的快照：先看一眼现状，已经入库的别倒回去。
                # 这里不写 processing，交给归档线程写：否则归档刚置 ready，这一拍又把
                # 它改回 processing，界面就永远停在「正在整理」。
                if str((self.store.job(media_id) or {}).get("status") or "") == "ready":
                    continue
                self._schedule_archive(media_id)
            else:
                # 只从「排队/下载中」推到下载中：如果归档已经把它置成 processing/ready，
                # 这一拍是旧快照，写下去就会出现「下完了又变下载中」。
                self.store.set_status(
                    media_id, "downloading",
                    progress=float(snap.get("progress") or 0),
                    error="",
                    allow_from=("queued", "downloading"),
                )
        active = [job for job in active if str(job.get("source_kind") or "") != "web"]
        # 归档失败以前会让任务永远停在 failed，刷新也不再处理。给一个限频的自动重试，
        # 文件晚一点就绪、或 qB 当时还没写好 content_path 都能自己恢复；
        # 重试到上限就停，免得一个真坏掉的任务每 30 秒空转一次，按钮始终可用。
        archived_web: dict[int, dict[str, dict[str, Any]]] = {}
        for job in jobs:
            # 网站单集可以按集核实。BT 合集有一行文件不能证明整季齐全，
            # 旧版「已入库」错误也必须重新逐集核对，不能凭报错删除任务。
            if job.get("status") == "failed" and job.get("source_kind") == "web" and job.get("episode_key"):
                anime_id = int(job["anime_id"])
                if anime_id not in archived_web:
                    archived_web[anime_id] = {
                        str(row["episode_key"]): row for row in self.store.files_for_anime(anime_id)
                    }
                recorded = archived_web[anime_id].get(str(job["episode_key"]))
                if (recorded and int(recorded.get("media_id") or 0) == int(job["id"])
                        and Path(str(recorded.get("file_path") or "")).is_file()):
                    self.store.set_status(
                        job["id"], "ready", progress=100, error="", archive_retries=0,
                        allow_from=("failed",),
                    )
                    continue
            if (
                job.get("status") == "failed"
                and str(job.get("error") or "").startswith("归档失败")
                and not tasks.archive_blocked(job.get("error"))
                and _seconds_stale(job.get("updated_at") or "") > 30
            ):
                if job.get("anime_id") and job.get("episode_key"):
                    recorded = self.store.file_for(job["anime_id"], job["episode_key"])
                    if recorded and Path(recorded["file_path"]).is_file() and not re.match(
                            r"follow:[1-9]\d*:", job.get("source_ref") or ""):
                        continue
                attempts = int(job.get("archive_retries") or 0)
                if attempts >= MAX_ARCHIVE_RETRIES:
                    continue
                if job.get("anime_id") and not job.get("episode_key"):
                    files = self._annotate_files(self.store.files_for_anime(job["anime_id"]))
                    probe = dict(job)
                    self._classify_jobs(job["anime_id"], [probe], files)
                    if probe.get("history_reason"):
                        continue
                updated = self.store.set_status(
                    job["id"], "processing", error="", archive_retries=attempts + 1,
                    allow_from=("failed",),
                )
                if (updated or {}).get("status") == "processing":
                    self._schedule_archive(int(job["id"]))
        if not active:
            return live
        for job in active:
            if job["status"] == "processing":
                with _ARCHIVE_LOCK:
                    if self._archive_slot(job["id"]) in _ARCHIVING:
                        continue
            client = self._task_client(job)
            torrent_hash = str(job.get("torrent_hash") or "")
            if not torrent_hash:
                continue
            try:
                task = client.torrent(torrent_hash)
            except QBError as error:
                if isinstance(client, Builtin):
                    self.store.set_status(job["id"], "failed", error=str(error),
                                          allow_from=("queued", "downloading", "processing"))
                # 下载器暂时不可用时不改状态，避免把「qB 关着」误判成「任务失败」。
                continue
            if task is None:
                self.store.set_status(
                    job["id"], "failed", error="qBittorrent 里找不到这个任务，可能被手动删除了",
                    allow_from=("queued", "downloading", "processing"),
                )
                continue
            size = int(task.get("size") or 0)
            live[int(job["id"])] = {
                "dlspeed": int(task.get("dlspeed") or 0),
                "upspeed": int(task.get("upspeed") or 0),
                "eta": int(task.get("eta") or 0),
                "state": str(task.get("state") or ""),
                "paused": is_paused_state(task.get("state") or ""),
                "seeds": int(task.get("num_seeds") or 0),
                "size": size,
                "downloaded": int(size * float(task.get("progress") or 0)),
                "segments": 0,
                "done_segments": 0,
            }
            progress = float(task.get("progress") or 0) * 100
            status = map_qb_state(str(task.get("state") or ""), task.get("progress") or 0)
            if status == "failed":
                message = "文件缺失，可能被移动或删除" if task.get("state") == "missingFiles" else "下载出错"
                self.store.set_status(
                    job["id"], "failed", error=message, progress=progress,
                    allow_from=("queued", "downloading", "processing"),
                )
                continue
            # 30 分钟没有任何进度就提示可能没人做种。
            if (
                status == "downloading"
                and progress <= 0.1
                and _seconds_stale(job.get("created_at") or "") > 1800
            ):
                self.store.set_status(
                    job["id"], "downloading", progress=progress,
                    error="长时间没有速度，可能没人在做种",
                    allow_from=("queued", "downloading"),
                )
                continue
            # 旧快照不能把已入库的任务推回「整理中/下载中」，也不能清掉失败原因。
            updated = self.store.set_status(
                job["id"], status, progress=progress, error="",
                allow_from=("queued", "downloading", "processing"),
            )
            # 只有真的写成了「整理中」才排归档：已经 ready 的任务别再重跑一遍。
            if status == "processing" and str((updated or {}).get("status") or "") == "processing":
                self._schedule_archive(int(job["id"]))
        return live

    def sync_all(self) -> None:
        """推进当前库里所有需要动的任务，不依赖前端正好停在哪一页。

        以前进度和归档只在有人打开/切换页签触发 ``state()`` 时才前进：
        页面不开着，下载下完了也没人去归档，失败的也不重试。
        后台心跳周期性调用这里， ``_sync`` 会顺带处理归档重试的调度。
        """
        self._sync(self.store.jobs_for_sync())

    # ---- 归档（remux + 抽字幕）-----------------------------------------

    def _split_compilation_files(
        self, files: list[Any], paths: dict[str, Any], anime_id: int, job: dict[str, Any]
    ) -> tuple[list[Any], Any]:
        """合集单文件（整季一个视频、每集一个章节）按章节无损拆成单集。

        VCB 这类发布把整季拼成一个文件、章节名里带集数；按文件名找集数会
        一无所获。这里只在文件名/标题都认不出集数时尝试，并且要求主文件
        明显大于其余文件（特典/CD），避免把普通的单集任务误拆。拆出来的
        文件名带「番名 - 01」，后续流程照常按名字认集数；失败时原样返回，
        让常规的错误提示继续生效。
        """
        try:
            ordered = sorted(files, key=lambda path: path.stat().st_size, reverse=True)
        except OSError:
            return files, None
        if not ordered:
            return files, None
        main = ordered[0]
        if len(ordered) > 1 and main.stat().st_size < 3 * ordered[1].stat().st_size:
            return files, None
        try:
            chapter_list = media_tools.chapters(main)
            numbered = media_tools.episode_numbers_from_chapters(chapter_list)
        except media_tools.MediaError:
            return files, None
        if not numbered:
            return files, None
        anime = self.db.get_anime(anime_id) or {}
        safe = media_tools.safe_name(
            anime.get("display_name") or anime.get("name_cn") or anime.get("name")
            or str(job.get("torrent_name") or ""), fallback="合集",
        )
        split_dir = tempfile.TemporaryDirectory(prefix=".chapter-split-", dir=paths["download_root"])
        split_files: list[Path] = []
        try:
            ends = [float(item["end"]) for item in sorted(chapter_list, key=lambda item: item["start"])]
            for index, (number, chapter) in enumerate(numbered):
                start = 0.0 if index == 0 else float(chapter["start"])
                end = float(numbered[index + 1][1]["start"]) if index + 1 < len(numbered) else (
                    ends[-1] if ends else float(chapter["end"])
                )
                if end <= start:
                    continue
                destination = Path(split_dir.name) / f"{safe} - {number:02d}.mp4"
                media_tools.split_by_chapter(main, destination, start, end)
                split_files.append(destination)
        except (media_tools.MediaError, OSError):
            for path in split_files:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
            split_dir.cleanup()
            return files, None
        if len(split_files) < 2:
            split_dir.cleanup()
            return files, None
        return split_files, split_dir.cleanup

    def _schedule_archive(self, media_id: int) -> None:
        with _ARCHIVE_LOCK:
            key = (self._web_owner(), int(media_id))
            if key in _ARCHIVING:
                return
            _ARCHIVING.add(key)
        threading.Thread(target=self._archive_job, args=(media_id,), daemon=True).start()

    def _archive_job(self, media_id: int) -> None:
        try:
            self._archive(media_id)
        except _ArchiveCancelled:
            return
        except (OfflineError, media_tools.MediaError, QBError) as error:
            try:
                self._mark_archive_failed(media_id, error)
            except Exception:  # noqa: BLE001 - 库被切走/删掉时只能放弃记录
                pass
        except Exception as error:  # noqa: BLE001 - 后台线程必须兜住一切，否则任务永远卡在 processing
            try:
                self._mark_archive_failed(media_id, error)
            except Exception:  # noqa: BLE001
                pass
        finally:
            with _ARCHIVE_LOCK:
                _ARCHIVING.discard((self._web_owner(), int(media_id)))
            self._clear_archive_abort(media_id)
        job = self.store.job(media_id)
        if job and job["status"] == "ready" and str(job["source_ref"]).startswith("follow:"):
            for sub in self.store.subscriptions(job["anime_id"]):
                if sub["enabled"] and self.store.follow_state(sub["id"]).get("policy", {}).get("notify"):
                    fp.notify(f"{sub['keyword']} · 第 {job['episode_key'][2:]} 集已入库")
                    break

    def _mark_archive_failed(self, media_id: int, error: Exception) -> None:
        """记失败，并把「还剩几次自动重试 / 已经停止」写进错误信息。

        提示必须能指导下一步：还在重试窗口里就说明会自动再试；到了上限就
        明确说自动重试已停、要用户处理什么之后点「重试归档」。
        """
        job = self.store.job(media_id)
        # 已经入库的任务不再改成失败：归档可能被排两次，后一次看到的目录已经清空。
        if str((job or {}).get("status") or "") == "ready":
            return
        attempts = int((job or {}).get("archive_retries") or 0)
        if tasks.archive_blocked(f"归档失败：{error}"):
            suffix = "（已停止自动重试，处理后可手动重试归档）"
        elif attempts >= MAX_ARCHIVE_RETRIES:
            suffix = (
                f"（已自动重试 {MAX_ARCHIVE_RETRIES} 次仍未成功，自动重试已停止："
                "按上面的提示处理后点「重试归档」）"
            )
        elif attempts:
            suffix = f"（已自动重试 {attempts}/{MAX_ARCHIVE_RETRIES}，稍后还会自动再试）"
        else:
            suffix = "（点「重试归档」可以立即再试一次）"
        self.store.set_status(
            media_id, "failed", error=f"归档失败：{error}{suffix}",
            allow_from=("queued", "downloading", "processing", "failed"),
        )

    def _resolve_files(
        self, task: dict[str, Any] | None, job: dict[str, Any], download_root: str
    ) -> list[Path]:
        """定位这个任务落地的视频文件。

        ``content_path`` 没就绪时，**只**按种子名去下载目录里找同名文件/文件夹。
        旧逻辑是「取下载目录里 mtime 最新的那个视频」，同时下两部番时会抓到
        另一部番的成品，然后被 remux 进当前番的目录、按当前番的集数命名 ——
        宁可报错让人处理，也不能把内容写到错误的位置。
        """
        content = str((task or {}).get("content_path") or "")
        exact = Path(content)
        if exact.is_file():
            return [exact] if exact.suffix.lower() in media_tools.VIDEO_SUFFIXES else []
        if content and exact.is_dir():
            return media_tools.video_files(exact)
        folder = Path(
            str((task or {}).get("save_path") or job.get("save_path") or download_root)
        )
        name = str((task or {}).get("name") or job.get("torrent_name") or "").strip()
        if not name:
            return []
        target = folder / name
        if target.is_file():
            return [target] if target.suffix.lower() in media_tools.VIDEO_SUFFIXES else []
        if target.is_dir():
            return media_tools.video_files(target)
        return []

    def _archive_directory(self, root: Path, anime_id: int, title: str) -> Path:
        suffix = f" [bgm-{anime_id}]"
        name = media_tools.safe_name(title, limit=80 - len(suffix))
        # Keep the component within the byte limit of common Unix filesystems.
        name = name.encode("utf-8")[:254 - len(suffix)].decode("utf-8", "ignore").rstrip(" .")
        folder_name = name + suffix
        if PureWindowsPath(folder_name).is_reserved():
            folder_name = "_" + folder_name
        with _ARCHIVE_LOCK:
            matches = [path for path in root.iterdir() if path.name.casefold().endswith(suffix)]
            if len(matches) > 1:
                raise OfflineError(f"媒体库里有多个 Bangumi #{anime_id} 的目录，请保留一个后重试")
            target = matches[0] if matches else root / folder_name
            if target.resolve() != target or (target.exists() and not target.is_dir()):
                raise OfflineError(f"归档目录被占用：{target}")
            if matches and any(
                row["anime_id"] != anime_id and Path(row["file_path"]).parent.resolve() == target
                for row in self.store.all_files()
            ):
                raise OfflineError(f"归档目录已有其他番剧的文件记录：{target}")
            target.mkdir(exist_ok=True)
            return target

    @staticmethod
    def _publish_archive_file(source: Path, destination: Path) -> None:
        """Publish a complete file only if its destination is free."""
        try:
            if os.name == "nt":
                source.rename(destination)  # Windows rename fails if the target exists.
            else:
                os.link(source, destination)
        except FileExistsError as error:
            raise OfflineError(f"归档冲突，已保留原文件：{destination}") from error

    def _check_archive_targets(self, anime_id: int, key: str, video: Path, subtitle: Path, upgrade=0) -> None:
        existing = self.store.file_for(anime_id, key)
        if upgrade and (not existing or existing["media_id"] != upgrade or not Path(existing["file_path"]).is_file()):
            raise OfflineError("原版本已经变化，已停止升级")
        if not upgrade and existing and Path(existing["file_path"]).is_file():
            raise ArchiveAlreadyInLibrary(
                f"这一集已入库，已保留原文件：{existing['file_path']}",
                file_id=int(existing.get("id") or 0),
                file_path=str(existing.get("file_path") or ""),
                owner_media_id=int(existing.get("media_id") or 0),
            )
        for target in (video, subtitle):
            if os.path.lexists(target):
                raise OfflineError(f"归档冲突，已保留原文件：{target}")

    def _ingest_episode(
        self, source: Path, target_dir: Path, label: str, anime_id: int,
        key: str, media_id: int, *, extract_fonts: bool,
    ) -> None:
        job = self.store.job(media_id) or {}
        ref = str(job.get("source_ref") or "")
        upgrade = 0
        if ref.startswith("follow:") and key == job.get("episode_key"):
            _, previous, season, number, *_ = ref.split(":")
            upgrade = int(previous)
            if int(season):
                label = f"S{int(season):02d}E{int(number):02d}"
            if upgrade:
                label += f" - v{media_id}"
        video = target_dir / f"{label}.mp4"
        subtitle = target_dir / f"{label}.ass"
        self._check_archive_targets(anime_id, key, video, subtitle, upgrade)
        with tempfile.TemporaryDirectory(prefix=".archive-", dir=target_dir) as temporary:
            staging = Path(temporary)
            info = media_tools.probe(source)
            result = media_tools.remux(source, staging / video.name, codec=info["codec"])
            extracted = media_tools.extract_subtitle(
                source, staging / subtitle.name, language=self._subtitle_language(job), archive=True,
            )
            if extracted:
                subtitle = target_dir / Path(extracted).name
            fonts = media_tools.extract_font_attachments(source, staging / "_fonts") if extract_fonts else []

            with _ARCHIVE_LOCK:
                current_root = Path(offline_config.resolved(self.config())["media_root"]).resolve()
                if target_dir.parent != current_root:
                    raise OfflineError("归档期间媒体库目录已切换，请重试归档")
                if target_dir.resolve() != target_dir:
                    raise OfflineError(f"归档期间目标目录已变更：{target_dir}")
                published: list[Path] = []
                try:
                    with self.db.transaction():
                        # 用户可能刚点了「移除」：写入媒体库前最后确认一次。
                        if self._archive_cancelled(media_id):
                            raise _ArchiveCancelled()
                        self._check_archive_targets(anime_id, key, video, subtitle, upgrade)
                        if extracted:
                            self._publish_archive_file(Path(extracted), subtitle)
                            published.append(subtitle)
                        self._publish_archive_file(Path(result["path"]), video)
                        published.append(video)
                        self.store.replace_file(
                            anime_id=anime_id, episode_key=key, file_path=str(video),
                            file_size=result["size"], duration_ms=info["duration_ms"],
                            media_id=media_id, subtitle_path=str(subtitle) if extracted else "",
                        )
                        # 写记录的同时也可能被删：这里再确认，抛出去让事务回滚。
                        if self._archive_cancelled(media_id):
                            raise _ArchiveCancelled()
                except Exception:
                    self._rollback(published)
                    raise

                if fonts:
                    font_dir = target_dir / "_fonts"
                    try:
                        font_dir.mkdir(exist_ok=True)
                        if font_dir.resolve() != font_dir:
                            return
                        for font in map(Path, fonts):
                            try:
                                self._publish_archive_file(font, font_dir / font.name)
                            except (OfflineError, OSError):
                                continue  # Preserve existing fonts. Attachments are optional.
                    except OSError:
                        pass

    @staticmethod
    def _subtitle_language(job: dict[str, Any]) -> str:
        parts = str(job.get("source_ref") or "").split(":")
        return parts[4] if len(parts) >= 5 and parts[0] == "follow" and parts[4] in ("简", "繁") else ""

    def repair_subtitle(self, file_id: int) -> dict[str, Any]:
        """旧订阅只从原任务的唯一视频补字幕，不替换视频、续播记录或已有字幕。"""
        row = self.store.file(file_id)
        job = self.store.job(row["media_id"]) if row and row.get("media_id") else None
        if not job or not str(job.get("source_ref") or "").startswith("follow:") or (
                job["anime_id"], job["episode_key"]) != (row["anime_id"], row["episode_key"]):
            raise OfflineError("未找到匹配的单集订阅任务")
        video = Path(row["file_path"])
        paths = offline_config.resolved(self.config())
        if not video.is_file() or video.resolve().parent.parent != Path(paths["media_root"]).resolve():
            raise OfflineError("请先连接原媒体库")
        if row["subtitle_path"] and Path(row["subtitle_path"]).is_file():
            return {"ok": True, "subtitle_path": row["subtitle_path"]}
        root = Path(job.get("save_path") or paths["download_root"]).resolve()
        name = str(job.get("torrent_name") or "")
        if not name or name in (".", "..") or Path(name).name != name or not _is_within((root / name).resolve(), root):
            raise OfflineError("原下载任务的文件名不可用")
        task = None
        if job.get("source_kind") == "builtin":
            digest = str(job.get("torrent_hash") or "")
            if not re.fullmatch(r"[0-9a-fA-F]{40}", digest):
                raise OfflineError("内置下载任务标识不可用")
            folder = Builtin(root).root / digest
            if folder.resolve() != folder:
                raise OfflineError("原下载目录已变化")
            task = {"save_path": str(folder)}
        sources = self._resolve_files(task, job, str(root))
        parts = job["source_ref"].split(":")
        if len(parts) == 6:
            sources = [f for f in sources if hashlib.sha256(f.name.encode()).hexdigest() == parts[-1]]
        if len(sources) != 1 or not _is_within(sources[0].resolve(), root):
            raise OfflineError("未找到原下载文件，无法补提字幕")
        with tempfile.TemporaryDirectory(prefix=".subtitle-", dir=video.parent) as temp:
            try:
                extracted = media_tools.extract_subtitle(
                    sources[0], Path(temp) / "track.ass", language=self._subtitle_language(job), archive=True,
                )
            except media_tools.MediaError as error:
                raise OfflineError(str(error)) from error
            if not extracted:
                raise OfflineError("原片没有可提取的字幕，请检查画面是否自带字幕或更换版本")
            target = video.with_suffix(Path(extracted).suffix)
            with _ARCHIVE_LOCK:
                published = []
                try:
                    with self.db.transaction():
                        latest = self.store.file(file_id) or {}
                        fields = ("media_id", "file_path", "subtitle_path", "anime_id", "episode_key")
                        if (self._migration_running() or not video.is_file()
                                or any(latest.get(k) != row.get(k) for k in fields)):
                            raise OfflineError("媒体库已变化，请刷新后重试")
                        self._publish_archive_file(Path(extracted), target)
                        published.append(target)
                        with self.db.connect() as db:
                            db.execute("UPDATE local_files SET subtitle_path=? WHERE id=?", (str(target), file_id))
                except Exception:
                    self._rollback(published)
                    raise
        return {"ok": True, "subtitle_path": str(target)}

    def _web_sources(self, media_id: int) -> list[Path]:
        """网站资源任务的成品：直链是 video.mp4，HLS 是本地重建的 playlist.m3u8。"""
        folder = self._web_folder(media_id)
        for name in (web_download.DIRECT_NAME, web_download.PLAYLIST_NAME):
            path = folder / name
            if path.is_file() and path.stat().st_size > 0:
                return [path]
        raise OfflineError(
            "下载目录里没有这一集的成品，可能上次没下完：回到播放器重新点一次「下载」"
        )

    def _archive(self, media_id: int) -> None:
        job = self.store.job(media_id)
        if not job:
            return
        if self._archive_cancelled(media_id):
            return
        # 正在换目录：等它结束再读配置，免得按旧目录算出的路径把文件写回旧库。
        self._wait_for_migration()
        config = self.config()
        paths = offline_config.ensure_dirs(config)
        if not paths["ok"]:
            raise OfflineError(str(paths.get("error") or "媒体库目录不可写"))
        if str(job.get("source_kind") or "") == "web":
            # 归档可能被排了两次（心跳和请求线程各一次）。第一次已经把成品入库并
            # 清掉中转目录，第二次再来时目录是空的——这时必须认「已完成」，不能判失败。
            if str(job.get("status") or "") == "ready":
                return
            updated = self.store.set_status(
                media_id, "processing", progress=100, error="",
                allow_from=("queued", "downloading", "failed", "processing"),
            )
            # 这一瞬间被另一条归档线程置成 ready：认「已完成」，不要再往下走。
            if str((updated or {}).get("status") or "") == "ready":
                return
            # 网站资源没有下载器可问，成品就在自己的临时目录里；找不到就是没下完。
            try:
                files = self._web_sources(media_id)
            except OfflineError:
                # 两次归档撞在一起时，先跑完的那次已经入库并清掉了临时目录。
                # 这一集确实已经在库里，就不是失败。
                recorded = self.store.file_for(int(job["anime_id"]), str(job.get("episode_key") or ""))
                if recorded and Path(str(recorded.get("file_path") or "")).is_file():
                    self.store.set_status(media_id, "ready", progress=100, error="")
                    return
                raise
            try:
                self._archive_into_library(job, files, paths)
            finally:
                web_download.drop(self._web_owner(), media_id)
            web_download.clear_folder(self._web_folder(media_id))
            return
        torrent_hash = str(job.get("torrent_hash") or "")
        client = self._task_client(job)
        files: list[Any] = []
        # qB 报 100% 到文件真正落盘/重命名之间有一小段窗口，content_path 可能还没指向成品。
        # 后台线程里短轮询等它就绪，并确认大小稳定，避免读到半成品或误判成永久失败。
        for _attempt in range(10):
            try:
                task = client.torrent(torrent_hash) if torrent_hash else None
                if isinstance(client, Builtin) and task["progress"] < 1:
                    time.sleep(1)
                    continue
            except QBError:
                if isinstance(client, Builtin):
                    raise
                task = None
            candidates = self._resolve_files(task, job, paths["download_root"])
            if candidates:
                before = [item.stat().st_size for item in candidates]
                time.sleep(1)
                after = [item.stat().st_size for item in candidates if item.exists()]
                if before == after and any(before):
                    files = candidates
                    break
            time.sleep(1)
        if not files:
            raise OfflineError(
                "下载目录里没有找到这个任务的视频文件：确认 qBittorrent 里这个任务已完成、"
                "文件还在下载目录（被移走或改名过就放回原处），再点「重试归档」"
            )
        self._archive_into_library(job, files, paths)
        if not config.get("seed_after_done") and not (len(files) > 1 and tasks.origin(job) == "自动订阅"):
            # 不保留做种时，归档完就清掉原始文件，免得同一集占两份空间。
            try:
                client.delete([torrent_hash], delete_files=True)
            except QBError:
                pass

    def _archive_into_library(self, job: dict[str, Any], files: list[Any], paths: dict[str, Any]) -> None:
        """把已经落地的视频文件封装进媒体库；BT 和网站资源共用这一段。"""
        media_id = int(job["id"])
        anime_id = int(job["anime_id"])
        done_keys = {
            str(row["episode_key"])
            for row in self.store.files_for_anime(anime_id)
            if int(row.get("media_id") or 0) == media_id and Path(str(row.get("file_path") or "")).is_file()
        }
        duplicates = 0
        anime = self.db.get_anime(anime_id) or {}
        target_dir = self._archive_directory(
            Path(paths["media_root"]).resolve(), anime_id,
            anime.get("display_name") or anime.get("name_cn") or anime.get("name") or job.get("torrent_name"),
        )
        # 用户明确指定的集数是权威信息，只对单文件任务生效（多文件任务一个 key
        # 会把整季都写到同一集上）。
        explicit_key = str(job.get("episode_key") or "").strip()
        title_key = ""
        if str(job.get("source_ref") or "").startswith("follow:") and len(files) != 1:
            subs = self.store.subscriptions(anime_id)
            sub = next((s for s in subs if s["enabled"]), subs[0] if subs else None)
            policy = self.store.follow_state(sub["id"]).get("policy", {}) if sub else {}
            parts = job["source_ref"].split(":")[:5]
            expected = {int(n) for n in [explicit_key[2:], *parts[3:4]] if n.isdigit()}
            selected = tasks.episode_variant(files, policy, expected)
            if not selected:
                raise OfflineError("订阅命中多视频，无法唯一确认同集版本。请调整追番偏好或手动选择单集")
            files = [selected]
            # 补字幕也要使用相同版本，避免后续修改偏好导致时间轴错位。
            if len(parts) == 4:
                parts.append("")
            self.store.update_job(media_id, source_ref=":".join(parts + [hashlib.sha256(selected.name.encode()).hexdigest()]))
        if not explicit_key:
            from_title = media_tools.episode_number(
                str(job.get("source_title") or job.get("torrent_name") or "")
            )
            if from_title > 0:
                title_key = media_tools.episode_key(from_title)
        made = 0
        already = 0
        broken = 0
        fonts_done = False
        # 合集单文件（整季一个视频、每集一个章节）按章节无损拆成单集再入库。
        # 拆出来的临时文件名带「番名 - 01」，后面的流程照常按名字认集数。
        split_cleanup = None
        if not explicit_key:
            try:
                files, split_cleanup = self._split_compilation_files(files, paths, anime_id, job)
            except media_tools.MediaError:
                pass
        try:
            for source in files:
                kind, number = media_tools.episode_identity(source.name)
                if explicit_key and len(files) == 1:
                    # 文件名里的数字可能是「10-bit」这类噪声；用户点的是哪一集就存哪一集。
                    key = explicit_key
                    label = media_tools.label_for_key(key) or media_tools.safe_name(source.stem)
                elif number > 0:
                    # 特别篇写 1:N，和收藏里「特别篇 02」那一格对得上，不再占本篇的位置。
                    key = media_tools.episode_key(number, kind)
                    label = media_tools.episode_filename(number, kind)
                elif len(files) == 1 and title_key:
                    key = title_key
                    label = media_tools.label_for_key(key) or media_tools.safe_name(source.stem)
                else:
                    # 多文件任务认不出集数就跳过，硬塞给某一集只会把别的集覆盖掉。
                    key = ""
                    label = ""
                if not key:
                    continue
                if key in done_keys:
                    # 重试时跳过已入库的集，不重复封装，也不把重试跑成全量返工。
                    already += 1
                    continue
                try:
                    self._ingest_episode(
                        source, target_dir, label, anime_id, key, media_id, extract_fonts=not fonts_done,
                    )
                except ArchiveAlreadyInLibrary as error:
                    # 这一集已经在库里了。分两种情况：
                    # 1) 文件行还挂在另一条「活着的」任务上 —— 本条是重复任务（重下同一集），
                    #    收掉自己就行，绝不能把文件行抢过来，否则原来那条的卡片会失去文件；
                    # 2) 文件行没有归属（或归属的任务已经没了）—— 接回本条，计成已入库。
                    owner = int(error.owner_media_id or 0)
                    if owner and owner != media_id and self.store.job(owner) is not None:
                        # 一集重复不能让整季提前退场，后面可能还有新集。
                        duplicates += 1
                        already += 1
                        continue
                    if error.file_id:
                        self.store.relink_file(error.file_id, media_id)
                    already += 1
                    continue
                except media_tools.MediaError as error:
                    # 单个文件坏掉不该让整季任务失败，剩下的继续处理；但数量要记下来，
                    # 全是封装失败时不能报成「认不出集数」，那会把人引到错误的方向。
                    if len(files) == 1 and isinstance(error, media_tools.SubtitleError):
                        raise OfflineError(str(error)) from error
                    broken += 1
                    continue
                # 同一个字幕组的合集里每集附件都一样，抽一次就够，别重复读十几遍原片。
                fonts_done = True
                made += 1
            ingested = made + already
        finally:
            if split_cleanup:
                split_cleanup()
        if not ingested:
            if broken:
                raise OfflineError(
                    f"{broken} 个文件封装失败，可能已损坏或编码不受支持："
                    "换一条种子，或确认磁盘还有空间"
                )
            raise OfflineError(
                "这些文件名里认不出集数：在下载器里把文件名改成「番名 - 01」这类带集数的格式，"
                "再点「重试归档」"
            )
        if ingested < len(files):
            # 部分入库不能算完成：差着的集数用户看不到，还以为整季都在媒体库里。
            # 抛错走统一的失败记录（计入自动重试次数），已入库的集保持原样，
            # 重试时上面按 key 跳过，不会重复封装。
            reason = f"，其中 {broken} 个封装失败" if broken else ""
            raise OfflineError(
                f"只入库 {ingested}/{len(files)} 集{reason}：认不出集数的文件在下载器里改名成"
                "「番名 - 01」这类格式，然后点「重试归档」，已入库的集会跳过"
            )
        if self._archive_cancelled(media_id):
            raise _ArchiveCancelled()
        if duplicates == len(files) and not done_keys:
            self.store.delete_job(media_id)
            return
        self.store.set_status(media_id, "ready", progress=100, error="", archive_retries=0)

    @staticmethod
    def _annotate_files(files: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """给每一集标上「现在还能不能播」。

        只做读取层的判断，不改数据库：外接盘临时没插、文件被搬到别处，插回来
        或搬回去就该自动恢复，直接在库里写成 missing 反而要人工修。代价是
        每次 state 请求都 stat 一遍这个番的文件（一般几十行，可以忽略）。
        """
        for row in files:
            video = str(row.get("file_path") or "")
            row["exists"] = bool(video) and Path(video).is_file()
            subtitle = str(row.get("subtitle_path") or "")
            row["has_subtitle"] = bool(subtitle) and Path(subtitle).is_file()
        return files

    def library(self) -> dict[str, Any]:
        """「我的库」聚合：按番分组已入库文件，纯读，供媒体库视图一次拉全。"""
        files = self.store.all_files()
        root = offline_config.resolved(self.config())["media_root"]
        disk: dict[str, Any] = {"media_root": root}
        try:
            usage = shutil.disk_usage(root)
            disk["free_gb"] = round(usage.free / (1 << 30), 1)
            disk["total_gb"] = round(usage.total / (1 << 30), 1)
        except OSError:
            pass

        grouped: dict[int, list[dict[str, Any]]] = {}
        for row in files:
            grouped.setdefault(int(row.get("anime_id") or 0), []).append(row)

        # 正在下载的任务也要进媒体库：否则从动漫库进来只看到「已入库」的番，
        # 刚点完批量下载反而什么都没有，用户会以为没开始。
        pending: dict[int, list[dict[str, Any]]] = {}
        items: list[dict[str, Any]] = []
        with self.store.db.connect() as db:
            for row in db.execute(
                "SELECT id, anime_id, episode_key, status, progress, updated_at, source_kind, source_ref, error "
                "FROM local_media WHERE anime_id > 0 AND status IN ('queued','downloading','processing','failed')"
            ):
                pending.setdefault(int(row["anime_id"]), []).append(dict(row))

            for anime_id in sorted(set(grouped) | set(pending)):
                rows = grouped.get(anime_id, [])
                attempts = pending.get(anime_id, [])
                jobs = [j for j in attempts if j["status"] != "failed"]
                anime = db.execute(
                    "SELECT name, name_cn, image_url, collection_type, episode_count, watched_episodes, episodes"
                    " FROM anime WHERE id = ?",
                    (anime_id,),
                ).fetchone()
                info = dict(anime) if anime else {}
                ordered = sorted(rows, key=lambda row: media_tools.key_sort_value(row.get("episode_key")))
                playable = [row for row in ordered if Path(str(row.get("file_path") or "")).is_file()]
                tasks.classify(attempts, playable, int(info.get("episode_count") or 0))
                failed = [j for j in attempts if j["status"] == "failed" and not j["history_reason"]]
                if not playable and not jobs and not failed:
                    continue  # 文件全不在了、也没在下载的番不进媒体库

                # 已看集合：watched_episodes 里混着旧格式（bgm:123），用该番的
                # episodes 资料把这类 key 换算成统一的「类型:集数」再比。
                try:
                    raw_watched = {str(key) for key in json.loads(info.get("watched_episodes") or "[]")}
                except ValueError:
                    raw_watched = set()
                key_map: dict[str, str] = {}
                try:
                    for episode in json.loads(info.get("episodes") or "[]"):
                        if isinstance(episode, dict) and episode.get("key"):
                            key_map[str(episode["key"])] = f"{int(episode.get('type') or 0)}:{int(episode.get('sort') or 0)}"
                except ValueError:
                    pass
                watched = {key_map.get(key, key) for key in raw_watched}

                def is_watched(row: dict[str, Any]) -> bool:
                    return str(row.get("episode_key")) in watched

                # 继续观看：优先「看了一半」里进度最深的；全没看过就从第一集开始
                started = [row for row in playable if 0 < int(row.get("resume_ms") or 0) < int(row.get("duration_ms") or 1)]
                continue_row = (
                    max(started, key=lambda row: int(row.get("resume_ms") or 0))
                    if started
                    else next((row for row in playable if not is_watched(row)), playable[0] if playable else None)
                ) or None
                size_bytes = sum(int(row.get("file_size") or 0) for row in playable)
                progress = (
                    round(sum(float(job.get("progress") or 0) for job in jobs) / len(jobs), 1) if jobs else 0.0
                )
                items.append({
                    "anime_id": anime_id,
                    "name": (
                        info.get("name_cn") or info.get("name")
                        or (jobs[0].get("torrent_name") if jobs else "") or f"番剧 {anime_id}"
                    ).strip(),
                    "cover": f"/api/covers/{anime_id}",
                    "collection_type": int(info.get("collection_type") or 0),
                    "episode_count": int(info.get("episode_count") or 0),
                    # 「已收 N 集」只数磁盘上真能播的文件，和详情页口径一致；
                    # 早期这里数的是数据库记录，手动删过文件后卡片会比详情多一集。
                    "file_count": len(playable),
                    "missing_count": len(ordered) - len(playable),
                    "watched_count": sum(1 for row in playable if is_watched(row)),
                    "size_bytes": size_bytes,
                    "continue_file_id": int(continue_row["id"]) if continue_row else 0,
                    "continue_episode_key": str((continue_row or {}).get("episode_key") or ""),
                    "continue_resume_ms": int((continue_row or {}).get("resume_ms") or 0),
                    # 正在下载的集数 / 平均进度：卡片上直接显示，不用点进去才知道。
                    "active_count": len(jobs),
                    "queued_count": sum(job["status"] == "queued" for job in jobs),
                    "processing_count": sum(job["status"] == "processing" for job in jobs),
                    "active_progress": progress,
                    # 失败的集数：卡片 meta 行红字提示，别等进了详情才发现
                    "failed_count": len(failed),
                    "failed_tasks": sum(not j["episode_key"] for j in failed),
                    "waiting_count": sum(bool(j["retry_at"]) for j in jobs),
                    "retry_at": min((j["retry_at"] for j in jobs if j["retry_at"]), default=0),
                    "last_updated": max(
                        [str(row.get("updated_at") or "") for row in rows]
                        + [str(job.get("updated_at") or "") for job in jobs]
                        + [j["updated_at"] for j in failed] + [""]
                    ),
                })
        items.sort(key=lambda item: item["last_updated"], reverse=True)
        return {"ok": True, "items": items, "disk": disk}

    def _classify_jobs(self, anime_id, jobs, files):
        total = int((self.db.get_anime(anime_id) or {}).get("episode_count") or 0)
        tasks.classify(jobs, [row for row in files if row["exists"]], total)
        owners = {row.get("media_id") for row in files}
        for job in jobs:
            if job["id"] in owners:
                job["cleanable"] = False

    def clear_history(self, anime_id, ids):
        """只删用户确认过、仍符合条件的失败行，不调用下载器或删文件。"""
        if not isinstance(ids, list) or not ids or any(type(i) is not int for i in ids):
            raise OfflineError("请先选择要整理的历史任务")
        chosen = set(ids)
        count = 0
        with _WEB_JOB_LOCK, _ARCHIVE_LOCK, self.db.transaction():
            jobs = self.store.jobs_for_anime(anime_id)
            self._classify_jobs(anime_id, jobs, self._annotate_files(self.store.files_for_anime(anime_id)))
            with self.db.connect() as db:
                for job in jobs:
                    if job["id"] not in chosen or not job.get("cleanable"):
                        continue
                    count += db.execute(
                        "DELETE FROM local_media WHERE id=? AND anime_id=? AND status='failed' "
                        "AND NOT EXISTS (SELECT 1 FROM local_files WHERE media_id=local_media.id)",
                        (job["id"], anime_id),
                    ).rowcount
        return {"ok": True, "removed": count}

    def state(self, anime_id: int, *, refresh: bool = True) -> dict[str, Any]:
        jobs = self.store.jobs_for_anime(int(anime_id))
        live: dict[int, dict[str, Any]] = {}
        if refresh:
            live = self._sync(jobs)
            jobs = self.store.jobs_for_anime(int(anime_id))
        for job in jobs:
            job["live"] = live.get(int(job["id"]), {})
            # 失败集能不能就地重试：网站资源只要当时留了「怎么再找到这一集」就行。
            job["retry_archive"] = self._can_rearchive_web(job)
            job["retryable"] = bool(
                str(job.get("source_kind") or "") == "web" and self._parse_web_ref(job)
            )
        self.maybe_auto_check()
        files = self._annotate_files(self.store.files_for_anime(int(anime_id)))
        self._classify_jobs(anime_id, jobs, files)
        # 文件不在了不算「可以播放」：详情页的手势、面板的播放按钮都据此判断，
        # 否则点下去只会拿到 404「本地文件不在了」。
        # 把下载任务的原始种子标题带给前端：播放器标题下能显示「原视频原名」，
        # local_files 本身不存这个字段（归档后的文件名已经格式化过）。
        # 早期任务没写 episode_key，就按番内 job 的种子标题里的 [05] 集数对回去。
        # 文件行里存着产出它的任务号：直接按任务号对回去最准，不看标题长什么样。
        # 以前只靠从标题里抠 [04] 这类集号，遇到 "- 07" 的命名就抠不出来，
        # 界面于是显示「来源未知」且不显示原视频名——同一份数据两种长相。
        jobs_by_id: dict[int, dict[str, Any]] = {}
        for job in jobs:
            jobs_by_id[int(job["id"])] = job
        jobs_by_key: dict[str, str] = {}
        groups_by_key: dict[str, str] = {}
        fallback: list[tuple[int, str, str]] = []
        for job in jobs:
            title = str(job.get("source_title") or job.get("torrent_name") or "").strip()
            group = str(job.get("group_name") or "").strip()
            if not title and not group:
                continue
            key = str(job.get("episode_key") or "")
            if key:
                if title:
                    jobs_by_key[key] = title
                if group:
                    groups_by_key[key] = group
            else:
                numbers = [int(n) for n in re.findall(r"\[(\d{1,3})\]", title)]
                if numbers:
                    fallback.append((numbers[-1], title, group))
        for item in files:
            key = str(item.get("episode_key") or "")
            linked = jobs_by_id.get(int(item.get("media_id") or 0))
            item["can_repair_subtitle"] = bool(
                linked and str(linked.get("source_ref") or "").startswith("follow:")
                and linked["episode_key"] == key and not item["has_subtitle"]
            )
            if linked:
                title = str(linked.get("source_title") or linked.get("torrent_name") or "").strip()
                group = str(linked.get("group_name") or "").strip()
                # 老数据里一批任务共用「第 8 集」的标题：读的时候按这一集自己的集号纠正，
                # 只动我们自己拼的网站资源标题，种子原名一个字都不碰。
                if str(linked.get("source_kind") or "") == "web":
                    title = self._episode_title(title, key, drop_stale=True)
            else:
                title = jobs_by_key.get(key, "")
                group = groups_by_key.get(key, "")
            if not title and fallback:
                match = re.search(r"(\d+)$", key.rsplit(":", 1)[-1])
                if match:
                    number = int(match.group(1))
                    hit = next((entry for entry in fallback if entry[0] == number), None)
                    if hit:
                        title, group = hit[1], hit[2]
            item["origin"] = linked["origin"] if linked else ""
            item["source_title"] = title
            item["group_name"] = group
        ready = {str(item.get("episode_key")) for item in files if item.get("exists")}
        missing = [item for item in files if not item.get("exists")]
        return {
            "ok": True,
            "jobs": jobs,
            "files": files,
            "ready_episodes": sorted(ready, key=media_tools.key_sort_value),
            "missing_keys": sorted((str(item.get("episode_key")) for item in missing), key=media_tools.key_sort_value),
            "missing_count": len(missing),
            "counts": self.store.summary(),
            "paths": offline_config.resolved(self.config()),
            # 前端据此判断「还在自动重试窗口里」和「已经停了」，决定轮询节奏与按钮文案。
            "archive_retry_limit": MAX_ARCHIVE_RETRIES,
        }

    def maybe_auto_check(self) -> None:
        """在后台跑一次订阅检查；不阻塞当前请求。

        关闭自动追番时不检查，默认每 6 小时一次，单条订阅可动态调整。即使
        前端每隔几秒轮询一次状态，也不会真的反复联网。
        """
        if os.environ.get("ANIME_HANDBOOK_SANDBOX") == "1" or not self.config().get("auto_follow"):
            return
        subscriptions = self.store.subscriptions()
        if not any(
            int(sub.get("enabled") or 0)
            and (not sub.get("last_checked") or _seconds_stale(sub["last_checked"]) >= fp.interval(self.store.follow_state(sub["id"])))
            for sub in subscriptions
        ):
            return
        owner = str(self.db.path.resolve())
        global _AUTO_CHECK_RUNNING
        with _AUTO_CHECK_LOCK:
            now = time.monotonic()
            if _AUTO_CHECK_RUNNING or now < _AUTO_CHECK_NEXT.get(owner, 0):
                return
            _AUTO_CHECK_RUNNING = True
            _AUTO_CHECK_NEXT[owner] = now + AUTO_CHECK_RETRY_SECONDS

        def worker() -> None:
            global _AUTO_CHECK_RUNNING
            try:
                self.check_subscriptions()
            except Exception:  # noqa: BLE001 - 后台线程不能把异常抛给无人接收的地方
                pass
            finally:
                with _AUTO_CHECK_LOCK:
                    _AUTO_CHECK_RUNNING = False

        try:
            threading.Thread(target=worker, name="handbook-offline-check", daemon=True).start()
        except Exception:
            with _AUTO_CHECK_LOCK:
                _AUTO_CHECK_RUNNING = False
            raise

    # ---- 删除 ---------------------------------------------------------

    def collection_change(self, anime_id: int, change):
        """只由本机手动分类入口调用。先提交收藏，再逐集清理。"""
        config = self.config()
        if not config["cleanup_enabled"]:
            return change(), None
        with self.db.transaction(), self.db.connect() as db:
            previous = db.execute(
                "SELECT collection_type FROM anime WHERE id=? AND active=1", (anime_id,)
            ).fetchone()
            anime = change()
        target = (anime or {}).get("collection_type")
        if not previous or f"{previous[0]}>{target}" not in config["cleanup_moves"].split(","):
            return anime, None

        result = {"deleted": 0, "skipped": 0, "failed": 0}
        try:
            paths = offline_config.resolved(config)
            root = Path(paths["media_root"])
            incoming = Path(paths["download_root"]).resolve()
            rows = self.store.files_for_anime(anime_id)
        except Exception:
            return anime, {"unavailable": True}
        for row in rows:
            try:
                with self.db.transaction(), self.db.connect() as db:
                    removed = self._cleanup_video(db, row, target, root, incoming)
                result["deleted" if removed else "skipped"] += 1
            except Exception:
                # 文件被占用等情况回滚这一集的库记录，不阻止其他集。
                result["failed"] += 1
        return anime, result

    def _cleanup_video(self, db, row, target, root, incoming):
        anime_id, key = row["anime_id"], row["episode_key"]
        if self.config().get("scene_mode", "off") != "off":
            from . import scenes
            if scenes.protects(self.db, anime_id, key):
                return False
        source = Path(row["file_path"])
        if (not root.is_absolute() or root == Path(root.anchor)
                or not source.is_absolute() or source.suffix.lower() not in media_tools.VIDEO_SUFFIXES
                or not source.is_relative_to(root) or source.is_relative_to(incoming)
                or source.resolve(strict=True) != source or not source.is_file()):
            return False
        if row["file_size"] and source.stat().st_size != row["file_size"]:
            return False
        # 清理期间可能已切换分类、重新归档，或其它集共用同一个文件。
        if not db.execute("SELECT 1 FROM anime WHERE id=? AND active=1 AND collection_type=?",
                          (anime_id, target)).fetchone():
            return False
        if self.store.file_for(anime_id, key) != row:
            return False
        if db.execute("SELECT 1 FROM local_files WHERE file_path=? COLLATE NOCASE "
                      "AND (anime_id<>? OR episode_key<>?)",
                      (row["file_path"], anime_id, key)).fetchone():
            return False
        media_id = int(row.get("media_id") or 0)
        job = self.store.job(media_id) if media_id else None
        if job and job["status"] != "ready":
            return False
        self.store.delete_file(anime_id, key, exclude=True)
        self._settle_job_after_removal(media_id)
        source.unlink()
        return True

    def delete_episode_file(self, anime_id: int, episode_key: str) -> dict[str, Any]:
        """直接删掉硬盘上的文件并清记录（不进回收站，删了就没了）。"""
        row = self.store.file_for(int(anime_id), str(episode_key or ""))
        if not row:
            raise OfflineError("这一集没有本地文件")
        source = Path(str(row.get("file_path") or ""))
        removed = ""
        if source.is_file():
            try:
                source.unlink()
                removed = str(source)
            except OSError as error:
                raise OfflineError(f"文件删除失败：{error}") from error
        subtitle = Path(str(row.get("subtitle_path") or ""))
        if subtitle.is_file():
            try:
                subtitle.unlink()
            except OSError:
                pass
        self.store.delete_file(int(anime_id), str(episode_key), exclude=True)
        # 这一集正在归档（同一个任务的成品刚写出去就被删）：把归档也停掉，
        # 否则线程跑完又会把它写回来，用户看到「删了又回来」。任务留在列表里并写清原因，
        # 用户还能自己重下或移除。
        media_id = int(row.get("media_id") or 0)
        if media_id:
            with _ARCHIVE_LOCK:
                archiving = (self._web_owner(), media_id) in _ARCHIVING
            if archiving:
                self._abort_archive(media_id)
                try:
                    self.store.set_status(
                        media_id, "failed",
                        error="这一集的文件已被删除，归档已取消；需要就回播放器重新下载",
                        allow_from=("queued", "downloading", "processing"),
                    )
                except Exception:  # noqa: BLE001 - 任务已被删掉就只停归档
                    pass
        self._settle_job_after_removal(media_id)
        return {"ok": True, "deleted": removed}

    def _settle_job_after_removal(self, media_id: int) -> None:
        """文件删掉后，别让任务还挂着「已完成」。

        以前只删文件行和文件，任务行原样留着 ready，于是库里攒下一批
        「已完成但没有任何文件」的幽灵任务（检查时发现 15 条）。
        """
        if not media_id:
            return
        job = self.store.job(int(media_id))
        if not job or str(job.get("status") or "") != "ready":
            return
        remaining = [
            row for row in self.store.files_for_anime(int(job["anime_id"]))
            if int(row.get("media_id") or 0) == int(media_id)
        ]
        if remaining:
            return
        self.store.delete_job(int(media_id))

    def delete_episode_files(self, anime_id: int, episode_keys: list[str]) -> dict[str, Any]:
        """批量删除本地文件。

        一集失败不影响其它集：整个批次一起删，最后把失败的集和原因报回来，
        免得用户点一次「删除 12 集」因为第 3 集被占用就整批放弃。
        """
        keys = [str(key or "").strip() for key in (episode_keys or [])]
        keys = [key for key in keys if key]
        if not keys:
            raise OfflineError("没有选中任何一集")
        if len(keys) > 500:
            raise OfflineError("一次最多删除 500 集")
        deleted: list[str] = []
        failed: list[dict[str, str]] = []
        for key in keys:
            try:
                self.delete_episode_file(int(anime_id), key)
                deleted.append(key)
            except OfflineError as error:
                failed.append({"episode_key": key, "error": str(error)})
        return {"ok": True, "deleted": len(deleted), "failed": failed}

    def retry_archive(self, media_id: int) -> dict[str, Any]:
        """手动重试一次归档，让已经卡在 failed 的任务立刻重新整理。

        手动介入说明用户动过什么（比如改了文件名），自动重试的计数清零，
        之后失败还能再享受一整轮自动重试。
        """
        job = self.store.job(int(media_id))
        if not job:
            raise OfflineError("下载记录不存在")
        if str(job.get("status") or "") == "ready":
            raise OfflineError("这一集已经入库了，不用再重试")
        if str(job.get("source_kind") or "") == "web":
            # 成品还在：只是归档没成功，再整理一次即可；成品没了说明没下完，
            # 只能让内存里的下载线程接着跑，线程也没了就得回播放器重点一次。
            folder = self._web_folder(int(media_id))
            if any(
                (folder / item).is_file()
                for item in (web_download.DIRECT_NAME, web_download.PLAYLIST_NAME)
            ):
                self.store.set_status(
                    int(media_id), "processing", error="", archive_retries=0,
                    allow_from=("failed", "processing", "downloading", "queued"),
                )
                self._schedule_archive(int(media_id))
                return {"ok": True, "media_id": int(media_id)}
            task = web_download.get(self._web_owner(), int(media_id))
            if task is None:
                raise OfflineError("原来的下载地址已经失效，请回到播放器重新点「下载」")
            task.resume()
            self.store.set_status(
                int(media_id), "downloading", error="", archive_retries=0,
                allow_from=("failed", "downloading", "queued"),
            )
            return {"ok": True, "media_id": int(media_id), "restarted": True}
        self.store.set_status(
            int(media_id), "processing", error="", archive_retries=0,
            allow_from=("failed", "processing", "downloading", "queued"),
        )
        self._schedule_archive(int(media_id))
        return {"ok": True, "media_id": int(media_id)}

    def task_action(self, media_id: int, action: str) -> dict[str, Any]:
        """暂停或继续一个下载任务。"""
        job = self.store.job(int(media_id))
        if not job:
            raise OfflineError("下载记录不存在")
        if str(job.get("source_kind") or "") == "web":
            task = web_download.get(self._web_owner(), int(media_id))
            if task is None:
                if str(job.get("status") or "") == "queued":
                    raise OfflineError("这一集还在排队，等它开始下载后再暂停")
                raise OfflineError("下载已中断，请回到播放器重新点「下载」")
            if action == "pause":
                task.pause()
                paused = True
            elif action == "resume":
                task.resume()
                paused = False
            else:
                raise ValueError("任务操作无效")
            self.store.set_status(
                int(media_id), "downloading", error="",
                allow_from=("queued", "downloading"),
            )
            return {"ok": True, "action": action, "paused": paused}
        torrent_hash = str(job.get("torrent_hash") or "")
        if not torrent_hash:
            raise OfflineError("这个任务没有对应的种子，无法操作")
        client = self._task_client(job)
        # 「已暂停」不进 error 字段：error 只放真正的错误，态由 live.paused 表达，
        # 否则下一次 _sync 就把它清掉，DB 里留下一个语义半真半假的字符串。
        if action == "pause":
            client.pause([torrent_hash])
            self.store.set_status(
                int(media_id), "downloading", allow_from=("queued", "downloading"),
            )
            paused = True
        elif action == "resume":
            client.resume([torrent_hash])
            self.store.set_status(
                int(media_id), "downloading", error="",
                allow_from=("queued", "downloading"),
            )
            paused = False
        else:
            raise ValueError("任务操作无效")
        return {"ok": True, "action": action, "paused": paused}

    def delete_job(self, media_id: int, *, delete_files: bool = False, keep_files: bool = True) -> dict[str, Any]:
        """从下载器移除任务。

        ``delete_files`` 为真时连下载下来的文件一起删；否则任务消失、文件留在盘上
        （qB 的「删除任务但保留文件」就是这个语义）。
        """
        job = self.store.job(int(media_id))
        if not job:
            raise OfflineError("下载记录不存在")
        # 还没入库的任务：用户点移除就是「这一集我不要了」。先给归档线程挂上停止标记，
        # 免得这边删完、它那边又把成品写回媒体库（删掉的任务过一会又冒出来就是这么来的）。
        unfinished = str(job.get("status") or "") != "ready"
        exclude_key = str(job.get("episode_key") or "")
        if unfinished and not exclude_key:
            number = _release_episode({"title": job.get("source_title") or job.get("torrent_name")})
            if number:
                exclude_key = media_tools.episode_key(number)
        if unfinished:
            self._abort_archive(int(media_id))
        # 删掉排队中的集也要把它从活批次名单里摘掉，免得后面误判。
        with self._web_batch_lock:
            self._web_batch_pending.discard(int(media_id))
        if str(job.get("source_kind") or "") == "web":
            with _WEB_JOB_LOCK:
                task = web_download.drop(self._web_owner(), int(media_id))
                if task is not None:
                    # Windows 上要先等下载线程释放文件句柄，再清理中转目录。
                    task.cancel(discard_files=True)
                else:
                    web_download.clear_folder(self._web_folder(int(media_id)))
                self.store.delete_job(int(media_id), exclude_key=exclude_key if unfinished else "")
            if unfinished:
                # 归档可能已经写出半集：一起清掉，别让「删掉的那集」留在媒体库里。
                self._purge_job_outputs(int(media_id))
                self._release_abort_if_idle(int(media_id))
            return {"ok": True, "kept_files": False}
        torrent_hash = str(job.get("torrent_hash") or "")
        if torrent_hash:
            client = self._task_client(job)
            try:
                if client.torrent(torrent_hash) is not None:
                    client.delete([torrent_hash], delete_files=delete_files)
                    if not isinstance(client, Builtin) and client.torrent(torrent_hash) is not None:
                        raise QBError("任务仍在下载器中，请稍后重试")
            except QBError as error:
                if unfinished:
                    # 没删成功：把停止标记撤掉，免得归档线程被永久卡住。
                    self._clear_archive_abort(int(media_id))
                raise OfflineError(f"未能确认下载器已删除任务，已保留手账记录：{error}") from error
        self.store.delete_job(int(media_id), exclude_key=exclude_key if unfinished else "")
        if unfinished:
            self._purge_job_outputs(int(media_id))
            self._release_abort_if_idle(int(media_id))
        return {"ok": True, "kept_files": not delete_files and keep_files}


    # ---- 自动追番 -----------------------------------------------------

    def subscribe(self, *, anime_id: int, keyword: str, group_name: str = "", enabled: bool = True) -> dict[str, Any]:
        sub = self.store.add_subscription(
            anime_id=int(anime_id), keyword=keyword, group_name=group_name, enabled=enabled
        )
        # 带回总开关：自动追番默认关，订阅了也永远不会自动下载，
        # 前端要据此说清楚「还要去设置里打开」，而不是含糊地报「已订阅」。
        return {"ok": True, "subscription": sub, "auto_follow": bool(self.config().get("auto_follow"))}

    def unsubscribe(self, sub_id: int) -> dict[str, Any]:
        if not self.store.delete_subscription(int(sub_id)):
            raise OfflineError("订阅不存在")
        return {"ok": True}

    def subscription_summary(self) -> dict[str, Any]:
        # 周表只要每条订阅的开关，避免为每部番遍历文件和分集。
        with self.db.connect() as db:
            items = [dict(row) for row in db.execute("SELECT anime_id, enabled FROM local_subscriptions")]
        return {"ok": True, "items": items, "auto_follow": bool(self.config().get("auto_follow"))}

    def subscriptions(self, anime_id: int | None = None) -> dict[str, Any]:
        items = self.store.subscriptions(anime_id)
        # 订阅管理页要显示番名：一次把涉及到的番全查出来。
        ids = {int(item.get("anime_id") or 0) for item in items if item.get("anime_id")}
        names: dict[int, str] = {}
        if ids:
            with self.store.db.connect() as db:
                marks = ",".join("?" for _ in ids)
                rows = db.execute(
                    f"SELECT id, name, name_cn FROM anime WHERE id IN ({marks})",
                    tuple(ids),
                ).fetchall()
                for row in rows:
                    names[int(row["id"])] = str(row["name_cn"] or row["name"] or f"番剧 {row['id']}")
        config = self.config()
        for item in items:
            progress = self.store.follow_state(item["id"])
            item["resource_first"] = progress.get("resource_first")
            policy = progress.get("policy", {})
            item["policy"] = policy
            item["interval"] = fp.interval(progress) // 60
            item["follow_summary"] = progress.get("summary", "")
            item["episodes"] = self.episode_states(item, progress)
            item["anime_name"] = names.get(int(item.get("anime_id") or 0), "")
        return {
            "ok": True,
            "items": items,
            "auto_follow": bool(self.config().get("auto_follow")),
        }

    def episode_states(self, sub, state):
        anime_id = sub["anime_id"]
        statuses = {}
        for job in self.store.jobs_for_anime(anime_id):
            key = job.get("episode_key") or ""
            if key.startswith("0:"):
                statuses.setdefault(key[2:], {"queued":"排队", "downloading":"下载中", "processing":"整理中",
                                              "failed":"失败"}.get(job["status"], "缺文件"))
        for number in state.get("waiting", {}):
            statuses[str(number)] = "等版本"
        for key in self.store.follow_excluded(anime_id):
            if key.startswith("0:"):
                statuses[key[2:]] = "已忽略"
        for row in self.store.files_for_anime(anime_id):
            if row["episode_key"].startswith("0:") and Path(row["file_path"]).is_file():
                statuses[row["episode_key"][2:]] = "已入库"
        low, high = state.get("range", [1, 0])
        for n in range(max(low, high-999), high+1):
            statuses.setdefault(str(n), "待补" if n in state.get("available", []) else "缺资源")
        return statuses

    def set_policy(self, sub_id, raw):
        if not isinstance(raw, dict):
            raise ValueError("订阅设置无效")
        policy = fp.normalize(raw)
        with _SUBMISSION_CHECK_LOCK:
            if not any(row["id"] == sub_id for row in self.store.subscriptions()):
                raise ValueError("订阅已不存在")
            state = self.store.follow_state(sub_id)
            old = state.get("policy", {})
            if any(old.get(k) != policy[k] for k in ("feeds", "engine", "cross", "groups")):
                state.pop("attempts", None)
                state.pop("skipped", None)
            state.update(policy=policy, summary="偏好已保存，下次检查生效")
            self.store.save_follow_state(sub_id, state)
        return {"ok": True}

    def set_resource_first(self, sub_id, first):
        if first is not None and (type(first) is not int or not 1 <= first <= 9999):
            raise ValueError("首集编号应在 1 到 9999 之间")
        with _SUBMISSION_CHECK_LOCK:
            if not any(row["id"] == sub_id for row in self.store.subscriptions()):
                raise ValueError("订阅已不存在")
            state = self.store.follow_state(sub_id)
            if state.get("resource_first") != first:
                state.update(resource_first=first, summary="已调整首集编号，下次检查生效")
                state.pop("attempts", None)
                self.store.save_follow_state(sub_id, state)
        return {"ok": True}

    def _fill_subscription(self, sub, candidates, config, entry):
        """按手账正片编号逐集判断，只有已入库、进行中或主动排除的集可以跳过。"""
        anime_id = int(sub["anime_id"])
        anime = self.db.get_anime(anime_id)
        if not anime:
            raise OfflineError("找不到关联番剧，请重新选择订阅")
        progress = self.store.follow_state(sub["id"])
        policy = fp.normalize(progress.get("policy", {}))
        mode = policy["mode"] or config["follow_mode"]
        match = SubscriptionMatch(anime, progress.get("resource_first"))
        releases = {}
        previous = None
        for item in sorted(candidates, key=lambda row: str(row.get("published_at") or "")):
            number = match.number(item)
            if not number:
                continue
            releases.setdefault(number, []).append(item)
            if sub["last_torrent"] and item.get("id") == sub["last_torrent"]:
                previous = number
        if "baseline" not in progress:
            progress["baseline"] = previous if previous else max(releases, default=0)
        elif not progress.get("mapped"):
            # 旧版的基准用资源站集号，存在偏移时转到手账编号。
            old = progress["baseline"]
            progress["baseline"] = match.local.get(old, old)
        high = max(max(releases, default=0), progress.get("range", [0, 0])[1])
        low = match.start if mode == "season" else max(match.start, progress["baseline"] + 1)
        progress.update(mapped=True, mode=mode, available=sorted(releases), range=[low, high])
        waiting = progress.setdefault("waiting", {})
        skipped = progress.setdefault("skipped", {})
        if not sub["last_checked"] and mode != "season":
            newest = releases[max(releases)][-1] if releases else {}
            progress["summary"] = "已记录追番起点" if newest else "等待匹配的正片"
            self.store.save_follow_state(sub["id"], progress)
            self.store.touch_subscription(sub["id"], last_checked=now_iso(), last_torrent=newest.get("id", ""))
            entry.update(status="baseline", title=newest.get("title") or progress["summary"])
            return 0
        floor = 0 if mode == "season" else progress["baseline"]
        if mode == "latest" and releases:
            newest = max(releases)
            progress["range"] = [newest, newest] if newest > floor else [1, 0]
            releases = {newest: releases[newest]}
        counts = progress.setdefault("attempts", {})
        paths = offline_config.resolved(config)
        submitted = []
        failed = set()
        missing = []
        exhausted = []
        errors = []
        decisions = []
        if any(config.get(k) and not Path(paths[k]).is_dir() for k in ("media_root", "download_root")):
            errors.append("媒体库或下载目录未连接，已暂停补集")
        elif not offline_config.ensure_dirs(config)["ok"]:
            errors.append("目录不可写，已暂停补集")
        else:
            excluded = self.store.follow_excluded(anime_id)
            present = {row["episode_key"]: row for row in self.store.files_for_anime(anime_id)
                       if Path(row["file_path"]).is_file()}
            busy = set()
            blocked = set()
            stalls = progress.setdefault("stalls", {})
            for job in self.store.jobs_for_anime(anime_id):
                key = job.get("episode_key")
                if not key:
                    n = match.number({"title": job.get("source_title") or job.get("torrent_name"), "group": job.get("group_name")})
                    key = media_tools.episode_key(n) if n else ""
                if job["status"] in ACTIVE_STATUSES:
                    # Switch only our own stalled download and keep its partial files.
                    if (policy["fallback"] and job["status"] == "downloading" and key.startswith("0:")
                            and key[2:].isdigit() and str(job.get("source_ref")).startswith("follow:")
                            and len(releases.get(int(key[2:]), [])) > 1 and skipped.get(key)
                            and counts.get(key, 1) <= config["follow_retries"]):
                        client = self._task_client(job)
                        task = client.torrent(job["torrent_hash"])
                        if task and task.get("state") in ("stalledDL", "downloading") and not task.get("dlspeed"):
                            marker = [job["id"], task.get("progress", 0)]
                            last = stalls.get(key, [])
                            if last[:2] != marker:
                                stalls[key] = marker + [time.time()]
                            elif time.time() - last[2] >= 3600 and any(
                                    fp.identity(r) not in skipped[key] for r in releases[int(key[2:])]):
                                client.pause([job["torrent_hash"]])
                                self.store.set_status(job["id"], "failed", error="无进度已暂停，尝试其他资源",
                                                      allow_from=("downloading",))
                                stalls.pop(key, None)
                                failed.add(key)
                                continue
                        else:
                            stalls.pop(key, None)
                    busy.add(key)
                elif job["status"] in ("failed", "missing"):
                    failed.add(key)
                    if tasks.origin(job) == "自动订阅" and tasks.archive_blocked(job.get("error")):
                        blocked.add(key)
            for number in sorted(releases):
                key = media_tools.episode_key(number)
                if key in excluded or (key in present and not policy["upgrade"]):
                    waiting.pop(str(number), None)
                    counts.pop(key, None)
                    continue
                if number <= floor and key not in failed and key not in present:
                    continue
                if key in busy:
                    continue
                options = releases[number]
                avoid = skipped.get(key, []) if policy["fallback"] else []
                if key in blocked and not (avoid and any(fp.identity(o) not in avoid for o in options)):
                    decisions.append(f"第 {number} 集需在媒体库处理归档")
                    continue
                item = fp.choose(options, policy, sub["group_name"], avoid)
                previous_id = 0
                if key in present:
                    previous_id = int(present[key].get("media_id") or 0)
                    old = self.store.job(previous_id) if previous_id else None
                    if not old or old.get("source_kind") == "web" or not old.get("source_title") or old.get("episode_key") != key:
                        continue
                    old_score = fp.score(old, policy, sub["group_name"])[0]
                    options = [o for o in options if fp.score(o, policy, sub["group_name"])[0] > old_score]
                    if not options:
                        counts.pop(key, None)
                        continue
                    item = fp.choose(options, policy, sub["group_name"], avoid)
                if policy["wait"] and not avoid and not fp.score(item, policy, sub["group_name"])[1]:
                    since = waiting.setdefault(str(number), time.time())
                    if time.time() - since < policy["wait"] * 3600:
                        decisions.append(f"第 {number} 集等优选版本")
                        continue
                waiting.pop(str(number), None)
                attempts = counts.get(key, 1 if key in failed else 0)
                if attempts > config["follow_retries"]:
                    exhausted.append(number)
                    missing.append(number)
                    continue
                # 同一轮每集仅提交一次。qB 自己控制传输并发，手账串行提交。
                if len(submitted) + len(errors) >= 2:
                    missing.append(number)
                    continue
                if key in self.store.follow_excluded(anime_id):
                    continue
                try:
                    if policy["probe"]:
                        item = fp.choose(options, policy, sub["group_name"], avoid, probe=True)
                    payload = item.get("payload")
                    if item.get("rss") and not payload:
                        payload = fp.fetch(item["torrent_url"], mikan.MAX_TORRENT_BYTES)
                    season = min(match.seasons or {1}) if policy["server"] else 0
                    follow = dict(engine=policy["engine"], payload=payload,
                                  ref=f"follow:{previous_id}:{season}:{number-match.start+1}")
                    if policy["language"]:
                        follow["ref"] += ":" + policy["language"]
                    result = self.download(
                        follow=follow,
                        anime_id=anime_id, torrent_url=item["torrent_url"], title=item.get("title") or "",
                        episode_key=key, group_name=item.get("group") or sub["group_name"],
                        resolution=item.get("resolution") or "", codec=item.get("codec") or "",
                    )
                    if result.get("task_state") in _ERROR_STATES:
                        job = result.get("job")
                        if job:
                            self.store.set_status(job["id"], "failed", error="请检查 qB 任务或下载目录",
                                                  allow_from=("queued",))
                        raise OfflineError("请检查 qB 任务或下载目录")
                    submitted.append(number)
                    detail = " ".join(filter(None, [item.get("group"), item.get("resolution"), item.get("subtitles")]))
                    if "latency" in item:
                        detail += f" · {item['latency']} ms"
                    if detail:
                        decisions.append(f"第 {number} 集 {detail}")
                    sub["last_torrent"] = item.get("id") or sub["last_torrent"]
                except Exception as error:
                    errors.append(f"第 {number} 集提交失败：{error}")
                    missing.append(number)
                    if attempts >= config["follow_retries"]:
                        exhausted.append(number)
                if policy["fallback"]:
                    skipped[key] = (avoid + [fp.identity(item)])[-10:]
                counts[key] = attempts + 1

        def numbers(values):
            return "、".join(map(str, values[:10])) + ("…" if len(values) > 10 else "")
        parts = []
        if submitted:
            parts.append(f"已提交第 {numbers(submitted)} 集")
        if missing:
            parts.append(f"待补第 {numbers(missing)} 集")
        if exhausted:
            parts.append(f"第 {numbers(exhausted)} 集已达重试上限，请手动处理")
        if candidates and not releases:
            parts.append("无匹配正片，请核对番名、季度和首集编号")
        progress["waiting"] = {k:v for k,v in waiting.items() if int(k) in releases}
        progress.update(recent=bool(submitted), pending=bool(missing or errors or (policy["fallback"] and busy)))
        progress["summary"] = " · ".join(parts + errors + decisions[:4]) or "本次没有可补的正片"
        self.store.save_follow_state(sub["id"], progress)
        self.store.touch_subscription(sub["id"], last_checked=now_iso(), last_torrent=sub["last_torrent"])
        entry.update(status="error" if errors else "downloaded" if submitted else "nothing", title=progress["summary"])
        return len(submitted)

    def check_subscriptions(self, *, force: bool = False, sub_id: int | None = None) -> dict[str, Any]:
        if not _SUBMISSION_CHECK_LOCK.acquire(blocking=False):
            return {"ok": True, "skipped": True, "reason": "正在检查订阅", "checked": 0, "downloaded": 0, "items": []}
        try:
            return self._check_subscriptions(force=force, sub_id=sub_id)
        finally:
            _SUBMISSION_CHECK_LOCK.release()

    def _check_subscriptions(self, *, force: bool, sub_id: int | None = None) -> dict[str, Any]:
        config = self.config()
        if not force and not config.get("auto_follow"):
            return {"ok": True, "skipped": True, "reason": "自动追番未开启", "checked": 0, "downloaded": 0, "items": []}
        subscriptions = self.store.subscriptions()
        if sub_id is not None:
            subscriptions = [sub for sub in subscriptions if sub["id"] == sub_id]
            if not subscriptions:
                raise OfflineError("订阅不存在，请刷新周表")
            if not subscriptions[0]["enabled"]:
                raise OfflineError("请先恢复这条订阅")
        results: list[dict[str, Any]] = []
        downloaded = 0
        for sub in subscriptions:
            if not int(sub.get("enabled") or 0):
                continue
            last = str(sub.get("last_checked") or "")
            if not force and last and _seconds_stale(last) < fp.interval(self.store.follow_state(sub["id"])):
                continue
            entry = {"id": sub["id"], "keyword": sub["keyword"], "group": sub.get("group_name") or "", "status": "", "title": ""}
            try:
                policy = fp.normalize(self.store.follow_state(sub["id"]).get("policy", {}))
                rows, warnings = fp.sources(str(sub["keyword"]), config, policy)
            except mikan.MikanError as error:
                entry["status"] = "error"
                entry["title"] = str(error)
                state = self.store.follow_state(sub["id"])
                state.update(summary="搜索失败，将在下次检查重试", pending=True)
                self.store.save_follow_state(sub["id"], state)
                results.append(entry)
                continue
            predicate_group = "" if policy["cross"] else str(sub.get("group_name") or "")
            candidates = [
                item
                for item in rows
                if item.get("torrent_url")
                and (not predicate_group or item.get("group") == predicate_group)
            ]
            try:
                downloaded += self._fill_subscription(sub, candidates, config, entry)
                if warnings:
                    entry["title"] += " · " + " · ".join(warnings)
                    state = self.store.follow_state(sub["id"])
                    state.update(summary=entry["title"], pending=True)
                    self.store.save_follow_state(sub["id"], state)
                if policy["notify"] and entry["status"] in ("downloaded", "error"):
                    fp.notify(sub["keyword"] + " · " + entry["title"])
            except Exception as error:
                entry.update(status="error", title=str(error) or "检查订阅失败")
            results.append(entry)
        return {
            "ok": True,
            "skipped": False,
            "checked": len(results),
            "downloaded": downloaded,
            "items": results,
        }

    # ---- 迁移媒体库 ---------------------------------------------------

    @staticmethod
    def _copy_file(source: Path, destination: Path) -> bool:
        """Return whether a new file was created. Reuse identical copies."""
        destination.parent.mkdir(parents=True, exist_ok=True)
        created = False
        try:
            with source.open("rb") as incoming:
                try:
                    outgoing = destination.open("xb")
                except FileExistsError:
                    if destination.is_symlink() or not destination.is_file() or source.samefile(destination):
                        raise FileExistsError(f"目标路径已占用：{destination}") from None
                    with destination.open("rb") as existing:
                        while True:
                            block = incoming.read(1024 * 1024)
                            if block != existing.read(1024 * 1024):
                                raise FileExistsError(f"目标已有内容不同的同名文件：{destination}") from None
                            if not block:
                                return False
                created = True
                with outgoing:
                    shutil.copyfileobj(incoming, outgoing)
            shutil.copystat(source, destination)
            if destination.stat().st_size != source.stat().st_size:
                raise OSError("复制后大小不一致")
        except OSError:
            if created:
                destination.unlink(missing_ok=True)
            raise
        return True

    @staticmethod
    def _rollback(paths: list[Path]) -> None:
        for path in reversed(paths):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass

    def _migrate_fonts(
        self,
        current_path: Path,
        target_path: Path,
        created: list[Path],
        warnings: list[dict[str, str]],
    ) -> int:
        """把各番目录下的 ``_fonts`` 一起搬过去。

        字体只影响字幕观感，所以复制失败只记 warning、不阻塞整批迁移；
        但不迁的话迁移后特效字幕会回退到默认字体。
        """
        count = 0
        try:
            roots = [
                path
                for path in current_path.rglob("_fonts")
                if path.is_dir() and not _is_within(path, target_path)
            ]
        except OSError:
            return 0
        for fonts_dir in roots:
            try:
                relative = fonts_dir.relative_to(current_path)
            except ValueError:
                relative = Path(fonts_dir.name)
            try:
                items = [item for item in fonts_dir.iterdir() if item.is_file()]
            except OSError:
                continue
            for item in items:
                destination = target_path / relative / item.name
                try:
                    fresh = self._copy_file(item, destination)
                except OSError as error:
                    warnings.append(
                        {"file": str(item), "reason": f"字体没复制过去：{error}"}
                    )
                    continue
                count += 1
                if fresh:
                    created.append(destination)
        return count

    def migrate_media_root(self, target_root: str, *, delete_source: bool = False) -> dict[str, Any]:
        """把已入库的文件搬到新目录。

        分两个阶段：先把视频、字幕、字体全部复制并校验，**全部成功**才一次性
        改数据库与配置。任何一条失败就回滚（删掉这次复制到新目录的副本），
        数据库与配置保持原样。旧逻辑是边复制边改数据库，中途失败会留下
        「数据库指向新副本、配置仍指旧目录」两个媒体库并存的状态。

        默认不删源文件——真要删是另一个明确的开关，且放在最后一步。
        """
        target_text = str(target_root or "").strip()
        if not target_text:
            raise OfflineError("请填写目标目录")
        config = self.config()
        current_text = offline_config.resolved(config)["media_root"].replace("\\", "/").rstrip("/")
        current_path = Path(current_text)
        try:
            target_path = Path(target_text).resolve()
            if target_path == current_path.resolve():
                raise OfflineError("目标目录和当前目录是同一个")
            target_text = target_path.as_posix()
            if target_text.endswith("/"):
                raise OfflineError("请选择盘符下的一个目录作为媒体库")
            if len(target_text) > offline_config.MAX_TEXT:
                raise OfflineError("目标目录路径过长")
            target_path.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise OfflineError(f"无法创建目标目录：{error}") from error

        self._enter_migration()
        try:
            self._ensure_idle_for_migration()
            failed: list[dict[str, str]] = []
            warnings: list[dict[str, str]] = []
            # 只记「复制成功、准备改指向」的条目；真正写数据库留到全部成功之后。
            plan: list[tuple[dict[str, Any], str, str]] = []
            created: list[Path] = []
            original_files = self.store.all_files()
            for row in original_files:
                source = Path(str(row.get("file_path") or ""))
                if not source.is_file():
                    failed.append({"file": str(source), "reason": "源文件不存在"})
                    continue
                try:
                    relative = source.relative_to(current_path)
                except ValueError:
                    # 文件本来就不在媒体库里（手动挪过），平铺到目标根目录。
                    relative = Path(source.name)
                destination = target_path / relative
                try:
                    fresh = self._copy_file(source, destination)
                except OSError as error:
                    failed.append({"file": str(source), "reason": str(error)})
                    continue
                if fresh:
                    created.append(destination)
                subtitle_path = str(row.get("subtitle_path") or "")
                subtitle = Path(subtitle_path)
                if subtitle_path and subtitle.is_file():
                    try:
                        subtitle_relative = subtitle.relative_to(current_path)
                    except ValueError:
                        subtitle_relative = Path(subtitle.name)
                    subtitle_target = target_path / subtitle_relative
                    try:
                        subtitle_fresh = self._copy_file(subtitle, subtitle_target)
                    except OSError as error:
                        # 只搬视频不搬字幕，删源之后字幕就成了孤儿；整条算失败更安全。
                        failed.append({"file": str(subtitle), "reason": f"字幕没复制过去：{error}"})
                        continue
                    if subtitle_fresh:
                        created.append(subtitle_target)
                    subtitle_path = str(subtitle_target)
                plan.append((row, str(destination), subtitle_path))

            if failed:
                self._rollback(created)
                return {
                    "ok": True,
                    "copied": 0,
                    "attempted": len(plan),
                    "failed": failed,
                    "warnings": warnings,
                    "target": target_text,
                    "switched": False,
                    "rolled_back": True,
                    "deleted_source": False,
                    "fonts": 0,
                }

            # 视频/字幕都齐了再搬字体；字体失败只记 warning，不影响整批成功。
            fonts_copied = self._migrate_fonts(current_path, target_path, created, warnings)
            # Ignore playback progress changes, which replace_file preserves.
            def file_locations(rows):
                return [(row["id"], row["file_path"], row["subtitle_path"], row["media_id"]) for row in rows]

            try:
                with (
                    _ARCHIVE_LOCK,
                    offline_config.media_root_switch(self.asset_root, current_text, target_text),
                    self.db.transaction(),
                ):
                    if file_locations(self.store.all_files()) != file_locations(original_files):
                        raise OfflineError("复制期间媒体库文件有变动，请重试迁移")
                    for row, destination, subtitle_path in plan:
                        self.store.replace_file(
                            anime_id=int(row["anime_id"]),
                            episode_key=str(row["episode_key"]),
                            file_path=destination,
                            file_size=int(row.get("file_size") or 0),
                            duration_ms=int(row.get("duration_ms") or 0),
                            media_id=int(row.get("media_id") or 0),
                            subtitle_path=subtitle_path,
                        )
            except Exception as error:
                self._rollback(created)
                raise OfflineError(f"迁移切换失败：{error}") from error
            if delete_source:
                # 删源放在最后：前面任何一步失败都不该让原文件消失。
                for row, _, _ in plan:
                    for key in ("file_path", "subtitle_path"):
                        path = Path(str(row.get(key) or ""))
                        if path.is_file() and _is_within(path, current_path):
                            try:
                                path.unlink()
                            except OSError:
                                pass
            return {
                "ok": True,
                "copied": len(plan),
                "attempted": len(plan),
                "failed": failed,
                "warnings": warnings,
                "target": target_text,
                "switched": True,
                "rolled_back": False,
                "deleted_source": delete_source,
                "fonts": fonts_copied,
            }
        finally:
            self._leave_migration()

    # ---- 汇总 ---------------------------------------------------------

    def summary(self) -> dict[str, Any]:
        config = self.config()
        paths = offline_config.resolved(config)
        writable = offline_config.ensure_dirs(config)
        alive = False
        version = ""
        try:
            client = self.client(config)
            version = client.version()
            alive = True
        except QBError:
            alive = False
        return {
            "ok": True,
            "counts": self.store.summary(),
            "paths": paths,
            "writable": writable.get("ok", False),
            "write_error": writable.get("error", ""),
            "qb_online": alive,
            "qb_version": version,
            "config": {key: config[key] for key in ("qb_host", "qb_port", "qb_category", "seed_after_done", "auto_follow")},
        }


# ---- 后台心跳 ---------------------------------------------------------

_WORKER_LOCK = threading.Lock()
_WORKER_STOP: threading.Event | None = None


def start_background_worker(
    database_provider: Any,
    stop: threading.Event | None = None,
    *,
    interval: float = WORKER_INTERVAL_SECONDS,
) -> threading.Event:
    """启动全局下载心跳：推进订阅检查、下载进度、归档与自动重试。

    ``database_provider`` 在每次心跳时现取当前库——切换本地账号后，
    心跳自动跟着新账号走，不用重启。重复调用只启动一次；返回停止信号，
    进程退出时 set 它即可让线程收尾。
    """
    global _WORKER_STOP
    with _WORKER_LOCK:
        if _WORKER_STOP is not None:
            return _WORKER_STOP
        stop_event = stop or threading.Event()
        _WORKER_STOP = stop_event

    def resume_once() -> None:
        try:
            result = OfflineService(database_provider()).resume_queued_web_jobs()
            if result.get("resumed"):
                # 启动/切账号时把断掉的队列接回来，留一条记录方便排查「为什么自己开始下了」。
                from .observability import LOG

                LOG.info("offline resume: %s", result)
        except Exception as error:  # noqa: BLE001 - 续排失败不能拖垮心跳
            from .observability import LOG

            LOG.warning("offline resume failed: %s", error)

    # 进程刚起来时先续上上次没跑完的队列：必须在 serve_forever 之前做，
    # 否则第一次 /api/offline/state 就可能把超过 90 秒的排队当成孤儿判失败。
    resume_once()

    def loop() -> None:
        while not stop_event.wait(interval):
            resume_once()
            try:
                service = OfflineService(database_provider())
                service.maybe_auto_check()
            except Exception:
                # A feed/configuration failure must not stop existing downloads.
                pass
            try:
                OfflineService(database_provider()).sync_all()
            except Exception:  # noqa: BLE001 - 心跳线程不允许带异常退出
                pass

    threading.Thread(target=loop, name="handbook-offline-worker", daemon=True).start()
    return stop_event
