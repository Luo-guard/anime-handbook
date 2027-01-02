"""归档流程：从下载目录找到视频 → remux → 写 local_files。

用真实的临时视频文件跑 ffmpeg，qB 用假客户端替身。
"""
import shutil
import subprocess
import tempfile
import threading
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from handbook import database, offline_config, media
from handbook.common import now_iso
from handbook.offline import OfflineStore
from handbook.offline_service import OfflineError, OfflineService, MAX_ARCHIVE_RETRIES


class FakeClient:
    def __init__(self, content_path: str):
        self.content_path = content_path
        self.deleted: tuple | None = None

    def torrent(self, _hash):
        return {"content_path": self.content_path, "save_path": self.content_path, "state": "uploading"}

    def version(self):
        return "v5.1.0"

    def delete(self, hashes, delete_files=False):
        self.deleted = (hashes, delete_files)


class PathClient:
    """content_path / save_path / name 可以分别指定的替身，用来模拟 qB 半就绪。"""

    def __init__(self, *, content_path: str, save_path: str, name: str):
        self.content_path = content_path
        self.save_path = save_path
        self.name = name
        self.deleted: tuple | None = None

    def torrent(self, _hash):
        return {
            "content_path": self.content_path,
            "save_path": self.save_path,
            "name": self.name,
            "state": "uploading",
        }

    def version(self):
        return "v5.1.0"

    def delete(self, hashes, delete_files=False):
        self.deleted = (hashes, delete_files)


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "需要本机 ffmpeg")
class ArchiveTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media_tmp = tempfile.TemporaryDirectory()
        cls.source_dir = Path(cls.media_tmp.name) / "download" / "番剧合集"
        cls.source_dir.mkdir(parents=True)
        for index in (1, 2):
            subprocess.run(
                [
                    "ffmpeg", "-y", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                    "-t", "1",
                    "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
                    "-x265-params", "log-level=none",
                    "-c:a", "aac", "-shortest",
                    str(cls.source_dir / f"[LoliHouse] 测试番 - {index:02d} [1080p].mkv"),
                ],
                capture_output=True,
                timeout=180,
                check=True,
            )

    @classmethod
    def tearDownClass(cls):
        cls.media_tmp.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        self.store = OfflineStore(self.db)
        self.media_root = self.root / "media"
        offline_config.save(
            self.root,
            {"media_root": str(self.media_root), "seed_after_done": True},
        )

    def tearDown(self):
        self.tmp.cleanup()

    def make_job(self, content_path: str, name: str = "测试番", torrent_hash: str = "abc123") -> dict:
        return self.store.create_job(
            anime_id=99,
            torrent_hash=torrent_hash,
            torrent_name=name,
            source_title="[LoliHouse] 测试番 [1080p]",
            save_path=content_path,
        )

    def test_chapter_compilation_splits_into_episodes(self):
        """整季合集单文件：按章节无损拆成单集再入库。"""
        meta = self.root / "chapters.txt"
        meta.write_text(
            ";FFMETADATA1\n"
            + "".join(
                f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={index * 1000}\nEND={(index + 1) * 1000}\n"
                f"title=第{index + 1}话\n"
                for index in range(3)
            ),
            encoding="utf-8",
        )
        chapter_dir = self.root / "download-chapters"
        chapter_dir.mkdir(parents=True, exist_ok=True)
        video = chapter_dir / "[VCB] 测试合集 [Ma10p_1080p].mkv"
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
                "-t", "3",
                "-i", str(meta),
                "-map", "0:v", "-map", "1:a", "-map_metadata", "2",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest",
                str(video),
            ],
            capture_output=True,
            timeout=180,
            check=True,
        )
        self.assertEqual([item["start"] for item in media.chapters(video)], [0.0, 1.0, 2.0])

        job = self.make_job(str(video))
        service = OfflineService(self.db)
        fake = PathClient(content_path=str(video), save_path=str(video.parent), name="[VCB] 测试合集")
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])

        files = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in files], ["0:1", "0:2", "0:3"])
        for row in files:
            target = Path(row["file_path"])
            self.assertTrue(target.is_file(), target)
            self.assertEqual(target.suffix, ".mp4")
        self.assertEqual(self.store.job(job["id"])["status"], "ready")

    def test_archives_every_file_and_marks_ready(self):
        job = self.make_job(str(self.source_dir))
        service = OfflineService(self.db)
        fake = FakeClient(str(self.source_dir))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])

        files = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in files], ["0:1", "0:2"])
        for row in files:
            target = Path(row["file_path"])
            self.assertTrue(target.is_file(), target)
            self.assertEqual(target.suffix, ".mp4")
            self.assertGreater(row["file_size"], 0)
            self.assertGreater(row["duration_ms"], 0)
        self.assertEqual(self.store.job(job["id"])["status"], "ready")

        folder = Path(files[0]["file_path"]).parent
        self.assertEqual(folder.name, "测试番 [bgm-99]")
        self.assertTrue((folder / "第 01 集.mp4").is_file())
        self.assertTrue((folder / "第 02 集.mp4").is_file())
        # 做种开着时不该去删原始文件。
        self.assertIsNone(fake.deleted)

    def test_follow_sidecars_use_requested_language_and_exact_episode(self):
        video = self.root / "show - 01.mkv"
        shutil.copyfile(sorted(self.source_dir.glob("*.mkv"))[0], video)
        folder = self.root / "Subs"
        folder.mkdir()
        for name, text in (("show - 01.chs", "简体"), ("show - 01.cht", "繁體"), ("show - 010.cht", "错集")):
            (folder / (name + ".srt")).write_text(
                "1\n00:00:00,000 --> 00:00:00,900\n" + text + "\n", encoding="utf8")
        self.assertEqual(len(media.matching_subtitles(video)), 2)
        job = self.store.create_job(anime_id=99, episode_key="0:1", torrent_hash="feed",
                                    source_ref="follow:0:1:1:繁", save_path=str(self.root), torrent_name=video.name)
        service = OfflineService(self.db)
        with patch.object(service, "client", return_value=FakeClient(str(video))):
            service._archive(job["id"])
        row = self.store.file_for(99, "0:1")
        self.assertIn("繁體", Path(row["subtitle_path"]).read_text(encoding="utf8"))
        self.assertTrue(Path(row["subtitle_path"]).name == "S01E01.ass")
        self.assertTrue((folder / "show - 01.cht.srt").exists())

    def test_follow_probe_timeout_preserves_original_with_seeding_disabled(self):
        offline_config.save(self.root, {"media_root": str(self.media_root), "seed_after_done": False})
        video = sorted(self.source_dir.glob("*.mkv"))[0]
        job = self.store.create_job(anime_id=99, episode_key="0:1", torrent_hash="feed",
                                    source_ref="follow:0:0:1", save_path=str(video.parent), torrent_name=video.name)
        service = OfflineService(self.db)
        fake = FakeClient(str(video))
        run = subprocess.run

        def timeout_probe(command, **kwargs):
            if "-select_streams" in command and "s" in command:
                raise subprocess.TimeoutExpired(command, timeout=40)
            return run(command, **kwargs)

        with patch.object(service, "client", return_value=fake), patch.object(subprocess, "run", timeout_probe):
            with self.assertRaisesRegex(OfflineError, "字幕探测失败"):
                service._archive(job["id"])
        self.assertIsNone(fake.deleted)
        self.assertTrue(video.is_file())
        self.assertFalse(self.store.file_for(99, "0:1"))

    def test_follow_repair_pgs_preserves_file_and_progress(self):
        import struct
        def pg(t, kind, data):
            return struct.pack(">2sIIBH", b"PG", t, 0, kind, len(data)) + data
        sup = self.root / "sample.sup"
        sup.write_bytes(
            pg(9000, 22, bytes.fromhex("00a0005a100000800000010000000000100010"))
            + pg(9000, 23, bytes.fromhex("01000010001000020001"))
            + pg(9000, 20, bytes.fromhex("000001eb8080ff"))
            + pg(9000, 21, bytes.fromhex("000000c00000080002000101010000"))
            + pg(9000, 128, b"")
            + pg(81000, 22, bytes.fromhex("00a0005a10000100000000"))
            + pg(81000, 128, b""))
        original = sorted(self.source_dir.glob("*.mkv"))[0]
        video = self.root / "pgs-video.mkv"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(original), "-i", str(sup),
                        "-map", "0:v", "-map", "1:s", "-c", "copy", str(video)], check=True, timeout=30)
        job = self.store.create_job(anime_id=99, episode_key="0:1", torrent_hash="feed",
                                    source_ref="follow:0:0:1", save_path=str(self.root), torrent_name=video.name)
        service = OfflineService(self.db)
        service._archive_into_library(job, [video], offline_config.ensure_dirs(service.config()))
        row = self.store.file_for(99, "0:1")
        track = Path(row["subtitle_path"])
        self.assertEqual(track.suffix, ".sup")
        self.assertEqual(track.read_bytes()[:2], b"PG")
        track.unlink()
        with self.db.connect() as db:
            db.execute("UPDATE local_files SET subtitle_path='', resume_ms=321 WHERE id=?", (row["id"],))
        stamp = Path(row["file_path"]).stat().st_mtime_ns
        for _ in range(2):
            self.assertEqual(service.repair_subtitle(row["id"])["subtitle_path"], str(track))
        self.assertEqual(self.store.file(row["id"])["resume_ms"], 321)
        self.assertEqual(Path(row["file_path"]).stat().st_mtime_ns, stamp)
        self.assertTrue(track.is_file())

    def test_follow_upgrade_keeps_old_video_and_switches_index(self):
        old = self.make_job(str(self.source_dir))
        source = sorted(self.source_dir.glob("*.mkv"))[0]
        service = OfflineService(self.db)
        paths = offline_config.ensure_dirs(service.config())
        service._archive_into_library(old, [source], paths)
        original = self.store.file_for(99, "0:1")
        new = self.store.create_job(anime_id=99, episode_key="0:1", torrent_hash="another",
                                    source_ref=f"follow:{old['id']}:2:1")
        service._archive_into_library(new, [source], paths)
        current = self.store.file_for(99, "0:1")
        self.assertTrue(Path(original["file_path"]).is_file())
        self.assertTrue(Path(current["file_path"]).is_file())
        self.assertIn("S02E01", current["file_path"])
        self.assertEqual(current["media_id"], new["id"])

    def test_second_run_does_not_duplicate(self):
        job = self.make_job(str(self.source_dir))
        service = OfflineService(self.db)
        fake = FakeClient(str(self.source_dir))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])
            first = len(self.store.files_for_anime(99))
            service._archive(job["id"])
        self.assertEqual(len(self.store.files_for_anime(99)), first)

    def test_title_collisions_and_title_changes_keep_one_directory_per_bangumi_id(self):
        service = OfflineService(self.db)
        source = next(self.source_dir.glob("* - 01 *.mkv"))
        fake = FakeClient(str(source))
        with patch.object(OfflineService, "client", return_value=fake), patch(
            "handbook.offline_service.time.sleep"
        ):
            for anime_id, title, key in (
                (99, "同名:第二季", "0:1"),
                (100, "同名/第二季", "0:1"),
                (99, "改名后的第二季", "0:2"),
            ):
                job = self.store.create_job(
                    anime_id=anime_id, torrent_hash=f"test-{anime_id}-{key}",
                    torrent_name=title, episode_key=key,
                )
                service._archive(job["id"])
        first = Path(self.store.file_for(99, "0:1")["file_path"])
        other = Path(self.store.file_for(100, "0:1")["file_path"])
        later = Path(self.store.file_for(99, "0:2")["file_path"])
        self.assertEqual(first.parent.name, "同名 第二季 [bgm-99]")
        self.assertEqual(other.parent.name, "同名 第二季 [bgm-100]")
        self.assertEqual(later.parent, first.parent)
        self.assertTrue(all(path.is_file() for path in (first, other, later)))

    def test_conflict_keeps_original_media_and_subtitles(self):
        job = self.make_job(str(self.source_dir))
        target = self.media_root / "测试番 [bgm-99]"
        target.mkdir(parents=True)
        fake = FakeClient(str(self.source_dir))
        service = OfflineService(self.db)
        with patch.object(OfflineService, "client", return_value=fake), patch(
            "handbook.offline_service.time.sleep"
        ):
            for extension in ("mp4", "ass"):
                with self.subTest(extension=extension):
                    existing = target / f"第 01 集.{extension}"
                    existing.write_bytes(b"keep original bytes")
                    service._archive_job(job["id"])
                    self.assertEqual(existing.read_bytes(), b"keep original bytes")
                    self.assertIn("归档冲突", self.store.job(job["id"])["error"])
                    self.assertEqual(self.store.files_for_anime(99), [])
                    self.assertEqual(list(target.iterdir()), [existing])
                    existing.unlink()

    def test_archive_does_not_replace_a_playable_legacy_episode(self):
        legacy = self.media_root / "测试番" / "第 01 集.mp4"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy episode")
        self.store.replace_file(anime_id=99, episode_key="0:1", file_path=str(legacy))
        job = self.make_job(str(self.source_dir))
        service = OfflineService(self.db)
        with patch.object(OfflineService, "client", return_value=FakeClient(str(self.source_dir))), patch(
            "handbook.offline_service.time.sleep"
        ):
            service._archive_job(job["id"])
        # 已经有可播的文件就是「已入库」= 成功：不再抛失败、也不再自动重试 5 次。
        settled = self.store.job(job["id"])
        self.assertEqual(settled["status"], "ready")
        self.assertEqual(settled["error"], "")
        self.assertEqual(self.store.file_for(99, "0:1")["file_path"], str(legacy))
        self.assertEqual(legacy.read_bytes(), b"legacy episode")

    def test_duplicate_archive_job_is_dropped_instead_of_stealing_the_file(self):
        """同一天重复下同一集：第二条任务不能把文件行抢走，只能自己退场。"""
        source = next(self.source_dir.glob("* - 01 *.mkv"))
        first = self.make_job(str(source))
        service = OfflineService(self.db)
        with patch.object(OfflineService, "client", return_value=FakeClient(str(source))), patch(
            "handbook.offline_service.time.sleep"
        ):
            service._archive_job(first["id"])
        self.assertEqual(self.store.job(first["id"])["status"], "ready")
        kept = self.store.file_for(99, "0:1")

        # 不同 infohash：create_job 对同一 hash 是去重的，那样就构造不出「第两条任务」
        duplicate = self.make_job(str(source), torrent_hash="dup999")
        self.store.set_status(
            duplicate["id"], "failed",
            error="归档失败：这一集已入库，已保留原文件：x",
        )
        with patch.object(OfflineService, "client", return_value=FakeClient(str(source))), patch(
            "handbook.offline_service.time.sleep"
        ):
            service._archive_job(duplicate["id"])
        self.assertIsNone(self.store.job(duplicate["id"]), "重复任务应当被收掉")
        self.assertEqual(self.store.file_for(99, "0:1")["media_id"], first["id"],
                         "文件行必须留在原来那条任务上")
        self.assertEqual(self.store.file_for(99, "0:1")["file_path"], kept["file_path"])

    def test_archive_registration_failure_allows_retry(self):
        source = next(self.source_dir.glob("* - 01 *.mkv"))
        job = self.make_job(str(source))
        service = OfflineService(self.db)
        with patch.object(OfflineService, "client", return_value=FakeClient(str(source))), patch(
            "handbook.offline_service.time.sleep"
        ):
            with patch.object(service.store, "replace_file", side_effect=OSError("write failed")):
                service._archive_job(job["id"])
            self.assertEqual(self.store.job(job["id"])["status"], "failed")
            self.assertEqual(self.store.files_for_anime(99), [])
            self.assertEqual(list((self.media_root / "测试番 [bgm-99]").iterdir()), [])
            service._archive_job(job["id"])
        self.assertEqual(self.store.job(job["id"])["status"], "ready")
        self.assertTrue(Path(self.store.file_for(99, "0:1")["file_path"]).is_file())

    def test_cleans_source_when_seeding_disabled(self):
        offline_config.save(self.root, {"media_root": str(self.media_root), "seed_after_done": False})
        job = self.make_job(str(self.source_dir))
        service = OfflineService(self.db)
        fake = FakeClient(str(self.source_dir))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])
        self.assertEqual(fake.deleted, (["abc123"], True))

    def test_missing_video_fails_loudly(self):
        empty = self.root / "empty"
        empty.mkdir()
        job = self.make_job(str(empty))
        service = OfflineService(self.db)
        fake = FakeClient(str(empty))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            with self.assertRaises(OfflineError) as caught:
                service._archive(job["id"])
        self.assertIn("没有找到这个任务的视频文件", str(caught.exception))

    def test_unparsable_names_fail_with_actionable_message(self):
        folder = self.root / "weird"
        folder.mkdir()
        shutil.copy(
            next(self.source_dir.glob("*.mkv")),
            folder / "[VCB-Studio] Full Metal Panic BDRip 1080p.mkv",
        )
        job = self.make_job(str(folder))
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            with self.assertRaises(OfflineError) as caught:
                service._archive(job["id"])
        self.assertIn("认不出集数", str(caught.exception))

    def test_single_file_uses_declared_episode_key(self):
        folder = self.root / "single"
        folder.mkdir()
        shutil.copy(next(self.source_dir.glob("*.mkv")), folder / "无集数标记.mkv")
        job = self.store.create_job(
            anime_id=99, torrent_hash="solo", torrent_name="测试番", episode_key="0:7"
        )
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])
        rows = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in rows], ["0:7"])

    def test_content_path_fallback_never_grabs_another_anime(self):
        """审计 N7：content_path 没就绪时不能抓下载目录里 mtime 最新那个文件。

        同时下两部番时，最新的可能是另一部番的成品；旧逻辑会把它 remux 进
        当前番的目录、按当前番的集数命名 —— 内容跑到错误的位置。
        """
        download_root = self.root / "downloads"
        download_root.mkdir()
        other = download_root / "[Other] 别的番 - 01 [1080p].mkv"
        shutil.copy(next(self.source_dir.glob("*.mkv")), other)
        job = self.store.create_job(
            anime_id=99,
            torrent_hash="nofile",
            torrent_name="目标番",
            source_title="[LoliHouse] 目标番 [1080p]",
            save_path=str(download_root),
        )
        service = OfflineService(self.db)
        fake = PathClient(
            content_path=str(download_root / "还没落盘" / "目标番 01.mkv"),
            save_path=str(download_root),
            name="目标番",
        )
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            with patch("handbook.offline_service.time.sleep", new=lambda *_: None):
                with self.assertRaises(OfflineError) as caught:
                    service._archive(job["id"])
        self.assertIn("没有找到这个任务的视频文件", str(caught.exception))
        self.assertEqual(self.store.files_for_anime(99), [])
        self.assertFalse((self.media_root / "目标番" / "第 01 集.mp4").exists())

    def test_content_path_fallback_finds_folder_by_torrent_name(self):
        """content_path 还没就绪时，按种子名找到对应目录仍然能归档。"""
        download_root = self.root / "downloads2"
        folder = download_root / "目标番"
        folder.mkdir(parents=True)
        shutil.copy(
            next(self.source_dir.glob("*.mkv")),
            folder / "[LoliHouse] 目标番 - 01 [1080p].mkv",
        )
        job = self.store.create_job(
            anime_id=99,
            torrent_hash="pending",
            torrent_name="目标番",
            source_title="[LoliHouse] 目标番 [1080p]",
            save_path=str(download_root),
        )
        service = OfflineService(self.db)
        fake = PathClient(
            content_path=str(download_root / "未就绪.mp4"),
            save_path=str(download_root),
            name="目标番",
        )
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            with patch("handbook.offline_service.time.sleep", new=lambda *_: None):
                service._archive(job["id"])
        self.assertEqual(self.store.job(job["id"])["status"], "ready")
        self.assertEqual(
            [row["episode_key"] for row in self.store.files_for_anime(99)], ["0:1"]
        )

    def test_special_episode_is_stored_as_sp(self):
        """审计 N15②：特别篇存成 1:N，别占本篇第 N 集的位置。"""
        folder = self.root / "sp"
        folder.mkdir()
        shutil.copy(
            next(self.source_dir.glob("*.mkv")),
            folder / "[LoliHouse] 测试番 SP01 [1080p].mkv",
        )
        job = self.make_job(str(folder))
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])
        rows = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in rows], ["1:1"])
        self.assertTrue((Path(rows[0]["file_path"]).parent / "特别篇 01.mp4").is_file())

    def test_declared_episode_wins_over_bit_depth_noise(self):
        """审计 N15①：文件名只剩「10-bit」这种噪声时，用用户指定的集数。"""
        folder = self.root / "movie"
        folder.mkdir()
        shutil.copy(
            next(self.source_dir.glob("*.mkv")),
            folder / "[LoliHouse] 测试番 剧场版 10-bit.mkv",
        )
        job = self.store.create_job(
            anime_id=99,
            torrent_hash="movie",
            torrent_name="测试番",
            source_title="[LoliHouse] 测试番 剧场版 [1080p]",
            episode_key="0:5",
        )
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive(job["id"])
        rows = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in rows], ["0:5"])
        self.assertTrue((Path(rows[0]["file_path"]).parent / "第 05 集.mp4").is_file())

    def test_mixed_owners_in_season(self):
        first = self.make_job(str(self.source_dir), torrent_hash="first")
        season = self.make_job(str(self.source_dir))
        fake = FakeClient(str(self.source_dir))
        service = OfflineService(self.db)
        offline_config.save(self.root, {"media_root": str(self.media_root), "seed_after_done": False})
        with patch.object(OfflineService, "client", return_value=fake), patch("handbook.offline_service.time.sleep"):
            fake.content_path = str(next(self.source_dir.glob("* - 01 *.mkv")))
            service._archive_job(first["id"])
            fake.content_path = str(self.source_dir)
            fake.deleted = None
            service._archive_job(season["id"])
        owners = {row["episode_key"]: row["media_id"] for row in self.store.files_for_anime(99)}
        self.assertEqual(owners, {"0:1": first["id"], "0:2": season["id"]}, str(fake.deleted))
        self.assertEqual(self.store.job(season["id"])["status"], "ready")

    def test_missing_archive_row_rebuilt(self):
        job = self.make_job(str(self.source_dir))
        self.store.replace_file(anime_id=99, episode_key="0:1", file_path=str(self.root / "gone.mp4"),
                                file_size=10, duration_ms=1000, media_id=job["id"])
        with patch.object(OfflineService, "client", return_value=FakeClient(str(self.source_dir))), patch(
            "handbook.offline_service.time.sleep"
        ):
            OfflineService(self.db)._archive_job(job["id"])
        self.assertTrue(Path(self.store.file_for(99, "0:1")["file_path"]).is_file())

    def test_partial_ingestion_is_not_ready(self):
        """合集里混进一个认不出集数的文件：已入库的保留，任务不能标记完成。"""
        folder = self.root / "partial"
        folder.mkdir()
        shutil.copy(next(self.source_dir.glob("*.mkv")), folder / "[LoliHouse] 测试番 - 01 [1080p].mkv")
        shutil.copy(next(self.source_dir.glob("*.mkv")), folder / "乱起的名字.mkv")
        job = self.make_job(str(folder))
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "failed")
        self.assertIn("只入库 1/2", row["error"])
        service._sync(self.store.jobs_for_sync())
        self.assertEqual(self.store.job(job["id"])["status"], "failed")
        rows = self.store.files_for_anime(99)
        self.assertEqual([row["episode_key"] for row in rows], ["0:1"])
        # 重试时已入库的集不会重新封装：成品文件保持原样（改动时间不变）。
        first_mtime = Path(rows[0]["file_path"]).stat().st_mtime
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        self.assertEqual(self.store.job(job["id"])["status"], "failed")
        self.assertEqual(len(self.store.files_for_anime(99)), 1)
        self.assertEqual(
            Path(self.store.files_for_anime(99)[0]["file_path"]).stat().st_mtime,
            first_mtime,
        )
        # 乱名字的文件被用户改好后，手动重试能补完剩下的并标记完成。
        # retry_archive 起的是后台线程，patch 必须等到线程结束（状态落定）再退出。
        shutil.move(str(folder / "乱起的名字.mkv"), str(folder / "[LoliHouse] 测试番 - 02 [1080p].mkv"))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            OfflineService(self.db).retry_archive(job["id"])
            store_wait_ready(self.store, job["id"])
        self.assertEqual(
            sorted(row["episode_key"] for row in self.store.files_for_anime(99)),
            ["0:1", "0:2"],
        )

    def test_crash_mid_archive_is_not_judged_complete(self):
        """归档中途崩过一次的任务（processing + 已入库几集）不能被误判成完成。

        审计 N4：旧逻辑只要有一集入库就把整个任务标 ready，剩下 11 集永久丢失。
        """
        folder = self.root / "crash"
        folder.mkdir()
        for index in (1, 2):
            shutil.copy(
                next(self.source_dir.glob("*.mkv")),
                folder / f"[LoliHouse] 测试番 - {index:02d} [1080p].mkv",
            )
        job = self.make_job(str(folder))
        # 模拟崩溃残留：状态停在 processing，第 1 集已入库。
        self.store.set_status(job["id"], "processing", progress=50)
        target_dir = self.media_root / "测试番"
        target_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy(next(self.source_dir.glob("* - 01 *.mkv")), target_dir / "第 01 集.mp4")
        self.store.replace_file(
            anime_id=99,
            episode_key="0:1",
            file_path=str(target_dir / "第 01 集.mp4"),
            file_size=(target_dir / "第 01 集.mp4").stat().st_size,
            duration_ms=1000,
            media_id=job["id"],
        )
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "ready", row["error"])
        self.assertEqual(
            sorted(item["episode_key"] for item in self.store.files_for_anime(99)),
            ["0:1", "0:2"],
            "crashed job must ingest the missing episode instead of early-returning ready",
        )

    def test_broken_files_report_packaging_failure_not_names(self):
        """全是坏文件时要报「封装失败」，不能把人引去改文件名。"""
        folder = self.root / "broken"
        folder.mkdir()
        # 1 KB 以下的文件会被当成空壳过滤掉，这里写够 4 KB 的垃圾数据冒充视频。
        (folder / "[LoliHouse] 测试番 - 01 [1080p].mkv").write_bytes(b"\x00junk" * 800)
        job = self.make_job(str(folder))
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "failed")
        self.assertIn("封装失败", row["error"])
        self.assertIn("换一条种子", row["error"])

    def test_deleted_episode_rearchives_when_torrent_redownloaded(self):
        """审计 N3：删掉某一集后重新点同一条种子，缺的那集要重新归档。

        旧逻辑 create_job 按 hash 合并进 ready 任务且不改状态，_sync 只处理
        活动任务 → 磁盘在下载、手账里那一集永远「没有本地文件」。
        """
        folder = self.root / "redl"
        folder.mkdir()
        for index in (1, 2):
            shutil.copy(
                next(self.source_dir.glob("*.mkv")),
                folder / f"[LoliHouse] 测试番 - {index:02d} [1080p].mkv",
            )
        job = self.make_job(str(folder))
        service = OfflineService(self.db)
        fake = FakeClient(str(folder))
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        self.assertEqual(self.store.job(job["id"])["status"], "ready")

        # 删掉第 2 集：直接删硬盘上的文件，不进回收站。
        target = Path(self.store.file_for(99, "0:2")["file_path"])
        self.assertTrue(target.is_file())
        service.delete_episode_file(99, "0:2")
        self.assertFalse(target.exists(), "删除要真的把文件删掉")
        self.assertFalse((target.parent.parent / "_trash").exists(), "不再生成回收站目录")

        self.assertEqual(
            [row["episode_key"] for row in self.store.files_for_anime(99)], ["0:1"]
        )

        # 用户回找资源页重新点同一条种子：qB 里种子还在，download() 走复用路径
        # 直接 create_job 合并 —— 合并后任务必须排回队列，而不是留在 ready。
        requeued = self.store.create_job(
            anime_id=99,
            torrent_hash="abc123",
            torrent_name="测试番",
            source_title="[LoliHouse] 测试番 [1080p]",
            save_path=str(folder),
        )
        self.assertEqual(requeued["status"], "queued")
        self.assertEqual(requeued["id"], job["id"], "same torrent keeps one job")

        # 下载完成后归档：已入库的第 1 集跳过，缺的第 2 集补齐。
        with patch.object(OfflineService, "client", new=lambda _self, config=None: fake):
            service._archive_job(job["id"])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "ready", row["error"])
        self.assertEqual(
            sorted(item["episode_key"] for item in self.store.files_for_anime(99)),
            ["0:1", "0:2"],
        )


def store_wait_ready(store: OfflineStore, media_id: int, timeout: float = 120.0) -> None:
    import time as _time

    deadline = _time.time() + timeout
    while _time.time() < deadline:
        row = store.job(media_id)
        if row["status"] in ("ready", "failed"):
            break
        _time.sleep(0.2)
    return


def backdate(store: OfflineStore, media_id: int, seconds: float = 60.0) -> None:
    stale = (datetime.now() - timedelta(seconds=seconds)).isoformat(timespec="seconds")
    with store.db.connect() as db:
        db.execute("UPDATE local_media SET updated_at = ? WHERE id = ?", (stale, media_id))


class ArchiveCancelTest(unittest.TestCase):
    """归档途中删任务：不该再把成品写回媒体库（「删掉的集又冒出来」）。

    这组用例只碰数据库和文件，不跑 ffmpeg，所以单独起一套最轻的夹具。
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = database.HandbookDB(self.root / "handbook.db", asset_root=self.root)
        self.store = OfflineStore(self.db)
        self.media_root = self.root / "media"
        self.media_root.mkdir(parents=True, exist_ok=True)
        offline_config.save(self.root, {"media_root": str(self.media_root), "seed_after_done": True})
        self.service = OfflineService(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def test_removing_a_processing_job_takes_back_what_it_already_wrote(self):
        target = self.media_root / "测试番" / "第 01 集.mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"x" * 64)
        job = self.store.create_job(
            anime_id=99, source_kind="web", episode_key="0:1", status="processing",
            torrent_name="网站资源 · 第 01 集",
        )
        self.store.replace_file(
            anime_id=99, episode_key="0:1", file_path=str(target), file_size=64, media_id=int(job["id"]),
        )

        self.service.delete_job(int(job["id"]))

        self.assertIsNone(self.store.job(int(job["id"])), "任务记录要删掉")
        self.assertFalse(target.exists(), "已经写进媒体库的半集要一起收回")
        self.assertEqual(self.store.files_for_anime(99), [], "不该留下这一集的记录")

    def test_archive_does_not_publish_after_the_job_was_removed(self):
        job = self.store.create_job(
            anime_id=99, source_kind="web", episode_key="0:1", status="processing", torrent_name="x",
        )
        self.service._abort_archive(int(job["id"]))
        self.service.delete_job(int(job["id"]))
        # 直接跑归档（模拟线程晚了半拍进来）：应当安静退出，不写库也不报错。
        self.service._archive(int(job["id"]))
        self.assertEqual(self.store.files_for_anime(99), [])

    def test_deleting_one_file_stops_the_archive_that_produced_it(self):
        """删单集文件时，如果这一集正在归档，归档也要停，否则又会写回来。"""
        from handbook import offline_service as module

        target = self.media_root / "测试番" / "第 03 集.mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"z" * 16)
        job = self.store.create_job(
            anime_id=99, source_kind="web", episode_key="0:3", status="processing", torrent_name="网站资源 · 第 03 集",
        )
        self.store.replace_file(
            anime_id=99, episode_key="0:3", file_path=str(target), file_size=16, media_id=int(job["id"]),
        )
        with module._ARCHIVE_LOCK:
            module._ARCHIVING.add((self.service._web_owner(), int(job["id"])))
        try:
            self.service.delete_episode_file(99, "0:3")
        finally:
            with module._ARCHIVE_LOCK:
                module._ARCHIVING.discard((self.service._web_owner(), int(job["id"])))

        self.assertFalse(target.exists())
        self.assertTrue(self.service._archive_cancelled(int(job["id"])), "归档应当被叫停")
        job_after = self.store.job(int(job["id"])) or {}
        self.assertEqual(job_after.get("status"), "failed", "任务要留一条能看懂的原因")
        self.assertIn("已被删除", str(job_after.get("error")))
        self.service._clear_archive_abort(int(job["id"]))

    def test_removing_a_finished_job_keeps_the_file(self):
        """已入库的任务点移除 = 只删任务，文件留着（原有语义不能变）。"""
        target = self.media_root / "测试番" / "第 02 集.mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"y" * 32)
        job = self.store.create_job(
            anime_id=99, source_kind="web", episode_key="0:2", status="ready", torrent_name="网站资源 · 第 02 集",
        )
        self.store.replace_file(
            anime_id=99, episode_key="0:2", file_path=str(target), file_size=32, media_id=int(job["id"]),
        )

        self.service.delete_job(int(job["id"]))

        self.assertTrue(target.exists(), "已入库的文件不该被这个操作删掉")
        self.assertEqual(len(self.store.files_for_anime(99)), 1)


class ArchiveRetryTest(unittest.TestCase):
    """归档失败后的自动重试：限频、有上限、手动介入清零。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = database.HandbookDB(Path(self.tmp.name) / "handbook.db", asset_root=Path(self.tmp.name))
        self.store = OfflineStore(self.db)
        self.service = OfflineService(self.db)

    def tearDown(self):
        self.tmp.cleanup()

    def make_failed_job(self, attempts: int = 0) -> dict:
        job = self.store.create_job(anime_id=99, torrent_hash="abc", torrent_name="测试番")
        self.store.set_status(job["id"], "failed", error="归档失败：内容缺失", archive_retries=attempts)
        backdate(self.store, job["id"])
        return self.store.job(job["id"])

    def test_auto_retry_increments_and_schedules(self):
        job = self.make_failed_job()
        scheduled: list[int] = []
        with patch.object(self.service, "_schedule_archive", new=scheduled.append):
            self.service._sync([job])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "processing")
        self.assertEqual(row["archive_retries"], 1)
        self.assertEqual(scheduled, [job["id"]])

    def test_stale_failed_snapshot_cannot_restart_completed_archive(self):
        old = self.make_failed_job()
        self.store.set_status(old["id"], "ready", progress=100)
        with patch.object(self.service, "_schedule_archive") as schedule:
            self.service._sync([old])
        schedule.assert_not_called()

    def test_retry_stops_at_limit(self):
        job = self.make_failed_job(attempts=MAX_ARCHIVE_RETRIES)
        scheduled: list[int] = []
        with patch.object(self.service, "_schedule_archive", new=scheduled.append):
            self.service._sync([job])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "failed")
        self.assertEqual(row["archive_retries"], MAX_ARCHIVE_RETRIES)
        self.assertEqual(scheduled, [], "到顶后不再自动重试，等手动按钮")

    def test_retry_ignores_fresh_failures(self):
        """刚失败不到 30 秒的不重试，避免前端轮询高频触发。"""
        job = self.make_failed_job()
        self.store.set_status(job["id"], "failed", error="归档失败：内容缺失")
        scheduled: list[int] = []
        with patch.object(self.service, "_schedule_archive", new=scheduled.append):
            self.service._sync([self.store.job(job["id"])])
        self.assertEqual(scheduled, [])

    def test_manual_retry_resets_counter(self):
        job = self.make_failed_job(attempts=MAX_ARCHIVE_RETRIES)
        with patch.object(self.service, "_schedule_archive", new=lambda _id: None):
            self.service.retry_archive(job["id"])
        row = self.store.job(job["id"])
        self.assertEqual(row["status"], "processing")
        self.assertEqual(row["archive_retries"], 0)

    def test_sync_all_picks_up_retryable_failures(self):
        """后台心跳不依赖前端停在哪个页签：sync_all 自己找到待重试的任务。"""
        job = self.make_failed_job()
        scheduled: list[int] = []
        with patch.object(self.service, "_schedule_archive", new=scheduled.append):
            self.service.sync_all()
        self.assertEqual(scheduled, [job["id"]])
        self.assertEqual(self.store.job(job["id"])["archive_retries"], 1)

    def test_failure_message_shows_attempt_count(self):
        job = self.make_failed_job(attempts=2)
        self.service._mark_archive_failed(job["id"], OfflineError("文件不见了"))
        row = self.store.job(job["id"])
        self.assertTrue(row["error"].startswith("归档失败：文件不见了"))
        self.assertIn("自动重试 2/", row["error"])
        self.assertIn("还会自动再试", row["error"], "中途失败要说明后面会自己再试")

    def test_failure_message_says_retries_are_exhausted(self):
        """到了上限必须明说「已停止」，并告诉用户接下来该点哪里。"""
        job = self.make_failed_job(attempts=MAX_ARCHIVE_RETRIES)
        self.service._mark_archive_failed(job["id"], OfflineError("文件不见了"))
        row = self.store.job(job["id"])
        self.assertIn("自动重试已停止", row["error"])
        self.assertIn("重试归档", row["error"])

    def test_state_exposes_retry_limit(self):
        job = self.make_failed_job(attempts=1)
        payload = OfflineService(self.db).state(job["anime_id"], refresh=False)
        self.assertEqual(payload["archive_retry_limit"], MAX_ARCHIVE_RETRIES)


class BackgroundWorkerTest(unittest.TestCase):
    def test_worker_starts_once_and_returns_stop(self):
        tmp = tempfile.TemporaryDirectory()
        try:
            db = database.HandbookDB(Path(tmp.name) / "handbook.db", asset_root=Path(tmp.name))
            from handbook import offline_service

            stop = offline_service.start_background_worker(
                lambda: db, threading.Event(), interval=3600
            )
            again = offline_service.start_background_worker(
                lambda: db, threading.Event(), interval=3600
            )
            self.assertIs(stop, again, "重复启动返回同一个停止信号，不开第二条心跳")
            stop.set()
        finally:
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
