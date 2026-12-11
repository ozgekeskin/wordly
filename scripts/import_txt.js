const fs = require('fs');
const path = require('path');
const { db, initDb, parseWordLine } = require('../db.js');

initDb();

/**
 * TXT Import Script
 * Usage: node import_txt.js [filePath] [userId] [category]
 * 
 * Supported line formats in TXT:
 * 1) word - translation - example
 * 2) word : translation
 * 3) word \t translation \t example
 * 4) word, translation, example
 */

function importFromFile(filePath, targetUserId = null, category = 'YDS 2026/1') {
  if (!fs.existsSync(filePath)) {
    console.error(`❌ Dosya bulunamadı: ${filePath}`);
    process.exit(1);
  }

  // Get user
  let user;
  if (targetUserId) {
    user = db.prepare('SELECT id, name FROM users WHERE id = ?').get(targetUserId);
  } else {
    user = db.prepare('SELECT id, name FROM users ORDER BY id ASC LIMIT 1').get();
  }

  if (!user) {
    console.error('❌ Veritabanında kullanıcı bulunamadı. Lütfen önce bir hesap oluşturun.');
    process.exit(1);
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split(/\r?\n/);

  console.log(`\n======================================================`);
  console.log(` 📥 Toplu Kelime İçe Aktarma Başlatılıyor...`);
  console.log(` 👤 Kullanıcı: ${user.name} (ID: ${user.id})`);
  console.log(` 🏷️  Kategori:  ${category}`);
  console.log(` 📄 Toplam Satır: ${lines.length}`);
  console.log(`======================================================\n`);

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO library_words 
    (user_id, word, translation, example, category, level, part_of_speech, next_review)
    VALUES (?, ?, ?, ?, ?, 'B2', 'adj.', date('now', 'localtime'))
  `);

  let addedCount = 0;
  let skippedCount = 0;

  const insertMany = db.transaction((items) => {
    for (const item of items) {
      const res = insertStmt.run(user.id, item.word, item.translation, item.example, category);
      if (res.changes > 0) {
        addedCount++;
      } else {
        skippedCount++;
      }
    }
  });

  const parsedItems = [];
  for (const line of lines) {
    const parsed = parseWordLine(line);
    if (parsed) parsedItems.push(parsed);
  }

  insertMany(parsedItems);

  console.log(`✅ İçe Aktarma Tamamlandı!`);
  console.log(`   ➕ Yeni Eklenen: ${addedCount} kelime`);
  console.log(`   ⏭️  Atlanan/Zaten Var Olan: ${skippedCount} kelime`);
  console.log(`   📊 Veritabanındaki Güncel Kelime Sayısı: ${db.prepare('SELECT COUNT(*) as c FROM library_words WHERE user_id = ?').get(user.id).c}\n`);
}

// Read CLI arguments
const targetFile = process.argv[2] || path.join(__dirname, '..', 'data', 'ornek_kelimeler.txt');
const userId = process.argv[3] ? parseInt(process.argv[3]) : null;
const category = process.argv[4] || 'YDS 2026/1';

if (require.main === module) {
  // If sample file doesn't exist, create one as an example
  if (!fs.existsSync(targetFile) && targetFile.endsWith('ornek_kelimeler.txt')) {
    fs.writeFileSync(targetFile, `# Örnek Kelime Listesi (word - translation - example)
abandon - terk etmek, vazgeçmek - They had to abandon the sinking ship.
abundant - bol, bereketli - The region has abundant natural resources.
accurate - doğru, kesin - We need accurate data before making a decision.
acquire - edinmek, kazanmak - She acquired a good knowledge of English.
adapt - uyum sağlamak, adapte olmak - Animals must adapt to extreme weather conditions.
adequate - yeterli, kafi - The supply of food was adequate for the winter.
adversity - güçlük, sıkıntı, felaket - Courage is tested in times of adversity.
ambiguous - belirsiz, birden çok anlama gelen - His reply was ambiguous and left us confused.
anticipate - beklemek, ummak, önceden sezmek - We anticipate a sharp increase in sales.
approximate - yaklaşık, tahmini - The approximate cost of the project is ten thousand dollars.
`);
    console.log(`ℹ️ Örnek TXT şablonu oluşturuldu: ${targetFile}`);
  }

  importFromFile(targetFile, userId, category);
}

module.exports = { importFromFile };
