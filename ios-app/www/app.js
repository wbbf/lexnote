/* 렉스노트 휴대폰 보조 앱 (1단계: 보기)
 * - 사건 db를 열지 않는다. 사무실 PC가 암호화한 요약본을 중계에서 받아, 잠금을 풀었을 때만 메모리에서 푼다.
 * - 이 휴대폰의 비밀 열쇠(ECDH P-256)는 잠금 번호 6자리로 감싸(PBKDF2 → AES-GCM) IndexedDB에 둔다.
 * - 짝: ledger_mobile.py (wrap_key, seal_snapshot, sas). 계산을 바꾸면 양쪽을 같이 바꾼다.
 */
'use strict';
(() => {
const S = crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
const PBKDF2_ITER = 310000, MAX_TRIES = 10, IDLE_MS = 5 * 60 * 1000;
const WRAP_INFO = 'lexnote wrap v1', AAD = enc.encode('lexnote snapshot v1');
const $app = document.getElementById('app');

// ---------------------------------------------------------------- 작은 도구
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const won = (n) => (n || 0).toLocaleString('ko-KR');
function h(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const WD = ['일', '월', '화', '수', '목', '금', '토'];
function dayLabel(iso) {           // '2026-11-20' → '11월 20일 (금)', 오늘·내일 표시
  const d = new Date(iso.slice(0, 10) + 'T00:00:00');
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((d - t) / 86400000);
  const base = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
  return diff === 0 ? '오늘 · ' + base : diff === 1 ? '내일 · ' + base : base;
}
const shortDay = (iso) => iso ? `${+iso.slice(5, 7)}월 ${+iso.slice(8, 10)}일` : '';

// ---------------------------------------------------------------- 저장소(IndexedDB, 키-값 하나)
let _db;
function idb() {
  if (_db) return _db;
  _db = new Promise((ok, no) => {
    const r = indexedDB.open('lexnote', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  return _db;
}
async function kv(op, key, val) {
  const db = await idb();
  return new Promise((ok, no) => {
    const tx = db.transaction('kv', op === 'get' ? 'readonly' : 'readwrite');
    const st = tx.objectStore('kv');
    const r = op === 'get' ? st.get(key) : op === 'del' ? st.delete(key) : op === 'clear' ? st.clear() : st.put(val, key);
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}

// ---------------------------------------------------------------- 중계
// 중계 바로 아래(/app/)면 '', 인터넷 중계(https://lexnote.co.kr/m/app/)면 '/m' — 같은 웹앱 파일로 둘 다
const API_BASE = location.pathname.replace(/\/app(\/.*)?$/, '');
async function api(method, path, body, token) {
  const r = await fetch(API_BASE + path, {
    method, cache: 'no-store', credentials: 'omit',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {}; try { j = await r.json(); } catch (e) { /* 빈 응답 */ }
  if (!r.ok) { const e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
  return j;
}

// ---------------------------------------------------------------- 암호
async function sas(code, pcPub, devPub) {
  const d = await S.digest('SHA-256', enc.encode(`lexnote-sas|${code}|${pcPub}|${devPub}`));
  const v = new DataView(d).getUint32(0) % 1000000;
  return String(v).padStart(6, '0');
}
async function pinKey(pin, salt) {
  const base = await S.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return S.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']);
}
async function verifySnapshot(snap, pcPub) {
  const key = await S.importKey('raw', unb64u(pcPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ctHash = hex(await S.digest('SHA-256', enc.encode(snap.ct)));
  const msg = enc.encode(`lexnote-snap|${snap.version}|${snap.made}|${snap.nonce}|${ctHash}`);
  return S.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(snap.sig), msg);
}
async function openSnapshot(snap, priv, deviceId) {
  const w = snap.wrapped;
  const epk = await S.importKey('raw', unb64u(w.epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await S.deriveBits({ name: 'ECDH', public: epk }, priv, 256);
  const hk = await S.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const kek = await S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(deviceId), info: enc.encode(WRAP_INFO) },
    hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const cek = await S.decrypt({ name: 'AES-GCM', iv: unb64u(w.n), additionalData: AAD }, kek, unb64u(w.w));
  const k = await S.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = await S.decrypt({ name: 'AES-GCM', iv: unb64u(snap.nonce), additionalData: AAD }, k, unb64u(snap.ct));
  return JSON.parse(dec.decode(plain));
}

// ---------------------------------------------------------------- 상태
const st = { pendingCount: 0, wide: false, reg: null, priv: null, data: null, snapMade: '', online: null, tab: 'cases', filter: 'all', q: '',
  detail: null, lastActive: Date.now(), msg: '' };

async function wipe(reason) {
  if (window.LexNative && window.LexNative.onWipe) window.LexNative.onWipe();   // 아이폰 앱: 예약한 기일 알림·Face ID 열쇠도 지움
  await kv('clear');
  Object.assign(st, { reg: null, priv: null, data: null, detail: null });
  st.msg = reason || '';
  render();
}

// ---------------------------------------------------------------- 화면: 등록
function viewRegister() {
  const b = h('div', 'body');
  b.append(h('h1', null, '휴대폰 등록'), h('div', 'sub', '처음 한 번만 합니다'));
  if (!window.isSecureContext || !S) {
    b.append(h('div', 'banner err', '보안 연결(HTTPS)이 아니어서 암호 기능을 쓸 수 없습니다. 사무소 인증서를 설치하고 신뢰를 켰는지 확인하세요.'));
    $app.replaceChildren(b); return;
  }
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!standalone && /iPhone|iPad/.test(navigator.userAgent)) {
    b.append(h('div', 'box', '먼저 아래 [공유] 단추 › [홈 화면에 추가]를 누르고, 홈 화면에 생긴 렉스노트 아이콘으로 여세요. ',
      '아이폰은 사파리와 홈 화면 앱의 저장소가 따로라, 등록은 홈 화면 앱에서 해야 합니다.'));
  }
  b.append(h('div', null, '1. 사무실 PC 렉스노트 › 설정 › 휴대폰 연결에서 [휴대폰 등록]을 누르면 등록 번호 8자리가 나옵니다.'));
  const code = h('input', 'input'); code.placeholder = 'ABCD-EFGH'; code.autocomplete = 'off'; code.inputMode = 'text';
  const name = h('input', 'input name'); name.placeholder = '이 휴대폰 이름 (예: 김사무장 아이폰)'; name.maxLength = 30;
  const err = h('div', 'err', st.msg || ''); st.msg = '';
  const go = h('button', 'btn', '등록 번호 보내기');
  go.onclick = async () => {
    err.textContent = '';
    const c = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length !== 8) { err.textContent = '등록 번호 8자리를 넣으세요.'; return; }
    go.disabled = true;
    try {
      const kp = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const pub = b64u(await S.exportKey('raw', kp.publicKey));
      const r = await api('POST', '/v1/pair/join', { code: c, name: name.value.trim() || '휴대폰', pub });
      const num = await sas(c, r.pc_pub, pub);
      st.pending = { kp, pub, code: c, deviceId: r.device_id, token: r.token, office: r.office_id, pcPub: r.pc_pub, num };
      viewConfirm();
    } catch (e) {
      err.textContent = e.status === 403 ? '번호가 맞지 않거나 10분이 지났습니다. PC에서 다시 [휴대폰 등록]을 누르세요.'
        : e.status === 429 ? '번호를 여러 번 틀렸습니다. 10분 뒤에 다시 하세요.' : '중계에 연결하지 못했습니다: ' + e.message;
      go.disabled = false;
    }
  };
  b.append(code, name, go, err,
    h('div', 'small', '휴대폰을 잃어버리면 PC에서 [해제]만 누르면 됩니다. 이 앱에는 주민번호·주소·첨부 파일이 오지 않습니다.'));
  $app.replaceChildren(b);
}

function viewConfirm() {
  const p = st.pending;
  const b = h('div', 'body');
  b.append(h('h1', null, '숫자 확인'), h('div', null, '2. 두 화면의 숫자가 같은지 보세요. 같으면 PC에서 [맞음]을 누릅니다.'));
  b.append(h('div', 'box', h('div', 'code', p.num.slice(0, 3) + ' ' + p.num.slice(3)), h('div', 'small', 'PC 화면의 숫자와 같아야 합니다')));
  const info = h('div', 'small', 'PC에서 [맞음]을 기다리는 중…');
  b.append(info);
  $app.replaceChildren(b);
  const poll = async () => {
    try {
      const me = await api('GET', '/v1/me', null, p.token);
      if (me.state === 'active') return viewSetPin();
    } catch (e) {
      if (e.status === 401) { info.textContent = 'PC에서 [아니요]를 눌렀거나 등록이 취소됐습니다.'; st.pending = null; setTimeout(viewRegister, 2500); return; }
    }
    setTimeout(poll, 2000);
  };
  poll();
}

function viewSetPin(first) {
  const b = h('div', 'center');
  b.append(h('div', 'brand', '렉스노트'), h('div', null, first ? '한 번 더 넣으세요' : '3. 잠금 번호 6자리를 정하세요'));
  pinPad(b, async (pin) => {
    if (!first) return viewSetPin(pin);
    if (pin !== first) { st.msg = '두 번 넣은 번호가 다릅니다.'; return viewSetPin(); }
    const p = st.pending;
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const wk = await pinKey(pin, salt);
    const wrapped = await S.wrapKey('pkcs8', p.kp.privateKey, wk, { name: 'AES-GCM', iv });
    const reg = { deviceId: p.deviceId, token: p.token, office: p.office, pcPub: p.pcPub,
      salt: b64u(salt), iv: b64u(iv), wrapped: b64u(wrapped), tries: 0, lastVersion: 0, registered: new Date().toISOString() };
    await kv('put', 'reg', reg);
    st.reg = reg; st.pending = null;
    st.priv = await S.unwrapKey('pkcs8', wrapped, wk, { name: 'AES-GCM', iv }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    await refresh(); render();
  });
  $app.replaceChildren(b);
}


// ---------------------------------------------------------------- 지문·얼굴 잠금(WebAuthn PRF)
// 기기의 지문·얼굴 인증으로 얻은 비밀 값(PRF)으로 이 기기 열쇠를 한 번 더 감싸 둔다. 잠금 번호 6자리는 그대로 함께 쓴다.
// WebAuthn은 주소가 도메인이어야 한다(IP 주소인 시험용 중계에서는 안 됨 — 실제 서버로 옮기면 켜짐).
const bioOk = () => !!(window.PublicKeyCredential && navigator.credentials) && !/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname);
// 1.0.691 아이폰: 지문·얼굴 창은 누른 그 순간에 바로 불러야 뜬다(사이에 잠금 번호 확인·암호 계산이 끼면 '허용 안 됨').
// 그래서 켜기는 ① 잠금 번호 → ② [Face ID·지문 등록] 누름 = create ③ (등록 때 열쇠를 안 주는 기기면) [한 번 더 확인] 누름 = get
function bioCreate(salt) {
  const prf = { eval: { first: salt } };
  return navigator.credentials.create({ publicKey: {
    rp: { name: '렉스노트', id: location.hostname }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: st.reg.deviceId, displayName: '렉스노트 잠금' },
    challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
    extensions: { prf } } }).then(cred => {
    const r = cred.getClientExtensionResults().prf;
    if (!r || (!r.enabled && !(r.results && r.results.first))) throw new Error('이 기기(또는 iOS 판)는 지문·얼굴 열쇠(PRF)를 지원하지 않습니다. iOS 18 이상이 필요합니다');
    return { id: cred.rawId, secret: r.results && r.results.first ? r.results.first : null };
  });
}
function bioErr(e) {
  if (e && e.name === 'NotAllowedError') return '취소했거나 시간이 지났습니다. 다시 눌러 주세요';
  if (e && e.name === 'InvalidStateError') return '이 기기에 이미 등록된 열쇠가 있습니다. 끄고 다시 켜 주세요';
  return (e && e.message) || String(e);
}
async function bioSecret(credId, salt, create) {
  const prf = { eval: { first: salt } };
  if (create) {
    const cred = await navigator.credentials.create({ publicKey: {
      rp: { name: '렉스노트', id: location.hostname }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: st.reg.deviceId, displayName: '렉스노트 잠금' },
      challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      extensions: { prf } } });
    const r = cred.getClientExtensionResults().prf;
    if (!r || !r.enabled) throw new Error('이 기기는 지문·얼굴 열쇠(PRF)를 지원하지 않습니다');
    const again = await bioSecret(cred.rawId, salt, false);
    return { id: cred.rawId, secret: again.secret };
  }
  const a = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)),
    allowCredentials: [{ type: 'public-key', id: credId }], userVerification: 'required', rpId: location.hostname, extensions: { prf } } });
  const r = a.getClientExtensionResults().prf;
  if (!r || !r.results || !r.results.first) throw new Error('지문·얼굴 열쇠를 받지 못했습니다');
  return { id: credId, secret: r.results.first };
}
async function bioKey(secret) {
  const base = await S.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('lexnote bio'), info: enc.encode('wrap device key') },
    base, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']);
}
async function bioUnlock() {
  const b = st.reg.bio;
  const { secret } = await bioSecret(unb64u(b.id), unb64u(b.salt), false);
  st.priv = await S.unwrapKey('pkcs8', unb64u(b.wrapped), await bioKey(secret), { name: 'AES-GCM', iv: unb64u(b.iv) },
    { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  st.lastActive = Date.now();
  await loadCached(); render(); refresh().then(render);
}

// 지문·얼굴 잠금 켜기 화면(설정에서): 잠금 번호 → [Face ID·지문 등록] → (필요하면) [한 번 더 확인]
function viewBioSetup() {
  const r = st.reg;
  const b = h('div', 'center bio-setup');
  const back = h('button', 'btn sub', '취소'); back.onclick = () => render();
  b.append(h('div', 'brand', '지문·얼굴 잠금'), h('div', null, '먼저 잠금 번호 6자리'));
  pinPad(b, async (pin, shake, err) => {
    let priv;
    try {
      const wk = await pinKey(pin, unb64u(r.salt));
      priv = await S.unwrapKey('pkcs8', unb64u(r.wrapped), wk, { name: 'AES-GCM', iv: unb64u(r.iv) },
        { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    } catch (e) { err.textContent = '번호가 다릅니다'; shake(); return; }
    step2(priv);
  });
  b.append(back);
  $app.replaceChildren(b);

  async function finish(priv, id, salt, secret) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const w = await S.wrapKey('pkcs8', priv, await bioKey(secret), { name: 'AES-GCM', iv });
    r.bio = { id: b64u(id), salt: b64u(salt), iv: b64u(iv), wrapped: b64u(w) };
    await kv('put', 'reg', r);
    toast('지문·얼굴 잠금을 켰습니다'); render();
  }
  function step2(priv) {
    const c = h('div', 'center bio-setup');
    const msg = h('div', 'err', '');
    const go = h('button', 'btn', 'Face ID·지문 등록');
    const salt = crypto.getRandomValues(new Uint8Array(32));
    go.onclick = () => {                       // 누른 순간 바로 부른다(await 앞에 아무것도 두지 않음)
      bioCreate(salt).then(res => res.secret ? finish(priv, res.id, salt, res.secret) : step3(priv, res.id, salt))
        .catch(e => { msg.textContent = '켜지 못했습니다: ' + bioErr(e); });
    };
    const cancel = h('button', 'btn sub', '취소'); cancel.onclick = () => render();
    c.append(h('div', 'brand', '지문·얼굴 잠금'), h('div', null, '아래 단추를 누르면 Face ID(또는 지문) 창이 뜹니다.'), go, msg, cancel);
    $app.replaceChildren(c);
  }
  function step3(priv, id, salt) {
    const c = h('div', 'center bio-setup');
    const msg = h('div', 'err', '');
    const go = h('button', 'btn', '한 번 더 확인');
    go.onclick = () => {
      bioSecret(id, salt, false).then(x => finish(priv, id, salt, x.secret))
        .catch(e => { msg.textContent = '켜지 못했습니다: ' + bioErr(e); });
    };
    const cancel = h('button', 'btn sub', '취소'); cancel.onclick = () => render();
    c.append(h('div', 'brand', '지문·얼굴 잠금'), h('div', null, '등록했습니다. 열쇠를 받으려면 한 번 더 확인해 주세요.'), go, msg, cancel);
    $app.replaceChildren(c);
  }
}

// ---------------------------------------------------------------- 화면: 잠금
function pinPad(parent, done) {
  let pin = '';
  const dots = h('div', 'dots'); for (let i = 0; i < 6; i++) dots.append(h('div', 'dot'));
  const err = h('div', 'err', st.msg || ''); st.msg = '';
  const draw = () => [...dots.children].forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const pad = h('div', 'pad');
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']) {
    const btn = h('button', 'key' + (k === '' ? ' blank' : k === '⌫' ? ' fn' : ''), k);
    btn.type = 'button';
    if (k === '') btn.disabled = true;
    btn.onclick = async () => {
      if (k === '⌫') pin = pin.slice(0, -1);
      else if (pin.length < 6) pin += k;
      draw();
      if (pin.length === 6) { const v = pin; pin = ''; await done(v, () => { draw(); dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake'); }, err); draw(); }
    };
    pad.append(btn);
  }
  parent.append(dots, err, pad);
}

function viewLock() {
  const b = h('div', 'center');
  b.append(h('div', 'brand', '렉스노트'), h('div', null, '잠금 번호 6자리'));
  pinPad(b, async (pin, shake, err) => {
    const r = st.reg;
    try {
      const wk = await pinKey(pin, unb64u(r.salt));
      st.priv = await S.unwrapKey('pkcs8', unb64u(r.wrapped), wk, { name: 'AES-GCM', iv: unb64u(r.iv) },
        { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      r.tries = 0; await kv('put', 'reg', r);
      st.lastActive = Date.now();
      await loadCached(); render(); refresh().then(render);
    } catch (e) {
      r.tries = (r.tries || 0) + 1; await kv('put', 'reg', r);
      if (r.tries >= MAX_TRIES) return wipe('잠금 번호를 10번 틀려 이 휴대폰의 자료를 지웠습니다. PC에서 다시 등록하세요.');
      err.textContent = `번호가 다릅니다 (${r.tries}/${MAX_TRIES})`; shake();
    }
  });
  if (st.reg.bio && bioOk()) {
    const fb = h('button', 'btn sub', '지문·얼굴로 열기');
    fb.onclick = () => bioUnlock().catch(e => { st.msg = bioErr(e); viewLock(); });
    b.append(fb);
    // 저절로 한 번 시도(안드로이드 등). 아이폰은 누르지 않으면 막으므로 그때는 조용히 단추만 남긴다.
    if (!st.bioTried) { st.bioTried = true; setTimeout(() => bioUnlock().catch(() => {}), 300); }
  }
  b.append(h('div', 'small', '10번 틀리면 이 휴대폰의 자료를 지웁니다 · 5분 쓰지 않으면 다시 잠김'));
  $app.replaceChildren(b);
}

function lock() {
  st.priv = null; st.data = null; st.detail = null; st.bioTried = false; st.sq = {}; st.qimg = {}; st.qTo = '';
  render();
}

// ---------------------------------------------------------------- 요약본 받기
async function decryptAndKeep(snap, fromNetwork) {
  const r = st.reg;
  if (!(await verifySnapshot(snap, r.pcPub))) throw new Error('PC 서명이 맞지 않습니다');
  if (fromNetwork && snap.version < (r.lastVersion || 0)) throw new Error('예전 요약본입니다');
  const data = await openSnapshot(snap, st.priv, r.deviceId);
  if (fromNetwork) { r.lastVersion = snap.version; await kv('put', 'reg', r); await kv('put', 'snap', snap); }
  st.data = data; st.snapMade = snap.made;
  if (window.LexNative && window.LexNative.onData) window.LexNative.onData(data);   // 아이폰 앱: 기일 알림 예약(mobile/ios/native.js)
}
async function loadCached() {
  const snap = await kv('get', 'snap');
  if (snap) { try { await decryptAndKeep(snap, false); await applyPending(); } catch (e) { /* 열쇠가 바뀐 예전 사본 */ } }
}
async function refresh() {
  try {
    const snap = await api('GET', '/v1/snapshot', null, st.reg.token);
    await decryptAndKeep(snap, true);
    st.online = true; st.netMsg = '';
    await checkApplied();
    await applyPending();
  } catch (e) {
    st.online = false;
    if (e.status === 401) return wipe('PC에서 이 휴대폰의 등록을 풀었습니다. 다시 쓰려면 PC에서 등록하세요.');
    st.netMsg = e.status === 404 ? 'PC가 아직 요약본을 올리지 않았습니다. 사무실 PC 렉스노트가 켜져 있는지 보세요.'
      : e.status ? e.message : '중계에 연결하지 못했습니다(사무실 와이파이가 아닐 수 있음). 마지막으로 받은 내용을 보여 줍니다.';
  }
}

// ---------------------------------------------------------------- 요청 보내기(2단계 · 패드)
// 내 열쇠 + PC 요청용 공개 열쇠(요약본 pc_dh, PC 서명으로 확인됨) → HKDF(요청 번호) → AES-GCM. 짝: ledger_mobile.open_request
const REQ_INFO = 'lexnote req v1', REQ_AAD = enc.encode('lexnote request v1');
async function sealRequest(req) {
  const pcdh = await S.importKey('raw', unb64u(st.data.pc_dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await S.deriveBits({ name: 'ECDH', public: pcdh }, st.priv, 256);
  const hk = await S.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const kek = await S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(req.id), info: enc.encode(REQ_INFO) },
    hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const n = crypto.getRandomValues(new Uint8Array(12));
  const c = await S.encrypt({ name: 'AES-GCM', iv: n, additionalData: REQ_AAD }, kek, enc.encode(JSON.stringify(req)));
  return { id: req.id, n: b64u(n), c: b64u(c) };
}
// 1.0.694 PC가 꺼져 있어도 고친 것이 바로 보이게: 보낸 요청(암호문 그대로)을 이 기기에 두고,
// 요약본을 열 때마다 아직 PC가 반영하지 않은 것을 화면 자료 위에 덧입힌다("PC 반영 대기").
// 이 기기의 열쇠로 같은 ECDH 비밀을 다시 얻어 풀므로, 기기 저장소에는 평문이 남지 않는다.
async function openOwnRequest(sealed) {
  const pcdh = await S.importKey('raw', unb64u(st.data.pc_dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await S.deriveBits({ name: 'ECDH', public: pcdh }, st.priv, 256);
  const hk = await S.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const kek = await S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(sealed.id), info: enc.encode(REQ_INFO) },
    hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await S.decrypt({ name: 'AES-GCM', iv: unb64u(sealed.n), additionalData: REQ_AAD }, kek, unb64u(sealed.c));
  return JSON.parse(new TextDecoder().decode(plain));
}
const PEND_TYPES = ['stage', 'memo', 'pay', 'edit', 'new', 'officer_status'];
function pendApply(req) {
  const d = st.data, t = today();
  const c = req.case ? d.cases.find(x => x.k === req.case) : null;
  const money = (x) => { x.diff = (x.paid || 0) - (x.total || 0); if (x.owed != null) x.owed = ['', '상담', '수임'].includes(x.stage || '') ? 0 : Math.max(0, -x.diff); };
  if (req.t === 'new') {
    if (d.cases.some(x => x.k === 'p:' + req.id)) return;
    d.cases.unshift({ k: 'p:' + req.id, cat: req.cat, name: req.name, client: req.client, phone: req.phone, contact: req.contact,
      a: (req.a || []).join(', '), b: (req.b || []).join(', '), stage: '수임', acc: t, filed: '', prog: [[t, '수임', '패드에서 새 사건']],
      costs: [], total: req.fee || 0, paid: 0, diff: -(req.fee || 0), owed: 0, memo: req.memo || '', upd: '', _pend: true, _new: true });
    return;
  }
  if (req.t === 'officer_status') {
    for (const x of [...(d.corps || []), ...(d.terms || [])]) if ((x.key || x.corp) === req.corp) { x.status = req.status; x._pend = true; }
    return;
  }
  if (!c) return;
  c._pend = true;
  if (req.t === 'stage') { c.stage = req.stage; c.prog.unshift([t, req.stage, req.memo || '']); money(c); }
  else if (req.t === 'memo') c.memo = (c.memo ? c.memo + '\n' : '') + `[${t.slice(5)} 나] ${req.text}`;
  else if (req.t === 'pay') { c.paid = (c.paid || 0) + (req.amount || 0); c.lastpay = req.date || t; money(c); }
  else if (req.t === 'edit') {
    if (req.stage) { c.stage = req.stage; c.prog.unshift([t, req.stage, '고치기']); money(c); }
    if (req.case_no != null) c.caseno = req.case_no;
    if (req.contact_name != null) c.contact = req.contact_name;
    if (req.memo != null) c.memo = req.memo;
    let delta = 0;
    const del = new Set(req.costs_del || []);
    c.costs = (c.costs || []).filter(x => { if (del.has(x.id)) { delta -= x.amount || 0; return false; } return true; });
    for (const ch of req.costs_chg || []) { const x = c.costs.find(y => y.id === ch.id); if (x) { delta += (ch.amount || 0) - (x.amount || 0); x.item = ch.item; x.amount = ch.amount; } }
    for (const a of req.costs_add || []) { c.costs.push({ id: 'p', kind: a.kind, item: a.item, amount: a.amount }); delta += a.amount || 0; }
    if (delta) { c.total = (c.total || 0) + delta; money(c); }       // 부가세 등은 PC가 반영하면 정확히 맞춤
  }
}
async function applyPending() {
  if (!st.data || !st.priv) return;
  const box = (await kv('get', 'outbox')) || [];
  const done = new Set((st.data.applied || []).map(a => a.id));
  let n = 0;
  for (const o of box) {
    if (!o.sealed || done.has(o.id)) continue;
    try { const req = await openOwnRequest(o.sealed); if (PEND_TYPES.includes(req.t)) { pendApply(req); n++; } } catch (e) { /* 열쇠가 바뀐 예전 것 */ }
  }
  st.pendingCount = box.length;
  return n;
}
async function send(req, label, quiet) {        // quiet: 견적 자동 계산처럼 알림 없이
  req.id = b64u(crypto.getRandomValues(new Uint8Array(12)));
  req.at = new Date().toISOString();
  const sealed = await sealRequest(req);
  await api('POST', '/v1/inbox', sealed, st.reg.token);
  if (quiet) { for (const ms of [11000, 20000]) setTimeout(() => refresh().then(quietRender), ms); return; }
  const box = (await kv('get', 'outbox')) || [];
  box.push({ id: req.id, label, at: req.at, sealed: PEND_TYPES.includes(req.t) ? sealed : null });
  await kv('put', 'outbox', box);
  if (PEND_TYPES.includes(req.t)) { pendApply(req); st.pendingCount = box.length; }
  toast(PEND_TYPES.includes(req.t) ? '고쳤습니다. PC가 켜지면 PC에도 반영됩니다.' : 'PC로 보냈습니다. 반영되면 알려 드립니다.');
  for (const ms of [12000, 25000]) setTimeout(() => refresh().then(quietRender), ms);   // PC는 10초마다 요청을 받아 반영한다
}
async function checkApplied() {
  const box = (await kv('get', 'outbox')) || [];
  if (!box.length || !st.data) return;
  const res = new Map((st.data.applied || []).map(a => [a.id, a]));
  const gone = new Set();
  const old = Date.now() - 7.5 * 86400000;       // 중계 우편함은 7일 — 그 뒤에도 답이 없으면 반영되지 않은 것
  for (const o of box) {
    const a = res.get(o.id);
    if (a) { gone.add(o.id); toast(a.ok ? `반영됨: ${a.msg}` : `반영하지 못함: ${a.msg}`, !a.ok); }
    else if (Date.parse(o.at) < old) { gone.add(o.id); toast(`PC에 반영되지 않았습니다(7일 지남): ${o.label}`, true); }
  }
  if (!gone.size) { st.pendingCount = box.length; return; }
  const now = ((await kv('get', 'outbox')) || []).filter(o => !gone.has(o.id));    // 그사이 보낸 것은 그대로
  await kv('put', 'outbox', now);
  st.pendingCount = now.length;
}
function toast(msg, bad) {
  const t = h('div', 'toast' + (bad ? ' bad' : ''), msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

// ---------------------------------------------------------------- 창(아래에서 올라오는 판) — 진행·메모·입금
function sheet(title, build, onOk, okLabel) {
  const back = h('div', 'shade');
  const box = h('div', 'sheet');
  const err = h('div', 'err');
  const body = h('div', 'form');
  const get = build(body);
  const cancel = h('button', 'btn sub', '닫기');
  const ok = h('button', 'btn', okLabel || 'PC로 보내기');
  cancel.onclick = () => back.remove();
  back.onclick = (e) => { if (e.target === back) back.remove(); };
  ok.onclick = async () => {
    err.textContent = '';
    try {
      const v = get();
      if (typeof v === 'string') { err.textContent = v; return; }
      ok.disabled = true;
      await onOk(v);
      back.remove();
      render();
    } catch (e) { err.textContent = '보내지 못했습니다: ' + e.message; ok.disabled = false; }
  };
  box.append(h('div', 'sheet-title', title), body, err, h('div', 'btns', cancel, ok));
  back.append(box);
  document.body.append(back);
  return back;
}
function field(parent, label, opts = {}) {
  const row = h('label', 'frow', h('span', 'flabel', label));
  let el;
  if (opts.options) {
    el = h('select', 'finput');
    for (const o of opts.options) { const op = h('option', null, o); op.value = o; el.append(op); }
  } else if (opts.area) { el = h('textarea', 'finput'); el.rows = 3; }
  else { el = h('input', 'finput'); el.type = opts.type || 'text'; if (opts.mode) el.inputMode = opts.mode; }
  if (opts.value != null) el.value = opts.value;
  if (opts.ph) el.placeholder = opts.ph;
  row.append(el); parent.append(row);
  return el;
}
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const RRN_LIKE = /\d{6}\s?-\s?[1-8]\d{6}/;
function noRrn(...vals) { return vals.some(v => RRN_LIKE.test(v || '')) ? '주민번호는 휴대폰에서 적지 않습니다. PC에서 넣어 주세요.' : null; }

function stageSheet(c) {
  sheet('진행 단계 바꾸기', (b) => {
    b.append(h('div', 'sub', c.name || c.cat));
    const sel = field(b, '단계', { options: st.data.lists.stage, value: c.stage || '접수' });
    const memo = field(b, '메모', { ph: '선택 — 예: 등기소에서 교합 확인' });
    b.append(h('div', 'small', 'PC가 받으면 바로 반영되고 진행 기록에 이 기기 이름이 남습니다. PC에서 되돌릴 수 있습니다.'));
    return () => noRrn(memo.value) || { t: 'stage', case: c.k, stage: sel.value, memo: memo.value.trim() };
  }, (v) => send(v, `진행 → ${v.stage}`));
}
function memoSheet(c) {
  sheet('메모 남기기', (b) => {
    b.append(h('div', 'sub', c.name || c.cat));
    const t = field(b, '메모', { area: true, ph: '법원·등기소에서 들은 내용 등' });
    return () => !t.value.trim() ? '메모를 적으세요.' : noRrn(t.value) || { t: 'memo', case: c.k, text: t.value.trim() };
  }, (v) => send(v, '메모'));
}
function paySheet(c) {
  sheet('입금 기록', (b) => {
    b.append(h('div', 'sub', `${c.name || c.cat} · 미수 ${won(Math.max(0, -c.diff))}원`));
    const d = field(b, '날짜', { type: 'date', value: today() });
    const a = field(b, '금액', { mode: 'numeric', value: c.diff < 0 ? won(-c.diff) : '', ph: '원' });
    const m = field(b, '방법·메모', { ph: '예: 계좌이체 · 잔금' });
    b.append(h('div', 'small', '세금계산서·현금영수증 발급은 PC에서 합니다.'));
    return () => {
      const n = parseInt(a.value.replace(/[^0-9-]/g, ''), 10);
      if (!n) return '금액을 넣으세요.';
      return noRrn(m.value) || { t: 'pay', case: c.k, date: d.value || today(), amount: n, memo: m.value.trim() };
    };
  }, (v) => send(v, `입금 ${won(v.amount)}원`));
}

// ---------------------------------------------------------------- 공통 조각(패드 Figma 디자인)
const digits = (s) => parseInt(String(s == null ? '' : s).replace(/[^0-9]/g, ''), 10) || 0;
function badge(text, tone) { return h('span', 'badge ' + (tone || ''), text); }
function stageTone(s) { return /보정|반려|취하/.test(s) ? 'warn' : /완료/.test(s) ? 'ok' : ''; }
function stageBadge(s) { return /보정|반려|취하/.test(s) ? 'warn' : /완료/.test(s) ? 'ok' : 'teal'; }
function dhead(b, title, bdg, backLabel, onBack) {
  if (!st.wide && onBack) { const back = h('button', 'back', '‹ ' + backLabel); back.onclick = onBack; b.append(back); }
  const r = h('div', 'dhead', h('h1', null, title));
  if (bdg) r.append(bdg);
  b.append(r);
}
function sec(b, text) { const s = h('div', 'sec', text); b.append(s); return s; }
function frow(parent, label, el) { parent.append(h('label', 'fr', h('span', 'fl', label), el)); return el; }
function inp(value, ph, type) {
  const e = h('input', 'fi'); e.type = type || 'text';
  if (value != null) e.value = value;
  if (ph) e.placeholder = ph;
  return e;
}
function pick(options, value) {
  const e = h('select', 'fi');
  for (const o of options) { const [v, l] = Array.isArray(o) ? o : [o, o]; const op = h('option', null, l); op.value = v; e.append(op); }
  if (value != null) e.value = value;
  return e;
}
function moneyBox(value, onChange) {
  const box = h('div', 'fi money');
  const e = h('input', 'mi'); e.inputMode = 'numeric'; e.value = value ? won(value) : ''; e.placeholder = '0';
  e.addEventListener('input', () => { const n = digits(e.value); e.value = n ? won(n) : ''; if (onChange) onChange(n); });
  box.append(e, h('span', 'unit', '원'));
  box.input = e;
  return box;
}
function chipRow(items, cur, onPick, cls) {
  const row = h('div', 'chips ' + (cls || ''));
  for (const [k, label] of items) {
    const c = h('button', 'chip' + (k === cur ? ' on' : ''), label);
    c.onclick = () => onPick(k);
    row.append(c);
  }
  return row;
}
function card(o) {
  const c = h('div', 'card' + (o.cls ? ' ' + o.cls : '') + (o.onClick ? ' tap' : '') + (o.sel ? ' sel' : ''));
  const r1 = h('div', 'row1', h('div', 'title', o.title));
  if (o.chip) r1.append(o.chip);
  if (o.right != null && o.right !== '') r1.append(h('span', 'rt ' + (o.rightTone || ''), o.right));
  c.append(r1);
  if (o.sub) c.append(h('div', 'sub', o.sub));
  if (o.meta) c.append(h('div', 'meta ' + (o.metaTone || ''), o.meta));
  if (o.onClick) c.onclick = o.onClick;
  return c;
}
function tbl(cols, rows, foot) {
  const t = h('div', 'tbl');
  const gt = cols.map(c => c.w || '1fr').join(' ');
  const row = (cells, cls) => {
    const r = h('div', 'tr ' + (cls || ''));
    r.style.gridTemplateColumns = gt;
    cells.forEach((x, i) => {
      const isObj = x && typeof x === 'object' && !(x instanceof Node);
      const cell = h('div', 'td' + ((cols[i] || {}).r ? ' r' : '') + (isObj && x.cls ? ' ' + x.cls : ''), isObj ? x.t : x);
      r.append(cell);
    });
    t.append(r);
  };
  row(cols.map(c => c.label), 'th');
  for (const r of rows) row(r);
  if (foot) row(foot, 'tf');
  return t;
}
function acts(...btns) { return h('div', 'acts', ...btns); }
function btn(label, cls, onClick) { const x = h('button', 'btn ' + (cls || ''), label); x.type = 'button'; if (onClick) x.onclick = onClick; return x; }
function note(b, text) { b.append(h('div', 'note', text)); }
function searchBox(ph, val, onInput) {
  const q = h('input', 'search'); q.type = 'search'; q.placeholder = '⌕  ' + ph; q.value = val || '';
  q.oninput = () => onInput(q.value);
  return q;
}
const hasWords = (hay, q) => (q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.toLowerCase().includes(w));
function telLinks(phone, label) {
  const tel = (phone || '').replace(/[^0-9+]/g, '');
  if (!tel) return [];
  const call = h('a', 'btn sub', label || '☎  전화'); call.href = 'tel:' + tel;
  const sms = h('a', 'btn sub', '문자'); sms.href = 'sms:' + tel;
  return [call, sms];
}
const nextLabel = (n) => n ? `${shortDay(n.at)}${n.at.length > 10 && !n.at.endsWith('23:59') ? ' ' + n.at.slice(11, 16) : ''} ${n.kind}` : '';

// ---------------------------------------------------------------- 사건
function caseCard(c) {
  let meta = '', tone = '';
  if (c.next) { meta = nextLabel(c.next).replace(/(\d+)월 (\d+)일/, (m, a, d) => `${a}/${d}`); tone = /기한/.test(c.next.kind) ? 'warn' : ''; }
  if (owed(c) > 0) meta += (meta ? ' · ' : '') + `미수 ${won(owed(c))}원`;
  if (!meta && c.acc) meta = '수임 ' + shortDay(c.acc);
  if (c._pend) { meta = '⏳ PC 반영 대기' + (meta ? ' · ' + meta : ''); tone = 'warn'; }
  // 1.0.717 대표님(Figma 39쪽 A안): 당사자(의뢰인)를 크게 위에, 사건명·분류는 그 아래, 단계는 색 칩. 의뢰인이 없으면 사건명을 위에
  const name = c.name || c.cat || '(사건명 없음)';
  return card({ cls: 'case', title: c.client || name, chip: c.stage ? badge(c.stage, stageBadge(c.stage)) : null,
    sub: [...new Set(c.client ? [name === c.client ? '' : name, c.cat] : [c.cat === name ? '' : c.cat])].filter(Boolean).join(' · '), meta, metaTone: tone,
    sel: st.wide && st.detail === c.k && st.form?.kind !== 'new', onClick: () => openCase(c.k) });
}
function openCase(k) { st.tab = 'cases'; st.detail = k; st.form = null; render(); if (!st.wide) window.scrollTo(0, 0); }
function header(b, title, sub, extra) {
  const row = h('div', 'hrow', h('h1', null, title));
  if (extra) row.append(extra);
  b.append(row);
  if (sub) b.append(h('div', 'sub', sub));
  const made = st.snapMade ? `${shortDay(st.snapMade)} ${st.snapMade.slice(11, 16)} 기준` : '';
  const wait = st.pendingCount ? ` · 반영 대기 ${st.pendingCount}건` : '';
  if (st.online === false) b.append(h('div', 'banner warn', (made ? made + ' · ' : '') + (st.netMsg || '연결 안 됨') + wait));
  else if (made && !st.wide) b.append(h('div', 'banner ' + (wait ? 'warn' : 'ok'), `● ${made} · 사무실 PC와 연결됨${wait}`));
  else if (wait) b.append(h('div', 'banner warn', wait.slice(3)));
}

function viewCases(b) {
  const d = st.data;
  const add = btn('+ 새 사건', 'sub small-btn', () => openNew());
  header(b, '사건', null, add);
  const list = h('div', 'stack');
  const chips = h('div', 'chips');
  const groups = { all: ['전체', () => true], open: ['진행 중', c => !/완료/.test(c.stage)],
    fix: ['보정', c => /보정/.test(c.stage)], unpaid: ['미수금', c => owed(c) > 0] };
  const draw = () => {
    const hit = d.cases.filter(groups[st.filter][1]).filter(c => hasWords([c.name, c.client, c.a, c.b, c.opp, c.caseno, c.no, c.court, c.cat].join(' '), st.q));
    chips.replaceChildren(...Object.entries(groups).map(([k, [label, f]]) => {
      const c = h('button', 'chip' + (st.filter === k ? ' on' : ''), `${label} ${d.cases.filter(f).length}`);
      c.onclick = () => { st.filter = k; draw(); };
      return c;
    }));
    list.replaceChildren(...(hit.length ? hit.map(caseCard) : [h('div', 'empty', '맞는 사건이 없습니다')]));
  };
  b.append(searchBox('사건명·의뢰인·사건번호', st.q, (v) => { st.q = v; draw(); }), chips, list); draw();
}

function viewCaseSide(b) {
  if (st.form && st.form.kind === 'new') return viewNewForm(b);
  const c = st.detail && st.data.cases.find(x => x.k === st.detail);
  if (!c) { st.form = null; b.append(h('div', 'empty', '왼쪽에서 사건을 고르세요')); return; }
  if (st.form && st.form.kind === 'edit' && st.form.k === c.k) return viewEditForm(b, c);
  viewDetail(b, c);
}

function viewDetail(b, c) {
  dhead(b, c.name || c.cat, c.stage ? badge(c.stage, stageBadge(c.stage)) : null, st.tab === 'cases' ? '사건' : '뒤로',
    () => { st.detail = null; render(); });
  const kv2 = h('div', 'info');
  const add = (k, v) => { if (v) kv2.append(h('div', 'k', k), h('div', 'v', v)); };
  add('의뢰인', c.client); add('담당자', c.contact); add('당사자', [c.a, c.b].filter(Boolean).join(' / ')); add('구분', c.cat);
  add('관할', c.court); add('사건번호', c.caseno); add('수임', c.acc); add('접수', c.filed); add('관리번호', c.no);
  const money = h('div', 'money');
  money.append(h('div', null, h('div', 'k', '청구'), h('div', 'v', won(c.total))),
    h('div', null, h('div', 'k', '받은 돈'), h('div', 'v', won(c.paid))),
    h('div', c.diff < 0 ? 'warn' : null, h('div', 'k', c.diff < 0 ? '미수' : c.diff > 0 ? '환급' : '차액'), h('div', 'v', won(Math.abs(c.diff)))));
  const contact = h('div', 'btns', ...telLinks(c.phone));
  if (st.wide) b.append(h('div', 'two', kv2, h('div', 'stack', money, contact)));
  else { b.append(kv2); if (c.phone) b.append(contact); b.append(money); }
  if (c._pend) b.append(h('div', 'box', c._new ? '⏳ 새 사건 — PC가 켜지면 사건목록에 만들어집니다. 그 뒤에 진행·입금 등을 고칠 수 있습니다.'
    : '⏳ 여기서 고친 내용이 보입니다. PC가 켜지면 PC에도 반영됩니다(금액은 PC가 부가세까지 다시 맞춤).'));
  const row = h('div', 'btns');
  if (!c._new) row.append(btn('진행 바꾸기', '', () => stageSheet(c)), btn('메모', 'sub', () => memoSheet(c)), btn('입금', 'sub', () => paySheet(c)));
  if (!c._pend) row.append(btn('고치기', 'sub', () => openEdit(c)));      // 반영 대기 중엔 고치기 쉼(PC가 먼저 받은 변경과 엇갈리지 않게)
  b.append(row);
  if (!c._new && c.total) {                                // 1.0.701 비용내역서 간략본 그림 → 카카오톡
    prepCaseImage(c);
    b.append(h('div', 'btns', btn('비용내역서 카카오톡으로 보내기', 'sub', () => shareCase(c))));
  }
  const hs = st.data.hearings.filter(x => x.case === c.k && x.at >= today());
  if (hs.length) {
    sec(b, '다가오는 기일·기한');
    const l = h('div', 'list');
    for (const x of hs) l.append(h('div', 'li', h('div', 'grow', h('div', 't', x.kind), h('div', 's', [dayLabel(x.at), x.deadline ? '' : x.at.slice(11, 16), x.place].filter(Boolean).join(' · ')))));
    b.append(l);
  }
  sec(b, '진행내역');
  const pl = h('div', 'list');
  if (!c.prog.length) pl.append(h('div', 'li', h('div', 's', '진행 기록이 없습니다')));
  for (const [d, s, t] of c.prog) pl.append(h('div', 'li', h('div', 'grow', h('div', 't', `${d.slice(5)}  ${s}`), t ? h('div', 's', t) : null)));
  b.append(pl, h('div', 'small', '첨부 파일은 PC에서만 엽니다.'));
}

// ---- 사건 고치기(넓은 화면: 오른쪽 판, 좁은 화면: 한 장)
function openEdit(c) {
  st.form = { kind: 'edit', k: c.k, d: { stage: c.stage || '', caseno: c.caseno || '', contact: c.contact || '', memo: c.memo || '',
    costs: (c.costs || []).map(x => Object.assign({}, x, { del: false, item0: x.item, amount0: x.amount })), add: [] } };
  st.detail = c.k; render(); if (!st.wide) window.scrollTo(0, 0);
}
function viewEditForm(b, c) {
  const d = st.form.d;
  const wrap = h('div', 'stack editing');
  b.append(wrap);
  dhead(wrap, `사건 고치기 · ${c.name || c.cat}`, c.stage ? badge(c.stage, stageBadge(c.stage)) : null, '사건', () => { st.form = null; render(); });
  sec(wrap, '진행 단계');
  const sc = h('div', 'chips wrap');
  const drawStages = () => sc.replaceChildren(...st.data.lists.stage.map(s => {
    const x = h('button', 'chip' + (d.stage === s ? ' on' : ''), s); x.type = 'button';
    x.onclick = () => { d.stage = s; drawStages(); };
    return x;
  }));
  drawStages(); wrap.append(sc);
  const form = h('div', 'fgrid'); wrap.append(form);
  const no = frow(form, '사건번호', inp(d.caseno, '예: ○○등기소 제45000호')); no.oninput = () => { d.caseno = no.value; };
  const names = [];
  for (const n of [c.contact, ...((st.data.lists || {}).staff || [])]) if (n && !names.includes(n)) names.push(n);
  const opts = (c.contact ? [] : [['', '(없음)']]).concat(names.map(n => [n, n]), [['__direct', '직접 입력…']]);
  const who = h('div', 'pair');
  const sel = pick(opts, names.includes(d.contact) || !d.contact ? d.contact : '__direct');
  const direct = inp(names.includes(d.contact) ? '' : d.contact, '담당자 이름');
  const syncWho = () => { direct.style.display = sel.value === '__direct' ? '' : 'none'; d.contact = sel.value === '__direct' ? direct.value : sel.value; };
  sel.onchange = syncWho; direct.oninput = syncWho;
  who.append(sel, direct); syncWho();
  frow(form, '담당자', who);
  const memo = frow(form, '메모', inp(d.memo, '예: 잔금일 11월 28일'));
  if (c.memo_cut) { memo.disabled = true; memo.value = '메모가 길어 PC에서 고칩니다'; }
  memo.oninput = () => { d.memo = memo.value; };
  sec(wrap, '비용 줄');
  const box = h('div');
  const drawCosts = () => {
    const rows = [];
    d.costs.forEach((x) => {
      if (x.del) return;
      const it = h('input', 'cell'); it.value = x.item; it.oninput = () => { x.item = it.value; };
      const am = h('input', 'cell r'); am.inputMode = 'numeric'; am.value = won(x.amount);
      am.oninput = () => { x.amount = digits(am.value); am.value = x.amount ? won(x.amount) : ''; };
      const del = h('button', 'x', '✕'); del.type = 'button'; del.title = '이 줄 지우기'; del.onclick = () => { x.del = true; drawCosts(); };
      rows.push([it, am, del]);
    });
    d.add.forEach((x, i) => {
      const cell = h('div', 'pair tight');
      const kind = pick(st.data.lists.cost, x.kind); kind.className = 'cell kind'; kind.onchange = () => { x.kind = kind.value; };
      const it = h('input', 'cell'); it.value = x.item; it.placeholder = '항목'; it.oninput = () => { x.item = it.value; };
      cell.append(kind, it);
      const am = h('input', 'cell r'); am.inputMode = 'numeric'; am.placeholder = '0'; am.value = x.amount ? won(x.amount) : '';
      am.oninput = () => { x.amount = digits(am.value); am.value = x.amount ? won(x.amount) : ''; };
      const del = h('button', 'x', '✕'); del.type = 'button'; del.onclick = () => { d.add.splice(i, 1); drawCosts(); };
      rows.push([cell, am, del]);
    });
    box.replaceChildren(rows.length ? tbl([{ label: '항목', w: '1fr' }, { label: '금액', w: st.wide ? '180px' : '120px', r: true }, { label: '', w: st.wide ? '64px' : '44px' }], rows)
      : h('div', 'empty small', '비용 줄이 없습니다'));
  };
  drawCosts(); wrap.append(box);
  wrap.append(h('div', 'acts', btn('+ 줄 추가', 'sub', () => { d.add.push({ kind: '공과금', item: '', amount: 0 }); drawCosts(); })));
  note(wrap, '고친 내용은 PC가 받아 바로 반영하고 사건 기록에 "패드에서"로 남깁니다. 둘이 같은 사건을 동시에 고치면 PC에서 어느 쪽을 쓸지 묻습니다.');
  const err = h('div', 'err');
  const go = btn('PC로 보내기', '', async () => {
    err.textContent = '';
    const bad = noRrn(d.caseno, d.contact, d.memo, ...d.costs.map(x => x.item), ...d.add.map(x => x.item));
    if (bad) { err.textContent = bad; return; }
    const req = { t: 'edit', case: c.k, ver: c.upd };
    let n = 0;
    if (d.stage && d.stage !== c.stage) { req.stage = d.stage; n++; }
    if (d.caseno.trim() !== (c.caseno || '')) { req.case_no = d.caseno.trim(); n++; }
    if (d.contact.trim() !== (c.contact || '')) { req.contact_name = d.contact.trim(); n++; }
    if (!c.memo_cut && d.memo.trim() !== (c.memo || '').trim()) { req.memo = d.memo.trim(); n++; }
    req.costs_del = d.costs.filter(x => x.del).map(x => x.id);
    req.costs_chg = d.costs.filter(x => !x.del && (x.item !== x.item0 || x.amount !== x.amount0)).map(x => ({ id: x.id, item: x.item.trim(), amount: x.amount }));
    req.costs_add = d.add.filter(x => x.amount).map(x => ({ kind: x.kind, item: x.item.trim(), amount: x.amount }));
    n += req.costs_del.length + req.costs_chg.length + req.costs_add.length;
    if (!n) { err.textContent = '바뀐 것이 없습니다.'; return; }
    go.disabled = true;
    try { await send(req, `사건 고치기 ${c.name || ''}`); st.form = null; render(); }
    catch (e) { err.textContent = '보내지 못했습니다: ' + e.message; go.disabled = false; }
  });
  wrap.append(err, acts(btn('취소', 'sub', () => { st.form = null; render(); }), go));
}

// ---- 새 사건 등록(넓은 화면: 오른쪽 판)
function openNew(pre = {}) {
  const cats = st.data.lists.cat;
  st.tab = 'cases';
  st.form = { kind: 'new', d: { cat: cats.includes(pre.cat) ? pre.cat : cats[0], name: pre.name || '', client: pre.client || '', phone: pre.phone || '',
    contact: pre.contact || '', a: '', b: '', fee: pre.fee || 0, memo: pre.memo || '', corp: pre.corp || '' } };
  render(); if (!st.wide) window.scrollTo(0, 0);
}
function viewNewForm(b) {
  const d = st.form.d;
  const wrap = h('div', 'stack editing');
  b.append(wrap);
  dhead(wrap, '새 사건 등록', badge('수임', 'teal'), '사건', () => { st.form = null; render(); });
  sec(wrap, '구분');
  const cc = h('div', 'chips wrap');
  const drawCats = () => cc.replaceChildren(...st.data.lists.cat.map(s => {
    const x = h('button', 'chip' + (d.cat === s ? ' on' : ''), s); x.type = 'button';
    x.onclick = () => { d.cat = s; drawCats(); };
    return x;
  }));
  drawCats(); wrap.append(cc);
  const form = h('div', 'fgrid'); wrap.append(form);
  const bind = (label, key, ph, type) => { const e = frow(form, label, inp(d[key], ph, type)); e.oninput = () => { d[key] = e.value; }; return e; };
  bind('사건명', 'name', '예: 소유권이전(매매) · ○○시 ○○동');
  bind('의뢰인', 'client', '이름 또는 상호');
  bind('연락처', 'phone', '010-0000-0000', 'tel');
  bind('당사자', 'a', '여러 명은 쉼표로');
  bind('상대방', 'b', '여러 명은 쉼표로');
  frow(form, '견적 보수', moneyBox(d.fee, (n) => { d.fee = n; }));
  const memo = frow(form, '메모', h('textarea', 'fi area')); memo.rows = 3; memo.value = d.memo; memo.oninput = () => { d.memo = memo.value; };
  note(wrap, '주민번호·주소는 여기서 받지 않습니다(PC에서 채워 주세요). PC가 받아 사건을 만들고 진행 기록에 "패드에서 새 사건"으로 남깁니다.');
  const err = h('div', 'err');
  const go = btn('PC로 보내기', '', async () => {
    err.textContent = '';
    if (!d.client.trim()) { err.textContent = '의뢰인을 넣으세요.'; return; }
    const bad = noRrn(d.name, d.client, d.a, d.b, d.memo, d.phone);
    if (bad) { err.textContent = bad; return; }
    const split = (s) => s.split(',').map(x => x.trim()).filter(Boolean);
    const req = { t: 'new', cat: d.cat, name: d.name.trim(), client: d.client.trim(), phone: d.phone.trim(), contact: d.contact.trim(),
      a: split(d.a), b: split(d.b), fee: d.fee || 0, memo: d.memo.trim() };
    if (d.corp) req.corp = d.corp;
    go.disabled = true;
    try { await send(req, `새 사건 ${req.name || req.client}`); st.form = null; render(); }
    catch (e) { err.textContent = '보내지 못했습니다: ' + e.message; go.disabled = false; }
  });
  wrap.append(err, acts(btn('취소', 'sub', () => { st.form = null; render(); }), go));
}

// ---------------------------------------------------------------- 기일·기한, 미수금
function hearingRow(x) {
  const li = h('div', 'li tap' + (st.wide && st.detail === x.case ? ' on' : ''), h('div', 'when' + (x.deadline ? ' dl' : ''), x.deadline ? '기한' : x.at.slice(11, 16)),
    h('div', 'grow', h('div', 't', x.kind), h('div', 's', [x.title, x.title.includes(x.client) ? '' : x.client, x.place].filter(Boolean).join(' · '))));
  const c = st.data.cases.find(k => k.k === x.case);
  if (c) li.onclick = () => { if (st.wide && st.hview !== 'cal') { st.detail = c.k; st.form = null; render(); } else openCase(c.k); };
  return li;
}
function viewHearings(b) {
  const tog = chipRow([['list', '목록'], ['cal', '달력']], st.hview || 'list', (k) => { st.hview = k; render(); });
  header(b, '기일·기한', null, tog);
  if ((st.hview || 'list') === 'cal') return viewCalendar(b);
  const hs = st.data.hearings.filter(x => x.at.slice(0, 10) >= today());
  if (!hs.length) { b.append(h('div', 'empty', '앞으로 기일·기한이 없습니다')); return; }
  let day = '', list = null;
  for (const x of hs) {
    const d = x.at.slice(0, 10);
    if (d !== day) { day = d; b.append(h('div', 'sec', dayLabel(d))); list = h('div', 'list'); b.append(list); }
    list.append(hearingRow(x));
  }
}
function viewCalendar(b) {
  const base = st.calMonth ? new Date(st.calMonth + '-01T00:00:00') : new Date(today().slice(0, 7) + '-01T00:00:00');
  const ym = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}`;
  const nav = h('div', 'hrow');
  const prev = h('button', 'chip', '‹'), next = h('button', 'chip', '›');
  const mv = (n) => { const d = new Date(base); d.setMonth(d.getMonth() + n); st.calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; st.calDay = null; render(); };
  prev.onclick = () => mv(-1); next.onclick = () => mv(1);
  nav.append(prev, h('div', 'title center-t', `${base.getFullYear()}년 ${base.getMonth() + 1}월`), next);
  b.append(nav);
  const byDay = {};
  for (const x of st.data.hearings) (byDay[x.at.slice(0, 10)] ||= []).push(x);
  const grid = h('div', 'cal');
  for (const w of WD) grid.append(h('div', 'cal-h' + (w === '일' ? ' sun' : ''), w));
  const first = base.getDay(), days = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  for (let i = 0; i < first; i++) grid.append(h('div', 'cal-c blank'));
  for (let d = 1; d <= days; d++) {
    const iso = `${ym}-${String(d).padStart(2, '0')}`;
    const cell = h('div', 'cal-c' + (iso === today() ? ' today' : '') + (iso === st.calDay ? ' sel' : ''), h('div', 'cal-d', d));
    for (const x of (byDay[iso] || []).slice(0, 3)) cell.append(h('div', 'cal-e' + (x.deadline ? ' dl' : ''), x.deadline ? x.kind : `${x.at.slice(11, 16)} ${x.kind}`));
    if ((byDay[iso] || []).length > 3) cell.append(h('div', 'cal-more', `+${byDay[iso].length - 3}`));
    cell.onclick = () => { st.calDay = iso; render(); };
    grid.append(cell);
  }
  b.append(grid);
  const sel = st.calDay && byDay[st.calDay];
  if (sel) { b.append(h('div', 'sec', dayLabel(st.calDay))); const l = h('div', 'list'); sel.forEach(x => l.append(hearingRow(x))); b.append(l); }
  b.append(h('div', 'small', '지난 한 달부터 앞으로 넉 달까지 보입니다.'));
}

// 1.0.692 PC 사건목록 '미수금'(ledger_db.owed_of)과 같게: 진행이 상담·수임을 넘어선(접수한) 사건 중 덜 받은 것만.
// 요약본의 owed가 그 값(옛 PC 요약본에 없으면 같은 규칙으로 셈).
const owed = c => c.owed != null ? c.owed : (['', '상담', '수임'].includes(c.stage || '') ? 0 : Math.max(0, -c.diff));
function viewUnpaid(b) {
  header(b, '미수금');
  const rows = st.data.cases.filter(c => owed(c) > 0).sort((a, z) => owed(z) - owed(a));
  const sum = rows.reduce((s, c) => s + owed(c), 0);
  b.append(h('div', 'total', h('div', null, `받을 돈 합계 · ${rows.length}건`), h('div', 'v', won(sum) + '원')));
  if (!rows.length) return;
  const l = h('div', 'list');
  for (const c of rows) {
    const li = h('div', 'li tap' + (st.wide && st.detail === c.k ? ' on' : ''), h('div', 'grow', h('div', 't', c.name || c.cat), h('div', 's', [c.client, c.lastpay ? '마지막 입금 ' + shortDay(c.lastpay) : '입금 없음'].join(' · '))), h('div', 'r', won(owed(c))));
    li.onclick = () => { if (st.wide) { st.detail = c.k; st.form = null; render(); } else openCase(c.k); };
    l.append(li);
  }
  b.append(l, h('div', 'small', '사건을 열고 [입금]으로 받은 돈을 적을 수 있습니다.'));
}

// ---------------------------------------------------------------- 임원 임기
const TERM_DAYS = 21;
const ddText = (dd) => dd == null ? '' : dd < 0 ? `+${-dd}` : `-${dd}`;
const ddTone = (dd) => dd == null ? 'dim' : dd < 0 ? 'danger' : dd <= TERM_DAYS ? 'warn' : 'dim';
const STATUS_LABEL = { '대기': '대기', '통지함': '통지함', '수임': '수임', '접수': '접수', '등기완료': '완료' };
function statusLine(c) {
  const s = c.status || '대기';
  if (s === '대기' && (c.display === '통지요망' || (c.dd != null && c.dd <= TERM_DAYS))) return ['통지 필요', 'danger'];
  return { '통지함': ['통지함', 'teal'], '수임': ['임원변경 수임함', 'ok'], '접수': ['임원변경 접수함', 'ok'], '등기완료': ['임원변경 등기 완료', 'ok'] }[s] || null;
}
function nearestOfficers(c) { return (c.officers || []).filter(o => o.end && o.end === c.nearest); }
function corpRoles(c) {
  const ns = nearestOfficers(c);
  const list = ns.length ? ns : (c.officers || []);
  if (!list.length) return '임원 없음';
  return list[0].role + (list.length > 1 ? ` 외 ${list.length - 1}명` : '');
}
function corpGroups() {
  return { over: ['만료 지남', c => c.dd != null && c.dd < 0], soon: [`${TERM_DAYS}일 안`, c => c.dd != null && c.dd >= 0 && c.dd <= TERM_DAYS], all: ['전체', () => true] };
}
function curCorp() {
  const corps = st.data.corps || [];
  return corps.find(c => (c.key || c.corp) === st.corpSel) || null;
}
function viewTerms(b) {
  header(b, '임원 임기');
  const corps = st.data.corps || [];
  const groups = corpGroups();
  if (!st.corpTab) st.corpTab = corps.some(groups.over[1]) ? 'over' : corps.some(groups.soon[1]) ? 'soon' : 'all';
  const list = h('div', 'stack');
  const chips = h('div', 'chips');
  const draw = () => {
    const hit = corps.filter(groups[st.corpTab][1]).filter(c => hasWords([c.corp, c.office, ...(c.officers || []).map(o => o.name)].join(' '), st.corpQ)).slice(0, 200);
    if (st.wide && hit.length && !hit.some(c => (c.key || c.corp) === st.corpSel)) st.corpSel = hit[0].key || hit[0].corp;
    chips.replaceChildren(...Object.entries(groups).map(([k, [label, f]]) => {
      const x = h('button', 'chip' + (st.corpTab === k ? ' on' : ''), `${label} ${corps.filter(f).length}`);
      x.onclick = () => { st.corpTab = k; render(); };
      return x;
    }));
    list.replaceChildren(...(hit.length ? hit.map(c => {
      const sl = statusLine(c);
      return card({ title: c.corp, right: ddText(c.dd), rightTone: ddTone(c.dd), sub: [c.office, corpRoles(c)].filter(Boolean).join(' · '),
        meta: sl ? sl[0] : '', metaTone: sl ? sl[1] : '', sel: st.wide && (c.key || c.corp) === st.corpSel,
        onClick: () => { st.corpSel = c.key || c.corp; render(); if (!st.wide) window.scrollTo(0, 0); } });
    }) : [h('div', 'empty', corps.length ? '맞는 법인이 없습니다' : '임원 임기관리 자료가 없습니다(PC에서 임원 임기관리 화면을 한 번 열어 주세요)')]));
  };
  b.append(searchBox('법인명·임원 이름', st.corpQ, (v) => { st.corpQ = v; draw(); }), chips, list); draw();
}
function viewCorpDetail(b) {
  const c = curCorp();
  if (!c) { b.append(h('div', 'empty', '왼쪽에서 법인을 고르세요')); return; }
  const bd = c.dd == null ? null : c.dd < 0 ? badge('만료 지남', 'danger') : c.dd <= TERM_DAYS ? badge('임박', 'warn') : null;
  dhead(b, c.corp, bd, '임원 임기', () => { st.corpSel = null; render(); });
  const info = h('div', 'info');
  const add = (k, v, cls) => { if (v) info.append(h('div', 'k', k), h('div', 'v ' + (cls || ''), v)); };
  add('관할', c.office);
  if (c.nearest) {
    add('최근 만료', `${c.nearest} (${c.dd < 0 ? -c.dd + '일 지남' : c.dd + '일 남음'})`, c.dd < 0 ? 'danger' : c.dd <= TERM_DAYS ? 'warn' : '');
    const left = 14 + c.dd;
    add('등기기간', `만료 뒤 2주 · ${left < 0 ? '이미 지남' : left + '일 남음'}`, left < 0 ? 'danger' : left <= 7 ? 'warn' : '');
  }
  add('담당자', [c.manager, c.phone].filter(Boolean).join(' · '));
  b.append(info);
  sec(b, '임원');
  b.append(tbl([{ label: '직위', w: '1fr' }, { label: '이름', w: '1fr' }, { label: '취임', w: '1.2fr' }, { label: '만료', w: '1.2fr' }, { label: '', w: '64px', r: true }],
    (c.officers || []).map(o => [o.role, o.name, o.start || '-', { t: o.end || '-', cls: o.dd != null && o.dd < 0 ? 'danger' : '' },
      { t: ddText(o.dd), cls: ddTone(o.dd) }])));
  sec(b, '조치');
  const pend = (st.statusSent || {})[c.key];
  const cur = pend || c.status || '대기';
  const chipsEl = chipRow(((st.data.lists || {}).officer_status || Object.keys(STATUS_LABEL)).map(s => [s, STATUS_LABEL[s] || s]), cur, (s) => {
    if (!c.key || s === cur) return;
    send({ t: 'officer_status', corp: c.key, status: s }, `${c.corp} 조치 → ${STATUS_LABEL[s] || s}`)
      .then(() => { (st.statusSent ||= {})[c.key] = s; render(); })
      .catch(e => toast('보내지 못했습니다: ' + e.message, true));
  }, 'wrap');
  b.append(chipsEl);
  if (pend) b.append(h('div', 'small', `'${STATUS_LABEL[pend] || pend}'(으)로 바꾸라고 PC에 보냈습니다. 반영되면 알려 드립니다.`));
  note(b, '임원변경 사건을 만들면 PC에 새 사건이 생기고, 임원 이름·만료일이 그대로 넘어갑니다.');
  const btns = [];
  if (c.phone) { const call = h('a', 'btn sub', '☎  담당자 전화'); call.href = 'tel:' + c.phone.replace(/[^0-9+]/g, ''); btns.push(call); }
  btns.push(btn('임원변경 사건 만들기', '', () => {
    const offs = nearestOfficers(c).length ? nearestOfficers(c) : (c.officers || []).filter(o => o.dd != null && o.dd <= 90);
    const memo = '임원 임기 만료: ' + (offs.length ? offs.map(o => `${o.role} ${o.name} ${o.end}`).join(', ') : c.nearest || '');
    if (!confirm(`'${c.corp}' 임원변경 사건을 PC에 만듭니다.\n${memo}`)) return;
    send({ t: 'new', cat: '상업등기', name: '임원변경', client: c.corp, phone: c.phone || '', contact: c.manager || '', memo, corp: c.key || '' },
      `새 사건 임원변경 ${c.corp}`).then(render).catch(e => toast('보내지 못했습니다: ' + e.message, true));
  }));
  b.append(acts(...btns));
}

// ---------------------------------------------------------------- 거래처·의뢰인
function clientList() {
  if (st.data.clients) return st.data.clients;
  const m = new Map();                      // 예전 PC(거래처 목록을 안 보내는 판): 사건에서 모은다
  for (const c of st.data.cases) {
    const k = c.client || '(의뢰인 없음)';
    const g = m.get(k) || { name: k, kind: /주식회사|유한회사|법인/.test(k) ? '법인' : '개인', phone: '', cases: [], open: 0, year: 0, unpaid: 0, bills: [] };
    g.cases.push(c.k); if (c.phone) g.phone = c.phone; if (!/완료/.test(c.stage)) g.open++;
    if (c.diff < 0) { g.unpaid -= c.diff; g.bills.push({ name: c.name, k: c.k, total: c.total, unpaid: -c.diff }); }
    m.set(k, g);
  }
  return [...m.values()];
}
function curClient() { return clientList().find(x => x.name === st.cliSel) || null; }
function viewClients(b) {
  header(b, '거래처');
  const all = clientList();
  const groups = { all: ['전체', () => true], corp: ['법인', x => x.kind === '법인'], person: ['개인', x => x.kind !== '법인'], unpaid: ['미수금 있음', x => x.unpaid > 0] };
  st.cliTab = st.cliTab || 'all';
  const list = h('div', 'stack');
  const chips = h('div', 'chips');
  const draw = () => {
    const hit = all.filter(groups[st.cliTab][1]).filter(x => hasWords([x.name, x.rep, x.contact, x.phone].join(' '), st.cliQ)).slice(0, 200);
    if (st.wide && hit.length && !hit.some(x => x.name === st.cliSel)) st.cliSel = hit[0].name;
    chips.replaceChildren(...Object.entries(groups).map(([k, [label, f]]) => {
      const x = h('button', 'chip' + (st.cliTab === k ? ' on' : ''), `${label} ${all.filter(f).length}`);
      x.onclick = () => { st.cliTab = k; render(); };
      return x;
    }));
    list.replaceChildren(...(hit.length ? hit.map(x => {
      const t = x.term;
      const sub = [x.kind, `진행 ${x.open}건`, x.year != null ? `지난 1년 ${x.year}건` : ''].filter(Boolean);
      if (t && t.end) sub.push(`임기 만료 ${+t.end.slice(5, 7)}/${+t.end.slice(8, 10)}`);
      let meta = '', tone = '';
      if (t && t.dd != null && t.dd <= 60) { meta = t.dd >= 0 ? `임기 만료 ${t.dd}일 전` : `임기 만료 ${-t.dd}일 지남`; tone = t.dd < 0 ? 'danger' : 'warn'; }
      return card({ title: x.name, right: x.unpaid ? `미수 ${won(x.unpaid)}` : '', rightTone: 'warn', sub: sub.join(' · '), meta, metaTone: tone,
        sel: st.wide && x.name === st.cliSel, onClick: () => { st.cliSel = x.name; render(); if (!st.wide) window.scrollTo(0, 0); } });
    }) : [h('div', 'empty', '맞는 거래처가 없습니다')]));
  };
  b.append(searchBox('이름·상호·연락처', st.cliQ, (v) => { st.cliQ = v; draw(); }), chips, list); draw();
}
function viewClientDetail(b) {
  const x = curClient();
  if (!x) { b.append(h('div', 'empty', '왼쪽에서 거래처를 고르세요')); return; }
  dhead(b, x.name, badge(x.kind || '개인', 'teal'), '거래처', () => { st.cliSel = null; render(); });
  const info = h('div', 'info');
  const add = (k, v) => { if (v) info.append(h('div', 'k', k), h('div', 'v', v)); };
  add('대표자', x.rep); add('담당자', [x.contact, x.phone].filter(Boolean).join(' · ')); add('관할', x.court); add('메모', x.memo);
  if (info.children.length) b.append(info);
  const tl = telLinks(x.phone);
  if (tl.length) b.append(acts(...tl));
  const open = (x.cases || []).map(k => st.data.cases.find(c => c.k === k)).filter(c => c && !/완료/.test(c.stage));
  sec(b, '진행 중인 사건');
  if (!open.length) b.append(h('div', 'empty small', '진행 중인 사건이 없습니다'));
  for (const c of open) {
    const n = c.next ? nextLabel(c.next).replace(/(\d+)월 (\d+)일/, (m, a, d) => `${a}/${d}`) : c.acc ? `${+c.acc.slice(5, 7)}/${+c.acc.slice(8, 10)} 수임` : '';
    b.append(card({ title: c.name || c.cat, right: c.stage, rightTone: stageTone(c.stage), sub: [c.cat, n].filter(Boolean).join(' · '), onClick: () => openCase(c.k) }));
  }
  if ((x.bills || []).length) {
    sec(b, '미수금');
    const tot = x.bills.reduce((s, r) => s + r.total, 0), un = x.bills.reduce((s, r) => s + r.unpaid, 0);
    b.append(tbl([{ label: '사건', w: '1.6fr' }, { label: '청구', w: '1fr', r: true }, { label: '미수', w: '1fr', r: true }],
      x.bills.map(r => [r.name, won(r.total), { t: won(r.unpaid), cls: 'warn' }]), ['합계', won(tot), { t: won(un), cls: 'warn' }]));
  }
  note(b, '사업자번호·주민번호 같은 고유번호는 패드에 오지 않습니다. 고치기는 PC에서.');
}

// ---------------------------------------------------------------- 사건부(보기만)
function viewCasebook(b) {
  header(b, '사건부');
  const rows = st.data.casebook || [];
  if (!rows.length) { b.append(h('div', 'empty', '사건부 자료가 없습니다')); return; }
  const years = [...new Set(rows.map(r => r.date.slice(0, 4)))].sort().reverse();
  st.cbYear = years.includes(st.cbYear) ? st.cbYear : years[0];
  b.append(chipRow(years.map(y => [y, y + '년']), st.cbYear, (y) => { st.cbYear = y; st.cbMonth = null; render(); }));
  const closed = st.data.casebook_closed || [];
  const months = [...new Set(rows.filter(r => r.date.startsWith(st.cbYear)).map(r => r.date.slice(0, 7)))].sort().reverse();
  if ((st.wide && !months.includes(st.cbMonth)) || (st.cbMonth && !months.includes(st.cbMonth))) st.cbMonth = st.wide ? months[0] : null;
  const list = h('div', 'stack');
  for (const ym of months) {
    const these = rows.filter(r => r.date.startsWith(ym));
    const fee = these.reduce((s, r) => s + (r.fee || 0), 0);
    const shut = closed.includes(ym);
    list.append(card({ title: `${+ym.slice(5)}월`, right: shut ? '🔒 마감' : '진행 중', rightTone: shut ? 'dim' : '',
      sub: `${these.length}건 · 보수 ${won(fee)}`, sel: st.wide && st.cbMonth === ym,
      onClick: () => { st.cbMonth = ym; st.cbKind = 'all'; render(); if (!st.wide) window.scrollTo(0, 0); } }));
  }
  b.append(list);
}
function viewBookMonth(b) {
  const ym = st.cbMonth;
  if (!ym) { b.append(h('div', 'empty', '왼쪽에서 달을 고르세요')); return; }
  const shut = (st.data.casebook_closed || []).includes(ym);
  dhead(b, `${ym.slice(0, 4)}년 ${+ym.slice(5)}월 사건부`, shut ? badge('마감', 'dim') : badge('진행 중', 'warn'), '사건부', () => { st.cbMonth = null; render(); });
  const all = (st.data.casebook || []).filter(r => r.date.startsWith(ym)).sort((a, z) => (+a.no || 0) - (+z.no || 0) || a.date.localeCompare(z.date));
  const kinds = { all: ['전체', () => true], reg: ['등기', r => r.kind === '등기신청'], etc: ['송무(법인)', r => r.kind !== '등기신청'] };
  st.cbKind = st.cbKind || 'all';
  b.append(chipRow(Object.entries(kinds).map(([k, [l, f]]) => [k, `${l} ${all.filter(f).length}`]), st.cbKind, (k) => { st.cbKind = k; render(); }));
  const rows = all.filter(kinds[st.cbKind][1]);
  const fee = rows.reduce((s, r) => s + (r.fee || 0), 0);
  b.append(tbl([{ label: '번호', w: '64px' }, { label: '수임일', w: '76px' }, { label: '위임인', w: '1.3fr' }, { label: '사건명', w: '1.3fr' }, { label: '보수', w: '100px', r: true }],
    rows.map(r => [String(r.no || ''), r.date.slice(5), r.client, r.name, won(r.fee)]),
    ['', '', '', { t: `${+ym.slice(5)}월 합계 (${rows.length}건)`, cls: 'b' }, { t: won(fee), cls: 'b' }]));
  note(b, '번호는 수임일 순입니다. 마감한 달은 PC에서만 풉니다. 주민번호는 패드에 오지 않습니다.');
}

// ---------------------------------------------------------------- 견적(1.0.600 간단히: 매매·증여·상속·근저당 설정, 금액 하나 — 계산은 PC 비용산출과 같은 식)
function quoteItems() { const g = ((st.data.quote_kinds || {}).groups || [])[0]; return (g && g.items) || []; }
function curQuoteKind() { const its = quoteItems(); return its.find(it => it.eid === st.qEid) || (its.length ? its[0] : null); }
function korMoney(n) {                       // 350000000 → '3억 5천만원'
  n = Math.floor(n || 0);
  if (!n) return '';
  const unit = (x) => { const th = Math.floor(x / 1000), hu = Math.floor(x % 1000 / 100), te = Math.floor(x % 100 / 10), on = x % 10;
    return [th ? th + '천' : '', hu ? hu + '백' : '', te ? te + '십' : '', on ? String(on) : ''].join(''); };
  const eok = Math.floor(n / 1e8), man = Math.floor(n % 1e8 / 1e4), won1 = n % 1e4;
  const parts = [eok ? unit(eok) + '억' : '', man ? unit(man) + '만' : '', won1 ? unit(won1) : ''].filter(Boolean);
  return parts.join(' ') + '원';
}
// ---------------------------------------------------------------- 견적 카카오톡으로 보내기(1.0.696)
// 카카오 유료 알림톡이 아니라 기기의 [공유] 창 — 카카오톡과 받을 사람은 직접 고른다(비용·발송 업체 없음).
// 대표님 결정: 견적서(직인·통장사본) 대신 간단한 '예상 비용' 그림(JPG) 한 장 — 이 기기가 직접 그려 PC가 꺼져 있어도 됨.
const IMG_FONT = '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';
function quoteImage(q, label, to) {
  const W = 1080, P = 72, info = st.data.office_info || { name: st.data.office || '' };
  const rows = (q.rows || []).filter(r => r.amount);
  const cv = document.createElement('canvas');
  const H = 900 + rows.length * 84;                 // 넉넉히 그린 뒤 내용만큼 잘라 낸다
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const font = (px, w) => { c.font = `${w || 400} ${px}px ${IMG_FONT}`; };
  const text = (t, x, y, px, color, w, align) => { font(px, w); c.fillStyle = color; c.textAlign = align || 'left'; c.textBaseline = 'alphabetic'; c.fillText(t, x, y); };
  const fit = (t, px, w, maxW) => { font(px, w); let s2 = t; while (s2.length > 2 && c.measureText(s2).width > maxW) s2 = s2.slice(0, -2); return s2 === t ? t : s2 + '…'; };
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H);
  let y = P + 20;
  c.fillStyle = '#2563eb'; c.beginPath(); c.arc(P + 9, y - 10, 9, 0, 7); c.fill();
  text(fit(info.name || '', 30, 600, W - 2 * P - 40), P + 30, y, 30, '#6b7280', 600);
  text(today().replace(/-/g, '. ') + '.', W - P, y, 28, '#9aa3b2', 400, 'right');
  y += 76; text('예상 비용 안내', P, y, 58, '#1f2937', 800);
  if (to) { y += 66; text(fit(`${to} 님`, 36, 700, W - 2 * P), P, y, 36, '#1f2937', 700); }
  y += 54; text(fit(label, 32, 500, W - 2 * P), P, y, 32, '#6b7280', 500);
  // 합계 칸
  y += 34;
  c.fillStyle = '#eaf1ff'; c.beginPath(); c.roundRect(P, y, W - 2 * P, 150, 24); c.fill();
  text('예상 총 비용 (부가세 포함)', P + 36, y + 62, 30, '#1d4ed8', 600);
  text(`${won(q.total)}원`, W - P - 36, y + 118, 64, '#1d4ed8', 800, 'right');
  y += 150 + 40;
  for (const r of rows) {
    text(fit(r.label, 34, 500, W - 2 * P - 300), P + 8, y + 50, 34, '#1f2937', 500);
    text(`${won(r.amount)}원`, W - P - 8, y + 50, 34, '#1f2937', 700, 'right');
    y += 84; c.fillStyle = '#e5e9f0'; c.fillRect(P, y - 4, W - 2 * P, 2);
  }
  y += 44; text('※ 세금·채권 시세에 따라 달라질 수 있는 예상 금액입니다.', P + 8, y, 26, '#6b7280', 400);
  // 1.0.699 대표님: 입금 계좌는 넣지 않음(예상 금액 그대로 입금하면 정산이 꼬임)
  if (info.phone) { y += 64; text(fit(`${info.name || ''}  ${info.phone}`, 28, 600, W - 2 * P), W - P, y, 28, '#1f2937', 600, 'right'); }
  const out = document.createElement('canvas');
  out.width = W; out.height = Math.min(H, Math.ceil(y + P));
  out.getContext('2d').drawImage(cv, 0, 0);
  return new Promise((ok, no) => out.toBlob(b => b ? ok(new File([b], `예상비용_${label.replace(/[\\/:*?"<>|\s]+/g, '')}.jpg`, { type: 'image/jpeg' })) : no(new Error('그림을 만들지 못함')), 'image/jpeg', 0.9));
}
// 1.0.701 사건의 비용내역서 간략본(PC [사진으로(카톡)]과 같은 모양) — 받을 금액·보수·공과금·기타·받은 돈·남은 금액
function caseImage(c) {
  const W = 1080, P = 72, info = st.data.office_info || { name: st.data.office || '' };
  const sum = (k) => (c.costs || []).filter(x => x.kind === k).reduce((a, x) => a + (x.amount || 0), 0);
  const names = (k) => (c.costs || []).filter(x => x.kind === k && x.amount > 0).map(x => x.item).join(' · ');
  const pub = sum('공과금'), etc = sum('기타비용');
  const feePos = (c.costs || []).filter(x => x.kind === '수수료' && x.amount > 0).reduce((a, x) => a + x.amount, 0);
  const disc = -(c.costs || []).filter(x => x.kind === '수수료' && x.amount < 0).reduce((a, x) => a + x.amount, 0);
  const rows = disc ? [['보수', feePos, names('수수료')], ['할인', -disc, '']]          // 1.0.703 할인이 있으면 보수·할인·부가세 따로
    : [['보수 (부가세 포함)', (c.total || 0) - pub - etc, names('수수료')]];
  if (disc) { const vat = (c.total || 0) - pub - etc - (feePos - disc); if (vat) rows.push(['부가세', vat, '']); }
  if (pub) rows.push(['공과금', pub, names('공과금')]);
  if (etc) rows.push(['기타비용', etc, names('기타비용')]);
  const cv = document.createElement('canvas'); const H = 1100 + rows.length * 120;
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const font = (px, w) => { g.font = `${w || 400} ${px}px ${IMG_FONT}`; };
  const text = (t, x, y, px, color, w, align) => { font(px, w); g.fillStyle = color; g.textAlign = align || 'left'; g.fillText(t, x, y); };
  const fit = (t, px, w, maxW) => { font(px, w); let s2 = t || ''; while (s2.length > 2 && g.measureText(s2).width > maxW) s2 = s2.slice(0, -2); return s2 === (t || '') ? s2 : s2 + '…'; };
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  let y = P + 20;
  g.fillStyle = '#2563eb'; g.beginPath(); g.arc(P + 9, y - 10, 9, 0, 7); g.fill();
  text(fit(info.name || '', 30, 600, W - 2 * P - 300), P + 30, y, 30, '#6b7280', 600);
  text(today().replace(/-/g, '. ') + '.', W - P, y, 28, '#9aa3b2', 400, 'right');
  y += 76; text('비용내역서', P, y, 58, '#1f2937', 800);
  if (c.client) { y += 66; text(fit(`${c.client} 님`, 36, 700, W - 2 * P), P, y, 36, '#1f2937', 700); }
  y += 54; text(fit([c.name, c.cat].filter(Boolean).join(' · '), 30, 400, W - 2 * P), P, y, 30, '#6b7280', 400);
  y += 34; g.fillStyle = '#eaf1ff'; g.beginPath(); g.roundRect(P, y, W - 2 * P, 150, 24); g.fill();
  text('받을 금액 합계 (부가세 포함)', P + 36, y + 62, 30, '#1d4ed8', 600);
  text(`${won(c.total || 0)}원`, W - P - 36, y + 122, 62, '#1d4ed8', 800, 'right');
  y += 150 + 30;
  for (const [l, a, n] of rows) {
    const col = a < 0 ? '#047857' : '#1f2937';
    text(l, P + 8, y + 40, 36, col, 700); text(`${a < 0 ? '−' : ''}${won(Math.abs(a))}원`, W - P - 8, y + 40, 36, col, 700, 'right');
    if (n) { text(fit(n, 26, 400, W - 2 * P - 16), P + 8, y + 84, 26, '#9aa3b2', 400); y += 112; } else y += 66;
    g.fillStyle = '#e5e9f0'; g.fillRect(P, y, W - 2 * P, 2); y += 10;
  }
  if (c.paid) {
    const rest = (c.total || 0) - c.paid;
    y += 50; text('받은 돈', P + 8, y, 34, '#6b7280', 400); text(`${won(c.paid)}원`, W - P - 8, y, 34, '#6b7280', 400, 'right');
    y += 64; const col = rest > 0 ? '#b45309' : '#1f2937';
    text(rest >= 0 ? '남은 금액' : '더 받은 금액', P + 8, y, 38, col, 700); text(`${won(Math.abs(rest))}원`, W - P - 8, y, 40, col, 800, 'right');
  }
  y += 70; text('※ 자세한 비용내역서가 필요하시면 요청해 주세요.', P + 8, y, 27, '#6b7280', 400);
  if (info.phone) { y += 70; text(fit(`${info.name || ''}  ${info.phone}`, 28, 600, W - 2 * P), W - P, y, 28, '#1f2937', 600, 'right'); }
  const out = document.createElement('canvas'); out.width = W; out.height = Math.min(H, Math.ceil(y + P));
  out.getContext('2d').drawImage(cv, 0, 0);
  return new Promise((ok, no) => out.toBlob(b => b ? ok(new File([b], `비용내역서_${(c.client || '').replace(/[\\/:*?"<>|\s]+/g, '')}.jpg`, { type: 'image/jpeg' })) : no(new Error('그림을 만들지 못함')), 'image/jpeg', 0.9));
}
function prepCaseImage(c) {
  st.cimg = st.cimg || {};
  const k = `${c.k}|${c.total}|${c.paid}|${(c.costs || []).length}`;
  if (st.cimg.k === k) return;
  st.cimg = { k, file: null };
  caseImage(c).then(f => { if (st.cimg.k === k) st.cimg.file = f; }).catch(() => {});
}
async function shareCase(c) {
  const f = st.cimg && st.cimg.file;
  if (f && navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') toast('공유하지 못했습니다: ' + e.message, true); }
    return;
  }
  prepCaseImage(c);
  toast(f ? '이 기기에서는 그림 공유가 안 됩니다.' : '그림을 만드는 중입니다. 잠시 뒤 다시 누르세요.', !!f);
}
// 공유 창은 누른 순간에 열어야 해서(아이폰) 그림은 결과가 나올 때 미리 만들어 둔다
function prepImage(q, label, to) {
  st.qimg = st.qimg || {};
  if (!q) return;
  const k = `${q.total}|${label}|${to || ''}|${(q.rows || []).map(r => r.amount).join(',')}`;
  if (st.qimg.k === k) return;
  st.qimg = { k, file: null };
  quoteImage(q, label, to).then(f => { if (st.qimg.k === k) st.qimg.file = f; }).catch(() => {});
}
function quoteText(q, label, to) {
  const info = st.data.office_info || { name: st.data.office || '' };
  const L = [`[${info.name || '렉스노트'}] 예상 비용 안내`, to ? `${to} 님` : '', label, ''].filter((x, i) => x || i === 3);
  for (const r of (q.rows || []).filter(r => r.amount)) L.push(`· ${r.label}  ${won(r.amount)}원`);
  L.push('', `예상 총 비용 ${won(q.total)}원 (부가세 포함)`, '※ 세금·채권 시세에 따라 달라질 수 있습니다.');
  if (info.phone) L.push(`문의 ${info.phone}`);
  return L.join('\n');
}
function shareBox(getQ, getLabel) {               // [받는 분] 칸 + [카카오톡으로 보내기] — 제목도 누를 때의 것(1.0.717: 만들 때 값이면 금액이 빠졌음)
  const box = h('div', 'stack');
  const to = h('input', 'fi'); to.placeholder = '받는 분 (예: 홍길동, 비우면 빼고 보냄)'; to.value = st.qTo || ''; to.maxLength = 30;
  to.oninput = () => { st.qTo = to.value.trim(); const q = getQ(); if (q) prepImage(q, getLabel(), st.qTo); };
  const go = btn('카카오톡으로 보내기', 'share-btn', async () => {
    const q = getQ(), label = getLabel();
    if (!q) { toast('먼저 견적을 계산하세요.', true); return; }
    prepImage(q, label, st.qTo);                      // 그림이 지금 내용 것이 아니면 비우고 다시 그린다(그때는 아래에서 글로)
    const f = st.qimg && st.qimg.file;
    if (f && navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') toast('공유하지 못했습니다: ' + e.message, true); }
      return;
    }
    const t = quoteText(q, label, st.qTo);            // 그림을 못 보내는 기기·아직 그리는 중이면 글로
    if (navigator.share) { try { await navigator.share({ text: t }); } catch (e) { /* 취소 */ } return; }
    try { await navigator.clipboard.writeText(t); toast('글을 복사했습니다. 카카오톡에 붙여 넣으세요.'); } catch (e) { toast('복사하지 못했습니다.', true); }
  });
  box.append(to, go, h('div', 'small', '예상 비용을 그림 한 장으로 만들어 공유 창을 엽니다. 카카오톡과 받을 사람을 고르세요. 직인·통장사본은 들어가지 않습니다.'));
  const q = getQ(); if (q) prepImage(q, getLabel(), st.qTo);
  return box;
}

// 1.0.694 견적은 먼저 중계 서버가 바로 계산(PC 비용산출과 같은 코드·PC가 올린 설정, PC가 꺼져 있어도).
// 서버가 못 하면(아직 설정이 없음·연결 안 됨) 예전처럼 PC에 맡긴다. 견적서 PDF는 늘 PC가 만든다.
async function serverQuote(key, body) {
  st.sq = st.sq || {};
  try { const q = await api('POST', '/v1/quote', body, st.reg.token); st.sq[key] = q; return q; }
  catch (e) { if (e.status === 400) { st.sq[key] = { error: e.message }; return st.sq[key]; } return null; }
}
const sqHit = (key) => { const q = (st.sq || {})[key]; return q && !q.error ? q : null; };
const sqErr = (key) => { const q = (st.sq || {})[key]; return q && q.error ? q.error : ''; };
function quoteKey(eid, v) { return JSON.stringify({ eid, amount: v.amount || 0, kind: eid === 'mt_set' ? '' : (v.kind || '주택') }); }
function viewQuoteKinds(b) {
  if (st.wide && padCat()) return viewPadKinds(b);   // 1.0.693 패드는 자세한 견적
  if (!st.wide) return viewQuoteForm(b);       // 휴대폰: 위 네 칸 탭 + 같은 판
  header(b, '견적');
  const its = quoteItems();
  if (!its.length) { b.append(h('div', 'empty', 'PC가 아직 견적 종류를 보내지 않았습니다(PC 렉스노트를 새 판으로)')); return; }
  b.append(h('div', 'sec', '금액 하나만 넣으면 됩니다'));
  const cur = curQuoteKind();
  for (const it of its) {
    const c = h('div', 'card tap slim' + (cur && cur.eid === it.eid ? ' sel' : ''), h('div', 'title', it.label));
    c.onclick = () => { st.qEid = it.eid; render(); };
    b.append(c);
  }
}
function viewQuoteForm(b) {
  if (st.wide && padCat()) return viewPadForm(b);
  const its = quoteItems();
  const it = curQuoteKind();
  if (!it) { if (!st.wide) header(b, '견적'); b.append(h('div', 'empty', 'PC가 아직 견적 종류를 보내지 않았습니다(PC 렉스노트를 새 판으로)')); return; }
  st.qIn = st.qIn || {};
  const v = st.qIn[it.eid] ||= { amount: 0, kind: '주택' };
  const wrap = h('div', 'stack qsimple');
  b.append(wrap);
  if (st.wide) wrap.append(h('div', 'dhead', h('h1', null, it.label)));
  else {
    wrap.append(h('div', 'dhead', h('h1', null, '견적')));
    const seg = h('div', 'qseg');
    for (const x of its) { const s = h('button', 'qseg-b' + (x.eid === it.eid ? ' on' : ''), x.short || x.label); s.type = 'button'; s.onclick = () => { st.qEid = x.eid; render(); }; seg.append(s); }
    wrap.append(seg);
  }
  // 금액 칸(큰 글자·오른쪽 정렬·아래 한글 읽기)
  const box = h('label', 'qamt');
  const inp1 = h('input', 'qamt-i'); inp1.inputMode = 'numeric'; inp1.value = v.amount ? won(v.amount) : ''; inp1.placeholder = '0';
  const read = h('div', 'qamt-k', korMoney(v.amount));
  box.append(h('div', 'qamt-l', it.amount_label || '금액'), h('div', 'qamt-row', inp1, h('span', 'qamt-u', '원')), read);
  wrap.append(box);
  let timer = null;
  inp1.addEventListener('input', () => {
    const n = digits(inp1.value); inp1.value = n ? won(n) : ''; v.amount = n; read.textContent = korMoney(n);
    drawResult(); clearTimeout(timer); timer = setTimeout(() => autoAsk(), 1200);        // 입력이 멈추면 PC에 계산을 맡긴다
  });
  if (it.form === 'acq') {
    const kinds = (st.data.quote_kinds || {}).kinds || [['주택', '주택'], ['그 밖의 건물', '주택 외 (토지·상가)']];
    const seg = h('div', 'qkind');
    for (const [k, l] of kinds) { const s = h('button', 'qkind-b' + (v.kind === k ? ' on' : ''), l); s.type = 'button'; s.onclick = () => { v.kind = k; render(); autoAsk(); }; seg.append(s); }
    wrap.append(seg);
  }
  const res = h('div', 'qres');
  wrap.append(res);
  const imgLabel = () => it.label + (v.amount ? ` · ${it.amount_label || '금액'} ${korMoney(v.amount)}` : '');
  const req = (pdf) => {
    const r = { t: 'quote', eid: it.eid, amount: v.amount, vat: true };
    if (it.form === 'acq') r.kind = v.kind;
    if (pdf) r.pdf = true;
    return r;
  };
  async function ask(pdf) {
    if (!v.amount) { toast('금액을 넣으세요.', true); return; }
    st.qWait = quoteKey(it.eid, v);
    await send(req(pdf), pdf ? `견적서 PDF ${it.label}` : `견적 ${it.label}`, !pdf);
    drawResult();
  }
  function autoAsk() {
    const k = quoteKey(it.eid, v);
    if (!v.amount || found() || st.qWait === k || sqErr(k)) return;
    const body = { eid: it.eid, amount: v.amount, vat: true };
    if (it.form === 'acq') body.kind = v.kind;
    serverQuote(k, body).then(q => { if (q) drawResult(); else ask(false).catch(() => {}); });
  }
  function found() {
    const key = quoteKey(it.eid, v);
    const pcq = [...(st.data.quotes || [])].reverse().find(q => q.eid === it.eid && q.in &&
      quoteKey(it.eid, { amount: digits(q.in.amount), kind: q.in.kind || '주택' }) === key);
    return (pcq && pcq.pdf) ? pcq : (sqHit(key) || pcq);       // 견적서 PDF를 만든 PC 답이 있으면 그것(저장 경로 표시)
  }
  function drawResult() {
    const q = found();
    const head = h('div', 'qres-h', h('div', 'qres-t', '예상 총 비용'), h('div', 'qres-v', q ? won(q.total) + '원' : (v.amount ? '…' : '—')));
    const lines = h('div', 'qres-l');
    if (q) for (const r of q.rows) lines.append(h('div', 'qres-r', h('span', null, r.label), h('span', null, won(r.amount))));
    else lines.append(h('div', 'qres-wait', !v.amount ? '금액을 넣으면 PC 비용산출과 같은 식으로 계산합니다.'
      : sqErr(quoteKey(it.eid, v)) ? '계산하지 못했습니다: ' + sqErr(quoteKey(it.eid, v))
      : st.qWait === quoteKey(it.eid, v) ? 'PC가 계산하고 있습니다… (10초쯤)' : '계산하고 있습니다…'));
    res.replaceChildren(head, lines);
    if (q && q.pdf) res.append(h('div', 'small ok-t', `PC에 견적서 PDF를 저장했습니다 · ${q.pdf}`));
    if (q) prepImage(q, imgLabel(), st.qTo);
  }
  drawResult();
  const where = ((st.data.quote_kinds || {}).region) || '';
  const tip = it.form === 'acq'
    ? `소재지는 사무소 설정${where ? '(' + where + ')' : ''}을 씁니다. 채권은 ${it.eid === 're_buy' ? '매매가로 어림합니다' : '이 금액으로 계산합니다'}. 주택 수·감면 같은 세부 조건은 PC 비용산출에서.`
    : '세율·채권·보수는 PC 비용산출과 같은 계산식입니다. 세부 조건은 PC 비용산출에서.';
  const pdfBtn = btn('PC에서 견적서 PDF 만들기', 'wide-btn sub', () => ask(true).catch(e => toast('보내지 못했습니다: ' + e.message, true)));
  const share = shareBox(found, imgLabel);
  if (st.wide) { note(wrap, tip); wrap.append(share, pdfBtn); } else { wrap.append(share, pdfBtn); note(wrap, tip); }
  if (!found()) setTimeout(() => autoAsk(), 300);
}

// ---------------------------------------------------------------- 패드 자세한 견적(1.0.693, Figma 8-B)
// 휴대폰은 위 간단 견적 그대로. 패드(넓은 화면)는 PC 비용산출 종류 전부 + 그 종류에 맞는 조건 칸 → PC가 같은 계산으로 줄마다 돌려준다.
function padCat() { const p = (st.data.quote_kinds || {}).pad; return p && p.length ? p : null; }
function padTab() { const p = padCat(); return p.find(t => t.items.some(i => i.eid === st.pqEid)) || p.find(t => t.tab === st.pqTab) || p[0]; }
function padAll() { return padCat().flatMap(t => t.items.map(it => Object.assign({ tab: t.tab }, it))); }
function padCur() { const all = padAll(); return all.find(it => it.eid === st.pqEid) || all.find(it => it.eid === padTab().common[0]) || all[0]; }
function padVal(it) {
  st.pqIn = st.pqIn || {};
  if (!st.pqIn[it.eid]) {
    const x = {};
    for (const f of it.fields) {
      if (f.type === 'kind') x[f.key] = '주택';
      else if (f.type === 'region') x[f.key] = ((st.data.quote_kinds || {}).region) || '그 밖의 지역';
      else if (f.type === 'houses' || f.key === 'count' || f.key === 'parcels') x[f.key] = 1;
      else if (f.key === 'parties') x[f.key] = 2;
      else if (f.key === 'officers') x[f.key] = 1;
      else if (f.key === 'electronic') x[f.key] = true;
    }
    st.pqIn[it.eid] = { x, more: false };
  }
  return st.pqIn[it.eid];
}
function padKey(eid, x) {
  const o = {}; for (const k of Object.keys(x).sort()) { const v = x[k]; if (v !== '' && v != null && v !== 0 && v !== false) o[k] = v; }
  return JSON.stringify({ eid, x: o });
}
function viewPadKinds(b) {
  header(b, '견적');
  const cat = padCat();
  const tab = padTab();
  const seg = h('div', 'qkind pq-tabs');
  for (const t of cat) { const s = h('button', 'qkind-b' + (t.tab === tab.tab ? ' on' : ''), t.tab === '상업등기' ? '상업' : t.tab === '부동산등기' ? '부동산' : t.tab); s.type = 'button'; s.onclick = () => { st.pqTab = t.tab; st.pqQ = ''; st.pqEid = t.common[0] || (t.items[0] || {}).eid; render(); }; seg.append(s); }
  b.append(seg);
  b.append(searchBox('종류 찾기 (예: 말소, 가등기)', st.pqQ, (v) => { st.pqQ = v; drawList(); }));
  const listWrap = h('div', 'stack');
  b.append(listWrap);
  const cur = padCur();
  function group(title, items) {
    if (!items.length) return;
    listWrap.append(h('div', 'sec', title));
    const box = h('div', 'pq-list');
    for (const it of items) {
      const r = h('button', 'pq-li' + (cur && cur.eid === it.eid ? ' on' : ''), it.label); r.type = 'button';
      r.onclick = () => { st.pqEid = it.eid; st.pqTab = it.tab || tab.tab; render(); };
      box.append(r);
    }
    listWrap.append(box);
  }
  function drawList() {
    listWrap.replaceChildren();
    const q = (st.pqQ || '').trim();
    if (q) { group('찾은 종류', padAll().filter(it => hasWords(it.label, q))); return; }
    const common = tab.common.map(e => tab.items.find(it => it.eid === e)).filter(Boolean);
    group('자주 쓰는 것', common.map(it => Object.assign({ tab: tab.tab }, it)));
    group('그 밖의 종류', tab.items.filter(it => !tab.common.includes(it.eid)).map(it => Object.assign({ tab: tab.tab }, it)));
  }
  drawList();
  note(b, '휴대폰은 매매·증여·상속·근저당 네 가지, 금액 하나만 넣는 간단한 견적입니다.');
}
function viewPadForm(b) {
  const it = padCur();
  if (!it) { b.append(h('div', 'empty', '왼쪽에서 종류를 고르세요')); return; }
  const v = padVal(it);
  const x = v.x;
  const wrap = h('div', 'stack pq');
  b.append(wrap);
  wrap.append(h('div', 'dhead', h('h1', null, it.label), h('span', 'pq-chip', 'PC 비용산출과 같은 계산')));
  const grid = h('div', 'pq-grid');
  const kinds = (st.data.quote_kinds || {}).all_kinds || ['주택', '토지', '농지', '그 밖의 건물'];
  const regions = (st.data.quote_kinds || {}).regions || ['서울특별시·광역시', '그 밖의 지역'];
  let timer = null;
  const changed = () => { drawResult(); clearTimeout(timer); timer = setTimeout(() => autoAsk(), 1200); };
  function segOf(opts, key, labels) {
    const s = h('div', 'pq-seg');
    const draw = () => s.replaceChildren(...opts.map((o, i) => {
      const bt = h('button', 'pq-sb' + (x[key] === o ? ' on' : ''), labels ? labels[i] : o); bt.type = 'button';
      bt.onclick = () => { x[key] = o; draw(); changed(); };
      return bt;
    }));
    draw();
    return s;
  }
  function field(f) {
    const box = h('div', 'pq-f' + (f.type === 'money' && f.key === 'amount' ? ' main' : ''));
    box.append(h('div', 'pq-l', f.label));
    if (f.type === 'money') {
      const e = h('input', 'pq-in money'); e.inputMode = 'numeric'; e.placeholder = '0원'; e.value = x[f.key] ? won(x[f.key]) + '원' : '';
      const read = h('div', 'pq-k', korMoney(x[f.key]));
      e.addEventListener('input', () => { const n = digits(e.value); e.value = n ? won(n) : ''; x[f.key] = n; read.textContent = korMoney(n); changed(); });
      e.addEventListener('blur', () => { if (x[f.key]) e.value = won(x[f.key]) + '원'; });
      e.addEventListener('focus', () => { e.value = x[f.key] ? won(x[f.key]) : ''; });
      box.append(e, read);
    } else if (f.type === 'int') {
      const row = h('div', 'pq-step');
      const val = h('span', 'pq-n', String(x[f.key] || 1));
      const mk = (t, d) => { const bt = h('button', 'pq-pm', t); bt.type = 'button'; bt.onclick = () => { x[f.key] = Math.max(1, Math.min(99, (x[f.key] || 1) + d)); val.textContent = x[f.key]; changed(); }; return bt; };
      row.append(mk('−', -1), val, mk('+', 1));
      box.append(row);
    } else if (f.type === 'bool') {
      const sw = h('button', 'pq-sw' + (x[f.key] ? ' on' : ''), h('span', 'pq-knob'), h('span', 'pq-swl', x[f.key] ? '예' : '아니요')); sw.type = 'button';
      sw.onclick = () => { x[f.key] = !x[f.key]; sw.classList.toggle('on', !!x[f.key]); sw.lastChild.textContent = x[f.key] ? '예' : '아니요'; changed(); };
      box.append(sw);
    } else if (f.type === 'kind') box.append(segOf(kinds, f.key));
    else if (f.type === 'region') box.append(segOf(regions, f.key, regions.map(r => r === '서울특별시·광역시' ? '서울·광역시' : r)));
    else if (f.type === 'houses') box.append(segOf([1, 2, 3, 4], f.key, ['1', '2', '3', '4 이상']));
    else if (f.type === 'text') {
      const e = h('input', 'pq-in'); e.placeholder = '비우면 한 사람이 전부'; e.value = x[f.key] || '';
      e.oninput = () => { x[f.key] = e.value.replace(/[^0-9/., ]/g, ''); changed(); };
      box.append(e);
    }
    return box;
  }
  const main = it.fields.filter(f => !f.more), more = it.fields.filter(f => f.more);
  for (const f of main) grid.append(field(f));
  wrap.append(grid);
  if (more.length) {
    const tog = h('button', 'pq-more', (v.more ? '－ 조건 접기' : '＋ 조건 더 보기: ') + (v.more ? '' : more.map(f => f.label).join(' · '))); tog.type = 'button';
    tog.onclick = () => { v.more = !v.more; render(); };
    wrap.append(tog);
    if (v.more) { const g2 = h('div', 'pq-grid'); for (const f of more) g2.append(field(f)); wrap.append(g2); }
  }
  const res = h('div', 'qres pq-res');
  wrap.append(res);
  const needAmt = it.fields.some(f => f.need);         // 금액이 없어도 계산되는 종류(답변서·표시변경 등)는 비워도 됨
  const ready = () => !needAmt || !!x.amount;
  const imgLabel = () => it.label + (x.amount ? ` · ${korMoney(x.amount)}` : '');
  const key = () => padKey(it.eid, x);
  const found = () => { const pcq = [...(st.data.quotes || [])].reverse().find(q => q.qk === key()); return (pcq && pcq.pdf) ? pcq : (sqHit(key()) || pcq); };
  async function ask(pdf) {
    if (!ready()) { toast('금액을 넣으세요.', true); return; }
    const k = key();
    st.qWait = k;
    const r = { t: 'quote', eid: it.eid, detail: true, x: Object.assign({}, x), vat: true, qk: k };
    if (pdf) r.pdf = true;
    setTimeout(() => { if (st.qWait === k && !found()) { st.qWait = null; st.qLate = k; if (st.pqRedraw) st.pqRedraw(); } }, 40000);
    try { await send(r, pdf ? `견적서 PDF ${it.label}` : `견적 ${it.label}`, !pdf); }
    catch (e) { if (st.qWait === k) st.qWait = null; drawResult(); throw e; }
    drawResult();
  }
  function autoAsk() {
    const k = key();
    if (!ready() || found() || st.qWait === k || sqErr(k)) return;
    serverQuote(k, { eid: it.eid, detail: true, x: Object.assign({}, x), vat: true })
      .then(q => { if (st.pqRedraw) st.pqRedraw(); if (!q) ask(false).catch(() => {}); });
  }
  function drawResult() {
    const q = found();
    const head = h('div', 'qres-h', h('div', 'qres-t', '예상 총 비용'), h('div', 'qres-v', q ? won(q.total) + '원' : (ready() ? '…' : '—')));
    const lines = h('div', 'qres-l');
    if (q && q.lines) {
      for (const g of ['공과금', '실비', '보수']) {
        const ls = q.lines.filter(l => l.group === g);
        if (!ls.length) continue;
        lines.append(h('div', 'pq-g', g));
        for (const l of ls) lines.append(h('div', 'qres-r', h('span', null, l.label + (l.detail ? ' · ' + l.detail : '')), h('span', null, won(l.amount))));
      }
    } else lines.append(h('div', 'qres-wait', !ready() ? '금액을 넣으면 PC 비용산출과 같은 식으로 계산합니다.'
      : sqErr(key()) ? '계산하지 못했습니다: ' + sqErr(key())
      : st.qWait === key() ? 'PC가 계산하고 있습니다… (10초쯤)'
      : st.qLate === key() ? 'PC 답이 없습니다. 사무실 PC 렉스노트가 켜져 있는지 보고 [다시 계산]을 누르세요.' : '계산하고 있습니다…'));
    res.replaceChildren(head, lines);
    if (!q && st.qLate === key()) res.append(btn('다시 계산', 'sub', () => { st.qLate = null; ask(false).catch(() => {}); }));
    if (q && q.pdf) res.append(h('div', 'small ok-t', `PC에 견적서 PDF를 저장했습니다 · ${q.pdf}`));
    if (q) prepImage(q, imgLabel(), st.qTo);
  }
  drawResult();
  st.pqRedraw = drawResult;                       // 입력 중엔 화면 전체 대신 결과 칸만 새로 그림(키보드가 닫히지 않게)
  const bd = ((found() || {}).bond) || {};
  note(wrap, '세율·채권·보수는 PC 비용산출과 같은 계산입니다' + (bd.date ? ` · 채권 할인율은 PC가 받은 시세(${bd.date})` : '') + '. 그 밖의 조건은 PC 비용산출 처음 값.');
  const newBtn = btn('이 견적으로 새 사건', 'sub', () => { const q = found(); openNew({ cat: it.cat || it.tab, name: it.label.replace(/\s+\(/, '(').replace(/\s+/g, ' '), fee: q ? q.fee : 0 }); });
  const pdfBtn = btn('PC에서 견적서 PDF 만들기', 'sub', () => ask(true).catch(e => toast('보내지 못했습니다: ' + e.message, true)));
  wrap.append(shareBox(found, imgLabel), acts(newBtn, pdfBtn));
  if (!found()) setTimeout(() => autoAsk(), 300);
}

// ---------------------------------------------------------------- 수령 서명(출장지)
const RELS = ['배우자', '자녀', '부모', '직원', '대리인', '그 밖'];
function handList() { return st.data.handover || []; }
function curHand() { return handList().find(x => x.pk === st.signPk) || null; }
function handCase(p) { return st.data.cases.find(c => c.k === p.case) || null; }
function viewSign(b) {
  header(b, '교부할 서류');
  const list = handList();
  const dated = list.map(p => [p, (handCase(p) || {}).next]).filter(([, n]) => n);
  const t = today();
  const wk = new Date(Date.now() + 7 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const groups = { all: ['전체', () => true] };
  if (dated.length) {
    groups.today = ['오늘', p => ((handCase(p) || {}).next || {}).at?.slice(0, 10) === t];
    groups.week = ['이번 주', p => { const d = ((handCase(p) || {}).next || {}).at?.slice(0, 10); return !!d && d >= t && d <= wk; }];
  }
  if (!groups[st.signTab]) st.signTab = groups.today && list.some(groups.today[1]) ? 'today' : 'all';
  const box = h('div', 'stack');
  const chips = h('div', 'chips');
  const draw = () => {
    const hit = list.filter(groups[st.signTab][1]).filter(p => hasWords([p.client, p.name, p.items.join(' ')].join(' '), st.signQ));
    if (st.wide && hit.length && !hit.some(p => p.pk === st.signPk)) st.signPk = hit[0].pk;
    chips.replaceChildren(...Object.entries(groups).map(([k, [label, f]]) => {
      const x = h('button', 'chip' + (st.signTab === k ? ' on' : ''), `${label} ${list.filter(f).length}`);
      x.onclick = () => { st.signTab = k; render(); };
      return x;
    }));
    box.replaceChildren(...(hit.length ? hit.map(p => {
      const n = (handCase(p) || {}).next;
      return card({ title: p.name || p.client, right: `${p.items.length}건`, sub: [p.client, p.items.join(', ')].filter(Boolean).join(' · '),
        meta: n ? `${dayLabel(n.at).split(' · ')[0] === '오늘' ? '오늘' : shortDay(n.at)} ${n.at.length > 10 && !n.at.endsWith('23:59') ? n.at.slice(11, 16) : ''} ${n.place || n.kind}`.replace(/\s+/g, ' ') : '',
        sel: st.wide && p.pk === st.signPk, onClick: () => { st.signPk = p.pk; render(); if (!st.wide) window.scrollTo(0, 0); } });
    }) : [h('div', 'empty', list.length ? '맞는 서류가 없습니다' : '교부 대기 중인 서류가 없습니다 (PC 사건 창 [교부 처리]로 올립니다)')]));
  };
  b.append(searchBox('의뢰인·사건명', st.signQ, (v) => { st.signQ = v; draw(); }), chips, box); draw();
}
function viewSignForm(b) {
  const p = curHand();
  if (!p) { b.append(h('div', 'empty', '왼쪽에서 교부할 서류를 고르세요')); return; }
  if (!st.sign || st.sign.pk !== p.pk) st.sign = { pk: p.pk, on: p.items.slice(), who: 'self', name: '', rel: RELS[0], idc: false };
  const s = st.sign;
  const wrap = h('div', 'stack editing');
  b.append(wrap);
  dhead(wrap, `수령 서명 · ${p.name || p.client}`, badge('교부', 'teal'), '교부할 서류', () => { st.signPk = null; st.sign = null; render(); });
  sec(wrap, '건네는 서류');
  const items = h('div', 'chips wrap');
  const drawItems = () => items.replaceChildren(...p.items.map(x => {
    const on = s.on.includes(x);
    const c = h('button', 'chip' + (on ? ' on' : ''), (on ? '✓ ' : '') + x); c.type = 'button';
    c.onclick = () => { s.on = on ? s.on.filter(y => y !== x) : p.items.filter(y => y === x || s.on.includes(y)); drawItems(); };
    return c;
  }));
  drawItems(); wrap.append(items);
  sec(wrap, '받는 사람');
  const whoBox = h('div', 'stack');
  wrap.append(whoBox);
  const drawWho = () => {
    whoBox.replaceChildren(chipRow([['self', `본인 ${p.client}`], ['direct', '직접 입력']], s.who, (k) => { s.who = k; drawWho(); }));
    if (s.who === 'direct') {
      const f = h('div', 'fgrid');
      const nm = frow(f, '이름', inp(s.name, '받는 분 이름')); nm.oninput = () => { s.name = nm.value; };
      const rl = frow(f, '관계', pick(RELS, s.rel)); rl.onchange = () => { s.rel = rl.value; };
      whoBox.append(f);
    }
  };
  drawWho();
  const idc = h('input'); idc.type = 'checkbox'; idc.checked = s.idc; idc.onchange = () => { s.idc = idc.checked; };
  wrap.append(h('label', 'tcheck', idc, h('span', 'cbox'), h('span', null, '신분증 실물을 보고 확인했습니다 (사진은 남기지 않습니다)')));
  sec(wrap, '서명');
  const pad = h('div', 'sigbox');
  const cv = h('canvas', 'sigcv'); cv.width = 1000; cv.height = 300;
  const ctx = cv.getContext('2d'); ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111827';
  let drawing = false, inked = false;
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.onpointerdown = (e) => { drawing = true; cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pt(e)); };
  cv.onpointermove = (e) => { if (!drawing) return; ctx.lineTo(...pt(e)); ctx.stroke(); inked = true; };
  cv.onpointerup = () => { drawing = false; };
  const wipeSig = () => { ctx.clearRect(0, 0, cv.width, cv.height); inked = false; };
  const clr = h('button', 'linkbtn', '[지우기]'); clr.type = 'button'; clr.onclick = wipeSig;
  pad.append(cv, h('div', 'sigline'), h('div', 'sigcap', '여기에 손가락이나 펜으로 서명 · ', clr));
  wrap.append(pad);
  note(wrap, '보내면 PC가 수령확인서 PDF를 만들어 사건에 붙이고 교부 완료로 바꿉니다. 패드에는 서명 그림을 남기지 않습니다.');
  const err = h('div', 'err');
  const go = btn('서명 받고 PC로 보내기', '', async () => {
    err.textContent = '';
    if (!s.on.length) { err.textContent = '건네는 서류를 하나 이상 고르세요.'; return; }
    const receiver = s.who === 'self' ? p.client : s.name.trim();
    if (!receiver) { err.textContent = '받는 분 이름을 넣으세요.'; return; }
    const bad = noRrn(receiver);
    if (bad) { err.textContent = bad; return; }
    if (!s.idc) { err.textContent = '신분증 실물을 확인하고 체크해 주세요.'; return; }
    if (!inked) { err.textContent = '서명을 받아 주세요.'; return; }
    let png = cv.toDataURL('image/png').split(',')[1].replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    go.disabled = true;
    try {
      const req = { t: 'sign', pk: p.pk, items: s.on.slice(), receiver, receiver_kind: s.who === 'self' ? '본인' : '직접 입력',
        receiver_rel: s.who === 'self' ? '' : s.rel, staff: (st.reg && st.reg.staff) || '', id_checked: true, png };
      try { await send(req, `수령 서명 ${receiver}`); } finally { req.png = ''; png = null; }
      wipeSig(); cv.width = 1; cv.height = 1;   // 보낸 서명 그림은 이 기기에 남기지 않는다(화면·메모리에서 지움)
      st.signPk = null; st.sign = null;
      render();
    } catch (e) { err.textContent = '보내지 못했습니다: ' + e.message; go.disabled = false; }
  });
  wrap.append(err, acts(btn('취소', 'sub', () => { wipeSig(); st.signPk = null; st.sign = null; render(); }), go));
}

// ---------------------------------------------------------------- 설정·더보기
function viewSettings(b) {
  header(b, '설정');
  if (window.LexNative && window.LexNative.settings) window.LexNative.settings(b, h);   // 아이폰 앱: 기일 알림 켜기·끄기
  else b.append(h('div', 'box', '휴대폰 알림(내일 기일, 교합·완료 메일, 입금)은 다음 판에서 켭니다. ',
    '잠금 화면에는 "새 알림 2건"처럼 사건 정보 없이만 보이게 합니다.'));
  const out = h('button', 'btn sub', '지금 잠그기'); out.onclick = lock;
  if (bioOk()) {
    const bb = h('button', 'btn sub', st.reg.bio ? '지문·얼굴 잠금 끄기' : '지문·얼굴 잠금 켜기');
    bb.onclick = async () => {
      if (st.reg.bio) { delete st.reg.bio; await kv('put', 'reg', st.reg); render(); return; }
      viewBioSetup();
    };
    b.append(h('div', 'btns', bb));
  } else b.append(h('div', 'small', '지문·얼굴 잠금은 실제 서버(도메인 주소)로 옮기면 켤 수 있습니다. 시험용 중계(IP 주소)에서는 잠금 번호만 씁니다.'));
  const wipeBtn = h('button', 'btn sub', '이 기기에서 자료 지우기');
  wipeBtn.onclick = () => { if (confirm('이 기기의 등록과 자료를 지웁니다. 다시 쓰려면 PC에서 등록해야 합니다.')) wipe(''); };
  b.append(h('div', 'btns', out), h('div', 'btns', wipeBtn),
    h('div', 'small', `이 기기: 등록 ${st.reg.registered.slice(0, 10)} · 요약본 판 ${st.reg.lastVersion || '-'}`));
}

function viewMore(b) {
  header(b, '더보기');
  const l = h('div', 'list');
  for (const [k, label] of [['clients', '거래처·의뢰인'], ['casebook', '사건부'], ['sign', '수령 서명'], ['settings', '설정']]) {
    const li = h('div', 'li tap', h('div', 'grow', h('div', 't', label)), h('div', 'r', '›'));
    li.onclick = () => { st.tab = k; render(); };
    l.append(li);
  }
  b.append(l);
}

// 화면마다: 목록(list) + 오른쪽 상세(detail). 좁은 화면은 has()면 상세 한 장(뒤로 단추), 아니면 목록.
const PAGES = {
  cases: { list: viewCases, detail: viewCaseSide, has: () => !!(st.detail || st.form) },
  hearings: { list: viewHearings, detail: viewCaseSide, has: () => false, two: () => (st.hview || 'list') !== 'cal' },
  unpaid: { list: viewUnpaid, detail: viewCaseSide, has: () => false },
  terms: { list: viewTerms, detail: viewCorpDetail, has: () => !!curCorp() },
  clients: { list: viewClients, detail: viewClientDetail, has: () => !!curClient() },
  casebook: { list: viewCasebook, detail: viewBookMonth, has: () => !!st.cbMonth },
  quote: { list: viewQuoteKinds, detail: viewQuoteForm, has: () => !!curQuoteKind() || (st.wide && !!padCat()) },
  sign: { list: viewSign, detail: viewSignForm, has: () => !!curHand() },
  settings: { list: viewSettings }, more: { list: viewMore },
};
// 1.0.691 대표님 요청: 견적을 사건 바로 옆으로
const PHONE_TABS = [['cases', '사건', '▤'], ['quote', '견적', 'Σ'], ['hearings', '기일·기한', '◷'], ['unpaid', '미수금', '₩'], ['terms', '임기', '◎'], ['more', '더보기', '⋯']];
const PAD_NAV = [['cases', '사건', '▤'], ['quote', '견적', 'Σ'], ['hearings', '기일·기한', '◷'], ['unpaid', '미수금', '₩'], ['terms', '임기', '◎'],
  ['clients', '거래처', '≡'], ['casebook', '사건부', '▦'], ['sign', '서명', '✎'], ['settings', '설정', '⚙']];

// 1.0.694 아이패드 미니(세로 744px)도 패드 화면: 700px 이상이면 넓은 화면. 700~1023은 메뉴를 좁게(style.css)
const WIDE_MIN = 700;
function viewMain() {
  st.wide = innerWidth >= WIDE_MIN;
  if (!st.data) {
    const b = h('div', 'body'); header(b, '렉스노트');
    b.append(h('div', 'empty', st.online === false ? '아직 받은 요약본이 없습니다.' : '불러오는 중…'));
    return $app.replaceChildren(b);
  }
  if (st.wide) return viewWide();
  const b = h('div', 'body');
  const pg = PAGES[st.tab] || PAGES.cases;
  if (pg.detail && pg.has && pg.has()) pg.detail(b); else pg.list(b);
  const tabs = h('nav', 'tabs');
  const moreTabs = ['clients', 'casebook', 'settings', 'sign'];
  for (const [k, label, icon] of PHONE_TABS) {
    const on = st.tab === k || (k === 'more' && moreTabs.includes(st.tab));
    const t = h('button', 'tab' + (on ? ' on' : ''), h('span', 'i', icon), label);
    t.onclick = () => { st.tab = k; st.detail = null; st.form = null; render(); window.scrollTo(0, 0); };
    tabs.append(t);
  }
  $app.replaceChildren(b, tabs);
}

function viewWide() {
  const side = h('nav', 'side', h('div', 'brand side-brand', '렉스노트'));
  for (const [k, label, icon] of PAD_NAV) {
    const t = h('button', 'nav' + (st.tab === k ? ' on' : ''), h('span', 'i', icon), label);
    t.onclick = () => { if (st.tab !== k) { st.tab = k; st.form = null; if (k !== 'cases' && k !== 'hearings' && k !== 'unpaid') st.detail = null; } render(); };
    side.append(t);
  }
  const made = st.snapMade ? `${st.snapMade.slice(11, 16)} 기준` : '';
  side.append(h('div', 'grow'), h('div', 'side-foot ' + (st.online === false ? 'warn' : 'ok'), st.online === false ? '● 연결 안 됨\n' + made : '● ' + made + '\n사무실 PC와 연결됨'));
  const pg = PAGES[st.tab] || PAGES.cases;
  const left = h('div', 'pane left');
  pg.list(left);
  const kids = [side, left];
  if (pg.detail && (!pg.two || pg.two())) {
    const right = h('div', 'pane right');
    pg.detail(right);
    kids.push(right);
  } else left.classList.add('full');
  $app.replaceChildren(h('div', 'wide', ...kids));
}

function render() {
  if (!st.reg) return st.pending ? null : viewRegister();
  if (!st.priv) return viewLock();
  viewMain();
}
// 입력 중인 판(고치기·새 사건·서명·견적)이 있으면 1분마다 받은 요약본으로 화면을 다시 그리지 않는다(입력·서명이 지워지지 않게)
const formOpen = () => !!document.querySelector('.shade, .editing, .bio-setup, .pq input:focus');   // 1.0.691 지문·얼굴 켜는 중엔 1분 새로 그리기가 화면을 덮지 않게
const quietRender = () => {
  if (!formOpen()) return render();
  if (st.pqRedraw && document.querySelector('.pq')) st.pqRedraw();   // 1.0.693 패드 견적: 입력 중엔 결과 칸만
};
addEventListener('resize', () => { const w = innerWidth >= WIDE_MIN; if (st.priv && st.data && w !== st.wide) render(); });

// ---------------------------------------------------------------- 자동 잠금·새로 받기
const touch = () => { st.lastActive = Date.now(); };
['pointerdown', 'keydown', 'scroll'].forEach(e => addEventListener(e, touch, { passive: true }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { st.hiddenAt = Date.now(); return; }
  if (st.priv && Date.now() - (st.hiddenAt || Date.now()) > IDLE_MS) return lock();
  if (st.priv) refresh().then(quietRender);
});
setInterval(() => {
  if (st.priv && Date.now() - st.lastActive > IDLE_MS) lock();
}, 15000);
setInterval(() => { if (st.priv && document.visibilityState === 'visible' && !formOpen()) refresh().then(quietRender); }, 60000);

(async () => {
  // 화면 시험용(파일로 연 시험 틀에서만): 가짜 요약본으로 화면만 그린다. 실제 앱은 https로 열리므로 여기에 들어오지 않는다.
  if (location.protocol === 'file:' && window.__LEXNOTE_TEST__) {
    const T = window.__LEXNOTE_TEST__;
    Object.assign(st, { reg: T.reg, priv: {}, data: T.data, snapMade: T.data.made, online: true }, T.st || {});
    if (T.before) T.before(st);
    render();
    if (T.after) T.after(st);
    return;
  }
  try { st.reg = (await kv('get', 'reg')) || null; } catch (e) { st.reg = null; }
  render();
})();
})();
