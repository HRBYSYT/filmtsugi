// 公開するたびに VERSION を上げる（build.sh が index.html にも同じ番号を入れる）
const VERSION = 17;
const CACHE = 'filmtsugi-v' + VERSION;
const FILES = ['./', 'index.html', 'manifest.json', 'icon-180.png', 'icon-512.png'];

// 公開した直後は、サーバーから古いアプリ本体が返ってくることがある。番号を見て見分ける
async function isOld(res) {
  if (!(res.headers.get('content-type') || '').includes('text/html')) return false;
  const m = (await res.clone().text()).match(/data-version="(\d+)"/);
  return !m || +m[1] < VERSION;
}

// 新しい版を丸ごと取り込む。ブラウザが持っている古い写しは使わず、必ずサーバーから取り直す。
// 古い本体が混ざったら取り込まず、次に開いたときにやり直す
async function install() {
  const res = await Promise.all(FILES.map((f) => fetch(f, { cache: 'reload' })));
  for (const r of res) if (!r.ok || await isOld(r)) throw new Error('not ready: ' + r.url);
  const cache = await caches.open(CACHE);
  await Promise.all(FILES.map((f, i) => cache.put(f, res[i])));
  await self.skipWaiting();
}
self.addEventListener('install', (e) => e.waitUntil(install()));
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// まずキャッシュから返す（オフラインで動く）。裏でサーバーに変わりがないか確かめて、新しければ入れ替える
async function refresh(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (res.ok && !(await isOld(res))) await (await caches.open(CACHE)).put(url, res.clone());
  return res;
}
self.addEventListener('fetch', (e) => {
  const { method, url } = e.request;
  if (method !== 'GET' || new URL(url).origin !== location.origin) return;
  const net = refresh(url);
  e.waitUntil(net.catch(() => {}));
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || net));
});
