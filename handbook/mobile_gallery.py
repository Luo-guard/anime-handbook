"""手机看图：局域网里只读的截图库。

主服务只监听 127.0.0.1，手机连不上；这里单开一个端口（默认 43128）监听局域网，
只提供「分组 / 缩略图 / 原图 / 下载 / 打包下载」，不开放任何写接口。
地址里带一个随机 token，同一 Wi-Fi 下的设备拿到链接才能看。

为什么不做双向同步：手机拍的照片要进电脑，得处理格式、命名、去重和归档，
那是另一件事；这里只解决「手机上想看看电脑里的截图、顺手存两张」。
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import mimetypes
import secrets
import socket
import subprocess
import threading
import time
import urllib.request
import zipfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse
from typing import Any, Callable

from . import screenshots as screenshot_tools

DEFAULT_PORT = 43128
# 回环专用端口（给本机调试和 Tailscale Funnel 转发用）。不用 43128：
# 那个端口有可能被别的程序先占（实测 Edge 就监听在上面），Funnel 会转到错的服务。
LOCAL_PORT = 43129
_SERVERS: list[ThreadingHTTPServer] = []
_LOCK = threading.RLock()
_PORT = DEFAULT_PORT


# ---------------------------------------------------------------- 配置

def state_path(asset_root: Path) -> Path:
    return Path(asset_root) / "mobile.json"


def _read_state(asset_root: Path) -> dict[str, Any]:
    try:
        return json.loads(state_path(asset_root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def token(asset_root: Path) -> str:
    """读（或生成一次）访问口令；改这个文件就能让旧链接失效。"""
    state = _read_state(asset_root)
    value = str(state.get("token") or "").strip()
    if value:
        return value
    value = secrets.token_urlsafe(9)
    state["token"] = value
    try:
        path = state_path(asset_root)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    return value


_SYNC: Callable[[], dict[str, Any]] | None = None
_SYNC_STATUS: Callable[[], dict[str, Any]] | None = None
# 手机改收藏状态：交给电脑去写库 + 排队回写 Kazumi，手机端不直接碰 Kazumi 文件。
_SET_STATUS: Callable[[int, int], dict[str, Any]] | None = None
# 手机看周表：电脑算好、精简后给手机，手机自己缓存整季。
_SCHEDULE_WEEK: Callable[[str], dict[str, Any]] | None = None
_SYNC_HITS: list[float] = []
_SYNC_RATE = 10          # 每分钟最多触发几次
_SYNC_WINDOW = 60.0

BEACON_PORT = 43130
_BEACON_STOP: threading.Event | None = None


def _beacon_payload(asset_root: Path) -> dict[str, Any]:
    data = status(asset_root)
    return {
        "app": "anime-handbook",
        "version": 1,
        "name": socket.gethostname(),
        "port": data.get("port") or DEFAULT_PORT,
        "token": token(Path(asset_root)),
        "mode": data.get("mode") or "off",
        "urls": {link["kind"]: link["url"] for link in data.get("links") or []},
    }


def _send_beacon(payload: dict[str, Any]) -> None:
    # A wildcard broadcast can leave via a game accelerator or VPN on Windows.
    # Bind each datagram to the current LAN interface, not the old DHCP lease.
    links = payload["urls"]
    if not links or payload["mode"] == "off":
        return
    source = urlparse(links["lan"]).hostname if "lan" in links else lan_ip()
    if not source or source.startswith("127."):
        return
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
        sender.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sender.bind((source, 0))
        sender.sendto(body, ("255.255.255.255", BEACON_PORT))


def _beacon_loop(asset_root: Path, stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            _refresh_listeners()
            if running() and not stop.is_set():
                _send_beacon(_beacon_payload(asset_root))
        except OSError:
            pass
        stop.wait(3.0)


def start_beacon(asset_root_provider: Callable[[], str]) -> None:
    """每 3 秒在局域网喊一声「我在这儿」，手机打开 App 时自己就能找到电脑。

    手机查看关闭时不广播。网卡地址变化后先更新监听，再公布新链接。
    """
    global _BEACON_STOP
    if _BEACON_STOP is not None:
        return
    stop = threading.Event()
    _BEACON_STOP = stop
    threading.Thread(
        target=lambda: _beacon_loop(Path(asset_root_provider()), stop),
        name="handbook-beacon", daemon=True,
    ).start()


def stop_beacon() -> None:
    global _BEACON_STOP
    stop, _BEACON_STOP = _BEACON_STOP, None
    if stop is not None:
        stop.set()


def reset_token(asset_root: Path) -> str:
    """换一个新口令：旧链接（包括已粘到手机上的）立刻失效。"""
    state = _read_state(asset_root)
    state["token"] = secrets.token_urlsafe(9)
    path = state_path(asset_root)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    return str(state["token"])


def lan_ip() -> str:
    """本机在局域网里的地址；拿不到就退回主机名。"""
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("8.8.8.8", 80))
            return probe.getsockname()[0]
        finally:
            probe.close()
    except OSError:
        try:
            return socket.gethostbyname(socket.gethostname())
        except OSError:
            return "127.0.0.1"


def share_url(asset_root: Path, port: int = DEFAULT_PORT) -> str:
    return f"http://{lan_ip()}:{port}/{token(asset_root)}/"


# ---------------------------------------------------------------- 缩略图

def _cache_dir(asset_root: Path, name: str) -> Path:
    path = Path(asset_root) / "cache" / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def _zip_group(asset_root: Path, folder: str) -> Path:
    """把一组截图打成 zip（写临时文件再删，避免把上百 MB 塞进内存）。"""
    groups = screenshot_tools.list_library(asset_root)["groups"]
    group = next((item for item in groups if item["folder"] == folder), None)
    if not group:
        raise FileNotFoundError(folder)
    total = sum(int(image.get("bytes") or 0) for image in group["images"])
    key = hashlib.sha1(f"{folder}|{len(group['images'])}|{total}".encode("utf-8")).hexdigest()[:16]
    target = _cache_dir(asset_root, "zips") / f"{key}.zip"
    if not target.is_file():
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as bundle:
            for image in group["images"]:
                path = screenshot_tools.image_path(asset_root, image["relative"])
                if path:
                    bundle.write(path, arcname=image["name"])
    return target


# ---------------------------------------------------------------- HTTP

def _attachment(name: str) -> str:
    ascii_name = name.encode("ascii", "ignore").decode("ascii") or "screenshot"
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


# ---------------------------------------------------------------- 片源规则仓库
# 手机端不直连 GitHub：raw.githubusercontent.com 在国内经常被解析到 0.0.0.0，
# 而且目录接口会把已废弃的规则一起列出来。改由电脑取「仓库 index.json 里登记过的那批」，
# 再按名字转发单个规则文件。
RULES_REPO = "https://api.github.com/repos/Predidit/KazumiRules/contents/"
_RULES_INDEX: dict[str, Any] = {"at": 0.0, "items": []}
_RULES_FILES: dict[str, tuple[float, str]] = {}
_RULES_TTL = 30 * 60.0


def _github_content(url: str, timeout: float = 20.0) -> str:
    request = urllib.request.Request(
        url, headers={"User-Agent": "AnimeHandbook/1.0", "Accept": "application/vnd.github+json"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload, dict) or "content" not in payload:
        raise ValueError(str(payload.get("message") if isinstance(payload, dict) else "GitHub 返回异常"))
    return base64.b64decode(payload["content"]).decode("utf-8")


def rules_index() -> list[dict[str, Any]]:
    """仓库里正式登记过的规则（index.json），废弃的不会出现。"""
    now = time.time()
    if _RULES_INDEX["items"] and now - float(_RULES_INDEX["at"]) < _RULES_TTL:
        return list(_RULES_INDEX["items"])  # type: ignore[arg-type]
    entries = json.loads(_github_content(RULES_REPO + "index.json"))
    items = [
        {
            "name": str(entry.get("name") or "").strip(),
            "version": str(entry.get("version") or ""),
            "updated": entry.get("lastUpdate") or 0,
        }
        for entry in entries
        if isinstance(entry, dict) and str(entry.get("name") or "").strip()
    ]
    items.sort(key=lambda item: item["name"].lower())
    _RULES_INDEX["items"] = items
    _RULES_INDEX["at"] = now
    return items


def rules_file(name: str) -> str:
    """按名字取规则 JSON 原文，走 api.github.com（电脑这边能连，raw 域名不行）。"""
    clean = str(name or "").strip()
    if not clean or len(clean) > 64 or any(ch in clean for ch in "/\\:*?\"<>|"):
        raise ValueError("规则名字不合法")
    now = time.time()
    cached = _RULES_FILES.get(clean)
    if cached and now - cached[0] < _RULES_TTL:
        return cached[1]
    text = _github_content(RULES_REPO + clean + ".json")
    _RULES_FILES[clean] = (now, text)
    return text


def client_may_act(ip: str, forwarded: str = "") -> bool:
    """只有本机 / 局域网 / Tailscale 能触发写操作。

    Funnel 的请求是从 tailscaled 反代进来的（源地址是 127.0.0.1），
    但它会带上 X-Forwarded-For，看到这个头就按「公网」处理。
    """
    if str(forwarded or "").strip():
        return False
    try:
        import ipaddress

        addr = ipaddress.ip_address(str(ip or ""))
    except ValueError:
        return False
    if addr.is_loopback or addr.is_private:
        return True
    try:
        import ipaddress

        return addr in ipaddress.ip_network("100.64.0.0/10")
    except ValueError:
        return False


def _cover_thumb(asset_root: Path, anime_id: int) -> Path | None:
    """番剧封面缩略图：原图是 covers/<id>.img（BGM 的 jpg），手机只看小图。"""
    source = Path(asset_root) / "covers" / f"{int(anime_id)}.img"
    if not source.is_file():
        return None
    target = _cache_dir(Path(asset_root), "covers") / f"{int(anime_id)}.jpg"
    try:
        fresh = target.is_file() and target.stat().st_mtime_ns >= source.stat().st_mtime_ns
    except OSError:
        fresh = False
    if fresh:
        return target
    try:
        from PIL import Image

        with Image.open(source) as image:
            image = image.convert("RGB")
            image.thumbnail((360, 540), Image.LANCZOS)
            image.save(target, "JPEG", quality=82, optimize=True)
        return target
    except Exception:  # noqa: BLE001 - 封面坏了不该让整个列表挂掉
        return None


class _Handler(BaseHTTPRequestHandler):
    server_version = "HandbookMobile/1.0"

    def log_message(self, *_args) -> None:  # 手机上刷图会打一堆日志，静音
        pass

    # -- 工具 --
    def _asset_root(self) -> Path:
        return Path(self.server.asset_root_provider())  # type: ignore[attr-defined]

    def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, payload: dict[str, Any], status: int = 200) -> None:
        self._send(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _file(self, path: Path, *, attachment: bool = False, name: str = "") -> None:
        try:
            body = path.read_bytes()
        except OSError:
            self._json({"ok": False, "message": "读不到这个文件"}, 404)
            return
        extra = {"Cache-Control": "private, max-age=300"}
        if attachment:
            extra["Content-Disposition"] = _attachment(name or path.name)
        self._send(HTTPStatus.OK, body, mimetypes.guess_type(path.name)[0] or "application/octet-stream", extra)

    def _send_stream(self, path: Path, mime: str, *, name: str = "", attachment: bool = True) -> None:
        """按 Range 分块发文件：手机下 200MB 的视频，不能读进内存，也要能断点续传。"""
        try:
            size = path.stat().st_size
        except OSError:
            self._json({"ok": False, "message": "读不到这个文件"}, 404)
            return
        start, end = 0, size - 1
        partial = False
        header = str(self.headers.get("Range") or "").strip()
        if header.startswith("bytes="):
            spec = header[6:].split(",")[0].strip()
            first, _, last = spec.partition("-")
            try:
                if first == "":
                    length = int(last)
                    start = max(0, size - length)
                else:
                    start = int(first)
                    end = int(last) if last else size - 1
                partial = True
            except ValueError:
                partial = False
                start, end = 0, size - 1
        if start >= size or start < 0:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        end = min(end, size - 1)
        length = end - start + 1

        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if name:
            self.send_header("Content-Disposition", _attachment(name) if attachment else f'inline; filename="{path.name}"')
        self.send_header("Cache-Control", "private, no-store")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(262144, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            # 手机端点了取消 / 切网：正常现象，别当成错误。
            return

    def do_POST(self) -> None:  # noqa: N802 - http.server 的固定名字
        parsed = urlparse(self.path)
        parts = [part for part in parsed.path.split("/") if part]
        root = self._asset_root()
        if not parts or parts[0] != token(root):
            self._json({"ok": False, "message": "链接不正确或已失效"}, 403)
            return
        route = "/".join(parts[1:])
        if route == "api/collection-status":
            self._post_collection_status()
            return
        if route != "api/sync":
            self._json({"ok": False, "message": "没有这个动作"}, 404)
            return
        # 额外的头：挡住「网页图片/表单顺手触发」这类跨站请求。
        if str(self.headers.get("X-Action") or "").lower() != "sync":
            self._json({"ok": False, "message": "缺少动作标识"}, 400)
            return
        if not client_may_act(self.client_address[0], self.headers.get("X-Forwarded-For") or ""):
            self._json({"ok": False, "message": "公网链接只能看图，触发同步请用局域网或 Tailscale"}, 403)
            return
        now = time.time()
        with _LOCK:
            _SYNC_HITS[:] = [hit for hit in _SYNC_HITS if now - hit < _SYNC_WINDOW]
            if len(_SYNC_HITS) >= _SYNC_RATE:
                self._json({"ok": False, "message": "触发的太频繁了，一分钟后再试"}, 429)
                return
            _SYNC_HITS.append(now)
        if _SYNC is None:
            self._json({"ok": False, "message": "电脑端还没接上同步服务"}, 503)
            return
        try:
            # 请求体可以是空的，读掉避免连接复用出问题。
            length = int(self.headers.get("Content-Length") or 0)
            if length:
                self.rfile.read(min(length, 4096))
            result = dict(_SYNC() or {})
        except ValueError as error:
            # 「请先完成坚果云配置」这类：原样给手机看，不带账号信息。
            self._json({"ok": False, "message": str(error), "not_configured": True}, 400)
            return
        except Exception as error:  # noqa: BLE001 - 手机端要一句能照做的话
            self._json({"ok": False, "message": f"同步失败：{error}"}, 500)
            return
        if result.get("conflict"):
            self._json({
                "ok": False,
                "conflict": True,
                "message": "两边都改过，需要回电脑上选要保留哪一份",
            }, 409)
            return
        self._json({
            "ok": bool(result.get("ok", True)),
            "action": str(result.get("action") or ""),
            "message": str(result.get("message") or "已同步"),
            "kazumi": result.get("kazumi") or None,
            "status": (_SYNC_STATUS() if _SYNC_STATUS else {}) or {},
        })

    def _post_collection_status(self) -> None:
        """手机改收藏状态：只收 JSON、只允许局域网/内网穿透，转给电脑写库。

        不用 X-Action 头：跨站请求如果带 application/json 必须先过预检，
        而这个服务不回 CORS 头，浏览器发不出来；配合 token + 来源校验足够。
        """
        if "application/json" not in str(self.headers.get("Content-Type") or "").lower():
            self._json({"ok": False, "message": "请求格式不对"}, 415)
            return
        if not client_may_act(self.client_address[0], self.headers.get("X-Forwarded-For") or ""):
            self._json({"ok": False, "message": "公网链接只能看图，改收藏请在局域网或 Tailscale 下操作"}, 403)
            return
        if _SET_STATUS is None:
            self._json({"ok": False, "message": "电脑端还没接上收藏服务"}, 503)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(min(length, 4096)) if length else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")
            anime_id = int(body.get("anime_id") or 0)
            status = body.get("status")
            if anime_id <= 0:
                raise ValueError("番剧编号无效")
            if type(status) is not int or status not in range(1, 6):
                raise ValueError("收藏状态无效")
        except ValueError as error:
            self._json({"ok": False, "message": str(error)}, 400)
            return
        except Exception as error:  # noqa: BLE001
            self._json({"ok": False, "message": f"请求读不出来：{error}"}, 400)
            return
        try:
            result = _SET_STATUS(anime_id, status) or {}
        except PermissionError as error:
            self._json({"ok": False, "message": str(error)}, 403)
            return
        except ValueError as error:
            self._json({"ok": False, "message": str(error)}, 400)
            return
        except Exception as error:  # noqa: BLE001 - 手机端要一句能看懂的话
            self._json({"ok": False, "message": f"电脑改收藏失败：{error}"}, 500)
            return
        anime = result.get("anime") or {}
        self._json({
            "ok": True,
            "anime": {key: anime.get(key) for key in ("id", "name", "name_cn", "collection_type", "active", "updated_at")},
        })

    # -- 路由 --
    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802 - http.server 的固定名字
        parsed = urlparse(self.path)
        parts = [part for part in parsed.path.split("/") if part]
        root = self._asset_root()
        expected = token(root)
        if not parts or parts[0] != expected:
            self._json({"ok": False, "message": "链接不正确或已失效"}, 403)
            return
        query = parse_qs(parsed.query)
        tail = parts[1:]
        try:
            if not tail:
                self._send(HTTPStatus.OK, PAGE.encode("utf-8"), "text/html; charset=utf-8", {"Cache-Control": "no-store"})
                return
            route = "/".join(tail)
            if route == "api/groups":
                data = screenshot_tools.list_library(root)
                self._json({
                    "ok": True,
                    "groups": [
                        {
                            "name": group["folder"],
                            "count": group["count"],
                            "bytes": sum(int(image.get("bytes") or 0) for image in group["images"]),
                            "cover": group["images"][0]["relative"] if group["images"] else "",
                            "images": [
                                {"name": image["name"], "relative": image["relative"]}
                                for image in group["images"]
                            ],
                        }
                        for group in data["groups"]
                    ],
                    "total": data["count"],
                })
                return
            if route == "thumb":
                target = screenshot_tools.image_path(root, unquote(query.get("p", [""])[0]))
                if not target:
                    self._json({"ok": False, "message": "找不到这张截图"}, 404)
                    return
                self._file(screenshot_tools.thumbnail(root, target))
                return
            if route == "img":
                target = screenshot_tools.image_path(root, unquote(query.get("p", [""])[0]))
                if not target:
                    self._json({"ok": False, "message": "找不到这张截图"}, 404)
                    return
                self._file(target)
                return
            if route == "download":
                target = screenshot_tools.image_path(root, unquote(query.get("p", [""])[0]))
                if not target:
                    self._json({"ok": False, "message": "找不到这张截图"}, 404)
                    return
                self._file(target, attachment=True, name=target.name)
                return
            if route == "v":
                self._send(HTTPStatus.OK, VIDEO_PAGE.encode("utf-8"), "text/html; charset=utf-8", {"Cache-Control": "no-store"})
                return
            if route == "api/rules/index":
                try:
                    items = rules_index()
                    self._json({"ok": True, "items": items})
                except Exception as error:  # noqa: BLE001 - 手机端要看懂这句话
                    self._json({"ok": False, "message": f"电脑取不到规则仓库：{error}"}, 502)
                return
            if route == "api/rules/raw":
                name = str(query.get("name", [""])[0])
                try:
                    text = rules_file(name)
                    self._send(HTTPStatus.OK, text.encode("utf-8"), "application/json; charset=utf-8")
                except Exception as error:  # noqa: BLE001
                    self._json({"ok": False, "message": f"取不到这条规则：{error}"}, 502)
                return
            if route == "api/schedule":
                if _SCHEDULE_WEEK is None:
                    self._json({"ok": False, "message": "电脑端还没接上周表服务"}, 503)
                    return
                week = str(query.get("week", [""])[0])
                try:
                    data = _SCHEDULE_WEEK(week)
                except ValueError as error:
                    self._json({"ok": False, "message": str(error)}, 400)
                    return
                except Exception as error:  # noqa: BLE001 - 手机端要一句能看懂的话
                    self._json({"ok": False, "message": f"电脑取周表失败：{error}"}, 502)
                    return
                self._json({"ok": True, **data})
                return
            if route == "api/sync-status":
                data = _SYNC_STATUS() if _SYNC_STATUS else {}
                self._json({"ok": True, "status": data or {}})
                return
            if route == "api/videos":
                provider = getattr(self.server, "video_provider", None)  # type: ignore[attr-defined]
                if provider is None:
                    self._json({"ok": False, "message": "没有接入视频库"}, 503)
                    return
                data = provider()
                self._json({"ok": True, "groups": data.get("groups") or [],
                            "total": data.get("total") or 0, "bytes": data.get("bytes") or 0})
                return
            if route == "cover":
                raw = query.get("anime", [""])[0]
                if not str(raw).isdigit():
                    self._json({"ok": False, "message": "番剧编号不对"}, 400)
                    return
                thumb = _cover_thumb(root, int(raw))
                if not thumb:
                    self._json({"ok": False, "message": "没有这张封面"}, 404)
                    return
                self._file(thumb)
                return
            if route in ("video", "videofile"):
                raw = query.get("file", [""])[0]
                if not str(raw).isdigit():
                    self._json({"ok": False, "message": "文件编号不对"}, 400)
                    return
                resolver = getattr(self.server, "video_file", None)  # type: ignore[attr-defined]
                entry = resolver(int(raw)) if resolver else None
                if not entry:
                    self._json({"ok": False, "message": "这个文件不在电脑上了"}, 404)
                    return
                path, name = entry
                mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
                self._send_stream(path, mime, name=name)
                return
            if route == "zip":
                folder = unquote(query.get("g", [""])[0])
                try:
                    bundle = _zip_group(root, folder)
                except FileNotFoundError:
                    self._json({"ok": False, "message": "找不到这一组截图"}, 404)
                    return
                self._file(bundle, attachment=True, name=f"{folder}.zip")
                return
            self._json({"ok": False, "message": "没有这个地址"}, 404)
        except Exception as error:  # noqa: BLE001 - 手机端不要甩堆栈
            self._json({"ok": False, "message": str(error) or "出错了"}, 500)


MODES = ("off", "lan", "tailscale", "both")
MODE_LABELS = {"off": "关闭", "lan": "局域网", "tailscale": "Tailscale", "both": "局域网 + Tailscale"}

# 真正在监听的地址：[(kind, host, port)]
_BOUND: list[tuple[str, str, int, bool]] = []
_MODE = "off"
_WARNINGS: list[str] = []
_VIDEO_PROVIDER: Callable[[], dict[str, Any]] | None = None
_VIDEO_FILE: Callable[[int], tuple[Path, str] | None] | None = None


def running() -> bool:
    return bool(_BOUND)


def _ipv4_addresses() -> list[tuple[str, str]]:
    try:
        import psutil
    except ImportError:  # pragma: no cover - 桌面端一定有
        return []
    found: list[tuple[str, str]] = []
    try:
        interfaces = psutil.net_if_addrs()
    except OSError:
        return []
    for name, addrs in interfaces.items():
        for addr in addrs:
            if addr.family == socket.AF_INET and addr.address:
                found.append((name, addr.address))
    return found


def tailscale_ip() -> str:
    """Tailscale 的地址固定在 100.64.0.0/10；服务没开时这里返回空。"""
    for _name, address in _ipv4_addresses():
        parts = address.split(".")
        if len(parts) == 4 and parts[0] == "100" and parts[1].isdigit() and 64 <= int(parts[1]) <= 127:
            return address
    return ""


def _bind(host: str, port: int, kind: str, warnings: list[str], *, visible: bool = True) -> None:
    # 切换模式时上一个监听刚关掉，Windows 可能还没释放端口；给几次机会，
    # 否则用户会看到「刚切过去就说端口没起来」，再切一次又好了。
    server = None
    last: OSError | None = None
    for _attempt in range(4):
        try:
            server = ThreadingHTTPServer((host, port), _Handler)
            break
        except OSError as error:
            last = error
            time.sleep(0.25)
    if server is None:
        warnings.append(f"{MODE_LABELS.get(kind, kind)}端口没起来：{last}")
        return
    server.daemon_threads = True
    server.asset_root_provider = _PROVIDER  # type: ignore[attr-defined]
    server.video_provider = _VIDEO_PROVIDER  # type: ignore[attr-defined]
    server.video_file = _VIDEO_FILE  # type: ignore[attr-defined]
    threading.Thread(target=server.serve_forever, name=f"handbook-mobile-{kind}", daemon=True).start()
    _SERVERS.append(server)
    _BOUND.append((kind, host, int(server.server_address[1]), visible))


_PROVIDER: Callable[[], str] | None = None


def _close_listener(index: int) -> None:
    server = _SERVERS.pop(index)
    _BOUND.pop(index)
    try:
        server.shutdown()
    finally:
        server.server_close()


def stop() -> None:
    """关停后即使广播线程还在运行也不能再次监听。"""
    global _MODE, _WARNINGS
    with _LOCK:
        _MODE = "off"
        _WARNINGS = []
        while _SERVERS:
            _close_listener(-1)


def _refresh_listeners() -> None:
    """Reconcile addresses on each beacon without interrupting unaffected services."""
    global _WARNINGS
    with _LOCK:
        if _MODE == "off":
            return
        warnings: list[str] = []
        wanted = {}
        if _MODE in ("lan", "both"):
            host = lan_ip()
            if host:
                wanted["lan"] = (host, _PORT)
            if not host or host.startswith("127."):
                warnings.append("未连接局域网，检查 Wi-Fi 或网线")
        wanted["local"] = ("127.0.0.1", LOCAL_PORT)
        if _MODE in ("tailscale", "both"):
            host = tailscale_ip()
            if host:
                if wanted.get("lan") == (host, _PORT):
                    del wanted["lan"]
                    warnings.append("默认网络为 Tailscale，暂未获取独立局域网地址")
                wanted["tailscale"] = (host, _PORT)
            else:
                warnings.append("Tailscale 没在运行，找不到 100.x 地址")
        for index in reversed(range(len(_BOUND))):
            kind, host, port, _ = _BOUND[index]
            address = wanted.get(kind)
            if address and host == address[0] and address[1] in (0, port):
                del wanted[kind]
            else:
                _close_listener(index)
        for kind, (host, port) in wanted.items():
            _bind(host, port, kind, warnings, visible=kind != "local")
        _WARNINGS = warnings


def apply(
    mode: str,
    asset_root_provider: Callable[[], str],
    port: int = DEFAULT_PORT,
    *,
    video_provider: Callable[[], dict[str, Any]] | None = None,
    video_file: Callable[[int], tuple[Path, str] | None] | None = None,
    sync_provider: Callable[[], dict[str, Any]] | None = None,
    sync_status: Callable[[], dict[str, Any]] | None = None,
    set_status: Callable[[int, int], dict[str, Any]] | None = None,
    schedule_week: Callable[[str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """按模式起停：off 全关；lan 只绑局域网地址；tailscale 只绑 100.x；
    both 两个都绑（同一端口、不同网卡，互不冲突）。"""
    global _MODE, _PORT, _PROVIDER, _VIDEO_PROVIDER, _VIDEO_FILE, _SYNC, _SYNC_STATUS, _SET_STATUS, _SCHEDULE_WEEK
    with _LOCK:
        mode = mode if mode in MODES else "off"
        _PROVIDER = asset_root_provider
        # 切模式时前端只会传模式，别把已经接好的视频数据源清掉。
        if video_provider is not None:
            _VIDEO_PROVIDER = video_provider
        if video_file is not None:
            _VIDEO_FILE = video_file
        if sync_provider is not None:
            _SYNC = sync_provider
        if sync_status is not None:
            _SYNC_STATUS = sync_status
        if set_status is not None:
            _SET_STATUS = set_status
        if schedule_week is not None:
            _SCHEDULE_WEEK = schedule_week
        stop()
        _MODE, _PORT = mode, port
        _refresh_listeners()
    return status(asset_root_provider())


_FUNNEL_CACHE: dict[str, Any] = {"at": 0.0, "url": ""}
_FUNNEL_TTL = 20.0


def _tailscale_exe() -> str:
    for candidate in (
        r"C://Program Files//Tailscale//tailscale.exe",
        r"C://Program Files (x86)//Tailscale//tailscale.exe",
    ):
        if Path(candidate).is_file():
            return candidate
    return "tailscale"


def funnel_url(port: int | None = None) -> str:
    """Funnel 开着的话返回公网地址（https://机器名.tailnet.ts.net[:端口]/）。

    每次问 CLI 要 2 秒，所以缓存 20 秒；拿不到就当没开，不影响其它链接。
    """
    now = time.time()
    if now - float(_FUNNEL_CACHE.get("at") or 0) < _FUNNEL_TTL:
        return str(_FUNNEL_CACHE.get("url") or "")
    url = ""
    try:
        result = subprocess.run(
            [_tailscale_exe(), "funnel", "status", "--json"],
            capture_output=True, text=True, timeout=2.5,
        )
        config = json.loads(result.stdout or "{}")
        wanted = {str(port)} if port else {str(DEFAULT_PORT), str(LOCAL_PORT)}
        for host, entry in (config.get("Web") or {}).items():
            handlers = (entry or {}).get("Handlers") or {}
            target = str((handlers.get("/") or {}).get("Proxy") or "")
            if target and any(value in target for value in wanted):
                url = f"https://{host}/"
                break
    except (OSError, ValueError, subprocess.SubprocessError):
        url = ""
    _FUNNEL_CACHE.update({"at": now, "url": url})
    return url


def status(asset_root: str | Path) -> dict[str, Any]:
    """给界面用：当前模式、可用链接、出错原因。"""
    token_value = token(Path(asset_root))
    with _LOCK:
        mode, bound, warnings = _MODE, list(_BOUND), list(_WARNINGS)
    links = [
        {
            "kind": kind,
            "label": MODE_LABELS.get(kind, kind),
            "url": f"http://{host}:{port}/{token_value}/",
        }
        for kind, host, port, visible in bound
        if visible
    ]
    # 关掉手机查看时，Funnel 那条也不该出现（它转发的是本机回环）。
    public = funnel_url() if mode != "off" and any(kind == "local" for kind, _h, _p, _v in bound) else ""
    if public:
        links.append({"kind": "funnel", "label": "公网", "url": f"{public}{token_value}/"})
    return {"mode": mode, "links": links, "warnings": warnings, "port": next((p for _, _, p, visible in bound if visible), DEFAULT_PORT)}


def start(asset_root_provider: Callable[[], str], port: int = DEFAULT_PORT) -> ThreadingHTTPServer | None:
    """兼容旧调用：默认按「局域网」起。"""
    apply("lan", asset_root_provider, port)
    return _SERVERS[0] if _SERVERS else None


_LIST_LOADER = """async function refresh() {
  const summary = document.getElementById("summary");
  const button = document.querySelector("header button");
  if (button.disabled) return;
  button.disabled = true;
  summary.textContent = "正在读取…";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(base + "api/__route__", {signal: controller.signal, cache: "no-store"});
    const data = await response.json();
    if (!response.ok || !data.ok) throw Error(data.message || "读取失败");
    render(data.groups || [], data);
  } catch (error) {
    summary.textContent = controller.signal.aborted ? "加载超时，请刷新或返回设置重新查找电脑" : "读取失败，" + error.message;
  } finally {
    clearTimeout(timer);
    button.disabled = false;
  }
}
document.querySelector("header button").addEventListener("click", refresh);
refresh();
"""

PAGE = """<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>手账图片库</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin: 0; padding: 14px 14px 28px; background: #f6f7f3; color: #1d2a24;
         font: 15px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
  header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 12px; }
  h1 { margin: 0; font-size: 19px; }
  header small { color: #6f7a73; }
  header button { margin-left: auto; border: 0; background: transparent; color: #3f9a63; font: inherit; font-size: 13px; font-weight: 600; }
  .group { margin-bottom: 18px; }
  .group-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
  .group-head b { font-size: 15px; }
  .group-head span { color: #6f7a73; font-size: 12.5px; }
  .zip { flex: none; border: 0; border-radius: 999px; padding: 6px 11px; background: #e4ece2; color: #1f3a2b;
         font: inherit; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .cell { position: relative; border-radius: 12px; overflow: hidden; background: #e9ece4; aspect-ratio: 16 / 9; }
  .cell img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cell .name { position: absolute; left: 0; right: 0; bottom: 0; padding: 4px 8px; color: #fff; font-size: 11.5px;
                background: linear-gradient(transparent, rgba(0,0,0,.62)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .empty { color: #6f7a73; padding: 24px 0; text-align: center; }
  .viewer { position: fixed; inset: 0; background: #000; display: none; flex-direction: column; z-index: 9; }
  .viewer.open { display: flex; }
  .viewer .bar { display: flex; align-items: center; gap: 10px; padding: 12px 14px; color: #fff; }
  .viewer .bar b { flex: 1; font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .viewer .bar a, .viewer .bar button { color: #fff; background: rgba(255,255,255,.16); border: 0; border-radius: 999px;
        padding: 7px 14px; font: inherit; font-size: 13px; text-decoration: none; }
  .viewer .stage { flex: 1; display: flex; align-items: center; justify-content: center; overflow: auto; padding: 0 6px 18px; }
  .viewer img { max-width: 100%; max-height: 100%; }
</style></head>
<body>
<header><h1>图片库</h1><small id="summary">读取中…</small><button type="button" id="refreshImages">刷新</button></header>
<div id="groups"></div>
<div class="viewer" id="viewer">
  <div class="bar"><b id="viewerName"></b><a id="viewerDownload" href="#">下载</a><button type="button" id="viewerClose">关闭</button></div>
  <div class="stage"><img id="viewerImage" alt="" /></div>
</div>
<script>
const base = location.pathname.replace(/\\/?$/, "/");
const viewer = document.getElementById("viewer");
const fmt = (bytes) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
const esc = (text) => String(text).replace(/[&<>"]/g, (ch) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[ch]));

function openViewer(name, relative) {
  document.getElementById("viewerName").textContent = name;
  document.getElementById("viewerImage").src = base + "img?p=" + encodeURIComponent(relative);
  document.getElementById("viewerDownload").href = base + "download?p=" + encodeURIComponent(relative);
  viewer.classList.add("open");
}
document.getElementById("viewerClose").addEventListener("click", () => {
  viewer.classList.remove("open");
  document.getElementById("viewerImage").src = "";
});

function render(groups, data) {
  document.getElementById("groups").replaceChildren();
  document.getElementById("summary").textContent = groups.length ? groups.length + " 组 · " + data.total + " 张" : "还没有截图";
  if (!groups.length) {
    document.getElementById("groups").innerHTML = '<p class="empty">电脑上还没截过图</p>';
    return;
  }
  for (const group of groups) {
    const section = document.createElement("section");
    section.className = "group";
    section.innerHTML = '<div class="group-head"><div><b>' + esc(group.name) + '</b> <span>' + group.count + " 张 · " + fmt(group.bytes) +
      '</span></div><button class="zip" type="button">打包</button></div>' +
      '<div class="grid">' + group.images.map((image) =>
        '<div class="cell"><img loading="lazy" src="' + base + 'thumb?p=' + encodeURIComponent(image.relative) + '" alt="" />' +
        '<span class="name">' + esc(image.name) + "</span></div>").join("") + "</div>";
    section.querySelector(".zip").addEventListener("click", () => {
      location.href = base + "zip?g=" + encodeURIComponent(group.name);
    });
    section.querySelectorAll(".cell img").forEach((img, index) => {
      img.addEventListener("click", () => openViewer(group.images[index].name, group.images[index].relative));
    });
    document.getElementById("groups").append(section);
  }
}
""" + _LIST_LOADER.replace("__route__", "groups") + """</script>
</body></html>
"""

VIDEO_PAGE = """<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>电脑视频库</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin: 0; padding: 14px 14px 28px; background: #f6f7f3; color: #1d2a24;
         font: 15px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
  header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 12px; }
  h1 { margin: 0; font-size: 19px; }
  header small { color: #6f7a73; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .card { border: 0; padding: 0; background: #fff; border-radius: 14px; overflow: hidden; text-align: left;
          box-shadow: 0 1px 2px rgb(0 0 0 / .06); }
  .card img { width: 100%; aspect-ratio: 3 / 4; object-fit: cover; display: block; background: #e9ece4; }
  .card .meta { padding: 8px 10px 10px; }
  .card b { display: block; font-size: 13.5px; line-height: 1.35; }
  .card small { color: #6f7a73; font-size: 11.5px; }
  .sheet { position: fixed; inset: 0; background: #fff; display: none; flex-direction: column; z-index: 9; }
  .sheet.open { display: flex; }
  .sheet-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid #e6e8e2; }
  .sheet-head b { flex: 1; font-size: 15px; }
  .sheet-head button { border: 0; background: transparent; font: inherit; font-size: 14px; color: #6f7a73; }
  .eps { flex: 1; overflow: auto; padding: 6px 14px 24px; }
  .ep { display: flex; align-items: center; gap: 10px; padding: 12px 2px; border-bottom: 1px solid #eef0ea; }
  .ep .label { flex: 1; }
  .ep .label small { display: block; color: #6f7a73; font-size: 11.5px; }
  .ep button { border: 0; border-radius: 999px; padding: 7px 14px; background: #e4ece2; color: #1f3a2b;
               font: inherit; font-size: 13px; font-weight: 600; }
  .ep button[disabled] { opacity: 1; background: #edf0e9; color: #7d857e; }
  .empty { color: #6f7a73; padding: 30px 0; text-align: center; }
  .note { margin: 12px 0 0; color: #6f7a73; font-size: 12px; }
</style></head>
<body>
<header><h1>电脑视频库</h1><small id="summary">读取中…</small><button type="button" id="refreshVideos">刷新</button></header>
<div class="grid" id="grid"></div>
<p class="note">只有封面和集数，不在手机上看电脑的视频；点「下载」存到手机的应用私有目录，只在本应用里能看到。</p>

<div class="sheet" id="sheet">
  <div class="sheet-head"><b id="sheetTitle"></b><button type="button" id="sheetClose">关闭</button></div>
  <div class="eps" id="eps"></div>
</div>

<script>
const base = location.pathname.replace(/v$/, "");
const fmt = (bytes) => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(1) + " GB"
  : bytes >= 1048576 ? (bytes / 1048576).toFixed(0) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;");

let savedNames = new Set();

function loadSavedNames() {
  try {
    const raw = window.AndroidVideos?.downloadedNames?.();
    if (raw) savedNames = new Set(JSON.parse(raw));
  } catch (error) {
    savedNames = new Set();
  }
}

function download(ep, button) {
  // 原生下载器要绝对地址；相对路径在 WebView 里没有 host，DownloadManager 会直接失败。
  const url = location.origin + base + "video?file=" + ep.file_id;
  const name = ep.save_name || (ep.label + ".mp4");
  if (window.AndroidVideos && typeof window.AndroidVideos.download === "function") {
    const ok = window.AndroidVideos.download(url, name);
    button.textContent = ok ? "已加入下载" : "下载失败";
    button.disabled = ok;
    if (ok) savedNames.add(name);
    return;
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  button.textContent = "已开始";
}

function openSheet(group) {
  document.getElementById("sheetTitle").textContent = group.title + " · " + group.count + " 集";
  const list = document.getElementById("eps");
  list.innerHTML = "";
  // 先取「已下载」名单，再渲染按钮——放循环后面等于这一屏永远显示「下载」。
  loadSavedNames();
  for (const ep of group.episodes) {
    const row = document.createElement("div");
    row.className = "ep";
    const label = document.createElement("div");
    label.className = "label";
    label.innerHTML = "<b>" + esc(ep.label) + "</b><small>" + fmt(ep.bytes) +
      (ep.resume_ms >= 60000 ? " · 电脑上看到 " + Math.round(ep.resume_ms / 60000) + " 分" : "") + "</small>";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "下载";
    button.dataset.saveName = ep.save_name || (ep.label + ".mp4");
    if (savedNames.has(button.dataset.saveName)) { button.textContent = "已下载"; button.disabled = true; }
    button.addEventListener("click", () => download(ep, button));
    row.append(label, button);
    list.append(row);
  }
  document.getElementById("sheet").classList.add("open");
}
document.getElementById("sheetClose").addEventListener("click", () => {
  document.getElementById("sheet").classList.remove("open");
});

function render(groups, data) {
  document.getElementById("grid").replaceChildren();
  document.getElementById("summary").textContent = groups.length
    ? groups.length + " 部 · " + data.total + " 集 · " + fmt(data.bytes) : "电脑上还没有视频";
  const grid = document.getElementById("grid");
  if (!groups.length) {
    grid.innerHTML = '<p class="empty">媒体库里还没有可下载的视频</p>';
    return;
  }
  for (const group of groups) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "card";
    card.innerHTML = '<img loading="lazy" src="' + base + group.cover + '" alt="" />' +
      '<div class="meta"><b>' + esc(group.title) + "</b><small>" + group.count + " 集 · " + fmt(group.bytes) + "</small></div>";
    card.addEventListener("click", () => openSheet(group));
    grid.append(card);
  }
}
""" + _LIST_LOADER.replace("__route__", "videos") + """</script>
</body></html>
"""
