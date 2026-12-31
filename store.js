// ログインと保存。項目ごとに書き込むので、別の端末の入力を丸ごと上書きしない。
const V = '13.5.1', base = `https://www.gstatic.com/firebasejs/${V}/`;
export const COLS = ['settings', 'goals', 'menus', 'rules', 'days', 'weeks', 'months', 'reviews', 'changes'];
export const DEL = Symbol('del');
export const S = { settings: {}, goals: {}, menus: {}, rules: {}, days: {}, weeks: {}, months: {}, reviews: {}, changes: {} };
export const status = { user: null, ready: false, error: null, pending: 0, saveError: null };

let fs, au, db, auth, notify = () => {}, unsubs = [];
const queue = new Map(); // まだ送っていない入力

const isObj = v => v && typeof v === 'object' && !Array.isArray(v) && v !== DEL;
function merge(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === DEL) delete target[k];
    else if (isObj(v)) { if (!isObj(target[k])) target[k] = {}; merge(target[k], v); }
    else target[k] = v;
  }
  return target;
}
function mergePatch(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (isObj(v) && isObj(a[k])) mergePatch(a[k], v); else a[k] = isObj(v) ? mergePatch({}, v) : v;
  }
  return a;
}
const toFs = p => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === DEL ? fs.deleteField() : isObj(v) ? toFs(v) : v]));
const col = c => fs.collection(db, 'users', status.user.uid, c);
const ref = (c, id) => fs.doc(db, 'users', status.user.uid, c, id);
const localSet = (c, id, patch) => {
  if (c === 'settings') merge(S.settings, patch);
  else { S[c][id] = S[c][id] || {}; merge(S[c][id], patch); }
};

export function set(c, id, patch, delay = 0) {
  localSet(c, id, patch);
  const key = c + '/' + id, q = queue.get(key) || { c, id, patch: {} };
  mergePatch(q.patch, patch); queue.set(key, q);
  clearTimeout(q.timer);
  if (delay) q.timer = setTimeout(() => send(key), delay); else send(key);
  notify();
}
function send(key) {
  const q = queue.get(key); if (!q) return;
  queue.delete(key); clearTimeout(q.timer);
  status.pending++;
  fs.setDoc(ref(q.c, q.id), toFs(q.patch), { merge: true })
    .then(() => { status.saveError = null; })
    .catch(e => { status.saveError = e.code || e.message; })
    .finally(() => { status.pending--; notify(); });
}
export const flush = () => [...queue.keys()].forEach(send);
export function remove(c, id) {
  queue.delete(c + '/' + id); delete S[c][id];
  status.pending++;
  fs.deleteDoc(ref(c, id)).catch(e => { status.saveError = e.code; }).finally(() => { status.pending--; notify(); });
  notify();
}

export async function init(config, onChange, seedFn) {
  notify = onChange;
  const [app, a, f] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
  au = a; fs = f;
  const fb = app.initializeApp(config);
  auth = au.getAuth(fb);
  db = fs.initializeFirestore(fb, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) });
  au.onAuthStateChanged(auth, async user => {
    unsubs.forEach(u => u()); unsubs = [];
    status.user = user; status.ready = false; status.error = null;
    for (const c of COLS) for (const k in S[c]) delete S[c][k];
    notify();
    if (user) await start(seedFn);
  });
}
async function start(seedFn) {
  try {
    // 初めての人かどうかはサーバーで確かめる（今のデータを上書きしないため）
    const mainRef = ref('settings', 'main');
    let snap;
    try { snap = await fs.getDocFromServer(mainRef); }
    catch (e) { if (e.code === 'permission-denied') throw e; snap = await fs.getDocFromCache(mainRef); }
    if (!snap.exists()) {
      const batch = fs.writeBatch(db);
      for (const [path, data] of Object.entries(seedFn())) batch.set(ref(...path.split('/')), data);
      await batch.commit();
    }
    const got = new Set();
    // 通信があるときは、サーバーの最新がそろってから画面を出す（5秒で打ち切り）
    const seen = new Set();
    const timer = setTimeout(() => { if (seen.size === COLS.length) { status.ready = true; notify(); } }, 5000);
    unsubs.push(() => clearTimeout(timer));
    for (const c of COLS) {
      unsubs.push(fs.onSnapshot(col(c), { includeMetadataChanges: true }, qs => {
        for (const k in S[c]) delete S[c][k];
        qs.forEach(d => { if (c === 'settings') { if (d.id === 'main') Object.assign(S.settings, d.data()); } else S[c][d.id] = d.data(); });
        for (const q of queue.values()) if (q.c === c) localSet(c, q.id, q.patch);
        seen.add(c); if (!qs.metadata.fromCache || !navigator.onLine) got.add(c);
        if (got.size === COLS.length) status.ready = true; notify();
      }, e => { status.error = e.code; notify(); }));
    }
  } catch (e) { status.error = e.code || e.message; notify(); }
}
export async function login() {
  const p = new au.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  await au.signInWithPopup(auth, p);
}
export const logout = () => { flush(); return au.signOut(auth); };
