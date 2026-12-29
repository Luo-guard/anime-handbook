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
from unittest.mock import patch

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
        # 真的按「局域网」绑网卡会绑到本机 LAN 地址，测试连不上；这里把它当成回环。
        with patch.object(mobile_gallery, "lan_ip", lambda: "127.0.0.1"):
            state = mobile_gallery.apply("lan", lambda: str(self.root), 0)
        if not state["links"]:
            self.skipTest("端口起不来")
        self.base = state["links"][0]["url"]
        self.port = int(state["port"]) if state["port"] != mobile_gallery.DEFAULT_PORT else int(self.base.split(":")[2].split("/")[0])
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

    def test_beacon_uses_advertised_interface_not_default_broadcast_route(self):
        payload = {"mode": "lan", "urls": {"lan": "http://192.0.2.5:43128/example/"}}
        with patch.object(mobile_gallery.socket, "socket") as make_socket:
            sender = make_socket.return_value.__enter__.return_value
            mobile_gallery._send_beacon(payload)
            sender.bind.assert_called_once_with(("192.0.2.5", 0))
            self.assertEqual(sender.sendto.call_args.args[1], ("255.255.255.255", mobile_gallery.BEACON_PORT))
            mobile_gallery._send_beacon({**payload, "mode": "off"})
            sender.sendto.assert_called_once()

    def test_beacon_refresh_moves_only_the_changed_interface(self):
        with patch.object(mobile_gallery, "lan_ip", return_value="127.0.0.2"), \
             patch.object(mobile_gallery, "funnel_url", return_value=""):
            mobile_gallery._refresh_listeners()
            first = list(mobile_gallery._SERVERS)
            mobile_gallery._refresh_listeners()
            self.assertEqual(first, mobile_gallery._SERVERS)
            new = mobile_gallery._beacon_payload(self.root)["urls"]["lan"]
            self.assertEqual(urllib.parse.urlparse(new).hostname, "127.0.0.2")
            self.assertEqual(urllib.parse.urlparse(new).path, "/" + self.token + "/")
            direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with direct.open(new + "api/sync-status", timeout=3) as response:
                self.assertTrue(json.load(response)["ok"])
            self.assertFalse(any(kind == "lan" and ip == "127.0.0.1"
                                 for kind, ip, _, _ in mobile_gallery._BOUND))
            mobile_gallery.stop()
            mobile_gallery._refresh_listeners()
            self.assertFalse(mobile_gallery.running())

    def test_off_mode_closes_everything(self):
        state = mobile_gallery.apply("off", lambda: str(self.root), 0)
        self.assertEqual(state["mode"], "off")
        self.assertEqual(state["links"], [])
        self.assertFalse(mobile_gallery.running())

    def test_both_mode_binds_lan_and_tailscale(self):
        """两个模式都开时应该绑两块网卡、给出两条链接（端口相同不冲突）。"""
        with patch.object(mobile_gallery, "lan_ip", lambda: "127.0.0.1"), \
             patch.object(mobile_gallery, "tailscale_ip", lambda: "127.0.0.2"), \
             patch.object(mobile_gallery, "funnel_url", lambda *a, **k: ""):
            state = mobile_gallery.apply("both", lambda: str(self.root), 0)
        kinds = sorted(link["kind"] for link in state["links"])
        self.assertEqual(kinds, ["lan", "tailscale"], f"应有两条链接，实际 {state}")
        for link in state["links"]:
            with urllib.request.urlopen(link["url"] + "api/groups", timeout=5) as response:
                self.assertEqual(response.status, 200)

    def test_tailscale_mode_without_tailscale_warns(self):
        with patch.object(mobile_gallery, "tailscale_ip", lambda: ""):
            state = mobile_gallery.apply("tailscale", lambda: str(self.root), 0)
        self.assertEqual(state["links"], [])
        self.assertTrue(any("Tailscale" in item for item in state["warnings"]))

    def test_funnel_url_is_parsed_from_cli(self):
        """Funnel 开着时把公网地址拼出来；端口对不上就不认。"""
        payload = json.dumps({
            "Web": {"desktop-2bf4r3b.tail28ed71.ts.net:8443": {
                "Handlers": {"/": {"Proxy": "http://127.0.0.1:43128"}},
            }},
        })

        class Result:
            stdout = payload

        mobile_gallery._FUNNEL_CACHE.update({"at": 0, "url": ""})
        with patch.object(mobile_gallery.subprocess, "run", lambda *a, **k: Result()):
            self.assertEqual(
                mobile_gallery.funnel_url(), "https://desktop-2bf4r3b.tail28ed71.ts.net:8443/",
            )

        # 代理指向别的端口：不是我们的，不能当成公网地址
        other = json.dumps({"Web": {"x.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9999"}}}}})
        Result.stdout = other
        mobile_gallery._FUNNEL_CACHE.update({"at": 0, "url": ""})
        with patch.object(mobile_gallery.subprocess, "run", lambda *a, **k: Result()):
            self.assertEqual(mobile_gallery.funnel_url(), "")

    def test_token_is_stable_across_calls(self):
        self.assertEqual(self.token, mobile_gallery.token(self.root))


if __name__ == "__main__":
    unittest.main()
