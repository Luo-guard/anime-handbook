"""Subscription preferences, candidate ranking and bounded RSS reads."""
import hashlib
import ipaddress
import re
import socket
import time
import http.client
import ssl
from urllib.parse import urljoin, urlsplit, quote
from . import media, mikan

OPTIONS = {
    "quality": ("", "1080", "720", "2160"),
    "language": ("", "简", "繁"),
    "engine": ("qb", "builtin"),
    "version": ("tv", "uncut", "custom", "ask"),
    "mode": ("", "new", "latest", "season"),
}
FLAGS = ("cross", "adaptive", "fallback", "upgrade", "notify", "probe", "server")


def external(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443):
        raise ValueError("RSS 和种子请使用公网 HTTPS 地址")
    return parsed.hostname


def normalize(raw):
    result = {}
    for key, values in OPTIONS.items():
        value = raw.get(key, values[0])
        if value not in values:
            raise ValueError("订阅选项无效")
        result[key] = value
    for flag in FLAGS:
        result[flag] = raw.get(flag) is True
    result["wait"] = max(0, min(72, int(raw.get("wait", 0))))
    result["groups"] = str(raw.get("groups", ""))[:300].strip()
    if result["version"] == "custom":
        tag = str(raw.get("version_tag") or "").strip()
        if not 1 <= len(tag) <= 32 or not any(c.isalpha() for c in tag):
            raise ValueError("请填写文件名中的版本标记，不能只填数字")
        result["version_tag"] = tag
    feeds = list(dict.fromkeys(str(raw.get("feeds", "")).split()))
    if len(feeds) > 5:
        raise ValueError("最多添加 5 个 RSS 地址")
    for url in feeds:
        external(url)
    result["feeds"] = "\n".join(feeds)
    return result


def identity(item):
    return hashlib.sha256((item.get("torrent_url") or item["id"]).encode()).hexdigest()[:20]


def score(item, policy, group=""):
    title = item.get("title") or item.get("source_title") or ""
    text = (title + " " + str(item.get("subtitles") or "")).translate(str.maketrans("簡", "简"))
    res = re.search(r"2160|1080|720|4K", str(item.get("resolution") or "") + " " + title, re.I)
    quality = res[0].upper().replace("4K", "2160") if res else ""
    language = policy["language"]
    langs = media.subtitle_languages(text)
    raw = bool(re.search(r"生肉|[无無]字幕|\b(?:no[ ._-]?subs?|unsubbed)\b", text, re.I)
               or (not langs and re.search(r"\braw\b", text, re.I)))
    lang_ok = not raw and (not language or language in langs)
    quality_ok = not policy["quality"] or quality == policy["quality"]
    groups = [g.strip().casefold() for g in re.split("[,，]", policy["groups"] or group) if g.strip()]
    name = (item.get("group") or item.get("group_name") or "").casefold()
    bonus = max(1, 15 - groups.index(name)) if name in groups else 0
    points = 60 * lang_ok + 30 * quality_ok + bonus + {"2160": 8, "1080": 6, "720": 3}.get(quality, 0)
    if raw:
        points -= 60
    elif langs:
        points += 4
    return points, bool(lang_ok and quality_ok and (not policy["groups"] or not groups or name == groups[0]))


def fetch(url, limit):
    # Reuse the validated IP, keep the original hostname for SNI and certificate checks.
    host = external(url)
    endpoints = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not endpoints or any(not ipaddress.ip_address(a[4][0]).is_global for a in endpoints):
        raise ValueError("不支持内部地址")
    parsed = urlsplit(url)
    target = parsed.path or "/"
    if parsed.query:
        target += "?" + parsed.query
    connection = http.client.HTTPSConnection(host, timeout=6)
    try:
        with socket.create_connection((endpoints[0][4][0], 443), timeout=6) as sock:
            connection.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
            connection.request("GET", target, headers={"User-Agent": "AnimeHandbook/1.0"})
            with connection.getresponse() as response:
                if response.status != 200:
                    raise ValueError("资源请求失败，请使用直链")
                data = response.read(limit + 1)
    finally:
        connection.close()
    if len(data) > limit:
        raise ValueError("资源过大")
    return data


def sources(keyword, config, policy):
    errors, items = [], []
    try:
        items.extend(mikan.search(keyword, prefer=str(config.get("mikan_host") or ""), limit=100)["items"])
    except mikan.MikanError as exc:
        if not policy["feeds"]:
            raise
        errors.append("蜜柑不可用")
    for i, template in enumerate(policy["feeds"].splitlines(), 1):
        try:
            url = template.replace("{keyword}", quote(keyword, safe=""))
            for row in mikan.parse_feed(fetch(url, 2 << 20), url)[:100]:
                if row.get("torrent_url"):
                    row["torrent_url"] = urljoin(url, row["torrent_url"])
                    external(row["torrent_url"])
                    row["rss"] = True
                    items.append(row)
        except Exception:
            errors.append(f"RSS {i} 不可用")
    if not items and errors:
        raise mikan.MikanError(" · ".join(errors))
    return items, errors


def choose(rows, policy, group, skipped, probe=False):
    ranked = {}
    for row in rows:
        ranked[identity(row)] = row
    options = sorted(ranked.values(), key=lambda x: (identity(x) not in skipped, score(x, policy, group)[0],
                                                      str(x.get("published_at") or "")), reverse=True)
    if probe:
        samples = []
        for row in options[:3]:
            try:
                start = time.monotonic()
                payload = fetch(row["torrent_url"], mikan.MAX_TORRENT_BYTES)
                if not payload.startswith(b"d"):
                    continue
                row["latency"] = round((time.monotonic() - start) * 1000)
                row["payload"] = payload
                samples.append(row)
            except Exception:
                continue
        if samples:
            return max(samples, key=lambda x: (identity(x) not in skipped, score(x, policy, group)[0], -x["latency"]))
    return options[0]


def interval(state):
    if not state.get("policy", {}).get("adaptive"):
        return 21600
    return 1800 if state.get("waiting") or state.get("pending") else 7200 if state.get("recent") else 43200


def notify(message):
    """Windows desktop notification. Never interpolate feed text into the command."""
    import os
    import subprocess
    if os.name != "nt" or os.environ.get("ANIME_HANDBOOK_SANDBOX") == "1":
        return
    script = """
    [Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime] > $null
    $doc = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(4)
    $doc.GetElementsByTagName('text').Item(0).InnerText = $env:HANDBOOK_NOTICE
    $toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Microsoft.Windows.Explorer').Show($toast)
    """
    try:
        subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                         env={**os.environ, "HANDBOOK_NOTICE": "动漫手账 · " + message[:160]},
                         creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    except OSError:
        pass
