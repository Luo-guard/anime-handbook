"""Isolated browser regression. Requires Edge, Playwright and FFmpeg."""
import json
import os
import subprocess
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from handbook.http_read import ReadRoutes
from handbook.http_post import PostRoutes


class Handler(SimpleHTTPRequestHandler):
    _serve_local_file = ReadRoutes._serve_local_file

    def __init__(self, *args):
        super().__init__(*args, directory="static")

    def log_message(self, *args):
        pass

    def send_json(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, code, message):
        self.send_error(code)

    def read_json(self):
        return json.loads(self.rfile.read(int(self.headers["Content-Length"])))

    def do_POST(self):
        if self.path == "/api/app-media/cast":
            PostRoutes.do_POST(self)
        else:
            self.send_json({"ok": True})

    def do_GET(self):
        path = urlsplit(self.path).path
        if path.startswith("/api/app-media/"):
            return ReadRoutes.do_GET(self)
        if path.startswith("/api/"):
            return self.send_json(dict(settings={"kazumi_read_only": True}, profiles=[], animes=[], items=[],
                                       custom_collections=[], ranking_boards=[], ranking_templates=[],
                                       features={}, stats={}, sync={"running": False}, revision=1))
        super().do_GET()


def check_cast(page, url):
    import socket
    import http.client
    from handbook import app_cast

    page.evaluate("document.getElementById('openAppMedia').click()")
    panel = page.locator("dialog.app-media[open]")
    panel.locator("nav button").nth(3).click()
    panel.locator("section button").click()
    panel.get_by_text("请在同一台电脑", exact=False).wait_for()
    receiver = app_cast._receiver
    ip = next(iter(receiver.addresses))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind((ip, 0))
        sock.settimeout(3)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip))
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 0)
        sock.sendto(b"M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\n\r\n", (app_cast.GROUP, 1900))
        location = sock.recv(4096).decode().split("LOCATION: ")[1].splitlines()[0]
    assert urlsplit(location).hostname == ip

    def invoke(action, fields=""):
        conn = http.client.HTTPConnection(ip, receiver.server_port, timeout=3)
        body = ('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
                f'<u:{action} xmlns:u="{app_cast.SERVICE}">{fields}</u:{action}></s:Body></s:Envelope>')
        conn.request("POST", receiver.prefix + "/control", body)
        response = conn.getresponse()
        assert response.status == 200
        return response.read()

    invoke("SetAVTransportURI", f"<CurrentURI>{url}</CurrentURI>")
    invoke("Play")
    page.wait_for_function("onlinePlayback.current?.source.id==='cast' && offlineVideo.currentTime>0")
    for _ in range(10):
        if b"PLAYING" in invoke("GetTransportInfo"):
            break
        page.wait_for_timeout(150)
    else:
        raise AssertionError("No playback acknowledgement")
    invoke("Pause")
    page.wait_for_function("offlineVideo.paused")
    invoke("Stop")
    page.wait_for_function("!onlinePlayback.current")


def check(root):
    index = root / "sorani-desktop/downloads/index.json"
    index.parent.mkdir(parents=True)
    tasks = []
    for n in range(1, 4):
        folder = root / str(100000000000 + n)
        folder.mkdir()
        file = folder / ("index.m3u8" if n == 2 else "video.mp4")
        args = []
        if n == 2:
            (folder / "segments").mkdir()
            args = ["-f", "hls", "-hls_segment_filename", str(folder / "segments/segment_%05d.ts")]
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10",
                        "-t", "7", "-c:v", "libx264", "-g", "20", *args, str(file)], check=True)
        if args:
            file.write_text(file.read_text().replace("segment_", "segments/segment_"))
        tasks.append(dict(title="Sample", videoId="1", episodeTitle=f"EP{n}", storageRoot=str(root),
                          relativePath=str(file.relative_to(root)), status="completed" if n < 3 else "paused"))
    index.write_text(json.dumps({"tasks": tasks}))
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(headless=True, channel="msedge")
        page = browser.new_page()
        page.set_default_timeout(6000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base)
        page.wait_for_function("typeof state !== 'undefined' && state.settings?.kazumi_read_only")
        rows = page.request.get(base + "/api/app-media/sorani").json()["items"]
        assert len(rows) == 2
        url = base + "/api/app-media/" + rows[0]["id"] + "/video.mp4"
        assert page.request.get(url, headers={"Range": "bytes=1-5"}).status == 206
        assert page.request.get(url + ".json").status == 404
        for mode in range(3):
            page.evaluate("""() => {
              state.progressAnime={id:123,name_cn:"Sample",episode_count:2,episodes:[]};
              document.getElementById("openAppMedia").click();
            }""")
            dialog = page.locator("dialog.app-media[open]")
            dialog.locator("nav button").nth(mode).click()
            if mode == 1:
                dialog.locator("input[type=file]").set_input_files(root / tasks[0]["relativePath"])
            if mode == 2:
                dialog.locator("input[type=url]").fill(url)
            dialog.locator("footer button").click()
            page.wait_for_function("onlinePlayback.current?.ready && document.querySelector('video#offlineVideo').videoWidth===320")
            assert page.evaluate("danmakuView.episodeContext.file.episode_key") == "0:1"
            if mode == 0:
                page.evaluate("""document.querySelector('[data-upscale="fast"]').click()""")
                page.wait_for_function("!pcUpscaleStatus.textContent.includes('启动内置超分…')")
                print(page.locator("#pcUpscaleStatus").text_content())
                page.evaluate("""document.querySelector('[data-upscale="off"]').click()""")
                page.evaluate("document.getElementById('pcNext').click()")
                page.wait_for_function("onlinePlayback.current?.ready && onlinePlayback.current.episode.number===2")
                assert page.evaluate("danmakuView.episodeContext.file.episode_key") == "0:2"
            page.evaluate("closeOfflinePlayer({reopenPicker:false})")
        check_cast(page, url)
        assert not errors, errors
        browser.close()
        server.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, APPDATA=temp):
        check(Path(temp))
    print("App media playback OK")
