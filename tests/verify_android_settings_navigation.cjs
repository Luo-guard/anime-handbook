const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const calls = window.calls = { discovery: [], status: [], sync: [], deletions: [], legacy: [], saves: [] };
      let pcUrl = '';
      window.confirm = () => true;
      window.AndroidHandbook = {
        state: () => JSON.stringify({ tables: { anime: [], events: [], settings: [] } }),
        config: () => '{}', pcGalleryUrl: () => pcUrl,
        savePcGalleryUrl: url => { pcUrl = url; return true; },
        saveUiState: snapshot => calls.saves.push(JSON.parse(snapshot)),
        discoverPc: () => calls.legacy.push('discovery'),
        syncStatus: () => calls.legacy.push('status'),
        syncNow: () => calls.legacy.push('sync'),
      };
      window.AndroidPlayer = {
        discoverPc: id => calls.discovery.push(id),
        pcGet(id, relative) {
          if (relative === 'api/sync-status') calls.status.push({ id, pcUrl });
          else setTimeout(() => HandbookPc.result(id, '{"ok":true,"days":[]}', null), 0);
        },
        pcPost(id, relative) {
          if (relative === 'api/sync') calls.sync.push({ id, pcUrl });
        },
        scanMedia() {
          HandbookMobile.renderOfflineLibrary({ folders: [{ name: '离线测试', files: [{
            episode: 1, name: '第 01 集.mp4', source: 'download', target: '/demo/video.mp4',
          }] }] });
        },
        deleteLocalMedia: raw => calls.deletions.push(JSON.parse(raw)),
      };
    });
    const repo = path.resolve(__dirname, '..');
    await page.route('http://mobile.test/**', route => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(repo, /^(modules|vendor)\//.test(name) ? 'static' : 'android/app/src/main/assets', name);
      return fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    });
    await page.goto('http://mobile.test/');

    const navigate = async view => {
      const tab = page.locator(`nav [data-page="${view}"]`);
      await tab.click();
      assert.equal(await tab.getAttribute('aria-current'), 'page');
    };
    await navigate('settings');
    await page.waitForFunction(() => window.calls.discovery.length === 1, null, { timeout: 3000 });
    for (const view of ['home', 'schedule', 'records', 'stats', 'settings']) await navigate(view);
    assert.equal(await page.locator('#pcFind').isDisabled(), true);
    assert.equal(await page.evaluate(() => window.calls.status.length), 0, 'No status request before pairing');

    await page.locator('.pc-manual summary').click();
    const setPc = async url => {
      await page.locator('#pcGalleryUrl').fill(url);
      await page.getByRole('button', { name: '保存地址' }).click();
    };
    await setPc('http://first.test/');
    await page.evaluate(() => {
      HandbookPc.result(window.calls.discovery[0], '{"url":"http://late.test/","name":"迟到的电脑"}', null);
    });
    assert.equal(await page.locator('#pcGalleryUrl').inputValue(), 'http://first.test/');
    await setPc('http://second.test/');
    await page.evaluate(() => {
      HandbookPc.result(window.calls.status[1].id, '{"status":{"configured":true,"last_synced_at":"2026-12-10T21:00:00"}}', null);
      HandbookPc.result(window.calls.status[0].id, '{"status":{"configured":false}}', null);
    });
    assert.equal(await page.locator('#pcSyncState').innerText(), '上次同步 12-10 21:00');

    await page.locator('#pcSyncNow').click();
    await navigate('home');
    await navigate('settings');
    assert.equal(await page.locator('#pcSyncNow').isDisabled(), true);
    assert.equal(await page.locator('#pcSyncState').innerText(), '正在让电脑同步…');
    assert.equal(await page.evaluate(() => window.calls.sync.length), 1);
    await page.evaluate(() => {
      HandbookPc.result(window.calls.sync[0].id, '{"ok":false,"message":"需要在电脑上处理冲突"}', null);
    });
    assert.equal(await page.locator('#pcSyncState').innerText(), '电脑同步未完成');
    assert.equal(await page.locator('#pcSyncDetail').innerText(), '需要在电脑上处理冲突');
    assert.equal(await page.locator('#pcSyncNow').isDisabled(), false);

    await page.locator('#pcSyncNow').click();
    await navigate('records');
    await page.evaluate(() => {
      HandbookPc.result(window.calls.sync[1].id, '{"ok":true}', null);
    });
    assert.equal(await page.locator('nav [data-page="records"]').getAttribute('aria-current'), 'page');
    const persistence = await page.evaluate(() => {
      const before = window.calls.saves.length;
      showPage('home');
      persistUi();
      persistUi();
      return window.calls.saves.slice(before).map(snapshot => snapshot.page);
    });
    assert.deepEqual(persistence, ['home'], 'Navigation writes one UI snapshot and drops unchanged saves');

    await navigate('settings');
    await page.locator('#pcFind').click();
    await page.evaluate(() => {
      HandbookPc.result(window.calls.discovery.at(-1), '{"url":"http://found.test/","name":"找到的电脑","source":"lan"}', null);
    });
    assert.match(await page.locator('#pcStatus').innerText(), /已找到 找到的电脑/);
    assert.equal(await page.evaluate(() => window.calls.status.at(-1).pcUrl), 'http://found.test/');
    await page.evaluate(() => HandbookPc.result(window.calls.status.at(-1).id, null, '电脑没有响应'));
    assert.equal(await page.locator('#pcSyncState').innerText(), '读取电脑同步状态失败');
    assert.equal(await page.locator('.pc-dot.on').count(), 0);
    await page.locator('.pc-manual summary').click();
    await setPc('http://old.test/pair/');
    await page.evaluate(() => HandbookPc.result(window.calls.status.at(-1).id, null, '连接失败'));
    await page.waitForFunction(() => window.calls.discovery.length === 3);
    await page.evaluate(() => HandbookPc.result(window.calls.discovery.at(-1),
      '{"url":"http://new.test/pair/","source":"lan"}', null));
    assert.equal(await page.locator('#pcGalleryUrl').inputValue(),'http://new.test/pair/');
    assert.equal(await page.locator('#pcUrlText').innerText(),'http://new.test');
    await page.evaluate(() => HandbookPc.result(window.calls.status.at(-1).id, '{"ok":true,"status":{}}', null));
    assert.equal(await page.locator('.pc-dot.on').count(), 1);
    await setPc('http://old.test/pair/');
    await page.evaluate(() => HandbookPc.result(window.calls.status.at(-1).id, null, '连接失败'));
    await page.waitForFunction(() => window.calls.discovery.length === 4);
    await page.evaluate(() => HandbookPc.result(window.calls.discovery.at(-1),
      '{"url":"http://unrelated.test/other/","source":"lan"}', null));
    assert.equal(await page.locator('#pcGalleryUrl').inputValue(),'http://old.test/pair/');
    assert.equal(await page.locator('.pc-dot.on').count(), 0);
    await navigate('home');

    await page.getByRole('button', { name: '本机视频' }).click();
    await page.locator('#mpOfflineManage').click();
    const remove = page.locator('#mpOfflineList [data-del-index]');
    await remove.click();
    assert.equal(await remove.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.calls.deletions), [[{ source: 'download', target: '/demo/video.mp4' }]]);
    await page.locator('#mpOfflineBack').click();
    await navigate('stats');
    await page.evaluate(() => HandbookMobile.completeMediaDelete(1, 0));
    assert.equal(await page.locator('nav [data-page="stats"]').getAttribute('aria-current'), 'page');
    assert.deepEqual(await page.evaluate(() => window.calls.legacy), []);
    assert.deepEqual(errors, []);
    console.log('Android settings navigation passed: pending discovery/status/sync/deletion, late replies and one UI save per navigation');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
