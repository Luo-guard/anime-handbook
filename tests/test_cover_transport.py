"""封面取图的传输回退。

历史问题：``SyncService.cover`` 直接 ``urlopen``，永远走直连。bgm 的图片域名
在不少网络里直连超时、只能过系统代理，于是老番封面一直空白，而同一台机器上
周表/角色资料却正常——它们走的是 ``ScheduleService`` 的代理回退。这里锁住
「取图也用同一条回退链」这件事，避免以后又被改回裸 urlopen。
"""
from __future__ import annotations

import unittest
from unittest import mock
import urllib.error
import urllib.request

from schedule import ScheduleService
from handbook.metadata import SyncService


class FetchImageProxyTests(unittest.TestCase):
    def setUp(self):
        self._prefer = ScheduleService._prefer_system_proxy
        ScheduleService._prefer_system_proxy = False

    def tearDown(self):
        ScheduleService._prefer_system_proxy = self._prefer

    def test_direct_success_does_not_touch_proxy(self):
        with mock.patch.object(ScheduleService, "_system_proxy", return_value="http://127.0.0.1:1"):
            with mock.patch.object(SyncService, "_read_image", return_value=(b"img", "image/jpeg")) as read:
                self.assertEqual(SyncService.fetch_image("https://x/a.jpg"), (b"img", "image/jpeg"))
        self.assertEqual(read.call_count, 1)
        # 直连时不传 proxy（走 ``urlopen`` 而不是建代理 opener）
        self.assertEqual(len(read.call_args[0]), 2)
        self.assertFalse(ScheduleService._prefer_system_proxy)

    def test_direct_failure_falls_back_to_proxy_and_remembers(self):
        calls: list[str] = []

        def fake_read(request, timeout, proxy=""):
            calls.append(proxy)
            if not proxy:
                raise urllib.error.URLError("direct timeout")
            return b"img", "image/jpeg"

        with mock.patch.object(ScheduleService, "_system_proxy", return_value="http://127.0.0.1:17891"):
            with mock.patch.object(SyncService, "_read_image", side_effect=fake_read):
                self.assertEqual(SyncService.fetch_image("https://x/a.jpg"), (b"img", "image/jpeg"))
        self.assertEqual(calls, ["", "http://127.0.0.1:17891"])
        self.assertTrue(ScheduleService._prefer_system_proxy, "成功后要记住，省掉下次必然失败的直连")

    def test_prefers_proxy_first_once_learned(self):
        calls: list[str] = []
        ScheduleService._prefer_system_proxy = True

        def fake_read(request, timeout, proxy=""):
            calls.append(proxy)
            return b"img", "image/jpeg"

        with mock.patch.object(ScheduleService, "_system_proxy", return_value="http://127.0.0.1:17891"):
            with mock.patch.object(SyncService, "_read_image", side_effect=fake_read):
                SyncService.fetch_image("https://x/a.jpg")
        self.assertEqual(calls, ["http://127.0.0.1:17891"], "学过之后不该再浪费一次直连")

    def test_proxy_preferred_but_fails_falls_back_to_direct(self):
        calls: list[str] = []
        ScheduleService._prefer_system_proxy = True

        def fake_read(request, timeout, proxy=""):
            calls.append(proxy)
            if proxy:
                raise urllib.error.URLError("proxy dead")
            return b"img", "image/png"

        with mock.patch.object(ScheduleService, "_system_proxy", return_value="http://127.0.0.1:17891"):
            with mock.patch.object(SyncService, "_read_image", side_effect=fake_read):
                self.assertEqual(SyncService.fetch_image("https://x/a.jpg"), (b"img", "image/png"))
        self.assertEqual(calls, ["http://127.0.0.1:17891", ""])

    def test_no_proxy_available_returns_none_instead_of_raising(self):
        with mock.patch.object(ScheduleService, "_system_proxy", return_value=""):
            with mock.patch.object(
                SyncService, "_read_image", side_effect=urllib.error.URLError("offline")
            ):
                self.assertIsNone(SyncService.fetch_image("https://x/a.jpg"))

    def test_oversized_payload_is_rejected(self):
        """超限当失败，不要把错误页或超大文件写进封面缓存。"""
        from handbook.metadata import MAX_IMAGE_BYTES

        class FakeResponse:
            headers = mock.Mock()
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def read(self, size=-1):
                return b"x" * (MAX_IMAGE_BYTES + 1)

        request = urllib.request.Request("https://x/a.jpg")
        with mock.patch.object(urllib.request, "urlopen", return_value=FakeResponse()):
            with self.assertRaises(ValueError):
                SyncService._read_image(request, 5)


class CoverCacheTests(unittest.TestCase):
    def test_cover_returns_none_when_image_missing(self):
        database = mock.Mock()
        database.asset_root = mock.Mock()
        database.cover_info.return_value = {"id": 1, "image_url": "https://x/a.jpg"}
        service = SyncService.__new__(SyncService)
        from pathlib import Path
        import tempfile
        root = Path(tempfile.mkdtemp())
        service.database = database
        service.cover_root = root
        with mock.patch.object(SyncService, "fetch_image", return_value=None):
            self.assertIsNone(service.cover(1), "取图失败要返回 None（路由据此 404），不能抛")

    def test_cover_writes_cache_only_after_success(self):
        database = mock.Mock()
        database.cover_info.return_value = {"id": 2, "image_url": "https://x/a.jpg"}
        service = SyncService.__new__(SyncService)
        from pathlib import Path
        import tempfile
        root = Path(tempfile.mkdtemp())
        service.database = database
        service.cover_root = root
        with mock.patch.object(SyncService, "fetch_image", return_value=(b"jpegdata", "image/jpeg")):
            data, mime = service.cover(2)
        self.assertEqual(data, b"jpegdata")
        self.assertEqual(mime, "image/jpeg")
        self.assertTrue((root / "2.img").is_file())
        self.assertTrue((root / "2.json").is_file())

    def test_character_cover_uses_same_transport(self):
        database = mock.Mock()
        database.list_anime_characters.return_value = [
            {"character_id": 7, "image_url": "https://x/c.jpg"}
        ]
        service = SyncService.__new__(SyncService)
        from pathlib import Path
        import tempfile
        root = Path(tempfile.mkdtemp())
        service.database = database
        service.character_cover_root = root
        with mock.patch.object(SyncService, "fetch_image", return_value=(b"png", "image/png")) as fetch:
            data, mime = service.character_cover(3, 7)
        fetch.assert_called_once_with("https://x/c.jpg")
        self.assertEqual(data, b"png")
        self.assertTrue((root / "3-7.img").is_file())


if __name__ == "__main__":
    unittest.main()
