// L'écran d'import d'un relevé. La lecture et la détection sont dans import.js.

const NEW_ACCOUNT = "new";
const MAX_FILE_BYTES = 10 * 1024 * 1024;

let table = null;   // Le relevé lu : { headers, rows }
let found = [];     // Les propositions affichées, avec leur case cochée ou non

function importAccount() {
  return accounts.find((account) => account.id === $("import-account").value) || null;
}

// Reconnaît un fichier de même forme, pour réutiliser les réglages du compte.
function tableSignature() {
  return table.headers.join("|");
}

function openImport() {
  table = null;
  found = [];
  $("import-form").reset();
  $("import-account").replaceChildren(
    ...accounts.map((account) => new Option(account.name, account.id)),
    new Option("Nouveau compte…", NEW_ACCOUNT),
  );
  if (accounts.some((account) => account.id === filter)) $("import-account").value = filter;
  $("import-new").hidden = $("import-account").value !== NEW_ACCOUNT;
  $("import-content").hidden = true;
  $("import-error").textContent = "";
  updateImportButton();
  $("import-dialog").showModal();
}

async function readFile() {
  const file = $("import-file").files[0];
  table = null;
  found = [];
  $("import-content").hidden = true;
  $("import-error").textContent = "";
  updateImportButton();
  if (!file) return;

  let error = "";
  let parsed = null;
  if (file.size > MAX_FILE_BYTES) {
    error = "Ce fichier est trop gros pour un relevé (10 Mo maximum).";
  } else {
    try {
      const text = decodeText(await file.arrayBuffer());
      if (/^(%PDF|PK)/.test(text)) error = "C'est un PDF ou un fichier Excel. Il me faut un CSV : le guide au-dessus montre où le trouver dans ta banque.";
      else parsed = parseTable(text);
      if (!error && !parsed) error = "Je ne trouve pas de colonnes dans ce fichier. Vérifie que c'est bien un export CSV.";
    } catch {
      error = "Impossible de lire ce fichier. Réessaie, ou exporte-le à nouveau.";
    }
  }
  if ($("import-file").files[0] !== file) return; // Un autre fichier a été choisi entre-temps.
  if (error) {
    $("import-error").textContent = error;
    return;
  }

  table = parsed;
  showMapping();
  analyse();
  $("mapping").open = found.length === 0;
  $("import-content").hidden = false;
}

// --- Réglage des colonnes ---

function showMapping() {
  const saved = importAccount()?.importSettings;
  const mapping = saved?.signature === tableSignature() ? saved.mapping : guessMapping(table);
  for (const field of ["date", "name", "amount", "direction"]) {
    $(`map-${field}`).replaceChildren(
      new Option("Choisir…", "-1"),
      ...table.headers.map((header, index) => new Option(header, String(index))),
    );
    $(`map-${field}`).value = String(mapping[field]);
  }
  $("map-mode").value = mapping.mode;
  $("map-order").value = mapping.monthFirst ? "month" : "day";
}

function readMapping() {
  const column = (field) => Number($(`map-${field}`).value);
  return {
    date: column("date"),
    name: column("name"),
    amount: column("amount"),
    direction: column("direction"),
    mode: $("map-mode").value,
    monthFirst: $("map-order").value === "month",
  };
}

// --- Résultats ---

const plural = (count, one, many) => `${count} ${count > 1 ? many : one}`;
const formatDay = (iso) => fullFormat.format(toDate(iso));

function analyse() {
  const mapping = readMapping();
  const read = readTransactions(table, mapping);
  const accountId = importAccount()?.id ?? NEW_ACCOUNT;
  found = reconcile(detectSubscriptions(read), subs, accountId, accounts.map((account) => account.id), read);
  const order = { new: 0, update: 1, stop: 2, same: 3 };
  found.sort((a, b) => b.checked - a.checked || order[a.status] - order[b.status]);

  $("map-direction-field").hidden = mapping.mode !== "direction";
  $("preview").replaceChildren(...(read.expenses.length
    ? read.expenses.slice(0, 3).map((e) => element("li", "", `${formatDay(e.date)} · ${e.label} · ${formatMoney(e.cents)}`))
    : [element("li", "", "Aucune. Vérifie les colonnes ci-dessus.")]));

  const report = [];
  if (read.expenses.length) {
    report.push(`${plural(read.expenses.length, "dépense lue", "dépenses lues")}, relevé du ${formatDay(read.from)} au ${formatDay(read.to)}.`);
    if (!found.length) report.push("Aucun abonnement repéré.");
    if (daysBetween(read.from, read.to) < 60) {
      report.push("Le relevé est court : je ne peux guère reconnaître que les services connus.");
    }
  } else {
    report.push("Aucune dépense trouvée avec ces colonnes.");
  }
  if (read.unreadable) report.push(`${plural(read.unreadable, "ligne ignorée car illisible", "lignes ignorées car illisibles")}.`);
  if (read.foreign) report.push(`${plural(read.foreign, "ligne ignorée car pas en euros", "lignes ignorées car pas en euros")}.`);
  $("import-report").textContent = report.join(" ");

  $("found").replaceChildren(...found.map(renderFound));
  updateImportButton();
}

function explain(item) {
  const { sub } = item;
  if (item.status === "stop") {
    return item.date
      ? `Plus prélevé depuis le ${formatDay(item.date)}. Coche pour l'éteindre.`
      : "N'apparaît plus dans ce relevé. Coche pour l'éteindre.";
  }
  if (item.status === "same") {
    if (item.stopped) return "Déjà éteint, et plus prélevé.";
    return sub.active ? "Déjà dans ta liste, rien à changer." : "Éteint dans SubTrack, mais toujours prélevé.";
  }
  if (item.status === "update") {
    const changes = [];
    if (sub.cents !== item.cents) changes.push(`prix ${formatMoney(sub.cents)} → ${formatMoney(item.cents)}`);
    if (sub.cycle !== item.cycle) changes.push(`fréquence ${CYCLES[sub.cycle].label} → ${CYCLES[item.cycle].label}`);
    if (!accountOf(sub)) changes.push("rattaché à ce compte");
    return `Mise à jour : ${changes.join(", ")}.`;
  }
  if (item.stopped) return `Plus prélevé depuis le ${formatDay(item.date)}.`;
  if (item.excluded) return "Régulier, mais sans doute pas un abonnement.";
  if (item.range) {
    const range = `${item.count} paiements réguliers de ${formatMoney(item.range[0])} à ${formatMoney(item.range[1])}, prix moyen affiché.`;
    return item.confidence === "maybe" ? `${range} Coche si c'est un abonnement.` : range;
  }
  if (item.confidence === "guess") return `Service connu, fréquence à vérifier. Dernier paiement le ${formatDay(item.date)}.`;
  if (item.confidence === "maybe") return `2 paiements seulement, à vérifier. Dernier le ${formatDay(item.date)}.`;
  return `${item.count} paiements réguliers, dernier le ${formatDay(item.date)}.`;
}

function renderFound(item, index) {
  const row = element("li");
  const box = element("input");
  box.type = "checkbox";
  box.id = `found-${index}`;
  box.checked = item.checked;
  box.disabled = item.status === "same";
  box.addEventListener("change", () => {
    item.checked = box.checked;
    updateImportButton();
  });
  const label = element("label", "", item.sub ? item.sub.name : item.name);
  label.htmlFor = box.id;

  const cost = element("span", "cost", (item.range ? "≈ " : "") + formatMoney(item.cents));
  if (item.status === "new") {
    const cycle = element("select");
    cycle.setAttribute("aria-label", `Fréquence de ${item.name}`);
    cycle.append(...Object.entries(CYCLES).map(([value, { label: text }]) => new Option(text, value)));
    cycle.value = item.cycle;
    cycle.addEventListener("change", () => { item.cycle = cycle.value; });
    cost.append(cycle);
  } else {
    cost.append(element("small", "", CYCLES[item.cycle].short));
  }
  row.append(box, label, element("span", "next", explain(item)), cost);
  return row;
}

function updateImportButton() {
  const count = found.filter((item) => item.checked).length;
  $("import-save").disabled = count === 0;
  $("import-save").textContent = count ? `Valider (${count})` : "Valider";
}

// --- Validation ---

$("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const chosen = found.filter((item) => item.checked);
  if (!table || !chosen.length) return;

  let account = importAccount();
  if (!account) {
    const name = $("import-account-name").value.trim();
    if (!name || findAccountByName(name)) {
      $("import-error").textContent = name
        ? "Tu as déjà un compte avec ce nom : choisis-le dans la liste."
        : "Donne un nom au nouveau compte.";
      $("import-account-name").focus();
      return;
    }
    account = { id: newId(), name };
    accounts.push(account);
  }
  account.importSettings = { signature: tableSignature(), mapping: readMapping() };

  const added = new Set();
  const previous = new Map(); // Copie des abonnements modifiés, pour pouvoir annuler.
  for (const item of chosen) {
    if (item.sub) previous.set(item.sub.id, { ...item.sub });
    if (item.status === "stop") {
      item.sub.active = false;
      continue;
    }
    const values = { cents: item.cents, cycle: item.cycle, date: item.date, merchant: item.key, accountId: account.id, variable: Boolean(item.range) };
    if (item.sub) {
      Object.assign(item.sub, values);
    } else {
      const sub = { id: newId(), name: item.name, active: true, ...values };
      subs.push(sub);
      added.add(sub.id);
    }
  }

  filter = account.id;
  save();
  $("import-dialog").close();
  render();
  showUndo(`Relevé importé : ${plural(chosen.length, "changement", "changements")}.`, () => {
    subs = subs.filter((sub) => !added.has(sub.id)).map((sub) => previous.get(sub.id) || sub);
  });
});

$("import").addEventListener("click", openImport);
$("import-cancel").addEventListener("click", () => $("import-dialog").close());
$("import-file").addEventListener("change", readFile);
$("mapping").addEventListener("change", analyse);
$("import-account").addEventListener("change", () => {
  $("import-new").hidden = $("import-account").value !== NEW_ACCOUNT;
  $("import-error").textContent = "";
  if (!table) return;
  showMapping();
  analyse();
});
