"""Estimate download size using the downloader's HTTP and HLS handling."""
from __future__ import annotations

import http.client
import re
from typing import Any

from . import web_download

_TIMEOUT = 8
_MAX_PLAYLIST_BYTES = 1_500_000
_UA = "AnimeHandbook/1.0 (Android)"
_PROBE_ERRORS = (OSError, ValueError, http.client.HTTPException, web_download.WebDownloadError)


def _content_length(url: str, headers: dict[str, str]) -> int | None:
    try:
        with web_download._open(url, headers, method="HEAD", timeout=_TIMEOUT) as (response, _):
            raw = response.getheader("Content-Length") or ""
            if response.status == 200 and raw.isdecimal():
                web_download._reject_document(response, b"")
                return int(raw)
    except _PROBE_ERRORS:
        pass
    try:
        with web_download._open(url, {**headers, "Range": "bytes=0-0"}, timeout=_TIMEOUT) as (response, _):
            match = re.fullmatch(r"bytes 0-0/(\d+)", response.getheader("Content-Range") or "")
            if response.status == 206 and match:
                web_download._reject_document(response, b"")
                return int(match[1])
    except _PROBE_ERRORS:
        pass
    return None


def _read_playlist(url: str, headers: dict[str, str]) -> tuple[str, str]:
    text, final = web_download._fetch_text(url, headers, limit=_MAX_PLAYLIST_BYTES, timeout=_TIMEOUT)
    if not web_download._is_playlist(text):
        raise web_download.WebDownloadError("片源没有返回有效的播放列表")
    return text, final


def probe(url: str, kind: str = "", headers: dict[str, str] | None = None) -> dict[str, Any]:
    """Return bytes when available, with an explicit estimate flag."""
    target = str(url or "").strip()
    if not target.lower().startswith(("http://", "https://")):
        return {"bytes": None, "estimated": False, "kind": kind, "note": "地址不是 http(s)"}
    request_headers = {"User-Agent": _UA, **{str(key): str(value) for key, value in (headers or {}).items() if key and value}}
    if "hls" in str(kind).lower() or ".m3u8" in target.lower():
        try:
            text, final = _read_playlist(target, request_headers)
            bandwidth = 0
            if "#EXT-X-STREAM-INF:" in text:
                variant, bandwidth = web_download._parse_master(text, final)
                text, final = _read_playlist(variant, request_headers)
            segments = web_download._parse_media(text, final)["segments"]
            duration = sum(segment["duration"] for segment in segments)
            if bandwidth:
                return {"bytes": int(bandwidth / 8 * duration), "estimated": True,
                        "kind": "hls", "note": "按码率 × 时长估算"}
            first = _content_length(segments[0]["uri"], request_headers)
            if first and segments[0]["duration"] > 0:
                return {"bytes": int(first * duration / segments[0]["duration"]), "estimated": True,
                        "kind": "hls", "note": "按首片体积外推"}
        except _PROBE_ERRORS as error:
            return {"bytes": None, "estimated": True, "kind": "hls", "note": f"无法估算：{error}"}
        return {"bytes": None, "estimated": True, "kind": "hls", "note": "播放列表里没有可用的大小信息"}

    size = _content_length(target, request_headers)
    return {"bytes": size, "estimated": False, "kind": "file", "note": "" if size else "服务器没给文件大小"}
