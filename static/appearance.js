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
  // E4 预览配色，分别用于暗、亮背景。自定义主题从原色生成两档。
  const titlePalette = {
    amber: ["#ffda90", "#6d4010"], violet: ["#e3c8ff", "#55327c"],
    rose: ["#ffc6d7", "#802945"], ocean: ["#a5e5ff", "#084e72"],
    forest: ["#afeac3", "#12492c"], teal: ["#96f0df", "#04534d"],
    indigo: ["#c5d3ff", "#233e88"], slate: ["#dbe6f4", "#2c3d56"],
  };
  const rgbOf = hex => hex.slice(1).match(/../g).map(part => parseInt(part, 16));
  const tint = (rgb, end, amount) => rgb.map(c => Math.round(c + (end - c) * amount));
  function luminance(r, g, b) {
    const linear = c => c <= 10 ? c / 3294.6 : ((c / 255 + .055) / 1.055) ** 2.4;
    return .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  }

  // 只看文字实际占用的范围，避免标题右侧大片亮区干扰判断。
  function headerBrightness(node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const { pixels, width, height } = wallpaper;
    const x0 = Math.max(0, Math.floor(rect.left * width / innerWidth));
    const x1 = Math.min(width, Math.ceil(rect.right * width / innerWidth));
    const y0 = Math.max(0, Math.floor((rect.top + scrollY) * height / innerHeight));
    const y1 = Math.min(height, Math.ceil((rect.bottom + scrollY) * height / innerHeight));
    let sum = 0, count = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        sum += luminance(pixels[i], pixels[i + 1], pixels[i + 2]);
        count++;
      }
    }
    return count ? sum / count : null;
  }

  function updateHeaderInk() {
    if (!wallpaper?.pixels) return;
    const root = document.documentElement;
    const palette = titlePalette[root.dataset.theme] || titlePalette.forest;
    for (const node of document.querySelectorAll(".view.active .page-header :is(h1,.eyebrow,.page-subtitle)")) {
      const bg = headerBrightness(node);
      if (bg === null) continue;
      const light = bg < .179;
      const end = light ? 255 : 0;
      const title = node.matches("h1");
      let rgb;
      if (title) {
        rgb = wallpaper.custom ? tint(wallpaper.custom, end, light ? .62 : .48) : rgbOf(palette[light ? 0 : 1]);
      } else {
        rgb = rgbOf(node.matches(".eyebrow") ? (light ? "#ffffff" : "#16221d") : (light ? "#e3e8e8" : "#364047"));
      }
      // 对比度不足时逐步靠近白或黑，优先保留主题色。
      const base = rgb;
      for (let step = 1; step <= 10; step++) {
        const ratio = (luminance(...rgb) + .05) / (bg + .05);
        if ((light ? ratio : 1 / ratio) >= (title ? 3 : 4.5)) break;
        rgb = tint(base, end, step / 10);
      }
      node.style.setProperty("--header-ink", `rgb(${rgb.join(" ")})`);
      node.style.setProperty("--header-shade", light ? "0 0 0" : "255 255 255");
    }
    root.dataset.headerInk = "auto";
  }

  document.addEventListener?.("DOMContentLoaded", () => {
    const observer = new ResizeObserver(updateHeaderInk);
    document.querySelectorAll(".main-content, .view .page-header :is(h1,.eyebrow,.page-subtitle)")
      .forEach(node => observer.observe(node));
    updateHeaderInk();
  });

  function sampleWallpaper() {
    const root = document.documentElement;
    const image = wallpaper?.image;
    if (!image?.naturalWidth || !image.naturalHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 80;
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = Math.max(innerWidth / image.naturalWidth, innerHeight / image.naturalHeight);
    if (!scale) return;
    const w = innerWidth / scale, h = innerHeight / scale;
    ctx.fillStyle = "#f5f4ef";
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1 - wallpaper.overlay;
    ctx.drawImage(image, (image.naturalWidth - w) / 2, (image.naturalHeight - h) / 2, w, h, 0, 0, width, height);
    try {
      const pixels = ctx.getImageData(0, 0, width, height).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum += .2126 * pixels[i] + .7152 * pixels[i+1] + .0722 * pixels[i+2];
      }
      root.dataset.wallpaperInk = sum / (width * height) < 140 ? "light" : "dark";
      Object.assign(wallpaper, { pixels, width, height });
      updateHeaderInk();
    } catch {
      delete root.dataset.headerInk;
      delete root.dataset.wallpaperInk;
    }
  }
  window.addEventListener?.("resize", () => {
    if (!wallpaper) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(sampleWallpaper, 160);
  });

  function adaptWallpaper(root, url, mode, overlay, color) {
    const custom = root.dataset.theme === "custom" && /^#[0-9a-f]{6}$/i.test(color) ? rgbOf(color) : null;
    if (!url || mode !== "auto") {
      wallpaper = null;
      delete root.dataset.headerInk;
      if (url && ["light", "dark"].includes(mode)) root.dataset.wallpaperInk = mode;
      else delete root.dataset.wallpaperInk;
      return;
    }
    if (wallpaper?.url === url) {
      wallpaper.custom = custom;
      if (wallpaper.overlay !== overlay) {
        wallpaper.overlay = overlay;
        sampleWallpaper();
      } else updateHeaderInk();
      return;
    }
    delete root.dataset.wallpaperInk;
    delete root.dataset.headerInk;
    const image = new Image();
    wallpaper = { url, overlay, image, custom };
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
    adaptWallpaper(root, enabled ? backgroundUrl : "", settings.wallpaper_text_mode || "auto", overlay, settings.custom_theme_color);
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
