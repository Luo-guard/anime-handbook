"""Isolated browser regression. Requires Edge, Playwright and FFmpeg."""
import json
import subprocess
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from handbook.http_read import ReadRoutes
from handbook.http_post import PostRoutes


class Handler(SimpleHTTPRequestHandler):
    sample = None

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
        if self.path in ("/api/app-media/cast", "/api/app-media/online"):
            PostRoutes.do_POST(self)
        else:
            self.send_json({"ok": True})

    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ("/sample.m3u8", "/sample0.ts"):
            mime = "application/vnd.apple.mpegurl" if path.endswith(".m3u8") else "video/mp2t"
            return ReadRoutes._serve_local_file(self, self.sample.with_name(path[1:]), mime)
        if path == "/sample.mp4":
            return ReadRoutes._serve_local_file(self, self.sample, "video/mp4")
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
    panel.locator("footer button").click()
    panel.get_by_text("等待投屏", exact=False).wait_for()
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
    invoke("Seek", "<Target>00:00:04</Target>")
    page.wait_for_function("Math.abs(offlineVideo.currentTime-4)<0.5")
    invoke("Stop")
    page.wait_for_function("!onlinePlayback.current")


def check(root):
    Handler.sample = root / "sample.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10",
                    "-t", "12", "-c:v", "libx264", "-g", "20", str(Handler.sample)], check=True)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(Handler.sample), "-c", "copy", "-hls_time", "20",
                    "-hls_segment_filename", str(root / "sample%d.ts"), str(root / "sample.m3u8")], check=True)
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
        url = base + "/sample.mp4"
        route = base + "/api/app-media/online"
        assert page.request.post(route, data={"url":url}).status == 403
        public = page.request.post(route, headers={"Origin":base}, data={"url":"https://example.org/test.m3u8"}).json()
        assert public["format"] == "hls" and public["url"].startswith("/api/playback/stream/")
        page.evaluate("""() => {
          navigator.mediaDevices.getDisplayMedia = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 320; canvas.height = 180;
            const stream = canvas.captureStream(20);
            const track = window.testTrack = stream.getVideoTracks()[0];
            track.getSettings = () => ({displaySurface:'window'});
            const tick = setInterval(() => {
              if (track.readyState==='ended') clearInterval(tick);
              canvas.getContext('2d').fillRect(0,0,320,180);
            }, 50);
            return stream;
          };
        }""")
        for mode, video_url in [(1, None), (2, url), (2, base + "/sample.m3u8"), (3, None)]:
            page.evaluate("""() => {
              state.progressAnime={id:123,name_cn:"Sample",episode_count:2,episodes:[]};
              document.getElementById("openAppMedia").click();
            }""")
            dialog = page.locator("dialog.app-media[open]")
            dialog.locator("nav button").nth(mode).click()
            if mode == 3:
                dialog.locator("input[type=file]").set_input_files(Handler.sample)
            if mode == 2:
                dialog.locator("input[type=url]").fill(video_url)
            dialog.locator("footer button").click()
            page.wait_for_function("onlinePlayback.current?.ready && document.querySelector('video#offlineVideo').videoWidth===320")
            assert page.evaluate("danmakuView.episodeContext.file.episode_key") == "0:1"
            if mode == 1 or video_url == url:
                page.evaluate("""document.querySelector('[data-upscale="fast"]').click()""")
                page.wait_for_function("!pcUpscaleStatus.textContent.includes('启动内置超分…')")
                print(page.locator("#pcUpscaleStatus").text_content())
                page.evaluate("""document.querySelector('[data-upscale="off"]').click()""")
            page.evaluate("closeOfflinePlayer({reopenPicker:false})")
            if mode == 1:
                assert page.evaluate("testTrack.readyState==='ended' && !offlineVideo.srcObject")
        check_cast(page, url)
        assert not errors, errors
        browser.close()
        server.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        check(Path(folder))
    print("App media OK")
