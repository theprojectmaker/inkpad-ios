// Settings: a search box and a list of tabs on the left, the rows of the tab you pick on the right.
// Every row is described as data (see `buildTabs`), so Search can look through all of them at once.
import Constants from 'expo-constants';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { requireNativeModule } from 'expo-modules-core';
import * as Sharing from 'expo-sharing';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Platform, Pressable, ScrollView, Share, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconButton, Sheet, useToast } from '@/components/ui';
import { applyUpdate, fetchUpdate, updateInfo } from '@/lib/appupdate';
import { openLink } from '@/lib/classroom';
import { backupAll, listBackups, NOTES_SITE, refreshDrive, restoreBackup, signIn, signOut, useDrive, type DriveBackup } from '@/lib/drive';
import { fsx } from '@/lib/fsx';
import { checkCloud, syncNow, useCloud, type NetKind } from '@/lib/icloud';
import { useLibrary } from '@/lib/library';
import type { PageSizeId, PaperColor, PaperStyle } from '@/lib/model';
import { PAGE_SIZES } from '@/lib/model';
import { PAPERS, PAPER_STYLES } from '@/lib/paper';
import { ACCENTS, DEFAULTS, RESET_KEEPS, useSettings, useTheme, type Settings } from '@/lib/settings';

// ---- The tabs ----

type TabId = 'general' | 'writing' | 'pencil' | 'paper' | 'sync' | 'study' | 'privacy' | 'about';
const TAB_INFO: { id: TabId; label: string; icon: string; tint: string; blurb: string }[] = [
  { id: 'general', label: 'Look & Home', icon: 'paintpalette', tint: '#0A84FF', blurb: 'Colours, Home, the library' },
  { id: 'writing', label: 'Writing', icon: 'pencil.tip', tint: '#FF9500', blurb: 'Pens, shapes, text' },
  { id: 'pencil', label: 'Pencil & Touch', icon: 'applepencil', tint: '#5856D6', blurb: 'Gestures, eraser, toolbar' },
  { id: 'paper', label: 'Paper & Pages', icon: 'doc.text', tint: '#34C759', blurb: 'New notes, history' },
  { id: 'sync', label: 'Backup & Sync', icon: 'icloud', tint: '#32ADE6', blurb: 'iCloud, Google Drive, website' },
  { id: 'study', label: 'Study', icon: 'book', tint: '#FF2D55', blurb: 'Quizzes, flashcards, classes' },
  { id: 'privacy', label: 'Data & Privacy', icon: 'hand.raised', tint: '#30B0C7', blurb: 'Storage, move settings, reset' },
  { id: 'about', label: 'About', icon: 'info.circle', tint: '#8E8E93', blurb: 'Version and updates' },
];

// ---- Rows described as data ----

type Option<T extends string | number = string> = { id: T; label: string };
type Item = { id: string; icon: string; label: string; note?: string; keywords?: string; danger?: boolean } & (
  | { kind: 'toggle'; value: boolean; onChange: (v: boolean) => void }
  | { kind: 'choice'; value: string | number; options: Option<any>[]; onPick: (v: any) => void; stacked?: boolean }
  | { kind: 'chips'; value: string; options: Option[]; onPick: (v: string) => void }
  | { kind: 'press'; onPress: () => void; value?: string }
  | { kind: 'info'; value: string }
  | { kind: 'node'; node: ReactNode }
);
type Sec = { title?: string; footer?: string; items: Item[]; node?: ReactNode };

const TintCtx = createContext('#0A84FF');

// ---- Building blocks ----

function Section({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: 7 }}>
      {title ? <Text style={{ color: t.faint, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.7, paddingHorizontal: 8 }}>{title.toUpperCase()}</Text> : null}
      <View style={{ borderRadius: 16, borderCurve: 'continuous', backgroundColor: t.card, borderWidth: 1, borderColor: t.line, overflow: 'hidden' }}>{children}</View>
      {footer ? <Text style={{ color: t.faint, fontSize: 12.5, lineHeight: 17, paddingHorizontal: 8 }}>{footer}</Text> : null}
    </View>
  );
}

function Row({ icon, label, note, right, below, onPress, last, danger }: {
  icon: string; label: string; note?: string; right?: ReactNode; below?: ReactNode; onPress?: () => void; last?: boolean; danger?: boolean;
}) {
  const t = useTheme();
  const tint = useContext(TintCtx);
  const c = danger ? t.danger : tint;
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label}
      style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 9, minHeight: 54, justifyContent: 'center', backgroundColor: pressed ? t.chip : 'transparent', borderBottomWidth: last ? 0 : 1, borderBottomColor: t.line })}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 31, height: 31, borderRadius: 8, borderCurve: 'continuous', backgroundColor: c, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={icon} size={15} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: danger ? t.danger : t.text, fontSize: 16 }}>{label}</Text>
          {note ? <Text style={{ color: t.sub, fontSize: 13, lineHeight: 18, marginTop: 2 }}>{note}</Text> : null}
        </View>
        <View style={{ flexShrink: 0 }}>{right ?? (onPress ? <Icon name="chevron.right" size={13} color={t.faint} /> : null)}</View>
      </View>
      {below ? <View style={{ marginTop: 10, marginLeft: 43 }}>{below}</View> : null}
    </Pressable>
  );
}

function Choice<T extends string | number>({ value, options, onPick }: { value: T; options: Option<T>[]; onPick: (v: T) => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: t.chip, borderRadius: 10, padding: 2 }}>
      {options.map((o) => (
        <Pressable key={String(o.id)} onPress={() => onPick(o.id)} accessibilityRole="button" accessibilityState={{ selected: value === o.id }} accessibilityLabel={o.label}
          style={{ paddingHorizontal: 12, height: 29, borderRadius: 8, justifyContent: 'center', backgroundColor: value === o.id ? t.elev : 'transparent' }}>
          <Text style={{ color: value === o.id ? t.text : t.sub, fontSize: 13, fontWeight: '600' }}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Chips({ value, options, onPick }: { value: string; options: Option[]; onPick: (v: string) => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((o) => {
        const on = value === o.id;
        return (
          <Pressable key={o.id} onPress={() => onPick(o.id)} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
            style={{ paddingHorizontal: 12, height: 30, borderRadius: 15, justifyContent: 'center', backgroundColor: on ? t.accent : t.chip }}>
            <Text style={{ color: on ? t.accentText : t.text, fontSize: 13, fontWeight: '600' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A small button for the right end of a row. */
function Pill({ label, onPress, disabled, tone = 'accent' }: { label: string; onPress: () => void; disabled?: boolean; tone?: 'accent' | 'plain' | 'danger' }) {
  const t = useTheme();
  const bg = tone === 'accent' ? t.accent : tone === 'danger' ? t.danger + '1F' : t.chip;
  const fg = tone === 'accent' ? t.accentText : tone === 'danger' ? t.danger : t.text;
  return (
    <Pressable disabled={disabled} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => ({ paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 })}>
      <Text style={{ color: fg, fontSize: 14, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

/** Two arrows that turn while something is syncing. */
function Spinner({ busy, color, icon = 'arrow.triangle.2.circlepath' }: { busy: boolean; color: string; icon?: string }) {
  const r = useSharedValue(0);
  useEffect(() => {
    if (busy) { r.value = 0; r.value = withRepeat(withTiming(360, { duration: 900, easing: Easing.linear }), -1, false); }
    else { cancelAnimation(r); r.value = withTiming(0, { duration: 150 }); }
  }, [busy, r]);
  const st = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  return <Animated.View style={st}><Icon name={icon} size={22} color={color} /></Animated.View>;
}

/** The big status card at the top of a service: a coloured badge, a headline, detail lines, a button. */
function StatusCard({ tone, icon, spinning, title, lines, action, children }: {
  tone: string; icon: string; spinning?: boolean; title: string; lines: string[]; action?: ReactNode; children?: ReactNode;
}) {
  const t = useTheme();
  return (
    <View style={{ padding: 16, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: tone + '22', alignItems: 'center', justifyContent: 'center' }}>
          {spinning !== undefined ? <Spinner busy={spinning} color={tone} icon={icon} /> : <Icon name={icon} size={22} color={tone} />}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: t.text, fontSize: 17, fontWeight: '700' }}>{title}</Text>
          {lines.filter(Boolean).map((l, i) => <Text key={i} style={{ color: i === 0 ? t.sub : t.faint, fontSize: i === 0 ? 13.5 : 12.5, lineHeight: 18 }}>{l}</Text>)}
        </View>
      </View>
      {action ? <View style={{ flexDirection: 'row', justifyContent: 'flex-start', marginLeft: 62 }}>{action}</View> : null}
      {children}
    </View>
  );
}

const NET_NAME: Record<NetKind, string> = { wifi: 'Wi-Fi', wired: 'Wired', cellular: 'Cellular', none: 'Offline', other: '' };
const STREAM: { id: string; label: string; v: number }[] = [
  { id: 'off', label: 'Off', v: 0 }, { id: 'low', label: 'Light', v: 0.3 }, { id: 'mid', label: 'Medium', v: 0.6 }, { id: 'high', label: 'Strong', v: 0.9 },
];
const FONTS: Option[] = [
  { id: 'system', label: 'System' }, { id: 'serif', label: 'Serif' }, { id: 'mono', label: 'Mono' }, { id: 'hand', label: 'Hand' }, { id: 'round', label: 'Round' },
];
const ago = (at: number) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const clock = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const mb = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`;

function dirSize(dir: string, depth = 0): number {
  let total = 0;
  try {
    for (const name of fsx.list(dir)) {
      const p = `${dir}/${name}`;
      const sz = fsx.size(p);
      if (sz > 0) total += sz;
      else if (depth < 4) total += dirSize(p, depth + 1);
    }
  } catch {}
  return total;
}

// ---- The screen ----

export default function SettingsScreen() {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const wide = width >= 700;
  const { s, set } = useSettings();
  const [tab, setTab] = useState<TabId>('general');
  const [query, setQuery] = useState('');
  const reduce = !!s.reduceMotion;
  const cloud = useCloud();
  const drive = useDrive();

  useEffect(() => { refreshDrive().catch(() => {}); checkCloud().catch(() => {}); }, []);

  // Cross-fade and a short slide towards the tab you picked (~200 ms); a plain fade with Reduce Motion.
  const p = useSharedValue(1);
  const dir = useSharedValue(1);
  const prevIdx = useRef(0);
  const pick = (id: TabId) => {
    setQuery('');
    if (id === tab) return;
    if (s.haptics !== false) Haptics.selectionAsync().catch(() => {});
    const i = TAB_INFO.findIndex((x) => x.id === id);
    dir.value = i >= prevIdx.current ? 1 : -1;
    prevIdx.current = i;
    setTab(id);
  };
  useEffect(() => {
    p.value = 0;
    p.value = withTiming(1, { duration: reduce ? 150 : 200, easing: Easing.out(Easing.cubic) });
  }, [tab, reduce, p]);
  const paneStyle = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: reduce ? [] : wide ? [{ translateY: (1 - p.value) * 12 * dir.value }] : [{ translateX: (1 - p.value) * 16 * dir.value }],
  }));

  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const cur = TAB_INFO.find((x) => x.id === tab)!;
  const searching = query.trim().length > 0;

  const icloudOk = cloud.status === 'on' && s.icloud !== false && !cloud.error;
  const driveOk = !!drive.email && !drive.error;

  // The little status pills under the title: where your notes are being kept right now.
  const chips = (
    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
      {[
        { label: cloud.status === 'on' && s.icloud !== false ? (cloud.error ? 'iCloud: problem' : 'iCloud on') : cloud.status === 'unavailable' ? 'iCloud unavailable' : 'iCloud off', good: icloudOk, bad: !!cloud.error || cloud.status === 'unavailable' },
        { label: !drive.email ? 'Drive: not signed in' : drive.error ? 'Drive: problem' : s.driveSync ? 'Drive on' : 'Drive signed in', good: driveOk && !!s.driveSync, bad: !!drive.error },
      ].map((c) => (
        <Pressable key={c.label} onPress={() => pick('sync')} accessibilityRole="button" accessibilityLabel={c.label}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 26, borderRadius: 13, backgroundColor: t.chip }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.bad ? t.danger : c.good ? '#34C759' : t.faint }} />
          <Text style={{ color: t.sub, fontSize: 12.5, fontWeight: '600' }}>{c.label}</Text>
        </Pressable>
      ))}
    </View>
  );

  const search = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 38, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.chip }}>
      <Icon name="magnifyingglass" size={14} color={t.faint} />
      <TextInput value={query} onChangeText={setQuery} placeholder="Search settings" placeholderTextColor={t.faint} autoCorrect={false} autoCapitalize="none" returnKeyType="search" clearButtonMode="while-editing"
        accessibilityLabel="Search settings" style={{ flex: 1, color: t.text, fontSize: 16, paddingVertical: 0 }} />
    </View>
  );

  const tabList = wide ? (
    <ScrollView style={{ width: 290, borderRightWidth: 1, borderRightColor: t.line, backgroundColor: t.side }} contentContainerStyle={{ padding: 14, gap: 14 }} keyboardShouldPersistTaps="handled">
      {search}
      <View style={{ gap: 2 }}>
        {TAB_INFO.map((x) => {
          const on = !searching && x.id === tab;
          return (
            <Pressable key={x.id} onPress={() => pick(x.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={x.label}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, height: 50, paddingHorizontal: 10, borderRadius: 12, borderCurve: 'continuous', backgroundColor: on ? t.accent : pressed ? t.chip : 'transparent' })}>
              <View style={{ width: 31, height: 31, borderRadius: 8, borderCurve: 'continuous', backgroundColor: on ? '#FFFFFF33' : x.tint, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={x.icon} size={15} color="#FFFFFF" />
              </View>
              <Text numberOfLines={1} style={{ flex: 1, color: on ? t.accentText : t.text, fontSize: 16, fontWeight: on ? '600' : '400' }}>{x.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {chips}
    </ScrollView>
  ) : (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      <View style={{ paddingHorizontal: 14 }}>{search}</View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 14, gap: 8 }}>
        {TAB_INFO.map((x) => {
          const on = !searching && x.id === tab;
          return (
            <Pressable key={x.id} onPress={() => pick(x.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={x.label}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: on ? t.accent : t.chip }}>
              <Icon name={x.icon} size={13} color={on ? t.accentText : t.sub} />
              <Text style={{ color: on ? t.accentText : t.text, fontSize: 14, fontWeight: '600' }}>{x.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: ins.top }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, height: 52, gap: 4 }}>
        <IconButton name="chevron.left" label="Back to notes" onPress={back} />
        <Text style={{ flex: 1, color: t.text, fontSize: 22, fontWeight: '800', marginLeft: 6 }}>Settings</Text>
      </View>
      <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column', borderTopWidth: wide ? 1 : 0, borderTopColor: t.line }}>
        {tabList}
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 60 + ins.bottom, maxWidth: 720, width: '100%', alignSelf: 'center' }}>
          {searching ? <Results query={query} s={s} set={set} onTab={pick} /> : (
            <>
              {wide ? (
                <View style={{ marginBottom: 18, paddingHorizontal: 4, gap: 2 }}>
                  <Text style={{ color: t.text, fontSize: 30, fontWeight: '800', letterSpacing: -0.5 }}>{cur.label}</Text>
                  <Text style={{ color: t.faint, fontSize: 14 }}>{cur.blurb}</Text>
                </View>
              ) : null}
              <Animated.View key={tab} style={[{ gap: 24 }, paneStyle]}>
                <TintCtx.Provider value={cur.tint}><Pane tab={tab} s={s} set={set} /></TintCtx.Provider>
              </Animated.View>
            </>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

/** Rows, drawn from their description. */
function Items({ items }: { items: Item[] }) {
  return (
    <>
      {items.map((it, i) => {
        const last = i === items.length - 1;
        const base = { icon: it.icon, label: it.label, note: it.note, last, danger: it.danger };
        switch (it.kind) {
          case 'toggle': return <Row key={it.id} {...base} onPress={() => it.onChange(!it.value)} right={<Switch accessibilityLabel={it.label} value={it.value} onValueChange={it.onChange} />} />;
          case 'choice': return it.stacked
            ? <Row key={it.id} {...base} below={<ChoiceScroll value={it.value} options={it.options} onPick={it.onPick} />} />
            : <Row key={it.id} {...base} right={<Choice value={it.value} options={it.options} onPick={it.onPick} />} />;
          case 'chips': return <Row key={it.id} {...base} below={<Chips value={it.value} options={it.options} onPick={it.onPick} />} />;
          case 'press': return <Row key={it.id} {...base} onPress={it.onPress} right={it.value ? <ValueText v={it.value} /> : undefined} />;
          case 'info': return <Row key={it.id} {...base} right={<ValueText v={it.value} />} />;
          case 'node': return <Row key={it.id} {...base} below={it.node} />;
        }
      })}
    </>
  );
}
const ValueText = ({ v }: { v: string }) => { const t = useTheme(); return <Text style={{ color: t.sub, fontSize: 15 }}>{v}</Text>; };
function ChoiceScroll({ value, options, onPick }: { value: string | number; options: Option<any>[]; onPick: (v: any) => void }) {
  return <Choice value={value} options={options} onPick={onPick} />;
}

function Sections({ secs }: { secs: Sec[] }) {
  return (
    <>
      {secs.map((sec, i) => (
        sec.node ? <View key={i}>{sec.node}</View> : (
          <Section key={i} title={sec.title} footer={sec.footer}><Items items={sec.items} /></Section>
        )
      ))}
    </>
  );
}

function Pane({ tab, s, set }: { tab: TabId; s: Settings; set: (p: Partial<Settings>) => void }) {
  const secs = useTabs(s, set)[tab];
  return <Sections secs={secs} />;
}

/** Search: every row from every tab whose name, note or keywords have the words typed. */
function Results({ query, s, set, onTab }: { query: string; s: Settings; set: (p: Partial<Settings>) => void; onTab: (t: TabId) => void }) {
  const t = useTheme();
  const tabs = useTabs(s, set);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = TAB_INFO.map((info) => ({
    info,
    items: tabs[info.id].flatMap((sec) => sec.items).filter((it) => {
      const hay = `${it.label} ${it.note ?? ''} ${it.keywords ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }),
  })).filter((h) => h.items.length);
  if (!hits.length) {
    return (
      <View style={{ alignItems: 'center', paddingTop: 60, gap: 8 }}>
        <Icon name="magnifyingglass" size={30} color={t.faint} />
        <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>Nothing matches “{query.trim()}”</Text>
        <Text style={{ color: t.sub, fontSize: 14, textAlign: 'center' }}>Try a shorter word, like “pen”, “backup” or “dark”.</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 22 }}>
      {hits.map((h) => (
        <TintCtx.Provider key={h.info.id} value={h.info.tint}>
          <Section title={h.info.label}><Items items={h.items} /></Section>
          <Pressable onPress={() => onTab(h.info.id)} accessibilityRole="button" accessibilityLabel={`Open ${h.info.label}`} style={{ marginTop: -14, paddingHorizontal: 8 }}>
            <Text style={{ color: t.accent, fontSize: 14, fontWeight: '600' }}>Open {h.info.label} ›</Text>
          </Pressable>
        </TintCtx.Provider>
      ))}
    </View>
  );
}

// ---- What's on each tab ----

function useTabs(s: Settings, set: (p: Partial<Settings>) => void): Record<TabId, Sec[]> {
  const t = useTheme();
  const { toast } = useToast();
  const dp = s.defaultPaper ?? { style: 'blank' as PaperStyle, color: 'white' as PaperColor, size: 'letter' as PageSizeId };
  const put = (p: Partial<NonNullable<Settings['defaultPaper']>>) => set({ defaultPaper: { ...dp, ...p } });
  const sv = s.streamline ?? 0.2;   // the same light default the pens use
  const near = STREAM.reduce((a, b) => (Math.abs(b.v - sv) < Math.abs(a.v - sv) ? b : a));
  const tog = (id: string, icon: string, label: string, key: keyof Settings, note?: string, opts: { on?: boolean; keywords?: string } = {}): Item => {
    const dflt = opts.on ?? false;
    return { id, icon, label, note, keywords: opts.keywords, kind: 'toggle', value: s[key] === undefined ? dflt : !!s[key], onChange: (v) => set({ [key]: v } as Partial<Settings>) };
  };

  return {
    general: [
      { title: 'Style', footer: 'The accent colours buttons, selections and highlights. Your pens keep their own colours.', items: [
        { id: 'accent', icon: 'paintpalette', label: 'Accent colour', keywords: 'color theme blue', kind: 'node', node: (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {ACCENTS.map((c) => {
              const on = (s.accent ?? '#007AFF').toUpperCase() === c.hex;
              return (
                <Pressable key={c.hex} onPress={() => set({ accent: c.hex })} accessibilityRole="button" accessibilityLabel={`${c.name} accent`} accessibilityState={{ selected: on }} style={{ alignItems: 'center', gap: 4 }}>
                  <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.hex, borderWidth: on ? 3 : 0, borderColor: t.text, alignItems: 'center', justifyContent: 'center' }}>
                    {on ? <Icon name="checkmark" size={14} color="#fff" /> : null}
                  </View>
                  <Text style={{ color: on ? t.text : t.sub, fontSize: 11.5, fontWeight: '600' }}>{c.name}</Text>
                </Pressable>
              );
            })}
          </View>) },
        { id: 'appearance', icon: 'circle.lefthalf.filled', label: 'Appearance', keywords: 'dark mode light night', kind: 'choice', value: s.theme === 'dark' ? 'dark' : 'light', onPick: (v) => set({ theme: v }), options: [{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }] },
        { id: 'icontint', icon: 'pencil.tip', label: 'Toolbar icons', kind: 'choice', value: s.iconTint ?? 'slate', onPick: (v) => set({ iconTint: v }), options: [{ id: 'slate', label: 'Slate' }, { id: 'black', label: 'Black' }, { id: 'accent', label: 'Accent' }] },
        { id: 'bars', icon: 'rectangle.roundedtop', label: 'Bars', keywords: 'glass solid toolbar', kind: 'choice', value: s.solidBars ? 'solid' : 'glass', onPick: (v) => set({ solidBars: v === 'solid' }), options: [{ id: 'glass', label: 'Glass' }, { id: 'solid', label: 'Solid' }] },
      ] },
      { title: 'Home', items: [
        { id: 'name', icon: 'person.crop.circle', label: 'Your name', note: 'Home says hello to you by name.', keywords: 'greeting', kind: 'node', node: (
          <TextInput value={s.yourName ?? ''} onChangeText={(v) => set({ yourName: v.slice(0, 24) })} placeholder="First name" placeholderTextColor={t.faint} autoCorrect={false} maxLength={24}
            accessibilityLabel="Your name" style={{ height: 38, paddingHorizontal: 12, borderRadius: 10, backgroundColor: t.chip, color: t.text, fontSize: 16, maxWidth: 300 }} />) },
        tog('jump', 'arrow.uturn.forward', 'Jump back in card', 'showJumpBack', 'The big card on Home that reopens the note you were just in.', { on: true, keywords: 'recent last note' }),
        tog('stats', 'chart.bar', 'This week on Home', 'homeStats', 'Shows your notes worked on, streak, focus time and pages on Home.', { keywords: 'streak focus' }),
        tog('draw', 'paintbrush.pointed', 'Drawing Board', 'showDraw', 'Shows the Drawing Board on Home and in the sidebar.'),
        tog('classroom', 'graduationcap', 'Classroom', 'showClassroom', 'Shows Classroom in the sidebar.', { keywords: 'google school' }),
      ] },
      { title: 'Library', items: [
        { id: 'view', icon: 'square.grid.2x2', label: 'Library view', kind: 'choice', value: s.view, onPick: (v) => set({ view: v }), options: [{ id: 'grid', label: 'Grid' }, { id: 'list', label: 'List' }] },
        { id: 'cardsize', icon: 'square.grid.3x3', label: 'Card size', note: 'How big the notes are in the grid.', keywords: 'grid thumbnails', kind: 'choice', value: s.cardSize ?? 'medium', onPick: (v) => set({ cardSize: v }), options: [{ id: 'small', label: 'Small' }, { id: 'medium', label: 'Medium' }, { id: 'large', label: 'Large' }] },
        tog('cardinfo', 'text.alignleft', 'Dates and page counts', 'cardInfo', 'Shown under each note. Turn off for a cleaner library.', { on: true }),
        { id: 'sort', icon: 'arrow.up.arrow.down', label: 'Sort notes by', kind: 'choice', value: s.sort, onPick: (v) => set({ sort: v }), options: [{ id: 'updated', label: 'Edited' }, { id: 'created', label: 'Created' }, { id: 'title', label: 'Title' }] },
        { id: 'titlestyle', icon: 'textformat', label: 'New notes are called', keywords: 'name title untitled', kind: 'choice', value: s.titleStyle ?? 'date', onPick: (v) => set({ titleStyle: v }), options: [{ id: 'date', label: 'Note Dec 5' }, { id: 'datetime', label: 'With time' }, { id: 'untitled', label: 'Untitled' }] },
        { id: 'trash', icon: 'trash', label: 'Keep deleted notes for', note: 'Recently Deleted empties itself after this long.', keywords: 'recently deleted bin', kind: 'choice', value: s.trashDays ?? 30, onPick: (v) => set({ trashDays: v }), options: [{ id: 7, label: '7 days' }, { id: 30, label: '30 days' }, { id: 90, label: '90 days' }, { id: 0, label: 'Forever' }] },
        tog('confirm', 'trash', 'Ask before deleting a note', 'confirmDelete', undefined, { on: true }),
      ] },
      { title: 'Feel', items: [
        tog('haptics', 'iphone.radiowaves.left.and.right', 'Haptics', 'haptics', 'Little taps when you pick a tool or a shape snaps.', { on: true, keywords: 'vibration' }),
        tog('motion', 'figure.walk.motion', 'Reduce motion', 'reduceMotion', 'Fades instead of slides.', { keywords: 'animation' }),
        tog('shareclean', 'rectangle.on.rectangle.slash', 'Hide tools when sharing the screen', 'shareClean', 'People watching a shared, mirrored or recorded screen see only the page. The tools stay on your iPad.', { on: true, keywords: 'mirror airplay record' }),
      ] },
    ],
    writing: [
      { title: 'Handwriting', items: [
        tog('scribble', 'scribble', 'Scribble', 'scribble', 'In a text box, Pencil handwriting turns into typing.', { on: true }),
        tog('scratch', 'scribble.variable', 'Scribble out to erase', 'scratchOut', 'Scribble back and forth over writing to delete it, like crossing it out. Undo brings it back.'),
        tog('straighthl', 'highlighter', 'Straight highlighter', 'straightMarker', 'A nearly straight highlighter swipe comes out ruler-straight.', { on: true }),
        { id: 'smooth', icon: 'waveform.path', label: 'Pen smoothing', note: 'Evens out the wobble in your hand.', keywords: 'streamline steady', kind: 'chips', value: near.id, onPick: (id) => set({ streamline: STREAM.find((x) => x.id === id)!.v }), options: STREAM },
        tog('softtips', 'pencil.tip', 'Tapered tips', 'softTips', 'Off: lines end on a clean round cap. On: every pen and pencil stroke starts and ends on a thin point, like a real nib.'),
        tog('tidy', 'wand.and.rays', 'Smooth ink when you lift', 'tidyOnLift', 'Off: your ink stays exactly as you drew it. On: each stroke is tidied a little as the Pencil lifts, which can make it shift slightly.'),
      ] },
      { title: 'Shapes', items: [
        tog('holdshape', 'triangle', 'Hold to snap shapes', 'holdToShape', 'Draw a line, circle, box or triangle and hold the Pencil still: it snaps clean.', { on: true }),
        tog('shapelock', 'angle', 'Shape lock', 'shapeLock', 'Shape tool lines go in 15° steps, boxes come out square, ellipses round.'),
        tog('shapefill', 'square.fill', 'Fill shapes', 'shapeFill'),
      ] },
      { title: 'Typing', items: [
        { id: 'font', icon: 'textformat', label: 'Text box font', kind: 'chips', value: s.textFont ?? 'system', onPick: (v) => set({ textFont: v }), options: FONTS },
      ] },
      { title: 'Diagnostics', items: [
        tog('inkstats', 'speedometer', 'Show ink speed', 'inkStats', 'Numbers on the page showing how fast the ink is on this iPad.'),
      ] },
    ],
    pencil: [
      { title: 'Apple Pencil and fingers', items: [
        { id: 'pencilTap', icon: 'hand.tap', label: 'Pencil double-tap', note: 'What double-tapping the side of an Apple Pencil does inside a note. “iPad setting” follows Settings > Apple Pencil on the iPad.', keywords: 'apple pencil gesture squeeze', kind: 'chips', value: s.pencilTap ?? 'system', onPick: (v) => set({ pencilTap: v as Settings['pencilTap'] }),
          options: [{ id: 'system', label: 'iPad setting' }, { id: 'eraser', label: 'Switch to eraser' }, { id: 'last', label: 'Previous tool' }, { id: 'options', label: 'Tool options' }] },
        tog('fingerdraws', 'hand.draw', 'Draw with finger', 'fingerDraws', 'Off: only Apple Pencil writes, fingers scroll and zoom.', { keywords: 'touch palm' }),
        tog('smoothmove', 'hand.point.up.left', 'Smooth scrolling and zoom', 'smoothMove', 'The ink stays locked to the page while it moves. Turn off for the old way.', { on: true, keywords: 'pinch pan' }),
        tog('overclock', 'plus.magnifyingglass', 'Zoom overclock', 'zoomOverclock', 'Pinch in up to 1500% instead of 500%.'),
        tog('tapundo', 'hand.tap', 'Tap to undo', 'tapUndo', 'Tap with two fingers to undo, three to redo.'),
        tog('bubble', 'circle.dashed', 'Quick button', 'bubble', 'A button you can drag anywhere on a note. Tap it to flip between the eraser and your pen; hold it for more.'),
      ] },
      { title: 'Tools', items: [
        { id: 'eraser', icon: 'eraser', label: 'Eraser', note: 'What the eraser takes away.', kind: 'choice', stacked: true, value: s.eraser ?? 'partial', onPick: (v) => set({ eraser: v }), options: [{ id: 'partial', label: 'Partial' }, { id: 'stroke', label: 'Whole line' }, { id: 'hl', label: 'Highlighter only' }] },
        tog('lassobox', 'lasso', 'Rectangle lasso', 'lassoBox', 'The lasso draws a box instead of a free loop.'),
      ] },
      { title: 'Toolbar', items: [
        { id: 'dock', icon: 'rectangle.topthird.inset.filled', label: 'Toolbar position', kind: 'choice', stacked: true, value: s.toolDock ?? 'top', onPick: (v) => set({ toolDock: v }), options: [{ id: 'top', label: 'Top' }, { id: 'bottom', label: 'Bottom' }, { id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }] },
        tog('favs', 'star', 'Favourites bar', 'showFavs', 'The floating bar of your saved pens.', { on: true }),
        { id: 'resettools', icon: 'arrow.counterclockwise', label: 'Reset toolbar', note: 'Every tool back on the toolbar, in the first order.', kind: 'press',
          onPress: () => Alert.alert('Reset toolbar?', 'All tools come back in their first order.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Reset', onPress: () => set({ toolOrder: undefined, toolHidden: undefined, toolFirstPage: undefined, toolOn: undefined }) }]) },
      ] },
    ],
    paper: [
      { title: 'New notes', footer: "New notes start on this paper. You can still change a note's paper inside it.", items: [
        { id: 'paperstyle', icon: 'doc.text', label: 'Paper', keywords: 'lined grid dotted blank', kind: 'chips', value: dp.style, onPick: (v) => put({ style: v as PaperStyle }), options: PAPER_STYLES.map((x) => ({ id: x.id, label: x.name })) },
        { id: 'papercolor', icon: 'paintpalette', label: 'Colour', keywords: 'paper dark ivory', kind: 'node', node: (
          <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
            {PAPERS.map((x) => {
              const on = dp.color === x.id;
              return (
                <Pressable key={x.id} onPress={() => put({ color: x.id })} accessibilityRole="button" accessibilityLabel={`${x.name} paper`} accessibilityState={{ selected: on }} style={{ alignItems: 'center', gap: 4 }}>
                  <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: x.bg, borderWidth: on ? 3 : 1, borderColor: on ? t.accent : t.line }} />
                  <Text style={{ color: on ? t.accent : t.sub, fontSize: 11.5, fontWeight: '600' }}>{x.name}</Text>
                </Pressable>
              );
            })}
          </View>) },
        { id: 'papersize', icon: 'rectangle.portrait', label: 'Size', keywords: 'letter a4 page', kind: 'chips', value: dp.size ?? 'letter', onPick: (v) => put({ size: v as PageSizeId }), options: PAGE_SIZES.map((x) => ({ id: x.id, label: x.name })) },
      ] },
      { title: 'Pages', items: [
        tog('autopage', 'doc.badge.plus', 'Add pages automatically', 'autoPage', 'Write on the last page and a blank one appears after it. An empty last page is left out when you share or hand in.', { on: true }),
        tog('pagenums', 'number', 'Page numbers', 'pageNumbers', 'A small number under each page.'),
        tog('awake', 'sun.max', 'Keep screen on', 'keepAwake', "The iPad doesn't dim or lock while a note is open.", { keywords: 'sleep lock dim' }),
      ] },
      { title: 'History', items: [
        { id: 'versions', icon: 'clock.arrow.circlepath', label: 'Earlier copies kept', note: 'Every time you leave a note after changing it, Quill keeps a copy you can go back to. This is how many it keeps per note.', keywords: 'version history restore undo', kind: 'choice', stacked: true, value: s.versionsKept ?? 10, onPick: (v) => set({ versionsKept: v }), options: [{ id: 3, label: '3' }, { id: 10, label: '10' }, { id: 20, label: '20' }, { id: 40, label: '40' }] },
      ] },
    ],
    sync: [{ items: [], node: <BackupPane s={s} set={set} /> }, ...syncRows(s, set)],
    study: [
      { title: 'Study tools', items: [
        { id: 'study', icon: 'book', label: 'Study', note: 'Quizzes and review from your notes.', kind: 'press', onPress: () => router.push('/study') },
        { id: 'cards', icon: 'rectangle.on.rectangle', label: 'Flashcards', note: 'Import a deck and practise.', kind: 'press', onPress: () => router.push('/flashcards') },
        { id: 'ref', icon: 'books.vertical', label: 'Reference', kind: 'press', onPress: () => router.push('/reference') },
        { id: 'calc', icon: 'function', label: 'Calculator', keywords: 'graph desmos', kind: 'press', onPress: () => router.push('/calculator') },
      ] },
      { title: 'School', items: [
        { id: 'class', icon: 'graduationcap', label: 'Classroom', note: 'Assignments and hand in.', keywords: 'google homework', kind: 'press', onPress: () => router.push('/classroom') },
      ] },
    ],
    privacy: [
      { title: 'Storage', footer: 'Notes live on this iPad (and in iCloud or Google Drive only if you turn those on). Temporary files are the PDFs and copies made for sharing.', items: [
        { id: 'storage', icon: 'internaldrive', label: 'Notes on this iPad', keywords: 'space size megabytes', kind: 'node', node: <StorageRow /> },
      ] },
      { title: 'Your data', items: [
        { id: 'recents', icon: 'paintpalette', label: 'Clear recent colours', kind: 'press', onPress: () => { set({ recentColors: [] }); toast('Recent colours cleared'); } },
        { id: 'zoomreport', icon: 'square.and.arrow.up', label: 'Share zoom report', note: 'If zooming or scrolling goes wrong, send this right after. It holds only timings and freezes, nothing you wrote.', keywords: 'crash freeze log', kind: 'press',
          onPress: () => {
            try {
              const path = requireNativeModule<{ gestureLogPath(): string }>('QuillCanvas').gestureLogPath();
              Sharing.shareAsync('file://' + path, { mimeType: 'text/plain' }).catch(() => {});
            } catch { toast('No report on this device yet'); }
          } },
      ] },
      { title: 'Move your settings', footer: 'Export saves your settings (not your notes) as a file. Import on another iPad, or after a reinstall, to get the same setup.', items: [
        { id: 'exportset', icon: 'square.and.arrow.up', label: 'Export settings', keywords: 'save backup', kind: 'press', onPress: async () => {
          try {
            const keep = { ...s }; delete (keep as Partial<Settings>).tabs;
            await fsx.writeText('inkpad/out/quill-settings.json', JSON.stringify({ quillSettings: 1, at: Date.now(), settings: keep }, null, 1));
            await Sharing.shareAsync(fsx.uri('inkpad/out/quill-settings.json'), { mimeType: 'application/json', UTI: 'public.json' });
          } catch (e) { toast("Couldn't export: " + String((e as Error)?.message ?? e)); }
        } },
        { id: 'importset', icon: 'square.and.arrow.down', label: 'Import settings', kind: 'press', onPress: async () => {
          try {
            const r = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'public.json', 'text/plain'], copyToCacheDirectory: true });
            if (r.canceled || !r.assets?.[0]) return;
            const d = JSON.parse(await new File(r.assets[0].uri).text());
            if (!d || d.quillSettings !== 1 || typeof d.settings !== 'object') throw new Error("That isn't a Quill settings file.");
            const patch: Record<string, unknown> = {};
            for (const k of Object.keys(DEFAULTS)) if (k in d.settings && !RESET_KEEPS.includes(k as keyof Settings)) patch[k] = d.settings[k];
            if (d.settings.accent) patch.accent = d.settings.accent;
            set(patch as Partial<Settings>);
            toast(`Imported ${Object.keys(patch).length} settings`);
          } catch (e) { toast(String((e as Error)?.message ?? e)); }
        } },
      ] },
      { title: 'Reset', items: [
        { id: 'reset', icon: 'arrow.counterclockwise', label: 'Reset all settings', danger: true, note: 'Your notes, pens and favourites are kept.', kind: 'press',
          onPress: () => Alert.alert('Reset all settings?', 'Every setting goes back to how it was at first. Your notes, pens and favourites stay.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Reset', style: 'destructive', onPress: () => {
              const patch: Record<string, unknown> = {};
              for (const k of Object.keys({ ...DEFAULTS, ...s }) as (keyof Settings)[]) if (!RESET_KEEPS.includes(k)) patch[k] = DEFAULTS[k];
              set(patch as Partial<Settings>);
            } },
          ]) },
      ] },
    ],
    about: [
      { items: [], node: (
        <Section>
          <View style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
            <View style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="pencil.tip" size={30} color="#FFFFFF" />
            </View>
            <Text style={{ color: t.text, fontSize: 22, fontWeight: '800', marginTop: 6 }}>Quill</Text>
            <Text style={{ color: t.sub, fontSize: 14 }}>Version {Constants.expoConfig?.version ?? '?'}</Text>
          </View>
        </Section>) },
      { items: [], node: <UpdatePane /> },
      { title: 'Help', items: [
        { id: 'debug', icon: 'doc.on.doc', label: 'Share debug info', note: 'Version, build and what Quill can see. For when something is wrong and you want to send it to me.', keywords: 'support bug report', kind: 'press', onPress: () => {
          const i = updateInfo();
          Share.share({ message: `Quill ${i.version} (${i.build}) · update ${i.update}${i.when ? ' · ' + i.when : ''}\n${Platform.OS} ${String(Platform.Version)}\nAccent ${s.accent ?? 'default'} · theme ${s.theme}\niCloud ${s.icloud === false ? 'off' : 'on'} · Drive ${s.driveSync ? 'on' : 'off'}` }).catch(() => {});
        } },
        { id: 'site', icon: 'globe', label: 'My notes online', note: 'quill-study.pages.dev/notes', keywords: 'website', kind: 'press', onPress: () => openLink(NOTES_SITE) },
      ] },
    ],
  };
}

/** The searchable rows of the Backup & Sync tab (the big panels above them aren't searchable). */
function syncRows(s: Settings, set: (p: Partial<Settings>) => void): Sec[] {
  return [
    { title: 'Sync options', items: [
      { id: 'icloudwifi', icon: 'wifi', label: 'iCloud: only on Wi-Fi', note: 'Off: iCloud syncs on cellular data too.', kind: 'toggle', value: s.wifiOnlySync !== false, onChange: (v) => set({ wifiOnlySync: v }) },
      { id: 'drivewifi', icon: 'wifi', label: 'Google Drive: only on Wi-Fi', note: 'Backups wait for Wi-Fi.', kind: 'toggle', value: s.driveWifiOnly !== false, onChange: (v) => set({ driveWifiOnly: v }) },
      { id: 'driveformat', icon: 'doc.on.doc', label: 'Drive keeps', note: 'PDF is easy to read anywhere. Editable is a .quill copy you can restore as a real note. Both is safest.', keywords: 'pdf quill backup format', kind: 'choice', stacked: true, value: s.driveFormat ?? 'both', onPick: (v) => set({ driveFormat: v }), options: [{ id: 'pdf', label: 'PDF' }, { id: 'quill', label: 'Editable' }, { id: 'both', label: 'Both' }] },
    ] },
  ];
}

// ---- Storage ----

function StorageRow() {
  const t = useTheme();
  const { toast } = useToast();
  const [sizes, setSizes] = useState<{ notes: number; temp: number } | null>(null);
  const calc = () => setTimeout(() => setSizes({ notes: dirSize('inkpad/n'), temp: dirSize('inkpad/out') }), 30);
  useEffect(() => { const h = calc(); return () => clearTimeout(h); }, []);
  const lib = useLibrary();
  const live = lib.lib.notes.filter((n) => !n.trashed).length;
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: t.text, fontSize: 22, fontWeight: '800' }}>{sizes ? mb(sizes.notes) : 'Counting…'}<Text style={{ color: t.sub, fontSize: 14, fontWeight: '500' }}>{`  ·  ${live} ${live === 1 ? 'note' : 'notes'}`}</Text></Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ color: t.sub, fontSize: 13.5, flex: 1 }}>{sizes ? `Temporary files: ${mb(sizes.temp)}` : ''}</Text>
        <Pill tone="plain" label="Clear temporary files" disabled={!sizes || sizes.temp === 0}
          onPress={async () => { await fsx.remove('inkpad/out').catch(() => {}); toast('Temporary files cleared'); calc(); }} />
      </View>
    </View>
  );
}

// ---- Backup & Sync ----

function BackupPane({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }) {
  const t = useTheme();
  const { toast } = useToast();
  const cloud = useCloud();
  const drive = useDrive();
  const lib = useLibrary();
  const [, tick] = useState(0);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [backups, setBackups] = useState<DriveBackup[] | null>(null);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [signing, setSigning] = useState(false);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(i); }, []);

  // ---- iCloud ----
  const usable = cloud.status === 'on' && s.icloud !== false;
  const title = cloud.status === 'unavailable' ? 'iCloud isn’t available'
    : cloud.status === 'signed-out' ? 'Not signed in to iCloud'
    : cloud.status === 'checking' ? 'Checking iCloud…'
    : s.icloud === false ? 'iCloud sync is off'
    : cloud.busy ? 'Syncing…'
    : cloud.net === 'none' ? 'Offline'
    : cloud.waiting && cloud.net === 'cellular' ? 'Waiting for Wi-Fi'
    : cloud.error ? 'Last sync failed'
    : cloud.at ? 'Up to date' : 'Ready to sync';
  const detail = cloud.status === 'unavailable' ? 'This build of Quill isn’t allowed to use its iCloud storage. That is an Apple account setup step, not something on your iPad.'
    : cloud.status === 'signed-out' ? 'Sign in to iCloud, and turn on iCloud Drive for Quill in the iPad’s Settings > your name > iCloud > Apps Using iCloud.'
    : s.icloud === false ? 'Notes stay on this iPad only.'
    : cloud.error ? `${cloud.error}${cloud.retryAt && cloud.retryAt > Date.now() ? ` · trying again ${new Date(cloud.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}`
    : cloud.waiting && cloud.net === 'cellular' ? 'Your notes sync as soon as you’re on Wi-Fi.'
    : 'Notes sync between your devices on their own.';
  const ctone = cloud.error || cloud.status === 'unavailable' ? t.danger : usable ? t.accent : t.faint;
  const net = NET_NAME[cloud.net];
  const diagnose = async () => {
    let text = 'This version of Quill can’t report on iCloud.';
    try { text = await requireNativeModule<{ icloudDiagnose(): Promise<string> }>('QuillCanvas').icloudDiagnose(); } catch {}
    await checkCloud();
    Alert.alert('iCloud details', text, [{ text: 'Share…', onPress: () => Share.share({ message: 'Quill iCloud details\n' + text }).catch(() => {}) }, { text: 'OK' }]);
  };

  // ---- Google Drive ----
  const pct = drive.total ? Math.round(((drive.done ?? 0) / drive.total) * 100) : 0;
  const dtone = drive.error ? t.danger : drive.email ? t.accent : t.faint;
  const dtitle = drive.busy ? `Backing up${drive.total ? ` ${Math.min((drive.done ?? 0) + 1, drive.total)} of ${drive.total}` : '…'}`
    : !drive.checked ? 'Checking…'
    : !drive.email ? 'Not signed in to Google'
    : drive.error ? (drive.relogin ? 'Sign in again' : 'Last backup failed')
    : drive.at ? 'Backed up' : 'Signed in';
  const ddetail = drive.busy ? (drive.what ?? '')
    : !drive.email ? 'Sign in to keep a copy of your notes in your own Google Drive, and to see them on the website.'
    : drive.error ? drive.error
    : drive.at ? `Last backup ${clock(drive.at)} (${ago(drive.at)})${drive.lastCount ? ` · ${drive.lastCount} ${drive.lastCount === 1 ? 'note' : 'notes'} sent` : ' · everything was already up to date'}` : 'Turn on “Back up when I leave a note”, or back up everything now.';

  const doSignIn = async () => {
    if (signing) return;
    setSigning(true);
    try { const e = await signIn(); toast(`Signed in as ${e}`); }
    catch (e) { if (String((e as Error)?.message) !== 'cancelled') toast(String((e as Error)?.message ?? e)); }
    finally { setSigning(false); }
  };
  const toggleDrive = async (v: boolean) => {
    if (!v) { set({ driveSync: false }); return; }
    if (!drive.email || drive.relogin) {
      try { await signIn(); } catch (e) { if (String((e as Error)?.message) !== 'cancelled') toast(String((e as Error)?.message ?? e)); return; }
    }
    set({ driveSync: true });
    toast('Notes will be backed up when you leave them');
    backupAll(lib, { wifiOnly: s.driveWifiOnly !== false }).catch(() => {});
  };
  const backUp = async (force = false) => {
    try {
      if (!drive.email || drive.relogin) await signIn();
      const r = await backupAll(lib, { wifiOnly: s.driveWifiOnly !== false, force });
      toast(r.failed ? `${r.sent} backed up, ${r.failed} failed` : r.sent ? `${r.sent} ${r.sent === 1 ? 'note' : 'notes'} backed up` : 'Everything is already backed up');
    } catch (e) { if (String((e as Error)?.message) !== 'cancelled') toast(String((e as Error)?.message ?? e)); }
  };
  const openRestore = async () => {
    setRestoreOpen(true); setBackups(null); setRestoreMsg('');
    try { if (!drive.email || drive.relogin) await signIn(); setBackups(await listBackups()); }
    catch (e) { setRestoreMsg(String((e as Error)?.message ?? e)); setBackups([]); }
  };
  const restore = async (b: DriveBackup) => {
    setRestoreMsg(`Restoring ${b.name}…`);
    try { const r = await restoreBackup(b.id, lib); setRestoreMsg(''); setRestoreOpen(false); toast(`Restored “${r.title}”`); }
    catch (e) { setRestoreMsg(String((e as Error)?.message ?? e)); }
  };

  return (
    <View style={{ gap: 24 }}>
      <Section title="iCloud" footer="Quill checks your connection while it's open and syncs the moment Wi-Fi comes back. Failed syncs try again after 30 seconds, 2 minutes, then every 10 minutes.">
        <StatusCard tone={ctone} icon={usable ? 'arrow.triangle.2.circlepath' : 'icloud.slash'} spinning={usable ? cloud.busy : undefined} title={title}
          lines={[detail, cloud.at ? `Last synced ${clock(cloud.at)} (${ago(cloud.at)})${net ? ` · ${net}` : ''}` : `Not synced yet${net ? ` · ${net}` : ''}`]}
          action={<Pill label={cloud.busy ? 'Syncing' : 'Sync now'} disabled={!usable || cloud.busy} onPress={() => { syncNow(lib.current, lib.adopt).catch(() => {}); }} />} />
        <View style={{ borderTopWidth: 1, borderTopColor: t.line }}>
          <Row icon="icloud" label="Sync notes with iCloud"
            right={<Switch accessibilityLabel="Sync notes with iCloud" disabled={cloud.status !== 'on'} value={cloud.status === 'on' && s.icloud !== false} onValueChange={(v) => set({ icloud: v })} />} />
          <Row icon="questionmark.circle" label="Why isn’t this working?" note="Shows exactly what iCloud tells Quill, so a problem can be pinned down." onPress={diagnose} last />
        </View>
      </Section>

      <Section title="Google Drive" footer="Quill only ever sees the files it made in your Drive, nothing else. The first sign-in may show Google’s “not verified” page: choose Advanced, then continue.">
        <StatusCard tone={dtone} icon={drive.email ? 'externaldrive' : 'externaldrive.badge.xmark'} spinning={drive.email ? drive.busy : undefined} title={dtitle}
          lines={[ddetail, drive.email ? `Signed in as ${drive.email}` : '']}
          action={!drive.email || drive.relogin
            ? <Pill label={signing ? 'Opening…' : drive.relogin ? 'Sign in again' : 'Sign in'} disabled={signing} onPress={doSignIn} />
            : <Pill label={drive.busy ? `${pct}%` : 'Back up now'} disabled={drive.busy} onPress={() => backUp(false)} />}>
          {drive.busy && drive.total ? (
            <View style={{ height: 6, borderRadius: 3, backgroundColor: t.chip, overflow: 'hidden' }}>
              <View style={{ width: `${Math.max(4, pct)}%`, height: 6, backgroundColor: t.accent }} />
            </View>
          ) : null}
          {drive.failed.length ? <Text style={{ color: t.danger, fontSize: 12.5 }}>Didn’t go up: {drive.failed.slice(0, 4).join(', ')}{drive.failed.length > 4 ? ` and ${drive.failed.length - 4} more` : ''}</Text> : null}
        </StatusCard>
        <View style={{ borderTopWidth: 1, borderTopColor: t.line }}>
          <Row icon="arrow.triangle.2.circlepath" label="Back up when I leave a note" note="Each changed note goes to Drive › Quill when you close it."
            onPress={() => toggleDrive(!s.driveSync)} right={<Switch accessibilityLabel="Back up when I leave a note" value={!!s.driveSync} onValueChange={toggleDrive} />} />
          <Row icon="clock.arrow.circlepath" label="Back up everything again" note="Sends every note, even ones that haven’t changed." onPress={() => backUp(true)} />
          <Row icon="square.and.arrow.down" label="Restore from Google Drive" note="Brings an editable backup back as a new note, on this iPad or a new one." onPress={openRestore} last={!drive.email} />
          {drive.email ? <Row icon="rectangle.portrait.and.arrow.right" label="Sign out of Google" last danger onPress={() => Alert.alert('Sign out of Google?', 'Backups stop. What is already in your Drive stays there.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => { set({ driveSync: false }); signOut().catch(() => {}); } }])} /> : null}
        </View>
      </Section>

      <Section title="Website" footer={drive.email ? `Sign in with ${drive.email} on the website to see your PDFs and download your backups from any computer.` : 'Sign in to Google above first, then use the same account on the website.'}>
        <Row icon="globe" label="Open my notes website" note="quill-study.pages.dev/notes" onPress={() => openLink(NOTES_SITE)} last />
      </Section>

      <Sheet visible={restoreOpen} onClose={() => setRestoreOpen(false)} title="Restore from Google Drive" width={480}>
        {backups === null ? <Text style={{ color: t.sub, fontSize: 15, paddingVertical: 16 }}>Looking in your Drive…</Text> : null}
        {restoreMsg ? <Text style={{ color: restoreMsg.startsWith('Restoring') ? t.sub : t.danger, fontSize: 14, paddingBottom: 10 }}>{restoreMsg}</Text> : null}
        {backups && !backups.length && !restoreMsg ? <Text style={{ color: t.sub, fontSize: 15, lineHeight: 21, paddingVertical: 8 }}>No backups yet. Turn on “Back up when I leave a note” or tap Back up now, then they appear here.</Text> : null}
        {(backups ?? []).map((b) => (
          <Pressable key={b.id} onPress={() => restore(b)} accessibilityRole="button" accessibilityLabel={`Restore ${b.name}`}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.line, opacity: pressed ? 0.6 : 1 })}>
            <Icon name="doc.text" size={18} color={t.accent} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>{b.name}</Text>
              <Text style={{ color: t.faint, fontSize: 12.5 }}>Backed up {clock(b.modified)}</Text>
            </View>
            <Text style={{ color: t.accent, fontSize: 14, fontWeight: '700' }}>Restore</Text>
          </Pressable>
        ))}
      </Sheet>
    </View>
  );
}

// ---- About ----

function UpdatePane() {
  const t = useTheme();
  const info = updateInfo();
  const [state, setState] = useState<'idle' | 'looking' | 'ready' | 'none' | 'failed' | 'off'>('idle');
  const look = async () => {
    if (state === 'ready') { applyUpdate(); return; }
    setState('looking');
    setState(await fetchUpdate(true));
  };
  const note = state === 'looking' ? 'Looking…' : state === 'ready' ? 'An update is ready. Tap to restart Quill and use it.'
    : state === 'none' ? 'Quill is up to date.' : state === 'failed' ? "Couldn't reach the update server. Try again on Wi-Fi."
    : state === 'off' ? 'Updates come with the app in this version.' : 'Small fixes arrive on their own; this checks right now.';
  return (
    <Section title="This copy of Quill" footer="Changes to the ink itself come as a new build in TestFlight or the App Store; everything else can arrive as a small update.">
      <Row icon="number" label="Build" right={<Text style={{ color: t.sub, fontSize: 15 }}>{info.version} ({info.build})</Text>} />
      <Row icon="arrow.down.circle" label="Update" right={<Text style={{ color: t.sub, fontSize: 15 }}>{info.update}{info.when ? ` · ${info.when}` : ''}</Text>} />
      <Row icon="arrow.triangle.2.circlepath" label={state === 'ready' ? 'Restart to update' : 'Check for updates'} note={note} onPress={state === 'looking' ? undefined : look} last />
    </Section>
  );
}
