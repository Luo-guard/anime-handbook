// Local bookmarks share a gallery image, never own the video or image.
(() => {
  const el = id => document.getElementById(id);
  const video = el("offlineVideo");
  if (!video || !el("pcScene") || window.handbookOnline) return;
  const url = "/api/offline/scenes";
  const dialog = document.createElement("dialog");
  dialog.className = "scene-dialog";
  let mode = "off", items = [], generation = 0, loop = null;
  const esc = value => escapeHtml(String(value ?? ""));
  const time = ms => pcFormatTime(Math.floor(ms / 1000));
  const current = () => {
    const o = window.onlinePlayback?.current;
    const n = o && onlineLocalEpisodeNumber(o.episode, o.source, o.context?.target?.first);
    const id = Number(o ? o.animeId : offlineView.playingAnimeId) || 0;
    return { anime_id: id, episode_key: o ? (n ? "0:" + n : String(o.episode.id)) : offlineView.playing?.episode_key };
  };
  function sceneKey(item) {
    const key=item.episode_key;
    if(!item.anime_id || /^\d+:\d+$/.test(key))return key;
    const anime=Number(state.progressAnime?.id)===item.anime_id && state.progressAnime?.episodes?.length
      ? state.progressAnime : state.animes?.find(a=>Number(a.id)===item.anime_id);
    return episodeStorageKey(key,anime);
  }
  function matches(item) {
    const c = current();
    return c.episode_key && c.anime_id === item.anime_id &&
      (c.episode_key===item.episode_key || sceneKey(c)===sceneKey(item)) &&
      (c.anime_id || item.anime === (window.onlinePlayback?.current?.catalogue.title || offlineView.animeName));
  }
  function markers() {
    const bar = el("pcProgress");
    bar.querySelectorAll(".scene-mark").forEach(node => node.remove());
    if (mode === "off" || !Number.isFinite(video.duration) || !video.duration) return;
    for (const item of items.filter(matches)) {
      if (item.ms > video.duration * 1000) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "scene-mark";
      b.title = time(item.ms) + " " + (item.note || "名场面");
      b.style.left = item.ms / (video.duration * 10) + "%";
      for (const type of ["pointerdown","pointerup","pointermove"]) b.addEventListener(type, e => e.stopPropagation());
      b.onclick = e => { e.stopPropagation(); seek(item); };
      bar.append(b);
    }
  }
  function seek(item, repeat = false) {
    loop = repeat ? item : null;
    video.currentTime = Math.max(0, item.ms/1000 - (repeat ? 0 : 3));
    video.play().catch(() => toast("请手动继续播放"));
  }
  video.addEventListener("timeupdate", () => {
    if (loop && video.currentTime * 1000 >= loop.end_ms) video.currentTime = loop.ms / 1000;
  });
  video.addEventListener("emptied", () => { loop = null; markers(); });
  video.addEventListener("loadedmetadata", () => { loop = null; markers(); });
  video.addEventListener("durationchange", markers);

  async function configure(next) {
    const token = ++generation;
    if (next === "off") {
      mode = next;
      items = [];
      loop = null;
      dialog.close();
      update();
      return;
    }
    try {
      const data = await api(url);
      if (token !== generation) return;
      mode = data.mode;
      items = data.items;
      update();
    } catch (e) { if (next) toast(e.message, "error"); }
  }
  function update() {
    const keys = el("keyboardBindings");
    if (keys?.children.length && Boolean(keys.querySelector('[data-shortcut-action="player_scene"]')) !== (mode === "separate")) {
      try { renderKeyboardSettings(readKeyboardSettings()); } catch { /* Keep unsaved conflicting bindings. */ }
    }
    for (const id of ["sceneLibrary","sceneAnime"]) el(id).hidden = mode === "off";
    el("pcScene").hidden = mode !== "separate";
    markers();
    el("feelingsPanel")?.onsceneschanged?.();
  }
  async function save(data) {
    const response = await api(url, {method:"POST",body:JSON.stringify(data)});
    items = items.filter(s => s.id !== data.id);
    if (mode !== "off" && response.item) items.unshift(response.item);
    if (loop && loop.id === data.id) loop = null;
    markers();
    el("feelingsPanel")?.onsceneschanged?.();
    return response.item;
  }
  function prepare({anime, episode, seconds, bookmark, edit}) {
    if (mode === "off" || (!bookmark && mode !== "auto")) return;
    const data = {...current(), anime, episode, ms:Math.round(seconds * 1000)};
    return async image => {
      if (mode === "off" || (!bookmark && mode !== "auto")) return;
      try {
        const item = await save({...data, image});
        if (mode === "off") return;
        toast(image ? "已收藏名场面 · " + time(item.ms) : "图片未入库，已保留时间点");
        if (edit && el("offlinePlayer").open && matches(item)) editor(item);
      } catch (e) { toast("名场面未保存 · " + e.message, "error"); }
    };
  }
  function show(title, content) {
    if (!dialog.open) (document.fullscreenElement || document.body).append(dialog);
    dialog.classList.toggle("scene-browser",title.startsWith("名场面 ·"));
    dialog.setAttribute("aria-label",title);
    dialog.innerHTML = '<header><h2>' + esc(title) + '</h2><button type="button" aria-label="关闭">×</button></header>' + content;
    dialog.querySelector("header button").onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function parseStamp(value){
    const parts=String(value).trim().replaceAll("：",":").split(":");
    if(parts.length>3 || parts.some((part,i)=>
      !(i===parts.length-1 ? /^\d+(?:\.\d{1,3})?$/ : /^\d+$/).test(part) || (i>0 && Number(part)>=60)))return null;
    const ms=Math.round(parts.reduce((sum,v)=>sum*60+Number(v),0)*1000);
    return ms<=360000000 ? ms : null;
  }
  function stamp(ms){
    const pad=n=>String(n).padStart(2,"0");
    return (ms>=3600000?Math.floor(ms/3600000)+":":"")+pad(Math.floor(ms/60000)%60)+":"+pad(Math.floor(ms/1000)%60)+
      (ms%1000?"."+String(ms%1000).padStart(3,"0").replace(/0+$/,""):"");
  }
  function picture(s) {
    return s.image ? '<img loading="lazy" alt="截图已移走或删除" src="/api/offline/screenshot-file?path=' + encodeURIComponent(s.image) + '&amp;thumb=1">' : "";
  }
  function imageAction(relative) {
    return items.some(s => s.image === relative) ? "已收藏 · 编辑" : "收藏为名场面";
  }
  function fromImage(image, folder) {
    if (mode === "off") return;
    const existing = items.find(s => s.image === image.relative);
    const updateAction = () => {
      if (el("libSceneAdd")) el("libSceneAdd").textContent = imageAction(image.relative);
    };
    if (existing) return editor(existing, () => { dialog.close(); updateAction(); });
    const episode = /(?:第\s*(\d+)\s*[集话話]|(特别篇|SP|OP|ED|预告|MAD|其它|本篇|EP)\s*(\d+))/i.exec(image.name);
    const type = ({特别篇:1,SP:1,OP:2,ED:3,预告:4,MAD:5,其它:6})[episode?.[2]?.toUpperCase()] || 0;
    const number = Number(episode?.[1] || episode?.[3]) || "";
    const types = ["正片","特别篇","OP","ED","预告","MAD","其它"];
    show("收藏为名场面", '<form class="scene-import">' + picture({image:image.relative}) +
      '<small>'+esc(image.name)+'</small><label>关联番剧<input type="search" placeholder="输入中文名或原名筛选"></label>' +
      '<select aria-label="选择番剧" required name="anime"></select>' +
      '<div><label>类型<select name="type">' + types.map((name,i) =>
        '<option value="'+i+'"'+(i===type?' selected':'')+'>'+name+'</option>').join("") +
      '</select></label><label>集数<input name="episode" required type="number" min="1" value="'+number+'"></label>' +
      '<label>时间点<input name="stamp" required placeholder="03:25" value="'+esc(image.captureTime || "")+'"></label></div>' +
      '<small>请核对集数和时间。支持分:秒、时:分:秒或纯秒数。原图保留在图片库。</small>' +
      '<label>标签<input name="tags" maxlength="120" placeholder="台词、风景、人物…"></label>' +
      '<label>感想<textarea rows="2" name="note" maxlength="4000"></textarea></label>' +
      '<small role="alert"></small><button class="primary-button">收藏</button></form>');
    const form = dialog.querySelector("form");
    const selector = form.elements.anime;
    const search = form.querySelector("[type=search]");
    const fill = () => {
      const query = search.value.trim().toLowerCase();
      const matches = state.animes.filter(a => [a.display_name,a.name_cn,a.name]
        .some(v => v && v.toLowerCase().includes(query)));
      selector.replaceChildren(new Option(matches.length ? "选择收藏中的番剧" : "未找到番剧",""));
      const exact = [];
      for (const a of matches) {
        const name = a.display_name || a.name_cn || a.name;
        selector.add(new Option(name + (a.air_date ? " · "+a.air_date.slice(0,4) : ""),a.id));
        if (!query && [name,a.name_cn,a.name].includes(folder)) exact.push(a.id);
      }
      if (exact.length===1) selector.value=String(exact[0]);
      else if (query && matches.length===1) selector.selectedIndex=1;
    };
    search.oninput=fill;
    search.onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); selector.focus(); } };
    fill();
    form.onsubmit = async e => {
      e.preventDefault();
      const data = new FormData(form);
      const ms=parseStamp(data.get("stamp"));
      const errorBox = form.querySelector("[role=alert]");
      if(ms==null){
        errorBox.textContent="时间格式有误，请填写如 03:25 或 205。";
        return;
      }
      const anime = state.animes.find(a => String(a.id)===selector.value);
      if (!anime) { errorBox.textContent="请重新选择番剧"; return; }
      const key = data.get("type") + ":" + Number(data.get("episode"));
      form.querySelector("button").disabled = true;
      try {
        await save({anime_id:Number(selector.value),anime:anime.display_name || anime.name_cn || anime.name,
          episode_key:key,episode:episodeLabelOf(key),ms,tags:data.get("tags"),
          image:image.relative,note:data.get("note")});
        updateAction();
        if (form.isConnected) dialog.close();
        toast("已收藏名场面");
      } catch (error) {
        form.querySelector("button").disabled = false;
        errorBox.textContent=error.message;
      }
    };
  }
  function editor(s, back = () => dialog.close()) {
    const timing=(name,label,value)=>'<div class="scene-clock"><label>'+label+
      '<input name="'+name+'" '+(name==="start"?"required":"")+' autocomplete="off" placeholder="分:秒" value="'+value+'"></label>'+
      '<div><button type="button" data-step="-1" aria-label="'+label+'减一秒">−1 秒</button>'+
      '<button type="button" data-step="1" aria-label="'+label+'加一秒">+1 秒</button>'+
      (el("offlinePlayer").open && matches(s)?'<button type="button" data-now>当前播放时间</button>':"")+'</div></div>';
    show("编辑名场面", '<form class="scene-edit"><div class="scene-fields"><div class="scene-lead">'+picture(s)+
      '<strong>'+esc(s.anime+" · "+s.episode)+'</strong></div><div class="scene-clocks">'+
      timing("start","开始时间",stamp(s.ms))+timing("end","结束时间（可选）",s.end_ms?stamp(s.end_ms):"")+
      '</div><small>支持 03:25、1:03:25 或秒数。设置结束时间后可循环和导出片段，自动清理将跳过对应视频。</small>'+
      '<label>标签<input name="tags" maxlength="120" placeholder="台词、风景、人物…" value="'+esc(s.tags)+'"></label>'+
      '<label>感想<textarea rows="3" maxlength="4000" name="note">'+esc(s.note)+'</textarea></label></div>'+
      '<footer><small role="alert"></small><button type="button" data-remove>移除收藏</button>'+
      '<button type="button" data-back>取消</button><button class="primary-button">保存</button></footer></form>');
    const f=dialog.querySelector("form"), error=f.querySelector("[role=alert]");
    const {start,end}=f.elements;
    const invalid=(field,message)=>{
      error.textContent=message;
      field.focus();
      field.select();
    };
    f.querySelector("[data-back]").onclick=()=>back();
    f.querySelectorAll(".scene-clock button").forEach(b=>b.onclick=()=>{
      const field=b.closest(".scene-clock").querySelector("input");
      let ms=parseStamp(field===end && !end.value.trim()?start.value:field.value);
      if(b.hasAttribute("data-now")){
        if(!el("offlinePlayer").open || !matches(s) || !Number.isFinite(video.currentTime)){
          error.textContent="请先播放对应集数。";return;
        }
        ms=Math.round(video.currentTime*1000);
      }else{
        if(ms==null)return invalid(field,"请填写有效时间，例如 03:25。");
        ms=Math.max(0,ms+Number(b.dataset.step)*1000);
      }
      error.textContent="";
      field.value=stamp(ms);
    });
    async function commit(data){
      if(f.inert)return;
      f.inert=true;
      try{
        await save({id:s.id,...data});
        if(f.isConnected && dialog.open)back();
      }catch(e){error.textContent=e.message;}
      finally{f.inert=false;}
    }
    f.onsubmit=e=>{
      e.preventDefault();
      const ms=parseStamp(start.value),endMs=end.value.trim()?parseStamp(end.value):0;
      if(ms==null)return invalid(start,"开始时间有误，请填写如 03:25。");
      if(end.value.trim() && (endMs==null || endMs<=ms))return invalid(end,"结束时间必须晚于开始时间。");
      commit({ms,end_ms:endMs,note:f.elements.note.value,tags:f.elements.tags.value});
    };
    f.querySelector("[data-remove]").onclick=()=>{
      if(confirm("移除这条名场面和感想？图片库中的截图会保留。"))commit({remove:true});
    };
  }
  async function jump(s) {
    if (el("offlinePlayer").open && matches(s)) { dialog.close(); seek(s); return; }
    const anime = state.animes.find(a => Number(a.id) === s.anime_id);
    if (!anime) return toast("未关联收藏，请先打开对应视频");
    const file = await localFileForEpisode(s.episode_key, anime);
    if (!dialog.open) return;
    if (file && file.exists !== false) {
      dialog.close();
      playLocalFile(file.id, Math.max(0,s.ms/1000-3));
    } else if (/^0:\d+$/.test(s.episode_key) && window.onlinePlayback) {
      dialog.close();
      window.onlinePlayback.openAnime(anime,s.episode_key,null,{choose:true,scene:s});
    } else toast("本地视频不可用，截图和感想仍保留");
  }
  async function exportClip(item, button) {
    button.disabled = true;
    button.textContent = "导出中…";
    try {
      const result = await api(url, {method:"POST", timeoutMs:340000,
        body:JSON.stringify({id:item.id, export:true})});
      toast("已导出到 " + result.path);
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; button.textContent = "导出 MP4"; }
  }
  function preview(images,selected){
    const view=document.createElement("dialog");
    view.className="scene-preview";
    view.setAttribute("aria-label","名场面大图");
    view.innerHTML='<button aria-label="关闭">×</button><img alt=""><footer><button aria-label="上一张">‹</button>'+
      '<span aria-live="polite"></span><button aria-label="下一张">›</button></footer>';
    const [close,prev,next]=view.querySelectorAll("button");
    const img=view.querySelector("img");
    let index=images.indexOf(selected);
    function move(step){
      index=(index+step+images.length)%images.length;
      const item=images[index];
      img.src="/api/offline/screenshot-file?path="+encodeURIComponent(item.image);
      img.alt=item.anime+" · "+item.episode+" "+stamp(item.ms);
      view.querySelector("span").textContent=img.alt+"　"+(index+1)+" / "+images.length;
    }
    prev.disabled=next.disabled=images.length===1;
    prev.onclick=()=>move(-1);
    next.onclick=()=>move(1);
    close.onclick=()=>view.close();
    view.onkeydown=e=>{
      if(["ArrowLeft","ArrowRight"].includes(e.key)){
        e.preventDefault();e.stopPropagation();move(e.key==="ArrowLeft"?-1:1);
      }
    };
    view.onclose=()=>view.remove();
    document.body.append(view);
    move(0);
    view.showModal();
  }
  let layout="gallery";
  try {if(localStorage.getItem("scene.layout")==="timeline")layout="timeline";}catch{}
  function list(filter = () => true, query = "", scroll=0) {
    const subset = items.filter(filter);
    show("名场面 · " + subset.length, '<div class="scene-tools"><input type="search" aria-label="搜索名场面" placeholder="搜索番名、集数、标签或感想…">'+
      '<div role="group" aria-label="浏览方式"><button data-layout="gallery">画廊</button><button data-layout="timeline">时间轴</button></div></div><section></section>');
    const search=dialog.querySelector("input"), area=dialog.querySelector("section");
    search.value=query;
    const controls=dialog.querySelectorAll("[data-layout]");
    controls.forEach(b=>b.onclick=()=>{
      layout=b.dataset.layout;
      try{localStorage.setItem("scene.layout",layout);}catch{}
      search.oninput();
    });
    search.oninput=()=>{
      const term=search.value.trim().toLowerCase();
      const shown=subset.filter(s=>[s.anime,s.episode,s.tags,s.note].join(" ").toLowerCase().includes(term));
      const timeline=layout==="timeline";
      controls.forEach(b=>b.setAttribute("aria-pressed",String(layout===b.dataset.layout)));
      area.className="scene-"+layout;
      area.replaceChildren();
      if(!shown.length){
        area.innerHTML='<p role="status">'+(term?"没有找到匹配的名场面，请更换关键词。":"暂无名场面。播放时可用书签或自动收藏截图。")+'</p>';
        return;
      }
      const groups=new Map();
      for(const item of shown){
        const key=timeline ? JSON.stringify([item.anime_id||item.anime,sceneKey(item)||item.episode]) : "";
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(item);
      }
      const ordered=[...groups.values()];
      if(timeline){
        const byEpisode=new Intl.Collator("zh-CN",{numeric:true});
        ordered.sort(([a],[b])=>byEpisode.compare(a.anime,b.anime) ||
          byEpisode.compare(sceneKey(a)||a.episode,sceneKey(b)||b.episode));
        for(const group of ordered)group.sort((a,b)=>a.ms-b.ms);
      }
      const images=ordered.flat().filter(s=>s.image);
      for(const group of ordered){
        if(timeline){
          const heading=document.createElement("h3");
          heading.textContent=group[0].anime+" · "+group[0].episode;
          area.append(heading);
        }
        for(const s of group){
          const row=document.createElement("article");
          const tags=String(s.tags||"").split(/[，、,;；]+/).map(v=>v.trim()).filter(Boolean);
          const title=s.anime+" · "+s.episode;
          const clip=s.end_ms>0;
          const when=stamp(s.ms)+(clip?" – "+stamp(s.end_ms):"");
          row.innerHTML='<div class="scene-still">'+(s.image?'<button data-preview aria-label="放大截图">'+picture(s)+'</button>':"仅时间点")+
            '<button data-play aria-label="播放 '+esc(title+" "+when)+'">▶ '+when+'</button></div>'+
            '<div class="scene-copy">'+(timeline?"":'<strong>'+esc(title)+'</strong>')+
            '<div class="scene-tags">'+tags.map(t=>'<span>'+esc(t)+'</span>').join("")+'</div>'+
            (s.note?'<p>'+esc(s.note)+'</p>':"")+
            '<div class="scene-commands"><button data-edit>编辑</button>'+
            (clip && matches(s) && el("offlinePlayer").open?'<button data-loop>'+(loop?.id===s.id?"停止循环":"循环片段")+'</button>':"")+
            (clip?'<button data-export title="从本地视频导出到截图目录下的名场面片段文件夹">导出 MP4</button>':"")+'</div></div>';
          const find=key=>row.querySelector("[data-"+key+"]");
          if(s.image){
            const img=row.querySelector("img");
            img.alt=title;
            img.onerror=()=>{
              find("preview").replaceWith("截图已移走或删除");
              const index=images.indexOf(s);
              if(index>=0)images.splice(index,1);
            };
            find("preview").onclick=()=>preview(images.slice(),s);
          }
          find("play").onclick=()=>jump(s).catch(e=>toast(e.message,"error"));
          find("edit").onclick=()=>{
            const pos=dialog.scrollTop;
            editor(s,()=>list(filter,search.value,pos));
          };
          if(clip)find("export").onclick=e=>exportClip(s,e.currentTarget);
          if(find("loop"))find("loop").onclick=()=>{
            dialog.close();
            if(loop?.id===s.id)loop=null;
            else seek(s,true);
          };
          area.append(row);
        }
      }
    };
    search.oninput();
    dialog.scrollTop=scroll;
  }
  el("sceneLibrary").onclick = () => list();
  el("sceneAnime").onclick = () => list(s => s.anime_id === Number(state.progressAnime?.id));
  const button = el("pcScene");
  let down = 0;
  button.onpointerdown = () => { down = performance.now(); };
  button.onclick = e => pcScreenshot({bookmark:true,edit:e.detail > 0 && performance.now()-down >= 500});
  for (const target of [button, el("pcScreenshot")]) target.addEventListener("contextmenu", e => {
    if (mode === "off") return;
    e.preventDefault();
    list(matches);
  });
  window.handbookScenes = {
    episodeItems: id => items.filter(s => s.anime_id === Number(id)),
    showEpisode: (id,key,anime) => list(s => s.anime_id === Number(id) && episodeStorageKey(s.episode_key,anime) === key),
    prepare,configure,fromImage,imageAction,get enabled(){return mode !== "off";},get separate(){return mode === "separate";}};
  // The existing media settings request supplies the initial mode.
})();
