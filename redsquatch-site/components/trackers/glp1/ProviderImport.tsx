'use client';

import React, { useMemo, useState } from 'react';
import { Upload, X, Check } from 'lucide-react';
import { glp1Fetch, panelStyle, inputStyle, primaryBtn, ghostBtn } from './shared';
import { parseProviderText, sameName, type ImportedProvider } from './providerImport';
import type { ProviderRow } from './ProviderTable';

interface Row { key: number; data: ImportedProvider; existing: ProviderRow | null; include: boolean }

const n = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const price = (v: number | null) => (v === null ? '—' : `$${v}`);

// Body for POST/PUT. For an existing row, only non-empty imported values overwrite.
function buildBody(d: ImportedProvider, ex: ProviderRow | null) {
  const pick = <T,>(imp: T | null, old: T | null): T | null => (imp !== null ? imp : old);
  const annualFee = pick(d.annual_fee, ex?.annual_fee ?? null);
  return {
    name: d.name,
    monthly_fee: pick(d.monthly_fee, n(ex?.monthly_fee)),
    dose_increase_fee: pick(d.dose_increase_fee, ex?.dose_increase_fee ?? null),
    trustpilot: pick(d.trustpilot, n(ex?.trustpilot)),
    cost_per_month: pick(d.cost_per_month, n(ex?.cost_per_month)),
    annual_fee: annualFee,
    annual_fee_cost: annualFee === true ? pick(d.annual_fee_cost, n(ex?.annual_fee_cost)) : null,
    price_1mo: pick(d.price_1mo, n(ex?.price_1mo)),
    price_3mo: pick(d.price_3mo, n(ex?.price_3mo)),
    month_to_month: pick(d.month_to_month, ex?.month_to_month ?? null),
    notes: pick(d.notes, ex?.notes ?? null),
    url: pick(d.url, ex?.url ?? null),
  };
}

export default function ProviderImport({ existing, onDone, onClose }: {
  existing: ProviderRow[]; onDone: () => Promise<void> | void; onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function parse(src: string) {
    setText(src);
    const res = parseProviderText(src);
    if (res.error) { setRows([]); setInfo(res.error); return; }
    setRows(res.entries.map((data, i) => {
      const ex = existing.find(e => sameName(e.name, data.name)) ?? null;
      return { key: i, data, existing: ex, include: !ex };   // existing rows are opt-in
    }));
    setInfo(res.entries.length || res.skipped
      ? `${res.entries.length} found${res.skipped ? `, ${res.skipped} skipped (no name)` : ''}.` : null);
  }

  async function onFiles(files: FileList | null) {
    if (!files || !files.length) return;
    const parts = await Promise.all(Array.from(files).map(f => f.text()));
    parse(parts.join('\n'));
  }

  const chosen = useMemo(() => rows.filter(r => r.include), [rows]);

  async function run() {
    if (!chosen.length) return;
    setBusy(true); setInfo(null);
    let added = 0, updated = 0;
    try {
      for (const r of chosen) {
        const body = buildBody(r.data, r.existing);
        if (r.existing) { await glp1Fetch(`/providers/${r.existing.id}`, { method: 'PUT', body: JSON.stringify(body) }); updated++; }
        else { await glp1Fetch('/providers', { method: 'POST', body: JSON.stringify(body) }); added++; }
      }
      await onDone();
      onClose();
    } catch (e) {
      await onDone();   // some rows may have landed
      setInfo(`${added + updated} imported, then it stopped: ${e instanceof Error ? e.message : 'request failed'}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg p-4 space-y-3" style={panelStyle}>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--rs-accent)' }}>Import from clipper</h3>
        <button type="button" aria-label="Close import" onClick={onClose} className="p-1 opacity-70 hover:opacity-100" style={{ color: 'var(--rs-accent)' }}><X size={14} /></button>
      </div>
      <p className="text-[11px] opacity-60" style={{ color: 'var(--rs-accent)' }}>
        Paste the clipper&apos;s JSON export (or the contents of the JSON files from Drive), or choose the files.
        URLs go in the URL column.
      </p>
      <textarea rows={5} className="w-full rounded border px-2 py-1.5 text-xs font-mono" style={inputStyle} value={text}
        placeholder='[{"name":"JoinRift","price_3mo":299, ...}]' onChange={e => parse(e.target.value)} />
      <label className="inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm cursor-pointer" style={ghostBtn}>
        <Upload size={14} /> Choose JSON files
        <input type="file" accept=".json,application/json" multiple className="sr-only" onChange={e => { onFiles(e.target.files); e.target.value = ''; }} />
      </label>
      {info && <p className="text-xs" style={{ color: 'var(--rs-accent)' }}>{info}</p>}

      {rows.length > 0 && (
        <ul className="space-y-1">
          {rows.map(r => (
            <li key={r.key}>
              <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--rs-accent)' }}>
                <input type="checkbox" checked={r.include} onChange={() => setRows(rs => rs.map(x => x.key === r.key ? { ...x, include: !x.include } : x))} />
                <span className="font-semibold">{r.data.name}</span>
                <span className="text-[11px] opacity-60">1mo {price(r.data.price_1mo)} · 3mo {price(r.data.price_3mo)}</span>
                <span className="text-[10px] font-mono rounded border px-1.5" style={{ borderColor: 'rgba(var(--rs-edge-rgb),0.3)' }}>
                  {r.existing ? 'in table — update' : 'new'}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <div className="flex gap-2">
        <button type="button" onClick={run} disabled={busy || !chosen.length}
          className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-sm font-semibold disabled:opacity-50" style={primaryBtn}>
          <Check size={14} /> Import {chosen.length || ''}
        </button>
        <button type="button" onClick={onClose} className="rounded border px-3 py-1.5 text-sm" style={ghostBtn}>Cancel</button>
      </div>
    </div>
  );
}
