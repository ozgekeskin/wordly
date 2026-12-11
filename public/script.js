const API = '/api';
let token = localStorage.getItem('wordlyToken');

// -------------------------------------------------------------
// GENEL YARDIMCILAR
// -------------------------------------------------------------
const $ = sel => document.querySelector(sel);
const $$ = sel => document.querySelectorAll(sel);

// Kullanıcıdan / TXT'den gelen her metin ekrana HTML olarak basılmadan önce buradan geçer.
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const escapeRegExp = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Örnek cümlede kelimeyi kalın gösterir (önce kaçış, sonra vurgu).
function highlight(sentence, word) {
  const safe = esc(sentence);
  if (!word) return safe;
  return safe.replace(new RegExp(`\\b(${escapeRegExp(esc(word))})\\b`, 'gi'), '<strong>$1</strong>');
}

function formatDay(iso, opts = { day: 'numeric', month: 'short' }) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('tr-TR', opts);
}

// -------------------------------------------------------------
// DURUM
// -------------------------------------------------------------
const labels = {
  dashboard: 'Genel Bakış',
  study: 'Kelime Çalış',
  focus: 'Odaklanma Modu',
  practice: 'Alıştırmalar',
  library: 'Kütüphanem',
  settings: 'Ayarlar'
};

const CATEGORY_TITLES = {
  all: 'Tüm Kelimeler',
  'YDS 2026/1': 'YDS Genel Akademik',
  'YÖKDİL Fen': 'YÖKDİL Fen Kelimeleri',
  'Genel Akademik': 'Genel Akademik'
};

let currentUser = null;
let preferences = { goal: 20, exam: 'YDS 2026/1', examDate: null };
let libraryWords = [];

let studyQueue = [];
let currentStudyIndex = 0;
let studyCategory = 'all';
let studyExtraMode = false;

let quizQuestions = [];
let currentQuizIndex = 0;
let quizScore = 0;
let quizAnswers = [];

// -------------------------------------------------------------
// API
// -------------------------------------------------------------
async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : {};

  if (response.status === 401 && token && !path.startsWith('/auth/') && !path.startsWith('/account')) {
    // Oturum süresi dolmuş: giriş ekranına dön
    clearSessionAndShowLogin('Oturumunun süresi doldu, lütfen tekrar giriş yap.');
  }
  if (!response.ok) throw new Error(data.error || 'Bir hata oluştu.');
  return data;
}

function clearSessionAndShowLogin(message = '') {
  token = null;
  localStorage.removeItem('wordlyToken');
  $('#app-shell').classList.remove('visible');
  $('#auth-screen').classList.remove('hidden');
  $('#auth-error').textContent = message;
}

// -------------------------------------------------------------
// KULLANICI & TERCİHLER
// -------------------------------------------------------------
function initials(name) {
  return (name || 'W').split(' ').filter(Boolean).map(p => p[0]).join('').slice(0, 2).toUpperCase();
}

function updateUser(user) {
  currentUser = user;
  $('#welcome-name').textContent = user.name.split(' ')[0];
  $('#sidebar-name').textContent = user.name;
  $('#sidebar-avatar').textContent = initials(user.name);
  $('#top-avatar').textContent = initials(user.name);
  fillAccountForm();
}

function updatePreferences() {
  $('#daily-goal').value = String(preferences.goal);
  $('#exam-choice').value = preferences.exam;
  $('#exam-date').value = preferences.examDate || '';
  $('#goal-display').textContent = preferences.goal;
  $('#top-exam').textContent = preferences.exam;
  $('#sidebar-exam').textContent = `${preferences.exam.split(' ')[0]} Hazırlık`;

  // Sınav geri sayımı (tarih Ayarlar'dan değiştirilebilir)
  if (preferences.examDate) {
    const [y, m, d] = preferences.examDate.split('-').map(Number);
    const examDay = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((examDay - today) / 86400000);
    $('#days-left').textContent = daysLeft > 0 ? daysLeft : daysLeft === 0 ? 'Bugün' : '✓';
    $('#days-left-label').textContent = daysLeft > 0 ? 'gün kaldı' : daysLeft === 0 ? 'sınav günü!' : 'sınav geçti';
  } else {
    $('#days-left').textContent = '—';
    $('#days-left-label').textContent = 'tarih seçilmedi';
  }

  const dateStr = new Date().toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#today-date-text').textContent = dateStr.toLocaleUpperCase('tr-TR');
}

// -------------------------------------------------------------
// GENEL BAKIŞ: günlük hedef, seri, grafik
// -------------------------------------------------------------
async function loadDashboardStats() {
  try {
    const stats = await request('/stats');
    const goal = stats.goal || Number(preferences.goal) || 20;
    const done = stats.reviewedToday;
    const percent = Math.min(100, Math.round((done / goal) * 100));

    $('#stat-total').textContent = stats.total;
    $('#stat-mastered').textContent = stats.mastered;
    $('#stat-reviewed').textContent = done;
    $('#completed-count').textContent = done;
    $('#goal-display').textContent = goal;
    $('#goal-ring').style.setProperty('--value', percent);
    $('#due-badge-count').textContent = stats.dueToday;
    $('#stat-due-text').textContent = `${stats.dueToday} kelime tekrar bekliyor`;
    $('#streak-count').textContent = stats.streak;

    let next;
    if (done >= goal) next = 'Bugünkü hedef tamam 🎉';
    else if (stats.dueToday === 0) next = 'Bugün tekrar bekleyen yok';
    else next = `Bugün · ${Math.min(goal - done, stats.dueToday)} kelime kaldı`;
    $('#next-session-text').textContent = next;

    $('#sidebar-focus-text').textContent = done >= goal
      ? 'Bugünkü hedefini tamamladın! 🎉'
      : `Bugünkü hedefin %${percent}'i tamamlandı.`;
    $('#sidebar-progress-bar').style.width = `${percent}%`;

    const yokdil = libraryWords.filter(w => w.category === 'YÖKDİL Fen' || w.category === 'İkisine de').length;
    const yds = libraryWords.filter(w => w.category === 'YDS 2026/1' || w.category === 'İkisine de').length;
    $('#cat-yokdil-count').textContent = `${yokdil} kelime mevcut`;
    $('#cat-yds-count').textContent = `${yds} kelime mevcut`;

    $('#progress-summary').innerHTML = stats.streak > 0
      ? `<b>${stats.streak} gündür</b> aralıksız çalışıyorsun. Kütüphanendeki ${stats.total} kelimeden <b>${stats.mastered}</b> tanesi kalıcı hafızaya geçti.`
      : `Bugün birkaç kelime tekrar ederek <b>serini başlat</b>. Kütüphanendeki ${stats.total} kelimeden <b>${stats.mastered}</b> tanesi kalıcı hafızaya geçti.`;

    loadHistoryChart();
    loadQuizSummary();
  } catch (err) {
    console.error('İstatistik hatası:', err);
  }
}

async function loadHistoryChart() {
  const chart = $('#history-chart');
  try {
    const days = await request('/stats/history?days=14');
    const max = Math.max(4, ...days.map(d => d.reviews));
    const step = Math.ceil(max / 4);
    const top = step * 4;
    const todayKey = days[days.length - 1].day;

    chart.innerHTML = `
      <div class="chart-labels">${[4, 3, 2, 1, 0].map(i => `<span>${i * step}</span>`).join('')}</div>
      <div class="bars">
        ${days.map(d => {
          const h = Math.round((d.reviews / top) * 130);
          const isToday = d.day === todayKey;
          const label = formatDay(d.day, { weekday: 'short' });
          return `<div class="bar-slot">
            ${d.reviews ? `<strong style="bottom:${h}px">${isToday ? d.reviews : ''}</strong>` : ''}
            <i class="${isToday ? 'today' : ''} ${d.reviews ? '' : 'empty'}" style="height:${h}px"
               data-day="${esc(d.day)}" data-reviews="${d.reviews}" data-correct="${d.correct}"
               tabindex="0" aria-label="${esc(formatDay(d.day))}: ${d.reviews} tekrar"></i>
            <b>${esc(isToday ? 'Bugün' : label)}</b>
          </div>`;
        }).join('')}
      </div>`;

    $('#history-table tbody').innerHTML = days.map(d =>
      `<tr><td>${esc(formatDay(d.day))}</td><td>${d.reviews}</td><td>${d.correct}</td></tr>`).join('');
  } catch (err) {
    chart.innerHTML = '<p class="inline-note">Grafik yüklenemedi.</p>';
  }
}

// Grafik çubukları için ipucu (fare ve klavye)
const tooltip = $('#chart-tooltip');
function showTooltip(bar, x, y) {
  const { day, reviews, correct } = bar.dataset;
  tooltip.innerHTML = `<b>${esc(formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' }))}</b><br>
    ${reviews} tekrar${Number(reviews) ? ` · ${correct} hatırlandı` : ''}`;
  tooltip.hidden = false;
  const r = tooltip.getBoundingClientRect();
  tooltip.style.left = `${Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2))}px`;
  tooltip.style.top = `${Math.max(8, y - r.height - 12)}px`;
}
$('#history-chart').addEventListener('mousemove', e => {
  const slot = e.target.closest('.bar-slot');
  if (!slot) { tooltip.hidden = true; return; }
  showTooltip(slot.querySelector('i'), e.clientX, e.clientY);
});
$('#history-chart').addEventListener('mouseleave', () => { tooltip.hidden = true; });
$('#history-chart').addEventListener('focusin', e => {
  if (e.target.tagName !== 'I') return;
  const r = e.target.getBoundingClientRect();
  showTooltip(e.target, r.left + r.width / 2, r.top);
});
$('#history-chart').addEventListener('focusout', () => { tooltip.hidden = true; });

async function loadQuizSummary() {
  try {
    const { best, count, recent } = await request('/practice/results');
    $('#quiz-summary').textContent = count
      ? `${count} alıştırma testi çözdün · En iyi: ${best.score}/${best.total} · Son: ${recent[0].score}/${recent[0].total}`
      : 'Henüz alıştırma testi çözmedin.';
  } catch (err) { /* özet opsiyonel */ }
}

// -------------------------------------------------------------
// KÜTÜPHANE
// -------------------------------------------------------------
function renderLibrary() {
  const grid = $('#library-grid');
  const filter = $('#library-filter').value;
  const search = $('#library-search').value.toLocaleLowerCase('tr-TR').trim();

  let filtered = libraryWords;
  if (filter !== 'all') filtered = filtered.filter(w => w.category === 'İkisine de' || w.category === filter);
  if (search) {
    filtered = filtered.filter(w =>
      w.word.toLocaleLowerCase('tr-TR').includes(search) ||
      w.translation.toLocaleLowerCase('tr-TR').includes(search) ||
      (w.example && w.example.toLocaleLowerCase('tr-TR').includes(search)));
  }

  $('#library-count').textContent = `${filtered.length} kelime`;

  if (!filtered.length) {
    grid.innerHTML = `
      <div class="empty-state">
        <span>▤</span>
        <h2>${libraryWords.length ? 'Sonuç bulunamadı' : 'Henüz kayıtlı kelime yok'}</h2>
        <p>${libraryWords.length ? 'Aramana uygun kelime yok.' : 'İlk kelimeni yukarıdaki alandan ekleyerek kendi çalışma listeni oluştur.'}</p>
      </div>`;
    return;
  }

  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-AA-GG
  grid.innerHTML = filtered.map(word => {
    const due = !word.next_review || word.next_review <= today;
    const meta = due ? 'Bugün tekrar bekliyor' : `Sonraki tekrar: ${formatDay(word.next_review)}`;
    return `
    <article class="library-word">
      <div>
        <span class="part adj">${esc(word.level || 'B2')} · ${esc(word.part_of_speech || '')}</span>
        <small>${esc(word.category)}</small>
      </div>
      <h2>${esc(word.word)}<span class="phon">${esc(word.phonetic || '')}</span></h2>
      <p>${esc(word.translation)}</p>
      ${word.example ? `<blockquote>${highlight(word.example, word.word)}</blockquote>` : ''}
      <small class="review-meta">${esc(meta)}</small>
      <span class="word-actions">
        <button type="button" data-edit-word="${word.id}" aria-label="${esc(word.word)} kelimesini düzenle" title="Düzenle">✎ Düzenle</button>
        <button type="button" class="remove" data-remove-word="${word.id}" aria-label="${esc(word.word)} kelimesini sil" title="Sil">× Sil</button>
      </span>
    </article>`;
  }).join('');
}

$('#library-grid').addEventListener('click', async e => {
  const editBtn = e.target.closest('[data-edit-word]');
  const removeBtn = e.target.closest('[data-remove-word]');
  if (editBtn) openEditModal(Number(editBtn.dataset.editWord));
  if (removeBtn) {
    const word = libraryWords.find(w => String(w.id) === removeBtn.dataset.removeWord);
    if (!confirm(`"${word ? word.word : 'Bu kelime'}" kütüphanenden silinsin mi?`)) return;
    try {
      await request(`/library/${removeBtn.dataset.removeWord}`, { method: 'DELETE' });
      libraryWords = libraryWords.filter(w => String(w.id) !== removeBtn.dataset.removeWord);
      renderLibrary();
      loadDashboardStats();
    } catch (err) {
      alert(err.message);
    }
  }
});

async function refreshLibrary() {
  libraryWords = await request('/library');
  renderLibrary();
  loadDashboardStats();
}

// --- Kelime düzenleme penceresi ---
const editModal = $('#edit-word-modal');
let editingWordId = null;

function openEditModal(id) {
  const w = libraryWords.find(x => x.id === id);
  if (!w) return;
  editingWordId = id;
  $('#edit-word').value = w.word;
  $('#edit-translation').value = w.translation;
  $('#edit-phonetic').value = w.phonetic || '';
  $('#edit-synonyms').value = w.synonyms || '';
  $('#edit-collocation').value = w.collocation || '';
  $('#edit-example').value = w.example || '';
  $('#edit-category').value = w.category;
  $('#edit-level').value = w.level || 'B2';
  const pos = $('#edit-pos');
  if (![...pos.options].some(o => o.value === w.part_of_speech)) {
    pos.add(new Option(w.part_of_speech, w.part_of_speech));
  }
  pos.value = w.part_of_speech;
  $('#edit-word-error').textContent = '';
  editModal.hidden = false;
  $('#edit-word').focus();
}

function closeEditModal() {
  editModal.hidden = true;
  editingWordId = null;
}

editModal.addEventListener('click', e => {
  if (e.target === editModal || e.target.closest('[data-close-modal]')) closeEditModal();
});

$('#edit-word-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await request(`/library/${editingWordId}`, {
      method: 'PUT',
      body: JSON.stringify({
        word: $('#edit-word').value,
        translation: $('#edit-translation').value,
        phonetic: $('#edit-phonetic').value,
        synonyms: $('#edit-synonyms').value,
        collocation: $('#edit-collocation').value,
        example: $('#edit-example').value,
        category: $('#edit-category').value,
        level: $('#edit-level').value,
        partOfSpeech: $('#edit-pos').value
      })
    });
    closeEditModal();
    await refreshLibrary();
  } catch (err) {
    $('#edit-word-error').textContent = err.message;
  }
});

// -------------------------------------------------------------
// KELİME ÇALIŞ: SM-2 kartları (günlük hedefe göre)
// -------------------------------------------------------------
async function loadStudyQueue(extra = false) {
  studyExtraMode = extra;
  const params = new URLSearchParams();
  if (studyCategory !== 'all') params.set('category', studyCategory);
  if (extra) params.set('extra', '1');

  $('#study-session-title').textContent = CATEGORY_TITLES[studyCategory] || studyCategory;
  try {
    const data = await request(`/study/queue?${params}`);
    studyQueue = data.words;
    currentStudyIndex = 0;
    $('#study-session-subtitle').textContent = extra
      ? `Ek tekrar seti · ${studyQueue.length} kelime`
      : `Günlük hedef: ${data.reviewedToday} / ${data.goal} · bugün vadesi gelen ${data.dueCount} kelime`;
    renderFlashcard(data);
  } catch (err) {
    console.error('Tekrar kuyruğu yüklenemedi:', err);
  }
}

function renderFlashcard(info) {
  const cardEl = $('#flashcard');
  cardEl.classList.remove('flipped');

  const finished = !studyQueue.length || currentStudyIndex >= studyQueue.length;
  $('#flashcard').parentElement.hidden = finished;
  $('#study-rating-bar').hidden = finished;
  $('#study-done').hidden = !finished;

  if (finished) {
    $('#study-progress-text').textContent = `${studyQueue.length} / ${studyQueue.length}`;
    $('#study-progress-bar').style.width = studyQueue.length ? '100%' : '0%';
    let text;
    if (info && !info.extra && info.remaining === 0) {
      text = `🎉 <b>Bugünkü hedefini tamamladın!</b> (${info.reviewedToday} / ${info.goal} kelime)<br>İstersen ek tekrar yapabilirsin.`;
    } else if (info && !info.extra && info.dueCount === 0) {
      text = '✓ Bugün tekrar zamanı gelen kelime kalmadı.<br>İstersen yaklaşan kelimeleri şimdiden çalışabilirsin.';
    } else if (info && info.extra && !studyQueue.length) {
      text = 'Bu kategoride çalışılacak kelime yok. Kütüphanene kelime ekleyebilirsin.';
    } else {
      text = '🎉 <b>Bu seti bitirdin!</b> Genel Bakış\'ta bugünkü ilerlemeni görebilirsin.';
    }
    $('#study-done-text').innerHTML = text;
    return;
  }

  const word = studyQueue[currentStudyIndex];
  $('#card-word').textContent = word.word;
  $('#card-phonetic').textContent = word.phonetic || '';
  $('#card-pos').textContent = word.part_of_speech || '—';
  $('#card-level').textContent = `Seviye: ${word.level || 'B2'}`;
  $('#card-tag').textContent = (word.category || 'AKADEMİK').toLocaleUpperCase('tr-TR');
  $('#card-srs-info').textContent = word.repetition_number ? `${word.repetition_number}. tekrar` : 'YENİ KELİME';

  $('#card-translation').textContent = word.translation;
  $('#card-synonyms').textContent = word.synonyms || '—';
  $('#card-collocation').textContent = word.collocation || '—';
  $('#card-example').innerHTML = word.example ? highlight(word.example, word.word) : '<em>Örnek cümle yok. Kütüphanem\'den ekleyebilirsin.</em>';

  const progPercent = Math.round(((currentStudyIndex + 1) / studyQueue.length) * 100);
  $('#study-progress-text').textContent = `${currentStudyIndex + 1} / ${studyQueue.length}`;
  $('#study-progress-bar').style.width = `${progPercent}%`;
}

function speakWord(wordText) {
  if (!('speechSynthesis' in window) || !wordText) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(wordText);
  utterance.lang = 'en-US';
  utterance.rate = 0.9;
  window.speechSynthesis.speak(utterance);
}

let rating = false;
async function rateFlashcard(quality) {
  if (rating || currentStudyIndex >= studyQueue.length) return;
  rating = true;
  const word = studyQueue[currentStudyIndex];
  try {
    await request('/study/review', { method: 'POST', body: JSON.stringify({ wordId: word.id, quality }) });
    currentStudyIndex++;
    if (currentStudyIndex >= studyQueue.length) {
      // Set bitti: güncel hedef durumunu sunucudan al
      await loadStudyQueue(false);
      if (studyQueue.length) return; // hâlâ hedefe kalan kelime varsa devam
    } else {
      renderFlashcard();
    }
    loadDashboardStats();
  } catch (err) {
    alert('Hata: ' + err.message);
  } finally {
    rating = false;
  }
}
window.rateFlashcard = rateFlashcard;

$('#study-extra-btn').addEventListener('click', () => loadStudyQueue(true));

window.filterStudyCategory = function (cat) {
  studyCategory = cat;
  showView('study');
};

// -------------------------------------------------------------
// ALIŞTIRMA / QUIZ
// -------------------------------------------------------------
async function loadPracticeQuiz() {
  try {
    quizQuestions = await request('/practice/questions');
    currentQuizIndex = 0;
    quizScore = 0;
    quizAnswers = [];
    renderQuizQuestion();
    loadQuizHistory();
  } catch (err) {
    console.error('Quiz yüklenemedi:', err);
  }
}

function renderQuizQuestion() {
  $('#feedback').textContent = '';
  $('#quiz-explanation').style.display = 'none';
  $('#next-question-btn').style.display = 'none';
  $('#quiz-score-display').textContent = String(quizScore).padStart(2, '0');
  $('#quiz-score-total').textContent = `/ ${quizQuestions.length || 10} Doğru`;

  if (!quizQuestions.length) {
    $('#quiz-q-num').textContent = 'TEST';
    $('#quiz-q-text').textContent = 'Alıştırma testi oluşturmak için kütüphanende en az 4 kelime olmalı.';
    $('#quiz-options').innerHTML = '';
    return;
  }

  if (currentQuizIndex >= quizQuestions.length) {
    finishQuiz();
    return;
  }

  const q = quizQuestions[currentQuizIndex];
  $('#quiz-q-num').textContent = `SORU ${String(q.index).padStart(2, '0')} / ${q.total}`;
  $('#quiz-category').textContent = q.category;
  $('#quiz-q-text').textContent = q.question;
  $('#quiz-hint-text').textContent = q.hint;
  $('#quiz-options').innerHTML = q.options.map((opt, i) => `
    <button type="button" data-option="${i}">
      <b>${esc(opt.letter)}</b> ${esc(opt.text)}
    </button>`).join('');
}

$('#quiz-options').addEventListener('click', e => {
  const btn = e.target.closest('[data-option]');
  if (btn && !btn.disabled) handleQuizAnswer(Number(btn.dataset.option));
});

function handleQuizAnswer(optionIndex) {
  const q = quizQuestions[currentQuizIndex];
  const chosen = q.options[optionIndex];
  const buttons = $$('#quiz-options [data-option]');
  buttons.forEach((b, i) => {
    b.disabled = true;
    if (q.options[i].isCorrect) b.classList.add('correct');
  });

  if (chosen.isCorrect) {
    quizScore++;
    $('#quiz-score-display').textContent = String(quizScore).padStart(2, '0');
  } else {
    buttons[optionIndex].classList.add('wrong');
  }
  quizAnswers.push({ wordId: q.wordId, correct: chosen.isCorrect });

  const feedback = $('#feedback');
  feedback.textContent = chosen.isCorrect ? '✓ Harika! Doğru cevap.' : `✕ Yanlış cevap. Doğru kelime: "${q.correctWord}" (${q.translation})`;
  feedback.style.color = chosen.isCorrect ? '#2c9a6e' : '#d26161';

  $('#quiz-explanation').style.display = 'flex';
  const nextBtn = $('#next-question-btn');
  nextBtn.style.display = 'block';
  nextBtn.innerHTML = currentQuizIndex + 1 >= quizQuestions.length ? 'Sonucu Gör <span>→</span>' : 'Sonraki Soru <span>→</span>';
  nextBtn.onclick = () => {
    currentQuizIndex++;
    renderQuizQuestion();
  };
}

async function finishQuiz() {
  $('#quiz-q-num').textContent = 'TEST TAMAMLANDI';
  $('#quiz-q-text').textContent = `Tebrikler! Skorun: ${quizScore} / ${quizQuestions.length}`;
  $('#quiz-options').innerHTML = '';
  try {
    const result = await request('/practice/results', { method: 'POST', body: JSON.stringify({ answers: quizAnswers }) });
    $('#feedback').style.color = 'var(--muted)';
    $('#feedback').textContent = result.sentToReview
      ? `Yanlış yaptığın ${result.sentToReview} kelime yarın tekrar karşına çıkacak.`
      : 'Hepsini doğru bildin! 🎉';
    loadQuizHistory();
  } catch (err) {
    $('#feedback').textContent = 'Sonuç kaydedilemedi: ' + err.message;
  }
  $('#quiz-options').innerHTML = `
    <button type="button" class="primary-button" id="new-quiz-btn" style="grid-column: 1 / -1; padding: 14px;">Yeni Test Başlat ↻</button>`;
  $('#new-quiz-btn').addEventListener('click', loadPracticeQuiz);
}

async function loadQuizHistory() {
  try {
    const { recent, best } = await request('/practice/results');
    $('#quiz-best').textContent = best ? `En iyi skor: ${best.score} / ${best.total}` : '';
    $('#quiz-history-list').innerHTML = recent.length
      ? recent.map(r => `<li><span>${esc(new Date(r.created_at.replace(' ', 'T')).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))}</span><strong>${r.score} / ${r.total}</strong></li>`).join('')
      : '<li>Henüz test çözmedin.</li>';
  } catch (err) { /* opsiyonel */ }
}

// -------------------------------------------------------------
// GİRİŞ / NAVİGASYON
// -------------------------------------------------------------
async function loadUserData() {
  const data = await request('/me');
  preferences = data.preferences || preferences;
  updateUser(data.user);
  updatePreferences();

  libraryWords = await request('/library');
  renderLibrary();

  $('#auth-screen').classList.add('hidden');
  $('#app-shell').classList.add('visible');

  const initial = (location.hash || '#dashboard').slice(1);
  const view = labels[initial] ? initial : 'dashboard';
  showView(view);
  if (view !== 'dashboard') loadDashboardStats(); // üst bar serisi ve kenar çubuğu hedefi her sayfada güncel olsun
}

function showView(viewName) {
  const target = $(`#${viewName}-view`);
  if (!target) return;

  $$('.view').forEach(view => view.classList.toggle('active-view', view === target));
  $$('[data-view]').forEach(item => item.classList.toggle('active', item.dataset.view === viewName));
  $('#page-label').textContent = labels[viewName] || labels.dashboard;
  history.replaceState(null, '', `#${viewName}`);
  $('.sidebar').classList.remove('open');
  tooltip.hidden = true;

  if (viewName === 'study') loadStudyQueue(false);
  if (viewName === 'focus') loadFocusMode();
  if (viewName === 'practice') loadPracticeQuiz();
  if (viewName === 'library') renderLibrary();
  if (viewName === 'dashboard') loadDashboardStats();
  if (viewName === 'settings') fillAccountForm();
}

let isLoginMode = false;
$('#auth-switch').addEventListener('click', () => {
  isLoginMode = !isLoginMode;
  $$('.register-only').forEach(el => {
    el.hidden = isLoginMode;
    el.required = !isLoginMode;
  });
  $('#auth-submit').innerHTML = isLoginMode ? 'Giriş yap <span>→</span>' : 'Hesap oluştur ve başla <span>→</span>';
  $('#auth-switch').textContent = isLoginMode ? 'Hesabın yok mu? Kayıt ol' : 'Zaten hesabın var mı? Giriş yap';
  $('#user-password').autocomplete = isLoginMode ? 'current-password' : 'new-password';
  $('#auth-error').textContent = '';
});

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const errorEl = $('#auth-error');
  errorEl.textContent = '';
  const formData = new FormData(e.currentTarget);
  const payload = {
    name: formData.get('name')?.trim(),
    email: formData.get('email').trim(),
    password: formData.get('password')
  };

  try {
    const data = await request(isLoginMode ? '/auth/login' : '/auth/register', { method: 'POST', body: JSON.stringify(payload) });
    token = data.token;
    localStorage.setItem('wordlyToken', token);
    e.currentTarget.reset();
    await loadUserData();
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

$('#demo-login-btn').addEventListener('click', async () => {
  const demoBtn = $('#demo-login-btn');
  $('#auth-error').textContent = '';
  demoBtn.disabled = true;
  demoBtn.textContent = '⏳ Giriş yapılıyor...';
  try {
    const data = await request('/auth/demo', { method: 'POST' });
    token = data.token;
    localStorage.setItem('wordlyToken', token);
    await loadUserData();
  } catch (err) {
    $('#auth-error').textContent = 'Demo giriş hatası: ' + err.message;
  } finally {
    demoBtn.disabled = false;
    demoBtn.textContent = '🚀 Hızlı Giriş Yap (Demo Hesabı)';
  }
});

// Çıkış: oturumu sunucuda da kapatır
$('#logout-button').addEventListener('click', async () => {
  try { await request('/auth/logout', { method: 'POST' }); } catch (err) { /* zaten geçersiz olabilir */ }
  clearSessionAndShowLogin();
  history.replaceState(null, '', location.pathname);
});

$$('[data-go]').forEach(btn => btn.addEventListener('click', () => {
  if (btn.dataset.go === 'study') studyCategory = 'all';
  showView(btn.dataset.go);
}));
$$('[data-view]').forEach(item => item.addEventListener('click', e => {
  e.preventDefault();
  if (item.dataset.view === 'study') studyCategory = 'all';
  showView(item.dataset.view);
}));

// Kelime ekleme formu
$('#word-entry-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const word = {
    word: $('#entry-word').value.trim(),
    translation: $('#entry-translation').value.trim(),
    example: $('#entry-example').value.trim(),
    category: $('#entry-list').value
  };
  if (!word.word || !word.translation) return;
  try {
    await request('/library', { method: 'POST', body: JSON.stringify(word) });
    form.reset();
    await refreshLibrary();
  } catch (err) {
    alert(err.message);
  }
});

$('#library-filter').addEventListener('change', renderLibrary);
$('#library-search').addEventListener('input', renderLibrary);

// Kart çevirme & telaffuz
$('#flip-button').addEventListener('click', () => $('#flashcard').classList.add('flipped'));
$('#back-button').addEventListener('click', () => $('#flashcard').classList.remove('flipped'));
$('#card-tts-btn').addEventListener('click', e => {
  e.stopPropagation();
  speakWord($('#card-word').textContent);
});

// -------------------------------------------------------------
// AYARLAR: tercihler, hesap, hesap silme
// -------------------------------------------------------------
const DEFAULT_EXAM_DATES = { 'YDS 2026/1': '2027-04-04', 'YÖKDİL Fen': '2027-03-28' };

$('#exam-choice').addEventListener('change', () => {
  // Sınav değişince, tarih boşsa veya eski varsayılan tarihse yeni sınavın varsayılanını öner
  const dateInput = $('#exam-date');
  if (!dateInput.value || Object.values(DEFAULT_EXAM_DATES).includes(dateInput.value)) {
    dateInput.value = DEFAULT_EXAM_DATES[$('#exam-choice').value] || '';
  }
});

$('#settings-form').addEventListener('submit', async e => {
  e.preventDefault();
  const status = $('#settings-status');
  try {
    const data = await request('/preferences', {
      method: 'PUT',
      body: JSON.stringify({
        goal: Number($('#daily-goal').value),
        exam: $('#exam-choice').value,
        examDate: $('#exam-date').value || null
      })
    });
    preferences = data.preferences;
    updatePreferences();
    status.style.color = '';
    status.textContent = '✓ Tercihler kaydedildi.';
  } catch (err) {
    status.style.color = '#c65e67';
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ''; }, 3000);
});

function fillAccountForm() {
  if (!currentUser) return;
  const demo = currentUser.isDemo;
  $('#account-name').value = currentUser.name;
  $('#account-email').value = demo ? '' : currentUser.email;
  $('#account-email').placeholder = demo ? 'kendi@epostan.com' : '';
  $('#account-email-label').textContent = demo ? 'Demo hesabı' : currentUser.email;
  $('#demo-notice').hidden = !demo;
  $('#current-password-row').hidden = demo;
  $('#delete-password-row').hidden = demo;
  $('#account-save-btn').textContent = demo ? 'Kalıcı hesaba çevir' : 'Hesabı Güncelle';
  $('#account-current-password').value = '';
  $('#account-new-password').value = '';
}

$('#account-form').addEventListener('submit', async e => {
  e.preventDefault();
  const status = $('#account-status');
  status.textContent = '';
  try {
    const data = await request('/account', {
      method: 'PUT',
      body: JSON.stringify({
        name: $('#account-name').value,
        email: $('#account-email').value,
        currentPassword: $('#account-current-password').value,
        newPassword: $('#account-new-password').value
      })
    });
    const wasDemo = currentUser.isDemo;
    updateUser(data.user);
    status.style.color = '';
    status.textContent = wasDemo
      ? '✓ Hesabın kalıcı hale geldi. Artık bu e-posta ve şifreyle giriş yapabilirsin.'
      : '✓ Hesap bilgilerin güncellendi.';
  } catch (err) {
    status.style.color = '#c65e67';
    status.textContent = err.message;
  }
});

$('#delete-account-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!confirm('Hesabın, tüm kelimelerin ve çalışma geçmişin kalıcı olarak silinecek. Bu işlem geri alınamaz. Emin misin?')) return;
  try {
    await request('/account', { method: 'DELETE', body: JSON.stringify({ password: $('#delete-password').value }) });
    clearSessionAndShowLogin('Hesabın silindi.');
  } catch (err) {
    $('#delete-status').textContent = err.message;
  }
});

// Tema
function toggleTheme() {
  document.body.classList.toggle('dark-mode');
  localStorage.setItem('wordlyDarkTheme', document.body.classList.contains('dark-mode') ? 'true' : 'false');
}
$('#theme-toggle').addEventListener('click', toggleTheme);
$('#toggle-theme-btn').addEventListener('click', toggleTheme);
if (localStorage.getItem('wordlyDarkTheme') === 'true') document.body.classList.add('dark-mode');

$('.mobile-menu').addEventListener('click', () => $('.sidebar').classList.toggle('open'));

// -------------------------------------------------------------
// TOPLU TXT YÜKLEME
// -------------------------------------------------------------
const importModal = $('#bulk-import-modal');
const importTextarea = $('#bulk-import-textarea');
const importStatus = $('#bulk-import-status');
const txtFileInput = $('#txt-file-input');

$('#open-import-modal-btn').addEventListener('click', () => {
  importModal.style.display = 'grid';
  importStatus.textContent = '';
});

function closeImportModal() {
  importModal.style.display = 'none';
  importTextarea.value = '';
  txtFileInput.value = '';
  importStatus.textContent = '';
}
$('#close-import-modal-btn').addEventListener('click', closeImportModal);
$('#cancel-import-btn').addEventListener('click', closeImportModal);

txtFileInput.addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = event => { importTextarea.value = event.target.result; };
  reader.readAsText(file);
});

$('#submit-bulk-import-btn').addEventListener('click', async () => {
  const text = importTextarea.value.trim();
  if (!text) {
    importStatus.textContent = '❌ Lütfen önce bir TXT dosyası seç veya metin yapıştır.';
    importStatus.style.color = '#ef4444';
    return;
  }
  importStatus.textContent = '⏳ Veritabanına aktarılıyor...';
  importStatus.style.color = '#6366f1';
  try {
    const result = await request('/library/import-text', {
      method: 'POST',
      body: JSON.stringify({ text, category: $('#bulk-import-cat').value })
    });
    importStatus.textContent = `✓ ${result.added} kelime eklendi, ${result.skipped} zaten vardı`
      + (result.invalid ? `, ${result.invalid} satır okunamadı` : '') + `. Toplam: ${result.total}`;
    importStatus.style.color = '#10b981';
    await refreshLibrary();
    setTimeout(closeImportModal, 1800);
  } catch (err) {
    importStatus.textContent = '❌ Hata: ' + err.message;
    importStatus.style.color = '#ef4444';
  }
});

// -------------------------------------------------------------
// ODAKLANMA MODU (ZEN POMODORO & 60 SN SPRINT)
// -------------------------------------------------------------
let zenQueue = [];
let currentZenIndex = 0;
let pomodoroSecondsLeft = 25 * 60;
let pomodoroDuration = 25 * 60;
let pomodoroInterval = null;
let isPomodoroRunning = false;

window.switchFocusSubTab = function (tab) {
  const pomodoro = tab === 'pomodoro';
  $('#btn-tab-pomodoro').classList.toggle('active', pomodoro);
  $('#btn-tab-sprint').classList.toggle('active', !pomodoro);
  $('#focus-pomodoro-subview').style.display = pomodoro ? 'block' : 'none';
  $('#focus-sprint-subview').style.display = pomodoro ? 'none' : 'block';
};

async function loadFocusMode() {
  try {
    const data = await request('/study/queue?extra=1');
    zenQueue = data.words;
    currentZenIndex = 0;
    renderZenCard();
  } catch (err) {
    console.error('Odak modu yüklenemedi:', err);
  }
}

function renderZenCard() {
  $('#zen-flashcard').classList.remove('flipped');

  if (!zenQueue.length || currentZenIndex >= zenQueue.length) {
    $('#zen-word').textContent = '🎉 Odak seti bitti!';
    $('#zen-phonetic').textContent = 'Harika bir odaklanma oturumuydu.';
    $('#zen-pos').textContent = '✓';
    $('#zen-level').textContent = 'Tamamlandı';
    $('#zen-translation').textContent = 'Tüm kartları çalıştın.';
    $('#zen-category').textContent = '—';
    $('#zen-srs-status').textContent = '—';
    $('#zen-example').textContent = 'Yeni bir set için sayfayı yeniden aç.';
    $('#zen-counter').textContent = `${zenQueue.length} / ${zenQueue.length}`;
    return;
  }

  const word = zenQueue[currentZenIndex];
  $('#zen-word').textContent = word.word;
  $('#zen-phonetic').textContent = word.phonetic || '';
  $('#zen-pos').textContent = word.part_of_speech || '—';
  $('#zen-level').textContent = `Seviye: ${word.level || 'B2'}`;
  $('#zen-card-tag').textContent = (word.category || 'ZEN ODAK').toLocaleUpperCase('tr-TR');
  $('#zen-counter').textContent = `${currentZenIndex + 1} / ${zenQueue.length}`;
  $('#zen-translation').textContent = word.translation;
  $('#zen-category').textContent = word.category || 'Genel Akademik';
  $('#zen-srs-status').textContent = word.interval_days ? `${word.interval_days} gün aralık` : 'Yeni / bugün';
  $('#zen-example').innerHTML = word.example ? highlight(word.example, word.word) : '—';
}

window.flipZenCard = () => $('#zen-flashcard').classList.toggle('flipped');

let zenRating = false;
window.rateZenCard = async function (quality) {
  if (zenRating || currentZenIndex >= zenQueue.length) return;
  zenRating = true;
  try {
    await request('/study/review', { method: 'POST', body: JSON.stringify({ wordId: zenQueue[currentZenIndex].id, quality }) });
    currentZenIndex++;
    renderZenCard();
  } catch (err) {
    console.error('Puanlama hatası:', err);
  } finally {
    zenRating = false;
  }
};

$('#zen-tts-btn').addEventListener('click', e => {
  e.stopPropagation();
  speakWord($('#zen-word').textContent);
});

window.toggleZenFullscreen = () => document.body.classList.toggle('zen-mode');

function updatePomodoroDisplay() {
  const m = Math.floor(pomodoroSecondsLeft / 60);
  const s = pomodoroSecondsLeft % 60;
  $('#pomodoro-clock').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function stopPomodoro(label = 'Başlat ▶') {
  clearInterval(pomodoroInterval);
  isPomodoroRunning = false;
  $('#btn-pomodoro-toggle').textContent = label;
}

window.setPomodoroDuration = function (mins) {
  $$('.pomodoro-preset').forEach(b => b.classList.toggle('active', parseInt(b.textContent, 10) === mins));
  stopPomodoro();
  pomodoroDuration = mins * 60;
  pomodoroSecondsLeft = pomodoroDuration;
  $('#pomodoro-done-note').hidden = true;
  updatePomodoroDisplay();
};

window.togglePomodoro = function () {
  if (isPomodoroRunning) {
    stopPomodoro('Devam Et ▶');
    return;
  }
  if (pomodoroSecondsLeft <= 0) pomodoroSecondsLeft = pomodoroDuration;
  $('#pomodoro-done-note').hidden = true;
  isPomodoroRunning = true;
  $('#btn-pomodoro-toggle').textContent = 'Duraklat ⏸';
  pomodoroInterval = setInterval(() => {
    pomodoroSecondsLeft--;
    updatePomodoroDisplay();
    if (pomodoroSecondsLeft <= 0) {
      stopPomodoro();
      $('#pomodoro-done-note').hidden = false;
      document.title = '⏰ Mola zamanı! | Wordly';
      setTimeout(() => { document.title = 'Wordly | Akademik Kelime & SRS Uygulaması'; }, 10000);
    }
  }, 1000);
};

window.resetPomodoro = function () {
  stopPomodoro();
  pomodoroSecondsLeft = pomodoroDuration;
  $('#pomodoro-done-note').hidden = true;
  updatePomodoroDisplay();
};

// --- 60 saniyelik sprint ---
let sprintSeconds = 60;
let sprintInterval = null;
let sprintScore = 0;
let sprintStreak = 0;
let sprintMaxStreak = 0;
let sprintCorrectCount = 0;
let sprintTotalCount = 0;
let sprintOptions = [];

const shuffle = arr => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

window.startSprintGame = function () {
  if (libraryWords.length < 4) {
    $('#sprint-note').textContent = 'Sprint için kütüphanende en az 4 kelime olmalı.';
    return;
  }
  $('#sprint-note').textContent = '';
  $('#sprint-intro').style.display = 'none';
  $('#sprint-results').style.display = 'none';
  $('#sprint-game').style.display = 'block';

  sprintSeconds = 60;
  sprintScore = sprintStreak = sprintMaxStreak = sprintCorrectCount = sprintTotalCount = 0;
  $('#sprint-timer').textContent = '60s';
  $('#sprint-score').textContent = '0';
  $('#sprint-streak').textContent = '🔥 0';

  renderSprintQuestion();
  clearInterval(sprintInterval);
  sprintInterval = setInterval(() => {
    sprintSeconds--;
    $('#sprint-timer').textContent = `${sprintSeconds}s`;
    if (sprintSeconds <= 0) endSprintGame();
  }, 1000);
};

function renderSprintQuestion() {
  const target = libraryWords[Math.floor(Math.random() * libraryWords.length)];
  $('#sprint-target-word').textContent = target.word;
  const distractors = shuffle(libraryWords.filter(w => w.id !== target.id && w.translation !== target.translation)).slice(0, 3);
  sprintOptions = shuffle([
    { text: target.translation, isCorrect: true },
    ...distractors.map(d => ({ text: d.translation, isCorrect: false }))
  ]);
  $('#sprint-options').innerHTML = sprintOptions.map((opt, i) => `
    <button type="button" data-sprint="${i}"><b>${i + 1}</b> ${esc(opt.text)}</button>`).join('');
}

$('#sprint-options').addEventListener('click', e => {
  const btn = e.target.closest('[data-sprint]');
  if (btn && !btn.disabled) handleSprintClick(Number(btn.dataset.sprint));
});

function handleSprintClick(index) {
  sprintTotalCount++;
  const buttons = $$('#sprint-options [data-sprint]');
  buttons.forEach(b => { b.disabled = true; });

  if (sprintOptions[index].isCorrect) {
    sprintCorrectCount++;
    sprintStreak++;
    sprintMaxStreak = Math.max(sprintMaxStreak, sprintStreak);
    sprintScore += 10 + sprintStreak * 2;
    buttons[index].classList.add('correct');
  } else {
    sprintStreak = 0;
    buttons[index].classList.add('wrong');
    buttons.forEach((b, i) => { if (sprintOptions[i].isCorrect) b.classList.add('correct'); });
  }

  $('#sprint-score').textContent = sprintScore;
  $('#sprint-streak').textContent = `🔥 ${sprintStreak}`;
  setTimeout(() => { if (sprintSeconds > 0) renderSprintQuestion(); }, 350);
}

function endSprintGame() {
  clearInterval(sprintInterval);
  $('#sprint-game').style.display = 'none';
  $('#sprint-results').style.display = 'block';
  $('#res-score').textContent = sprintScore;
  $('#res-correct').textContent = `${sprintCorrectCount} / ${sprintTotalCount}`;
  $('#res-max-streak').textContent = `🔥 ${sprintMaxStreak}`;
}

// -------------------------------------------------------------
// KLAVYE KISAYOLLARI
// -------------------------------------------------------------
window.addEventListener('keydown', e => {
  const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
  if (['input', 'textarea', 'select'].includes(tag)) return;

  if (e.key === 'Escape' && !editModal.hidden) { closeEditModal(); return; }

  if (!$('#focus-view').classList.contains('active-view')) return;
  const pomodoroActive = $('#focus-pomodoro-subview').style.display !== 'none';
  const sprintActive = $('#focus-sprint-subview').style.display !== 'none' && $('#sprint-game').style.display !== 'none';

  if (pomodoroActive) {
    if (e.code === 'Space') { e.preventDefault(); flipZenCard(); }
    else if (e.key === '1') rateZenCard(1);
    else if (e.key === '2') rateZenCard(3);
    else if (e.key === '3') rateZenCard(5);
    else if (e.key === 'p' || e.key === 'P') speakWord($('#zen-word').textContent);
    else if (e.key === 'Escape') document.body.classList.remove('zen-mode');
  } else if (sprintActive && ['1', '2', '3', '4'].includes(e.key)) {
    const btn = $$('#sprint-options [data-sprint]')[Number(e.key) - 1];
    if (btn && !btn.disabled) btn.click();
  }
});

// -------------------------------------------------------------
// AÇILIŞ: kayıtlı oturum varsa otomatik giriş
// -------------------------------------------------------------
if (token) {
  loadUserData().catch(() => clearSessionAndShowLogin());
}
