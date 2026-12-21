"""Opt-in local DLNA handoff. No media proxy, outbound requests or persistent URLs."""
import secrets
import socket
import threading
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

SERVICE = "urn:schemas-upnp-org:service:AVTransport:1"
DEVICE = "urn:schemas-upnp-org:device:MediaRenderer:1"
GROUP = "239.255.255.250"
LOCK = threading.Lock()
_receiver = None


def clock(seconds):
    return "%02d:%02d:%02d" % (seconds // 3600, seconds // 60 % 60, seconds % 60)


class Transport(BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *args):
        pass

    def xml(self, text):
        body = text.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/xml; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != self.server.prefix + "/device.xml":
            return self.send_error(404)
        self.xml(f'<root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>{DEVICE}</deviceType>'
                 '<friendlyName>动漫手账 · 本机</friendlyName><serviceList><service>'
                 f'<serviceType>{SERVICE}</serviceType><controlURL>{self.server.prefix}/control</controlURL>'
                 '</service></serviceList></device></root>')

    def do_POST(self):
        if self.path != self.server.prefix + "/control" or self.headers.get("Origin"):
            return self.send_error(403)
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 65536:
                raise ValueError
            text = self.rfile.read(length).decode()
            if "<!" in text:
                raise ValueError
            node = ET.fromstring(text).find("{http://schemas.xmlsoap.org/soap/envelope/}Body")[0]
            action = node.tag.split("}")[-1]
            fields = {child.tag.split("}")[-1]: child.text or "" for child in node}
            with LOCK:
                result = self.server.command(action, fields)
        except (ET.ParseError, IndexError, KeyError, TypeError, ValueError):
            return self.send_error(400)
        self.xml('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
                 f'<u:{action}Response xmlns:u="{SERVICE}">{result}</u:{action}Response></s:Body></s:Envelope>')


class Receiver(ThreadingHTTPServer):
    def __init__(self):
        self.token = secrets.token_urlsafe(24)
        self.prefix = "/" + secrets.token_hex(16)
        self.state = "STOPPED"
        self.commands = []
        self.url = ""
        self.position = self.duration = 0
        self.expires = time.monotonic() + 10
        self.addresses = set()
        self.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            self.udp.bind(("", 1900))
            self.udp.settimeout(.5)
            for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
                try:
                    self.udp.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                                        socket.inet_aton(GROUP) + socket.inet_aton(ip))
                    self.addresses.add(ip)
                except OSError:
                    continue
            if not self.addresses:
                raise OSError
            super().__init__(("", 0), Transport)
        except OSError:
            self.udp.close()
            raise ValueError("本机无法开启投屏发现，请检查网络或改用缓存播放") from None

    def verify_request(self, request, client_address):
        return client_address[0] in self.addresses and time.monotonic() < self.expires

    def discover(self):
        try:
            while time.monotonic() < self.expires:
                try:
                    data, peer = self.udp.recvfrom(4096)
                except TimeoutError:
                    continue
                if peer[0] not in self.addresses or not data.startswith(b"M-SEARCH "):
                    continue
                location = f"http://{peer[0]}:{self.server_port}{self.prefix}/device.xml"
                reply = (f"HTTP/1.1 200 OK\r\nST: {DEVICE}\r\nLOCATION: {location}\r\n"
                         f"USN: uuid:{self.prefix[1:]}::{DEVICE}\r\nCACHE-CONTROL: max-age=5\r\n\r\n")
                self.udp.sendto(reply.encode(), peer)
        finally:
            self.udp.close()
            self.shutdown()
            self.server_close()
            self.url = ""
            self.commands.clear()

    def command(self, action, fields):
        if action == "GetTransportInfo":
            return f"<CurrentTransportState>{self.state}</CurrentTransportState>"
        if action == "GetPositionInfo":
            return f"<RelTime>{clock(self.position)}</RelTime><TrackDuration>{clock(self.duration)}</TrackDuration>"
        if len(self.commands) >= 16:
            raise ValueError
        if action == "SetAVTransportURI":
            url = fields["CurrentURI"]
            parsed = urlsplit(url)
            if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or self.url:
                raise ValueError
            self.url = url
        elif action == "Play" and self.url:
            self.commands.append(["play", self.url])
        elif action == "Seek":
            h, m, s = map(int, fields["Target"].split(":"))
            self.commands.append(["seek", h*3600 + m*60 + s])
        elif action in ("Pause", "Stop"):
            self.commands.append([action.lower()])
        else:
            raise ValueError
        return ""


def exchange(body):
    global _receiver
    with LOCK:
        r = _receiver
        now = time.monotonic()
        if body.get("start"):
            if r and r.expires > now:
                raise ValueError("已有窗口在接收投屏，请先关闭它")
            r = _receiver = Receiver()
            threading.Thread(target=r.serve_forever, daemon=True).start()
            threading.Thread(target=r.discover, daemon=True).start()
            return {"token": r.token}
        if not r or body.get("token") != r.token or r.expires <= now:
            raise ValueError("投屏连接已结束，请重新开启")
        r.expires = 0 if body.get("close") else now + 10
        r.position = int(body.get("position") or 0)
        r.duration = int(body.get("duration") or 0)
        r.state = "PLAYING" if body.get("playing") else "PAUSED_PLAYBACK" if r.url else "STOPPED"
        commands, r.commands = r.commands, []
        return {"commands": commands}
