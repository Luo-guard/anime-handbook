package com.animehandbook.mobile;

import static org.junit.Assert.*;
import java.io.ByteArrayOutputStream;
import java.util.zip.Deflater;
import java.util.zip.DeflaterOutputStream;
import org.junit.Test;

public class VideoDanmakuTest {
  @Test public void selectsOnlyRequestedEpisode() throws Exception {
    VideoDanmaku.Source mock = (url, ref, form) -> {
      assertNull(form);
      if (url.endsWith("?ep_id=75")) return "{\"result\":{\"episodes\":[{\"id\":66,\"cid\":1},{\"id\":75,\"cid\":2}]}}";
      if (url.endsWith("?bvid=BV1234567890")) return "{\"data\":{\"pages\":[{\"page\":1,\"cid\":1},{\"page\":2,\"cid\":2}]}}";
      assertTrue(url.matches("https://comment\\.bilibili\\.com/[12]\\.xml"));
      return "<i>" + url.substring(url.length()-5, url.length()-4) + "</i>";
    };
    assertEquals("<i>1</i>", VideoDanmaku.fetch("BV1234567890", mock));
    assertEquals("<i>2</i>", VideoDanmaku.fetch("https://www.bilibili.com/video/BV1234567890/?p=2&extra=1", mock));
    assertEquals("<i>2</i>", VideoDanmaku.fetch("https://www.bilibili.com/bangumi/play/ep75", mock));
    assertThrows(java.io.IOException.class, () -> VideoDanmaku.fetch("https://www.bilibili.com/video/BV1234567890?p=3", mock));
  }

  @Test public void gamerPostsOnlySn() throws Exception {
    assertEquals("[]", VideoDanmaku.fetch("https://ani.gamer.com.tw/animeVideo.php?extra=x&sn=53", (url, ref, form) -> {
      assertEquals("https://ani.gamer.com.tw/ajax/danmuGet.php", url);
      assertEquals("https://ani.gamer.com.tw/animeVideo.php?sn=53", ref);
      assertEquals("sn=53", form);
      return "[]";
    }));
  }

  @Test public void rejectsInvalidLinksBeforeNetwork() {
    for (String link : new String[]{"https://www.bilibili.com/bangumi/play/ss123",
        "https://ani.gamer.com.tw/animeVideo.php?sn=12&sn=23", "https://www.bilibili.com.example/video/BV1234567890",
        "https://www.bilibili.com/video/BV1234567890?p=0", "http://localhost/"}) {
      assertThrows(IllegalArgumentException.class, () -> VideoDanmaku.fetch(link, (u,r,f) -> { throw new AssertionError(); }));
    }
  }

  @Test public void decodesBothDeflateFormats() throws Exception {
    for (boolean raw : new boolean[]{false,true}) {
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      Deflater def = new Deflater(6, raw);
      try (DeflaterOutputStream out = new DeflaterOutputStream(bytes, def)) { out.write(42); }
      finally { def.end(); }
      assertArrayEquals(new byte[]{42}, VideoDanmaku.inflate(bytes.toByteArray(), raw));
    }
  }
}
