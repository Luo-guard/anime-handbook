import os
import ssl
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from handbook import offline_config, playback_network as network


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
