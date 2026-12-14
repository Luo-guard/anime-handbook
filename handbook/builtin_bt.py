"""Optional libtorrent backend. Only subscription single-file torrents are accepted."""
import importlib
import threading
import sys
import time
from pathlib import Path
from .qbittorrent import QBError

_lock = threading.RLock()
_sessions = {}
_handles = {}


def engine():
    try:
        return importlib.import_module("libtorrent")
    except ImportError:
        # Use the optional desktop environment only on matching CPython ABIs.
        folder = Path.home() / "miniconda3/envs/handbook-stream/Lib/site-packages"
        if sys.platform == "win32" and sys.version_info[:2] == (3, 12) and folder.is_dir():
            sys.path.append(str(folder))
            try:
                return importlib.import_module("libtorrent")
            except ImportError:
                pass
            finally:
                sys.path.remove(str(folder))
        raise QBError("内置下载器需安装 libtorrent 2，请使用 handbook-stream 环境或切回 qB") from None


class Builtin:
    def __init__(self, root):
        self.root = Path(root).resolve() / ".handbook-bt"

    def add(self, key, payload):
        with _lock:
            if (self.root, key) in _handles:
                return _handles[self.root, key]
            lt = engine()
            folder = self.root / key
            try:
                info = lt.torrent_info(payload)
                storage = info.files()
                from .torrent_meta import torrent_infohash
                if torrent_infohash(payload) != key:
                    raise QBError("内置任务种子校验失败")
                if storage.num_files() != 1:
                    raise QBError("内置下载器仅接受单文件种子，请用 qB 下载多文件资源")
                name = storage.file_path(0)
                if Path(name).name != name or Path(name).suffix.lower() not in (".mp4", ".mkv", ".webm", ".m4v"):
                    raise QBError("内置下载器只支持视频文件")
                folder.mkdir(parents=True, exist_ok=True)
                if folder.resolve() != folder or (folder / name).is_symlink():
                    raise QBError("下载路径异常")
                (folder / "source.torrent").write_bytes(payload)
                if self.root not in _sessions:
                    _sessions[self.root] = lt.session({"listen_interfaces": "0.0.0.0:0", "enable_upnp": False,
                                                       "enable_natpmp": False})
                handle = _sessions[self.root].add_torrent({"ti": info, "save_path": str(folder)})
                handle.unset_flags(lt.torrent_flags.auto_managed)
                handle.set_flags(lt.torrent_flags.sequential_download)
                handle.piece_priority(info.num_pieces() - 1, 7)
                if (folder / "paused").exists():
                    handle.pause()
                else:
                    handle.resume()
                _handles[self.root, key] = handle
                return handle
            except (RuntimeError, OSError, ValueError) as exc:
                raise QBError(str(exc)) from exc

    def get(self, key):
        with _lock:
            if (self.root, key) in _handles:
                return _handles[self.root, key]
            source = self.root / key / "source.torrent"
            if source.is_file():
                return self.add(key, source.read_bytes())
            raise QBError("内置任务种子文件缺失")

    def torrent(self, key):
        handle = self.get(key)
        s = handle.status()
        info = handle.torrent_file()
        state = "error" if s.errc.value() else "pausedDL" if s.paused else "downloading"
        return dict(hash=key, name=info.name(), state=state, size=info.total_size(),
                    progress=1 if s.is_seeding else min(.998, s.progress),
                    dlspeed=s.download_rate, upspeed=s.upload_rate, num_seeds=s.num_seeds,
                    content_path=str(self.root / key / info.files().file_path(0)))

    def pause(self, keys):
        for key in keys:
            self.get(key).pause()
            (self.root / key / "paused").touch()

    def resume(self, keys):
        for key in keys:
            handle = self.get(key)
            (self.root / key / "paused").unlink(missing_ok=True)
            handle.clear_error()
            handle.resume()

    def delete(self, keys, *, delete_files=False):
        with _lock:
            for key in keys:
                handle = _handles.pop((self.root, key), None)
                if handle:
                    _sessions[self.root].remove_torrent(handle, int(delete_files))
                (self.root / key / "source.torrent").unlink(missing_ok=True)
                (self.root / key / "paused").unlink(missing_ok=True)

    def stream(self, handler, key):
        handle = self.get(key)
        task = self.torrent(key)
        path = Path(task["content_path"])
        if path.suffix.lower() not in (".mp4", ".webm", ".m4v") or path.resolve() != path:
            raise ValueError("请等待归档后播放")
        info = handle.torrent_file()
        size, piece = info.total_size(), info.piece_length()
        header = handler.headers.get("Range", "")
        start, end = 0, size - 1
        if header:
            left, right = header.removeprefix("bytes=").split("-", 1)
            start = int(left) if left else max(0, size - int(right))
            if left and right:
                end = min(end, int(right))
            if not 0 <= start <= end:
                handler.send_error(416)
                return
        handler.send_response(206 if header else 200)
        handler.send_header("Content-Type", "video/webm" if path.suffix.lower() == ".webm" else "video/mp4")
        handler.send_header("Accept-Ranges", "bytes")
        handler.send_header("Content-Length", str(end - start + 1))
        if header:
            handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        handler.end_headers()
        try:
            while start <= end:
                index = start // piece
                deadline = time.monotonic() + 45
                if not handle.have_piece(index):
                    handle.set_piece_deadline(index, 0)
                while not handle.have_piece(index):
                    if time.monotonic() > deadline:
                        handler.close_connection = True
                        return
                    time.sleep(.15)
                # Read only hash-verified pieces, never sparse holes.
                with path.open("rb") as stream:
                    stream.seek(start)
                    data = stream.read(min(262144, end-start+1, piece-start%piece))
                if not data:
                    handler.close_connection = True
                    return
                handler.wfile.write(data)
                start += len(data)
        except (OSError, RuntimeError):
            handler.close_connection = True
