const sharePlatforms = {
  qzone: "https://qzone.qq.com/",
  bilibili: "https://t.bilibili.com/",
  heybox: "https://www.xiaoheihe.cn/home",
};
const activeShareTabs = new Set();
const shareKey = id => `recordShare:${id}`;
const maxShareAge = 10 * 60 * 1000;

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "handbook-share-draft" || !sender.tab || sender.frameId !== 0 || !isHandbookURL(sender.url)) return;
  openRecordShare(message, sender).then(() => reply({ok:true}), error => reply({error:error.message}));
  return true;
});

async function openRecordShare(message, sender) {
  if (!Object.hasOwn(sharePlatforms, message.platform)) throw Error("该平台暂不支持自动填充");
  const text = typeof message.text === "string" ? message.text.trim() : "";
  if (text.length > 30000) throw Error("正文太长，请缩短后再试");
  const images = Array.isArray(message.images) ? message.images : [];
  if (!text && !images.length) throw Error("请先填写正文或添加配图");
  const localImages = images.filter(value => typeof value === "string" && /^\/api\/(?:record-images\/[\w-]+\.(?:png|jpg|webp)|character-covers\/\d+\/\d+)$/.test(value));
  // The draft stays in extension session storage and never goes in the tab URL.
  const tab = await chrome.tabs.create({url:sharePlatforms[message.platform],openerTabId:sender.tab.id});
  await chrome.storage.session.set({[shareKey(tab.id)]: {
    platform:message.platform, text, totalImages:images.length, paths:localImages.slice(0,9),
    origin:new URL(sender.url).origin, expires:Date.now()+maxShareAge,
  }});
  const current = await chrome.tabs.get(tab.id);
  if (current.status === "complete") fillShareTab(tab.id, current.url).catch(()=>{});
}

function isShareTab(platform, value) {
  try {
    const {protocol, hostname} = new URL(value);
    if (protocol !== "https:") return false;
    if (platform === "qzone") return hostname === "qzone.qq.com" || hostname.endsWith(".qzone.qq.com");
    if (platform === "bilibili") return hostname === "t.bilibili.com";
    return hostname === "www.xiaoheihe.cn" || hostname === "xiaoheihe.cn";
  } catch {
    return false;
  }
}

async function loadShareImages(draft) {
  const files = [];
  let bytes = 0;
  for (const path of draft.paths) {
    try {
      const response = await fetch(draft.origin+path,{redirect:"error",signal:AbortSignal.timeout(4000)});
      const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (!response.ok || !["image/png","image/jpeg","image/webp"].includes(mime)) continue;
      let blob = await response.blob();
      if (!blob.size || blob.size > 8*1024*1024) continue;
      if (draft.platform === "bilibili" && mime === "image/webp") {
        const bitmap = await createImageBitmap(blob);
        try {
          if (bitmap.width * bitmap.height > 32_000_000) continue;
          const image = new OffscreenCanvas(bitmap.width, bitmap.height);
          image.getContext("2d").drawImage(bitmap, 0, 0);
          blob = await image.convertToBlob({type:"image/png"});
        } finally {
          bitmap.close();
        }
      }
      const data = new Uint8Array(await blob.arrayBuffer());
      if (!data.length || data.length > 8*1024*1024 || bytes+data.length > 20*1024*1024) continue;
      const file = btoa(Array.from({length:Math.ceil(data.length/32768)}, (_,index) =>
        String.fromCharCode(...data.subarray(index*32768,(index+1)*32768))).join(""));
      const type = blob.type.split(";")[0].toLowerCase();
      files.push({mime:type, name:`手账配图-${files.length+1}.${type === "image/jpeg" ? "jpg" : type.split("/")[1]}`, data:file});
      bytes += data.length;
    } catch { /* Count the unavailable image in the final status. */ }
  }
  return files;
}

// ---------- QQ 空间：真实按键输入 ----------
// 为什么要用调试协议：实测 QQ 空间的发布框只认带 keydown 的真实输入。
// 脚本改 DOM、execCommand、CDP insertText 都会被它重渲染抹掉，只有逐字发送
// 键盘事件能留下——这是唯一能穿透「非真实输入」检测的办法。
async function qzoneComposerPoint(tabId) {
  const [found] = await chrome.scripting.executeScript({
    target:{tabId},
    func:() => {
      const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden";
      const publishNear = node => {
        let el = node.parentElement;
        for (let depth = 0; depth < 8 && el; depth++, el = el.parentElement) {
          for (const item of el.querySelectorAll("button,a,[role='button'],span,div")) {
            if (!item.children.length && /^(发表|发布|发送)$/.test((item.textContent || "").trim())) return true;
          }
        }
        return false;
      };
      const list = [...document.querySelectorAll('div[contenteditable="true"],[contenteditable="plaintext-only"],textarea:not([readonly]):not([disabled])')]
        .filter(node => visible(node) && !node.closest('[aria-hidden="true"],[inert]'))
        .map(node => ({node, box:node.getBoundingClientRect()}))
        .filter(item => item.box.width >= 240 && item.box.height >= 20)
        .sort((a,b) => Number(publishNear(b.node)) - Number(publishNear(a.node))
          || b.box.width * b.box.height - a.box.width * a.box.height);
      const top = list[0];
      if (!top) return null;
      return {
        x:Math.round(top.box.left + Math.min(30, top.box.width / 2)),
        y:Math.round(top.box.top + Math.min(14, Math.max(8, top.box.height / 2))),
      };
    },
  }).catch(() => []);
  return found?.result || null;
}

async function typeIntoQzone(tabId, text) {
  const target = {tabId};
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (error) {
    return {ok:false, error:"扩展需要「调试」权限：请在扩展页面点重新加载后重试"};
  }
  try {
    const point = await qzoneComposerPoint(tabId);
    if (!point) return {ok:false, error:"没找到发布框，请先手动点开"}; 
    for (const type of ["mousePressed", "mouseReleased"]) {
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent",
        {type, x:point.x, y:point.y, button:"left", clickCount:1});
    }
    await new Promise(resolve => setTimeout(resolve, 220));
    for (const ch of String(text)) {
      if (ch === "\n") {
        // 回车必须带 text:"\r"，否则浏览器只当作「提交/确认」，不会真的换行。
        // 之前正文被拼成一整行就是这个原因。
        const key = {
          key:"Enter", code:"Enter", windowsVirtualKeyCode:13, nativeVirtualKeyCode:13,
          text:"\r", unmodifiedText:"\r",
        };
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {type:"keyDown", ...key});
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {type:"keyUp", ...key, text:undefined, unmodifiedText:undefined});
        continue;
      }
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent",
        {type:"keyDown", text:ch, unmodifiedText:ch, key:ch});
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {type:"keyUp", key:ch});
    }
    return {ok:true};
  } catch (error) {
    return {ok:false, error:String(error?.message || error)};
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function fillShareTab(tabId, url) {
  if (activeShareTabs.has(tabId)) return;
  activeShareTabs.add(tabId);
  const key = shareKey(tabId);
  const run = (target, args) => chrome.scripting.executeScript({
    target:{tabId,...target},func:interactWithShareEditor,args,
    world:args[0] === "bilibili" && args[1] !== "notice" ? "MAIN" : "ISOLATED",
  });
  try {
    const draft = (await chrome.storage.session.get(key))[key];
    if (!draft) return;
    if (draft.expires < Date.now()) {
      await chrome.storage.session.remove(key);
      return;
    }
    if (!isShareTab(draft.platform,url)) return;
    let editor;
    let opened = false;
    const locate = [draft.platform,"locate",draft.text];
    let activated = false;
    for (let attempt=0; attempt<10; attempt++) {
      const frames = draft.platform === "qzone" ? {allFrames:true} : {};
      const results = await run(frames,locate).catch(() => run({},locate));
      // QQ 空间可能同时在多个 frame 里各有一个「可编辑区」（评论区那种），
      // 优先取「展开状态、旁边有发表按钮」的那一个——那才是发布框。
      const expandedHit = results.find(frame=>frame.result?.editor && frame.result.expanded);
      const hit = expandedHit || results.find(frame=>frame.result?.editor);
      if (hit) {
        // 收起状态的输入框只是个「壳」：点一下才展开成真正的编辑器。
        // 往壳里写的字，一展开就被前端按自己的状态重渲染掉——所以先点开再写。
        if (draft.platform === "qzone" && !hit.result.expanded) {
          if (attempt < 6) {
            if (!activated) {
              activated = true;
              await run(hit.documentId ? {documentIds:[hit.documentId]} : {frameIds:[hit.frameId]}, [draft.platform,"activate"]);
            }
            await new Promise(resolve=>setTimeout(resolve,700));
            continue;
          }
          // 点不开就别硬写：写进壳里只会得到一次假成功。
          await run({},[draft.platform,"notice","QQ 空间发布框没有展开（模拟点击被页面忽略了）。请先手动点一下发布框，再点下方重试。",true]);
          return;
        }
        editor = hit;
        break;
      }
      const entry = results.find(frame=>frame.result?.entry);
      if (entry && !opened) {
        opened = true;
        await run({frameIds:[entry.frameId]},[draft.platform,"open"]);
      }
      await new Promise(resolve=>setTimeout(resolve,750));
    }
    if (!editor) {
      const hint = draft.platform === "heybox" ? "请打开小黑盒的「发布图文」页面，再点下方重试。" : "请登录，打开写说说或发帖界面，再点下方重试。";
      await run({},[draft.platform,"notice",`手账暂未识别到编辑器。${hint}`]);
      return;
    }
    if (editor.result.occupied && !(editor.result.sameText && draft.paths.length)) {
      await run({},[draft.platform,"notice","编辑器里已有内容。手账保留了原稿，请打开空白编辑器后重试。"]);
      return;
    }
    const files = await loadShareImages(draft);
    // QQ 空间走真实按键：实测（Playwright 对照实验）它只认带 keydown 的输入，
    // 脚本改 DOM 或 CDP insertText 都会被前端重渲染抹掉，只有逐字发送键盘事件能留下。
    if (draft.platform === "qzone" && draft.text) {
      const typed = await typeIntoQzone(tabId, draft.text).catch(error => ({ok:false, error:String(error?.message || error)}));
      if (!typed.ok) {
        await run({},[draft.platform,"notice",`正文没能输入：${typed.error || "未知原因"}。\n\n可用「复制正文」后手动粘贴。`]);
        return;
      }
      const checks = await run({allFrames:true}, [draft.platform,"verify", draft.text]).catch(()=>[]);
      const landed = checks.some(item => item.result?.ok);
      const rows = [...new Set(checks.flatMap(item => item.result?.candidates || []))].slice(0, 6);
      if (!landed) {
        const detail = rows.length ? rows.map((line,index)=>`${index + 1}. ${line}`).join("\n") : "页面上没有可见的编辑区";
        await run({},[draft.platform,"notice",`按键发出去了，但正文没落在发布框里。\n\n【诊断】可见编辑区：\n${detail}`,true]);
        return;
      }
      await run({},[draft.platform,"notice",
        files.length
          ? `正文已用真实按键输入。${files.length} 张配图需要在编辑器里手动选择（配图已保存在手账）。`
          : "正文已输入，请检查后点「发表」。", false]);
      return;
    }
    const target = editor.documentId ? {documentIds:[editor.documentId]} : {frameIds:[editor.frameId]};
    const [result] = await run(target,[draft.platform,"fill",{text:draft.text,files}]);
    if (!result?.result?.ok) {
      const detail = result.result.detail ? `（写到 ${result.result.detail}，内容没留住）` : "";
      const text = result.result.mismatch
        ? `手账找到了编辑器，但正文没留在里面${detail}。刷新页面再试一次；还不行请把这句反馈给开发者。`
        : "编辑器发生变化，手账未写入。请打开空白编辑器后重试。";
      await run({},[draft.platform,"notice",text]);
      return;
    }
    // QQ 空间：写完必须回头确认字真的留在「有发表按钮」的发布框里。
    // 之前的假成功就出在这里——只验了自己写的那个节点，它随后被前端换掉了。
    if (draft.platform === "qzone" && draft.text) {
      const checks = await run({allFrames:true}, [draft.platform,"verify", draft.text]).catch(()=>[]);
      if (!checks.some(item => item.result?.ok)) {
        const rows = [...new Set(checks.flatMap(item => item.result?.candidates || []))].slice(0, 6);
        const detail = rows.length ? rows.map((line,index)=>`${index + 1}. ${line}`).join("\n") : "页面上没有可见的编辑区";
        await run({},[draft.platform,"notice",`正文没有留在发布框里。\n\n【诊断】可见编辑区：\n${detail}`,true]);
        return;
      }
    }
    let sent = result.result.images;
    if (result.result.nativePicker && files.length) {
      const [upload] = await chrome.scripting.executeScript({
        target:{tabId,...target}, world:"MAIN", func:fillNativeShareImagePicker, args:[draft.platform,files,result.result.editorText],
      }).catch(()=>[]);
      sent = upload?.result || 0;
    }
    // QQ 空间的上传面板常在另一个 frame（甚至点完「图片」按钮才生成），
    // 编辑器帧里找不到 input 不代表没法传，这里做一次全 frame 的补投。
    if (draft.platform === "qzone" && files.length && !sent) {
      sent = await uploadQzoneImages(tabId, target, files);
    }
    await chrome.storage.session.remove(key);
    const unread = draft.totalImages - files.length;
    const base = unread
      ? ["草稿已准备。", `${unread} 张配图未能从手账读取。`,
        files.length ? "已填入的配图请检查编辑器预览。" : ""].join("")
      : sent === files.length && files.length
        ? "图文已填入，请检查图片预览后再发布。"
        : files.length
          ? `正文已填入。${files.length} 张配图没有自动上传，请在编辑器里点图片图标手动选择文件（配图就是这些文件）。`
          : "正文已填入，请在平台检查并发布。";
    // QQ 空间这一路一直「提示成功但页面是空的」，先把页面上真实可见的编辑区列出来，
    // 用一次实测数据判断：是选错了节点，还是节点被前端拦下了。
    const message = draft.platform === "qzone" && Array.isArray(result.result.candidates) && result.result.candidates.length
      ? `${base}\n\n【诊断】页面可见编辑区 ${result.result.candidates.length} 个：\n${result.result.candidates.map((line, index) => `${index + 1}. ${line}`).join("\n")}`
      : base;
    await run({},[draft.platform,"notice",message,false]);
  } catch {
    await run({},[null,"notice","手账暂时无法访问编辑器。请检查扩展权限，或回到手账复制正文和保存配图。"]).catch(()=>{});
  } finally {
    activeShareTabs.delete(tabId);
  }
}

chrome.tabs.onUpdated.addListener((id, change, tab)=>{
  if (change.status === "complete") fillShareTab(id,tab.url).catch(()=>{});
});
chrome.tabs.onRemoved.addListener(id=>chrome.storage.session.remove(shareKey(id)));
chrome.runtime.onMessage.addListener((message,sender)=>{
  if (message.type === "handbook-share-retry" && sender.tab && sender.frameId === 0) fillShareTab(sender.tab.id,sender.url).catch(()=>{});
});

// ---------- QQ 空间：跨 frame 找上传面板的 file input ----------

async function imageInputSnapshot(tabId) {
  const results = await chrome.scripting.executeScript({
    target:{allFrames:true}, func:collectShareFileInputs,
  }).catch(()=>[]);
  return results.filter(item => Array.isArray(item.result))
    .flatMap(item => item.result.map(entry => ({...entry, frameId:item.frameId})));
}

// 注入：收集本 frame 里可用的图片 file input（QQ 空间的上传面板是点完按钮才生成的）。
function collectShareFileInputs() {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden";
  return [...document.querySelectorAll('input[type="file"]:not([disabled])')]
    .filter(input => /image|png|jpe?g|webp/i.test(input.accept) || !input.accept)
    .map(input => ({
      key:`${input.id}§${input.name}§${input.accept}`,
      visible:visible(input), files:input.files.length,
    }));
}

// 注入：把配图写进指定 frame 的 file input 并触发 change。
function setShareImageInput(key, files) {
  const input = [...document.querySelectorAll('input[type="file"]:not([disabled])')]
    .find(item => `${item.id}§${item.name}§${item.accept}` === key);
  if (!input) return 0;
  const transfer = new DataTransfer();
  for (const {name,mime,data} of files.slice(0, input.multiple ? files.length : 1)) {
    transfer.items.add(new File([Uint8Array.from(atob(data), char => char.charCodeAt(0))], name, {type:mime}));
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event("input",{bubbles:true}));
  input.dispatchEvent(new Event("change",{bubbles:true}));
  return transfer.files.length;
}

// 注入：数编辑器/发布区里的图片缩略图，用来确认上传真的进来了。
function countShareComposerImages(rootSelectors) {
  return rootSelectors.reduce((total, selector) => total +
    [...document.querySelectorAll(`${selector} img`)]
      .filter(image => image.getClientRects().length).length, 0);
}

async function uploadQzoneImages(tabId, target, files) {
  const before = await imageInputSnapshot(tabId);
  await new Promise(resolve => setTimeout(resolve, 1200));   // 面板/输入框可能还没挂上
  const after = await imageInputSnapshot(tabId);
  const fresh = after.filter(item => !before.some(b => b.frameId === item.frameId && b.key === item.key));
  const candidates = (fresh.length ? fresh : after).filter(item => item.visible || fresh.length);
  const pick = candidates.find(item => item.files === 0) || candidates[0];
  if (!pick) return 0;
  const [upload] = await chrome.scripting.executeScript({
    target:{tabId, frameIds:[pick.frameId]}, func:setShareImageInput, args:[pick.key, files],
  }).catch(()=>[]);
  const handed = upload?.result || 0;
  if (!handed) return 0;
  // 上传面板接了文件不代表发布区里已经有图，等缩略图出现才算确认。
  const selectors = ["#tgb,.qz-poster,.mod-publisher,.msg-poster,.mood-publisher,#emotion_publisher",
    "body"];
  const baseline = await chrome.scripting.executeScript({
    target, func:countShareComposerImages, args:[selectors],
  }).catch(()=>[]);
  const base = baseline?.[0]?.result || 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const [current] = await chrome.scripting.executeScript({
      target, func:countShareComposerImages, args:[selectors],
    }).catch(()=>[]);
    if ((current?.result || 0) >= base + handed) return handed;
  }
  return 0;
}

// This function is injected as a self-contained script into the destination document.
async function interactWithShareEditor(platform, action, payload, retry = true) {
  if (action === "notice") {
    document.getElementById("handbook-share-status")?.remove();
    const notice = document.createElement("aside");
    notice.id = "handbook-share-status";
    notice.setAttribute("role","status");
    notice.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:2147483647;max-width:min(340px,calc(100vw - 28px));padding:12px 14px;border-radius:12px;background:#263443;color:white;font:14px/1.55 system-ui;white-space:pre-line;box-shadow:0 8px 24px #0004";
    // 带上版本号：一眼就能看出跑的是新代码还是浏览器里缓存的旧代码。
    let version = "";
    try { version = chrome.runtime.getManifest().version; } catch {}
    notice.append(payload);
    if (version) {
      const tag = document.createElement("div");
      tag.textContent = `扩展 v${version} · 按键版`;
      tag.style.cssText = "margin-top:6px;font-size:11px;opacity:.62";
      notice.append(tag);
    }
    const button = label => {
      const item = document.createElement("button");
      item.type = "button";
      item.textContent = label;
      item.style.cssText = "margin:5px 0 0 8px;padding:3px 7px;border:0;border-radius:5px;color:#263443;background:#fff;cursor:pointer";
      notice.append(item);
      return item;
    };
    if (retry) button("重试填充").onclick = () => {
      notice.remove();
      chrome.runtime.sendMessage({type:"handbook-share-retry"});
    };
    button("关闭").onclick = () => notice.remove();
    document.body.append(notice);
    return;
  }
  const adapters = {
    qzone: {
      root:"#tgb,.qz-poster,.mod-publisher,.msg-poster,.mood-publisher,#emotion_publisher",
      entry:["写说说","发表说说"],
    },
    bilibili: {
      root:".bili-dyn-publishing,.bili-dyn-publish,.dyn-publish,.bgd-publish",
      entry:["写动态","发动态"],
    },
    heybox: {
      root:".post-editor,.publish-editor,.publish-content,.creation-editor,.editor-container,form",
      entry:["发布内容","发新帖","写帖子","写动态"],
    },
  };
  const adapter = adapters[platform];
  if (!adapter) return;
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden";
  // 发布框最稳的特征：往上几层能找到一个「发表 / 发布 / 发送」按钮。
  // 收起状态的输入框没有这个按钮，展开后才出现——正好用来判断要不要先点开。
  const publishNear = node => {
    let el = node?.parentElement;
    for (let depth = 0; depth < 8 && el; depth++, el = el.parentElement) {
      const buttons = el.querySelectorAll("button,a,[role='button'],span,div");
      for (const item of buttons) {
        if (item.children.length) continue;
        if (/^(发表|发布|发送)$/.test((item.textContent || "").trim())) return true;
      }
    }
    return false;
  };
  const editorSelector = 'textarea:not([readonly]):not([disabled]),[contenteditable="true"],[contenteditable="plaintext-only"]';
  // 列出页面上所有「看得见」的编辑区。诊断与事后查验共用，mark 用来标出我们写的那个。
  const editorsReport = (mark) => [...document.querySelectorAll(editorSelector)]
    .filter(item => visible(item) && !item.closest('[aria-hidden="true"],[inert]'))
    .slice(0, 6)
    .map(item => {
      const box = item.getBoundingClientRect();
      const cls = (typeof item.className === "string" ? item.className : "").split(/\s+/).filter(Boolean).slice(0, 2).join(".");
      const hint = (item.getAttribute("placeholder") || "").slice(0, 14);
      const where = window.top === window ? "" : "iframe ";
      return `${where}${item.tagName.toLowerCase()}${cls ? "." + cls : ""} ${Math.round(box.width)}×${Math.round(box.height)} 字${editorText(item).length}${publishNear(item) ? " 有发表" : ""}${hint ? ` 「${hint}」` : ""}${item === mark ? " ←写入处" : ""}`;
    });
  const editors = [...document.querySelectorAll(adapter.root)].flatMap(root =>
    [...root.querySelectorAll(editorSelector)].filter(node=>visible(node) && !node.closest('[aria-hidden="true"]')).map(node=>({root,node})));
  const candidates = [...new Map(editors.map(item=>[item.node,item])).values()];
  const isComposerText = node => /说说|动态|想说|分享|正文|内容/.test(node.getAttribute("placeholder") || node.getAttribute("data-placeholder") || node.getAttribute("aria-label") || node.querySelector("[data-placeholder]")?.getAttribute("data-placeholder") || "");
  const bilibiliBody = platform === "bilibili" && candidates.filter(({node}) =>
    node.matches('.bili-rich-textarea__inner,[placeholder="有什么想和大家分享的？"]'));
  const heyboxEditorPage = platform === "heybox" && /^\/creator\/editor(?:\/|$)/.test(location.pathname);
  const heyboxImageText = heyboxEditorPage && /^\/creator\/editor\/draft\/image_text(?:\/|$)/.test(location.pathname);
  const heyboxBodies = heyboxImageText ? [...document.querySelectorAll(".editor-image-text__section")].flatMap(root =>
    [...root.querySelectorAll('.image-text__edit-content--inner [contenteditable="true"]')]
      .filter(node => visible(node) && !node.closest('[aria-hidden="true"],[inert]'))
      .map(node => ({root,node}))) : [];
  const known = heyboxEditorPage ? heyboxBodies : bilibiliBody?.length ? bilibiliBody : candidates.filter(({node,root})=>
    isComposerText(node) || (platform !== "heybox" && candidates.length===1 && root.tagName!=="FORM"));
  let editor = known.length===1 ? known[0] : null;
  // QQ 空间 2026 版换了前端，root 里那些 #tgb / #emotion_publisher 已经是历史包袱。
  // 认不出容器时退一步：找「旁边有『发表』按钮」的那个可见编辑器——这是发布框最稳的特征，
  // 比按宽度猜靠谱（说说框只有 390px 左右，宽阈值会把它排除掉）。
  if (platform === "qzone" && !editor) {
    const area = node => { const box = node.getBoundingClientRect(); return box.width * box.height; };
    const hintOf = node => [
      node.getAttribute("placeholder"), node.getAttribute("data-placeholder"),
      node.getAttribute("aria-label"), node.querySelector?.("[data-placeholder]")?.getAttribute("data-placeholder"),
    ].filter(Boolean).join(" ");
    // 收起状态的壳没有「发表」按钮，但它通常带 publish / editor / post / mood 这类 class/id，
    // 而且位于首屏上半部分——这两条用来兜住「还没展开」的那一版，先认出来再点开。
    const classHint = node => {
      let el = node;
      for (let depth = 0; depth < 6 && el; depth++, el = el.parentElement) {
        const signature = `${el.className || ""} ${el.id || ""}`;
        if (/publish|editor|post|mood|shuoshuo|composer|emotion/i.test(signature)) return true;
      }
      return false;
    };
    const fallback = [...document.querySelectorAll('textarea:not([readonly]):not([disabled]),[contenteditable="true"],[contenteditable="plaintext-only"]')]
      .filter(node => visible(node) && !node.closest('[aria-hidden="true"],[inert]'))
      .map(node => {
        const box = node.getBoundingClientRect();
        const hint = hintOf(node);
        return {
          node, box, hint, publish: publishNear(node), classy: classHint(node),
          // 占位文案真的像“说说/分享正文”的，优先级要高于“又宽又在上面”这种弱信号，
          // 否则页面上的评论框会被当成发布框。
          hintMatch: /说点|说说|分享|正文/.test(hint),
          commentLike: /评论|回复|搜索/.test(hint),
          topHalf: box.top < innerHeight * 0.7,
          root: node.closest("form,section,article") || node.parentElement || document.body,
        };
      })
      .filter(({box,hint,publish,classy,topHalf,hintMatch,commentLike}) => box.width >= 240 && box.height >= 20 &&
        // 评论/回复/搜索框：除非旁边真有「发表」按钮，否则不当作发布框。
        (publish || classy || hintMatch || (topHalf && box.width >= 320 && !commentLike)))
      .sort((a,b) => Number(b.publish) - Number(a.publish)
        || Number(b.hintMatch) - Number(a.hintMatch)
        || Number(a.commentLike) - Number(b.commentLike)
        || Number(b.classy) - Number(a.classy)
        || area(b.node) - area(a.node));
    if (fallback.length) editor = {node:fallback[0].node, root:fallback[0].root};
  }
  if (platform === "qzone" && !editor) {
    const prompt = /^(?:说点(?:儿)?什么|分享你的(?:想法|心情)|写说说|发表说说)/;
    const matches = [...document.querySelectorAll(editorSelector)].filter(node => {
      if (!visible(node) || node.closest('[aria-hidden="true"],[inert]')) return false;
      const hints = ["placeholder","data-placeholder","aria-label"].map(name => node.getAttribute(name));
      hints.push(node.querySelector("[data-placeholder]")?.getAttribute("data-placeholder"));
      return hints.some(hint => prompt.test(hint?.trim() || ""));
    });
    if (matches.length === 1) {
      const node = matches[0];
      editor = {node,root:node.closest("form,section") || node.parentElement};
    }
  }
  if (platform === "bilibili" && editor) {
    const publisher = editor.node.closest(".bili-dyn-publishing") || editor.root;
    const component = publisher.__vue__;
    // The editor is already visible while Bilibili retrieves and restores
    // its unpublished draft. Re-check once initialization has finished.
    if (component?.$options?.name === "bili-dyn-publishing" &&
        (component.loadingState?.init || !component.user)) editor = null;
    else editor.root = publisher;
  }
  const entry = !heyboxEditorPage && [...document.querySelectorAll("a,button,[role='button']")].find(node=>visible(node) && adapter.entry.includes(node.textContent.trim()));
  const editorText = node => (node.value ?? node.innerText ?? node.textContent).replace(/[\u200b\ufeff]/g,"").trim();
  const hasMedia = node => Boolean(node.querySelector("img,video,[data-attachment]"));
  // QQ Space puts this prompt inside the collapsed editor as ordinary text.
  const isQzonePrompt = node => platform === "qzone" && !hasMedia(node) &&
    ["说点儿什么吧", "说点什么吧"].includes(editorText(node));
  const hasBilibiliDraftDetails = root => platform === "bilibili" &&
    Boolean(root.querySelector(".bili-dyn-publishing__title__input")?.value.trim() ||
      root.querySelector(".bili-pics-uploader__item,.bili-pics-uploader__item__remove,.bili-dyn-publishing__attachment"));
  const heyboxGallerySelector = ".editor-image-text__image-seletor.editor__image-wrapper";
  const heyboxImageSelector = ".editor-image-wrapper__box.draggable";
  const hasHeyboxDraftDetails = root => heyboxImageText &&
    ([...root.querySelectorAll(".hb-cpt__editor-title [contenteditable],.hb-cpt__editor-title input,.hb-cpt__editor-title textarea")]
      .some(title => editorText(title) || hasMedia(title)) ||
      Boolean(root.querySelector(`${heyboxGallerySelector} ${heyboxImageSelector}`)));
  const canAddImages = ({node,root}, text) => (platform === "bilibili" || heyboxImageText) && Boolean(text) &&
    !hasMedia(node) && !hasBilibiliDraftDetails(root) && !hasHeyboxDraftDetails(root) &&
    editorText(node) === text.replace(/\r\n?/g,"\n").trim();
  const occupied = ({node,root}) => hasMedia(node) || Boolean(editorText(node) && !isQzonePrompt(node)) ||
    hasBilibiliDraftDetails(root) || hasHeyboxDraftDetails(root);
  if (action === "locate") return {
    editor:Boolean(editor),occupied:editor ? occupied(editor) : false,entry:Boolean(entry),
    expanded:editor ? publishNear(editor.node) : false,
    ...(editor && canAddImages(editor,payload || "") ? {sameText:true} : {}),
  };
  if (action === "verify") {
    // 写完再回头查一次：字必须落在「有发表按钮」的那个框里才算数。
    // 之前的假成功就是因为只验了自己写的那个节点——它可能随后被前端替换掉。
    // 比对时忽略空白差异：换行可能被编辑器转成 <div>，innerText 的换行位置
    // 和原文不一定一致，按空白规整后比对才不会误判失败。
    const squash = value => String(value || "").replace(/\s+/g, "");
    const want = squash(String(payload || "")).slice(0, 16);
    const list = [...document.querySelectorAll(editorSelector)]
      .filter(item => visible(item) && !item.closest('[aria-hidden="true"],[inert]'));
    const holder = want ? list.find(item => squash(editorText(item)).includes(want)) : null;
    return {
      ok: Boolean(holder && publishNear(holder)),
      candidates: platform === "qzone" ? editorsReport(holder) : [],
    };
  }
  if (action === "activate" && editor) {
    // 点一下收起状态的输入框，让它展开成真正的编辑器。只点编辑器本身，
    // 不碰任何提交/发表按钮。
    const {node} = editor;
    const box = node.getBoundingClientRect();
    const at = {
      bubbles:true, cancelable:true, view:window,
      clientX:box.left + Math.min(12, Math.max(4, box.width / 2)),
      clientY:box.top + Math.min(12, Math.max(4, box.height / 2)),
    };
    node.dispatchEvent(new PointerEvent("pointerdown", at));
    node.dispatchEvent(new MouseEvent("mousedown", at));
    node.dispatchEvent(new PointerEvent("pointerup", at));
    node.dispatchEvent(new MouseEvent("mouseup", at));
    node.dispatchEvent(new MouseEvent("click", at));
    try { node.focus(); } catch {}
    return {ok:true};
  }
  if (action === "open" && !editor) {
    // Use only listed composer-entry labels. Never invoke form submission.
    if (entry && !entry.closest("form") && entry.getAttribute("type") !== "submit") entry.click();
    return;
  }
  const addImagesOnly = editor && payload.files.length && canAddImages(editor,payload.text);
  if (!editor || (occupied(editor) && !addImagesOnly)) return {ok:false};
  const {node,root} = editor;
  const imageInputs = scope => [...scope.querySelectorAll('input[type="file"]:not([disabled])')];
  const acceptsImages = item => /image|png|jpe?g|webp/i.test(item.accept);
  const findImageInput = inputs => inputs.find(acceptsImages) ||
    (platform === "qzone" && inputs.length === 1 && !inputs[0].accept ? inputs[0] : null);
  const imageInput = () => findImageInput(imageInputs(root));
  let input = imageInput();
  if (input?.files.length) return {ok:false};
  if (!addImagesOnly && (payload.text || isQzonePrompt(node))) {
    node.focus();
    if (!node.isConnected || occupied(editor)) return {ok:false};
    if (node instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(node,payload.text);
      node.dispatchEvent(new Event("input",{bubbles:true}));
      node.dispatchEvent(new Event("change",{bubbles:true}));
    } else if (platform === "qzone") {
      const text = payload.text.replace(/\r\n?/g,"\n");
      node.style.whiteSpace = "pre-wrap";
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      const inserted = text.split("\n").every((line, index) =>
        (!index || document.execCommand("insertLineBreak")) &&
        (!line || document.execCommand("insertText", false, line)));
      if (!inserted) return {ok:false};
    } else if (platform === "bilibili") {
      // Preserve newlines without editor-generated markup or empty markers.
      node.style.whiteSpace = "pre-wrap";
      const text = payload.text.replace(/\r\n?/g,"\n");
      // React 系编辑器只认「真的在框里敲进去的字」，直接改 textContent 它会把值丢掉：
      // 页面上看着还是空的，我们却报了一句「正文已填入」。先全选再 execCommand 插入，
      // 实在不行才退回改 DOM。
      let typed = false;
      try {
        const selection = getSelection();
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
        typed = document.execCommand("insertText", false, text);
      } catch {}
      if (!typed || editorText(node) !== text.trim()) {
        node.textContent = text;
        node.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));
      }
    } else {
      const lines = payload.text.replace(/\r\n?/g,"\n").split("\n");
      if (heyboxImageText) {
        const clipboard = new DataTransfer();
        clipboard.setData("text/plain", lines.join("\n"));
        node.dispatchEvent(new ClipboardEvent("paste",{clipboardData:clipboard,bubbles:true,cancelable:true}));
      }
      const inserted = editorText(node) || lines.every((line,index) =>
        (!index || document.execCommand("insertLineBreak")) &&
        (!line || document.execCommand("insertText",false,line)));
      if (!inserted || !editorText(node)) {
        node.replaceChildren(...lines.flatMap((line,index)=>index ? [document.createElement("br"),document.createTextNode(line)] : [document.createTextNode(line)]));
        node.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:payload.text}));
      }
    }
    if (platform === "qzone" && payload.text) {
      // QQ 空间展开状态的编辑器在「失焦」之前不重绘：字其实已经进去了，
      // 但焦点还在框里时它画的是自己的空图层，直到你点别处才把内容显出来。
      // 所以这里主动把焦点挪走，再回读验证——不然又是一次「看着是空的」。
      try {
        node.blur();
        node.dispatchEvent(new FocusEvent("focusout", {bubbles:true}));
        document.body?.focus?.();
      } catch {}
      await new Promise(resolve=>setTimeout(resolve,180));
    }
    if (payload.text && !editorText(node)) return {ok:false};
    // 回读校验：QQ 空间新版是 React 编辑器，写进去也可能被它丢掉。
    // 这时候必须报失败并带上「我们写的是哪个框」，否则界面会一直假成功。
    if (platform === "qzone" && payload.text && editorText(node) !== payload.text.trim()) {
      const box = node.getBoundingClientRect();
      const hint = node.getAttribute("placeholder") || node.getAttribute("data-placeholder") || "";
      return {
        ok:false, mismatch:true,
        detail:`${node.tagName.toLowerCase()}${hint ? ` · ${hint}` : ""} · ${Math.round(box.width)}×${Math.round(box.height)}`,
      };
    }
    if (platform === "qzone" && payload.text) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (!node.isConnected || editorText(node) !== payload.text.replace(/\r\n?/g,"\n").trim()) return {ok:false};
    }
  }
  if (!payload.files.length) return {ok:true,images:0,candidates:platform === "qzone" ? editorsReport(node) : undefined};
  if (heyboxImageText || platform === "bilibili") return {ok:true,images:0,nativePicker:true,editorText:editorText(node)};
  input = imageInput();
  if (!input && platform === "qzone") {
    const before = new Set(imageInputs(document));
    const photoLabels = ["图片","照片","添加图片","上传照片","上传图片","插入图片","本地上传","本地图片","添加照片"];
    const picker = [...root.querySelectorAll('button,a,[role="button"],[title],[aria-label]')].find(item =>
      visible(item) && item.getAttribute("type") !== "submit" &&
      [item.getAttribute("title"),item.getAttribute("aria-label"),item.textContent.trim()].some(label=>photoLabels.includes(label)));
    if (picker) {
      picker.click();
      for (let attempt=0; attempt<12 && !input; attempt++) {
        await new Promise(resolve=>setTimeout(resolve,200));
        input = imageInput() || findImageInput(imageInputs(document).filter(item=>!before.has(item)));
      }
    }
  }
  if (!input || input.disabled || input.files.length) return {ok:true,images:0,photo:platform === "qzone" && payload.files.length > 0};
  const files = new DataTransfer();
  for (const {name,mime,data} of payload.files.slice(0,input.multiple ? payload.files.length : 1)) {
    files.items.add(new File([Uint8Array.from(atob(data),char=>char.charCodeAt(0))],name,{type:mime}));
  }
  input.files = files.files;
  input.dispatchEvent(new Event("input",{bubbles:true}));
  input.dispatchEvent(new Event("change",{bubbles:true}));
  return {ok:true,images:files.files.length};
}

// Both sites create their picker off DOM. Only intercept the picker opened
// by the named image controls, then route files through the site's handler.
async function fillNativeShareImagePicker(platform, attachments, expectedText) {
  const bili = platform === "bilibili";
  const heybox = platform === "heybox" && /^\/creator\/editor\/draft\/image_text(?:\/|$)/.test(location.pathname);
  if (!bili && !heybox) return 0;
  const rootSelector = bili ? ".bili-dyn-publishing" : ".editor-image-text__section";
  const bodySelector = bili ? ".bili-rich-textarea__inner" : '.image-text__edit-content--inner [contenteditable="true"]';
  const gallerySelector = ".editor-image-text__image-seletor.editor__image-wrapper";
  const addSelector = bili ? ".bili-pics-uploader__add" : `${gallerySelector} .editor-image-wrapper__box.upload`;
  const itemSelector = bili ? ".bili-pics-uploader__item" : `${gallerySelector} .editor-image-wrapper__box.draggable`;
  const successSelector = bili ? `${itemSelector}.success` : `${itemSelector} .editor-image-wrapper__box-image`;
  const titleSelector = bili ? ".bili-dyn-publishing__title__input" : ".hb-cpt__editor-title [contenteditable]";
  const visible = (node) => node?.getClientRects().length && getComputedStyle(node).visibility !== "hidden";
  const textOf = (node) => (node.value ?? node.innerText ?? node.textContent).replace(/[\u200b\ufeff]/g,"").trim();
  function getEditor() {
    const editors = [...document.querySelectorAll(`${rootSelector} ${bodySelector}`)].filter(visible);
    return editors.length === 1 ? editors[0] : null;
  }
  const editor = getEditor();
  if (!editor) return 0;
  const root = editor.closest(rootSelector);
  const draftText = expectedText.replace(/\r\n?/g,"\n").trim();
  const isSameDraft = () => editor.isConnected && textOf(editor) === draftText &&
    !editor.querySelector("img,video,[data-attachment]") && !root.querySelector(".bili-dyn-publishing__attachment") &&
    ![...root.querySelectorAll(titleSelector)].some(title => textOf(title));
  if (!isSameDraft() || root.querySelector(itemSelector)) return 0;

  const prototype = HTMLInputElement.prototype;
  const click = prototype.click;
  let picker;
  prototype.click = function(...args) {
    const matching = this.type === "file" && !this.disabled && !this.files.length &&
      !this.isConnected && (bili ? this.name === "upload" : this.accept === "image/*");
    if (!matching) return click.apply(this,args);
    picker ||= this;
  };
  try {
    const add = root.querySelector(addSelector);
    const tool = bili && root.querySelector(".bili-dyn-publishing__tools__item.pic:not(.active):not(.disabled)");
    if (visible(add) && !add.matches('button[type="submit"]')) add.click();
    else if (visible(tool)) {
      tool.click();
      // Vue opens the panel and may request the picker in its update queue.
      await new Promise(resolve => setTimeout(resolve,0));
      const openedAdd = root.querySelector(addSelector);
      if (!picker && visible(openedAdd) && !openedAdd.matches('button[type="submit"]')) openedAdd.click();
    }
  } finally {
    prototype.click = click;
  }

  if (!picker || !isSameDraft() || root.querySelector(itemSelector)) return 0;
  const transfer = new DataTransfer();
  for (const {name,mime,data} of attachments.slice(0,picker.multiple ? attachments.length : 1)) {
    transfer.items.add(new File([Uint8Array.from(atob(data),char=>char.charCodeAt(0))],name,{type:mime}));
  }
  const expectedCount = transfer.files.length;
  picker.files = transfer.files;
  picker.dispatchEvent(new Event("change",{bubbles:true}));
  let count = 0;
  const href = location.href;
  for (let attempt=0; attempt<60 && location.href === href; attempt++) {
    const current = getEditor();
    const publisher = current && textOf(current) === draftText ? current.closest(rootSelector) : null;
    count = publisher?.querySelectorAll(successSelector).length || 0;
    if (count >= expectedCount ||
        (bili && publisher?.querySelectorAll(`${itemSelector}.success,${itemSelector}.error`).length >= expectedCount)) break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  return Math.min(count,expectedCount);
}
