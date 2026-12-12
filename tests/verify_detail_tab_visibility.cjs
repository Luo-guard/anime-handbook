// 详情三个分栏的显示开关：人物 / 记录 / 评论 都要能关掉，且状态要能存下来。
// 评论还有第二个开关「评论使用独立分栏」：关掉它只是把评论挪回概览，不等于隐藏。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const { isolatedServer } = require('./isolated_server.cjs');

(async () => {
  const BASE = await isolatedServer();
  if (!BASE) return;
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings && 'detail_layout' in state.settings, null, { timeout: 20000 });

    const openDetail = async () => {
      await page.evaluate(async () => {
        if (!state.animes?.length) state.animes = (await (await fetch('/api/animes')).json()).animes;
        const anime = state.animes.find((item) => String(item.id) === '312537') || state.animes[0];
        openProgress(anime.id);
        await new Promise((resolve) => setTimeout(resolve, 1400));
      });
    };
    const tabs = () => page.evaluate(() => ({
      characters: document.querySelector('#charactersDetailTab').classList.contains('hidden'),
      records: document.querySelector('#recordsDetailTab').classList.contains('hidden'),
      comments: document.querySelector('#commentsDetailTab').classList.contains('hidden'),
      commentsSection: document.querySelector('#detailComments').classList.contains('hidden'),
    }));
    const openSettings = async () => {
      await page.evaluate(() => document.querySelector('#progressModal')?.close());
      await page.click('#settingsButton');
      await page.waitForTimeout(600);
      await page.evaluate(() => document.querySelector('[data-settings-tab="detail"]')?.click());
      await page.waitForTimeout(450);
    };
    const save = async () => {
      await page.evaluate(() => document.querySelector('#saveSettings')?.click());
      await page.waitForTimeout(1400);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => typeof state !== 'undefined' && state.settings && 'detail_layout' in state.settings, null, { timeout: 20000 });
    };

    await openDetail();
    const initial = await tabs();
    console.log('初始:', JSON.stringify(initial));

    // 三个开关全部关掉
    await openSettings();
    for (const id of ['#showCharacterTabInput', '#detailRecordsTabInput', '#detailCommentsVisibleInput']) {
      const input = await page.$(id);
      assert.ok(input, `设置里找不到 ${id}`);
      if (await input.isChecked()) await input.uncheck({ force: true });
    }
    await save();
    await openDetail();
    const hidden = await tabs();
    console.log('全关后:', JSON.stringify(hidden));
    assert.equal(hidden.characters, true, '关掉后「人物」分栏应隐藏');
    assert.equal(hidden.records, true, '关掉后「记录」分栏应隐藏');
    assert.equal(hidden.comments, true, '关掉后「评论」分栏应隐藏');
    assert.equal(hidden.commentsSection, true, '关掉后概览里的评论区应隐藏');

    // 恢复
    await openSettings();
    for (const id of ['#showCharacterTabInput', '#detailRecordsTabInput', '#detailCommentsVisibleInput']) {
      const input = await page.$(id);
      if (!(await input.isChecked())) await input.check({ force: true });
    }
    await save();
    await openDetail();
    const restored = await tabs();
    console.log('恢复后:', JSON.stringify(restored));
    assert.equal(restored.commentsSection, false, '恢复后评论区应回到详情里');
    console.log('详情分栏开关：人物 / 记录 / 评论 三处都能隐藏并恢复。');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
