package com.animehandbook.mobile;

import android.app.DownloadManager;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.File;

public class PcVideosActivity extends PcLibraryActivity {
  @Override String libraryName() { return "视频库"; }

  @Override void configure(WebView view) {
    view.addJavascriptInterface(new Bridge(), "AndroidVideos");
  }

  private void showDownloadMessage(String message, int length) {
    runOnUiThread(() -> Toast.makeText(this, message, length).show());
  }

  /** 页面上的「下载」按钮调这里。 */
  class Bridge {
    /** 已经下到手机的片段名字，页面用它把按钮标成「已下载」，免得重复下 200MB。 */
    @JavascriptInterface
    public String downloadedNames() {
      org.json.JSONArray names = new org.json.JSONArray();
      try {
        File dir = new File(getExternalFilesDir(Environment.DIRECTORY_MOVIES), "pc");
        File[] files = dir.listFiles();
        if (files != null) {
          for (File file : files) {
            if (file != null && file.isFile() && file.length() > 0) names.put(file.getName());
          }
        }
      } catch (Exception ignored) {
      }
      return names.toString();
    }

    @JavascriptInterface
    public boolean download(String url, String name) {
      try {
        Uri source = Uri.parse(url);
        if (!isLibraryAddress(source)) return false;
        String safe = name == null || name.trim().isEmpty() ? "video.mp4" : name.trim();
        for (String bad : new String[]{"\\", "/", ":", "*", "?", "\"", "<", ">", "|"}) {
          safe = safe.replace(bad, "_");
        }
        if (safe.equals(".") || safe.equals("..")) safe = "video.mp4";
        DownloadManager.Request request = new DownloadManager.Request(source);
        request.setTitle(safe);
        request.setDescription("来自电脑视频库");
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        // 应用私有目录：其它应用/相册看不到，只在手账里能取到。
        request.setDestinationInExternalFilesDir(
            PcVideosActivity.this, Environment.DIRECTORY_MOVIES, "pc/" + safe);
        request.setAllowedOverMetered(true);
        request.setAllowedOverRoaming(false);
        DownloadManager manager =
            (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return false;
        manager.enqueue(request);
        showDownloadMessage("已开始下载：" + safe, Toast.LENGTH_SHORT);
        return true;
      } catch (Exception error) {
        showDownloadMessage("下载没有开始：" + error.getMessage(), Toast.LENGTH_LONG);
        return false;
      }
    }
  }
}
