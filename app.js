/* Recipe Box — a static site that keeps its recipes and pictures in its own GitHub repository.
 *
 * Anyone with the link can browse. Whoever has a GitHub key with write access to the repo can sign in
 * (the key is stored only in that browser) and add, edit, delete and favorite recipes.
 * Every change is one commit touching data/recipes.json and, when pictures change, images/.
 * Each picture is saved twice: a large copy for reading (images/) and a small one for lists (images/thumbs/).
 */
(function () {
  'use strict';

  // Preview mode (set by a preview page only): pretends to be signed in and keeps changes in memory.
  const DEMO = !!window.RECIPE_BOX_DEMO;
  const SETTINGS_KEY = 'recipeBox.settings.v1';
  const DATA_PATH = 'data/recipes.json';
  const API = 'https://api.github.com';
  const MAX_INPUT_BYTES = 40 * 1024 * 1024;
  const FULL_EDGE = 2400;     // longest side of the large copy, in pixels
  const THUMB_EDGE = 640;     // longest side of the list copy
  const FULL_QUALITY = 0.88;  // JPEG (only used where the browser can't make WebP, like Safari)
  const THUMB_QUALITY = 0.8;
  const WEBP_FULL_QUALITY = 0.82;
  const WEBP_THUMB_QUALITY = 0.75;
  const CONVERT_BATCH = 20;   // pictures per commit when converting old JPEGs to WebP
  // Chrome, Edge and Firefox can save WebP; Safari (and every iPhone/iPad browser) quietly gives back a PNG.
  const CAN_WEBP = (function () {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      return c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
    } catch (e) { return false; }
  })();

  // Tag groups. `field` is the property on a recipe.
  const GROUPS = {
    category: { field: 'categories', label: 'Category', many: 'Categories', none: 'No category', all: 'All categories' },
    type: { field: 'types', label: 'Type', many: 'Types', none: 'No type', all: 'All types' },
    source: { field: 'sources', label: 'Source', many: 'Sources', none: 'No source listed', all: 'All sources' },
    occasion: { field: 'occasions', label: 'Occasion', many: 'Occasions', none: 'No occasion', all: 'All occasions' }
  };
  const GROUP_VIEWS = [
    { id: 'category', label: 'Category' },
    { id: 'type', label: 'Type' },
    { id: 'source', label: 'Source' },
    { id: 'az', label: 'A–Z' }
  ];
  const GROUP_VIEW_IDS = GROUP_VIEWS.map((g) => g.id);
  // Offered as suggestions until real ones exist, so the first recipes don't start from a blank box.
  const STARTERS = {
    categories: ['Appetizer', 'Breakfast', 'Bread', 'Dessert', 'Dip', 'Drink', 'Main dish', 'Salad', 'Sauce', 'Side dish', 'Snack', 'Soup'],
    types: ['Bars', 'Cake', 'Candy', 'Casserole', 'Cookies', 'Muffins', 'Pie', 'Quick bread', 'Salad', 'Slow cooker', 'Soup'],
    sources: ['Family recipe', 'Church cookbook', 'Friend', 'Magazine', 'Newspaper clipping', 'Recipe card', 'Website'],
    occasions: ['Birthday', 'Christmas', 'Easter', 'Fourth of July', 'Potluck', 'Thanksgiving']
  };

  const app = document.getElementById('app');
  const topbarActions = document.getElementById('topbar-actions');
  const modalRoot = document.getElementById('modal-root');
  const toastEl = document.getElementById('toast');

  const state = {
    data: emptyData(),
    loaded: false,
    loadError: null,
    settings: loadSettings(),
    localImages: {},     // path -> object URL for pictures saved this session (before the site republishes)
    lastHomeHash: '#/',
    busy: false
  };

  /* ------------------------------------------------------------------ utils */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function slugify(s) {
    return String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'recipe';
  }
  function plural(n, word, many) { return n + ' ' + (n === 1 ? word : (many || word + 's')); }
  function randomId(len) {
    const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
    return out;
  }
  function stamp(d) {
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }
  function fmtDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function sameName(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
  function tidy(s) { return String(s || '').trim().replace(/\s+/g, ' '); }
  function byName(a, b) { return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }); }

  const ICON = {
    plus: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    search: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
    right: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    left: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
    close: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    x: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    star: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z"/></svg>',
    starOutline: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z"/></svg>',
    camera: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    print: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg>',
    share: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    zoom: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M11 8v6M8 11h6"/></svg>',
    ext: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>',
    key: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3M16 7l3 3M14 9l2 2"/></svg>',
    gear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>'
  };

  function toast(msg, isError) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('error', !!isError);
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), isError ? 7000 : 3500);
  }

  /* --------------------------------------------------------------- settings */

  function detectRepo() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
    if (!m) return { owner: '', repo: '' };
    const owner = m[1];
    const first = location.pathname.split('/').filter(Boolean)[0];
    const repo = first && !/\.html?$/i.test(first) ? first : owner + '.github.io';
    return { owner: owner, repo: repo };
  }
  function loadSettings() {
    if (DEMO) return { token: 'preview', owner: 'preview', repo: 'recipe-box', branch: 'main' };
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
    const guess = detectRepo();
    return { token: saved.token || '', owner: saved.owner || guess.owner, repo: saved.repo || guess.repo, branch: saved.branch || '' };
  }
  function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ } }
  function clearSettings() { try { localStorage.removeItem(SETTINGS_KEY); } catch (e) { /* ignore */ } }
  function signedIn() { const s = state.settings; return !!(s.token && s.owner && s.repo && s.branch); }

  /* ------------------------------------------------------------- GitHub API */

  function repoBase(s) {
    s = s || state.settings;
    return '/repos/' + encodeURIComponent(s.owner) + '/' + encodeURIComponent(s.repo);
  }
  function branchPath(b) { return b.split('/').map(encodeURIComponent).join('/'); }

  async function gh(path, opts) {
    opts = opts || {};
    const s = opts.settings || state.settings;
    const headers = Object.assign({
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + s.token,
      'X-GitHub-Api-Version': '2022-11-28'
    }, opts.body ? { 'Content-Type': 'application/json' } : {}, opts.headers || {});
    const res = await fetch(API + path, {
      method: opts.method || 'GET', headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined, cache: 'no-store'
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch (e) { /* not json */ }
      const err = new Error(detail || ('GitHub said ' + res.status));
      err.status = res.status;
      throw err;
    }
    if (opts.raw) return res;
    if (res.status === 204) return null;
    return res.json();
  }

  async function ghReadData(ref) {
    const res = await gh(repoBase() + '/contents/' + DATA_PATH + '?ref=' + encodeURIComponent(ref), {
      headers: { 'Accept': 'application/vnd.github.raw+json' }, raw: true
    });
    return normalize(JSON.parse(await res.text()));
  }

  /* One commit. `mutate` gets a fresh copy of recipes.json as it is on the branch right now and returns
   * the new version; if another device saved in between, we re-read and try again. */
  async function commitChange(message, mutate, extra, onProgress) {
    extra = extra || {};
    if (DEMO) {
      if (onProgress) onProgress('Saving…');
      await new Promise((res) => setTimeout(res, 350));
      state.data = normalize(mutate(clone(state.data)));
      return state.data;
    }
    const base = repoBase();
    const branch = branchPath(state.settings.branch);
    const added = [];
    const adds = extra.add || [];
    for (let i = 0; i < adds.length; i++) {
      if (onProgress) onProgress('Uploading ' + (i + 1) + ' of ' + adds.length + '…');
      const blob = await gh(base + '/git/blobs', { method: 'POST', body: { content: adds[i].base64, encoding: 'base64' } });
      added.push({ path: adds[i].path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    if (onProgress) onProgress('Saving…');
    for (let attempt = 0; attempt < 3; attempt++) {
      const ref = await gh(base + '/git/ref/heads/' + branch);
      const headSha = ref.object.sha;
      const head = await gh(base + '/git/commits/' + headSha);
      const current = await ghReadData(headSha);
      const next = normalize(mutate(clone(current)));
      const jsonBlob = await gh(base + '/git/blobs', {
        method: 'POST', body: { content: JSON.stringify(next, null, 2) + '\n', encoding: 'utf-8' }
      });
      // Only remove files that really exist in the tree, or GitHub rejects the commit.
      let removals = [];
      if ((extra.remove || []).length) {
        const tree = await gh(base + '/git/trees/' + head.tree.sha + '?recursive=1');
        const present = new Set(tree.tree.map((t) => t.path));
        removals = extra.remove.filter((p) => p && present.has(p)).map((p) => ({ path: p, mode: '100644', type: 'blob', sha: null }));
      }
      const tree = await gh(base + '/git/trees', {
        method: 'POST',
        body: { base_tree: head.tree.sha, tree: added.concat([{ path: DATA_PATH, mode: '100644', type: 'blob', sha: jsonBlob.sha }], removals) }
      });
      const commit = await gh(base + '/git/commits', { method: 'POST', body: { message: message, tree: tree.sha, parents: [headSha] } });
      try {
        await gh(base + '/git/refs/heads/' + branch, { method: 'PATCH', body: { sha: commit.sha, force: false } });
        state.data = next;
        return next;
      } catch (e) {
        if (e.status === 422 && attempt < 2) continue;
        throw e;
      }
    }
    throw new Error('Could not save after several tries.');
  }

  function explainError(e) {
    if (e.status === 401) return 'GitHub didn’t accept the key. It may have expired — sign in again with a new one.';
    if (e.status === 403) return 'This key can’t write to the repository. Check it has “Contents: Read and write”.';
    if (e.status === 404) return 'GitHub couldn’t find that repository or branch. Check the names in Settings.';
    return e.message || 'Something went wrong.';
  }

  /* ------------------------------------------------------------------- data */

  function emptyData() { return { version: 1, recipes: [], settings: { defaultGroup: 'category', title: 'Recipe Box' } }; }
  function strList(v) {
    const out = [];
    (Array.isArray(v) ? v : []).forEach((x) => { const t = tidy(x); if (t && !out.some((o) => sameName(o, t))) out.push(t); });
    return out;
  }
  function normalize(d) {
    d = d && typeof d === 'object' ? d : {};
    const s = d.settings || {};
    return {
      version: 1,
      recipes: (Array.isArray(d.recipes) ? d.recipes : []).filter((r) => r && r.id).map((r) => ({
        id: String(r.id),
        name: tidy(r.name) || 'Untitled recipe',
        categories: strList(r.categories),
        types: strList(r.types),
        sources: strList(r.sources),
        occasions: strList(r.occasions),
        handedDownBy: tidy(r.handedDownBy),
        text: String(r.text || '').trim(),
        notes: String(r.notes || '').trim(),
        favorite: !!r.favorite,
        images: (Array.isArray(r.images) ? r.images : []).filter((i) => i && i.full).map((i) => ({
          full: String(i.full), thumb: String(i.thumb || i.full), w: +i.w || 0, h: +i.h || 0, originalName: i.originalName || '',
          original: i.original ? String(i.original) : '',
          edits: i.edits && window.RecipeEditor ? RecipeEditor.clean(i.edits) : null
        })).map((i) => {   // drop empty fields so the data file stays tidy
          if (!i.original) delete i.original;
          if (!i.edits || (window.RecipeEditor && RecipeEditor.isEmpty(i.edits))) delete i.edits;
          return i;
        }),
        added: r.added || '',
        updated: r.updated || r.added || ''
      })),
      settings: {
        defaultGroup: GROUP_VIEW_IDS.indexOf(s.defaultGroup) !== -1 ? s.defaultGroup : 'category',
        title: tidy(s.title) || 'Recipe Box'
      }
    };
  }

  async function loadData() {
    let data = null;
    if (signedIn() && !DEMO) {
      try { data = await ghReadData(state.settings.branch); }
      catch (e) { console.warn('Reading from GitHub failed, falling back to the site copy.', e); }
    }
    if (!data) {
      const res = await fetch(DATA_PATH + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('Couldn’t load ' + DATA_PATH + ' (' + res.status + ').');
      data = normalize(await res.json());
    }
    state.data = data;
  }

  function imageFiles(im) { return [im.full, im.thumb, im.original].filter(Boolean); }
  function recipeById(id) { return state.data.recipes.find((r) => r.id === id) || null; }
  function newestFirst(a, b) { return a.added === b.added ? (a.id < b.id ? 1 : -1) : (a.added < b.added ? 1 : -1); }

  // Every value used in one tag group, with how many recipes use it.
  function tagValues(field) {
    const map = new Map();
    state.data.recipes.forEach((r) => r[field].forEach((v) => {
      const k = v.toLowerCase();
      if (!map.has(k)) map.set(k, { name: v, count: 0 });
      map.get(k).count++;
    }));
    return Array.from(map.values()).sort((a, b) => byName(a.name, b.name));
  }
  function suggestionsFor(field) {
    const out = tagValues(field).map((t) => t.name);
    (STARTERS[field] || []).forEach((s) => { if (!out.some((o) => sameName(o, s))) out.push(s); });
    return out;
  }
  // Match what's already in use (or a suggested starter) regardless of capitals, so "dessert" joins "Dessert".
  function canonical(field, raw) {
    const v = tidy(raw);
    const hit = suggestionsFor(field).find((t) => sameName(t, v));
    return hit || v;
  }

  function imageUrl(path) { return state.localImages[path] || path; }
  function imgTag(path, alt, attrs) {
    return '<img src="' + esc(imageUrl(path)) + '" data-file="' + esc(path) + '" alt="' + esc(alt || '') + '"' + (attrs || '') + '>';
  }
  function recipeHash(r) { return '#/r/' + encodeURIComponent(r.id) + '/' + slugify(r.name); }

  // A picture that was just saved may not be on the published site yet (Pages takes a minute to rebuild).
  // If one fails to load, fetch it straight from the repository instead.
  document.addEventListener('error', async function (e) {
    const img = e.target;
    if (DEMO || !(img instanceof HTMLImageElement) || !img.dataset.file || img.dataset.retried) return;
    img.dataset.retried = '1';
    const s = state.settings;
    if (!s.owner || !s.repo) return;
    try {
      if (s.token && s.branch) {
        const res = await gh(repoBase() + '/contents/' + img.dataset.file.split('/').map(encodeURIComponent).join('/') +
          '?ref=' + encodeURIComponent(s.branch), { headers: { 'Accept': 'application/vnd.github.raw+json' }, raw: true });
        img.src = URL.createObjectURL(await res.blob());
      } else {
        img.src = 'https://raw.githubusercontent.com/' + encodeURIComponent(s.owner) + '/' + encodeURIComponent(s.repo) + '/HEAD/' + img.dataset.file;
      }
    } catch (err) { /* leave it */ }
  }, true);

  /* ------------------------------------------------------------- pictures */

  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* try the <img> route */ }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('“' + (file.name || 'That picture') + '” couldn’t be opened. If it’s an iPhone HEIC photo, save it as a JPEG and try again.'));
      };
      img.src = url;
    });
  }
  // Shrink to fit `edge` on its longest side (never enlarge) and save on white, as WebP where the browser
  // can make it and JPEG otherwise. `kind` is 'full' or 'thumb'. Resolves to { blob, w, h, ext }.
  async function renderPicture(src, edge, kind) {
    const thumb = kind === 'thumb';
    if (CAN_WEBP) {
      const out = await renderTo(src, edge, 'image/webp', thumb ? WEBP_THUMB_QUALITY : WEBP_FULL_QUALITY);
      if (out.blob.type === 'image/webp') return Object.assign(out, { ext: '.webp' });
    }
    const jpg = await renderTo(src, edge, 'image/jpeg', thumb ? THUMB_QUALITY : FULL_QUALITY);
    return Object.assign(jpg, { ext: '.jpg' });
  }
  function renderTo(src, edge, type, quality) {
    const w0 = src.width || src.naturalWidth;
    const h0 = src.height || src.naturalHeight;
    const scale = Math.min(1, edge / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    // Halve in steps for big reductions; one big jump looks jagged on text.
    let cur = src, cw = w0, ch = h0;
    while (cw / 2 > w) {
      const c = document.createElement('canvas');
      c.width = Math.round(cw / 2); c.height = Math.round(ch / 2);
      const cx = c.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(cur, 0, 0, c.width, c.height);
      cur = c; cw = c.width; ch = c.height;
    }
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, w, h);
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve({ blob: b, w: w, h: h }) : reject(new Error('Couldn’t prepare a picture.'))), type, quality));
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function fetchImageBlob(path) {
    try {
      const res = await fetch(imageUrl(path), { cache: 'no-store' });
      if (res.ok) return await res.blob();
    } catch (e) { /* try the repository */ }
    if (signedIn() && !DEMO) {
      const res = await gh(repoBase() + '/contents/' + path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(state.settings.branch),
        { headers: { 'Accept': 'application/vnd.github.raw+json' }, raw: true });
      return await res.blob();
    }
    throw new Error('Couldn’t load that picture.');
  }
  function looksLikeImage(file) {
    return /^image\//.test(file.type) || /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i.test(file.name || '');
  }

  /* ----------------------------------------------------------------- routes */

  function parseRoute() {
    const h = location.hash.replace(/^#\/?/, '');
    const qAt = h.indexOf('?');
    const parts = (qAt === -1 ? h : h.slice(0, qAt)).split('/').filter(Boolean);
    const params = new URLSearchParams(qAt === -1 ? '' : h.slice(qAt + 1));
    if (parts[0] === 'r' && parts[1]) return { view: 'recipe', id: decodeURIComponent(parts[1]), params: params };
    if (parts[0] === 'tags') return { view: 'tags', params: params };
    return { view: 'home', params: params };
  }

  function render(opts) {
    opts = opts || {};
    document.getElementById('brand-name').textContent = state.data.settings.title;
    renderTopbar();
    const route = parseRoute();
    renderTabs(route.view);
    if (!state.loaded) {
      app.innerHTML = state.loadError
        ? '<div class="empty"><p><strong>The recipes couldn’t load.</strong></p><p>' + esc(state.loadError) + '</p></div>'
        : '<p class="muted">Loading…</p>';
      return;
    }
    if (route.view === 'recipe') renderRecipe(route.id);
    else if (route.view === 'tags') renderTags();
    else renderHome(route.params);
    if (opts.focus) app.focus({ preventScroll: true });
  }

  window.addEventListener('hashchange', () => {
    closeLightbox();
    render({ focus: true });
    window.scrollTo(0, 0);
  });

  function renderTabs(view) {
    const nav = document.getElementById('tabs');
    nav.innerHTML =
      '<a class="tab" href="' + esc(view === 'home' ? '#/' : state.lastHomeHash) + '"' + (view === 'tags' ? '' : ' aria-current="page"') + '>Recipes</a>' +
      '<a class="tab" href="#/tags"' + (view === 'tags' ? ' aria-current="page"' : '') + '>Tags</a>';
  }

  function renderTopbar() {
    if (signedIn()) {
      topbarActions.innerHTML =
        '<button type="button" class="icon-btn" id="settings-btn" aria-label="Settings">' + ICON.gear + '</button>' +
        '<button type="button" class="btn btn-primary" id="add-btn">' + ICON.plus + 'Add recipe</button>';
      document.getElementById('add-btn').addEventListener('click', () => openRecipeForm({ mode: 'add', preset: presetFromHome() }));
    } else {
      topbarActions.innerHTML = '<button type="button" class="btn btn-quiet" id="settings-btn">' + ICON.key + 'Sign in</button>';
    }
    document.getElementById('settings-btn').addEventListener('click', openSettings);
  }

  /* ------------------------------------------------------------------ home */

  function homeState(params) {
    const group = params.get('group');
    return {
      group: GROUP_VIEW_IDS.indexOf(group) !== -1 ? group : state.data.settings.defaultGroup,
      category: params.get('category') || '',
      type: params.get('type') || '',
      source: params.get('source') || '',
      occasion: params.get('occasion') || '',
      fav: params.get('fav') === '1',
      q: params.get('q') || ''
    };
  }
  function homeHash(hs) {
    const p = new URLSearchParams();
    if (hs.group !== state.data.settings.defaultGroup) p.set('group', hs.group);
    ['category', 'type', 'source', 'occasion', 'q'].forEach((k) => { if (hs[k]) p.set(k, hs[k]); });
    if (hs.fav) p.set('fav', '1');
    const q = p.toString();
    return '#/' + (q ? '?' + q : '');
  }
  // Filters picked on the homepage are filled in when adding a recipe from there.
  function presetFromHome() {
    const route = parseRoute();
    if (route.view !== 'home') return {};
    const hs = homeState(route.params);
    return { categories: hs.category ? [hs.category] : [], types: hs.type ? [hs.type] : [], sources: hs.source ? [hs.source] : [] };
  }

  let homeCtx = null;
  function renderHome(params) {
    const hs = homeState(params);
    homeCtx = hs;
    state.lastHomeHash = homeHash(hs);
    document.title = state.data.settings.title;
    const total = state.data.recipes.length;

    const filterSelect = (key) => {
      const g = GROUPS[key];
      const values = tagValues(g.field);
      if (!values.length && !hs[key]) return '';
      const opts = ['<option value="">' + esc(g.all) + '</option>']
        .concat(values.map((v) => '<option value="' + esc(v.name) + '"' + (sameName(v.name, hs[key]) ? ' selected' : '') + '>' + esc(v.name) + ' (' + v.count + ')</option>'));
      if (hs[key] && !values.some((v) => sameName(v.name, hs[key]))) opts.push('<option selected>' + esc(hs[key]) + '</option>');
      return '<label class="visually-hidden" for="f-' + key + '">' + esc(g.label) + '</label>' +
        '<select class="select' + (hs[key] ? ' is-set' : '') + '" id="f-' + key + '" data-filter="' + key + '">' + opts.join('') + '</select>';
    };
    const anyFilter = hs.category || hs.type || hs.source || hs.occasion || hs.fav || hs.q;

    app.innerHTML =
      '<div class="page-head">' +
        '<div><h1 class="page-title">Recipes</h1><p class="page-sub" id="home-sub"></p></div>' +
        (total ? '<label class="search">' + ICON.search + '<span class="visually-hidden">Search recipes</span>' +
          '<input type="search" id="search" placeholder="Search names, ingredients, notes…" value="' + esc(hs.q) + '"></label>' : '') +
      '</div>' +
      (total
        ? '<div class="toolbar">' +
            '<div class="toolbar-group"><span class="toolbar-label" id="group-label">Group by</span>' +
              '<div class="segmented" role="group" aria-labelledby="group-label">' +
                GROUP_VIEWS.map((g) => '<button type="button" data-group="' + g.id + '" aria-pressed="' + (hs.group === g.id) + '">' + g.label + '</button>').join('') +
              '</div></div>' +
            '<div class="toolbar-group"><span class="toolbar-label">Show</span>' +
              filterSelect('category') + filterSelect('type') + filterSelect('source') + filterSelect('occasion') +
              '<button type="button" class="fav-toggle" id="fav-toggle" aria-pressed="' + hs.fav + '">' + ICON.star + 'Favorites</button>' +
              (anyFilter ? '<button type="button" class="link-btn" id="clear-filters">Clear</button>' : '') +
            '</div>' +
          '</div>'
        : '') +
      '<div id="results"></div>';

    if (total) {
      const update = (patch) => {
        Object.assign(homeCtx, patch);
        history.replaceState(null, '', location.pathname + location.search + homeHash(homeCtx));
        state.lastHomeHash = homeHash(homeCtx);
        renderTabs('home');
      };
      app.querySelectorAll('[data-group]').forEach((b) => b.addEventListener('click', () => {
        update({ group: b.dataset.group });
        app.querySelectorAll('[data-group]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        renderResults();
      }));
      app.querySelectorAll('[data-filter]').forEach((sel) => sel.addEventListener('change', () => {
        update({ [sel.dataset.filter]: sel.value });
        renderHome(new URLSearchParams(homeHash(homeCtx).replace(/^#\/\??/, '')));
        const again = document.getElementById(sel.id);
        if (again) again.focus();
      }));
      document.getElementById('fav-toggle').addEventListener('click', () => {
        update({ fav: !homeCtx.fav });
        renderHome(new URLSearchParams(homeHash(homeCtx).replace(/^#\/\??/, '')));
        document.getElementById('fav-toggle').focus();
      });
      const clear = document.getElementById('clear-filters');
      if (clear) clear.addEventListener('click', () => {
        update({ category: '', type: '', source: '', occasion: '', fav: false, q: '' });
        renderHome(new URLSearchParams(homeHash(homeCtx).replace(/^#\/\??/, '')));
      });
      document.getElementById('search').addEventListener('input', (e) => {
        const had = !!homeCtx.q;
        update({ q: e.target.value });
        renderResults();
        if (had !== !!homeCtx.q) {   // show or hide the Clear button without losing the cursor
          const pos = e.target.selectionStart;
          renderHome(new URLSearchParams(homeHash(homeCtx).replace(/^#\/\??/, '')));
          const s = document.getElementById('search');
          s.focus();
          try { s.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
        }
      });
    }
    renderResults();
  }

  function matchesSearch(r, q) {
    const hay = [r.name, r.text, r.notes, r.handedDownBy].concat(r.categories, r.types, r.sources, r.occasions).join('\n').toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
  }

  function renderResults() {
    const hs = homeCtx;
    const out = document.getElementById('results');
    const sub = document.getElementById('home-sub');
    const all = state.data.recipes;
    if (!all.length) {
      sub.textContent = 'No recipes yet';
      out.innerHTML = '<div class="empty"><p><strong>The recipe box is empty.</strong></p><p>' +
        (signedIn() ? 'Use <strong>Add recipe</strong> at the top to add the first one. You can photograph or scan recipe cards, cookbook pages or clippings.' : 'Recipes will show up here once they’re added.') + '</p></div>';
      return;
    }
    let list = all.filter((r) =>
      (!hs.category || r.categories.some((v) => sameName(v, hs.category))) &&
      (!hs.type || r.types.some((v) => sameName(v, hs.type))) &&
      (!hs.source || r.sources.some((v) => sameName(v, hs.source))) &&
      (!hs.occasion || r.occasions.some((v) => sameName(v, hs.occasion))) &&
      (!hs.fav || r.favorite) &&
      (!hs.q.trim() || matchesSearch(r, hs.q)));
    sub.textContent = list.length === all.length ? plural(all.length, 'recipe') : list.length + ' of ' + plural(all.length, 'recipe');
    if (!list.length) {
      out.innerHTML = '<div class="empty"><p><strong>No recipes match.</strong></p><p>Try a different search, or clear the filters.</p></div>';
      return;
    }
    list = list.slice().sort((a, b) => byName(a.name, b.name));

    if (hs.group === 'az') { out.innerHTML = '<div class="recipes">' + list.map((r) => recipeCard(r, 'az')).join('') + '</div>'; return; }

    const g = GROUPS[hs.group];
    const sections = new Map();
    const none = [];
    const only = hs[hs.group];   // filtering by the same thing we group by: show just that group
    list.forEach((r) => {
      if (!r[g.field].length) { none.push(r); return; }
      r[g.field].forEach((v) => {
        if (only && !sameName(v, only)) return;
        const k = v.toLowerCase();
        if (!sections.has(k)) sections.set(k, { name: v, items: [] });
        sections.get(k).items.push(r);
      });
    });
    const ordered = Array.from(sections.values()).sort((a, b) => byName(a.name, b.name));
    if (none.length) ordered.push({ name: g.none, items: none });
    const secId = (s, i) => 'sec-' + i + '-' + slugify(s.name);

    out.innerHTML =
      (ordered.length > 1
        ? '<nav class="jump" aria-label="Jump to a ' + esc(g.label.toLowerCase()) + '">' +
            ordered.map((s, i) => '<button type="button" data-jump="' + secId(s, i) + '">' + esc(s.name) + '<span class="count">' + s.items.length + '</span></button>').join('') +
          '</nav>'
        : '') +
      ordered.map((s, i) =>
        '<section class="section"><h2 class="section-heading" id="' + secId(s, i) + '" tabindex="-1">' + esc(s.name) +
          '<span class="count">' + plural(s.items.length, 'recipe') + '</span></h2>' +
          '<div class="recipes">' + s.items.map((r) => recipeCard(r, hs.group)).join('') + '</div></section>').join('');
    out.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
      const h = document.getElementById(b.dataset.jump);
      h.scrollIntoView({ behavior: 'smooth', block: 'start' });
      h.focus({ preventScroll: true });
    }));
  }

  function recipeCard(r, group) {
    // Under each name, show what the grouping isn't already telling you.
    const metaParts = group === 'type' ? r.categories.concat(r.sources)
      : group === 'source' ? r.types.concat(r.categories)
      : group === 'az' ? r.categories.concat(r.types)
      : r.types.concat(r.sources);
    const first = r.images[0];
    return '<a class="recipe-card" href="' + recipeHash(r) + '">' +
      '<span class="recipe-thumb' + (first && first.w > first.h ? ' wide' : '') + '">' + (first ? imgTag(first.thumb, '', ' loading="lazy"') : '') +
        (r.images.length > 1 ? '<span class="thumb-badge">' + r.images.length + ' pages</span>' : '') +
        (r.favorite ? '<span class="thumb-star" title="Favorite">' + ICON.star + '<span class="visually-hidden">Favorite</span></span>' : '') +
      '</span>' +
      '<span class="recipe-card-text"><span class="recipe-card-name">' + esc(r.name) + '</span>' +
        (metaParts.length ? '<span class="recipe-card-meta">' + esc(metaParts.slice(0, 3).join(' · ')) + '</span>' : '') +
      '</span></a>';
  }

  /* ----------------------------------------------------------- recipe page */

  function tagLinks(key, values) {
    return '<span class="chips">' + values.map((v) =>
      '<a class="chip-link" href="#/?' + key + '=' + encodeURIComponent(v) + '">' + esc(v) + '</a>').join('') + '</span>';
  }

  function renderRecipe(id) {
    const r = recipeById(id);
    if (!r) {
      document.title = 'Not found · ' + state.data.settings.title;
      app.innerHTML = '<a class="back-link" href="' + esc(state.lastHomeHash) + '">' + ICON.back + 'All recipes</a>' +
        '<div class="empty" style="margin-top:16px"><p><strong>This recipe isn’t here any more.</strong></p></div>';
      return;
    }
    document.title = r.name + ' · ' + state.data.settings.title;
    const editable = signedIn();
    const facts = [];
    if (r.categories.length) facts.push(['Category', tagLinks('category', r.categories)]);
    if (r.types.length) facts.push(['Type', tagLinks('type', r.types)]);
    if (r.sources.length) facts.push(['Source', tagLinks('source', r.sources)]);
    if (r.handedDownBy) facts.push(['Handed down by', esc(r.handedDownBy)]);
    if (r.occasions.length) facts.push(['Occasion', tagLinks('occasion', r.occasions)]);
    facts.push(['Added', esc(fmtDate(r.added))]);

    const first = r.images[0];
    app.innerHTML =
      '<a class="back-link" href="' + esc(state.lastHomeHash) + '">' + ICON.back + 'All recipes</a>' +
      '<div class="recipe-layout">' +
        '<div class="recipe-images">' +
          (first
            ? '<button type="button" class="main-image" data-lightbox="0" aria-label="Open the picture full size">' + imgTag(first.full, r.name + (r.images.length > 1 ? ', page 1' : '')) + '</button>' +
              (r.images.length > 1
                ? '<div class="thumb-strip">' + r.images.map((im, i) =>
                    '<button type="button" data-lightbox="' + i + '" aria-label="Open page ' + (i + 1) + ' full size">' + imgTag(im.thumb, '') + '</button>').join('') + '</div>'
                : '') +
              '<p class="image-hint">Click a picture to see it full size' + (r.images.length > 1 ? ' and flip between pages' : '') + '.</p>'
            : '<div class="empty">No pictures.</div>') +
        '</div>' +
        '<div class="recipe-info">' +
          '<div class="title-row"><h1 class="page-title">' + esc(r.name) + '</h1>' +
            (editable
              ? '<button type="button" class="star-btn" id="fav-btn" aria-pressed="' + r.favorite + '">' + (r.favorite ? ICON.star : ICON.starOutline) + (r.favorite ? 'Favorite' : 'Add to favorites') + '</button>'
              : '') +
          '</div>' +
          (!editable && r.favorite ? '<span class="star-static">' + ICON.star + 'Favorite</span>' : '') +
          '<dl class="facts">' + facts.map((f) => '<dt>' + f[0] + '</dt><dd>' + f[1] + '</dd>').join('') + '</dl>' +
          '<div class="actions">' +
            '<button type="button" class="btn btn-small" id="print-btn">' + ICON.print + 'Print</button>' +
            '<button type="button" class="btn btn-small" id="share-btn">' + ICON.share + 'Share link</button>' +
            (editable
              ? '<button type="button" class="btn btn-small" id="edit-btn">Edit</button>' +
                '<button type="button" class="btn btn-small btn-danger" id="delete-btn">Delete</button>'
              : '') +
          '</div>' +
          (r.text ? '<section class="text-block"><h2>Recipe</h2><div class="body">' + esc(r.text) + '</div></section>' : '') +
          (r.notes ? '<section class="text-block"><h2>Notes &amp; tweaks</h2><div class="body">' + esc(r.notes) + '</div></section>' : '') +
        '</div>' +
      '</div>' +
      '<div class="print-only">' + r.images.map((im, i) =>
        '<div class="print-page">' + imgTag(im.full, r.name + ', page ' + (i + 1)) + '</div>').join('') + '</div>';

    app.querySelectorAll('[data-lightbox]').forEach((b) => b.addEventListener('click', () => openLightbox(r, +b.dataset.lightbox, b)));
    document.getElementById('print-btn').addEventListener('click', () => {
      if (DEMO) { toast('Printing is switched off in this preview. It works on the real site.'); return; }
      window.print();
    });
    document.getElementById('share-btn').addEventListener('click', () => shareRecipe(r));
    if (editable) {
      document.getElementById('fav-btn').addEventListener('click', () => toggleFavorite(r));
      document.getElementById('edit-btn').addEventListener('click', () => openRecipeForm({ mode: 'edit', recipe: r }));
      document.getElementById('delete-btn').addEventListener('click', () => deleteRecipe(r));
    }
  }

  async function shareRecipe(r) {
    const url = location.origin + location.pathname + recipeHash(r);
    if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      try { await navigator.share({ title: r.name, url: url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied. Paste it into a text or email.');
    } catch (e) {
      // Clipboard blocked: show the link so it can be copied by hand.
      const m = openModal(
        '<div class="dialog narrow" role="dialog" aria-modal="true" aria-labelledby="share-title">' +
          '<div class="dialog-head"><h2 id="share-title">Link to this recipe</h2><button type="button" class="icon-btn" aria-label="Close" data-close>' + ICON.close + '</button></div>' +
          '<div class="dialog-body"><label class="visually-hidden" for="share-url">Link</label><input class="input" id="share-url" readonly value="' + esc(url) + '">' +
          '<p class="hint" style="margin:0">Copy this link and paste it into a text or email.</p></div>' +
        '</div>');
      const input = m.dialog.querySelector('#share-url');
      input.focus(); input.select();
    }
  }

  async function toggleFavorite(r) {
    if (state.busy) return;
    const on = !r.favorite;
    state.busy = true;
    const btn = document.getElementById('fav-btn');
    if (btn) btn.disabled = true;
    try {
      await commitChange((on ? 'Favorite ' : 'Unfavorite ') + r.name, (d) => {
        const x = d.recipes.find((y) => y.id === r.id);
        if (x) x.favorite = on;
        return d;
      });
      toast(on ? 'Added to favorites.' : 'Removed from favorites.');
    } catch (e) {
      toast(explainError(e), true);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function deleteRecipe(r) {
    if (state.busy) return;
    if (!(await confirmBox('Delete this recipe?', '“' + r.name + '” and its ' + plural(r.images.length, 'picture') + ' will be removed. This can’t be undone from the site.', 'Delete recipe', true))) return;
    state.busy = true;
    toast('Deleting…');
    try {
      await commitChange('Delete recipe: ' + r.name, (d) => { d.recipes = d.recipes.filter((x) => x.id !== r.id); return d; },
        { remove: r.images.reduce((acc, im) => acc.concat(imageFiles(im)), []) });
      state.busy = false;
      toast('Recipe deleted.');
      location.hash = state.lastHomeHash;
    } catch (e) {
      state.busy = false;
      toast(explainError(e), true);
    }
  }

  /* --------------------------------------------------------------- lightbox */

  let lb = null;
  function openLightbox(r, index, opener) {
    closeLightbox();
    const el = document.createElement('div');
    el.className = 'lightbox';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', r.name + ' pictures');
    el.innerHTML =
      '<div class="lb-top">' +
        '<span class="lb-title">' + esc(r.name) + '</span>' +
        '<span class="lb-count" aria-live="polite"></span>' +
        '<button type="button" class="lb-btn" data-lb="zoom" aria-pressed="false">' + ICON.zoom + '<span class="lb-label">Zoom</span></button>' +
        '<a class="lb-btn" data-lb="open" target="_blank" rel="noopener">' + ICON.ext + '<span class="lb-label">Open original</span></a>' +
        '<button type="button" class="lb-btn" data-lb="close" aria-label="Close">' + ICON.close + '</button>' +
      '</div>' +
      '<div class="lb-stage"><img alt=""></div>' +
      '<button type="button" class="lb-nav prev" data-lb="prev" aria-label="Previous page">' + ICON.left + '</button>' +
      '<button type="button" class="lb-nav next" data-lb="next" aria-label="Next page">' + ICON.right + '</button>';
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';
    const stage = el.querySelector('.lb-stage');
    const img = stage.querySelector('img');
    lb = { el: el, r: r, i: index, opener: opener, zoom: false };

    function show(i) {
      lb.i = (i + r.images.length) % r.images.length;
      const im = r.images[lb.i];
      setZoom(false);
      img.removeAttribute('data-retried');
      img.dataset.file = im.full;
      img.src = imageUrl(im.full);
      img.alt = r.name + (r.images.length > 1 ? ', page ' + (lb.i + 1) : '');
      el.querySelector('.lb-count').textContent = r.images.length > 1 ? 'Page ' + (lb.i + 1) + ' of ' + r.images.length : '';
      el.querySelector('[data-lb="open"]').href = imageUrl(im.full);
      el.querySelector('.prev').hidden = r.images.length < 2;
      el.querySelector('.next').hidden = r.images.length < 2;
      const next = r.images[(lb.i + 1) % r.images.length];   // warm up the next page
      if (next && next !== im) { const pre = new Image(); pre.src = imageUrl(next.full); }
    }
    function setZoom(on) {
      lb.zoom = on;
      stage.classList.toggle('zoomed', on);
      el.querySelector('[data-lb="zoom"]').setAttribute('aria-pressed', String(on));
      if (on) {
        // Show at its real size, or at least twice the screen-fit size, so faded handwriting can be read.
        const fit = Math.min(stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight, 1);
        img.style.width = Math.round(img.naturalWidth * Math.max(1, fit * 2)) + 'px';
      } else {
        img.style.width = '';
      }
    }
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-lb]');
      if (b) {
        const a = b.dataset.lb;
        if (a === 'close') closeLightbox();
        else if (a === 'prev') show(lb.i - 1);
        else if (a === 'next') show(lb.i + 1);
        else if (a === 'zoom') setZoom(!lb.zoom);
        return;
      }
      if (e.target === img) setZoom(!lb.zoom);
      else if (e.target === stage && !lb.zoom) closeLightbox();
    });
    let touchX = null;
    stage.addEventListener('touchstart', (e) => { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    stage.addEventListener('touchend', (e) => {
      if (touchX === null || lb.zoom || r.images.length < 2) return;
      const dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 60) show(lb.i + (dx < 0 ? 1 : -1));
      touchX = null;
    });
    lb.onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'ArrowRight' && r.images.length > 1) show(lb.i + 1);
      else if (e.key === 'ArrowLeft' && r.images.length > 1) show(lb.i - 1);
      else if (e.key === 'Tab') {
        const f = Array.from(el.querySelectorAll('button, [href]')).filter((x) => !x.hidden && x.offsetParent !== null);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', lb.onKey);
    show(index);
    el.querySelector('[data-lb="close"]').focus();
  }
  function closeLightbox() {
    if (!lb) return;
    document.removeEventListener('keydown', lb.onKey);
    lb.el.remove();
    document.body.style.overflow = '';
    const opener = lb.opener;
    lb = null;
    if (opener && document.contains(opener)) opener.focus();
  }

  /* ------------------------------------------------------------------ modals */

  // A small yes/no box drawn by the page (browser pop-ups are blocked in some places).
  function confirmBox(title, message, yesLabel, danger) {
    return new Promise((resolve) => {
      const lastFocus = document.activeElement;
      const wrap = document.createElement('div');
      wrap.className = 'overlay confirm-layer';
      wrap.innerHTML =
        '<div class="dialog narrow" role="alertdialog" aria-modal="true" aria-labelledby="cb-title" aria-describedby="cb-msg">' +
          '<div class="dialog-head"><h2 id="cb-title">' + esc(title) + '</h2></div>' +
          '<div class="dialog-body"><p id="cb-msg" style="margin:0">' + esc(message) + '</p></div>' +
          '<div class="dialog-foot"><button type="button" class="btn" data-no>Cancel</button>' +
            '<button type="button" class="btn ' + (danger ? 'btn-danger-solid' : 'btn-primary') + '" data-yes>' + esc(yesLabel) + '</button></div>' +
        '</div>';
      document.body.appendChild(wrap);
      const yes = wrap.querySelector('[data-yes]');
      const no = wrap.querySelector('[data-no]');
      function done(v) {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
        resolve(v);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); (document.activeElement === yes ? no : yes).focus(); }
      }
      document.addEventListener('keydown', onKey, true);
      yes.addEventListener('click', () => done(true));
      no.addEventListener('click', () => done(false));
      no.focus();
    });
  }

  function openModal(html, onClose) {
    const lastFocus = document.activeElement;
    modalRoot.innerHTML = '<div class="overlay">' + html + '</div>';
    const overlay = modalRoot.firstElementChild;
    const dialog = overlay.querySelector('[role="dialog"]');
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      modalRoot.innerHTML = '';
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
      if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        askClose();
        return;
      }
      if (e.key === 'Tab') {
        const f = Array.from(dialog.querySelectorAll('button, [href], input, textarea, select, summary'))
          .filter((el) => !el.disabled && el.offsetParent !== null && el.type !== 'file');
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    }
    document.addEventListener('keydown', onKey);
    async function askClose() {
      if (dialog.dataset.dirty === '1' &&
        !(await confirmBox('Close without saving?', 'What you’ve entered here will be lost.', 'Close without saving', true))) return;
      close();
    }
    dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', askClose));
    return { dialog: dialog, close: close };
  }

  /* -------------------------------------------------------- picture storage */

  function isJpeg(path) { return /\.jpe?g$/i.test(path); }
  function webpPath(path) { return path.replace(/\.jpe?g$/i, '.webp'); }
  // Every JPEG file the recipes point to (large copies, thumbnails and editor originals), each once.
  function jpegFiles(data) {
    const out = new Set();
    data.recipes.forEach((r) => r.images.forEach((im) => imageFiles(im).forEach((f) => { if (isJpeg(f)) out.add(f); })));
    return Array.from(out);
  }
  function fmtSize(bytes) {
    if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }
  async function headCommit() {
    const base = repoBase();
    const ref = await gh(base + '/git/ref/heads/' + branchPath(state.settings.branch));
    return { sha: ref.object.sha, commit: await gh(base + '/git/commits/' + ref.object.sha) };
  }
  // Size of the pictures as they are now, and of the whole repository with all its old versions.
  async function storageStats() {
    const base = repoBase();
    const info = await gh(base);
    const head = await headCommit();
    const tree = await gh(base + '/git/trees/' + head.commit.tree.sha + '?recursive=1');
    let files = 0, bytes = 0, jpgBytes = 0;
    tree.tree.forEach((t) => {
      if (t.type !== 'blob' || t.path.indexOf('images/') !== 0) return;
      files++;
      bytes += t.size || 0;
      if (isJpeg(t.path)) jpgBytes += t.size || 0;
    });
    return { files: files, bytes: bytes, jpgBytes: jpgBytes, repoBytes: (info.size || 0) * 1024 };
  }

  // Re-save every JPEG the recipes use as WebP, CONVERT_BATCH pictures per commit. Each commit adds the
  // WebP files, points the recipes at them and deletes the JPEGs, so stopping partway loses nothing and
  // running it again carries on with whatever is left.
  async function convertToWebp(onProgress) {
    if (!CAN_WEBP) throw new Error('This browser can’t make WebP pictures. Use Chrome, Edge or Firefox on a computer.');
    let done = 0;
    let total = 0;
    for (;;) {
      const current = await ghReadData(state.settings.branch);
      const left = jpegFiles(current);
      if (!total) total = left.length;
      const batch = left.slice(0, CONVERT_BATCH);
      if (!batch.length) break;
      const adds = [];
      const moved = {};
      for (const path of batch) {
        onProgress('Converting picture ' + Math.min(done + 1, total) + ' of ' + total + '…');
        const src = await decodeImage(await fetchImageBlob(path));
        const w = src.width || src.naturalWidth;
        const h = src.height || src.naturalHeight;
        const out = await renderPicture(src, Math.max(w, h), path.indexOf('images/thumbs/') === 0 ? 'thumb' : 'full');
        if (src.close) src.close();
        if (out.ext !== '.webp') throw new Error('This browser can’t make WebP pictures. Use Chrome, Edge or Firefox on a computer.');
        const to = webpPath(path);
        adds.push({ path: to, base64: await blobToBase64(out.blob) });
        state.localImages[to] = URL.createObjectURL(out.blob);
        moved[path] = to;
        done++;
      }
      await commitChange('Convert ' + plural(batch.length, 'picture') + ' to WebP', (data) => {
        data.recipes.forEach((r) => r.images.forEach((im) => {
          ['full', 'thumb', 'original'].forEach((k) => { if (im[k] && moved[im[k]]) im[k] = moved[im[k]]; });
        }));
        return data;
      }, { add: adds, remove: batch }, () => onProgress('Saving ' + done + ' of ' + total + '…'));
    }
    return done;
  }

  // Replace the branch's history with a single commit holding the files exactly as they are now.
  // The old versions of every picture stop counting toward the repository once GitHub tidies up.
  async function eraseOldVersions() {
    const base = repoBase();
    const branch = branchPath(state.settings.branch);
    const head = await headCommit();
    const commit = await gh(base + '/git/commits', {
      method: 'POST',
      body: { message: 'Recipe Box as of ' + new Date().toISOString().slice(0, 10) + ' (older versions erased to save space)', tree: head.commit.tree.sha, parents: [] }
    });
    // If another device saved a moment ago, stop rather than throw its change away.
    const again = await headCommit();
    if (again.sha !== head.sha) throw new Error('Someone saved a change just now. Try again in a moment.');
    await gh(base + '/git/refs/heads/' + branch, { method: 'PATCH', body: { sha: commit.sha, force: true } });
  }

  // The Picture storage part of Settings: sizes, the WebP converter and the history eraser.
  function setupStorage(d) {
    const box = d.querySelector('#s-storage');
    if (!box) return;
    const stats = box.querySelector('#s-storage-stats');
    const convertWrap = box.querySelector('#s-convert-wrap');
    const erase = box.querySelector('#s-erase');
    const status = box.querySelector('#s-storage-status');
    function say(msg, isError) { status.textContent = msg || ''; status.hidden = !msg; status.classList.toggle('form-error', !!isError); }
    async function load() {
      stats.textContent = 'Checking sizes…';
      try {
        const st = await storageStats();
        stats.textContent = 'Pictures now: ' + plural(st.files, 'file') + ', ' + fmtSize(st.bytes) +
          (st.jpgBytes ? ' (' + fmtSize(st.jpgBytes) + ' of it still JPEG)' : '') +
          '. Whole repository, with every old version: about ' + fmtSize(st.repoBytes) + '. GitHub updates that figure slowly.';
      } catch (e) { stats.textContent = 'Couldn’t check sizes: ' + explainError(e); }
      const left = jpegFiles(state.data).length;
      if (!left) { convertWrap.innerHTML = '<p class="hint" style="margin:0">Every picture is already WebP.</p>'; }
      else if (!CAN_WEBP) {
        convertWrap.innerHTML = '<p class="hint" style="margin:0">' + plural(left, 'picture file') + (left === 1 ? ' is' : ' are') + ' still JPEG. This browser can’t make WebP files, so convert them from Chrome, Edge or Firefox on a computer.</p>';
      } else {
        convertWrap.innerHTML = '<button type="button" class="btn" id="s-convert">Convert ' + plural(left, 'picture file') + ' to WebP</button>';
        convertWrap.querySelector('#s-convert').addEventListener('click', convert);
      }
    }
    function lock(on) {
      state.busy = on;
      box.querySelectorAll('button').forEach((b) => { b.disabled = on; });
    }
    async function convert() {
      if (state.busy) return;
      lock(true);
      say('');
      try {
        const n = await convertToWebp((msg) => { say(msg); });
        say('Converted ' + plural(n, 'picture file') + ' to WebP. Use “Erase old versions” to stop the old JPEGs counting toward the repository.');
        render();
      } catch (e) {
        say(explainError(e) + ' Press the button again to carry on from where it stopped.', true);
      }
      lock(false);
      load();
    }
    erase.addEventListener('click', async () => {
      if (state.busy) return;
      if (!(await confirmBox('Erase old versions?',
        'Every recipe and picture stays exactly as it is now, but all earlier versions are erased from GitHub, including deleted pictures and the JPEGs replaced by WebP. You won’t be able to roll anything back to how it was before today.',
        'Erase old versions', true))) return;
      lock(true);
      say('Erasing old versions…');
      try {
        await eraseOldVersions();
        say('Done. GitHub can take a while, sometimes a few days, to show the smaller size.');
      } catch (e) { say(explainError(e), true); }
      lock(false);
      load();
    });
    load();
  }

  /* --------------------------------------------------------------- settings */

  function openSettings() {
    const s = state.settings;
    const was = signedIn();
    const st = state.data.settings;
    const siteSection = was
      ? '<fieldset class="settings-group divided">' +
          '<legend class="settings-legend">Homepage</legend>' +
          '<div class="field"><label for="s-title">Site name</label><input class="input" id="s-title" autocomplete="off" value="' + esc(st.title) + '"></div>' +
          '<span class="label" style="font-weight:700" id="s-group-label">Group recipes by</span>' +
          '<div role="radiogroup" aria-labelledby="s-group-label">' +
            GROUP_VIEWS.map((g) => '<label class="radio-row"><input type="radio" name="s-group" value="' + g.id + '"' + (st.defaultGroup === g.id ? ' checked' : '') + '>' +
              '<span>' + (g.id === 'az' ? 'No groups — every recipe A to Z' : g.label) + '</span></label>').join('') +
          '</div>' +
          '<p class="hint" style="margin:0">This is how the homepage opens for everyone. The Group by buttons on the homepage still switch it for a visit.</p>' +
          '<p style="margin:0"><a href="#/tags" id="s-tags-link">Rename or merge categories, types and sources →</a></p>' +
        '</fieldset>'
      : '';
    const storageSection = was && !DEMO
      ? '<fieldset class="settings-group divided" id="s-storage">' +
          '<legend class="settings-legend">Picture storage</legend>' +
          '<p class="hint" style="margin:0" id="s-storage-stats"></p>' +
          '<div id="s-convert-wrap"></div>' +
          '<div><button type="button" class="btn btn-danger" id="s-erase">Erase old versions…</button></div>' +
          '<p class="hint" style="margin:0">GitHub keeps every old version of every picture, even after it’s deleted or converted. ' +
            'Erasing them shrinks the repository but keeps everything as it is now.</p>' +
          '<p class="hint" style="margin:0" id="s-storage-status" role="status" hidden></p>' +
        '</fieldset>'
      : '';
    const m = openModal(
      '<div class="dialog narrow" role="dialog" aria-modal="true" aria-labelledby="settings-title">' +
        '<div class="dialog-head"><h2 id="settings-title">' + (was ? 'Settings' : 'Sign in to add recipes') + '</h2>' +
          '<button type="button" class="icon-btn" aria-label="Close" data-close>' + ICON.close + '</button></div>' +
        '<form class="dialog-body" id="settings-form" novalidate>' + siteSection + storageSection +
          '<fieldset class="settings-group">' +
            (was ? '<legend class="settings-legend">GitHub connection</legend>' : '') +
            '<p class="hint" style="margin:0">Paste the GitHub key that can save to this site. It’s kept only in this browser, on this device.</p>' +
            '<div class="field"><label for="s-token">GitHub key</label><input class="input" id="s-token" type="password" autocomplete="off" spellcheck="false" value="' + esc(s.token) + '" placeholder="github_pat_…"></div>' +
            '<div class="field-row">' +
              '<div class="field"><label for="s-owner">GitHub username</label><input class="input" id="s-owner" autocomplete="off" spellcheck="false" autocapitalize="off" value="' + esc(s.owner) + '"></div>' +
              '<div class="field"><label for="s-repo">Repository</label><input class="input" id="s-repo" autocomplete="off" spellcheck="false" autocapitalize="off" value="' + esc(s.repo) + '"></div>' +
            '</div>' +
            '<div class="field"><label for="s-branch">Branch <span class="optional">(leave blank for the default)</span></label><input class="input" id="s-branch" autocomplete="off" spellcheck="false" autocapitalize="off" value="' + esc(s.branch) + '"></div>' +
          '</fieldset>' +
          '<p class="form-error" id="s-error" role="alert" hidden></p>' +
        '</form>' +
        '<div class="dialog-foot">' +
          (was ? '<button type="button" class="btn btn-danger" id="s-signout" style="margin-right:auto">Sign out on this device</button>' : '') +
          '<button type="button" class="btn" data-close>Cancel</button>' +
          '<button type="submit" form="settings-form" class="btn btn-primary" id="s-save">' + (was ? 'Save' : 'Sign in') + '</button>' +
        '</div>' +
      '</div>');
    const d = m.dialog;
    const err = d.querySelector('#s-error');
    (d.querySelector('#s-title') || d.querySelector('#s-token')).focus();
    setupStorage(d);
    const tl = d.querySelector('#s-tags-link');
    if (tl) tl.addEventListener('click', () => m.close());
    const so = d.querySelector('#s-signout');
    if (so) so.addEventListener('click', () => {
      clearSettings();
      state.settings = loadSettings();
      m.close();
      toast('Signed out on this device.');
      render();
    });

    d.querySelector('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.busy) return;
      const next = {
        token: d.querySelector('#s-token').value.trim(),
        owner: d.querySelector('#s-owner').value.trim(),
        repo: d.querySelector('#s-repo').value.trim(),
        branch: d.querySelector('#s-branch').value.trim()
      };
      err.hidden = true;
      if (!next.token || !next.owner || !next.repo) {
        err.textContent = 'Fill in the key, the GitHub username and the repository name.';
        err.hidden = false;
        return;
      }
      const picked = d.querySelector('input[name="s-group"]:checked');
      const newGroup = picked ? picked.value : st.defaultGroup;
      const titleIn = d.querySelector('#s-title');
      const newTitle = titleIn ? (tidy(titleIn.value) || 'Recipe Box') : st.title;
      const connChanged = !was || next.token !== s.token || next.owner !== s.owner || next.repo !== s.repo || next.branch !== s.branch;
      const btn = d.querySelector('#s-save');
      btn.disabled = true;
      state.busy = true;
      try {
        if (connChanged && DEMO) {
          throw new Error('This is a preview, so it can’t connect to GitHub.');
        }
        if (connChanged) {
          btn.textContent = 'Checking…';
          const info = await gh(repoBase(next), { settings: next });
          if (info.permissions && !info.permissions.push) throw Object.assign(new Error(''), { status: 403 });
          if (!next.branch) next.branch = info.default_branch || 'main';
          await gh(repoBase(next) + '/git/ref/heads/' + branchPath(next.branch), { settings: next });
          state.settings = next;
          saveSettings(next);
        }
        if (was && (newGroup !== st.defaultGroup || newTitle !== st.title)) {
          btn.textContent = 'Saving…';
          await commitChange('Site settings', (data) => { data.settings.defaultGroup = newGroup; data.settings.title = newTitle; return data; });
        }
        state.busy = false;
        m.close();
        if (connChanged) { toast(was ? 'Settings saved.' : 'Signed in. You can add recipes now.'); await refresh(); }
        else { toast('Settings saved.'); if (parseRoute().view === 'home') location.hash = '#/'; render(); }
      } catch (ex) {
        state.busy = false;
        err.textContent = explainError(ex);
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = was ? 'Save' : 'Sign in';
      }
    });
  }

  /* ------------------------------------------------------------- tags page */

  function renderTags() {
    document.title = 'Tags · ' + state.data.settings.title;
    const editable = signedIn();
    const keys = ['category', 'type', 'source', 'occasion'];
    app.innerHTML =
      '<div class="page-head"><div><h1 class="page-title">Tags</h1>' +
      '<p class="page-sub">Every category, type, source and occasion in use.' + (editable ? ' Rename one to change it on every recipe, or rename it to match another to merge them.' : '') + '</p></div></div>' +
      '<div class="tag-groups">' + keys.map((k) => {
        const g = GROUPS[k];
        const vals = tagValues(g.field);
        return '<section class="tag-group"><h2>' + g.many + '</h2>' +
          (vals.length
            ? '<ul class="tag-list">' + vals.map((v) =>
                '<li class="tag-row"><a class="tag-name" href="#/?' + k + '=' + encodeURIComponent(v.name) + '">' + esc(v.name) + '</a>' +
                '<span class="count">' + plural(v.count, 'recipe') + '</span>' +
                (editable ? '<button type="button" class="btn btn-small" data-rename="' + k + '" data-value="' + esc(v.name) + '">Rename</button>' : '') +
                '</li>').join('') + '</ul>'
            : '<p class="muted" style="margin:8px 0 0">None yet.</p>') +
        '</section>';
      }).join('') + '</div>';
    app.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', () => openRenameTag(b.dataset.rename, b.dataset.value)));
  }

  function openRenameTag(key, oldName) {
    const g = GROUPS[key];
    const count = state.data.recipes.filter((r) => r[g.field].some((v) => sameName(v, oldName))).length;
    const m = openModal(
      '<div class="dialog narrow" role="dialog" aria-modal="true" aria-labelledby="rn-title">' +
        '<div class="dialog-head"><h2 id="rn-title">Rename ' + esc(g.label.toLowerCase()) + '</h2><button type="button" class="icon-btn" aria-label="Close" data-close>' + ICON.close + '</button></div>' +
        '<form class="dialog-body" id="rn-form" novalidate>' +
          '<div class="field"><label for="rn-name">New name for “' + esc(oldName) + '”</label><input class="input" id="rn-name" autocomplete="off" value="' + esc(oldName) + '"></div>' +
          '<p class="hint" id="rn-note" style="margin:0">Changes it on ' + plural(count, 'recipe') + '.</p>' +
          '<p class="form-error" id="rn-error" role="alert" hidden></p>' +
        '</form>' +
        '<div class="dialog-foot"><button type="button" class="btn" data-close>Cancel</button>' +
          '<button type="submit" form="rn-form" class="btn btn-primary" id="rn-save">Rename</button></div>' +
      '</div>');
    const d = m.dialog;
    const input = d.querySelector('#rn-name');
    const note = d.querySelector('#rn-note');
    input.focus(); input.select();
    input.addEventListener('input', () => {
      const v = tidy(input.value);
      const other = tagValues(g.field).find((t) => sameName(t.name, v) && !sameName(t.name, oldName));
      note.textContent = other
        ? 'That already exists. Saving merges “' + oldName + '” into “' + other.name + '” on ' + plural(count, 'recipe') + '.'
        : 'Changes it on ' + plural(count, 'recipe') + '.';
    });
    d.querySelector('#rn-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = tidy(input.value);
      const err = d.querySelector('#rn-error');
      if (!v) { err.textContent = 'Give it a name.'; err.hidden = false; return; }
      if (v === oldName) { m.close(); return; }
      if (state.busy) return;
      const target = canonical(g.field, v) === oldName ? v : canonical(g.field, v);
      const btn = d.querySelector('#rn-save');
      btn.disabled = true; btn.textContent = 'Saving…';
      state.busy = true;
      try {
        await commitChange('Rename ' + g.label.toLowerCase() + ' “' + oldName + '” to “' + target + '”', (data) => {
          data.recipes.forEach((r) => {
            if (!r[g.field].some((x) => sameName(x, oldName))) return;
            r[g.field] = strList(r[g.field].map((x) => (sameName(x, oldName) ? target : x)));
          });
          return data;
        });
        state.busy = false;
        m.close();
        toast('Renamed on ' + plural(count, 'recipe') + '.');
        render();
      } catch (ex) {
        state.busy = false;
        btn.disabled = false; btn.textContent = 'Rename';
        err.textContent = explainError(ex); err.hidden = false;
      }
    });
  }

  /* ---------------------------------------------------- add / edit form */

  // A tag box with chips, typing, and tap-to-add suggestions.
  function chipField(root, field, initial, opts) {
    const box = root.querySelector('[data-chips="' + field + '"]');
    const input = box.querySelector('input');
    const sugg = root.querySelector('[data-suggest="' + field + '"]');
    const values = initial.slice();
    const known = suggestionsFor(field);
    const existing = tagValues(field).map((t) => t.name);

    function draw() {
      box.querySelectorAll('.chip').forEach((c) => c.remove());
      values.forEach((v) => {
        const isNew = opts.markNew && !existing.some((x) => sameName(x, v));
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.innerHTML = esc(v) + (isNew ? '<span class="new-badge">NEW</span>' : '') +
          '<button type="button" aria-label="Remove ' + esc(v) + '">' + ICON.x + '</button>';
        chip.querySelector('button').addEventListener('click', () => { values.splice(values.indexOf(v), 1); draw(); suggest(); input.focus(); });
        box.insertBefore(chip, input);
      });
      if (values.length) box.classList.remove('invalid');
      root.dataset.dirty = '1';
    }
    function add(raw) {
      const v = canonical(field, raw);
      if (v && !values.some((x) => sameName(x, v))) values.push(v);
      input.value = '';
      draw();
      suggest();
    }
    // Suggestions: matches while typing; otherwise the most-used few, so a tap is enough.
    function suggest() {
      const q = tidy(input.value).toLowerCase();
      let list = known.filter((k) => !values.some((v) => sameName(v, k)));
      if (q) list = list.filter((k) => k.toLowerCase().includes(q));
      list = list.slice(0, q ? 8 : 12);
      let html = list.map((k) => '<button type="button" class="suggestion" data-v="' + esc(k) + '">' + esc(k) + '</button>').join('');
      if (q && !known.some((k) => sameName(k, input.value)) && !values.some((v) => sameName(v, input.value))) {
        html += '<button type="button" class="suggestion new" data-v="' + esc(tidy(input.value)) + '">+ Add “' + esc(tidy(input.value)) + '”</button>';
      }
      sugg.innerHTML = html;
      sugg.hidden = !html;
      sugg.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { add(b.dataset.v); input.focus(); }));
    }
    box.addEventListener('click', (e) => { if (e.target === box) input.focus(); });
    input.addEventListener('input', suggest);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); if (tidy(input.value)) add(input.value); }
      else if (e.key === 'Backspace' && !input.value && values.length) { values.pop(); draw(); suggest(); }
    });
    draw();
    root.dataset.dirty = '';
    suggest();
    return {
      values: () => { if (tidy(input.value)) add(input.value); return values.slice(); },
      box: box
    };
  }

  function chipFieldHtml(field, label, required, hint) {
    return '<div class="field">' +
      '<label for="cf-' + field + '">' + esc(label) + (required ? '<span class="required">required</span>' : ' <span class="optional">(optional)</span>') + '</label>' +
      '<div class="chip-input" data-chips="' + field + '"><input id="cf-' + field + '" type="text" autocomplete="off" enterkeyhint="done" placeholder="Type, or tap a suggestion below"></div>' +
      '<div class="suggestions" data-suggest="' + field + '" aria-label="Suggestions"></div>' +
      (hint ? '<span class="hint">' + hint + '</span>' : '') +
    '</div>';
  }

  function openRecipeForm(opts) {
    const editing = opts.mode === 'edit';
    const r = opts.recipe;
    const preset = opts.preset || {};
    // pages: existing { image } or new { file, preview }
    // A page is a saved picture { image } or a new file { file, preview }. Either may get { edits, base, editPreview, changed }.
    const pages = editing ? r.images.map((im) => ({ image: im, edits: im.edits || null })) : [];
    const hasMore = editing && (r.handedDownBy || r.occasions.length || r.text || r.notes);
    const handedOptions = Array.from(new Set(state.data.recipes.map((x) => x.handedDownBy).filter(Boolean))).sort(byName);

    const m = openModal(
      '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="rf-title">' +
        '<div class="dialog-head"><h2 id="rf-title">' + (editing ? 'Edit recipe' : 'Add a recipe') + '</h2>' +
          '<button type="button" class="icon-btn" aria-label="Close" data-close>' + ICON.close + '</button></div>' +
        '<form class="dialog-body" id="rf" novalidate>' +
          '<div class="field"><span class="label" id="rf-pages-label">Pictures<span class="required">required</span></span>' +
            '<div class="pages" id="rf-pages" role="group" aria-labelledby="rf-pages-label"></div>' +
            '<span class="hint">Photos or scans of the recipe. Add the back of a card or a second page as another picture. Big photos are shrunk automatically.</span></div>' +
          '<div class="field"><label for="rf-name">Recipe name<span class="required">required</span></label>' +
            '<input class="input" id="rf-name" autocomplete="off" value="' + esc(editing ? r.name : '') + '" placeholder="e.g. Grandma’s Apple Pie"></div>' +
          chipFieldHtml('categories', 'Category', true, 'What kind of dish: dessert, dip, breakfast…') +
          chipFieldHtml('types', 'Type', true, 'What it is: pie, cake, muffins…') +
          chipFieldHtml('sources', 'Source', false, 'Where it came from: a cookbook’s name, family recipe, a magazine…') +
          '<details class="more"' + (hasMore ? ' open' : '') + '><summary>' + ICON.right + 'More details<span class="optional">optional</span></summary>' +
            '<div class="more-body">' +
              '<div class="field"><label for="rf-handed">Handed down by</label>' +
                '<input class="input" id="rf-handed" list="rf-handed-list" autocomplete="off" placeholder="e.g. Grandma June" value="' + esc(editing ? r.handedDownBy : '') + '">' +
                '<datalist id="rf-handed-list">' + handedOptions.map((h) => '<option value="' + esc(h) + '">').join('') + '</datalist></div>' +
              chipFieldHtml('occasions', 'Occasion', false, '') +
              '<div class="field"><label for="rf-text">Typed recipe</label>' +
                '<textarea class="input" id="rf-text" rows="8" placeholder="Ingredients and steps, if you want them searchable or easier to read than the picture">' + esc(editing ? r.text : '') + '</textarea></div>' +
              '<div class="field"><label for="rf-notes">Notes &amp; tweaks</label>' +
                '<textarea class="input" id="rf-notes" rows="3" placeholder="e.g. Use half the sugar. Bake 5 minutes less in the new oven.">' + esc(editing ? r.notes : '') + '</textarea></div>' +
            '</div></details>' +
          '<p class="form-error" id="rf-error" role="alert" hidden></p>' +
        '</form>' +
        '<div class="dialog-foot"><span class="foot-status" id="rf-status" aria-live="polite"></span>' +
          '<button type="button" class="btn" data-close>Cancel</button>' +
          '<button type="submit" form="rf" class="btn btn-primary" id="rf-save">' + (editing ? 'Save changes' : 'Add recipe') + '</button></div>' +
      '</div>',
      () => {
        pages.forEach((p) => { if (p.preview) URL.revokeObjectURL(p.preview); if (p.editPreview) URL.revokeObjectURL(p.editPreview); });
        document.removeEventListener('paste', onPaste);
      });
    const d = m.dialog;
    const pagesEl = d.querySelector('#rf-pages');
    const errEl = d.querySelector('#rf-error');
    const status = d.querySelector('#rf-status');
    const nameIn = d.querySelector('#rf-name');

    const cats = chipField(d, 'categories', editing ? r.categories : (preset.categories || []), { markNew: true });
    const types = chipField(d, 'types', editing ? r.types : (preset.types || []), { markNew: true });
    const srcs = chipField(d, 'sources', editing ? r.sources : (preset.sources || []), { markNew: true });
    const occs = chipField(d, 'occasions', editing ? r.occasions : [], { markNew: false });
    d.dataset.dirty = '';
    d.addEventListener('input', () => { d.dataset.dirty = '1'; });

    function drawPages() {
      pagesEl.innerHTML = pages.map((p, i) =>
        '<div class="page-tile"><span class="page-num">' + (i + 1) + '</span>' +
          (p.edits && !RecipeEditor.isEmpty(p.edits) ? '<span class="edited-badge">Edited</span>' : '') +
          (p.editPreview ? '<img src="' + esc(p.editPreview) + '" alt="Page ' + (i + 1) + '">'
            : p.image ? imgTag(p.image.thumb, 'Page ' + (i + 1)) : '<img src="' + esc(p.preview) + '" alt="Page ' + (i + 1) + '">') +
          '<div class="page-tools">' +
            '<button type="button" data-move="' + i + '" data-dir="-1" aria-label="Move page ' + (i + 1) + ' earlier"' + (i === 0 ? ' disabled' : '') + '>' + ICON.left + '</button>' +
            '<button type="button" class="remove" data-remove="' + i + '" aria-label="Remove page ' + (i + 1) + '">' + ICON.x + '</button>' +
            '<button type="button" data-move="' + i + '" data-dir="1" aria-label="Move page ' + (i + 1) + ' later"' + (i === pages.length - 1 ? ' disabled' : '') + '>' + ICON.right + '</button>' +
          '</div>' +
          '<button type="button" class="tile-edit" data-edit-page="' + i + '" aria-label="Blur, crop or rotate page ' + (i + 1) + '">Blur · crop · rotate</button>' +
        '</div>').join('') +
        '<label class="add-tile">' + ICON.camera + (pages.length ? 'Add another page' : 'Add pictures') +
          '<small>Take a photo or choose files. You can also drop or paste them here.</small>' +
          '<input type="file" id="rf-file" accept="image/*" multiple></label>';
      pagesEl.querySelector('#rf-file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
      pagesEl.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => {
        const i = +b.dataset.move, j = i + (+b.dataset.dir);
        const t = pages[i]; pages[i] = pages[j]; pages[j] = t;
        d.dataset.dirty = '1';
        drawPages();
        const again = pagesEl.querySelector('[data-move="' + j + '"][data-dir="' + b.dataset.dir + '"]') || pagesEl.querySelector('[data-remove="' + j + '"]');
        if (again) again.focus();
      }));
      pagesEl.querySelectorAll('[data-edit-page]').forEach((b) => b.addEventListener('click', () => editPage(pages[+b.dataset.editPage], b)));
      pagesEl.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
        const p = pages.splice(+b.dataset.remove, 1)[0];
        if (p.preview) URL.revokeObjectURL(p.preview);
        if (p.editPreview) URL.revokeObjectURL(p.editPreview);
        d.dataset.dirty = '1';
        drawPages();
        pagesEl.querySelector('#rf-file').focus();
      }));
      if (pages.length) pagesEl.classList.remove('invalid');
    }
    // The unedited picture at saving size: from the new file, or the saved original (or the saved
    // picture itself if it has never been edited).
    async function pageBase(p) {
      if (p.base) return p.base;
      const blob = p.file ? p.file : await fetchImageBlob(p.image.original || p.image.full);
      const src = await decodeImage(blob);
      p.base = RecipeEditor.rotated(src, 0, FULL_EDGE);
      if (src.close) src.close();
      return p.base;
    }
    async function editPage(p, btn) {
      if (!p || btn.disabled) return;
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = 'Opening…';
      let base;
      try { base = await pageBase(p); }
      catch (ex) { btn.disabled = false; btn.textContent = label; fail(ex.message || 'Couldn’t open that picture.'); return; }
      btn.disabled = false;
      btn.textContent = label;
      const result = await RecipeEditor.open(base, p.edits);
      if (!result) return;
      if (JSON.stringify(RecipeEditor.clean(p.edits)) === JSON.stringify(result)) return;
      p.edits = result;
      p.changed = true;
      d.dataset.dirty = '1';
      drawPages();   // show the Edited label now; the new preview follows
      const shown = await renderPicture(RecipeEditor.render(base, result), THUMB_EDGE, 'thumb');
      if (p.editPreview) URL.revokeObjectURL(p.editPreview);
      p.editPreview = URL.createObjectURL(shown.blob);
      const i = pages.indexOf(p);
      drawPages();
      const again = pagesEl.querySelector('[data-edit-page="' + i + '"]');
      if (again) again.focus();
    }
    function addFiles(list) {
      const files = Array.from(list || []);
      let skipped = 0;
      files.forEach((f) => {
        if (!looksLikeImage(f) || f.size > MAX_INPUT_BYTES) { skipped++; return; }
        pages.push({ file: f, preview: URL.createObjectURL(f) });
      });
      if (skipped) { errEl.textContent = plural(skipped, 'file') + ' skipped — only pictures under 40 MB can be added.'; errEl.hidden = false; }
      else errEl.hidden = true;
      if (files.length - skipped) d.dataset.dirty = '1';
      drawPages();
    }
    ['dragenter', 'dragover'].forEach((t) => pagesEl.addEventListener(t, (e) => { e.preventDefault(); pagesEl.classList.add('is-over'); }));
    ['dragleave', 'drop'].forEach((t) => pagesEl.addEventListener(t, () => pagesEl.classList.remove('is-over')));
    pagesEl.addEventListener('drop', (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });
    function onPaste(e) {
      const files = Array.from((e.clipboardData && e.clipboardData.items) || [])
        .filter((i) => i.kind === 'file' && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    }
    document.addEventListener('paste', onPaste);
    drawPages();
    if (editing) nameIn.focus(); else pagesEl.querySelector('#rf-file').focus();

    function fail(msg, el) {
      errEl.textContent = msg;
      errEl.hidden = false;
      if (el) { el.classList.add('invalid'); (el.querySelector('input') || el).focus(); }
    }

    d.querySelector('#rf').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.busy) return;
      [nameIn, pagesEl, cats.box, types.box].forEach((el) => el.classList.remove('invalid'));
      const fields = {
        name: tidy(nameIn.value),
        categories: cats.values(),
        types: types.values(),
        sources: srcs.values(),
        occasions: occs.values(),
        handedDownBy: tidy(d.querySelector('#rf-handed').value),
        text: d.querySelector('#rf-text').value.trim(),
        notes: d.querySelector('#rf-notes').value.trim()
      };
      if (!pages.length) return fail('Add at least one picture of the recipe.', pagesEl);
      if (!fields.name) return fail('Give the recipe a name.', nameIn);
      if (!fields.categories.length) return fail('Pick at least one category.', cats.box);
      if (!fields.types.length) return fail('Pick at least one type.', types.box);
      errEl.hidden = true;

      const save = d.querySelector('#rf-save');
      save.disabled = true;
      state.busy = true;
      try {
        // Each picture is saved as a large copy and a small one. An edited picture also keeps its
        // unedited original (images/originals/) and the edits, so they can be changed or undone later.
        const now = new Date();
        const base = slugify(fields.name).slice(0, 40) + '-' + stamp(now);
        const adds = [];
        const images = [];
        const add = async (path, out) => { adds.push({ path: path, base64: await blobToBase64(out.blob), blob: out.blob }); };
        const work = pages.filter((p) => p.file || p.changed).length;
        let n = 0;
        for (const p of pages) {
          if (p.image && !p.changed) { images.push(p.image); continue; }
          n++;
          status.textContent = 'Preparing picture ' + n + ' of ' + work + '…';
          const src = await pageBase(p);
          const edited = p.edits && !RecipeEditor.isEmpty(p.edits);
          const name = base + '-' + randomId(6);   // the extension comes from the format each file is saved in
          const look = edited ? RecipeEditor.render(src, p.edits) : src;
          const thumb = await renderPicture(look, THUMB_EDGE, 'thumb');
          const entry = { originalName: p.file ? (p.file.name || '') : p.image.originalName };
          if (p.file) {
            const plain = await renderPicture(src, FULL_EDGE, 'full');
            if (edited) {
              const full = await renderPicture(look, FULL_EDGE, 'full');
              await add('images/originals/' + name + plain.ext, plain);
              await add('images/' + name + full.ext, full);
              Object.assign(entry, { full: 'images/' + name + full.ext, w: full.w, h: full.h, original: 'images/originals/' + name + plain.ext, edits: p.edits });
            } else {
              await add('images/' + name + plain.ext, plain);
              Object.assign(entry, { full: 'images/' + name + plain.ext, w: plain.w, h: plain.h });
            }
          } else {
            // A saved picture whose edits changed. Its unedited file is the original (or the picture itself
            // if it was never edited), so nothing has to be uploaded twice.
            const unedited = p.image.original || p.image.full;
            if (edited) {
              const full = await renderPicture(look, FULL_EDGE, 'full');
              await add('images/' + name + full.ext, full);
              Object.assign(entry, { full: 'images/' + name + full.ext, w: full.w, h: full.h, original: unedited, edits: p.edits });
            } else {
              Object.assign(entry, { full: unedited, w: src.width, h: src.height });
            }
          }
          await add('images/thumbs/' + name + thumb.ext, thumb);
          entry.thumb = 'images/thumbs/' + name + thumb.ext;
          images.push(entry);
        }
        const keep = new Set(images.reduce((acc, im) => acc.concat(imageFiles(im)), []));
        const removed = editing ? r.images.reduce((acc, im) => acc.concat(imageFiles(im)), []).filter((f) => !keep.has(f)) : [];
        const progress = (msg) => { status.textContent = msg; };
        let savedId;
        if (editing) {
          savedId = r.id;
          await commitChange('Edit recipe: ' + fields.name, (data) => {
            const x = data.recipes.find((y) => y.id === r.id);
            if (!x) throw new Error('This recipe was deleted somewhere else.');
            Object.assign(x, fields, { images: images, updated: now.toISOString() });
            return data;
          }, { add: adds, remove: removed }, progress);
        } else {
          savedId = 'r-' + stamp(now) + '-' + randomId(6);
          const entry = Object.assign({ id: savedId, favorite: false, images: images, added: now.toISOString(), updated: now.toISOString() }, fields);
          await commitChange('Add recipe: ' + fields.name, (data) => { data.recipes.push(entry); return data; }, { add: adds }, progress);
        }
        adds.forEach((a) => { state.localImages[a.path] = URL.createObjectURL(a.blob); });
        state.busy = false;
        d.dataset.dirty = '';
        m.close();
        toast(editing ? 'Recipe saved.' : 'Recipe added. Everyone else will see it in about a minute.');
        const saved = recipeById(savedId);
        const target = saved ? recipeHash(saved) : '#/';
        if (location.hash === target) render(); else location.hash = target;
      } catch (ex) {
        state.busy = false;
        save.disabled = false;
        status.textContent = '';
        fail(explainError(ex));
      }
    });
  }

  /* ------------------------------------------------------------------ start */

  async function refresh() {
    try {
      await loadData();
      state.loaded = true;
      state.loadError = null;
    } catch (e) {
      state.loadError = e.message;
    }
    render();
  }

  render();
  refresh();
})();
