import * as L from './logic.js?v=1.0';
import * as DB from './store.js?v=1.0';
const { S, DEL, status } = DB;
const VERSION = '1.0';
const root = document.getElementById('app');
const now = () => Date.now();
const today = () => L.todayStr(now());
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => now().toString(36) + Math.random().toString(36).slice(2, 6);
const ui = { sel: null, editOrder: false, open: {}, msg: '', carry: null };
const COND = { work: '出勤', off: '休日', weekday: '平日', weekend: '土日', closed: '市場休み' };
const DIARY = { done: 'できたこと', bad: 'うまくいかなかったことと理由', change: '変えたいこと（あるときだけ）', memo: '自由メモ・そのほかにやったこと' };

const md = d => { const x = L.parse(d); return `${x.getMonth() + 1}月${x.getDate()}日`; };
const mdw = d => `${md(d)}（${L.WD[L.parse(d).getDay()]}）`;
const dayNum = d => L.parse(d).getDate();

/* ---------- 部品 ---------- */
const btn = (a, label, arg = '', cls = '', extra = '') => `<button type="button" class="${cls}" data-a="${a}" data-arg="${esc(arg)}" ${extra}>${label}</button>`;
// data-f="コレクション/ID/項目/..." を入力すると、その項目だけ保存する
const input = (path, value, attrs = '') => `<input data-f="${path}" data-key="${path}" value="${esc(value)}" ${attrs}>`;
const area = (path, value) => `<textarea data-f="${path}" data-key="${path}" rows="3">${esc(value)}</textarea>`;
const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
const check = (path, on, label, attrs = '') => `<label class="check"><input type="checkbox" data-f="${path}" data-key="${path}" ${on ? 'checked' : ''} ${attrs}><span>${label}</span></label>`;

function topGoal() { return L.sorted(S.goals)[0]; }
function weekBar(mon, note = false) {
  const t = L.weekTotals(S, mon, now()), short = L.weekShort(S, mon, now()), mk = L.makeupDay(S, mon, now());
  return `<div class="weekbar"><div class="row"><span>今週の合計</span><span><b>${L.hours(t.rec)}</b> ／ ${L.hours(t.plan)}時間</span></div>
  <div class="bar"><i style="width:${t.plan ? Math.min(100, t.rec / t.plan * 100) : 0}%"></i></div>
  ${note && short ? `<small>不足 ${L.dur(short)} ${mk ? `→ ${md(mk)}（${L.WD[L.parse(mk).getDay()]}・休日）で埋め合わせ` : '（今週の残りに休日がありません）'}</small>` : ''}</div>`;
}

/* ---------- 時間割の保存とタイマー ---------- */
// 画面の時間割を、その日の控えとして保存する（後でメニューを変えても過去は変わらない）
function ensurePlan(date) {
  const day = S.days[date] || {};
  const patch = {};
  if (!day.plan) { const p = L.snapshot(L.menuFor(S, date)); if (p) patch.plan = p; }
  if (Object.keys(patch).length) DB.set('days', date, patch);
}
function syncMakeup(date) {
  const day = S.days[date] || {};
  if (day.work !== 'off' || day.closedAt || date < today()) return;
  if (L.makeupDay(S, L.mondayOf(date), now()) !== date) return;
  if (day.prog?.makeup?.done || day.prog?.makeup?.ms || day.timer?.id === 'makeup') return;
  const m = L.weekShort(S, L.mondayOf(date), now(), date);
  if ((day.makeupMin || 0) !== m) DB.set('days', date, { makeupMin: m });
}
function timeline(date) {
  const day = S.days[date] || {};
  const list = L.itemsOf(S, date);
  if (day.makeupMin) list.push({ id: 'makeup', name: '不足の埋め合わせ（今週の続き）', min: day.makeupMin, extra: true });
  return list;
}
const breakMin = () => +S.settings.breakMin || 0;

function startItem(date, id, at = now()) {
  ensurePlan(date);
  DB.set('days', date, { timer: { id, phase: 'run', startedAt: at } });
  beepUnlock(); wake(true);
}
function pauseRun(date) {
  const day = S.days[date], t = day?.timer;
  if (t?.phase !== 'run') return;
  DB.set('days', date, { prog: { [t.id]: { ms: Math.round(L.elapsedMs(day, t.id, now())) } }, timer: { phase: 'paused', startedAt: 0 } });
}
function finishItem(date, id) {
  ensurePlan(date);
  const day = S.days[date] || {}, list = timeline(date);
  const it = list.find(i => i.id === id); if (!it) return;
  const ms = Math.round(Math.min(L.elapsedMs(day, id, now()), it.min * 60000 + (day.prog?.[id]?.extMs || 0)));
  const patch = { prog: { [id]: { done: true, ms } } };
  const next = list.find(i => i.id !== id && !day.prog?.[i.id]?.done);
  if (day.timer?.id === id) patch.timer = next ? { id: next.id, phase: breakMin() ? 'break' : 'run', startedAt: now() } : DEL;
  DB.set('days', date, patch);
}
// 休憩が終わったら次の行動を自動で始める
function tickTimers() {
  for (const [date, day] of Object.entries(S.days)) {
    const t = day.timer; if (!t) continue;
    if (t.phase === 'break' && now() >= t.startedAt + breakMin() * 60000) {
      DB.set('days', date, { timer: { phase: 'run', startedAt: t.startedAt + breakMin() * 60000 } });
      beep();
    } else if (t.phase === 'run') {
      const it = timeline(date).find(i => i.id === t.id); if (!it) continue;
      const left = it.min * 60000 + (day.prog?.[t.id]?.extMs || 0) - L.elapsedMs(day, t.id, now());
      const key = date + t.id + (day.prog?.[t.id]?.extMs || 0);
      if (left <= 0 && date >= L.addDays(today(), -1)) {
        if (ui.rang !== key) { ui.rang = key; beep(); navigator.vibrate?.([300, 150, 300]); }
        if (S.settings.onTimeUp === 'extend' && canExtend(date)) extend(date);
        else if (S.settings.onTimeUp === 'holiday') toHoliday(date, 15);
      }
    }
  }
}
const limitAt = date => L.atTime(date, S.settings.limit || '23:00');
const canExtend = date => now() + 60000 <= limitAt(date);
function extend(date) {
  const day = S.days[date], t = day.timer, it = timeline(date).find(i => i.id === t.id);
  const add = Math.min(5 * 60000, limitAt(date) - now()); if (add <= 0) return;
  const extMs = Math.round(Math.max(day.prog?.[t.id]?.extMs || 0, L.elapsedMs(day, t.id, now()) - it.min * 60000) + add);
  DB.set('days', date, { prog: { [t.id]: { extMs } } });
}
function toHoliday(date, carry) {
  const id = S.days[date]?.timer?.id; if (!id) return;
  if (id !== 'makeup' && carry) DB.set('days', date, { prog: { [id]: { carry } } });
  ui.carry = null; finishItem(date, id);
}

let actx, lock;
function beepUnlock() { try { actx = actx || new AudioContext(); actx.resume(); } catch {} }
function beep() {
  if (!actx) return;
  [0, .35, .7].forEach(d => {
    const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
    g.gain.setValueAtTime(.25, actx.currentTime + d); g.gain.exponentialRampToValueAtTime(.001, actx.currentTime + d + .28);
    o.start(actx.currentTime + d); o.stop(actx.currentTime + d + .3);
  });
}
async function wake(on) { try { if (on && !lock) { lock = await navigator.wakeLock?.request('screen'); lock?.addEventListener('release', () => lock = null); } } catch {} }

/* ---------- 今日（どの日もこの画面で開ける） ---------- */
const mmss = ms => { const s = Math.ceil(Math.abs(ms) / 1000); return `${L.pad(Math.floor(s / 60))}:${L.pad(s % 60)}`; };
function viewDay(date) {
  const day = S.days[date] || {}, isToday = date === today(), past = date < today();
  const t = L.parse(date), mon = L.mondayOf(date);
  const unclosed = L.unclosedDays(S, now()).filter(d => d !== date);
  const alert = unclosed.length ? `<div class="alert"><span><b>${mdw(unclosed[0])}が未締めです。</b><span class="pc">先に締めると、記録がつながります。</span>${unclosed.length > 1 ? `（ほか${unclosed.length - 1}日）` : ''}</span><a href="#day/${unclosed[0]}">${dayNum(unclosed[0])}日を締める</a></div>` : '';
  const closedMkt = L.isClosedDay(date, S.settings);
  const list = timeline(date), start = L.startOf(S, date), menu = L.menuFor(S, date);
  const brk = breakMin();
  const total = list.reduce((a, i) => a + (+i.min), 0), breaks = Math.max(0, list.length - 1) * brk;
  const head = `${alert}<div class="dayhead"><div>
    <h1>${mdw(date)} ${day.closedAt ? '<em class="stamp">締</em>' : ''}</h1>
    <p>${day.work ? (day.work === 'work' ? '出勤日' : '休日') : '勤務未入力'} ・ ${closedMkt ? '市場は休み' : '市場は開いている日'}${noticeText(date, start)}${list.length ? ` ・ <b><input class="timein" type="time" data-f="days/${date}/start" data-key="start" value="${start}"> 開始 ／ ${total}分＋休憩${breaks}分</b>` : ''}</p>
    </div>${weekBar(mon, true)}</div>`;
  const workPick = `<div class="card pick"><h2>この日はどちらですか？</h2><div class="row gap">${btn('work', '出勤', date + ',work', day.work === 'work' ? 'on big' : 'big')}${btn('work', '休日', date + ',off', day.work === 'off' ? 'on big' : 'big')}</div></div>`;
  if (!day.work && !day.typeId) return head + workPick + diaryCards(date) + rulesCard() + closeCard(date);

  const running = day.timer;
  const cur = list.find(i => i.id === running?.id) || list.find(i => !day.prog?.[i.id]?.done);
  const doneN = list.filter(i => day.prog?.[i.id]?.done).length;
  // 時刻の列：始める前は開始時刻から、始めた後は今から
  const base = L.atTime(date, start);
  const started = isToday && (doneN || running || now() > base);
  let cursor = started ? now() : base;
  const rows = [];
  list.forEach((i, n) => {
    const p = day.prog?.[i.id] || {};
    const left = i.min * 60000 + (p.extMs || 0) - L.elapsedMs(day, i.id, now());
    let at = '';
    if (!p.done) {
      if (running?.phase === 'break' && running.id === i.id) cursor = running.startedAt + brk * 60000;
      at = running?.phase === 'run' && running.id === i.id ? '実行中' : L.clock(cursor);
      cursor += Math.max(0, started ? left : i.min * 60000);
    }
    rows.push(`<li data-key="i${i.id}" class="${running?.id === i.id ? 'cur' : ''} ${p.done ? 'done' : ''}">
      <input type="checkbox" data-a="toggle" data-arg="${date},${i.id}" data-key="c${i.id}" ${p.done ? 'checked' : ''} aria-label="完了">
      <span class="at">${at || '済'}</span><span class="nm">${esc(i.name)}${p.carry ? `<small>続き${p.carry}分は休日へ</small>` : ''}</span>
      ${ui.editOrder && !i.extra && i.id !== 'floor' ? `<span class="ud">${btn('move', '↑', `${date},${i.id},-1`)}${btn('move', '↓', `${date},${i.id},1`)}</span>` : `<span class="mn">${i.min}分</span>`}</li>`);
    if (n < list.length - 1 && brk) {
      const bAt = !p.done ? L.clock(cursor) : '';
      if (!p.done) cursor += brk * 60000;
      rows.push(`<li data-key="b${i.id}" class="brk"><span class="at">${bAt}</span><span class="nm">休憩</span><span class="mn">${brk}分</span></li>`);
    }
  });
  const endAt = list.every(i => day.prog?.[i.id]?.done) ? null : cursor;

  let timer = '';
  if (cur && isToday && !day.closedAt) {
    const p = day.prog?.[cur.id] || {};
    const left = cur.min * 60000 + (p.extMs || 0) - L.elapsedMs(day, cur.id, now());
    const isBreak = running?.phase === 'break';
    const over = running?.phase === 'run' && left <= 0;
    const breakLeft = isBreak ? running.startedAt + brk * 60000 - now() : 0;
    const buttons = isBreak ? btn('skip', 'すぐ始める', date, 'solid')
      : running?.phase === 'run' ? btn('next', '終わって次へ', date, 'solid')
      : btn('start', running?.phase === 'paused' ? '再開する' : 'はじめる', `${date},${cur.id}`, 'solid') + btn('finish', '終わって次へ', `${date},${cur.id}`, 'line');
    const overBox = over ? `<div class="over"><b>時間になりました</b><div class="row gap wrap">
        ${canExtend(date) ? btn('extend', '5分のばす', date, 'solid') : `<span>延長は${S.settings.limit}までです</span>`}
        ${ui.carry === null ? btn('carry', '続きは休日に回す', '', 'line') : `<span class="stepper">${btn('carrystep', '▼', -5)}<b>${ui.carry}分</b>${btn('carrystep', '▲', 5)}</span>${btn('carryok', '回して次へ', date, 'line')}`}
        ${btn('next', '終わって次へ', date, 'line')}</div></div>` : '';
    timer = `<section class="timer ${over ? 'is-over' : ''}" data-key="timer">
      <div class="tname">${isBreak ? `休憩（次：${esc(cur.name)}）` : esc(cur.name)}</div>
      <div class="row wrap"><div class="digits">${isBreak ? mmss(breakLeft) : (over ? '+' : '') + mmss(running ? left : cur.min * 60000 + (p.extMs || 0) - (p.ms || 0))}</div><div class="row gap">${over ? '' : buttons}</div></div>
      ${overBox}
      <div class="row sub"><span>${endAt ? `終了予定 <b>${L.clock(endAt)}</b>${day.work === 'work' ? ` ・ 延長は${S.settings.limit}まで` : ''}` : ''}</span>${running?.phase === 'run' ? btn('pause', 'いったん止める', date, 'link') : ''}</div></section>`;
  } else if (isToday && list.length && !cur) timer = `<section class="timer" data-key="timer"><div class="tname">今日の時間割はすべて完了です</div></section>`;

  const fresh = L.snapshot(menu);
  const stale = isToday && day.plan && fresh && !doneN && !running && JSON.stringify(sig(fresh)) !== JSON.stringify(sig(day.plan));
  const floorItems = fresh ? L.sorted((day.plan || fresh).items).filter(i => i.floor) : [];
  const floorMin = floorItems.length ? floorItems.reduce((a, i) => a + i.min, 0) : (day.plan || fresh)?.floorMin;
  const table = `<section class="card" data-key="table">
    <div class="row"><h2>${isToday ? '今日' : 'この日'}の時間割 <small>${doneN} ／ ${list.length} 完了</small></h2>${btn('order', ui.editOrder ? '順番の変更を終える' : '順番を変える', '', 'ghost')}</div>
    <div class="floor">${check(`days/${date}/floor`, day.floor, `<b>${isToday ? '今日' : 'この日'}は最低ラインにする</b>（${floorMin}分・これだけで合格）`)}</div>
    <ul class="plan">${rows.join('')}</ul>
    ${stale ? `<p class="note">行動の設定が、この日の控えと違います。${btn('refresh', 'この日にも反映する', date, 'link')}</p>` : ''}
    <div class="row wrap foot"><span class="stepper">休憩の長さ ${btn('brk', '▼', -1)}<b>${brk}分</b>${btn('brk', '▲', 1)}</span><a href="#goals">行動や時間を変える</a></div>
    <div class="row wrap foot"><span>勤務 ${btn('work', '出勤', date + ',work', day.work === 'work' ? 'on' : '')}${btn('work', '休日', date + ',off', day.work === 'off' ? 'on' : '')}</span>
    <label>日の種類 <select data-a="type" data-arg="${date}" data-key="type"><option value="">自動（${esc(menu?.name || '')}）</option>${L.sorted(S.menus).map(m => `<option value="${m.id}" ${day.typeId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label></div>
  </section>`;
  return head + `<div class="cols"><div>${timer}${table}</div><div>${diaryCards(date)}</div></div>` + rulesCard() + closeCard(date);
}
const sig = p => [p.typeId, L.sorted(p.items).map(i => i.id + i.name + i.min + !!i.floor).sort()];
function noticeText(date, start) {
  if (S.days[date]?.work !== 'work') return '';
  const n = L.sorted(S.settings.notices).filter(n => n.on);
  return n.map(x => ` ・ ${L.hm(L.toMin(start) - x.before)} スマホに合図`).slice(0, 2).join('');
}
function diaryCards(date) {
  const day = S.days[date] || {}, sub = day.sub || {}, show = S.settings.diary || {};
  const subDone = sub.stock && sub.reason, fold = k => ui.open[k] ? 'open' : '';
  const p = `days/${date}`;
  return `<section class="card" data-key="forms">
    ${btn('fold', `<span>提出物</span><span>${subDone ? '記入済み' : 'まだ'}</span>`, 'sub', 'foldbtn')}
    <div class="foldbody ${fold('sub')}"><h2>${date === today() ? '今日' : 'この日'}の提出物</h2>
      <div class="two">${field('気になった銘柄', input(p + '/sub/stock', sub.stock, 'placeholder="コードか名前"'))}${field('気になった理由を1行', input(p + '/sub/reason', sub.reason, 'placeholder="例：決算後も下がらず高値を保っている"'))}</div>
      ${field('いまの株価（1か月後の答え合わせ用）', input(p + '/sub/price', sub.price, 'inputmode="decimal" placeholder="例：1,250"'))}</div>
    ${btn('fold', `<span>短い日記</span><span>${L.hasDiary(day) ? '記入済み' : 'まだ'}</span>`, 'diary', 'foldbtn')}
    <div class="foldbody ${fold('diary')}"><h2>短い日記</h2>
      ${Object.entries(DIARY).filter(([k]) => show[k] !== false).map(([k, l]) => field(l, k === 'memo' ? area(`${p}/diary/${k}`, day.diary?.[k]) : input(`${p}/diary/${k}`, day.diary?.[k]))).join('')}</div>
  </section>`;
}
function rulesCard() {
  const r = L.sorted(S.rules);
  return r.length ? `<section class="card rules"><h2>もしものとき</h2>${r.map(x => `<span><b>${esc(x.if)}${/[らばと]$/.test(x.if || '') ? '' : 'なら'}</b> → ${esc(x.then)}</span>`).join('')}</section>` : '';
}
function closeCard(date) {
  const day = S.days[date] || {}, miss = L.missingToClose(day), future = date > today();
  const word = date === today() ? '今日' : 'この日';
  return `<section class="card close" data-key="close"><div><h2>${word}を締める</h2>
    <p>${day.closedAt ? `締め済みです。内容は後からでも書き直せます。 ${btn('unclose', '締めを取り消す', date, 'link')}` : future ? '先の日は、当日になると締められます。' : miss.length ? `あと必要なもの：${miss.join('、')}` : '締められます。'}</p>
    ${check(`days/${date}/busy`, day.busy, '予定があってできなかった（これだけで締められます）')}</div>
    ${btn('close', day.closedAt ? '締め済み' : `${word}を締める`, date, 'closebtn', day.closedAt || future || miss.length ? 'disabled' : '')}</section>`;
}

/* ---------- 週 ---------- */
function viewWeek(mon) {
  const days = L.weekDays(mon), wk = S.weeks[mon] || {}, g = topGoal(), mk = L.makeupDay(S, mon, now()), short = L.weekShort(S, mon, now());
  const t = L.weekTotals(S, mon, now());
  const cards = days.map(d => {
    const day = S.days[d] || {}, past = d < today(), un = past && !day.closedAt && d >= S.settings.startDate;
    const plan = L.plannedMin(S, d), rec = L.recordedMin(S, d, now());
    const info = !day.work ? '' : day.busy ? '予定あり' : d === today() && !day.closedAt ? `今日・${L.dur(plan)}` : past || day.closedAt ? L.dur(rec) + (un ? '・未締め' : '') : (L.isClosedDay(d, S.settings) ? '市場休み・' : '') + L.dur(plan) + (d === mk && short ? `＋不足${L.dur(short)}` : '');
    return `<a href="#day/${d}" class="dcard ${day.work === 'work' ? 'w' : ''} ${d === today() ? 'today' : ''} ${un ? 'un' : ''}"><b>${dayNum(d)}（${L.WD[L.parse(d).getDay()]}）</b>${day.closedAt ? '<em class="stamp">締</em>' : ''}<span>${day.work ? (day.work === 'work' ? '出勤' : '休日') : (un ? '勤務未入力・未締め' : '勤務未入力')}</span><small>${info}</small></a>`;
  }).join('');
  const items = L.sorted(wk.items);
  const prev = L.weekDays(L.addDays(mon, -28)).filter(d => S.days[d]?.sub?.stock);
  const checks = prev.map(d => {
    const sub = S.days[d].sub, r = S.reviews[d] || {}, num = v => parseFloat(String(v ?? '').replace(/[,，円\s]/g, '').replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)));
    const a = num(sub.price), b = num(r.now), rate = a > 0 && b > 0 ? (b / a - 1) * 100 : null;
    return `<div class="review" data-key="r${d}"><b>${esc(sub.stock)}</b>（${md(d)}）<div>理由：${esc(sub.reason)}</div>
      <div class="row start gap">当時 ${sub.price ? esc(sub.price) + '円' : '未記入'}　いま ${input(`reviews/${d}/now`, r.now, 'class="short" inputmode="decimal"')} 円 ${rate === null ? '' : `<b class="${rate >= 0 ? 'up' : 'down'}">${rate >= 0 ? '+' : ''}${rate.toFixed(1)}%</b>`}</div>
      <div class="row start gap">${['理由どおり', '理由が違った', 'まだ不明'].map(v => btn('verdict', v, `${d},${v}`, r.verdict === v ? 'on' : 'ghost')).join('')}</div></div>`;
  }).join('');
  const subs = days.filter(d => S.days[d]?.sub?.stock).map(d => `<li><span>${dayNum(d)}日</span><b>${esc(S.days[d].sub.stock)}</b><span>${esc(S.days[d].sub.reason)}</span></li>`).join('');
  const carries = days.map(d => [d, Math.round(L.shortOf(S, d, now()))]).filter(x => x[1]).map(([d, m]) => `${dayNum(d)}日の不足 ${L.dur(m)}`).join(' ・ ');
  const rv = wk.review || {}, ok = rv.done?.trim() && rv.next?.trim();
  const rday = days.find(d => L.parse(d).getDay() === +S.settings.reviewDay);
  const p = `weeks/${mon}`;
  return `<div class="dayhead"><div class="row gap start">${btn('go', '‹', `week/${L.addDays(mon, -7)}`, 'ghost')}<h1>${md(mon)}〜${L.parse(days[6]).getMonth() === L.parse(mon).getMonth() ? dayNum(days[6]) + '日' : md(days[6])}</h1>${btn('go', '›', `week/${L.addDays(mon, 7)}`, 'ghost')}</div>${weekBar(mon)}</div>
    <section class="hero">${g ? `<span>今週の目標（最優先「${esc(g.name)}」のため）</span>${input(`${p}/goals/${g.id}`, wk.goals?.[g.id], 'placeholder="今週の目標を1つ"')}` : '<a href="#goals">先に目標を追加してください</a>'}</section>
    <div class="week">${cards}</div>
    ${t.floors ? `<p class="note">今週、最低ラインにした日：${t.floors}日</p>` : ''}
    <div class="cols"><div>
      <section class="card"><div class="row"><h2>今週の成果物</h2><span>${items.filter(i => i.done).length} ／ ${items.length} 完成</span></div>${deliverables(p, items, 'weeks,' + mon)}</section>
      <section class="card"><h2>1か月後の答え合わせ</h2><small>4週間前に選んだ銘柄が自動で出ます</small>${checks || '<p class="note">4週間前の提出物はまだありません。</p>'}</section>
      <section class="card"><h2>今週たまった提出物</h2><ul class="subs">${subs || '<li>まだありません。</li>'}</ul></section>
    </div><div><section class="card"><h2>週の振り返り</h2><small>${mdw(rday)}に書きます</small>
      ${field('今週できたこと', input(p + '/review/done', rv.done))}${field('うまくいかなかったことと理由', input(p + '/review/bad', rv.bad))}${field('来週変えること（1つだけ）', input(p + '/review/change', rv.change))}${field('来週の目標', input(p + '/review/next', rv.next))}
      ${carries ? `<div class="box"><b>休日に回した続き・不足</b><br>${carries}${short ? ` → ${mk ? dayNum(mk) + '日に' : ''}残り${L.dur(short)}` : ' → 埋め合わせ済み'}</div>` : ''}
      <p>${wk.closedAt ? '今週は締め済みです。書き直せます。' : '「できたこと」と「来週の目標」を書くと締められます。'}</p>
      ${btn('closeweek', wk.closedAt ? '来週の目標を反映し直す' : '今週を締める', mon, 'closebtn wide', ok ? '' : 'disabled')}</section></div></div>`;
}
function deliverables(path, items, arg) {
  return `<ul class="deliv">${items.map(i => `<li data-key="d${i.id}"><input type="checkbox" data-f="${path}/items/${i.id}/done" data-key="ck${i.id}" ${i.done ? 'checked' : ''} aria-label="完成">
    ${input(`${path}/items/${i.id}/name`, i.name, `class="name ${i.done ? 'struck' : ''}" placeholder="例：決算メモ 1社目"`)}
    ${input(`${path}/items/${i.id}/link`, i.link, 'class="url" placeholder="まとめたページのリンク"')}
    ${/^https?:\/\//.test(i.link || '') ? `<a href="${esc(i.link)}" target="_blank" rel="noopener">開く</a>` : ''}${btn('deldeliv', '削除', `${arg},${i.id}`, 'link')}</li>`).join('')}</ul>${btn('adddeliv', '＋ 成果物を追加', arg, 'add')}`;
}

/* ---------- カレンダー ---------- */
function viewCal(ym) {
  const first = ym + '-01', f = L.parse(first), n = new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate();
  const all = Array.from({ length: n }, (_, i) => L.addDays(first, i));
  const sel = ui.sel && ui.sel.startsWith(ym) ? ui.sel : today().startsWith(ym) ? today() : first;
  const counted = all.filter(d => d >= S.settings.startDate && (d < today() || S.days[d]?.closedAt));
  const closed = counted.filter(d => S.days[d]?.closedAt).length;
  const cells = '<i></i>'.repeat((f.getDay() + 6) % 7) + all.map(d => {
    const day = S.days[d] || {}, un = d < today() && d >= S.settings.startDate && !day.closedAt, mk = L.isClosedDay(d, S.settings);
    const info = day.busy ? '予定あり' : day.work && (day.closedAt || d < today()) ? L.dur(L.recordedMin(S, d, now())) : mk ? '市場休み' : day.work ? L.dur(L.plannedMin(S, d)) : '';
    return `<button type="button" data-a="sel" data-arg="${d}" data-key="${d}" class="cell ${day.work === 'work' ? 'w' : ''} ${d === today() ? 'today' : ''} ${d === sel ? 'sel' : ''} ${un ? 'un' : ''}"><b>${dayNum(d)}</b>${day.closedAt ? '<em class="stamp">締</em>' : un ? '<em class="tag">未締め</em>' : ''}<span>${day.work ? (day.work === 'work' ? '出勤' : '休日') : '<span class="pc">勤務</span>未入力'}</span><small>${info}</small></button>`;
  }).join('');
  const day = S.days[sel] || {}, items = timeline(sel);
  const diary = Object.entries(DIARY).filter(([k]) => day.diary?.[k]).map(([, l], i) => l);
  const diaryText = Object.keys(DIARY).map(k => day.diary?.[k]).filter(Boolean).map(esc).join('<br>');
  const month = S.months[ym] || {}, mitems = L.sorted(month.items), mon = L.mondayOf(sel);
  const shift = k => { const x = new Date(f.getFullYear(), f.getMonth() + k, 1); return `cal/${x.getFullYear()}-${L.pad(x.getMonth() + 1)}`; };
  return `<div class="dayhead"><div class="row gap start">${btn('go', '‹', shift(-1), 'ghost')}<h1>${f.getFullYear()}年${f.getMonth() + 1}月</h1>${btn('go', '›', shift(1), 'ghost')}</div>
    <span>${counted.length}日のうち <b>${closed}日</b> 締め済み ・ 未締め <b class="red">${counted.length - closed}日</b></span></div>
    <div class="calwrap"><section class="card cal">${[...'月火水木金土日'].map(w => `<em>${w}</em>`).join('')}${cells}</section>
    <section class="card side"><h2>${mdw(sel)}</h2><p>${day.work ? (day.work === 'work' ? '出勤日' : '休日') : '勤務未入力'} ・ ${L.isClosedDay(sel, S.settings) ? '市場は休み' : '市場は開いている日'}</p>
      <div class="row start gap">${btn('work', '出勤', sel + ',work', day.work === 'work' ? 'on' : 'ghost')}${btn('work', '休日', sel + ',off', day.work === 'off' ? 'on' : 'ghost')}</div>
      ${items.length ? `<p><b>記録 ${L.dur(L.recordedMin(S, sel, now()) + L.makeupRecorded(S, sel, now()))} ／ 予定 ${L.dur(L.plannedMin(S, sel))}</b></p><ul class="mini">${items.map(i => `<li><span>${day.prog?.[i.id]?.done ? '✓ ' : ''}${esc(i.name)}</span><span>${i.min}分</span></li>`).join('')}</ul>` : ''}
      ${diaryText ? `<div class="box"><b>日記</b><br>${diaryText}</div>` : ''}
      ${day.sub?.stock ? `<div class="box"><b>提出物</b><br>${esc(day.sub.stock)}　${esc(day.sub.reason)}</div>` : ''}
      ${btn('go', !day.closedAt && sel <= today() ? 'この日を締める' : 'この日を開く', `day/${sel}`, 'closebtn wide ' + (!day.closedAt && sel <= today() ? 'red' : ''))}</section></div>
    <section class="card"><div class="row"><h2>${f.getMonth() + 1}月の成果物</h2><span>${mitems.filter(i => i.done).length} ／ ${mitems.length} 完成</span></div>${deliverables('months/' + ym, mitems, 'months,' + ym)}</section>
    <p><a href="#week/${mon}">${md(mon)}からの週のページを開く</a></p>`;
}

/* ---------- 目標と行動 ---------- */
function viewGoals() {
  const goals = L.sorted(S.goals), g = goals[0], st = S.settings;
  const y = today() < '2027-01-01' ? '2027' : today().slice(0, 4), ym = today() < '2027-01-01' ? '2027-01' : today().slice(0, 7);
  const mon = L.mondayOf(today() < '2027-01-01' ? '2027-01-01' : today());
  const hero = g ? `<section class="hero goalhero"><div><span>最優先の目標 ・ ${esc(g.due)}</span><strong>${esc(g.name)}</strong></div>
    <div><span>${y}年の目標</span><b>${esc(g.year?.[y]) || '未記入'}</b></div><div><span>${+ym.slice(5)}月の目標</span><b>${esc(g.month?.[ym]) || '未記入'}</b></div>
    <div><span>今週の目標</span><a href="#week/${mon}">${esc(S.weeks[mon]?.goals?.[g.id]) || '未記入'}</a></div></section>` : '';
  const rows = goals.map((x, i) => `<div class="goal" data-key="g${x.id}"><div class="grow"><b class="num">${i + 1}</b>
      ${input(`goals/${x.id}/name`, x.name, 'class="name" placeholder="目標の名前"')}${input(`goals/${x.id}/due`, x.due, 'class="due" placeholder="期限"')}
      ${btn('gmove', '↑', `${x.id},-1`, 'ghost')}${btn('gmove', '↓', `${x.id},1`, 'ghost')}${btn('gdel', '削除', x.id, 'link')}</div>
    ${i > 2 ? '<small class="wait">待機中</small>' : ''}${btn('fold', (ui.open[x.id] ? '▲' : '▼') + ' 年・月・週の目標', x.id, 'link')}
    ${ui.open[x.id] ? `<div class="three">${field(y + '年', input(`goals/${x.id}/year/${y}`, x.year?.[y]))}${field(+ym.slice(5) + '月', input(`goals/${x.id}/month/${ym}`, x.month?.[ym]))}${field(md(mon) + 'の週', input(`weeks/${mon}/goals/${x.id}`, S.weeks[mon]?.goals?.[x.id]))}</div>` : ''}</div>`).join('');
  const menus = L.sorted(S.menus).map(m => {
    const items = L.sorted(m.items), total = items.reduce((a, i) => a + (+i.min), 0);
    return `<section class="card menu" data-key="m${m.id}"><div class="row">${input(`menus/${m.id}/name`, m.name, 'class="name"')}<b class="total">${total}分</b></div>
      <small>使う日（選んだ条件がすべて合う日）</small><div class="chips">${Object.entries(COND).map(([k, l]) => btn('cond', l, `${m.id},${k}`, m.conds?.[k] ? 'on' : 'ghost')).join('')}</div>
      <label class="small">開始時刻（空欄なら共通）<input type="time" data-f="menus/${m.id}/start" data-key="ms${m.id}" value="${esc(m.start)}"></label>
      ${items.map(it => `<div class="act" data-key="a${it.id}">${input(`menus/${m.id}/items/${it.id}/name`, it.name, 'class="name" placeholder="行動の名前"')}
        <div class="row">${btn('imove', '↑', `${m.id},${it.id},-1`, 'ghost')}${btn('imove', '↓', `${m.id},${it.id},1`, 'ghost')}<span class="stepper">${btn('imin', '−', `${m.id},${it.id},-5`)}<input class="minin" type="number" min="1" max="600" data-f="menus/${m.id}/items/${it.id}/min" data-key="mn${m.id}${it.id}" value="${it.min}">分${btn('imin', '＋', `${m.id},${it.id},5`)}</span>${btn('idel', '削除', `${m.id},${it.id}`, 'link')}</div>
        <div class="row"><select data-f="menus/${m.id}/items/${it.id}/goalId" data-key="gs${m.id}${it.id}"><option value="">目標なし</option>${goals.map((x, i) => `<option value="${x.id}" ${it.goalId === x.id ? 'selected' : ''}>目標${i + 1}：${esc(x.name)}</option>`).join('')}</select>${check(`menus/${m.id}/items/${it.id}/floor`, it.floor, '最低ライン')}</div></div>`).join('')}
      ${items.some(i => i.floor) ? '' : `<div class="box"><small>最低ラインにした日の行動</small><div class="row gap">${input(`menus/${m.id}/floorName`, m.floorName ?? '決算を15分読む', 'class="name"')}<input class="minin" type="number" min="1" data-f="menus/${m.id}/floorMin" data-key="fm${m.id}" value="${m.floorMin || 15}">分</div></div>`}
      ${btn('iadd', '＋ 行動を追加', m.id, 'add')}${m.id === 'off' ? '' : btn('mdel', 'この種類を削除', m.id, 'link')}</section>`;
  }).join('');
  const notices = L.sorted(st.notices).map(n => `<div class="notice" data-key="n${n.id}">${check(`settings/main/notices/${n.id}/on`, n.on, `<b>${L.hm(L.toMin(st.workStart) - n.before)}</b>`)}
    <span class="stepper">${btn('nstep', '▼', `${n.id},-1`)}<b>${n.before}分前</b>${btn('nstep', '▲', `${n.id},1`)}</span>${input(`settings/main/notices/${n.id}/text`, n.text, 'class="name"')}${btn('ndel', '削除', n.id, 'link')}</div>`).join('');
  const rules = L.sorted(S.rules).map(r => `<div class="notice" data-key="u${r.id}">もし ${input(`rules/${r.id}/if`, r.if, 'class="name"')} なら ${input(`rules/${r.id}/then`, r.then, 'class="name"')}${btn('rdel', '削除', r.id, 'link')}</div>`).join('');
  const sel = (key, value, opts) => `<select data-f="settings/main/${key}" data-key="${key}">${opts.map(([v, l]) => `<option value="${v}" ${String(value) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const limits = ['21:30', '22:00', '22:30', '23:00', '23:30', '23:59']; if (!limits.includes(st.limit)) limits.push(st.limit);
  const changes = Object.values(S.changes).sort((a, b) => b.at - a.at).slice(0, 50).map(c => `<li><b>${md(c.date)}</b><span>${esc(c.text)} 理由：${esc(c.reason)}</span></li>`).join('');
  const holidays = Object.keys(st.holidays || {}).filter(d => d >= today().slice(0, 4)).sort();
  return `${hero}<section class="card"><h2>目標と優先順位</h2><small>一番上が最優先です。力を入れるのは上の3つまでで、4つ目からは待機になります。</small>${rows}${btn('gadd', '＋ 目標を追加', '', 'add')}</section>
    <div class="dayhead"><div><h2>毎日の行動</h2><small>日の種類は自由に増やせます。重なる日は、後ろにある種類を使います。変更は翌日から反映されます。</small></div>
      <div class="row gap"><label>出勤日の開始 ${`<input type="time" data-f="settings/main/workStart" data-key="ws" value="${st.workStart}">`}</label><label>休日の開始 <input type="time" data-f="settings/main/offStart" data-key="os" value="${st.offStart}"></label></div></div>
    <div class="menus">${menus}</div>${btn('madd', '＋ 日の種類を追加', '', 'add')}
    <section class="card"><h2>スマホへの通知</h2><small>開始時刻を変えると、通知の時刻も一緒に動きます。今の版では、実際の通知はGoogleカレンダー側の予定で鳴ります。時刻を変えたときは、Googleカレンダーの予定も直してください。</small>${notices}${btn('nadd', '＋ 通知を追加', '', 'add')}</section>
    <section class="card"><h2>もしものときの決めごと</h2><small>先に決めておくと、その場で迷いません。「今日」のページにも表示されます。</small>${rules}${btn('radd', '＋ 決めごとを追加', '', 'add')}</section>
    <section class="card"><h2>カスタマイズ</h2><div class="custom"><div><b>日記に出す項目</b>${Object.entries(DIARY).map(([k, l]) => check(`settings/main/diary/${k}`, st.diary?.[k] !== false, l.replace(/（.*/, '').replace('・そのほかにやったこと', ''))).join('')}</div>
      <div><label>延長できるのは何時まで ${sel('limit', st.limit, limits.map(v => [v, v]))}</label><span class="stepper">行動のあいだの休憩 ${btn('brk', '▼', -1)}<b>${st.breakMin}分</b>${btn('brk', '▲', 1)}</span>
      <label>時間になったとき ${sel('onTimeUp', st.onTimeUp, [['ask', '毎回えらぶ'], ['extend', '自動で5分のばす'], ['holiday', '自動で休日に回す（15分）']])}</label>
      <label>週の振り返りをする日 ${sel('reviewDay', st.reviewDay, [...L.WD].map((w, i) => [i, w + '曜日']))}</label></div></div></section>
    <section class="card"><h2>変更の記録</h2><ul class="subs">${changes || '<li>まだありません。</li>'}</ul></section>
    <section class="card"><h2>市場の休業日</h2><small>土日と12月31日〜1月3日は自動で休みになります。下は祝日などの一覧です。2028年分からは、日本取引所グループの公式一覧を見て追加してください。</small>
      <div class="chips">${holidays.map(d => btn('hdel', `${d.replaceAll('-', '/')} ×`, d, 'ghost')).join('')}</div><div class="row gap start"><input type="date" id="hdate" data-key="hdate">${btn('hadd', '休業日を追加', '', 'ghost')}</div></section>
    <section class="card"><h2>データの控え</h2><p>すべての記録を1つのファイルに書き出します。</p>${btn('backup', 'バックアップを書き出す', '', 'ghost')}　${btn('logout', 'ログアウト', '', 'link')}<p class="note">${esc(status.user?.email)}</p></section>`;
}

/* ---------- 変更の記録（理由を1行） ---------- */
const PEND = 'pendingChanges';
let pending = []; try { pending = JSON.parse(localStorage.getItem(PEND)) || []; } catch {}
const savePend = () => { try { localStorage.setItem(PEND, JSON.stringify(pending)); } catch {} };
function note(key, text) { pending = pending.filter(p => p.key !== key); pending.push({ key, text }); savePend(); }
// 行動や時間を変える前に、今日までの時間割を控える（反映は翌日から）
function freeze() {
  if (!S.settings.startDate) return;
  for (let d = S.settings.startDate; d <= today(); d = L.addDays(d, 1)) if (S.days[d]?.work || S.days[d]?.typeId) ensurePlan(d);
}
const reasonBar = () => pending.length ? `<div class="reason" data-key="reason"><div><b>行動や時間を変えました。</b> ${pending.map(p => esc(p.text)).join('／')}</div><div class="row gap"><input id="reason" data-key="reasonin" placeholder="変えた理由を1行">${btn('reason', '記録する', '', 'solid')}</div></div>` : '';

/* ---------- 画面の組み立て ---------- */
function route() {
  const [page, arg] = location.hash.slice(1).split('/');
  if (page === 'week') return ['week', arg || L.mondayOf(today())];
  if (page === 'cal') return ['cal', arg || today().slice(0, 7)];
  if (page === 'goals') return ['goals'];
  return ['day', arg || today()];
}
function screen() {
  if (typeof firebaseConfig === 'undefined' || firebaseConfig.apiKey === 'ここに貼る') return `<div class="center card"><h2>あと少しで使えます</h2><p>Firebaseの設定がまだ入っていません。手順にそって <b>firebase-config.js</b> を書き換えてください。</p></div>`;
  if (status.error === 'permission-denied') return rulesHelp();
  if (status.error) return `<div class="center card"><h2>読み込めませんでした</h2><p>通信を確かめて、ページを開き直してください。</p><p class="note">${esc(status.error)}</p>${status.user ? btn('logout', 'ログアウト', '', 'link') : ''}</div>`;
  if (!status.booted) return '<p class="center">読み込み中…</p>';
  if (!status.user) return `<div class="center card"><h1>毎日を締める</h1><p>自分のGoogleアカウントで入ります。</p>${btn('login', 'Googleでログイン', '', 'closebtn')}<p class="note">${esc(ui.msg)}</p></div>`;
  if (!status.ready) return '<p class="center">記録を読み込み中…</p>';
  const [page, arg] = route();
  const tabs = [['day', '今日', '今日'], ['week', '週', '週'], ['cal', 'カレンダー', 'カレンダー'], ['goals', '目標と行動', '目標']];
  const save = status.saveError ? `保存できませんでした（${esc(status.saveError)}）` : !navigator.onLine ? '通信なし：この端末に保管中' : status.pending ? '保存中…' : '保存できています';
  const body = page === 'week' ? viewWeek(arg) : page === 'cal' ? viewCal(arg) : page === 'goals' ? viewGoals() : viewDay(arg);
  return `<header><a class="brand" href="#">2027 毎日を締める</a><nav>${tabs.map(([p, l, s]) => `<a href="#${p === 'day' ? '' : p}" class="${p === page ? 'on' : ''}"><span class="pc">${l}</span><span class="sp">${s}</span></a>`).join('')}</nav></header>
    <main>${body}<footer><span class="${status.saveError ? 'red' : ''}">${save}</span><span>バージョン ${VERSION}</span></footer></main>${reasonBar()}`;
}
function rulesText() {
  return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null
        && request.auth.uid == userId
        && request.auth.uid == '${status.user?.uid || ''}';
    }
  }
}`;
}
function rulesHelp() {
  return `<div class="center card wideCard"><h2>最後の設定：自分だけが使えるようにします</h2><p>下の文をコピーして、Firebaseの「Firestore」→「ルール」の中身と丸ごと置き換え、「公開」を押してください。そのあと、このページを開き直します。</p>
    <pre>${esc(rulesText())}</pre>${btn('copy', 'この文をコピー', '', 'closebtn')} <p class="note">${esc(ui.msg)}</p>
    <p class="note">ログイン中：${esc(status.user?.email)}　ルールを入れた後もこの画面が出る場合は、別のアカウントで入っています。</p>${btn('logout', 'ログアウト', '', 'link')}</div>`;
}

// 入力中の欄を壊さずに、変わった所だけを描き直す
function morph(from, to) {
  if (from.nodeType === 3 || from.nodeType === 8) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
  for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
  for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  const focused = from === document.activeElement;
  if (from.tagName === 'TEXTAREA') { if (!focused && from.value !== to.value) from.value = to.value; return; }
  morphChildren(from, to);
  if (from.tagName === 'INPUT') { if (from.type === 'checkbox') from.checked = to.hasAttribute('checked'); else if (!focused && from.type !== 'file') from.value = to.getAttribute('value') ?? (from.id ? from.value : ''); }
  if (from.tagName === 'SELECT') { const o = to.querySelector('option[selected]'); from.value = o ? o.value : from.options[0]?.value; }
}
const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a.nodeType !== 1 || a.getAttribute('data-key') === b.getAttribute('data-key'));
function morphChildren(from, to) {
  const next = [...to.childNodes];
  next.forEach((n, i) => {
    let cur = from.childNodes[i];
    if (cur && !same(cur, n)) {
      const found = [...from.childNodes].slice(i + 1).find(c => same(c, n));
      if (found) { from.insertBefore(found, cur); cur = found; }
      else { from.insertBefore(n.cloneNode(true), cur); return; }
    }
    if (!cur) from.appendChild(n.cloneNode(true)); else morph(cur, n);
  });
  while (from.childNodes.length > next.length) from.lastChild.remove();
}
let queued = false;
function render() {
  if (queued) return; queued = true;
  queueMicrotask(() => {
    queued = false;
    if (status.ready) {
      const [page, arg] = route(), d = page === 'day' ? arg : today();
      if (S.days[d]?.work === 'off') syncMakeup(d);
      // 今日の時間割は、開いた時点の控えを残す
      if (S.days[today()]?.work && !S.days[today()]?.plan) ensurePlan(today());
    }
    const t = document.createElement('div'); t.id = 'app'; t.innerHTML = screen(); morphChildren(root, t);
  });
}

/* ---------- 操作 ---------- */
const nextOrder = map => Math.max(-1, ...L.sorted(map).map(x => x.order ?? 0)) + 1;
function swap(list, id, dir, apply) {
  const i = list.findIndex(x => x.id === id), j = i + Number(dir);
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((x, n) => apply(x.id, n));
}
const actions = {
  login: () => DB.login().catch(e => { ui.msg = e.code === 'auth/unauthorized-domain' ? 'このアドレスがFirebaseに登録されていません（承認済みドメインの手順を確認してください）。' : 'ログインできませんでした。ChromeかSafariで開き直してください。（' + e.code + '）'; render(); }),
  logout: () => DB.logout(),
  copy: () => navigator.clipboard.writeText(rulesText()).then(() => { ui.msg = 'コピーしました。'; render(); }),
  go: a => { location.hash = a; },
  fold: k => { ui.open[k] = !ui.open[k]; },
  sel: d => { ui.sel = d; if (matchMedia('(max-width:800px)').matches) setTimeout(() => document.querySelector('.side')?.scrollIntoView({ behavior: 'smooth' }), 50); },
  work: a => {
    const [date, w] = a.split(','), day = S.days[date] || {};
    const patch = { work: w };
    if (!day.closedAt && day.work !== w) {
      const touched = Object.keys(day.prog || {}).length || day.timer;
      if (touched && !confirm('この日の時間割を作り直します。よろしいですか？')) return;
      if (day.plan) patch.plan = DEL;
      if (day.prog) patch.prog = DEL;
      if (day.timer) patch.timer = DEL;
      if (day.makeupMin) patch.makeupMin = DEL;
    }
    DB.set('days', date, patch);
    if (date <= today()) ensurePlan(date);
  },
  refresh: date => { const day = S.days[date]; if (day.plan) DB.set('days', date, { plan: DEL }); ensurePlan(date); },
  toggle: a => { const [date, id] = a.split(','), done = !S.days[date]?.prog?.[id]?.done; ensurePlan(date); if (done) finishItem(date, id); else DB.set('days', date, { prog: { [id]: { done: false, carry: DEL } } }); },
  start: a => { const [date, id] = a.split(','); startItem(date, id); },
  finish: a => { const [date, id] = a.split(','); finishItem(date, id); },
  next: date => { ui.carry = null; beepUnlock(); finishItem(date, S.days[date].timer.id); },
  skip: date => startItem(date, S.days[date].timer.id),
  pause: pauseRun,
  extend: date => { beepUnlock(); ui.carry = null; extend(date); },
  carry: () => { ui.carry = 15; },
  carrystep: v => { ui.carry = Math.max(0, ui.carry + Number(v)); },
  carryok: date => toHoliday(date, ui.carry),
  order: () => { ui.editOrder = !ui.editOrder; },
  move: a => { const [date, id, dir] = a.split(','); ensurePlan(date); swap(L.sorted(S.days[date].plan.items), id, dir, (x, n) => DB.set('days', date, { plan: { items: { [x]: { order: n } } } })); },
  brk: v => DB.set('settings', 'main', { breakMin: Math.min(60, Math.max(0, breakMin() + Number(v))) }),
  type: (date, el) => { const day = S.days[date] || {}; DB.set('days', date, { typeId: el.value || DEL, ...(day.plan && !day.closedAt ? { plan: DEL, prog: DEL, timer: DEL } : {}) }); },
  close: date => { ensurePlan(date); DB.flush(); const t = S.days[date]?.timer; if (t?.phase === 'run') pauseRun(date); DB.set('days', date, { closedAt: now(), ...(S.days[date]?.timer ? { timer: DEL } : {}) }); wake(false); },
  unclose: date => DB.set('days', date, { closedAt: DEL }),
  verdict: a => { const [d, v] = a.split(','); DB.set('reviews', d, { date: d, then: S.days[d]?.sub?.price || '', verdict: v }); },
  closeweek: mon => {
    const g = topGoal(), next = S.weeks[mon].review.next;
    DB.set('weeks', mon, { closedAt: now() });
    if (g) DB.set('weeks', L.addDays(mon, 7), { goals: { [g.id]: next } });
  },
  adddeliv: a => { const [c, id] = a.split(','); DB.set(c, id, { items: { [uid()]: { name: '', done: false, link: '', linkId: '', order: nextOrder(S[c][id]?.items) } } }); },
  deldeliv: a => { const [c, id, item] = a.split(','); if (confirm('この成果物を削除しますか？')) DB.set(c, id, { items: { [item]: DEL } }); },
  gadd: () => DB.set('goals', uid(), { name: '', due: '', order: nextOrder(S.goals), linkId: '' }),
  gdel: id => { if (confirm('この目標を削除しますか？')) DB.remove('goals', id); },
  gmove: a => { const [id, dir] = a.split(','); swap(L.sorted(S.goals), id, dir, (x, n) => DB.set('goals', x, { order: n })); },
  madd: () => { freeze(); const id = uid(); DB.set('menus', id, { name: '新しい種類', order: nextOrder(S.menus), conds: {}, items: {} }); note('m' + id, '日の種類を追加'); },
  mdel: id => { if (!confirm(`「${S.menus[id].name}」を削除しますか？`)) return; freeze(); note('m' + id, `日の種類「${S.menus[id].name}」を削除`); DB.remove('menus', id); },
  cond: a => { const [id, k] = a.split(','); freeze(); const on = !S.menus[id].conds?.[k]; DB.set('menus', id, { conds: { [k]: on } }); note('c' + id, `${S.menus[id].name}の使う日を変更`); },
  iadd: m => { freeze(); DB.set('menus', m, { items: { [uid()]: { name: '新しい行動', min: 15, order: nextOrder(S.menus[m].items), goalId: topGoal()?.id || '', floor: false } } }); note('add' + m, `${S.menus[m].name}に行動を追加`); },
  idel: a => { const [m, i] = a.split(','); const n = S.menus[m].items[i].name; if (!confirm(`「${n}」を削除しますか？`)) return; freeze(); note('d' + m + i, `${S.menus[m].name}：${n}を削除`); DB.set('menus', m, { items: { [i]: DEL } }); },
  imin: a => { const [m, i, v] = a.split(','); setField(`menus/${m}/items/${i}/min`, Math.max(1, S.menus[m].items[i].min + Number(v))); },
  imove: a => { const [m, i, dir] = a.split(','); freeze(); swap(L.sorted(S.menus[m].items), i, dir, (x, n) => DB.set('menus', m, { items: { [x]: { order: n } } })); note('o' + m, `${S.menus[m].name}の順番を変更`); },
  nadd: () => DB.set('settings', 'main', { notices: { [uid()]: { on: true, before: 5, text: '', order: nextOrder(S.settings.notices) } } }),
  nstep: a => { const [id, v] = a.split(','); DB.set('settings', 'main', { notices: { [id]: { before: Math.min(180, Math.max(0, S.settings.notices[id].before + Number(v))) } } }); },
  ndel: id => { if (confirm('この通知を削除しますか？')) DB.set('settings', 'main', { notices: { [id]: DEL } }); },
  radd: () => DB.set('rules', uid(), { if: '', then: '', order: nextOrder(S.rules) }),
  rdel: id => { if (confirm('この決めごとを削除しますか？')) DB.remove('rules', id); },
  hadd: () => { const el = document.getElementById('hdate'); if (el.value) { DB.set('settings', 'main', { holidays: { [el.value]: true } }); el.value = ''; } },
  hdel: d => { if (confirm(d + ' を休業日から外しますか？')) DB.set('settings', 'main', { holidays: { [d]: DEL } }); },
  reason: () => {
    const el = document.getElementById('reason'), reason = el.value.trim(); if (!reason) return el.focus();
    DB.set('changes', uid(), { date: today(), at: now(), text: pending.map(p => p.text).join('、'), reason });
    pending = []; savePend(); el.value = '';
  },
  backup: () => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), version: VERSION, data: S }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `mainichi-backup-${today()}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
};

function setField(path, value, delay = 0) {
  const [c, id, ...keys] = path.split('/');
  if (c === 'menus') {
    const m = S.menus[id], last = keys[keys.length - 1];
    if (['min', 'start', 'floor', 'name', 'floorMin', 'floorName'].includes(last)) freeze();
    if (keys[0] === 'items' && last === 'min') note(path, `${m.name}：${m.items[keys[1]].name}を${value}分に`);
    else if (keys[0] === 'items' && last === 'floor') note(path, `${m.name}：最低ラインを変更`);
    else if (keys[0] === 'items' && last === 'name') note(path, `${m.name}：行動の名前を「${value}」に`);
    else if (last === 'start') note(path, `${m.name}の開始時刻を${value || '共通'}に`);
  }
  if (c === 'settings' && (keys[0] === 'workStart' || keys[0] === 'offStart')) note(path, `${keys[0] === 'workStart' ? '出勤日' : '休日'}の開始を${value}に`);
  if (keys[0] === 'busy' || keys[0] === 'floor') { if (c === 'days') ensurePlan(id); }
  let patch = value;
  for (let i = keys.length - 1; i >= 0; i--) patch = { [keys[i]]: patch };
  if (c === 'days' && keys[0] === 'floor' && S.days[id]?.timer) pauseRun(id), DB.set('days', id, { timer: DEL });
  DB.set(c, id, patch, delay);
}

root.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (!el || el.tagName === 'SELECT' || el.disabled) return;
  if (Object.values(S.days).some(d => d.timer)) beepUnlock();
  actions[el.dataset.a]?.(el.dataset.arg, el); render();
});
const isText = el => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text') || (el.tagName === 'INPUT' && !el.getAttribute('type'));
root.addEventListener('input', e => { const el = e.target; if (el.dataset.f && isText(el)) setField(el.dataset.f, el.value, 600); });
root.addEventListener('change', e => {
  const el = e.target;
  if (el.tagName === 'SELECT' && el.dataset.a) { actions[el.dataset.a](el.dataset.arg, el); render(); return; }
  if (!el.dataset.f) return;
  if (isText(el)) return DB.flush();
  if (el.type === 'checkbox') setField(el.dataset.f, el.checked);
  else if (el.type === 'number') { if (+el.value > 0) setField(el.dataset.f, Math.round(+el.value)); }
  else if (el.dataset.f.endsWith('reviewDay')) setField(el.dataset.f, +el.value);
  else if (el.type === 'time' && !el.value && !el.dataset.f.startsWith('menus')) render();
  else setField(el.dataset.f, el.value);
});
root.addEventListener('focusout', () => { DB.flush(); render(); });
addEventListener('hashchange', () => { ui.editOrder = false; ui.carry = null; ui.open = {}; scrollTo(0, 0); render(); });
addEventListener('pagehide', DB.flush);
document.addEventListener('visibilitychange', () => { if (document.hidden) DB.flush(); else { if (Object.values(S.days).some(d => d.timer?.phase === 'run')) wake(true); render(); } });
addEventListener('online', render); addEventListener('offline', render);

let n = 0;
setInterval(() => {
  if (!status.ready) return;
  tickTimers();
  if (Object.values(S.days).some(d => d.timer && d.timer.phase !== 'paused') || ++n % 30 === 0) render();
}, 1000);

render();
if (typeof firebaseConfig !== 'undefined' && firebaseConfig.apiKey !== 'ここに貼る') {
  setTimeout(() => { status.booted = true; render(); }, 4000);
  let first = true;
  DB.init(firebaseConfig, () => { if (first && status.user !== undefined) { first = false; status.booted = true; } render(); }, () => L.seed(today()))
    .catch(e => { status.error = e.message; render(); });
}
