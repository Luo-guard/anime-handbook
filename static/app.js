// Keep optional dialogs out of the startup dependency chain. Concurrent
// clicks share a request, and a failed script can be retried without reload.
const loadDialogScript = (() => {
  const pending = new Map();
  return src => {
    if (!pending.has(src)) {
      pending.set(src, new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.onload = resolve;
        script.onerror = () => {
          pending.delete(src);
          script.remove();
          reject(new Error("加载失败，请重试"));
        };
        document.head.append(script);
      }));
    }
    return pending.get(src);
  };
})();

const importButton = document.querySelector("#collectionImportButton");
if (importButton) {
  importButton.onclick = async function loadImport() {
    importButton.disabled = true;
    try {
      await loadDialogScript("/modules/collection-import.js?v=20261118-import-resume");
      if (importButton.onclick === loadImport) throw new Error("批量搜索初始化失败");
      if ($("#collectionSearchModal").open) importButton.onclick();
    } catch (error) { toast(error.message, "error"); }
    finally { importButton.disabled = false; }
  };
}

window.pickTorrentFiles = async function loadPicker(...args) {
  try {
    await loadDialogScript("/modules/torrent-picker.js?v=20261210-torrent-pick");
    if (window.pickTorrentFiles === loadPicker) throw new Error("种子选集初始化失败");
  } catch (error) {
    toast(error.message, "error");
    return false;
  }
  return window.pickTorrentFiles(...args);
};

bootstrap();
