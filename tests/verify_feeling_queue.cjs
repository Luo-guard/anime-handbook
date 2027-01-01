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
        db.execute("""
            INSERT INTO anime(id,name,collection_type,episode_count,created_at,updated_at,watched_episodes)
            VALUES(2,'demo S2',3,2,'2026-01-01','2026-01-01','[]')
        """)
        for i, rating in enumerate(['7','8'],1):
            db.execute("""
                INSERT INTO events(event_type,anime_id,episodes,content,created_at,updated_at,theme,themes)
                VALUES('note',2,?,?,'2026-01-01','2026-01-01','episode_rating',?)
            """, (json.dumps([f'0:{i}']),rating,json.dumps(['episode_rating'])))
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

async function checkAnalysis(p){
  const root=p.locator(".feel-analysis"),q=s=>root.locator(s);
  const view=async tab=>q('[data-page="'+tab+'"]').click();
  await q("summary").click();
  await q(".analysis-grid").first().waitFor();
  assert.match(await q(".analysis-story").innerText(),/得分最高/);
  const length=q("input");
  await length.fill("5");await length.press("Enter");
  await q(".analysis-run .analysis-link").click();
  assert.equal(await p.locator(".feel-chart [data-go]").count(),5);
  await p.locator(".feel-graph [data-all]").click();
  await view("scores");
  assert.equal(await q(".analysis-scores .analysis-bar").count(),5);
  assert.match(await q(".analysis-scores").innerText(),/12.5%/);
  assert.match(await q(".analysis-scores").innerText(),/1.20/);
  assert.match(await q(".analysis-scores").innerText(),/相关系数/);
  await view("seasons");
  assert.equal(await q(".analysis-calendar .analysis-bar").count(),2);
  await q('[aria-label="季度依据"]').selectOption("watch");
  assert.match(await q(".analysis-calendar").innerText(),/日期未知/);
  const other=q('[aria-label="选择对比番剧"]');
  await other.selectOption("2");
  await q(".analysis-compare table").waitFor();
  assert.match(await q(".analysis-compare").innerText(),/7.50/);
  await p.locator('[data-select="类型"]').selectOption("1");
  assert.match(await q(".analysis-compare").innerText(),/特别篇/);
  assert.equal(await q(".analysis-calendar .analysis-bar").count(),0);
  await p.locator('[data-select="类型"]').selectOption("0");
  await q("summary").click();
  console.log("Analysis tabs, best interval, series comparison, time buckets and specials OK");
}

async function checkDetailScroll(p){
  const panel=p.locator("#feelingsPanel");
  const geometry=()=>p.evaluate(()=>{
    const modal=document.querySelector("#progressModal"),body=document.querySelector("#feelingsPanel");
    const foot=document.querySelector("#detailRecordFooter"),tab=document.querySelector("#feelingsTab");
    return {outer:modal.scrollHeight-modal.clientHeight,top:modal.scrollTop,background:scrollY,
      inner:body.scrollHeight-body.clientHeight,side:body.scrollWidth-body.clientWidth,
      tab:tab.getBoundingClientRect().top,footer:foot.getBoundingClientRect().bottom};
  });
  for(const [width,height,layout] of [[1536,730,"artwork"],[1024,580,"modern"],[1366,768,"classic"]]){
    await p.setViewportSize({width,height});
    await p.evaluate(background=>{
      const modal=document.querySelector("#progressModal");
      modal.dataset.detailBackground=background;
      modal.dataset.detailSize=background==="classic"?"small":"large";
      document.querySelector("#feelingsPanel").scrollTop=0;
    },layout);
    // 切换大/小卡片时播放按钮的 min-height 也会过渡，等布局稳定后再单测滚轮。
    await p.evaluate(async()=>{
      await document.fonts.ready;
      const header=document.querySelector("#progressModal .progress-hero");
      await Promise.allSettled(header.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).map(a=>a.finished));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    const before=await geometry();
    assert(before.inner>1000 && before.outer===0 && before.side===0 && before.footer<=height,JSON.stringify(before));
    const r=await panel.boundingBox();
    await p.mouse.move(r.x+40,r.y+50);
    await p.mouse.wheel(0,before.inner+500);
    await p.waitForFunction(()=>{
      const body=document.querySelector("#feelingsPanel");
      return body.scrollTop+body.clientHeight>=body.scrollHeight-1;
    });
    await p.mouse.wheel(0,620);
    await p.waitForTimeout(120);
    assert.deepEqual(await geometry(),before);
  }
  await p.setViewportSize({width:1536,height:730});
  await p.evaluate(async()=>{
    Object.assign(document.querySelector("#progressModal").dataset,{detailBackground:"artwork",detailSize:"large"});
    state.progressAnime.episodes=[{key:"0:1",sort:1,type:0,label:1}];
    state.progressAnime.episode_count=1;
    state.progressAnime.watched_episode_keys=[];
    state.progressAnime.watched_episodes=[];
    state.pendingEpisodes.clear();
    document.querySelector("#episodeCountInput").value="1";
    updateDetailRecordActions();
    const old=api;
    api=async(path,opts)=>path.includes("/1/comments")?{records:[],watch_times:{}}:old(path,opts);
    await window.feelings.open();
  });
  await panel.locator(".feel-quick").waitFor();
  const single=await geometry();
  assert.equal(single.outer+single.inner+single.side,0,JSON.stringify(single));
  assert.equal(await panel.locator(".feel-options").count(),1);
  assert.equal(await panel.locator(".feel-sort").isVisible(),false);
  assert(await panel.locator("[data-play]").isVisible());
  assert(await panel.locator("[data-prompt]").isVisible());
  await panel.locator(".feel-quick [data-v]").first().press("4");
  await p.locator("#feelUndo:enabled").waitFor();
  assert.equal(await panel.locator('.feel-quick [aria-pressed=true]').getAttribute("data-v"),"8");
  await p.locator("#feelUndo").click();
  await p.locator("#feelUndo").waitFor({state:"hidden"});
  assert.equal(await panel.locator(".feel-quick [aria-pressed=true]").count(),0);
  await p.setViewportSize({width:800,height:420});
  const tiny=await geometry();
  assert(tiny.outer>0 && tiny.inner===0,JSON.stringify(tiny));
  await p.locator("#feelDone").click();
  assert(await p.evaluate(()=>getComputedStyle(document.documentElement).overflowY!=="hidden"));
  console.log("Detail scroll: one scroll area, stationary tabs and footer, single episode and small window passed");
}

async function checkQuickRating(p){
  const q=s=>p.locator(s);
  await p.evaluate(()=>{openProgress(1);switchDetailTab("feelings")});
  await q(".feel-quick").waitFor();
  assert.equal(await q("[data-quick-episode]").inputValue(),"1");
  assert.equal(await q("#saveProgress").isVisible(),false);
  const progress=()=>p.evaluate(()=>[...state.pendingEpisodes]);
  const initial=await progress();
  for(const [width,height] of [[1024,580],[1536,730],[1920,940],[1366,768]]){
    await p.setViewportSize({width,height});
    await p.waitForFunction(()=>!document.querySelector("#progressModal").style.height);
    for(const selector of ["[data-start]",".feel-quick [data-v='8']","#feelDone"]){
      assert(await q(selector).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),selector+" outside initial view "+width);
    }
  }
  await q("[data-quick-episode]").selectOption("2");
  await q(".feel-quick [data-v='6']").click();
  await q("#feelUndo:enabled").waitFor();
  assert.match(await q("#feelSaveState").innerText(),/已保存/);
  assert.deepEqual(await progress(),initial);
  await q("#feelUndo").click();
  await q("#feelUndo").waitFor({state:"hidden"});
  assert.equal(await q("[data-quick-episode]").inputValue(),"2");
  await p.evaluate(()=>{state.pendingEpisodes.clear();updateDetailRecordActions()});
  assert.equal(await q("#saveProgress").innerText(),"保存观看进度");
  assert.equal(await q("#feelDone").isVisible(),false);
  await q("#cancelProgress").click();
  await p.evaluate(()=>{openProgress(2);switchDetailTab("feelings")});
  await q(".feel-quick").waitFor();
  await q('[data-select="类型"]').selectOption("1");
  assert.equal(await q(".feel-quick").isVisible(),false);
  await q("#feelDone").click();
  console.log("First screen, latest watch, quick rating, undo and independent progress passed");
}

async function checkScenes(p){
  const items=[{id:"a",ms:930125,end_ms:941125,image:"a.png"},{id:"b",ms:62000,image:"b.png"},{id:"c",ms:1000,image:""}]
    .map(s=>({...s,anime_id:1,episode_key:"0:3",anime:"demo",episode:"第 3 集",note:"test",tags:"人物、台词"}));
  const writes=[];
  await p.route("**/api/offline/screenshot-file?*",r=>r.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"/>'}));
  await p.route("**/api/offline/scenes",r=>{
    if(r.request().method()==="GET")return r.fulfill({json:{mode:"separate",items}});
    const body=r.request().postDataJSON();
    writes.push(body);
    return r.fulfill({json:{item:{...items.find(x=>x.id===body.id),...body}}});
  });
  await p.evaluate(()=>handbookScenes.configure("separate"));
  await p.locator("#sceneAnime").click();
  const q=s=>p.locator(".scene-dialog[open] "+s);
  assert.equal(await q(".scene-gallery article").count(),3);
  await q("input[type=search]").fill("not-in-gallery");
  assert.match(await q("[role=status]").innerText(),/没有找到匹配/);
  await q("input[type=search]").fill("");
  await q("[data-preview]").first().click();
  const img=p.locator(".scene-preview img");
  assert.match(await img.getAttribute("src"),/a\.png$/);
  await p.keyboard.press("ArrowRight");
  assert.match(await img.getAttribute("src"),/b\.png$/);
  await p.keyboard.press("Escape");
  await q("[data-layout=timeline]").click();
  assert.equal(await q(".scene-timeline h3").count(),1);
  assert.match(await q("article").first().innerText(),/00:01/);
  await q("[data-edit]").last().click();
  await p.setViewportSize({width:1024,height:580});
  await q("[name=note]").fill("保留这段感想");
  assert(await q("[name=note]").evaluate(el=>el.getBoundingClientRect().bottom<=el.form.querySelector("footer").getBoundingClientRect().top));
  assert.equal(await q("[name=start]").inputValue(),"15:30.125");
  await q("[name=start]").fill("15：31.015");
  await q("[data-step='1']").first().click();
  assert.equal(await q("[name=start]").inputValue(),"15:32.015");
  await q("[name=end]").fill("00:61");
  await q("form .primary-button").click();
  assert.match(await q("[role=alert]").innerText(),/结束时间/);
  assert.equal(writes.length,0);
  await q("[name=end]").fill("1:00:01");
  await q("form .primary-button").click();
  await q(".scene-timeline").waitFor();
  assert.equal(writes[0].note,"保留这段感想");
  await p.setViewportSize({width:1366,height:768});
  assert.deepEqual(writes.map(w=>[w.id,w.ms,w.end_ms]),[["a",932015,3601000]]);
  await q("header button").click();
  await p.unroute("**/api/offline/scenes");
  console.log("Scene gallery, preview keys, timeline, invalid times, millisecond edits and save passed");
}

async function checkCurve(p) {
  const graph=p.locator(".feel-graph"),q=s=>graph.locator(s);
  const scores=Array.from({length:65},(_,i)=>({
    episodes:["0:"+(i+1)],kinds:["episode_rating"],rating:[6,8,9,7,8,9,6,10][i%8],content:""
  })).filter((_,i)=>i!==5);
  await p.route("**/api/animes/1/comments?related=1&watch_times=1",r=>r.fulfill({json:{
    records:scores,watch_times:{"0:3":"2026-01-02T04:05:00+08:00"}
  }}));
  await p.route("**/api/offline/scenes",r=>r.fulfill({json:{mode:"separate",items:[
    {id:1,anime_id:1,episode_key:"bgm:6",anime:"demo",episode:"第六集",ms:11000},
    {id:2,anime_id:1,episode_key:"0:3",anime:"demo",episode:"第三集",ms:12000}
  ]}}));
  await p.evaluate(async()=>{
    state.progressAnime.episodes=Array.from({length:65},(_,i)=>({key:"bgm:"+(i+1),sort:i+1,type:0,airdate:i<32?"2026-01-01":"2026-04-02"}));
    Object.assign(state.progressAnime,{bgm_score:7.8,personal_rating_text:"9 分"});
    state.progressAnime.episodes.push({key:"1:1",type:1,sort:1});
    await window.handbookScenes.configure("separate");
    await window.feelings.open();
  });
  const view=q('[data-select="图表"]'),size=q("input");
  assert.equal(await q(".curve-extra").isVisible(),false);
  const scale=p.locator('[data-select="评分方式"]');
  assert.equal(await scale.inputValue(),"ten");
  assert.equal(await q("svg > text").last().evaluate(n=>n.lastChild.textContent),"10");
  await scale.selectOption("stars");
  assert.match(await q("svg").textContent(),/5 ★/);
  await scale.selectOption("custom");
  const editor=p.locator(".feel-config[open]");
  await editor.locator("[data-add]").click();
  await editor.locator('[aria-label="名称"]').nth(4).fill("特别精彩");
  await editor.locator('[aria-label="分值"]').nth(4).fill("9.99");
  await editor.locator('[type=submit]').click();
  await q("svg > text").filter({hasText:"特别精彩"}).waitFor();
  const ys=await q("svg > text").evaluateAll(nodes=>nodes.map(el=>Number(el.getAttribute("y"))));
  assert.equal(ys.length,6);
  assert(ys.every((y,i)=>!i || ys[i-1]-y>=15));
  await scale.selectOption("five");
  assert.match(await q("svg").textContent(),/神回/);
  await q("[data-advanced]").click();
  await view.selectOption("overlay");
  await size.fill("2");await size.press("Enter");
  await q('[aria-label="起始集"]').selectOption("2");
  await q('[aria-label="结束集"]').selectOption("13");
  assert.equal(await q("[data-go]").count(),12);
  assert.equal(await q('[data-go="2"] circle').count(),2);
  assert.equal(await q('[data-go="6"] circle').count(),1);
  await q('[data-go="2"]').hover();
  assert.match(await q(".curve-info").innerText(),/观看于 .*\d\d:\d\d.*\n9 分 · 2 集均分 8.5/);
  const width=()=>q("svg").evaluate(n=>n.clientWidth);
  const before=await width();
  await q("[data-more]").click();assert.ok(await width()>before);
  await q("[data-reset]").click();assert.equal(await width(),before);
  await q("[data-less]").click();assert.ok(await width()<before);
  await q("[data-reset]").click();
  await q("[data-full]").click();
  await p.waitForFunction(()=>document.fullscreenElement?.classList.contains("feel-graph"));
  await q('[data-scene="5"]').click();
  const dialog=p.locator(".scene-dialog[open]");
  await dialog.waitFor();
  assert.equal(await dialog.locator("article").count(),1);
  assert.match(await dialog.innerText(),/第六集/);
  await p.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
  await q('[data-go="6"]').click();
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.row),"6");
  await p.evaluate(()=>{document.querySelector(".feel-graph").requestFullscreen=undefined;});
  await q("[data-full]").click();
  await p.locator(".curve-modal[open]").waitFor();
  await p.keyboard.press("Escape");
  await p.locator(".curve-modal").waitFor({state:"detached"});
  assert.equal(await q("[data-go]").count(),12);
  const subset=p.waitForEvent("download",{timeout:20000});
  await q("[data-export]").click();
  const partial=await subset;
  assert.match(partial.suggestedFilename(),/3–14/);
  assert.equal(require("node:fs").readFileSync(await partial.path()).readUInt32BE(20),660);
  await q("[data-all]").click();
  const download=p.waitForEvent("download",{timeout:20000});
  await q("[data-export]").click();
  const file=await download;
  const png=require("node:fs").readFileSync(await file.path());
  assert.equal(png.toString("ascii",1,4),"PNG");
  assert.ok(png.readUInt32BE(20)>1200 && png.length>10000);
  assert.match(file.suggestedFilename(),/1–65/);
  await p.locator('[data-row="5"] [data-v="8"]').hover();
  assert.equal(await q(".curve-ghost circle").count(),1);
  await view.selectOption("avg");
  await view.selectOption("band");
  assert.equal(await q('[data-scene]').count(),2);
  await p.locator('[data-select="类型"]').selectOption("1");
  assert.equal(await q("[data-go]").count(),1);
  assert.equal(await q("[data-scene]").count(),0);
  await p.locator('[data-select="类型"]').selectOption("0");
  await view.selectOption("trend");
  assert.equal(await size.inputValue(),"2");
  await checkAnalysis(p);
  await p.evaluate(()=>window.handbookScenes.configure("off"));
  assert.equal(await q("[data-scene]").count(),0);
  await p.evaluate(async()=>{state.settings.show_bgm_rating=false;await window.feelings.open();});
  await p.locator(".feel-analysis summary").click();
  await p.locator('.feel-analysis [data-page="scores"]').click();
  assert.doesNotMatch(await p.locator(".feel-stats").innerText(),/Bangumi/);
  assert.doesNotMatch(await p.locator(".analysis-scores").innerText(),/Bangumi|名场面|总评分差/);
  console.log("Curve views, range, hover, zoom, fullscreen, scene navigation, PNG and specials OK");
}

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
    b = await chromium.launch({headless:true,ignoreDefaultArgs:["--hide-scrollbars"]});
    const p=await b.newPage({viewport:{width:1366,height:768}});
    p.setDefaultTimeout(4800);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));

    p.on("dialog",d=>d.accept());
    await p.goto(base);
    await p.waitForFunction(()=>state.animes?.some(a=>a.id===1));
    await checkQuickRating(p);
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
    await p.locator("#feelUndo").click();await focus(2);
    assert.deepEqual(await list(),[2,4,3,1]);
    await box('[data-select="筛选"]').selectOption("all");
    const r=box('[data-row="1"]');
    await r.locator('[data-v="8"]').click();await focus(4);
    await r.locator('[data-v="10"]').click();await focus(4);
    assert.equal(await r.locator("[aria-pressed=true]").getAttribute("data-v"),"10");
    await r.locator("summary").click();
    await r.locator("[data-remove]").first().click();
    await r.locator('[data-v="8"][aria-pressed=true]').waitFor();
    await p.locator("#feelUndo").click();await focus(2);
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
    await checkScenes(p);
    await checkCurve(p);
    await checkDetailScroll(p);
    assert.deepEqual(errors,[]);
    console.log("23 scores including 2 manually selected, history and watch times OK");
  } finally {
    await b?.close();
    server.stdin.end();
    const [code] = await stopped;
    assert.equal(code,0);
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
