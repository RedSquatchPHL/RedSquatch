// Pure helpers for importing provider entries exported by the GLP-1 clipper extension
// (a JSON array, a single object, or several objects pasted back to back).

export interface ImportedProvider {
  name: string;
  url: string | null;
  monthly_fee: number | null;
  dose_increase_fee: boolean | null;
  trustpilot: number | null;
  cost_per_month: number | null;
  annual_fee: boolean | null;
  annual_fee_cost: number | null;
  price_1mo: number | null;
  price_3mo: number | null;
  month_to_month: boolean | null;
  notes: string | null;
}

export interface ParseResult { entries: ImportedProvider[]; skipped: number; error: string | null }

const NOTES_MAX = 500;

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const toBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const toText = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t : null;
};

export function normalizeEntry(raw: unknown): ImportedProvider | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = toText(r.name);
  if (!name) return null;
  const price_3mo = toNum(r.price_3mo);
  let cost = toNum(r.cost_per_month);
  if (cost === null && price_3mo !== null) cost = Math.round((price_3mo / 3) * 100) / 100;
  const annual_fee = toBool(r.annual_fee);
  return {
    name: name.slice(0, 120),
    url: toText(r.url),
    monthly_fee: toNum(r.monthly_fee),
    dose_increase_fee: toBool(r.dose_increase_fee),
    trustpilot: toNum(r.trustpilot),
    cost_per_month: cost,
    annual_fee,
    annual_fee_cost: annual_fee === true ? toNum(r.annual_fee_cost) : null,
    price_1mo: toNum(r.price_1mo),
    price_3mo,
    month_to_month: toBool(r.month_to_month),
    notes: toText(r.notes),
  };
}

/** Accepts `[{..},{..}]`, `{..}`, or `{..}\n{..}` (several files pasted together). */
export function parseProviderText(text: string): ParseResult {
  const t = text.trim();
  if (!t) return { entries: [], skipped: 0, error: null };
  let data: unknown;
  try {
    data = JSON.parse(t);
  } catch {
    try {
      data = JSON.parse(`[${t.replace(/}\s*{/g, '},{')}]`);
    } catch {
      return { entries: [], skipped: 0, error: 'That is not valid JSON.' };
    }
  }
  const list = Array.isArray(data) ? data : [data];
  const entries: ImportedProvider[] = [];
  let skipped = 0;
  for (const item of list) {
    const e = normalizeEntry(item);
    if (e) entries.push(e); else skipped++;
  }
  return { entries, skipped, error: null };
}

/** The provider table has no URL column, so the link is kept at the end of the notes. */
export function notesWithUrl(e: ImportedProvider): string | null {
  const parts = [e.notes, e.url && !(e.notes ?? '').includes(e.url) ? e.url : null].filter(Boolean) as string[];
  return parts.length ? parts.join(' · ').slice(0, NOTES_MAX) : null;
}

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
