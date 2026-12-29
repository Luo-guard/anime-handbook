package com.animehandbook.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/** Common loading and recovery UI for the two PC library pages. */
abstract class PcLibraryActivity extends Activity {
  private WebView web;
  private LinearLayout overlay;
  private ProgressBar spinner;
  private TextView message;
  private Button retry;
  private boolean connecting;
  private final Runnable timeout = () -> fail("连接超时，请确认电脑和手机网络互通，或返回设置重新查找电脑。");
  private Uri libraryUri;

  abstract String libraryName();
  void configure(WebView view) {}

  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    String url = getIntent().getStringExtra("url");
    libraryUri = Uri.parse(url == null ? "" : url);
    FrameLayout root = new FrameLayout(this);
    web = new WebView(this);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setLoadWithOverviewMode(true);
    web.getSettings().setUseWideViewPort(true);
    web.getSettings().setAllowFileAccess(false);
    web.setBackgroundColor(Color.parseColor("#f6f7f3"));
    configure(web);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return !isLibraryAddress(request.getUrl());
      }
      @Override public void onPageCommitVisible(WebView view, String url) {
        if (!connecting || !isLibraryAddress(Uri.parse(url))) return;
        connecting = false;
        web.removeCallbacks(timeout);
        overlay.setVisibility(View.GONE);
      }
      @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) fail("连接失败，请确认电脑的手机查看功能已开启，或返回设置重新查找电脑。");
      }
      @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (!request.isForMainFrame()) return;
        int code = response.getStatusCode();
        fail(code == 403 || code == 404 ? "链接已失效，请返回设置重新查找电脑。" : "电脑暂时无法响应（" + code + "）");
      }
    });
    root.addView(web);
    overlay = new LinearLayout(this);
    overlay.setBackgroundColor(Color.parseColor("#f6f7f3"));
    overlay.setOrientation(LinearLayout.VERTICAL);
    overlay.setGravity(Gravity.CENTER);
    overlay.setClickable(true);
    int pad = (int) (24 * getResources().getDisplayMetrics().density);
    overlay.setPadding(pad,pad,pad,pad);
    spinner = new ProgressBar(this);
    message = new TextView(this);
    message.setTextSize(16);
    message.setGravity(Gravity.CENTER);
    message.setTextColor(Color.parseColor("#243c38"));
    message.setPadding(0,pad,0,pad);
    retry = new Button(this);
    retry.setText("重新连接");
    retry.setOnClickListener(v -> recreate());
    Button back = new Button(this);
    back.setText("返回设置");
    back.setOnClickListener(v -> finish());
    overlay.addView(spinner);
    overlay.addView(message);
    overlay.addView(retry);
    overlay.addView(back);
    root.addView(overlay, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    MainActivity.applySystemInsets(root);
    setContentView(root);
    connecting = true;
    retry.setVisibility(View.GONE);
    message.setText("正在连接电脑" + libraryName() + "…");
    if (!isLibraryAddress(libraryUri)) {
      fail("地址无效，请返回设置重新查找电脑。");
      return;
    }
    web.postDelayed(timeout, 10000);
    web.loadUrl(url);
  }

  final boolean isLibraryAddress(Uri uri) {
    String scheme = libraryUri.getScheme(), host = libraryUri.getHost();
    return ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) && host != null
        && scheme.equalsIgnoreCase(uri.getScheme()) && host.equalsIgnoreCase(uri.getHost())
        && libraryUri.getPort() == uri.getPort();
  }

  private void fail(String text) {
    if (!connecting) return;
    connecting = false;
    web.removeCallbacks(timeout);
    web.stopLoading();
    spinner.setVisibility(View.GONE);
    message.setText(text);
    retry.setVisibility(View.VISIBLE);
  }

  @Override public void onBackPressed() {
    if (overlay.getVisibility() == View.GONE && web.canGoBack()) web.goBack();
    else super.onBackPressed();
  }

  @Override protected void onDestroy() {
    connecting = false;
    web.removeCallbacks(timeout);
    ((ViewGroup)web.getParent()).removeView(web);
    web.destroy();
    super.onDestroy();
  }
}
