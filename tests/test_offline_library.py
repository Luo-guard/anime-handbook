"""「我的库」聚合：分组、已看统计、继续观看指向、磁盘字段。"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from handbook import database, offline_config
from handbook.offline_service import OfflineService


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.media = self.root / "media"
        self.media.mkdir()
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        offline_config.save(self.root, {"media_root": str(self.media), "auto_follow": False})
        self.service = OfflineService(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def _make_anime(self, anime_id: int, name: str, *, watched: list[str], episodes: list[dict] | None = None):
        import json
        with self.db.connect() as db:
            db.execute(
                "INSERT INTO anime (id, name, name_cn, collection_type, episode_count,"
                " watched_episodes, episodes, active, created_at, updated_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?)",
                (anime_id, name, name, 1, 12,
                 json.dumps(watched), json.dumps(episodes or []), 1, "2026-01-01T00:00:00", "2026-01-01T00:00:00"),
            )

    def _make_file(self, anime_id: int, key: str, name: str, *, size: int = 100, resume: int = 0,
                   duration: int = 0, media_id: int = 0):
        target = self.media / name
        target.write_bytes(b"x" * size)
        self.service.store.replace_file(
            anime_id=anime_id, episode_key=key, file_path=str(target),
            file_size=size, duration_ms=duration, media_id=media_id,
        )
        if resume:
            self.service.store.set_resume(anime_id, key, resume)

    def _move(self, status):
        return self.service.collection_change(7, lambda: self.db.change_collection_status(7, status))[1]

    def test_cleanup_opt_in_and_exact_pairs(self):
        self._make_anime(7, "甲", watched=["0:1"])
        self._make_file(7, "0:1", "a.mp4")
        self.assertIsNone(self._move(4))
        for invalid in ({"cleanup_enabled": True}, {"cleanup_enabled": "false", "cleanup_moves": "1>4"},
                        {"cleanup_enabled": True, "cleanup_moves": "1>4,3>3"}):
            self.assertFalse(offline_config.normalize(invalid)["cleanup_enabled"])
        offline_config.save_settings(self.root, {"cleanup_enabled": True, "cleanup_moves": "1>3,3>4"})
        self.assertIsNone(self._move(4))
        self.assertIsNone(self._move(3))
        self.assertTrue((self.media / "a.mp4").exists())
        self.assertEqual(self._move(4)["deleted"], 1)
        self.assertFalse((self.media / "a.mp4").exists())
        self.assertEqual(self.service.store.follow_excluded(7), {"0:1"})
        self.assertEqual(self.db.get_anime(7)["watched_episodes"], ["0:1"])

    def test_cleanup_mapped_folder_and_protected_files(self):
        for id_ in (7, 8):
            self._make_anime(id_, "番", watched=[])
        for n, name in enumerate(["shared.mp4", "../outside.mp4", "keep.srt", "video.mkv"], 1):
            self._make_file(7, f"0:{n}", name)
        self._make_file(8, "0:1", "shared.mp4")
        self._make_file(8, "0:2", "other.mp4")
        offline_config.save_settings(self.root, {"cleanup_enabled": True, "cleanup_moves": "1>4"})
        folder = self.db.create_custom_collection("已完结", 4)
        _, result = self.service.collection_change(7, lambda: self.db.add_to_custom_collection(folder["id"], 7))
        self.assertEqual(result, {"deleted": 1, "skipped": 3, "failed": 0})
        self.assertTrue((self.root / "outside.mp4").exists())
        self.assertEqual({p.name for p in self.media.iterdir()}, {"keep.srt", "shared.mp4", "other.mp4"})

    def test_cleanup_leaves_active_jobs_and_settles_ready(self):
        self._make_anime(7, "甲", watched=[])
        store = self.service.store
        for n, status in enumerate(("downloading", "ready"), 1):
            job = store.create_job(anime_id=7, episode_key=f"0:{n}", status=status)
            self._make_file(7, f"0:{n}", f"{n}.mp4", media_id=job["id"])
        offline_config.save_settings(self.root, {"cleanup_enabled": True, "cleanup_moves": "1>4"})
        self.assertEqual(self._move(4), {"deleted": 1, "skipped": 1, "failed": 0})
        self.assertEqual([item["status"] for item in store.jobs_for_anime(7)], ["downloading"])
        self.assertTrue((self.media / "1.mp4").exists())

    def test_cleanup_locked_video_keeps_record(self):
        from unittest.mock import patch
        self._make_anime(7, "甲", watched=[])
        self._make_file(7, "0:1", "locked.mp4")
        offline_config.save_settings(self.root, {"cleanup_enabled": True, "cleanup_moves": "1>4"})
        with patch.object(Path, "unlink", side_effect=PermissionError()):
            self.assertEqual(self._move(4)["failed"], 1)
        self.assertTrue(self.service.store.file_for(7, "0:1"))
        self.assertEqual(self.service.store.follow_excluded(7), set())
        self.assertEqual(self.db.get_anime(7)["collection_type"], 4)

    def test_groups_files_and_counts(self):
        self._make_anime(1, "测试番A", watched=["0:1"])
        self._make_file(1, "0:1", "a1.mp4", resume=60_000, duration=100_000)
        self._make_file(1, "0:2", "a2.mp4")
        self._make_anime(2, "测试番B", watched=[])
        self._make_file(2, "0:1", "b1.mp4")

        data = self.service.library()
        items = {item["anime_id"]: item for item in data["items"]}
        self.assertEqual(len(items), 2)
        a = items[1]
        self.assertEqual(a["file_count"], 2)
        self.assertEqual(a["watched_count"], 1)
        self.assertEqual(a["size_bytes"], 200)
        self.assertEqual(a["continue_episode_key"], "0:1", "第 1 集看到一半：继续观看应回到这集的断点")
        b = items[2]
        self.assertEqual(b["continue_episode_key"], "0:1", "全没看过就从第一集开始")

    def test_disk_fields_present(self):
        self._make_anime(1, "测试番", watched=[])
        self._make_file(1, "0:1", "a.mp4")
        data = self.service.library()
        self.assertIn("free_gb", data["disk"])
        self.assertIn("total_gb", data["disk"])
        self.assertIn("media_root", data["disk"])

    def test_unplayable_anime_is_skipped(self):
        self._make_anime(3, "磁盘上没有的番", watched=[])
        self.service.store.replace_file(anime_id=3, episode_key="0:1", file_path=str(self.media / "ghost.mp4"), file_size=10)
        data = self.service.library()
        self.assertEqual([item["anime_id"] for item in data["items"]], [], "文件全不在的番不进媒体库")

    def test_file_count_only_counts_playable_files(self):
        """卡片「已收 N 集」和详情同口径：只数磁盘上真在的文件。"""
        self._make_anime(1, "测试番A", watched=[])
        self._make_file(1, "0:1", "a1.mp4")
        self._make_file(1, "0:2", "a2.mp4")
        (self.media / "a2.mp4").unlink()   # 记录还在，文件被手动删掉

        item = next(row for row in self.service.library()["items"] if row["anime_id"] == 1)
        self.assertEqual(item["file_count"], 1, "已收集数只算还能播的那一集")
        self.assertEqual(item["missing_count"], 1, "缺的那一集单独报出来，供详情提示")

    def test_bgm_style_watched_keys_map_through_episodes(self):
        import json
        episodes = [{"key": "bgm:900001", "type": 0, "sort": 1}]
        with self.db.connect() as db:
            db.execute(
                "UPDATE anime SET watched_episodes = ?, episodes = ? WHERE id = 1",
                (json.dumps(["bgm:900001"]), json.dumps(episodes)),
            )
        self._make_anime(1, "测试番A", watched=["0:1"])  # setUp 已插，这里只更新上面两列
        self._make_file(1, "0:1", "a1.mp4")
        data = self.service.library()
        a = next(item for item in data["items"] if item["anime_id"] == 1)
        self.assertEqual(a["watched_count"], 1, "旧 bgm:xxx 已看记录要经 episodes 映射统计进已看")

    def test_downloading_anime_shows_up_with_progress(self):
        """刚点下载、还没有成品文件的番也要进媒体库：否则从动漫库进来像什么都没发生。"""
        self._make_anime(3, "测试番C", watched=[])
        self.service.store.create_job(
            anime_id=3, source_kind="web", torrent_name="网站资源 · 第 01 集",
            episode_key="0:1", status="downloading",
        )
        item = next(row for row in self.service.library()["items"] if row["anime_id"] == 3)
        self.assertEqual(item["file_count"], 0)
        self.assertEqual(item["active_count"], 1)
        self.assertEqual(item["name"], "测试番C")
        self.assertEqual(item["continue_file_id"], 0, "没有成品时不该给「继续观看」")

    def test_failed_only_anime_remains_visible(self):
        self._make_anime(7, "失败番", watched=[])
        for index, kind in enumerate(("web", "magnet"), 1):
            self.service.store.create_job(anime_id=7, source_kind=kind, episode_key=f"0:{index}",
                                          torrent_name="失败任务", status="failed")
        item = next(row for row in self.service.library()["items"] if row["anime_id"] == 7)
        self.assertEqual((item["failed_count"], item["file_count"], item["active_count"]), (2, 0, 0))
        self.assertTrue(item["last_updated"])
        self.assertFalse(item["continue_file_id"])

    def test_progress_is_averaged_over_active_jobs(self):
        self._make_anime(4, "测试番D", watched=[])
        for key, value in (("0:1", 50), ("0:2", 10)):
            job = self.service.store.create_job(
                anime_id=4, source_kind="web", torrent_name=f"网站资源 · {key}",
                episode_key=key, status="downloading",
            )
            self.service.store.set_status(int(job["id"]), "downloading", progress=value)
        item = next(row for row in self.service.library()["items"] if row["anime_id"] == 4)
        self.assertEqual(item["active_count"], 2)
        self.assertEqual(item["active_progress"], 30.0)

    def test_finished_job_stops_counting_as_active(self):
        self._make_anime(5, "测试番E", watched=[])
        job = self.service.store.create_job(
            anime_id=5, source_kind="web", torrent_name="网站资源 · 第 01 集",
            episode_key="0:1", status="downloading",
        )
        self.service.store.set_status(int(job["id"]), "ready", progress=100)
        self.assertEqual(
            [row for row in self.service.library()["items"] if row["anime_id"] == 5], [],
            "已经入库又没有文件记录的番不该以「下载中」的身份留着",
        )



    def test_batch_delete_removes_files_and_reports_the_rest(self):
        """批量删除：能删的都删掉，删不掉的单独报出来，不整批放弃。"""
        self._make_anime(7, "测试番", watched=[])
        self._make_file(7, "0:1", "a1.mp4")
        self._make_file(7, "0:2", "a2.mp4")
        (self.media / "a2.mp4").unlink()   # 文件早就不在了，记录还在

        data = self.service.delete_episode_files(7, ["0:1", "0:2", "0:9"])
        self.assertEqual(data["deleted"], 2, "有记录的集都要清掉（文件不在也能清记录）")
        self.assertEqual([item["episode_key"] for item in data["failed"]], ["0:9"], "没有记录的集报失败")
        self.assertEqual(self.service.store.files_for_anime(7), [])
        self.assertFalse((self.media / "a1.mp4").exists(), "文件要真的从磁盘删掉")

    def test_deleting_the_last_file_settles_the_ready_job(self):
        """删掉文件后必须把任务一起收掉，别再留「已完成却没有文件」的幽灵任务。

        老代码只删文件行和磁盘文件，任务行原样保持 ready，于是每删一次就多一条
        空壳（库里曾累积 15 条）。
        """
        self._make_anime(8, "幽灵番", watched=[])
        job = self.service.store.create_job(
            anime_id=8, source_kind="web", torrent_name="网站资源 · 第 01 集",
            episode_key="0:1", status="downloading",
        )
        self.service.store.set_status(int(job["id"]), "ready", progress=100)
        self._make_file(8, "0:1", "g1.mp4", media_id=int(job["id"]))

        self.service.delete_episode_file(8, "0:1")
        self.assertIsNone(
            self.service.store.job(int(job["id"])),
            "文件删光后，那条 ready 任务不该留在库里",
        )

    def test_batch_delete_needs_a_selection(self):
        with self.assertRaises(Exception):
            self.service.delete_episode_files(7, [])


if __name__ == "__main__":
    unittest.main()
