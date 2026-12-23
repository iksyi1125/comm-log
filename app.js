import { firebaseConfig } from './firebase-config.js';
import { MAIL_ENDPOINT } from './mail-config.js';
import { createRelayDB, probeDirect } from './relay.js';

const APP_VERSION = '2026.12.23.8';
const STATUS = {
  progress: { label: '진행 중' },
  hold: { label: '보류' },
  done: { label: '완료' },
};
const STATUS_KEYS = ['progress', 'hold', 'done'];
// 구분: 조합 요청(in)과 노경 필요(out). 값이 없는 기존 기록은 조합 요청으로 봅니다.
const ORIGIN = { in: '조합 요청', out: '노경 필요' };
const og = (r) => (r && r.origin === 'out' ? 'out' : 'in');
const originTag = (r) => `<span class="tag og og-${og(r)}">${ORIGIN[og(r)]}</span>${isPriv(r) ? ` <span class="tag sc">${SCOPE.private}</span>` : ''}`;
const PRIORITY = { high: '높음', normal: '보통', low: '낮음' };
const ROLE = { admin: '관리자', liaison: '조합담당자', editor: '편집자', viewer: '열람자' };
// 공개 범위: 담당자 전용 기록은 별도의 저장 공간(records_private)에 있으며 관리자와 조합담당자만 읽을 수 있습니다.
const SCOPE = { all: '전체 공개', private: '담당자 전용' };
const isPriv = (r) => !!r && r.scope === 'private';
const SOON_DAYS = 7;
// 대상자: 사업장별 직책. 기록의 channel 항목에 "위원장, 구미 사무장"처럼 쉼표로 이어서 저장합니다.
// 한 사람뿐인 직책(위원장, 사무국장, 지부장)은 사업장 이름을 붙이지 않고, 두 사업장에 모두 있는 직책은 사업장 이름을 붙여 구분합니다.
const TARGET_GROUPS = [
  { site: '파주', roles: ['위원장', '사무국장', '사무장', '기획부장', '총무부장', '조직부장', '여성부장'] },
  { site: '구미', roles: ['지부장', '사무장', '기획부장', '총무부장', '여성부장'] },
];
const TARGET_SOLO = ['위원장', '사무국장', '지부장'];
const targetName = (site, role) => (TARGET_SOLO.includes(role) ? role : `${site} ${role}`);
const TARGET_ALL = TARGET_GROUPS.flatMap((g) => g.roles.map((x) => targetName(g.site, x)));
// 사업장 이름을 붙여 저장했던 기록의 값을 지금의 이름으로 읽습니다.
const LEGACY_TARGET = { '파주 위원장': '위원장', '파주 사무국장': '사무국장', '구미 지부장': '지부장' };
const targetsOf = (r) => splitNames(r.channel).map((x) => LEGACY_TARGET[x] || x);
// 저장소에서 읽은 기록을 화면에서 쓰는 형태로 맞춥니다. 이전의 '접수' 상태는 '진행 중'으로 봅니다.
const normRec = (r) => { const targets = targetsOf(r); return { ...r, followups: (r.followups || []).map((f) => { const ts = fuTargetsOf(f).map((x) => LEGACY_TARGET[x] || x); return { ...f, targets: ts, target: ts.join(', ') }; }), status: r.status === 'received' ? 'progress' : r.status, targets, channel: targets.join(', ') }; };
// F/up 한 건의 소통 대상(여러 명 가능). 한 명만 저장하던 이전 F/up은 target 값으로 읽습니다.
const fuTargetsOf = (f) => (Array.isArray(f.targets) ? f.targets.filter(Boolean) : (f.target ? [f.target] : []));
const coveredSet = (r) => new Set((r.followups || []).flatMap(fuTargetsOf));
const allCovered = (r, fus) => { const c = new Set((fus || r.followups || []).flatMap(fuTargetsOf)); return (r.targets || []).length > 0 && r.targets.every((t) => c.has(t)); };
const targetShort = (r) => (r.targets.length > 1 ? `${r.targets[0]} 외 ${r.targets.length - 1}` : (r.targets[0] || ''));
const splitNames = (t) => [...new Set(String(t || '').split(/[,，、]+/).map((x) => x.trim()).filter(Boolean))];

const params = new URLSearchParams(location.search);
const isLocalHost = ['localhost', '127.0.0.1'].includes(location.hostname);
const useEmulator = params.has('emulator') && isLocalHost;
const isConfigured = !!(firebaseConfig && firebaseConfig.apiKey && firebaseConfig.projectId);
const DEMO = !useEmulator && (!isConfigured || params.has('demo'));
const pcMQ = matchMedia('(min-width:1024px)');

// ──────────────────────────────────────────────────────────────
// 공통 도우미
// ──────────────────────────────────────────────────────────────
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const daysBetween = (from, to) => Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000);
const shortDate = (s) => (s ? `${Number(s.slice(5, 7))}.${Number(s.slice(8, 10))}` : '');
const fullDate = (s) => {
  if (!s) return '';
  const d = new Date(s + 'T00:00:00');
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}(${'일월화수목금토'[d.getDay()]})`;
};
const toDate = (v) => (!v ? null : v.toDate ? v.toDate() : new Date(v));
const stamp = (v) => {
  const d = toDate(v);
  return d ? `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
};
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const ICON = {
  overview: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="4.5" rx="1.5"/><rect x="13.5" y="11" width="7" height="9.5" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
  records: '<svg viewBox="0 0 24 24"><path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5V16.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z"/><path d="M7.5 9h9M7.5 12.5h6"/></svg>',
  add: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 6.5h4.5M16 10.5h4.5M17.5 14.5h3"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-2.6-1.5L14 2.5h-4l-.5 2.5a7.6 7.6 0 0 0-2.6 1.5l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.3-.9a7.6 7.6 0 0 0 2.6 1.5l.5 2.5h4l.5-2.5a7.6 7.6 0 0 0 2.6-1.5l2.3.9 2-3.4z"/></svg>',
  my: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  meet: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16.5V20"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};
const GOOGLE_G = '<svg class="g-logo" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

// ──────────────────────────────────────────────────────────────
// 데이터 계층: Firebase 또는 미리보기(이 기기 저장)
// ──────────────────────────────────────────────────────────────
async function createFirebaseDB() {
  const fb = await import('./vendor/firebase.js');
  const cfg = useEmulator && !isConfigured
    ? { apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-unionlog', appId: 'demo' }
    : firebaseConfig;
  const app = fb.initializeApp(cfg);
  const auth = fb.getAuth(app);
  let db;
  try {
    db = useEmulator
      ? fb.initializeFirestore(app, {})
      : fb.initializeFirestore(app, { localCache: fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() }) });
  } catch (e) {
    db = fb.initializeFirestore(app, {});
  }
  if (useEmulator) {
    fb.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    fb.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  const unsubs = [];
  const recCol = (priv) => (priv ? 'records_private' : 'records');
  const meta = () => ({ updatedBy: S.me.email, updatedAt: fb.serverTimestamp() });
  const api = {
    kind: 'firebase',
    onAuth(cb) {
      fb.getRedirectResult(auth).catch((e) => toast(loginErrorText(e), true));
      fb.onAuthStateChanged(auth, (u) => cb(u ? { email: (u.email || '').toLowerCase(), name: u.displayName || '', photo: u.photoURL || '' } : null));
    },
    async signIn() {
      const p = new fb.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try {
        await fb.signInWithPopup(auth, p);
      } catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'].includes(e.code)) {
          await fb.signInWithRedirect(auth, p);
        } else throw e;
      }
    },
    signOut() { unsubs.splice(0).forEach((u) => u()); return fb.signOut(auth); },
    async getIdToken() { return auth.currentUser ? auth.currentUser.getIdToken() : null; },
    async getMe(email) {
      const s = await fb.getDoc(fb.doc(db, 'members', email));
      return s.exists() ? { email, ...s.data() } : null;
    },
    // withPriv: 관리자와 조합담당자는 담당자 전용 기록도 함께 받습니다. 그 밖의 등급은 전용 기록을 요청하지 않습니다.
    subRecords(cb, err, withPriv) {
      let pub = null; let prv = withPriv ? null : [];
      let m1 = { fromCache: false, pending: false }; let m2 = { fromCache: false, pending: false };
      const emit = () => { if (pub && prv) cb([...pub, ...prv], { fromCache: m1.fromCache || m2.fromCache, pending: m1.pending || m2.pending }); };
      const rows = (snap, extra) => snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }), ...extra }));
      const metaOf = (snap) => ({ fromCache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites });
      unsubs.push(fb.onSnapshot(fb.collection(db, 'records'), { includeMetadataChanges: true }, (snap) => { pub = rows(snap, {}); m1 = metaOf(snap); emit(); }, err));
      if (withPriv) {
        unsubs.push(fb.onSnapshot(fb.collection(db, 'records_private'), { includeMetadataChanges: true }, (snap) => { prv = rows(snap, { scope: 'private' }); m2 = metaOf(snap); emit(); },
          // 전용 기록을 읽지 못해도(등급이 바뀌었거나 보안 규칙이 아직 게시되지 않은 경우) 전체 공개 기록은 그대로 보여 줍니다.
          (e) => { console.warn(e); prv = []; m2 = { fromCache: false, pending: false }; emit(); }));
      }
    },
    subMembers(cb, err) {
      unsubs.push(fb.onSnapshot(fb.collection(db, 'members'), (snap) => cb(snap.docs.map((d) => ({ email: d.id, ...d.data() }))), err));
    },
    subSettings(cb, err) {
      unsubs.push(fb.onSnapshot(fb.doc(db, 'config', 'settings'), (s) => cb(s.exists() ? s.data() : { categories: [] }), err));
    },
    async addRecord(data, priv) {
      const ref = fb.doc(fb.collection(db, recCol(priv)));
      await fb.setDoc(ref, { ...data, createdBy: S.me.email, createdAt: fb.serverTimestamp(), ...meta() });
      return ref.id;
    },
    updateRecord(id, patch, priv) { return fb.updateDoc(fb.doc(db, recCol(priv), id), { ...patch, ...meta() }); },
    // 공개 범위 변경: 기록을 다른 쪽 저장 공간으로 옮깁니다(만들기와 지우기를 한 번에 처리).
    async moveRecord(id, toPriv) {
      const src = fb.doc(db, recCol(!toPriv), id); const dst = fb.doc(db, recCol(toPriv), id);
      await fb.runTransaction(db, async (tx) => {
        const s = await tx.get(src);
        if (!s.exists()) throw Object.assign(new Error('not-found'), { code: 'not-found' });
        tx.set(dst, { ...s.data(), ...meta() });
        tx.delete(src);
      });
      // 전용으로 바꾼 기록은 변경 이력도 전용 이력으로 옮깁니다. 전체 공개로 되돌릴 때에는 옮기지 않습니다.
      return toPriv ? api.moveLogs([id]) : true;
    },
    // 전용 기록의 이력 중 전체 공개 쪽에 남아 있는 것을 전용 이력으로 옮깁니다. 모두 옮겼으면 true.
    async moveLogs(ids) {
      try {
        for (let i = 0; i < ids.length; i += 30) {
          const snap = await fb.getDocs(fb.query(fb.collection(db, 'logs'), fb.where('recordId', 'in', ids.slice(i, i + 30))));
          for (let j = 0; j < snap.docs.length; j += 200) {
            const part = snap.docs.slice(j, j + 200);
            await fb.runTransaction(db, async (tx) => { part.forEach((d) => { tx.set(fb.doc(db, 'logs_private', d.id), d.data()); tx.delete(d.ref); }); });
          }
        }
        return true;
      } catch (e) { console.warn(e); return false; }
    },
    // 저장 직전에 저장소의 최신 기록을 다시 읽어서 fn(최신 기록)이 돌려준 항목만 고칩니다.
    // 읽은 뒤에 다른 사람이 같은 기록을 고쳤으면 자동으로 다시 읽어서 재시도합니다(트랜잭션).
    // 오프라인에서는 저장소를 읽을 수 없으므로 이 기기에 있는 내용을 기준으로 저장해 두었다가 연결되면 보냅니다.
    async mergeRecord(id, fn, priv) {
      const ref = fb.doc(db, recCol(priv), id);
      const offline = () => { const r = S.records.find((x) => x.id === id); const patch = r ? fn(r) : null; if (patch) fb.updateDoc(ref, { ...patch, ...meta() }).catch((e) => console.error(e)); return patch; };
      if (!navigator.onLine) return offline();
      try {
        return await fb.runTransaction(db, async (tx) => {
          const s = await tx.get(ref);
          if (!s.exists()) throw Object.assign(new Error('not-found'), { code: 'not-found' });
          const patch = fn({ id, ...s.data() });
          if (patch) tx.update(ref, { ...patch, ...meta() });
          return patch;
        });
      } catch (e) {
        if (e && e.code === 'unavailable') return offline();
        throw e;
      }
    },
    async mergeSettings(fn) {
      const ref = fb.doc(db, 'config', 'settings');
      return fb.runTransaction(db, async (tx) => {
        const s = await tx.get(ref);
        const data = fn({ categories: (s.exists() && s.data().categories) || [] });
        if (data) tx.set(ref, { ...data, ...meta() });
        return data;
      });
    },
    deleteRecord(id, priv) { return fb.deleteDoc(fb.doc(db, recCol(priv), id)); },
    addLog(recordId, action, summary, priv) {
      return fb.addDoc(fb.collection(db, priv ? 'logs_private' : 'logs'), { recordId, action, summary: String(summary).slice(0, 1000), by: S.me.email, byName: (S.me.name || '').slice(0, 40), at: fb.serverTimestamp() });
    },
    // withPriv: 공개 범위를 바꾼 기록은 이력이 양쪽에 나뉘어 있으므로, 전용 이력을 읽을 수 있는 등급은 둘 다 읽습니다.
    async getLogs(recordId, withPriv) {
      const read = async (c) => (await fb.getDocs(fb.query(fb.collection(db, c), fb.where('recordId', '==', recordId)))).docs.map((d) => d.data({ serverTimestamps: 'estimate' }));
      const pub = await read('logs');
      const prv = withPriv ? await read('logs_private').catch((e) => { console.warn(e); return []; }) : [];
      return [...pub, ...prv];
    },
    setMember(email, { name, role, mail }) {
      return fb.setDoc(fb.doc(db, 'members', email), { name, role, ...(mail ? { mail } : {}), ...meta() });
    },
    setMyMail(email, mail) { return fb.updateDoc(fb.doc(db, 'members', email), { mail, ...meta() }); },
    deleteMember(email) { return fb.deleteDoc(fb.doc(db, 'members', email)); },
    saveSettings(data) { return fb.setDoc(fb.doc(db, 'config', 'settings'), { ...data, ...meta() }); },
  };
  // ── 우회 연결 ──────────────────────────────────────────────
  // 이 네트워크에서 저장소 주소가 막혀 있을 때만 구글 앱스 스크립트를 거쳐서 읽고 씁니다.
  const RELAY_FLAG = 'unionlog-relay';
  const forceRelay = params.has('relay');
  const relay = MAIL_ENDPOINT ? createRelayDB({ endpoint: MAIL_ENDPOINT, projectId: cfg.projectId, getToken: () => api.getIdToken(), getMe: () => S.me }) : null;
  const direct = {};
  for (const k of ['getMe', 'subRecords', 'subMembers', 'subSettings', 'addRecord', 'updateRecord', 'moveRecord', 'moveLogs', 'mergeRecord', 'mergeSettings', 'deleteRecord', 'addLog', 'getLogs', 'setMember', 'setMyMail', 'deleteMember', 'saveSettings']) {
    direct[k] = api[k];
    api[k] = (...a) => (api.mode === 'relay' ? relay[k](...a) : direct[k](...a));
  }
  api.mode = 'direct';
  api.relayNote = '';
  api.onRelayState = (cb) => { if (relay) relay.onState(cb); };
  api.refresh = () => (api.mode === 'relay' ? relay.refresh() : Promise.resolve());
  const directSignOut = api.signOut;
  api.signOut = () => { if (relay) relay.stop(); api.mode = 'direct'; return directSignOut(); };
  /**
   * 연결 방식을 정합니다. 저장소에 직접 닿으면 직접 연결, 닿지 못하고 스크립트에는 닿으면 우회 연결입니다.
   * 결과의 me는 명단 문서(없으면 null)이며, 여기서 확인하지 못했으면 undefined입니다.
   */
  api.connect = async (email) => {
    if (relay) relay.stop();
    api.mode = 'direct'; api.relayNote = '';
    if (!relay) return { me: undefined };
    if (!navigator.onLine && !forceRelay) return { me: undefined };
    let idToken = null;
    try { idToken = await api.getIdToken(); } catch (e) { idToken = null; }
    if (!idToken) return { me: undefined };
    if (!forceRelay) {
      let remembered = false;
      try { remembered = localStorage.getItem(RELAY_FLAG) === '1'; } catch (e) { remembered = false; }
      const pr = await probeDirect({
        restBase: useEmulator ? 'http://127.0.0.1:8080/v1' : 'https://firestore.googleapis.com/v1',
        projectId: cfg.projectId, email, idToken, timeout: remembered ? 3000 : 6000,
      });
      if (pr.reachable) {
        try { localStorage.removeItem(RELAY_FLAG); } catch (e) { /* 저장 공간을 쓸 수 없는 환경 */ }
        return { me: pr.me };
      }
    }
    try {
      const me = await relay.getMe(email);
      api.mode = 'relay';
      if (!forceRelay) { try { localStorage.setItem(RELAY_FLAG, '1'); } catch (e) { /* 저장 공간을 쓸 수 없는 환경 */ } }
      return { me };
    } catch (e) {
      console.error(e);
      if (e.code === 'relay-old-script') api.relayNote = 'old-script';
      else if (e.code === 'relay-unreachable') api.relayNote = 'unreachable';
      else { api.mode = 'relay'; throw e; }
      return { me: undefined };
    }
  };
  if (useEmulator) {
    // 로컬 시험용: 에뮬레이터에서만 가짜 Google 계정으로 로그인합니다.
    window.__testSignIn = async (email) => {
      const cred = fb.GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true, name: email.split('@')[0] }));
      await fb.signInWithCredential(auth, cred);
    };
  }
  return api;
}

function createDemoDB() {
  const KEY = 'unionlog-demo-v2';
  const listeners = { records: [], members: [], settings: [] };
  let data = null;
  try { data = JSON.parse(localStorage.getItem(KEY)); } catch (e) { data = null; }
  if (!data) data = seedDemo();
  const save = () => {
    localStorage.setItem(KEY, JSON.stringify(data));
    setTimeout(() => {
      listeners.records.forEach((cb) => cb(data.records.map((r) => ({ ...r })), { fromCache: false, pending: false }));
      listeners.members.forEach((cb) => cb(data.members.map((m) => ({ ...m }))));
      listeners.settings.forEach((cb) => cb({ ...data.settings }));
    }, 0);
  };
  const now = () => new Date().toISOString();
  const demoUser = { email: 'demo@example.com', name: '미리보기 사용자', photo: '' };
  return {
    kind: 'demo',
    onAuth(cb) { setTimeout(() => cb(localStorage.getItem(KEY + '-out') ? null : demoUser), 0); },
    async signIn() { localStorage.removeItem(KEY + '-out'); location.reload(); },
    async signOut() { localStorage.setItem(KEY + '-out', '1'); location.reload(); },
    async getMe(email) { const m = data.members.find((x) => x.email === email); return m ? { ...m } : null; },
    subRecords(cb) { listeners.records.push(cb); cb(data.records.map((r) => ({ ...r })), { fromCache: false, pending: false }); },
    subMembers(cb) { listeners.members.push(cb); cb(data.members.map((m) => ({ ...m }))); },
    subSettings(cb) { listeners.settings.push(cb); cb({ ...data.settings }); },
    async addRecord(rec, priv) {
      const id = uid();
      data.records.push({ id, ...rec, ...(priv ? { scope: 'private' } : {}), createdBy: S.me.email, createdAt: now(), updatedBy: S.me.email, updatedAt: now() });
      save(); return id;
    },
    async updateRecord(id, patch) {
      const r = data.records.find((x) => x.id === id);
      if (r) Object.assign(r, patch, { updatedBy: S.me.email, updatedAt: now() });
      save();
    },
    async moveRecord(id, toPriv) { const r = data.records.find((x) => x.id === id); if (r) { if (toPriv) r.scope = 'private'; else delete r.scope; } save(); return true; },
    async moveLogs() { return true; },
    async mergeRecord(id, fn) { const r = data.records.find((x) => x.id === id); const patch = r ? fn({ ...r }) : null; if (patch) await this.updateRecord(id, patch); return patch; },
    async mergeSettings(fn) { const s = fn({ categories: data.settings.categories || [] }); if (s) await this.saveSettings(s); return s; },
    async deleteRecord(id) { data.records = data.records.filter((x) => x.id !== id); save(); },
    async addLog(recordId, action, summary) {
      data.logs.push({ recordId, action, summary, by: S.me.email, byName: S.me.name, at: now() }); save();
    },
    async getLogs(recordId) { return data.logs.filter((l) => l.recordId === recordId); },
    async setMember(email, { name, role, mail }) {
      const m = data.members.find((x) => x.email === email);
      if (m) { Object.assign(m, { name, role }); if (mail) m.mail = mail; else delete m.mail; } else data.members.push({ email, name, role, ...(mail ? { mail } : {}) });
      save();
    },
    async setMyMail(email, mail) { const m = data.members.find((x) => x.email === email); if (m) { m.mail = mail; save(); } },
    async deleteMember(email) { data.members = data.members.filter((m) => m.email !== email); save(); },
    async saveSettings(s) { data.settings = { ...s }; save(); },
  };
}

function seedDemo() {
  const t = today();
  const fu = (d, text, by = 'demo@example.com', byName = '미리보기 사용자') => ({ id: uid(), date: d, text, by, byName, at: new Date().toISOString() });
  const base = (o) => ({
    id: uid(), channel: '', content: '', category: '', priority: 'normal', status: 'progress', dueDate: '', owner: '',
    followups: [], archived: false, completedAt: '', createdBy: 'demo@example.com', createdAt: new Date().toISOString(),
    updatedBy: 'demo@example.com', updatedAt: new Date().toISOString(), ...o,
  });
  return {
    members: [
      { email: 'demo@example.com', name: '미리보기 사용자', role: 'admin' },
      { email: 'member1@example.com', name: '담당자 A', role: 'editor' },
      { email: 'member2@example.com', name: '담당자 B', role: 'viewer' },
    ],
    settings: { categories: ['임금', '복리후생', '근무제도', '정기 협의회', '기타'] },
    logs: [],
    records: [
      base({ date: addDays(t, -12), channel: '사무국장', title: '하계휴양소 추가 확보 요청', content: '성수기 휴양소 배정 경쟁률이 높아 추가 확보를 요청함.\n- 동해권 1개소 추가 희망', category: '복리후생', priority: 'high', status: 'progress', dueDate: addDays(t, -3), owner: '담당자 A', followups: [fu(addDays(t, -9), '후보지 3곳 견적 요청함'), fu(addDays(t, -5), '견적 2곳 회신, 1곳 대기 중', 'member1@example.com', '담당자 A')] }),
      base({ date: addDays(t, -6), channel: '지부장', title: '교대조 휴게실 냉방 개선', content: '야간조 휴게실 냉방 불량 민원 전달받음.', category: '근무제도', status: 'progress', dueDate: addDays(t, 2), owner: '담당자 B' }),
      base({ origin: 'out', date: addDays(t, -4), channel: '위원장', title: '분기 정기 협의회 안건 사전 협의', content: '다음 분기 협의회 안건 3건을 사전에 설명하고 의견을 들어야 함.', category: '정기 협의회', priority: 'high', status: 'progress', dueDate: addDays(t, 5), owner: '미리보기 사용자', followups: [fu(addDays(t, -2), '안건 초안 공유함')] }),
      base({ date: addDays(t, -20), channel: '사무장', title: '경조금 지급 기준 문의', content: '형제자매 경조금 지급 범위 문의.', category: '복리후생', status: 'done', dueDate: addDays(t, -15), owner: '담당자 A', completedAt: addDays(t, -16), followups: [fu(addDays(t, -16), '규정 발췌본 전달, 종결')] }),
      base({ date: addDays(t, -2), channel: '상근부장', title: '학자금 신청 일정 안내 요청', category: '복리후생', priority: 'low', status: 'progress', dueDate: addDays(t, 14), owner: '담당자 B' }),
      base({ date: addDays(t, -30), channel: '현장 대의원', title: '작업복 교체 주기 단축 건의', category: '기타', status: 'hold', dueDate: addDays(t, -10), owner: '담당자 A', followups: [fu(addDays(t, -25), '예산 검토 필요하여 보류')] }),
    ],
  };
}

// ──────────────────────────────────────────────────────────────
// 상태
// ──────────────────────────────────────────────────────────────
const S = {
  db: null, user: null, me: null,
  records: [], members: [], settings: { categories: [] },
  loaded: false, sync: 'connecting', relay: false, relayBusy: false, ovScope: 'all',
  filters: { q: '', status: 'open', cat: '', origin: '', scope: '', sort: 'due', archived: false, quick: '' },
  meeting: false, installEvt: null, notifiedThisSession: false,
  draft: { id: '', text: '', date: '', targets: [], people: [], etc: '', note: null }, histOpen: '',
};
const canEdit = () => S.me && ['admin', 'liaison', 'editor'].includes(S.me.role);
const canPrivate = () => !!S.me && ['admin', 'liaison'].includes(S.me.role);
const isAdmin = () => S.me && S.me.role === 'admin';
const nameOf = (email) => (S.members.find((m) => m.email === email) || {}).name || (email ? email.split('@')[0] : '');

function dueInfo(r) {
  if (!r.dueDate) return null;
  if (r.status === 'done') return { cls: 'ok', text: '완료', days: null };
  const d = daysBetween(today(), r.dueDate);
  if (d < 0) return { cls: 'over', text: `${-d}일 지남`, days: d };
  if (d === 0) return { cls: 'soon', text: '오늘 납기', days: 0 };
  if (d <= SOON_DAYS) return { cls: 'soon', text: `D-${d}`, days: d };
  return { cls: '', text: `D-${d}`, days: d };
}
const active = () => S.records.filter((r) => !r.archived);
const openRecs = () => active().filter((r) => r.status !== 'done');
const overdueRecs = () => openRecs().filter((r) => r.dueDate && r.dueDate < today()).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
const soonRecs = () => openRecs().filter((r) => r.dueDate && r.dueDate >= today() && daysBetween(today(), r.dueDate) <= SOON_DAYS).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
const lastFu = (r) => (r.followups || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || ''))[0];

// ──────────────────────────────────────────────────────────────
// 화면: 로그인, 권한 없음
// ──────────────────────────────────────────────────────────────
const root = $('#root');
function gate(html) { root.innerHTML = `<div class="gate"><div class="gate-box">${html}</div></div>`; }
function renderLoading(text = '불러오는 중') { gate(`<div class="spinner"></div><p>${esc(text)}</p>`); }
function renderLogin(err = '') {
  gate(`
    <div class="gate-emoji">🤝</div>
    <h1>소통기록</h1>
    <p>허용된 Google 계정으로만 들어올 수 있습니다.<br>회사에서 등록해 준 계정으로 로그인해 주세요.</p>
    ${err ? `<div class="note err" style="margin-bottom:12px">${esc(err)}</div>` : ''}
    <button class="btn dark" data-act="signin">${GOOGLE_G}Google 계정으로 로그인</button>
    <div class="gate-foot">앱 ${APP_VERSION}${DEMO ? ' · 미리보기 모드' : ''}</div>`);
}
function renderDenied(email, reason = '') {
  gate(`
    <div class="gate-emoji">🔒</div>
    <h1>허용되지 않은 계정입니다</h1>
    <p><span class="mail">${esc(email)}</span><br>지금 로그인된 계정은 위 주소이며, 이 계정은 사용자 명단에 없습니다. 평소 쓰던 계정과 다르다면 아래 단추로 계정을 바꿔 주세요. 같은 계정이라면 관리자에게 이 주소를 명단에 추가해 달라고 요청해 주세요.</p>
    ${reason ? `<div class="note err" style="margin-bottom:12px">${esc(reason)}</div>` : ''}
    <button class="btn" data-act="signout">다른 계정으로 로그인</button>
    <div class="gate-foot">앱 ${APP_VERSION}</div>`);
}
function loginErrorText(e) {
  const map = {
    'auth/popup-closed-by-user': '로그인 창이 닫혔습니다. 다시 시도해 주세요.',
    'auth/cancelled-popup-request': '로그인 창이 닫혔습니다. 다시 시도해 주세요.',
    'auth/unauthorized-domain': '이 주소가 Firebase의 승인된 도메인에 등록되지 않아 로그인할 수 없습니다. 설정 안내서 4단계를 확인해 주세요.',
    'auth/network-request-failed': '네트워크에 연결하지 못해 로그인할 수 없습니다.',
  };
  return map[e && e.code] || `로그인하지 못했습니다. (${(e && (e.code || e.message)) || '알 수 없는 오류'})`;
}

// ──────────────────────────────────────────────────────────────
// 앱 뼈대
// ──────────────────────────────────────────────────────────────
const NAV = [
  { key: 'overview', label: '개요', icon: ICON.overview },
  { key: 'records', label: '기록', icon: ICON.records },
  { key: 'my', label: 'MY', icon: ICON.my, pcOnly: true },
  { key: 'new', label: '입력', icon: ICON.add, editOnly: true },
  { key: 'settings', label: '설정', icon: ICON.settings },
];
function renderShell() {
  const nav = NAV.filter((n) => !n.editOnly || canEdit());
  root.innerHTML = `
  <div class="shell">
    <aside class="side">
      <div class="brand"><img src="icons/icon-192.png" alt=""><div><b>소통기록</b><span>소통 · F/up 관리</span></div></div>
      ${canEdit() ? `<button class="btn primary new" data-go="#/new">＋ 새 기록</button>` : ''}
      <nav class="side-nav">
        ${nav.filter((n) => n.key !== 'new').map((n) => `<button data-go="#/${n.key}" data-nav="${n.key}">${n.icon}<span>${n.label}</span>${n.key === 'overview' ? '<span class="sbadge" id="sideBadge" hidden></span>' : ''}</button>`).join('')}
      </nav>
      <div class="side-foot"><b>${esc(S.me.name || S.user.name || S.me.email)}</b>${esc(ROLE[S.me.role] || '')} · 앱 ${APP_VERSION}</div>
    </aside>
    <div class="main">
      <header class="topbar" id="topbar">
        <h2 id="viewTitle">개요</h2>
        <span class="sync-dot" id="syncDot" title="동기화 상태"></span>
        <span class="sync-text" id="syncText" hidden></span>
        <span class="relay-tag" id="relayTag" title="사내 PC처럼 저장소에 직접 연결할 수 없는 곳에서 접속 중입니다. 다른 사람이 입력한 내용은 1분마다 자동으로 반영되며, 5분 동안 입력이 없으면 자동으로 로그아웃합니다." hidden>사내 PC 접속 중</span>
        <button class="relay-btn" id="relayBtn" data-act="relayRefresh" title="새로 고침: 다른 사람이 입력한 내용을 지금 다시 불러옵니다" aria-label="새로 고침" hidden>${ICON.refresh}</button>
        <span class="sp"></span>
        <span class="idle-clock" id="idleClock" title="사내 PC 접속 중에는 입력이 없으면 자동으로 로그아웃합니다. 마우스나 키보드를 사용하면 남은 시간이 처음으로 돌아갑니다." hidden></span>
        <button class="my-btn mobile-only" data-go="#/my" data-nav="my" title="나와 관련된 기록">MY</button>
        <button class="icon-btn" data-act="quick" data-q="alert" title="납기 알림: 납기가 지났거나 임박한 기록 보기" id="bellBtn">${ICON.bell}<span class="badge" id="bellBadge" hidden></span></button>
        <button class="icon-btn mobile-only" data-go="#/settings" data-nav="settings" title="설정">${ICON.gear}</button>
        <button class="icon-btn pc-only meet-btn" data-act="meeting" title="회의 모드 (글자 크게, 전체 화면)">${ICON.meet}</button>
      </header>
      <main class="wrap" id="view"></main>
    </div>
    <nav class="tabbar">
      ${['overview', 'new', 'records'].map((k) => nav.find((n) => n.key === k)).filter(Boolean).map((n) => n.key === 'new'
        ? `<button class="add-tab" data-go="#/new" data-nav="new" aria-label="새 기록 입력"><span class="plus">${n.icon}</span><span>${n.label}</span></button>`
        : `<button data-go="#/${n.key}" data-nav="${n.key}">${n.icon}<span>${n.label}</span>${n.key === 'overview' ? '<span class="tbadge" id="tabBadge" hidden></span>' : ''}</button>`).join('')}
    </nav>
    <div id="pageHost"></div>
  </div>`;
  window.addEventListener('scroll', onScroll, { passive: true });
}
function onScroll() { const t = $('#topbar'); if (t) t.classList.toggle('scrolled', scrollY > 4); }

function updateChrome() {
  const n = overdueRecs().length;
  for (const id of ['bellBadge', 'tabBadge', 'sideBadge']) {
    const el = $('#' + id);
    if (el) { el.hidden = !n; el.textContent = n; }
  }
  const dot = $('#syncDot'); const txt = $('#syncText');
  if (dot) {
    dot.className = 'sync-dot ' + ({ ok: 'ok', pending: 'pending', error: 'err' }[S.sync] || '');
    dot.title = { ok: '저장소와 연결됨', pending: '저장 중', error: '연결 오류', connecting: '연결 중', offline: '오프라인' }[S.sync] || '';
  }
  const rb = $('#relayBtn');
  if (rb) {
    rb.hidden = !S.relay;
    rb.disabled = S.relayBusy;
    rb.classList.toggle('busy', S.relayBusy);
    const tag = $('#relayTag'); if (tag) tag.hidden = !S.relay;
  }
  if (txt) {
    txt.hidden = !['error', 'offline'].includes(S.sync);
    txt.textContent = S.sync === 'offline' ? '오프라인: 연결되면 자동 저장' : '저장소에 연결하지 못했습니다';
  }
}

// ──────────────────────────────────────────────────────────────
// 라우팅
// ──────────────────────────────────────────────────────────────
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { name: parts[0] || 'overview', id: parts[1] || '' };
}
let lastRouteKey = '';
function route(force = false) {
  if (!S.me) return;
  const r = parseRoute();
  const key = r.name + '/' + r.id;
  const changed = key !== lastRouteKey;
  const prevName = lastRouteKey.split('/')[0];
  // 입력 중인 화면은 데이터가 바뀌어도 다시 그리지 않습니다.
  if (!changed && !force && (r.name === 'new' || r.name === 'edit')) return;
  lastRouteKey = key;
  // PC에서는 기록을 수정할 때 화면을 바꾸지 않고, 목록에서 펼쳐진 자리에 수정 칸을 보여 줍니다.
  const inlineEdit = r.name === 'edit' && pcMQ.matches && canEdit() && S.records.some((x) => x.id === r.id);
  document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('on', b.dataset.nav === (inlineEdit ? 'records' : r.name === 'edit' ? 'new' : r.name)));
  const titles = { my: 'MY', overview: '개요', records: '소통 기록', new: '새 기록', edit: '기록 수정', settings: '설정' };
  $('#viewTitle').textContent = inlineEdit ? titles.records : (titles[r.name] || '개요');
  const view = $('#view');
  const host = $('#pageHost');
  if (r.name === 'records' || inlineEdit) {
    const sameList = (!changed || inlineEdit || prevName === 'edit') && view.dataset.view === 'records';
    renderRecords(view, r.id, sameList);
  } else {
    host.innerHTML = '';
    document.body.style.overflow = '';
    if (r.name === 'new') renderForm(view, null);
    else if (r.name === 'edit') renderForm(view, S.records.find((x) => x.id === r.id));
    else if (r.name === 'settings') renderSettings(view);
    else if (r.name === 'my') renderMy(view);
    else renderOverview(view);
  }
  if (changed && !inlineEdit && !(r.name === 'records' && (r.id || prevName === 'records' || (prevName === 'edit' && pcMQ.matches)))) scrollTo(0, 0);
  if (changed && r.name === 'records' && r.id && pcMQ.matches) $('tr.sel')?.scrollIntoView({ block: 'nearest' });
  updateChrome();
}

// ──────────────────────────────────────────────────────────────
// 개요
// ──────────────────────────────────────────────────────────────
function itemHTML(r, opts = {}) {
  const due = dueInfo(r);
  const sel = opts.selected === r.id;
  return `<button class="item${sel ? ' sel' : ''}${r.archived ? ' archived' : ''}" data-go="#/records/${r.id}">
    <div class="i-main">
      <div class="item-top"><span class="d">${shortDate(r.date)}</span>${r.targets.length ? `<span class="ch">${esc(targetShort(r))}</span>` : ''}<span class="st st-${r.status}">${STATUS[r.status]?.label || ''}</span>${originTag(r)}${r.category ? `<span class="tag">${esc(r.category)}</span>` : ''}</div>
      <div class="item-title">${r.priority === 'high' ? '<span class="pri-high" title="중요">● </span>' : ''}${esc(r.title)}</div>
    </div>
    <div class="i-owner">${r.owner ? esc(r.owner) : '<span class="none">미정</span>'}</div>
    <div class="i-due">${r.dueDate ? `<b>${shortDate(r.dueDate)}</b>${due && r.status !== 'done' ? `<span class="due ${due.cls}">${due.text}</span>` : ''}` : '<span class="none">-</span>'}</div>
  </button>`;
}
// 대상자 표시: F/up으로 소통을 마친 대상자에는 확인 표시를 붙입니다.
const targetCells = (r) => { const c = coveredSet(r); return r.targets.map((t) => `<span class="tg${c.has(t) ? ' ok' : ''}">${c.has(t) ? '✓ ' : ''}${esc(t)}</span>`).join(''); };
const oneLine = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x; };
function rowHTML(r, selId) {
  const due = dueInfo(r); const lf = lastFu(r); const sel = selId === r.id;
  return `<tr class="${sel ? 'sel' : ''}${r.archived ? ' archived' : ''}" data-go="${sel ? '#/records' : `#/records/${r.id}`}">
    <td class="d">${shortDate(r.date)}</td><td class="nw tgs">${targetCells(r)}</td><td class="nw">${r.category ? `<span class="tag">${esc(r.category)}</span>` : ''}</td>
    <td class="t">${r.priority === 'high' ? '<span class="pri-high" title="중요">● </span>' : ''}${originTag(r) ? originTag(r) + ' ' : ''}${esc(r.title)}${r.content ? `<div class="snip">${esc(oneLine(r.content, 140))}</div>` : ''}</td>
    <td class="nw"><span class="st st-${r.status}">${STATUS[r.status]?.label || ''}</span></td>
    <td class="nw">${r.dueDate ? `${shortDate(r.dueDate)} ${due && r.status !== 'done' ? `<span class="due ${due.cls}">${due.text}</span>` : ''}` : '<span style="color:var(--text-faint)">-</span>'}</td>
    <td class="nw">${esc(r.owner)}</td><td class="fu">${lf ? `<b class="num">${shortDate(lf.date)}</b> ${esc(oneLine(lf.text, 90))}` : ''}</td></tr>${sel ? '<tr class="expand"><td colspan="8"><div id="inlineDetail"></div></td></tr>' : ''}`;
}
// 휴대폰에서는 목록(list), PC에서는 가로로 넓은 표(grid)가 보입니다.
function listBlock(list, selId, emptyText) {
  return `<div class="list cards">${list.length ? `<div class="list-head"><span>내용</span><span>담당</span><span>납기</span></div>${list.map((r) => itemHTML(r, { selected: selId })).join('')}` : `<div class="empty">${emptyText}</div>`}</div>
    <table class="grid"><thead><tr><th>등록일</th><th>대상자</th><th>카테고리</th><th>요지 / 내용</th><th>상태</th><th>납기</th><th>F/up 담당</th><th>최근 F/up</th></tr></thead>
      <tbody>${list.length ? list.map((r) => rowHTML(r, selId)).join('') : `<tr class="none"><td colspan="8" class="empty">${emptyText}</td></tr>`}</tbody></table>`;
}

// 통계용 가로 막대 표: rows = [{ label, n, extra }]
function statTable(head, rows, emptyText) {
  if (!rows.length) return `<div class="list"><div class="empty">${emptyText}</div></div>`;
  const max = Math.max(1, ...rows.map((x) => x.n));
  return `<table class="stat"><thead><tr>${head.map((h, i) => `<th class="${i >= 1 ? 'r' : ''}"${i === 0 ? ' colspan="2"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((x) => `<tr>
    <th>${esc(x.label)}</th><td class="b"><span class="bar"><i class="${x.tone || ''}" style="width:${(x.n / max) * 100}%"></i></span></td>
    <td class="n">${x.n}</td>${(x.extra || []).map((e) => `<td class="n ${e.cls || ''}">${e.v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function renderOverview(view) {
  view.dataset.view = 'overview';
  // 관리자와 조합담당자는 전체 공개 기록과 담당자 전용 기록의 통계를 스위치로 나누어 봅니다.
  // 그 밖의 등급에게는 스위치가 없고, 받아 온 기록(전체 공개)만으로 통계를 냅니다.
  const sc = canPrivate() ? (S.ovScope === 'private' ? 'private' : 'all') : '';
  const all = sc ? S.records.filter((r) => (isPriv(r) ? 'private' : 'all') === sc) : S.records;
  const active = () => all.filter((r) => !r.archived);
  const t = today(); const month = t.slice(0, 7);
  const open = active().filter((r) => r.status !== 'done');
  const over = open.filter((r) => r.dueDate && r.dueDate < t).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const soon = open.filter((r) => r.dueDate && r.dueDate >= t && daysBetween(t, r.dueDate) <= SOON_DAYS);
  const doneMonth = active().filter((r) => r.status === 'done' && (r.completedAt || '').startsWith(month));
  const d = new Date();

  // 처리 지표 (보관한 기록 포함)
  const done = all.filter((r) => r.status === 'done' && r.completedAt);
  const leadDays = done.filter((r) => r.date).map((r) => Math.max(0, daysBetween(r.date, r.completedAt)));
  const avgLead = leadDays.length ? (leadDays.reduce((a, b) => a + b, 0) / leadDays.length) : null;
  const doneWithDue = done.filter((r) => r.dueDate);
  const onTime = doneWithDue.filter((r) => r.completedAt <= r.dueDate).length;
  const onTimeRate = doneWithDue.length ? Math.round((onTime / doneWithDue.length) * 100) : null;

  // 상태별
  const byStatus = STATUS_KEYS.map((k) => ({ label: STATUS[k].label, n: active().filter((r) => r.status === k).length, tone: k === 'done' ? 'ok' : '' }));
  // 구분별 현황: 조합 요청과 노경 필요를 각각 보여 줍니다.
  const originPanel = (k) => {
    const a = active().filter((r) => og(r) === k); const o = a.filter((r) => r.status !== 'done');
    const ov = o.filter((r) => r.dueDate && r.dueDate < t);
    const so = o.filter((r) => r.dueDate && r.dueDate >= t && daysBetween(t, r.dueDate) <= SOON_DAYS);
    const dn = a.filter((r) => r.status === 'done');
    return `<div class="summary og-${k}">
      <div class="s-head"><b>${ORIGIN[k]}</b><span>전체 ${a.length}건</span></div>
      <div class="s-grid">
        <button class="s-cell" data-act="quick" data-q="open" data-o="${k}"><span class="v">${o.length}</span><span class="k">진행 중</span></button>
        <button class="s-cell ${ov.length ? 'alert' : ''}" data-act="quick" data-q="over" data-o="${k}"><span class="v">${ov.length}</span><span class="k">납기 지남</span></button>
        <button class="s-cell ${so.length ? 'warn' : ''}" data-act="quick" data-q="soon" data-o="${k}"><span class="v">${so.length}</span><span class="k">${SOON_DAYS}일 내 납기</span></button>
        <button class="s-cell" data-act="quick" data-q="done" data-o="${k}"><span class="v">${dn.length}</span><span class="k">완료</span></button>
      </div>
    </div>`;
  };
  // 대상자별: 전체 건수와 진행 중 건수
  const group = (list, key) => { const m = new Map(); list.forEach((r) => { const k = r[key] || '미입력'; m.set(k, (m.get(k) || 0) + 1); }); return m; };
  const countTargets = (list) => { const m = new Map(); list.forEach((r) => (r.targets.length ? r.targets : ['미입력']).forEach((k) => m.set(k, (m.get(k) || 0) + 1))); return m; };
  const chAll = countTargets(active()); const chOpen = countTargets(open);
  const byChannel = [...chAll.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, n]) => ({ label: k, n, extra: [{ v: chOpen.get(k) || 0 }] }));
  // 담당별: 진행 중 건수와 납기 지난 건수
  const owOpen = group(open, 'owner'); const owOver = group(over, 'owner');
  const byOwner = [...owOpen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => ({ label: k === '미입력' ? '미정' : k, n, extra: [{ v: owOver.get(k) || 0, cls: owOver.get(k) ? 'bad' : 'zero' }] }));
  // 카테고리별 (카테고리를 쓰는 경우에만)
  const hasCat = (S.settings.categories || []).length > 0 || active().some((r) => r.category);
  const catAll = group(active(), 'category'); const catOpen = group(open, 'category');
  const byCat = [...catAll.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => ({ label: k === '미입력' ? '미분류' : k, n, extra: [{ v: catOpen.get(k) || 0 }] }));
  view.innerHTML = `
    ${demoBar()}
    <div class="ov-head"><div class="ov-date">${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 기준 현황</div>${sc ? `<div class="seg" id="ovScope">${['all', 'private'].map((k) => `<button data-act="ovScope" data-v="${k}" class="${sc === k ? 'on' : ''}">${SCOPE[k]}</button>`).join('')}</div>` : ''}</div>
    <div class="og-panels">${originPanel('in')}${originPanel('out')}</div>
    <div class="kpis">
      <div class="kpi"><span class="k">전체 기록</span><span class="v">${active().length}<small>건</small></span></div>
      <div class="kpi"><span class="k">완료율</span><span class="v">${active().length ? Math.round((active().filter((r) => r.status === 'done').length / active().length) * 100) : 0}<small>%</small></span></div>
      <div class="kpi"><span class="k">평균 처리 기간</span><span class="v">${avgLead === null ? '-' : (Math.round(avgLead * 10) / 10)}<small>${avgLead === null ? '' : '일'}</small></span></div>
      <div class="kpi"><span class="k">납기 준수율</span><span class="v">${onTimeRate === null ? '-' : onTimeRate}<small>${onTimeRate === null ? '' : '%'}</small></span></div>
    </div>
    ${over.length ? `<section class="sec alert"><div class="sec-head"><h3>납기가 지난 기록</h3><span class="cnt">${over.length}건</span></div>${listBlock(over, '', '')}</section>` : ''}
    <div class="stat-grid">
      <section class="sec"><div class="sec-head"><h3>상태별</h3><span class="cnt">보관 제외</span></div>${statTable(['상태', '건수'], byStatus, '')}</section>
      <section class="sec"><div class="sec-head"><h3>대상자별</h3></div>${statTable(['대상자', '전체', '진행 중'], byChannel, '아직 기록이 없습니다.')}</section>
      <section class="sec"><div class="sec-head"><h3>F/up 담당별</h3><span class="cnt">진행 중인 기록</span></div>${statTable(['담당', '진행 중', '납기 지남'], byOwner, '진행 중인 기록이 없습니다.')}</section>
      ${hasCat ? `<section class="sec"><div class="sec-head"><h3>카테고리별</h3></div>${statTable(['카테고리', '전체', '진행 중'], byCat, '아직 기록이 없습니다.')}</section>` : ''}
    </div>
    <div class="hint" style="margin-top:0">평균 처리 기간은 등록일부터 완료일까지의 평균 일수이고, 납기 준수율은 납기일이 있는 완료 기록 중 납기일 안에 완료한 비율입니다.</div>
    <div class="version">앱 ${APP_VERSION}</div>`;
}
// MY: 나와 관련된 기록 (내가 F/up 담당, 내가 등록, 내가 F/up 작성)
function renderMy(view) {
  view.dataset.view = 'my';
  const me = S.me; const myName = (me.name || '').trim();
  const byDue = (a, b) => (a.status === 'done') - (b.status === 'done') || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (b.date || '').localeCompare(a.date || '');
  const byDate = (a, b) => (b.date || '').localeCompare(a.date || '');
  const mine = active().filter((r) => myName && (r.owner || '').trim() === myName);
  const mineOpen = mine.filter((r) => r.status !== 'done').sort(byDue);
  const mineDone = mine.filter((r) => r.status === 'done').sort(byDate);
  const created = active().filter((r) => r.createdBy === me.email).sort(byDate);
  const wrote = active().filter((r) => (r.followups || []).some((f) => f.by === me.email)).sort(byDate);
  const t = today();
  const myOver = mineOpen.filter((r) => r.dueDate && r.dueDate < t).length;
  const mySoon = mineOpen.filter((r) => r.dueDate && r.dueDate >= t && daysBetween(t, r.dueDate) <= SOON_DAYS).length;
  const tab = S.myTab || 'owner';
  const tabs = [['owner', '내가 담당', mineOpen.length], ['created', '내가 등록', created.length], ['wrote', '내가 F/up 작성', wrote.length], ['done', '담당 완료', mineDone.length]];
  const lists = { owner: mineOpen, created, wrote, done: mineDone };
  const empty = { owner: '내가 F/up 담당인 미완료 기록이 없습니다.', created: '내가 등록한 기록이 없습니다.', wrote: '내가 F/up을 작성한 기록이 없습니다.', done: '내가 담당해서 완료한 기록이 없습니다.' };
  view.innerHTML = `
    ${demoBar()}
    <div class="kpis">
      <div class="kpi"><span class="k">내가 담당 (미완료)</span><span class="v">${mineOpen.length}<small>건</small></span></div>
      <div class="kpi"><span class="k">그중 납기 지남</span><span class="v" ${myOver ? 'style="color:var(--danger)"' : ''}>${myOver}<small>건</small></span></div>
      <div class="kpi"><span class="k">그중 ${SOON_DAYS}일 내 납기</span><span class="v" ${mySoon ? 'style="color:var(--hot)"' : ''}>${mySoon}<small>건</small></span></div>
      <div class="kpi"><span class="k">내가 등록</span><span class="v">${created.length}<small>건</small></span></div>
    </div>
    <div class="seg" style="margin-bottom:12px">${tabs.map(([k, l, n]) => `<button data-act="myTab" data-v="${k}" class="${tab === k ? 'on' : ''}">${l} ${n}</button>`).join('')}</div>
    ${listBlock(lists[tab], '', empty[tab])}
    <div class="hint">"내가 담당"은 F/up 담당이 내 이름(${esc(myName) || '이름 미등록'})으로 지정된 기록입니다. 보관한 기록은 제외합니다.</div>`;
}
function demoBar() {
  return DEMO ? '<div class="demo-bar">미리보기 모드입니다. Firebase를 연결하기 전이라 예시 데이터가 이 기기에만 저장됩니다.</div>' : '';
}

// ──────────────────────────────────────────────────────────────
// 기록 목록 + 상세
// ──────────────────────────────────────────────────────────────
function filtered() {
  const f = S.filters; const t = today();
  let list = S.records.filter((r) => (f.archived ? r.archived : !r.archived));
  if (f.quick === 'over') list = list.filter((r) => r.status !== 'done' && r.dueDate && r.dueDate < t);
  else if (f.quick === 'alert') list = list.filter((r) => r.status !== 'done' && r.dueDate && daysBetween(t, r.dueDate) <= SOON_DAYS);
  else if (f.quick === 'soon') list = list.filter((r) => r.status !== 'done' && r.dueDate && r.dueDate >= t && daysBetween(t, r.dueDate) <= SOON_DAYS);
  else if (f.quick === 'donemonth') list = list.filter((r) => r.status === 'done' && (r.completedAt || '').startsWith(t.slice(0, 7)));
  if (f.status === 'open') list = list.filter((r) => r.status !== 'done');
  else if (f.status !== 'all') list = list.filter((r) => r.status === f.status);
  if (f.origin) list = list.filter((r) => og(r) === f.origin);
  if (f.scope && canPrivate()) list = list.filter((r) => (isPriv(r) ? 'private' : 'all') === f.scope);
  if (f.cat) list = list.filter((r) => (f.cat === '__none' ? !r.category : r.category === f.cat));
  if (f.q.trim()) {
    const q = f.q.trim().toLowerCase();
    list = list.filter((r) => [r.title, r.content, r.channel, r.owner, r.category, ...(r.followups || []).map((x) => x.text)].join(' ').toLowerCase().includes(q));
  }
  const by = {
    due: (a, b) => (a.status === 'done') - (b.status === 'done') || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (b.date || '').localeCompare(a.date || ''),
    date: (a, b) => (b.date || '').localeCompare(a.date || ''),
    updated: (a, b) => (toDate(b.updatedAt) || 0) - (toDate(a.updatedAt) || 0),
  }[f.sort];
  return list.sort(by);
}
const QUICK_LABEL = { alert: `납기 알림 (지남·${SOON_DAYS}일 내 임박)`, over: '납기 지남', soon: `${SOON_DAYS}일 내 납기`, donemonth: '이번 달 완료' };

function renderRecords(view, selId, keepToolbar) {
  const f = S.filters;
  let sel = selId ? S.records.find((r) => r.id === selId) : null;
  let list = filtered();
  // 선택한 기록이 현재 조건에 걸러져 있으면 조건을 풀어서 보이게 합니다.
  if (sel && !list.includes(sel)) {
    Object.assign(f, { quick: '', status: 'all', cat: '', origin: '', q: '', archived: !!sel.archived });
    list = filtered(); keepToolbar = false;
  }
  const pc = pcMQ.matches;
  const editing = pc && parseRoute().name === 'edit' && !!sel;
  // 수정 중에 목록이 다시 그려져도(검색, 걸러 보기) 작성 중인 수정 칸은 그대로 유지합니다.
  const keptForm = editing && $('#recForm') && $('#recForm').dataset.id === selId ? $('#recForm') : null;
  if (keptForm) keptForm.remove();
  const cats = S.settings.categories || [];
  const active0 = document.activeElement;
  const focusId = active0 && ['fuText', 'fuDate', 'fuPeopleEtc', 'noteText', 'feText', 'fePeople'].includes(active0.id) ? active0.id : '';
  const caret = ['fuText', 'fuPeopleEtc', 'noteText', 'feText', 'fePeople'].includes(focusId) ? [active0.selectionStart, active0.selectionEnd] : null;
  const listHTML = `
    ${f.quick ? `<div class="filter-sum">바로 보기: <b>${QUICK_LABEL[f.quick]}</b> ${list.length}건<button data-act="clearQuick">해제</button></div>` : ''}
    ${listBlock(list, selId, '조건에 맞는 기록이 없습니다.')}`;

  if (keepToolbar && $('#recList')) {
    $('#recList').innerHTML = listHTML;
    $('#recCount').textContent = `${list.length}건`;
  } else {
    view.dataset.view = 'records';
    view.innerHTML = `
      ${demoBar()}
      <div class="toolbar">
        <div class="search">${ICON.search}<input class="input" id="q" type="search" placeholder="요지, 내용, 대상자, F/up 검색" value="${esc(f.q)}"></div>
        <div class="seg" id="statusSeg">${[['open', '미완료'], ['all', '전체'], ...STATUS_KEYS.map((k) => [k, STATUS[k].label])].map(([k, l]) => `<button data-act="status" data-v="${k}" class="${f.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="seg" id="originSeg">${[['', '전체 구분'], ['in', ORIGIN.in], ['out', ORIGIN.out]].map(([k, l]) => `<button data-act="origin" data-v="${k}" class="${f.origin === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${canPrivate() ? `<div class="seg" id="scopeSeg">${[['', '전체 범위'], ['all', SCOPE.all], ['private', SCOPE.private]].map(([k, l]) => `<button data-act="scope" data-v="${k}" class="${(f.scope || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
        ${cats.length ? `<div class="chips scroll"><button class="chip sub ${!f.cat ? 'on' : ''}" data-act="cat" data-v="">전체 분류</button>${cats.map((c) => `<button class="chip sub ${f.cat === c ? 'on' : ''}" data-act="cat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}<button class="chip sub ${f.cat === '__none' ? 'on' : ''}" data-act="cat" data-v="__none">미분류</button></div>` : ''}
        <div class="tool-row">
          <select class="input" id="sort"><option value="due">납기 빠른 순</option><option value="date">등록일 최신순</option><option value="updated">최근 수정순</option></select>
          <button class="chip ${f.archived ? 'on' : ''}" data-act="archived">보관함</button>
          <span class="sp"></span>
          <span class="num" id="recCount" style="font-size:12px;color:var(--text-4);font-weight:700">${list.length}건</span>
          <button class="btn sm soft" data-act="export" title="전체 기록을 회의 화면용 HTML과 엑셀 파일로 만들어 메일로 보내거나 저장합니다">내보내기</button>
        </div>
      </div>
      <div id="recList">${listHTML}</div>`;
    $('#sort').value = f.sort;
    $('#q').addEventListener('input', (e) => { S.filters.q = e.target.value; renderRecords(view, parseRoute().id, true); });
    $('#sort').addEventListener('change', (e) => { S.filters.sort = e.target.value; renderRecords(view, parseRoute().id, true); });
  }

  const host = $('#pageHost');
  if (pc) {
    // PC: 선택한 줄 바로 아래로 상세와 F/up 작성란이 펼쳐집니다.
    host.innerHTML = ''; document.body.style.overflow = '';
    const inline = $('#inlineDetail');
    if (sel && inline) {
      renderDetail(inline, sel, true, editing);
      if (editing) {
        const slot = $('#editSlot', inline) || inline;
        if (keptForm) slot.replaceChildren(keptForm);
        else renderForm(slot, sel, true);
      }
    }
  } else if (selId && sel) {
    let page = $('.page', host);
    if (!page) { host.innerHTML = '<div class="page" id="detailPage"></div>'; page = $('.page', host); document.body.style.overflow = 'hidden'; }
    renderDetail(page, sel, false);
  } else {
    host.innerHTML = ''; document.body.style.overflow = '';
  }
  if (focusId) {
    const el = $('#' + focusId);
    if (el) { el.focus(); if (caret) el.setSelectionRange(caret[0], caret[1]); }
  }
}

// 사용자가 늘려 놓은 입력 칸의 높이를 기억합니다. 화면이 다시 그려져도(자동 반영 포함) 줄어들지 않게 합니다.
const BOX_KEY = 'unionlog-box-h';
const boxH = (() => { try { return JSON.parse(localStorage.getItem(BOX_KEY)) || {}; } catch (e) { return {}; } })();
function restoreBoxHeights(root) {
  ['fuText', 'noteText'].forEach((id) => { const t = $('#' + id, root); if (t && boxH[id]) t.style.height = boxH[id]; });
}
document.addEventListener('pointerup', (e) => {
  const t = e.target;
  if (!t || !['fuText', 'noteText'].includes(t.id) || !t.style.height || boxH[t.id] === t.style.height) return;
  boxH[t.id] = t.style.height;
  try { localStorage.setItem(BOX_KEY, JSON.stringify(boxH)); } catch (err) { /* 저장하지 못해도 동작에는 영향이 없습니다. */ }
});

const newDraft = (r) => ({ id: r ? r.id : '', text: '', date: today(), targets: [], people: [], etc: '', note: null });
function renderDetail(el, r, wide, editing) {
  // 다시 그려도 작성 중인 F/up 내용은 유지합니다.
  const draft = S.draft.id === r.id ? S.draft : newDraft(r);
  const histOpen = S.histOpen === r.id;
  const scroll = el.scrollTop;
  const due = dueInfo(r);
  const editable = canEdit() && !r.archived;
  const fus = (r.followups || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || ''));
  const statusSeg = editable ? `<div class="seg ${wide ? '' : 'full'}">${STATUS_KEYS.map((k) => `<button data-act="setStatus" data-id="${r.id}" data-v="${k}" class="${r.status === k ? 'on' : ''}">${STATUS[k].label}</button>`).join('')}</div>` : '';
  const actions = `${editable ? `<button class="btn ${wide ? 'sm' : 'grow'}" data-go="#/edit/${r.id}">수정</button>` : ''}
    ${canEdit() ? `<button class="btn ${wide ? 'sm' : ''}" data-act="archive" data-id="${r.id}">${r.archived ? '보관 해제' : '보관'}</button>` : ''}
    ${isAdmin() ? `<button class="btn danger ${wide ? 'sm' : ''}" data-act="delete" data-id="${r.id}">삭제</button>` : ''}`;
  const info = `<div class="info-box">
      ${wide ? `<div class="info-row"><span class="k">등록일</span><span class="v">${fullDate(r.date)}</span></div>
      <div class="info-row"><span class="k">대상자</span><span class="v tgs">${targetCells(r) || '<span style="color:var(--text-4)">미입력</span>'}</span></div>` : ''}
      <div class="info-row"><span class="k">구분</span><span class="v">${ORIGIN[og(r)]}</span></div>
      <div class="info-row"><span class="k">납기일</span><span class="v">${r.dueDate ? `${fullDate(r.dueDate)} ${due ? `<span class="due ${due.cls}">${due.text}</span>` : ''}` : '<span style="color:var(--text-4)">없음</span>'}</span></div>
      <div class="info-row"><span class="k">F/up 담당</span><span class="v">${esc(r.owner) || '<span style="color:var(--text-4)">미정</span>'}</span></div>
      <div class="info-row"><span class="k">중요도</span><span class="v ${r.priority === 'high' ? 'pri-high' : ''}">${PRIORITY[r.priority || 'normal']}</span></div>
      ${r.category && wide ? `<div class="info-row"><span class="k">카테고리</span><span class="v">${esc(r.category)}</span></div>` : ''}
      ${r.completedAt ? `<div class="info-row"><span class="k">완료일</span><span class="v">${fullDate(r.completedAt)}</span></div>` : ''}
    </div>`;
  const covered = coveredSet(r);
  const pending = r.targets.filter((t) => !covered.has(t));
  const fuTargets = [...pending, ...r.targets.filter((t) => covered.has(t))];
  const draftTargets = (draft.targets || []).filter((t) => fuTargets.includes(t));
  const memberNames = [...new Set(S.members.map((m) => (m.name || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  const fuPeople = (x) => (Array.isArray(x.people) && x.people.length ? x.people.join(', ') : (x.byName || nameOf(x.by)));
  const fe = S.fuEdit && S.fuEdit.rec === r.id ? S.fuEdit : null;
  const fuItem = (x) => (editable && fe && fe.fu === x.id
    ? `<li class="fu-edit"><div class="t-head"><b>F/up 수정</b>${fuTargetsOf(x).map((t) => `<span class="tg ok">${esc(t)}</span>`).join('')}</div>
        <div class="fe-row"><input class="input" type="date" id="feDate" value="${esc(fe.date)}" aria-label="소통 날짜"><input class="input" id="fePeople" value="${esc(fe.people)}" placeholder="소통한 인원 (여러 명은 쉼표로 구분)" maxlength="300" aria-label="소통한 인원"></div>
        <textarea class="input" id="feText" maxlength="5000" aria-label="소통 내용">${esc(fe.text)}</textarea>
        <div class="fe-actions"><button class="btn sm" data-act="cancelFuEdit">취소</button><button class="btn sm primary" data-act="saveFuEdit" data-id="${r.id}" data-fu="${esc(x.id)}">저장</button></div></li>`
    : `<li><div class="t-head"><b>${fullDate(x.date)}</b>${fuTargetsOf(x).map((t) => `<span class="tg ok">${esc(t)}</span>`).join('')}${editable ? `<span class="t-btns"><button class="edit" data-act="editFu" data-id="${r.id}" data-fu="${esc(x.id)}" title="이 F/up 내역 수정">수정</button><button class="del" data-act="delFu" data-id="${r.id}" data-fu="${esc(x.id)}" title="삭제">×</button></span>` : ''}</div><div class="t-who">소통한 인원: ${esc(fuPeople(x))}</div><div class="t-text">${esc(x.text)}</div></li>`);
  const fuBlock = `<div class="card">
      ${r.targets.length ? `<div class="tg-line"><span class="k">소통 대상 ${r.targets.length - pending.length}/${r.targets.length}</span><span class="tgs">${targetCells(r)}</span></div>` : ''}
      ${editable ? `<div class="fu-form">
        <div class="fu-line">
          <input class="input" type="date" id="fuDate" value="${esc(draft.date)}" aria-label="소통 날짜">
        </div>
        ${r.targets.length ? `<div class="fu-people"><span class="lbl">소통 대상 <small>함께 소통한 대상자는 여러 명 선택</small></span>
          <div class="chips" id="fuTargets">${fuTargets.map((t) => `<button type="button" class="chip sub ${draftTargets.includes(t) ? 'on' : ''}" data-act="fuTargetPick" data-v="${esc(t)}">${covered.has(t) ? '✓ ' : ''}${esc(t)}</button>`).join('')}</div>
        </div>` : ''}
        <div class="fu-people"><span class="lbl">소통한 인원</span>
          <div class="chips">${memberNames.map((n) => `<button type="button" class="chip sub ${draft.people.includes(n) ? 'on' : ''}" data-act="fuPerson" data-v="${esc(n)}">${esc(n)}</button>`).join('')}</div>
          <input class="input" id="fuPeopleEtc" value="${esc(draft.etc)}" placeholder="기타 인원 직접 입력 (여러 명은 쉼표로 구분)" maxlength="200" aria-label="기타 소통 인원">
        </div>
        <textarea class="input" id="fuText" placeholder="소통 내용을 적어 주세요" aria-label="소통 내용">${esc(draft.text)}</textarea>
        <button class="btn primary" data-act="addFu" data-id="${r.id}">F/up 추가</button>
      </div>` : ''}
      ${fus.length ? `<ul class="timeline">${fus.map((x) => `${fuItem(x)}`).join('')}</ul>` : `<div class="empty" style="padding-bottom:6px">아직 F/up 내역이 없습니다.</div>`}
    </div>`;
  const noteVal = draft.note !== null && draft.note !== undefined ? draft.note : (r.note || '');
  const noteBlock = editable
    ? `<div class="eyebrow">비고</div><div class="card"><textarea class="input" id="noteText" placeholder="소통 외에 참고할 내용이 있으면 적어 주세요" maxlength="5000" aria-label="비고" style="min-height:64px">${esc(noteVal)}</textarea><button class="btn sm" data-act="saveNote" data-id="${r.id}" style="margin-top:8px">비고 저장</button></div>`
    : (r.note ? `<div class="eyebrow">비고</div><div class="card"><div class="body-text">${esc(r.note)}</div></div>` : '');
  const hist = `<div class="card"><details class="hist" ${histOpen ? 'open' : ''}><summary>변경 이력</summary><ul class="hist-list" id="histList"><li>불러오는 중</li></ul></details></div>`;
  const foot = `<div class="d-foot">등록 ${esc(nameOf(r.createdBy))} · ${stamp(r.createdAt)}${wide ? ' / ' : '<br>'}최종 수정 ${esc(nameOf(r.updatedBy))} · ${stamp(r.updatedAt)}</div>`;

  if (wide) {
    const none = (t) => `<span style="color:var(--text-4)">${t}</span>`;
    const row = (k, v, cls) => `<div class="info-row ${cls || ''}"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    const infoWide = `<div class="info-box">
      ${row('등록일', fullDate(r.date))}
      ${row('대상자', targetCells(r) || none('미입력'), 'tgs-row')}
      ${row('요지', `<b>${esc(r.title)}</b>`)}
      ${row('상세 내용', r.content ? `<div class="body-text">${esc(r.content)}</div>` : none('없음'), 'top')}
      ${row('구분', ORIGIN[og(r)])}
      ${canPrivate() ? row('공개 범위', SCOPE[isPriv(r) ? 'private' : 'all']) : ''}
      ${row('카테고리', r.category ? esc(r.category) : none('없음'))}
      ${row('납기일', r.dueDate ? `${fullDate(r.dueDate)} ${due ? `<span class="due ${due.cls}">${due.text}</span>` : ''}` : none('없음'))}
      ${row('F/up 담당', esc(r.owner) || none('미정'))}
      ${row('중요도', `<span class="${r.priority === 'high' ? 'pri-high' : ''}">${PRIORITY[r.priority || 'normal']}</span>`)}
      ${row('상태', statusSeg || `<span class="st st-${r.status}">${STATUS[r.status]?.label}</span>`)}
      ${r.completedAt ? row('완료일', fullDate(r.completedAt)) : ''}
    </div>`;
    const off = editing ? 'class="w-off" inert' : '';
    el.innerHTML = `<div class="detail wide ${editing ? 'editing' : ''}">
      <div class="w-grid">
        <div>
          <div class="w-head"><span class="eyebrow">${editing ? '기록 수정' : '기록 내용'}</span>${r.archived ? '<span class="tag">보관됨</span>' : ''}<span class="sp"></span>${editing ? '' : `${actions}<button class="btn sm" data-go="#/records">접기</button>`}</div>
          ${editing ? '<div id="editSlot"></div>' : infoWide}
          <div ${off}>${noteBlock}${hist}${foot}</div>
        </div>
        <div ${off}><div class="w-head"><span class="eyebrow">F/UP 내역 · ${fus.length}건</span></div>${fuBlock}</div>
      </div></div>`;
  } else {
    el.innerHTML = `
    <div class="page-top"><button class="back" data-act="back">${ICON.back}뒤로</button></div>
    <div class="detail">
      <div class="d-hero">
        <div class="chips-line"><span class="st st-${r.status}">${STATUS[r.status]?.label}</span>${originTag(r)}${r.category ? `<span class="tag">${esc(r.category)}</span>` : ''}${r.priority === 'high' ? '<span class="tag">중요</span>' : ''}${r.archived ? '<span class="tag">보관됨</span>' : ''}</div>
        <h3>${esc(r.title)}</h3>
        <div class="meta"><b>${fullDate(r.date)}</b>${r.channel ? ` · 대상자 ${esc(r.channel)}` : ''}</div>
      </div>
      ${statusSeg ? `<div style="margin-bottom:13px">${statusSeg}</div>` : ''}
      ${info}
      ${r.content ? `<div class="eyebrow">내용</div><div class="card"><div class="body-text">${esc(r.content)}</div></div>` : ''}
      <div class="eyebrow">F/UP 내역 · ${fus.length}건</div>
      ${fuBlock}${noteBlock}
      <div class="btn-row" style="margin:4px 0 13px">${actions}</div>
      ${hist}${foot}
    </div>`;
  }
  el.scrollTop = scroll;
  restoreBoxHeights(el);
  const det = el.querySelector('details.hist');
  det.addEventListener('toggle', () => { S.histOpen = det.open ? r.id : ''; if (det.open) loadHistory(r.id, el); });
  if (det.open) loadHistory(r.id, el);
}
async function loadHistory(id, el) {
  const ul = el.querySelector('#histList');
  try {
    const logs = (await S.db.getLogs(id, canPrivate())).sort((a, b) => (toDate(b.at) || 0) - (toDate(a.at) || 0));
    ul.innerHTML = logs.length ? logs.map((l) => `<li><b>${esc(l.byName || nameOf(l.by))}</b> · ${stamp(l.at)}<br>${esc(l.summary)}</li>`).join('') : '<li>이력이 없습니다.</li>';
  } catch (e) { ul.innerHTML = '<li>이력을 불러오지 못했습니다.</li>'; }
}

// ──────────────────────────────────────────────────────────────
// 입력·수정
// ──────────────────────────────────────────────────────────────
function renderForm(view, rec, inline) {
  if (!inline) view.dataset.view = 'form';
  if (!canEdit()) { view.innerHTML = '<div class="empty">열람자는 기록을 작성할 수 없습니다.</div>'; return; }
  if (location.hash.startsWith('#/edit') && !rec) { view.innerHTML = '<div class="empty">기록을 찾을 수 없습니다.</div>'; return; }
  const r = rec || { date: today(), channel: '', title: '', content: '', category: '', priority: 'normal', status: 'progress', dueDate: '', owner: '' };
  const cats = S.settings.categories || [];
  const catList = r.category && !cats.includes(r.category) ? [...cats, r.category] : cats;
  const rTargets = rec ? rec.targets : [];
  const etcTargets = rTargets.filter((x) => !TARGET_ALL.includes(x));
  const ownerNames = [...new Set(S.members.map((m) => (m.name || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  const ownerEtc = !!r.owner && !ownerNames.includes(r.owner);
  // PC에서는 기록 화면과 같은 줄 모양을 유지하기 위해, 고르는 항목을 목록(select)으로 표시합니다.
  const pcForm = pcMQ.matches;
  const segField = (cls, label, id, name, opts, cur, hintText) => (pcForm
    ? `<div class="field ${cls}"><label for="${id}">${label}</label><select class="input" id="${id}" name="${name}">${opts.map(([k, t]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`
    : `<div class="field ${cls}"><span class="lbl">${label}</span><div class="seg full" id="${id}">${opts.map(([k, t]) => `<button type="button" data-act="pickSeg" data-name="${name}" data-v="${k}" class="${cur === k ? 'on' : ''}">${t}</button>`).join('')}</div><input type="hidden" name="${name}" value="${esc(cur)}">${hintText ? `<div class="hint" style="margin-top:6px">${hintText}</div>` : ''}</div>`);
  view.innerHTML = `
    <form id="recForm" class="form-wrap ${inline ? 'inline' : ''}" data-id="${rec ? esc(rec.id) : ''}" autocomplete="off">
      ${inline ? '' : demoBar()}
      <div class="f-cols">
      <div class="f-col">
        <div class="f-sec">소통 내용</div>
      <div class="field f-date"><label for="f-date">등록일 <span class="req">*</span></label><input class="input" type="date" id="f-date" name="date" value="${esc(r.date)}" required></div>
      <div class="field"><span class="lbl">대상자 <small>여러 명 선택 가능</small></span>
        ${TARGET_GROUPS.map((g) => `<div class="tg-group"><span class="site">${g.site}</span><div class="chips">${g.roles.map((x) => { const v = targetName(g.site, x); return `<button type="button" class="chip ${rTargets.includes(v) ? 'on' : ''}" data-act="pickTarget" data-v="${v}">${x}</button>`; }).join('')}</div></div>`).join('')}
        <div class="tg-group"><span class="site">기타</span><input class="input" id="f-target-etc" value="${esc(etcTargets.join(', '))}" placeholder="직접 입력 (여러 명은 쉼표로 구분)" maxlength="150"></div>
      </div>
      <div class="field"><label for="f-title">요지 <span class="req">*</span></label><input class="input" id="f-title" name="title" value="${esc(r.title)}" placeholder="한 줄로 요약해 주세요" maxlength="200" required></div>
      <div class="field"><label for="f-content">상세 내용</label><textarea class="input" id="f-content" name="content" placeholder="전달받은 내용, 요청 사항 등을 적어 주세요" maxlength="20000">${esc(r.content)}</textarea></div>
      </div>
      <div class="f-col">
        <div class="f-sec">분류 · 관리</div>
      ${segField('f-origin', '구분', 'ogSeg', 'origin', ['in', 'out'].map((k) => [k, ORIGIN[k]]), og(r), '조합 요청은 조합에서 소통을 요청한 건이고, 노경 필요는 우리 필요로 소통해야 하는 건입니다.')}
      ${canPrivate() ? segField('f-scope', '공개 범위', 'scSeg', 'scope', ['all', 'private'].map((k) => [k, SCOPE[k]]), isPriv(rec) ? 'private' : 'all', '담당자 전용 기록은 관리자와 조합담당자에게만 보이며, 그 밖의 사람에게는 목록과 통계 어디에도 나타나지 않습니다.') : ''}
      ${pcForm ? `<div class="field"><label for="catChips">카테고리</label><select class="input" id="catChips" name="category"><option value="">없음</option>${catList.map((c) => `<option value="${esc(c)}" ${r.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>` : `<div class="field"><span class="lbl">카테고리</span>
        ${catList.length ? `<div class="chips" id="catChips"><button type="button" class="chip ${!r.category ? 'on' : ''}" data-act="pickCat" data-v="">없음</button>${catList.map((c) => `<button type="button" class="chip ${r.category === c ? 'on' : ''}" data-act="pickCat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : `<div class="hint" style="margin-top:0">${isAdmin() ? '설정 › 카테고리에서 항목을 추가하면 여기에서 고를 수 있습니다.' : '관리자가 카테고리를 정하면 여기에서 고를 수 있습니다.'}</div>`}
        <input type="hidden" name="category" value="${esc(r.category)}">
      </div>`}
      <div class="field"><label for="f-due">납기일</label><input class="input" type="date" id="f-due" name="dueDate" value="${esc(r.dueDate)}">
        <div class="quick"><button type="button" data-act="dueQuick" data-v="0">없음</button><button type="button" data-act="dueQuick" data-v="3">3일 뒤</button><button type="button" data-act="dueQuick" data-v="7">1주 뒤</button><button type="button" data-act="dueQuick" data-v="14">2주 뒤</button><button type="button" data-act="dueQuick" data-v="30">한 달 뒤</button></div></div>
      <div class="field"><label for="f-owner">F/up 담당</label>
        <select class="input" id="f-owner" name="owner" data-act-change="ownerSelect">
          <option value="">선택 안 함 (담당 미정)</option>
          ${ownerNames.map((n) => `<option value="${esc(n)}" ${r.owner === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
          <option value="__etc" ${ownerEtc ? 'selected' : ''}>기타 (직접 입력)</option>
        </select>
        <input class="input" id="f-owner-etc" value="${esc(ownerEtc ? r.owner : '')}" placeholder="담당자 이름을 직접 입력해 주세요" maxlength="100" style="margin-top:8px" ${ownerEtc ? '' : 'hidden'}>
      </div>
      ${segField('', '중요도', 'priSeg', 'priority', ['high', 'normal', 'low'].map((k) => [k, PRIORITY[k]]), r.priority || 'normal')}
      ${segField('', '상태', 'stSeg', 'status', STATUS_KEYS.map((k) => [k, STATUS[k].label]), r.status)}
      </div>
      </div>
      <div class="form-actions"><div class="btn-row">
        <button type="button" class="btn" data-act="cancelForm">취소</button>
        <button type="submit" class="btn primary grow" id="saveBtn">${rec ? '수정 저장' : '저장'}</button>
      </div></div>
    </form>`;
  $('#recForm').addEventListener('submit', (e) => { e.preventDefault(); saveForm(rec); });
}

const FIELD_LABEL = { date: '등록일', channel: '대상자', title: '요지', content: '내용', category: '카테고리', priority: '중요도', status: '상태', dueDate: '납기일', owner: 'F/up 담당' };
async function saveForm(rec) {
  const fd = new FormData($('#recForm'));
  const v = Object.fromEntries([...fd.entries()].map(([k, x]) => [k, String(x).trim()]));
  const targets = [...new Set([...[...document.querySelectorAll('#recForm [data-act=pickTarget].on')].map((b) => b.dataset.v), ...splitNames($('#f-target-etc').value)])].slice(0, 30);
  v.channel = targets.join(', ').slice(0, 200);
  if (v.owner === '__etc') v.owner = ($('#f-owner-etc').value || '').trim();
  if (!v.date || !v.title) { toast('등록일과 요지는 꼭 적어 주세요.', true); return; }
  const data = {
    date: v.date, channel: v.channel, title: v.title, content: v.content, category: v.category,
    priority: v.priority || 'normal', status: v.status || 'progress', dueDate: v.dueDate, owner: v.owner,
  };
  const origin = v.origin === 'out' ? 'out' : 'in';
  // 구분 값은 필요한 경우에만 저장합니다(조합 요청인 새 기록에는 넣지 않음).
  if (rec ? og(rec) !== origin || rec.origin : origin === 'out') data.origin = origin;
  // 공개 범위는 관리자와 조합담당자만 정할 수 있습니다. 그 밖의 등급은 항상 전체 공개로 저장합니다.
  const priv = canPrivate() ? v.scope === 'private' : isPriv(rec);
  const btn = $('#saveBtn'); btn.disabled = true;
  try {
    if (rec) {
      const changed = Object.keys(FIELD_LABEL).filter((k) => (rec[k] || '') !== (data[k] || ''));
      if (og(rec) !== origin) changed.unshift('origin');
      // 이 화면에서 바꾼 항목만 저장합니다. 그동안 다른 사람이 고친 다른 항목은 그대로 둡니다.
      const patch = {};
      for (const k of changed) patch[k] = data[k];
      if (changed.includes('status')) patch.completedAt = data.status === 'done' ? today() : '';
      const moved = priv !== isPriv(rec);
      if (moved) {
        const logsOk = await S.db.moveRecord(rec.id, priv);
        if (!logsOk) toast('공개 범위는 바꿨지만 변경 이력을 전용 쪽으로 옮기지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.', true);
        S.db.addLog(rec.id, 'scope', `공개 범위: ${SCOPE[isPriv(rec) ? 'private' : 'all']} → ${SCOPE[priv ? 'private' : 'all']}`, true).catch(() => {});
      }
      if (changed.length) await S.db.updateRecord(rec.id, patch, priv);
      if (changed.length) S.db.addLog(rec.id, 'update', `수정: ${changed.map((k) => (k === 'origin' ? '구분' : FIELD_LABEL[k])).join(', ')}`, priv).catch(() => {});
      toast(changed.length || moved ? '수정했습니다.' : '바뀐 내용이 없습니다.');
      location.hash = `#/records/${rec.id}`;
    } else {
      const followups = v.firstFu ? [{ id: uid(), date: v.date, text: v.firstFu, by: S.me.email, byName: S.me.name || '', at: new Date().toISOString() }] : [];
      const id = await S.db.addRecord({ ...data, followups, archived: false, completedAt: data.status === 'done' ? today() : '' }, priv);
      S.db.addLog(id, 'create', `등록: ${data.title}`, priv).catch(() => {});
      toast('저장했습니다.');
      location.hash = `#/records/${id}`;
    }
  } catch (e) {
    console.error(e);
    btn.disabled = false;
    toast(saveErrorText(e), true);
  }
}
function saveErrorText(e) {
  if (e && e.code === 'permission-denied') return '저장할 권한이 없습니다. 관리자에게 등급을 확인해 주세요.';
  return '저장하지 못했습니다. 네트워크 상태를 확인해 주세요.';
}

// ──────────────────────────────────────────────────────────────
// 설정
// ──────────────────────────────────────────────────────────────
function renderSettings(view) {
  view.dataset.view = 'settings';
  const me = S.me; const u = S.user;
  const notifState = !('Notification' in window) ? 'unsupported' : Notification.permission;
  const members = S.members.slice().sort((a, b) => Object.keys(ROLE).indexOf(a.role) - Object.keys(ROLE).indexOf(b.role) || (a.name || '').localeCompare(b.name || ''));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  // 다른 사람이 명단을 바꿔 화면이 다시 그려져도 입력하던 값은 유지합니다.
  const keep = {};
  if (view.dataset.view === 'settings') view.querySelectorAll('form [name]').forEach((el) => { keep[el.form.id + '/' + el.name] = el.value; });
  const focusKey = document.activeElement && document.activeElement.form && view.contains(document.activeElement) ? document.activeElement.form.id + '/' + document.activeElement.name : '';
  view.innerHTML = `
    <div class="narrow">
      ${demoBar()}
      <div class="card"><div class="me-line">
        <div class="avatar">${u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : esc((me.name || me.email)[0])}</div>
        <div class="who"><b>${esc(me.name || u.name)}</b><span>${esc(me.email)} · ${ROLE[me.role]}</span></div>
        <button class="btn sm" data-act="signout">로그아웃</button>
      </div></div>

      ${!isAdmin() ? `
      <div class="eyebrow">사용자 명단</div>
      <div class="card">
        <div class="mem-row">
          <div class="who"><b>${esc(me.name || me.email.split('@')[0])} (나)</b><span>${esc(me.email)}</span><span>${esc((members.find((m) => m.email === me.email) || me).mail || '')}</span></div>
          <button class="btn sm" data-act="editMember" data-email="${esc(me.email)}">수정</button>
        </div>
        <div class="hint">본인의 회사 메일만 고칠 수 있습니다. 이름과 구글 메일은 관리자가 수정합니다.</div>
      </div>` : ''}
      ${isAdmin() ? `
      <div class="eyebrow">사용자 명단 · 관리자</div>
      <div class="card">
        <div class="hint" style="margin:0 0 6px">명단에 있는 Google 계정만 로그인할 수 있습니다. 관리자는 명단과 카테고리를 관리하고, 편집자는 기록을 작성·수정하며, 열람자는 보기만 할 수 있습니다. 각 줄에는 이름, 구글 메일, 회사 메일 순서로 표시됩니다. "수정" 단추로 세 가지를 모두 고칠 수 있습니다.</div>
        ${members.map((m) => `<div class="mem-row">
          <div class="who"><b>${esc(m.name || m.email.split('@')[0])}${m.email === me.email ? ' (나)' : ''}</b><span>${esc(m.email)}</span><span>${esc(m.mail || '')}</span></div>
          <button class="btn sm" data-act="editMember" data-email="${esc(m.email)}">수정</button>
          <select class="input" data-act-change="role" data-email="${esc(m.email)}" ${m.email === me.email ? 'disabled' : ''}>${Object.entries(ROLE).map(([k, l]) => `<option value="${k}" ${m.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          ${m.email === me.email ? '<span style="width:32px"></span>' : `<button class="x-btn" data-act="delMember" data-email="${esc(m.email)}" title="명단에서 삭제">×</button>`}
        </div>`).join('')}
        <form class="add-grid" id="memForm" autocomplete="off">
          <input class="input" name="email" type="email" placeholder="Google 계정 이메일" required>
          <input class="input" name="name" placeholder="이름" maxlength="40" required>
          <input class="input" name="mail" type="email" placeholder="회사 메일 (선택)" maxlength="120">
          <select class="input" name="role"><option value="editor">편집자</option><option value="viewer">열람자</option><option value="liaison">조합담당자</option><option value="admin">관리자</option></select>
          <button class="btn primary" type="submit">추가</button>
        </form>
      </div>

      <div class="eyebrow">카테고리 · 관리자</div>
      <div class="card">
        <div class="chips" style="margin-bottom:10px">${(S.settings.categories || []).map((c, i) => `<span class="chip">${esc(c)}<button class="x" style="border:0;background:none;padding:0 0 0 4px;font-size:15px" data-act="delCat" data-i="${i}" title="삭제">×</button></span>`).join('') || '<span class="hint" style="margin:0">아직 카테고리가 없습니다.</span>'}</div>
        <form class="tool-row" id="catForm" autocomplete="off"><input class="input" name="cat" placeholder="새 카테고리 이름" maxlength="40" style="flex:1"><button class="btn primary sm" type="submit" style="min-height:44px">추가</button></form>
        <div class="hint">카테고리를 지워도 이미 기록에 저장된 카테고리 이름은 그대로 남습니다.</div>
      </div>` : ''}

      <div class="eyebrow">앱 설치</div>
      <div class="card">
        ${standalone ? '<div class="note info">설치된 앱으로 실행 중입니다.</div>' : `
        ${S.installEvt ? '<button class="btn dark" style="width:100%;margin-bottom:10px" data-act="install">이 기기에 앱 설치</button>' : ''}
        <div class="body-text" style="font-size:13px;line-height:1.7">· 아이폰: Safari 아래쪽 공유 단추 › 홈 화면에 추가<br>· 안드로이드: Chrome 오른쪽 위 ⋮ › 앱 설치(홈 화면에 추가)<br>· PC: Chrome이나 Edge 주소창 오른쪽의 설치 아이콘</div>`}
      </div>

      <div class="eyebrow">알림</div>
      <div class="card">
        <div class="tip" style="margin-bottom:12px">앱을 열 때 납기가 지난 기록이 있으면 화면 위쪽 종 모양 아이콘과 개요 화면에 빨간색으로 표시합니다. 이 기기에서 알림을 허용하면 앱 아이콘 배지와 알림 창으로도 알려 드립니다. 앱을 열지 않은 상태에서 받는 알림은 아직 지원하지 않습니다.</div>
        ${notifState === 'granted' ? '<div class="note info">이 기기에서 알림을 받도록 설정되어 있습니다.</div>'
          : notifState === 'denied' ? '<div class="note err">이 기기에서 알림이 차단되어 있습니다. 기기 설정에서 이 앱의 알림을 허용해 주세요.</div>'
          : notifState === 'unsupported' ? `<div class="note info">이 브라우저는 알림을 지원하지 않습니다.${/iPhone|iPad/.test(navigator.userAgent) && !standalone ? ' 아이폰은 홈 화면에 앱을 설치한 뒤에 알림을 켤 수 있습니다.' : ''}</div>`
          : '<button class="btn dark" style="width:100%" data-act="notif">이 기기에서 알림 받기</button>'}
      </div>

      <div class="version">앱 ${APP_VERSION}${DEMO ? ' · 미리보기 모드' : ''}</div>
    </div>`;
  view.querySelectorAll('form [name]').forEach((el) => {
    const k = el.form.id + '/' + el.name;
    if (keep[k] !== undefined) el.value = keep[k];
    if (k === focusKey) el.focus();
  });
  const mf = $('#memForm');
  if (mf) mf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(mf);
    const email = String(fd.get('email')).trim().toLowerCase();
    const name = String(fd.get('name')).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('이메일 주소를 확인해 주세요.', true); return; }
    if (S.members.some((m) => m.email === email)) { toast('이미 명단에 있는 계정입니다.', true); return; }
    const mail = String(fd.get('mail') || '').trim();
    if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) { toast('회사 메일 주소를 확인해 주세요.', true); return; }
    try { await S.db.setMember(email, { name, role: String(fd.get('role')), mail }); const f2 = $('#memForm'); if (f2) f2.reset(); toast(`${name} 님을 명단에 추가했습니다.`); } catch (err) { toast(saveErrorText(err), true); }
  });
  const cf = $('#catForm');
  if (cf) cf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = String(new FormData(cf).get('cat')).trim();
    const cats = S.settings.categories || [];
    if (!name) return;
    if (cats.includes(name)) { toast('이미 있는 카테고리입니다.', true); return; }
    try { await S.db.mergeSettings((s) => (s.categories.includes(name) ? null : { categories: [...s.categories, name] })); const f2 = $('#catForm'); if (f2) f2.reset(); } catch (err) { toast(saveErrorText(err), true); }
  });
}

// ──────────────────────────────────────────────────────────────
// 동작
// ──────────────────────────────────────────────────────────────
const actions = {
  async signin() {
    try { await S.db.signIn(); } catch (e) { renderLogin(loginErrorText(e)); }
  },
  async signout() { await S.db.signOut(); },
  retryAccess() { checkAccess(); },
  async relayRefresh() { if (S.db.refresh) await S.db.refresh(); },
  back() { if (history.length > 1 && sessionStorage.getItem('inApp')) history.back(); else location.hash = '#/records'; },
  meeting() {
    S.meeting = !S.meeting;
    document.body.classList.toggle('meeting', S.meeting);
    try {
      if (S.meeting && !document.fullscreenElement) document.documentElement.requestFullscreen?.();
      if (!S.meeting && document.fullscreenElement) document.exitFullscreen?.();
    } catch (e) { /* 전체 화면을 지원하지 않는 경우 무시 */ }
  },
  ovScope(el) { S.ovScope = el.dataset.v; route(true); },
  quick(el) {
    const q = el.dataset.q;
    if (q === 'alert' && !overdueRecs().length && !soonRecs().length) { toast('납기가 지났거나 임박한 기록이 없습니다.'); return; }
    // 개요의 현황 칸에서 넘어갈 때에는 개요에서 보던 공개 범위를 그대로 이어서 보여 줍니다.
    const fromOv = el.closest('[data-view=overview]') && canPrivate();
    Object.assign(S.filters, { quick: '', status: 'open', cat: '', origin: el.dataset.o || '', scope: fromOv ? (S.ovScope === 'private' ? 'private' : 'all') : '', q: '', archived: false });
    if (q === 'over' || q === 'soon' || q === 'alert') Object.assign(S.filters, { quick: q, sort: 'due' });
    if (q === 'donemonth') Object.assign(S.filters, { quick: q, status: 'all' });
    if (q === 'done') Object.assign(S.filters, { status: 'done', sort: 'date' });
    if (q === 'all') Object.assign(S.filters, { status: 'all', sort: 'date' });
    location.hash = '#/records';
    route(true);
  },
  myTab(el) { S.myTab = el.dataset.v; route(true); },
  clearQuick() { S.filters.quick = ''; route(true); },
  status(el) { S.filters.status = el.dataset.v; document.querySelectorAll('#statusSeg button').forEach((b) => b.classList.toggle('on', b === el)); renderRecords($('#view'), parseRoute().id, true); },
  scope(el) { S.filters.scope = el.dataset.v; document.querySelectorAll('#scopeSeg button').forEach((b) => b.classList.toggle('on', b === el)); renderRecords($('#view'), parseRoute().id, true); },
  origin(el) { S.filters.origin = el.dataset.v; document.querySelectorAll('#originSeg button').forEach((b) => b.classList.toggle('on', b === el)); renderRecords($('#view'), parseRoute().id, true); },
  cat(el) { S.filters.cat = el.dataset.v; el.parentElement.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b === el)); renderRecords($('#view'), parseRoute().id, true); },
  archived(el) { S.filters.archived = !S.filters.archived; el.classList.toggle('on', S.filters.archived); renderRecords($('#view'), parseRoute().id, true); },
  // 대상자, F/up 담당: 하나를 고르거나 '기타'를 눌러 직접 입력합니다. 같은 것을 다시 누르면 선택이 풀립니다.
  pickChoice(el) {
    const name = el.dataset.name;
    const input = $(`#recForm [name=${name}]`); const etcBox = $(`#f-${name}-etc`);
    const off = el.classList.contains('on');
    el.parentElement.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b === el && !off));
    input.value = off ? '' : el.dataset.v;
    etcBox.hidden = off || el.dataset.v !== '__etc';
    if (!etcBox.hidden) etcBox.focus();
  },
  pickTarget(el) { el.classList.toggle('on'); },
  pickCat(el) { $('#recForm [name=category]').value = el.dataset.v; el.parentElement.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b === el)); },
  pickSeg(el) { $(`#recForm [name=${el.dataset.name}]`).value = el.dataset.v; el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el)); },
  dueQuick(el) { const n = Number(el.dataset.v); $('#f-due').value = n ? addDays(today(), n) : ''; },
  cancelForm() { const r = parseRoute(); location.hash = r.name === 'edit' ? `#/records/${r.id}` : '#/overview'; },
  async setStatus(el) {
    const r = S.records.find((x) => x.id === el.dataset.id); const v = el.dataset.v;
    if (!r || r.status === v) return;
    try {
      await S.db.updateRecord(r.id, { status: v, completedAt: v === 'done' ? today() : '' }, isPriv(r));
      S.db.addLog(r.id, 'status', `상태: ${STATUS[r.status].label} → ${STATUS[v].label}`, isPriv(r)).catch(() => {});
    } catch (e) { toast(saveErrorText(e), true); }
  },
  fuPerson(el) { el.classList.toggle('on'); syncDraft(); },
  fuTargetPick(el) { el.classList.toggle('on'); syncDraft(); },
  async addFu(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    syncDraft();
    const d = { ...S.draft };
    const text = d.text.trim(); const date = d.date || today();
    const people = [...new Set([...d.people, ...splitNames(d.etc)])].slice(0, 20);
    const targets = (d.targets || []).filter((t) => r.targets.includes(t));
    const target = targets.join(', ');
    if (r.targets.length && !targets.length) { toast('소통 대상을 한 명 이상 선택해 주세요.', true); return; }
    if (!people.length) { toast('소통한 인원을 선택하거나 적어 주세요.', true); return; }
    if (!text) { toast('소통 내용을 적어 주세요.', true); return; }
    const entry = { id: uid(), date, targets, target, people, text: text.slice(0, 5000), by: S.me.email, byName: S.me.name || '', at: new Date().toISOString() };
    let finish = false;
    // 저장소의 최신 F/up 목록 뒤에 덧붙입니다(다른 사람이 방금 추가한 F/up을 덮어쓰지 않음).
    const merge = (raw) => {
      const cur = normRec(raw);
      const followups = [...cur.followups.filter((x) => x.id !== entry.id), entry];
      const patch = { followups };
      // 대상자 전원과 소통을 마치면 완료로 바꿉니다.
      finish = cur.status !== 'done' && allCovered(cur, followups);
      if (finish) Object.assign(patch, { status: 'done', completedAt: today() });
      return patch;
    };
    el.disabled = true;
    try {
      S.draft = { ...newDraft(r), note: d.note };
      await S.db.mergeRecord(r.id, merge, isPriv(r));
      S.db.addLog(r.id, 'followup', `F/up 추가(${shortDate(date)}${target ? `, ${target}` : ''}): ${text.slice(0, 80)}`, isPriv(r)).catch(() => {});
      if (finish) S.db.addLog(r.id, 'status', `상태: ${STATUS[r.status]?.label || ''} → 완료 (대상자 전원 소통)`, isPriv(r)).catch(() => {});
      toast(finish ? '대상자 전원과 소통하여 완료로 바꿨습니다.' : 'F/up을 추가했습니다.');
    } catch (e) { S.draft = d; route(true); toast(saveErrorText(e), true); }
    if (el.isConnected) el.disabled = false;
  },
  async saveNote(el) {
    const r = S.records.find((x) => x.id === el.dataset.id); if (!r) return;
    const note = ($('#noteText').value || '').trim().slice(0, 5000);
    if (note === (r.note || '')) { toast('바뀐 내용이 없습니다.'); return; }
    el.disabled = true;
    try {
      await S.db.updateRecord(r.id, { note }, isPriv(r));
      if (S.draft.id === r.id) S.draft.note = null;
      S.db.addLog(r.id, 'update', '수정: 비고', isPriv(r)).catch(() => {});
      toast('비고를 저장했습니다.');
    } catch (e) { toast(saveErrorText(e), true); }
    if (el.isConnected) el.disabled = false;
  },
  editFu(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    const f = r && (r.followups || []).find((x) => x.id === el.dataset.fu); if (!f) return;
    syncDraft();
    const people = Array.isArray(f.people) && f.people.length ? f.people.join(', ') : (f.byName || nameOf(f.by));
    S.fuEdit = { rec: r.id, fu: f.id, date: f.date || today(), people, text: f.text || '' };
    route(true);
    const t = $('#feText'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
  },
  cancelFuEdit() { syncDraft(); S.fuEdit = null; route(true); },
  async saveFuEdit(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    const fe = S.fuEdit; if (!r || !fe || fe.fu !== el.dataset.fu) return;
    const text = fe.text.trim(); const date = fe.date || today();
    const people = [...new Set(splitNames(fe.people))].slice(0, 20);
    if (!people.length) { toast('소통한 인원을 적어 주세요.', true); return; }
    if (!text) { toast('소통 내용을 적어 주세요.', true); return; }
    const old = (r.followups || []).find((x) => x.id === fe.fu);
    if (old && old.text === text && old.date === date && (old.people || []).join(',') === people.join(',')) { S.fuEdit = null; route(true); toast('바뀐 내용이 없습니다.'); return; }
    let found = false;
    // 저장소의 최신 F/up 목록에서 해당 건만 바꿉니다(다른 사람이 방금 추가한 F/up을 덮어쓰지 않음).
    const merge = (raw) => {
      const cur = normRec(raw);
      found = cur.followups.some((x) => x.id === fe.fu);
      return { followups: cur.followups.map((x) => (x.id === fe.fu ? { ...x, date, people, text: text.slice(0, 5000), editedBy: S.me.email, editedAt: new Date().toISOString() } : x)) };
    };
    el.disabled = true;
    try {
      syncDraft();
      await S.db.mergeRecord(r.id, merge, isPriv(r));
      S.fuEdit = null; route(true);
      if (!found) { toast('다른 사람이 이 F/up 내역을 삭제하여 수정하지 못했습니다.', true); return; }
      S.db.addLog(r.id, 'followup', `F/up 수정(${shortDate(date)}): ${text.slice(0, 80)}`, isPriv(r)).catch(() => {});
      toast('F/up 내역을 수정했습니다.');
    } catch (e) { toast(saveErrorText(e), true); }
    if (el.isConnected) el.disabled = false;
  },
  async delFu(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    const f = (r.followups || []).find((x) => x.id === el.dataset.fu);
    if (!f || !confirm('이 F/up 내역을 삭제할까요?')) return;
    try {
      await S.db.mergeRecord(r.id, (raw) => ({ followups: normRec(raw).followups.filter((x) => x.id !== f.id) }), isPriv(r));
      S.db.addLog(r.id, 'followup_delete', `F/up 삭제(${shortDate(f.date)}): ${f.text.slice(0, 80)}`, isPriv(r)).catch(() => {});
    } catch (e) { toast(saveErrorText(e), true); }
  },
  async archive(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    const to = !r.archived;
    if (to && !confirm('이 기록을 보관함으로 옮길까요? 보관함에서 언제든 되돌릴 수 있습니다.')) return;
    try {
      await S.db.updateRecord(r.id, { archived: to }, isPriv(r));
      S.db.addLog(r.id, to ? 'archive' : 'restore', to ? '보관함으로 이동' : '보관 해제', isPriv(r)).catch(() => {});
      toast(to ? '보관함으로 옮겼습니다.' : '보관을 해제했습니다.');
      if (to) location.hash = '#/records';
    } catch (e) { toast(saveErrorText(e), true); }
  },
  async delete(el) {
    const r = S.records.find((x) => x.id === el.dataset.id);
    if (!confirm(`"${r.title}" 기록을 완전히 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`)) return;
    try {
      await S.db.deleteRecord(r.id, isPriv(r));
      S.db.addLog(r.id, 'delete', `삭제: ${r.title}`, isPriv(r)).catch(() => {});
      toast('삭제했습니다.');
      location.hash = '#/records';
    } catch (e) { toast(saveErrorText(e), true); }
  },
  async delMember(el) {
    const email = el.dataset.email;
    if (!confirm(`${email} 계정을 명단에서 삭제할까요?\n삭제하면 이 계정은 더 이상 들어올 수 없습니다.`)) return;
    try { await S.db.deleteMember(email); toast('명단에서 삭제했습니다.'); } catch (e) { toast(saveErrorText(e), true); }
  },
  async delCat(el) {
    const name = (S.settings.categories || [])[Number(el.dataset.i)]; if (name === undefined) return;
    try { await S.db.mergeSettings((s) => ({ categories: s.categories.filter((c) => c !== name) })); } catch (e) { toast(saveErrorText(e), true); }
  },
  async notif() {
    const p = await Notification.requestPermission();
    if (p === 'granted') { S.notifiedThisSession = false; checkAlerts(true); }
    route(true);
  },
  async install() { if (S.installEvt) { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; route(true); } },
  export() { exportPack(); },
  exportMode(el) { exportPack(el.dataset.v); },
  closeModal() { closeModal(); },
  packSave(el) { if (S.pack) saveFile(S.pack[el.dataset.k]); },
  editMember(el) {
    const m = S.members.find((x) => x.email === el.dataset.email) || (el.dataset.email === S.me.email ? S.me : null); if (!m) return;
    const admin = isAdmin(); const self = m.email === S.me.email;
    showModal(`
      <h3>${admin ? '회원 정보 수정' : '회사 메일 수정'}</h3>
      <form id="memEditForm" autocomplete="off">
        <div class="field"><label>이름</label><input class="input" name="name" maxlength="40" value="${esc(m.name || '')}" ${admin ? 'required' : 'disabled'}></div>
        <div class="field"><label>구글 메일 (로그인 계정)</label><input class="input" name="email" type="email" value="${esc(m.email)}" ${admin && !self ? 'required' : 'disabled'}>
          ${admin && self ? '<div class="hint" style="margin-top:6px">본인의 구글 메일은 바꿀 수 없습니다. 관리자가 한 명도 남지 않는 상황을 막기 위한 제한입니다.</div>' : ''}
          ${admin && !self ? '<div class="hint" style="margin-top:6px">구글 메일을 바꾸면 이전 계정은 더 이상 로그인할 수 없고, 새 계정으로 로그인해야 합니다.</div>' : ''}</div>
        <div class="field"><label>회사 메일 (선택)</label><input class="input" name="mail" type="email" maxlength="120" placeholder="예: 이름@회사.com" value="${esc(m.mail || '')}"></div>
        <button class="btn primary" type="submit" style="width:100%;margin-top:4px">저장</button>
      </form>
      <button class="btn" style="width:100%;margin-top:8px" data-act="closeModal">닫기</button>`);
    const f = $('#memEditForm');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const okMail = (x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x);
      const mail = f.mail.value.trim();
      if (mail && !okMail(mail)) { toast('회사 메일 주소를 확인해 주세요.', true); return; }
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        if (!admin) {
          await S.db.setMyMail(m.email, mail);
        } else {
          const name = f.name.value.trim(); const email = self ? m.email : f.email.value.trim().toLowerCase();
          if (!name) { toast('이름을 적어 주세요.', true); btn.disabled = false; return; }
          if (!okMail(email)) { toast('구글 메일 주소를 확인해 주세요.', true); btn.disabled = false; return; }
          if (email !== m.email && S.members.some((x) => x.email === email)) { toast('이미 명단에 있는 계정입니다.', true); btn.disabled = false; return; }
          // 구글 메일이 바뀌면 새 계정을 먼저 등록한 뒤에 이전 계정을 지웁니다.
          await S.db.setMember(email, { name, role: m.role, mail });
          if (email !== m.email) await S.db.deleteMember(m.email);
        }
        closeModal(); toast('저장했습니다.');
      } catch (err) {
        btn.disabled = false;
        toast(err && err.code === 'permission-denied' ? '저장하지 못했습니다. 보안 규칙을 새 버전으로 게시했는지 확인해 주세요.' : saveErrorText(err), true);
      }
    });
  },
  async packMail(el) {
    if (!S.pack || el.disabled) return;
    const rows = [...document.querySelectorAll('#mailTo .mt-row')].filter((row) => row.querySelector('input[type=checkbox]').checked);
    const to = rows.map((row) => row.dataset.id);
    // 회사 메일이 등록된 사람 중에서 로그인 메일로 받도록 고른 사람
    const toLogin = rows.filter((row) => { const s = row.querySelector('select'); return s && s.value === 'login'; }).map((row) => row.dataset.id);
    const extra = [...new Set((($('#mailExtra') || {}).value || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
    const bad = extra.filter((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) || x.length > 120);
    if (bad.length) { toast(`메일 주소를 확인해 주세요: ${bad[0]}`, true); return; }
    if (extra.length > MAIL_MAX_EXTRA) { toast(`직접 입력하는 주소는 ${MAIL_MAX_EXTRA}개까지 가능합니다.`, true); return; }
    if (!to.length && !extra.length) { toast('받는 사람을 선택하거나 주소를 입력해 주세요.', true); return; }
    const label = el.textContent;
    el.disabled = true; el.textContent = '보내는 중입니다…';
    try {
      const res = await sendPackMail(S.pack, { to, toLogin, extra });
      if (res.ok) {
        el.textContent = '메일을 보냈습니다';
        const box = $('#mailResult');
        if (box) box.textContent = (res.to && res.to.length ? `받는 사람: ${res.to.join(', ')}. ` : '') + '도착까지 1분 정도 걸릴 수 있습니다.';
        toast('메일을 보냈습니다.');
        return;
      }
      toast(MAIL_ERRORS[res.code] || '메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.', true);
    } catch (e) {
      console.error(e); toast('메일을 보내지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.', true);
    }
    el.disabled = false; el.textContent = label;
  },
  async packShare(el) {
    if (!S.pack) return;
    const { html, xlsx } = S.pack;
    let files = [html, xlsx];
    if (el.dataset.both !== '1') files = files.filter((f) => { try { return navigator.canShare({ files: [f] }); } catch (e) { return false; } });
    try {
      await navigator.share({ files, title: '소통기록 회의 자료', text: `소통기록 회의 자료 (${today()} 기준)` });
      if (files.length < 2) toast('나머지 파일은 저장 단추로 내려받아 첨부해 주세요.');
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('공유하지 못했습니다. 저장 단추로 내려받아 첨부해 주세요.', true);
    }
  },
};
const changeActions = {
  ownerSelect(el) { const box = $('#f-owner-etc'); box.hidden = el.value !== '__etc'; if (!box.hidden) box.focus(); },
  async role(el) {
    const m = S.members.find((x) => x.email === el.dataset.email);
    try { await S.db.setMember(m.email, { name: m.name || '', role: el.value, mail: m.mail || '' }); toast('등급을 바꿨습니다.'); } catch (e) { toast(saveErrorText(e), true); el.value = m.role; }
  },
};

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  const act = e.target.closest('[data-act]');
  if (act && actions[act.dataset.act] && (!go || go.contains(act))) {
    e.preventDefault();
    actions[act.dataset.act](act);
    return;
  }
  if (go) {
    e.preventDefault();
    sessionStorage.setItem('inApp', '1');
    if (location.hash === go.dataset.go) route(true); else location.hash = go.dataset.go;
  }
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-act-change]');
  if (el && changeActions[el.dataset.actChange]) changeActions[el.dataset.actChange](el);
});
document.addEventListener('input', (e) => {
  if (['fuText', 'fuDate', 'fuPeopleEtc', 'noteText'].includes(e.target.id)) syncDraft();
  if (S.fuEdit && ['feDate', 'fePeople', 'feText'].includes(e.target.id)) S.fuEdit[{ feDate: 'date', fePeople: 'people', feText: 'text' }[e.target.id]] = e.target.value;
});
document.addEventListener('change', (e) => { if (e.target.id === 'fuDate') syncDraft(); });
// 작성 중인 F/up과 비고를 기억해 두어, 다른 사람의 수정으로 화면이 다시 그려져도 내용이 사라지지 않게 합니다.
function syncDraft() {
  const id = parseRoute().id; if (!id || !$('#fuText')) return;
  const r = S.records.find((x) => x.id === id);
  const noteEl = $('#noteText');
  S.draft = {
    id, text: $('#fuText').value, date: $('#fuDate')?.value || today(), targets: [...document.querySelectorAll('[data-act=fuTargetPick].on')].map((b) => b.dataset.v),
    people: [...document.querySelectorAll('[data-act=fuPerson].on')].map((b) => b.dataset.v), etc: $('#fuPeopleEtc')?.value || '',
    note: noteEl && r && noteEl.value !== (r.note || '') ? noteEl.value : null,
  };
}
window.addEventListener('hashchange', () => route());
pcMQ.addEventListener('change', () => route(true));
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && S.meeting) { S.meeting = false; document.body.classList.remove('meeting'); }
});
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; });

// 당겨서 새로 고침: 화면 맨 위에서 아래로 당겼다가 놓으면 최신 화면으로 다시 불러옵니다.
(function pullToRefresh() {
  const THRESHOLD = 70;
  let startY = 0; let pulling = false; let dist = 0;
  const ind = document.createElement('div');
  ind.className = 'ptr'; ind.innerHTML = '<div class="spinner"></div>';
  document.body.appendChild(ind);
  const scrollTopNow = () => { const pg = document.querySelector('.page'); return pg ? pg.scrollTop : window.scrollY; };
  const hasUnsaved = () => {
    const name = parseRoute().name;
    if (name === 'new' || name === 'edit') return true; // 입력 화면에서는 작성 중인 내용을 지키기 위해 끕니다.
    const fu = document.querySelector('#fuText');
    return !!(fu && fu.value.trim());
  };
  const reset = () => { pulling = false; dist = 0; ind.classList.remove('ready', 'pulling'); ind.style.transform = ''; };
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || scrollTopNow() > 0 || !S.me) return;
    if (e.target.closest('textarea, input, select') || hasUnsaved()) return;
    startY = e.touches[0].clientY; pulling = true; dist = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!pulling) return;
    dist = (e.touches[0].clientY - startY) * 0.5;
    if (dist <= 0 || scrollTopNow() > 0) { ind.classList.remove('ready', 'pulling'); ind.style.transform = ''; return; }
    ind.classList.add('pulling');
    ind.classList.toggle('ready', dist >= THRESHOLD);
    ind.style.transform = `translate(-50%, ${Math.min(dist, 96)}px)`;
  }, { passive: true });
  document.addEventListener('touchend', () => {
    if (!pulling) return;
    if (dist >= THRESHOLD && scrollTopNow() <= 0) {
      pulling = false;
      ind.classList.add('loading');
      ind.style.transform = 'translate(-50%, 64px)';
      setTimeout(() => location.reload(), 200);
    } else reset();
  }, { passive: true });
  document.addEventListener('touchcancel', reset, { passive: true });
})();

let toastTimer;
function toast(msg, err = false) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, err ? 4200 : 2200);
}

// ──────────────────────────────────────────────────────────────
// 회의 자료 내보내기 (HTML + 엑셀)
// ──────────────────────────────────────────────────────────────
const fileSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
function saveFile(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const MAIL_ERRORS = {
  unauthenticated: '로그인 정보를 확인하지 못했습니다. 로그아웃한 뒤 다시 로그인해 주세요.',
  forbidden: '허용 명단에 없는 계정이어서 메일을 보낼 수 없습니다.',
  'too-often': '방금 메일을 보냈습니다. 20초 뒤에 다시 시도해 주세요.',
  'not-configured': '메일 발송 스크립트의 설정이 아직 완료되지 않았습니다.',
  'bad-request': '자료가 너무 크거나 형식이 맞지 않아 보내지 못했습니다.',
  'no-recipient': '선택한 받는 사람이 명단에 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.',
  'old-script': '메일 발송 스크립트가 이전 버전입니다. 스크립트 코드를 새 버전으로 바꾸어 배포한 뒤에 주소 선택과 직접 입력을 쓸 수 있습니다.',
  'extra-off': '발송 스크립트에서 주소 직접 입력이 꺼져 있습니다.',
};
const MAIL_MAX_EXTRA = 5;
const mailReady = () => !!(MAIL_ENDPOINT && S.db && S.db.getIdToken);
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });
}
async function sendPackMail(pack, { to, toLogin, extra }) {
  const idToken = await S.db.getIdToken();
  if (!idToken) return { ok: false, code: 'unauthenticated' };
  // 주소 선택이나 직접 입력은 새 버전의 스크립트에서만 처리되므로, 보내기 전에 스크립트 버전을 확인합니다.
  if (toLogin.length || extra.length) {
    let info = {};
    try { info = await (await fetch(MAIL_ENDPOINT, { redirect: 'follow' })).json(); } catch (e) { info = {}; }
    if (!(Number(info.v) >= 2)) return { ok: false, code: 'old-script' };
    if (extra.length && !info.extra) return { ok: false, code: 'extra-off' };
  }
  const [html, xlsx] = await Promise.all([fileToBase64(pack.html), fileToBase64(pack.xlsx)]);
  const c = pack.counts;
  const body = JSON.stringify({ idToken, to, toLogin, extra, html, xlsx, summary: `전체 ${c.total}건 (미해결 ${c.open}건, 해결 ${c.done}건)` });
  // 앱스 스크립트는 사전 확인 요청(preflight)을 받지 못하므로 text/plain으로 보냅니다.
  const r = await fetch(MAIL_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' });
  if (!r.ok) throw new Error('mail endpoint ' + r.status);
  return r.json();
}
function closeModal() { const m = $('#modal'); if (m) m.remove(); }
function showModal(html) {
  closeModal();
  const m = document.createElement('div');
  m.id = 'modal'; m.className = 'modal';
  m.innerHTML = `<div class="modal-box">${html}</div>`;
  m.addEventListener('click', (e) => { if (e.target === m) closeModal(); });
  document.body.appendChild(m);
}
async function exportPack(mode) {
  if (!S.records.length) { toast('내보낼 기록이 없습니다.', true); return; }
  // 담당자 전용 기록이 있으면, 파일에 포함할지 먼저 묻습니다(파일을 받는 사람에게 그대로 보이기 때문).
  const nPriv = S.records.filter(isPriv).length;
  if (nPriv && !mode) {
    showModal(`
      <h3>내보낼 범위</h3>
      <p style="margin:0 0 12px;font-size:13.5px;line-height:1.6;color:var(--text-2)">담당자 전용 기록이 ${nPriv}건 있습니다. 내보낸 파일은 받는 사람 누구나 열어 볼 수 있으므로, 포함할지 선택해 주세요.</p>
      <div class="btn-row" style="flex-direction:column;gap:8px">
        <button class="btn dark" data-act="exportMode" data-v="public">전체 공개 기록만 내보내기</button>
        <button class="btn" data-act="exportMode" data-v="all">담당자 전용 기록도 포함</button>
        <button class="btn" data-act="closeModal">취소</button>
      </div>`);
    return;
  }
  const source = mode === 'public' ? S.records.filter((r) => !isPriv(r)) : S.records;
  if (!source.length) { toast('내보낼 기록이 없습니다.', true); return; }
  showModal('<div class="spinner"></div><p style="text-align:center;margin:0;color:var(--text-3);font-size:13px">내보낼 파일을 만드는 중입니다.</p>');
  try {
    const mod = await import('./export.js');
    S.pack = await mod.buildPack({ records: source.map((r) => ({ ...r })), nameOf, author: S.me.name || S.me.email, now: new Date() });
  } catch (e) {
    console.error(e); closeModal(); toast('자료를 만들지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.', true); return;
  }
  const { html, xlsx, counts } = S.pack;
  let canShareBoth = false; let canShareAny = false;
  try {
    canShareBoth = !!(navigator.canShare && navigator.canShare({ files: [html, xlsx] }));
    canShareAny = canShareBoth || !!(navigator.canShare && (navigator.canShare({ files: [html] }) || navigator.canShare({ files: [xlsx] })));
  } catch (e) { /* 공유를 지원하지 않는 브라우저 */ }
  showModal(`
    <h3>내보내기 완료</h3>
    <p class="modal-sub">전체 ${counts.total}건 (미해결 ${counts.open}건, 해결 ${counts.done}건)</p>
    <div class="file-row"><div class="fi">HTML</div><div class="fn"><b>${esc(html.name)}</b><span>회의 화면용 · 인터넷 없이 열림 · ${fileSize(html.size)}</span></div><button class="btn sm" data-act="packSave" data-k="html">저장</button></div>
    <div class="file-row"><div class="fi x">XLSX</div><div class="fn"><b>${esc(xlsx.name)}</b><span>요약, 미해결, 해결, F/up 내역 시트 · ${fileSize(xlsx.size)}</span></div><button class="btn sm" data-act="packSave" data-k="xlsx">저장</button></div>
    ${mailReady() ? `<div class="mail-to" id="mailTo"><div class="mail-to-h">받는 사람</div>${S.members.slice().sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'ko')).map((m) => `<label class="mt-row" data-id="${esc(m.email)}"><input type="checkbox" value="${esc(m.email)}" ${m.email === S.me.email ? 'checked' : ''}><b>${esc(m.name || m.email.split('@')[0])}</b>${m.mail ? `<select class="mt-sel" aria-label="받는 주소"><option value="mail">회사 메일 · ${esc(m.mail)}</option><option value="login">로그인 메일 · ${esc(m.email)}</option></select>` : `<span>${esc(m.email)}</span>`}</label>`).join('')}</div><input class="input" id="mailExtra" type="text" inputmode="email" autocomplete="off" autocapitalize="off" placeholder="다른 주소 직접 입력 (여러 개는 쉼표로 구분)" style="margin-top:8px"><button class="btn primary" style="width:100%;margin-top:10px" data-act="packMail">메일 보내기</button><div class="hint" id="mailResult" style="margin-top:6px">선택한 사람과 직접 입력한 주소로 두 파일을 바로 보냅니다.</div>` : ''}
    ${canShareAny ? `<button class="btn${mailReady() ? '' : ' primary'}" style="width:100%;margin-top:${mailReady() ? 8 : 14}px" data-act="packShare" data-both="${canShareBoth ? 1 : 0}">${mailReady() ? '다른 앱으로 공유' : '메일 등으로 보내기'}</button>` : '<div class="hint" style="margin-top:12px">이 브라우저는 파일 공유를 지원하지 않습니다. 저장한 뒤 메일에 직접 첨부해 주세요.</div>'}
    <button class="btn" style="width:100%;margin-top:8px" data-act="closeModal">닫기</button>
    <div class="hint">내보낸 파일은 로그인 없이 누구나 열 수 있습니다. 받는 사람과 보관 위치에 유의해 주세요.</div>`);
}

// ──────────────────────────────────────────────────────────────
// 납기 알림 (앱을 열었을 때)
// ──────────────────────────────────────────────────────────────
async function checkAlerts(force = false) {
  const over = overdueRecs();
  try { if ('setAppBadge' in navigator) over.length ? navigator.setAppBadge(over.length) : navigator.clearAppBadge(); } catch (e) { /* 무시 */ }
  if (!over.length || S.notifiedThisSession) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const key = 'unionlog-notified';
  if (!force && localStorage.getItem(key) === today()) return;
  S.notifiedThisSession = true;
  localStorage.setItem(key, today());
  const body = over.slice(0, 3).map((r) => `· ${r.title} (${dueInfo(r).text})`).join('\n') + (over.length > 3 ? `\n외 ${over.length - 3}건` : '');
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const opts = { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'overdue' };
    if (reg) reg.showNotification(`납기가 지난 기록 ${over.length}건`, opts);
    else new Notification(`납기가 지난 기록 ${over.length}건`, opts);
  } catch (e) { /* 무시 */ }
}

// ──────────────────────────────────────────────────────────────
// 시작
// ──────────────────────────────────────────────────────────────
function startData() {
  const onErr = (e) => {
    console.error(e);
    if (e && e.code === 'permission-denied') { renderDenied(S.user.email, '명단에서 삭제되었거나 권한이 바뀌었습니다.'); return; }
    S.sync = 'error'; updateChrome();
  };
  S.db.subRecords((recs, meta) => {
    S.records = recs.map(normRec);
    S.sync = meta.pending ? 'pending' : meta.fromCache ? (navigator.onLine ? 'connecting' : 'offline') : 'ok';
    const first = !S.loaded;
    S.loaded = true;
    // 입력 또는 수정 화면을 열어 둔 동안에는 다시 그리지 않습니다(작성 중인 내용 보존).
    const r0 = parseRoute();
    if (first || (r0.name !== 'new' && r0.name !== 'edit')) route(true); else updateChrome();
    checkAlerts();
    // 이전에 전용으로 바꾼 기록의 이력이 전체 공개 쪽에 남아 있으면 한 번 정리합니다.
    if (first && canPrivate()) { const ids = S.records.filter(isPriv).map((r) => r.id); if (ids.length) S.db.moveLogs(ids).catch(() => {}); }
  }, onErr, canPrivate());
  S.db.subMembers((ms) => {
    S.members = ms;
    const mine = ms.find((m) => m.email === S.me.email);
    if (!mine) { renderDenied(S.user.email, '명단에서 삭제되어 더 이상 들어올 수 없습니다.'); return; }
    if (mine.role !== S.me.role) {
      const was = canPrivate(); S.me = { ...S.me, ...mine };
      // 담당자 전용 기록을 볼 수 있는지가 달라지면 처음부터 다시 불러옵니다.
      if (was !== canPrivate()) { location.reload(); return; }
      renderShell(); lastRouteKey = ''; route(true); return;
    }
    S.me = { ...S.me, ...mine };
    const r = parseRoute();
    if (r.name === 'settings') route(true);
  }, onErr);
  S.db.subSettings((s) => {
    S.settings = { categories: [], ...s };
    const r = parseRoute();
    if (r.name !== 'new' && r.name !== 'edit') route(true);
  }, onErr);
}

// 사내 PC 접속(스크립트 경유) 중에는 화면을 켜 두기만 해도 1분마다 스크립트를 호출하므로,
// 일정 시간 동안 입력(마우스, 키보드, 터치, 스크롤)이 없으면 자동으로 로그아웃합니다.
const IDLE_MS = (useEmulator && Number(params.get('idle')) > 0 ? Number(params.get('idle')) : 300) * 1000;
const IDLE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove', 'scroll'];
let idleTimer = null; let lastInput = 0; let idleNote = '';
const idleBump = () => { lastInput = Date.now(); };
function showIdleClock(left) {
  const el = $('#idleClock'); if (!el) return;
  if (left === null) { el.hidden = true; return; }
  const sec = Math.max(0, Math.ceil(left / 1000));
  el.hidden = false;
  el.textContent = `자동 로그아웃 ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  el.classList.toggle('warn', sec <= 60);
}
function stopIdleWatch() {
  if (!idleTimer) return;
  clearInterval(idleTimer); idleTimer = null;
  IDLE_EVENTS.forEach((ev) => window.removeEventListener(ev, idleBump, true));
  showIdleClock(null);
}
function startIdleWatch() {
  stopIdleWatch();
  lastInput = Date.now();
  IDLE_EVENTS.forEach((ev) => window.addEventListener(ev, idleBump, { passive: true, capture: true }));
  showIdleClock(IDLE_MS);
  // 1초마다 남은 시간을 표시합니다. 입력이 있으면 lastInput이 바뀌어 남은 시간이 처음으로 돌아갑니다.
  idleTimer = setInterval(() => {
    if (!S.relay || !S.me) { stopIdleWatch(); return; }
    const left = IDLE_MS - (Date.now() - lastInput);
    if (left > 0) { showIdleClock(left); return; }
    stopIdleWatch();
    idleNote = `${Math.round(IDLE_MS / 60000) || 1}분 동안 입력이 없어서 자동으로 로그아웃했습니다. 계속 사용하려면 다시 로그인해 주세요.`;
    S.db.signOut().catch((e) => console.error(e));
  }, 1000);
}

// 로그인한 계정이 명단에 있는지 확인합니다.
// "명단에 없음"과 "저장소에 연결하지 못함"은 원인이 다르므로 서로 다른 화면으로 안내합니다.
async function checkAccess() {
  const u = S.user; if (!u) return;
  renderLoading('권한을 확인하는 중');
  let me = null;
  S.relay = false; S.relayBusy = false;
  try {
    // 저장소에 직접 닿는지 먼저 확인하고, 막혀 있으면 우회 연결로 전환합니다.
    const c = S.db.connect ? await S.db.connect(u.email) : { me: undefined };
    if (S.user !== u) return;
    S.relay = S.db.mode === 'relay';
    me = c.me !== undefined ? c.me : await Promise.race([
      S.db.getMe(u.email),
      new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), 20000)),
    ]);
  } catch (e) {
    console.error(e);
    if (S.user !== u) return;
    renderConnError(u.email, e);
    return;
  }
  if (S.user !== u) return;
  if (!me) { renderDenied(u.email); return; }
  S.me = { ...me, name: me.name || u.name };
  if (S.relay) {
    S.db.onRelayState((st) => {
      S.relayBusy = st === 'loading';
      if (st === 'ok') S.sync = 'ok';
      if (st === 'error') S.sync = 'error';
      updateChrome();
    });
    startIdleWatch();
  } else stopIdleWatch();
  renderShell();
  if (!location.hash) history.replaceState(null, '', '#/overview');
  route(true);
  startData();
}
async function renderConnError(email, e) {
  const code = (e && (e.code || e.message)) || 'unknown';
  const draw = (reason) => gate(`
    <div class="gate-emoji">📡</div>
    <h1>저장소에 연결하지 못했습니다</h1>
    <p><span class="mail">${esc(email)}</span><br>로그인은 되었지만, 이 계정의 권한을 확인할 데이터 저장소에 연결하지 못했습니다. 계정이 명단에 없다는 뜻이 아닙니다.</p>
    <div class="note err" style="margin-bottom:12px;text-align:left">${reason}</div>
    <button class="btn dark" data-act="retryAccess" style="margin-bottom:8px">다시 시도</button>
    <button class="btn" data-act="signout">다른 계정으로 로그인</button>
    <div class="gate-foot">앱 ${APP_VERSION} · 오류 코드 ${esc(code)}</div>`);
  if (!navigator.onLine) { draw('이 기기가 인터넷에 연결되어 있지 않습니다.'); return; }
  draw('연결 상태를 확인하는 중입니다.');
  // 이 네트워크에서 Firebase 서버 주소 자체가 막혀 있는지 확인합니다.
  let blocked = false;
  try {
    await Promise.race([
      fetch('https://firestore.googleapis.com/', { mode: 'no-cors', cache: 'no-store' }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
    ]);
  } catch (err) { blocked = true; }
  if (S.me || !S.user || S.user.email !== email) return;
  const note = S.db.relayNote === 'old-script'
    ? '<br><br>우회 연결도 시도했지만, 구글 앱스 스크립트가 이전 버전이라 사용할 수 없었습니다. 스크립트 편집기에 새 코드를 붙여 넣고 "배포 관리 › 수정 › 새 버전"으로 다시 배포해야 합니다.'
    : S.db.relayNote === 'unreachable'
      ? '<br><br>우회 연결(구글 앱스 스크립트 경유)도 시도했지만, 이 네트워크에서는 스크립트 주소(script.google.com, script.googleusercontent.com)에도 닿지 못했습니다.'
      : '';
  draw((blocked
    ? '이 네트워크에서 데이터 저장소 주소(firestore.googleapis.com)로 가는 접속이 차단된 것으로 보입니다. 사내망처럼 인터넷이 제한된 환경에서 나타나는 증상이며, 다른 네트워크(휴대폰 등)에서는 정상적으로 열립니다.'
    : (e && e.code === 'permission-denied'
      ? '저장소가 이 요청을 거부했습니다. Firebase 보안 규칙이 올바르게 게시되어 있는지 확인이 필요합니다.'
      : '저장소 주소에는 닿았지만 응답을 받지 못했습니다. 네트워크의 보안 장비가 실시간 연결을 막고 있거나 일시적인 장애일 수 있습니다. 잠시 후 다시 시도해 주세요.')) + note);
}

async function boot() {
  renderLoading();
  try {
    S.db = DEMO ? createDemoDB() : await createFirebaseDB();
  } catch (e) {
    console.error(e);
    gate(`<div class="gate-emoji">⚠️</div><h1>앱을 시작하지 못했습니다</h1><p>Firebase 연결 파일을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</p><button class="btn" onclick="location.reload()">다시 시도</button>`);
    return;
  }
  S.db.onAuth((u) => {
    S.user = u; S.me = null; lastRouteKey = '';
    if (!u) { stopIdleWatch(); renderLogin(idleNote); idleNote = ''; return; }
    checkAccess();
  });
  window.addEventListener('online', () => { if (S.sync === 'offline') { S.sync = 'connecting'; updateChrome(); } });
  window.addEventListener('offline', () => { S.sync = 'offline'; updateChrome(); });
}

if ('serviceWorker' in navigator && !useEmulator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
