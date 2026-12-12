// 磁力/种子下载前的「挑文件」面板。
// 以前点下载 = 整个种子全下（40GB 里可能只要其中 3 集）；
// 现在先让 qB 暂停着加进去，把文件树拿出来让用户勾，再按勾选设优先级。
(function () {
  const VIDEO = /\.(mp4|mkv|avi|ts|m2ts|webm|mov|flv|wmv|rmvb|iso)$/i;
  const NOISE = /(sample|广告|预览|特典|ncop|nced|menu|bonus|credit)/i;

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return "未知大小";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let index = 0;
    let size = value;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
  }

  function defaultSelected(files) {
    const picked = new Set();
    files.forEach((file) => {
      if (VIDEO.test(file.name) && !NOISE.test(file.name)) picked.add(file.index);
    });
    // 全是视频又把广告也选进来了：退一步只保证至少选中体积最大的那个
    if (!picked.size && files.length) {
      const biggest = [...files].sort((left, right) => (right.size || 0) - (left.size || 0))[0];
      if (biggest) picked.add(biggest.index);
    }
    return picked;
  }

  function buildDialog(data) {
    const dialog = document.createElement("dialog");
    dialog.className = "modal torrent-picker";
    dialog.innerHTML = `
      <form method="dialog" class="modal-frame">
        <button type="button" class="modal-close" data-close aria-label="关闭">×</button>
        <p class="eyebrow">TORRENT</p>
        <h2>选要下载的文件</h2>
        <p class="page-subtitle" id="torrentPickerName"></p>
        <div class="torrent-picker-toolbar">
          <button type="button" class="text-button" data-preset="video">只选视频</button>
          <button type="button" class="text-button" data-preset="all">全选</button>
          <button type="button" class="text-button" data-preset="none">全不选</button>
          <span class="torrent-picker-hint" data-hint></span>
        </div>
        <div class="torrent-picker-list" data-list></div>
        <div class="modal-actions">
          <button type="button" class="secondary-button" data-close>取消</button>
          <button type="button" class="primary-button" data-confirm>开始下载</button>
        </div>
      </form>`;
    return dialog;
  }

  function renderList(dialog, files, selected) {
    const list = dialog.querySelector("[data-list]");
    list.innerHTML = files
      .map((file) => `
        <label class="torrent-picker-row">
          <input type="checkbox" value="${file.index}" ${selected.has(file.index) ? "checked" : ""} />
          <span class="torrent-picker-file">
            <b>${escapeHtml(file.name.split("/").pop() || file.name)}</b>
            <small>${escapeHtml(file.name.includes("/") ? file.name.slice(0, file.name.lastIndexOf("/")) : "")}</small>
          </span>
          <span class="torrent-picker-size">${formatSize(file.size)}</span>
        </label>`)
      .join("");
    const update = () => {
      const picked = new Set(
        [...list.querySelectorAll("input:checked")].map((input) => Number(input.value)),
      );
      const bytes = files
        .filter((file) => picked.has(file.index))
        .reduce((sum, file) => sum + (Number(file.size) || 0), 0);
      dialog.querySelector("[data-hint]").textContent =
        picked.size ? `已选 ${picked.size} 个 · 约 ${formatSize(bytes)}` : "至少选一个文件";
      dialog.querySelector("[data-confirm]").disabled = picked.size === 0;
      return picked;
    };
    list.addEventListener("change", () => {
      if (!dialog.__submitting) update();
    });
    dialog.__picked = update;
    update();
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // 返回 Promise<boolean>：true = 已经提交下载；false = 用户取消或出错
  window.pickTorrentFiles = async function pickTorrentFiles(torrentUrl, meta = {}) {
    let data;
    try {
      toast("正在读取种子里的文件…");
      data = await api("/api/offline/torrent/preview", {
        method: "POST",
        timeoutMs: 90000,
        body: JSON.stringify({ torrent_url: torrentUrl }),
      });
    } catch (error) {
      toast(`读不到文件列表：${error.message || error}`, "error");
      return false;
    }
    if (!data || !Array.isArray(data.files) || !data.files.length) {
      toast("这个种子里没有可下载的文件", "error");
      return false;
    }

    const dialog = buildDialog(data);
    dialog.querySelector("#torrentPickerName").textContent =
      `${data.name || meta.title || "种子"} · ${data.files.length} 个文件 · 共 ${formatSize(data.size)}`;
    const selected = defaultSelected(data.files);
    document.body.append(dialog);
    renderList(dialog, data.files, selected);

    dialog.querySelectorAll("[data-preset]").forEach((button) => {
      button.addEventListener("click", () => {
        const preset = button.dataset.preset;
        const boxes = [...dialog.querySelectorAll("[data-list] input")];
        boxes.forEach((input) => {
          const file = data.files.find((item) => item.index === Number(input.value));
          if (preset === "all") input.checked = true;
          else if (preset === "none") input.checked = false;
          else input.checked = Boolean(file && VIDEO.test(file.name));
        });
        dialog.__picked();
      });
    });

    const closed = new Promise((resolve) => {
      dialog.addEventListener("close", async () => {
        // 没点「开始下载」就关掉：把暂停加入的种子删掉，别在 qB 里留孤儿任务。
        if (!dialog.__submitted) {
          try {
            await api("/api/offline/torrent/discard", {
              method: "POST", timeoutMs: 20000,
              body: JSON.stringify({ hash: data.hash, preview_tag: data.preview_tag }),
            });
          } catch { /* 清理失败不影响用户 */ }
        }
        resolve(false);
      }, { once: true });
    });

    dialog.querySelectorAll("[data-close]").forEach((button) => {
      button.addEventListener("click", () => {
        if (!dialog.__submitting) dialog.close();
      });
    });
    dialog.addEventListener("cancel", event => {
      if (dialog.__submitting) event.preventDefault();
    });

    const confirmed = new Promise((resolve) => {
      dialog.querySelector("[data-confirm]").addEventListener("click", async () => {
        if (dialog.__submitting) return;
        const picked = dialog.__picked();
        if (!picked.size) return;
        const confirm = dialog.querySelector("[data-confirm]");
        const controls = dialog.querySelectorAll("button, input");
        dialog.__submitting = true;
        controls.forEach(control => { control.disabled = true; });
        confirm.textContent = "提交中…";
        try {
          await api("/api/offline/torrent/commit", {
            method: "POST",
            timeoutMs: 60000,
            body: JSON.stringify({
              anime_id: meta.animeId || 0,
              hash: data.hash,
              preview_tag: data.preview_tag,
              files: [...picked],
              title: meta.title || "",
              group_name: meta.group || "",
              resolution: meta.resolution || "",
              codec: meta.codec || "",
            }),
          });
          dialog.__submitted = true;
          dialog.close();
          resolve(true);
        } catch (error) {
          dialog.__submitting = false;
          controls.forEach(control => { control.disabled = false; });
          confirm.textContent = "开始下载";
          toast(`提交失败：${error.message || error}`, "error");
        }
      });
    });

    dialog.showModal();
    const result = await Promise.race([confirmed, closed]);
    dialog.remove();
    return result === true;
  };
})();
