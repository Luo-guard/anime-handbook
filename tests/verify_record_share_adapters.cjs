const fs = require("node:fs");
const assert = require("node:assert/strict");
const { chromium } = require("C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright");

async function main() {
  const browser = await chromium.launch();
  try {
    const fixtures = [
      ["qzone", "qz-poster", '<textarea placeholder="写说说"></textarea>'],
      ["heybox", "publish-editor", '<div contenteditable="true"><p data-placeholder="请输入正文"></p></div>'],
    ];
    const page = await browser.newPage();
    for (const [platform, root, editor] of fixtures) {
      await page.goto("about:blank");
      await page.setContent(`<form class="${root}">${editor}<input type="file" accept="image/*" multiple><button type="submit">发布</button></form>`);
      await page.addScriptTag({content:`
        const noop=()=>{};
        const chrome={runtime:{onMessage:{addListener:noop}},tabs:{onUpdated:{addListener:noop},onRemoved:{addListener:noop}}};
        ${fs.readFileSync("browser-extension/share-qzone2.js","utf8")}
        let submitted=0, changed=0;
        document.querySelector("form").onsubmit=e=>{e.preventDefault();submitted++};
        document.querySelector("[type=file]").onchange=()=>changed++;
      `});
      const locate = () => page.evaluate(platform => interactWithShareEditor(platform, "locate"), platform);
      const located = await locate();
      assert.equal(located.editor, true, "应识别到编辑器");
      assert.equal(located.occupied, false, "空编辑器不该判定为已占用");
      assert.equal(located.entry, false, "没有「写说说」入口按钮");
      assert.equal(typeof located.expanded, "boolean", "locate 需要带 expanded 标记");
      const fill = () => page.evaluate(platform => interactWithShareEditor(platform, "fill", {
        text:"两行内容\n第二行",
        files:[{name:"1.png", mime:"image/png", data:"AA=="}, {name:"2.jpg", mime:"image/jpeg", data:"AA=="}],
      }), platform);
      const filled = await fill();
      assert.equal(filled.ok, true, "填充应成功");
      assert.equal(filled.images, 2, "两张配图都应送入文件框");
      assert.deepEqual(await fill(), {ok:false});
      const current = await page.evaluate(() => {
        const editor = document.querySelector("textarea,[contenteditable]");
        return {text:editor.value ?? editor.innerText, submitted, changed,
          files:[...document.querySelector("[type=file]").files].map(file => file.name)};
      });
      assert.deepEqual(current, {text:"两行内容\n第二行", submitted:0, changed:1, files:["1.png","2.jpg"]});
    }
    assert.equal(await page.evaluate(() => isShareTab("qzone", "https://qzone.qq.com.example.org/")), false);
    await page.setContent('<section class="qz-poster"><div contenteditable="true">说点儿什么吧</div><button type="button" aria-label="图片">图片</button></section>');
    await page.evaluate(() => {
      document.querySelector('[aria-label="图片"]').onclick = () => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.multiple = true;
        document.body.append(picker);
      };
    });
    const qzone = await page.evaluate(async () => {
      const before = await interactWithShareEditor("qzone", "locate");
      const result = await interactWithShareEditor("qzone", "fill", {
        text:"第一行\n\n第三行", files:[{name:"截图.jpg", mime:"image/jpeg", data:"AA=="}],
      });
      return {before, result, serialized:document.querySelector("[contenteditable]").innerHTML, uploaded:document.querySelector("[type=file]").files[0]?.name};
    });
    assert.equal(qzone.before.editor, true, "qzone 应识别到编辑器");
    assert.equal(qzone.before.occupied, false, "空编辑器不该算已占用");
    assert.equal(qzone.result.ok, true, "填充应成功");
    assert.equal(qzone.result.images, 1, "配图应送入文件框");
    assert.ok(qzone.serialized.includes("第一行") && qzone.serialized.includes("第三行"), "两段正文都应写入");
    assert.equal(qzone.uploaded, "截图.jpg", "配图文件名应落到文件框");
    await page.evaluate(() => document.querySelector("[contenteditable]").textContent = "说点儿什么吧，这是我自己的草稿。");
    assert.equal(await page.evaluate(async () => (await interactWithShareEditor("qzone", "locate")).occupied), true);
    await page.setContent('<textarea style="width:600px" placeholder="写评论"></textarea><div contenteditable="true" aria-label="说点儿什么吧"></div>');
    const qzoneFill = () => page.evaluate(() => interactWithShareEditor("qzone", "fill", {text:"两行\n正文",files:[]}));
    const qzoneFillResult = await qzoneFill();
    assert.equal(qzoneFillResult.ok, true, "空配图填充应成功");
    assert.equal(qzoneFillResult.images, 0, "没有配图时不该报上传");
    assert.deepEqual(await page.evaluate(() => [
      document.querySelector("textarea").value, document.querySelector("[contenteditable]").innerText,
    ]), ["","两行\n正文"]);
    await page.evaluate(() => {
      const body = document.querySelector("[contenteditable]");
      body.replaceChildren();
      body.oninput = () => setTimeout(() => body.replaceChildren(), 30);
    });
    assert.equal((await qzoneFill()).ok, false, "编辑器自清洗时应判失败");
    await page.setContent('<textarea style="width:600px" placeholder="写评论"></textarea>');
    assert.equal((await qzoneFill()).ok, false, "只有评论框时不该写入");
    await page.setContent('<section class="bili-dyn-publishing"><input class="bili-dyn-publishing__title__input" value="我的标题"><div class="bili-rich-textarea__inner" contenteditable="true">&#8203;</div></section>');
    const bili = await page.evaluate(async () => {
      const publisher = document.querySelector(".bili-dyn-publishing");
      publisher.__vue__ = {$options:{name:"bili-dyn-publishing"},loadingState:{init:true},user:null};
      const loading = await interactWithShareEditor("bilibili","locate");
      publisher.__vue__.loadingState.init = false;
      publisher.__vue__.user = {};
      const draft = await interactWithShareEditor("bilibili","locate");
      document.querySelector("input").value = "";
      const body = document.querySelector("[contenteditable]");
      const fill = await interactWithShareEditor("bilibili","fill",{
        text:"这是正文",files:[{name:"截图.png",mime:"image/png",data:"AA=="}],
      });
      return {loading,draft,fill,title:document.querySelector("input").value,body:body.innerText};
    });
    assert.equal(bili.loading.editor, false, "B站草稿恢复期间不该认编辑器");
    assert.equal(bili.draft.editor, true, "初始化完成后应认到编辑器");
    assert.equal(bili.draft.occupied, true, "已有标题应算已占用");
    assert.equal(bili.fill.ok, true, "B站填充应成功");
    assert.equal(bili.fill.nativePicker, true, "B站要走原生选图通道");
    assert.equal(bili.title, "", "占用时不该写标题");
    assert.equal(bili.body, "这是正文", "正文应写入编辑器");
    await page.setContent('<section class="bili-dyn-publishing"><div class="bili-rich-textarea__inner" contenteditable="true">原来的正文</div><button type="button" class="bili-dyn-publishing__tools__item pic">图片</button><button type="button" class="publish">发布</button></section>');
    const detached = await page.evaluate(async () => {
      const toolbar = document.querySelector(".pic");
      const previousClick = HTMLInputElement.prototype.click;
      let published = 0;
      let uploaded = [];
      document.querySelector(".publish").onclick = () => published++;
      const input = document.createElement("input");
      input.type = "file";
      input.name = "upload";
      input.multiple = true;
      input.onchange = () => {
        uploaded = [...input.files].map(file=>file.name);
        input.value = "";
        const root = toolbar.parentElement;
        const replacement = root.cloneNode(true);
        root.replaceWith(replacement);
        for (const [index,name] of uploaded.entries()) {
          const preview = document.createElement("span");
          preview.className = "bili-pics-uploader__item loading";
          preview.textContent = name;
          replacement.append(preview);
          setTimeout(() => preview.classList.replace("loading", index ? "error" : "success"), 50);
        }
      };
      toolbar.onclick = () => queueMicrotask(() => {
        toolbar.classList.add("active");
        input.click();
      });
      const matches = await interactWithShareEditor("bilibili","locate","原来的正文");
      const files = [{name:"截图.png",mime:"image/png",data:"AA=="},{name:"另一张.jpg",mime:"image/jpeg",data:"AA=="}];
      const mismatched = await fillNativeShareImagePicker("bilibili",files,"另一篇正文");
      const count = await fillNativeShareImagePicker("bilibili",files,"原来的正文");
      const repeat = await fillNativeShareImagePicker("bilibili",files,"原来的正文");
      return {matched:matches.sameText,mismatched,count,repeat,uploaded,published,restored:HTMLInputElement.prototype.click===previousClick};
    });
    assert.deepEqual(detached,{matched:true,mismatched:0,count:1,repeat:0,uploaded:["截图.png","另一张.jpg"],published:0,restored:true});
    const heyboxURL = "https://www.xiaoheihe.cn/creator/editor/draft/image_text/local-fixture";
    await page.route(heyboxURL, route => route.fulfill({contentType:"text/html",body:`
      <meta charset="utf-8">
      <form class="editor-image-text__section">
        <div class="editor-image-text__image-seletor editor__image-wrapper">
          <div class="editor-image-wrapper__box upload">＋</div>
        </div>
        <div class="hb-cpt__editor-title">填写标题<div contenteditable="true"><p><br></p></div></div>
        <div class="image-text__edit-content">
          <div class="image-text__edit-content--placeholder">正文文案</div>
          <div class="image-text__edit-content--inner"><div class="ProseMirror" contenteditable="true"><p><br></p></div></div>
        </div>
        <button type="submit">发布</button>
      </form>
      <aside class="publish-editor"><textarea placeholder="正文">预览旁的其他编辑框</textarea></aside>
    `}));
    await page.goto(heyboxURL);
    await page.addScriptTag({content:`
      const noop=()=>{};
      const chrome={runtime:{onMessage:{addListener:noop}},tabs:{onUpdated:{addListener:noop},onRemoved:{addListener:noop}}};
      ${fs.readFileSync("browser-extension/share-qzone2.js","utf8")}
    `});
    const heybox = await page.evaluate(async () => {
      const body = document.querySelector(".ProseMirror");
      const title = document.querySelector(".hb-cpt__editor-title [contenteditable]");
      const gallery = document.querySelector(".editor__image-wrapper");
      const locate = () => interactWithShareEditor("heybox","locate");
      const draft = {text:"正文第一行\n\n第三行 <div>",
        files:[{name:"截图.png",mime:"image/png",data:"AA=="},{name:"另一张.jpg",mime:"image/jpeg",data:"AA=="}]};
      const fill = () => interactWithShareEditor("heybox","fill",draft);
      let submitted = 0;
      let uploaded = [];
      document.querySelector("form").onsubmit = event => {event.preventDefault(); submitted++;};
      body.addEventListener("paste", event => {
        event.preventDefault();
        body.style.whiteSpace = "pre-wrap";
        body.textContent = event.clipboardData.getData("text/plain");
      });
      const add = document.createElement("div");
      add.className = "editor-image-wrapper__box draggable";
      gallery.append(add);
      const existingImage = await fill();
      add.remove();
      title.textContent = "自己的标题";
      const existingTitle = await fill();
      title.textContent = "";
      const missing = await locate();
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = "image/*";
      picker.multiple = true;
      gallery.querySelector(".upload").onclick = () => picker.click();
      picker.onchange = () => {
        uploaded = [...picker.files].map(file => file.name);
        for (const name of uploaded) {
          const preview = add.cloneNode();
          preview.dataset.filename = name;
          gallery.append(preview);
          setTimeout(() => {
            const image = document.createElement("div");
            image.className = "editor-image-wrapper__box-image";
            preview.append(image);
          }, 60);
        }
      };
      const filled = await fill();
      const count = await fillNativeShareImagePicker("heybox",draft.files,filled.editorText);
      const repeat = await fill();
      const text = body.innerText;
      body.remove();
      const unmounted = await locate();
      return {existingImage,existingTitle,missing,filled,count,repeat,uploaded,submitted,
        unmounted,text,title:title.innerText,other:document.querySelector("aside textarea").value};
    });
    assert.equal(heybox.existingImage.ok, false, "已有配图时不该重复写");
    assert.equal(heybox.existingTitle.ok, false, "已有标题时不该写");
    assert.equal(heybox.missing.editor, true, "缺图时应认到编辑器");
    assert.equal(heybox.missing.occupied, false, "缺图不算已占用");
    assert.equal(heybox.filled.ok, true, "填充应成功");
    assert.equal(heybox.filled.nativePicker, true, "小黑盒要走原生选图通道");
    assert.equal(heybox.count, 2, "两张配图都应走原生选图");
    assert.equal(heybox.repeat.ok, false, "重复填充应被拒绝");
    assert.equal(heybox.unmounted.editor, false, "编辑器卸载后不该再认到");
    assert.equal(heybox.submitted, 0, "任何情况下都不该触发提交");
    assert.equal(heybox.text, "正文第一行\n\n第三行 <div>", "正文应原样写入");
    assert.equal(heybox.title, "", "没有标题时不该写标题");
    assert.equal(heybox.other, "预览旁的其他编辑框", "旁边别的输入框不该被清空");
    assert.deepEqual(heybox.uploaded, ["截图.png","另一张.jpg"], "配图文件名应正确");
    const formats = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 20;
      canvas.getContext("2d").fillRect(0,0,20,20);
      const webp = await new Promise(resolve => canvas.toBlob(resolve,"image/webp"));
      const fetchOriginal = window.fetch;
      window.fetch = async () => new Response(webp,{headers:{"Content-Type":"image/webp; charset=binary"}});
      try {
        const [bili] = await loadShareImages({origin:"http://localhost:43127",paths:["/fixture"],platform:"bilibili"});
        const [heybox] = await loadShareImages({origin:"http://localhost:43127",paths:["/fixture"],platform:"heybox"});
        return {bili:bili.mime,hasPngSignature:atob(bili.data).slice(1,4)==="PNG",heybox:heybox.mime};
      } finally {
        window.fetch = fetchOriginal;
      }
    });
    assert.deepEqual(formats,{bili:"image/png",hasPngSignature:true,heybox:"image/webp"});
    console.log("All three adapter fixtures preserve multiline text, accept multiple images, and leave final submission to the user.");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
