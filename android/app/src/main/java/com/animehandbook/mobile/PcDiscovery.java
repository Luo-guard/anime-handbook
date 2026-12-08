package com.animehandbook.mobile;

import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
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
  private static final long DEADLINE_MS = 3500;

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

  private static String parse(String raw, InetAddress from) {
    try {
      JSONObject data = new JSONObject(raw);
      if (!"anime-handbook".equals(data.optString("app"))) return "";
      JSONObject urls = data.optJSONObject("urls");
      if (urls == null) return "";
      // 同一个局域网优先用 LAN；其次 Tailscale；最后公网。
      for (String kind : new String[]{"lan", "tailscale", "funnel"}) {
        String url = urls.optString(kind, "");
        if (url.isEmpty()) continue;
        JSONObject result = new JSONObject();
        result.put("url", url);
        result.put("name", data.optString("name", "电脑"));
        result.put("source", kind);
        // 广播是从哪台机器来的，一并带上，方便排查「找到的不是我这台」。
        result.put("from", from == null ? "" : from.getHostAddress());
        return result.toString();
      }
    } catch (Exception ignored) {
    }
    return "";
  }
}
