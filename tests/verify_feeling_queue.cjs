// Run from the project root with Playwright on NODE_PATH. Use a fresh, disposable
// profile for each run so this test never edits a developer's collection.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");
const fixture = `
import json, os, sys, tempfile, threading
with tempfile.TemporaryDirectory() as root:
    os.environ.update(ANIME_HANDBOOK_SANDBOX="1", ANIME_HANDBOOK_DATA_DIR=root, APPDATA=root)
    from handbook import desktop
    desktop.SYNC.start_background = lambda **kwargs: False
    with desktop.DATABASE.connect() as db:
        db.execute("""
            INSERT INTO anime(id,name,collection_type,episode_count,created_at,updated_at,watched_episodes)
            VALUES(1,'demo',3,5,'2026-01-01','2026-01-01',?)
        """, (json.dumps([f"0:{n}" for n in range(1,6)]),))
        for episode, day in enumerate([1,4,2,3],1):
            stamp = f"2026-01-0{day}T10:20:00+08:00"
            db.execute("""
                INSERT INTO events(event_type,anime_id,episodes,content,created_at,updated_at)
                VALUES('watch',1,?,'',?,?)
            """, (json.dumps([f"0:{episode}"]),stamp,stamp))
        for i in range(23):
            db.execute("""
                INSERT INTO events(event_type,anime_id,episodes,content,created_at,updated_at,theme,themes)
                VALUES('note',1,?,?,?,?,'episode_rating',?)
            """, (json.dumps(['0:5']), '8/10' if i<21 else 'custom',stamp,stamp,json.dumps(['episode_rating'])))
    with desktop.DesktopHTTPServer(("127.0.0.1",0),isolated_regression=True) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(server.server_port,flush=True)
        sys.stdin.read()
        server.shutdown()
`;

(async () => {
  const server = spawn(process.env.PYTHON || "python", ["-X","utf8","-c",fixture], {
    stdio:["pipe","pipe","inherit"], windowsHide:true,
  });
  const stopped = once(server,"close");
  let b;
  try {
    const lines = createInterface({input:server.stdout});
    const {value} = await lines[Symbol.asyncIterator]().next();
    assert.match(value || "",/^\d+$/);
    const base = "http://127.0.0.1:" + value;
    b = await chromium.launch({headless:true});
    const p=await b.newPage({viewport:{width:1366,height:768}});
    p.setDefaultTimeout(4800);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));

    p.on("dialog",d=>d.accept());
    await p.goto(base);
    await p.waitForFunction(()=>state.animes?.some(a=>a.id===1));
    await p.evaluate(()=>{openProgress(1);switchDetailTab("feelings")});
    const panel=p.locator("#feelingsPanel");
    const box=s=>panel.locator(s);
    await box("[data-start]").waitFor();
    const key=k=>p.keyboard.press(k);
    const focus=n=>p.waitForFunction(n=>document.activeElement?.dataset.row===String(n-1) && !document.querySelector('#feelingsPanel[aria-busy=true]'),n);
    const list=async()=>await box("article").evaluateAll(ns=>ns.map(n=>Number(n.dataset.row)+1));
    await box('[data-select="排序"]').selectOption("recent");
    assert.deepEqual(await list(),[2,4,3,1,5]);
    await box("[data-start]").click();await focus(2);
    await key("4");await focus(4);
    assert.deepEqual(await list(),[4,3,1]);
    await key("ArrowDown");await focus(3);
    await key("ArrowUp");await focus(4);
    await key("3");await focus(3);
    await key("Control+z");await focus(4);
    assert.deepEqual(await list(),[4,3,1]);
    await box("[data-undo]").click();await focus(2);
    assert.deepEqual(await list(),[2,4,3,1]);
    await box('[data-select="筛选"]').selectOption("all");
    const r=box('[data-row="1"]');
    await r.locator('[data-v="8"]').click();await focus(4);
    await r.locator('[data-v="10"]').click();await focus(4);
    assert.equal(await r.locator("[aria-pressed=true]").getAttribute("data-v"),"10");
    await r.locator("summary").click();
    await r.locator("[data-remove]").first().click();
    await r.locator('[data-v="8"][aria-pressed=true]').waitFor();
    await box("[data-undo]").click();await focus(2);
    assert.equal(await r.locator("[data-remove]").count(),0);
    await box("[data-auto]").uncheck();
    await box('[data-select="评分方式"]').selectOption("ten");
    await r.locator('[data-v="8"]').click();
    await focus(2);
    await key("0");
    await r.locator('[data-v="10"][aria-pressed=true]').waitFor();
    await key("Control+z");
    await r.locator('[data-v="8"][aria-pressed=true]').waitFor();
    await key("Control+z");
    await r.locator("summary").waitFor({state:"detached"});
    console.log("order, keyboard, undo, history and delete passed");
    await box("[data-organize]").click();
    const d=p.locator(".feel-config[open]");
    await d.locator("[data-filtered]").waitFor();
    assert.equal(await d.locator("[data-page-count]").innerText(),"23 条 · 1 / 2");
    await d.locator("[data-next]").click();
    assert.equal(await d.locator("[data-page-count]").innerText(),"23 条 · 2 / 2");
    await d.locator("[data-filtered]").click();
    assert.match(await d.locator("footer").innerText(),/已填 21/);
    await d.locator('select').selectOption("manual");
    assert.equal(await d.locator(".feel-old").count(),2);
    await d.locator("[data-pick]").click();
    await d.locator(".feel-batch input").fill("9.25");
    await d.locator("[data-apply]").click();
    assert.match(await d.locator("footer").innerText(),/已填 23/);
    assert.equal(await d.locator("[data-page-count]").innerText(),"2 条 · 1 / 1");
    await d.locator("[data-write]").click();
    await d.waitFor({state:"detached"});
    await box('[data-row="4"] summary').waitFor();
    const res=await p.evaluate(async()=>await api("/api/animes/1/comments?related=1&watch_times=1"));
    assert.equal(res.records.length,23);
    assert.equal(res.records.filter(x=>x.rating===9.25 && x.content==="custom").length,2);
    assert.equal(res.records.filter(x=>x.rating===8).length,21);
    assert.equal(Object.keys(res.watch_times).length,4);
    assert.deepEqual(errors,[]);
    console.log("23 scores including 2 manually selected, history and watch times OK");
  } finally {
    await b?.close();
    server.stdin.end();
    const [code] = await stopped;
    assert.equal(code,0);
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
