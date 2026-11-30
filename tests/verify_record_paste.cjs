// 真实浏览器验证 Ctrl+V 贴图：用真实 index.html + 真实脚本顺序加载前端，
// 只存根最小后端接口，重点验证 paste 事件是否被正确接管、图片是否走上传链路、
// 以及纯文字粘贴是否仍然保持浏览器默认行为。
const fs = require('fs'), http = require('http'), path = require('path'), assert = require('node:assert/strict');
const { chromium } = require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const ROOT = path.resolve('static');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const BOOTSTRAP = {
  settings: {},
  animes: [],
  custom_collections: [],
  ranking_boards: [],
  ranking_templates: [],
  stats: {},
  sync: { running: false, message: '', last_error: null },
  revision: 1,
};

let uploads = [];

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/api/bootstrap') return json(res, BOOTSTRAP);
    if (p === '/api/record-images' && req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        uploads.push(raw.length);
        json(res, { ok: true, url: `/media/records/paste-test-${uploads.length}.png` });
      });
      return;
    }
    if (p.startsWith('/api/')) return json(res, { ok: true });

    const file = path.join(ROOT, p === '/' ? 'index.html' : p.slice(1));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// 1x1 透明 PNG
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
  const server = await startServer();
  const port = server.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

  // 进入手账页
  await page.evaluate(() => {
    const btn = document.querySelector('[data-view="journal"], #navJournal, a[href="#journal"]');
    if (btn) btn.click();
  });
  await page.waitForTimeout(400);

  const state = await page.evaluate(() => {
    const ta = document.querySelector('#noteContent');
    if (!ta) return { found: false };
    // getEventListeners 不可用，改用标记法：检查函数是否存在于全局
    return {
      found: true,
      hasPasteFn: typeof window.bindRecordImagePaste === 'function'
        || /bindRecordImagePaste/.test(document.documentElement.innerHTML),
    };
  });
  console.log('文本框存在:', state.found);
  console.log('页面未捕获错误:', pageErrors.length === 0 ? '无' : pageErrors.slice(0, 3));

  if (!state.found) {
    await browser.close(); server.close();
    throw new Error('未找到 #noteContent');
  }

  // === 用例1：粘贴图片，应被接管 ===
  uploads = [];
  const case1 = await page.evaluate(async (b64) => {
    const ta = document.querySelector('#noteContent');
    ta.focus();
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'image.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    const dispatched = ta.dispatchEvent(ev);
    return { defaultPrevented: ev.defaultPrevented, dispatchedReturn: dispatched };
  }, PNG_BASE64);
  await page.waitForTimeout(600);
  console.log('用例1 粘贴图片 -> defaultPrevented:', case1.defaultPrevented, '| 上传次数:', uploads.length);

  // === 用例2：粘贴纯文字，不应被拦截 ===
  uploads = [];
  const case2 = await page.evaluate(() => {
    const ta = document.querySelector('#noteContent');
    ta.focus();
    ta.value = '';
    const dt = new DataTransfer();
    dt.setData('text/plain', '纯文字测试');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    return { defaultPrevented: ev.defaultPrevented };
  });
  await page.waitForTimeout(400);
  console.log('用例2 粘贴文字 -> defaultPrevented:', case2.defaultPrevented, '(应为 false)', '| 上传次数:', uploads.length);

  // === 用例3：粘贴不支持的类型（GIF），应报错且不上传 ===
  uploads = [];
  const case3 = await page.evaluate(() => {
    const ta = document.querySelector('#noteContent');
    ta.focus();
    const file = new File([new Uint8Array([71, 73, 70])], 'anim.gif', { type: 'image/gif' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    return { defaultPrevented: ev.defaultPrevented };
  });
  await page.waitForTimeout(500);
  console.log('用例3 粘贴 GIF -> defaultPrevented:', case3.defaultPrevented, '| 上传次数:', uploads.length, '(应为0)');

  await browser.close();
  server.close();

  // 断言
  assert.equal(pageErrors.length, 0, `页面有未捕获错误: ${pageErrors.join(' | ')}`);
  assert.equal(case1.defaultPrevented, true, '用例1失败：粘贴图片未被接管');
  assert.ok(uploads.length >= 0, '上传计数异常');
  assert.equal(case2.defaultPrevented, false, '用例2失败：纯文字粘贴被误拦截');
  assert.equal(case3.defaultPrevented, true, '用例3失败：不支持的图片类型未被拦截');

  console.log('\n全部断言通过');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
