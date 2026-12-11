const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const {
  db, initDb, seedUserWords, applyReview, parseWordLine, reviewedToday, studyStreak,
  TODAY, SESSION_DAYS, EXAMS, CATEGORIES, DEFAULT_EXAM_DATES
} = require('./db.js');

const ALLOW_DEMO = process.env.ALLOW_DEMO !== 'false';
const DEMO_EMAIL = 'demo@wordly.local';

initDb();

// -------------------------------------------------------------
// YARDIMCILAR
// -------------------------------------------------------------
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}

function bearer(req) {
  return req.headers.authorization?.replace('Bearer ', '') || null;
}

function auth(req, res, next) {
  const token = bearer(req);
  const session = token && db.prepare(
    `SELECT user_id FROM sessions WHERE token = ? AND created_at >= datetime('now', '-${SESSION_DAYS} days')`
  ).get(token);
  if (!session) return res.status(401).json({ error: 'Oturum bulunamadı veya süresi doldu. Lütfen tekrar giriş yap.' });
  req.userId = session.user_id;
  next();
}

function getPreferences(userId) {
  const p = db.prepare('SELECT goal, exam, exam_date FROM preferences WHERE user_id = ?').get(userId)
    || { goal: 20, exam: 'YDS 2026/1', exam_date: null };
  return {
    goal: p.goal,
    exam: p.exam,
    examDate: p.exam_date || DEFAULT_EXAM_DATES[p.exam] || null
  };
}

function userPayload(userId) {
  const user = db.prepare('SELECT id, name, email, is_demo FROM users WHERE id = ?').get(userId);
  return {
    user: { id: user.id, name: user.name, email: user.email, isDemo: !!user.is_demo },
    preferences: getPreferences(userId)
  };
}

const isEmail = s => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Basit giriş denemesi sınırlayıcı: aynı IP+e-posta için 15 dakikada 10 hatalı deneme
const failedLogins = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
function tooManyAttempts(key) {
  const entry = failedLogins.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) return false;
  return entry.count >= 10;
}
function recordFailure(key) {
  const entry = failedLogins.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) failedLogins.set(key, { first: Date.now(), count: 1 });
  else entry.count++;
}

// -------------------------------------------------------------
// UYGULAMA
// -------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// --- Kimlik doğrulama -----------------------------------------
app.post('/api/auth/register', (req, res) => {
  const name = str(req.body.name, 80);
  const email = str(req.body.email, 200).toLowerCase();
  const password = req.body.password;
  if (!name || !isEmail(email) || typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Ad, geçerli bir e-posta ve en az 6 karakterli şifre gerekli.' });
  }

  try {
    const hash = bcrypt.hashSync(password, 10);
    const result = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)').run(name, email, hash);
    const userId = result.lastInsertRowid;
    db.prepare('INSERT INTO preferences (user_id) VALUES (?)').run(userId);
    seedUserWords(userId);
    res.status(201).json({ token: createSession(userId) });
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Bu e-posta adresi zaten kayıtlı. Giriş yapmayı deneyin.' });
    }
    console.error(error);
    res.status(500).json({ error: 'Kayıt sırasında bir hata oluştu.' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  const key = `${req.ip}|${email}`;
  if (tooManyAttempts(key)) {
    return res.status(429).json({ error: 'Çok fazla hatalı deneme. Lütfen 15 dakika sonra tekrar dene.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(String(req.body.password || ''), user.password_hash)) {
    recordFailure(key);
    return res.status(401).json({ error: 'E-posta veya şifre hatalı.' });
  }
  failedLogins.delete(key);

  const wordCount = db.prepare('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ?').get(user.id).c;
  if (wordCount === 0) seedUserWords(user.id);
  res.json({ token: createSession(user.id) });
});

// Tek tıkla demo hesabı. Demo hesabının şifresi rastgeledir; kimse bilmez.
// Ayarlar > Hesap bölümünden kendi e-posta ve şifreni vererek kalıcı hesaba çevrilebilir.
app.post('/api/auth/demo', (req, res) => {
  if (!ALLOW_DEMO) return res.status(403).json({ error: 'Demo girişi kapalı.' });

  let demoUser = db.prepare('SELECT * FROM users WHERE email = ? AND is_demo = 1').get(DEMO_EMAIL);
  if (!demoUser) {
    const hash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
    const result = db.prepare('INSERT INTO users (name, email, password_hash, is_demo) VALUES (?, ?, ?, 1)')
      .run('Öğrenci (Demo)', DEMO_EMAIL, hash);
    db.prepare('INSERT INTO preferences (user_id) VALUES (?)').run(result.lastInsertRowid);
    seedUserWords(result.lastInsertRowid);
    demoUser = { id: result.lastInsertRowid };
  }
  res.json({ token: createSession(demoUser.id) });
});

app.post('/api/auth/logout', auth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(bearer(req));
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json(userPayload(req.userId));
});

// --- Hesap ----------------------------------------------------
app.put('/api/account', auth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  const name = str(req.body.name, 80) || user.name;
  const email = (str(req.body.email, 200) || user.email).toLowerCase();
  const newPassword = req.body.newPassword || '';
  const currentPassword = String(req.body.currentPassword || '');

  if (!isEmail(email)) return res.status(400).json({ error: 'Geçerli bir e-posta adresi gir.' });
  if (newPassword && (typeof newPassword !== 'string' || newPassword.length < 6)) {
    return res.status(400).json({ error: 'Yeni şifre en az 6 karakter olmalı.' });
  }

  // Demo hesabı: şifresi bilinmediği için mevcut şifre istenmez, ama kalıcı hesaba çevirmek için
  // gerçek bir e-posta ve şifre zorunludur.
  if (user.is_demo) {
    if (email === DEMO_EMAIL || !newPassword) {
      return res.status(400).json({ error: 'Demo hesabını kalıcı yapmak için kendi e-postanı ve yeni bir şifre gir.' });
    }
  } else if ((newPassword || email !== user.email) && !bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(401).json({ error: 'Mevcut şifre hatalı.' });
  }

  try {
    const hash = newPassword ? bcrypt.hashSync(newPassword, 10) : user.password_hash;
    db.prepare('UPDATE users SET name = ?, email = ?, password_hash = ?, is_demo = 0 WHERE id = ?')
      .run(name, email, hash, req.userId);
    // Şifre değiştiyse diğer cihazlardaki oturumları kapat
    if (newPassword) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.userId, bearer(req));
    res.json(userPayload(req.userId));
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Bu e-posta adresi başka bir hesapta kayıtlı.' });
    }
    console.error(error);
    res.status(500).json({ error: 'Hesap güncellenemedi.' });
  }
});

app.delete('/api/account', auth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  if (!user.is_demo && !bcrypt.compareSync(String(req.body.password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'Şifre hatalı. Hesap silinmedi.' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(req.userId); // ON DELETE CASCADE: kelimeler, oturumlar, geçmiş
  res.json({ ok: true });
});

// --- Tercihler & istatistik -----------------------------------
app.put('/api/preferences', auth, (req, res) => {
  const goal = Number(req.body.goal);
  const exam = req.body.exam;
  const examDate = req.body.examDate || null;

  if (![10, 15, 20, 30].includes(goal) || !EXAMS.includes(exam)) {
    return res.status(400).json({ error: 'Geçersiz tercih.' });
  }
  if (examDate && !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
    return res.status(400).json({ error: 'Sınav tarihi YYYY-AA-GG biçiminde olmalı.' });
  }

  db.prepare(`
    INSERT INTO preferences (user_id, goal, exam, exam_date) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET goal = excluded.goal, exam = excluded.exam, exam_date = excluded.exam_date
  `).run(req.userId, goal, exam, examDate);
  res.json({ preferences: getPreferences(req.userId) });
});

app.get('/api/stats', auth, (req, res) => {
  const q = sql => db.prepare(sql).get(req.userId).c;
  const total = q('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ?');
  const dueToday = q(`SELECT COUNT(*) AS c FROM library_words WHERE user_id = ? AND next_review <= ${TODAY}`);
  const mastered = q('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ? AND interval_days >= 21');
  const { goal } = getPreferences(req.userId);

  res.json({
    total,
    dueToday,
    mastered,
    inProgress: total - mastered,
    reviewedToday: reviewedToday(req.userId),
    goal,
    streak: studyStreak(req.userId)
  });
});

// Son N günün günlük tekrar sayıları (grafik için)
app.get('/api/stats/history', auth, (req, res) => {
  const days = Math.min(60, Math.max(7, Number(req.query.days) || 14));
  const rows = db.prepare(`
    SELECT reviewed_on AS day, COUNT(*) AS reviews, SUM(quality >= 3) AS correct
    FROM review_log
    WHERE user_id = ? AND reviewed_on > date('now', 'localtime', ?)
    GROUP BY reviewed_on
  `).all(req.userId, `-${days} days`);
  const byDay = new Map(rows.map(r => [r.day, r]));

  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = byDay.get(key);
    out.push({ day: key, reviews: r ? r.reviews : 0, correct: r ? r.correct : 0 });
  }
  res.json(out);
});

// --- Kütüphane ------------------------------------------------
app.get('/api/library', auth, (req, res) => {
  const query = req.query.q ? `%${String(req.query.q).trim()}%` : null;
  const category = req.query.category;

  let sql = 'SELECT * FROM library_words WHERE user_id = ?';
  const params = [req.userId];
  if (query) {
    sql += ' AND (word LIKE ? OR translation LIKE ? OR example LIKE ?)';
    params.push(query, query, query);
  }
  if (category && category !== 'all') {
    sql += " AND (category = ? OR category = 'İkisine de')";
    params.push(category);
  }
  sql += ' ORDER BY id DESC';
  res.json(db.prepare(sql).all(...params));
});

function readWordBody(body, fallback = {}) {
  const pick = (k, max) => (body[k] !== undefined ? str(body[k], max) : (fallback[k] ?? ''));
  return {
    word: pick('word', 100),
    translation: pick('translation', 300),
    example: pick('example', 1000),
    phonetic: pick('phonetic', 100),
    synonyms: pick('synonyms', 300),
    collocation: pick('collocation', 300),
    part_of_speech: (body.partOfSpeech !== undefined ? str(body.partOfSpeech, 30) : fallback.part_of_speech) || 'adj.',
    level: (body.level !== undefined ? str(body.level, 10) : fallback.level) || 'B2',
    category: body.category !== undefined ? body.category : (fallback.category || 'YDS 2026/1')
  };
}

app.post('/api/library', auth, (req, res) => {
  const w = readWordBody(req.body);
  if (!w.word || !w.translation) return res.status(400).json({ error: 'Kelime ve Türkçe karşılığı zorunludur.' });
  if (!CATEGORIES.includes(w.category)) return res.status(400).json({ error: 'Geçersiz kategori.' });

  try {
    const r = db.prepare(`
      INSERT INTO library_words
      (user_id, word, phonetic, translation, part_of_speech, category, level, example, synonyms, collocation, next_review)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${TODAY})
    `).run(req.userId, w.word, w.phonetic, w.translation, w.part_of_speech, w.category, w.level, w.example, w.synonyms, w.collocation);
    res.status(201).json({ id: r.lastInsertRowid, ok: true });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Bu kelime kütüphanende zaten var.' });
    console.error(err);
    res.status(500).json({ error: 'Kelime eklenemedi.' });
  }
});

app.put('/api/library/:id', auth, (req, res) => {
  const existing = db.prepare('SELECT * FROM library_words WHERE id = ? AND user_id = ?').get(req.params.id, req.userId);
  if (!existing) return res.status(404).json({ error: 'Kelime bulunamadı.' });

  const w = readWordBody(req.body, existing);
  if (!w.word || !w.translation) return res.status(400).json({ error: 'Kelime ve Türkçe karşılığı boş olamaz.' });
  if (!CATEGORIES.includes(w.category)) return res.status(400).json({ error: 'Geçersiz kategori.' });

  try {
    db.prepare(`
      UPDATE library_words
      SET word = ?, translation = ?, example = ?, phonetic = ?, synonyms = ?, collocation = ?,
          part_of_speech = ?, level = ?, category = ?
      WHERE id = ? AND user_id = ?
    `).run(w.word, w.translation, w.example, w.phonetic, w.synonyms, w.collocation,
      w.part_of_speech, w.level, w.category, existing.id, req.userId);
    res.json(db.prepare('SELECT * FROM library_words WHERE id = ?').get(existing.id));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Bu kelime kütüphanende zaten var.' });
    console.error(err);
    res.status(500).json({ error: 'Kelime güncellenemedi.' });
  }
});

app.post('/api/library/import-text', auth, (req, res) => {
  const text = typeof req.body.text === 'string' ? req.body.text : '';
  const category = req.body.category || 'YDS 2026/1';
  if (!text.trim()) return res.status(400).json({ error: 'İçe aktarılacak metin boş olamaz.' });
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Geçersiz kategori.' });

  const insert = db.prepare(`
    INSERT OR IGNORE INTO library_words (user_id, word, translation, example, category, level, part_of_speech, next_review)
    VALUES (?, ?, ?, ?, ?, 'B2', 'adj.', ${TODAY})
  `);
  let added = 0;
  let skipped = 0;
  let invalid = 0;
  db.transaction(() => {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith('#') || line.trim().startsWith('//')) continue;
      const parsed = parseWordLine(line);
      if (!parsed) { invalid++; continue; }
      const r = insert.run(req.userId, parsed.word.slice(0, 100), parsed.translation.slice(0, 300), parsed.example.slice(0, 1000), category);
      if (r.changes > 0) added++; else skipped++;
    }
  })();

  const total = db.prepare('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ?').get(req.userId).c;
  res.json({ ok: true, added, skipped, invalid, total });
});

app.delete('/api/library/:id', auth, (req, res) => {
  db.prepare('DELETE FROM library_words WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
  res.json({ ok: true });
});

// --- Aralıklı tekrar (SM-2) -----------------------------------
// Varsayılan: bugün tekrarı gelen kelimelerden, günlük hedefin kalanı kadar.
// ?extra=1 → hedef dolsa da devam etmek isteyenler için 20 kelime daha (önce vadesi gelenler, sonra yaklaşanlar).
// ?category=YÖKDİL Fen → yalnızca o kategori (+ "İkisine de").
app.get('/api/study/queue', auth, (req, res) => {
  const { goal } = getPreferences(req.userId);
  const done = reviewedToday(req.userId);
  const remaining = Math.max(0, goal - done);
  const extra = req.query.extra === '1';
  const category = req.query.category && req.query.category !== 'all' ? req.query.category : null;

  const catSql = category ? " AND (category = ? OR category = 'İkisine de')" : '';
  const params = category ? [req.userId, category] : [req.userId];

  const dueCount = db.prepare(
    `SELECT COUNT(*) AS c FROM library_words WHERE user_id = ? AND next_review <= ${TODAY}${catSql}`
  ).get(...params).c;

  let words;
  if (extra) {
    words = db.prepare(`
      SELECT * FROM library_words WHERE user_id = ?${catSql}
      ORDER BY (next_review <= ${TODAY}) DESC, next_review ASC, repetition_number ASC
      LIMIT 20
    `).all(...params);
  } else {
    words = db.prepare(`
      SELECT * FROM library_words WHERE user_id = ? AND next_review <= ${TODAY}${catSql}
      ORDER BY repetition_number ASC, next_review ASC
      LIMIT ?
    `).all(...params, remaining);
  }

  res.json({ words, goal, reviewedToday: done, remaining, dueCount, extra, category });
});

app.post('/api/study/review', auth, (req, res) => {
  const source = req.body.source === 'quiz' ? 'quiz' : 'study';
  const updated = applyReview(req.userId, req.body.wordId, req.body.quality, source);
  if (!updated) return res.status(404).json({ error: 'Kelime bulunamadı.' });
  res.json({ ...updated, reviewedToday: reviewedToday(req.userId) });
});

// --- Alıştırma / quiz -----------------------------------------
const shuffle = arr => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

app.get('/api/practice/questions', auth, (req, res) => {
  const allWords = db.prepare(
    'SELECT id, word, translation, example, part_of_speech, category FROM library_words WHERE user_id = ?'
  ).all(req.userId);
  if (allWords.length < 4) return res.json([]);

  const selected = shuffle(allWords).slice(0, 10);
  const questions = selected.map((target, idx) => {
    const distractors = shuffle(allWords.filter(w => w.id !== target.id && w.word.toLowerCase() !== target.word.toLowerCase())).slice(0, 3);
    const options = shuffle([
      { text: target.word, isCorrect: true },
      ...distractors.map(d => ({ text: d.word, isCorrect: false }))
    ]);

    const regex = new RegExp(`\\b${escapeRegExp(target.word)}\\b`, 'gi');
    let question;
    let hint;
    if (target.example && regex.test(target.example)) {
      question = target.example.replace(regex, '________');
      hint = `Anlamı: "${target.translation}" olan kelimeyi seçin.`;
    } else {
      question = `"${target.translation}" anlamına gelen İngilizce akademik kelime hangisidir?`;
      hint = `Kelime türü: ${target.part_of_speech} · Kategori: ${target.category}`;
    }

    return {
      index: idx + 1,
      total: selected.length,
      wordId: target.id,
      category: target.category,
      question,
      correctWord: target.word,
      translation: target.translation,
      hint,
      options: options.map((o, i) => ({ letter: String.fromCharCode(65 + i), text: o.text, isCorrect: o.isCorrect }))
    };
  });
  res.json(questions);
});

// Quiz bitince sonucu kaydeder; yanlış bilinen kelimeler SM-2'de "hatırlamadım" sayılır ve yarın tekrar gelir.
app.post('/api/practice/results', auth, (req, res) => {
  const answers = Array.isArray(req.body.answers) ? req.body.answers.slice(0, 50) : [];
  if (!answers.length) return res.status(400).json({ error: 'Cevap listesi boş.' });

  const score = answers.filter(a => a.correct).length;
  db.prepare('INSERT INTO quiz_results (user_id, score, total) VALUES (?, ?, ?)').run(req.userId, score, answers.length);

  const wrongIds = answers.filter(a => !a.correct).map(a => Number(a.wordId)).filter(Boolean);
  for (const id of wrongIds) applyReview(req.userId, id, 1, 'quiz');

  res.json({ ok: true, score, total: answers.length, sentToReview: wrongIds.length });
});

app.get('/api/practice/results', auth, (req, res) => {
  const recent = db.prepare(
    'SELECT score, total, created_at FROM quiz_results WHERE user_id = ? ORDER BY id DESC LIMIT 5'
  ).all(req.userId);
  const best = db.prepare(
    'SELECT score, total FROM quiz_results WHERE user_id = ? ORDER BY (score * 1.0 / total) DESC, id DESC LIMIT 1'
  ).get(req.userId) || null;
  const count = db.prepare('SELECT COUNT(*) AS c FROM quiz_results WHERE user_id = ?').get(req.userId).c;
  res.json({ recent, best, count });
});

// Bilinmeyen API adresleri JSON 404 döner; diğer her şey tek sayfalık arayüze gider.
app.use('/api', (req, res) => res.status(404).json({ error: 'Bulunamadı.' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// -------------------------------------------------------------
// SUNUCUYU BAŞLAT (3000 doluysa 3001'i dener)
// -------------------------------------------------------------
function start(port = Number(process.env.PORT) || 3000, retried = false) {
  const server = app.listen(port, () => {
    console.log('\n=============================================');
    console.log(' 🚀 Wordly sunucusu çalışıyor');
    console.log(` 🌐 http://localhost:${port}`);
    console.log('=============================================\n');
  });
  server.on('error', err => {
    if (err.code === 'EADDRINUSE' && !retried) {
      console.log(`⚠️ Port ${port} dolu, ${port + 1} deneniyor...`);
      start(port + 1, true);
    } else {
      throw err;
    }
  });
  return server;
}

if (require.main === module) start();

module.exports = { app, start };
