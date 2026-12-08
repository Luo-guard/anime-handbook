"""手机端的视频库数据：只给「有哪些番、哪些集、多大、看到哪」，不给视频内容。

图片库那套是扫文件夹，视频这里直接查数据库：`local_files` 已经有番剧、集号、
大小、观看进度，比重新扫盘准，也不会因为文件多而卡。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from . import media as media_tools


def _label(key: str, title: str = "") -> str:
    text = media_tools.label_for_key(key) or ""
    if text:
        return text
    return str(key or "未知集")


def library(db: Any) -> dict[str, Any]:
    """按番剧分组列出媒体库里的视频（不含路径，手机端不需要知道）。"""
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT f.id, f.anime_id, f.episode_key, f.file_size, f.resume_ms, f.duration_ms,
                   COALESCE(NULLIF(a.name_cn, ''), a.name, '') AS title
            FROM local_files f
            LEFT JOIN anime a ON a.id = f.anime_id
            ORDER BY f.anime_id, f.id
            """
        ).fetchall()

    groups: dict[int, dict[str, Any]] = {}
    for row in rows:
        item = dict(row)
        anime_id = int(item.get("anime_id") or 0)
        group = groups.setdefault(anime_id, {
            "anime_id": anime_id,
            "title": str(item.get("title") or f"番剧 {anime_id}"),
            "count": 0,
            "bytes": 0,
            "cover": f"cover?anime={anime_id}",
            "episodes": [],
        })
        size = int(item.get("file_size") or 0)
        label = _label(str(item.get("episode_key") or ""))
        group["episodes"].append({
            "file_id": int(item["id"]),
            "key": str(item.get("episode_key") or ""),
            "label": label,
            "save_name": _file_name(group["title"], label),
            "bytes": size,
            "resume_ms": int(item.get("resume_ms") or 0),
            "duration_ms": int(item.get("duration_ms") or 0),
        })
        group["count"] += 1
        group["bytes"] += size

    def episode_order(key: str, file_id: int) -> tuple[int, int]:
        text = str(key or "").split(":")[-1]
        digits = "".join(ch for ch in text if ch.isdigit())
        return (int(digits) if digits else 10**6, int(file_id))

    for group in groups.values():
        group["episodes"].sort(key=lambda ep: episode_order(ep.get("key") or "", ep["file_id"]))

    items = sorted(groups.values(), key=lambda group: (-int(group["bytes"]), group["title"]))
    return {
        "groups": items,
        "total": sum(int(group["count"]) for group in items),
        "bytes": sum(int(group["bytes"]) for group in items),
    }


def _file_name(title: str, label: str, suffix: str = ".mp4") -> str:
    name = f"{title} {label}{suffix}".strip() if title else f"{label}{suffix}"
    for bad in '<>:"/\\|?*':
        name = name.replace(bad, "_")
    return name


def file_entry(db: Any, file_id: int) -> tuple[Path, str] | None:
    """下载用：返回（真实路径, 建议文件名）；路径不存在或越界就当他没有。"""
    with db.connect() as conn:
        row = conn.execute(
            """
            SELECT f.file_path, f.episode_key,
                   COALESCE(NULLIF(a.name_cn, ''), a.name, '') AS title
            FROM local_files f
            LEFT JOIN anime a ON a.id = f.anime_id
            WHERE f.id = ?
            """,
            (int(file_id),),
        ).fetchone()
    if not row:
        return None
    item = dict(row)
    path = Path(str(item.get("file_path") or ""))
    if not path.is_file():
        return None
    title = str(item.get("title") or "").strip()
    label = _label(str(item.get("episode_key") or ""), title)
    return path, _file_name(title, label, path.suffix or ".mp4")
