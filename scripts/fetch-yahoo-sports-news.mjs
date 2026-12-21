#!/usr/bin/env node
// Yahoo!ニュースのRSS（サッカー／モータースポーツ）を取得し、定時ニュース欄の
// 右側に出す見出し一覧JSONを書き出す（2026-08-20、Hideの依頼で追加）。
//
// Yahoo!ニュースの公式カテゴリRSSには独立したサッカーRSSがないため、
// サッカー専門媒体の公式RSSを束ねる。モータースポーツは同社へ配信している
// motorsport.com 日本版のRSSを使う。
//
// 各RSSは Access-Control-Allow-Origin が無く、ブラウザから直接fetchできない
// （train.jsonと同じ理由・同じ仕組みで回避する）。このスクリプトをGitHub Actionsから
// 定期実行し、data ブランチへJSONを書き出す。
import { pathToFileURL } from 'node:url';

const SOCCER_RSS_FEEDS = [
  'https://news.yahoo.co.jp/rss/media/soccermzw/all.xml',
  'https://news.yahoo.co.jp/rss/media/gekisaka/all.xml',
  'https://news.yahoo.co.jp/rss/media/goal/all.xml',
  'https://news.yahoo.co.jp/rss/media/soccerk/all.xml',
];
const MOTORSPORTS_RSS = 'https://news.yahoo.co.jp/rss/media/msportcom/all.xml';
const MARINOS_KEYWORDS = ['マリノス', '横浜FM', '横浜ＦＭ', '横浜F・マリノス', '横浜Ｆ・マリノス'];
const MOTORSPORTS_YELLOW_KEYWORDS = [
  '角田',
  'ホンダ',
  'ＨＯＮＤＡ',
  'Honda',
  'HONDA',
  'アストンマーティン',
  'アストンマーチン',
  'Aston Martin',
  'アロンソ',
];
const MAX_ITEMS = 10;
const TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [1000, 2000];
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// 一過性の揺らぎ（タイムアウト・5xx・ネットワークエラー）だけを再試行する。
// 4xxは再試行しても直らないので、すぐ失敗にする。
class HttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
    this.status = status;
  }
}

function isRetryable(err) {
  if (err instanceof HttpError) return err.status >= 500;
  // fetchの失敗（TimeoutError・AbortError・TypeError: fetch failed）は一過性とみなす。
  return true;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 合計3回まで試す。待ち時間は1回目の失敗後に1秒、2回目の失敗後に2秒だ。
// テストから差し替えられるよう、fetchと待ち処理は引数で渡せる。
export async function getText(
  url,
  { fetchImpl = fetch, sleep = defaultSleep, delaysMs = RETRY_DELAYS_MS } = {}
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'User-Agent': UA,
          Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        },
      });
      if (!res.ok) throw new HttpError(res.status);
      return await res.text();
    } catch (err) {
      if (attempt >= delaysMs.length || !isRetryable(err)) throw err;
      console.error(`${url} の取得に失敗（${err.name}: ${err.message}）。${delaysMs[attempt]}ms後に再試行する`);
      await sleep(delaysMs[attempt]);
    }
  }
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function unwrapCdata(text) {
  const m = text.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  return m ? m[1] : text;
}

function cleanSummary(text) {
  return decodeEntities(unwrapCdata(text))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// motorsport.com 日本版のタイトル末尾に付く配信元表記を取り除く。
function stripSourceSuffix(title) {
  return title.replace(/\s*\([^()]{1,24}\)\s*$/, '').trim();
}

// 依存を増やしたくないので簡易正規表現でRSSの<item>だけ拾う
// （Yahoo!ニュースのRSSは構造が単純で、この程度で十分。train.jsonの
// JSONP剥がしと同じ「決め打ちで十分」という判断）。
function parseItems(xml, { stripSuffix = false } = {}) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml))) {
    const block = m[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '';
    const descriptionRaw = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? '';
    let title = decodeEntities(unwrapCdata(titleRaw)).trim();
    const link = decodeEntities(unwrapCdata(linkRaw)).trim();
    if (!title || !link) continue;
    if (stripSuffix) title = stripSourceSuffix(title);
    const summary = cleanSummary(descriptionRaw) || title;
    items.push({ title, summary, link });
  }
  return items;
}

async function fetchFeed(url, opts) {
  const xml = await getText(url);
  const items = parseItems(xml, opts);
  if (!items.length) throw new Error('見出しが1件も取れなかった（RSS形式が変わった可能性）');
  return items.slice(0, MAX_ITEMS);
}

async function fetchSoccerFeed() {
  const feedGroups = await Promise.all(SOCCER_RSS_FEEDS.map((url) => fetchFeed(url)));
  const seen = new Set();
  const items = [];
  for (const group of feedGroups) {
    for (const item of group) {
      if (seen.has(item.link)) continue;
      seen.add(item.link);
      items.push(item);
      if (items.length >= MAX_ITEMS) return items;
    }
  }
  return items;
}

function addSearchKeywords(items, fallback, specialKeywords) {
  return items.map((item) => ({
    ...item,
    searchKeyword: specialKeywords.find((kw) => item.title.includes(kw)) || fallback,
  }));
}

async function main() {
  // 片方だけ失敗した場合もdataブランチを上書きせず、直前の正常な見出しを保つ。
  const [soccer, motorsports] = await Promise.all([
    fetchSoccerFeed(),
    fetchFeed(MOTORSPORTS_RSS, { stripSuffix: true }),
  ]);

  const payload = {
    updatedAt: new Date().toISOString(),
    sports: addSearchKeywords(soccer, 'サッカー', MARINOS_KEYWORDS),
    motorsports: addSearchKeywords(
      motorsports,
      'モータースポーツ',
      MOTORSPORTS_YELLOW_KEYWORDS
    ),
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

// テストからimportしたときは実行しない。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
