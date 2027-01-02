const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright");

async function verify() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const metadata = { id: "example", name: "Example", host: "example.test", version: "1" };
  const episode = { id: "episode-six", url: "https://example.test/episode-six", number: "1", title: "1" };
  const nextEpisode = { id: "episode-seven", url: "https://example.test/episode-seven", number: "2", title: "provider name" };
  const catalogue = {
    id: "series", rule: "example", ruleName: "Example", title: "Example anime",
    sources: [
      { id: 1, name: "Line 1", episodes: [episode, nextEpisode] },
      { id: 2, name: "Line 2", episodes: [{ ...episode, number: "6" }, { ...nextEpisode, number: "7" }] },
    ],
  };
  const plays = [];
  const searches = [];
  let installed = false;
  let version = "1";
  let availableVersion = "1";
  await page.route("http://handbook.test/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const json = data => route.fulfill({ json: data });
    switch (url.pathname) {
      case "/api/bootstrap":
        return json({ settings: {}, stats: {}, sync: {}, animes: [], custom_collections: [] });
      case "/api/settings":
        if (request.method() === "PATCH") return json({ settings: request.postDataJSON() });
        return json({ settings: {}, sync: {} });
      case "/api/health":
        return json({ features: { keyboard_shortcuts: true, schedule_sorting: 2 } });
      case "/api/status":
        return json({ sync: {}, stats: {} });
      case "/api/playback/rules":
        if (request.method() === "POST") {
          const { action } = request.postDataJSON();
          installed = action !== "remove";
          if (action === "update") version = availableVersion;
        }
        if (url.searchParams.get("refresh") === "1") availableVersion = "2";
        return json({ items: installed || url.searchParams.has("remote") ? [{
          ...metadata, installed, version, available_version: availableVersion,
          update: installed && version !== availableVersion,
        }] : [] });
      case "/api/playback/search":
        assert.equal(installed, true, "an uninstalled rule never searches");
        searches.push(url.searchParams.get("title"));
        return json({ items: [{ id: "series", title: "Example anime" }] });
      case "/api/playback/catalogue":
        return json(catalogue);
      case "/api/playback/play":
        plays.push(Object.fromEntries(url.searchParams));
        return route.fulfill({ status: 502, json: { message: "Fixture stream unavailable" } });
      default:
        if (url.pathname.startsWith("/api/")) return json({ items: [], animes: [] });
        const file = path.join("static", url.pathname === "/" ? "index.html" : url.pathname);
        return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    }
  });
  try {
    await page.goto("http://handbook.test/");
    const open = () => page.evaluate(() => {
      const name = "Example anime";
      const anime = { id: 321, name, display_name: name, episode_count: 12, episodes: [
        { key: "bgm:1234", sort: 6, type: 0, name_cn: "对等关系", name: "Local original title" },
        { key: "0:7", sort: 7, type: 0, name: "第 7 集" },
      ] };
      state.progressAnime = anime;
      if (!$("#progressModal").open) $("#progressModal").showModal();
      window.onlinePlayback.openAnime(anime, "0:6");
    });
    await open();
    await page.getByText("暂无已安装来源，请先下载规则。", { exact: true }).waitFor();
    await page.click("#openPlaybackRuleSettings");
    await page.locator('#settingsModal[open] [data-settings-tab="playback"].active').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "playbackRulesHeading");
    await page.locator("#playbackSkipInput").fill("95");
    await page.locator('#dmSourceMode').selectOption("dandanplay");
    assert.equal(await page.locator("#dmAppSecret").isVisible(), true);
    await page.getByRole("button", { name: "规则仓库", exact: true }).click();
    const filter = page.locator("#onlineRuleFilter");
    await filter.fill("missing");
    await page.getByText("没有匹配的规则。", { exact: true }).waitFor();
    await filter.fill("example.test");
    await page.getByRole("button", { name: "下载", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".online-source summary")?.textContent.includes("Example"));
    await page.locator("#settingsModal .modal-close").click();
    assert.equal(await page.evaluate(() => pcLoadPrefs().skip), 80);
    assert.equal(await page.evaluate(() => danmakuView.settings.sourceMode), "public");
    assert.deepEqual(searches, []);
    await page.locator(".online-source summary").click();
    const result = page.getByRole("button", { name: "Example anime", exact: true });
    await result.waitFor();
    assert.deepEqual(searches, ["Example anime"]);
    await page.getByRole("searchbox", { name: "Example的检索词" }).fill("Edited query");
    await page.getByRole("button", { name: "检索", exact: true }).click();
    await result.click();
    assert.deepEqual(searches, ["Example anime", "Edited query"]);
    await page.waitForFunction(() => document.querySelector("#pcPlaybackMessage").textContent === "Fixture stream unavailable");
    assert.ok(await page.locator("#pcPlaybackRetry").isVisible());
    const stage = await page.locator("#offlinePlayerVideoWrap").boundingBox();
    assert.ok(Math.abs(stage.width / stage.height - 16 / 9) < 0.02, "failed video keeps a widescreen stage");
    assert.deepEqual(plays, [1, 2].map(source => ({
      rule: "example", anime: "series", source: String(source), episode: episode.id,
    })));
    assert.equal(await page.locator("#onlinePlayerSource").inputValue(), "2");
    assert.equal(await page.locator("#offlinePlayerTitle").textContent(), "Example anime · 第 6 集 · 对等关系");
    assert.equal(await page.locator("#pcStageTitle").textContent(), "Example anime · 第 6 集 · 对等关系");
    const episodeLabels = page.locator("#pcPlaylistMenu button");
    assert.deepEqual(await episodeLabels.allTextContents(), ["● 第 6 集 · 对等关系", "第 7 集"]);
    await page.click("#pcPlaybackRetry");
    await page.waitForFunction(() => document.querySelector("#pcPlaybackState").dataset.state === "error");
    assert.equal(plays.length, 3);
    await page.selectOption("#onlinePlayerSource", "1");
    await page.waitForFunction(() => document.querySelector("#pcPlaybackState").dataset.state === "error");
    assert.deepEqual(await episodeLabels.allTextContents(), ["● 第 6 集 · 对等关系", "第 7 集"]);
    await page.click("#pcPlaylist");
    await episodeLabels.nth(1).click();
    await page.waitForFunction(() => document.querySelector("#pcPlaybackState").dataset.state === "error");
    assert.equal(plays.at(-1).episode, nextEpisode.id);
    assert.equal(await page.locator("#offlinePlayerTitle").textContent(), "Example anime · 第 7 集");
    await page.click("#pcPlaylist");
    await episodeLabels.nth(0).click();
    await page.waitForFunction(() => document.querySelector("#pcPlaybackState").dataset.state === "error");
    await page.evaluate(async () => {
      closeOfflinePlayer();
      state.animes = [state.progressAnime];
      $("#jumpHistoryModal").showModal();
      await window.onlinePlayback.resume({
        rule: "example", providerId: "series", sourceId: 1, episodeId: "episode-six", animeId: 321,
      });
      $("#jumpHistoryModal").close();
    });
    assert.deepEqual(await episodeLabels.allTextContents(), ["● 第 6 集 · 对等关系", "第 7 集"]);
    assert.equal(await page.locator("#offlinePlayerTitle").textContent(), "Example anime · 第 6 集 · 对等关系");
    const skipButton = page.locator("#pcSkipForward");
    await skipButton.hover();
    await page.mouse.down();
    await page.locator("#pcSkipModal[open]").waitFor();
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await page.locator("#pcSkipModal").waitFor({ state: "hidden" });
    assert.ok(await page.locator("#offlinePlayer[open]").isVisible());
    await page.click("#managePlayerRules");
    await page.locator('#settingsModal[open] [data-settings-tab="playback"].active').waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#settingsModal").waitFor({ state: "hidden" });
    assert.ok(await page.locator("#offlinePlayer[open]").isVisible());
    await page.click("#onlinePlayerRule");
    await page.locator("#onlinePlaybackPicker[open]").waitFor();
    assert.match(await page.locator("#onlineSourceAnime").textContent(), /第 6 集/);

    // 面板里的内联规则管理：入口按钮展开/收起操作区，新增与删除都不用进设置页。
    assert.equal(await page.locator("#pickerRuleManager").isHidden(), true, "操作区默认收起");
    await page.click("#pickerRuleToggle");
    await page.getByRole("button", { name: "移除", exact: true }).first().waitFor();
    assert.equal(await page.locator("#pickerRuleManager").isVisible(), true, "点入口要展开操作区");
    assert.equal(await page.locator("#pickerRuleToggle").getAttribute("aria-expanded"), "true");
    assert.match(await page.locator("#pickerRuleList .online-rule-row small").first().textContent(), /已安装/);
    // 新增规则：直接打开规则编辑器，不用跳设置页。
    await page.click("#pickerRuleAddCustom");
    await page.locator("#onlineRuleEditor[open]").waitFor();
    assert.match(await page.locator("#onlineRuleEditorTitle").textContent(), /新增自定义规则/);
    await page.click("#onlineRuleEditorCancel");
    await page.locator("#onlineRuleEditor").waitFor({ state: "hidden" });
    // 再点一次入口收起。
    await page.click("#pickerRuleToggle");
    await page.locator("#pickerRuleManager").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#pickerRuleToggle").getAttribute("aria-expanded"), "false");

    await page.click("#openPlaybackRuleSettings");
    await page.getByRole("button", { name: "检查更新" }).click();
    const update = page.getByRole("button", { name: "更新", exact: true });
    await update.waitFor();
    assert.match(await page.locator("#onlineRuleCatalogue small").textContent(), /1 → 2/);
    await update.click();
    await update.waitFor({ state: "detached" });
    assert.equal(version, "2");
    await page.getByRole("button", { name: "移除", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".online-source"));
    assert.match(await page.locator("#onlineRuleStatus").textContent(), /暂无已安装来源/);
    await page.locator("#episodePlaybackSourceInput").selectOption("local");
    await page.locator('label:has(#playbackResumeInput) .switch').click();
    assert.equal(await page.locator("#playbackResumeInput").isChecked(), false);
    await page.locator("#playbackSpeedInput").selectOption("1.5");
    await page.locator("#playbackSkipInput").fill("95");
    await page.locator('[data-dm-pref="fontSize"]').fill("32");
    await page.locator("#saveSettings").click();
    await page.locator("#settingsModal").waitFor({ state: "hidden", timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => {
      const { resume, speed, skip } = pcLoadPrefs();
      return { resume, speed, skip, fontSize: danmakuView.settings.fontSize, source: episodeGestureConfig().playbackSource };
    }), { resume: false, speed: 1.5, skip: 95, fontSize: 32, source: "local" });
    await page.reload();
    assert.equal(await page.evaluate(() => pcLoadPrefs().resume), false);
    assert.equal(await page.evaluate(() => danmakuView.settings.fontSize), 32);
    const position = await page.evaluate(() => {
      const video = pcPrepareVideo(12);
      Object.defineProperty(video, "duration", { configurable: true, value: 60 });
      video.dispatchEvent(new Event("loadedmetadata"));
      const fromStart = video.currentTime;
      pcSavePrefs({ resume: true });
      pcPrepareVideo(12);
      video.dispatchEvent(new Event("loadedmetadata"));
      return [fromStart, video.currentTime];
    });
    assert.deepEqual(position, [0, 12], "the shared player honors the resume preference");
    // 多站返回速度不应决定列表位置或抢占播放。
    const rules = ["a","b","c","d","e"].map(id => ({...metadata, id, name: id, installed: true}));
    const calls = [], openings = [];
    let concurrent = 0, peak = 0;
    await page.route("**/api/playback/rules*", route => route.fulfill({json:{ items:rules, default_rule:"d" }}));
    await page.route("**/api/playback/search*", async route => {
      const id = new URL(route.request().url()).searchParams.get("rule");
      calls.push(id);
      peak = Math.max(peak, ++concurrent);
      await new Promise(resolve => setTimeout(resolve, id === "c" ? 140 : 30));
      concurrent--;
      // 站点标题多一个「新」字，只有别名精确匹配。
      await route.fulfill({json:{items:[
        {id:"series", title:"新 Example anime", aliases:["Example anime"]},
      ]}});
    });
    await page.route("**/api/playback/catalogue*", route => {
      openings.push(new URL(route.request().url()).searchParams.get("rule"));
      return route.fulfill({json:{sources:[]}});
    });
    await page.evaluate(() => window.onlinePlayback.loadRuleCatalogue());
    await page.waitForFunction(() => document.querySelectorAll("#sourceOrder .order-grip").length === 5);
    const change = (id,value) => page.evaluate(([id,value]) => {
      const input = document.getElementById(id);
      if (typeof value === "boolean") input.checked = value;
      else input.value = value;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    },[id,value]);
    await change("sourceScope","selected");
    await change("sourceAction","pick");
    await change("sourceExpand",false);
    await page.evaluate(() => {
      for (const id of ["c","e"]) document.querySelector('#sourceOrder input[value="'+id+'"]').click();
      const grip = document.querySelector('#sourceOrder [data-rule="c"] .order-grip');
      for (let i=0;i<2;i++) grip.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp"}));
    });
    await page.reload();
    const waitResults = count => page.waitForFunction(n => document.querySelectorAll(".online-source-results button").length === n,count);
    const order = () => page.locator(".online-source input").evaluateAll(nodes => nodes.map(node => node.ariaLabel.split("的")[0]));
    await open();
    await waitResults(2);
    assert.deepEqual(calls.sort(),["c","e"]);
    assert.deepEqual(await order(),["c","a","b","d","e"]);
    assert.equal(await page.locator(".online-source[open]").count(),0);
    await page.click("#sourceSearchAll");
    await waitResults(5);
    assert.deepEqual(calls.sort(),["a","b","c","d","e"]);
    assert.deepEqual(openings,[]);
    await page.evaluate(() => window.onlinePlayback.loadRuleCatalogue());
    for (const [scope, expected] of [["none",[]],["first",["c"]],["preferred",["d"]],["three",["c","a","b"]],["all",["c","a","b","d","e"]]]) {
      calls.length = 0;
      await change("sourceScope",scope);
      await open();
      await waitResults(expected.length);
      assert.deepEqual(calls.sort(),expected.sort());
      assert.deepEqual(await order(),["c","a","b","d","e"]);
      assert.deepEqual(openings,[]);
    }
    assert(peak <= 3);
    await change("sourceAction","auto");
    await open();
    await waitResults(5);
    await page.waitForFunction(() => document.querySelector("#sourceSearchAll").disabled === true &&
      !document.querySelector(".online-source-status").textContent.includes("正在读取"));
    assert.deepEqual(openings,["c"]);
    await change("sourceExtra",true);
    await change("sourceScope","first");
    await page.evaluate(() => window.onlinePlayback.openAnime(state.progressAnime,"0:6",null,{choose:true,mode:"download"}));
    await waitResults(1);
    assert.deepEqual(openings,["c"]);
    await change("sourceScope","all");
    await change("sourceAction","fast");
    const checkBatch = async expected => {
      openings.length = 0;
      await open();
      await waitResults(5);
      await page.waitForFunction(() => !document.querySelector("#onlineRuleStatus").textContent.includes("正在检索"));
      assert.deepEqual(openings,expected);
      assert.deepEqual(await order(),["c","a","b","d","e"]);
    };
    await checkBatch([]);
    await page.evaluate(() => {
      for (const id of ["c","b"]) document.querySelector('#sourceOrder input[data-list="autoplay"][value="'+id+'"]').click();
    });
    // 模拟缺集，先匹配的 b 失败后尝试 c。名单外的三个站点不读选集。
    await checkBatch(["b","c"]);
    await change("sourceAction","priority");
    await checkBatch(["c","b"]);
    await change("sourceScope","selected");
    openings.length = 0;
    await open();
    await waitResults(2);
    await page.waitForFunction(() => !document.querySelector("#onlineRuleStatus").textContent.includes("正在检索"));
    assert.deepEqual(openings,["c"]);
    // 两季同时命中同一别名时，保留选择权，不直接播放第一条。
    await change("sourceScope","first");
    openings.length = 0;
    await page.route("**/api/playback/search*", route => route.fulfill({json:{items:[
      {id:"s2", title:"Example anime 第二季", aliases:["Example anime"]},
      {id:"s3", title:"Example anime 第三季", aliases:["Example anime"]},
    ]}}),{times:1});
    await open();
    await waitResults(2);
    assert.deepEqual(openings,[]);
    await change("sourceScope","all");
    await page.route("**/api/playback/catalogue?*", route => {
      const rule = new URL(route.request().url()).searchParams.get("rule");
      openings.push(rule);
      return route.fulfill({json:{...catalogue,rule}});
    });
    openings.length = 0;
    const playRequest = page.waitForRequest("**/api/playback/play?*");
    await open();
    const params = new URL((await playRequest).url()).searchParams;
    assert.equal(params.get("rule"),"c");
    assert.equal(params.get("episode"),episode.id);
    await page.waitForFunction(() => document.querySelector("#pcPlaybackMessage").textContent === "Fixture stream unavailable");
    assert.deepEqual(openings,["c"]);
    await page.evaluate(() => closeOfflinePlayer({reopenPicker:false}));
    await page.route("**/api/playback/rules*", route => route.fulfill({json:{items:[
      {id:"age", name:"AGE", host:"www.agedm.io", installed:true},
    ]}}));
    await page.evaluate(() => window.onlinePlayback.loadRuleCatalogue());
    const ageBase = "https://www.agedm.io";
    const ageDetail = ageBase + "/detail/123";
    const lines = [1,2].map(id => ({ id, name:"线路"+id, episodes:[
      {id:"episode-1", number:"1", url:ageBase + "/play/123/"+id+"/1"},
      {id:"episode-5", number:"5", url:ageBase + "/play/123/"+id+"/5"},
    ]}));
    await page.route("**/api/playback/catalogue?*", route => {
      assert.equal(new URL(route.request().url()).searchParams.get("anime"),ageDetail);
      return route.fulfill({json:{id:ageDetail, rule:"age", ruleName:"AGE", sources:lines}});
    });
    assert.equal(await page.evaluate(() => isOnlinePlaybackLink("https://www.agedm.io.example.org/play/123/1/5")),false);
    await page.evaluate(url => onlinePlayback.open(url),ageBase + "/play/123/9/5");
    assert.equal(await page.evaluate(() => onlinePlayback.current),null,"missing line must not start episode one");
    const fromLink = page.waitForRequest("**/api/playback/play?*");
    await page.evaluate(url => onlinePlayback.open(url),ageBase + "/play/123/2/5?from=share");
    const chosen = new URL((await fromLink).url()).searchParams;
    assert.equal(chosen.get("source"),"2");
    assert.equal(chosen.get("episode"),"episode-5");
    assert.deepEqual(pageErrors, []);
    console.log("Online rules: explicit download, line fallback, rule switching and removal.");
  } finally {
    await browser.close();
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
