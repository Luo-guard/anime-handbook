const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:390,height:740}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(fs.readFileSync('static/index.html','utf8').replace(/<script[\s\S]*?<\/script>|<link[^>]*>/g,''));
    await page.addStyleTag({content:fs.readFileSync('static/styles.css','utf8')});
    await page.addScriptTag({content:`
      const $ = (s, root = document) => root.querySelector(s);
      const $$ = (s, root = document) => [...root.querySelectorAll(s)];
      const escapeHtml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
      const state = {settings:{},active_profile:{id:'first'},animes:[
        {id:11,display_name:'例子',air_date:'2025-01-01'},
        {id:12,display_name:'例子 第二季',air_date:'2026-10-02'},
        {id:13,display_name:'单独的作品',air_date:'2026-04-02'},
      ]};
      const toast = () => {};
      ${fs.readFileSync('static/modules/offline.js','utf8')}
      const calls = [];
      let releaseOld, resourceFirst = null;
      const rows = title => ({items:[{title,torrent_url:'magnet:?xt=test',group:'测试组'}]});
      async function api(path, options) {
        if (path === '/api/offline/torrent/preview') {
          return {hash:'fixture', preview_tag:'owner', files:[{name:'01.mkv',index:0,size:500}]};
        }
        calls.push({path,body:options?.body && JSON.parse(options.body)});
        if (path === '/api/offline/subscriptions') {
          return {items:[{id:5, anime_id:11, keyword:'例子', enabled:true, episodes:{1:"已入库",2:"缺资源"}, resource_first:resourceFirst}]};
        }
        if (path === '/api/offline/subscribe' && calls.at(-1).body.id === 5) {
          resourceFirst = calls.at(-1).body.resource_first;
        }
        if (path.startsWith('/api/offline/search?')) {
          const query = new URL(path,'https://example.com').searchParams.get('q');
          if (query === '慢请求') return new Promise(resolve => { releaseOld = () => resolve(rows('已过期结果')); });
          return rows(query);
        }
        return {ok:true};
      }
      ${fs.readFileSync('static/modules/torrent-picker.js','utf8')}
      ${fs.readFileSync('static/modules/library-view.js','utf8')}
    `});
    assert.deepEqual(errors, []);
    await page.evaluate(() => {
      document.querySelector('#libraryView').classList.add('active');
      switchLibraryTab('search');
    });
    const query = page.locator('#libSearchQuery');
    const target = page.getByLabel('关联番剧', {exact:true});
    const download = page.locator('#libSearchResults .lib-download');
    const subscribe = page.locator('#libSearchResults .lib-subscribe');
    async function search(value) {
      await query.fill(value);
      await query.press('Enter');
      await page.locator('#libSearchResults').getByText(value, {exact:true}).waitFor();
    }
    await search('例子');
    assert.equal(await target.inputValue(), '');
    assert.match(await target.locator('option[value="12"]').textContent(), /第二季.*2026-10 首播/);
    assert.equal(await download.isDisabled(), true);
    assert.equal(await subscribe.isDisabled(), true);
    await target.selectOption('12');
    await download.click();
    await page.locator('.torrent-picker [data-confirm]').click();
    await page.getByText('已提交',{exact:true}).waitFor({timeout:3000});
    assert.deepEqual(await page.evaluate(() => calls.at(-1).body.files), [0]);
    await target.selectOption('11');
    await subscribe.click();
    assert.deepEqual(await page.evaluate(() => calls.map(({path,body}) => [path.split('?')[0],body?.anime_id])), [
      ['/api/offline/search',undefined], ['/api/offline/torrent/commit',12], ['/api/offline/subscribe',11],
    ]);
    await search('完全不匹配');
    assert.equal(await download.isDisabled(), true);
    await target.selectOption('13');
    assert.equal(await download.isEnabled(), true);
    await search('单独的作品');
    assert.equal(await target.inputValue(), '13');
    await query.fill('慢请求');
    await query.press('Enter');
    await search('例子 第二季');
    await page.evaluate(() => releaseOld());
    assert.equal(await page.locator('#libSearchResults b').textContent(), '例子 第二季');
    assert.equal(await target.inputValue(), '12');
    await query.fill('换个关键词');
    assert.equal(await target.isVisible(), false);
    assert.equal(await download.count(), 0);
    await page.evaluate(() => {
      offlineView.items = rows('取消测试').items;
      offlineView.searchAnimeId = 12;
      renderOfflineList();
      window.finished = startOfflineDownload(0);
    });
    await page.locator('.torrent-picker .modal-actions [data-close]').click({timeout:3000});
    await page.evaluate(() => window.finished);
    assert.equal(await page.evaluate(() => calls.at(-1).path), '/api/offline/torrent/discard');
    const retry = page.locator('#offlineList .offline-download');
    assert.equal(await retry.isEnabled(), true, '取消选文件后应该可以重新下载');
    assert.equal(await retry.textContent(), '下载');
    await page.evaluate(() => switchLibraryTab('subs'));
    for (const value of ['13', '']) {
      await page.locator('#libSubList summary').click();
      await page.locator('.lib-sub-number input').fill(value);
      await page.locator('.lib-sub-number button').click();
      await page.locator('#libSubList details:not([open])').waitFor();
      assert.equal(await page.locator('#libSubList summary').textContent(), '资源首集编号 · ' + (value || '自动'));
      assert.deepEqual(await page.evaluate(() => calls.at(-2).body), {id:5,resource_first:value ? 13 : null});
    }
    assert.deepEqual(errors, []);
    await page.locator('#libFollowPreferences').click({timeout:2500});
    await page.locator('.follow-picker-list button').click({timeout:2500});
    assert.match(await page.locator('.follow-dialog[open] header').innerText(),/例子/);
    await page.keyboard.press('Escape');
    await page.locator('[data-episodes]').click();
    await page.locator('.follow-dialog input').check();
    assert.equal(await page.locator('.follow-dialog .follow-chip').count(), 1);
    await page.keyboard.press('Escape');
    await page.locator('[data-policy]').click();
    await page.locator('.follow-dialog select[name=quality]').selectOption('1080');
    await page.locator('.follow-dialog input[name=cross]').check();
    assert(await page.locator('.follow-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    const editor = page.locator('.follow-preferences');
    await editor.locator('[name=wait]').fill('6');
    await editor.getByText('自动处理', {exact:true}).click();
    await editor.locator('[name=fallback]').check();
    await editor.getByText('RSS 订阅源', {exact:true}).click();
    await editor.locator('[name=feeds]').fill('https://example.org/rss');
    await editor.getByText('下载与选种', {exact:true}).click();
    assert.match(await editor.locator('.follow-wait-note').innerText(), /6 小时/);
    assert(await editor.locator('[name=cross]').isChecked());
    await page.locator('.follow-dialog footer button').click();
    await page.locator('.follow-dialog').waitFor({state:'detached'});
    const prefs = await page.evaluate(() => calls.at(-2).body.policy);
    assert.equal(prefs.wait, 6);
    assert.equal(prefs.fallback, true);
    assert.equal(prefs.feeds, 'https://example.org/rss');
    assert.equal(prefs.cross, true);
    assert.equal(prefs.quality, '1080');
    assert.equal(prefs.upgrade, false);
    assert.deepEqual(errors, []);
    console.log('Resource search: ambiguous and manual targets, confirmed download/subscription IDs, one-hit default and stale results passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
