"""手机看图：局域网里只读的截图库。

主服务只监听 127.0.0.1，手机连不上；这里单开一个端口（默认 43128）监听局域网，
只提供「分组 / 缩略图 / 原图 / 下载 / 打包下载」，不开放任何写接口。
地址里带一个随机 token，同一 Wi-Fi 下的设备拿到链接才能看。

为什么不做双向同步：手机拍的照片要进电脑，得处理格式、命名、去重和归档，
那是另一件事；这里只解决「手机上想看看电脑里的截图、顺手存两张」。
"""
from __future__ import annotations

import hashlib
import io
import json
import mimetypes
import secrets
import socket
import subprocess
import threading
import time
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
THUMB_WIDTH = 520
THUMB_QUALITY = 78
_SERVERS: list[ThreadingHTTPServer] = []
_LOCK = threading.Lock()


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


def _thumb(asset_root: Path, source: Path) -> Path:
    """按「路径 + 修改时间 + 宽度」缓存缩略图；手机加载 10MB 的原图会卡。"""
    try:
        stamp = source.stat().st_mtime_ns
    except OSError:
        stamp = 0
    key = hashlib.sha1(f"{source}|{stamp}|{THUMB_WIDTH}".encode("utf-8")).hexdigest()[:20]
    target = _cache_dir(asset_root, "thumbs") / f"{key}.jpg"
    if target.is_file():
        return target
    from PIL import Image

    with Image.open(source) as image:
        image = image.convert("RGB")
        ratio = THUMB_WIDTH / float(image.width or 1)
        if ratio < 1:
            image = image.resize((THUMB_WIDTH, max(1, int(image.height * ratio))), Image.LANCZOS)
        image.save(target, "JPEG", quality=THUMB_QUALITY, optimize=True)
    return target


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
                self._send(HTTPStatus.OK, PAGE.encode("utf-8"), "text/html; charset=utf-8")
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
                self._file(_thumb(root, target))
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


def start(asset_root_provider: Callable[[], str], port: int = DEFAULT_PORT) -> ThreadingHTTPServer | None:
    """启动（或复用）手机看图服务；端口被占或没有局域网时不报错，只是没有链接。"""
    global _SERVER, _THREAD
    with _LOCK:
        if _SERVER is not None:
            return _SERVER
        try:
            server = ThreadingHTTPServer(("0.0.0.0", int(port)), _Handler)
        except OSError:
            return None
        server.daemon_threads = True
        server.asset_root_provider = asset_root_provider  # type: ignore[attr-defined]
        thread = threading.Thread(target=server.serve_forever, name="handbook-mobile", daemon=True)
        thread.start()
        _SERVER, _THREAD = server, thread
        return server


MODES = ("off", "lan", "tailscale", "both")
MODE_LABELS = {"off": "关闭", "lan": "局域网", "tailscale": "Tailscale", "both": "局域网 + Tailscale"}

# 真正在监听的地址：[(kind, host, port)]
_BOUND: list[tuple[str, str, int, bool]] = []
_MODE = "off"
_WARNINGS: list[str] = []


def running() -> bool:
    return bool(_BOUND)


def _ipv4_addresses() -> list[tuple[str, str]]:
    try:
        import psutil
    except ImportError:  # pragma: no cover - 桌面端一定有
        return []
    found: list[tuple[str, str]] = []
    for name, addrs in psutil.net_if_addrs().items():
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
    threading.Thread(target=server.serve_forever, name=f"handbook-mobile-{kind}", daemon=True).start()
    _SERVERS.append(server)
    _BOUND.append((kind, host, int(server.server_address[1]), visible))


_PROVIDER: Callable[[], str] | None = None


def stop() -> None:
    """停掉所有监听；换模式、退出程序都走这里。"""
    global _BOUND
    with _LOCK:
        servers, _BOUND = list(_SERVERS), []
    for server in servers:
        try:
            server.shutdown()
            server.server_close()
        except OSError:
            pass
    _SERVERS.clear()


def apply(mode: str, asset_root_provider: Callable[[], str], port: int = DEFAULT_PORT) -> dict[str, Any]:
    """按模式起停：off 全关；lan 只绑局域网地址；tailscale 只绑 100.x；
    both 两个都绑（同一端口、不同网卡，互不冲突）。"""
    global _MODE, _PROVIDER, _WARNINGS
    mode = mode if mode in MODES else "off"
    _PROVIDER = asset_root_provider
    stop()
    _MODE = mode
    warnings: list[str] = []
    if mode in ("lan", "both"):
        host = lan_ip()
        if host:
            _bind(host, port, "lan", warnings)
            if host.startswith("127."):
                warnings.append("没连上网络，只能本机访问")
        else:
            warnings.append("没找到局域网地址，检查一下是不是没连 Wi-Fi")
    if mode != "off":
        # 回环给本机和 Funnel 用，不当作手机链接显示。
        _bind("127.0.0.1", LOCAL_PORT, "local", warnings, visible=False)
    if mode in ("tailscale", "both"):
        host = tailscale_ip()
        if host:
            _bind(host, port, "tailscale", warnings)
        else:
            warnings.append("Tailscale 没在运行，找不到 100.x 地址")
    _WARNINGS = warnings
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
    links = [
        {
            "kind": kind,
            "label": MODE_LABELS.get(kind, kind),
            "url": f"http://{host}:{port}/{token_value}/",
        }
        for kind, host, port, visible in _BOUND
        if visible
    ]
    # 关掉手机查看时，Funnel 那条也不该出现（它转发的是本机回环）。
    public = funnel_url() if _MODE != "off" and any(kind == "local" for kind, _h, _p, _v in _BOUND) else ""
    if public:
        links.append({"kind": "funnel", "label": "公网", "url": f"{public}{token_value}/"})
    return {"mode": _MODE, "links": links, "warnings": list(_WARNINGS), "port": DEFAULT_PORT}


def start(asset_root_provider: Callable[[], str], port: int = DEFAULT_PORT) -> ThreadingHTTPServer | None:
    """兼容旧调用：默认按「局域网」起。"""
    apply("lan", asset_root_provider, port)
    return _SERVERS[0] if _SERVERS else None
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
<header><h1>图片库</h1><small id="summary">读取中…</small></header>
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

async function load() {
  const response = await fetch(base + "api/groups");
  const data = await response.json();
  const groups = data.groups || [];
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
load().catch((error) => {
  document.getElementById("summary").textContent = "读取失败：" + error.message;
});
</script>
</body></html>
"""
