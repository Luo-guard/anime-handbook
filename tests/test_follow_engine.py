"""Loopback-only peers, no tracker, DHT or account needed."""
import io
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock
from handbook import builtin_bt as bt
from handbook.qbittorrent import QBError


class BuiltinTest(unittest.TestCase):
    def test_preview_can_read_a_verified_piece_before_completion(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"partial.mp4"
            path.write_bytes(b"test" + bytes(1024))
            handle = Mock()
            handle.torrent_file.return_value.total_size.return_value = 1028
            handle.torrent_file.return_value.piece_length.return_value = 4
            handle.have_piece.side_effect = lambda i: i == 0
            client = bt.Builtin(tmp)
            task = {"progress":.01, "content_path":str(path)}
            handler = Mock(headers={"Range":"bytes=0-3"}, wfile=io.BytesIO())
            with patch.object(client, "get", return_value=handle), patch.object(client,"torrent",return_value=task):
                client.stream(handler, "hash")
            self.assertEqual(handler.wfile.getvalue(), b"test")

    def test_verified_range_and_controls(self):
        try:
            lt = bt.engine()
        except QBError:
            self.skipTest("optional libtorrent not installed")
        settings = dict(listen_interfaces="127.0.0.1:0", enable_dht=False, enable_lsd=False,
                        enable_upnp=False, enable_natpmp=False)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            payload = bytes(range(256)) * 2048
            (path / "test.mp4").write_bytes(payload)
            storage = lt.file_storage()
            storage.add_file("test.mp4", len(payload))
            creator = lt.create_torrent(storage, 16384)
            lt.set_piece_hashes(creator, tmp)
            raw = lt.bencode(creator.generate())
            info = lt.torrent_info(raw)
            from handbook.torrent_meta import torrent_infohash
            key = torrent_infohash(raw)
            seed = lt.session(settings)
            source = seed.add_torrent({"ti":info, "save_path":tmp})
            # 监听端口和种子校验异步完成。避免首次连接过早而进入重连退避。
            for _ in range(100):
                if seed.listen_port() and source.status().is_seeding:
                    break
                time.sleep(.05)
            self.assertGreater(seed.listen_port(), 0)
            self.assertTrue(source.status().is_seeding, "回环测试的种子尚未就绪")
            from handbook import database, offline_config
            from handbook.offline_service import OfflineService
            db = database.HandbookDB(path / "test.db", asset_root=path)
            offline_config.save(path, {"media_root":str(path/"media"), "download_root":str(path/"incoming")})
            client = bt.Builtin(path/"incoming")
            service = OfflineService(db)
            bt._sessions[client.root] = lt.session(settings)
            try:
                result = service.download(anime_id=1, torrent_url="", title="测试番 - 01", episode_key="0:1",
                                          follow={"engine":"builtin","ref":"follow:0:1:1","payload":raw})
                self.assertEqual(result["job"]["source_kind"], "builtin")
                self.assertEqual(result["job"]["torrent_hash"], key)
                handle = client.get(key)
                client.pause([key])
                self.assertTrue((client.root/key/"paused").exists())
                client.resume([key])
                for _ in range(100):
                    if not handle.status().paused and bt._sessions[client.root].listen_port():
                        break
                    time.sleep(.05)
                self.assertFalse(handle.status().paused)
                for i in range(150):
                    if i % 10 == 0:
                        handle.connect_peer(("127.0.0.1", seed.listen_port()))
                    if client.torrent(key)["progress"] == 1:
                        break
                    time.sleep(.1)
                self.assertTrue(handle.status().is_seeding)
                handler = Mock(headers={"Range":"bytes=15000-20000"}, wfile=io.BytesIO())
                client.stream(handler, key)
                handler.send_response.assert_called_once_with(206)
                self.assertEqual(handler.wfile.getvalue(), payload[15000:20001])
            finally:
                client.delete([key])
                bt._sessions.pop(client.root)
                del source, seed
