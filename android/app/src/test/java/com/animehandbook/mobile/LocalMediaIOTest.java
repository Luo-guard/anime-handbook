package com.animehandbook.mobile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

public class LocalMediaIOTest {
  @Test public void rangeSupportsSuffixAndOpenEndedSeeks() {
    assertArrayEquals(new long[] {90, 99}, LocalMediaServer.parseRange("bytes=-10", 100));
    assertArrayEquals(new long[] {25, 99}, LocalMediaServer.parseRange("bytes=25-", 100));
    assertArrayEquals(new long[] {25, 99}, LocalMediaServer.parseRange("bytes=25-200", 100));
    assertArrayEquals(new long[] {0, -1}, LocalMediaServer.parseRange(null, -1));
    assertNull(LocalMediaServer.parseRange("bytes=100-", 100));
    assertNull(LocalMediaServer.parseRange("bytes=-0", 100));
    assertNull(LocalMediaServer.parseRange("bytes=15-2", 100));
  }

  @Test public void readTextChecksByteLimitAndDecodesUtf8() throws IOException {
    byte[] bytes = "手账".getBytes(StandardCharsets.UTF_8);
    assertEquals("手账", StreamIO.readText(new ByteArrayInputStream(bytes), bytes.length));
    assertThrows(IOException.class,
        () -> StreamIO.readText(new ByteArrayInputStream(bytes), bytes.length - 1));
  }

  @Test public void downloadNamesSeparateSpecialsAndFractionalEpisodes() {
    assertEquals("01", MediaDownloader.episodeFileLabel("第 1 集", "01", 0));
    assertEquals("SP 01", MediaDownloader.episodeFileLabel("01", "bgm:22", 1));
    assertEquals("OP 01", MediaDownloader.episodeFileLabel("OP 1", "bgm:23", 2));
    assertEquals("01.5", MediaDownloader.episodeFileLabel("第 1.5 集", "bgm:24", 0));
    assertEquals("OVA 01", MediaDownloader.episodeFileLabel("OVA 1", "OVA 1", 0));
  }
}
