// 独立小窗（快捷键在没有页面时弹出的那个）：落地即弹卡片，记完自己退场。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const BASE = process.env.HANDBOOK_TEST_URL || 'http://127.0.0.1:43127';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 900, height: 520 } })).newPage();
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e)));
    // 小窗落地时浏览器一般不允许页面自己关（不是脚本打开的），这里只验证「它会去关」。
    await page.addInitScript(() => {
      window.__closed = 0;
      window.close = () => { window.__closed += 1; };
      if (new URLSearchParams(location.search).get('chrome') === 'qt') {
        window.__moves = [];
        let alwaysOnTop = true;
        window.qt = { webChannelTransport: {} };
        window.QWebChannel = function(_transport, ready) {
          ready({ objects: { hb: {
            moveBy: (x, y) => window.__moves.push([x, y]),
            closeWindow: () => { window.__closed += 1; },
            isAlwaysOnTop: (callback) => callback(alwaysOnTop),
            setAlwaysOnTop: (value, callback) => { alwaysOnTop = value; callback(alwaysOnTop); },
          } } });
        };
      }
    });
    await page.goto(`${BASE}/#quick-record`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings, null, { timeout: 20000 });

    // 1) 带 #quick-record 落地 → 记录框自动打开，且 hash 被清掉（防止刷新再弹）
    await page.waitForFunction(() => !!document.querySelector('#quickRecordDialog[open]'), null, { timeout: 8000 });
    const opened = await page.evaluate(() => ({
      open: !!document.querySelector('#quickRecordDialog[open]'),
      hash: location.hash,
    }));
    console.log('落地即弹:', opened.open, '| hash 已清:', opened.hash === '');
    assert.equal(opened.open, true, '#quick-record 落地没打开记录框');
    assert.equal(opened.hash, '', 'hash 没清掉，刷新会再弹一次');

    // 2) 关掉记录框（保存后走的就是这条）→ 小窗请求关闭自己
    await page.evaluate(() => document.querySelector('#quickRecordDialog').close('saved'));
    await page.waitForTimeout(400);
    const closed = await page.evaluate(() => window.__closed);
    console.log('close() 调用次数:', closed);
    assert.ok(closed >= 1, '记录框关掉后没有关闭小窗');

    // 3) 普通页面（没有 hash）不受影响
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings, null, { timeout: 20000 });
    await page.waitForTimeout(500);
    const normal = await page.evaluate(() => ({
      dialog: !!document.querySelector('#quickRecordDialog[open]'),
      closed: window.__closed,
    }));
    console.log('普通落地: 记录框=' + normal.dialog + ' 关闭调用=' + normal.closed);
    assert.equal(normal.dialog, false, '普通打开页面不应该自动弹记录框');
    assert.equal(normal.closed, 0, '普通页面不该调用 window.close');

    await page.evaluate(() => openQuickRecord());
    const card = page.locator('#quickRecordDialog');
    const pin = card.getByRole('button', { name: '窗口置顶' });
    assert.equal(await pin.isVisible(), false);
    const heading = card.locator('.composer-heading');
    assert.equal(await card.evaluate(node => getComputedStyle(node, '::backdrop').backdropFilter), 'none');
    const start = await card.boundingBox();
    assert.equal((await heading.boundingBox()).y, start.y);
    await page.mouse.move(start.x + start.width / 2, start.y + 3);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + 44, start.y + 36, { steps: 5 });
    await page.mouse.up();
    const moved = await card.boundingBox();
    assert.equal(Math.round(moved.x - start.x), 44);
    assert.equal(Math.round(moved.y - start.y), 33);

    const content = card.locator('#noteContent');
    await content.fill('拖动卡片后仍能编辑');
    await content.press('Control+a');
    assert.equal(await content.evaluate(node => node.selectionEnd - node.selectionStart), '拖动卡片后仍能编辑'.length);
    await card.getByRole('button', { name: '关闭' }).click();
    await card.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#quickRecordDialog').classList.contains('quick-record-moved'));
    assert.equal(await page.evaluate(() => window.__closed), 0);

    await page.goto(`${BASE}/?window=quick&chrome=qt#quick-record`);
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.evaluate(node => getComputedStyle(node).borderTopLeftRadius), '20px');
    assert.equal(await page.locator('html').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('body').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal((await heading.boundingBox()).y, 0);
    await pin.waitFor({ state: 'visible' });
    assert.equal(await pin.getAttribute('aria-pressed'), 'true');
    assert.equal(await pin.getAttribute('title'), '取消置顶');
    await content.fill('切换置顶时保留正文');
    await pin.click();
    assert.equal(await pin.getAttribute('aria-pressed'), 'false');
    assert.equal(await pin.getAttribute('title'), '设为置顶');
    await pin.click();
    assert.equal(await pin.getAttribute('aria-pressed'), 'true');
    assert.equal(await content.inputValue(), '切换置顶时保留正文');
    await page.mouse.move(330, 3);
    await page.mouse.down();
    await page.mouse.move(370, 28, { steps: 5 });
    await page.mouse.up();
    const offset = await page.evaluate(() => window.__moves.reduce(([x, y], [dx, dy]) => [x + dx, y + dy], [0, 0]));
    assert.deepEqual(offset, [40, 25]);
    await card.getByRole('button', { name: '关闭' }).click();
    await page.waitForFunction(() => window.__closed === 1);

    assert.deepEqual(errors, [], '页面有未捕获错误: ' + errors.join(' | '));
    console.log('\n独立小窗验证通过。');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
