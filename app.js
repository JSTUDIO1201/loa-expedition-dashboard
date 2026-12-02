/* 로아 원정대 · 레이드 대시보드
 *  - 데이터: ./data.json (로펙 캐릭터 상세, best_* = 역대 최고 기록)
 *  - 골드표: ./raids.json
 *  - 로컬 저장: localStorage (주간 클리어·모드·메모·API 키·즐겨찾기)
 */
'use strict';

/* =======================================================================
 * 1. Core — 순수 로직 (node selftest 에서도 그대로 사용)
 * ===================================================================== */
var Core = (function () {
  var KST = 9 * 3600 * 1000;

  /** 로아 주간 초기화(수요일 06:00 KST) 기준 주차 키 'YYYY-MM-DD' (그 주 수요일 날짜) */
  function weekKeyAt(ts) {
    var kst = new Date(ts + KST);
    var day = kst.getUTCDay(); // 0=일 … 3=수
    var hour = kst.getUTCHours();
    var back = (day - 3 + 7) % 7;
    if (back === 0 && hour < 6) back = 7;
    var wed = new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - back));
    return wed.toISOString().slice(0, 10);
  }

  /** 다음 초기화 시각(수요일 06:00 KST)의 epoch ms */
  function nextResetAt(ts) {
    var kst = new Date(ts + KST);
    var back = (kst.getUTCDay() - 3 + 7) % 7;
    var target = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - back, 6, 0, 0);
    var targetUtcMs = target - KST; // KST 벽시계 → 실제 epoch
    if (targetUtcMs <= ts) targetUtcMs += 7 * 86400000;
    return targetUtcMs;
  }

  function weeksBetween(a, b) {
    return Math.round((new Date(b) - new Date(a)) / (7 * 86400000));
  }

  function fmtNum(n, digits) {
    if (n === null || n === undefined || isNaN(n)) return '-';
    var d = digits === undefined ? 2 : digits;
    var neg = n < 0;
    var s = Math.abs(Number(n)).toFixed(d);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + parts.join('.');
  }

  function fmtGold(n) {
    var v = Number(n || 0);
    if (isNaN(v)) return '0';
    var neg = v < 0;
    var s = String(Math.round(Math.abs(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  /** 입장 가능한 난이도 */
  function eligibleDiffs(raid, ilvl) {
    return (raid.difficulties || []).filter(function (d) {
      return d.entry <= ilvl + 1e-6;
    });
  }

  /** 자동 난이도 선택: 솔로면 싱글 우선, 아니면 가장 높은 입장 난이도 */
  function autoDiff(raid, ilvl, mode) {
    var el = eligibleDiffs(raid, ilvl);
    if (!el.length) return null;
    var single = el.filter(function (d) { return d.id === 'single'; })[0];
    if (mode === '솔로' && single) return single;
    var party = el.filter(function (d) { return d.id !== 'single'; });
    var pool = party.length ? party : el;
    pool = pool.slice().sort(function (a, b) {
      return (b.entry - a.entry) || (b.total - a.total) || (b.tradable - a.tradable);
    });
    return pool[0];
  }

  /** 캐릭터 1명의 이번 주 상위 3레이드 계획
   *  - 3종 선택은 '기본 난이도'(모드 무관, 가장 높은 입장 난이도) 골드로 정해
   *    솔로/고정 토글을 바꿔도 목록이 흔들리지 않게 한다.
   *  - 각 레이드의 실제 난이도는 저장된 override > 모드 자동 순으로 정한다.
   */
  function planForChar(char, raids, settingOf, clearOf) {
    var ilvl = Number(char && char.item_level) || 0;
    var ranked = [];
    (raids || []).forEach(function (raid) {
      var base = autoDiff(raid, ilvl, '공팟');
      if (!base) return;
      var st = (settingOf && settingOf(raid.id)) || {};
      var mode = st.mode || '공팟';
      var diff = null;
      if (st.diff) {
        diff = (raid.difficulties || []).filter(function (d) {
          return d.id === st.diff && d.entry <= ilvl + 1e-6;
        })[0] || null;
      }
      if (!diff) diff = autoDiff(raid, ilvl, mode);
      if (!diff) diff = base;
      var cl = clearOf ? clearOf(raid.id) : null;
      var gates = cl && cl.diff === diff.id ? (cl.gates || []) : [];
      ranked.push({ raid: raid, diff: diff, mode: mode, gates: gates, rank: base.total, rankEntry: base.entry });
    });
    ranked.sort(function (a, b) {
      return (b.rank - a.rank) || (b.rankEntry - a.rankEntry) || (b.diff.tradable - a.diff.tradable);
    });
    return ranked.slice(0, 3);
  }

  /** 체크된 관문의 획득 골드 */
  function goldOf(entry) {
    var t = 0, b = 0;
    (entry.diff.gates || []).forEach(function (g, i) {
      if (entry.gates[i]) { t += g.tradable; b += g.bound; }
    });
    return { tradable: t, bound: b, total: t + b };
  }

  function planGold(plan) {
    var t = 0, b = 0;
    (plan || []).forEach(function (e) {
      var g = goldOf(e);
      t += g.tradable; b += g.bound;
    });
    return { tradable: t, bound: b, total: t + b };
  }

  /** 이번 주 계획대로 전부 클리어했을 때의 골드 */
  function planPotential(plan) {
    var t = 0, b = 0;
    (plan || []).forEach(function (e) {
      t += e.diff.tradable; b += e.diff.bound;
    });
    return { tradable: t, bound: b, total: t + b };
  }

  function gateCount(plan) {
    var done = 0, all = 0;
    (plan || []).forEach(function (e) {
      all += e.diff.gates.length;
      done += e.gates.slice(0, e.diff.gates.length).filter(Boolean).length;
    });
    return { done: done, all: all };
  }

  /** 관문 체크 배열이 전부 완료인지 (관문 0개 레이드는 false) */
  function allGatesDone(gates, gateTotal) {
    var n = Math.max(0, Number(gateTotal) || 0);
    if (!n) return false;
    for (var i = 0; i < n; i++) { if (!(gates && gates[i])) return false; }
    return true;
  }

  /** 원터치 전부 완료 토글 — 전부 완료면 전부 해제, 아니면(미완료·부분완료) 전부 완료 */
  function toggleAllGates(gates, gateTotal) {
    var n = Math.max(0, Number(gateTotal) || 0);
    var on = !allGatesDone(gates, n);
    var out = [];
    for (var i = 0; i < n; i++) out[i] = on;
    return out;
  }

  /** 템렙 상위 n캐릭(주간 골드 대상) 닉네임 집합 */
  function topCharNames(characters, n) {
    var byIlvl = (characters || []).slice().sort(function (a, b) {
      return (b.item_level || 0) - (a.item_level || 0);
    });
    var out = {};
    byIlvl.slice(0, n || 6).forEach(function (c) { out[c.nickname] = true; });
    return out;
  }

  /** 캐릭 1명 계획 요약 (전체 한눈에 보기용)
   *  - clearedRaids/totalRaids = 레이드 단위 완료 수
   *  - done/all = 관문 단위 체크 수
   *  - remain = 계획 골드 − 체크한 관문 골드
   */
  function planStatus(plan) {
    var done = 0, all = 0, cleared = 0, raids = 0;
    (plan || []).forEach(function (e) {
      var gateAll = (e.diff.gates || []).length;
      var on = (e.gates || []).slice(0, gateAll).filter(Boolean).length;
      raids += 1;
      all += gateAll;
      done += on;
      if (gateAll > 0 && on >= gateAll) cleared += 1;
    });
    var pot = planPotential(plan);
    var earn = planGold(plan);
    return {
      totalRaids: raids, clearedRaids: cleared, done: done, all: all,
      potential: pot, earned: earn,
      remain: { tradable: pot.tradable - earn.tradable, bound: pot.bound - earn.bound, total: pot.total - earn.total }
    };
  }

  /** 원정대 주간 골드 합계 (계획 = 전부 클리어 시 / 획득 = 체크한 관문) */
  function totalGold(characters, raids, settingOf, clearOf) {
    var empty = function () { return { tradable: 0, bound: 0, total: 0 }; };
    var out = { potential: empty(), earned: empty(), top6: { potential: empty(), earned: empty() } };
    var top6names = topCharNames(characters, 6);
    (characters || []).forEach(function (c) {
      var plan = planForChar(c, raids, function (raidId) {
        return settingOf(c.nickname, raidId);
      }, function (raidId) {
        return clearOf(c.nickname, raidId);
      });
      var pot = planPotential(plan);
      var earn = planGold(plan);
      var add = function (dst, src) {
        dst.tradable += src.tradable; dst.bound += src.bound; dst.total += src.total;
      };
      add(out.potential, pot);
      add(out.earned, earn);
      if (top6names[c.nickname]) {
        add(out.top6.potential, pot);
        add(out.top6.earned, earn);
      }
    });
    return out;
  }

  /** 넘겨준 정렬 키로 정렬 */
  function sortChars(chars, key, dir) {
    var arr = (chars || []).slice();
    var get = function (c) {
      if (key === 'ilvl') return Number(c.item_level) || 0;
      if (key === 'cp') return Number(c.best_combat_power || c.current_combat_power) || 0;
      return Number(c.best_lopec_score || c.current_lopec_score) || 0;
    };
    arr.sort(function (a, b) { return (get(a) - get(b)) * dir; });
    return arr;
  }

  return {
    weekKeyAt: weekKeyAt,
    nextResetAt: nextResetAt,
    weeksBetween: weeksBetween,
    fmtNum: fmtNum,
    fmtGold: fmtGold,
    eligibleDiffs: eligibleDiffs,
    autoDiff: autoDiff,
    planForChar: planForChar,
    goldOf: goldOf,
    planGold: planGold,
    planPotential: planPotential,
    gateCount: gateCount,
    allGatesDone: allGatesDone,
    toggleAllGates: toggleAllGates,
    topCharNames: topCharNames,
    planStatus: planStatus,
    totalGold: totalGold,
    sortChars: sortChars
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Core;

/* =======================================================================
 * 2. App
 * ===================================================================== */
(function () {
  if (typeof document === 'undefined') return;
  var root = document.getElementById('app');
  if (!root) return;

  var API_BASE = 'https://developer-lostark.game.onstove.com';
  var STORE_KEY = 'loa.dashboard.v1';
  var KST = 9 * 3600 * 1000;

  var state = {
    tab: 'roster',
    data: null,
    raids: null,
    week: '',
    sort: { key: 'lopec', dir: -1 },
    selChar: null,
    view: 'all',    // 레이드 탭 보기: 'all' = 전체 한눈에, 'detail' = 캐릭별 상세
    openAcc: {},
    apiKey: '',
    favorites: [],
    searching: false,
    result: null,
    status: null,
    lastQuery: '',
    settings: {},   // { nick: { raidId: {mode, memo, diff} } }
    clears: {}      // { nick: { raidId: {diff, gates:[]} } }  (현재 주차만)
  };

  /* ---------------- 저장소 ---------------- */
  function loadStore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return {};
      return JSON.parse(raw) || {};
    } catch (e) { return {}; }
  }

  var saveTimer = null;
  function saveStore() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({
          settings: state.settings,
          clears: state.clears,
          week: state.week,
          apiKey: state.apiKey,
          favorites: state.favorites,
          sort: state.sort,
          tab: state.tab,
          selChar: state.selChar,
          view: state.view
        }));
      } catch (e) { /* private mode */ }
    }, 150);
  }

  function initState() {
    var s = loadStore();
    state.settings = s.settings || {};
    state.apiKey = s.apiKey || '';
    state.favorites = Array.isArray(s.favorites) ? s.favorites : [];
    if (s.sort && s.sort.key) state.sort = s.sort;
    if (s.tab) state.tab = s.tab;
    if (s.selChar) state.selChar = s.selChar;
    if (s.view === 'detail' || s.view === 'all') state.view = s.view;

    state.week = Core.weekKeyAt(Date.now());
    // 주차가 바뀌면 클리어 체크만 초기화 (모드·메모는 settings 에 있어 그대로 보존)
    if (s.week !== state.week || !s.clears) state.clears = {};
    else state.clears = s.clears;
  }

  /* ---------------- 유틸 ---------------- */
  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function kstParts(ts) {
    var t = new Date(ts + KST);
    return {
      y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(),
      h: t.getUTCHours(), mi: t.getUTCMinutes(), wd: t.getUTCDay()
    };
  }

  function fmtDateTime(iso) {
    if (!iso) return '-';
    var t = Date.parse(iso);
    if (isNaN(t)) return '-';
    var p = kstParts(t);
    return p.m + '/' + p.d + ' ' + two(p.h) + ':' + two(p.mi);
  }

  function two(n) { return n < 10 ? '0' + n : String(n); }

  function remainText(ms) {
    if (ms <= 0) return '곧 초기화';
    var d = Math.floor(ms / 86400000);
    var h = Math.floor((ms % 86400000) / 3600000);
    var m = Math.floor((ms % 3600000) / 60000);
    if (d > 0) return d + '일 ' + h + '시간 후';
    if (h > 0) return h + '시간 ' + m + '분 후';
    return m + '분 후';
  }

  function weekLabel(key) {
    var p = key.split('-');
    return Number(p[1]) + '/' + Number(p[2]) + ' 주차';
  }

  function toast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 1900);
  }

  function setting(nick, raidId) {
    return (state.settings[nick] && state.settings[nick][raidId]) || {};
  }

  function setSetting(nick, raidId, patch) {
    state.settings[nick] = state.settings[nick] || {};
    state.settings[nick][raidId] = Object.assign({}, state.settings[nick][raidId] || {}, patch);
    saveStore();
  }

  function clearEntry(nick, raidId) {
    return (state.clears[nick] && state.clears[nick][raidId]) || null;
  }

  /** 해당 레이드·난이도의 관문 체크 배열을 통째로 저장 */
  function setClearGates(nick, raidId, diffId, gates) {
    state.clears[nick] = state.clears[nick] || {};
    var cur = state.clears[nick][raidId];
    if (!cur || cur.diff !== diffId) cur = { diff: diffId, gates: [] };
    cur.gates = (gates || []).slice();
    state.clears[nick][raidId] = cur;
    saveStore();
  }

  function setClear(nick, raidId, diffId, gateIndex) {
    var cur = clearEntry(nick, raidId);
    var gates = (cur && cur.diff === diffId ? (cur.gates || []) : []).slice();
    gates[gateIndex] = !gates[gateIndex];
    setClearGates(nick, raidId, diffId, gates);
  }

  function charByName(nick) {
    if (!state.data) return null;
    return state.data.characters.filter(function (c) { return c.nickname === nick; })[0] || null;
  }

  function planFor(nick) {
    var c = charByName(nick);
    if (!c || !state.raids) return [];
    return Core.planForChar(c, state.raids.raids,
      function (raidId) { return setting(nick, raidId); },
      function (raidId) { return clearEntry(nick, raidId); });
  }

  /* ---------------- 데이터 로드 ---------------- */
  function fetchJSON(path) {
    return fetch(path + '?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(path + ' ' + r.status);
      return r.json();
    });
  }

  function loadData(showToast) {
    var btn = document.getElementById('btnRefresh');
    if (btn) btn.classList.add('spin');
    return Promise.all([fetchJSON('./data.json'), fetchJSON('./raids.json')])
      .then(function (res) {
        state.data = res[0];
        state.raids = res[1];
        if (!state.selChar || !charByName(state.selChar)) {
          var best = Core.sortChars(state.data.characters, 'ilvl', -1);
          state.selChar = best.length ? best[0].nickname : null;
        }
        render();
        if (showToast) toast('데이터를 새로 불러왔어요');
      })
      .catch(function (err) {
        root.innerHTML = '<div class="wrap"><div class="card empty">데이터를 불러오지 못했어요.<br><b>' +
          esc(err.message) + '</b><br><br>GitHub Pages 주소로 열었는지 확인해 주세요.</div></div>';
      })
      .then(function () { if (btn) btn.classList.remove('spin'); });
  }

  /* ---------------- 직업 심볼 (인라인 SVG 배지) ---------------- */
  var CLASS_META = {
    // 전사
    '버서커': ['warrior', 'axe'],
    '디스트로이어': ['warrior', 'hammer'],
    '워로드': ['warrior', 'shield'],
    '홀리나이트': ['warrior', 'holybook'],
    '슬레이어': ['warrior', 'greatsword'],
    // 무도가
    '배틀마스터': ['fighter', 'flame'],
    '인파이터': ['fighter', 'fist'],
    '기공사': ['fighter', 'ki'],
    '창술사': ['fighter', 'spear'],
    '스트라이커': ['fighter', 'bolt'],
    '브레이커': ['fighter', 'gauntlet'],
    // 헌터
    '데빌헌터': ['hunter', 'rifle'],
    '블래스터': ['hunter', 'cannon'],
    '호크아이': ['hunter', 'bow'],
    '스카우터': ['hunter', 'drone'],
    '건슬링어': ['hunter', 'pistols'],
    // 마법사
    '바드': ['mage', 'harp'],
    '서머너': ['mage', 'summon'],
    '아르카나': ['mage', 'card'],
    '소서리스': ['mage', 'staff'],
    // 암살자
    '블레이드': ['assassin', 'twinblade'],
    '데모닉': ['assassin', 'claw'],
    '리퍼': ['assassin', 'scythe'],
    // 스페셜리스트
    '도화가': ['specialist', 'brush'],
    '기상술사': ['specialist', 'umbrella'],
    '차원술사': ['specialist', 'compass'],
    '발키리': ['specialist', 'wingedsword']
  };

  var FAM_LABEL = {
    warrior: '전사', fighter: '무도가', hunter: '헌터',
    mage: '마법사', assassin: '암살자', specialist: '스페셜리스트'
  };

  /* 24x24 뷰박스 · 선 위주 (stroke=currentColor) */
  var ICON_SVG = {
    // 전사
    axe: '<path d="M6.4 20.6 13.4 8.4"/><path d="M12.6 2.8 20.6 6 16.4 11.8 12 8.6z"/>',
    hammer: '<path d="M11.4 9.6 4.4 20.6"/><path d="M12.6 3 21 11.4 17 15.4 8.6 7z"/>',
    shield: '<path d="M12 3 5.6 5.6v5.1c0 4.2 2.8 7.6 6.4 8.8 3.6-1.2 6.4-4.6 6.4-8.8V5.6z"/><path d="M7.4 10.9h9.2"/>',
    holybook: '<rect x="5.4" y="4.4" width="13.2" height="15.2" rx="1.6"/><path d="M9 4.4v15.2"/><path d="M13.6 8.2v6.4"/><path d="M10.8 11.4h5.6"/>',
    greatsword: '<path d="M9.8 3.2h4.4v8.4H9.8z"/><path d="M6.8 11.6h10.4"/><path d="M12 11.6v4.2"/><path d="M10.1 18.8h3.8"/>',
    // 무도가
    flame: '<path d="M12 20.8c-3.7 0-6.3-2.4-6.3-5.4 0-2.2 1.3-3.2 1.3-5 0-1-.6-1.6-.6-2.6 0-1.6 1.3-2.8 3-2.8 1.1 0 1.9.5 2.5 1.3.6-.8 1.4-1.3 2.5-1.3 1.7 0 3 1.2 3 2.8 0 1-.6 1.6-.6 2.6 0 1.8 1.3 2.8 1.3 5 0 3-2.6 5.4-6.1 5.4z"/><path d="M12 17.2c-1.2 0-2-.8-2-1.9 0-1.1 1-1.7 2-3.3 1 1.6 2 2.2 2 3.3 0 1.1-.8 1.9-2 1.9z"/>',
    fist: '<rect x="5.4" y="9" width="13.2" height="9" rx="4.2"/><path d="M9.3 9V7.8a1.6 1.6 0 0 1 3.2 0V9"/><path d="M12.5 9V7.4a1.6 1.6 0 0 1 3.2 0V9"/>',
    ki: '<circle cx="12" cy="12" r="3.1"/><path d="M12 3.4v2.3M12 18.3v2.3M3.4 12h2.3M18.3 12h2.3M6.3 6.3l1.6 1.6M16.1 16.1l1.6 1.6M17.7 6.3l-1.6 1.6M7.9 16.1l-1.6 1.6"/>',
    spear: '<path d="M4 20.6 13.2 11.4"/><path d="M12.6 5.8 19.4 5.2 16.2 12 13.6 9.4z"/>',
    bolt: '<path d="M13.4 2.8 6.6 13.2h4.2L9.6 21.2 17.4 10.4h-4.3z"/>',
    gauntlet: '<path d="M6 8.4h8.6a3 3 0 0 1 3 3v3.4a5 5 0 0 1-5 5H9.6A3.6 3.6 0 0 1 6 16.2z"/><path d="M6 12.2h11.6"/><path d="M9.4 8.4V5.8"/>',
    // 헌터
    rifle: '<path d="M2.8 16.2h8.4l3.6-3.4"/><path d="M10.6 16.2 8.2 20.4"/><path d="M13.4 12.6 20.6 9"/><path d="M4.6 16.2v2.6"/>',
    cannon: '<rect x="3.4" y="9.6" width="11" height="5.4" rx="1.6"/><circle cx="17.4" cy="12.3" r="2.6"/><path d="M7 15v3.4"/><path d="M4.4 18.8h6.8"/>',
    bow: '<path d="M6.6 3.4c5.6 2 8 5.4 8 8.6s-2.4 6.6-8 8.6"/><path d="M6.6 3.4v17.2"/><path d="M9.4 12h10"/><path d="M16.6 9.2 19.4 12l-2.8 2.8"/>',
    drone: '<circle cx="8.8" cy="13.4" r="3.2"/><circle cx="17" cy="8.2" r="2"/><path d="M11 11.4 15 9.6"/><path d="M5.2 19.6h13.4"/><path d="M8.8 16.6v3"/>',
    pistols: '<path d="M3 6.4h8v2.6H3z"/><path d="M8.6 9 7.2 13H5.4l1.4-4"/><path d="M21 17.6h-8v-2.6h8z"/><path d="M15.4 15 16.8 11h1.8l-1.4 4"/>',
    // 마법사
    harp: '<path d="M5.4 3.4v10.8a6.6 6.6 0 0 0 13.2 0V3.4"/><path d="M9 4.2v10.1a3 3 0 0 0 6 0V4.2"/><path d="M12 4v14.6"/>',
    summon: '<circle cx="12" cy="12" r="8.2"/><path d="M12 5.4 18.2 16.4H5.8z"/>',
    card: '<rect x="7" y="4.6" width="8" height="11.6" rx="1.4" transform="rotate(-9 11 10.4)"/><rect x="8.8" y="7.6" width="8" height="11.6" rx="1.4" transform="rotate(9 12.8 13.4)"/><path d="M11.2 9.6v3M9.7 11.1h3"/>',
    staff: '<path d="M7.4 20.8 13.6 8.6"/><circle cx="15.8" cy="6" r="2.8"/><path d="M15.8 2.6v-.01"/>',
    // 암살자
    twinblade: '<path d="M4 4 14.6 14.6"/><path d="M20 4 9.4 14.6"/><path d="M7.4 18.6 10.6 15.4"/><path d="M16.6 18.6 13.4 15.4"/>',
    claw: '<path d="M5.6 18.6c2.8-1 4.2-3.6 4.2-7.4"/><path d="M10.6 19.4c2.9-1.4 4.4-4.2 4.4-8.2"/><path d="M15.7 18.6c2.9-1.2 4.3-4 4.3-7.8"/>',
    scythe: '<path d="M5.4 19.8 12.2 7.6"/><path d="M12.2 7.6c3.4-3.4 8-3 9.4.6-3.2-.4-6.2 1-8 3.4"/>',
    // 스페셜리스트
    brush: '<path d="M18.2 3.4 9.6 12"/><path d="M9.6 12 6.4 20.6 15 17.4z"/><path d="M9.2 15.8 6.6 16.8"/>',
    umbrella: '<path d="M2.8 12.4a9.2 9.2 0 0 1 18.4 0z"/><path d="M12 3.4v9"/><path d="M12 12.4v6a2.2 2.2 0 0 0 4.4 0"/>',
    compass: '<path d="M12 2.6 13.9 9.4 20.8 11.3 13.9 13.2 12 20 10.1 13.2 3.2 11.3 10.1 9.4z"/><circle cx="12" cy="11.3" r="1.4"/>',
    wingedsword: '<path d="M12 3.2v9.4"/><path d="M9.2 12.6h5.6"/><path d="M12 12.6v4.6"/><path d="M10.4 17.2h3.2"/><path d="M8 6.2C5.8 7.6 4.6 9.8 4.6 12.4"/><path d="M16 6.2c2.2 1.4 3.4 3.6 3.4 6.2"/>',
    // 기본
    sword: '<path d="M12 3.4v10"/><path d="M8.6 13.4h6.8"/><path d="M12 13.4v4"/><path d="M10.2 17.4h3.6"/>'
  };

  /** 직업 심볼 배지 (size: 'sm' | 생략 | 'lg') */
  function classBadge(cls, size) {
    var meta = (cls && CLASS_META[cls]) || null;
    var fam = meta ? meta[0] : '';
    var key = meta ? meta[1] : 'sword';
    var label = (cls ? cls : '직업') + (fam ? ' · ' + FAM_LABEL[fam] : '');
    return '<span class="cicon' + (size ? ' ' + size : '') + (fam ? ' fam-' + fam : '') + '"' +
      ' role="img" title="' + esc(label) + '" aria-label="' + esc(label) + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"' +
      ' stroke-linecap="round" stroke-linejoin="round">' + ICON_SVG[key] + '</svg></span>';
  }

  /* ---------------- 공통 조각 ---------------- */
  function topbar() {
    var updated = state.data && state.data.updated_at ? fmtDateTime(state.data.updated_at) : '-';
    var stale = '';
    if (state.data && state.data.updated_at) {
      var age = Date.now() - Date.parse(state.data.updated_at);
      if (age > 12 * 3600000) stale = ' · 갱신 지연';
    }
    return '' +
      '<header class="topbar">' +
        '<div class="logo">⚔</div>' +
        '<div class="grow"><h1>로아 원정대</h1>' +
          '<p class="sub">EeeJey · 아만 · 갱신 ' + esc(updated) + esc(stale) + '</p></div>' +
        '<button class="icon-btn" id="btnRefresh" data-act="refresh" aria-label="새로고침">↻</button>' +
      '</header>';
  }

  function tabbar() {
    var tabs = [['roster', '🛡', '원정대'], ['raid', '⚔', '레이드'], ['search', '🔎', '검색']];
    return '<nav class="tabbar">' + tabs.map(function (t) {
      return '<button data-act="tab" data-tab="' + t[0] + '" class="' + (state.tab === t[0] ? 'on' : '') + '">' +
        '<span class="ic">' + t[1] + '</span>' + t[2] + '</button>';
    }).join('') + '</nav>';
  }

  function goldBadges(tradable, bound, compact) {
    var out = '';
    if (tradable) out += '<span class="badge b-trade">유통 ' + Core.fmtGold(tradable) + '</span>';
    if (bound) out += '<span class="badge b-bind">귀속 ' + Core.fmtGold(bound) + '</span>';
    if (!tradable && !bound) out = '<span class="badge b-plain">골드 없음</span>';
    return out;
  }

  /* ---------------- 원정대 탭 ---------------- */
  function metricBlock(label, best, cur, cls, bestAt, stale) {
    // 표시 잡음(0.1% 미만, 1점 미만)은 '현재 = 최고' 로 본다
    var isLower = false;
    if (cur !== null && cur !== undefined && best !== null && best !== undefined) {
      var gap = Number(best) - Number(cur);
      isLower = gap > Math.max(1, Number(best) * 0.001);
    }
    var when = '';
    if (bestAt) {
      var t = Date.parse(bestAt);
      if (!isNaN(t)) {
        var p = kstParts(t);
        when = ' ' + p.m + '/' + p.d;
      }
    }
    var tag = stale
      ? '<span class="badge b-plain tag-stale">갱신 실패</span>'
      : '<span class="tag-best">최고' + when + '</span>';
    return '<div class="metric ' + cls + '">' +
      '<div class="k">' + label + ' ' + tag + '</div>' +
      '<div class="v">' + Core.fmtNum(best) + '</div>' +
      '<div class="cur">' + (isLower ? '현재 <b>' + Core.fmtNum(cur) + '</b>' : '현재 = 최고') + '</div>' +
      '</div>';
  }

  function accList(c) {
    var rows = (c.accessories || []).map(function (a) {
      var opts = (a.options || []).map(function (o) {
        var long = String(o).length > 46;
        return '<li class="' + (long ? 'long' : '') + '">' + esc(o) + '</li>';
      }).join('');
      return '<div class="acc-row"><div class="slot">' + esc(a.slot) + '</div>' +
        '<div class="body"><span class="grade">' + esc(a.grade || '') + '</span>' +
        (a.name ? '<span style="font-size:11.5px;color:#dbe6ff">' + esc(a.name) + '</span>' : '') +
        '<ul>' + opts + '</ul></div></div>';
    }).join('');
    return '<div class="acc-list">' + (rows || '<div class="empty">악세서리 정보 없음</div>') + '</div>';
  }

  function charCard(c, idx) {
    var rank = (c.rank && c.rank.overall) ? c.rank.overall : null;
    var pct = (c.rank && c.rank.overall_percent) ? c.rank.overall_percent : null;
    var open = !!state.openAcc[c.nickname];
    return '<div class="card char ' + (idx === 0 ? 'top1' : '') + '">' +
      '<div class="head">' +
        '<div class="rank">' + (idx + 1) + '</div>' +
        '<div class="who"><div class="name">' + classBadge(c.class, 'lg') + esc(c.nickname) + '</div>' +
          '<div class="meta">' + esc(c.server || '') + ' · ' + esc(c.class || '') +
          (rank ? ' · 전체 ' + Core.fmtGold(rank) + '위' + (pct ? ' (' + pct + '%)' : '') : '') +
          '</div></div>' +
        '<div class="ilvl">' + Core.fmtNum(c.item_level) + '</div>' +
      '</div>' +
      (c.engraving ? '<span class="engrave">' + esc(c.engraving) + '</span>' : '') +
      '<div class="metrics">' +
        metricBlock('로펙', c.best_lopec_score, c.current_lopec_score, 'lopec', c.best_lopec_score_at, c.stale) +
        metricBlock('전투력', c.best_combat_power, c.current_combat_power, 'cp', c.best_combat_power_at, c.stale) +
      '</div>' +
      '<button class="acc-toggle" data-act="acc" data-char="' + esc(c.nickname) + '">' +
        '악세서리 ' + (c.accessories || []).length + '종 ' + (open ? '접기 ▴' : '보기 ▾') + '</button>' +
      (open ? accList(c) : '') +
      '</div>';
  }

  function renderRoster() {
    var chars = Core.sortChars(state.data.characters, state.sort.key, state.sort.dir);
    var n = chars.length;
    var sumLopec = chars.reduce(function (a, c) { return a + (Number(c.best_lopec_score) || 0); }, 0);
    var bestLopec = Math.max.apply(null, chars.map(function (c) { return Number(c.best_lopec_score) || 0; }));
    var bestCp = Math.max.apply(null, chars.map(function (c) { return Number(c.best_combat_power) || 0; }));

    var sortBtn = function (key, label) {
      var on = state.sort.key === key;
      return '<button data-act="sort" data-key="' + key + '" class="' + (on ? 'on' : '') + '">' +
        label + (on ? '<span class="ar">' + (state.sort.dir < 0 ? '▼' : '▲') + '</span>' : '') + '</button>';
    };

    return topbar() +
      '<div class="wrap">' +
        '<div class="summary">' +
          '<div class="box"><div class="k">캐릭터</div><div class="v">' + n + '<small>명</small></div></div>' +
          '<div class="box"><div class="k">로펙 최고</div><div class="v">' + Core.fmtNum(bestLopec) + '</div></div>' +
          '<div class="box violet"><div class="k">로펙 합계 (최고치)</div><div class="v">' + Core.fmtNum(sumLopec) + '</div></div>' +
          '<div class="box"><div class="k">전투력 최고</div><div class="v">' + Core.fmtNum(bestCp) + '</div></div>' +
        '</div>' +
        '<div class="sortbar">' +
          sortBtn('ilvl', '템렙순') + sortBtn('lopec', '로펙순') + sortBtn('cp', '전투력순') +
        '</div>' +
        chars.map(charCard).join('') +
        '<div class="note">· <b>로펙·전투력</b>은 역대 최고 기록(High Water Mark)을 크게, 옆 날짜는 ' +
          '그 기록을 처음 확인한 날입니다. 현재 값이 더 낮으면 작게 병기하고, 최고치는 자동 갱신 때 내려가지 않습니다.<br>' +
          '· 악세서리는 로펙 캐릭터 페이지에서 읽은 값입니다.</div>' +
      '</div>' + tabbar();
  }

  /* ---------------- 레이드 탭 ---------------- */
  function charStrip() {
    var chars = Core.sortChars(state.data.characters, 'ilvl', -1);
    return '<div class="charstrip">' + chars.map(function (c) {
      var p = Core.gateCount(planFor(c.nickname));
      var cls = p.all === 0 ? 'none' : (p.done >= p.all ? '' : 'part');
      var mark = p.all === 0 ? '' : (p.done >= p.all ? '●' : (p.done > 0 ? '◐' : '○'));
      return '<button data-act="selchar" data-char="' + esc(c.nickname) + '" class="' +
        (state.selChar === c.nickname ? 'on' : '') + '">' + classBadge(c.class, 'sm') + esc(c.nickname) +
        '<span class="dot ' + cls + '">' + mark + '</span></button>';
    }).join('') + '</div>';
  }

  function gateRow(nick, entry, g, i, cleared) {
    var total = g.tradable + g.bound;
    var cls = g.tradable && g.bound ? 'mixed' : (g.bound ? 'bind' : 'trade');
    var color = g.bound && !g.tradable ? 'color:var(--violet)' : (g.tradable && !g.bound ? 'color:var(--gold)' : '');
    return '<button class="gate ' + (cleared ? 'on' : '') + '" data-act="gate" ' +
      'data-char="' + esc(nick) + '" data-raid="' + esc(entry.raid.id) + '" ' +
      'data-diff="' + esc(entry.diff.id) + '" data-gate="' + i + '">' +
      '<span class="box">✓</span>' +
      '<span class="n">' + (i + 1) + '관문</span>' +
      '<span class="g" style="' + color + '">' + Core.fmtGold(total) +
      (g.bound && g.tradable ? ' <span style="font-size:9.5px;opacity:.8">(귀속' + Core.fmtGold(g.bound) + ')</span>' : '') +
      '</span></button>';
  }

  function raidCard(nick, entry) {
    var r = entry.raid, d = entry.diff;
    var cl = clearEntry(nick, r.id);
    var sameDiff = cl && cl.diff === d.id;
    var gates = sameDiff ? (cl.gates || []) : [];
    var doneAll = d.gates.every(function (_, i) { return gates[i]; });
    var earned = Core.goldOf({ diff: d, gates: gates });
    var st = setting(nick, r.id);
    var ilvl = Number(charByName(nick).item_level) || 0;
    var elig = Core.eligibleDiffs(r, ilvl);
    var auto = Core.autoDiff(r, ilvl, st.mode || '공팟');

    var diffOpts = elig.map(function (x) {
      var sel = (!st.diff && auto && x.id === auto.id) || st.diff === x.id;
      return '<option value="' + esc(x.id) + '"' + (sel ? ' selected' : '') + '>' +
        esc(x.label) + ' · ' + Core.fmtGold(x.total) + 'G</option>';
    }).join('');

    var mode = st.mode || '공팟';
    var seg = ['공팟', '고정', '솔로'].map(function (m) {
      return '<button data-act="mode" data-char="' + esc(nick) + '" data-raid="' + esc(r.id) + '" ' +
        'data-mode="' + m + '" class="' + (mode === m ? 'on' : '') + '">' + m + '</button>';
    }).join('');

    return '<div class="card raid ' + (doneAll ? 'done' : '') + '">' +
      '<div class="r-top">' +
        '<span class="r-name">' + esc(r.short) + '</span>' +
        '<span class="badge b-plain">' + esc(d.label) + '</span>' +
        '<span class="r-gold">' + Core.fmtGold(d.total) + 'G</span>' +
      '</div>' +
      '<div class="r-sub">입장 ' + d.entry + ' · ' + d.party + '인 · ' + goldBadges(d.tradable, d.bound) +
        (earned.total ? ' <span class="badge b-mint">획득 ' + Core.fmtGold(earned.total) + '</span>' : '') +
      '</div>' +
      '<div class="gates">' + d.gates.map(function (g, i) {
        return gateRow(nick, entry, g, i, !!gates[i]);
      }).join('') + '</div>' +
      '<div class="controls"><div class="seg">' + seg + '</div>' +
        '<select class="diff-sel" data-act="diff" data-char="' + esc(nick) + '" data-raid="' + esc(r.id) + '">' +
        diffOpts + '</select></div>' +
      '<input class="memo" data-act="memo" data-char="' + esc(nick) + '" data-raid="' + esc(r.id) + '" ' +
        'value="' + esc(st.memo || '') + '" placeholder="메모 (예: 목요일 9시 고정공대)">' +
      '</div>';
  }

  /** 상단 보기 전환: 전체 한눈에 / 캐릭별 상세 */
  function viewSeg() {
    var v = state.view === 'detail' ? 'detail' : 'all';
    var btn = function (id, label) {
      return '<button data-act="view" data-view="' + id + '" class="' + (v === id ? 'on' : '') + '">' +
        label + '</button>';
    };
    return '<div class="seg viewseg">' + btn('all', '전체 한눈에') + btn('detail', '캐릭별 상세') + '</div>';
  }

  /** 유통/귀속/혼합 색점 */
  function goldDot(d) {
    var cls = (d.tradable && d.bound) ? 'mixed' : (d.bound ? 'bind' : (d.tradable ? 'trade' : 'none'));
    return '<i class="ov-dot ' + cls + '"></i>';
  }

  /** 전체 한눈에 — 레이드 1칩 (짧은 이름 · 관문 진행 · 난이도 · 모드)
   *  버튼 자체가 원터치 완료 토글: 미완료/부분완료 → 전부 완료, 전부 완료 → 전부 해제
   */
  function ovChip(nick, entry) {
    var d = entry.diff;
    var gateAll = (d.gates || []).length;
    var on = (entry.gates || []).slice(0, gateAll).filter(Boolean).length;
    var doneAll = Core.allGatesDone(entry.gates, gateAll);
    var mode = entry.mode && entry.mode !== '공팟' ? entry.mode : '';
    var dLabel = String(d.label || '').replace('나이트메어', '나메');
    var title = entry.raid.short + ' ' + d.label + (doneAll ? ' · 완료 (누르면 전체 해제)' : ' · 누르면 전부 완료');
    return '<button type="button" class="ov-chip' + (doneAll ? ' done' : '') + '" data-act="ovtoggle" ' +
      'data-char="' + esc(nick) + '" data-raid="' + esc(entry.raid.id) + '" data-diff="' + esc(d.id) + '" ' +
      'aria-pressed="' + (doneAll ? 'true' : 'false') + '" aria-label="' + esc(title) + '" title="' + esc(title) + '">' +
      '<span class="t">' + goldDot(d) + esc(entry.raid.short) + '</span>' +
      '<span class="b"><b>' + (doneAll ? '✓ 완료' : on + '/' + gateAll) + '</b>' +
        '<span class="d">' + esc(dLabel) + '</span>' +
        (mode ? '<em class="m">' + esc(mode) + '</em>' : '') +
      '</span></button>';
  }

  /** 전체 한눈에 — 캐릭 1행 (헤더를 탭하면 그 캐릭의 캐릭별 상세로, 칩은 각자 토글) */
  function ovRow(c, idx, isTop, plan, st) {
    var prog, progCls = '';
    if (st.totalRaids === 0) { prog = '레이드 없음'; }
    else if (st.clearedRaids >= st.totalRaids) { prog = '완료 ✓'; progCls = ' done'; }
    else { prog = st.clearedRaids + '/' + st.totalRaids + ' 완료'; progCls = st.done > 0 ? ' part' : ''; }
    var chips = plan.map(function (e) { return ovChip(c.nickname, e); }).join('') ||
      '<span class="ov-chip none"><span class="t">입장 가능한 레이드 없음</span></span>';
    return '<div class="ov-row' + (isTop ? ' top6' : '') + '">' +
      '<button type="button" class="ov-top" data-act="openchar" data-char="' + esc(c.nickname) + '" ' +
        'aria-label="' + esc(c.nickname) + ' 캐릭별 상세 보기">' +
        '<span class="ov-rank' + (isTop ? ' gold' : '') + '">' + (idx + 1) + '</span>' +
        '<span class="ov-nm">' + classBadge(c.class, 'sm') + esc(c.nickname) + '</span>' +
        '<span class="ov-meta">' + esc(c.class || '') + ' · ' + Core.fmtNum(c.item_level) + '</span>' +
        '<span class="ov-prog' + progCls + '">' + prog + '</span>' +
        '<span class="ov-go" aria-hidden="true">상세 ›</span>' +
      '</button>' +
      '<div class="ov-chips">' + chips + '</div>' +
      '<div class="ov-gold">' +
        '<span class="r">남은 <b>' + Core.fmtGold(st.remain.total) + '</b>G</span>' +
        '<span class="e">획득 <b>' + Core.fmtGold(st.earned.total) + '</b>G</span>' +
        '<span class="d">유통 ' + Core.fmtGold(st.potential.tradable) + ' · 귀속 ' +
          Core.fmtGold(st.potential.bound) + '</span>' +
      '</div>' +
    '</div>';
  }

  /** 전체 한눈에 보기 본문 — 15캐릭을 한 줄씩 */
  function raidOverview() {
    var chars = Core.sortChars(state.data.characters, 'ilvl', -1);
    var top6 = Core.topCharNames(chars, 6);
    var acc = { cleared: 0, raids: 0, done: 0, gates: 0 };
    var rows = chars.map(function (c, i) {
      var plan = planFor(c.nickname);
      var st = Core.planStatus(plan);
      acc.cleared += st.clearedRaids; acc.raids += st.totalRaids;
      acc.done += st.done; acc.gates += st.all;
      var row = ovRow(c, i, !!top6[c.nickname], plan, st);
      if (i === 5 && chars.length > 6) {
        row += '<div class="ov-sep">상위 6캐릭 · 주간 골드 대상 / 나머지 ' + (chars.length - 6) + '캐릭</div>';
      }
      return row;
    }).join('');

    return '<div class="ov-cap"><b>' + chars.length + '캐릭</b> 한눈에' +
        '<span>레이드 <b>' + acc.cleared + '/' + acc.raids + '</b></span>' +
        '<span>관문 <b>' + acc.done + '/' + acc.gates + '</b></span></div>' +
      '<div class="ov-legend"><i class="ov-dot trade"></i>유통 <i class="ov-dot bind"></i>귀속' +
        ' <em class="m">고정</em> <em class="m">솔로</em>' +
        '<span class="hint">칩 = 완료 토글 · 닉네임 = 상세</span></div>' +
      rows;
  }

  /** 캐릭별 상세 보기 본문 (기존 화면 그대로) */
  function raidDetail() {
    if (!state.selChar || !charByName(state.selChar)) {
      return '<div class="empty">캐릭터를 선택해 주세요.</div>';
    }
    var c = charByName(state.selChar);
    var plan = planFor(state.selChar);
    var p = Core.gateCount(plan);
    var pct = p.all ? Math.round(p.done / p.all * 100) : 0;

    return charStrip() +
        '<div class="card">' +
          '<div class="raid-head">' +
            '<div class="nm">' + esc(c.nickname) + '</div>' +
            '<div class="meta">' + esc(c.class || '') + ' · ' + Core.fmtNum(c.item_level) + '</div>' +
            '<div class="grow"></div>' +
            '<span class="badge b-mint">' + p.done + '/' + p.all + ' 관문</span>' +
          '</div>' +
          '<div class="progress-line"><i style="width:' + pct + '%"></i></div>' +
          '<div class="r-sub" style="margin-top:7px">로펙 ' + Core.fmtNum(c.best_lopec_score) +
            ' · 전투력 ' + Core.fmtNum(c.best_combat_power) + '</div>' +
        '</div>' +
        plan.map(function (e) { return raidCard(state.selChar, e); }).join('') +
        '<div class="note">· 캐릭터당 <b>주 3회</b>, 원정대 <b>6캐릭터</b>까지만 골드를 받습니다(게임 규칙).<br>' +
          '· 아이템 레벨에 맞춰 골드가 큰 상위 3종을 자동 매칭했습니다. 난이도는 직접 바꿀 수 있어요.<br>' +
          '· 관문 수·구간 배분이 공개되지 않은 레이드는 총액을 비율로 배분한 참고값입니다(합계는 공개 총액과 일치).</div>';
  }

  function renderRaid() {
    var totals = Core.totalGold(state.data.characters, state.raids.raids, setting, clearEntry);
    var next = Core.nextResetAt(Date.now());

    var box = function (cls, label, pot, earn, unit) {
      return '<div class="box ' + cls + '"><div class="k">' + label + '</div>' +
        '<div class="v">' + Core.fmtGold(pot) + '<small>' + (unit || 'G') + '</small></div>' +
        '<div class="s">획득 ' + Core.fmtGold(earn) + 'G</div></div>';
    };

    var body = (state.view === 'detail') ? raidDetail() : raidOverview();

    return topbar() +
      '<div class="wrap">' +
        '<div class="summary">' +
          box('gold', '주간 유통 골드', totals.potential.tradable, totals.earned.tradable) +
          box('violet', '주간 귀속 골드', totals.potential.bound, totals.earned.bound) +
          box('', '계획 합계 (15캐릭)', totals.potential.total, totals.earned.total) +
          box('', '상위 6캐릭', totals.top6.potential.total, totals.top6.earned.total) +
        '</div>' +
        viewSeg() +
        '<div class="note" style="margin-top:-2px">· <b>' + weekLabel(state.week) + '</b> · 다음 초기화 수요일 06:00 (' +
          remainText(next - Date.now()) + ')<br>' +
          '· 체크한 관문의 골드를 <b>획득</b>으로 합산합니다. 모드·메모·난이도는 초기화와 무관하게 보존됩니다.</div>' +
        body +
      '</div>' + tabbar();
  }

  /* ---------------- 검색 & 즐겨찾기 탭 ---------------- */
  function lopecUrl(n) { return 'https://lopec.kr/character/specPoint/' + encodeURIComponent(n); }
  function loawaUrl(n) { return 'https://loawa.com/char/' + encodeURIComponent(n); }

  function stripHtml(s) {
    return String(s || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(div|p|span|li|tr)>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  /** 툴팁 문자열 → 읽을 만한 한 줄들 (JSON 키·따옴표·중괄호 노출 차단) */
  function cleanLines(text) {
    return String(text || '')
      .split('\n')
      .map(function (s) { return s.replace(/\s+/g, ' ').trim(); })
      .filter(function (s) {
        if (!s) return false;
        if (/Element_\d+/.test(s)) return false;                    // JSON 키 원문
        if (/^["'\{\}\[\],:]+$/.test(s)) return false;              // 기호만 있는 줄
        if (/^["']?\w+["']?\s*:/.test(s) && /[\{\[]/.test(s)) return false; // {"type": …}
        if (/^<\/?[a-z]/i.test(s)) return false;                   // 남은 태그
        return true;
      });
  }

  /** 로스트아크 Open API 장비 Tooltip(JSON 문자열 또는 HTML) → 연마·팔찌·기본 효과 줄만 */
  function tooltipOptions(raw) {
    var out = [], fallback = [];
    try {
      var obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) {
          var v = obj[k];
          if (!v || typeof v !== 'object') return;
          if (v.type === 'ItemPartBox' && v.value) {
            var title = stripHtml(v.value.Element_000 || '').trim();
            var lines = cleanLines(stripHtml(v.value.Element_001 || ''));
            var isEffect = /연마 효과|팔찌 효과|각성 효과|전투 특성/.test(title);
            var isBase = /기본 효과|세공 단계|어빌리티|스톤/.test(title);
            if (isEffect || isBase) {
              var dst = isEffect ? out : fallback;
              lines.forEach(function (l) {
                if (/^(아이템 레벨|품질|거래|분해|획득 시|장착 시)/.test(l)) return;
                if (dst.indexOf(l) < 0) dst.push(l);
              });
            }
          } else if (v.type === 'IndentStringGroup' && v.value && v.value.Element_000 && v.value.Element_000.contentStr) {
            var cs = v.value.Element_000.contentStr;
            Object.keys(cs).forEach(function (ck) {
              var c = cs[ck] && cs[ck].contentStr;
              if (!c) return;
              cleanLines(stripHtml(c)).forEach(function (l) {
                if (out.indexOf(l) < 0) out.push(l);
              });
            });
          }
        });
      }
    } catch (e) { out = []; fallback = []; }
    var merged = [];
    fallback.concat(out).forEach(function (l) { if (merged.indexOf(l) < 0) merged.push(l); });
    if (merged.length) return merged.slice(0, 6);

    // JSON 이 아니거나 못 읽은 경우: 태그만 걷어낸 텍스트에서 숫자 있는 줄만
    var res = [];
    cleanLines(stripHtml(raw)).forEach(function (l) {
      if (res.length >= 6) return;
      if (/^(아이템 레벨|품질|거래|분해|획득 시|장착 시|티어|제작|고대|유물|전설|영웅|희귀|일반)\b/.test(l)) return;
      if (!/[0-9]/.test(l)) return;
      if (res.indexOf(l) >= 0) return;
      res.push(l);
    });
    return res;
  }

  function toNum(v) {
    if (v === null || v === undefined) return null;
    var n = Number(String(v).replace(/,/g, ''));
    return isNaN(n) ? null : n;
  }

  function parseArmory(j) {
    var p = j.ArmoryProfile || {};
    var eq = (j.ArmoryEquipment || []).filter(function (e) {
      return ['목걸이', '귀걸이', '반지', '팔찌', '어빌리티 스톤'].indexOf(e.Type) >= 0;
    });
    var slots = { '목걸이': '목걸이', '귀걸이': '귀걸이', '반지': '반지', '팔찌': '팔찌', '어빌리티 스톤': '스톤' };
    var count = {};
    var accessories = eq.map(function (e) {
      count[e.Type] = (count[e.Type] || 0) + 1;
      var label = slots[e.Type] + (['귀걸이', '반지'].indexOf(e.Type) >= 0 ? count[e.Type] : '');
      return {
        slot: label,
        grade: e.Grade || '',
        name: e.Name || '',
        options: tooltipOptions(e.Tooltip)
      };
    });
    return {
      nickname: p.CharacterName || '',
      server: p.ServerName || '',
      class: p.CharacterClassName || '',
      engraving: '',
      item_level: toNum(p.ItemAvgLevel),
      character_level: toNum(p.CharacterLevel),
      expedition_level: toNum(p.ExpeditionLevel),
      guild: p.GuildName || '',
      title: p.Title || '',
      current_combat_power: toNum(p.CombatPower),
      accessories: accessories,
      source: 'lostark-api'
    };
  }

  async function lookup(name) {
    state.result = null;
    state.status = null;
    if (!state.apiKey) {
      state.status = { kind: 'err', msg: 'API 키를 먼저 저장해 주세요. (아래 입력창)' };
      render(); return;
    }
    if (!name) {
      state.status = { kind: 'err', msg: '닉네임을 입력해 주세요.' };
      render(); return;
    }
    state.searching = true;
    state.status = { kind: 'dim', msg: '조회 중…' };
    render();
    try {
      var res = await fetch(API_BASE + '/armories/characters/' + encodeURIComponent(name), {
        headers: { authorization: 'bearer ' + state.apiKey }
      });
      if (!res.ok) {
        var msg = res.status === 401 || res.status === 403
          ? 'API 키가 올바르지 않거나 만료됐어요. developer-lostark.game.onstove.com 에서 키를 확인해 주세요.'
          : res.status === 404
            ? '그 닉네임의 캐릭터를 찾지 못했어요. (서버·닉네임 확인)'
            : res.status === 429
              ? '요청 한도를 넘었어요. 잠시 뒤 다시 시도해 주세요.'
              : '조회 실패 (' + res.status + ')';
        state.status = { kind: 'err', msg: msg };
        state.searching = false;
        render(); return;
      }
      var j = await res.json();
      var parsed = parseArmory(j);
      if (!parsed.nickname) {
        state.status = { kind: 'err', msg: '응답 형식이 예상과 달라요. API 키/닉네임을 확인하거나 아래 로펙 링크를 이용해 주세요.' };
        state.searching = false;
        render(); return;
      }
      var sib = [];
      try {
        var r2 = await fetch(API_BASE + '/characters/' + encodeURIComponent(name) + '/siblings', {
          headers: { authorization: 'bearer ' + state.apiKey }
        });
        if (r2.ok) sib = await r2.json() || [];
      } catch (e) { sib = []; }
      parsed.siblings = (Array.isArray(sib) ? sib : []).map(function (s) {
        return {
          nickname: s.CharacterName,
          class: s.CharacterClassName,
          ilvl: toNum(s.ItemAvgLevel),
          server: s.ServerName
        };
      });
      state.result = parsed;
      state.status = { kind: 'ok', msg: '조회 완료 · 원정대 ' + (parsed.siblings.length || 1) + '캐릭터' };
    } catch (err) {
      state.status = {
        kind: 'err',
        msg: '브라우저에서 API 호출이 막혔거나 네트워크 오류예요. 아래 로펙·로아와 버튼으로 바로 확인할 수 있어요.'
      };
    }
    state.searching = false;
    render();
  }

  function resultCard(r) {
    var fav = state.favorites.filter(function (f) { return f.nickname === r.nickname; })[0];
    var sib = (r.siblings || []).map(function (s) {
      return '<div class="acc-row"><div class="slot">' + esc(s.class) + '</div>' +
        '<div class="body"><span style="font-size:12px;color:#dbe6ff">' + classBadge(s.class, 'sm') + esc(s.nickname) + '</span>' +
        '<span style="font-size:11px;color:var(--dim)"> · ' + Core.fmtNum(s.ilvl) + '</span></div></div>';
    }).join('');

    return '<div class="card">' +
      '<div class="res-head"><div class="nm">' + classBadge(r.class) + esc(r.nickname) + '</div>' +
        '<button class="st" data-act="fav" data-nick="' + esc(r.nickname) + '" aria-label="즐겨찾기">' +
        (fav ? '★' : '☆') + '</button></div>' +
      '<div class="r-sub">' + esc(r.server) + ' · ' + esc(r.class) +
        (r.expedition_level ? ' · 원정대 Lv.' + r.expedition_level : '') +
        (r.guild ? ' · ' + esc(r.guild) : '') + '</div>' +
      '<div class="metrics">' +
        '<div class="metric cp"><div class="k">인게임 전투력</div><div class="v">' +
          Core.fmtNum(r.current_combat_power) + '</div></div>' +
        '<div class="metric"><div class="k">아이템 레벨</div><div class="v">' +
          Core.fmtNum(r.item_level) + '</div></div>' +
      '</div>' +
      (r.accessories && r.accessories.length ? accList(r) : '') +
      (sib ? '<div class="acc-list"><div class="note" style="padding:0 0 4px">원정대 캐릭터</div>' + sib + '</div>' : '') +
      '<div class="btn-row">' +
        '<a class="btn-ghost" href="' + lopecUrl(r.nickname) + '" target="_blank" rel="noopener">로펙 열기</a>' +
        '<a class="btn-ghost" href="' + loawaUrl(r.nickname) + '" target="_blank" rel="noopener">로아와 열기</a>' +
      '</div>' +
    '</div>';
  }

  function renderSearch() {
    var keySet = !!state.apiKey;
    var keyMask = state.apiKey ? '••••••••' + state.apiKey.slice(-4) : '';
    var st = state.status;
    var favs = state.favorites.slice().sort(function (a, b) {
      return (b.added_at || '').localeCompare(a.added_at || '');
    });

    return topbar() +
      '<div class="wrap">' +
        '<div class="sec-title">캐릭터 검색 <span class="hint">로스트아크 Open API</span></div>' +
        '<div class="card">' +
          '<div class="searchbox">' +
            '<input id="q" type="search" placeholder="닉네임 입력" autocomplete="off" ' +
              'autocapitalize="off" spellcheck="false">' +
            '<button class="btn-primary" data-act="lookup">조회</button>' +
          '</div>' +
          (st ? '<div class="status ' + st.kind + '">' + esc(st.msg) + '</div>' : '') +
          '<div class="btn-row">' +
            '<button class="btn-ghost" data-act="link-lopec">로펙에서 바로 열기</button>' +
            '<button class="btn-ghost" data-act="link-loawa">로아와에서 열기</button>' +
          '</div>' +
          '<div class="keyline">' +
            '<input id="apikey" type="password" autocomplete="off" spellcheck="false" ' +
              'placeholder="' + (keySet ? '저장됨 ' + esc(keyMask) + ' · 새 키 입력' : '로스트아크 Open API 키') + '">' +
            '<button class="btn-ghost" data-act="savekey">저장</button>' +
            (keySet ? '<button class="btn-ghost" data-act="delkey">삭제</button>' : '') +
          '</div>' +
          '<div class="status dim">키는 이 브라우저(localStorage)에만 저장되고 공개 저장소로 전송되지 않습니다. ' +
            'developer-lostark.game.onstove.com 에서 본인 키를 발급받아 붙여 넣으세요.</div>' +
        '</div>' +
        (state.result ? resultCard(state.result) : '') +
        '<div class="sec-title">즐겨찾기 <span class="hint">' + favs.length + '명</span></div>' +
        '<div class="card">' +
          (favs.length ? favs.map(function (f) {
            return '<div class="fav">' +
              '<div class="nm"><b>' + esc(f.nickname) + '</b>' +
                '<span>' + esc(f.server || '') + (f.class ? ' · ' + esc(f.class) : '') +
                (f.item_level ? ' · ' + Core.fmtNum(f.item_level) : '') + '</span></div>' +
              '<button class="btn-ghost" data-act="fav-view" data-nick="' + esc(f.nickname) + '">보기</button>' +
              '<a class="btn-ghost" href="' + lopecUrl(f.nickname) + '" target="_blank" rel="noopener">로펙</a>' +
              '<button class="st" data-act="fav-del" data-nick="' + esc(f.nickname) + '" aria-label="삭제">★</button>' +
            '</div>';
          }).join('') : '<div class="empty">검색한 캐릭터를 ★ 로 저장해 두면<br>여기서 바로 다시 볼 수 있어요.</div>') +
        '</div>' +
        '<div class="note">· 조회에는 본인 API 키가 필요합니다. 키가 없어도 <b>로펙 열기</b> 버튼으로 같은 정보를 볼 수 있어요.</div>' +
      '</div>' + tabbar();
  }

  /* ---------------- 주차 롤오버 ---------------- */
  function checkWeekRollover() {
    var wk = Core.weekKeyAt(Date.now());
    if (wk !== state.week) {
      state.week = wk;
      state.clears = {};   // 클리어 체크만 초기화 (settings 는 보존)
      saveStore();
      return true;
    }
    return false;
  }

  /* ---------------- 렌더 ---------------- */
  function render() {
    if (!state.data || !state.raids) return;
    checkWeekRollover();
    var html;
    if (state.tab === 'raid') html = renderRaid();
    else if (state.tab === 'search') html = renderSearch();
    else html = renderRoster();
    root.innerHTML = html;

    // 검색어/키 입력값 복원 (렌더로 사라지므로)
    if (state.tab === 'search') {
      var q = document.getElementById('q');
      if (q && state.lastQuery) q.value = state.lastQuery;
    }
  }

  /* ---------------- 이벤트 ---------------- */
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');

    if (act === 'tab') {
      state.tab = el.getAttribute('data-tab');
      saveStore();
      render();
      window.scrollTo(0, 0);
      return;
    }
    if (act === 'refresh') { loadData(true); return; }

    if (act === 'sort') {
      var k = el.getAttribute('data-key');
      if (state.sort.key === k) state.sort.dir = -state.sort.dir;
      else { state.sort.key = k; state.sort.dir = -1; }
      saveStore(); render(); return;
    }

    if (act === 'acc') {
      var nick = el.getAttribute('data-char');
      state.openAcc[nick] = !state.openAcc[nick];
      render(); return;
    }

    if (act === 'view') {
      state.view = el.getAttribute('data-view') === 'detail' ? 'detail' : 'all';
      saveStore(); render(); window.scrollTo(0, 0); return;
    }

    if (act === 'openchar') {
      state.selChar = el.getAttribute('data-char');
      state.view = 'detail';
      saveStore(); render(); window.scrollTo(0, 0); return;
    }

    if (act === 'selchar') {
      state.selChar = el.getAttribute('data-char');
      saveStore(); render(); return;
    }

    // 전체 한눈에 레이드 칩 = 원터치 전부 완료 토글 (행 헤더 클릭과 분리)
    if (act === 'ovtoggle') {
      if (ev.stopPropagation) ev.stopPropagation();
      var oNick = el.getAttribute('data-char');
      var oRaid = el.getAttribute('data-raid');
      var oDiff = el.getAttribute('data-diff');
      var oPlan = planFor(oNick);
      var oEntry = oPlan.filter(function (x) { return x.raid.id === oRaid; })[0];
      if (!oEntry) return;
      if (oEntry.diff.id !== oDiff) {
        // 난이도·모드가 바뀌어 칩이 그린 뒤 상태가 달라졌으면 바로 다시 누르게 안내
        toast('난이도가 바뀌었어요. 한 번 더 눌러 주세요');
        render();
        return;
      }
      var oGateAll = (oEntry.diff.gates || []).length;
      var oWasDone = Core.allGatesDone(oEntry.gates, oGateAll);
      setClearGates(oNick, oRaid, oDiff, Core.toggleAllGates(oEntry.gates, oGateAll));
      render();
      toast((oWasDone ? '완료 해제 · ' : '전부 완료 · ') + oEntry.raid.short);
      return;
    }

    if (act === 'gate') {
      var gNick = el.getAttribute('data-char');
      var gRaid = el.getAttribute('data-raid');
      var gDiff = el.getAttribute('data-diff');
      var gi = parseInt(el.getAttribute('data-gate'), 10);
      setClear(gNick, gRaid, gDiff, gi);
      render(); return;
    }

    if (act === 'mode') {
      var mNick = el.getAttribute('data-char');
      var mRaid = el.getAttribute('data-raid');
      var mode = el.getAttribute('data-mode');
      // 솔로로 바꾸면 자동 난이도(싱글)를 다시 계산하도록 diff 초기화
      setSetting(mNick, mRaid, { mode: mode, diff: null });
      render(); return;
    }

    if (act === 'savekey') {
      var inp = document.getElementById('apikey');
      var v = inp ? inp.value.trim() : '';
      if (!v) { state.status = { kind: 'err', msg: '키를 입력해 주세요.' }; render(); return; }
      state.apiKey = v;
      state.status = { kind: 'ok', msg: '키를 저장했어요. 이제 닉네임으로 조회할 수 있습니다.' };
      saveStore(); render(); return;
    }

    if (act === 'delkey') {
      state.apiKey = '';
      state.status = { kind: 'dim', msg: '키를 삭제했어요.' };
      saveStore(); render(); return;
    }

    if (act === 'lookup') {
      var q = document.getElementById('q');
      state.lastQuery = q ? q.value.trim() : '';
      lookup(state.lastQuery); return;
    }

    if (act === 'link-lopec' || act === 'link-loawa') {
      var q2 = document.getElementById('q');
      var name = (q2 && q2.value.trim()) || (state.result && state.result.nickname) || '';
      if (!name) { toast('닉네임을 먼저 입력해 주세요'); return; }
      window.open(act === 'link-lopec' ? lopecUrl(name) : loawaUrl(name), '_blank', 'noopener');
      return;
    }

    if (act === 'fav') {
      var fn = el.getAttribute('data-nick');
      var r = state.result;
      if (!r || r.nickname !== fn) return;
      var idx = state.favorites.map(function (f) { return f.nickname; }).indexOf(fn);
      if (idx >= 0) {
        state.favorites.splice(idx, 1);
        toast('즐겨찾기에서 뺐어요');
      } else {
        state.favorites.push({
          nickname: r.nickname, server: r.server, class: r.class,
          item_level: r.item_level, current_combat_power: r.current_combat_power,
          added_at: new Date().toISOString(), snapshot: r
        });
        toast('즐겨찾기에 저장했어요');
      }
      saveStore(); render(); return;
    }

    if (act === 'fav-view') {
      var vn = el.getAttribute('data-nick');
      var f = state.favorites.filter(function (x) { return x.nickname === vn; })[0];
      if (!f) return;
      state.result = f.snapshot || { nickname: f.nickname, server: f.server, class: f.class, item_level: f.item_level, current_combat_power: f.current_combat_power, accessories: [] };
      state.status = { kind: 'dim', msg: '저장된 정보예요. 최신 값은 다시 조회하거나 로펙에서 확인하세요.' };
      render();
      window.scrollTo(0, 260);
      return;
    }

    if (act === 'fav-del') {
      var dn = el.getAttribute('data-nick');
      state.favorites = state.favorites.filter(function (f) { return f.nickname !== dn; });
      saveStore(); render(); return;
    }
  });

  // 메모 입력 (즉시 상태 반영 → 렌더/저장은 디바운스)
  document.addEventListener('input', function (ev) {
    var el = ev.target;
    if (el && el.getAttribute && el.getAttribute('data-act') === 'memo') {
      var nick = el.getAttribute('data-char');
      var raidId = el.getAttribute('data-raid');
      setSetting(nick, raidId, { memo: el.value });
    }
  });

  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (el && el.getAttribute && el.getAttribute('data-act') === 'diff') {
      var nick = el.getAttribute('data-char');
      var raidId = el.getAttribute('data-raid');
      setSetting(nick, raidId, { diff: el.value });
      render();
    }
  });

  // 엔터로 검색 (캐릭 헤더·칩은 실제 <button> 이라 기본 동작이 처리)
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && ev.target && ev.target.id === 'q') {
      ev.preventDefault();
      state.lastQuery = ev.target.value.trim();
      lookup(state.lastQuery);
    }
  });

  /* ---------------- 시작 ---------------- */
  initState();
  loadData(false);

  // 앱을 켜 둔 채 초기화 시각(수 06:00)을 넘기면 체크만 리셋
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && checkWeekRollover()) render();
  });

  window.LOA = state; // 디버그용
})();
