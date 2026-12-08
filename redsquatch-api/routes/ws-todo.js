'use strict';

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ws_todo_folders (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    name             TEXT        NOT NULL UNIQUE,
    drive_folder_id  TEXT,
    actions_file_id  TEXT,
    last_hash        TEXT,
    last_synced_at   TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ws_todo_folders_name ON ws_todo_folders(name)`,
  `CREATE TABLE IF NOT EXISTS ws_todo_items (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    folder_id   UUID        NOT NULL REFERENCES ws_todo_folders(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    title       TEXT        NOT NULL,
    notes       TEXT,
    done        BOOLEAN     NOT NULL DEFAULT FALSE,
    done_at     TIMESTAMPTZ,
    sort        NUMERIC     NOT NULL DEFAULT 0,
    source      TEXT        NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'drive')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ws_todo_items_folder  ON ws_todo_items(folder_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ws_todo_items_updated ON ws_todo_items(updated_at)`,
];

const SEED_FOLDERS = [
  'Other',
  'ChitraDash',
  'Natalie - SMR',
  'Tamara Sizer - Entitlements',
  'Chanika Ward',
  'Jira Work Intake - Stefany Webb',
  'Dataiku',
  'Incident Field',
  'eBonding',
  'Change',
];

const SEED_ITEMS = [
  { folder: 'Natalie - SMR',                   title: 'SMR follow-up with Natalie (12/8)' },
  { folder: 'Jira Work Intake - Stefany Webb',  title: 'Jira story waiting on Jake' },
  { folder: 'Jira Work Intake - Stefany Webb',  title: "Crystal's input on the Jira story" },
  { folder: 'Jira Work Intake - Stefany Webb',  title: 'Stefany Webb scrum tasks' },
  { folder: 'Tamara Sizer - Entitlements',      title: 'Tamara Sizer follow-up' },
  { folder: 'Chanika Ward',                     title: 'Chanika Ward Demand follow-up' },
  { folder: 'Dataiku',                          title: 'Dataiku email to Thomas Berg' },
  { folder: 'Incident Field',                   title: 'INC fields stories (D. Harris)' },
  { folder: 'eBonding',                         title: 'Follow up with Chitra' },
  { folder: 'eBonding',                         title: 'Start eBonding stories' },
  { folder: 'Change',                           title: 'Change stories with Bob Welch' },
  { folder: 'Other',                            title: 'Crystal 1:1 notes' },
  { folder: 'Other',                            title: "Frandy's work" },
  { folder: 'Other',                            title: 'Sweep of Actions.md files' },
];

async function runMigrations(db) {
  for (const sql of SCHEMA_STATEMENTS) {
    await db.query(sql);
  }

  for (const name of SEED_FOLDERS) {
    await db.query(
      `INSERT INTO ws_todo_folders (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
      [name]
    );
  }

  const { rows: [{ count }] } = await db.query(`SELECT COUNT(*) FROM ws_todo_items`);
  if (parseInt(count, 10) === 0) {
    for (let i = 0; i < SEED_ITEMS.length; i++) {
      const { folder, title } = SEED_ITEMS[i];
      await db.query(
        `INSERT INTO ws_todo_items (folder_id, title, sort)
         SELECT id, $1, $2 FROM ws_todo_folders WHERE name = $3`,
        [title, i, folder]
      );
    }
  }
}

function notifyN8n(folderName) {
  const url    = process.env.N8N_TODO_WEBHOOK_URL;
  const secret = process.env.WS_TODO_SECRET;
  if (!url || !secret) return;
  fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-ws-secret': secret },
    body:    JSON.stringify({ folder: folderName }),
  }).catch(err => console.error('[WS-TODO-WEBHOOK]', err.message));
}

function makeRouter(db) {
  const router = require('express').Router();

  function auth(req, res, next) {
    if (!req.session?.user) return res.status(401).json({ error: 'Unauthorized' });
    next();
  }

  function n8nAuth(req, res, next) {
    const secret = process.env.WS_TODO_SECRET;
    if (!secret || req.headers['x-ws-secret'] !== secret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
  }

  // GET /api/client/ws-todo/folders
  router.get('/folders', auth, async (req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, name, drive_folder_id, last_synced_at FROM ws_todo_folders ORDER BY name`
      );
      res.json({ folders: rows });
    } catch (err) {
      console.error('[WS-TODO] folders fetch error:', err.message);
      res.status(500).json({ error: 'Failed to fetch folders' });
    }
  });

  // GET /api/client/ws-todo/items[?since=ISO]
  // ?since= returns only items updated after that timestamp (for polling).
  // Without ?since= returns both items and folders.
  router.get('/items', auth, async (req, res) => {
    try {
      const { since } = req.query;
      const params = [];
      let whereClause = '';
      if (since) {
        params.push(since);
        whereClause = `WHERE i.updated_at > $1`;
      }

      const { rows: items } = await db.query(
        `SELECT i.id, i.folder_id, f.name AS folder_name, i.title, i.notes,
                i.done, i.done_at, i.sort, i.source, i.created_at, i.updated_at
         FROM ws_todo_items i
         JOIN ws_todo_folders f ON f.id = i.folder_id
         ${whereClause}
         ORDER BY f.name, i.sort, i.created_at`,
        params
      );

      if (since) return res.json({ items });

      const { rows: folders } = await db.query(
        `SELECT id, name, drive_folder_id FROM ws_todo_folders ORDER BY name`
      );
      res.json({ items, folders });
    } catch (err) {
      console.error('[WS-TODO] items fetch error:', err.message);
      res.status(500).json({ error: 'Failed to fetch items' });
    }
  });

  // POST /api/client/ws-todo/items
  router.post('/items', auth, async (req, res) => {
    const { folder_id, title, notes } = req.body || {};
    if (!folder_id || !title?.trim()) {
      return res.status(400).json({ error: 'folder_id and title are required' });
    }
    try {
      const { rows: [maxRow] } = await db.query(
        `SELECT COALESCE(MAX(sort), -1) + 1 AS next_sort FROM ws_todo_items WHERE folder_id = $1`,
        [folder_id]
      );
      const { rows: [item] } = await db.query(
        `INSERT INTO ws_todo_items (folder_id, title, notes, sort)
         VALUES ($1, $2, $3, $4)
         RETURNING id, folder_id, title, notes, done, done_at, sort, source, created_at, updated_at`,
        [folder_id, title.trim(), notes || null, maxRow.next_sort]
      );
      const { rows: [folder] } = await db.query(
        `SELECT name FROM ws_todo_folders WHERE id = $1`, [folder_id]
      );
      if (folder) notifyN8n(folder.name);
      res.status(201).json({ ...item, folder_name: folder?.name });
    } catch (err) {
      console.error('[WS-TODO] item create error:', err.message);
      res.status(500).json({ error: 'Failed to create item' });
    }
  });

  // PATCH /api/client/ws-todo/items/:id
  router.patch('/items/:id', auth, async (req, res) => {
    const { title, notes, done, folder_id, sort } = req.body || {};
    const setCols = [];
    const params  = [];

    if (title !== undefined) {
      params.push(title.trim());
      setCols.push(`title = $${params.length}`);
    }
    if (notes !== undefined) {
      params.push(notes);
      setCols.push(`notes = $${params.length}`);
    }
    if (folder_id !== undefined) {
      params.push(folder_id);
      setCols.push(`folder_id = $${params.length}`);
    }
    if (sort !== undefined) {
      params.push(sort);
      setCols.push(`sort = $${params.length}`);
    }
    if (done !== undefined) {
      params.push(!!done);
      const doneIdx = params.length;
      setCols.push(`done = $${doneIdx}`);
      setCols.push(`done_at = CASE WHEN $${doneIdx} THEN NOW() ELSE NULL END`);
    }

    if (setCols.length === 0) return res.status(400).json({ error: 'No fields to update' });

    params.push(req.params.id);
    try {
      const { rows } = await db.query(
        `UPDATE ws_todo_items
         SET ${setCols.join(', ')}, updated_at = NOW()
         WHERE id = $${params.length}
         RETURNING id, folder_id, title, notes, done, done_at, sort, source, created_at, updated_at`,
        params
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Item not found' });
      const item = rows[0];
      const { rows: [folder] } = await db.query(
        `SELECT name FROM ws_todo_folders WHERE id = $1`, [item.folder_id]
      );
      if (folder) notifyN8n(folder.name);
      res.json({ ...item, folder_name: folder?.name });
    } catch (err) {
      console.error('[WS-TODO] item update error:', err.message);
      res.status(500).json({ error: 'Failed to update item' });
    }
  });

  // DELETE /api/client/ws-todo/items/:id
  router.delete('/items/:id', auth, async (req, res) => {
    try {
      const { rows: [item] } = await db.query(
        `DELETE FROM ws_todo_items WHERE id = $1 RETURNING id, folder_id`,
        [req.params.id]
      );
      if (!item) return res.status(404).json({ error: 'Item not found' });
      const { rows: [folder] } = await db.query(
        `SELECT name FROM ws_todo_folders WHERE id = $1`, [item.folder_id]
      );
      if (folder) notifyN8n(folder.name);
      res.json({ success: true });
    } catch (err) {
      console.error('[WS-TODO] item delete error:', err.message);
      res.status(500).json({ error: 'Failed to delete item' });
    }
  });

  // POST /api/client/ws-todo/sync-in — called by n8n workflow 2
  // Body: { folder: string, drive_modified_at: ISO, items: [{ id?, title, notes, done }] }
  // Returns: { processed, skipped, new_ids: [{ index, id }] }
  //   new_ids lets n8n write UUIDs back into Drive for items that had none.
  router.post('/sync-in', n8nAuth, async (req, res) => {
    const { folder, drive_modified_at, items: incomingItems } = req.body || {};
    if (!folder || !Array.isArray(incomingItems)) {
      return res.status(400).json({ error: 'folder and items array required' });
    }
    try {
      let folderRow = null;
      const { rows: [found] } = await db.query(
        `SELECT id FROM ws_todo_folders WHERE name = $1`, [folder]
      );
      if (found) {
        folderRow = found;
      } else {
        await db.query(
          `INSERT INTO ws_todo_folders (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
          [folder]
        );
        const { rows: [newRow] } = await db.query(
          `SELECT id FROM ws_todo_folders WHERE name = $1`, [folder]
        );
        folderRow = newRow;
      }
      if (!folderRow) return res.status(500).json({ error: 'Failed to create folder' });

      const driveTs   = drive_modified_at ? new Date(drive_modified_at) : new Date();
      let processed   = 0;
      let skipped     = 0;
      const newIds    = [];

      for (let idx = 0; idx < incomingItems.length; idx++) {
        const { id: itemId, title, notes, done } = incomingItems[idx];

        if (itemId) {
          const { rows: [existing] } = await db.query(
            `SELECT updated_at FROM ws_todo_items WHERE id = $1`, [itemId]
          );
          if (existing && new Date(existing.updated_at) > driveTs) {
            skipped++;
            continue;
          }
          await db.query(
            `UPDATE ws_todo_items
             SET title = $1, notes = $2, done = $3,
                 done_at = CASE WHEN $3 AND done_at IS NULL THEN NOW()
                                WHEN NOT $3 THEN NULL
                                ELSE done_at END,
                 source = 'drive', updated_at = $4
             WHERE id = $5`,
            [title, notes || null, !!done, driveTs, itemId]
          );
          processed++;
        } else {
          const { rows: [created] } = await db.query(
            `INSERT INTO ws_todo_items (folder_id, title, notes, done, source, updated_at)
             VALUES ($1, $2, $3, $4, 'drive', $5)
             RETURNING id`,
            [folderRow.id, title, notes || null, !!done, driveTs]
          );
          newIds.push({ index: idx, id: created.id });
          processed++;
        }
      }

      await db.query(
        `UPDATE ws_todo_folders SET last_synced_at = NOW() WHERE name = $1`, [folder]
      );

      res.json({ processed, skipped, new_ids: newIds });
    } catch (err) {
      console.error('[WS-TODO] sync-in error:', err.message);
      res.status(500).json({ error: 'sync-in failed' });
    }
  });

  // ── n8n-only endpoints (x-ws-secret auth) ───────────────────────────────

  // GET /api/client/ws-todo/n8n/folder?folder=<name>
  // Returns folder metadata + all its items. Used by Workflow 1.
  router.get('/n8n/folder', n8nAuth, async (req, res) => {
    const { folder } = req.query;
    if (!folder) return res.status(400).json({ error: 'folder param required' });
    try {
      const { rows: [folderRow] } = await db.query(
        `SELECT id, name, drive_folder_id, actions_file_id, last_hash, last_synced_at
         FROM ws_todo_folders WHERE name = $1`,
        [folder]
      );
      if (!folderRow) return res.status(404).json({ error: 'Folder not found' });
      const { rows: items } = await db.query(
        `SELECT id, title, notes, done, sort, created_at, updated_at
         FROM ws_todo_items WHERE folder_id = $1 ORDER BY sort, created_at`,
        [folderRow.id]
      );
      res.json({ folder: folderRow, items });
    } catch (err) {
      console.error('[WS-TODO] n8n/folder error:', err.message);
      res.status(500).json({ error: 'Failed to fetch folder data' });
    }
  });

  // GET /api/client/ws-todo/n8n/folders
  // Returns all folder rows with sync metadata. Used by Workflow 2.
  router.get('/n8n/folders', n8nAuth, async (req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, name, drive_folder_id, actions_file_id, last_hash, last_synced_at
         FROM ws_todo_folders ORDER BY name`
      );
      res.json({ folders: rows });
    } catch (err) {
      console.error('[WS-TODO] n8n/folders error:', err.message);
      res.status(500).json({ error: 'Failed to fetch folders' });
    }
  });

  // PATCH /api/client/ws-todo/n8n/folder-meta
  // Updates sync metadata for a folder. Used by Workflows 1, 2, 3.
  // Body: { folder: string, last_hash?, actions_file_id?, drive_folder_id?, last_synced_at?: true }
  router.patch('/n8n/folder-meta', n8nAuth, async (req, res) => {
    const { folder, last_hash, actions_file_id, drive_folder_id, last_synced_at } = req.body || {};
    if (!folder) return res.status(400).json({ error: 'folder required' });
    const setCols = [];
    const params  = [];
    if (last_hash !== undefined) {
      params.push(last_hash);
      setCols.push(`last_hash = $${params.length}`);
    }
    if (actions_file_id !== undefined) {
      params.push(actions_file_id);
      setCols.push(`actions_file_id = $${params.length}`);
    }
    if (drive_folder_id !== undefined) {
      params.push(drive_folder_id);
      setCols.push(`drive_folder_id = $${params.length}`);
    }
    if (last_synced_at) {
      setCols.push(`last_synced_at = NOW()`);
    }
    if (setCols.length === 0) return res.status(400).json({ error: 'Nothing to update' });
    params.push(folder);
    try {
      await db.query(
        `UPDATE ws_todo_folders SET ${setCols.join(', ')} WHERE name = $${params.length}`,
        params
      );
      res.json({ ok: true });
    } catch (err) {
      console.error('[WS-TODO] n8n/folder-meta error:', err.message);
      res.status(500).json({ error: 'Failed to update folder metadata' });
    }
  });

  return router;
}

module.exports = { runMigrations, makeRouter };
