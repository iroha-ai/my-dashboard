#!/usr/bin/env node
import assert from 'node:assert/strict';

const { combineSportsNews, getKeywordInfo } = await import('../js/yahoo-sports-news.js');
const { getText } = await import('./fetch-yahoo-sports-news.mjs');

const soccer = [
  { title: '横浜F・マリノスが新体制を発表', link: 'https://example.com/s1' },
  { title: 'Jリーグの試合結果', link: 'https://example.com/s2' },
];
const motorsports = [
  { title: '角田裕毅がF1テストに参加', link: 'https://example.com/m1' },
  { title: '世界ラリー選手権の結果', link: 'https://example.com/m2' },
];

const combined = combineSportsNews(soccer, motorsports, 4);
assert.deepEqual(
  combined.map((item) => [item.category, item.link]),
  [
    ['soccer', 'https://example.com/s1'],
    ['motorsports', 'https://example.com/m1'],
    ['soccer', 'https://example.com/s2'],
    ['motorsports', 'https://example.com/m2'],
  ]
);

assert.deepEqual(getKeywordInfo(combined[0]), {
  keyword: 'マリノス',
  className: 'is-purple-highlight',
});
assert.deepEqual(getKeywordInfo(combined[1]), {
  keyword: '角田',
  className: 'is-yellow-highlight',
});
assert.deepEqual(getKeywordInfo(combined[2]), {
  keyword: 'サッカー',
  className: 'is-general-highlight',
});
assert.deepEqual(getKeywordInfo(combined[3]), {
  keyword: 'モータースポーツ',
  className: 'is-general-highlight',
});

console.log('サッカー・モータースポーツ混合表示テスト: OK');

// 取得リトライのテスト（偽のfetchと待ち処理を渡すので、ネットワークにも実時間にも依存しない）。
function makeFetch(steps) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const step = steps[calls.length - 1];
    if (step instanceof Error) throw step;
    return step;
  };
  return { fetchImpl, calls };
}
const okRes = (body) => ({ ok: true, status: 200, text: async () => body });
const ngRes = (status) => ({ ok: false, status, text: async () => '' });
const timeoutErr = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

// タイムアウト後に成功したら、待ち時間 1秒→2秒の順で再試行して本文を返す
{
  const sleeps = [];
  const { fetchImpl, calls } = makeFetch([timeoutErr(), ngRes(503), okRes('<rss/>')]);
  const text = await getText('https://example.com/rss', { fetchImpl, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(text, '<rss/>');
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
}

// ネットワークエラー（TypeError: fetch failed）も再試行する
{
  const { fetchImpl, calls } = makeFetch([new TypeError('fetch failed'), okRes('ok')]);
  assert.equal(await getText('https://example.com/rss', { fetchImpl, sleep: async () => {} }), 'ok');
  assert.equal(calls.length, 2);
}

// 4xxは再試行せず、1回で失敗にする
{
  const sleeps = [];
  const { fetchImpl, calls } = makeFetch([ngRes(404), okRes('unused')]);
  await assert.rejects(
    getText('https://example.com/rss', { fetchImpl, sleep: async (ms) => sleeps.push(ms) }),
    /HTTP 404/
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(sleeps, []);
}

// 失敗が続いたら合計3回で諦め、最後のエラーをそのまま投げる
{
  const { fetchImpl, calls } = makeFetch([timeoutErr(), timeoutErr(), timeoutErr(), okRes('unused')]);
  await assert.rejects(
    getText('https://example.com/rss', { fetchImpl, sleep: async () => {} }),
    (err) => err.name === 'TimeoutError'
  );
  assert.equal(calls.length, 3);
}

console.log('取得リトライテスト: OK');
