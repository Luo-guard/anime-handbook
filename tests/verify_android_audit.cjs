const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', timezoneId: 'Asia/Shanghai' });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2025-01-08T12:00:00+08:00'));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.confirm = () => true;
      const featured = ['葬送的芙莉莲', '跃动青春', '比宇宙更远的地方', '夏目友人帐', '冰菓', '胆大党'];
      const anime = Array.from({ length: 115 }, (_, index) => ({
        id: index + 1, name_cn: index < featured.length ? featured[index] : `番剧 ${String(index).padStart(3, '0')}`,
        name: index === 114 ? '最後の検索対象' : '', collection_type: 1, active: 1,
        watched_episodes: '["01","02"]', episode_count: 12, bgm_score: 8.2, air_date: '2026-10-01',
      }));
      const events = [{ id: 9, event_type: 'note', content: '原记录', created_at: '2026-12-08T20:00:00+08:00' }];
      for (const [index, count] of [1, 2, 5, 0, 3, 2, 4, 1].entries()) {
        if (!count) continue;
        events.push({ id: 10 + index, event_type: 'watch', anime_id: index + 1,
          episodes: JSON.stringify(Array.from({ length: count }, (_, episode) => `0${episode + 1}`)),
          created_at: `2026-12-0${index + 1}T20:00:00+08:00` });
      }
      let snapshot = JSON.stringify({ tables: { anime, events, settings: [], custom_collection_items: [{ collection_id: 3, anime_id: 115 }] } });
      window.AndroidHandbook = {
        state: () => snapshot, saveState: raw => { snapshot = raw; return true; },
        uiState: () => localStorage.getItem('audit-ui') || '{}', saveUiState: raw => localStorage.setItem('audit-ui', raw),
        config: () => '{}', version: () => '1.0.58',
      };
      localStorage.setItem('mobile-player:schedule-week', JSON.stringify('2024-W52'));
      window.scheduleReplies = {};
      window.collectionWrites = [];
      window.AndroidPlayer = {
        pcGet(id, relative) {
          const week = new URL(`https://desktop.test/${relative}`).searchParams.get('week');
          if (week) window.scheduleReplies[week] = id;
          else setTimeout(() => window.HandbookPc.result(id, '{}', null), 0);
        },
        pcPost(id, relative, body) {
          if (relative === 'api/collection-status') window.collectionWrites.push({ id, ...JSON.parse(body) });
        },
      };
    });
    const repo = path.resolve(__dirname, '..');
    await page.route('http://mobile.test/**', route => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(repo, /^(modules|vendor)\//.test(name) ? 'static' : 'android/app/src/main/assets', name);
      return fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    });
    await page.goto('http://mobile.test/');
    await page.evaluate(() => {
      syncStatusToPc(7, 3);
      syncStatusToPc(7, 2);
    });
    assert.deepEqual(await page.evaluate(() => collectionWrites.map(item => item.status)), [3]);
    await page.evaluate(() => HandbookPc.result(collectionWrites[0].id, null, '电脑暂未连接'));
    await page.waitForFunction(() => collectionWrites.length === 2);
    assert.deepEqual(await page.evaluate(() => collectionWrites.map(item => item.status)), [3, 2]);
    await page.evaluate(() => HandbookPc.result(collectionWrites[1].id, '{"ok":true}', null));
    await page.waitForFunction(() => pendingStatusList().length === 0);
    if (process.env.HANDBOOK_ANDROID_SHOTS) {
      await page.screenshot({ path: path.join(process.env.HANDBOOK_ANDROID_SHOTS, '收藏.png') });
    }
    assert.equal(await page.locator('.anime').count(), 90);
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索收藏' }).fill('最後の検索対象');
    assert.equal(await page.locator('.anime').count(), 1);
    assert.match(await page.locator('.anime').innerText(), /番剧 114/);

    await page.locator('nav [data-page="schedule"]').click();
    assert.match(await page.locator('.sch-head').innerText(), /第 2 周/);
    await page.getByRole('button', { name: '下一周' }).click();
    await page.evaluate(() => {
      window.replyWeek = (week, title, error) => {
        const days = Array.from({ length: 7 }, (_, index) => ({ day: index + 1, date: `2025-01-${13 + index}`,
          items: [{ bgm: 1, title, t: '20:30', mine: 1 }] }));
        window.HandbookPc.result(window.scheduleReplies[week], JSON.stringify({ ok: true, days, monday: '2025-01-13' }), error);
      };
      window.replyWeek('2025-W03', '新周节目');
    });
    await page.getByRole('button', { name: /新周节目/ }).waitFor();
    await page.evaluate(() => window.replyWeek('2025-W02', '', '旧周连接失败'));
    assert.match(await page.locator('.sch-head').innerText(), /第 3 周/);
    if (process.env.HANDBOOK_ANDROID_SHOTS) {
      await page.screenshot({ path: path.join(process.env.HANDBOOK_ANDROID_SHOTS, '周表.png') });
    }
    await page.getByRole('button', { name: '刷新周表' }).click();
    await page.getByRole('button', { name: /新周节目/ }).click();
    await page.evaluate(() => window.replyWeek('2025-W03', '刷新后的数据'));
    assert.equal(await page.locator('.dt-info h1, .dt-info h2').first().innerText(), '葬送的芙莉莲');
    if (process.env.HANDBOOK_ANDROID_SHOTS) {
      await page.screenshot({ path: path.join(process.env.HANDBOOK_ANDROID_SHOTS, '详情.png') });
    }
    await page.getByRole('button', { name: '周表', exact: true }).first().click();
    await page.getByRole('button', { name: /刷新后的数据/ }).waitFor();
    assert.match(await page.locator('.sch-head').innerText(), /第 3 周/);
    await page.locator('.sch-daychip[data-day="5"]').click();
    await page.locator('nav [data-page="home"]').click();
    await page.locator('nav [data-page="schedule"]').click();
    await page.evaluate(() => window.replyWeek('2025-W02', '本周节目'));
    const today = page.locator('.sch-daychip.on.is-today');
    await today.waitFor({ timeout: 3000 });
    assert.equal(await today.getAttribute('data-day'), '3');
    await page.locator('.sch-daychip[data-day="6"]').click();
    await page.locator('nav [data-page="schedule"]').click();
    assert.equal(await today.getAttribute('data-day'), '3');
    await page.getByRole('button', { name: '上一周' }).click();
    await page.reload();
    assert.match(await page.locator('.sch-head').innerText(), /第 2 周/);
    assert.equal(await today.getAttribute('data-day'), '3');
    await page.clock.setFixedTime(new Date('2025-01-13T00:01:00+08:00'));
    await page.locator('nav [data-page="schedule"]').click();
    assert.match(await page.locator('.sch-head').innerText(), /第 3 周/);
    assert.equal(await today.getAttribute('data-day'), '1');

    await page.locator('nav [data-page="records"]').click();
    await page.evaluate(() => noteForm());
    await page.locator('#content').fill('新感想草稿');
    await page.evaluate(() => showPage('records'));
    await page.evaluate(() => editNote(9));
    await page.locator('#content').fill('编辑时留下的草稿');
    await page.reload();
    assert.equal(await page.locator('#content').inputValue(), '编辑时留下的草稿');
    await page.getByRole('button', { name: '保存修改' }).click();
    assert.match(await page.locator('#app').innerText(), /编辑时留下的草稿/);
    await page.evaluate(() => noteForm());
    assert.equal(await page.locator('#content').inputValue(), '新感想草稿');
    await page.evaluate(() => showPage('records'));

    for (const width of [320, 390, 844]) {
      await page.setViewportSize({ width, height: width > 600 ? 390 : 844 });
      for (const view of ['home', 'schedule', 'records', 'stats', 'settings']) {
        await page.locator(`nav [data-page="${view}"]`).click();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth
          ? [...document.querySelectorAll('#app > *')].filter(node => node.getBoundingClientRect().right > innerWidth)
            .map(node => node.className) : null);
        assert.equal(overflow, null, `${view} overflows at ${width}px: ${overflow}`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#setTheme').selectOption('dark');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    if (process.env.HANDBOOK_ANDROID_SHOTS) {
      await page.locator('#appToast.is-visible').waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(process.env.HANDBOOK_ANDROID_SHOTS, '深色设置.png') });
      await page.locator('#setTheme').selectOption('light');
      await page.locator('nav [data-page="stats"]').click();
      await page.locator('#appToast.is-visible').waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(process.env.HANDBOOK_ANDROID_SHOTS, '统计.png') });
    }
    assert.deepEqual(errors, []);
    console.log('Android audit passed: full collection search, week and detail races, separate drafts and responsive navigation');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
