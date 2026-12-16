'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Droplets, Utensils, X, Check, Search, Loader2, Flame, Package, MapPin, Apple, Trash2, Tag, Pencil } from 'lucide-react';
import {
  useEntries, glp1Fetch, num, dayKey,
  inputStyle, panelStyle, primaryBtn, ghostBtn,
  Field, ModuleHeader, Loading,
} from './shared';

interface UsdaResult { fdcId: number; description: string; serving: string | null; protein: number; fat: number; carbs: number; calories: number }

type MealCategory = 'cooked' | 'packaged' | 'restaurant' | 'whole';

const MEAL_CATEGORIES: { key: MealCategory; label: string; Icon: React.ElementType }[] = [
  { key: 'cooked', label: 'Cooked', Icon: Flame },
  { key: 'packaged', label: 'Pre-packaged', Icon: Package },
  { key: 'restaurant', label: 'Restaurant', Icon: MapPin },
  { key: 'whole', label: 'Whole food', Icon: Apple },
];

interface FoodRow {
  id: number; name: string; serving: string | null; volume_oz: string | number | null;
  protein_g: string | number; fat_g: string | number; carbs_g: string | number; calories: string | number;
  fiber_g: string | number | null; meal_category: string | null;
  has_recipe?: boolean; // a saved recipe whose ingredient list was stored, so it can be edited
  source?: 'meal_plan'; // absent or undefined = glp1_foods
}

// What GET /recipes/:foodId returns. Ingredient macros are per serving.
interface StoredRecipe {
  yield_portions: string | number;
  ingredients: { name: string; servings: number; protein_g: number; fat_g: number; carbs_g: number; calories: number; fiber_g: number | null; meal_category: string | null }[];
}

// Compound key so glp1_foods id=5 and meal_plan id=5 never collide in the picker.
const fKey = (f: FoodRow) => `${f.source === 'meal_plan' ? 'mp' : 'food'}:${f.id}`;

interface Macros { protein: number; fat: number; carbs: number; calories: number; fiber: number }

// One staged item waiting for Submit. Macros (and a drink's ounces) are already scaled
// by servings, because that is what the logs store (a logged amount, not a per-serving
// definition). A drink with macros (protein shake) is logged as two rows: ounces to
// hydration and macros to the protein log.
type Staged =
  | { kind: 'hydration'; drink: string; servings: number; ounces: number; macros: Macros | null; newDrink: { perOz: number; per: Macros } | null }
  | { kind: 'food'; name: string; servings: number; macros: Macros; mealCategory: MealCategory | null; newFood: { serving: string | null; per: Macros } | null };

const r1 = (n: number) => Math.round(n * 10) / 10;
// Stored per-serving ingredient macros keep two decimals so servings × per-serving round-trips.
const r2 = (n: number) => Math.round(n * 100) / 100;
const pad = (n: number) => String(n).padStart(2, '0');
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// Blank is "not entered"; 0 is a real answer (an apple has 0 g of protein).
function parseNonNeg(s: string): number | null {
  if (!s.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function macroLine(m: Macros): string {
  const fib = m.fiber > 0 ? ` · Fiber ${r1(m.fiber)}g` : '';
  return `${r1(m.calories)} cal · P ${r1(m.protein)}g · F ${r1(m.fat)}g · C ${r1(m.carbs)}g${fib}`;
}

const muted = { color: 'rgba(var(--rs-accent-rgb),0.6)' } as const;
// Higher-contrast variant for secondary text inside scrolling lists (small text on light bg).
const listSub = { color: 'rgba(var(--rs-accent-rgb),0.8)' } as const;

function Choice({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`flex flex-1 sm:flex-none items-center justify-center gap-2 px-4 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-md text-sm font-semibold ${active ? '' : 'border'}`}
      style={active ? primaryBtn : ghostBtn}>
      {children}
    </button>
  );
}

export default function NutritionIntakeForm({ onViewLog, onSubmit }: { onViewLog?: () => void; onSubmit?: () => void }) {
  const foods = useEntries<FoodRow>('/foods');
  const frequentDrinks = useEntries<FoodRow & { log_count: number }>('/foods/frequent');

  const [date, setDate] = useState(dayKey(new Date()));
  const [time, setTime] = useState(nowHM());

  const [kind, setKind] = useState<'hydration' | 'food' | null>(null);
  const [drink, setDrink] = useState('');
  const [ounces, setOunces] = useState('');
  const [hasMacros, setHasMacros] = useState(false);
  const [dm, setDm] = useState({ protein: '', fat: '', carbs: '', calories: '', fiber: '' });
  const [dServ, setDServ] = useState('1');
  const [saveDrink, setSaveDrink] = useState(true);
  const [pickedDrinkId, setPickedDrinkId] = useState<number | null>(null);

  const [mealCategory, setMealCategory] = useState<MealCategory | null>(null);
  const [isNew, setIsNew] = useState<boolean | null>(null);
  const [nf, setNf] = useState({ name: '', serving: '', protein: '', fat: '', carbs: '', calories: '', fiber: '' });
  const [search, setSearch] = useState('');
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [servings, setServings] = useState('1');

  const [usdaResults, setUsdaResults] = useState<UsdaResult[]>([]);
  const [usdaBusy, setUsdaBusy] = useState(false);
  const [usdaErr, setUsdaErr] = useState<string | null>(null);
  const usdaDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [taggingKey, setTaggingKey] = useState<string | null>(null);

  async function lookupUsda(term: string) {
    if (!term.trim()) { setUsdaResults([]); setUsdaErr(null); return; }
    setUsdaBusy(true); setUsdaErr(null);
    try {
      const data = await glp1Fetch<{ results: UsdaResult[] }>(`/usda-search?q=${encodeURIComponent(term)}`);
      setUsdaResults(data.results);
      if (data.results.length === 0) setUsdaErr('No USDA results — enter macros manually.');
    } catch (e) {
      setUsdaErr(e instanceof Error ? e.message : 'USDA lookup failed.');
      setUsdaResults([]);
    } finally {
      setUsdaBusy(false);
    }
  }

  function pickUsdaResult(r: UsdaResult) {
    setNf(x => ({ ...x, name: x.name || r.description, serving: r.serving ?? x.serving, protein: String(r.protein), fat: String(r.fat), carbs: String(r.carbs), calories: String(r.calories) }));
    setUsdaResults([]);
    setUsdaErr(null);
  }

  const [more, setMore] = useState(false);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneCount, setDoneCount] = useState<number | null>(null);
  const [saveMeals, setSaveMeals] = useState(true);
  // Recipe mode applies to the whole submission: every food item in it is tagged with this name.
  const [recipeOn, setRecipeOn] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  // Ingredients are entered at the amounts that went into the pot. Only eaten ÷ yield of
  // them is logged; the rest is saved (if asked) as a per-portion food for later.
  const [recipeYield, setRecipeYield] = useState('1');
  const [recipePortions, setRecipePortions] = useState('1');
  const [saveRecipe, setSaveRecipe] = useState(true);
  const [recipeNote, setRecipeNote] = useState<string | null>(null);
  // Set while a saved recipe is open for editing; sent back so a rename updates it in place.
  const [editingRecipeId, setEditingRecipeId] = useState<number | null>(null);
  const recipePanelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (editingRecipeId !== null) recipePanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [editingRecipeId]);

  // Alphabetical, case-insensitive; typing narrows the list.
  const byName = (a: FoodRow, b: FoodRow) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  // Saved items with a volume are drinks: they go in the hydration picker, not the food list.
  const sortedFoods = useMemo(() => foods.entries.filter(f => f.volume_oz === null).sort(byName), [foods.entries]);
  const sortedDrinks = useMemo(() => foods.entries.filter(f => f.volume_oz !== null).sort(byName), [foods.entries]);
  const drinkMatches = useMemo(() => {
    const q = drink.trim().toLowerCase();
    return q ? sortedDrinks.filter(d => d.name.toLowerCase().includes(q)) : sortedDrinks;
  }, [sortedDrinks, drink]);
  const pickedDrink = sortedDrinks.find(d => d.id === pickedDrinkId) ?? null;
  // With a meal category chosen, the saved-foods list only shows foods tagged with it.
  const categoryFoods = useMemo(
    () => (mealCategory ? sortedFoods.filter(f => f.meal_category === mealCategory) : sortedFoods),
    [sortedFoods, mealCategory],
  );
  // Untagged foods stay reachable under a filter (listed last): logging one tags it.
  const untaggedFoods = useMemo(
    () => (mealCategory ? sortedFoods.filter(f => !f.meal_category) : []),
    [sortedFoods, mealCategory],
  );
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = [...categoryFoods, ...untaggedFoods];
    return q ? all.filter(f => f.name.toLowerCase().includes(q)) : all;
  }, [categoryFoods, untaggedFoods, search]);
  const categoryLabel = MEAL_CATEGORIES.find(c => c.key === mealCategory)?.label ?? null;

  const picked = sortedFoods.find(f => fKey(f) === pickedKey) ?? null;

  // The item currently on the form, or null while it is incomplete.
  const current: Staged | null = useMemo(() => {
    if (kind === 'hydration') {
      const oz = num(ounces);
      if (!drink.trim() || !oz || oz <= 0) return null;
      if (!hasMacros) return { kind: 'hydration', drink: drink.trim(), servings: 1, ounces: oz, macros: null, newDrink: null };
      const per = { protein: parseNonNeg(dm.protein), fat: parseNonNeg(dm.fat), carbs: parseNonNeg(dm.carbs), calories: parseNonNeg(dm.calories), fiber: parseNonNeg(dm.fiber) ?? 0 };
      const sv = num(dServ);
      if (!sv || sv <= 0 || per.protein === null || per.fat === null || per.carbs === null || per.calories === null) return null;
      const full = per as Macros;
      return {
        kind: 'hydration', drink: drink.trim(), servings: sv, ounces: oz * sv, macros: scale(full, sv),
        newDrink: saveDrink && !pickedDrink ? { perOz: oz, per: full } : null,
      };
    }
    if (kind === 'food') {
      const sv = num(servings);
      if (!sv || sv <= 0) return null;
      if (isNew === false) {
        if (!picked) return null;
        const per = { protein: num(picked.protein_g) ?? 0, fat: num(picked.fat_g) ?? 0, carbs: num(picked.carbs_g) ?? 0, calories: num(picked.calories) ?? 0, fiber: num(picked.fiber_g) ?? 0 };
        return { kind: 'food', name: picked.name, servings: sv, macros: scale(per, sv), mealCategory, newFood: null };
      }
      if (isNew === true) {
        const per = { protein: parseNonNeg(nf.protein), fat: parseNonNeg(nf.fat), carbs: parseNonNeg(nf.carbs), calories: parseNonNeg(nf.calories), fiber: parseNonNeg(nf.fiber) ?? 0 };
        if (!nf.name.trim() || per.protein === null || per.fat === null || per.carbs === null || per.calories === null) return null;
        const full = per as Macros;
        return { kind: 'food', name: nf.name.trim(), servings: sv, macros: scale(full, sv), mealCategory, newFood: { serving: nf.serving.trim() || null, per: full } };
      }
    }
    return null;
  }, [kind, drink, ounces, hasMacros, dm, dServ, saveDrink, pickedDrink, isNew, nf, picked, servings, mealCategory, pickedKey]);

  function scale(m: Macros, sv: number): Macros {
    return { protein: m.protein * sv, fat: m.fat * sv, carbs: m.carbs * sv, calories: m.calories * sv, fiber: m.fiber * sv };
  }

  // keepFood: between recipe components, stay on Food with the same category so each
  // ingredient takes two taps instead of four.
  function resetItem(keepFood = false) {
    const stayOnFood = keepFood && kind === 'food';
    setKind(stayOnFood ? 'food' : null); setDrink(''); setOunces('');
    setHasMacros(false); setDm({ protein: '', fat: '', carbs: '', calories: '', fiber: '' }); setDServ('1'); setSaveDrink(true); setPickedDrinkId(null);
    if (!stayOnFood) setMealCategory(null);
    setIsNew(null); setNf({ name: '', serving: '', protein: '', fat: '', carbs: '', calories: '', fiber: '' });
    setSearch(''); setPickedKey(null); setServings('1');
    setUsdaResults([]); setUsdaErr(null); setDeletingKey(null); setTaggingKey(null);
  }

  async function tagFood(f: FoodRow, category: string | null) {
    try {
      // PUT replaces every column and the API validates numbers strictly, so send the
      // whole row with NUMERIC strings coerced back to numbers.
      await foods.update(f.id, {
        name: f.name, serving: f.serving, volume_oz: num(f.volume_oz),
        protein_g: num(f.protein_g) ?? 0, fat_g: num(f.fat_g) ?? 0, carbs_g: num(f.carbs_g) ?? 0,
        calories: num(f.calories) ?? 0, fiber_g: num(f.fiber_g),
        meal_category: category,
      });
      setTaggingKey(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not update category.');
    }
  }

  async function deleteFood(f: FoodRow) {
    try {
      await foods.remove(f.id);
      if (pickedKey === fKey(f)) setPickedKey(null);
      if (pickedDrinkId === f.id) setPickedDrinkId(null);
      setDeletingKey(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not delete the item.');
    }
  }

  // Reopen a saved recipe: its ingredients go back into the staged list at the amounts they
  // were saved with. "Portions I ate" starts at 0 so saving only updates the recipe and logs
  // nothing; raise it to log a portion at the same time.
  async function editRecipe(f: FoodRow) {
    if (staged.length > 0 || recipeOn) { setErr('Finish or clear the current submission before editing a recipe.'); return; }
    setErr(null); setDoneCount(null); setRecipeNote(null);
    try {
      const rec = await glp1Fetch<StoredRecipe>(`/recipes/${f.id}`);
      setStaged(rec.ingredients.map(g => {
        const cat = MEAL_CATEGORIES.some(c => c.key === g.meal_category) ? (g.meal_category as MealCategory) : null;
        return {
          kind: 'food' as const, name: g.name, servings: g.servings, mealCategory: cat, newFood: null,
          macros: scale({ protein: g.protein_g, fat: g.fat_g, carbs: g.carbs_g, calories: g.calories, fiber: g.fiber_g ?? 0 }, g.servings),
        };
      }));
      resetItem(true);
      setRecipeName(f.name);
      setRecipeYield(String(num(rec.yield_portions) ?? 1));
      setRecipePortions('0');
      setSaveRecipe(true);
      setMore(false);
      setRecipeOn(true);
      setEditingRecipeId(f.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not open the recipe.');
    }
  }

  const yieldN = Number(recipeYield);
  const portionsN = recipePortions.trim() === '' ? NaN : Number(recipePortions);
  const yieldOk = Number.isFinite(yieldN) && yieldN > 0 && yieldN <= 500;
  const portionsOk = Number.isFinite(portionsN) && portionsN >= 0 && portionsN <= 500;
  const recipeProblem: string | null = !recipeOn ? null
    : !recipeName.trim() ? 'Name the recipe to continue.'
    : !yieldOk ? 'Enter how many portions the batch makes.'
    : !portionsOk ? 'Enter the portions you ate (0 or more).'
    : portionsN === 0 && !saveRecipe ? 'Logging 0 portions only makes sense when saving the recipe.'
    : null;
  // Share of the batch that goes in today's log; the log scales every ingredient by this.
  const recipeFactor = recipeOn && yieldOk && portionsOk ? portionsN / yieldN : 1;
  const canSubmit = !busy && !recipeProblem && (more ? current !== null : current !== null || staged.length > 0);

  function stageCurrent(): Staged[] {
    return current ? [...staged, current] : staged;
  }

  function onPrimary() {
    setErr(null);
    setDoneCount(null);
    setRecipeNote(null);
    if (more) { if (current) { setStaged(stageCurrent()); resetItem(recipeOn); } return; }
    submit(stageCurrent());
  }

  async function submit(items: Staged[]) {
    const [y, m, d] = date.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    if (!y || Number.isNaN(hh)) { setErr('Pick a date and time.'); return; }
    const at = new Date(y, m - 1, d, hh, mm).toISOString();

    setBusy(true);
    try {
      // One request, one transaction: nothing reaches the log unless every item does.
      // save_food is only sent when saveMeals is on — the intake is always logged regardless.
      const k = recipeOn ? recipeFactor : 1;
      // Eating none of the batch (meal prep): log no food, only save the recipe.
      const logItems = recipeOn && k === 0 ? items.filter(it => it.kind === 'hydration') : items;
      const foodItems = items.filter((s): s is Extract<Staged, { kind: 'food' }> => s.kind === 'food');
      const batch = foodItems.reduce<Macros>((t, s) => ({
        protein: t.protein + s.macros.protein, fat: t.fat + s.macros.fat, carbs: t.carbs + s.macros.carbs,
        calories: t.calories + s.macros.calories, fiber: t.fiber + s.macros.fiber,
      }), { protein: 0, fat: 0, carbs: 0, calories: 0, fiber: 0 });
      const recipeToSave = recipeOn && saveRecipe && foodItems.length > 0 ? {
        name: recipeName.trim(),
        serving: yieldN === 1 ? '1 portion' : `1 of ${r1(yieldN)} portions`,
        protein_g: r1(batch.protein / yieldN), fat_g: r1(batch.fat / yieldN), carbs_g: r1(batch.carbs / yieldN),
        calories: r1(batch.calories / yieldN), fiber_g: r1(batch.fiber / yieldN),
        meal_category: foodItems[0].mealCategory ?? 'cooked',
        // Kept so the recipe can be reopened: per-serving macros plus the servings that went in.
        id: editingRecipeId,
        yield_portions: r1(yieldN),
        ingredients: foodItems.map(s => ({
          name: s.name, servings: s.servings,
          protein_g: r2(s.macros.protein / s.servings), fat_g: r2(s.macros.fat / s.servings), carbs_g: r2(s.macros.carbs / s.servings),
          calories: r2(s.macros.calories / s.servings), fiber_g: r2(s.macros.fiber / s.servings),
          meal_category: s.mealCategory ?? null,
        })),
      } : null;
      const res = await glp1Fetch<{ saved: number; recipe: 'created' | 'updated' | 'name_taken' | null }>('/intake', { method: 'POST', body: JSON.stringify({
        logged_at: at,
        save_recipe: recipeToSave,
        items: logItems.map(it => it.kind === 'hydration'
          ? {
              kind: 'hydration', ounces: r1(it.ounces),
              drink_name: it.servings === 1 ? it.drink : `${it.drink} ×${it.servings}`,
              macros: it.macros && { grams: r1(it.macros.protein), fat_g: r1(it.macros.fat), carbs_g: r1(it.macros.carbs), calories: r1(it.macros.calories), fiber_g: r1(it.macros.fiber) },
              save_drink: it.newDrink && { name: it.drink, volume_oz: it.newDrink.perOz, protein_g: it.newDrink.per.protein, fat_g: it.newDrink.per.fat, carbs_g: it.newDrink.per.carbs, calories: it.newDrink.per.calories, fiber_g: it.newDrink.per.fiber },
            }
          : {
              kind: 'food', name: it.name,
              grams: r1(it.macros.protein * k), fat_g: r1(it.macros.fat * k), carbs_g: r1(it.macros.carbs * k), calories: r1(it.macros.calories * k), fiber_g: r1(it.macros.fiber * k),
              food_name: it.servings === 1 ? it.name : `${it.name} ×${it.servings}`,
              meal_category: it.mealCategory ?? null,
              recipe_name: recipeOn ? recipeName.trim() : null,
              save_food: (saveMeals && it.newFood) ? { serving: it.newFood.serving, protein_g: it.newFood.per.protein, fat_g: it.newFood.per.fat, carbs_g: it.newFood.per.carbs, calories: it.newFood.per.calories, fiber_g: it.newFood.per.fiber, meal_category: it.mealCategory ?? null } : null,
            }),
      }) });
      foods.reload();
      frequentDrinks.reload();
      onSubmit?.();
      setStaged([]);
      resetItem();
      setMore(false);
      setRecipeOn(false); setRecipeName(''); setRecipeYield('1'); setRecipePortions('1'); setSaveRecipe(true); setEditingRecipeId(null);
      setTime(nowHM());
      setDoneCount(logItems.length);
      if (res.recipe) {
        const nm = recipeToSave?.name ?? 'recipe';
        setRecipeNote(res.recipe === 'created' ? `Saved "${nm}" as a recipe. Pick it from your saved foods to log a portion, or tap the pencil to edit it.`
          : res.recipe === 'updated' ? `Updated your saved recipe "${nm}".`
          : `A saved food named "${nm}" already exists, so the recipe was not saved. Rename it and log again to save.`);
      }
    } catch (e) {
      // Nothing was saved; keep everything on screen so the user can retry.
      setErr(`${e instanceof Error ? e.message : 'Failed.'} Nothing was logged — your items are still here.`);
    } finally {
      setBusy(false);
    }
  }

  async function quickLog(d: FoodRow) {
    const oz = num(d.volume_oz);
    if (!oz || oz <= 0) return;
    const p = num(d.protein_g) ?? 0;
    const f = num(d.fat_g) ?? 0;
    const c = num(d.carbs_g) ?? 0;
    const cal = num(d.calories) ?? 0;
    const fib = num(d.fiber_g) ?? 0;
    const hasMacroData = p > 0 || f > 0 || c > 0 || cal > 0;
    setBusy(true); setErr(null); setDoneCount(null);
    try {
      await glp1Fetch('/intake', { method: 'POST', body: JSON.stringify({
        logged_at: new Date().toISOString(),
        items: [{ kind: 'hydration', ounces: r1(oz), drink_name: d.name, macros: hasMacroData ? { grams: r1(p), fat_g: r1(f), carbs_g: r1(c), calories: r1(cal), fiber_g: r1(fib) } : null, save_drink: null }],
      }) });
      setDoneCount(1);
      frequentDrinks.reload();
      onSubmit?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Quick log failed.');
    } finally {
      setBusy(false);
    }
  }

  if (foods.loading) return <Loading />;

  const itemLabel = (s: Staged) => s.kind === 'hydration'
    ? `${r1(s.ounces)} oz ${s.drink}${s.servings !== 1 ? ` ×${s.servings}` : ''}${s.macros ? ` — ${macroLine(s.macros)}` : ''}`
    : `${s.name}${s.servings !== 1 ? ` ×${s.servings}` : ''} — ${macroLine(s.macros)}`;

  return (
    <div style={{ color: 'var(--rs-accent)' }}>
      <ModuleHeader title="Nutrition Intake" blurb="Log what you drank or ate. Entries show up under Day & Trends." error={foods.error} />

      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3 mb-4 sm:max-w-sm">
        <Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
        <Field label="Time"><input type="time" value={time} onChange={e => setTime(e.target.value)} className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
      </div>

      <div className="rounded-md p-3 sm:p-4 mb-4" style={panelStyle}>
        {recipeOn && (
          <div ref={recipePanelRef} className="mb-4 grid grid-cols-2 gap-3 sm:max-w-lg">
            {editingRecipeId !== null && (
              <p className="col-span-2 text-xs font-semibold" style={{ color: 'var(--rs-accent)' }}>
                Editing a saved recipe. Its ingredients are listed under “Ready to submit”: remove one to change it, or tick “Add more items?” to add another. Portions I ate starts at 0, so saving only updates the recipe.
              </p>
            )}
            <div className="col-span-2">
              <Field label="Recipe name">
                <input value={recipeName} onChange={e => setRecipeName(e.target.value)} maxLength={120} placeholder="Pot roast"
                  className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} />
              </Field>
            </div>
            <Field label="Batch makes (portions)">
              <input value={recipeYield} onChange={e => setRecipeYield(e.target.value)} inputMode="decimal"
                className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} />
            </Field>
            <Field label="Portions I ate">
              <input value={recipePortions} onChange={e => setRecipePortions(e.target.value)} inputMode="decimal"
                className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} />
            </Field>
            <label className="col-span-2 flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0">
              <input type="checkbox" checked={saveRecipe} onChange={e => setSaveRecipe(e.target.checked)} />
              Save as a reusable recipe <span className="text-xs" style={muted}>(per-portion macros; saving again updates it)</span>
            </label>
            <p className="col-span-2 text-xs" style={muted}>
              {recipeProblem ? `${recipeProblem} ` : ''}Enter each ingredient at the amount that went into the pot. Only {r1(recipeFactor * 100)}% of it is logged today.
            </p>
          </div>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div>
            <div className="text-xs mb-2" style={muted}>Hydration or food?</div>
            <div className="flex gap-2">
              <Choice active={kind === 'hydration'} onClick={() => setKind('hydration')}><Droplets size={14} /> Hydration</Choice>
              <Choice active={kind === 'food'} onClick={() => setKind('food')}><Utensils size={14} /> Food</Choice>
            </div>
          </div>

          {frequentDrinks.entries.length > 0 && (
            <div className="sm:flex-shrink-0 sm:text-right">
              <div className="text-xs mb-1.5" style={muted}>Quick Log</div>
              <div className="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 sm:justify-end sm:max-w-xs">
                {frequentDrinks.entries.map(d => (
                  <button key={d.id} type="button" disabled={busy}
                    onClick={() => quickLog(d)}
                    className="w-full sm:w-auto text-left sm:text-center px-2.5 py-2 sm:py-1.5 rounded-md sm:rounded-full text-xs font-semibold border disabled:opacity-40"
                    style={ghostBtn}>
                    <Droplets size={10} className="inline mr-1 align-middle" />
                    {d.name} · {num(d.volume_oz)} oz
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {kind === 'hydration' && (
          <div className="mt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:max-w-lg">
              <Field label="What did you drink?"><input value={drink} onChange={e => { setDrink(e.target.value); if (pickedDrink && e.target.value !== pickedDrink.name) setPickedDrinkId(null); }} placeholder="Water, protein shake…" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
              <Field label="How much? (oz)"><input value={ounces} onChange={e => setOunces(e.target.value)} inputMode="decimal" placeholder="12" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
            </div>

            {drinkMatches.length > 0 && (
              <div className="flex flex-wrap gap-2 my-3" aria-label="Saved drinks">
                {drinkMatches.map(d => (
                  deletingKey === fKey(d) ? (
                    <div key={fKey(d)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs border" style={ghostBtn}>
                      <span className="whitespace-nowrap" style={muted}>{d.name}?</span>
                      <button type="button" onClick={() => deleteFood(d)}
                        className="font-semibold px-1.5 py-0.5 rounded"
                        style={{ background: 'var(--rs-bad)', color: '#fff' }}>Del</button>
                      <button type="button" onClick={() => setDeletingKey(null)}
                        className="font-semibold opacity-60">Keep</button>
                    </div>
                  ) : (
                    <div key={fKey(d)} className={`flex items-center rounded-full text-xs font-semibold overflow-hidden ${pickedDrinkId === d.id ? '' : 'border'}`}
                      style={pickedDrinkId === d.id ? primaryBtn : ghostBtn}>
                      <button type="button" aria-pressed={pickedDrinkId === d.id}
                        onClick={() => {
                          setPickedDrinkId(d.id); setDrink(d.name); setOunces(String(num(d.volume_oz) ?? ''));
                          setHasMacros(true);
                          setDm({ protein: String(num(d.protein_g) ?? 0), fat: String(num(d.fat_g) ?? 0), carbs: String(num(d.carbs_g) ?? 0), calories: String(num(d.calories) ?? 0), fiber: String(num(d.fiber_g) ?? 0) });
                        }}
                        className="pl-3 pr-2 py-2 min-h-[36px]">
                        {d.name} · {num(d.volume_oz)} oz
                      </button>
                      <button type="button" aria-label={`Delete ${d.name}`}
                        onClick={() => { setDeletingKey(fKey(d)); setPickedDrinkId(null); }}
                        className="pr-2.5 py-2 min-h-[36px] opacity-40 hover:opacity-100 transition-opacity">
                        <X size={11} />
                      </button>
                    </div>
                  )
                ))}
              </div>
            )}

            <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0 mt-1">
              <input type="checkbox" checked={hasMacros} onChange={e => setHasMacros(e.target.checked)} />
              Has macros <span className="text-xs" style={muted}>(protein shake, milk…)</span>
            </label>

            {hasMacros && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
                {([['protein', 'Protein (g)'], ['fat', 'Fat (g)'], ['carbs', 'Carbs (g)'], ['calories', 'Calories'], ['fiber', 'Fiber (g)']] as const).map(([k, label]) => (
                  <Field key={k} label={label}><input value={dm[k]} onChange={e => setDm(x => ({ ...x, [k]: e.target.value }))} inputMode="decimal" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
                ))}
                <Field label="Servings"><input value={dServ} onChange={e => setDServ(e.target.value)} inputMode="decimal" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
                {!pickedDrink && (
                  <label className="col-span-2 flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0">
                    <input type="checkbox" checked={saveDrink} onChange={e => setSaveDrink(e.target.checked)} /> Save to my drinks
                  </label>
                )}
                <p className="col-span-2 md:col-span-4 text-xs" style={muted}>Ounces and macros are per serving. The ounces count toward your water goal and the macros go in the food log.</p>
                {current?.kind === 'hydration' && current.macros && (
                  <p className="col-span-2 md:col-span-4 text-xs" style={muted}>This entry: <strong style={{ color: 'var(--rs-accent)' }}>{r1(current.ounces)} oz · {macroLine(current.macros)}</strong></p>
                )}
              </div>
            )}
          </div>
        )}

        {kind === 'food' && (
          <div className="mt-4">
            <div className="text-xs mb-2" style={muted}>Meal category</div>
            <div className="flex gap-2 flex-wrap mb-4">
              {MEAL_CATEGORIES.map(({ key, label, Icon }) => (
                <Choice key={key} active={mealCategory === key} onClick={() => setMealCategory(mealCategory === key ? null : key)}>
                  <Icon size={14} /> {label}
                </Choice>
              ))}
            </div>
            <div className="text-xs mb-2" style={muted}>Is this a new food?</div>
            <div className="flex gap-2">
              <Choice active={isNew === true} onClick={() => setIsNew(true)}>Yes</Choice>
              <Choice active={isNew === false} onClick={() => { setIsNew(false); foods.reload(); }}>No</Choice>
            </div>

            {isNew === true && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
                <div className="col-span-2 md:col-span-3">
                  <Field label="Name">
                    <div className="flex gap-2">
                      <input value={nf.name} onChange={e => setNf(x => ({ ...x, name: e.target.value }))} placeholder="Greek yogurt" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} />
                      <button type="button" disabled={usdaBusy || !nf.name.trim()} onClick={() => {
                        if (usdaDebounce.current) clearTimeout(usdaDebounce.current);
                        lookupUsda(nf.name.trim());
                      }}
                        title="Look up macros from USDA database"
                        className="flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded border whitespace-nowrap disabled:opacity-40"
                        style={ghostBtn}>
                        {usdaBusy ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                        USDA
                      </button>
                    </div>
                  </Field>
                </div>
                <Field label="Serving (optional)"><input value={nf.serving} onChange={e => setNf(x => ({ ...x, serving: e.target.value }))} placeholder="1 cup" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>

                {(usdaResults.length > 0 || usdaErr) && (
                  <div className="col-span-2 md:col-span-4">
                    {usdaErr && <p className="text-xs mb-1" style={{ color: 'rgba(var(--rs-accent-rgb),0.6)' }}>{usdaErr}</p>}
                    {usdaResults.length > 0 && (
                      <ul className="max-h-52 overflow-y-auto rounded-md" style={{ border: '1px solid rgba(var(--rs-edge-rgb),0.3)' }}>
                        {usdaResults.map(r => (
                          <li key={r.fdcId}>
                            <button type="button" onClick={() => pickUsdaResult(r)}
                              className="w-full flex flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-[rgba(var(--rs-accent-rgb),0.08)]"
                              style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.18)', color: 'var(--rs-accent)' }}>
                              <span className="font-semibold truncate">{r.description}</span>
                              <span className="text-xs" style={listSub}>
                                {r.serving ? `per ${r.serving} · ` : ''}{r.calories} cal · P {r.protein}g · F {r.fat}g · C {r.carbs}g
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {([['protein', 'Protein (g)'], ['fat', 'Fat (g)'], ['carbs', 'Carbs (g)'], ['calories', 'Calories'], ['fiber', 'Fiber (g)']] as const).map(([k, label]) => (
                  <Field key={k} label={label}><input value={nf[k]} onChange={e => setNf(x => ({ ...x, [k]: e.target.value }))} inputMode="decimal" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field>
                ))}
                <p className="col-span-2 md:col-span-4 text-xs" style={muted}>Macros are per serving. This food is saved to your list for next time.</p>
              </div>
            )}

            {isNew === false && (
              <div className="mt-4">
                {sortedFoods.length === 0 ? (
                  <p className="text-xs" style={muted}>No saved foods yet — choose “Yes” to add your first.</p>
                ) : (
                  <>
                    <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Type to narrow the list…" aria-label="Search saved foods"
                      className="w-full sm:max-w-sm border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded mb-2" style={inputStyle} />
                    {categoryLabel && (
                      <p className="text-xs mb-2" style={muted}>
                        Showing {categoryLabel} foods ({categoryFoods.length}){untaggedFoods.length > 0 ? `, then ${untaggedFoods.length} untagged` : ''}. Tap {categoryLabel} again to see all {sortedFoods.length}.
                      </p>
                    )}
                    <ul className="max-h-56 sm:max-h-48 overflow-y-auto rounded-md" style={{ border: '1px solid rgba(var(--rs-edge-rgb),0.3)' }}>
                      {matches.length === 0 && (
                        <li className="px-3 py-2 text-xs" style={muted}>
                          {categoryLabel && categoryFoods.length === 0 && untaggedFoods.length === 0 ? `No saved ${categoryLabel} foods yet.` : 'No match.'}
                        </li>
                      )}
                      {matches.map(f => (
                        <li key={fKey(f)}>
                          {deletingKey === fKey(f) ? (
                            <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.18)' }}>
                              <span className="flex-1 text-xs truncate" style={muted}>Delete {f.name}?</span>
                              <button type="button" onClick={() => deleteFood(f)} className="px-2.5 py-1 rounded text-xs font-semibold shrink-0" style={{ background: 'var(--rs-bad)', color: '#fff' }}>Delete</button>
                              <button type="button" onClick={() => setDeletingKey(null)} className="px-2.5 py-1 rounded text-xs font-semibold border shrink-0" style={ghostBtn}>Keep</button>
                            </div>
                          ) : taggingKey === fKey(f) ? (
                            <div className="px-3 py-2.5" style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.18)', background: 'rgba(var(--rs-accent-rgb),0.04)' }}>
                              <div className="text-xs mb-2 truncate" style={muted}>Category for {f.name}</div>
                              <div className="flex flex-wrap gap-1.5">
                                {MEAL_CATEGORIES.map(({ key, label, Icon }) => (
                                  <button key={key} type="button" onClick={() => tagFood(f, key)}
                                    className="flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold border"
                                    style={f.meal_category === key
                                      ? { background: 'var(--rs-accent)', color: 'var(--rs-btn-ink)', borderColor: 'var(--rs-accent)' }
                                      : ghostBtn}>
                                    <Icon size={12} /> {label}
                                  </button>
                                ))}
                                {f.meal_category && (
                                  <button type="button" onClick={() => tagFood(f, null)}
                                    className="px-2.5 py-1.5 rounded text-xs font-semibold border"
                                    style={{ ...ghostBtn, opacity: 0.6 }}>
                                    Clear
                                  </button>
                                )}
                                <button type="button" onClick={() => setTaggingKey(null)}
                                  className="px-2.5 py-1.5 rounded text-xs font-semibold border"
                                  style={ghostBtn}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center" style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.18)' }}>
                              <button type="button" onClick={() => { setPickedKey(fKey(f)); if (f.meal_category) setMealCategory(f.meal_category as MealCategory); }} aria-pressed={pickedKey === fKey(f)}
                                className="flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2.5 sm:py-1.5 text-left text-sm min-w-0"
                                style={{ background: pickedKey === fKey(f) ? 'rgba(var(--rs-accent-rgb),0.15)' : 'transparent' }}>
                                {pickedKey === fKey(f) && <Check size={12} />}
                                <span className="font-semibold" style={{ color: 'var(--rs-accent)' }}>{f.name}</span>
                                {f.source === 'meal_plan' && (
                                  <span className="text-[9px] font-semibold px-1 py-0.5 rounded uppercase tracking-wider"
                                    style={{ background: 'rgba(var(--rs-accent-rgb),0.12)', color: 'rgba(var(--rs-accent-rgb),0.7)' }}>
                                    planner
                                  </span>
                                )}
                                {f.meal_category ? (
                                  (() => {
                                    const cat = MEAL_CATEGORIES.find(c => c.key === f.meal_category);
                                    if (!cat) return null;
                                    const { Icon } = cat;
                                    return (
                                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded"
                                        style={{ color: 'var(--rs-accent)', background: 'rgba(var(--rs-accent-rgb),0.1)' }}>
                                        <Icon size={9} /> {cat.label}
                                      </span>
                                    );
                                  })()
                                ) : categoryLabel ? (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded border border-dashed" style={listSub}>
                                    untagged
                                  </span>
                                ) : null}
                                {f.serving && <span className="text-xs" style={listSub}>({f.serving})</span>}
                                <span className="w-full sm:w-auto sm:ml-auto text-xs" style={listSub}>
                                  {macroLine({ protein: num(f.protein_g) ?? 0, fat: num(f.fat_g) ?? 0, carbs: num(f.carbs_g) ?? 0, calories: num(f.calories) ?? 0, fiber: num(f.fiber_g) ?? 0 })}
                                </span>
                              </button>
                              {f.source !== 'meal_plan' && (
                                <>
                                  {f.has_recipe && (
                                    <button type="button" aria-label={`Edit recipe ${f.name}`} title="Edit recipe ingredients"
                                      onClick={() => editRecipe(f)}
                                      className="p-2 rounded shrink-0 opacity-40 hover:opacity-100 transition-opacity">
                                      <Pencil size={13} />
                                    </button>
                                  )}
                                  <button type="button" aria-label={`Tag ${f.name}`}
                                    onClick={() => { setTaggingKey(fKey(f)); setDeletingKey(null); setPickedKey(null); }}
                                    className="p-2 rounded shrink-0 opacity-40 hover:opacity-100 transition-opacity">
                                    <Tag size={13} />
                                  </button>
                                  <button type="button" aria-label={`Delete ${f.name}`}
                                    onClick={() => { setDeletingKey(fKey(f)); setTaggingKey(null); setPickedKey(null); }}
                                    className="p-2 mr-1 rounded shrink-0 opacity-40 hover:opacity-100 transition-opacity">
                                    <Trash2 size={13} />
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {isNew !== null && (isNew === true || picked) && (
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <div className="w-full min-[420px]:w-28"><Field label="Servings"><input value={servings} onChange={e => setServings(e.target.value)} inputMode="decimal" className="w-full border px-2 py-2 text-base sm:py-1.5 sm:text-sm rounded" style={inputStyle} /></Field></div>
                {current?.kind === 'food' && <div className="text-xs pb-2" style={muted}>This entry: <strong style={{ color: 'var(--rs-accent)' }}>{macroLine(current.macros)}</strong></div>}
              </div>
            )}
          </div>
        )}
      </div>

      {staged.length > 0 && (
        <div className="rounded-md p-3 mb-4" style={panelStyle}>
          <div className="text-xs font-semibold uppercase tracking-wide mb-1" style={muted}>
            Ready to submit ({staged.length}){recipeOn && recipeName.trim() ? ` · Recipe: ${recipeName.trim()}` : ''}
          </div>
          {recipeOn && staged.some(s => s.kind === 'food') && (() => {
            const tot = staged.reduce<Macros>((t, s) => s.kind === 'food'
              ? { protein: t.protein + s.macros.protein, fat: t.fat + s.macros.fat, carbs: t.carbs + s.macros.carbs, calories: t.calories + s.macros.calories, fiber: t.fiber + s.macros.fiber }
              : t, { protein: 0, fat: 0, carbs: 0, calories: 0, fiber: 0 });
            const per = yieldOk ? { protein: tot.protein / yieldN, fat: tot.fat / yieldN, carbs: tot.carbs / yieldN, calories: tot.calories / yieldN, fiber: tot.fiber / yieldN } : null;
            return (
              <div className="text-xs mb-2" style={muted}>
                <div>Whole batch: <strong style={{ color: 'var(--rs-accent)' }}>{macroLine(tot)}</strong></div>
                {per && yieldN !== 1 && <div>Per portion: <strong style={{ color: 'var(--rs-accent)' }}>{macroLine(per)}</strong></div>}
              </div>
            );
          })()}
          <ul>
            {staged.map((s, i) => (
              <li key={i} className="flex items-center gap-2 text-sm py-1" style={{ borderBottom: '1px solid rgba(var(--rs-edge-rgb),0.1)' }}>
                {s.kind === 'hydration' ? <Droplets size={13} style={{ color: 'var(--rs-info)' }} /> : <Utensils size={13} />}
                <span>{itemLabel(s)}</span>
                <button type="button" aria-label="Remove item" className="ml-auto" onClick={() => setStaged(staged.filter((_, j) => j !== i))}><X size={14} /></button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="sticky bottom-0 -mx-4 -mb-4 px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 justify-between sm:static sm:m-0 sm:p-0 sm:justify-start bg-[var(--rs-well-solid)] border-t border-[rgba(var(--rs-edge-rgb),0.2)] sm:bg-transparent sm:border-0">
        <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0">
          <input type="checkbox" checked={saveMeals} onChange={e => setSaveMeals(e.target.checked)} />
          Save to meal list
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0">
          <input type="checkbox" checked={more} onChange={e => setMore(e.target.checked)} />
          Add more items?
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0">
          <input type="checkbox" checked={recipeOn} onChange={e => { setRecipeOn(e.target.checked); if (e.target.checked) setMore(true); else setEditingRecipeId(null); }} />
          Part of a recipe?
        </label>
        <button type="button" disabled={!canSubmit} onClick={onPrimary}
          className="flex-1 sm:flex-none px-4 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-md text-sm font-semibold disabled:opacity-40" style={primaryBtn}>
          {busy ? 'Saving…' : more ? 'Add item & continue' : recipeOn && saveRecipe && portionsN === 0 ? 'Save recipe' : staged.length > 0 ? `Submit ${staged.length + (current ? 1 : 0)} items` : 'Submit'}
        </button>
      </div>

      {err && <p className="text-xs mt-3 text-[color:var(--rs-bad)]">{err}</p>}
      {recipeNote && <p className="text-sm mt-3" style={{ color: 'var(--rs-ok)' }}>{recipeNote}</p>}
      {doneCount !== null && doneCount > 0 && (
        <p className="text-sm mt-3" style={{ color: 'var(--rs-ok)' }}>
          {`Logged ${doneCount} ${doneCount === 1 ? 'item' : 'items'}.`}{' '}
          {onViewLog && <button type="button" onClick={onViewLog} className="underline" style={{ color: 'var(--rs-accent)' }}>View Day & Trends</button>}
        </p>
      )}
    </div>
  );
}
