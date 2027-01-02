// Blu-ray PGS/SUP。只索引压缩对象，跳转或换图时才解码当前字幕，不缓存整集位图。
function mountPgs(video, buffer) {
  const data = new DataView(buffer);
  const u16 = i => data.getUint16(i);
  const u8 = i => data.getUint8(i);
  const check = ok => { if (!ok) throw new Error("PGS 字幕数据不完整或过大"); };
  check(buffer.byteLength <= 64 * 1024 * 1024);
  const palettes = new Map(), objects = new Map(), frames = [];
  let frame, segments = 0, images = 0;
  for (let i = 0; i < data.byteLength;) {
    check(++segments <= 200000 && i + 13 <= data.byteLength && u16(i) === 0x5047);
    const time = data.getUint32(i + 2) / 90000;
    const type = u8(i + 10), p = i + 13;
    i = p + u16(p - 2);
    check(i <= data.byteLength);
    if (type === 0x16) { // Composition. Empty display sets clear the previous cue.
      check(p + 11 <= i && u8(p + 10) <= 8);
      if (u8(p + 7) & 128) { objects.clear(); palettes.clear(); }
      frame = {time, w:u16(p), h:u16(p + 2), palette:u8(p + 9), items:[]};
      check(frame.w && frame.h && frame.w * frame.h <= 4096 * 2160);
      let j = p + 11;
      for (let n = 0; n < u8(p + 10); n++) {
        check(j + 8 <= i);
        const item = {id:u16(j), x:u16(j+4), y:u16(j+6)};
        const cropped = u8(j+3) & 128;
        j += 8;
        if (cropped) {
          check(j + 8 <= i);
          item.crop = [u16(j), u16(j+2), u16(j+4), u16(j+6)];
          j += 8;
        }
        frame.items.push(item);
      }
    } else if (type === 0x14) { // Palette: limited-range Y, Cr, Cb, alpha.
      check(i >= p + 2 && (i-p-2) % 5 === 0);
      const palette = (palettes.get(u8(p)) || new Uint8ClampedArray(1024)).slice();
      for (let j = p + 2; j < i; j += 5) {
        const y = 1.164 * (u8(j+1)-16), r = u8(j+2)-128, b = u8(j+3)-128;
        palette.set([y+1.793*r, y-0.533*r-0.213*b, y+2.112*b, u8(j+4)], u8(j)*4);
      }
      palettes.set(u8(p), palette);
    } else if (type === 0x15) { // An object may span several segments.
      check(p + 4 <= i);
      const id = u16(p), first = u8(p+3) & 128;
      if (first) {
        check(p + 11 <= i);
        const w = u16(p+7), h = u16(p+9);
        check(w && h && w*h <= 4096 * 2160);
        objects.set(id, {w,h,chunks:[]});
      }
      const obj = objects.get(id);
      check(obj);
      obj.chunks.push(new Uint8Array(buffer, first ? p+11 : p+4, i-(first ? p+11 : p+4)));
    } else if (type === 0x80 && frame) {
      frame.colors = palettes.get(frame.palette);
      for (const item of frame.items) {
        item.obj = objects.get(item.id);
        check(item.obj && frame.colors);
        images++;
      }
      frames.push(frame);
      frame = null;
    }
  }
  check(images);
  frames.sort((a,b) => a.time-b.time);

  const canvas = document.createElement("canvas");
  canvas.className = "pc-pgs";
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  const scratch = document.createElement("canvas").getContext("2d");
  function draw(item, colors) {
    const {w,h,chunks} = item.obj;
    const pixels = scratch.createImageData(w,h);
    const rgba = new Uint32Array(pixels.data.buffer);
    const palette = new Uint32Array(colors.buffer);
    let part = 0, pos = 0, x = 0, y = 0;
    function read() {
      while (part < chunks.length && pos >= chunks[part].length) { part++; pos=0; }
      check(part < chunks.length);
      return chunks[part][pos++];
    }
    while (y < h) {
      let index = read(), count = 1;
      if (!index) {
        const code = read();
        if (!code) { x=0; y++; continue; }
        count = code & 63;
        if (code & 64) count = count*256 + read();
        if (code & 128) index = read();
      }
      check(count && x+count <= w);
      rgba.fill(palette[index], y*w+x, y*w+x+count);
      x += count;
    }
    scratch.canvas.width=w;
    scratch.canvas.height=h;
    scratch.putImageData(pixels,0,0);
    const crop = item.crop || [0,0,w,h];
    ctx.drawImage(scratch.canvas, ...crop, item.x, item.y, crop[2], crop[3]);
  }

  let current, callback;
  function render(time) {
    let lo = 0, hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid].time <= time) lo = mid+1;
      else hi = mid;
    }
    const next = frames[lo-1];
    if (current === next) return;
    current = next;
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (!next?.items.length) return;
    if (canvas.width !== next.w) canvas.width=next.w;
    if (canvas.height !== next.h) canvas.height=next.h;
    for (const item of next.items) draw(item, next.colors);
  }
  function update(time) {
    try { render(time); }
    catch (error) { console.warn("已跳过损坏的 PGS 字幕",error); }
  }
  const sync = () => update(video.currentTime);
  function tick(_, info) {
    update(info.mediaTime);
    callback = video.requestVideoFrameCallback(tick);
  }
  video.parentElement.append(canvas);
  sync();
  video.addEventListener("seeked",sync);
  if (video.requestVideoFrameCallback) callback = video.requestVideoFrameCallback(tick);
  else video.addEventListener("timeupdate",sync);
  return {canvas, enabled:true, dispose() {
    if (callback != null) video.cancelVideoFrameCallback(callback);
    video.removeEventListener("seeked",sync);
    video.removeEventListener("timeupdate",sync);
    canvas.remove();
  }};
}
