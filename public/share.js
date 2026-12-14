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
