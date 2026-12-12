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

    if (p === '/api/offline/settings') {
      const config = {playback_tls:'sites', playback_hosts:'', follow_mode:'latest', follow_retries:3};
      let body = '';
      req.on('data', data => body += data);
      req.on('end', () => json(res, {config:{...config, ...JSON.parse(body || '{}')}, paths:{}, writable:{ok:true}}));
      return;
    }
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

  const openDraft = () => page.evaluate(() => {
    state.animes = [{id: 7, display_name: '测试番'}];
    populateAnimeSelect();
    openQuickRecord();
  });
  await openDraft();
  await page.locator('#noteContent').fill('感想与图片 ![](/media/records/demo.png)');
  await page.evaluate(() => {
    const select = document.querySelector('#noteAnime');
    select.value = '7';
    select.dispatchEvent(new Event('change', {bubbles:true}));
    quickRecordDialog.close();
  });
  await page.waitForFunction(() => !quickRecordSession);
  await openDraft();
  assert.equal(await page.evaluate(() => currentNoteAnime()), '7');
  await page.reload({waitUntil:'networkidle'});
  await openDraft();
  assert.equal(await page.evaluate(() => currentNoteAnime()), '7');
  assert.match(await page.locator('#noteContent').inputValue(), /demo.png/);
  page.once('dialog', d => d.dismiss());
  await page.locator('#newNoteDraft').click({timeout:3000});
  assert.equal(await page.evaluate(() => currentNoteAnime()), '7');
  page.once('dialog', d => d.accept());
  await page.locator('#newNoteDraft').click({timeout:3000});
  assert.deepEqual(await page.evaluate(() => [currentNoteAnime(), readNoteDraft(), $("#noteContent").value]), ['',null,'']);
  await page.evaluate(() => quickRecordDialog.close());
  await page.waitForFunction(() => !quickRecordSession);
  await page.evaluate(() => openHandbookSettings('playback'));
  assert.equal(await page.locator('#playbackTlsMode').isVisible(), true);
  await page.selectOption('#playbackTlsMode', 'strict', {timeout:3000});
  assert.equal(await page.locator('#playbackTlsSites').isVisible(), false);
  assert.equal(await page.evaluate(() => savePlaybackTlsSettings()), true);
  await page.evaluate(() => showSettingsSection('offline'));
  assert.equal(await page.locator('#offlineFollowMode').isVisible(), true);
  await page.selectOption('#offlineFollowMode', 'new', {timeout:3000});
  await page.selectOption('#offlineFollowRetries', '0', {timeout:3000});
  assert.deepEqual(await page.evaluate(() => {
    const d = readOfflineSettingsDraft();
    return [d.follow_mode, d.follow_retries];
  }), ['new',0]);
  await page.evaluate(() => $("#settingsModal").close());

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
  const uploads1 = uploads.length;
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
  const uploads2 = uploads.length;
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
  const uploads3 = uploads.length;
  console.log('用例3 粘贴 GIF -> defaultPrevented:', case3.defaultPrevented, '| 上传次数:', uploads.length, '(应为0)');

  const checks = await page.evaluate(async () => {
    const original = api;
    const release = {};
    const wait = () => new Promise(resolve => setTimeout(resolve, 0));
    let posts = 0;
    api = async (url, options) => {
      if (url.endsWith('/comments') && options?.method === 'POST') {
        posts++;
        await new Promise(resolve => { release.save = resolve; });
        return {};
      }
      if (url.endsWith('/age-related')) {
        await new Promise(resolve => { release.related = resolve; });
        return {related:{search_term:'A'}};
      }
      if (url.endsWith('/from-path')) return {url:'/api/record-images/a.png'};
      if (url === '/api/record-images') {
        await new Promise(resolve => { release.upload = resolve; });
        return {url:'/api/record-images/b.png'};
      }
      return original(url, options);
    };
    const ta = document.querySelector('#noteContent');
    await insertRecordImagePaths(['C:/test/[截图]01.png'], ta);
    const recognized = recordImageMatches(ta.value).length;
    ta.value = '';
    const search = document.querySelector('#noteAnimeSearch');
    const dt = new DataTransfer();
    dt.setData('text/html','<img src="file:///C:/test/image.png">');
    const ev = new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});
    search.dispatchEvent(ev);
    await wait();
    const intercepted = ev.defaultPrevented || !!ta.value;
    state.animes = [1,2].map(id => ({id, display_name:'测试'+id, episode_count:2, episodes:[], cover_url:''}));
    openProgress(1);
    const comment = document.querySelector('#animeCommentContent');
    document.querySelector('#openAnimeComment').click();
    comment.value = 'A';
    document.querySelector('#saveAnimeComment').click();
    document.querySelector('#saveAnimeComment').click();
    document.querySelector('#openAgeRelated').click();
    const upload = insertRecordImageFiles([new File(['x'],'x.png',{type:'image/png'})], comment);
    const deadline = performance.now() + 3000;
    while (!release.upload && performance.now() < deadline) await wait();
    if (!release.upload) throw new Error('评论图片未发起上传');
    document.querySelector('#progressModal').close();
    openProgress(2);
    document.querySelector('#openAnimeComment').click();
    comment.value = 'B';
    release.upload();
    await upload;
    const afterImage = comment.value;
    release.related();
    release.save();
    await wait();
    const relatedShown = !document.querySelector('#ageRelatedSection').classList.contains('hidden');
    api = original;
    return {recognized, intercepted, posts, afterImage, afterSave:comment.value, relatedShown};
  });
  console.log(checks);
  assert.deepEqual(checks, {recognized:1, intercepted:false, posts:1, afterImage:'B', afterSave:'B', relatedShown:false});

  await browser.close();
  server.close();

  // 断言
  assert.equal(pageErrors.length, 0, `页面有未捕获错误: ${pageErrors.join(' | ')}`);
  assert.equal(case1.defaultPrevented, true, '用例1失败：粘贴图片未被接管');
  assert.deepEqual([uploads1, uploads2, uploads3], [1, 0, 0]);
  assert.equal(case2.defaultPrevented, false, '用例2失败：纯文字粘贴被误拦截');
  assert.equal(case3.defaultPrevented, true, '用例3失败：不支持的图片类型未被拦截');

  console.log('\n全部断言通过');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
