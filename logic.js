// 計算の決まりだけを集めたファイル（画面や保存のことは書かない）
export const WD = '日月火水木金土';
export const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
// 1日の区切りは午前3時
export const todayStr = now => ymd(new Date(now - 3 * 3600e3));
export const mondayOf = s => addDays(s, -((parse(s).getDay() + 6) % 7));
export const weekDays = mon => [0, 1, 2, 3, 4, 5, 6].map(i => addDays(mon, i));
export const toMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + m; };
export const hm = min => { min = ((Math.round(min) % 1440) + 1440) % 1440; return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; };
export const atTime = (date, t) => parse(date).getTime() + toMin(t) * 60000;
export const clock = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const dur = m => { m = Math.round(m); if (m < 120 && m !== 60) return m + '分'; return (Math.round(m / 6) / 10) + '時間'; };
export const hours = m => Math.round(m / 6) / 10;
export const sorted = map => Object.entries(map || {}).filter(([, v]) => v).map(([id, v]) => ({ id, ...v }))
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));

export function isClosedDay(date, settings) {
  const d = parse(date), md = date.slice(5);
  if (d.getDay() === 0 || d.getDay() === 6) return true;
  if (md === '12-31' || md === '01-01' || md === '01-02' || md === '01-03') return true;
  return !!settings.holidays?.[date];
}

// その日に使う「日の種類」
export function menuFor(S, date) {
  const day = S.days[date] || {};
  if (day.typeId && S.menus[day.typeId]) return { id: day.typeId, ...S.menus[day.typeId] };
  if (!day.work) return null;
  const wd = parse(date).getDay(), weekend = wd === 0 || wd === 6;
  const is = { work: day.work === 'work', off: day.work === 'off', weekday: !weekend, weekend, closed: isClosedDay(date, S.settings) };
  const list = sorted(S.menus);
  const hit = list.filter(m => { const c = Object.keys(m.conds || {}).filter(k => m.conds[k]); return c.length && c.every(k => is[k]); });
  return hit.pop() || list.find(m => m.id === 'off') || list[0] || null;
}

export function snapshot(menu) {
  if (!menu) return null;
  const items = {};
  sorted(menu.items).forEach((it, i) => items[it.id] = { name: it.name, min: it.min, order: i, goalId: it.goalId || '', floor: !!it.floor });
  return { typeId: menu.id, typeName: menu.name, items, floorName: menu.floorName || '決算を15分読む', floorMin: menu.floorMin || 15 };
}
export const planOf = (S, date) => S.days[date]?.plan || snapshot(menuFor(S, date));

// 時間割に並べる行動
export function itemsOf(S, date) {
  const plan = planOf(S, date); if (!plan) return [];
  const all = sorted(plan.items);
  if (!S.days[date]?.floor) return all;
  const floors = all.filter(i => i.floor);
  return floors.length ? floors : [{ id: 'floor', name: plan.floorName, min: plan.floorMin, floor: true }];
}
export const plannedMin = (S, date) => itemsOf(S, date).reduce((a, i) => a + (+i.min || 0), 0);

export function elapsedMs(day, id, now) {
  const p = day.prog?.[id] || {}, t = day.timer;
  return (p.ms || 0) + (t && t.phase === 'run' && t.id === id && t.startedAt ? Math.max(0, now - t.startedAt) : 0);
}
// 記録する分数：終えた行動は予定の分数（延長した分は足す）
export function itemRecorded(day, it, now) {
  const p = day.prog?.[it.id] || {}, max = it.min * 60000 + (p.extMs || 0);
  const e = Math.min(elapsedMs(day, it.id, now), max);
  return (p.done ? Math.max(it.min * 60000, e) : e) / 60000;
}
export const recordedMin = (S, date, now) => { const day = S.days[date] || {}; return itemsOf(S, date).reduce((a, i) => a + itemRecorded(day, i, now), 0); };
export const makeupRecorded = (S, date, now) => {
  const day = S.days[date] || {}; if (!day.makeupMin) return 0;
  return itemRecorded(day, { id: 'makeup', min: day.makeupMin }, now);
};

// その日が作った不足の分数
export function shortOf(S, date, now) {
  const day = S.days[date] || {}, today = todayStr(now);
  if (date < (S.settings.startDate || '') || !planOf(S, date)) return 0;
  if (!(day.closedAt || date < today)) return Object.values(day.prog || {}).reduce((a, p) => a + (p.carry || 0), 0);
  if (day.busy) return plannedMin(S, date);
  if (day.floor) return 0;
  const carry = itemsOf(S, date).reduce((a, i) => a + (day.prog?.[i.id]?.carry || 0), 0);
  return Math.max(0, plannedMin(S, date) - recordedMin(S, date, now)) + carry;
}
// 週の中で、まだ埋め合わせていない不足（翌週には持ち越さない）
export function weekShort(S, mon, now, before) {
  let s = 0, m = 0;
  for (const d of weekDays(mon)) {
    if (before && d >= before) break;
    s += shortOf(S, d, now); m += makeupRecorded(S, d, now);
  }
  return Math.max(0, Math.round(s - m));
}
// 不足を足す休日（今日以降で、まだ締めていない最初の休日）
export function makeupDay(S, mon, now) {
  const today = todayStr(now);
  return weekDays(mon).find(d => d >= today && S.days[d]?.work === 'off' && !S.days[d]?.closedAt) || null;
}
export function weekTotals(S, mon, now) {
  let rec = 0, plan = 0, floors = 0;
  for (const d of weekDays(mon)) {
    if (d < (S.settings.startDate || '')) continue;
    rec += recordedMin(S, d, now) + makeupRecorded(S, d, now); plan += plannedMin(S, d);
    if (S.days[d]?.floor) floors++;
  }
  return { rec, plan, floors };
}
export const hasDiary = day => Object.values(day.diary || {}).some(v => String(v || '').trim());
export function missingToClose(day) {
  if (day.busy) return [];
  const miss = [];
  if (!day.floor && !(day.sub?.stock?.trim() && day.sub?.reason?.trim())) miss.push('提出物（銘柄と理由）');
  if (!hasDiary(day)) miss.push('日記を1行');
  return miss;
}
export const startOf = (S, date) => {
  const day = S.days[date] || {}; if (day.start) return day.start;
  const menu = menuFor(S, date);
  return menu?.start || (day.work === 'work' ? S.settings.workStart : S.settings.offStart);
};
export const unclosedDays = (S, now) => {
  const out = [], today = todayStr(now);
  for (let d = S.settings.startDate; d && d < today; d = addDays(d, 1)) if (!S.days[d]?.closedAt) out.push(d);
  return out;
};

export function seed(today) {
  const item = (name, min, order, floor) => ({ name, min, order, goalId: 'g1', floor: !!floor });
  const rank = '値上がりランキング50を見る', nk = '日経225のチャートを全部見る', jpx = 'JPX400のチャートを見る', watch = '追っている銘柄の変化を分析';
  const holidays = {};
  ['2026-12-31', '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-22', '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05',
    '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23', '2027-12-31'].forEach(d => holidays[d] = true);
  return {
    'settings/main': { workStart: '21:00', offStart: '09:00', breakMin: 5, limit: '23:00', onTimeUp: 'ask', reviewDay: 0, holidays,
      diary: { done: true, bad: true, change: true, memo: true }, startDate: today < '2027-01-01' ? '2027-01-01' : today,
      notices: { n1: { on: true, before: 5, text: '投資の時間の準備：スマホを置く、机に座る、サイトを開く', order: 0 } } },
    'goals/g1': { name: '投資で1億円', due: '2033年まで', order: 0, linkId: '' },
    'menus/work': { name: '出勤日', order: 0, conds: { work: true }, items: { a: item(rank, 15, 0, true), b: item(nk, 20, 1), c: item(watch, 20, 2), d: item('気になった銘柄の決算を1社分析', 35, 3) } },
    'menus/off': { name: '休日', order: 1, conds: { off: true }, items: { a: item(rank, 15, 0, true), b: item(nk, 20, 1), c: item(jpx, 35, 2), d: item(watch, 30, 3), e: item('決算をじっくり分析', 110, 4) } },
    'menus/closed': { name: '市場が休みの日', order: 2, conds: { closed: true }, floorName: '決算を15分読む', floorMin: 15, items: { a: item('決算をじっくり分析', 150, 0), b: item('1週間の見直し', 60, 1) } },
    'menus/workclosed': { name: '出勤で市場休みの日', order: 3, conds: { work: true, closed: true }, floorName: '決算を15分読む', floorMin: 15, items: { a: item('決算を分析', 60, 0), b: item('1週間の見直し', 30, 1) } },
    'rules/r1': { if: '残業で21時に間に合わない', then: '帰宅後に最低ラインだけやる', order: 0 },
    'rules/r2': { if: '疲れて全部は無理だと思った', then: '最低ラインに切り替える', order: 1 }
  };
}
