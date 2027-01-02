import io
import json
import os
import ssl
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from handbook import offline_config, playback_network as network, playback_rules as rules


class PlaybackTlsTest(unittest.TestCase):
    def test_exact_domain_only_and_strict_override(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"ANIME_HANDBOOK_VERIFY_PLAYBACK_CERT": ""}):
            root = Path(directory)
            with patch.object(network, "DATA_ROOT", root):
                self.assertTrue(network.tls_context("cdn.example.org").check_hostname)
                offline_config.save_settings(root, {"playback_hosts": "CDN.example.org，cdn.example.org"})
                self.assertEqual(network.tls_context("cdn.example.org").verify_mode, ssl.CERT_NONE)
                for other in ["example.org", "one.cdn.example.org", "cdn.example.org.net"]:
                    self.assertEqual(network.tls_context(other).verify_mode, ssl.CERT_REQUIRED)
                with self.assertRaises(ValueError):
                    offline_config.save_settings(root, {"playback_hosts": "*.example.org"})
                offline_config.save_settings(root, {"playback_tls": "strict"})
                network._certificate_policy.cache_clear()
                self.assertTrue(network.tls_context("cdn.example.org").check_hostname)
                offline_config.save_settings(root, {"playback_tls": "compat"})
                network._certificate_policy.cache_clear()
                self.assertFalse(network.tls_context("example.org").check_hostname)
                os.environ["ANIME_HANDBOOK_VERIFY_PLAYBACK_CERT"] = "1"
                self.assertTrue(network.tls_context("example.org").check_hostname)


class RuleTransportTest(unittest.TestCase):
    def setUp(self):
        self.routes = patch.object(network, "_PROXY_ROUTES", {})
        self.routes.start()
        self.addCleanup(self.routes.stop)

    def test_loopback_only_bypass_and_port(self):
        for proxy in ("http://example.org:8888", "http://user@127.0.0.1:8080",
                      "socks5://127.0.0.1:9999", "http://127.0.0.1:bad"):
            with patch.object(network, "getproxies", return_value={"https": proxy}):
                self.assertIsNone(network._system_proxy("example.org", 443))
        with patch.object(network, "getproxies", return_value={"https": "http://localhost:8888"}), \
                patch.object(network, "proxy_bypass", return_value=False) as bypass:
            self.assertEqual(network._system_proxy("example.org", 443), ("127.0.0.1", 8888))
            self.assertIsNone(network._system_proxy("example.org", 9443))
            bypass.return_value = True
            self.assertIsNone(network._system_proxy("example.org", 443))

    def test_media_proxy_preference_is_local_to_age_files(self):
        page = "https://example.org/play/123/1/5"
        catalogue = {"sources": [{"id": 1, "episodes": [{"id": "five", "url": page}]}]}
        streams = rules.playback_stream
        with patch.object(rules, "catalogue", return_value=catalogue), \
                patch.object(streams, "resolve_in_browser") as resolve, \
                patch.object(streams, "_PLAYBACKS", {}):
            for rule, kind, expected in [("age", "file", True), ("age", "hls", False), ("other", "file", False)]:
                resolve.return_value = ("https://cdn.example.org/video", kind, {})
                result = rules.play(rule, {"baseURL": "https://example.org/"}, "123", "1", "five")
                ticket = streams.lookup(result["url"].split("/")[-2])
                self.assertEqual(ticket.prefer_system_proxy, expected)

    def test_media_range_prefers_local_proxy_and_drops_preference_on_redirect(self):
        first, final = MagicMock(), MagicMock()
        first.getresponse.return_value.status = 302
        first.getresponse.return_value.getheader.return_value = "https://other.org/file"
        final.getresponse.return_value.status = 206
        with patch.object(network, "_system_proxy", return_value=("127.0.0.1", 8888)) as lookup, \
                patch.object(network, "_tunnel", return_value=first) as tunnel, \
                patch.object(network, "HTTPSConnection", return_value=final):
            with network.request_public("https://example.org/video", prefer_system_proxy=True,
                                        headers={"Range": "bytes=123-"}) as (response, _):
                self.assertEqual(response.status, 206)
            lookup.assert_called_once_with("example.org", 443)
            tunnel.assert_called_once()
            self.assertEqual(final.request.call_args.kwargs["headers"], {"Range": "bytes=123-"})

    def test_tls_fallback_before_post_and_reuse(self):
        direct, tunnel = MagicMock(), MagicMock()
        direct.connect.side_effect = ssl.SSLCertVerificationError("missing issuer")
        tunnel.getresponse.return_value.status = 200
        proxy = ("127.0.0.1", 8888)
        with patch.object(network, "_system_proxy", return_value=proxy), \
                patch.object(network, "_public_addresses"), \
                patch.object(network, "HTTPSConnection", side_effect=[direct, tunnel, tunnel]) as ctor:
            for method in ("POST", "GET"):
                with network.request_public("https://example.org/search", rule_request=True,
                                            method=method) as (response, _):
                    self.assertEqual(response.status, 200)
            direct.request.assert_not_called()
            direct.close.assert_called_once()
            self.assertEqual(tunnel.request.call_count, 2)
            self.assertEqual(tunnel.set_tunnel.call_count, 2)
            tunnel.set_tunnel.assert_called_with("example.org", 443)
            self.assertTrue(ctor.call_args.kwargs["context"].check_hostname)
            self.assertFalse(network._prefer_proxy("other.org", proxy))

    def test_failed_tunnel_keeps_certificate_error(self):
        direct, tunnel = MagicMock(), MagicMock()
        direct.connect.side_effect = ssl.SSLCertVerificationError("unknown CA")
        tunnel.connect.side_effect = TimeoutError()
        with patch.object(network, "_system_proxy", return_value=("127.0.0.1", 8888)), \
                patch.object(network, "_public_addresses"), \
                patch.object(network, "HTTPSConnection", side_effect=[direct, tunnel]), \
                self.assertRaises(network.RequestProblem) as caught:
            rules._read("https://example.org/", {})
        self.assertEqual(caught.exception.code, "site_certificate")
        tunnel.close.assert_called_once()

    def test_private_dns_and_redirect_do_not_use_proxy(self):
        proxy = ("127.0.0.1", 8888)
        with patch.object(network, "HTTPSConnection") as ctor, self.assertRaises(network.RequestProblem):
            network._tunnel("127.0.0.1", 443, proxy)
        ctor.assert_not_called()
        first, final = MagicMock(), MagicMock()
        first.getresponse.return_value.status = 302
        first.getresponse.return_value.getheader.return_value = "https://other.org/home"
        final.getresponse.return_value.status = 200
        with patch.object(network, "_system_proxy", return_value=proxy) as lookup, \
                patch.object(network, "HTTPSConnection", side_effect=[first, final]):
            with network.request_public("https://example.org/", rule_request=True,
                                        headers={"Authorization": "fixture"}) as (_, url):
                self.assertEqual(url, "https://other.org/home")
            lookup.assert_called_once_with("example.org", 443)
            self.assertEqual(final.request.call_args.kwargs["headers"], {})

    def test_no_post_replay_and_no_rerouting_http_errors(self):
        with patch.object(rules, "request_public", side_effect=ConnectionResetError()) as fetch, \
                self.assertRaises(network.RequestProblem):
            rules._read("https://example.org/", {}, method="POST", body=b"{}")
        self.assertEqual(fetch.call_count, 1)
        with patch.object(network, "_system_proxy", return_value=("127.0.0.1", 8888)), \
                patch.object(network, "HTTPSConnection") as ctor, patch.object(network, "_tunnel") as tunnel:
            ctor.return_value.getresponse.return_value.status = 403
            with network.request_public("https://example.org/", rule_request=True) as (r, _):
                self.assertEqual(r.status, 403)
            tunnel.assert_not_called()

    def test_same_host_upgrade_and_search_gate(self):
        base = "https://example.org/"
        self.assertEqual(rules._link(base, "http://example.org/detail/2"), base + "detail/2")
        for target in ("http://example.org:88/a", "http://another.org/a"):
            self.assertEqual(rules._link(base, target), target)
        self.assertTrue(rules._is_challenge("<title>搜索验证 - 站点</title>".encode()))
        self.assertEqual(rules._template("/@anime/@source/@episode", {
            "@anime": "a/b", "@source": "1", "@episode": "2"}, encode=True), "/a%2Fb/1/2")

    def test_site_limit_does_not_retry_via_browser_or_next_episode(self):
        catalogue = {"sources": [{"id": 1, "episodes": [{"id": 2, "url": "https://example.org/2"}]}]}
        rule = {"playApiConfig": {"request": {"url": "https://example.org/play"}}}
        with patch.object(rules, "_RATE_LIMITS", {}), patch.object(rules, "catalogue", return_value=catalogue), \
                patch.object(rules, "request_public") as fetch, \
                patch.object(rules.playback_stream, "resolve_in_browser") as browser:
            response = MagicMock(status=429, headers={"Retry-After": "90"})
            fetch.return_value.__enter__.return_value = (response, "https://example.org/play")
            for _ in range(2):
                with self.assertRaises(network.RequestProblem) as error:
                    rules.play("example", rule, "test", "1", "2")
                self.assertEqual(error.exception.code, "site_limited")
            self.assertEqual(fetch.call_count, 1)
            browser.assert_not_called()

    def test_deprecation_does_not_remove_an_installed_rule(self):
        rule = dict(name="Old", baseURL="https://example.org/", searchURL="/search", searchList="//div",
                    searchName="//a", searchResult="//a", chapterRoads="//ul", chapterResult="//a")
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("rules/old.json", json.dumps(dict(rule, deprecated=True)))
            z.writestr("rules/current.json", json.dumps(rule))
        with tempfile.TemporaryDirectory() as folder, patch.object(rules, "DATA_ROOT", Path(folder)), \
                patch.object(rules, "_DEPRECATED"), patch.object(rules, "_REMOTE"), \
                patch.object(rules, "_REMOTE_EXPIRES"), \
                patch.object(rules.link_rules, "fetch_archive", return_value=archive.getvalue()):
            rules._write_rule(rules.rule_path("old"), rule)
            item = rules.rule_list(remote=True, refresh=True)["items"][0]
            self.assertTrue(item["installed"] and item["deprecated"])
            self.assertEqual(rules.installed_rule("old"), rule)
            self.assertNotIn("old", rules.remote_rules())
