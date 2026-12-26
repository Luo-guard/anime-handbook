// 本地播放器的弹幕层：浮在 <video> 上的一张 canvas，pointer-events:none。
// 视频仍是原生 video + mp4 Range 流——弹幕不进视频帧，抓帧超分扩展照常接管。
// 时间轴直接用 video.currentTime 当唯一时钟，所以暂停、拖动、倍速、跳集都天然同步。
const DANMAKU_SETTINGS_KEY = "handbook.danmaku.settings";
const DANMAKU_MAPPING_KEY = "handbook.danmaku.mapping";
const DANMAKU_DEFAULTS = {
  enabled: true,
  fontSize: 24,
  duration: 8,
  opacity: 0.92,
  area: 0.5,
  density: 0,
  bold: true,
  topBottom: true,
  shield: "",
  onlineBase: "https://api.dandanplay.net",
  appId: "",
  appSecret: "",
  sourceMode: "public",
  matchMode: "smart",
  rememberSeries: true,
  withRelated: true,
  publicBase: "",
};

// 社区公共弹幕源（免凭证，聚合 B 站等多站弹幕）。由志愿者提供，随起落失效；
// 前端逐个试、通了的记住，下次优先用。全部失效时提示换官方源。
const DANMAKU_PUBLIC_BASES = [
  "https://api.danmu.icu",
  "https://fc.lyz05.cn",
  "https://dmku.hls.one",
  "https://se.678.ooo",
  "https://danmu.56uxi.com",
  "https://dm.lxlad.com",
  "https://danmuapi.vercel.app",
];

const danmakuView = {
  settings: { ...DANMAKU_DEFAULTS },
  mapping: {},
  items: [],
  canvas: null,
  ctx: null,
  video: null,
  container: null,
  W: 0,
  H: 0,
  dpr: 1,
  raf: 0,
  fileId: 0,
  animeId: 0,
  animeName: "",
  episode: 0,
  source: "",
  sourceNote: "还没有加载弹幕",
};

function dmLoadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(DANMAKU_SETTINGS_KEY) || "{}");
    if (raw && typeof raw === "object") {
      Object.keys(DANMAKU_DEFAULTS).forEach((key) => {
        if (raw[key] !== undefined && raw[key] !== null) danmakuView.settings[key] = raw[key];
      });
    }
  } catch (error) { /* 坏掉的本地设置不值得打断播放 */ }
  try {
    const raw = JSON.parse(localStorage.getItem(DANMAKU_MAPPING_KEY) || "{}");
    if (raw && typeof raw === "object") danmakuView.mapping = raw;
  } catch (error) { /* 同上 */ }
}

function dmSavePrefs() {
  try { localStorage.setItem(DANMAKU_SETTINGS_KEY, JSON.stringify(danmakuView.settings)); } catch (error) { /* 无痕模式 */ }
}

function dmSaveMapping() {
  try { localStorage.setItem(DANMAKU_MAPPING_KEY, JSON.stringify(danmakuView.mapping)); } catch (error) { /* 无痕模式 */ }
}

function dmParseText(text) {
  const stripped = String(text || "").replace(/^\uFEFF/, "").trim();
  if (stripped.startsWith("<")) {
    const items = [];
    const pattern = /<d\s+p=["']([^"']*)["'][^>]*>([\s\S]*?)<\/d>/gi;
    let match;
    while ((match = pattern.exec(stripped)) !== null) {
      const fields = match[1].split(",");
      const time = Number(fields[0]);
      if (!Number.isFinite(time)) continue;
      const content = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (!content) continue;
      let mode = Number(fields[1]) || 1;
      if (![1, 4, 5, 6, 7, 8].includes(mode)) mode = 1;
      let color = "#ffffff";
      const numeric = Number(fields[3]);
      if (Number.isFinite(numeric)) color = `#${(numeric & 0xffffff).toString(16).padStart(6, "0")}`;
      const size = Math.max(12, Math.min(48, Number(fields[2]) || 25));
      items.push({ time, mode, color, size, text: content.slice(0, 200) });
    }
    return items;
  }
  let payload;
  try { payload = JSON.parse(stripped); } catch (error) { return []; }
  const list = Array.isArray(payload)
    ? payload
    : (payload?.comments || payload?.danmaku || payload?.items || []);
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    if (!entry || typeof entry !== "object") return null;
    let time, mode, color = "#ffffff";
    if (entry.p !== undefined) {
      const fields = String(entry.p).split(",");
      time = Number(fields[0]);
      mode = Number(fields[1]) || 1;
      const numeric = Number(fields[2]);
      if (Number.isFinite(numeric)) color = `#${(numeric & 0xffffff).toString(16).padStart(6, "0")}`;
    } else {
      const gamer = entry.position != null && entry.mode == null;
      time = Number(entry.time) / (gamer ? 10 : 1);
      mode = gamer ? ({ 1: 5, 2: 4 }[entry.position] || 1) : Number(entry.mode) || 1;
      if (/^#[0-9a-fA-F]{6}$/.test(String(entry.color || ""))) color = entry.color;
    }
    const text = String(entry.m || entry.text || "").replace(/\s+/g, " ").trim();
    if (!Number.isFinite(time) || !text) return null;
    return { time, mode: [1, 4, 5, 6, 7, 8].includes(mode) ? mode : 1, color,
      size: 25, text: text.slice(0, 200) };
  }).filter(Boolean);
}

function dmShieldWords() {
  return String(danmakuView.settings.shield || "")
    .split(/[,，\s]+/).map((word) => word.trim()).filter(Boolean);
}

function dmShielded(text, words) {
  return words.some((word) => text.toLowerCase().includes(word.toLowerCase()));
}

function dmMineItems() {
  try {
    const raw = JSON.parse(localStorage.getItem("handbook.danmaku.mine") || "{}");
    const list = raw[danmakuView.mineKey];
    return Array.isArray(list) ? list : [];
  } catch (error) {
    return [];
  }
}

function dmSetItems(items, source, note) {
  const words = dmShieldWords();
  // 自己发过的弹幕一直都在：换源、重载后也合并回来。
  const mine = dmMineItems();
  danmakuView.items = (Array.isArray(items) ? items : []).concat(mine)
    .filter((item) => item && Number.isFinite(Number(item.time)) && item.text)
    .map((item) => ({
      time: Number(item.time),
      mode: Number(item.mode) || 1,
      color: /^#[0-9a-fA-F]{6}$/.test(String(item.color || "")) ? item.color : "#ffffff",
      size: Number(item.size) || 25,
      text: String(item.text).slice(0, 200),
      lane: -1,
    }))
    .filter((item) => !dmShielded(item.text, words))
    .sort((a, b) => a.time - b.time);
  danmakuView.emptyResult = false;
  danmakuView.extraSources = new Set();
  danmakuView.source = source;
  danmakuView.sourceNote = note || (danmakuView.items.length ? `已加载 ${danmakuView.items.length} 条弹幕` : "没有弹幕");
  dmAssignLanes();
  dmRenderPanelStatus();
}

// 发送弹幕：没有弹幕服务器，只进本机画面并存进 localStorage（换集/重启都在）。
function dmSendMine(text) {
  const clean = String(text || "").trim().slice(0, 100);
  if (!clean || !danmakuView.video || !danmakuView.mineKey) return false;
  const time = Number(danmakuView.video.currentTime) || 0;
  const item = { time, mode: 1, color: "#ffffff", size: 25, text: clean, lane: -1 };
  danmakuView.items = [...danmakuView.items, item].sort((a, b) => a.time - b.time);
  dmAssignLanes();
  dmRenderPanelStatus();
  try {
    const raw = JSON.parse(localStorage.getItem("handbook.danmaku.mine") || "{}");
    const key = danmakuView.mineKey;
    const list = Array.isArray(raw[key]) ? raw[key] : [];
    list.push({ time, mode: 1, color: "#ffffff", size: 25, text: clean });
    raw[key] = list.slice(-500);
    localStorage.setItem("handbook.danmaku.mine", JSON.stringify(raw));
  } catch (error) { /* 存不上就只在本局显示 */ }
  return true;
}

function dmFontFor(item) {
  const s = danmakuView.settings;
  const size = Math.max(13, Math.min(52, Math.round(s.fontSize * (item.size || 25) / 25)));
  return { size, css: `${s.bold ? "700" : "500"} ${size}px "Microsoft YaHei", "PingFang SC", sans-serif` };
}

function dmTextWidth(item, ctx) {
  ctx.font = dmFontFor(item).css;
  return ctx.measureText(item.text).width;
}

// 轨道预分配：同一条轨道上，上一条弹幕的尾部完全进入画面之后才允许放下一条。
// 位置由 currentTime 现算，所以拖动进度条也不需要重建状态。
function dmAssignLanes() {
  const s = danmakuView.settings;
  const W = danmakuView.W || 960;
  const H = danmakuView.H || 540;
  const ctx = danmakuView.ctx;
  if (!ctx) return;
  const laneHeight = s.fontSize * 1.4;
  const laneCount = Math.max(2, Math.floor((H * s.area) / laneHeight));
  const speed = (W + 260) / Math.max(2, s.duration);
  // 最上面一条轨道留给顶部固定弹幕，最下面留给底部固定弹幕，
  // 滚动弹幕从第二条开始——否则两种弹幕会抢 lane 0，文字叠成一团。
  const rolling = new Array(Math.max(1, laneCount - 1)).fill(-Infinity);
  const topLanes = new Array(1).fill(-Infinity);
  const bottomLanes = new Array(1).fill(-Infinity);
  danmakuView.items.forEach((item) => {
    item.lane = -1;
    if (item.mode !== 1 && !s.topBottom) return;
    const lanes = item.mode === 1 ? rolling : (item.mode === 5 ? topLanes : bottomLanes);
    const width = dmTextWidth(item, ctx);
    const gap = item.mode === 1 ? width / Math.max(speed, 1) + 0.2 : 4.2;
    for (let i = 0; i < lanes.length; i += 1) {
      if (item.time >= lanes[i]) {
        item.lane = i;
        lanes[i] = item.time + gap;
        break;
      }
    }
  });
  danmakuView.laneHeight = laneHeight;
}

function dmResize(force) {
  const video = danmakuView.video;
  const canvas = danmakuView.canvas;
  if (!video || !canvas) return;
  const width = Math.max(1, Math.round(video.clientWidth));
  const height = Math.max(1, Math.round(video.clientHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (!force && width === danmakuView.W && height === danmakuView.H && dpr === danmakuView.dpr) return;
  danmakuView.W = width;
  danmakuView.H = height;
  danmakuView.dpr = dpr;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  danmakuView.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  dmAssignLanes();
}

function dmLowerBound(time) {
  const items = danmakuView.items;
  let left = 0;
  let right = items.length;
  while (left < right) {
    const middle = (left + right) >> 1;
    if (items[middle].time < time) left = middle + 1;
    else right = middle;
  }
  return left;
}

function dmDraw(ctx, item, x, y) {
  ctx.font = dmFontFor(item).css;
  ctx.textBaseline = "top";
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = "rgba(0,0,0,.82)";
  ctx.strokeText(item.text, x, y);
  ctx.fillStyle = item.color;
  ctx.fillText(item.text, x, y);
}

function dmFrame() {
  danmakuView.raf = window.requestAnimationFrame(dmFrame);
  const video = danmakuView.video;
  const ctx = danmakuView.ctx;
  if (!video || !ctx) return;
  dmResize(false);
  const W = danmakuView.W;
  const H = danmakuView.H;
  ctx.clearRect(0, 0, W, H);
  const s = danmakuView.settings;
  if (!s.enabled || !danmakuView.items.length || !Number.isFinite(video.currentTime)) return;
  const now = video.currentTime;
  const fixedDuration = 4;
  const windowStart = now - Math.max(s.duration, fixedDuration) - 0.2;
  const start = dmLowerBound(windowStart);
  const end = dmLowerBound(now + 0.02);
  const laneHeight = danmakuView.laneHeight || s.fontSize * 1.4;
  ctx.globalAlpha = Number(s.opacity) || 1;
  let drawn = 0;
  for (let i = start; i < end; i += 1) {
    const item = danmakuView.items[i];
    if (item.lane < 0) continue;
    const age = now - item.time;
    let x = 0;
    let y = 0;
    if (item.mode === 1) {
      if (age < 0 || age > s.duration) continue;
      const width = dmTextWidth(item, ctx);
      x = W - (age / s.duration) * (W + width);
      y = (item.lane + 1) * laneHeight + 4;
    } else {
      if (age < 0 || age > fixedDuration) continue;
      const width = dmTextWidth(item, ctx);
      x = (W - width) / 2;
      y = item.mode === 5 ? 4 : H - laneHeight - 8;
    }
    if (s.density > 0 && drawn >= s.density) break;
    dmDraw(ctx, item, x, y);
    drawn += 1;
  }
  ctx.globalAlpha = 1;
}

function dmStart() {
  if (!danmakuView.raf) danmakuView.raf = window.requestAnimationFrame(dmFrame);
  dmResize(true);
}

function dmStop() {
  if (danmakuView.raf) window.cancelAnimationFrame(danmakuView.raf);
  danmakuView.raf = 0;
  if (danmakuView.ctx) danmakuView.ctx.clearRect(0, 0, danmakuView.W, danmakuView.H);
}

function dmBaseCandidates() {
  const s = danmakuView.settings;
  if (s.sourceMode === "dandanplay") return [s.onlineBase || "https://api.dandanplay.net"];
  if (s.sourceMode === "custom") return [s.onlineBase].filter(Boolean);
  const remembered = s.publicBase && DANMAKU_PUBLIC_BASES.includes(s.publicBase) ? [s.publicBase] : [];
  return [...remembered, ...DANMAKU_PUBLIC_BASES.filter((base) => base !== s.publicBase)];
}

async function dmProxy(apiPath, validateText, signal) {
  const s = danmakuView.settings;
  const { sourceMode, appId, appSecret } = s;
  if (sourceMode === "dandanplay" && (!appId?.trim() || !appSecret?.trim())) {
    throw new Error("请先在「配置弹幕源」填写 AppId 和 AppSecret，再保存设置。");
  }
  const bases = dmBaseCandidates();
  if (!bases.length) throw new Error("还没填弹幕服务地址");
  let lastError = null;
  for (const base of bases) {
    try {
      const request = {
        base,
        path: apiPath,
        app_id: sourceMode === "dandanplay" ? appId : "",
        app_secret: sourceMode === "dandanplay" ? appSecret : "",
      };
      const response = await (window.handbookDanmakuRequest || fetch)("/api/danmaku/proxy", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) throw new Error(payload.error || payload.message || "弹幕服务没有响应");
      const text = payload.text || "";
      // 公共源可能是「活着但内容不对」（维护页/空结果），换下一个前先验货。
      if (validateText && !validateText(text)) throw new Error("这个源没返回有效数据");
      if (sourceMode === "public" && base !== s.publicBase) {
        s.publicBase = base;
        dmSavePrefs();
      }
      return text;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
    }
  }
  if (sourceMode !== "public" && lastError) throw lastError;
  throw new Error(`${lastError ? lastError.message : "连不上"}（已试过 ${bases.length} 个公共源）`);
}

function dmMappingKey() {
  const { animeId, episode, episodeKey, mineKey } = danmakuView;
  if (!animeId) return mineKey;
  return /^0:[1-9]\d*$/.test(episodeKey) ? `${animeId}:${episode}` : `${animeId}:episode:${episodeKey || mineKey}`;
}

let dmLoadVersion = 0;
let dmEpisodeLoad;

async function dmLoadOnline(episodeId, version, signal) {
  const mode = danmakuView.settings.sourceMode;
  const related = mode === "dandanplay" ? "&withRelated=" + Boolean(danmakuView.settings.withRelated) : "";
  const text = await dmProxy(`/api/v2/comment/${encodeURIComponent(episodeId)}?format=json${related}`,
    mode === "public" ? text => dmParseText(text).length > 0 : undefined, signal);
  const items = dmParseText(text);
  if (!items.length) {
    const payload = JSON.parse(text);
    const rows = Array.isArray(payload) ? payload : payload?.comments ?? payload?.items ?? payload?.danmaku;
    if (payload?.success === false || !Array.isArray(rows) || rows.length)
      throw new Error(payload?.errorMessage || "弹幕源返回的数据无效");
    throw Object.assign(new Error("已匹配这一集，暂时没有弹幕。"), { empty: true });
  }
  if (version !== dmLoadVersion) return false;
  dmSetItems(items, "online", "在线弹幕已加载");
  return items.length;
}

function dmLabelNumber(ep) {
  const label = String(ep.episodeNumber || ep.episodeTitle || ep.title || "").normalize("NFKC").trim();
  return Number(label.match(/^(?:第\s*|EP\.?\s*)?(\d+)(?!\d|[.,]\d)(?:\s*[集话話]|\s|[.:、]|$)/i)?.[1]) || 0;
}

function dmNumberedId(series, n) {
  return /^[1-9]\d*$/.test(String(series)) && Number.isInteger(n) && n > 0 && n < 10000
    ? String(series) + String(n).padStart(4, "0") : "";
}

// 仅在官方番剧编号已确认时使用四位集号。分集表存在时核对编号，避免把特别篇当作正片。
function dmRegularRow(ep) {
  return !/^(?:SP|OVA|特別|特别|OP|ED)/i.test(String(ep.episodeTitle || ep.title || "").trim());
}

function dmFindEpisode(show, number, local, allowMissing = false) {
  const rows = show.episodes || [];
  const id = ep => String(ep.episodeId || ep.id || "");
  const expected = dmNumberedId(show.animeId, local);
  if (expected && allowMissing && !rows.length) return { id: expected };
  const regular = rows.filter(dmRegularRow);
  const numbered = expected && regular.find(ep => id(ep) === expected);
  if (numbered && !dmLabelNumber(numbered)) return { id: expected };
  for (const n of new Set([local, number])) {
    const ids = new Set(regular.filter(ep => dmLabelNumber(ep) === n).map(id).filter(Boolean));
    if (ids.size > 1) return { ambiguous: true };
    if (ids.size) return { id: [...ids][0] };
  }
  return {};
}

async function dmAutoMatch(animeId, titles, number, local, signal) {
  if (animeId > 0) {
    try {
      const text = await dmProxy('/api/v2/bangumi/bgmtv/' + animeId, undefined, signal);
      const { bangumi, success, errorMessage } = JSON.parse(text);
      if (success === false && errorMessage) throw new Error(errorMessage);
      if (bangumi) {
        const match = dmFindEpisode(bangumi, number, local, true);
        if (match.ambiguous || match.id) return match.id;
      }
    } catch (error) {
      if (!/HTTP Error 404\b/.test(error.message)) throw error;
    }
  }
  const normalize = title => String(title || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
  const names = new Set(titles.map(normalize).filter(Boolean));
  for (const title of titles) {
    if (signal.aborted) return;
    const text = await dmProxy('/api/v2/search/episodes?anime=' + encodeURIComponent(title), undefined, signal);
    const payload = JSON.parse(text);
    if (payload.success === false) throw new Error(payload.errorMessage || "番名搜索失败");
    const matches = payload.animes?.filter(anime => names.has(normalize(anime.animeTitle))) || [];
    if (matches.length > 1) return;
    if (matches.length === 1) {
      const match = dmFindEpisode(matches[0], number, local);
      if (match.id || match.ambiguous) return match.id;
    }
  }
}

function dmSeasonNumber(anime, number) {
  if (!number) return 0;
  if (!Array.isArray(anime?.episodes)) return number;
  const numbers = anime.episodes.filter(ep => !Number(ep.type))
    .map(ep => Number(/^0:(\d+)$/.exec(episodeStorageKey(ep.key, anime))?.[1])).filter(Boolean);
  return numbers.includes(number) ? number - Math.min(...numbers) + 1 : number;
}

async function dmLoadFor(file, animeName, animeId, onlineKey = "") {
  dmEpisodeLoad?.abort();
  dmEpisodeLoad = new AbortController();
  const { signal } = dmEpisodeLoad;
  const version = ++dmLoadVersion;
  danmakuView.episodeContext = { file, animeName, animeId, onlineKey };
  danmakuView.fileId = Number(file?.id) || 0;
  danmakuView.mineKey = onlineKey || String(danmakuView.fileId);
  danmakuView.animeName = String(animeName || "");
  danmakuView.animeId = Number(animeId) || 0;
  const anime = window.handbookDanmakuAnime
    ? window.handbookDanmakuAnime(danmakuView.animeId)
    : state.animes.find(item => Number(item.id) === danmakuView.animeId);
  const episodeKey = episodeStorageKey(file?.episode_key, anime);
  danmakuView.episodeKey = episodeKey;
  danmakuView.episode = Number(/^0:([1-9]\d*)$/.exec(episodeKey)?.[1]) || 0;
  danmakuView.localNumber = dmSeasonNumber(anime, danmakuView.episode);
  const titles = [...new Set((anime ? [anime.name_cn, anime.name, anime.display_name] : [animeName]).filter(Boolean))];
  document.getElementById("dmLinkForm")?.reset();
  const supplement = document.getElementById("dmSupplement");
  if (supplement) supplement.open = false;
  const linkStatus = document.getElementById("dmLinkStatus");
  if (linkStatus) linkStatus.textContent = "";
  document.getElementById("dmQuery").value = danmakuView.animeName;
  document.getElementById("dmMatchRow").classList.add("hidden");
  document.getElementById("dmMatch").replaceChildren();
  dmSetItems([], "", "正在找这一集的弹幕…");
  dmStart();
  dmSetOnlineBusy(true);
  try {
    await dmLoadAvailable(version, titles, signal);
  } finally {
    if (version === dmLoadVersion) dmSetOnlineBusy(false);
  }
}

async function dmLoadAvailable(version, titles, signal) {
  if (danmakuView.fileId) {
    try {
      const response = await fetch(`/api/danmaku/local?file_id=${danmakuView.fileId}`, { signal });
      const payload = await response.json().catch(() => ({}));
      if (version !== dmLoadVersion) return;
      const local = payload.items || [];
      if (local.length) {
        dmSetItems(local, "local", "已加载同目录弹幕");
        return;
      }
    } catch (error) {
      if (signal.aborted) return;
      console.warn("本地弹幕读取失败：", error);
    }
  }
  if (version !== dmLoadVersion) return;
  const { settings, animeId, episode, localNumber, mapping } = danmakuView;
  if (!settings.enabled) return dmSetNote("弹幕已关闭，开启后将加载本集弹幕。");
  const official = settings.sourceMode === "dandanplay";
  const smart = official && settings.matchMode === "smart";
  const key = dmMappingKey();
  // 不跨服务复用新记录。旧版没有来源标记，仍允许按原键读取。
  const scope = settings.sourceMode;
  const saved = mapping[scope + ":" + key] || mapping[key];
  const series = smart && settings.rememberSeries && animeId > 0 ? mapping["series:" + animeId] : "";
  const preferred = series && dmNumberedId(series, localNumber);
  try {
    const automatic = official && mapping["auto:" + key];
    const candidate = saved && !automatic ? saved : preferred || (smart && saved);
    let previousError;
    if (candidate) {
      try {
        await dmLoadOnline(candidate, version, signal);
        return;
      } catch (error) {
        if (!smart || (saved && !automatic) || (!error.empty && !/\b404\b/.test(error.message))) throw error;
        if (version !== dmLoadVersion) return;
        previousError = error;
      }
    }
    if (smart && episode && (animeId || titles.length)) {
      dmSetNote("正在自动匹配弹幕…");
      const match = await dmAutoMatch(animeId, titles, episode, localNumber, signal);
      if (version !== dmLoadVersion) return;
      if (match && match !== candidate) {
        await dmLoadOnline(match, version, signal);
        if (version !== dmLoadVersion) return;
        mapping[scope + ":" + key] = match;
        mapping["auto:" + key] = true;
        dmSaveMapping();
        return;
      }
      if (previousError) throw previousError;
    }
    dmSetNote("这集尚未匹配在线弹幕。请搜索番名，再选择分集加载。");
  } catch (error) {
    if (version === dmLoadVersion) dmShowError(error);
  }
}

function dmShowEmpty() {
  dmSetNote("已匹配这一集，暂时没有弹幕。", true);
}

function dmShowError(error) {
  if (error.empty) return dmShowEmpty();
  dmSetNote("弹幕加载失败，请重试或检查弹幕源。" + error.message);
}

function dmClear() {
  dmLoadVersion++;
  dmEpisodeLoad?.abort();
  danmakuView.mineKey = "";
  danmakuView.episodeContext = null;
  document.getElementById("dmMatchRow").classList.add("hidden");
  dmStop();
  dmSetItems([], "", "还没有加载弹幕");
  danmakuView.fileId = 0;
}

function dmRenderPanelStatus() {
  const { sourceMode, appId, appSecret } = danmakuView.settings;
  const provider = document.getElementById("dmProvider");
  if (provider) provider.textContent = sourceMode === "dandanplay"
    ? (appId && appSecret ? "弹弹play 官方" : "弹弹play 官方 · 待配置")
    : sourceMode === "custom" ? "自建弹幕源" : "公共弹幕源";
  if (provider && danmakuView.extraSources?.size) {
    const original = { local: "本地文件", import: "导入文件", online: provider.textContent }[danmakuView.source];
    provider.textContent = [original, ...danmakuView.extraSources].filter(Boolean).join(" · ");
  }
  const enabled = document.getElementById("dmEnabled");
  if (enabled) enabled.checked = Boolean(danmakuView.settings.enabled);
  const node = document.getElementById("dmSource");
  if (node) node.textContent = danmakuView.sourceNote;
  const count = document.getElementById("dmCount");
  if (count) count.textContent = danmakuView.items.length ? `${danmakuView.items.length} 条` : danmakuView.emptyResult ? "0 条" : "—";
  const toggle = document.getElementById("offlineDanmakuToggle");
  if (toggle) {
    const on = Boolean(danmakuView.settings.enabled);
    // Kazumi 式：纯图标按钮，角标（对勾）随开关显隐，不写文字节点。
    toggle.setAttribute("aria-pressed", String(on));
    toggle.classList.toggle("is-off", !on);
    const input = document.getElementById("dmSendInput");
    if (input) {
      input.placeholder = on ? "发个友善的弹幕见证当下" : "已关闭弹幕";
      input.disabled = !on;
    }
    const send = document.getElementById("dmSendButton");
    if (send) send.disabled = !on;
  }
}

function dmResumeMissing() {
  const { episodeContext: ctx, source } = danmakuView;
  if (ctx && !source && !document.getElementById("dmReload").disabled)
    return dmLoadFor(ctx.file, ctx.animeName, ctx.animeId, ctx.onlineKey);
}

function dmToggle() {
  danmakuView.settings.enabled = !danmakuView.settings.enabled;
  dmSavePrefs();
  dmRenderPanelStatus();
  if (danmakuView.settings.enabled) dmResumeMissing();
}

function dmSyncControls() {
  const s = danmakuView.settings;
  const values = {
    dmEnabled: s.enabled, dmFontSize: s.fontSize, dmDuration: s.duration,
    dmOpacity: s.opacity, dmArea: s.area, dmDensity: s.density,
    dmBold: s.bold, dmTopBottom: s.topBottom, dmShield: s.shield,
  };
  Object.entries(values).forEach(([id, value]) => {
    const node = document.getElementById(id);
    if (!node) return;
    if (node.type === "checkbox") node.checked = Boolean(value);
    else node.value = value;
  });
  ["dmFontSize", "dmDuration", "dmOpacity", "dmArea", "dmDensity"].forEach((id) => {
    const label = document.getElementById(`${id}Value`);
    if (label) label.textContent = dmFormatControl(id, valueFor(id));
  });
  dmRenderPanelStatus();
}

function valueFor(id) {
  const s = danmakuView.settings;
  return ({ dmFontSize: s.fontSize, dmDuration: s.duration, dmOpacity: s.opacity,
    dmArea: s.area, dmDensity: s.density })[id];
}

function dmFormatControl(id, value) {
  if (id === "dmArea" || id === "dmOpacity") return `${Math.round(value * 100)}%`;
  if (id === "dmDensity" && value === 0) return "不限";
  return String(value);
}

function dmBindSetting(id, key, transform) {
  const node = document.getElementById(id);
  if (!node) return;
  const handler = () => {
    const raw = node.type === "checkbox" ? node.checked : node.value;
    danmakuView.settings[key] = transform ? transform(raw) : raw;
    dmSavePrefs();
    const label = document.getElementById(`${id}Value`);
    if (label) label.textContent = dmFormatControl(id, danmakuView.settings[key]);
    if (["dmFontSize", "dmDuration", "dmArea", "dmShield", "dmEnabled"].includes(id)) dmAssignLanes();
    dmRenderPanelStatus();
    if (key === "enabled" && raw) dmResumeMissing();
  };
  node.addEventListener("change", handler);
  if (node.type === "range") node.addEventListener("input", handler);
}

function dmSetOnlineBusy(busy) {
  document.getElementById("dmOnlineSearch").disabled = busy;
  document.getElementById("dmUseMatch").disabled = busy || !document.getElementById("dmMatch").value;
  document.getElementById("dmImport").disabled = busy;
  const supplement = document.getElementById("dmAddLink");
  if (supplement) supplement.disabled = busy;
  document.getElementById("dmReload").disabled = busy;
}

async function dmSearchOnline() {
  const version = dmLoadVersion;
  const signal = dmEpisodeLoad?.signal;
  const button = document.getElementById("dmOnlineSearch");
  const select = document.getElementById("dmMatch");
  const keyword = document.getElementById("dmQuery").value.trim();
  if (button.disabled || !keyword) return;
  document.getElementById("dmMatchRow").classList.add("hidden");
  select.replaceChildren();
  dmSetOnlineBusy(true);
  dmSetNote("正在搜索在线弹幕…");
  try {
    const text = await dmProxy(`/api/v2/search/episodes?anime=${encodeURIComponent(keyword)}`,
      danmakuView.settings.sourceMode === "public"
        ? (text) => { try { return ((JSON.parse(text).animes) || []).length > 0; } catch (error) { return false; } }
        : undefined, signal);
    if (version !== dmLoadVersion) return;
    let payload;
    try { payload = JSON.parse(text); } catch (error) { throw new Error("弹幕服务返回的不是 JSON"); }
    const animes = Array.isArray(payload) ? payload : (payload.animes || payload.results || []);
    const flat = [];
    animes.forEach((anime) => {
      const title = anime.animeTitle || anime.title || anime.name || "";
      (anime.episodes || []).forEach((episode) => {
        const id = episode.episodeId || episode.id;
        const episodeTitle = episode.episodeTitle || episode.title || "";
        if (id) flat.push({ id, episode, series: anime.animeId, label: `${title} · ${episodeTitle || id}` });
      });
    });
    if (!flat.length) throw new Error("没搜到这部番的分集，换个关键词或检查服务配置");
    const number = danmakuView.episode;
    const official = danmakuView.settings.sourceMode === "dandanplay";
    const local = danmakuView.localNumber;
    const options = flat.map(({ id, label, episode, series }) => {
      const option = new Option(label, String(id));
      if (official && number && dmRegularRow(episode) && String(id) === dmNumberedId(series, local))
        option.dataset.series = series;
      const n = dmLabelNumber(episode);
      option.selected = Boolean(number && dmRegularRow(episode) && (n === number || n === local || (!n && option.dataset.series)));
      return option;
    });
    const guesses = options.filter(option => option.selected);
    select.replaceChildren(new Option("请选择分集", ""), ...options);
    select.value = guesses.length === 1 ? guesses[0].value : "";
    document.getElementById("dmMatchRow").classList.remove("hidden");
    dmSetNote(`找到 ${flat.length} 个分集，请确认要加载哪一集。`);
  } catch (error) {
    if (version === dmLoadVersion) dmSetNote(`在线搜索失败：${error.message}`);
  } finally {
    if (version === dmLoadVersion) dmSetOnlineBusy(false);
  }
}

function dmSetNote(text, empty = false) {
  danmakuView.emptyResult = empty;
  danmakuView.sourceNote = text;
  dmRenderPanelStatus();
}

async function dmUseMatch() {
  const version = dmLoadVersion;
  const select = document.getElementById("dmMatch");
  const id = select && select.value;
  if (!id || document.getElementById("dmUseMatch").disabled) return;
  dmSetOnlineBusy(true);
  dmSetNote("正在拉取弹幕…");
  try {
    if (!await dmLoadOnline(id, version, dmEpisodeLoad?.signal) || version !== dmLoadVersion) return;
    const { mapping, settings, animeId, episode } = danmakuView;
    const key = dmMappingKey();
    mapping[settings.sourceMode + ":" + key] = id;
    if (settings.sourceMode === "dandanplay") delete mapping["auto:" + key];
    if (settings.sourceMode === "dandanplay" && settings.rememberSeries &&
        settings.matchMode === "smart" && animeId && episode) {
      const series = select.selectedOptions[0]?.dataset.series;
      if (series) mapping["series:" + animeId] = series;
      else delete mapping["series:" + animeId];
    }
    dmSaveMapping();
  } catch (error) {
    if (version === dmLoadVersion) dmShowError(error);
  } finally {
    if (version === dmLoadVersion) dmSetOnlineBusy(false);
  }
}

async function dmAddVideoSource() {
  const input = document.getElementById("dmLink");
  const video_url = input.value.trim();
  if (!video_url || document.getElementById("dmAddLink").disabled) return;
  const status = document.getElementById("dmLinkStatus");
  const report = message => {
    if (status) status.textContent = message;
    dmSetNote(message);
  };
  const version = dmLoadVersion;
  dmSetOnlineBusy(true);
  report("正在读取单集弹幕…");
  try {
    const response = await (window.handbookDanmakuRequest || fetch)("/api/danmaku/proxy", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video_url }), signal: dmEpisodeLoad?.signal,
    });
    const result = await response.json();
    if (version !== dmLoadVersion) return;
    if (!response.ok || !result.ok || !Array.isArray(result.items))
      throw new Error(result.error || result.message || "请重启手账服务后再试");
    const fingerprint = item => JSON.stringify([Math.round(item.time * 10), item.text]);
    const seen = new Set(danmakuView.items.map(fingerprint));
    const words = dmShieldWords();
    const additions = result.items.filter(item => {
      const key = fingerprint(item);
      if (seen.has(key) || dmShielded(item.text, words)) return false;
      seen.add(key);
      return true;
    });
    if (!additions.length) return report(result.provider + " 没有可新增的弹幕，已保留原有内容。");
    danmakuView.items = danmakuView.items.concat(additions).sort((a, b) => a.time - b.time);
    danmakuView.extraSources.add(result.provider);
    if (!danmakuView.source) danmakuView.source = "supplement";
    dmAssignLanes();
    input.value = "";
    report(result.provider + " 已补充 " + additions.length + " 条弹幕。");
  } catch (error) {
    if (version === dmLoadVersion) report("补充失败，原有弹幕已保留。" + error.message);
  } finally {
    if (version === dmLoadVersion) dmSetOnlineBusy(false);
  }
}

function dmImportFile(file) {
  if (!file) return;
  const reader = new FileReader();
  const version = dmLoadVersion;
  reader.onload = () => {
    if (version !== dmLoadVersion) return;
    const items = dmParseText(String(reader.result || ""));
    if (!items.length) { dmSetNote("这个文件里没解析到弹幕（支持 B 站 XML、动画疯或弹弹play JSON）"); return; }
    dmSetItems(items, "import", `已导入 ${file.name}`);
  };
  reader.onerror = () => { if (version === dmLoadVersion) dmSetNote("弹幕文件读取失败"); };
  reader.readAsText(file, "utf-8");
}

function initDanmaku() {
  dmLoadPrefs();
  danmakuView.video = document.getElementById("offlineVideo");
  danmakuView.canvas = document.getElementById("danmakuCanvas");
  danmakuView.container = document.getElementById("offlinePlayerVideoWrap");
  if (!danmakuView.video || !danmakuView.canvas) return;
  danmakuView.ctx = danmakuView.canvas.getContext("2d");
  const panel = document.getElementById("danmakuPanel");
  document.getElementById("offlineDanmakuToggle")?.addEventListener("click", dmToggle);
  document.getElementById("offlineDanmakuSettings")?.addEventListener("click", () => {
    panel?.classList.toggle("hidden");
    if (panel && !panel.classList.contains("hidden")) dmSyncControls();
  });
  document.getElementById("dmPanelClose")?.addEventListener("click", () => panel?.classList.add("hidden"));
  dmBindSetting("dmEnabled", "enabled");
  dmBindSetting("dmFontSize", "fontSize", Number);
  dmBindSetting("dmDuration", "duration", Number);
  dmBindSetting("dmOpacity", "opacity", Number);
  dmBindSetting("dmArea", "area", Number);
  dmBindSetting("dmDensity", "density", Number);
  dmBindSetting("dmBold", "bold");
  dmBindSetting("dmTopBottom", "topBottom");
  dmBindSetting("dmShield", "shield");
  document.getElementById("dmImport")?.addEventListener("click", () => document.getElementById("dmFile")?.click());
  document.getElementById("dmFile")?.addEventListener("change", (event) => {
    dmImportFile(event.target.files?.[0]);
    event.target.value = "";
  });
  document.getElementById("dmLinkForm")?.addEventListener("submit", event => {
    event.preventDefault();
    dmAddVideoSource();
  });
  document.getElementById("dmSearchForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    dmSearchOnline();
  });
  document.getElementById("dmMatch")?.addEventListener("change", () => {
    dmSetOnlineBusy(document.getElementById("dmOnlineSearch").disabled);
  });
  document.getElementById("dmUseMatch")?.addEventListener("click", dmUseMatch);
  document.getElementById("dmConfigure")?.addEventListener("click", async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    openHandbookSettings("playback", "#dmSourceMode");
  });
  document.getElementById("dmReload")?.addEventListener("click", () => {
    const context = danmakuView.episodeContext;
    if (context) dmLoadFor(context.file, context.animeName, context.animeId, context.onlineKey);
  });
  window.addEventListener("resize", () => { if (danmakuView.W) dmResize(true); });
  // 原生 <video> 全屏时 canvas 不会跟着进去。改成让整个容器全屏，
  // 这样字幕 canvas、弹幕 canvas 和弹幕设置面板都在同一层里。
  document.addEventListener("fullscreenchange", () => {
    // 用户点原生全屏按钮时，浏览器只会把 <video> 本身送进全屏，弹幕/字幕 canvas
    // 留在页面里看不见。规范允许对已有全屏元素直接 requestFullscreen 来「替换」
    // 全屏元素，所以这里把容器直接切进去。不要先 exitFullscreen 再请求——
    // 过渡期里的第二次请求会被浏览器拒绝，结果视频退了、容器又没进去，
    // 全屏按钮看起来就是「点了没反应」。
    if (document.fullscreenElement === danmakuView.video && danmakuView.container) {
      danmakuView.container.requestFullscreen().catch((error) => {
        // 个别浏览器不接受「替换全屏元素」：退避一小段避开过渡期再走两步。
        console.warn("直接切容器全屏被拒，退避重试：", error);
        document.exitFullscreen()
          .then(() => new Promise((resolve) => window.setTimeout(resolve, 120)))
          .then(() => danmakuView.container.requestFullscreen())
          .catch((retryError) => console.warn("容器全屏没切过去，保留视频自身全屏：", retryError));
      });
    }
    window.setTimeout(() => dmResize(true), 60);
  });
  dmSyncControls();
}

document.addEventListener("DOMContentLoaded", initDanmaku);
