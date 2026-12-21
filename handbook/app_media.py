"""只读青空次元桌面版已完成下载。客户端只能选择索引里的成品。"""
import hashlib
import json
import os
import re
from pathlib import Path

from .http_support import send_asset

FILE = re.compile(r"[0-9]{12}/(video\.(?:mp4|m4v|mov|webm|mkv|ts)|index\.m3u8)", re.I)
PART = re.compile(r"(?:segments|resources)/[A-Za-z0-9_-]+\.(?:ts|m4s|mp4|aac|webm|mka)", re.I)
MIME = {".webm": "video/webm", ".ts": "video/mp2t", ".aac": "audio/aac",
        ".mkv": "video/x-matroska", ".mov": "video/quicktime"}


def catalogue(only=None):
    base = Path(os.environ["APPDATA"]) / "sorani-desktop" / "downloads"
    try:
        tasks = json.loads((base / "index.json").read_text("utf-8"))["tasks"]
    except FileNotFoundError:
        return {}
    if not isinstance(tasks, list):
        raise ValueError("下载索引格式不支持")
    result = {}
    for task in tasks:
        if not isinstance(task, dict) or task.get("status") != "completed":
            continue
        rel = str(task.get("relativePath", "")).replace("\\", "/")
        if not FILE.fullmatch(rel):
            continue
        root = Path(task.get("storageRoot") or Path.home() / "Videos" / "Sorani")
        if not root.is_absolute() or str(root).startswith("\\\\"):
            continue
        target = root / rel
        key = hashlib.sha256(str(target).encode()).hexdigest()[:32]
        if only and only != key:
            continue
        try:
            if not target.is_file() or not target.resolve().is_relative_to(root.resolve()):
                continue
        except OSError:
            continue
        result[key] = (target, dict(id=key, title=str(task.get("title") or "未命名番剧"),
                                   episode=str(task.get("episodeTitle") or "未知集数"),
                                   group=str(task.get("videoId") or ""), line=str(task.get("lineCode") or ""),
                                   file=target.name))
    return result


def playlist(target):
    text = target.read_text("utf-8-sig")
    if not text.startswith("#EXTM3U"):
        raise ValueError("无效播放列表")
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#"):
            if line.startswith(("#EXT-X-KEY", "#EXT-X-SESSION-KEY")):
                raise ValueError("不支持受保护的缓存")
            if "URI" in line.upper() and not re.fullmatch(r'#EXT-X-MAP:URI="resources/[A-Za-z0-9_-]+\.(mp4|m4s)"', line):
                raise ValueError("不支持外部资源")
        elif not PART.fullmatch(line):
            raise ValueError("非本地分片")
    return text.encode()


def serve(handler, path):
    if handler.client_address[0] not in ("127.0.0.1", "::1") or handler.headers.get("Sec-Fetch-Site") == "cross-site":
        return handler.send_error_json(403, "仅本机可用")
    try:
        if path == "/api/app-media/sorani":
            return handler.send_json({"items": [row for _, row in catalogue().values()]})
        key, _, name = path.removeprefix("/api/app-media/").partition("/")
        target, _ = catalogue(key)[key]
        if target.name == "index.m3u8":
            if name == target.name:
                return send_asset(handler, playlist(target), "application/vnd.apple.mpegurl")
            if not PART.fullmatch(name):
                raise KeyError
            part = target.parent / name
            if not part.resolve().is_relative_to(target.parent.resolve()):
                raise KeyError
            target = part
        elif name != target.name:
            raise KeyError
        return handler._serve_local_file(target, MIME.get(target.suffix.lower(), "video/mp4"))
    except KeyError:
        return handler.send_error_json(404, "缓存不存在或已移动")
    except (ValueError, OSError, TypeError):
        return handler.send_error_json(422, "无法读取青空次元缓存，请检查下载是否完整、格式是否受支持")
