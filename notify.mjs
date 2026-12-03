import admin from 'firebase-admin';

const ADMIN = 'shkodran.a06@gmail.com';
const TZ = 'Europe/Tirane';

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const fcm = admin.messaging();

const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
const Y = +p.year, M = +p.month, Dn = +p.day;
const today = `${p.year}-${p.month}-${p.day}`;
const hour = parseInt(p.hour, 10) % 24;
const nowM = hour * 60 + (+p.minute);
const wd = (new Date(Date.UTC(Y, M - 1, Dn)).getUTCDay() + 6) % 7;

function isoWeek(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
  const w1 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  return t.getUTCFullYear() + '-W' + String(1 + Math.round(((t - w1) / 864e5 - 3 + ((w1.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0');
}
const wk = isoWeek(Y, M, Dn);
const hk = 'w' + wk.replace('-W', '_');
function onceDate(t) {
  const [y, w] = t.wk.split('-W').map(Number);
  const j = new Date(Date.UTC(y, 0, 4));
  const d = new Date(j);
  d.setUTCDate(j.getUTCDate() - ((j.getUTCDay() + 6) % 7) + (w - 1) * 7 + (t.day || 0));
  return d.toISOString().slice(0, 10);
}

const stateRef = db.doc('config/notify');
const stateSnap = await stateRef.get();
const first = !stateSnap.exists;
const st = stateSnap.data() || {};
const next = {};

let _tk = null;
async function tokens() {
  if (_tk) return _tk;
  const users = new Map((await db.collection('users').get()).docs.map(d => [d.id, d.data()]));
  const docs = (await db.collection('tokens').get()).docs;
  const ok = u => u && (u.status === 'approved' || (u.email || '').toLowerCase() === ADMIN);
  _tk = {
    users,
    all: docs.filter(d => ok(users.get(d.data().uid))),
    admin: docs.filter(d => ((users.get(d.data().uid) || {}).email || '').toLowerCase() === ADMIN)
  };
  console.log('tokens', docs.length, 'approved', _tk.all.length, 'admin', _tk.admin.length);
  return _tk;
}

async function send(docs, title, body) {
  if (!docs.length) { console.log('no tokens for', title); return; }
  const res = await fcm.sendEach(docs.map(d => ({ token: d.id, data: { title, body }, webpush: { headers: { Urgency: 'high' } } })));
  res.responses.forEach(r => { if (!r.success) console.log('fail', r.error?.code, r.error?.message); });
  await Promise.all(res.responses.map(async (r, i) => {
    if (!r.success && /not-registered|invalid-registration/.test(r.error?.code || '')) await docs[i].ref.delete();
  }));
  console.log('sent', title, res.successCount, 'ok');
}

async function latest(col) {
  const s = await db.collection(col).orderBy('at', 'desc').limit(1).get();
  return s.empty ? '1970-01-01T00:00:00.000Z' : s.docs[0].data().at;
}

// New items in a collection since the last run: inbox, chat, handover
async function feed(col, key, build) {
  if (!st[key]) { next[key] = await latest(col); return; }
  const s = await db.collection(col).where('at', '>', st[key]).orderBy('at').get();
  if (s.empty) return;
  const T = await tokens();
  const list = s.docs.map(d => d.data());
  await build(T, list);
  next[key] = list[list.length - 1].at;
}
const notAuthor = (T, uid, name) => T.all.filter(t => { const u = t.data().uid; return uid ? u !== uid : (T.users.get(u) || {}).name !== name; });

await feed('inbox', 'lastInbox', async (T, list) => {
  if (list.length > 3) return send(T.all, 'Detyra të reja', `${list.length} detyra të reja te Të reja`);
  for (const x of list) await send(notAuthor(T, null, x.by), `Detyrë e re nga ${x.src || 'HR/DT'}`, x.title || x.nt || 'Shiko detajet në app');
});
await feed('chat', 'lastChat', async (T, list) => {
  if (list.length > 3) return send(T.all, 'Chat', `${list.length} mesazhe të reja`);
  for (const x of list) await send(notAuthor(T, x.uid), `Chat · ${x.by}`, x.text || 'Foto');
});
await feed('handover', 'lastHandover', async (T, list) => {
  for (const x of list.slice(0, 3)) await send(notAuthor(T, x.uid), `Dorëzim turni · ${x.by}`, x.text);
});

// New access requests -> admin only
const pend = await db.collection('users').where('status', '==', 'pending').get();
const pendIds = pend.docs.map(d => d.id);
if (Array.isArray(st.seenPending)) {
  const fresh = pend.docs.filter(d => !st.seenPending.includes(d.id));
  if (fresh.length) { const T = await tokens(); for (const d of fresh) await send(T.admin, 'Kërkesë e re për qasje', `${d.data().name} (${d.data().role}) dëshiron të hyjë`); }
}
next.seenPending = pendIds;

// Daily 09:00 reminder about the schedule
if (!first && hour >= 9 && hour < 14 && st.daily !== today) {
  const s = await db.doc('meta/schedule').get();
  let body = 'Kontrolloni orarin e sotëm dhe shënoni deri kur është i kryer.';
  if (s.exists && s.data().until) {
    const [y, m, d] = s.data().until.split('-').map(Number);
    const n = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(Y, M - 1, Dn)) / 864e5);
    const nice = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('sq-AL', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    body = `Kontrolloni orarin e sotëm. Orari është i kryer deri më ${nice} (${n < 0 ? 'ka mbaruar' : n + ' ditë mbeten'}).`;
  }
  await send((await tokens()).all, 'Orari, ora 09:00', body);
  next.daily = today;
} else if (first) next.daily = '';

// Reminder 30 minutes before a deadline (only if not done yet)
if (!first && hour >= 8 && nowM <= 23 * 60 + 30) {
  const reminded = (st.reminded || []).filter(k => k.endsWith('|' + today));
  const out = [];
  for (const d of (await db.collection('tasks').get()).docs) {
    const t = d.data();
    const isToday = t.once
      ? (t.dt ? t.dt === today : (t.wk && onceDate(t) === today))
      : (((t.mvd && t.mvd.wk === wk) ? t.mvd.day : t.day) === wd && (!t.cr || today >= t.cr));
    if (!isToday) continue;
    const done = t.once ? !!t.done : !!((t.hist && t.hist[hk]) || (t.done && t.done.wk === wk));
    if (done) continue;
    const [h, m] = String(t.dl || '').split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) continue;
    const diff = h * 60 + m - nowM, key = d.id + '|' + today;
    if (diff > 0 && diff <= 30 && !reminded.includes(key)) out.push({ key, title: t.title, dl: t.dl, diff });
  }
  if (out.length) {
    const T = await tokens();
    for (const r of out.slice(0, 5)) await send(T.all, 'Afati po afrohet', `${r.title} · deri në ${r.dl} (edhe ${r.diff} min)`);
    reminded.push(...out.map(r => r.key));
  }
  next.reminded = reminded;
}

if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') await send((await tokens()).admin, 'Provë', 'Njoftimet punojnë ✓');

await stateRef.set({ ...next, updated: new Date().toISOString() }, { merge: true });
console.log('done', { first, hour, next: Object.keys(next) });
