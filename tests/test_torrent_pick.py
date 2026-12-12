import tempfile
import unittest
from pathlib import Path
from unittest import mock

from handbook import offline_service
from handbook.offline_service import OfflineService


class _FakeClient:
    def __init__(self, files=None, exists=True):
        self.files_list = files if files is not None else []
        self.exists = exists
        self.added = []
        self.priorities = []
        self.resumed = []
        self.deleted = []
        self.tags = ""
        self.state = "stoppedDL"

    def ensure_running(self):
        return None

    def torrent(self, torrent_hash):
        if not self.exists:
            return None
        return {"hash": torrent_hash, "name": "番剧合集", "size": 4096,
                "state": self.state, "tags": self.tags}

    def files(self, torrent_hash):
        return self.files_list

    def add_torrent(self, payload, filename, **kwargs):
        self.added.append(kwargs)
        self.exists = True
        self.tags = ", ".join(kwargs["tags"])

    def set_file_priorities(self, torrent_hash, indexes, priority):
        if indexes:
            self.priorities.append((sorted(indexes), priority))

    def resume(self, hashes):
        self.resumed.extend(hashes)
        self.state = "downloading"

    def remove_tag(self, torrent_hash, tag):
        self.tags = ", ".join(part for part in self.tags.split(", ") if part != tag)

    def delete(self, hashes, *, delete_files):
        self.deleted.append((hashes, delete_files))
        self.exists = False


def _files():
    return [
        {"index": 0, "name": "合集/01.mp4", "size": 1000, "progress": 0},
        {"index": 1, "name": "合集/02.mp4", "size": 2000, "progress": 0},
        {"index": 2, "name": "合集/广告.mp4", "size": 500, "progress": 0},
    ]


class TorrentPickTest(unittest.TestCase):
    def setUp(self):
        self.service = OfflineService.__new__(OfflineService)
        self.service.config = lambda: {}
        self.tmp = tempfile.TemporaryDirectory()
        self.root = str(Path(self.tmp.name))
        self.patchers = [
            mock.patch.object(offline_service.offline_config, "ensure_dirs",
                              lambda config: {"ok": True, "download_root": self.root}),
            mock.patch.object(offline_service.mikan, "fetch_torrent", lambda url: b"payload"),
            mock.patch.object(offline_service, "torrent_infohash", lambda payload: "hash123"),
            mock.patch.object(offline_service, "torrent_name", lambda payload: "番剧合集"),
        ]
        for patcher in self.patchers:
            patcher.start()

    def tearDown(self):
        for patcher in self.patchers:
            patcher.stop()
        self.tmp.cleanup()

    def test_preview_adds_paused_and_returns_files(self):
        client = _FakeClient(files=_files(), exists=False)
        self.service.client = lambda config: client
        data = self.service.preview_torrent(torrent_url="https://example.com/a.torrent")
        self.assertEqual(data["hash"], "hash123")
        self.assertIn(data["preview_tag"], client.tags)
        self.assertEqual(len(data["files"]), 3)
        self.assertEqual(data["files"][1]["size"], 2000)
        # 关键：先暂停加入，不能一边加一边全速下
        self.assertTrue(client.added and client.added[0].get("paused") is True)

    def test_commit_skips_unselected_sets_priority_and_resumes(self):
        client = _FakeClient(files=_files(), exists=False)
        self.service.client = lambda config: client
        staged = self.service.preview_torrent(torrent_url="https://example.com/a.torrent")

        def fake_register_job(**kwargs):
            return {"ok": True, "job": {"id": 1}, "registered": kwargs}

        self.service._register_job = fake_register_job
        result = self.service.commit_torrent(
            anime_id=88, torrent_hash="hash123", preview_tag=staged["preview_tag"], files=[0, 1], title="测试番",
        )
        self.assertTrue(result["ok"])
        # 先跳过后选中，再 resume
        self.assertEqual(client.priorities, [([2], 0), ([0, 1], 1)])
        self.assertEqual(client.resumed, ["hash123"])
        self.assertNotIn(staged["preview_tag"], client.tags)
        client.state = "stoppedDL"
        self.service.discard_preview(torrent_hash="hash123", preview_tag=staged["preview_tag"])
        self.assertFalse(client.deleted)

    def test_commit_rejects_empty_selection(self):
        client = _FakeClient(files=_files(), exists=False)
        self.service.client = lambda config: client
        staged = self.service.preview_torrent(torrent_url="https://example.com/a.torrent")
        with self.assertRaisesRegex(offline_service.OfflineError, "没有选中"):
            self.service.commit_torrent(anime_id=1, torrent_hash="hash123", preview_tag=staged["preview_tag"], files=[])

    def test_discard_removes_paused_torrent(self):
        client = _FakeClient(files=_files(), exists=False)
        self.service.client = lambda config: client
        staged = self.service.preview_torrent(torrent_url="https://example.com/a.torrent")
        result = self.service.discard_preview(torrent_hash="hash123", preview_tag=staged["preview_tag"])
        self.assertTrue(result["ok"])
        self.assertEqual(client.deleted, [(["hash123"], False)])

    def test_existing_task_is_unchanged(self):
        client = _FakeClient(files=_files())
        self.service.client = lambda config: client
        with self.assertRaisesRegex(offline_service.OfflineError, "已有这个种子"):
            self.service.preview_torrent(torrent_url="https://example.com/a.torrent")
        self.assertFalse(client.added)
        self.assertFalse(client.priorities)
        self.assertFalse(client.resumed)

    def test_preview_raises_when_metadata_missing(self):
        client = _FakeClient(files=[], exists=False)
        self.service.client = lambda config: client
        with mock.patch.object(offline_service.time, "sleep", lambda seconds: None):
            with self.assertRaises(offline_service.OfflineError):
                self.service.preview_torrent(torrent_url="https://example.com/a.torrent")
        self.assertEqual(client.deleted, [(["hash123"], False)])


if __name__ == "__main__":
    unittest.main()
