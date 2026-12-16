import { renderShareImage, renderWallImage } from './share.js';

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);

/** h('div', { class: 'x', onclick }, child, 'text', ...) — text is always set safely. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2200);
}

const TYPE_LABEL = { movie: '電影', tv: '影集', anime: '動畫' };
const STATUS_LABEL = { want: '想看', watching: '在看', done: '看完', rec: '不能只有我看到', dropped: '棄坑' };
const SOURCE_LABEL = { tmdb: 'TMDB', anilist: 'AniList' };

// ---------- state ----------
const saved = JSON.parse(localStorage.getItem('watchlist:ui') ?? '{}');
const state = {
  items: [],
  type: ['all', 'movie', 'tv', 'anime'].includes(saved.type) ? saved.type : 'all',
  status: ['want', 'watching', 'done', 'rec', 'dropped'].includes(saved.status) ? saved.status : 'want',
  source: saved.source ?? 'tmdb',
  config: { tmdb: false, obsidian: null },
  notes: {}, // itemId → { rating } for items with an Obsidian review note
  openId: null,
  selecting: false, // share mode: tapping a card picks it instead of opening it
  picked: [], // ids in pick order (= order in the image)
};
const MAX_PICK = 9;
const persist = () =>
  localStorage.setItem('watchlist:ui', JSON.stringify({ type: state.type, status: state.status, source: state.source }));

const grid = $('#grid');

// ---------- ambient background ----------
// Two stacked layers crossfade; the new image is preloaded so it never pops in half-loaded.
const ambientLayers = [...document.querySelectorAll('#ambient .layer')];
let ambientUrl = null;
let ambientFront = 0;
// Portrait phone → the poster (vertical art, fills the screen without heavy cropping);
// wide screen → the backdrop. TMDB images are bumped to a resolution that holds up full-screen.
function ambientArt(it) {
  const portrait = innerHeight > innerWidth;
  const art = portrait ? it.poster ?? it.backdrop : it.backdrop ?? it.poster;
  return art?.replace(/image\.tmdb\.org\/t\/p\/w\d+\//, `image.tmdb.org/t/p/${art === it.poster ? 'w780' : 'w1280'}/`) ?? null;
}

function setAmbient(url) {
  if (url === ambientUrl) return;
  ambientUrl = url;
  if (!url) {
    ambientLayers.forEach((l) => l.classList.remove('show'));
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (ambientUrl !== url) return; // user already moved on
    const next = ambientLayers[1 - ambientFront];
    const prev = ambientLayers[ambientFront];
    next.style.backgroundImage = `url("${encodeURI(url)}")`;
    void next.offsetWidth;
    next.classList.add('show');
    prev.classList.remove('show');
    ambientFront = 1 - ambientFront;
  };
  img.src = url;
}
const panel = h('div', { class: 'panel' });
let panelRowEnd = null; // card element the panel currently sits after

// ---------- grid ----------
const isVisible = (it) => (state.type === 'all' || it.mediaType === state.type) && it.status === state.status;

function visibleItems() {
  return state.items.filter(isVisible);
}

function updateCounts() {
  for (const btn of $('#status-filter').children) {
    const n = state.items.filter((it) => (state.type === 'all' || it.mediaType === state.type) && it.status === btn.dataset.status).length;
    btn.querySelector('span').textContent = n || '';
  }
  for (const btn of $('#type-filter').children) btn.classList.toggle('active', btn.dataset.type === state.type);
  for (const btn of $('#status-filter').children) btn.classList.toggle('active', btn.dataset.status === state.status);
}

function card(it) {
  const pick = state.picked.indexOf(it.id) + 1;
  return h('button', {
    class: ['card', state.selecting && 'selectable', pick && 'picked'].filter(Boolean).join(' '),
    'data-id': it.id,
    onclick: () => (state.selecting ? togglePick(it.id) : toggle(it.id)),
  },
    h('div', { class: 'poster' },
      state.selecting && h('span', { class: 'pick-mark' }, pick || ''),
      it.poster ? h('img', { src: it.poster, alt: '', loading: 'lazy' }) : h('div', { class: 'no-poster' }, it.title),
      state.type === 'all' && h('span', { class: `badge ${it.mediaType}` }, TYPE_LABEL[it.mediaType]),
      it.myRating && h('span', { class: 'my-rating' }, '★'.repeat(it.myRating)),
      state.notes[it.id] && h('span', { class: 'note-mark', title: '有心得筆記' },
        state.notes[it.id].rating != null ? `心得 ${state.notes[it.id].rating}` : '心得'),
    ),
    h('div', { class: 'card-title' }, it.title),
    h('div', { class: 'card-meta' }, it.year ?? ''),
  );
}

function render() {
  updateCounts();
  const items = visibleItems();
  if (!items.some((it) => it.id === state.openId)) state.openId = null;
  if (!state.openId) setAmbient(null);
  panel.remove();
  panelRowEnd = null;
  grid.replaceChildren(...items.map(card));

  const empty = $('#empty');
  empty.hidden = items.length > 0;
  if (!items.length) {
    empty.textContent = !state.items.length
      ? '清單是空的，按右上角 ＋ 開始新增'
      : `「${STATUS_LABEL[state.status]}」裡還沒有${state.type === 'all' ? '東西' : TYPE_LABEL[state.type]}`;
  }
  if (state.openId) placePanel(false);
}

// ---------- expanding detail panel ----------
function rowEndFor(cardEl) {
  const cards = [...grid.querySelectorAll('.card')];
  let last = cardEl;
  for (let i = cards.indexOf(cardEl) + 1; i < cards.length && cards[i].offsetTop === cardEl.offsetTop; i++) last = cards[i];
  return last;
}

function placePanel(animate) {
  const cardEl = grid.querySelector(`.card[data-id="${state.openId}"]`);
  if (!cardEl) return;
  const item = state.items.find((it) => it.id === state.openId);
  // Where the tapped card is on screen now; after moving the panel we keep it exactly there.
  const anchorTop = animate ? cardEl.getBoundingClientRect().top : null;
  grid.querySelectorAll('.card.selected').forEach((c) => c.classList.remove('selected'));
  cardEl.classList.add('selected');

  panel.remove(); // measure rows without the panel in the way
  const end = rowEndFor(cardEl);
  const sameRow = end === panelRowEnd;
  panel.replaceChildren(h('div', { class: 'caret' }), h('div', { class: 'panel-inner' }, detail(item)));
  end.after(panel);
  panelRowEnd = end;

  setAmbient(ambientArt(item));

  const caretX = cardEl.offsetLeft + cardEl.offsetWidth / 2 - panel.offsetLeft;
  panel.style.setProperty('--caret-x', `${caretX}px`);

  if (animate && !sameRow) {
    panel.classList.remove('open');
    void panel.offsetHeight; // reflow so the transition runs
  }
  panel.classList.add('open');

  if (anchorTop !== null) {
    // An open panel in an earlier row just collapsed: cancel the jump so the tapped card stays put.
    const shift = cardEl.getBoundingClientRect().top - anchorTop;
    if (Math.abs(shift) > 1) window.scrollBy(0, shift);
    // Only nudge when the panel would be entirely off-screen (tapped a card at the very bottom edge).
    const panelTop = panel.getBoundingClientRect().top;
    if (panelTop > innerHeight - 40) window.scrollBy({ top: panelTop - innerHeight * 0.6, behavior: 'smooth' });
  }
}

function toggle(id) {
  if (state.openId === id) return closePanel();
  const wasOpen = state.openId !== null;
  state.openId = id;
  if (!wasOpen) panelRowEnd = null;
  placePanel(true);
}

function closePanel() {
  state.openId = null;
  grid.querySelectorAll('.card.selected').forEach((c) => c.classList.remove('selected'));
  panel.classList.remove('open');
  setAmbient(null);
  setTimeout(() => { if (state.openId === null) render(); }, 260);
}

let resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.openId) { panelRowEnd = null; placePanel(false); } }, 120);
});

function replaceItem(updated) {
  const i = state.items.findIndex((it) => it.id === updated.id);
  if (i >= 0) state.items[i] = updated;
  // Refresh the card in place; the grid is re-filtered when the panel closes.
  const old = grid.querySelector(`.card[data-id="${updated.id}"]`);
  if (old) {
    const fresh = card(updated);
    fresh.classList.toggle('selected', old.classList.contains('selected'));
    fresh.classList.toggle('moved', !isVisible(updated));
    if (panelRowEnd === old) panelRowEnd = fresh;
    old.replaceWith(fresh);
  }
  updateCounts();
}

// Review note in the Obsidian vault: preview it, or create one from the template.
function obsidianNote(it) {
  const box = h('div', { class: 'obsidian' }, h('div', { class: 'obsidian-head' }, '心得', h('span', { class: 'muted' }, '載入中…')));

  const show = (n) => {
    if (!n) {
      box.replaceChildren(
        h('div', { class: 'obsidian-head' }, '心得'),
        h('button', {
          class: 'obsidian-btn',
          onclick: async (e) => {
            e.target.disabled = true;
            const r = await api('POST', `/api/items/${it.id}/note`).catch((err) => toast(err.message));
            e.target.disabled = false;
            if (!r?.note) return;
            state.notes[it.id] = { rating: r.note.rating };
            replaceItem(state.items.find((x) => x.id === it.id));
            show(r.note);
            location.href = r.note.uri; // jump straight into Obsidian to write
          },
        }, '在 Obsidian 寫心得'),
      );
      return;
    }
    const excerpt = h('p', { class: 'obsidian-excerpt clamp', onclick: () => excerpt.classList.toggle('clamp') }, n.excerpt || '（還沒有內容）');
    box.replaceChildren(
      h('div', { class: 'obsidian-head' },
        '心得',
        n.rating != null && h('span', { class: 'obsidian-rating' }, `${n.rating}/10`),
        h('a', { class: 'obsidian-open', href: n.uri }, '在 Obsidian 打開 ↗'),
      ),
      n.tags.length > 0 && h('div', { class: 'genres' }, n.tags.map((t) => h('span', {}, `#${t}`))),
      excerpt,
    );
  };

  api('GET', `/api/items/${it.id}/note`).then((r) => show(r.note), () => box.remove());
  return box;
}

function detail(it) {
  const statusSeg = h('div', { class: 'seg status-pick' },
    Object.entries(STATUS_LABEL).map(([key, label]) =>
      h('button', {
        class: [it.status === key && 'active', key === 'rec' && 'rec'].filter(Boolean).join(' '),
        onclick: async () => {
          if (it.status === key) return;
          const updated = await api('PATCH', `/api/items/${it.id}`, { status: key }).catch((e) => toast(e.message));
          if (!updated) return;
          replaceItem(updated);
          panel.querySelector('.panel-inner').replaceChildren(detail(updated));
          if (key !== state.status) toast(`已移到「${label}」`);
        },
      }, label)),
  );

  const stars = h('div', { class: 'stars' },
    h('span', { class: 'label' }, '我的評分'),
    [1, 2, 3, 4, 5].map((n) => h('button', {
      class: n <= (it.myRating ?? 0) ? 'on' : '',
      'aria-label': `${n} 星`,
      onclick: async () => {
        const myRating = it.myRating === n ? null : n;
        const updated = await api('PATCH', `/api/items/${it.id}`, { myRating }).catch((e) => toast(e.message));
        if (!updated) return;
        replaceItem(updated);
        panel.querySelector('.panel-inner').replaceChildren(detail(updated));
      },
    }, '★')),
  );

  let noteTimer;
  const noteStatus = h('span', { class: 'note-status' });
  const note = h('textarea', {
    placeholder: '筆記：誰推薦的、在哪個平台看、看到第幾集…',
    rows: 2,
    oninput: () => {
      noteStatus.textContent = '…';
      clearTimeout(noteTimer);
      noteTimer = setTimeout(async () => {
        const updated = await api('PATCH', `/api/items/${it.id}`, { note: note.value }).catch((e) => toast(e.message));
        if (!updated) return;
        const i = state.items.findIndex((x) => x.id === it.id);
        if (i >= 0) state.items[i] = updated;
        noteStatus.textContent = '已儲存';
      }, 600);
    },
  });
  note.value = it.note;

  const overview = h('p', { class: 'overview clamp', onclick: () => overview.classList.toggle('clamp') },
    it.overview || '（沒有簡介）');

  const meta = [it.year, TYPE_LABEL[it.mediaType], it.score != null && `★ ${it.score.toFixed(1)}`].filter(Boolean).join(' · ');

  return h('div', { class: 'detail' },
    it.backdrop && h('div', { class: 'hero', style: { backgroundImage: `url("${encodeURI(it.backdrop)}")` } }),
    h('div', { class: 'detail-head' },
      it.poster && h('img', { class: 'detail-poster', src: it.poster, alt: '' }),
      h('div', { class: 'detail-titles' },
        h('h2', {}, it.title),
        it.subtitle && h('div', { class: 'sub' }, it.subtitle),
        h('div', { class: 'meta' }, meta),
        it.genres.length > 0 && h('div', { class: 'genres' }, it.genres.map((g) => h('span', {}, g))),
      ),
    ),
    statusSeg,
    stars,
    it.facts.length > 0 && h('dl', { class: 'facts' }, it.facts.map((f) => [h('dt', {}, f.label), h('dd', {}, f.value)])),
    overview,
    state.config.obsidian && obsidianNote(it),
    h('div', { class: 'note' }, note, noteStatus),
    h('div', { class: 'actions' },
      it.url && h('a', { href: it.url, target: '_blank', rel: 'noopener' }, `${SOURCE_LABEL[it.source]} ↗`),
      h('button', {
        class: 'text-btn',
        onclick: async (e) => {
          e.target.disabled = true;
          const updated = await api('POST', `/api/items/${it.id}/refresh`).catch((err) => toast(err.message));
          e.target.disabled = false;
          if (!updated) return;
          replaceItem(updated);
          panel.querySelector('.panel-inner').replaceChildren(detail(updated));
          toast('資料已更新');
        },
      }, '更新資料'),
      h('button', {
        class: 'text-btn danger',
        onclick: async () => {
          if (!confirm(`從清單移除「${it.title}」？`)) return;
          await api('DELETE', `/api/items/${it.id}`).catch((e) => toast(e.message));
          state.items = state.items.filter((x) => x.id !== it.id);
          state.openId = null;
          render();
        },
      }, '移除'),
    ),
  );
}

// ---------- share ----------
const selectBar = $('#select-bar');
const shareDialog = $('#share-dialog');
const shareTitle = $('#share-title');
let shareBlob = null;
let shareUrl = null;
let shareStyle = localStorage.getItem('watchlist:shareStyle') === 'wall' ? 'wall' : 'list';

function syncShareStyle() {
  for (const b of $('#share-style').children) b.classList.toggle('active', b.dataset.style === shareStyle);
  shareTitle.hidden = shareStyle === 'wall'; // the wall has no header
}

function updateSelectBar() {
  const n = state.picked.length;
  $('#select-count').textContent = n ? `已選 ${n} / ${MAX_PICK}` : `點選要分享的作品（最多 ${MAX_PICK} 部）`;
  $('#select-go').disabled = n === 0;
}

function enterSelect() {
  state.openId = null;
  state.selecting = true;
  state.picked = [];
  selectBar.hidden = false;
  document.body.classList.add('selecting');
  updateSelectBar();
  render();
}

function exitSelect() {
  state.selecting = false;
  state.picked = [];
  selectBar.hidden = true;
  document.body.classList.remove('selecting');
  render();
}

function togglePick(id) {
  const i = state.picked.indexOf(id);
  if (i >= 0) state.picked.splice(i, 1);
  else if (state.picked.length >= MAX_PICK) return toast(`一張圖最多 ${MAX_PICK} 部`);
  else state.picked.push(id);
  // Renumber in place (no re-render, so the scroll position stays put).
  for (const el of grid.querySelectorAll('.card')) {
    const n = state.picked.indexOf(Number(el.dataset.id)) + 1;
    el.classList.toggle('picked', n > 0);
    el.querySelector('.pick-mark').textContent = n || '';
  }
  updateSelectBar();
}

const SHARE_TITLES = { want: '想看清單', watching: '正在看', done: '看完了', rec: '不能只有我看到', dropped: '棄坑清單' };
function defaultShareTitle(items) {
  const statuses = new Set(items.map((it) => it.status));
  return statuses.size === 1 ? SHARE_TITLES[[...statuses][0]] : '我的待看清單';
}

let renderSeq = 0;
async function buildShareImage() {
  const items = state.picked.map((id) => state.items.find((it) => it.id === id)).filter(Boolean);
  const seq = ++renderSeq;
  const status = $('#share-status');
  const img = $('#share-img');
  status.hidden = false;
  status.textContent = '產生中…';
  $('#do-share').disabled = true;
  try {
    const date = new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' });
    const blob = shareStyle === 'wall'
      ? await renderWallImage(items)
      : await renderShareImage(items, { title: shareTitle.value.trim() || defaultShareTitle(items), subtitle: `${items.length} 部 · ${date}` });
    if (seq !== renderSeq) return;
    if (shareUrl) URL.revokeObjectURL(shareUrl);
    shareBlob = blob;
    shareUrl = URL.createObjectURL(blob);
    img.src = shareUrl;
    img.hidden = false;
    status.hidden = true;
    $('#do-download').href = shareUrl;
    $('#do-share').disabled = false;
  } catch (e) {
    if (seq === renderSeq) status.textContent = `產生失敗：${e.message}`;
  }
}

$('#open-share').addEventListener('click', () => (state.selecting ? exitSelect() : enterSelect()));
$('#select-cancel').addEventListener('click', exitSelect);
$('#select-go').addEventListener('click', () => {
  shareTitle.value = '';
  shareTitle.placeholder = defaultShareTitle(state.picked.map((id) => state.items.find((it) => it.id === id)));
  $('#share-img').hidden = true;
  syncShareStyle();
  shareDialog.showModal();
  buildShareImage();
});
$('#close-share').addEventListener('click', () => shareDialog.close());
$('#share-style').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.style === shareStyle) return;
  shareStyle = b.dataset.style;
  localStorage.setItem('watchlist:shareStyle', shareStyle);
  syncShareStyle();
  buildShareImage();
});

let titleTimer;
shareTitle.addEventListener('input', (e) => {
  if (e.isComposing) return;
  clearTimeout(titleTimer);
  titleTimer = setTimeout(buildShareImage, 500);
});
shareTitle.addEventListener('compositionend', () => { clearTimeout(titleTimer); titleTimer = setTimeout(buildShareImage, 500); });

$('#do-share').addEventListener('click', async () => {
  if (!shareBlob) return;
  const file = new File([shareBlob], '待看清單.jpg', { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (e.name !== 'AbortError') toast(`分享失敗：${e.message}`);
    }
  } else {
    $('#do-download').click(); // desktop browsers without file sharing: just download it
  }
});

// ---------- filters ----------
$('#type-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.type = b.dataset.type;
  state.openId = null;
  persist();
  render();
});
$('#status-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.status = b.dataset.status;
  state.openId = null;
  persist();
  render();
});

// ---------- search ----------
const dialog = $('#search');
const q = $('#q');
const results = $('#results');
const hint = $('#search-hint');
let searchSeq = 0;
let searchTimer;

function syncSourceSwitch() {
  for (const b of $('#source-switch').children) b.classList.toggle('active', b.dataset.source === state.source);
  if (state.source === 'tmdb' && !state.config.tmdb) {
    hint.innerHTML = '';
    hint.append('電影 / 影集需要 TMDB API key。到 themoviedb.org 申請後，寫進 ',
      h('code', {}, '.env'), '：', h('code', {}, 'TMDB_API_KEY=…'), '，再重啟 app。');
  } else {
    hint.textContent = state.source === 'anilist'
      ? '中文搜不到的話，試試日文或英文片名，或用「電影 / 影集」搜（日本動畫會自動歸類到動畫）'
      : '';
  }
}

function resultRow(r) {
  const addBtn = h('button', {
    class: r.itemId ? 'add added' : 'add',
    disabled: Boolean(r.itemId),
    onclick: async () => {
      addBtn.disabled = true;
      addBtn.textContent = '加入中…';
      try {
        const item = await api('POST', '/api/items', { source: r.source, sourceId: r.sourceId });
        if (!state.items.some((x) => x.id === item.id)) state.items.unshift(item);
        addBtn.textContent = '✓ 已加入';
        addBtn.classList.add('added');
        render();
      } catch (e) {
        addBtn.disabled = false;
        addBtn.textContent = '加入';
        toast(e.message);
      }
    },
  }, r.itemId ? '✓ 已加入' : '加入');

  return h('li', { 'data-source-id': r.sourceId },
    r.poster ? h('img', { src: r.poster, alt: '', loading: 'lazy' }) : h('div', { class: 'thumb-empty' }),
    h('div', { class: 'r-text' },
      h('div', { class: r.titlePending ? 'r-title pending' : 'r-title' }, r.title),
      h('div', { class: 'r-sub' }, r.subtitle ?? ''),
      h('div', { class: 'r-meta' }, [r.year, r.format ?? TYPE_LABEL[r.mediaType]].filter(Boolean).join(' · ')),
    ),
    addBtn,
  );
}

async function runSearch() {
  const text = q.value.trim();
  const seq = ++searchSeq;
  if (!text || (state.source === 'tmdb' && !state.config.tmdb)) return results.replaceChildren();
  results.replaceChildren(h('li', { class: 'loading' }, '搜尋中…'));
  try {
    const list = await api('GET', `/api/search?source=${state.source}&q=${encodeURIComponent(text)}`);
    if (seq !== searchSeq) return;
    results.replaceChildren(...(list.length ? list.map(resultRow) : [h('li', { class: 'loading' }, '找不到結果')]));
    fillPendingTitles(list, seq);
  } catch (e) {
    if (seq === searchSeq) results.replaceChildren(h('li', { class: 'loading' }, e.message));
  }
}

// Anime results come back instantly with a fallback title; Taiwan titles (looked up on TMDB,
// then cached on the server) are swapped in as soon as they arrive.
async function fillPendingTitles(list, seq) {
  const ids = list.filter((r) => r.titlePending).map((r) => r.sourceId);
  if (!ids.length) return;
  const titles = await api('GET', `/api/anime-titles?ids=${ids.join(',')}`).catch(() => ({}));
  if (seq !== searchSeq) return;
  for (const id of ids) {
    const row = results.querySelector(`li[data-source-id="${id}"]`);
    if (!row) continue;
    const t = titles[id];
    const titleEl = row.querySelector('.r-title');
    titleEl.classList.remove('pending');
    if (t) {
      titleEl.textContent = t.title;
      row.querySelector('.r-sub').textContent = t.subtitle;
    }
  }
}

// IME (注音/拼音/日文): don't search mid-composition, and never treat the Enter that picks a
// candidate as "submit" — blurring during composition commits the text twice.
const scheduleSearch = () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 350); };
q.addEventListener('input', (e) => { if (!e.isComposing) scheduleSearch(); });
q.addEventListener('compositionend', scheduleSearch);
q.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  clearTimeout(searchTimer);
  runSearch();
  q.blur();
});

$('#source-switch').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.source = b.dataset.source;
  persist();
  syncSourceSwitch();
  runSearch();
});

$('#open-search').addEventListener('click', () => {
  // Open the server's connection to TMDB while the user is still typing.
  if (state.config.tmdb) fetch('/api/warm', { method: 'POST' }).catch(() => {});
  syncSourceSwitch();
  dialog.showModal();
  q.focus();
  if (q.value) runSearch();
});
$('#close-search').addEventListener('click', () => dialog.close());

// ---------- boot ----------
const [config, items] = await Promise.all([api('GET', '/api/config'), api('GET', '/api/items')]);
state.config = config;
state.items = items;
render();
const loadNotes = async () => {
  if (!state.config.obsidian) return;
  state.notes = await api('GET', '/api/notes').catch(() => state.notes);
};
loadNotes().then(() => { if (!state.openId) render(); else updateCounts(); });

// Pick up changes made on another device when coming back to the app.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || state.openId || dialog.open) return;
  state.items = await api('GET', '/api/items').catch(() => state.items);
  await loadNotes();
  render();
});
