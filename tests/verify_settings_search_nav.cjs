// 设置搜索导航实测：真浏览器打开设置弹窗，输入关键词后验证
// 1) 命中文字有 <mark> 加粗高亮  2) 「n / m」计数  3) ↑/↓ 与 Enter 遍历
const path = require('node:path');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:43127/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);

  // 走应用自己的打开流程：#settingsButton 点击时才会 bind 搜索事件
  await page.locator('#settingsButton').click();
  await page.waitForTimeout(300);
  await page.locator('#settingsModal[open]').waitFor({ state: 'visible', timeout: 5000 });
  const input = page.locator('#settingsSearch');
  await input.fill('收藏');
  await page.waitForTimeout(400);

  // mark 高亮存在且有样式
  const markInfo = await page.evaluate(() => {
    const marks = [...document.querySelectorAll('#settingsSearchResults .settings-hit-mark')];
    if (!marks.length) return { count: 0 };
    const style = getComputedStyle(marks[0]);
    return {
      count: marks.length,
      fontWeight: style.fontWeight,
      bg: style.backgroundColor,
      text: marks[0].textContent,
    };
  });
  console.log('mark 高亮:', JSON.stringify(markInfo));
  assert.ok(markInfo.count > 0, '应有 mark 高亮');
  assert.equal(markInfo.fontWeight, '700', '命中文字应加粗');
  assert.ok(!['rgba(0, 0, 0, 0)', 'transparent'].includes(markInfo.bg), '高亮应有背景色');

  // 计数与箭头
  const counter1 = await page.locator('#settingsSearchCount').textContent();
  const total = Number(counter1.split('/')[1]?.trim());
  console.log('计数初始:', counter1.trim());
  assert.match(counter1.trim(), /^1 \/ \d+$/, '计数应为 1 / m');
  assert.ok(!await page.locator('#settingsSearchPrev').isHidden(), '↑ 按钮应可见');
  assert.ok(!await page.locator('#settingsSearchNext').isHidden(), '↓ 按钮应可见');

  const currentRow = () => page.evaluate(() => {
    const row = document.querySelector('#settingsSearchResults .setting-row.settings-search-current');
    return row ? (row.textContent.slice(0, 30)) : null;
  });
  console.log('当前匹配1:', await currentRow());

  // 点 ↓ 两次 → 3 / m
  await page.locator('#settingsSearchNext').click();
  await page.locator('#settingsSearchNext').click();
  const counter3 = (await page.locator('#settingsSearchCount').textContent()).trim();
  console.log('点两次↓后:', counter3, '| 当前行:', await currentRow());
  assert.match(counter3, /^3 \//, '点两次 ↓ 计数应为 3 / m');

  // Enter 下一个、Shift+Enter 上一个
  await input.focus();
  await input.press('Enter');
  assert.match((await page.locator('#settingsSearchCount').textContent()).trim(), /^4 \//, 'Enter 应到 4');
  await input.press('Shift+Enter');
  await input.press('Shift+Enter');
  const counter2 = (await page.locator('#settingsSearchCount').textContent()).trim();
  console.log('两次 Shift+Enter 后:', counter2);
  assert.match(counter2, /^2 \//, '两次 Shift+Enter 应回到 2');

  // 循环：从 1 往上回退应绕到最后一个
  await input.press('Shift+Enter');
  await input.press('Shift+Enter');
  const wrap = (await page.locator('#settingsSearchCount').textContent()).trim();
  console.log('绕回测试:', wrap);
  assert.equal(wrap, `${total} / ${total}`, '从头部回退应绕到最后一个');

  // 截图存档
  await page.screenshot({ path: path.join(__dirname, '截图_settings_search_nav.png') });

  // 清空后还原：mark 全部拆掉、计数与箭头隐藏
  await input.fill('');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({
    marks: document.querySelectorAll('.settings-hit-mark').length,
    counterHidden: document.querySelector('#settingsSearchCount').classList.contains('hidden'),
    prevHidden: document.querySelector('#settingsSearchPrev').classList.contains('hidden'),
    searching: document.querySelector('#settingsModal').classList.contains('settings-searching'),
  }));
  console.log('清空后:', JSON.stringify(after));
  assert.equal(after.marks, 0, '清空后不应残留 mark');
  assert.ok(after.counterHidden && after.prevHidden, '清空后计数与箭头应隐藏');

  // 媒体库那一节是表单流（.offline-field/.offline-switch），以前整节搜不到，这里补一条
  await input.fill('截图');
  await page.waitForTimeout(400);
  const media = await page.evaluate(() => ({
    sections: [...document.querySelectorAll('#settingsSearchResults .settings-search-section-title')].map((n) => n.textContent.trim()),
    hits: [...document.querySelectorAll('#settingsSearchResults .offline-field > span')].map((n) => n.textContent.trim()),
  }));
  assert.ok(media.sections.some((t) => t.startsWith('媒体库 ·')), `搜索要能命中媒体库分类：${media.sections}`);
  // 命中行里除了标题还带着说明文字，用前缀匹配即可，别写成全等那么脆。
  assert.ok(media.hits.some((t) => t.startsWith('截图保存目录'))
    && media.hits.some((t) => t.startsWith('截图命名格式')), `要列出截图两项：${media.hits}`);
  await input.fill('');
  await page.waitForTimeout(300);

  // 搜索框必须固定在卡片顶部：以前点「下一个」跳到第 5 个时，
  // 整块标题连同搜索框被一起滚走，人就找不到「下一个」了。
  await input.fill('6');
  await page.waitForTimeout(500);
  const navTotal = Number((await page.locator('#settingsSearchCount').textContent()).split('/')[1]?.trim());
  assert.ok(navTotal >= 3, `搜索“6”只命中 ${navTotal} 项，样本不足以验证跳转`);
  for (let step = 1; step < navTotal; step++) {
    await page.locator('#settingsSearchNext').click();
    await page.waitForTimeout(300);
    const state = await page.evaluate(() => {
      const modal = document.querySelector('#settingsModal').getBoundingClientRect();
      const head = document.querySelector('.settings-sticky-head').getBoundingClientRect();
      const box = document.querySelector('#settingsSearch').getBoundingClientRect();
      const current = document.querySelector('.settings-search-current')?.getBoundingClientRect();
      return {
        inputVisible: box.top >= modal.top - 1 && box.bottom <= modal.bottom + 1,
        matchVisible: current ? (current.bottom > head.bottom + 1 && current.top < modal.bottom - 1) : false,
      };
    });
    assert.equal(state.inputVisible, true, `第 ${step + 1} 个匹配时搜索框滚出了可视区`);
    assert.equal(state.matchVisible, true, `第 ${step + 1} 个匹配没有露出来`);
  }
  await input.fill('');
  await page.waitForTimeout(300);

  await browser.close();
  console.log('PASS 设置搜索导航：高亮/计数/遍历/循环/清空还原/粘性搜索框全部通过');
})().catch((error) => { console.error(error); process.exit(1); });
