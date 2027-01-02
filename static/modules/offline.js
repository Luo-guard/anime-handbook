// 媒体库面板：搜蜜柑 → 交给 qBittorrent → 本地文件播放。
// 依赖 core.js 的 state/$/$$/escapeHtml/toast 与 network.js 的 api()。
const offlineView = {
  animeId: 0,
  animeName: "",
  // 「找资源」当前搜索的是哪一部番。animeId/animeName 会被详情页刷新下载标记、
  // 本地文件缓存等路径改写，不能用来判断搜索框该不该换番名。
  searchAnimeId: 0,
  searchAnimeName: "",
  items: [],
  group: "",
  local: { files: [], jobs: [] },
  // 请求版本号：慢响应（尤其是 3 秒轮询撞上换番）不能把新番的界面覆盖成旧数据。
  localToken: 0,
  searchToken: 0,
  retryLimit: 5,
  playing: null,
  playingAnimeId: null,
  resumeTimer: 0,
  subtitle: null,
  subtitleToken: 0,
  jassubPromise: null,
  subtitleBoot: null,
  // 打开播放器前收起的模态弹窗 id，关掉播放器后原样恢复。
  returnDialogs: [],
  // 「我的库」视图：全库聚合数据 + 筛选状态；libraryMode=false 表示正在看某个番的文件列表。
  library: { items: [], disk: null, filter: "all", query: "", token: 0, loaded: false },
  libraryMode: true,
  // 详情页「我的库」按钮置位：本地文件标签强制进总览（否则默认进当前番）。
};

// 搜索面板里的搜索、下载、订阅都该关联「搜索框对应的那部番」，
// 而不是可能被详情页缓存刷新改写的 offlineView.animeId。
function offlineSearchTargetId() {
  return Number(offlineView.searchAnimeId) || Number(offlineView.animeId) || 0;
}

function offlineStatus(target, text, isError = false) {
  const node = $(target);
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("is-error", Boolean(isError));
}

// 集数标识的第一段是收藏里的类型：0 本篇、1 特别篇、2 OP、3 ED…
const OFFLINE_TYPE_LABELS = { 1: "特别篇", 2: "OP", 3: "ED", 4: "预告", 5: "MAD", 6: "其它" };

function episodeLabelOf(key) {
  const parts = String(key || "").split(":");
  // 只认「类型:集数」两段纯数字；收藏里还有 bgm:123 这类标识，原样显示。
  if (parts.length !== 2 || !/^\d+$/.test(parts[0])) return String(key || "");
  const number = Number(parts[1]);
  if (!Number.isFinite(number) || number <= 0) return String(key || "");
  const prefix = OFFLINE_TYPE_LABELS[Number(parts[0])];
  const padded = String(number).padStart(2, "0");
  return prefix ? `${prefix} ${padded}` : `第 ${padded} 集`;
}

function storedPlaybackEpisodeName(anime, key) {
  const canonical = episodeStorageKey(key, anime);
  const number = Number(canonical.split(":")[1]);
  const episode = anime?.episodes?.find(item => episodeStorageKey(item.key, anime) === canonical);
  return storedEpisodeName(episode, number);
}

function pcLocalEpisodeLabel(key) {
  const label = episodeLabelOf(key);
  const anime = state.animes.find(item => item.id === offlineView.playingAnimeId);
  const name = storedPlaybackEpisodeName(anime, key);
  return name ? `${label} · ${name}` : label;
}

function formatOfflineSize(text) {
  return String(text || "未知大小");
}

function openOffline() {
  const anime = state.progressAnime || {};
  const animeId = Number(anime.id || 0);
  const name = anime.display_name || anime.name_cn || anime.name || "";
  // 换了一部番就要把上一部的关键词、结果、字幕组筛选和本地文件缓存全部换掉。
  // 只在「搜索框为空」时填名字会留着旧番的词，用户得手动清空重搜。
  // 注意：判断依据是「上次搜索的是哪部番」，不是 animeId —— 详情页刷新下载标记时
  // 会先把 animeId 指到新番，用它会误判成没换番，搜索框就停在上一部。
  const switched = offlineView.searchAnimeId !== animeId || offlineView.searchAnimeName !== name;
  if (switched) {
    offlineView.searchAnimeId = animeId;
    offlineView.searchAnimeName = name;
  }
  offlineView.animeId = animeId;
  offlineView.animeName = name;
  $("#offlineHeading").textContent = "媒体库";
  $("#offlineTarget").textContent = name || "";
  $("#offlineTarget").classList.toggle("hidden", !name);
  // 同一个番再次打开也要补填：搜索框可能被清空过，再点「找资源」
  // 看到的却是「先输入关键词」，会以为是没带上番名。
  if (switched || !$("#offlineQuery").value.trim()) {
    if (name) $("#offlineQuery").value = name;
    offlineView.items = [];
    offlineView.group = "";
    offlineView.local = { files: [], jobs: [] };
    $("#offlineGroups").innerHTML = "";
    renderOfflineList();
    renderOfflineLocal();
  }
  offlineStatus("#offlineStatus", "");
  offlineStatus("#offlineLocalStatus", "");
  const dialog = $("#offlineModal");
  if (!dialog.open) dialog.showModal();
  switchOfflineTab("search");
  refreshOfflineLocal();
  setOfflinePolling(true);
  warmSubtitleRenderer();
  // 换番必搜；同一部番里用户手动改过的关键词保留，只在结果为空时补搜一次。
  if (name && (switched || !offlineView.items.length)) runOfflineSearch();
}

function switchOfflineTab(tab) {
  $$(".offline-tab").forEach((button) => {
    const active = button.dataset.offlineTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  $("#offlineSearchPanel").classList.toggle("hidden", tab !== "search");
  $("#offlineLocalPanel").classList.toggle("hidden", tab !== "local");
  if (tab === "local") {
    if (offlineView.libraryMode === false) {
      showLibraryChrome(false);
    } else if (offlineView.animeId) {
      // 从详情页进来：默认直接看这一番的本地文件。
      openAnimeLocalView(offlineView.animeId, offlineView.animeName);
    } else {
      openLibraryView();
    }
  }
}

async function runOfflineSearch() {
  const query = $("#offlineQuery").value.trim();
  if (!query) {
    offlineStatus("#offlineStatus", "先输入关键词", true);
    return;
  }
  const button = $("#offlineSearchButton");
  const animeId = offlineSearchTargetId();
  const token = (offlineView.searchToken += 1);
  button.disabled = true;
  offlineStatus("#offlineStatus", "正在搜索蜜柑…");
  try {
    const data = await api(
      `/api/offline/search?q=${encodeURIComponent(query)}&anime_id=${animeId}&limit=60`,
    );
    // 搜完之前换了番或又搜了一次：旧结果不能覆盖当前的列表。
    if (token !== offlineView.searchToken || animeId !== offlineSearchTargetId()) return;
    offlineView.items = data.items || [];
    offlineView.group = "";
    renderOfflineGroups();
    renderOfflineList();
    const host = String(data.host || "").replace(/^https?:\/\//, "");
    offlineStatus(
      "#offlineStatus",
      `在 ${host} 找到 ${offlineView.items.length} 条${data.truncated ? "（蜜柑单次最多 100 条）" : ""}`,
    );
  } catch (error) {
    if (token !== offlineView.searchToken || animeId !== offlineSearchTargetId()) return;
    offlineView.items = [];
    renderOfflineList();
    offlineStatus("#offlineStatus", error.message || "搜索失败", true);
  } finally {
    button.disabled = false;
  }
}

// 标题开头的 [字幕组] 与下面单独显示的字幕组重复，去掉再显示。
function cleanTorrentTitle(title) {
  return String(title || "").replace(/^\s*[\[【][^\]】]{1,40}[\]】]\s*/, "");
}

function renderOfflineGroups() {
  const host = $("#offlineGroups");
  const groups = [...new Set(offlineView.items.map((item) => item.group).filter(Boolean))];
  if (!groups.length) {
    host.innerHTML = "";
    return;
  }
  const chips = [
    `<button type="button" class="offline-chip${offlineView.group ? "" : " active"}" data-group="">全部</button>`,
    ...groups.map(
      (group) =>
        `<button type="button" class="offline-chip${offlineView.group === group ? " active" : ""}" data-group="${escapeHtml(group)}">${escapeHtml(group)}</button>`,
    ),
  ];
  host.innerHTML = chips.join("");
}

function offlineVisibleItems() {
  return offlineView.group
    ? offlineView.items.filter((item) => item.group === offlineView.group)
    : offlineView.items;
}

function renderOfflineList() {
  const host = $("#offlineList");
  const items = offlineVisibleItems();
  if (!items.length) {
    host.innerHTML = `<p class="offline-empty">没有结果。换个关键词试试，蜜柑按标题搜索，不支持拼音。</p>`;
    return;
  }
  host.innerHTML = items
    .map((item, index) => {
      const tags = [
        item.resolution,
        item.codec,
        item.bit_depth,
        item.subtitles,
        item.batch ? "合集" : "",
      ]
        .filter(Boolean)
        .map((text) => `<span class="offline-tag">${escapeHtml(text)}</span>`)
        .join("");
      return `
        <article class="offline-row" data-index="${index}">
          <div class="offline-row-main">
            <p class="offline-row-title" title="${escapeHtml(item.title)}">${escapeHtml(cleanTorrentTitle(item.title))}</p>
            <p class="offline-row-meta">
              <span class="offline-group">${escapeHtml(item.group || "未标注字幕组")}</span>
              ${tags}
              <span class="offline-size">${escapeHtml(formatOfflineSize(item.size_text))}</span>
              <span class="offline-date">${escapeHtml(String(item.published_at || "").slice(0, 10))}</span>
            </p>
          </div>
          <div class="offline-row-actions">
            <button type="button" class="offline-subscribe" data-subscribe="${index}" title="记下这个字幕组；到 设置 → 媒体库 → 订阅 开启「自动下载订阅的新集」后，有新集才会自动下载">订阅</button>
            <button type="button" class="offline-download" data-index="${index}">下载</button>
          </div>
        </article>`;
    })
    .join("");
}

async function startOfflineDownload(index) {
  const item = offlineVisibleItems()[index];
  if (!item) return;
  const button = $(`#offlineList .offline-download[data-index="${index}"]`);
  if (button?.disabled) return;
  let submitted = false;
  if (button) {
    button.disabled = true;
    button.textContent = "提交中…";
  }
  try {
    // 和媒体库那边一致：先挑文件再下，避免整包几十 GB 全进磁盘
    submitted = await pickTorrentFiles(item.torrent_url, {
      animeId: offlineSearchTargetId(),
      title: item.title,
      group: item.group || "",
      resolution: item.resolution || "",
      codec: item.codec || "",
    });
    if (!submitted) return;
    toast("已交给 qBittorrent");
    if (button) button.textContent = "已提交";
    refreshOfflineLocal();
  } catch (error) {
    toast(error.message || "提交失败", "error");
  } finally {
    if (!submitted && button) {
      button.disabled = false;
      button.textContent = "下载";
    }
  }
}

async function refreshOfflineLocal() {
  if (!offlineView.animeId) return;
  const animeId = Number(offlineView.animeId);
  const token = (offlineView.localToken += 1);
  try {
    const data = await api(`/api/offline/state?anime_id=${animeId}`);
    // 期间换了番、或又发了一次新的请求：这次的结果已经过期，直接丢弃。
    if (token !== offlineView.localToken || animeId !== Number(offlineView.animeId)) return;
    offlineView.local = { files: data.files || [], jobs: data.jobs || [] };
    if (data.archive_retry_limit) offlineView.retryLimit = Number(data.archive_retry_limit);
    renderOfflineLocal();
    // 下载/归档完成后立刻把「已下载」角标刷到集数格子上，不用等重开详情。
    if (typeof syncEpisodeDownloadMarks === "function") syncEpisodeDownloadMarks(animeId, data);
  } catch (error) {
    if (token !== offlineView.localToken || animeId !== Number(offlineView.animeId)) return;
    offlineStatus("#offlineLocalStatus", error.message || "读取本地文件失败", true);
  }
}

// ===== 我的库：全库番组卡片（数据来自 /api/offline/library，纯读） =====

function showLibraryChrome(inLibrary) {
  $("#offlineLibraryView")?.classList.toggle("hidden", !inLibrary);
  $("#offlineAnimeView")?.classList.toggle("hidden", inLibrary);
}

async function openLibraryView() {
  offlineView.libraryMode = true;
  showLibraryChrome(true);
  $("#offlineLibraryBack")?.classList.add("hidden");
  await loadLibrary();
}

// 从媒体库点进某个番：复用现有的单番文件列表（播放/删除/任务全都在）。
async function openAnimeLocalView(animeId, name) {
  offlineView.libraryMode = false;
  showLibraryChrome(false);
  $("#offlineLibraryBack")?.classList.remove("hidden");
  offlineView.animeId = Number(animeId) || 0;
  offlineView.animeName = String(name || "");
  $("#offlineTarget").textContent = offlineView.animeName;
  $("#offlineTarget").classList.toggle("hidden", !offlineView.animeName);
  $("#offlineQuery").value = $("#offlineQuery").value.trim() ? $("#offlineQuery").value : offlineView.animeName;
  await refreshOfflineLocal();
}

async function loadLibrary({ silent = false } = {}) {
  const token = ++offlineView.library.token;
  // 轮询刷新用 silent：每 3 秒闪一次「加载中」会让人以为一直在转圈。
  if (!silent) offlineStatus("#offlineLocalStatus", "媒体库加载中…");
  try {
    const data = await api("/api/offline/library");
    if (token !== offlineView.library.token) return;
    offlineView.library.items = data.items || [];
    offlineView.library.disk = data.disk || null;
    offlineView.library.loaded = true;
    offlineStatus("#offlineLocalStatus", "");
    renderLibrary();
  } catch (error) {
    if (token === offlineView.library.token) {
      offlineStatus("#offlineLocalStatus", `媒体库加载失败：${error.message || error}`, true);
    }
  }
}

function libraryFiltered() {
  const { items, filter, query } = offlineView.library;
  const q = query.trim().toLowerCase();
  return items.filter((item) =>
    (filter === "all" || String(item.collection_type) === filter)
    && (!q || item.name.toLowerCase().includes(q)));
}

function renderLibrary() {
  const grid = $("#offlineLibraryGrid");
  if (!grid) return;
  const visible = libraryFiltered();
  grid.innerHTML = visible.length
    ? visible.map(libraryCard).join("")
    : '<p class="offline-empty">没有匹配的番：换个筛选或关键词，或者先用「找资源」下载几集</p>';
  const disk = offlineView.library.disk;
  const diskNode = $("#offlineLibraryDisk");
  if (diskNode) {
    diskNode.textContent = disk && disk.total_gb
      ? `媒体库目录 ${disk.media_root} · 剩余 ${disk.free_gb} GB / 共 ${disk.total_gb} GB`
      : "";
    diskNode.classList.toggle("hidden", !diskNode.textContent);
  }
}

// 由后台心跳调度重试，页面只负责显示剩余时间。
if (window.customElements && !customElements.get("offline-retry-time")) customElements.define("offline-retry-time", class extends HTMLElement {
  connectedCallback() {
    const tick = () => {
      const t = Math.ceil(Number(this.dataset.until) - Date.now() / 1000);
      this.textContent = t > 0 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")} 后重试` : "等待调度";
      if (t > 0) this.timer = setTimeout(tick, 1000);
    };
    tick();
  }
  disconnectedCallback() { clearTimeout(this.timer); }
});

function retryClock(until) {
  return `<offline-retry-time data-until="${Number(until)}"></offline-retry-time>`;
}

function failureSummary(episodes, tasks) {
  return [episodes && `${episodes} 集失败`, tasks && `${tasks} 个任务失败`].filter(Boolean).join(" · ");
}

function libraryCard(item) {
  const total = Math.max(item.episode_count || 0, item.file_count, 1);
  const downloadPct = Math.min(100, Math.round((item.file_count / total) * 100));
  const watchedPct = Math.min(100, Math.round((item.watched_count / total) * 100));
  const activeCount = Number(item.active_count || 0);
  const activePct = Math.max(0, Math.min(100, Math.round(Number(item.active_progress || 0))));
  const failedCount = Number(item.failed_count || 0);
  // 下载动态一行：正在下载 / 失败（红字）；没有动态就不出这一行
  const downloadBits = [];
  const queued = Number(item.queued_count || 0);
  const processing = Number(item.processing_count || 0);
  const running = activeCount - queued - processing;
  if (running > 0) downloadBits.push(`正在下载 ${running} 集`);
  const waiting = Number(item.waiting_count || 0);
  if (queued > waiting) downloadBits.push(`${queued - waiting} 集排队中`);
  if (waiting) downloadBits.push(`${waiting} 集限流 · ${retryClock(item.retry_at)}`);
  if (processing) downloadBits.push(`${processing} 个任务整理中`);
  const failedTasks = Number(item.failed_tasks || 0);
  if (failedCount) downloadBits.push(`<span class="library-failed" title="点开详情查看原因和处理方式">${failureSummary(failedCount - failedTasks, failedTasks)}</span>`);
  const size = item.size_bytes
    ? (item.size_bytes >= (1 << 30)
      ? `${(item.size_bytes / (1 << 30)).toFixed(1)} GB`
      : `${Math.max(1, Math.round(item.size_bytes / (1 << 20)))} MB`)
    : "";
  const category = CATEGORIES.find((entry) => entry.id === item.collection_type);
  const resume = item.continue_resume_ms;
  const minutes = Math.floor(resume / 60000);
  const seconds = String(Math.floor((resume % 60000) / 1000)).padStart(2, "0");
  const continueLabel = `${episodeLabelOf(item.continue_episode_key)}${resume > 0 ? ` · 看到 ${minutes}:${seconds}` : " · 从头看"}`;
  return `
    <article class="library-card" data-anime="${item.anime_id}" data-name="${escapeHtml(item.name)}" role="button" tabindex="0" aria-label="打开《${escapeHtml(item.name)}》的本地文件">
      <div class="library-cover">
        <img src="/api/covers/${item.anime_id}" loading="lazy" alt="" onerror="this.style.visibility='hidden'" />
        ${category ? `<span class="library-badge">${escapeHtml(category.name)}</span>` : ""}
        ${activeCount ? `<span class="library-size library-downloading">${running ? `下载中 ${activePct}%` : processing ? "整理中" : waiting ? "等待重试" : "排队中"}</span>` : failedCount && !item.file_count ? `<span class="library-size">下载失败</span>` : `<span class="library-size">${escapeHtml(size)}</span>`}
        ${item.continue_file_id ? `<button type="button" class="library-play-fab" data-continue="${item.continue_file_id}" data-anime="${item.anime_id}" title="继续播放" aria-label="继续播放"><svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg></button>` : ""}
      </div>
      <div class="library-body">
        <p class="library-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</p>
        <p class="library-meta">已收 ${item.file_count}${item.episode_count ? ` / 全 ${item.episode_count}` : ""} 集 · 已看 ${item.watched_count}</p>
        ${downloadBits.length ? `<p class="library-meta">${downloadBits.join(" · ")}</p>` : ""}
        <div class="library-bar" title="绿色：已收 ${item.file_count} 集；深色：已看 ${item.watched_count} 集"><i style="width:${downloadPct}%"></i><i class="watched" style="width:${watchedPct}%"></i></div>
        ${activeCount ? `<div class="library-bar library-bar-active" title="正在下载 ${activeCount} 集：${activePct}%"><i style="width:${activePct}%"></i></div>` : ""}
        ${item.continue_file_id ? `<button type="button" class="library-continue" data-continue="${item.continue_file_id}" data-anime="${item.anime_id}">▶ ${escapeHtml(continueLabel)}</button>` : ""}
      </div>
    </article>`;
}

async function continueWatching(animeId, fileId) {
  const item = offlineView.library.items.find((entry) => Number(entry.anime_id) === Number(animeId));
  offlineView.animeId = Number(animeId) || 0;
  offlineView.animeName = item ? item.name : "";
  await refreshOfflineLocal();
  playLocalFile(Number(fileId));
}

// ---- 下载进度：徽标、概览与状态明细 ----
// 参考 Kazumi 的做法：一行一集，左边一个状态徽标（下载中是进度环），
// 中间进度条，下面一行「速度 · 分片/体积 · 剩余时间」，右边暂停/移除。

function taskBadge(state, percent) {
  if (state === "downloading") {
    return `<span class="offline-task-badge"><span class="offline-task-ring" style="--p:${Math.max(0, Math.min(100, Math.round(percent)))}" aria-hidden="true"></span></span>`;
  }
  const icons = {
    paused: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3.4" height="14" rx="1.2"/><rect x="13.6" y="5" width="3.4" height="14" rx="1.2"/></svg>',
    queued: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/></svg>',
    processing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3.5a8.5 8.5 0 1 1-6 2.5"/><path d="M6 3v4h4"/></svg>',
    failed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v5"/><path d="M12 16.2v.1"/></svg>',
  };
  return `<span class="offline-task-badge" data-state="${state}">${icons[state] || icons.queued}</span>`;
}

function formatBytesShort(bytes) {
  const value = Number(bytes || 0);
  if (value <= 0) return "0 B";
  if (value >= 1 << 30) return `${(value / (1 << 30)).toFixed(1)} GB`;
  if (value >= 1 << 20) return `${(value / (1 << 20)).toFixed(0)} MB`;
  if (value >= 1 << 10) return `${(value / (1 << 10)).toFixed(0)} KB`;
  return `${value} B`;
}

function taskDetail(job) {
  const live = job.live || {};
  const parts = [];
  if (Number(live.dlspeed) > 0) parts.push(`${formatSpeed(live.dlspeed)}/s`);
  const segments = Number(live.segments || 0);
  if (segments > 0) {
    parts.push(`${Number(live.done_segments || 0)}/${segments} 分片`);
  } else if (Number(live.size) > 0 && live.downloaded != null) {
    parts.push(`${formatBytesShort(live.downloaded)} / ${formatBytesShort(live.size)}`);
  }
  if (live.eta > 0 && live.eta < 604800) parts.push(`剩余 ${formatEta(live.eta)}`);
  if (live.seeds) parts.push(`${live.seeds} 个做种`);
  return parts.join(" · ");
}

// 这一批任务的整体情况：几集在跑、总速度、平均进度。任务多时先看这一条就够。
function downloadOverview(active) {
  const total = active.reduce((sum, job) => sum + Math.max(0, Math.min(100, Number(job.progress || 0))), 0);
  const average = Math.round(total / active.length);
  const speed = active.reduce((sum, job) => sum + Number((job.live || {}).dlspeed || 0), 0);
  const moving = active.filter((job) => job.status !== "queued").length;
  const parts = [`${moving} 集在下载`];
  if (active.length > moving) parts.push(`${active.length - moving} 集排队`);
  if (speed > 0) parts.push(`${formatSpeed(speed)}/s`);
  return `<div class="offline-task-summary">
      <span>${escapeHtml(parts.join(" · "))}</span>
      <b>${average}%</b>
      <div class="offline-bar"><span style="width:${average}%"></span></div>
    </div>`;
}

function renderOfflineLocal() {
  const { files, jobs } = offlineView.local;
  // 后端每次 state 都会核对 file_path 是否还在。外接盘没插、文件被手动删/挪，
  // 记录还留着但播不了 —— 单独列出来，不混进「可以播放」。
  const playable = files.filter((file) => file.exists !== false);
  const gone = files.filter((file) => file.exists === false);
  const active = jobs.filter((job) => ["queued", "downloading", "processing"].includes(job.status));
  const failed = jobs.filter((job) => job.status === "failed" && !job.history_reason);
  $("#offlineLocalCount").textContent = playable.length ? String(playable.length) : "";
  const blocks = [];
  if (playable.length) {
    blocks.push(
      `<h3 class="offline-section-title">可以播放 · ${playable.length} 集</h3>`,
      ...playable.map((file) => {
        const label = episodeLabelOf(file.episode_key);
        const size = file.file_size ? `${(file.file_size / (1 << 20)).toFixed(0)} MB` : "";
        const progress = file.resume_ms ? `看到 ${Math.floor(file.resume_ms / 60000)}:${String(Math.floor((file.resume_ms % 60000) / 1000)).padStart(2, "0")}` : "没看过";
        return `
          <article class="offline-row" data-file="${file.id}">
            <div class="offline-row-main">
              <p class="offline-row-title">${escapeHtml(label)}</p>
              <p class="offline-row-meta">${file.origin ? `<span>${escapeHtml(file.origin)}</span>` : ""}<span class="offline-size">${escapeHtml(size)}</span><span class="offline-date">${escapeHtml(progress)}</span>${file.has_subtitle ? '<span class="offline-tag">字幕</span>' : ""}</p>
            </div>
            <div class="offline-row-actions">
              <button type="button" class="offline-play" data-file="${file.id}">播放</button>
              <button type="button" class="offline-remove" data-file="${file.id}" title="删除文件与记录（不进回收站）">删除</button>
            </div>
          </article>`;
      }),
    );
  }
  if (gone.length) {
    blocks.push(
      `<h3 class="offline-section-title">文件不在了 · ${gone.length} 集</h3>`,
      ...gone.map((file) => {
        const label = episodeLabelOf(file.episode_key);
        return `
          <article class="offline-row offline-row-missing" data-file="${file.id}">
            <div class="offline-row-main">
              <p class="offline-row-title">${escapeHtml(label)}</p>
              <p class="offline-row-meta"><span class="offline-error">磁盘上找不到这个文件</span></p>
              <p class="offline-row-hint">外接盘没插就插回去，挪过就放回原位，这条记录会自动恢复；确定不要了再删掉记录。</p>
            </div>
            <div class="offline-row-actions">
              <button type="button" class="offline-remove" data-file="${file.id}" title="只删掉这条记录，磁盘上没有文件可删">删除记录</button>
            </div>
          </article>`;
      }),
    );
  }
  if (active.length) {
    blocks.push(
      `<h3 class="offline-section-title">正在下载 · ${active.length}</h3>`,
      downloadOverview(active),
      ...active.map((job) => {
        const live = job.live || {};
        const percent = Math.max(0, Math.min(100, Number(job.progress || 0)));
        // 后端 live.paused 是准的（qB 4 的 pausedDL / qB 5 的 stoppedDL 都认）；
        // 老数据没有这个字段时退回看状态字符串。
        const paused = typeof live.paused === "boolean"
          ? live.paused
          : /^(paused|stopped)/.test(String(live.state || "").toLowerCase());
        const label = job.status === "processing" ? "正在整理" : paused ? "已暂停" : job.status === "queued" ? "排队中" : `${percent.toFixed(1)}%`;
        const detail = taskDetail(job);
        const pausedDetail = paused ? [`${percent.toFixed(1)}%`, detail].filter(Boolean).join(" · ") : detail;
        // 排队中和整理中没什么可暂停的，给个按钮只会点出一个「还在排队」的提示。
        const canPause = job.status !== "queued" && job.status !== "processing";
        return `
          <article class="offline-row offline-row-task">
            ${taskBadge(label === "正在整理" ? "processing" : paused ? "paused" : job.status === "queued" ? "queued" : "downloading", percent)}
            <div class="offline-row-main">
              <p class="offline-row-title" title="${escapeHtml(job.source_title || job.torrent_name)}">${escapeHtml(job.torrent_name || job.source_title || "未命名任务")}</p>
              <div class="offline-bar"><span style="width:${percent}%"></span></div>
              <p class="offline-row-meta"><span class="offline-tag">${job.retry_at ? retryClock(job.retry_at) : escapeHtml(label)}</span>
                <span>${escapeHtml([job.origin, job.group_name, pausedDetail].filter(Boolean).join(" · "))}</span>
                ${job.error ? `<span class="offline-error">${escapeHtml(job.error)}</span>` : ""}</p>
            </div>
            <div class="offline-row-actions">
              ${canPause ? `<button type="button" class="offline-play" data-task="${job.id}" data-action="${paused ? "resume" : "pause"}">${paused ? "继续" : "暂停"}</button>` : ""}
              <button type="button" class="offline-remove" data-job="${job.id}" title="从下载器移除并删除记录">移除</button>
            </div>
          </article>`;
      }),
    );
  }
  if (failed.length) {
    blocks.push(
      `<h3 class="offline-section-title">出问题了 · ${failed.length}</h3>`,
      ...failed.map((job) => {
        const limit = Number(offlineView.retryLimit || 5);
        const attempts = Number(job.archive_retries || 0);
        const stopped = attempts >= limit;
        // 网站资源的失败多数是「没下完」而不是「归档不成」，按钮文案要能对上，
        // 否则用户会以为是去整理一个已经下好的文件。
        const isWeb = String(job.source_kind || "") === "web";
        // 提示要能指导下一步：还在自动重试就说明会自己再试，到顶了就说要人处理什么。
        const hint = job.archive_blocked ? "处理原因后可手动重试归档" : stopped
          ? "自动重试已用完：按上面的原因处理后点「重试归档」"
          : attempts
            ? `还会自动再试（已用 ${attempts}/${limit} 次）；也可以现在点「重试归档」`
            : "点「重试归档」立即再试一次";
        // 网站资源只要当初留下了片源信息，就能在这一行里原地重解析、原地重下，
        // 不用回播放器重新选集（和 Kazumi 的失败重试一致）。
        const canRetryWeb = isWeb && !job.retry_archive && Boolean(job.retryable);
        const actionLabel = canRetryWeb ? "重试下载" : "重试归档";
        // 老任务没有片源信息：内存里也没有可续的线程，重试只会弹「地址已失效」，
        // 所以不给按钮，只留一句能照做的说明。
        const deadEnd = isWeb ? !job.retry_archive && !canRetryWeb : !String(job.error || "").startsWith("归档失败");
        const actionHint = isWeb && !job.retry_archive
          ? (canRetryWeb ? "用记录下来的片源信息重新解析并下载这一集" : "地址失效就回播放器重新点「下载」")
          : hint;
        return `
        <article class="offline-row">
          ${taskBadge("failed")}
          <div class="offline-row-main">
            <p class="offline-row-title" title="${escapeHtml(job.source_title || job.torrent_name)}">${escapeHtml(job.torrent_name || job.source_title || "未命名任务")}</p>
            <p class="offline-row-meta"><span class="offline-error">${escapeHtml([job.origin, job.group_name, job.error || "未知原因"].filter(Boolean).join(" · "))}</span></p>
            <p class="offline-row-hint">${escapeHtml(deadEnd ? (isWeb ? "回到播放器重新选择片源" : "请检查下载器中的任务或重新选种") : `${actionHint}｜已入库的集会跳过，只补缺的`)}</p>
          </div>
          <div class="offline-row-actions">
            ${deadEnd ? "" : `<button type="button" class="offline-play" data-retry="${job.id}" data-retry-kind="${canRetryWeb ? "web" : "archive"}" title="${escapeHtml(actionHint)}">${actionLabel}</button>`}
            <button type="button" class="offline-remove" data-job="${job.id}" title="从下载器移除并删除记录">移除</button>
          </div>
        </article>`;
      }),
    );
  }
  if (!blocks.length) {
    blocks.push(`<p class="offline-empty">还没有下载过任何一集。到左边「找资源」搜一下。</p>`);
  }
  $("#offlineLocalList").innerHTML = blocks.join("");
  offlineStatus("#offlineLocalStatus", files.length ? "" : "");
}

// 详情页的单集「播放」手势会在从没打开过离线面板时触发：缓存要么是空的、
// 要么还挂着上一部番的身份。这里自己按当前番拉一份最新的再找文件，
// 既不吃面板缓存的亏，也不受轮询「过期响应直接丢弃」的影响。
async function localFileForEpisode(key, anime = state.progressAnime || {}) {
  const animeId = Number(anime.id || 0);
  const name = anime.display_name || anime.name_cn || anime.name || "";
  if (offlineView.animeId !== animeId || offlineView.animeName !== name) {
    offlineView.animeId = animeId;
    offlineView.animeName = name;
    offlineView.local = { files: [], jobs: [] };
  }
  if (!offlineView.animeId) return null;
  try {
    const data = await api(`/api/offline/state?anime_id=${animeId}`);
    if (animeId !== Number(offlineView.animeId)) return null;
    offlineView.local = { files: data.files || [], jobs: data.jobs || [] };
    if (typeof syncEpisodeDownloadMarks === "function") syncEpisodeDownloadMarks(animeId, data);
  } catch (error) {
    return null;
  }
  // 两套 key 先归一化再比：有 Bangumi 逐集资料的番，格子是 bgm:xxx，
  // 入库写的是 0:N，直接字符串比会永远找不到，扇区「播放」一直报没下载。
  const files = offlineView.local?.files || [];
  if (typeof findLocalEpisodeFile === "function") return findLocalEpisodeFile(files, key, anime);
  // 极简环境（只加载本模块的回归脚本）没有 presentation.js 时不能整条失效。
  return files.find(
    (item) => item && String(item.episode_key) === String(key) && item.exists !== false
  ) || null;
}

// 原生 <video> 的超分由浏览器扩展（NijiLucid 等）接管，扩展通常把开关按钮
// 以 position:fixed 挂在 body 上。模态 dialog 会进入 top layer，z-index 再高
// 的扩展控件也会被它整个挡住 —— B 站视频能显示超分按钮、我们播放器不能，
// 根因就在这里。所以看片时收起其它模态弹窗，播放器改用非模态 show()，
// 让扩展控件浮在播放器之上；关掉播放器再把原来的弹窗恢复。
function openOfflinePlayerDialog() {
  const player = $("#offlinePlayer");
  if (!player || player.open) return;
  offlineView.returnDialogs = [...document.querySelectorAll("dialog[open]")]
    .filter((node) => node !== player && node.id)
    .map((node) => node.id);
  offlineView.returnDialogs.forEach((id) => {
    const node = document.getElementById(id);
    if (node && node.open) node.close();
  });
  const backdrop = $("#offlinePlayerBackdrop");
  if (backdrop) backdrop.hidden = false;
  player.show();
  pcWake();
  // 非模态 dialog 不自动拿焦点；聚焦 dialog 本体（不是关闭按钮，否则那个 ×
  // 会多一圈焦点环），Esc 与 Tab 的顺序才和模态时一致。
  player.focus({ preventScroll: true });
}

function restoreOfflineReturnDialogs() {
  const ids = offlineView.returnDialogs || [];
  offlineView.returnDialogs = [];
  ids.forEach((id) => {
    const node = document.getElementById(id);
    if (!node || node.open) return;
    try { node.showModal(); } catch (error) { /* 已被别处接管就不强求 */ }
  });
  // 离线面板在 close 时会停掉轮询，恢复后要重新打开。
  if (ids.includes("offlineModal") && $("#offlineModal")?.open) setOfflinePolling(true);
}

function playLocalFile(fileId, startAt = null) {
  const file = offlineView.local.files.find((item) => Number(item.id) === Number(fileId));
  if (!file) return;
  if (file.exists === false) {
    toast("这个文件在磁盘上找不到了，看看外接盘插好了没", "error");
    refreshOfflineLocal();
    return;
  }
  if (window.onlinePlayback?.current) closeOfflinePlayer({ reopenPicker: false });
  saveOfflineResume();
  offlineView.playing = file;
  offlineView.playingAnimeId = offlineView.animeId;
  const video = $("#offlineVideo");
  pcSetTitle(offlineView.animeName || "本地文件", pcLocalEpisodeLabel(file.episode_key), file.source_title);
  clearSubtitleSession();
  const toggle = $("#offlineSubtitleToggle");
  const hasSubtitle = file.subtitle_path && file.has_subtitle !== false;
  toggle.classList.add("hidden");
  toggle.classList.remove("is-off");
  toggle.textContent = "字幕 · 开";
  toggle.setAttribute("aria-pressed", "true");
  $("#offlinePlayerMeta").textContent = hasSubtitle
    ? "页面内字幕加载中（第一次约需十几秒，之后切集是即时的）…"
    : file.subtitle_path ? "字幕文件已丢失。" : "未找到独立字幕，视频画面可能已带字幕。";
  pcSetPlaybackState("loading", "正在读取本地视频…");
  const reportFailure = () => pcSetPlaybackState("error", "本地视频无法播放。", () => playLocalFile(file.id));
  const loading = pcLoadVideo(`/api/offline/stream/${file.id}.mp4`, startAt == null ? file.resume_ms / 1000 : { sceneSeconds: startAt });
  const signal = pcMediaLoad.signal;
  video.addEventListener("error", reportFailure, { once: true, signal });
  loading.catch(error => {
    if (!signal.aborted && error.name !== "NotAllowedError") reportFailure();
  });
  const history = { kind: "local", animeId: offlineView.playingAnimeId, animeTitle: offlineView.animeName,
    episode: episodeLabelOf(file.episode_key), fileId: Number(file.id), episodeKey: file.episode_key };
  video.addEventListener("playing", () => window.playbackHistory?.record(history), {
    once: true, signal: pcMediaLoad.signal,
  });
  if (hasSubtitle) setupSubtitleRenderer(file, video);
  else if (file.can_repair_subtitle && /PGS/i.test(file.source_title)) {
    const token = offlineView.subtitleToken;
    $("#offlinePlayerMeta").textContent = "正在从原下载文件补提图形字幕…";
    repairOfflineSubtitle(file.id).then(data => {
      if (token !== offlineView.subtitleToken) return;
      Object.assign(file, {subtitle_path:data.subtitle_path, has_subtitle:true, can_repair_subtitle:false});
      setupSubtitleRenderer(file, video);
    }).catch(error => {
      if (token === offlineView.subtitleToken) $("#offlinePlayerMeta").textContent = error.message;
    });
  }
  openOfflinePlayerDialog();
  // 弹幕层：浮在 video 上的 canvas，不碰播放内核。
  if (typeof dmLoadFor === "function") dmLoadFor(file, offlineView.animeName, offlineView.animeId);
  pcRefreshEpisodes();
  window.clearInterval(offlineView.resumeTimer);
  offlineView.resumeTimer = window.setInterval(() => saveOfflineResume(), 8000);
}

function pcSetTitle(anime, episode, source) {
  const stageTitle = `${anime} · ${episode}`;
  $("#offlinePlayerTitle").textContent = stageTitle;
  const stageTitleNode = $("#pcStageTitle");
  if (stageTitleNode) stageTitleNode.textContent = stageTitle;
  const sourceTitle = String(source || "").trim();
  const sourceNode = $("#offlinePlayerSource");
  if (sourceNode) {
    sourceNode.textContent = sourceTitle;
    sourceNode.title = sourceTitle;
    sourceNode.classList.toggle("hidden", !sourceTitle);
  }
}

let pcMediaLoad;

function pcSetPlaybackState(state = "", message = "", retry = null) {
  const overlay = $("#pcPlaybackState");
  const button = $("#pcPlaybackRetry");
  overlay.hidden = !state;
  overlay.dataset.state = state;
  $("#pcPlaybackMessage").textContent = message;
  button.hidden = !retry;
  button.onclick = retry;
}

function pcResetVideo() {
  pcHideFeedback();
  pcMediaLoad?.abort();
  pcStopUpscale();
  if ($("#pcUpscaleMenu:not(.hidden)")) pcToggleMenu("#pcUpscaleMenu");
  pcSetPlaybackState();
  const video = $("#offlineVideo");
  video.pause();
  video.removeAttribute("src");
  video.load();
}

function pcPrepareVideo(resumeSeconds) {
  pcHideFeedback();
  pcMediaLoad?.abort();
  pcStopUpscale();
  pcMediaLoad = new AbortController();
  const video = $("#offlineVideo");
  const { upscale } = pcLoadPrefs();
  pcUpscaleUI(upscale, upscale === "off" ? PC_UPSCALE_OFF_LABEL : "等待视频载入…");
  const options = { signal: pcMediaLoad.signal };
  video.addEventListener("canplay", () => pcSetPlaybackState(), options);
  video.addEventListener("playing", () => pcSetPlaybackState(), options);
  video.addEventListener("loadeddata", () => pcStartUpscale(video), options);
  video.addEventListener("waiting", () => {
    if (!video.paused && $("#pcPlaybackState").hidden) pcSetPlaybackState("loading", "正在缓冲…");
  }, options);
  video.addEventListener(
    "loadedmetadata",
    () => {
      // 浏览器换 src 后会重置倍速/音量，这里把记忆值贴回去。
      const prefs = pcLoadPrefs();
      // An explicit bookmark jump is independent of automatic resume preferences.
      if (Number.isFinite(resumeSeconds?.sceneSeconds)) {
        if (resumeSeconds.sceneSeconds < video.duration) video.currentTime = resumeSeconds.sceneSeconds;
      } else if (prefs.resume && resumeSeconds > 3 && resumeSeconds < video.duration) video.currentTime = resumeSeconds;
      video.playbackRate = prefs.speed;
      video.volume = prefs.volume;
      video.muted = prefs.muted;
      pcSync();
    },
    { once: true, signal: pcMediaLoad.signal },
  );
  return video;
}

function pcLoadVideo(url, resumeSeconds) {
  const video = pcPrepareVideo(resumeSeconds);
  video.src = url;
  return video.play();
}

async function saveOfflineResume() {
  const file = offlineView.playing;
  const video = $("#offlineVideo");
  if (!file || !video || !video.duration) return;
  const ms = Math.floor(video.currentTime * 1000);
  if (ms < 1000) return;
  try {
    await api("/api/offline/resume", {
      method: "POST",
      body: JSON.stringify({ anime_id: offlineView.playingAnimeId, episode_key: file.episode_key, resume_ms: ms }),
    });
    file.resume_ms = ms;
  } catch (error) {
    /* 进度存不上不是关键路径，不打扰用户。 */
  }
}

function closeOfflinePlayer({ reopenPicker = true } = {}) {
  const wasOnline = window.onlinePlayback?.close();
  saveOfflineResume();
  clearSubtitleSession();
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  if (typeof dmClear === "function") dmClear();
  window.clearInterval(offlineView.resumeTimer);
  pcResetVideo();
  const dialog = $("#offlinePlayer");
  if (dialog.open) dialog.close();
  const backdrop = $("#offlinePlayerBackdrop");
  if (backdrop) backdrop.hidden = true;
  restoreOfflineReturnDialogs();
  const sourceNode = $("#offlinePlayerSource");
  if (sourceNode) { sourceNode.textContent = ""; sourceNode.title = ""; sourceNode.classList.add("hidden"); }
  offlineView.playing = null;
  offlineView.playingAnimeId = null;
  if (!wasOnline) refreshOfflineLocal();
  // 在线播放退出后原路回到「播放来源」，方便直接换一条线路，而不是掉回番剧详情。
  if (wasOnline && reopenPicker) window.onlinePlayback?.resumePicker?.();
}

async function removeLocalFile(fileId, { animeId = offlineView.animeId, files = offlineView.local.files } = {}) {
  const file = files.find((item) => Number(item.id) === Number(fileId));
  if (!file) return;
  const gone = file.exists === false;
  const label = episodeLabelOf(file.episode_key);
  // 直接删盘上的文件，不进回收站——提示里必须说清楚删了找不回来。
  if (!window.confirm(gone
    ? `删掉「${label}」这条记录？磁盘上已经没有这个文件了，这一步只清记录。`
    : `删除 ${label}？会直接把视频文件从硬盘上删掉，不进回收站，删了找不回来。`)) return;
  try {
    await api("/api/offline/delete", {
      method: "POST",
      body: JSON.stringify({ mode: "file", anime_id: animeId, episode_key: file.episode_key }),
    });
    toast(gone ? "已删掉记录" : "已删除文件");
    if (Number(offlineView.animeId) === Number(animeId)) refreshOfflineLocal();
  } catch (error) {
    toast(error.message || "删除失败", "error");
  }
}

async function removeJob(mediaId) {
  if (!window.confirm("从下载器移除这个任务？已下载的文件会保留在硬盘上。")) return;
  try {
    await api("/api/offline/delete", {
      method: "POST",
      body: JSON.stringify({ mode: "task", media_id: mediaId }),
    });
    toast("任务已移除");
    refreshOfflineLocal();
  } catch (error) {
    toast(error.message || "移除失败", "error");
  }
}

// 面板开着时同步下载进度/归档状态。后端已有全局心跳在推进任务，
// 这里的轮询只负责把推进的结果画到开着的界面上：
// · 有任务在动（下载/整理/还能自动重试的失败）→ 3 秒一次，进度看着是活的；
// · 全都静止（没有任务、只剩已放弃的失败）→ 放慢到 15 秒，别白白压 qB；
// · 面板关了或页面切到后台就停，切回来立刻补一次。
const OFFLINE_POLL_FAST_MS = 3000;
const OFFLINE_POLL_IDLE_MS = 15000;
let offlinePollTimer = 0;
let offlinePolling = false;

function offlinePollDelay() {
  const jobs = offlineView.local?.jobs || [];
  const limit = Number(offlineView.retryLimit || 5);
  const moving = jobs.some((job) => {
    if (["queued", "downloading", "processing"].includes(job.status)) return true;
    // 归档失败但自动重试还没到上限的任务仍会自己恢复，值得按快节奏盯着。
    return (
      job.status === "failed" && !job.archive_blocked && !job.history_reason &&
      String(job.error || "").startsWith("归档失败") &&
      Number(job.archive_retries || 0) < limit
    );
  });
  // 媒体库视图看的是聚合卡片，任务在 library.items 里；有番在下载就照样快跑。
  const libraryMoving = (offlineView.library.items || []).some((item) => Number(item.active_count || 0) > 0);
  return moving || libraryMoving ? OFFLINE_POLL_FAST_MS : OFFLINE_POLL_IDLE_MS;
}

// 全库视图没有「当前番」，要刷新聚合卡片；单番视图刷新任务与文件。
// 判断依据是 DOM 里谁在显示，不依赖可能过期的 libraryMode 标记。
async function refreshOfflinePanel() {
  const libraryVisible = !$("#offlineLibraryView")?.classList.contains("hidden");
  if (libraryVisible) await loadLibrary({ silent: true });
  else await refreshOfflineLocal();
}

function setOfflinePolling(on) {
  offlinePolling = Boolean(on);
  window.clearTimeout(offlinePollTimer);
  offlinePollTimer = 0;
  if (!offlinePolling) return;
  const tick = async () => {
    if (!offlinePolling) return;
    if ($("#offlineModal")?.open && !document.hidden) {
      try {
        await refreshOfflinePanel();
      } catch (error) {
        // 轮询失败不该弹提示打断观看，下一轮会自己重试。
      }
    }
    if (offlinePolling) offlinePollTimer = window.setTimeout(tick, offlinePollDelay());
  };
  offlinePollTimer = window.setTimeout(tick, OFFLINE_POLL_FAST_MS);
}

// 切回这个标签页时立刻补一次，别等下一轮 3/15 秒。
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !offlinePolling) return;
  if (!$("#offlineModal")?.open) return;
  refreshOfflinePanel().catch(() => {});
  setOfflinePolling(true);
});

document.addEventListener("DOMContentLoaded", () => {
  $("#openOffline")?.addEventListener("click", () => {
    $("#modernDetailMenu").open = false;
    openOffline();
  });
  $("#offlineClose")?.addEventListener("click", () => $("#offlineModal").close());
  $("#offlineModal")?.addEventListener("close", () => setOfflinePolling(false));
  $("#offlineSearchButton")?.addEventListener("click", runOfflineSearch);
  $("#offlineQuery")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runOfflineSearch();
    }
  });
  $$(".offline-tab").forEach((button) => {
    button.addEventListener("click", () => {
      switchOfflineTab(button.dataset.offlineTab);
      if (button.dataset.offlineTab === "local") refreshOfflineLocal();
    });
  });
  $("#offlineGroups")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-group]");
    if (!chip) return;
    offlineView.group = chip.dataset.group || "";
    renderOfflineGroups();
    renderOfflineList();
  });
  $("#offlineList")?.addEventListener("click", (event) => {
    const subscribe = event.target.closest("[data-subscribe]");
    if (subscribe) return subscribeFromResult(Number(subscribe.dataset.subscribe));
    const button = event.target.closest(".offline-download");
    if (button) startOfflineDownload(Number(button.dataset.index));
  });
  $("#offlineCheckSubs")?.addEventListener("click", checkSubscriptions);
  $("#offlineLocalList")?.addEventListener("click", (event) => {
    const retry = event.target.closest("[data-retry]");
    if (retry && retry.dataset.retryKind === "web") { retryWebEpisode(retry.dataset.retry); return; }
    if (retry) return retryEpisodeArchive(retry.dataset.retry);
    const task = event.target.closest("[data-task]");
    if (task) return taskAction(task.dataset.task, task.dataset.action);
    const play = event.target.closest(".offline-play");
    if (play) return playLocalFile(play.dataset.file);
    const remove = event.target.closest(".offline-remove");
    if (!remove) return;
    if (remove.dataset.file) return removeLocalFile(remove.dataset.file);
    if (remove.dataset.job) return removeJob(remove.dataset.job);
  });
  $("#offlineSaveSettings")?.addEventListener("click", saveOfflineSettings);
  $("#offlineReloadSettings")?.addEventListener("click", loadOfflineSettings);
  for (const [id] of Object.values(OFFLINE_EDIT_FIELDS)) {
    document.getElementById(id)?.addEventListener("input", renderOfflineSettingsDraft);
  }
  $$("[data-offline-default]").forEach(button => button.addEventListener("click", () => {
    document.getElementById(button.dataset.offlineDefault).value = "";
    renderOfflineSettingsDraft();
  }));
  $("#offlineAutoFollow")?.addEventListener("change", saveSubscriptionAutoDownload);
  // 设置面板已搬进主设置弹窗，但读写逻辑共用这套字段，启动时先填一次。
  loadOfflineSettings();
  $("#offlineMigrate")?.addEventListener("click", migrateMediaRoot);
  $("#offlineResetRoot")?.addEventListener("click", () => {
    $("#offlineMediaRoot").value = "";
    $("#offlineDownloadRoot").value = "";
    renderOfflineSettingsDraft();
  });
  $("#offlineLibraryFilter")?.addEventListener("change", (event) => {
    offlineView.library.filter = event.target.value;
    renderLibrary();
  });
  $("#offlineLibrarySearch")?.addEventListener("input", (event) => {
    offlineView.library.query = event.target.value;
    renderLibrary();
  });
  $("#offlineLibraryGrid")?.addEventListener("click", (event) => {
    // 卡片右下角的「▶ 看到 12:34」和封面中央的播放圆钮都是续播入口，
    // 少写一个就会被下面那条「点卡片=打开本地文件」抢走，点了不播反而跳列表。
    const continueButton = event.target.closest(".library-continue, .library-play-fab");
    if (continueButton) {
      event.stopPropagation();
      continueWatching(continueButton.dataset.anime, continueButton.dataset.continue);
      return;
    }
    const card = event.target.closest(".library-card");
    if (card) openAnimeLocalView(card.dataset.anime, card.dataset.name);
  });
  $("#offlineLibraryBack")?.addEventListener("click", openLibraryView);
  $("#offlineSubtitleToggle")?.addEventListener("click", toggleSubtitleRenderer);
  pcInit();
  $("#offlinePlayerClose")?.addEventListener("click", () => closeOfflinePlayer());
  $("#offlinePlayerBackdrop")?.addEventListener("click", () => closeOfflinePlayer());
  // 非模态 dialog 按 Esc 不会自动关闭，自己补上（其它弹窗此时已收起）。
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog:modal") && $("#offlinePlayer")?.open) {
      // 全屏时第一下 Esc 退全屏（对齐 Kazumi 的 exitfullscreen），再按才关播放器。
      if (document.fullscreenElement) {
        event.preventDefault();
        pcToggleFullscreen();
        return;
      }
      event.preventDefault();
      closeOfflinePlayer();
    }
  });
  $("#offlinePlayer")?.addEventListener("close", () => {
    if (!$("#offlinePlayer").open && (offlineView.playing || window.onlinePlayback?.current)) closeOfflinePlayer();
  });
  $("#offlineVideo")?.addEventListener("ended", () => {
    saveOfflineResume();
    // 播完接着播播放列表的下一集（设置里可关）。没有下一集就停在原地。
    if (!window.feelings?.deferEnd()) pcAutoAdvance();
  });
});


// ===== 自绘播放器控制栏（Kazumi 式）：原生 controls 移除后的全部界面与快捷键 =====

const PC_PREFS_KEY = "handbook.player.prefs";
const PC_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const PC_UPSCALE_MODES = ["off", "fast", "quality"];
const PC_UPSCALE_OFF_LABEL = "若要使用浏览器扩展，请在扩展里开启。";
let pcUpscaleSession;
let pcUpscaleGeneration = 0;

function pcLoadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PC_PREFS_KEY) || "{}");
    const skip = Math.round(Number(raw.skip));
    return {
      speed: PC_SPEEDS.includes(Number(raw.speed)) ? Number(raw.speed) : 1,
      volume: Number.isFinite(Number(raw.volume)) ? Math.min(1, Math.max(0, Number(raw.volume))) : 1,
      muted: raw.muted === true,
      resume: raw.resume !== false,
      upscale: PC_UPSCALE_MODES.includes(raw.upscale) ? raw.upscale : "off",
      // 顶栏快进按钮一次跳的秒数（Kazumi buttonSkipTime），默认 80
      skip: Number.isFinite(skip) && skip > 0 ? Math.min(600, skip) : 80,
      // 按住方向键快进时临时加速到多少倍（Kazumi defaultShortcutForwardPlaySpeed），默认 2
      holdSpeed: PC_SPEEDS.includes(Number(raw.holdSpeed)) && Number(raw.holdSpeed) > 1 ? Number(raw.holdSpeed) : 2,
    };
  } catch (error) {
    return { speed: 1, volume: 1, muted: false, resume: true, skip: 80, upscale: "off", holdSpeed: 2 };
  }
}

function pcSavePrefs(patch) {
  try {
    localStorage.setItem(PC_PREFS_KEY, JSON.stringify({ ...pcLoadPrefs(), ...patch }));
  } catch (error) { /* 忽略 */ }
}

function pcUpscaleUI(mode, status, active = false) {
  const button = $("#pcUpscale");
  if (!button) return;
  button.dataset.active = String(active);
  button.textContent = active ? (mode === "quality" ? "超分·质量档" : "超分·效率档") : "超分";
  button.title = status;
  $("#pcUpscaleStatus").textContent = status;
  $$("#pcUpscaleMenu [data-upscale]").forEach((option) => {
    const selected = option.dataset.upscale === mode;
    option.classList.toggle("active", selected);
    option.setAttribute("aria-pressed", String(selected));
  });
}

function pcStopUpscale() {
  pcUpscaleGeneration++;
  pcUpscaleSession?.stop();
  pcUpscaleSession = null;
}

async function pcStartUpscale(video) {
  pcStopUpscale();
  const { upscale: mode } = pcLoadPrefs();
  if (mode === "off" || video.readyState < 2) {
    pcUpscaleUI(mode, mode === "off" ? PC_UPSCALE_OFF_LABEL : "等待视频载入…");
    return;
  }
  const generation = pcUpscaleGeneration;
  const source = video.currentSrc;
  const report = (error) => {
    if (generation !== pcUpscaleGeneration) return;
    pcUpscaleUI(mode, error ? `${error}，已恢复普通播放。` : "内置超分生效中。建议关闭扩展超分，避免重复处理。", !error);
  };
  pcUpscaleUI(mode, "正在启动内置超分…");
  try {
    const { startPlayerUpscale } = await import("./player-upscale.js?v=2");
    if (generation !== pcUpscaleGeneration || video.currentSrc !== source) return;
    pcUpscaleSession = startPlayerUpscale(video, $("#pcVideoSurface"), mode, report, pcCheckIdle);
  } catch (error) {
    console.warn("播放器内置超分启动失败", error);
    report(error.message === "WebGL 2 浮点渲染不可用" || error.message === "浏览器不支持视频帧回调"
      ? error.message : "内置超分启动失败");
  }
}

// 快进按钮的界面同步：悬停提示文案 + 图标里的秒数数字都跟着偏好走。
function pcApplySkipUI() {
  const skip = pcLoadPrefs().skip;
  const btn = $("#pcSkipForward");
  if (btn) {
    btn.title = `快进 ${skip} 秒（长按修改秒数）`;
    btn.setAttribute("aria-label", btn.title);
  }
  const glyph = $("#pcSkipGlyphText");
  if (glyph) glyph.textContent = String(skip);
}

function pcOpenSkipDialog() {
  const dialog = $("#pcSkipModal");
  const input = $("#pcSkipInput");
  if (!dialog || !input) return;
  input.value = String(pcLoadPrefs().skip);
  const holdSpeed = $("#pcHoldSpeedInput");
  if (holdSpeed) holdSpeed.value = String(pcLoadPrefs().holdSpeed);
  dialog.showModal();
  input.focus();
  input.select();
}

function pcFormatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const sec = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${m}:${sec}` : `${m}:${sec}`;
}

function pcKeyOrder(key) {
  const [type, sort] = String(key || "0:0").split(":").map(Number);
  return (type || 0) * 100000 + (sort || 0);
}

function pcSortedFiles() {
  return offlineView.local.files
    .filter((file) => file.exists !== false)
    .sort((a, b) => pcKeyOrder(a.episode_key) - pcKeyOrder(b.episode_key));
}

let pcIdleTimer = 0;
let pcSeeking = false;
let pcLastWakeAt = 0;
// 收起时会把焦点从控件上拿掉，focusout 会顺带唤醒控件一次，这里压掉那一拍。
let pcSuppressWake = 0;

// 这些情况不能自动藏：面板/菜单开着、正在输弹幕。控件上有键盘焦点（Tab 选中
// 的按钮）不算——那样焦点停在一个按钮上，进度条就永远不收了。
function pcHoldControls(wrap) {
  if ($(".feel-pop, .danmaku-panel:not(.hidden)")) return true;
  if ($("#pcUpscaleMenu:not(.hidden)")) return true;
  if ($("#pcSpeedMenu") && !$("#pcSpeedMenu").classList.contains("hidden")) return true;
  if ($("#pcPlaylistMenu") && !$("#pcPlaylistMenu").classList.contains("hidden")) return true;
  return document.activeElement === $("#dmSendInput");
}

function pcWake() {
  if (pcSuppressWake) return;
  const wrap = $("#offlinePlayerVideoWrap");
  if (wrap) wrap.classList.remove("player-idle");
  window.clearTimeout(pcIdleTimer);
  if (!$("#offlinePlayer")?.open) return;
  pcLastWakeAt = Date.now();
  pcIdleTimer = window.setTimeout(pcSleep, 2600);
}

// 超分用弱显卡/软件渲染时，一帧能占住主线程几秒，2.6 秒的计时器会被拖到很晚，
// 控件看起来「一直不收」。播放中的 timeupdate 总会在某一帧结束后跑一次，这里
// 顺手按「最后一次鼠标活动」判断一次，超时就直接收——最多晚一帧，不会再无限拖。
function pcCheckIdle() {
  if (!pcLastWakeAt || Date.now() - pcLastWakeAt < 2600) return;
  const wrap = $("#offlinePlayerVideoWrap");
  if (!wrap || wrap.classList.contains("player-idle")) return;
  pcSleep();
}

function pcSleep() {
  const wrap = $("#offlinePlayerVideoWrap");
  const video = $("#offlineVideo");
  if (!wrap || !$("#offlinePlayer")?.open || !video?.readyState || video.error || video.ended || pcSeeking) return;
  if (pcHoldControls(wrap)) return;
  // 控件上还留着焦点（Tab 选中的按钮、点过的按钮）就先拿掉：否则回车/空格
  // 会触发一个看不见的按钮。blur 触发的 focusout 会唤醒控件，压掉那一拍。
  const focused = $(".player-controls :focus, .player-topbar :focus", wrap);
  if (focused) {
    pcSuppressWake += 1;
    try { focused.blur(); } catch { /* 已经失焦就算了 */ }
    setTimeout(() => { pcSuppressWake = Math.max(0, pcSuppressWake - 1); }, 0);
  }
  wrap.classList.add("player-idle");
}

function pcSync() {
  const video = $("#offlineVideo");
  if (!video) return;
  const duration = Number(video.duration) || 0;
  const current = Number(video.currentTime) || 0;
  const time = $("#pcTime");
  if (time) time.textContent = `${pcFormatTime(current)} / ${pcFormatTime(duration)}`;
  const pct = duration ? Math.min(100, (current / duration) * 100) : 0;
  const played = $("#pcPlayed");
  if (played) played.style.width = `${pct}%`;
  const thumb = $("#pcThumb");
  if (thumb) thumb.style.left = `${pct}%`;
  try {
    const buffered = video.buffered;
    const end = buffered.length ? buffered.end(buffered.length - 1) : 0;
    const node = $("#pcBuffered");
    if (node) node.style.width = `${duration ? Math.min(100, (end / duration) * 100) : 0}%`;
  } catch (error) { /* buffered 偶发不可用 */ }
  pcCheckIdle();
}

function pcSyncPlayState() {
  const video = $("#offlineVideo");
  const button = $("#pcPlay");
  if (!video || !button) return;
  const playing = !video.paused && !video.ended;
  button.dataset.state = playing ? "playing" : "paused";
  button.setAttribute("aria-label", playing ? "暂停" : "播放");
  pcWake();
}

function pcSyncVolume() {
  const video = $("#offlineVideo");
  const slider = $("#pcVolume");
  const mute = $("#pcMute");
  if (!video || !slider || !mute) return;
  slider.value = String(video.muted ? 0 : video.volume);
  mute.dataset.state = video.muted || video.volume === 0 ? "muted" : "on";
  mute.setAttribute("aria-label", video.muted ? "取消静音" : "静音");
  slider.setAttribute("aria-valuetext", video.muted ? "已静音" : Math.round(video.volume * 100) + "%");
}

// 只在主动操作时显示，加载视频、恢复偏好和自动连播都不触发。
const PC_FEEDBACK_ICONS = {
  volume: "M11 5 6.5 9H3v6h3.5L11 19V5Z M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12",
  muted: "M11 5 6.5 9H3v6h3.5L11 19V5Z M16 9l5 6m0-6-5 6",
  play: "M6 4l13 8-13 8Z", pause: "M8 5v14M16 5v14",
  forward: "M5 6l6 6-6 6m8-12 6 6-6 6", back: "M19 6l-6 6 6 6M11 6l-6 6 6 6",
  speed: "M3 18a10 10 0 1 1 18 0M12 14l5-6M10.5 15a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
  danmaku: "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6l-3 3-3-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM6 9h6m3 0h3M9 13h7",
  fullscreen: "M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5",
};
let pcFeedbackTimer = 0;
function pcHideFeedback() {
  clearTimeout(pcFeedbackTimer);
  const hint = $("#pcFeedback");
  if (hint) hint.dataset.on = "0";
}

function pcShowFeedback(icon, text, percent = null) {
  const hint = $("#pcFeedback");
  if (!hint || !$("#offlinePlayer")?.open) return;
  const meter = hint.querySelector(".pc-feedback-meter");
  meter.hidden = percent === null;
  if (!meter.hidden) meter.style.setProperty("--level", percent + "%");
  hint.querySelector("path").setAttribute("d", PC_FEEDBACK_ICONS[icon]);
  hint.querySelector(".pc-feedback-text").textContent = text;
  hint.dataset.on = "1";
  clearTimeout(pcFeedbackTimer);
  pcFeedbackTimer = window.setTimeout(pcHideFeedback, 1150);
}

function pcShowVolume(video) {
  const percent = video.muted ? 0 : Math.round(video.volume * 100);
  pcShowFeedback(percent ? "volume" : "muted", video.muted ? "已静音" : percent + "%", percent);
}

function pcSyncSpeed() {
  const video = $("#offlineVideo");
  const button = $("#pcSpeed");
  if (!video || !button) return;
  button.textContent = `${video.playbackRate}x`;
  $$("#pcSpeedMenu [data-rate]").forEach((item) => {
    item.classList.toggle("active", Number(item.dataset.rate) === video.playbackRate);
  });
}

function pcTogglePlay() {
  const video = $("#offlineVideo");
  if (!video || (!video.src && !video.srcObject)) return;
  if (video.paused || video.ended) {
    const load = pcMediaLoad;
    const previousHint = pcFeedbackTimer;
    video.play().then(() => {
      if (!video.paused && load === pcMediaLoad && previousHint === pcFeedbackTimer) pcShowFeedback("play", "播放");
    }).catch(error => {
      if (error.name !== "AbortError" && load === pcMediaLoad) pcShowFeedback("play", "暂时无法播放");
    });
  } else {
    video.pause();
    pcShowFeedback("pause", "已暂停");
  }
}

function pcSeekBy(delta, keepBeforeEnd = false) {
  const video = $("#offlineVideo");
  const icon = delta < 0 ? "back" : "forward";
  if (!video || !Number.isFinite(video.duration)) {
    pcShowFeedback(icon, "当前无法跳转");
    return;
  }
  const limit = keepBeforeEnd ? Math.max(0, video.duration - 0.05) : video.duration;
  const target = Math.min(limit, Math.max(0, video.currentTime + delta));
  video.currentTime = target;
  pcSync();
  const action = target === 0 ? "已到开头" : target === limit ? "已到结尾"
    : (delta < 0 ? "快退 " : "快进 ") + Math.abs(delta) + " 秒";
  pcShowFeedback(icon, action + " · " + pcFormatTime(target));
}

// 按住方向键快进：轻点跳一档，按住临时提速，松手还原。
// 行为对齐 Kazumi 的 player_keyboard_shortcuts：按下记原速 → 连发时提档 → 松开还原；
// 一直没提到档（只是轻点）就在松开那一刻跳一档。
const PC_HOLD_DELAY = 220;
let pcForwardHold = null;

function pcHoldSpeed() {
  const rate = Number(pcLoadPrefs().holdSpeed);
  return PC_SPEEDS.includes(rate) && rate > 1 ? rate : 2;
}

function pcShowHoldHint(active) {
  const hint = $("#pcHoldHint");
  if (!hint) return;
  hint.textContent = active ? `快进中 · ${pcHoldSpeed()}x` : "";
  hint.dataset.on = active ? "1" : "0";
}

function pcForwardPress(repeat) {
  const video = $("#offlineVideo");
  // 系统连发（repeat）不重新计时，否则一直按也进不了提速档。
  if (!video || repeat || pcForwardHold) return;
  pcForwardHold = { previous: video.playbackRate, boosting: false, timer: 0 };
  pcForwardHold.timer = window.setTimeout(() => {
    if (!pcForwardHold) return;
    pcForwardHold.boosting = true;
    pcHideFeedback();
    video.playbackRate = pcHoldSpeed();
    pcSyncSpeed();
    pcShowHoldHint(true);
  }, PC_HOLD_DELAY);
}

function pcForwardRelease(canceled = false) {
  const hold = pcForwardHold;
  if (!hold) return;
  pcForwardHold = null;
  window.clearTimeout(hold.timer);
  const video = $("#offlineVideo");
  if (hold.boosting) {
    // 提速只是「按住期间」的临时状态，不进偏好，松手必须还原。
    if (video) {
      video.playbackRate = hold.previous;
      pcSyncSpeed();
    }
    pcShowHoldHint(false);
    if (!canceled && video) pcShowFeedback("speed", "恢复 " + video.playbackRate + "×");
    return;
  }
  // 失焦、隐藏标签页、关播放器都会走到这里，但它们不是「轻点」——
  // 按住不到 220ms 就切走的，不能顺手跳 5 秒（实测会莫名跳 5.36 秒）。
  if (canceled) {
    pcShowHoldHint(false);
    return;
  }
  pcSeekBy(5);
}

function pcVolumeBy(delta) {
  const video = $("#offlineVideo");
  if (!video) return;
  video.muted = false;
  video.volume = Math.min(100, Math.max(0, Math.round((video.volume + delta) * 100))) / 100;
  pcSavePrefs({ volume: video.volume, muted: video.muted });
  pcSyncVolume();
  pcShowVolume(video);
}

function pcToggleMute() {
  const video = $("#offlineVideo");
  if (!video) return;
  video.muted = !video.muted;
  pcSavePrefs({ muted: video.muted });
  pcSyncVolume();
  pcShowVolume(video);
}

function pcToggleFullscreen() {
  const wrap = $("#offlinePlayerVideoWrap");
  if (!wrap) return;
  const failed = () => pcShowFeedback("fullscreen", "全屏切换失败");
  if (document.fullscreenElement) document.exitFullscreen().catch(failed);
  else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(failed);
  else failed();
}

function pcToggleMenu(id) {
  const menu = $(id);
  if (!menu) return;
  const willShow = menu.classList.contains("hidden");
  $$("#playerControls .pc-menu").forEach((node) => node.classList.add("hidden"));
  $("#pcUpscaleMenu")?.classList.add("hidden");
  $("#pcUpscale")?.setAttribute("aria-expanded", String(willShow && id === "#pcUpscaleMenu"));
  if (willShow) {
    if (id === "#pcPlaylistMenu") pcRenderPlaylist();
    if (id === "#pcSpeedMenu") pcSyncSpeed();
    menu.classList.remove("hidden");
  }
  pcWake();
}

function pcStep(direction) {
  const { files, index } = pcPlaylist();
  const target = index >= 0 && files[index + direction];
  const icon = direction < 0 ? "back" : "forward";
  if (!target) {
    pcShowFeedback(icon, index < 0 ? "暂无可切换的集数" : direction < 0 ? "没有上一集了" : "没有下一集了");
    return;
  }
  const online = window.onlinePlayback?.current;
  pcSelectEpisode(target.id);
  if (online && (target.playable === false || target.stream)) return;
  const label = online ? onlineEpisodeLabel(online, target) : pcLocalEpisodeLabel(target.episode_key);
  pcShowFeedback(icon, "正在切换 · " + label);
}

// 自动连播：播完一集就顺着播放列表往下走。本地文件缺失的不连贯，
// 就不硬跳（否则会弹「文件找不到了」）；最后一集自然停住。
function pcAutoAdvance({ afterRating = false } = {}) {
  if (!$("#offlinePlayer")?.open) return false;
  if (!afterRating && state.settings?.player_autoplay_next === false) return false;
  const next = pcNextPlayable();
  if (!next) return false;
  window.feelings?.willAdvance();
  pcSelectEpisode(next.id);
  return true;
}

function pcNextPlayable() {
  const { files, index } = pcPlaylist();
  const next = index >= 0 && files[index + 1];
  if (!next) return null;
  if (window.onlinePlayback?.current ? (next.playable === false || next.stream) : next.exists === false) return null;
  return next;
}

function pcPlaylist() {
  const files = window.onlinePlayback?.current?.source.episodes || pcSortedFiles();
  const id = window.onlinePlayback?.current?.episode.id ?? offlineView.playing?.id;
  return { files, index: files.findIndex((file) => String(file.id) === String(id)) };
}

function pcSelectEpisode(id) {
  if (window.onlinePlayback?.current) window.onlinePlayback.selectEpisode(id);
  else playLocalFile(id);
}

function pcRenderPlaylist() {
  const menu = $("#pcPlaylistMenu");
  if (!menu) return;
  const online = window.onlinePlayback?.current;
  const { files, index } = pcPlaylist();
  const markup = files.length
    ? files.map((file, position) => {
        const current = index === position;
        const label = online ? onlineEpisodeLabel(online, file) : pcLocalEpisodeLabel(file.episode_key);
        return `<button type="button" data-id="${escapeHtml(String(file.id))}" class="${current ? "active" : ""}">${current ? "● " : ""}${escapeHtml(label)}</button>`;
      }).join("")
    : '<p class="pc-menu-empty">还没有可播放的集</p>';
  // Avoid replacing focused playlist buttons when unrelated collection data
  // changes. Preserve scroll position when titles actually become available.
  if (menu.innerHTML !== markup) {
    const scroll = menu.scrollTop;
    menu.innerHTML = markup;
    menu.scrollTop = scroll;
  }
}

function pcRefreshEpisodes() {
  const { files, index } = pcPlaylist();
  const prev = $("#pcPrev");
  const next = $("#pcNext");
  if (prev) prev.disabled = index <= 0;
  if (next) next.disabled = index < 0 || index >= files.length - 1;
  pcRenderPlaylist();
}

function pcSyncEpisodeLabels() {
  if (!$("#offlinePlayer")?.open) return;
  const online = window.onlinePlayback?.current;
  const file = offlineView.playing;
  if (online) {
    const { catalogue, source } = online;
    pcSetTitle(catalogue.title, onlineEpisodeLabel(online), `${catalogue.ruleName} · ${source.name}`);
  } else if (file) {
    pcSetTitle(offlineView.animeName || "本地文件", pcLocalEpisodeLabel(file.episode_key), file.source_title);
  } else {
    return;
  }
  pcRenderPlaylist();
}

// 超分扩展（NijiLucid 等）会把放大后的画面画在自己的 canvas 上，同时把 <video>
// 设成 opacity:0；这时候 drawImage(video) 拿到的还是原分辨率的帧。
// 这里先找视频层里那块覆盖画布（排除弹幕层和字幕层），有就用它。
function pcUpscaleCanvas(video) {
  // 扩展一般把画布塞进 video 的父元素；万一是塞到播放器容器（旧结构/别的扩展），
  // 再往外找一层，两边都兜住。
  const roots = [video?.closest("#pcVideoSurface"), video?.parentElement, video?.closest("#offlinePlayerVideoWrap")];
  const found = [];
  for (const root of roots) {
    if (!root) continue;
    root.querySelectorAll("canvas").forEach((node) => {
      if (node.matches("#danmakuCanvas, .JASSUB, .pc-pgs, .pc-native-upscale")) return;
      if (!node.width || !node.height) return;
      if (!found.includes(node)) found.push(node);
    });
  }
  if (!found.length) return null;
  // 取面积最大的那块：超分画布是源的 N 倍，弹幕/字幕都比它小。
  const best = found.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  // 比原片还小的画布肯定不是超分结果（可能是某个扩展的 UI 浮层），
  // 用它截图反而会把画面截糊，宁可退回原视频帧。
  const native = Number(video?.videoWidth) || 0;
  if (native && best.width < native) return null;
  return best;
}

// WebGL 画布如果没开 preserveDrawingBuffer，合成之后再去读可能是一张全透明的图。
// 抽 24×14 的小样看一眼，全透明就当没抓到，退回原始视频帧。
function pcCanvasIsBlank(canvas) {
  try {
    const probe = document.createElement("canvas");
    probe.width = 24;
    probe.height = 14;
    const ctx = probe.getContext("2d");
    ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
    const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return false;
    }
    return true;
  } catch (error) {
    return true;
  }
}

// 扩展的 WebGL 画布没开 preserveDrawingBuffer：一帧合成完缓冲区就被清空，
// 这时候 drawImage 拿到的是全透明。只有在「这一帧还没提交」的 rAF 回调里读
// 才是真画面（实测：直接读 0 像素，放进 rAF 满屏有效像素）。
// 后台标签页里 rAF 根本不跑，所以配一个超时兜底，别让截图卡死。
function pcNextFrame(timeout = 220) {
  return new Promise((resolve) => {
    const frame = requestAnimationFrame(() => {
      window.clearTimeout(timer);
      resolve(true);
    });
    const timer = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      resolve(false);
    }, timeout);
  });
}

function pcReadUpscaledFrame(video, source) {
  if (pcCanvasIsBlank(source)) return null;
  try {
    return pcDrawShot(video, source);
  } catch (error) {
    return null;
  }
}

async function pcCapturePausedUpscaled(video, source) {
  const still = pcReadUpscaledFrame(video, source);
  if (still) return still;
  const position = video.currentTime;
  const ranges = video.seekable;
  const canSeek = Array.from({ length: ranges.length }, (_, index) =>
    ranges.start(index) <= position && position <= ranges.end(index)).some(Boolean);
  if (!canSeek) return null;

  // NijiLucid renders on new video frames. Seek to the same position to
  // present the paused frame again without resuming playback.
  const media = video.currentSrc;
  const deadline = performance.now() + 1000;
  video.currentTime = position;
  while (performance.now() < deadline && await pcNextFrame(deadline - performance.now())) {
    if (!video.paused || video.currentSrc !== media || video.currentTime !== position || !source.isConnected) return null;
    if (video.seeking) continue;
    const picture = pcReadUpscaledFrame(video, source);
    if (picture) return picture;
  }
  return null;
}

// 抓到超分画面就返回放大的 canvas。扩展画布不可读时返回 null。
// 播放中也不是每帧都读到（刚 seek 完、切集时可能空一两帧），所以多试几帧。
async function pcCaptureUpscaled(video, source = pcUpscaleCanvas(video)) {
  if (!source) return null;
  if (video.paused) return pcCapturePausedUpscaled(video, source);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await pcNextFrame(300)) {
      const picture = pcReadUpscaledFrame(video, source);
      if (picture) return picture;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 60));
  }
  // rAF 一直被节流（窗口不可见之类）时，用 createImageBitmap 再兜一次。
  try {
    const bitmap = await createImageBitmap(source);
    const picture = pcDrawShot(bitmap, bitmap);
    bitmap.close?.();
    if (!pcCanvasIsBlank(picture)) return picture;
  } catch (error) {
    // 忽略：交给调用方退回原始帧
  }
  return null;
}

function pcDrawShot(video, source) {
  const width = source ? (source.width || source.videoWidth) : video.videoWidth;
  const height = source ? (source.height || source.videoHeight) : video.videoHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(source || video, 0, 0, width, height);
  return canvas;
}

// 4K 的 PNG 常有 10~14MB，截图入口按 24MB 请求体放宽后能直接收；
// 只有真的超了才按面积比例缩一档（不是一刀切回 1080p，尽量保住超分后的清晰度）。
function pcShotBlob(canvas, maxBytes = 14 * 1024 * 1024) {
  const encode = (source) => new Promise((resolve, reject) => {
    source.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("浏览器没有返回图片"))), "image/png");
  });
  return (async () => {
    let current = canvas;
    let blob = await encode(current);
    for (let attempt = 0; attempt < 3 && blob.size > maxBytes && current.width > 1600; attempt += 1) {
      const scale = Math.max(0.6, Math.sqrt((maxBytes / blob.size)) * 0.94);
      const scaled = document.createElement("canvas");
      scaled.width = Math.round(current.width * scale);
      scaled.height = Math.round(current.height * scale);
      scaled.getContext("2d").drawImage(current, 0, 0, scaled.width, scaled.height);
      current = scaled;
      blob = await encode(current);
    }
    // 带上最终尺寸：缩过图的话外面要按实际存的尺寸提示，不能报原始大小。
    return { blob, width: current.width, height: current.height };
  })();
}

async function pcCaptureScreenshot(video, seconds) {
  const paused = video.paused;
  const media = video.currentSrc;
  const mediaLoad = pcMediaLoad;
  const builtIn = pcUpscaleSession?.capture();
  const upscaleCanvas = builtIn ? null : pcUpscaleCanvas(video);
  const original = !builtIn && paused ? pcDrawShot(video, null) : null;
  const enhanced = builtIn || (upscaleCanvas ? await pcCaptureUpscaled(video, upscaleCanvas) : null);
  if (mediaLoad !== pcMediaLoad || video.currentSrc !== media ||
      (paused && (!video.paused || video.currentTime !== seconds))) {
    throw new Error("画面已切换，请重新截图");
  }
  const shot = await pcShotBlob(enhanced || original || pcDrawShot(video, null));
  return { ...shot, upscaled: Boolean(enhanced), usedOriginal: Boolean(upscaleCanvas && !enhanced) };
}

let pcClipboardShotVersion = 0;

async function pcCopyScreenshot(shot) {
  const version = ++pcClipboardShotVersion;
  if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write) {
    return " · 当前浏览器无法复制图片到剪贴板";
  }
  // Start the clipboard write in the shortcut event, before frame retrieval
  // and PNG encoding finish. Save and copy both consume the same PNG.
  const png = shot.then(({ blob }) => {
    if (version !== pcClipboardShotVersion) throw new Error("已有更新的截图");
    return blob;
  });
  png.catch(() => {}); // The browser may reject the write before reading the PNG.
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return version === pcClipboardShotVersion ? " · 已复制到剪贴板" : "";
  } catch (error) {
    return version === pcClipboardShotVersion ? " · 复制到剪贴板失败" : "";
  }
}

async function pcScreenshot({ copy = false, bookmark = false, edit = false } = {}) {
  const video = $("#offlineVideo");
  if (!video || !video.videoWidth || video.readyState < 2 || video.seeking) {
    toast("视频还没准备好，先等画面出来再截图", "error");
    return;
  }
  const online = window.onlinePlayback?.current;
  const anime = online?.catalogue.title || offlineView.animeName || "动漫";
  const episode = online ? onlineEpisodeLabel(online) : episodeLabelOf(offlineView.playing?.episode_key) || "第0集";
  const seconds = video.currentTime;
  const scene = window.handbookScenes?.prepare({ anime, episode, seconds, bookmark, edit });
  const capture = pcCaptureScreenshot(video, seconds);
  const clipboard = copy ? pcCopyScreenshot(capture) : "";
  let shot;
  try {
    shot = await capture;
  } catch (error) {
    if (scene) return scene("");
    toast(`截图失败：${error.message || error}`, "error");
    return;
  }
  let relative = "";
  const { blob, width, height, upscaled, usedOriginal } = shot;
  const sizeTag = upscaled ? `超分 ${width}×${height} · ` : "";
  const shotNote = usedOriginal ? "（未取得超分帧，已保存原画）" : "";
  // 先进媒体库的图片库（按番名分文件夹、按模板命名）；后台不可用时退回浏览器下载。
  try {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("读取截图失败"));
      reader.readAsDataURL(blob);
    });
    const result = await api("/api/offline/screenshot", {
      method: "POST",
      body: JSON.stringify({ anime, episode, seconds, data }),
    });
    relative = result.relative;
    toast(`已存入媒体库 · ${sizeTag}图片：「${result.folder}」/ ${result.name}${shotNote}${await clipboard}`);
  } catch (error) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = pcFormatTime(seconds).replace(/:/g, "-");
    link.href = url;
    link.download = `${anime} ${episode} ${stamp}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`入库失败（${error.message || error}），已改为下载到浏览器${shotNote}${await clipboard}`, "error");
  }
  if (scene) await scene(relative);
}

function pcSendDanmaku() {
  const input = $("#dmSendInput");
  const text = String(input?.value || "").trim();
  if (!text || typeof dmSendMine !== "function") return;
  if (dmSendMine(text)) {
    input.value = "";
    toast(danmakuView.settings.enabled ? "弹幕已发出（保存在本机）" : "已记录；弹幕当前隐藏，开启后可见");
  }
}

// 播放器快捷键的动作表：id 必须和 keyboard.js 里的 player_* 一一对应。
const PC_SHORTCUT_RUNNERS = {
  player_play_pause: () => pcTogglePlay(),
  player_rewind: () => pcSeekBy(-5),
  player_forward: () => pcSeekBy(5),
  player_skip: () => pcSeekBy(pcLoadPrefs().skip),
  player_rating: () => window.feelings?.toggleRating(),
  player_review: () => window.feelings?.writeReview(),
  player_rate_previous: () => window.feelings?.ratePrevious(),
  player_prev: () => pcStep(-1),
  player_next: () => pcStep(1),
  player_volume_up: () => pcVolumeBy(0.05),
  player_volume_down: () => pcVolumeBy(-0.05),
  player_mute: () => pcToggleMute(),
  player_fullscreen: () => pcToggleFullscreen(),
  player_danmaku: () => {
    const toggle = $("#offlineDanmakuToggle");
    if (!toggle || toggle.disabled) return;
    toggle.click();
    pcShowFeedback("danmaku", toggle.getAttribute("aria-pressed") === "true" ? "弹幕已开启" : "弹幕已关闭");
  },
  player_scene: () => pcScreenshot({bookmark:true}),
  player_scene_edit: () => pcScreenshot({bookmark:true,edit:true}),
  player_screenshot: () => pcScreenshot(),
  player_screenshot_copy: () => pcScreenshot({ copy: true }),
  player_speed_up: () => pcStepSpeed(1),
  player_speed_down: () => pcStepSpeed(-1),
  player_speed_1: () => pcApplySpeed(1),
  player_speed_2: () => pcApplySpeed(2),
  player_speed_3: () => pcApplySpeed(3),
};

// 播放器里的「快捷键」说明：按当前绑定生成，用户改过键位也不会说错。
function pcRenderShortcutHelp() {
  const list = $("#pcShortcutHelpList");
  if (!list || typeof SHORTCUT_ACTIONS === "undefined" || typeof keyboardPreferences !== "function") return;
  const preferences = keyboardPreferences();
  const keysOf = (id) => {
    const item = preferences.bindings[id];
    if (!preferences.enabled || !item?.enabled) return "";
    return item.keys.map((key) => `<b>${shortcutLabel(key)}</b>`).join(" / ");
  };
  const lines = [
    ["player_play_pause", "player_rewind", "player_forward", "player_skip"],
    ["player_volume_up", "player_volume_down", "player_mute", "player_fullscreen"],
    ["player_prev", "player_next", "player_danmaku"],
    ["player_rating", "player_review", "player_rate_previous"],
    ["player_screenshot", "player_screenshot_copy", ...(window.handbookScenes?.separate ? ["player_scene","player_scene_edit"] : [])],
    ["player_speed_down", "player_speed_up", "player_speed_1", "player_speed_2", "player_speed_3"],
  ];
  list.innerHTML = lines.map((ids) => {
    const parts = ids
      .map((id) => ({ action: SHORTCUT_ACTIONS.find((row) => row.id === id), keys: keysOf(id) }))
      .filter((row) => row.action && row.keys)
      .map((row) => `${row.keys} ${row.action.name.replace(/（.*?）/, "")}`);
    return parts.length ? `<li>${parts.join(" · ")}</li>` : "";
  }).filter(Boolean).join("") || '<li>播放器快捷键已全部关闭，可在设置里重新启用。</li>';
}

function pcApplySpeed(rate) {
  const video = $("#offlineVideo");
  if (!video || !PC_SPEEDS.includes(rate)) return;
  if (pcForwardHold) pcForwardRelease(true);
  video.playbackRate = rate;
  pcSavePrefs({ speed: rate });
  pcSyncSpeed();
  pcShowFeedback("speed", "倍速 " + video.playbackRate + "×");
}

function pcStepSpeed(delta) {
  const video = $("#offlineVideo");
  if (!video) return;
  const index = PC_SPEEDS.indexOf(video.playbackRate);
  const next = Math.min(PC_SPEEDS.length - 1, Math.max(0, (index < 0 ? PC_SPEEDS.indexOf(1) : index) + delta));
  pcApplySpeed(PC_SPEEDS[next]);
}

// 当前按键命中哪个播放器动作；读用户的快捷键配置，读不到就退回默认键位。
function pcShortcutActionFor(event) {
  if (typeof shortcutKey !== "function" || typeof keyboardPreferences !== "function") return "";
  const preferences = keyboardPreferences();
  if (!preferences.enabled) return "";
  const key = shortcutKey(event);
  if (!key) return "";
  const match = SHORTCUT_ACTIONS.find((action) => action.scope === "player"
    && (!action.id.startsWith("player_scene") || window.handbookScenes?.separate)
    && preferences.bindings[action.id]?.enabled
    && preferences.bindings[action.id].keys.includes(key));
  return match?.id || "";
}

function pcInit() {
  if (pcInit.bound) return;
  pcInit.bound = true;
  const video = $("#offlineVideo");
  const wrap = $("#offlinePlayerVideoWrap");
  const bar = $("#pcProgress");
  if (!video || !wrap || !bar) return;

  $("#pcPlay")?.addEventListener("click", pcTogglePlay);
  $("#pcPrev")?.addEventListener("click", () => pcStep(-1));
  $("#pcNext")?.addEventListener("click", () => pcStep(1));
  $("#pcFullscreen")?.addEventListener("click", pcToggleFullscreen);
  $("#pcMute")?.addEventListener("click", pcToggleMute);
  $("#pcPip")?.addEventListener("click", () => {
    if (!document.pictureInPictureEnabled) {
      toast("这个浏览器不支持画中画", "error");
      return;
    }
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else video.requestPictureInPicture().catch((error) => toast(`画中画没打开：${error.message || error}`, "error"));
  });
  $("#pcSpeed")?.addEventListener("click", () => pcToggleMenu("#pcSpeedMenu"));
  $("#pcPlaylist")?.addEventListener("click", () => pcToggleMenu("#pcPlaylistMenu"));
  $("#pcUpscale")?.addEventListener("click", () => pcToggleMenu("#pcUpscaleMenu"));
  $("#pcUpscaleMenu")?.addEventListener("click", (event) => {
    const mode = event.target.closest("[data-upscale]")?.dataset.upscale;
    if (!PC_UPSCALE_MODES.includes(mode)) return;
    pcSavePrefs({ upscale: mode });
    pcStartUpscale(video);
    $("#pcUpscale")?.focus();
    pcToggleMenu("#pcUpscaleMenu");
  });
  const upscale = pcLoadPrefs().upscale;
  pcUpscaleUI(upscale, upscale === "off" ? PC_UPSCALE_OFF_LABEL : "等待视频载入…");
  $("#pcSpeedMenu")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-rate]");
    if (!item) return;
    pcApplySpeed(Number(item.dataset.rate));
    $("#pcSpeedMenu")?.classList.add("hidden");
  });
  $("#pcPlaylistMenu")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-id]");
    if (!item) return;
    $("#pcPlaylistMenu")?.classList.add("hidden");
    pcSelectEpisode(window.onlinePlayback?.current ? item.dataset.id : Number(item.dataset.id));
  });
  $("#pcScreenshot")?.addEventListener("click", () => pcScreenshot());
  $(".pc-shortcuts")?.addEventListener("toggle", (event) => {
    if (event.target.open) pcRenderShortcutHelp();
  });
  // 顶栏快进按钮（Kazumi 式）：单击跳 skip 秒，长按 500ms 弹「跳过秒数」对话框。
  pcApplySkipUI();
  let pcSkipPressTimer = 0;
  let pcSkipLongPressed = false;
  $("#pcSkipForward")?.addEventListener("click", () => {
    if (pcSkipLongPressed) { pcSkipLongPressed = false; return; }
    pcSeekBy(pcLoadPrefs().skip, true);
  });
  $("#pcSkipForward")?.addEventListener("pointerdown", () => {
    pcSkipLongPressed = false;
    pcSkipPressTimer = setTimeout(() => {
      pcSkipLongPressed = true;
      pcOpenSkipDialog();
    }, 500);
  });
  ["pointerup", "pointerleave", "pointercancel"].forEach((type) => {
    $("#pcSkipForward")?.addEventListener(type, () => clearTimeout(pcSkipPressTimer));
  });
  $("#pcSkipForward")?.addEventListener("contextmenu", (event) => event.preventDefault());
  // 长按后 click 可能被模态弹窗吞掉，抑制标志要在弹窗关闭时复位，
  // 否则下一次点击（尤其键盘触发的、不带 pointerdown）会被误吃。
  $("#pcSkipModal")?.addEventListener("close", () => { pcSkipLongPressed = false; });
  $("#pcSkipInput")?.addEventListener("input", (event) => {
    event.target.value = event.target.value.replace(/\D+/g, "").slice(0, 3);
  });
  $("#pcSkipSave")?.addEventListener("click", () => {
    const value = Math.min(600, Math.max(1, parseInt($("#pcSkipInput")?.value, 10) || 0));
    const holdSpeed = Number($("#pcHoldSpeedInput")?.value) || 2;
    if (value) {
      pcSavePrefs({ skip: value, holdSpeed });
      pcApplySkipUI();
      toast(`快进秒数 ${value} 秒，按住加速 ${holdSpeed}x`);
    }
    $("#pcSkipModal")?.close();
  });
  $("#dmSendButton")?.addEventListener("click", pcSendDanmaku);
  $("#dmSendInput")?.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      pcSendDanmaku();
    }
  });
  $("#pcVolume")?.addEventListener("input", (event) => {
    video.muted = false;
    video.volume = Number(event.target.value);
    pcSavePrefs({ volume: video.volume, muted: video.muted });
    pcSyncVolume();
    pcShowVolume(video);
  });

  // 进度条：点按/拖动跳转；悬停显示时间。
  const tooltip = $("#pcTooltip");
  const hideSeekPreview = () => { tooltip.hidden = true; };
  const updateSeekPreview = (event, seek = false) => {
    const rect = bar.getBoundingClientRect();
    if (!rect.width || !Number.isFinite(video.duration) || video.duration <= 0) {
      hideSeekPreview();
      return;
    }
    const offset = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
    const seconds = offset / rect.width * video.duration;
    if (seek) video.currentTime = seconds;
    const label = pcFormatTime(seconds);
    if (tooltip.textContent !== label) tooltip.textContent = label;
    tooltip.hidden = false;
    const edge = Math.min(rect.width / 2, tooltip.offsetWidth / 2);
    bar.style.setProperty("--pc-hover-x", `${offset}px`);
    bar.style.setProperty("--pc-preview-x", `${Math.min(rect.width - edge, Math.max(edge, offset))}px`);
  };
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pcSeeking = true;
    bar.setPointerCapture(event.pointerId);
    updateSeekPreview(event, true);
  });
  bar.addEventListener("pointermove", (event) => updateSeekPreview(event, pcSeeking));
  bar.addEventListener("pointerup", (event) => {
    if (!pcSeeking) return;
    updateSeekPreview(event, true);
    pcSeeking = false;
    pcWake();
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (event.pointerType !== "mouse" || !bar.contains(hit)) hideSeekPreview();
  });
  bar.addEventListener("pointerleave", () => {
    if (!pcSeeking) hideSeekPreview();
  });
  bar.addEventListener("lostpointercapture", () => {
    if (!pcSeeking) return;
    pcSeeking = false;
    hideSeekPreview();
    pcWake();
  });
  video.addEventListener("emptied", hideSeekPreview);

  video.addEventListener("timeupdate", pcSync);
  video.addEventListener("progress", pcSync);
  video.addEventListener("durationchange", pcSync);
  video.addEventListener("loadedmetadata", pcSyncPlayState);
  video.addEventListener("play", pcSyncPlayState);
  video.addEventListener("pause", pcSyncPlayState);
  video.addEventListener("ended", pcSyncPlayState);
  video.addEventListener("volumechange", pcSyncVolume);
  video.addEventListener("ratechange", pcSyncSpeed);

  // 点画面 = 播放/暂停；双击 = 全屏（Kazumi 习惯）。
  let pcClickTimer = 0;
  wrap.addEventListener("click", (event) => {
    pcWake();
    if (event.target.closest("button, input, select, .danmaku-panel, .pc-progress, .pc-menu")) return;
    window.clearTimeout(pcClickTimer);
    pcClickTimer = window.setTimeout(() => pcTogglePlay(), 220);
  });
  wrap.addEventListener("dblclick", (event) => {
    if (event.target.closest("button, input, select, .danmaku-panel, .pc-progress, .pc-menu")) return;
    window.clearTimeout(pcClickTimer);
    pcToggleFullscreen();
  });

  // 播放与暂停时都按同一段空闲时间隐藏控制栏。
  wrap.addEventListener("mousemove", pcWake);
  wrap.addEventListener("pointerdown", pcWake);
  wrap.addEventListener("focusin", pcWake);
  wrap.addEventListener("focusout", pcWake);
  wrap.addEventListener("fullscreenchange", (event) => {
    pcWake();
    if (event.target === wrap) pcShowFeedback("fullscreen", document.fullscreenElement === wrap ? "已全屏" : "已退出全屏");
  });
  $("#offlinePlayer")?.addEventListener("close", (event) => {
    if (!event.currentTarget.open) {
      pcHideFeedback();
      window.clearTimeout(pcIdleTimer);
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".pc-pop-host")) {
      const menus = $$("#playerControls .pc-menu:not(.hidden), #pcUpscaleMenu:not(.hidden)");
      menus.forEach((node) => node.classList.add("hidden"));
      $("#pcUpscale")?.setAttribute("aria-expanded", "false");
      if (menus.length) pcWake();
    }
  });

  // 快捷键：按键映射统一来自 设置 → 快捷键（keyboard.js 的 SHORTCUT_ACTIONS，
  // scope=player）。这里只负责把动作 id 派发到播放器函数，键位不再写死在 switch 里，
  // 用户在设置里改/禁用都能生效。
  let lastVolumeKey = -Infinity;
  document.addEventListener("keydown", (event) => {
    if (!$("#offlinePlayer")?.open || document.querySelector("dialog:modal") || pcSeeking) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (document.querySelector(".scene-dialog[open]")) return;
    const actionId = pcShortcutActionFor(event);
    if (!actionId) return;
    // 快进键要分辨「轻点」和「按住」，单独走一套，其余动作仍然一次一下。
    if (actionId === "player_forward") {
      event.preventDefault();
      pcForwardPress(event.repeat);
      pcWake();
      return;
    }
    const handler = PC_SHORTCUT_RUNNERS[actionId];
    if (!handler) return;
    event.preventDefault();
    if (actionId === "player_volume_up" || actionId === "player_volume_down") {
      const now = performance.now();
      if (event.repeat && now - lastVolumeKey < 90) return;
      lastVolumeKey = now;
    } else if (event.repeat) return;
    handler(video);
    pcWake();
  });

  document.addEventListener("keyup", (event) => {
    if (!$("#offlinePlayer")?.open) return;
    if (pcShortcutActionFor(event) === "player_forward") pcForwardRelease();
  });
  // 松手事件会在窗口失焦后丢失，兜一层，别让倍速卡在加速档上。
  // 这几个入口都按「取消」处理：只还原倍速，不当成轻点去跳 5 秒。
  window.addEventListener("blur", () => pcForwardRelease(true));
  document.addEventListener("visibilitychange", () => { if (document.hidden) pcForwardRelease(true); });
  $("#offlinePlayer")?.addEventListener("close", () => pcForwardRelease(true));

  // 控件收起后键盘用户仍能把它叫回来：按 Tab 先唤醒控制栏（visibility:hidden
  // 的控件拿不到焦点，得先让它显形，再按一次 Tab 才能到达）。
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || !$("#offlinePlayer")?.open) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    pcWake();
  });

  const prefs = pcLoadPrefs();
  video.volume = prefs.volume;
  video.muted = prefs.muted;
  video.playbackRate = prefs.speed;
  const speedMenu = $("#pcSpeedMenu");
  if (speedMenu) {
    // 只显示倍率，和菜单里其它档位一致；以前 1x 后面还跟一个「正常」，看着像两种信息。
    speedMenu.innerHTML = PC_SPEEDS.map(
      (rate) => `<button type="button" data-rate="${rate}"><span>${rate}x</span></button>`,
    ).join("");
  }
  pcSyncVolume();
  pcSyncSpeed();
  pcRefreshEpisodes();
}

function formatSpeed(bytes) {
  const value = Number(bytes || 0);
  if (value <= 0) return "0 B";
  if (value >= 1 << 20) return `${(value / (1 << 20)).toFixed(1)} MB`;
  if (value >= 1 << 10) return `${(value / (1 << 10)).toFixed(0)} KB`;
  return `${value} B`;
}

function formatEta(seconds) {
  const value = Number(seconds || 0);
  if (value <= 0) return "";
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分`;
  return `${value} 秒`;
}

async function retryWebEpisode(mediaId) {
  const button = $(`#offlineLocalList [data-retry="${mediaId}"]`);
  if (button) { button.disabled = true; button.textContent = "重试中…"; }
  try {
    await api("/api/offline/web-retry", {
      method: "POST",
      body: JSON.stringify({ media_id: Number(mediaId) }),
    });
    toast("已加入重试队列");
    refreshOfflineLocal();
  } catch (error) {
    if (button) { button.disabled = false; button.textContent = "重试下载"; }
    toast(error.message || "重试失败", "error");
  }
}

async function retryEpisodeArchive(mediaId) {
  const button = $(`#offlineLocalList [data-retry="${mediaId}"]`);
  if (button) { button.disabled = true; button.textContent = "整理中…"; }
  try {
    await api("/api/offline/retry", {
      method: "POST",
      body: JSON.stringify({ media_id: Number(mediaId) }),
    });
    toast("已重新开始整理，稍等一下");
    window.setTimeout(refreshOfflineLocal, 1500);
  } catch (error) {
    if (button) { button.disabled = false; button.textContent = "重试归档"; }
    toast(error.message || "重试失败", "error");
  }
}

async function taskAction(mediaId, action) {
  try {
    await api("/api/offline/task", {
      method: "POST",
      body: JSON.stringify({ media_id: Number(mediaId), action }),
    });
    toast(action === "pause" ? "已暂停" : "已继续");
    refreshOfflineLocal();
  } catch (error) {
    toast(error.message || "操作失败", "error");
  }
}

let subscriptionAutoDownloadRevision = 0;
let subscriptionAutoDownloadSaving = false;

function syncSubscriptionAutoDownload(checked) {
  $("#offlineAutoFollow").checked = checked;
  $("#libAutoFollow").checked = checked;
}

async function saveSubscriptionAutoDownload(event) {
  if (subscriptionAutoDownloadSaving) return;
  const checked = event.currentTarget.checked;
  subscriptionAutoDownloadSaving = true;
  subscriptionAutoDownloadRevision += 1;
  const controls = [$("#offlineAutoFollow"), $("#libAutoFollow")];
  controls.forEach(control => { control.disabled = true; });
  syncSubscriptionAutoDownload(checked);
  try {
    const result = await api("/api/offline/settings", {
      method: "POST",
      body: JSON.stringify({ auto_follow: checked }),
    });
    syncSubscriptionAutoDownload(result.config?.auto_follow ?? checked);
    toast(checked ? "已开启订阅新集自动下载" : "已关闭订阅新集自动下载");
  } catch (error) {
    syncSubscriptionAutoDownload(!checked);
    toast(`自动下载设置保存失败：${error.message || error}`, "error");
  } finally {
    subscriptionAutoDownloadSaving = false;
    controls.forEach(control => { control.disabled = false; });
  }
}

let savedPlaybackTls = null;
function resetPlaybackTlsSettings() {
  const mode = $("#playbackTlsMode");
  const hosts = $("#playbackTlsHosts");
  if (!mode || !hosts || !savedPlaybackTls) return;
  mode.disabled = hosts.disabled = false;
  mode.value = savedPlaybackTls.playback_tls;
  hosts.value = savedPlaybackTls.playback_hosts;
  mode.onchange = () => $("#playbackTlsSites").classList.toggle("hidden", mode.value !== "sites");
  mode.onchange();
}

async function savePlaybackTlsSettings() {
  if (!savedPlaybackTls) return true;
  const playback_tls = $("#playbackTlsMode").value;
  const playback_hosts = $("#playbackTlsHosts").value.trim();
  if (playback_tls === savedPlaybackTls.playback_tls && playback_hosts === savedPlaybackTls.playback_hosts) return true;
  const scope = playback_tls === "compat" ? "所有播放来源" : playback_tls === "sites" ? playback_hosts : "";
  if (scope && !confirm("以下播放来源将跳过证书校验，可能被冒充。确认继续？\n" + scope)) return false;
  const data = await api("/api/offline/settings", {
    method: "POST", body: JSON.stringify({playback_tls, playback_hosts}),
  });
  if (data.config?.playback_tls !== playback_tls) throw new Error("证书设置未保存，请重启桌面端后重试");
  savedPlaybackTls = data.config;
  resetPlaybackTlsSettings();
  return true;
}

const OFFLINE_EDIT_FIELDS = {
  scene_mode: ["offlineSceneMode", "off"],
  cleanup_enabled: ["offlineCleanupEnabled", false],
  cleanup_moves: ["offlineCleanupMoves", "1>4"],
  follow_mode: ["offlineFollowMode", "new"],
  follow_retries: ["offlineFollowRetries", 3],
  // 网站资源下载的并发（设置 › 媒体库）：和目录一起走「保存媒体库设置」。
  web_fallback: ["offlineWebFallback", false],
  parallel_episodes: ["offlineParallelEpisodes", 1],
  segment_workers: ["offlineSegmentWorkers", 4],
  media_root: ["offlineMediaRoot", ""],
  download_root: ["offlineDownloadRoot", ""],
  screenshot_root: ["offlineScreenshotRoot", ""],
  screenshot_name_format: ["offlineScreenshotName", ""],
  qb_host: ["offlineQbHost", "127.0.0.1"],
  qb_port: ["offlineQbPort", 8080],
  qb_category: ["offlineQbCategory", "AnimeHandbook"],
  seed_after_done: ["offlineSeedAfter", true],
};
let offlineSavedSettings = null;
let offlineSettingsBusy = false;

function readOfflineSettingsDraft() {
  return Object.fromEntries(Object.entries(OFFLINE_EDIT_FIELDS).map(([key, [id]]) => {
    const input = document.getElementById(id);
    const value = input.type === "checkbox" ? input.checked
      : input.type === "number" ? input.valueAsNumber
      : input.dataset.numeric === "1" ? Number(input.value)
      : input.value.trim();
    return [key, value];
  }));
}

function offlineScreenshotExample(template) {
  const values = { anime: "番剧名", episode: "第03集", time: "12-34", date: "20261116", datetime: "20261116-203015" };
  const name = (template || "{episode}_{time}").replace(/\{([^}]*)\}/g, (_, token) => Object.hasOwn(values, token) ? values[token] : "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().replace(/^[ .]+|[ .]+$/g, "");
  return `示例 ${name.slice(0, 120) || "截图"}.png`;
}

function renderCleanupRules(draft) {
  const panel = $("#offlineCleanupRules");
  panel.hidden = !draft.cleanup_enabled;
  if (panel.hidden) return;
  const names = ["在看", "想看", "搁置", "看过", "抛弃"];
  const table = $("table", panel);
  if (!table.rows.length) {
    table.innerHTML = `<thead><tr><th>从 ↓ 到 →</th>${names.map(name => `<th scope="col">${name}</th>`).join("")}</tr></thead>
      <tbody>${names.map((from, i) => `<tr><th scope="row">${from}</th>${names.map((to, j) =>
        i === j ? "<td>—</td>" : `<td><label title="${from} → ${to}"><input type="checkbox" aria-label="从${from}移到${to}" value="${i + 1}>${j + 1}"></label></td>`
      ).join("")}</tr>`).join("")}</tbody>`;
    table.addEventListener("change", () => {
      $("#offlineCleanupMoves").value = [...table.querySelectorAll("input:checked")].map(box => box.value).join(",");
      renderOfflineSettingsDraft();
    });
  }
  const moves = new Set(draft.cleanup_moves.split(",").filter(Boolean));
  for (const box of table.querySelectorAll("input")) {
    box.checked = moves.has(box.value);
    box.disabled = offlineSettingsBusy || $("#offlineCleanupEnabled").disabled;
  }
  $("output", panel).textContent = names.map((from, i) => {
    const targets = names.filter((_, j) => moves.has(`${i + 1}>${j + 1}`));
    return targets.length ? `${from} → ${targets.join("、")}` : "";
  }).filter(Boolean).join("　 /　 ") || "请至少勾选一种移动方式";
}

function renderOfflineSettingsDraft() {
  if (!offlineSavedSettings) return;
  const draft = readOfflineSettingsDraft();
  renderCleanupRules(draft);
  const changes = Object.keys(draft).filter(key => draft[key] !== offlineSavedSettings[key]);
  $$("[data-offline-value]").forEach(row => {
    const key = row.dataset.offlineValue;
    const badge = $(".offline-draft-badge", row);
    badge.hidden = !changes.includes(key);
    badge.textContent = draft[key] ? "未保存" : "未保存 · 改用默认";
  });
  $("#offlineScreenshotDraftExample").textContent = offlineScreenshotExample(draft.screenshot_name_format);
  $("#offlineSettingsDraftStatus").textContent = changes.length ? `有 ${changes.length} 项修改待保存` : "所有改动均已保存";
  $("#offlineSaveSettings").disabled = offlineSettingsBusy || !changes.length;
  $("#offlineMigrate").disabled = offlineSettingsBusy;
}

function renderOfflineDirectoryHints(paths = {}, config = offlineSavedSettings) {
  for (const [id, key] of [["offlineMediaHint", "media_root"], ["offlineDownloadHint", "download_root"], ["offlineScreenshotHint", "screenshot_root"]]) {
    const value = document.getElementById(id);
    value.textContent = paths[key] || "未能读取目录";
    const badge = $(".offline-value-source", value.closest(".offline-value-field"));
    badge.textContent = config && paths[key] ? (config[key] ? "自定义" : "默认") : "";
  }
}

function applyOfflineSavedSettings(data, submitted = null) {
  const current = readOfflineSettingsDraft();
  const config = data.config;
  offlineSavedSettings = Object.fromEntries(Object.entries(OFFLINE_EDIT_FIELDS).map(([key, [id, fallback]]) => {
    const value = config[key] ?? fallback;
    const input = document.getElementById(id);
    if (!submitted || current[key] === submitted[key]) {
      if (input.type === "checkbox") input.checked = value;
      else input.value = value;
    }
    return [key, value];
  }));
  window.handbookScenes?.configure(config.scene_mode);
  renderOfflineDirectoryHints(data.paths, config);
  const format = config.screenshot_name_format;
  $("#offlineScreenshotNameCurrent").textContent = format || "{episode}_{time}";
  $('[data-offline-value="screenshot_name_format"] .offline-value-source').textContent = format ? "自定义" : "默认";
  $("#offlineScreenshotExample").textContent = offlineScreenshotExample(format);
  renderOfflineSettingsDraft();
}

async function loadOfflineSettings() {
  if (offlineSettingsBusy) return;
  const status = "#offlineSettingsStatus";
  const retry = $("#offlineReloadSettings");
  retry.hidden = true;
  const inputs = Object.values(OFFLINE_EDIT_FIELDS).map(([id]) => document.getElementById(id));
  inputs.forEach(input => { input.disabled = true; });
  offlineStatus(status, "读取设置…");
  try {
    const revision = subscriptionAutoDownloadRevision;
    const data = await api("/api/offline/settings");
    applyOfflineSavedSettings(data, offlineSavedSettings);
    if (!savedPlaybackTls && data.config.playback_tls) {
      savedPlaybackTls = data.config;
      resetPlaybackTlsSettings();
    }
    if (!subscriptionAutoDownloadSaving && revision === subscriptionAutoDownloadRevision) {
      syncSubscriptionAutoDownload(data.config.auto_follow === true);
    }
    const writable = data.writable || {};
    offlineStatus(status, writable.ok ? "" : writable.error || "目录不可写", !writable.ok);
  } catch (error) {
    $("#offlineSettingsDraftStatus").textContent = "未能读取当前设置";
    offlineStatus(status, error.message || "读取设置失败", true);
    retry.hidden = false;
    return;
  }
  inputs.forEach(input => { input.disabled = false; });
  renderOfflineSettingsDraft();
}

async function saveOfflineSettings() {
  if (offlineSettingsBusy || !offlineSavedSettings) return;
  const draft = readOfflineSettingsDraft();
  if (draft.cleanup_enabled && !draft.cleanup_moves) {
    showSettingsSection("offline", "#offlineCleanupRules");
    toast("请至少勾选一种触发清理的移动方式", "error");
    return;
  }
  if (draft.cleanup_enabled && (!offlineSavedSettings.cleanup_enabled ||
      draft.cleanup_moves !== offlineSavedSettings.cleanup_moves) &&
      !confirm(`以下移动会永久删除本番已入库的视频，不进回收站，移动时不再询问。包含映射到这些分类的自定义收藏夹。\n\n${$("#offlineCleanupRules output").textContent}\n\n确认保存？`)) return;
  if (draft.follow_mode === "season" && offlineSavedSettings.follow_mode !== "season" &&
      !confirm("整季补集会对所有启用的订阅补下载历史集，可能占用较多流量和磁盘空间。升级前的删除记录无法识别，确认开启？")) return;
  const invalid = [
    [!draft.qb_host, "offlineQbHost", "请输入 qBittorrent 主机。"],
    [!$("#offlineQbPort").checkValidity(), "offlineQbPort", "端口请输入 1 到 65535 之间的整数。"],
    [!draft.qb_category, "offlineQbCategory", "请输入下载任务分类。"],
  ].find(([failed]) => failed);
  if (invalid) {
    showSettingsSection("offline", `#${invalid[1]}`);
    toast(invalid[2], "error");
    return;
  }
  const status = "#offlineSettingsStatus";
  offlineSettingsBusy = true;
  renderOfflineSettingsDraft();
  offlineStatus(status, "保存中…");
  try {
    const data = await api("/api/offline/settings", {
      method: "POST",
      body: JSON.stringify(draft),
    });
    applyOfflineSavedSettings(data, draft);
    const writable = data.writable || {};
    offlineStatus(status, writable.ok ? "" : writable.error || "已保存，但目录不可写", !writable.ok);
    toast("媒体库设置已保存");
  } catch (error) {
    offlineStatus(status, error.message || "保存失败", true);
    toast(error.message || "保存失败", "error");
  } finally {
    offlineSettingsBusy = false;
    renderOfflineSettingsDraft();
  }
}


async function subscribeFromResult(index) {
  const item = offlineVisibleItems()[index];
  if (!item) return;
  const keyword = $("#offlineQuery").value.trim();
  if (!keyword) return;
  const who = item.group || "这个关键词";
  try {
    const data = await api("/api/offline/subscribe", {
      method: "POST",
      body: JSON.stringify({
        anime_id: offlineSearchTargetId(),
        keyword,
        group_name: item.group || "",
        enabled: true,
      }),
    });
    // 自动追番默认是关的。没开的时候说「已订阅就会自动下」是空头支票，
    // 必须把「还要去设置里打开总开关」讲出来。
    const autoFollow = Boolean(data && data.auto_follow);
    toast(
      autoFollow
        ? `已订阅「${who}」的新集`
        : `已订阅「${who}」；到 设置 → 媒体库 → 订阅 开启「自动下载订阅的新集」后才会自动下载`,
    );
  } catch (error) {
    toast(error.message || "订阅失败", "error");
  }
}

async function checkSubscriptions() {
  try {
    const data = await api("/api/offline/check", {
      method: "POST",
      timeoutMs: 120000,
      body: JSON.stringify({ force: true }),
    });
    const downloaded = Number(data.downloaded || 0);
    const checked = Number(data.checked || 0);
    const failure = data.items?.find(item => item.status === "error");
    if (failure) toast(failure.title, "error");
    else toast(data.reason || ("检查 " + checked + " 条订阅，已提交 " + downloaded + " 集"));
    refreshOfflineLocal();
  } catch (error) {
    toast(error.message || "检查失败", "error");
  }
}


async function migrateMediaRoot() {
  if (offlineSettingsBusy) return;
  const target = $("#offlineMediaRoot").value.trim();
  if (!target) {
    toast("先在上面「媒体库目录」填目标路径", "error");
    $("#offlineMediaRoot").closest("details").open = true;
    $("#offlineMediaRoot").focus();
    return;
  }
  if (!window.confirm(`把已入库的文件复制到\n${target}\n\n复制并逐个校验大小，全部成功才切换目录；原文件保留不删。\n有任务正在下载或整理时会先拒绝，等它们完成再试。`)) return;
  const status = "#offlineMigrationStatus";
  offlineSettingsBusy = true;
  renderOfflineSettingsDraft();
  offlineStatus(status, "正在复制和校验文件…");
  try {
    const data = await api("/api/offline/migrate", {
      method: "POST",
      body: JSON.stringify({ target }),
    });
    const failed = data.failed || [];
    if (failed.length) {
      // 后端是「全做完才切换」：失败时数据库和配置都没动，副本也已经清掉。
      const reason = failed.length === 1 ? failed[0].reason : `${failed.length} 个文件没复制成功`;
      offlineStatus(status, `迁移没有执行：${reason}。新目录里的副本已清掉，媒体库仍是原目录`, true);
      toast("迁移没有执行，媒体库仍是原目录", "error");
    } else {
      const warnings = (data.warnings || []).length;
      const extra = data.fonts ? `，字体 ${data.fonts} 个` : "";
      offlineStatus(
        status,
        `已迁移 ${data.copied} 集${extra}，目录已切换${warnings ? `（${warnings} 个字体没复制过去）` : ""}`,
      );
      toast(`迁移完成：${data.copied} 集`);
      refreshOfflineLocal();
      const settings = await api("/api/offline/settings").catch(() => null);
      if (settings?.config) applyOfflineSavedSettings(settings, {media_root: target});
      else if (settings?.paths) renderOfflineDirectoryHints(settings.paths);
      else offlineStatus(status, "目录已切换，当前路径暂未刷新。请重新读取媒体库设置。", true);
      $("#offlineReloadSettings").hidden = Boolean(settings?.paths);
    }
  } catch (error) {
    offlineStatus(status, error.message || "迁移失败", true);
    toast(error.message || "迁移失败", "error");
  } finally {
    offlineSettingsBusy = false;
    renderOfflineSettingsDraft();
  }
}


// ---- 页面内字幕：jassub（libass 的 wasm 版，和弹弹play / Kazumi 同一个渲染引擎） ----
// 资源全部打包在 /vendor/jassub 下，离线可用，不依赖任何 CDN。
const JASSUB_ASSET = "/vendor/jassub";
// 预热实例先挂一个空字幕轨，等真正播放时再用 setTrack 换成这一集的字幕，
// 这样就不用为每集重新编译 2MB wasm（冷启动约 10 秒，换轨是瞬时的）。
const EMPTY_ASS = "[Script Info]\nScriptType: v4.00+\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,20,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n";

function loadJassub() {
  if (window.JASSUB) return Promise.resolve(window.JASSUB);
  if (!offlineView.jassubPromise) {
    offlineView.jassubPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${JASSUB_ASSET}/jassub.bundle.js`;
      script.onload = () => (window.JASSUB ? resolve(window.JASSUB) : reject(new Error("字幕渲染器没有正常加载")));
      script.onerror = () => reject(new Error("字幕渲染器加载失败"));
      document.head.appendChild(script);
    });
  }
  return offlineView.jassubPromise;
}

function warmSubtitleRenderer() {
  if (offlineView.subtitleBoot) return offlineView.subtitleBoot;
  const video = $("#offlineVideo");
  if (!video) return null;
  offlineView.subtitleBoot = loadJassub()
    .then((JASSUB) => {
      // 顺手把 worker/wasm/字体塞进 HTTP 缓存，避免点播放时和视频流抢连接。
      [
        "jassub-worker.bundle.js",
        "wasm/jassub-worker.js",
        "wasm/jassub-worker-modern.js",
        "wasm/jassub-worker.wasm",
        "wasm/jassub-worker-modern.wasm",
        "default.woff2",
        "noto-sans-sc-400.woff2",
      ].forEach((name) => {
        const link = document.createElement("link");
        link.rel = "prefetch";
        link.href = `${JASSUB_ASSET}/${name}`;
        document.head.appendChild(link);
      });
      const instance = new JASSUB({
        video,
        subContent: EMPTY_ASS,
        workerUrl: `${JASSUB_ASSET}/jassub-worker.bundle.js`,
        wasmWorkerUrl: `${JASSUB_ASSET}/wasm/jassub-worker.js`,
        wasmUrl: `${JASSUB_ASSET}/wasm/jassub-worker.wasm`,
        modernWasmWorkerUrl: `${JASSUB_ASSET}/wasm/jassub-worker-modern.js`,
        modernWasmUrl: `${JASSUB_ASSET}/wasm/jassub-worker-modern.wasm`,
        // 字幕组的 ASS 里写死的字体名（方正兰亭黑、思源黑体…）本机不一定有，
        // 全部回退到打包的 Noto Sans SC（OFL 授权，1.1MB，含简体中文），
        // 否则中文字幕会变成一片豆腐块。
        availableFonts: {
          "liberation sans": `${JASSUB_ASSET}/default.woff2`,
          "noto sans sc": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "noto sans cjk sc": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "source han sans": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "思源黑体": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "microsoft yahei": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "微软雅黑": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "simhei": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "黑体": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "方正兰亭黑": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
          "arial": `${JASSUB_ASSET}/noto-sans-sc-400.woff2`,
        },
        defaultFont: "noto sans sc",
        queryFonts: false,
      });
      return instance.ready.then(() => ({
        instance,
        canvas: video.parentElement?.querySelector("canvas.JASSUB") || null,
        enabled: true,
        fileId: 0,
      }));
    })
    .catch((error) => {
      console.warn("字幕渲染器预热失败：", error);
      offlineView.subtitleBoot = null;
      return null;
    });
  return offlineView.subtitleBoot;
}

function repairOfflineSubtitle(id) {
  return api("/api/offline/repair-subtitle", {method:"POST", body:JSON.stringify({file_id:id})});
}

async function setupSubtitleRenderer(file, video) {
  const token = ++offlineView.subtitleToken;
  try {
    if (/\.sup$/i.test(file.subtitle_path)) {
      const response = await fetch(`/api/offline/subtitle/${file.id}`);
      if (!response.ok) throw new Error("图形字幕读取失败");
      const bytes = await response.arrayBuffer();
      if (token !== offlineView.subtitleToken) return;
      offlineView.subtitle = mountPgs(video, bytes);
      $("#offlineSubtitleToggle").classList.remove("hidden");
      $("#offlinePlayerMeta").textContent = "PGS 图形字幕已开启";
      return;
    }
    const [response, fontData] = await Promise.all([
      fetch(`/api/offline/subtitle/${file.id}`),
      fetch(`/api/offline/fonts/${file.id}`)
        .then((result) => (result.ok ? result.json() : { items: [] }))
        .catch(() => ({ items: [] })),
    ]);
    if (!response.ok) throw new Error("字幕文件读取失败");
    const subContent = await response.text();
    const boot = warmSubtitleRenderer();
    if (!boot) throw new Error("字幕渲染器不可用");
    // 首次要编译 wasm，给足时间；超时只影响提示，不影响视频播放。
    const session = await Promise.race([
      boot,
      new Promise((_, reject) => window.setTimeout(() => reject(new Error("字幕渲染器启动超时")), 30000)),
    ]);
    if (!session) throw new Error("字幕渲染器启动失败");
    if (token !== offlineView.subtitleToken) return; // 期间已经换集或关掉播放器
    // 片源自带的字体优先：libass 按 ASS 里写死的字体名匹配这些附件，
    // 匹配不到才回退到打包的 Noto Sans SC。同一套字体不重复加载。
    const fontUrls = (fontData.items || []).map((item) => item.url).filter(Boolean);
    const fontKey = fontUrls.join("|");
    if (fontUrls.length && session.loadedFontKey !== fontKey) {
      try {
        await session.instance.renderer.addFonts(fontUrls);
        session.loadedFontKey = fontKey;
      } catch (error) { console.warn("片源字体不可用，使用内置字体", error); }
    }
    if (token !== offlineView.subtitleToken) return;
    await session.instance.renderer.setTrack(subContent);
    if (token !== offlineView.subtitleToken) return;
    session.enabled = true;
    if (session.canvas) session.canvas.style.display = "";
    offlineView.subtitle = session;
    $("#offlineSubtitleToggle").classList.remove("hidden");
    const fontNote = fontUrls.length && session.loadedFontKey === fontKey ? ` · 已加载 ${fontUrls.length} 个片源字体` : "";
    $("#offlinePlayerMeta").textContent = `页面内字幕已开启${fontNote}，右侧可随时关闭；视频播放不受字幕影响。`;
  } catch (error) {
    if (token !== offlineView.subtitleToken) return;
    console.warn("字幕渲染器初始化失败：", error);
    $("#offlineSubtitleToggle").classList.add("hidden");
    $("#offlinePlayerMeta").textContent = "字幕加载失败：" + error.message;
  }
}

// 只结束这一集的会话，渲染器实例留着给下一集复用。
function clearSubtitleSession() {
  offlineView.subtitleToken += 1;
  offlineView.subtitle?.dispose?.();
  const canvas = $("#offlineVideo")?.parentElement?.querySelector("canvas.JASSUB");
  if (canvas) canvas.style.display = "none";
  offlineView.subtitle = null;
  $("#offlineSubtitleToggle")?.classList.add("hidden");
}

function toggleSubtitleRenderer() {
  const current = offlineView.subtitle;
  if (!current) return;
  current.enabled = !current.enabled;
  if (current.canvas) current.canvas.style.display = current.enabled ? "" : "none";
  const button = $("#offlineSubtitleToggle");
  button.textContent = current.enabled ? "字幕 · 开" : "字幕 · 关";
  button.setAttribute("aria-pressed", String(current.enabled));
  button.classList.toggle("is-off", !current.enabled);
}
