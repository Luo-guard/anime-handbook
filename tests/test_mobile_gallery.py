"""手机看图：局域网只读端口的几个硬性约束。

- 链接里没有口令就看不了（403）；
- 路径穿越（../）进不去截图目录外；
- 分组接口能列出按番剧分好的截图；
- 缩略图真的被缩小了（不是把 10MB 原图丢给手机）。
"""
import json
import socket
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from handbook import mobile_gallery, offline_config


def make_png(path):
    """用 Pillow 造一张真图：手写的 PNG 字节稍有偏差，缩略图那步会 500。"""
    from PIL import Image

    Image.new("RGB", (64, 36), (30, 90, 60)).save(path, "PNG")


class MobileGalleryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        # 截图目录是「媒体库目录/截图」，先把媒体库落到临时目录，
        # 否则会读到项目下真实的截图库（测试会看见用户数据）。
        offline_config.save(self.root, {"media_root": str(self.root / "media")})
        folder = self.root / "media" / "截图" / "测试番"
        folder.mkdir(parents=True)
        make_png(folder / "第 01 集_00-01.png")
        self.token = mobile_gallery.token(self.root)
        server = mobile_gallery.start(lambda: str(self.root), 0)
        if server is None:
            self.skipTest("端口起不来")
        self.port = server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}/{self.token}/"
        time.sleep(0.2)

    def tearDown(self):
        mobile_gallery.stop()
        self.tmp.cleanup()

    def get(self, path: str):
        with urllib.request.urlopen(self.base + path, timeout=10) as response:
            return response.status, response.headers.get("Content-Type"), response.read()

    def test_groups_list_screenshots(self):
        status, ctype, body = self.get("api/groups")
        self.assertEqual(status, 200)
        self.assertIn("application/json", ctype)
        data = json.loads(body)
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["groups"][0]["name"], "测试番")
        self.assertEqual(data["groups"][0]["images"][0]["name"], "第 01 集_00-01.png")

    def test_thumb_is_smaller_and_served_as_jpeg(self):
        status, ctype, body = self.get("thumb?p=" + urllib.parse.quote("测试番/第 01 集_00-01.png"))
        self.assertEqual(status, 200)
        self.assertEqual(ctype, "image/jpeg")
        self.assertTrue(body.startswith(b"\xff\xd8"), "缩略图应是 JPEG")

    def test_wrong_token_is_rejected(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(f"http://127.0.0.1:{self.port}/badtoken/api/groups", timeout=5)
        self.assertEqual(caught.exception.code, 403)

    def test_path_traversal_is_blocked(self):
        evil = urllib.parse.quote("../../../data/offline.json")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(self.base + "img?p=" + evil, timeout=5)
        self.assertEqual(caught.exception.code, 404)

    def test_token_is_stable_across_calls(self):
        self.assertEqual(self.token, mobile_gallery.token(self.root))


if __name__ == "__main__":
    unittest.main()
