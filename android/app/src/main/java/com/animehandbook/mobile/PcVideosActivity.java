package com.animehandbook.mobile;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;

/**
 * 电脑视频库：只看封面和集数，点下载把文件存进应用私有目录。
 *
 * 和图片库一样单独一个 Activity，避免把主界面整页卸载；这里不做在线播放
 * （电脑上的视频不在这里拖进度），下载交给系统的 DownloadManager：
 * 通知栏有进度、锁屏也继续、断了能续传，比自己在应用里写线程稳。
 */
public class PcVideosActivity extends Activity {
  private WebView web;
  private Uri libraryUri;

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    String url = getIntent().getStringExtra("url");
    if (url == null) url = "";
    libraryUri = Uri.parse(url);

    FrameLayout root = new FrameLayout(this);
    root.setBackgroundColor(Color.parseColor("#f6f7f3"));

    web = new WebView(this);
    ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
    bar.setMax(100);
    bar.setVisibility(View.GONE);

    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setLoadWithOverviewMode(true);
    settings.setUseWideViewPort(true);
    web.setBackgroundColor(Color.parseColor("#f6f7f3"));
    web.addJavascriptInterface(new Bridge(), "AndroidVideos");
    web.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return !isLibraryAddress(request.getUrl());
      }

      @Override
      public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) showError(String.valueOf(error.getDescription()));
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public void onProgressChanged(WebView view, int progress) {
        bar.setProgress(progress);
        bar.setVisibility(progress >= 100 ? View.GONE : View.VISIBLE);
      }
    });

    root.addView(web, new FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    root.addView(bar, new FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, 6));
    MainActivity.applySystemInsets(root);
    setContentView(root);

    if (url.isEmpty()) {
      showError("还没有设置电脑地址，请回到「设置 › 电脑内容」粘贴链接");
    } else {
      web.loadUrl(url);
    }
  }

  private boolean isLibraryAddress(Uri uri) {
    String scheme = libraryUri.getScheme();
    String host = libraryUri.getHost();
    if ((!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) || host == null)
      return false;
    return scheme.equalsIgnoreCase(uri.getScheme()) && host.equalsIgnoreCase(uri.getHost())
        && libraryUri.getPort() == uri.getPort();
  }

  private void showDownloadMessage(String message, int length) {
    runOnUiThread(() -> Toast.makeText(this, message, length).show());
  }

  private void showError(String reason) {
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(48, 160, 48, 48);
    TextView title = new TextView(this);
    title.setText("连不上电脑上的视频库");
    title.setTextSize(19);
    title.setTextColor(Color.parseColor("#1d2a24"));
    TextView detail = new TextView(this);
    detail.setText("检查：手机和电脑在不在同一个 Wi-Fi；电脑上的「手机查看」是不是开着；地址有没有粘全。\n\n" + reason);
    detail.setTextSize(14);
    detail.setTextColor(Color.parseColor("#6f7a73"));
    detail.setPadding(0, 16, 0, 0);
    box.addView(title);
    box.addView(detail);
    setContentView(box);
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

  @Override
  public void onBackPressed() {
    if (web != null && web.canGoBack()) {
      web.goBack();
      return;
    }
    super.onBackPressed();
  }

  @Override
  protected void onDestroy() {
    if (web != null) {
      web.destroy();
      web = null;
    }
    super.onDestroy();
  }
}
