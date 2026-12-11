# 🎓 Wordly - Akademik Kelime & SRS (Aralıklı Tekrar) Uygulaması

YDS, YÖKDİL, TOEFL ve IELTS hazırlığı için geliştirilmiş, **SuperMemo SM-2 Aralıklı Tekrar (Spaced Repetition)** algoritması ile güçlendirilmiş tam kapsamlı web uygulaması.

---

## ✨ Özellikler

- 🧠 **SuperMemo SM-2 Aralıklı Tekrar:** Kelimeler unutulma eğrisine göre tam zamanında tekrar havuzuna gelir.
- 🎯 **Günlük hedef:** Tekrar kuyruğu günlük hedefin (10/15/20/30) kadar kelime getirir; hedef dolunca istersen ek tekrar yaparsın.
- 🔥 **Seri ve çalışma geçmişi:** Üst üste çalıştığın gün sayısı ve son 14 günün tekrar grafiği.
- 📇 **Kelime kartları:** 140 hazır kelime (100 YDS + 40 YÖKDİL Fen), her biri telaffuz, eş anlamlılar, kalıp kullanım ve örnek cümleyle. Sesli telaffuz (TTS).
- ✅ **Alıştırma testi:** Kütüphaneden 10 soruluk test; örnek cümlelerden boşluk doldurma soruları. Sonuçlar kaydedilir, yanlış bilinen kelimeler ertesi gün tekrar gelir.
- ⚡ **Odaklanma modu:** Pomodoro zamanlayıcılı kart çalışması ve 60 saniyelik kelime sprinti (klavye kısayollarıyla).
- 📚 **Kütüphane:** Arama, kategori filtresi, kelime ekleme / düzenleme / silme, toplu TXT içe aktarma.
- ⚙️ **Ayarlar:** Günlük hedef, sınav ve sınav tarihi (geri sayım), ad/e-posta/şifre değiştirme, hesap silme, karanlık mod.
- 🔒 **Güvenlik:** bcrypt ile şifre saklama, 30 gün sonra dolan oturumlar, çıkışta oturumun sunucuda kapanması, hatalı giriş sınırı.
- 🚀 **Demo hesabı:** Tek tıkla dene; beğenirsen Ayarlar'dan kendi e-posta ve şifrenle kalıcı hesaba çevir (ilerleme korunur).

---

## 🚀 Projeyi Çalıştırma

**Gereksinim:** [Node.js](https://nodejs.org) 20 veya üzeri.

### 0. İndirin ve kurun
```bash
git clone https://github.com/ozgekeskin/wordly.git
cd wordly
npm install
```
Veritabanı (`data/wordly.db`) ilk çalıştırmada otomatik oluşur ve hazır kelime listesi yüklenir.

### 1. Web Uygulamasını Başlatın
```bash
npm start
```

Sunucu başladıktan sonra tarayıcınızda açın:
👉 **[http://localhost:3000](http://localhost:3000)** *(Port meşgulse otomatik olarak 3001'e geçer.)*

> Windows PowerShell'de `npm` betik hatası verirse `npm.cmd start` şeklinde çalıştırın.

---

### 2. Otomatik Testleri Çalıştırma
```bash
npm test
```
Testler bellek içi geçici bir veritabanında çalışır; `data/wordly.db`'ye dokunmaz.

---

### 3. Terminal CLI Üzerinden Çalışma
```bash
npm run cli
```

---

## 📁 Proje Dosya Yapısı

```
PROJE/
├── server.js            # Express sunucusu, REST API, otomatik port
├── db.js                # SQLite şeması ve tohum verisi (CLI/test/script'ler kullanır)
├── package.json
├── public/              # Tarayıcıya sunulan arayüz
│   ├── index.html       # Dashboard, Flashcards, Quiz, Kütüphane, Ayarlar
│   ├── style.css        # Stiller, animasyonlar, karanlık mod
│   └── script.js        # API çağrıları, SRS döngüsü, TTS, sınav motoru
├── data/
│   ├── seeds.json       # YDS / YÖKDİL kelime havuzu (yeni kullanıcılara yüklenir)
│   ├── kelimeler.txt    # import:list için ham kelime listesi
│   ├── ornek_kelimeler.txt
│   └── wordly.db        # Yerel veritabanı (git'e gönderilmez, ilk çalıştırmada oluşur)
├── scripts/
│   ├── cli.js           # Terminalden kelime çalışma (npm run cli)
│   ├── import_txt.js    # TXT'den kelime aktarma (npm run import:txt -- dosya.txt [userId] [kategori])
│   └── import_list.js   # data/kelimeler.txt → seeds.json + tüm kullanıcılar (npm run import:list)
└── test/
    └── test.js          # Birim testleri (şema, auth, SM-2)
```

### Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3000` | Sunucu portu (doluysa bir sonrakini dener) |
| `WORDLY_DB` | `data/wordly.db` | Veritabanı dosyası (testler `:memory:` kullanır) |
| `ALLOW_DEMO` | `true` | `false` yapılırsa demo girişi kapanır (internete açarken önerilir) |
