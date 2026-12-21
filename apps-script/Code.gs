/**
 * 소통기록: 회의 자료 메일 발송 스크립트 (Google Apps Script)
 *
 * 앱에서 "메일로 보내기"를 누르면 이 스크립트가 호출됩니다.
 * 1) 로그인 증명(ID 토큰)이 이 앱의 Firebase 프로젝트에서 발급된 것인지 확인하고
 * 2) 그 계정이 허용 명단(members)에 있는지 확인한 다음
 * 3) 앱에서 선택한 받는 사람 중 허용 명단에 있는 사람에게만 첨부 메일을 보냅니다.
 * 받는 주소는 명단에 등록된 값(받는 메일 주소, 없으면 로그인 이메일)에서만 가져오므로,
 * 호출하는 쪽에서 명단 밖의 주소를 지정할 수 없습니다.
 */

// Firebase 프로젝트 정보 (firebase-config.js의 apiKey, projectId와 같은 값)
const FIREBASE_API_KEY = 'AIzaSyBxe9Jc1CeiC6y9cuebGggZQH-n9uOVvq4';
const FIREBASE_PROJECT_ID = 'comm-log-7d344';
// 앱 주소. API 키에 웹사이트 제한을 걸어 둔 경우에도 로그인 확인이 통과하도록 함께 보냅니다.
const APP_ORIGIN = 'https://iksyi1125.github.io/comm-log/';

const MAX_BODY_CHARS = 14 * 1024 * 1024; // 요청 한 건의 최대 크기
const MIN_INTERVAL_SEC = 20;             // 같은 계정의 연속 발송 간격
const MAX_RECIPIENTS = 30;               // 한 번에 보낼 수 있는 받는 사람 수

function doPost(e) {
  try {
    return reply_(handle_(e));
  } catch (err) {
    return reply_({ ok: false, code: 'error', message: String(err && err.message || err) });
  }
}

function doGet() {
  return reply_({ ok: true, service: 'mail', ready: isConfigured_() });
}

function handle_(e) {
  if (!isConfigured_()) return { ok: false, code: 'not-configured' };
  const raw = e && e.postData && e.postData.contents;
  if (!raw || raw.length > MAX_BODY_CHARS) return { ok: false, code: 'bad-request' };
  let req;
  try { req = JSON.parse(raw); } catch (err) { return { ok: false, code: 'bad-request' }; }
  if (!req || typeof req.idToken !== 'string' || typeof req.html !== 'string' || typeof req.xlsx !== 'string' || !Array.isArray(req.to)) {
    return { ok: false, code: 'bad-request' };
  }

  // 1) 로그인 증명 확인
  const user = verifyToken_(req.idToken);
  if (!user) return { ok: false, code: 'unauthenticated' };

  // 2) 허용 명단 확인 (앱과 같은 보안 규칙을 거쳐서 본인 명단 문서를 읽습니다)
  const members = readMembers_(req.idToken);
  const member = members && members[user.email];
  if (!member) return { ok: false, code: 'forbidden' };

  // 받는 사람: 명단에 있는 사람만 인정합니다.
  const seen = {};
  const recipients = req.to
    .filter(function (id) { return typeof id === 'string'; })
    .map(function (id) { const m = members[id.toLowerCase()]; return m ? (m.mail || m.id) : null; })
    .filter(function (addr) { if (!addr || seen[addr]) return false; seen[addr] = true; return true; })
    .slice(0, MAX_RECIPIENTS);
  if (!recipients.length) return { ok: false, code: 'no-recipient' };

  // 3) 연속 발송 제한
  const cache = CacheService.getScriptCache();
  const key = 'sent:' + user.email;
  if (cache.get(key)) return { ok: false, code: 'too-often' };
  cache.put(key, '1', MIN_INTERVAL_SEC);

  // 4) 발송
  const tz = 'Asia/Seoul';
  const now = new Date();
  const tag = Utilities.formatDate(now, tz, 'yyyyMMdd');
  const when = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm');
  const htmlName = ('소통기록_회의자료_' + tag + '.html').normalize('NFC');
  const xlsxName = ('소통기록_' + tag + '.xlsx').normalize('NFC');
  const attachments = [
    Utilities.newBlob(Utilities.base64Decode(req.html), 'text/html', htmlName),
    Utilities.newBlob(Utilities.base64Decode(req.xlsx),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsxName),
  ];
  const sender = member.name || user.email;
  const summary = typeof req.summary === 'string' ? req.summary.slice(0, 200) : '';
  MailApp.sendEmail({
    to: recipients.join(','),
    subject: '소통기록 회의 자료 (' + when + ' 기준)',
    body: [
      '소통기록 회의 자료를 보냅니다.',
      '',
      '기준 시각: ' + when,
      '보낸 사람: ' + sender,
      summary ? '현황: ' + summary : '',
      '',
      '첨부 1. ' + htmlName + ' : 회의 화면용 (브라우저로 열면 되며 인터넷 연결이 필요 없습니다)',
      '첨부 2. ' + xlsxName + ' : 누적 자료 (요약, 미해결, 해결, F/up 내역 시트)',
    ].filter(function (line, i, arr) { return !(line === '' && arr[i - 1] === ''); }).join('\n'),
    attachments: attachments,
    name: '소통기록',
  });
  return { ok: true, to: recipients.map(mask_) };
}

function isConfigured_() {
  return FIREBASE_API_KEY.indexOf('여기에') < 0 && FIREBASE_PROJECT_ID.indexOf('여기에') < 0;
}

/** ID 토큰을 Firebase에 확인하고, 이메일이 인증된 계정이면 { email }을 돌려줍니다. */
function verifyToken_(idToken) {
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_API_KEY), {
    method: 'post', contentType: 'application/json', headers: { Referer: APP_ORIGIN }, payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) return null;
  const users = (JSON.parse(res.getContentText()) || {}).users || [];
  const u = users[0];
  if (!u || !u.email || u.emailVerified !== true || u.disabled === true) return null;
  return { email: String(u.email).toLowerCase() };
}

/**
 * 호출한 사람의 로그인 증명으로 허용 명단을 읽습니다(앱과 같은 보안 규칙을 거칩니다).
 * 명단에 없는 계정은 보안 규칙이 조회를 거부하므로 null을 돌려줍니다.
 * 결과: { '로그인 이메일': { id, name, role, mail } }
 */
function readMembers_(idToken) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(FIREBASE_PROJECT_ID)
    + '/databases/(default)/documents/members?pageSize=300';
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + idToken }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const docs = (JSON.parse(res.getContentText()) || {}).documents || [];
  const out = {};
  docs.forEach(function (d) {
    const id = decodeURIComponent(String(d.name).split('/').pop());
    const f = d.fields || {};
    const role = f.role && f.role.stringValue;
    if (['admin', 'editor', 'viewer'].indexOf(role) < 0) return;
    const mail = f.mail && f.mail.stringValue || '';
    out[id] = { id: id, role: role, name: f.name && f.name.stringValue || '', mail: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) ? mail : '' };
  });
  return out;
}

function mask_(addr) {
  const p = addr.split('@');
  return p[0].slice(0, 2) + '***@' + p[1];
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 편집기에서 한 번 실행하여 권한을 승인하고, 설정이 맞는지 확인하는 함수입니다. 본인에게 확인 메일을 보냅니다. */
function checkSetup() {
  if (!isConfigured_()) throw new Error('FIREBASE_API_KEY, FIREBASE_PROJECT_ID 값을 먼저 채워 주세요.');
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_API_KEY), {
    method: 'post', contentType: 'application/json', headers: { Referer: APP_ORIGIN }, payload: JSON.stringify({ idToken: 'x' }), muteHttpExceptions: true,
  });
  // 일부러 틀린 증명을 보냈으므로 "INVALID_ID_TOKEN"이 정상 응답입니다. 다른 응답이면 API 키 설정을 확인해야 합니다.
  if (res.getContentText().indexOf('INVALID_ID_TOKEN') < 0) throw new Error('Firebase 로그인 확인 주소가 예상과 다르게 응답했습니다: ' + res.getContentText().slice(0, 300));
  const me = Session.getActiveUser().getEmail();
  MailApp.sendEmail({ to: me, subject: '소통기록 메일 발송 설정 확인', body: '이 메일이 도착했다면 메일 발송 설정이 완료된 것입니다.', name: '소통기록' });
  Logger.log('확인 메일을 보냈습니다: ' + mask_(me));
}
