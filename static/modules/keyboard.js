const SHORTCUT_ACTIONS = [
  {id:"collection",name:"打开收藏夹",page:"collection",key:"1",enabled:true},
  {id:"schedule",name:"打开周表",page:"schedule",key:"2",enabled:true},
  {id:"timeline",name:"打开看番记录",page:"timeline",key:"3",enabled:true},
  {id:"statistics",name:"打开记录统计",page:"statistics",key:"4",enabled:true},
  {id:"ranking",name:"打开排名",page:"ranking",key:"5",enabled:true},
  {id:"settings",name:"打开设置",page:"settings",key:"6",enabled:true},
  {id:"library",name:"打开媒体库",page:"library",key:"7",enabled:true},
  {id:"previous",name:"上一个界面",key:"ArrowUp",enabled:true},
  {id:"next",name:"下一个界面",key:"ArrowDown",enabled:true},
  {id:"sidebar",name:"收起 / 展开侧边栏",key:"b",enabled:true},
  {id:"shutdown",name:"关闭本机后台（需要确认）",key:"Ctrl+Shift+q",enabled:false,desktop:true},
  {id:"search",name:"聚焦当前页面搜索",key:"/",enabled:false},
  {id:"new_record",name:"新建感想",key:"n",enabled:false},
  {id:"quick_record",name:"快速写记录（含播放器）",key:"Ctrl+Shift+Enter",enabled:true},
  {id:"new_ranking",name:"新增排名表单",key:"Alt+n",enabled:false},
  {id:"refresh_schedule",name:"刷新周表",key:"Alt+r",enabled:false},
  {id:"filter",name:"打开当前页排序与筛选",key:"f",enabled:false},
  // ===== 播放器（对齐 Kazumi 的 defaultShortcuts；scope=player 只在本地播放器里生效）=====
  // 播放器是弹窗，弹窗打开时全局导航快捷键整体让位，所以这里可以和导航用同键
  // （比如 1/2/3 在播放器里是倍速），校验按 scope 分组做。
  {id:"player_play_pause",name:"播放 / 暂停",key:"Space",enabled:true,scope:"player"},
  {id:"player_rewind",name:"快退 5 秒",key:"ArrowLeft",enabled:true,scope:"player"},
  {id:"player_forward",name:"快进 5 秒（按住加速播放）",key:"ArrowRight",enabled:true,scope:"player"},
  {id:"player_volume_up",name:"音量加",key:"ArrowUp",enabled:true,scope:"player"},
  {id:"player_volume_down",name:"音量减",key:"ArrowDown",enabled:true,scope:"player"},
  {id:"player_mute",name:"静音",key:"m",enabled:true,scope:"player"},
  {id:"player_fullscreen",name:"全屏 / 退出全屏",key:"f",enabled:true,scope:"player"},
  {id:"player_danmaku",name:"弹幕开关",key:"d",enabled:true,scope:"player"},
  {id:"player_screenshot",name:"截图",key:"s",enabled:true,scope:"player"},
  {id:"player_screenshot_copy",name:"截图并复制到剪贴板",key:"Shift+s",enabled:true,scope:"player"},
  {id:"player_scene",name:"独立书签 · 收藏名场面",key:"b",enabled:true,scope:"player"},
  {id:"player_scene_edit",name:"独立书签 · 收藏并写感想",key:"Shift+b",enabled:true,scope:"player"},
  {id:"player_rating",name:"本集评分",key:"r",enabled:true,scope:"player"},
  {id:"player_review",name:"写本集评价",key:"Shift+r",enabled:true,scope:"player"},
  {id:"player_rate_previous",name:"补评连播上一集",key:"Alt+r",enabled:true,scope:"player"},
  {id:"player_prev",name:"上一集",key:"p",enabled:true,scope:"player"},
  {id:"player_next",name:"下一集",key:"n",enabled:true,scope:"player"},
  {id:"player_skip",name:"跳过（按设定的秒数快进）",key:"k",enabled:true,scope:"player"},
  {id:"player_speed_down",name:"倍速减",key:"z",enabled:true,scope:"player"},
  {id:"player_speed_up",name:"倍速加",key:"x",enabled:true,scope:"player"},
  {id:"player_speed_1",name:"倍速：1 倍",key:"1",enabled:true,scope:"player"},
  {id:"player_speed_2",name:"倍速：2 倍",key:"2",enabled:true,scope:"player"},
  {id:"player_speed_3",name:"倍速：3 倍",key:"3",enabled:true,scope:"player"},
];
function shortcutKeysFor(item, fallback) {
  if (item) {
    if (Array.isArray(item.keys)) return item.keys.filter((key) => typeof key === "string" && key);
    if (typeof item.key === "string") return item.key ? [item.key] : [];
  }
  return fallback ? [fallback] : [];
}
function keyboardPreferences(value=state.settings.keyboard_shortcuts) {
  const bindings = Object.fromEntries(SHORTCUT_ACTIONS.map(action=>[action.id,{enabled:typeof value?.bindings?.[action.id]?.enabled==="boolean"?value.bindings[action.id].enabled:action.enabled,keys:shortcutKeysFor(value?.bindings?.[action.id],action.key)}]));
  // A pre-existing custom binding keeps its key when the quick action is first introduced.
  if (!value?.bindings?.quick_record && Object.entries(bindings).some(([id, binding]) =>
    id !== "quick_record" && binding.enabled && binding.keys.includes(bindings.quick_record.keys[0]))) {
    bindings.quick_record.enabled = false;
  }
  // Preserve pre-existing player bindings on upgrade.
  for (const id of ["player_scene","player_scene_edit","player_rating","player_review","player_rate_previous"]) {
    if (!value?.bindings?.[id] && SHORTCUT_ACTIONS.some(a => a.id !== id &&
        (a.scope === "player" || a.id === "quick_record") && bindings[a.id].enabled &&
        bindings[a.id].keys.some(k => bindings[id].keys.includes(k)))) bindings[id].enabled = false;
  }
  const copy = bindings.player_screenshot_copy;
  if (!value?.bindings?.player_screenshot_copy && SHORTCUT_ACTIONS.some(({ id, scope }) =>
    id !== "player_screenshot_copy" && (scope === "player" || id === "quick_record") &&
    bindings[id].enabled && bindings[id].keys.includes(copy.keys[0]))) {
    copy.enabled = false;
  }
  return {enabled:value?.enabled!==false,bindings};
}
function shortcutKey(event) {
  if(event.button===3 || event.button===4) return [event.ctrlKey?"Ctrl":"",event.altKey?"Alt":"",event.shiftKey?"Shift":"",event.metaKey?"Meta":"",event.button===3?"MouseBack":"MouseForward"].filter(Boolean).join("+");
  if(typeof event.key!=="string")return "";
  if(["Control","Alt","Shift","Meta","Dead","Unidentified","Process","Tab"].includes(event.key))return "";
  const key=event.key===" "?"Space":event.key.length===1?event.key.toLowerCase():event.key;
  if(key==="+" || !((key.length===1&&/^[\x21-\x7e]$/.test(key))||["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End","PageUp","PageDown","Escape","Enter","Space","Backspace","Delete"].includes(key)||/^F(?:[1-9]|1[0-2])$/.test(key)))return "";
  return [event.ctrlKey?"Ctrl":"",event.altKey?"Alt":"",event.shiftKey?"Shift":"",event.metaKey?"Meta":"",key].filter(Boolean).join("+");
}
function shortcutLabel(key) {
  const labels={MouseBack:"鼠标后退侧键",MouseForward:"鼠标前进侧键",ArrowUp:"↑",ArrowDown:"↓",ArrowLeft:"←",ArrowRight:"→",Space:"空格",Escape:"Esc"};
  return key.split("+").map(part=>labels[part]||part).join(" + ");
}
function shortcutScope(action) {
  return action.scope === "player" ? "player" : "app";
}
function validateKeyboardPreferences(value) {
  // 全局和播放器各自一套命名空间：播放器在弹窗里接管按键，和导航同键不冲突。
  const used = { app: new Map(), player: new Map() };
  for (const action of SHORTCUT_ACTIONS) {
    const item = value.bindings[action.id];
    if (action.id.startsWith("player_scene") && !window.handbookScenes?.separate) continue;
    if (!item || !item.enabled || (action.desktop && window.handbookOnline)) continue;
    const bucket = used[shortcutScope(action)];
    for (const key of item.keys) {
      if (!key) continue;
      if (bucket.has(key)) throw Error(`快捷键「${shortcutLabel(key)}」重复：${bucket.get(key)}、${action.name}`);
      bucket.set(key, action.name);
    }
  }
  if (value.bindings.quick_record?.enabled) {
    for (const key of value.bindings.quick_record.keys) {
      if (used.player.has(key)) throw Error(`快捷键「${shortcutLabel(key)}」重复：快速写记录、${used.player.get(key)}`);
    }
  }
  // A disabled scene feature must not reserve shortcuts on the backend, either.
  if (!window.handbookScenes?.separate) {
    for (const id of ["player_scene","player_scene_edit"]) {
      const binding = value.bindings[id];
      if (binding?.keys.some(k => used.player.has(k) || (value.bindings.quick_record?.enabled &&
          value.bindings.quick_record.keys.includes(k)))) binding.enabled = false;
    }
  }
  return value;
}
const SHORTCUT_GROUPS = [
  { title: "切换界面", actions: ["collection", "library", "schedule", "timeline", "statistics", "ranking", "settings", "previous", "next"] },
  { title: "界面操作", actions: ["sidebar", "search", "filter"] },
  { title: "记录与周表", actions: ["quick_record", "new_record", "new_ranking", "refresh_schedule"] },
  {
    title: "播放器 · 播放控制",
    hint: "只在本地播放器打开时生效",
    actions: ["player_play_pause", "player_rewind", "player_forward", "player_skip", "player_prev", "player_next", "player_volume_up", "player_volume_down", "player_mute", "player_fullscreen"],
  },
  {
    title: "播放器 · 字幕与截图",
    actions: ["player_danmaku", "player_screenshot", "player_screenshot_copy", "player_scene", "player_scene_edit"],
  },
  {
    title: "播放器 · 单集观感",
    hint: "评分卡内按 1–9 选档，0 选第十档",
    actions: ["player_rating", "player_review", "player_rate_previous"],
  },
  {
    title: "播放器 · 倍速",
    actions: ["player_speed_down", "player_speed_up", "player_speed_1", "player_speed_2", "player_speed_3"],
  },
  { title: "系统", actions: ["shutdown"] },
];
function shortcutActionName(action) {
  return action.page ? `打开${pageLabel(action.page)}` : action.name;
}
function shortcutRowKeys(row) {
  return [...row.querySelectorAll("[data-key-chip]")].map((node) => node.dataset.key);
}
function readKeyboardSettings() {
  return validateKeyboardPreferences({
    enabled: $("#keyboardEnabledInput").checked,
    bindings: Object.fromEntries(SHORTCUT_ACTIONS.map((action) => {
      const row = $(`[data-shortcut-action="${action.id}"]`);
      if (!row && action.id.startsWith("player_scene")) return [action.id, keyboardPreferences().bindings[action.id]];
      return [action.id, {
        enabled: row.querySelector("[data-shortcut-enabled]").checked,
        keys: shortcutRowKeys(row),
      }];
    })),
  });
}
function refreshKeyboardStatus() {
  try {
    readKeyboardSettings();
    $("#keyboardStatus").textContent = "";
    return true;
  } catch (error) {
    $("#keyboardStatus").textContent = error.message;
    return false;
  }
}
function captureShortcutKey(row, action, key) {
  const current = shortcutRowKeys(row);
  if (!key || current.includes(key)) {
    paintShortcutKeys(row, action, current);
    refreshKeyboardStatus();
    return;
  }
  paintShortcutKeys(row, action, [...current, key]);
  if (!refreshKeyboardStatus()) paintShortcutKeys(row, action, current);
}
function paintShortcutKeys(row, action, keys, options = {}) {
  const box = row.querySelector("[data-shortcut-keys]");
  box.replaceChildren();
  keys.forEach((key) => {
    const chip = document.createElement("span");
    chip.className = "shortcut-chip";
    chip.dataset.keyChip = "";
    chip.dataset.key = key;
    const label = document.createElement("span");
    label.className = "shortcut-chip-label";
    label.textContent = shortcutLabel(key);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "shortcut-chip-remove";
    remove.dataset.shortcutRemove = "";
    remove.setAttribute("aria-label", `移除快捷键 ${shortcutLabel(key)}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      paintShortcutKeys(row, action, shortcutRowKeys(row).filter((item) => item !== key));
      refreshKeyboardStatus();
    });
    chip.append(label, remove);
    box.append(chip);
  });
  if (options.capture) {
    const input = document.createElement("input");
    input.type = "text";
    input.readOnly = true;
    input.className = "shortcut-capture";
    input.dataset.shortcutKey = "";
    input.dataset.key = "";
    input.placeholder = "按下按键…";
    input.setAttribute("aria-label", `为${shortcutActionName(action)}录入快捷键`);
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229 || event.key === "Tab") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { input.blur(); return; }
      const key = shortcutKey(event);
      if (!key) return;
      captureShortcutKey(row, action, key);
    });
    input.addEventListener("blur", () => {
      if (input.isConnected) paintShortcutKeys(row, action, shortcutRowKeys(row));
    });
    box.append(input);
    input.focus();
    return;
  }
  const add = document.createElement("button");
  add.type = "button";
  add.className = "shortcut-add";
  add.dataset.shortcutAdd = "";
  add.textContent = keys.length ? "＋" : "＋ 添加按键";
  add.setAttribute("aria-label", `为${shortcutActionName(action)}添加快捷键`);
  add.addEventListener("click", () => paintShortcutKeys(row, action, shortcutRowKeys(row), { capture: true }));
  box.append(add);
}
function buildShortcutRow(action, item) {
  const row = document.createElement("div");
  row.className = "keyboard-binding";
  row.dataset.shortcutAction = action.id;
  const name = document.createElement("span");
  name.className = "keyboard-binding-name";
  name.textContent = shortcutActionName(action);
  const keys = document.createElement("div");
  keys.className = "keyboard-keys";
  keys.dataset.shortcutKeys = "";
  const toggle = document.createElement("label");
  toggle.className = "switch-row compact";
  const check = document.createElement("input");
  check.type = "checkbox";
  check.dataset.shortcutEnabled = "";
  check.checked = item.enabled;
  check.setAttribute("aria-label", `启用${shortcutActionName(action)}快捷键`);
  check.addEventListener("change", refreshKeyboardStatus);
  const visual = document.createElement("span");
  visual.className = "switch";
  toggle.append(check, visual);
  row.append(name, keys, toggle);
  paintShortcutKeys(row, action, item.keys);
  return row;
}
// ===== 全局快捷键：由后台向 Windows 登记，页面只负责接收「弹出来」的通知 =====
let hotkeyChannel = null;
function hotkeyScopeValue() {
  return state.settings?.hotkey_scope === "global" ? "global" : "app";
}
async function refreshHotkeyStatus() {
  const select = $("#hotkeyScopeInput");
  const status = $("#hotkeyStatus");
  if (select) select.value = hotkeyScopeValue();
  if (!status) return;
  // 说明文字会被收进标题右边的问号；带 id 的这一行是运行时状态，必须留在页面上。
  if (hotkeyScopeValue() !== "global") {
    status.textContent = "";
    status.hidden = true;
    status.classList.remove("is-error");
    return;
  }
  status.hidden = false;
  try {
    const info = await api("/api/hotkey/state");
    status.textContent = info.active
      ? `已登记为全局快捷键：${shortcutLabel(info.key)}`
      : `没能登记：${info.error || "后台没有登记成功"}，换一个组合键再试`;
    status.classList.toggle("is-error", !info.active);
  } catch (error) {
    status.textContent = "查不到全局快捷键状态，请确认后台已更新并重启过";
    status.classList.add("is-error");
  }
}
async function saveHotkeyScope(value) {
  const select = $("#hotkeyScopeInput");
  try {
    const payload = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ hotkey_scope: value }),
    });
    state.settings = payload.settings;
    applyHotkeyScope();
    await refreshHotkeyStatus();
  } catch (error) {
    if (select) select.value = hotkeyScopeValue();
    toast(error.message, "error");
  }
}
function applyHotkeyScope() {
  if (hotkeyScopeValue() !== "global") {
    if (hotkeyChannel) hotkeyChannel.close();
    hotkeyChannel = null;
    return;
  }
  if (hotkeyChannel) return;
  try {
    hotkeyChannel = new EventSource("/api/hotkey/events");
    hotkeyChannel.onmessage = (event) => {
      if (event.data === "quick-record" && typeof openQuickRecord === "function") openQuickRecord();
    };
  } catch (error) {
    hotkeyChannel = null;
  }
}
// 独立窗口只显示记录卡片，桌面壳通过 Qt WebChannel 接收拖动和关闭。
let quickRecordStandalone = false;
function quickRecordWindowMode() {
  const params = new URLSearchParams(location.search);
  return params.get("window") === "quick";
}

function closeQuickRecordWindow() {
  if (window.__quickBridge) {
    window.__quickBridge.closeWindow();
    return;
  }
  const api = window.pywebview && window.pywebview.api;
  if (api && typeof api.close_window === "function") {
    api.close_window();
    return;
  }
  try { window.close(); } catch (error) { /* 浏览器不让关就留着 */ }
}

function setupQuickBridge() {
  new window.QWebChannel(window.qt.webChannelTransport, (channel) => {
    const bridge = window.__quickBridge = channel.objects.hb || null;
    const pin = document.querySelector("#quickRecordPin");
    if (!pin || !bridge?.isAlwaysOnTop || !bridge.setAlwaysOnTop) return;
    const apply = (enabled) => {
      pin.setAttribute("aria-pressed", String(enabled));
      pin.title = enabled ? "取消置顶" : "设为置顶";
      pin.hidden = false;
    };
    bridge.isAlwaysOnTop(apply);
    let switching = false;
    pin.addEventListener("click", () => {
      if (switching) return;
      switching = true;
      bridge.setAlwaysOnTop(pin.getAttribute("aria-pressed") !== "true", (enabled) => {
        apply(enabled);
        switching = false;
      });
    });
  });
}

// 卡片标题行当拖动条：按住它就能挪窗口（浏览器里挪卡片本身）
function enableComposerDrag(dialog) {
  const handle = dialog.querySelector(".composer-heading");
  if (!handle || handle.dataset.dragReady) return;
  handle.dataset.dragReady = "1";
  let session = null;
  handle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || session) return;
    if (event.target.closest("button, a, input, textarea, select")) return;
    const bridge = window.__quickBridge;
    if (document.body.classList.contains("quick-native") && !bridge) return;
    const rect = dialog.getBoundingClientRect();
    session = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.screenX,
      lastY: event.screenY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      bridge,
    };
    if (!session.bridge) {
      // 网页内：把它从「居中」切成固定定位再跟着走
      dialog.classList.add("quick-record-moved");
      dialog.style.left = `${rect.left}px`;
      dialog.style.top = `${rect.top}px`;
    }
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (session?.pointerId !== event.pointerId) return;
    if (session.bridge) {
      session.bridge.moveBy(
        Math.round(event.screenX - session.lastX),
        Math.round(event.screenY - session.lastY),
      );
      session.lastX = event.screenX;
      session.lastY = event.screenY;
      return;
    }
    const left = Math.min(innerWidth - session.width, session.left + event.clientX - session.startX);
    const top = Math.min(innerHeight - session.height, session.top + event.clientY - session.startY);
    dialog.style.left = `${Math.max(0, left)}px`;
    dialog.style.top = `${Math.max(0, top)}px`;
  });
  handle.addEventListener("lostpointercapture", () => { session = null; });
  dialog.addEventListener("close", () => {
    session = null;
    dialog.classList.remove("quick-record-moved");
    dialog.style.removeProperty("left");
    dialog.style.removeProperty("top");
  });
}

function openQuickRecordFromLocation() {
  const windowMode = quickRecordWindowMode();
  const nativeChrome = Boolean(window.qt?.webChannelTransport && window.QWebChannel);
  if (!windowMode && location.hash !== "#quick-record") return;
  if (windowMode) {
    document.body.classList.add("quick-window");
    if (nativeChrome) document.body.classList.add("quick-native");
    if (nativeChrome) setupQuickBridge();
  } else {
    history.replaceState(null, "", location.pathname + location.search);
  }
  quickRecordStandalone = true;
  // 记完（或按 Esc 取消）就自己退场：独立窗口直接销毁，浏览器窗口退回原来那套
  document.querySelector("#quickRecordDialog")?.addEventListener("close", () => {
    if (!quickRecordStandalone) return;
    window.setTimeout(() => {
      if (windowMode) closeQuickRecordWindow();
      else { try { window.close(); } catch (error) { /* 浏览器不让关就留着 */ } }
    }, 120);
  });
  const attempt = (tries) => {
    const dialog = document.querySelector("#quickRecordDialog");
    if (typeof openQuickRecord === "function" && dialog) {
      openQuickRecord();
    } else if (tries < 40) setTimeout(() => attempt(tries + 1), 150);
  };
  attempt(0);
}

// 设置页里的入口：弹独立的写记录窗口（和热键走同一条后端路径）
function bindQuickRecordWindowButton() {
  const button = document.querySelector("#openQuickRecordWindow");
  if (!button || button.dataset.bound) return;
  button.dataset.bound = "1";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api("/api/quick-record/open", { method: "POST" });
    } catch (error) {
      toast(`打不开写记录窗口：${error.message || error}`, "error");
    } finally {
      button.disabled = false;
    }
  });
}

function renderKeyboardSettings(value = keyboardPreferences()) {
  $("#keyboardEnabledInput").checked = value.enabled;
  const scope = $("#hotkeyScopeInput");
  if (scope) {
    scope.value = hotkeyScopeValue();
    if (!scope.dataset.bound) {
      scope.dataset.bound = "1";
      // 和「在线播放默认规则」那类选项一致：选完就生效，不用再去点保存。
      scope.addEventListener("change", () => saveHotkeyScope(scope.value === "global" ? "global" : "app"));
    }
  }
  refreshHotkeyStatus();
  $("#keyboardStatus").textContent = "";
  const list = $("#keyboardBindings");
  list.replaceChildren();
  SHORTCUT_GROUPS.forEach((group) => {
    const actions = group.actions
      .map((id) => SHORTCUT_ACTIONS.find((action) => action.id === id))
      .filter((action) => action && !(action.desktop && window.handbookOnline)
        && (!action.id.startsWith("player_scene") || window.handbookScenes?.separate));
    if (!actions.length) return;
    const section = document.createElement("section");
    section.className = "keyboard-group";
    const title = document.createElement("p");
    title.className = "keyboard-group-title";
    title.textContent = group.title;
    if (group.hint) {
      const hint = document.createElement("span");
      hint.className = "keyboard-group-hint";
      hint.textContent = group.hint;
      title.append(hint);
    }
    section.append(title);
    actions.forEach((action) => section.append(buildShortcutRow(action, value.bindings[action.id])));
    list.append(section);
  });
  $("#resetKeyboardBindings").onclick = () => renderKeyboardSettings(keyboardPreferences({}));
}
function isKeyboardEditingTarget(target) {
  return target instanceof Element && (target.isContentEditable || Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"], [role="slider"], video, audio')));
}
function settingsDialogOpen() {
  const dialog = document.querySelector("#settingsModal");
  return Boolean(dialog?.open);
}
function currentShortcutView() {
  return settingsDialogOpen() ? "settings" : state.activeView;
}
function navigateByShortcut(view) {
  if (view === "settings" && settingsDialogOpen()) return true;
  if (view !== "settings") {
    const dialog = document.querySelector("#settingsModal");
    if (dialog?.open) dialog.close();
  }
  const button=document.querySelector(`.nav-item[data-nav-id="${view}"]`);
  if(!button||button.disabled||button.hidden||button.classList.contains("hidden"))return false;
  button.click();return true;
}
function runShortcut(action) {
  if(action.page)return navigateByShortcut(action.page);
  if(action.id==="previous"||action.id==="next"){
    // 用 pageVisible：媒体库不在 sidebar_visibility 里，隐藏后也得跳过。
    const order=sidebarOrder().filter(id=>pageVisible(id));
    const index=order.indexOf(currentShortcutView());if(!order.length||index<0)return false;
    // Stop at the first/last page instead of wrapping around.
    const target=index+(action.id==="next"?1:-1);
    if(target<0||target>=order.length)return false;
    return navigateByShortcut(order[target]);
  }
  if(action.id==="sidebar"){setSidebarCollapsed(!$(".app-shell").classList.contains("sidebar-collapsed"));return true;}
  if(action.id==="shutdown"){if(window.handbookOnline)return false;shutdownHandbookBackend();return true;}
  if(action.id==="search"){
    const libraryTarget=(typeof librarySidebar!=="undefined"&&librarySidebar.kind==="image")?"#libImageSearch":"#libSearch";
    const selector={collection:"#searchInput",schedule:"#scheduleSearch",timeline:"#timelineSearchInput",library:libraryTarget}[state.activeView];const input=selector&&$(selector);
    // offsetParent 为 null = 被 hidden 的祖先藏起来了（媒体库详情页就是这样），
    // 这时候 focus 没有视觉反馈，等于按键失灵，直接当作没有目标。
    if(!input||input.offsetParent===null)return false;input.focus();input.select();return true;
  }
  if(action.id==="new_record"){if(!navigateByShortcut("timeline"))return false;$("#writeNoteButton").click();return true;}
  if(action.id==="quick_record")return openQuickRecord();
  if(action.id==="new_ranking"){if(!navigateByShortcut("ranking"))return false;$("#createRankingButton").click();return true;}
  if(action.id==="refresh_schedule"){if(!navigateByShortcut("schedule"))return false;$("#scheduleRefresh").click();return true;}
  if(action.id==="filter"){
    const button=$({collection:"#collectionFloatingButton",schedule:"#scheduleFilterButton"}[state.activeView]||"#no-shortcut-target");if(!button)return false;button.click();return true;
  }
  return false;
}
function shortcutIsEditing(event, action) {
  const player = document.querySelector("#offlinePlayer[open]");
  const isEditing = target => {
    if (action.id === "quick_record" && target instanceof Element && player?.contains(target)
      && target.matches('video, audio, input[type="range"], [role="slider"]')) return false;
    return isKeyboardEditingTarget(target);
  };
  return isEditing(document.activeElement) || event.composedPath().some(isEditing);
}

document.addEventListener("keydown",event=>{
  if(event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229)return;
  const preferences=keyboardPreferences();if(!preferences.enabled)return;
  const key=shortcutKey(event);if(!key)return;
  // 只认全局（scope=app）的动作：播放器动作由播放器自己的 handler 处理，
  // 否则 ↑/↓、1/2/3 这类同键动作会在这里撞成「匹配到多个」而双双失效。
  const matches=SHORTCUT_ACTIONS.filter(action=>shortcutScope(action)==="app"&&preferences.bindings[action.id].enabled&&preferences.bindings[action.id].keys.includes(key));
  if(matches.length!==1)return;
  if(shortcutIsEditing(event,matches[0]))return;
  if (matches[0].id === "quick_record") {
    if (runShortcut(matches[0])) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    return;
  }
  if(document.querySelector("#quickRecordDialog[open]"))return;
  // The settings page is a dialog, but it is also a sidebar entry, so navigation
  // shortcuts stay available there. Every other open dialog still wins.
  const navigates=Boolean(matches[0].page)||matches[0].id==="previous"||matches[0].id==="next";
  if(document.querySelector("dialog[open]")&&!(navigates&&settingsDialogOpen()))return;
  // A bound key belongs to the app even when its action cannot run (first/last page).
  event.preventDefault();
  runShortcut(matches[0]);
});

// A bound side button belongs to the app: it is claimed even when the action
// cannot run (first/last page, open dialog, focused editor), so the browser
// never falls back to its own back/forward history navigation.
const claimedShortcutMouseButtons=new Set();
function handleShortcutMouse(event) {
  if(event.button!==3&&event.button!==4)return;
  if(event.type!=="mousedown") {
    if(claimedShortcutMouseButtons.has(event.button)) {
      event.preventDefault();event.stopPropagation();
      if(event.type==="auxclick")claimedShortcutMouseButtons.delete(event.button);
    }
    return;
  }
  claimedShortcutMouseButtons.delete(event.button);
  const input=document.activeElement;
  if(input?.matches(".shortcut-capture")) {
    // 录入状态下按鼠标侧键：和键盘一样追加一个按键。
    event.preventDefault();event.stopPropagation();claimedShortcutMouseButtons.add(event.button);
    const row=input.closest("[data-shortcut-action]");
    const action=row&&SHORTCUT_ACTIONS.find(item=>item.id===row.dataset.shortcutAction);
    const key=shortcutKey(event);
    if(action&&key)captureShortcutKey(row,action,key);
    return;
  }
  const prefs=keyboardPreferences();if(!prefs.enabled)return;
  const key=shortcutKey(event);
  if (document.querySelector("#offlinePlayer[open]") && !document.querySelector("dialog:modal") &&
      typeof pcShortcutActionFor === "function") {
    const id = pcShortcutActionFor(event);
    if (id && PC_SHORTCUT_RUNNERS[id]) {
      claimedShortcutMouseButtons.add(event.button);
      event.preventDefault();
      event.stopPropagation();
      if (!shortcutIsEditing(event, {id})) {
        PC_SHORTCUT_RUNNERS[id]($("#offlineVideo"));
        pcWake();
      }
      return;
    }
  }
  const matches=SHORTCUT_ACTIONS.filter(action=>shortcutScope(action)==="app"&&prefs.bindings[action.id].enabled&&prefs.bindings[action.id].keys.includes(key));
  if(matches.length!==1)return;
  claimedShortcutMouseButtons.add(event.button);
  if(!event.defaultPrevented){event.preventDefault();event.stopPropagation();}
  if(shortcutIsEditing(event,matches[0]))return;
  if(matches[0].id==="quick_record"){runShortcut(matches[0]);return;}
  if(document.querySelector("#quickRecordDialog[open]"))return;
  const navigates=Boolean(matches[0].page)||matches[0].id==="previous"||matches[0].id==="next";
  if(document.querySelector('dialog[open]')&&!(navigates&&settingsDialogOpen()))return;
  runShortcut(matches[0]);
}
['mousedown','mouseup','auxclick'].forEach(type=>document.addEventListener(type,handleShortcutMouse,{capture:true,passive:false}));
window.addEventListener('blur',()=>claimedShortcutMouseButtons.clear());
