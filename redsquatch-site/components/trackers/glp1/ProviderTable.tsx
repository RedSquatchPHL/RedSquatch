'use client';

import React, { useMemo, useState } from 'react';
import { ArrowUp, ArrowDown, Pencil, Trash2, Check, X, Plus } from 'lucide-react';
import {
  useEntries, num, inputStyle, panelStyle, primaryBtn, ghostBtn,
  Field, ModuleHeader, Loading,
} from './shared';

interface ProviderRow {
  id: number; name: string;
  monthly_fee: string | number | null;
  dose_increase_fee: boolean;
  trustpilot: string | number | null;
  cost_per_month: string | number | null;
  annual_fee: boolean;
  annual_fee_cost: string | number | null;
  price_1mo: string | number | null;
  price_3mo: string | number | null;
  month_to_month: boolean;
}

interface Draft {
  name: string; monthly_fee: string; dose_increase_fee: boolean; trustpilot: string;
  cost_per_month: string; annual_fee: boolean; annual_fee_cost: string;
  price_1mo: string; price_3mo: string; month_to_month: boolean;
}

const emptyDraft: Draft = {
  name: '', monthly_fee: '', dose_increase_fee: false, trustpilot: '',
  cost_per_month: '', annual_fee: false, annual_fee_cost: '',
  price_1mo: '', price_3mo: '', month_to_month: false,
};

const show = (v: string | number | null) => (v === null || v === undefined ? '' : String(Number(v)));
const money = (v: string | number | null) => (v === null || v === undefined ? '—' : `$${Number(v).toFixed(2)}`);

export default function ProviderTable() {
  const { entries, loading, error, add, update, remove } = useEntries<ProviderRow>('/providers');
  const [asc, setAsc] = useState(true);
  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const sorted = useMemo(() => {
    const rows = [...entries].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return asc ? rows : rows.reverse();
  }, [entries, asc]);

  function startNew() { setDraft(emptyDraft); setFormError(null); setEditingId('new'); }
  function startEdit(r: ProviderRow) {
    setDraft({
      name: r.name, monthly_fee: show(r.monthly_fee), dose_increase_fee: r.dose_increase_fee,
      trustpilot: show(r.trustpilot), cost_per_month: show(r.cost_per_month),
      annual_fee: r.annual_fee, annual_fee_cost: show(r.annual_fee_cost),
      price_1mo: show(r.price_1mo), price_3mo: show(r.price_3mo), month_to_month: r.month_to_month,
    });
    setFormError(null);
    setEditingId(r.id);
  }
  function cancel() { setEditingId(null); setFormError(null); }

  async function save() {
    if (!draft.name.trim()) { setFormError('Name is required.'); return; }
    const body = {
      name: draft.name.trim(),
      monthly_fee: num(draft.monthly_fee),
      dose_increase_fee: draft.dose_increase_fee,
      trustpilot: num(draft.trustpilot),
      cost_per_month: num(draft.cost_per_month),
      annual_fee: draft.annual_fee,
      annual_fee_cost: draft.annual_fee ? num(draft.annual_fee_cost) : null,
      price_1mo: num(draft.price_1mo),
      price_3mo: num(draft.price_3mo),
      month_to_month: draft.month_to_month,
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

  if (loading) return <Loading />;

  return (
    <div className="space-y-4">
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
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--rs-accent)' }}>
              <input type="checkbox" checked={draft.month_to_month} onChange={e => set('month_to_month', e.target.checked)} />
              Offers month-to-month
            </label>
            <Field label="Trustpilot (0–5)">
              <input type="number" inputMode="decimal" min="0" max="5" step="0.1" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                value={draft.trustpilot} onChange={e => set('trustpilot', e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--rs-accent)' }}>
              <input type="checkbox" checked={draft.dose_increase_fee} onChange={e => set('dose_increase_fee', e.target.checked)} />
              Dose / rate increase fee
            </label>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--rs-accent)' }}>
              <input type="checkbox" checked={draft.annual_fee} onChange={e => set('annual_fee', e.target.checked)} />
              Annual fee
            </label>
            {draft.annual_fee && (
              <Field label="Annual fee cost ($)">
                <input type="number" inputMode="decimal" min="0" step="0.01" className="w-full rounded border px-2 py-1.5 text-sm" style={inputStyle}
                  value={draft.annual_fee_cost} onChange={e => set('annual_fee_cost', e.target.value)} />
              </Field>
            )}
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

      {editingId === null && (
        <button type="button" onClick={startNew} className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-sm font-semibold" style={primaryBtn}>
          <Plus size={14} /> Add provider
        </button>
      )}
      {editingId === null && formError && <p className="text-xs" style={{ color: 'var(--rs-warn)' }}>{formError}</p>}

      {sorted.length === 0 ? (
        <p className="text-sm opacity-60" style={{ color: 'var(--rs-accent)' }}>No providers yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg" style={panelStyle}>
          <table className="w-full" style={{ color: 'var(--rs-accent)' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.2)' }}>
                <th className={th} aria-sort={asc ? 'ascending' : 'descending'}>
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
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => (
                <tr key={r.id} style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.1)' }}>
                  <td className={`${td} font-semibold`}>{r.name}</td>
                  <td className={td}>{money(r.monthly_fee)}</td>
                  <td className={td}>{r.dose_increase_fee ? 'Yes' : 'No'}</td>
                  <td className={td}>{r.trustpilot === null ? '—' : Number(r.trustpilot).toFixed(1)}</td>
                  <td className={td}>{money(r.cost_per_month)}</td>
                  <td className={td}>{money(r.price_1mo)}</td>
                  <td className={td}>{money(r.price_3mo)}</td>
                  <td className={td}>{r.month_to_month ? 'Yes' : 'No'}</td>
                  <td className={td}>{r.annual_fee ? 'Yes' : 'No'}</td>
                  <td className={td}>{r.annual_fee ? money(r.annual_fee_cost) : '—'}</td>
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
  );
}
