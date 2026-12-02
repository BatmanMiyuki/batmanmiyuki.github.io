/* ============================================================================
   Compte — application cliente
   Tout est local (IndexedDB). Aucun réseau, aucun compte, aucune donnée envoyée.

   Sommaire :
     1. Utilitaires (formatage, DOM)
     2. Store  (IndexedDB, état, calculs)
     3. Sélecteurs dérivés (soldes, séries, statistiques)
     4. Rendu  (accueil, opérations, analyse, réglages)
     5. Graphiques SVG (courbe, donut, barres)
     6. Actions (ajouter, supprimer, exporter, verrouiller…)
     7. Démarrage + service worker
   ========================================================================= */

'use strict';

/* ============================================================ 1. UTILS === */

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const eurFmt = (opts = {}) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', ...opts });

const eur = eurFmt();
const eur0 = eurFmt({ maximumFractionDigits: 0 });

const money = (n) => eur.format(Number(n) || 0);
const signed = (n) => (n > 0 ? '+' : '') + eur.format(Number(n) || 0);
const hiddenMoney = '•••• €';

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const today = () => isoDate(new Date());

function parseDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(iso, n) {
  const d = parseDate(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / 86400000);
}

function fmtDate(iso, style = 'short') {
  const d = parseDate(iso);
  if (style === 'long') {
    return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function fmtDayLabel(iso) {
  const d = parseDate(iso);
  const t = today();
  if (iso === t) return "Aujourd'hui";
  if (iso === addDays(t, -1)) return 'Hier';
  const opts = { weekday: 'long', day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('fr-FR', opts);
}

function fmtMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
}

/** Transforme "12,50" / "12.50" / "1 234,50" en nombre. */
function parseAmount(raw) {
  const clean = String(raw).replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.');
  const n = Number.parseFloat(clean);
  return Number.isFinite(n) ? n : NaN;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('is-error', isError);
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-visible'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
    setTimeout(() => { el.hidden = true; }, 220);
  }, 2800);
}

/* ============================================================ 2. STORE === */

const DB_NAME = 'compte-db';
const DB_VERSION = 2;
const STORES = ['accounts', 'transactions', 'meta'];

let dbHandle = null;
let storageMode = 'indexeddb';

/* --------------------------------------------------------- adaptateurs
   IndexedDB est la solution normale (des milliers d'opérations, transactions
   atomiques). Si le navigateur le refuse (iframe isolée, navigation privée,
   stockage désactivé), on bascule sur localStorage pour ne rien perdre.
   ------------------------------------------------------------------- */

function openIndexedDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('accounts')) db.createObjectStore('accounts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('transactions')) {
        const st = db.createObjectStore('transactions', { keyPath: 'id' });
        st.createIndex('date', 'date');
        st.createIndex('account_id', 'account_id');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      /* ancien magasin « categories » : on le supprime (les libellés font office
         de catégories). Les opérations, elles, ne sont pas touchées. */
      if (db.objectStoreNames.contains('categories')) db.deleteObjectStore('categories');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('base bloquée'));
    setTimeout(() => reject(new Error('délai dépassé')), 4000);
  });
}

function reqP(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const idb = {
  async getAll(store) {
    const t = dbHandle.transaction(store, 'readonly');
    return reqP(t.objectStore(store).getAll());
  },
  async put(store, value) {
    const t = dbHandle.transaction(store, 'readwrite');
    t.objectStore(store).put(value);
    return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
  async bulkPut(store, values) {
    const t = dbHandle.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    values.forEach((v) => os.put(v));
    return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
  async del(store, key) {
    const t = dbHandle.transaction(store, 'readwrite');
    t.objectStore(store).delete(key);
    return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
  async clear(store) {
    const t = dbHandle.transaction(store, 'readwrite');
    t.objectStore(store).clear();
    return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
};

/* --- repli localStorage : même interface, données en JSON --- */
const LS_PREFIX = 'compte::';

const ls = {
  read(store) {
    try {
      const raw = localStorage.getItem(LS_PREFIX + store);
      const data = raw ? JSON.parse(raw) : [];
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  },
  write(store, rows) {
    try {
      localStorage.setItem(LS_PREFIX + store, JSON.stringify(rows));
    } catch {
      /* quota dépassé ou stockage bloqué : on bascule en mémoire */
      storageMode = 'memory';
      mem.data[store] = rows;
    }
  },
  async getAll(store) { return this.read(store); },
  async put(store, value) {
    const rows = this.read(store);
    const key = store === 'meta' ? 'key' : 'id';
    const i = rows.findIndex((r) => r[key] === value[key]);
    if (i >= 0) rows[i] = value; else rows.push(value);
    this.write(store, rows);
  },
  async bulkPut(store, values) {
    const rows = this.read(store);
    const key = store === 'meta' ? 'key' : 'id';
    for (const value of values) {
      const i = rows.findIndex((r) => r[key] === value[key]);
      if (i >= 0) rows[i] = value; else rows.push(value);
    }
    this.write(store, rows);
  },
  async del(store, key) {
    const k = store === 'meta' ? 'key' : 'id';
    this.write(store, this.read(store).filter((r) => r[k] !== key));
  },
  async clear(store) { this.write(store, []); },
};

/* --- dernier recours : mémoire vive (aperçu en iframe isolée, stockage
   totalement bloqué). L'application reste utilisable, sans persistance. --- */
const mem = {
  data: {},
  rows(store) { return (this.data[store] ||= []); },
  async getAll(store) { return [...this.rows(store)]; },
  async put(store, value) {
    const k = store === 'meta' ? 'key' : 'id';
    const rows = this.rows(store);
    const i = rows.findIndex((r) => r[k] === value[k]);
    if (i >= 0) rows[i] = value; else rows.push(value);
  },
  async bulkPut(store, values) { for (const v of values) await this.put(store, v); },
  async del(store, key) {
    const k = store === 'meta' ? 'key' : 'id';
    this.data[store] = this.rows(store).filter((r) => r[k] !== key);
  },
  async clear(store) { this.data[store] = []; },
};

async function storage() {
  if (storageMode === 'indexeddb' && dbHandle) return idb;
  if (storageMode !== 'indexeddb') return storageMode === 'localstorage' ? ls : mem;

  try {
    dbHandle = await openIndexedDB();
    storageMode = 'indexeddb';
    return idb;
  } catch {
    dbHandle = null;
    /* IndexedDB indisponible : on teste localStorage avant de se rabattre
       sur la mémoire (iframe isolée = les deux sont bloqués). */
    try {
      localStorage.setItem('compte::test', '1');
      localStorage.removeItem('compte::test');
      storageMode = 'localstorage';
      return ls;
    } catch {
      storageMode = 'memory';
      return mem;
    }
  }
}

const dbGetAll  = async (store) => (await storage()).getAll(store);
const dbPut     = async (store, value) => (await storage()).put(store, value);
const dbBulkPut = async (store, values) => (await storage()).bulkPut(store, values);
const dbDelete  = async (store, key) => (await storage()).del(store, key);
const dbClear   = async (store) => (await storage()).clear(store);

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Normalise une valeur lue en base (protection contre un import douteux). */
function normalizeKind(kind) {
  const v = String(kind ?? '').replace(/["'\s]/g, '').toLowerCase();
  return v === 'revenu' ? 'revenu' : 'depense';
}

function normalizeType(type) {
  const v = String(type ?? '').replace(/["'\s]/g, '').toLowerCase();
  return ['in', 'out', 'transfer_in', 'transfer_out'].includes(v) ? v : 'out';
}

/**
 * Convertit un montant stocké en nombre, quel que soit son format d'origine.
 * Les anciennes sauvegardes (ou un import JSON édité à la main) peuvent
 * contenir "120,50", "1 234,56 €", "1.234,56" ou "12.5" : on les accepte tous
 * au lieu de les ramener silencieusement à 0 — c'est ce qui faisait disparaître
 * des opérations du graphique et des totaux.
 */
function toAmountNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (raw == null) return 0;
  let t = String(raw).trim().replace(/[^\d,.-]/g, '');
  if (!t) return 0;

  /* format français : 1.234,56 → on retire les points, la virgule devient décimale */
  if (t.includes(',')) {
    const neg = t.trim().startsWith('-');
    t = t.replace(/-/g, '').replace(/\./g, '').replace(',', '.');
    return (neg ? -1 : 1) * (Number.parseFloat(t) || 0);
  }

  /* format anglo-saxon : 1,234.56 est déjà couvert (virgule = milliers retirée) */
  t = t.replace(/,/g, '');
  const n = Number.parseFloat(t);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Ramène une date au format ISO `AAAA-MM-JJ`. Accepte aussi `05/03/2026`,
 * `5/3/2026` et `2026/03/05` — formats qu'on trouve dans les vieux imports.
 * Renvoie une chaîne vide si vraiment illisible.
 */
function toIsoDate(raw) {
  const v = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  let m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);          // 05/03/2026
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = v.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);              // 2026/03/05
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return '';
}

/** Une opération est-elle inutilisable (montant nul ou date illisible) ? */
function isBrokenTx(t) {
  return !(t.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(t.date || ''));
}

/* --------------------------------------------------------- état mémoire */

/* Couleurs assignées aux libellés, dans l'ordre d'apparition. */
const CAT_COLORS = [
  '#8b9dff', '#5eead4', '#fbbf24', '#f472b6', '#60a5fa',
  '#a78bfa', '#34d399', '#fb923c', '#e879f9', '#4ade80',
  '#f87171', '#38bdf8', '#c084fc', '#facc15', '#2dd4bf',
];

/** Clé de regroupement d'un libellé (« Courses », "courses " → « courses »). */
const labelKey = (label) => (label || '').trim().toLowerCase();

/** Couleur stable pour un libellé : dépend du texte, pas de l'ordre. */
function labelColor(label) {
  const key = labelKey(label);
  if (!key) return 'var(--text-faint)';
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 997;
  return CAT_COLORS[hash % CAT_COLORS.length];
}

const app = {
  ready: false,
  accounts: [],
  transactions: [],
  meta: {
    onboarded: false,
    pin: null,
    theme: 'auto',
    private: false,
    lastAccount: null,
  },
  ui: {
    view: 'home',
    days: 30,
    chartMode: 'balance',
    txType: 'out',
    sheetType: 'out',
    filter: 'all',
    search: '',
    editingBudget: null,
  },
};

const ACCS = () => app.accounts;
const TXS = () => app.transactions;

const accById = (id) => ACCS().find((a) => a.id === id);

/** Nom lisible d'un type de compte. */
const KIND_LABEL = { courant: 'carte', epargne: 'épargne', cash: 'espèces' };
const kindLabel = (k) => KIND_LABEL[k] || k;

/** Solde d'un compte : la somme des mouvements (aucun solde stocké). */
function accountBalance(accountId) {
  let total = 0;
  for (const t of TXS()) {
    if (t.account_id !== accountId) continue;
    if (t.type === 'in' || t.type === 'transfer_in') total += t.amount;
    else total -= t.amount;
  }
  return Math.round(total * 100) / 100;
}

const totalBalance = () => Math.round(ACCS().reduce((s, a) => s + accountBalance(a.id), 0) * 100) / 100;

/* ==================================================== 3. SÉLECTEURS === */

/** Liste des mouvements, du plus récent au plus ancien. */
function sortedTx() {
  return [...TXS()].sort((a, b) => (a.date === b.date ? b.created_at - a.created_at : b.date.localeCompare(a.date)));
}

function txInRange(fromIso, toIso) {
  return TXS().filter((t) => t.date >= fromIso && t.date <= toIso);
}

function periodRange(days) {
  const to = today();
  /* une date illisible ne doit pas tirer toute la période vers l'arrière */
  const dates = TXS().map((t) => String(t.date || '')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (!days) {
    const first = dates.length ? dates.reduce((min, d) => (d < min ? d : min), to) : to;
    return { from: first < to ? first : to, to };
  }
  return { from: addDays(to, -days + 1), to };
}

/** Solde cumulé jour par jour sur une période. */
function balanceSeries(fromIso, toIso) {
  const cashIds = new Set(ACCS().filter((a) => a.kind === 'cash').map((a) => a.id));
  const running = { total: 0, cash: 0 };
  const deltas = new Map();

  for (const t of TXS()) {
    const d = (t.type === 'in' || t.type === 'transfer_in') ? t.amount : -t.amount;
    const isCash = cashIds.has(t.account_id);
    if (t.date < fromIso) {
      running.total += d;
      if (isCash) running.cash += d;
      continue;
    }
    if (t.date > toIso) continue;
    const entry = deltas.get(t.date) || { total: 0, cash: 0 };
    entry.total += d;
    if (isCash) entry.cash += d;
    deltas.set(t.date, entry);
  }

  const series = [];
  let cursor = fromIso;
  let guard = 0;
  while (cursor <= toIso && guard++ < 4000) {
    const day = deltas.get(cursor);
    if (day) {
      running.total += day.total;
      running.cash += day.cash;
    }
    series.push({
      date: cursor,
      balance: Math.round(running.total * 100) / 100,
      cash: Math.round(running.cash * 100) / 100,
      card: Math.round((running.total - running.cash) * 100) / 100,
    });
    cursor = addDays(cursor, 1);
  }
  return series;
}

function periodStats(fromIso, toIso) {
  const list = txInRange(fromIso, toIso);
  let income = 0;
  let expenses = 0;
  const byLabel = new Map();

  for (const t of list) {
    if (t.type === 'in') income += t.amount;
    if (t.type === 'out') {
      expenses += t.amount;
      /* le libellé EST la catégorie ; sans libellé → « Sans libellé » */
      const name = (t.label || '').trim() || 'Sans libellé';
      const key = labelKey(name);
      const entry = byLabel.get(key) || { key, name, total: 0, n: 0 };
      entry.total += t.amount;
      entry.n += 1;
      byLabel.set(key, entry);
    }
  }

  const labelBreakdown = [...byLabel.values()]
    .map((e) => ({
      id: e.key,
      name: e.name,
      color: labelColor(e.name),
      total: Math.round(e.total * 100) / 100,
      n: e.n,
    }))
    .sort((a, b) => b.total - a.total);

  const days = Math.max(1, daysBetween(fromIso, toIso) + 1);

  return {
    from: fromIso,
    to: toIso,
    days,
    income: Math.round(income * 100) / 100,
    expenses: Math.round(expenses * 100) / 100,
    net: Math.round((income - expenses) * 100) / 100,
    count: list.length,
    byLabel: labelBreakdown,
  };
}

/** Entrées / dépenses jour par jour (ou par semaine si la période est longue). */
function flowSeries(fromIso, toIso) {
  const days = daysBetween(fromIso, toIso) + 1;
  const bucketDays = days <= 100 ? 1 : days <= 400 ? 7 : 30;
  const buckets = [];
  const index = new Map();

  let cursor = fromIso;
  let guard = 0;
  while (cursor <= toIso && guard++ < 4000) {
    const entry = { date: cursor, income: 0, expenses: 0, from: cursor, to: cursor };
    buckets.push(entry);
    index.set(cursor, entry);
    for (let i = 0; i < bucketDays; i++) {
      const d = addDays(cursor, i);
      index.set(d, entry);
      entry.to = d;
    }
    cursor = addDays(cursor, bucketDays);
  }

  for (const t of TXS()) {
    if (t.date < fromIso || t.date > toIso) continue;
    if (t.type === 'transfer_in' || t.type === 'transfer_out') continue;
    const bucket = index.get(t.date);
    if (!bucket) continue;
    if (t.type === 'in') bucket.income += t.amount;
    else bucket.expenses += t.amount;
  }

  return buckets.map((b) => ({
    ...b,
    income: Math.round(b.income * 100) / 100,
    expenses: Math.round(b.expenses * 100) / 100,
  }));
}

/** Entrées / dépenses des 6 derniers mois. */
function monthlyTotals() {
  const months = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      income: 0,
      expenses: 0,
    });
  }
  const index = new Map(months.map((m) => [m.key, m]));
  for (const t of TXS()) {
    const m = index.get(t.date.slice(0, 7));
    if (!m) continue;
    if (t.type === 'in') m.income += t.amount;
    if (t.type === 'out') m.expenses += t.amount;
  }
  months.forEach((m) => {
    m.income = Math.round(m.income * 100) / 100;
    m.expenses = Math.round(m.expenses * 100) / 100;
  });
  return months;
}

/** Dépenses du mois en cours, regroupées par libellé (pour les budgets). */
function monthSpendingByLabel() {
  const ym = today().slice(0, 7);
  const map = new Map();
  for (const t of TXS()) {
    if (t.type !== 'out' || t.date.slice(0, 7) !== ym) continue;
    const key = labelKey(t.label || 'Sans libellé');
    map.set(key, (map.get(key) || 0) + t.amount);
  }
  return map;
}

/** Tous les libellés connus, du plus utilisé au moins utilisé. */
function knownLabels() {
  const map = new Map();
  for (const t of TXS()) {
    const name = (t.label || '').trim();
    if (!name) continue;
    const key = labelKey(name);
    const e = map.get(key) || { key, name, n: 0, last: '' };
    e.n += 1;
    if (t.date > e.last) e.last = t.date;
    map.set(key, e);
  }
  return [...map.values()].sort((a, b) => b.n - a.n || b.last.localeCompare(a.last));
}

/** Plafonds mensuels : stockés dans meta (clé « budgets »), par libellé. */
function budgets() {
  return app.meta.budgets || {};
}

async function persistBudgets(next) {
  app.meta.budgets = next;
  await saveMeta();
}

/* ============================================================ 4. RENDU === */

const VIEWS = {
  home: { el: '#view-home', render: renderHome },
  ops:  { el: '#view-ops',  render: renderOps },
  plan: { el: '#view-plan', render: renderPlan },
  more: { el: '#view-more', render: renderMore },
};

function setView(view) {
  app.ui.view = view;
  for (const [name, cfg] of Object.entries(VIEWS)) {
    const el = $(cfg.el);
    if (el) el.hidden = name !== view;
  }
  $$('.tab').forEach((b) => {
    const on = b.dataset.view === view;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  VIEWS[view].render();
  if (view !== 'ops') closeSheet();
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

function renderAll() {
  renderHome();                 // les chiffres d'accueil restent toujours à jour
  if (app.ui.view !== 'home') VIEWS[app.ui.view].render();
  renderChrome();
  renderRepairNote();
}

function applyTheme() {
  const meta = document.querySelector('meta[name="theme-color"]');
  const mode = app.meta.theme || 'auto';
  const dark = mode === 'dark'
    || (mode === 'auto' && !window.matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (meta) meta.setAttribute('content', dark ? '#08090d' : '#f6f7fa');
  const icon = $('#theme-icon');
  if (icon) icon.innerHTML = dark
    ? '<path d="M12 3a9 9 0 1 0 9 9c0-.5 0-1-.1-1.5A7 7 0 0 1 12.5 3.1c-.2 0-.3 0-.5-.1Z" fill="currentColor"/>'
    : '<circle cx="12" cy="12" r="4.2" fill="currentColor"/><path d="M12 3.2V2m0 20v-1.2M20.8 12H22M2 12h1.2m13.5-5.5.9-.9M5.4 18.6l.9-.9m11.4 0 .9.9M5.4 5.4l.9.9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>';
}

function cycleTheme() {
  const order = ['auto', 'light', 'dark'];
  app.meta.theme = order[(order.indexOf(app.meta.theme || 'auto') + 1) % order.length];
  saveMeta();
  applyTheme();
  toast(app.meta.theme === 'auto' ? 'Thème automatique' : app.meta.theme === 'light' ? 'Thème clair' : 'Thème sombre');
}

function renderChrome() {
  const priv = app.meta.private;
  document.body.classList.toggle('is-private', priv);
  $('#privacy-btn').classList.toggle('is-on', priv);
  applyTheme();
}

/* ------------------------------------------------------------- accueil */

function renderHome() {
  const { from, to } = periodRange(app.ui.days);
  const stats = periodStats(from, to);
  const series = balanceSeries(from, to);
  const balance = totalBalance();

  /* ---- carte de crédit : le solde de tous les comptes ---- */
  const cardAmount = $('#card-amount');
  if (cardAmount) {
    cardAmount.textContent = app.meta.private ? hiddenMoney : money(balance);
    $('#credit-card').classList.toggle('is-negative', balance < 0);
  }

  /* variation sur la période */
  const first = series[0]?.balance ?? 0;
  const last = series.at(-1)?.balance ?? 0;
  const variation = Math.round((last - first) * 100) / 100;
  const deltaEl = $('#card-delta');
  if (deltaEl) {
    const sign = variation > 0 ? '↗' : variation < 0 ? '↘' : '→';
    deltaEl.innerHTML = stats.count
      ? `${sign} <b>${app.meta.private ? '•••' : signed(variation)}</b> sur la période`
      : 'Aucune opération sur la période';
  }
  const holder = $('#card-holder');
  if (holder) holder.textContent = ACCS().length > 1 ? `${ACCS().length} COMPTES` : (ACCS()[0]?.name ?? 'MON COMPTE').toUpperCase();
  const period = $('#card-period');
  if (period) period.textContent = app.ui.days ? `${app.ui.days} derniers jours` : 'depuis le début';

  /* ---- bourse : l'argent en espèces ---- */
  const cashAccounts = ACCS().filter((a) => a.kind === 'cash');
  const cash = cashAccounts.reduce((s, a) => s + accountBalance(a.id), 0);
  const cashEl = $('#cash-amount');
  if (cashEl) {
    cashEl.textContent = app.meta.private ? '•••' : money(cash);
    cashEl.classList.toggle('is-negative', cash < 0);
  }
  const cashSub = $('#cash-sub');
  if (cashSub) {
    if (!cashAccounts.length) cashSub.textContent = 'aucun compte espèces';
    else {
      const n = TXS().filter((t) => cashAccounts.some((a) => a.id === t.account_id)).length;
      cashSub.textContent = n ? `${n} opération${n > 1 ? 's' : ''} en espèces` : 'dans mon portefeuille';
    }
  }

  /* ---- frise des comptes ---- */
  $('#account-chips').innerHTML = ACCS().map((a) => `
    <li>
      <span>${esc(a.name)}</span>
      <b class="${accountBalance(a.id) < 0 ? 'neg' : ''}">${app.meta.private ? '•••' : money(accountBalance(a.id))}</b>
      <span class="acc-kind">${esc(kindLabel(a.kind))}</span>
    </li>`).join('');

  /* ---- graphique + KPI ---- */
  if (app.ui.chartMode !== 'spend') {
    $('#chart-sub').textContent = `du ${fmtDate(from)} au ${fmtDate(to)}`;
  }

  $('#kpi-in').textContent = app.meta.private ? hiddenMoney : money(stats.income);
  $('#kpi-out').textContent = app.meta.private ? hiddenMoney : money(stats.expenses);
  $('#kpi-in-sub').textContent = `${stats.count} opération${stats.count > 1 ? 's' : ''}`;
  $('#kpi-out-sub').textContent = `soit ${money(stats.expenses / stats.days)} par jour`;
  const perDay = Math.max(0, balance) / 30;
  $('#kpi-perday').textContent = app.meta.private ? hiddenMoney : money(perDay);
  $('#kpi-perday').classList.toggle('pos', perDay > 0);

  const flow = app.ui.chartMode === 'spend';
  const legend = $('#chart-legend');
  const flowLegend = $('#flow-legend');
  if (legend) legend.hidden = flow || !series.some((pt) => pt.cash !== 0);
  if (flowLegend) flowLegend.hidden = !flow;
  $$('#chart-mode-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === app.ui.chartMode));

  if (flow) {
    const data = flowSeries(from, to);
    const label = data.length && daysBetween(data[0].from, data[0].to) > 1
      ? (daysBetween(from, to) > 300 ? 'par mois' : 'par semaine') : 'par jour';
    $('#chart-sub').textContent = `${label} · du ${fmtDate(from)} au ${fmtDate(to)}`;
    drawFlowChart(data);
  } else {
    drawLineChart(series);
  }
  renderRecent();
  renderBreakdown($('#breakdown'), stats.byLabel, stats.expenses, 5);
  $('#breakdown-sub').textContent = `du ${fmtDate(from)} au ${fmtDate(to)}`;
}

function renderRecent() {
  const list = $('#recent-list');
  const items = sortedTx().slice(0, 6);
  if (!items.length) {
    list.innerHTML = `<li class="empty">Aucune opération pour l'instant. Appuie sur <b>+</b> pour enregistrer ta première entrée.</li>`;
    return;
  }
  list.innerHTML = items.map((t) => txRow(t)).join('');
}

function txRow(t) {
  const isIn = t.type === 'in' || t.type === 'transfer_in';
  const isTransfer = t.type === 'transfer_in' || t.type === 'transfer_out';
  const acc = accById(t.account_id);
  const label = (t.label || '').trim();
  const color = isTransfer ? 'var(--accent)' : labelColor(label);

  /* pastille colorée = identité visuelle du libellé (= la catégorie) */
  const dot = `<span class="tx-dot" style="background:${color}"></span>`;
  const title = label || (isTransfer ? 'Virement' : 'Sans libellé');

  return `
    <li class="tx" data-id="${t.id}">
      ${dot}
      <div class="tx-main">
        <div class="tx-label">${esc(title)}</div>
        <div class="tx-meta">
          ${isTransfer ? '<span>Virement interne</span><span>·</span>' : ''}
          <span>${fmtDate(t.date)}</span>
          ${acc && ACCS().length > 1 ? `<span>·</span><span>${esc(acc.name)}</span>` : ''}
        </div>
      </div>
      <span class="tx-amount ${isIn ? 'pos' : 'neg'}">${isIn ? '+' : '−'}${app.meta.private ? '•••' : money(t.amount)}</span>
      <button class="tx-del" data-del="${t.id}" aria-label="Supprimer ${esc(title)}" title="Supprimer">✕</button>
    </li>`;
}

function renderBreakdown(listEl, items, total, max) {
  if (!items.length) {
    listEl.innerHTML = `<li class="empty">Aucune dépense sur la période.</li>`;
    return;
  }
  listEl.innerHTML = items.slice(0, max).map((c) => {
    const pct = total > 0 ? (c.total / total) * 100 : 0;
    return `
      <li>
        <div class="bd-head">
          <span class="tx-dot" style="background:${c.color}"></span>
          <span class="bd-name">${esc(c.name)}</span>
        </div>
        <span class="bd-val">${app.meta.private ? '•••' : money(c.total)}
          <span class="muted small">${pct.toFixed(0)} %</span></span>
        <div class="bd-bar"><i style="width:${Math.max(2, pct).toFixed(1)}%;background:${c.color}"></i></div>
      </li>`;
  }).join('');
}

/* --------------------------------------------------------- opérations */

function renderOps() {
  renderLabelChips($('#label-chips'), $('#tx-label'), app.ui.txType);
  const list = $('#label-suggestions');
  if (list) {
    list.innerHTML = knownLabels().slice(0, 40)
      .map((l) => `<option value="${esc(l.name)}"></option>`).join('');
  }

  renderAccountChips($('#account-chips-form'), app.meta.lastAccount, (id) => {
    app.meta.lastAccount = id;
    saveMeta();
    renderOps();
  });
  $$('#type-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.type === app.ui.txType));
  const accLabel = $('#account-label');
  if (accLabel) {
    accLabel.textContent = app.ui.txType === 'in' ? 'Reçu sur quel compte ?' : 'Payé avec quoi ?';
  }
  const btn = $('#tx-submit');
  btn.textContent = app.ui.txType === 'in' ? "Ajouter l'entrée" : 'Ajouter la dépense';

  renderHistory();
  renderAccountList();
  renderTransferSelects();
  renderSheetForm();
}

/** Propose les libellés déjà utilisés : un tap et c'est rempli. */
function renderLabelChips(container, input, kind) {
  if (!container) return;
  const txs = TXS().filter((t) => t.type === (kind === 'in' ? 'in' : 'out') && (t.label || '').trim());
  const seen = new Map();
  for (const t of txs) {
    const key = labelKey(t.label);
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  const chips = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (!chips.length) { container.innerHTML = ''; return; }

  const names = new Map(txs.map((t) => [labelKey(t.label), t.label.trim()]));
  container.innerHTML = chips.map(([key, n]) => `
    <button type="button" class="label-chip" data-label="${esc(names.get(key))}">
      <span class="tx-dot" style="background:${labelColor(names.get(key))}"></span>${esc(names.get(key))}
    </button>`).join('');

  container.onclick = (ev) => {
    const chip = ev.target.closest('[data-label]');
    if (!chip || !input) return;
    input.value = chip.dataset.label;
    input.focus();
  };
}

function renderAccountChips(container, selectedId, onPick) {
  if (!container) return;
  container.innerHTML = ACCS().map((a) => `
    <button type="button" class="pay-chip ${a.id === selectedId ? 'is-active' : ''}"
            data-acc="${a.id}" data-kind="${esc(a.kind)}">
      <span class="pay-ico" aria-hidden="true">${a.kind === 'cash' ? '💶' : a.kind === 'epargne' ? '🏦' : '💳'}</span>
      <span>${esc(a.name)}</span>
    </button>
  `).join('');
  container.onclick = (ev) => {
    const btn = ev.target.closest('[data-acc]');
    if (btn) onPick(btn.dataset.acc);
  };
}

function renderHistory() {
  const container = $('#all-list');
  const q = app.ui.search.trim().toLowerCase();
  const filter = app.ui.filter;

  const items = sortedTx().filter((t) => {
    if (filter === 'transfer' && !t.type.startsWith('transfer')) return false;
    if (filter === 'in' && t.type !== 'in') return false;
    if (filter === 'out' && t.type !== 'out') return false;
    if (!q) return true;
    return (t.label || '').toLowerCase().includes(q);
  });

  if (!items.length) {
    container.innerHTML = `<p class="empty">Aucune opération ne correspond.</p>`;
    return;
  }

  const groups = new Map();
  for (const t of items) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }

  container.innerHTML = [...groups.entries()].map(([date, list]) => {
    const dayNet = list.reduce((s, t) => {
      const isIn = t.type === 'in' || t.type === 'transfer_in';
      return s + (isIn ? t.amount : -t.amount);
    }, 0);
    return `
      <div class="tx-group">
        <div class="tx-day-head">
          <span>${esc(fmtDayLabel(date))}</span>
          ${list.length > 1 ? `<span class="${dayNet >= 0 ? 'pos' : 'neg'}">${signed(dayNet)}</span>` : ''}
        </div>
        <ul class="tx-list">${list.map((t) => txRow(t)).join('')}</ul>
      </div>`;
  }).join('');
}

function renderAccountList() {
  $('#account-list').innerHTML = ACCS().map((a) => `
    <li class="account-row">
      <div>
        <div>${esc(a.name)}</div>
        <div class="account-kind">${esc(a.kind)}</div>
      </div>
      <div style="display:flex;align-items:center;gap:10px">
        <b class="${accountBalance(a.id) < 0 ? 'neg' : ''}">${app.meta.private ? '•••' : money(accountBalance(a.id))}</b>
        <button class="tx-del" data-del-acc="${a.id}" title="Supprimer" aria-label="Supprimer le compte">✕</button>
      </div>
    </li>`).join('');
}

function renderTransferSelects() {
  const opts = ACCS().map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  const from = $('#tr-from');
  const to = $('#tr-to');
  if (!from || !to) return;
  const keepFrom = from.value;
  const keepTo = to.value;
  from.innerHTML = opts;
  to.innerHTML = opts;
  from.value = ACCS().some((a) => a.id === keepFrom) ? keepFrom : (ACCS()[0]?.id ?? '');
  to.value = ACCS().some((a) => a.id === keepTo && a.id !== from.value)
    ? keepTo
    : (ACCS().find((a) => a.id !== from.value)?.id ?? '');

  /* un virement a besoin de deux comptes : on l'explique au lieu de laisser vide */
  const alone = ACCS().length < 2;
  to.disabled = alone;
  from.disabled = alone;
  if (alone) {
    to.innerHTML = '<option value="">Ouvre un 2ᵉ compte ci-contre</option>';
  }
  const submit = $('#tr-form').querySelector('button[type="submit"]');
  submit.disabled = alone;
  submit.textContent = alone ? 'Ouvre un 2ᵉ compte' : 'Faire le virement';
}

/* ------------------------------------------------------------ analyse */

function renderPlan() {
  const { from, to } = periodRange(app.ui.days);
  const stats = periodStats(from, to);
  $('#donut-sub').textContent = `du ${fmtDate(from)} au ${fmtDate(to)}`;
  drawDonut(stats.byLabel, stats.expenses);
  renderBreakdown($('#breakdown-full'), stats.byLabel, stats.expenses, 20);
  drawBars(monthlyTotals());
  renderBudgets();
}

function renderBudgets() {
  const label = $('#budget-month');
  if (label) {
    const m = new Date().toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    label.textContent = `de ${m}`;
  }

  const list = $('#budget-list');
  const empty = $('#budget-empty');
  const spending = monthSpendingByLabel();
  const map = budgets();

  /* les libellés suivis, puis ceux qui ont des dépenses ce mois-ci */
  const tracked = Object.keys(map)
    .map((key) => ({ key, limit: map[key], name: (knownLabels().find((l) => l.key === key)?.name) ?? key }))
    .sort((a, b) => b.limit - a.limit);

  empty.hidden = tracked.length > 0;

  list.innerHTML = tracked.map(({ key, limit, name }) => {
    const spent = spending.get(key) || 0;
    const pct = Math.min(100, (spent / limit) * 100);
    const over = spent > limit;
    const warn = !over && pct >= 80;
    const color = over ? 'var(--neg)' : warn ? '#fbbf24' : labelColor(name);
    return `
      <li class="budget-row" data-budget-row="${esc(key)}">
        <div class="budget-name">
          <span class="tx-dot" style="background:${labelColor(name)}"></span>
          <span>${esc(name)}</span>
        </div>
        <div class="budget-edit">
          <span class="budget-pct" style="color:${color}">${app.meta.private ? '•••' : money(spent)}</span>
          <span class="muted small">/ ${money(limit)}</span>
          <button class="btn btn-sm" data-edit-budget="${esc(key)}">Modifier</button>
        </div>
        <div class="budget-bar"><i style="width:${Math.max(2, pct).toFixed(1)}%;background:${color}"></i></div>
      </li>`;
  }).join('');

  /* édition en place */
  if (app.ui.editingBudget) {
    const row = list.querySelector(`[data-budget-row="${CSS.escape(app.ui.editingBudget)}"]`);
    if (row) {
      const value = map[app.ui.editingBudget] ?? 0;
      row.outerHTML = `
        <li class="budget-row">
          <form class="budget-edit budget-edit-inline" data-budget-form="${esc(app.ui.editingBudget)}">
            <span>${esc(app.ui.editingBudget)}</span>
            <input type="text" inputmode="decimal" value="${value}" aria-label="Plafond mensuel">
            <button class="btn btn-sm btn-primary" type="submit">OK</button>
            <button class="btn btn-sm" type="button" data-budget-cancel="1">Annuler</button>
          </form>
        </li>`;
    }
  }

  /* sélecteur : libellés connus sans plafond */
  const select = $('#budget-add-cat');
  if (select) {
    const available = knownLabels().filter((l) => !map[l.key]);
    select.innerHTML = available.length
      ? available.map((l) => `<option value="${esc(l.name)}">${esc(l.name)} (${l.n})</option>`).join('')
      : `<option value="">Aucun libellé disponible</option>`;
    select.disabled = !available.length;
    const amountInput = $('#budget-add-amount');
    const submit = $('#budget-add-form')?.querySelector('button');
    if (amountInput) amountInput.disabled = !available.length;
    if (submit) submit.disabled = !available.length;
  }
}

/* ----------------------------------------------------------- réglages */

function renderMore() {
  renderAccountList();
  renderTransferSelects();
  renderRepairNote();
  const pinState = $('#pin-state');
  pinState.textContent = app.meta.pin ? 'Code actif : demandé à chaque ouverture.' : 'Aucun code défini.';
  $('#pin-btn').textContent = app.meta.pin ? 'Modifier' : 'Définir';

  if (storageMode === 'memory') {
    $('#storage-info').textContent = 'Stockage bloqué par le navigateur : les données ne seront pas conservées après fermeture. Ouvre l\'application directement (pas dans un aperçu intégré).';
  }

  const installState = $('#install-state');
  if (window.matchMedia('(display-mode: standalone)').matches) {
    installState.textContent = 'Application installée. 🎉';
    $('#install-btn-2').disabled = true;
  }

  if (navigator.storage?.estimate) {
    navigator.storage.estimate().then(({ usage }) => {
      const mb = (usage / 1048576).toFixed(1);
      const label = { indexeddb: 'IndexedDB', localstorage: 'localStorage', memory: 'mémoire (non persistant)' }[storageMode];
      $('#storage-info').textContent =
        `${TXS().length} opérations · ${ACCS().length} comptes · ${knownLabels().length} libellés · ${mb} Mo · stockage : ${label}.`;
    });
  }
}

/* ============================================== 5. GRAPHIQUES (SVG) === */

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs = {}) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const norm = raw / mag;
  const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return mult * mag;
}

function drawFlowChart(data) {
  const svg = $('#chart');
  const wrap = $('#chart-wrap');
  const cursor = $('#chart-cursor');
  const tip = $('#chart-tip');
  if (!svg || !wrap) return;

  const W = Math.max(260, Math.round(wrap.clientWidth || 640));
  const H = Math.max(200, Math.round(wrap.clientHeight || 240));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = '';
  tip.hidden = true;
  cursor.classList.remove('is-visible');

  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.income, d.expenses)));
  const narrow = W < 520;
  const pad = { t: 14, r: narrow ? 52 : 68, b: 26, l: 4 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  const stepV = niceStep(maxVal, narrow ? 3 : 4);
  const top = Math.ceil(maxVal / stepV) * stepV;

  /* grille + axe Y */
  for (let v = 0; v <= top + 0.001; v += stepV) {
    const yy = pad.t + ih - (v / top) * ih;
    svg.appendChild(el('line', {
      x1: pad.l, x2: pad.l + iw, y1: yy, y2: yy,
      stroke: 'var(--line)', 'stroke-width': 1, 'stroke-dasharray': v === 0 ? '0' : '3 5',
    }));
    const t = el('text', {
      x: W - pad.r + 8, y: yy + 4, fill: 'var(--text-faint)',
      'font-size': narrow ? 10 : 11, 'font-family': 'inherit',
    });
    t.textContent = eur0.format(v);
    svg.appendChild(t);
  }

  /* axe X */
  const ticks = Math.min(narrow ? 3 : 6, data.length);
  for (let i = 0; i < ticks; i++) {
    const idx = Math.round((i / Math.max(1, ticks - 1)) * (data.length - 1));
    const t = el('text', {
      x: pad.l + (idx / Math.max(1, data.length - 1)) * iw, y: H - 8,
      fill: 'var(--text-faint)', 'font-size': narrow ? 10 : 11, 'font-family': 'inherit',
      'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle',
    });
    t.textContent = fmtDate(data[idx].date).slice(0, 5);
    svg.appendChild(t);
  }

  const slot = iw / Math.max(1, data.length);
  /* barres groupées au centre de leur intervalle, jamais collées à la suivante */
  const barW = Math.max(1.5, Math.min(11, slot * 0.34));

  data.forEach((d, i) => {
    const cx = pad.l + slot * (i + 0.5) + (data.length <= 20 ? 0 : 0);
    const hIn = (d.income / top) * ih;
    const hOut = (d.expenses / top) * ih;
    if (hIn > 0.4) {
      svg.appendChild(el('rect', {
        x: cx - barW - 0.8, y: pad.t + ih - hIn, width: barW, height: Math.max(1, hIn),
        rx: Math.min(2.5, barW / 2), fill: '#5eead4', opacity: .92,
      }));
    }
    if (hOut > 0.4) {
      svg.appendChild(el('rect', {
        x: cx + 0.8, y: pad.t + ih - hOut, width: barW, height: Math.max(1, hOut),
        rx: Math.min(2.5, barW / 2), fill: '#f87171', opacity: .92,
      }));
    }
  });

  /* interaction */
  const hit = el('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' });
  svg.appendChild(hit);

  const showAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    const idx = Math.min(data.length - 1, Math.max(0, Math.floor((px - pad.l) / slot)));
    const d = data[idx];
    const pxX = ((pad.l + slot * (idx + 0.5)) / W) * rect.width;

    cursor.style.left = `${pxX}px`;
    cursor.style.top = `${rect.top - wrapRect.top}px`;
    cursor.style.height = `${rect.height}px`;
    cursor.classList.add('is-visible');

    const span = d.from === d.to ? fmtDate(d.date) : `${fmtDate(d.from)} → ${fmtDate(d.to)}`;
    const net = d.income - d.expenses;
    tip.hidden = false;
    tip.innerHTML = `${span}<br><span class="tip-in">+${money(d.income)}</span> entrées`
      + `<br><span class="tip-out">−${money(d.expenses)}</span> dépenses`
      + `<br><b>${net >= 0 ? '+' : '−'}${money(Math.abs(net))}</b> net`;
    tip.style.left = `${Math.min(wrapRect.width - 60, Math.max(60, pxX))}px`;
    tip.style.top = `${Math.max(30, (rect.top - wrapRect.top) + 40)}px`;
  };
  hit.addEventListener('mousemove', (ev) => showAt(ev.clientX));
  hit.addEventListener('mouseleave', () => { cursor.classList.remove('is-visible'); tip.hidden = true; });
  hit.addEventListener('touchstart', (ev) => showAt(ev.touches[0].clientX), { passive: true });
  hit.addEventListener('touchmove', (ev) => showAt(ev.touches[0].clientX), { passive: true });
  hit.addEventListener('touchend', () => { cursor.classList.remove('is-visible'); tip.hidden = true; });
}

function drawLineChart(series) {
  const svg = $('#chart');
  const wrap = $('#chart-wrap');
  const cursor = $('#chart-cursor');
  const tip = $('#chart-tip');
  if (!svg || !wrap) return;

  const W = Math.max(260, Math.round(wrap.clientWidth || 640));
  const H = Math.max(200, Math.round(wrap.clientHeight || 240));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = '';
  tip.hidden = true;
  cursor.classList.remove('is-visible');

  if (!series.length) {
    const t = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: 'var(--text-faint)', 'font-size': 13 });
    t.textContent = 'Pas encore de données';
    svg.appendChild(t);
    return;
  }

  const narrow = W < 520;
  const pad = { t: 14, r: narrow ? 46 : 62, b: 24, l: 4 };

  // Aucun mouvement : on affiche une ligne plate et un message, pas un faux graphique
  if (!series.some((p) => p.balance !== 0)) {
    const mid = pad.t + (H - pad.t - pad.b) / 2;
    svg.appendChild(el('line', {
      x1: pad.l, x2: W - pad.r, y1: mid, y2: mid,
      stroke: 'var(--line)', 'stroke-width': 1.5, 'stroke-dasharray': '5 6',
    }));
    const t1 = el('text', {
      x: (W - pad.r + pad.l) / 2, y: mid - 12, 'text-anchor': 'middle',
      fill: 'var(--text-dim)', 'font-size': 13, 'font-family': 'inherit',
    });
    t1.textContent = 'Ton argent apparaîtra ici';
    const t2 = el('text', {
      x: (W - pad.r + pad.l) / 2, y: mid + 22, 'text-anchor': 'middle',
      fill: 'var(--text-faint)', 'font-size': 11.5, 'font-family': 'inherit',
    });
    t2.textContent = 'Ajoute une entrée avec le bouton + pour démarrer';
    svg.append(t1, t2);
    return;
  }
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  const hasCash = series.some((p) => p.cash !== 0);
  const values = series.map((p) => p.balance);
  if (hasCash) values.push(...series.map((p) => p.cash));
  let min = Math.min(...values, 0);
  let max = Math.max(...values, 0);
  if (max - min < 1) { max += 1; min -= 1; }
  const span = max - min;
  min -= span * 0.12;
  max += span * 0.12;

  const x = (i) => pad.l + (series.length === 1 ? iw / 2 : (i / (series.length - 1)) * iw);
  const y = (v) => pad.t + ih - ((v - min) / (max - min)) * ih;

  /* grille + axe Y */
  const step = niceStep(max - min, narrow ? 3 : 4);
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
    const yy = y(v);
    svg.appendChild(el('line', {
      x1: pad.l, x2: pad.l + iw, y1: yy, y2: yy,
      stroke: 'var(--line)', 'stroke-width': 1, 'stroke-dasharray': v === 0 ? '0' : '3 5',
    }));
    const t = el('text', {
      x: W - pad.r + 8, y: yy + 4, fill: 'var(--text-faint)',
      'font-size': narrow ? 10 : 11, 'font-family': 'inherit',
    });
    t.textContent = Math.abs(v) >= 10000
      ? `${(v / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} k€`
      : eur0.format(Math.abs(v) < 0.5 ? 0 : v);
    svg.appendChild(t);
  }

  /* ligne zéro */
  if (min < 0 && max > 0) {
    svg.appendChild(el('line', {
      x1: pad.l, x2: pad.l + iw, y1: y(0), y2: y(0),
      stroke: 'var(--text-faint)', 'stroke-width': 1.2, opacity: .7,
    }));
  }

  /* axe X */
  const ticks = Math.min(narrow ? 3 : 6, series.length);
  for (let i = 0; i < ticks; i++) {
    const idx = Math.round((i / Math.max(1, ticks - 1)) * (series.length - 1));
    const t = el('text', {
      x: x(idx), y: H - 6,
      fill: 'var(--text-faint)', 'font-size': narrow ? 10 : 11, 'font-family': 'inherit',
      'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle',
    });
    t.textContent = fmtDate(series[idx].date).slice(0, 5);
    svg.appendChild(t);
  }

  /* dégradé + aire */
  const defs = el('defs');
  const grad = el('linearGradient', { id: 'grad-line', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.appendChild(el('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': .34 }));
  grad.appendChild(el('stop', { offset: '70%', 'stop-color': 'var(--accent)', 'stop-opacity': .06 }));
  grad.appendChild(el('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': 0 }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  const line = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(p.balance).toFixed(2)}`).join(' ');
  svg.appendChild(el('path', {
    d: `${line} L${x(series.length - 1).toFixed(2)},${pad.t + ih} L${x(0).toFixed(2)},${pad.t + ih} Z`,
    fill: 'url(#grad-line)',
  }));

  svg.appendChild(el('path', {
    d: line, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2.4,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }));

  /* ---- couche espèces : la bourse, distincte du reste ---- */
  if (hasCash) {
    const cashLine = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(p.cash).toFixed(2)}`).join(' ');
    svg.appendChild(el('path', {
      d: cashLine, fill: 'none', stroke: '#fbbf24', 'stroke-width': 1.9,
      'stroke-dasharray': '5 4', 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      opacity: .95,
    }));
    const lastIdx = series.length - 1;
    svg.appendChild(el('circle', {
      cx: x(lastIdx), cy: y(series[lastIdx].cash), r: 3.4,
      fill: '#fbbf24', stroke: 'var(--surface)', 'stroke-width': 2,
    }));
  }

  const last = series.length - 1;
  svg.appendChild(el('circle', {
    cx: x(last), cy: y(series[last].balance), r: 4.5,
    fill: 'var(--accent)', stroke: 'var(--surface)', 'stroke-width': 2.5,
  }));

  /* interaction */
  const hit = el('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' });
  svg.appendChild(hit);

  const showAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    const ratio = Math.min(1, Math.max(0, (px - pad.l) / iw));
    const idx = Math.round(ratio * (series.length - 1));
    const p = series[idx];

    const pxX = (x(idx) / W) * rect.width;
    const pxY = (y(p.balance) / H) * rect.height + (rect.top - wrapRect.top);

    cursor.style.left = `${pxX}px`;
    cursor.style.top = `${rect.top - wrapRect.top}px`;
    cursor.style.height = `${rect.height}px`;
    cursor.style.setProperty('--dot-y', `${pxY - (rect.top - wrapRect.top)}px`);
    cursor.classList.add('is-visible');

    tip.hidden = false;
    tip.innerHTML = `${fmtDate(p.date, 'long').replace(/^\w/, (m) => m.toUpperCase())}<br><b>${money(p.balance)}</b> au total`
      + (hasCash
        ? `<br><span class="tip-cash">${money(p.cash)}</span> en espèces<br><span class="tip-card">${money(p.card)}</span> carte &amp; comptes`
        : '');
    tip.style.left = `${Math.min(wrapRect.width - 60, Math.max(60, pxX))}px`;
    tip.style.top = `${Math.max(30, pxY)}px`;
  };

  hit.addEventListener('mousemove', (ev) => showAt(ev.clientX));
  hit.addEventListener('mouseleave', () => {
    cursor.classList.remove('is-visible');
    tip.hidden = true;
  });
  hit.addEventListener('touchstart', (ev) => showAt(ev.touches[0].clientX), { passive: true });
  hit.addEventListener('touchmove', (ev) => showAt(ev.touches[0].clientX), { passive: true });
  hit.addEventListener('touchend', () => {
    cursor.classList.remove('is-visible');
    tip.hidden = true;
  });
}

function drawDonut(items, total) {
  const svg = $('#donut');
  if (!svg) return;
  svg.innerHTML = '';
  const C = 100;
  const R = 76;
  const CIRC = 2 * Math.PI * R;

  if (!items.length || total <= 0) {
    svg.appendChild(el('circle', { cx: C, cy: C, r: R, fill: 'none', 'stroke-width': 20, stroke: 'var(--surface-2)' }));
    const t = el('text', { x: C, y: C + 4, fill: 'var(--text-faint)', 'font-size': 10, 'text-anchor': 'middle' });
    t.textContent = 'AUCUNE DÉPENSE';
    svg.appendChild(t);
    return;
  }

  svg.appendChild(el('circle', { cx: C, cy: C, r: R, fill: 'none', 'stroke-width': 20, stroke: 'var(--surface-2)' }));

  let offset = 0;
  for (const c of items.slice(0, 12)) {
    const len = (c.total / total) * CIRC;
    svg.appendChild(el('circle', {
      cx: C, cy: C, r: R, fill: 'none', 'stroke-width': 20,
      stroke: c.color,
      'stroke-dasharray': `${Math.max(0, len - 2.5)} ${CIRC}`,
      'stroke-dashoffset': -offset,
      transform: `rotate(-90 ${C} ${C})`,
    }));
    offset += len;
  }

  const num = el('text', { x: C, y: C + 2, class: 'donut-num' });
  num.textContent = app.meta.private ? '•••' : eur0.format(total);
  const lbl = el('text', { x: C, y: C + 19, class: 'donut-lbl' });
  lbl.textContent = 'DÉPENSÉ';
  svg.append(num, lbl);
}

function drawBars(months) {
  const svg = $('#bars');
  if (!svg) return;
  const wrap = svg.parentElement;
  const W = Math.max(280, Math.round(wrap.clientWidth || 400));
  const H = 200;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = '';

  const pad = { t: 10, r: 6, b: 22, l: 6 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(1, ...months.map((m) => Math.max(m.income, m.expenses)));

  const groupW = iw / months.length;
  const barW = Math.min(22, groupW / 3.4);

  months.forEach((m, i) => {
    const cx = pad.l + groupW * (i + 0.5);
    const hi = (m.income / max) * ih;
    const he = (m.expenses / max) * ih;

    svg.appendChild(el('rect', {
      x: cx - barW - 2, y: pad.t + ih - hi, width: barW, height: Math.max(2, hi),
      rx: 3, fill: 'var(--pos)', opacity: .9,
    }));
    svg.appendChild(el('rect', {
      x: cx + 2, y: pad.t + ih - he, width: barW, height: Math.max(2, he),
      rx: 3, fill: 'var(--neg)', opacity: .85,
    }));

    const t = el('text', {
      x: cx, y: H - 6, 'text-anchor': 'middle',
      fill: 'var(--text-faint)', 'font-size': 10, 'font-family': 'inherit',
    });
    t.textContent = fmtMonth(m.key);
    svg.appendChild(t);
  });

  $('#bars-legend').innerHTML = `
    <li><i style="background:var(--pos)"></i>Entrées</li>
    <li><i style="background:var(--neg)"></i>Dépenses</li>`;
}

/* ============================================================ 6. ACTIONS === */

async function saveMeta() {
  await dbPut('meta', { key: 'app', ...app.meta });
}

async function initData() {
  const metaRows = await dbGetAll('meta');
  const meta = metaRows.find((m) => m.key === 'app');
  if (meta) Object.assign(app.meta, meta);

  let accounts = await dbGetAll('accounts');

  if (!accounts.length) {
    accounts = [{ id: uid(), name: 'Compte courant', kind: 'courant', created_at: Date.now() }];
    await dbBulkPut('accounts', accounts);
  }
  app.accounts = accounts;
  app.transactions = (await dbGetAll('transactions')).map((t) => ({
    ...t,
    type: normalizeType(t.type),
    amount: toAmountNumber(t.amount),
    date: toIsoDate(t.date),
  }));
  app.meta.lastAccount = app.meta.lastAccount || app.accounts[0].id;
  app.ready = true;
}

/* ------------------------------------------------------- opérations */

async function addTransaction({ type, amount, label, date, account_id }) {
  const record = {
    id: uid(),
    type,
    amount: Math.round(toAmountNumber(amount) * 100) / 100,
    label: (label || '').trim().replace(/\s+/g, ' ').slice(0, 80),
    date,
    account_id,
    created_at: Date.now(),
  };
  await dbPut('transactions', record);
  app.transactions.push(record);
  return record;
}

async function addTransfer({ from, to, amount, date, label }) {
  if (from === to) throw new Error('Choisis deux comptes différents.');
  const base = {
    amount: Math.round(toAmountNumber(amount) * 100) / 100,
    label: (label || 'Virement').trim().slice(0, 80),
    date,
    created_at: Date.now(),
    pair: uid(),
  };
  const out = { ...base, id: uid(), type: 'transfer_out', account_id: from };
  const inn = { ...base, id: uid(), type: 'transfer_in', account_id: to, pair: out.pair };
  await dbBulkPut('transactions', [out, inn]);
  app.transactions.push(out, inn);
}

async function deleteTransaction(id) {
  const t = TXS().find((x) => x.id === id);
  if (!t) return;

  if (t.pair) {
    const pair = TXS().filter((x) => x.pair === t.pair);
    for (const p of pair) await dbDelete('transactions', p.id);
    app.transactions = TXS().filter((x) => x.pair !== t.pair);
  } else {
    await dbDelete('transactions', id);
    app.transactions = TXS().filter((x) => x.id !== id);
  }
  renderAll();
}

function validateTx({ amount, date, account_id }) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Entre un montant supérieur à zéro.');
  if (amount > 100_000_000) throw new Error('Montant trop élevé.');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choisis une date valide.');
  if (date > today()) throw new Error('La date ne peut pas être dans le futur.');
  if (!account_id) throw new Error('Choisis un compte.');
}

/* ------------------------------------------------- formulaire (page) */

async function submitTxForm(ev) {
  ev.preventDefault();
  const msg = $('#form-msg');
  const amount = parseAmount($('#tx-amount').value);
  const date = $('#tx-date').value;
  const account_id = app.meta.lastAccount;

  try {
    validateTx({ amount, date, account_id });
    await addTransaction({
      type: app.ui.txType,
      amount,
      label: $('#tx-label').value,
      date,
      account_id,
    });

    $('#tx-amount').value = '';
    $('#tx-label').value = '';
    msg.hidden = true;
    toast(app.ui.txType === 'in' ? 'Entrée enregistrée ✓' : 'Dépense enregistrée ✓');
    renderAll();
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err.message;
    msg.classList.add('is-error');
  }
}

/* --------------------------------------------------- feuille modale */

/** Le compte espèces, créé à la demande si l'utilisateur n'en a pas. */
async function ensureCashAccount() {
  const found = ACCS().find((a) => a.kind === 'cash');
  if (found) return found;
  const account = { id: uid(), name: 'Espèces', kind: 'cash', created_at: Date.now() };
  await dbPut('accounts', account);
  app.accounts.push(account);
  if (!app.meta.lastAccount) app.meta.lastAccount = account.id;
  return account;
}

/** Ouvre la saisie rapide déjà réglée sur le compte espèces. */
async function openCashSheet(type = 'in') {
  const cash = await ensureCashAccount();
  openSheet('tx');
  app.ui.sheetType = type;
  app.ui.sheetAccount = cash.id;
  syncSheetType();
  renderSheetForm();
  setTimeout(() => $('#sheet-amount')?.focus(), 220);
}

function openSheet(kind = 'tx') {
  const backdrop = $('#sheet-backdrop');
  const sheet = $('#sheet');
  backdrop.hidden = false;
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  document.body.classList.add('sheet-open');

  if (kind === 'tx') {
    const tpl = $('#tpl-tx-form');
    $('#sheet-body').replaceChildren(tpl.content.cloneNode(true));
    app.ui.sheetType = app.ui.txType;
    app.ui.sheetAccount = app.meta.lastAccount;
    syncSheetType();
    $('#sheet-date').value = today();
    renderSheetForm();
    setTimeout(() => $('#sheet-amount')?.focus(), 220);
  }
}

function closeSheet() {
  const backdrop = $('#sheet-backdrop');
  const sheet = $('#sheet');
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  backdrop.hidden = true;
  document.body.style.overflow = '';
  document.body.classList.remove('sheet-open');
}

function syncSheetType() {
  const t = app.ui.sheetType;
  $$('#sheet-type-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.type === t));
  const labelField = $('#sheet-label')?.closest('.field');
  if (labelField) labelField.hidden = t === 'transfer';
  $('#sheet-account-field').hidden = t === 'transfer';
  $('#sheet-transfer-row').hidden = t !== 'transfer';
  const submit = $('#sheet-submit');
  submit.textContent = t === 'transfer' ? 'Faire le virement' : t === 'in' ? "Ajouter l'entrée" : 'Ajouter la dépense';
  submit.disabled = t === 'transfer' && ACCS().length < 2;
  if (t === 'transfer' && ACCS().length < 2) submit.textContent = 'Il faut 2 comptes';
}

function renderSheetForm() {
  if ($('#sheet').hidden) return;
  if (app.ui.sheetType !== 'transfer') {
    renderLabelChips($('#sheet-label-chips'), $('#sheet-label'), app.ui.sheetType);
    const list = $('#sheet-label-suggestions');
    if (list) {
      list.innerHTML = knownLabels().slice(0, 40)
        .map((l) => `<option value="${esc(l.name)}"></option>`).join('');
    }
    renderAccountChips($('#sheet-account-chips'), app.ui.sheetAccount, (id) => {
      app.ui.sheetAccount = id;
      renderSheetForm();
    });
  }
  const from = $('#sheet-from');
  const to = $('#sheet-to');
  if (from && to && app.ui.sheetType === 'transfer') {
    const opts = ACCS().map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
    from.innerHTML = opts;
    to.innerHTML = opts;
    to.value = ACCS().find((a) => a.id !== from.value)?.id ?? '';
    from.onchange = () => {
      if (to.value === from.value) to.value = ACCS().find((a) => a.id !== from.value)?.id ?? '';
    };
  }
}

async function submitSheet(ev) {
  ev.preventDefault();
  const msg = $('#sheet-msg');
  const amount = parseAmount($('#sheet-amount').value);
  const date = $('#sheet-date').value;
  const label = $('#sheet-label').value;

  try {
    if (app.ui.sheetType === 'transfer') {
      const from = $('#sheet-from').value;
      const to = $('#sheet-to').value;
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Entre un montant supérieur à zéro.');
      if (date > today()) throw new Error('La date ne peut pas être dans le futur.');
      if (from === to) throw new Error('Choisis deux comptes différents.');
      await addTransfer({ from, to, amount, date, label });
      toast('Virement effectué ✓');
    } else {
      const account_id = app.ui.sheetAccount;
      validateTx({ amount, date, account_id });
      await addTransaction({ type: app.ui.sheetType, amount, label, date, account_id });
      toast(app.ui.sheetType === 'in' ? 'Entrée enregistrée ✓' : 'Dépense enregistrée ✓');
    }
    closeSheet();
    renderAll();
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err.message;
    msg.classList.add('is-error');
  }
}

/* ------------------------------------------------------------ comptes */

async function submitAccount(ev) {
  ev.preventDefault();
  const msg = $('#acc-msg');
  const name = $('#acc-name').value.trim();
  try {
    if (!name) throw new Error('Donne un nom à ce compte.');
    const account = { id: uid(), name, kind: $('#acc-kind').value, created_at: Date.now() };
    await dbPut('accounts', account);
    app.accounts.push(account);
    $('#acc-name').value = '';
    msg.hidden = true;
    toast('Compte ouvert ✓');
    renderAll();
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err.message;
    msg.classList.add('is-error');
  }
}

async function deleteAccount(id) {
  if (ACCS().length <= 1) { toast('Il faut au moins un compte.', true); return; }
  const n = TXS().filter((t) => t.account_id === id).length;
  if (!confirm(`Supprimer ce compte${n ? ` et ses ${n} opération(s)` : ''} ?`)) return;

  for (const t of TXS().filter((t) => t.account_id === id)) await dbDelete('transactions', t.id);
  await dbDelete('accounts', id);
  app.transactions = TXS().filter((t) => t.account_id !== id);
  app.accounts = ACCS().filter((a) => a.id !== id);
  app.meta.lastAccount = app.accounts[0].id;
  await saveMeta();
  toast('Compte supprimé');
  renderAll();
}

async function submitTransfer(ev) {
  ev.preventDefault();
  const msg = $('#tr-msg');
  const amount = parseAmount($('#tr-amount').value);
  try {
    const from = $('#tr-from').value;
    const to = $('#tr-to').value;
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Entre un montant supérieur à zéro.');
    if (from === to) throw new Error('Choisis deux comptes différents.');
    await addTransfer({ from, to, amount, date: $('#tr-date').value || today(), label: 'Virement' });
    $('#tr-amount').value = '';
    msg.hidden = true;
    toast('Virement effectué ✓');
    renderAll();
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err.message;
    msg.classList.add('is-error');
  }
}


/** --------------------------------------------------- réparation
   Des opérations dont le montant vaut 0 (ou dont la date est illisible)
   n'apparaissent nulle part : ni totaux, ni graphique. On les signale au lieu
   de les laisser invisibles, et on peut les corriger d'un coup. */

function brokenTransactions() {
  return TXS().filter((t) => isBrokenTx(t));
}

function renderRepairNote() {
  const note = $('#repair-note');
  const btn = $('#repair-btn');
  if (!note || !btn) return;
  const n = brokenTransactions().length;
  note.hidden = n === 0;
  btn.hidden = n === 0;
  if (n > 0) {
    note.textContent = `${n} opération${n > 1 ? 's' : ''} sans montant ou sans date lisible `
      + `n'apparaisse${n > 1 ? 'nt' : ''} pas dans les totaux ni le graphique. `
      + '« Réparer » les remet à 1 € et à la date du jour pour les faire réapparaître.';
  }
}

/** Remet les opérations illisibles dans le circuit (jamais à 0). */
async function repairBrokenTransactions() {
  const broken = brokenTransactions();
  if (!broken.length) return;
  const ok = confirm(
    `${broken.length} opération(s) ont un montant ou une date illisible.\n\n`
    + 'Les remettre à 1 € (et à la date du jour) pour les faire réapparaître, '
    + 'puis corriger les montants dans Opérations ?'
  );
  if (!ok) return;

  for (const t of broken) {
    const fixed = { ...t, amount: t.amount > 0 ? t.amount : 1 };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fixed.date))) fixed.date = today();
    await dbPut('transactions', fixed);
    const i = app.transactions.findIndex((x) => x.id === t.id);
    if (i >= 0) app.transactions[i] = fixed;
  }
  toast(`${broken.length} opération(s) réparée(s) ✓`);
  renderAll();
}

/* --------------------------------------------------------- budgets */

function budgetKeyFromInput(value) {
  return labelKey(value);
}

async function saveBudget(key, value) {
  const next = { ...budgets() };
  const limit = Math.max(0, Number(value) || 0);
  if (limit > 0) next[key] = limit;
  else delete next[key];
  await persistBudgets(next);
  app.ui.editingBudget = null;
  toast(limit > 0 ? 'Plafond enregistré ✓' : 'Plafond retiré');
  renderPlan();
}

/* ------------------------------------------------ données & sécurité */

async function exportData() {
  const payload = {
    app: 'compte',
    version: 1,
    exported_at: new Date().toISOString(),
    accounts: app.accounts,
    transactions: app.transactions,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `compte-sauvegarde-${today()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Sauvegarde téléchargée ✓');
}

async function importData(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data.transactions)) {
      throw new Error('Ce fichier ne ressemble pas à une sauvegarde Compte.');
    }
    if (!confirm(`Remplacer tes données actuelles par cette sauvegarde (${data.transactions.length} opérations) ?`)) return;

    await Promise.all(['transactions', 'accounts'].map(dbClear));
    await dbBulkPut('accounts', data.accounts ?? []);
    await dbBulkPut('transactions', data.transactions);

    app.accounts = await dbGetAll('accounts');
    app.transactions = (await dbGetAll('transactions')).map((t) => ({
      ...t,
      type: normalizeType(t.type),
      amount: toAmountNumber(t.amount),
      date: toIsoDate(t.date),
    }));
    app.meta.lastAccount = app.accounts[0]?.id ?? null;
    await saveMeta();
    toast('Sauvegarde restaurée ✓');
    renderAll();
  } catch (err) {
    toast('Import impossible : ' + err.message, true);
  }
}

async function resetAll() {
  const word = prompt('Tape EFFACER pour confirmer la suppression de toutes tes données.');
  if (word !== 'EFFACER') return;
  await Promise.all(['transactions'].map(dbClear));
  app.transactions = [];
  toast('Toutes les opérations ont été effacées');
  renderAll();
}

/* -------------------------------------------------------- code d'accès */

async function hashPin(pin) {
  const data = new TextEncoder().encode(`compte::${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function setPin() {
  if (app.meta.pin) {
    const ok = confirm('Un code est déjà défini. Le remplacer ?');
    if (!ok) return;
    app.meta.pin = null;
    await saveMeta();
  }
  const pin = prompt('Choisis un code à 4 chiffres (il protège l\'accès à l\'application) :');
  if (!pin) return;
  if (!/^\d{4}$/.test(pin)) { toast('Le code doit contenir 4 chiffres.', true); return; }
  app.meta.pin = await hashPin(pin);
  await saveMeta();
  toast('Code d\'accès activé ✓');
  renderMore();
}

function lockScreen() {
  const lock = $('#lock');
  lock.hidden = false;
  $('#app').hidden = true;
  $('#pin-row').hidden = false;
  $('#unlock-btn').hidden = false;
  $('#lock-title').textContent = 'Verrouillé';
  $('#lock-sub').textContent = 'Entre ton code pour accéder à ton compte.';
  $('#lock-error').hidden = true;
  $('#lock-reset').hidden = true;
  setTimeout(() => $('.pin')?.focus(), 120);
}

function unlockApp() {
  $('#lock').hidden = true;
  $('#app').hidden = false;
  $$('.pin').forEach((i) => { i.value = ''; });
}

async function handleUnlock(ev) {
  ev.preventDefault();
  const pin = $$('.pin').map((i) => i.value).join('');
  if (pin.length !== 4) { $('#lock-error').hidden = false; $('#lock-error').textContent = 'Entre les 4 chiffres.'; return; }

  const hash = await hashPin(pin);
  if (hash === app.meta.pin) {
    sessionStorage.setItem('compte-unlocked', '1');
    unlockApp();
    afterUnlock();
  } else {
    $('#lock-error').hidden = false;
    $('#lock-error').textContent = 'Code incorrect.';
    $('#lock').classList.add('shake');
    setTimeout(() => $('#lock').classList.remove('shake'), 420);
    $$('.pin').forEach((i) => { i.value = ''; });
    $('.pin').focus();
  }
}

function afterUnlock() {
  app.meta.pin = null;
  saveMeta();
  $('#lock-reset').hidden = false;
  toast('Code oublié : utilise « Repartir de zéro » sur l’écran de verrouillage.');
}

/* ================================================================= PWA == */

let deferredInstallPrompt = null;

function initPwa() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    const register = () => {
      navigator.serviceWorker.register('sw.js').catch(() => {
        /* certains navigateurs bloquent le SW en HTTP non sécurisé */
      });
    };
    /* le boot est asynchrone : l'événement load a parfois déjà eu lieu */
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    deferredInstallPrompt = ev;
    $('#install-btn').hidden = false;
    $('#install-state').textContent = 'Prête à être installée sur ton écran d\'accueil.';
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    $('#install-btn').hidden = true;
    $('#install-state').textContent = 'Application installée. 🎉';
    toast('Application installée ✓');
  });

  const doInstall = async () => {
    if (!deferredInstallPrompt) {
      toast('Utilise « Ajouter à l\'écran d\'accueil » dans le menu de ton navigateur.', true);
      return;
    }
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('#install-btn').hidden = true;
  };

  $('#install-btn').addEventListener('click', doInstall);
  $('#install-btn-2').addEventListener('click', doInstall);
}

/* =========================================================== 7. BOOT === */

function bindEvents() {
  /* navigation */
  $$('.tab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $$('[data-jump]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.jump)));

  /* période du graphique */
  $('#range-seg').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    app.ui.days = Number(btn.dataset.days);
    $$('#range-seg button').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderHome();
  });

  /* solde cumulé ou flux de la période */
  $('#chart-mode-seg').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    app.ui.chartMode = btn.dataset.mode;
    renderHome();
  });

  /* la carte bancaire ouvre la saisie rapide */
  $('#credit-card').addEventListener('click', () => openSheet('tx'));

  /* thème */
  $('#theme-btn').addEventListener('click', cycleTheme);
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if ((app.meta.theme || 'auto') === 'auto') applyTheme();
  });

  /* mode privé */
  $('#privacy-btn').addEventListener('click', () => {
    app.meta.private = !app.meta.private;
    saveMeta();
    renderAll();
    toast(app.meta.private ? 'Montants masqués' : 'Montants visibles');
  });

  /* formulaire d'ajout (page Opérations) */
  $('#type-seg').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    app.ui.txType = btn.dataset.type;
    renderOps();
  });

  $('#tx-form').addEventListener('submit', submitTxForm);
  $('#acc-form').addEventListener('submit', submitAccount);
  $('#tr-form').addEventListener('submit', submitTransfer);
  $('#budget-add-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const labelName = $('#budget-add-cat').value;
    const value = parseAmount($('#budget-add-amount').value);
    if (!labelName) return;
    if (!Number.isFinite(value) || value <= 0) { toast('Entre un plafond supérieur à zéro.', true); return; }
    $('#budget-add-amount').value = '';
    saveBudget(budgetKeyFromInput(labelName), value);
  });

  /* boutons de montant rapide (page) */
  $$('.quick-amounts button').forEach((b) => {
    b.addEventListener('click', () => {
      const input = $('#tx-amount');
      const current = parseAmount(input.value) || 0;
      input.value = String(Number(current) + Number(b.dataset.add)).replace('.', ',');
      input.focus();
    });
  });

  /* recherche & filtre */
  $('#search').addEventListener('input', (ev) => {
    app.ui.search = ev.target.value;
    renderHistory();
  });
  $('#filter-type').addEventListener('change', (ev) => {
    app.ui.filter = ev.target.value;
    renderHistory();
  });

  /* suppressions & budgets (délégation) */
  document.addEventListener('click', (ev) => {
    const del = ev.target.closest('[data-del]');
    if (del) { confirmDeleteTx(del.dataset.del); return; }

    const delAcc = ev.target.closest('[data-del-acc]');
    if (delAcc) { deleteAccount(delAcc.dataset.delAcc); return; }

    const editBudget = ev.target.closest('[data-edit-budget]');
    if (editBudget) {
      app.ui.editingBudget = editBudget.dataset.editBudget;
      renderBudgets();
      listBudgetFocus();
      return;
    }
  });

  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('[data-budget-form]');
    if (form) {
      ev.preventDefault();
      saveBudget(form.dataset.budgetForm, parseAmount(form.querySelector('input').value));
    }
  });

  /* feuille modale */
  $('#fab').addEventListener('click', () => openSheet('tx'));
  $('#wallet-card')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-cash]');
    if (!btn) return;
    ev.stopPropagation();
    openCashSheet(btn.dataset.cash === 'out' ? 'out' : 'in');
  });
  $('#sheet-close').addEventListener('click', closeSheet);
  $('#sheet-backdrop').addEventListener('click', closeSheet);

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeSheet();
    if (ev.key === 'n' && !ev.metaKey && !ev.ctrlKey && ev.target.tagName !== 'INPUT') openSheet('tx');
  });

  $('#sheet-body').addEventListener('click', (ev) => {
    const typeBtn = ev.target.closest('#sheet-type-seg button');
    if (typeBtn) {
      app.ui.sheetType = typeBtn.dataset.type;
        syncSheetType();
      renderSheetForm();
      return;
    }
    const quick = ev.target.closest('#sheet-quick button');
    if (quick) {
      const input = $('#sheet-amount');
      const current = parseAmount(input.value) || 0;
      input.value = String(Number(current) + Number(quick.dataset.add)).replace('.', ',');
      return;
    }
  });

  $('#sheet-body').addEventListener('submit', (ev) => {
    if (ev.target.id === 'sheet-tx-form') submitSheet(ev);
  });

  /* données & sécurité */
  $('#export-btn').addEventListener('click', exportData);
  $('#import-file').addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    if (file) importData(file);
    ev.target.value = '';
  });
  $('#reset-btn').addEventListener('click', resetAll);
  $('#pin-btn').addEventListener('click', setPin);

  /* verrouillage */
  $('#lock-form').addEventListener('submit', handleUnlock);
  $('#lock-reset').addEventListener('click', async () => {
    if (!confirm('Effacer toutes les données et repartir de zéro ? Cette action est définitive.')) return;
    await Promise.all(['transactions', 'accounts'].map(dbClear));
    app.meta.pin = null;
    app.meta.onboarded = true;
    await saveMeta();
    location.reload();
  });

  /* saisie du code : avance automatique */
  $$('.pin').forEach((input, i, arr) => {
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 1);
      if (input.value && i < arr.length - 1) arr[i + 1].focus();
      if (arr.every((x) => x.value)) $('#lock-form').requestSubmit();
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Backspace' && !input.value && i > 0) arr[i - 1].focus();
    });
    input.addEventListener('paste', (ev) => {
      const digits = (ev.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 4);
      if (!digits) return;
      ev.preventDefault();
      digits.split('').forEach((d, k) => { if (arr[k]) arr[k].value = d; });
      if (digits.length === 4) $('#lock-form').requestSubmit();
    });
  });

  /* redessiner au redimensionnement */
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!app.ready) return;
      if (app.ui.view === 'home') renderHome();
      if (app.ui.view === 'plan') renderPlan();
    }, 140);
  });

  /* verrouillage automatique au retour (si code défini) */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && app.meta.pin) {
      sessionStorage.removeItem('compte-unlocked');
    }
  });
}

function listBudgetFocus() {
  setTimeout(() => {
    const input = document.querySelector('[data-budget-form] input');
    if (input) { input.focus(); input.select(); }
  }, 30);
}

function confirmDeleteTx(id) {
  const t = TXS().find((x) => x.id === id);
  if (!t) return;
  const label = t.label || 'cette opération';
  if (!confirm(`Supprimer « ${label} » ?`)) return;
  deleteTransaction(id);
}

async function boot() {
  const store = await storage();
  await initData();
  initPwa();
  bindEvents();

  $('#tx-date').value = today();
  $('#tr-date').value = today();

  /* onboarding au premier lancement */
  if (!app.meta.onboarded) {
    $('#onboarding').hidden = false;
  }
  $('#onboarding-start').addEventListener('click', async () => {
    $('#onboarding').hidden = true;
    app.meta.onboarded = true;
    await saveMeta();
  });

  /* verrouillage */
  if (app.meta.pin && sessionStorage.getItem('compte-unlocked') !== '1') {
    lockScreen();
  }

  setView('home');
  renderChrome();
  initWrapped();

  /* raccourci PWA : ./?action=add ouvre directement la saisie */
  const action = new URLSearchParams(location.search).get('action');
  if (action === 'add' && !app.meta.pin) {
    setTimeout(() => openSheet('tx'), 250);
  }
}

boot().catch((err) => {
  console.error(err);
  toast('Impossible de charger les données : ' + err.message, true);
});

/* ============================================================ 11. WRAPPED
   Le Wrapped de fin d'année : bilan de l'année civile en une image.
   Comme sur ScreenPulse et l'Astiquomètre, il n'est disponible que jusqu'au
   1ᵉʳ janvier 20h00 — après, le bouton disparaît et le décompte s'arrête.
   Tout est calculé en local, rien ne sort de l'appareil. */

const WRAP_END = new Date(2027, 0, 1, 20, 0, 0);   // 1er janvier 2027, 20h00
/** L'année célébrée est celle qui précède la fermeture : entre 00h et 20h le
    1er janvier, on fête encore 2026 (et pas une année 2027 vide). */
const wrapYear = () => WRAP_END.getFullYear() - 1;
const wrapOpen = () => Date.now() < WRAP_END.getTime();

/** « 12 j 04 h 33 min » — décompte lisible. */
function wrapCountdown(msLeft) {
  if (msLeft <= 0) return 'terminé';
  const s = Math.floor(msLeft / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d} j ${h} h ${String(m).padStart(2, '0')} min`;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min ${String(sec).padStart(2, '0')} s`;
  return `${m} min ${String(sec).padStart(2, '0')} s`;
}

/** Toutes les statistiques de l'année, calculées depuis les données locales. */
function computeWrapped(year = wrapYear()) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const list = TXS().filter((t) => t.date >= from && t.date <= to);
  const cashIds = new Set(ACCS().filter((a) => a.kind === 'cash').map((a) => a.id));

  let income = 0;
  let expenses = 0;
  let biggest = null;
  let cashSpent = 0;
  let cardSpent = 0;
  const byMonth = Array.from({ length: 12 }, () => ({ income: 0, expenses: 0 }));
  const byLabel = new Map();
  const spendDays = new Set();

  for (const t of list) {
    if (t.type === 'transfer_in' || t.type === 'transfer_out') continue;
    const mi = Number(t.date.slice(5, 7)) - 1;
    if (t.type === 'in') {
      income += t.amount;
      byMonth[mi].income += t.amount;
    } else {
      expenses += t.amount;
      byMonth[mi].expenses += t.amount;
      spendDays.add(t.date);
      const isCash = cashIds.has(t.account_id);
      if (isCash) cashSpent += t.amount; else cardSpent += t.amount;
      const name = (t.label || '').trim() || 'Sans libellé';
      const key = labelKey(name);
      const e = byLabel.get(key) || { name, total: 0, n: 0 };
      e.total += t.amount;
      e.n += 1;
      byLabel.set(key, e);
      if (!biggest || t.amount > biggest.amount) biggest = t;
    }
  }

  const labels = [...byLabel.values()].sort((a, b) => b.total - a.total);
  const bestMonth = byMonth.reduce((best, m, i) =>
    (m.income - m.expenses) > (byMonth[best].income - byMonth[best].expenses) ? i : best, 0);
  const worstMonthIdx = byMonth.reduce((w, m, i) => (m.expenses > byMonth[w].expenses ? i : w), 0);
  const monthlyMax = Math.max(1, ...byMonth.map((m) => m.expenses));

  return {
    year,
    count: list.filter((t) => t.type === 'in' || t.type === 'out').length,
    income: Math.round(income * 100) / 100,
    expenses: Math.round(expenses * 100) / 100,
    net: Math.round((income - expenses) * 100) / 100,
    savingsRate: income > 0 ? Math.round(((income - expenses) / income) * 100) : 0,
    cashSpent: Math.round(cashSpent * 100) / 100,
    cardSpent: Math.round(cardSpent * 100) / 100,
    labels,
    top: labels.slice(0, 5),
    byMonth,
    monthlyMax,
    spendDays: spendDays.size,
    bestMonth,
    worstMonthIdx,
    worstMonth: byMonth[worstMonthIdx].expenses,
    biggest,
    balance: totalBalance(),
    accounts: ACCS().length,
  };
}

const MOIS_COURT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

/** Remplit le panneau du Wrapped avec les vrais chiffres. */
function renderWrapped() {
  const w = computeWrapped();
  const body = $('#wrapped-body');
  if (!body) return;

  const money0 = (v) => money(Math.abs(v) < 0.005 ? 0 : v);
  const bestMonthName = `${MOIS_COURT[w.bestMonth]} ${w.year}`;
  const worstName = `${MOIS_COURT[w.worstMonthIdx]} ${w.year}`;

  const cards = [
    ['📥', 'Entrées', money0(w.income), `${w.count} opération${w.count > 1 ? 's' : ''} en ${w.year}`],
    ['📤', 'Dépenses', money0(w.expenses), `soit ${money0(w.expenses / 12)} par mois`],
    ['🪙', 'Mis de côté', money0(w.net), w.savingsRate >= 0
      ? `${w.savingsRate} % de tes entrées` : 'tu as puisé dans ton épargne'],
    ['💶', 'Payé en espèces', money0(w.cashSpent), w.expenses > 0
      ? `${Math.round((w.cashSpent / w.expenses) * 100)} % de tes dépenses` : '—'],
    ['💳', 'Payé par carte', money0(w.cardSpent), w.expenses > 0
      ? `${Math.round((w.cardSpent / w.expenses) * 100)} % de tes dépenses` : '—'],
    ['📅', 'Jours avec dépense', String(w.spendDays), 'sur 365 jours'],
    ['🏆', 'Meilleur mois', bestMonthName, `+${money0(w.byMonth[w.bestMonth].income - w.byMonth[w.bestMonth].expenses)} net`],
    ['🔥', 'Mois le plus cher', worstName, money0(w.worstMonth) + ' de dépenses'],
  ];

  const biggestTxt = w.biggest
    ? `${money0(w.biggest.amount)}`
    : '—';
  const biggestSub = w.biggest
    ? `${(w.biggest.label || 'Sans libellé')} · ${fmtDate(w.biggest.date)}`
    : 'aucune dépense cette année';

  body.innerHTML = `
    <div class="wrap-hero">
      <div class="wrap-over">Compte · Wrapped</div>
      <div class="wrap-big">${money0(w.expenses)}</div>
      <div class="wrap-cap">dépensés en ${w.year}</div>
      <div class="wrap-line">${w.count} opérations · ${w.accounts} compte${w.accounts > 1 ? 's' : ''}</div>
    </div>

    <h3 class="wrap-title">📊 Ton année mois par mois</h3>
    <div class="wrap-months">
      ${w.byMonth.map((m, i) => `
        <div class="wrap-month${m.expenses === w.monthlyMax && m.expenses > 0 ? ' is-best' : ''}"
             title="${MOIS_COURT[i]} : ${money0(m.expenses)} de dépenses">
          <div class="wrap-bar" style="height:${Math.max(4, Math.round((m.expenses / w.monthlyMax) * 100))}%"></div>
          <span>${MOIS_COURT[i].slice(0, 1)}</span>
        </div>`).join('')}
    </div>

    <h3 class="wrap-title">✨ Tes chiffres clés</h3>
    <div class="wrap-grid">
      ${cards.map(([ic, k, v, sub]) => `
        <div class="wrap-card">
          <span class="wrap-k">${ic} ${esc(k)}</span>
          <strong class="wrap-v">${esc(v)}</strong>
          <span class="wrap-s">${esc(sub)}</span>
        </div>`).join('')}
    </div>

    <h3 class="wrap-title">🏷️ Tes 5 plus gros postes</h3>
    <ul class="wrap-top">
      ${w.top.length ? w.top.map((l, i) => `
        <li>
          <span class="wrap-rank">${i + 1}</span>
          <span class="wrap-dot" style="background:${labelColor(l.name)}"></span>
          <span class="wrap-name">${esc(l.name)}</span>
          <b>${money0(l.total)}</b>
          <span class="wrap-pct">${Math.round((l.total / w.expenses) * 100)} %</span>
        </li>`).join('')
        : '<li class="muted small">Aucune dépense enregistrée cette année.</li>'}
    </ul>

    <h3 class="wrap-title">💥 Le plus gros coup</h3>
    <div class="wrap-biggest">
      <strong>${esc(biggestTxt)}</strong>
      <span>${esc(biggestSub)}</span>
    </div>

    <p class="wrap-foot">Généré le ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })} · tes données ne quittent pas ton appareil.</p>
  `;
}

/* ------------------------------------------------- export PNG (canvas) */

function drawWrappedImage(w) {
  const W = 1080;
  const H = 1620;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  const money0 = (v) => money(Math.abs(v) < 0.005 ? 0 : v);
  const pad = 78;

  /* fond : même dégradé que la carte de l'app */
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#4f57cf');
  bg.addColorStop(0.5, '#6f56d8');
  bg.addColorStop(1, '#20b3a6');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  /* décor : cercles translucides + halo */
  g.fillStyle = 'rgba(255,255,255,0.08)';
  g.beginPath(); g.arc(W * 0.9, H * 0.05, 300, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(W * 0.06, H * 0.92, 240, 0, Math.PI * 2); g.fill();
  const halo = g.createRadialGradient(W * 0.8, H * 0.15, 20, W * 0.8, H * 0.15, 420);
  halo.addColorStop(0, 'rgba(255,255,255,0.22)');
  halo.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, W, H * 0.6);

  g.textBaseline = 'alphabetic';

  /* en-tête */
  g.fillStyle = 'rgba(255,255,255,0.78)';
  g.font = '600 34px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillText('COMPTE · WRAPPED', pad, 132);

  /* chiffre héros */
  g.fillStyle = '#ffffff';
  g.font = '800 130px system-ui, -apple-system, Segoe UI, sans-serif';
  const mainTxt = money0(w.expenses);
  g.fillText(mainTxt, pad, 268);

  g.font = '600 46px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.fillText(`dépensés en ${w.year}`, pad, 330);

  g.font = '500 30px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillStyle = 'rgba(255,255,255,0.72)';
  g.fillText(`${w.count} opérations · ${w.accounts} compte${w.accounts > 1 ? 's' : ''}`, pad, 382);

  /* 4 grands chiffres en deux colonnes */
  const pills = [
    ['ENTRÉES', money0(w.income)],
    ['MIS DE CÔTÉ', money0(w.net)],
    ['EN ESPÈCES', money0(w.cashSpent)],
    ['PAR CARTE', money0(w.cardSpent)],
  ];
  const colW = (W - pad * 2 - 26) / 2;
  pills.forEach(([k, v], i) => {
    const x = pad + (i % 2) * (colW + 26);
    const y = 440 + Math.floor(i / 2) * 148;
    g.fillStyle = 'rgba(255,255,255,0.14)';
    roundRect(g, x, y, colW, 126, 26);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.72)';
    g.font = '600 24px system-ui, -apple-system, Segoe UI, sans-serif';
    g.fillText(k, x + 26, y + 44);
    g.fillStyle = '#ffffff';
    g.font = '700 46px system-ui, -apple-system, Segoe UI, sans-serif';
    g.fillText(v, x + 26, y + 98);
  });

  /* mois par mois */
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillText('Mois par mois', pad, 790);

  const chartTop = 820;
  const chartH = 240;
  const barW = (W - pad * 2) / 12;
  /* les 12 mois restent visibles même à zéro, sinon le graphique paraît vide */
  const peak = Math.max(1, ...w.byMonth.map((m) => m.expenses));
  w.byMonth.forEach((m, i) => {
    const hRatio = m.expenses / peak;
    const bh = m.expenses > 0 ? Math.max(18, hRatio * chartH) : 8;
    const x = pad + i * barW + barW * 0.22;
    const bw = barW * 0.56;
    g.fillStyle = m.expenses > 0
      ? 'rgba(255,255,255,' + (0.42 + hRatio * 0.5) + ')'
      : 'rgba(255,255,255,0.22)';
    roundRect(g, x, chartTop + chartH - bh, bw, bh, 8);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.72)';
    g.font = '600 24px system-ui, -apple-system, Segoe UI, sans-serif';
    g.textAlign = 'center';
    g.fillText(MOIS_COURT[i].slice(0, 1).toUpperCase(), x + bw / 2, chartTop + chartH + 36);
    g.textAlign = 'left';
  });

  /* top 5 des postes */
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillText('Tes 5 plus gros postes', pad, 1160);

  const rows = w.top.slice(0, 5);
  rows.forEach((l, i) => {
    const y = 1210 + i * 62;
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
    const name = l.name.length > 22 ? l.name.slice(0, 21) + '…' : l.name;
    g.fillText(`${i + 1}. ${name}`, pad, y);
    g.textAlign = 'right';
    g.fillStyle = '#ffffff';
    g.fillText(money0(l.total), W - pad, y);
    g.textAlign = 'left';
  });

  /* pied */
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.font = '500 26px system-ui, -apple-system, Segoe UI, sans-serif';
  g.fillText(`Meilleur mois : ${MOIS_COURT[w.bestMonth]} ${w.year}`, pad, H - 78);
  g.textAlign = 'right';
  g.fillText('batmanmiyuki.github.io/compte', W - pad, H - 78);
  g.textAlign = 'left';

  return cv;
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function downloadWrapped() {
  const w = computeWrapped();
  const cv = drawWrappedImage(w);
  cv.toBlob((blob) => {
    if (!blob) { toast('Export impossible sur cet appareil.', true); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `compte-wrapped-${w.year}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Image téléchargée ✓');
  }, 'image/png');
}

/** Partage natif si le navigateur le propose (téléphone). */
async function shareWrapped() {
  const w = computeWrapped();
  const cv = drawWrappedImage(w);
  const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
  if (!blob) return;
  const file = new File([blob], `compte-wrapped-${w.year}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: `Mon Wrapped ${w.year}`,
        text: `Mon année financière ${w.year} — ${money(computeWrapped().expenses)} de dépenses.`,
      });
    } catch { /* annulé par l'utilisateur */ }
  }
}

/* ---------------------------------------------------- état du bouton */

function refreshWrappedButton() {
  const year = wrapYear();
  const open = wrapOpen();
  const chrono = $('#wrapped-chrono');
  const yr = $('#wrapped-year');
  const yr2 = $('#wrapped-year-2');
  const yrOff = $('#wrapped-year-off');
  const endDate = $('#wrapped-end-date');

  [yr, yr2, yrOff].forEach((el) => { if (el) el.textContent = String(year); });
  if (endDate) {
    endDate.textContent = WRAP_END.toLocaleDateString('fr-FR', {
      day: 'numeric', month: 'long', year: 'numeric',
    }) + ' à 20h00';
  }

  $('#wrapped-open').hidden = !open;
  $('#wrapped-closed').hidden = open;
  $('#wrapped-badge').hidden = !open;

  if (open && chrono) chrono.textContent = wrapCountdown(WRAP_END.getTime() - Date.now());
  if (!open) closeWrapped();
}

function openWrapped() {
  if (!wrapOpen()) { toast('Le Wrapped est terminé.', true); return; }
  renderWrapped();
  const backdrop = $('#wrapped-backdrop');
  const sheet = $('#wrapped-sheet');
  backdrop.hidden = false;
  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  document.body.style.overflow = 'hidden';
  const share = $('#wrapped-share');
  if (share) share.hidden = !navigator.canShare;
}

function closeWrapped() {
  const backdrop = $('#wrapped-backdrop');
  const sheet = $('#wrapped-sheet');
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  backdrop.hidden = true;
  document.body.classList.remove('sheet-open');
  document.body.style.overflow = '';
}

function initWrapped() {
  refreshWrappedButton();
  setInterval(refreshWrappedButton, 1000);

  $('#repair-btn')?.addEventListener('click', repairBrokenTransactions);
  $('#wrapped-open-btn')?.addEventListener('click', openWrapped);
  $('#wrapped-close')?.addEventListener('click', closeWrapped);
  $('#wrapped-backdrop')?.addEventListener('click', closeWrapped);
  $('#wrapped-download')?.addEventListener('click', downloadWrapped);
  $('#wrapped-share')?.addEventListener('click', shareWrapped);
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeWrapped();
  });
}
