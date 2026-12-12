$$(".nav-item[data-view]").forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.view === "collection") {
      applyCollectionHome();
      renderTabs();
      renderCollection();
    }
    switchView(button.dataset.view);
  });
});

$$('[data-stat-period]').forEach((button) => {
  button.addEventListener("click", () => {
    state.statisticsPeriod = button.dataset.statPeriod;
    $$('[data-stat-period]').forEach((item) => item.classList.toggle("active", item === button));
    renderStatistics();
  });
});

$("#statisticsTypeSelect")?.addEventListener("change", (event) => {
  state.statisticsType = event.target.value;
  renderStatistics();
});

let collectionSearchTimer;
$("#searchInput").addEventListener("input", (event) => {
  state.search = event.target.value;
  if (!state.search.trim()) Object.assign(collectionSearchScope, {all:false, anySeason:false});
  clearTimeout(collectionSearchTimer);
  collectionSearchTimer = setTimeout(renderCollection, 120);
});

$("#collectionSearchAll").onclick = () => {
  Object.assign(collectionSearchScope, {all:true, anySeason:true});
  renderCollection();
};
$("#collectionSearchAnySeason").onclick = () => { collectionSearchScope.anySeason = true; renderCollection(); };
$("#collectionSearchRestore").onclick = () => {
  Object.assign(collectionSearchScope, {all:false, anySeason:false});
  renderCollection();
};
const timelineDatePanel = $("#timelineDatePanel");
const timelineDateButton = $("#timelineDateButton");
timelineDateButton.onclick = () => {
  setTimelineDateRange(timelineDateRange.start, timelineDateRange.end);
  timelineDatePanel.showModal();
  timelineDateButton.setAttribute("aria-expanded", "true");
};
$("#closeTimelineDatePanel").onclick = () => timelineDatePanel.close();
timelineDatePanel.addEventListener("close", () => timelineDateButton.setAttribute("aria-expanded", "false"));
$("#timelineDateForm").onsubmit = event => {
  event.preventDefault();
  const start = $("#timelineDateStart").value;
  const end = $("#timelineDateEnd").value;
  if (start && end && start > end) { toast("开始日期不能晚于结束日期", "error"); return; }
  setTimelineDateRange(start, end);
  timelineDatePanel.close();
  renderTimeline();
};
$("#timelineDateClear").onclick = () => { setTimelineDateRange(); timelineDatePanel.close(); renderTimeline(); };

// 只响应主页面滚动，弹窗和列表内部滚动不影响按钮。
function bindBackToTop() {
  const button = $("#backToTop");
  const update = () => {
    const hidden = window.scrollY < Math.min(500, window.innerHeight * 0.65);
    if (button.hidden !== hidden) button.hidden = hidden;
  };
  button.addEventListener("click", event => {
    if (event.detail === 0) $(".main-content").focus({preventScroll:true});
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({top:0, behavior:reduced ? "instant" : "smooth"});
  });
  window.addEventListener("scroll", update, {passive:true});
  window.addEventListener("resize", update);
  window.addEventListener("pageshow", update);
  update();
}
bindBackToTop();

$("#collectionFloatingButton").addEventListener("click", () => {
  const panel = $("#collectionFloatingPanel");
  $$(".collection-control-section", panel).forEach((section) => { section.open = false; });
  $(".cc-body", panel).scrollTop = 0;
  panel.showModal();
  $("#collectionFloatingButton").setAttribute("aria-expanded", "true");
});

$("#closeCollectionFloatingPanel").addEventListener("click", () => {
  $("#collectionFloatingPanel").close();
});

$("#collectionFloatingPanel").addEventListener("close", () => {
  $("#collectionFloatingButton").setAttribute("aria-expanded", "false");
});

$("#ccDone")?.addEventListener("click", () => {
  $("#collectionFloatingPanel").close();
});

let collectionSettingsWrite = Promise.resolve();
function queueCollectionSettings(fields, onSaved, onError = () => {}) {
  collectionSettingsWrite = collectionSettingsWrite.then(async () => {
    try {
      const payload = await api("/api/settings", { method: "PATCH", body: JSON.stringify(fields()) });
      state.settings = ThemeSettingsSession.incoming(payload.settings);
      onSaved(payload);
    } catch (error) {
      onError();
      toast(error.message, "error");
    }
  });
}

// 「恢复默认」= 清空季度筛选 + 当前收藏夹排序回名称升序。
// 只动当前夹，不动别的收藏夹已经单独设好的排序。
$("#ccResetAll")?.addEventListener("click", () => {
  const key = activeVisibilityKey();
  const seasons = [...state.seasonFilters];
  queueCollectionSettings(() => ({
    collection_sort_modes: { ...state.settings.collection_sort_modes, [key]: "name" },
    collection_sort_directions: { ...state.settings.collection_sort_directions, [key]: "asc" },
  }), () => {
    const sameFilter = key === activeVisibilityKey() && seasons.length === state.seasonFilters.size
      && seasons.every(season => state.seasonFilters.has(season));
    if (sameFilter) {
      state.seasonFilters.clear();
      renderSeasonFilter();
    }
    renderCollection();
    toast(sameFilter ? "已恢复默认筛选与排序" : "已恢复默认排序");
  });
});

let timelineSearchTimer = null;
$("#timelineSearchInput").addEventListener("input", (event) => {
  state.timelineSearch = event.target.value;
  clearTimeout(timelineSearchTimer);
  timelineSearchTimer = setTimeout(renderTimeline, 180);
});
setupDismissibleMenu("#timelineThemeFilterButton", "#timelineThemeFilterMenu");
// 设置页的默认展示记录：勾选只改草稿，保存时才写入；「全选」等于清空筛选。
$("#timelineDefaultThemesMenu").addEventListener("click", (event) => {
  if (!event.target.closest("#timelineDefaultThemesAll")) return;
  $$("#timelineDefaultThemesMenu input").forEach((input) => {
    input.checked = false;
  });
});

$("#syncButton").addEventListener("click", syncPrimaryAction);
$("#emptySyncButton").addEventListener("click", startSync);
$("#createCollectionButton").addEventListener("click", createCustomCollection);
$("#createRankingButton").addEventListener("click", createRankingBoard);

for (const [selector, setting] of [
  ["#collectionRatingToggle", "category_rating_visibility"],
  ["#progressBarToggle", "category_progress_visibility"],
]) {
  $(selector).addEventListener("change", event => {
    const input = event.currentTarget;
    const key = activeVisibilityKey();
    const checked = input.checked;
    queueCollectionSettings(() => ({
      [setting]: { ...state.settings[setting], [key]: checked },
    }), payload => {
      if (setting === "category_progress_visibility") {
        state.stats = payload.stats || state.stats;
        commitAnimes(payload.animes || state.animes, { render: false });
        state.custom_collections = payload.custom_collections || state.custom_collections;
      }
      renderCollection();
    }, () => {
      input.checked = state.settings[setting]?.[activeVisibilityKey()] !== false;
    });
  });
}

$$("[data-sort-mode]").forEach(row => row.addEventListener("click", event => {
  const key = activeVisibilityKey();
  const mode = row.dataset.sortMode;
  const direction = event.target.dataset.sortDirection || collectionSortDirection();
  queueCollectionSettings(() => ({
    collection_sort_modes: { ...state.settings.collection_sort_modes, [key]: mode },
    collection_sort_directions: { ...state.settings.collection_sort_directions, [key]: direction },
  }), renderCollection);
}));

$("#sidebarToggle").addEventListener("click", () => setSidebarCollapsed(true));
$("#sidebarReopenButton").addEventListener("click", () => setSidebarCollapsed(false));

$("#episodeCountInput").addEventListener("change", renderEpisodeGrid);

// pointerdown/up 双确认：在弹窗里按下、拖到外面松开不算点外面。
let progressOutsidePress = null;
$("#progressModal").addEventListener("pointerdown", (event) => {
  progressOutsidePress = event.target === event.currentTarget
    ? { x: event.clientX, y: event.clientY }
    : null;
});
$("#progressModal").addEventListener("pointerup", (event) => {
  if (!progressOutsidePress) return;
  const pressed = progressOutsidePress;
  progressOutsidePress = null;
  const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 8;
  if (!moved && event.target === event.currentTarget) {
    event.preventDefault();
    $("#progressModal").close();
  }
});
$("#progressModal").addEventListener("close", () => {
  progressOutsidePress = null;
});
$$("[data-detail-tab]").forEach((button) => button.addEventListener("click", () => {
  const tab = button.dataset.detailTab;
  switchDetailTab(tab);
  if (tab === "characters") loadCharacters();
}));
$("#refreshCharacters").addEventListener("click", () => loadCharacters(true));
// 番剧评论框也能贴图：评论正文同样走 recordImageMatches 渲染。
bindRecordImagePaste($("#animeCommentContent"), {
  onError: message => toast(message, "error"),
  onProgress: message => toast(message),
});

$("#openAnimeComment").addEventListener("click", () => {
  $("#animeCommentForm").classList.remove("hidden");
  $("#animeCommentContent").focus();
});
$("#openAnimeRating").addEventListener("click", async () => {
  const current = state.progressAnime;
  if (!current) return;
  const value = prompt("写下你的个人评分（可自由输入，例如：五星上、夯、S）", current.personal_rating_text || current.personal_score || "");
  if (value === null) return;
  const score = value.trim();
  try {
    const result = await api(`/api/animes/${current.id}/rating`, { method: "POST", body: JSON.stringify({ rating: score }) });
    current.personal_rating_text = score;
    const anime = state.animes.find((item) => item.id === current.id);
    if (anime) anime.personal_rating_text = score;
    if (state.progressAnime?.id === current.id) {
      state.progressAnime.personal_rating_text = score;
      $("#personalRating").textContent = score ? `我的评分 ${score}` : "";
      $("#personalRating").classList.toggle("hidden", !score);
      if (detailCommentTypes().includes("anime_rating")) await renderAnimeComments(current.id);
    }
    renderCollection();
    toast(score ? "评分已写入时间线" : (result.deleted ? "评分与对应记录已删除" : "评分已清除"));
  } catch (error) { toast(error.message, "error"); }
});
$("#openAgeRelated").addEventListener("click", async () => {
  if (!state.progressAnime) return;
  const session = detailSession;
  const button = $("#openAgeRelated");
  // 只改文字那一层：直接写 textContent 会把按钮前面的图标一起抹掉。
  const label = $("#openAgeRelatedLabel");
  button.disabled = true;
  if (label) label.textContent = "正在查找…";
  try {
    const result = await api(`/api/animes/${state.progressAnime.id}/age-related`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (session === detailSession) renderAgeRelated(result.related || {});
  } catch (error) {
    if (session === detailSession) toast(error.message, "error");
  } finally {
    if (session === detailSession) {
      button.disabled = false;
      if (label) label.textContent = "相关番剧";
    }
  }
});
$("#cancelAnimeComment").addEventListener("click", resetCommentEditor);
$("#saveAnimeComment").addEventListener("click", async () => {
  const anime = state.progressAnime;
  const button = $("#saveAnimeComment");
  if (!anime || button.disabled) return;
  const session = commentSession;
  const textarea = $("#animeCommentContent");
  const content = textarea.value;
  button.disabled = true;
  try {
    await api(`/api/animes/${anime.id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        content,
        raw_directives: recordTextFormat({
          themes: [eventTheme({ theme: "anime_comment" }).name],
          anime: anime.display_name,
          content,
        }),
      }),
    });
    if (state.progressAnime?.id === anime.id) renderAnimeComments(anime.id);
    if (session !== commentSession) return;
    if (textarea.value === content) resetCommentEditor();
    toast("番剧评论已写入时间线");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (session === commentSession) button.disabled = false;
  }
});
$("#closeProgress").addEventListener("click", () => $("#progressModal").close());
$("#cancelProgress").addEventListener("click", cancelDetailProgress);
$("#saveProgress").addEventListener("click", saveProgress);

const noteComposer = $("#noteComposer");
const quickRecordDialog = $("#quickRecordDialog");
const noteComposerHome = document.createComment("note composer home");
noteComposer.before(noteComposerHome);
let quickRecordSession = null;
let noteSaving = false;
let noteSession = 0;
// 只有用户在本次记录里手动选了番剧，才认为这条记录「属于」它。
// 同一份草稿保留明确选择，开始新记录时清空。
let noteAnimeExplicit = false;
const noteDraftKey = () => `handbook:note-draft:${state.active_profile?.id || state.user?.id || "default"}`;

function readNoteDraft(key = noteDraftKey()) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function updateNoteDraftActions() {
  $("#noteDraftActions").classList.toggle("hidden", !readNoteDraft() || !noteComposer.classList.contains("hidden"));
}

function saveNoteDraft() {
  const content = $("#noteContent").value;
  // 草稿只记「这次真选过」的番剧；残留值写进草稿，下次打开就会粘上去。
  const anime = currentNoteAnime();
  try {
    if (content.trim() || anime) localStorage.setItem(noteDraftKey(), JSON.stringify({content, anime, themes:[...state.noteThemes]}));
    else localStorage.removeItem(noteDraftKey());
  } catch { /* Keep editing available when browser storage is disabled. */ }
}

function restoreNoteDraft() {
  const draft = readNoteDraft();
  if (!draft || $("#noteContent").value || currentNoteAnime()) return;
  $("#noteContent").value = typeof draft.content === "string" ? draft.content : "";
  $("#noteAnime").value = newRecordDefaultsToOther() ? "" : draft.anime || "";
  noteAnimeExplicit = Boolean($("#noteAnime").value);
  if (Array.isArray(draft.themes)) state.noteThemes = new Set(draft.themes);
  renderNoteThemePicker();
  updateAssociatedAnimeLabel();
}

function clearNoteDraft(key = noteDraftKey()) {
  try { localStorage.removeItem(key); } catch { /* Storage can be unavailable. */ }
}

noteComposer.addEventListener("input", saveNoteDraft);
noteComposer.addEventListener("change", saveNoteDraft);
$("#resumeNoteDraft").onclick = () => $("#writeNoteButton").click();
function resetNoteEditor() {
  noteSession++;
  $("#noteContent").value = "";
  $("#noteAnime").value = "";
  noteAnimeExplicit = false;
  state.noteThemes = new Set(["other"]);
  renderNoteThemePicker();
  updateAssociatedAnimeLabel();
  updateNoteDraftActions();
}

$("#discardNoteDraft").onclick = () => {
  if (noteSaving || !confirm("丢弃这份未保存的感想？")) return;
  clearNoteDraft();
  resetNoteEditor();
};
$("#newNoteDraft").onclick = () => {
  if (noteSaving) return;
  if (($("#noteContent").value.trim() || currentNoteAnime() || readNoteDraft()) &&
      !confirm("新建记录将丢弃当前草稿及关联番剧，继续吗？")) return;
  clearNoteDraft();
  resetNoteEditor();
  $("#noteContent").focus();
};

function openQuickRecord() {
  if (state.user?.read_only) return false;
  if (quickRecordSession) return true;
  restoreNoteDraft();
  if (!noteAnimeExplicit) {
    const select = $("#noteAnime");
    if (select?.value) {
      select.value = "";
      updateAssociatedAnimeLabel();
    }
  }
  const video = $("#offlinePlayer[open] #offlineVideo");
  const playing = video && !video.paused && !video.ended;
  quickRecordSession = {
    inlineOpen: !noteComposer.classList.contains("hidden"),
    resume: playing ? { video, source: video.currentSrc || video.src } : null,
  };
  quickRecordDialog.returnValue = "";
  quickRecordDialog.append(noteComposer);
  noteComposer.classList.remove("hidden");
  enableComposerDrag(quickRecordDialog);
  quickRecordDialog.showModal();
  updateNoteDraftActions();
  if (playing) video.pause();
  $("#noteContent").focus({ preventScroll: true });
  return true;
}

quickRecordDialog.addEventListener("close", () => {
  const session = quickRecordSession;
  quickRecordSession = null;
  noteComposerHome.after(noteComposer);
  noteComposer.classList.toggle("hidden", !session?.inlineOpen || quickRecordDialog.returnValue === "saved");
  updateNoteDraftActions();
  const resume = session?.resume;
  if (resume && $("#offlinePlayer")?.open && (resume.video.currentSrc || resume.video.src) === resume.source) {
    resume.video.play().catch(() => {});
  }
});

$("#writeNoteButton").addEventListener("click", () => {
  restoreNoteDraft();
  $("#noteComposer").classList.remove("hidden");
  updateNoteDraftActions();
  $("#noteContent").focus();
});

$("#closeComposer").addEventListener("click", () => {
  if (quickRecordDialog.open) quickRecordDialog.close();
  else noteComposer.classList.add("hidden");
  updateNoteDraftActions();
});

async function createRecordTheme() {
  const name = prompt("主题名称");
  if (!name?.trim()) return;
  const color = prompt("主题颜色（HEX，例如 #7B61A8）", "#7B61A8");
  if (!/^#[0-9a-f]{6}$/i.test(color || "")) { toast("请输入 6 位 HEX 颜色", "error"); return; }
  const id = `custom_${Date.now()}`;
  const themes = [...allRecordThemes(), { id, name: name.trim(), color: color.toUpperCase(), builtin: false }];
  try {
    const payload = await api("/api/settings", { method: "PATCH", body: JSON.stringify({ record_themes: themes }) });
    state.settings = ThemeSettingsSession.incoming(payload.settings);
    populateAnimeSelect();
    state.noteThemes = new Set([id]);
    updateNoteThemeLabel();
  } catch (error) { toast(error.message, "error"); }
}

setupDismissibleMenu("#noteThemeButton", "#noteThemeMenu");
setupAssociatedAnimeMenu();

async function insertRecordImages(input, textarea, options) {
  const files = [...(input.files || [])];
  input.value = "";
  await insertRecordImageFiles(files, textarea, options);
}

// 剪贴板里图片的统一命名。浏览器给粘贴图片的 name 常常是 image.png 或者空，
// 全部同名会导致插入后分不清是哪张图，所以带时间戳和序号。
function pastedImageName(blob, index, total) {
  const stamp = new Date();
  const pad = value => String(value).padStart(2, "0");
  const base = `粘贴图片-${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-`
    + `${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
  const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[blob.type] || "";
  const suffix = total > 1 ? `-${index + 1}` : "";
  return `${base}${suffix}${extension ? `.${extension}` : ""}`;
}

// 从粘贴事件里挑出图片并补齐文件名。截图工具（QQ、微信、Snipaste）放到剪贴板上
// 的是没有名字的 Blob，直接交给上传函数会得到一个没有扩展名、后端也认不出的文件。
function clipboardImageFiles(event, onError) {
  const data = event.clipboardData;
  if (!data) return [];
  const files = [];
  for (const item of [...(data.items || [])]) {
    if (item.kind !== "file" || !String(item.type || "").startsWith("image/")) continue;
    const blob = item.getAsFile();
    if (blob) files.push(blob);
  }
  if (!files.length) {
    // 少数输入法或旧浏览器只填 files，不回填 items。
    files.push(...[...(data.files || [])].filter(file => String(file.type || "").startsWith("image/")));
  }
  if (!files.length) {
    // 微信、部分网页复制图片时只给 text/html，里面是 <img src="data:image/png;base64,...">。
    // 之前只认文件对象，这种剪贴板会静默失败——「Ctrl+V 没反应」多半就是它。
    files.push(...htmlDataImages(data.getData("text/html") || ""));
  }
  if (!files.length) return [];
  const allowed = new Set(["image/png", "image/jpeg", "image/webp", "image/bmp", "image/x-ms-bmp"]);
  const usable = [];
  for (const [index, blob] of files.entries()) {
    if (!allowed.has(blob.type)) {
      onError?.(`只支持 PNG、JPEG、WebP 图片${blob.type ? `，这张是 ${blob.type}` : ""}`);
      continue;
    }
    const keepName = Boolean(blob.name) && blob.name !== "image.png";
    if (keepName) usable.push(blob);
    else usable.push(new File([blob], pastedImageName(blob, index, files.length), { type: blob.type }));
  }
  return usable;
}

// Windows 剪贴板有时给的是 BMP，浏览器能解码但后端不认，这里转成 PNG。
async function bmpToPng(file) {
  if (!/image\/(bmp|x-ms-bmp)/i.test(file.type || "")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) return file;
    return new File([blob], (file.name || "粘贴图片").replace(/\.[a-z0-9]+$/i, "") + ".png", { type: "image/png" });
  } catch (error) {
    return file;
  }
}

// QQ 截图的剪贴板有时只给 text/html，里面是 <img src="file:///C:/...">。
// 浏览器读不了 file://，但电脑自己能读——把路径交给后端导入。
function clipboardHtmlPaths(html) {
  if (!html || html.toLowerCase().indexOf("file:") === -1) return [];
  const found = [];
  const pattern = /<img[^>]+src=["']([^"']+)["']/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const src = match[1].trim();
    if (src.slice(0, 5).toLowerCase() !== "file:") continue;
    let rest = src.slice(5);
    while (rest.startsWith("/")) rest = rest.slice(1);
    let path;
    try { path = decodeURIComponent(rest).split("/").join("\\"); }
    catch { continue; }
    if (path && !found.includes(path)) found.push(path);
  }
  return found;
}

// 把 <img src="data:image/png;base64,..."> 变成 File；顺手把 BMP（部分剪贴板给这个）
// 转成 PNG，浏览器和后端都认。
function htmlDataImages(html) {
  if (!html || !html.includes("data:image/")) return [];
  const found = [];
  const pattern = /<img[^>]+src=["'](data:image\/(png|jpe?g|webp|bmp);base64,[^"']+)["']/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const data = match[1];
    const mime = `image/${match[2].toLowerCase() === "jpg" ? "jpeg" : match[2].toLowerCase()}`;
    try {
      const binary = atob(data.slice(data.indexOf(",") + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mime });
      found.push(new File([blob], pastedImageName(blob, found.length, 1), { type: mime }));
    } catch (error) {
      // 坏掉的 data URI 直接跳过，不影响其它图片
    }
  }
  return found;
}

// Ctrl+V 直接贴图。剪贴板里没有图片就不拦，纯文字粘贴仍走浏览器默认行为；
// 图文同时存在时先把文字补到光标处，再插入图片。
function describeClipboard(data) {
  if (!data) return "拿不到剪贴板数据";
  const types = [...(data.types || [])];
  const items = [...(data.items || [])].map(item => `${item.kind}:${item.type || "空"}`);
  return `类型 [${types.join(", ") || "空"}]，条目 [${items.join(", ") || "空"}]，文件 ${(data.files || []).length} 个`;
}

function bindRecordImagePaste(textarea, { onProgress, onError, onSuccess } = {}) {
  if (!textarea) return;
  textarea.addEventListener("paste", event =>
    handlePasteImages(event, textarea, { onProgress, onError, onSuccess })
  );
}

// 三种来源依次尝试：文件对象 → data URI → 本地文件路径（QQ 截图常见）。
// 返回 true 表示已经接管这次粘贴。
async function handlePasteImages(event, textarea, options = {}) {
  const data = event.clipboardData;
  const onError = options.onError ?? (message => toast(message, "error"));
  let imageError = "";
  const files = clipboardImageFiles(event, message => { imageError = message; });
  if (files.length) {
    event.preventDefault();
    if (imageError) onError(imageError);
    const plain = String(data?.getData("text/plain") || "");
    if (plain) textarea.setRangeText(plain, textarea.selectionStart, textarea.selectionEnd, "end");
    await insertRecordImageFiles(files, textarea, options);
    return true;
  }
  const html = String(data?.getData("text/html") || "");
  const paths = clipboardHtmlPaths(html);
  if (paths.length) {
    event.preventDefault();
    await insertRecordImagePaths(paths, textarea, options);
    return true;
  }
  if (imageError || [...(data?.types || [])].some(type => /^image\//i.test(type)) || /<img\b/i.test(html)) {
    // 粘贴默认动作必须在事件派发期间拦截，异步回调到达时已经太晚。
    event.preventDefault();
    onError(imageError || `没认出剪贴板里的图片（${describeClipboard(data)}）`);
    return true;
  }
  return false;
}

// 详情和感想会复用同一个输入框，isConnected 不能区分切番、取消和切档案。
function recordImageTarget(textarea) {
  const owner = noteDraftKey();
  const session = textarea === $("#animeCommentContent") ? () => commentSession
    : textarea === $("#noteContent") ? () => noteSession : () => null;
  const initial = session();
  return () => textarea.isConnected && session() === initial && noteDraftKey() === owner;
}

// 后端按路径把本机图片读进来（浏览器读不了 file://，电脑自己可以）。
async function insertRecordImagePaths(paths, textarea, { onProgress = toast, onError = message => toast(message, "error"), onSuccess = toast } = {}) {
  if (paths.length > 9) return onError("一次最多插入 9 张图片");
  const current = recordImageTarget(textarea);
  const inserts = [];
  try {
    for (const path of paths) {
      if (!current()) return;
      onProgress("正在插入图片");
      const result = await api("/api/record-images/from-path", {
        method: "POST",
        body: JSON.stringify({ path }),
      });
      const name = path.split(/[\\/]/).pop() || "粘贴图片";
      inserts.push(`![${name.replace(/[\[\]\r\n]/g, "-")}](${result.url})`);
    }
  } catch (error) {
    onError(error.message || "读取本地图片失败");
    return;
  }
  if (!current()) return;
  textarea.setRangeText(inserts.join("\n"), textarea.selectionStart, textarea.selectionEnd, "end");
  onSuccess(inserts.length > 1 ? `已插入 ${inserts.length} 张图片` : "已插入图片");
}

async function insertRecordImageFiles(files, textarea, {onError = message => toast(message, "error"), ...uploadOptions} = {}) {
  if (!files.length) return;
  if (files.length > 9) {
    onError("一次最多插入 9 张图片");
    return;
  }
  const oversized = files.find(file => file.size > 8 * 1024 * 1024);
  if (oversized) {
    onError(`图片「${oversized.name}」不能超过 8 MB`);
    return;
  }
  try {
    await uploadRecordImageFiles(files, files.length, textarea, uploadOptions);
  } catch (error) {
    onError(error.message);
  }
}

async function uploadRecordImageFiles(files, total, textarea, { signal, onProgress = toast, onSuccess = toast } = {}) {
  const current = recordImageTarget(textarea);
  const inserts = [];
  for await (const rawFile of files) {
    const file = await bmpToPng(rawFile);
    if (file.size > 8 * 1024 * 1024) throw new Error(`图片「${file.name}」不能超过 8 MB`);
    if (!current()) return;
    onProgress(total > 1 ? `正在插入图片 ${inserts.length + 1}/${total}` : "正在插入图片");
    const result = window.handbookOnline
      ? await window.handbookOnline.uploadImage("/api/record-images", file)
      : await (async () => {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error("读取图片失败"));
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        });
        return api("/api/record-images", {
          method: "POST",
          body: JSON.stringify({ data }),
          signal,
        });
      })();
    const label = file.name.replace(/[\[\]\r\n]/g, "-");
    inserts.push(`![${label}](${result.url})`);
  }
  signal?.throwIfAborted();
  if (!current()) return;
  const insert = inserts.join("\n");
  textarea.setRangeText(insert, textarea.selectionStart, textarea.selectionEnd, "end");
  if (textarea === $("#noteContent")) saveNoteDraft();
  textarea.focus();
  onSuccess(total > 1 ? `${total} 张图片已插入记录` : "图片已插入记录");
}

function bindRecordImageInput(input, textarea, animeId, afterInsert = () => {}, {setUploading = () => {}, ...options} = {}) {
  let nativePicker = false;
  input.addEventListener("change", async () => {
    setUploading(true);
    try {
      await insertRecordImages(input, textarea, options);
      if (textarea.isConnected) afterInsert();
    } finally {
      setUploading(false);
    }
  });
  input.addEventListener("click", (event) => {
    if (nativePicker || window.handbookOnline) return;
    const id = animeId();
    if (!id) return;
    event.preventDefault();
    openRecordImageFolder(id, textarea, () => {
      if (typeof input.showPicker === "function") {
        input.showPicker();
      } else {
        nativePicker = true;
        try { input.click(); }
        finally { nativePicker = false; }
      }
    }, afterInsert);
  });
}

async function openRecordImageFolder(animeId, textarea, browse, afterInsert) {
  const dialog = $("#recordImagePicker");
  if (dialog.open) return;
  const folder = $("#recordImageFolder");
  const choices = $("#recordImageChoices");
  const insert = $("#recordImageInsert");
  const selectAll = $("#recordImageSelectAll");
  const request = new AbortController();
  const selection = new Set();
  const checks = [];
  let images = [];
  let inserting = false;
  let drag = null;
  let dragged = false;
  const updateSelection = () => {
    checks.forEach((check, index) => check.setAttribute("aria-pressed", String(selection.has(index))));
    $("#recordImageCount").textContent = `已选 ${selection.size} 张`;
    selectAll.disabled = inserting || !images.length;
    selectAll.textContent = images.length && selection.size === images.length ? "取消全选" : "全选";
    insert.disabled = inserting || !selection.size;
    insert.textContent = selection.size ? `插入 ${selection.size} 张` : "插入";
  };
  choices.replaceChildren();
  updateSelection();
  folder.textContent = "正在查找番剧图片…";
  dialog.showModal();
  dialog.addEventListener("close", () => request.abort(), { once: true });
  const openNative = () => {
    browse();
    dialog.close();
  };
  $("#recordImageBrowse").onclick = () => {
    if (inserting) return;
    try { openNative(); }
    catch (error) { toast(error.message, "error"); }
  };
  selectAll.onclick = () => {
    if (selection.size === images.length) selection.clear();
    else images.forEach((_, index) => selection.add(index));
    updateSelection();
  };
  insert.onclick = async () => {
    inserting = true;
    updateSelection();
    try {
      const selectedImages = images.filter((_, index) => selection.has(index));
      async function* readImages() {
        for (const image of selectedImages) {
          const response = await fetch(libImageUrl(image.relative), { signal: request.signal });
          if (!response.ok) throw new Error(`无法读取「${image.name}」`);
          const blob = await response.blob();
          yield new File([blob], image.name, { type: blob.type });
        }
      }
      await uploadRecordImageFiles(readImages(), selectedImages.length, textarea, {
        signal: request.signal,
        onProgress: message => { folder.textContent = message; },
      });
      if (request.signal.aborted) return;
      dialog.close();
      if (textarea.isConnected) {
        textarea.focus();
        afterInsert();
      }
    } catch (error) {
      if (!request.signal.aborted) {
        folder.textContent = error.message;
        toast(error.message, "error");
        inserting = false;
        updateSelection();
      }
    }
  };
  try {
    const data = await api(`/api/offline/screenshots?anime_id=${encodeURIComponent(animeId)}`, {
      signal: request.signal,
    });
    if (request.signal.aborted || !dialog.open) return;
    const group = data.groups?.[0];
    if (!group) {
      folder.textContent = "图片库里没有这部番的文件夹。";
      try { openNative(); }
      catch { $("#recordImageBrowse").focus(); }
      return;
    }
    folder.textContent = group.images.length ? group.folder : `${group.folder} · 文件夹里还没有图片`;
    images = group.images;
    images.forEach((image, index) => {
      const tile = document.createElement("div");
      tile.className = "record-image-tile";
      tile.dataset.imageIndex = index;
      const option = document.createElement("button");
      option.type = "button";
      option.className = "lib-image-thumb";
      option.title = image.name;
      const preview = document.createElement("img");
      preview.src = libImageUrl(image.relative);
      preview.loading = "lazy";
      preview.alt = image.name;
      preview.draggable = false;
      option.append(preview);
      option.onclick = (event) => {
        if (!inserting && (!dragged || !event.detail)) openRecordImagePreview(images, index, group.folder);
      };
      const check = document.createElement("button");
      check.type = "button";
      check.className = "record-image-check";
      check.setAttribute("aria-label", `选择 ${image.name}`);
      check.textContent = "✓";
      check.onclick = (event) => {
        if (inserting || (dragged && event.detail)) return;
        if (selection.has(index)) selection.delete(index);
        else selection.add(index);
        updateSelection();
      };
      checks.push(check);
      tile.append(option, check);
      choices.append(tile);
    });
    updateSelection();
    choices.addEventListener("pointerdown", (event) => {
      dragged = false;
      if (inserting || event.pointerType !== "mouse" || event.button !== 0) return;
      const tile = event.target.closest("[data-image-index]");
      if (tile) drag = { id: event.pointerId, x: event.clientX, y: event.clientY, index: Number(tile.dataset.imageIndex) };
    }, { signal: request.signal });
    window.addEventListener("pointermove", (event) => {
      if (inserting || !drag || event.pointerId !== drag.id || !(event.buttons & 1)) return;
      if (!dragged && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      dragged = true;
      const previousSize = selection.size;
      const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-image-index]");
      if (tile && choices.contains(tile)) selection.add(Number(tile.dataset.imageIndex));
      selection.add(drag.index);
      if (selection.size !== previousSize) updateSelection();
    }, { signal: request.signal });
    const stopDrag = () => { drag = null; };
    for (const type of ["pointerup", "pointercancel", "blur"]) {
      window.addEventListener(type, stopDrag, { signal: request.signal });
    }
  } catch (error) {
    if (!request.signal.aborted) folder.textContent = "暂时无法读取图片库，可以从电脑选择。";
  }
}

$("#noteAnime")?.addEventListener("change", () => {
  noteAnimeExplicit = Boolean($("#noteAnime").value);
});

// 这条记录「当前属于哪部番」的唯一判定：草稿带走的值、上次残留的下拉值都不算。
function currentNoteAnime() {
  if (newRecordDefaultsToOther() || !noteAnimeExplicit) return "";
  return $("#noteAnime").value || "";
}

function currentNoteAnimeRecord() {
  const id = currentNoteAnime();
  return id ? state.animes.find(anime => String(anime.id) === id) || null : null;
}

bindRecordImageInput($("#noteImageInput"), $("#noteContent"),
  () => currentNoteAnime() || null);
bindRecordImagePaste($("#noteContent"), {
  onError: message => toast(message, "error"),
  onProgress: message => toast(message),
  onSuccess: () => saveNoteDraft(),
});

// 焦点落在记录面板的空白处（没点进输入框）时，Ctrl+V 不该没反应：
// 把图片转交到正文框，光标位置由正文框自己决定。
// Ctrl+V 被输入法或浏览器吞掉时的退路：直接读剪贴板（需要浏览器授权）。
$("#notePasteButton")?.addEventListener("click", async () => {
  const textarea = $("#noteContent");
  const current = recordImageTarget(textarea);
  try {
    if (!navigator.clipboard?.read) throw new Error("这个浏览器不支持读剪贴板");
    const items = await navigator.clipboard.read();
    const files = [];
    for (const item of items) {
      const type = [...(item.types || [])].find(value => value.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      files.push(new File([blob], pastedImageName(blob, files.length, 1), { type }));
    }
    if (!files.length) {
      toast("剪贴板里没有图片");
      return;
    }
    if (!current()) return;
    textarea.focus();
    await insertRecordImageFiles(files, textarea, { onSuccess: () => saveNoteDraft() });
  } catch (error) {
    toast(`读不到剪贴板：${error.message}`, "error");
  }
});

// 最外层的兜底：记录面板开着，但焦点在页面空白处、按钮或弹窗本身上时，
// 粘贴事件只会冒泡到 document，谁也接不到——这才是「Ctrl+V 完全没反应」的常见原因。
document.addEventListener("paste", async (event) => {
  if (event.defaultPrevented) return;
  const textarea = $("#noteContent");
  if (!textarea || noteComposer.classList.contains("hidden")) return;
  const target = event.target;
  if (target === textarea) return;
  if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;
  textarea.focus();
  await handlePasteImages(event, textarea, { onSuccess: () => saveNoteDraft() });
});

noteComposer.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (noteSaving) return;
  noteSaving = true;
  const owner = noteDraftKey();
  const submitted = $("#noteContent").value;
  const submittedThemes = JSON.stringify([...state.noteThemes]);
  const submittedAnime = $("#noteAnime").value;
  const submit = noteComposer.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    await api("/api/notes", {
      method: "POST",
      body: JSON.stringify({
        content: $("#noteContent").value,
        anime_id: currentNoteAnime() || null,
        theme: [...state.noteThemes][0] || "other",
        themes: [...state.noteThemes],
        raw_directives: recordTextFormat({
          themes: recordThemes().filter((theme) => state.noteThemes.has(theme.id)).map((theme) => theme.name),
          anime: currentNoteAnimeRecord()?.display_name || "",
          content: $("#noteContent").value,
        }),
      }),
    });
    if (owner !== noteDraftKey()) { clearNoteDraft(owner); return; }
    if ($("#noteContent").value !== submitted || $("#noteAnime").value !== submittedAnime || JSON.stringify([...state.noteThemes]) !== submittedThemes) {
      saveNoteDraft();
      toast("感想已保存，后续修改留在草稿里");
      return;
    }
    clearNoteDraft(owner);
    resetNoteEditor();
    if (quickRecordDialog.open) quickRecordDialog.close("saved");
    else noteComposer.classList.add("hidden");
    updateNoteDraftActions();
    toast("感想已写入时间线");
    if (state.activeView === "timeline") await renderTimeline();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
    noteSaving = false;
  }
});

function openHandbookSettings(tab = "main", target) {
  const modal = $("#settingsModal");
  if (!modal.open) {
    if (ThemeSettingsSession.suspended) ThemeSettingsSession.resume();
    else {
      prepareHandbookSettings();
      modal.showModal();
    }
  }
  showSettingsSection(tab, target);
}

function prepareHandbookSettings() {
  if (typeof resetPlaybackTlsSettings === "function") resetPlaybackTlsSettings();
  ThemeSettingsSession.begin();
  $("#dayStartInput").value = state.settings.day_start_hour;
  $("#showEpisodeBalanceInput").checked = state.settings.show_episode_balance !== false;
  $("#episodeBalanceInitialInput").value = Number(state.settings.episode_balance_initial ?? 237);
  $("#episodeBalanceDailyTargetInput").value = Number(state.settings.episode_balance_daily_target ?? 8);
  renderStatisticsPlanPreview();
  $("#statisticsDefaultThemeInput").innerHTML = [
    '<option value="all">全部记录</option>',
    ...allRecordThemes().map((theme) => `<option value="${escapeHtml(theme.id)}">${escapeHtml(theme.name)}</option>`),
  ].join("");
  $("#statisticsDefaultThemeInput").value = statisticsDefaultTheme();
  setupSettingsTabs();
  renderSettingsPanels();
  refreshSharingSettings().catch(() => {});
  refreshWebdavSettings().catch(() => {});
  initSettingsSearch();
  initAutoOpenOfflineSetting();
}

function renderStatisticsPlanPreview() {
  const target = $("#episodeBalanceDailyTargetInput");
  const preview = $("#episodeBalanceDailyPreview");
  const amount = target.valueAsNumber;
  preview.textContent = !target.validity.valid || !Number.isInteger(amount)
    ? "填写计划集数"
    : amount === 0 ? "不增加" : `+${amount} 集`;
  const hour = $("#dayStartInput").valueAsNumber;
  const time = Number.isInteger(hour) && hour >= 0 && hour < 24 ? `${String(hour).padStart(2, "0")}:00` : "";
  $("#episodeBalanceDayStartLink").textContent = time ? `一天从 ${time} 开始 · 调整` : "调整一天的起始时间";
}

$("#episodeBalanceDailyTargetInput").addEventListener("input", renderStatisticsPlanPreview);
$("#dayStartInput").addEventListener("input", renderStatisticsPlanPreview);
$("#episodeBalanceDayStartLink").addEventListener("click", () => showSettingsSection("record", "#dayStartInput"));

$("#settingsButton").addEventListener("click", () => {
  if (ThemeSettingsSession.suspended) ThemeSettingsSession.resume();
  else openHandbookSettings();
});

let sharingSettingsRequest = 0;
let webdavSettingsRequest = 0;

async function refreshSharingSettings() {
  const request = ++sharingSettingsRequest;
  const folder = $("#sharingFolderInput").value;
  const payload = await api("/api/sharing");
  if (request !== sharingSettingsRequest) return;
  state.sharing = payload.sharing || {};
  state.sharing_available_profiles = payload.available_profiles || [];
  renderSharingSettings($("#sharingFolderInput").value !== folder);
}

const WEBDAV_FORM_FIELDS = ["webdavUrlInput", "webdavUsernameInput", "webdavAccountIdInput", "autoWebdavSyncInput"];
function readWebdavForm() {
  return Object.fromEntries(WEBDAV_FORM_FIELDS.map(id => {
    const input = document.getElementById(id);
    return [id, input.type === "checkbox" ? input.checked : input.value];
  }));
}

async function refreshWebdavSettings() {
  const request = ++webdavSettingsRequest;
  const form = readWebdavForm();
  const payload = await api("/api/webdav");
  if (request !== webdavSettingsRequest) return;
  state.webdav = payload.webdav || {};
  renderWebdavSettings(form);
}

async function saveWebdavSettings() {
  webdavSettingsRequest += 1;
  const form = readWebdavForm();
  const password = $("#webdavPasswordInput").value;
  const payload = await api("/api/webdav/configure", {
    method: "POST",
    body: JSON.stringify({
      url: form.webdavUrlInput.trim(),
      username: form.webdavUsernameInput.trim(),
      password,
      account_id: form.webdavAccountIdInput.trim(),
      auto_sync: form.autoWebdavSyncInput,
    }),
  });
  webdavSettingsRequest += 1;
  state.webdav = payload.webdav || {};
  if ($("#webdavPasswordInput").value === password) $("#webdavPasswordInput").value = "";
  renderWebdavSettings(form);
  return payload;
}

$("#saveWebdavButton").addEventListener("click", async () => {
  try { await saveWebdavSettings(); toast("坚果云配置已保存"); } catch (error) { toast(error.message, "error"); }
});

$("#testWebdavButton").addEventListener("click", async () => {
  try {
    await saveWebdavSettings();
    const payload = await api("/api/webdav/test", { method: "POST", body: JSON.stringify({}) });
    toast(payload.message || "坚果云连接成功");
  } catch (error) { toast(error.message, "error"); }
});

async function syncWebdav(options = {}) {
  if (state.webdavSyncRunning) return;
  state.webdavSyncRunning = true;
  renderSyncButton();
  $("#syncWebdavButton").disabled = true;
  try {
    // The header uses saved credentials; only the settings button saves its form.
    if (options.saveConfig) await saveWebdavSettings();
    let payload = await api("/api/webdav/sync", { method: "POST", body: JSON.stringify({}) });
    if (payload.conflict) {
      const dialog = $("#webdavConflictModal");
      dialog.returnValue = "";
      dialog.showModal();
      const resolution = await new Promise(resolve => {
        dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
      });
      if (resolution !== "local" && resolution !== "remote") return;
      payload = await api("/api/webdav/sync", {
        method: "POST",
        body: JSON.stringify({ resolution, conflict_token: payload.conflict_token }),
      });
    }
    applyCollectionSnapshot({
      webdav: payload.webdav || state.webdav,
      settings: payload.settings || state.settings,
      animes: payload.animes,
      custom_collections: payload.custom_collections || state.custom_collections,
      ranking_boards: payload.ranking_boards || state.ranking_boards,
      ranking_templates: payload.ranking_templates || state.ranking_templates,
      stats: payload.stats || state.stats,
    });
    applyTheme(); renderStats(); renderTabs(); renderCollection(); renderSettingsPanels(); renderWebdavSettings();
    switchView(state.activeView);
    toast([payload.message, payload.kazumi && payload.kazumi.message].filter(Boolean).join(" · ") || "坚果云同步完成");
  } catch (error) { toast(error.message, "error"); }
  finally {
    state.webdavSyncRunning = false;
    renderSyncButton();
    $("#syncWebdavButton").disabled = false;
  }
}

$("#syncWebdavButton").addEventListener("click", () => syncWebdav({ saveConfig: true }));

$("#copyWebdavAccountIdButton").addEventListener("click", async () => {
  const value = $("#webdavAccountIdInput").value.trim();
  if (!value) { toast("请先保存或填写云端账号标识", "error"); return; }
  try {
    await navigator.clipboard.writeText(value);
    toast("云端账号标识已复制，可粘贴到另一台设备");
  } catch (_) {
    $("#webdavAccountIdInput").select();
    toast("已选中云端账号标识，请按 Ctrl+C 复制");
  }
});

$("#configureSharingButton").addEventListener("click", async () => {
  try {
    const payload = await api("/api/sharing/configure", {
      method: "POST",
      body: JSON.stringify({ shared_folder: $("#sharingFolderInput").value.trim() }),
    });
    state.sharing = payload.sharing || {};
    await refreshSharingSettings();
    toast("共享目录已保存");
  } catch (error) { toast(error.message, "error"); }
});

$("#publishSharingButton").addEventListener("click", async () => {
  try {
    const payload = await api("/api/sharing/publish", { method: "POST", body: JSON.stringify({}) });
    await refreshSharingSettings();
    toast(`已发布当前账号快照：${payload.snapshot?.published_at || "完成"}`);
  } catch (error) { toast(error.message, "error"); }
});

$("#autoPublishSharingInput").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  if (input.disabled) return;
  const enabled = input.checked;
  const previous = state.sharing?.auto_publish !== false;
  input.disabled = true;
  sharingSettingsRequest += 1;
  try {
    const payload = await api("/api/sharing/auto-publish", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    });
    state.sharing = payload.sharing || state.sharing;
    input.checked = state.sharing?.auto_publish !== false;
    toast(input.checked ? "已开启每 30 分钟自动发布" : "已关闭自动发布");
  } catch (error) {
    input.checked = previous;
    toast(error.message, "error");
  } finally {
    sharingSettingsRequest += 1;
    input.disabled = false;
  }
});

$("#createHandbookProfileButton").addEventListener("click", async () => {
  const name = prompt("新手账账号名称");
  if (!name?.trim()) return;
  const detectedKazumiPath = state.sync?.kazumi_path || "";
  const kazumiPath = prompt(
    "绑定本机 Kazumi 收藏数据库文件（collectibles.hive）的完整路径。已自动填入检测到的路径，可修改。",
    detectedKazumiPath,
  ) ?? "";
  try {
    const payload = await api("/api/profiles", { method: "POST", body: JSON.stringify({ name: name.trim(), kazumi_path: kazumiPath.trim() }) });
    state.profiles = payload.profiles || state.profiles;
    renderSharingSettings();
    toast("新账号已创建；打开后即可独立使用");
  } catch (error) { toast(error.message, "error"); }
});

$("#renameHandbookProfileButton").addEventListener("click", async () => {
  const profileId = $("#handbookProfileInput").value;
  const profile = (state.profiles || []).find((item) => item.id === profileId);
  if (!profileId || !profile) return;
  const name = prompt("账号新名称", profile.name || "");
  if (name === null || !name.trim()) return;
  try {
    const payload = await api(`/api/profiles/${encodeURIComponent(profileId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name: name.trim() }),
    });
    state.profiles = payload.profiles || state.profiles;
    if (state.active_profile?.id === profileId) state.active_profile = payload.profile || state.active_profile;
    renderSharingSettings();
    toast("账号名称已修改");
  } catch (error) { toast(error.message, "error"); }
});

$("#deleteHandbookProfileButton").addEventListener("click", async () => {
  const profileId = $("#handbookProfileInput").value;
  const profile = (state.profiles || []).find((item) => item.id === profileId);
  if (!profileId || !profile) return;
  if (profileId === state.active_profile?.id) {
    toast("请先打开其他账号，再删除当前账号", "error");
    return;
  }
  const approved = confirm(
    `确定从本机账号列表删除“${profile.name}”？\n\n这会删除本机镜像数据，但不会删除 Syncthing 共享文件夹中的发布快照。`,
  );
  if (!approved) return;
  try {
    const payload = await api(`/api/profiles/${encodeURIComponent(profileId)}`, { method: "DELETE" });
    state.profiles = payload.profiles || state.profiles;
    state.sharing = payload.sharing || state.sharing;
    renderSharingSettings();
    toast("账号已从本机列表删除");
  } catch (error) { toast(error.message, "error"); }
});

$("#activateHandbookProfileButton").addEventListener("click", async () => {
  const profileId = $("#handbookProfileInput").value;
  const switchingProfile = profileId !== String(state.active_profile?.id ?? "");
  if (switchingProfile && state.rankingDirtyBoards.size && !confirm("切换账号将放弃当前账号的未保存榜单排序。确定切换吗？")) return;
  try {
    const payload = await api("/api/profiles/activate", { method: "POST", body: JSON.stringify({ profile_id: profileId }) });
    if (switchingProfile) {
      resetRankingWorkspace();
      resetLibResourceSearch();
    }
    ThemeSettingsSession.finish(false);
    applyCollectionSnapshot(payload);
    if (switchingProfile) {
      resetNoteEditor();
      populateAnimeSelect();
      noteComposer.classList.add("hidden");
      updateNoteDraftActions();
    }
    ThemeSettingsSession.begin();
    applyTheme();
    renderStats(); renderTabs(); renderCollection(); renderSettingsPanels();
    if (state.activeView === "ranking") renderRanking();
    toast("已切换手账账号");
  } catch (error) { toast(error.message, "error"); }
});

$("#loadSharedProfilesButton").addEventListener("click", async () => {
  try { await refreshSharingSettings(); toast("已检查共享账号"); } catch (error) { toast(error.message, "error"); }
});

$("#sharedProfileList").addEventListener("click", async (event) => {
  const button = event.target.closest(".load-shared-profile");
  if (!button) return;
  try {
    const payload = await api("/api/sharing/load", { method: "POST", body: JSON.stringify({ profile_id: button.dataset.profileId }) });
    state.profiles = payload.profiles || state.profiles;
    await refreshSharingSettings();
    toast("共享账号已加载；可在上方账号列表中打开");
  } catch (error) { toast(error.message, "error"); }
});

$("#sharedProfileList").addEventListener("change", async (event) => {
  if (!event.target.matches(".resident-shared-profile")) return;
  const selected = $$(".resident-shared-profile").filter((input) => input.checked).map((input) => input.dataset.profileId);
  try {
    const payload = await api("/api/sharing/resident-profiles", { method: "POST", body: JSON.stringify({ profile_ids: selected }) });
    state.sharing = payload.sharing || state.sharing;
    toast("常驻加载设置已保存");
  } catch (error) { toast(error.message, "error"); }
});

const bgmSourceGrid = $("#bgmSourceGrid");
const bgmSourceForm = $("#bgmSourceForm");
const bgmSourceModal = $("#bgmSourceModal");

bgmSourceGrid.addEventListener("click", async event => {
  if (bgmSourceGrid.inert) return;
  const edit = event.target.closest("[data-bgm-edit]");
  if (edit) {
    openBgmSourceEditor(bgmSources().find(source => source.id === edit.dataset.bgmEdit));
    return;
  }
  if (event.target.closest("#newBgmSourceButton")) {
    openBgmSourceEditor();
    return;
  }
  const pick = event.target.closest("[data-bgm-pick]");
  if (!pick || pick.dataset.bgmPick === currentBgmSource().id) return;
  bgmSourceGrid.inert = true;
  try {
    await saveBgmSources(bgmSources(), pick.dataset.bgmPick);
    toast("已切换 Bangumi 站点");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    bgmSourceGrid.inert = false;
    bgmSourceGrid.querySelector('[data-bgm-pick][aria-pressed="true"]')?.focus();
  }
});

async function submitBgmSourceEditor(remove = false) {
  if (bgmSourceForm.inert) return;
  const id = bgmSourceForm.dataset.sourceId;
  const sources = bgmSources();
  const activeId = currentBgmSource().id;
  const errorBox = $("#bgmSourceError");
  if (remove) {
    const source = sources.find(item => item.id === id);
    if (!source || sources.length <= 1 || !confirm(`删除站点「${source.name}」？`)) return;
  }
  bgmSourceForm.inert = true;
  errorBox.hidden = true;
  try {
    if (remove) {
      const remaining = sources.filter(item => item.id !== id);
      await saveBgmSources(remaining, activeId === id ? remaining[0].id : activeId);
    } else {
      const source = readBgmSourceForm(id || `source_${Date.now()}`);
      const next = id ? sources.map(item => item.id === id ? source : item) : [...sources, source];
      await saveBgmSources(next, activeId);
    }
    bgmSourceModal.close();
    bgmSourceGrid.querySelector('[data-bgm-pick][aria-pressed="true"]')?.focus();
    toast(remove ? "站点已删除" : "站点已保存");
  } catch (error) {
    errorBox.textContent = error.message || "站点保存失败";
    errorBox.hidden = false;
  } finally {
    bgmSourceForm.inert = false;
  }
}

bgmSourceForm.addEventListener("submit", event => {
  event.preventDefault();
  submitBgmSourceEditor();
});
$("#deleteBgmSourceButton").addEventListener("click", () => submitBgmSourceEditor(true));
$("#closeBgmSourceButton").addEventListener("click", () => bgmSourceModal.close());
$("#cancelBgmSourceButton").addEventListener("click", () => bgmSourceModal.close());
bgmSourceModal.addEventListener("cancel", event => {
  if (bgmSourceForm.inert) event.preventDefault();
});

// 主题卡片：点卡片切换；编辑/删除是卡片内的独立按钮，不会顺带切换。
$("#themeProfileGrid").addEventListener("click", (event) => {
  const pick = event.target.closest("[data-theme-pick]");
  if (pick) {
    activateThemeProfile(pick.dataset.themePick).then(() => ThemeSettingsSession.inspect()).catch((error) => toast(error.message, "error"));
    return;
  }
  const edit = event.target.closest("[data-theme-edit]");
  if (edit) {
    openThemeEditor(edit.dataset.themeEdit);
    return;
  }
  const remove = event.target.closest("[data-theme-delete]");
  if (remove && !remove.disabled) {
    deleteThemeProfile(remove.dataset.themeDelete).catch((error) => toast(error.message, "error"));
    return;
  }
  if (event.target.closest("#newThemeCard")) openThemeEditor();
});

function selectTheme(theme) {
  if (!themeEditorState.open || !themeEditorState.draft) return;
  themeEditorState.draft.theme_color = theme;
  applyThemeDraft();
  renderThemeEditorFields();
}

$$(".theme-option").forEach((button) => {
  button.addEventListener("click", () => selectTheme(button.dataset.themeValue));
});

$("#themeEditorClose").addEventListener("click", () => closeThemeEditor(true));
$("#themeEditorCancel").addEventListener("click", () => closeThemeEditor(true));
// Esc 只取消编辑并回滚，不要顺带把下面的设置面板关掉。
$("#themeEditorModal").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeThemeEditor(true);
});
$("#themeEditorForm").addEventListener("submit", (event) => {
  event.preventDefault();
  saveThemeEditor();
});
$("#themeEditorName").addEventListener("input", (event) => {
  if (!themeEditorState.open || !themeEditorState.draft) return;
  themeEditorState.draft.name = event.target.value;
  if (themeEditorState.mode === "edit") {
    $("#themeEditorTitle").textContent = `编辑主题「${event.target.value.trim() || "未命名"}」`;
  }
});

$('#themeRandomOnOpenInput').addEventListener('change', event=>{
  state.settings.theme_random_on_open=event.target.checked;ThemeSettingsSession.update();
});

$("#themeWeeklyPlanEnabledInput").addEventListener("change", () => saveThemeWeeklyPlan(true));
$("#themeWeeklyPlan").addEventListener("change", (event) => {
  if (event.target.matches("[data-theme-plan-day]")) saveThemeWeeklyPlan(false);
});

$("#customThemeColorPreview").addEventListener("input", (event) => {
  $("#customThemeColorInput").value = event.target.value.toUpperCase();
});

function applyCustomThemeColor() {
  if (!themeEditorState.open || !themeEditorState.draft) return;
  const value = $("#customThemeColorInput").value.trim();
  if (!/^#[0-9a-f]{6}$/i.test(value)) {
    toast("请输入 6 位 HEX 色值，例如 #2E6D4E", "error");
    return;
  }
  themeEditorState.draft.custom_theme_color = value.toUpperCase();
  themeEditorState.draft.theme_color = "custom";
  applyThemeDraft();
  renderThemeEditorFields();
}
$("#useCustomThemeButton").addEventListener("click", applyCustomThemeColor);
$("#customThemeColorInput").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  applyCustomThemeColor();
});

// 选图只做本地预览，外层保存设置时才上传。
$("#customBackgroundInput").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file || !themeEditorState.open || !themeEditorState.draft) return;
  if (file.size > 8 * 1024 * 1024) { toast("背景图片不能超过 8 MB", "error"); return; }
  const draft=themeEditorState.draft;
  const token=Symbol();themeEditorState.fileToken=token;
  themeEditorState.reading=true;$("#themeEditorSave").disabled=true;
  try {
    const dataUrl = await themeFileToDataUrl(file);
    if(!themeEditorState.open||themeEditorState.draft!==draft||themeEditorState.fileToken!==token)return;
    themeEditorState.pendingFile = file;
    themeEditorState.localBackgroundUrl = dataUrl;
    themeEditorState.draft.custom_background_enabled = true;
    applyThemeDraft();
    renderThemeEditorFields();
  } catch (error) { toast(error.message, "error"); }
  finally { event.target.value = "";if(themeEditorState.fileToken===token){themeEditorState.reading=false;$("#themeEditorSave").disabled=false;} }
});

$("#clearCustomBackgroundButton").addEventListener("click", () => {
  if (!themeEditorState.open || !themeEditorState.draft) return;
  themeEditorState.fileToken=null;themeEditorState.reading=false;$("#themeEditorSave").disabled=false;
  themeEditorState.pendingFile = null;
  themeEditorState.localBackgroundUrl = null;
  themeEditorState.draft.custom_background_enabled = false;
  applyThemeDraft();
  renderThemeEditorFields();
});

$("#customBackgroundOpacityInput").addEventListener("input", (event) => {
  if (!themeEditorState.open || !themeEditorState.draft) return;
  themeEditorState.draft.custom_background_overlay_opacity = Number(event.target.value);
  $("#customBackgroundOpacityValue").textContent = `${event.target.value}%`;
  applyThemeDraft();
});

$("#rankingHoverDelayInput").addEventListener("input", (event) => {
  state.settings.ranking_hover_delay_seconds = Number(event.target.value);
  $("#rankingHoverDelayValue").textContent = `${event.target.value} 秒`;
  if (state.activeView === "ranking") renderRanking();
});

$("#kazumiReadOnlyInput").addEventListener("change", applyKazumiReadOnlyControls);

$("#saveSettings").addEventListener("click", HandbookSettings.save);


// 从 Kazumi 规则仓库挑选跳转链接：只改设置草稿，保存设置时才写库。
if ($("#addDetailLinkFromRules")) {
  $("#addDetailLinkFromRules").addEventListener("click", () => openLinkRules());
  $("#linkRulesClose").addEventListener("click", () => $("#linkRulesModal").close());
  $("#linkRulesCancel").addEventListener("click", () => $("#linkRulesModal").close());
  $("#linkRulesRefresh").addEventListener("click", () => loadLinkRules(true));
  $("#linkRulesSearch").addEventListener("input", () => renderLinkRules());
  $("#linkRulesList").addEventListener("change", (event) => {
    const input = event.target.closest("input[type=checkbox]");
    if (!input) return;
    if (input.checked) linkRulesState.selected.add(input.value);
    else linkRulesState.selected.delete(input.value);
    renderLinkRules();
  });
  $("#linkRulesAdd").addEventListener("click", () => addSelectedLinkRules());
}

// 设置里的「检查规则更新」：只在你主动点击时联网，平时全部用本地缓存。
if ($("#refreshRuleCatalog")) {
  $("#refreshRuleCatalog").addEventListener("click", () => refreshLinkCatalog());
}
