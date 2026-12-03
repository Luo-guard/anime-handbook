// 详情弹窗切分栏时高度必须稳住：切到「记录」「人物」「评论」不能缩成小卡片。
// 基准是打开时概览的整窗高度；内容更长的栏在卡片内部滚动，底部按钮始终可见。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const BASE = process.env.HANDBOOK_TEST_URL || 'http://127.0.0.1:43127';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings && 'detail_layout' in state.settings, null, { timeout: 20000 });

    // 挑一部集数够多的番：集数太少时概览本来就很矮，按设计不锁高度。
    const picked = await page.evaluate(async () => {
      const payload = await (await fetch('/api/animes')).json();
      const list = payload.animes || payload;
      state.animes = list;
      const candidates = list
        .filter((item) => (item.episode_count || 0) >= 12)
        .sort((a, b) => (b.episode_count || 0) - (a.episode_count || 0))
        .slice(0, 12);
      for (const anime of candidates) {
        openProgress(anime.id);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const panel = document.querySelector('#overviewDetailPanel');
        const height = panel ? Math.round(panel.getBoundingClientRect().height) : 0;
        console.log(`  试 ${anime.display_name}（${anime.episode_count} 集）概览面板 ${height}px`);
        if (height >= 200) return {id: anime.id, title: anime.display_name, eps: anime.episode_count};
      }
      return null;
    });
    assert.ok(picked, '没有找到集数足够的番剧，无法验证分栏高度');

    const measure = () => page.evaluate(() => {
      const modal = document.querySelector('#progressModal').getBoundingClientRect();
      const footer = document.querySelector('#detailRecordFooter').getBoundingClientRect();
      return {
        height: Math.round(modal.height),
        footerVisible: footer.bottom <= modal.bottom + 1,
        locked: document.querySelector('#progressModal').classList.contains('is-height-fixed'),
      };
    });

    // 高度是在「第一次切换分栏」那一刻锁定的，所以概览这里还不带 is-height-fixed。
    const overview = await measure();

    for (const [tab, label] of [['records', '记录'], ['characters', '人物'], ['comments', '评论']]) {
      await page.evaluate((value) => switchDetailTab(value), tab);
      await page.waitForTimeout(700);
      const current = await measure();
      assert.ok(
        Math.abs(current.height - overview.height) <= 2,
        `${label}分栏高度 ${current.height} 与概览 ${overview.height} 不一致（不应随内容变化）`,
      );
      assert.equal(current.footerVisible, true, `${label}分栏时底部按钮被挤出了可视区`);
      assert.equal(current.locked, true, `切到${label}后应处于固定高度状态`);
    }

    await page.evaluate(() => switchDetailTab('overview'));
    await page.waitForTimeout(500);
    const back = await measure();
    assert.ok(Math.abs(back.height - overview.height) <= 2, `切回概览高度变成了 ${back.height}`);
    console.log(`《${picked.title}》(${picked.eps} 集) 四个分栏高度都是 ${overview.height}px，切栏不缩不变形。`);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
