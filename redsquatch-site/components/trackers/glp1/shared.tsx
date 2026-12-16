'use client';

import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, Lock, RefreshCw, Unlock } from 'lucide-react';
import { API } from '@/lib/api';

const BASE = `${API}/api/client/glp1`;

export async function glp1Fetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'include',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  if (!res.ok) {
    let msg = 'Request failed — check your connection.';
    try {
      const data = await res.json();
      if (typeof data?.error === 'string') msg = data.error;
    } catch {
      // non-JSON body — keep the generic message
    }
    throw new Error(msg);
  }
  return res.json();
}

// ── Soft refresh ─────────────────────────────────────────────────────────────
// Every data hook below re-fetches when this event fires, so a refresh updates the lists
// in place without reloading the page or touching anything typed into a form. The manual
// button and the optional timer both go through refreshGlp1Data().

const REFRESH_EVENT = 'glp1:refresh';
const AUTO_KEY = 'glp1.autoRefreshSec';
export const AUTO_REFRESH_CHOICES: { sec: number; label: string }[] = [
  { sec: 0, label: 'Auto: off' }, { sec: 30, label: 'Every 30 s' }, { sec: 60, label: 'Every minute' }, { sec: 300, label: 'Every 5 min' },
];

export function refreshGlp1Data() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(REFRESH_EVENT));
}

// The auto-refresh choice is shared by every mounted header and remembered across visits.
// One timer serves all of them, and it only runs while at least one header is on screen.
let autoSec = 0;
let autoLoaded = false;
let autoTimer: ReturnType<typeof setInterval> | null = null;
let autoVisibility: (() => void) | null = null;
const autoListeners = new Set<() => void>();

function readAutoSec(): number {
  if (!autoLoaded && typeof window !== 'undefined') {
    autoLoaded = true;
    try {
      const saved = Number(window.localStorage.getItem(AUTO_KEY));
      autoSec = AUTO_REFRESH_CHOICES.some(c => c.sec === saved) ? saved : 0;
    } catch { /* storage blocked: stay off */ }
  }
  return autoSec;
}

function syncAutoRefresh() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (autoVisibility) { document.removeEventListener('visibilitychange', autoVisibility); autoVisibility = null; }
  const sec = readAutoSec();
  if (autoListeners.size === 0 || sec === 0) return;
  // Skip ticks while the tab is hidden, and catch up as soon as it is shown again.
  autoTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshGlp1Data(); }, sec * 1000);
  autoVisibility = () => { if (document.visibilityState === 'visible') refreshGlp1Data(); };
  document.addEventListener('visibilitychange', autoVisibility);
}

function subscribeAuto(cb: () => void) {
  autoListeners.add(cb);
  syncAutoRefresh();
  return () => { autoListeners.delete(cb); syncAutoRefresh(); };
}

function setAutoRefresh(sec: number) {
  autoSec = sec;
  autoLoaded = true;
  try { window.localStorage.setItem(AUTO_KEY, String(sec)); } catch { /* not remembered */ }
  autoListeners.forEach(cb => cb());
  syncAutoRefresh();
}

// Itemised log hook: loads `{ entries }` from `path` and exposes add/update/remove
// that keep local state in sync with the server's response.
export function useEntries<T extends { id: number }>(path: string) {
  const [entries, setEntries] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await glp1Fetch<{ entries: T[] }>(path);
      setEntries(data.entries);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load entries.');
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    window.addEventListener(REFRESH_EVENT, reload);
    return () => window.removeEventListener(REFRESH_EVENT, reload);
  }, [reload]);

  async function add(body: Record<string, unknown>) {
    await glp1Fetch<T>(path, { method: 'POST', body: JSON.stringify(body) });
    await reload();
  }

  async function update(id: number, body: Record<string, unknown>) {
    await glp1Fetch<T>(`${path}/${id}`, { method: 'PUT', body: JSON.stringify(body) });
    await reload();
  }

  async function remove(id: number) {
    await glp1Fetch<{ success: boolean }>(`${path}/${id}`, { method: 'DELETE' });
    setEntries(prev => prev.filter(e => e.id !== id));
  }

  return { entries, loading, error, add, update, remove, reload };
}

export interface Profile {
  height_in: number | null;
  target_weight_lb: number | null;
  hydration_goal_oz: number;
  protein_goal_g: number | null;
}

// Postgres NUMERIC comes back from node-pg as a string; normalise to number|null.
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function useProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    const load = (keepOnError: boolean) => glp1Fetch<Record<string, unknown>>('/profile')
      .then(p => setProfile({
        height_in: num(p.height_in),
        target_weight_lb: num(p.target_weight_lb),
        hydration_goal_oz: num(p.hydration_goal_oz) ?? 64,
        protein_goal_g: num(p.protein_goal_g),
      }))
      // First load falls back to defaults; a failed refresh keeps what is already shown.
      .catch(() => { if (!keepOnError) setProfile({ height_in: null, target_weight_lb: null, hydration_goal_oz: 64, protein_goal_g: null }); });
    load(false);
    const onRefresh = () => { load(true); };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, []);

  async function save(next: Profile) {
    const saved = await glp1Fetch<Record<string, unknown>>('/profile', { method: 'PUT', body: JSON.stringify(next) });
    setProfile({
      height_in: num(saved.height_in),
      target_weight_lb: num(saved.target_weight_lb),
      hydration_goal_oz: num(saved.hydration_goal_oz) ?? 64,
      protein_goal_g: num(saved.protein_goal_g),
    });
  }

  return { profile, save };
}

// ── Dates ────────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

// Value for <input type="datetime-local"> in the viewer's local time.
export function toLocalInput(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

// Calendar-day key (YYYY-MM-DD) in the viewer's local time.
export function dayKey(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

export function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function fmtShort(t: number | string): string {
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ── Styling (same copper vocabulary as BloodPressureTracker) ─────────────────

export const inputStyle: React.CSSProperties = {
  borderColor: 'rgba(var(--rs-edge-rgb),0.3)',
  color: 'var(--rs-accent)',
  background: 'transparent',
};

export const panelStyle: React.CSSProperties = {
  background: 'var(--rs-well)',
  border: '1px solid rgba(var(--rs-edge-rgb),0.2)',
};

export const primaryBtn: React.CSSProperties = { background: 'var(--rs-btn)', color: 'var(--rs-btn-ink)' };

export const ghostBtn: React.CSSProperties = {
  borderColor: 'rgba(var(--rs-edge-rgb),0.3)',
  color: 'var(--rs-accent)',
};

export const axisStyle = { fill: 'rgba(var(--rs-accent-rgb),0.5)', fontSize: 11 };
export const gridStyle = { stroke: 'rgba(var(--rs-edge-rgb),0.1)' };

export const tooltipBox: React.CSSProperties = {
  backgroundColor: 'var(--rs-well-solid)',
  border: '1px solid rgba(var(--rs-edge-rgb),0.3)',
  borderRadius: 6,
  color: 'var(--rs-accent)',
  fontSize: 12,
  padding: '8px 12px',
};

// ── Chart range toggle (shared by Weight & BMI and Blood Pressure) ────────────

export type RangeKey = 'all' | '365' | '180' | '90' | '30';

export const RANGES: { key: RangeKey; label: string; days: number | null }[] = [
  { key: 'all', label: 'All Time', days: null },
  { key: '365', label: '1 Year', days: 365 },
  { key: '180', label: '180 Days', days: 180 },
  { key: '90', label: '90 Days', days: 90 },
  { key: '30', label: '30 Days', days: 30 },
];

/** Earliest timestamp (ms) included in the range, or null for All Time. */
export function rangeCutoff(range: RangeKey): number | null {
  const days = RANGES.find(r => r.key === range)?.days;
  return days ? Date.now() - days * 86400000 : null;
}

export function RangeToggle({ value, onChange }: { value: RangeKey; onChange: (r: RangeKey) => void }) {
  return (
    <div role="group" aria-label="Chart range" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {RANGES.map(r => {
        const active = r.key === value;
        return (
          <button
            key={r.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(r.key)}
            style={{
              padding: '4px 10px', borderRadius: 6, fontSize: 11, fontWeight: 600, border: '1px solid', cursor: 'pointer',
              background: active ? 'var(--rs-btn)' : 'transparent',
              borderColor: active ? 'var(--rs-btn)' : 'rgba(var(--rs-edge-rgb),0.3)',
              color: active ? 'var(--rs-btn-ink)' : 'var(--rs-accent)',
            }}
          >{r.label}</button>
        );
      })}
    </div>
  );
}

/** Segmented tab switch for modules that combine two views in one modal. */
export function TabSwitch<K extends string>({ tabs, value, onChange }: { tabs: { key: K; label: string }[]; value: K; onChange: (k: K) => void }) {
  return (
    <div role="tablist" className="flex gap-1 mb-4 p-1 rounded-lg w-fit" style={{ background: 'var(--rs-well)' }}>
      {tabs.map(t => {
        const active = t.key === value;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.key)}
            className="px-4 py-1.5 rounded-md text-xs font-semibold"
            style={active ? { background: 'var(--rs-btn)', color: 'var(--rs-btn-ink)' } : { color: 'var(--rs-accent)' }}
          >{t.label}</button>
        );
      })}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs mb-1" style={{ color: 'rgba(var(--rs-accent-rgb),0.7)' }}>{label}</label>
      {children}
    </div>
  );
}

export function Stat({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="rounded-md p-3" style={panelStyle}>
      <div className="text-[11px] uppercase tracking-wide" style={{ color: 'rgba(var(--rs-accent-rgb),0.6)' }}>{label}</div>
      <div className="text-xl font-bold mt-0.5" style={{ color: color ?? 'var(--rs-accent)' }}>{value}</div>
      {sub && <div className="text-[11px] mt-0.5" style={{ color: 'rgba(var(--rs-accent-rgb),0.55)' }}>{sub}</div>}
    </div>
  );
}

// Manual refresh plus the optional timer. Both re-fetch in place; nothing on screen resets.
// Rendered by AppletModal's floating slot (bottom-left, outside the panel), so it carries
// its own backing: over the blurred page it needs more than a ghost button.
export function RefreshControl() {
  const sec = useSyncExternalStore(subscribeAuto, readAutoSec, () => 0);
  const [spinning, setSpinning] = useState(false);
  function refreshNow() {
    refreshGlp1Data();
    setSpinning(true);
    setTimeout(() => setSpinning(false), 700);
  }
  return (
    <div className="flex items-center gap-1.5 rounded-xl p-1.5"
      style={{
        border: '1px solid rgba(var(--rs-accent-rgb),0.4)',
        background: 'color-mix(in srgb, var(--stone-0) 96%, black)',
        boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
      }}>
      <button type="button" onClick={refreshNow} aria-label="Refresh data" title="Refresh data"
        className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded border" style={ghostBtn}>
        <RefreshCw size={14} className={spinning ? 'animate-spin' : ''} />
      </button>
      <select value={sec} onChange={e => setAutoRefresh(Number(e.target.value))} aria-label="Auto-refresh interval"
        className="border px-1.5 py-2 min-h-[36px] text-xs rounded" style={inputStyle}>
        {AUTO_REFRESH_CHOICES.map(c => <option key={c.sec} value={c.sec}>{c.label}</option>)}
      </select>
    </div>
  );
}

export function ModuleHeader({ title, blurb, error }: { title: string; blurb: string; error?: string | null }) {
  return (
    <div className="mb-3">
      <h2 className="text-xl font-bold" style={{ color: 'var(--rs-accent)', textShadow: '0 0 16px rgba(var(--rs-edge-rgb),0.3)' }}>{title}</h2>
      <p className="text-xs mt-1" style={{ color: 'rgba(var(--rs-accent-rgb),0.6)' }}>{blurb}</p>
      {error && <p className="text-xs mt-1 text-[color:var(--rs-bad)]">{error}</p>}
    </div>
  );
}

export function Loading() {
  return <div className="py-12 text-center" style={{ color: 'var(--rs-accent)' }}>Loading…</div>;
}

// ── Lock / grouped history (same behaviour as BloodPressureTracker) ───────────

export function LockToggle({ locked, onToggle, noun }: { locked: boolean; onToggle: () => void; noun: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={locked ? `Unlock to edit or delete ${noun}` : 'Lock editing'}
      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold border"
      style={{
        borderColor: locked ? 'rgba(var(--rs-edge-rgb),0.3)' : 'color-mix(in srgb, var(--rs-ok) 50%, transparent)',
        color: locked ? 'var(--rs-accent)' : 'var(--rs-ok)',
      }}
    >
      {locked ? <Lock size={14} /> : <Unlock size={14} />}
      {locked ? 'Locked' : 'Unlocked'}
    </button>
  );
}

const monthKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

// Weeks start on Sunday, matching the BP tracker.
const weekKeyOf = (d: Date) => {
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
  return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
};

interface Group<T> { key: string; label: string; weeks: { key: string; label: string; rows: T[] }[] }

function groupRows<T>(rows: T[], getTime: (r: T) => number): Group<T>[] {
  const months = new Map<string, Map<string, T[]>>();
  for (const r of rows) {
    const d = new Date(getTime(r));
    const m = monthKeyOf(d);
    const w = weekKeyOf(d);
    if (!months.has(m)) months.set(m, new Map());
    const weeks = months.get(m)!;
    if (!weeks.has(w)) weeks.set(w, []);
    weeks.get(w)!.push(r);
  }
  return Array.from(months.entries()).map(([m, weeks]) => {
    const [y, mo] = m.split('-').map(Number);
    return {
      key: m,
      label: new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
      weeks: Array.from(weeks.entries()).map(([w, rs]) => {
        const [wy, wm, wd] = w.split('-').map(Number);
        return {
          key: w,
          label: `Week of ${new Date(wy, wm - 1, wd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`,
          rows: rs,
        };
      }),
    };
  });
}

// <tbody> contents: collapsible Month → Week headers with the caller's rows inside.
// `rows` must already be newest-first. Only the newest month starts expanded.
// `reveal` re-expands the month/week holding an entry that was just saved, so a
// backfilled entry in an older (collapsed) month doesn't appear to vanish.
export function GroupedRows<T>({
  rows, getTime, colSpan, noun, renderRow, reveal,
}: {
  rows: T[];
  getTime: (r: T) => number;
  colSpan: number;
  noun: string;
  renderRow: (r: T) => React.ReactNode;
  reveal?: { t: number; nonce: number } | null;
}) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => groupRows(rows, getTime), [rows]);
  const [collapsedMonths, setCollapsedMonths] = useState<Set<string>>(() => new Set(groups.slice(1).map(g => g.key)));
  const [collapsedWeeks, setCollapsedWeeks] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!reveal) return;
    const d = new Date(reveal.t);
    const drop = (key: string) => (prev: Set<string>) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    };
    setCollapsedMonths(drop(monthKeyOf(d)));
    setCollapsedWeeks(drop(weekKeyOf(d)));
  }, [reveal]);

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    setter(next);
  };

  return (
    <>
      {groups.map(month => {
        const mCollapsed = collapsedMonths.has(month.key);
        const count = month.weeks.reduce((n, w) => n + w.rows.length, 0);
        return (
          <Fragment key={month.key}>
            <tr style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.15)' }}>
              <td colSpan={colSpan} className="px-3 py-1.5">
                <button type="button" onClick={() => toggle(collapsedMonths, setCollapsedMonths, month.key)}
                  className="flex items-center gap-1.5 w-full text-left font-semibold text-sm" style={{ color: 'var(--rs-accent)' }}>
                  {mCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  {month.label}
                  <span className="text-xs font-normal" style={{ color: 'rgba(var(--rs-accent-rgb),0.5)' }}>({count} {noun}{count === 1 ? '' : 's'})</span>
                </button>
              </td>
            </tr>
            {!mCollapsed && month.weeks.map(week => {
              const wCollapsed = collapsedWeeks.has(week.key);
              return (
                <Fragment key={week.key}>
                  <tr style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.08)' }}>
                    <td colSpan={colSpan} className="pl-8 pr-3 py-1">
                      <button type="button" onClick={() => toggle(collapsedWeeks, setCollapsedWeeks, week.key)}
                        className="flex items-center gap-1.5 w-full text-left text-xs" style={{ color: 'rgba(var(--rs-accent-rgb),0.75)' }}>
                        {wCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                        {week.label}
                        <span style={{ color: 'rgba(var(--rs-accent-rgb),0.45)' }}>({week.rows.length})</span>
                      </button>
                    </td>
                  </tr>
                  {!wCollapsed && week.rows.map(renderRow)}
                </Fragment>
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}
