/**
 * 한국사 보장지도 출석 — 구글 시트 받는 쪽 (Apps Script)
 * 쓰는 법은 설치-안내.md 2장.
 * 비밀 열쇠: 시트에 붙여 넣은 사본에서만 아래 KEY_IN_CODE를 바꾸거나, 메뉴 '출석 앱 → 처음 설정'으로 스크립트 속성에 만든다.
 * (공개 저장소의 이 파일에는 실제 열쇠를 넣지 않는다)
 * 인정 시간·이수율 계산은 태블릿 앱이 하고, 여기서는 받은 표를 그대로 적는다(숫자가 어긋나지 않게).
 * @OnlyCurrentDoc
 */

const KEY_IN_CODE = '여기에_비밀_열쇠';
const HEAD = ['기록ID', '날짜', '시각', '학생ID', '학년', '학과', '반', '번호', '이름', '종류', '대상ID', '누른 사람', '사유', '받은 시각', '만든 시각(ms)'];
const TYPE_KO = { in: '입실', out: '퇴실', void: '취소' };
const TYPE_EN = { 입실: 'in', 퇴실: 'out', 취소: 'void' };
const ORDER = ['지금', '누적', '일별', '기록', '명단', '연습', '보관'];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('출석 앱').addItem('처음 설정 / 비밀 열쇠 보기', 'setup').addToUi();
}

function setup() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('KEY');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
    props.setProperty('KEY', key);
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ORDER.forEach(function (n) { sheet_(ss, n); });
  const first = ss.getSheetByName('시트1') || ss.getSheetByName('Sheet1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);
  ss.getSheetByName('보관').hideSheet();
  SpreadsheetApp.getUi().alert('비밀 열쇠',
    key + '\n\n이 값을 태블릿 교사 모드 → 설정 → 비밀 열쇠에 넣으세요.\n(다른 사람에게 보여 주지 마세요)',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function doGet() {
  return ContentService.createTextOutput('보장지도 출석 시트 연결 주소입니다. 이 주소를 태블릿 교사 모드에 넣으세요.');
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: '형식 오류' }); }
  const key = PropertiesService.getScriptProperties().getProperty('KEY') || (KEY_IN_CODE !== '여기에_비밀_열쇠' ? KEY_IN_CODE : '');
  if (!key) return out_({ ok: false, error: '시트에서 출석 앱 → 처음 설정을 먼저 하세요' });
  if (body.key !== key) return out_({ ok: false, error: '비밀 열쇠가 맞지 않아요' });

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.action === 'ping') return out_({ ok: true });
    if (body.action === 'restore') return out_({ ok: true, events: readEvents_(ss), state: readState_(ss) });
    if (body.action === 'sync') {
      const ids = appendEvents_(sheet_(ss, body.practice ? '연습' : '기록'), body.events || []);
      if (body.tables) Object.keys(body.tables).forEach(function (n) { writeTable_(ss, n, body.tables[n]); });
      if (body.state) sheet_(ss, '보관').getRange(1, 1).setValue(JSON.stringify(body.state));
      return out_({ ok: true, ids: ids });
    }
    return out_({ ok: false, error: '알 수 없는 요청' });
  } finally {
    lock.releaseLock();
  }
}

function sheet_(ss, name) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name, Math.min(ORDER.indexOf(name), ss.getSheets().length));
    if (name === '기록' || name === '연습') {
      sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#e8eef6');
      sh.getRange('A:O').setNumberFormat('@');
      sh.setFrozenRows(1);
      if (name === '기록') sh.protect().setDescription('앱만 씀 — 직접 고치지 마세요').setWarningOnly(true);
    }
    if (name === '보관') sh.getRange('A1').setNumberFormat('@');
  }
  return sh;
}

function appendEvents_(sh, events) {
  const last = sh.getLastRow();
  const have = {};
  if (last > 1) sh.getRange(2, 1, last - 1, 1).getDisplayValues().forEach(function (r) { have[r[0]] = true; });
  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  const rows = [];
  events.forEach(function (ev) {
    if (!ev.id || have[ev.id]) return;
    have[ev.id] = true;
    rows.push([ev.id, ev.date, ev.time, ev.sid, ev.grade || '', ev.dept || '', ev.cls || '', ev.num || '', ev.name || '',
      TYPE_KO[ev.type] || ev.type, ev.target || '', ev.by || '', ev.reason || '', stamp, String(ev.created || '')]);
  });
  if (rows.length) sh.getRange(last + 1, 1, rows.length, HEAD.length).setValues(rows);
  return events.map(function (ev) { return ev.id; });   // 새로 적었거나 이미 있던 것 모두 '받음'
}

function writeTable_(ss, name, rows) {
  if (['지금', '일별', '누적', '명단'].indexOf(name) < 0 || !rows || !rows.length) return;
  const sh = sheet_(ss, name);
  const w = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
  const data = rows.map(function (r) { const x = r.slice(); while (x.length < w) x.push(''); return x.map(function (v) { return v == null ? '' : v; }); });
  sh.clearContents();
  sh.getRange(1, 1, data.length, w).setNumberFormat('@').setValues(data.map(function (r) { return r.map(String); }));
  sh.getRange(1, 1, 1, w).setFontWeight('bold').setBackground('#e8eef6');
  sh.setFrozenRows(1);
}

function readEvents_(ss) {
  const sh = ss.getSheetByName('기록');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getDisplayValues().map(function (r) {
    const ev = { id: r[0], date: r[1], time: r[2], sid: r[3], type: TYPE_EN[r[9]] || r[9], by: r[11], reason: r[12], created: Number(r[14]) || 0 };
    if (r[10]) ev.target = r[10];
    return ev;
  });
}

function readState_(ss) {
  const sh = ss.getSheetByName('보관');
  const v = sh ? sh.getRange(1, 1).getDisplayValue() : '';
  try { return v ? JSON.parse(v) : null; } catch (err) { return null; }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
