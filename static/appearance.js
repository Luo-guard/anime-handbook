// Shared by the first paint and live settings changes.
(() => {
  // Device-local layout preference: available before the first paint and API load.
  const sidebarStorageKey = "handbook.sidebarCollapsed";
  let sidebarCollapsed = false;
  try { sidebarCollapsed = localStorage.getItem(sidebarStorageKey) === "true"; } catch (_) {}
  document.documentElement.dataset.sidebarCollapsed = String(sidebarCollapsed);
  window.handbookSidebar = {
    set(collapsed) {
      document.documentElement.dataset.sidebarCollapsed = String(Boolean(collapsed));
      try { localStorage.setItem(sidebarStorageKey, String(Boolean(collapsed))); } catch (_) {}
    },
  };

  // 只保留当前壁纸。按实际 cover 裁剪和遮罩采样，旧图加载完成不能覆盖新主题。
  let wallpaper = null;
  let resizeTimer;
  function sampleWallpaper() {
    const root = document.documentElement;
    const image = wallpaper?.image;
    if (!image?.naturalWidth || !image.naturalHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 24;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = Math.max(innerWidth / image.naturalWidth, innerHeight / image.naturalHeight);
    if (!scale) return;
    const w = innerWidth / scale, h = innerHeight / scale;
    ctx.fillStyle = "#f5f4ef";
    ctx.fillRect(0, 0, 40, 24);
    ctx.globalAlpha = 1 - wallpaper.overlay;
    ctx.drawImage(image, (image.naturalWidth - w) / 2, (image.naturalHeight - h) / 2, w, h, 0, 0, 40, 24);
    try {
      const pixels = ctx.getImageData(0, 0, 40, 24).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum += .2126 * pixels[i] + .7152 * pixels[i+1] + .0722 * pixels[i+2];
      }
      root.dataset.wallpaperInk = sum / (40 * 24) < 140 ? "light" : "dark";
    } catch {
      delete root.dataset.wallpaperInk;
    }
  }
  window.addEventListener?.("resize", () => {
    if (!wallpaper) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(sampleWallpaper, 160);
  });

  function adaptWallpaper(root, url, mode, overlay) {
    if (!url || mode !== "auto") {
      wallpaper = null;
      if (url && ["light", "dark"].includes(mode)) root.dataset.wallpaperInk = mode;
      else delete root.dataset.wallpaperInk;
      return;
    }
    if (wallpaper?.url === url) {
      if (wallpaper.overlay !== overlay) {
        wallpaper.overlay = overlay;
        sampleWallpaper();
      }
      return;
    }
    delete root.dataset.wallpaperInk;
    const image = new Image();
    wallpaper = { url, overlay, image };
    image.onload = () => { if (wallpaper?.image === image) sampleWallpaper(); };
    image.onerror = () => { if (wallpaper?.image === image) wallpaper = null; };
    image.src = url;
  }

  function apply(settings = {}, accountId = "local", options = {}) {
    const root = document.documentElement;
    root.dataset.collectionLayout = ["compact", "immersive"].includes(settings.collection_layout) ? settings.collection_layout : "standard";
    root.dataset.theme = settings.theme_color || "forest";
    ["--green-950", "--green-900", "--green-800", "--green-700", "--green-600", "--green-500", "--green-100", "--green-50", "--theme-rgb", "--active-inset"].forEach(property => root.style.removeProperty(property));
    if (root.dataset.theme === "custom") applyCustomThemeColor(settings.custom_theme_color || "#2e6d4e");
    const enabled = settings.custom_background_enabled === true;
    root.classList.toggle("has-custom-background", enabled);
    const backgroundUrl = options.backgroundUrl || `/api/background?profile=${encodeURIComponent(settings.active_theme_profile || "default")}&account=${encodeURIComponent(accountId)}&v=${Number(settings.custom_background_version) || 0}`;
    if (enabled) root.style.setProperty("--custom-background", `url('${backgroundUrl}')`);
    else root.style.removeProperty("--custom-background");
    const overlay = Math.min(100, Math.max(0, Number(settings.custom_background_overlay_opacity ?? 82))) / 100;
    root.style.setProperty("--background-overlay-opacity", String(overlay));
    root.style.setProperty("--wallpaper-shadow", String(Math.min(100, Math.max(0, Number(settings.wallpaper_text_shadow ?? 45))) / 100));
    adaptWallpaper(root, enabled ? backgroundUrl : "", settings.wallpaper_text_mode || "auto", overlay);
  }

  function applyCustomThemeColor(hex) {
    const match = String(hex).match(/^#([0-9a-f]{6})$/i);
    if (!match) return;
    const rgb = [0, 2, 4].map((index) => parseInt(match[1].slice(index, index + 2), 16));
    const mix = (target, amount) => rgb.map((value, index) => Math.round(value * (1 - amount) + target[index] * amount));
    const color = (value) => `rgb(${value.join(" ")})`;
    const root = document.documentElement;
    root.style.setProperty("--green-700", color(rgb));
    root.style.setProperty("--green-600", color(mix([255, 255, 255], 0.16)));
    root.style.setProperty("--green-500", color(mix([255, 255, 255], 0.33)));
    root.style.setProperty("--green-800", color(mix([0, 0, 0], 0.18)));
    root.style.setProperty("--green-900", color(mix([0, 0, 0], 0.38)));
    root.style.setProperty("--green-950", color(mix([0, 0, 0], 0.63)));
    root.style.setProperty("--green-100", color(mix([255, 255, 255], 0.82)));
    root.style.setProperty("--green-50", color(mix([255, 255, 255], 0.93)));
    root.style.setProperty("--theme-rgb", rgb.join(", "));
    root.style.setProperty("--active-inset", color(mix([255, 255, 255], 0.58)));
  }

  window.handbookAppearance = { apply };
  const initial = document.getElementById("initialAppearance");
  if (initial) {
    try {
      const appearance = JSON.parse(initial.textContent);
      apply(appearance.settings, appearance.account_id);
      // 服务端可能已经随机选过主题；启动流程要用同一个结果，否则会闪一下再跳。
      window.handbookInitialAppearance = appearance;
    } catch (error) {
      console.warn("初始外观设置无法读取", error);
    }
  }
})();
