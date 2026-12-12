// 下载入口：播放器里的「下载」+ 详情页「⋯ → 从网站下载」，两条路都进同一个选集对话框。
const fs = require('fs');
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const html = fs.readFileSync('static/index.html', 'utf8');
const source = fs.readFileSync('static/modules/online-playback.js', 'utf8');

// 1) 播放器按钮在线路工具条里，和「切换规则 / 打开原网页」同一行。
const optionsAt = html.indexOf('id="onlinePlayerOptions"');
assert(optionsAt > 0, '找不到在线播放工具条');
const buttonAt = html.indexOf('id="onlinePlayerDownload"', optionsAt);
const optionsEnd = html.indexOf('</div>', optionsAt);
assert(buttonAt > optionsAt && buttonAt < optionsEnd, '下载按钮必须放在 #onlinePlayerOptions 内');

// 2) 选集对话框的结构：列表、全选、确认按钮缺一不可。
const sheetAt = html.indexOf('id="episodeDownloadSheet"');
assert(sheetAt > 0, '缺少选集下载对话框');
for (const id of ['episodeDownloadList', 'episodeDownloadSelectAll', 'episodeDownloadConfirm', 'episodeDownloadHint']) {
  assert(html.includes(`id="${id}"`), `选集对话框缺少 ${id}`);
}

// 3) 详情页更多菜单：下载单独成组，磁力与网站两个入口并排，和「番剧」组分开。
const menuAt = html.indexOf('id="modernDetailMenu"');
assert(menuAt > 0, '找不到详情页更多菜单');
const siteAt = html.indexOf('id="openSiteDownload"', menuAt);
assert(siteAt > menuAt, '更多菜单缺少「从网站下载」');
assert(html.includes('找资源（磁力）'), '磁力入口要标明「磁力」，避免和网站下载混淆');
const downloadLabel = html.indexOf('>下载<', menuAt);
assert(downloadLabel > 0 && downloadLabel < siteAt, '下载分组标题要在两个下载入口之前');
assert(html.indexOf('>番剧<', menuAt) > siteAt, '「番剧」分组要独立于下载分组');

// 4) 交互接线：点下载先选集；单集走原接口，多集走批量接口。
assert(source.includes('"/api/offline/web-download-batch"'), '没有走批量下载接口');
assert(source.includes('"/api/offline/web-download"'), '单集接口丢了');
assert(source.includes('episode_key: `0:${row.number}`') && source.includes('episode_id: row.id'), '批量请求缺少集号与片源集 ID');
assert(source.includes('title: batchEpisodeTitle(session, row)'), '批量请求要按集提交各自的标题');
assert(source.includes('episodes.length === 1 && !preset'), '只有一集时应该直接下载，不弹空对话框');

// 5) 详情页入口复用同一套解析：先选站点/线路，再读选集，最后交给下载对话框。
assert(source.includes('$("#openSiteDownload")?.addEventListener("click"'), '详情页下载入口没有绑定');
assert(source.includes('mode: "download"'), '入口没有进入下载模式');
assert(source.includes('openDownloadSheet({') && source.includes('animeId: Number(anime.id) || 0'), '下载模式没有把选集交给下载对话框');
assert(source.includes('context.mode === "download"') && source.includes('downloadResult(item)'), '结果点击没有按模式分流');
assert(source.includes('play(catalogue, source, episode, anime.id'), '原来的播放路径不能丢');

// 退出播放器：回到「播放来源」，而不是掉回番剧详情。
const offlineSource = fs.readFileSync('static/modules/offline.js', 'utf8');
assert.ok(offlineSource.includes('resumePicker'), '关闭播放器后没有回到来源面板');
assert.ok(offlineSource.includes('reopenPicker: false'), '切本地播放时不该把来源面板又拉起来');

// 下载进度轮询：慢响应不许重叠，否则晚到的旧数据会把「已入库」改回「下载 42%」。
assert.ok(source.includes('let busy = false;') && source.includes('if (busy) return;'),
  '下载进度轮询要防止重叠');

const stubs = `
window.$ = (s, r = document) => r.querySelector(s);
window.$$ = (s, r = document) => [...r.querySelectorAll(s)];
window.state = { animes: [], progressAnime: null, settings: {} };
window.toast = (m) => { window.toasts = (window.toasts || []).concat(String(m)); };
window.api = async (url) => {
  if (String(url).includes('/api/playback/rules')) return { items: [], default_rule: '' };
  return {};
};
window.escapeHtml = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
window.episodeStorageKey = (k) => (typeof k === 'string' ? k : (k && k.key) || '');
window.storedEpisodeName = () => '';
window.storedPlaybackEpisodeName = () => '';
`;

const pickerDom = `
<dialog id="onlinePlaybackPicker">
  <h2 id="onlinePlaybackPickerTitle">播放来源</h2>
  <p id="onlineSourceAnime"></p>
  <p id="onlineRuleStatus"></p>
  <div id="onlinePlaybackResults"></div>
</dialog>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(pickerDom);
    await page.addScriptTag({ content: stubs + source });

    const token = await page.evaluate(() => playbackToken('/api/playback/stream/AbC-123_x/main'));
    assert.equal(token, 'AbC-123_x');
    assert.equal(await page.evaluate(() => playbackToken('https://example.com/a.mp4')), '');

    // 选集行：勾选态正确，集名里的尖括号被转义（集标题来自站点，不能当 HTML）。
    const row = await page.evaluate(() => episodePickRow({ label: '第 03 集 · <script>x</script>' }, 2, true));
    assert.ok(row.includes('data-pick="2"') && row.includes('checked'), '勾选态没有写进行里');
    assert.ok(row.includes('&lt;script&gt;'), '集名没有转义');
    assert.ok(!row.includes('<script>'), '集名被当成 HTML 插入');
    const plain = await page.evaluate(() => episodePickRow({ label: '第 01 集' }, 0, false));
    assert.ok(!plain.includes('checked'), '未勾选的行不该带 checked');

    // 下载模式：标题改成「从网站下载」，不再假装是播放来源。
    const downloadMode = await page.evaluate(async () => {
      const anime = {
        id: 9, display_name: '测试番',
        episodes: [{ key: '0:1', type: 0, sort: 1 }, { key: '0:8', type: 0, sort: 8 }],
        episode_count: 10, watched_episode_keys: ['0:8'],
      };
      await window.onlinePlayback.openAnime(anime, '', null, { choose: true, mode: 'download' });
      return {
        title: document.querySelector('#onlinePlaybackPickerTitle').textContent,
        open: document.querySelector('#onlinePlaybackPicker').open,
        animeLine: document.querySelector('#onlineSourceAnime').textContent,
      };
    });
    assert.equal(downloadMode.title, '从网站下载');
    assert.equal(downloadMode.open, true, '点入口要打开来源面板');
    assert.ok(downloadMode.animeLine.includes('测试番'), `面板要写明是哪一部，实际：${downloadMode.animeLine}`);

    // 播放模式仍是「播放来源」：别把原来的入口改了名。
    const playMode = await page.evaluate(async () => {
      document.querySelector('#onlinePlaybackPicker').close();
      const anime = {
        id: 9, display_name: '测试番',
        episodes: [{ key: '0:1', type: 0, sort: 1 }], episode_count: 10, watched_episode_keys: [],
      };
      await window.onlinePlayback.openAnime(anime, '', null, {});
      return document.querySelector('#onlinePlaybackPickerTitle').textContent;
    });
    assert.equal(playMode, '播放来源');

    await page.goto('about:blank');
    await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''));
    await page.addStyleTag({ content: fs.readFileSync('static/styles.css', 'utf8') });
    await page.addScriptTag({ content: stubs + source });
    await page.evaluate(async () => {
      const episodes = [
        { id: 'ep1', number: '1', title: '第一集', url: 'https://example.invalid/1' },
        { id: 'short', number: '', title: '缺集号' },
        { id: 'ep2', number: '2', title: '第二集', url: 'https://example.invalid/2' },
      ];
      const source = { id: 'line', name: '测试线路', episodes };
      window.lines = [source];
      const anime = { id: 9, display_name: '测试番', episodes: [{ key: '0:1' }, { key: '0:2' }] };
      state.animes = [anime];
      window.offlineView = {};
      for (const name of ['pcResetVideo', 'clearSubtitleSession', 'pcSetTitle', 'pcSetPlaybackState',
        'pcRefreshEpisodes', 'dmLoadFor', 'pcLoadVideo', 'openOfflinePlayerDialog']) window[name] = () => {};
      window.api = async (url, options) => {
        if (url.startsWith('/api/playback/rules')) return { items: [{ id: 'demo', name: '站点' }] };
        if (url.startsWith('/api/playback/search')) return { items: [{ id: 'site', title: '测试番' }] };
        if (url.startsWith('/api/playback/catalogue')) return { id: 'site', rule: 'demo', title: '测试番', sources: window.lines };
        if (url.startsWith('/api/playback/play')) return { url: '/api/playback/stream/test/main', format: 'file' };
        if (url.startsWith('/api/offline/state')) return window.mockState || {
          jobs: [{ source_kind: 'web', status: 'failed', episode_key: '0:2' }], ready_episodes: [],
        };
        if (url === '/api/offline/web-download-batch') {
          window.queuedDownload = JSON.parse(options.body);
          return { queued: 1, jobs: [] };
        }
        return {};
      };
      document.dispatchEvent(new Event('DOMContentLoaded'));
      document.querySelector('#jumpHistoryModal').showModal();
      await window.onlinePlayback.resume({ animeId: 9, providerId: 'site', sourceId: 'line', episodeId: 'ep1', rule: 'demo' });
      document.querySelector('#jumpHistoryModal').close();
    });
    await page.locator('#onlinePlayerDownload').evaluate(button => button.click());
    assert.equal(await page.locator('#episodeDownloadSheet').evaluate(dialog => dialog.open), true);
    assert.equal(await page.locator('#episodeDownloadList input[data-pick]').count(), 2);
    assert.match(await page.locator('#episodeDownloadStatus').textContent(), /跳过 1 条/);
    await page.waitForFunction(() => document.querySelector('[data-state="1"]')?.textContent === '下载失败');
    await page.locator('#episodeDownloadList [data-pick="0"]').uncheck();
    await page.locator('#episodeDownloadList [data-pick="1"]').check();
    await page.locator('#episodeDownloadConfirm').click();
    assert.deepEqual(await page.evaluate(() => window.queuedDownload.items), [{
      episode_key: '0:2', episode_id: 'ep2', title: '测试番 · 第 02 集 · 第二集 · 测试线路',
    }]);
    assert.equal(await page.locator('#onlinePlayerDownload').isEnabled(), true, '下载另一集不应禁用当前集按钮');

    const line = page.locator('#episodeDownloadSource');
    const picks = page.locator('#episodeDownloadList input');
    await page.evaluate(() => {
      window.lines[0].episodes.splice(1);
      window.lines.push({ id: 'other', name: '完整线路', episodes: [
        { id: 'seven', number: 7 }, { id: 'ep1', number: 1 },
      ] });
      window.lines.push({ id: 'broken', name: '坏线', episodes: [{ id: 'no', number: 1, playable: false }] });
      document.querySelector('#onlinePlayerDownload').click();
    });
    assert.equal(await line.inputValue(), 'line');
    assert.equal(await line.locator('option').last().evaluate(option => option.disabled), true);
    await line.selectOption('other');
    assert.equal(await picks.nth(1).isChecked(), true);
    await page.locator('#episodeDownloadConfirm').click();
    assert.equal(await page.evaluate(() => window.queuedDownload.source), 'other');
    assert.equal(await page.locator('#onlinePlayerSource').inputValue(), 'line');

    for (const watched of [1, 6, 12, 13]) {
      await page.setViewportSize({ width: watched === 13 ? 390 : 1024, height: 700 });
      await page.evaluate(async watched => {
        const anime = { ...state.animes[0], episode_count: watched === 13 ? 24 : 12, watched_episode_keys: ['0:' + watched] };
        window.lines = [6, 12].map(n => ({ id: n, name: '线路' + n,
          episodes: Array.from({ length: n }, (_, k) => ({ id: n + '-' + (k+1), number: k+1 })) }));
        window.mockState = { jobs: [{ source_kind: 'web', status: 'ready', episode_key: '0:1' }], ready_episodes: ['0:1'] };
        await window.onlinePlayback.openAnime(anime, '', null, { choose: true, mode: 'download' });
      }, watched);
      await page.locator('.online-source summary').click();
      await page.locator('.online-source-results button').click();
      assert.equal(await line.inputValue(), '12');
      assert.ok(await line.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
      if (watched >= 12) assert.equal(await page.locator('#episodeDownloadConfirm').isDisabled(), true);
      assert.equal(await picks.count(), 12);
      assert.equal(await picks.first().isDisabled(), true);
      assert.equal(await picks.nth(6).isChecked(), watched === 6);
      await line.selectOption('6');
      assert.equal(await picks.count(), 6);
      if (watched === 6) assert.equal(await page.locator('#episodeDownloadConfirm').isDisabled(), true);
      await line.selectOption('12');
      await page.locator('#episodeDownloadSelectAll').click();
      assert.equal(await page.locator('#episodeDownloadList input:checked').count(), 11);
      await page.locator('#episodeDownloadConfirm').click();
      assert.equal(await page.evaluate(() => queuedDownload.items[5].episode_id), '12-7');
    }
    assert.deepEqual(errors, []);
    console.log('ok: 详情页与播放器两个下载入口、选集对话框与批量请求都符合预期');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
