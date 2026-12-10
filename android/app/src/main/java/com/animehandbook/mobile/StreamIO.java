package com.animehandbook.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

final class StreamIO {
  private StreamIO() {}

  static byte[] read(InputStream input, int limit) throws IOException {
    ByteArrayOutputStream result = new ByteArrayOutputStream();
    byte[] buffer = new byte[8192];
    for (int count; (count = input.read(buffer)) != -1; ) {
      if (count > limit - result.size()) throw new IOException("读取内容超过大小限制");
      result.write(buffer, 0, count);
    }
    return result.toByteArray();
  }

  static String readText(InputStream input, int limit) throws IOException {
    if (input == null) return "";
    try (InputStream stream = input) {
      return new String(read(stream, limit), StandardCharsets.UTF_8);
    }
  }
}
