"""离线 state 的「这集还能不能播」判断（审计 N11）。

以前只有 local_files 一行记录，文件被外部删掉后界面照样显示「可以播放」，
点下去才在 /api/offline/stream 吃一个 404。现在 state 每次都核对 file_path，
检查只发生在读取层：盘插回来、文件放回原位就自动恢复，不改数据库。
"""
import tempfile
import time
import unittest
from pathlib import Path

from handbook import database, offline_config
from handbook.offline import OfflineStore
from handbook.offline_service import OfflineService, stop_web_batches


class OfflineStateMissingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.media = self.root / "media"
        self.media.mkdir()
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        offline_config.save(self.root, {"media_root": str(self.media), "auto_follow": False})
        # 批次名单是模块级的（跨请求共享），用例之间必须清干净，否则上一条用例
        # 留下的任务号会误伤这一条。
        stop_web_batches(0.5)
        self.store = OfflineStore(self.db)
        self.service = OfflineService(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def make_queued_web_job(self, key: str = "0:2") -> dict:
        job, _fresh = self.service._web_job_for(
            11, key, "第 2 集", "测试字幕组", status="queued", ref={"episode": "ep-2"},
        )
        return job

    def test_orphaned_queued_job_gets_a_grace_period(self):
        """名单里没有的排队集不能一秒判死。

        2026-12-06 线上是这么炸的：媒体库轮询用的是新请求、新实例，看到的是空名单，
        一次同步就把 15 集排队任务全判失败。现在先给 90 秒宽限，真没人接手才失败。
        """
        job = self.make_queued_web_job()
        row = self.job_row(job)
        self.assertEqual(row["status"], "queued", "宽限期内不该被判失败")

        self.age_job(int(job["id"]), 120)
        row = self.job_row(job)
        self.assertEqual(row["status"], "failed")
        self.assertIn("排队太久", str(row.get("error") or ""))

    def test_queued_job_in_a_live_batch_still_waits(self):
        """活批次里还没轮到的集：保持排队，不被误标成失败。"""
        job = self.make_queued_web_job()
        with self.service._web_batch_lock:
            self.service._web_batch_pending.add(int(job["id"]))
        state = self.service.state(11)
        row = next(item for item in state["jobs"] if int(item["id"]) == int(job["id"]))
        self.assertEqual(row["status"], "queued", "活批次里的排队不该被立刻判失败")

    def test_submitting_a_new_batch_lets_queued_jobs_be_taken_over(self):
        """重启后重新点下载：遗留的排队集要能被这次点击直接接管。

        以前靠「先判失败、失败后允许重排」；现在多了宽限期，排队状态会保留，
        所以改成：不在活批次名单里 + 已经放了一会儿 → 让这次的点击接管重排。
        """
        job = self.make_queued_web_job()
        self.age_job(int(job["id"]), 10)
        again, fresh = self.service._web_job_for(
            11, "0:2", "第 2 集", "测试字幕组", status="queued", ref={"episode": "ep-2"},
        )
        self.assertTrue(fresh, "遗留的排队集应被这次点击接管")
        self.assertEqual(int(again["id"]), int(job["id"]))
        self.assertEqual(str(again["status"]), "queued")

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

    def test_resume_requeues_orphaned_web_jobs(self):
        """启动续排：排队中但没人接手的集会被重新排一批，而不是等 90 秒判失败。"""
        from unittest.mock import patch

        from handbook import web_download

        # 续排要用任务行里存的片源信息，所以这条必须带完整 ref（rule + episode）。
        job, _fresh = self.service._web_job_for(
            11, "0:5", "第 5 集", "测试字幕组", status="queued",
            ref={"rule": "r1", "catalogue": "c1", "source": "s1", "episode": "ep-5"},
        )
        self.age_job(int(job["id"]), 30)
        started: list[int] = []

        def fake_start(owner, media_id, url, kind, headers, folder):
            started.append(int(media_id))
            raise RuntimeError("测试里不真下")

        # 解析器要打桩：测试库里没有安装任何播放规则。
        fake_resolver = lambda ref: (lambda episode_id: ("http://127.0.0.1/video.mp4", "file", {}))
        with patch.object(web_download, "start", fake_start), \
             patch("handbook.offline_service.web_resolver", fake_resolver):
            result = self.service.resume_queued_web_jobs()
            deadline = __import__("time").time() + 5
            while __import__("time").time() < deadline and not started:
                __import__("time").sleep(0.05)

        self.assertEqual(result.get("resumed"), 1, "应把这条排队任务接回来")
        self.assertIn(int(job["id"]), started, "续排后应真的开始下载这一集")
        # 启动替身故意抛异常，应留下失败原因，避免任务无限显示下载中。
        deadline = time.monotonic() + 5
        current = self.store.job(int(job["id"]))
        while current["status"] != "failed" and time.monotonic() < deadline:
            time.sleep(0.05)
            current = self.store.job(int(job["id"]))
        self.assertEqual(current["status"], "failed")
        self.assertIn("下载任务处理失败", current["error"])

    def test_batch_state_is_shared_across_requests(self):
        """一批任务排着队，另一个请求来同步时不能把它当成孤儿。

        服务端每个请求都会新建 OfflineService；如果名单还是实例属性，
        这个用例会直接失败——线上 15 集同时失败就是这么来的。
        """
        other = OfflineService(self.db)
        self.assertIs(
            other._web_batch_pending, self.service._web_batch_pending,
            "批次名单必须跨实例共享（模块级）",
        )
        job = self.make_queued_web_job()
        with self.service._web_batch_lock:
            self.service._web_batch_pending.add(int(job["id"]))
        row = self.job_row(job, service=other)
        self.assertEqual(row["status"], "queued", "别的请求来同步时，活批次里的排队集不该被判失败")

    def job_row(self, job: dict, *, service=None) -> dict:
        state = (service or self.service).state(11)
        return next(item for item in state["jobs"] if int(item["id"]) == int(job["id"]))

    def age_job(self, media_id: int, seconds: int) -> None:
        """把任务的 updated_at 往前推，模拟「重启已经过去这么久」。"""
        from datetime import datetime, timedelta

        stamp = (datetime.now() - timedelta(seconds=seconds)).isoformat(timespec="seconds")
        with self.db.connect() as conn:
            conn.execute("UPDATE local_media SET updated_at=? WHERE id=?", (stamp, int(media_id)))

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
