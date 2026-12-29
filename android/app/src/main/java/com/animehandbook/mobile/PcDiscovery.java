package com.animehandbook.mobile;

import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;

/**
 * 局域网里找电脑：电脑每 3 秒广播一次自己的地址和口令。
 *
 * 不做网段扫描（慢、吵、容易被路由器当攻击），只听广播；
 * 找不到就返回空，让用户手填——不在同一个 Wi-Fi 时本来也广播不到。
 */
final class PcDiscovery {
  private static final int PORT = 43130;
  private static final long DEADLINE_MS = 4200;

  private PcDiscovery() {}

  /** 返回 {"url": "...", "name": "...", "source": "lan|tailscale|funnel"}；找不到返回空串。 */
  static String discover() {
    long deadline = System.currentTimeMillis() + DEADLINE_MS;
    try (DatagramSocket socket = new DatagramSocket(PORT)) {
      socket.setBroadcast(true);
      socket.setSoTimeout(600);
      byte[] buffer = new byte[4096];
      while (System.currentTimeMillis() < deadline) {
        DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
        try {
          socket.receive(packet);
        } catch (SocketTimeoutException tick) {
          continue;
        }
        String raw = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
        String parsed = parse(raw, packet.getAddress());
        if (!parsed.isEmpty()) return parsed;
      }
    } catch (Exception ignored) {
      // 端口占用、没网：都当成「没找到」
    }
    return "";
  }

  // A broadcast can outlive its HTTP listener (DHCP, sleep, VPN changes).
  // Only accept a valid response from the paired service. Never follow redirects.
  static boolean reachable(URI base) {
    HttpURLConnection connection = null;
    try {
      connection = (HttpURLConnection) base.resolve("api/sync-status").toURL().openConnection();
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setConnectTimeout(1100);
      connection.setReadTimeout(1200);
      if (connection.getResponseCode() != 200) return false;
      JSONObject data = new JSONObject(StreamIO.readText(connection.getInputStream(), 65536));
      return data.optBoolean("ok") && data.optJSONObject("status") != null;
    } catch (Exception ignored) {
      return false;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  static String parse(String raw, InetAddress from) {
    try {
      JSONObject data = new JSONObject(raw);
      if (!"anime-handbook".equals(data.optString("app")) || "off".equals(data.optString("mode"))) return "";
      JSONObject urls = data.optJSONObject("urls");
      String token = data.optString("token");
      if (urls == null || from == null || !token.matches("[a-zA-Z0-9_-]+")) return "";
      for (String kind : new String[]{"lan", "tailscale", "funnel"}) {
        URI base;
        try { base = URI.create(urls.optString(kind, "")); }
        catch (IllegalArgumentException invalid) { continue; }
        String host = base.getHost();
        if (host == null || base.getUserInfo() != null || base.getRawQuery() != null ||
            base.getFragment() != null || !("/"+token+"/").equals(base.getRawPath())) continue;
        if ("funnel".equals(kind)) {
          if (!"https".equals(base.getScheme()) || !host.endsWith(".ts.net")) continue;
        } else {
          if (!"http".equals(base.getScheme()) || base.getPort() <= 0) continue;
          if ("lan".equals(kind) && !host.equals(from.getHostAddress())) continue;
          if ("tailscale".equals(kind) && !host.matches("100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9]+\\.[0-9]+")) continue;
        }
        if (!reachable(base)) continue;
        return new JSONObject().put("url", base.toString())
            .put("name", data.optString("name", "电脑")).put("source", kind).toString();
      }
    } catch (Exception ignored) {
      // Ignore malformed or unrelated datagrams.
    }
    return "";
  }
}
