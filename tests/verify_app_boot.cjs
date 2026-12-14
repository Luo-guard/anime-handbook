// G1 整页启动冒烟测试：用真实 index.html + 真实脚本顺序加载整个前端，
// 存根最小后端接口，验证“少写一个 <script>、顶层抛错、模块互相踩脚”这类
// 只有整页启动才能暴露的问题。
const fs = require('fs'), http = require('http'), path = require('path'), assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const ROOT = path.resolve('static');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const BOOTSTRAP = {
  settings: {},
  animes: [],
  custom_collections: [],
  ranking_boards: [],
  ranking_templates: [],
  stats: {},
  sync: { running: false, message: '', last_error: null },
  revision: 1,
};

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type) => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(body);
    };
    if (url.pathname === '/api/bootstrap') {
      send(200, JSON.stringify(BOOTSTRAP), 'application/json');
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      send(404, JSON.stringify({ ok: false, message: 'smoke stub' }), 'application/json');
      return;
    }
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    const full = path.join(ROOT, relative);
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      send(404, 'not found', 'text/plain');
      return;
    }
    send(200, fs.readFileSync(full), MIME[path.extname(full)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function scriptUrls() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  return [...html.matchAll(/(?:src|href)="(\/[^"]+?\.(?:js|css))(?:\?[^"]*)?"/g)].map(m => m[1]);
}

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const required = new Set(scriptUrls());
  const loaded = new Map();
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1180, height: 900 } })).newPage();
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    page.on('response', response => {
      const url = new URL(response.url());
      if (required.has(url.pathname)) loaded.set(url.pathname, response.status());
    });
    await page.goto(`${base}/`, { waitUntil: 'load', timeout: 20000 });
    // 顶层 const 不挂在 window 上，用 typeof 探测。
    await page.waitForFunction(() => typeof state !== 'undefined' && state.dataRevision !== undefined, null, { timeout: 10000 });

    // 每个脚本/样式都按 index.html 里的清单加载成功（漏文件、路径错在这里现形）。
    assert.deepEqual(scriptUrls().filter(name => loaded.get(name) !== 200), [], 'every script/stylesheet from index.html must load');
    // 顶层没有抛错（defer 脚本互相踩脚、找不到全局函数都会在这里现形）。
    assert.deepEqual(errors, [], `no page errors during boot: ${errors.join(' | ')}`);
    // 启动流程真的跑完：版本号记账、收藏未重复拉取（A1 的接线）。
    assert.equal(await page.evaluate(() => state.dataRevision), 1);
    assert.equal(await page.evaluate(() => typeof renderCollection === 'function' && typeof applyCollectionToolbarButtons === 'function'), true);

    // 首屏：空收藏的空状态 + 工具栏按钮按默认设置就位。
    assert.equal(await page.locator('#collectionEmpty').isVisible(), true);
    assert.equal(await page.locator('#animeGrid').isVisible(), false);
    for (const id of ['#collectionSearchButton', '#jumpHistoryButton', '#searchInput']) {
      assert.equal(await page.locator(id).isVisible(), true, `${id} must be visible after boot`);
    }
    assert.equal(await page.evaluate(() => document.querySelector('#jumpHistoryButton').classList.contains('icon-only')), true, 'history button defaults to icon-only');

    // 仅主页面长距离滚动才提供回顶入口，底部导航和筛选按钮仍可点击。
    const topButton = page.getByRole("button", {name:"返回顶部",exact:true});
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.id = "scrollTestSpace";
      spacer.style.height = "3000px";
      $(".main-content").append(spacer);
      window.scrollTo(0, 100);
    });
    await page.waitForTimeout(80);
    assert.equal(await topButton.isVisible(),false);
    for (const [width,height] of [[1366,720],[390,844]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(() => window.scrollTo(0,1200));
      await topButton.waitFor({state:"visible",timeout:2500});
      const back = await topButton.boundingBox();
      const filter = await page.locator("#collectionFloatingButton").boundingBox();
      assert.ok(back.y + back.height < filter.y);
      if (width < 780) {
        const sidebar = await page.locator(".sidebar").boundingBox();
        assert.ok(filter.y + filter.height < sidebar.y);
      }
      await page.locator("#collectionFloatingButton").click({timeout:2000});
      assert.ok(await page.locator("#collectionFloatingPanel").isVisible());
      await page.keyboard.press("Escape");
      await topButton.click({timeout:2500});
      await page.waitForFunction(() => window.scrollY === 0 && $("#backToTop").hidden,null,{timeout:3000});
    }
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.evaluate(() => {
      window.scrollTo(0,900);
      document.body.classList.add("schedule-picking");
    });
    await page.waitForFunction(() => !$("#backToTop").hidden);
    assert.equal(await topButton.isVisible(),false);
    await page.evaluate(() => document.body.classList.remove("schedule-picking"));
    await topButton.press("Enter",{timeout:2000});
    assert.equal(await page.evaluate(() => window.scrollY),0);
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.evaluate(() => $("#scrollTestSpace").remove());
    await page.setViewportSize({width:1180,height:900});

    // 首屏布局、悬浮操作和壁纸文字。仅在模拟页面内使用合成图片。
    await page.evaluate(() => {
      $("#collectionEmpty").classList.add("hidden");
      $("#animeGrid").classList.remove("hidden");
      $("#animeGrid").innerHTML = animeCard({id:77,display_name:"首屏测试",cover_url:"data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="});
    });
    for (const [width,height] of [[1024,580],[1366,720],[1536,731],[1920,940],[390,844]]) {
      await page.setViewportSize({width,height});
      const boxes = await page.evaluate(() => ["standard","compact","immersive"].map(layout => {
        state.settings.collection_layout = layout;
        applyTheme();
        const card = $("#animeGrid .anime-card").getBoundingClientRect();
        return {top: Math.round(card.top), bottom:Math.round(card.bottom), overflow: document.documentElement.scrollWidth-innerWidth};
      }));
      console.log(width,boxes);
      assert.ok(boxes[0].top > boxes[1].top && boxes[1].top > boxes[2].top);
      assert.ok(boxes.every(box=>box.overflow <= 1));
      assert.ok(boxes[1].bottom <= height && boxes[2].bottom <= height);
    }
    await page.locator("#collectionFloatingButton").click({timeout:3000});
    assert.ok(await page.locator('#collectionQuickActions #collectionSearchButton').isVisible());
    await page.locator("#collectionSearchButton").click({timeout:3000});
    assert.equal(await page.locator("#collectionFloatingPanel").isVisible(), false);
    assert.ok(await page.locator("#collectionSearchModal").isVisible());
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1180,height:900});
    await page.evaluate(() => {
      $("#animeGrid").innerHTML = "";
      $("#animeGrid").classList.add("hidden");
      $("#collectionEmpty").classList.remove("hidden");
      state.settings.collection_layout = "standard";
      applyTheme();
      window.testInk = (color, mode, opacity, extra = {}) => {
        const canvas=document.createElement("canvas"), ctx=canvas.getContext("2d");
        ctx.fillStyle=color;
        ctx.fillRect(0,0,canvas.width,canvas.height);
        window.handbookAppearance.apply({custom_background_enabled:true, custom_background_overlay_opacity:opacity,wallpaper_text_mode:mode,...extra}, "test", {backgroundUrl:canvas.toDataURL()});
      };
    });
    for (const [bg,mode,opacity,ink] of [["black","auto",0,"light"],["black","auto",90,"dark"],["white","auto",0,"dark"],["white","light",0,"light"],["black","dark",0,"dark"],["black","theme",0,null]]) {
      await page.evaluate(args => window.testInk(...args), [bg,mode,opacity]);
      await page.waitForFunction(expected => (document.documentElement.dataset.wallpaperInk || null) === expected,ink,{timeout:2000});
      const title = await page.locator("#collectionView h1").evaluate(node=>getComputedStyle(node).color);
      if (mode === "auto") assert.equal(title, ink === "light" ? "rgb(175, 234, 195)" : "rgb(18, 73, 44)");
      else if (ink) assert.equal(title, ink === "light" ? "rgb(255, 255, 255)" : "rgb(22, 34, 29)");
      else assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-header-ink")), false);
    }
    for (const bg of ["black", "white"]) {
      await page.evaluate(bg => window.testInk(bg,"auto",0), bg);
      await page.waitForSelector("html[data-header-ink]");
      const colors = await page.evaluate(bg => {
        const themes = ["amber","forest","teal","violet","rose","slate","indigo","ocean","custom"];
        return themes.map(theme_color => {
          window.testInk(bg, "auto", 0, {theme_color, custom_theme_color:"#ff3300"});
          return ["h1",".eyebrow",".page-subtitle"].map(selector =>
            getComputedStyle(document.querySelector("#collectionView " + selector)).color);
        });
      }, bg);
      assert.equal(new Set(colors.map(row => row[0])).size, 9);
      assert.deepEqual(colors[0], bg === "black" ?
        ["rgb(255, 218, 144)", "rgb(255, 255, 255)", "rgb(227, 232, 232)"] :
        ["rgb(109, 64, 16)", "rgb(22, 34, 29)", "rgb(54, 64, 71)"]);
    }
    // Only the heading is dark behind the text. The rest of the wallpaper is white.
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      const rect = $("#collectionView h1").getBoundingClientRect();
      ctx.fillStyle = "black";
      ctx.fillRect(rect.left, rect.top + scrollY, rect.width, rect.height);
      window.handbookAppearance.apply({theme_color:"amber",custom_background_enabled:true,
        custom_background_overlay_opacity:0}, "test", {backgroundUrl:canvas.toDataURL()});
    });
    await page.waitForSelector("html[data-header-ink][data-wallpaper-ink=dark]");
    assert.equal(await page.locator("#collectionView h1").evaluate(node=>getComputedStyle(node).color),"rgb(255, 218, 144)");
    await page.evaluate(() => applyTheme());
    assert.ok(await page.locator('#collectionView #collectionSearchButton').isVisible());

    // 设置面板能在整页环境里打开，问号说明已挂满。
    await page.click('#settingsButton');
    await page.waitForSelector('#settingsModal[open]', { timeout: 5000 });
    assert.ok(await page.locator('#settingsModal .setting-help').count() > 50, 'help buttons are wired in the integrated page');
    // 目录优先收紧间隔，极矮窗口仍能独立滚到最后一个分类。
    for (const [width, height] of [[1920,915],[1528,732],[1366,720],[1024,580]]) {
      await page.setViewportSize({width,height});
      await page.waitForTimeout(200);
      const result = await page.locator("#settingsSideNav").evaluate(nav => {
        const list = nav.closest(".settings-layout");
        const before = list.scrollTop;
        nav.scrollTop = nav.scrollHeight;
        const bottom = nav.lastElementChild.getBoundingClientRect().bottom;
        const reachable = bottom <= nav.getBoundingClientRect().bottom + 1;
        const scroll = nav.scrollTop;
        nav.scrollTop = 0;
        return {scroll, reachable, gap:parseFloat(getComputedStyle(nav).rowGap),
          independent:list.scrollTop === before && list.scrollHeight > list.clientHeight};
      });
      assert.equal(result.scroll > 0, height === 580, JSON.stringify({width, height, result}));
      assert.ok(result.reachable && result.independent);
      if (height === 915) assert.equal(result.gap,5);
    }
    await page.setViewportSize({width:1180,height:900});
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#settingsModal').evaluate(node => node.open), false);

    // 长页面目录、键盘分组重绘、搜索还原与窄屏定位都应保留当前表单。
    await page.evaluate(() => openHandbookSettings("detail"));
    await page.waitForTimeout(240);
    const sectionNav = page.locator("#settingsJump");
    assert.ok(await sectionNav.isVisible());
    const size = page.locator("#detailSizeInput");
    const draftSize = (await size.inputValue()) === 'large' ? 'small' : 'large';
    await size.selectOption(draftSize, {timeout:2500});
    await sectionNav.getByRole('button',{name:'单集鼠标手势'}).click({timeout:2500});
    assert.equal(await sectionNav.locator('[aria-current]').textContent(),'单集鼠标手势');
    assert.ok(await page.evaluate(() => {
      const target = $("#episodeMouseGestureHeading").getBoundingClientRect();
      const list = $("#settingsModal .settings-layout").getBoundingClientRect();
      return target.top >= list.top && target.bottom <= list.bottom;
    }));
    await page.locator('#settingsSearch').fill('壁纸');
    assert.equal(await sectionNav.isVisible(),false);
    await page.locator('#settingsSearch').fill('');
    assert.ok(await sectionNav.isVisible());
    await page.locator('#settingsJumpTop').click({timeout:2500});
    assert.equal(await page.locator('.settings-layout').evaluate(node=>node.scrollTop),0);
    assert.equal(await size.inputValue(),draftSize);
    assert.equal(await page.locator('#backToTop').isVisible(), false);
    await page.evaluate(() => {switchSettingsTab("keyboard");renderKeyboardSettings()});
    await sectionNav.getByRole('button',{name:'字幕与截图'}).click({timeout:2500});
    assert.equal(await sectionNav.locator('[aria-current]').textContent(),'字幕与截图');
    await page.setViewportSize({width:390,height:720});
    await page.evaluate(() => switchSettingsTab("offline"));
    await sectionNav.locator('select').selectOption({label:'订阅'},{timeout:2500});
    assert.equal(await sectionNav.locator('[aria-current]').textContent(),'订阅');
    assert.ok(await page.locator('#offlineSaveSettings').isVisible());
    const subscriptionsRoute = '**/api/offline/subscriptions';
    let pickItems = [];
    await page.route(subscriptionsRoute, route => route.fulfill({json:{items:pickItems}}));
    const pick = page.locator('#settingsFollowPreferences');
    await pick.click({timeout:3000});
    await page.locator('.follow-dialog[open]').getByText(/还没有订阅/).waitFor({timeout:2500});
    await page.keyboard.press('Escape');
    pickItems = Array.from({length:6}, (_, i) => ({id:i+1,anime_name:'追番测试'+i,keyword:'测试',enabled:true}));
    await pick.click({timeout:3000});
    await page.getByRole('searchbox', {name:'搜索订阅'}).fill('测试4',{timeout:2500});
    assert.equal(await page.locator('.follow-picker-list button').count(),1);
    await page.locator('.follow-picker-list button').click({timeout:2500});
    assert.match(await page.locator('.follow-dialog[open] header').innerText(),/追番测试4/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#settingsModal[open]').count(),1);
    await page.unroute(subscriptionsRoute);
    await page.evaluate(() => switchSettingsTab("ranking"));
    assert.equal(await sectionNav.isVisible(),false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // 真实设置页中的详情开关和媒体库保存按钮不能与页脚重叠。
    for (const [width,height] of [[1024,580],[1366,720],[1536,731],[1920,940]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(() => openHandbookSettings("detail"));
      await page.waitForTimeout(220);
      for (const tab of ["detail","offline"]) {
        const safe = await page.evaluate(tab => {
          switchSettingsTab(tab);
          const list = $("#settingsModal .settings-layout");
          const save = $(tab === "offline" ? "#offlineSaveSettings" : "#saveSettings");
          const box = list.getBoundingClientRect();
          const button = save.getBoundingClientRect();
          const close = $("#settingsModal .modal-close").getBoundingClientRect();
          const search = $("#settingsSearch").getBoundingClientRect();
          return box.bottom <= button.top && button.width > 0 && (close.left >= search.right || close.bottom <= search.top);
        },tab);
        assert.ok(safe, tab + " layout at " + width);
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
    }
    await page.setViewportSize({width:1180,height:900});

    // 未发生写入时不应重复拉取收藏。
    const collectionFetches = await page.evaluate(() => performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/api/collection-state')).length);
    assert.equal(collectionFetches, 0, 'no collection refetch without data changes');

    // 详情页：点击弹窗以外的空白区域关闭；点击内部不关；拖拽不算点外面。
    await page.evaluate(() => {
      state.progressAnime = { id: 1, display_name: '冒烟番剧', name_cn: '冒烟番剧' };
      document.querySelector('#progressModal').showModal();
    });
    await page.waitForTimeout(200);
    // 内部点击（弹窗中心，落在 .modal-frame 上）不应关闭。
    const dialog = await page.locator('#progressModal').boundingBox();
    await page.mouse.click(dialog.x + dialog.width / 2, dialog.y + 20);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#progressModal').evaluate(node => node.open), true, 'clicks inside the modal must not close it');
    // 背板单击关闭。
    await page.mouse.click(Math.max(2, dialog.x - 30), Math.max(2, dialog.y + 40));
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#progressModal').evaluate(node => node.open), false, 'clicking outside closes the detail modal');
    // 在背板按下、拖进弹窗内松开：不算点外面。
    await page.evaluate(() => document.querySelector('#progressModal').showModal());
    await page.waitForTimeout(150);
    const box2 = await page.locator('#progressModal').boundingBox();
    await page.mouse.move(Math.max(2, box2.x - 30), Math.max(2, box2.y + 40));
    await page.mouse.down();
    await page.mouse.move(box2.x + box2.width / 2, box2.y + 20, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#progressModal').evaluate(node => node.open), true, 'press outside + release inside must not close');

    const closeButton = page.getByRole('button', { name: '关闭番剧详情' });
    const closeBox = await closeButton.boundingBox();
    const menuTrigger = page.locator('#modernDetailMenu > summary');
    const menuBox = await menuTrigger.boundingBox();
    assert.ok(closeBox.x >= menuBox.x + menuBox.width || closeBox.y + closeBox.height <= menuBox.y,
      'close and more buttons must not overlap');
    await menuTrigger.click();
    assert.equal(await page.locator('#openOffline').isVisible(), true, 'the more menu exposes Find resources');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#modernDetailMenu').evaluate(node => node.open), false);
    await closeButton.click();
    assert.equal(await page.locator('#progressModal').evaluate(node => node.open), false, 'the close button dismisses the detail modal');

    await page.route('**/api/airing?revision=1', route => route.fulfill({ json: {
      revision: 2, animes: [], collection: {
        animes: [{ id: 12, name: '测试番剧', display_name: '测试番剧', collection_type: 1,
          episodes: [{ key: '0:8', type: 0, sort: 8, name_cn: '刚同步的标题' }] }],
        custom_collections: [],
      },
    } }));
    const playerLabels = await page.evaluate(async () => {
      const file = { id: 1, episode_key: '0:8' };
      offlineView.playing = file;
      offlineView.playingAnimeId = 12;
      offlineView.animeName = '测试番剧';
      offlineView.local = { files: [file] };
      openOfflinePlayerDialog();
      pcSyncEpisodeLabels();
      const before = document.querySelector('#pcStageTitle').textContent;
      await refreshAiringProgress();
      return {
        before, after: document.querySelector('#pcStageTitle').textContent,
        playlist: document.querySelector('#pcPlaylistMenu button').textContent,
        online: onlineEpisodeLabel({ animeId: 12, episode: { number: 8 } }),
      };
    });
    assert.deepEqual(playerLabels, {
      before: '测试番剧 · 第 08 集',
      after: '测试番剧 · 第 08 集 · 刚同步的标题',
      playlist: '● 第 08 集 · 刚同步的标题',
      online: '第 8 集 · 刚同步的标题',
    });

    // An already-known Japanese title must switch to Chinese on ANY collection
    // response, even when it did not come through the status-polling code path.
    let labelRequests = 0;
    const trackLabelRequest = request => { if (request.url().includes('/api/')) labelRequests++; };
    page.on('request', trackLabelRequest);
    const refreshedLabels = await page.evaluate(() => {
      clearInterval(airingRefreshTimer);
      const japanese = {id:12, episodes:[{key:'0:8',type:0,sort:8,name:'日本語のタイトル',name_cn:''}]};
      commitAnimes([japanese], {render:false});
      const before = $('#pcStageTitle').textContent;
      const chinese = {...japanese, episodes:[{...japanese.episodes[0],name_cn:'补齐的中文标题'}]};
      commitAnimes([chinese], {render:false});
      const after = $('#pcStageTitle').textContent;
      const localPlaylist = $('#pcPlaylistMenu button').textContent;
      const originalPlayback = window.onlinePlayback;
      window.onlinePlayback = {current:{animeId:12,episode:{id:1,number:8},source:{name:'线路一',episodes:[{id:1,number:8}]},catalogue:{title:'测试番剧',ruleName:'测试规则'}}};
      offlineView.playing = null;
      commitAnimes([japanese], {render:false});
      const onlineBefore = $('#pcStageTitle').textContent;
      commitAnimes([chinese], {render:false});
      const onlineAfter = $('#pcStageTitle').textContent;
      const onlinePlaylist = $('#pcPlaylistMenu button').textContent;
      const button = $('#pcPlaylistMenu button');
      commitAnimes([chinese,{id:99,name:'其他番剧'}], {render:false});
      const retained = button === $('#pcPlaylistMenu button');
      window.onlinePlayback = originalPlayback;
      $('#offlinePlayer').close();
      $('#offlinePlayerBackdrop').hidden = true;
      commitAnimes([japanese], {render:false});
      return {before,after,localPlaylist,onlineBefore,onlineAfter,onlinePlaylist,retained};
    });
    page.off('request', trackLabelRequest);
    assert.equal(labelRequests, 0, 'label updates add no network requests');
    assert.deepEqual(refreshedLabels, {
      before:'测试番剧 · 第 08 集 · 日本語のタイトル',
      after:'测试番剧 · 第 08 集 · 补齐的中文标题',
      localPlaylist:'● 第 08 集 · 补齐的中文标题',
      onlineBefore:'测试番剧 · 第 8 集 · 日本語のタイトル',
      onlineAfter:'测试番剧 · 第 8 集 · 补齐的中文标题',
      onlinePlaylist:'● 第 8 集 · 补齐的中文标题',
      retained:true,
    });
    await page.route('**/api/webdav/sync', route => route.fulfill({json:{
      ok: true, settings: {collection_sort_modes: {'1':'rank'}},
      animes: [
        {id:12, name:'测试番剧', display_name:'测试番剧', collection_type:1, bgm_rank:2,
          episodes:[{key:'0:8', type:0, sort:8, name_cn:'坚果云收到的标题'}]},
        {id:99, name:'另一部番剧', display_name:'另一部番剧', collection_type:1, bgm_rank:1},
      ],
    }}));
    const syncRequests = [];
    const countSyncRequest = request => {
      const {pathname} = new URL(request.url());
      if (pathname.startsWith('/api/')) syncRequests.push(pathname);
    };
    page.on('request', countSyncRequest);
    const webdav = await page.evaluate(async () => {
      const file = {id:1, episode_key:'0:8'};
      Object.assign(offlineView, {playing:file, playingAnimeId:12, animeName:'测试番剧', local:{files:[file]}});
      openOfflinePlayerDialog();
      switchView('collection');
      await syncWebdav();
      const result = {
        order:state.animes.map(anime => anime.id),
        title:$('#pcStageTitle').textContent,
        playlist:$('#pcPlaylistMenu button').textContent,
      };
      closeOfflinePlayer();
      return result;
    });
    page.off('request', countSyncRequest);
    assert.deepEqual(webdav, {
      order:[99,12], title:'测试番剧 · 第 08 集 · 坚果云收到的标题', playlist:'● 第 08 集 · 坚果云收到的标题',
    });
    assert.deepEqual(syncRequests, ['/api/webdav/sync']);
    await page.route('**/api/timeline?**', route => route.fulfill({json:{days:[],available_themes:['watch'],has_more:false,next_offset:0}}));
    const jump = page.waitForRequest(r => r.url().includes('/api/timeline?') && r.url().includes('start=2026-11-16'));
    await page.evaluate(() => {
      state.statisticsPeriod = 'week'; state.statisticsType = 'watch';
      renderStatisticsChart([{label:'2026-W47',episodes:2}]);
      document.querySelector('.statistics-bar-item').click();
    });
    const timelineQuery = new URL((await jump).url()).searchParams;
    assert.equal(timelineQuery.get('end'), '2026-11-22');
    assert.equal(timelineQuery.get('theme'), 'watch');
    const dateButton = page.locator('#timelineDateButton');
    const datePanel = page.locator('#timelineDatePanel');
    assert.equal(await page.locator('.timeline-toolbar input[type=date]').count(), 0);
    assert.match(await dateButton.getAttribute('title'), /2026-11-16.*2026-11-22/);
    await dateButton.click();
    assert.equal(await datePanel.isVisible(), true);
    await datePanel.locator('#timelineDateEnd').fill('2026-12-01');
    await page.keyboard.press('Escape');
    await datePanel.waitFor({state:'hidden'});
    await dateButton.click();
    assert.equal(await datePanel.locator('#timelineDateEnd').inputValue(), '2026-11-22');
    await datePanel.locator('#timelineDateClear').click();
    await datePanel.waitFor({state:'hidden'});
    assert.equal(await dateButton.getAttribute('title'), '筛选日期');
    await page.locator('#writeNoteButton').click();
    await page.locator('#noteContent').fill('可恢复的感想');
    await page.locator('#closeComposer').click();
    assert.equal(await page.locator('#noteDraftActions').isVisible(), true);
    await page.evaluate(() => { $('#noteContent').value = ''; });
    await page.locator('#resumeNoteDraft').click();
    assert.equal(await page.locator('#noteContent').inputValue(), '可恢复的感想');
    await page.route('**/api/notes', route => route.fulfill({json:{ok:true}}));
    await page.locator('#noteComposer button[type=submit]').click();
    await page.locator('#noteComposer').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(() => localStorage.getItem(noteDraftKey())), null);
    const scope = await page.evaluate(() => {
      state.animes = [{id:1,collection_type:2,name:'示例番',air_date:'2026-11-01'}];
      state.collectionKind = 'builtin'; state.category = 1;
      state.search = '示例'; state.seasonFilters = new Set(['2025-01']);
      const before = filteredAnimes().length;
      $('#collectionSearchAll').click();
      const expanded = filteredAnimes().length;
      $('#collectionSearchRestore').click();
      return [before, expanded, filteredAnimes().length, [...state.seasonFilters]];
    });
    assert.deepEqual(scope, [0,1,0,['2025-01']]);
    const cardProgress = await page.evaluate(() => {
      const episodes = [
        ...Array.from({length:12}, (_, i) => ({type:0,key:`0:${i+1}`,sort:i+1})),
        {type:1,key:'1:1',sort:1},
        {type:2,key:'bgm:21',sort:1}, {type:2,key:'bgm:22',sort:2},
        {type:3,key:'bgm:31',sort:1}, {type:3,key:'bgm:32',sort:2},
      ];
      const anime = {episodes, watched_count:4, watched_episodes:['0:1','1:1','bgm:21','3:1']};
      const excluded = collectionCardProgress(anime);
      const rendered = animeCard({...anime, id:1, cover_url:'', display_name:'测试卡片'});
      state.settings.collection_exclude_oped_enabled = false;
      const included = collectionCardProgress(anime);
      const legacy = collectionCardProgress({episode_count:13,watched_count:0});
      return {excluded,included,legacy,showsProgress:rendered.includes('2 / 13')};
    });
    assert.deepEqual(cardProgress, {
      excluded:{total:13,watched:2,known:true}, included:{total:17,watched:4,known:true},
      legacy:{total:13,watched:0,known:true}, showsProgress:true,
    });
    const cold = await browser.newPage();
    let negotiated = false;
    await cold.route('**/api/bootstrap', route => {
      negotiated=route.request().headers()['x-handbook-collection']==='cards-v1';
      return route.fulfill({json:{...BOOTSTRAP,animes:[{id:1,collection_type:1,display_name:'test',
        watched_count:0,episode_rows:[['0:1',0,1,1,'01','2026-01-01','译名','原名','本篇',null,'24:00']]}]}});
    });
    await cold.goto(base);
    await cold.waitForFunction(()=>state.animes.length===1);
    assert(negotiated);
    assert.deepEqual(await cold.evaluate(()=>[state.animes[0].episodes[0].name_cn,state.animes[0].episodes[0].duration]),['译名','24:00']);
    assert.equal(await cold.locator('script[src*="collection-import.js"], script[src*="torrent-picker.js"]').count(),0);
    await cold.evaluate(()=>{document.querySelector('#collectionSearchModal').showModal();document.querySelector('#collectionImportButton').click()});
    await cold.waitForSelector('#collectionImportModal[open]');
    await cold.evaluate(()=>document.querySelector('#collectionImportModal').close());
    await cold.route('**/api/offline/torrent/preview',route=>route.fulfill({json:{files:[{index:0,name:'test.mp4',size:1}]}}));
    await cold.evaluate(()=>{window.pickerDone=pickTorrentFiles('test')});
    await cold.locator('.torrent-picker[open] [data-close]').first().click();
    assert.equal(await cold.evaluate(()=>window.pickerDone),false);
    await cold.close();
    console.log('App boot smoke: episode labels, statistics drilldown, note drafts, and collection search scope passed.');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
