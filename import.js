// Lecture d'un relevé CSV et détection des abonnements.
// Calculs purs, comme logic.js : rien ici ne touche à la page ni au réseau.

// --- 1. Du fichier au tableau ---

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1252").decode(buffer); // Fréquent dans les exports français.
  }
}

function splitCSV(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some((value) => value !== "")) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      endRow();
    } else {
      cell += char;
    }
  }
  endRow();
  return rows;
}

// Le nombre de colonnes le plus fréquent : les lignes de titre en ont souvent moins.
function usualWidth(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.length, (counts.get(row.length) || 0) + 1);
  const [width = 0, count = 0] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] || [];
  return { width, count };
}

// Renvoie { headers, rows }, ou null si le texte ne ressemble pas à un tableau.
function parseTable(text) {
  let best = { score: 0 };
  for (const delimiter of [";", ",", "\t", "|"]) {
    const rows = splitCSV(text.replace(/^\uFEFF/, ""), delimiter);
    const { width, count } = usualWidth(rows);
    const score = count * (width - 1);
    if (score > best.score) best = { score, rows, width };
  }
  if (!best.rows) return null;

  const { rows, width } = best;
  const hasDate = (row) => row.some((cell) => parseDate(cell) || parseDate(cell, true));
  const first = rows.findIndex((row) =>
    row.length === width && hasDate(row) && row.some((cell) => !parseDate(cell) && parseAmount(cell) !== null));
  const before = rows[first - 1];
  const hasHeader = Boolean(before) && before.length === width && !hasDate(before);
  return {
    headers: Array.from({ length: width }, (_, i) => (hasHeader && before[i]) || `Colonne ${i + 1}`),
    rows: rows.slice(Math.max(first, 0)),
  };
}

// --- 2. Lire une date ou un montant ---

function parseDate(text, monthFirst = false) {
  let match = /^(\d{4})([-/.]?)(\d{2})\2(\d{2})(?:[T ].*)?$/.exec(text);
  let iso;
  if (match) {
    iso = `${match[1]}-${match[3]}-${match[4]}`;
  } else {
    match = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?:\s.*)?$/.exec(text);
    if (!match) return null;
    const [day, month] = monthFirst ? [match[3], match[1]] : [match[1], match[3]];
    const year = match[4].length === 2 ? `20${match[4]}` : match[4];
    iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  return iso >= "1990" && iso < "2100" && isValidDate(iso) ? iso : null;
}

// Montant signé en centimes : "-1.234,56", "1,234.56", "+9,99 €", "9,99-"...
function parseAmount(text) {
  let clean = text.replace(/[\s'’]/g, "").replace(/[−–]/g, "-").replace(/€|EUR/gi, "");
  const negative = /^-|-$/.test(clean);
  clean = clean.replace(/^[+-]|[+-]$/g, "");
  if (!/^\d[\d.,]*$/.test(clean)) return null;
  const last = Math.max(clean.lastIndexOf("."), clean.lastIndexOf(","));
  const decimals = last < 0 ? 0 : clean.length - last - 1;
  const isDecimal = last >= 0 && decimals !== 3; // "1.234" : séparateur de milliers.
  const digits = isDecimal
    ? `${clean.slice(0, last).replace(/[.,]/g, "")}.${clean.slice(last + 1)}`
    : clean.replace(/[.,]/g, "");
  const cents = Math.round(Number(digits) * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

function plain(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

// --- 3. Deviner les colonnes ---

const DEBIT_WORDS = new Set(["af", "debit", "debet", "d", "dr", "-", "out", "sortie", "depense"]);
const CREDIT_WORDS = new Set(["bij", "credit", "c", "cr", "+", "in", "entree"]);

const NAME_HEADERS = [
  /supplier|merchant|marchand|commercant/,
  /naam tegenpartij|partner|name ?\/|naam ?\//,
  /^(name|naam|nom)\b/,
  /libelle|label|description|omschrijving|intitule|detail/,
  /communication|reference|mededeling/,
];

// mode : "signed" (dépenses en négatif), "debit" (colonne de dépenses) ou
// "direction" (une autre colonne dit si c'est un débit).
function guessMapping({ headers, rows }) {
  const sample = rows.slice(0, 200);
  const columns = headers.map((header, index) => {
    const values = sample.map((row) => row[index] || "").filter(Boolean);
    const share = (test) => (values.length ? values.filter(test).length / values.length : 0);
    return {
      index,
      header: plain(header),
      values,
      isDate: share((v) => parseDate(v) || parseDate(v, true)) > 0.8,
      isAmount: share((v) => parseAmount(v) !== null) > 0.8,
      isDirection: share((v) => DEBIT_WORDS.has(plain(v)) || CREDIT_WORDS.has(plain(v))) > 0.9,
      hasNegative: values.some((v) => parseAmount(v) < 0),
      hasDecimals: share((v) => /[.,]\d{2}\D*$/.test(v)) > 0.5,
      length: values.reduce((sum, v) => sum + v.length, 0) / (values.length || 1),
    };
  });
  const best = (list, score) => list.map((c) => [score(c), c]).sort((a, b) => b[0] - a[0])[0]?.[1];

  const date = best(columns.filter((c) => c.isDate), (c) => (/val|interest|rente/.test(c.header) ? 0 : 1));
  const amount = best(columns.filter((c) => c.isAmount && !c.isDate), (c) =>
    (/montant|amount|bedrag|^debit/.test(c.header) ? 4 : 0)
    - (/solde|saldo|balance|fee|frais|^credit/.test(c.header) ? 8 : 0)
    + (c.hasNegative ? 2 : 0) + (c.hasDecimals ? 1 : 0));
  const direction = columns.find((c) => c.isDirection);
  const name = best(columns.filter((c) => !c.isDate && !c.isAmount && !c.isDirection && c.values.length), (c) => {
    if (/account|rekening|compte|iban|\bbic\b/.test(c.header)) return -1;
    const rank = NAME_HEADERS.findIndex((pattern) => pattern.test(c.header));
    return rank < 0 ? Math.min(c.length, 99) / 100 : NAME_HEADERS.length - rank;
  });

  let mode = "signed";
  if (amount && (/^debit/.test(amount.header) || !amount.hasNegative)) mode = direction ? "direction" : "debit";

  const dates = date ? date.values : [];
  return {
    date: date?.index ?? -1,
    name: name?.index ?? -1,
    amount: amount?.index ?? -1,
    mode,
    direction: direction?.index ?? -1,
    monthFirst: dates.some((v) => !parseDate(v)) && dates.every((v) => parseDate(v, true)),
  };
}

// --- 4. Du tableau aux dépenses ---

function readTransactions({ headers, rows }, mapping) {
  const plainHeaders = headers.map(plain);
  const currency = plainHeaders.findIndex((h) => /^(currency|devise|munt|valuta)$/.test(h));
  const state = plainHeaders.findIndex((h) => /^(state|etat|status|statut)$/.test(h));
  const result = { expenses: [], from: null, to: null, unreadable: 0, foreign: 0 };

  for (const row of rows) {
    const cell = (index) => row[index] || "";
    if (state >= 0 && /revert|declin|fail|annul|refus|rejet/.test(plain(cell(state)))) continue;
    if (currency >= 0 && cell(currency) && !/^(eur|€)$/i.test(cell(currency))) { result.foreign++; continue; }

    const date = parseDate(cell(mapping.date), mapping.monthFirst);
    const label = cell(mapping.name);
    const amount = parseAmount(cell(mapping.amount));
    if (date && mapping.mode === "debit" && !cell(mapping.amount)) continue; // Ligne de crédit.
    if (!date || !label || amount === null) { result.unreadable++; continue; }

    if (!result.from || date < result.from) result.from = date;
    if (!result.to || date > result.to) result.to = date;
    const isExpense = mapping.mode === "signed" ? amount < 0
      : mapping.mode === "debit" ? amount !== 0
      : amount !== 0 && DEBIT_WORDS.has(plain(cell(mapping.direction)));
    if (isExpense) result.expenses.push({ date, label, cents: Math.abs(amount) });
  }
  result.expenses.sort((a, b) => a.date.localeCompare(b.date));
  return result;
}

// --- 5. Reconnaître le marchand ---

const KNOWN_SERVICES = [
  [/netflix/, "Netflix"], [/spotify/, "Spotify"], [/disney ?plus/, "Disney+"],
  [/youtube ?premium|google youtube/, "YouTube Premium"],
  [/(amazon|amzn) ?prime|prime ?video/, "Amazon Prime"], [/deezer/, "Deezer"],
  [/canal ?plus/, "Canal+"], [/hbo ?max/, "HBO Max"], [/paramount ?plus/, "Paramount+"],
  [/crunchyroll/, "Crunchyroll"], [/videoland/, "Videoland"], [/viaplay/, "Viaplay"],
  [/audible/, "Audible"], [/\badobe/, "Adobe"], [/microsoft ?365/, "Microsoft 365"],
  [/openai|chatgpt/, "ChatGPT"], [/anthropic|claude ai/, "Claude"], [/github/, "GitHub"],
  [/notion labs/, "Notion"], [/dropbox/, "Dropbox"], [/google ?one\b/, "Google One"],
  [/icloud/, "iCloud"], [/game ?pass/, "Xbox Game Pass"], [/basic ?fit/, "Basic-Fit"],
  [/fitness ?park/, "Fitness Park"], [/train ?more/, "TrainMore"], [/swapfiets/, "Swapfiets"], [/nordvpn/, "NordVPN"],
  [/expressvpn/, "ExpressVPN"], [/\bcanva\b/, "Canva"], [/duolingo/, "Duolingo"],
  [/\bstrava\b/, "Strava"], [/\btinder\b/, "Tinder"], [/linkedin/, "LinkedIn"],
  [/uber ?one\b/, "Uber One"], [/free mobile/, "Free Mobile"], [/\bsosh\b/, "Sosh"],
  [/red by sfr/, "RED by SFR"], [/bouygues telecom/, "Bouygues Telecom"],
  [/\bodido\b/, "Odido"], [/\bkpn\b/, "KPN"], [/\bziggo\b/, "Ziggo"], [/\bsimyo\b/, "Simyo"],
];

// Réguliers, mais rarement des abonnements qu'on veut suivre : jamais cochés d'office.
const NOT_SUBSCRIPTION = /\b(loyer|huur|rent|hypothe\w*|pret|credit immobilier|salaire|salary|epargne|savings|spaar\w*|virement|impots?|dgfip|belasting\w*|edf|engie|eneco|vattenfall|essent|greenchoice|energie|electricite|eau|water|assurances?|insurance|\w*verzekering\w*|frais bancaires|bankkosten)\b/;

const NOISE = new Set(("cb carte card prlv prelevement sepa paiement payment achat facture facturette vir inst "
  + "du de le la et par bea gea ecom betaalpas pas incasso algemeen doorlopend ideal pos paypal sumup "
  + "com www http https bv ab sa sas sarl inc ltd gmbh nl fr eur").split(" "));

function merchantInfo(label) {
  // ABN AMRO écrit ".../NAME/SPOTIFY AB/MARF/..." ou "Naam: SPOTIFY AB     Machtiging: ...".
  const named = /\/NAME\/([^/]+)/i.exec(label)
    || /\bNaam:\s*(.+?)(?=\s{2,}|\s+(?:Machtiging|Omschrijving|IBAN|Kenmerk):|$)/i.exec(label);
  const text = plain(named ? named[1] : label.replace(/,\s*pas\s*\d+.*/i, ""))
    .replace(/\+/g, "plus").replace(/[^a-z0-9]+/g, " ").trim();

  const known = KNOWN_SERVICES.find(([pattern]) => pattern.test(text));
  if (known) return { key: known[1], name: known[1], known: true, excluded: false };

  // Les mots avec des chiffres sont des dates ou des références qui changent chaque mois.
  const words = text.split(" ").filter((word) => word.length > 1 && !/\d/.test(word) && !NOISE.has(word));
  const key = words.slice(0, 4).join(" ") || text;
  return {
    key,
    name: key.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
    known: false,
    excluded: NOT_SUBSCRIPTION.test(text),
  };
}

// --- 6. Repérer ce qui revient ---

const INTERVALS = { weekly: [6, 8], monthly: [26, 35], quarterly: [85, 97], yearly: [355, 375] };

function cycleDays(cycle) {
  return 365 / CYCLES[cycle].perYear;
}

// Toutes les 4 semaines et non chaque mois : des écarts de 28 jours, sans les mois de 30 ou 31.
function isFourWeekly(gaps) {
  const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  return gaps.length >= 2 && gaps.every((gap) => gap >= 27 && gap <= 29) && average <= 28.25;
}

// La fréquence commune à tous les paiements, ou null s'ils sont irréguliers.
// Avec `variable`, le montant peut changer à chaque fois, du simple au double au plus.
function regularCycle(payments, variable = false) {
  const gaps = payments.slice(1).map((p, i) => daysBetween(payments[i].date, p.date));
  const cycle = isFourWeekly(gaps) ? "fourweekly" : Object.keys(INTERVALS).find((name) =>
    gaps.every((gap) => gap >= INTERVALS[name][0] && gap <= INTERVALS[name][1]));
  if (!cycle || (cycle === "weekly" && payments.length < 4)) return null;

  if (variable) {
    const amounts = payments.map((p) => p.cents);
    return Math.max(...amounts) <= Math.min(...amounts) * 2 ? cycle : null;
  }

  // Un abonnement change rarement de prix ; des courses ou l'électricité, si.
  let changes = 0;
  for (let i = 1; i < payments.length; i++) {
    const [a, b] = [payments[i - 1].cents, payments[i].cents];
    if (a === b) continue;
    changes++;
    if (Math.max(a, b) > Math.min(a, b) * 1.6) return null;
  }
  return changes <= (payments.length < 6 ? 1 : 2) ? cycle : null;
}

// On essaie depuis le début, puis en ignorant les plus anciens (frais d'inscription, pause...).
function findSeries(payments, variable = false) {
  for (let start = 0; start <= payments.length - 3; start++) {
    const series = payments.slice(start);
    const cycle = regularCycle(series, variable);
    if (cycle) return { series, cycle };
  }
  return null;
}

// Un montant variable n'est accepté que si le libellé évoque un abonnement ou un
// prélèvement automatique. Sinon, des courses hebdomadaires passeraient pour un abonnement.
const MEMBERSHIP = /membership|abonnement|lidmaatschap|contributie|subscription|cotisation|adhesion/;
const DIRECT_DEBIT = /incasso|prlv|prelevement|direct debit/;

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()];
}

// confidence : "sure" (3 paiements réguliers ou plus), "maybe" (2 paiements),
// "guess" (service connu, mais fréquence supposée).
// Si le montant varie, `cents` est la moyenne et `range` donne le minimum et le maximum.
function detectSubscriptions({ expenses, to }) {
  const found = [];
  const add = (info, payments, cycle, confidence, range = null) => {
    const last = payments[payments.length - 1];
    const average = Math.round(payments.reduce((sum, p) => sum + p.cents, 0) / payments.length);
    found.push({
      key: info.key, name: info.name, known: info.known, excluded: info.excluded,
      cents: range ? average : last.cents, range, date: last.date, count: payments.length, cycle, confidence,
      stopped: daysBetween(last.date, to) > cycleDays(cycle) * 1.5,
    });
  };

  for (const group of groupBy(expenses, (e) => merchantInfo(e.label).key)) {
    const info = merchantInfo(group[0].label);
    const whole = findSeries(group);
    if (whole) { add(info, whole.series, whole.cycle, "sure"); continue; }

    // Plusieurs abonnements chez le même marchand (Apple, par exemple) : on sépare par prix.
    const byPrice = groupBy(group, (e) => e.cents).map((payments) => findSeries(payments)).filter(Boolean);
    if (byPrice.length) {
      for (const { series, cycle } of byPrice) add(info, series, cycle, "sure");
      continue;
    }

    const text = plain(group[group.length - 1].label);
    const isMembership = info.known || MEMBERSHIP.test(text);
    const variable = (isMembership || DIRECT_DEBIT.test(text)) && findSeries(group, true);
    if (variable) {
      const amounts = variable.series.map((p) => p.cents);
      add(info, variable.series, variable.cycle, isMembership ? "sure" : "maybe", [Math.min(...amounts), Math.max(...amounts)]);
      continue;
    }

    const pair = group.length === 2 && group[0].cents === group[1].cents && regularCycle(group);
    if (pair) add(info, group, pair, "maybe");
    else if (info.known) add(info, group.slice(-1), "monthly", "guess");
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

// --- 7. Comparer avec ce qui est déjà dans l'app ---

// status : "new", "update" (prix, fréquence ou compte différent), "same", ou "stop".
function reconcile(detected, subs, accountId, accountIds, { from, to }) {
  const candidates = subs.filter((sub) => sub.accountId === accountId || !accountIds.includes(sub.accountId));
  const keyOf = (sub) => sub.merchant || merchantInfo(sub.name).key;
  const matches = new Map();
  const used = new Set();
  // Les prix identiques d'abord, pour ne pas mélanger deux abonnements du même marchand.
  for (const samePrice of [true, false]) {
    for (const item of detected) {
      if (matches.has(item)) continue;
      const sub = candidates.find((s) =>
        !used.has(s) && keyOf(s) === item.key && (!samePrice || s.cents === item.cents));
      if (sub) { matches.set(item, sub); used.add(sub); }
    }
  }

  const items = detected.map((item) => {
    const sub = matches.get(item) || null;
    if (!sub) {
      return { ...item, sub, status: "new", checked: !item.stopped && !item.excluded && item.confidence !== "maybe" };
    }
    // Une fréquence seulement supposée ne remplace pas celle déjà enregistrée.
    const cycle = item.confidence === "sure" || item.range ? item.cycle : sub.cycle;
    if (item.stopped) return { ...item, sub, cycle, status: sub.active ? "stop" : "same", checked: false };
    const changed = sub.cents !== item.cents || sub.cycle !== cycle || sub.accountId !== accountId;
    return { ...item, sub, cycle, status: changed ? "update" : "same", checked: changed };
  });

  // Déjà importés de ce compte, mais absents d'un relevé assez long pour les contenir.
  for (const sub of candidates) {
    if (used.has(sub) || !sub.merchant || !sub.active || sub.accountId !== accountId) continue;
    if (!from || daysBetween(from, to) < cycleDays(sub.cycle) * 1.5) continue;
    items.push({ name: sub.name, cents: sub.cents, cycle: sub.cycle, sub, status: "stop", checked: false });
  }
  return items;
}
