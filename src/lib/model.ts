// The note data model. Everything a note holds is plain JSON so it can be
// saved as one file per note. Page coordinates are PDF points (1/72 inch),
// so ink lines up 1:1 with the PDF page when it is exported.

export type PenType = 'fountain' | 'ball' | 'brush' | 'marker' | 'pencil' | 'fine';
export type PaperStyle = 'blank' | 'lined' | 'narrow' | 'grid' | 'dotted' | 'cornell' | 'todo' | 'music' | 'iso' | import('./paper-more').MoreStyle;
export type PaperColor = 'white' | 'ivory' | 'yellow' | 'gray' | 'blue' | 'dark'
  | 'cream' | 'mint' | 'sage' | 'sky' | 'lavender' | 'pink' | 'peach' | 'sand' | 'kraft' | 'sepia' | 'slate' | 'midnight' | 'forest' | 'black';
/** Papers dark enough that black ink is shown light on them. */
export const isDarkPaper = (c: PaperColor) => c === 'dark' || c === 'slate' || c === 'midnight' || c === 'forest' || c === 'black';

export type Stroke = {
  id: string;
  kind: 'pen' | 'hl';
  color: string;
  w: number;            // base width in points
  pts: number[];        // flat [x, y, pressure, x, y, pressure, ...]
  pr?: 1;               // 1 = pressure values are real (Apple Pencil)
  pen?: PenType;        // pen style (missing = fountain)
  rt?: [string, number]; // written during recording [recording id, ms into it] (for replay)
  sm?: number;          // smoothing it was drawn with (0..1)
  c0?: 1; c1?: 1;       // start / end were cut by the eraser (no taper there)
  f?: 1;                // points are already filtered: drawn with the clean-input ink (inkOutline2)
};

export type TextItem = {
  id: string;
  x: number;
  y: number;
  w: number;            // wrap width
  text: string;
  size: number;
  color: string;
  sticker?: 1;          // an emoji sticker (no wrap box, drawn big)
};

export type ImageItem = { id: string; x: number; y: number; w: number; h: number; file: string };

/** Study tape: covers part of the page; tap it to reveal what's underneath. */
export type Tape = { id: string; x: number; y: number; w: number; h: number; color: string; shown?: 1 };

export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse';
export type FavPen = { type: PenType; color: string; width: number };

export type PageBg =
  | { kind: 'paper'; style: PaperStyle; color: PaperColor }
  | { kind: 'pdf'; file: string; index: number }   // file = a PDF inside the note folder
  | { kind: 'image'; file: string; orig?: string };   // orig = the photo before it was cleaned up

export type Page = {
  id: string;
  w: number;
  h: number;
  bg: PageBg;
  strokes: Stroke[];
  texts: TextItem[];
  images: ImageItem[];
  tapes?: Tape[];
  mark?: 1;              // bookmarked
};

export type LiveNote = { t: number; text: string };
export type Recording = { id: string; file: string; dur: number; created: number; transcript?: { t: number; text: string }[]; notes?: LiveNote[]; summary?: string; marks?: number[]; pauses?: [number, number][] };

/** Where in the sound a moment on the clock falls, in ms: time spent paused isn't in the recording. */
export function soundAt(r: Recording, clock: number) {
  let at = clock - r.created;
  for (const [start, len] of r.pauses ?? []) {
    if (clock >= start + len) at -= len;
    else if (clock > start) at -= clock - start;
  }
  return at;
}

/** The moment on the clock for a place in the sound, in ms. */
export function clockAt(r: Recording, sound: number) {
  let at = r.created + sound;
  for (const [start, len] of r.pauses ?? []) if (at >= start) at += len;
  return at;
}

export type NoteDoc = {
  v: 1;
  id: string;
  paper: { style: PaperStyle; color: PaperColor; size?: PageSizeId };
  pages: Page[];
  recordings?: Recording[];
};

export type NoteKind = 'paper' | 'pdf' | 'image';

export type NoteMeta = {
  id: string;
  title: string;
  folderId: string | null;
  created: number;
  updated: number;
  opened?: number;
  fav?: boolean;
  pin?: boolean;         // kept at the top of its list
  label?: string;        // a colour label shown on its card
  tags?: string[];       // words to find it by (search them as #tag)
  review?: { step: number; next: number };   // review reminders: which one, and when it is due
  flags?: string[];      // ids of the pages that carry a flag
  scratch?: string;      // the note's scratchpad
  pages: number;
  kind: NoteKind;
  link?: { id: string; secret: string; url: string; expires: number };   // shared link, if there is one
  thumb?: string;        // thumbnail file name inside the note folder
  text?: string;         // typed text, for search
  pdfText?: string;      // text inside imported PDFs, for search
  audio?: number;        // number of recordings
  hand?: string;         // handwriting and page words read by the iPad, for search
  said?: string;         // what was said in its recordings, for search
  trashed?: number;      // when it went to Recently Deleted
  hw?: Homework;         // the Classroom assignment this note is for
  drive?: { id: string; at: number }; // its PDF in the Quill folder in Google Drive, and when it was saved
  backup?: { id: string; at: number }; // its editable .quill copy in Drive › Quill › Backups, and when it was sent
  ts?: number;           // when anything about it last changed (for iCloud sync)
  last?: { page: number; at: number };  // the page it was left on
  mark?: number;         // a bookmarked page (0-based)
};

/** A Classroom assignment a note was made for (so it can be handed in). */
export type Homework = { key: string; courseId: string; id: string; course: string; title: string; link: string; due?: number };

export type Folder = { id: string; name: string; color: string; created: number; ts?: number; parent?: string | null; icon?: string };

/** Every folder inside `id`, however deep. */
export function folderDescendants(folders: Folder[], id: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => { for (const f of folders) if (f.parent === p && !out.includes(f.id)) { out.push(f.id); walk(f.id); } };
  walk(id);
  return out;
}
/** Folders in tree order (a subject, then what is inside it), with how deep each one is. */
export function folderTree(folders: Folder[]): { f: Folder; depth: number }[] {
  const ids = new Set(folders.map((f) => f.id));
  const by = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const out: { f: Folder; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const f of folders.filter((x) => (x.parent && ids.has(x.parent) ? x.parent : null) === parent).sort(by)) {
      if (seen.has(f.id)) continue;
      seen.add(f.id); out.push({ f, depth }); walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
/** "Biology › Unit 1 › Cells". */
export function folderPath(folders: Folder[], id: string | null | undefined): string {
  const names: string[] = [];
  let cur = folders.find((f) => f.id === id);
  for (let i = 0; cur && i < 12; i++) { names.unshift(cur.name); const pid: string | null | undefined = cur.parent; cur = pid ? folders.find((f) => f.id === pid) : undefined; }
  return names.join(' › ');
}
export const FOLDER_ICONS = ['📘', '🧪', '📐', '🌍', '🎨', '🎵', '💻', '📝', '⚽', '🧠', '🗣️', '⭐'];

/** gone: what was deleted and when, so an older copy in iCloud doesn't bring it back. */
export type Library = { v: 1; folders: Folder[]; notes: NoteMeta[]; gone?: Record<string, number> };

export const LETTER = { w: 612, h: 792 };

export type PageSizeId = 'letter' | 'a4' | 'landscape' | 'tall' | 'legal' | 'tabloid' | 'a3' | 'a5' | 'b5' | 'half' | 'square' | 'wide' | 'slide' | 'card' | 'a4land' | 'scroll';
export const PAGE_SIZES: { id: PageSizeId; name: string; w: number; h: number }[] = [
  { id: 'letter', name: 'Letter', w: 612, h: 792 },
  { id: 'a4', name: 'A4', w: 595, h: 842 },
  { id: 'landscape', name: 'Landscape', w: 792, h: 612 },
  { id: 'tall', name: 'Tall', w: 612, h: 1584 },   // two pages long, for long notes
  { id: 'legal', name: 'Legal', w: 612, h: 1008 },
  { id: 'tabloid', name: 'Tabloid', w: 792, h: 1224 },
  { id: 'a3', name: 'A3', w: 842, h: 1191 },
  { id: 'a5', name: 'A5', w: 420, h: 595 },
  { id: 'b5', name: 'B5', w: 499, h: 709 },
  { id: 'half', name: 'Half letter', w: 396, h: 612 },
  { id: 'square', name: 'Square', w: 700, h: 700 },
  { id: 'a4land', name: 'A4 landscape', w: 842, h: 595 },
  { id: 'wide', name: 'Widescreen', w: 960, h: 540 },
  { id: 'slide', name: 'Slide 4:3', w: 800, h: 600 },
  { id: 'card', name: 'Index card', w: 432, h: 288 },
  { id: 'scroll', name: 'Long scroll', w: 612, h: 3168 },   // four pages long
];
export const pageSizeOf = (id?: PageSizeId) => PAGE_SIZES.find((p) => p.id === id) ?? PAGE_SIZES[0];

let counter = 0;
export function uid(prefix = ''): string {
  counter = (counter + 1) % 1296;
  return prefix + Date.now().toString(36) + counter.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 6);
}

export function paperPage(style: PaperStyle, color: PaperColor, size = LETTER): Page {
  return { id: uid('p'), w: size.w, h: size.h, bg: { kind: 'paper', style, color }, strokes: [], texts: [], images: [] };
}

export function emptyNote(id: string, style: PaperStyle, color: PaperColor, size?: PageSizeId): NoteDoc {
  const sz = pageSizeOf(size);
  return { v: 1, id, paper: { style, color, size }, pages: [paperPage(style, color, { w: sz.w, h: sz.h })] };
}

export const FOLDER_COLORS = ['#E5484D', '#F76B15', '#FFC53D', '#30A46C', '#12A594', '#0090FF', '#6E56CF', '#D6409F', '#8D8D86',
  '#B42318', '#B54708', '#A16207', '#3F7D20', '#0E7490', '#1D4ED8', '#4C1D95', '#9D174D', '#1F2937'];

export const INK_COLORS = ['#111111', '#5A5F6B', '#1E5EFF', '#0AA35B', '#E5322D', '#F28C18', '#8E44EC', '#E0408A', '#0BB5C9', '#FFFFFF'];
export const HL_COLORS = ['#FFE14D', '#7CF27C', '#6FD3FF', '#FF8FD0', '#FFB45C', '#B9A1FF'];
export const PEN_WIDTHS = [1, 1.8, 2.8, 4.2, 6.5];
export const PEN_RANGE = [0.5, 24] as const;     // the size slider
export const HL_WIDTHS = [12, 20, 32];
export const HL_RANGE = [6, 64] as const;
export const ERASER_SIZES = [6, 14, 30];
export const TEXT_SIZES = [14, 18, 24, 32];
export const TAPE_COLORS = ['#F7B731', '#45AAF2', '#26DE81', '#FC5C65', '#A55EEA', '#4B4B4B'];
export const STICKERS = ['⭐', '✅', '❗', '❓', '💡', '📌', '🔥', '❤️', '👍', '🎯', '📝', '📅', '⚠️', '✏️', '🧠', '🚀', '😀', '🎉'];

// Doc text for search: every typed text box, trimmed.
export function docText(doc: NoteDoc): string {
  const parts: string[] = [];
  for (const p of doc.pages) for (const t of p.texts) if (!t.sticker && t.text.trim()) parts.push(t.text.trim());
  return parts.join(' ').slice(0, 2000);
}
