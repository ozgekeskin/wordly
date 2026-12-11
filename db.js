// Wordly veritabanı katmanı: şema, göçler (migration), tohum verisi ve SM-2.
// server.js, scripts/ ve test/ hepsi bu dosyayı kullanır; şema yalnızca burada tanımlıdır.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// Testler WORDLY_DB=':memory:' vererek gerçek veritabanına dokunmadan çalışır.
const DB_PATH = process.env.WORDLY_DB || path.join(__dirname, 'data', 'wordly.db');
const SEEDS_PATH = path.join(__dirname, 'data', 'seeds.json');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Tarihler bilgisayarın yerel saatine göre (Türkiye'de gece 00:00-03:00 arası UTC kayması olmasın).
const TODAY = "date('now', 'localtime')";

const SESSION_DAYS = 30;
const EXAMS = ['YDS 2026/1', 'YÖKDİL Fen', 'TOEFL / IELTS', 'Genel Akademik'];
const CATEGORIES = ['YDS 2026/1', 'YÖKDİL Fen', 'İkisine de', 'Genel Akademik'];
const DEFAULT_EXAM_DATES = {
  'YDS 2026/1': '2027-04-04',
  'YÖKDİL Fen': '2027-03-28'
};

function addColumn(sql) {
  try { db.exec(sql); } catch (e) { /* sütun zaten var */ }
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS preferences (
        user_id INTEGER PRIMARY KEY,
        goal INTEGER NOT NULL DEFAULT 20,
        exam TEXT NOT NULL DEFAULT 'YDS 2026/1',
        exam_date TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS library_words (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        word TEXT NOT NULL,
        phonetic TEXT,
        translation TEXT NOT NULL,
        part_of_speech TEXT NOT NULL DEFAULT 'adj.',
        category TEXT NOT NULL DEFAULT 'YDS 2026/1',
        level TEXT NOT NULL DEFAULT 'B2',
        example TEXT NOT NULL DEFAULT '',
        synonyms TEXT DEFAULT '',
        collocation TEXT DEFAULT '',
        ease_factor REAL NOT NULL DEFAULT 2.5,
        interval_days INTEGER NOT NULL DEFAULT 0,
        repetition_number INTEGER NOT NULL DEFAULT 0,
        next_review TEXT DEFAULT (date('now', 'localtime')),
        last_reviewed_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, word),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Her tekrar (kart puanlama, quiz cevabı) buraya yazılır: günlük hedef, grafik ve seri bundan hesaplanır.
    CREATE TABLE IF NOT EXISTS review_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        word_id INTEGER,
        quality INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'study',
        reviewed_on TEXT NOT NULL DEFAULT (date('now', 'localtime')),
        reviewed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (word_id) REFERENCES library_words(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_log_user_day ON review_log(user_id, reviewed_on);

    CREATE TABLE IF NOT EXISTS quiz_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        score INTEGER NOT NULL,
        total INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Tek seferlik veri göçlerinin çalışıp çalışmadığını tutar.
    CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT
    );
  `);

  // Eski veritabanları için eksik sütunlar
  addColumn("ALTER TABLE library_words ADD COLUMN phonetic TEXT");
  addColumn("ALTER TABLE library_words ADD COLUMN synonyms TEXT DEFAULT ''");
  addColumn("ALTER TABLE library_words ADD COLUMN collocation TEXT DEFAULT ''");
  addColumn("ALTER TABLE library_words ADD COLUMN repetition_number INTEGER NOT NULL DEFAULT 0");
  addColumn("ALTER TABLE library_words ADD COLUMN last_reviewed_at TEXT");
  addColumn("ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0");
  addColumn("ALTER TABLE preferences ADD COLUMN exam_date TEXT");

  // "Abandon" ile "abandon" aynı kelime sayılsın (büyük/küçük harf duyarsız tekillik)
  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_library_user_word_nocase ON library_words(user_id, word COLLATE NOCASE)');
  } catch (e) {
    console.warn('⚠️ Büyük/küçük harf farkıyla tekrar eden kelimeler var; harf duyarsız tekillik eklenemedi.');
  }

  runMigrations();
  cleanupExpiredSessions();
}

function migrationDone(key) {
  return !!db.prepare('SELECT 1 FROM meta WHERE key = ?').get(key);
}
function markMigration(key) {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, datetime(\'now\'))').run(key);
}

function runMigrations() {
  // v2: eski sabit şifreli demo hesabını "demo" olarak işaretle
  if (!migrationDone('v2_demo_flag')) {
    db.prepare("UPDATE users SET is_demo = 1 WHERE email = 'demo@wordly.local'").run();
    markMigration('v2_demo_flag');
  }

  // v2: tohum listesine sonradan eklenen kelimeleri (YÖKDİL Fen seti vb.) mevcut kullanıcılara bir kez ekle
  if (!migrationDone('v2_seed_new_words')) {
    for (const u of db.prepare('SELECT id FROM users').all()) seedUserWords(u.id);
    markMigration('v2_seed_new_words');
  }

  // v2: tekrar geçmişi tablosundan önceki çalışmalar için, her kelimenin son tekrarını geçmişe bir kez yaz
  // (grafik ve seri eski çalışmaları da göstersin). last_reviewed_at eskiden UTC yazılıyordu.
  if (!migrationDone('v2_backfill_history')) {
    db.prepare(`
      INSERT INTO review_log (user_id, word_id, quality, source, reviewed_on, reviewed_at)
      SELECT user_id, id, CASE WHEN repetition_number > 0 THEN 4 ELSE 1 END, 'study',
             date(last_reviewed_at, 'localtime'), datetime(last_reviewed_at, 'localtime')
      FROM library_words WHERE last_reviewed_at IS NOT NULL
    `).run();
    markMigration('v2_backfill_history');
  }

  // Her açılışta: tohum listesindeki örnek cümle, telaffuz vb. bilgileri boş kalan kelimelere doldur.
  // Kullanıcının kendi girdiği değerlerin üzerine yazmaz.
  enrichFromSeeds();
}

function loadSeeds() {
  if (!fs.existsSync(SEEDS_PATH)) return [];
  return JSON.parse(fs.readFileSync(SEEDS_PATH, 'utf-8'));
}

function seedUserWords(userId) {
  const seeds = loadSeeds();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO library_words
    (user_id, word, phonetic, translation, part_of_speech, category, level, example, synonyms, collocation, next_review)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${TODAY})
  `);
  db.transaction(() => {
    for (const s of seeds) {
      insert.run(
        userId, s.word, s.phonetic || '', s.translation,
        s.part_of_speech || 'adj.', s.category || 'YDS 2026/1', s.level || 'B2',
        s.example || '', s.synonyms || '', s.collocation || ''
      );
    }
  })();
}

function enrichFromSeeds() {
  const seeds = loadSeeds();
  const fields = ['phonetic', 'example', 'synonyms', 'collocation'];
  const stmts = fields.map(f => db.prepare(
    `UPDATE library_words SET ${f} = ? WHERE word = ? COLLATE NOCASE AND (${f} IS NULL OR ${f} = '')`
  ));
  const pos = db.prepare(
    "UPDATE library_words SET part_of_speech = ? WHERE word = ? COLLATE NOCASE AND part_of_speech IN ('adj.', 'akademik')"
  );
  db.transaction(() => {
    for (const s of seeds) {
      fields.forEach((f, i) => { if (s[f]) stmts[i].run(s[f], s.word); });
      if (s.part_of_speech) pos.run(s.part_of_speech, s.word);
    }
  })();
}

function cleanupExpiredSessions() {
  db.prepare(`DELETE FROM sessions WHERE created_at < datetime('now', '-${SESSION_DAYS} days')`).run();
}

// SuperMemo SM-2. quality: 1 (hatırlamadım), 3 (zorlandım), 5 (kolaydı)
function sm2(word, quality) {
  const q = Math.max(0, Math.min(5, Number(quality) || 0));
  let { ease_factor, interval_days, repetition_number } = word;

  if (q >= 3) {
    if (repetition_number === 0) interval_days = 1;
    else if (repetition_number === 1) interval_days = 6;
    else interval_days = Math.round(interval_days * ease_factor);
    repetition_number += 1;
    ease_factor = Math.max(1.3, ease_factor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  } else {
    repetition_number = 0;
    interval_days = 1;
  }
  return { ease_factor, interval_days, repetition_number, quality: q };
}

// Bir kelimeyi puanlar, SM-2 ile yeni tarihini hesaplar ve tekrar geçmişine yazar.
function applyReview(userId, wordId, quality, source = 'study') {
  const word = db.prepare('SELECT * FROM library_words WHERE id = ? AND user_id = ?').get(wordId, userId);
  if (!word) return null;

  const r = sm2(word, quality);
  db.transaction(() => {
    db.prepare(`
      UPDATE library_words
      SET ease_factor = ?, interval_days = ?, repetition_number = ?,
          next_review = date('now', 'localtime', ?), last_reviewed_at = datetime('now', 'localtime')
      WHERE id = ? AND user_id = ?
    `).run(r.ease_factor, r.interval_days, r.repetition_number, `+${r.interval_days} days`, wordId, userId);
    db.prepare('INSERT INTO review_log (user_id, word_id, quality, source) VALUES (?, ?, ?, ?)')
      .run(userId, wordId, r.quality, source);
  })();

  return db.prepare('SELECT id, next_review, interval_days, ease_factor, repetition_number FROM library_words WHERE id = ?').get(wordId);
}

// Bugün tekrar edilen farklı kelime sayısı (günlük hedef için)
function reviewedToday(userId) {
  return db.prepare(
    `SELECT COUNT(DISTINCT word_id) AS c FROM review_log WHERE user_id = ? AND reviewed_on = ${TODAY} AND source = 'study'`
  ).get(userId).c;
}

// Üst üste kaç gün çalışıldı (bugün henüz çalışılmadıysa dünden geriye sayar)
function studyStreak(userId) {
  const days = new Set(db.prepare(
    `SELECT DISTINCT reviewed_on AS d FROM review_log WHERE user_id = ? AND reviewed_on >= date('now', 'localtime', '-400 days')`
  ).all(userId).map(r => r.d));

  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const cursor = new Date();
  if (!days.has(fmt(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(fmt(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}


// Kelime satırını (TXT) ayrıştırır: "kelime - anlam - örnek", "kelime : anlam", sekme, ";" veya ","
function parseWordLine(line) {
  const clean = line.trim();
  if (!clean || clean.startsWith('#') || clean.startsWith('//')) return null;
  let parts = [];
  if (clean.includes(' - ')) parts = clean.split(' - ');
  else if (clean.includes('\t')) parts = clean.split('\t');
  else if (clean.includes(':')) parts = clean.split(':');
  else if (clean.includes(';')) parts = clean.split(';');
  else if (clean.includes(',')) parts = clean.split(',');
  if (parts.length < 2) return null;
  const word = parts[0].trim();
  const translation = parts[1].trim();
  const example = parts.slice(2).join(' - ').trim();
  return word && translation ? { word, translation, example } : null;
}

module.exports = {
  parseWordLine,
  db,
  initDb,
  seedUserWords,
  enrichFromSeeds,
  sm2,
  applyReview,
  reviewedToday,
  studyStreak,
  DB_PATH,
  TODAY,
  SESSION_DAYS,
  EXAMS,
  CATEGORIES,
  DEFAULT_EXAM_DATES
};
