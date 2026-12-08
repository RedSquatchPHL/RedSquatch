'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronRight, Trash2, ChevronUp } from 'lucide-react';
import { API } from '@/lib/api';
import Bi from '@/components/tonatiuh/Bi';
import styles from '@/styles/ws-todo.module.css';

interface Folder {
  id: string;
  name: string;
  drive_folder_id: string | null;
}

interface TodoItem {
  id: string;
  folder_id: string;
  folder_name: string;
  title: string;
  notes: string | null;
  done: boolean;
  done_at: string | null;
  sort: number;
  source: string;
  created_at: string;
  updated_at: string;
}

type Filter = 'open' | 'done' | 'all';

export default function WsTodoPage() {
  const router = useRouter();
  const [checking, setChecking]   = useState(true);
  const [folders, setFolders]     = useState<Folder[]>([]);
  const [items, setItems]         = useState<TodoItem[]>([]);
  const [filter, setFilter]       = useState<Filter>('open');
  const [expanded, setExpanded]   = useState<Set<string>>(new Set());
  const [addingIn, setAddingIn]   = useState<string | null>(null); // folder_id
  const [addTitle, setAddTitle]   = useState('');
  const [errors, setErrors]       = useState<Record<string, string>>({});
  const addInputRef               = useRef<HTMLInputElement>(null);
  const lastPollRef               = useRef<string>(new Date().toISOString());

  // ── Auth ──────────────────────────────────────────────────────
  useEffect(() => {
    fetch(`${API}/api/client/session`, { credentials: 'include' })
      .then(r => r.json())
      .then(d => { if (!d.authenticated) router.push('/'); else setChecking(false); })
      .catch(() => router.push('/'));
  }, [router]);

  // ── Initial load ──────────────────────────────────────────────
  useEffect(() => {
    if (checking) return;
    fetch(`${API}/api/client/ws-todo/items`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return;
        setItems(d.items ?? []);
        setFolders(d.folders ?? []);
        lastPollRef.current = new Date().toISOString();
      })
      .catch(() => {});
  }, [checking]);

  // ── Polling (90-second Drive→Web pickup) ─────────────────────
  useEffect(() => {
    if (checking) return;
    const id = setInterval(() => {
      const since = lastPollRef.current;
      fetch(`${API}/api/client/ws-todo/items?since=${encodeURIComponent(since)}`, { credentials: 'include' })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          if (!d?.items?.length) return;
          lastPollRef.current = new Date().toISOString();
          setItems(prev => {
            const map = new Map(prev.map(i => [i.id, i]));
            for (const item of d.items) map.set(item.id, item);
            return Array.from(map.values());
          });
        })
        .catch(() => {});
    }, 90_000);
    return () => clearInterval(id);
  }, [checking]);

  // ── Focus add input ───────────────────────────────────────────
  useEffect(() => {
    if (addingIn) addInputRef.current?.focus();
  }, [addingIn]);

  // ── Helpers ───────────────────────────────────────────────────
  function setError(id: string, msg: string) {
    setErrors(e => ({ ...e, [id]: msg }));
    setTimeout(() => setErrors(e => { const n = { ...e }; delete n[id]; return n; }), 3500);
  }

  async function apiFetch(path: string, method: string, body?: unknown) {
    const res = await fetch(`${API}/api/client/ws-todo${path}`, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(await res.text());
    return res.status === 204 ? null : res.json();
  }

  // ── Toggle done ───────────────────────────────────────────────
  async function handleToggle(item: TodoItem) {
    const newDone = !item.done;
    setItems(prev => prev.map(i => i.id === item.id ? { ...i, done: newDone } : i));
    try {
      const updated = await apiFetch(`/items/${item.id}`, 'PATCH', { done: newDone });
      if (updated) setItems(prev => prev.map(i => i.id === item.id ? { ...i, ...updated } : i));
    } catch {
      setItems(prev => prev.map(i => i.id === item.id ? { ...i, done: item.done } : i));
      setError(item.id, 'Save failed — try again');
    }
  }

  // ── Save notes (on blur) ──────────────────────────────────────
  async function handleNotesSave(item: TodoItem, notes: string) {
    if (notes === (item.notes ?? '')) return;
    const prev = item.notes;
    setItems(p => p.map(i => i.id === item.id ? { ...i, notes } : i));
    try {
      await apiFetch(`/items/${item.id}`, 'PATCH', { notes });
    } catch {
      setItems(p => p.map(i => i.id === item.id ? { ...i, notes: prev } : i));
      setError(item.id, 'Notes save failed');
    }
  }

  // ── Move folder ───────────────────────────────────────────────
  async function handleMove(item: TodoItem, folder_id: string) {
    if (folder_id === item.folder_id) return;
    const folder_name = folders.find(f => f.id === folder_id)?.name ?? item.folder_name;
    const prevFolderId = item.folder_id;
    const prevFolderName = item.folder_name;
    setItems(p => p.map(i => i.id === item.id ? { ...i, folder_id, folder_name } : i));
    try {
      await apiFetch(`/items/${item.id}`, 'PATCH', { folder_id });
    } catch {
      setItems(p => p.map(i => i.id === item.id ? { ...i, folder_id: prevFolderId, folder_name: prevFolderName } : i));
      setError(item.id, 'Move failed');
    }
  }

  // ── Delete ────────────────────────────────────────────────────
  async function handleDelete(item: TodoItem) {
    if (!window.confirm(`Delete "${item.title}"?`)) return;
    setItems(prev => prev.filter(i => i.id !== item.id));
    try {
      await apiFetch(`/items/${item.id}`, 'DELETE');
    } catch {
      setItems(prev => [...prev, item]);
      setError(item.id, 'Delete failed');
    }
  }

  // ── Add item ──────────────────────────────────────────────────
  async function handleAdd(folder_id: string) {
    const title = addTitle.trim();
    if (!title) { setAddingIn(null); return; }
    const folder_name = folders.find(f => f.id === folder_id)?.name ?? '';
    const temp: TodoItem = {
      id: `temp-${Date.now()}`, folder_id, folder_name, title,
      notes: null, done: false, done_at: null, sort: 9999,
      source: 'web', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    setItems(prev => [...prev, temp]);
    setAddTitle('');
    setAddingIn(null);
    try {
      const created = await apiFetch('/items', 'POST', { folder_id, title });
      if (created) {
        setItems(prev => prev.map(i => i.id === temp.id ? { ...i, ...created } : i));
      }
    } catch {
      setItems(prev => prev.filter(i => i.id !== temp.id));
      setError(folder_id, 'Failed to add item');
    }
  }

  // ── Grouping ──────────────────────────────────────────────────
  const folderOrder = [...folders].sort((a, b) => {
    if (a.name === 'Other') return 1;
    if (b.name === 'Other') return -1;
    return a.name.localeCompare(b.name);
  });

  function visibleItems(folderId: string) {
    return items.filter(i => {
      if (i.folder_id !== folderId) return false;
      if (filter === 'open') return !i.done;
      if (filter === 'done') return i.done;
      return true;
    });
  }

  const openCount = items.filter(i => !i.done).length;
  const doneCount = items.filter(i => i.done).length;

  if (checking) {
    return (
      <div className={styles.page}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: 'rgba(255,250,240,0.7)' }}>
          Loading…
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}><Bi es="Trabajo" en="Work" title /></h1>
          <p className={styles.subheader}>
            <Bi es={`${openCount} pendiente${openCount === 1 ? '' : 's'}`} en={`${openCount} open`} inline />
            {doneCount > 0 && <> · <Bi es={`${doneCount} hecho${doneCount === 1 ? '' : 's'}`} en={`${doneCount} done`} inline /></>}
          </p>
        </div>
        <div className={styles.headerRight}>
          <div className={styles.filters}>
            {(['open', 'all', 'done'] as Filter[]).map(f => (
              <button
                key={f}
                className={`${styles.pill} ${filter === f ? styles.pillActive : ''}`}
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
              >
                <Bi es={f === 'open' ? 'Abierto' : f === 'done' ? 'Hecho' : 'Todo'} en={f === 'open' ? 'Open' : f === 'done' ? 'Done' : 'All'} inline />
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className={styles.sections}>
        {folderOrder.map(folder => {
          const vis = visibleItems(folder.id);
          const allInFolder = items.filter(i => i.folder_id === folder.id);
          const isAddingHere = addingIn === folder.id;

          return (
            <section key={folder.id} className={styles.section}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionName}>{folder.name}</span>
                <span className={styles.sectionCount}>
                  {filter === 'all'
                    ? allInFolder.length
                    : filter === 'open'
                    ? allInFolder.filter(i => !i.done).length
                    : allInFolder.filter(i => i.done).length}
                </span>
              </div>

              {vis.length === 0 && !isAddingHere && (
                <p className={styles.sectionEmpty}>
                  {filter === 'done' ? 'No done items' : 'Nothing here'}
                </p>
              )}

              {vis.map(item => {
                const isExpanded = expanded.has(item.id);
                return (
                  <div key={item.id} className={styles.item}>
                    <div className={styles.itemRow}>
                      <div className={styles.checkWrap}>
                        <input
                          type="checkbox"
                          className={styles.check}
                          checked={item.done}
                          onChange={() => handleToggle(item)}
                          aria-label={item.done ? `Mark "${item.title}" open` : `Mark "${item.title}" done`}
                        />
                      </div>
                      <div className={styles.itemBody}>
                        <span
                          className={`${styles.itemTitle} ${item.done ? styles.itemTitleDone : ''}`}
                          onClick={() => setExpanded(s => { const n = new Set(s); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n; })}
                        >
                          {item.title}
                        </span>
                        {errors[item.id] && <p className={styles.itemError}>{errors[item.id]}</p>}
                      </div>
                      <div className={styles.itemActions}>
                        <button
                          className={styles.actionBtn}
                          onClick={() => setExpanded(s => { const n = new Set(s); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n; })}
                          aria-label={isExpanded ? 'Collapse' : 'Expand notes'}
                          title={isExpanded ? 'Collapse' : 'Notes / Move'}
                        >
                          {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>
                        <button
                          className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
                          onClick={() => handleDelete(item)}
                          aria-label={`Delete "${item.title}"`}
                          title="Delete"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className={styles.expandArea}>
                        <textarea
                          className={styles.notesInput}
                          defaultValue={item.notes ?? ''}
                          placeholder="Notes…"
                          onBlur={e => handleNotesSave(item, e.currentTarget.value)}
                          rows={3}
                        />
                        <div className={styles.expandMeta}>
                          <span className={styles.metaLabel}>Folder</span>
                          <select
                            className={styles.folderSelect}
                            value={item.folder_id}
                            onChange={e => handleMove(item, e.target.value)}
                          >
                            {folderOrder.map(f => (
                              <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {errors[folder.id] && (
                <p className={styles.itemError} style={{ padding: '0.3rem 0.5rem' }}>{errors[folder.id]}</p>
              )}

              {/* Add item row */}
              {isAddingHere ? (
                <div className={styles.addRow}>
                  <input
                    ref={addInputRef}
                    className={styles.addInput}
                    value={addTitle}
                    onChange={e => setAddTitle(e.target.value)}
                    placeholder="New item…"
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleAdd(folder.id);
                      if (e.key === 'Escape') { setAddingIn(null); setAddTitle(''); }
                    }}
                    onBlur={() => { if (!addTitle.trim()) { setAddingIn(null); } }}
                  />
                  <button className={styles.addBtn} onClick={() => handleAdd(folder.id)}>Add</button>
                </div>
              ) : (
                <button className={styles.addTrigger} onClick={() => setAddingIn(folder.id)}>
                  + Add item
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
