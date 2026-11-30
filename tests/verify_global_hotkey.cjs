// 全局快捷键端到端验证：真实页面 + 真实后台 + 真实按键注入。
// 关键点：浏览器窗口没有焦点也要能弹出记录框——这正是「全局」与「页面内」的区别。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const PYTHON = 'D:/Python/Python312/python.exe';
const BASE = 'http://127.0.0.1:43127';

// 用 Win32 注入一次 Ctrl+Shift+Enter，走的是系统输入栈，RegisterHotKey 能收到。
const SEND_KEYS = String.raw`
import ctypes, time
u = ctypes.windll.user32
VK = (0x11, 0x10, 0x0D)
for vk in VK:
    u.keybd_event(vk, 0, 0, 0); time.sleep(0.03)
for vk in reversed(VK):
    u.keybd_event(vk, 0, 2, 0); time.sleep(0.03)
`;

function pressHotkey() {
  execFileSync(PYTHON, ['-c', SEND_KEYS], { timeout: 15000 });
}

async function state(page) {
  return page.evaluate(async () => (await fetch('/api/hotkey/state')).json());
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e)));
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof state !== 'undefined' && state.settings, null, { timeout: 20000 });

    // 1) 设置已切到「任何地方」，后台应该已经登记成功
    const initial = await state(page);
    console.log('后台登记状态:', JSON.stringify(initial));
    assert.equal(initial.active, true, '后台没有登记全局快捷键');
    assert.equal(initial.key, 'Ctrl+Shift+Enter', '登记的键位不对');

    // 2) 页面要挂上推送通道（等它连上）
    await page.waitForFunction(() => document.querySelector('#hotkeyScopeInput') !== null, null, { timeout: 5000 });
    let clients = 0;
    for (let i = 0; i < 40 && clients === 0; i += 1) {
      await page.waitForTimeout(200);
      clients = (await state(page)).clients;
    }
    console.log('已连接的页面数:', clients);
    assert.ok(clients >= 1, '页面没有连上后台推送通道');

    // 3) 页面在后台（不聚焦）时按键，记录框要自己弹出来
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => !!document.querySelector('#quickRecordDialog[open]'));
    pressHotkey();
    await page.waitForFunction(() => !!document.querySelector('#quickRecordDialog[open]'), null, { timeout: 8000 });
    const after = await page.evaluate(() => !!document.querySelector('#quickRecordDialog[open]'));
    console.log('按键前记录框打开:', before, '| 按键后:', after);
    assert.equal(after, true, '按键后记录框没有弹出');

    // 4) 设置界面上的开关与状态文案
    const ui = await page.evaluate(async () => {
      document.querySelector('#noteContent')?.blur();
      document.querySelector('#quickRecordDialog')?.close?.();
      renderKeyboardSettings();
      const select = document.querySelector('#hotkeyScopeInput');
      const status = document.querySelector('#hotkeyStatus');
      await new Promise((r) => setTimeout(r, 600));
      return { value: select && select.value, status: status && status.textContent };
    });
    console.log('设置页下拉值:', ui.value, '| 状态文案:', ui.status);
    assert.equal(ui.value, 'global', '下拉框没有反映当前设置');
    assert.match(ui.status || '', /已登记为全局快捷键/, '状态文案没有显示已登记');

    assert.deepEqual(errors, [], '页面有未捕获错误: ' + errors.join(' | '));
    console.log('\n全局快捷键验证通过。');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
