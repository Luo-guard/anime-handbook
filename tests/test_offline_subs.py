"""自动追番：订阅存储与检查逻辑。

检查逻辑全部用假的蜜柑结果和假的下载动作，不联网、不碰 qB。
"""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from handbook import database, offline_config, mikan
from handbook.offline import OfflineStore
from handbook.offline_service import OfflineService


def item(torrent_id: str, group: str, published: str) -> dict:
    return {
        "id": torrent_id,
        "title": f"[{group}] 测试番 - {torrent_id}",
        "group": group,
        "published_at": published,
        "torrent_url": f"https://mikanime.tv/Download/{torrent_id}.torrent",
        "resolution": "1080p",
        "codec": "HEVC",
        "size_text": "1.0 GB",
    }


class SubscriptionStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        self.store = OfflineStore(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def test_same_triple_does_not_duplicate(self):
        first = self.store.add_subscription(anime_id=1, keyword="孤独摇滚", group_name="A")
        second = self.store.add_subscription(anime_id=1, keyword="孤独摇滚", group_name="A", enabled=False)
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(int(second["enabled"]), 0)
        self.assertEqual(len(self.store.subscriptions(1)), 1)

    def test_different_group_is_a_different_subscription(self):
        self.store.add_subscription(anime_id=1, keyword="孤独摇滚", group_name="A")
        self.store.add_subscription(anime_id=1, keyword="孤独摇滚", group_name="B")
        self.assertEqual(len(self.store.subscriptions(1)), 2)

    def test_blank_keyword_rejected(self):
        with self.assertRaises(ValueError):
            self.store.add_subscription(anime_id=1, keyword="   ")

    def test_enable_and_delete(self):
        sub = self.store.add_subscription(anime_id=1, keyword="番")
        updated = self.store.set_subscription_enabled(sub["id"], False)
        self.assertEqual(int(updated["enabled"]), 0)
        self.assertTrue(self.store.delete_subscription(sub["id"]))
        self.assertEqual(self.store.subscriptions(), [])

    def test_touch_records_baseline(self):
        sub = self.store.add_subscription(anime_id=1, keyword="番")
        self.store.touch_subscription(sub["id"], last_checked="2026-11-01T00:00:00", last_torrent="abc")
        row = self.store.subscriptions()[0]
        self.assertEqual(row["last_checked"], "2026-11-01T00:00:00")
        self.assertEqual(row["last_torrent"], "abc")

    def test_touch_without_torrent_keeps_watermark(self):
        """没下成（qB 没开）时不能把水位线抹掉。"""
        sub = self.store.add_subscription(anime_id=1, keyword="番")
        self.store.touch_subscription(sub["id"], last_checked="2026-11-01T00:00:00", last_torrent="abc")
        self.store.touch_subscription(sub["id"], last_checked="2026-11-02T00:00:00")
        row = self.store.subscriptions()[0]
        self.assertEqual(row["last_torrent"], "abc", "只更新检查时刻，不能清掉水位线")
        self.assertEqual(row["last_checked"], "2026-11-02T00:00:00")

    def test_subscribe_reports_auto_follow_switch(self):
        """审计 N13：自动追番关着时，前端要能说清「还不会自动下载」。"""
        offline_config.save(self.root, {"media_root": str(self.root / "media"), "auto_follow": False})
        service = OfflineService(self.db)
        payload = service.subscribe(anime_id=1, keyword="番", group_name="A")
        self.assertFalse(payload["auto_follow"])
        self.assertFalse(service.subscriptions(1)["auto_follow"])

        offline_config.save(self.root, {"media_root": str(self.root / "media"), "auto_follow": True})
        self.assertTrue(service.subscribe(anime_id=1, keyword="番", group_name="B")["auto_follow"])
        self.assertTrue(service.subscriptions(1)["auto_follow"])


class CheckLogicTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        self.store = OfflineStore(self.db)
        offline_config.save(self.root, {"media_root": str(self.root / "media"), "auto_follow": True})
        with self.db.connect() as db:
            db.execute("INSERT INTO anime(id,name_cn,collection_type,created_at,updated_at) VALUES(7,'测试番',1,'','')")
        self.enable_fill("latest")
        self.service = OfflineService(self.db)
        self.downloaded: list[dict] = []

        def fake_download(**kwargs):
            self.downloaded.append(kwargs)
            return {"ok": True}

        self.fake_download = fake_download
        self.patches = [
            patch.object(OfflineService, "download", new=lambda _self, **kw: fake_download(**kw)),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self):
        for patcher in self.patches:
            patcher.stop()
        self.tmp.cleanup()

    def run_check(self, items, *, force=True, enabled=True):
        sub = self.store.add_subscription(anime_id=7, keyword="孤独摇滚", group_name="A", enabled=enabled)
        with patch.object(mikan, "search", return_value={"base": "https://mikanime.tv", "items": items, "truncated": False}):
            result = self.service.check_subscriptions(force=force)
        return sub, result

    def enable_fill(self, mode, retries=3):
        config = offline_config.save_settings(self.root, {"follow_mode": mode, "follow_retries": retries})
        self.assertTrue(offline_config.ensure_dirs(config)["ok"])

    def test_schedule_check_only_runs_selected_subscription(self):
        one = self.store.add_subscription(anime_id=7, keyword="孤独摇滚", group_name="A")
        two = self.store.add_subscription(anime_id=7, keyword="孤独摇滚", group_name="B")
        self.assertEqual(len(self.service.subscription_summary()["items"]), 2)
        with patch.object(mikan, "search", return_value={"base": "https://mikanime.tv", "items": []}) as search:
            result = self.service.check_subscriptions(force=True, sub_id=two["id"])
            self.assertEqual([item["id"] for item in result["items"]], [two["id"]])
            self.assertNotEqual(one["id"], two["id"])
            search.assert_called_once()

    def test_explicit_raw_does_not_beat_subtitled_release(self):
        from handbook import follow_policy as fp
        raw = {"id": "a", "title": "简单的故事 04 [生肉][2160p]"}
        sub = {"id": "b", "title": "简单的故事 04 [1080p][zh-Hans]"}
        policy = fp.normalize({"language": "简"})
        self.assertFalse(fp.score(raw, policy)[1])
        self.assertTrue(fp.score(sub, policy)[1])
        self.assertEqual(fp.choose([raw, sub], fp.normalize({}), "", [])["id"], "b")
        self.assertTrue(fp.score({"title": "[Nix-Raws] 动画 [简繁内封]"}, policy)[1])

    def test_smart_choice_wait_and_fallback(self):
        sub, _ = self.run_check([item("01","A","")])
        self.service.set_policy(sub["id"], {"quality":"1080", "language":"简", "cross":True,
                                            "fallback":True, "wait":6, "adaptive":True, "notify":True})
        low = dict(item("02","A",""), resolution="720p", subtitles="繁体")
        good = dict(item("02","B",""), subtitles="简体", torrent_url="https://example.org/b.torrent")
        self.run_check([low])
        self.assertFalse(self.downloaded)
        view = self.service.subscriptions()["items"][0]
        self.assertEqual(view["interval"], 30)
        self.assertEqual(view["episodes"]["2"], "等版本")
        with patch("handbook.follow_policy.notify") as notice:
            self.run_check([low, good])
            notice.assert_called_once()
        self.assertEqual(self.downloaded[-1]["group_name"], "B")
        self.assertTrue(self.downloaded[-1]["follow"]["ref"].endswith(":简"))
        self.store.create_job(anime_id=7, episode_key="0:2", status="failed")
        self.service.set_policy(sub["id"], {"cross":True,"fallback":True,"language":"简"})
        self.run_check([low, good])
        self.assertEqual(self.downloaded[-1]["group_name"], "A")

    def test_stall_recovery_respects_user_pause(self):
        from unittest.mock import Mock
        from handbook import follow_policy
        sub, _ = self.run_check([item("01","A","")])
        self.service.set_policy(sub["id"], {"cross":True,"fallback":True})
        rows = [item("02","A",""), dict(item("02","B",""),torrent_url="https://example.org/b.torrent")]
        self.run_check(rows)
        self.store.create_job(anime_id=7, episode_key="0:2", status="downloading",
                              source_ref="follow:0:0:2", torrent_hash="aaa")
        client = Mock()
        with patch.object(OfflineService, "_task_client", return_value=client):
            client.torrent.return_value = {"state":"pausedDL","progress":.25}
            self.run_check(rows)
            client.pause.assert_not_called()
            client.torrent.return_value = {"state":"stalledDL","progress":.25}
            self.run_check(rows)
            saved = self.store.follow_state(sub["id"])
            saved["stalls"]["0:2"][2] -= 3700
            self.store.save_follow_state(sub["id"], saved)
            self.run_check(rows)
        client.pause.assert_called_once_with(["aaa"])
        self.assertEqual(self.downloaded[-1]["group_name"],"B")
        self.assertEqual(follow_policy.interval({"policy":{"adaptive":True}}),43200)

    def test_upgrade_only_when_score_improves(self):
        self.enable_fill("season")
        job = self.store.create_job(anime_id=7, episode_key="0:1", status="ready",
                                    source_title="测试番 - 01 [720p]", resolution="720p", group_name="A")
        path = self.root / "old.mp4"
        path.write_bytes(b"old")
        self.store.replace_file(anime_id=7, episode_key="0:1", file_path=str(path), file_size=3,
                                duration_ms=1000, media_id=job["id"])
        sub, _ = self.run_check([item("01", "A", "")])
        self.assertFalse(self.downloaded)
        self.service.set_policy(sub["id"], {"upgrade":True,"quality":"1080","server":True})
        self.run_check([dict(item("01","A",""), resolution="720p")])
        self.assertFalse(self.downloaded)
        self.run_check([item("01","A","")])
        self.assertEqual(self.downloaded[-1]["follow"]["ref"], f"follow:{job['id']}:1:1")

    def test_rss_survives_primary_error(self):
        sub, _ = self.run_check([item("01","A","")])
        self.service.set_policy(sub["id"], {"feeds":"https://example.org/rss"})
        feed = '<rss><channel><item><title>[A] 测试番 - 02</title><enclosure url="/a.torrent"/></item></channel></rss>'
        with patch.object(mikan, "search", side_effect=mikan.MikanError("offline")), patch(
                "handbook.follow_policy.fetch", side_effect=[feed.encode(), b"d4:info..."]):
            self.service.check_subscriptions(force=True)
        self.assertEqual(self.downloaded[-1]["torrent_url"], "https://example.org/a.torrent")

    def test_default_catches_gaps_in_batches(self):
        self.assertEqual(offline_config.normalize({})["follow_mode"], "new")
        self.enable_fill("new")
        self.run_check([item("06", "A", "")])
        releases = [item(n, "A", "") for n in ("06", "07", "08", "09")]
        self.run_check(releases)
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:7", "0:8"])
        self.store.create_job(anime_id=7, episode_key="0:7", status="failed")
        self.store.create_job(anime_id=7, episode_key="0:8", status="queued")
        self.downloaded.clear()
        self.run_check(releases)
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:7", "0:9"])

    def test_latest_retries_failed_even_when_last_torrent_matches(self):
        self.run_check([item("06","A","")])
        self.run_check([item("07","A","")])
        self.store.create_job(anime_id=7, episode_key="0:7", status="failed")
        self.downloaded.clear()
        self.run_check([item("07","A","")])
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:7"])

    def test_season_validation_and_numbering(self):
        import json
        episodes = [{"sort":n+176,"ep":n,"type":0} for n in range(1,53)]
        with self.db.connect() as db:
            db.execute("UPDATE anime SET name_cn='测试番 第五季',episodes=? WHERE id=7",(json.dumps(episodes),))
        self.enable_fill("season")
        titles = ["其他番 第五季 [01]", "测试番 第四季 [01]", "测试番 剧场版 [02]", "测试番 [03]",
                  "测试番 第五季 [25]", "测试番 [201]", "测试番 S05E26", "测试番 第五季 [01-12]"]
        self.run_check([dict(item(str(i),"A",""),title=t) for i,t in enumerate(titles)])
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:201","0:202"])

    def test_spaced_season_and_implicit_local_numbers(self):
        from handbook.subscription_match import SubscriptionMatch
        match = SubscriptionMatch({"name_cn": "测试番 第二季", "episodes": [
            {"type": 0, "sort": 13}, {"type": 0, "sort": 14}]})
        self.assertEqual(match.number({"title": "测试番 S02 - 01 [1080p]"}), 13)
        self.assertEqual(match.number({"title": "测试番 S02 - 01-02"}), 0)
        self.assertEqual(match.number({"title": "测试番 S02 [14]"}), 14)

    def test_setting_first_preserves_baseline(self):
        self.enable_fill("new")
        sub, _ = self.run_check([item("06", "A", "")])
        self.service.set_resource_first(sub["id"], 13)
        self.run_check([item("18", "A", ""), item("19", "A", "")])
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:7"])

    def test_manual_first_maps_to_season_and_can_clear(self):
        self.enable_fill("season")
        with self.db.connect() as db:
            db.execute("UPDATE anime SET name_cn='测试番 第二季',episode_count=12 WHERE id=7")
        sub, _ = self.run_check([item("13","A","")])
        self.assertFalse(self.downloaded)
        self.service.set_resource_first(sub["id"],13)
        self.run_check([item("13","A",""),item("12","A","")])
        self.assertEqual([d["episode_key"] for d in self.downloaded],["0:1"])
        self.service.set_resource_first(sub["id"],None)
        self.assertIsNone(self.service.subscriptions()["items"][0]["resource_first"])

    def test_new_episodes_keep_baseline_and_ignore_busy_special_and_removed(self):
        self.enable_fill("new")
        self.run_check([item("06", "A", "")])
        self.store.create_job(anime_id=7, episode_key="0:9")
        self.store.replace_file(anime_id=7, episode_key="0:8", file_path=str(self.root / "8.mp4"))
        self.service.delete_episode_file(7, "0:8")
        self.store.replace_file(anime_id=7, episode_key="0:10", file_path=str(self.root / "missing.mp4"))
        self.run_check([item(n, "A", "") for n in ["06", "07", "08", "09", "10", "SP 12"]])
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:7", "0:10"])
        self.store.replace_file(anime_id=7, episode_key="0:8", file_path=str(self.root / "8.mp4"))
        self.assertNotIn("0:8", self.store.follow_excluded(7))

    def test_season_retry_limit_and_missing_drive(self):
        self.enable_fill("season", 1)
        self.store.create_job(anime_id=7, episode_key="0:7", status="failed")
        episodes = [item("07", "A", "")]
        with patch.object(OfflineService, "download", side_effect=RuntimeError("offline")) as send:
            self.run_check(episodes)
            self.run_check(episodes)
            self.assertEqual(send.call_count, 1)
        self.assertIn("上限", self.store.follow_state(self.store.subscriptions()[0]["id"])["summary"])
        offline_config.save_settings(self.root, {"media_root": str(self.root / "absent")})
        _, result = self.run_check([item("08", "A", "")])
        self.assertIn("暂停", result["items"][0]["title"])
        self.assertFalse(self.downloaded)

    def test_season_skip_existing_limit_batch_and_no_retries(self):
        self.enable_fill("season", 0)
        self.store.create_job(anime_id=7, episode_key="0:2", status="failed")
        path = self.root / "1.mp4"
        path.write_bytes(b"video")
        self.store.replace_file(anime_id=7, episode_key="0:1", file_path=str(path))
        self.run_check([item(n, "A", "") for n in ["01", "02", "03", "04", "05", "06-09"]])
        self.assertEqual([d["episode_key"] for d in self.downloaded], ["0:3", "0:4"])

    def test_reused_broken_torrent_does_not_report_success(self):
        self.enable_fill("season")
        with patch.object(OfflineService, "download", return_value={"reused": True, "task_state": "missingFiles"}):
            _, result = self.run_check([item("07", "A", "")])
        self.assertEqual(result["downloaded"], 0)
        self.assertEqual(result["items"][0]["status"], "error")

    def test_disabled_when_auto_follow_off_and_not_forced(self):
        offline_config.save(self.root, {"media_root": str(self.root / "media"), "auto_follow": False})
        self.store.add_subscription(anime_id=7, keyword="番")
        with patch.object(mikan, "search") as search:
            result = self.service.check_subscriptions(force=False)
        self.assertTrue(result["skipped"])
        self.assertEqual(result["downloaded"], 0)
        search.assert_not_called()

    def test_first_check_only_records_baseline(self):
        sub, result = self.run_check([item("t1", "A", "2026-11-01T10:00:00")])
        self.assertEqual(result["downloaded"], 0)
        self.assertEqual(self.downloaded, [])
        self.assertEqual(result["items"][0]["status"], "baseline")
        row = self.store.subscriptions()[0]
        # last_checked 只负责「6 小时内别重复查」，记的是检查时刻；
        # 判新用水位线（last_torrent 那条），两者别混用。
        self.assertTrue(row["last_checked"], "检查时刻要记下来做节流")
        self.assertEqual(row["last_torrent"], "t1")

    def test_episode_number_beats_missing_publish_time(self):
        """真机回归：镜像不给 pubDate 时也要能判出新集。

        用户的订阅「黒ネズミたち」就栽在这里——published_at 全是空串，
        `published > last` 永远为假，昨天更的第 6 集永远不下。
        """
        self.run_check([item("e1", "A", "")])
        self.downloaded.clear()
        _, result = self.run_check([
            item("e1", "A", ""),
            item("e2", "A", ""),
            item("e6", "A", ""),
        ])
        self.assertEqual(result["downloaded"], 1, f"应判出新集，实际 {result}")
        self.assertEqual(self.downloaded[0]["title"].rsplit(" ", 1)[-1], "e6")

    def test_missed_episode_is_not_swallowed_by_later_checks(self):
        """检查时间晚于发布时间时，漏掉的集不能被永久跳过。

        旧逻辑用 last_checked 当水位线：只要在 06 发布之后查过一次（哪怕那次
        因为别的原因没下），06 就再也不算「新」了。
        """
        self.run_check([item("e1", "A", "2026-11-01T10:00:00")])
        # 模拟「昨天 22:31 更了 06，但直到今晚才查到」：last_checked 已经是今晚
        sub = self.store.subscriptions()[0]
        self.store.touch_subscription(sub["id"], last_checked="2026-11-10T23:00:00", last_torrent="e1")
        self.downloaded.clear()
        _, result = self.run_check([
            item("e1", "A", "2026-11-01T10:00:00"),
            item("e6", "A", "2026-11-08T22:31:00"),
        ])
        self.assertEqual(result["downloaded"], 1, f"漏掉的集要补下，实际 {result}")
        self.assertEqual(self.downloaded[0]["title"].rsplit(" ", 1)[-1], "e6")

    def test_specials_do_not_block_the_next_main_episode(self):
        old_special = dict(item("old-sp", "A", ""), title="[A] 测试番 [SP 12]")
        self.run_check([old_special])
        self.assertEqual(self.store.subscriptions()[0]["last_torrent"], "")
        self.store.replace_file(anime_id=7, episode_key="0:6", file_path=str(self.root / "episode06.mp4"))
        self.store.replace_file(anime_id=7, episode_key="1:12", file_path=str(self.root / "special12.mp4"))
        self.store.create_job(anime_id=7, episode_key="2:13", source_title="[A] 测试番 - 13")
        self.store.create_job(anime_id=7, source_title="[A] 测试番 [OVA 14]")
        current = dict(item("main-07", "A", ""), title="[A] 测试番 [07]")
        new_special = dict(item("new-sp", "A", "2026-11-15T22:00:00"), title="[A] 测试番 [SP 15]")

        _, result = self.run_check([old_special, current, new_special])
        self.assertEqual(result["downloaded"], 1)
        self.assertEqual(self.downloaded[0]["torrent_url"], current["torrent_url"])
        self.assertEqual(self.store.subscriptions()[0]["last_torrent"], current["id"])

    def test_newer_entry_is_downloaded_once(self):
        sub, _ = self.run_check([item("t1", "A", "2026-11-01T10:00:00")])
        self.downloaded.clear()
        _, result = self.run_check(
            [
                item("t1", "A", "2026-11-01T10:00:00"),
                item("t2", "A", "2026-11-03T10:00:00"),
            ]
        )
        self.assertEqual(result["downloaded"], 1)
        self.assertEqual(len(self.downloaded), 1)
        self.assertEqual(self.downloaded[0]["torrent_url"], "https://mikanime.tv/Download/t2.torrent")
        self.assertEqual(self.store.subscriptions()[0]["last_torrent"], "t2")

    def test_same_torrent_is_not_downloaded_twice(self):
        self.run_check([item("t2", "A", "2026-11-03T10:00:00")])
        self.downloaded.clear()
        _, result = self.run_check([item("t2", "A", "2026-11-03T10:00:00")])
        self.assertEqual(result["downloaded"], 0)
        self.assertEqual(self.downloaded, [])

    def test_other_group_is_ignored(self):
        self.run_check([item("t1", "A", "2026-11-01T10:00:00")])
        self.downloaded.clear()
        _, result = self.run_check([item("t9", "B", "2026-11-05T10:00:00")])
        self.assertEqual(result["downloaded"], 0)
        self.assertEqual(self.downloaded, [])

    def test_only_the_newest_is_taken_when_many_are_pending(self):
        self.run_check([item("t1", "A", "2026-11-01T10:00:00")])
        self.downloaded.clear()
        _, result = self.run_check(
            [
                item("t2", "A", "2026-11-02T10:00:00"),
                item("t3", "A", "2026-11-03T10:00:00"),
                item("t4", "A", "2026-11-04T10:00:00"),
            ]
        )
        self.assertEqual(result["downloaded"], 1)
        self.assertEqual(len(self.downloaded), 1)
        self.assertEqual(self.downloaded[0]["torrent_url"], "https://mikanime.tv/Download/t4.torrent")

    def test_download_failure_is_reported_not_raised(self):
        """qB 没开时不能把整轮检查打成 500。

        以前这里只捕 OfflineError，QBError 一路冒到 HTTP 层，用户在订阅页点
        「立即检查」只会看到「后台暂时无法处理请求」。
        """
        from handbook.qbittorrent import QBError

        self.run_check([item("e1", "A", "2026-11-01T10:00:00")])
        self.downloaded.clear()
        boom = patch.object(
            OfflineService,
            "download",
            new=lambda _self, **kw: (_ for _ in ()).throw(QBError("qBittorrent 连不上")),
        )
        with boom, patch.object(
            mikan,
            "search",
            return_value={
                "base": "https://mikanime.tv",
                "items": [item("e1", "A", "2026-11-01T10:00:00"), item("e6", "A", "2026-11-08T22:31:00")],
                "truncated": False,
            },
        ):
            result = self.service.check_subscriptions(force=True)
        self.assertEqual(result["items"][0]["status"], "error")
        self.assertIn("连不上", result["items"][0]["title"])

    def test_search_failure_is_reported_not_raised(self):
        with patch.object(mikan, "search", side_effect=mikan.MikanError("连不上")):
            self.store.add_subscription(anime_id=7, keyword="番")
            result = self.service.check_subscriptions(force=True)
        self.assertEqual(result["items"][0]["status"], "error")
        self.assertIn("连不上", result["items"][0]["title"])

    def test_disabled_subscription_is_skipped(self):
        _, result = self.run_check([item("t1", "A", "2026-11-01T10:00:00")], enabled=False)
        self.assertEqual(result["checked"], 0)
        self.assertEqual(self.downloaded, [])


if __name__ == "__main__":
    unittest.main()
