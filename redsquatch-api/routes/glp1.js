'use strict';

// Personal GLP-1 health log: weight, hydration, protein/food, and injections, plus a
// small profile (height/target/goals). Ported from a self-hosted glp1-tracker
// instance, keeping only the parts in daily use. Drug-level estimates, BMI, and
// site rotation are all derived client-side from these rows (lib/glp1.ts), so the
// API stores facts and does no math.
//
// Units: weight in pounds, hydration in fluid ounces, protein in grams, height in
// inches, dose in mg.

const VALID_SITES = [
  'abdomen_ul', 'abdomen_um', 'abdomen_ur',
  'abdomen_ml', 'abdomen_mr',
  'abdomen_ll', 'abdomen_lm', 'abdomen_lr',
  'flank_l', 'flank_r', 'arm_l', 'arm_r', 'thigh_l', 'thigh_r',
];
const VALID_MEDICATIONS = ['tirzepatide', 'semaglutide', 'liraglutide', 'retatrutide'];

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS glp1_profile (
    client_id          INTEGER PRIMARY KEY REFERENCES client_users(id) ON DELETE CASCADE,
    height_in          NUMERIC(5,2),
    target_weight_lb   NUMERIC(6,2),
    hydration_goal_oz  NUMERIC(6,1) NOT NULL DEFAULT 64,
    protein_goal_g     NUMERIC(6,1),
    updated_at         TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS glp1_weight_entries (
    id          SERIAL PRIMARY KEY,
    client_id   INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    measured_at TIMESTAMP NOT NULL,
    weight_lb   NUMERIC(6,2) NOT NULL,
    notes       TEXT,
    created_at  TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_weight_client_at ON glp1_weight_entries(client_id, measured_at)`,
  `CREATE TABLE IF NOT EXISTS glp1_hydration_entries (
    id         SERIAL PRIMARY KEY,
    client_id  INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    logged_at  TIMESTAMP NOT NULL,
    ounces     NUMERIC(6,1) NOT NULL,
    notes      TEXT,
    created_at TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_hydration_client_at ON glp1_hydration_entries(client_id, logged_at)`,
  `CREATE TABLE IF NOT EXISTS glp1_protein_entries (
    id         SERIAL PRIMARY KEY,
    client_id  INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    logged_at  TIMESTAMP NOT NULL,
    grams      NUMERIC(6,1) NOT NULL,
    notes      TEXT,
    created_at TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_protein_client_at ON glp1_protein_entries(client_id, logged_at)`,
  `CREATE TABLE IF NOT EXISTS glp1_injections (
    id          SERIAL PRIMARY KEY,
    client_id   INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    injected_at TIMESTAMP NOT NULL,
    medication  VARCHAR(20) NOT NULL,
    dose_mg     NUMERIC(6,2) NOT NULL,
    site        VARCHAR(20) NOT NULL,
    notes       TEXT,
    created_at  TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_injections_client_at ON glp1_injections(client_id, injected_at)`,
  // Nutrition intake: a protein row is now a full food entry (macros per logged
  // amount, already scaled by servings), and a hydration row can name the drink.
  // Quick-add rows leave the new columns NULL.
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS food_name VARCHAR(120)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS fat_g NUMERIC(6,1)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS carbs_g NUMERIC(6,1)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS calories NUMERIC(7,1)`,
  `ALTER TABLE glp1_hydration_entries ADD COLUMN IF NOT EXISTS drink_name VARCHAR(120)`,
  // Saved foods for the intake form's pick-from-list path. Macros are per serving.
  `CREATE TABLE IF NOT EXISTS glp1_foods (
    id         SERIAL PRIMARY KEY,
    client_id  INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    name       VARCHAR(120) NOT NULL,
    serving    VARCHAR(60),
    protein_g  NUMERIC(6,1) NOT NULL DEFAULT 0,
    fat_g      NUMERIC(6,1) NOT NULL DEFAULT 0,
    carbs_g    NUMERIC(6,1) NOT NULL DEFAULT 0,
    calories   NUMERIC(7,1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_foods_client_name ON glp1_foods(client_id, name)`,
  // A saved item with a volume is a drink (protein shake): it shows in the hydration
  // picker, not the food list. Its macros are per serving of that volume.
  `ALTER TABLE glp1_foods ADD COLUMN IF NOT EXISTS volume_oz NUMERIC(6,1)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS fiber_g NUMERIC(6,1)`,
  `ALTER TABLE glp1_foods ADD COLUMN IF NOT EXISTS fiber_g NUMERIC(6,1) NOT NULL DEFAULT 0`,
  `ALTER TABLE glp1_profile ADD COLUMN IF NOT EXISTS countdown_target TIMESTAMP`,
  `ALTER TABLE glp1_profile ADD COLUMN IF NOT EXISTS countdown_label VARCHAR(120)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS meal_category VARCHAR(20)`,
  `ALTER TABLE glp1_foods ADD COLUMN IF NOT EXISTS meal_category VARCHAR(20)`,
  `ALTER TABLE glp1_protein_entries ADD COLUMN IF NOT EXISTS recipe_name VARCHAR(120)`,
  // A saved recipe is a plain glp1_foods row (per-portion macros); this table keeps the
  // ingredient list that produced it so the recipe can be reopened and edited. Deleting the
  // food cascades here. Ingredient macros are per serving, with the servings that went in.
  `CREATE TABLE IF NOT EXISTS glp1_recipes (
    food_id        INTEGER PRIMARY KEY REFERENCES glp1_foods(id) ON DELETE CASCADE,
    client_id      INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    yield_portions NUMERIC(6,1) NOT NULL,
    ingredients    JSONB NOT NULL,
    updated_at     TIMESTAMP DEFAULT NOW()
  )`,
  // The saved-foods filter reads the tag on the food itself, not on its log entries.
  // Fill blank food tags from history; never replaces a tag that is already set.
  `UPDATE glp1_foods f SET meal_category = t.meal_category
     FROM (SELECT DISTINCT ON (client_id, key) client_id, key, meal_category
             FROM (SELECT client_id, id, logged_at, meal_category,
                          lower(regexp_replace(food_name, ' ×[0-9.]+$', '')) AS key
                     FROM glp1_protein_entries
                    WHERE meal_category IS NOT NULL AND food_name IS NOT NULL) e
            ORDER BY client_id, key, logged_at DESC, id DESC) t
    WHERE f.client_id = t.client_id AND lower(f.name) = t.key AND f.meal_category IS NULL AND f.volume_oz IS NULL`,
  // GLP-1 provider comparison table (pricing / fees / reviews per provider).
  `CREATE TABLE IF NOT EXISTS glp1_providers (
    id                  SERIAL PRIMARY KEY,
    client_id           INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    name                VARCHAR(120) NOT NULL,
    monthly_fee         NUMERIC(8,2),
    dose_increase_fee   BOOLEAN NOT NULL DEFAULT FALSE,
    trustpilot          NUMERIC(2,1),
    cost_per_month      NUMERIC(8,2),
    annual_fee          BOOLEAN NOT NULL DEFAULT FALSE,
    annual_fee_cost     NUMERIC(8,2),
    created_at          TIMESTAMP DEFAULT NOW()
  )`,
  `ALTER TABLE glp1_providers ADD COLUMN IF NOT EXISTS price_1mo NUMERIC(8,2)`,
  `ALTER TABLE glp1_providers ADD COLUMN IF NOT EXISTS price_3mo NUMERIC(8,2)`,
  `ALTER TABLE glp1_providers ADD COLUMN IF NOT EXISTS month_to_month BOOLEAN NOT NULL DEFAULT FALSE`,
  // Yes/No/unknown: NULL means "not known", so drop the NOT NULL + FALSE default.
  `ALTER TABLE glp1_providers ALTER COLUMN dose_increase_fee DROP NOT NULL`,
  `ALTER TABLE glp1_providers ALTER COLUMN dose_increase_fee DROP DEFAULT`,
  `ALTER TABLE glp1_providers ALTER COLUMN annual_fee DROP NOT NULL`,
  `ALTER TABLE glp1_providers ALTER COLUMN annual_fee DROP DEFAULT`,
  `ALTER TABLE glp1_providers ALTER COLUMN month_to_month DROP NOT NULL`,
  `ALTER TABLE glp1_providers ALTER COLUMN month_to_month DROP DEFAULT`,
  `ALTER TABLE glp1_providers ADD COLUMN IF NOT EXISTS notes VARCHAR(500)`,
  // Provider website (http/https). NULL when not known.
  `ALTER TABLE glp1_providers ADD COLUMN IF NOT EXISTS url VARCHAR(500)`,
  `CREATE TABLE IF NOT EXISTS glp1_fasting_sessions (
    id           SERIAL PRIMARY KEY,
    client_id    INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    method_id    VARCHAR(20) NOT NULL,
    fast_hours   NUMERIC(4,1) NOT NULL,
    started_at   TIMESTAMP NOT NULL,
    notify_at    TIMESTAMP NOT NULL,
    notified_at  TIMESTAMP,
    ended_at     TIMESTAMP,
    created_at   TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_fasting_client ON glp1_fasting_sessions(client_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS glp1_fasting_schedule (
    client_id      INTEGER PRIMARY KEY REFERENCES client_users(id) ON DELETE CASCADE,
    enabled        BOOLEAN NOT NULL DEFAULT false,
    reminder_hour  SMALLINT NOT NULL DEFAULT 20,
    reminder_min   SMALLINT NOT NULL DEFAULT 0,
    fast_days      TEXT,
    updated_at     TIMESTAMP DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS glp1_fasting_plan (
    id            SERIAL PRIMARY KEY,
    client_id     INTEGER NOT NULL REFERENCES client_users(id) ON DELETE CASCADE,
    plan_date     DATE NOT NULL,
    method_id     VARCHAR(20) NOT NULL,
    start_time    TIME NOT NULL,
    alert_enabled BOOLEAN NOT NULL DEFAULT false,
    created_at    TIMESTAMP DEFAULT NOW(),
    UNIQUE(client_id, plan_date)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_glp1_fasting_plan_client ON glp1_fasting_plan(client_id, plan_date)`,
];

async function runMigrations(db) {
  for (const sql of SCHEMA_STATEMENTS) {
    await db.query(sql);
  }
}

async function getClientId(db, req) {
  const username = req.session?.user?.username;
  if (username) {
    const result = await db.query('SELECT id FROM client_users WHERE username = $1 LIMIT 1', [username]);
    if (result.rows.length > 0) return result.rows[0].id;
  }
  return 1;
}

// ── Pushover notifications ────────────────────────────────────────────────────

const https = require('https');
const querystring = require('querystring');

function quickStartUrl(methodId) {
  const base = process.env.FASTING_QUICK_START_BASE;
  const token = process.env.FASTING_QUICK_START_TOKEN;
  if (!base || !token) return null;
  return `${base}?token=${encodeURIComponent(token)}&method=${encodeURIComponent(methodId)}`;
}

async function sendPushover(title, message, opts = {}) {
  const userKey = process.env.PUSHOVER_USER_KEY;
  const apiToken = process.env.PUSHOVER_API_TOKEN;
  if (!userKey || !apiToken) {
    console.log('[Pushover] skipped — PUSHOVER_USER_KEY or PUSHOVER_API_TOKEN not set');
    return { ok: false, status: null, error: 'PUSHOVER_USER_KEY or PUSHOVER_API_TOKEN not set' };
  }
  const params = { token: apiToken, user: userKey, title, message };
  if (opts.url) params.url = opts.url;
  if (opts.url_title) params.url_title = opts.url_title;
  const body = querystring.stringify(params);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.pushover.net',
      path: '/1/messages.json',
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        const ok = res.statusCode === 200;
        if (ok) console.log(`[Pushover] sent "${title}"`);
        else console.error(`[Pushover] rejected "${title}": HTTP ${res.statusCode} ${data}`);
        resolve({ ok, status: res.statusCode, error: ok ? null : data });
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error('Pushover request timed out')));
    req.on('error', err => {
      console.error(`[Pushover] request failed for "${title}": ${err.message}`);
      reject(err);
    });
    req.write(body);
    req.end();
  });
}

// ── Fasting timer scheduler ───────────────────────────────────────────────────

const fastingTimers = new Map(); // key: `${clientId}-${sessionId}`

async function fireFastingNotification(db, sessionId, clientId, methodName) {
  const key = `${clientId}-${sessionId}`;
  fastingTimers.delete(key);
  try {
    const r = await db.query(
      'SELECT id FROM glp1_fasting_sessions WHERE id=$1 AND client_id=$2 AND ended_at IS NULL AND notified_at IS NULL',
      [sessionId, clientId]
    );
    if (!r.rows.length) return;
    await sendPushover('Fasting Complete 🎉', `Your ${methodName} fast is done! Time to break your fast.`);
    await db.query('UPDATE glp1_fasting_sessions SET notified_at=NOW() WHERE id=$1', [sessionId]);
  } catch (err) {
    console.error('[Fasting] notification error:', err.message);
  }
}

function scheduleFastingTimer(db, sessionId, clientId, notifyAt, methodName) {
  const key = `${clientId}-${sessionId}`;
  const existing = fastingTimers.get(key);
  if (existing) clearTimeout(existing);
  const delay = new Date(notifyAt).getTime() - Date.now();
  if (delay <= 0) {
    fireFastingNotification(db, sessionId, clientId, methodName);
    return;
  }
  const handle = setTimeout(() => fireFastingNotification(db, sessionId, clientId, methodName), delay);
  fastingTimers.set(key, handle);
}

async function rehydrateFastingTimers(db) {
  try {
    const r = await db.query(
      `SELECT fs.id, fs.client_id, fs.method_id, fs.notify_at
       FROM glp1_fasting_sessions fs
       WHERE fs.ended_at IS NULL AND fs.notified_at IS NULL`
    );
    for (const row of r.rows) {
      scheduleFastingTimer(db, row.id, row.client_id, row.notify_at, row.method_id);
    }
    if (r.rows.length > 0) console.log(`[Fasting] rehydrated ${r.rows.length} pending timer(s)`);
  } catch (err) {
    console.error('[Fasting] rehydrate error:', err.message);
  }
}

// ── Schedule / reminder timers ────────────────────────────────────────────────

const scheduleTimers = new Map(); // key: clientId

function getNextReminderDelay(hour, min, fastDaysJson) {
  const now = new Date();
  const days = fastDaysJson ? JSON.parse(fastDaysJson) : null; // null = every day
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(now);
    candidate.setDate(candidate.getDate() + offset);
    candidate.setHours(hour, min, 0, 0);
    if (candidate.getTime() <= now.getTime()) continue;
    if (days && days.length > 0 && !days.includes(candidate.getDay())) continue;
    return candidate.getTime() - now.getTime();
  }
  return null;
}

function scheduleReminder(db, clientId, row) {
  const existing = scheduleTimers.get(clientId);
  if (existing) clearTimeout(existing);
  if (!row.enabled) return;
  const delay = getNextReminderDelay(row.reminder_hour, row.reminder_min, row.fast_days);
  if (!delay) return;
  const handle = setTimeout(async () => {
    scheduleTimers.delete(clientId);
    try {
      const active = await db.query(
        'SELECT id FROM glp1_fasting_sessions WHERE client_id=$1 AND ended_at IS NULL AND notify_at > NOW() LIMIT 1',
        [clientId]
      );
      if (!active.rows.length) {
        const qs_url = quickStartUrl('16_8');
        await sendPushover('⏰ Time to Fast', "Your fasting window is starting — tap to start your fast now.", qs_url ? { url: qs_url, url_title: 'Start Fast' } : {});
      }
      const r = await db.query('SELECT * FROM glp1_fasting_schedule WHERE client_id=$1', [clientId]);
      if (r.rows.length && r.rows[0].enabled) scheduleReminder(db, clientId, r.rows[0]);
    } catch (err) {
      console.error('[Schedule] reminder error:', err.message);
    }
  }, delay);
  scheduleTimers.set(clientId, handle);
}

async function rehydrateScheduleReminders(db) {
  try {
    const r = await db.query('SELECT * FROM glp1_fasting_schedule WHERE enabled=true');
    for (const row of r.rows) scheduleReminder(db, row.client_id, row);
    if (r.rows.length > 0) console.log(`[Fasting] rehydrated ${r.rows.length} schedule reminder(s)`);
  } catch (err) {
    console.error('[Fasting] schedule rehydrate error:', err.message);
  }
}

// ── Per-day plan alert timers ─────────────────────────────────────────────────

const planTimers = new Map(); // key: `plan-${clientId}-${planDate}`

function schedulePlanAlert(clientId, planDate, startTime, methodId) {
  const key = `plan-${clientId}-${planDate}`;
  const existing = planTimers.get(key);
  if (existing) clearTimeout(existing);
  const [year, month, day] = planDate.split('-').map(Number);
  const [hour, min] = startTime.split(':').map(Number);
  const fireAt = new Date(year, month - 1, day, hour, min, 0, 0);
  const delay = fireAt.getTime() - Date.now();
  if (delay <= 0) return;
  const handle = setTimeout(async () => {
    planTimers.delete(key);
    try {
      const name = methodId.replace('_', '/');
      const pa_url = quickStartUrl(methodId);
      await sendPushover('⏰ Fast Starting', `Time to start your ${name} fast — tap to start now.`, pa_url ? { url: pa_url, url_title: 'Start Fast' } : {});
    } catch (err) {
      console.error('[Plan alert] error:', err.message);
    }
  }, delay);
  planTimers.set(key, handle);
}

async function rehydratePlanAlerts(db) {
  try {
    const r = await db.query(
      `SELECT client_id, plan_date::text, start_time::text, method_id
       FROM glp1_fasting_plan
       WHERE alert_enabled=true AND (plan_date + start_time) > NOW()`
    );
    for (const row of r.rows) {
      schedulePlanAlert(row.client_id, row.plan_date, row.start_time.slice(0, 5), row.method_id);
    }
    if (r.rows.length > 0) console.log(`[Fasting] rehydrated ${r.rows.length} plan alert(s)`);
  } catch (err) {
    console.error('[Fasting] plan alert rehydrate error:', err.message);
  }
}

// ── Validation ───────────────────────────────────────────────────────────────

const VALID_METHOD_IDS = ['16_8', '14_10', '12_12', '18_6', '20_4', '5_2', 'adf', 'ese', 'omad'];
const METHOD_HOURS = { '16_8': 16, '14_10': 14, '12_12': 12, '18_6': 18, '20_4': 20, '5_2': 24, 'adf': 24, 'ese': 24, 'omad': 23 };

const VALID_MEAL_CATEGORIES = ['cooked', 'packaged', 'restaurant', 'whole'];

const isDate = v => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const optNum = (v, min, max) => v === null || v === undefined || isNum(v, min, max);

// Carry a log entry's meal category over to the saved food(s) of the same name, in
// both places the picker reads from. Logged names may end in a servings suffix (" ×2").
// Without `overwrite`, only untagged foods are filled.
async function tagSavedFood(q, clientId, foodName, category, overwrite = false) {
  if (!foodName || !category) return;
  const name = foodName.replace(/ ×[\d.]+$/, '');
  const onlyBlank = overwrite ? '' : ' AND meal_category IS NULL';
  await q.query(
    `UPDATE glp1_foods SET meal_category = $3
      WHERE client_id = $1 AND lower(name) = lower($2) AND volume_oz IS NULL${onlyBlank}`,
    [clientId, name, category]
  );
  await q.query(
    `UPDATE meal_plan SET meal_category = $3
      WHERE client_id = $1 AND lower(title) = lower($2)${onlyBlank}`,
    [clientId, name, category]
  );
}

function validateProfile(b) {
  if (!b || typeof b !== 'object') return 'body required';
  if (!optNum(b.height_in, 24, 108)) return 'height_in must be between 24 and 108';
  if (!optNum(b.target_weight_lb, 50, 800)) return 'target_weight_lb must be between 50 and 800';
  if (!isNum(b.hydration_goal_oz, 1, 500)) return 'hydration_goal_oz must be between 1 and 500';
  if (!optNum(b.protein_goal_g, 1, 1000)) return 'protein_goal_g must be between 1 and 1000';
  if (b.countdown_target !== null && b.countdown_target !== undefined && !isDate(b.countdown_target)) return 'countdown_target must be a valid date/time or null';
  if (!optText(b.countdown_label, 120)) return 'countdown_label must be 120 characters or fewer';
  return null;
}

function validateWeight(b) {
  if (!isNum(b?.weight_lb, 50, 800)) return 'weight_lb must be between 50 and 800';
  if (!isDate(b.measured_at)) return 'measured_at must be a valid date/time';
  return null;
}

const optText = (v, max) => v === null || v === undefined || (typeof v === 'string' && v.length <= max);
const optUrl = (v, max) => {
  if (v === null || v === undefined) return true;
  if (typeof v !== 'string' || v.length > max) return false;
  try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; }
};

function validateHydration(b) {
  if (!isNum(b?.ounces, 0.1, 500)) return 'ounces must be between 0.1 and 500';
  if (!isDate(b.logged_at)) return 'logged_at must be a valid date/time';
  if (!optText(b.drink_name, 120)) return 'drink_name must be 120 characters or fewer';
  return null;
}

// grams may be 0 now: a food with no protein (an apple) is still a food entry.
function validateProtein(b) {
  if (!isNum(b?.grams, 0, 1000)) return 'grams must be between 0 and 1000';
  if (!isDate(b.logged_at)) return 'logged_at must be a valid date/time';
  if (!optNum(b.fat_g, 0, 1000)) return 'fat_g must be between 0 and 1000';
  if (!optNum(b.carbs_g, 0, 1000)) return 'carbs_g must be between 0 and 1000';
  if (!optNum(b.calories, 0, 10000)) return 'calories must be between 0 and 10000';
  if (!optNum(b.fiber_g, 0, 200)) return 'fiber_g must be between 0 and 200';
  if (!optText(b.food_name, 120)) return 'food_name must be 120 characters or fewer';
  if (!optText(b.recipe_name, 120)) return 'recipe_name must be 120 characters or fewer';
  if (b.meal_category !== null && b.meal_category !== undefined && !VALID_MEAL_CATEGORIES.includes(b.meal_category)) return `meal_category must be one of ${VALID_MEAL_CATEGORIES.join(', ')}`;
  return null;
}

function validateFood(b) {
  if (typeof b?.name !== 'string' || !b.name.trim() || b.name.length > 120) return 'name is required (120 characters or fewer)';
  if (!optText(b.serving, 60)) return 'serving must be 60 characters or fewer';
  if (!isNum(b.protein_g, 0, 1000)) return 'protein_g must be between 0 and 1000';
  if (!isNum(b.fat_g, 0, 1000)) return 'fat_g must be between 0 and 1000';
  if (!isNum(b.carbs_g, 0, 1000)) return 'carbs_g must be between 0 and 1000';
  if (!isNum(b.calories, 0, 10000)) return 'calories must be between 0 and 10000';
  if (!optNum(b.fiber_g, 0, 200)) return 'fiber_g must be between 0 and 200';
  if (!optNum(b.volume_oz, 0.1, 500)) return 'volume_oz must be between 0.1 and 500';
  if (b.meal_category !== null && b.meal_category !== undefined && !VALID_MEAL_CATEGORIES.includes(b.meal_category)) return `meal_category must be one of ${VALID_MEAL_CATEGORIES.join(', ')}`;
  return null;
}

// Optional parts of save_recipe that describe how the recipe was built. `ingredients` is
// what makes it editable later; `id` points at the saved food being edited (so a rename
// updates it instead of creating a second recipe). Returns an error string or null.
function validateRecipeExtras(r) {
  if (r.id !== null && r.id !== undefined && !Number.isInteger(r.id)) return 'id must be an integer';
  if (r.ingredients === null || r.ingredients === undefined) return null;
  if (!isNum(r.yield_portions, 0.1, 500)) return 'yield_portions must be between 0.1 and 500';
  if (!Array.isArray(r.ingredients) || r.ingredients.length < 1 || r.ingredients.length > 50) return 'ingredients must be a list of 1-50 items';
  for (const [i, g] of r.ingredients.entries()) {
    const at = `ingredient ${i + 1}`;
    if (typeof g?.name !== 'string' || !g.name.trim() || g.name.length > 120) return `${at}: name is required (120 characters or fewer)`;
    if (!isNum(g.servings, 0.01, 10000)) return `${at}: servings must be between 0.01 and 10000`;
    if (!isNum(g.protein_g, 0, 1000)) return `${at}: protein_g must be between 0 and 1000`;
    if (!isNum(g.fat_g, 0, 1000)) return `${at}: fat_g must be between 0 and 1000`;
    if (!isNum(g.carbs_g, 0, 1000)) return `${at}: carbs_g must be between 0 and 1000`;
    if (!isNum(g.calories, 0, 10000)) return `${at}: calories must be between 0 and 10000`;
    if (!optNum(g.fiber_g, 0, 200)) return `${at}: fiber_g must be between 0 and 200`;
    if (g.meal_category !== null && g.meal_category !== undefined && !VALID_MEAL_CATEGORIES.includes(g.meal_category)) return `${at}: meal_category must be one of ${VALID_MEAL_CATEGORIES.join(', ')}`;
  }
  return null;
}

function validateProvider(b) {
  if (typeof b?.name !== 'string' || !b.name.trim() || b.name.length > 120) return 'name is required (120 characters or fewer)';
  if (!optNum(b.monthly_fee, 0, 100000)) return 'monthly_fee must be between 0 and 100000';
  if (!optNum(b.cost_per_month, 0, 100000)) return 'cost_per_month must be between 0 and 100000';
  if (!optNum(b.trustpilot, 0, 5)) return 'trustpilot must be between 0 and 5';
  if (!optNum(b.annual_fee_cost, 0, 100000)) return 'annual_fee_cost must be between 0 and 100000';
  if (!optNum(b.price_1mo, 0, 100000)) return 'price_1mo must be between 0 and 100000';
  if (!optNum(b.price_3mo, 0, 100000)) return 'price_3mo must be between 0 and 100000';
  for (const k of ['month_to_month', 'dose_increase_fee', 'annual_fee']) {
    if (b[k] !== null && b[k] !== undefined && typeof b[k] !== 'boolean') return `${k} must be true, false or null`;
  }
  if (!optText(b.notes, 500)) return 'notes must be 500 characters or fewer';
  if (!optUrl(b.url, 500)) return 'url must be an http(s) URL of 500 characters or fewer';
  return null;
}

// Starter data: cheapest 3-month starter plan per provider; cost_per_month = 3-month price / 3
// (Collective: its $69/month shipment price). Source: r/tirzepatidecompound "Where to Buy" list.
const PROVIDER_SEED = [
  { name: 'JoinPomegranate', price_1mo: 149, price_3mo: 279, cost_per_month: 93, notes: 'Tier 2. 3-mo via Drug Crafters. 1-mo price is the Empower plan.' },
  { name: 'JoinOlaHealth', price_3mo: 289, cost_per_month: 96.33, notes: 'Tier 2. 3-mo via Drug Crafters.' },
  { name: 'JoinRift', price_3mo: 299, cost_per_month: 99.67, notes: 'Tier 1. 3-mo via Drug Crafters. Must sign up via a post on r/joinrift.' },
  { name: 'TryTrillium', price_3mo: 299, cost_per_month: 99.67, notes: 'Tier 1. 3-mo via Drug Crafters. Higher-dose plans start at $349.' },
  { name: 'PreventiveMD', price_3mo: 334, cost_per_month: 111.33, notes: 'Tier 2. 3-mo via Empower, Drug Crafters, Boudreaux\'s or Hillstone.' },
  { name: 'JoinBigEasy', price_3mo: 389, cost_per_month: 129.67, notes: 'Tier 1. 3-mo via Center City. Higher-dose plans start at $439.' },
  { name: 'Collective', price_3mo: 406, cost_per_month: 69, annual_fee: true, annual_fee_cost: 199, notes: 'Tier 2. $406 = $199/yr membership + 3 months at $69/mo (Wells).' },
  { name: 'Fifty410', price_3mo: 399, cost_per_month: 133, notes: 'Tier 3. WARNING: not compliant with the 28-day rule. Hallandale. Higher dose $499-$549.' },
];

function validateInjection(b) {
  if (!VALID_MEDICATIONS.includes(b?.medication)) return `medication must be one of ${VALID_MEDICATIONS.join(', ')}`;
  if (!isNum(b.dose_mg, 0.01, 100)) return 'dose_mg must be between 0.01 and 100';
  if (!VALID_SITES.includes(b.site)) return `site must be one of ${VALID_SITES.join(', ')}`;
  if (!isDate(b.injected_at)) return 'injected_at must be a valid date/time';
  return null;
}

function validatePlan(b) {
  if (!b || typeof b !== 'object') return 'body required';
  if (!VALID_METHOD_IDS.includes(b.method_id)) return 'invalid method_id';
  if (!b.start_time || !/^\d{1,2}:\d{2}$/.test(b.start_time)) return 'start_time must be HH:MM';
  const [h, m] = b.start_time.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return 'start_time out of range';
  if (typeof b.alert_enabled !== 'boolean') return 'alert_enabled must be a boolean';
  return null;
}

function validateSchedule(b) {
  if (!b || typeof b !== 'object') return 'body required';
  if (typeof b.enabled !== 'boolean') return 'enabled must be a boolean';
  if (!isNum(b.reminder_hour, 0, 23)) return 'reminder_hour must be 0–23';
  if (!isNum(b.reminder_min, 0, 59)) return 'reminder_min must be 0–59';
  if (b.fast_days !== null && b.fast_days !== undefined) {
    if (!Array.isArray(b.fast_days) || !b.fast_days.every(d => isNum(d, 0, 6))) return 'fast_days must be an array of 0–6';
  }
  return null;
}

// ── Router ───────────────────────────────────────────────────────────────────

function makeRouter(db) {
  const router = require('express').Router();

  function auth(req, res, next) {
    if (!req.session?.user) return res.status(401).json({ error: 'Unauthorized' });
    next();
  }

  // Accepts either a valid browser session OR the x-n8n-token header (for n8n workflow calls).
  // getClientId() already falls back to 1 for sessionless requests, so no route handlers change.
  function n8nAuth(req, res, next) {
    if (req.session?.user) return next();
    const envToken = process.env.FASTING_QUICK_START_TOKEN;
    if (envToken && req.headers['x-n8n-token'] === envToken) return next();
    res.status(401).json({ error: 'Unauthorized' });
  }

  // Below this, an entry (water, energy drink, black coffee…) doesn't break a fast.
  const FAST_BREAK_KCAL = 50;
  // `calories` unknown on a food row counts as breaking; unknown on a drink doesn't.
  const breaksFast = (calories, isFood) =>
    calories == null || calories === '' ? isFood : Number(calories) >= FAST_BREAK_KCAL;

  // A significant-calorie entry breaks a running fast: end the active session at the moment the
  // entry was logged. Skips entries logged before the fast began (backfills), so a
  // late-logged breakfast from yesterday can't close today's fast.
  async function endFastAtEntry(q, clientId, loggedAt) {
    const at = new Date(loggedAt);
    if (isNaN(at.getTime())) return;
    const r = await q.query(
      `UPDATE glp1_fasting_sessions SET ended_at = $2
       WHERE client_id = $1 AND ended_at IS NULL AND started_at <= $2
       RETURNING id`,
      [clientId, at.toISOString()]
    );
    for (const row of r.rows) {
      const key = `${clientId}-${row.id}`;
      const handle = fastingTimers.get(key);
      if (handle) { clearTimeout(handle); fastingTimers.delete(key); }
    }
  }

  // Generic list/create/update/delete for the four itemised logs. `cols` maps the
  // body field names to columns; `at` is the timestamp column, which also sorts.
  function crud(path, table, at, cols, validate, afterCreate, beforeUpdate) {
    const colNames = [at, ...cols];

    router.get(path, auth, async (req, res) => {
      try {
        const clientId = await getClientId(db, req);
        const result = await db.query(
          `SELECT * FROM ${table} WHERE client_id = $1 ORDER BY ${at} DESC, id DESC`,
          [clientId]
        );
        res.json({ entries: result.rows });
      } catch (err) {
        console.error(`GLP-1 ${path} fetch error:`, err.message);
        res.status(500).json({ error: 'Failed to fetch entries' });
      }
    });

    router.post(path, auth, async (req, res) => {
      const bad = validate(req.body);
      if (bad) return res.status(400).json({ error: bad });
      try {
        const clientId = await getClientId(db, req);
        const values = colNames.map(c => req.body[c] ?? null);
        const placeholders = colNames.map((_, i) => `$${i + 2}`).join(', ');
        const result = await db.query(
          `INSERT INTO ${table} (client_id, ${colNames.join(', ')}) VALUES ($1, ${placeholders}) RETURNING *`,
          [clientId, ...values]
        );
        if (afterCreate) await afterCreate(clientId, req.body);
        res.status(201).json(result.rows[0]);
      } catch (err) {
        console.error(`GLP-1 ${path} create error:`, err.message);
        res.status(500).json({ error: 'Failed to add entry' });
      }
    });

    router.put(`${path}/:id`, auth, async (req, res) => {
      const bad = validate(req.body);
      if (bad) return res.status(400).json({ error: bad });
      try {
        const clientId = await getClientId(db, req);
        const sets = colNames.map((c, i) => `${c} = $${i + 1}`).join(', ');
        const values = colNames.map(c => req.body[c] ?? null);
        const afterUpdate = beforeUpdate ? await beforeUpdate(clientId, req.body, req.params.id) : null;
        const result = await db.query(
          `UPDATE ${table} SET ${sets}
           WHERE id = $${colNames.length + 1} AND client_id = $${colNames.length + 2} RETURNING *`,
          [...values, req.params.id, clientId]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Entry not found' });
        if (afterUpdate) await afterUpdate();
        res.json(result.rows[0]);
      } catch (err) {
        console.error(`GLP-1 ${path} update error:`, err.message);
        res.status(500).json({ error: 'Failed to update entry' });
      }
    });

    router.delete(`${path}/:id`, auth, async (req, res) => {
      try {
        const clientId = await getClientId(db, req);
        const result = await db.query(
          `DELETE FROM ${table} WHERE id = $1 AND client_id = $2 RETURNING id`,
          [req.params.id, clientId]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Entry not found' });
        res.json({ success: true });
      } catch (err) {
        console.error(`GLP-1 ${path} delete error:`, err.message);
        res.status(500).json({ error: 'Failed to delete entry' });
      }
    });
  }

  // One-time download: returns the pre-built .shortcut file for the iOS Health import.
  // Requires session auth so the token placeholder is never exposed publicly.
  router.get('/weight/shortcut', auth, (req, res) => {
    const path = require('path');
    const fs = require('fs');
    const file = path.join(__dirname, '../shortcuts/sync-weight.shortcut');
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'Shortcut file not found' });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="Sync Weight to Health.shortcut"');
    res.sendFile(file);
  });

  // Read-only export used by the iOS Shortcut → Apple Health import.
  // Must be registered before crud('/weight') to beat the /weight/:id param route.
  // Optional ?since=ISO8601 to fetch only new entries on subsequent runs.
  router.get('/weight/export', n8nAuth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const since = req.query.since ? new Date(req.query.since) : null;
      const rows = since && !isNaN(since)
        ? (await db.query(
            `SELECT id, measured_at, weight_lb FROM glp1_weight_entries
              WHERE client_id = $1 AND measured_at > $2
              ORDER BY measured_at ASC, id ASC`,
            [clientId, since]
          )).rows
        : (await db.query(
            `SELECT id, measured_at, weight_lb FROM glp1_weight_entries
              WHERE client_id = $1
              ORDER BY measured_at ASC, id ASC`,
            [clientId]
          )).rows;
      res.json({ count: rows.length, entries: rows });
    } catch (err) {
      console.error('GLP-1 /weight/export error:', err.message);
      res.status(500).json({ error: 'Failed to export weight entries' });
    }
  });

  crud('/weight', 'glp1_weight_entries', 'measured_at', ['weight_lb', 'notes'], validateWeight);
  crud('/hydration', 'glp1_hydration_entries', 'logged_at', ['ounces', 'drink_name', 'notes'], validateHydration);
  crud('/protein', 'glp1_protein_entries', 'logged_at', ['grams', 'fat_g', 'carbs_g', 'calories', 'fiber_g', 'food_name', 'notes', 'meal_category', 'recipe_name'], validateProtein,
    (clientId, body) => breaksFast(body.calories, true) ? endFastAtEntry(db, clientId, body.logged_at) : null,
    // Editing an entry's category retags the saved food. Re-saving with the same category
    // only fills a blank one, so touching an old entry can't undo a newer tag.
    async (clientId, body, id) => {
      const prev = await db.query(
        'SELECT meal_category FROM glp1_protein_entries WHERE id = $1 AND client_id = $2', [id, clientId]);
      const changed = prev.rows[0]?.meal_category !== body.meal_category;
      return () => tagSavedFood(db, clientId, body.food_name, body.meal_category, changed);
    });
  // GET /foods merges saved glp1_foods with meal_plan entries that have macros set.
  // Meal plan items appear with per-serving macros (totals ÷ total_servings) so the
  // intake form's existing "servings × per-serving" scaling works without change.
  router.get('/foods', auth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const [foodsRes, mealsRes] = await Promise.all([
        db.query(
          `SELECT id, name, serving, volume_oz, protein_g, fat_g, carbs_g, calories, fiber_g, meal_category,
                  EXISTS (SELECT 1 FROM glp1_recipes r WHERE r.food_id = glp1_foods.id) AS has_recipe,
                  NULL AS source_id, 'food' AS source
             FROM glp1_foods WHERE client_id = $1 ORDER BY name ASC, id DESC`,
          [clientId]
        ),
        db.query(
          `SELECT id,
                  title AS name,
                  total_servings::text || ' servings' AS serving,
                  NULL::numeric AS volume_oz,
                  ROUND(protein_g / NULLIF(total_servings, 0), 1) AS protein_g,
                  ROUND(fat_g     / NULLIF(total_servings, 0), 1) AS fat_g,
                  ROUND(carbs_g   / NULLIF(total_servings, 0), 1) AS carbs_g,
                  ROUND(calories  / NULLIF(total_servings, 0), 1) AS calories,
                  ROUND(COALESCE(fiber_g, 0) / NULLIF(total_servings, 0), 1) AS fiber_g,
                  meal_category,
                  id AS source_id,
                  'meal_plan' AS source
             FROM meal_plan
            WHERE client_id = $1
              AND total_servings IS NOT NULL AND total_servings > 0
              AND calories IS NOT NULL
            ORDER BY title ASC`,
          [clientId]
        ),
      ]);
      res.json({ entries: [...foodsRes.rows, ...mealsRes.rows] });
    } catch (err) {
      console.error('GLP-1 /foods fetch error:', err.message);
      res.status(500).json({ error: 'Failed to fetch entries' });
    }
  });

  // The ingredient list behind a saved recipe, so the intake form can reopen it for editing.
  // Recipes saved before ingredients were stored have no row here (404).
  router.get('/recipes/:foodId', auth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const foodId = Number(req.params.foodId);
      if (!Number.isInteger(foodId)) return res.status(400).json({ error: 'Invalid recipe id' });
      const result = await db.query(
        `SELECT food_id, yield_portions, ingredients FROM glp1_recipes WHERE food_id = $1 AND client_id = $2`,
        [foodId, clientId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'No stored ingredients for this recipe' });
      res.json(result.rows[0]);
    } catch (err) {
      console.error('GLP-1 /recipes fetch error:', err.message);
      res.status(500).json({ error: 'Failed to fetch recipe' });
    }
  });

  // The foods list sorts client-side (alphabetical, case-insensitive); `name` here is
  // only the crud helper's sort column. The GET above overrides the crud-generated GET.
  crud('/foods', 'glp1_foods', 'name', ['serving', 'volume_oz', 'protein_g', 'fat_g', 'carbs_g', 'calories', 'fiber_g', 'meal_category'], validateFood);
  // Providers list sorts client-side (by name); `name` is only the crud helper's sort column.
  crud('/providers', 'glp1_providers', 'name', ['monthly_fee', 'dose_increase_fee', 'trustpilot', 'cost_per_month', 'annual_fee', 'annual_fee_cost', 'price_1mo', 'price_3mo', 'month_to_month', 'notes', 'url'], validateProvider);

  // POST /providers/seed — one-time starter list (r/tirzepatidecompound, Nov 2026; all ship to PA).
  // Only inserts when the client has no providers yet, so it can't duplicate rows.
  router.post('/providers/seed', auth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const existing = await db.query('SELECT 1 FROM glp1_providers WHERE client_id = $1 LIMIT 1', [clientId]);
      if (existing.rows.length) return res.status(409).json({ error: 'Providers already exist; seed skipped' });
      for (const p of PROVIDER_SEED) {
        await db.query(
          `INSERT INTO glp1_providers
             (client_id, name, cost_per_month, price_1mo, price_3mo, annual_fee, annual_fee_cost, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [clientId, p.name, p.cost_per_month, p.price_1mo ?? null, p.price_3mo, p.annual_fee ?? null, p.annual_fee_cost ?? null, p.notes]
        );
      }
      const result = await db.query('SELECT * FROM glp1_providers WHERE client_id = $1 ORDER BY name', [clientId]);
      res.status(201).json({ entries: result.rows });
    } catch (err) {
      console.error('GLP-1 /providers/seed error:', err.message);
      res.status(500).json({ error: 'Failed to seed providers' });
    }
  });
  crud('/injections', 'glp1_injections', 'injected_at', ['medication', 'dose_mg', 'site', 'notes'], validateInjection);

  // GET /foods/frequent — saved drinks (volume_oz IS NOT NULL) sorted by how often
  // they appear in the hydration log, most-logged first. Useful for Quick Log ordering.
  router.get('/foods/frequent', auth, async (req, res) => {
    const clientId = req.client.id;
    const limit = Math.min(parseInt(req.query.limit ?? '8', 10) || 8, 20);
    try {
      const { rows } = await db.query(
        `SELECT f.id, f.name, f.serving, f.volume_oz, f.protein_g, f.fat_g, f.carbs_g, f.calories, f.fiber_g,
                COALESCE(c.cnt, 0) AS log_count
           FROM glp1_foods f
           LEFT JOIN (
             SELECT lower(drink_name) AS dn, COUNT(*) AS cnt
               FROM glp1_hydration_entries
              WHERE client_id = $1 AND drink_name IS NOT NULL
              GROUP BY lower(drink_name)
           ) c ON lower(f.name) = c.dn
          WHERE f.client_id = $1 AND f.volume_oz IS NOT NULL
          ORDER BY c.cnt DESC NULLS LAST, f.name ASC
          LIMIT $2`,
        [clientId, limit]
      );
      res.json({ entries: rows });
    } catch (err) {
      console.error('GLP-1 /foods/frequent error:', err.message);
      res.status(500).json({ error: 'Failed to load frequent drinks' });
    }
  });

  // POST /intake — the nutrition form's single Submit. Body: { logged_at, items: [...] }
  // where an item is { kind: 'hydration', ounces, drink_name } or
  // { kind: 'food', name, grams, fat_g, carbs_g, calories, food_name, save_food?: {serving, protein_g, fat_g, carbs_g, calories} }.
  // A hydration item may also carry macros (a protein shake): { ..., macros: {grams, fat_g, carbs_g, calories},
  // save_drink?: {name, volume_oz, protein_g, fat_g, carbs_g, calories} }. Its ounces go to hydration and its macros
  // to the protein/food log as a second row, so both goals count it.
  // Everything is validated first and written in one transaction, so a submit either
  // lands in full or not at all.
  router.post('/intake', auth, async (req, res) => {
    const { logged_at, items, save_recipe } = req.body ?? {};
    if (!isDate(logged_at)) return res.status(400).json({ error: 'logged_at must be a valid date/time' });
    // A recipe can be saved without logging anything (meal prep), so items may be empty then.
    if (!Array.isArray(items) || (items.length === 0 && !save_recipe) || items.length > 50) return res.status(400).json({ error: 'items must be a list of 1-50 entries' });
    if (save_recipe) {
      const bad = validateFood({ ...save_recipe, volume_oz: null }) || validateRecipeExtras(save_recipe);
      if (bad) return res.status(400).json({ error: `Recipe: ${bad}` });
    }
    for (const [i, it] of items.entries()) {
      let bad;
      if (it?.kind === 'hydration') {
        bad = validateHydration({ ...it, logged_at });
        if (!bad && it.macros) bad = validateProtein({ ...it.macros, food_name: it.drink_name, logged_at });
        if (!bad && it.save_drink) {
          if (!it.macros) bad = 'save_drink needs macros';
          else bad = validateFood({ ...it.save_drink, name: it.save_drink.name ?? it.drink_name });
        }
      }
      else if (it?.kind === 'food') {
        bad = validateProtein({ ...it, logged_at });
        if (!bad && it.save_food) bad = validateFood({ ...it.save_food, name: it.name });
      } else bad = 'kind must be hydration or food';
      if (bad) return res.status(400).json({ error: `Item ${i + 1}: ${bad}` });
    }
    const client = await db.connect();
    try {
      const clientId = await getClientId(client, req);
      await client.query('BEGIN');
      for (const it of items) {
        if (it.kind === 'hydration') {
          await client.query(
            `INSERT INTO glp1_hydration_entries (client_id, logged_at, ounces, drink_name) VALUES ($1, $2, $3, $4)`,
            [clientId, logged_at, it.ounces, it.drink_name ?? null]
          );
          if (it.save_drink) {
            const f = it.save_drink;
            await client.query(
              `INSERT INTO glp1_foods (client_id, name, volume_oz, protein_g, fat_g, carbs_g, calories, fiber_g)
               SELECT $1, $2, $3, $4, $5, $6, $7, $8
               WHERE NOT EXISTS (SELECT 1 FROM glp1_foods WHERE client_id = $1 AND lower(name) = lower($2::varchar))`,
              [clientId, f.name ?? it.drink_name, f.volume_oz, f.protein_g, f.fat_g, f.carbs_g, f.calories, f.fiber_g ?? 0]
            );
          }
          if (it.macros) {
            const m = it.macros;
            await client.query(
              `INSERT INTO glp1_protein_entries (client_id, logged_at, grams, fat_g, carbs_g, calories, food_name, fiber_g) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [clientId, logged_at, m.grams, m.fat_g ?? null, m.carbs_g ?? null, m.calories ?? null, it.drink_name ?? null, m.fiber_g ?? null]
            );
          }
          continue;
        }
        if (it.save_food) {
          const f = it.save_food;
          await client.query(
            `INSERT INTO glp1_foods (client_id, name, serving, protein_g, fat_g, carbs_g, calories, fiber_g, meal_category)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
             WHERE NOT EXISTS (SELECT 1 FROM glp1_foods WHERE client_id = $1 AND lower(name) = lower($2::varchar))`,
            [clientId, it.name, f.serving ?? null, f.protein_g, f.fat_g, f.carbs_g, f.calories, f.fiber_g ?? 0, it.meal_category ?? null]
          );
        }
        await client.query(
          `INSERT INTO glp1_protein_entries (client_id, logged_at, grams, fat_g, carbs_g, calories, food_name, fiber_g, meal_category, recipe_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [clientId, logged_at, it.grams, it.fat_g ?? null, it.carbs_g ?? null, it.calories ?? null, it.food_name ?? null, it.fiber_g ?? null, it.meal_category ?? null, it.recipe_name?.trim() || null]
        );
        await tagSavedFood(client, clientId, it.name, it.meal_category);
      }
      // A saved recipe is an ordinary food whose macros are per portion; its serving label
      // ("1 of 4 portions") marks it, so a re-save refreshes the recipe but never
      // overwrites a plain food that happens to share the name.
      let recipeResult = null;
      if (save_recipe) {
        const r = save_recipe;
        const p = [clientId, r.name.trim(), r.serving ?? null, r.protein_g, r.fat_g, r.carbs_g, r.calories, r.fiber_g ?? 0, r.meal_category ?? null];
        let foodId = null;
        // Editing a saved recipe: update that food by id, so a rename keeps one recipe.
        if (r.id !== null && r.id !== undefined) {
          const clash = await client.query(
            `SELECT 1 FROM glp1_foods WHERE client_id = $1 AND lower(name) = lower($2::varchar) AND id <> $3`,
            [clientId, r.name.trim(), r.id]
          );
          if (clash.rowCount > 0) recipeResult = 'name_taken';
          else {
            const byId = await client.query(
              `UPDATE glp1_foods SET name = $2, serving = $3, protein_g = $4, fat_g = $5, carbs_g = $6, calories = $7, fiber_g = $8, meal_category = $9
                WHERE id = $10 AND client_id = $1 AND volume_oz IS NULL AND serving LIKE '% portion%' RETURNING id`,
              [...p, r.id]
            );
            if (byId.rowCount > 0) { foodId = byId.rows[0].id; recipeResult = 'updated'; }
          }
        }
        // New recipe, or the one being edited was deleted meanwhile: match on name.
        if (recipeResult === null) {
          const upd = await client.query(
            `UPDATE glp1_foods SET serving = $3, protein_g = $4, fat_g = $5, carbs_g = $6, calories = $7, fiber_g = $8, meal_category = $9
              WHERE client_id = $1 AND lower(name) = lower($2::varchar) AND volume_oz IS NULL AND serving LIKE '% portion%' RETURNING id`,
            p
          );
          if (upd.rowCount > 0) { foodId = upd.rows[0].id; recipeResult = 'updated'; }
          else {
            const ins = await client.query(
              `INSERT INTO glp1_foods (client_id, name, serving, protein_g, fat_g, carbs_g, calories, fiber_g, meal_category)
               SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
               WHERE NOT EXISTS (SELECT 1 FROM glp1_foods WHERE client_id = $1 AND lower(name) = lower($2::varchar))
               RETURNING id`,
              p
            );
            if (ins.rowCount > 0) { foodId = ins.rows[0].id; recipeResult = 'created'; }
            else recipeResult = 'name_taken';
          }
        }
        // Keep the ingredient list beside the food so the recipe can be reopened later.
        if (foodId !== null && Array.isArray(r.ingredients)) {
          const ingredients = r.ingredients.map(g => ({
            name: g.name.trim(), servings: g.servings,
            protein_g: g.protein_g, fat_g: g.fat_g, carbs_g: g.carbs_g, calories: g.calories,
            fiber_g: g.fiber_g ?? 0, meal_category: g.meal_category ?? null,
          }));
          await client.query(
            `INSERT INTO glp1_recipes (food_id, client_id, yield_portions, ingredients)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (food_id) DO UPDATE
               SET yield_portions = EXCLUDED.yield_portions, ingredients = EXCLUDED.ingredients, updated_at = NOW()`,
            [foodId, clientId, r.yield_portions, JSON.stringify(ingredients)]
          );
        }
      }
      // Water and low-calorie drinks don't break a fast; anything with real calories does.
      if (items.some(it => it.kind === 'food' ? breaksFast(it.calories, true) : breaksFast(it.macros?.calories, false))) {
        await endFastAtEntry(client, clientId, logged_at);
      }
      await client.query('COMMIT');
      res.status(201).json({ saved: items.length, recipe: recipeResult });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('GLP-1 intake error:', err.message);
      res.status(500).json({ error: 'Failed to save intake' });
    } finally {
      client.release();
    }
  });

  // GET /profile — always returns a row shape, even before anything is saved
  router.get('/profile', auth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const result = await db.query(`SELECT * FROM glp1_profile WHERE client_id = $1`, [clientId]);
      res.json(result.rows[0] ?? {
        client_id: clientId, height_in: null, target_weight_lb: null, hydration_goal_oz: 100, protein_goal_g: null, countdown_target: null, countdown_label: null,
      });
    } catch (err) {
      console.error('GLP-1 profile fetch error:', err.message);
      res.status(500).json({ error: 'Failed to fetch profile' });
    }
  });

  // PUT /profile — body: { height_in, target_weight_lb, hydration_goal_oz, protein_goal_g }
  router.put('/profile', auth, async (req, res) => {
    const bad = validateProfile(req.body);
    if (bad) return res.status(400).json({ error: bad });
    try {
      const clientId = await getClientId(db, req);
      const { height_in, target_weight_lb, hydration_goal_oz, protein_goal_g, countdown_target, countdown_label } = req.body;
      const result = await db.query(
        `INSERT INTO glp1_profile (client_id, height_in, target_weight_lb, hydration_goal_oz, protein_goal_g, countdown_target, countdown_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (client_id) DO UPDATE SET
           height_in = EXCLUDED.height_in,
           target_weight_lb = EXCLUDED.target_weight_lb,
           hydration_goal_oz = EXCLUDED.hydration_goal_oz,
           protein_goal_g = EXCLUDED.protein_goal_g,
           countdown_target = EXCLUDED.countdown_target,
           countdown_label = EXCLUDED.countdown_label,
           updated_at = NOW()
         RETURNING *`,
        [clientId, height_in ?? null, target_weight_lb ?? null, hydration_goal_oz, protein_goal_g ?? null, countdown_target ?? null, countdown_label ?? null]
      );
      res.json(result.rows[0]);
    } catch (err) {
      console.error('GLP-1 profile save error:', err.message);
      res.status(500).json({ error: 'Failed to save profile' });
    }
  });

  // GET /usda-search?q=<term> — proxy to USDA FoodData Central; keeps the API key server-side.
  // Returns { results: [{ fdcId, description, serving, protein, fat, carbs, calories }] }
  router.get('/usda-search', auth, async (req, res) => {
    const q = (req.query.q ?? '').trim();
    if (!q || q.length > 200) return res.status(400).json({ error: 'q is required (200 chars max)' });
    const apiKey = process.env.USDA_API_KEY;
    if (!apiKey) return res.status(503).json({ error: 'USDA lookup is not configured on this server.' });
    try {
      const url = `https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(q)}&pageSize=10&dataType=SR%20Legacy,Survey%20(FNDDS),Foundation&api_key=${apiKey}`;
      const upstream = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!upstream.ok) return res.status(502).json({ error: 'USDA API returned an error.' });
      const data = await upstream.json();
      const PROTEIN = 1003, FAT = 1004, CARBS = 1005, ENERGY = 1008;
      const getNutrient = (nutrients, id) => {
        const n = nutrients?.find(n => n.nutrientId === id);
        return n ? Math.round(n.value * 10) / 10 : 0;
      };
      const results = (data.foods ?? []).map(f => ({
        fdcId: f.fdcId,
        description: f.description,
        serving: f.servingSize ? `${f.servingSize}${f.servingSizeUnit ?? 'g'}` : null,
        protein: getNutrient(f.foodNutrients, PROTEIN),
        fat: getNutrient(f.foodNutrients, FAT),
        carbs: getNutrient(f.foodNutrients, CARBS),
        calories: getNutrient(f.foodNutrients, ENERGY),
      }));
      res.json({ results });
    } catch (err) {
      console.error('USDA search error:', err.message);
      res.status(502).json({ error: 'Could not reach USDA. Try again.' });
    }
  });

  // ── Fasting sessions ──────────────────────────────────────────────────────

  router.get('/fasting/current', n8nAuth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const r = await db.query(
        `SELECT id, method_id, fast_hours, started_at, notify_at, notified_at
         FROM glp1_fasting_sessions
         WHERE client_id=$1 AND ended_at IS NULL
         ORDER BY started_at DESC LIMIT 1`,
        [clientId]
      );
      res.json({ session: r.rows[0] ?? null });
    } catch (err) {
      console.error('Fasting current error:', err.message);
      res.status(500).json({ error: 'Failed to fetch fasting session' });
    }
  });

  router.post('/fasting/start', n8nAuth, async (req, res) => {
    const { method_id, started_at } = req.body ?? {};
    if (!VALID_METHOD_IDS.includes(method_id)) return res.status(400).json({ error: 'Invalid method_id' });
    let startedAt = new Date();
    if (started_at) {
      const parsed = new Date(started_at);
      if (isNaN(parsed.getTime())) return res.status(400).json({ error: 'Invalid started_at timestamp' });
      if (parsed > new Date()) return res.status(400).json({ error: 'started_at cannot be in the future' });
      startedAt = parsed;
    }
    try {
      const clientId = await getClientId(db, req);
      // End any active session first
      await db.query(
        'UPDATE glp1_fasting_sessions SET ended_at=NOW() WHERE client_id=$1 AND ended_at IS NULL',
        [clientId]
      );
      const fastHours = METHOD_HOURS[method_id];
      const notifyAt = new Date(startedAt.getTime() + fastHours * 3_600_000);
      const r = await db.query(
        `INSERT INTO glp1_fasting_sessions (client_id, method_id, fast_hours, started_at, notify_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [clientId, method_id, fastHours, startedAt.toISOString(), notifyAt.toISOString()]
      );
      const session = r.rows[0];
      scheduleFastingTimer(db, session.id, clientId, session.notify_at, method_id);
      sendPushover('⏱ Fast Started', `Your ${fastHours}h ${method_id.replace('_', '/')} fast has begun. You'll be notified when it's complete.`).catch(() => {});
      res.status(201).json({ session });
    } catch (err) {
      console.error('Fasting start error:', err.message);
      res.status(500).json({ error: 'Failed to start fasting session' });
    }
  });

  router.post('/fasting/stop', n8nAuth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const r = await db.query(
        `UPDATE glp1_fasting_sessions SET ended_at=NOW()
         WHERE client_id=$1 AND ended_at IS NULL
         RETURNING id`,
        [clientId]
      );
      if (r.rows.length) {
        const sessionId = r.rows[0].id;
        const key = `${clientId}-${sessionId}`;
        const handle = fastingTimers.get(key);
        if (handle) { clearTimeout(handle); fastingTimers.delete(key); }
      }
      res.json({ stopped: r.rows.length > 0 });
    } catch (err) {
      console.error('Fasting stop error:', err.message);
      res.status(500).json({ error: 'Failed to stop fasting session' });
    }
  });

  // POST /fasting/test-pushover — sends a test notification and reports the result.
  router.post('/fasting/test-pushover', n8nAuth, async (req, res) => {
    try {
      const result = await sendPushover('🔔 Test', 'Pushover test from RedSquatch.');
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(502).json({ ok: false, status: null, error: err.message });
    }
  });

  // GET /fasting/quick-start — token-authenticated, no session required.
  // Opened from a Pushover notification button; returns a simple HTML page.
  router.get('/fasting/quick-start', async (req, res) => {
    const qs = s => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${s.title}</title><style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111;color:#eee;text-align:center;padding:1.5rem}h1{font-size:1.5rem;margin-bottom:.5rem}p{color:#aaa}</style></head><body><div><h1>${s.title}</h1><p>${s.body}</p></div></body></html>`;
    const envToken = process.env.FASTING_QUICK_START_TOKEN;
    if (!envToken || req.query.token !== envToken) {
      return res.status(403).send(qs({ title: '🚫 Not authorized', body: 'Invalid or missing token.' }));
    }
    const methodId = VALID_METHOD_IDS.includes(req.query.method) ? req.query.method : '16_8';
    const fastHours = METHOD_HOURS[methodId];
    try {
      const active = await db.query(
        'SELECT id, method_id, notify_at FROM glp1_fasting_sessions WHERE client_id=1 AND ended_at IS NULL AND notify_at > NOW() LIMIT 1'
      );
      if (active.rows.length) {
        const a = active.rows[0];
        const done = new Date(a.notify_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
        return res.send(qs({ title: '⏱ Already fasting', body: `Your ${a.method_id.replace('_', '/')} fast is already running — done around ${done} ET.` }));
      }
      await db.query('UPDATE glp1_fasting_sessions SET ended_at=NOW() WHERE client_id=1 AND ended_at IS NULL');
      const startedAt = new Date();
      const notifyAt = new Date(startedAt.getTime() + fastHours * 3_600_000);
      const r = await db.query(
        `INSERT INTO glp1_fasting_sessions (client_id, method_id, fast_hours, started_at, notify_at)
         VALUES (1, $1, $2, $3, $4) RETURNING *`,
        [methodId, fastHours, startedAt.toISOString(), notifyAt.toISOString()]
      );
      const session = r.rows[0];
      scheduleFastingTimer(db, session.id, 1, session.notify_at, methodId);
      sendPushover('⏱ Fast Started', `Your ${fastHours}h ${methodId.replace('_', '/')} fast has begun via quick-start.`).catch(() => {});
      const done = notifyAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
      res.send(qs({ title: '⏱ Fast started!', body: `Your ${fastHours}h ${methodId.replace('_', '/')} fast is running. Done around ${done} ET. You can close this tab.` }));
    } catch (err) {
      console.error('[Quick-start] error:', err.message);
      res.status(500).send(qs({ title: '⚠️ Error', body: 'Something went wrong. Please start your fast manually.' }));
    }
  });

  router.get('/fasting/history', auth, async (req, res) => {
    const { from, to } = req.query;
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    try {
      const clientId = await getClientId(db, req);
      let query, params;
      if (from && to && dateRe.test(from) && dateRe.test(to)) {
        query = `SELECT id, method_id, fast_hours, started_at, ended_at, notified_at
                 FROM glp1_fasting_sessions
                 WHERE client_id=$1 AND started_at::date BETWEEN $2 AND $3
                 ORDER BY started_at DESC`;
        params = [clientId, from, to];
      } else {
        query = `SELECT id, method_id, fast_hours, started_at, ended_at, notified_at
                 FROM glp1_fasting_sessions
                 WHERE client_id=$1 AND started_at >= NOW() - INTERVAL '14 days'
                 ORDER BY started_at DESC`;
        params = [clientId];
      }
      const r = await db.query(query, params);
      res.json({ sessions: r.rows });
    } catch (err) {
      console.error('Fasting history error:', err.message);
      res.status(500).json({ error: 'Failed to fetch fasting history' });
    }
  });

  router.get('/fasting/plans', auth, async (req, res) => {
    const { from, to } = req.query;
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!from || !to || !dateRe.test(from) || !dateRe.test(to)) {
      return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required' });
    }
    try {
      const clientId = await getClientId(db, req);
      const r = await db.query(
        `SELECT plan_date::text, method_id, start_time::text, alert_enabled
         FROM glp1_fasting_plan
         WHERE client_id=$1 AND plan_date BETWEEN $2 AND $3
         ORDER BY plan_date`,
        [clientId, from, to]
      );
      res.json({ plans: r.rows });
    } catch (err) {
      console.error('Fasting plans get error:', err.message);
      res.status(500).json({ error: 'Failed to fetch plans' });
    }
  });

  router.put('/fasting/plans/:date', auth, async (req, res) => {
    const { date } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    const bad = validatePlan(req.body);
    if (bad) return res.status(400).json({ error: bad });
    try {
      const clientId = await getClientId(db, req);
      const { method_id, start_time, alert_enabled } = req.body;
      await db.query(
        `INSERT INTO glp1_fasting_plan (client_id, plan_date, method_id, start_time, alert_enabled)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (client_id, plan_date) DO UPDATE SET
           method_id=EXCLUDED.method_id, start_time=EXCLUDED.start_time,
           alert_enabled=EXCLUDED.alert_enabled, created_at=NOW()`,
        [clientId, date, method_id, start_time, alert_enabled]
      );
      if (alert_enabled) {
        schedulePlanAlert(clientId, date, start_time, method_id);
      } else {
        const key = `plan-${clientId}-${date}`;
        const h = planTimers.get(key);
        if (h) { clearTimeout(h); planTimers.delete(key); }
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Fasting plan put error:', err.message);
      res.status(500).json({ error: 'Failed to save plan' });
    }
  });

  router.delete('/fasting/plans/:date', auth, async (req, res) => {
    const { date } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    try {
      const clientId = await getClientId(db, req);
      await db.query('DELETE FROM glp1_fasting_plan WHERE client_id=$1 AND plan_date=$2', [clientId, date]);
      const key = `plan-${clientId}-${date}`;
      const h = planTimers.get(key);
      if (h) { clearTimeout(h); planTimers.delete(key); }
      res.json({ ok: true });
    } catch (err) {
      console.error('Fasting plan delete error:', err.message);
      res.status(500).json({ error: 'Failed to delete plan' });
    }
  });

  router.get('/fasting/schedule', auth, async (req, res) => {
    try {
      const clientId = await getClientId(db, req);
      const r = await db.query('SELECT * FROM glp1_fasting_schedule WHERE client_id=$1', [clientId]);
      const row = r.rows[0] ?? { enabled: false, reminder_hour: 20, reminder_min: 0, fast_days: null };
      res.json({
        enabled: row.enabled,
        reminder_hour: row.reminder_hour,
        reminder_min: row.reminder_min,
        fast_days: row.fast_days ? JSON.parse(row.fast_days) : null,
      });
    } catch (err) {
      console.error('Fasting schedule get error:', err.message);
      res.status(500).json({ error: 'Failed to fetch schedule' });
    }
  });

  router.put('/fasting/schedule', auth, async (req, res) => {
    const bad = validateSchedule(req.body);
    if (bad) return res.status(400).json({ error: bad });
    try {
      const clientId = await getClientId(db, req);
      const { enabled, reminder_hour, reminder_min, fast_days } = req.body;
      const fastDaysJson = fast_days && fast_days.length > 0 ? JSON.stringify(fast_days) : null;
      await db.query(
        `INSERT INTO glp1_fasting_schedule (client_id, enabled, reminder_hour, reminder_min, fast_days, updated_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (client_id) DO UPDATE SET
           enabled=EXCLUDED.enabled, reminder_hour=EXCLUDED.reminder_hour,
           reminder_min=EXCLUDED.reminder_min, fast_days=EXCLUDED.fast_days,
           updated_at=NOW()`,
        [clientId, enabled, reminder_hour, reminder_min, fastDaysJson]
      );
      const row = { enabled, reminder_hour, reminder_min, fast_days: fastDaysJson };
      scheduleReminder(db, clientId, row);
      res.json({ ok: true });
    } catch (err) {
      console.error('Fasting schedule put error:', err.message);
      res.status(500).json({ error: 'Failed to save schedule' });
    }
  });

  return router;
}

module.exports = { runMigrations, makeRouter, rehydrateFastingTimers, rehydrateScheduleReminders, rehydratePlanAlerts };
