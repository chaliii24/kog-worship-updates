import React, { useEffect, useRef, useState } from 'react';
import {
  Play, Square, RefreshCw, Clock, Hourglass, Crosshair, Monitor, Images, Film,
  X, PanelRight, Pause, Volume2, FileText, Type, Crop, LayoutTemplate, Trash2,
  Check, Save, Upload, ChevronDown,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useApp } from '../context/AppContext';
import { stubTap } from '../lib/anim';
import { GRADIENT_PACK } from '../lib/backgrounds';
import {
  DEFAULT_COUNTDOWN, ANIMATED_GRADIENTS, COUNTDOWN_FONTS, countdownFontId,
  countdownWatermarkCfg, resolveCountdownWatermark, probeVideoAudio, formatCountdownTime,
  FALLBACK_GOOGLE_FAMILIES, googleFontEntry, ensureCountdownFont, countdownFontFamilyName,
} from './CountdownFace';
import CountdownPreview from './CountdownPreview';
import { dailyVerseFor } from '../lib/dailyVerse';

const PRESETS = [
  [60, '1m'], [180, '3m'], [300, '5m'], [600, '10m'], [900, '15m'], [1800, '30m'],
];
// Video countdown's OWN preset strip (spec: 1/3/5/10/15/20/30/60). The shared
// PRESETS above stay exactly as they were for normal and slideshow modes.
const VIDEO_PRESETS = [
  [60, '1m'], [180, '3m'], [300, '5m'], [600, '10m'], [900, '15m'], [1200, '20m'], [1800, '30m'], [3600, '60m'],
];

const DEFAULT_BG_MEDIA = {
  kind: 'slideshow', images: [], slideSec: 5, video: null, loop: true,
  videoAudio: { enabled: true, volume: 0.9, muted: false, fadeSec: 0 },
};

// Redesign palette (reference spec).
const P = {
  bg: '#121212',
  surface: '#1B1B1B',
  card: '#242424',
  border: '#333333',
  accent: '#F5B800',
  live: '#22C55E',
  text: '#F4F4F5',
  sub: '#A1A1AA',
  faint: '#71717A',
  input: '#181818',
  danger: '#EF4444',
};
const UI_FONT = "'Inter', 'Inter Variable', system-ui, sans-serif";
const MONO_FONT = "'JetBrains Mono', ui-monospace, 'Cascadia Mono', Consolas, monospace";

const labelStyle = {
  display: 'block', fontSize: 10.5, color: P.sub, fontWeight: 700,
  textTransform: 'uppercase', letterSpacing: 0.9, marginBottom: 6,
};
const inputStyle = {
  width: '100%', boxSizing: 'border-box', background: P.input, color: P.text,
  border: '1px solid ' + P.border, borderRadius: 8, padding: '9px 11px',
  fontSize: 12.5, outline: 'none', fontFamily: UI_FONT,
};
const cardBox = { background: P.card, border: '1px solid ' + P.border, borderRadius: 10, padding: '11px 12px' };
const smallBtn = {
  background: P.card, border: '1px solid ' + P.border, color: P.text,
  borderRadius: 7, padding: '6px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', fontFamily: UI_FONT,
};
const amberBtn = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
  background: P.accent, border: '1px solid ' + P.accent, color: '#121212',
  borderRadius: 7, padding: '7px 12px', fontSize: 11.5, fontWeight: 800, cursor: 'pointer', fontFamily: UI_FONT,
};
const iconBtn = {
  background: 'transparent', border: '1px solid ' + P.border, color: P.danger,
  borderRadius: 7, padding: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
};

// Full-config template snapshot keys (live timing is never saved).
const TEMPLATE_KEYS = [
  'title', 'subtext', 'mode', 'durationSec', 'targetTime', 'showOn', 'overtime',
  'titleSize', 'timeSize', 'subtextSize', 'welcomeOn', 'welcomeText', 'welcomeSize',
  'verseOn', 'verseMode', 'verseText', 'verseRef', 'verseSize',
  'timeFont', 'titleFont', 'subtextFont', 'welcomeFont', 'verseFont',
  'bgType', 'bgValue', 'bgMedia', 'watermark',
];

function Toggle({ checked, onChange, label, hint }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: P.text }}>{label}</div>
        {hint ? <div style={{ fontSize: 10.5, color: P.sub, marginTop: 2, lineHeight: 1.45 }}>{hint}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={!!checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        style={{
          width: 38, height: 22, borderRadius: 999, border: '1px solid ' + (checked ? P.accent : P.border),
          background: checked ? P.accent : P.input, position: 'relative', cursor: 'pointer',
          flexShrink: 0, padding: 0, transition: 'background 0.15s ease',
        }}
      >
        <span style={{
          position: 'absolute', top: 2, left: checked ? 18 : 2, width: 16, height: 16,
          borderRadius: '50%', background: checked ? '#121212' : P.sub, transition: 'left 0.15s ease',
        }} />
      </button>
    </div>
  );
}

function Segmented({ options, value, onPick }) {
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {options.map(([v, lbl, Icon]) => {
        const selected = value === v;
        return (
          <button
            key={v}
            type="button"
            onClick={() => onPick(v)}
            style={{
              flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
              background: selected ? P.accent : P.card, border: '1px solid ' + (selected ? P.accent : P.border),
              color: selected ? '#121212' : P.sub, borderRadius: 8, padding: '8px 4px',
              fontSize: 11.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: UI_FONT,
            }}
          >
            {Icon ? <Icon size={13} /> : null}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{lbl}</span>
          </button>
        );
      })}
    </div>
  );
}

function SliderRow({ label, value, min, max, step, onChange, unit = '%', disabled = false, labelWidth = 96 }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, opacity: disabled ? 0.5 : 1 }}>
      <label style={{ fontSize: 11, color: P.sub, fontWeight: 600, width: labelWidth, flexShrink: 0 }}>{label}</label>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ flex: 1, minWidth: 0, accentColor: P.accent, cursor: disabled ? 'default' : 'pointer' }}
      />
      <span style={{ fontSize: 11, color: P.sub, width: 42, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontFamily: MONO_FONT }}>{value}{unit}</span>
    </div>
  );
}

const STYLE_ROWS = [
  ['Timer', 'timeFont', 'timeSize', 120, 500, 4, 'mono'],
  ['Title', 'titleFont', 'titleSize', 24, 160, 2, 'inter'],
  ['Subtext', 'subtextFont', 'subtextSize', 20, 120, 2, 'inter'],
  ['Welcome', 'welcomeFont', 'welcomeSize', 20, 96, 2, 'inter'],
  ['Verse', 'verseFont', 'verseSize', 16, 72, 2, 'inter'],
];

// Searchable font dropdown with live hover preview. A native <select> cannot
// react to hovering an <option>, so the picker is a small fixed popover: each
// row sets the preview font on mouseenter and loads that Google face once.
function FontPicker({ label, value, fallbackId, fonts, onPick, onPreview }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hoverId, setHoverId] = useState(null);
  const [rect, setRect] = useState(null);
  const btnRef = useRef(null);
  const currentId = countdownFontId(value, fallbackId);
  const currentEntry = fonts.find((f) => f.id === currentId)
    || fonts.find((f) => f.id === countdownFontId('', fallbackId))
    || null;
  const currentLabel = currentEntry ? currentEntry.label : (countdownFontFamilyName(value) || 'Inter');
  const selectedId = currentEntry ? currentEntry.id : currentId;

  const close = () => {
    setOpen(false);
    setHoverId(null);
    onPreview?.(null);
  };
  const openList = () => {
    const r = btnRef.current && btnRef.current.getBoundingClientRect();
    if (r) {
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const height = Math.min(320, Math.max(180, below >= 220 ? below : above));
      const top = below >= 220 ? r.bottom + 4 : Math.max(8, r.top - height - 4);
      setRect({
        left: Math.max(8, Math.min(r.left, Math.max(8, window.innerWidth - 300))),
        width: Math.max(240, Math.min(320, r.width || 260)),
        top,
        height,
      });
    }
    setQuery('');
    setHoverId(null);
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onPreview]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? fonts.filter((f) => f.label.toLowerCase().includes(q) || (f.google || '').toLowerCase().includes(q))
    : fonts;
  const visible = filtered.slice(0, 400);

  return (
    <div style={{ position: 'relative', flex: '1 1 120px', minWidth: 96 }}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? close() : openList())}
        title={`${label} font family`}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          width: '100%', height: 30, display: 'flex', alignItems: 'center', gap: 6,
          background: open ? 'rgba(245,184,0,0.10)' : P.input, color: P.text,
          border: '1px solid ' + (open ? P.accent : P.border), borderRadius: 7,
          padding: '0 8px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
          fontFamily: currentEntry ? currentEntry.value : UI_FONT,
        }}
      >
        <span style={{ flex: 1, minWidth: 0, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentLabel}</span>
        <ChevronDown size={12} color={P.sub} style={{ flexShrink: 0 }} />
      </button>
      {open && rect && (
        <>
          <div onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 9998 }} />
          <div
            role="listbox"
            aria-label={`${label} fonts`}
            onMouseLeave={() => { setHoverId(null); onPreview?.(null); }}
            style={{
              position: 'fixed', left: rect.left, top: rect.top, width: rect.width, zIndex: 9999,
              background: P.surface, border: '1px solid ' + P.border, borderRadius: 10,
              boxShadow: '0 18px 48px rgba(0,0,0,0.65)', overflow: 'hidden',
              display: 'flex', flexDirection: 'column',
            }}
          >
            <div style={{ padding: 7, borderBottom: '1px solid ' + P.border, display: 'grid', gap: 5 }}>
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search fonts…"
                style={{ ...inputStyle, padding: '7px 9px', fontSize: 11.5, height: 32 }}
              />
              <span style={{ fontSize: 9.5, color: P.faint, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase' }}>
                {filtered.length} font{filtered.length === 1 ? '' : 's'} · hover to preview
              </span>
            </div>
            <div style={{ overflowY: 'auto', maxHeight: Math.max(120, rect.height - 78), padding: 4 }}>
              {visible.map((f) => {
                const selected = f.id === selectedId;
                const hovered = f.id === hoverId;
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => {
                      setHoverId(f.id);
                      ensureCountdownFont(f.value);
                      onPreview?.({ value: f.value });
                    }}
                    onClick={() => {
                      ensureCountdownFont(f.value);
                      onPick(f);
                      setOpen(false);
                      setHoverId(null);
                      onPreview?.(null);
                    }}
                    style={{
                      width: '100%', display: 'flex', alignItems: 'center', gap: 6,
                      background: selected ? 'rgba(245,184,0,0.14)' : hovered ? 'rgba(255,255,255,0.06)' : 'transparent',
                      border: 'none', borderRadius: 6, padding: '7px 8px',
                      color: selected ? P.accent : P.text, fontSize: 13,
                      cursor: 'pointer', textAlign: 'left',
                      fontFamily: hovered || selected ? f.value : UI_FONT,
                    }}
                  >
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.label}</span>
                    {selected && <Check size={12} strokeWidth={3} style={{ flexShrink: 0 }} />}
                  </button>
                );
              })}
              {!filtered.length && <div style={{ padding: '12px 8px', fontSize: 11.5, color: P.sub }}>No fonts match “{query.trim()}”.</div>}
              {filtered.length > visible.length && (
                <div style={{ padding: '8px 8px 4px', fontSize: 10.5, color: P.faint }}>Type to narrow the list ({filtered.length - visible.length} more).</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function CountdownPanel() {
  const {
    C, ACCENT, countdown, setCountdown, fireCountdownLive, stopCountdownLive,
    pauseCountdownLive, resumeCountdownLive, resetCountdownLive, persistCountdownFile,
    cdTemplates, setCdTemplates, outputAspect, rightOpen, setRightOpen,
    mediaLibrary, fetchMediaLibrary, bibleTrans, bibleChapter, bibleSelVerses, formatBibleVerse,
  } = useApp();
  const cfg = { ...DEFAULT_COUNTDOWN, ...(countdown || {}) };
  const live = !!(cfg.live);
  const paused = !!(cfg.live && cfg.live.pausedAt != null);
  const set = (patch) => setCountdown((prev) => ({ ...DEFAULT_COUNTDOWN, ...(prev || {}), ...patch }));
  const media = { ...DEFAULT_BG_MEDIA, ...(cfg.bgMedia || {}) };
  const setMedia = (patch) => set({ bgType: 'media', bgMedia: { ...media, ...patch } });
  // Video-upload mode: the ONLY surface that gets its own transport buttons,
  // preset strip and original-audio controls.
  const isVideoMode = cfg.bgType === 'media' && media.kind === 'video';
  const setVideoAudio = (patch) => setMedia({ videoAudio: { ...(media.videoAudio || {}), ...patch } });
  const [mediaBusy, setMediaBusy] = useState(false);

  // Tabs: left settings (4) + bottom-right Frame / Templates.
  const [tab, setTab] = useState('content');
  const [bottomTab, setBottomTab] = useState('frame');

  // ── Font catalog + hover preview ───────────────────────────────────────
  // Starts with the bundled common families so the picker works offline and
  // before the full Google Fonts catalog arrives from the main process.
  const [googleFonts, setGoogleFonts] = useState(FALLBACK_GOOGLE_FAMILIES);
  const [hoverFont, setHoverFont] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!window.require) return undefined;
    (async () => {
      try {
        const { ipcRenderer } = window.require('electron');
        const res = await ipcRenderer.invoke('fonts-google-list');
        if (alive && res && Array.isArray(res.fonts) && res.fonts.length) setGoogleFonts(res.fonts);
      } catch {}
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => { setHoverFont(null); }, [tab]);
  const fontOptions = React.useMemo(() => {
    const base = COUNTDOWN_FONTS;
    const seen = new Set(base.map((f) => String(f.label || '').toLowerCase()));
    const extra = [];
    for (const g of (googleFonts || [])) {
      if (!g || !g.family) continue;
      const key = String(g.family).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      extra.push(googleFontEntry(g.family, g.category));
    }
    return [...base, ...extra];
  }, [googleFonts]);
  const previewCfg = hoverFont && hoverFont.key ? { ...cfg, [hoverFont.key]: hoverFont.value } : cfg;

  // ── Welcome message + Bible verse controls ─────────────────────────────
  const [manualRef, setManualRef] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualErr, setManualErr] = useState(null);
  const verseMode = cfg.verseMode === 'manual' ? 'manual' : 'daily';
  // Read one verse from the installed offline translation (same IPCs as the
  // Scripture tab). Returns { ref, text } or null — never throws.
  const resolveVerseText = async (ref, abbrev) => {
    if (!window.require || !ref || !abbrev) return null;
    try {
      const { ipcRenderer } = window.require('electron');
      const r = await ipcRenderer.invoke('scripture-resolve', abbrev, String(ref).trim());
      if (!r || r.error || !r.bookIndex) return null;
      const ch = await ipcRenderer.invoke('scripture-chapter', abbrev, r.bookIndex, r.chapter || 1);
      if (!ch || ch.error || !Array.isArray(ch.verses) || !ch.verses.length) return null;
      const want = Number(r.verse) || ch.verses[0].verse;
      const hit = ch.verses.find((v) => v.verse === want) || ch.verses[0];
      if (!hit) return null;
      const text = formatBibleVerse(hit, { bold: false, caps: false, layout: 'plain', font: null, color: null, mark: null, template: 'classic' });
      return { ref: `${ch.book} ${ch.chapter}:${hit.verse}`, text };
    } catch { return null; }
  };
  // Daily verse: derived from the local date, text refreshed from the active
  // translation whenever the day or translation changes. The stored text rides
  // the countdown payload so the live output never reads the database.
  const dailyRef = dailyVerseFor(Date.now());
  useEffect(() => {
    if (verseMode !== 'daily' || !window.require) return undefined;
    if (cfg.dailyDate === dailyRef.dateKey && cfg.dailyTrans === bibleTrans) return undefined;
    let alive = true;
    (async () => {
      const got = await resolveVerseText(dailyRef.ref, bibleTrans);
      if (!alive) return;
      setCountdown((prev) => {
        const cur = { ...DEFAULT_COUNTDOWN, ...(prev || {}) };
        if ((cur.verseMode || 'daily') !== 'daily') return prev;
        return {
          ...cur,
          verseMode: 'daily',
          verseRef: got ? got.ref : dailyRef.ref,
          verseText: got ? got.text : (cur.verseText || ''),
          dailyDate: dailyRef.dateKey,
          dailyTrans: bibleTrans,
        };
      });
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verseMode, cfg.dailyDate, cfg.dailyTrans, dailyRef.dateKey, bibleTrans]);
  const refreshDaily = async () => {
    const today = dailyVerseFor(Date.now());
    const got = await resolveVerseText(today.ref, bibleTrans);
    setCountdown((prev) => {
      const cur = { ...DEFAULT_COUNTDOWN, ...(prev || {}) };
      return got
        ? { ...cur, verseMode: 'daily', verseRef: got.ref, verseText: got.text, dailyDate: today.dateKey, dailyTrans: bibleTrans }
        : { ...cur, verseMode: 'daily', dailyDate: null, dailyTrans: null };
    });
  };
  const fetchManualVerse = async () => {
    const ref = manualRef.trim();
    if (!ref || manualBusy) return;
    setManualErr(null);
    setManualBusy(true);
    try {
      const got = await resolveVerseText(ref, bibleTrans);
      if (got) set({ verseMode: 'manual', verseRef: got.ref, verseText: got.text });
      else setManualErr(`Could not find “${ref}” in ${String(bibleTrans || '').toUpperCase()}. Check the spelling, e.g. John 3:16.`);
    } finally {
      setManualBusy(false);
    }
  };
  // Copy whatever is ticked in the Scripture tab (or its first verse) onto the
  // countdown as a manual verse.
  const useScriptureSelection = () => {
    if (!bibleChapter || !Array.isArray(bibleChapter.verses) || !bibleChapter.verses.length) return;
    const picked = (bibleSelVerses || []).length
      ? bibleChapter.verses.filter((v) => bibleSelVerses.includes(v.verse))
      : [bibleChapter.verses[0]];
    if (!picked.length) return;
    const fmt = { bold: false, caps: false, layout: 'plain', font: null, color: null, mark: null, template: 'classic' };
    const text = picked.map((v) => formatBibleVerse(v, fmt)).join(' ');
    const first = picked[0].verse;
    const last = picked[picked.length - 1].verse;
    const ref = `${bibleChapter.book} ${bibleChapter.chapter}:${first === last ? first : `${first}-${last}`}`;
    set({ verseMode: 'manual', verseRef: ref, verseText: text });
    setManualRef(ref);
    setManualErr(null);
  };

  // ── Audio test (video mode): private element, only while idle ──────────
  const [audioTesting, setAudioTesting] = useState(false);
  const testElRef = useRef(null);
  const testTimerRef = useRef(null);
  const stopAudioTest = React.useCallback(() => {
    if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; }
    const el = testElRef.current;
    testElRef.current = null;
    if (el) { try { el.pause(); el.removeAttribute('src'); el.load(); } catch {} }
    setAudioTesting(false);
  }, []);
  const toggleAudioTest = () => {
    if (audioTesting) { stopAudioTest(); return; }
    if (!media.video || live) return;
    try {
      const el = document.createElement('video');
      el.src = media.video;
      el.preload = 'auto';
      const av = media.videoAudio || {};
      el.muted = av.enabled === false || !!av.muted;
      el.volume = Math.min(1, Math.max(0, Number.isFinite(Number(av.volume)) ? Number(av.volume) : 0.9));
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
      testElRef.current = el;
      setAudioTesting(true);
      testTimerRef.current = setTimeout(() => stopAudioTest(), 5000);
    } catch {}
  };
  useEffect(() => { stopAudioTest(); }, [media.video, stopAudioTest]);
  useEffect(() => { if (live) stopAudioTest(); }, [live, stopAudioTest]);
  useEffect(() => () => stopAudioTest(), [stopAudioTest]);

  // Media library for the background thumbnail gallery.
  useEffect(() => {
    try { fetchMediaLibrary?.(); } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const libImages = (mediaLibrary || []).filter((a) => a && a.kind === 'image' && a.url);
  const libVideos = (mediaLibrary || []).filter((a) => a && a.kind === 'video' && a.url);

  const imgPickRef = useRef(null);
  const vidPickRef = useRef(null);
  const wmPickRef = useRef(null);

  // Files are COPIED into countdown-media/ (media://kog-media/cd/…) with NO
  // library registration — the Media tab and song backgrounds never see them.
  const addImages = async (files) => {
    const list = Array.from(files || []).filter((f) => f && f.type.startsWith('image/'));
    if (!list.length || mediaBusy) return;
    setMediaBusy(true);
    try {
      const urls = [];
      for (const f of list) {
        const u = await persistCountdownFile(f);
        if (u) urls.push(u);
      }
      if (urls.length) set({ bgType: 'media', bgMedia: { ...media, kind: 'slideshow', images: [...(media.images || []), ...urls] } });
    } finally {
      setMediaBusy(false);
    }
  };
  const applyVideoUrl = (u) => {
    if (!u) return;
    set({
      bgType: 'media',
      bgMedia: {
        ...media, kind: 'video', video: u,
        videoAudio: { enabled: true, volume: 0.9, muted: false, fadeSec: 0, ...(media.videoAudio || {}), hasTrack: null, unsupported: false, probed: false },
      },
    });
    probeVideoAudio(u).then((r) => {
      if (!r) return;
      setCountdown((prev) => {
        const cur = { ...DEFAULT_COUNTDOWN, ...(prev || {}) };
        const m = { ...DEFAULT_BG_MEDIA, ...(cur.bgMedia || {}) };
        if (m.video !== u) return prev; // another file was picked meanwhile
        return { ...cur, bgType: 'media', bgMedia: { ...m, videoAudio: { ...(m.videoAudio || {}), hasTrack: r.hasAudio ?? null, unsupported: !!r.unsupported, probed: true } } };
      });
    }).catch(() => {});
  };
  const setVideo = async (file) => {
    if (!file || mediaBusy) return;
    setMediaBusy(true);
    try {
      const u = await persistCountdownFile(file);
      if (u) applyVideoUrl(u);
    } finally {
      setMediaBusy(false);
    }
  };
  const addLibraryImage = (url) => {
    if (!url) return;
    const list = media.images || [];
    if (list.includes(url)) {
      setMedia({ images: [url, ...list.filter((x) => x !== url)] });
      return;
    }
    set({ bgType: 'media', bgMedia: { ...media, kind: 'slideshow', images: [...list, url] } });
  };
  const selectBgImage = (i) => {
    const list = media.images || [];
    if (i <= 0 || i >= list.length) return;
    const picked = list[i];
    setMedia({ images: [picked, ...list.filter((_, x) => x !== i)] });
  };

  // ── Watermark / church emblem (all background types) ───────────────────
  const wm = countdownWatermarkCfg(cfg);
  const wmResolved = resolveCountdownWatermark(cfg);
  const setWm = (patch) => set({ watermark: { ...wm, ...patch } });
  const setWatermark = async (file) => {
    if (!file || mediaBusy) return;
    setMediaBusy(true);
    try {
      const u = await persistCountdownFile(file);
      if (u) setWm({ url: u, on: true });
    } finally {
      setMediaBusy(false);
    }
  };
  const wmOn = wm.on !== false;
  const wmSize = Math.min(300, Math.max(32, Number(wm.size) || 110));
  const wmOpacity = Math.min(100, Math.max(10, Number(wm.opacity) || 92));
  const wmPos = wm.pos || 'tl';

  // ── Frame (media backgrounds) ──────────────────────────────────────────
  const mediaFramable = cfg.bgType === 'media';
  const frameX = Math.min(100, Math.max(0, Number.isFinite(Number(media.posX)) ? Number(media.posX) : 50));
  const frameY = Math.min(100, Math.max(0, Number.isFinite(Number(media.posY)) ? Number(media.posY) : 50));
  const frameZoom = Math.min(300, Math.max(100, Number.isFinite(Number(media.scale)) ? Number(media.scale) : 100));
  const frameChanged = media.posX !== undefined || media.posY !== undefined || media.scale !== undefined;

  // ── Saved templates: full countdown configuration ──────────────────────
  const [tplName, setTplName] = useState('');
  const snapshotConfig = () => {
    const snap = {};
    for (const k of TEMPLATE_KEYS) if (cfg[k] !== undefined) snap[k] = cfg[k];
    return snap;
  };
  const saveCdTemplate = () => {
    const name = tplName.trim().slice(0, 60);
    if (!name) return;
    const config = snapshotConfig();
    setCdTemplates((prev) => [
      ...(prev || []).filter((t) => t.name !== name),
      { name, config, bgMedia: config.bgMedia || null },
    ]);
    setTplName('');
  };
  const applyCdTemplate = (t) => {
    if (!t) return;
    if (t.config && typeof t.config === 'object') {
      const patch = { ...t.config };
      delete patch.live;
      // Re-resolve the daily verse for today/active translation after load.
      if ((patch.verseMode || 'daily') === 'daily') { patch.dailyDate = null; patch.dailyTrans = null; }
      set(patch);
      if (patch.verseRef) setManualRef(patch.verseRef);
      setManualErr(null);
      return;
    }
    if (!t.bgMedia) return;
    set({ bgType: 'media', bgMedia: { ...DEFAULT_BG_MEDIA, ...t.bgMedia } });
  };
  const templateSummary = (t) => {
    const c = t.config || {};
    const bg = c.bgType || (t.bgMedia ? 'media' : '');
    let bgLabel = bg || 'background';
    if (bg === 'media') {
      const m = c.bgMedia || t.bgMedia || {};
      bgLabel = m.kind === 'video' ? 'Video' : `${(m.images || []).length} slides`;
    } else if (bg) {
      bgLabel = bg.charAt(0).toUpperCase() + bg.slice(1);
    }
    const dur = c.durationSec != null ? ` · ${formatCountdownTime((Number(c.durationSec) || 0) * 1000)}` : '';
    return bgLabel + dur;
  };

  // ── Duration helpers ───────────────────────────────────────────────────
  const mins = Math.floor((Number(cfg.durationSec) || 0) / 60);
  const secs = (Number(cfg.durationSec) || 0) % 60;
  const setDuration = (m, s) => {
    const mm = Math.max(0, Math.min(999, Math.floor(Number(m) || 0)));
    const ss = Math.max(0, Math.min(59, Math.floor(Number(s) || 0)));
    set({ durationSec: mm * 60 + ss });
  };
  const durationPresets = isVideoMode ? VIDEO_PRESETS : PRESETS;
  const currentDurationLabel = formatCountdownTime((Number(cfg.durationSec) || 0) * 1000);

  const tabs = [
    ['content', 'Content', FileText],
    ['timer', 'Timer', Clock],
    ['background', 'Background', Images],
    ['style', 'Style', Type],
  ];

  // ── Tab: Content ───────────────────────────────────────────────────────
  const renderContent = () => (
    <div style={{ display: 'grid', gap: 12 }}>
      <div>
        <label style={labelStyle}>Title</label>
        <input
          value={cfg.title}
          onChange={(e) => set({ title: e.target.value })}
          placeholder={DEFAULT_COUNTDOWN.title}
          style={inputStyle}
        />
      </div>
      <div>
        <label style={labelStyle}>Subtext <span style={{ textTransform: 'none', fontWeight: 500, letterSpacing: 0 }}>(optional)</span></label>
        <input
          value={cfg.subtext}
          onChange={(e) => set({ subtext: e.target.value })}
          placeholder="Please take your seats"
          style={inputStyle}
        />
      </div>

      <div style={{ ...cardBox, display: 'grid', gap: 9 }}>
        <Toggle
          label="Welcome message"
          checked={cfg.welcomeOn !== false}
          onChange={(v) => set({ welcomeOn: v })}
        />
        <input
          value={cfg.welcomeText ?? DEFAULT_COUNTDOWN.welcomeText}
          onChange={(e) => set({ welcomeText: e.target.value })}
          placeholder={DEFAULT_COUNTDOWN.welcomeText}
          disabled={cfg.welcomeOn === false}
          style={{ ...inputStyle, opacity: cfg.welcomeOn === false ? 0.5 : 1 }}
        />
      </div>

      <div style={{ ...cardBox, display: 'grid', gap: 9 }}>
        <Toggle
          label="Bible verse"
          checked={cfg.verseOn !== false}
          onChange={(v) => set({ verseOn: v })}
        />
        <Segmented
          value={verseMode}
          onPick={(m) => {
            if (m === 'manual') {
              set({ verseMode: 'manual' });
              if (!manualRef && cfg.verseRef) setManualRef(cfg.verseRef);
            } else {
              setCountdown((prev) => ({ ...DEFAULT_COUNTDOWN, ...(prev || {}), verseMode: 'daily', dailyDate: cfg.dailyDate, dailyTrans: cfg.dailyTrans }));
            }
          }}
          options={[['daily', "Today's verse"], ['manual', 'Pick / edit']]}
        />
        {verseMode === 'daily' ? (
          <>
            <div style={{ fontSize: 11.5, lineHeight: 1.5, color: P.text, background: P.input, border: '1px solid ' + P.border, borderRadius: 8, padding: '8px 10px' }}>
              {cfg.verseText ? (
                <>“{cfg.verseText}”{cfg.verseRef ? <div style={{ marginTop: 4, fontSize: 10.5, fontWeight: 800, color: P.accent }}>{cfg.verseRef}</div> : null}</>
              ) : (
                <span style={{ color: P.sub }}>Loading today's verse from {String(bibleTrans || '').toUpperCase()}…</span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" onClick={refreshDaily} title="Load the verse for today again" style={smallBtn}>Refresh today's verse</button>
              <span style={{ fontSize: 10.5, color: P.sub }}>Same verse all day · {String(bibleTrans || '').toUpperCase()}</span>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={manualRef}
                onChange={(e) => setManualRef(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') fetchManualVerse(); }}
                placeholder="Reference, e.g. John 3:16"
                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
              />
              <button
                type="button"
                onClick={fetchManualVerse}
                disabled={manualBusy || !manualRef.trim()}
                title="Read this reference from the installed translation"
                style={{
                  flexShrink: 0, border: '1px solid ' + (manualBusy || !manualRef.trim() ? P.border : P.accent),
                  background: manualBusy || !manualRef.trim() ? P.input : P.accent,
                  color: manualBusy || !manualRef.trim() ? P.sub : '#121212',
                  borderRadius: 8, padding: '8px 12px', fontSize: 11.5, fontWeight: 800,
                  cursor: manualBusy || !manualRef.trim() ? 'default' : 'pointer',
                }}
              >{manualBusy ? '…' : 'Fetch'}</button>
            </div>
            <textarea
              rows={3}
              value={cfg.verseText || ''}
              onChange={(e) => set({ verseText: e.target.value })}
              placeholder="Verse text shown on the output"
              style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.45 }}
            />
            <input
              value={cfg.verseRef || ''}
              onChange={(e) => set({ verseRef: e.target.value })}
              placeholder="Reference, e.g. John 3:16"
              style={inputStyle}
            />
            {manualErr ? <div style={{ fontSize: 11, color: '#FF6B6B', lineHeight: 1.45 }}>{manualErr}</div> : null}
          </>
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={useScriptureSelection}
            disabled={!bibleChapter}
            title={bibleChapter ? 'Copy the verses ticked in the Scripture tab' : 'Open a chapter in the Scripture tab first'}
            style={{ ...smallBtn, color: bibleChapter ? P.text : P.faint, cursor: bibleChapter ? 'pointer' : 'default' }}
          >Use Scripture selection</button>
        </div>
      </div>
    </div>
  );

  // ── Tab: Timer ─────────────────────────────────────────────────────────
  const renderTimer = () => (
    <div style={{ display: 'grid', gap: 12 }}>
      <div>
        <label style={labelStyle}>Timer mode</label>
        <Segmented
          value={cfg.mode}
          onPick={(mode) => set({ mode })}
          options={[
            ['duration', 'Duration', Hourglass],
            ['target', 'Target Time', Crosshair],
            ['clock', 'Current Time', Clock],
          ]}
        />
      </div>
      <div>
        <label style={labelStyle}>Show on</label>
        <Segmented
          value={cfg.showOn}
          onPick={(showOn) => set({ showOn })}
          options={[
            ['both', 'Both', Monitor],
            ['main', 'Main Output', Monitor],
            ['stage', 'Stage Display', Monitor],
          ]}
        />
      </div>

      {cfg.mode === 'duration' && (
        <div style={{ ...cardBox, display: 'grid', gap: 9 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: P.sub }}>Duration</span>
            <span style={{ marginLeft: 'auto', fontFamily: MONO_FONT, fontSize: 17, fontWeight: 800, color: P.accent }}>{currentDurationLabel}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {/* Commit on blur/Enter, not per keystroke: clearing "5" to type
                "10" momentarily reads "" → 0 and used to snap the timer to 0. */}
            <input
              key={`cdm-${cfg.durationSec}`}
              type="number" min={0} max={999} defaultValue={mins}
              onBlur={(e) => setDuration(e.target.value, secs)}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              style={{ ...inputStyle, textAlign: 'center', fontWeight: 800, padding: '8px 4px', fontFamily: MONO_FONT }}
            />
            <span style={{ fontSize: 11, color: P.sub, fontWeight: 700 }}>min</span>
            <span style={{ fontSize: 13, color: P.faint, fontWeight: 800 }}>:</span>
            <input
              key={`cds-${cfg.durationSec}`}
              type="number" min={0} max={59} defaultValue={secs}
              onBlur={(e) => setDuration(mins, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              style={{ ...inputStyle, textAlign: 'center', fontWeight: 800, padding: '8px 4px', fontFamily: MONO_FONT }}
            />
            <span style={{ fontSize: 11, color: P.sub, fontWeight: 700 }}>sec</span>
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {durationPresets.map(([v, lbl]) => (
              <button
                key={v}
                type="button"
                onClick={() => set({ durationSec: v })}
                style={{
                  flex: '1 1 40px', background: cfg.durationSec === v ? P.accent : P.input,
                  border: '1px solid ' + (cfg.durationSec === v ? P.accent : P.border),
                  color: cfg.durationSec === v ? '#121212' : P.sub, borderRadius: 7,
                  padding: '6px 0', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                }}
              >{lbl}</button>
            ))}
          </div>
          {isVideoMode && (
            <div style={{ fontSize: 10.5, color: P.sub, lineHeight: 1.45 }}>
              The timer runs independently of the video — a 3-minute video loops until the timer ends.
            </div>
          )}
        </div>
      )}

      {cfg.mode === 'target' && (
        <div>
          <label style={labelStyle}>Target time (today)</label>
          <input type="time" value={cfg.targetTime} onChange={(e) => set({ targetTime: e.target.value })} style={{ ...inputStyle, fontFamily: MONO_FONT }} />
        </div>
      )}

      {cfg.mode === 'clock' && (
        <div style={{ fontSize: 12, color: P.sub, lineHeight: 1.5 }}>
          Shows the current time on the outputs — it never ends until you stop it.
        </div>
      )}

      {cfg.mode !== 'clock' && (
        <div style={cardBox}>
          <Toggle
            label="Continue past 0:00"
            hint="Overtime keeps counting up in red after zero."
            checked={!!cfg.overtime}
            onChange={(v) => set({ overtime: v })}
          />
        </div>
      )}
    </div>
  );

  // ── Tab: Background ────────────────────────────────────────────────────
  const renderBackground = () => {
    const bgType = cfg.bgType || 'gradient';
    const setBgType = (v) => {
      if (v === 'media') { setMedia({}); return; }
      set({ bgType: v, bgValue: v === 'color' ? '#1C1C1E' : v === 'animated' ? 'anim:aurora' : GRADIENT_PACK[4].css });
    };
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        <div>
          <label style={labelStyle}>Background type</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
            {[['color', 'Color'], ['gradient', 'Gradient'], ['animated', 'Animated'], ['media', 'Media']].map(([v, lbl]) => (
              <button
                key={v}
                type="button"
                onClick={() => setBgType(v)}
                style={{
                  background: bgType === v ? P.accent : P.card,
                  border: '1px solid ' + (bgType === v ? P.accent : P.border),
                  color: bgType === v ? '#121212' : P.sub, borderRadius: 8,
                  padding: '8px 0', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                }}
              >{lbl}</button>
            ))}
          </div>
        </div>

        {bgType === 'color' && (
          <div style={{ ...cardBox, display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="color"
              value={/^#[0-9a-fA-F]{6}$/.test(cfg.bgValue) ? cfg.bgValue : '#1C1C1E'}
              onChange={(e) => set({ bgValue: e.target.value })}
              style={{ width: 46, height: 32, background: P.input, border: '1px solid ' + P.border, borderRadius: 7, cursor: 'pointer', padding: 2 }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: P.text }}>Solid background colour</div>
              <div style={{ fontSize: 10.5, color: P.sub, fontFamily: MONO_FONT }}>{/^#[0-9a-fA-F]{6}$/.test(cfg.bgValue) ? cfg.bgValue.toUpperCase() : '#1C1C1E'}</div>
            </div>
          </div>
        )}

        {bgType === 'gradient' && (
          <div>
            <label style={labelStyle}>Gradient presets</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
              {GRADIENT_PACK.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  title={g.name}
                  onClick={() => set({ bgValue: g.css })}
                  style={{
                    aspectRatio: '1 / 1', borderRadius: 8, background: g.css, cursor: 'pointer', padding: 0,
                    border: '2px solid ' + (cfg.bgValue === g.css ? P.accent : P.border),
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {bgType === 'animated' && (
          <div>
            <label style={labelStyle}>Animated loops</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {ANIMATED_GRADIENTS.map((g) => {
                const selected = cfg.bgValue === `anim:${g.id}`;
                return (
                  <button
                    key={g.id}
                    type="button"
                    title={`${g.name} (animated loop)`}
                    onClick={() => set({ bgValue: `anim:${g.id}` })}
                    style={{
                      height: 52, borderRadius: 8, cursor: 'pointer',
                      border: selected ? '2px solid ' + P.accent : '1px solid ' + P.border,
                      background: g.base, color: P.text, fontSize: 10.5, fontWeight: 800, padding: 0,
                    }}
                  >{g.name}</button>
                );
              })}
            </div>
          </div>
        )}

        {bgType === 'media' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <Segmented
              value={media.kind}
              onPick={(kind) => setMedia({ kind })}
              options={[['slideshow', 'Slideshow', Images], ['video', 'Video', Film]]}
            />

            {media.kind === 'slideshow' ? (
              <>
                <div style={cardBox}>
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); addImages(e.dataTransfer?.files); }}
                    onClick={() => imgPickRef.current?.click()}
                    title="Click to pick images, or drop them here"
                    style={{
                      border: '1px dashed ' + P.border, borderRadius: 9, padding: '13px 10px',
                      textAlign: 'center', fontSize: 11.5, color: P.sub, cursor: 'pointer', lineHeight: 1.5,
                      background: P.input, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
                    }}
                  >
                    <Upload size={16} color={P.accent} />
                    <span>{mediaBusy ? 'Copying into library…' : `Drag & drop images here, or click to choose files${(media.images || []).length ? ` (${media.images.length} loaded)` : ''}`}</span>
                  </div>
                  <input
                    ref={imgPickRef}
                    type="file"
                    accept="image/*"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => { addImages(e.target.files); e.target.value = ''; }}
                  />

                  {(media.images || []).length > 0 && (
                    <div style={{ marginTop: 10 }}>
                      <div style={{ fontSize: 10.5, color: P.sub, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                        Selected backgrounds <span style={{ textTransform: 'none', fontWeight: 500, letterSpacing: 0 }}>· click one to show it first</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                        {(media.images || []).map((src, i) => {
                          const selected = i === 0;
                          return (
                            <div
                              key={`${src}|${i}`}
                              onClick={() => selectBgImage(i)}
                              title={selected ? 'Shown first' : 'Select as first background'}
                              style={{
                                position: 'relative', aspectRatio: '16 / 9', borderRadius: 7, overflow: 'hidden',
                                border: '2px solid ' + (selected ? P.accent : P.border), background: '#000', cursor: 'pointer',
                              }}
                            >
                              <img src={src} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              {selected && (
                                <span style={{ position: 'absolute', top: 3, left: 3, width: 16, height: 16, borderRadius: 999, background: P.accent, color: '#121212', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                  <Check size={11} strokeWidth={3} />
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setMedia({ images: (media.images || []).filter((_, x) => x !== i) }); }}
                                title="Remove"
                                style={{ position: 'absolute', top: 2, right: 2, width: 17, height: 17, borderRadius: 999, background: 'rgba(0,0,0,0.72)', border: 'none', color: '#FF6B6B', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}
                              ><X size={10} /></button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div style={cardBox}>
                  <div style={{ fontSize: 10.5, color: P.sub, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                    Media library <span style={{ textTransform: 'none', fontWeight: 500, letterSpacing: 0 }}>· click to add or select</span>
                  </div>
                  {libImages.length ? (
                    <div className="cd-scroll" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, maxHeight: 132, overflowY: 'auto', paddingRight: 2 }}>
                      {libImages.map((a) => {
                        const inList = (media.images || []).includes(a.url);
                        const selected = inList && (media.images || [])[0] === a.url;
                        return (
                          <button
                            key={a.url}
                            type="button"
                            title={a.name || 'Library image'}
                            onClick={() => addLibraryImage(a.url)}
                            style={{
                              position: 'relative', aspectRatio: '16 / 9', borderRadius: 7, overflow: 'hidden', padding: 0,
                              border: '2px solid ' + (selected ? P.accent : inList ? 'rgba(245,184,0,0.45)' : P.border),
                              background: '#000', cursor: 'pointer',
                            }}
                          >
                            <img src={a.thumb || a.url} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            {inList && (
                              <span style={{ position: 'absolute', top: 3, left: 3, width: 16, height: 16, borderRadius: 999, background: selected ? P.accent : 'rgba(245,184,0,0.85)', color: '#121212', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                <Check size={11} strokeWidth={3} />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: P.sub, lineHeight: 1.5 }}>No images in the Media library yet. Import files in the Media tab.</div>
                  )}
                </div>

                <div style={cardBox}>
                  <SliderRow
                    label="Each slide"
                    labelWidth={70}
                    value={Math.min(30, Math.max(2, Number(media.slideSec) || 5))}
                    min={2} max={30} step={1}
                    unit="s"
                    onChange={(v) => setMedia({ slideSec: v })}
                  />
                  <div style={{ display: 'flex', gap: 5, marginTop: 8 }}>
                    {[5, 10, 15].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setMedia({ slideSec: s })}
                        style={{
                          flex: 1, background: media.slideSec === s ? P.accent : P.input,
                          border: '1px solid ' + (media.slideSec === s ? P.accent : P.border),
                          color: media.slideSec === s ? '#121212' : P.sub, borderRadius: 7,
                          padding: '6px 0', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                        }}
                      >{s}s</button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div style={cardBox}>
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); const f = Array.from(e.dataTransfer?.files || []).find((x) => x && x.type.startsWith('video/')); if (f) setVideo(f); }}
                    onClick={() => vidPickRef.current?.click()}
                    title="Click to pick a video file, or drop it here"
                    style={{
                      border: '1px dashed ' + P.border, borderRadius: 9, padding: '13px 10px',
                      textAlign: 'center', fontSize: 11.5, color: P.sub, cursor: 'pointer', lineHeight: 1.5,
                      background: P.input, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
                    }}
                  >
                    <Film size={16} color={P.accent} />
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                      {mediaBusy ? 'Copying into library…' : (media.video ? String(media.video).split('/').pop() : 'Click to pick an .mp4 / .webm / .mov, or drop it here')}
                    </span>
                  </div>
                  <input
                    ref={vidPickRef}
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,video/*"
                    style={{ display: 'none' }}
                    onChange={(e) => { setVideo(e.target.files?.[0]); e.target.value = ''; }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.text, cursor: 'pointer' }}>
                      <input type="checkbox" checked={media.loop !== false} onChange={(e) => setMedia({ loop: e.target.checked })} />
                      Loop video
                    </label>
                    {media.video && (
                      <button type="button" onClick={() => setMedia({ video: null })} style={{ ...smallBtn, marginLeft: 'auto', color: '#FF6B6B' }}>Remove</button>
                    )}
                  </div>
                </div>

                <div style={cardBox}>
                  <div style={{ fontSize: 10.5, color: P.sub, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                    Media library <span style={{ textTransform: 'none', fontWeight: 500, letterSpacing: 0 }}>· click to select</span>
                  </div>
                  {libVideos.length ? (
                    <div className="cd-scroll" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, maxHeight: 132, overflowY: 'auto', paddingRight: 2 }}>
                      {libVideos.map((a) => {
                        const selected = media.video === a.url;
                        return (
                          <button
                            key={a.url}
                            type="button"
                            title={a.name || 'Library video'}
                            onClick={() => applyVideoUrl(a.url)}
                            style={{
                              position: 'relative', aspectRatio: '16 / 9', borderRadius: 7, overflow: 'hidden', padding: 0,
                              border: '2px solid ' + (selected ? P.accent : P.border),
                              background: '#0b0b0b', cursor: 'pointer',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}
                          >
                            {a.thumb
                              ? <img src={a.thumb} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              : <Film size={17} color={P.sub} />}
                            {selected && (
                              <span style={{ position: 'absolute', top: 3, left: 3, width: 16, height: 16, borderRadius: 999, background: P.accent, color: '#121212', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                <Check size={11} strokeWidth={3} />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: P.sub, lineHeight: 1.5 }}>No videos in the Media library yet. Import files in the Media tab.</div>
                  )}
                </div>

                {media.video && (
                  <div style={{ ...cardBox, display: 'grid', gap: 8 }}>
                    <span style={{ fontSize: 10.5, color: P.sub, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.8 }}>Original video audio</span>
                    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.text, cursor: 'pointer' }}>
                        <input type="checkbox" checked={(media.videoAudio?.enabled ?? true) !== false} onChange={(e) => setVideoAudio({ enabled: e.target.checked })} />
                        Play original audio
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.text, cursor: 'pointer' }}>
                        <input type="checkbox" checked={!!media.videoAudio?.muted} onChange={(e) => setVideoAudio({ muted: e.target.checked })} />
                        Mute
                      </label>
                    </div>
                    <SliderRow
                      label="Volume"
                      value={Math.round((Number.isFinite(Number(media.videoAudio?.volume)) ? Number(media.videoAudio.volume) : 0.9) * 100)}
                      min={0} max={100} step={5}
                      onChange={(v) => setVideoAudio({ volume: v / 100 })}
                    />
                    <SliderRow
                      label="End fade"
                      value={Number(media.videoAudio?.fadeSec) || 0}
                      min={0} max={10} step={0.5}
                      unit="s"
                      onChange={(v) => setVideoAudio({ fadeSec: v })}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={toggleAudioTest}
                        disabled={live || !media.video}
                        title={live ? 'Stop the countdown first — the live output owns the sound' : "Play this video's audio for 5 seconds"}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          background: audioTesting ? 'rgba(239,68,68,0.18)' : P.accent,
                          border: '1px solid ' + (audioTesting ? P.danger : 'transparent'),
                          color: audioTesting ? P.danger : '#121212', borderRadius: 7,
                          padding: '6px 12px', fontSize: 11, fontWeight: 800,
                          cursor: live || !media.video ? 'default' : 'pointer', opacity: live ? 0.55 : 1,
                        }}
                      >
                        {audioTesting ? <><Square size={12} /> Stop test</> : <><Volume2 size={12} /> Test audio</>}
                      </button>
                      <span style={{ fontSize: 10.5, color: media.videoAudio?.unsupported ? P.danger : media.videoAudio?.hasTrack === false ? '#fbbf24' : P.sub, lineHeight: 1.4 }}>
                        {media.videoAudio?.unsupported
                          ? 'This format may not play here — MP4 (H.264/AAC) or WebM recommended.'
                          : media.videoAudio?.probed === false
                            ? 'Checking audio track…'
                            : media.videoAudio?.hasTrack === false
                              ? 'No audio track detected by the import probe — press Test audio to be sure.'
                              : media.videoAudio?.hasTrack === true
                                ? 'Audio track detected.'
                                : 'Track unknown — use Test audio to verify.'}
                      </span>
                    </div>
                  </div>
                )}
              </>
            )}

            <div style={{ fontSize: 10.5, color: P.sub, lineHeight: 1.5 }}>
              {media.kind === 'video'
                ? 'Video fills the screen; the timer floats over it — centered for the first 3 seconds, top-right after, back to center for the final five.'
                : 'Timer rides a black banner at the bottom; media fills the top — preview shows exactly what the room sees.'}
            </div>
          </div>
        )}
      </div>
    );
  };

  // ── Tab: Style ─────────────────────────────────────────────────────────
  const renderStyle = () => (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ fontSize: 11, color: P.sub, lineHeight: 1.5, marginBottom: 2 }}>
        Pick a font family and size for each part. Hover a font to preview it on the countdown; click to apply it to the preview and the live output.
      </div>
      {STYLE_ROWS.map(([label, fontKey, sizeKey, min, max, step, fallbackId]) => {
        const rawSize = Number(cfg[sizeKey]);
        const sizeVal = Math.min(max, Math.max(min, Number.isFinite(rawSize) ? rawSize : DEFAULT_COUNTDOWN[sizeKey]));
        return (
          <div
            key={label}
            style={{ ...cardBox, display: 'grid', gridTemplateColumns: '62px 1fr', gap: 8, alignItems: 'center', padding: '9px 10px' }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: P.text }}>{label}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <FontPicker
                label={label}
                value={cfg[fontKey]}
                fallbackId={fallbackId}
                fonts={fontOptions}
                onPick={(f) => { set({ [fontKey]: f.value }); ensureCountdownFont(f.value); }}
                onPreview={(v) => setHoverFont(v ? { key: fontKey, value: v.value } : null)}
              />
              <input
                type="range"
                min={min} max={max} step={step}
                value={sizeVal}
                onChange={(e) => set({ [sizeKey]: Number(e.target.value) })}
                title={`${label} size`}
                style={{ flex: '1 1 64px', minWidth: 50, accentColor: P.accent }}
              />
              <span style={{ width: 42, textAlign: 'right', fontSize: 10.5, color: P.sub, fontFamily: MONO_FONT, fontVariantNumeric: 'tabular-nums' }}>{sizeVal}px</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  // ── Bottom panel: Frame ────────────────────────────────────────────────
  const renderFrame = () => (
    <div style={{ display: 'grid', gap: 9 }}>
      <div style={{ ...cardBox, display: 'grid', gap: 8, opacity: mediaFramable ? 1 : 0.6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 10.5, color: P.sub, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.8, flex: 1 }}>Position &amp; zoom</span>
          <button
            type="button"
            disabled={!mediaFramable || !frameChanged}
            onClick={() => setMedia({ posX: 50, posY: 50, scale: 100 })}
            title="Back to centered full-frame"
            style={{ ...smallBtn, padding: '4px 9px', fontSize: 10, opacity: !mediaFramable || !frameChanged ? 0.45 : 1, cursor: !mediaFramable || !frameChanged ? 'default' : 'pointer' }}
          >Reset frame</button>
        </div>
        {!mediaFramable && (
          <div style={{ fontSize: 10.5, color: P.sub, lineHeight: 1.45 }}>Position and zoom apply to Media backgrounds.</div>
        )}
        <SliderRow label="Left ↔ Right" labelWidth={86} value={frameX} min={0} max={100} step={1} disabled={!mediaFramable} onChange={(v) => setMedia({ posX: v })} />
        <SliderRow label="Top ↕ Bottom" labelWidth={86} value={frameY} min={0} max={100} step={1} disabled={!mediaFramable} onChange={(v) => setMedia({ posY: v })} />
        <SliderRow label="Zoom" labelWidth={86} value={frameZoom} min={100} max={300} step={5} disabled={!mediaFramable} onChange={(v) => setMedia({ scale: v })} />
      </div>

      <div style={{ ...cardBox, display: 'grid', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Toggle label="Show church emblem" checked={wmOn} onChange={(v) => setWm({ on: v })} />
          </div>
          {wmResolved.url && (
            <img
              src={wmResolved.url}
              alt=""
              draggable={false}
              title="Current watermark"
              style={{
                width: 38, height: 38, borderRadius: wm.url ? '50%' : 8,
                objectFit: wm.url ? 'cover' : 'contain', background: '#111',
                border: '1px solid ' + P.border, flexShrink: 0,
              }}
            />
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => wmPickRef.current?.click()}
            disabled={mediaBusy}
            title="Pick a custom logo image"
            style={{ ...smallBtn, opacity: mediaBusy ? 0.6 : 1 }}
          >{mediaBusy ? 'Copying…' : (wm.url ? 'Change logo' : 'Pick logo')}</button>
          {wm.url ? (
            <button type="button" onClick={() => setWm({ url: '' })} title="Go back to the bundled church emblem" style={smallBtn}>Use default emblem</button>
          ) : null}
          {wmOn && (
            <button type="button" onClick={() => setWm({ on: false, url: '' })} title="Remove the watermark" style={{ ...smallBtn, color: '#FF6B6B' }}>Remove watermark</button>
          )}
          <input ref={wmPickRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { setWatermark(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, opacity: wmOn ? 1 : 0.5 }}>
          {[['tl', 'Top Left'], ['tr', 'Top Right'], ['bl', 'Bottom Left'], ['br', 'Bottom Right']].map(([v, lbl]) => {
            const selected = wmPos === v;
            return (
              <button
                key={v}
                type="button"
                onClick={() => setWm({ pos: v })}
                style={{
                  background: selected ? P.accent : P.input, border: '1px solid ' + (selected ? P.accent : P.border),
                  color: selected ? '#121212' : P.sub, borderRadius: 7, padding: '6px 0',
                  fontSize: 10, fontWeight: 700, cursor: 'pointer',
                }}
              >{lbl}</button>
            );
          })}
        </div>
        <SliderRow label="Size" labelWidth={56} value={wmSize} min={32} max={300} step={4} unit="px" disabled={!wmOn} onChange={(v) => setWm({ size: v })} />
        <SliderRow label="Opacity" labelWidth={56} value={wmOpacity} min={10} max={100} step={5} disabled={!wmOn} onChange={(v) => setWm({ opacity: v })} />
      </div>
    </div>
  );

  // ── Bottom panel: Templates ────────────────────────────────────────────
  const renderTemplates = () => (
    <div style={{ display: 'grid', gap: 9 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          value={tplName}
          onChange={(e) => setTplName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') saveCdTemplate(); }}
          placeholder="Template name…"
          style={{ ...inputStyle, flex: 1, minWidth: 0, padding: '8px 10px' }}
        />
        <button
          type="button"
          onClick={saveCdTemplate}
          disabled={!tplName.trim()}
          title="Save the current countdown configuration"
          style={{ ...amberBtn, opacity: tplName.trim() ? 1 : 0.45, cursor: tplName.trim() ? 'pointer' : 'default' }}
        ><Save size={12} /> Save</button>
      </div>
      <div style={{ fontSize: 10.5, color: P.sub, lineHeight: 1.45 }}>
        Saves content, timer, background, typography, frame and watermark.
      </div>
      {(cdTemplates || []).length ? (
        <div className="cd-scroll" style={{ display: 'grid', gap: 6, maxHeight: 186, overflowY: 'auto', paddingRight: 2 }}>
          {cdTemplates.map((t) => (
            <div
              key={t.name}
              style={{ display: 'flex', alignItems: 'center', gap: 6, background: P.card, border: '1px solid ' + P.border, borderRadius: 8, padding: '7px 8px' }}
            >
              <button
                type="button"
                onClick={() => applyCdTemplate(t)}
                title="Load this template"
                style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'transparent', border: 'none', color: P.text, cursor: 'pointer', padding: 0, fontFamily: UI_FONT }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</div>
                <div style={{ fontSize: 10, color: P.sub, marginTop: 2 }}>{templateSummary(t)}</div>
              </button>
              <button
                type="button"
                onClick={() => applyCdTemplate(t)}
                style={{ ...amberBtn, padding: '5px 9px', fontSize: 10.5 }}
              >Load</button>
              <button
                type="button"
                onClick={() => setCdTemplates((prev) => (prev || []).filter((x) => x.name !== t.name))}
                title="Delete template"
                style={iconBtn}
              ><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 11.5, color: P.sub, padding: '4px 0' }}>No saved templates yet.</div>
      )}
    </div>
  );

  return (
    <motion.div
      key="countdown"
      initial={{ opacity: 0, x: 26 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -26 }}
      transition={{ type: 'spring', stiffness: 300, damping: 30 }}
      style={{
        flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden',
        background: P.bg, color: P.text, fontFamily: UI_FONT, minHeight: 0,
      }}
    >
      <style>{`
        .cd-scroll { scrollbar-width: thin; scrollbar-color: #3f3f46 transparent; }
        .cd-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
        .cd-scroll::-webkit-scrollbar-track { background: transparent; }
        .cd-scroll::-webkit-scrollbar-thumb { background: #3f3f46; border-radius: 999px; }
        .cd-input:focus, .cd-select:focus { border-color: #F5B800 !important; }
        .cd-select option { background: #1B1B1B; color: #F4F4F5; }
        input[type="range"] { accent-color: #F5B800; }
        @media (max-width: 1020px) {
          .cd-cols { flex-direction: column !important; overflow-y: auto !important; }
          .cd-left { max-width: none !important; min-height: 440px; }
          .cd-right { overflow: visible !important; }
        }
      `}</style>

      {/* Header */}
      <div style={{ padding: '12px 16px 10px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
        <div style={{ width: 34, height: 34, borderRadius: 10, background: 'rgba(245,184,0,0.12)', border: '1px solid rgba(245,184,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Clock size={17} color={P.accent} />
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, letterSpacing: -0.2 }}>Countdown Settings</h2>
          <div style={{ fontSize: 10.5, color: P.sub, marginTop: 1 }}>Preview and live output stay in sync</div>
        </div>
        {live && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            background: paused ? 'rgba(245,184,0,0.14)' : 'rgba(34,197,94,0.14)',
            border: '1px solid ' + (paused ? 'rgba(245,184,0,0.5)' : 'rgba(34,197,94,0.5)'),
            color: paused ? P.accent : P.live, borderRadius: 999, padding: '3px 10px',
            fontSize: 10, fontWeight: 800, letterSpacing: 1,
          }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: paused ? P.accent : P.live, boxShadow: '0 0 8px ' + (paused ? P.accent : P.live) }} />
            {paused ? 'PAUSED' : 'ON AIR'}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => setRightOpen((v) => !v)}
          title={rightOpen ? 'Hide the Live Output sidebar' : 'Show the Live Output sidebar'}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            background: rightOpen ? 'rgba(245,184,0,0.14)' : 'transparent',
            border: '1px solid ' + (rightOpen ? 'rgba(245,184,0,0.45)' : P.border),
            color: rightOpen ? P.accent : P.sub, borderRadius: 8, padding: '6px 11px',
            fontSize: 11, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: UI_FONT,
          }}
        >
          <PanelRight size={13} /> Live Output
        </button>
      </div>

      {/* Two-column workspace */}
      <div
        className="cd-cols"
        style={{ flex: 1, minHeight: 0, display: 'flex', gap: 12, padding: '0 14px 14px', overflow: 'hidden' }}
      >
        {/* LEFT — four-tab settings */}
        <div
          className="cd-left"
          style={{
            flex: '1 1 0', minWidth: 320, maxWidth: 620, minHeight: 0,
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            background: P.surface, border: '1px solid ' + P.border, borderRadius: 14,
          }}
        >
          <div style={{ display: 'flex', gap: 4, padding: 8, borderBottom: '1px solid ' + P.border, flexShrink: 0, background: P.surface }}>
            {tabs.map(([id, label, Icon]) => {
              const selected = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  style={{
                    flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                    background: selected ? 'rgba(245,184,0,0.14)' : 'transparent',
                    border: '1px solid ' + (selected ? 'rgba(245,184,0,0.45)' : 'transparent'),
                    color: selected ? P.accent : P.sub, borderRadius: 8,
                    padding: '8px 4px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                    whiteSpace: 'nowrap', fontFamily: UI_FONT,
                  }}
                >
                  <Icon size={13} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
                </button>
              );
            })}
          </div>
          <div className="cd-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 13 }}>
            {tab === 'content' && renderContent()}
            {tab === 'timer' && renderTimer()}
            {tab === 'background' && renderBackground()}
            {tab === 'style' && renderStyle()}
          </div>
        </div>

        {/* RIGHT — 16:9 live preview + live controls + frame/templates */}
        <div
          className="cd-right cd-scroll"
          style={{
            flex: '1 1 0', minWidth: 320, minHeight: 0,
            display: 'flex', flexDirection: 'column', gap: 9,
            overflowY: 'auto', paddingRight: 2,
          }}
        >
          <div style={{ background: '#000', borderRadius: 14, border: '1px solid ' + P.border, padding: 6, flexShrink: 0 }}>
            <CountdownPreview
              timer={previewCfg}
              aspect="16 / 9"
              badge={outputAspect || '16:9'}
              where="tab"
            />
          </div>

          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <motion.button
              {...stubTap}
              type="button"
              onClick={() => (live ? stopCountdownLive() : fireCountdownLive())}
              style={{
                flex: 1, height: 42, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                background: live ? P.live : P.accent, border: 'none',
                color: live ? '#052e16' : '#121212', borderRadius: 10,
                fontSize: 13.5, fontWeight: 800, cursor: 'pointer', fontFamily: UI_FONT,
                boxShadow: live ? '0 0 22px rgba(34,197,94,0.28)' : '0 0 22px rgba(245,184,0,0.18)',
              }}
            >
              {live ? <Square size={14} /> : <Play size={14} />}
              {live ? (paused ? 'PAUSED — STOP LIVE' : 'ON AIR — STOP LIVE') : 'Go Live'}
            </motion.button>
            <motion.button
              {...stubTap}
              type="button"
              onClick={() => resetCountdownLive?.()}
              disabled={!live}
              title="Restore the countdown to its configured starting duration"
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                background: P.card, border: '1px solid ' + P.border,
                color: live ? P.text : P.faint, borderRadius: 10,
                padding: '0 14px', height: 42, fontSize: 12, fontWeight: 700,
                cursor: live ? 'pointer' : 'default', fontFamily: UI_FONT,
              }}
            >
              <RefreshCw size={14} /> Reset
            </motion.button>
          </div>

          {/* VIDEO-COUNTDOWN TRANSPORT (video mode only, while live) */}
          {live && isVideoMode && (
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <motion.button
                {...stubTap}
                type="button"
                onClick={() => (paused ? resumeCountdownLive() : pauseCountdownLive())}
                style={{
                  flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                  background: paused ? P.accent : P.card,
                  border: '1px solid ' + (paused ? 'transparent' : P.border),
                  color: paused ? '#121212' : P.text, borderRadius: 10,
                  padding: '8px 0', fontSize: 12, fontWeight: 800, cursor: 'pointer',
                }}
              >
                {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? 'Resume' : 'Pause'}
              </motion.button>
              <motion.button
                {...stubTap}
                type="button"
                onClick={() => fireCountdownLive()}
                title="Restart from the beginning (replays the opening splash)"
                style={{
                  flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                  background: P.card, border: '1px solid ' + P.border, color: P.text,
                  borderRadius: 10, padding: '8px 0', fontSize: 12, fontWeight: 800, cursor: 'pointer',
                }}
              >
                <RefreshCw size={13} /> Restart
              </motion.button>
            </div>
          )}

          {live && (
            <div style={{ fontSize: 10.5, color: P.sub, textAlign: 'center', flexShrink: 0 }}>
              Live on {cfg.showOn === 'both' ? 'Main Output + Stage Display' : cfg.showOn === 'main' ? 'Main Output' : 'Stage Display'} — Stop clears {cfg.showOn === 'stage' ? 'the stage' : 'the output to black'}.
            </div>
          )}

          {/* Bottom panel: Frame / Templates */}
          <div style={{ background: P.surface, border: '1px solid ' + P.border, borderRadius: 14, overflow: 'hidden', flexShrink: 0 }}>
            <div style={{ display: 'flex', gap: 4, padding: 7, borderBottom: '1px solid ' + P.border }}>
              {[['frame', 'Frame', Crop], ['templates', 'Templates', LayoutTemplate]].map(([id, label, Icon]) => {
                const selected = bottomTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setBottomTab(id)}
                    style={{
                      flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                      background: selected ? 'rgba(245,184,0,0.14)' : 'transparent',
                      border: '1px solid ' + (selected ? 'rgba(245,184,0,0.45)' : 'transparent'),
                      color: selected ? P.accent : P.sub, borderRadius: 8, padding: '7px 4px',
                      fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: UI_FONT,
                    }}
                  >
                    <Icon size={13} /> {label}
                  </button>
                );
              })}
            </div>
            <div style={{ padding: 11 }}>
              {bottomTab === 'frame' ? renderFrame() : renderTemplates()}
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}
