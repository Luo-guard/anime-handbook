package com.animehandbook.mobile;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 回环媒体服务：把离线媒体（SAF 授权的 content:// 文件、App 自己下载到媒体目录的文件、
 * 以及下载得到的 HLS 分片目录）以 http://127.0.0.1:<port>/m/<token>[/<文件>] 交给播放器。
 *
 * - 只绑定 127.0.0.1，外部设备连不上；
 * - token 只在扫描/下载时登记，不能枚举目录之外的内容；
 * - 支持 Range/206，拖动进度条才能工作；
 * - HLS 用 /m/<token>/playlist.m3u8 及其相对分片名访问。
 */
final class LocalMediaServer implements Runnable {
  private final ContentResolver resolver;
  private final Map<String, Entry> entries = new ConcurrentHashMap<>();
  private final java.util.Set<Socket> clients = ConcurrentHashMap.newKeySet();
  private final ThreadPoolExecutor workers = new ThreadPoolExecutor(
      4, 4, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(12),
      new ThreadPoolExecutor.AbortPolicy());
  private ServerSocket socket;
  private volatile boolean closed;
  private volatile int port;

  LocalMediaServer(Context context) { this.resolver = context.getContentResolver(); }

  static final class Entry {
    final Uri uri;
    final File file;
    final File dir;
    final String mime;
    Entry(Uri uri, File file, File dir, String mime) {
      this.uri = uri; this.file = file; this.dir = dir; this.mime = mime;
    }
  }

  synchronized void start() {
    if (socket != null || closed) return;
    for (int candidate = 43131; candidate < 43141 && socket == null; candidate++) {
      try {
        socket = new ServerSocket(candidate, 16, InetAddress.getByName("127.0.0.1"));
        port = candidate;
      } catch (Exception busy) { /* 端口被占就换下一个 */ }
    }
    if (socket == null) return;
    Thread thread = new Thread(this, "local-media");
    thread.setDaemon(true);
    thread.start();
  }

  int port() { return port; }

  /** 登记 SAF 文件，返回播放 token；文件打不开（已被移动/删除）时返回 null。 */
  String register(Uri uri, String mime) {
    try (ParcelFileDescriptor probe = resolver.openFileDescriptor(uri, "r")) {
      if (probe == null) return null;
    } catch (Exception unreadable) {
      return null;
    }
    return put(new Entry(uri, null, null, mime));
  }

  /** 登记 App 自己下载的普通文件。 */
  String registerFile(File file, String mime) {
    if (file == null || !file.isFile() || file.length() <= 0) return null;
    return put(new Entry(null, file, null, mime));
  }

  /** 登记下载好的 HLS 分片目录（内含 playlist.m3u8 与分片）。 */
  String registerDir(File dir) {
    if (dir == null || !dir.isDirectory()) return null;
    File playlist = new File(dir, "playlist.m3u8");
    if (!playlist.isFile() || playlist.length() <= 0) return null;
    return put(new Entry(null, null, dir, "application/vnd.apple.mpegurl"));
  }

  private String put(Entry entry) {
    if (closed) return null;
    String token = java.util.UUID.randomUUID().toString();
    entries.put(token, entry);
    return token;
  }

  void clear() { entries.clear(); }

  synchronized void close() {
    closed = true;
    port = 0;
    if (socket != null) try { socket.close(); } catch (java.io.IOException ignored) { }
    for (Socket client : clients) closeClient(client);
    workers.shutdownNow();
    clients.clear();
    entries.clear();
  }

  private void closeClient(Socket client) {
    try { client.close(); } catch (java.io.IOException ignored) { }
    clients.remove(client);
  }

  @Override public void run() {
    while (!closed) {
      try {
        Socket client = socket.accept();
        clients.add(client);
        try {
          workers.execute(() -> {
            try { serve(client); }
            finally { closeClient(client); }
          });
        } catch (java.util.concurrent.RejectedExecutionException busy) {
          respond(client, 503, "Service Unavailable");
          closeClient(client);
        }
      } catch (java.io.IOException stopped) { return; }
    }
  }

  private void serve(Socket client) {
    try {
      client.setSoTimeout(10000);
      java.io.BufferedReader reader = new java.io.BufferedReader(
        new java.io.InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII));
      String requestLine = reader.readLine();
      if (requestLine == null || !(requestLine.startsWith("GET ") || requestLine.startsWith("HEAD "))) return;
      boolean headOnly = requestLine.startsWith("HEAD");
      String path = requestLine.split(" ")[1];
      Map<String, String> headers = new HashMap<>();
      while ((requestLine = reader.readLine()) != null && !requestLine.isEmpty()) {
        int c = requestLine.indexOf(':');
        if (c > 0) headers.put(requestLine.substring(0, c).trim().toLowerCase(), requestLine.substring(c + 1).trim());
      }

      if (!path.startsWith("/m/")) { respond(client, 404, "Not Found"); return; }
      String rest = path.substring(3);
      int query = rest.indexOf('?');
      if (query >= 0) rest = rest.substring(0, query);
      String token = rest, name = "";
      int slash = rest.indexOf('/');
      if (slash >= 0) { token = rest.substring(0, slash); name = rest.substring(slash + 1); }

      Entry entry = entries.get(token);
      if (entry == null) { respond(client, 404, "Not Found"); return; }

      OutputStream out = client.getOutputStream();
      String mime = entry.mime;

      if (entry.dir != null) {
        // HLS：token 后面跟文件名，必须在目录内
        if (name.isEmpty()) name = "playlist.m3u8";
        if (name.contains("..") || name.startsWith("/")) { respond(client, 404, "Not Found"); return; }
        File target = new File(entry.dir, name);
        if (!target.isFile()) { respond(client, 404, "Not Found"); return; }
        mime = guessMime(name);
        streamFile(client, out, target, mime, headers, headOnly);
        return;
      }

      String requestedRange = headers.get("range");
      if (entry.file != null) {
        streamFile(client, out, entry.file, mime, headers, headOnly);
        return;
      }
      ParcelFileDescriptor pfd = resolver.openFileDescriptor(entry.uri, "r");
      if (pfd == null) { respond(client, 404, "Not Found"); return; }
      long size = pfd.getStatSize();
      try (FileInputStream input = new ParcelFileDescriptor.AutoCloseInputStream(pfd)) {
        long[] range = parseRange(requestedRange, size);
        if (range == null) { respond(client, 416, "Range Not Satisfiable"); return; }
        writeHeaders(out, range, size, mime, requestedRange != null);
        if (headOnly) return;
        if (range[0] > 0) input.getChannel().position(range[0]);
        byte[] buffer = new byte[64 * 1024];
        long remaining = size < 0 ? Long.MAX_VALUE : range[1] - range[0] + 1;
        while (remaining > 0) {
          int n = input.read(buffer, 0, (int) Math.min(buffer.length, remaining));
          if (n < 0) break;
          out.write(buffer, 0, n);
          remaining -= n;
        }
        out.flush();
      }
    } catch (Exception broken) {
      // The client can cancel a read while seeking.
    }
  }

  private void streamFile(Socket client, OutputStream out, File target, String mime,
                          Map<String, String> headers, boolean headOnly) throws Exception {
    long size = target.length();
    long[] range = parseRange(headers.get("range"), size);
    if (range == null) { respond(client, 416, "Range Not Satisfiable"); return; }
    writeHeaders(out, range, size, mime, headers.containsKey("range"));
    if (headOnly) return;
    try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
      raf.seek(range[0]);
      byte[] buffer = new byte[64 * 1024];
      long remaining = range[1] - range[0] + 1;
      while (remaining > 0) {
        int n = raf.read(buffer, 0, (int) Math.min(buffer.length, remaining));
        if (n < 0) break;
        out.write(buffer, 0, n);
        remaining -= n;
      }
      out.flush();
    }
  }

  static long[] parseRange(String header, long size) {
    if (header == null) return new long[] {0, size < 0 ? -1 : size - 1};
    java.util.regex.Matcher range = java.util.regex.Pattern.compile("bytes=([0-9]*)-([0-9]*)",
        java.util.regex.Pattern.CASE_INSENSITIVE).matcher(header);
    if (size <= 0 || !range.matches()) return null;
    try {
      if (range.group(1).isEmpty()) {
        long suffix = Long.parseLong(range.group(2));
        return suffix == 0 ? null : new long[] {Math.max(0, size - suffix), size - 1};
      }
      long start = Long.parseLong(range.group(1));
      long end = range.group(2).isEmpty() ? size - 1 : Math.min(size - 1, Long.parseLong(range.group(2)));
      return start > end ? null : new long[] {start, end};
    } catch (NumberFormatException invalid) { return null; }
  }

  private static void writeHeaders(OutputStream out, long[] range, long size, String mime, boolean partial) throws Exception {
    StringBuilder head = new StringBuilder();
    head.append(partial ? "HTTP/1.1 206 Partial Content" : "HTTP/1.1 200 OK").append("\r\n");
    head.append("Content-Type: ").append(mime == null ? "application/octet-stream" : mime).append("\r\n");
    if (size >= 0) {
      head.append("Content-Length: ").append(range[1] - range[0] + 1).append("\r\n");
      head.append("Accept-Ranges: bytes\r\n");
    }
    head.append("Access-Control-Allow-Origin: *\r\n");
    head.append("Cache-Control: no-store\r\n");
    if (partial) head.append("Content-Range: bytes ").append(range[0]).append('-').append(range[1]).append('/').append(size).append("\r\n");
    head.append("Connection: close\r\n\r\n");
    out.write(head.toString().getBytes(StandardCharsets.US_ASCII));
    out.flush();
  }

  private static String guessMime(String name) {
    String lower = name.toLowerCase(java.util.Locale.ROOT);
    if (lower.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
    if (lower.endsWith(".m4s") || lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
    if (lower.endsWith(".webm")) return "video/webm";
    if (lower.endsWith(".mkv")) return "video/x-matroska";
    if (lower.endsWith(".ts")) return "video/mp2t";
    if (lower.endsWith(".key")) return "application/octet-stream";
    return "application/octet-stream";
  }

  private void respond(Socket client, int code, String text) {
    try {
      OutputStream out = client.getOutputStream();
      String head = "HTTP/1.1 " + code + " " + text + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      out.write(head.getBytes(StandardCharsets.US_ASCII));
      out.flush();
    } catch (Exception ignored) { }
  }
}
