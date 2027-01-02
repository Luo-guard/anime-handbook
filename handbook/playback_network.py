"""Outbound connections for desktop playback. Resolve and pin public addresses."""
from __future__ import annotations

import ipaddress
import os
import select
import socket
import ssl
import threading
import time
from contextlib import contextmanager
from functools import lru_cache
from http.client import HTTPConnection, HTTPSConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import getproxies, proxy_bypass

from .http_support import RequestProblem
from . import offline_config
from .common import DATA_ROOT

TIMEOUT = 8

# 设置仅作用于桌面片源。旧的强制校验环境变量优先于本机设置。
@lru_cache(maxsize=1)
def _certificate_policy(root, stamp):
    config = offline_config.load(root)
    return config["playback_tls"], frozenset(config["playback_hosts"].split(", "))


@lru_cache(maxsize=2)
def _context(verify):
    if verify:
        return ssl.create_default_context()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return context


def tls_context(host=""):
    if os.environ.get("ANIME_HANDBOOK_VERIFY_PLAYBACK_CERT") == "1":
        return _context(True)
    try:
        stamp = offline_config.config_path(DATA_ROOT).stat().st_mtime_ns
        mode, hosts = _certificate_policy(DATA_ROOT, stamp)
    except (OSError, ValueError):
        return _context(True)
    exempt = mode == "sites" and host and host.lower().rstrip(".") in hosts
    return _context(mode != "compat" and not exempt)


def public_url(value):
    try:
        url = urlsplit(value)
        if (url.scheme in {"https", "http"} and url.hostname and
                url.username is None and url.password is None and
                not any(ord(char) < 33 or char == "\\" for char in value)):
            return url, url.port or (443 if url.scheme == "https" else 80)
    except ValueError:
        pass
    raise RequestProblem("片源返回了无效的网址", 502)


def _public_addresses(host, port):
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    for family, kind, protocol, _, address in addresses:
        ip = ipaddress.ip_address(address[0].split("%", 1)[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise RequestProblem("片源不能访问本机或内网地址", 502)
    if not addresses:
        raise OSError("No public address")
    return addresses


def connect_public(host, port, timeout=TIMEOUT):
    addresses = _public_addresses(host, port)
    deadline = time.monotonic() + timeout
    last_error = OSError("No public address")
    for family, kind, protocol, _, address in addresses:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sock = socket.socket(family, kind, protocol)
        try:
            sock.settimeout(remaining)
            sock.connect(address)
            sock.settimeout(timeout)
            return sock
        except OSError as error:
            last_error = error
            sock.close()
    raise last_error


def _system_proxy(host, port):
    """Only use an explicitly configured local HTTP tunnel for eligible HTTPS requests."""
    if port != 443 or ":" in host or not host.isascii():
        return None
    try:
        proxy = urlsplit(getproxies().get("https", ""))
        if (proxy.scheme != "http" or not proxy.hostname or proxy.username is not None
                or proxy.path not in ("", "/") or proxy.query or proxy.fragment or not proxy.port):
            return None
        address = "127.0.0.1" if proxy.hostname == "localhost" else proxy.hostname
        if not ipaddress.ip_address(address).is_loopback or proxy_bypass(host):
            return None
        return address, proxy.port
    except (ValueError, OSError):
        return None


# Successful HTTPS fallback is short-lived. Keep catalogues and the browser
# on the same route, but re-check the OS proxy and bypass rules each time.
_PROXY_ROUTES = {}
_ROUTE_LOCK = threading.Lock()


def _prefer_proxy(host, proxy):
    with _ROUTE_LOCK:
        return _PROXY_ROUTES.get((host, proxy), 0) > time.monotonic()


def _tunnel(host, port, proxy, *, browser=False):
    # Reject local/mixed answers even when the local proxy does its own DNS.
    _public_addresses(host, port)
    conn = (HTTPConnection(*proxy, timeout=TIMEOUT) if browser else
            HTTPSConnection(*proxy, timeout=TIMEOUT, context=_context(True)))
    try:
        conn.set_tunnel(host, port)
        conn.connect()
        return conn
    except (OSError, HTTPException):
        conn.close()
        return None


def _connection(url, port, rule_request, *, prefer_system_proxy=False):
    host = url.hostname
    https = url.scheme == "https"
    proxy = _system_proxy(host, port) if (rule_request or prefer_system_proxy) and https else None
    if proxy and (prefer_system_proxy or _prefer_proxy(host, proxy)):
        tunnel = _tunnel(host, port, proxy)
        if tunnel:
            return tunnel
        with _ROUTE_LOCK:
            _PROXY_ROUTES.pop((host, proxy), None)
        proxy = None

    if https:
        conn = HTTPSConnection(host, port, timeout=TIMEOUT, context=tls_context(host))
    else:
        conn = HTTPConnection(host, port, timeout=TIMEOUT)
    conn._create_connection = lambda address, timeout, source: connect_public(*address, timeout)
    if not proxy:
        return conn
    # Only switch before sending the request. HTTP errors and verification
    # pages are responses, not connection failures. Never replay a POST here.
    try:
        conn.timeout = 3
        conn.connect()
        conn.sock.settimeout(TIMEOUT)
        return conn
    except OSError:
        conn.close()
        tunnel = _tunnel(host, port, proxy)
        if not tunnel:
            raise
        with _ROUTE_LOCK:
            if len(_PROXY_ROUTES) >= 64:
                _PROXY_ROUTES.pop(next(iter(_PROXY_ROUTES)))
            _PROXY_ROUTES[(host, proxy)] = time.monotonic() + 300
        return tunnel


@contextmanager
def _browser_connection(host, port, rule_host):
    proxy = _system_proxy(host, port) if host == rule_host else None
    if proxy and _prefer_proxy(host, proxy):
        tunnel = _tunnel(host, port, proxy, browser=True)
        if tunnel:
            try:
                yield tunnel.sock
            finally:
                tunnel.close()
            return
    with connect_public(host, port) as sock:
        yield sock


@contextmanager
def request_public(value, *, method="GET", headers=None, body=None, follow=True, rule_request=False,
                   prefer_system_proxy=False):
    headers = dict(headers or {})
    for _ in range(6):
        url, port = public_url(value)
        conn = None
        try:
            path = quote(url.path or "/", safe="/%:@!$&'()*+,;=-._~")
            if url.query:
                path += "?" + quote(url.query, safe="/?%:@!$&'()*+,;=-._~")
            try:
                conn = _connection(url, port, rule_request, prefer_system_proxy=prefer_system_proxy)
                conn.request(method, path, body=body, headers=headers)
                response = conn.getresponse()
            except ssl.SSLCertVerificationError:
                raise RequestProblem(
                    f"无法验证 {url.hostname} 的证书。请换源，或在播放设置中检查该域名。",
                    502, "site_certificate",
                ) from None
            location = response.getheader("Location")
            if not follow or response.status not in {301, 302, 303, 307, 308} or not location:
                yield response, value
                return
            destination = urljoin(value, location)
            new_url, _ = public_url(destination)
            if new_url.netloc != url.netloc or new_url.scheme != url.scheme:
                rule_request = False
                prefer_system_proxy = False
                headers = {key: val for key, val in headers.items()
                           if key.lower() in {"accept", "accept-encoding", "user-agent", "range", "referer", "origin"}}
                if body is not None:
                    raise RequestProblem("片源接口跳转到了另一个站点", 502)
            if response.status == 303 or (response.status in {301, 302} and method == "POST"):
                method, body = "GET", None
            value = destination
        finally:
            if conn is not None:
                conn.close()
    raise RequestProblem("片源网址跳转次数过多", 502)


class BrowserProxy(BaseHTTPRequestHandler):
    """Isolated Chromium sends HTTPS tunnels and HTTP requests through here."""
    def log_message(self, *_):
        pass

    def setup(self):
        self.request.settimeout(TIMEOUT)
        super().setup()

    def do_CONNECT(self):
        try:
            target, port = public_url("https://" + self.path)
            with _browser_connection(target.hostname, port, self.server.rule_host) as upstream:
                self.send_response_only(200)
                self.end_headers()
                peers = {self.connection: upstream, upstream: self.connection}
                while True:
                    ready, _, _ = select.select(list(peers), [], [], TIMEOUT)
                    if not ready:
                        break
                    for sock in ready:
                        data = sock.recv(65536)
                        if not data:
                            return
                        peers[sock].sendall(data)
        except (OSError, RequestProblem):
            return

    def do_GET(self):
        self.forward()

    def do_POST(self):
        self.forward()

    def forward(self):
        excluded = {"host", "connection", "proxy-connection", "proxy-authorization",
                    "transfer-encoding", "content-length"}
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 <= size <= 2_000_000 or self.headers.get("Transfer-Encoding"):
                return self.send_error(400)
            headers = {key: value for key, value in self.headers.items() if key.lower() not in excluded}
            body = self.rfile.read(size) if self.command == "POST" else None
            with request_public(self.path, method=self.command, headers=headers, body=body, follow=False) as (response, _):
                self.send_response_only(response.status)
                for key, value in response.getheaders():
                    if key.lower() not in excluded:
                        self.send_header(key, value)
                self.send_header("Connection", "close")
                self.end_headers()
                while chunk := response.read(65536):
                    self.wfile.write(chunk)
        except (OSError, ValueError):
            return


@contextmanager
def browser_proxy(rule_host=None):
    with ThreadingHTTPServer(("127.0.0.1", 0), BrowserProxy) as server:
        server.rule_host = rule_host
        worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()
