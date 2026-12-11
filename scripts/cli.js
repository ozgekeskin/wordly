const readline = require('node:readline/promises');
const { stdin: input, stdout: output } = require('node:process');
const { db, initDb, seedUserWords, applyReview, reviewedToday, studyStreak } = require('../db.js');

initDb();
const rl = readline.createInterface({ input, output });

async function main() {
  // Ensure at least 1 user exists for CLI interaction
  let user = db.prepare('SELECT * FROM users LIMIT 1').get();
  if (!user) {
    const res = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)').run(
      'CLI Kullanıcısı',
      'cli@wordly.local',
      'cli_hash'
    );
    db.prepare('INSERT INTO preferences (user_id) VALUES (?)').run(res.lastInsertRowid);
    seedUserWords(res.lastInsertRowid);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(res.lastInsertRowid);
  }

  while (true) {
    console.log('\n========================================');
    console.log(`   📖 Wordly Terminal CLI (${user.name})`);
    console.log('========================================');
    console.log('1. 🔍 Kelime Ara');
    console.log('2. ➕ Yeni Kelime Ekle');
    console.log('3. 🧠 Aralıklı Tekrar Kartları (SRS Flashcards)');
    console.log('4. 📊 Öğrenme & Tekrar İstatistikleri');
    console.log('5. 🚪 Çıkış');
    console.log('----------------------------------------');

    const choice = (await rl.question('Seçiminiz (1-5): ')).trim();

    if (choice === '1') {
      const q = await rl.question('Aranacak kelime veya anlam: ');
      const results = db.prepare(`
        SELECT * FROM library_words 
        WHERE user_id = ? AND (word LIKE ? OR translation LIKE ?)
      `).all(user.id, `%${q}%`, `%${q}%`);

      if (results.length === 0) {
        console.log('Sonuç bulunamadı.');
      } else {
        console.table(results.map(r => ({
          Kelime: r.word,
          Tür: r.part_of_speech,
          Anlam: r.translation,
          Tekrar: `${r.interval_days} gün sonra`
        })));
      }
    } else if (choice === '2') {
      const word = await rl.question('İngilizce kelime: ');
      const translation = await rl.question('Türkçe karşılığı: ');
      const example = await rl.question('Örnek cümle: ');
      const category = await rl.question('Kategori (YDS / YÖKDİL): ') || 'YDS 2026/1';

      if (word && translation) {
        try {
          db.prepare(`
            INSERT INTO library_words (user_id, word, translation, example, category, next_review)
            VALUES (?, ?, ?, ?, ?, date('now', 'localtime'))
          `).run(user.id, word.trim(), translation.trim(), example.trim(), category.trim());
          console.log(`✅ "${word}" kütüphaneye başarıyla eklendi!`);
        } catch (e) {
          console.log('Hata: ' + e.message);
        }
      }
    } else if (choice === '3') {
      const queue = db.prepare(`
        SELECT * FROM library_words 
        WHERE user_id = ? AND next_review <= date('now', 'localtime')
        LIMIT 5
      `).all(user.id);

      if (queue.length === 0) {
        console.log('🎉 Bugün tekrar bekleyen kelime yok! Harika!');
      } else {
        for (const item of queue) {
          console.log('\n----------------------------------------');
          console.log(`🔤 KELİME: \x1b[1m\x1b[36m${item.word.toUpperCase()}\x1b[0m (${item.part_of_speech}) ${item.phonetic || ''}`);
          await rl.question('👉 Anlamını görmek için ENTER tuşuna bas...');
          console.log(`📖 Anlamı: ${item.translation}`);
          if (item.example) console.log(`💬 Örnek: "${item.example}"`);

          console.log('\nBu kelimeyi ne kadar hatırladın?');
          console.log('  1 = Hatırlamadım (Tekrar 1 gün)');
          console.log('  3 = Zorlandım');
          console.log('  5 = Kolaydı');

          const answer = parseInt(await rl.question('Puanın (1/3/5): '), 10);
          const grade = [1, 3, 5].includes(answer) ? answer : 3;
          const updated = applyReview(user.id, item.id, grade, 'study');
          console.log(`✔️ Güncellendi! Sonraki tekrar: ${updated.interval_days} gün sonra (${updated.next_review}).`);
        }
      }
    } else if (choice === '4') {
      const total = db.prepare('SELECT COUNT(*) as c FROM library_words WHERE user_id = ?').get(user.id).c;
      const due = db.prepare("SELECT COUNT(*) as c FROM library_words WHERE user_id = ? AND next_review <= date('now', 'localtime')").get(user.id).c;
      console.log('\n--- 📊 İstatistikler ---');
      console.log(`Toplam Kelime Sayısı: ${total}`);
      console.log(`Bugün Tekrar Bekleyen: ${due}`);
      console.log(`Bugün Tekrar Edilen: ${reviewedToday(user.id)}`);
      console.log(`Çalışma Serisi: ${studyStreak(user.id)} gün 🔥`);
    } else if (choice === '5') {
      console.log('Görüşmek üzere! 👋');
      rl.close();
      process.exit(0);
    }
  }
}

main().catch(console.error);
