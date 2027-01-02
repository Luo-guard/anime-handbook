"""下载任务的显示、候选版本和网站限流策略。只读判断不改变任务或文件。"""
import json
import re
import unicodedata


def origin(job):
    if job.get("source_kind") == "web":
        return "网站下载"
    if str(job.get("source_ref") or "").startswith("follow:"):
        return "自动订阅"
    return "手动 BT"


def web_ref(job):
    try:
        ref = json.loads(str(job.get("source_ref") or "{}"))
    except ValueError:
        return None
    if isinstance(ref, dict) and all(str(ref.get(k) or "").strip() for k in ("rule", "episode")):
        return ref
    return None


def waiting_until(job):
    if job.get("source_kind") == "web" and job["status"] == "queued":
        value = (web_ref(job) or {}).get("retry_at")
        if type(value) is int and 0 < value < 10**11:
            return value
    return 0


def limit_seconds(error):
    message = str(error)
    if (getattr(error, "code", "") != "site_limited"
            and not re.search(r"HTTP\s*429\b|限制请求频率|请求频率受限", message, re.I)):
        return 0
    match = re.search(r"(\d{1,9})\s*秒", message)
    return max(1, int(match[1])) if match else 60


def archive_blocked(message):
    return str(message).startswith((
        "归档失败：归档冲突", "归档失败：归档目录", "归档失败：媒体库里有多",
        "归档失败：这些文件名里认不出集数", "归档失败：订阅命中多视频",
        "归档失败：同集版本", "归档失败：原版本已经变化", "归档失败：只入库 ",
        "归档失败：下载目录里没有找到这个任务的视频文件",
        "归档失败：下载目录里没有这一集的成品",
    )) or bool(re.match(r"归档失败：\d+ 个文件封装失败", str(message)))


def classify(jobs, playable, total):
    """保留每次尝试。相同集号只展示一条主要失败，合集按任务计数。"""
    present = {f["episode_key"] for f in playable}
    complete = 0 < total <= len(present) and all(f"0:{i}" in present for i in range(1, total + 1))
    active = {j["episode_key"] for j in jobs if j["status"] in ("queued", "downloading", "processing")}
    seen = set()
    for job in sorted(jobs, key=lambda j: (j["updated_at"], j["id"]), reverse=True):
        job["origin"] = origin(job)
        job["retry_at"] = waiting_until(job)
        if job["status"] != "failed":
            continue
        key = job["episode_key"]
        error = job.get("error") or ""
        missing = error.startswith("qBittorrent 里找不到这个任务")
        history = ""
        if key and key in present:
            history = "本集已入库"
        elif not key and complete:
            history = "正片已收齐"
        elif key and key in active:
            history = "同集正在处理"
        elif key and key in seen:
            history = "同集其他尝试"
        job["history_reason"] = history
        job["cleanable"] = missing or history in ("本集已入库", "正片已收齐")
        job["archive_blocked"] = archive_blocked(error)
        seen.add(key)


def normalized(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text).casefold())


_VERSION = re.compile(r"tv(?:放[送映]|播出)?版?|放送版|播出版|无修(?:正)?版?|無修(?:正)?版?|"
                      r"限制解除版?|解禁版?|未删减版?|未刪減版?|uncut|uncensored", re.I)
_TV = re.compile(r"tv|放送|播出", re.I)


def episode_variant(files, policy, expected=None):
    """只有去掉明确的版本标记后文件名一致、且包含同一集号时才可自动选择。"""
    from .media import episode_identity
    preference = policy.get("version", "tv")
    if preference == "ask":
        return None
    custom = normalized(policy.get("version_tag", "")) if preference == "custom" else ""
    pattern = re.compile(re.escape(custom) + "|" + _VERSION.pattern, re.I) if custom else _VERSION
    groups = set()
    choices = []
    for path in files:
        name = normalized(path.stem)
        tags = list(pattern.finditer(name))
        if len(tags) != 1 or re.search(r"预告|特典|番外|花絮|(?:^|\W)(?:ova|pv|sp|op|ed)\d*", name):
            return None
        stem = pattern.sub("", name).strip(" -_[]【】()")
        kind, number = episode_identity(path.name)
        if kind or number <= 0 or (expected and number not in expected):
            return None
        groups.add((stem, number))
        tag = tags[0][0]
        choices.append(("custom" if tag == custom else "tv" if _TV.match(tag) else "uncut", path))
    if len(groups) != 1:
        return None
    selected = [path for kind, path in choices if kind == preference]
    return selected[0] if len(selected) == 1 else None


def other_sites(anime, key, original, cooling):
    """只用已安装站点、唯一同名作品和明确的正片号，不按网页顺序猜集。"""
    from . import playback_rules as rules
    if not re.fullmatch(r"0:[1-9]\d*", key):
        return
    titles = [anime.get(k) for k in ("name_cn", "name") if anime.get(k)]
    if not titles:
        return
    names = {normalized(t) for t in titles}
    sites = rules.rule_list()["items"]
    host = next((s["host"] for s in sites if s["id"] == original), "")
    checked = 0
    for site in sites:
        rule_id = site["id"]
        if (rule_id == original or site.get("deprecated") or not site.get("installed")
                or (host and site.get("host") == host) or cooling(rule_id)):
            continue
        if checked >= 3:
            break
        checked += 1
        try:
            rule = rules.installed_rule(rule_id)
            results = rules.search(rule_id, rule, titles[0])["items"]
            hits = [r for r in results if r.get("playable") and normalized(r["title"]) in names]
            if len(hits) != 1:
                continue
            provider = str(hits[0]["id"])
            data = rules.catalogue(rule_id, rule, provider)
            if data.get("title") and normalized(data["title"]) not in names:
                continue
            for line in data["sources"]:
                matches = [ep for ep in line["episodes"]
                           if str(ep.get("explicit_number") or "").lstrip("0") == key[2:]
                           and not re.search(r"预告|特别|特典|番外|花絮|(?:^|\W)(?:SP|OVA|PV|OP|ED)\d*", ep.get("title", ""), re.I)]
                if len(matches) == 1 and matches[0].get("playable"):
                    yield {"rule": rule_id, "catalogue": provider, "source": str(line["id"]),
                           "episode": str(matches[0]["id"])}, site["name"]
                    break
        except (ValueError, KeyError, OSError, rules.RequestProblem):
            continue
