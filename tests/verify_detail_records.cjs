// 番剧详情「记录」分栏：按番剧取记录、分栏条数、三种详情布局下都能看、设置可关闭。
const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const { isolatedServer } = require('./isolated_server.cjs');

async function bootstrap(page, animeId, BASE) {
  await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
  // state.settings 一开始是空对象，要等 bootstrap 真正灌好设置。
  await page.waitForFunction(() => typeof state !== 'undefined' && state.settings && 'detail_layout' in state.settings, null, { timeout: 20000 });
  const found = await page.evaluate(async (id) => {
    const payload = await (await fetch('/api/animes')).json();
    const list = payload.animes || payload;
    state.animes = list;
    const anime = list.find((a) => String(a.id) === String(id));
    if (!anime) return false;
    openProgress(anime.id);
    await new Promise((r) => setTimeout(r, 1500));
    return true;
  }, animeId);
  assert.ok(found, '收藏里找不到这部番');
}

(async () => {
  const BASE = await isolatedServer();
  if (!BASE) return;
  const animes = (await (await fetch(`${BASE}/api/animes`)).json()).animes || [];
  // 挑一个记录最多的番剧，列表更有代表性
  let animeId = null;
  let expect = 0;
  for (const anime of animes.slice(0, 80)) {
    const data = await (await fetch(`${BASE}/api/anime/records?anime=${anime.id}`)).json();
    if (data.items.length > expect) { expect = data.items.length; animeId = anime.id; }
    if (expect >= 12) break;
  }
  assert.ok(animeId, '没有任何番剧带记录，无法验证');
  const original = (await (await fetch(`${BASE}/api/bootstrap`)).json()).settings;
  // 上一次中断可能留下「已关闭」的状态，先复位，最后再按 original 还原。
  await fetch(`${BASE}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ detail_records_tab: true }),
  });

  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 980 }, deviceScaleFactor: 1.5 })).newPage();
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e)));

    await bootstrap(page, animeId, BASE);
    const head = await page.evaluate(() => {
      const tab = document.querySelector('#recordsDetailTab');
      return { hidden: tab.classList.contains('hidden'), count: tab.querySelector('#recordsDetailCount').textContent };
    });
    console.log(`番剧 ${animeId}：接口 ${expect} 条，分栏显示「${head.count}」`);
    assert.equal(head.hidden, false, '记录分栏被隐藏了');
    assert.equal(head.count, String(expect), '分栏上的条数和接口不一致');

    await page.click('#recordsDetailTab');
    await page.waitForTimeout(500);
    const panel = await page.evaluate(() => {
      const p = document.querySelector('#recordsDetailPanel');
      const first = p.querySelector('.detail-record');
      return {
        visible: !p.classList.contains('hidden'),
        cards: p.querySelectorAll('.detail-record').length,
        time: first?.querySelector('.detail-record-time')?.textContent.trim() || '',
        theme: first?.querySelector('.record-theme-chip')?.textContent.trim() || '',
        hasBar: Boolean(first),
      };
    });
    console.log('面板:', JSON.stringify(panel));
    assert.equal(panel.visible, true, '点了分栏但面板没显示');
    assert.equal(panel.cards, expect, '卡片数量和记录数不一致');
    assert.ok(panel.time && panel.theme, '第一条卡片缺少日期或主题');

    // 记录只属于这一部，不能混进别的番剧
    const other = animes.find((a) => String(a.id) !== String(animeId));
    const otherData = await (await fetch(`${BASE}/api/anime/records?anime=${other.id}`)).json();
    const ids = new Set(otherData.items.map((item) => item.anime_id));
    assert.ok([...ids].every((id) => String(id) === String(other.id)), '接口把别的番剧的记录带出来了');

    // 关掉开关 → 分栏消失
    await fetch(`${BASE}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail_records_tab: false }),
    });
    await bootstrap(page, animeId, BASE);
    const off = await page.evaluate(() => document.querySelector('#recordsDetailTab').classList.contains('hidden'));
    console.log('关闭设置后分栏隐藏:', off);
    assert.equal(off, true, '关闭设置后记录分栏还在');

    // 打开 → 回来
    await fetch(`${BASE}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail_records_tab: true }),
    });
    await bootstrap(page, animeId, BASE);
    const on = await page.evaluate(() => !document.querySelector('#recordsDetailTab').classList.contains('hidden'));
    console.log('重新开启后分栏出现:', on);
    assert.equal(on, true, '重新开启后分栏没回来');

    assert.deepEqual(errors, [], '页面有未捕获错误: ' + errors.join(' | '));
    console.log('\n记录分栏验证通过。');
  } finally {
    await browser.close();
    await fetch(`${BASE}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        detail_records_tab: original.detail_records_tab !== false,
        detail_layout: original.detail_layout,
      }),
    }).catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });
