// 自动连播：设置 › 播放设置 › 自动连播
// - 开：当前集播完自动播播放列表的下一集
// - 关：播完停在原地
// - 最后一集：不循环，停住
// 这里用「手动派发 ended」验证状态机，不依赖真实编码好的视频尾帧。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const { isolatedServer } = require('./isolated_server.cjs');

(async () => {
  const BASE = await isolatedServer();
  if (!BASE) return;
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings && 'detail_layout' in state.settings, null, { timeout: 20000 });

    const ready = await page.evaluate(async () => {
      state.animes = (await (await fetch('/api/animes')).json()).animes;
      for (const anime of state.animes.slice(0, 12)) {
        state.progressAnime = anime;
        openProgress(anime.id);
        await new Promise((r) => setTimeout(r, 900));
        openOffline();
        await new Promise((r) => setTimeout(r, 1800));
        const files = (offlineView.local?.files || []).filter((f) => f.exists !== false);
        if (files.length >= 2) {
          playLocalFile(files[0].id);
          await new Promise((r) => setTimeout(r, 2200));
          return true;
        }
        document.querySelector('#offlineModal')?.close();
      }
      return false;
    });
    if (!ready) {
      console.log('SKIP 没有至少两集本地文件，无法验证自动连播');
      return;
    }

    const current = () => page.evaluate(() => ({
      id: offlineView.playing?.id,
      index: pcPlaylist().index,
      total: pcPlaylist().files.length,
    }));
    const fireEnded = () => page.evaluate(() => {
      document.querySelector('#offlineVideo').dispatchEvent(new Event('ended'));
    });
    const setAutoplay = (value) => page.evaluate(async (value) => {
      await fetch('/api/settings', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player_autoplay_next: value }),
      });
      state.settings.player_autoplay_next = value;
    }, value);

    const start = await current();
    assert.ok(start.index >= 0, '当前集不在播放列表里');

    // 1) 开着：播完切下一集
    await setAutoplay(true);
    await fireEnded();
    await page.waitForTimeout(1500);
    const advanced = await current();
    assert.notEqual(advanced.id, start.id, '开着自动连播时应切到下一集');

    // 2) 关掉：播完停住
    await setAutoplay(false);
    const beforeOff = await current();
    await fireEnded();
    await page.waitForTimeout(1200);
    const stayed = await current();
    assert.equal(stayed.id, beforeOff.id, '关掉自动连播后不该切集');

    // 3) 最后一集：不循环
    await setAutoplay(true);
    const tailId = await page.evaluate(() => {
      const files = pcPlaylist().files;
      playLocalFile(files[files.length - 1].id);
      return files[files.length - 1].id;
    });
    await page.waitForTimeout(1800);
    await fireEnded();
    await page.waitForTimeout(900);
    const last = await current();
    assert.equal(last.id, tailId, '最后一集播完应停住，不能绕回第一集');

    console.log('自动连播验证通过：开→下一集，关→停住，末集→不循环');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
