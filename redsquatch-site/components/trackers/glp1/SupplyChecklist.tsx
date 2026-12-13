'use client';

import React, { useEffect, useState } from 'react';
import { ExternalLink, ChevronDown, ChevronRight } from 'lucide-react';
import { panelStyle } from './shared';

// Supplies for drawing up and injecting from a vial (vs. a pre-filled pen / autoinjector).
const ITEMS: { key: string; label: string; hint?: string }[] = [
  { key: 'syringes', label: 'Insulin syringes', hint: 'U-100, 0.3–1 mL, 29–31G, ~6–8 mm — match the size to your dose' },
  { key: 'alcohol', label: 'Alcohol prep pads', hint: 'vial stopper + injection site' },
  { key: 'gauze', label: 'Gauze pads / cotton balls' },
  { key: 'bandages', label: 'Bandages' },
  { key: 'sharps', label: 'Sharps container', hint: 'or a hard plastic bottle with a screw lid' },
  { key: 'gloves', label: 'Nitrile gloves', hint: 'optional' },
  { key: 'bac', label: 'Bacteriostatic water + draw-up needles', hint: 'only if your vial is powder, not pre-mixed' },
  { key: 'aid', label: 'Syringe injection aid', hint: 'optional — shields the needle if you dislike seeing it' },
  { key: 'cooler', label: 'Fridge storage + travel cooler', hint: 'vials are kept refrigerated' },
  { key: 'labels', label: 'Labels + marker', hint: 'date opened / beyond-use date' },
];

const SOURCES: { name: string; url: string; note: string }[] = [
  { name: 'Amazon', url: 'https://www.amazon.com', note: 'widest range, bulk boxes' },
  { name: 'Walmart', url: 'https://www.walmart.com', note: 'store pickup, cheap store-brand syringes' },
  { name: 'CVS', url: 'https://www.cvs.com', note: 'in-store pharmacy counter' },
  { name: 'Walgreens', url: 'https://www.walgreens.com', note: 'in-store pharmacy counter' },
  { name: 'Your telehealth provider', url: '', note: 'some kits include syringes and pads — check first' },
];

const STORAGE_KEY = 'rs-glp1-supplies';

export default function SupplyChecklist() {
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [openSupplies, setOpenSupplies] = useState(false);
  const [openSources, setOpenSources] = useState(false);

  useEffect(() => {
    try { setDone(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')); } catch { /* ignore bad data */ }
  }, []);

  function toggle(key: string) {
    setDone(prev => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next;
    });
  }

  const have = ITEMS.filter(i => done[i.key]).length;

  return (
    <aside className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start" aria-label="Vial supplies">
      <div className="rounded-lg p-4 space-y-3" style={panelStyle}>
        <button type="button" onClick={() => setOpenSupplies(o => !o)} aria-expanded={openSupplies}
          className="w-full flex items-center justify-between" style={{ color: 'var(--rs-accent)' }}>
          <span className="flex items-center gap-1 text-sm font-semibold">
            {openSupplies ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Vial supplies
          </span>
          <span className="text-[11px] font-mono opacity-60">{have}/{ITEMS.length}</span>
        </button>
        {openSupplies && <ul className="space-y-2">
          {ITEMS.map(i => (
            <li key={i.key}>
              <label className="flex items-start gap-2 text-sm cursor-pointer" style={{ color: 'var(--rs-accent)' }}>
                <input type="checkbox" className="mt-1" checked={!!done[i.key]} onChange={() => toggle(i.key)} />
                <span className={done[i.key] ? 'line-through opacity-50' : ''}>
                  {i.label}
                  {i.hint && <span className="block text-[11px] opacity-60">{i.hint}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>}
      </div>

      <div className="rounded-lg p-4 space-y-2" style={panelStyle}>
        <button type="button" onClick={() => setOpenSources(o => !o)} aria-expanded={openSources}
          className="w-full flex items-center gap-1 text-sm font-semibold" style={{ color: 'var(--rs-accent)' }}>
          {openSources ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Where to get them
        </button>
        {openSources && <ul className="space-y-1.5">
          {SOURCES.map(s => (
            <li key={s.name} className="text-sm" style={{ color: 'var(--rs-accent)' }}>
              {s.url ? (
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
                  {s.name} <ExternalLink size={11} />
                </a>
              ) : <span>{s.name}</span>}
              <span className="block text-[11px] opacity-60">{s.note}</span>
            </li>
          ))}
        </ul>}
      </div>
    </aside>
  );
}
