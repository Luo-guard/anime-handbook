// Rows are freshly rendered. Preview with transforms so cancelling never changes form data.
function bindRowOrder(list, label, commit) {
  if (!list) return;
  const rows = () => Array.from(list.children);
  for (const row of rows()) {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "order-grip";
    handle.title = "按住拖动排序，也可用上下方向键移动";
    handle.setAttribute("aria-label", "调整顺序：" + label(row));
    handle.disabled = list.childElementCount < 2;
    row.append(handle);

    function move(to) {
      const from = rows().indexOf(row);
      if (from < 0 || from === to || !list.children[to]) return;
      const neighbor = list.children[to];
      list.insertBefore(row, to < from ? neighbor : neighbor.nextSibling);
      commit(rows());
      list.children[to]?.querySelector(".order-grip")?.focus({preventScroll: true});
    }
    handle.onkeydown = event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (list.classList.contains("ordering")) return;
      move(rows().indexOf(row) + (event.key === "ArrowUp" ? -1 : 1));
      handle.scrollIntoView({block: "nearest"});
    };
    handle.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || list.classList.contains("ordering")) return;
      const id = event.pointerId;
      handle.setPointerCapture(id);
      const items = rows();
      const from = items.indexOf(row);
      const boxes = items.map(item => item.getBoundingClientRect());
      const gap = boxes[1].top - boxes[0].bottom;
      const step = boxes[from].height + gap;
      let scroller = list;
      while (scroller && (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)
          || scroller.scrollHeight <= scroller.clientHeight)) scroller = scroller.parentElement;
      scroller ||= document.scrollingElement;
      const initialScroll = scroller.scrollTop;
      let y = event.clientY, to = from, frame;
      list.classList.add("ordering");
      row.classList.add("order-moving");
      const controller = new AbortController();
      const options = {capture: true, signal: controller.signal};

      function preview() {
        const dy = y - event.clientY + scroller.scrollTop - initialScroll;
        row.style.translate = "0 " + dy + "px";
        const center = boxes[from].top + boxes[from].height / 2 + dy;
        const next = boxes.filter((box, i) => i !== from && center > box.top + box.height / 2).length;
        if (next === to) return;
        to = next;
        items.forEach((item, i) => {
          if (i === from) return;
          const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
          item.style.translate = "0 " + shift + "px";
        });
      }
      function scroll() {
        if (!row.isConnected || !row.getClientRects().length) return finish(false);
        const bounds = scroller.getBoundingClientRect();
        const top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
        if (y < top + 32 || y > bottom - 32) {
          scroller.scrollTop += y < top + 32 ? -8 : 8;
          preview();
        }
        frame = requestAnimationFrame(scroll);
      }
      function finish(apply) {
        controller.abort();
        cancelAnimationFrame(frame);
        if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
        list.classList.remove("ordering");
        row.classList.remove("order-moving");
        items.forEach(item => item.style.removeProperty("translate"));
        if (apply && row.isConnected) move(to);
      }
      window.addEventListener("pointermove", e => {
        if (e.pointerId !== id) return;
        y = e.clientY;
        preview();
        if (!frame) frame = requestAnimationFrame(scroll);
      }, options);
      window.addEventListener("pointerup", e => {
        if (e.pointerId !== id) return;
        y = e.clientY;
        preview();
        finish(true);
      }, options);
      for (const name of ["pointercancel", "lostpointercapture"]) {
        handle.addEventListener(name, e => { if (e.pointerId === id) finish(false); }, options);
      }
      window.addEventListener("blur", () => finish(false), {signal: controller.signal});
      window.addEventListener("keydown", e => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(false);
      }, options);
    };
  }
}
