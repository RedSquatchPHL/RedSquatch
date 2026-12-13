'use strict';

const FIELD_KEYS = [
  'name', 'url', 'price_1mo', 'price_3mo', 'cost_per_month', 'monthly_fee',
  'month_to_month', 'dose_increase_fee', 'annual_fee', 'annual_fee_cost', 'trustpilot', 'notes',
];
const TRI_KEYS = ['month_to_month', 'dose_increase_fee', 'annual_fee'];
const NUM_KEYS = ['price_1mo', 'price_3mo', 'cost_per_month', 'monthly_fee', 'annual_fee_cost', 'trustpilot'];

const $ = (id) => document.getElementById(id);
const form = $('form');
let settings = { url: '', token: '' };
let entries = [];
let dirty = false;      // true once the user has typed in the form (stops tab auto-fill)
let costTouched = false;

// ---------- storage ----------
async function load() {
  const s = await chrome.storage.local.get(['settings', 'entries']);
  settings = s.settings || settings;
  entries = s.entries || [];
}
const persist = () => chrome.storage.local.set({ entries });

// ---------- form <-> payload ----------
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const tri = (v) => (v === 'yes' ? true : v === 'no' ? false : null);

function readForm() {
  const d = {};
  for (const k of FIELD_KEYS) {
    const v = form.elements[k].value.trim();
    d[k] = NUM_KEYS.includes(k) ? num(v) : TRI_KEYS.includes(k) ? tri(v) : (v || null);
  }
  if (d.annual_fee !== true) d.annual_fee_cost = null;
  return d;
}

function resetForm() {
  form.reset();
  dirty = false;
  costTouched = false;
  prefillFromTab();
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function prefillFromTab() {
  if (dirty) return;
  const tab = await activeTab();
  if (!tab || !tab.url || !/^https?:/.test(tab.url)) return;
  form.elements.url.value = tab.url;
  form.elements.name.value = new URL(tab.url).hostname.replace(/^www\./, '');
}

// ---------- sending ----------
function setMsg(el, text, kind) { el.textContent = text; el.className = 'msg' + (kind ? ' ' + kind : ''); }

async function sendEntry(entry) {
  if (!settings.url || !settings.token) throw new Error('Set the n8n URL and token first (⚙).');
  const res = await fetch(settings.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-rs-token': settings.token },
    body: JSON.stringify(entry.data),
  });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON reply */ }
  if (!res.ok || !body || body.ok !== true) {
    throw new Error(res.status === 401 ? 'Rejected (check the token).' : `Send failed (HTTP ${res.status}).`);
  }
  entry.sent = true;
  entry.sent_at = new Date().toISOString();
}

async function addEntry(sendNow) {
  if (!form.reportValidity()) return;
  const entry = { id: crypto.randomUUID(), saved_at: new Date().toISOString(), sent: false, data: readForm() };
  entries.unshift(entry);
  await persist();                         // always keep a local copy first
  let ok = true;
  if (sendNow) {
    try { await sendEntry(entry); await persist(); setMsg($('formMsg'), `Sent ${entry.data.name} ✓`, 'ok'); }
    catch (e) { ok = false; setMsg($('formMsg'), `Saved locally. ${e.message}`, 'bad'); }
  } else {
    setMsg($('formMsg'), `Saved ${entry.data.name} locally.`, 'ok');
  }
  render();
  if (ok) resetForm();
}

async function resendUnsent() {
  const pending = entries.filter((e) => !e.sent);
  if (!pending.length) return setMsg($('formMsg'), 'Nothing unsent.', '');
  let done = 0;
  for (const e of pending) {
    try { await sendEntry(e); done++; } catch (err) { setMsg($('formMsg'), err.message, 'bad'); break; }
  }
  await persist(); render();
  if (done) setMsg($('formMsg'), `Sent ${done} of ${pending.length}.`, done === pending.length ? 'ok' : 'bad');
}

// ---------- list ----------
function render() {
  $('count').textContent = entries.length ? `(${entries.length})` : '';
  const ul = $('list');
  ul.textContent = '';
  for (const e of entries) {
    const li = document.createElement('li');
    const left = document.createElement('div');
    const title = document.createElement('div');
    title.textContent = e.data.name + ' ';
    const badge = document.createElement('span');
    badge.className = 'badge ' + (e.sent ? 'sent' : 'unsent');
    badge.textContent = e.sent ? 'sent' : 'unsent';
    title.appendChild(badge);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const price = (v) => (v == null ? '—' : '$' + v);
    meta.textContent = `1mo ${price(e.data.price_1mo)} · 3mo ${price(e.data.price_3mo)}`;
    left.append(title, meta);
    const del = document.createElement('button');
    del.className = 'ghost';
    del.textContent = '✕';
    del.title = 'Delete';
    del.addEventListener('click', async () => {
      if (!e.sent && !confirm(`${e.data.name} hasn't been sent. Delete anyway?`)) return;
      entries = entries.filter((x) => x.id !== e.id);
      await persist(); render();
    });
    li.append(left, del);
    ul.appendChild(li);
  }
}

// ---------- export ----------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
const csvCell = (v) => (v == null ? '' : `"${String(v).replace(/"/g, '""')}"`);

function exportJson() {
  download(`glp1-providers-${stamp()}.json`, JSON.stringify(entries.map((e) => e.data), null, 2), 'application/json');
}
function exportCsv() {
  const rows = [FIELD_KEYS.join(',')].concat(entries.map((e) => FIELD_KEYS.map((k) => csvCell(e.data[k])).join(',')));
  download(`glp1-providers-${stamp()}.csv`, rows.join('\n'), 'text/csv');
}

// ---------- wiring ----------
async function init() {
  await load();
  $('setUrl').value = settings.url || '';
  $('setToken').value = settings.token || '';
  if (!settings.url || !settings.token) $('settings').hidden = false;
  render();
  prefillFromTab();

  $('settingsBtn').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; });
  $('saveSettings').addEventListener('click', async () => {
    settings = { url: $('setUrl').value.trim(), token: $('setToken').value.trim() };
    await chrome.storage.local.set({ settings });
    setMsg($('settingsMsg'), 'Saved.', 'ok');
  });

  form.addEventListener('input', (ev) => {
    dirty = true;
    if (ev.target.name === 'cost_per_month') costTouched = true;
    // Convenience: cost/month defaults to 3-month price / 3 until edited by hand.
    if (ev.target.name === 'price_3mo' && !costTouched) {
      const v = num(ev.target.value);
      form.elements.cost_per_month.value = v == null ? '' : (Math.round((v / 3) * 100) / 100).toString();
    }
  });
  form.addEventListener('submit', (ev) => { ev.preventDefault(); addEntry(true); });
  $('saveBtn').addEventListener('click', () => addEntry(false));
  $('resendBtn').addEventListener('click', resendUnsent);
  $('clearSent').addEventListener('click', async () => { entries = entries.filter((e) => !e.sent); await persist(); render(); });
  $('exportJson').addEventListener('click', exportJson);
  $('exportCsv').addEventListener('click', exportCsv);

  $('addSelection').addEventListener('click', async () => {
    const tab = await activeTab();
    try {
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => String(getSelection()) });
      if (result && result.trim()) {
        const n = form.elements.notes;
        n.value = (n.value ? n.value + '\n' : '') + result.trim().slice(0, 300);
        dirty = true;
      } else setMsg($('formMsg'), 'No text selected on the page.', '');
    } catch { setMsg($('formMsg'), "Can't read this page (try clicking the extension icon on it first).", 'bad'); }
  });

  chrome.tabs.onActivated.addListener(prefillFromTab);
  chrome.tabs.onUpdated.addListener((_id, info) => { if (info.status === 'complete') prefillFromTab(); });
}

init();
