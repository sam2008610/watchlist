// Obsidian integration: find the review note for each watchlist item in a local vault folder,
// preview it, and create new notes from a template. Enabled by OBSIDIAN_VAULT=/path/to/vault.
import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const VAULT = process.env.OBSIDIAN_VAULT ? path.resolve(process.env.OBSIDIAN_VAULT.replace(/^~(?=\/)/, process.env.HOME)) : null;
const FOLDER = (process.env.OBSIDIAN_FOLDER ?? '').replace(/^\/+|\/+$/g, '');
const VAULT_NAME = VAULT ? path.basename(VAULT) : null;

export const notesEnabled = () => VAULT !== null;

const TYPE_LABEL = { movie: '電影', tv: '影集', anime: '動畫' };

// Compare titles ignoring case, width, spaces and punctuation: "電馭叛客：邊緣行者" ≈ "電馭叛客 邊緣行者".
const norm = (s) => (s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const itemKey = (it) => `${it.source}:${it.sourceId}`;

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { fm: {}, body: text };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { fm, body: text.slice(m[0].length) };
}

const TAG_HEADING = /^#{1,6}\s*(tags?|標籤)\s*$/i;

function summarize(body, fm) {
  const lines = body.split(/\r?\n/);
  const tags = new Set((fm.tags ?? '').replace(/[[\]]/g, '').split(/[,\s]+/).filter(Boolean));
  const text = [];
  let inTags = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) { inTags = TAG_HEADING.test(line); continue; }
    if (inTags) { line.split(/\s+/).filter(Boolean).forEach((t) => tags.add(t.replace(/^#/, ''))); continue; }
    if (!line || /^-{3,}$/.test(line) || /評分/.test(line)) continue;
    for (const t of line.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) tags.add(t[1]);
    const clean = line
      .replace(/^>\s?/, '').replace(/^[-*+](\s+|$)|^\d+\.\s+/, '')
      .replace(/!?\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]+/g, '').trim();
    if (clean) text.push(clean);
  }
  const rating = fm.rating ?? body.match(/評分\s*[：:]\s*\**\s*(\d+(?:\.\d+)?)\s*\/\s*10/)?.[1];
  const excerpt = text.join(' ');
  return {
    rating: rating ? Number(rating) : null,
    tags: [...tags].slice(0, 8),
    excerpt: excerpt.length > 220 ? `${excerpt.slice(0, 220)}…` : excerpt,
  };
}

async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// The vault is small and edited elsewhere (phone, laptop); a short-lived snapshot keeps it fresh enough.
let snapshot = null;
async function scan() {
  if (snapshot && Date.now() - snapshot.at < 10_000) return snapshot.notes;
  const notes = [];
  for (const file of await walk(VAULT)) {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text == null) continue;
    const { fm, body } = parseFrontmatter(text);
    const rel = path.relative(VAULT, file);
    notes.push({ rel, name: norm(path.basename(file, '.md')), key: fm.watchlist ?? null, fm, body });
  }
  snapshot = { at: Date.now(), notes };
  return notes;
}

/** Best note for an item: an explicit `watchlist:` key wins; otherwise the file name containing the longest of its titles. */
function match(it, notes) {
  const key = itemKey(it);
  const tagged = notes.find((n) => n.key === key);
  if (tagged) return tagged;
  const titles = [norm(it.title), norm(it.subtitle)].filter((t) => t.length >= 2);
  let best = null;
  let bestLen = 0;
  for (const n of notes) {
    if (n.key) continue; // tagged for a different item
    for (const t of titles) if (t.length > bestLen && n.name.includes(t)) { best = n; bestLen = t.length; }
  }
  return best;
}

const uriFor = (rel) =>
  `obsidian://open?vault=${encodeURIComponent(VAULT_NAME)}&file=${encodeURIComponent(rel.replace(/\.md$/, ''))}`;

function view(n) {
  return { file: n.rel, uri: uriFor(n.rel), ...summarize(n.body, n.fm) };
}

/** { itemId: { rating } } for every item that has a note, for badges on the grid. */
export async function noteIndex(items) {
  const notes = await scan();
  const out = {};
  for (const it of items) {
    const n = match(it, notes);
    if (n) out[it.id] = { rating: summarize(n.body, n.fm).rating };
  }
  return out;
}

export async function noteFor(it) {
  const n = match(it, await scan());
  return n ? view(n) : null;
}

const fileName = (it) => {
  const name = it.subtitle && norm(it.subtitle) !== norm(it.title) ? `${it.subtitle} ${it.title}` : it.title;
  // Characters Obsidian won't allow in file names.
  return name.replace(/\s*:\s*/g, ' ').replace(/[\\/*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();
};

const yaml = (v) => JSON.stringify(String(v));

export async function createNote(it) {
  const existing = await noteFor(it);
  if (existing) return existing;
  const dir = path.join(VAULT, FOLDER);
  await mkdir(dir, { recursive: true });
  const rel = path.join(FOLDER, `${fileName(it)}.md`);
  const fm = [
    `watchlist: ${yaml(itemKey(it))}`,
    `type: ${TYPE_LABEL[it.mediaType] ?? it.mediaType}`,
    it.year && `year: ${it.year}`,
    it.poster && `cover: ${yaml(it.poster)}`,
    it.url && `link: ${yaml(it.url)}`,
  ].filter(Boolean);
  const body = `---
${fm.join('\n')}
---
## Tag

# 觀後心得

**個人評分：/10**

## 喜歡的地方

-

## 覺得可惜的地方

-

# 難忘的瞬間

# 主題與思想

# 疑問與延伸

-
`;
  await writeFile(path.join(VAULT, rel), body, { flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e; // same file name already there: just link to it
  });
  snapshot = null;
  const n = (await scan()).find((x) => x.rel === rel);
  return view(n);
}

export const vaultName = () => VAULT_NAME;
export const vaultReady = async () => VAULT !== null && (await stat(VAULT).then((s) => s.isDirectory(), () => false));
