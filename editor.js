/* Recipe Box picture editor.
 *
 * RecipeEditor.open(source, edits) shows a full-screen editor and resolves with the new edits (or null if
 * cancelled). RecipeEditor.render(source, edits) bakes those edits into a canvas.
 *
 * Edits are stored with the picture so they can be changed or undone later:
 *   { rotate: 0|90|180|270,
 *     boxes: [{ type: 'keep'|'hide', x, y, w, h }],   // fractions (0–1) of the rotated picture
 *     crop:  { x, y, w, h } | null }                  // same, applied last
 * With any "keep" boxes, everything outside them is blurred. "Hide" boxes are always blurred.
 */
(function () {
  'use strict';

  const MIN = 0.02;   // smallest box, as a fraction of the picture

  function emptyEdits() { return { rotate: 0, boxes: [], crop: null }; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function cleanRect(r) {
    if (!r) return null;
    const x = clamp(+r.x || 0, 0, 1), y = clamp(+r.y || 0, 0, 1);
    const w = clamp(+r.w || 0, 0, 1 - x), h = clamp(+r.h || 0, 0, 1 - y);
    return w >= 0.005 && h >= 0.005 ? { x: x, y: y, w: w, h: h } : null;
  }
  function clean(e) {
    e = e || {};
    const rot = ((Math.round((+e.rotate || 0) / 90) * 90) % 360 + 360) % 360;
    const boxes = (Array.isArray(e.boxes) ? e.boxes : []).map((b) => {
      const r = cleanRect(b);
      return r ? Object.assign({ type: b.type === 'hide' ? 'hide' : 'keep' }, r) : null;
    }).filter(Boolean);
    const crop = cleanRect(e.crop);
    return { rotate: rot, boxes: boxes, crop: crop && !(crop.w > 0.995 && crop.h > 0.995) ? crop : null };
  }
  function isEmpty(e) { e = clean(e); return !e.rotate && !e.boxes.length && !e.crop; }

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function sizeOf(src) { return { w: src.width || src.naturalWidth, h: src.height || src.naturalHeight }; }

  // The source turned by `deg` and shrunk to fit `maxEdge`.
  function rotated(src, deg, maxEdge) {
    const s = sizeOf(src);
    const scale = Math.min(1, (maxEdge || Infinity) / Math.max(s.w, s.h));
    const w = Math.round(s.w * scale), h = Math.round(s.h * scale);
    const swap = deg === 90 || deg === 270;
    const c = canvas(swap ? h : w, swap ? w : h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(deg * Math.PI / 180);
    ctx.drawImage(src, -w / 2, -h / 2, w, h);
    return c;
  }

  // A heavy, faded blur that works in every browser (shrink hard, then grow back smoothly).
  function blurred(c) {
    const w = c.width, h = c.height;
    const tiny = canvas(w / Math.max(8, Math.max(w, h) / 40), h / Math.max(8, Math.max(w, h) / 40));
    const mid = canvas(tiny.width * 4, tiny.height * 4);
    const out = canvas(w, h);
    [[c, tiny], [tiny, mid], [mid, out]].forEach((p) => {
      const x = p[1].getContext('2d');
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'high';
      x.drawImage(p[0], 0, 0, p[1].width, p[1].height);
    });
    const ctx = out.getContext('2d');
    ctx.fillStyle = 'rgba(247, 242, 233, 0.5)';
    ctx.fillRect(0, 0, w, h);
    return out;
  }

  function px(r, w, h) {
    const x = Math.round(r.x * w), y = Math.round(r.y * h);
    return { x: x, y: y, w: Math.max(1, Math.round((r.x + r.w) * w) - x), h: Math.max(1, Math.round((r.y + r.h) * h) - y) };
  }

  // Bake edits into a canvas. opts.crop === false leaves the crop out (the editor draws it as an overlay).
  function render(src, edits, opts) {
    opts = opts || {};
    edits = clean(edits);
    const base = rotated(src, edits.rotate, opts.maxEdge);
    const W = base.width, H = base.height;
    const keeps = edits.boxes.filter((b) => b.type === 'keep');
    const hides = edits.boxes.filter((b) => b.type === 'hide');
    let out = base;
    if (keeps.length || hides.length) {
      const blur = blurred(base);
      out = canvas(W, H);
      const ctx = out.getContext('2d');
      if (keeps.length) {
        ctx.drawImage(blur, 0, 0);
        keeps.forEach((b) => { const r = px(b, W, H); ctx.drawImage(base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h); });
      } else {
        ctx.drawImage(base, 0, 0);
      }
      hides.forEach((b) => { const r = px(b, W, H); ctx.drawImage(blur, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h); });
    }
    if (edits.crop && opts.crop !== false) {
      const r = px(edits.crop, W, H);
      const c = canvas(r.w, r.h);
      c.getContext('2d').drawImage(out, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      out = c;
    }
    return out;
  }

  // Turn a rectangle along with the picture: clockwise (dir 1) or anticlockwise (dir -1).
  function turnRect(r, dir) {
    if (!r) return r;
    const t = dir > 0 ? { x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w } : { x: r.y, y: 1 - r.x - r.w, w: r.h, h: r.w };
    return Object.assign({}, r, t);
  }

  const ICON = {
    rotl: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4v6h6"/><path d="M3.5 10A9 9 0 1 1 6 17.5"/></svg>',
    rotr: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4v6h-6"/><path d="M20.5 10A9 9 0 1 0 18 17.5"/></svg>',
    undo: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
    trash: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
  };
  const HINTS = {
    keep: 'Draw a box around the recipe. Add more boxes for extra columns or continued text. Everything outside the boxes is blurred. Tap a box to move, resize or delete it.',
    hide: 'Draw boxes over anything to blur, like other recipes on the page. Tap a box to move, resize or delete it.',
    crop: 'Drag a box to trim the picture to. Drag inside it to move it, or its corners to resize.'
  };
  const SHORT_HINTS = {
    keep: 'Draw a box around each part of the recipe. Tap a box to change it.',
    hide: 'Draw boxes over what to blur. Tap a box to change it.',
    crop: 'Drag a box to trim the picture to.'
  };
  const COLORS = { keep: '#2e7d32', hide: '#c62828', crop: '#ffffff' };

  function open(src, initial) {
    return new Promise((resolve) => {
      let edits = clean(initial || emptyEdits());
      const history = [];
      let tool = edits.boxes.length && edits.boxes.every((b) => b.type === 'hide') ? 'hide' : 'keep';
      let selected = -1;          // index into edits.boxes; -2 = the crop
      let drag = null;
      let preview = null, previewKey = '', baseCache = {};

      const lastFocus = document.activeElement;
      const root = document.createElement('div');
      root.className = 'ed';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      root.setAttribute('aria-labelledby', 'ed-title');
      root.innerHTML =
        '<div class="ed-top">' +
          '<h2 class="ed-title" id="ed-title">Edit picture</h2>' +
          '<div class="ed-row">' +
            '<button type="button" class="ed-btn" data-a="undo" aria-label="Undo">' + ICON.undo + '<span class="ed-lbl">Undo</span></button>' +
            '<button type="button" class="ed-btn" data-a="reset">Start over</button>' +
            '<button type="button" class="ed-btn" data-a="cancel">Cancel</button>' +
            '<button type="button" class="ed-btn ed-done" data-a="done">Done</button>' +
          '</div>' +
        '</div>' +
        '<div class="ed-tools">' +
          '<div class="ed-seg" role="group" aria-label="Tool">' +
            '<button type="button" data-tool="keep"><span class="ed-swatch keep"></span>Keep</button>' +
            '<button type="button" data-tool="hide"><span class="ed-swatch hide"></span>Hide</button>' +
            '<button type="button" data-tool="crop"><span class="ed-swatch crop"></span>Crop</button>' +
          '</div>' +
          '<div class="ed-row">' +
            '<button type="button" class="ed-btn" data-a="rotl" aria-label="Rotate left">' + ICON.rotl + '</button>' +
            '<button type="button" class="ed-btn" data-a="rotr" aria-label="Rotate right">' + ICON.rotr + '</button>' +
            '<button type="button" class="ed-btn" data-a="del" disabled>' + ICON.trash + '<span class="ed-lbl">Delete box</span></button>' +
          '</div>' +
          '<p class="ed-hint" aria-live="polite"></p>' +
        '</div>' +
        '<div class="ed-stage"><canvas class="ed-canvas" aria-label="Picture. Drag on it to draw a box."></canvas></div>';
      document.body.appendChild(root);
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      const stage = root.querySelector('.ed-stage');
      const cv = root.querySelector('.ed-canvas');
      const ctx = cv.getContext('2d');
      let view = { w: 1, h: 1, dpr: 1 };

      function rotBase() {
        const k = String(edits.rotate);
        if (!baseCache[k]) baseCache[k] = rotated(src, edits.rotate, 1600);
        return baseCache[k];
      }
      function refreshPreview() {
        const key = JSON.stringify([edits.rotate, edits.boxes]);
        if (key === previewKey && preview) return;
        previewKey = key;
        preview = render(rotBase(), { rotate: 0, boxes: edits.boxes, crop: null });
      }
      function layout() {
        const b = rotBase();
        const sw = stage.clientWidth - 24, sh = stage.clientHeight - 24;
        const s = Math.min(sw / b.width, sh / b.height);
        view = { w: Math.max(1, Math.floor(b.width * s)), h: Math.max(1, Math.floor(b.height * s)), dpr: window.devicePixelRatio || 1 };
        cv.style.width = view.w + 'px';
        cv.style.height = view.h + 'px';
        cv.width = Math.round(view.w * view.dpr);
        cv.height = Math.round(view.h * view.dpr);
        draw();
      }
      function rectPx(r) { return { x: r.x * view.w, y: r.y * view.h, w: r.w * view.w, h: r.h * view.h }; }
      function handles(r) {
        const p = rectPx(r);
        return [[p.x, p.y], [p.x + p.w, p.y], [p.x, p.y + p.h], [p.x + p.w, p.y + p.h]];
      }
      function draw() {
        refreshPreview();
        ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
        ctx.clearRect(0, 0, view.w, view.h);
        ctx.drawImage(preview, 0, 0, view.w, view.h);
        // the box being drawn right now
        const live = drag && drag.mode === 'new' ? drag.rect : null;
        edits.boxes.forEach((b, i) => outline(b, COLORS[b.type], i === selected, b.type === 'keep' ? 'Keep' : 'Hide'));
        if (live && drag.tool !== 'crop') outline(live, COLORS[drag.tool], true, '');
        const crop = live && drag.tool === 'crop' ? live : edits.crop;
        if (crop) {
          const p = rectPx(crop);
          ctx.save();
          ctx.fillStyle = 'rgba(20, 16, 13, 0.6)';
          ctx.beginPath();
          ctx.rect(0, 0, view.w, view.h);
          ctx.rect(p.x, p.y, p.w, p.h);
          ctx.fill('evenodd');
          ctx.restore();
          outline(crop, COLORS.crop, selected === -2 || !!live, 'Crop', true);
        }
      }
      function outline(r, color, isSel, label, dashed) {
        const p = rectPx(r);
        ctx.save();
        ctx.lineWidth = isSel ? 3 : 2;
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.strokeRect(p.x - 1, p.y - 1, p.w + 2, p.h + 2);
        ctx.strokeStyle = color;
        if (dashed) ctx.setLineDash([8, 6]);
        ctx.strokeRect(p.x, p.y, p.w, p.h);
        ctx.setLineDash([]);
        if (label) {
          ctx.font = '600 12px system-ui, sans-serif';
          const tw = ctx.measureText(label).width + 10;
          ctx.fillStyle = color === '#ffffff' ? 'rgba(20,16,13,0.85)' : color;
          ctx.fillRect(p.x, Math.max(0, p.y - 18), tw, 18);
          ctx.fillStyle = '#fff';
          ctx.fillText(label, p.x + 5, Math.max(0, p.y - 18) + 13);
        }
        if (isSel) {
          handles(r).forEach((h) => {
            ctx.fillStyle = '#fff';
            ctx.strokeStyle = color === '#ffffff' ? '#14100d' : color;
            ctx.lineWidth = 2;
            ctx.fillRect(h[0] - 7, h[1] - 7, 14, 14);
            ctx.strokeRect(h[0] - 7, h[1] - 7, 14, 14);
          });
        }
        ctx.restore();
      }
      function syncUi() {
        root.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
        root.querySelector('.ed-hint').textContent = (window.innerWidth < 640 ? SHORT_HINTS : HINTS)[tool];
        const del = root.querySelector('[data-a="del"]');
        del.disabled = selected === -1;
        del.querySelector('.ed-lbl').textContent = selected === -2 ? 'Remove crop' : 'Delete box';
        root.querySelector('[data-a="undo"]').disabled = !history.length;
        root.querySelector('[data-a="reset"]').disabled = !history.length && isEmpty(edits);
      }
      function snapshot() { history.push(clone(edits)); if (history.length > 60) history.shift(); }
      function change(fn) { snapshot(); fn(); syncUi(); draw(); }

      // -------- pointer: draw, move, resize
      function point(e) {
        const b = cv.getBoundingClientRect();
        return { x: clamp((e.clientX - b.left) / b.width, 0, 1), y: clamp((e.clientY - b.top) / b.height, 0, 1),
          px: e.clientX - b.left, py: e.clientY - b.top };
      }
      function hitHandle(r, p) {
        const hs = handles(r);
        const slop = (p.pointerType === 'touch' ? 22 : 12);
        for (let i = 0; i < 4; i++) if (Math.abs(hs[i][0] - p.px) <= slop && Math.abs(hs[i][1] - p.py) <= slop) return i;
        return -1;
      }
      function inside(r, p) { return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; }
      function current(idx) { return idx === -2 ? edits.crop : edits.boxes[idx]; }
      function setCurrent(idx, r) { if (idx === -2) edits.crop = r; else edits.boxes[idx] = Object.assign({}, edits.boxes[idx], r); }

      cv.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        e.preventDefault();
        try { cv.setPointerCapture(e.pointerId); } catch (err) { /* synthetic or already-ended pointer */ }
        const p = point(e);
        p.pointerType = e.pointerType;
        const before = JSON.stringify(edits);
        // 1. a corner of the selected box
        if (selected !== -1 && current(selected)) {
          const h = hitHandle(current(selected), p);
          if (h !== -1) {
            const r = current(selected);
            const ax = h % 2 === 0 ? r.x + r.w : r.x, ay = h < 2 ? r.y + r.h : r.y;
            drag = { mode: 'resize', idx: selected, ax: ax, ay: ay, before: before };
            return;
          }
        }
        // 2. inside a box (or the crop, with the crop tool)
        let hit = -1;
        if (tool === 'crop') { if (edits.crop && inside(edits.crop, p)) hit = -2; }
        // Each tool only picks up its own boxes, so a Hide box can be drawn inside a Keep box.
        else for (let i = edits.boxes.length - 1; i >= 0; i--) if (edits.boxes[i].type === tool && inside(edits.boxes[i], p)) { hit = i; break; }
        if (hit !== -1) {
          selected = hit;
          const r = current(hit);
          drag = { mode: 'move', idx: hit, ox: p.x - r.x, oy: p.y - r.y, before: before };
          syncUi(); draw();
          return;
        }
        // 3. a new box
        selected = -1;
        drag = { mode: 'new', tool: tool, sx: p.x, sy: p.y, rect: { x: p.x, y: p.y, w: 0, h: 0 }, before: before };
        syncUi(); draw();
      });
      cv.addEventListener('pointermove', (e) => {
        if (!drag) {
          // cursor hint
          const p = point(e); p.pointerType = e.pointerType;
          const onHandle = selected !== -1 && current(selected) && hitHandle(current(selected), p) !== -1;
          cv.style.cursor = onHandle ? 'nwse-resize' : 'crosshair';
          return;
        }
        const p = point(e);
        if (drag.mode === 'new') {
          drag.rect = { x: Math.min(drag.sx, p.x), y: Math.min(drag.sy, p.y), w: Math.abs(p.x - drag.sx), h: Math.abs(p.y - drag.sy) };
        } else if (drag.mode === 'move') {
          const r = current(drag.idx);
          setCurrent(drag.idx, { x: clamp(p.x - drag.ox, 0, 1 - r.w), y: clamp(p.y - drag.oy, 0, 1 - r.h), w: r.w, h: r.h });
        } else if (drag.mode === 'resize') {
          const x = Math.min(drag.ax, p.x), y = Math.min(drag.ay, p.y);
          setCurrent(drag.idx, { x: x, y: y, w: Math.max(MIN, Math.abs(p.x - drag.ax)), h: Math.max(MIN, Math.abs(p.y - drag.ay)) });
        }
        if (drag.mode !== 'new') previewKey = '';   // blur follows the box
        draw();
      });
      function endDrag() {
        if (!drag) return;
        const d = drag;
        drag = null;
        if (d.mode === 'new') {
          if (d.rect.w >= MIN && d.rect.h >= MIN) {
            history.push(JSON.parse(d.before));
            if (d.tool === 'crop') { edits.crop = d.rect; selected = -2; }
            else { edits.boxes.push(Object.assign({ type: d.tool }, d.rect)); selected = -1; }
          }
        } else {
          const cur = current(d.idx);
          if (cur) setCurrent(d.idx, cleanRect(cur) || cur);
          if (JSON.stringify(edits) !== d.before) history.push(JSON.parse(d.before));
        }
        previewKey = '';
        syncUi(); draw();
      }
      cv.addEventListener('pointerup', endDrag);
      cv.addEventListener('pointercancel', endDrag);

      // -------- buttons
      root.addEventListener('click', (e) => {
        const t = e.target.closest('[data-tool]');
        if (t) {
          tool = t.dataset.tool;
          if (selected === -2 ? tool !== 'crop' : (selected >= 0 && edits.boxes[selected].type !== tool)) selected = -1;
          if (tool === 'crop' && edits.crop) selected = -2;
          syncUi(); draw();
          return;
        }
        const b = e.target.closest('[data-a]');
        if (!b || b.disabled) return;
        const a = b.dataset.a;
        if (a === 'undo') { if (history.length) { edits = history.pop(); selected = -1; previewKey = ''; syncUi(); layout(); } }
        else if (a === 'reset') change(() => { edits = emptyEdits(); selected = -1; previewKey = ''; });
        else if (a === 'del') change(() => {
          if (selected === -2) edits.crop = null; else edits.boxes.splice(selected, 1);
          selected = -1; previewKey = '';
        });
        else if (a === 'rotl' || a === 'rotr') {
          const dir = a === 'rotr' ? 1 : -1;
          snapshot();
          edits.rotate = ((edits.rotate + 90 * dir) % 360 + 360) % 360;
          edits.boxes = edits.boxes.map((r) => turnRect(r, dir));
          edits.crop = turnRect(edits.crop, dir);
          previewKey = '';
          syncUi(); layout();
        }
        else if (a === 'cancel') finish(null);
        else if (a === 'done') finish(clean(edits));
      });

      // Keys go to the editor only while it's open (the form behind it has its own Escape handling).
      function onKey(e) {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        else if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== -1) { e.preventDefault(); root.querySelector('[data-a="del"]').click(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); root.querySelector('[data-a="undo"]').click(); }
        else if (e.key === 'Tab') {
          const f = Array.from(root.querySelectorAll('button')).filter((x) => !x.disabled && x.offsetParent !== null);
          if (!f.length) return;
          if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
        }
      }
      document.addEventListener('keydown', onKey, true);
      const onResize = () => { syncUi(); layout(); };
      window.addEventListener('resize', onResize);

      function finish(result) {
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', onResize);
        root.remove();
        document.body.style.overflow = prevOverflow;
        if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
        resolve(result);
      }

      syncUi();
      requestAnimationFrame(layout);
      root.querySelector('[data-tool="' + tool + '"]').focus();
    });
  }

  window.RecipeEditor = { open: open, render: render, rotated: rotated, clean: clean, isEmpty: isEmpty, emptyEdits: emptyEdits };
})();
