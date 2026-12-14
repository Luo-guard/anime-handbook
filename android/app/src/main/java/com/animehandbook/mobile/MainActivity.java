package com.animehandbook.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {
  private WebView web;
  private MobilePlayerHost player;
  private File stateFile;
  private static final Object stateLock = new Object();
  private static long localRevision;
  private static String generation;
  private static android.database.sqlite.SQLiteDatabase watchJournal;
  private android.content.SharedPreferences prefs;
  private static final long AUTO_SYNC_INTERVAL_MS = 30L * 60L * 1000L;
  private static final int MAX_ACCOUNT_BYTES = 64 * 1024 * 1024;
  private final Handler autoSyncHandler = new Handler(Looper.getMainLooper());
  private final AtomicBoolean syncRunning = new AtomicBoolean(false);
  private final Runnable autoSyncTask = new Runnable() {
    @Override public void run() {
      if (!prefs.getBoolean("auto_sync", true)) return;
      triggerSync(false);
      autoSyncHandler.postDelayed(this, AUTO_SYNC_INTERVAL_MS);
    }
  };

  @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
  @Override public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    prefs = getSharedPreferences("webdav", MODE_PRIVATE);
    stateFile = new File(getFilesDir(), "account-state.json");
    synchronized(stateLock){
      if(watchJournal==null)watchJournal = openOrCreateDatabase("watch-changes.db", MODE_PRIVATE, null);
      watchJournal.execSQL("CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY, generation TEXT NOT NULL, patch TEXT NOT NULL)");
    }
    web = new WebView(this);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setAllowFileAccess(false);
    player = new MobilePlayerHost(this, web);
    CoverLoader covers = new CoverLoader(new File(getCacheDir(), "covers"));
    web.setWebViewClient(new WebViewClient() {
      @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (MobilePlayerHost.HOST.equals(request.getUrl().getHost())) return player.asset(request);
        if (!"covers.animehandbook.local".equals(request.getUrl().getHost())) return null;
        try {
          byte[] image = covers.load(request.getUrl().getQueryParameter("url"));
          String mime = java.net.URLConnection.guessContentTypeFromStream(new ByteArrayInputStream(image));
          return new WebResourceResponse(mime == null ? "image/webp" : mime, null, new ByteArrayInputStream(image));
        } catch (Exception error) {
          String placeholder = "<svg xmlns='http://www.w3.org/2000/svg' width='240' height='320'><rect width='240' height='320' fill='#ddd5ec'/><text x='120' y='160' text-anchor='middle' fill='#7052a4' font-size='16'>封面暂未加载</text></svg>";
          return new WebResourceResponse("image/svg+xml", "UTF-8", new ByteArrayInputStream(placeholder.getBytes(StandardCharsets.UTF_8)));
        }
      }
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return true;
      }
    });
    web.setWebChromeClient(player);
    web.addJavascriptInterface(new Bridge(), "AndroidHandbook");
    android.widget.FrameLayout root = new android.widget.FrameLayout(this);
    root.setBackgroundColor(android.graphics.Color.rgb(29, 24, 48));
    root.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
    applySystemInsets(root);
    setContentView(root);
    web.addJavascriptInterface(player.bridge(), "AndroidPlayer");
    web.loadUrl("https://" + MobilePlayerHost.HOST + "/index.html");
    restartAutoSync();
    if(android.os.Build.VERSION.SDK_INT>=33)getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
  }
  static void applySystemInsets(android.view.View root) {
    if (android.os.Build.VERSION.SDK_INT < 35) return;
    root.setOnApplyWindowInsetsListener((view, insets) -> {
      android.graphics.Insets padding = insets.getInsets(android.view.WindowInsets.Type.systemBars()
          | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
      view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
      return android.view.WindowInsets.CONSUMED;
    });
  }
  private void navigateBack(){web.evaluateJavascript("window.HandbookMobile ? window.HandbookMobile.handleBack() : false", result->{if(!"true".equals(result))moveTaskToBack(true);});}
  @Override public void onBackPressed(){navigateBack();}
  @Override protected void onPause(){web.evaluateJavascript("window.HandbookMobile && window.HandbookMobile.persistUi(); window.HandbookPlayer?.background(" + isInPictureInPictureMode() + ")",null);super.onPause();}

  @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
    super.onActivityResult(request, result, data);
    player.result(request, result, data);
  }

  @Override public void onPictureInPictureModeChanged(boolean active, android.content.res.Configuration configuration) {
    super.onPictureInPictureModeChanged(active, configuration);
    web.evaluateJavascript("window.HandbookPlayer?.pictureInPicture(" + active + ")", null);
  }


  @Override protected void onDestroy() {
    autoSyncHandler.removeCallbacks(autoSyncTask);
    player.close();
    super.onDestroy();
  }

  private void restartAutoSync() {
    autoSyncHandler.removeCallbacks(autoSyncTask);
    if (prefs.getBoolean("auto_sync", true)) autoSyncHandler.postDelayed(autoSyncTask, AUTO_SYNC_INTERVAL_MS);
  }

  private void triggerSync(boolean notify) { triggerSync(notify, ""); }
  private void triggerSync(boolean notify, String resolution) {
    if (!syncRunning.compareAndSet(false, true)) return;
    new Thread(() -> {
      try {
        JSONObject result = MainActivity.this.sync(resolution);
        String script = "window.HandbookMobile.completeSync(" + JSONObject.quote(result.toString()) + "," + (!notify ? "true" : "false") + ")";
        web.post(() -> web.evaluateJavascript(script, null));
      } catch(Exception error) {
        String value = "{\"error\":" + JSONObject.quote(error.getMessage() == null ? "同步失败" : error.getMessage()) + "}";
        String script = "window.HandbookMobile.completeSync(" + JSONObject.quote(value) + "," + (!notify ? "true" : "false") + ")";
        web.post(() -> web.evaluateJavascript(script, null));
      } finally {
        syncRunning.set(false);
      }
    }).start();
  }

  private String readState() { synchronized (stateLock) { return readStateLocked(); } }
  private String readStateLocked() {
    try {
      boolean exists=stateFile.isFile() || new File(stateFile.getPath()+".bak").isFile();
      String raw=exists ? StreamIO.readText(new android.util.AtomicFile(stateFile).openRead(), MAX_ACCOUNT_BYTES) : "{\"format\":1,\"exported_at\":\"\",\"tables\":{\"anime\":[],\"events\":[],\"settings\":[],\"custom_collections\":[],\"custom_collection_items\":[],\"ranking_boards\":[],\"ranking_templates\":[],\"ranking_tiers\":[],\"ranking_items\":[]}}";
      JSONObject snapshot=new JSONObject(raw);
      snapshot.getJSONObject("tables");
      String base=snapshot.optString("_local_generation","legacy");
      snapshot.remove("_local_generation");
      int count=0;
      try(android.database.Cursor cursor=watchJournal.rawQuery(
          "SELECT patch FROM changes WHERE generation=? ORDER BY seq",new String[]{base})){
        while(cursor.moveToNext()){
          WatchChange.apply(snapshot,new JSONObject(cursor.getString(0)));
          count++;
        }
      }
      String value=snapshot.toString();
      generation=base;
      if(count>=64){
        long revision=localRevision;
        try{writeStateLocked(value);localRevision=revision;}
        catch(IOException ignored){/* The committed changes can be read again. */}
      }
      return value;
    }catch(Exception error){throw new IllegalStateException("无法读取本机记录",error);}
  }

  private void writeStateLocked(String value) throws IOException {
    String next=java.util.UUID.randomUUID().toString();
    byte[] bytes;
    try{
      JSONObject snapshot=new JSONObject(value);
      snapshot.getJSONObject("tables");
      snapshot.put("_local_generation",next);
      bytes=snapshot.toString().getBytes(StandardCharsets.UTF_8);
    }catch(org.json.JSONException error){throw new IOException(error);}
    if(bytes.length>MAX_ACCOUNT_BYTES)throw new IOException("本机数据超过大小限制");
    android.util.AtomicFile file=new android.util.AtomicFile(stateFile);
    FileOutputStream out=null;
    try{
      out=file.startWrite();
      out.write(bytes);
      file.finishWrite(out);
    }catch(IOException error){if(out!=null)file.failWrite(out);throw error;}
    generation=next;
    localRevision++;
    // A crash between checkpoint and cleanup leaves old rows safely ignored.
    try{watchJournal.delete("changes","generation<>?",new String[]{next});}
    catch(android.database.SQLException ignored){}
  }
  // A network response may only replace the snapshot it started from.
  private boolean acceptRemote(String base, String incoming) throws Exception {
    synchronized (stateLock) {
      if (!digest(readStateLocked()).equals(digest(base))) return false;
      writeStateLocked(incoming);
      return true;
    }
  }
  private static String digest(String value) throws Exception { return AccountSync.digest(value); }
  private void rememberSync(String value, String etag) throws Exception {
    synchronized(stateLock){
      android.util.AtomicFile file=new android.util.AtomicFile(new File(getFilesDir(),"account-base.json"));
      FileOutputStream out=null;try{out=file.startWrite();out.write(value.getBytes(StandardCharsets.UTF_8));file.finishWrite(out);}catch(Exception e){if(out!=null)file.failWrite(out);throw e;}
      if(!prefs.edit().putString("last_hash",digest(value)).putString("last_etag",etag).commit())throw new IOException("无法保存同步状态");
    }
  }
  private String baseline() {
    synchronized (stateLock) {
      try {
        android.util.AtomicFile file = new android.util.AtomicFile(new File(getFilesDir(), "account-base.json"));
        return StreamIO.readText(file.openRead(), MAX_ACCOUNT_BYTES);
      } catch (IOException error) { return null; }
    }
  }
  private String endpoint(String part) {
    String base = prefs.getString("url", "https://dav.jianguoyun.com/dav/").replaceAll("/+$", "");
    return base + "/AnimeHandbook-v1/" + prefs.getString("account", "") + "/" + part;
  }
  private HttpURLConnection connection(String method, String part) throws Exception {
    // Some Android VPN/proxy apps publish a localhost system proxy.  WebDAV
    // requests can then be sent to a stale 127.0.0.1 port instead of Nutstore.
    // Nutstore is directly reachable, so sync deliberately bypasses that proxy.
    HttpURLConnection c = (HttpURLConnection)new URL(endpoint(part)).openConnection(Proxy.NO_PROXY);
    c.setRequestMethod(method); c.setConnectTimeout(20000); c.setReadTimeout(30000);
    String token = prefs.getString("username", "") + ":" + prefs.getString("password", "");
    c.setRequestProperty("Authorization", "Basic " + Base64.getEncoder().encodeToString(token.getBytes(StandardCharsets.UTF_8)));
    c.setRequestProperty("User-Agent", "AnimeHandbook Android/1.0");
    return c;
  }
  private AccountSync.Snapshot probeRemote() throws Exception {
    HttpURLConnection c=connection("HEAD","account.json");try{return new AccountSync.Snapshot(c.getResponseCode(),null,c.getHeaderField("ETag"),c.getHeaderField("Last-Modified"));}finally{c.disconnect();}
  }
  private AccountSync.Snapshot getRemote() throws Exception {
    HttpURLConnection c = connection("GET", "account.json");
    try {
      int code = c.getResponseCode();
      String value = code == 200 ? StreamIO.readText(c.getInputStream(), MAX_ACCOUNT_BYTES) : null;
      return new AccountSync.Snapshot(code, value, c.getHeaderField("ETag"), c.getHeaderField("Last-Modified"));
    } finally { c.disconnect(); }
  }
  private AccountSync.Snapshot sendDocument(JSONObject document, String header, String value) throws Exception {
    HttpURLConnection c=connection("PUT","account.json");
    try{
      c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json; charset=utf-8");
      c.setRequestProperty(header,value);
      try(OutputStream out=c.getOutputStream()){out.write(document.toString().getBytes(StandardCharsets.UTF_8));}
      int code = c.getResponseCode();
      return new AccountSync.Snapshot(code, null, c.getHeaderField("ETag"));
    }finally{c.disconnect();}
  }
  private AccountSync.Snapshot putRemote(String state, String etag, String modified, boolean missing) throws Exception {
    AccountSync.requireVersion(etag,modified,missing);
    // 坚果云的 ETag 不带引号，原样放进 If-Match 即可；只有弱校验器才退回按时间的 If-Unmodified-Since。
    boolean byVersion = !missing && AccountSync.usableVersion(etag);
    JSONObject document=new JSONObject().put("format",1).put("updated_at",java.time.OffsetDateTime.now().toString()).put("state",new JSONObject(state));
    String header = missing ? "If-None-Match" : byVersion ? "If-Match" : "If-Unmodified-Since";
    String value = missing ? "*" : byVersion ? etag : modified;
    AccountSync.Snapshot result = sendDocument(document, header, value);
    if(result.code==412)throw new IOException("云端刚有新修改，本次未覆盖，请稍后重新同步");
    if(result.code!=200&&result.code!=201&&result.code!=204)throw new IOException("上传云端失败（HTTP "+result.code+"）");
    // PUT 后再 HEAD 可能读到另一台设备的版本。缺 ETag 时留空，下次读取快照核对。
    return result;
  }
  private JSONObject sync(String resolution) throws Exception {
    if(prefs.getString("username","").isEmpty()||prefs.getString("password","").isEmpty()||prefs.getString("account","").length()<8)throw new IOException("请先填写坚果云账号、应用密码和云端账号标识");
    String accountScope=prefs.getString("url","")+"\n"+prefs.getString("username","")+"\n"+prefs.getString("account","");
    return AccountSync.run(new AccountSync.Store(){
      public String read(){return readState();}
      public String baseline(){return MainActivity.this.baseline();}
      public boolean accept(String base,String incoming)throws Exception{return acceptRemote(base,incoming);}
      public void checkpoint(String state,String etag)throws Exception{rememberSync(state,etag);}
    },new AccountSync.Remote(){
      public AccountSync.Snapshot probe()throws Exception{return probeRemote();}
      public AccountSync.Snapshot get()throws Exception{return getRemote();}
      public AccountSync.Snapshot put(String state,String etag,String modified,boolean missing)throws Exception{return putRemote(state,etag,modified,missing);}
    },prefs.getString("last_hash",""),prefs.getString("last_etag",""),resolution,accountScope);
  }
  class Bridge {
    @JavascriptInterface public String config() { try { JSONObject data = new JSONObject(); data.put("url", prefs.getString("url", "https://dav.jianguoyun.com/dav/")); data.put("username", prefs.getString("username", "")); data.put("account", prefs.getString("account", "")); data.put("passwordSet", !prefs.getString("password", "").isEmpty()); data.put("autoSync", prefs.getBoolean("auto_sync", true)); return data.toString(); } catch(Exception e) { return "{}"; } }
    @JavascriptInterface public String version() { try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception missing) { return ""; } }
    private long displayedRevision=-1;
    @JavascriptInterface public String state() {
      synchronized(stateLock){
        String result=readStateLocked();
        displayedRevision=localRevision;
        return result;
      }
    }
    @JavascriptInterface public boolean saveWatch(String raw) {
      synchronized(stateLock){
        if(displayedRevision!=localRevision || generation==null || raw==null || raw.length()>=128000)return false;
        try{
          WatchChange.validate(new JSONObject(raw));
          watchJournal.execSQL("INSERT INTO changes(generation,patch) VALUES(?,?)",new Object[]{generation,raw});
          displayedRevision=++localRevision;
          return true;
        }catch(Exception error){return false;}
      }
    }
    @JavascriptInterface public boolean saveSnapshot(String value) {
      synchronized(stateLock){
        if(displayedRevision!=localRevision)return false;
        try{
          writeStateLocked(value);
          displayedRevision=localRevision;
          return true;
        }catch(Exception error){return false;}
      }
    }
    @JavascriptInterface public boolean saveState(String value, String expected) {
      synchronized(stateLock){try{new JSONObject(value).getJSONObject("tables");if(expected==null||!digest(expected).equals(digest(readStateLocked())))return false;writeStateLocked(value);return true;}catch(Exception error){return false;}}
    }
    @JavascriptInterface public boolean saveConfig(String raw) {
      if(!syncRunning.compareAndSet(false,true))return false;
      try{
        JSONObject item=new JSONObject(raw);boolean changed=!item.optString("url").equals(prefs.getString("url",""))||!item.optString("account").equals(prefs.getString("account",""))||!item.optString("username").equals(prefs.getString("username",""));
        android.content.SharedPreferences.Editor edit=prefs.edit().putString("url",item.optString("url")).putString("username",item.optString("username")).putString("account",item.optString("account")).putBoolean("auto_sync",item.optBoolean("auto_sync",true));
        if(!item.optString("password").isEmpty())edit.putString("password",item.optString("password"));if(changed)edit.remove("last_hash").remove("last_etag");
        if(!edit.commit())return false;if(changed)new File(getFilesDir(),"account-base.json").delete();autoSyncHandler.post(()->restartAutoSync());return true;
      }catch(Exception e){return false;}finally{syncRunning.set(false);}
    }
    @JavascriptInterface public String uiState(){return getSharedPreferences("device-ui",MODE_PRIVATE).getString("state","{}");}
    @JavascriptInterface public void saveUiState(String value) {
      getSharedPreferences("device-ui", MODE_PRIVATE).edit().putString("state", value).apply();
    }

    @JavascriptInterface public void sync(String resolution) { triggerSync(true, resolution == null ? "" : resolution); }

    @JavascriptInterface public String pcGalleryUrl() { return prefs.getString("pc_gallery_url", ""); }

    @JavascriptInterface public boolean savePcGalleryUrl(String url) {
      String value = url == null ? "" : url.trim();
      if (!value.isEmpty() && !value.startsWith("http://") && !value.startsWith("https://")) return false;
      prefs.edit().putString("pc_gallery_url", value).apply();
      return true;
    }

    @JavascriptInterface public boolean openPcVideos() {
      String url = pcGalleryUrl();
      if (url == null || url.isEmpty()) return false;
      if (!url.endsWith("/")) url = url + "/";
      try {
        startActivity(new Intent(MainActivity.this, PcVideosActivity.class).putExtra("url", url + "v"));
        return true;
      } catch (Exception error) {
        return false;
      }
    }

    @JavascriptInterface public boolean openPcGallery() {
      String url = pcGalleryUrl();
      if (url == null || url.isEmpty()) return false;
      try {
        startActivity(new Intent(MainActivity.this, PcGalleryActivity.class).putExtra("url", url));
        return true;
      } catch (Exception error) {
        return false;
      }
    }
  }
}
