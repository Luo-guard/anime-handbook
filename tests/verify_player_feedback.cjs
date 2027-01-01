// Run against the isolated regression server with Playwright and ffmpeg on PATH.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { isolatedServer } = require("./isolated_server.cjs");

(async () => {
  const base = await isolatedServer();
  if (!base) return;
  const browser = await chromium.launch({headless:true});
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "handbook-feedback-"));
  const file = path.join(dir,"sample.mp4");
  try {
    execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","color=c=0x526979:s=640x360:r=5:d=100",
      "-c:v","libx264","-preset","ultrafast","-g","5","-pix_fmt","yuv420p","-movflags","+faststart",file],
      {windowsHide:true});
    const p = await browser.newPage({viewport:{width:1280,height:800}});
    const errors = [];
    p.on("pageerror", e=>errors.push(e.message));
    p.setDefaultTimeout(5500);
    await p.goto(base);
    await p.waitForFunction(()=>state.active_profile && typeof pcInit==="function");
    await p.evaluate(async data=>{
      const video = document.querySelector("#offlineVideo");
      pcSetTitle("夏日信笺","第 3 集","测试片段");
      state.settings.keyboard_shortcuts={enabled:true,bindings:{}};
      openOfflinePlayerDialog();
      video.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"video/mp4"}));
      await video.play();
      video.pause();
      video.volume=.5;
      video.currentTime=20;
      pcSavePrefs({skip:12});
      offlineView.local={files:[]};
    },fs.readFileSync(file,"base64"));
    const key = k=>p.keyboard.press(k);
    const hint=p.locator("#pcFeedback");
    const feedback = async text=>{
      await p.waitForFunction(text=>{
        const node=document.querySelector("#pcFeedback");
        return node.dataset.on==="1" && node.textContent.trim()===text;
      },text).catch(error=>{throw new Error("未显示 "+text,{cause:error});});
    };
    const volume=()=>p.evaluate(()=>offlineVideo.volume);
    assert.equal(await hint.getAttribute("data-on"),"0");
    await key("ArrowUp");
    await feedback("55%");
    assert.equal(await volume(),.55);
    assert.equal(await p.locator("#pcVolume").inputValue(),"0.55");
    await p.waitForTimeout(240);
    const visual=await hint.evaluate(el=>{
      const meter=el.querySelector(".pc-feedback-meter");
      return [getComputedStyle(el).opacity,getComputedStyle(el).pointerEvents,
        parseFloat(getComputedStyle(meter,"::before").width)/meter.clientWidth];
    });
    assert.deepEqual(visual.slice(0,2),["1","none"]);
    assert(Math.abs(visual[2]-.55)<.01);
    await p.keyboard.down("ArrowDown");
    await p.waitForTimeout(115);
    await p.keyboard.down("ArrowDown");
    await p.keyboard.up("ArrowDown");
    await feedback("45%");
    assert.equal(await volume(),.45);
    await key("m");await feedback("已静音");
    assert.equal(await p.evaluate(()=>offlineVideo.muted),true);
    await key("m");await feedback("45%");
    for(const [start,k,expected] of [[.98,"ArrowUp",100],[.03,"ArrowDown",0]]){
      await p.evaluate(v=>offlineVideo.volume=v,start);
      await key(k);await feedback(expected+"%");
      assert.equal(await volume(),expected/100);
    }
    assert.equal(await hint.count(),1);
    await key("ArrowLeft");await feedback("快退 5 秒 · 00:15");
    await key("ArrowRight");await feedback("快进 5 秒 · 00:20");
    await key("k");await feedback("快进 12 秒 · 00:32");
    assert.equal(await hint.locator(".pc-feedback-meter").isVisible(),false);
    await key("2");await feedback("倍速 2×");
    await key("z");await feedback("倍速 1.5×");
    await p.keyboard.down("ArrowRight");
    await p.waitForSelector('#pcHoldHint[data-on="1"]');
    await p.keyboard.up("ArrowRight");await feedback("恢复 1.5×");
    await key("Space");await feedback("播放");
    await key("Space");await feedback("已暂停");
    await key("n");await feedback("暂无可切换的集数");
    await p.evaluate(()=>{
      const files=[1,2].map(id=>({id,episode_key:"0:"+id,exists:true}));
      offlineView.local.files=files;
      offlineView.playing=files[0];
      window.pcSelectEpisode=id=>{offlineView.playing=files.find(file=>file.id===id);};
    });
    await key("p");await feedback("没有上一集了");
    await key("n");
    assert.equal(await p.evaluate(()=>offlineView.playing.id),2);
    assert.match(await hint.innerText(),/正在切换/);
    await key("n");await feedback("没有下一集了");
    await p.evaluate(()=>{offlineView.playing=null;});
    for(let i=0;i<2;i++){
      await key("d");
      const on=await p.locator("#offlineDanmakuToggle").getAttribute("aria-pressed");
      await feedback(on==="true"?"弹幕已开启":"弹幕已关闭");
    }
    await key("f");await feedback("已全屏");
    assert(await hint.evaluate(el=>document.fullscreenElement.contains(el)));
    await key("ArrowUp");await feedback("5%");
    await key("f");await feedback("已退出全屏");
    await p.waitForFunction(()=>getComputedStyle(document.querySelector("#pcFeedback")).opacity==="0");
    await p.evaluate(()=>{
      state.settings.keyboard_shortcuts.bindings.player_volume_up={keys:["u"],enabled:true};
      state.settings.keyboard_shortcuts.bindings.player_volume_down={keys:["ArrowDown"],enabled:false};
    });
    await key("ArrowUp");await key("ArrowDown");
    assert.equal(await volume(),.05);
    assert.equal(await hint.getAttribute("data-on"),"0");
    await p.emulateMedia({reducedMotion:"reduce"});
    await key("u");await feedback("10%");
    assert.equal(await hint.evaluate(el=>getComputedStyle(el).transitionDuration),"0s");
    await p.locator("#dmSendInput").focus();
    assert(await p.locator("#dmSendInput").evaluate(el=>document.activeElement===el));
    await key("u");
    assert.equal(await volume(),.10);
    await p.evaluate(()=>offlinePlayer.close());
    await p.waitForSelector('#pcFeedback[data-on="0"]',{state:"attached"});
    assert.deepEqual(errors,[]);
    console.log("Player feedback: volume, repeat, mute, seek, speed, hold, play, danmaku, fullscreen, preferences and cleanup passed.");
  } finally {
    await browser.close();
    if(fs.existsSync(file))fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
