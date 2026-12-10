package com.animehandbook.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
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

/**
 * 电脑图片库：在应用内打开电脑上那个只读的截图页面。
 *
 * 单独一个 Activity，而不是让主 WebView 直接跳走——跳走会把播放器和当前页面整页卸载，
 * 回来就得重新加载。这个页面只读，坏了也不影响手账本身。
 */
public class PcGalleryActivity extends Activity {
  private WebView web;

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    String url = getIntent().getStringExtra("url");
    if (url == null) url = "";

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
    web.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri target = request.getUrl();
        // 页内链接留在应用里；点到外面去就交给系统浏览器。
        if (target != null && (target.getScheme().equals("http") || target.getScheme().equals("https"))) {
          return false;
        }
        return true;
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
      showError("还没有设置电脑地址，请回到「设置 › 电脑图片库」粘贴链接");
    } else {
      bar.setVisibility(View.VISIBLE);
      web.loadUrl(url);
    }
  }

  /** 打不开时给一句人话，而不是白屏。 */
  private void showError(String reason) {
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(48, 160, 48, 48);
    TextView title = new TextView(this);
    title.setText("连不上电脑上的图片库");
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
