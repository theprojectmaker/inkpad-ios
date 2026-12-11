// Editor, laid out like the recordings of Notability: the page fills the screen and everything floats over it. Back on the left, the
// tools in the middle, insert / audio / undo / redo / more on the right; the tool's
// options on a card; an optional page sidebar; the ink canvas; panels beside it.
import { accent, accentSoft, ink } from '@/lib/settings';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type CanvasHandle, type CanvasPage, type CanvasState, type LegacyStroke, PAGE_GAP, QuillCanvas } from '@/components/quill-canvas';
import { AudioBar, ClassPanel, transcribe, useNoteAudio } from '@/components/audio-bar';
import { CommentSheet, firstLine } from '@/components/comment-sheet';
import { NoteTabs } from '@/components/note-tabs';
import { QuickBubble } from '@/components/quick-bubble';
import { Shield } from '@/components/shield';
import { ShareLinkSheet } from '@/components/share-link';
import { graphLines } from '@/lib/graph';
import { ToolIcon } from '@/components/tool-icons';
import { openTab, useTabs } from '@/lib/tabs';
import { summarize, useLiveNotes } from '@/lib/livenotes';
import { FindPanel } from '@/components/find-panel';
import { currentTool, NoteToolbar, StylePopover } from '@/components/note-toolbar';
import { Markdown } from '@/components/markdown';
import { PaperSheet } from '@/components/paper-sheet';
import { NotePicker, SideNote } from '@/components/side-note';
import { PageSidebar } from '@/components/page-sidebar';
import { StudyPanel } from '@/components/study-panel';
import { HandInSheet } from '@/components/classroom-parts';
import { Desmos } from '@/components/desmos';
import { ConfirmSheet, Glass, Icon, IconButton, MenuSheet, PromptSheet, Sheet, useToast } from '@/components/ui';
import { askStudy } from '@/lib/ai';
import { advanceReview, parseTags, REVIEW_DAYS, startReview } from '@/lib/extras';
import { copyText, readText, speak, stopSpeaking } from '@/lib/ondevice';
import { loadPageText, pageTextToSearch, readPages, snapPages } from '@/lib/handindex';
import { dueLabel, handIn as sendToClassroom, openAssignment } from '@/lib/classroom';
import { ensureGoogle, saveQuillToDrive, saveToDrive } from '@/lib/drive';
import { shareImage, sharePdf } from '@/lib/export';
import { fsx } from '@/lib/fsx';
import { unpack } from '@/lib/geom';
import { useLibrary } from '@/lib/library';
import { type NoteDoc, type NoteMeta, type Page, type PaperColor, type PaperStyle, paperPage, pageSizeOf, type Recording, uid, clockAt, soundAt } from '@/lib/model';
import { enhanceImage } from '@/lib/ondevice';
import { imagePages, listVersions, loadDoc, notePath, renderDir, restoreVersion, saveDoc, saveImage, saveVersion, scanPages } from '@/lib/noteio';
import { exportNoteQuill, QUILL_MIME, QUILL_UTI } from '@/lib/quillfile';
import { networkKind, setOpenNote } from '@/lib/icloud';
import { keepAwake } from '@/lib/ondevice';
import { canScan, scanEnhanced } from '@/lib/scan';
import { paperMarks, paperOf } from '@/lib/paper';
import { useSettings, useTheme } from '@/lib/settings';

const DRAWING = 'drawing.pkd';
const TEXTS = 'texts.json';
/** Absolute file path for the native side (fsx gives file:// uris). */
const absPath = (path: string) => decodeURIComponent(fsx.uri(path).replace(/^file:\/\//, ''));

function TopBtn({ icon, label, onPress, active, disabled }: { icon: string; label: string; onPress: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled} hitSlop={3}
      style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.3 : 1, backgroundColor: active ? 'rgba(0,122,255,0.14)' : pressed ? 'rgba(60,60,67,0.1)' : 'transparent' })}>
      <ToolIcon name={icon} size={20} color={active ? accent() : ink()} />
    </Pressable>
  );
}

/** Text cut to fit pages of typed notes. */
function pageChunks(text: string, perPage = 36, perLine = 70): string[] {
  const out: string[] = [];
  let cur: string[] = [], used = 0;
  for (const line of text.split('\n')) {
    const need = Math.max(1, Math.ceil(line.length / perLine));
    if (used + need > perPage && cur.length) { out.push(cur.join('\n')); cur = []; used = 0; }
    cur.push(line);
    used += need;
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

function canvasPages(id: string, doc: NoteDoc): CanvasPage[] {
  return doc.pages.map((p) => {
    if (p.bg.kind === 'paper') {
      const marks = paperMarks(p.bg.style, p.bg.color, p.w, p.h).map((m) => ('cx' in m
        ? { x: m.cx, y: m.cy, w: 0, h: 0, r: m.r, color: m.color }
        : { x: m.x, y: m.y, w: m.w, h: m.h, r: 0, color: m.color }));
      return { id: p.id, w: p.w, h: p.h, bg: paperOf(p.bg.color).bg, kind: 'paper', file: '', index: 0, marks };
    }
    return { id: p.id, w: p.w, h: p.h, bg: '#FFFFFF', kind: p.bg.kind, file: absPath(notePath(id, p.bg.file)), index: p.bg.kind === 'pdf' ? p.bg.index : 0, marks: [] };
  });
}

/** Ink from before the PencilKit canvas, moved into canvas coordinates (pages stacked, centred). */
function legacyInk(doc: NoteDoc): LegacyStroke[] {
  const W = Math.max(...doc.pages.map((p) => p.w));
  const out: LegacyStroke[] = [];
  let y = 0;
  for (const p of doc.pages) {
    const x = (W - p.w) / 2;
    for (const s of p.strokes) {
      const pts = unpack(s.pts);
      const flat: number[] = [];
      for (const q of pts) flat.push(q.x + x, q.y + y, Number.isFinite(q.p) ? q.p : 0.5);
      if (flat.length) out.push({ pts: flat, color: s.color, w: s.w, hl: s.kind === 'hl' });
    }
    y += p.h + PAGE_GAP;
  }
  return out;
}

export default function Editor() {
  const { id, handin, record } = useLocalSearchParams<{ id: string; handin?: string; record?: string }>();
  const t = useTheme();
  const ins = useSafeAreaInsets();
  const lib = useLibrary();
  const { toast, busy: tbusy } = useToast();
  const canvas = useRef<CanvasHandle>(null);
  const [doc, setDoc] = useState<NoteDoc | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const stopRun = useRef<Promise<void> | null>(null);
  const [legacy, setLegacy] = useState<LegacyStroke[]>([]);
  const [st, setSt] = useState<CanvasState>({ canUndo: false, canRedo: false, strokes: 0 });
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ruler, setRuler] = useState(false);
  const { s, set } = useSettings();
  const { width, height } = useWindowDimensions();
  const tool = useMemo(() => currentTool(s),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.inkKind, s.tk, s.eraser, s.lassoBox, s.textFont, s.textBold, s.textItalic, s.textUnderline, s.nibAngle, s.nibSteady, s.measureMode, s.brushType, s.shapeType, s.shapeLock, s.shapeFill, s.streamline, s.softTips]);
  const [menu, setMenu] = useState(false);
  const [opts, setOpts] = useState(false);     // the picked pen's options card (tap the pen again)
  const [sidebar, setSidebar] = useState(false);
  const [study, setStudy] = useState(false);
  const [calc, setCalc] = useState(false);       // Desmos beside the page (kept loaded once opened)
  const [calcLoaded, setCalcLoaded] = useState(false);
  const [page, setPage] = useState({ page: 0, count: 1 });
  const hop = useRef<{ from: number | null }>({ from: null });   // where the bookmark button last jumped from
  const [ver, setVer] = useState(0);            // bumps when ink changes (page thumbnails redraw)
  const [delPage, setDelPage] = useState<number | null>(null);
  const [handInPdf, setHandInPdf] = useState<{ path: string; title: string } | null>(null);
  const [insert, setInsert] = useState(false);
  const [audioOpen, setAudioOpen] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [delRec, setDelRec] = useState<string | null>(null);
  const [find, setFind] = useState(false);
  const [second, setSecond] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pageMenu, setPageMenu] = useState<number | null>(null);
  const [paperFor, setPaperFor] = useState<number | null>(null);
  const [jump, setJump] = useState(false);
  const [flagsOpen, setFlagsOpen] = useState(false);
  const [actions, setActions] = useState<{ busy: boolean; text: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [scratch, setScratch] = useState(false);
  const [scratchText, setScratchText] = useState('');
  const scratchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [present, setPresent] = useState(false);
  const [timerOpen, setTimerOpen] = useState(false);
  const [pageTools, setPageTools] = useState<null | 'menu' | 'stamps' | 'languages' | 'outline'>(null);
  const [toolOut, setToolOut] = useState<{ title: string; busy: boolean; text: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [details, setDetails] = useState(false);
  const [stickers, setStickers] = useState(false);
  const [guide, setGuide] = useState(false);
  const [guideY, setGuideY] = useState(260);
  const guideFrom = useRef(260);
  const guidePan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => setGuideY(Math.max(80, guideFrom.current + g.dy)),
    onPanResponderRelease: (_, g) => { guideFrom.current = Math.max(80, guideFrom.current + g.dy); },
  })).current;
  const [onBreak, setOnBreak] = useState(false);
  const [outline, setOutline] = useState<Record<string, string>>({});
  const [timerMin, setTimerMin] = useState(25);
  const [timerLeft, setTimerLeft] = useState(25 * 60);
  const [timerRun, setTimerRun] = useState(false);
  const [explain, setExplain] = useState<{ busy: boolean; text: string } | null>(null);
  const [selStyle, setSelStyle] = useState<{ color: string; width: number } | null>(null);
  const [comment, setComment] = useState<{ id: string; text: string } | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [commentsList, setCommentsList] = useState<{ id: string; text: string; page: number }[] | null>(null);
  const [zoomWin, setZoomWin] = useState(false);
  const [convert, setConvert] = useState<{ kind: string; busy: boolean; text: string } | null>(null);
  const [calibrate, setCalibrate] = useState<null | { need: boolean; length?: number }>(null);
  const [calValue, setCalValue] = useState('');
  const [calUnit, setCalUnit] = useState('Feet');
  const [versions, setVersions] = useState(false);
  const [viewMenu, setViewMenu] = useState(false);
  const [canvasKey, setCanvasKey] = useState(0);
  const [exportMenu, setExportMenu] = useState(false);
  const [pageMore, setPageMore] = useState(false);
  const [studyMenu, setStudyMenu] = useState(false);
  const audio = useNoteAudio(id, toast);
  const [notesMode, setNotesMode] = useState(false);
  const tabs = useTabs();
  const [tabsOpen, setTabsOpen] = useState(false);
  useEffect(() => { openTab(id); }, [id]);
  const pageOf = useCallback(() => pageNow.current, []);
  const live = useLiveNotes(notesMode && !!audio.rec, id, canvas, pageOf, absPath);
  // Leaving the text tool finishes the text being typed.
  useEffect(() => { if (s.inkKind !== 'text') canvas.current?.endTextEdit(); }, [s.inkKind]);
  const meta = lib.lib.notes.find((n) => n.id === id);

  useEffect(() => {
    let live = true;
    (async () => {
      const d = await loadDoc(id);
      if (!live) return;
      if (!d) { toast("This note couldn't be opened."); router.back(); return; }
      if (!fsx.exists(notePath(id, DRAWING))) setLegacy(legacyInk(d));
      setDoc(d);
      // Back where it was left, so there is no scrolling down to find the place.
      const back = lib.meta(id)?.last?.page;
      if (back && back > 0 && back < d.pages.length) setTimeout(() => { if (live) canvas.current?.scrollToPage(back); }, 700);
      // Opening a note that's due counts as reviewing it; the next review is further out.
      const m = lib.meta(id);
      const patch: Partial<NoteMeta> = { opened: Date.now() };
      if (m?.review && m.review.next <= Date.now()) {
        const a = advanceReview(m.review);
        patch.review = a.review;
        toast(a.days ? `Review done. The next one is in ${a.days} ${a.days === 1 ? 'day' : 'days'}.` : 'Review done. That was the last one.');
      }
      setScratchText(m?.scratch ?? '');
      const day = new Date().toISOString().slice(0, 10);
      if (!(s.days ?? []).includes(day)) set({ days: [...(s.days ?? []), day].slice(-400) });
      lib.updateNote(id, patch);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const pages = useMemo(() => (doc ? canvasPages(id, doc) : []), [doc, id]);

  // A fresh thumbnail for the library, made when you leave the note (making it
  // while writing drew every page on the main thread and froze the ink).
  const thumbStale = useRef(false);
  const makeThumb = useCallback(async () => {
    const name = `thumb_${Date.now().toString(36)}.jpg`;
    try {
      if (!(await canvas.current?.snapshot(absPath(notePath(id, name)), 360))) return;
      const old = lib.meta(id)?.thumb;
      lib.updateNote(id, { thumb: name, updated: Date.now() });
      // Only drop the old picture once the library points at the new one.
      await lib.flush();
      if (old && old !== name) fsx.remove(notePath(id, old));
    } catch {}
  }, [id, lib]);

  const changed = useRef(false);          // written on since it was opened (or last saved to Drive)
  const pageNow = useRef(0);
  pageNow.current = page.page;
  const dirtyPages = useRef(new Set<number>());   // written on since they were last read for search
  // Re-renders only when undo/redo availability flips: re-drawing this screen
  // after every stroke made the next stroke start late.
  const onChange = useCallback((e: { nativeEvent: CanvasState }) => {
    const n = e.nativeEvent;
    setSt((p) => (p.canUndo === n.canUndo && p.canRedo === n.canRedo ? p : n));
    changed.current = true;
    thumbStale.current = true;
    dirtyPages.current.add(pageNow.current);
    setOpts((o) => (o ? false : o));
  }, []);

  /** The note as a PDF (named after the note), ready to share or upload. */
  const makePdf = async () => {
    try { await canvas.current?.save(); } catch {}
    const title = (meta?.title || 'Note').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Note';
    const path = `inkpad/out/${title}.pdf`;
    await canvas.current?.exportPdf(absPath(path));
    return { path, title };
  };

  const subject = () => lib.lib.folders.find((f) => f.id === meta?.folderId)?.name ?? 'Notes';

  /** Saves (or updates) this note in Google Drive › Quill › subject. */
  const uploadPdf = async (pdf: { path: string; title: string }, quiet = false) => {
    const driveId = await saveToDrive(pdf.path, pdf.title, subject(), lib.meta(id)?.drive?.id, { quiet });
    lib.updateNote(id, { drive: { id: driveId, at: Date.now() } });
    changed.current = false;
  };
  const saveDrive = async (quiet = false) => {
    if (busy) return;
    setBusy(true);
    try {
      await ensureGoogle();
      await uploadPdf(await makePdf());
      if (!quiet) toast(`Saved to Google Drive › Quill › ${subject()}`);
    } catch (e) {
      if (String((e as Error)?.message) !== 'cancelled') toast("Couldn't save to Drive: " + String((e as Error)?.message ?? e));
    } finally { setBusy(false); }
  };

  const leaving = useRef(false);
  const back = () => leave();
  // Opening: the note grows into place. Closing or switching tab: it settles back the moment you tap,
  // while the saving goes on behind it, then hands over to the next screen.
  const shown = useSharedValue(0);
  // A swoosh: the note sweeps in from the right, fast at first and settling gently, and sweeps back out the same way.
  useEffect(() => { shown.value = withTiming(1, { duration: 460, easing: Easing.bezier(0.16, 1, 0.3, 1) }); }, [shown]);
  const openStyle = useAnimatedStyle(() => {
    const k = Math.max(0, Math.min(1, shown.value));
    return { opacity: Math.min(1, k * 1.8), borderRadius: 28 * (1 - k), overflow: 'hidden', transform: [{ translateX: width * 0.32 * (1 - k) }, { scale: 0.94 + 0.06 * k }] };
  });
  useEffect(() => { setOpenNote(id); return () => setOpenNote(null); }, [id]);
  // Settings > keep the screen on while a note is open.
  useEffect(() => {
    if (!s.keepAwake) return;
    keepAwake(true);
    return () => keepAwake(false);
  }, [s.keepAwake]);

  const leave = async (to?: string) => {
    if (leaving.current) return;
    leaving.current = true;
    shown.value = withTiming(0, { duration: 300, easing: Easing.bezier(0.5, 0, 0.75, 0) });
    // Recording, or just stopped: its notes and pages have to land before the note closes.
    try { if (audio.rec) await stopRecording(); else if (stopRun.current) await stopRun.current; } catch {}
    try { await canvas.current?.save(); } catch {}
    if (changed.current) saveVersion(id).catch(() => {});
    // The library picture, the pictures for handwriting search and the Drive PDF are all drawn off the main
    // thread, from the note as it is at this moment, and carry on after it has closed. They are only started
    // here: waiting for them left a blank screen for seconds on a long note.
    let have: Awaited<ReturnType<typeof loadPageText>> = {};
    try { have = await loadPageText(id); } catch {}
    const thumbRun = thumbStale.current || !meta?.thumb ? makeThumb() : Promise.resolve();
    thumbStale.current = false;
    const unread = doc ? doc.pages.flatMap((p, i) => (have[p.id] || p.bg.kind !== 'image' ? [] : [i])).slice(0, 3) : [];
    const shotsRun = doc
      ? snapPages(id, doc, [...new Set([...dirtyPages.current, ...unread])], canvas.current, absPath).catch(() => [])
      : Promise.resolve([]);
    const fmt = s.driveFormat ?? 'both';
    const wantPdf = changed.current && ((s.driveSync && fmt !== 'quill') || (!!meta?.drive && fmt !== 'quill'));
    const wantQuill = changed.current && !!s.driveSync && fmt !== 'pdf' && !!doc && !!meta;
    const pdfRun: Promise<{ path: string; title: string } | null> = wantPdf ? makePdf().catch(() => null) : Promise.resolve(null);
    // Long enough for those to have been handed to the canvas (it is about to go); a short note is simply done by then.
    await Promise.race([Promise.all([thumbRun, shotsRun, pdfRun]), new Promise((r) => setTimeout(r, 400))]);
    if (to) router.replace(`/note/${to}`);
    else if (router.canGoBack()) router.back(); else router.replace('/');
    const online = async () => !(s.driveWifiOnly !== false) || ['wifi', 'wired', 'other'].includes(await networkKind().catch(() => 'other'));
    pdfRun.then(async (pending) => { if (pending && (await online())) return uploadPdf(pending, true); })
      .catch(() => toast("Couldn't update the copy in Google Drive. See Settings > Sync & Backup."));
    if (wantQuill && doc && meta) {
      const m = meta, d = doc;
      Promise.resolve().then(async () => {
        if (!(await online())) return;
        const path = await exportNoteQuill(d, m);
        const idq = await saveQuillToDrive(path, (m.title || 'Note').replace(/[\/:*?"<>|]+/g, ' ').trim() || 'Note', m.backup?.id, { quiet: true });
        lib.updateNote(id, { backup: { id: idq, at: Date.now() } });
        fsx.remove(path).catch(() => {});
      }).catch(() => {});
    }
    shotsRun.then((shots) => {
      if (shots.length && doc) return readPages(id, shots).then((t) => lib.updateNote(id, { hand: pageTextToSearch(t, doc.pages.map((p) => p.id)) }));
    }).catch(() => {});
  };

  /** Puts new pages right after page `after` (or at the end); ink below them moves down. */
  const insertPages = async (add: Page[], after?: number) => {
    if (!doc || !add.length) return;
    let at = after == null || after >= doc.pages.length - 1 ? doc.pages.length : after + 1;
    const first = at;
    const list = [...doc.pages];
    // One shift for all of them: each page is its height plus the gap between pages.
    if (at < list.length) await canvas.current?.insertPageSpace(at - 1, add.reduce((h, p) => h + p.h + PAGE_GAP, 0) - PAGE_GAP);
    list.splice(at, 0, ...add);
    at += add.length;
    const next = { ...doc, pages: list };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { pages: next.pages.length, updated: Date.now() });
    setVer((v) => v + 1);
    return first;
  };

  /** Scanned paper or photos as new pages after the one you're on. */
  const addPictures = async (from: 'scan' | 'photos') => {
    try {
      let add: Page[] = [];
      if (from === 'scan') {
        const scans = await scanEnhanced((m) => tbusy(m || null));
        tbusy(scans.length ? 'Adding your pages…' : null);
        add = await scanPages(id, scans);
      } else {
        const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, quality: 1, selectionLimit: 20 });
        if (!r.canceled) add = await imagePages(id, r.assets.map((x) => x.uri));
      }
      tbusy(null);
      if (!add.length || !doc) return;
      // The first one goes on the page you're on if nothing's on it, otherwise on the next
      // page if that's empty; only then does it take a new page.
      let target = -1;
      for (const i of [page.page, page.page + 1]) {
        const q = doc.pages[i];
        if (q?.bg.kind === 'paper' && (await canvas.current?.pageIsEmpty(i))) { target = i; break; }
      }
      let first: number | undefined;
      if (target >= 0) {
        const old = doc.pages[target];
        const delta = add[0].h - old.h;
        if (delta) await canvas.current?.resizePage(target, delta);
        // Pages after the filled one go in right behind it.
        const rest = add.slice(1);
        const restH = rest.reduce((h, p) => h + p.h + PAGE_GAP, 0);
        if (rest.length && target < doc.pages.length - 1) await canvas.current?.insertPageSpace(target, restH - PAGE_GAP, delta);
        const pages = [...doc.pages];
        pages.splice(target, 1, { ...add[0], id: old.id + 's' }, ...rest);
        const next = { ...doc, pages };
        setDoc(next);
        await saveDoc(next);
        lib.updateNote(id, { pages: pages.length, updated: Date.now() });
        setVer((v) => v + 1);
        first = target;
      } else {
        first = await insertPages(add, page.page);
      }
      toast(add.length === 1 ? `On page ${(first ?? 0) + 1}` : `${add.length} pages added`);
      if (first != null) { const f = first; setTimeout(() => canvas.current?.scrollToPage(f), 400); }
    } catch (e) { tbusy(null); toast("Couldn't add that: " + String((e as Error)?.message ?? e)); }
  };

  /** A blank page like the one it follows, added at the end or right after page `after`. */
  const addPage = async (after?: number, quiet = false) => {
    if (!doc) return;
    const last = doc.pages[after ?? doc.pages.length - 1];
    const size = last && last.bg.kind === 'paper' ? { w: last.w, h: last.h } : pageSizeOf(doc.paper.size);
    const style = last?.bg.kind === 'paper' ? last.bg.style : doc.paper.style;
    const color = last?.bg.kind === 'paper' ? last.bg.color : doc.paper.color;
    const p: Page = paperPage(style, color, { w: size.w, h: size.h });
    const at = after == null || after >= doc.pages.length - 1 ? doc.pages.length : after + 1;
    if (at < doc.pages.length) await canvas.current?.insertPageSpace(at - 1, p.h);
    const next = { ...doc, pages: [...doc.pages.slice(0, at), p, ...doc.pages.slice(at)] };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { pages: next.pages.length, updated: Date.now() });
    setVer((v) => v + 1);
    if (!quiet) toast(at === next.pages.length - 1 ? `Page ${at + 1} added at the end` : `New page ${at + 1} inserted`);
  };

  const share = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const title = (meta?.title || 'Note').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Note';
      const path = `inkpad/out/${title}.pdf`;
      await canvas.current?.exportPdf(absPath(path));
      await sharePdf(path, title);
    } catch (e) {
      toast("Couldn't make the PDF: " + String((e as Error)?.message ?? e));
    } finally { setBusy(false); }
  };

  /** The note as a .quill file: opens fully editable on another iPad (ink and all). */
  const shareQuill = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try { await canvas.current?.save(); } catch {}
      const d = docRef.current ?? (await loadDoc(id));
      const m = lib.meta(id);
      if (!d || !m) throw new Error('note not ready');
      const path = await exportNoteQuill(d, m);
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
      await Sharing.shareAsync(fsx.uri(path), { mimeType: QUILL_MIME, UTI: QUILL_UTI, dialogTitle: m.title || 'Note' });
    } catch (e) {
      toast("Couldn't make the Quill file: " + String((e as Error)?.message ?? e));
    } finally { setBusy(false); }
  };

  /** The note as a PDF, into the share sheet: pick Classroom, the assignment, Turn in. */
  const handIn = async () => {
    if (busy || !meta?.hw) return;
    setBusy(true);
    try {
      try { await canvas.current?.save(); } catch {}
      const title = meta.hw.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Homework';
      const path = `inkpad/out/${title}.pdf`;
      await canvas.current?.exportPdf(absPath(path));
      setHandInPdf({ path, title });
    } catch (e) {
      toast("Couldn't hand in: " + String((e as Error)?.message ?? e));
    } finally { setBusy(false); }
  };
  // Came from the assignment page's "Hand in": start once the page has loaded.
  const autoHandIn = useRef(false);
  useEffect(() => {
    if (handin === '1' && doc && meta?.hw && !autoHandIn.current) { autoHandIn.current = true; const tm = setTimeout(handIn, 900); return () => clearTimeout(tm); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handin, doc, meta?.hw]);

  /** Quality enhancer: a photo or scan page gets even white paper, crisp writing and less grain. */
  const enhancePage = async (i: number, mode: 'color' | 'document' = 'color') => {
    const p = doc?.pages[i];
    if (!doc || !p || p.bg.kind !== 'image' || busy) return;
    setBusy(true);
    tbusy('Cleaning up this page…');
    try {
      // Always works from the original photo, so cleaning up twice never makes it worse.
      const old = p.bg.file, source = p.bg.orig ?? old, name = `img_${uid()}.jpg`;
      await enhanceImage(fsx.uri(notePath(id, source)), fsx.uri(notePath(id, name)), mode);
      const next = { ...doc, pages: doc.pages.map((q, k) => (k === i ? { ...q, bg: { kind: 'image' as const, file: name, orig: source } } : q)) };
      setDoc(next);
      await saveDoc(next);
      lib.updateNote(id, { updated: Date.now() });
      setVer((v) => v + 1);
      if (old !== source && !next.pages.some((q) => q.bg.kind === 'image' && (q.bg.file === old || q.bg.orig === old))) fsx.remove(notePath(id, old));
      toast(mode === 'document' ? `Page ${i + 1} is now black and white` : `Page ${i + 1} cleaned up`);
    } catch (e) { toast("Couldn't improve that page: " + String((e as Error)?.message ?? e)); }
    finally { tbusy(null); setBusy(false); }
  };

  /** Puts a cleaned-up page back to the photo it came from. */
  const restorePhoto = async (i: number) => {
    const p = doc?.pages[i];
    if (!doc || !p || p.bg.kind !== 'image' || !p.bg.orig) return;
    const old = p.bg.file, file = p.bg.orig;
    const next = { ...doc, pages: doc.pages.map((q, k) => (k === i ? { ...q, bg: { kind: 'image' as const, file } } : q)) };
    setDoc(next);
    await saveDoc(next);
    setVer((v) => v + 1);
    if (!next.pages.some((q) => q.bg.kind === 'image' && (q.bg.file === old || q.bg.orig === old))) fsx.remove(notePath(id, old));
    toast(`Page ${i + 1} is back to the original`);
  };

  const removePage = async (i: number) => {
    if (!doc || doc.pages.length < 2) return;
    await canvas.current?.deletePage(i);
    const next = { ...doc, pages: doc.pages.filter((_, k) => k !== i) };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { pages: next.pages.length, updated: Date.now() });
    setVer((v) => v + 1);
    toast(`Page ${i + 1} deleted`);
  };

  // ----- audio -----
  const recordings = doc?.recordings ?? [];
  const startRecording = async (toNotes = false) => {
    setNotesMode(toNotes);
    live.reset();
    if (await audio.start()) {
      setAudioOpen(true);
      audio.unload();
      if (toNotes) { closePanels(); setTranscriptOpen(true); }
    }
  };
  const stopRecording = () => {
    const work = finishRecording().finally(() => { stopRun.current = null; });
    stopRun.current = work;
    return work;
  };
  const finishRecording = async () => {
    const r = await audio.stop();
    if (!r || !docRef.current) return;
    const atStop = docRef.current;
    let rec = r;
    let pagesToAdd: Page[] = [];
    let writes: { at: number; text: string }[] = [];
    if (notesMode) {
      tbusy('Writing your notes…');
      const notes = await live.finish();
      const summary = await summarize(notes).catch(() => '');
      rec = { ...r, notes, summary };
      if (summary) {
        // They go on the empty last page if there is one, and on new pages after that.
        const when = new Date(r.created).toLocaleDateString([], { month: 'long', day: 'numeric' });
        const chunks = pageChunks(`Class notes, ${when}\n\n${summary}`);
        const lastAt = atStop.pages.length - 1;
        const lastFree = atStop.pages[lastAt]?.bg.kind === 'paper' && !!(await canvas.current?.pageIsEmpty(lastAt).catch(() => false));
        const from = lastFree ? lastAt : atStop.pages.length;
        const size = pageSizeOf(atStop.paper.size);
        pagesToAdd = chunks.slice(lastFree ? 1 : 0).map(() => paperPage('blank', atStop.paper.color, { w: size.w, h: size.h }));
        writes = chunks.map((text, i) => ({ at: from + i, text }));
      }
      tbusy(null);
    }
    const latest = docRef.current ?? atStop;
    const list = [...(latest.recordings ?? []), rec];
    const next = { ...latest, recordings: list, pages: [...latest.pages, ...pagesToAdd] };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { audio: list.length, pages: next.pages.length, said: list.flatMap((x) => (x.transcript ?? []).map((l) => l.text)).join(' ').slice(0, 12000) });
    setVer((v) => v + 1);
    audio.load(rec);
    if (writes.length) {
      await new Promise((ok) => setTimeout(ok, 500));   // the canvas has to have the new pages first
      for (const w of writes) await canvas.current?.addPageText(w.at, w.text);
      toast(`Your notes are on page ${writes[0].at + 1}.`);
    }
  };
  const setRecordings = async (list: Recording[]) => {
    if (!docRef.current) return;
    const next = { ...docRef.current, recordings: list };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { audio: list.length, said: list.flatMap((r) => (r.transcript ?? []).map((l) => l.text)).join(' ').slice(0, 12000) });
  };
  const deleteRecording = async (rid: string) => {
    const r = recordings.find((x) => x.id === rid);
    if (audio.loaded?.id === rid) audio.unload();
    await setRecordings(recordings.filter((x) => x.id !== rid));
    if (r) fsx.remove(notePath(id, r.file));
  };
  const makeTranscript = async () => {
    const r = audio.loaded;
    if (!r || transcribing) return;
    setTranscribing(true);
    try {
      const lines = await transcribe(id, r);
      await setRecordings((docRef.current?.recordings ?? []).map((x) => (x.id === r.id ? { ...x, transcript: lines } : x)));
      audio.load({ ...r, transcript: lines });
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
    finally { setTranscribing(false); }
  };
  const hear = (r: Recording, seconds: number) => {
    setAudioOpen(true);
    audio.load(r);
    // A moment before, so the start of the sentence isn't lost.
    setTimeout(() => { audio.seek(Math.max(0, seconds * 1000 - 1500)); audio.play(); }, 180);
  };
  // Note Replay: ink written later in the recording shows faintly until it's reached.
  const cur = audio.loaded;
  const position = cur ? audio.status.currentTime : 0;
  const replaying = !!cur && audioOpen && !audio.rec && (audio.status.playing || position > 0.1);
  useEffect(() => {
    if (replaying && cur) canvas.current?.setReplay(clockAt(cur, position * 1000) / 1000, cur.created / 1000, clockAt(cur, cur.dur) / 1000);
    else canvas.current?.setReplay(-1, 0, 0);
  }, [replaying, cur, position]);

  // ----- pages -----
  const savePages = async (pages: Page[]) => {
    if (!doc) return;
    const next = { ...doc, pages };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { pages: pages.length, updated: Date.now() });
    setVer((v) => v + 1);
  };
  const movePage = async (i: number, to: number) => {
    if (!doc || to < 0 || to >= doc.pages.length) return;
    await canvas.current?.movePage(i, to);
    const list = [...doc.pages];
    const [p] = list.splice(i, 1);
    list.splice(to, 0, p);
    await savePages(list);
    toast(`Now page ${to + 1}`);
  };
  const duplicatePage = async (i: number) => {
    if (!doc) return;
    await canvas.current?.duplicatePage(i);
    const list = [...doc.pages];
    list.splice(i + 1, 0, { ...doc.pages[i], id: uid('p') });
    await savePages(list);
    toast(`Page ${i + 2} is a copy of page ${i + 1}`);
  };
  const shareCurrentPage = async (i: number) => {
    try {
      const path = `${renderDir(id)}/page_${i + 1}.jpg`;
      if (!(await canvas.current?.pageThumb(i, absPath(path), 1224))) throw new Error('no picture');
      await shareImage(path);
    } catch (e) { toast("Couldn't share that page: " + String((e as Error)?.message ?? e)); }
  };

  // ----- things placed on the page -----
  const placePhoto = async (from: 'library' | 'camera') => {
    try {
      let uri = '';
      if (from === 'camera') {
        const p = await ImagePicker.requestCameraPermissionsAsync();
        if (!p.granted) { toast('Allow the camera for Quill in Settings.'); return; }
        const r = await ImagePicker.launchCameraAsync({ quality: 0.9 });
        if (!r.canceled) uri = r.assets[0]?.uri ?? '';
      } else {
        const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
        if (!r.canceled) uri = r.assets[0]?.uri ?? '';
      }
      if (!uri) return;
      const im = await saveImage(id, uri);
      set({ inkKind: 'lasso', lastTool: s.inkKind });
      await canvas.current?.addPicture(im.file, im.w, im.h);
    } catch (e) { toast("Couldn't add that photo: " + String((e as Error)?.message ?? e)); }
  };
  const paste = async () => {
    set({ inkKind: 'lasso', lastTool: s.inkKind === 'lasso' ? s.lastTool : s.inkKind });
    setOpts(false);
    await canvas.current?.paste();
  };
  const onSelectionAction = async (e: { nativeEvent: { action: string; id?: string; path?: string; text?: string; width?: number; height?: number } }) => {
    const { action, path, text } = e.nativeEvent;
    if (action === 'message' && text) toast(text);
    else if (action === 'zoomClosed') setZoomWin(false);
    else if (action === 'convert' && path) {
      const kind = text ?? 'text';
      setConvert({ kind, busy: true, text: '' });
      try {
        let out = '';
        if (kind === 'text') out = (await readText('file://' + path)).map((l) => l.text).join('\n');
        else {
          const question = kind === 'math'
            ? 'Copy this handwritten math exactly as typed text, using plain Unicode math symbols like ², √, ×, ÷, π. Only the math, nothing else.'
            : 'Read this handwritten function and give only the equation to graph, written like y = x^2 + 1. Nothing else.';
          out = (await askStudy('ask', ['file://' + path], { question, action: 'verbatim' })).text?.trim() ?? '';
        }
        setConvert({ kind, busy: false, text: out || "Couldn't read any writing there." });
      } catch (err) { setConvert({ kind, busy: false, text: String((err as Error)?.message ?? err) }); }
    }
    else if (action === 'measured') {
      const scale = s.measureScale;
      const mode = text;
      const w = e.nativeEvent.width ?? 0, h = e.nativeEvent.height ?? 0;
      if (!scale) { setCalValue(''); setCalibrate({ need: false, length: mode === 'area' ? w : w }); }
      else if (mode === 'area') toast(`${(w * scale.perPoint * h * scale.perPoint).toFixed(2)} square ${scale.unit.toLowerCase()}`);
      else toast(`${(w * scale.perPoint).toFixed(2)} ${scale.unit.toLowerCase()}`);
    }
    else if (action === 'comment' && e.nativeEvent.id) setComment({ id: e.nativeEvent.id, text: text ?? '' });
    else if (action === 'style') setSelStyle({ color: text ?? '#000000', width: e.nativeEvent.width ?? 2 });
    else if (action === 'share' && path) Sharing.shareAsync('file://' + path, { mimeType: 'image/jpeg', UTI: 'public.jpeg' }).catch(() => {});
    else if (action === 'explain' && path) {
      setExplain({ busy: true, text: '' });
      try {
        const r = await askStudy('explain', ['file://' + path]);
        setExplain({ busy: false, text: r.text ?? 'No answer came back.' });
      } catch (err) { setExplain({ busy: false, text: String((err as Error)?.message ?? err) }); }
    }
  };
  // The Apple Pencil's double-tap does what's set for it in the iPad's Settings.
  const onPencilTap = (e: { nativeEvent: { action: string } }) => {
    const kind = s.inkKind ?? 'pen';
    // Settings can overrule the iPad's own double-tap setting.
    const a = s.pencilTap && s.pencilTap !== 'system' ? ({ eraser: 'eraser', last: 'previous', options: 'options' } as const)[s.pencilTap] : e.nativeEvent.action;
    if (a === 'eraser') {
      if (kind === 'eraser') set({ inkKind: s.lastTool && s.lastTool !== 'eraser' ? s.lastTool : 'pen', lastTool: 'eraser' });
      else set({ inkKind: 'eraser', lastTool: kind });
    } else if (a === 'previous') set({ inkKind: s.lastTool && s.lastTool !== kind ? s.lastTool : kind === 'pen' ? 'eraser' : 'pen', lastTool: kind });
    else if (a === 'options') setOpts((v) => !v);
  };
  // Came from Home's Record a lecture: start once the page is up.
  const autoRecord = useRef(false);
  useEffect(() => {
    if (record === '1' && doc && !autoRecord.current) { autoRecord.current = true; setAudioOpen(true); startRecording(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, doc]);
  useEffect(() => { if (!focus) setPresent(false); }, [focus]);
  // The page the note was left on is remembered (a moment after you stop moving).
  useEffect(() => {
    if (!doc || page.page === (lib.meta(id)?.last?.page ?? 0)) return;
    const t = setTimeout(() => lib.updateNote(id, { last: { page: page.page, at: Date.now() } }), 1500);
    return () => clearTimeout(t);
  }, [page.page, doc, id, lib]);

  // The bookmark button: first press marks this page. After that a press jumps to the mark; a press on the
  // mark goes back to where you came from, so two pages can be flipped between.
  const mark = meta?.mark;
  const bookmark = () => {
    if (mark == null || mark >= page.count) {
      lib.updateNote(id, { mark: page.page });
      toast(`Page ${page.page + 1} bookmarked`);
      return;
    }
    if (page.page === mark) {
      const back = hop.current.from;
      if (back != null && back < page.count) { canvas.current?.scrollToPage(back); hop.current.from = mark; }
      else toast(`This is your bookmark (page ${mark + 1}). Scroll elsewhere, then tap to come back.`);
      return;
    }
    hop.current.from = page.page;
    canvas.current?.scrollToPage(mark);
  };
  const clearMark = () => { lib.updateNote(id, { mark: undefined }); hop.current.from = null; toast('Bookmark removed'); };
  const curPageId = doc?.pages[page.page]?.id;
  const flagged = !!(curPageId && meta?.flags?.includes(curPageId));
  const flaggedPages = (doc?.pages ?? []).map((p, i) => ({ p, i })).filter(({ p }) => meta?.flags?.includes(p.id));
  useEffect(() => {
    if (!timerRun) return;
    const i = setInterval(() => setTimerLeft((l) => (l <= 1 ? 0 : l - 1)), 1000);
    return () => clearInterval(i);
  }, [timerRun]);
  useEffect(() => {
    if (!timerRun || timerLeft !== 0) return;
    if (onBreak) {
      setOnBreak(false);
      setTimerRun(false);
      setTimerLeft(timerMin * 60);
      toast('Break over. Ready when you are.');
      return;
    }
    // A finished session counts toward today's focus time on Home, and a five-minute break starts.
    const day = new Date().toISOString().slice(0, 10);
    set({ focusLog: { ...(s.focusLog ?? {}), [day]: (s.focusLog?.[day] ?? 0) + timerMin } });
    setOnBreak(true);
    setTimerLeft(5 * 60);
    toast(`${timerMin} minutes done. Take five.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerLeft, timerRun]);
  const nextLength = () => { const lens = [15, 25, 45, 60]; const n = lens[(lens.indexOf(timerMin) + 1) % lens.length]; setTimerMin(n); setTimerLeft(n * 60); setTimerRun(false); };
  const toggleFlag = () => {
    if (!curPageId) return;
    const cur = meta?.flags ?? [];
    lib.updateNote(id, { flags: flagged ? cur.filter((x) => x !== curPageId) : [...cur, curPageId] });
    toast(flagged ? `Flag removed from page ${page.page + 1}` : `Page ${page.page + 1} flagged`);
  };
  const saveScratch = (v: string) => {
    setScratchText(v);
    if (scratchTimer.current) clearTimeout(scratchTimer.current);
    scratchTimer.current = setTimeout(() => lib.updateNote(id, { scratch: v }), 600);
  };
  // Reads this page and lists what has to be done, as a checklist.
  const findActions = async () => {
    setActions({ busy: true, text: '' });
    try {
      const rel = `${renderDir(id)}/actions.jpg`;
      const ok = await canvas.current?.pageThumb(page.page, absPath(rel), 1100);
      if (!ok) throw new Error("Couldn't read the page.");
      const r = await askStudy('ask', [fsx.uri(rel)], { question: "List every to-do, task, deadline or follow-up written on this page as a checklist, one per line, each starting with '- [ ] '. Keep the writer's own words. If there are none, reply exactly: No action items on this page." });
      setActions({ busy: false, text: (r.text ?? '').trim() });
    } catch (e) { setActions({ busy: false, text: String((e as Error)?.message ?? e) }); }
  };
  // ---- Page tools: things done with what is written on the page in view.
  const pagePicture = async () => {
    const rel = `${renderDir(id)}/tool.jpg`;
    const ok = await canvas.current?.pageThumb(page.page, absPath(rel), 1400);
    if (!ok) throw new Error("Couldn't read the page.");
    return fsx.uri(rel);
  };
  const pageWords = async () => (await readText(await pagePicture())).map((l) => l.text).join('\n').trim();
  const copyPageText = async () => {
    try {
      const text = await pageWords();
      if (!text) { toast("Couldn't find any writing on this page."); return; }
      copyText(text);
      toast(`Copied ${text.split('\n').length} lines as text`);
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
  };
  const copyNoteText = async () => {
    if (!doc) return;
    const count = Math.min(doc.pages.length, 40);
    const parts: string[] = [];
    try {
      for (let i = 0; i < count; i++) {
        tbusy(`Reading page ${i + 1} of ${count}…`);
        const rel = `${renderDir(id)}/tool.jpg`;
        if (!(await canvas.current?.pageThumb(i, absPath(rel), 1400))) continue;
        const text = (await readText(fsx.uri(rel))).map((l) => l.text).join('\n').trim();
        if (text) parts.push(count > 1 ? `Page ${i + 1}\n${text}` : text);
      }
    } catch (e) { tbusy(null); toast(String((e as Error)?.message ?? e)); return; }
    tbusy(null);
    if (!parts.length) { toast("Couldn't find any writing in this note."); return; }
    copyText(parts.join('\n\n'));
    toast(`Copied the text of ${parts.length} ${parts.length === 1 ? 'page' : 'pages'}${doc.pages.length > count ? ' (the first 40)' : ''}`);
  };
  const readAloud = async () => {
    if (reading) { stopSpeaking(); setReading(false); return; }
    try {
      const text = await pageWords();
      if (!text) { toast("Couldn't find any writing on this page."); return; }
      setReading(true);
      speak(text);
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
  };
  useEffect(() => () => { stopSpeaking(); }, []);
  const askPage = async (title: string, question: string) => {
    setToolOut({ title, busy: true, text: '' });
    try {
      const r = await askStudy('ask', [await pagePicture()], { question });
      setToolOut({ title, busy: false, text: (r.text ?? '').trim() });
    } catch (e) { setToolOut({ title, busy: false, text: String((e as Error)?.message ?? e) }); }
  };
  const nameWithAI = async () => {
    toast('Reading the page for a title…');
    try {
      const r = await askStudy('ask', [await pagePicture()], { question: 'Suggest a title for these notes: at most six words, no quotation marks and no full stop. Reply with only the title.' });
      const title = (r.text ?? '').split('\n')[0].replace(/^["“'#*\s]+|["”'*.\s]+$/g, '').slice(0, 60);
      if (!title) { toast("Couldn't think of a title for this page."); return; }
      lib.updateNote(id, { title });
      toast(`Named “${title}”`);
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
  };
  const summariseToScratch = async () => {
    toast('Summarising this page…');
    try {
      const r = await askStudy('summary', [await pagePicture()]);
      const text = (r.text ?? '').trim();
      if (!text) { toast("Couldn't summarise this page."); return; }
      saveScratch((scratchText ? scratchText + '\n\n' : '') + `Page ${page.page + 1}: ${text}`);
      setScratch(true);
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
  };
  const stamp = (text: string) => { canvas.current?.addPageText(page.page, text); toast('Added to the page. Drag it where you want it.'); };
  const today = () => new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const addPages = async (count: number) => {
    if (!doc) return;
    const last = doc.pages[doc.pages.length - 1];
    const size = last && last.bg.kind === 'paper' ? { w: last.w, h: last.h } : pageSizeOf(doc.paper.size);
    const style = last?.bg.kind === 'paper' ? last.bg.style : doc.paper.style;
    const color = last?.bg.kind === 'paper' ? last.bg.color : doc.paper.color;
    const next = { ...doc, pages: [...doc.pages, ...Array.from({ length: count }, () => paperPage(style, color, { w: size.w, h: size.h }))] };
    setDoc(next);
    await saveDoc(next);
    lib.updateNote(id, { pages: next.pages.length, updated: Date.now() });
    setVer((v) => v + 1);
    toast(`${count} pages added at the end`);
  };
  const openOutline = async () => {
    // What the iPad has already read on each page (it reads pages after a note is closed).
    const read = await loadPageText(id);
    const first: Record<string, string> = {};
    for (const k of Object.keys(read)) first[k] = (read[k]?.lines ?? []).map((l) => l.text).join('\n');
    setOutline(first);
    setPageTools('outline');
  };
  /** What the quick button's strip can do on this note. */
  const quickAction = (what: string) => {
    switch (what) {
      case 'undo': canvas.current?.undo(); break;
      case 'redo': canvas.current?.redo(); break;
      case 'flag': toggleFlag(); break;
      case 'prev': canvas.current?.scrollToPage(Math.max(0, page.page - 1)); break;
      case 'next': canvas.current?.scrollToPage(Math.min(page.count - 1, page.page + 1)); break;
      case 'addPage': addPage(page.page); break;
      case 'scratch': setScratch((v) => !v); break;
      case 'timer': setTimerOpen((v) => !v); break;
      case 'find': { const was = find; closePanels(); setFind(!was); break; }
      case 'zoom': setZoomWin((v) => !v); break;
      case 'ai': { const was = study; closePanels(); setStudy(!was); break; }
      case 'present': setPresent(true); setFocus(true); canvas.current?.fitWidth(); break;
    }
  };
  const toggleReview = () => {
    if (meta?.review) { lib.updateNote(id, { review: undefined }); toast('Review reminders are off for this note.'); }
    else { lib.updateNote(id, { review: startReview() }); toast('You will be reminded on Home in 1 day, then 3, 7, 14 and 30.'); }
  };
  const closePanels = () => { setCalc(false); setStudy(false); setFind(false); setTranscriptOpen(false); };
  const paperPageNow = paperFor != null ? doc?.pages[paperFor] : null;

  const narrow = width < 1000;   // labels hide, so the three parts of the bar never touch
  const subjectName = lib.lib.folders.find((f) => f.id === meta?.folderId)?.name;
  return (
    <Reanimated.View style={[{ flex: 1, backgroundColor: '#F4F5F8' }, openStyle]}>
      <StatusBar hidden />
      <Stack.Screen options={{ gestureEnabled: false, statusBarHidden: true }} />
      <View style={{ flex: 1, flexDirection: 'row' }}>
        {sidebar && doc ? (
          <PageSidebar noteId={id} pages={doc.pages} current={page.page} ver={ver} canvas={canvas} absPath={absPath}
            onJump={(i) => canvas.current?.scrollToPage(i)} onMenu={setPageMenu} onAdd={() => addPage()} />
        ) : null}
        <View style={{ flex: 1 }}>
          {doc ? (
            <QuillCanvas key={canvasKey} scribble={s.scribble !== false} pageNumbers={!!s.pageNumbers} scratchOut={!!s.scratchOut} straightMarker={s.straightMarker !== false} zoomWindow={zoomWin} ref={canvas} style={{ flex: 1 }} pages={pages} tool={tool} fingerDraws={!!s.fingerDraws} inkStats={!!s.inkStats} shapeSnap={s.holdToShape !== false} tethered={s.smoothMove !== false} zoomReach={s.zoomOverclock ? 15 : 5} tapUndo={!!s.tapUndo} tidyOnLift={!!s.tidyOnLift} ruler={ruler}
              onPencilTap={onPencilTap} onSelectionAction={onSelectionAction} autoPage={s.autoPage !== false} onLastPageUsed={() => addPage(undefined, true)}
              inkTaps={audioOpen && !audio.rec && recordings.length > 0}
              onInkTapped={(e) => { const ms = e.nativeEvent.ts * 1000; const r = recordings.find((x) => ms >= x.created && soundAt(x, ms) <= x.dur); if (r) hear(r, soundAt(r, ms) / 1000); }}
              drawingPath={absPath(notePath(id, DRAWING))} textsPath={absPath(notePath(id, TEXTS))} legacy={legacy}
              onDrawingChange={onChange} onPageChange={(e) => setPage(e.nativeEvent)} />
          ) : <View style={{ flex: 1, backgroundColor: '#ECECEE' }} />}
          {page.count > 1 || doc?.pages.length ? (
            <View pointerEvents="box-none" style={{ position: 'absolute', right: 12, bottom: audioOpen ? 80 : 16, alignItems: 'center', gap: 10 }}>
              <Pressable accessibilityLabel={mark == null ? 'Bookmark this page' : page.page === mark ? 'Go back from the bookmark' : 'Jump to the bookmark'} onPress={bookmark} onLongPress={mark != null ? clearMark : undefined} delayLongPress={450}
                style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: mark != null ? '#0A66F0' : '#fff', opacity: pressed ? 0.8 : 1, shadowColor: '#000', shadowOpacity: 0.16, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } })}>
                <Icon name={mark != null ? 'bookmark.fill' : 'bookmark'} size={17} color={mark != null ? '#fff' : ink()} />
                {mark != null ? <Text style={{ position: 'absolute', bottom: 3, color: '#fff', fontSize: 8, fontWeight: '800' }}>{mark + 1}</Text> : null}
              </Pressable>
              <View style={{ width: 30, borderRadius: 11, backgroundColor: '#fff', alignItems: 'center', paddingVertical: 4, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } }}>
                {flagged ? <Icon name="flag.fill" size={11} color="#F59E0B" /> : null}
                <Pressable accessibilityLabel="Previous page" hitSlop={8} onPress={() => canvas.current?.scrollToPage(Math.max(0, page.page - 1))} style={{ padding: 5 }}><ToolIcon name="up" size={13} /></Pressable>
                <Pressable accessibilityLabel="Go to page" onPress={() => setJump(true)} style={{ paddingVertical: 2, alignItems: 'center' }}>
                  <Text style={{ color: ink(), fontSize: 11, fontWeight: '600' }}>{page.page + 1}</Text>
                  <View style={{ width: 12, height: 1, backgroundColor: '#9AA2B2', marginVertical: 2 }} />
                  <Text style={{ color: '#7A8294', fontSize: 11 }}>{page.count}</Text>
                </Pressable>
                <Pressable accessibilityLabel="Next page" hitSlop={8} onPress={() => canvas.current?.scrollToPage(Math.min(page.count - 1, page.page + 1))} style={{ padding: 5 }}><ToolIcon name="down" size={13} /></Pressable>
              </View>
            </View>
          ) : null}
          {audioOpen ? (
            <AudioBar audio={audio} noteId={id} recs={recordings} toNotes={notesMode} onStartRec={startRecording} onStopRec={stopRecording} panelOpen={transcriptOpen} onPanel={() => { const was = transcriptOpen; closePanels(); setTranscriptOpen(!was); }} onDelete={setDelRec}
              onClose={() => { audio.unload(); setAudioOpen(false); setTranscriptOpen(false); }} />
          ) : null}
        </View>
        {second ? <View style={{ flex: 1 }}><SideNote noteId={second} tool={tool} fingerDraws={!!s.fingerDraws} onSwap={() => setPicking(true)} onClose={() => setSecond(null)} /></View> : null}
        {find && doc ? (
          <FindPanel noteId={id} doc={doc} canvas={canvas} absPath={absPath} stale={() => { const d = [...dirtyPages.current]; dirtyPages.current.clear(); return d; }} onRead={() => {}}
            onHear={(r, sec) => hear(r, sec)} onClose={() => setFind(false)} />
        ) : null}
        {transcriptOpen && (cur || audio.rec) ? (
          <ClassPanel live={audio.rec ? live : null} toNotes={notesMode} rec={cur ? recordings.find((x) => x.id === cur.id) ?? cur : null} busy={transcribing} pos={position * 1000} marks={audio.rec ? audio.marks : cur?.marks} onMake={makeTranscript} onSeek={(ms) => { audio.seek(ms); audio.play(); }} onClose={() => setTranscriptOpen(false)} />
        ) : null}
        {calcLoaded ? (
          <View style={{ width: calc ? Math.min(460, width * 0.42) : 0, overflow: 'hidden', borderLeftWidth: calc ? 1 : 0, borderLeftColor: t.line }}>
            <Desmos compact onClose={() => setCalc(false)} />
          </View>
        ) : null}
        {study && doc ? <StudyPanel noteId={id} page={page.page} pageCount={doc.pages.length} canvas={canvas} absPath={absPath} onClose={() => setStudy(false)} /> : null}
      </View>

      {s.warmTint ? <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: `rgba(255,147,41,${[0, 0.07, 0.13, 0.2][s.warmTint] ?? 0})` }} /> : null}
      {guide ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: Math.min(height - 120, guideY), height: 58 }}>
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,214,10,0.16)', borderTopWidth: 1.5, borderBottomWidth: 1.5, borderColor: 'rgba(214,158,0,0.55)' }} />
          <View {...guidePan.panHandlers} accessibilityLabel="Move the reading guide" style={{ position: 'absolute', right: 10, top: 7, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(214,158,0,0.9)' }}>
            <Icon name="arrow.up.and.down" size={16} color="#fff" />
          </View>
        </View>
      ) : null}
      {/* The tools: on the iPad, but left out of anything that shares or records the screen. */}
      <Shield on={s.shareClean !== false}>
      {!focus ? (
        <>
          <NoteToolbar recording={!!audio.rec} hasAudio={recordings.length > 0} ruler={ruler} zoom={zoomWin} onInsert={() => setInsert(true)} onAudio={() => setAudioOpen((v) => !v || !!audio.rec)}
            onRuler={setRuler} raised={audioOpen} onCompass={(what) => canvas.current?.compass(what)} onZoom={() => setZoomWin((v) => !v)} onCalibrate={() => { if (!s.measureScale) setCalibrate({ need: true }); }} onSettings={() => router.push('/settings')} onPaste={paste} onFlag={toggleFlag} flagged={flagged} onScratch={() => setScratch((v) => !v)} scratchOn={scratch} onTimer={() => setTimerOpen((v) => !v)} timerOn={timerOpen} onPresent={() => { setPresent(true); setFocus(true); canvas.current?.fitWidth(); }} onFind={() => { const was = find; closePanels(); setFind(!was); }} findOn={find} onTape={(w) => { if (w === 'clear') canvas.current?.clearTape(); else canvas.current?.setAllTape(w === 'show'); }} />
          <Glass stretchy radius={24} style={{ position: 'absolute', top: 10, left: 12, flexDirection: 'row', padding: 5 }}>
            <TopBtn icon="back" label="Back to notes" onPress={back} />
            {tabs.length > 1 ? <TopBtn icon="tabs" label="Open notes" active={tabsOpen} onPress={() => setTabsOpen(true)} /> : null}
          </Glass>
          <Glass stretchy radius={24} style={{ position: 'absolute', top: 10, right: 12, flexDirection: 'row', padding: 5 }}>
            <TopBtn icon="undo" label="Undo" disabled={!st.canUndo} onPress={() => canvas.current?.undo()} />
            <TopBtn icon="redo" label="Redo" disabled={!st.canRedo} onPress={() => canvas.current?.redo()} />
            <TopBtn icon="ai" label="Study with AI" active={study} onPress={() => { const was = study; closePanels(); setStudy(!was); }} />
            <TopBtn icon="pages" label={sidebar ? 'Hide pages' : 'Show pages'} active={sidebar} onPress={() => { setVer((v) => v + 1); setSidebar((v) => !v); }} />
            <TopBtn icon="more" label="More" onPress={() => setMenu(true)} />
          </Glass>
          {meta?.hw ? (
            <View style={{ position: 'absolute', top: 70, left: 12, flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 6, borderRadius: 18, backgroundColor: '#fff', maxWidth: 220, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } }}>
              <Pressable onPress={() => openAssignment(meta.hw!)} accessibilityLabel="Assignment" style={{ flexShrink: 1, paddingHorizontal: 6 }}>
                <Text numberOfLines={1} style={{ color: ink(), fontSize: 12.5, fontWeight: '600' }}>{meta.hw.title}{meta.hw.due ? ` · ${dueLabel(meta.hw.due)}` : ''}</Text>
              </Pressable>
              <Pressable onPress={handIn} accessibilityLabel="Hand in to Classroom" style={{ height: 26, paddingHorizontal: 10, borderRadius: 13, justifyContent: 'center', backgroundColor: '#1E8E3E' }}>
                <Text style={{ color: '#fff', fontSize: 12.5, fontWeight: '700' }}>Hand in</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : (
        <View style={{ position: 'absolute', top: 12, right: 12, flexDirection: 'row', borderRadius: 14, backgroundColor: '#fff', paddingHorizontal: 2 }}>
          <IconButton name="arrow.uturn.backward" label="Undo" disabled={!st.canUndo} onPress={() => canvas.current?.undo()} />
          <IconButton name="arrow.down.right.and.arrow.up.left" label="Leave focus mode" onPress={() => setFocus(false)} />
        </View>
      )}
      </Shield>
      {selStyle ? <StylePopover color={selStyle.color} width={selStyle.width} onClose={() => setSelStyle(null)}
        onChange={(p) => canvas.current?.styleSelection(p.color ?? '', p.width ?? 0, p.line ?? '')}
        onFill={async (c) => { const n = await canvas.current?.fillSelection(c); if (c && !n) toast("That shape isn't closed. Join its ends, then fill it."); }} /> : null}
      {/* More: a short list. The long tail lives one tap in, under This page, Study tools and View. */}
      <MenuSheet topRight visible={menu} onClose={() => setMenu(false)} items={[
        { group: 1, label: 'Share and export', sub: meta?.link ? 'Link is on' : 'PDF, picture, Quill file', icon: 'square.and.arrow.up', onPress: () => setExportMenu(true) },
        { group: 2, label: 'Find in this note', icon: 'magnifyingglass', checked: find, onPress: () => { const was = find; closePanels(); setFind(!was); } },
        { group: 2, label: second ? 'Second note' : 'Open another note beside', icon: 'rectangle.split.2x1', checked: !!second, onPress: () => { if (second) setSecond(null); else setPicking(true); } },
        { group: 3, label: 'This page', sub: 'Paper, flag, stamps, read aloud', icon: 'doc', onPress: () => setPageMore(true) },
        { group: 3, label: 'Study tools', sub: 'Study session, comments, review, calculator', icon: 'book', onPress: () => setStudyMenu(true) },
        { group: 3, label: 'View', sub: 'Present, focus, reading guide, timer', icon: 'eye', onPress: () => setViewMenu(true) },
        { group: 4, label: meta?.title ?? 'Note', sub: 'Tap to rename', icon: 'pencil', onPress: () => setRenaming(true) },
        { group: 4, label: 'Note details', sub: 'Subject, tags, colour, pin', icon: 'info.circle', onPress: () => setDetails(true) },
        { group: 4, label: 'Version history', icon: 'clock.arrow.circlepath', onPress: () => setVersions(true) },
        ...(meta?.hw ? [
          { group: 5, label: 'Hand in to Classroom', icon: 'paperplane', onPress: handIn },
          { group: 5, label: 'Open the assignment', icon: 'graduationcap', onPress: () => openAssignment(meta.hw!) },
        ] : []),
        { group: 6, label: meta?.drive ? 'Update in Google Drive' : 'Save to Google Drive', icon: 'icloud.and.arrow.up', onPress: () => saveDrive() },
        { group: 6, label: 'Settings', icon: 'gearshape', onPress: () => router.push('/settings') },
      ]} />
      <MenuSheet topRight visible={pageMore} onClose={() => setPageMore(false)} title="This page" items={[
        { group: 1, label: 'Template settings', icon: 'doc.plaintext', onPress: () => { if (doc?.pages[page.page]?.bg.kind === 'paper') setPaperFor(page.page); else toast('This page is a PDF or photo, so it keeps its own background.'); } },
        { group: 1, label: flagged ? 'Remove flag from this page' : 'Flag this page', icon: flagged ? 'flag.slash' : 'flag', onPress: toggleFlag },
        ...(flaggedPages.length ? [{ group: 1, label: 'Flagged pages', sub: String(flaggedPages.length), icon: 'flag.fill', onPress: () => setFlagsOpen(true) }] : []),
        { group: 2, label: 'Page tools', sub: 'Stamps, read aloud, translate, outline', icon: 'wand.and.stars', onPress: () => setPageTools('menu') },
        { group: 2, label: 'Find action items', sub: 'On this page', icon: 'checklist', onPress: findActions },
        ...(doc?.pages[page.page]?.bg.kind === 'image' ? [
          { group: 3, label: 'Clean up this page', icon: 'wand.and.stars', onPress: () => enhancePage(page.page, 'color') },
          { group: 3, label: 'Make it black and white', icon: 'doc.text.viewfinder', onPress: () => enhancePage(page.page, 'document') },
          ...((doc.pages[page.page].bg as { orig?: string }).orig ? [{ group: 3, label: 'Back to the original photo', icon: 'arrow.uturn.backward', onPress: () => restorePhoto(page.page) }] : []),
        ] : []),
      ]} />
      <MenuSheet topRight visible={studyMenu} onClose={() => setStudyMenu(false)} title="Study tools" items={[
        { group: 1, label: 'Start study session', icon: 'timer', checked: study, onPress: () => { const was = study; closePanels(); setStudy(!was); } },
        { group: 1, label: meta?.review ? 'Stop review reminders' : 'Review this note later', sub: meta?.review ? `Next: ${new Date(meta.review.next).toLocaleDateString()}` : REVIEW_DAYS.join(', ') + ' days', icon: 'bell', onPress: toggleReview },
        { group: 2, label: 'Comments', icon: 'bubble.left', onPress: async () => { setCommentsList((await canvas.current?.commentList()) ?? []); } },
        { group: 2, label: 'Calculator', icon: 'function', checked: calc, onPress: () => { const was = calc; closePanels(); setCalcLoaded(true); setCalc(!was); } },
        { group: 2, label: 'Note stats', icon: 'chart.bar', onPress: () => setStatsOpen(true) },
      ]} />
      <MenuSheet topRight visible={exportMenu} onClose={() => setExportMenu(false)} items={[
        { group: 0, label: 'Share a link', sub: meta?.link ? 'Link is on' : 'Anyone with the link can read it', icon: 'person.badge.plus', onPress: () => setShareOpen(true) },
        { group: 1, label: 'PDF', sub: 'All pages', icon: 'doc.richtext', onPress: share },
        { group: 1, label: 'Picture', sub: 'This page', icon: 'photo', onPress: () => shareCurrentPage(page.page) },
        { group: 2, label: 'Quill file', sub: 'Editable on another iPad', icon: 'square.and.arrow.up.on.square', onPress: shareQuill },
      ]} />
      <MenuSheet topRight visible={viewMenu} onClose={() => setViewMenu(false)} items={[
        { group: 1, label: 'Present', sub: 'Full screen, one page at a time', icon: 'play.rectangle', onPress: () => { setPresent(true); setFocus(true); canvas.current?.fitWidth(); } },
        { group: 1, label: 'Quick button', sub: 'Drag it anywhere; tap for the eraser', icon: 'circle.dashed', checked: !!s.bubble, onPress: () => set({ bubble: !s.bubble }) },
        { group: 1, label: 'Focus mode', sub: 'Hides the toolbars', icon: 'arrow.up.left.and.arrow.down.right', onPress: () => setFocus(true) },
        { group: 2, label: 'Reading guide', sub: 'A band to keep your place; drag its handle', icon: 'line.3.horizontal', checked: guide, onPress: () => setGuide((v) => !v) },
        { group: 2, label: ['Warm tint: off', 'Warm tint: light', 'Warm tint: medium', 'Warm tint: strong'][s.warmTint ?? 0], sub: 'Easier on the eyes at night. Tap to change', icon: 'moon', checked: !!s.warmTint, onPress: () => set({ warmTint: ((s.warmTint ?? 0) + 1) % 4 }) },
        { group: 1, label: 'Fit page to width', icon: 'arrow.left.and.right', onPress: () => canvas.current?.fitWidth() },
        { group: 3, label: 'Scratchpad', sub: 'Jot without touching the page', icon: 'note.text', checked: scratch, onPress: () => setScratch((v) => !v) },
        { group: 3, label: 'Focus timer', sub: 'Counts down while you work', icon: 'hourglass', checked: timerOpen, onPress: () => setTimerOpen((v) => !v) },
      ]} />
      <MenuSheet visible={versions} onClose={() => setVersions(false)} title="Version history" items={(() => {
        const list = versions ? listVersions(id) : [];
        return list.length ? list.map((v) => ({ label: new Date(Number(v)).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), icon: 'clock', onPress: async () => {
          await canvas.current?.save();
          await saveVersion(id);
          await restoreVersion(id, v);
          const restored = await loadDoc(id);
          if (restored) { setDoc(restored); lib.updateNote(id, { pages: restored.pages.length }); }
          setCanvasKey((k) => k + 1);
          toast('Note restored. The version before this was kept too.');
        } })) : [{ label: 'Versions appear after you leave a note you changed', onPress: () => {} }];
      })()} />
      <Sheet visible={!!calibrate} onClose={() => setCalibrate(null)} title="Calibrate scale" width={420}>
        {calibrate?.need ? (
          <>
            <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>Select something with a known length</Text>
            <Text style={{ color: t.sub, fontSize: 15, marginTop: 6 }}>Drag across it on the page. We'll use it to calibrate the measurement scale.</Text>
          </>
        ) : (
          <>
            <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>What is the length of the selected object?</Text>
            <Text style={{ color: t.sub, fontSize: 14, marginTop: 6 }}>Length</Text>
            <TextInput accessibilityLabel="Length" value={calValue} onChangeText={setCalValue} keyboardType="decimal-pad" autoFocus style={{ height: 44, borderWidth: 1, borderColor: t.line, borderRadius: 10, paddingHorizontal: 12, color: t.text, fontSize: 17, marginTop: 4 }} />
            <Text style={{ color: t.sub, fontSize: 14, marginTop: 12 }}>Unit</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              {['Inches', 'Feet', 'Centimeters', 'Meters'].map((u) => (
                <Pressable key={u} accessibilityLabel={u} onPress={() => setCalUnit(u)} style={{ height: 34, paddingHorizontal: 12, borderRadius: 17, justifyContent: 'center', backgroundColor: calUnit === u ? accentSoft() : t.chip }}><Text style={{ color: t.text, fontSize: 14 }}>{u}</Text></Pressable>
              ))}
            </View>
          </>
        )}
        <Pressable accessibilityLabel="Continue" onPress={() => {
          const v = parseFloat(calValue);
          if (!calibrate?.need && calibrate?.length && v > 0) { set({ measureScale: { perPoint: v / calibrate.length, unit: calUnit } }); toast('Scale set. Drag on the page to measure.'); }
          setCalibrate(null);
        }} style={{ height: 44, borderRadius: 10, marginTop: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: accent() }}><Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Continue</Text></Pressable>
      </Sheet>
      <Sheet visible={insert} onClose={() => setInsert(false)} title="Add to this note" width={480}>
        {(() => {
          // Closes first, then acts: a picker opened while the sheet is still leaving gets dropped by iOS.
          const go = (fn: () => void) => () => { setInsert(false); setTimeout(fn, 380); };
          const groups: { name: string; items: { label: string; sub: string; icon: string; tint: string; onPress: () => void }[] }[] = [
            { name: 'Photos', items: [
              { label: 'Photo', sub: 'Onto this page', icon: 'photo', tint: '#30A46C', onPress: go(() => placePhoto('library')) },
              { label: 'Camera', sub: 'Take one now', icon: 'camera', tint: '#0090FF', onPress: go(() => placePhoto('camera')) },
              { label: 'Photos as pages', sub: 'Each becomes a page', icon: 'photo.on.rectangle', tint: '#12A594', onPress: go(() => addPictures('photos')) },
              ...(canScan() ? [{ label: 'Scan paper', sub: 'Straightened and cleaned', icon: 'doc.viewfinder', tint: '#6E56CF', onPress: go(() => addPictures('scan')) }] : []),
            ] },
            { name: 'On the page', items: [
              { label: 'Sticker', sub: 'Marks, study, reactions', icon: 'face.smiling', tint: '#F76B15', onPress: go(() => setStickers(true)) },
              { label: 'Stamp', sub: 'Date, labels, outlines', icon: 'seal', tint: '#D6409F', onPress: go(() => setPageTools('stamps')) },
              { label: 'Paste', sub: 'What you copied', icon: 'doc.on.clipboard', tint: '#5B6370', onPress: go(paste) },
            ] },
            { name: 'Pages', items: [
              { label: 'Blank page', sub: 'After this one', icon: 'doc.badge.plus', tint: accent(), onPress: go(() => addPage(page.page)) },
              { label: 'Five pages', sub: 'At the end', icon: 'plus.rectangle.on.rectangle', tint: accent(), onPress: go(() => addPages(5)) },
            ] },
          ];
          return groups.map((g) => (
            <View key={g.name} style={{ marginBottom: 14 }}>
              <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginBottom: 8 }}>{g.name}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {g.items.map((it) => (
                  <Pressable key={it.label} accessibilityRole="button" accessibilityLabel={`${it.label}. ${it.sub}`} onPress={it.onPress}
                    style={({ pressed }) => ({ width: 101, paddingVertical: 12, paddingHorizontal: 6, borderRadius: 16, borderCurve: 'continuous', alignItems: 'center', gap: 7, backgroundColor: t.dark ? t.card : t.side, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
                    <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: it.tint + '22' }}><Icon name={it.icon} size={19} color={it.tint} /></View>
                    <Text numberOfLines={1} style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{it.label}</Text>
                    <Text numberOfLines={1} style={{ color: t.faint, fontSize: 11.5 }}>{it.sub}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ));
        })()}
      </Sheet>
      <Sheet visible={stickers} onClose={() => setStickers(false)} title="Stickers" width={440}>
        {([
          ['Marks', ['⭐', '✅', '❌', '❗', '❓', '➡️', '⬅️', '⬆️', '⬇️', '🔺', '🔴', '🟡', '🟢', '🔵']],
          ['Study', ['📌', '📎', '✏️', '📝', '📚', '🧠', '💡', '🔍', '🧪', '🧮', '📐', '🗓️', '⏰', '🎯']],
          ['Reactions', ['👍', '👎', '👏', '🙌', '💪', '😀', '🤔', '😴', '😮', '🥳', '❤️', '🔥', '✨', '💯']],
        ] as const).map(([name, list]) => (
          <View key={name} style={{ marginBottom: 12 }}>
            <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginBottom: 6 }}>{name}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {list.map((e) => (
                <Pressable key={e} accessibilityLabel={`Sticker ${e}`} onPress={() => { setStickers(false); canvas.current?.addPageText(page.page, e); toast('Sticker added. Select it to move or resize it.'); }}
                  style={({ pressed }) => ({ width: 50, height: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? t.chip : 'transparent' })}>
                  <Text style={{ fontSize: 30 }}>{e}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ))}
        <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginBottom: 8 }}>Words</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {['Great work!', 'Important', 'Key idea', 'Review this', 'Due soon', 'Done ✓', 'Ask the teacher', 'On the test'].map((w) => (
            <Pressable key={w} accessibilityLabel={`Sticker ${w}`} onPress={() => { setStickers(false); canvas.current?.addPageText(page.page, w); toast('Sticker added. Select it to move or resize it.'); }}
              style={({ pressed }) => ({ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: accentSoft(), opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: accent(), fontSize: 14, fontWeight: '700' }}>{w}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>
      <MenuSheet visible={pageMenu != null} onClose={() => setPageMenu(null)} title={`Page ${(pageMenu ?? 0) + 1}`} items={pageMenu == null || !doc ? [] : (() => { const i = pageMenu; const p = doc.pages[i]; return [
        { label: p?.mark ? 'Remove bookmark' : 'Bookmark', icon: p?.mark ? 'bookmark.slash' : 'bookmark', onPress: () => savePages(doc.pages.map((q, k) => { if (k !== i) return q; const { mark: _m, ...rest } = q; return p?.mark ? rest : { ...rest, mark: 1 as const }; })) },
        ...(i > 0 ? [{ label: 'Move up', icon: 'arrow.up', onPress: () => movePage(i, i - 1) }] : []),
        ...(i < doc.pages.length - 1 ? [{ label: 'Move down', icon: 'arrow.down', onPress: () => movePage(i, i + 1) }] : []),
        { label: 'Duplicate', icon: 'plus.square.on.square', onPress: () => duplicatePage(i) },
        { label: 'Select everything on it', icon: 'lasso', onPress: () => { canvas.current?.selectPage(i); } },
        { label: 'Erase all writing', icon: 'eraser', onPress: () => { canvas.current?.clearPageInk(i); toast('Writing erased. Undo brings it back.'); } },
        { label: 'Add a page after', icon: 'doc.badge.plus', onPress: () => addPage(i) },
        ...(p?.bg.kind === 'paper' ? [{ label: 'Change paper', icon: 'doc.plaintext', onPress: () => setPaperFor(i) }] : []),
        { label: 'Share as a picture', icon: 'square.and.arrow.up', onPress: () => shareCurrentPage(i) },
        { label: 'Delete', icon: 'trash', danger: true, onPress: () => { if (doc.pages.length > 1) setDelPage(i); else toast('A note needs at least one page.'); } },
      ]; })()} />
      <PaperSheet visible={paperFor != null} title="Paper for this page" confirm="Use this paper"
        style={paperPageNow?.bg.kind === 'paper' ? paperPageNow.bg.style : undefined} color={paperPageNow?.bg.kind === 'paper' ? paperPageNow.bg.color : undefined}
        onClose={() => setPaperFor(null)}
        onDone={(style: PaperStyle, color: PaperColor) => { const i = paperFor; setPaperFor(null); if (doc && i != null) savePages(doc.pages.map((q, k) => (k === i ? { ...q, bg: { kind: 'paper' as const, style, color } } : q))); }} />
      <NotePicker visible={picking} exclude={id} onClose={() => setPicking(false)} onPick={(n) => { setPicking(false); setSecond(n.id); }} />
      <ShareLinkSheet visible={shareOpen} noteId={id} title={meta?.title || 'Note'} onSendPdf={share} onClose={() => setShareOpen(false)}
        makePdf={async () => {
          try { await canvas.current?.save(); } catch {}
          const path = `inkpad/out/share_${id}.pdf`;
          await canvas.current?.exportPdf(absPath(path));
          return path;
        }} />
      <CommentSheet raw={comment ? comment.text : null} onClose={() => setComment(null)}
        onSave={(next) => { if (comment) canvas.current?.setComment(comment.id, next); }} />
      <MenuSheet visible={!!commentsList} onClose={() => setCommentsList(null)} title="Comments" items={[
        { label: 'Add a comment', icon: 'plus.bubble', onPress: () => set({ inkKind: 'comment', lastTool: s.inkKind }) },
        ...(commentsList ?? []).map((c) => ({ label: firstLine(c.text) || 'Comment', sub: `Page ${c.page + 1}`, icon: 'bubble.left', onPress: () => { canvas.current?.scrollToPage(c.page); setComment({ id: c.id, text: c.text }); } })),
      ]} />
      {tabsOpen ? <NoteTabs current={id} onClose={() => setTabsOpen(false)} onPick={(n) => { setTabsOpen(false); leave(n); }} /> : null}
      <Shield on={s.shareClean !== false}>
      {s.bubble && !present ? <QuickBubble onAction={quickAction} /> : null}
      {scratch && !focus ? (
        <Glass radius={18} style={{ position: 'absolute', top: 70, right: 12, width: 250, padding: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: ink(), fontSize: 13, fontWeight: '700' }}>Scratchpad</Text>
            <Pressable accessibilityLabel="Close scratchpad" hitSlop={10} onPress={() => setScratch(false)}><Icon name="xmark" size={13} color="#6B7385" /></Pressable>
          </View>
          <TextInput multiline value={scratchText} onChangeText={saveScratch} placeholder="Jot anything. It stays with this note, not on the page." placeholderTextColor="#8A92A3" style={{ height: 150, marginTop: 8, fontSize: 15, color: '#15171C', textAlignVertical: 'top' }} />
        </Glass>
      ) : null}
      {timerOpen && !present ? (
        <Glass stretchy radius={26} style={{ position: 'absolute', bottom: 28, left: 14, flexDirection: 'row', alignItems: 'center', padding: 6, gap: 4 }}>
          <Text accessibilityLabel={onBreak ? 'Break timer' : 'Focus timer'} style={{ color: onBreak ? '#30A46C' : timerLeft === 0 ? '#E8590C' : '#15171C', fontSize: 18, fontWeight: '700', minWidth: 62, textAlign: 'center', fontVariant: ['tabular-nums'] }}>{String(Math.floor(timerLeft / 60)).padStart(2, '0')}:{String(timerLeft % 60).padStart(2, '0')}</Text>
          <IconButton name={timerRun ? 'pause.fill' : 'play.fill'} label={timerRun ? 'Pause the timer' : 'Start the timer'} onPress={() => { if (timerLeft === 0) setTimerLeft(timerMin * 60); setTimerRun((r) => !r); }} />
          <Pressable accessibilityLabel={`Timer length ${timerMin} minutes. Tap to change.`} onPress={() => { setOnBreak(false); nextLength(); }} style={{ height: 34, paddingHorizontal: 10, borderRadius: 17, justifyContent: 'center', backgroundColor: 'rgba(60,60,67,0.1)' }}><Text style={{ color: ink(), fontSize: 13, fontWeight: '700' }}>{onBreak ? 'Break' : `${timerMin} min`}</Text></Pressable>
          <IconButton name="xmark" label="Close the timer" onPress={() => { setTimerOpen(false); setTimerRun(false); setOnBreak(false); setTimerLeft(timerMin * 60); }} />
        </Glass>
      ) : null}
      {focus && present ? (
        <Glass stretchy radius={28} style={{ position: 'absolute', bottom: 28, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', padding: 6, gap: 6 }}>
          <IconButton name="chevron.left" label="Previous page" disabled={page.page <= 0} onPress={() => canvas.current?.scrollToPage(Math.max(0, page.page - 1))} />
          <Text style={{ color: '#15171C', fontSize: 15, fontWeight: '600', minWidth: 64, textAlign: 'center' }}>{page.page + 1} / {page.count}</Text>
          <IconButton name="chevron.right" label="Next page" disabled={page.page >= page.count - 1} onPress={() => canvas.current?.scrollToPage(Math.min(page.count - 1, page.page + 1))} />
          <IconButton name="xmark" label="Stop presenting" onPress={() => { setPresent(false); setFocus(false); }} />
        </Glass>
      ) : null}
      </Shield>
      <MenuSheet visible={flagsOpen} onClose={() => setFlagsOpen(false)} title="Flagged pages" items={[
        ...flaggedPages.map(({ i }) => ({ label: `Page ${i + 1}`, icon: 'flag.fill', onPress: () => canvas.current?.scrollToPage(i) })),
        { label: 'Clear all flags', icon: 'flag.slash', danger: true, onPress: () => lib.updateNote(id, { flags: [] }) },
      ]} />
      <Sheet visible={!!actions} onClose={() => setActions(null)} title="Action items" width={440}>
        {actions?.busy ? <View style={{ padding: 30, alignItems: 'center' }}><ActivityIndicator color={t.accent} /></View> : (
          <>
            <Text selectable style={{ color: '#15171C', fontSize: 16, lineHeight: 24 }}>{actions?.text}</Text>
            {actions?.text.startsWith('- [') ? (
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                <Pressable accessibilityLabel="Add the checklist to the page" onPress={() => { canvas.current?.addPageText(page.page, actions.text.replace(/^- \[ \] /gm, '☐ ')); setActions(null); toast('Checklist added to the page'); }} style={{ flex: 1, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent }}><Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Add to page</Text></Pressable>
                <Pressable accessibilityLabel="Copy the checklist" onPress={() => { copyText(actions.text); toast('Copied'); }} style={{ height: 44, paddingHorizontal: 20, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: t.chip }}><Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Copy</Text></Pressable>
              </View>
            ) : null}
          </>
        )}
      </Sheet>
      <Sheet visible={statsOpen} onClose={() => setStatsOpen(false)} title="Note stats" width={380}>
        {([
          ['Pages', String(doc?.pages.length ?? 0)],
          ['Strokes', String(st.strokes)],
          ['Typed words', String((meta?.text ?? '').split(/\s+/).filter(Boolean).length)],
          ['Recordings', String(recordings.length)],
          ['Flagged pages', String(flaggedPages.length)],
          ['Tags', meta?.tags?.length ? meta.tags.map((x) => '#' + x).join(' ') : 'None'],
          ['Review', meta?.review ? `Next ${new Date(meta.review.next).toLocaleDateString()}` : 'Not scheduled'],
          ['Created', meta ? new Date(meta.created).toLocaleDateString() : ''],
          ['Last edited', meta ? new Date(meta.updated).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''],
        ] as [string, string][]).map(([k, v]) => (
          <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#EEF0F4' }}>
            <Text style={{ color: '#6B7385', fontSize: 15 }}>{k}</Text>
            <Text style={{ color: '#15171C', fontSize: 15, fontWeight: '600' }}>{v}</Text>
          </View>
        ))}
      </Sheet>
      <MenuSheet topRight visible={pageTools === 'menu'} onClose={() => setPageTools(null)} title="Page tools" items={[
        { group: 1, label: 'Stamps and starters', sub: 'Date, labels, ready-made outlines', icon: 'seal', onPress: () => setPageTools('stamps') },
        { group: 1, label: 'Outline', sub: 'Every page and how it starts', icon: 'list.bullet.indent', onPress: openOutline },
        { group: 2, label: 'Copy the whole note as text', sub: 'Every page, in order', icon: 'doc.on.doc', onPress: copyNoteText },
        { group: 2, label: 'Copy this page as text', icon: 'doc.on.clipboard', onPress: copyPageText },
        { group: 2, label: reading ? 'Stop reading' : 'Read this page aloud', icon: reading ? 'speaker.slash' : 'speaker.wave.2', onPress: readAloud },
        { group: 2, label: 'Translate this page', icon: 'globe', onPress: () => setPageTools('languages') },
        { group: 3, label: 'Name this note from the page', sub: 'Quill reads it and picks a title', icon: 'sparkles', onPress: nameWithAI },
        { group: 3, label: 'Summarise into the scratchpad', icon: 'text.append', onPress: summariseToScratch },
        { group: 3, label: 'Key terms on this page', icon: 'character.book.closed', onPress: () => askPage('Key terms', 'List the key terms on this page with a one-line meaning for each, as a short list. Only use what is on the page.') },
        { group: 4, label: 'Go to the first page', icon: 'arrow.up.to.line', onPress: () => canvas.current?.scrollToPage(0) },
        { group: 4, label: 'Go to the last page', icon: 'arrow.down.to.line', onPress: () => canvas.current?.scrollToPage(page.count - 1) },
        { group: 4, label: 'Add five pages at the end', icon: 'plus.rectangle.on.rectangle', onPress: () => addPages(5) },
      ]} />
      <MenuSheet visible={pageTools === 'stamps'} onClose={() => setPageTools(null)} title="Stamps and starters" items={[
        { group: 1, label: 'Today’s date', sub: today(), icon: 'calendar', onPress: () => stamp(today()) },
        { group: 1, label: 'The time', sub: clock(), icon: 'clock', onPress: () => stamp(clock()) },
        { group: 1, label: 'Date and time', icon: 'calendar.badge.clock', onPress: () => stamp(`${today()}, ${clock()}`) },
        { group: 2, label: '★ Important', icon: 'star', onPress: () => stamp('★ Important') },
        { group: 2, label: '? Ask about this', icon: 'questionmark.circle', onPress: () => stamp('? Ask about this') },
        { group: 2, label: '! Review before the test', icon: 'exclamationmark.circle', onPress: () => stamp('! Review before the test') },
        { group: 2, label: '✓ Done', icon: 'checkmark.circle', onPress: () => stamp('✓ Done') },
        { group: 3, label: 'To-do list', sub: 'Five empty boxes', icon: 'checklist', onPress: () => stamp('To do\n☐ \n☐ \n☐ \n☐ \n☐ ') },
        { group: 3, label: 'Lecture outline', icon: 'list.number', onPress: () => stamp(`Topic:\nDate: ${today()}\n\nMain ideas\n1.\n2.\n3.\n\nQuestions\n•\n\nSummary\n`) },
        { group: 3, label: 'Meeting notes', icon: 'person.2', onPress: () => stamp(`Meeting: \nDate: ${today()}\nWho: \n\nNotes\n•\n•\n\nActions\n☐ \n☐ `) },
        { group: 3, label: 'Lab report', icon: 'flask', onPress: () => stamp('Title:\nAim:\nHypothesis:\nMethod:\nResults:\nConclusion:') },
        { group: 3, label: 'Problem and working', icon: 'function', onPress: () => stamp('Problem:\n\nGiven:\nFind:\n\nWorking:\n\nAnswer:') },
      ]} />
      <MenuSheet visible={pageTools === 'languages'} onClose={() => setPageTools(null)} title="Translate this page into" items={['English', 'Spanish', 'French', 'Hebrew', 'Chinese', 'Arabic', 'Russian', 'German'].map((lang) => ({
        label: lang, icon: 'globe', onPress: () => askPage(`In ${lang}`, `Translate everything written on this page into ${lang}. Reply with only the translation and keep the line breaks.`),
      }))} />
      <MenuSheet visible={pageTools === 'outline'} onClose={() => setPageTools(null)} title="Outline" items={(doc?.pages ?? []).map((p, i) => {
        const first = (outline[p.id] ?? '').split('\n').map((x) => x.trim()).find(Boolean);
        return { label: `Page ${i + 1}`, sub: first ? first.slice(0, 70) : p.bg.kind === 'paper' ? undefined : p.bg.kind === 'pdf' ? 'PDF page' : 'Photo', icon: meta?.flags?.includes(p.id) ? 'flag.fill' : 'doc.text', checked: i === page.page, onPress: () => canvas.current?.scrollToPage(i) };
      })} />
      <Sheet visible={!!toolOut} onClose={() => setToolOut(null)} title={toolOut?.title ?? ''} width={500}>
        {toolOut?.busy ? <View style={{ padding: 30, alignItems: 'center' }}><ActivityIndicator color={t.accent} /></View> : (
          <>
            <Text selectable style={{ color: t.text, fontSize: 16, lineHeight: 24 }}>{toolOut?.text}</Text>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <Pressable accessibilityLabel="Add this to the page" onPress={() => { if (toolOut) canvas.current?.addPageText(page.page, toolOut.text); setToolOut(null); toast('Added to the page'); }} style={{ flex: 1, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent }}><Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Add to page</Text></Pressable>
              <Pressable accessibilityLabel="Copy this" onPress={() => { if (toolOut) copyText(toolOut.text); toast('Copied'); }} style={{ height: 44, paddingHorizontal: 20, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: t.chip }}><Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Copy</Text></Pressable>
            </View>
          </>
        )}
      </Sheet>
      <Sheet visible={details} onClose={() => setDetails(false)} title="Note details" width={460}>
        <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginBottom: 6 }}>Title</Text>
        <TextInput accessibilityLabel="Note title" defaultValue={meta?.title ?? ''} onEndEditing={(e) => { const v = e.nativeEvent.text.trim(); if (v) lib.updateNote(id, { title: v }); }} returnKeyType="done"
          style={{ height: 46, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.chip, color: t.text, fontSize: 16 }} />
        <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginTop: 16, marginBottom: 8 }}>Subject</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {[{ id: null as string | null, name: 'No subject', color: '#9AA2B2' }, ...lib.lib.folders].map((x) => {
            const on = (meta?.folderId ?? null) === x.id;
            return (
              <Pressable key={x.id ?? 'none'} accessibilityLabel={x.name} accessibilityState={{ selected: on }} onPress={() => lib.updateNote(id, { folderId: x.id })} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: on ? t.accent : t.chip }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: on ? '#fff' : x.color }} />
                <Text numberOfLines={1} style={{ color: on ? '#fff' : t.text, fontSize: 14, fontWeight: '600', maxWidth: 170 }}>{x.name}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginTop: 16, marginBottom: 6 }}>Tags</Text>
        <TextInput accessibilityLabel="Tags" defaultValue={(meta?.tags ?? []).join(', ')} placeholder="biology, exam, week 3" placeholderTextColor={t.faint} autoCapitalize="none" onEndEditing={(e) => lib.updateNote(id, { tags: parseTags(e.nativeEvent.text) })} returnKeyType="done"
          style={{ height: 46, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.chip, color: t.text, fontSize: 16 }} />
        <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', marginTop: 16, marginBottom: 8 }}>Colour label</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {[undefined, '#E5484D', '#F76B15', '#FFC53D', '#30A46C', '#0090FF', '#6E56CF', '#D6409F'].map((c) => {
            const on = meta?.label === c;
            return (
              <Pressable key={c ?? 'none'} accessibilityLabel={c ? `Colour ${c}` : 'No colour label'} accessibilityState={{ selected: on }} onPress={() => lib.updateNote(id, { label: c })}
                style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: c ?? t.chip, borderWidth: on ? 3 : 0, borderColor: t.text }}>
                {!c ? <Icon name="xmark" size={12} color={t.sub} /> : null}
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
          {([['Pinned', 'pin', !!meta?.pin, () => lib.updateNote(id, { pin: !meta?.pin })], ['Favorite', 'star', !!meta?.fav, () => lib.updateNote(id, { fav: !meta?.fav })]] as const).map(([label, icon, on, press]) => (
            <Pressable key={label} accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={press} style={{ flex: 1, height: 44, borderRadius: 12, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? t.accent : t.chip }}>
              <Icon name={on ? `${icon}.fill` : icon} size={16} color={on ? '#fff' : t.text} />
              <Text style={{ color: on ? '#fff' : t.text, fontSize: 15, fontWeight: '600' }}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={{ color: t.faint, fontSize: 13, marginTop: 14 }}>{meta ? `${doc?.pages.length ?? 0} pages · made ${new Date(meta.created).toLocaleDateString()} · edited ${new Date(meta.updated).toLocaleDateString()}` : ''}</Text>
      </Sheet>
      <PromptSheet visible={jump} title="Go to page" initial={String(page.page + 1)} confirm="Go" onCancel={() => setJump(false)}
        onSubmit={(v) => { setJump(false); const n = parseInt(v, 10); if (n >= 1 && n <= page.count) canvas.current?.scrollToPage(n - 1); }} />
      <ConfirmSheet visible={delRec != null} title="Delete this recording?" message="Your writing stays. The audio and its transcript are removed." onCancel={() => setDelRec(null)}
        onConfirm={() => { const r = delRec; setDelRec(null); if (r) deleteRecording(r); }} />
      <Sheet visible={!!convert} onClose={() => setConvert(null)} title="Preview" width={560}>
        {convert?.busy ? <View style={{ padding: 40, alignItems: 'center' }}><ActivityIndicator color={t.accent} /></View> : (
          <>
            <TextInput accessibilityLabel="Converted text" multiline value={convert?.text ?? ''} onChangeText={(v) => setConvert((c) => (c ? { ...c, text: v } : c))}
              style={{ minHeight: 140, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: t.line, color: t.text, fontSize: 18, textAlignVertical: 'top' }} />
            <Text style={{ color: t.sub, fontSize: 13, marginTop: 8 }}>{convert?.kind === 'graph' ? 'Write it like y = x^2 + 1. Your writing becomes this graph, and Undo brings it back.' : 'You can fix anything here first. Undo brings your writing back.'}</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 14 }}>
              <Pressable accessibilityLabel="Cancel convert" onPress={() => setConvert(null)} style={{ height: 40, paddingHorizontal: 16, justifyContent: 'center' }}><Text style={{ color: t.text, fontSize: 16 }}>Cancel</Text></Pressable>
              <Pressable accessibilityLabel="Convert now" onPress={() => {
                const c = convert;
                setConvert(null);
                if (!c?.text.trim()) return;
                if (c.kind === 'graph') {
                  const g = graphLines(c.text);
                  if (g) canvas.current?.replaceSelectionWithGraph(g.axes, g.curve, g.caption);
                  else { copyText(c.text); closePanels(); setCalcLoaded(true); setCalc(true); toast("Couldn't plot that here. It's copied, ready to paste into the calculator."); }
                }
                else canvas.current?.replaceSelection(c.text);
              }} style={{ height: 40, paddingHorizontal: 18, borderRadius: 10, justifyContent: 'center', backgroundColor: accent() }}><Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Convert</Text></Pressable>
            </View>
          </>
        )}
      </Sheet>
      <Sheet visible={!!explain} onClose={() => setExplain(null)} title="Explain" width={520}>
        {explain?.busy ? <View style={{ padding: 30, alignItems: 'center' }}><ActivityIndicator color={t.accent} /></View> : <Markdown text={explain?.text ?? ''} />}
      </Sheet>
      <HandInSheet pdf={handInPdf} onClose={() => setHandInPdf(null)}
        onDrive={async () => { if (!handInPdf) return false; try { await ensureGoogle(); await uploadPdf(handInPdf); return true; } catch { return false; } }}
        onSave={() => handInPdf && sendToClassroom(handInPdf.path, handInPdf.title).catch((e) => toast(String(e?.message ?? e)))}
        onOpen={() => meta?.hw && openAssignment(meta.hw)} />
      <ConfirmSheet visible={delPage != null} title={`Delete page ${(delPage ?? 0) + 1}?`} message="Its writing is deleted too." onCancel={() => setDelPage(null)}
        onConfirm={() => { const i = delPage; setDelPage(null); if (i != null) removePage(i); }} />
      <PromptSheet visible={renaming} title="Rename note" initial={meta?.title ?? ''} onCancel={() => setRenaming(false)}
        onSubmit={(v) => { if (v.trim()) lib.updateNote(id, { title: v.trim() }); setRenaming(false); }} />
    </Reanimated.View>
  );
}
