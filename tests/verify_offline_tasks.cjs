// 仅连接隔离测试服务。所有任务与偏好写入均由页面拦截。
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { isolatedServer } = require("./isolated_server.cjs");

(async () => {
  const base = await isolatedServer();
  if (!base) return;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(8000);
    let cleared, saved;
    const until = Math.ceil(Date.now()/1000) + 90;
    const item = { anime_id: 1, name: "测试番", episode_count: 3, file_count: 1, watched_count: 0,
      active_count: 1, queued_count: 1, waiting_count: 1, retry_at: until, failed_count: 1 };
    await page.route("**/api/offline/library*", route => route.fulfill({ json: { items: [item], ok: true } }));
    await page.route("**/api/offline/state?*", route => route.fulfill({ json: { ok: true,
      files: [{ id: 1, episode_key: "0:1", origin: "手动 BT", exists: true, file_path: "episode.mp4" }],
      jobs: [
        { id: 2, episode_key: "0:2", origin: "网站下载", source_kind: "web", status: "queued", retry_at: until },
        { id: 3, episode_key: "0:3", origin: "自动订阅", status: "failed", error: "归档失败：订阅命中多视频", archive_blocked: true },
        ...cleared ? [] : [{ id: 4, episode_key: "0:1", status: "failed", origin: "网站下载", history_reason: "本集已入库", cleanable: true }],
      ],
    }}));
    await page.route("**/api/offline/clear-history", route => {
      cleared = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true, removed: 1 } });
    });
    await page.route("**/api/offline/subscribe", route => {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(base, {waitUntil: "domcontentloaded"});
    await page.waitForFunction(() => state.active_profile && typeof openLibraryDetail === "function");
    await page.click("#libraryNavButton");
    await page.click('#libGrid .library-card[data-anime="1"]');
    const clock = page.locator("#libDownloads offline-retry-time");
    await clock.waitFor();
    const initial = await clock.textContent();
    assert.match(initial, /后重试/);
    await page.waitForFunction(s => document.querySelector("#libDownloads offline-retry-time")?.textContent !== s, initial);
    assert.match(await page.innerText("#libDetailHint"), /1 集可播放 · 1 集等待重试 · 1 集失败/);
    assert.match(await page.innerText("#libDownloads"), /自动订阅/);
    assert.match(await page.innerText("#libEpisodes"), /手动 BT/);
    await page.click("#libHistory summary");
    assert.match(await page.innerText("#libHistoryRows"), /本集已入库/);
    page.once("dialog", d => d.accept());
    await page.click("#libHistoryRows [data-clear-history]");
    await page.waitForSelector("#libHistory", {state:"hidden"});
    assert.deepEqual(cleared, {anime_id: 1, ids: [4]});
    assert.equal(await page.locator("#libEpisodes .lib-episode").count(), 1);
    assert.equal(await page.evaluate(() => {
      document.querySelector("#offlineWebFallback").checked = true;
      return readOfflineSettingsDraft().web_fallback;
    }), true);
    await page.evaluate(() => openFollowOptions({id: 1, keyword: "测试番"}));
    const form = page.locator(".follow-editor");
    assert.equal(await form.locator("[name=version]").inputValue(), "tv");
    assert.equal(await form.locator("[name=version_tag]").isVisible(), false);
    await form.locator("[name=version]").selectOption("custom");
    await form.locator("[name=version_tag]").fill("导演剪辑版");
    await form.locator("[type=submit]").click();
    await form.waitFor({state:"hidden"});
    assert.equal(saved.policy.version, "custom");
    assert.equal(saved.policy.version_tag, "导演剪辑版");
    assert.deepEqual(errors, []);
    console.log("媒体库限流、来源、清理范围和同集版本偏好通过。");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
