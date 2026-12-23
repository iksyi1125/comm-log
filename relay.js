// 우회 연결: 이 네트워크에서 데이터 저장소 주소(firestore.googleapis.com)가 막혀 있을 때만 사용합니다.
// 구글 앱스 스크립트가 요청을 저장소로 대신 전달하며, 로그인 증명(ID 토큰)을 그대로 함께 보내므로
// 직접 연결할 때와 똑같은 보안 규칙이 적용됩니다. 스크립트에는 별도의 권한이 없습니다.
// 직접 연결과 다른 점: 실시간 반영이 없어서 일정 시간마다 다시 불러오고, 오프라인 임시 보관이 없습니다.

const POLL_MS = 60000;       // 화면이 보이는 동안 다시 불러오는 간격
const STALE_MS = 20000;      // 화면으로 돌아왔을 때 이 시간보다 오래됐으면 바로 다시 불러옴
const CALL_TIMEOUT = 30000;

// ── Firestore REST 값 변환 ─────────────────────────────────────
export function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: encFields(v) } };
}
export function encFields(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = enc(v);
  return out;
}
export function dec(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return decFields(v.mapValue.fields);
  return null;
}
export function decFields(f) {
  const out = {};
  for (const [k, v] of Object.entries(f || {})) out[k] = dec(v);
  return out;
}
const idOf = (name) => decodeURIComponent(String(name).split('/').pop());
const newId = () => {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const b = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(b, (x) => c[x % c.length]).join('');
};
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const STATUS_CODE = { 400: 'invalid-argument', 401: 'unauthenticated', 403: 'permission-denied', 404: 'not-found', 409: 'already-exists' };

export async function fetchT(url, opt = {}, ms = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opt, signal: ac.signal }); } finally { clearTimeout(t); }
}

/**
 * 저장소에 직접 닿는지 확인합니다. 본인 명단 문서를 읽어 봅니다.
 * 결과: { reachable: true, me } (me는 명단 문서, 없으면 null, 판단할 수 없으면 undefined) 또는 { reachable: false }
 */
export async function probeDirect({ restBase, projectId, email, idToken, timeout }) {
  const url = `${restBase}/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/members/${encodeURIComponent(email)}`;
  try {
    const r = await fetchT(url, { headers: { Authorization: 'Bearer ' + idToken }, cache: 'no-store' }, timeout);
    const j = await r.json();
    if (r.status === 200 && j && j.name) return { reachable: true, me: { email, ...decFields(j.fields) } };
    if (r.status === 404 && j && j.error) return { reachable: true, me: null };
    if (j && j.error) return { reachable: true, me: undefined };
    return { reachable: false };
  } catch (e) {
    return { reachable: false };
  }
}

export function createRelayDB({ endpoint, projectId, getToken, getMe }) {
  const docBase = `projects/${projectId}/databases/(default)/documents`;
  const nameOf = (col, id) => `${docBase}/${col}/${id}`;
  const recCol = (priv) => (priv ? 'records_private' : 'records');
  let withPriv = false;
  const cache = { records: null, members: null, settings: null };
  const subs = { records: null, members: null, settings: null };
  const errs = [];
  let last = { records: '', members: '', settings: '' };
  let timer = null; let lastLoad = 0; let loading = null; let onState = () => {};

  async function call(calls) {
    const idToken = await getToken();
    if (!idToken) throw fail('unauthenticated');
    let j;
    try {
      const r = await fetchT(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ op: 'fs', idToken, calls }), redirect: 'follow',
      }, CALL_TIMEOUT);
      j = await r.json();
    } catch (e) { throw fail('relay-unreachable'); }
    if (!j || !j.ok || !Array.isArray(j.res)) {
      // 중계 기능이 없는 이전 스크립트는 이 요청을 형식 오류로 돌려줍니다.
      throw fail(j && ['bad-request', 'relay-off'].includes(j.code) ? 'relay-old-script' : (j && j.code) || 'relay-error');
    }
    return j.res;
  }
  const check = (res) => {
    if (res.status >= 200 && res.status < 300) return res.body;
    const st = res.body && res.body.error && res.body.error.status;
    throw fail(st ? st.toLowerCase().replace(/_/g, '-') : (STATUS_CODE[res.status] || 'unavailable'));
  };
  const commit = async (writes) => check((await call([{ method: 'POST', path: ':commit', body: { writes } }]))[0]);
  const now = { setToServerValue: 'REQUEST_TIME' };
  const meEmail = () => getMe().email;

  async function listAll(col, first) {
    let body = check(first); let docs = body.documents || [];
    while (body.nextPageToken) {
      body = check((await call([{ method: 'GET', path: `/${col}?pageSize=300&pageToken=${encodeURIComponent(body.nextPageToken)}` }]))[0]);
      docs = docs.concat(body.documents || []);
    }
    return docs;
  }
  const emit = (key, force) => {
    if (!subs[key] || cache[key] === null) return;
    const sig = JSON.stringify(cache[key]);
    if (!force && sig === last[key]) return;
    last[key] = sig;
    if (key === 'records') subs.records(cache.records.map((r) => ({ ...r })), { fromCache: false, pending: false });
    else if (key === 'members') subs.members(cache.members.map((m) => ({ ...m })));
    else subs.settings({ ...cache.settings });
  };
  function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        onState('loading');
        const res = await call([
          { method: 'GET', path: '/records?pageSize=300' },
          { method: 'GET', path: '/members?pageSize=300' },
          { method: 'GET', path: '/config/settings' },
          // 담당자 전용 기록(관리자와 조합담당자만 요청). 읽기가 거부되면 없는 것으로 봅니다.
          ...(withPriv ? [{ method: 'POST', path: ':runQuery', body: { structuredQuery: { from: [{ collectionId: 'records_private' }] } } }] : []),
        ]);
        const recs = await listAll('records', res[0]);
        const mems = await listAll('members', res[1]);
        const prv = withPriv && res[3] && res[3].status === 200 && Array.isArray(res[3].body) ? res[3].body.filter((x) => x.document).map((x) => x.document) : [];
        cache.records = [...recs.map((d) => ({ id: idOf(d.name), ...decFields(d.fields) })), ...prv.map((d) => ({ id: idOf(d.name), ...decFields(d.fields), scope: 'private' }))];
        cache.members = mems.map((d) => ({ email: idOf(d.name), ...decFields(d.fields) }));
        cache.settings = res[2].status === 404 ? { categories: [] } : decFields(check(res[2]).fields);
        lastLoad = Date.now();
        emit('records'); emit('members'); emit('settings');
        onState('ok');
      } catch (e) {
        onState('error');
        errs.forEach((cb) => cb(e));
      } finally { loading = null; }
    })();
    return loading;
  }
  const visible = () => document.visibilityState !== 'hidden';
  const onVisible = () => { if (visible() && Date.now() - lastLoad > STALE_MS) load(); };
  function start() {
    if (timer) return;
    timer = setInterval(() => { if (visible()) load(); }, POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    load();
  }
  let after = null;
  const reloadSoon = () => { clearTimeout(after); after = setTimeout(load, 500); };
  // 저장 직후 화면에 바로 반영하고, 잠시 뒤 저장소의 실제 값으로 다시 맞춥니다.
  const local = (key, fn) => { if (cache[key] !== null) { cache[key] = fn(cache[key]); emit(key); } reloadSoon(); };
  const iso = () => new Date().toISOString();
  // 기록 한 건을 원본 형태(항목 값, 마지막 수정 시각)로 읽습니다. 전용 기록은 스크립트가 질의로만 전달하므로 이름으로 찾습니다.
  async function readRec(id, priv) {
    if (!priv) return check((await call([{ method: 'GET', path: '/records/' + encodeURIComponent(id) }]))[0]);
    const rows = check((await call([{ method: 'POST', path: ':runQuery', body: { structuredQuery: {
      from: [{ collectionId: 'records_private' }], limit: 1,
      where: { fieldFilter: { field: { fieldPath: '__name__' }, op: 'EQUAL', value: { referenceValue: nameOf('records_private', id) } } },
    } } }]))[0]);
    const hit = (Array.isArray(rows) ? rows : []).find((x) => x.document);
    if (!hit) throw fail('not-found');
    return hit.document;
  }

  return {
    kind: 'relay',
    onState(cb) { onState = cb; },
    refresh() { return load(); },
    stop() {
      clearInterval(timer); timer = null; clearTimeout(after);
      document.removeEventListener('visibilitychange', onVisible);
      for (const k of Object.keys(subs)) { subs[k] = null; cache[k] = null; last[k] = ''; }
      errs.length = 0;
    },
    /** 명단 문서 확인. 중계 스크립트에 닿지 못하거나 이전 버전이면 오류를 던집니다. */
    async getMe(email) {
      const res = (await call([{ method: 'GET', path: '/members/' + encodeURIComponent(email) }]))[0];
      if (res.status === 404) return null;
      return { email, ...decFields(check(res).fields) };
    },
    subRecords(cb, err, priv) { withPriv = !!priv; subs.records = cb; if (err) errs.push(err); if (cache.records) emit('records', true); start(); },
    subMembers(cb) { subs.members = cb; if (cache.members) emit('members', true); start(); },
    subSettings(cb) { subs.settings = cb; if (cache.settings) emit('settings', true); start(); },
    async addRecord(data, priv) {
      const id = newId(); const me = meEmail();
      await commit([{
        update: { name: nameOf(recCol(priv), id), fields: encFields({ ...data, createdBy: me, updatedBy: me }) },
        updateTransforms: [{ fieldPath: 'createdAt', ...now }, { fieldPath: 'updatedAt', ...now }],
        currentDocument: { exists: false },
      }]);
      local('records', (l) => [...l, { id, ...data, createdBy: me, createdAt: iso(), updatedBy: me, updatedAt: iso(), ...(priv ? { scope: 'private' } : {}) }]);
      return id;
    },
    async moveRecord(id, toPriv) {
      const me = meEmail();
      const d = await readRec(id, !toPriv);
      await commit([
        { update: { name: nameOf(recCol(toPriv), id), fields: { ...d.fields, ...encFields({ updatedBy: me }) } }, updateTransforms: [{ fieldPath: 'updatedAt', ...now }], currentDocument: { exists: false } },
        { delete: nameOf(recCol(!toPriv), id), currentDocument: { updateTime: d.updateTime } },
      ]);
      local('records', (l) => l.map((r) => { if (r.id !== id) return r; const n = { ...r }; if (toPriv) n.scope = 'private'; else delete n.scope; return n; }));
      return toPriv ? this.moveLogs([id]) : true;
    },
    // 전용 기록의 이력 중 전체 공개 쪽에 남아 있는 것을 전용 이력으로 옮깁니다. 모두 옮겼으면 true.
    async moveLogs(ids) {
      try {
        for (let i = 0; i < ids.length; i += 30) {
          const rows = check((await call([{ method: 'POST', path: ':runQuery', body: { structuredQuery: {
            from: [{ collectionId: 'logs' }],
            where: { fieldFilter: { field: { fieldPath: 'recordId' }, op: 'IN', value: { arrayValue: { values: ids.slice(i, i + 30).map((x) => ({ stringValue: x })) } } } },
          } } }]))[0]);
          const docs = (Array.isArray(rows) ? rows : []).filter((x) => x.document).map((x) => x.document);
          for (let j = 0; j < docs.length; j += 100) {
            await commit(docs.slice(j, j + 100).flatMap((d) => [
              { update: { name: nameOf('logs_private', idOf(d.name)), fields: d.fields }, currentDocument: { exists: false } },
              { delete: d.name },
            ]));
          }
        }
        return true;
      } catch (e) { console.warn(e); return false; }
    },
    async updateRecord(id, patch, priv) {
      const me = meEmail();
      await commit([{
        update: { name: nameOf(recCol(priv), id), fields: encFields({ ...patch, updatedBy: me }) },
        updateMask: { fieldPaths: [...Object.keys(patch), 'updatedBy'] },
        updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
        currentDocument: { exists: true },
      }]);
      local('records', (l) => l.map((r) => (r.id === id ? { ...r, ...patch, updatedBy: me, updatedAt: iso() } : r)));
    },
    /**
     * 저장 직전에 저장소의 최신 기록을 다시 읽어서 fn(최신 기록)이 돌려준 항목만 고칩니다.
     * 읽은 뒤에 다른 사람이 같은 기록을 고쳤으면 저장이 거부되므로, 다시 읽어서 재시도합니다.
     */
    async mergeRecord(id, fn, priv) {
      const me = meEmail();
      for (let i = 0; ; i++) {
        const d = await readRec(id, priv);
        const patch = fn({ id, ...decFields(d.fields) });
        if (!patch) return null;
        try {
          await commit([{
            update: { name: nameOf(recCol(priv), id), fields: encFields({ ...patch, updatedBy: me }) },
            updateMask: { fieldPaths: [...Object.keys(patch), 'updatedBy'] },
            updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
            currentDocument: { updateTime: d.updateTime },
          }]);
        } catch (e) {
          if (['failed-precondition', 'aborted'].includes(e.code) && i < 4) continue;
          throw e;
        }
        local('records', (l) => l.map((r) => (r.id === id ? { ...r, ...decFields(d.fields), ...patch, updatedBy: me, updatedAt: iso() } : r)));
        return patch;
      }
    },
    async mergeSettings(fn) {
      for (let i = 0; ; i++) {
        const res = (await call([{ method: 'GET', path: '/config/settings' }]))[0];
        const d = res.status === 404 ? null : check(res);
        const cur = d ? decFields(d.fields) : {};
        const data = fn({ categories: cur.categories || [] });
        if (!data) return null;
        try {
          await commit([{
            update: { name: nameOf('config', 'settings'), fields: encFields({ ...data, updatedBy: meEmail() }) },
            updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
            currentDocument: d ? { updateTime: d.updateTime } : { exists: false },
          }]);
        } catch (e) {
          if (['failed-precondition', 'aborted', 'already-exists'].includes(e.code) && i < 4) continue;
          throw e;
        }
        local('settings', () => ({ ...data }));
        return data;
      }
    },
    async deleteRecord(id, priv) {
      await commit([{ delete: nameOf(recCol(priv), id) }]);
      local('records', (l) => l.filter((r) => r.id !== id));
    },
    async addLog(recordId, action, summary, priv) {
      const m = getMe();
      await commit([{
        update: { name: nameOf(priv ? 'logs_private' : 'logs', newId()), fields: encFields({ recordId, action, summary: String(summary).slice(0, 1000), by: m.email, byName: (m.name || '').slice(0, 40) }) },
        updateTransforms: [{ fieldPath: 'at', ...now }],
        currentDocument: { exists: false },
      }]);
    },
    async getLogs(recordId, priv) {
      const q = (c) => ({
        method: 'POST', path: ':runQuery',
        body: { structuredQuery: { from: [{ collectionId: c }], where: { fieldFilter: { field: { fieldPath: 'recordId' }, op: 'EQUAL', value: { stringValue: recordId } } } } },
      });
      const res = await call(priv ? [q('logs'), q('logs_private')] : [q('logs')]);
      const rows = (r) => (r && r.status === 200 && Array.isArray(r.body) ? r.body : []).filter((x) => x.document).map((x) => decFields(x.document.fields));
      return [...rows({ status: 200, body: check(res[0]) }), ...rows(res[1])];
    },
    async setMember(email, { name, role, mail }) {
      const data = { name, role, ...(mail ? { mail } : {}) };
      await commit([{
        update: { name: nameOf('members', email), fields: encFields({ ...data, updatedBy: meEmail() }) },
        updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
      }]);
      local('members', (l) => [...l.filter((x) => x.email !== email), { email, ...data }]);
    },
    async setMyMail(email, mail) {
      await commit([{
        update: { name: nameOf('members', email), fields: encFields({ mail, updatedBy: meEmail() }) },
        updateMask: { fieldPaths: ['mail', 'updatedBy'] },
        updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
        currentDocument: { exists: true },
      }]);
      local('members', (l) => l.map((x) => (x.email === email ? { ...x, mail } : x)));
    },
    async deleteMember(email) {
      await commit([{ delete: nameOf('members', email) }]);
      local('members', (l) => l.filter((x) => x.email !== email));
    },
    async saveSettings(data) {
      await commit([{
        update: { name: nameOf('config', 'settings'), fields: encFields({ ...data, updatedBy: meEmail() }) },
        updateTransforms: [{ fieldPath: 'updatedAt', ...now }],
      }]);
      local('settings', () => ({ ...data }));
    },
  };
}
