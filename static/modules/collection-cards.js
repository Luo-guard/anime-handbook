function collectionCardProgress(anime) {
  const rows = anime.episode_rows;
  const total = rows ? rows.length : episodeTotal(anime);
  const watched = Number(anime.watched_count || 0);
  if (state.settings.collection_exclude_oped_enabled === false || (!rows && !Array.isArray(anime.episodes))) {
    return {total, watched, known: total > 0};
  }
  const oped = rows
    ? rows.filter(row => row[1] === 2 || row[1] === 3).map(row => ({key:row[0]}))
    : anime.episodes.filter(episode => [2, 3].includes(Number(episode.type)));
  if (!oped.length) return {total, watched, known: total > 0};
  const watchedKeys = new Set((anime.watched_episode_keys || anime.watched_episodes || []).map(String));
  const watchedOped = oped.filter(episode => watchedKeys.has(String(episode.key))
    || watchedKeys.has(episodeStorageKey(episode.key, anime))).length;
  const visibleTotal = total - oped.length;
  return { total: visibleTotal, watched: Math.max(0, Math.min(visibleTotal, watched - watchedOped)), known: true };
}

function animeCard(anime) {
  const {total, watched, known} = collectionCardProgress(anime);
  const percent = total ? Math.min(100, (watched / total) * 100) : 0;
  const moveButton = showCustomMoveButton()
    ? `<button type="button" class="card-move-button" data-action="custom-menu" data-anime-id="${anime.id}">移入</button>`
    : "";
  const showPersonal = state.settings.collection_rating_source === "personal";
  const score = showPersonal
    ? String(anime.personal_rating_text || (anime.personal_score ? Number(anime.personal_score).toFixed(1) : "")).trim()
    : (Number.isFinite(Number(anime.bgm_score)) && Number(anime.bgm_score) > 0 ? Number(anime.bgm_score).toFixed(1) : "");
  const rating = showCollectionBgmRating() && score
    ? `<span class="poster-score">${escapeHtml(score)}</span>`
    : "";
  return `
    <article class="anime-card" data-anime-id="${anime.id}" role="button" tabindex="0" draggable="${collectionSortMode() === "custom"}" aria-label="记录《${escapeHtml(anime.display_name)}》的观看进度">
      <div class="poster-wrap">
        <img src="${anime.cover_url}" alt="${escapeHtml(anime.display_name)}" loading="lazy"
          onerror="this.style.display='none'" />
        ${rating}
      </div>
      <div class="card-body">
        <div class="card-title-row">
          <div class="card-title">${escapeHtml(anime.display_name)}</div>
          ${moveButton}
        </div>
        ${showProgressBar() ? `
          <div class="progress-track" aria-label="已看 ${watched} 集">
            <div class="progress-fill" style="width:${percent}%"></div>
          </div>
          <div class="card-progress">
            <span>已看 ${watched}</span>
            <span>${known ? `${watched} / ${total}` : "待补全章节"}</span>
          </div>
        ` : ""}
      </div>
    </article>
  `;
}

// One delegated controller per grid; keyed DOM updates preserve unaffected
// cards, keyboard focus and already-decoded covers when one record changes.
const HandbookCollectionGrid = (() => {
  const bound = new WeakSet(), markup = new WeakMap();
  function bind(grid) {
    if (bound.has(grid)) return;
    bound.add(grid);
    let dragged = null;
    const cardAt = (event) => {
      const card = event.target.closest?.(".anime-card");
      return card && card.parentElement === grid ? card : null;
    };
    grid.addEventListener("click", (event) => {
      const card = cardAt(event);
      if (!card) return;
      const move = event.target.closest?.(".card-move-button");
      if (move) { event.stopPropagation(); openCustomMoveMenu(Number(move.dataset.animeId), move); }
      else openProgress(Number(card.dataset.animeId));
    });
    grid.addEventListener("keydown", (event) => {
      const card = cardAt(event);
      if (card && event.target === card && ["Enter", " "].includes(event.key)) {
        event.preventDefault(); openProgress(Number(card.dataset.animeId));
      }
    });
    grid.addEventListener("dragstart", (event) => {
      const card = cardAt(event);
      if (!card || collectionSortMode() !== "custom") return;
      dragged = card; card.classList.add("dragging"); event.dataTransfer.effectAllowed = "move";
    });
    grid.addEventListener("dragend", () => {
      dragged?.classList.remove("dragging"); dragged = null;
      grid.querySelectorAll(".drag-over").forEach(card => card.classList.remove("drag-over"));
    });
    grid.addEventListener("dragover", (event) => {
      const card = cardAt(event);
      if (!dragged || !card || dragged === card) return;
      event.preventDefault(); card.classList.add("drag-over");
    });
    grid.addEventListener("dragleave", (event) => {
      const card = cardAt(event);
      if (card && !card.contains(event.relatedTarget)) card.classList.remove("drag-over");
    });
    grid.addEventListener("drop", async (event) => {
      const card = cardAt(event);
      if (!card || !dragged || dragged === card || collectionSortMode() !== "custom") return;
      event.preventDefault(); card.classList.remove("drag-over");
      const bounds = card.getBoundingClientRect();
      grid.insertBefore(dragged, event.clientY < bounds.top + bounds.height / 2 ? card : card.nextSibling);
      try {
        const animeIds = [...grid.querySelectorAll(".anime-card")].map(item => Number(item.dataset.animeId));
        const payload = await api("/api/animes/custom-sort", {method:"POST",body:JSON.stringify({anime_ids:animeIds})});
        commitAnimes(payload.animes || state.animes);
      } catch (error) { toast(error.message,"error"); renderCollection(); }
    });
  }
  const pending = new WeakMap();
  function update(grid, items) {
    if (pending.has(grid)) {
      cancelAnimationFrame(pending.get(grid));
      pending.delete(grid);
    }
    bind(grid);
    const wanted = new Set(items.map(item => String(item.id)));
    const old = new Map([...grid.children].map(node => [node.dataset.animeId, node]));
    for (const [id, node] of old) if (!wanted.has(id)) node.remove();
    let cursor = grid.firstElementChild;
    const template = document.createElement("template");
    // The drag handler persists every ID from the DOM. Always finish custom
    // order synchronously. Also reconcile previously visible cards immediately.
    const batch = items.length > 96 && collectionSortMode() !== "custom";
    let index = 0;
    function renderBatch() {
      pending.delete(grid);
      const limit = index + 48;
      while (index < items.length && (!batch || cursor || index < limit)) {
        const item = items[index++];
        const html = animeCard(item), id = String(item.id);
        let node = old.get(id);
        if (!node || markup.get(node) !== html) {
          template.innerHTML = html.trim();
          const fresh = template.content.firstElementChild;
          markup.set(fresh, html);
          if (node) { if (cursor === node) cursor = fresh; node.replaceWith(fresh); }
          node = fresh;
        }
        // Reusing a card must not permanently hide a cover that failed while
        // offline. Retry failed images as the old full rebuild did; retain good ones.
        const image = node.querySelector("img");
        if (image?.style.display === "none" && image.complete && navigator.onLine !== false) {
          image.style.display = "";
          image.src = image.getAttribute("src");
        }
        if (node === cursor) cursor = cursor.nextElementSibling;
        else grid.insertBefore(node, cursor);
      }
      if (index < items.length) pending.set(grid, requestAnimationFrame(renderBatch));
    }
    renderBatch();
  }
  return {update};
})();

function renderCollection() {
  ensureVisibleCollection();
  const items = filteredAnimes();
  $("#animeGrid").dataset.columns = state.settings.collection_grid_columns || 0;
  $("#animeGrid").style.setProperty("--card-columns", Number(state.settings.collection_grid_columns) || 1);
  HandbookCollectionGrid.update($("#animeGrid"), items);
  $("#animeGrid").classList.toggle("custom-sort-mode", collectionSortMode() === "custom");
  $("#animeGrid").classList.toggle("hidden", items.length === 0);
  $("#collectionEmpty").classList.toggle("hidden", items.length !== 0);
  $("#emptyMessage").textContent = state.collectionKind === "custom"
    ? "这个自定义收藏夹还没有番剧。在原收藏夹的番名旁点击“移入”即可添加。"
    : state.animes.length
      ? "当前分类或搜索条件下没有番剧。"
      : state.sync.last_error ||
        "可以搜索添加番剧，也可以从本机 Kazumi 导入收藏。";
  $("#emptySyncButton").classList.toggle("hidden", state.collectionKind === "custom");
  if ($("#collectionSearchScope")) {
    const searching = Boolean(state.search.trim());
    const expanded = collectionSearchScope.all || collectionSearchScope.anySeason;
    $("#collectionSearchScope").classList.toggle("hidden", !searching || (items.length > 0 && !expanded));
    $("#collectionEmptyTitle").textContent = searching ? "没有找到匹配的收藏" : "这里还没有收藏";
    if (searching) {
      $("#emptyMessage").textContent = "可以换个关键词，或扩大搜索范围。";
      $("#emptySyncButton").classList.add("hidden");
    }
    const category = state.collectionKind === "custom"
      ? state.custom_collections.find(item => Number(item.id) === Number(state.customCollectionId))?.name
      : CATEGORIES.find(item => item.id === state.category)?.name;
    const all = collectionSearchScope.all || state.collectionKind === "all";
    const seasons = collectionSearchScope.anySeason ? 0 : state.seasonFilters.size;
    $("#collectionScopeLabel").textContent = `搜索范围：${all ? "全部收藏" : category || "当前收藏夹"} · ${seasons ? `${seasons} 个选定季度` : "不限季度"}`;
    $("#collectionSearchAll").hidden = all;
    $("#collectionSearchAnySeason").hidden = !seasons;
    $("#collectionSearchRestore").hidden = !expanded;
  }
  const ratingVisibility = state.settings.category_rating_visibility || {};
  $("#collectionRatingToggle").checked = ratingVisibility[activeVisibilityKey()] !== false;
  $("#progressBarToggle").checked = showProgressBar();
  applyCollectionToolbarVisibility();
  updateSortPicker();
}

