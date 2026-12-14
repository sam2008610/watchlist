// Metadata sources, normalized to one shape:
// { source, sourceId, mediaType: 'movie'|'tv'|'anime', title, subtitle, year, poster,
//   backdrop, overview, genres: [], score (0–10), facts: [{label, value}], url }
import * as OpenCC from 'opencc-js';
import { Agent, fetch } from 'undici';
import { HttpError } from './lib/server.js';

const TIMEOUT = 8000;

// TMDB is ~300 ms away per round trip, and a fresh TLS connection costs ~3 of them. Keep idle
// connections open for a minute instead of Node's default 4 s so searches reuse them.
const agent = new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 120_000, connections: 16 });
const get = (url, init = {}) => fetch(url, { dispatcher: agent, signal: AbortSignal.timeout(TIMEOUT), ...init });

// Persistent cache for TMDB title lookups; server.js plugs in a SQLite-backed implementation.
let titleCache = { get: () => undefined, set: () => {} };
export const setTitleCache = (cache) => { titleCache = cache; };

// ---------------------------------------------------------------- TMDB
const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const ANIMATION_GENRE = 16;

export const tmdbEnabled = () => Boolean(process.env.TMDB_API_KEY);

async function tmdb(path, params = {}) {
  const key = process.env.TMDB_API_KEY;
  if (!key) throw new HttpError(503, '尚未設定 TMDB_API_KEY');
  const url = new URL(TMDB + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = { Accept: 'application/json' };
  // v4 "API Read Access Token" is a JWT; the short v3 key goes in the query string.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);
  const r = await get(url, { headers });
  if (r.status === 401) throw new HttpError(502, 'TMDB API key 無效');
  if (r.status === 404) throw new HttpError(404, '找不到這部作品');
  if (!r.ok) throw new HttpError(502, `TMDB 錯誤 ${r.status}`);
  return r.json();
}

// Open the TLS connection ahead of time (called when the search sheet opens).
let lastWarm = 0;
export function warm() {
  if (!tmdbEnabled() || Date.now() - lastWarm < 30_000) return;
  lastWarm = Date.now();
  tmdb('/configuration').catch(() => {});
}

// TMDB's TV-only genres have no zh-TW translation and come back in English.
const TMDB_GENRE_ZH = {
  'Action & Adventure': '動作冒險', 'Sci-Fi & Fantasy': '科幻奇幻', 'War & Politics': '戰爭政治',
  Kids: '兒童', News: '新聞', Reality: '實境', Soap: '肥皂劇', Talk: '脫口秀',
};

const isJapaneseAnimation = (genreIds, langOrCountries) =>
  genreIds.includes(ANIMATION_GENRE) && langOrCountries.some((x) => x === 'ja' || x === 'JP');

const yearOf = (date) => (date ? Number(date.slice(0, 4)) || null : null);

export async function tmdbSearch(q) {
  const data = await tmdb('/search/multi', { query: q, language: 'zh-TW', include_adult: 'false' });
  return data.results
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
    .map((r) => {
      const kind = r.media_type;
      const title = r.title ?? r.name;
      const original = r.original_title ?? r.original_name;
      const anime = isJapaneseAnimation(r.genre_ids ?? [], [r.original_language, ...(r.origin_country ?? [])]);
      return {
        source: 'tmdb',
        sourceId: `${kind}:${r.id}`,
        mediaType: anime ? 'anime' : kind,
        title,
        subtitle: original !== title ? original : '',
        year: yearOf(r.release_date ?? r.first_air_date),
        poster: r.poster_path ? IMG + 'w185' + r.poster_path : null,
      };
    });
}

export async function tmdbDetails(sourceId) {
  const [kind, id] = sourceId.split(':');
  if (!['movie', 'tv'].includes(kind) || !/^\d+$/.test(id ?? '')) throw new HttpError(400, 'bad TMDB id');
  const d = await tmdb(`/${kind}/${id}`, { language: 'zh-TW', append_to_response: 'credits' });

  let overview = d.overview;
  if (!overview) {
    // No zh-TW translation: fall back to English.
    overview = (await tmdb(`/${kind}/${id}`, { language: 'en-US' }).catch(() => ({}))).overview ?? '';
  }

  const title = d.title ?? d.name;
  const original = d.original_title ?? d.original_name;
  const genreIds = d.genres.map((g) => g.id);
  const anime = isJapaneseAnimation(genreIds, [d.original_language, ...(d.origin_country ?? [])]);
  const facts = [];

  if (kind === 'movie') {
    if (d.runtime) facts.push({ label: '片長', value: `${Math.floor(d.runtime / 60)} 小時 ${d.runtime % 60} 分` });
    const directors = d.credits?.crew?.filter((c) => c.job === 'Director').map((c) => c.name) ?? [];
    if (directors.length) facts.push({ label: '導演', value: directors.join('、') });
  } else {
    const parts = [];
    if (d.number_of_seasons) parts.push(`${d.number_of_seasons} 季`);
    if (d.number_of_episodes) parts.push(`${d.number_of_episodes} 集`);
    if (parts.length) facts.push({ label: '集數', value: parts.join(' · ') });
    const status = { 'Returning Series': '播出中', Ended: '已完結', Canceled: '已取消', 'In Production': '製作中' }[d.status];
    if (status) facts.push({ label: '狀態', value: status });
    const by = [...(d.networks ?? []).map((n) => n.name)];
    if (by.length) facts.push({ label: '播出', value: by.slice(0, 3).join('、') });
  }
  const cast = d.credits?.cast?.slice(0, 5).map((c) => c.name) ?? [];
  if (cast.length) facts.push({ label: anime ? '聲優' : '演員', value: cast.join('、') });

  return {
    source: 'tmdb',
    sourceId,
    mediaType: anime ? 'anime' : kind,
    title,
    subtitle: original !== title ? original : '',
    year: yearOf(d.release_date ?? d.first_air_date),
    poster: d.poster_path ? IMG + 'w342' + d.poster_path : null,
    backdrop: d.backdrop_path ? IMG + 'w780' + d.backdrop_path : null,
    overview,
    genres: d.genres.map((g) => TMDB_GENRE_ZH[g.name] ?? toTW(g.name)), // zh-TW names are Simplified, some untranslated
    score: d.vote_count ? Math.round(d.vote_average * 10) / 10 : null,
    facts,
    url: `https://www.themoviedb.org/${kind}/${id}`,
  };
}

// ---------------------------------------------------------------- AniList
const ANILIST = 'https://graphql.anilist.co';

async function anilist(query, variables) {
  const r = await get(ANILIST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 429) throw new HttpError(503, 'AniList 請求太頻繁，稍等一下再試');
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.errors) {
    if (data.errors?.some((e) => e.status === 404)) throw new HttpError(404, '找不到這部作品');
    throw new HttpError(502, `AniList 錯誤 ${r.status}`);
  }
  return data.data;
}

const HAN = /\p{Script=Han}/u;
const KANA_HANGUL = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// Japanese shinjitai forms that never appear in Chinese text: marks a kanji-only Japanese title.
const JP_ONLY = new Set('呪廻渋懐戦訳歩単円済関図発広応読売実黒伝気変剣様駅楽経検沢転鉄弾険継続絵縁巻蔵賛闘');
const toTW = OpenCC.Converter({ from: 'cn', to: 'tw' });
// How many characters OpenCC would change, i.e. how "Simplified" a title is.
const simplifiedCount = (s) => {
  const a = [...s];
  const b = [...toTW(s)];
  return a.filter((c, i) => c !== b[i]).length + Math.abs(a.length - b.length);
};

// AniList has no Chinese title field, but synonyms often include one (Traditional or Simplified).
function chineseTitle(m) {
  const native = m.title.native?.trim();
  const candidates = (m.synonyms ?? [])
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => HAN.test(s) && !KANA_HANGUL.test(s) && s !== native && ![...s].some((c) => JP_ONLY.has(c)));
  if (!candidates.length) return null;
  // Prefer a native Traditional synonym (keeps Taiwan's official naming), then convert whatever is left.
  return toTW(candidates.reduce((best, s) => (simplifiedCount(s) < simplifiedCount(best) ? s : best)));
}

// ---- Taiwan titles for AniList entries, via TMDB ----
// TMDB has official Taiwan (zh-TW) names but folds all seasons into one show, while AniList has one
// entry per season. So: match the TMDB show by Japanese title, then re-attach the season suffix
// from AniList's native title ("薬屋のひとりごと 第2期" → "藥師少女的獨語 第二季").
const jpToTW = OpenCC.Converter({ from: 'jp', to: 'tw' });
const ZH_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const zhNum = (n) => ZH_NUM[Number(n)] ?? String(n);
// Each rule matches the start of the suffix; anything after it is kept (converted to Traditional).
const SUFFIX_RULES = [
  [/^第\s*(\d+)\s*期/, (n) => `第${zhNum(n)}季`],
  [/^(?:season|シーズン)\s*(\d+)/i, (n) => `第${zhNum(n)}季`],
  [/^(\d+)(?:st|nd|rd|th)\s+season/i, (n) => `第${zhNum(n)}季`],
  [/^第\s*(\d+)\s*クール/, (n) => `第${zhNum(n)}部分`],
  [/^(?:part|パート)\.?\s*(\d+)/i, (n) => `Part ${n}`],
];
function translateSuffix(suffix) {
  const s = suffix.trim().replace(/^[\s:：\-－~～]+/, '');
  if (!s) return '';
  for (const [re, fn] of SUFFIX_RULES) {
    const m = s.match(re);
    if (m) return [fn(m[1]), translateSuffix(s.slice(m[0].length))].filter(Boolean).join(' '); // e.g. 第3期 第2クール
  }
  return jpToTW(s); // e.g. "懐玉・玉折／渋谷事変" → "懷玉・玉折／澀谷事變"
}

const norm = (s) => s.normalize('NFKC').replace(/[\s【】\[\]「」『』()（）・･:：!?！？～~\-－.,、。]/g, '').toLowerCase();

// If `full` starts with `base` (ignoring punctuation/width), return the rest of `full`; else null.
function suffixAfter(full, base) {
  const target = norm(base);
  if (!target) return null;
  if (norm(full) === target) return '';
  let acc = '';
  const chars = [...full];
  for (let i = 0; i < chars.length; i++) {
    acc += norm(chars[i]);
    if (acc === target) {
      let j = i + 1;
      while (j < chars.length && norm(chars[j]) === '') j++;
      return chars.slice(j).join('');
    }
    if (!target.startsWith(acc)) return null;
  }
  return null;
}

const titleKey = (m) => m.title.native?.trim() && `${m.format === 'MOVIE' ? 'movie' : 'tv'}:${m.title.native.trim()}`;

// undefined = not looked up yet; null = looked up, TMDB has no Taiwan title.
const cachedTwTitle = (m) => (tmdbEnabled() && titleKey(m) ? titleCache.get(titleKey(m)) : null);

const inflight = new Map();
function tmdbAnimeTitle(m) {
  const key = titleKey(m);
  if (!tmdbEnabled() || !key) return Promise.resolve(null);
  const cached = titleCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  if (!inflight.has(key)) {
    inflight.set(key, lookupTwTitle(m).then(
      (title) => { titleCache.set(key, title); return title; },
      () => null, // network error: don't cache, try again next time
    ).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

async function lookupTwTitle(m) {
  const native = m.title.native.trim();
  const kind = m.format === 'MOVIE' ? 'movie' : 'tv';
  // Full native title first, then progressively stripped variants ("… 第2期 Final Season" → "…").
  const queries = [...new Set([
    native,
    native.replace(/\s*第\s*\d+\s*(期|クール).*$/, '').trim(),
    native.split(/\s+/)[0],
  ])].filter(Boolean);
  let result = null;
  for (const query of queries) {
    const data = await tmdb(`/search/${kind}`, { query, language: 'zh-TW', include_adult: 'false' });
    for (const r of data?.results?.slice(0, 5) ?? []) {
      const original = r.original_title ?? r.original_name;
      const zh = r.title ?? r.name;
      if (r.original_language !== 'ja' || !(r.genre_ids ?? []).includes(ANIMATION_GENRE)) continue;
      if (!zh || zh === original) continue; // no zh-TW translation on TMDB
      const suffix = suffixAfter(native, original);
      if (suffix === null) continue;
      const extra = translateSuffix(suffix);
      result = extra ? `${zh} ${extra}` : zh;
      break;
    }
    if (result) break;
  }
  return result;
}

function titlesFor(m, twTitle) {
  const zh = twTitle ?? chineseTitle(m);
  const title = zh ?? m.title.english ?? m.title.romaji;
  const subtitle = [...new Set([m.title.native, zh ? m.title.romaji : null])].filter((s) => s && s !== title).join(' · ');
  return { title, subtitle };
}

const aniTitles = async (m) => titlesFor(m, await tmdbAnimeTitle(m));

// Search results whose Taiwan title isn't cached yet are returned right away with a fallback title;
// the client then asks for the real titles here. Keeps the last searched media in memory for that.
const recentMedia = new Map();
export async function anilistTitles(ids) {
  const out = {};
  await Promise.all(ids.map(async (id) => {
    const m = recentMedia.get(id);
    if (m) out[id] = titlesFor(m, await tmdbAnimeTitle(m));
  }));
  return out;
}

const GENRES_ZH = {
  Action: '動作', Adventure: '冒險', Comedy: '喜劇', Drama: '劇情', Ecchi: '性感', Fantasy: '奇幻',
  Horror: '恐怖', 'Mahou Shoujo': '魔法少女', Mecha: '機甲', Music: '音樂', Mystery: '懸疑',
  Psychological: '心理', Romance: '愛情', 'Sci-Fi': '科幻', 'Slice of Life': '日常', Sports: '運動',
  Supernatural: '超自然', Thriller: '驚悚',
};
const FORMAT_ZH = { TV: 'TV', TV_SHORT: 'TV 短篇', MOVIE: '劇場版', SPECIAL: '特別篇', OVA: 'OVA', ONA: 'ONA', MUSIC: 'MV' };
const STATUS_ZH = { FINISHED: '已完結', RELEASING: '播出中', NOT_YET_RELEASED: '尚未播出', CANCELLED: '已取消', HIATUS: '暫停中' };

const MEDIA_FIELDS = `
  id title { romaji english native } synonyms
  coverImage { large extraLarge } bannerImage startDate { year }
  format episodes duration status genres averageScore siteUrl
  description(asHtml: false)
  studios(isMain: true) { nodes { name } }
  nextAiringEpisode { episode airingAt }
`;

export async function anilistSearch(q) {
  const data = await anilist(
    `query ($s: String) { Page(perPage: 20) { media(search: $s, type: ANIME, sort: SEARCH_MATCH) {
      id title { romaji english native } synonyms coverImage { large } startDate { year } format
    } } }`,
    { s: q },
  );
  return data.Page.media.map((m) => {
    const id = String(m.id);
    recentMedia.delete(id);
    recentMedia.set(id, m);
    if (recentMedia.size > 500) recentMedia.delete(recentMedia.keys().next().value);
    const tw = cachedTwTitle(m);
    if (tw === undefined) tmdbAnimeTitle(m); // start the lookup now; client fetches it via anilistTitles
    return {
      source: 'anilist',
      sourceId: id,
      mediaType: 'anime',
      ...titlesFor(m, tw),
      titlePending: tw === undefined,
      year: m.startDate?.year ?? null,
      poster: m.coverImage?.large ?? null,
      format: FORMAT_ZH[m.format] ?? m.format,
    };
  });
}

const stripHtml = (s) =>
  (s ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export async function anilistDetails(sourceId) {
  if (!/^\d+$/.test(sourceId)) throw new HttpError(400, 'bad AniList id');
  const { Media: m } = await anilist(`query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} } }`, { id: Number(sourceId) });

  const facts = [];
  const eps = [FORMAT_ZH[m.format] ?? m.format, m.episodes && `${m.episodes} 集`, m.duration && `每集 ${m.duration} 分`].filter(Boolean);
  if (eps.length) facts.push({ label: '形式', value: eps.join(' · ') });
  if (STATUS_ZH[m.status]) facts.push({ label: '狀態', value: STATUS_ZH[m.status] });
  if (m.nextAiringEpisode) {
    const when = new Date(m.nextAiringEpisode.airingAt * 1000).toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
    });
    facts.push({ label: '下一集', value: `第 ${m.nextAiringEpisode.episode} 集 · ${when}` });
  }
  const studios = m.studios?.nodes?.map((s) => s.name) ?? [];
  if (studios.length) facts.push({ label: '製作', value: studios.join('、') });

  return {
    source: 'anilist',
    sourceId,
    mediaType: 'anime',
    ...(await aniTitles(m)),
    year: m.startDate?.year ?? null,
    poster: m.coverImage?.extraLarge ?? m.coverImage?.large ?? null,
    backdrop: m.bannerImage ?? null,
    overview: stripHtml(m.description),
    genres: (m.genres ?? []).map((g) => GENRES_ZH[g] ?? g),
    score: m.averageScore ? m.averageScore / 10 : null,
    facts,
    url: m.siteUrl,
  };
}

// ---------------------------------------------------------------- dispatch
export function details(source, sourceId) {
  if (source === 'tmdb') return tmdbDetails(sourceId);
  if (source === 'anilist') return anilistDetails(sourceId);
  throw new HttpError(400, 'unknown source');
}

export function search(source, q) {
  if (source === 'tmdb') return tmdbSearch(q);
  if (source === 'anilist') return anilistSearch(q);
  throw new HttpError(400, 'unknown source');
}
