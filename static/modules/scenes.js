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
  function matches(item) {
    const c = current();
    return c.episode_key && c.anime_id === item.anime_id && c.episode_key === item.episode_key &&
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
  }
  async function save(data) {
    const response = await api(url, {method:"POST",body:JSON.stringify(data)});
    items = items.filter(s => s.id !== data.id);
    if (mode !== "off" && response.item) items.unshift(response.item);
    if (loop && loop.id === data.id) loop = null;
    markers();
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
    dialog.innerHTML = '<header><h2>' + esc(title) + '</h2><button type="button" aria-label="关闭">×</button></header>' + content;
    dialog.querySelector("header button").onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function picture(s) {
    return s.image ? '<img loading="lazy" alt="截图已移走或删除" src="/api/offline/screenshot-file?path=' + encodeURIComponent(s.image) + '&amp;thumb=1">' : "";
  }
  function fromImage(image, folder) {
    if (mode === "off") return;
    const existing = items.find(s => s.image === image.relative);
    if (existing) return editor(existing);
    const episode = /第\s*(\d+)\s*集/.exec(image.name);
    const stamp = /_(?:(\d{2})-)?(\d{2})-(\d{2})(?:-\d+)?\.png$/i.exec(image.name);
    const seconds = stamp ? Number(stamp[1] || 0)*3600 + Number(stamp[2])*60 + Number(stamp[3]) : "";
    show("收藏为名场面", '<form>' + picture({image:image.relative}) +
      '<label>关联番剧<select required name="anime"><option value="">选择收藏中的番剧</option></select></label>' +
      '<div><label>类型<select name="type"><option value="0">正片</option><option value="1">特别篇</option></select></label>' +
      '<label>集数<input name="episode" required type="number" min="1" value="' + (episode?.[1] || "") + '"></label>' +
      '<label>时间（秒）<input name="seconds" required type="number" step=".001" min="0" value="' + seconds +
      '"></label></div><small>已尝试从文件名识别，请核对集数和时间。原图留在图片库。</small>' +
      '<label>感想<textarea rows="3" name="note" maxlength="4000"></textarea></label><button class="primary-button">收藏</button></form>');
    const form = dialog.querySelector("form");
    const selector = form.elements.anime;
    for (const a of state.animes) {
      const name = a.display_name || a.name_cn || a.name;
      selector.add(new Option(name, a.id));
      if (name === folder) selector.value = String(a.id);
    }
    form.onsubmit = async e => {
      e.preventDefault();
      const data = new FormData(form);
      const key = data.get("type") + ":" + Number(data.get("episode"));
      form.querySelector("button").disabled = true;
      try {
        await save({anime_id:Number(selector.value),anime:selector.selectedOptions[0].text,
          episode_key:key,episode:episodeLabelOf(key),ms:Math.round(data.get("seconds")*1000),
          image:image.relative,note:data.get("note")});
        dialog.close();
        toast("已收藏名场面");
      } catch (error) {
        form.querySelector("button").disabled = false;
        toast(error.message,"error");
      }
    };
  }
  function editor(s, back = () => dialog.close()) {
    show("编辑名场面", '<form>' + picture(s) + '<strong>' + esc(s.anime + " · " + s.episode) +
      '</strong><div><label>开始（秒）<input required type="number" min="0" step=".001" name="start" value="' + s.ms/1000 +
      '"></label><label>结束（可选，秒）<input type="number" min="0" step=".001" name="end" value="' + (s.end_ms ? s.end_ms/1000 : "") +
      '"></label></div><small>设置结束时间可在本集循环播放。开启名场面期间，自动清理会跳过含片段的本地视频。</small>' +
      '<label>标签<input name="tags" maxlength="120" placeholder="台词、风景、人物…" value="' + esc(s.tags) +
      '"></label><label>感想<textarea rows="4" maxlength="4000" name="note">' + esc(s.note) +
      '</textarea></label><div><button type="button">移除收藏</button><button class="primary-button">保存</button></div></form>');
    const f = dialog.querySelector("form");
    f.onsubmit = async e => {
      e.preventDefault();
      const values = new FormData(f);
      try {
        await save({id:s.id,ms:Math.round(values.get("start")*1000),end_ms:Math.round(values.get("end")*1000),
          note:values.get("note"),tags:values.get("tags")});
        back();
      } catch (error) { toast(error.message,"error"); }
    };
    f.querySelector("button").onclick = async () => {
      if (!confirm("移除这条名场面和感想？图片库中的截图会保留。")) return;
      try { await save({id:s.id,remove:true}); back(); } catch (error) { toast(error.message,"error"); }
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
  function list(filter = () => true, query = "") {
    const subset = items.filter(filter);
    show("名场面 · " + subset.length, '<input type="search" placeholder="搜索番名、标签或感想"><section></section>');
    const search = dialog.querySelector("input");
    search.value = query;
    const area = dialog.querySelector("section");
    search.oninput = () => {
      const shown = subset.filter(s => [s.anime,s.episode,s.tags,s.note].join(" ").toLowerCase().includes(search.value.trim().toLowerCase()));
      area.innerHTML = shown.map(s => '<article>' + picture(s) + '<div><strong>' + esc(s.anime + " · " + s.episode) +
        '</strong><small>' + esc(s.tags) + '</small><p>' + esc(s.note) + '</p><button>▶ ' + time(s.ms) +
        (s.end_ms ? " – " + time(s.end_ms) : "") + '</button><button>编辑</button>' +
        (s.end_ms && matches(s) && el("offlinePlayer").open ? '<button>' + (loop?.id === s.id ? "停止循环" : "循环片段") + '</button>' : "") +
        '</div></article>').join("") || "<p>暂无名场面。播放时可用书签或自动收藏截图。</p>";
      area.querySelectorAll("article").forEach((row,i) => {
        const s = shown[i], [play,edit,repeat] = row.querySelectorAll("button");
        if (s.end_ms) {
          const button = document.createElement("button");
          button.textContent = "导出 MP4";
          button.title = "从本地视频导出到截图目录下的名场面片段文件夹";
          button.onclick = () => exportClip(s,button);
          edit.parentElement.append(button);
        }
        play.onclick = () => jump(s).catch(e => toast(e.message,"error"));
        edit.onclick = () => editor(s, () => list(filter, search.value));
        if (repeat) repeat.onclick = () => { dialog.close(); if (loop?.id === s.id) loop = null; else seek(s,true); };
      });
    };
    search.oninput();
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
    showEpisode: (id,key) => list(s => s.anime_id === Number(id) && s.episode_key === key),
    prepare,configure,fromImage,get enabled(){return mode !== "off";},get separate(){return mode === "separate";}};
  // The existing media settings request supplies the initial mode.
})();
