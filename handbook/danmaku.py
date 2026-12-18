"""弹幕数据源：本地弹幕文件解析 + 弹弹play 兼容 API 代理。

刻意不碰播放内核：视频仍是原生 ``<video>`` 播 mp4（Range 流），弹幕只是浮在
canvas 上的一层，NijiLucid 这类抓帧超分扩展照常接管原生 video。

这里只负责把各种来源的弹幕归一成同一份::

    [{"time": 12.34, "mode": 1, "size": 25, "color": "#ffffff", "text": "..."}]

mode 沿用 B 站约定：1 滚动、4 底部固定、5 顶部固定。
"""
from __future__ import annotations

import base64
import hashlib
import html
import ipaddress
import json
import os
import re
import time
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

MAX_LOCAL_BYTES = 8 * 1024 * 1024
MAX_UPSTREAM_BYTES = 8 * 1024 * 1024
# 在线源只允许官方域名、社区公共弹幕源、本机和私有网段，避免这个接口被当成任意 URL 代理。
ALLOWED_HOSTS = {
    "api.dandanplay.net", "localhost", "127.0.0.1", "::1",
    # 社区公共弹幕源（danmu_api 生态）：随社区起落，失效的留着无害。
    "api.danmu.icu", "fc.lyz05.cn", "dmku.hls.one", "se.678.ooo",
    "danmu.56uxi.com", "dm.lxlad.com", "danmuapi.vercel.app",
    "hub.saintic.com", "danmu.satic.cn",
}


def _color(value) -> str:
    try:
        number = int(str(value).strip(), 0) & 0xFFFFFF
    except (TypeError, ValueError):
        return "#ffffff"
    return f"#{number:06x}"


def _time(value) -> float | None:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if -1 < number < 86400 else None


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", str(text)))).strip()[:200]


def parse_bili_xml(text: str) -> list[dict]:
    """B 站 / 弹弹play 导出的 XML：``<d p="时间,模式,字号,颜色,...">文字</d>``。"""
    items: list[dict] = []
    pattern = re.compile(r"<d\s+p=[\"']([^\"']*)[\"'][^>]*>(.*?)</d>", re.S | re.I)
    for match in pattern.finditer(text):
        seconds = _time(match.group(1).split(",")[0])
        if seconds is None:
            continue
        fields = match.group(1).split(",")
        content = _clean(match.group(2))
        if not content:
            continue
        try:
            mode = int(fields[1])
        except (IndexError, ValueError):
            mode = 1
        if mode not in (1, 4, 5, 6, 7, 8):
            mode = 1
        try:
            size = max(12, min(48, int(float(fields[2]))))
        except (IndexError, ValueError):
            size = 25
        items.append({
            "time": round(seconds, 3),
            "mode": mode,
            "size": size,
            "color": _color(fields[3]) if len(fields) > 3 else "#ffffff",
            "text": content,
        })
    return sorted(items, key=lambda item: item["time"])


def parse_dandan_json(payload) -> list[dict]:
    """弹弹play ``/api/v2/comment/{id}``：``comments[].p = "时间,模式,颜色,uid"``。

    也接受我们自己导出的归一化数组，方便用户把任意弹幕文件直接拖进来。
    """
    if isinstance(payload, list):
        comments = payload
    elif isinstance(payload, dict):
        comments = payload.get("comments") or payload.get("danmaku") or payload.get("items") or []
    else:
        return []
    if not isinstance(comments, list):
        return []
    items: list[dict] = []
    for entry in comments:
        if not isinstance(entry, dict):
            continue
        if "p" in entry:
            fields = str(entry.get("p") or "").split(",")
            seconds = _time(fields[0])
            if seconds is None:
                continue
            try:
                mode = int(fields[1])
            except (IndexError, ValueError):
                mode = 1
            color = _color(fields[2]) if len(fields) > 2 else "#ffffff"
            size = 25
        else:
            # 动画疯按十分之一秒计时，位置 0/1/2 对应滚动、顶部、底部。
            if "position" in entry and "mode" not in entry:
                try:
                    entry = {**entry, "time": float(entry["time"]) / 10,
                             "mode": {1: 5, 2: 4}.get(int(entry["position"]), 1)}
                except (KeyError, ValueError, TypeError, OverflowError):
                    continue
            seconds = _time(entry.get("time"))
            if seconds is None:
                continue
            try:
                mode = int(entry.get("mode") or 1)
            except (TypeError, ValueError):
                mode = 1
            color = str(entry.get("color") or "#ffffff")
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                color = "#ffffff"
            size = 25
        content = _clean(str(entry.get("m") or entry.get("text") or ""))
        if not content:
            continue
        items.append({
            "time": round(seconds, 3),
            "mode": mode if mode in (1, 4, 5, 6, 7, 8) else 1,
            "size": size,
            "color": color,
            "text": content,
        })
    return sorted(items, key=lambda item: item["time"])


def parse_text(text: str) -> list[dict]:
    """按内容猜格式：XML 走 B 站解析，其余按 JSON。"""
    stripped = text.lstrip("\ufeff \t\r\n")
    if stripped.startswith("<"):
        return parse_bili_xml(stripped)
    try:
        return parse_dandan_json(json.loads(stripped))
    except (ValueError, TypeError):
        return []


def local_danmaku_files(video_path: str | Path) -> list[Path]:
    """找同一集配套的弹幕文件：同名 .xml/.json、``*.danmaku.xml``，
    或同目录里唯一的 .xml（字幕组打包时常见的形态）。"""
    video = Path(str(video_path or ""))
    if not video.is_file():
        return []
    folder = video.parent
    stem = video.stem
    names = [
        stem + ".xml", stem + ".json",
        stem + ".danmaku.xml", stem + ".danmaku.json",
        stem + ".dandanplay.xml",
    ]
    found: list[Path] = []
    for name in names:
        candidate = folder / name
        if candidate.is_file() and candidate.stat().st_size <= MAX_LOCAL_BYTES:
            found.append(candidate)
    if found:
        return found
    try:
        singles = [
            item for item in sorted(folder.iterdir())
            if item.is_file() and item.suffix.lower() == ".xml"
            and item.stat().st_size <= MAX_LOCAL_BYTES
        ]
    except OSError:
        return []
    return singles[:1] if len(singles) == 1 else []


def load_local(video_path: str | Path) -> list[dict]:
    items: list[dict] = []
    for candidate in local_danmaku_files(video_path):
        try:
            text = candidate.read_text(encoding="utf-8-sig", errors="replace")
        except OSError:
            continue
        items.extend(parse_text(text))
    return sorted(items, key=lambda item: item["time"])


def safe_base(base: str) -> str:
    """校验在线源地址，防止这个本机接口变成任意 URL 代理。"""
    value = str(base or "").strip().rstrip("/")
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("弹幕服务地址需以 http:// 或 https:// 开头")
    host = parsed.hostname.strip("[]").lower()
    if host in ALLOWED_HOSTS:
        return value
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        raise ValueError("只允许填弹弹play 官方地址，或本机 / 局域网自建服务") from None
    if address.is_private or address.is_loopback:
        return value
    raise ValueError("在线弹幕源只允许官方域名或本机 / 局域网地址")


def signed_headers(app_id: str, app_secret: str, full_url: str) -> dict[str, str]:
    """官方开放 API 签名：base64(sha256(AppId + Timestamp + Path + AppSecret))。

    Path 是不含域名与查询参数的路径；自建服务通常把 token 放在路径前缀里，
    那种情况下不传 app_id/app_secret，签名头也就不加了。
    """
    if not app_id or not app_secret:
        return {}
    timestamp = str(int(time.time()))
    path = urllib.parse.urlsplit(full_url).path
    raw = f"{app_id}{timestamp}{path}{app_secret}".encode("utf-8")
    signature = base64.b64encode(hashlib.sha256(raw).digest()).decode("ascii")
    return {
        "X-AppId": app_id,
        "X-Signature": signature,
        "X-Timestamp": timestamp,
    }


def _system_proxy() -> str:
    """Windows 系统代理。urllib 默认不读它，之前周表就是栽在这里。"""
    if os.name != "nt":
        return ""
    try:
        import winreg
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except OSError:
        return ""
    server = str(server or "").strip()
    if not enabled or not server or "=" in server:
        return ""
    return server if "://" in server else "http://" + server


def fetch_upstream(base: str, api_path: str, *, app_id: str = "",
                   app_secret: str = "", timeout: float = 15) -> str:
    """转发弹弹play 兼容 API，返回响应文本（前端负责解析）。"""
    root = safe_base(base)
    if not api_path.startswith("/") or ".." in api_path:
        raise ValueError("弹幕接口路径不合法")
    url = root + api_path
    headers = {
        "User-Agent": "AnimeHandbook/1.0 (personal danmaku client)",
        "Accept": "application/json, text/xml, */*",
    }
    headers.update(signed_headers(str(app_id or ""), str(app_secret or ""), url))
    request = urllib.request.Request(url, headers=headers)
    proxy = _system_proxy()
    attempts = [""]
    if proxy:
        attempts.append(proxy)
    last: Exception | None = None
    for candidate in attempts:
        try:
            if candidate:
                opener = urllib.request.build_opener(
                    urllib.request.ProxyHandler({"http": candidate, "https": candidate})
                )
                source = opener.open
            else:
                source = urllib.request.urlopen
            with source(request, timeout=timeout) as response:
                data = response.read(MAX_UPSTREAM_BYTES + 1)
            if len(data) > MAX_UPSTREAM_BYTES:
                raise ValueError("弹幕响应过大")
            return data.decode("utf-8-sig", errors="replace")
        except Exception as error:  # noqa: BLE001 - 直连失败才试系统代理
            last = error
            continue
    raise ValueError(f"弹幕服务连不上：{last}")

class _NoVideoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("弹幕接口发生跳转，请检查分集链接")


def _video_data(url, referer, data=None):
    # 只访问下面拼出的固定平台接口，不转发用户的查询参数、Cookie 或官方源凭据。
    request = urllib.request.Request(url, data=data, headers={
        "User-Agent": "Mozilla/5.0", "Referer": referer, "Accept-Encoding": "identity",
    })
    with urllib.request.build_opener(_NoVideoRedirect()).open(request, timeout=10) as response:
        raw = response.read(MAX_UPSTREAM_BYTES + 1)
        encoding = response.headers.get("Content-Encoding", "").lower()
    if len(raw) > MAX_UPSTREAM_BYTES:
        raise ValueError("弹幕响应过大")
    if encoding in ("deflate", "gzip"):
        for bits in (47, -15):
            try:
                decoder = zlib.decompressobj(bits)
                raw = decoder.decompress(raw, MAX_UPSTREAM_BYTES + 1)
                break
            except zlib.error:
                if bits == -15:
                    raise ValueError("无法解压弹幕数据") from None
        if not decoder.eof or len(raw) > MAX_UPSTREAM_BYTES:
            raise ValueError("弹幕响应不完整或过大")
    return raw.decode("utf-8-sig")


def fetch_video_danmaku(value):
    """从用户指定的单集页面提取公开弹幕，只传递视频编号。"""
    from .video_links import canonical_video_url
    value = str(value).strip()
    if re.fullmatch(r"BV[0-9a-zA-Z]{10}", value):
        value = "https://www.bilibili.com/video/" + value
    url = urllib.parse.urlsplit(value)
    if url.scheme == "https" and url.netloc == "ani.gamer.com.tw" and url.path == "/animeVideo.php":
        sn = urllib.parse.parse_qs(url.query).get("sn", [])
        if len(sn) != 1 or not re.fullmatch(r"[1-9][0-9]{0,11}", sn[0]):
            raise ValueError("请输入动画疯单集播放链接")
        try:
            raw = _video_data("https://ani.gamer.com.tw/ajax/danmuGet.php",
                              "https://ani.gamer.com.tw/animeVideo.php?sn=" + sn[0],
                              ("sn=" + sn[0]).encode("ascii"))
            rows = json.loads(raw)
        except (OSError, ValueError) as error:
            raise ValueError("动画疯未允许读取或暂时不可用，可改用聚合源或导入 JSON") from error
        if not isinstance(rows, list):
            raise ValueError("动画疯未返回弹幕列表")
        return {"provider": "巴哈姆特动画疯", "items": parse_dandan_json(rows)}
    if url.hostname not in {"bilibili.com", "www.bilibili.com"}:
        raise ValueError("请粘贴 B 站或巴哈姆特动画疯的单集播放链接")
    page = urllib.parse.urlsplit(canonical_video_url(value))
    key = page.path.rstrip("/").split("/")[-1]
    referer = "https://www.bilibili.com/"
    if key.startswith("ss"):
        raise ValueError("这是整季链接，请打开具体一集并复制 ep 链接")
    try:
        if key.startswith("ep"):
            raw = _video_data("https://api.bilibili.com/pgc/view/web/season?ep_id=" + key[2:], referer)
            rows = json.loads(raw)["result"]["episodes"]
            cid = next(row["cid"] for row in rows if str(row["id"]) == key[2:])
        else:
            part = int(urllib.parse.parse_qs(page.query).get("p", ["1"])[0])
            raw = _video_data("https://api.bilibili.com/x/web-interface/view?bvid=" + key, referer)
            rows = json.loads(raw)["data"]["pages"]
            cid = next(row["cid"] for row in rows if int(row["page"]) == part)
        if not re.fullmatch(r"[1-9][0-9]{0,18}", str(cid)):
            raise ValueError()
        xml = _video_data("https://comment.bilibili.com/" + str(cid) + ".xml", referer)
        if "<i>" not in xml:
            raise ValueError()
    except (OSError, ValueError, TypeError, KeyError, StopIteration) as error:
        raise ValueError("无法读取 B 站弹幕，请检查分集或稍后重试") from error
    return {"provider": "哔哩哔哩", "items": parse_bili_xml(xml)}
