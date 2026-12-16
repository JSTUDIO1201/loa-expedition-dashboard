/* 로아 원정대 대시보드 — 오프라인 시동용 서비스 워커 (v1216n)
   network-first: 인터넷이 있으면 새 파일을 받아 캐시를 갱신하고,
   끊기면 캐시로 연다. 다른 출처(로아 Open API·파이어베이스)는 건드리지 않는다. */
var CACHE = 'loa-dash-v1216n';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './data.json',
  './raids.json',
  './emblems.json',
  './mincode_memos.json',
  './icon-180.png',
  './icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return c.addAll(ASSETS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
    }).then(function () {
      return self.skipWaiting();
    }).catch(function () { /* 한 파일이 없어도 설치는 계속 */ })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (!req || req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;   // 외부 API 는 캐시하지 않는다

  e.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { return c.put(req, copy); }).catch(function () {});
      }
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('./index.html');
        return new Response('', { status: 504, statusText: 'offline' });
      });
    })
  );
});
