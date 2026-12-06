// App preferences (AsyncStorage) + the colour theme.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { prefs } from './prefs';
import type { FavPen, PageSizeId, PaperColor, PaperStyle, PenType, ShapeKind } from './model';

export type Sort = 'updated' | 'created' | 'title' | 'titleDesc' | 'updatedAsc' | 'createdAsc' | 'opened' | 'pages' | 'pagesAsc' | 'subject';
export type Settings = {
  theme: 'system' | 'light' | 'dark';
  view: 'grid' | 'list';
  sort: Sort;
  pencilOnly: boolean;      // fingers scroll, only Apple Pencil draws
  pencilSeen: boolean;      // turned pencilOnly on automatically once
  pressure: boolean;
  smoothing: number;        // 0..1
  holdToShape: boolean;
  penType: PenType;
  hlStraight: boolean;      // highlighter lines snap straight
  tabs: string[];           // open note tabs
  penColor: string; penWidth: number;
  hlColor: string; hlWidth: number;
  eraser: 'stroke' | 'partial' | 'hl'; eraserSize: number;
  textSize: number;
  recentColors: string[];
  shapeKind: ShapeKind;
  tapeColor: string;
  favPens: FavPen[];
  favs: FavTool[];            // the pens saved in the floating pen bar
  tk?: Record<string, Partial<ToolKit>>;
  toolOrder?: string[];      // the Toolbox: order of the tools
  toolHidden?: string[];     // and the ones taken off the toolbar
  measureMode?: 'ruler' | 'length' | 'area' | 'angle';
  measureScale?: { perPoint: number; unit: string };   // from Calibrate scale
  myTemplates?: string[];
  nibAngle?: number;         // calligraphy
  nibSteady?: boolean;
  autoPage?: boolean;        // a blank page appears when you write on the last one (on by default)
  showFavs?: boolean;        // that bar is on screen (on by default)
  lastTool?: InkTool;        // for the Pencil double-tap
  lassoBox?: boolean;        // the lasso draws a rectangle
  tapeSize?: number;         // 0 | 1 | 2
  textFont?: string;         // system | serif | mono | hand | round
  textBold?: boolean;
  textItalic?: boolean;
  textUnderline?: boolean;
  defaultPaper?: { style: PaperStyle; color: PaperColor; size?: PageSizeId };
  inkKind: InkTool;          // the PencilKit tool picked in the editor
  inkSize: number;           // 0 | 1 | 2
  penStyle: PenStyle;        // which pen the Pen tool uses
  textSizeIdx: number;       // 0 | 1 | 2
  focusLog?: Record<string, number>;   // minutes of finished focus timers, by day
  warmTint?: number;         // 0 off, 1 to 3: a warm tint over the page for reading at night
  days?: string[];           // the days a note was opened on (for the streak on Home), newest last
  accent?: string;           // the app's colour for buttons and selections (blue unless changed)
  iconTint?: 'slate' | 'black' | 'accent';   // what colour the toolbar's icons are
  toolScale?: number;        // toolbar size: 0.88 small, 1 regular, 1.15 large
  solidBars?: boolean;       // toolbars are solid white cards instead of glass
  shareClean?: boolean;      // toolbars are left out of screen sharing, mirroring and recordings (on unless turned off)
  homeStats?: boolean;       // the This week tiles on Home (off unless turned on)
  showDraw?: boolean;        // the Drawing Board appears on Home and in the sidebar (off unless turned on)
  showClassroom?: boolean;   // Classroom appears in the sidebar (off unless turned on)
  softTips?: boolean;        // pens start and end on a thin point instead of a round cap
  tidyOnLift?: boolean;      // smooth each stroke a little when the Pencil lifts (off unless turned on)
  tapUndo?: boolean;         // two-finger tap undoes, three-finger tap redoes (off unless turned on)
  bubble?: boolean;          // the movable quick button on the note (off unless turned on)
  bubbleAt?: { x: number; y: number };
  bubbleTools?: string[];    // what the quick button's strip holds, in order
  zoomOverclock?: boolean;   // pinch in to 1500% instead of 500% (off unless turned on)
  smoothMove: boolean;       // the tethered style: ink stays locked to the page while it scrolls and zooms
  fingerDraws: boolean;      // off: fingers scroll and zoom, only Apple Pencil writes
  inkStats?: boolean;        // numbers on the page: how fast the ink is
  icloud?: boolean;          // sync notes with iCloud (on unless turned off)
  driveSync?: boolean;       // on: a note is saved to the Quill folder in Google Drive when you leave it
  penNib?: PenNib;           // the Pen tool's nib (ballpoint unless changed)
  toolOn?: string[];         // quick tools (flag, scratchpad, timer, present, find) put on the toolbar; they start off
  toolFirstPage?: number;    // how many tools sit on the toolbar's first page (6 unless changed, 4 to 14)
  toolDock?: 'top' | 'bottom' | 'left' | 'right';   // which edge of the screen the toolbar sits on
  brushType?: 'brushpen' | 'feltTip' | 'crayon' | 'chisel' | 'watercolor' | 'spray' | 'charcoal' | 'pastel' | 'wax' | 'airbrush' | 'inkwash' | 'gel' | 'fineliner' | 'sketch' | 'flat' | 'hlchisel';
  shapeType?: 'line' | 'arrow' | 'double' | 'rect' | 'ellipse' | 'triangle' | 'righttri' | 'diamond' | 'hexagon' | 'parallelogram' | 'star' | 'check' | 'cross' | 'axes' | 'numline';
  shapeLock?: boolean;       // lines to 15 degree steps, square boxes, round circles
  shapeFill?: boolean;
  streamline?: number;       // 0 to 1: how much pens smooth the hand's wobble
  scribble?: boolean;        // Pencil handwriting in a text box turns into typing (on unless turned off)
  scratchOut?: boolean;      // scribbling back and forth over writing deletes it (off unless turned on)
  straightMarker?: boolean;  // straight highlighter (on unless turned off)
  wifiOnlySync?: boolean;    // iCloud holds off on cellular, syncs the moment Wi-Fi is back (on unless turned off)
  haptics?: boolean;         // little taps from the iPad on snaps and picks (on unless turned off)
  reduceMotion?: boolean;    // fades instead of slides, no bounces (off unless turned on)
  confirmDelete?: boolean;   // ask before a note is deleted (on unless turned off)
  pageNumbers?: boolean;     // a page number under each page (off unless turned on)
  keepAwake?: boolean;       // the screen stays on while a note is open (off unless turned on)
  driveFormat?: 'pdf' | 'quill' | 'both';   // what leaving a note sends to Google Drive (both unless changed)
  driveWifiOnly?: boolean;   // Drive backups wait for Wi-Fi (on unless turned off)
  autoBackup?: boolean;      // back up changed notes to Drive when the app goes to the background
  trashDays?: number;        // days Recently Deleted keeps a note: 7, 30, 90, or 0 for forever (30 unless changed)
  versionsKept?: number;     // earlier copies kept per note (10 unless changed)
  cardSize?: 'small' | 'medium' | 'large';   // note cards in the library grid
  cardInfo?: boolean;        // dates and page counts on note cards (on unless turned off)
  titleStyle?: 'date' | 'untitled' | 'datetime';   // what a new note is called
  yourName?: string;         // used in Home's greeting
  showJumpBack?: boolean;    // the Jump back in card on Home (on unless turned off)
  pencilTap?: 'system' | 'eraser' | 'last' | 'options';   // what the Apple Pencil double-tap does (the iPad's own setting unless changed)
  textScale?: number;        // 0.9 / 1 / 1.12 / 1.25: how big text in lists and Settings is
};
export type InkTool = 'pen' | 'pencil' | 'marker' | 'eraser' | 'lasso' | 'text' | 'tape' | 'laser' | 'hand' | 'calligraphy' | 'comment' | 'measure' | 'compass' | 'shape' | 'brush';
export type PenLine = 'even' | 'pressure' | 'dash' | 'dot';
/** What each tool remembers: its colours, three sizes (1-12) and line style. */
export type ToolKit = { colors: string[]; color: number; sizes: number[]; size: number; line: PenLine };
export type FavTool = { kind: 'pen' | 'marker'; style: PenStyle; color: string; size: number };
export type PenStyle = 'pen' | 'felt' | 'fountain' | 'pencil';
/** What the Pen tool writes with. */
export type PenNib = 'ball' | 'gel' | 'fineliner' | 'sketch' | 'felt';

export const DEFAULTS: Settings = {
  theme: 'system', view: 'grid', sort: 'updated',
  pencilOnly: false, pencilSeen: false, pressure: true, smoothing: 0.4, holdToShape: true, penType: 'fountain', hlStraight: true,
  tabs: [],
  penColor: '#111111', penWidth: 1.8,
  hlColor: '#FFE14D', hlWidth: 20,
  eraser: 'partial', eraserSize: 14,
  textSize: 18,
  recentColors: [],
  shapeKind: 'arrow',
  tapeColor: '#F7B731',
  favPens: [],
  favs: [
    { kind: 'pen', style: 'pen', color: '#111111', size: 1 },
    { kind: 'pen', style: 'pen', color: '#1E5EFF', size: 1 },
    { kind: 'pen', style: 'pen', color: '#E5322D', size: 1 },
    { kind: 'marker', style: 'pen', color: '#FFE14D', size: 1 },
  ],
  inkKind: 'pen', inkSize: 1, fingerDraws: false, smoothMove: true, penStyle: 'pen', textSizeIdx: 1,
  wifiOnlySync: true, haptics: true, reduceMotion: false, confirmDelete: true, pageNumbers: false, keepAwake: false,
  driveFormat: 'both', driveWifiOnly: true, trashDays: 30, versionsKept: 10, cardSize: 'medium', cardInfo: true,
  titleStyle: 'date', yourName: '', showJumpBack: true, pencilTap: 'system',
};

/** Settings > Reset: puts every preference back, but keeps your pens, favourites, templates and open tabs. */
export const RESET_KEEPS: (keyof Settings)[] = ['tabs', 'favPens', 'favs', 'tk', 'myTemplates', 'recentColors', 'pencilSeen', 'measureScale', 'lastTool'];

const KEY = 'inkpad.settings.v1';   // key kept from the app's first name (Inkpad) so settings survive the rename

type Ctx = { s: Settings; set: (patch: Partial<Settings>) => void; loaded: boolean };
const SettingsCtx = createContext<Ctx>({ s: DEFAULTS, set: () => {}, loaded: false });

/** The colours to choose the app's accent from. */
export const ACCENTS: { name: string; hex: string }[] = [
  { name: 'Blue', hex: '#007AFF' }, { name: 'Indigo', hex: '#5856D6' }, { name: 'Purple', hex: '#AF52DE' }, { name: 'Pink', hex: '#FF2D55' },
  { name: 'Red', hex: '#FF3B30' }, { name: 'Orange', hex: '#FF9500' }, { name: 'Green', hex: '#28A745' }, { name: 'Teal', hex: '#1B9AAA' }, { name: 'Graphite', hex: '#5B6370' },
];
// What the chosen style comes to. Kept here, outside React, so any piece of the app can read it while it draws.
let ACCENT = '#007AFF', ICON = '#3B4252';
/** The app's colour for buttons, selections and highlights. */
export const accent = () => ACCENT;
/** A faint wash of that colour, for the background of something selected. */
export const accentSoft = () => ACCENT + '22';
/** The colour of toolbar icons. */
export const ink = () => ICON;

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState(DEFAULTS);
  ACCENT = /^#[0-9A-Fa-f]{6}$/.test(s.accent ?? '') ? s.accent! : '#007AFF';
  ICON = s.iconTint === 'accent' ? ACCENT : s.iconTint === 'black' ? '#111111' : '#3B4252';
  prefs.trashDays = typeof s.trashDays === 'number' ? s.trashDays : 30;
  prefs.versionsKept = Math.max(2, Math.min(60, s.versionsKept ?? 10));
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(KEY).then((v) => {
      if (v) { try { setS({ ...DEFAULTS, ...JSON.parse(v) }); } catch {} }
    }).catch(() => {}).finally(() => setLoaded(true));
  }, []);

  const set = useCallback((patch: Partial<Settings>) => {
    setS((prev) => {
      const next = { ...prev, ...patch };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => { AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => {}); }, 300);
      return next;
    });
  }, []);

  const v = useMemo(() => ({ s, set, loaded }), [s, set, loaded]);
  return <SettingsCtx.Provider value={v}>{children}</SettingsCtx.Provider>;
}

export const useSettings = () => useContext(SettingsCtx);

export type Theme = {
  dark: boolean;
  bg: string; side: string; card: string; elev: string; text: string; sub: string; faint: string;
  line: string; accent: string; accentText: string; danger: string; desk: string; bar: string; chip: string;
};

const LIGHT: Theme = {
  dark: false, bg: '#FFFFFF', side: '#F4F4F6', card: '#FFFFFF', elev: '#FFFFFF', text: '#1C1C1E', sub: '#636366', faint: '#8E8E93',
  line: '#E5E5EA', accent: '#007AFF', accentText: '#FFFFFF', danger: '#FF3B30', desk: '#EBEBEF', bar: '#F9F9FB', chip: '#EFEFF4',
};
const DARK: Theme = {
  dark: true, bg: '#000000', side: '#161618', card: '#1C1C1E', elev: '#2C2C2E', text: '#F2F2F7', sub: '#AEAEB2', faint: '#8E8E93',
  line: '#2C2C2E', accent: '#0A84FF', accentText: '#FFFFFF', danger: '#FF453A', desk: '#0A0A0B', bar: '#121214', chip: '#2C2C2E',
};

export function useTheme(): Theme {
  const { s } = useSettings();
  const sys = useColorScheme();
  // The app is light like the recordings, unless Dark is picked on purpose.
  const dark = s.theme === 'dark' && sys != null;
  const base = dark ? DARK : LIGHT;
  const hex = /^#[0-9A-Fa-f]{6}$/.test(s.accent ?? '') ? s.accent! : null;
  return useMemo(() => (hex ? { ...base, accent: hex } : base), [base, hex]);
}
