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

const CAT_COLORS = [
  '#8b9dff', '#5eead4', '#fbbf24', '#f472b6', '#60a5fa',
  '#a78bfa', '#34d399', '#fb923c', '#e879f9', '#4ade80',
  '#f87171', '#38bdf8', '#c084fc', '#facc15', '#2dd4bf',
];

/* ============================================================ 2. STORE === */

const DB_NAME = 'compte-db';
const DB_VERSION = 1;
const STORES = ['accounts', 'categories', 'transactions', 'meta'];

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
      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' }).createIndex('kind', 'kind');
      }
      if (!db.objectStoreNames.contains('transactions')) {
        const st = db.createObjectStore('transactions', { keyPath: 'id' });
        st.createIndex('date', 'date');
        st.createIndex('account_id', 'account_id');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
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

/* --------------------------------------------------------- état mémoire */

const DEFAULT_CATEGORIES = [
  { name: 'Salaire',        emoji: '💼', kind: 'revenu',  color: '#34d399' },
  { name: 'Freelance',      emoji: '🧑‍💻', kind: 'revenu',  color: '#2dd4bf' },
  { name: 'Cadeau',         emoji: '🎁', kind: 'revenu',  color: '#4ade80' },
  { name: 'Autre revenu',   emoji: '➕', kind: 'revenu',  color: '#38bdf8' },
  { name: 'Courses',        emoji: '🛒', kind: 'depense', color: '#8b9dff' },
  { name: 'Restos',         emoji: '🍜', kind: 'depense', color: '#fbbf24' },
  { name: 'Loyer',          emoji: '🏠', kind: 'depense', color: '#f472b6' },
  { name: 'Transport',      emoji: '🚌', kind: 'depense', color: '#60a5fa' },
  { name: 'Abonnements',    emoji: '📱', kind: 'depense', color: '#a78bfa' },
  { name: 'Shopping',       emoji: '👕', kind: 'depense', color: '#e879f9' },
  { name: 'Santé',          emoji: '💊', kind: 'depense', color: '#f87171' },
  { name: 'Loisirs',        emoji: '🎬', kind: 'depense', color: '#fb923c' },
  { name: 'Épargne',        emoji: '🏦', kind: 'depense', color: '#5eead4' },
  { name: 'Autre dépense',  emoji: '🧾', kind: 'depense', color: '#94a3b8' },
];

const app = {
  ready: false,
  accounts: [],
  categories: [],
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
    txType: 'out',
    sheetType: 'out',
    filter: 'all',
    search: '',
    editingBudget: null,
  },
};

const CATS = () => app.categories;
const ACCS = () => app.accounts;
const TXS = () => app.transactions;

const catById = (id) => CATS().find((c) => c.id === id);
const accById = (id) => ACCS().find((a) => a.id === id);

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
  if (!days) {
    const first = TXS().reduce((min, t) => (t.date < min ? t.date : min), to);
    return { from: first, to };
  }
  return { from: addDays(to, -days + 1), to };
}

/** Solde cumulé jour par jour sur une période. */
function balanceSeries(fromIso, toIso) {
  let running = 0;
  for (const t of TXS()) {
    if (t.date < fromIso) running += (t.type === 'in' || t.type === 'transfer_in') ? t.amount : -t.amount;
  }
  const deltas = new Map();
  for (const t of TXS()) {
    if (t.date < fromIso || t.date > toIso) continue;
    const d = (t.type === 'in' || t.type === 'transfer_in') ? t.amount : -t.amount;
    deltas.set(t.date, (deltas.get(t.date) || 0) + d);
  }

  const series = [];
  let cursor = fromIso;
  let guard = 0;
  while (cursor <= toIso && guard++ < 4000) {
    running += deltas.get(cursor) || 0;
    series.push({ date: cursor, balance: Math.round(running * 100) / 100 });
    cursor = addDays(cursor, 1);
  }
  return series;
}

function periodStats(fromIso, toIso) {
  const list = txInRange(fromIso, toIso);
  let income = 0;
  let expenses = 0;
  const byCategory = new Map();

  for (const t of list) {
    if (t.type === 'in') income += t.amount;
    if (t.type === 'out') {
      expenses += t.amount;
      const key = t.category_id || '__none';
      const entry = byCategory.get(key) || { id: key, total: 0, n: 0 };
      entry.total += t.amount;
      entry.n += 1;
      byCategory.set(key, entry);
    }
  }

  const categoryBreakdown = [...byCategory.values()]
    .map((e) => {
      const c = catById(e.id);
      return {
        id: e.id,
        name: c?.name ?? 'Sans catégorie',
        emoji: c?.emoji ?? '🧾',
        color: c?.color ?? '#94a3b8',
        total: Math.round(e.total * 100) / 100,
        n: e.n,
      };
    })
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
    byCategory: categoryBreakdown,
  };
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

/** Dépenses du mois en cours par catégorie (pour les budgets). */
function monthSpendingByCategory() {
  const ym = today().slice(0, 7);
  const map = new Map();
  for (const t of TXS()) {
    if (t.type !== 'out' || t.date.slice(0, 7) !== ym) continue;
    map.set(t.category_id, (map.get(t.category_id) || 0) + t.amount);
  }
  return map;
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

  /* solde */
  const amountEl = $('#hero-amount');
  amountEl.textContent = app.meta.private ? hiddenMoney : money(balance);
  amountEl.classList.toggle('is-negative', balance < 0);

  /* variation sur la période */
  const deltaEl = $('#hero-delta');
  const first = series[0]?.balance ?? 0;
  const last = series.at(-1)?.balance ?? 0;
  const variation = Math.round((last - first) * 100) / 100;
  deltaEl.className = 'balance-delta ' + (variation > 0 ? 'pos' : variation < 0 ? 'neg' : '');
  deltaEl.innerHTML = stats.count
    ? `${variation >= 0 ? '↗' : '↘'} <b>${app.meta.private ? hiddenMoney : signed(variation)}</b> sur la période`
    : 'Aucune opération sur la période';

  /* chips de comptes */
  $('#account-chips').innerHTML = ACCS().map((a) => `
    <li>
      <span class="muted">${esc(a.name)}</span>
      <b class="${accountBalance(a.id) < 0 ? 'neg' : ''}">${app.meta.private ? '•••' : money(accountBalance(a.id))}</b>
    </li>`).join('');

  /* période */
  $('#period-chip-label').textContent = app.ui.days ? `${app.ui.days} derniers jours` : 'Depuis le début';
  $('#chart-sub').textContent = `du ${fmtDate(from)} au ${fmtDate(to)}`;

  /* KPI */
  $('#kpi-in').textContent = app.meta.private ? hiddenMoney : money(stats.income);
  $('#kpi-out').textContent = app.meta.private ? hiddenMoney : money(stats.expenses);
  $('#kpi-in-sub').textContent = `${stats.count} opération${stats.count > 1 ? 's' : ''}`;
  $('#kpi-out-sub').textContent = `soit ${money(stats.expenses / stats.days)} par jour`;
  const perDay = Math.max(0, balance) / 30;
  $('#kpi-perday').textContent = app.meta.private ? hiddenMoney : money(perDay);
  $('#kpi-perday').classList.toggle('pos', perDay > 0);

  drawLineChart(series);
  renderRecent();
  renderBreakdown($('#breakdown'), stats.byCategory, stats.expenses, 5);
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
  const cat = catById(t.category_id);
  const isIn = t.type === 'in' || t.type === 'transfer_in';
  const isTransfer = t.type === 'transfer_in' || t.type === 'transfer_out';
  const acc = accById(t.account_id);
  const emoji = isTransfer ? (isIn ? '↙' : '↗') : (cat?.emoji ?? '🧾');
  const catName = isTransfer ? 'Virement' : (cat?.name ?? 'Sans catégorie');
  const title = t.label || catName;

  return `
    <li class="tx" data-id="${t.id}">
      <span class="tx-ico">${esc(emoji)}</span>
      <div class="tx-main">
        <div class="tx-label">${esc(title)}</div>
        <div class="tx-meta">
          <span>${esc(catName)}</span><span>·</span><span>${fmtDate(t.date)}</span>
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
          <span>${esc(c.emoji)}</span>
          <span class="bd-name">${esc(c.name)}</span>
        </div>
        <span class="bd-val">${app.meta.private ? '•••' : money(c.total)}
          <span class="muted small">${pct.toFixed(0)} %</span></span>
        <div class="bd-bar"><i style="width:${Math.max(2, pct).toFixed(1)}%;background:${c.color}"></i></div>
      </li>`;
  }).join('');
}

/* --------------------------------------------------------- opérations */

/** Type d'opération du formulaire, traduit en type de catégorie. */
function currentFormType() {
  return app.ui.txType === 'in' ? 'revenu' : 'depense';
}

function renderOps() {
  renderCategoryGrid($('#cat-grid'), currentFormType(), app.ui.pendingCategory, (id) => {
    app.ui.pendingCategory = id;
    renderOps();
  });
  renderAccountChips($('#account-chips-form'), app.meta.lastAccount, (id) => {
    app.meta.lastAccount = id;
    saveMeta();
    renderOps();
  });
  $$('#type-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.type === app.ui.txType));
  const btn = $('#tx-submit');
  btn.textContent = app.ui.txType === 'in' ? "Ajouter l'entrée" : 'Ajouter la dépense';

  renderHistory();
  renderCatManage();
  renderAccountList();
  renderTransferSelects();
  renderSheetForm();
}

function renderCategoryGrid(container, kind, selectedId, onPick) {
  if (!container) return;
  const cats = CATS().filter((c) => c.kind === kind);
  container.innerHTML = cats.map((c) => `
    <button type="button" class="cat-btn ${c.id === selectedId ? 'is-active' : ''}" data-cat="${c.id}">
      <span>${esc(c.emoji)}</span>
      <span>${esc(c.name)}</span>
    </button>`).join('') || `<p class="muted small">Aucune catégorie : crée-en une dans Réglages.</p>`;

  container.onclick = (ev) => {
    const btn = ev.target.closest('[data-cat]');
    if (btn) onPick(btn.dataset.cat);
  };
}

function renderAccountChips(container, selectedId, onPick) {
  if (!container) return;
  container.innerHTML = ACCS().map((a) => `
    <button type="button" class="${a.id === selectedId ? 'is-active' : ''}" data-acc="${a.id}">${esc(a.name)}</button>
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
    const cat = catById(t.category_id);
    return `${t.label} ${cat?.name ?? ''}`.toLowerCase().includes(q);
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

function renderCatManage() {
  $('#cat-manage').innerHTML = CATS().map((c) => `
    <li>
      <span>${esc(c.emoji)}</span>
      <span>${esc(c.name)}</span>
      <span class="cm-kind">${c.kind === 'revenu' ? 'revenu' : 'dépense'}</span>
      <button class="cm-del" data-del-cat="${c.id}" title="Supprimer" aria-label="Supprimer ${esc(c.name)}">✕</button>
    </li>`).join('');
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
  drawDonut(stats.byCategory, stats.expenses);
  renderBreakdown($('#breakdown-full'), stats.byCategory, stats.expenses, 20);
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
  const spending = monthSpendingByCategory();
  const depenses = CATS().filter((c) => c.kind === 'depense');
  const withBudget = depenses.filter((c) => c.budget > 0);

  /* sélecteur des catégories encore sans plafond */
  const select = $('#budget-add-cat');
  const without = depenses.filter((c) => !c.budget);
  select.innerHTML = without.length
    ? without.map((c) => `<option value="${c.id}">${esc(c.emoji)} ${esc(c.name)}</option>`).join('')
    : `<option value="">Toutes les catégories ont un plafond</option>`;
  select.disabled = !without.length;
  $('#budget-add-amount').disabled = !without.length;
  $('#budget-add-form').querySelector('button').disabled = !without.length;

  empty.hidden = withBudget.length > 0;
  list.innerHTML = withBudget.map((c) => {
    const spent = spending.get(c.id) || 0;
    const pct = Math.min(100, (spent / c.budget) * 100);
    const over = spent > c.budget;
    const warn = !over && pct >= 80;
    const color = over ? 'var(--neg)' : warn ? '#fbbf24' : c.color;
    return `
      <li class="budget-row">
        <div class="budget-name">
          <span>${esc(c.emoji)}</span>
          <span>${esc(c.name)}</span>
        </div>
        <div class="budget-edit">
          <span class="budget-pct" style="color:${color}">${app.meta.private ? '•••' : money(spent)}</span>
          <span class="muted small">/ ${money(c.budget)}</span>
          <button class="btn btn-sm" data-edit-budget="${c.id}">Modifier</button>
        </div>
        <div class="budget-bar"><i style="width:${Math.max(2, pct).toFixed(1)}%;background:${color}"></i></div>
      </li>`;
  }).join('');

  if (app.ui.editingBudget) {
    const c = catById(app.ui.editingBudget);
    if (c) {
      const row = list.querySelector(`[data-edit-budget="${c.id}"]`);
      if (row) {
        row.outerHTML = `
          <form class="budget-edit" data-budget-form="${c.id}">
            <input type="text" inputmode="decimal" value="${c.budget}" aria-label="Plafond mensuel">
            <button class="btn btn-sm btn-primary" type="submit">OK</button>
          </form>`;
      }
    }
  }

}

/* ----------------------------------------------------------- réglages */

function renderMore() {
  renderAccountList();
  renderCatManage();
  renderTransferSelects();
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
        `${TXS().length} opérations · ${ACCS().length} comptes · ${CATS().length} catégories · ${mb} Mo · stockage : ${label}.`;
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

  const values = series.map((p) => p.balance);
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
    tip.innerHTML = `${fmtDate(p.date, 'long').replace(/^\w/, (m) => m.toUpperCase())}<br><b>${money(p.balance)}</b>`;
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
  let categories = await dbGetAll('categories');

  if (!accounts.length) {
    accounts = [{ id: uid(), name: 'Compte courant', kind: 'courant', created_at: Date.now() }];
    await dbBulkPut('accounts', accounts);
  }
  if (!categories.length) {
    categories = DEFAULT_CATEGORIES.map((c) => ({ id: uid(), budget: 0, ...c }));
    await dbBulkPut('categories', categories);
  }

  categories = categories.map((c) => ({ ...c, kind: normalizeKind(c.kind), budget: Number(c.budget) || 0 }));
  app.accounts = accounts;
  app.categories = categories.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  app.transactions = (await dbGetAll('transactions')).map((t) => ({
    ...t,
    type: normalizeType(t.type),
    amount: Number(t.amount) || 0,
  }));
  app.meta.lastAccount = app.meta.lastAccount || app.accounts[0].id;
  app.ready = true;
}

/* ------------------------------------------------------- opérations */

async function addTransaction({ type, amount, category_id, label, date, account_id }) {
  const record = {
    id: uid(),
    type,
    amount: Math.round(amount * 100) / 100,
    category_id: category_id ?? null,
    label: (label || '').trim().slice(0, 80),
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
    amount: Math.round(amount * 100) / 100,
    category_id: null,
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
    const catId = app.ui.pendingCategory
      || CATS().find((c) => c.kind === (app.ui.txType === 'in' ? 'revenu' : 'depense'))?.id
      || null;

    await addTransaction({
      type: app.ui.txType,
      amount,
      category_id: catId,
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

function openSheet(kind = 'tx') {
  const backdrop = $('#sheet-backdrop');
  const sheet = $('#sheet');
  backdrop.hidden = false;
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';

  if (kind === 'tx') {
    const tpl = $('#tpl-tx-form');
    $('#sheet-body').replaceChildren(tpl.content.cloneNode(true));
    app.ui.sheetType = app.ui.txType;
    app.ui.sheetCategory = null;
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
}

function syncSheetType() {
  const t = app.ui.sheetType;
  $$('#sheet-type-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.type === t));
  $('#sheet-cat-field').hidden = t === 'transfer';
  $('#sheet-account-field').hidden = t === 'transfer';
  $('#sheet-transfer-row').hidden = t !== 'transfer';
  const submit = $('#sheet-submit');
  submit.textContent = t === 'transfer' ? 'Faire le virement' : t === 'in' ? "Ajouter l'entrée" : 'Ajouter la dépense';
  submit.disabled = t === 'transfer' && ACCS().length < 2;
  if (t === 'transfer' && ACCS().length < 2) submit.textContent = 'Il faut 2 comptes';
}

function renderSheetForm() {
  if ($('#sheet').hidden) return;
  const kind = app.ui.sheetType === 'in' ? 'revenu' : 'depense';
  if (app.ui.sheetType !== 'transfer') {
    renderCategoryGrid($('#sheet-cat-grid'), kind, app.ui.sheetCategory, (id) => {
      app.ui.sheetCategory = id;
      renderSheetForm();
    });
  }
  if (app.ui.sheetType !== 'transfer') {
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
      const kind = app.ui.sheetType === 'in' ? 'revenu' : 'depense';
      const catId = app.ui.sheetCategory || CATS().find((c) => c.kind === kind)?.id || null;
      await addTransaction({ type: app.ui.sheetType, amount, category_id: catId, label, date, account_id });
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

/* -------------------------------------------------------- catégories */

async function submitCategory(ev) {
  ev.preventDefault();
  const msg = $('#cat-msg');
  const name = $('#cat-name').value.trim();
  const emoji = $('#cat-emoji').value.trim() || '🎯';
  const kind = $('#cat-kind').value;
  try {
    if (!name) throw new Error('Donne un nom à la catégorie.');
    if (CATS().some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('Cette catégorie existe déjà.');
    }
    const color = CAT_COLORS[CATS().length % CAT_COLORS.length];
    const cat = { id: uid(), name, emoji, kind: normalizeKind(kind), color, budget: 0 };
    await dbPut('categories', cat);
    app.categories.push(cat);
    app.categories.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    $('#cat-name').value = '';
    msg.hidden = true;
    toast('Catégorie créée ✓');
    renderAll();
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err.message;
    msg.classList.add('is-error');
  }
}

async function deleteCategory(id) {
  const used = TXS().filter((t) => t.category_id === id).length;
  if (!confirm(used
    ? `${used} opération(s) utilisent cette catégorie. Les supprimer aussi ?`
    : 'Supprimer cette catégorie ?')) return;

  for (const t of TXS().filter((t) => t.category_id === id)) await dbDelete('transactions', t.id);
  await dbDelete('categories', id);
  app.transactions = TXS().filter((t) => t.category_id !== id);
  app.categories = CATS().filter((c) => c.id !== id);
  toast('Catégorie supprimée');
  renderAll();
}

/* --------------------------------------------------------- budgets */

async function saveBudget(catId, value) {
  const cat = catById(catId);
  if (!cat) return;
  cat.budget = Math.max(0, Number(value) || 0);
  await dbPut('categories', cat);
  app.ui.editingBudget = null;
  toast(cat.budget ? 'Plafond enregistré ✓' : 'Plafond retiré');
  renderPlan();
}

/* ------------------------------------------------ données & sécurité */

async function exportData() {
  const payload = {
    app: 'compte',
    version: 1,
    exported_at: new Date().toISOString(),
    accounts: app.accounts,
    categories: app.categories,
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
    if (!Array.isArray(data.transactions) || !Array.isArray(data.categories)) {
      throw new Error('Ce fichier ne ressemble pas à une sauvegarde Compte.');
    }
    if (!confirm(`Remplacer tes données actuelles par cette sauvegarde (${data.transactions.length} opérations) ?`)) return;

    await Promise.all(['transactions', 'accounts', 'categories'].map(dbClear));
    await dbBulkPut('accounts', data.accounts ?? []);
    await dbBulkPut('categories', data.categories);
    await dbBulkPut('transactions', data.transactions);

    app.accounts = await dbGetAll('accounts');
    app.categories = (await dbGetAll('categories'))
      .map((c) => ({ ...c, kind: normalizeKind(c.kind) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    app.transactions = await dbGetAll('transactions');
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

  /* chip de période sur la carte solde */
  $('#period-chip').addEventListener('click', () => {
    const values = [7, 30, 90, 365, 0];
    const next = values[(values.indexOf(app.ui.days) + 1) % values.length];
    app.ui.days = next;
    const btn = $(`#range-seg button[data-days="${next}"]`);
    if (btn) $$('#range-seg button').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderHome();
  });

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
    app.ui.pendingCategory = null;
    renderOps();
  });

  $('#tx-form').addEventListener('submit', submitTxForm);
  $('#acc-form').addEventListener('submit', submitAccount);
  $('#tr-form').addEventListener('submit', submitTransfer);
  $('#cat-form').addEventListener('submit', submitCategory);
  $('#budget-add-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const catId = $('#budget-add-cat').value;
    const value = parseAmount($('#budget-add-amount').value);
    if (!catId) return;
    if (!Number.isFinite(value) || value <= 0) { toast('Entre un plafond supérieur à zéro.', true); return; }
    $('#budget-add-amount').value = '';
    saveBudget(catId, value);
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

    const delCat = ev.target.closest('[data-del-cat]');
    if (delCat) { deleteCategory(delCat.dataset.delCat); return; }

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
      app.ui.sheetCategory = null;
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
    await Promise.all(['transactions', 'accounts', 'categories'].map(dbClear));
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
  const label = t.label || catById(t.category_id)?.name || 'cette opération';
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
