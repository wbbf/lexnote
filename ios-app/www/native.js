/* 렉스노트 아이폰·아이패드 앱 — 웹앱(app.js)과 아이폰 기능 사이의 다리
 * app.js보다 먼저 불린다(build_www.py가 index.html에 넣음). 앱 안(Capacitor)에서만 움직이고, 브라우저에서는 아무것도 안 한다.
 *  1) 중계 주소: app.js의 '/v1/…' 요청을 https://lexnote.co.kr/m/v1/… 로 보낸다(아이폰 쪽 네트워크로 — CORS 없음, lexnote.co.kr만).
 *  2) Face ID·Touch ID: app.js가 쓰는 WebAuthn PRF 자리를 아이폰 키체인(생체 인증으로 잠근 비밀 값)으로 바꿔 끼운다.
 *     비밀 값 32바이트는 기기 밖으로 나가지 않고, app.js는 그 값으로 이 기기 열쇠를 한 번 더 감싼다(웹판과 같은 방식).
 *  3) 공유: 비용 안내 그림·글을 아이폰 공유 창(카카오톡 등)으로.
 *  4) 기일·기한 알림: 받은 요약본으로 이 기기 안에서만 알림을 예약한다(서버로 아무것도 안 감). 잠금 화면에는 건수만.
 *  5) 둘러보기(심사용): 등록 번호 DEMO-2026 → 앱 안의 가상 사무소 자료(demo.json)를 진짜와 같은 암호 방식으로 보여 준다.
 */
'use strict';
(() => {
const Cap = window.Capacitor;
if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;

const RELAY = 'https://lexnote.co.kr/m';
const DEMO_CODE = 'DEMO2026';
const S = crypto.subtle, enc = new TextEncoder();
const AAD = enc.encode('lexnote snapshot v1');
const call = (method, opts) => Cap.nativePromise('LexNative', method, opts || {});

const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
// 아이폰(JavaScriptCore)은 함수 인자가 6만여 개를 넘으면 멈추므로 큰 자료(둘러보기 요약본)도 조각으로 나눠 바꾼다
const b64u = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 못 함 */ } };
const pad2 = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const nowStamp = () => { const d = new Date(); return `${isoDay(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

// 홈 화면 앱처럼(웹판의 '홈 화면에 추가' 안내가 나오지 않게)
try { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); } catch (e) { /* 무시 */ }
document.documentElement.classList.add('native-ios');

// ---------------------------------------------------------------- 1) 중계
const webFetch = window.fetch.bind(window);
function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj || {}), { status, headers: { 'Content-Type': 'application/json' } });
}
window.fetch = async (resource, options) => {
  const raw = typeof resource === 'string' ? resource : '';
  // app.js는 API_BASE(앱 안에서는 '/' 또는 '') + '/v1/…' 로 부른다 → 주소 앞부분과 상관없이 '/v1/…'만 떼어 중계로
  const at = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? -1 : raw.indexOf('/v1/');
  if (at < 0) return webFetch(resource, options);
  const url = raw.slice(at);
  const o = options || {};
  const headers = {};
  new Headers(o.headers || {}).forEach((v, k) => { headers[k] = v; });
  const method = (o.method || 'GET').toUpperCase();
  const body = typeof o.body === 'string' ? o.body : undefined;
  const auth = headers.authorization || '';
  if (auth.startsWith('Bearer demo.') || (url === '/v1/pair/join' && isDemoJoin(body))) {
    return demoRelay(method, url, body ? JSON.parse(body) : null);
  }
  let r;
  try {
    r = await call('http', { url: RELAY + url, method, headers, body });
  } catch (e) {
    throw new TypeError('network: ' + ((e && e.message) || e));      // app.js는 연결 실패로 본다
  }
  const empty = [204, 205, 304].includes(r.status);
  return new Response(empty ? null : (r.body || ''), { status: r.status, headers: { 'Content-Type': 'application/json' } });
};

// ---------------------------------------------------------------- 2) Face ID·Touch ID(WebAuthn PRF 자리)
function notAllowed(msg) { return new DOMException(msg || '취소했습니다', 'NotAllowedError'); }
function bioError(e) {
  const code = e && (e.code || e.errorCode);
  if (code === 'CANCEL') return notAllowed();
  if (code === 'DENIED') return new Error('렉스노트에 Face ID가 허용되어 있지 않습니다. 아이폰 설정 › 렉스노트 › Face ID를 켜 주세요');
  if (code === 'NOBIO') return new Error('이 아이폰에 Face ID·Touch ID가 켜져 있지 않습니다. 아이폰 설정에서 먼저 켜 주세요');
  if (code === 'NOTFOUND') return new Error('Face ID 열쇠가 없어졌습니다(Face ID를 새로 등록했을 수 있음). 설정에서 껐다가 다시 켜 주세요');
  return new Error((e && e.message) || String(e));
}
async function prfOf(secretB64u, salt) {
  const key = await S.importKey('raw', unb64u(secretB64u), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return S.sign('HMAC', key, salt);
}
const credentials = {
  async create(opts) {
    const pk = (opts && opts.publicKey) || {};
    const salt = pk.extensions && pk.extensions.prf && pk.extensions.prf.eval && pk.extensions.prf.eval.first;
    const id = rand(16), secret = b64u(rand(32));
    try { await call('bioSave', { id: b64u(id), secret, reason: '렉스노트 잠금을 Face ID로 엽니다' }); } catch (e) { throw bioError(e); }
    const first = salt ? await prfOf(secret, salt) : null;
    return { rawId: id.buffer, id: b64u(id), type: 'public-key',
      getClientExtensionResults: () => ({ prf: { enabled: true, results: first ? { first } : undefined } }) };
  },
  async get(opts) {
    const pk = (opts && opts.publicKey) || {};
    const c = (pk.allowCredentials || [])[0];
    const salt = pk.extensions && pk.extensions.prf && pk.extensions.prf.eval && pk.extensions.prf.eval.first;
    if (!c || !salt) throw notAllowed('열쇠 정보가 없습니다');
    let r;
    try { r = await call('bioLoad', { id: b64u(c.id), reason: '렉스노트 잠금 열기' }); } catch (e) { throw bioError(e); }
    const first = await prfOf(r.secret, salt);
    return { rawId: c.id, type: 'public-key', getClientExtensionResults: () => ({ prf: { enabled: true, results: { first } } }) };
  },
};
try {
  Object.defineProperty(navigator, 'credentials', { value: credentials, configurable: true });
  window.PublicKeyCredential = window.PublicKeyCredential || function PublicKeyCredential() {};
} catch (e) { /* 그러면 잠금 번호만 */ }

// ---------------------------------------------------------------- 3) 공유
function readFile(f) {
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsArrayBuffer(f); });
}
navigator.canShare = (d) => !!(d && ((d.files && d.files.length) || d.text || d.url));
navigator.share = async (d) => {
  const opts = {};
  if (d && d.files && d.files.length) {
    const f = d.files[0];
    opts.data = b64(await readFile(f)); opts.name = f.name || 'lexnote.jpg'; opts.mime = f.type || '';
  }
  if (d && (d.text || d.url)) opts.text = [d.text, d.url].filter(Boolean).join('\n');
  const r = await call('share', opts);
  if (!r || !r.completed) throw new DOMException('취소', 'AbortError');
};

// ---------------------------------------------------------------- 4) 기일·기한 알림(이 기기 안에서만)
const NOTE_KEY = 'lexnote_notify';            // 'on' | 'off' | null(아직 안 물음)
const notifyOn = () => lsGet(NOTE_KEY) === 'on';
let lastData = null;
async function schedule(data) {
  if (!notifyOn()) return call('notifySchedule', { items: [] }).catch(() => {});
  const byDay = {};
  for (const h of (data && data.hearings) || []) {
    const day = (h.at || '').slice(0, 10);
    if (day.length === 10) byDay[day] = (byDay[day] || 0) + 1;
  }
  const items = [], now = Date.now();
  for (const day of Object.keys(byDay).sort()) {
    const n = byDay[day];
    const [y, m, d] = day.split('-').map(Number);
    const eve = new Date(y, m - 1, d - 1, 18, 0).getTime(), morn = new Date(y, m - 1, d, 8, 0).getTime();
    if (eve > now) items.push({ id: `lex.${day}.eve`, at: eve, title: '렉스노트', body: `내일 기일·기한 ${n}건이 있습니다` });
    if (morn > now) items.push({ id: `lex.${day}.morn`, at: morn, title: '렉스노트', body: `오늘 기일·기한 ${n}건이 있습니다` });
  }
  return call('notifySchedule', { items: items.slice(0, 60) }).catch(() => {});
}
async function setNotify(on) {
  if (on) {
    const r = await call('notifyPermission').catch(() => ({ granted: false }));
    if (!r.granted) { lsSet(NOTE_KEY, 'off'); return false; }
  }
  lsSet(NOTE_KEY, on ? 'on' : 'off');
  await schedule(lastData);
  return true;
}

// app.js가 부르는 곳(있을 때만): 요약본을 연 뒤 · 설정 화면
window.LexNative = {
  onData(data) { lastData = data; schedule(data); },
  onWipe() {                                   // 등록이 풀리거나 자료를 지우면: 예약한 알림·Face ID 열쇠도 지운다
    lastData = null;
    call('notifySchedule', { items: [] }).catch(() => {});
    call('bioClear').catch(() => {});
  },
  settings(b, h) {
    const on = notifyOn();
    const box = h('div', 'box', '기일·기한 알림: 기일 전날 저녁 6시와 당일 아침 8시에 "내일 기일 2건"처럼 건수만 알려 드립니다. ',
      '사건 이름·의뢰인은 잠금 화면에 나오지 않고, 알림은 이 아이폰 안에서만 만듭니다(서버로 가는 것 없음).');
    const btn = h('button', 'btn sub', on ? '기일 알림 끄기' : '기일 알림 켜기');
    const msg = h('div', 'small', '');
    btn.onclick = async () => {
      btn.disabled = true;
      const ok = await setNotify(!notifyOn());
      btn.disabled = false;
      btn.textContent = notifyOn() ? '기일 알림 끄기' : '기일 알림 켜기';
      msg.textContent = ok ? '' : '알림이 꺼져 있습니다. 아이폰 설정 › 렉스노트 › 알림에서 허용해 주세요.';
    };
    b.append(box, h('div', 'btns', btn), msg);
  },
};

// ---------------------------------------------------------------- 5) 둘러보기(심사·체험용 가상 사무소)
function isDemoJoin(body) {
  try { return String(JSON.parse(body).code || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === DEMO_CODE; } catch (e) { return false; }
}
let demoSrc = null;
async function demoFile() {
  if (!demoSrc) demoSrc = await (await webFetch('demo.json', { cache: 'no-store' })).json();
  return demoSrc;
}
function shiftDates(x, days) {                 // 만든 날 → 오늘로 날짜를 민다(남은 날 수 dd는 그대로 맞음)
  if (typeof x === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/s.exec(x);
    if (!m) return x;
    const d = new Date(+m[1], +m[2] - 1, +m[3] + days);
    return isoDay(d) + m[4];
  }
  if (Array.isArray(x)) return x.map(v => shiftDates(v, days));
  if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x)) o[k] = shiftDates(x[k], days); return o; }
  return x;
}
async function demoKeys() {
  let k = lsGet('lexnote_demo');
  if (!k) {
    const sign = await S.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const dh = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    k = { sign: await S.exportKey('jwk', sign.privateKey), signPub: b64u(await S.exportKey('raw', sign.publicKey)),
      dhPub: b64u(await S.exportKey('raw', dh.publicKey)) };
    lsSet('lexnote_demo', k);
  }
  return k;
}
async function demoSeal(plain, dev) {
  const k = await demoKeys();
  const version = Math.floor(Date.now() / 1000), made = nowStamp();
  const cek = rand(32), nonce = rand(12);
  const ck = await S.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = b64u(await S.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: AAD }, ck, enc.encode(JSON.stringify(plain))));
  const eph = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const devPub = await S.importKey('raw', unb64u(dev.pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await S.deriveBits({ name: 'ECDH', public: devPub }, eph.privateKey, 256);
  const hk = await S.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const kek = await S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(dev.id), info: enc.encode('lexnote wrap v1') },
    hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const n = rand(12);
  const w = b64u(await S.encrypt({ name: 'AES-GCM', iv: n, additionalData: AAD }, kek, cek));
  const nb = b64u(nonce);
  const ctHash = hex(await S.digest('SHA-256', enc.encode(ct)));
  const sk = await S.importKey('jwk', k.sign, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = b64u(await S.sign({ name: 'ECDSA', hash: 'SHA-256' }, sk, enc.encode(`lexnote-snap|${version}|${made}|${nb}|${ctHash}`)));
  return { version, made, nonce: nb, ct, sig, wrapped: { epk: b64u(await S.exportKey('raw', eph.publicKey)), n: b64u(n), w } };
}
async function demoRelay(method, path, body) {
  const dev = lsGet('lexnote_demo_dev');
  if (path === '/v1/pair/join' && method === 'POST') {
    const k = await demoKeys();
    const d = { id: 'demo-' + b64u(rand(9)), token: 'demo.' + b64u(rand(24)), pub: body.pub, name: body.name || '휴대폰', joined: Date.now() };
    lsSet('lexnote_demo_dev', d);
    return jsonResponse(200, { device_id: d.id, token: d.token, office_id: 'demo', pc_pub: k.signPub });
  }
  if (!dev) return jsonResponse(401, { error: 'token' });
  if (path === '/v1/me') return jsonResponse(200, { device_id: dev.id, name: dev.name, state: Date.now() - dev.joined > 2500 ? 'active' : 'pending' });
  if (path === '/v1/snapshot') {
    const src = await demoFile(), k = await demoKeys();
    const [y, m, d] = src.made.split('-').map(Number);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const days = Math.round((t - new Date(y, m - 1, d)) / 86400000);
    const plain = Object.assign(shiftDates(src.data, days), { made: nowStamp(), pc_dh: k.dhPub, applied: [] });
    return jsonResponse(200, await demoSeal(plain, dev));
  }
  if (path === '/v1/inbox') return jsonResponse(200, { ok: true });     // 둘러보기: 보낸 것은 이 기기에만 'PC 반영 대기'로 남음
  if (path === '/v1/quote') {
    const src = await demoFile();
    if (body && !body.detail) {
      const q = src.quotes[`${body.eid}|${Number(body.amount) || 0}|${body.kind || ''}`];
      if (q) return jsonResponse(200, q);
    }
    const list = (src.amounts || []).map(a => (a >= 100000000 ? `${a / 100000000}억` : `${a / 10000000}천만`)).join('·');
    return jsonResponse(400, { error: `둘러보기 자료에서는 예시 금액(${list} 원)만 계산합니다. 사무실 PC와 연결하면 모든 금액을 PC 비용산출과 같게 계산합니다.` });
  }
  return jsonResponse(404, { error: 'demo' });
}
})();
