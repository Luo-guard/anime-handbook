"""下载前估个大小：mp4 直链看 Content-Length，HLS 读 m3u8 估容量。

只做「估算」，不保证精确：
- 直链：HEAD 拿 Content-Length；服务器不支持 HEAD 时用 Range: bytes=0-0 读 Content-Range。
- HLS 主列表：优先用 #EXT-X-STREAM-INF 的 BANDWIDTH × 时长；没有就用首片体积推码率。
- HLS 媒体列表：累加 #EXTINF 时长，再按首个分片的「体积/时长」外推总量。
估算值会带 estimated=True，界面要写「约」。
"""
from __future__ import annotations

import re
import urllib.error
import urllib.request
from typing import Any

_TIMEOUT = 8
_MAX_PLAYLIST_BYTES = 1_500_000
_UA = "AnimeHandbook/1.0 (Android)"


def _open(url: str, headers: dict[str, str] | None, *, method: str = "GET", extra: dict[str, str] | None = None):
    request = urllib.request.Request(url, method=method)
    request.add_header("User-Agent", _UA)
    for key, value in (headers or {}).items():
        if key and value:
            try:
                request.add_header(str(key), str(value))
            except ValueError:
                continue
    for key, value in (extra or {}).items():
        request.add_header(key, value)
    return urllib.request.urlopen(request, timeout=_TIMEOUT)


def _content_length(url: str, headers: dict[str, str] | None) -> int | None:
    try:
        with _open(url, headers, method="HEAD") as response:
            raw = response.headers.get("Content-Length")
            if raw and str(raw).isdigit():
                return int(raw)
    except (urllib.error.URLError, OSError, ValueError):
        pass
    # HEAD 被拒（403/405）或没给长度：只要一个字节，从 Content-Range 里读总量
    try:
        with _open(url, headers, extra={"Range": "bytes=0-0"}) as response:
            raw = response.headers.get("Content-Range") or ""
            match = re.search(r"/(\d+)\s*$", raw)
            if match:
                return int(match.group(1))
    except (urllib.error.URLError, OSError, ValueError):
        pass
    return None


def _read_text(url: str, headers: dict[str, str] | None) -> str:
    with _open(url, headers) as response:
        payload = response.read(_MAX_PLAYLIST_BYTES)
    return payload.decode("utf-8", "replace")


def _absolute(base: str, ref: str) -> str:
    if ref.startswith("http://") or ref.startswith("https://"):
        return ref
    if ref.startswith("//"):
        return "https:" + ref
    if ref.startswith("/"):
        match = re.match(r"(https?://[^/]+)", base)
        return (match.group(1) if match else base) + ref
    return base.rsplit("/", 1)[0] + "/" + ref


def _playlist_info(text: str, url: str, headers: dict[str, str] | None) -> dict[str, Any]:
    """解析 m3u8：返回 {seconds, bandwidth, segments:[url...]}。"""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    seconds = 0.0
    bandwidth = 0
    segments: list[str] = []
    for index, line in enumerate(lines):
        if line.startswith("#EXTINF:"):
            try:
                seconds += float(line.split(":", 1)[1].split(",", 1)[0])
            except (ValueError, IndexError):
                continue
        elif line.startswith("#EXT-X-STREAM-INF:"):
            match = re.search(r"BANDWIDTH=(\d+)", line)
            if match:
                bandwidth = max(bandwidth, int(match.group(1)))
        elif not line.startswith("#") and (".m3u8" in line or ".ts" in line or ".m4s" in line or ".mp4" in line):
            segments.append(_absolute(url, line))
    return {"seconds": seconds, "bandwidth": bandwidth, "segments": segments}


def probe(url: str, kind: str = "", headers: dict[str, str] | None = None) -> dict[str, Any]:
    """返回 {bytes, estimated, kind, note}；拿不到就给 bytes=None 和一句原因。"""
    target = str(url or "").strip()
    if not target.lower().startswith(("http://", "https://")):
        return {"bytes": None, "estimated": False, "kind": kind, "note": "地址不是 http(s)"}

    # HLS：地址带 .m3u8，或播放器已经判定成 hls
    if "hls" in str(kind).lower() or ".m3u8" in target.lower():
        try:
            text = _read_text(target, headers)
        except (urllib.error.URLError, OSError, ValueError) as error:
            return {"bytes": None, "estimated": False, "kind": "hls", "note": f"读不到播放列表：{error}"}
        info = _playlist_info(text, target, headers)
        if info["segments"] and info["seconds"] <= 0:
            # 主列表：拿第一个变体再读一次，才有总时长
            try:
                variant = _read_text(info["segments"][0], headers)
                variant_info = _playlist_info(variant, info["segments"][0], headers)
                info = {"seconds": variant_info["seconds"], "bandwidth": info["bandwidth"],
                        "segments": variant_info["segments"]}
            except (urllib.error.URLError, OSError, ValueError):
                pass
        if info["bandwidth"] and info["seconds"]:
            return {"bytes": int(info["bandwidth"] / 8 * info["seconds"]), "estimated": True,
                    "kind": "hls", "note": "按码率 × 时长估算"}
        if info["segments"] and info["seconds"]:
            first = _content_length(info["segments"][0], headers)
            if first:
                per_second = first / max(info["seconds"] / max(len(info["segments"]), 1), 0.1)
                return {"bytes": int(per_second * info["seconds"]), "estimated": True,
                        "kind": "hls", "note": "按首片体积外推"}
        return {"bytes": None, "estimated": True, "kind": "hls", "note": "播放列表里没有可用的大小信息"}

    size = _content_length(target, headers)
    if size:
        return {"bytes": size, "estimated": False, "kind": "file", "note": ""}
    return {"bytes": None, "estimated": False, "kind": "file", "note": "服务器没给文件大小"}
