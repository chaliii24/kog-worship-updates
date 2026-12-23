import React, { useCallback, useEffect, useState } from 'react';
import { Send, CheckCircle2, Trash2, AlertTriangle } from 'lucide-react';
import { useApp } from '../context/AppContext';

// Write to Media Team — the operator's direct line to the people who maintain
// this app. Notes are stored in the app's SQLite database through the media-team
// IPCs (electron/database.js -> media_team_messages), so they survive restarts.
// Outside Electron (browser dev preview) the same shape is kept in localStorage
// so the form still works rather than pretending to send.
const CATEGORIES = ['Bug Report', 'Feature Request', 'Suggestion', 'General Concern'];
const LOCAL_KEY = 'kog_media_team_messages';

const readLocal = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
};

const fmtWhen = (ts) => {
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
};

export default function MediaTeamForm() {
  const { C, ACCENT } = useApp();
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null);
  const [list, setList] = useState([]);

  const loadList = useCallback(async () => {
    if (window.require) {
      try {
        const { ipcRenderer } = window.require('electron');
        const rows = await ipcRenderer.invoke('media-team-list');
        setList(Array.isArray(rows) ? rows : []);
        return;
      } catch { /* fall through to local list */ }
    }
    setList(readLocal());
  }, []);

  useEffect(() => { loadList(); }, [loadList]);

  const submit = async () => {
    const s = subject.trim();
    const m = message.trim();
    if (!s) { setError('Add a short subject so the team knows what this is about.'); return; }
    if (!m) { setError('Write your message before sending.'); return; }
    setError(null);
    setBusy(true);
    try {
      if (window.require) {
        const { ipcRenderer } = window.require('electron');
        const res = await ipcRenderer.invoke('media-team-send', { category, subject: s, message: m });
        if (!res || res.error) {
          setError((res && res.error) || 'The message could not be saved. Try again.');
          return;
        }
        setSubject('');
        setMessage('');
        setSent({ category, subject: s, at: Date.now() });
        await loadList();
      } else {
        const row = { id: Date.now(), category, subject: s, message: m, created_at: new Date().toISOString() };
        const next = [row, ...readLocal()];
        try { localStorage.setItem(LOCAL_KEY, JSON.stringify(next)); } catch { /* storage full */ }
        setList(next);
        setSubject('');
        setMessage('');
        setSent({ category, subject: s, at: Date.now() });
      }
    } catch (e) {
      setError(e?.message || 'The message could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const removeEntry = async (row) => {
    if (window.require) {
      try {
        const { ipcRenderer } = window.require('electron');
        await ipcRenderer.invoke('media-team-delete', row.id);
      } catch { /* keep list as is */ }
    } else {
      try { localStorage.setItem(LOCAL_KEY, JSON.stringify(readLocal().filter((r) => r.id !== row.id))); } catch { /* noop */ }
    }
    loadList();
  };

  const inputStyle = { width: '100%', boxSizing: 'border-box', background: C.input, color: C.text, border: '1px solid var(--ui-border2)', borderRadius: 8, padding: '9px 11px', fontSize: 12.5, outline: 'none' };

  return (
    <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <div style={{ display: 'grid', gap: 8, background: C.elevated, border: '1px solid var(--ui-border2)', borderRadius: 10, padding: '12px 14px' }}>
        <div style={{ fontSize: 10, fontWeight: 800, color: C.faint, textTransform: 'uppercase', letterSpacing: 1.2 }}>Category</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {CATEGORIES.map((c) => {
            const on = category === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                style={{
                  background: on ? 'rgba(255,184,0,0.16)' : C.elevated2,
                  border: '1px solid ' + (on ? 'rgba(255,184,0,0.55)' : 'var(--ui-border2)'),
                  color: on ? '#FFC72C' : C.text2,
                  borderRadius: 999, padding: '5px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                }}
              >{c}</button>
            );
          })}
        </div>

        <div style={{ fontSize: 10, fontWeight: 800, color: C.faint, textTransform: 'uppercase', letterSpacing: 1.2, marginTop: 2 }}>Subject</div>
        <input
          type="text"
          value={subject}
          onChange={(e) => { setSubject(e.target.value); if (error) setError(null); if (sent) setSent(null); }}
          placeholder="Short summary — e.g. Scripture blank screen after switching translation"
          maxLength={160}
          style={inputStyle}
        />

        <div style={{ fontSize: 10, fontWeight: 800, color: C.faint, textTransform: 'uppercase', letterSpacing: 1.2, marginTop: 2 }}>Message</div>
        <textarea
          rows={6}
          value={message}
          onChange={(e) => { setMessage(e.target.value); if (error) setError(null); if (sent) setSent(null); }}
          placeholder="Describe what happened, what you expected, or what would help during service preparation…"
          maxLength={8000}
          style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.55, fontFamily: 'inherit' }}
        />

        {error && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: '#FF6B6B' }}>
            <AlertTriangle size={13} /> {error}
          </div>
        )}
        {sent && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, background: 'rgba(54,201,130,0.12)', border: '1px solid rgba(54,201,130,0.4)', borderRadius: 8, padding: '8px 10px', fontSize: 11.5, fontWeight: 700, color: '#36C982' }}>
            <CheckCircle2 size={14} />
            <span style={{ minWidth: 0 }}>Sent to the media team — “{sent.subject}” ({sent.category}). A copy is kept below.</span>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: busy ? C.elevated2 : ACCENT, border: '1px solid ' + (busy ? 'var(--ui-border2)' : ACCENT),
              color: busy ? C.muted : '#1C1C1E', borderRadius: 8, padding: '8px 16px', fontSize: 12, fontWeight: 800,
              cursor: busy ? 'default' : 'pointer',
            }}
          ><Send size={12} /> {busy ? 'Sending…' : 'Send to Media Team'}</button>
          <span style={{ fontSize: 10.5, color: C.faint, lineHeight: 1.45 }}>Stored on this machine in the app database.</span>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 800, color: C.faint, textTransform: 'uppercase', letterSpacing: 1.2 }}>Sent messages{list.length ? ` · ${list.length}` : ''}</div>
        {!list.length && (
          <div style={{ fontSize: 11.5, color: C.faint2, lineHeight: 1.6 }}>Nothing sent yet. Your submitted notes appear here.</div>
        )}
        {(list || []).map((row) => (
          <div key={row.id} style={{ background: C.elevated, border: '1px solid var(--ui-border2)', borderRadius: 9, padding: '9px 11px', display: 'grid', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 9.5, fontWeight: 800, color: '#FFC72C', background: 'rgba(255,184,0,0.12)', border: '1px solid rgba(255,184,0,0.35)', borderRadius: 999, padding: '1px 8px', whiteSpace: 'nowrap' }}>{row.category || 'General Concern'}</span>
              <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 700, color: C.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.subject}</span>
              <span style={{ fontSize: 10, color: C.faint, whiteSpace: 'nowrap' }}>{fmtWhen(row.created_at)}</span>
              <button type="button" onClick={() => removeEntry(row)} title="Delete this entry" style={{ background: 'transparent', border: 'none', color: C.faint, cursor: 'pointer', display: 'flex', padding: 2 }}><Trash2 size={12} /></button>
            </div>
            <div style={{ fontSize: 11.5, color: C.text2, lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.message}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
