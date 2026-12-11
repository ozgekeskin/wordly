// Testler bellek içi (geçici) bir veritabanında çalışır; data/wordly.db'ye dokunmaz.
process.env.WORDLY_DB = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { db, sm2, parseWordLine } = require('../db.js');
const { app } = require('../server.js');

let server;
let base;

async function api(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function register(email = `user_${Date.now()}_${Math.random()}@test.local`, password = 'gizli123') {
  const r = await api('/auth/register', { method: 'POST', body: { name: 'Test Kullanıcı', email, password } });
  assert.equal(r.status, 201);
  return { token: r.data.token, email, password };
}

test.before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('gerçek veritabanı kullanılmıyor', () => {
  assert.equal(db.name, ':memory:');
});

test('şema: tüm tablolar var', () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['users', 'preferences', 'sessions', 'library_words', 'review_log', 'quiz_results', 'meta']) {
    assert.ok(tables.includes(t), `${t} tablosu olmalı`);
  }
});

test('SM-2 aralıkları', () => {
  const fresh = { ease_factor: 2.5, interval_days: 0, repetition_number: 0 };
  const a = sm2(fresh, 5);
  assert.equal(a.interval_days, 1);
  const b = sm2(a, 5);
  assert.equal(b.interval_days, 6);
  const c = sm2(b, 5);
  assert.ok(c.interval_days > 6);
  const forgot = sm2(c, 1);
  assert.equal(forgot.interval_days, 1);
  assert.equal(forgot.repetition_number, 0);
  assert.ok(sm2(fresh, 3).ease_factor >= 1.3);
});

test('TXT satır ayrıştırıcı', () => {
  assert.deepEqual(parseWordLine('abandon - terk etmek - They abandon it.'), { word: 'abandon', translation: 'terk etmek', example: 'They abandon it.' });
  assert.deepEqual(parseWordLine('acquire : edinmek'), { word: 'acquire', translation: 'edinmek', example: '' });
  assert.equal(parseWordLine('# yorum'), null);
  assert.equal(parseWordLine('tek_kelime'), null);
});

test('kayıt, giriş, hatalı şifre, çıkış', async () => {
  const { token, email, password } = await register();
  const me = await api('/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, email);
  assert.equal(me.data.user.isDemo, false);

  assert.equal((await api('/auth/register', { method: 'POST', body: { name: 'X', email, password } })).status, 409);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email, password: 'yanlis' } })).status, 401);

  const login = await api('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(login.status, 200);

  assert.equal((await api('/auth/logout', { method: 'POST', token: login.data.token })).status, 200);
  assert.equal((await api('/me', { token: login.data.token })).status, 401, 'çıkıştan sonra oturum geçersiz olmalı');
  assert.equal((await api('/me', { token })).status, 200, 'diğer oturum etkilenmemeli');
});

test('süresi dolmuş oturum reddedilir', async () => {
  const { token } = await register();
  db.prepare("UPDATE sessions SET created_at = datetime('now', '-31 days') WHERE token = ?").run(token);
  assert.equal((await api('/me', { token })).status, 401);
});

test('yeni kullanıcıya örnek cümleli kelimeler ve YÖKDİL seti gelir', async () => {
  const { token } = await register();
  const words = (await api('/library', { token })).data;
  assert.ok(words.length >= 100);
  assert.ok(words.every(w => w.example), 'her kelimenin örnek cümlesi olmalı');
  assert.ok(words.some(w => w.category === 'YÖKDİL Fen'), 'YÖKDİL Fen kelimeleri olmalı');
  const yokdil = (await api('/library?category=' + encodeURIComponent('YÖKDİL Fen'), { token })).data;
  assert.ok(yokdil.length > 0 && yokdil.every(w => ['YÖKDİL Fen', 'İkisine de'].includes(w.category)));
});

test('günlük hedef: kuyruk hedef kadar gelir, tekrarlar sayılır', async () => {
  const { token } = await register();
  await api('/preferences', { method: 'PUT', token, body: { goal: 10, exam: 'YDS 2026/1' } });

  let q = (await api('/study/queue', { token })).data;
  assert.equal(q.words.length, 10);
  assert.equal(q.remaining, 10);

  for (const w of q.words.slice(0, 4)) {
    const r = await api('/study/review', { method: 'POST', token, body: { wordId: w.id, quality: 5 } });
    assert.equal(r.status, 200);
  }
  const stats = (await api('/stats', { token })).data;
  assert.equal(stats.reviewedToday, 4);
  assert.equal(stats.goal, 10);
  assert.equal(stats.streak, 1);

  q = (await api('/study/queue', { token })).data;
  assert.equal(q.words.length, 6);

  for (const w of q.words) await api('/study/review', { method: 'POST', token, body: { wordId: w.id, quality: 3 } });
  q = (await api('/study/queue', { token })).data;
  assert.equal(q.remaining, 0);
  assert.equal(q.words.length, 0, 'hedef dolunca kuyruk boş');
  const extra = (await api('/study/queue?extra=1', { token })).data;
  assert.ok(extra.words.length > 0, 'ek tekrar istenebilmeli');

  const history = (await api('/stats/history?days=14', { token })).data;
  assert.equal(history.length, 14);
  assert.equal(history[13].reviews, 10);
});

test('kategoriye göre çalışma kuyruğu', async () => {
  const { token } = await register();
  const q = (await api('/study/queue?category=' + encodeURIComponent('YÖKDİL Fen'), { token })).data;
  assert.ok(q.words.length > 0);
  assert.ok(q.words.every(w => ['YÖKDİL Fen', 'İkisine de'].includes(w.category)));
});

test('kelime ekleme, düzenleme, silme ve başka kullanıcının kelimesine erişememe', async () => {
  const a = await register();
  const b = await register();

  const add = await api('/library', { method: 'POST', token: a.token, body: { word: "One's own", translation: 'kendi', category: 'YDS 2026/1' } });
  assert.equal(add.status, 201);
  assert.equal((await api('/library', { method: 'POST', token: a.token, body: { word: 'x', translation: 'y', category: 'Uydurma' } })).status, 400);

  const edit = await api(`/library/${add.data.id}`, { method: 'PUT', token: a.token, body: { translation: 'kendine ait', example: "It is one's own choice.", level: 'C1' } });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.translation, 'kendine ait');
  assert.equal(edit.data.level, 'C1');
  assert.equal(edit.data.word, "One's own", 'gönderilmeyen alanlar korunmalı');

  assert.equal((await api(`/library/${add.data.id}`, { method: 'PUT', token: b.token, body: { translation: 'hack' } })).status, 404);
  await api(`/library/${add.data.id}`, { method: 'DELETE', token: b.token });
  assert.ok((await api('/library', { token: a.token })).data.some(w => w.id === add.data.id), 'B, A\'nın kelimesini silememeli');

  await api(`/library/${add.data.id}`, { method: 'DELETE', token: a.token });
  assert.ok(!(await api('/library', { token: a.token })).data.some(w => w.id === add.data.id));
});

test('toplu TXT içe aktarma', async () => {
  const { token } = await register();
  const r = await api('/library/import-text', {
    method: 'POST', token,
    body: { text: '# yorum\nserendipity - tesadüf - It was pure serendipity.\nabandon - terk etmek\nbozuk satır', category: 'Genel Akademik' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 1);
  assert.equal(r.data.skipped, 1);
  assert.equal(r.data.invalid, 1);
});

test('quiz: sorular, sonuç kaydı, yanlışlar tekrara gider', async () => {
  const { token } = await register();
  const qs = (await api('/practice/questions', { token })).data;
  assert.equal(qs.length, 10);
  assert.ok(qs.every(q => q.wordId && q.options.filter(o => o.isCorrect).length === 1));
  assert.ok(qs.some(q => q.question.includes('________')), 'örnek cümlelerden boşluk doldurma sorusu çıkmalı');

  const answers = qs.map((q, i) => ({ wordId: q.wordId, correct: i < 7 }));
  const r = await api('/practice/results', { method: 'POST', token, body: { answers } });
  assert.equal(r.data.score, 7);
  assert.equal(r.data.sentToReview, 3);

  const wrong = db.prepare('SELECT next_review, repetition_number FROM library_words WHERE id = ?').get(answers[9].wordId);
  assert.equal(wrong.repetition_number, 0);

  const results = (await api('/practice/results', { token })).data;
  assert.equal(results.count, 1);
  assert.equal(results.best.score, 7);
});

test('tercihler ve sınav tarihi', async () => {
  const { token } = await register();
  assert.equal((await api('/preferences', { method: 'PUT', token, body: { goal: 99, exam: 'YDS 2026/1' } })).status, 400);
  assert.equal((await api('/preferences', { method: 'PUT', token, body: { goal: 15, exam: 'YÖKDİL Fen', examDate: '31.12.2027' } })).status, 400);
  const ok = await api('/preferences', { method: 'PUT', token, body: { goal: 15, exam: 'YÖKDİL Fen', examDate: '2027-06-20' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.preferences, { goal: 15, exam: 'YÖKDİL Fen', examDate: '2027-06-20' });
});

test('hesap: şifre değiştirme mevcut şifre ister, diğer oturumları kapatır', async () => {
  const { token, email, password } = await register();
  const other = (await api('/auth/login', { method: 'POST', body: { email, password } })).data.token;

  assert.equal((await api('/account', { method: 'PUT', token, body: { newPassword: 'yeni12345', currentPassword: 'yanlis' } })).status, 401);
  assert.equal((await api('/account', { method: 'PUT', token, body: { newPassword: 'yeni12345', currentPassword: password } })).status, 200);

  assert.equal((await api('/me', { token: other })).status, 401, 'diğer cihazdaki oturum kapanmalı');
  assert.equal((await api('/me', { token })).status, 200, 'mevcut oturum açık kalmalı');
  assert.equal((await api('/auth/login', { method: 'POST', body: { email, password: 'yeni12345' } })).status, 200);
});

test('hesap silme şifre ister ve her şeyi siler', async () => {
  const { token, password } = await register();
  const id = (await api('/me', { token })).data.user.id;
  assert.equal((await api('/account', { method: 'DELETE', token, body: { password: 'yanlis' } })).status, 401);
  assert.equal((await api('/account', { method: 'DELETE', token, body: { password } })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ?').get(id).c, 0);
  assert.equal((await api('/me', { token })).status, 401);
});

test('demo hesabı: bilinen şifre yok, kalıcı hesaba çevrilebilir', async () => {
  const demo = (await api('/auth/demo', { method: 'POST' })).data.token;
  const me = (await api('/me', { token: demo })).data.user;
  assert.equal(me.isDemo, true);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email: 'demo@wordly.local', password: 'demo123' } })).status, 401);

  assert.equal((await api('/account', { method: 'PUT', token: demo, body: { email: 'demo@wordly.local', newPassword: 'abcdef' } })).status, 400);
  const conv = await api('/account', { method: 'PUT', token: demo, body: { name: 'Ayşe', email: 'ayse@test.local', newPassword: 'abcdef' } });
  assert.equal(conv.status, 200);
  assert.equal(conv.data.user.isDemo, false);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email: 'ayse@test.local', password: 'abcdef' } })).status, 200);

  const newDemo = (await api('/auth/demo', { method: 'POST' })).data.token;
  assert.notEqual((await api('/me', { token: newDemo })).data.user.id, me.id, 'yeni bir demo hesabı açılmalı');
});

test('çok fazla hatalı giriş engellenir', async () => {
  const { email } = await register();
  let last;
  for (let i = 0; i < 11; i++) last = await api('/auth/login', { method: 'POST', body: { email, password: 'yanlis' } });
  assert.equal(last.status, 429);
});

test('veritabanı dosyası ve sunucu kodu tarayıcıdan indirilemez', async () => {
  for (const p of ['/wordly.db', '/data/wordly.db', '/server.js', '/db.js', '/data/seeds.json']) {
    const res = await fetch(base + p);
    assert.ok((res.headers.get('content-type') || '').includes('text/html'), `${p} dosya olarak sunulmamalı`);
  }
  assert.equal((await fetch(base + '/api/yok')).status, 404);
});
