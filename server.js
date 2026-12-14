import { serve, openDb, HttpError } from './lib/server.js';
import { anilistTitles, details, search, setTitleCache, tmdbEnabled, warm } from './sources.js';
import { createNote, noteFor, noteIndex, notesEnabled, vaultName } from './notes.js';

const STATUSES = ['want', 'watching', 'done', 'rec', 'dropped']; // rec = 不能只有我看到

const db = openDb();
db.exec(`
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    media_type TEXT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    year INTEGER,
    poster TEXT,
    backdrop TEXT,
    overview TEXT NOT NULL DEFAULT '',
    genres TEXT NOT NULL DEFAULT '[]',
    score REAL,
    facts TEXT NOT NULL DEFAULT '[]',
    url TEXT,
    status TEXT NOT NULL DEFAULT 'want',
    my_rating INTEGER,
    note TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source, source_id)
  )
`);

// Cache of AniList native title → Taiwan title from TMDB. Misses are re-checked after a week
// (TMDB may add a translation later); hits after 90 days.
db.exec(`
  CREATE TABLE IF NOT EXISTS title_cache (
    key TEXT PRIMARY KEY,
    title TEXT,
    checked_at INTEGER NOT NULL
  )
`);
const DAY = 86_400_000;
const cacheGet = db.prepare('SELECT title, checked_at FROM title_cache WHERE key = ?');
const cacheSet = db.prepare('INSERT OR REPLACE INTO title_cache (key, title, checked_at) VALUES (?, ?, ?)');
setTitleCache({
  get(key) {
    const row = cacheGet.get(key);
    if (!row) return undefined;
    const maxAge = row.title ? 90 * DAY : 7 * DAY;
    return Date.now() - row.checked_at < maxAge ? row.title : undefined;
  },
  set(key, title) {
    cacheSet.run(key, title, Date.now());
  },
});

// Migration: 不能只有我看到 was briefly a separate flag; it's now a status like the others.
if (db.prepare('PRAGMA table_info(items)').all().some((c) => c.name === 'recommended')) {
  db.exec(`UPDATE items SET status = 'rec' WHERE recommended = 1; ALTER TABLE items DROP COLUMN recommended;`);
}

const toItem = (r) => r && {
  id: r.id,
  source: r.source,
  sourceId: r.source_id,
  mediaType: r.media_type,
  title: r.title,
  subtitle: r.subtitle,
  year: r.year,
  poster: r.poster,
  backdrop: r.backdrop,
  overview: r.overview,
  genres: JSON.parse(r.genres),
  score: r.score,
  facts: JSON.parse(r.facts),
  url: r.url,
  status: r.status,
  myRating: r.my_rating,
  note: r.note,
  addedAt: r.added_at,
  updatedAt: r.updated_at,
};

const getItem = (id) => {
  const item = toItem(db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id)));
  if (!item) throw new HttpError(404, 'not found');
  return item;
};

const metaParams = (m) => ({
  $media_type: m.mediaType,
  $title: m.title,
  $subtitle: m.subtitle ?? '',
  $year: m.year ?? null,
  $poster: m.poster ?? null,
  $backdrop: m.backdrop ?? null,
  $overview: m.overview ?? '',
  $genres: JSON.stringify(m.genres ?? []),
  $score: m.score ?? null,
  $facts: JSON.stringify(m.facts ?? []),
  $url: m.url ?? null,
});

serve({
  name: 'watchlist',
  publicDir: new URL('./public', import.meta.url).pathname,
  routes: [
    ['GET', '/api/config', () => ({ tmdb: tmdbEnabled(), obsidian: notesEnabled() ? vaultName() : null })],

    // Obsidian review notes (see notes.js). Disabled unless OBSIDIAN_VAULT is set.
    ['GET', '/api/notes', async () => {
      if (!notesEnabled()) return {};
      return noteIndex(db.prepare('SELECT * FROM items').all().map(toItem));
    }],

    ['GET', '/api/items/:id/note', async ({ params }) => {
      if (!notesEnabled()) throw new HttpError(404, 'obsidian not configured');
      return { note: await noteFor(getItem(params.id)) };
    }],

    ['POST', '/api/items/:id/note', async ({ params }) => {
      if (!notesEnabled()) throw new HttpError(404, 'obsidian not configured');
      return { note: await createNote(getItem(params.id)) };
    }],

    ['POST', '/api/warm', () => { warm(); }],

    ['GET', '/api/anime-titles', ({ url }) => {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter((x) => /^\d+$/.test(x)).slice(0, 50);
      return anilistTitles(ids);
    }],

    ['GET', '/api/search', async ({ url }) => {
      const q = url.searchParams.get('q')?.trim();
      const source = url.searchParams.get('source');
      if (!q) return [];
      const results = await search(source, q);
      const owned = new Map(
        db.prepare('SELECT id, source_id FROM items WHERE source = ?').all(source).map((r) => [r.source_id, r.id]),
      );
      return results.map((r) => ({ ...r, itemId: owned.get(r.sourceId) ?? null }));
    }],

    ['GET', '/api/items', () =>
      db.prepare('SELECT * FROM items ORDER BY added_at DESC, id DESC').all().map(toItem)],

    ['POST', '/api/items', async ({ body }) => {
      const { source, sourceId, status = 'want' } = await body();
      if (typeof sourceId !== 'string') throw new HttpError(400, 'sourceId required');
      if (!STATUSES.includes(status)) throw new HttpError(400, 'bad status');
      const existing = db.prepare('SELECT id FROM items WHERE source = ? AND source_id = ?').get(source, sourceId);
      if (existing) return getItem(existing.id);
      // Fetch full metadata server-side so the stored record is always complete.
      const m = await details(source, sourceId);
      const r = db.prepare(`
        INSERT INTO items (source, source_id, status, media_type, title, subtitle, year, poster, backdrop, overview, genres, score, facts, url)
        VALUES ($source, $source_id, $status, $media_type, $title, $subtitle, $year, $poster, $backdrop, $overview, $genres, $score, $facts, $url)
      `).run({ $source: source, $source_id: sourceId, $status: status, ...metaParams(m) });
      return getItem(r.lastInsertRowid);
    }],

    ['PATCH', '/api/items/:id', async ({ params, body }) => {
      const item = getItem(params.id);
      const patch = await body();
      const status = patch.status ?? item.status;
      const myRating = 'myRating' in patch ? patch.myRating : item.myRating;
      const note = patch.note ?? item.note;
      if (!STATUSES.includes(status)) throw new HttpError(400, 'bad status');
      if (myRating !== null && !(Number.isInteger(myRating) && myRating >= 1 && myRating <= 5)) throw new HttpError(400, 'bad rating');
      if (typeof note !== 'string' || note.length > 5000) throw new HttpError(400, 'bad note');
      db.prepare(`UPDATE items SET status = ?, my_rating = ?, note = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(status, myRating, note, item.id);
      return getItem(item.id);
    }],

    ['POST', '/api/items/:id/refresh', async ({ params }) => {
      const item = getItem(params.id);
      const m = await details(item.source, item.sourceId);
      db.prepare(`
        UPDATE items SET media_type = $media_type, title = $title, subtitle = $subtitle, year = $year, poster = $poster,
          backdrop = $backdrop, overview = $overview, genres = $genres, score = $score, facts = $facts, url = $url
        WHERE id = $id
      `).run({ $id: item.id, ...metaParams(m) });
      return getItem(item.id);
    }],

    ['DELETE', '/api/items/:id', ({ params }) => {
      db.prepare('DELETE FROM items WHERE id = ?').run(Number(params.id));
    }],
  ],
});
