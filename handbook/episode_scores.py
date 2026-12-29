"""Episode scores share the existing event identity and snapshot format."""
import re
import unicodedata

from .common import json_dumps, json_list, normalize_theme_ids, now_iso


def numeric(value):
    if (type(value) not in (float, int) or not 0 < value <= 10
            or round(value, 2) != value):
        raise ValueError("分值应为 0.01 到 10，最多两位小数")
    return value


def parse(content):
    text = unicodedata.normalize("NFKC", content).strip()
    names = ("失望", "一般", "不错", "精彩", "神回")
    if text in names:
        return 2 * (names.index(text) + 1)
    if len(text) == 5 and re.fullmatch("★+☆*", text):
        return 2 * text.count("★")
    match = re.fullmatch(r"([0-9]{1,2}(?:\.[0-9]{1,2})?)\s*(?:分|/\s*10)?", text)
    if match and 0 < float(match[1]) <= 10:
        return float(match[1])
    return None


def watch_times(database, anime_id):
    """Most recent recorded watch per key. Do not invent timestamps for imported progress."""
    with database.connect() as db:
        result = {}
        for row in db.execute("""
            SELECT episodes, created_at FROM events
            WHERE anime_id=? AND event_type='watch' AND julianday(created_at) IS NOT NULL
            ORDER BY julianday(created_at) DESC, id DESC
        """, (anime_id,)):
            for key in json_list(row["episodes"]):
                result.setdefault(str(key), row["created_at"])
        return result


def pending(database, anime_id=None):
    with database.connect() as db:
        rows = db.execute("""
            SELECT e.id, e.record_uid, e.updated_at, e.created_at, e.content, e.theme, e.themes,
                   e.episodes, e.anime_id, COALESCE(NULLIF(a.name_cn,''),a.name,'') AS title
            FROM events e LEFT JOIN anime a ON a.id=e.anime_id
            WHERE e.event_type='note' AND e.rating IS NULL
              AND (e.theme='episode_rating' OR e.themes LIKE '%episode_rating%')
              AND (? IS NULL OR e.anime_id=?)
            ORDER BY e.created_at DESC, e.id DESC
        """, (anime_id, anime_id))
        result = []
        for row in rows:
            item = dict(row)
            if "episode_rating" not in normalize_theme_ids(json_list(item.pop("themes")), item.pop("theme")):
                continue
            item["episodes"] = json_list(item["episodes"])
            item["suggested"] = parse(item["content"])
            result.append(item)
        return result


def assign(database, changes):
    if not isinstance(changes, list) or not 1 <= len(changes) <= 500:
        raise ValueError("每次请选择 1 至 500 条记录")
    with database._write_lock, database.connect() as db:
        stamp = now_iso()
        for change in changes:
            if not isinstance(change, dict):
                raise ValueError("评分记录格式不正确")
            value = numeric(change.get("value"))
            cursor = db.execute("""
                UPDATE events SET rating=?,updated_at=?
                WHERE id=? AND record_uid=? AND updated_at=? AND content=? AND rating IS NULL
                  AND event_type='note' AND (theme='episode_rating' OR themes LIKE '%"episode_rating"%')
            """, (value, stamp, change.get("id"), change.get("record_uid"),
                  change.get("updated_at"), change.get("content")))
            if cursor.rowcount != 1:
                raise ValueError("记录已发生变化，本批未保存。请重新打开整理窗口")
    return len(changes)


def remove(database, change):
    """Undo a score or remove one historical rating without deleting a linked review."""
    if (type(change.get("id")) is not int or type(change.get("anime_id")) is not int
            or not change.get("record_uid") or not isinstance(change.get("keys"), list)
            or not change["keys"] or not all(isinstance(k, str) for k in change["keys"])):
        raise ValueError("缺少评分标识，请重新打开观感页")
    with database._write_lock, database.connect() as db:
        item = db.execute("""
            SELECT * FROM events WHERE id=? AND anime_id=? AND event_type='note'
        """, (change["id"], change["anime_id"])).fetchone()
        if not item or any(k not in change or change[k] != item[k] for k in
                           ("record_uid", "updated_at", "content", "rating", "raw_directives")):
            raise ValueError("这条记录已变化，请重新打开观感页核对")
        themes = normalize_theme_ids(json_list(item["themes"]), item["theme"])
        keys = json_list(item["episodes"])
        target = set(change["keys"])
        if ("episode_rating" not in themes or not target.issubset(map(str, keys))
                or keys != change.get("episodes") or themes != change.get("themes")):
            raise ValueError("评分关联已变化，请刷新后重试")
        remaining = [k for k in keys if str(k) not in target]
        other = [t for t in themes if t != "episode_rating"]
        raw = item["raw_directives"]
        lines = raw.splitlines(keepends=True)
        raw_body = "".join(line for line in lines if not line.startswith(("#主题", "#动漫", "#集数")))
        only_score = not other and parse(item["content"]) is not None and (
            not raw_body.strip() or raw_body.strip() == item["content"].strip())
        stamp = now_iso()
        if only_score and not remaining:
            db.execute("DELETE FROM events WHERE id=?", (item["id"],))
        elif only_score:
            # Drop the stale free-form episode directive. The timeline now uses the retained keys.
            db.execute("UPDATE events SET episodes=?,raw_directives='',updated_at=? WHERE id=?",
                       (json_dumps(remaining), stamp, item["id"]))
        else:
            # Keep handwritten notes and their original episode links, even if the only tag was rating.
            other = other or ["other"]
            raw = "".join(line for line in lines if not (
                line.startswith("#主题") and line[3:].strip() in ("单集评分", "episode_rating")))
            if raw and not any(line.startswith("#主题") for line in raw.splitlines()):
                raw = "".join("#主题 " + theme + "\n" for theme in other) + raw
            db.execute("""
                UPDATE events SET theme=?,themes=?,rating=NULL,raw_directives=?,updated_at=? WHERE id=?
            """, (other[0], json_dumps(other), raw, stamp, item["id"]))
            if remaining:
                # Only the score is split off. Never duplicate reviews or attachments.
                value = item["rating"] or parse(item["content"])
                text = f"{value:g} 分" if value else item["content"]
                db.execute("""
                    INSERT INTO events(event_type,anime_id,episodes,content,theme,themes,rating,created_at,updated_at)
                    VALUES ('note',?,?,?,'episode_rating','["episode_rating"]',?,?,?)
                """, (item["anime_id"], json_dumps(remaining), text, value, item["created_at"], stamp))
    return change["anime_id"]
