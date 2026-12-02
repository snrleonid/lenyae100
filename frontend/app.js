(() => {
  "use strict";

  const STORAGE_KEY = "fd_guest_progress_v1";
  const THEME_KEY = "fd_theme";
  const COOKIE_KEY = "fd_cookie_notice";
  const LETTERS = ["А", "Б", "В", "Г"];
  const CATEGORY_LABELS = ["Все карточки", "История денег", "Психология трат", "Супермаркет", "Бюджет", "Безопасность", "Инфляция", "Бизнес", "Накопления", "Кредит"];
  const BUDGET_CATEGORIES = [
    { id: "food", label: "Еда", icon: "🥗", hint: "Питание и необходимые покупки" },
    { id: "housing", label: "Жильё", icon: "🏠", hint: "Жильё и бытовые обязательства" },
    { id: "transport", label: "Транспорт", icon: "🚌", hint: "Проезд и поездки" },
    { id: "savings", label: "Накопления", icon: "🪙", hint: "Цель и резерв на неожиданности" },
    { id: "fun", label: "Развлечения", icon: "🎧", hint: "Отдых и необязательные покупки" }
  ];
  const RANKS = [
    { min: 0, name: "Новичок" },
    { min: 100, name: "Стажёр" },
    { min: 250, name: "Младший аналитик" },
    { min: 500, name: "Финансовый детектив" },
    { min: 900, name: "Магистр финансов" }
  ];

  const state = {
    data: null,
    user: null,
    authenticated: false,
    serverProgress: null,
    guest: null,
    view: "dashboard",
    questId: null,
    questionIndex: 0,
    factFilter: "Все карточки",
    factSearch: "",
    favoritesOnly: false,
    focusFactId: null,
    budget: {
      allocations: {},
      event: null,
      result: null
    },
    scam: { order: [], index: 0, score: 0, answers: [], answered: false, lastCorrect: false, finished: false },
    leaderboard: [],
    leaderboardLoaded: false
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const fmt = (value) => new Intl.NumberFormat("ru-RU").format(Number(value) || 0);
  const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  function blankGuest() {
    return {
      answers: [], favorites: [], read_facts: [], extra_xp: 0, extra_coins: 0,
      streak: 0, last_active_date: null, last_fact_date: null,
      trainer_rewards: {}, trainer_results: []
    };
  }

  function loadGuest() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      const base = blankGuest();
      if (!saved || typeof saved !== "object") return base;
      return { ...base, ...saved };
    } catch (_) {
      return blankGuest();
    }
  }

  function saveGuest() {
    if (!state.guest) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.guest)); } catch (_) { /* Хранилище браузера может быть недоступно. */ }
  }

  function touchGuestActivity() {
    if (!state.guest) return;
    const today = todayKey();
    if (state.guest.last_active_date === today) return;
    if (state.guest.last_active_date) {
      const previous = new Date(`${state.guest.last_active_date}T12:00:00`);
      const current = new Date(`${today}T12:00:00`);
      const days = Math.round((current - previous) / 86400000);
      state.guest.streak = days === 1 ? (Number(state.guest.streak) || 0) + 1 : 1;
    } else {
      state.guest.streak = 1;
    }
    state.guest.last_active_date = today;
    saveGuest();
  }

  function getAnswer(answers, questId, questionId) {
    return (answers || []).find((answer) => answer.quest_id === questId && answer.question_id === questionId);
  }

  function guestProgress() {
    const answers = state.guest?.answers || [];
    let quizXp = 0;
    let quizCoins = 0;
    let correct = 0;
    let answered = 0;
    const byQuest = {};
    for (const answer of answers) {
      const quest = state.data.quests.find((item) => item.id === answer.quest_id);
      const question = quest?.questions.find((item) => item.id === answer.question_id);
      if (!question) continue;
      answered += 1;
      byQuest[answer.quest_id] = byQuest[answer.quest_id] || new Set();
      byQuest[answer.quest_id].add(answer.question_id);
      if (answer.selected_index === question.correct) {
        quizXp += 20;
        quizCoins += 3;
        correct += 1;
      } else {
        quizXp += 5;
        quizCoins += 1;
      }
    }
    const completed = [];
    for (const quest of state.data.quests) {
      if ((byQuest[quest.id]?.size || 0) === quest.questions.length) {
        completed.push(quest.id);
        quizXp += 30;
        quizCoins += 10;
      }
    }
    return {
      xp: quizXp + (Number(state.guest.extra_xp) || 0),
      coins: quizCoins + (Number(state.guest.extra_coins) || 0),
      streak: state.guest.streak || 0,
      answers,
      completed_quests: completed,
      favorites: state.guest.favorites || [],
      read_facts: state.guest.read_facts || [],
      correct_answers: correct,
      answered_questions: answered,
      last_fact_date: state.guest.last_fact_date,
      trainer_rewards: state.guest.trainer_rewards || {}
    };
  }

  function progress() {
    return state.authenticated && state.serverProgress ? state.serverProgress : guestProgress();
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "Не удалось выполнить запрос. Попробуй ещё раз.");
    return payload;
  }

  function toast(message, type = "") {
    const stack = $("#toastStack");
    if (!stack) return;
    const item = document.createElement("div");
    item.className = `toast ${type}`;
    item.textContent = message;
    stack.appendChild(item);
    window.setTimeout(() => item.remove(), 3400);
  }

  function currentRank(xp) {
    let rank = RANKS[0];
    for (const item of RANKS) if (xp >= item.min) rank = item;
    return rank.name;
  }

  function currentLevel(xp) {
    const level = Math.floor(Math.max(0, xp) / 150) + 1;
    const current = Math.max(0, xp) % 150;
    return { level, current, next: 150, percent: Math.min(100, (current / 150) * 100) };
  }

  function heroMascotSvg() {
    return `<img src="/static/assets/detective_mascot.png?v=1.1" alt="Дружелюбный финансовый детектив с увеличительным стеклом" loading="eager" decoding="async">`;
  }

  function inlineIcon(name) {
    const icons = {
      detective: '<circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 5 5"/><path d="M8 11h6"/>',
      budget: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2"/><path d="M7 6V4h10v2"/>',
      business: '<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 12h18M10 12v2h4v-2"/>',
      inflation: '<path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 6-7"/><path d="M16 6h4v4"/>',
      food: '<path d="M12 21c-5 0-8-4-8-9 0-3 2-5 5-5 1 0 2 .4 3 1 1-.6 2-1 3-1 3 0 5 2 5 5 0 5-3 9-8 9Z"/><path d="M12 8c0-3 2-5 5-6"/>',
      housing: '<path d="m3 11 9-7 9 7v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9Z"/><path d="M9 21v-7h6v7"/>',
      transport: '<path d="M5 18V6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v12"/><path d="M5 12h14M8 7h.01M16 7h.01M8 18v2M16 18v2M5 15H3M19 15h2"/>',
      savings: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v5c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 11v5c0 1.7 3.6 3 8 3 1.5 0 2.8-.2 4-.5"/><path d="M17 17h4m-2-2v4"/>',
      fun: '<path d="M4 12v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="12" width="5" height="7" rx="2"/><rect x="16" y="12" width="5" height="7" rx="2"/><path d="M16 20c-1 1-2 1-4 1"/>',
      first_case: '<path d="M8 4h8l4 4v12H4V4h4Z"/><path d="M15 4v5h5M8 14l2.5 2.5L16 11"/>',
      sharp_eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
      planner: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4M16 2v4M4 9h16M8 13h3M8 17h7"/>',
      fact_reader: '<path d="M4 5.5A3.5 3.5 0 0 1 7.5 2H20v17H7.5A3.5 3.5 0 0 0 4 22V5.5Z"/><path d="M4 6h12M8 10h8M8 14h6"/>',
      analyst: '<path d="m12 3 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8L12 3Z"/><path d="M8 18 7 22h10l-1-4"/>'
    };
    return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name] || icons.detective}</svg>`;
  }

  function updateHeader() {
    const p = progress();
    const nickname = state.user?.nickname || "Гость";
    $("#topCoins").textContent = fmt(p.coins);
    $("#topAvatar").textContent = state.user?.avatar || "🕵️";
    $("#topIdentity").textContent = state.authenticated ? nickname : "Войти";
    $("#topProfile").dataset.action = state.authenticated ? "profile" : "auth";
    const side = $("#sidebarUser");
    if (side) {
      $(".avatar-mini", side).textContent = state.user?.avatar || "🕵️";
      $(".sidebar-user-copy strong", side).textContent = nickname;
      $(".sidebar-user-copy small", side).textContent = state.authenticated ? currentRank(p.xp) : "Прогресс на устройстве";
    }
    $$("[data-nav]").forEach((button) => {
      const target = button.dataset.nav;
      button.classList.toggle("active", target === state.view || (state.view === "quest" && target === "quests") || (state.view === "budget" || state.view === "scam" ? target === "training" : false));
    });
    const titles = {
      dashboard: ["ТВОЙ ЛИЧНЫЙ ШТАБ", `С возвращением${state.user?.nickname ? `, ${state.user.nickname}` : ""}!`],
      quests: ["ДОСЬЕ И РАССЛЕДОВАНИЯ", "Выбирай следующее дело"],
      quest: ["АКТИВНОЕ РАССЛЕДОВАНИЕ", "Внимание к деталям решает всё"],
      training: ["ПРАКТИКА БЕЗ РИСКА", "Тренируй финансовые привычки"],
      budget: ["ТРЕНАЖЁР БЮДЖЕТА", "Распредели деньги с умом"],
      scam: ["ДЕТЕКТОР СКАМА", "Находи красные флаги"],
      knowledge: ["БАЗА ЗНАНИЙ", "Короткие факты — полезные привычки"],
      leaderboard: ["ДОСКА РЕЗУЛЬТАТОВ", "Рейтинг финансовых детективов"],
      profile: ["ЛИЧНОЕ ДЕЛО", "Твой путь и достижения"]
    };
    const [eyebrow, title] = titles[state.view] || titles.dashboard;
    $("#pageEyebrow").textContent = eyebrow;
    $("#pageTitle").textContent = title;
  }

  function setView(view) {
    state.view = view;
    if (view === "leaderboard") loadLeaderboard();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function questProgress(quest) {
    const answers = progress().answers || [];
    const count = quest.questions.filter((q) => getAnswer(answers, quest.id, q.id)).length;
    return { count, total: quest.questions.length, percent: (count / quest.questions.length) * 100 };
  }

  function renderDashboard() {
    const p = progress();
    const xp = Number(p.xp) || 0;
    const level = currentLevel(xp);
    const completed = p.completed_quests || [];
    const detectiveDone = completed.includes("detective");
    const nextQuest = state.data.quests.find((quest) => !completed.includes(quest.id)) || state.data.quests[0];
    const questCards = state.data.quests.map((quest) => {
      const q = questProgress(quest);
      const done = completed.includes(quest.id);
      return `<article class="card quest-card" data-color="${escapeHtml(quest.color)}">
        <div class="quest-emoji">${inlineIcon(quest.id)}</div>
        <h3>${escapeHtml(quest.title)}</h3>
        <p>${escapeHtml(quest.subtitle)}</p>
        <div class="quest-meta"><span>${q.count}/${q.total} вопросов</span><button class="quest-open" data-action="start-quest" data-quest="${quest.id}">${done ? "Повторить" : q.count ? "Продолжить" : "Начать"} →</button></div>
        <div class="quest-mini-progress"><span style="width:${q.percent}%"></span></div>
      </article>`;
    }).join("");
    const heroAction = detectiveDone ? "Открыть расследования" : "Начать первое дело";
    $("#app").innerHTML = `
      <section class="hero-grid">
        <div class="hero-card">
          <div class="hero-copy">
            <div class="hero-kicker"><span></span> ДОБРО ПОЖАЛОВАТЬ В ШТАБ</div>
            <h2>Прокачай свою<br><em>финансовую суперсилу.</em></h2>
            <p>Расследуй уловки мошенников, планируй бюджет и принимай решения, которые работают на тебя.</p>
            <button class="button button-primary" data-action="start-quest" data-quest="${nextQuest.id}">${heroAction} <span>→</span></button>
          </div>
          <div class="hero-visual">${heroMascotSvg()}</div>
        </div>
        <div class="card level-card">
          <div class="level-top"><span>ТВОЙ УРОВЕНЬ</span><div class="level-symbol">✦</div></div>
          <div><h3>${currentRank(xp)}</h3><p>Уровень ${level.level} · Продолжай расследовать</p></div>
          <div><div class="xp-numbers"><strong>${fmt(xp)} XP</strong><small>${fmt(level.next - level.current)} XP до уровня ${level.level + 1}</small></div><div class="progress-track"><div class="progress-fill" style="width:${level.percent}%"></div></div><div class="progress-caption"><span>Текущий уровень</span><span>${Math.round(level.percent)}%</span></div></div>
        </div>
      </section>

      <section class="stats-row">
        <div class="card stat-card"><div class="stat-icon gold">✦</div><div class="stat-copy"><small>Всего опыта</small><strong>${fmt(xp)}<em>XP</em></strong></div></div>
        <div class="card stat-card"><div class="stat-icon green">▣</div><div class="stat-copy"><small>Пройдено дел</small><strong>${completed.length}<em>из 4</em></strong></div></div>
        <div class="card stat-card"><div class="stat-icon blue">🔥</div><div class="stat-copy"><small>Серия дней</small><strong>${fmt(p.streak)}<em>дней подряд</em></strong></div></div>
      </section>

      <section>
        <div class="section-heading"><div><div class="section-kicker">ВЫБЕРИ СВОЮ МИССИЮ</div><h2>Четыре дела в работе</h2><p>Каждый правильный ответ приносит опыт и виртуальные монеты.</p></div><button class="button button-secondary" data-nav="quests">Все расследования <span>→</span></button></div>
        <div class="quest-grid">${questCards}</div>
      </section>

      <section class="dashboard-lower">
        <div class="card daily-card"><div class="daily-art">💡</div><div class="daily-copy"><small>БАЗА ЗНАНИЙ · ФАКТ ДНЯ</small><strong>Открой короткий финансовый инсайт</strong><p>Прочитай карточку и получи бонусный опыт один раз в день.</p></div><button class="button button-primary" data-action="fact-day">Открыть <span>→</span></button></div>
        <div class="card streak-card"><div><strong>${fmt(p.streak)} ${p.streak === 1 ? "день" : "дней"} в деле</strong><small>Заходи регулярно и закрепляй навыки.</small></div><div class="streak-flame">🔥</div></div>
      </section>`;
  }

  function renderQuests() {
    const completed = progress().completed_quests || [];
    const cards = state.data.quests.map((quest) => {
      const q = questProgress(quest);
      const done = completed.includes(quest.id);
      return `<article class="card quest-card" data-color="${quest.color}">
        <div class="quest-emoji">${inlineIcon(quest.id)}</div><span class="pill ${done ? "green" : ""}">${done ? "Дело раскрыто" : quest.estimated}</span>
        <h3>${escapeHtml(quest.title)}</h3><p>${escapeHtml(quest.description)}</p>
        <div class="quest-meta"><span>${q.count} из ${q.total} вопросов</span><button class="quest-open" data-action="start-quest" data-quest="${quest.id}">${done ? "Повторить" : q.count ? "Продолжить" : "Открыть дело"} →</button></div>
        <div class="quest-mini-progress"><span style="width:${q.percent}%"></span></div>
      </article>`;
    }).join("");
    $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">СЮЖЕТНЫЕ ВИКТОРИНЫ</div><h2>Досье расследований</h2><p>В каждом деле семь вопросов. За правильные ответы начисляются XP и монеты.</p></div><span class="pill orange">${completed.length}/4 раскрыто</span></div><div class="quest-grid">${cards}</div>`;
  }

  function renderQuest() {
    const quest = state.data.quests.find((item) => item.id === state.questId);
    if (!quest) { state.view = "quests"; render(); return; }
    const p = progress();
    const q = quest.questions[state.questionIndex];
    if (!q) { renderQuestComplete(quest); return; }
    const savedAnswer = getAnswer(p.answers, quest.id, q.id);
    const answered = Boolean(savedAnswer);
    const correct = answered && savedAnswer.selected_index === q.correct;
    const qProgress = questProgress(quest);
    const optionMarkup = q.options.map((option, index) => {
      let className = "answer-option";
      if (answered && index === q.correct) className += " correct";
      else if (answered && index === savedAnswer.selected_index && !correct) className += " wrong";
      return `<button class="${className}" data-action="answer" data-index="${index}" ${answered ? "disabled" : ""}><span class="answer-letter">${LETTERS[index]}</span><span>${escapeHtml(option)}</span></button>`;
    }).join("");
    $("#app").innerHTML = `
      <button class="back-link" data-nav="quests">← Все расследования</button>
      <div class="card quest-header-card" style="--quest-tint:${quest.color === "green" ? "#e8f7f0" : quest.color === "orange" ? "#fff2df" : quest.color === "blue" ? "#ebf1ff" : "#f0edff"}">
        <div class="quest-header-icon">${quest.icon}</div><div><div class="section-kicker">АКТИВНОЕ ДЕЛО</div><h2>${escapeHtml(quest.title)}</h2><p>${escapeHtml(quest.subtitle)}</p></div><div class="quest-header-side"><strong>${qProgress.count}/${qProgress.total}</strong><small>ответов дано</small></div>
      </div>
      <section class="card question-card">
        <div class="question-progress-row"><span>ВОПРОС ${state.questionIndex + 1} ИЗ ${quest.questions.length}</span><strong>${Math.round(((state.questionIndex + (answered ? 1 : 0)) / quest.questions.length) * 100)}%</strong></div>
        <div class="progress-track"><div class="progress-fill" style="width:${((state.questionIndex + (answered ? 1 : 0)) / quest.questions.length) * 100}%"></div></div>
        <h2>${escapeHtml(q.question)}</h2>
        <div class="answer-list">${optionMarkup}</div>
        ${answered ? `<div class="answer-feedback ${correct ? "good" : "bad"}"><div class="feedback-title">${correct ? "✓ Верно! Отличная работа." : "↗ Не совсем. Разберёмся."}</div><p>${escapeHtml(q.explanation)}</p></div>` : `<div class="question-footer"><small>Выбери один вариант. После ответа появится объяснение.</small><span class="pill">+20 XP за верный ответ</span></div>`}
        ${answered ? `<div class="question-footer"><small>${correct ? "+20 XP · +3 монеты" : "+5 XP за внимательную попытку"}</small><button class="button button-primary" data-action="next-question">${state.questionIndex === quest.questions.length - 1 ? "Завершить дело" : "Следующий вопрос"} <span>→</span></button></div>` : ""}
      </section>`;
  }

  function renderQuestComplete(quest) {
    const p = progress();
    const answered = quest.questions.map((q) => getAnswer(p.answers, quest.id, q.id)).filter(Boolean);
    const correct = answered.filter((answer, index) => {
      const question = quest.questions.find((item) => item.id === answer.question_id);
      return question && answer.selected_index === question.correct;
    }).length;
    const completed = (p.completed_quests || []).includes(quest.id);
    $("#app").innerHTML = `<section class="card quest-complete"><div class="complete-icon">${completed ? "🏆" : "🧩"}</div><div class="section-kicker">ДЕЛО ${completed ? "РАСКРЫТО" : "ЗАВЕРШЕНО"}</div><h2>${completed ? "Отличная работа, детектив!" : "Расследование окончено"}</h2><p>Ты ответил на все вопросы дела «${escapeHtml(quest.title)}». Разборы помогут закрепить выводы и применять их в жизни.</p><div class="reward-row"><span class="reward-chip">✓ ${correct} верных ответов</span><span class="reward-chip">✦ ${answered.length} вопросов</span></div><button class="button button-primary" data-nav="quests">Выбрать следующее дело <span>→</span></button><button class="button button-secondary" style="margin-left:7px" data-nav="dashboard">На главную</button></section>`;
  }

  function renderTraining() {
    $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">МИНИ-ТРЕНАЖЁРЫ</div><h2>Практика без реального риска</h2><p>Потренируйся принимать решения на учебных сценариях. Никаких настоящих платежей и банковских данных.</p></div></div>
      <div class="training-grid">
        <article class="card training-card"><div class="training-card-top"><div class="training-icon">🗂️</div><span class="pill green">18–72 тыс. ₽ · учебные</span></div><h3>Симулятор бюджета</h3><p>Каждый раунд — новый доход и жизненная ситуация. Найди баланс, проверь реалистичность расходов и переживи случайное событие.</p><button class="button button-primary" data-action="open-budget">Начать симуляцию <span>→</span></button></article>
        <article class="card training-card"><div class="training-card-top"><div class="training-icon" style="background:#fff0f0">🛡️</div><span class="pill orange">8 карточек</span></div><h3>Детектор скама</h3><p>Изучи учебные сообщения, предложения о работе и уведомления. Реши, где безопасно, а где прячутся красные флаги.</p><button class="button button-primary" data-action="open-scam">Проверить внимательность <span>→</span></button></article>
      </div>
      <div class="card" style="margin-top:16px;padding:17px 19px;display:flex;align-items:center;gap:12px"><div class="stat-icon gold">✦</div><div style="flex:1"><strong style="font-size:12px">Награды за практику</strong><div class="small-text">За каждый тренажёр опыт начисляется один раз в день. Ошибки — часть обучения.</div></div><span class="pill">До 20 XP за режим</span></div>`;
  }

  function roundTo(value, step = 100) {
    return Math.round(Number(value || 0) / step) * step;
  }

  function randomInt(min, max, step = 100) {
    const first = Math.ceil(min / step);
    const last = Math.floor(max / step);
    return (first + Math.floor(Math.random() * (last - first + 1))) * step;
  }

  function budgetBands(income, housingCost) {
    return {
      food: { min: roundTo(income * 0.18), max: roundTo(income * 0.34) },
      housing: { min: housingCost, max: roundTo(housingCost * 1.15) },
      transport: { min: roundTo(income * 0.04), max: roundTo(income * 0.15) },
      savings: { min: roundTo(income * 0.10), max: roundTo(income * 0.55) },
      fun: { min: roundTo(income * 0.04), max: roundTo(income * 0.20) }
    };
  }

  function drawBudgetEvent() {
    const events = state.data.budget_events;
    const event = events[Math.floor(Math.random() * events.length)];
    state.budget.event = {
      ...event,
      cost: randomInt(event.min_cost, event.max_cost, 100)
    };
    state.budget.result = null;
  }

  function makeBudgetScenario() {
    const scenarios = state.data.budget_scenarios || [];
    const scenario = scenarios[Math.floor(Math.random() * scenarios.length)];
    const income = randomInt(scenario.income_min, scenario.income_max, 1000);
    const goals = state.data.budget_goals || [];
    const goal = goals[Math.floor(Math.random() * goals.length)];
    const housingPercent = scenario.housing_min_percent + Math.random() * (scenario.housing_max_percent - scenario.housing_min_percent);
    const housingCost = Math.max(500, roundTo(income * housingPercent, 500));

    // Это незаконченный черновик, а не готовый сбалансированный ответ.
    // Игроку нужно самостоятельно пересмотреть все суммы и распределить остаток.
    const allocations = {
      food: randomInt(income * 0.12, income * 0.17, 100),
      housing: housingCost,
      transport: randomInt(income * 0.02, income * 0.04, 100),
      savings: randomInt(income * 0.05, income * 0.09, 100),
      fun: randomInt(income * 0.02, income * 0.05, 100)
    };
    return { scenario, goal, income, housingCost, allocations };
  }

  function checkBudgetPlan() {
    const { scenario, goal, income, housingCost, event, allocations } = state.budget;
    const bands = budgetBands(income, housingCost);
    const total = Object.values(allocations).reduce((sum, value) => sum + Number(value || 0), 0);
    const balanced = total === income;
    const within = Object.keys(bands).every((key) => allocations[key] >= bands[key].min && allocations[key] <= bands[key].max);
    const needsMet = allocations.food >= bands.food.min && allocations.housing >= bands.housing.min && allocations.transport >= bands.transport.min;
    const eventCovered = Number(allocations[event.charged_to] || 0) >= event.cost;
    const reserveAfterEvent = allocations.savings - (event.charged_to === "savings" ? event.cost : 0);
    const reserveTarget = Math.max(1000, roundTo(income * 0.05));
    const noOverspend = Object.keys(bands).every((key) => allocations[key] <= bands[key].max);
    const goalMet = allocations.savings >= goal.monthly_target;

    let score = 1;
    if (balanced && needsMet) score = 2;
    if (balanced && needsMet && eventCovered) score = 3;
    if (balanced && needsMet && eventCovered && noOverspend && goalMet && reserveAfterEvent >= 0) score = 4;
    if (score === 4 && within && reserveAfterEvent >= reserveTarget) score = 5;

    const issues = [];
    for (const key of Object.keys(bands)) {
      const amount = allocations[key];
      const category = BUDGET_CATEGORIES.find((item) => item.id === key);
      if (amount < bands[key].min) {
        issues.push(`${category.label}: не хватает ${fmt(bands[key].min - amount)} ₽ до учебного минимума.`);
      } else if (amount > bands[key].max) {
        issues.push(`${category.label}: сумма выглядит завышенной для этого сценария. Верхний ориентир — ${fmt(bands[key].max)} ₽.`);
      }
    }
    if (!eventCovered) {
      const category = BUDGET_CATEGORIES.find((item) => item.id === event.charged_to);
      issues.push(`На событие не хватает ${fmt(event.cost - allocations[event.charged_to])} ₽ в конверте «${category.label}».`);
    }
    if (!goalMet) {
      issues.push(`Для цели «${goal.title}» нужно откладывать ${fmt(goal.monthly_target)} ₽ в месяц. Сейчас запланировано ${fmt(allocations.savings)} ₽.`);
    }
    if (reserveAfterEvent < reserveTarget) {
      issues.push(`После события в резерве останется ${fmt(Math.max(0, reserveAfterEvent))} ₽. Желательно оставить хотя бы ${fmt(reserveTarget)} ₽.`);
    }

    const message = score === 5
      ? `Отличный план для ситуации «${scenario.title}». Ты выполнил цель «${goal.title}», оплатил событие и сохранил резерв ${fmt(reserveAfterEvent)} ₽.`
      : `План набрал ${score} из 5 баллов. ${issues.join(" ") || "Проверь распределение: некоторые суммы можно сделать устойчивее."}`;
    return { score, success: score >= 4, message, issues, balanced, total, reserveAfterEvent, eventCovered, needsMet, within };
  }

  function renderBudgetTrainer() {
    const { scenario, goal, income, housingCost, allocations, event } = state.budget;
    const bands = budgetBands(income, housingCost);
    const total = Object.values(allocations).reduce((sum, value) => sum + Number(value || 0), 0);
    const remaining = income - total;
    const reserveAfterEvent = allocations.savings - (event.charged_to === "savings" ? event.cost : 0);
    const rows = BUDGET_CATEGORIES.map((category) => {
      const band = bands[category.id];
      const value = allocations[category.id];
      return `<div class="envelope-row" data-category="${category.id}">
        <div class="envelope-label"><span class="envelope-icon">${inlineIcon(category.id)}</span><span>${category.label}<small class="budget-range-hint">Ориентир: ${fmt(band.min)}–${fmt(band.max)} ₽</small></span></div>
        <input type="range" min="0" max="${income}" step="100" value="${value}" data-budget="${category.id}" aria-label="Распределение: ${category.label}">
        <input type="number" min="0" max="${income}" step="100" value="${value}" data-budget-number="${category.id}" aria-label="Сумма на категорию ${category.label}">
      </div>`;
    }).join("");
    const result = state.budget.result;
    const budgetStatus = remaining === 0 ? "Баланс сходится ✓" : remaining > 0 ? `Не распределено ${fmt(remaining)} ₽` : `Перерасход ${fmt(Math.abs(remaining))} ₽`;
    const remainingText = remaining > 0 ? `Осталось распределить: ${fmt(remaining)} ₽` : remaining < 0 ? `Перерасход: ${fmt(Math.abs(remaining))} ₽` : "Весь доход распределён";

    $("#app").innerHTML = `<button class="back-link" data-nav="training">← Все тренажёры</button>
      <section class="card trainer-panel budget-trainer-panel">
        <div class="trainer-top"><div><div class="section-kicker">СЛУЧАЙНАЯ ЖИЗНЕННАЯ СИТУАЦИЯ</div><h2>Симулятор бюджета</h2><p>Распредели доход самостоятельно. Готового правильного шаблона нет.</p></div><span class="pill orange">Без реальных денег</span></div>
        <div class="budget-scenario-card"><div><span class="pill blue">${escapeHtml(scenario.tag)}</span><h3>${escapeHtml(scenario.title)}</h3><p>${escapeHtml(scenario.description)}</p></div><button class="button button-secondary" data-action="budget-restart">Новая ситуация ↻</button></div>
        <div class="budget-goal-card"><span class="budget-goal-symbol">✦</span><div><small>ЦЕЛЬ ЭТОГО МЕСЯЦА</small><strong>${escapeHtml(goal.title)}</strong><p>${escapeHtml(goal.description)} Накопи ${fmt(goal.total_cost)} ₽ за ${goal.months} мес. — откладывай по ${fmt(goal.monthly_target)} ₽ ежемесячно.</p></div></div>
        <div class="budget-summary"><div><small>Доход на руки за месяц</small><strong>${fmt(income)} ₽</strong></div><div><small>Уже распределено</small><strong id="budgetAssigned">${fmt(total)} ₽</strong></div><div><small>Резерв после события</small><strong id="budgetSavingsAfter">${fmt(reserveAfterEvent)} ₽</strong></div></div>
        <div class="budget-instruction"><strong>Твоя задача</strong><span>Учти обязательные расходы, оставь деньги на накопления и предусмотри незапланированную трату.</span></div>
        <div class="budget-envelope-list">${rows}</div>
        <div class="budget-total-bar"><span>Распределено ${fmt(total)} ₽ из ${fmt(income)} ₽</span><strong id="budgetTotalStatus">${budgetStatus}</strong></div>
        <div class="progress-track"><div id="budgetTotalFill" class="progress-fill" style="width:${Math.min(100, total / income * 100)}%"></div></div>
        <div class="budget-event-card"><div class="event-icon">⚡</div><div class="budget-event-copy"><strong>Событие месяца: ${escapeHtml(event.title)}</strong><p>${escapeHtml(event.text)}</p><small>Оплатить ${fmt(event.cost)} ₽ ${event.charged_label}</small></div><div class="event-cost">−${fmt(event.cost)} ₽</div></div>
        <div class="budget-footnote"><span>Диапазоны рядом с конвертами — ориентиры этого учебного сценария, а не универсальные нормы для всех.</span><button class="button button-secondary" data-action="budget-draw">Другое событие ↻</button></div>
        ${result ? `<div class="budget-result ${result.success ? "is-good" : "is-review"}"><h3>${result.success ? "План выглядит устойчивым" : "Есть что улучшить"}</h3><p>${escapeHtml(result.message)}</p>${result.issues?.length ? `<ul>${result.issues.map((issue) => `<li>${escapeHtml(issue)}</li>`).join("")}</ul>` : ""}<div class="reward-row" style="justify-content:flex-start;margin-bottom:0"><span class="reward-chip">${result.score}/5 баллов</span><span class="reward-chip">${result.reward.awarded ? `+${result.reward.xp} XP` : "Бонус за сегодня уже получен"}</span></div><button class="button button-primary" style="margin-top:13px" data-action="budget-restart">Новая ситуация</button></div>` : `<div class="budget-check-row"><div class="budget-unallocated" id="budgetRemaining">${remainingText}</div><button class="button button-primary" data-action="budget-complete" ${total !== income ? "disabled" : ""}>Проверить мой план <span>→</span></button></div>`}
      </section>`;
  }

  function renderScamTrainer() {
    if (!state.scam.order.length) {
      state.scam.order = [...state.data.scam_cards].sort(() => Math.random() - 0.5).map((card) => card.id);
    }
    const total = state.scam.order.length;
    if (state.scam.index >= total) {
      const score = state.scam.score;
      $("#app").innerHTML = `<button class="back-link" data-nav="training">← Все тренажёры</button><section class="card quest-complete"><div class="complete-icon">🛡️</div><div class="section-kicker">ПРОВЕРКА ЗАВЕРШЕНА</div><h2>${score >= 6 ? "Отличная цифровая внимательность!" : "Навык можно прокачать ещё"}</h2><p>Ты разобрал восемь учебных сообщений и потренировался замечать давление, подозрительные ссылки и запросы секретных данных.</p><div class="reward-row"><span class="reward-chip">${score}/8 верных решений</span><span class="reward-chip">До +20 XP</span></div><button class="button button-primary" data-action="scam-restart">Повторить карточки</button><button class="button button-secondary" style="margin-left:7px" data-nav="training">К тренажёрам</button></section>`;
      if (!state.scam.finished) {
        state.scam.finished = true;
        awardTrainer("scam", score, { scam_answers: state.scam.answers }).then((reward) => {
          const chip = $(".quest-complete .reward-row");
          if (chip) chip.insertAdjacentHTML("beforeend", `<span class="reward-chip">${reward.awarded ? `+${reward.xp} XP начислено` : "Бонус за сегодня уже получен"}</span>`);
        }).catch((error) => toast(error.message, "error"));
      }
      return;
    }
    const card = state.data.scam_cards.find((item) => item.id === state.scam.order[state.scam.index]);
    const correctChoice = card.verdict === "safe" ? "safe" : "scam";
    const feedback = state.scam.answered ? `<div class="scam-feedback"><h4>${state.scam.lastCorrect ? "✓ Верно, ты заметил признаки." : "↗ Здесь была ловушка внимания."}</h4><p>${escapeHtml(card.explanation)}</p><div class="flag-list">${card.flags.map((flag) => `<span class="flag-tag">${escapeHtml(flag)}</span>`).join("")}</div><button class="button button-primary" style="margin-top:13px" data-action="scam-next">${state.scam.index === total - 1 ? "Завершить" : "Следующая карточка"} →</button></div>` : "";
    $("#app").innerHTML = `<button class="back-link" data-nav="training">← Все тренажёры</button><div class="section-heading"><div><div class="section-kicker">КАРТОЧКА ${state.scam.index + 1} ИЗ ${total}</div><h2>Безопасно или мошенники?</h2><p>Смотри на содержание и поведение отправителя, а не только на оформление.</p></div><span class="pill blue">${state.scam.score} верных</span></div>
      <div class="scam-card"><div class="scam-browser"><span class="browser-dot"></span><span class="browser-dot"></span><span class="browser-dot"></span><span class="browser-label">Учебный пример · никаких переходов</span></div><div class="scam-message"><span class="scam-channel">${escapeHtml(card.channel)}</span><h3>${escapeHtml(card.label)}</h3><div class="scam-sender">Отправитель: ${escapeHtml(card.sender)}</div><div class="scam-message-body">${escapeHtml(card.message)}</div>${!state.scam.answered ? `<div class="scam-actions"><button class="button button-secondary" data-action="scam-choice" data-choice="safe">✓ Безопасно</button><button class="button button-primary" data-action="scam-choice" data-choice="scam">⚑ Мошенники</button></div>` : ""}</div>${feedback}</div>`;
  }

  function renderKnowledge() {
    const p = progress();
    const facts = state.data.facts;
    const featured = state.focusFactId ? facts.find((fact) => fact.id === state.focusFactId) : facts[Number(todayKey().replaceAll("-", "")) % facts.length];
    const filtered = facts.filter((fact) => {
      const categoryMatch = state.factFilter === "Все карточки" || fact.category === state.factFilter;
      const searchMatch = !state.factSearch || `${fact.title} ${fact.text} ${fact.category}`.toLowerCase().includes(state.factSearch.toLowerCase());
      const favoriteMatch = !state.favoritesOnly || (p.favorites || []).includes(fact.id);
      return categoryMatch && searchMatch && favoriteMatch;
    });
    const filters = ["Все карточки", ...new Set(facts.map((fact) => fact.category))].map((category) => `<button class="filter-chip ${state.factFilter === category ? "active" : ""}" data-filter="${escapeHtml(category)}">${escapeHtml(category)}</button>`).join("");
    const cards = filtered.map((fact) => {
      const favorite = (p.favorites || []).includes(fact.id);
      const read = (p.read_facts || []).includes(fact.id);
      return `<article class="card fact-card"><div class="fact-card-top"><span class="fact-category">${escapeHtml(fact.category)}</span><button class="favorite-button ${favorite ? "active" : ""}" title="${favorite ? "Убрать из избранного" : "В избранное"}" data-action="favorite" data-fact="${fact.id}">${favorite ? "★" : "☆"}</button></div><h3>${escapeHtml(fact.title)}</h3><p>${escapeHtml(fact.text)}</p><div class="fact-tip"><strong>Лайфхак:</strong> ${escapeHtml(fact.tip)}</div><div style="display:flex;justify-content:flex-end;margin-top:12px"><button class="text-action" data-action="read-fact" data-fact="${fact.id}">${read ? "✓ Прочитано" : "Отметить прочитанным"}</button></div></article>`;
    }).join("");
    const dailyAlready = p.last_fact_date === todayKey();
    $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">КОЛОДА ПОЛЕЗНЫХ ЗНАНИЙ</div><h2>База знаний детектива</h2><p>Короткие идеи, которые помогают лучше понимать деньги, рекламу и цифровые риски.</p></div><span class="pill orange">${facts.length} карточек</span></div>
      <div class="card fact-feature"><div class="fact-feature-icon">💡</div><div class="fact-feature-copy"><small>ФАКТ ДНЯ · ${dailyAlready ? "БОНУС УЖЕ ПОЛУЧЕН" : "+10 XP ЗА ПЕРВОЕ ЧТЕНИЕ"}</small><strong>${escapeHtml(featured.title)}</strong><p>${escapeHtml(featured.text)}</p></div><button class="button button-primary" data-action="read-fact" data-fact="${featured.id}" ${dailyAlready ? "disabled" : ""}>${dailyAlready ? "Прочитано" : "Забрать бонус"}</button></div>
      <div class="knowledge-tools"><label class="search-field"><span>⌕</span><input id="factSearch" type="search" value="${escapeHtml(state.factSearch)}" placeholder="Найти тему или карточку…" aria-label="Поиск по базе знаний"></label><button class="filter-chip ${state.favoritesOnly ? "active" : ""}" data-action="toggle-favorites">★ Избранное</button>${filters}</div>
      <div class="section-heading" style="margin-top:19px"><div><div class="section-kicker">${state.favoritesOnly ? "СОХРАНЁННЫЕ КАРТОЧКИ" : "ИЗУЧАЙ В СВОЁМ ТЕМПЕ"}</div><h2>${filtered.length ? `Карточки (${filtered.length})` : "Ничего не найдено"}</h2></div></div>
      <div class="fact-grid">${cards || `<div class="empty-state" style="grid-column:1/-1">По этому запросу карточек нет. Попробуй изменить фильтр.</div>`}</div>`;
  }

  function achievedIds(p) {
    const answers = p.answered_questions || 0;
    const readCount = (p.read_facts || []).length;
    const rewards = p.trainer_rewards || {};
    const completedBudget = Object.values(rewards).some((daily) => Number(daily?.budget?.score || 0) >= 4);
    const completed = p.completed_quests || [];
    const earned = [];
    if (answers >= 1) earned.push("first_case");
    if (completed.includes("detective")) earned.push("sharp_eye");
    if (completedBudget) earned.push("planner");
    if (readCount >= 5) earned.push("fact_reader");
    if (p.xp >= 500) earned.push("analyst");
    return earned;
  }

  function renderProfile() {
    const p = progress();
    const earned = achievedIds(p);
    const achievements = state.data.achievements.map((item) => `<div class="achievement ${earned.includes(item.id) ? "" : "locked"}"><div class="achievement-icon">${inlineIcon(item.id)}</div><div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.description)}</small></div></div>`).join("");
    if (!state.authenticated) {
      $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">ГОСТЕВОЙ РЕЖИМ</div><h2>Твоё личное дело</h2><p>Прогресс сохраняется в этом браузере. Создай аккаунт, чтобы синхронизировать его и попасть в рейтинг.</p></div></div><div class="card profile-card" style="max-width:680px"><div class="profile-identity"><div class="profile-big-avatar">🕵️</div><div><h2>Детектив-гость</h2><p>Локальный профиль · без регистрации</p></div></div><div class="profile-details"><div class="profile-detail"><small>Опыт</small><strong>${fmt(p.xp)} XP</strong></div><div class="profile-detail"><small>Виртуальные монеты</small><strong>${fmt(p.coins)}</strong></div><div class="profile-detail"><small>Раскрыто дел</small><strong>${p.completed_quests.length}/4</strong></div><div class="profile-detail"><small>Прочитано фактов</small><strong>${(p.read_facts || []).length}</strong></div></div><button class="button button-primary" style="margin-top:19px" data-action="auth">Создать аккаунт или войти <span>→</span></button></div><div style="margin-top:22px"><div class="section-heading"><div><div class="section-kicker">КОЛЛЕКЦИЯ</div><h2>Достижения</h2></div></div><div class="achievement-grid">${achievements}</div></div>`;
      return;
    }
    $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">ЛИЧНОЕ ДЕЛО</div><h2>Профиль детектива</h2><p>Здесь собраны твои результаты, награды и настройки аккаунта.</p></div><span class="pill green">Прогресс синхронизирован</span></div>
      <div class="profile-layout"><section class="card profile-card"><div class="profile-identity"><div class="profile-big-avatar">${state.user.avatar}</div><div><h2>${escapeHtml(state.user.nickname)}</h2><p>${escapeHtml(state.user.login)}</p><span class="pill orange">${currentRank(p.xp)}</span></div></div><div class="profile-details"><div class="profile-detail"><small>Опыт</small><strong>${fmt(p.xp)} XP</strong></div><div class="profile-detail"><small>Монеты</small><strong>${fmt(p.coins)}</strong></div><div class="profile-detail"><small>Раскрыто дел</small><strong>${p.completed_quests.length}/4</strong></div><div class="profile-detail"><small>Серия дней</small><strong>${fmt(p.streak)}</strong></div></div><button class="button button-secondary button-wide" style="margin-top:17px" data-action="logout">Выйти из аккаунта</button><button class="text-action" style="display:block;margin:14px auto 0;color:#b56d72" data-action="delete-account">Удалить аккаунт и прогресс</button></section>
      <section><div class="section-heading"><div><div class="section-kicker">КОЛЛЕКЦИЯ НАГРАД</div><h2>Достижения</h2></div><span class="pill">${earned.length}/${state.data.achievements.length}</span></div><div class="achievement-grid">${achievements}</div></section></div>`;
  }

  async function loadLeaderboard() {
    try {
      const data = await api("/api/leaderboard", { method: "GET", headers: {} });
      state.leaderboard = data.items || [];
      state.leaderboardLoaded = true;
      if (state.view === "leaderboard") renderLeaderboard();
    } catch (error) {
      state.leaderboardLoaded = false;
      if (state.view === "leaderboard") toast("Не удалось загрузить рейтинг. Проверь соединение с сервером.", "error");
    }
  }

  function renderLeaderboard() {
    const rows = state.leaderboard.map((item, index) => `<div class="leaderboard-row"><div class="rank-number ${index < 3 ? "top" : ""}">${index + 1}</div><div class="rank-person"><div class="rank-avatar">${escapeHtml(item.avatar)}</div><strong>${escapeHtml(item.nickname)}</strong></div><div class="rank-score">${fmt(item.xp)} XP</div></div>`).join("");
    const own = state.authenticated ? `<div class="card" style="padding:13px 15px;margin-top:13px;color:var(--ink-soft);font-size:10px">Твой результат: <strong style="color:var(--ink)">${fmt(progress().xp)} XP</strong>. Место обновляется после сохранения прогресса.</div>` : `<div class="card" style="padding:13px 15px;margin-top:13px;color:var(--ink-soft);font-size:10px">Ты играешь как гость. Создай аккаунт, чтобы отображаться в общем рейтинге.</div>`;
    $("#app").innerHTML = `<div class="section-heading"><div><div class="section-kicker">ОБЩИЙ РЕЙТИНГ</div><h2>Детективы на доске почёта</h2><p>Сравнивай результаты и вдохновляйся прогрессом других игроков.</p></div><button class="button button-secondary" data-action="refresh-leaderboard">Обновить ↻</button></div><section class="card leaderboard-card">${rows || `<div class="empty-state">Пока никто не попал в рейтинг. Стань одним из первых!</div>`}</section>${own}<p class="small-text" style="margin-top:12px">В рейтинге показывается только выбранный никнейм и игровой опыт. Логины и контактные данные скрыты.</p>`;
  }

  function render() {
    updateHeader();
    switch (state.view) {
      case "dashboard": renderDashboard(); break;
      case "quests": renderQuests(); break;
      case "quest": renderQuest(); break;
      case "training": renderTraining(); break;
      case "budget": renderBudgetTrainer(); break;
      case "scam": renderScamTrainer(); break;
      case "knowledge": renderKnowledge(); break;
      case "leaderboard": renderLeaderboard(); break;
      case "profile": renderProfile(); break;
      default: state.view = "dashboard"; renderDashboard();
    }
  }

  async function saveAnswer(quest, question, selectedIndex) {
    const answer = { quest_id: quest.id, question_id: question.id, selected_index: selectedIndex };
    if (state.authenticated) {
      const updated = await api("/api/progress/answer", { method: "POST", body: JSON.stringify(answer) });
      state.serverProgress = updated;
    } else {
      const exists = getAnswer(state.guest.answers, quest.id, question.id);
      if (!exists) state.guest.answers.push(answer);
      touchGuestActivity();
      saveGuest();
    }
  }

  function startQuest(questId) {
    const quest = state.data.quests.find((item) => item.id === questId);
    if (!quest) return;
    state.questId = questId;
    const answers = progress().answers || [];
    const firstUnanswered = quest.questions.findIndex((question) => !getAnswer(answers, quest.id, question.id));
    state.questionIndex = firstUnanswered === -1 ? 0 : firstUnanswered;
    setView("quest");
  }

  async function chooseAnswer(index) {
    const quest = state.data.quests.find((item) => item.id === state.questId);
    const question = quest?.questions[state.questionIndex];
    if (!quest || !question || getAnswer(progress().answers, quest.id, question.id)) return;
    try {
      await saveAnswer(quest, question, Number(index));
      const correct = Number(index) === question.correct;
      toast(correct ? "Верно! +20 XP и 3 монеты" : "Ответ сохранён. Изучи объяснение — это тоже опыт!", correct ? "success" : "");
      render();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function nextQuestion() {
    const quest = state.data.quests.find((item) => item.id === state.questId);
    if (!quest) return;
    if (state.questionIndex < quest.questions.length - 1) {
      state.questionIndex += 1;
      render();
    } else {
      renderQuestComplete(quest);
    }
  }

  async function syncFavorites() {
    if (!state.authenticated) { saveGuest(); return; }
    try {
      const body = {
        answers: state.serverProgress.answers || [],
        favorites: state.serverProgress.favorites || [],
        read_facts: state.serverProgress.read_facts || [],
        trainer_results: []
      };
      const result = await api("/api/progress/sync", { method: "POST", body: JSON.stringify(body) });
      state.serverProgress = result.progress;
    } catch (error) { toast(error.message, "error"); }
  }

  async function toggleFavorite(factId) {
    const p = progress();
    const favorites = new Set(p.favorites || []);
    if (favorites.has(factId)) favorites.delete(factId); else favorites.add(factId);
    if (state.authenticated) {
      state.serverProgress.favorites = [...favorites];
      await syncFavorites();
    } else {
      state.guest.favorites = [...favorites];
      saveGuest();
    }
    render();
  }

  async function markFactRead(factId) {
    const p = progress();
    if (state.authenticated) {
      try {
        const result = await api("/api/progress/fact-read", { method: "POST", body: JSON.stringify({ fact_id: factId }) });
        state.serverProgress = result.progress;
        toast(result.awarded ? "Факт изучен: +10 XP и 2 монеты" : "Карточка отмечена прочитанной. Бонус за сегодня уже получен.", result.awarded ? "success" : "");
      } catch (error) { toast(error.message, "error"); }
    } else {
      if (!state.guest.read_facts.includes(factId)) state.guest.read_facts.push(factId);
      const awarded = state.guest.last_fact_date !== todayKey();
      if (awarded) {
        state.guest.last_fact_date = todayKey();
        state.guest.extra_xp += 10;
        state.guest.extra_coins += 2;
      }
      touchGuestActivity();
      saveGuest();
      toast(awarded ? "Факт изучен: +10 XP и 2 монеты" : "Карточка отмечена прочитанной. Бонус за сегодня уже получен.", awarded ? "success" : "");
    }
    render();
  }

  function showFactOfDay() {
    const facts = state.data.facts;
    state.focusFactId = facts[Number(todayKey().replaceAll("-", "")) % facts.length].id;
    state.factFilter = "Все карточки";
    state.factSearch = "";
    state.favoritesOnly = false;
    setView("knowledge");
  }

  async function awardTrainer(mode, score, detail = {}) {
    const payload = { mode, ...detail };
    if (state.authenticated) {
      const result = await api("/api/progress/trainer", { method: "POST", body: JSON.stringify(payload) });
      state.serverProgress = result.progress;
      return result.reward;
    }
    const today = todayKey();
    state.guest.trainer_rewards = state.guest.trainer_rewards || {};
    state.guest.trainer_rewards[today] = state.guest.trainer_rewards[today] || {};
    const previous = state.guest.trainer_rewards[today][mode];
    if (previous) return { ...previous, awarded: false, already_awarded: true };
    const xp = mode === "budget" ? Math.min(5, score) * 4 : Math.min(20, score * 3);
    const coins = mode === "budget" ? Math.min(5, score) : Math.min(8, score);
    const reward = { score, xp, coins, awarded: true, already_awarded: false };
    state.guest.trainer_rewards[today][mode] = reward;
    state.guest.extra_xp += xp;
    state.guest.extra_coins += coins;
    state.guest.trainer_results.push(payload);
    state.guest.trainer_results = state.guest.trainer_results.slice(-10);
    touchGuestActivity();
    saveGuest();
    return reward;
  }

  function openBudget() {
    const challenge = makeBudgetScenario();
    state.budget = { ...challenge, event: null, result: null };
    drawBudgetEvent();
    setView("budget");
  }

  function updateBudgetField(category, value) {
    if (!Object.prototype.hasOwnProperty.call(state.budget.allocations, category)) return;
    const income = state.budget.income;
    const number = Math.max(0, Math.min(income, Math.round((Number(value) || 0) / 100) * 100));
    state.budget.allocations[category] = number;
    const range = $(`[data-budget="${category}"]`);
    const numeric = $(`[data-budget-number="${category}"]`);
    if (range) range.value = number;
    if (numeric) numeric.value = number;
    const total = Object.values(state.budget.allocations).reduce((sum, item) => sum + Number(item || 0), 0);
    const remaining = income - total;
    const event = state.budget.event;
    const reserveAfter = state.budget.allocations.savings - (event?.charged_to === "savings" ? event.cost : 0);
    const assigned = $("#budgetAssigned");
    const savingsAfter = $("#budgetSavingsAfter");
    const status = $("#budgetTotalStatus");
    const fill = $("#budgetTotalFill");
    const remainingLabel = $("#budgetRemaining");
    if (assigned) assigned.textContent = `${fmt(total)} ₽`;
    if (savingsAfter) savingsAfter.textContent = `${fmt(reserveAfter)} ₽`;
    if (status) status.textContent = total === income ? "Баланс сходится ✓" : remaining > 0 ? `Не распределено ${fmt(remaining)} ₽` : `Перерасход ${fmt(Math.abs(remaining))} ₽`;
    if (fill) fill.style.width = `${Math.min(100, total / income * 100)}%`;
    if (remainingLabel) remainingLabel.textContent = remaining > 0 ? `Осталось распределить: ${fmt(remaining)} ₽` : remaining < 0 ? `Перерасход: ${fmt(Math.abs(remaining))} ₽` : "Весь доход распределён";
    const button = $('[data-action="budget-complete"]');
    if (button) button.disabled = total !== income;
  }

  async function completeBudget() {
    const review = checkBudgetPlan();
    if (!review.balanced) {
      toast(`Распредели всю сумму. Сейчас разница составляет ${fmt(Math.abs(state.budget.income - review.total))} ₽.`, "error");
      return;
    }
    const { scenario, goal, income, housingCost, event, allocations } = state.budget;
    try {
      const reward = await awardTrainer("budget", review.score, {
        budget_allocations: { ...allocations },
        scenario_id: scenario.id,
        goal_id: goal.id,
        income,
        housing_cost: housingCost,
        event_id: event.id,
        event_cost: event.cost
      });
      state.budget.result = { ...review, reward };
      render();
      toast(reward.awarded ? `Проверка завершена: +${reward.xp} XP` : "Бонус за этот режим сегодня уже получен.", reward.awarded ? "success" : "");
    } catch (error) { toast(error.message, "error"); }
  }

  function openScam() {
    state.scam = { order: [...state.data.scam_cards].sort(() => Math.random() - 0.5).map((card) => card.id), index: 0, score: 0, answers: [], answered: false, lastCorrect: false, finished: false };
    setView("scam");
  }

  function chooseScam(choice) {
    if (state.scam.answered) return;
    const card = state.data.scam_cards.find((item) => item.id === state.scam.order[state.scam.index]);
    if (!card) return;
    const correct = choice === card.verdict;
    state.scam.answered = true;
    state.scam.answers.push({ card_id: card.id, choice });
    state.scam.lastCorrect = correct;
    if (correct) state.scam.score += 1;
    render();
  }

  function nextScam() {
    state.scam.index += 1;
    state.scam.answered = false;
    if (state.scam.index >= state.scam.order.length) state.scam.finished = false;
    render();
  }

  function openAuth(tab = "login") {
    $("#authModal").hidden = false;
    document.body.style.overflow = "hidden";
    chooseAuthTab(tab);
  }

  function closeAuth() {
    $("#authModal").hidden = true;
    document.body.style.overflow = "";
  }

  function chooseAuthTab(tab) {
    $$("[data-auth-tab]").forEach((button) => button.classList.toggle("active", button.dataset.authTab === tab));
    $("#loginForm").hidden = tab !== "login";
    $("#registerForm").hidden = tab !== "register";
    $("#authTitle").textContent = tab === "login" ? "Твой прогресс под защитой" : "Создай профиль детектива";
    $("#guestTransferNote").textContent = "Текущий гостевой прогресс перенесётся в аккаунт после входа.";
  }

  async function syncGuestProgressToAccount() {
    const guest = state.guest || blankGuest();
    const hasGuestProgress = guest.answers.length || guest.favorites.length || guest.read_facts.length || guest.trainer_results.length;
    if (!hasGuestProgress || !state.authenticated || !state.serverProgress) return true;
    try {
      const mergedFavorites = [...new Set([...(state.serverProgress.favorites || []), ...guest.favorites])];
      const mergedReadFacts = [...new Set([...(state.serverProgress.read_facts || []), ...guest.read_facts])];
      const synced = await api("/api/progress/sync", {
        method: "POST",
        body: JSON.stringify({
          answers: guest.answers,
          favorites: mergedFavorites,
          read_facts: mergedReadFacts,
          fact_bonus_claimed: guest.last_fact_date === todayKey(),
          trainer_results: guest.trainer_results
        })
      });
      state.serverProgress = synced.progress;
      state.guest = blankGuest();
      saveGuest();
      toast("Гостевой прогресс перенесён в аккаунт.", "success");
      return true;
    } catch (error) {
      // Не очищаем локальные данные: перенос можно повторить после восстановления связи.
      toast(`Вход выполнен, но гостевой прогресс пока не перенесён: ${error.message}`, "error");
      return false;
    }
  }

  async function finishAuthentication(payload) {
    state.user = payload.user;
    state.authenticated = true;
    state.serverProgress = payload.progress;
    await syncGuestProgressToAccount();
    closeAuth();
    state.view = "dashboard";
    render();
    loadLeaderboard();
  }

  async function submitLogin(form) {
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      const payload = await api("/api/auth/login", { method: "POST", body: JSON.stringify(values) });
      await finishAuthentication(payload);
    } catch (error) { toast(error.message, "error"); }
  }

  async function submitRegistration(form) {
    const formData = new FormData(form);
    const values = Object.fromEntries(formData.entries());
    values.policy_accepted = formData.get("policy_accepted") === "on";
    values.guardian_acknowledged = formData.get("guardian_acknowledged") === "on";
    try {
      const payload = await api("/api/auth/register", { method: "POST", body: JSON.stringify(values) });
      await finishAuthentication(payload);
    } catch (error) { toast(error.message, "error"); }
  }

  async function logout() {
    try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } catch (_) { /* Локально завершаем режим в любом случае. */ }
    state.user = null;
    state.authenticated = false;
    state.serverProgress = null;
    state.guest = state.guest || blankGuest();
    saveGuest();
    setView("dashboard");
    toast("Ты вышел из аккаунта.");
  }

  async function deleteAccount() {
    const accepted = window.confirm("Удалить аккаунт и весь сохранённый серверный прогресс? Это действие нельзя отменить.");
    if (!accepted) return;
    try {
      await api("/api/account", { method: "DELETE", headers: {} });
      state.user = null;
      state.authenticated = false;
      state.serverProgress = null;
      state.guest = blankGuest();
      saveGuest();
      setView("dashboard");
      toast("Аккаунт удалён.", "success");
    } catch (error) { toast(error.message, "error"); }
  }

  function acceptCookieNotice(value) {
    try { localStorage.setItem(COOKIE_KEY, value); } catch (_) { /* Необязательная настройка интерфейса. */ }
    $("#cookieBanner").hidden = true;
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch (_) { /* Тема останется до закрытия страницы. */ }
    $("#themeToggle").textContent = theme === "dark" ? "☾" : "☼";
  }

  document.addEventListener("click", async (event) => {
    const nav = event.target.closest("[data-nav]");
    if (nav) {
      event.preventDefault();
      setView(nav.dataset.nav);
      return;
    }
    const authTab = event.target.closest("[data-auth-tab]");
    if (authTab) { chooseAuthTab(authTab.dataset.authTab); return; }
    const filter = event.target.closest("[data-filter]");
    if (filter) { state.factFilter = filter.dataset.filter; renderKnowledge(); return; }
    const actionElement = event.target.closest("[data-action]");
    if (!actionElement) return;
    const action = actionElement.dataset.action;
    switch (action) {
      case "auth": openAuth("login"); break;
      case "profile": setView("profile"); break;
      case "close-modal": closeAuth(); break;
      case "cookie-accept": acceptCookieNotice("acknowledged"); break;
      case "cookie-essential": acceptCookieNotice("essential-only"); break;
      case "theme": applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"); break;
      case "start-quest": startQuest(actionElement.dataset.quest); break;
      case "answer": await chooseAnswer(actionElement.dataset.index); break;
      case "next-question": nextQuestion(); break;
      case "open-budget": openBudget(); break;
      case "budget-draw": drawBudgetEvent(); renderBudgetTrainer(); break;
      case "budget-complete": await completeBudget(); break;
      case "budget-restart": openBudget(); break;
      case "open-scam": openScam(); break;
      case "scam-choice": chooseScam(actionElement.dataset.choice); break;
      case "scam-next": nextScam(); break;
      case "scam-restart": openScam(); break;
      case "favorite": await toggleFavorite(actionElement.dataset.fact); break;
      case "read-fact": await markFactRead(actionElement.dataset.fact); break;
      case "fact-day": showFactOfDay(); break;
      case "toggle-favorites": state.favoritesOnly = !state.favoritesOnly; renderKnowledge(); break;
      case "refresh-leaderboard": await loadLeaderboard(); break;
      case "logout": await logout(); break;
      case "delete-account": await deleteAccount(); break;
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.id === "factSearch") {
      state.factSearch = event.target.value;
      const position = event.target.selectionStart;
      renderKnowledge();
      const next = $("#factSearch");
      next?.focus();
      next?.setSelectionRange(position, position);
    }
    if (event.target.matches("[data-budget]")) updateBudgetField(event.target.dataset.budget, event.target.value);
    if (event.target.matches("[data-budget-number]")) updateBudgetField(event.target.dataset.budgetNumber, event.target.value);
  });

  $("#themeToggle").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
  $("#loginForm").addEventListener("submit", (event) => { event.preventDefault(); submitLogin(event.currentTarget); });
  $("#registerForm").addEventListener("submit", (event) => { event.preventDefault(); submitRegistration(event.currentTarget); });
  $("#authModal").addEventListener("click", (event) => { if (event.target.id === "authModal") closeAuth(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#authModal").hidden) closeAuth(); });

  async function init() {
    const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; } })();
    applyTheme(savedTheme === "dark" ? "dark" : "light");
    try {
      if (!localStorage.getItem(COOKIE_KEY)) $("#cookieBanner").hidden = false;
    } catch (_) { $("#cookieBanner").hidden = false; }

    state.guest = loadGuest();
    touchGuestActivity();
    try {
      state.data = await window.FD_DATA_PROMISE;
    } catch (error) {
      $("#app").innerHTML = `<div class="empty-state"><strong>Не удалось загрузить игровые материалы.</strong><p>Проверь, что сервер запущен и файл game-data.json доступен в папке frontend.</p></div>`;
      return;
    }

    try {
      const auth = await api("/api/me", { method: "GET", headers: {} });
      if (auth.authenticated) {
        state.user = auth.user;
        state.authenticated = true;
        state.serverProgress = auth.progress;
        await syncGuestProgressToAccount();
      }
    } catch (_) {
      // Гостевой режим продолжит работу без сервера.
    }
    render();
  }

  init();
})();
