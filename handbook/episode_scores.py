"""Episode scores share the existing event identity and snapshot format."""
import re
import unicodedata

from .common import json_list, normalize_theme_ids, now_iso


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


def pending(database):
    with database.connect() as db:
        rows = db.execute("""
            SELECT e.id, e.record_uid, e.updated_at, e.created_at, e.content, e.theme, e.themes,
                   e.episodes, e.anime_id, COALESCE(NULLIF(a.name_cn,''),a.name,'') AS title
            FROM events e LEFT JOIN anime a ON a.id=e.anime_id
            WHERE e.event_type='note' AND e.rating IS NULL
              AND (e.theme='episode_rating' OR e.themes LIKE '%episode_rating%')
            ORDER BY e.created_at DESC, e.id DESC
        """)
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
