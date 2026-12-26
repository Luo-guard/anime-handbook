package com.animehandbook.mobile;

import java.io.*;
import java.net.*;
import java.util.regex.*;
import java.util.zip.*;
import org.json.*;

/** Fetch public comments using only validated episode identifiers. */
final class VideoDanmaku {
  interface Source {
    String read(String url, String referer, String form) throws Exception;
  }

  private static final String BILI = "https://www.bilibili.com/";
  private static final String GAMER = "https://ani.gamer.com.tw/";
  private static final int LIMIT = 8 * 1024 * 1024;

  static String fetch(String value, Source source) throws Exception {
    String link = value.trim();
    if (link.matches("BV[A-Za-z0-9]{10}")) link = BILI + "video/" + link;
    URI uri;
    try { uri = new URI(link); }
    catch (URISyntaxException e) { throw new IllegalArgumentException("请粘贴完整单集链接或 BV 号"); }
    String host = uri.getRawAuthority();
    if (link.length() > 2048 || !"https".equals(uri.getScheme()) || host == null)
      throw new IllegalArgumentException("请使用 HTTPS 单集链接或 BV 号");
    String path = uri.getRawPath();
    if ("ani.gamer.com.tw".equals(host) && "/animeVideo.php".equals(path)) {
      String sn = number(uri, "sn", null);
      String rows = source.read(GAMER + "ajax/danmuGet.php", GAMER + "animeVideo.php?sn=" + sn, "sn=" + sn);
      if (!rows.startsWith("[")) throw new IOException("动画疯未返回弹幕，可导入 JSON 文件");
      new JSONArray(rows);
      return rows;
    }
    if (!host.matches("(?:(?:www|m)\\.)?bilibili\\.com"))
      throw new IllegalArgumentException("仅支持 B 站或动画疯单集播放链接");
    Matcher ep = Pattern.compile("/bangumi/play/ep([1-9][0-9]{0,11})/?").matcher(path);
    Matcher bv = Pattern.compile("/video/(BV[A-Za-z0-9]{10})/?").matcher(path);
    String cid;
    if (ep.matches()) {
      String id = ep.group(1);
      JSONObject data = new JSONObject(source.read("https://api.bilibili.com/pgc/view/web/season?ep_id=" + id, BILI, null));
      cid = find(data.optJSONObject("result"), "episodes", "id", id);
    } else if (bv.matches()) {
      String part = number(uri, "p", "1");
      JSONObject data = new JSONObject(source.read("https://api.bilibili.com/x/web-interface/view?bvid=" + bv.group(1), BILI, null));
      cid = find(data.optJSONObject("data"), "pages", "page", part);
    } else throw new IllegalArgumentException("请打开具体一集并复制 ep 或 BV 链接，整季和短链接暂不支持");
    String xml = source.read("https://comment.bilibili.com/" + cid + ".xml", BILI, null);
    if (!xml.contains("<i>") || !xml.contains("</i>")) throw new IOException("B 站未返回完整的弹幕列表");
    return xml;
  }

  private static String number(URI uri, String key, String fallback) {
    String value = null;
    if (uri.getRawQuery() != null) for (String part : uri.getRawQuery().split("&")) {
      if (part.startsWith(key + "=")) {
        if (value != null) throw new IllegalArgumentException("链接中有重复的分集编号");
        value = part.substring(key.length() + 1);
      }
    }
    if (value == null) value = fallback;
    if (value == null || !value.matches("[1-9][0-9]{0,11}")) throw new IllegalArgumentException("分集编号无效");
    return value;
  }

  private static String find(JSONObject data, String list, String key, String id) throws IOException {
    JSONArray rows = data == null ? null : data.optJSONArray(list);
    if (rows != null) for (int i = 0; i < rows.length(); i++) {
      JSONObject row = rows.optJSONObject(i);
      if (row != null && id.equals(row.optString(key)) && row.optString("cid").matches("[1-9][0-9]{0,18}"))
        return row.optString("cid");
    }
    throw new IOException("B 站未返回指定分集，请检查链接或稍后再试");
  }

  static String request(String url, String referer, String form) throws IOException {
    HttpURLConnection c = (HttpURLConnection)new URL(url).openConnection();
    try {
      c.setInstanceFollowRedirects(false);
      c.setConnectTimeout(5000);
      c.setReadTimeout(9000);
      c.setRequestProperty("User-Agent", "Mozilla/5.0");
      c.setRequestProperty("Referer", referer);
      c.setRequestProperty("Accept-Encoding", "identity");
      if (form != null) {
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        try (OutputStream out = c.getOutputStream()) { out.write(form.getBytes("US-ASCII")); }
      }
      if (c.getResponseCode() != 200) throw new IOException("弹幕平台返回 HTTP " + c.getResponseCode());
      try (InputStream in = c.getInputStream()) {
        byte[] bytes = limited(in);
        if ("gzip".equalsIgnoreCase(c.getContentEncoding())) {
          try (InputStream decoded = new GZIPInputStream(new ByteArrayInputStream(bytes))) { bytes = limited(decoded); }
        } else if ("deflate".equalsIgnoreCase(c.getContentEncoding())) {
          try { bytes = inflate(bytes, false); }
          catch (ZipException e) { bytes = inflate(bytes, true); }
        }
        return new String(bytes, "UTF-8").replaceFirst("^\\uFEFF", "").trim();
      }
    } finally { c.disconnect(); }
  }

  static byte[] inflate(byte[] bytes, boolean raw) throws IOException {
    Inflater inflater = new Inflater(raw);
    try (InputStream in = new InflaterInputStream(new ByteArrayInputStream(bytes), inflater)) {
      return limited(in);
    } finally { inflater.end(); }
  }

  private static byte[] limited(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buffer = new byte[16384];
    for (int n; (n = in.read(buffer)) != -1;) {
      if (out.size() + n > LIMIT) throw new IOException("弹幕响应超过 8 MB");
      out.write(buffer, 0, n);
    }
    return out.toByteArray();
  }
}
