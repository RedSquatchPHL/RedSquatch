'use client';

import React, { useMemo, useState } from 'react';
import { ArrowUp, ArrowDown, Pencil, Trash2, Check, X, Plus, Upload } from 'lucide-react';
import {
  useEntries, glp1Fetch, num, inputStyle, panelStyle, primaryBtn, ghostBtn,
  Field, ModuleHeader, Loading,
} from './shared';
import SupplyChecklist from './SupplyChecklist';
import ProviderImport from './ProviderImport';

export interface ProviderRow {
  id: number; name: string;
  monthly_fee: string | number | null;
  dose_increase_fee: boolean | null;
  trustpilot: string | number | null;
  cost_per_month: string | number | null;
  annual_fee: boolean | null;
  annual_fee_cost: string | number | null;
  price_1mo: string | number | null;
  price_3mo: string | number | null;
  month_to_month: boolean | null;
  notes: string | null;
  url: string | null;
}

// Yes / No / unknown, edited through a select.
type Tri = '' | 'yes' | 'no';
const toTri = (v: boolean | null): Tri => (v === null || v === undefined ? '' : v ? 'yes' : 'no');
const fromTri = (v: Tri): boolean | null => (v === '' ? null : v === 'yes');
const triLabel = (v: boolean | null) => (v === null || v === undefined ? '—' : v ? 'Yes' : 'No');

interface Draft {
  name: string; monthly_fee: string; dose_increase_fee: Tri; trustpilot: string;
  cost_per_month: string; annual_fee: Tri; annual_fee_cost: string;
  price_1mo: string; price_3mo: string; month_to_month: Tri; notes: string; url: string;
}

const emptyDraft: Draft = {
  name: '', monthly_fee: '', dose_increase_fee: '', trustpilot: '',
  cost_per_month: '', annual_fee: '', annual_fee_cost: '',
  price_1mo: '', price_3mo: '', month_to_month: '', notes: '', url: '',
};

const show = (v: string | number | null) => (v === null || v === undefined ? '' : String(Number(v)));
const money = (v: string | number | null) => (v === null || v === undefined ? '—' : `$${Number(v).toFixed(2)}`);

/** Only http(s) links are rendered as links; anything else is shown as plain text. */
function safeUrl(v: string | null): URL | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}
const domain = (u: URL) => u.hostname.replace(/^www\./, '');
/** Accepts "example.com" in the form by adding https://. */
const normalizeUrl = (v: string): string | null => {
  const t = v.trim();
  if (!t) return null;
  return /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
};

export default function ProviderTable() {
  const { entries, loading, error, add, update, remove, reload } = useEntries<ProviderRow>('/providers');
  const [asc, setAsc] = useState(true);
  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const sorted = useMemo(() => {
    const rows = [...entries].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return asc ? rows : rows.reverse();
  }, [entries, asc]);

  function startNew() { setDraft(emptyDraft); setFormError(null); setEditingId('new'); }
  function startEdit(r: ProviderRow) {
    setDraft({
      name: r.name, monthly_fee: show(r.monthly_fee), dose_increase_fee: toTri(r.dose_increase_fee),
      trustpilot: show(r.trustpilot), cost_per_month: show(r.cost_per_month),
      annual_fee: toTri(r.annual_fee), annual_fee_cost: show(r.annual_fee_cost),
      price_1mo: show(r.price_1mo), price_3mo: show(r.price_3mo), month_to_month: toTri(r.month_to_month),
      notes: r.notes ?? '', url: r.url ?? '',
    });
    setFormError(null);
    setEditingId(r.id);
  }
  async function seed() {
    setBusy(true); setFormError(null);
    try {
      await glp1Fetch('/providers/seed', { method: 'POST', body: JSON.stringify({}) });
      await reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not load the starter list.');
    } finally {
      setBusy(false);
    }
  }
  function cancel() { setEditingId(null); setFormError(null); }

  async function save() {
    if (!draft.name.trim()) { setFormError('Name is required.'); return; }
    const url = normalizeUrl(draft.url);
    if (url && !safeUrl(url)) { setFormError('URL must be a web address (http or https).'); return; }
    const body = {
      name: draft.name.trim(),
      monthly_fee: num(draft.monthly_fee),
      dose_increase_fee: fromTri(draft.dose_increase_fee),
      trustpilot: num(draft.trustpilot),
      cost_per_month: num(draft.cost_per_month),
      annual_fee: fromTri(draft.annual_fee),
      annual_fee_cost: draft.annual_fee === 'yes' ? num(draft.annual_fee_cost) : null,
      price_1mo: num(draft.price_1mo),
      price_3mo: num(draft.price_3mo),
      month_to_month: fromTri(draft.month_to_month),
      notes: draft.notes.trim() || null,
      url,
    };
    setBusy(true); setFormError(null);
    try {
      if (editingId === 'new') await add(body);
      else if (editingId !== null) await update(editingId, body);
      setEditingId(null);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  async function del(r: ProviderRow) {
    if (!window.confirm(`Delete ${r.name}?`)) return;
    try { await remove(r.id); } catch (e) { setFormError(e instanceof Error ? e.message : 'Could not delete.'); }
  }

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft(d => ({ ...d, [k]: v }));
  const th = 'px-2 py-2 text-left text-[11px] font-mono uppercase tracking-wider whitespace-nowrap';
  const td = 'px-2 py-2 text-sm whitespace-nowrap';
  // Frozen name column: needs a (near-)solid background so scrolled cells don't show through.
  const stickyCell: React.CSSProperties = {
    background: 'var(--rs-well-solid)',
    boxShadow: '1px 0 0 rgba(var(--rs-edge-rgb),0.25)',
  };

  if (loading) return <Loading />;

  return (
    <div className="space-y-4">
    <div className="min-w-0 w-full space-y-4">
      <ModuleHeader title="GLP-1 Providers" blurb="Compare fees, pricing, and reviews across providers." error={error} />

      {editingId !== null && (
        <div className="rounded-lg p-4 space-y-3" style={panelStyle}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Name">
              <input className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle} value={draft.name} maxLength={120}
                onChange={e => set('name', e.target.value)} autoFocus />
            </Field>
            <Field label="Monthly fee ($)">
              <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.monthly_fee} onChange={e => set('monthly_fee', e.target.value)} />
            </Field>
            <Field label="Cost per month ($)">
              <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.cost_per_month} onChange={e => set('cost_per_month', e.target.value)} />
            </Field>
            <Field label="1-month price ($)">
              <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.price_1mo} onChange={e => set('price_1mo', e.target.value)} />
            </Field>
            <Field label="3-month price ($)">
              <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.price_3mo} onChange={e => set('price_3mo', e.target.value)} />
            </Field>
            <Field label="Offers month-to-month">
              <select className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle} value={draft.month_to_month}
                onChange={e => set('month_to_month', e.target.value as Tri)}>
                <option value="">Unknown</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
            <Field label="Trustpilot (0–5)">
              <input type="number" inputMode="decimal" min="0" max="5" step="0.1" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.trustpilot} onChange={e => set('trustpilot', e.target.value)} />
            </Field>
            <Field label="Dose / rate increase fee">
              <select className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle} value={draft.dose_increase_fee}
                onChange={e => set('dose_increase_fee', e.target.value as Tri)}>
                <option value="">Unknown</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
            <Field label="Annual fee">
              <select className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle} value={draft.annual_fee}
                onChange={e => set('annual_fee', e.target.value as Tri)}>
                <option value="">Unknown</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
            {draft.annual_fee === 'yes' && (
              <Field label="Annual fee cost ($)">
                <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                  value={draft.annual_fee_cost} onChange={e => set('annual_fee_cost', e.target.value)} />
              </Field>
            )}
            <div className="sm:col-span-2">
              <Field label="URL">
                <input type="url" inputMode="url" maxLength={500} placeholder="https://" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                  value={draft.url} onChange={e => set('url', e.target.value)} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Notes">
                <textarea rows={2} maxLength={500} className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                  value={draft.notes} onChange={e => set('notes', e.target.value)} />
              </Field>
            </div>
          </div>
          {formError && <p className="text-xs" style={{ color: 'var(--rs-warn)' }}>{formError}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={save} disabled={busy} className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-sm font-semibold disabled:opacity-50" style={primaryBtn}>
              <Check size={14} /> {editingId === 'new' ? 'Add' : 'Save'}
            </button>
            <button type="button" onClick={cancel} className="inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm" style={ghostBtn}>
              <X size={14} /> Cancel
            </button>
          </div>
        </div>
      )}

      {editingId === null && !importing && (
        <div className="flex gap-2">
          <button type="button" onClick={startNew} className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-sm font-semibold" style={primaryBtn}>
            <Plus size={14} /> Add provider
          </button>
          <button type="button" onClick={() => setImporting(true)} className="inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm" style={ghostBtn}>
            <Upload size={14} /> Import
          </button>
        </div>
      )}
      {importing && editingId === null && (
        <ProviderImport existing={entries} onDone={reload} onClose={() => setImporting(false)} />
      )}
      {editingId === null && formError && <p className="text-xs" style={{ color: 'var(--rs-warn)' }}>{formError}</p>}

      {sorted.length === 0 ? (
        <div className="space-y-2">
          <p className="text-sm opacity-60" style={{ color: 'var(--rs-accent)' }}>No providers yet.</p>
          {editingId === null && (
            <button type="button" onClick={seed} disabled={busy} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50" style={ghostBtn}>
              Load starter list (PA-eligible, from r/tirzepatidecompound)
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg" style={panelStyle}>
          <table className="w-full" style={{ color: 'var(--rs-accent)' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.2)' }}>
                <th className={`${th} sticky left-0 z-10`} style={stickyCell} aria-sort={asc ? 'ascending' : 'descending'}>
                  <button type="button" onClick={() => setAsc(a => !a)} className="inline-flex items-center gap-1 uppercase tracking-wider font-mono">
                    Name {asc ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                  </button>
                </th>
                <th className={th}>Monthly fee</th>
                <th className={th}>Dose increase fee</th>
                <th className={th}>Trustpilot</th>
                <th className={th}>Cost / month</th>
                <th className={th}>1-mo price</th>
                <th className={th}>3-mo price</th>
                <th className={th}>Month-to-month</th>
                <th className={th}>Annual fee</th>
                <th className={th}>Annual cost</th>
                <th className={th}>URL</th>
                <th className={th}>Notes</th>
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => (
                <tr key={r.id} style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.1)' }}>
                  <td className={`${td} font-semibold sticky left-0 z-10`} style={stickyCell}>{r.name}</td>
                  <td className={td}>{money(r.monthly_fee)}</td>
                  <td className={td}>{triLabel(r.dose_increase_fee)}</td>
                  <td className={td}>{r.trustpilot === null ? '—' : Number(r.trustpilot).toFixed(1)}</td>
                  <td className={td}>{money(r.cost_per_month)}</td>
                  <td className={td}>{r.price_1mo === null || r.price_1mo === undefined
                    ? <X size={14} aria-label="No 1-month price" role="img" style={{ color: 'var(--rs-bad, #dc2626)' }} />
                    : money(r.price_1mo)}</td>
                  <td className={td}>{money(r.price_3mo)}</td>
                  <td className={td}>{triLabel(r.month_to_month)}</td>
                  <td className={td}>{triLabel(r.annual_fee)}</td>
                  <td className={td}>{r.annual_fee ? money(r.annual_fee_cost) : '—'}</td>
                  <td className={td}><UrlCell value={r.url} /></td>
                  <td className={`${td} max-w-[16rem] truncate`} title={r.notes ?? undefined}>{r.notes || '—'}</td>
                  <td className={`${td} text-right`}>
                    <button type="button" aria-label={`Edit ${r.name}`} onClick={() => startEdit(r)} className="p-1 opacity-70 hover:opacity-100"><Pencil size={14} /></button>
                    <button type="button" aria-label={`Delete ${r.name}`} onClick={() => del(r)} className="p-1 opacity-70 hover:opacity-100"><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
    <SupplyChecklist />
    </div>
  );
}

function UrlCell({ value }: { value: string | null }) {
  const u = safeUrl(value);
  if (!u) return <>{value || '—'}</>;
  return (
    <a href={u.href} target="_blank" rel="noopener noreferrer" title={u.href} className="underline underline-offset-2 hover:opacity-80">
      {domain(u)}
    </a>
  );
}
