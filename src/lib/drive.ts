// Backing up to Google Drive: a "Quill" folder with one folder per subject for the PDF copies, and a
// "Backups" folder holding each note as an editable .quill file that can be restored on any iPad.
// A PDF or .quill is replaced when you save again, so the copy in Drive (and on
// quill-study.pages.dev/notes) stays up to date. Quill can only see the files it made (drive.file).
//
// Everything that happens is remembered in `useDrive()` (who is signed in, the last backup, the last
// error), so Settings can say plainly what is going on instead of failing silently.
import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

import { connect, connectedEmail, disconnect as googleDisconnect, token } from './classroom';
import { fsx } from './fsx';
import { networkKind } from './icloud';
import type { Library, NoteMeta } from './model';
import { loadDoc } from './noteio';
import { exportNoteQuill, importQuillFile, parseQuill, QUILL_EXT } from './quillfile';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDERS = 'inkpad/drive-folders.json';
const STATE_FILE = 'inkpad/drive-state.json';
export const NOTES_SITE = 'https://quill-study.pages.dev/notes';
const FOLDER = 'application/vnd.google-apps.folder';

// ---- What Settings shows ----

export type DriveState = {
  email: string | null;       // the Google account, or null when not signed in
  checked: boolean;           // the keychain has been read
  busy: boolean;
  what?: string;              // what it's doing right now
  done?: number; total?: number;
  at: number;                 // when the last backup finished fine (0 = never)
  lastCount: number;          // how many notes that backup sent
  error?: string;             // why the last try failed, in words
  relogin?: boolean;          // the error is "sign in again"
  failed: string[];           // titles of notes that didn't go up in the last run
};
let state: DriveState = { email: null, checked: false, busy: false, at: 0, lastCount: 0, failed: [] };
const listeners = new Set<() => void>();
const patch = (p: Partial<DriveState>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };
export const useDrive = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state);
export const getDrive = () => state;

let loaded = false;
/** Reads who is signed in and what happened last time. Cheap; call it whenever Settings opens. */
export async function refreshDrive(): Promise<DriveState> {
  if (!loaded) {
    loaded = true;
    try {
      const t = await fsx.readText(STATE_FILE);
      if (t) { const d = JSON.parse(t); patch({ at: Number(d.at) || 0, lastCount: Number(d.lastCount) || 0, error: d.error || undefined, relogin: !!d.relogin }); }
    } catch {}
  }
  patch({ email: await connectedEmail(), checked: true });
  return state;
}
const save = () => { fsx.writeText(STATE_FILE, JSON.stringify({ at: state.at, lastCount: state.lastCount, error: state.error, relogin: state.relogin })).catch(() => {}); };
const failWith = (e: any) => {
  const relogin = !!e?.relogin;
  patch({ error: relogin ? 'Your Google sign-in ran out. Sign in again to carry on backing up.' : String(e?.message ?? e), relogin });
  save();
};

/** Signs in (or in again) and clears the old error. */
export async function signIn(): Promise<string> {
  const email = await connect();
  patch({ email, error: undefined, relogin: false });
  save();
  return email;
}
export async function signOut() {
  await googleDisconnect();
  folders = null;
  patch({ email: null, error: undefined, relogin: false });
  save();
}

// ---- Talking to Drive ----

let folders: Record<string, string> | null = null;

async function req(url: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${await token()}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) } });
  if (r.status === 401 || r.status === 403) {
    const t = await r.text();
    const relogin = /insufficient|scope/i.test(t) || r.status === 401;
    throw Object.assign(new Error(relogin ? 'Quill needs permission to save to your Drive.' : /rate|quota/i.test(t) ? 'Google Drive is busy or full. Try again later.' : "Google Drive didn't allow that."), { relogin, status: r.status });
  }
  if (r.status === 404) throw Object.assign(new Error('Not found'), { status: 404 });
  if (!r.ok) throw new Error(`Google Drive didn't answer (${r.status}).`);
  return r.status === 204 ? null : r.json();
}

/** One lookup per folder at a time, so two saves at once can't make two "Quill" folders. */
const making = new Map<string, Promise<string>>();
function folder(name: string, parent: string): Promise<string> {
  const key = `${parent}/${name}`;
  let p = making.get(key);
  if (!p) { p = findOrMake(name, parent).finally(() => making.delete(key)); making.set(key, p); }
  return p;
}
async function findOrMake(name: string, parent: string): Promise<string> {
  if (!folders) { try { folders = JSON.parse((await fsx.readText(FOLDERS)) || '{}'); } catch { folders = {}; } }
  const key = `${parent}/${name}`;
  const known = folders![key];
  if (known) {
    try { const f = await req(`${API}/files/${known}?fields=id,trashed`); if (!f.trashed) return known; } catch (e: any) { if (e?.status !== 404) throw e; }
  }
  const q = `name='${name.replace(/'/g, "\\'")}' and mimeType='${FOLDER}' and '${parent}' in parents and trashed=false`;
  const found = await req(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`);
  const id = found.files?.[0]?.id ?? (await req(`${API}/files?fields=id`, { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).id;
  folders![key] = id;
  fsx.writeText(FOLDERS, JSON.stringify(folders)).catch(() => {});
  return id;
}

/** Makes sure you're signed in to Google (opens Google's sign-in once if not). */
export async function ensureGoogle() {
  if (!(await connectedEmail())) await signIn();
}

/** Puts one file into Drive, replacing the copy from last time when `existing` is given. */
async function putFile(path: string, o: { name: string; mime: string; dir: string[]; existing?: string; props: Record<string, string> }, quiet: boolean): Promise<string> {
  if (Platform.OS === 'web') throw new Error('Saving to Drive works on the iPad.');
  const run = async () => {
    let id = o.existing;
    if (id) {
      try { await req(`${API}/files/${id}?fields=id`, { method: 'PATCH', body: JSON.stringify({ name: o.name, appProperties: o.props }) }); }
      catch (e: any) { if (e?.status === 404) id = undefined; else throw e; }
    }
    if (!id) {
      let parent = 'root';
      for (const d of o.dir) parent = await folder(d, parent);
      id = (await req(`${API}/files?fields=id`, { method: 'POST', body: JSON.stringify({ name: o.name, mimeType: o.mime, parents: [parent], appProperties: o.props }) })).id as string;
    }
    const res = await new File(fsx.uri(path)).upload(`${UPLOAD}/files/${id}?uploadType=media`, {
      httpMethod: 'PATCH', headers: { authorization: `Bearer ${await token()}`, 'content-type': o.mime },
    });
    if (res.status >= 300) throw new Error(`Google Drive didn't take the file (${res.status}).`);
    return id;
  };
  try { return await run(); }
  catch (e: any) {
    if (!e?.relogin || quiet) throw e;   // a background save never pops up Google's sign-in
    await signIn();                      // asks Google for the new permission, then tries once more
    return run();
  }
}

/**
 * Saves a note's PDF into Drive › Quill › <subject>. Pass the id from last time
 * to replace that copy. Resolves with the Drive file id.
 */
export async function saveToDrive(pdfPath: string, title: string, subject: string, existing?: string, opts: { quiet?: boolean } = {}): Promise<string> {
  try {
    const id = await putFile(pdfPath, { name: `${title}.pdf`, mime: 'application/pdf', dir: subject === 'Notes' ? ['Quill'] : ['Quill', subject], existing, props: { quill: '1', subject } }, !!opts.quiet);
    patch({ at: Date.now(), error: undefined, relogin: false });
    save();
    return id;
  } catch (e) { failWith(e); throw e; }
}

/** Saves the editable copy of a note (the .quill file) into Drive › Quill › Backups. */
export async function saveQuillToDrive(path: string, title: string, existing?: string, opts: { quiet?: boolean } = {}): Promise<string> {
  return putFile(path, { name: `${title}.${QUILL_EXT}`, mime: 'application/octet-stream', dir: ['Quill', 'Backups'], existing, props: { quillBackup: '1' } }, !!opts.quiet);
}

// ---- Back up everything ----

let running: Promise<{ sent: number; failed: number }> | null = null;

/**
 * Sends every note that changed since its last backup, as an editable .quill file. Notes that are open
 * are written to disk first by the caller. Returns how many went up.
 */
export function backupAll(lib: { current: () => Library; updateNote: (id: string, p: Partial<NoteMeta>) => void }, opts: { wifiOnly?: boolean; force?: boolean; quiet?: boolean } = {}): Promise<{ sent: number; failed: number }> {
  if (running) return running;
  running = (async () => {
    if (Platform.OS === 'web') throw new Error('Backing up works on the iPad.');
    if (!(await connectedEmail())) {
      const e = Object.assign(new Error('Sign in to Google first.'), { relogin: true });
      failWith(e);
      throw e;
    }
    if (opts.wifiOnly) { const k = await networkKind(); if (k === 'cellular' || k === 'none') { patch({ error: k === 'none' ? 'No internet connection.' : 'Waiting for Wi-Fi (backups only use Wi-Fi).' }); return { sent: 0, failed: 0 }; } }
    const notes = lib.current().notes.filter((n) => !n.trashed && (opts.force || !n.backup || n.updated > n.backup.at));
    patch({ busy: true, what: 'Backing up', done: 0, total: notes.length, error: undefined, relogin: false, failed: [] });
    let sent = 0;
    const failed: string[] = [];
    let lastErr: any = null;
    for (const [i, n] of notes.entries()) {
      patch({ what: n.title || 'Note', done: i });
      try {
        const doc = await loadDoc(n.id);
        if (!doc) throw new Error('missing');
        const path = await exportNoteQuill(doc, n);
        const id = await saveQuillToDrive(path, (n.title || 'Note').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Note', n.backup?.id, { quiet: true });
        lib.updateNote(n.id, { backup: { id, at: Date.now() } });
        fsx.remove(path).catch(() => {});
        sent++;
      } catch (e: any) {
        lastErr = e;
        failed.push(n.title || 'Note');
        if (e?.relogin) break;             // every note would fail the same way
      }
    }
    const ok = failed.length === 0;
    patch({ busy: false, what: undefined, done: undefined, total: undefined, failed, ...(sent || ok ? { at: Date.now(), lastCount: sent } : {}) });
    if (!ok && lastErr) failWith(lastErr); else { patch({ error: undefined, relogin: false }); save(); }
    return { sent, failed: failed.length };
  })().catch((e) => { patch({ busy: false, what: undefined, done: undefined, total: undefined }); throw e; }).finally(() => { running = null; });
  return running;
}

// ---- Restore ----

export type DriveBackup = { id: string; name: string; modified: number };

/** The .quill backups in Drive, newest first. */
export async function listBackups(): Promise<DriveBackup[]> {
  const q = "appProperties has { key='quillBackup' and value='1' } and trashed=false";
  try {
    const d = await req(`${API}/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&pageSize=200&fields=files(id,name,modifiedTime)`);
    return (d.files ?? []).map((f: any) => ({ id: f.id, name: String(f.name).replace(/\.quill$/i, ''), modified: Date.parse(f.modifiedTime) || 0 }));
  } catch (e) { failWith(e); throw e; }
}

/** Brings one backup down as a new note. */
export async function restoreBackup(id: string, lib: Parameters<typeof importQuillFile>[1]) {
  const r = await fetch(`${API}/files/${id}?alt=media`, { headers: { authorization: `Bearer ${await token()}` } });
  if (!r.ok) throw new Error(`Google Drive didn't send that note (${r.status}).`);
  const qf = parseQuill(await r.text());
  if (!qf) throw new Error("That file isn't a Quill note.");
  return importQuillFile(qf, lib, { folderId: null });
}
