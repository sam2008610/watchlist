// Metadata sources, normalized to one shape:
// { source, sourceId, mediaType: 'movie'|'tv'|'anime', title, subtitle, year, poster,
//   backdrop, overview, genres: [], score (0–10), facts: [{label, value}], url }
import { HttpError } from '../../lib/server.js';

const TIMEOUT = 8000;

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
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (r.status === 401) throw new HttpError(502, 'TMDB API key 無效');
  if (r.status === 404) throw new HttpError(404, '找不到這部作品');
  if (!r.ok) throw new HttpError(502, `TMDB 錯誤 ${r.status}`);
  return r.json();
}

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
    genres: d.genres.map((g) => g.name),
    score: d.vote_count ? Math.round(d.vote_average * 10) / 10 : null,
    facts,
    url: `https://www.themoviedb.org/${kind}/${id}`,
  };
}

// ---------------------------------------------------------------- AniList
const ANILIST = 'https://graphql.anilist.co';

async function anilist(query, variables) {
  const r = await fetch(ANILIST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(TIMEOUT),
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
// Common simplified-only characters, used to prefer a Traditional title when there are several.
const SIMPLIFIED = new Set(
  '进击们这说话时间门马鸟龙东车线网体学点与为从无来对开关长发书读红绿蓝种个级战术灭恋爱声恶归钢炼约终乐园' +
  '剑传异兽杀谍过冻饭团转经梦乡赛银辉罗满迟岛诡记议论顺练风飞鱼尔妈齿韩虽质买卖实结给续选还让设语请谁谢贝' +
  '贵费软轮边达运远连适页顶项须领题颜饮馆验骑图国圆场块坚处备复够头夺妇孙宁宝宠对寻导层岁师带帮庆库应废弃张' +
  '弹录彻总戏户执扩扫扬护报拥择挂挡挥损换据摄摆断显晓机杂权条极构枪标树样桥档检楼横欢残毕气汇汉没泪泽洁浅' +
  '测济浓涛润渊渐湾湿灯灵灾烂烟热爷牵犹狱狮独猎献环现电画疗疯盐监盖盘矿码确礼祸离积称稳穷窃竞笔简紧纠纪纯纸' +
  '组细织绍绑绕绘络绝统继绳维综缓编缘缩罚职联聪胜脑脸艺节药获虑虚补袭装见观规视觉触计认讨训讯讲许访证评识诉' +
  '词译试诗诚询该详误课调谈谋谓贡财责败货购贴贷贸资赏赔赚赞赶跃践踪轨轰轻载较辅辈输辞辩迁迈违递逻遗邻释针钟' +
  '钥钱铁铃铜银链锁锋错镜闪闭问闯闲闹闻阁阅队阳阴阵阶际陆陈险随隐难雾静页预频饰饱驱驶驾骗鲜鸡鸣黄齐龄龟',
);

const simplifiedCount = (s) => [...s].filter((c) => SIMPLIFIED.has(c)).length;

// AniList has no Chinese title field, but synonyms often include one (Traditional or Simplified).
function chineseTitle(m) {
  const native = m.title.native?.trim();
  const candidates = (m.synonyms ?? [])
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => HAN.test(s) && !KANA_HANGUL.test(s) && s !== native && ![...s].some((c) => JP_ONLY.has(c)));
  if (!candidates.length) return null;
  return candidates.reduce((best, s) => (simplifiedCount(s) < simplifiedCount(best) ? s : best));
}

function aniTitles(m) {
  const zh = chineseTitle(m);
  const title = zh ?? m.title.english ?? m.title.romaji;
  const subtitle = [...new Set([m.title.native, zh ? m.title.romaji : null])].filter((s) => s && s !== title).join(' · ');
  return { title, subtitle };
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
  return data.Page.media.map((m) => ({
    source: 'anilist',
    sourceId: String(m.id),
    mediaType: 'anime',
    ...aniTitles(m),
    year: m.startDate?.year ?? null,
    poster: m.coverImage?.large ?? null,
    format: FORMAT_ZH[m.format] ?? m.format,
  }));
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
    ...aniTitles(m),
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
