'use strict';
/* 한국사 보장지도 출석 — 학생 화면 + 교사 모드
   명단·이수 기준·PIN·시트 주소는 코드에 없고 교사 모드에서 넣어 이 기기에만 저장한다. */

const STORE = 'bojang.v1';
const DEFAULT_DAYS = ['2027-01-08', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14'];
const UNDO_MS = 5000;
const WD = ['일', '월', '화', '수', '목', '금', '토'];

/* ---------- 시계 (?now=2027-01-11T10:24 로 미리보기 가능) ---------- */
let clockOffset = 0;
{
  const q = new URLSearchParams(location.search).get('now');
  if (q && !isNaN(new Date(q))) clockOffset = new Date(q) - Date.now();
}
const now = () => new Date(Date.now() + clockOffset);
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const tstr = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const sec = t => { const [h, m, s = 0] = String(t).split(':').map(Number); return h * 3600 + m * 60 + s; };
const hm = t => String(t).slice(0, 5);
const nowSec = () => sec(tstr(now()));
const dlabel = ds => { const d = new Date(ds + 'T00:00'); return `${d.getMonth() + 1}월 ${d.getDate()}일(${WD[d.getDay()]})`; };
const dshort = ds => { const d = new Date(ds + 'T00:00'); return `${d.getMonth() + 1}/${d.getDate()}`; };
const dur = m => m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ' ' + (m % 60) + '분' : ''}` : `${m}분`;
const hmm = m => `${Math.floor(m / 60)}:${pad(m % 60)}`;
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 저장 ---------- */
function blank() {
  return {
    settings: { days: DEFAULT_DAYS.slice(), start: '10:00', end: '12:00', lateAfter: '10:10', passMin: null, pin: '', sheetUrl: '', sheetKey: '', title: '한국사 보장지도', verify: true },
    students: [],
    real: { events: [], days: {} },
    practice: { events: [], days: {} },
    sync: { lastOk: 0, lastErr: '', dirty: true },
    cleanup: {}
  };
}
let S;
try { S = Object.assign(blank(), JSON.parse(localStorage.getItem(STORE) || '{}')); } catch { S = blank(); }
S.settings = Object.assign(blank().settings, S.settings);
const save = () => { S.sync.dirty = true; localStorage.setItem(STORE, JSON.stringify(S)); };
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

/* ---------- 오늘의 모드 ---------- */
const today = () => dstr(now());
const isRealDay = (d = today()) => S.settings.days.includes(d);
const ns = () => (isRealDay() ? S.real : S.practice);
const dayNo = d => S.settings.days.indexOf(d) + 1;

/* ---------- 계산 (설계안 7장) ---------- */
function validEvents(evs, date, sid) {
  const voided = new Set(evs.filter(e => e.type === 'void').map(e => e.target));
  return evs.filter(e => e.type !== 'void' && !voided.has(e.id) && e.date === date && (!sid || e.sid === sid))
    .sort((a, b) => sec(a.time) - sec(b.time) || a.created - b.created);
}
function dayStat(evs, date, sid, live) {
  const st = sec(S.settings.start), en = sec(S.settings.end);
  const list = validEvents(evs, date, sid);
  const segs = []; let open = null;
  for (const e of list) {
    if (e.type === 'in' && !open) open = e;
    else if (e.type === 'out' && open) { segs.push([open, e]); open = null; }
  }
  let real = 0, credit = 0;
  const add = (a, b) => { real += Math.max(0, b - a); credit += Math.max(0, Math.min(b, en) - Math.max(a, st)); };
  segs.forEach(([i, o]) => add(sec(i.time), sec(o.time)));
  if (open && live != null) add(sec(open.time), live);
  const firstIn = list.find(e => e.type === 'in');
  const outs = list.filter(e => e.type === 'out');
  const lastOut = outs[outs.length - 1];
  const late = !!firstIn && Math.floor(sec(firstIn.time) / 60) > Math.floor(sec(S.settings.lateAfter) / 60);
  const teacherEdits = evs.filter(e => e.date === date && e.sid === sid && e.by === '교사');
  return {
    list, segs, open, firstIn, lastOut, late,
    real: Math.floor(real / 60), credit: Math.floor(credit / 60),
    state: open ? 'in' : segs.length ? 'done' : 'none',
    edits: teacherEdits
  };
}
function statusOf(ds, date, liveToday) {
  if (ds.firstIn) return ds.late ? '지각' : '출석';
  if (date < today() || (date === today() && nowSec() >= sec(S.settings.end))) return '결석';
  return liveToday ? '미입실' : '';
}
function noteOf(ds, evs) {
  const n = [];
  if (ds.open) n.push('퇴실 기록 없음');
  if (ds.edits.length) n.push('교사 수정 ' + ds.edits.length + '건: ' + ds.edits.map(e => e.reason).filter(Boolean).join(' / '));
  return n.join(' · ');
}
function cumulative(st) {
  const t = today(), live = nowSec(), en = sec(S.settings.end), win = (en - sec(S.settings.start)) / 60;
  const per = {}; let total = 0, possible = 0;
  for (const d of S.settings.days) {
    if (d < t) per[d] = dayStat(S.real.events, d, st.id).credit;
    else if (d === t) { per[d] = dayStat(S.real.events, d, st.id, Math.min(live, en)).credit; possible += Math.max(0, (en - Math.max(live, sec(S.settings.start))) / 60); }
    else { per[d] = null; possible += win; }
    total += per[d] || 0;
  }
  const pass = Number(S.settings.passMin) || 0;
  return {
    per, total, possible: Math.floor(possible),
    rate: pass ? Math.min(100, Math.floor(total / pass * 100)) : null,
    passed: pass ? total >= pass : null,
    need: pass ? Math.max(0, pass - total) : null,
    risk: pass ? total < pass && total + possible < pass : false
  };
}
const stLabel = s => `${s.dept} ${s.cls}-${s.num}`;

/* ---------- 표 (파일·시트 공용) ---------- */
function dailyRows(date, src = S.real) {
  const rows = [['날짜', '학년', '학과', '반', '번호', '이름', '첫 입실', '마지막 퇴실', '실제 머문 분', '인정 분', '상태', '비고']];
  const live = date === today() ? Math.min(nowSec(), sec(S.settings.end)) : null;
  for (const s of S.students) {
    const ds = dayStat(src.events, date, s.id, live);
    rows.push([date, s.grade, s.dept, s.cls, s.num, s.name, ds.firstIn ? ds.firstIn.time : '', ds.lastOut ? ds.lastOut.time : '', ds.real, ds.credit, statusOf(ds, date), noteOf(ds)]);
  }
  return rows;
}
function totalRows() {
  const days = S.settings.days;
  const rows = [['학년', '학과', '반', '번호', '이름', ...days.map(d => dshort(d) + '(분)'), '합계(분)', '합계(시간)', '이수율(%)', '이수 여부', '이수까지 남은 분', '비고']];
  for (const s of S.students) {
    const c = cumulative(s);
    rows.push([s.grade, s.dept, s.cls, s.num, s.name, ...days.map(d => c.per[d] ?? ''), c.total, hmm(c.total),
      c.rate ?? '', c.passed == null ? '' : c.passed ? '이수' : '미이수', c.need ?? '', c.risk ? '남은 날 모두 와도 기준 미달' : '']);
  }
  return rows;
}
function nowRows() {
  const d = today(), live = Math.min(nowSec(), sec(S.settings.end));
  const rows = [['학년', '학과', '반', '번호', '이름', '상태', '첫 입실', '마지막 퇴실', '오늘 인정 분', '갱신 ' + d + ' ' + tstr(now())]];
  for (const s of S.students) {
    const ds = dayStat(S.real.events, d, s.id, live);
    rows.push([s.grade, s.dept, s.cls, s.num, s.name, { in: '참여 중', done: '귀가', none: '미입실' }[ds.state], ds.firstIn ? ds.firstIn.time : '', ds.lastOut ? ds.lastOut.time : '', ds.credit, '']);
  }
  return rows;
}
const rosterRows = () => [['학생ID', '학년', '학과', '반', '번호', '이름'], ...S.students.map(s => [s.id, s.grade, s.dept, s.cls, s.num, s.name])];

/* ---------- 파일 ---------- */
function csv(rows) { return '\ufeff' + rows.map(r => r.map(v => { v = String(v ?? ''); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\r\n'); }
function download(name, text, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
function backupJSON() {
  const b = JSON.parse(JSON.stringify(S));
  b.settings.pin = ''; b.settings.sheetKey = ''; delete b.sync;
  b.savedAt = new Date().toISOString();
  return JSON.stringify(b, null, 1);
}
function exportAll(date) {
  const pre = isRealDay(date) ? '' : '연습_';
  const src = isRealDay(date) ? S.real : S.practice;
  download(`${pre}한국사보장지도_일별_${date}.csv`, csv(dailyRows(date, src)));
  setTimeout(() => download(`${pre}한국사보장지도_누적_${date}.csv`, csv(totalRows())), 600);
  setTimeout(() => download(`${pre}한국사보장지도_백업_${date}.json`, backupJSON(), 'application/json'), 1200);
}

/* ---------- 학생 화면 ---------- */
const $ = id => document.getElementById(id);
function renderTop() {
  const n = now(), d = today();
  $('clock').textContent = `${pad(n.getHours())}:${pad(n.getMinutes())}`;
  $('title').textContent = S.settings.title || '한국사 보장지도';
  const real = isRealDay();
  $('dayline').textContent = real
    ? `${dlabel(d)} · ${dayNo(d)}일차 / ${S.settings.days.length}일 · ${S.settings.start}~${S.settings.end}`
    : `${dlabel(d)} · 연습 모드`;
  const live = nowSec();
  let a = 0, b = 0, c = 0;
  for (const s of S.students) { const st = dayStat(ns().events, d, s.id, live).state; st === 'in' ? a++ : st === 'done' ? b++ : c++; }
  $('counts').textContent = S.students.length ? `참여 중 ${a} · 귀가 ${b} · 미입실 ${c}` : '';
  const ban = $('banner'), closed = ns().days[d]?.closed, after = live >= sec(S.settings.end);
  let msg = '', cls = '';
  if (!S.students.length) { msg = '명단이 없어요. 선생님: 위 제목을 3초 길게 눌러 교사 모드로 들어가세요.'; cls = 'warn'; }
  else if (closed) { msg = '오늘 출석은 마감되었어요. 수고했어요!'; }
  else if (after && a) { msg = live >= sec(S.settings.end) + 600 ? `퇴실 안 누른 학생 ${a}명 — 선생님 확인이 필요해요` : '보장지도가 끝났어요. 퇴실을 누르고 가세요!'; cls = live >= sec(S.settings.end) + 600 ? 'warn' : 'end'; }
  else if (!real) { msg = '연습 모드 — 오늘은 운영일이 아니에요. 기록은 실제 출석에 들어가지 않아요.'; cls = 'warn'; }
  ban.hidden = !msg; ban.textContent = msg; ban.className = cls;
  const dot = $('sync');
  dot.className = 'dot ' + (!S.settings.sheetUrl ? 'off' : S.sync.lastErr ? 'err' : pendingEvents().length ? 'wait' : 'ok');
}
function renderGrid() {
  const g = $('grid'), d = today(), live = nowSec();
  if (!S.students.length) { g.innerHTML = '<div class="empty">학생 명단이 아직 없습니다.</div>'; g.style.gridTemplateRows = ''; return; }
  layoutGrid();
  g.innerHTML = S.students.map(s => {
    const ds = dayStat(ns().events, d, s.id, live);
    const st = ds.state === 'in' ? `${hm(ds.open.time)} 입실` : ds.state === 'done' ? `귀가 · 오늘 ${dur(ds.credit)}` : '미입실';
    const mark = ds.state === 'in' ? '<span class="ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' : '';
    return `<button class="card ${ds.state}" data-id="${esc(s.id)}">${mark}<span class="nm">${esc(s.name)}</span><span class="meta">${esc(s.dept)}</span><span class="st"><i></i>${st}</span></button>`;
  }).join('');
}
// 카드가 가장 크게 보이도록 열 수를 고른다 (가로 화면 13명 → 5열 × 3줄)
function layoutGrid() {
  const g = $('grid'), n = S.students.length; if (!n) return;
  const W = g.clientWidth || innerWidth, H = g.clientHeight || innerHeight * 0.8;
  let best = 1, bestScore = 0;
  for (let c = 1; c <= Math.min(n, 8); c++) {
    const r = Math.ceil(n / c), w = W / c, h = H / r;
    const score = Math.min(w / 1.35, h);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  g.style.gridTemplateColumns = `repeat(${best}, minmax(0, 1fr))`;
  g.style.gridTemplateRows = `repeat(${Math.ceil(n / best)}, minmax(0, 1fr))`;
}
window.addEventListener('resize', layoutGrid);
function render() { renderTop(); renderGrid(); if (!$('teacher').hidden && (tab === 'today' || tab === 'total')) renderTeacher(); }

$('grid').addEventListener('click', e => { const c = e.target.closest('.card'); if (c) ask(c.dataset.id); });

function modal(html) { const m = $('modal'); m.innerHTML = `<div class="sheet">${html}</div>`; m.hidden = false; return m; }
function closeModal() { $('modal').hidden = true; $('modal').innerHTML = ''; }
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* ---------- 본인 확인: 이름을 누르면 자기 반·번호를 다시 넣어야 한다 ---------- */
const FAIL_MAX = 3, LOCK_MS = 60000;
const locks = {}, fails = {};   // 학생별 잠금 시각, 연속 실패 수 (이 화면에서만)
function ask(sid) {
  const s = S.students.find(x => x.id === sid); if (!s) return;
  const d = today(), live = nowSec(), ds = dayStat(ns().events, d, sid, live);
  const needs = S.settings.verify !== false && !ns().days[d]?.closed && (ds.state === 'in' || live < sec(S.settings.end));
  if (!needs) return askAction(sid);
  if ((locks[sid] || 0) > Date.now()) {
    const left = Math.ceil((locks[sid] - Date.now()) / 1000);
    modal(`<div class="big">${esc(s.name)}</div><div class="q">여러 번 틀려서 잠시 잠겼어요.</div><div class="note">${left}초 뒤에 다시 해 보세요. 본인이 맞는데 안 되면 선생님께 말씀하세요.</div><div class="btns"><button class="btn-sub" data-a="x">확인</button></div>`);
    $('modal').querySelector('.btns').onclick = closeModal;
    return;
  }
  verify(s, () => askAction(sid));
}
// 비밀번호는 그대로 두지 않고 학생ID와 섞어 해시로만 저장한다 (시트 보관·백업 파일에도 해시만 남음)
async function pinHash(sid, pin) {
  const txt = `bojang|${sid}|${pin}`;
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
    return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261; for (const c of txt) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return 'f' + h.toString(16);
}
const weakPin = p => /^(\d)\1{3}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);
function logFail(s, typed) {
  const n = now(); (ns().fails ||= []).push({ date: dstr(n), time: tstr(n), sid: s.id, typed }); save();
}
// 단계: id(처음 한 번 반·번호) → new(새 비밀번호) → again(한 번 더) / 평소에는 pin
function verify(s, ok) {
  const oneDigitCls = S.students.every(x => String(x.cls).length <= 1);
  let step = s.pin ? 'pin' : 'id', f = 'cls', v = { cls: '', num: '' }, code = '', first = '';
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
  const m = modal(`<div class="big">${esc(s.name)}</div><div class="q"></div><div class="vwrap"></div><div class="vmsg" aria-live="assertive"></div>
    <div class="pad">${keys.map(k => `<button data-k="${k}" class="${k === 'ok' ? 'k-ok' : k === 'del' ? 'k-del' : ''}">${k === 'ok' ? '확인' : k === 'del' ? '지우기' : k}</button>`).join('')}</div>
    <div class="vhelp"></div><div class="btns"><button class="btn-sub" data-a="x">취소</button></div>`);
  const sheet = m.querySelector('.sheet'), msg = m.querySelector('.vmsg'), pad = m.querySelector('.pad');
  const Q = {
    id: '처음이에요! 본인이 맞으면 <b>반</b>과 <b>번호</b>를 눌러 주세요.',
    new: '<b>나만의 비밀번호 4자리</b>를 정해 주세요.',
    again: '같은 비밀번호를 <b>한 번 더</b> 눌러 주세요.',
    pin: '<b>비밀번호 4자리</b>를 눌러 주세요.'
  };
  const H = {
    id: '확인되면 다음부터 쓸 비밀번호를 정해요.',
    new: '친구에게 알려 주지 마세요.<br>1111, 1234 같은 쉬운 번호는 안 돼요.',
    again: '',
    pin: '비밀번호를 잊었으면 선생님께 말씀하세요.'
  };
  const draw = () => {
    m.querySelector('.q').innerHTML = Q[step];
    m.querySelector('.vhelp').innerHTML = H[step];
    m.querySelector('.k-ok').style.visibility = step === 'id' ? '' : 'hidden';
    const w = m.querySelector('.vwrap');
    if (step === 'id') {
      w.innerHTML = `<div class="vbox">${['cls', 'num'].map(k => `<button class="vf ${f === k ? 'on' : ''}" data-f="${k}"><span class="v">${v[k]}</span><small>${k === 'cls' ? '반' : '번'}</small></button>`).join('')}</div>`;
    } else {
      w.innerHTML = `<div class="dots">${[0, 1, 2, 3].map(i => `<i class="${i < code.length ? 'on' : ''}"></i>`).join('')}</div>`;
    }
  };
  const shake = () => { sheet.classList.remove('shake'); void sheet.offsetWidth; sheet.classList.add('shake'); navigator.vibrate?.([80, 60, 80]); };
  const failed = (typed, again) => {
    shake(); logFail(s, typed);
    fails[s.id] = (fails[s.id] || 0) + 1;
    if (fails[s.id] >= FAIL_MAX) {
      locks[s.id] = Date.now() + LOCK_MS; fails[s.id] = 0;
      msg.textContent = `${FAIL_MAX}번 틀려서 1분 동안 잠겨요. 선생님께 기록이 남아요.`;
      pad.classList.add('off');
      setTimeout(() => { if (m.contains(sheet)) closeModal(); }, 2500);
      return;
    }
    msg.textContent = `${again} (${FAIL_MAX - fails[s.id]}번 남음)`;
  };
  const doneOk = () => { fails[s.id] = 0; ok(); };
  const submitId = () => {
    if (!v.cls || !v.num) { msg.textContent = !v.cls ? '반을 먼저 눌러 주세요.' : '번호를 눌러 주세요.'; return; }
    if (Number(v.cls) === Number(s.cls) && Number(v.num) === Number(s.num)) { fails[s.id] = 0; step = 'new'; code = ''; draw(); return; }
    failed(`반·번호 틀림 (${v.cls}반 ${v.num}번)`, '반·번호가 맞지 않아요. 다시 눌러 주세요.');
    v = { cls: '', num: '' }; f = 'cls'; draw();
  };
  const fullCode = async () => {
    if (step === 'new') {
      if (weakPin(code)) { msg.textContent = '너무 쉬운 번호예요. 다른 4자리로 정해 주세요.'; shake(); code = ''; return draw(); }
      first = code; code = ''; step = 'again'; return draw();
    }
    if (step === 'again') {
      if (code !== first) { msg.textContent = '처음 누른 번호와 달라요. 새로 정해 주세요.'; shake(); code = ''; first = ''; step = 'new'; return draw(); }
      pad.classList.add('off');
      s.pin = await pinHash(s.id, code); s.pinSet = `${today()} ${hm(tstr(now()))}`; save();
      msg.style.color = 'var(--green)'; msg.textContent = '비밀번호를 정했어요! 다음부터는 이 번호만 누르면 돼요.';
      return setTimeout(() => { if (m.contains(sheet)) doneOk(); }, 1300);
    }
    if (step === 'pin') {
      pad.classList.add('off');
      const good = (await pinHash(s.id, code)) === s.pin;
      pad.classList.remove('off');
      if (good) return doneOk();
      code = ''; draw();
      failed('비밀번호 틀림', '비밀번호가 맞지 않아요.');
    }
  };
  m.querySelector('.vwrap').onclick = e => { const b = e.target.closest('.vf'); if (b) { f = b.dataset.f; draw(); } };
  pad.onclick = e => {
    const k = e.target.closest('button')?.dataset.k; if (!k) return;
    msg.textContent = ''; msg.style.color = '';
    if (step === 'id') {
      if (k === 'ok') return submitId();
      if (k === 'del') { if (v[f]) v[f] = v[f].slice(0, -1); else if (f === 'num') f = 'cls'; return draw(); }
      if (v[f].length >= 2) return;
      v[f] += k;
      if (f === 'cls' && (oneDigitCls || v.cls.length === 2)) f = 'num';
      return draw();
    }
    if (k === 'ok') return;
    if (k === 'del') { code = code.slice(0, -1); return draw(); }
    if (code.length >= 4) return;
    code += k; draw();
    if (code.length === 4) setTimeout(fullCode, 120);
  };
  m.querySelector('.btns').onclick = e => { if (e.target.closest('button')) closeModal(); };
  draw();
}
function askAction(sid) {
  const s = S.students.find(x => x.id === sid); if (!s) return;
  const d = today(), live = nowSec(), en = sec(S.settings.end), stt = sec(S.settings.start);
  const ds = dayStat(ns().events, d, sid, live);
  const head = `<div class="who">${esc(s.dept)}</div><div class="big">${esc(s.name)}</div>`;
  const cancel = '<button class="btn-sub" data-a="x">취소</button>';
  if (ns().days[d]?.closed) {
    modal(`${head}<div class="q">오늘 출석은 마감되었어요.</div><div class="note">고칠 것이 있으면 선생님께 말씀하세요.</div><div class="btns"><button class="btn-sub" data-a="x">확인</button></div>`);
  } else if (ds.state === 'in') {
    const since = live - sec(ds.open.time);
    modal(`${head}<div class="q">퇴실할까요?</div><div class="note">오늘 ${dur(ds.credit)} · 지금 ${hm(tstr(now()))}</div>${since < 600 ? '<div class="warn">방금 들어왔는데 정말 퇴실할까요?</div>' : ''}<div class="btns"><button class="btn-main out" data-a="out">퇴실</button>${cancel}</div>`);
  } else if (live >= en) {
    modal(`${head}<div class="q">오늘 보장지도 시간이 끝났어요.</div><div class="note">${ds.state === 'done' ? '오늘 ' + dur(ds.credit) + ' 참여했어요.' : '선생님께 말씀하세요.'}</div><div class="btns"><button class="btn-sub" data-a="x">확인</button></div>`);
  } else if (ds.state === 'done') {
    modal(`${head}<div class="q">다시 들어왔나요?</div><div class="note">오늘 지금까지 ${dur(ds.credit)}</div><div class="btns"><button class="btn-main" data-a="in">다시 입실</button>${cancel}</div>`);
  } else {
    modal(`${head}<div class="q">입실할까요?</div><div class="note">지금 ${hm(tstr(now()))}${live < stt ? ` · ${S.settings.start}부터 시간이 쌓여요` : ''}</div><div class="btns"><button class="btn-main" data-a="in">입실</button>${cancel}</div>`);
  }
  $('modal').querySelector('.btns').onclick = e => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    closeModal();
    if (a === 'in' || a === 'out') record(s, a);
  };
}

let undoTimer = null;
function record(s, type) {
  const n = now();
  const ev = { id: uid('e'), sid: s.id, date: dstr(n), time: tstr(n), type, by: '학생', reason: '', created: Date.now(), synced: false };
  ns().events.push(ev); save(); render(); feedback();
  const t = $('toast');
  t.innerHTML = `<span>${esc(s.name)} ${type === 'in' ? '입실' : '퇴실'} ${hm(ev.time)}</span><button>되돌리기</button>`;
  t.hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { t.hidden = true; }, UNDO_MS);
  t.querySelector('button').onclick = () => {
    const arr = ns().events, i = arr.indexOf(ev);
    if (i >= 0 && !ev.synced) { arr.splice(i, 1); save(); render(); }
    t.hidden = true; clearTimeout(undoTimer);
  };
}
let actx;
function feedback() {
  try { navigator.vibrate?.(60); } catch {}
  try {
    actx = actx || new AudioContext();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + 0.12);
  } catch {}
}

/* ---------- 교사 모드 진입 (제목 3초 길게 누르기 → PIN) ---------- */
let pressT = null;
$('title').addEventListener('pointerdown', () => { pressT = setTimeout(askPin, 3000); });
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('title').addEventListener(ev, () => clearTimeout(pressT)));
$('title').addEventListener('contextmenu', e => e.preventDefault());

function askPin() {
  const first = !S.settings.pin;
  modal(`<div class="q">${first ? '교사 PIN 정하기 (숫자 4자리 이상)' : '교사 PIN'}</div><input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8"><div class="warn" id="pinErr"></div><div class="btns"><button class="btn-main" data-a="ok">${first ? '정하기' : '들어가기'}</button><button class="btn-sub" data-a="x">취소</button></div>`);
  const inp = $('pin'); setTimeout(() => inp.focus(), 50);
  const go = () => {
    const v = inp.value.trim();
    if (first) {
      if (!/^\d{4,8}$/.test(v)) { $('pinErr').textContent = '숫자 4~8자리로 정해 주세요'; return; }
      S.settings.pin = v; save();
    } else if (v !== S.settings.pin) { $('pinErr').textContent = 'PIN이 맞지 않아요'; inp.value = ''; return; }
    closeModal(); openTeacher();
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  $('modal').querySelector('.btns').onclick = e => { const a = e.target.closest('button')?.dataset.a; if (a === 'ok') go(); if (a === 'x') closeModal(); };
}

/* ---------- 교사 모드 ---------- */
let tab = 'today', editSid = null, rosterDraft = null;
function openTeacher() { tab = S.students.length ? 'today' : 'roster'; $('teacher').hidden = false; renderTeacher(); }
function closeTeacher() { $('teacher').hidden = true; editSid = null; render(); }

function renderTeacher() {
  const T = $('teacher');
  const keepScroll = T.querySelector('.t-body')?.scrollTop || 0;
  const active = document.activeElement;
  if (active && T.contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) return; // 입력 중엔 다시 그리지 않음
  const tabs = [['today', '오늘'], ['total', '누적'], ['roster', '명단'], ['settings', '설정']];
  T.innerHTML = `<div class="t-head"><h2>교사 모드</h2>${tabs.map(([k, v]) => `<button class="t-tab ${tab === k ? 'on' : ''}" data-tab="${k}">${v}</button>`).join('')}<button class="t-close" data-a="close">학생 화면으로</button></div><div class="t-body">${({ today: tToday, total: tTotal, roster: tRoster, settings: tSettings })[tab]()}</div>`;
  T.querySelector('.t-body').scrollTop = keepScroll;
}

function syncInfo() {
  if (!S.settings.sheetUrl) return '구글 시트: <b>연결 안 됨</b> (설정에서 연결)';
  const p = pendingEvents().length;
  return `구글 시트: ${S.sync.lastErr ? `<b style="color:var(--red)">문제 — ${esc(S.sync.lastErr)}</b>` : '<b>연결됨</b>'} · 반영 대기 <b>${p}건</b>${S.sync.lastOk ? ' · 마지막 반영 ' + tstr(new Date(S.sync.lastOk)) : ''}`;
}

function tToday() {
  const d = today(), live = nowSec(), real = isRealDay(), src = ns(), day = src.days[d] || {};
  const rows = S.students.map(s => {
    const ds = dayStat(src.events, d, s.id, live);
    const stt = statusOf(ds, d, true);
    const tag = ds.state === 'in' ? '<span class="tag in">참여 중</span>' : ds.state === 'done' ? '<span class="tag done">귀가</span>' : stt === '미입실' ? '<span class="tag">미입실</span>' : '';
    const lt = stt === '지각' ? ' <span class="tag late">지각</span>' : stt === '결석' ? ' <span class="tag abs">결석</span>' : '';
    let tr = `<tr><td class="l"><b>${esc(s.name)}</b> <span style="color:var(--sub)">${esc(stLabel(s))}</span></td><td>${ds.firstIn ? hm(ds.firstIn.time) : '-'}</td><td>${ds.lastOut ? hm(ds.lastOut.time) : '-'}</td><td>${dur(ds.credit)}</td><td>${tag}${lt}</td><td><button class="tb s" data-edit="${esc(s.id)}">${editSid === s.id ? '닫기' : '고치기'}</button></td></tr>`;
    if (editSid === s.id) tr += `<tr><td colspan="6">${editBox(s, d, src)}</td></tr>`;
    return tr;
  }).join('');
  const openN = S.students.filter(s => dayStat(src.events, d, s.id, live).state === 'in').length;
  return `
  <div class="t-info">${dlabel(d)} · ${real ? `<b>${dayNo(d)}일차</b> 운영일` : '<b>연습 모드</b> (운영일 아님 — 실제 기록과 따로 저장)'} · 기기 시각 <b>${tstr(now())}</b> (태블릿 '자동 날짜 및 시간'이 켜져 있어야 정확해요)<br><span id="syncInfo">${syncInfo()}</span></div>
  <h3>오늘 지도 내용</h3>
  <input type="text" id="topic" placeholder="예: 고려의 성립과 발전" value="${esc(day.topic || '')}">
  <h3>학생별 기록</h3>
  ${openN ? `<div class="row"><button class="tb p" data-a="bulkOut">참여 중 ${openN}명을 ${S.settings.end} 퇴실로 처리</button><span style="color:var(--sub)">퇴실을 안 누르고 간 학생용</span></div>` : ''}
  <table class="t"><tr><th>학생</th><th>첫 입실</th><th>마지막 퇴실</th><th>인정</th><th>상태</th><th></th></tr>${rows}</table>
  ${failBox(d, src)}
  <h3>마감</h3>
  ${day.closed
    ? `<div class="t-info"><b>마감됨</b> ${esc(day.closedAt || '')} · 학생은 더 누를 수 없어요.</div><div class="row"><button class="tb" data-a="files">파일 다시 저장</button><button class="tb" data-a="printDay">오늘 출석부 인쇄</button><button class="tb d" data-a="reopen">마감 풀기</button></div>`
    : `<div class="row"><button class="tb p" data-a="close-day">오늘 마감·확정</button><button class="tb" data-a="printDay">오늘 출석부 인쇄</button></div><div style="color:var(--sub)">마감하면 일별·누적 CSV와 백업 파일 3개가 '내 파일 → 다운로드'에 저장돼요.</div>`}`;
}
function failBox(d, src) {
  const list = (src.fails || []).filter(x => x.date === d);
  if (!list.length) return S.settings.verify === false ? '<div class="t-info red">본인 확인(비밀번호)이 꺼져 있어요. 설정에서 켤 수 있어요.</div>' : '';
  const nm = id => S.students.find(x => x.id === id);
  const by = {};
  list.forEach(x => (by[x.sid] ||= []).push(x));
  return `<h3>본인 확인 실패 ${list.length}건</h3><div class="t-info red">다른 학생 이름을 누르고 틀린 비밀번호(처음엔 반·번호)를 넣었거나, 본인이 잘못 누른 경우예요. 3번 틀리면 그 이름은 1분 동안 잠겨요. 비밀번호를 잊은 학생은 '고치기'나 명단 탭에서 초기화하세요.</div>
  <table class="t"><tr><th>누른 이름</th><th>실제 반·번호</th><th>틀린 내용</th><th>시각</th></tr>${Object.entries(by).map(([id, xs]) => xs.map((x, i) => `<tr>${i ? '' : `<td rowspan="${xs.length}" class="l"><b>${esc(nm(id)?.name || '?')}</b></td><td rowspan="${xs.length}">${esc(nm(id) ? nm(id).cls + '반 ' + nm(id).num + '번' : '')}</td>`}<td>${esc(x.typed)}</td><td>${hm(x.time)}</td></tr>`).join('')).join('')}</table>`;
}
const pinCell = s => s.pin
  ? `<span class="tag in">정함</span> <span style="color:var(--sub);font-size:13px">${esc(s.pinSet || '')}</span> <button class="tb s d" data-pinreset="${esc(s.id)}">초기화</button>`
  : '<span class="tag">아직 안 정함</span>';
function editBox(s, d, src) {
  const voided = new Set(src.events.filter(e => e.type === 'void').map(e => e.target));
  const evs = src.events.filter(e => e.sid === s.id && e.date === d && e.type !== 'void').sort((a, b) => sec(a.time) - sec(b.time));
  const list = evs.map(e => `<div class="ev ${voided.has(e.id) ? 'void' : ''}"><b>${e.type === 'in' ? '입실' : '퇴실'}</b> ${e.time} <span style="color:var(--sub)">${e.by}${e.reason ? ' · ' + esc(e.reason) : ''}</span>${voided.has(e.id) ? '' : ` <button class="tb s d" data-void="${e.id}">이 기록 취소</button>`}</div>`).join('') || '<div style="color:var(--sub)">오늘 기록 없음</div>';
  return `<div class="edit-box">${list}
    <div class="row" style="margin-top:10px"><select id="eType" style="width:auto"><option value="in">입실</option><option value="out">퇴실</option></select>
    <input type="time" id="eTime" step="60" value="${hm(tstr(now()))}" style="width:auto">
    <input type="text" id="eReason" placeholder="사유 (필수)" style="max-width:280px">
    <button class="tb p" data-add="${esc(s.id)}">기록 넣기</button></div><div class="warn" id="eErr" style="color:var(--red)"></div>
    <div class="row" style="margin-top:6px;border-top:1px solid #e3e7eb;padding-top:10px">비밀번호: ${pinCell(s)}</div></div>`;
}

function tTotal() {
  const days = S.settings.days, pass = Number(S.settings.passMin) || 0;
  const rows = S.students.map(s => {
    const c = cumulative(s);
    return `<tr class="${c.risk ? 'risk' : c.passed ? 'pass' : ''}"><td class="l"><b>${esc(s.name)}</b> <span style="color:var(--sub)">${esc(stLabel(s))}</span></td>${days.map(d => `<td>${c.per[d] == null ? '' : hmm(c.per[d])}</td>`).join('')}<td><b>${hmm(c.total)}</b></td><td class="r">${c.rate == null ? '-' : c.rate + '%'}</td><td class="r">${c.passed == null ? '-' : c.passed ? '이수' : '미이수'}</td><td>${c.need == null ? '-' : c.need ? hmm(c.need) : '-'}</td></tr>`;
  }).join('');
  return `
  ${pass ? `<div class="t-info">이수 기준 <b>${hmm(pass)}</b> (=${pass}분) 이상이면 100% · 이 화면과 파일은 <b>학생에게 보여 주지 마세요</b>. 빨간 줄은 남은 날을 모두 와도 기준에 못 미치는 학생이에요.</div>`
    : '<div class="t-info red">이수 기준이 아직 없어요. 설정 탭에서 이수 기준(분)을 넣어 주세요.</div>'}
  <h3>학생별 누적 (시간:분)</h3>
  <table class="t"><tr><th>학생</th>${days.map(d => `<th>${dshort(d)}</th>`).join('')}<th>합계</th><th>이수율</th><th>이수</th><th>남은</th></tr>${rows}</table>
  <div class="row" style="margin-top:14px"><button class="tb p" data-a="csvTotal">누적 CSV 저장</button><button class="tb" data-a="printTotal">누적표 인쇄</button></div>`;
}

function parseRoster(text) {
  const out = [], warn = [];
  text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach((line, i) => {
    let f = line.split(/[,\t]+|\s+/).map(x => x.trim()).filter(Boolean);
    f = f.map(x => x.replace(/(학년|반|번)$/, ''));
    if (f.length === 4) f.unshift('');
    if (f.length !== 5 || !/^\d+$/.test(f[2]) || !/^\d+$/.test(f[3])) { warn.push(`${i + 1}번째 줄을 읽지 못했어요: "${line}"`); return; }
    out.push({ grade: f[0], dept: f[1], cls: f[2], num: f[3], name: f[4] });
  });
  const seen = {};
  out.forEach(s => { const k = s.grade + s.dept + s.cls + '-' + s.num; if (seen[k]) warn.push(`번호가 겹쳐요: ${s.dept} ${s.cls}반 ${s.num}번 (${seen[k]}, ${s.name})`); seen[k] = s.name; });
  return { out, warn };
}
function tRoster() {
  const cur = S.students.map(s => `<tr><td>${esc(s.grade)}</td><td>${esc(s.dept)}</td><td>${esc(s.cls)}</td><td>${esc(s.num)}</td><td><b>${esc(s.name)}</b></td><td>${pinCell(s)}</td></tr>`).join('');
  const setN = S.students.filter(s => s.pin).length;
  const text = rosterDraft ?? S.students.map(s => [s.grade, s.dept, s.cls, s.num, s.name].join(', ')).join('\n');
  const p = parseRoster(text);
  return `
  <h3>지금 명단 (${S.students.length}명)</h3>
  ${S.students.length ? `<div class="t-info">학생 비밀번호: <b>${setN}명</b> 정함 / ${S.students.length}명. 비밀번호는 선생님도 볼 수 없어요. 잊은 학생은 <b>초기화</b>하면 다음에 이름을 누를 때 반·번호 확인 뒤 새로 정해요.</div>
  <table class="t"><tr><th>학년</th><th>학과</th><th>반</th><th>번호</th><th>이름</th><th>비밀번호</th></tr>${cur}</table>
  ${setN ? '<div class="row"><button class="tb d" data-a="pinResetAll">모든 학생 비밀번호 초기화</button></div>' : ''}` : '<div class="t-info">아직 명단이 없어요.</div>'}
  <h3>명단 넣기·고치기</h3>
  <div class="t-info">한 줄에 한 명: <b>학년, 학과, 반, 번호, 이름</b> (쉼표·탭·띄어쓰기 모두 가능, 엑셀에서 복사해 붙여도 돼요). 적은 순서대로 화면에 나와요.</div>
  <textarea id="rosterText" placeholder="1, 스마트팜과, 1, 3, 홍길동">${esc(text)}</textarea>
  <div id="rosterPrev" style="margin-top:8px">${rosterPreview(p)}</div>
  <div class="row"><button class="tb p" data-a="saveRoster">이 명단으로 저장</button></div>
  <div style="color:var(--sub)">이미 있는 학생은 학과·이름이 같으면 기록이 그대로 이어져요.</div>`;
}
const rosterPreview = p => `<b>${p.out.length}명</b> 읽음${p.warn.length ? '<div style="color:var(--red)">' + p.warn.map(esc).join('<br>') + '</div>' : ''}`;

function tSettings() {
  const st = S.settings, c = S.cleanup || {};
  const checks = [
    ['xlsx', '학교 보관용으로 구글 시트를 엑셀로 내려받아 학교 PC·학교 드라이브에 저장'],
    ['undeploy', 'Apps Script 배포 보관처리(중지)'],
    ['sheetDel', '구글 시트 삭제 → 휴지통 비우기까지'],
    ['tabletDel', '이 태블릿: 아래 [전체 지우기], 내 파일 → 다운로드의 CSV·백업 파일 삭제']
  ];
  return `
  <h3>운영</h3>
  <label>운영일 (쉼표로)</label><input type="text" id="sDays" value="${esc(st.days.join(', '))}">
  <div class="row"><div><label>시작</label><input type="time" id="sStart" value="${st.start}"></div><div><label>끝</label><input type="time" id="sEnd" value="${st.end}"></div><div><label>지각 기준 (이 시각 다음부터 지각)</label><input type="time" id="sLate" value="${st.lateAfter}"></div></div>
  <label>이수 기준 (분) — 학생 화면에는 나오지 않아요</label><input type="number" id="sPass" min="0" step="10" value="${st.passMin ?? ''}" placeholder="분 단위로">
  <label>화면 제목</label><input type="text" id="sTitle" value="${esc(st.title)}">
  <label class="check"><input type="checkbox" id="sVerify" ${st.verify !== false ? 'checked' : ''}> 본인 확인 — 이름을 누르면 자기 비밀번호 4자리를 넣어야 입실·퇴실돼요 (처음 한 번은 반·번호 확인 뒤 비밀번호 정하기, 대리 출석·장난 방지)</label>
  <label>교사 PIN 바꾸기 (비워 두면 그대로)</label><input type="password" id="sPin" inputmode="numeric" maxlength="8" autocomplete="off">
  <div class="row"><button class="tb p" data-a="saveSettings">설정 저장</button><span id="setMsg" style="color:var(--green)"></span></div>

  <h3>구글 시트 연결</h3>
  <div class="t-info" id="syncInfo">${syncInfo()}</div>
  <label>연결 정보 한 번에 붙여넣기 (선생님 PC의 '시트-연결.txt' 내용을 통째로 붙여도 돼요)</label><textarea id="sPaste" style="min-height:70px" placeholder="웹 앱 주소와 비밀 열쇠가 들어 있는 글"></textarea>
  <label>Apps Script 웹 앱 주소</label><input type="url" id="sUrl" value="${esc(st.sheetUrl)}" placeholder="https://script.google.com/macros/s/…/exec">
  <label>비밀 열쇠 (시트의 '출석 앱 → 처음 설정' 메뉴에서 나온 값)</label><input type="password" id="sKey" value="${esc(st.sheetKey)}" autocomplete="off">
  <div class="row"><button class="tb p" data-a="saveSheet">저장하고 연결 시험</button><button class="tb" data-a="pushAll">모든 기록 다시 보내기</button><button class="tb" data-a="restoreSheet">시트에서 복원</button></div>
  <div id="sheetMsg" style="color:var(--sub)"></div>

  <h3>백업</h3>
  <div class="row"><button class="tb" data-a="backup">백업 파일 저장</button><label class="tb" style="margin:0;color:var(--ink)">백업 파일로 복원<input type="file" id="restoreFile" accept=".json,application/json" hidden></label><button class="tb" data-a="clearPractice">연습 기록 지우기</button></div>

  <h3>끝난 뒤 정리 (결과 보고를 마친 날)</h3>
  ${checks.map(([k, v]) => `<label class="check"><input type="checkbox" data-chk="${k}" ${c[k] ? 'checked' : ''}><span>${v}</span></label>`).join('')}
  <div class="row" style="margin-top:12px"><button class="tb d" data-a="wipe">전체 지우기 (이 태블릿)</button></div>`;
}

/* 교사 모드 이벤트 */
$('teacher').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tab) { tab = b.dataset.tab; editSid = null; rosterDraft = null; return renderTeacher(); }
  if (b.dataset.edit) { editSid = editSid === b.dataset.edit ? null : b.dataset.edit; return renderTeacher(); }
  if (b.dataset.void) return voidEvent(b.dataset.void);
  if (b.dataset.pinreset) {
    const s = S.students.find(x => x.id === b.dataset.pinreset); if (!s) return;
    if (!confirm(`${s.name} 학생의 비밀번호를 초기화할까요?\n다음에 이름을 누르면 반·번호를 확인한 뒤 새 비밀번호를 정해요.`)) return;
    delete s.pin; delete s.pinSet; delete locks[s.id]; fails[s.id] = 0; save(); return renderTeacher();
  }
  if (b.dataset.a === 'pinResetAll') {
    if (!confirm('모든 학생의 비밀번호를 초기화할까요? 학생들이 처음처럼 다시 정해야 해요.')) return;
    S.students.forEach(s => { delete s.pin; delete s.pinSet; delete locks[s.id]; fails[s.id] = 0; }); save(); return renderTeacher();
  }
  if (b.dataset.add) return addTeacherEvent(b.dataset.add);
  const a = b.dataset.a, d = today(), src = ns();
  if (a === 'close') closeTeacher();
  if (a === 'bulkOut') {
    const live = nowSec(), endT = live < sec(S.settings.end) ? tstr(now()) : S.settings.end + ':00';
    if (!confirm(`참여 중인 학생을 ${hm(endT)} 퇴실로 처리할까요?`)) return;
    S.students.forEach(s => { if (dayStat(src.events, d, s.id, live).state === 'in') src.events.push(tEvent(s.id, d, 'out', endT, '퇴실 미기록 일괄 처리')); });
    save(); renderTeacher();
  }
  if (a === 'close-day') {
    const live = nowSec(), open = S.students.filter(s => dayStat(src.events, d, s.id, live).state === 'in');
    if (open.length) {
      if (!confirm(`아직 퇴실 기록이 없는 학생 ${open.length}명(${open.map(s => s.name).join(', ')})을 ${S.settings.end} 퇴실로 처리하고 마감할까요?`)) return;
      const endT = live < sec(S.settings.end) ? tstr(now()) : S.settings.end + ':00';
      open.forEach(s => src.events.push(tEvent(s.id, d, 'out', endT, '마감 때 퇴실 처리')));
    }
    src.days[d] = Object.assign(src.days[d] || {}, { closed: true, closedAt: tstr(now()), topic: $('topic')?.value || src.days[d]?.topic || '' });
    save(); renderTeacher(); exportAll(d); syncNow();
  }
  if (a === 'reopen') { if (confirm('마감을 풀까요? 학생이 다시 누를 수 있게 돼요.')) { src.days[d].closed = false; save(); renderTeacher(); } }
  if (a === 'files') exportAll(d);
  if (a === 'printDay') printDay(d);
  if (a === 'csvTotal') download(`한국사보장지도_누적_${today()}.csv`, csv(totalRows()));
  if (a === 'printTotal') printTotal();
  if (a === 'saveRoster') saveRoster();
  if (a === 'saveSettings') saveSettings();
  if (a === 'saveSheet') saveSheet();
  if (a === 'pushAll') { [...S.real.events, ...S.practice.events].forEach(ev => ev.synced = false); save(); syncNow(true); $('sheetMsg').textContent = '모든 기록을 다시 보내는 중…'; }
  if (a === 'restoreSheet') restoreFromSheet();
  if (a === 'backup') download(`한국사보장지도_백업_${today()}.json`, backupJSON(), 'application/json');
  if (a === 'clearPractice') { if (confirm('연습 모드 기록을 모두 지울까요? (실제 운영일 기록은 그대로)')) { S.practice = { events: [], days: {} }; save(); renderTeacher(); } }
  if (a === 'wipe') {
    const v = prompt('이 태블릿의 명단·기록·설정을 모두 지웁니다. 되돌릴 수 없어요.\n계속하려면 "지우기"라고 적어 주세요.');
    if (v === '지우기') { localStorage.removeItem(STORE); location.reload(); }
  }
});
$('teacher').addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'topic') { const d = today(), src = ns(); src.days[d] = Object.assign(src.days[d] || {}, { topic: t.value }); save(); }
  if (t.dataset.chk) { S.cleanup[t.dataset.chk] = t.checked; save(); }
  if (t.id === 'restoreFile' && t.files[0]) restoreFromFile(t.files[0]);
});
$('teacher').addEventListener('input', e => {
  if (e.target.id === 'rosterText') { rosterDraft = e.target.value; $('rosterPrev').innerHTML = rosterPreview(parseRoster(rosterDraft)); }
});

function tEvent(sid, date, type, time, reason) { return { id: uid('e'), sid, date, time, type, by: '교사', reason, created: Date.now(), synced: false }; }
function voidEvent(id) {
  const reason = prompt('이 기록을 취소하는 사유를 적어 주세요 (필수)');
  if (!reason || !reason.trim()) return;
  const src = ns(), ev = src.events.find(e => e.id === id); if (!ev) return;
  src.events.push({ id: uid('v'), sid: ev.sid, date: ev.date, time: tstr(now()), type: 'void', target: id, by: '교사', reason: reason.trim(), created: Date.now(), synced: false });
  save(); renderTeacher();
}
function addTeacherEvent(sid) {
  const type = $('eType').value, time = $('eTime').value, reason = $('eReason').value.trim();
  if (!time) { $('eErr').textContent = '시각을 넣어 주세요'; return; }
  if (!reason) { $('eErr').textContent = '사유를 적어 주세요'; return; }
  const t = time.length === 5 ? time + ':00' : time;
  ns().events.push(tEvent(sid, today(), type, t, reason)); save();
  document.activeElement?.blur(); renderTeacher();
}
function saveRoster() {
  const p = parseRoster($('rosterText').value);
  if (!p.out.length) { alert('읽은 학생이 없어요.'); return; }
  if (p.warn.length && !confirm('확인할 점이 있어요:\n' + p.warn.join('\n') + '\n\n그래도 저장할까요?')) return;
  const old = S.students.slice();
  S.students = p.out.map(n => {
    const m = old.find(o => o.name === n.name && o.dept === n.dept) || old.find(o => o.name === n.name);
    if (m) old.splice(old.indexOf(m), 1);
    return Object.assign({ id: m ? m.id : uid('s') }, n, m && m.pin ? { pin: m.pin, pinSet: m.pinSet } : {});
  });
  rosterDraft = null; save(); document.activeElement?.blur(); renderTeacher(); render();
}
function saveSettings() {
  const st = S.settings;
  const days = $('sDays').value.split(/[,\s]+/).map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
  if (!days.length) { alert('운영일을 2027-01-08 같은 모양으로 넣어 주세요.'); return; }
  st.days = days; st.start = $('sStart').value || st.start; st.end = $('sEnd').value || st.end; st.lateAfter = $('sLate').value || st.lateAfter;
  const p = $('sPass').value.trim(); st.passMin = p ? Math.max(0, parseInt(p, 10)) : null;
  st.title = $('sTitle').value.trim() || '한국사 보장지도';
  st.verify = $('sVerify').checked;
  const pin = $('sPin').value.trim();
  if (pin) { if (!/^\d{4,8}$/.test(pin)) { alert('PIN은 숫자 4~8자리예요.'); return; } st.pin = pin; }
  save(); document.activeElement?.blur(); renderTeacher(); renderTop();
  const m = $('setMsg'); if (m) m.textContent = '저장했어요';
}
async function saveSheet() {
  const paste = $('sPaste').value;
  if (paste.trim()) {
    const u = paste.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/);
    const k = paste.match(/비밀\s*열쇠\s*[:：]\s*([A-Za-z0-9]{12,})/) || paste.replace(u ? u[0] : '', '').match(/\b([A-Za-z0-9]{20,40})\b/);
    if (u) $('sUrl').value = u[0];
    if (k) $('sKey').value = k[1];
  }
  S.settings.sheetUrl = $('sUrl').value.trim(); S.settings.sheetKey = $('sKey').value.trim(); save();
  document.activeElement?.blur(); renderTeacher();
  if (!S.settings.sheetUrl) return;
  const m = () => $('sheetMsg');
  m().textContent = '연결 시험 중…';
  try { const r = await post({ action: 'ping' }); m().textContent = r.ok ? '연결됐어요. 기록을 보내기 시작합니다.' : '연결 실패: ' + (r.error || ''); if (r.ok) { S.sync.lastErr = ''; save(); syncNow(true); } }
  catch (err) { m().textContent = '연결 실패: ' + err.message; }
}
async function restoreFromSheet() {
  if (!S.settings.sheetUrl) { alert('먼저 시트 주소와 비밀 열쇠를 넣어 주세요.'); return; }
  if (!confirm('구글 시트의 명단·기록으로 이 태블릿의 실제 기록을 바꿉니다. 계속할까요?')) return;
  try {
    const r = await post({ action: 'restore' });
    if (!r.ok) throw new Error(r.error || '실패');
    if (r.state?.students) S.students = r.state.students;
    if (r.state?.days) S.real.days = r.state.days;
    if (r.state?.settings) { const keep = { pin: S.settings.pin, sheetUrl: S.settings.sheetUrl, sheetKey: S.settings.sheetKey }; Object.assign(S.settings, r.state.settings, keep); }
    S.real.events = (r.events || []).map(e => Object.assign(e, { synced: true }));
    save(); render(); alert(`복원했어요: 학생 ${S.students.length}명, 기록 ${S.real.events.length}건`);
  } catch (err) { alert('복원 실패: ' + err.message); }
}
function restoreFromFile(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const b = JSON.parse(r.result);
      if (!b.students || !b.real) throw new Error('백업 파일이 아니에요');
      if (!confirm(`백업(${b.savedAt || ''})으로 이 태블릿 기록을 바꿀까요? 학생 ${b.students.length}명, 기록 ${b.real.events.length}건`)) return;
      const keep = { pin: S.settings.pin, sheetUrl: S.settings.sheetUrl, sheetKey: S.settings.sheetKey };
      S = Object.assign(blank(), b); S.settings = Object.assign(blank().settings, b.settings, keep);
      save(); render(); alert('복원했어요.');
    } catch (err) { alert('복원 실패: ' + err.message); }
  };
  r.readAsText(file);
}

/* ---------- 인쇄 ---------- */
function printHTML(html) { $('print').innerHTML = html; window.print(); }
function printDay(d) {
  const src = isRealDay(d) ? S.real : S.practice, rows = dailyRows(d, src);
  const topic = src.days[d]?.topic || '';
  printHTML(`<h1>${esc(S.settings.title)} 출석부</h1><div class="sub">${dlabel(d)} ${isRealDay(d) ? dayNo(d) + '일차' : '(연습)'} · ${S.settings.start}~${S.settings.end} · 지도 내용: ${esc(topic)}</div>
  <table><tr><th>순</th><th>학과</th><th>반</th><th>번호</th><th>이름</th><th>입실</th><th>퇴실</th><th>인정(분)</th><th>상태</th><th>비고</th></tr>
  ${rows.slice(1).map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r[2])}</td><td>${r[3]}</td><td>${r[4]}</td><td>${esc(r[5])}</td><td>${hm(r[6])}</td><td>${hm(r[7])}</td><td>${r[9]}</td><td>${r[10]}</td><td style="font-size:8pt">${esc(r[11])}</td></tr>`).join('')}</table>
  <div class="sign"><span>지도 교사: ____________ (서명)</span></div>`);
}
function printTotal() {
  const days = S.settings.days, rows = S.students.map(s => [s, cumulative(s)]);
  printHTML(`<h1>${esc(S.settings.title)} 누적 이수 현황</h1><div class="sub">${dlabel(days[0])} ~ ${dlabel(days[days.length - 1])} · 매일 ${S.settings.start}~${S.settings.end} · 출력 ${today()} ${hm(tstr(now()))}${S.settings.passMin ? ' · 이수 기준 ' + hmm(S.settings.passMin) : ''}</div>
  <table><tr><th>학과</th><th>반</th><th>번호</th><th>이름</th>${days.map(d => `<th>${dshort(d)}</th>`).join('')}<th>합계</th><th>이수율</th><th>이수</th></tr>
  ${rows.map(([s, c]) => `<tr><td>${esc(s.dept)}</td><td>${s.cls}</td><td>${s.num}</td><td>${esc(s.name)}</td>${days.map(d => `<td>${c.per[d] == null ? '' : hmm(c.per[d])}</td>`).join('')}<td>${hmm(c.total)}</td><td>${c.rate == null ? '' : c.rate + '%'}</td><td>${c.passed == null ? '' : c.passed ? '이수' : '미이수'}</td></tr>`).join('')}</table>
  <div class="sign"><span>지도 교사: ____________ (서명)</span></div>`);
}

/* ---------- 구글 시트 동기화 (설계안 9-1) ---------- */
function pendingEvents() {
  const cut = Date.now() - UNDO_MS - 500;
  return [...S.real.events, ...S.practice.events].filter(e => !e.synced && e.created < cut);
}
async function post(body) {
  const res = await fetch(S.settings.sheetUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ key: S.settings.sheetKey }, body)) });
  if (!res.ok) throw new Error('응답 ' + res.status);
  return res.json();
}
const studentOf = id => S.students.find(s => s.id === id) || {};
const evRow = e => { const s = studentOf(e.sid); return Object.assign({}, e, { grade: s.grade, dept: s.dept, cls: s.cls, num: s.num, name: s.name }); };
let syncing = false, lastTables = 0;
async function syncNow(force) {
  if (syncing || !S.settings.sheetUrl || !S.settings.sheetKey || !navigator.onLine) return;
  const pend = pendingEvents();
  const tablesDue = S.sync.dirty || force || Date.now() - lastTables > 60000;
  if (!pend.length && !tablesDue) return;
  syncing = true;
  try {
    const realPend = pend.filter(e => S.real.events.includes(e)), pracPend = pend.filter(e => S.practice.events.includes(e));
    const r = await post({
      action: 'sync', practice: false, events: realPend.map(evRow),
      tables: { 지금: nowRows(), 일별: S.settings.days.filter(d => d <= today()).reduce((acc, d, i) => acc.concat(dailyRows(d).slice(i ? 1 : 0)), []), 누적: totalRows(), 명단: rosterRows() },
      state: { students: S.students, days: S.real.days, settings: Object.assign({}, S.settings, { pin: '', sheetKey: '', sheetUrl: '' }) }
    });
    if (!r.ok) throw new Error(r.error || '시트 오류');
    const okIds = new Set(r.ids || []);
    realPend.forEach(e => { if (okIds.has(e.id)) e.synced = true; });
    if (pracPend.length) {
      const r2 = await post({ action: 'sync', practice: true, events: pracPend.map(evRow) });
      if (r2.ok) { const ids = new Set(r2.ids || []); pracPend.forEach(e => { if (ids.has(e.id)) e.synced = true; }); }
    }
    S.sync.lastOk = Date.now(); S.sync.lastErr = ''; lastTables = Date.now();
    S.sync.dirty = false; localStorage.setItem(STORE, JSON.stringify(S));
  } catch (err) {
    S.sync.lastErr = navigator.onLine ? err.message : '인터넷 끊김';
  } finally { syncing = false; renderTop(); if ($('syncInfo')) $('syncInfo').innerHTML = syncInfo(); }
}

/* ---------- 시작 ---------- */
let wake = null;
async function keepAwake() { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); render(); } });
window.addEventListener('online', () => syncNow());
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

render(); keepAwake();
let lastMin = -1;
setInterval(() => {
  const m = now().getMinutes();
  if (m !== lastMin) { lastMin = m; render(); } else renderTop();
}, 1000);
setInterval(() => syncNow(), 5000);
