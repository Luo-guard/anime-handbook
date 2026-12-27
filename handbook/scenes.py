"""Local per-profile playback bookmarks. Screenshots remain owned by the gallery."""
import subprocess
import threading
from pathlib import Path
import sqlite3
import uuid
from contextlib import closing
from . import media, offline_config, screenshots
from .offline import OfflineStore


def path(db):
    return db.path.with_name(db.path.name + ".scenes.sqlite")


def connect(db):
    conn = sqlite3.connect(path(db))
    conn.row_factory = sqlite3.Row
    conn.execute("""CREATE TABLE IF NOT EXISTS scenes (
        id TEXT PRIMARY KEY, anime_id INTEGER, anime TEXT, episode_key TEXT,
        episode TEXT, ms INTEGER, end_ms INTEGER, image TEXT, note TEXT, tags TEXT)""")
    return conn


def protects(db, anime_id, key):
    if not path(db).exists():
        return False
    with closing(connect(db)) as con:
        return bool(con.execute("SELECT 1 FROM scenes WHERE anime_id=? AND episode_key=? AND end_ms>ms",
                                (anime_id, key)).fetchone())


def handle(db, body=None):
    mode = offline_config.load(db.asset_root)["scene_mode"]
    if body is None:
        items = []
        if mode != "off" and path(db).exists():
            with closing(connect(db)) as con:
                items = [dict(r) for r in con.execute("SELECT * FROM scenes ORDER BY rowid DESC")]
        return dict(ok=True, mode=mode, items=items)
    if mode == "off":
        raise ValueError("名场面已关闭")
    uid = str(body.get("id") or "")
    if body.get("export") is True:
        with closing(connect(db)) as con:
            scene = con.execute("SELECT * FROM scenes WHERE id=?", (uid,)).fetchone()
        if not scene or scene["end_ms"] <= scene["ms"]:
            raise ValueError("请先保存片段的起止时间")
        if not _export_lock.acquire(blocking=False):
            raise ValueError("已有片段正在导出，请稍后重试")
        try:
            return export_clip(db, scene)
        finally:
            _export_lock.release()
    with closing(connect(db)) as con, con:
        if uid and not con.execute("SELECT 1 FROM scenes WHERE id=?", (uid,)).fetchone():
            raise ValueError("名场面已移除，请刷新")
        if body.get("remove") is True:
            con.execute("DELETE FROM scenes WHERE id=?", (uid,))
            return dict(ok=True)
        start, end = int(body["ms"]), int(body.get("end_ms") or 0)
        if not 0 <= start <= 360000000 or end and not start < end <= 360000000:
            raise ValueError("请检查起止时间")
        fields = (start, end, str(body.get("note") or ""), str(body.get("tags") or ""))
        if len(fields[2]) > 4000 or len(fields[3]) > 120:
            raise ValueError("感想或标签过长")
        if uid:
            con.execute("UPDATE scenes SET ms=?,end_ms=?,note=?,tags=? WHERE id=?", (*fields, uid))
        else:
            image = str(body.get("image") or "")
            if image and not screenshots.image_path(db.asset_root, image):
                raise ValueError("找不到截图")
            uid = uuid.uuid4().hex
            con.execute("INSERT INTO scenes VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (uid, int(body["anime_id"]), str(body["anime"])[:300],
                         str(body["episode_key"])[:200], str(body["episode"])[:200],
                         start, end, image, fields[2], fields[3]))
        return dict(ok=True, item=dict(con.execute("SELECT * FROM scenes WHERE id=?", (uid,)).fetchone()))


_export_lock = threading.Lock()


def export_clip(db, scene):
    """Export only a registered local episode. Never accept a path from the browser."""
    row = OfflineStore(db).file_for(scene["anime_id"], scene["episode_key"])
    if not row:
        raise ValueError("本集没有本地视频，请先下载入库")
    paths = offline_config.resolved(offline_config.load(db.asset_root))
    root = Path(paths["media_root"]).resolve()
    video = Path(row["file_path"])
    if (root == Path(root.anchor) or not video.is_absolute() or video.resolve() != video
            or not video.is_relative_to(root) or video.suffix.lower() not in media.VIDEO_SUFFIXES
            or not video.is_file() or row["file_size"] and video.stat().st_size != row["file_size"]):
        raise ValueError("原视频不可用或已变更，请检查媒体库")
    binary = media.tool_path("ffmpeg")
    if not binary:
        raise ValueError("找不到 FFmpeg，请安装并加入 PATH")
    base = Path(paths["screenshot_root"]).resolve()
    folder = base / "名场面片段"
    if folder.resolve() != folder:
        raise ValueError("导出目录不能是链接")
    start, end = scene["ms"], scene["end_ms"]
    try:
        duration = media.probe(video)["duration_ms"]
    except media.MediaError as error:
        raise ValueError(str(error)) from error
    if not duration or end > duration:
        raise ValueError("片段超出视频时长，请修改结束时间")
    name = media.safe_name(scene["anime"] + " " + scene["episode"])[:80]
    target = folder / f"{name}_{start}-{end}_{uuid.uuid4().hex[:8]}.mp4"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as output:
            try:
                result = subprocess.run([
                    binary, "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file",
                    "-ss", str(start / 1000), "-i", str(video), "-t", str((end-start) / 1000),
                    "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mp4", "-movflags",
                    "frag_keyframe+empty_moov", "pipe:1"],
                    stdout=output, stderr=subprocess.DEVNULL, timeout=300,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                if result.returncode or not output.tell():
                    raise ValueError("导出失败，请检查视频和 FFmpeg 编码支持")
            except BaseException:
                output.close()
                target.unlink(missing_ok=True)
                raise
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ValueError("无法完成导出，请检查目录权限、空间或缩短片段") from error
    return dict(ok=True, path=str(target))
