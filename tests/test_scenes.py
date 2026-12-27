import unittest
import tempfile
from pathlib import Path
from types import SimpleNamespace
from handbook import scenes, offline_config


class SceneTest(unittest.TestCase):
    def test_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = SimpleNamespace(path=root / "profile.db", asset_root=root)
            new = dict(anime_id=5, anime="测试", episode_key="0:2", episode="第二集", ms=2222)
            self.assertEqual(scenes.handle(db)["mode"], "off")
            with self.assertRaises(ValueError):
                scenes.handle(db, new)
            self.assertFalse(scenes.path(db).exists())
            offline_config.save_settings(root, {"scene_mode": "separate"})
            item = scenes.handle(db, new)["item"]
            self.assertFalse(scenes.protects(db, 5, "0:2"))
            with self.assertRaises(ValueError):
                scenes.handle(db, dict(item, end_ms=1))
            scenes.handle(db, dict(item, end_ms=5000, note="留念"))
            self.assertTrue(scenes.protects(db, 5, "0:2"))
            self.assertFalse(scenes.protects(db, 5, "0:1"))
            offline_config.save_settings(root, {"scene_mode": "off"})
            self.assertFalse(scenes.handle(db)["items"])
            offline_config.save_settings(root, {"scene_mode": "auto"})
            self.assertEqual(scenes.handle(db)["items"][0]["note"], "留念")
            scenes.handle(db, dict(item, remove=True))
            self.assertFalse(scenes.handle(db)["items"])
