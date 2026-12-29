// Calculs purs de SubTrack : aucun accès à la page ni au stockage ici.
// Les montants sont en centimes (entiers) et les dates au format "AAAA-MM-JJ".

const CYCLES = {
  weekly:    { label: "par semaine",   short: "/sem.",  perYear: 52, days: 7 },
  fourweekly: { label: "toutes les 4 semaines", short: "/4 sem.", perYear: 13, days: 28 },
  monthly:   { label: "par mois",      short: "/mois",  perYear: 12, months: 1 },
  quarterly: { label: "par trimestre", short: "/trim.", perYear: 4,  months: 3 },
  yearly:    { label: "par an",        short: "/an",    perYear: 1,  months: 12 },
};

const DAY_MS = 24 * 60 * 60 * 1000;

// On calcule en UTC pour que le changement d'heure ne décale jamais un jour.
function toDate(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function toISO(date) {
  return date.toISOString().slice(0, 10);
}

function isValidDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const date = toDate(iso);
  return !Number.isNaN(date.getTime()) && toISO(date) === iso;
}

function todayISO(now = new Date()) {
  return toISO(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
}

function addDays(iso, days) {
  return toISO(new Date(toDate(iso).getTime() + days * DAY_MS));
}

function daysBetween(from, to) {
  return Math.round((toDate(to) - toDate(from)) / DAY_MS);
}

// Le 31 devient le dernier jour des mois plus courts.
function addMonths(iso, months) {
  const date = toDate(iso);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return toISO(new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay))));
}

// Le n-ième prélèvement, toujours calculé depuis la date de départ :
// un abonnement du 31 repasse ainsi au 31 après février.
function occurrence(sub, n) {
  const cycle = CYCLES[sub.cycle];
  return cycle.days
    ? addDays(sub.date, n * cycle.days)
    : addMonths(sub.date, n * cycle.months);
}

// Numéro du premier prélèvement prévu à partir de `from` (inclus).
function firstIndexFrom(sub, from) {
  const elapsed = daysBetween(sub.date, from);
  if (elapsed <= 0) return 0;
  const cycle = CYCLES[sub.cycle];
  const longestCycle = cycle.days || cycle.months * 31;
  let n = Math.floor(elapsed / longestCycle);
  while (occurrence(sub, n) < from) n++;
  return n;
}

function nextPayment(sub, from) {
  return occurrence(sub, firstIndexFrom(sub, from));
}

// Prélèvements des abonnements allumés, de `from` à `from + days` inclus.
function upcomingPayments(subs, from, days) {
  const end = addDays(from, days);
  const payments = [];
  for (const sub of subs) {
    if (!sub.active) continue;
    for (let n = firstIndexFrom(sub, from); occurrence(sub, n) <= end; n++) {
      payments.push({ sub, date: occurrence(sub, n) });
    }
  }
  return payments.sort(
    (a, b) => a.date.localeCompare(b.date) || a.sub.name.localeCompare(b.sub.name, "fr"),
  );
}

function yearlyCents(sub) {
  return sub.cents * CYCLES[sub.cycle].perYear;
}

function totals(subs) {
  let yearly = 0;
  let saved = 0;
  for (const sub of subs) {
    if (sub.active) yearly += yearlyCents(sub);
    else saved += yearlyCents(sub);
  }
  return { yearly, monthly: Math.round(yearly / 12), saved };
}

// Accepte "9,99", "9.99" ou "9,99 €". Renvoie des centimes, ou null si invalide.
function parsePrice(text) {
  const clean = text.replace(/[\s€]/g, "").replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return cents > 0 ? cents : null;
}

function isValidAccount(account) {
  return Boolean(account) && typeof account.id === "string" && typeof account.name === "string";
}

function isValidSub(sub) {
  return Boolean(sub)
    && typeof sub.id === "string"
    && typeof sub.name === "string"
    && Number.isInteger(sub.cents) && sub.cents > 0
    && Object.hasOwn(CYCLES, sub.cycle)
    && typeof sub.date === "string" && isValidDate(sub.date)
    && typeof sub.active === "boolean";
}
