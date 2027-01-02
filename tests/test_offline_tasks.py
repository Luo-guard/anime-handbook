"""媒体库按集统计、保守换源与等待重试。全程隔离，不调用真实下载器。"""
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from handbook import database, offline_config, offline_tasks, playback_rules
from handbook.http_support import RequestProblem
from handbook.offline_service import OfflineService, OfflineError


class DownloadTaskTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = database.HandbookDB(self.root / "test.db", asset_root=self.root)
        offline_config.save(self.root, {"media_root": str(self.root / "media")})
        self.service = OfflineService(self.db)
        self.store = self.service.store
        with self.db.connect() as db:
            db.execute("INSERT INTO anime(id,name,collection_type,episode_count,created_at,updated_at) "
                       "VALUES(1,'测试番 第二季',3,2,'2026-01-01','2026-01-01')")

    def job(self, key="0:1", status="failed", rule="test"):
        ref = {"rule": rule, "catalogue": "s", "source": "1", "episode": key}
        return self.store.create_job(anime_id=1, episode_key=key, status=status,
                                     source_kind="web", source_ref=json.dumps(ref))

    def test_history_recomputed_and_cleanup_is_scoped(self):
        a, b, c = self.job(), self.job(), self.job("")
        item = self.service.library()["items"][0]
        self.assertEqual((item["failed_count"], item["failed_tasks"]), (2, 1))
        paths = []
        for i in (1, 2):
            path = self.root / f"{i}.mp4"
            paths.append(path)
            path.write_bytes(b"keep")
            self.store.replace_file(anime_id=1, episode_key=f"0:{i}", file_path=str(path))
        self.assertEqual(self.service.library()["items"][0]["failed_count"], 0)
        with self.assertRaises(OfflineError):
            self.service.retry_web_batch(1, Mock())
        paths[1].unlink()
        self.assertEqual(self.service.library()["items"][0]["failed_count"], 1)
        self.store.set_status(b["id"], "queued")
        self.assertEqual(self.service.clear_history(1, [a["id"], b["id"], c["id"]])["removed"], 1)
        self.assertIsNone(self.store.job(a["id"]))
        self.assertEqual(self.store.job(b["id"])["status"], "queued")
        self.assertTrue(self.store.job(c["id"]))
        self.assertEqual(paths[0].read_bytes(), b"keep")
        self.assertFalse(self.store.follow_excluded(1))

    def test_cleanup_never_removes_attached_or_active_job(self):
        j = self.store.create_job(anime_id=1, status="failed")
        self.store.update_job(j["id"], error="qBittorrent 里找不到这个任务")
        self.store.replace_file(anime_id=1, episode_key="0:1", file_path=str(self.root / "gone"), media_id=j["id"])
        self.assertEqual(self.service.clear_history(1, [j["id"]])["removed"], 0)
        other = self.store.create_job(anime_id=1, status="failed")
        self.store.update_job(other["id"], error="qBittorrent 里找不到这个任务")
        self.assertEqual(self.service.clear_history(1, [other["id"]])["removed"], 1)

    def test_variant_and_collection(self):
        files = [Path(f"【10月】示例 12（完结）【{tag}】.mp4") for tag in ("TV放送版", "限制解除版")]
        choose = offline_tasks.episode_variant
        self.assertEqual(choose(files, {}), files[0])
        self.assertEqual(choose(files, {"version": "uncut"}), files[1])
        self.assertIsNone(choose(files, {"version": "ask"}))
        self.assertIsNone(choose([files[0], Path(str(files[1]).replace("12", "11"))], {}))
        self.assertIsNone(choose([files[0], files[0]], {}))
        self.assertIsNone(choose(files, {}, {11}))
        cut = Path(str(files[1]).replace("限制解除版", "导演剪辑版"))
        self.assertEqual(choose([files[0], cut], {"version": "custom", "version_tag": "导演剪辑版"}), cut)
        j = self.store.create_job(anime_id=1, episode_key="0:12", source_ref="follow:0:1:12:简")
        paths = offline_config.ensure_dirs(self.service.config())
        with patch.object(self.service, "_ingest_episode") as ingest:
            self.service._archive_into_library(j, files, paths)
            self.assertEqual(ingest.call_args.args[0], files[0])
        self.assertEqual(self.service._subtitle_language(self.store.job(j["id"])), "简")

    def test_no_repeat_on_deterministic_error(self):
        job = self.store.create_job(anime_id=1, status="processing")
        self.service._mark_archive_failed(job["id"], OfflineError("订阅命中多视频合集"))
        self.store.update_job(job["id"], error=self.store.job(job["id"])["error"])
        old = dict(self.store.job(job["id"]), updated_at="2020-01-01")
        with patch.object(self.service, "_schedule_archive") as schedule:
            self.service._sync([old])
            schedule.assert_not_called()
            self.service.retry_archive(job["id"])
            schedule.assert_called_once_with(job["id"])

    def test_rate_limit_persists_without_burning_other_episode_attempts(self):
        a, b = self.job(status="queued"), self.job("0:2", "queued")
        resolve = Mock(side_effect=RequestProblem("站点限制请求频率，请约 180 秒后再试", 429, "site_limited"))
        for job in (a, b):
            self.service._run_web_item({"media_id": job["id"], "episode_id": "ep"}, resolve,
                                       self.service._batch_epoch, False)
        resolve.assert_called_once()
        a, b = self.store.job(a["id"]), self.store.job(b["id"])
        self.assertEqual(offline_tasks.web_ref(a)["limit_count"], 1)
        self.assertEqual(offline_tasks.web_ref(b)["limit_count"], 0)
        self.assertGreater(offline_tasks.waiting_until(b), time.time()+170)
        restarted = OfflineService(self.db)
        restarted._sync([dict(a, updated_at="2020-01-01")])
        self.assertEqual(restarted.resume_queued_web_jobs()["resumed"], 0)
        self.assertEqual(self.store.job(a["id"])["status"], "queued")
        with patch("handbook.offline_service.time.time", return_value=time.time()+190), \
             patch("handbook.offline_service.web_resolver", return_value=lambda _: ("test", "file", {})), \
             patch("handbook.offline_service.web_download.start") as start, \
             patch.object(restarted, "_await_web_task", return_value=True):
            self.assertEqual(restarted.resume_queued_web_jobs()["resumed"], 2)
            for thread in restarted._batch_threads:
                thread.join(timeout=5)
            self.assertEqual(start.call_count, 2)

    def test_rate_limit_during_alternative_line_lookup(self):
        job = self.job(status="queued")
        item = {"media_id": job["id"], "episode_id": "1", "ref": offline_tasks.web_ref(job)}
        with patch.object(playback_rules, "installed_rule", return_value={}), \
             patch.object(playback_rules, "alternative_lines",
                          side_effect=RequestProblem("请约 90 秒后再试", 429, "site_limited")):
            self.service._run_web_item(item, Mock(side_effect=ValueError("断开")), self.service._batch_epoch, False)
        self.assertGreater(offline_tasks.waiting_until(self.store.job(job["id"])), time.time()+85)

    def test_complete_season_suppresses_stale_archive_retry(self):
        job = self.store.create_job(anime_id=1, status="failed")
        for i in (1, 2):
            video = self.root / f"{i}.mp4"
            video.write_bytes(b"keep")
            self.store.replace_file(anime_id=1, episode_key=f"0:{i}", file_path=str(video))
        with patch.object(self.service, "_schedule_archive") as schedule:
            self.service._sync([dict(job, updated_at="2020-01-01", error="归档失败：写入超时")])
            schedule.assert_not_called()

    def test_other_sites_require_unique_title_and_explicit_number(self):
        site = {"host":"demo.invalid", "installed":True, "id":"second", "name":"站二"}
        ep = {"id":5, "title":"第1集", "explicit_number":"1", "playable":True}
        hit = {"title":"测试番 第二季", "id":"s", "playable":True}
        result = {"items":[hit]}
        data = {"sources":[{"id":1,"episodes":[ep]}]}
        with patch.object(playback_rules, "rule_list", return_value={"items":[site]}), \
             patch.object(playback_rules, "installed_rule", return_value={}), \
             patch.object(playback_rules, "search", return_value=result), \
             patch.object(playback_rules, "catalogue", return_value=data):
            def choices():
                return list(offline_tasks.other_sites({"name":"测试番 第二季"}, "0:1", "test", lambda _: False))
            self.assertEqual(choices()[0][0]["episode"], "5")
            result["items"].append(hit)
            self.assertFalse(choices())
            result["items"].pop()
            ep["explicit_number"] = ""
            self.assertFalse(choices())
            ep["explicit_number"] = "1"
            hit["title"] = "测试番 第一季"
            self.assertFalse(choices())

    def test_cross_site_switch_is_opt_in(self):
        alt = {"rule":"alt","catalogue":"s","source":"1","episode":"1"}
        for enabled in (False, True):
            offline_config.patch(self.root, web_fallback=enabled)
            job = self.job(status="queued")
            with patch.object(offline_tasks, "other_sites", return_value=[(alt, "站二")]) as sites, \
                 patch("handbook.offline_service.web_resolver", return_value=lambda _: ("test","file",{})), \
                 patch("handbook.offline_service.web_download.start"), \
                 patch.object(self.service, "_await_web_task", return_value=True):
                self.service._run_web_item({"media_id": job["id"], "episode_id": "1"},
                                           Mock(side_effect=ValueError("断开")), self.service._batch_epoch, False)
            self.assertEqual(sites.called, enabled)
            stored = self.store.job(job["id"])
            self.assertEqual(offline_tasks.web_ref(stored)["rule"], "alt" if enabled else "test")
