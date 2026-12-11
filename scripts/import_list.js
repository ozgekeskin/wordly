// data/kelimeler.txt ("Kelime - Anlam" satırları) içindeki yeni kelimeleri seeds.json'a ekler
// ve tüm mevcut kullanıcıların kütüphanesine işler.
// seeds.json'daki mevcut bilgiler (örnek cümle, telaffuz, eş anlamlılar...) korunur.
// Kullanım: npm run import:list
const fs = require('fs');
const path = require('path');
const { db, initDb, seedUserWords } = require('../db.js');

const LIST_PATH = path.join(__dirname, '..', 'data', 'kelimeler.txt');
const SEEDS_PATH = path.join(__dirname, '..', 'data', 'seeds.json');

initDb();

const lines = fs.readFileSync(LIST_PATH, 'utf-8').split(/\r?\n/).filter(l => l.trim() && l.includes(' - '));
const seeds = fs.existsSync(SEEDS_PATH) ? JSON.parse(fs.readFileSync(SEEDS_PATH, 'utf-8')) : [];
const known = new Set(seeds.map(s => s.word.toLowerCase()));

let newWords = 0;
for (const line of lines) {
  const [rawWord, translation] = line.split(' - ').map(s => s.trim());
  if (!rawWord || !translation) continue;
  const word = rawWord.charAt(0).toUpperCase() + rawWord.slice(1);
  if (known.has(word.toLowerCase())) continue;
  seeds.push({ word, translation, category: 'YDS 2026/1', level: 'B2', part_of_speech: 'adj.', phonetic: '', synonyms: '', collocation: '', example: '' });
  known.add(word.toLowerCase());
  newWords++;
}

fs.writeFileSync(SEEDS_PATH, JSON.stringify(seeds, null, 2) + '\n');

const users = db.prepare('SELECT id FROM users').all();
for (const u of users) seedUserWords(u.id);

console.log(`✅ ${lines.length} satır okundu, seeds.json'a ${newWords} yeni kelime eklendi (toplam ${seeds.length}).`);
for (const u of users) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM library_words WHERE user_id = ?').get(u.id).c;
  console.log(`👤 Kullanıcı ID ${u.id}: ${count} kelime`);
}
