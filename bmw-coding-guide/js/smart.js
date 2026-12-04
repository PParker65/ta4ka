/** Парсер намерения: свободный текст RU/EN + VIN → контекст и лучший job */

export async function loadPlatforms() {
  const res = await fetch("data/platforms.json", { cache: "no-store" });
  if (!res.ok) throw new Error("platforms.json");
  return res.json();
}

export function normalizeVin(vin) {
  return (vin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function decodeVinYear(vin, platforms) {
  const v = normalizeVin(vin);
  if (v.length !== 17) return null;
  return platforms.vinYearCodes?.[v[9]] || null;
}

export function decodeVinInsights(vin, platforms) {
  const v = normalizeVin(vin);
  if (v.length < 3) return null;
  const wmi = v.slice(0, 3);
  const year = v.length === 17 ? platforms.vinYearCodes?.[v[9]] || null : null;
  const wmiMeta = platforms.vinWmiHints?.[wmi] || null;
  const notes = [];
  if (v.length !== 17 && v.length > 0) notes.push(`VIN сейчас ${v.length} символов — нужно 17 для года из 10-го знака`);
  if (year) notes.push(`Модельный год по 10-му символу VIN ≈ ${year}`);
  if (wmiMeta?.note) notes.push(wmiMeta.note);
  return {
    vin: v.length ? v : null,
    wmi,
    year,
    productionHint: wmiMeta?.production || null,
    notes,
    validLength: v.length === 17,
  };
}

function matchEcuHints(parsed, platforms) {
  const hints = [];
  for (const row of platforms.ecuHints || []) {
    const w = row.when || {};
    if (w.intents?.length && !w.intents.some((i) => parsed.intents.includes(i))) continue;
    if (w.chassisAny?.length) {
      if (!parsed.chassis.length) continue;
      if (!w.chassisAny.some((c) => parsed.chassis.includes(c))) continue;
    }
    if (w.years?.length && parsed.year && !w.years.includes(parsed.year)) continue;
    hints.push(row.text);
  }
  return hints;
}

export function intentLabel(id, platforms) {
  return platforms.intentLabels?.[id] || id;
}

/** Только коды кузова: «ф30»→«f30», «г42»→«g42». Не трогаем остальной русский текст. */
export function latinizeChassisText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/(^|[^a-zа-я0-9])([ффfгgуu])(\d{2})(?=[^a-zа-я0-9]|$)/gi, (_, pre, letter, digits) => {
      const map = { ф: "f", f: "f", г: "g", g: "g", у: "u", u: "u" };
      const L = map[letter.toLowerCase()] || letter.toLowerCase();
      return `${pre}${L}${digits}`;
    });
}

export function parseQuery(rawQuery, vin, platforms) {
  const q = latinizeChassisText(
    (rawQuery || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[«»"'`]/g, " ")
      .trim()
  );

  const chassis = new Set();
  const chassisNotes = [];
  const aliases = platforms.aliases || {};

  for (const [key, meta] of Object.entries(aliases)) {
    const keyL = latinizeChassisText(key);
    const re = new RegExp(`(^|[^a-z0-9])${keyL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
    if (re.test(q)) {
      (meta.chassis || []).forEach((c) => chassis.add(c));
      if (meta.note) chassisNotes.push(meta.note);
    }
  }

  const chassisHits = q.toUpperCase().match(/\b[FGU]\d{2}[A-Z]?\b/g) || [];
  chassisHits.forEach((c) => {
    const m = String(c).toUpperCase().match(/^([FGU]\d{2})/);
    if (m) chassis.add(m[1]);
  });

  let year = null;
  const yearMatch = q.match(/\b(20[0-2][0-9])\b/);
  if (yearMatch) year = Number(yearMatch[1]);

  const vinInsights = decodeVinInsights(vin, platforms);
  const vinYear = vinInsights?.year || null;
  if (!year && vinYear) year = vinYear;

  let market = null;
  if (/\b(us|usa|сша|америк)/i.test(q)) market = "US";
  else if (/\b(eu|ece|европ)/i.test(q)) market = "ECE";
  else if (/\b(jp|япони)/i.test(q)) market = "JP";
  else if (/\b(kr|коре)/i.test(q)) market = "KR";
  // soft market hint from production WMI only if user didn't say
  if (!market && vinInsights?.productionHint === "US" && /us|сша/i.test((vinInsights.notes || []).join(" "))) {
    /* keep null — production ≠ sales */
  }

  let intents = [];
  for (const intent of platforms.intents || []) {
    if ((intent.patterns || []).some((p) => new RegExp(p, "i").test(q))) {
      intents.push(intent.id);
    }
  }

  if (/полн\w*\s*led|full\s*led|галоген|halogen|ксенон|xenon/.test(q) && /фар/.test(q)) {
    if (!intents.includes("headlights_led")) intents.push("headlights_led");
  }
  if (/поменял|заменил|retrofit|ретрофит|прошить|прошивка|дооснащ/.test(q) && /фар/.test(q)) {
    if (!intents.includes("headlights_led")) intents.push("headlights_led");
  }
  // «прошить фары» — это headlights, не generic flash-TAL всего авто
  if (intents.includes("headlights_led") && /фар/.test(q)) {
    intents = intents.filter((i) => i !== "flash");
  }
  // отчёт E-Sys / Lite / HTTP 190 — troubleshooting важнее generic flash
  if (intents.includes("troubleshoot_mgu_flash")) {
    intents = intents.filter((i) => i !== "flash");
  }

  const missing = [];
  if (!intents.length) missing.push("задача");
  if (!chassis.size) missing.push("кузов");
  if (!year && (intents.includes("russian_language") || intents.includes("headlights_led") || intents.includes("adas_radar"))) {
    missing.push("год");
  }

  const carUnclear = !chassis.size;
  const hasValidVin = Boolean(vinInsights?.validLength);
  // Ask for VIN only if we still lack year/car identity and VIN isn't already usable
  const needsVinPrompt = !hasValidVin && (carUnclear || !year);

  const parsed = {
    query: rawQuery || "",
    chassis: [...chassis],
    chassisNotes: [...new Set(chassisNotes)],
    year,
    yearFromVin: Boolean(vinYear && year === vinYear && !yearMatch),
    market,
    intents,
    intentLabels: intents.map((id) => intentLabel(id, platforms)),
    vin: vinInsights?.vin || null,
    vinYear,
    vinInsights,
    missing,
    carUnclear,
    needsVinPrompt,
    ecuNotes: [],
  };
  parsed.ecuNotes = matchEcuHints(parsed, platforms);
  return parsed;
}

function scoreJob(jobEntry, parsed, platforms) {
  let score = 0;
  const hints = platforms.jobPlatformHints?.[jobEntry.id] || {};
  const intentDefs = (platforms.intents || []).filter((i) => parsed.intents.includes(i.id));

  for (const intent of intentDefs) {
    const idx = (intent.jobIds || []).indexOf(jobEntry.id);
    if (idx === 0) score += 50;
    else if (idx > 0) score += 35 - idx * 5;
  }

  // Chassis from the query MUST win over fuzzy intent ranking (F30 ≠ F10).
  if (parsed.chassis.length && hints.chassis?.length) {
    const hit = parsed.chassis.some((c) => hints.chassis.includes(c));
    if (hit) score += 100;
    else return -10000; // hard reject wrong platform
  } else if (parsed.chassis.length && !(hints.chassis && hints.chassis.length)) {
    // Generic / scaffold without platform hints loses when user named a chassis
    score -= 35;
  }

  if (parsed.year && hints.years?.length) {
    if (hints.years.includes(parsed.year)) score += 25;
    else if (hints.years.some((y) => Math.abs(y - parsed.year) <= 2)) score += 10;
    else score -= 8;
  }

  const hay = `${jobEntry.title} ${jobEntry.short} ${(jobEntry.keywords || []).join(" ")}`.toLowerCase();
  for (const intent of parsed.intents) {
    if (hay.includes(intent.split("_")[0])) score += 3;
  }
  // Prefer job title/keywords that literally mention the chassis code
  for (const c of parsed.chassis) {
    if (hay.includes(c.toLowerCase())) score += 40;
  }
  if (jobEntry.status === "ready") score += 8;

  return score;
}

export function rankJobs(catalog, parsed, platforms) {
  const jobs = catalog.jobs || [];
  let ranked = jobs
    .map((j) => ({ job: j, score: scoreJob(j, parsed, platforms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  // If chassis known, never keep hard-rejected (already filtered). Prefer chassis-compatible only.
  if (parsed.chassis.length) {
    const compatible = ranked.filter((x) => {
      const hints = platforms.jobPlatformHints?.[x.job.id];
      if (!hints?.chassis?.length) return true; // keep generics behind
      return parsed.chassis.some((c) => hints.chassis.includes(c));
    });
    if (compatible.length) ranked = compatible;
  }

  if (!ranked.length && parsed.intents.length) {
    for (const intentId of parsed.intents) {
      const intent = (platforms.intents || []).find((i) => i.id === intentId);
      for (const id of intent?.jobIds || []) {
        const job = jobs.find((j) => j.id === id);
        if (job) ranked.push({ job, score: 5 });
      }
    }
  }

  if (!ranked.length) {
    const ready = jobs.filter((j) => j.status === "ready");
    ready.forEach((job) => ranked.push({ job, score: 1 }));
  }

  return ranked;
}

export function buildContextBanner(parsed, best) {
  const parts = [];
  if (parsed.chassis.length) parts.push(`кузов ${parsed.chassis.join("/")}`);
  if (parsed.year) parts.push(`год ~${parsed.year}${parsed.yearFromVin ? " (из VIN)" : ""}`);
  if (parsed.market) parts.push(`рынок ${parsed.market}`);
  if (parsed.intentLabels?.length) parts.push(parsed.intentLabels.join(", "));
  else if (parsed.intents.length) parts.push(`задача: ${parsed.intents.join(", ")}`);

  const head = parts.length ? `Поняли так: ${parts.join(" · ")}.` : "Запрос общий — открыт ближайший чеклист.";
  const jobLine = best ? ` Сценарий: «${best.job.title}».` : "";
  const vinAsk = parsed.carUnclear
    ? " Машина ещё не ясна — введите VIN (17 символов) или кузов+год на главной, чеклист ниже уже можно читать."
    : parsed.needsVinPrompt && !parsed.vin
      ? " Для точности можно добавить VIN на главной."
      : "";
  const ecu = parsed.ecuNotes?.length ? ` Подсказка по блокам: ${parsed.ecuNotes[0]}` : "";
  return `${head}${jobLine}${vinAsk}${ecu}`;
}

export function applyContextToJob(job, parsed) {
  const chassisDisplay = parsed.chassis.length ? parsed.chassis.join("/") : job.vehicle?.series || "ваш кузов";
  const yearDisplay = parsed.year ? String(parsed.year) : job.vehicle?.modelYear || "ваш год";
  const marketDisplay = parsed.market || job.vehicle?.market || "ваш рынок";

  const fill = (s) =>
    String(s || "")
      .replaceAll("{{chassisDisplay}}", chassisDisplay)
      .replaceAll("{{yearDisplay}}", yearDisplay)
      .replaceAll("{{marketDisplay}}", marketDisplay);

  const clone = JSON.parse(JSON.stringify(job));
  clone._context = {
    chassisDisplay,
    yearDisplay,
    marketDisplay,
    vin: parsed.vin,
    intents: parsed.intents,
  };
  clone.summary = fill(clone.summary);
  if (clone.vehicle) {
    clone.vehicle.series = chassisDisplay;
    if (parsed.year) clone.vehicle.modelYear = String(parsed.year);
    if (parsed.market) clone.vehicle.market = parsed.market;
  }
  for (const phase of clone.phases || []) {
    phase.title = fill(phase.title);
    phase.intro = fill(phase.intro);
    for (const step of phase.steps || []) {
      step.title = fill(step.title);
      step.detail = fill(step.detail);
    }
  }
  return clone;
}
