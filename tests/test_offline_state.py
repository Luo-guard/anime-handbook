"""离线 state 的「这集还能不能播」判断（审计 N11）。

以前只有 local_files 一行记录，文件被外部删掉后界面照样显示「可以播放」，
点下去才在 /api/offline/stream 吃一个 404。现在 state 每次都核对 file_path，
检查只发生在读取层：盘插回来、文件放回原位就自动恢复，不改数据库。
"""
import tempfile
import unittest
from pathlib import Path

from handbook import database, offline_config
from handbook.offline import OfflineStore
from handbook.offline_service import OfflineService


class OfflineStateMissingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.media = self.root / "media"
        self.media.mkdir()
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        offline_config.save(self.root, {"media_root": str(self.media), "auto_follow": False})
        self.store = OfflineStore(self.db)
        self.service = OfflineService(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def make_queued_web_job(self, key: str = "0:2") -> dict:
        job, _fresh = self.service._web_job_for(
            11, key, "第 2 集", "测试字幕组", status="queued", ref={"episode": "ep-2"},
        )
        return job

    def test_orphaned_queued_job_fails_immediately_after_restart(self):
        """重启后批次线程没了：排队的集立刻判失败，别让人干等 15 分钟。"""
        job = self.make_queued_web_job()
        state = self.service.state(11)
        row = next(item for item in state["jobs"] if int(item["id"]) == int(job["id"]))
        self.assertEqual(row["status"], "failed")
        self.assertIn("程序重启过", str(row.get("error") or ""))

    def test_queued_job_in_a_live_batch_still_waits(self):
        """活批次里还没轮到的集：保持排队，不被误标成失败。"""
        job = self.make_queued_web_job()
        with self.service._web_batch_lock:
            self.service._web_batch_pending.add(int(job["id"]))
        state = self.service.state(11)
        row = next(item for item in state["jobs"] if int(item["id"]) == int(job["id"]))
        self.assertEqual(row["status"], "queued", "活批次里的排队不该被立刻判失败")

    def test_submitting_a_new_batch_lets_queued_jobs_be_taken_over(self):
        """重启后重新点下载：先把孤儿判失败，同集才能再次进队列。"""
        job = self.make_queued_web_job()
        state = self.service.state(11)
        row = next(item for item in state["jobs"] if int(item["id"]) == int(job["id"]))
        self.assertEqual(row["status"], "failed")
        # 失败后同集可以重新排队（_web_job_for 的 fresh 判定放行 failed）。
        again, fresh = self.service._web_job_for(
            11, "0:2", "第 2 集", "测试字幕组", status="queued", ref={"episode": "ep-2"},
        )
        self.assertTrue(fresh, "失败后同集要能重新排队")
        self.assertEqual(int(again["id"]), int(job["id"]))

    def test_ready_job_without_a_file_does_not_block_a_redownload(self):
        """删掉文件后留下的空壳任务（ready 但没文件）不能挡住重新下载。

        以前 _web_job_for 见到 ready 就复用并跳过，用户点下载只会得到
        「选中的集都已经在下载或已入库了」，可实际一个文件都没有。
        """
        job = self.make_queued_web_job("0:3")
        self.store.set_status(int(job["id"]), "ready", progress=100)
        again, fresh = self.service._web_job_for(
            11, "0:3", "第 3 集", "测试字幕组", status="queued", ref={"episode": "ep-3"},
        )
        self.assertEqual(int(again["id"]), int(job["id"]))
        self.assertTrue(fresh, "没有文件的 ready 任务必须允许重新下载")

    def test_ready_job_with_a_real_file_still_skips(self):
        """真有文件的 ready 任务照旧跳过，不要重复下载。"""
        job = self.make_queued_web_job("0:4")
        self.store.set_status(int(job["id"]), "ready", progress=100)
        self.make_file("0:4", name="第 04 集.mp4", media_id=int(job["id"]))
        again, fresh = self.service._web_job_for(
            11, "0:4", "第 4 集", "测试字幕组", status="queued", ref={"episode": "ep-4"},
        )
        self.assertEqual(int(again["id"]), int(job["id"]))
        self.assertFalse(fresh, "有文件的 ready 任务不该重新下载")

    def make_file(self, key: str, *, name: str, subtitle: str = "", media_id: int = 0) -> dict:
        path = self.media / name
        path.write_bytes(b"x" * 32)
        subtitle_path = ""
        if subtitle:
            sub = self.media / subtitle
            sub.write_text("[Script Info]\n", encoding="utf-8")
            subtitle_path = str(sub)
        return self.store.replace_file(
            anime_id=11,
            episode_key=key,
            file_path=str(path),
            file_size=32,
            duration_ms=1440000,
            media_id=media_id,
            subtitle_path=subtitle_path,
        )

    def test_existing_file_is_playable(self):
        self.make_file("0:1", name="第 01 集.mp4", subtitle="第 01 集.ass")
        state = self.service.state(11, refresh=False)
        self.assertEqual(state["ready_episodes"], ["0:1"])
        self.assertEqual(state["missing_keys"], [])
        self.assertEqual(state["missing_count"], 0)
        row = state["files"][0]
        self.assertTrue(row["exists"])
        self.assertTrue(row["has_subtitle"])

    def test_deleted_file_is_not_reported_as_playable(self):
        row = self.make_file("0:1", name="第 01 集.mp4")
        Path(row["file_path"]).unlink()
        state = self.service.state(11, refresh=False)
        self.assertEqual(state["ready_episodes"], [])
        self.assertEqual(state["missing_keys"], ["0:1"])
        self.assertEqual(state["missing_count"], 1)
        self.assertFalse(state["files"][0]["exists"])

    def test_subtitle_is_checked_separately(self):
        """视频还在、字幕被删：能播，但不再标「字幕」。"""
        row = self.make_file("0:2", name="第 02 集.mp4", subtitle="第 02 集.ass")
        Path(row["subtitle_path"]).unlink()
        state = self.service.state(11, refresh=False)
        self.assertTrue(state["files"][0]["exists"])
        self.assertFalse(state["files"][0]["has_subtitle"])
        self.assertEqual(state["ready_episodes"], ["0:2"])

    def test_record_is_kept_so_the_file_can_come_back(self):
        """外接盘临时没插：记录要留着，盘插回来自动恢复播放。"""
        row = self.make_file("0:3", name="第 03 集.mp4")
        original = Path(row["file_path"])
        parked = self.root / "拔掉的盘" / "第 03 集.mp4"
        parked.parent.mkdir()
        original.rename(parked)

        self.assertFalse(self.service.state(11, refresh=False)["files"][0]["exists"])
        # 记录没被删，续播进度也还在。
        kept = self.store.file_for(11, "0:3")
        self.assertIsNotNone(kept)
        self.assertEqual(kept["duration_ms"], 1440000)

        parked.rename(original)
        state = self.service.state(11, refresh=False)
        self.assertTrue(state["files"][0]["exists"])
        self.assertEqual(state["ready_episodes"], ["0:3"])

    def test_missing_list_keeps_episode_order(self):
        for key, name in (("0:10", "第 10 集.mp4"), ("0:2", "第 02 集.mp4")):
            row = self.make_file(key, name=name)
            Path(row["file_path"]).unlink()
        state = self.service.state(11, refresh=False)
        self.assertEqual(state["missing_keys"], ["0:2", "0:10"])



    def test_source_label_comes_from_the_job_that_produced_the_file(self):
        """文件行记着产出它的任务号：按任务号取来源，别再从标题里抠集号。

        「[Dynamis One] Yowaki Max - 06」这种命名没有 [06]，旧逻辑抠不出来，
        界面就显示「来源未知」、原视频名也不显示，看起来像另一套 UI。
        """
        job = self.store.create_job(
            anime_id=11,
            torrent_name="[Dynamis One] Yowaki Max - 06 (CR 1920x1080 AVC AAC MKV).mkv",
            source_title="[黒ネズミたち] 极致软弱千金小姐 / Yowaki Max",
            group_name="黒ネズミたち",
            status="ready",
        )
        self.make_file("0:6", name="ep6.mp4", media_id=int(job["id"]))
        data = self.service.state(11)
        row = next(item for item in data["files"] if item["episode_key"] == "0:6")
        self.assertEqual(row["group_name"], "黒ネズミたち", "来源要按任务号取，不靠标题格式")
        self.assertIn("Yowaki Max", row["source_title"])

    def test_bracket_number_titles_still_map_without_a_job_link(self):
        """老数据没有 media_id 时，原来的「从标题里找 [04]」兜底还得能用。"""
        self.store.create_job(
            anime_id=11,
            torrent_name="[云光字幕组] 学生会也有洞！ [04][简体双语][1080p].mp4",
            group_name="云光字幕组",
            status="ready",
        )
        self.make_file("0:4", name="ep4.mp4")
        row = next(item for item in self.service.state(11)["files"] if item["episode_key"] == "0:4")
        self.assertEqual(row["group_name"], "云光字幕组")



    def test_web_batch_titles_get_their_own_episode_number(self):
        """一批下 8~13 集时，标题不能全都写「第 8 集」。"""
        data = self.service.download_web_batch(
            anime_id=11,
            items=[
                {"episode_key": "0:8", "episode_id": "e8"},
                {"episode_key": "0:13", "episode_id": "e13"},
            ],
            resolve=lambda _id: ("", "", {}),
            title="测试番 · 第 8 集 · 稀饭动漫",
            group_name="稀饭动漫",
        )
        try:
            titles = [job["source_title"] for job in data["jobs"]]
            self.assertIn("第 08 集", titles[0])
            self.assertIn("第 13 集", titles[1])
            self.assertNotEqual(titles[0], titles[1], "每个任务的标题要写自己那一集")
        finally:
            self.service.stop_web_batches()

    def test_old_batch_titles_are_corrected_when_read(self):
        """老任务标题全写着「第 8 集」：读的时候按文件所在集纠正显示。"""
        job = self.store.create_job(
            anime_id=11, source_kind="web",
            source_title="测试番 · 第 8 集 · 稀饭动漫", group_name="稀饭动漫", status="ready",
        )
        self.make_file("0:13", name="ep13.mp4", media_id=int(job["id"]))
        row = next(item for item in self.service.state(11)["files"] if item["episode_key"] == "0:13")
        self.assertIn("第 13 集", row["source_title"])
        self.assertNotIn("第 8 集", row["source_title"])


if __name__ == "__main__":
    unittest.main()
