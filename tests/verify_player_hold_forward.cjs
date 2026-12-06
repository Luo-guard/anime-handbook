// 按住快进（对齐 Kazumi）：轻点跳一档、按住临时提速、松手恢复原速。
// 只验证播放器内的键盘状态机，不需要真实视频文件——倍速是 <video> 上的可观察属性。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const BASE = process.env.HANDBOOK_TEST_URL || 'http://127.0.0.1:43127';

const press = (type, repeat = false) => `
  document.dispatchEvent(new KeyboardEvent('${type}', {
    key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true, repeat: ${repeat},
  }));
`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e)));
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings, null, { timeout: 20000 });

    await page.evaluate(() => {
      openOfflinePlayerDialog();
      window.__seeks = [];
      window.pcSeekBy = (delta) => { window.__seeks.push(delta); };
      const video = document.querySelector('#offlineVideo');
      video.playbackRate = 1;
    });

    // 1) 按下但还没到长按阈值：不应立刻提速
    await page.evaluate(press('keydown'));
    await page.waitForTimeout(80);
    const early = await page.evaluate(() => document.querySelector('#offlineVideo').playbackRate);
    assert.equal(early, 1, `刚按下不应提速，实际 ${early}`);

    // 2) 按住超过阈值：提速到 2x，并出现提示
    await page.waitForTimeout(320);
    const holding = await page.evaluate(() => ({
      rate: document.querySelector('#offlineVideo').playbackRate,
      hint: document.querySelector('#pcHoldHint')?.dataset.on,
      hintText: document.querySelector('#pcHoldHint')?.textContent,
    }));
    console.log('按住中:', JSON.stringify(holding));
    assert.equal(holding.rate, 2, `按住应提速到 2x，实际 ${holding.rate}`);
    assert.equal(holding.hint, '1', '按住时没显示加速提示');
    assert.match(holding.hintText || '', /2x/, '提示里没有倍速');

    // 3) 系统连发不应把计时器重置或重复提速
    await page.evaluate(press('keydown', true));
    await page.waitForTimeout(60);
    const stillHolding = await page.evaluate(() => document.querySelector('#offlineVideo').playbackRate);
    assert.equal(stillHolding, 2, '连发时倍速不该抖动');

    // 4) 松手：恢复原速、提示消失、且不额外跳转
    await page.evaluate(press('keyup'));
    await page.waitForTimeout(60);
    const released = await page.evaluate(() => ({
      rate: document.querySelector('#offlineVideo').playbackRate,
      hint: document.querySelector('#pcHoldHint')?.dataset.on,
      seeks: window.__seeks.slice(),
    }));
    console.log('松手后:', JSON.stringify(released));
    assert.equal(released.rate, 1, `松手应恢复 1x，实际 ${released.rate}`);
    assert.equal(released.hint, '0', '松手后提示没消失');
    assert.deepEqual(released.seeks, [], '按住模式松手不应再跳转');

    // 5) 轻点：只跳一档，不提速
    await page.evaluate(() => { window.__seeks = []; });
    await page.evaluate(press('keydown'));
    await page.waitForTimeout(60);
    await page.evaluate(press('keyup'));
    await page.waitForTimeout(60);
    const tapped = await page.evaluate(() => ({
      rate: document.querySelector('#offlineVideo').playbackRate,
      seeks: window.__seeks.slice(),
    }));
    console.log('轻点后:', JSON.stringify(tapped));
    assert.equal(tapped.rate, 1, '轻点不应改变倍速');
    assert.deepEqual(tapped.seeks, [5], '轻点应跳 5 秒');

    // 6) 按住期间窗口失焦（松手事件丢失）：兜底要还原
    await page.evaluate(press('keydown'));
    await page.waitForTimeout(320);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(60);
    const blurred = await page.evaluate(() => document.querySelector('#offlineVideo').playbackRate);
    assert.equal(blurred, 1, `失焦后应还原 1x，实际 ${blurred}`);

    // 7) 按住不足 220ms 就失焦：不能当成「轻点」去跳 5 秒
    //    （真实场景：按下方向键的瞬间切窗口/点别的应用）
    await page.evaluate(() => { window.__seeks = []; });
    await page.evaluate(press('keydown'));
    await page.waitForTimeout(80);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(280);
    const earlyBlur = await page.evaluate(() => ({
      seeks: window.__seeks,
      rate: document.querySelector('#offlineVideo').playbackRate,
    }));
    assert.deepEqual(earlyBlur.seeks, [], `早失焦不应触发跳转，实际 ${JSON.stringify(earlyBlur.seeks)}`);
    assert.equal(earlyBlur.rate, 1, `早失焦不应改倍速，实际 ${earlyBlur.rate}`);

    // 8) 按住提速中失焦：还原倍速且不跳转
    await page.evaluate(() => { window.__seeks = []; });
    await page.evaluate(press('keydown'));
    await page.waitForTimeout(320);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(120);
    const boostBlur = await page.evaluate(() => ({
      seeks: window.__seeks,
      rate: document.querySelector('#offlineVideo').playbackRate,
    }));
    assert.deepEqual(boostBlur.seeks, [], '提速中失焦也不该跳转');
    assert.equal(boostBlur.rate, 1, '提速中失焦应还原倍速');

    assert.deepEqual(errors, [], '页面有未捕获错误: ' + errors.join(' | '));
    console.log('\n按住快进验证通过。');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
