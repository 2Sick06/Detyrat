import admin from 'firebase-admin';

const ADMIN = 'shkodran.a06@gmail.com';
const TZ = 'Europe/Tirane';

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const fcm = admin.messaging();

const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
const today = `${p.year}-${p.month}-${p.day}`;
const hour = parseInt(p.hour, 10) % 24;

const stateRef = db.doc('config/notify');
const stateSnap = await stateRef.get();
const firstRun = !stateSnap.exists;
const state = stateSnap.exists ? stateSnap.data() : { seenInbox: [], seenPending: [], daily: '' };

const users = new Map((await db.collection('users').get()).docs.map(d => [d.id, d.data()]));
const isOk = u => u && (u.status === 'approved' || (u.email || '').toLowerCase() === ADMIN);
const tokenDocs = (await db.collection('tokens').get()).docs;
const allTokens = tokenDocs.filter(d => isOk(users.get(d.data().uid)));
const adminTokens = tokenDocs.filter(d => ((users.get(d.data().uid) || {}).email || '').toLowerCase() === ADMIN);

console.log('users', users.size, 'tokens', tokenDocs.length, 'approved tokens', allTokens.length, 'admin tokens', adminTokens.length, 'event', process.env.GITHUB_EVENT_NAME);

async function send(docs, title, body) {
  if (!docs.length) { console.log('no tokens for', title); return; }
  const res = await fcm.sendEach(docs.map(d => ({ token: d.id, data: { title, body }, webpush: { headers: { Urgency: 'high' } } })));
  res.responses.forEach(r => { if (!r.success) console.log('fail', r.error?.code, r.error?.message); });
  await Promise.all(res.responses.map(async (r, i) => {
    if (!r.success && /not-registered|invalid-registration/.test(r.error?.code || '')) await docs[i].ref.delete();
  }));
  console.log('sent', title, res.successCount, 'ok');
}

const inbox = (await db.collection('inbox').get()).docs;
const newInbox = inbox.filter(d => !state.seenInbox.includes(d.id));
if (!firstRun && newInbox.length) {
  if (newInbox.length > 3) await send(allTokens, 'Detyra të reja', `${newInbox.length} detyra të reja te Të reja`);
  else for (const d of newInbox) {
    const x = d.data();
    const mine = allTokens.filter(t => (users.get(t.data().uid) || {}).name !== x.by);
    await send(mine, `Detyrë e re nga ${x.src || 'HR/DT'}`, x.title || x.nt || 'Shiko detajet në app');
  }
}

const pending = [...users.entries()].filter(([, u]) => u.status === 'pending');
const newPending = pending.filter(([id]) => !state.seenPending.includes(id));
if (!firstRun) for (const [, u] of newPending) await send(adminTokens, 'Kërkesë e re për qasje', `${u.name} (${u.role}) dëshiron të hyjë`);

let daily = state.daily;
if (!firstRun && hour >= 9 && hour < 14 && state.daily !== today) {
  const s = await db.doc('meta/schedule').get();
  let body = 'Kontrolloni orarin e sotëm dhe shënoni deri kur është i kryer.';
  if (s.exists && s.data().until) {
    const [y, m, d] = s.data().until.split('-').map(Number);
    const [ty, tm, td] = today.split('-').map(Number);
    const n = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 864e5);
    const nice = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('sq-AL', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    body = `Kontrolloni orarin e sotëm. Orari është i kryer deri më ${nice} (${n < 0 ? 'ka mbaruar' : n + ' ditë mbeten'}).`;
  }
  await send(allTokens, 'Orari, ora 09:00', body);
  daily = today;
}

if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') await send(adminTokens, 'Provë', 'Njoftimet punojnë ✓');

await stateRef.set({
  seenInbox: inbox.map(d => d.id).slice(-300),
  seenPending: pending.map(([id]) => id).slice(-300),
  daily: firstRun ? '' : daily,
  updated: new Date().toISOString()
});
console.log('done', { firstRun, newInbox: newInbox.length, newPending: newPending.length });
