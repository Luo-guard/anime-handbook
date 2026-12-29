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

    def test_watch_times_and_scope(self):
        with self.db.connect() as db:
            for stamp in ("2026-01-03T12:00:00+08:00", "2026-01-03T06:00:00Z", "bad"):
                db.execute("""
                    INSERT INTO events(event_type,anime_id,episodes,content,created_at,updated_at)
                    VALUES ('watch',1,'["0:1","0:3"]','',?,?)
                """, (stamp, stamp))
        self.add("待定")
        self.db.add_note("未关联", theme="episode_rating")
        self.assertEqual(len(scores.pending(self.db)),2)
        self.assertEqual(len(scores.pending(self.db,1)),1)
        self.assertEqual(scores.watch_times(self.db,1),dict.fromkeys(["0:1","0:3"],"2026-01-03T06:00:00Z"))
        self.assertEqual(scores.watch_times(self.db,2),{})

    def test_undo_identity_and_stale_score(self):
        self.add("6 分")
        info = self.db.add_note("8 分", 1, "episode_rating", episode_keys=["0:1"], with_identity=True)
        latest, earlier = self.db.list_anime_detail_records(1)
        self.assertEqual(info["record_uid"], latest["record_uid"])
        change = dict(latest, anime_id=1, keys=["0:1"])
        for invalid in (dict(record_uid="wrong"),dict(keys=["0:2"]),dict(content="old"),
                        dict(anime_id=2),dict(updated_at="old"),dict(rating=4)):
            with self.assertRaises(ValueError):
                scores.remove(self.db,dict(change,**invalid))
        scores.remove(self.db,change)
        self.assertEqual(self.db.list_anime_detail_records(1),[earlier])
        with self.assertRaises(ValueError):
            scores.remove(self.db,change)
        old=dict(earlier,anime_id=1,keys=["0:1"])
        self.db.update_event(earlier["id"],content="6 分",theme="episode_review",anime_id=1)
        with self.assertRaises(ValueError):
            scores.remove(self.db,old)

    def test_remove_one_shared_rating_keeps_review(self):
        self.db.add_note("难忘",1,themes=["episode_review","episode_rating"],rating=9.25,
                         episode_keys=["0:1","0:2"],raw_directives="#主题 单集评分\n#主题 单集评价\n难忘")
        rec, = self.db.list_anime_detail_records(1)
        scores.remove(self.db,dict(rec,anime_id=1,keys=["0:1"]))
        notes = self.db.list_anime_detail_records(1)
        review, = [n for n in notes if "episode_review" in n["kinds"]]
        self.assertEqual(review["episodes"],["0:1","0:2"])
        self.assertEqual(review["raw_directives"],"#主题 单集评价\n难忘")
        self.assertIsNone(review["rating"])
        rating, = [n for n in notes if "episode_rating" in n["kinds"]]
        self.assertEqual((rating["episodes"],rating["rating"]),(["0:2"],9.25))
        self.assertEqual(rating["created_at"],rec["created_at"])

    def test_remove_shared_score_and_preserve_text(self):
        self.db.add_note("8 分",1,"episode_rating",episode_keys=["0:1","0:3"])
        rec, = self.db.list_anime_detail_records(1)
        scores.remove(self.db,dict(rec,anime_id=1,keys=["0:1"]))
        self.assertEqual(self.db.list_anime_detail_records(1)[0]["episodes"],["0:3"])
        self.add("剧本很棒",8)
        rec = self.db.list_anime_detail_records(1)[0]
        scores.remove(self.db,dict(rec,anime_id=1,keys=["0:1"]))
        note = self.db.list_anime_detail_records(1)[0]
        self.assertEqual((note["content"],note["themes"],note["rating"]),("剧本很棒",["other"],None))
