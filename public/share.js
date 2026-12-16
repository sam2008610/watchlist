// Renders a shareable JPG of up to 9 titles: header, poster grid, blurred-poster background.
const TYPE_LABEL = { movie: '電影', tv: '影集', anime: '動畫' };
const TYPE_COLOR = { movie: '#b8692a', tv: '#2a837d', anime: '#8b4fb3' };
const FONT = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", sans-serif';
const W = 1080;

// Grid posters are small; ask the CDN for something that holds up at ~300–560 px wide.
const hiRes = (url) => url?.replace(/image\.tmdb\.org\/t\/p\/w\d+\//, 'image.tmdb.org/t/p/w500/');

// Both CDNs send CORS headers, so the canvas stays exportable. The extra query param makes the
// browser fetch a CORS copy instead of reusing the non-CORS one cached by the grid's <img> tags
// (Safari otherwise taints the canvas).
function loadImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    const u = new URL(url);
    u.searchParams.set('share', '1');
    img.src = u.href;
  });
}

function drawCover(ctx, img, x, y, w, h) {
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Wrap CJK per character but keep Latin words whole; capped at maxLines with an ellipsis.
function wrap(ctx, text, maxW, maxLines) {
  const tokens = text.match(/[A-Za-z0-9'’&.:!?-]+\s*|\s+|./gu) ?? [];
  const lines = [];
  let line = '';
  const push = (piece) => {
    if (!line || ctx.measureText(line + piece).width <= maxW) {
      line += piece;
      return true;
    }
    lines.push(line.trimEnd());
    line = piece.trimStart();
    return lines.length < maxLines;
  };
  for (const tok of tokens) {
    // A single word wider than the line: fall back to breaking it per character.
    const pieces = ctx.measureText(tok).width > maxW ? [...tok] : [tok];
    for (const p of pieces) {
      if (!push(p)) {
        let last = lines[maxLines - 1];
        while (last && ctx.measureText(last + '…').width > maxW) last = [...last].slice(0, -1).join('');
        lines[maxLines - 1] = last.trimEnd() + '…';
        return lines;
      }
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

const columnsFor = (n) => (n === 1 ? 1 : n === 2 || n === 4 ? 2 : 3);

export async function renderShareImage(items, { title, subtitle }) {
  const n = items.length;
  const cols = columnsFor(n);
  const rows = Math.ceil(n / cols);
  const pad = 72;
  const gap = 36;
  const gridW = cols === 1 ? 560 : W - pad * 2;
  const cellW = (gridW - gap * (cols - 1)) / cols;
  const posterH = Math.round(cellW * 1.5);
  const titleSize = Math.round(Math.min(44, Math.max(30, cellW * 0.1)));
  const metaSize = Math.round(titleSize * 0.72);
  const textH = 20 + titleSize * 1.32 * 2 + metaSize * 1.4;
  const headerH = 260;
  const footerH = 100;
  const H = Math.round(headerH + rows * (posterH + textH) + (rows - 1) * gap + footerH);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const images = await Promise.all(items.map((it) => loadImage(hiRes(it.poster))));

  // Background: the first poster, heavily blurred, under a dark wash.
  ctx.fillStyle = '#0e0f13';
  ctx.fillRect(0, 0, W, H);
  const bg = images.find(Boolean);
  if (bg && 'filter' in ctx) {
    ctx.save();
    ctx.filter = 'blur(70px) saturate(1.3)';
    drawCover(ctx, bg, -150, -150, W + 300, H + 300);
    ctx.restore();
  }
  const wash = ctx.createLinearGradient(0, 0, 0, H);
  wash.addColorStop(0, 'rgba(14,15,19,0.55)');
  wash.addColorStop(0.4, 'rgba(14,15,19,0.72)');
  wash.addColorStop(1, 'rgba(14,15,19,0.9)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  // Header
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 76px ${FONT}`;
  ctx.fillText(wrap(ctx, title, W - pad * 2, 1)[0] ?? '', pad, 150);
  ctx.fillStyle = 'rgba(236,238,242,0.65)';
  ctx.font = `500 34px ${FONT}`;
  ctx.fillText(subtitle, pad, 206);

  // Grid
  const x0 = (W - gridW) / 2;
  items.forEach((it, i) => {
    const x = x0 + (i % cols) * (cellW + gap);
    const y = headerH + Math.floor(i / cols) * (posterH + textH + gap);
    const radius = Math.round(cellW * 0.06);

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, x, y, cellW, posterH, radius);
    ctx.fillStyle = '#20232b';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(ctx, x, y, cellW, posterH, radius);
    ctx.clip();
    if (images[i]) {
      drawCover(ctx, images[i], x, y, cellW, posterH);
    } else {
      ctx.fillStyle = 'rgba(236,238,242,0.5)';
      ctx.font = `600 ${titleSize}px ${FONT}`;
      ctx.textAlign = 'center';
      wrap(ctx, it.title, cellW - 40, 3).forEach((l, k) => ctx.fillText(l, x + cellW / 2, y + posterH / 2 + k * titleSize * 1.3));
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // Type pill
    const pillFont = Math.round(metaSize * 0.85);
    ctx.font = `700 ${pillFont}px ${FONT}`;
    const label = TYPE_LABEL[it.mediaType] ?? '';
    const pw = ctx.measureText(label).width + pillFont * 0.9;
    const ph = pillFont * 1.6;
    roundRect(ctx, x + 14, y + 14, pw, ph, ph * 0.3);
    ctx.fillStyle = TYPE_COLOR[it.mediaType] ?? 'rgba(0,0,0,0.6)';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + 14 + pillFont * 0.45, y + 14 + ph * 0.72);

    // Title + year
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${titleSize}px ${FONT}`;
    const lines = wrap(ctx, it.title, cellW, 2);
    const ty = y + posterH + 20 + titleSize;
    lines.forEach((l, k) => ctx.fillText(l, x, ty + k * titleSize * 1.32));
    if (it.year) {
      ctx.fillStyle = 'rgba(236,238,242,0.6)';
      ctx.font = `500 ${metaSize}px ${FONT}`;
      ctx.fillText(String(it.year), x, ty + (lines.length - 1) * titleSize * 1.32 + metaSize * 1.45);
    }
  });

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('圖片產生失敗'))), 'image/jpeg', 0.9));
}

// ---------- poster wall ----------
// Edge-to-edge tiles, each in a colour picked from its poster: credit line, big title, pills,
// then the backdrop fading up out of the tile colour.

const wideRes = (url, w) => url?.replace(/image\.tmdb\.org\/t\/p\/w\d+\//, `image.tmdb.org/t/p/${w}/`);

// Most common saturated hue of the poster, darkened so white text sits on it. Near-greyscale
// posters get a neutral dark tile instead of a muddy colour.
function tileColor(img) {
  if (!img) return [230, 14, 16];
  const c = document.createElement('canvas');
  c.width = 24;
  c.height = 36;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, 24, 36);
  const px = g.getImageData(0, 0, 24, 36).data;
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let total = 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, gg = px[i + 1] / 255, b = px[i + 2] / 255;
    const max = Math.max(r, gg, b), min = Math.min(r, gg, b);
    const d = max - min;
    if (d < 0.08 || max < 0.15) continue;
    const h = max === r ? ((gg - b) / d + 6) % 6 : max === gg ? (b - r) / d + 2 : (r - gg) / d + 4;
    const w = d * max;
    const bin = bins[Math.floor(h * 2) % 12];
    bin.w += w; bin.r += r * w; bin.g += gg * w; bin.b += b * w;
    total += w;
  }
  const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
  if (total < 36 || !best.w) return [230, 10, 15];
  const [r, gg, b] = [best.r / best.w, best.g / best.w, best.b / best.w];
  const max = Math.max(r, gg, b), min = Math.min(r, gg, b);
  const d = max - min;
  const h = (max === r ? ((gg - b) / d + 6) % 6 : max === gg ? (b - r) / d + 2 : (r - gg) / d + 4) * 60;
  const s = Math.min(70, Math.max(35, (d / (1 - Math.abs(max + min - 1))) * 100));
  // Yellows and greens read as dark only at lower lightness than blues and reds.
  const l = h > 40 && h < 170 ? 24 : 30;
  return [Math.round(h), Math.round(s), l];
}

const hsla = ([h, s, l], a = 1) => `hsla(${h}, ${s}%, ${l}%, ${a})`;

const fact = (it, label) => it.facts?.find((f) => f.label === label)?.value ?? '';

// Studio for anime, network for TV, director for films; at most two names, like a poster credit.
function creditLine(it) {
  if (it.mediaType === 'movie') return fact(it, '導演') ? `導演 ${fact(it, '導演').split('、')[0]}` : '';
  const names = (it.mediaType === 'anime' && fact(it, '製作')) || fact(it, '播出');
  return names.split('、').slice(0, 2).join('、');
}

function lengthPill(it) {
  const runtime = fact(it, '片長');
  if (runtime) return runtime.replace(/ 0 分$/, '').replace(/^0 小時 /, '');
  const form = fact(it, '形式');
  if (form.startsWith('劇場版')) {
    const min = form.match(/每集 (\d+) 分/)?.[1];
    return min ? `${min} 分鐘` : '劇場版';
  }
  const seasons = fact(it, '集數').match(/(\d+) 季/)?.[1];
  if (seasons && Number(seasons) > 1) return `${seasons} 季`;
  const eps = (fact(it, '集數') || form).match(/(\d+) 集/)?.[1];
  return eps ? `${eps} 集` : '';
}

// Largest size (down to min) at which the title fits in maxLines.
function fitTitle(ctx, text, maxW, maxLines, max, min) {
  for (let size = max; size >= min; size -= 2) {
    ctx.font = `900 ${size}px ${FONT}`;
    const lines = wrap(ctx, text, maxW, maxLines + 1);
    if (lines.length <= maxLines) return { size, lines };
  }
  ctx.font = `900 ${min}px ${FONT}`;
  return { size: min, lines: wrap(ctx, text, maxW, maxLines) };
}

function drawTile(ctx, it, poster, art, x, y, w, h) {
  const s = Math.min(w, h * 0.8) / 360; // layout unit; a 360×450 tile is the 3×3 case
  const hsl = tileColor(poster);
  const color = hsla(hsl);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);

  const padX = 22 * s;
  const maxW = w - padX * 2;
  const cx = x + w / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  let cy = y + 30 * s;

  const credit = creditLine(it);
  if (credit) {
    const size = Math.round(15 * s);
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.letterSpacing = `${1.5 * s}px`;
    const line = wrap(ctx, credit.toUpperCase(), maxW, 1)[0] ?? '';
    ctx.fillText(line, cx, cy + size);
    ctx.letterSpacing = '0px';
    cy += size + 12 * s;
  }

  const { size: ts, lines } = fitTitle(ctx, it.title, maxW, 2, Math.round(42 * s), Math.round(26 * s));
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 8 * s;
  lines.forEach((l, k) => ctx.fillText(l, cx, cy + ts * 0.95 + k * ts * 1.12));
  ctx.shadowColor = 'transparent';
  cy += ts * 1.12 * lines.length + 12 * s;

  // Pills: length + first genre (+ year if there's room for nothing else).
  const genre = it.genres?.find((g) => !(it.mediaType === 'anime' && g === '動畫')); // every anime is 動畫
  const pills = [lengthPill(it), genre].filter(Boolean);
  if (pills.length < 2 && it.year) pills.push(String(it.year));
  const ps = Math.round(15 * s);
  ctx.font = `700 ${ps}px ${FONT}`;
  const ph = ps * 1.9;
  const pgap = 8 * s;
  let widths = pills.map((p) => ctx.measureText(p).width + ps * 1.5);
  while (widths.length > 1 && widths.reduce((a, b) => a + b) + pgap * (widths.length - 1) > maxW) {
    pills.pop();
    widths.pop();
  }
  if (pills.length) {
    let px = cx - (widths.reduce((a, b) => a + b) + pgap * (widths.length - 1)) / 2;
    ctx.lineWidth = Math.max(1, 1.5 * s);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.fillStyle = '#fff';
    pills.forEach((p, k) => {
      roundRect(ctx, px, cy, widths[k], ph, ph / 2);
      ctx.stroke();
      ctx.fillText(p, px + widths[k] / 2, cy + ph * 0.68);
      px += widths[k] + pgap;
    });
    cy += ph;
  }

  // Art fills the rest, fading in from the tile colour.
  const artY = cy + 14 * s;
  const artH = y + h - artY;
  const pic = art ?? poster;
  if (pic && artH > 20) {
    drawCover(ctx, pic, x, artY, w, artH);
    const fade = ctx.createLinearGradient(0, artY, 0, artY + Math.min(artH * 0.45, 90 * s));
    fade.addColorStop(0, color);
    fade.addColorStop(1, hsla(hsl, 0));
    ctx.fillStyle = fade;
    ctx.fillRect(x, artY - 1, w, Math.min(artH * 0.45, 90 * s) + 1);
  }
  ctx.restore();
}

export async function renderWallImage(items) {
  const n = items.length;
  const cols = columnsFor(n);
  const rows = Math.ceil(n / cols);
  const tileW = W / cols;
  const tileH = Math.round(tileW * 1.25);
  const H = tileH * rows;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const artW = cols === 1 ? 'w1280' : 'w780';
  const [posters, arts] = await Promise.all([
    Promise.all(items.map((it) => loadImage(hiRes(it.poster)))),
    Promise.all(items.map((it) => loadImage(wideRes(it.backdrop, artW)))),
  ]);

  items.forEach((it, i) => {
    const r = Math.floor(i / cols);
    // A short last row stretches its tiles so the wall has no holes.
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const w = W / inRow;
    const x = (i - r * cols) * w;
    drawTile(ctx, it, posters[i], arts[i], Math.round(x), r * tileH, Math.ceil(w), tileH);
  });

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('圖片產生失敗'))), 'image/jpeg', 0.9));
}
