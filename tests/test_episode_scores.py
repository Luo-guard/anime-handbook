import tempfile
import unittest
from pathlib import Path

from handbook import episode_scores as scores
from handbook.database import HandbookDB


class Scores(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = HandbookDB(self.root / "test.db", asset_root=self.root)
        with self.db.connect() as db:
            db.execute("INSERT INTO anime(id,name,collection_type,created_at,updated_at) VALUES(1,'demo',3,'2026-01-01','2026-01-01')")

    def add(self, text, rating=None):
        return self.db.add_note(text, 1, "episode_rating", episode_keys=["0:1"], rating=rating)

    def test_values(self):
        for text, expected in [("8.25 分", 8.25), ("精彩", 8), ("★★★☆☆", 6), ("９/１０", 9), ("很好！", None)]:
            self.assertEqual(scores.parse(text), expected)
        for value in [0, True, 11, -1, 2.222, float("nan")]:
            with self.assertRaises(ValueError):
                self.add("test", value)
        self.add("8.25 分")
        self.assertEqual(self.db.episode_record_annotations(1)["0:1"][0]["rating"], 8.25)

    def test_manual_and_snapshot(self):
        uid = self.add("特别喜欢")
        row, = scores.pending(self.db)
        scores.assign(self.db, [dict(row, value=9.25)])
        self.assertEqual(scores.pending(self.db), [])
        self.db.update_event(uid, content="特别喜欢", anime_id=1, theme="episode_rating")
        self.db.export_snapshot(self.root / "snapshot.db")
        self.db.import_snapshot(self.root / "snapshot.db")
        item, = self.db.list_anime_detail_records(1)
        self.assertEqual((item["content"],item["rating"],item["created_at"]),("特别喜欢",9.25,row["created_at"]))
        self.db.update_event(item["id"], content="7 分", anime_id=1, theme="episode_rating")
        self.assertEqual(self.db.list_anime_detail_records(1)[0]["rating"],7)

    def test_stale_batch(self):
        self.add("甲")
        self.add("乙")
        self.db.add_note("8 分", 1, "episode_review")
        a, b = scores.pending(self.db)
        with self.assertRaises(ValueError):
            scores.assign(self.db,[dict(a,value=6),dict(b,value=7,content="变更")])
        self.assertEqual(len(scores.pending(self.db)),2)
