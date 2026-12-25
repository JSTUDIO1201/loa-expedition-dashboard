/* 로아 원정대 대시보드 — 오프라인 시동용 서비스 워커 (v1225c)
   · network-first: 인터넷이 있으면 새 파일을 받아 캐시를 갱신하고, 끊기면 캐시로 연다.
   · 다른 출처(로아 Open API·파이어베이스)는 건드리지 않는다.
   · 아이패드 사파리에서 화면이 검게 깜빡이던 문제 대응 (2026-12-16):
       - 설치 때 skipWaiting() 을 스스로 부르지 않는다. 새 워커는 앱을 다 닫았다 열 때
         스스로 활성화되므로, 쓰는 도중에 제어권이 바뀌며 화면이 비는 일이 없다.
       - activate 에서 열려 있는 화면을 중간에 가로채는 claim 도 부르지 않는다.
       - 페이지가 스스로 리로드하는 코드는 없다 — 무한 새로고침이 생기지 않는다.
   · 캐시 이름을 올리면 옛 캐시는 activate 에서 지운다. */
var CACHE = 'loa-dash-v1225c';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './data.json',
  './raids.json',
  './emblems.json',
  './mincode_memos.json',
  './mincode_schedule.json',
  './apple-touch-icon.png',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      /* 파일 하나가 없어도 설치는 계속 (addAll 은 하나만 실패해도 전부 실패한다) */
      return Promise.all(ASSETS.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () { return null; });
      }));
    }).catch(function () { /* 설치 실패는 조용히 */ })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    })
  );
});

/* 페이지가 직접 요청할 때만 새 워커로 넘긴다 (자동 새로고침은 하지 않는다) */
self.addEventListener('message', function (e) {
  if (e && e.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (!req || req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;   // 외부 API 는 캐시하지 않는다

  e.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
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
