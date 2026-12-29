// Affichage, formulaire et sauvegarde. Les calculs sont dans logic.js.

const STORAGE_KEY = "subtrack.v1";
const ACCOUNTS_KEY = "subtrack.accounts";
const UPCOMING_DAYS = 30;

const $ = (id) => document.getElementById(id);
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const dayFormat = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
const fullFormat = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const formatMoney = (cents) => euros.format(cents / 100);
const formatPrice = (sub) => (sub.variable ? "≈ " : "") + formatMoney(sub.cents);

let subs = load(STORAGE_KEY, isValidSub);
let accounts = load(ACCOUNTS_KEY, isValidAccount);
let filter = "all"; // "all", "none" (sans compte) ou l'identifiant d'un compte.
let editingId = null;
let editingAccountId = null;
let undoAction = null;
let undoTimer = null;

// --- Sauvegarde ---

function showNotice(text) {
  $("notice").textContent = text;
  $("notice").hidden = false;
}

function load(key, isValid) {
  let raw = null;
  try {
    raw = localStorage.getItem(key);
    if (raw === null) return [];
    const data = JSON.parse(raw);
    if (Array.isArray(data) && data.every(isValid)) return data;
  } catch {
    // Traité ci-dessous : stockage bloqué ou contenu illisible.
  }
  if (raw !== null) {
    // On garde une copie avant que la prochaine sauvegarde n'écrase tout.
    try { localStorage.setItem(`${key}.backup`, raw); } catch { /* rien à faire de plus */ }
    showNotice("Tes données enregistrées sont illisibles. Une copie a été gardée dans le navigateur.");
  }
  return [];
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(subs));
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    showNotice("Impossible d'enregistrer dans ce navigateur : tes changements seront perdus en fermant la page.");
  }
}

// --- Comptes ---

// Un compte supprimé laisse son identifiant sur les abonnements : ils comptent
// alors comme "sans compte", et annuler la suppression suffit à tout rétablir.
function accountOf(sub) {
  return accounts.find((account) => account.id === sub.accountId) || null;
}

function subsIn(view) {
  if (view === "all") return subs;
  return subs.filter((sub) => (accountOf(sub)?.id ?? "none") === view);
}

function fillAccountSelect(select, selectedId) {
  select.replaceChildren(
    new Option("Sans compte", ""),
    ...accounts.map((account) => new Option(account.name, account.id)),
  );
  select.value = accounts.some((account) => account.id === selectedId) ? selectedId : "";
}

function findAccountByName(name) {
  return accounts.find((account) => plain(account.name) === plain(name));
}

function renderAccounts() {
  const views = [["all", "Tous"], ...accounts.map((account) => [account.id, account.name])];
  if (accounts.length && subsIn("none").length) views.push(["none", "Sans compte"]);
  $("accounts").hidden = accounts.length === 0;
  $("accounts").replaceChildren(...views.map(([view, name]) => {
    const button = element("button", "account", name);
    button.type = "button";
    button.dataset.view = view;
    button.setAttribute("aria-pressed", String(view === filter));
    button.append(element("small", "", `${formatMoney(totals(subsIn(view)).monthly)}/mois`));
    button.addEventListener("click", () => {
      filter = view;
      render();
      $("accounts").querySelector(`[data-view="${view}"]`).focus();
    });
    return button;
  }));
  $("edit-account").hidden = !accounts.some((account) => account.id === filter);
}

function openAccountDialog(account = null) {
  editingAccountId = account ? account.id : null;
  $("account-title").textContent = account ? "Modifier le compte" : "Nouveau compte";
  $("account-name").value = account ? account.name : "";
  $("account-delete").hidden = !account;
  $("account-error").textContent = "";
  $("account-dialog").showModal();
  $("account-name").focus();
}

$("account-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("account-name").value.trim();
  const twin = findAccountByName(name);
  if (!name || (twin && twin.id !== editingAccountId)) {
    $("account-error").textContent = name ? "Tu as déjà un compte avec ce nom." : "Donne un nom au compte.";
    $("account-name").focus();
    return;
  }
  const existing = accounts.find((account) => account.id === editingAccountId);
  if (existing) existing.name = name;
  else {
    const account = { id: newId(), name };
    accounts.push(account);
    filter = account.id;
  }
  save();
  $("account-dialog").close();
  render();
});

$("account-delete").addEventListener("click", () => {
  const removed = accounts.find((account) => account.id === editingAccountId);
  $("account-dialog").close();
  if (!removed) return;
  accounts = accounts.filter((account) => account !== removed);
  filter = "all";
  save();
  render();
  showUndo(`Compte ${removed.name} supprimé, ses abonnements sont gardés.`, () => accounts.push(removed));
});

$("account-cancel").addEventListener("click", () => $("account-dialog").close());
$("add-account").addEventListener("click", () => openAccountDialog());
$("edit-account").addEventListener("click", () => openAccountDialog(accounts.find((account) => account.id === filter)));

// --- Affichage ---

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function relativeDay(iso, today) {
  const days = daysBetween(today, iso);
  if (days === 0) return "aujourd'hui";
  if (days === 1) return "demain";
  return `dans ${days} jours`;
}

function renderSubs(today) {
  const sorted = [...subsIn(filter)].sort((a, b) => yearlyCents(b) - yearlyCents(a) || a.name.localeCompare(b.name, "fr"));
  $("subs").replaceChildren(...sorted.map((sub) => {
    const row = element("li", "sub");
    row.classList.toggle("off", !sub.active);

    const toggle = element("input", "switch");
    toggle.type = "checkbox";
    toggle.setAttribute("role", "switch");
    toggle.checked = sub.active;
    toggle.setAttribute("aria-label", `${sub.name} allumé`);
    toggle.addEventListener("change", () => {
      sub.active = toggle.checked;
      row.classList.toggle("off", !sub.active);
      save();
      renderSummary(todayISO());
    });

    const edit = element("button", "details");
    edit.type = "button";
    edit.setAttribute("aria-label", `Modifier ${sub.name}`);
    const text = element("span", "text");
    const account = filter === "all" ? accountOf(sub) : null;
    if (account) text.append(element("span", "tag", account.name));
    text.append(
      element("span", "name", sub.name),
      element("span", "next", `Prochain : ${fullFormat.format(toDate(nextPayment(sub, today)))}`),
    );
    const price = element("span", "price", formatPrice(sub));
    price.append(element("small", "", CYCLES[sub.cycle].short));
    edit.append(text, price);
    edit.addEventListener("click", () => openDialog(sub));

    const remove = element("button", "remove", "×");
    remove.type = "button";
    remove.title = "Supprimer";
    remove.setAttribute("aria-label", `Supprimer ${sub.name}`);
    remove.addEventListener("click", () => removeSub(sub.id));

    row.append(toggle, edit, remove);
    return row;
  }));
}

// Séparé de la liste pour que l'interrupteur garde le focus quand on clique.
function renderSummary(today) {
  const shown = subsIn(filter);
  const { monthly, yearly, saved } = totals(shown);
  renderAccounts();
  $("monthly").textContent = formatMoney(monthly);
  $("yearly").textContent = formatMoney(yearly);
  $("saved").textContent = formatMoney(saved);
  $("saved-block").classList.toggle("none", saved === 0);

  const payments = upcomingPayments(shown, today, UPCOMING_DAYS);
  const sum = payments.reduce((total, payment) => total + payment.sub.cents, 0);
  $("upcoming-total").textContent = payments.length
    ? `${formatMoney(sum)} à prévoir.`
    : "Aucun prélèvement prévu.";
  $("upcoming").replaceChildren(...payments.map(({ sub, date }) => {
    const row = element("li");
    const day = element("time", "day", dayFormat.format(toDate(date)));
    day.dateTime = date;
    const text = element("span", "text");
    text.append(element("span", "name", sub.name), element("span", "next", relativeDay(date, today)));
    row.append(day, text, element("span", "price", formatPrice(sub)));
    return row;
  }));
}

function render() {
  const today = todayISO();
  const started = subs.length > 0 || accounts.length > 0;
  $("empty").hidden = started;
  $("dashboard").hidden = !started;
  if (filter !== "all" && !accounts.some((account) => account.id === filter)
    && !(filter === "none" && accounts.length && subsIn("none").length)) filter = "all";
  $("no-subs").hidden = subsIn(filter).length > 0;
  $("subs").hidden = subsIn(filter).length === 0;
  renderSubs(today);
  renderSummary(today);
}

// --- Suppression ---

// Pas de confirmation : on supprime tout de suite et on laisse le temps d'annuler.
function removeSub(id) {
  const removed = subs.find((sub) => sub.id === id);
  if (!removed) return;
  subs = subs.filter((sub) => sub.id !== id);
  save();
  render();
  showUndo(`${removed.name} supprimé.`, () => subs.push(removed));
}

function showUndo(text, action) {
  undoAction = action;
  $("undo-text").textContent = text;
  $("undo-bar").hidden = false;
  $("undo").focus();
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, 10000);
}

function hideUndo() {
  clearTimeout(undoTimer);
  undoAction = null;
  $("undo-bar").hidden = true;
}

$("undo").addEventListener("click", () => {
  if (undoAction) undoAction();
  hideUndo();
  save();
  render();
});

// --- Formulaire ---

function openDialog(sub = null) {
  editingId = sub ? sub.id : null;
  $("dialog-title").textContent = sub ? "Modifier l'abonnement" : "Nouvel abonnement";
  $("name").value = sub ? sub.name : "";
  $("price").value = sub ? (sub.cents / 100).toFixed(2).replace(".", ",") : "";
  $("cycle").value = sub ? sub.cycle : "monthly";
  $("date").value = sub ? sub.date : todayISO();
  fillAccountSelect($("account"), sub ? sub.accountId : filter);
  $("account-field").hidden = accounts.length === 0;
  $("delete").hidden = !sub;
  $("error").textContent = "";
  $("dialog").showModal();
  $("name").focus();
}

function fail(field, message) {
  $("error").textContent = message;
  $(field).focus();
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("name").value.trim();
  const cents = parsePrice($("price").value);
  const date = $("date").value;
  if (!name) return fail("name", "Donne un nom à l'abonnement.");
  if (cents === null) return fail("price", "Entre un prix supérieur à 0, par exemple 9,99.");
  if (!isValidDate(date)) return fail("date", "Choisis la date d'un prélèvement.");

  const values = { name, cents, date, cycle: $("cycle").value, accountId: $("account").value };
  const existing = subs.find((sub) => sub.id === editingId);
  if (existing) {
    // Un prix corrigé à la main n'est plus une moyenne.
    if (existing.cents !== cents) existing.variable = false;
    Object.assign(existing, values);
  }
  else subs.push({ id: newId(), active: true, ...values });

  if (filter !== "all" && filter !== (values.accountId || "none")) filter = "all";
  save();
  $("dialog").close();
  render();
});

$("delete").addEventListener("click", () => {
  $("dialog").close();
  removeSub(editingId);
});

$("cancel").addEventListener("click", () => $("dialog").close());
$("add").addEventListener("click", () => openDialog());

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

$("examples").addEventListener("click", () => {
  const today = todayISO();
  // Prix inventés, juste pour la démonstration.
  subs = [
    ["Salle de sport", 2499, "monthly", 3],
    ["Streaming vidéo", 1399, "monthly", 9],
    ["Musique", 699, "monthly", 16],
    ["Stockage cloud", 299, "monthly", 1],
    ["Antivirus", 3999, "yearly", 22],
  ].map(([name, cents, cycle, inDays]) =>
    ({ id: newId(), name, cents, cycle, date: addDays(today, inDays), active: true }));
  save();
  render();
});

// --- Démarrage ---

for (const [value, { label }] of Object.entries(CYCLES)) {
  $("cycle").append(new Option(label.charAt(0).toUpperCase() + label.slice(1), value));
}

// Garder deux onglets ouverts d'accord entre eux.
window.addEventListener("storage", (event) => {
  if (![STORAGE_KEY, ACCOUNTS_KEY, null].includes(event.key)) return;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  subs = load(STORAGE_KEY, isValidSub);
  accounts = load(ACCOUNTS_KEY, isValidAccount);
  render();
});

// Si la page est restée ouverte pendant la nuit, les dates doivent avancer.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !document.querySelector("dialog[open]")) render();
});

render();
