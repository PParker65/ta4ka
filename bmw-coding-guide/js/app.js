import {
  loadPlatforms,
  parseQuery,
  rankJobs,
  buildContextBanner,
  applyContextToJob,
} from "./smart.js";

const STORAGE_VIN = "bmwCoding.vin";
const STORAGE_PROGRESS = "bmwCoding.progress.v1";

const state = {
  catalog: null,
  platforms: null,
  jobsCache: new Map(),
  query: "",
  currentJobId: null,
  lastParsed: null,
  lastRanked: [],
  activeContext: null,
};

const els = {
  views: {
    home: document.getElementById("view-home"),
    safety: document.getElementById("view-safety"),
    job: document.getElementById("view-job"),
  },
  navBtns: [...document.querySelectorAll(".nav-btn")],
  form: document.getElementById("search-form"),
  query: document.getElementById("query"),
  vin: document.getElementById("vin"),
  grid: document.getElementById("job-grid"),
  meta: document.getElementById("result-meta"),
  understand: document.getElementById("understand-panel"),
  jobRoot: document.getElementById("job-root"),
  back: document.getElementById("btn-back"),
};

function showView(name) {
  Object.entries(els.views).forEach(([key, node]) => {
    const on = key === name;
    node.hidden = !on;
    node.classList.toggle("is-visible", on);
  });
  els.navBtns.forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.view === name || (name === "job" && btn.dataset.view === "home"));
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_PROGRESS) || "{}");
  } catch {
    return {};
  }
}

function saveProgress(all) {
  localStorage.setItem(STORAGE_PROGRESS, JSON.stringify(all));
}

function getJobProgress(jobId) {
  const all = loadProgress();
  return all[jobId] || {};
}

function setStepDone(jobId, stepId, done) {
  const all = loadProgress();
  const job = { ...(all[jobId] || {}) };
  job[stepId] = !!done;
  all[jobId] = job;
  saveProgress(all);
}

function clearJobProgress(jobId) {
  const all = loadProgress();
  delete all[jobId];
  saveProgress(all);
}

function normalize(s) {
  return (s || "")
    .toString()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"'`]/g, " ")
    .replace(/[,.;:!?()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Русские фразы/синонимы → канонические токены поиска */
const SYNONYM_PHRASES = [
  [["радар в капот", "радар в капоте", "радар капот", "фронтальный радар", "передний радар"], ["радар", "acc", "капот"]],
  [["удержание полос", "удержание полосы", "удержание в полосе", "lane keep", "lane assist"], ["полоса", "lane keep", "kafas"]],
  [["адаптивный круиз", "круиз контроль", "круиз с дистанцией", "active cruise"], ["acc", "круиз", "дистанция"]],
  [["русский язык", "русификация", "сделать русским", "русифицировать"], ["русский", "язык", "6ud"]],
  [["видео на ходу", "video in motion", "кино на ходу"], ["видео", "video in motion"]],
  [["старт стоп", "start-stop", "start stop", "автозаглушение"], ["start stop", "msa"]],
  [["прописка", "прописки", "прописать блок", "регистрация блока"], ["прописка", "регистрация"]],
  [["форсунк", "инжектор"], ["форсунки", "injectors"]],
  [["акб", "аккумулятор", "батарея", "battery registration"], ["аккумулятор", "battery registration"]],
  [["carplay", "карплей", "эппл кар"], ["carplay"]],
  [["подсветка салона", "контурная подсветка"], ["ambient", "подсветка"]],
  [["дисклеймер", "legal disclaimer"], ["дисклеймер", "disclaimer"]],
  [["складывание зеркал", "зеркала склад"], ["зеркала", "mirror fold"]],
  [["карты навигации", "обновить карты", "fsc карт"], ["карты", "fsc", "навигация"]],
  [["фары лазер", "led фары", "lci фары"], ["фары", "led", "laser", "lci"]],
];

const SYNONYM_TOKENS = {
  радар: ["radar", "acc", "frr", "mrr", "капот", "бампер", "5df", "5au"],
  полос: ["полоса", "lane", "kafas", "ldw"],
  полосы: ["полоса", "lane", "kafas"],
  полоса: ["lane", "kafas", "ldw", "удержание"],
  капот: ["радар", "бампер", "acc"],
  круиз: ["acc", "дистанция", "5df"],
  русский: ["язык", "6ud", "русификация", "russian"],
  язык: ["русский", "language", "6ud"],
  прошивка: ["flash", "tal", "psdz"],
  ключ: ["ключи", "bdc", "прописать ключ"],
  фары: ["led", "laser", "lci", "headlight"],
  видео: ["vim", "video"],
  карты: ["навигация", "fsc", "maps"],
  форсунки: ["injectors", "dme"],
  аккумулятор: ["акб", "battery", "ibs"],
  зеркала: ["mirror", "fold"],
  выхлоп: ["exhaust", "flap"],
  carplay: ["apple", "карплей"],
};

function expandQuery(q) {
  const n = normalize(q);
  if (!n) return [];
  const tokens = new Set(n.split(" ").filter(Boolean));

  for (const [phrases, extras] of SYNONYM_PHRASES) {
    if (phrases.some((p) => n.includes(normalize(p)))) {
      extras.forEach((t) => tokens.add(normalize(t)));
    }
  }
  for (const t of [...tokens]) {
    const extras = SYNONYM_TOKENS[t];
    if (extras) extras.forEach((x) => tokens.add(normalize(x)));
    // stem-ish: match keys that are prefixes of token
    for (const [key, vals] of Object.entries(SYNONYM_TOKENS)) {
      if (t.startsWith(key) || key.startsWith(t)) vals.forEach((x) => tokens.add(normalize(x)));
    }
  }
  return [...tokens];
}

function matchJob(entry, q) {
  if (!q) return true;
  const hay = normalize(
    [entry.title, entry.short, entry.category, ...(entry.tags || []), ...(entry.keywords || [])].join(" ")
  );
  const tokens = expandQuery(q);
  // Soft match: at least half of expanded tokens hit OR every original word hits
  const original = normalize(q).split(" ").filter(Boolean);
  const originalOk = original.every((t) => hay.includes(t) || tokens.some((x) => hay.includes(x) && (x.includes(t) || t.includes(x))));
  if (originalOk) return true;
  const hits = tokens.filter((t) => t.length > 1 && hay.includes(t)).length;
  return hits >= Math.min(2, tokens.length) && hits / Math.max(tokens.length, 1) >= 0.35;
}

async function fetchJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`Не удалось загрузить ${path}: ${res.status}`);
  return res.json();
}

async function loadCatalog() {
  const [catalog, platforms] = await Promise.all([
    fetchJson("data/catalog.json"),
    loadPlatforms(),
  ]);
  state.catalog = catalog;
  state.platforms = platforms;
  renderCatalog();
}

function runSmartSearch(rawQuery) {
  const vin = els.vin.value.trim().toUpperCase();
  const parsed = parseQuery(rawQuery, vin, state.platforms || { aliases: {}, intents: [], vinYearCodes: {} });
  const ranked = rankJobs(state.catalog || { jobs: [] }, parsed, state.platforms || {});
  state.lastParsed = parsed;
  state.lastRanked = ranked;
  return { parsed, ranked };
}

async function loadJob(id) {
  if (state.jobsCache.has(id)) return state.jobsCache.get(id);
  const entry = state.catalog.jobs.find((j) => j.id === id);
  if (!entry) throw new Error("Сценарий не найден");
  const job = await fetchJson(`data/${entry.file}`);
  state.jobsCache.set(id, job);
  return job;
}

function appendToQuery(text) {
  const cur = els.query.value.trim();
  const add = text.trim();
  if (!add) return;
  if (normalize(cur).includes(normalize(add))) return;
  els.query.value = cur ? `${cur}${add.startsWith(" ") ? add : ` ${add}`}` : add.trim();
  state.query = els.query.value;
  renderCatalog();
}

function renderUnderstandPanel(parsed, ranked) {
  const panel = els.understand;
  if (!panel) return;
  const hasQuery = Boolean(normalize(els.query.value));
  const hasVin = Boolean(normalizeVinLike(els.vin.value));
  if (!hasQuery && !hasVin) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }

  panel.hidden = false;
  const best = ranked[0];
  const chips = [];
  if (parsed.intentLabels?.length) {
    chips.push(`<span class="u-chip ok">${escapeHtml(parsed.intentLabels.join(" · "))}</span>`);
  } else {
    chips.push(`<span class="u-chip miss">задача не ясна</span>`);
  }
  if (parsed.chassis.length) {
    chips.push(`<span class="u-chip ok">кузов ${escapeHtml(parsed.chassis.join("/"))}</span>`);
  } else {
    chips.push(`<span class="u-chip miss">кузов?</span>`);
  }
  if (parsed.year) {
    chips.push(
      `<span class="u-chip ok">год ${escapeHtml(String(parsed.year))}${parsed.yearFromVin ? " ← VIN" : ""}</span>`
    );
  } else {
    chips.push(`<span class="u-chip miss">год?</span>`);
  }
  if (parsed.market) chips.push(`<span class="u-chip ok">рынок ${escapeHtml(parsed.market)}</span>`);
  if (parsed.vin) {
    chips.push(
      `<span class="u-chip ${parsed.vinInsights?.validLength ? "ok" : "miss"}">VIN ${escapeHtml(parsed.vin.slice(0, 8))}…</span>`
    );
  }
  if (best) chips.push(`<span class="u-chip job">→ ${escapeHtml(best.job.title)}</span>`);

  const vinNotes = (parsed.vinInsights?.notes || []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  const ecu = (parsed.ecuNotes || []).map((n) => `<p class="ecu-note">${escapeHtml(n)}</p>`).join("");

  const chipsChassis = (state.platforms?.clarifyChips?.chassis || [])
    .map((c) => `<button type="button" class="chip-btn" data-append="${escapeHtml(c.append)}">${escapeHtml(c.label)}</button>`)
    .join("");
  const chipsYears = (state.platforms?.clarifyChips?.years || [])
    .map((y) => `<button type="button" class="chip-btn year" data-append=" ${y}">${y}</button>`)
    .join("");

  const showClarify = parsed.carUnclear || parsed.needsVinPrompt || (!parsed.year && !parsed.vinInsights?.validLength);
  let clarifyTitle = "Можно уточнить";
  let clarifyBody = "Добавьте детали — чеклист уже можно открыть.";
  if (parsed.carUnclear && parsed.needsVinPrompt) {
    clarifyTitle = "Не поняли, какая машина";
    clarifyBody =
      "Введите <strong>VIN</strong> (17 символов на стойке двери водителя) — подтянем год. Или ткните кузов ниже. Dead-end нет: чеклист можно открыть сразу (best-effort).";
  } else if (parsed.carUnclear && parsed.vinInsights?.validLength) {
    clarifyTitle = "VIN есть — выберите кузов";
    clarifyBody = `Год с VIN ≈ <strong>${escapeHtml(String(parsed.year || "—"))}</strong>. Ткните платформу ниже (F80/F10/G42…), чтобы чеклист стал точнее.`;
  } else if (!parsed.year) {
    clarifyTitle = "Уточните год";
    clarifyBody = "Добавьте год кнопкой ниже или вставьте VIN (10-й символ = модельный год).";
  }

  const clarify = showClarify
      ? `
    <div class="clarify-box">
      <h3>${clarifyTitle}</h3>
      <p>${clarifyBody}</p>
      <div class="chip-row-actions" data-role="chassis-chips">${chipsChassis}</div>
      <div class="chip-row-actions" data-role="year-chips">${chipsYears}</div>
      <div class="understand-actions">
        ${
          parsed.needsVinPrompt
            ? `<button type="button" class="btn primary" data-role="focus-vin">Ввести VIN</button>`
            : ""
        }
        ${
          best
            ? `<button type="button" class="btn${parsed.needsVinPrompt ? "" : " primary"}" data-role="open-best">Открыть лучший чеклист${parsed.carUnclear ? " всё равно" : ""}</button>`
            : ""
        }
      </div>
    </div>`
      : `
    <div class="understand-actions">
      ${
        best
          ? `<button type="button" class="btn primary" data-role="open-best">Открыть чеклист: ${escapeHtml(best.job.title)}</button>`
          : ""
      }
    </div>`;

  panel.innerHTML = `
    <div class="understand-head">
      <h2>Как поняли запрос</h2>
      <span class="muted">${parsed.carUnclear ? "нужно уточнение · dead-end нет" : "можно открывать"}</span>
    </div>
    <div class="understand-chips">${chips.join("")}</div>
    ${ecu}
    ${vinNotes ? `<ul class="list-clean vin-hint">${vinNotes}</ul>` : ""}
    ${clarify}
  `;

  panel.querySelectorAll("[data-append]").forEach((btn) => {
    btn.addEventListener("click", () => appendToQuery(btn.getAttribute("data-append") || ""));
  });
  panel.querySelector('[data-role="focus-vin"]')?.addEventListener("click", () => {
    els.vin.focus();
    els.vin.select();
    els.vin.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  panel.querySelector('[data-role="open-best"]')?.addEventListener("click", () => {
    if (best) openJob(best.job.id, { parsed, ranked });
  });
}

function normalizeVinLike(v) {
  return (v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function renderCatalog() {
  const q = state.query || els.query.value;
  const { parsed, ranked } = runSmartSearch(q);
  const hasQuery = Boolean(normalize(q));

  let jobs;
  if (!hasQuery) {
    jobs = (state.catalog?.jobs || []).map((job) => ({ job, score: job.status === "ready" ? 2 : 1 }));
  } else {
    jobs = ranked.length
      ? ranked
      : (state.catalog?.jobs || []).filter((j) => matchJob(j, normalize(q))).map((job) => ({ job, score: 1 }));
  }

  els.meta.textContent = hasQuery
    ? `Подходящих: ${jobs.length}${bestScoreLabel(jobs)}`
    : `${(state.catalog?.jobs || []).length} сценариев · опишите задачу своими словами`;

  renderUnderstandPanel(parsed, ranked);

  els.grid.innerHTML = "";

  if (!jobs.length) {
    els.grid.innerHTML = `<p class="muted">Попробуйте: «русский язык в M3 2017», «на F10 поменял фары на Full LED», «радар в капот».</p>`;
    return;
  }

  for (const { job, score } of jobs.slice(0, hasQuery ? 12 : 40)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "job-card";
    btn.innerHTML = `
      <span class="status ${job.status}">${job.status === "ready" ? "готов" : "каркас"}</span>
      ${hasQuery && score ? `<span class="tag">score ${Math.round(score)}</span>` : ""}
      <h3>${escapeHtml(job.title)}</h3>
      <p>${escapeHtml(job.short)}</p>
      <div class="tags">${(job.tags || []).slice(0, 5).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>
    `;
    btn.addEventListener("click", () => openJob(job.id, { parsed, ranked }));
    els.grid.appendChild(btn);
  }
}

function bestScoreLabel(jobs) {
  if (!jobs?.[0]?.score) return "";
  return ` · топ score ${Math.round(jobs[0].score)}`;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function linkify(url, label) {
  if (!url) return "";
  return `<p><a href="${escapeHtml(url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(label || url)}</a></p>`;
}

function countPhaseProgress(phase, progress) {
  const total = phase.steps.length;
  const done = phase.steps.filter((s) => progress[s.id]).length;
  return { done, total };
}

function renderJob(job) {
  const progress = getJobProgress(job.id);
  const vin = (els.vin.value || localStorage.getItem(STORAGE_VIN) || "").toUpperCase();
  const cvf = job.codingVsFlash || {};

  const phasesHtml = (job.phases || [])
    .map((phase) => {
      const { done, total } = countPhaseProgress(phase, progress);
      const steps = phase.steps
        .map((step) => {
          const checked = !!progress[step.id];
          const chips = [];
          if (step.warning) chips.push(`<span class="chip danger">риск</span>`);
          if (step.uncertain) chips.push(`<span class="chip uncertain">проверьте по VIN / FA</span>`);
          if (step.warning) chips.push(`<span class="chip warn">${escapeHtml(step.warning)}</span>`);
          if (step.uncertainNote) chips.push(`<span class="chip uncertain">${escapeHtml(step.uncertainNote)}</span>`);
          return `
            <label class="step ${checked ? "is-done" : ""}">
              <input type="checkbox" data-step="${escapeHtml(step.id)}" ${checked ? "checked" : ""} />
              <div>
                <p class="step-title">${escapeHtml(step.title)}</p>
                <p class="step-detail">${escapeHtml(step.detail || "")}</p>
                <div class="chip-row">${chips.join("")}</div>
              </div>
            </label>
          `;
        })
        .join("");
      return `
        <section class="phase" data-phase="${escapeHtml(phase.id)}">
          <div class="phase-head">
            <h2>${escapeHtml(phase.title)}</h2>
            <span class="phase-progress">${done}/${total}</span>
          </div>
          ${phase.intro ? `<p class="phase-intro">${escapeHtml(phase.intro)}</p>` : ""}
          ${steps}
        </section>
      `;
    })
    .join("");

  const purchases = (job.purchases || [])
    .map((p) => {
      const bits = [
        p.why ? `<p>${escapeHtml(p.why)}</p>` : "",
        p.priceApprox ? `<p><strong>Ориентир цены:</strong> ${escapeHtml(p.priceApprox)}</p>` : "",
        p.where ? `<p class="muted">${escapeHtml(p.where)}</p>` : "",
        linkify(p.link, "Открыть сайт / сервис"),
        p.howToBuy ? `<h3>Как купить и что нажать</h3><p class="step-detail">${escapeHtml(p.howToBuy)}</p>` : "",
        p.whatYouGet ? `<p><strong>Что получите:</strong> ${escapeHtml(p.whatYouGet)}</p>` : "",
        p.whereToPutOnPc ? `<p><strong>Куда положить на ПК:</strong> ${escapeHtml(p.whereToPutOnPc)}</p>` : "",
      ];
      return `<div class="purchase"><strong>${escapeHtml(p.item)}</strong>${bits.join("")}</div>`;
    })
    .join("") || `<p class="muted">Дополнительных покупок в этом шаблоне нет. Смотрите также data/vendors.json в проекте.</p>`;

  const pitfalls = (job.pitfalls || [])
    .map((p) => `<li><strong>${escapeHtml(p.title)}.</strong> ${escapeHtml(p.detail)}</li>`)
    .join("");

  const openQ = (job.openQuestions || []).map((q) => `<li>${escapeHtml(q)}</li>`).join("");
  const refs = (job.references || [])
    .map((r) => `<li><a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.title)}</a></li>`)
    .join("");

  const already = (job.userAlreadyHas || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("");
  const prereq = (job.prerequisites || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("");

  const ctxBanner = job._contextBanner
    ? `<div class="banner warn" role="status"><strong>Умный подбор.</strong> ${escapeHtml(job._contextBanner)}</div>`
    : "";

  els.jobRoot.innerHTML = `
    ${ctxBanner}
    <article class="job-hero">
      <span class="status ${job.status}">${job.status === "ready" ? "готов к работе" : "каркас — дополнить"}</span>
      <h1>${escapeHtml(job.title)}</h1>
      <p class="lede">${escapeHtml(job.summary || "")}</p>
      <div class="meta-row">
        <span>${escapeHtml(job.vehicle?.series || job.category || "")}</span>
        <span>${escapeHtml(job.vehicle?.modelYear || "")}</span>
        <span>${escapeHtml(job.vehicle?.market || "")}</span>
        <span>${escapeHtml(job.vehicle?.system || "")}</span>
        ${vin ? `<span>VIN: ${escapeHtml(vin)}</span>` : `<span>VIN не указан</span>`}
      </div>
    </article>

    <div class="toolbar">
      <button type="button" class="btn ghost" id="btn-reset-progress">Сбросить чеклист</button>
      <button type="button" class="btn ghost" id="btn-print">Печать / PDF</button>
    </div>

    <section class="panel">
      <h2>Кодирование или прошивка? (простыми словами)</h2>
      <p class="verdict"><strong>${escapeHtml(cvf.verdict || "")}</strong></p>
      <h3>Coding</h3>
      <p>${escapeHtml(cvf.coding || "")}</p>
      <h3>Flash</h3>
      <p>${escapeHtml(cvf.flash || "")}</p>
      ${cvf.mapsNote ? `<h3>Карты / media</h3><p>${escapeHtml(cvf.mapsNote)}</p>` : ""}
    </section>

    ${job.vinNotes ? `<section class="panel"><h2>VIN</h2><p>${escapeHtml(job.vinNotes)}</p>${vin ? `<p class="muted">Сейчас в форме: <code>${escapeHtml(vin)}</code></p>` : ""}</section>` : ""}

    <section class="panel">
      <h2>У вас уже есть</h2>
      <ul class="list-clean">${already || "<li>—</li>"}</ul>
      <h3>Всё равно проверьте</h3>
      <ul class="list-clean">${prereq}</ul>
    </section>

    <section class="panel">
      <h2>Где докупить / что может не хватать</h2>
      ${purchases}
    </section>

    <div class="banner warn">Отмечайте шаги галочками. Прогресс хранится локально в браузере.</div>

    ${phasesHtml}

    <section class="panel">
      <h2>Типичные ловушки</h2>
      <ul class="list-clean">${pitfalls || "<li>Нет данных</li>"}</ul>
    </section>

    ${openQ ? `<section class="panel"><h2>Открытые вопросы (уточнить по машине)</h2><ul class="list-clean">${openQ}</ul></section>` : ""}

    ${refs ? `<section class="panel"><h2>Источники</h2><ul class="list-clean">${refs}</ul></section>` : ""}
  `;

  els.jobRoot.querySelectorAll('input[type="checkbox"][data-step]').forEach((box) => {
    box.addEventListener("change", () => {
      setStepDone(job.id, box.dataset.step, box.checked);
      renderJob(job);
    });
  });

  els.jobRoot.querySelector("#btn-reset-progress")?.addEventListener("click", () => {
    if (confirm("Сбросить все галочки этого сценария?")) {
      clearJobProgress(job.id);
      renderJob(job);
    }
  });

  els.jobRoot.querySelector("#btn-print")?.addEventListener("click", () => window.print());
}

async function openJob(id, smart = null) {
  try {
    state.currentJobId = id;
    showView("job");
    els.jobRoot.innerHTML = `<p class="muted">Загрузка сценария…</p>`;
    let job = await loadJob(id);
    const parsed = smart?.parsed || state.lastParsed || parseQuery(els.query.value, els.vin.value, state.platforms || {});
    const ranked = smart?.ranked || state.lastRanked || [];
    const best = ranked[0];
    job = applyContextToJob(job, parsed);
    job._contextBanner = buildContextBanner(parsed, best && best.job.id === id ? best : { job: { title: job.title, status: job.status } });
    state.activeContext = parsed;
    renderJob(job);
    history.replaceState({ view: "job", id }, "", `#job/${id}`);
  } catch (err) {
    els.jobRoot.innerHTML = `<div class="banner danger">${escapeHtml(err.message)}</div>`;
  }
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  state.query = els.query.value;
  const vin = normalizeVinLike(els.vin.value);
  els.vin.value = vin;
  if (vin) localStorage.setItem(STORAGE_VIN, vin);
  else localStorage.removeItem(STORAGE_VIN);

  const { parsed, ranked } = runSmartSearch(state.query);
  renderCatalog();

  // Always open best-effort checklist when user submits with any text or VIN.
  // If car unclear, job banner + home clarify panel still ask for VIN/chassis.
  if (!normalize(state.query) && !vin) {
    els.query.focus();
    return;
  }
  const best = ranked[0] || {
    job: (state.catalog?.jobs || []).find((j) => j.status === "ready"),
    score: 1,
  };
  if (best?.job) openJob(best.job.id, { parsed, ranked: ranked.length ? ranked : [best] });
});

els.query.addEventListener("input", () => {
  state.query = els.query.value;
  renderCatalog();
});

els.vin.addEventListener("input", () => {
  const vin = normalizeVinLike(els.vin.value);
  // keep typing UX: don't strip mid-edit aggressively except uppercase filter
  if (els.vin.value !== els.vin.value.toUpperCase()) els.vin.value = els.vin.value.toUpperCase();
  if (vin.length === 17) {
    els.vin.value = vin;
    localStorage.setItem(STORAGE_VIN, vin);
  } else if (!vin) {
    localStorage.removeItem(STORAGE_VIN);
  }
  renderCatalog();
});

els.vin.addEventListener("change", () => {
  const vin = normalizeVinLike(els.vin.value);
  els.vin.value = vin;
  if (vin) localStorage.setItem(STORAGE_VIN, vin);
  else localStorage.removeItem(STORAGE_VIN);
  renderCatalog();
});

els.navBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    if (view === "home") {
      showView("home");
      history.replaceState({ view: "home" }, "", "#");
    } else if (view === "safety") {
      showView("safety");
      history.replaceState({ view: "safety" }, "", "#safety");
    }
  });
});

els.back.addEventListener("click", () => {
  showView("home");
  history.replaceState({ view: "home" }, "", "#");
});

function routeFromHash() {
  const hash = location.hash || "";
  if (hash.startsWith("#job/")) {
    openJob(hash.slice(5));
  } else if (hash === "#safety") {
    showView("safety");
  } else {
    showView("home");
  }
}

async function boot() {
  const savedVin = localStorage.getItem(STORAGE_VIN) || "";
  if (savedVin) els.vin.value = savedVin;
  try {
    await loadCatalog();
    routeFromHash();
  } catch (err) {
    els.meta.textContent = "Ошибка загрузки";
    els.grid.innerHTML = `<div class="banner danger">${escapeHtml(err.message)}. Запускайте через локальный сервер (см. README), не file://.</div>`;
  }
}

window.addEventListener("hashchange", routeFromHash);
boot();
