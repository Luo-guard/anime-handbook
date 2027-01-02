// AGE 的目录用详情页 URL 作编号，播放页的后两段分别是线路和集数。
function parseOnlinePlaybackLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname;
    if (host === "www.agedm.io" || host === "agedm.io") {
      const match = /^\/(?:detail\/([1-9]\d{0,8})|play\/([1-9]\d{0,8})\/[1-9]\d{0,3}\/[1-9]\d{0,8})\/?$/.exec(url.pathname);
      if (!match) return null;
      return { host, ageId: match[1] || match[2], playPath: match[2] ? url.pathname.replace(/\/$/, "") : "" };
    }
    const match = /^\/anime\/([1-9]\d{0,8})(?:\/play\/([1-9]\d{0,8}))?\/?$/.exec(url.pathname);
    return match ? { host, id: match[1], selected: match[2] } : null;
  } catch { return null; }
}

function isOnlinePlaybackLink(value) {
  return Boolean(parseOnlinePlaybackLink(value));
}

// 站点名就是「打开原网页」入口：有这个站点的搜索页就带上番名，否则回首页。
function ruleOpenUrl(rule, titles) {
  const base = String(rule?.base || "");
  if (!/^https?:\/\//i.test(base)) return "";
  const title = String(titles?.[0] || "").trim();
  const template = String(rule?.search || "");
  if (!template || !title) return base;
  const keyword = encodeURIComponent(title);
  return template.replaceAll("{keyword}", keyword).replaceAll("@keyword", keyword);
}

// 播放代理地址里带着一次性令牌；下载要靠它复用同一份解析结果。
function playbackToken(url) {
  const match = String(url || "").match(/\/api\/playback\/stream\/([^/]+)\//);
  return match ? decodeURIComponent(match[1]) : "";
}

// 选集对话框里的一行：勾选框 + 集名 + 状态位。抽出来便于单独验证转义与勾选态。
function episodePickRow(row, index, checked) {
  // 打不开的集仍然列出来（集号不会错位），但不能勾选下载。
  const blocked = row.playable === false;
  const reason = escapeHtml(row.reason || "这一集在站点上打不开");
  return `<label class="episode-pick-row${blocked ? " is-blocked" : ""}"${blocked ? ` title="${reason}"` : ""}>
        <input type="checkbox" data-pick="${index}" ${checked && !blocked ? "checked" : ""} ${blocked || row.stored ? "disabled" : ""} />
        <span class="episode-pick-label">${escapeHtml(row.label)}</span>
        <span class="episode-pick-state" data-state="${index}" data-kind="${escapeHtml(row.kind || "")}">${blocked ? "打不开" : escapeHtml(row.status || "")}</span>
      </label>`;
}

// 片源失败分四种「能照着做」的说法。后端在错误里带 code，这里只负责翻译成动作，
// 不再拿一句「没有可用的选集」让人猜是站点坏了、规则过期，还是这条线路没这集。
const PLAYBACK_ERRORS = {
  site_unreachable: { short: "连不上", text: "站点连不上：检查网络后重试，或换一个站点。" },
  site_changed: { short: "规则需更新", text: "站点改版了，这条规则需要更新。", update: true },
  rule_stale: { short: "规则需更新", text: "这条规则缺少播放所需的配置，需要更新。", update: true },
  episode_missing: { short: "这条线路没有这集", text: "这条线路没有这一集：换一条线路试试。" },
  no_media: { short: "拿不到地址", text: "这条线路拿不到播放地址：换一条线路，或打开原网页。" },
  not_found: { short: "站点上没有", text: "站点上找不到这一部（可能已下架）：换一个站点，或检查链接。" },
  rule_missing: { short: "规则没装", text: "这条规则还没安装：先到「管理规则」里下载它。" },
  site_mismatch: { short: "站点不匹配", text: "这个链接不属于这条规则：换一条规则，或确认链接没贴错。" },
  episode_unplayable: { short: "这集打不开", text: "这一集在站点上打不开：换一条线路试试。" },
  captcha: { short: "需要人机验证", text: "请点站点名在原网页观看，或换一个站点。手账不会读取浏览器的登录和验证信息。" },
  site_limited: { short: "请求过于频繁", text: "站点暂时限制了请求。请稍后重试，或切换站点。" },
  site_retired: { short: "旧站已迁移", text: "这条规则已无法从旧站检索，请切换来源。" },
  site_certificate: { short: "证书有问题", text: "请换一个站点，或查看详情中的域名，在播放设置中管理证书例外。" },
};

function playbackErrorText(error, fallback) {
  const info = PLAYBACK_ERRORS[error?.code];
  if (info) return info.text;
  return error?.name === "TimeoutError" ? fallback : (error?.message || fallback);
}

function playbackErrorDetail(error) {
  const info = PLAYBACK_ERRORS[error?.code];
  const message = String(error?.message || "").trim();
  return info && message && message !== info.text ? message : "";
}

// 播放器浮层只有一行字：一句结论 + 括号里的具体原因。
function playbackErrorLine(error, fallback) {
  const detail = playbackErrorDetail(error);
  return detail ? `${playbackErrorText(error, fallback)}（${detail}）` : playbackErrorText(error, fallback);
}

// 下载时把「怎么再找到这一集」一并交给后端：失败后才能在原地重试，
// 不用让用户回播放器重新选集（Kazumi 的失败重试也是这个前提）。
function episodeRef(session) {
  const rule = String(session?.catalogue?.rule || "");
  const catalogue = String(session?.catalogue?.id ?? "");
  const source = String(session?.source?.id ?? "");
  const episode = String(session?.episode?.id ?? "");
  return rule && catalogue && source && episode ? { rule, catalogue, source, episode } : null;
}

function onlineEpisodeLabel(session, episode = session.episode) {
  const { animeId, context, source } = session;
  const number = onlineLocalEpisodeNumber(episode, source, context?.target.first);
  if (!number) return "播放";
  const label = `第 ${number} 集`;
  const anime = state.animes.find(item => item.id === animeId)
    || (state.progressAnime?.id === animeId ? state.progressAnime : context?.anime);
  const name = storedPlaybackEpisodeName(anime, `0:${number}`);
  return name ? `${label} · ${name}` : label;
}

function mainPlaybackEpisode(anime, key, { providerEpisode, source, download = false } = {}) {
  const episodes = (anime.episodes || []).filter(episode => Number(episode.type || 0) === 0);
  const numberOf = value => Number(/^0:(\d+)$/.exec(episodeStorageKey(value, anime))?.[1]) || 0;
  const numbers = episodes.map(episode => numberOf(episode.key)).filter(Boolean);
  const first = numbers.length ? Math.min(...numbers) : 1;
  const watched = anime.watched_episode_keys || anime.watched_episodes || [];
  const number = providerEpisode ? onlineLocalEpisodeNumber(providerEpisode, source, first)
    : key ? numberOf(key) : Math.max(first - 1, ...watched.map(numberOf)) + 1;
  if (!number) throw new Error("该播放源暂只支持正片集数。");
  const total = Number(anime.episode_count) || numbers.length;
  if (!key && !providerEpisode && total > 0 && number >= first + total) {
    if (download) return { number: null, first };
    throw new Error("已看完手账目前收录的正片，可从单集菜单重播。");
  }
  return { number, first };
}

function onlineLineStartsAtOne(source) {
  const numbers = source.episodes.map(episode => Number(episode.number)).filter(number => Number.isInteger(number) && number > 0);
  return Math.min(...numbers) === 1;
}

function onlineLocalEpisodeNumber(episode, source, first = 1) {
  const number = Number(episode?.number);
  return Number.isFinite(number) && number > 0
    ? number + (first > 1 && onlineLineStartsAtOne(source) ? first - 1 : 0)
    : 0;
}

function matchOnlineEpisode(catalogue, target) {
  let broken = null;
  for (const source of catalogue.sources) {
    const wanted = onlineLineStartsAtOne(source) ? target.number - target.first + 1 : target.number;
    const episode = source.episodes.find(item => Number(item.number) === wanted);
    if (episode && episode.playable !== false) return { source, episode };
    if (episode) broken = episode;
  }
  if (broken) {
    // 站点上有这一集，但链接用不了：别让人以为是站点没有这一集。
    const error = new Error(`第 ${target.number} 集：${broken.reason || "链接无法识别（可能是脚本跳转）"}`);
    error.code = "episode_unplayable";
    throw error;
  }
  throw new Error(`所选规则暂无第 ${target.number} 集的可用线路。`);
}

window.onlinePlayback = (() => {
  let current = null;
  let lookup = null;
  let selection = null;
  let installed = [];
  let lastRule = "";
  let defaultRule = "";
  let hlsLibrary;
  let managing = false;
  let checkingRules = false;
  // 关闭播放器后回到「播放来源」而不是掉回番剧详情：记下这一次是在哪一部/哪一集播的。
  let returnPicker = null;
  // 规则刚更新完要自动再检索一次的那条规则（在 renderInstalled 里消费）。
  let pendingRuleSearch = "";

  try { lastRule = localStorage.getItem("handbook:online-rule") || ""; }
  catch { /* Private browsing can deny storage. */ }

  function abortLookup() {
    lookup?.abort();
    lookup = null;
  }

  function resumeKey(session) {
    if (session.catalogue.appMedia) return `handbook:app-media:${session.animeId}:${session.episode.number}:${session.episode.id}`;
    return session.catalogue.rule === "xfdmnext"
      ? `handbook:xifan:progress:${session.episode.id}`
      : `handbook:online:progress:${session.catalogue.rule}:${session.catalogue.id}:${session.episode.id}`;
  }

  function readResume(session) {
    const scene = session.context?.scene;
    if (scene && scene.anime_id === Number(session.animeId) &&
        scene.episode_key === "0:" + onlineLocalEpisodeNumber(session.episode, session.source, session.context.target.first)) {
      session.context.scene = null;
      return { sceneSeconds: Math.max(0, scene.ms / 1000 - 3) };
    }
    try { return Number(localStorage.getItem(resumeKey(session))) || 0; }
    catch { return 0; }
  }

  function saveResume() {
    const video = $("#offlineVideo");
    if (!current?.ready || !Number.isFinite(video.duration) || video.currentTime < 2) return;
    try {
      localStorage.setItem(resumeKey(current), video.ended || video.duration - video.currentTime < 5 ? 0 : video.currentTime);
    } catch { /* 浏览器禁用存储时仍可播放。 */ }
  }

  function close() {
    if (!current) return false;
    saveResume();
    current.controller.abort();
    current = null;
    clearInterval(downloadTimer);
    downloadLabel("下载", false);
    $("#onlinePlayerOptions").classList.add("hidden");
    return true;
  }

  async function request(route, query, signal) {
    return api("/api/playback/" + route + "?" + new URLSearchParams(query), { signal, timeoutMs: 35000 });
  }

  function getHls() {
    if (!hlsLibrary) {
      hlsLibrary = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/vendor/hls/hls.min.js?v=1.6.15";
        script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error("HLS 播放组件未加载"));
        script.onerror = () => reject(new Error("HLS 播放组件未加载"));
        document.head.append(script);
      }).catch(error => { hlsLibrary = null; throw error; });
    }
    return hlsLibrary;
  }

  async function loadMedia(result, session, fail) {
    const video = $("#offlineVideo");
    if (result.format !== "hls") {
      await pcLoadVideo(result.url, readResume(session));
      return;
    }
    const Hls = await getHls();
    const { signal } = session.controller;
    if (signal.aborted) return;
    if (!Hls.isSupported()) {
      if (!video.canPlayType("application/vnd.apple.mpegurl")) throw new Error("当前浏览器不支持 HLS 内置播放");
      await pcLoadVideo(result.url, readResume(session));
      return;
    }
    const hls = new Hls();
    signal.addEventListener("abort", () => hls.destroy(), { once: true });
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) fail("HLS 视频读取失败，可重试或切换线路。");
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(error => {
        if (error.name !== "NotAllowedError") fail("视频未能开始播放，可重试或切换线路。");
      });
    });
    pcPrepareVideo(readResume(session));
    hls.loadSource(result.url);
    hls.attachMedia(video);
  }

  // ---- 网站资源下载：把当前线路的这一集存进媒体库 ----
  // Kazumi 的下载入口在播放器里，这里保持一致：地址只在解析后才知道，
  // 所以按钮跟着「当前正在播的这一集」走，而不是另开一个粘贴框。

  let downloadTimer = 0;

  function downloadLabel(text, disabled) {
    const button = $("#onlinePlayerDownload");
    if (!button) return;
    button.textContent = text;
    const canChoose = current?.catalogue.sources.some(line => line !== current.source || line.episodes.length > 1);
    button.disabled = Boolean(disabled && !canChoose);
    button.title = canChoose ? "选集下载，可切换线路" : text;
  }

  function downloadEpisodeName(session) {
    const title = session?.catalogue?.title || "未命名番剧";
    const episode = onlineEpisodeLabel(session);
    const line = session?.source?.name || "";
    return line ? `${title} · ${episode} · ${line}` : `${title} · ${episode}`;
  }

  function watchDownload(session, mediaId) {
    if (current !== session || !mediaId) return;
    clearInterval(downloadTimer);
    const animeId = Number(session.animeId || 0);
    // 接口偶尔比 2.5 秒慢：上一拍还没回来就别再发，否则晚到的旧结果会把
    // 「已入库」的按钮改回「下载 42%」。
    let busy = false;
    const tick = async () => {
      if (busy) return;
      if (current !== session || downloadTimer !== timer) {
        clearInterval(timer);
        return;
      }
      busy = true;
      try {
        const data = await api(`/api/offline/state?anime_id=${animeId}`);
        if (current !== session || downloadTimer !== timer) return;
        const job = (data.jobs || []).find(item => Number(item.id) === Number(mediaId));
        if (!job) {
          clearInterval(timer);
          downloadLabel("下载", false);
          return;
        }
        if (job.status === "ready") {
          clearInterval(timer);
          if (Array.isArray(data.ready_episodes) && !data.ready_episodes.includes(String(job.episode_key))) {
            downloadLabel("下载", false);
            return;
          }
          downloadLabel("已入库", true);
          if (typeof syncEpisodeDownloadMarks === "function") syncEpisodeDownloadMarks(animeId, data);
          toast("这一集已经存进媒体库");
          return;
        }
        if (job.status === "failed") {
          clearInterval(timer);
          downloadLabel("重试下载", false);
          toast(job.error || "下载失败", "error");
          return;
        }
        const percent = Math.round(Number(job.progress || 0));
        const label = job.live?.paused ? "已暂停" : job.status === "processing" ? "正在整理…"
          : job.status === "queued" || job.live?.state === "queued" ? "队列中…" : `下载 ${percent}%`;
        downloadLabel(label, true);
      } catch { /* 轮询失败不打扰用户，下一拍再试 */ }
      finally { busy = false; }
    };
    const timer = setInterval(tick, 2500);
    downloadTimer = timer;
    tick();
  }

  // 换集/换线路时按钮要跟着变：同一集已经在下载或已入库就直接显示对应状态。
  async function reflectDownload(session, number) {
    clearInterval(downloadTimer);
    downloadTimer = 0;
    downloadLabel("下载", false);
    const animeId = Number(session?.animeId || 0);
    // 没有番剧上下文（直接从链接打开）时不预查，点下去会给一句明确提示。
    if (!animeId || !number) return;
    try {
      const data = await api(`/api/offline/state?anime_id=${animeId}`);
      if (current !== session || downloadTimer) return;
      const key = `0:${number}`;
      const job = (data.jobs || []).find(
        item => String(item.source_kind || "") === "web" && String(item.episode_key || "") === key,
      );
      if (!job) return;
      if (job.status === "ready") {
        if (!Array.isArray(data.ready_episodes) || data.ready_episodes.includes(key)) downloadLabel("已入库", true);
        return;
      }
      if (job.status === "failed") return;
      watchDownload(session, job.id);
    } catch { /* 读不到就保持默认状态 */ }
  }

  // ---- 选集下载：和 Kazumi 一样，先选集再入队 ----

  const downloadSheet = { origin: null, lines: [], session: null, rows: [], selected: new Set(), busy: false };

  function sheetNumber(session, episode) {
    const first = session?.context?.target?.first || 1;
    return onlineLocalEpisodeNumber(episode, session?.source, first)
      || (episode === session?.episode ? Number(session?.context?.target?.number || 0) : 0);
  }

  function selectable(row) {
    return row?.playable && !row.stored;
  }

  function updateDownloadSheet() {
    const count = downloadSheet.selected.size;
    const overLimit = count > 60;
    const total = downloadSheet.rows.filter(selectable).length;
    const hint = $("#episodeDownloadHint");
    if (hint) hint.textContent = overLimit ? `已选 ${count} 集，一次最多 60 集` : count ? `已选 ${count} 集` : "还没选";
    const confirm = $("#episodeDownloadConfirm");
    if (confirm) {
      confirm.disabled = downloadSheet.busy || overLimit || count === 0;
      confirm.textContent = downloadSheet.busy ? "提交中…" : count ? `下载选中（${count} 集）` : "开始下载";
    }
    const all = $("#episodeDownloadSelectAll");
    if (all) {
      all.textContent = count && count === total ? "取消全选" : "全选";
      all.disabled = downloadSheet.busy || total === 0;
    }
    const selector = $("#episodeDownloadSource");
    selector.disabled = downloadSheet.busy || selector.options.length < 2;
    for (const input of $$("#episodeDownloadList input[data-pick]")) {
      input.disabled = downloadSheet.busy || !selectable(downloadSheet.rows[input.dataset.pick]);
    }
  }

  function renderDownloadSheet() {
    const list = $("#episodeDownloadList");
    if (!list) return;
    list.innerHTML = downloadSheet.rows
      .map((row, index) => episodePickRow(row, index, downloadSheet.selected.has(index)))
      .join("");
    updateDownloadSheet();
  }

  // 已经在下载或已入库的集标出来：用户不用点开媒体库才知道哪几集有了。
  async function markDownloadSheetStates(session, lines) {
    const animeId = Number(session?.animeId || 0);
    if (!animeId) return;
    try {
      const data = await api(`/api/offline/state?anime_id=${animeId}`);
      if (downloadSheet.lines !== lines || downloadSheet.busy || !$("#episodeDownloadSheet")?.open) return;
      const status = new Map();
      (data.jobs || []).forEach(job => {
        if (String(job.source_kind || "") === "web") {
          const key = String(job.episode_key || "");
          if (!status.has(key)) status.set(key, job);
        }
      });
      for (const { rows } of lines) for (const row of rows) {
        const job = status.get(`0:${row.number}`);
        const value = job?.status;
        const ready = !Array.isArray(data.ready_episodes) || data.ready_episodes.includes(`0:${row.number}`);
        row.stored = value === "ready" && ready;
        row.status = job?.live?.paused ? "已暂停" : ({
          ready: ready ? "已入库" : "文件已缺失",
          queued: "排队中", downloading: "在下载", processing: "正在整理", failed: "下载失败",
        })[value] || "";
        row.kind = value || "";
      }
      for (const index of downloadSheet.selected) {
        if (!selectable(downloadSheet.rows[index])) downloadSheet.selected.delete(index);
      }
      renderDownloadSheet();
    } catch { /* 状态只是锦上添花，读不到不挡下载 */ }
  }

  function downloadLine(source, first) {
    const offset = first > 1 && onlineLineStartsAtOne(source) ? first - 1 : 0;
    const numbered = source.episodes
      .map(episode => ({ episode, number: Number(episode.number) + offset }))
      .filter(item => Number.isFinite(item.number) && item.number > offset);
    const counts = new Map();
    for (const { number } of numbered) counts.set(number, (counts.get(number) || 0) + 1);
    const episodes = numbered.filter(item => counts.get(item.number) === 1);
    const rows = episodes.map(item => ({
      id: String(item.episode.id),
      number: item.number,
      episodeTitle: String(item.episode.title || ""),
      playable: item.episode.playable !== false,
      reason: String(item.episode.reason || ""),
      label: `第 ${String(item.number).padStart(2, "0")} 集${item.episode.title ? ` · ${item.episode.title}` : ""}`,
    }));
    return { source, rows, available: rows.filter(row => row.playable).length };
  }

  function chooseDownloadLine(index, numbers) {
    const { origin, lines } = downloadSheet;
    const { source, rows, available } = lines[index];
    // 不同线路可能复用集 ID，播放令牌只可用于正在播放的线路。
    downloadSheet.session = source === origin.source ? origin : {
      animeId: origin.animeId, catalogue: origin.catalogue, context: origin.context, source,
    };
    downloadSheet.rows = rows;
    downloadSheet.selected = new Set();
    rows.forEach((row, i) => {
      if (selectable(row) && numbers.has(row.number)) downloadSheet.selected.add(i);
    });
    const missing = numbers.size - downloadSheet.selected.size;
    const blocked = rows.length - available;
    const excluded = source.episodes.length - rows.length;
    $("#episodeDownloadSource").selectedIndex = index;
    $("#episodeDownloadStatus").textContent = [
      missing ? `本线路有 ${missing} 集无法匹配，请核对勾选。` : "",
      blocked ? `有 ${blocked} 集打不开，可换一条线路再试。` : "",
      excluded ? `已跳过 ${excluded} 条集号缺失或重复的条目。` : "",
    ].filter(Boolean).join(" ");
    renderDownloadSheet();
    $("#episodeDownloadList").scrollTop = 0;
  }

  function openDownloadSheet(preset = null) {
    const session = preset || current;
    if (!session) return;
    if (!Number(session.animeId)) {
      toast("先在详情页打开这一部，再下载才能归档到对应的番剧里。", "error");
      return;
    }
    const lines = session.catalogue.sources.map(source => downloadLine(source, session.context?.target?.first || 1));
    const target = preset ? session.context.target.number : sheetNumber(session, session.episode);
    const usable = lines.filter(line => line.available);
    if (!usable.length) {
      toast("所有线路都缺少可下载且集号明确的条目，请换个来源。", "error");
      return;
    }
    const playing = usable.find(line => line.source === session.source);
    if (lines.length === 1 && playing?.source.episodes.length === 1 && !preset && playing.source.episodes[0] === session.episode) {
      startWebDownload();
      return;
    }
    const matching = usable.filter(line => line.rows.some(row => row.playable && row.number === target));
    const best = playing || (matching.length ? matching : usable).reduce((a, b) => b.available > a.available ? b : a);
    Object.assign(downloadSheet, { origin: session, lines, busy: false });
    $("#episodeDownloadTarget").textContent = session.catalogue.title || session.context?.anime?.display_name || "";
    $("#episodeDownloadSource").replaceChildren(...lines.map(({ source, available }, i) => {
      const option = new Option(`${source.name || `线路 ${i + 1}`} · ${available} 集可用`, String(source.id));
      option.disabled = !available;
      return option;
    }));
    chooseDownloadLine(lines.indexOf(best), new Set(target ? [target] : []));
    const dialog = $("#episodeDownloadSheet");
    if (!dialog.open) dialog.showModal();
    markDownloadSheetStates(session, lines);
    return true;
  }

  // 批量下载时每集自己的标题：番名 · 第 XX 集[ · 本集标题] · 线路
  function batchEpisodeTitle(session, row) {
    const name = session.catalogue?.title || "未命名番剧";
    const line = session.source?.name || "";
    const episode = `第 ${String(row.number).padStart(2, "0")} 集${row.episodeTitle ? ` · ${row.episodeTitle}` : ""}`;
    return line ? `${name} · ${episode} · ${line}` : `${name} · ${episode}`;
  }

  async function submitDownloadSheet(event) {
    event?.preventDefault();
    const session = downloadSheet.session;
    if (!session || downloadSheet.busy || downloadSheet.selected.size > 60) return;
    const rows = downloadSheet.rows;
    const picked = [...downloadSheet.selected]
      .sort((a, b) => a - b)
      .map(index => downloadSheet.rows[index])
      .filter(selectable);
    if (!picked.length) {
      toast("先勾选要下载的集", "error");
      return;
    }
    downloadSheet.busy = true;
    updateDownloadSheet();
    const origin = downloadSheet.origin;
    const currentNumber = origin.episode ? sheetNumber(origin, origin.episode) : 0;
    const onlyCurrent = session.episode && picked.length === 1 && picked[0].id === String(session.episode?.id);
    const token = playbackToken(session.playback?.url);
    try {
      if (onlyCurrent && token) {
        // 只下正在播的这一集：直接用已经解析好的地址，省一次解析。
        const data = await api("/api/offline/web-download", {
          method: "POST",
          timeoutMs: 30000,
          body: JSON.stringify({
            anime_id: session.animeId,
            token,
            episode_key: `0:${currentNumber}`,
            title: downloadEpisodeName(session),
            group_name: session.catalogue?.ruleName || session.catalogue?.rule || "",
            ref: episodeRef(session),
          }),
        });
        if (downloadSheet.rows === rows) $("#episodeDownloadSheet")?.close();
        window.dispatchEvent(new Event("handbook-download-queued"));
        toast(data.reused ? "这一集已经在下载或已入库" : "已开始下载，可在媒体库查看进度");
        watchDownload(session, data.job?.id);
        return;
      }
      const data = await api("/api/offline/web-download-batch", {
        method: "POST",
        timeoutMs: 60000,
        body: JSON.stringify({
          anime_id: session.animeId,
          rule: session.catalogue?.rule || "",
          catalogue: String(session.catalogue?.id ?? ""),
          source: String(session.source?.id ?? ""),
          title: batchEpisodeTitle(session, picked[0]),
          group_name: session.catalogue?.ruleName || session.catalogue?.rule || "",
          items: picked.map(row => ({
            episode_key: `0:${row.number}`,
            episode_id: row.id,
            // 标题按这一集自己拼：批量时后端不能拿「当前播放那集」的标题套给所有集。
            title: batchEpisodeTitle(session, row),
          })),
        }),
      });
      if (downloadSheet.rows === rows) $("#episodeDownloadSheet")?.close();
      window.dispatchEvent(new Event("handbook-download-queued"));
      const skipped = Number(data.skipped || 0);
      toast(`已加入 ${data.queued} 集下载队列${skipped ? `（${skipped} 集本来就在下载或已入库）` : ""}，进度见 媒体库 → 本地文件`);
      const currentJob = (data.jobs || []).find(
        job => String(job.episode_key || "") === `0:${currentNumber}`,
      );
      if (current === origin && currentJob) watchDownload(origin, currentJob.id);
    } catch (error) {
      toast(error.message || "没能加入下载队列", "error");
      if (downloadSheet.rows === rows) {
        downloadSheet.busy = false;
        updateDownloadSheet();
      }
    }
  }

  async function startWebDownload() {
    const session = current;
    if (!session) return;
    const animeId = Number(session.animeId || 0);
    if (!animeId) {
      toast("从详情页打开这一集后再下载，才能归档到对应的番剧里。", "error");
      return;
    }
    const number = sheetNumber(session, session.episode);
    if (!number) {
      toast("认不出这是第几集，先切换到带集数的线路。", "error");
      return;
    }
    const token = playbackToken(session.playback?.url);
    if (!token) {
      toast("这一集的地址还没解析好，稍等一下再点。", "error");
      return;
    }
    downloadLabel("提交中…", true);
    try {
      const data = await api("/api/offline/web-download", {
        method: "POST",
        timeoutMs: 30000,
        body: JSON.stringify({
          anime_id: animeId,
          token,
          episode_key: `0:${number}`,
          title: downloadEpisodeName(session),
          group_name: session.catalogue?.ruleName || session.catalogue?.rule || "",
          ref: episodeRef(session),
        }),
      });
      window.dispatchEvent(new Event("handbook-download-queued"));
      toast(data.reused ? "这一集已经在下载或已入库" : "已开始下载，可在媒体库查看进度");
      watchDownload(session, data.job?.id);
    } catch (error) {
      if (current === session) downloadLabel("下载", false);
      toast(error.message || "下载没能开始", "error");
    }
  }

  function selectEpisode(id) {
    if (!current) return;
    const { catalogue, source, animeId } = current;
    const episode = source.episodes.find(item => String(item.id) === String(id));
    if (!episode || episode.stream) return;
    if (episode.playable === false) {
      toast(`这一集在站点上打不开：${episode.reason || "链接无法识别"}。换一条线路试试。`, "error");
      return;
    }
    play(catalogue, source, episode, animeId);
  }

  async function play(catalogue, source, episode, animeId, context = current?.context, tried = null) {
    if (offlineView.playing) closeOfflinePlayer();
    saveResume();
    current?.controller.abort();
    pcResetVideo();
    clearSubtitleSession();
    const controller = new AbortController();
    const session = { catalogue, source, episode, animeId, controller, context, ready: false };
    current = session;
    // 记住「从哪一部、哪一集、哪条规则播的」：退出播放器时原路回到播放来源。
    const pickerNumber = onlineLocalEpisodeNumber(episode, source, context?.target?.first || 1)
      || Number(context?.target?.number || 0);
    returnPicker = context?.anime && pickerNumber
      ? { anime: context.anime, number: pickerNumber, rule: String(catalogue.rule || ""), preferred: source.id }
      : null;
    const video = $("#offlineVideo");
    const selector = $("#onlinePlayerSource");
    const options = { signal: controller.signal };
    const fail = (message, code) => {
      if (current !== session || controller.signal.aborted) return;
      const tryAlternatives = tried && !session.ready && !["site_limited", "captcha"].includes(code);
      saveResume();
      session.ready = false;
      controller.abort();
      pcResetVideo();
      if (tryAlternatives) {
        const number = onlineLocalEpisodeNumber(episode, source, context.target.first);
        const alternatives = { sources: catalogue.sources.filter(line => !tried.has(line.id)) };
        let next;
        try { next = matchOnlineEpisode(alternatives, { ...context.target, number }); }
        catch { /* The available lines for this episode have been tried. */ }
        if (next) {
          tried.add(next.source.id);
          play(catalogue, next.source, next.episode, animeId, context, tried);
          return;
        }
      }
      pcSetPlaybackState("error", message, episode.stream ? null : () => selectEpisode(episode.id));
    };
    pcSetTitle(catalogue.title, onlineEpisodeLabel(session), `${catalogue.ruleName} · ${source.name}`);
    $("#offlineSubtitleToggle").classList.add("hidden");
    $("#onlinePlayerOptions").classList.remove("hidden");
    $("#onlinePlayerOriginal").hidden = Boolean(catalogue.appMedia);
    $("#onlinePlayerDownload").hidden = Boolean(catalogue.appMedia);
    if (catalogue.appMedia) $("#onlinePlayerOriginal").removeAttribute("href");
    else $("#onlinePlayerOriginal").href = episode.url;
    $("#onlinePlayerRule").hidden = !context;
    selector.replaceChildren(...catalogue.sources.map(line => new Option(line.name, line.id)));
    selector.value = String(source.id);
    selector.hidden = catalogue.sources.length < 2;
    $("#offlinePlayerMeta").textContent = "";
    pcSetPlaybackState("loading", "正在连接视频…");
    pcRefreshEpisodes();
    openOfflinePlayerDialog();
    const provider = catalogue.rule === "xfdmnext" ? "xifan" : catalogue.rule;
    const danmakuNumber = onlineLocalEpisodeNumber(episode, source, context?.target.first);
    dmLoadFor({ id: 0, episode_key: `0:${danmakuNumber}` }, catalogue.title, animeId, `${provider}:${catalogue.id}:${episode.number || episode.id}`);
    const timer = setTimeout(() => fail("视频加载超时，可重试或切换规则。"), 45000);
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    try {
      let result;
      if (episode.stream) {
        const stream = episode.stream;
        const modal = $("#offlinePlayer");
        modal.classList.add("app-window-live");
        controller.signal.addEventListener("abort", () => {
          stream.getTracks().forEach(track => track.stop());
          if (video.srcObject === stream) video.srcObject = null;
          modal.classList.remove("app-window-live");
        }, {once:true});
        stream.getVideoTracks()[0].addEventListener("ended", () => {
          if (current === session) closeOfflinePlayer({reopenPicker:false});
        }, options);
      } else if (episode.file) {
        result = {url:URL.createObjectURL(episode.file),format:"file"};
        controller.signal.addEventListener("abort", () => URL.revokeObjectURL(result.url), {once:true});
      } else if (catalogue.appMedia) {
        result = await api("/api/app-media/online", {method:"POST", body:JSON.stringify({url:episode.url}), signal:controller.signal});
        if (controller.signal.aborted) return;
        video.crossOrigin = "anonymous";
        controller.signal.addEventListener("abort", () => video.removeAttribute("crossorigin"), {once:true});
      } else {
        result = await request("play", { rule: catalogue.rule, anime: catalogue.id, source: source.id, episode: episode.id }, controller.signal);
        if (controller.signal.aborted) return;
      }
      session.playback = result;
      if (!catalogue.appMedia) reflectDownload(session, danmakuNumber);
      video.addEventListener("canplay", () => {
        if (!video.videoWidth) return;
        clearTimeout(timer);
        session.ready = true;
      }, options);
      video.addEventListener("playing", () => {
        if (!video.videoWidth) return;
        window.playbackHistory?.record({
          kind: "online", animeId, animeTitle: catalogue.title, episode: onlineEpisodeLabel(session),
          rule: catalogue.rule, providerId: catalogue.id, sourceId: source.id, episodeId: episode.id,
        });
      }, { ...options, once: true });
      video.addEventListener("error", () => fail(catalogue.appMedia ? "无法播放，请检查地址有效期、编码或跨域限制，也可改用窗口画面。" : "视频读取中断，可重试或切换线路。"), options);
      if (episode.stream) {
        pcPrepareVideo(0);
        video.srcObject = episode.stream;
        await video.play();
      } else await loadMedia(result, session, fail);
    } catch (error) {
      if (error.name !== "NotAllowedError") fail(playbackErrorLine(error, "连接视频超时，可重试。"), error.code);
    }
  }

  function samplePlaybackLink() {
    const rule = installed.find(item => item.id === "xfdmnext");
    return "https://" + (rule?.host || "next.xifanacg.com") + "/anime/3435/play/203809";
  }

  async function open(url, animeId = 0) {
    abortLookup();
    const controller = new AbortController();
    lookup = controller;
    const status = $("#onlinePlaybackStatus");
    const button = $("#onlinePlaybackSubmit");
    status.textContent = "正在读取选集…";
    button.disabled = true;
    try {
      const link = parseOnlinePlaybackLink(url);
      if (!link) throw new Error("请输入番剧详情或单集播放链接（站点需已安装规则）。");
      // 规则列表还没拉过（例如刚刷新页面就粘贴链接）时先取一次，否则认不出站点。
      if (!installed.length) {
        installed = (await request("rules", {}, controller.signal)).items || [];
      }
      const hit = installed.find(item => link.ageId ? item.id === "age" : item.host === link.host);
      if (!hit) {
        throw new Error(`没有规则认这个网址（${new URL(url).hostname}）：先到「管理规则」里装一个，或确认链接没写错。`);
      }
      const id = link.ageId ? "https://" + hit.host + "/detail/" + link.ageId : link.id;
      const catalogue = await request("catalogue", { rule: hit.id, anime: id }, controller.signal);
      if (controller.signal.aborted) return;
      if (animeId && (!$("#progressModal").open || state.progressAnime?.id !== animeId)) return;
      const matches = item => {
        if (link.playPath) return item.url && new URL(item.url).pathname.replace(/\/$/, "") === link.playPath;
        return link.selected ? String(item.id) === link.selected : item.playable !== false;
      };
      const source = catalogue.sources.find(line => line.episodes.some(matches));
      const episode = source?.episodes.find(matches);
      if (!episode) throw new Error("该链接对应的线路或集数已不可用，请重新选集。");
      if (episode.playable === false) {
        const error = new Error(`第 ${episode.number || "?"} 集：${episode.reason || "链接无法识别"}`);
        error.code = "episode_unplayable";
        throw error;
      }
      status.textContent = "";
      const anime = animeId ? state.progressAnime : null;
      catalogue.title ||= anime?.display_name || anime?.name_cn || hit.name;
      const context = anime && onlineLocalEpisodeNumber(episode, source)
        ? { anime, target: mainPlaybackEpisode(anime, "", { providerEpisode: episode, source }) }
        : null;
      play(catalogue, source, episode, animeId, context);
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = playbackErrorLine(error, "读取选集超时，请重试。");
      status.textContent = message;
      if (!$("#onlinePlaybackDialog").open) toast(message, "error");
    } finally {
      if (lookup === controller) {
        lookup = null;
        button.disabled = false;
      }
    }
  }

  function normalizeTitle(value) {
    return value.normalize("NFKC").toLowerCase()
      .replace(/第([一二三四五六七八九十])(?=[季期部])/g, (_, digit) => "第" + ("一二三四五六七八九十".indexOf(digit) + 1))
      .replace(/第(\d+)[季期部]/g, "第$1季")
      .replace(/[\p{P}\p{Z}\s]/gu, "");
  }

  const sourceSearches = new Map();
  let sourceOpening;

  function clearSourceSearches() {
    stopBatch?.();
    stopBatch = null;
    sourceOpening?.abort();
    sourceOpening = null;
    for (const controller of sourceSearches.values()) controller.abort();
    sourceSearches.clear();
  }

  // 检索/选集失败时的提示：一句能照做的话 + 小字原因 + 需要时给「更新规则」。
  function showSourceError(feedback, ruleId, error, fallback) {
    if (!feedback) return;
    const info = PLAYBACK_ERRORS[error?.code] || null;
    const text = document.createElement("span");
    text.textContent = playbackErrorText(error, fallback);
    const detail = document.createElement("small");
    detail.className = "online-source-detail";
    detail.textContent = playbackErrorDetail(error);
    feedback.replaceChildren(text);
    if (detail.textContent) feedback.append(detail);
    if (!info?.update || !ruleId) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button compact-button";
    button.textContent = "更新规则";
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "更新中…";
      pendingRuleSearch = ruleId;
      const ok = await manageRule({ id: ruleId, action: "update" }, button, feedback);
      if (ok) toast("规则已更新，正在重新检索");
      else pendingRuleSearch = "";
    });
    feedback.append(button);
  }

  // 与手账的档案隔离。规则管理和来源面板共用一份顺序。
  function sourceKey() {
    return "handbook:source-picker:" + (typeof state !== "undefined" && state.active_profile?.id || "default");
  }

  function sourcePrefs() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(sourceKey())); } catch {}
    const ids = value => Array.isArray(value) ? value.filter(id => typeof id === "string") : [];
    return {
      order: ids(saved?.order), selected: ids(saved?.selected),
      scope: ["preferred", "first", "three", "selected", "all", "none"].includes(saved?.scope)
        ? saved.scope : defaultRule === "manual" ? "none" : "preferred",
      action: ["fast", "priority", "pick"].includes(saved?.action) ? saved.action : "auto",
      autoplay: ids(saved?.autoplay),
      expand: saved?.expand === true,
      extra: saved?.extra === true,
    };
  }

  function orderedSources(items, prefs = sourcePrefs()) {
    const rank = new Map(prefs.order.map((id, i) => [id, i]));
    return [...items].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
  }

  function searchScope(sources, scope, selected) {
    if (scope === "all") return sources;
    if (scope === "selected") return sources.filter(rule => selected.includes(rule.id));
    if (scope === "first" || scope === "three") return sources.slice(0, scope === "first" ? 1 : 3);
    if (scope === "preferred") {
      const preferred = installed.find(rule => rule.id === defaultRule)
        || installed.find(rule => rule.id === lastRule)
        || installed.find(rule => rule.id === "xfdmnext") || installed[0];
      return sources.filter(rule => rule.id === preferred?.id);
    }
    return [];
  }

  function renderSourceSettings() {
    const list = $("#sourceOrder");
    if (!list) return;
    const prefs = sourcePrefs();
    const sources = orderedSources(installed, prefs);
    const scope = $("#sourceScope");
    const action = $("#sourceAction");
    const details = $("#sourceOrderPanel");
    const checks = (kind = "selected") => [...list.querySelectorAll(`input[data-list="${kind}"]:checked`)].map(input => input.value);
    const usingList = () => ["fast", "priority"].includes(action.value);
    function update() {
      $("#sourcePreferred").hidden = scope.value !== "preferred";
      action.disabled = scope.value === "none";
      const selected = checks(), autoplay = checks("autoplay");
      const rows = [...list.children];
      const active = searchScope(rows.map(row => ({id:row.dataset.rule})), scope.value, selected);
      const eligible = active.filter(rule => autoplay.includes(rule.id));
      $("#sourceCount").textContent = sources.length ? `自选 ${selected.length} · 自动播放 ${autoplay.length}` : "暂无已安装规则";
      $("#sourceWarning").hidden = scope.value !== "selected" || selected.length > 0;
      const hint = $("#sourceAutoHint");
      hint.hidden = !usingList() || action.disabled;
      const mode = action.value === "fast" ? "先匹配的站点先尝试" : "按列表顺序等待匹配";
      hint.textContent = eligible.length
        ? `本次检索 ${active.length} 站，允许 ${eligible.length} 站自动播放。${mode}，找不到目标集时尝试下一站。`
        : "当前检索范围内没有允许自动播放的站点，将只检索。可在下方勾选「自动播放」或扩大检索范围。";
    }
    function save() {
      const next = {
        scope: scope.value, action: $("#sourceAction").value,
        expand: $("#sourceExpand").checked, extra: $("#sourceExtra").checked,
        selected: checks(), autoplay: checks("autoplay"), order: [...list.children].map(row => row.dataset.rule),
      };
      try { localStorage.setItem(sourceKey(), JSON.stringify(next)); }
      catch { toast("浏览器无法保存片源偏好，请检查本地存储", "error"); renderSourceSettings(); return; }
      update();
      if ($("#onlinePlaybackPicker").open) renderInstalled();
      renderRuleCatalogue();
    }
    scope.value = prefs.scope;
    $("#sourceAction").value = prefs.action;
    $("#sourceExpand").checked = prefs.expand;
    $("#sourceExtra").checked = prefs.extra;
    for (const control of [scope, $("#sourceAction"), $("#sourceExpand"), $("#sourceExtra")]) {
      control.disabled = false;
      control.onchange = () => {
        if ((control === scope && scope.value === "selected") || (control === action && usingList())) details.open = true;
        save();
      };
    }
    list.replaceChildren(...sources.map(rule => {
      const row = document.createElement("div");
      row.className = "sidebar-setting-item";
      row.dataset.rule = rule.id;
      const name = document.createElement("span");
      name.textContent = rule.name;
      row.append(name);
      for (const [kind, text] of [["selected", "自选"], ["autoplay", "自动播放"]]) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = rule.id;
        input.dataset.list = kind;
        input.setAttribute("aria-label", rule.name + " · " + text);
        input.checked = prefs[kind].includes(rule.id);
        input.onchange = save;
        label.append(input, text);
        row.append(label);
      }
      return row;
    }));
    bindRowOrder(list, row => row.firstElementChild.textContent, save);
    $("#sourceReset").onclick = () => {
      const byId = new Map([...list.children].map(row => [row.dataset.rule, row]));
      for (const rule of installed) list.append(byId.get(rule.id));
      save();
    };
    update();
  }

  let stopBatch;

  function renderInstalled({ autoPlay = false, focusRule = "", useScope = false } = {}) {
    clearSourceSearches();
    const list = $("#onlinePlaybackResults");
    const status = $("#onlineRuleStatus");
    list.replaceChildren();
    status.textContent = installed.length ? `${installed.length} 个已安装来源` : "暂无已安装来源，请先下载规则。";
    const prefs = sourcePrefs();
    const sources = orderedSources(installed, prefs);
    const entries = [];
    let stopped = false, allowAuto = false;
    stopBatch = () => { stopped = true; allowAuto = false; };
    for (const rule of sources) {
      const group = document.createElement("details");
      group.className = "online-source";
      const summary = document.createElement("summary");
      const titles = [...new Set([selection?.anime.name_cn, selection?.anime.display_name, selection?.anime.name].filter(Boolean))];
      const siteUrl = ruleOpenUrl(rule, titles);
      let title;
      if (siteUrl) {
        // 站点名本身就是「打开原网页」：点它去站点看看，不加额外的字。
        title = document.createElement("a");
        title.className = "online-source-site";
        title.href = siteUrl;
        title.target = "_blank";
        title.rel = "noopener noreferrer";
        title.title = "在新标签打开这个站点";
        title.textContent = rule.name;
        const arrow = document.createElement("span");
        arrow.className = "online-source-arrow";
        arrow.textContent = "↗";
        title.append(arrow);
        // 点链接不该顺带把这一条来源展开/收起。
        title.addEventListener("click", event => event.stopPropagation());
      } else {
        title = document.createElement("strong");
        title.textContent = rule.name;
      }
      const hint = document.createElement("span");
      hint.textContent = "待检索";
      hint.className = "online-source-status";
      hint.setAttribute("role", "status");
      summary.append(title, hint);

      const form = document.createElement("form");
      form.className = "online-source-search";
      const input = document.createElement("input");
      input.type = "search";
      input.setAttribute("aria-label", `${rule.name}的检索词`);
      input.value = titles[0] || "";
      input.required = true;
      const search = document.createElement("button");
      search.type = "submit";
      search.className = "secondary-button compact-button";
      search.textContent = "检索";
      form.append(input, search);
      const results = document.createElement("div");
      results.className = "online-source-results";
      const feedback = document.createElement("p");
      feedback.className = "online-source-feedback";
      feedback.setAttribute("role", "status");
      group.append(summary, form, feedback, results);
      list.append(group);

      const searchSource = (queries, auto) => searchRule(rule.id, queries, { hint, feedback, results, auto });
      let searched = false;
      const entry = {
        rule, group,
        get searched() { return searched; },
        run(automatic = false) {
          if (searched || !group.isConnected || stopped) return;
          searched = true;
          return searchSource(titles, automatic);
        },
      };
      entries.push(entry);
      group.addEventListener("toggle", () => {
        if (group.open && !searched) entry.run();
      });
      form.addEventListener("submit", event => {
        event.preventDefault();
        const query = input.value.trim();
        if (query) {
          searched = true;
          searchSource(query === titles[0] ? titles : [query], false);
        }
      });
    }

    // 只对未检索的来源排队。后返回的请求不能抢走用户已经选择的结果。
    function takeControl() {
      if (!allowAuto) return;
      allowAuto = false;
      sourceOpening?.abort();
    }
    const picker = $("#onlinePlaybackPicker");
    picker.onpointerdown = picker.onkeydown = takeControl;
    const all = $("#sourceSearchAll");
    function start(batch, autoplay) {
      allowAuto = autoplay;
      const queue = batch.filter(entry => !entry.searched);
      if (!queue.length) return;
      if (all) all.disabled = true;
      const total = queue.length;
      let completed = 0;
      const progress = () => {
        status.textContent = completed === total
          ? `${entries.length} 个已安装来源`
          : `正在检索 · ${completed} / ${total}`;
      };
      if (total > 1) progress();
      const candidates = prefs.action === "auto" ? queue.slice(0, 1)
        : queue.filter(entry => prefs.autoplay.includes(entry.rule.id));
      if (allowAuto) {
        // 先查名单，页面顺序始终不变。选集串行执行，避免多个站点同时启动播放器。
        queue.sort((a, b) => Number(candidates.includes(b)) - Number(candidates.includes(a)));
      }
      const ready = new Map();
      let opening = false;
      async function tryReady() {
        if (opening) return;
        opening = true;
        try {
          while (allowAuto && !stopped && picker.open && ready.size && !$("#settingsModal").open) {
            const entry = prefs.action === "priority" ? candidates[0] : ready.keys().next().value;
            if (!ready.has(entry)) return;
            const attempt = ready.get(entry);
            ready.delete(entry);
            candidates.splice(candidates.indexOf(entry), 1);
            if (attempt) await attempt();
          }
        } finally { opening = false; }
      }
      if (batch.length === 1) batch[0].group.open = true;
      async function worker() {
        while (queue.length && !stopped && picker.open) {
          const entry = queue.shift();
          const manual = entry.searched;
          const eligible = allowAuto && candidates.includes(entry);
          const attempt = manual ? null : await entry.run(eligible);
          if (eligible && allowAuto) {
            ready.set(entry, attempt);
            await tryReady();
          }
          if (stopped) return;
          completed++;
          if (total > 1) progress();
          if (!manual && total > 1 && prefs.expand && entry.group.querySelector(".online-source-results button:enabled")) {
            entry.group.open = true;
          }
        }
      }
      Promise.all(Array.from({length: Math.min(3, queue.length)}, worker)).finally(() => {
        if (!stopped && all) all.disabled = entries.every(entry => entry.searched);
      });
    }
    if (all) {
      all.disabled = !entries.length;
      all.onclick = () => {
        takeControl();
        start(entries.filter(entry => !entry.searched), false);
      };
    }
    const focus = entries.find(entry => entry.rule.id === (pendingRuleSearch || focusRule));
    if (focus) {
      pendingRuleSearch = "";
      focus.group.open = true;
      focus.group.scrollIntoView({block: "nearest"});
      return;
    }
    if (!autoPlay && !(useScope && prefs.extra)) return;
    const scope = new Set(searchScope(sources, prefs.scope, prefs.selected));
    const batch = entries.filter(entry => scope.has(entry.rule));
    if (prefs.scope === "selected" && !batch.length && entries.length) status.textContent = "未勾选来源，请手动展开检索";
    start(batch, autoPlay && prefs.action !== "pick");
    if (batch.length === 1) batch[0].group.scrollIntoView({block: "nearest"});
  }

  let ruleCatalogue = [];
  let ruleFilter = "installed";

  function applyRuleList(result, remote = false) {
    installed = result.items.filter(rule => rule.installed);
    defaultRule = result.default_rule || "";
    if (remote) {
      ruleCatalogue = result.items;
    } else {
      const local = new Map(installed.map(rule => [rule.id, rule]));
      ruleCatalogue = ruleCatalogue.flatMap(rule => {
        if (local.has(rule.id)) {
          const current = local.get(rule.id);
          local.delete(rule.id);
          return [{ ...current, available_version: rule.available_version, update: rule.update && rule.version === current.version }];
        }
        return rule.available_version ? [{ ...rule, installed: false, update: false, version: rule.available_version }] : [];
      }).concat([...local.values()]);
    }
    const select = $("#onlineDefaultRule");
    select.replaceChildren(
      new Option("自动（上次播放的片源优先）", ""),
      ...orderedSources(installed).map(rule => new Option(rule.name, rule.id)),
    );
    select.value = defaultRule === "manual" ? "" : defaultRule;
    select.disabled = false;
    renderSourceSettings();
    renderRuleCatalogue();
  }

  // 规则管理状态提示同时写在设置页和播放来源面板的内联管理区（谁开着看谁）。
  function setRuleManagerStatus(text, { show = Boolean(text) } = {}) {
    for (const node of [$$("#onlineRuleManagerStatus"), $$("#pickerRuleStatus")].flat()) {
      node.textContent = text;
      node.hidden = !show;
    }
  }

  function setRuleCheckDisabled(disabled) {
    for (const button of $$("[data-rule-check]")) button.disabled = disabled;
  }

  async function refreshRuleCatalogue({ fresh = false, remote = false } = {}) {
    if (checkingRules || managing) return;
    checkingRules = true;
    setRuleCheckDisabled(true);
    if (fresh) {
      ruleFilter = "installed";
      $("#onlineRuleFilter").value = "";
      renderRuleCatalogue();
    }
    try {
      if (!remote && !fresh) {
        setRuleManagerStatus("");
        applyRuleList(await request("rules", {}));
        return;
      }
      setRuleManagerStatus("正在读取 KazumiRules…");
      const result = await request("rules", fresh ? { remote: "1", refresh: "1" } : { remote: "1" });
      applyRuleList(result, true);
      const count = result.items.filter(rule => rule.update).length;
      const retired = result.items.filter(rule => rule.installed && rule.deprecated).length;
      const summary = count ? `${count} 条规则可更新` : fresh ? "暂无可用更新" : "";
      setRuleManagerStatus([summary, retired && `${retired} 条规则上游已停更，已保留本地版本`].filter(Boolean).join(" · "));
    } catch (error) {
      setRuleManagerStatus(error.message);
    } finally {
      checkingRules = false;
      setRuleCheckDisabled(false);
    }
  }

  function buildRuleRow(rule) {
    const row = document.createElement("div");
    row.className = "online-rule-row";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = rule.name;
    const meta = document.createElement("small");
    const version = rule.update ? `${rule.version} → ${rule.available_version}` : rule.version;
    meta.textContent = [rule.id === defaultRule && "默认", rule.custom ? "自定义" : rule.installed && "已安装", rule.deprecated && "上游已停更", rule.host, version].filter(Boolean).join(" · ");
    copy.append(title, meta);
    const buttons = document.createElement("div");
    buttons.className = "online-rule-actions";
    const actions = rule.installed ? [["重命名", "rename"], ["移除", "remove"]] : [["下载", "install"]];
    if (rule.custom) actions.unshift(["编辑规则", "edit"]);
    if (rule.update) actions.unshift(["更新", "update"]);
    for (const [label, action] of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary-button compact-button";
      button.textContent = label;
      button.addEventListener("click", () => ["rename", "edit"].includes(action)
        ? openRuleEditor(action, rule) : manageRule({ id: rule.id, action }, button));
      buttons.append(button);
    }
    row.append(copy, buttons);
    return row;
  }

  function renderRuleCatalogue() {
    const query = $("#onlineRuleFilter").value.trim().toLowerCase();
    const matching = rule =>
      Boolean(rule.installed) === (ruleFilter === "installed")
      && `${rule.name} ${rule.host || ""}`.toLowerCase().includes(query);
    for (const button of $$("[data-rule-filter]")) {
      button.setAttribute("aria-pressed", String(button.dataset.ruleFilter === ruleFilter));
    }
    // 设置页带搜索框；来源面板的内联管理区不搜索，始终展示全部匹配当前筛选的规则。
    // 空状态文案也分开：面板不受设置页搜索词影响，别出现两处一样的提示。
    const empty = ruleFilter === "installed"
      ? "还没有安装规则。可新增自定义规则，或从规则仓库下载。" : "暂无可下载规则。";
    const settingsList = $("#onlineRuleCatalogue");
    const pickerList = $("#pickerRuleList");
    const catalogue = ruleFilter === "installed" ? orderedSources(ruleCatalogue) : ruleCatalogue;
    const settingsRules = catalogue.filter(matching);
    const pickerRules = catalogue.filter(rule =>
      Boolean(rule.installed) === (ruleFilter === "installed"));
    if (!settingsRules.length) settingsList.textContent = query ? "没有匹配的规则。" : empty;
    else settingsList.replaceChildren(...settingsRules.map(buildRuleRow));
    if (!pickerRules.length) pickerList.textContent = empty;
    else pickerList.replaceChildren(...pickerRules.map(buildRuleRow));
  }

  async function manageRule(payload, button, errorBox) {
    if (managing || checkingRules) return false;
    managing = true;
    button.disabled = true;
    setRuleCheckDisabled(true);
    if (errorBox) errorBox.hidden = true;
    else setRuleManagerStatus("", { show: false });
    try {
      const result = await api("/api/playback/rules", {
        method: "POST", body: JSON.stringify(payload), timeoutMs: 24000,
      });
      applyRuleList(result);
      if ($("#onlinePlaybackPicker").open) renderInstalled();
      return true;
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      } else setRuleManagerStatus(error.message);
      return false;
    } finally {
      button.disabled = false;
      managing = false;
      setRuleCheckDisabled(false);
    }
  }

  let editingRule;
  async function openRuleEditor(action, rule = {}) {
    if (managing || checkingRules || $("#onlineRuleEditor").open) return;
    const editor = $("#onlineRuleEditor");
    const custom = action !== "rename";
    const field = $("#onlineRuleConfig");
    try {
      const config = action === "edit" ? (await request("custom-rule", { id: rule.id })).config : null;
      if (editor.open) return;
      editingRule = { id: rule.id, action };
      $("#onlineRuleEditorTitle").textContent = { create: "新增自定义规则", edit: "编辑自定义规则", rename: "重命名规则" }[action];
      $("#onlineRuleCustomFields").hidden = !custom;
      $("#onlineRuleName").parentElement.querySelector('label[for="onlineRuleName"]').hidden = action === "edit";
      $("#onlineRuleName").hidden = action === "edit";
      $("#onlineRuleName").value = action === "rename" ? rule.name : "";
      $("#onlineRuleFile").value = "";
      field.value = config ? JSON.stringify(config, null, 2) : "";
      field.placeholder = '{"name":"片源名称","baseURL":"https://…","searchURL":"…","searchList":"…","searchName":"…","searchResult":"…","chapterRoads":"…","chapterResult":"…"}';
      field.required = custom;
      $("#onlineRuleEditorError").hidden = true;
      editor.showModal();
      (custom ? field : $("#onlineRuleName")).focus();
    } catch (error) {
      setRuleManagerStatus(error.message);
    }
  }

  // 「N 条打不开」可以展开看是哪几条、为什么——不猜，但要说话。
  function skippedReasons(rows) {
    const box = document.createElement("details");
    box.className = "online-source-skipped";
    const summary = document.createElement("summary");
    summary.textContent = `${rows.length} 条链接无法识别`;
    const list = document.createElement("ul");
    for (const row of rows.slice(0, 20)) {
      const item = document.createElement("li");
      item.textContent = `${row.title || "（没有标题）"}：${row.reason || "链接无法识别"}`;
      list.append(item);
    }
    box.append(summary, list);
    return box;
  }

  async function searchRule(rule, titles, { hint, feedback, results, auto }) {
    if (!results.isConnected) return;
    const context = selection;
    const { anime, target } = context;
    const dialog = $("#onlinePlaybackPicker");
    const controller = new AbortController();
    const { signal } = controller;
    sourceSearches.get(rule)?.abort();
    sourceSearches.set(rule, controller);
    const isCurrent = () => !signal.aborted && dialog.open && selection === context && results.isConnected;
    hint.textContent = "检索中…";
    feedback.textContent = "";
    results.replaceChildren();
    let resultCount = 0;
    let latestForSource;

    // 下载模式：拿着搜索结果去读选集，再把选集交给下载对话框（不播放）。
    async function downloadResult(item) {
      if (!isCurrent()) return;
      sourceOpening?.abort();
      const opening = new AbortController();
      sourceOpening = opening;
      latestForSource = opening;
      const openingSignal = AbortSignal.any([signal, opening.signal]);
      hint.textContent = "正在读取选集…";
      feedback.textContent = "";
      try {
        const catalogue = await request("catalogue", { rule, anime: item.id }, openingSignal);
        if (!isCurrent() || openingSignal.aborted || $("#settingsModal").open) return;
        catalogue.title ||= anime.display_name || item.title;
        if (!openDownloadSheet({ animeId: Number(anime.id) || 0, catalogue, context })) return;
        dialog.close();
      } catch (error) {
        if (isCurrent() && !openingSignal.aborted) {
          hint.textContent = PLAYBACK_ERRORS[error?.code]?.short || "无法下载";
          showSourceError(feedback, rule, error, "读取选集超时");
        }
      } finally {
        if (sourceOpening === opening) sourceOpening = null;
      }
    }

    async function playResult(item) {
      if (!isCurrent()) return;
      if (context.mode === "download") return downloadResult(item);
      sourceOpening?.abort();
      const opening = new AbortController();
      sourceOpening = opening;
      latestForSource = opening;
      const openingSignal = AbortSignal.any([signal, opening.signal]);
      const reading = "正在读取选集…";
      feedback.textContent = "";
      hint.textContent = reading;
      try {
        const catalogue = await request("catalogue", { rule, anime: item.id }, openingSignal);
        if (!isCurrent() || openingSignal.aborted || $("#settingsModal").open) return;
        const { source, episode } = matchOnlineEpisode(catalogue, target);
        catalogue.title ||= anime.display_name || item.title;
        lastRule = rule;
        try { localStorage.setItem("handbook:online-rule", rule); }
        catch { /* Playback also works without storage. */ }
        dialog.close();
        play(catalogue, source, episode, anime.id, context, new Set([source.id]));
      } catch (error) {
        if (isCurrent() && !openingSignal.aborted) {
          hint.textContent = PLAYBACK_ERRORS[error?.code]?.short || "无法播放";
          showSourceError(feedback, rule, error, "读取选集超时");
        }
      } finally {
        if (sourceOpening === opening) sourceOpening = null;
        if (isCurrent() && latestForSource === opening && hint.textContent === reading) {
          hint.textContent = `${resultCount} 个结果`;
        }
      }
    }

    try {
      const matches = new Map();
      const names = new Set(titles.map(normalizeTitle));
      const isExact = item => [item.title, item.original, ...(item.aliases || [])]
        .some(name => name && names.has(normalizeTitle(name)));
      for (const title of titles) {
        let result;
        try {
          result = await request("search", { rule, title }, signal);
        } catch (error) {
          if (!isCurrent()) return;
          if (!matches.size) throw error;
          feedback.textContent = "其他番名检索失败，已保留先前的结果。";
          break;
        }
        if (!isCurrent()) return;
        for (const item of result.items) {
          // 打不开的结果按标题区分，别让几条 javascript: 链接在 Map 里互相覆盖。
          matches.set(item.playable === false ? `bad|${item.title}` : item.id, item);
        }
        if ([...matches.values()].filter(item => item.playable !== false && isExact(item)).length === 1) break;
      }
      const rows = [...matches.values()];
      const playableRows = rows.filter(item => item.playable !== false);
      const brokenRows = rows.filter(item => item.playable === false);
      resultCount = playableRows.length;
      const skippedNote = brokenRows.length ? ` · ${brokenRows.length} 条打不开` : "";
      hint.textContent = rows.length ? `${playableRows.length} 个结果${skippedNote}` : "无结果";
      // 说明放在结果前面：结果一多，放最后就要滚半天才看到。
      if (brokenRows.length) results.append(skippedReasons(brokenRows));
      for (const item of rows) {
        const button = document.createElement("button");
        button.type = "button";
        if (item.playable === false) {
          // 站点上有这一条，但链接不可用：显示出来、点不了，理由放在悬停里。
          button.disabled = true;
          button.textContent = `${item.title}（打不开）`;
          button.title = item.reason || "这一条在站点上的链接无法识别";
          button.dataset.state = "unplayable";
        } else {
          button.textContent = item.title;
          button.addEventListener("click", () => playResult(item), { signal });
        }
        results.append(button);
      }
      const exact = playableRows.filter(isExact);
      if (auto && exact.length === 1) return () => playResult(exact[0]);
    } catch (error) {
      if (isCurrent()) {
        hint.textContent = PLAYBACK_ERRORS[error?.code]?.short || "检索失败";
        showSourceError(feedback, rule, error, "检索超时");
      }
    }
  }

  // 关闭播放器后原路返回：重新打开来源面板，并直接展开刚播过的那条规则。
  function resumePicker() {
    const target = returnPicker;
    returnPicker = null;
    if (target?.rule === "app-media") {
      openAppMedia(target.anime, target.number, target.preferred);
      return true;
    }
    if (!target?.anime) return false;
    openAnime(target.anime, `0:${target.number}`, null, {
      choose: true, focusRule: target.rule || "",
    });
    return true;
  }

  async function openAnime(anime, key, _button, { choose = false, mode = "play", focusRule = "", scene = null } = {}) {
    let target;
    try { target = mainPlaybackEpisode(anime, key, { download: mode === "download" }); }
    catch (error) { toast(error.message, "error"); return; }
    abortLookup();
    clearSourceSearches();
    const context = { anime, target, mode, scene };
    selection = context;
    const dialog = $("#onlinePlaybackPicker");
    const status = $("#onlineRuleStatus");
    // 同一个面板两种用途：播还是下。标题写清楚，免得用户以为点错了。
    if ($("#pickerAppMedia")) $("#pickerAppMedia").hidden = mode === "download";
    $("#onlinePlaybackPickerTitle").textContent = mode === "download" ? "从网站下载" : "播放来源";
    $("#onlineSourceAnime").textContent = `${anime.display_name || anime.name_cn || anime.name} · ${mode === "download" ? "选集下载" : `第 ${target.number} 集`}`;
    $("#onlinePlaybackResults").replaceChildren();
    const all = $("#sourceSearchAll");
    if (all) all.disabled = true;
    status.textContent = "正在读取已安装来源…";
    if (!dialog.open) {
      dialog.showModal();
    } else {
      // 面板已经在下面一层（例如关闭播放器时被恢复、上面还压着别的弹窗）：
      // 重开一次，才能保证它出现在最上层、点得到。
      dialog.close();
      dialog.showModal();
    }
    try {
      const result = await request("rules", {});
      if (!dialog.open || selection !== context) return;
      installed = result.items;
      defaultRule = result.default_rule || "";
      renderInstalled({ autoPlay: !choose && mode !== "download", focusRule, useScope: !focusRule });
    } catch (error) {
      if (dialog.open && selection === context) status.textContent = error.message;
    }
  }

  function openAppMedia(anime, number, preferred = "") {
    clearSourceSearches();
    $("#onlinePlaybackPicker").close();
    const title = anime.display_name || anime.name_cn || anime.name;
    const dialog = document.createElement("dialog");
    dialog.className = "follow-dialog app-media";
    dialog.innerHTML = `<header><strong>应用片源</strong><button class="pc-btn pc-text" aria-label="关闭">×</button></header>
      <b></b>
      <nav><button>投屏接管</button><button>窗口画面</button><button>视频直链</button><button>本地视频</button></nav>
      <section><strong>青空次元 · 动漫共和国</strong>
        <p>先开启接收，再到同一台电脑的软件中播放本集。点「投屏」，选择「动漫手账 · 本机」。接通后由手账播放，可用弹幕和超分。</p></section>
      <section hidden><strong>次元城动漫 · 也适用于其他窗口</strong>
        <p>从片头开始播放，再选软件窗口。声音、暂停和快进由原软件控制，弹幕按共享开始时间计时，跳转后需手动校准。请勿最小化原窗口。</p></section>
      <section hidden><input type="url" aria-label="视频直链" placeholder="https://…  MP4 / HLS / WebM">
        <p>粘贴软件提供的可访问视频地址。分享页、需要登录或受保护的视频不适用。</p></section>
      <section hidden><input type="file" accept="video/*,.mkv,.m4v"></section>
      <footer><label>本篇第 <input type="number" min="1" step="1" required> 集</label><button class="primary-button"></button></footer>
      <output role="status"></output>`;
    document.body.append(dialog);
    dialog.querySelector("b").textContent = title;
    dialog.querySelector("header button").onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    const [link, file, ep] = dialog.querySelectorAll("input");
    const error = dialog.querySelector("output");
    const tabs = dialog.querySelectorAll("nav button");
    const panels = dialog.querySelectorAll("section");
    const start = dialog.querySelector("footer button");
    ep.value = number || 1;
    const modes = ["cast","window","url","file"];
    let mode;
    tabs.forEach((button, index) => button.onclick = () => {
      mode = modes[index];
      panels.forEach((panel,i) => { panel.hidden = index !== i; });
      tabs.forEach((tab,i) => tab.setAttribute("aria-pressed", String(index === i)));
      start.textContent = ["开启接收","选择窗口","播放直链","播放文件"][index];
      error.textContent = "";
    });
    tabs[Math.max(0, modes.indexOf(preferred))].click();
    dialog.showModal();

    function begin(n, data) {
      const episode = {number:n, ...data};
      const source = {id:mode,name:tabs[modes.indexOf(mode)].textContent,episodes:[episode]};
      const catalogue = {appMedia:true,rule:"app-media",ruleName:"应用片源",title,id:String(anime.id),sources:[source]};
      dialog.close();
      play(catalogue,source,episode,anime.id,{anime,target:{first:1,number:n}});
      return current;
    }
    start.onclick = async () => {
      if (!ep.reportValidity()) return;
      const n = Number(ep.value);
      error.textContent = "";
      tabs.forEach(tab => { tab.disabled = true; });
      start.disabled = ep.disabled = true;
      try {
        if (mode === "cast") return await receive(n);
        if (mode === "window") {
          if (!navigator.mediaDevices?.getDisplayMedia) throw Error("请在本机 Edge 或 Chrome 中打开手账");
          const stream = await navigator.mediaDevices.getDisplayMedia({
            video:{displaySurface:"window"}, audio:false, selfBrowserSurface:"exclude", monitorTypeSurfaces:"exclude"
          });
          const track = stream.getVideoTracks()[0];
          if (!dialog.open || track?.getSettings().displaySurface !== "window") {
            stream.getTracks().forEach(t => t.stop());
            throw Error("请只选择动漫软件的窗口");
          }
          begin(n,{id:"window-"+n,stream});
          return;
        }
        const local = file.files[0];
        let url;
        if (mode === "file") {
          if (!local) throw Error("请选择视频文件");
        } else {
          try {
            url = new URL(link.value.trim());
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error();
          } catch { throw Error("请填写有效的 HTTP 或 HTTPS 视频直链"); }
        }
        const key = url ? url.origin + url.pathname : [local.name,local.size,local.lastModified].join("|");
        const id = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))).slice(0,12)
          .map(x=>x.toString(16).padStart(2,"0")).join("");
        if (dialog.open) begin(n,{id,file:url ? null : local,url:url?.href,format:"file"});
      } catch (e) {
        if (dialog.open) error.textContent = e.name === "NotAllowedError" ? "未授权共享窗口" : e.message;
      } finally {
        start.disabled = ep.disabled = false;
        tabs.forEach(tab => { tab.disabled = false; });
      }
    };

    async function receive(n) {
      const send = body => api("/api/app-media/cast", {method:"POST", timeoutMs:5000, body:JSON.stringify(body)});
      let token, session;
      const video = $("#offlineVideo");
      try {
        ({token} = await send({start:true}));
        error.textContent = "等待投屏 · 请在软件里选择「动漫手账 · 本机」，90 秒后超时";
        const deadline = Date.now() + 90000;
        const active = () => session ? session === current && !session.controller.signal.aborted : dialog.open && Date.now() < deadline;
        while (active()) {
          const {commands} = await send({token, playing:!!session && !video.paused && !video.ended && video.readyState >= 2,
            position:session ? video.currentTime : 0, duration:session ? video.duration : 0});
          if (!active()) break;
          for (const [cmd,arg] of commands) {
            if (cmd === "play" && !session) {
              session = begin(n,{id:"cast-"+n,url:arg});
            } else if (session && cmd === "pause") video.pause();
            else if (session && cmd === "play") video.play().catch(()=>{});
            else if (session && cmd === "seek") {
              const seek = () => { video.currentTime = arg; };
              if (video.readyState) seek();
              else video.addEventListener("loadedmetadata", seek, {once:true,signal:session.controller.signal});
            } else if (cmd === "stop") {
              if (session) closeOfflinePlayer({reopenPicker:false});
              return;
            }
          }
          await new Promise(resolve=>setTimeout(resolve,session?.ready ? 750 : 280));
        }
        error.textContent = "未收到投屏，请检查防火墙或改用窗口画面。";
      } catch(e) {
        if (dialog.open) error.textContent = e.message;
        else if (session === current) toast(e.message, "error");
      } finally {
        if (token) send({token,close:true}).catch(()=>{});
      }
    }
  }
  async function resume(entry) {
    if (entry.rule === "app-media") {
      const anime = state.animes.find(row => row.id === entry.animeId);
      if (!anime) throw new Error("请从番剧详情重新打开应用片源");
      return openAppMedia(anime, Number(/第 (\d+) 集/.exec(entry.episode)?.[1]) || 1,
        entry.sourceId);
    }
    const rule = entry.rule || "xfdmnext";
    const catalogue = await request("catalogue", { rule, anime: entry.providerId });
    const source = catalogue.sources.find(line => line.id === entry.sourceId && line.episodes.some(item => item.id === entry.episodeId))
      || catalogue.sources.find(line => line.episodes.some(item => item.id === entry.episodeId));
    const episode = source?.episodes.find(item => item.id === entry.episodeId);
    if (!episode) throw new Error("这集已不在原片源，请从番剧详情重新搜索。");
    if (episode.playable === false) {
      const error = new Error(`这一集：${episode.reason || "链接无法识别"}`);
      error.code = "episode_unplayable";
      throw error;
    }
    if (!$("#jumpHistoryModal").open) return;
    catalogue.title ||= entry.animeTitle;
    const anime = state.animes.find(item => item.id === entry.animeId);
    const context = anime && onlineLocalEpisodeNumber(episode, source)
      ? { anime, target: mainPlaybackEpisode(anime, "", { providerEpisode: episode, source }) }
      : null;
    return play(catalogue, source, episode, entry.animeId, context);
  }

  function show(url = "") {
    const dialog = $("#onlinePlaybackDialog");
    if (dialog.open) return;
    $("#onlinePlaybackUrl").value = url;
    $("#onlinePlaybackStatus").textContent = "";
    dialog.showModal();
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (window.handbookOnline) return;
    $("#detailOnlinePlay")?.classList.remove("hidden");
    $("#detailOnlinePlay")?.addEventListener("click", event => {
      playDetailEpisode("", event.currentTarget);
    });
    $("#openAppMedia")?.addEventListener("click", () => {
      if ($("#modernDetailMenu")) $("#modernDetailMenu").open = false;
      const anime = state.progressAnime;
      if (anime) openAppMedia(anime, mainPlaybackEpisode(anime, "", {download:true}).number);
    });
    $("#pickerAppMedia")?.addEventListener("click", () => {
      if (selection) openAppMedia(selection.anime, selection.target.number);
    });
    // 详情页「⋯ → 从网站下载」：先选站点/线路，再选集，最后批量入队。
    $("#openSiteDownload")?.addEventListener("click", event => {
      const menu = $("#modernDetailMenu");
      if (menu) menu.open = false;
      const anime = state.progressAnime;
      if (!anime) {
        toast("先打开一部番剧的详情，再选择下载来源。", "error");
        return;
      }
      openAnime(anime, "", event.currentTarget, { choose: true, mode: "download" });
    });
    $("#closeOnlinePlaybackPicker")?.addEventListener("click", () => $("#onlinePlaybackPicker").close());
    $("#onlinePlaybackPicker").addEventListener("close", () => {
      if (!$("#onlinePlaybackPicker").open) clearSourceSearches();
    });
    const ruleEditor = $("#onlineRuleEditor");
    $("#onlineRuleAddCustom").addEventListener("click", () => openRuleEditor("create"));
    $("#onlineRuleEditorCancel").addEventListener("click", () => { if (!managing) ruleEditor.close(); });
    ruleEditor.addEventListener("cancel", event => { if (managing) event.preventDefault(); });
    $("#onlineRuleFile").addEventListener("change", async event => {
      const file = event.target.files[0];
      if (!file) return;
      const errorBox = $("#onlineRuleEditorError");
      try {
        if (file.size > 128 * 1024) throw new Error("规则 JSON 不能超过 128 KB");
        $("#onlineRuleConfig").value = await file.text();
        errorBox.hidden = true;
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      }
    });
    ruleEditor.querySelector("form").addEventListener("submit", async event => {
      event.preventDefault();
      if (await manageRule({
        ...editingRule, name: $("#onlineRuleName").value,
        ...(editingRule.action !== "rename" && { config: $("#onlineRuleConfig").value }),
      }, event.submitter, $("#onlineRuleEditorError"))) ruleEditor.close();
    });
    $("#onlineDefaultRule").addEventListener("change", async event => {
      const select = event.target;
      if (!await manageRule({ id: select.value, action: "default" }, select)) select.value = defaultRule === "manual" ? "" : defaultRule;
    });
    $("#onlineRuleFilter").addEventListener("input", renderRuleCatalogue);
    for (const button of $$("[data-rule-filter]")) {
      button.addEventListener("click", () => {
        ruleFilter = button.dataset.ruleFilter;
        renderRuleCatalogue();
        if (ruleFilter === "catalogue") refreshRuleCatalogue({ remote: true });
      });
    }
    $("#openPlaybackRuleSettings").addEventListener("click", () => openHandbookSettings("playback", "#playbackRulesHeading"));
    $("#managePlayerRules").addEventListener("click", async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      openHandbookSettings("playback", "#playbackRulesHeading");
    });
    // 来源面板里的内联规则管理：展开/收起操作区，不用进设置页。
    $("#pickerRuleToggle").addEventListener("click", () => {
      const panel = $("#pickerRuleManager");
      const show = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !show);
      $("#pickerRuleToggle").setAttribute("aria-expanded", String(show));
      $(".picker-rule-caret", $("#pickerRuleToggle")).textContent = show ? "▴" : "▾";
      if (show) {
        // 每次展开都从「已安装」看起：删除/更新是这里的主用途，别沿用上次在
        // 设置页留下的仓库筛选。
        ruleFilter = "installed";
        refreshRuleCatalogue();
      }
    });
    $("#pickerRuleAddCustom").addEventListener("click", () => openRuleEditor("create"));
    for (const button of $$("[data-rule-check]")) {
      button.addEventListener("click", () => refreshRuleCatalogue({ fresh: true }));
    }
    $("#onlinePlayerDownload").addEventListener("click", () => openDownloadSheet());
    $("#episodeDownloadSource").addEventListener("change", event => {
      const numbers = new Set([...downloadSheet.selected].map(i => downloadSheet.rows[i].number));
      chooseDownloadLine(event.target.selectedIndex, numbers);
    });
    $("#episodeDownloadForm").addEventListener("submit", submitDownloadSheet);
    $("#episodeDownloadClose").addEventListener("click", () => $("#episodeDownloadSheet").close());
    $("#episodeDownloadCancel").addEventListener("click", () => $("#episodeDownloadSheet").close());
    $("#episodeDownloadSelectAll").addEventListener("click", () => {
      const usable = downloadSheet.rows
        .map((row, index) => (selectable(row) ? index : -1))
        .filter((index) => index >= 0);
      const all = usable.length > 0 && downloadSheet.selected.size === usable.length;
      downloadSheet.selected = all ? new Set() : new Set(usable);
      renderDownloadSheet();
    });
    $("#episodeDownloadList").addEventListener("change", (event) => {
      const input = event.target.closest("input[data-pick]");
      if (!input) return;
      const index = Number(input.dataset.pick);
      if (input.checked) downloadSheet.selected.add(index); else downloadSheet.selected.delete(index);
      updateDownloadSheet();
    });
    $("#onlinePlayerRule").addEventListener("click", () => {
      const context = current?.context;
      if (!context) return;
      const episodeNumber = onlineLocalEpisodeNumber(current.episode, current.source, context.target.first)
        || context.target.number;
      // 下面会自己把来源面板打开，关闭播放器时别再多开一次。
      closeOfflinePlayer({ reopenPicker: false });
      openAnime(context.anime, `0:${episodeNumber}`, null, { choose: true });
    });
    $("#onlinePlaybackForm").addEventListener("submit", event => {
      event.preventDefault();
      open($("#onlinePlaybackUrl").value.trim());
    });
    $("#onlinePlaybackSample").addEventListener("click", () => {
      $("#onlinePlaybackUrl").value = samplePlaybackLink();
      open(samplePlaybackLink());
    });
    $("#onlinePlaybackClose").addEventListener("click", () => $("#onlinePlaybackDialog").close());
    $("#onlinePlaybackDialog").addEventListener("close", () => {
      if (current || $("#onlinePlaybackDialog").open) return;
      abortLookup();
      $("#onlinePlaybackSubmit").disabled = false;
    });
    $("#onlinePlayerSource").addEventListener("change", event => {
      if (!current) return;
      const { catalogue, episode, animeId } = current;
      const source = catalogue.sources.find(line => line.id === Number(event.target.value));
      if (!source) return;
      const first = current.context?.target.first || 1;
      const number = onlineLocalEpisodeNumber(episode, current.source, first);
      const wanted = onlineLineStartsAtOne(source) ? number - first + 1 : number;
      const match = episode.number && source.episodes.find(item => Number(item.number) === wanted);
      if (match && match.playable !== false) play(catalogue, source, match, animeId);
      else {
        event.target.value = String(current.source.id);
        toast(match
          ? `这条线路的这一集在站点上打不开：${match.reason || "链接无法识别"}。`
          : "这条线路没有当前这一集。", "error");
      }
    });
    const video = $("#offlineVideo");
    ["pause", "ended"].forEach(type => video.addEventListener(type, saveResume));
    let lastSaved = 0;
    video.addEventListener("timeupdate", () => {
      if (!current?.ready || Date.now() - lastSaved < 5000) return;
      lastSaved = Date.now();
      saveResume();
    });
    window.addEventListener("pagehide", saveResume);
    const url = new URL(location.href);
    if (url.searchParams.has("xifan")) {
      show(url.searchParams.get("xifan") || samplePlaybackLink());
      url.searchParams.delete("xifan");
      history.replaceState(history.state, "", url);
    }
  });

  return {
    get current() { return current; },
    open, openAnime, resume, close, selectEpisode, resumePicker,
    loadRuleCatalogue() {
      if (!managing) return refreshRuleCatalogue();
    },
  };
})();
