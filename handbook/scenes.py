"""Local per-profile playback bookmarks. Screenshots remain owned by the gallery."""
import sqlite3
import uuid
from contextlib import closing
from . import offline_config, screenshots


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
