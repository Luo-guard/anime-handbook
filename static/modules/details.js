function applyCharacterTabVisibility() {
  const enabled = enabledSetting("show_character_tab");
  $("#charactersDetailTab").classList.toggle("hidden", !enabled);
  if (!enabled && !$("#charactersDetailPanel").classList.contains("hidden")) {
    switchDetailTab("overview");
  }
}

// ===== 「记录」分栏：这一部番的全部记录 =====
function applyRecordsTabVisibility() {
  const enabled = state.settings?.detail_records_tab !== false;
  const tab = $("#recordsDetailTab");
  if (!tab) return;
  tab.classList.toggle("hidden", !enabled);
  if (!enabled && !$("#recordsDetailPanel").classList.contains("hidden")) {
    switchDetailTab("overview");
  }
}

function resetDetailRecords() {
  const panel = $("#recordsDetailPanel");
  if (!panel) return;
  panel.dataset.loaded = "";
  panel.dataset.animeId = "";
  panel.innerHTML = "";
  const badge = $("#recordsDetailCount");
  badge.textContent = "";
  badge.classList.add("hidden");
}

// 记录列表里的时间：详情不分天分组，只给「时刻」的话同一天之外就分不清了，
// 所以左边固定两行（月-日 / 时:分），跨年再加年份。
function detailRecordStamp(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { day: "", clock: "" };
  const pad = (value) => String(value).padStart(2, "0");
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return {
    day: `${sameYear ? "" : `${date.getFullYear()}-`}${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    clock: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

function detailRecordCard(event) {
  const parts = eventRecordParts(event);
  const themes = parts.themes?.length ? parts.themes : [eventTheme({ theme: event.theme })];
  const color = themes[0]?.color || "#7c8790";
  const stamp = detailRecordStamp(event.created_at);
  // 集数由 renderRecordContent 统一渲染成 pill，这里不再重复一遍。
  return `<article class="detail-record" style="--record-theme:${escapeHtml(color)}">
    <time class="detail-record-time"><span>${escapeHtml(stamp.day)}</span><span>${escapeHtml(stamp.clock)}</span></time>
    <div class="detail-record-body">
      <div class="detail-record-head">
        ${themes.map((theme) => `<span class="record-theme-chip" style="--record-theme:${escapeHtml(theme.color)}">${escapeHtml(theme.name)}</span>`).join("")}
      </div>
      <div class="detail-record-text">${renderRecordContent(event, parts)}</div>
    </div>
  </article>`;
}

async function loadDetailRecords(force = false) {
  const anime = state.progressAnime;
  const panel = $("#recordsDetailPanel");
  if (!anime || !panel) return;
  if (!force && panel.dataset.loaded === "1" && panel.dataset.animeId === String(anime.id)) return;
  panel.dataset.animeId = String(anime.id);
  panel.dataset.loaded = "";
  panel.innerHTML = '<p class="detail-records-hint">正在读取记录…</p>';
  try {
    const { items } = await api(`/api/anime/records?anime=${anime.id}`);
    // 期间用户可能已经换了一部番，别把上一部的记录画进新面板。
    if (panel.dataset.animeId !== String(anime.id)) return;
    panel.dataset.loaded = "1";
    const badge = $("#recordsDetailCount");
    badge.textContent = items.length ? String(items.length) : "";
    badge.classList.toggle("hidden", !items.length);
    panel.innerHTML = items.length
      ? `<div class="detail-records">${items.map(detailRecordCard).join("")}</div>`
      : '<div class="empty-state"><p>这部番还没有记录。看完一集或写下第一条感想后，会出现在这里。</p></div>';
  } catch (error) {
    panel.innerHTML = `<p class="detail-records-hint">读不到记录：${escapeHtml(error.message || error)}</p>`;
  }
}

const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function beijingAiringSlot(timestamp) {
  if (!(Number(timestamp) > 0)) return null;
  const date = new Date(Number(timestamp) * 1000 + 8 * 3600 * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return { weekday: WEEKDAY_NAMES[date.getUTCDay()], clock: date.toISOString().slice(11, 16) };
}

// 将日历日期放在 UTC 零点比较，避免浏览器所在时区改变北京时间的换日。
function parseIsoDate(value) {
  const match = String(value || "").replaceAll("\u200b", "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const [, year, month, day] = match;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? date : null;
}

function beijingAiringDay(moment) {
  const shifted = new Date(moment.getTime() + 8 * 3600 * 1000);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

function isUnreachedAiringDate(day, today, airing) {
  // next_episode=null 表示后端按可用时刻确认，所有有日期的正片都已到播出时点。
  if (airing?.next_episode === null) return false;
  if (day > today) return true;
  if (day.getTime() !== today) return false;
  const next = parseIsoDate(airing?.next_date);
  return !next || next.getTime() <= today;
}

// 「周几更新」全部用本地已有数据算，不发任何请求：
//   1. 后端 airing.next_at 是下集的真实放送时刻（本地季表里有放送钟点时才有），最准；
//   2. 否则取 episodes 里带完整日期的 airdate 的**星期众数** —— 个别集延播
//      （比如第 2 集突然跳到三周后）不能把结果带偏，所以不取最后一条；
//   3. 再没有就用首播日。
// 只有确实还有没播的集时才说「更新」；已完结的番只给星期，不谎称每周还会更新。
function animeUpdateWeekday(anime, today = new Date()) {
  const next = beijingAiringSlot(anime?.airing?.next_at);
  if (next) return { weekday: next.weekday, ongoing: true };
  const todayStart = beijingAiringDay(today);
  const counts = new Array(7).fill(0);
  let dated = 0;
  let upcoming = 0;
  (anime?.episodes || []).forEach((episode) => {
    if (Number(episode?.type || 0) !== 0) return;
    const day = parseIsoDate(episode?.airdate);
    if (!day) return;
    dated += 1;
    counts[day.getUTCDay()] += 1;
    if (isUnreachedAiringDate(day, todayStart, anime?.airing)) upcoming += 1;
  });
  if (!dated) {
    const premiere = parseIsoDate(anime?.air_date);
    if (!premiere) return null;
    return { weekday: WEEKDAY_NAMES[premiere.getUTCDay()], ongoing: isUnreachedAiringDate(premiere, todayStart, anime?.airing) };
  }
  let best = 0;
  counts.forEach((count, index) => {
    if (count > counts[best]) best = index;
  });
  return { weekday: WEEKDAY_NAMES[best], ongoing: upcoming > 0 };
}

// 钟点只从已有的放送时刻取：air_time.time 来自当季周表（已换算成北京时间），
// airing.next_at 是下集的真实放送时刻，两者同源。拿不到就不写钟点，绝不编造。
function animeAirClock(anime) {
  const next = beijingAiringSlot(anime?.airing?.next_at);
  if (next || anime?.airing?.next_episode != null) return next?.clock || "";
  const clock = String(anime?.air_time?.time || "").trim();
  const match = clock.match(/^(\d{1,2}):(\d{2})$/);
  if (match && Number(match[1]) < 24 && Number(match[2]) < 60) {
    return `${match[1].padStart(2, "0")}:${match[2]}`;
  }
  return "";
}

// 長門番堂徽标用自己的日期和进度判断状态，独立于集数区的来源设置。
function animeAiringCounts(anime, today = new Date()) {
  const source = anime?.airing;
  const todayStart = beijingAiringDay(today);
  let dated = 0;
  let upcoming = 0;
  let past = 0;
  let todayPending = false;
  (anime?.episodes || []).forEach((episode) => {
    if (Number(episode?.type || 0) !== 0) return;
    const day = parseIsoDate(episode?.airdate);
    if (!day) return;
    dated += 1;
    if (isUnreachedAiringDate(day, todayStart, source)) {
      upcoming += 1;
      todayPending ||= day.getTime() === todayStart && !source?.next_at;
    } else {
      past += 1;
    }
  });
  const aired = source?.aired == null ? past : Math.max(0, Number(source.aired) || 0);
  const total = Number(source?.total) || Number(anime?.episode_count) || (anime?.episodes || []).length || 0;
  return { aired, total, upcoming, dated, todayPending };
}

function animeScheduleBadge(anime) {
  const airing = anime?.as_airing;
  if (airing?.show_status === "finished" || (airing?.total > 0 && airing.aired >= airing.total)) {
    return { kind: "finished", text: "已完结", title: "AnimeSchedule 的播出状态" };
  }
  if (airing?.show_status === "upcoming" && !(airing.aired > 0)) {
    return { kind: "upcoming", text: "未开播", title: "AnimeSchedule 标记为未开播" };
  }
  const next = beijingAiringSlot(airing?.next_at);
  if (next && !airing.unavailable) {
    return {
      kind: "ongoing",
      text: `${next.weekday} ${next.clock} 更新`,
      title: `AnimeSchedule${airing.stale ? "（缓存）" : ""}下一集排期 · ${airing.next_label || next.weekday + " " + next.clock}（北京时间）`,
    };
  }
  if (airing?.show_status === "ongoing") {
    return {
      kind: "ongoing", text: "连载中", missingTime: "AS 更新时间缺失",
      title: "AnimeSchedule 标记为连载中，当前没有可用的下一集时间",
    };
  }
  const loading = airing?.status === "loading";
  return {
    kind: "unknown",
    text: loading ? "正在读取 AS 排期" : "AS 排期数据缺失",
    missingSchedule: !loading,
    title: "AnimeSchedule 暂未提供可用的下一集时间",
  };
}

// 四态徽标：连载中 / 已完结 / 未开播 / 日期未知。
// 文案只给「这一行独有的信息」：集数区已经有「已看 N/总」和「已播 N」药丸，
// 首播日期也在同一行，所以徽标不再重复「已播 N/总」「全 N 集」或开播日期。
// 完结态按你定的口径只写「已完结」，不写「已播完」。
function animeBadgeModel(anime, today = new Date()) {
  if (state.settings?.detail_airtime_source === "as") return animeScheduleBadge(anime);
  const info = animeUpdateWeekday(anime, today);
  const counts = animeAiringCounts(anime, today);
  const premiere = parseIsoDate(anime?.air_date);
  const todayStart = beijingAiringDay(today);
  const weekday = info ? `每${info.weekday}` : "";

  if (!premiere && !counts.dated && !info) {
    return {
      kind: "unknown", text: "BGM 播出日期缺失", missingSchedule: true,
      title: "Bangumi 条目和逐集资料都缺少播出日期，无法判断播出状态",
    };
  }
  if (premiere && premiere > todayStart && counts.aired === 0) {
    return { kind: "upcoming", text: "未开播", title: "首播日期还没到；具体日期就在旁边" };
  }
  const isPremiere = premiere?.getTime() === todayStart && counts.aired === 0;
  if (counts.todayPending || (isPremiere && !counts.dated && !anime?.airing?.next_at)) {
    return {
      kind: isPremiere ? "upcoming" : "ongoing",
      text: isPremiere ? "今日开播 · 时间待定" : "今日更新 · 时间待定",
      title: "只有播出日期，按北京时间次日零点计入已播",
    };
  }
  if (info?.ongoing || counts.upcoming > 0) {
    const clock = animeAirClock(anime);
    return {
      kind: "ongoing",
      text: clock ? `${weekday} ${clock} 更新` : (weekday ? `${weekday}更新` : "连载中"),
      missingTime: clock ? "" : "長門番堂更新时间缺失",
      title: clock
        ? "星期按逐集放送日期推算，钟点来自当季周表的北京时间放送时刻"
        : "星期按逐集放送日期推算；这份资料没有放送钟点",
    };
  }
  return { kind: "finished", text: "已完结", title: "已经播完；完结番不谎报更新星期" };
}

function renderProgressBadge(anime) {
  const model = animeBadgeModel(anime);
  const badge = $("#progressBadge");
  badge.className = `update-badge ${model.kind}`;
  const hideMissing = state.settings?.hide_missing_as_schedule !== false;
  badge.classList.toggle("hidden", Boolean(model.missingSchedule && hideMissing));
  badge.title = model.title;
  $("#progressBadgeText").textContent = model.missingTime && !hideMissing
    ? `${model.text} · ${model.missingTime}` : model.text;
}

// 评分行整行跳 Bangumi：和上面的 Bangumi 外链共用同一个链接模板与
// bgm_site_base，target/rel 也一致，中键与右键都交给浏览器原生处理。
function bgmRatingHref(anime) {
  const site = String(state.settings?.bgm_site_base || "https://bgm.tv").replace(/\/+$/, "");
  const title = String(anime?.name_cn || anime?.name || anime?.display_name || "").trim();
  const values = { id: anime?.id ?? "", title, site };
  const preset = typeof detailLinks === "function"
    ? detailLinks().find((link) => link && link.enabled && link.kind === "bgm")
    : null;
  const template = preset?.url || "{site}/subject/{id}";
  return typeof detailLinkHref === "function"
    ? detailLinkHref(template, values)
    : `${site}/subject/${values.id}`;
}

function applyBgmRatingLink(rating, anime, hasRating) {
  const on = state.settings?.bgm_rating_link !== false;
  if (on && hasRating) {
    rating.setAttribute("href", bgmRatingHref(anime));
    rating.setAttribute("target", "_blank");
    rating.setAttribute("rel", "noreferrer");
    rating.title = "在 Bangumi 打开这个条目";
  } else {
    ["href", "target", "rel", "title"].forEach((attr) => rating.removeAttribute(attr));
  }
}

// 按弹窗的视口矩形定位关闭按钮，使它在弹窗内部滚动时仍贴住右上角。
function syncDetailCornerActions() {
  const dialog = document.querySelector("#progressModal");
  const actions = dialog?.querySelector(".detail-corner-actions");
  if (!dialog?.open || !actions) return;
  const rect = dialog.getBoundingClientRect();
  actions.style.top = `${rect.top}px`;
  actions.style.left = `${rect.right - actions.offsetWidth}px`;
}

window.addEventListener("resize", syncDetailCornerActions);
window.addEventListener("scroll", syncDetailCornerActions, { passive: true });
// 详情内容异步补齐（封面、集数标记、评论）会让弹窗高度变化、垂直居中位置
// 跟着动，用 ResizeObserver 更新按钮组的位置。
if (typeof ResizeObserver !== "undefined") {
  const detailDialog = document.querySelector("#progressModal");
  if (detailDialog) new ResizeObserver(syncDetailCornerActions).observe(detailDialog);
}

function detailSize(settings = state.settings) {
  return settings.detail_size || (settings.detail_layout === "artwork" ? "large" : "small");
}

function applyDetailAppearance() {
  const dialog = $("#progressModal");
  if (!dialog) return;
  dialog.dataset.detailBackground = state.settings.detail_layout || "classic";
  dialog.dataset.detailSize = detailSize();
  updateDetailArtwork();
  dialog.classList.toggle("detail-compact-credits", state.settings.detail_compact_credits === true);
  $("#modernDetailMenu").open = false;
  const activeTab = $("[data-detail-tab].active", dialog)?.dataset.detailTab;
  // 评论有两个独立开关：是否显示（彻底隐藏），以及是否单独占一个分栏。
  // 关掉「显示评论」时，分栏和概览里的评论区一起收起，稿件不动。
  const commentsVisible = state.settings.detail_comments_visible !== false;
  const commentsSeparate = state.settings.detail_comments_tab === true && commentsVisible;
  $("#commentsDetailTab").classList.toggle("hidden", !commentsSeparate);
  const comments = $("#detailComments");
  comments.classList.toggle("hidden", !commentsVisible);
  const commentsHost = $(commentsSeparate ? "#commentsDetailPanel" : "#overviewDetailPanel");
  if (comments.parentElement !== commentsHost) commentsHost.append(comments);
  switchDetailTab(activeTab || "overview");

  refreshDetailHeader();
  updateDetailRecordActions();
  syncDetailCornerActions();
}

function setDetailArtworkSource(image, source) {
  if (!image || image.getAttribute("src") === (source || null)) return;
  image.classList.remove("loaded", "unavailable");
  if (source) image.src = source;
  else image.removeAttribute("src");
}

let detailArtworkRevision = 0;

function updateDetailArtwork() {
  const dialog = $("#progressModal");
  const anime = dialog.open && dialog.dataset.detailBackground === "artwork" ? state.progressAnime : null;
  const artwork = $("#detailArtwork");
  const custom = state.settings?.detail_custom_wallpaper_enabled !== false;
  setDetailArtworkSource(artwork, anime && `/api/detail-artwork/${encodeURIComponent(anime.id)}?v=4&custom=${Number(custom)}&rev=${detailArtworkRevision}`);
  // Keep the dark background while artwork is loading. Only use the cover
  // after the artwork request has finished without a usable image.
  const cover = artwork?.classList.contains("unavailable") ? anime?.cover_url : null;
  setDetailArtworkSource($("#detailArtworkCover"), cover);
}

function updateDetailRecordActions() {
  const dialog = $("#progressModal");
  const button = $("#saveProgress");
  if (!dialog || !button) return;
  const anime = state.progressAnime;
  const stored = new Set((anime?.watched_episode_keys || anime?.watched_episodes || [])
    .map(key => episodeStorageKey(key, anime)));
  const draft = new Set([...(state.pendingEpisodes || [])].map(key => episodeStorageKey(key, anime)));
  const countChanged = anime && !anime.has_episode_list && Number($("#episodeCountInput").value) !== episodeTotal(anime);
  const changed = countChanged || stored.size !== draft.size || [...draft].some(key => !stored.has(key));
  const onChange = state.settings.detail_record_on_change === true;
  dialog.classList.toggle("detail-record-on-change", onChange);
  dialog.classList.toggle("detail-record-pending", changed);
  button.disabled = button.dataset.saving === "true" || (onChange && !changed);
  $("#cancelProgress").disabled = button.dataset.saving === "true";
  const feelings = $("#feelingsTab")?.classList.contains("active");
  $("#feelFooter").hidden = !feelings;
  $("#feelDone").hidden = changed;
  button.textContent = feelings ? "保存观看进度" : "确认记录";
  $("#cancelProgress").textContent = feelings ? "放弃进度修改" : "取消";
}

function cancelDetailProgress() {
  $("#progressModal").close();
}

function detailPlaybackAiring(anime, count) {
  const useAS = state.settings.collection_airing_source === "as";
  const airing = useAS ? anime.as_airing : anime.airing;
  const kind = animeBadgeModel(anime).kind;
  const total = Number(airing?.total) || Number(anime.episode_count) || count;
  const aired = Number(airing?.aired ?? NaN);
  const finished = kind === "finished" || airing?.show_status === "finished"
    || (!airing?.unavailable && Number(airing?.total) > 0 && aired >= total);
  return {
    kind, finished,
    count: finished && total > 0 ? total
      : !airing?.unavailable && (useAS || Number(airing?.total) > 0) && Number.isInteger(aired) && aired >= 0 ? aired : null,
  };
}

function refreshDetailHeader() {
  const dialog = $("#progressModal");
  const anime = state.progressAnime;
  if (!anime || !$("#modernTitleTools")) return;
  const play = $("#detailOnlinePlay");
  let nextEpisode = 0;
  const mainCells = $$('#episodeGrid [data-episode-type="0"]', dialog);
  const airing = detailPlaybackAiring(anime, mainCells.length);
  const aired = airing?.finished ? null : airing?.kind === "upcoming" ? 0 : airing?.count ?? null;
  if (play) {
    play.textContent = "播放";
    play.removeAttribute("aria-disabled");
    delete play.dataset.detailEpisodeKey;
    if (typeof mainPlaybackEpisode === "function") {
      try {
        const target = mainPlaybackEpisode(anime);
        nextEpisode = target.number;
        const title = `第 ${String(nextEpisode).padStart(2, "0")} 集`;
        const future = aired !== null && nextEpisode - target.first >= aired;
        const localAvailable = episodeDownloadKeys.has(`0:${nextEpisode}`)
          && episodeGestureConfig().playbackSource !== "online";
        if (!localAvailable && (airing.kind === "upcoming" || future)) {
          play.textContent = airing.kind === "upcoming" ? "开播后可播放" : `${title}未播出`;
          play.setAttribute("aria-disabled", "true");
        } else {
          play.textContent = `${(anime.watched_episode_keys || anime.watched_episodes || []).length ? "继续播放" : "播放"} · ${title}`;
        }
      } catch {
        const firstKey = mainCells[0]?.dataset.episodeKey;
        if (firstKey && airing.kind !== "upcoming") {
          play.dataset.detailEpisodeKey = firstKey;
          play.textContent = `重看 · 第 ${mainCells[0].dataset.detailEpisodeLabel} 集`;
        }
      }
    }
  }
  const count = Number(anime.episode_count) || mainCells.length;
  $("#modernDetailEpisodeTotal").textContent = count > 0 ? `全 ${count} 集` : "";
  mainCells.forEach((cell, index) => {
    const key = episodeStorageKey(cell.dataset.episodeKey, anime);
    const unreleased = aired !== null && index >= aired;
    cell.classList.toggle("unreleased", unreleased);
    cell.classList.toggle("next-to-play", airing.kind !== "upcoming" && key === `0:${nextEpisode}` && nextEpisode > 0);
  });
  const original = anime.name && anime.name !== anime.display_name ? anime.name : "";
  const row = $("#modernTitleTools");
  const subtitle = $("#modernOriginalTitle");
  subtitle.classList.remove("hidden");
  subtitle.textContent = state.settings.detail_modern_original_title !== false ? original : "";
  row.classList.remove("hidden");
  const title = $("#progressTitle");
  const clippedTitle = title.scrollHeight - title.clientHeight > 8;
  const clippedOriginal = subtitle.scrollWidth > subtitle.clientWidth;
  $("#modernFullTitle").classList.toggle("hidden", !(clippedTitle || clippedOriginal));
  subtitle.classList.toggle("hidden", !subtitle.textContent);
  row.classList.toggle("hidden", !subtitle.textContent && !clippedTitle);
  $("#detailFullTitleName").textContent = anime.display_name || "";
  $("#detailFullTitleOriginal").textContent = original;
}

document.addEventListener("DOMContentLoaded", () => {
  const dialog = $("#progressModal");
  $$(".detail-artwork img").forEach(image => {
    image.addEventListener("load", () => {
      if (image.complete && image.naturalWidth > 0) image.classList.add("loaded");
    });
  });
  const artwork = $("#detailArtwork");
  artwork?.addEventListener("error", () => {
    if (!dialog?.open || !artwork.hasAttribute("src") || !artwork.complete || artwork.naturalWidth > 0) return;
    artwork.classList.remove("loaded");
    artwork.classList.add("unavailable");
    updateDetailArtwork();
  });
  $("#modernFullTitle")?.addEventListener("click", () => $("#detailFullTitleDialog").showModal());
  dialog?.addEventListener("keydown", event => {
    const menu = $("#modernDetailMenu");
    if (event.defaultPrevented || event.key !== "Escape" || !menu?.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector("summary").focus();
  });
  // ⋯ 菜单：弹窗矮的时候向下会超出弹窗底边，被 dialog 的 overflow 裁掉。
  // 打开时量一下上下空间，不够就向上弹，并按可用高度收紧 max-height。
  $("#modernDetailMenu")?.addEventListener("toggle", event => {
    const menu = event.currentTarget;
    if (!menu.open) return;
    const body = menu.querySelector(".modern-detail-menu-body");
    if (!body) return;
    const rect = menu.getBoundingClientRect();
    const frame = dialog.getBoundingClientRect();
    const below = frame.bottom - rect.bottom - 12;
    const above = rect.top - frame.top - 12;
    const flip = below < 220 && above > below;
    menu.classList.toggle("opens-up", flip);
    body.style.maxHeight = `${Math.max(140, Math.min(360, flip ? above : below))}px`;
  });

  $("#openAgeRelated")?.addEventListener("click", () => {
    $("#modernDetailMenu").open = false;
    switchDetailTab("overview");
  });
  document.addEventListener("click", event => {
    const menu = $("#modernDetailMenu");
    if (menu?.open && dialog.open && !menu.contains(event.target)) menu.open = false;
  });
  $(".detail-tabs", dialog)?.addEventListener("keydown", event => {
    const tabs = $$("[data-detail-tab]:not(.hidden)", event.currentTarget);
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const destinations = { ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    const next = tabs[destinations[event.key]];
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.click();
  });
  if (typeof ResizeObserver !== "undefined" && dialog && $("#modernTitleTools")) {
    const observer = new ResizeObserver(() => { if (dialog.open) refreshDetailHeader(); });
    observer.observe($("#progressTitle"));
    observer.observe($("#progressCover"));
    observer.observe($("#modernTitleTools").parentElement);
  }
});

let detailSession = 0;
let commentSession = 0;

function resetCommentEditor() {
  commentSession++;
  $("#animeCommentForm").classList.add("hidden");
  $("#animeCommentContent").value = "";
  $("#saveAnimeComment").disabled = false;
}

function openProgress(animeId) {
  const anime = state.animes.find((item) => item.id === animeId);
  if (!anime) return;
  detailSession++;
  $("#openAgeRelated").disabled = false;
  const relatedLabel = $("#openAgeRelatedLabel");
  if (relatedLabel) relatedLabel.textContent = "相关番剧";
  state.progressAnime = anime;
  resetCharacterPanel();
  state.pendingEpisodes = new Set((anime.watched_episode_keys || anime.watched_episodes || []).map(String));
  state.episodeRecordAnnotations = {};
  episodeDownloadKeys = new Set();
  $("#progressCover").src = anime.cover_url;
  $("#progressCover").alt = anime.display_name;
  $("#progressTitle").textContent = anime.display_name;
  applyDetailAppearance();
  $("#collectionDetailStatus").replaceChildren(collectionAction(anime.id,anime.collection_type));
  $("#collectionDetailStatus").classList.toggle("hidden", !collectionEditingSupported());
  $("#progressAirDate").textContent = anime.air_date || "";
  renderProgressBadge(anime);
  $("#savedVideoSection").open = false;
  renderVideoLinks(anime.id);
  $("#openAgeRelated").classList.toggle("hidden", !showAgeRelatedButton());
  $("#openDetailWallpaper").classList.toggle("hidden", Boolean(state.user?.read_only));
  applyCharacterTabVisibility();
  applyRecordsTabVisibility();
  resetDetailRecords();
  // 换了一部番：先把上一部锁定的高度清掉，重新按这一部概览的高度来。
  resetDetailPanelHeight();
  switchDetailTab("overview");
  // 记录条数显示在分栏上，先悄悄取一次，不用等用户点进来。
  if (state.settings?.detail_records_tab !== false) loadDetailRecords();
  $("#ageRelatedSection").classList.add("hidden");
  $("#ageRelatedGrid").innerHTML = "";
  $("#ageRelatedMeta").textContent = "";
  const rating = $("#animeRating");
  const score = Number(anime.bgm_score);
  const rank = Number(anime.bgm_rank);
  const votes = Number(anime.bgm_rating_total);
  const hasRating = Number.isFinite(score) && score > 0;
  rating.classList.toggle("hidden", !showBgmRating() || !hasRating);
  applyBgmRatingLink(rating, anime, hasRating);
  if (showBgmRating() && hasRating) {
    rating.innerHTML = `
      <span class="rating-score">${score.toFixed(1)}</span>
      ${rank > 0 ? `<span class="rating-divider"></span><span>排名 #${rank}</span>` : ""}
      ${votes > 0 ? `<span class="rating-divider"></span><span>${votes.toLocaleString("zh-CN")} 人评分</span>` : ""}
    `;
  } else {
    rating.textContent = "";
  }
  const personalRating = $("#personalRating");
  const personalText = String(anime.personal_rating_text || (anime.personal_score ? Number(anime.personal_score).toFixed(1) : "")).trim();
  personalRating.classList.toggle("hidden", !personalText);
  personalRating.textContent = personalText ? `我的评分 ${personalText}` : "";
  resetCommentEditor();
  renderAnimeComments(anime.id);
  $("#episodeCountInput").value = episodeTotal(anime);
  $("#episodeCountInput").readOnly = Boolean(anime.has_episode_list);
  $("#episodeCountInput").title = anime.has_episode_list
    ? "已按 Bangumi 章节列表同步，不能在这里改总数"
    : "未取得章节列表时可手动填写章节数";
  renderEpisodeGrid();
  $("#progressModal").showModal();
  updateDetailArtwork();
  refreshDetailHeader();
  syncDetailCornerActions();
  if (state.settings?.detail_airtime_source === "as") {
    api(`/api/animes/${anime.id}`, { timeoutMs: 30000 }).then(({ anime: fresh }) => {
      if (!fresh || state.progressAnime?.id !== anime.id || !$("#progressModal").open) return;
      state.progressAnime.as_airing = fresh.as_airing;
      const entry = state.animes.find(item => item.id === anime.id);
      if (entry) entry.as_airing = fresh.as_airing;
      refreshEpisodeAiringStatus();
    }).catch(() => { /* Cached airing data remains visible. */ });
  }
  if (window.handbookOnline) ensureEpisodeTitles(anime);
  refreshEpisodeRecordAnnotations(anime.id);
  // 打开详情就刷一次「已下载」角标：以前从没做过这个标记，下载完的集在
  // 格子上和没下载的完全一样，只能靠点扇区「播放」试出来。
  if (typeof syncEpisodeDownloadMarks === "function") syncEpisodeDownloadMarks();
}

// 详情弹窗的高度要稳住：切到「记录」「评论」这种内容少的栏时，卡片不能缩下去。
// 做法是拿打开时「概览」那一下的**整个弹窗高度**当固定值，任何一个栏变矮都不收、
// 变高就在卡片内部滚动（弹窗本身就是滚动容器）。
// 注意别去锁分栏本身：集数少的番概览只有一百来像素，锁在面板上会把记录塞进一条缝里。
function lockDetailPanelHeight() {
  const modal = $("#progressModal");
  if (!modal || modal.style.height) return;
  const panel = document.querySelector(".detail-panel:not(.hidden)");
  if (!panel || panel.id !== "overviewDetailPanel") return;
  // 概览面板本身太矮（集数很少的番）就别锁：那种情况切栏是变高不是缩，
  // 硬锁会把内容挤进一条缝，反而难用。
  if (Math.round(panel.getBoundingClientRect().height) < 200) return;
  const height = Math.round(modal.getBoundingClientRect().height);
  if (height < 240) return;   // 还没渲染完就先不锁，下次切换再量
  modal.style.height = `${height}px`;
  modal.classList.add("is-height-fixed");
}

function resetDetailPanelHeight() {
  const modal = $("#progressModal");
  if (!modal) return;
  modal.style.height = "";
  modal.classList.remove("is-height-fixed");
}

// 窗口尺寸变了，之前那把“固定高度”就不合适了：放开它。
// 不强行切回概览（那样会打断用户），下一次从概览切栏时会重新量。
window.addEventListener("resize", () => {
  const modal = $("#progressModal");
  if (!modal || !modal.style.height) return;
  modal.style.height = "";
  modal.classList.remove("is-height-fixed");
});

function switchDetailTab(tab) {
  const tabs = $$("[data-detail-tab]");
  if (!tabs.some(button => button.dataset.detailTab === tab && !button.classList.contains("hidden"))) tab = "overview";
  // 切走之前先记下当前栏的高度（首次切换时它就是概览），当作后面所有栏的下限。
  lockDetailPanelHeight();
  tabs.forEach((button) => {
    const active = button.dataset.detailTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    document.getElementById(button.getAttribute("aria-controls")).classList.toggle("hidden", !active);
  });
  if (tab === "records") loadDetailRecords();
  updateDetailRecordActions();
  if (tab === "feelings") window.feelings?.open();
}

function renderCharacters(characters, animeId) {
  characterPanelHasData = characters.length > 0;
  const grid = $("#characterGrid");
  const empty = $("#charactersEmpty");
  empty.classList.toggle("hidden", characters.length > 0);
  grid.innerHTML = characters.map((character) => `
    <article class="character-card">
      ${character.image_url ? `<img src="${escapeHtml(character.cover_url || character.image_url)}" alt="${escapeHtml(character.name_cn || character.name)}" loading="lazy" />` : `<div class="character-image-placeholder">人</div>`}
      <div class="character-info"><strong>${escapeHtml(character.name_cn || character.name)}</strong>${character.name && character.name !== character.name_cn ? `<span>${escapeHtml(character.name)}</span>` : ""}${character.cv_names?.length ? `<small>CV：${escapeHtml(character.cv_names.join(" / "))}</small>` : ""}</div>
      <button type="button" class="character-record-button" data-character-id="${character.character_id}">记录</button>
    </article>`).join("");
  $$(".character-record-button", grid).forEach((button) => button.addEventListener("click", async () => {
    const character = characters.find((item) => String(item.character_id) === button.dataset.characterId);
    const anime = state.progressAnime;
    if (!character || anime?.id !== animeId) return;
    const imageUrl = character.cover_url || character.image_url;
    const text = `${character.name_cn || character.name}${imageUrl ? `\n![${character.name_cn || character.name}](${imageUrl})` : ""}`;
    try {
      await api("/api/notes", { method: "POST", body: JSON.stringify({
        anime_id: anime.id, theme: "character_record", themes: ["character_record"], content: text,
        raw_directives: recordTextFormat({ themes: ["人物记录"], anime: anime.display_name, content: text }),
      }) });
      if (state.progressAnime?.id === anime.id && detailCommentTypes().includes("other")) await renderAnimeComments(anime.id);
      toast("人物记录已写入时间线");
    } catch (error) { toast(error.message, "error"); }
  }));
}

let characterViewVersion = 0;
let characterPanelHasData = false;
const characterRefreshes = new Map();

function resetCharacterPanel() {
  characterViewVersion += 1;
  characterPanelHasData = false;
  $("#charactersStatus").textContent = "首次打开时从 Bangumi 获取，并保存到本地。";
  $("#characterGrid").innerHTML = "";
  $("#charactersEmpty").classList.remove("hidden");
  $("#charactersEmpty p").textContent = "点击人物分栏后加载角色资料。";
  $("#refreshCharacters").disabled = false;
  $("#refreshCharacters").textContent = "刷新人物";
}

function refreshCharactersForAnime(animeId) {
  // Reuse an in-flight refresh when the same subject is opened again.
  if (!characterRefreshes.has(animeId)) {
    const request = api(`/api/animes/${animeId}/characters`, {
      method: "POST", body: JSON.stringify({}),
    }).finally(() => characterRefreshes.delete(animeId));
    characterRefreshes.set(animeId, request);
  }
  return characterRefreshes.get(animeId);
}

async function loadCharacters(force = false) {
  if (!state.progressAnime) return;
  const animeId = state.progressAnime.id;
  const version = ++characterViewVersion;
  const isCurrent = () => version === characterViewVersion &&
    state.progressAnime?.id === animeId && $("#progressModal").open;
  const button = $("#refreshCharacters");
  button.disabled = true;
  button.textContent = force ? "正在刷新…" : "正在加载…";
  $("#charactersStatus").textContent = characterPanelHasData ? "已显示本地资料，正在检查更新…" : "正在读取本地人物资料…";
  $("#charactersEmpty p").textContent = "正在读取本地人物资料…";
  let hasCharacters = characterPanelHasData;
  try {
    let result = await api(`/api/animes/${animeId}/characters`);
    if (!isCurrent()) return;
    hasCharacters = Boolean(result.characters?.length);
    renderCharacters(result.characters || [], animeId);
    $("#charactersStatus").textContent = hasCharacters ? "已显示本地人物资料。" : "正在获取人物资料…";
    // Show the local cache before any network refresh, including old-order caches.
    if (force || !hasCharacters || result.needs_order_refresh) {
      $("#charactersStatus").textContent = hasCharacters ? "已显示本地资料，正在更新…" : "正在获取人物资料…";
      $("#charactersEmpty p").textContent = "正在获取人物资料…";
      button.textContent = hasCharacters ? "正在更新…" : "正在获取…";
      result = await refreshCharactersForAnime(animeId);
      if (!isCurrent()) return;
      renderCharacters(result.characters || [], animeId);
      $("#charactersStatus").textContent = characterPanelHasData ? "人物资料已更新，并保存到本地。" : "暂未找到人物资料。";
    }
    $("#charactersEmpty p").textContent = "暂无人物资料。";
  } catch (error) {
    if (!isCurrent()) return;
    const message = hasCharacters ? "更新失败，继续显示本地资料。" : "暂时无法获取人物资料，请点击刷新重试。";
    $("#charactersStatus").textContent = message;
    if (!hasCharacters) $("#charactersEmpty p").textContent = message;
    toast(`人物资料暂时无法获取：${error.message}`, "error");
  } finally {
    if (isCurrent()) {
      button.disabled = false;
      button.textContent = "刷新人物";
    }
  }
}

async function refreshEpisodeRecordAnnotations(animeId) {
  try {
    const result = await api(`/api/animes/${animeId}/episode-records`);
    if (state.progressAnime?.id !== animeId) return;
    state.episodeRecordAnnotations = result.annotations || {};
    renderEpisodeGrid();
  } catch (error) {
    console.warn("读取单集记录标记失败", error);
  }
}

function refreshDetailEpisodeMetadata(latest) {
  const current = state.progressAnime;
  if (!$("#progressModal")?.open || current?.id !== latest.id) return;
  const episodesChanged = JSON.stringify(current.episodes) !== JSON.stringify(latest.episodes);
  const countChanged = episodeTotal(current) !== episodeTotal(latest);
  state.progressAnime = latest;
  if (episodesChanged || countChanged) {
    const canonicalKeys = new Map((latest.episodes || []).map(episode => [episodeStorageKey(episode.key, latest), String(episode.key)]));
    state.pendingEpisodes = new Set([...state.pendingEpisodes].map(key =>
      canonicalKeys.get(episodeStorageKey(key, current)) || key));
    if (countChanged) $("#episodeCountInput").value = episodeTotal(latest);
    renderEpisodeGrid();
  } else {
    refreshEpisodeAiringStatus();
  }
}

async function ensureEpisodeTitles(anime) {
  if (!showEpisodeTitlesOnHover() || anime.episode_titles_synced) return;
  try {
    const result = await api(`/api/animes/${anime.id}/episode-titles`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const latest = result.anime;
    if (!latest) return;
    commitAnimes(state.animes.map((item) => item.id === latest.id ? latest : item), { render: false });
    refreshDetailEpisodeMetadata(latest);
  } catch (error) {
    toast(`单集名称暂未补全：${error.message}`, "error");
  }
}

function detailCommentTypes(settings = state.settings) {
  return Array.isArray(settings.detail_comment_types) ? settings.detail_comment_types : ["anime_comment", "other"];
}

let detailCommentRequest = 0;
const detailCommentDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

function detailRecordImagesMarkup(images, removable = false) {
  if (!images.length) return "";
  return `<div class="detail-record-images">${images.map((image, index) => {
    const name = image[1] || `图片 ${index + 1}`;
    return `<div class="detail-record-image">
      <button type="button" class="detail-record-thumb" data-preview-record-image="${index}" aria-label="查看${escapeHtml(name)}">
        <img src="${escapeHtml(image[2])}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">
      </button>
      ${removable ? `<button type="button" class="detail-record-remove" data-remove-record-image="${index}" aria-label="移除${escapeHtml(name)}">×</button>` : ""}
    </div>`;
  }).join("")}</div>`;
}

function previewDetailRecordImage(event) {
  const button = event.target.closest("[data-preview-record-image]");
  if (!button) return;
  const images = [...button.closest(".detail-record-images").querySelectorAll("img")]
    .map(image => ({url: image.src, name: image.alt}));
  openRecordImagePreview(images, Number(button.dataset.previewRecordImage), "记录图片", {fullscreen: false});
}

async function renderAnimeComments(animeId) {
  const list = $("#animeCommentList");
  const request = ++detailCommentRequest;
  const visibleTypes = new Set(detailCommentTypes());
  list.replaceChildren();
  list.classList.toggle("hidden", !visibleTypes.size);
  if (!visibleTypes.size) return;
  let response;
  try {
    response = await api(`/api/animes/${animeId}/comments?related=1`);
  } catch (error) {
    if (request === detailCommentRequest && state.progressAnime?.id === animeId) toast(error.message, "error");
    return;
  }
  if (request !== detailCommentRequest || state.progressAnime?.id !== animeId) return;
  const records = response.records || (response.comments || []).map(comment => ({
    ...comment, event_type: "anime_comment", kinds: ["anime_comment"],
  }));
  const comments = records.filter(record => record.kinds.some(kind => visibleTypes.has(kind)));
  list.onclick = previewDetailRecordImage;
  list.innerHTML = comments.length
    ? comments.map((comment) => {
      const editable = comment.event_type === "anime_comment";
      const label = comment.kinds.map(kind => kind === "other"
        ? comment.themes?.filter(theme => theme !== "other").map(theme => eventTheme({theme}).name).join(" / ") || "关联感想"
        : eventTheme({theme: kind}).name).join(" / ");
      const keys = new Set((comment.episodes || []).map(key => episodeStorageKey(key, state.progressAnime)));
      const matchedEpisodes = (state.progressAnime.episodes || []).filter(episode => keys.has(episodeStorageKey(episode.key, state.progressAnime)));
      const episodeText = (comment.raw_directives && parseRecordDirectives(comment.raw_directives).episodeText)
        || matchedEpisodes.map(episode => episode.display_label || `${episode.type_label || "本篇"} ${episode.label}`).join("、");
      const content = String(comment.content || "");
      const images = recordImageMatches(content);
      const text = recordTextWithoutImages(content, images);
      return `
        <article class="anime-comment-item" data-comment-id="${comment.id}">
          <div class="anime-comment-head">
            <span class="anime-comment-meta"><strong>${escapeHtml(label)}</strong>${episodeText ? `<span>${escapeHtml(episodeText)}</span>` : ""}<time>${detailCommentDate.format(new Date(comment.created_at))}</time></span>
            ${editable ? `<div class="anime-comment-actions">
              <button type="button" class="anime-comment-action edit-anime-comment" data-comment-id="${comment.id}">编辑</button>
              <button type="button" class="anime-comment-action delete-anime-comment" data-comment-id="${comment.id}">删除</button>
            </div>` : ""}
          </div>
          <div class="anime-comment-body">
            ${text ? `<p>${escapeHtml(text)}</p>` : ""}
            ${detailRecordImagesMarkup(images)}
          </div>
        </article>
      `;
    }).join("")
    : `<p class="muted-line">暂无符合显示设置的记录。</p>`;

  list.querySelectorAll(".edit-anime-comment").forEach((button) => {
    button.addEventListener("click", () => {
      const comment = comments.find((item) => String(item.id) === button.dataset.commentId);
      const article = button.closest(".anime-comment-item");
      if (!comment || !article || article.querySelector(".anime-comment-editor")) return;
      const editor = document.createElement("form");
      editor.className = "anime-comment-editor";
      editor.innerHTML = `
        <textarea aria-label="编辑番剧评论">${escapeHtml(comment.content)}</textarea>
        <div class="anime-comment-editor-actions">
          <button type="button" class="text-button cancel-anime-comment-edit">取消</button>
          <button type="submit" class="primary-button compact-button">保存</button>
        </div>
      `;
      article.querySelector(".anime-comment-body").classList.add("hidden");
      article.append(editor);
      const textarea = editor.querySelector("textarea");
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      editor.querySelector(".cancel-anime-comment-edit").addEventListener("click", () => {
        editor.remove();
        article.querySelector(".anime-comment-body").classList.remove("hidden");
      });
      editor.addEventListener("submit", async (event) => {
        event.preventDefault();
        const content = textarea.value.trim();
        if (!content) {
          toast("番剧评论不能为空", "error");
          textarea.focus();
          return;
        }
        const anime = state.progressAnime;
        if (!anime) return;
        const theme = eventTheme({ theme: "anime_comment" });
        try {
          if (!await saveEditedRecord(editor, comment.id, {
              content,
              anime_id: anime.id,
              theme: "anime_comment",
              raw_directives: recordTextFormat({ theme: theme.name, anime: anime.display_name, content }),
          })) return;
          await Promise.all([renderAnimeComments(anime.id), renderTimeline()]);
          toast("番剧评论已更新");
        } catch (error) {
          toast(error.message, "error");
        }
      });
    });
  });

  list.querySelectorAll(".delete-anime-comment").forEach((button) => {
    button.addEventListener("click", async () => {
      const comment = comments.find((item) => String(item.id) === button.dataset.commentId);
      const anime = state.progressAnime;
      if (!comment || !anime || !window.confirm("确定删除这条番剧评论吗？时间线中的同一条记录也会删除。")) return;
      try {
        await api(`/api/events/${comment.id}`, { method: "DELETE" });
        await Promise.all([renderAnimeComments(anime.id), renderTimeline()]);
        toast("番剧评论已删除");
      } catch (error) {
        toast(error.message, "error");
      }
    });
  });
  return undefined;
}

function renderAgeRelated(related) {
  const section = $("#ageRelatedSection");
  const items = related.items || [];
  section.classList.remove("hidden");
  $("#ageRelatedMeta").textContent = `AGE 搜索「${related.search_term || ""}」· ${items.length} 部`;
  $("#ageRelatedGrid").innerHTML = items.length
    ? items.map((item) => `
        <a class="age-related-card" href="${escapeHtml(item.age_url)}" target="_blank" rel="noreferrer">
          <img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.style.visibility='hidden'" />
          <div>
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.air_date || "日期未知")}</span>
            <small>${escapeHtml(item.episode_text || (item.episode_count ? `${item.episode_count} 集` : "集数未知"))}</small>
          </div>
        </a>
      `).join("")
    : `<p class="muted-line">AGE 未返回相关番剧。</p>`;
}

async function updateCustomMembership(collectionId, checked) {
  const anime = state.progressAnime || state.moveAnime;
  if (!anime) return;
  try {
    const result = await api(
      checked
        ? `/api/custom-collections/${collectionId}/items`
        : `/api/custom-collections/${collectionId}/items/${anime.id}`,
      {
        method: checked ? "POST" : "DELETE",
        body: checked
          ? JSON.stringify({ anime_id: anime.id })
          : undefined,
      },
    );
    state.custom_collections = result.custom_collections || state.custom_collections;
    state.stats = result.stats || state.stats;
    if (result.anime) {
      commitAnimes(state.animes.map(item => item.id === result.anime.id ? result.anime : item), { render: false });
      if (state.progressAnime?.id === result.anime.id) state.progressAnime = result.anime;
      if (state.moveAnime?.id === result.anime.id) state.moveAnime = result.anime;
    }
    renderTabs();
    renderCollection();
    // 菜单保持打开：一部番经常要同时放进好几个收藏夹，关掉就得重新点开。
    syncCustomMoveMenuState();
    const mapped = Number(result.anime?.mapped_category) || 0;
    if (checked && mapped) {
      toast(
        `已加入自定义收藏夹，并同步到 Kazumi「${typeof customCollectionCategoryName === "function" ? customCollectionCategoryName(mapped) : "收藏夹"}」` + collectionCleanupNotice(result),
      );
    } else if (checked) {
      toast("已加入自定义收藏夹");
    } else {
      toast("已移出自定义收藏夹");
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

// 加入/移出后只更新菜单里的勾选状态，不销毁菜单。
function syncCustomMoveMenuState() {
  const menu = $("#customMoveMenu");
  if (!menu) return;
  const anime = state.moveAnime;
  const membership = new Set((anime?.custom_collection_ids || []).map(Number));
  $$(".move-menu-check", menu).forEach((input) => {
    input.checked = membership.has(Number(input.dataset.collectionId));
  });
}

function closeCustomMoveMenu() {
  const menu = $("#customMoveMenu");
  if (menu) menu.remove();
  state.moveAnime = null;
  document.removeEventListener("click", closeCustomMoveMenuOnce);
}

function openCustomMoveMenu(animeId, anchor) {
  closeCustomMoveMenu();
  const anime = state.animes.find((item) => item.id === animeId);
  if (!anime) return;
  state.moveAnime = anime;
  const menu = document.createElement("div");
  menu.className = "custom-move-menu";
  menu.id = "customMoveMenu";
  const membership = new Set((anime.custom_collection_ids || []).map(Number));
  const list = state.custom_collections.length
    ? state.custom_collections.map((collection) => {
        const mapped = Number(collection.kazumi_category) || 0;
        const mapLabel = mapped
          ? `<em class="move-menu-map">→ ${escapeHtml(typeof customCollectionCategoryName === "function" ? customCollectionCategoryName(mapped) : "Kazumi")}</em>`
          : "";
        return `
        <label class="move-menu-item">
          <input
            type="checkbox"
            class="move-menu-check"
            data-collection-id="${collection.id}"
            ${membership.has(Number(collection.id)) ? "checked" : ""}
          />
          <span class="move-menu-name">${escapeHtml(collection.name)}${mapLabel}</span>
        </label>
      `;
      }).join("")
    : `<div class="move-menu-empty">还没有自定义收藏夹</div>`;
  menu.innerHTML = `
    <div class="move-menu-title">移入自定义收藏夹</div>
    ${list}
    <button type="button" class="move-menu-create" id="moveMenuCreate">新建收藏夹</button>
  `;
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const menuWidth = 220;
  menu.style.left = `${Math.min(window.innerWidth - menuWidth - 12, Math.max(12, rect.right - menuWidth))}px`;
  menu.style.top = `${Math.min(window.innerHeight - 12, rect.bottom + 8)}px`;
  $$(".move-menu-check", menu).forEach((input) => {
    input.addEventListener("change", async (event) => {
      await updateCustomMembership(
        Number(event.target.dataset.collectionId),
        event.target.checked,
      );
    });
  });
  $("#moveMenuCreate", menu).addEventListener("click", async () => {
    const created = await createCustomCollection({ selectAfterCreate: false });
    if (created?.collection?.id) {
      state.moveAnime = state.animes.find((item) => item.id === animeId) || anime;
      await updateCustomMembership(Number(created.collection.id), true);
    }
  });
  setTimeout(() => {
    document.addEventListener("click", closeCustomMoveMenuOnce);
  }, 0);
}

function closeCustomMoveMenuOnce(event) {
  if ($("#customMoveMenu")?.contains(event.target)) return;
  if (event.target.closest?.(".card-move-button")) return;
  closeCustomMoveMenu();
}

function visibleEpisodeAnnotations(key) {
  const annotations = state.episodeRecordAnnotations?.[key] || [];
  if (state.settings.show_episode_review_rating_marks !== false) return annotations;
  return annotations.filter(annotation => !annotation.themes.some(theme => theme === "episode_review" || theme === "episode_rating"));
}

function episodeAnnotationMarkup(annotations) {
  return annotations.map((annotation) => {
    const names = annotation.themes
      .map((id) => eventTheme({ theme: id }).name)
      .join("、");
    const content = String(annotation.content || "");
    const images = recordImageMatches(content);
    const text = recordTextWithoutImages(content, images);
    const summary = [text, images.length ? `${images.length} 张图片` : ""].filter(Boolean).join(" · ");
    return `<div><strong>${escapeHtml(names)}</strong><span>${escapeHtml(summary || "（无正文）")}</span></div>`;
  }).join("");
}

function refreshEpisodeAiringStatus() {
  if (!state.progressAnime) return;
  renderProgressBadge(state.progressAnime);
  refreshDetailHeader();
  $$("[data-episode-airing-type]", $("#episodeGrid")).forEach((element) => {
    const markup = episodeReleaseStatus(state.progressAnime, {
      type: Number(element.dataset.episodeAiringType), count: Number(element.dataset.episodeCount),
    });
    const current = element.querySelector(".detail-release-info");
    if (current && markup.startsWith('<details class="detail-release-info">')) {
      const template = document.createElement("template");
      template.innerHTML = markup;
      for (const tag of ["summary", "p"]) {
        const node = current.querySelector(tag);
        const value = template.content.querySelector(tag).textContent;
        if (node.textContent !== value) node.textContent = value;
      }
    } else {
      element.innerHTML = markup;
    }
  });
}

// 已下载的集数在格子上留一个角标。key 先归一化到「类型:集数」再比较，
// 兼容 Bangumi 的 bgm:xxx 与归档写入的 0:N 两套标识。
let episodeDownloadKeys = new Set();
// storageKey -> { status, progress, paused }：排队/下载中/整理中的任务，驱动格子的「下载中」徽章
let episodeDownloadingJobs = new Map();
let episodeMarkToken = 0;
let episodeMarkPollTimer = 0;

async function syncEpisodeDownloadMarks(animeId = Number(state.progressAnime?.id), payload = null) {
  const anime = state.progressAnime;
  const dialog = $("#progressModal");
  if (!animeId || animeId !== Number(anime?.id) || !dialog.open || typeof episodeStorageKey !== "function") return;
  const token = ++episodeMarkToken;
  let data = payload;
  if (!data || !Array.isArray(data.files)) {
    try {
      data = await api(`/api/offline/state?anime_id=${animeId}`);
      // 慢响应或已经切到别的番：别把旧数据涂到当前格子上。
      if (token !== episodeMarkToken) return;
    } catch (_) {
      return; // 离线服务没开就保持无标记
    }
  }
  if (!dialog.open || Number(state.progressAnime?.id) !== animeId) return;
  episodeDownloadKeys = new Set(
    (data.files || []).filter((item) => item && item.exists !== false)
      .map((item) => episodeStorageKey(item.episode_key, anime))
  );
  episodeDownloadingJobs = new Map();
  for (const job of data.jobs || []) {
    if (!job || !job.episode_key) continue;
    if (!["queued", "downloading", "processing"].includes(String(job.status || ""))) continue;
    const key = episodeStorageKey(job.episode_key, anime);
    if (!key) continue;
    const live = job.live || {};
    episodeDownloadingJobs.set(key, {
      status: String(job.status || ""),
      progress: Math.max(0, Math.min(100, Number(job.progress ?? live.progress ?? 0))),
      paused: live.paused === true,
    });
  }
  applyEpisodeDownloadMarks(anime);
  // 还有集在下载就每隔几秒刷一次进度；面板关掉或全部跑完即停。
  window.clearTimeout(episodeMarkPollTimer);
  if (episodeDownloadingJobs.size) {
    episodeMarkPollTimer = window.setTimeout(() => {
      if ($("#progressModal").open) syncEpisodeDownloadMarks();
    }, 4000);
  }
}

// 这一集的下载状态文案：下载中带百分比，排队/整理/暂停分开说。
function episodeDownloadStatusText(key) {
  const job = episodeDownloadingJobs.get(key);
  if (job) {
    if (job.status === "queued") return "排队中";
    if (job.status === "processing") return "正在整理";
    if (job.paused) return "下载已暂停";
    return `下载中 ${Math.round(job.progress)}%`;
  }
  if (episodeDownloadKeys.has(key)) return "已下载 · 扇区可播放";
  return "";
}

function applyEpisodeDownloadMarks(anime) {
  $$(".episode-cell", $("#progressModal")).forEach((cell) => {
    const key = episodeStorageKey(cell.dataset.episodeKey, anime);
    const job = episodeDownloadingJobs.get(key);
    // 同一集既有文件又在重新下载：以「下载中」为准（琥珀徽章），别两态打架。
    const downloaded = episodeDownloadKeys.has(key) && !job;
    cell.classList.toggle("downloaded", downloaded);
    cell.classList.toggle("downloading", Boolean(job));
    // 渲染时把不带状态的标题存在 data-base-title 里，这里拼当前状态，避免越拼越长。
    const base = cell.dataset.baseTitle || "";
    const status = episodeDownloadStatusText(key);
    cell.title = [base, status].filter(Boolean).join(" · ");
  });
  refreshDetailHeader();
}

function renderEpisodeGrid() {
  const anime = state.progressAnime;
  if (!anime) return;
  if (typeof egCloseMenu === "function") egCloseMenu();
  $("#episodeAnnotationPopover")?.remove();
  const total = Number($("#episodeCountInput").value || 0);
  const officialEpisodes = Array.isArray(anime.episodes) ? anime.episodes : [];
  const episodes = officialEpisodes.length
    ? officialEpisodes
    : Array.from({ length: total }, (_, index) => {
        const number = index + 1;
        return {
          key: `0:${number}`,
          type: 0,
          type_label: "本篇",
          label: String(number).padStart(2, "0"),
          display_label: `本篇 ${String(number).padStart(2, "0")}`,
          name: `第 ${number} 集`,
          name_cn: "",
        };
      });
  const validKeys = new Set(episodes.map((episode) => String(episode.key)));
  const valid = [...state.pendingEpisodes].filter((episode) => validKeys.has(String(episode)));
  state.pendingEpisodes = new Set(valid);
  if (typeof refreshSavedVideoTargets === "function") refreshSavedVideoTargets();
  const groups = episodes.reduce((result, episode) => {
    const type = Number(episode.type || 0);
    let group = result.find((item) => item.type === type);
    if (!group) {
      group = {
        type,
        type_label: episode.type_label || "本篇",
        count: 0,
        episodes: [],
      };
      result.push(group);
    }
    group.episodes.push(episode);
    group.count += 1;
    return result;
  }, []);
  $("#episodeGrid").innerHTML = episodes.length
    ? groups.map((group) => `
        <section class="episode-group" data-detail-episode-group="${group.type}">
          <div class="episode-group-head">
            <strong>${escapeHtml(group.type_label)}</strong>
            <div class="episode-group-meta">
              <span class="episode-group-summary" data-episode-group-summary>${episodeGroupSummary(group, state.pendingEpisodes)}</span>
          ${Number(group.type) === 0 ? `<div class="episode-airing-info" data-episode-airing-type="0" data-episode-count="${group.count}">${episodeReleaseStatus(anime, group)}</div>` : ""}
            </div>
          </div>
          <div class="episode-group-grid">
            ${group.episodes.map((episode) => {
              const key = String(episode.key);
              const watched = state.pendingEpisodes.has(key);
              const storageKey = typeof episodeStorageKey === "function"
                ? episodeStorageKey(key, anime) : "";
              const status = storageKey ? episodeDownloadStatusText(storageKey) : "";
              const annotations = visibleEpisodeAnnotations(key);
              const hoverTitle = showEpisodeTitlesOnHover() ? episodeTitle(episode) : "";
              return `
                <button type="button" class="episode-cell ${watched ? "watched" : ""}${status === "已下载 · 扇区可播放" ? " downloaded" : ""}${status.startsWith("下载中") || ["排队中", "正在整理", "下载已暂停"].includes(status) ? " downloading" : ""}"
                  data-episode-key="${escapeHtml(key)}" data-episode-type="${group.type}" data-detail-episode-label="${escapeHtml(episode.label)}"
                  data-base-title="${escapeHtml(hoverTitle)}"
                  aria-pressed="${watched}"
                  title="${escapeHtml([hoverTitle, status].filter(Boolean).join(" · "))}">
                  ${group.type === 2 || group.type === 3 ? `<span class="detail-credit-check" aria-hidden="true"></span><span class="detail-credit-prefix">${escapeHtml(group.type_label)} </span>` : ""}<span class="episode-cell-number">${escapeHtml(episode.label)}</span>
                  ${annotations.length ? `<span class="episode-cell-badge note-badge" role="img" aria-label="本集有 ${annotations.length} 条记录">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.25 2.75h9.5v7h-5l-3.5 3v-3h-1z"/><path d="M5.75 5.25h4.5M5.75 7.25h3"/></svg>
                  </span>` : ""}
                  <span class="episode-cell-badge dl-badge" aria-hidden="true">
                    <svg viewBox="0 0 12 12"><path class="dl-tray" d="M2.75 9.75h6.5"/><path class="dl-arrow" d="M6 1.25v5M3.6 4.4 6 6.8l2.4-2.4"/></svg>
                  </span>
                </button>
              `;
            }).join("")}
          </div>
        </section>
      `).join("")
    : `<div class="empty-state"><p>暂未取得章节。</p></div>`;
  const creditActions = $("#detailCreditActions");
  if (creditActions) {
    const compact = $("#progressModal").classList.contains("detail-compact-credits");
    const credits = compact ? $$('#episodeGrid :is([data-detail-episode-group="2"], [data-detail-episode-group="3"])') : [];
    creditActions.replaceChildren(...credits);
    creditActions.classList.toggle("hidden", credits.length === 0);
  }
  updateDetailRecordActions();
  refreshDetailHeader();
  // 标注气泡仍按格子绑定；所有点击/长按/右键交给 episode-gesture.js 的委托，
  window.feelings?.paint();
  // 扇区格数与绑定表都由设置驱动，这里不再散着写事件。
  $$(".episode-cell", $("#progressModal")).forEach((button) => {
    const annotations = visibleEpisodeAnnotations(String(button.dataset.episodeKey));
    if (!annotations.length) return;
    const close = () => $("#episodeAnnotationPopover")?.remove();
    const open = () => {
      close();
      const rect = button.getBoundingClientRect();
      const popover = document.createElement("aside");
      popover.id = "episodeAnnotationPopover";
      popover.className = "episode-annotation-popover";
      popover.innerHTML = episodeAnnotationMarkup(annotations);
      $("#progressModal").append(popover);
      const width = Math.min(260, window.innerWidth - 24);
      popover.style.width = `${width}px`;
      popover.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width))}px`;
      const height = popover.getBoundingClientRect().height;
      popover.style.top = `${rect.top < 180 ? rect.bottom + 10 : Math.max(12, rect.top - height - 10)}px`;
    };
    button.addEventListener("pointerenter", open);
    button.addEventListener("pointerleave", close);
    button.addEventListener("focusin", open);
    button.addEventListener("focusout", close);
  });

  if (typeof installEpisodeGestures !== "function") return;
  installEpisodeGestures($("#progressForm") || $("#episodeGrid"), {
    onToggleWatched: (button) => {
      if ($("#saveProgress")?.dataset.saving === "true") return;
      const key = String(button.dataset.episodeKey);
      if (state.pendingEpisodes.has(key)) state.pendingEpisodes.delete(key);
      else state.pendingEpisodes.add(key);
      button.classList.toggle("watched");
      button.setAttribute("aria-pressed", String(state.pendingEpisodes.has(key)));
      if (typeof refreshSavedVideoTargets === "function") refreshSavedVideoTargets();
      $$(".episode-group").forEach((section) => {
        const keys = $$(".episode-cell", section).map((item) => item.dataset.episodeKey);
        const watched = keys.filter((item) => state.pendingEpisodes.has(String(item))).length;
        $("[data-episode-group-summary]", section).textContent = `已看 ${watched} / ${keys.length}`;
      });
      updateDetailRecordActions();
    },
    onAction: (action, key, button) => runEpisodeGestureAction(action, key, button),
  });

}

async function playDetailEpisode(key = "", button = null) {
  const anime = state.progressAnime;
  if (!anime || button?.disabled || button?.getAttribute("aria-disabled") === "true") return;
  const source = episodeGestureConfig().playbackSource;
  if (button) button.disabled = true;
  try {
    const episodeKey = key || button?.dataset.detailEpisodeKey || `0:${mainPlaybackEpisode(anime).number}`;
    if (source !== "online") {
      const file = await localFileForEpisode(episodeKey);
      if (anime !== state.progressAnime || (button && !$("#progressModal").open)) return;
      if (file) return playLocalFile(file.id);
    }
    if (source !== "local" && !window.handbookOnline && window.onlinePlayback) {
      return await window.onlinePlayback.openAnime(anime, episodeKey);
    }
    toast(source === "online" ? "当前版本不支持在线播放。" : "这一集还没下载。", "error");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function runEpisodeGestureAction(action, key, button) {
  const episodes = Array.isArray(state.progressAnime?.episodes) ? state.progressAnime.episodes : [];
  const episode = episodes.find((item) => String(item.key) === String(key)) || {
    key,
    label: String(button?.textContent || "").trim(),
  };
  if (["score", "review", "op", "ed"].includes(action)) {
    return createEpisodeQuickRecord(episode, action);
  }
  if (action === "open_menu") return;
  if (action === "play") return playDetailEpisode(key);
  if (action === "cancel_download" && state.progressAnime) {
    const anime = state.progressAnime;
    const episodeKey = episodeStorageKey(key, anime);
    try {
      const { jobs = [] } = await api(`/api/offline/state?anime_id=${anime.id}`);
      if (anime !== state.progressAnime) return;
      const job = jobs.find(item => item.episode_key
        && episodeStorageKey(item.episode_key, anime) === episodeKey
        && ["queued", "downloading", "paused"].includes(item.status));
      if (job) return removeJob(job.id);
      toast("这集没有可取消的下载任务。", "error");
    } catch (error) {
      toast(error.message, "error");
    }
    return;
  }
  if (action === "delete") {
    const anime = state.progressAnime;
    // 必须先按当前番同步离线缓存再找文件：不 await 会读到上一部番的缓存，
    // 播错内容或误报「还没下载」。
    const file =
      typeof localFileForEpisode === "function" ? await localFileForEpisode(key) : null;
    if (anime !== state.progressAnime) return;
    if (file) return removeLocalFile(file.id);
    toast("这一集还没下载，先用「找资源」下下来", "error");
    return;
  }
  if (action === "download" || action === "redownload") {
    if (typeof openOffline === "function") return openOffline();
  }
  if (action === "reveal_in_folder" && typeof openOffline === "function") {
    openOffline();
    switchOfflineTab("local");
  }
}

async function createEpisodeQuickRecord(episode, action) {
  const anime = state.progressAnime;
  if (!anime || !quickRecordActionEnabled(action)) return;
  const definitions = {
    review: { id: "episode_review", label: "单集评价", prompt: "写下这集的评价" },
    score: { id: "episode_rating", label: "单集评分", prompt: "给这一集打分（可输入任意文字）" },
    op: { id: "oped", label: "OP/ED记录", prompt: "记录这段 OP（可改成自己的感受）", initial: "OP" },
    ed: { id: "oped", label: "OP/ED记录", prompt: "记录这段 ED（可改成自己的感受）", initial: "ED" },
  };
  const definition = definitions[action];
  if (!definition) return;
  const theme = recordThemes().find((item) => item.id === definition.id) || { id: definition.id, name: definition.label };
  const episodeLabel = episode.display_label || `${episode.type_label || "本篇"} ${episode.label}`;
  const episodeName = storedEpisodeName(episode);
  const dialog = document.createElement("dialog");
  dialog.className = "episode-record-dialog";
  dialog.setAttribute("aria-labelledby", "episodeRecordTitle");
  dialog.innerHTML = `
    <form method="dialog">
      <header class="episode-record-header">
        <h2 id="episodeRecordTitle">${escapeHtml(definition.label)}</h2>
        <p>${escapeHtml(episodeLabel)}${episodeName ? ` · ${escapeHtml(episodeName)}` : ""}</p>
        <button type="button" class="episode-record-close" aria-label="关闭">×</button>
      </header>
      <div class="episode-record-body">
        <label for="episodeRecordContent">${escapeHtml(definition.prompt)}</label>
        ${action === "score"
          ? '<input id="episodeRecordContent" type="text" required autofocus />'
          : '<textarea id="episodeRecordContent" rows="4" autofocus></textarea>'}
        <div class="episode-record-attachments">
          <label class="secondary-button compact-button note-image-button">添加图片<input type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label="添加图片" /></label>
          <textarea data-episode-images hidden></textarea>
          <div data-episode-image-previews></div>
          <p class="episode-image-status" role="status" hidden></p>
        </div>
        <p class="episode-record-error" role="alert" hidden></p>
      </div>
      <footer class="episode-record-footer">
        <button type="button" class="secondary-button" data-cancel-record>取消</button>
        <button type="submit" class="primary-button">保存</button>
      </footer>
    </form>`;
  const field = dialog.querySelector("#episodeRecordContent");
  if (action === "score") window.feelings?.attach(field);
  const error = dialog.querySelector(".episode-record-error");
  const form = dialog.querySelector("form");
  const submit = form.querySelector('button[type="submit"]');
  const closeButtons = dialog.querySelectorAll(".episode-record-close, [data-cancel-record]");
  const imageInput = dialog.querySelector('input[type="file"]');
  const attachments = dialog.querySelector("[data-episode-images]");
  const previews = dialog.querySelector("[data-episode-image-previews]");
  const imageStatus = dialog.querySelector(".episode-image-status");
  const setImageStatus = message => {
    imageStatus.textContent = message;
    imageStatus.hidden = !message;
  };
  const refreshPreviews = () => {
    previews.innerHTML = detailRecordImagesMarkup(recordImageMatches(attachments.value), true);
    attachments.setSelectionRange(attachments.value.length, attachments.value.length);
  };
  bindRecordImageInput(imageInput, attachments, () => anime.id, refreshPreviews, {
    setUploading: uploading => {
      imageInput.disabled = uploading;
      submit.disabled = uploading;
    },
    onProgress: setImageStatus,
    onError: setImageStatus,
    onSuccess: () => setImageStatus(""),
  });
  previews.addEventListener("click", event => {
    const button = event.target.closest("[data-remove-record-image]");
    if (!button) {
      previewDetailRecordImage(event);
      return;
    }
    const image = recordImageMatches(attachments.value)[Number(button.dataset.removeRecordImage)];
    if (!image) return;
    attachments.setRangeText("", image.index, image.index + image[0].length, "end");
    refreshPreviews();
    imageInput.focus();
  });
  field.value = definition.initial || "";
  for (const button of closeButtons) button.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    if (submit.disabled) event.preventDefault();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const value = field.value.trim();
    const images = recordImageMatches(attachments.value).map(image => image[0]);
    if (!value && (action === "score" || !images.length)) {
      error.textContent = action === "score" ? "单集评分不能为空" : "记录内容不能为空";
      error.hidden = false;
      field.focus();
      return;
    }
    const text = [value, ...images].filter(Boolean).join("\n");
    error.hidden = true;
    submit.disabled = true;
    imageInput.disabled = true;
    previews.inert = true;
    field.readOnly = true;
    for (const button of closeButtons) button.disabled = true;
    try {
      await api("/api/notes", {
        method: "POST",
        body: JSON.stringify({
          content: text,
          anime_id: anime.id,
          theme: definition.id,
          themes: [definition.id],
          episode_keys: [episode.key],
          raw_directives: recordTextFormat({ themes: [theme.name], anime: anime.display_name, episodes: episodeLabel, content: text }),
        }),
      });
    } catch (requestError) {
      error.textContent = requestError.message;
      error.hidden = false;
      submit.disabled = false;
      imageInput.disabled = false;
      previews.inert = false;
      field.readOnly = false;
      for (const button of closeButtons) button.disabled = false;
      field.focus();
      return;
    }
    dialog.close();
    try {
      await renderTimeline();
      await refreshEpisodeRecordAnnotations(anime.id);
      if (state.progressAnime?.id === anime.id && state.settings.detail_records_tab !== false) loadDetailRecords(true);
      if (state.progressAnime?.id === anime.id && detailCommentTypes().includes(definition.id === "oped" ? "other" : definition.id)) {
        await renderAnimeComments(anime.id);
      }
      if (state.progressAnime?.id === anime.id && $("#feelingsTab")?.classList.contains("active")) window.feelings?.open();
      toast(`${definition.label}已写入时间线`);
    } catch (refreshError) {
      toast(`记录已保存，刷新显示失败：${refreshError.message}`, "error");
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  field.select();
}

async function saveProgress() {
  const anime = state.progressAnime;
  const button = $("#saveProgress");
  if (!anime || button.disabled) return;
  button.dataset.saving = "true";
  updateDetailRecordActions();
  const episodeKeys = [...state.pendingEpisodes];
  const dialog = $("#progressModal");
  try {
    const total = Number($("#episodeCountInput").value || 0);
    if (!anime.has_episode_list && total !== Number(anime.episode_count || 0)) {
      await api(
        `/api/animes/${anime.id}/episode-count`,
        {
          method: "POST",
          body: JSON.stringify({ episode_count: total }),
        },
      );
    }
    const result = await api(`/api/animes/${anime.id}/progress`, {
      method: "POST",
      body: JSON.stringify({ episode_keys: episodeKeys }),
    });
    commitAnimes(state.animes.map(item => item.id === result.anime.id ? result.anime : item), { render: false });
    if (dialog.open && state.progressAnime?.id === anime.id) {
      dialog.close();
    }
    renderCollection();
    await refreshStatus();
    if (result.recorded_episodes.length) {
      toast(`已记录 ${result.recorded_episodes.length} 集到时间线`);
    } else {
      toast("观看进度已更新");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    delete button.dataset.saving;
    updateDetailRecordActions();
  }
}

