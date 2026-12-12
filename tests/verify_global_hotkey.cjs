// Verify the browser entry point without sending a real desktop keystroke.
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { isolatedServer } = require('./isolated_server.cjs');

(async () => {
  const base = await isolatedServer();
  if (!base) return;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let launches = 0;
    await page.route('**/api/quick-record/open', route => {
      assert.equal(route.request().method(), 'POST');
      launches++;
      return route.fulfill(launches === 1
        ? { status: 502, json: { ok: false, message: '无法启动独立写记录窗口' } }
        : { status: 200, json: { ok: true, spawn: { mode: 'native' } } });
    });
    await page.goto(base);
    await page.locator('#settingsButton').click();
    await page.locator('[data-settings-tab="keyboard"]').click();
    const openWindow = page.locator('#openQuickRecordWindow');
    await openWindow.click();
    await page.getByText('打不开写记录窗口：无法启动独立写记录窗口', { exact: true }).waitFor();
    assert(await openWindow.isEnabled());
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/quick-record/open') && response.ok()),
      openWindow.click(),
    ]);
    assert.equal(launches, 2);
    assert.equal(await page.locator('#quickRecordDialog').isVisible(), false, 'the launcher uses a separate window');
    console.log('Quick record launcher passed: error feedback, retry and native launch request');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
