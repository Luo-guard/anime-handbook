// 仅连接隔离的测试服务。合成字幕、视频，不读取个人媒体。
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const { isolatedServer } = require("./isolated_server.cjs");

function packet(time, type, hex) {
  const body = Buffer.from(hex, "hex"), h = Buffer.alloc(13);
  h.write("PG");
  h.writeUInt32BE(time * 90000, 2);
  h[10] = type;
  h.writeUInt16BE(body.length, 11);
  return Buffer.concat([h, body]);
}
const sup = Buffer.concat([
  packet(0,22,"014000b0100000800000010000000000100010"),
  packet(0,20,"000001eb8080ff"),
  packet(0,21,"00000080000008000200010101"),
  packet(0,21,"000000400000"),
  packet(0,128,""),
  packet(2,22,"014000b010000100000000"),
  packet(2,128,""),
]);
const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 320
PlayResY: 176
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Noto Sans SC,22,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:03.90,Default,,0,0,0,,字幕测试
`;

(async()=>{
  const base = await isolatedServer();
  if (!base) return;
  const video = execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=blue:s=320x176:r=10:d=4",
    "-c:v","libx264","-pix_fmt","yuv420p","-movflags","frag_keyframe+empty_moov","-f","mp4","pipe:1"],{windowsHide:true});
  const b = await chromium.launch({headless:true,args:["--enable-unsafe-swiftshader"]});
  try {
    const p = await b.newPage();
    const errors = [];
    p.on("pageerror",e=>errors.push(e.message));
    p.setDefaultTimeout(12000);
    await p.route("**/api/offline/subtitle/1", r=>r.fulfill({body:sup,contentType:"application/octet-stream"}));
    await p.route("**/api/offline/subtitle/2", r=>r.fulfill({body:ass,contentType:"text/plain"}));
    await p.route("**/api/offline/fonts/2", r=>r.fulfill({json:{items:[]}}));
    await p.goto(base);
    await p.waitForFunction(()=>state.active_profile && typeof pcInit==="function");
    await p.evaluate(async base64=>{
      openOfflinePlayerDialog();
      const v=$("#offlineVideo");
      v.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:"video/mp4"}));
      await v.play();
      v.pause();
      pcSavePrefs({upscale:"fast"});
      await pcStartUpscale(v);
      await setupSubtitleRenderer({id:1,subtitle_path:"clip.sup"},v);
    },video.toString("base64"));
    await p.waitForSelector(".pc-native-upscale:not([hidden])");
    const alpha = ()=>p.evaluate(()=>$(".pc-pgs").getContext("2d").getImageData(16,16,1,1).data[3]);
    const above = selector=>p.evaluate(s=>+getComputedStyle($(s)).zIndex > +getComputedStyle($(".pc-native-upscale")).zIndex,selector);
    assert.equal(await alpha(),255);
    assert(await above(".pc-pgs"));
    assert(await p.evaluate(()=>pcUpscaleCanvas($("#offlineVideo"))===null));
    await p.evaluate(()=>toggleSubtitleRenderer());
    assert(!await p.locator(".pc-pgs").isVisible());
    await p.evaluate(()=>toggleSubtitleRenderer());
    for (const time of [3,1]) {
      await p.evaluate(t=>new Promise(done=>{
        const v=$("#offlineVideo");
        v.addEventListener("seeked",()=>done(),{once:true});
        v.currentTime=t;
      }),time);
      assert.equal(await alpha(),time===1 ? 255 : 0);
    }
    await p.evaluate(async()=>{
      clearSubtitleSession();
      await setupSubtitleRenderer({id:2,subtitle_path:"clip.ass"},$("#offlineVideo"));
    });
    assert.equal(await p.locator(".pc-pgs").count(),0);
    assert(await above("canvas.JASSUB"));
    await p.waitForFunction(async()=> {
      const renderer=offlineView.subtitle?.instance?.renderer;
      if (!renderer) return false;
      await renderer._draw(1,true);
      const frame=await renderer._drawCapture(1);
      return frame.data.some((v,i)=>i%4===3 && v>0);
    });
    await p.evaluate(()=>clearSubtitleSession());
    assert(!await p.locator("canvas.JASSUB").isVisible());
    assert(!await p.locator("#offlineSubtitleToggle").isVisible());
    assert.deepEqual(errors,[]);
    console.log("PGS, seek, toggle, ASS, Anime4K layering and cleanup passed");
  } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
