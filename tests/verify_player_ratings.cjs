// Run against a dedicated test server. All media and episode records are synthetic.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { isolatedServer } = require("./isolated_server.cjs");

(async () => {
  const base = await isolatedServer();
  if (!base) return;
  const browser = await chromium.launch({ headless:true });
  try {
    const page = await browser.newPage({viewport:{width:1280,height:800}});
    page.setDefaultTimeout(7000);
    const errors=[];
    page.on("pageerror", e=>errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(()=>state.active_profile && state.settings && typeof pcPlaylist==="function");
    await page.evaluate(()=>openHandbookSettings("playback","#feelPlaybackLink"));
    await page.click("#feelPlaybackLink");
    assert(await page.isVisible("#feelPlaybackSettings"));
    assert.equal(await page.inputValue("#feelLead"),"30");
    assert.equal(await page.inputValue("#feelStay"),"8");
    assert.equal(await page.isChecked("#feelPause"),false);
    assert.equal(await page.isChecked("#feelNext"),false);
    assert(await page.isChecked("#feelEmoji"));
    const change = (id,value)=>page.locator("#feel"+id).evaluate((el,value)=>{
      if (el.type==="checkbox") el.checked=value;
      else el.value=value;
      el.dispatchEvent(new Event("change",{bubbles:true}));
    },value);
    await change("Prompt",true);
    await change("Lead",15);
    await change("Stay",1);
    await change("Pause",true);
    await change("Next",true);
    await change("Lead",9999);
    assert.equal(await page.inputValue("#feelLead"),"15");
    await page.click("#feelKeys");
    assert(await page.isVisible('[data-shortcut-action="player_rating"]'));
    await page.evaluate(()=>{
      document.querySelector("#settingsModal").close();
      const old=keyboardPreferences({bindings:{player_next:{enabled:true,keys:["r"]}}});
      if (old.bindings.player_rating.enabled) throw Error("legacy binding was stolen");
      state.settings.keyboard_shortcuts={enabled:true,bindings:{player_rating:{enabled:true,keys:["Shift+g"]}}};
      state.settings.show_episode_rating_record=state.settings.show_episode_review_record=true;
      state.settings.player_autoplay_next=false;
      const anime={id:99001,episode_count:5,display_name:"测试",episodes:[1,2,3,4,5].map(n=>({
        key:"bgm:"+n,type:0,sort:n,label:n,display_label:"第 "+n+" 集"
      }))};
      Object.defineProperty(state,"animes",{get:()=>[anime],set:()=>{},configurable:true});
      const files=[1,3,4,5].map(n=>({id:n,episode_key:"0:"+n,exists:true}));
      Object.assign(offlineView,{animeId:anime.id,animeName:anime.display_name,local:{files}});
      window.writes=[];
      window.records=[];
      const request=api;
      api=async (path,opts)=>{
        if (path.includes("/99001/comments")) return {records:structuredClone(records)};
        if (path==="/api/notes") {
          const data=JSON.parse(opts.body);
          if (window.blockSave) await new Promise(resolve=>window.releaseSave=resolve);
          if (window.failSave) throw Error("模拟失败");
          writes.push(data);
          records.unshift({kinds:data.themes,episodes:data.episode_keys,rating:data.rating,content:data.content});
          return {event_id:writes.length};
        }
        if (path==="/api/offline/scenes") return {mode:"separate",items:["bgm:1","0:1","1:1"].map((key,i)=>({
          id:i+1,anime_id:anime.id,anime:"测试",episode:"第 1 集",episode_key:key,ms:1000*(i+1)
        }))};
        if (path.startsWith("/api/offline/")) return {};
        return request(path,opts);
      };
      // A real seekable 90 s PCM track, no external files or codecs.
      const bytes=new Uint8Array(44+8000*90), dv=new DataView(bytes.buffer);
      for (const [i,str] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]]) bytes.set(new TextEncoder().encode(str),i);
      for (const [i,n] of [[4,bytes.length-8],[16,16],[20,65537],[24,8000],[28,8000],[32,524289],[40,bytes.length-44]]) dv.setUint32(i,n,true);
      bytes.fill(128,44);
      const src=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
      const load=pcLoadVideo;
      pcLoadVideo=()=>load(src,0);
      dmLoadFor=()=>{};
      window.playTest=n=>{playLocalFile(n);document.querySelector("#offlinePlayer").focus();};
      playTest(1);
    });
    const waitPlaying=id=>page.waitForFunction(id=>offlineView.playing.id===id && !offlineVideo.paused && offlineVideo.readyState>=2,id);
    const card=page.locator(".feel-pop");
    const shown=()=>card.waitFor();
    const gone=()=>card.waitFor({state:"detached"});
    const press=k=>page.keyboard.press(k);
    const paused=()=>page.evaluate(()=>offlineVideo.paused);
    await waitPlaying(1);
    await press("r");
    await page.waitForTimeout(100);
    assert.equal(await card.count(),0);
    await page.evaluate(()=>offlineVideo.currentTime=61);
    await page.waitForTimeout(350);
    assert.equal(await card.count(),0);
    await page.evaluate(()=>offlineVideo.currentTime=81);
    await shown();
    assert(await paused());
    assert.match(await card.locator(".feel-countdown").innerText(),/秒后收起/);
    assert.match(await card.locator(".feel-key-help").innerText(),/Shift\s*\+\s*G.*1–5/i);
    assert.equal(await card.locator("[data-v] [aria-hidden]").count(),5);
    await gone();
    await waitPlaying(1);
    await page.evaluate(()=>offlineVideo.pause());
    await page.evaluate(()=>handbookScenes.configure("separate"));
    assert.equal(await page.locator("#pcProgress .scene-mark").count(),2);
    await page.locator("#pcScene").click({button:"right"});
    const scenes=page.locator(".scene-dialog[open]");
    await scenes.locator("[data-layout=timeline]").click();
    assert.equal(await scenes.locator("h3").count(),1);
    await scenes.locator("[data-edit]").first().click();
    await scenes.locator("[data-now]").first().click();
    assert.match(await scenes.locator("[name=start]").inputValue(),/^01:2[12]/);
    await press("Escape");
    await scenes.waitFor({state:"detached"});
    await page.evaluate(()=>handbookScenes.configure("off"));
    await change("Emoji",false);
    await press("Shift+g");
    await shown();
    assert.equal(await card.locator("[data-v] [aria-hidden]").count(),0);
    await press("Escape");
    await gone();
    assert(await paused());
    await page.evaluate(()=>offlineVideo.play());
    await page.locator("#pcFeel").click({delay:600});
    await card.locator("textarea").waitFor();
    await card.locator("textarea").fill("长按写评价");
    await card.locator("[data-save]").click();
    await gone();
    await waitPlaying(1);
    await press("Shift+g");
    await shown();
    await press("4");
    await waitPlaying(3);
    assert.deepEqual(await page.evaluate(()=>writes.map(r=>[r.theme,r.episode_keys[0],r.rating])),[
      ["episode_review","bgm:1",null],["episode_rating","bgm:1",8]
    ]);
    await press("Alt+r");
    await shown();
    assert.match(await card.locator("strong").innerText(),/第 1 集.*8 分/);
    await press("5");
    await gone();
    await waitPlaying(3);
    assert.deepEqual(await page.evaluate(()=>writes.at(-1).episode_keys),["bgm:1"]);
    await page.evaluate(()=>{state.settings.player_autoplay_next=true;offlineVideo.currentTime=90;});
    await waitPlaying(4);
    await press("Shift+g");
    await shown();
    await card.locator("[data-previous]").click();
    assert.match(await card.locator("strong").innerText(),/第 3 集/);
    await card.locator("[data-current]").click();
    assert.match(await card.locator("strong").innerText(),/第 4 集/);
    await page.evaluate(()=>{window.failSave=true;});
    await card.locator('[data-v="6"]').click();
    await shown();
    assert.equal(await page.evaluate(()=>offlineView.playing.id),4);
    await page.evaluate(()=>{window.failSave=false;window.blockSave=true;});
    await card.locator('[data-v="6"]').click();
    await page.waitForFunction(()=>!!window.releaseSave);
    await page.evaluate(()=>playTest(3));
    await waitPlaying(3);
    await page.evaluate(()=>releaseSave());
    await page.waitForFunction(()=>writes.length===4);
    assert.equal(await page.evaluate(()=>offlineView.playing.id),3);
    assert.deepEqual(await page.evaluate(()=>writes.at(-1).episode_keys),["bgm:4"]);
    await page.evaluate(()=>{window.blockSave=false;playTest(1);});
    await waitPlaying(1);
    await page.evaluate(()=>offlineVideo.currentTime=82);
    await page.waitForTimeout(550);
    assert.equal(await card.count(),0,"rated episode prompted again");
    await page.evaluate(()=>playTest(5));
    await waitPlaying(5);
    await press("Shift+g");
    await shown();
    assert.equal(await card.locator("[data-previous]").count(),0);
    assert.equal(await card.locator(".feel-tip").count(),0);
    await press("2");
    await gone();
    await waitPlaying(5);

    // No auto-pause. Ending while typing should preserve the draft and wait for its save.
    await change("Pause",false);
    await change("Next",false);
    await change("Prompt",false);
    await page.evaluate(()=>playTest(3));
    await waitPlaying(3);
    await press("Shift+r");
    await card.locator("textarea").fill("片尾还在写");
    assert(!await paused());
    await page.evaluate(()=>offlineVideo.currentTime=90);
    await page.waitForFunction(()=>offlineVideo.ended);
    assert.equal(await page.evaluate(()=>offlineView.playing.id),3);
    await card.locator("[data-save]").click();
    await waitPlaying(4);
    assert.deepEqual(await page.evaluate(()=>writes.at(-1).episode_keys),["bgm:3"]);
    await press("Shift+g");
    await shown();
    await press("2");
    await gone();
    await waitPlaying(4);

    // Online numbering starts at 1 for a season that starts at episode 3.
    await page.evaluate(()=>{
      pcResetVideo();
      offlineView.playing=null;
      const source={episodes:[{id:"a",number:1},{id:"b",number:2}]};
      window.onlinePlayback={
        current:{animeId:99001,source,context:{target:{first:3}},episode:source.episodes[0]},
        selectEpisode(id){this.current.episode=source.episodes.find(e=>e.id===id);pcLoadVideo();}
      };
      pcLoadVideo();
    });
    await page.waitForFunction(()=>!offlineVideo.paused && offlineVideo.readyState>=2);
    await page.evaluate(()=>offlineVideo.currentTime=90);
    await page.waitForFunction(()=>onlinePlayback.current.episode.id==="b" && !offlineVideo.paused && offlineVideo.readyState>=2);
    await press("Alt+r");
    await shown();
    assert.match(await card.locator("strong").innerText(),/第 3 集/);
    await press("3");
    await gone();
    assert.deepEqual(await page.evaluate(()=>writes.at(-1).episode_keys),["bgm:3"]);
    await press("Shift+g");
    await shown();
    assert.match(await card.locator("strong").innerText(),/第 4 集/);
    await press("Escape");
    await gone();
    assert.deepEqual(errors,[]);
    console.log("Player ratings: settings, reminders, resume, long press, shortcuts, continuous playback, previous target, failed and late saves passed.");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
