import { app, BrowserWindow, ipcMain, screen, dialog, protocol, shell, session, Menu, globalShortcut, Notification, nativeImage } from 'electron';
import electronUpdater from 'electron-updater';
const { autoUpdater } = electronUpdater;
import electronLog from 'electron-log';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { Readable } from 'stream';
import { createHash } from 'crypto';
import { GoogleGenAI } from '@google/genai';
import PptxGenJS from 'pptxgenjs';
import dotenv from 'dotenv';
import { sanitizeCues } from './songParse.js';
import { pptxExportImages, pptxReadText, libreImportImages } from './pptxImport.js';
import { detectOfficeProviders, PRESENTATION_EXTENSIONS } from './officeProviders.js';
import { MEDIA_IMAGE_EXT, MEDIA_VIDEO_EXT, MEDIA_AUDIO_EXT, BIBLE_MEDIA_EXT } from './mediaTypes.js';
import { semverGt } from './versionCompare.js';
// Operator-window sizing rule (how big the console UI renders on a given
// monitor) — kept out of main.js so test-responsive-scale.mjs can assert the
// exact zoom the app boots with.
import { operatorZoomFor } from './uiScale.js';
import { parseReference, matchBook } from './bibleResolve.js';
import { 
  getSongs, 
  getCategories,
  getSongDetails,
  getSongDetailsMany,
  saveSong, 
  deleteSong, 
  toggleFavorite, 
  updateLastUsed, 
  setSongBackground,
  setSongAudio,
  setSongArrangement,
  setSongChords,
  setSongBpm,
  getMediaLibrary,
  addMediaAsset,
  deleteMediaAsset,
  getMediaLibraryPage,
  setMediaMeta,
  getMediaAssetByUrl,
  touchMediaAsset,
  getMediaAssetBySourcePath,
  getMediaSourceRows,
  setMediaSourcePath,
  setMediaMissing,
  getLibraryStats,
  exportLibrary,
  exportSongs,
  importLibrary,
  getServices, 
  getServiceDetails, 
  saveServicePlan,
  deleteService,
  getUsageReport,
  getTemplates, 
  saveTemplate, 
  deleteTemplate,
  getPresentations,
  getPresentationDetails,
  savePresentation,
  deletePresentation,
  getBuiltinVideoAssets,
  getBuiltinPhotoAssets,
  getMessages,
  getMessagesForDevice,
  getAllConversations,
  saveMessage,
  updateMessageStatus,
  getMessageReceipts,
  getReceiptsForConversation,
  recordReceipt,
  recomputeMessageStatus,
  getDevicePrefs,
  setDeviceMuted,
  setDeviceName,
  searchMessages,
  getQuickReplies,
  saveQuickReply,
  deleteQuickReply,
  cleanupOldMessages,
  deleteAllMessages,
  saveMediaTeamMessage,
  getMediaTeamMessages,
  deleteMediaTeamMessage,
} from './database.js';
import { createLanServer } from './lanServer.js';
import { status as decklinkStatus, listDevices as decklinkListDevices, start as decklinkStart, stop as decklinkStop } from './decklink.js';
import { pptOpen, pptNext, pptPrev, pptGoto, pptState, pptClose, pptQuit, pptShot } from './pptBridge.js';
import { libreOpen, libreNext, librePrev, libreGoto, libreState, libreClose, libreQuit, libreShotFile } from './libreBridge.js';

// Dead-pipe guard: when the parent stdio goes away (killed terminal, dead
// automation harness, orphaned second copy), the next log write throws
// EPIPE:BROKEN PIPE as an uncaught main-process exception — the "A JavaScript
// error occurred in the main process" dialog. Swallow stream errors on stdio
// so logging can never crash the app; every other exception path is untouched
// and still surfaces normally.
for (const s of [process.stdout, process.stderr]) {
  try { s.on('error', () => {}); } catch {}
}

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.setPath('userData', path.join(app.getPath('appData'), 'kog-worship'));

// One library, one writer: a second instance would open the same SQLite file
// (SQLITE_BUSY/corruption), fight for LAN port 8787 and the media protocol.
// The second launch hands off to the running one instead.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    try {
      if (operatorWindow && !operatorWindow.isDestroyed()) {
        if (operatorWindow.isMinimized()) operatorWindow.restore();
        operatorWindow.focus();
      }
    } catch {}
  });
}

// Backstop: the operator window quits explicitly on close, but if it is ever
// already gone while outputs remain (crash path, updater handoff), nothing
// else would end the process — and a headless projector keeper is exactly the
// black-screen zombie operators report.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    try { app.quit(); } catch {}
  }
});

// --- LAN REMOTE (phones on the same WiFi) ---
// Created here rather than at startup so it can read/write the pairing file
// inside userData. Started once the window exists (see app.whenReady).
const lan = createLanServer({
  userDataDir: app.getPath('userData'),
  dev: !app.isPackaged,
  // Phone miniatures: image backgrounds served over HTTP (media:// only
  // resolves inside Electron). Videos stay desktop-side — phones get a badge.
  mediaDir: path.join(app.getPath('userData'), 'media'),
  // Library entries pointing outside the app: the phone mirror asks main to
  // resolve a lib/ URL to the operator's real file (same allowlist as desktop).
  resolveMediaUrl: (mediaUrl) => librarySourcePath(mediaUrl),
  builtinMedia: [
    // Countdown-private uploads (media://kog-media/cd/…): same auth +
    // traversal rules, own folder, still no listing endpoint.
    { prefix: 'cd/', dir: path.join(app.getPath('userData'), 'countdown-media') },
  ],
});
let lanQrCache = { url: '', data: '', stageUrl: '', stageData: '' };
const lanInfoWithQr = async () => {
  // Re-check which adapter the links should point at BEFORE reading them, so a
  // machine that moved networks (church Wi-Fi → home, VPN on, Hyper-V adapter
  // appearing) never hands a phone the previous address. Cached for a few
  // seconds inside the server, so the 3 s polling here stays cheap.
  await lan.refreshNetwork().catch(() => {});
  const info = lan.info();
  if (lanQrCache.url !== info.controlUrl) {
    const data = await lan.qr(info.controlUrl);
    lanQrCache = { ...lanQrCache, url: info.controlUrl, data };
  }
  // The Stage tab shows a QR that opens the STAGE view (singer prompter) on
  // the phone — a different URL, so it needs its own cached code.
  if (lanQrCache.stageUrl !== info.stageUrl) {
    const stageData = await lan.qr(info.stageUrl);
    lanQrCache = { ...lanQrCache, stageUrl: info.stageUrl, stageData };
  }
  return { ...info, qr: lanQrCache.data, stageQr: lanQrCache.stageData };
};

// Local Font Access API (window.queryLocalFonts) — must be enabled before ready.
app.commandLine.appendSwitch('enable-local-font-access');
// Trackpad pinch / Ctrl+wheel visual zoom have no place in a console whose
// scale is decided by the window fit. Must be set before app is ready.
app.commandLine.appendSwitch('disable-pinch');

// ---------------------------------------------------------------------------
// Hardware acceleration — explicitly requested, before app.whenReady().
//
// Chromium ships GPU compositing ON, but its GPU *blocklist* silently demotes
// a lot of Intel integrated drivers to software compositing and software video
// decode. Intel UHD 620 (8th-gen i3, 8 GB — the floor we target) sits right on
// that edge: on the hardware path a 4K background loop costs a few percent of
// the GPU, on the software path it pegs every core and every song switch
// stutters. Nothing below disables acceleration, and app.disableHardwareAcceleration()
// is never called anywhere in this app — these switches only make sure
// Chromium does not quietly fall back.
//
// Switches are only honoured before ready; after that Chromium has already
// committed to a GPU path.
// ---------------------------------------------------------------------------
app.commandLine.appendSwitch('ignore-gpu-blocklist');      // keep the iGPU on the hardware path
app.commandLine.appendSwitch('enable-gpu-rasterization');  // raster tiles on the GPU, not the CPU
app.commandLine.appendSwitch('enable-zero-copy');          // no CPU memcpy of every decoded frame
app.commandLine.appendSwitch('enable-native-buffers');

// Chrome background services this kiosk never uses still hold threads, sockets
// and caches for the lifetime of the app. On an 8 GB machine that is memory and
// CPU we want back for the projector. None of them touch app behaviour or
// appearance (page fetches, the Gemini calls and the updater are unaffected —
// they run in the main process, not through Chromium's background services).
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-client-side-phishing-detection');
app.commandLine.appendSwitch('no-first-run');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,OptimizationHints,Translate');

// Load the Gemini key. Releases ship NO key on purpose: the installer is a
// public release asset, so anything packed into it is readable by anyone who
// downloads it (see release.yml and build.extraResources). The operator's own
// key is written to userData/.env by the song editor's AI key control; a
// local .env is only used for development.
if (!process.env.GEMINI_API_KEY) {
  const envCandidates = [
    path.join(process.resourcesPath || '', '.env'),
    path.join(app.getPath('userData'), '.env'),
    path.join(process.cwd(), '.env')
  ];
  for (const envPath of envCandidates) {
    if (envPath && fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      if (process.env.GEMINI_API_KEY) break;
    }
  }
}

const MEDIA_DIR = path.join(app.getPath('userData'), 'media');

// 480px JPEG thumbnails for grid tiles (renderer: src/lib/mediaThumb.js).
// A phone photo is 8-12 MP; a long library of them overruns Chromium's decoded
// image budget and the tiles stop painting — which is exactly what a "media tab
// with so many pictures" looks like. Building them on demand means an existing
// library needs no migration: the first tile request builds its thumb, every
// one after it is a plain small file read. nativeImage decodes PNG/JPEG; for an
// image it cannot read we return null and the original file is served instead.
const THUMB_WIDTH = 480;
const THUMB_DIR = path.join(MEDIA_DIR, 'thumbs');

// A derived still is 480px wide, so decoding a 300 MB master for one is pure
// main-thread stall — and on a network share it stalls the whole console.
// Oversized sources keep their original as the tile; a file that cannot be
// decoded goes on a short cooldown instead of being retried on every visit.
const THUMB_MAX_SOURCE_BYTES = 80 * 1024 * 1024;
const THUMB_RETRY_MS = 60000;
const thumbFailedAt = new Map();

// ---------------------------------------------------------------------------
// LIBRARY SOURCES LIVE OUTSIDE THE APP
//
// Importing used to copy every picture and clip into userData/media, so the
// app's own folder grew with the library and a long-serving machine ended up
// with hundreds of megabytes of duplicates it never needed. A library entry is
// now a REFERENCE: the operator's original file stays where it is and only the
// small thumbnails live in userData. New URLs carry a hash of the absolute
// path (`media://kog-media/lib/<hash>.<ext>`), which is stable, collision-free
// and reveals nothing; older `media://kog-media/<file>` URLs still resolve to
// the copies previous versions made, so an existing library keeps working and
// can be deleted/cleaned up by hand whenever the operator wants.
const LIB_URL_PREFIX = 'media://kog-media/lib/';
const libraryUrlKey = (absPath) => createHash('sha1').update(String(absPath).toLowerCase()).digest('hex').slice(0, 16);

function libTail(url) {
  const s = String(url || '');
  if (!s.startsWith(LIB_URL_PREFIX)) return '';
  try { return decodeURIComponent(s.slice(LIB_URL_PREFIX.length)); } catch { return ''; }
}

// The real file a library URL points at, wherever it lives now (external
// original, or a legacy copy inside userData/media).
function librarySourcePath(url) {
  const s = String(url || '');
  // SQLite is the authority whenever the row knows a path. This must run for
  // LEGACY urls too: relinking an older entry (media://kog-media/<file>) stores
  // the operator's new file in source_path, and only the /lib/ branch used to
  // read it — so the tile and the wall kept resolving to the old, missing copy.
  try {
    const row = getMediaAssetByUrl(s);
    const p = row && row.source_path ? String(row.source_path) : '';
    if (p && fs.existsSync(p)) return p;
  } catch { /* fall back to the app-owned copy below */ }
  if (s.startsWith(LIB_URL_PREFIX)) return null;
  const name = libraryFileName(s);
  if (!name) return null;
  const p = path.join(MEDIA_DIR, name);
  if (path.dirname(p) !== MEDIA_DIR) return null;
  return fs.existsSync(p) ? p : null;
}

// Where a library row's bytes should be: the registered external path, or the
// legacy copy the pre-reference importer made inside MEDIA_DIR (those rows
// have no source_path at all, and used to escape the source audit entirely).
function rowSourcePath(row) {
  const stored = row && row.source_path ? String(row.source_path) : '';
  if (stored) return stored;
  const name = libraryFileName(row && row.url);
  return name ? path.join(MEDIA_DIR, name) : null;
}

// One thumb/poster name per asset, without the extension.
function thumbKeyFor(url) {
  const s = String(url || '');
  if (s.startsWith(LIB_URL_PREFIX)) {
    const tail = libTail(s);
    return tail ? path.basename(tail, path.extname(tail)) : null;
  }
  const name = libraryFileName(s);
  return name ? path.basename(name, path.extname(name)) : null;
}

const mediaThumbUrl = (name) => (name ? `media://kog-media/thumbs/${encodeURIComponent(name)}` : null);

// Build the 480px grid still for an image library URL (cached by mtime).
function thumbFor(url) {
  const src = librarySourcePath(url);
  if (!src) return null;
  const ext = path.extname(src).toLowerCase();
  if (!MEDIA_IMAGE_EXT.includes(ext)) return null;
  const key = thumbKeyFor(url);
  if (!key) return null;
  let srcStat;
  try { srcStat = fs.statSync(src); } catch { return null; }
  if (!srcStat.isFile() || !srcStat.size) return null;
  // Too large to decode for a grid tile: serve the original and let Chromium
  // scale it rather than block the main process on a print master.
  if (srcStat.size > THUMB_MAX_SOURCE_BYTES) return null;
  const out = path.join(THUMB_DIR, `${key}.jpg`);
  try {
    const outStat = fs.statSync(out);
    if (outStat.size > 0 && outStat.mtimeMs >= srcStat.mtimeMs) return out;
  } catch { /* not built yet */ }
  const failedAt = thumbFailedAt.get(url);
  if (failedAt && Date.now() - failedAt < THUMB_RETRY_MS) return null;
  try {
    const img = nativeImage.createFromPath(src);
    if (img.isEmpty()) { thumbFailedAt.set(url, Date.now()); return null; }
    const width = img.getSize().width;
    const scaled = width > THUMB_WIDTH ? img.resize({ width: THUMB_WIDTH, quality: 'good' }) : img;
    fs.mkdirSync(THUMB_DIR, { recursive: true });
    fs.writeFileSync(out, scaled.toJPEG(78));
    thumbFailedAt.delete(url);
    return out;
  } catch {
    thumbFailedAt.set(url, Date.now());
    return null;
  }
}

// --- BACKGROUND VIDEO POSTER PIPELINE ----------------------------------------
// A media tile must never be a <video>. Chromium opens a real media pipeline
// per element, so 300 clips in a grid = 300 decoders + 300 decodes on the
// renderer's main thread, which is the freeze this pipeline exists to remove.
//
// Instead, one hidden window (main process, off the renderer thread) opens a
// clip, seeks ~1s in, draws the frame to a canvas and returns a small JPEG. The
// file lands beside the image thumbs and its name is cached in SQLite
// (media_assets.thumb), so every later tile is a plain <img>. Work is strictly
// sequential: a large library warms up in the background, one clip at a time,
// without ever competing with the operator's clicks.
const POSTER_WIDTH = 480;

let posterWin = null;
let posterBusy = false;
const posterQueue = [];
const posterQueued = new Set();
const posterFailed = new Set();

// media://kog-media/<file> — library uploads only (never /cd/, /bf/, thumbs).
function libraryFileName(url) {
  const s = String(url || '');
  const prefix = 'media://kog-media/';
  if (!s.startsWith(prefix)) return null;
  const rest = s.slice(prefix.length);
  if (!rest || rest.includes('/') || rest.includes('?')) return null;
  try { return decodeURIComponent(rest); } catch { return null; }
}

function posterFileFor(url) {
  const key = thumbKeyFor(url);
  if (!key) return null;
  const tail = libTail(url) || libraryFileName(url) || '';
  const ext = path.extname(tail).toLowerCase();
  if (!MEDIA_VIDEO_EXT.includes(ext)) return null;
  return path.join(THUMB_DIR, `${key}.jpg`);
}

async function ensurePosterWindow() {
  if (posterWin && !posterWin.isDestroyed()) return posterWin;
  posterWin = new BrowserWindow({
    show: false,
    width: 640,
    height: 360,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  posterWin.on('closed', () => { posterWin = null; });
  await posterWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><title>kog-poster</title><body style="margin:0;background:#000"></body>'));
  return posterWin;
}

// Probe + frame-grab in one pass: the same decode tells us the dimensions, the
// duration and what the first second looks like.
async function grabVideoPoster(url) {
  const out = posterFileFor(url);
  if (!out) return null;
  const srcUrl = url;
  const win = await ensurePosterWindow();
  const script = `(() => new Promise((resolve) => {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let settled = false;
    const finish = (val) => { if (settled) return; settled = true; try { v.removeAttribute('src'); v.load(); } catch (e) {} resolve(val); };
    const shot = () => {
      try {
        if (!v.videoWidth || !v.videoHeight) return finish(null);
        const w = Math.min(${POSTER_WIDTH}, v.videoWidth);
        const h = Math.max(1, Math.round((w * v.videoHeight) / v.videoWidth));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        finish({
          data: c.toDataURL('image/jpeg', 0.75),
          width: v.videoWidth,
          height: v.videoHeight,
          duration: isFinite(v.duration) ? v.duration : 0,
        });
      } catch (e) { finish(null); }
    };
    setTimeout(() => finish(null), 15000);
    v.addEventListener('error', () => finish(null), { once: true });
    v.addEventListener('loadeddata', () => {
      try { v.currentTime = Math.min(1, (isFinite(v.duration) ? v.duration : 2) * 0.15); } catch (e) { shot(); }
      setTimeout(() => { if (!settled && v.readyState >= 2) shot(); }, 3000);
    }, { once: true });
    v.addEventListener('seeked', shot, { once: true });
    v.src = ${JSON.stringify(srcUrl)};
  }))()`;
  try {
    const got = await win.webContents.executeJavaScript(script, true);
    if (!got || typeof got.data !== 'string' || got.data.indexOf('base64,') < 0) return null;
    const b64 = got.data.slice(got.data.indexOf('base64,') + 7);
    if (!b64) return null;
    fs.mkdirSync(THUMB_DIR, { recursive: true });
    fs.writeFileSync(out, Buffer.from(b64, 'base64'));
    return {
      thumb: path.basename(out),
      width: got.width || null,
      height: got.height || null,
      duration: got.duration || null,
    };
  } catch (e) {
    return null;
  }
}

// Tell every window a poster landed so mounted tiles swap to the still.
function broadcastThumbReady(url, meta) {
  if (!meta) return;
  const payload = { url, thumb: mediaThumbUrl(meta.thumb), width: meta.width, height: meta.height, duration: meta.duration };
  for (const w of BrowserWindow.getAllWindows()) {
    try { if (w && !w.isDestroyed() && w.webContents) w.webContents.send('media-thumb-ready', payload); } catch {}
  }
}

async function pumpPosters() {
  if (posterBusy) return;
  posterBusy = true;
  try {
    while (posterQueue.length) {
      const url = posterQueue.shift();
      try {
        const meta = await grabVideoPoster(url);
        if (meta) {
          setMediaMeta(url, meta);
          broadcastThumbReady(url, meta);
        } else {
          // Remember the miss so a codec Chromium cannot open is not retried on
          // every library visit for the life of the session.
          posterFailed.add(url);
        }
      } catch (e) {
        posterFailed.add(url);
      } finally {
        posterQueued.delete(url);
      }
    }
  } finally {
    posterBusy = false;
  }
}

/** Queue a background still for one library video (no-op when one exists). */
function queueVideoPoster(url) {
  if (!url || !thumbKeyFor(url)) return;
  if (posterQueued.has(url) || posterFailed.has(url)) return;
  const out = posterFileFor(url);
  if (!out) return;
  try { if (fs.statSync(out).size > 0) return; } catch { /* not built yet */ }
  posterQueued.add(url);
  posterQueue.push(url);
  pumpPosters();
}

// `corsEnabled` matters for thumbnails: a frozen tile captures its still by
// drawing the decoded frame to a canvas, and Chromium taints that canvas for
// any cross-origin media. Enabling CORS on the scheme + the header below (and
// a crossorigin="anonymous" load in TileVideo) keeps the canvas readable, so
// a card can freeze to an <img> and give its global video slot back.
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
]);

function mediaMime(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg' || ext === '.jfif') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.avif') return 'image/avif';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.aac') return 'audio/aac';
  return 'application/octet-stream';
}

function serveFileProtocol(rootDir, request) {
  const fileName = decodeURIComponent(new URL(request.url).pathname.split('/').pop() || '');
  if (!fileName || path.isAbsolute(fileName)) return new Response(null, { status: 404 });
  const filePath = path.join(rootDir, fileName);
  if (!filePath.startsWith(rootDir)) return new Response(null, { status: 404 });
  return serveFileBody(filePath, request);
}

// The bytes-on-disk half of protocol serving, split out so the /bf/ Bible
// media branch can serve a file from ANY validated folder with the exact
// same range/stat behaviour as library uploads.
// A cancelled image request (a lazy tile scrolled out of view) must destroy
// the read stream. Without this every cancelled load keeps a file handle open
// until GC, and a long library walks into EMFILE — at which point every new
// tile fails to load and the whole grid goes blank.
function streamBody(stream, request) {
  const signal = request && request.signal;
  if (signal) {
    const kill = () => { try { stream.destroy(); } catch {} };
    if (signal.aborted) kill();
    else signal.addEventListener('abort', kill, { once: true });
  }
  return Readable.toWeb(stream);
}

function serveFileBody(filePath, request) {
  // One stat, not three: this runs on the MAIN process for every range request
  // the tiles and the projector issue, and a song switch fires dozens of them in
  // the same frame. Every sync syscall here is time the IPC that drives the
  // output window is not being serviced.
  let info;
  try { info = fs.statSync(filePath); } catch (e) { info = null; }
  if (!info || info.isDirectory()) return new Response(null, { status: 404 });
  const total = info.size;
  // Derive the mime from the resolved path — fileName only exists in the
  // outer wrapper, and this half serves /bf/ paths too.
  const mime = mediaMime(path.basename(filePath));
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    // Suffix range (bytes=-500): the LAST 500 bytes. Some players probe this
    // way; the old regex missed it and answered 206 with the FULL body.
    const suffix = /bytes=-(\d+)/.exec(rangeHeader);
    if (suffix) {
      const n = Math.min(parseInt(suffix[1], 10) || 0, total);
      if (n <= 0 || total === 0) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
      const start = total - n;
      return new Response(streamBody(fs.createReadStream(filePath, { start, end: total - 1 }), request), {
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(n),
          'Content-Range': `bytes ${start}-${total - 1}/${total}`,
          'Accept-Ranges': 'bytes',
          // CORS-clean on purpose: a frozen thumbnail captures its frame to a
          // canvas, and Chromium only leaves that canvas readable for
          // CORS-enabled media (see registerSchemesAsPrivileged above).
          'Access-Control-Allow-Origin': '*'
        }
      });
    }
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    const start = match ? parseInt(match[1], 10) : 0;
    const end = match && match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
    // Unsatisfiable (start past EOF, end before start): 416, not a 206 with a
    // negative Content-Length that used to throw inside createReadStream.
    if (!match || !Number.isFinite(start) || start < 0 || start >= total || end < start) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
    }
    const chunk = fs.createReadStream(filePath, { start, end });
    return new Response(streamBody(chunk, request), {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      }
    });
  }
  return new Response(streamBody(fs.createReadStream(filePath), request), {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(total),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

function serveMediaProtocol() {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  protocol.handle('media', async (request) => {
    try {
      // Countdown-private uploads (media://kog-media/cd/...) live in their
      // own folder: same bytes-on-disk serving, zero library registration.
      // serveFileProtocol resolves the last path segment, so no prefix
      // stripping is needed here.
      const url = new URL(request.url);
      // Bible media folders (media://kog-media/bf/<folder>/<file>): art is
      // served in place from the operator's chosen folder — never copied —
      // so a big picture/video folder adds no disk usage to the library.
      // The path carries an absolute folder + filename, both validated:
      // whitelisted extension, non-empty, and the resolved file must sit
      // DIRECTLY inside that folder (no traversal, no subpaths).
      if (url.pathname.startsWith('/bf/')) {
        const segs = url.pathname.split('/'); // ['', 'bf', encFolder, encFile]
        const folder = decodeURIComponent(segs[2] || '');
        const file = decodeURIComponent(segs[3] || '');
        const ext = path.extname(file).toLowerCase();
        if (!folder || !file || !BIBLE_MEDIA_EXT.includes(ext)) return new Response(null, { status: 404 });
        const abs = path.resolve(folder, file);
        if (path.dirname(abs) !== path.resolve(folder)) return new Response(null, { status: 404 });
        return serveFileBody(abs, request);
      }
      if (url.pathname.startsWith('/thumbs/')) {
        const name = decodeURIComponent(url.pathname.slice('/thumbs/'.length).split('/').pop() || '');
        if (!name) return new Response(null, { status: 404 });
        // 1) A still already on disk is served as-is. thumbFor() only trusts
        //    IMAGE sources, so a cached video poster (<clip-base>.jpg, with no
        //    same-named file in MEDIA_DIR) used to be rejected before it was
        //    ever looked up: every clip tile 404'd while its JPEG sat in
        //    thumbs/, and the renderer retried on each remount.
        const cached = path.join(THUMB_DIR, path.basename(name));
        if (path.dirname(cached) === THUMB_DIR && fs.existsSync(cached)) return serveFileBody(cached, request);
        // 2) No still yet: build the image derivative on demand.
        const thumb = thumbFor(`media://kog-media/${encodeURIComponent(name)}`);
        if (thumb && fs.existsSync(thumb)) return serveFileBody(thumb, request);
        // 3) Fall back to the original when a thumb cannot be built, so a tile
        //    degrades to "slow" instead of "blank".
        const original = path.join(MEDIA_DIR, path.basename(name));
        if (fs.existsSync(original)) return serveFileBody(original, request);
        // 4) Genuinely absent — a poster the pipeline has not written yet. The
        //    tile keeps its budgeted fallback instead of a broken image.
        return new Response(null, { status: 404 });
      }
      // Library entries that point at the operator's own file (external
      // sources). The URL is a hash, never a path: it resolves through SQLite,
      // so a URL cannot be turned into a read of an arbitrary file.
      if (url.pathname.startsWith('/lib/')) {
        const src = librarySourcePath(`media://kog-media${url.pathname}`);
        if (!src) return new Response(null, { status: 404 });
        return serveFileBody(src, request);
      }
      if (url.pathname.startsWith('/cd/')) {
        try { fs.mkdirSync(COUNTDOWN_DIR, { recursive: true }); } catch {}
        return serveFileProtocol(COUNTDOWN_DIR, request);
      }
      // A bare library filename may have been RELINKED to a file outside
      // userData (the old copy is gone). Resolve it through its row first; the
      // folder fallback below only knows the app-owned copies.
      try {
        const bare = decodeURIComponent(url.pathname.slice(1));
        if (bare && !bare.includes('/') && !bare.includes('\\') && bare !== '..') {
          const asset = getMediaAssetByUrl(`media://kog-media/${encodeURIComponent(bare)}`);
          const src = asset && asset.source_path ? String(asset.source_path) : '';
          if (src && fs.existsSync(src)) return serveFileBody(src, request);
        }
      } catch { /* malformed escape: fall through to the folder */ }
      return serveFileProtocol(MEDIA_DIR, request);
    } catch (e) {
      return new Response(null, { status: 500 });
    }
  });
}

// NO LIBRARY CAP. The library used to stop at 50 pictures + 50 videos because
// a tile cost a decoder. Every media surface now virtualizes its grid (only the
// rows on screen are mounted) and every card is a still — the cached 480px
// thumbnail/poster, or a placeholder until the background pipeline writes one —
// so a library of thousands costs the same as a library of ten.

const MEDIA_EXT_ALL = [...MEDIA_IMAGE_EXT, ...MEDIA_VIDEO_EXT, ...MEDIA_AUDIO_EXT];
const HEIC_EXT = ['.heic', '.heif'];

// Why a picked file cannot become a library entry — one answer shared by the
// importer and the renderer's skip report, so "nothing happened" is never the
// whole reply to a pick.
function mediaImportProblem(sourcePath) {
  try {
    if (!sourcePath) return 'No file was chosen.';
    if (!fs.existsSync(sourcePath)) return 'That file is not on this computer.';
    const st = fs.statSync(sourcePath);
    if (!st.isFile()) return 'That is not a file.';
    if (!st.size) return 'That file is empty.';
    const ext = path.extname(String(sourcePath)).toLowerCase();
    if (HEIC_EXT.includes(ext)) return 'iPhone photos (HEIC) cannot display here — save it as JPG, then add that.';
    if (!MEDIA_EXT_ALL.includes(ext)) return 'That type of file cannot be shown on the wall.';
    // The app's own folders hold copies and derivatives, never originals:
    // registering one would make the library depend on its own cache.
    const abs = path.resolve(String(sourcePath)).toLowerCase();
    for (const [dir, what] of [[THUMB_DIR, 'thumbnail cache'], [COUNTDOWN_DIR, 'countdown media folder'], [MEDIA_DIR, 'media folder']]) {
      if (!dir) continue;
      const root = path.resolve(dir).toLowerCase();
      if (abs === root || abs.startsWith(root + path.sep)) return `That file is inside the app's own ${what} — choose the original instead.`;
    }
    return null;
  } catch {
    return 'That file could not be read.';
  }
}

// One import path for every entry point (native picker, drag & drop, the old
// File-based upload). The file is NOT copied: its absolute path is registered
// in SQLite and served from where it sits, so importing a video costs a few
// bytes of database, not another copy of the video. Only the small grid
// thumbnail is built (into userData/thumbs), by the background pipelines.
function importMediaFromPath(sourcePath) {
  try {
    const problem = mediaImportProblem(sourcePath);
    if (problem) return { ok: false, error: problem };
    const abs = path.resolve(String(sourcePath));
    const ext = path.extname(abs).toLowerCase();
    // One gate with the folder browser (mediaTypes.js): a picture the grid
    // shows must always be uploadable too — BMP used to list but not upload.
    const kind = MEDIA_IMAGE_EXT.includes(ext) ? 'image' : MEDIA_VIDEO_EXT.includes(ext) ? 'video' : 'audio';
    // Same file picked twice: reuse its row instead of a duplicate tile.
    // This happens BEFORE the cap check, so re-picking a file that is already
    // in a full library still resolves to its asset instead of failing.
    const url = `media://kog-media/lib/${libraryUrlKey(abs)}${ext}`;
    const name = `${path.basename(abs, ext)}${ext}`;
    // One file, one row: a file re-picked after a relink has a DIFFERENT url
    // than the row that now points at it, so the path is the reliable key.
    const existing = getMediaAssetBySourcePath(abs) || getMediaAssetByUrl(url);
    if (existing) {
      // Re-picking heals the row: a restored backup (path from another
      // machine), a relinked entry, or a legacy copy gains this machine's
      // path and loses its "source missing" flag.
      if (existing.source_path !== abs || existing.missing_at) {
        try { setMediaSourcePath(existing.url, abs); } catch {}
      }
      // Every derivative is keyed off the ROW's URL, not the freshly computed
      // one — after a relink the two differ, and building the still under the
      // new key left the tile pointing at a thumbnail never written.
      if (kind === 'image') {
        try {
          if (thumbFor(existing.url) && !existing.thumb) setMediaMeta(existing.url, { thumb: `${thumbKeyFor(existing.url)}.jpg` });
        } catch {}
      }
      if (kind === 'video') { try { queueVideoPoster(existing.url); } catch {} }
      return {
        ok: true,
        url: existing.url,
        kind,
        name: existing.name || name,
        thumb: mediaThumbUrl(existing.thumb || (kind === 'image' ? `${thumbKeyFor(existing.url)}.jpg` : '')) || null,
      };
    }
    addMediaAsset(url, kind, name, abs);
    // Build the grid thumbnail now (off the paint path) so the first Media tab
    // visit does not pay for a dozen 12 MP decodes in the main process, and
    // cache its name on the row so every tile is a plain <img>.
    if (kind === 'image') {
      try {
        if (thumbFor(url)) setMediaMeta(url, { thumb: `${thumbKeyFor(url)}.jpg` });
      } catch {}
    }
    if (kind === 'video') { try { queueVideoPoster(url); } catch {} }
    return {
      ok: true,
      url,
      kind,
      name,
      thumb: kind === 'image' ? mediaThumbUrl(`${thumbKeyFor(url)}.jpg`) : null,
    };
  } catch (e) {
    return null;
  }
}

ipcMain.handle('add-media-file', async (event, sourcePath) => {
  const asset = importMediaFromPath(sourcePath);
  return asset ? asset.url : null;
});

// Native OS picker: the dialog belongs to the OS, not to a DOM input, and it
// hands back paths — no File blob, no second IPC round trip for the bytes.
const MEDIA_PICK_FILTERS = {
  video: [{ name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv'] }],
  image: [{ name: 'Images', extensions: [...MEDIA_IMAGE_EXT].map((e) => e.replace('.', '')) }],
  audio: [{ name: 'Audio', extensions: [...MEDIA_AUDIO_EXT].map((e) => e.replace('.', '')) }],
};

ipcMain.handle('media-pick-files', async (event, opts = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const kind = opts && opts.kind ? String(opts.kind) : 'all';
    const filters = kind !== 'all' && MEDIA_PICK_FILTERS[kind]
      ? MEDIA_PICK_FILTERS[kind]
      : [MEDIA_PICK_FILTERS.video[0], MEDIA_PICK_FILTERS.image[0], MEDIA_PICK_FILTERS.audio[0]];
    const properties = ['openFile'];
    if (!opts || opts.multiple !== false) properties.push('multiSelections');
    const result = await dialog.showOpenDialog(win || undefined, {
      title: kind === 'video' ? 'Add videos' : kind === 'image' ? 'Add images' : kind === 'audio' ? 'Add audio' : 'Add media',
      filters,
      properties,
    });
    if (!result || result.canceled) return [];
    return Array.isArray(result.filePaths) ? result.filePaths : [];
  } catch (e) {
    return [];
  }
});

// Import a batch of paths picked by the native dialog. Returns assets that are
// already registered, so a caller can queue them without re-reading the library.
ipcMain.handle('media-import-paths', async (event, paths) => {
  const list = Array.isArray(paths) ? paths : [];
  const assets = [];
  const skipped = [];
  for (const p of list) {
    // Each call re-reads the count, so a batch stops exactly at the cap.
    const asset = importMediaFromPath(p);
    if (asset && asset.url) assets.push(asset);
    else skipped.push({ path: String(p || ''), name: path.basename(String(p || '')), reason: (asset && asset.error) || 'That file could not be added.' });
  }
  return { assets, skipped };
});

// Countdown-private uploads: same copy + media:// serving, but NEVER
// registered via addMediaAsset — so countdown slideshows, videos and
// watermarks stay out of the Media tab and out of song background pickers
// (both read the media_assets table, never the disk).
const COUNTDOWN_DIR = path.join(app.getPath('userData'), 'countdown-media');
ipcMain.handle('add-countdown-file', async (event, sourcePath) => {
  try {
    if (!sourcePath || !fs.existsSync(sourcePath)) return null;
    const ext = path.extname(sourcePath).toLowerCase();
    if (!BIBLE_MEDIA_EXT.includes(ext)) return null;
    fs.mkdirSync(COUNTDOWN_DIR, { recursive: true });
    const fileName = `cd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    fs.copyFileSync(sourcePath, path.join(COUNTDOWN_DIR, fileName));
    return `media://kog-media/cd/${encodeURIComponent(fileName)}`;
  } catch (e) {
    return null;
  }
});

// --- SCRIPTURE MEDIA FOLDER PICKER -----------------------------------------
// Bible art usually lives in ONE folder on disk. The operator picks it once
// (native dialog); the popup then lists that folder's pictures/videos as
// thumbnails served in place over /bf/ — nothing is copied into the library.
// The folder path is remembered in localStorage (bible_media_folder) by the
// renderer and handed back here on every list call.
// The accepted extensions live in mediaTypes.js (BIBLE_MEDIA_EXT), shared
// with uploads, the LAN server and the picker — one list everywhere.

ipcMain.handle('bible-media-pick-folder', async () => {
  try {
    const win = (operatorWindow && !operatorWindow.isDestroyed()) ? operatorWindow : undefined;
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Select a folder for Bible media',
      properties: ['openDirectory'],
    });
    if (canceled || !filePaths.length) return null;
    return filePaths[0];
  } catch (e) {
    return null;
  }
});

// List the folder: name + kind + a media:// URL that serves the file from
// where it sits. Directories, hidden files and non-media extensions are
// skipped; anything unreadable yields [] (the popup shows "folder empty"
// rather than an error for a deleted/renamed folder).
ipcMain.handle('bible-media-list', async (event, folder) => {
  try {
    if (!folder || typeof folder !== 'string' || !fs.existsSync(folder)) return [];
    const st = fs.statSync(folder);
    if (!st.isDirectory()) return [];
    const out = [];
    for (const name of fs.readdirSync(folder)) {
      if (name.startsWith('.')) continue;
      const ext = path.extname(name).toLowerCase();
      if (!BIBLE_MEDIA_EXT.includes(ext)) continue;
      const full = path.join(folder, name);
      try { if (fs.statSync(full).isDirectory()) continue; } catch { continue; }
      out.push({
        name,
        type: ['.mp4', '.webm', '.mov'].includes(ext) ? 'video' : 'image',
        url: `media://kog-media/bf/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`,
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  } catch (e) {
    return [];
  }
});

let operatorWindow;
// Armed once the SCREEN display-change listeners are wired (createWindow can
// run again on macOS activate — those must not stack; the window's own
// listeners die with the window they were attached to).
let operatorScaleArmed = false;
const outputWindows = new Map(); // id -> { win, role, displayId, name }
// A black full-screen underlay for an output whose composed window is smaller
// than its display (a pixel preset or a custom LED-wall viewport). It keeps the
// desktop from showing around the picture without forcing the output window
// back to the display's native size — the output window itself carries the
// requested resolution, which is what capture cards and window capture see.
const outputBackdrops = new Map(); // output id -> BrowserWindow
// True once quit begins: crash-recovery must NEVER resurrect an output while
// the app is tearing down — a rebuilt black fullscreen window outlives the
// quit, sits on the secondary display instead of the desktop, and migrates to
// the primary when that display is unplugged.
let isQuitting = false;

// After a renderer crash win.isDestroyed() is still false while
// win.webContents.isDestroyed() is already true — and .send() on it throws
// "Object has been destroyed", which used to break slide propagation for the
// REMAINING healthy outputs inside the same fan-out loop.
function sendToOutput(win, channel, ...args) {
  try {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
    win.webContents.send(channel, ...args);
    return true;
  } catch {
    return false;
  }
}

// Dev serves Vite from localhost; packaged builds load the bundled renderer.
function getAppStartUrl() {
  if (process.env.ELECTRON_START_URL) return process.env.ELECTRON_START_URL;
  if (app.isPackaged) return `file://${path.join(__dirname, '..', 'dist', 'index.html')}`;
  return 'http://localhost:5173';
}

// Fit the console's DESIGN into the operator window (see uiScale.js). The
// window's own bounds drive the zoom — not a per-resolution magic number —
// so every screen size, and every window an operator drags out, renders the
// whole designed layout scaled to fit instead of a zoomed chrome whose own
// components fall off the edge.
// { maximize: true } is the launch path only; a mid-session resolution
// change must not grab a window the operator deliberately restored.
let operatorRefitTimer = null;
function fitOperatorWindow({ maximize = false } = {}) {
  if (!operatorWindow || operatorWindow.isDestroyed()) return;
  try {
    if (maximize && !operatorWindow.isMaximized()) operatorWindow.maximize();
    operatorWindow.webContents.setZoomFactor(operatorZoomFor(operatorWindow.getBounds()));
  } catch (e) {}
}

// Debounced: 'resize' fires on every pixel of a drag and maximize/restore
// fire it as well — one settled fit instead of one per frame.
function scheduleOperatorFit() {
  if (operatorRefitTimer) clearTimeout(operatorRefitTimer);
  operatorRefitTimer = setTimeout(() => {
    operatorRefitTimer = null;
    fitOperatorWindow();
  }, 120);
}

// =====================================================================
// ZOOM LOCK — the window fit is the only thing allowed to set the scale.
//
// Chromium has three other levers, and all of them used to be live: the
// default menu's zoomIn/zoomOut/resetZoom accelerators (Ctrl+=, Ctrl+-, Ctrl+0
// — that is why Ctrl+0 'fixed' a zoomed console until the next resize), the
// Ctrl+wheel gesture (surfaced as 'zoom-changed'), and visual zoom from a
// trackpad pinch. Each is closed below, and any surviving nudge is snapped
// back to the FIT TARGET rather than to a hardcoded 1.0 — a hard 1.0 would
// drag the 1366 laptop's 0.80 fit up to 100% and start clipping it.
// =====================================================================
function operatorTargetZoom() {
  if (!operatorWindow || operatorWindow.isDestroyed()) return 1;
  return operatorZoomFor(operatorWindow.getBounds());
}

function pinWindowZoom(win) {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  // Returns a promise: an unhandled rejection here would surface as a console
  // error on every launch, so it is swallowed explicitly.
  try { Promise.resolve(wc.setVisualZoomLevelLimits(1, 1)).catch(() => {}); } catch {}

  // Ctrl+wheel and pinch gestures land here, after Chromium already moved the
  // zoom. Put it back — this is the only hook that sees them.
  wc.on('zoom-changed', () => {
    if (win.isDestroyed()) return;
    const target = operatorTargetZoom();
    if (Math.abs(wc.getZoomFactor() - target) > 0.001) {
      try { wc.setZoomFactor(target); } catch {}
    }
  });

  // Keyboard: the menu roles are dropped at startup, so this only catches
  // what reaches the page directly (DevTools zoom, a stray accelerator).
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (!(input.control || input.meta) || input.alt) return;
    const key = String(input.key || '');
    const zoomKey = key === '0' || key === '=' || key === '+' || key === '-'
      || key === '_' || input.code === 'NumpadAdd' || input.code === 'NumpadSubtract';
    if (zoomKey) event.preventDefault();
  });
}

// Installed builds have no inspector: Ctrl+Shift+I / J / C and F12 are
// swallowed before Chromium or the application menu can act on them
// (preventDefault here also cancels the menu's toggleDevTools role), and
// webPreferences.devTools is off for these windows. A dev run still has
// inspect — `npm run dev` is unpackaged.
function lockDevToolsShortcuts(win) {
  if (!app.isPackaged || !win || win.isDestroyed()) return;
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f12') { event.preventDefault(); return; }
    if (!(input.control || input.meta) || !input.shift) return;
    if (key === 'i' || key === 'j' || key === 'c') event.preventDefault();
  });
}

function createWindow() {
  // Clamp to something workable, but never to a size bigger than the screen
  // we are booting on — a min larger than the work area leaves the window
  // hanging off a small panel with no way to drag it back.
  const bootArea = screen.getPrimaryDisplay().workAreaSize;
  operatorWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: Math.min(1024, bootArea.width),
    minHeight: Math.min(640, bootArea.height),
    title: 'KOG Worship - Matrix Command',
    backgroundColor: '#0D1014',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      devTools: !app.isPackaged,
    }
  });
  lockDevToolsShortcuts(operatorWindow);

  operatorWindow.loadURL(getAppStartUrl());

  // Pin the scale before anything else: a fresh window inherits whatever
  // zoom this origin was left at in the previous session, so Chromium can
  // paint one frame at the old value before did-finish-load corrects it.
  pinWindowZoom(operatorWindow);
  operatorWindow.webContents.on('dom-ready', () => {
    if (!operatorWindow || operatorWindow.isDestroyed()) return;
    try { operatorWindow.webContents.setZoomFactor(operatorTargetZoom()); } catch {}
  });

  // Fit the design to this screen on EVERY resolution — 1366x728 included —
  // not only to the 1080p band the old code recognised.
  operatorWindow.webContents.on('did-finish-load', () => {
    fitOperatorWindow({ maximize: true });
  });

  operatorWindow.on('closed', () => app.quit());
  armOperatorCloseGate();

  // The fit has to stay true after launch: the operator resizes/restores the
  // window, and the resolution, DPI or monitor can change underneath it.
  operatorWindow.on('resize', scheduleOperatorFit);
  operatorWindow.on('maximize', scheduleOperatorFit);
  operatorWindow.on('unmaximize', scheduleOperatorFit);
  operatorWindow.on('restore', scheduleOperatorFit);

  // Screen listeners are app-lifetime (createWindow can run again on macOS
  // activate — they must not stack).
  if (!operatorScaleArmed) {
    operatorScaleArmed = true;
    screen.on('display-metrics-changed', scheduleOperatorFit);
    screen.on('display-added', scheduleOperatorFit);
    screen.on('display-removed', scheduleOperatorFit);
  }
}

// Quit gate: closing the operator window with an unsaved service order asks
// first (Save & Quit / Quit Without Saving / Cancel). Update installs bypass
// it — quitAndInstall must never hang on a dialog.
let forceQuit = false;
let quitFallbackTimer = null;
function armOperatorCloseGate() {
  if (!operatorWindow || operatorWindow.isDestroyed()) return;
  operatorWindow.on('close', (e) => {
    if (forceQuit) return; // update install / forced path sails through
    if (!operatorWindow || operatorWindow.isDestroyed()) return;
    e.preventDefault();
    try { operatorWindow.webContents.send('app-close-request'); } catch {}
    // A dead renderer must never hang quit: force through after 15s.
    try { clearTimeout(quitFallbackTimer); } catch {}
    quitFallbackTimer = setTimeout(() => {
      forceQuit = true;
      try { if (operatorWindow && !operatorWindow.isDestroyed()) operatorWindow.close(); } catch {}
    }, 15000);
  });
}

ipcMain.on('app-close-decision', (event, decision) => {
  try { clearTimeout(quitFallbackTimer); } catch {}
  if (decision === 'quit') {
    forceQuit = true;
    try { if (operatorWindow && !operatorWindow.isDestroyed()) operatorWindow.close(); } catch {}
  }
  // anything else (Cancel) → window stays open, timer already cleared.
});

autoUpdater.logger = electronLog;
autoUpdater.logger.transports.file.level = 'info';
autoUpdater.autoDownload = false;

// --- LAN remote: one place that knows how to (re)start the server ----------
// The command port is the only path from a phone into the renderer. Main
// forwards the message and returns "yes I forwarded it" — it never changes
// app state itself, so the desktop remains the single source of truth and the
// phone screen can only ever show what the desktop already decided.
const lanCommandPort = ({ cmd, payload }) => {
  if (!operatorWindow || operatorWindow.isDestroyed()) return false;
  operatorWindow.webContents.send('mobile-command', { cmd, payload, at: Date.now() });
  return true;
};

const startLan = async () => {
  let info = null;
  try {
    info = await lan.start({
      onCommand: lanCommandPort,
      onMessage: (ev) => {
        if (ev && ev.type === 'msg') {
          try {
            // Mute is a notification preference, not a delivery one: the
            // message is still stored and shown in the inbox.
            const prefs = getDevicePrefs(ev.message?.senderId) || {};
            if (!prefs.muted) {
              const n = new Notification({ title: `Message from ${ev.message?.senderName || 'Remote'}`, body: String(ev.message?.content || '').slice(0, 200), urgency: ev.message?.priority === 'urgent' ? 'critical' : 'normal' });
              n.on('click', () => { if (operatorWindow && !operatorWindow.isDestroyed()) { operatorWindow.restore(); operatorWindow.focus(); operatorWindow.webContents.send('mobile-message-open'); } });
              n.show();
            }
          } catch {}
        }
        if (!operatorWindow || operatorWindow.isDestroyed()) return;
        operatorWindow.webContents.send('mobile-message', ev);
      },
      onDeviceConnect: (d) => {
        if (!operatorWindow || operatorWindow.isDestroyed()) return;
        operatorWindow.webContents.send('mobile-device', { type: 'connect', ...d });
      },
      onDeviceDisconnect: (d) => {
        if (!operatorWindow || operatorWindow.isDestroyed()) return;
        operatorWindow.webContents.send('mobile-device', { type: 'disconnect', ...d });
      },
    });
  } catch (e) {
    electronLog.warn('[lan] start failed:', e.message);
    return null;
  }
  // The renderer may have pushed its snapshot before the server existed (or
  // while it was switched off) — ask for a fresh one so a phone that just
  // connected sees the current slide instead of waiting for the next cue.
  if (info && operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('mobile-refresh');
  }
  return info;
};

app.whenReady().then(() => {
  // Auto-grant localFontAccess (and everything else this local app needs).
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(true);
  });
  serveMediaProtocol();
  createWindow();

  // Wipe remote messages on every launch (conversations do not survive restarts).
  try { deleteAllMessages(); } catch {}
  // Also prune messages older than 3 hours while the app stays open.
  setInterval(() => { try { cleanupOldMessages(); } catch {} }, 15 * 60 * 1000);

  // Quiet storage hygiene, well after the window is interactive: unreferenced
  // legacy copies and orphaned thumbnails are app-owned bytes, safe to sweep.
  setTimeout(() => { try { reclaimMediaStorage(); } catch {} }, 20000);

  // Electron ships a default application menu whose Edit section binds Undo
  // to CmdOrCtrl+Z and Redo to Ctrl+Y — the exact keys the Song Editor now
  // owns for its own whole-song history. Native undo touches only the focused
  // textarea while ours rewinds the whole draft, so letting both fire would
  // undo in two different places at once (or one swallow the other). Rebuild
  // the menu from its own template with those two dropped: this Electron
  // build has no removeItem/clear that behaves, so mutation is out. Every
  // other accelerator — Cut/Copy/Paste, Reload, DevTools, Zoom, Fullscreen —
  // comes through untouched, and the renderer keeps Ctrl+Z to itself.
  try {
    const menu = Menu.getApplicationMenu();
    if (menu) {
      const drop = new Set(['CommandOrControl+Z', 'Control+Y', 'CommandOrControl+Shift+Z']);
      const toTemplate = (mi) => {
        if (mi.type === 'separator') return { type: 'separator' };
        // Zoom is owned by the window fit (see pinWindowZoom). A menu
        // accelerator that changes it fights setZoomFactor and briefly wins,
        // so the roles are dropped rather than remapped.
        if (mi.role === 'zoomIn' || mi.role === 'zoomOut' || mi.role === 'resetZoom') return null;
        if (mi.accelerator && drop.has(mi.accelerator)) return null;
        const t = mi.role ? { role: mi.role } : { label: mi.label };
        if (mi.accelerator) t.accelerator = mi.accelerator;
        if (mi.type && mi.type !== 'normal') t.type = mi.type;
        if (mi.submenu) t.submenu = mi.submenu.items.map(toTemplate).filter(Boolean);
        return t;
      };
      Menu.setApplicationMenu(Menu.buildFromTemplate(menu.items.map(toTemplate).filter(Boolean)));
    }
  } catch {
    // Better no menu at all than one that steals Ctrl+Z from the editor.
    try { Menu.setApplicationMenu(null); } catch { /* never block startup */ }
  }

  // Phones on the same WiFi talk to this. The command port is the ONLY way a
  // phone reaches the renderer — main forwards and never mutates app state
  // itself, so the desktop stays the single source of truth.
  startLan().then((i) => {
    if (!i) return;
    if (i.running) electronLog.info('[lan] ready —', i.controlUrl);
    else electronLog.warn('[lan] not running (port', i.port, 'unavailable)');
  }).catch(() => {});

  app.on('before-quit', () => { try { deleteAllMessages(); } catch {} });
  app.on('before-quit', () => { try { lan.stop(); } catch { /* noop */ } });
  // Kill a running DeckLink SDI mirror (child ffmpeg) with the app.
  app.on('before-quit', () => { try { decklinkStop(); } catch { /* noop */ } });
  // Total teardown on quit: every output window is explicitly destroyed FIRST
  // (prependListener jumps the queue ahead of the stops below), each marked
  // expected so crash-recovery never fires. Closing the app leaves every
  // display on its plain desktop — never a black fullscreen window, and never
  // a resurrected one migrating to the primary when a display is unplugged.
  app.prependListener('before-quit', () => {
    isQuitting = true;
    try { closeAllOutputs(); } catch { /* noop */ }
    try { if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; } monitorTarget = null; } catch { /* noop */ }
  });
  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch { /* noop */ }
    try { pptQuit(); } catch { /* noop */ }
    try { libreQuit(); } catch { /* noop */ }
  });

  // Plan 1 global layer hotkeys: F1 brings KogWorship lyrics over the sermon
  // slideshow on every lyrics output; F2 drops our windows to reveal
  // PowerPoint beneath. F-keys only — arrows/Space stay in-app (global ones
  // would hijack typing everywhere else on the machine).
  try {
    globalShortcut.register('F1', () => { try { setLyricsLayerEverywhere('kog'); } catch {} });
    globalShortcut.register('F2', () => { try { setLyricsLayerEverywhere('passthrough'); } catch {} });
  } catch (e) {
    electronLog.warn('[hotkeys] F1/F2 registration failed:', e && e.message);
  }

  // Record which path Chromium actually took. `gpu_compositing` / `video_decode`
  // reading "hardware" vs "software" is the difference between smooth and
  // stuttering on a low-end laptop, so make it visible in the log instead of a
  // mystery. Deferred because the GPU process answers asynchronously.
  setTimeout(() => {
    try {
      if (typeof app.getGPUFeatureStatus === 'function') {
        electronLog.info('[gpu] feature status', JSON.stringify(app.getGPUFeatureStatus()));
      }
    } catch (e) { /* diagnostics only — never block startup */ }
  }, 5000);

  screen.on('display-added', onDisplayTopologyChanged);
  screen.on('display-removed', onDisplayTopologyChanged);
  screen.on('display-metrics-changed', onDisplayTopologyChanged);
  setTimeout(() => autoUpdater.checkForUpdatesAndNotify(), 3000);
});

// --- OUTPUT DISPLAYS: list available physical displays/projectors ---
// EVERY attached screen is listed, external first. On Windows `internal` is
// usually undefined, so external count is "not explicitly built-in". The
// built-in panel stays in the list (last) as a failsafe: a single-laptop
// rig must still be able to put an output somewhere instead of falling back
// to a tiny preview window. The UI labels it, so an operator never mistakes
// it for the projector.
function getDisplayList() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays()
    .slice()
    .sort((a, b) => {
      const ai = a.internal === true ? 1 : 0;
      const bi = b.internal === true ? 1 : 0;
      if (ai !== bi) return ai - bi;
      const ap = a.id === primaryId ? 1 : 0;
      const bp = b.id === primaryId ? 1 : 0;
      if (ap !== bp) return ap - bp;
      return (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y);
    })
    .map((display, index) => {
      const internal = display.internal === true;
      return {
        id: display.id,
        // Hardware port handle on Windows (\\.\DISPLAY1, \\.\DISPLAY2, ...):
        // outputs bind to this, not to loose window coordinates.
        label: display.label || `${internal ? 'Built-in display' : 'Display'} ${index + 1}`,
        width: display.bounds.width,
        height: display.bounds.height,
        bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height },
        primary: display.id === primaryId,
        internal,
        scaleFactor: display.scaleFactor
      };
    });
}

// A display that has just been unplugged must never leave a stale window
// floating on the operator's desktop. Pick a replacement: another free
// EXTERNAL screen first, then (when allowed) the primary screen. Returns null
// when nothing is available, so the caller can close instead of stacking two
// walls on one screen.
function pickFreeDisplay(reserved, { allowPrimary = true } = {}) {
  const primaryId = screen.getPrimaryDisplay().id;
  const displays = screen.getAllDisplays().slice();
  const free = displays.filter((d) => !reserved || !reserved.has(String(d.id)));
  const external = free.find((d) => d.internal !== true && d.id !== primaryId)
    || free.find((d) => d.internal !== true);
  if (external) return external;
  if (!allowPrimary) return null;
  return free.find((d) => d.id === primaryId) || free[0] || null;
}

ipcMain.handle('list-displays', () => getDisplayList());

function notifyDisplaysChanged() {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('displays-changed', getDisplayList());
  }
}

// --- DISPLAY TOPOLOGY: keep every wall fitted, whatever happens ---
// Windows fires several events in a burst while a projector handshakes or a
// DPI change lands. Debounce, then (a) refresh the console's display list and
// (b) re-fit every running output to the screen it belongs to.
let displayTopologyTimer = null;
function onDisplayTopologyChanged() {
  if (displayTopologyTimer) clearTimeout(displayTopologyTimer);
  displayTopologyTimer = setTimeout(() => {
    displayTopologyTimer = null;
    notifyDisplaysChanged();
    try { reconcileOutputDisplays(); } catch (e) {
      electronLog.error('[output] display reconcile failed:', (e && e.message) || e);
    }
  }, 300);
}

// A display-bound pixel region lives in the DISPLAY'S pixel space: it may be
// SMALLER than the screen (a real LED sub-region) but must never EXCEED it.
// The renderer fills the window it is handed, so a window wider than its
// display gets cropped by the screen itself and the projection appears to be
// cut off at the sides — the geometry inside can be perfect and still look
// wrong, because the missing pixels are lost below us.
//
// Stale regions are the common case: a virtual / capture display (spacedesk,
// NDI, an LED processor) renegotiates its resolution every time its client
// reconnects, while the stored region keeps the size it was captured at.
// Clamping at create AND refit keeps the window on screen through any of
// those changes. Region x/y stay relative to the display origin; only the
// overflow is trimmed. Returns display-absolute bounds.
function regionInDisplay(base, vp) {
  const wantW = Math.max(64, Math.round(Number(vp.w) || base.width));
  const wantH = Math.max(64, Math.round(Number(vp.h) || base.height));
  const w = Math.min(wantW, base.width);
  const h = Math.min(wantH, base.height);
  const offX = Math.round(Number(vp.x) || 0);
  const offY = Math.round(Number(vp.y) || 0);
  const x = base.x + Math.max(0, Math.min(offX, base.width - w));
  const y = base.y + Math.max(0, Math.min(offY, base.height - h));
  return {
    x, y, w, h,
    clamped: w !== wantW || h !== wantH || x !== base.x + offX || y !== base.y + offY,
    want: `${wantW}x${wantH}@${offX},${offY}`,
  };
}

// Snap ONE output window back onto its display's real bounds. Native outputs
// take the whole screen; windowed outputs (pixel preset / LED region) keep
// their exact size but re-center within that screen. Never resizes a preview
// window the operator has placed on the desktop.
function refitOutputWindow(id, entry) {
  const win = entry && entry.win;
  if (!win || win.isDestroyed()) return;
  const def = entry.def || {};
  const target = (def.displayId == null || def.displayId === '' || def.displayId === 'preview')
    ? null
    : screen.getAllDisplays().find((d) => String(d.id) === String(def.displayId));
  const base = target ? target.bounds : screen.getPrimaryDisplay().bounds;

  if (!entry.windowed) {
    try { win.setBounds({ x: base.x, y: base.y, width: base.width, height: base.height }, false); } catch {}
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
    try { win.moveTop(); } catch {}
    return;
  }

  // No bound display: a dev preview is an ordinary window, leave it where the
  // operator put it.
  if (!target) return;

  const preset = resolutionPreset(def.resolution);
  const vp = def.viewport && def.viewport.enabled ? def.viewport : null;
  let w; let h; let x; let y;
  if (vp) {
    const fit = regionInDisplay(base, vp);
    w = fit.w; h = fit.h; x = fit.x; y = fit.y;
    if (fit.clamped) {
      electronLog.warn(`[output] ${id} pixel region ${fit.want} no longer fits display ${base.width}x${base.height} - clamped to ${w}x${h}`);
    }
  } else if (preset) {
    w = preset[0];
    h = preset[1];
    x = base.x + Math.round((base.width - w) / 2);
    y = base.y + Math.round((base.height - h) / 2);
  } else {
    return;
  }
  try { win.setBounds({ x, y, width: w, height: h }, false); } catch {}
  try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}

  // The black underlay has to grow/shrink with the display too, otherwise a
  // resolution change would expose the desktop around the picture.
  const b = outputBackdrops.get(id);
  if (b && !b.isDestroyed()) {
    try { b.setBounds({ x: base.x, y: base.y, width: base.width, height: base.height }, false); } catch {}
  }
}

// Reconcile every running output with the displays that exist RIGHT NOW.
// - still attached: re-fit (resolution / DPI / rotation changed)
// - unplugged: move to a free external screen automatically; if there is
//   none, close the window and tell the console (no black slab left on the
//   operator's desktop, no stale "live" state)
function reconcileOutputDisplays() {
  if (isQuitting) return;
  const displays = screen.getAllDisplays();
  const isAttached = (id) => displays.some((d) => String(d.id) === String(id));

  for (const [id, entry] of [...outputWindows.entries()]) {
    if (!entry || !entry.win || entry.win.isDestroyed()) continue;
    const def = entry.def || {};
    if (def.displayId == null || def.displayId === '' || def.displayId === 'preview') {
      refitOutputWindow(id, entry);
      continue;
    }
    if (isAttached(def.displayId)) {
      refitOutputWindow(id, entry);
      continue;
    }

    // The assigned screen is gone. Reserve what other outputs still own so
    // two walls never land on the same screen.
    const reserved = new Set();
    for (const [otherId, other] of outputWindows) {
      if (otherId === id) continue;
      const od = other && other.def && other.def.displayId;
      if (od != null && od !== '' && od !== 'preview') reserved.add(String(od));
    }
    const replacement = pickFreeDisplay(reserved, { allowPrimary: false });
    if (replacement) {
      const actual = replacement.id;
      entry.def = { ...def, displayId: actual };
      entry.displayId = actual;
      entry.cfg = JSON.stringify(entry.def);
      // Keep the cached sync definition + the console's layout in agreement,
      // otherwise the next outputs-sync would try the dead id again.
      const cached = lastSyncedOutputs.find((o) => o && o.id === id);
      if (cached) cached.displayId = actual;
      if (operatorWindow && !operatorWindow.isDestroyed()) {
        try {
          operatorWindow.webContents.send('output-display-reassigned', {
            id,
            displayId: actual,
            label: replacement.label || `Display ${actual}`
          });
        } catch {}
      }
      electronLog.warn(`[output] ${id} re-bound to ${replacement.label || actual} (display ${def.displayId} removed)`);
      refitOutputWindow(id, entry);
    } else {
      electronLog.warn(`[output] ${id} closed - display ${def.displayId} removed and no free screen is left`);
      closeOutputWindow(id);
      if (operatorWindow && !operatorWindow.isDestroyed()) {
        try { operatorWindow.webContents.send('output-closed', id); } catch {}
      }
    }
  }
}

// --- OUTPUT WINDOW REGISTRY ---
// Every configured output owns one window, keyed by a stable id.
// displayId = number -> physical display, 'preview' -> dev preview window, null -> closed.

function outputRoute(output) {
  const role = encodeURIComponent(output.role || 'lyrics');
  return `#/output/${encodeURIComponent(output.id)}?role=${role}`;
}

function resolutionPreset(res) {
  const map = {
    '3840x2160': [3840, 2160],
    '2560x1440': [2560, 1440],
    '1920x1200': [1920, 1200],
    '1920x1080': [1920, 1080],
    '1600x1200': [1600, 1200],
    '1600x900': [1600, 900],
    '1440x900': [1440, 900],
    '1400x1050': [1400, 1050],
    '1366x768': [1366, 768],
    '1280x1024': [1280, 1024],
    '1280x800': [1280, 800],
    '1280x768': [1280, 768],
    '1280x720': [1280, 720],
    '1024x768': [1024, 768],
    '800x450': [800, 450],
    '3840x1080': [3840, 1080],
    '2560x1080': [2560, 1080],
    '2560x720': [2560, 720],
    '3440x1440': [3440, 1440]
  };
  return (res && map[res]) ? map[res] : null;
}

// A black full-screen underlay for an output whose window is smaller than its
// display (pixel preset or custom LED-wall region). Without it, sizing the
// output to the requested resolution would expose the Windows desktop around
// the projection — the exact problem fullscreen-only outputs were avoiding.
// With it, the output window really is 1280x720 / 1920x1080 / whatever was
// picked (so window capture and capture cards see that resolution), while the
// audience still sees an edge-to-edge black wall.
function closeOutputBackdrop(id) {
  const b = outputBackdrops.get(id);
  outputBackdrops.delete(id);
  if (b && !b.isDestroyed()) {
    try { b.destroy(); } catch { /* already gone */ }
  }
}

function createOutputBackdrop(id, target) {
  closeOutputBackdrop(id);
  if (!target) return null;
  let b;
  try {
    b = new BrowserWindow({
      x: target.bounds.x,
      y: target.bounds.y,
      width: target.bounds.width,
      height: target.bounds.height,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreen: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      hasShadow: false,
      alwaysOnTop: true,
      backgroundColor: '#000000',
      title: `KOG BACKDROP ${id}`,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    });
    // Constructors are clamped to the work area (the taskbar strip is left
    // out), so set the exact display rectangle afterwards. This keeps the
    // underlay edge-to-edge, including behind the taskbar.
    try {
      b.setBounds({ x: target.bounds.x, y: target.bounds.y, width: target.bounds.width, height: target.bounds.height }, false);
    } catch { /* noop */ }
    b.setAlwaysOnTop(true, 'floating');
    b.loadURL('data:text/html;charset=utf-8,<html><head><style>html,body{margin:0;height:100%;background:%23000;overflow:hidden}</style></head><body></body></html>');
    b.once('ready-to-show', () => {
      if (b.isDestroyed()) return;
      try { b.showInactive(); } catch {}
      try { b.setAlwaysOnTop(true, 'floating'); } catch {}
    });
    b.on('closed', () => {
      if (outputBackdrops.get(id) === b) outputBackdrops.delete(id);
    });
    outputBackdrops.set(id, b);
  } catch {
    return null;
  }
  return b;
}

function setOutputBackdropOpacity(id, opacity) {
  const b = outputBackdrops.get(id);
  if (!b || b.isDestroyed()) return;
  try { b.setOpacity(opacity); } catch { /* noop */ }
  // Opaque underlay: swallow clicks so the operator cannot hit console
  // controls hidden behind the black. Passthrough: let the slideshow beneath
  // receive them.
  try { b.setIgnoreMouseEvents(opacity < 0.5); } catch { /* noop */ }
}

function outputTitle(output) {
  // Stable, exact window title: gdigrab (`title=`) grabs the live window for
  // the DeckLink SDI bridge, and get-output-status reports it to the console.
  return `KOG OUT ${output.id} — ${output.name || 'Output'}`;
}

function createOutputWindow(output) {
  const requestedId = output.displayId;
  // Display ids round-trip through JSON/select values; compare as strings so a
  // layout saved with "123" still finds the physical display 123.
  const previewRequested = requestedId === 'preview' || requestedId == null || requestedId === '';
  let target = previewRequested
    ? null
    : screen.getAllDisplays().find((d) => String(d.id) === String(requestedId));
  // FAILSAFE: the assigned display is not attached (unplugged before start,
  // layout restored on another machine, dock not ready yet). Snap to a real
  // screen instead of leaving the window at a dead coordinate, and tell the
  // console so its layout reflects reality.
  if (!previewRequested && !target) {
    const reserved = new Set(
      [...outputWindows.entries()]
        .filter(([id]) => id !== output.id)
        .map(([, entry]) => entry && entry.def && entry.def.displayId)
        .filter((d) => d != null && d !== '' && d !== 'preview')
        .map(String)
    );
    target = pickFreeDisplay(reserved);
    if (target) {
      output = { ...output, displayId: target.id };
      const cached = lastSyncedOutputs.find((o) => o && o.id === output.id);
      if (cached) cached.displayId = target.id;
      electronLog.warn(`[output] ${output.id} display ${requestedId} is unavailable - using ${target.label || target.id}`);
      if (operatorWindow && !operatorWindow.isDestroyed()) {
        try {
          operatorWindow.webContents.send('output-display-reassigned', {
            id: output.id,
            displayId: target.id,
            label: target.label || `Display ${target.id}`
          });
        } catch {}
      }
    }
  }
  const startUrl = getAppStartUrl();
  const preset = resolutionPreset(output.resolution);
  const vp = output.viewport && output.viewport.enabled ? output.viewport : null;
  // An explicit "Preview window (dev)" is always a real OS window, even on
  // Native — the label would be a lie otherwise. A bound display is the only
  // case where Native means a fullscreen surface.
  const previewOnly = output.displayId === 'preview';
  // The WINDOW itself carries the requested pixel size whenever the operator
  // picked a preset, a custom LED-wall region, or the dev preview. 'Native' on
  // a bound display stays edge-to-edge.
  const windowedSurface = !!(vp || preset || previewOnly);
  // Focus rule: an output covering the operator's own screen must hold the
  // keyboard (Esc exit). An output on its own display must NEVER take focus
  // or the mouse cursor away from the console mid-service — focusable:false
  // makes it inert to activation while still painting above everything.
  const onPrimary = !target || target.id === screen.getPrimaryDisplay().id;
  const base = target ? target.bounds : screen.getPrimaryDisplay().bounds;

  // A sized window gets a black underlay so the desktop never shows around it.
  // Created BEFORE the output window so the output is above it in z-order.
  if (target && windowedSurface) createOutputBackdrop(output.id, target);
  else closeOutputBackdrop(output.id);

  let win;
  if (vp) {
    const vx = Math.round(Number(vp.x) || 0);
    const vy = Math.round(Number(vp.y) || 0);
    const vw = Math.max(64, Math.round(Number(vp.w) || base.width));
    const vh = Math.max(64, Math.round(Number(vp.h) || base.height));
    // Bound display: X/Y are relative to the display's origin, exactly like
    // an LED processor's pixel region — and the region is CLAMPED into that
    // display (regionInDisplay). The renderer fills whatever window it gets,
    // so a region wider than the screen it landed on would be cropped by the
    // display itself and the projection would look hard-cut at the sides,
    // no matter how correct the layout math is. Virtual displays renegotiate
    // their resolution on every client reconnect; the stored region does not.
    // Dev preview: centered on the screen; X/Y nudge it from that center
    // (0,0 = centered).
    let wx; let wy; let ww = vw; let wh = vh;
    if (target) {
      const fit = regionInDisplay(base, vp);
      wx = fit.x; wy = fit.y; ww = fit.w; wh = fit.h;
      if (fit.clamped) {
        electronLog.warn(`[output] ${output.id} pixel region ${fit.want} exceeds display ${base.width}x${base.height} - clamped to ${ww}x${wh}`);
      }
    } else {
      wx = base.x + Math.round((base.width - vw) / 2) + vx;
      wy = base.y + Math.round((base.height - vh) / 2) + vy;
    }
    win = new BrowserWindow({
      x: wx,
      y: wy,
      width: ww,
      height: wh,
      frame: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      minimizable: false,
      fullscreen: false,
      // Black native surface: on restore/minimize the compositor can show a
      // frame before the renderer paints — default white would flash.
      backgroundColor: '#000000',
      title: outputTitle(output),
      focusable: onPrimary,
      webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
    });
    // The constructor clamps to the work area; a pixel region may deliberately
    // sit outside it (taskbar, multi-display wall) and must keep its exact
    // size. It is already clamped into the bound display above, so re-applying
    // can never push anything off-screen.
    try { win.setBounds({ x: wx, y: wy, width: ww, height: wh }, false); } catch {}
  } else if (preset || previewOnly) {
    // Exact pixel resolution for a preset; a no-preset dev preview fills the
    // work area (a real window, not a fullscreen surface). A dev preview is
    // capped to the screen it opens on (a 4K preset on a laptop must stay
    // reachable), but a display-bound output gets the true requested size even
    // when that display is smaller — a capture card / LED processor is the
    // target there, not the desktop.
    const room = target ? null : screen.getPrimaryDisplay().workArea;
    const wantW = preset ? preset[0] : (room ? room.width : base.width);
    const wantH = preset ? preset[1] : (room ? room.height : base.height);
    const w = room ? Math.max(320, Math.min(wantW, room.width)) : wantW;
    const h = room ? Math.max(180, Math.min(wantH, room.height)) : wantH;
    const wx = target ? base.x + Math.round((base.width - w) / 2) : (room ? room.x + Math.round((room.width - w) / 2) : base.x);
    const wy = target ? base.y + Math.round((base.height - h) / 2) : (room ? room.y + Math.round((room.height - h) / 2) : base.y);
    win = new BrowserWindow({
      width: w,
      height: h,
      x: wx,
      y: wy,
      frame: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      minimizable: false,
      autoHideMenuBar: true,
      fullscreen: false,
      backgroundColor: '#000000',
      title: outputTitle(output),
      focusable: onPrimary,
      webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
    });
    // The constructor clamps to the work area (and a 4K preset is larger than
    // a 1080p panel); set the exact requested resolution afterwards so the
    // actual output window — and any window capture — is what was selected.
    try { win.setBounds({ x: wx, y: wy, width: w, height: h }, false); } catch {}
  } else {
    // Native / Fill on a bound display: an edge-to-edge surface covering the
    // display's ENTIRE bounds. This is a frameless, always-on-top window
    // rather than OS fullscreen: it lands on exactly the display we measured
    // (no fullscreen-on-the-wrong-monitor bugs, no taskbar strip), and it can
    // be re-fitted instantly when Windows changes resolution / DPI / rotation
    // or a monitor is hot-plugged — without a fullscreen transition flicker.
    // Without a bound display (a desktop preview) it opens inside the work
    // area as a normal, reachable window.
    const primary = target || screen.getPrimaryDisplay();
    const room = target ? null : screen.getPrimaryDisplay().workArea;
    const wantW = room ? room.width : primary.bounds.width;
    const wantH = room ? room.height : primary.bounds.height;
    const wx = target ? primary.bounds.x : room.x;
    const wy = target ? primary.bounds.y : room.y;
    win = new BrowserWindow({
      x: wx,
      y: wy,
      width: wantW,
      height: wantH,
      fullscreen: false,
      fullscreenable: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      minimizable: false,
      movable: false,
      autoHideMenuBar: true,
      // Black native surface: on restore/minimize the compositor can show a
      // frame before the renderer paints — default white would flash.
      backgroundColor: '#000000',
      title: outputTitle(output),
      focusable: onPrimary,
      webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
    });
    // Constructor clamps to the work area; force the exact rectangle (the
    // taskbar area is part of a projector / LED wall too).
    try { win.setBounds({ x: wx, y: wy, width: wantW, height: wantH }, false); } catch {}
  }

  // A projection window must never open an inspector over the wall.
  lockDevToolsShortcuts(win);

  // Sized outputs are created on top of their black underlay; the higher
  // level also keeps a smaller picture above the taskbar/desktop.
  try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
  try { win.moveTop(); } catch {}

  outputWindows.set(output.id, {
    win,
    role: output.role || 'lyrics',
    displayId: target ? target.id : (output.displayId ?? null),
    name: output.name || 'Output',
    resolution: windowedSurface ? (output.resolution || 'native') : 'native',
    // How the window was built: a WINDOWED output is rebuilt when its
    // resolution / viewport changes; a fullscreen one keeps its bounds and
    // just re-composes the view (live cfg push below).
    windowed: windowedSurface,
    title: outputTitle(output),
    viewport: JSON.stringify(output.viewport || null),
    // Hash of the whole config: sync pushes `output-config` (rotation /
    // edge-blend / rename) live without recreating the window.
    cfg: JSON.stringify(output),
    // Projection layer: 'kog' (our window on top) or 'passthrough' (window
    // minimized so whatever runs beneath — e.g. a PowerPoint slideshow —
    // shows). Runtime-only, never persisted; always rebuilt on top.
    layer: 'kog',
    // Full definition for crash recovery: a dead window is rebuilt from this
    // (did-finish-load re-sends aspect/config, pullLiveState restores the
    // live slide), so recreation needs no console round-trip.
    def: { ...output },
    expectClose: false,
  });

  // ESC is the way out of an output that is covering the OPERATOR'S OWN
  // screen — which is exactly what happens when no monitor was available to
  // assign (`preview`), or the assigned one has gone missing, so the window
  // fell back to the primary display. When the output lands on its own
  // separate display the handler is never installed: a stray Esc at the
  // console must not take a live projection off the wall mid-service.
  // (`onPrimary` is decided up in createOutputWindow — before the window is
  // built — so it also controls focusable.)

  // The page's <title> would otherwise replace the BrowserWindow title, and
  // gdigrab grabs this window by exact title for the DeckLink SDI bridge —
  // so swallow page title updates and pin ours instead.
  win.on('page-title-updated', (event) => event.preventDefault());

  win.loadURL(`${startUrl}${outputRoute(output)}`);
  win.webContents.on('did-finish-load', () => {
    if (!win || win.isDestroyed()) return;
    // A rebuild can replace this window while the old page is still loading.
    // Its late load must not push config into a window that is already gone.
    const current = outputWindows.get(output.id);
    if (!current || current.win !== win) return;
    // Read the CURRENT definition, not the one captured when the window was
    // created: the operator may have changed resolution / aspect / rotation
    // while the page was loading, and `output-config` was sent before the
    // renderer had a listener. Re-sending the creation-time copy here used to
    // overwrite those newer settings, so the change looked like it did nothing.
    const liveDef = current.def || output;
    const liveWindowed = current.windowed;
    // A window that loads and stays up is healthy — a crash hours ago must
    // not count toward a future crash loop.
    outputCrashCount.delete(output.id);
    win.setTitle(outputTitle(liveDef));
    win.webContents.send('update-output-aspect', /^\d+(?:\.\d+)?\s*:\s*\d+(?:\.\d+)?$/.test(String(liveDef.aspect || '')) ? liveDef.aspect : '16:9');
    // Rotation / custom viewport / edge-blend settings for THIS window.
    // A windowed surface IS the composed area: send it without the viewport
    // so the region is not applied a second time inside the small window.
    win.webContents.send('output-config', liveWindowed ? { ...liveDef, viewport: null } : liveDef);
    // A frameless output sitting over the console (fullscreen OR a sized
    // window with its black underlay) has to hold the keyboard, otherwise Esc
    // arrives at the operator window underneath and the exit below never fires.
    if (onPrimary) win.focus();
  });
  if (onPrimary) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape') return;
      event.preventDefault();
      closeOutputWindow(output.id);
      if (operatorWindow && !operatorWindow.isDestroyed()) {
        // Tell the console the output is gone, so its toggle reads as off
        // and the next sync cannot reopen what Esc just closed.
        operatorWindow.webContents.send('output-closed', output.id);
        if (operatorWindow.isMinimized()) operatorWindow.restore();
        operatorWindow.focus();
      }
    });
  }
  win.on('closed', () => {
    const cur = outputWindows.get(output.id);
    // Recreation guard: the entry may already belong to a rebuilt window
    // (crash path below destroys the dead one after registering its
    // replacement) — only act when this IS the registered window.
    if (cur?.win !== win) return;
    const wasExpected = !!cur.expectClose;
    const def = cur.def;
    outputWindows.delete(output.id);
    if (!wasExpected && def && !isQuitting) {
      // Window died without anyone asking (external kill, display teardown):
      // same recovery as a renderer crash.
      recoverOutputWindow(output.id, def, 'closed-unexpectedly');
    }
  });

  // Crash recovery: a dead renderer must never take the projection (or the
  // main process) down with it. Rebuild the window from the stored def;
  // did-finish-load re-pushes aspect/config and get-live-state restores the
  // live slide, so the wall comes back on its own mid-service. Crash loops
  // (poisoned GPU, broken driver) stop after 3 rapid rebuilds and report to
  // the console instead of thrashing forever.
  win.webContents.on('render-process-gone', (_event, details) => {
    const cur = outputWindows.get(output.id);
    if (!cur || cur.win !== win) return;
    electronLog.error(`[output] renderer gone (${(details && details.reason) || 'unknown'}) on ${cur.title} — rebuilding`);
    outputWindows.delete(output.id);
    try { if (!win.isDestroyed()) { cur.expectClose = true; win.destroy(); } } catch {}
    recoverOutputWindow(output.id, cur.def || { ...output }, 'renderer-crash');
  });
  win.on('unresponsive', () => {
    const cur = outputWindows.get(output.id);
    if (!cur || cur.win !== win || win.isDestroyed()) return;
    // Hung renderer (usually a wedged decoder): a reload re-pulls the live
    // slide via get-live-state. No state is lost — outputs hold no local state.
    // Debounced: a still-wedged page re-fires unresponsive, and each reload of
    // a hopeless page is a visible black flash, so back off after the first.
    const now = Date.now();
    if (cur.lastReload && now - cur.lastReload < 10000) return;
    cur.lastReload = now;
    electronLog.warn(`[output] ${cur.title} unresponsive — reloading`);
    try { win.reload(); } catch {}
  });
}

function closeOutputWindow(id) {
  const entry = outputWindows.get(id);
  if (entry) entry.expectClose = true;
  if (entry?.win && !entry.win.isDestroyed()) entry.win.close();
  closeOutputBackdrop(id);
  outputWindows.delete(id);
  // The owner may have been this window: hand the sound to the next wall in
  // line by re-stamping the live countdown payloads. Plain slides are left
  // alone (they carry no audio, so a re-send would only cost a repaint).
  if ((lastLiveSlide && lastLiveSlide.timer) || (lastLiveStage && lastLiveStage.current && lastLiveStage.current.timer)) {
    broadcastLiveSlide();
    broadcastLiveStage();
  }
}

// Crash-loop breaker state for recoverOutputWindow below.
const outputCrashCount = new Map();

function recoverOutputWindow(id, def, reason) {
  // Quit in progress (or already done): teardown must be total — no windows,
  // no caches, no resurrected projections. Just drop the entry and go away.
  if (isQuitting) {
    closeOutputBackdrop(id);
    outputWindows.delete(id);
    return;
  }
  // A sync may already have recreated this id (display unplug fires
  // closed + displays-changed together): never stack two fullscreen windows.
  if (outputWindows.has(id)) return;
  const n = (outputCrashCount.get(id) || 0) + 1;
  outputCrashCount.set(id, n);
  setTimeout(() => { if ((outputCrashCount.get(id) || 0) === n) outputCrashCount.delete(id); }, 30000);
  if (n > 3) {
    electronLog.error(`[output] KOG OUT ${id} crashed ${n}x in 30s — NOT rebuilding (needs operator eyes)`);
    outputCrashCount.delete(id);
    // No output will come back, so do not leave the black underlay covering
    // the desktop/LED processor.
    closeOutputBackdrop(id);
    if (operatorWindow && !operatorWindow.isDestroyed()) {
      try { operatorWindow.webContents.send('output-failed', { id, reason }); } catch {}
    }
    return;
  }
  electronLog.warn(`[output] rebuilding KOG OUT ${id} after ${reason} (attempt ${n})`);
  try {
    createOutputWindow({ ...def, enabled: true });
  } catch (err) {
    electronLog.error(`[output] rebuild of KOG OUT ${id} failed:`, err && err.message);
    // Nothing will paint, so do not leave a black underlay covering the wall.
    closeOutputBackdrop(id);
    return;
  }
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    try { operatorWindow.webContents.send('output-recovered', { id, reason, attempt: n }); } catch {}
  }
}

function closeAllOutputs() {
  for (const id of [...outputWindows.keys()]) closeOutputWindow(id);
  // Safety: a crash path may have left an underlay with no registered window.
  for (const id of [...outputBackdrops.keys()]) closeOutputBackdrop(id);
}

// --- PROJECTION LAYERS (Plan 1: no ALT+TAB) ---
// 'kog' — our output window opaque, pinned above everything: live
// lyrics/scripture cover whatever runs beneath.
// 'passthrough' — our window faded to fully transparent AND click-through,
// so the fullscreen PowerPoint slideshow beneath shows and receives the
// mouse. The window itself is NEVER minimized, restored, shown or hidden by
// a layer switch — mapping/unmapping the surface is exactly what flashed
// (white on restore, black on minimize), so the surface now stays mapped
// for the life of the window and only the opacity moves.
// Window is never closed for a layer switch: no reload, no asset re-fetch.
//
// Both directions crossfade (~300ms eased). Timer per output so a flip
// mid-fade restarts cleanly instead of stacking intervals.
const layerFadeTimers = new Map();
function animateOutputOpacity(id, win, to, ms, done) {
  const prev = layerFadeTimers.get(id);
  if (prev) { try { clearInterval(prev); } catch {} }
  const from = to === 1 ? 0 : 1;
  try { win.setOpacity(from); } catch {}
  const steps = Math.max(1, Math.round(ms / 16));
  let i = 0;
  const timer = setInterval(() => {
    i += 1;
    const t = Math.min(1, i / steps);
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    try {
      if (win.isDestroyed()) { clearInterval(timer); layerFadeTimers.delete(id); if (done) done(false); return; }
      win.setOpacity(from + (to - from) * e);
    } catch {
      clearInterval(timer);
      layerFadeTimers.delete(id);
      if (done) done(false);
      return;
    }
    if (t >= 1) {
      clearInterval(timer);
      layerFadeTimers.delete(id);
      if (done) done(true);
    }
  }, 16);
  layerFadeTimers.set(id, timer);
}

function setOutputLayer(id, layer, silent, instant) {
  const entry = outputWindows.get(id);
  if (!entry) return { ok: false, error: 'Output is not running.' };
  const next = layer === 'passthrough' ? 'passthrough' : 'kog';
  entry.layer = next;
  const win = entry.win;
  // An output covering the operator's own screen needs keyboard focus for
  // Esc-exit; a projector output must never steal it (moveTop orders without
  // focusing, so typing in the console is never interrupted by a layer flip).
  let onPrimary = true;
  try {
    const target = (screen.getAllDisplays() || []).find((d) => String(d.id) === String(entry.displayId));
    onPrimary = !target || target.id === screen.getPrimaryDisplay().id;
  } catch {}
  try {
    if (!win || win.isDestroyed()) return { ok: false, error: 'Output window is gone.' };
    if (next === 'passthrough') {
      // The output window fades to transparent; the black underlay must go
      // too, otherwise it hides the PowerPoint slideshow the layer exists to
      // reveal.
      setOutputBackdropOpacity(id, 0);
      const release = () => {
        const cur = outputWindows.get(id);
        if (!cur || cur.win !== win || win.isDestroyed()) return;
        // Fully transparent AND click-through: PowerPoint beneath shows and
        // takes the mouse. alwaysOnTop stays — reasserting on return is what
        // guarantees we come back ABOVE the slideshow.
        try { win.setIgnoreMouseEvents(true, { forward: true }); } catch {}
        if (onPrimary) {
          try {
            if (operatorWindow && !operatorWindow.isDestroyed() && !operatorWindow.isMinimized()) operatorWindow.focus();
          } catch {}
        }
      };
      if (instant) {
        try { win.setOpacity(0); } catch {}
        release();
      } else {
        animateOutputOpacity(id, win, 0, 300, release);
      }
    } else {
      // Mute first (idempotent if already opaque), order above the slideshow
      // without stealing focus, clicks back on, then fade in.
      setOutputBackdropOpacity(id, 1);
      try { win.setBackgroundColor('#000000'); } catch {}
      if (!instant) { try { win.setOpacity(0); } catch {} }
      try { win.moveTop(); } catch {}
      try { win.setIgnoreMouseEvents(false); } catch {}
      try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
      if (onPrimary) { try { win.focus(); } catch {} }
      if (!instant) animateOutputOpacity(id, win, 1, 350);
      else { try { win.setOpacity(1); } catch {} }
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  if (!silent && operatorWindow && !operatorWindow.isDestroyed()) {
    try { operatorWindow.webContents.send('output-layer', { id, layer: next }); } catch {}
  }
  return { ok: true, id, layer: next };
}

function setLyricsLayerEverywhere(layer) {
  const out = [];
  for (const [id, entry] of outputWindows.entries()) {
    if (entry.role === 'lyrics') out.push({ id, ...setOutputLayer(id, layer) });
  }
  return out;
}

ipcMain.on('output-set-layer', (event, payload) => {
  if (!payload) return;
  if (payload.all === true && (payload.layer === 'kog' || payload.layer === 'passthrough')) {
    setLyricsLayerEverywhere(payload.layer);
    return;
  }
  if (payload.id) setOutputLayer(payload.id, payload.layer);
});

// --- POWERPOINT SERMON BRIDGE (COM via PowerShell, no native modules) ---
// Target display = the first running lyrics output's display (the projector);
// falls back to the primary display. Bounds travel with the open call so the
// slideshow lands fullscreen on the wall behind our output window.
function sermonTargetBounds() {
  const displays = screen.getAllDisplays();
  for (const entry of outputWindows.values()) {
    if (entry.role !== 'lyrics' || !entry.win || entry.win.isDestroyed()) continue;
    const d = displays.find((x) => String(x.id) === String(entry.displayId));
    const b = d ? d.bounds : screen.getPrimaryDisplay().bounds;
    return { x: b.x, y: b.y, w: b.width, h: b.height, label: d ? (d.label || `${b.width}×${b.height}`) : 'Primary' };
  }
  const p = screen.getPrimaryDisplay().bounds;
  return { x: p.x, y: p.y, w: p.width, h: p.height, label: 'Primary (no lyrics output running)' };
}

// --- PRESENTATION ENGINES (COM vs LibreOffice) -------------------------------
// The sermon tab shows through one of two engines, picked at load:
//   com   — Microsoft PowerPoint or WPS Presentation over COM (animations,
//           live COM thumbnails, GotoSlide). Preferred when available.
//   libre — LibreOffice Impress (pre-rendered PNG filmstrip + --show
//           slideshow driven by keystrokes). Used when no COM office exists.
// The renderer never branches on this: every handler below answers the same
// shape plus `provider` ('powerpoint' | 'wps' | 'libreoffice').
let sermonEngine = null; // null | { kind: 'com' } | { kind: 'libre' }

// What the Presentation tab can open: PowerPoint, WPS (.dps) and
// LibreOffice (.odp/.otp) natives included. COM is still tried first for
// every format (PowerPoint/WPS both open .odp with fidelity loss).
const SERMON_DIALOG_FILTERS = [{ name: 'Presentation', extensions: PRESENTATION_EXTENSIONS }];

ipcMain.handle('office-providers', async () => {
  try {
    const det = await detectOfficeProviders();
    return { ok: true, ...det };
  } catch (e) {
    return { ok: false, powerpoint: false, wps: false, libreoffice: false };
  }
});

ipcMain.handle('ppt-load', async (event, filePath) => {
  try {
    let file = filePath;
    if (!file) {
      const win = (operatorWindow && !operatorWindow.isDestroyed()) ? operatorWindow : undefined;
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: 'Open sermon presentation',
        filters: SERMON_DIALOG_FILTERS,
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return { ok: false, canceled: true };
      file = filePaths[0];
    }
    const bounds = sermonTargetBounds();
    // COM first (PowerPoint, else WPS): full fidelity + live thumbnails.
    const res = await pptOpen(file, bounds);
    if (res && res.ok) {
      sermonEngine = { kind: 'com' };
      return { ...res, file, displayLabel: bounds.label };
    }
    // No COM slideshow app at all: fall through to LibreOffice Impress.
    if (res && res.noComApp) {
      const lr = await libreOpen(file, bounds);
      if (lr && lr.ok) {
        sermonEngine = { kind: 'libre' };
        return { ...lr, file, displayLabel: bounds.label };
      }
      // Neither engine worked. When nothing is installed, say so plainly
      // with the three options instead of a COM-branded error.
      let det = null;
      try { det = await detectOfficeProviders(); } catch {}
      if (!det || (!det.powerpoint && !det.wps && !det.libreoffice)) {
        return { ok: false, error: 'No compatible slideshow app found.\n\nInstall any one of these (all open .pptx files):\n• Microsoft PowerPoint\n• WPS Presentation (free)\n• LibreOffice Impress (free)\n\nThen open the file again.' };
      }
      return lr && !lr.ok ? lr : { ok: false, error: 'Could not open the presentation.' };
    }
    return res;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipcMain.handle('ppt-next', async () => (sermonEngine && sermonEngine.kind === 'libre' ? libreNext() : pptNext()));
ipcMain.handle('ppt-prev', async () => (sermonEngine && sermonEngine.kind === 'libre' ? librePrev() : pptPrev()));
ipcMain.handle('ppt-goto', async (event, index) => (sermonEngine && sermonEngine.kind === 'libre' ? libreGoto(index) : pptGoto(index)));
ipcMain.handle('ppt-state', async () => (sermonEngine && sermonEngine.kind === 'libre' ? libreState() : pptState()));
ipcMain.handle('ppt-close', async () => {
  const kind = sermonEngine && sermonEngine.kind;
  sermonEngine = null;
  return kind === 'libre' ? libreClose() : pptClose();
});
// Operator slide thumbnails: export one slide as PNG, hand the bytes back as
// a data URL, delete the temp file. Stateless per call — the renderer caches
// by slide index and clears on load/close.
ipcMain.handle('ppt-shot', async (event, index) => {
  try {
    // LibreOffice engine: slides were pre-rendered to PNG at load — serve
    // the cached file, no round-trip, no hang risk.
    if (sermonEngine && sermonEngine.kind === 'libre') {
      const n = Math.max(1, Math.round(Number(index) || 1));
      const src = libreShotFile(n);
      if (!src || !fs.existsSync(src)) return { ok: false, error: 'Slide image unavailable.' };
      let buf = null;
      try { buf = fs.readFileSync(src); } catch {}
      if (!buf || !buf.length) return { ok: false, error: 'Empty slide export.' };
      let totalSlides = 0;
      try { totalSlides = (await libreState()).totalSlides || 0; } catch {}
      return { ok: true, index: n, totalSlides, dataUrl: `data:image/png;base64,${buf.toString('base64')}` };
    }
    const dir = path.join(os.tmpdir(), 'kog-ppt-shots');
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const n = Math.max(1, Math.round(Number(index) || 1));
    const file = path.join(dir, `shot-${Date.now().toString(36)}-${n}.png`);
    const r = await pptShot(n, file, 640, 360);
    if (!r || !r.ok) {
      try { fs.unlinkSync(file); } catch {}
      try { electronLog.warn('[ppt] slide export failed:', (r && r.error) || 'unknown'); } catch {}
      return { ok: false, error: (r && r.error) || 'Slide export failed.' };
    }
    let buf = null;
    try { buf = fs.readFileSync(file); } catch {}
    try { fs.unlinkSync(file); } catch {}
    if (!buf || !buf.length) return { ok: false, error: 'Empty slide export.' };
    return { ok: true, index: r.index, totalSlides: r.totalSlides, dataUrl: `data:image/png;base64,${buf.toString('base64')}` };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

function syncOutputs(outputs) {
  lastSyncedOutputs = Array.isArray(outputs) ? outputs : [];
  // Display ids survive JSON as numbers or strings depending on the build that
  // saved them; compare normalized so a string id cannot cause a rebuild on
  // every sync (an endless window flicker).
  const sameDisplayId = (a, b) => {
    const an = a === undefined || a === null || a === '' ? '' : String(a);
    const bn = b === undefined || b === null || b === '' ? '' : String(b);
    return an === bn;
  };
  // Only outputs the operator has explicitly started are opened. Assignments
  // are restored on launch, but `enabled` is never persisted, so nothing is
  // projected until the operator starts an output.
  // One physical display can only show one output. The UI enforces this when
  // assigning, but a saved layout from an older build (or a race between two
  // starts) can still carry duplicates — both windows then sit fullscreen on
  // top of each other, and editing the covered one looks like a dead control.
  // Keep the first assignment in array order and close the stale one.
  const seenDisplays = new Set();
  const desired = (Array.isArray(outputs) ? outputs : [])
    .filter((o) => o && o.id && o.enabled === true && o.displayId !== null && o.displayId !== undefined && o.displayId !== '')
    .filter((o) => {
      if (o.displayId === 'preview') return true;
      const key = String(o.displayId);
      if (seenDisplays.has(key)) {
        electronLog.warn(`[output] ${o.id} shares display ${key} with an earlier output — not opening it`);
        return false;
      }
      seenDisplays.add(key);
      return true;
    });

  const desiredIds = new Set(desired.map((o) => o.id));
  for (const id of [...outputWindows.keys()]) {
    if (!desiredIds.has(id)) closeOutputWindow(id);
  }

  for (const output of desired) {
    const existing = outputWindows.get(output.id);
    const vpJson = JSON.stringify(output.viewport || null);
    // A pixel preset or a custom LED-wall region is the ACTUAL window bounds,
    // on a bound display too. That is what makes the resolution dropdown and
    // window capture agree; a black backdrop covers the rest of the display.
    const vpOn = !!(output.viewport && output.viewport.enabled);
    const willWindowed = vpOn || resolutionPreset(output.resolution) !== null || output.displayId === 'preview';
    if (!existing) {
      createOutputWindow(output);
    } else if (
      !sameDisplayId(existing.displayId, output.displayId) ||
      existing.role !== (output.role || 'lyrics') ||
      (willWindowed && vpJson !== existing.viewport) ||
      existing.windowed !== willWindowed ||
      (willWindowed && existing.resolution !== (output.resolution || 'native'))
    ) {
      // Geometry change (bound display, role, custom viewport, or a
      // windowed output's resolution): rebuild at its new bounds. A rebuild
      // mid-sermon must come back at the same layer, not flash over the show.
      const prevLayer = existing.layer || 'kog';
      closeOutputWindow(output.id);
      createOutputWindow(output);
      if (prevLayer === 'passthrough') setOutputLayer(output.id, 'passthrough', true, true);
    } else {
      existing.name = output.name || existing.name;
      const cfg = JSON.stringify(output);
      if (existing.cfg !== cfg) {
        // Rotation / edge-blend / rename changed: apply live, no rebuild.
        existing.cfg = cfg;
        existing.def = { ...output };
        const fresh = existing.win && !existing.win.isDestroyed() ? existing.win : null;
        if (fresh) {
          sendToOutput(fresh, 'output-config', willWindowed ? { ...output, viewport: null } : output);
          existing.title = outputTitle(output);
          fresh.setTitle(existing.title);
        }
      }
    }
  }
}

ipcMain.on('outputs-sync', (event, outputs) => syncOutputs(outputs));

// Persist output assignments so the layout survives restarts.
const OUTPUTS_FILE = path.join(app.getPath('userData'), 'outputs.json');
ipcMain.handle('outputs-load', () => {
  try {
    const raw = fs.readFileSync(OUTPUTS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
});
ipcMain.on('outputs-save', (event, outputs) => {
  try {
    // Persist assignments only — never the runtime `enabled` flag, so outputs
    // stay closed on the next launch until the operator starts them.
    const persistable = (Array.isArray(outputs) ? outputs : []).map((o) => ({
      id: o.id,
      name: o.name,
      role: o.role,
      displayId: o.displayId,
      resolution: o.resolution || 'native',
      aspect: o.aspect || 'auto',
      // Screen hardware: custom pixel viewport, rotation, edge blending.
      viewport: o.viewport || undefined,
      rotation: o.rotation || undefined,
      blend: o.blend || undefined
    }));
    fs.writeFileSync(OUTPUTS_FILE, JSON.stringify(persistable, null, 2));
  } catch (e) {}
});

// Content routing: by role (lyrics / stage) or by explicit output id.
// The last payloads are cached so an output window opened AFTER a cue was
// fired can show the currently live slide immediately — without this, a
// freshly started output stayed black until the operator re-clicked a cue.
let lastLiveSlide = null;
let lastLiveStage = null;
// Audience message overlay (ProPresenter-Messages style): text pinned ABOVE
// the live slide with its own lifecycle — showing/clearing it must never
// remount the lyrics layer or restart a looping background, so it travels on
// its own channel, cached like everything else for late-opened windows.
let lastLiveOverlay = null;

// ── COUNTDOWN AUDIO OWNERSHIP ──────────────────────────────────────────────
// A countdown video's own track may only ever come out of ONE wall. Every
// lyrics output receives the same slide payload, and the console's framed
// preview renders the same component — so without a per-window stamp two
// surfaces play the same file a few milliseconds apart and the room hears a
// doubled, echoey song. Stamp each payload: the oldest running output of a
// role owns the sound, every other copy is silently muted (see CountdownFace
// `ownsAudio`). The console previews never own audio at all.
function firstOutputId(role) {
  for (const [id, entry] of outputWindows) {
    if (entry.role === role && entry.win && !entry.win.isDestroyed()) return id;
  }
  return null;
}

function withSlideAudioOwner(slide, owns) {
  const timer = slide && slide.timer;
  if (!timer) return slide;
  return { ...slide, timer: { ...timer, audioOwner: !!owns } };
}

function withStageAudioOwner(stage, owns) {
  const timer = stage && stage.current && stage.current.timer;
  if (!timer) return stage;
  return { ...stage, current: { ...stage.current, timer: { ...timer, audioOwner: !!owns } } };
}

// WHICH WALL MAY SPEAK: the countdown's routing picks the role (the main wall
// for both/main, the monitor for stage), and main — the only place that knows
// every open output — stamps that one window. If the chosen role has no window
// open the sound falls back to whichever wall is up, so Go Live is never
// silent just because the operator's preferred surface is closed. Using ONE
// owner id for both roles is what keeps 'both' from playing twice.
function countdownShowOn() {
  const fromSlide = lastLiveSlide && lastLiveSlide.timer;
  const fromStage = lastLiveStage && lastLiveStage.current && lastLiveStage.current.timer;
  const timer = fromSlide || fromStage || null;
  return (timer && timer.showOn) || 'both';
}

function countdownAudioOwnerId() {
  if (countdownShowOn() === 'stage') return firstOutputId('stage') || firstOutputId('lyrics');
  return firstOutputId('lyrics') || firstOutputId('stage');
}

function broadcastLiveSlide() {
  if (!lastLiveSlide) return;
  const owner = countdownAudioOwnerId();
  for (const [id, { win, role }] of outputWindows) {
    if (role !== 'lyrics') continue;
    sendToOutput(win, 'render-live-slide', withSlideAudioOwner(lastLiveSlide, id === owner));
  }
}

function broadcastLiveStage() {
  if (!lastLiveStage) return;
  const owner = countdownAudioOwnerId();
  for (const [id, { win, role }] of outputWindows) {
    if (role !== 'stage') continue;
    sendToOutput(win, 'render-live-stage', withStageAudioOwner(lastLiveStage, id === owner));
  }
}

ipcMain.on('update-live-slide', (event, slideData) => {
  lastLiveSlide = slideData || null;
  broadcastLiveSlide();
});

// The operator window owns everything a phone needs to render (live slide,
// song cues, service order, timer, theme). It pushes a snapshot when those
// change; main only stores it and fans it out to sockets.
ipcMain.on('mobile-state', (event, snap) => {
  lan.setState(snap);
});

// ---------------------------------------------------------------------------
// REMOTE MESSAGING IPC (desktop side)
// ---------------------------------------------------------------------------
ipcMain.handle('messages-get-conversations', () => {
  try { return getAllConversations(); } catch (e) { electronLog.warn('[msg] get convs failed:', e.message); return []; }
});
ipcMain.handle('messages-get', (event, conversationId) => {
  try { return getMessages(conversationId); } catch (e) { electronLog.warn('[msg] get failed:', e.message); return []; }
});
ipcMain.handle('messages-get-all', () => {
  try { return getMessages(); } catch (e) { electronLog.warn('[msg] get all failed:', e.message); return []; }
});
ipcMain.handle('messages-save', (event, m) => {
  try {
    // normalize field names (db uses snake_case columns but saveMessage expects camelCase)
    const nm = {
      id: m.id,
      conversationId: m.conversationId || m.conversation_id,
      senderId: m.senderId || m.sender_id,
      senderName: m.senderName || m.sender_name,
      recipientId: m.recipientId || m.recipient_id,
      content: m.content,
      priority: m.priority,
      status: m.status,
      context: m.context || null,
      timestamp: m.timestamp,
      deliveredAt: m.deliveredAt || m.delivered_at,
      readAt: m.readAt || m.read_at,
      ackAt: m.ackAt || m.ack_at,
    };
    saveMessage(nm);
    return true;
  } catch (e) { electronLog.warn('[msg] save failed:', e.message); return false; }
});
ipcMain.handle('messages-send', (event, payload) => {
  // Desktop operator → the booth (shared) or one phone. Persist + forward.
  try {
    const booth = payload.channelId === 'booth' || payload.conversationId === 'booth' || payload.deviceId === 'booth';
    // A direct reply needs an address. Without one the INSERT fails on
    // recipient_id (NOT NULL) and the operator's message vanishes with only a
    // log line, so refuse it up front instead.
    const targetDevice = booth ? '' : String(payload.deviceId || payload.conversationId || '').trim();
    if (!booth && !targetDevice) { electronLog.warn('[msg] send rejected: no device for a direct message'); return null; }
    const m = {
      id: payload.id || crypto.randomUUID(),
      channelId: booth ? 'booth' : 'dm',
      conversationId: booth ? 'booth' : targetDevice,
      senderId: 'operator',
      senderName: payload.senderName || 'Operator',
      recipientId: booth ? 'booth' : targetDevice,
      content: String(payload.content || '').slice(0, 4000),
      priority: ['normal','important','urgent'].includes(payload.priority) ? payload.priority : 'normal',
      context: String(payload.context || '').slice(0, 160) || null,
      status: 'sent',
      timestamp: Date.now(),
    };
    saveMessage(m);
    if (booth) {
      // One receipt per currently-connected control phone. A phone that joins
      // later gets the message in its sync and a receipt on delivery.
      const devices = (() => { try { return lan.getDevices(); } catch { return []; } })();
      const now = Date.now();
      for (const d of devices) recordReceipt(m.id, d.deviceId, 'delivered', now);
      m.status = devices.length ? 'delivered' : 'sent';
      updateMessageStatus(m.id, m.status, { deliveredAt: devices.length ? now : undefined });
      lan.sendToAllDevices({ t: 'msg', ...m });
    } else {
      const sent = lan.sendToDevice(targetDevice, { t: 'msg', ...m });
      if (sent) recordReceipt(m.id, targetDevice, 'delivered', Date.now());
      else { updateMessageStatus(m.id, 'failed'); m.status = 'failed'; }
    }
    // Notify renderer of the new outgoing message (already in DB).
    if (operatorWindow && !operatorWindow.isDestroyed()) operatorWindow.webContents.send('mobile-message', { type: 'msg-out', message: m });
    return m;
  } catch (e) { electronLog.warn('[msg] send failed:', e.message); return null; }
});
ipcMain.handle('messages-mark-read', (event, { conversationId, reader } = {}) => {
  try {
    // Mark incoming messages in a conversation as read.
    const msgs = getMessages(conversationId);
    const now = Date.now();
    for (const m of msgs) {
      if (m.sender_id !== 'operator' && m.status !== 'read' && m.status !== 'acknowledged') {
        updateMessageStatus(m.id, 'read', { readAt: now });
        // Tell whoever wrote it. A booth message can come from any phone, so
        // the sender is read from the row, not inferred from the room.
        lan.sendToDevice(m.sender_id, { t: 'msg-status', id: m.id, status: 'read', readAt: now });
      }
    }
    return true;
  } catch (e) { electronLog.warn('[msg] mark-read failed:', e.message); return false; }
});
ipcMain.handle('messages-ack', (event, { id, status, extra } = {}) => {
  try {
    updateMessageStatus(id, status, extra || {});
    return true;
  } catch (e) { electronLog.warn('[msg] ack failed:', e.message); return false; }
});
ipcMain.handle('messages-receipt', (event, { id, deviceId, status, at } = {}) => {
  try {
    recordReceipt(id, deviceId, status, at || Date.now());
    return recomputeMessageStatus(id);
  } catch (e) { electronLog.warn('[msg] receipt failed:', e.message); return null; }
});
ipcMain.handle('messages-receipts-get', (event, conversationId) => {
  try { return getReceiptsForConversation(conversationId); } catch { return []; }
});
ipcMain.handle('messages-receipts-for', (event, id) => {
  try { return getMessageReceipts(id); } catch { return []; }
});
ipcMain.handle('messages-search', (event, query) => {
  try { return searchMessages(query); } catch { return []; }
});
ipcMain.handle('messages-mutes-get', () => {
  try { return getDevicePrefs(); } catch { return []; }
});
ipcMain.handle('messages-mute-set', (event, { deviceId, muted } = {}) => {
  try { setDeviceMuted(deviceId, !!muted); return true; } catch { return false; }
});
ipcMain.handle('messages-name-set', (event, { deviceId, name } = {}) => {
  try { setDeviceName(deviceId, name); return true; } catch { return false; }
});
ipcMain.handle('messages-get-devices', () => {
  try { return lan.getDevices(); } catch (e) { return []; }
});
ipcMain.handle('mobile-send-status', (event, { deviceId, id, status, deliveredAt, readAt, ackAt }) => {
  try {
    lan.sendToDevice(deviceId, { t: 'msg-status', id, status, deliveredAt, readAt, ackAt });
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('mobile-send-sync', (event, { deviceId }) => {
  try {
    // Both lanes in one payload: the phone never needs a second sync call to
    // discover the booth thread.
    const msgs = getMessagesForDevice(deviceId);
    const normalized = (Array.isArray(msgs) ? msgs : []).map((r) => ({
      id: r.id,
      channelId: r.conversation_id === 'booth' ? 'booth' : 'dm',
      conversationId: r.conversation_id,
      senderId: r.sender_id,
      senderName: r.sender_name,
      recipientId: r.recipient_id,
      content: r.content,
      priority: r.priority,
      status: r.status,
      context: r.context || null,
      timestamp: r.timestamp,
    }));
    lan.sendToDevice(deviceId, { t: 'msg-sync', messages: normalized });
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('quick-replies-shared', () => {
  try { return getQuickReplies('shared'); } catch { return []; }
});
ipcMain.handle('quick-replies-get', (event, owner) => {
  try { return getQuickReplies(owner); } catch (e) { return []; }
});
ipcMain.handle('quick-replies-add', (event, { owner, label, text }) => {
  try { return saveQuickReply(owner, label, text); } catch (e) { return null; }
});
ipcMain.handle('quick-replies-delete', (event, id) => {
  try { deleteQuickReply(id); return true; } catch (e) { return false; }
});

ipcMain.on('update-live-stage', (event, stageData) => {
  lastLiveStage = stageData || null;
  broadcastLiveStage();
});

ipcMain.on('update-live-overlay', (event, overlay) => {
  lastLiveOverlay = overlay || null;
  for (const { win, role } of outputWindows.values()) {
    if (role === 'lyrics') sendToOutput(win, 'render-live-overlay', lastLiveOverlay);
  }
});

// Remote draw-mode strokes (phone highlighter): same fan-out discipline as
// the message overlay — its own channel so drawing never touches the slide,
// and late-opened outputs pull it from get-live-state. Count is capped here
// (renderer sanitizes points) so a runaway sender cannot bloat every output.
let lastLiveDraw = null;
ipcMain.on('update-live-draw', (event, draw) => {
  lastLiveDraw = draw && Array.isArray(draw.strokes)
    ? { strokes: draw.strokes.filter(Boolean).slice(-20), stamp: Number(draw.stamp) || Date.now() }
    : null;
  for (const { win, role } of outputWindows.values()) {
    if (role === 'lyrics') sendToOutput(win, 'render-live-draw', lastLiveDraw);
  }
});

// LED-WALL LIFT: how far (output-canvas px, of the shared 1280×720 space) to
// raise every lyric box, so a band standing in front of the bottom of a wall
// never covers the words. Its own channel, like the overlay and the draw
// strokes — it is a live position decision, not part of the slide, and it has
// to survive a slide change and a late-opened output (see get-live-state).
let lastLyricLift = 0;
ipcMain.on('update-lyric-lift', (event, px) => {
  lastLyricLift = Math.max(0, Math.min(720, Number(px) || 0));
  for (const { win, role } of outputWindows.values()) {
    if (role === 'lyrics') sendToOutput(win, 'render-lyric-lift', lastLyricLift);
  }
});

// Stage CONFIG feed: layout preset, clock, alert, traffic light, flow
// tracker, chord chart — pushed by the console whenever any of it changes.
// Cached exactly like the slide/stage payloads so a stage window opened
// later starts already dressed (returned by get-live-state as `config`).
let lastStageConfig = null;
ipcMain.on('update-stage-config', (event, feed) => {
  lastStageConfig = feed || null;
  for (const { win, role } of outputWindows.values()) {
    if (role === 'stage') sendToOutput(win, 'render-stage-config', lastStageConfig);
  }
});

// Pulled by an output window once its render listeners are registered, so
// there is no load-order race (a push on did-finish-load could arrive
// before the window is listening and be lost).
ipcMain.handle('get-live-state', (event) => {
  // Which output is asking? Audio ownership is per-window, so a wall opened
  // after the countdown started must be stamped for itself — never inherit
  // the console's un-flagged copy and start a second audio source.
  let senderId = null;
  for (const [id, entry] of outputWindows) {
    if (entry.win && !entry.win.isDestroyed() && entry.win.webContents === event.sender) { senderId = id; break; }
  }
  return {
    slide: withSlideAudioOwner(lastLiveSlide, senderId != null && senderId === countdownAudioOwnerId()),
    stage: withStageAudioOwner(lastLiveStage, senderId != null && senderId === countdownAudioOwnerId()),
    config: lastStageConfig,
    overlay: lastLiveOverlay,
    draw: lastLiveDraw,
    lift: lastLyricLift,
  };
});

// Next-slide media warm-up: the console fires this while the current slide is
// still on screen (type + url only — bytes never travel through IPC). Lyrics
// outputs pre-decode images / pre-fetch video so a song switch mounts warm.
ipcMain.on('output-preload', (_event, payload) => {
  if (!payload || !payload.url) return;
  for (const { win, role } of outputWindows.values()) {
    if (role === 'lyrics') sendToOutput(win, 'output-preload', payload);
  }
});

// GPU status for the dev-only output perf HUD (localStorage kog_perf=1).
ipcMain.handle('output-gpu-status', () => {
  try { return app.getGPUFeatureStatus(); } catch (e) { return { error: String((e && e.message) || e) }; }
});

ipcMain.on('update-output-aspect', (event, aspect) => {
  for (const [id, { win }] of outputWindows) {
    const output = lastSyncedOutputs.find(o => o.id === id);
    sendToOutput(win, 'update-output-aspect', output?.aspect || aspect);
  }
});

ipcMain.on('output-content', (event, payload) => {
  const entry = payload && outputWindows.get(payload.outputId);
  if (entry) sendToOutput(entry.win, payload.channel || 'render-live-slide', payload.data);
});

// Legacy single-window toggles kept for compatibility.
function externalDisplayId() {
  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays();
  const d = displays.find((display) => display.id !== primary.id && display.internal !== true)
    || displays.find((display) => display.id !== primary.id)
    || displays.find((display) => display.bounds.x !== 0 || display.bounds.y !== 0);
  return d ? d.id : 'preview';
}

let lastSyncedOutputs = [];

function openDefaultOutput(id, name, role) {
  closeOutputWindow(id);
  const existing = lastSyncedOutputs.find(o => o.id === id);
  createOutputWindow({ id, name, role, displayId: externalDisplayId(), resolution: existing?.resolution || 'native', aspect: existing?.aspect || 'auto' });
}

ipcMain.on('toggle-dev-projector', () => {
  if (outputWindows.has('projector')) { closeOutputWindow('projector'); return; }
  openDefaultOutput('projector', 'Lyrics Projector', 'lyrics');
});

ipcMain.on('toggle-stage-window', () => {
  if (outputWindows.has('stage')) { closeOutputWindow('stage'); return; }
  openDefaultOutput('stage', 'Stage Monitor', 'stage');
});

ipcMain.on('close-output', (event, id) => closeOutputWindow(id));
ipcMain.on('close-all-outputs', () => closeAllOutputs());

// --- OUTPUT STATUS + LIVE THUMBNAILS (for the operator's monitor) ---
ipcMain.handle('get-output-status', () => {
  const displays = screen.getAllDisplays();
  return [...outputWindows.entries()].map(([id, entry]) => {
    const disp = entry.displayId === 'preview' ? null : displays.find((d) => String(d.id) === String(entry.displayId)) || null;
    const live = entry.win && !entry.win.isDestroyed();
    let content = null;
    if (live) { try { content = entry.win.getContentBounds(); } catch { content = null; } }
    return {
      id,
      name: entry.name,
      role: entry.role,
      open: !!live,
      layer: entry.layer || 'kog',
      displayId: disp ? entry.displayId : null,
      displayLabel: disp ? (disp.label || `${disp.bounds.width}×${disp.bounds.height}`) : null,
      // The ACTUAL composited window size, not the display's hardware size:
      // after picking 1280x720 (or a custom pixel region) the console must
      // report 1280x720 even though it sits on a 1920x1080 screen.
      width: content ? content.width : (disp ? disp.bounds.width : null),
      height: content ? content.height : (disp ? disp.bounds.height : null),
      displayWidth: disp ? disp.bounds.width : null,
      displayHeight: disp ? disp.bounds.height : null,
      resolution: entry.resolution || 'native',
      // Capture identity for the DeckLink SDI bridge: exact window title
      // (gdigrab `title=`) and current bounds (desktop-region fallback).
      title: entry.title || null,
      bounds: live ? entry.win.getBounds() : null
};
  });
});
 
// --- OUTPUT CONFIG PUSH (rotation / custom viewport / edge blend) ---
// Sent when the window loads; a freshly mounted output window also pulls it,
// so a push that raced the renderer's listener can never be lost.
ipcMain.handle('output-config-request', (event, id) => {
  const synced = lastSyncedOutputs.find((o) => o && o.id === id);
  const entry = outputWindows.get(id);
  const cfg = synced || (entry ? { id, name: entry.name, role: entry.role } : null);
  // A windowed output — dev preview, pixel preset, or LED-region window — IS
  // the composed surface, so its custom pixel region is not re-applied inside
  // the window.
  if (cfg && entry && entry.windowed) return { ...cfg, viewport: null };
  return cfg;
});

// --- IDENTIFY DISPLAYS ---
// Fullscreen overlay per PHYSICAL screen carrying its number + hardware port
// handle (\\.\DISPLAY1), so technicians can match each window to a monitor
// port. Auto-closes after 6s, or on click / a second press.
let identifyWindows = [];
function closeIdentify() {
  for (const w of identifyWindows) {
    try { if (!w.isDestroyed()) w.close(); } catch { /* noop */ }
  }
  identifyWindows = [];
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
ipcMain.on('identify-displays', () => {
  closeIdentify();
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  displays.forEach((d, i) => {
    const label = d.label || `Display ${i + 1}`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;height:100%;background:#09090b;color:#fff;font-family:system-ui,sans-serif;overflow:hidden;user-select:none}
      body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.4vh;cursor:pointer}
      .n{font-size:32vh;line-height:1;font-weight:900;color:#8b5cf6;text-shadow:0 0 48px rgba(139,92,246,.55)}
      .l{font-size:4.2vh;font-weight:800;letter-spacing:.05em}
      .r{font-size:2.4vh;color:#a1a1aa}
      .t{font-size:1.9vh;color:#71717a;position:absolute;bottom:3vh}
    </style></head><body>
      <div class="n">${i + 1}</div>
      <div class="l">${escapeHtml(label)}</div>
      <div class="r">${d.bounds.width}×${d.bounds.height} @ ${d.bounds.x},${d.bounds.y}${d.id === primaryId ? ' · PRIMARY' : ''}</div>
      <div class="t">Click to close</div>
      <script>document.addEventListener('click',function(){try{require('electron').ipcRenderer.send('identify-close')}catch(e){}});</script>
    </body></html>`;
    try {
      const w = new BrowserWindow({
        x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
        frame: false, backgroundColor: '#09090b', resizable: false, movable: false,
        minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true,
        fullscreenable: false, focusable: false, title: `Display ${i + 1}`,
        webPreferences: { nodeIntegration: true, contextIsolation: false }
      });
      w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      identifyWindows.push(w);
    } catch { /* noop */ }
  });
  // Guard: a second press closes this batch and opens a new one — the old
  // timer must not cut the new batch short.
  const batch = identifyWindows;
  setTimeout(() => { if (identifyWindows === batch) closeIdentify(); }, 6000);
});
ipcMain.on('identify-close', closeIdentify);

// --- DECKLINK / ULTRASTUDIO SDI OUTPUT (ffmpeg bridge) ---
ipcMain.handle('decklink-status', (event, ffmpegPath) => decklinkStatus(ffmpegPath || null));
ipcMain.handle('decklink-devices', (event, ffmpegPath) => decklinkListDevices(ffmpegPath || null));
ipcMain.handle('decklink-start', (event, opts) => decklinkStart(opts || {}));
ipcMain.handle('decklink-stop', () => decklinkStop());

// --- AUTO UPDATER IPC ---
// checkForUpdates() resolves with the remote latest's updateInfo EVEN when
// it matches the running build — only the updater *events* compare. The
// manual Check path used to treat any returned updateInfo as "available",
// so up-to-date installs always offered an update whose Download then said
// "up to date". Gate on a real greater-than instead, and hand the renderer
// both versions so its message can name them.
ipcMain.handle('check-for-updates', async () => {
  try {
    const result = await autoUpdater.checkForUpdates();
    const remote = result?.updateInfo?.version || null;
    const current = app.getVersion();
    return { updateInfo: result?.updateInfo, currentVersion: current, isAvailable: !!(remote && semverGt(remote, current)), error: null };
  } catch (error) {
    return { updateInfo: null, currentVersion: app.getVersion(), isAvailable: false, error: error.message };
  }
});
 
let updaterDownloading = false;

ipcMain.handle('download-update', async () => {
  // One download at a time: a second click while the first is in flight used
  // to attach a second set of once-handlers AND call downloadUpdate() twice
  // (double download, and the loser's promise could never resolve).
  if (updaterDownloading) return { success: false, error: 'A download is already running.' };
  updaterDownloading = true;
  return new Promise((resolve) => {
    // Named handlers so cleanup removes ONLY this call's listeners — the old
    // removeAllListeners wipedListerers belonging to concurrent calls (and
    // would wipe the persistent updater forwards below).
    const onAvailable = async () => {
      try {
        await autoUpdater.downloadUpdate();
        done();
        resolve({ success: true, error: null });
      } catch (error) {
        done();
        resolve({ success: false, error: error.message });
      }
    };
    const onNone = () => {
      done();
      resolve({ success: false, error: 'App is up to date. No update available.' });
    };
    const onErr = (err) => {
      done();
      resolve({ success: false, error: err.message });
    };
    const done = () => {
      updaterDownloading = false;
      autoUpdater.removeListener('update-available', onAvailable);
      autoUpdater.removeListener('update-not-available', onNone);
      autoUpdater.removeListener('error', onErr);
    };
    autoUpdater.once('update-available', onAvailable);
    autoUpdater.once('update-not-available', onNone);
    autoUpdater.once('error', onErr);
    autoUpdater.checkForUpdates();
  });
});

let updaterDownloadedVersion = null;

ipcMain.handle('install-update', async () => {
  // Never quit into the installer with nothing staged: an early click (or a
  // stray invoke) used to restart the app for no reason.
  if (!updaterDownloadedVersion) return { success: false, error: 'No downloaded update to install yet.' };
  forceQuit = true; // sail through the unsaved-plan quit gate
  autoUpdater.quitAndInstall(true, true);
  return { success: true };
});
 
ipcMain.on('update-available', (event, info) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('update-available', info);
  }
});
 
ipcMain.on('update-downloaded', (event, info) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('update-downloaded', info);
  }
});

autoUpdater.on('download-progress', (progress) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('update-download-progress', {
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond
    });
  }
});

// The download finishing is what flips the console to Restart & Install —
// without this forward the About modal sits on "Downloading — 100%" forever.
// (update-available / error reach the renderer through the invoke results;
// download-progress above; only the completion event was missing.)
autoUpdater.on('update-downloaded', (info) => {
  updaterDownloading = false;
  updaterDownloadedVersion = info?.version || null;
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    try { operatorWindow.webContents.send('update-downloaded', { version: info?.version }); } catch {}
  }
});

// Outcome forwards the renderer otherwise never sees: the boot-time
// checkForUpdatesAndNotify result (and any background check) used to die
// here — the console only learned about updates through a manual invoke.
autoUpdater.on('update-available', (info) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    try { operatorWindow.webContents.send('update-available', { version: info?.version }); } catch {}
  }
});
autoUpdater.on('error', (err) => {
  updaterDownloading = false;
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    try { operatorWindow.webContents.send('update-error', String((err && err.message) || err)); } catch {}
  }
});
 
ipcMain.on('update-error', (event, error) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('update-error', error);
  }
});
 
ipcMain.on('update-not-available', (event, info) => {
  if (operatorWindow && !operatorWindow.isDestroyed()) {
    operatorWindow.webContents.send('update-not-available', info);
  }
});
 
let monitorTimer = null;
let monitorTarget = null;
let monitorBusy = false;

async function pushOutputThumbnails() {
  // No overlap: a slow capturePage (weak GPU, two 4Ks) must not stack a
  // second round on top of the first — concurrent captures on one webContents
  // reject, and the 1s interval used to pile them up.
  if (monitorBusy) return;
  if (!monitorTarget || monitorTarget.isDestroyed() || monitorTarget.webContents.isDestroyed()) return;
  monitorBusy = true;
  try {
    const entries = [];
    for (const [id, entry] of outputWindows.entries()) {
      const win = entry.win;
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try {
        const image = await win.webContents.capturePage();
        if (image.isEmpty()) continue;
        const small = image.resize({ width: 480 });
        entries.push({ id, dataUrl: 'data:image/jpeg;base64,' + small.toJPEG(60).toString('base64') });
      } catch (e) {}
    }
    if (monitorTarget && !monitorTarget.isDestroyed() && !monitorTarget.webContents.isDestroyed()) {
      try { monitorTarget.webContents.send('output-thumbnails', entries); } catch {}
    }
  } finally {
    monitorBusy = false;
  }
}

ipcMain.on('monitor-start', () => {
  monitorTarget = operatorWindow;
  if (monitorTimer) clearInterval(monitorTimer);
  pushOutputThumbnails();
  monitorTimer = setInterval(pushOutputThumbnails, 1000);
});

ipcMain.on('monitor-stop', () => {
  if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
  monitorTarget = null;
});

// --- REGEX-PRIMARY PARSER + GEMINI ON-DEMAND AUTO-FIX ----------------------
// Architecture: the local Regex engine is the ONLY default. It runs first,
// instantly, fully offline, with no key and no model. Gemini is strictly an
// explicit fallback: it runs solely inside 'ai-autofix-song', i.e. only when
// the operator clicks AI Auto-Fix after seeing poor Regex results. There is
// no auto-fallback chain, no Ollama, no model selection — and Gemini auth is
// exclusively the operator's own key from userData\.env (never a server).
const promptInstruction = `You are an expert worship presentation software assistant. Parse the raw song text below — it may be plain lyrics (no chords) or a guitar chord chart.
1. If it is a chord chart, completely strip out all guitar chords (e.g., C#m, A, E, D/F#), capo/transpose markers and structural tab markers, keeping only the clean lyrics. If it is plain lyrics with no chords, keep every word exactly as written — do NOT remove words that merely look like chords (such as "A" or "am").
2. Organize the lyrics into logical sections (Verse 1, Chorus, Bridge, etc.). Use explicit markers such as [Verse 1], "Chorus:" or (Bridge) when the text has them. If the text has NO section markers, split it by blank-line stanzas and label them "Verse 1", "Verse 2", … in order of first appearance; when the same stanza repeats (the chorus), label EVERY occurrence of that repeated stanza "Chorus".
3. Return ONLY a valid JSON array of objects, where each object has a "label" (string) and "text" (string of lyrics). Do not include markdown formatting blocks like \`\`\`json, just the raw JSON string.
4. NEVER invent, guess, translate, paraphrase, or rewrite lyrics. Use ONLY words that appear in the provided text.
5. If the provided text does not contain actual song lyrics (for example it is website navigation, menus, comments, ads, or unrelated content), return exactly [].`;
// Helper function to extract array regardless of root JSON key
const extractCuesArray = (parsedObj) => {
  if (Array.isArray(parsedObj)) return parsedObj;
  if (parsedObj && typeof parsedObj === 'object') {
    const keys = ['cues', 'sections', 'data', 'lyrics', 'result', 'song'];
    for (const key of keys) {
      if (Array.isArray(parsedObj[key])) return parsedObj[key];
    }
    // Return first key that contains an array
    const firstArrayKey = Object.keys(parsedObj).find(k => Array.isArray(parsedObj[k]));
    if (firstArrayKey) return parsedObj[firstArrayKey];
  }
  return [];
};

ipcMain.handle('ai-autofix-song', async (event, payload) => {
  const rawText = typeof payload === 'object' ? payload.text : payload;
  const linesPerSlide = (typeof payload === 'object' && payload && Number(payload.linesPerSlide)) || 4;

  if (!rawText || !rawText.trim()) {
    return { cues: [], error: 'Nothing to fix — paste lyrics first.' };
  }
  const key = rawGeminiKey();
  if (key.length < 20) {
    return { cues: [], error: 'No Gemini key saved. Paste your free key in the song editor first.' };
  }

  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const response = await ai.models.generateContent({
      model: 'gemini-3.6-flash',
      contents: promptInstruction + '\n\nRaw Text to parse:\n' + rawText
    });

    const rawResponseText = response.text || (response.response && response.response.text ? response.response.text() : '');
    const cleanJsonString = rawResponseText.trim().replace(/^```json\s*/, '').replace(/^```\s*/, '').replace(/\s*```$/, '');
    const parsedObj = JSON.parse(cleanJsonString);
    const cuesArray = sanitizeCues(extractCuesArray(parsedObj));

    if (cuesArray.length > 0) {
      return { cues: cuesArray, modelUsed: 'Gemini Auto-Fix (Online)' };
    }
    return { cues: [], error: 'Gemini returned no usable sections — your local blocks are untouched.' };
  } catch (e) {
    console.log('AI Auto-Fix failed:', e && e.message);
    return { cues: [], error: String((e && e.message) || 'Request failed.').slice(0, 220) };
  }
});
// -------------------------------------------------------------

// Database IPC Handlers
ipcMain.handle('db-get-songs', (event, search, category) => getSongs(search, category));
// Chip row for the library: every category in the table. Separate from
// db-get-songs (which only ever returns the one it filtered to) so the chips
// can never collapse to just the currently-selected category.
ipcMain.handle('db-get-categories', () => getCategories());
ipcMain.handle('db-get-song-details', (event, id) => {
  // Read first, touch last_used after: a deleted/garbage id used to throw
  // inside updateLastUsed and the read never happened. Failure there must
  // never fail the open.
  const details = getSongDetails(id);
  if (details) { try { updateLastUsed(id); } catch {} }
  return details;
});
// Medley batch load: whole id set in two queries (see getSongDetailsMany).
ipcMain.handle('db-get-songs-details', (event, ids) => getSongDetailsMany(ids));
ipcMain.handle('db-save-song', (event, data) => saveSong(data));
ipcMain.handle('db-delete-song', (event, id) => deleteSong(id));
ipcMain.handle('db-toggle-favorite', (event, id) => toggleFavorite(id));
ipcMain.handle('db-set-song-bg', (event, id, bgType, bgValue) => setSongBackground(id, bgType, bgValue));
ipcMain.handle('db-set-song-audio', (event, id, audioUrl) => setSongAudio(id, audioUrl));
// Song-level default order (the Arrangement modal's "This song" scope): one
// narrow UPDATE so changing a running order never re-issues cue ids out from
// under a live arrangement session.
ipcMain.handle('db-set-song-arrangement', (event, id, arrangement) => setSongArrangement(id, arrangement));
// Stage chord chart (Stage tab): narrow UPDATE, never rewrites cues.
ipcMain.handle('db-set-song-chords', (event, id, chart, key) => setSongChords(id, chart, key));
// Per-song stage tempo (Stage tab popup): narrow UPDATE, never rewrites cues.
ipcMain.handle('db-set-song-bpm', (event, id, bpm) => setSongBpm(id, bpm));
// A cached poster name whose JPEG is gone (thumbs folder cleared, write failed,
// library restored on another machine) must not become a 404 per tile per
// remount. The answer is memoized: every dock-tab visit refetches the list, and
// stat-ing one path per row made a large library slow in the main process. A
// fresh poster is broadcast by broadcastThumbReady anyway, so a minute of TTL
// never hides a still that was just written.
const THUMB_CHECK_TTL_MS = 60000;
const thumbCheckCache = new Map();
function cachedThumbExists(thumb) {
  const key = String(thumb || '');
  if (!key) return false;
  const now = Date.now();
  const hit = thumbCheckCache.get(key);
  if (hit && now - hit.at < THUMB_CHECK_TTL_MS) return hit.ok;
  let ok = false;
  try {
    const marker = '/thumbs/';
    const at = key.indexOf(marker);
    const file = at >= 0 ? path.join(THUMB_DIR, decodeURIComponent(key.slice(at + marker.length))) : null;
    ok = !!file && path.dirname(file) === THUMB_DIR && fs.existsSync(file);
  } catch { ok = false; }
  thumbCheckCache.set(key, { at: now, ok });
  if (thumbCheckCache.size > 5000) thumbCheckCache.clear();
  return ok;
}

ipcMain.handle('db-get-media', (event, opts) => {
  // Throttled existence sweep before the renderer paints: a referenced file
  // that moved or sits on an unplugged drive is flagged here, not discovered
  // as a black rectangle during the service.
  try { auditMediaSources(); } catch {}
  const rows = getMediaLibrary();
  for (const r of rows) {
    if (!r) continue;
    if (r.thumb && !cachedThumbExists(r.thumb)) r.thumb = null;
    // Warm the poster cache for any clip that has no still yet: the tiles swap
    // from their budgeted fallback element to a JPEG once, in the background.
    if (r.kind === 'video' && !r.thumb) { try { queueVideoPoster(r.url); } catch {} }
  }
  return rows;
});

ipcMain.handle('db-get-media-page', (event, opts) => getMediaLibraryPage(opts || {}));
// Built-in packs removed (house gradients carry the load now): always empty,
// channel kept so old renderers never break on the call.
ipcMain.handle('list-builtin-assets', () => ({
  videos: getBuiltinVideoAssets(),
  photos: getBuiltinPhotoAssets()
}));
ipcMain.handle('db-delete-media', (event, fileUrl) => {
  try {
    deleteMediaAsset(fileUrl);
    // Drop the cached still too — otherwise every deleted clip leaves a JPEG
    // behind in userData for good.
    const key = thumbKeyFor(fileUrl);
    if (key) {
      const still = path.join(THUMB_DIR, `${key}.jpg`);
      if (path.dirname(still) === THUMB_DIR && fs.existsSync(still)) { try { fs.unlinkSync(still); } catch {} }
    }
    // Only remove bytes the app itself owns. A library entry that references
    // the operator's own file is dropped from the library; the original file
    // on their disk is NEVER deleted.
    const fileName = libraryFileName(fileUrl);
    if (!fileName) return true;
    const filePath = path.join(MEDIA_DIR, fileName);
    if (!filePath.startsWith(MEDIA_DIR) || !fs.existsSync(filePath)) return true;
    fs.unlinkSync(filePath);
    return true;
  } catch (e) {
    return false;
  }
});
// "Recently used": fired wherever media is applied/attached, so the Media tab
// and every picker can sort by what the operator actually reached for.
ipcMain.handle('media-touch', (event, url) => touchMediaAsset(url));

// --- SOURCE HEALTH -----------------------------------------------------------
// Every library entry can point at a file the app does not own, so "is it still
// there?" is now a real question. The sweep is throttled and budgeted: a dead
// network path makes fs.existsSync block, and one slow share must never stall
// the Media tab. Rows it does not reach stay as they were and are checked by
// the next sweep.
const AUDIT_EVERY_MS = 15000;
const AUDIT_BUDGET_MS = 1500;
let lastAuditAt = 0;
function auditMediaSources({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastAuditAt < AUDIT_EVERY_MS) return null;
  lastAuditAt = now;
  let rows = [];
  try { rows = getMediaSourceRows(); } catch { rows = []; }
  const started = Date.now();
  let checked = 0;
  let missing = 0;
  for (const r of rows) {
    if (Date.now() - started > AUDIT_BUDGET_MS) break;
    const p = rowSourcePath(r);
    // A row whose bytes are not on disk at all (cd/ or remote URL registered
    // by an old build) cannot be judged here — leave it exactly as it was.
    if (!p) continue;
    let here = false;
    try { here = fs.existsSync(p); } catch { here = false; }
    checked += 1;
    if (!here) missing += 1;
    try { setMediaMissing(r.url, !here); } catch {}
  }
  return { checked, missing, total: rows.length };
}

// --- STORAGE RECLAIM ---------------------------------------------------------
// Two caches grow silently over a long life: copies the pre-reference importer
// left inside userData/media once no row points at them any more, and the
// 480px stills/posters of entries that were deleted, relinked or restored over.
// Both are bytes the app itself wrote, so they can be swept without touching a
// single operator file. The grace window keeps an in-flight poster from the
// same launch, and any file another process is mid-write on, safe.
const RECLAIM_GRACE_MS = 6 * 60 * 60 * 1000;

function reclaimMediaStorage() {
  const keepCopies = new Set();
  const keepThumbs = new Set();
  const addThumb = (name) => {
    const s = name == null ? '' : String(name);
    if (s && !s.includes('/') && !s.includes('\\')) keepThumbs.add(s.toLowerCase());
  };
  // getMediaLibrary() unions media_assets with every song/cue reference, so a
  // copy still named by an old song is kept even when its row is gone.
  let urls = [];
  try { urls = getMediaLibrary(); } catch { urls = []; }
  for (const a of urls) {
    if (!a || !a.url) continue;
    const copy = libraryFileName(a.url);
    if (copy) keepCopies.add(copy.toLowerCase());
    const key = thumbKeyFor(a.url);
    if (key) addThumb(`${key}.jpg`);
    const at = String(a.url).indexOf('/thumbs/');
    if (at >= 0) { try { addThumb(decodeURIComponent(String(a.url).slice(at + '/thumbs/'.length))); } catch {} }
  }
  try {
    for (const r of getMediaSourceRows()) {
      addThumb(r.thumb);
      const key = thumbKeyFor(r.url);
      if (key) addThumb(`${key}.jpg`);
    }
  } catch {}
  const cutoff = Date.now() - RECLAIM_GRACE_MS;
  const sweep = (dir, keep, accept) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    let removed = 0;
    for (const name of names) {
      if (keep.has(String(name).toLowerCase())) continue;
      if (accept && !accept(name)) continue;
      const full = path.join(dir, name);
      if (path.dirname(full) !== dir) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      // isFile() alone keeps the thumbs/ and countdown folders out of the walk.
      if (!st.isFile() || st.mtimeMs > cutoff) continue;
      try { fs.unlinkSync(full); removed += 1; } catch {}
    }
    return removed;
  };
  const thumbs = sweep(THUMB_DIR, keepThumbs, (n) => /\.jpg$/i.test(n));
  const copies = sweep(MEDIA_DIR, keepCopies);
  if (thumbs || copies) electronLog.info('[media] reclaimed', { thumbs, copies });
  return { thumbs, copies };
}

// The operator's own file, revealed where it lives. When it is gone, open the
// folder it was last seen in: "which folder was that drive?" is the actual
// question behind a blank background.
ipcMain.handle('media-reveal-source', async (event, url) => {
  try {
    const asset = getMediaAssetByUrl(url);
    const src = librarySourcePath(url) || (asset && asset.source_path ? String(asset.source_path) : '');
    if (!src) return { ok: false, path: '', error: 'This entry has no file on disk to show.' };
    if (fs.existsSync(src)) {
      shell.showItemInFolder(src);
      return { ok: true, path: src };
    }
    const dir = path.dirname(src);
    if (dir && fs.existsSync(dir)) {
      await shell.openPath(dir);
      return { ok: true, path: src, folderOnly: true };
    }
    return { ok: false, path: src, error: 'That folder is not available right now.' };
  } catch {
    return { ok: false, path: '', error: 'Could not open that folder.' };
  }
});

// RELINK: pick the file again and keep the same library entry (and therefore
// every song, cue and service item that already references it).
ipcMain.handle('media-relink-source', async (event, url) => {
  try {
    const asset = getMediaAssetByUrl(url);
    if (!asset) return { ok: false, error: 'That library entry no longer exists.' };
    const kind = asset.kind || 'image';
    const filters = MEDIA_PICK_FILTERS[kind]
      || [MEDIA_PICK_FILTERS.video[0], MEDIA_PICK_FILTERS.image[0], MEDIA_PICK_FILTERS.audio[0]];
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win || undefined, {
      title: `Locate "${asset.name || path.basename(String(asset.source_path || 'this file'))}"`,
      filters,
      properties: ['openFile'],
    });
    if (!result || result.canceled || !result.filePaths || !result.filePaths[0]) return { ok: false, canceled: true };
    const picked = path.resolve(result.filePaths[0]);
    const ext = path.extname(picked).toLowerCase();
    if (!fs.existsSync(picked)) return { ok: false, error: 'That file could not be read.' };
    if (![...MEDIA_IMAGE_EXT, ...MEDIA_VIDEO_EXT, ...MEDIA_AUDIO_EXT].includes(ext)) {
      return { ok: false, error: 'That is not an image, video or audio file.' };
    }
    // The row's kind decides how every tile and every consumer renders it, so
    // relinking an image entry to a video would leave a wall background that
    // never plays. Refuse the mismatch and name what to pick.
    const pickedKind = MEDIA_IMAGE_EXT.includes(ext) ? 'image' : MEDIA_VIDEO_EXT.includes(ext) ? 'video' : 'audio';
    if (pickedKind !== kind) {
      return { ok: false, error: kind === 'image' ? 'Pick a picture file for this entry.' : kind === 'video' ? 'Pick a video file for this entry.' : 'Pick an audio file for this entry.' };
    }
    if (!setMediaSourcePath(url, picked)) return { ok: false, error: 'Could not update the library entry.' };
    // The cached still/poster belongs to the OLD file. Drop it so the tile
    // rebuilds from the new one instead of showing the wrong picture.
    const key = thumbKeyFor(url);
    if (key) {
      const still = path.join(THUMB_DIR, `${key}.jpg`);
      if (path.dirname(still) === THUMB_DIR && fs.existsSync(still)) { try { fs.unlinkSync(still); } catch {} }
      try { setMediaMeta(url, {}); } catch {}
      if (kind === 'image') {
        try { if (thumbFor(url)) setMediaMeta(url, { thumb: `${key}.jpg` }); } catch {}
      }
      if (kind === 'video') { try { queueVideoPoster(url); } catch {} }
    }
    return { ok: true, url, sourcePath: picked };
  } catch (e) {
    return { ok: false, error: 'Could not relink that file.' };
  }
});
ipcMain.handle('db-get-stats', () => getLibraryStats());

// Service Plan IPC Handlers
ipcMain.handle('db-get-services', () => getServices());
ipcMain.handle('db-get-service-details', (event, serviceId) => getServiceDetails(serviceId));
ipcMain.handle('db-save-service', (event, serviceData) => saveServicePlan(serviceData));
ipcMain.handle('db-delete-service', (event, serviceId) => deleteService(serviceId));
// CCLI usage report: dates in, rows out (see getUsageReport / ccliReport.js).
ipcMain.handle('db-ccli-report', (event, from, to) => getUsageReport(from, to));

// Service Template IPC Handlers
ipcMain.handle('db-get-templates', () => getTemplates());
ipcMain.handle('db-save-template', (event, payload) => saveTemplate(payload.name, payload.items));
ipcMain.handle('db-delete-template', (event, templateId) => deleteTemplate(templateId));

// Presentation Deck IPC Handlers
ipcMain.handle('db-get-presentations', () => getPresentations());
ipcMain.handle('db-get-presentation', (event, id) => getPresentationDetails(id));
ipcMain.handle('db-save-presentation', (event, deck) => savePresentation(deck));
ipcMain.handle('db-delete-presentation', (event, id) => deletePresentation(id));

// Write to Media Team: notes stored in the app database.
ipcMain.handle('media-team-send', (event, entry) => saveMediaTeamMessage(entry || {}));
ipcMain.handle('media-team-list', () => getMediaTeamMessages());
ipcMain.handle('media-team-delete', (event, id) => { deleteMediaTeamMessage(id); return { ok: true }; });

// ---- Presentation media + export helpers ----
async function urlToDataUri(url) {
  try {
    if (!url) return null;
    if (url.startsWith('data:')) return url;
    if (url.startsWith('media://')) {
      // Resolves external-source entries too (lib/<hash>), not only copies in
      // userData — otherwise a PPTX export silently dropped library pictures.
      const filePath = librarySourcePath(url);
      if (!filePath) return null;
      return `data:${mediaMime(filePath)};base64,${fs.readFileSync(filePath).toString('base64')}`;
    }
    if (url.startsWith('file://')) {
      const filePath = fileURLToPath(url);
      if (!fs.existsSync(filePath)) return null;
      return `data:${mediaMime('x' + path.extname(filePath))};base64,${fs.readFileSync(filePath).toString('base64')}`;
    }
    if (/^https?:\/\//i.test(url)) {
      const res = await fetch(url, { headers: { 'User-Agent': 'KOGWorship/1.0' } });
      if (!res.ok) return null;
      const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
      const ab = await res.arrayBuffer();
      return `data:${contentType};base64,${Buffer.from(ab).toString('base64')}`;
    }
  } catch (_) {}
  return null;
}

function firstHex(value, fallback) {
  const m = String(value || '').match(/#[0-9a-fA-F]{6}/);
  return (m ? m[0] : fallback).replace('#', '');
}

ipcMain.handle('export-presentation-pptx', async (event, deck) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const safeName = String((deck && deck.title) || 'Presentation').replace(/[\\/:*?"<>|]/g, '_').trim() || 'Presentation';
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Export Presentation as PowerPoint',
      defaultPath: path.join(app.getPath('documents'), `${safeName}.pptx`),
      filters: [{ name: 'PowerPoint Presentation', extensions: ['pptx'] }]
    });
    if (canceled || !filePath) return { canceled: true };

    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_16x9';
    pptx.author = 'KOG Worship';
    pptx.title = safeName;
    const tex = String((deck && deck.title) || '');
    if (tex) pptx.subject = tex;

    const slides = (deck && deck.slides) || [];
    for (const s of slides) {
      const slide = pptx.addSlide();
      const bg = s.bg || {};
      const textColor = (s.textColor || '#FFFFFF').replace('#', '');
      const W = 10, H = 5.625;
      if (!bg.type || bg.type === 'color') {
        slide.background = { color: (bg.value || '#0B0F19').replace('#', '') };
      } else if (bg.type === 'gradient') {
        slide.background = { color: firstHex(bg.value, '#0B0F19') };
      } else {
        const data = await urlToDataUri(bg.value);
        if (data) slide.background = { data }; else slide.background = { color: '0B0F19' };
      }

      const layout = s.layout || 'title-bullets';
      const bullets = Array.isArray(s.bullets) ? s.bullets.filter(b => String(b).trim() !== '') : [];
      const PT = 720 / 1280; // design px -> points on a 10in-wide slide
      const IN = 10 / 1280;  // design px -> inches
      const rects = s.__rects;
      const alignOf = (r) => (r && r.align) || s.align || 'left';
      const valignOf = (r) => (r && r.v === 'center' ? 'middle' : 'top');

      // Layout image (drawn behind the text)
      if (layout === 'full-image' || layout === 'title-image') {
        const img = await urlToDataUri(s.image || bg.value);
        if (img) slide.addImage({ data: img, x: 0, y: 0, w: W, h: H });
      } else if (layout === 'image-left' || layout === 'image-right') {
        const img = await urlToDataUri(s.image || bg.value);
        if (img) {
          const iw = 4.6, ix = layout === 'image-left' ? 0 : W - 4.6;
          slide.addImage({ data: img, x: ix, y: 0, w: iw, h: H });
        }
      }

      if (rects) {
        // Free positioning: every text box uses the exact rect the user dragged in the editor.
        const put = (key, text, opts) => {
          const r = rects[key];
          if (!r || !String(text || '').trim()) return;
          slide.addText(String(text), { x: r.x * IN, y: r.y * IN, w: r.w * IN, h: r.h * IN, color: textColor, align: alignOf(r), valign: valignOf(r), ...opts });
        };
        if (layout !== 'quote') put('title', s.title, { fontSize: Math.round((s.titleSize || 42) * PT), bold: true });
        put('subtitle', s.subtitle, { fontSize: Math.round(Math.max(16, (s.bodySize || 24) * 0.85) * PT) });
        if (bullets.length && rects.bullets) {
          const r = rects.bullets;
          slide.addText(bullets.map(b => ({ text: String(b), options: { bullet: true, color: textColor, breakLine: true } })), { x: r.x * IN, y: r.y * IN, w: r.w * IN, h: r.h * IN, fontSize: Math.round((s.bodySize || 24) * PT), align: alignOf(r), valign: 'top', color: textColor });
        }
        const bodyText = s.body || (layout === 'quote' ? s.title : '');
        if (String(bodyText || '').trim() && rects.body) {
          const r = rects.body;
          slide.addText(String(bodyText), { x: r.x * IN, y: r.y * IN, w: r.w * IN, h: r.h * IN, fontSize: Math.round((layout === 'quote' ? (s.titleSize || 42) : (s.bodySize || 24)) * PT), italic: layout === 'quote', color: textColor, align: alignOf(r), valign: valignOf(r) });
        }
      } else {
        const addBullets = (x, y, w, h) => {
          if (!bullets.length && !(s.body || '').trim()) return;
          if (bullets.length) {
            slide.addText(bullets.map(b => ({ text: String(b), options: { bullet: true, color: textColor, breakLine: true } })), { x, y, w, h, fontSize: 20, align: 'left', valign: 'top' });
          } else {
            slide.addText(String(s.body), { x, y, w, h, fontSize: 20, color: textColor, align: 'left', valign: 'top' });
          }
        };
        if (layout === 'image-right' || layout === 'image-left') {
          const tx = layout === 'image-right' ? 0.4 : 5.0;
          slide.addText(s.title || '', { x: tx, y: 0.5, w: 4.6, h: 1.0, fontSize: 30, bold: true, color: textColor, align: 'left', valign: 'top' });
          addBullets(tx, 1.6, 4.6, 3.4);
        } else if (layout === 'full-image' || layout === 'title-image') {
          slide.addText(s.title || '', { x: 0.6, y: H - 2.0, w: W - 1.2, h: 1.4, fontSize: 40, bold: true, color: textColor, align: 'center', valign: 'bottom' });
        } else if (layout === 'title') {
          slide.addText(s.title || '', { x: 0.7, y: 1.6, w: W - 1.4, h: 1.4, fontSize: 46, bold: true, color: textColor, align: 'center', valign: 'middle' });
          if ((s.subtitle || '').trim()) slide.addText(s.subtitle, { x: 0.9, y: 3.1, w: W - 1.8, h: 0.9, fontSize: 22, color: textColor, align: 'center', valign: 'top' });
        } else if (layout === 'quote') {
          slide.addText(s.body || (bullets[0] || ''), { x: 0.9, y: 1.3, w: W - 1.8, h: 3.0, fontSize: 32, italic: true, color: textColor, align: 'center', valign: 'middle' });
        } else if (layout === 'blank') {
          // nothing
        } else {
          slide.addText(s.title || '', { x: 0.6, y: 0.5, w: W - 1.2, h: 1.0, fontSize: 34, bold: true, color: textColor, align: 'left', valign: 'top' });
          addBullets(0.7, 1.7, W - 1.4, 3.3);
        }
      }
    }

    await pptx.writeFile({ fileName: filePath });
    return { ok: true, filePath };
  } catch (e) {
    console.log('pptx export failed:', e.message);
    return { error: e.message };
  }
});

// An import failure has to be impossible to miss. The Presentations-list path
// has no status bar of its own, so returning the error quietly made a failed
// import look exactly like "nothing happened".
const failImport = async (win, error) => {
  electronLog.warn('[pptx] import failed:', error);
  try {
    const opts = {
      type: 'error',
      title: 'Import failed',
      message: 'Could not import that presentation.',
      detail: String(error || 'Unknown error.'),
      buttons: ['OK'],
      defaultId: 0,
    };
    if (win) await dialog.showMessageBox(win, opts);
    else await dialog.showMessageBox(opts);
  } catch (_) {}
  return { ok: false, error: String(error || 'Unknown error.') };
};

// Pick a presentation file, ask how to bring it in (exact images / editable
// text), read it. Image mode needs an installed suite — PowerPoint, WPS
// Presentation (COM), then LibreOffice (headless) — and falls back to text
// with an explanation when none is installed.
ipcMain.handle('pptx-import', async (event, opts) => {
  let tmpDir = null;
  let win = null;
  try {
    win = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Import presentation',
      filters: [{ name: 'Presentation', extensions: ['pptx', 'pptm', 'ppsx', 'ppt', 'pps', 'potx', 'odp', 'otp', 'dps'] }],
      properties: ['openFile'],
    });
    // showOpenDialog resolves with filePaths (array); showSaveDialog is the
    // one that returns a bare filePath. Reading it as filePath silently
    // reported every pick as a cancellation.
    const filePath = filePaths && filePaths[0];
    if (canceled || !filePath) return { canceled: true };
    electronLog.info('[pptx] picked:', filePath);

    // Ask how to import only once a file has actually been picked.
    let wantImages;
    if (opts && (opts.mode === 'image' || opts.mode === 'text')) {
      wantImages = opts.mode === 'image';
    } else {
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Import presentation',
        message: 'How should these slides be imported?',
        detail: 'As images keeps the design exactly as it appears, but the text cannot be edited afterwards.\n\nAs text rebuilds the slides in KOG styling so you can keep editing them — fonts and layout are not kept.\n\nImage import needs PowerPoint, WPS Presentation or LibreOffice installed; without one it falls back to text automatically.',
        buttons: ['As images (exact)', 'As text (editable)', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      if (choice.response === 2) return { canceled: true };
      wantImages = choice.response === 0;
    }
    electronLog.info('[pptx] mode:', wantImages ? 'images' : 'text');

    tmpDir = path.join(app.getPath('temp'), `kog-pptx-${Date.now()}`);
    const name = path.basename(filePath).replace(/\.[^.]+$/, '');

    if (wantImages) {
      // COM chain: Microsoft PowerPoint first, then WPS Presentation. Only a
      // missing suite moves on; a real failure (bad file) stops immediately.
      const img = await pptxExportImages(filePath, tmpDir, ['PowerPoint.Application', 'WPP.Application', 'KWPP.Application']);
      electronLog.info('[pptx] image export:', img.missing ? 'no COM office' : img.error ? ('failed - ' + img.error) : (img.files.length + ' slides'));
      if (!img.missing && !img.error) {
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const slides = [];
        for (let i = 0; i < img.files.length; i++) {
          const fileName = `pptx-${Date.now()}-${String(i + 1).padStart(3, '0')}.png`;
          fs.copyFileSync(path.join(tmpDir, img.files[i]), path.join(MEDIA_DIR, fileName));
          slides.push({ image: `media://kog-media/${encodeURIComponent(fileName)}` });
        }
        electronLog.info('[pptx] image slides:', slides.length);
        return { ok: true, mode: 'image', name, slides };
      }
      // No COM office (or COM failed): LibreOffice headless export opens
      // anything Impress opens — including .ppt/.odp/.dps that COM never saw.
      if (img.missing) {
        const lo = libreImportImages(filePath, tmpDir);
        if (lo && lo.files && lo.files.length) {
          electronLog.info('[pptx] LibreOffice image slides:', lo.files.length);
          fs.mkdirSync(MEDIA_DIR, { recursive: true });
          const slides = [];
          for (let i = 0; i < lo.files.length; i++) {
            const fileName = `pptx-${Date.now()}-${String(i + 1).padStart(3, '0')}.png`;
            fs.copyFileSync(path.join(tmpDir, lo.files[i]), path.join(MEDIA_DIR, fileName));
            slides.push({ image: `media://kog-media/${encodeURIComponent(fileName)}` });
          }
          return { ok: true, mode: 'image', provider: 'libreoffice', name, slides };
        }
        if (lo && lo.error) electronLog.info('[pptx] LibreOffice export failed - ' + lo.error);
      }
      {
        // Any image failure degrades to text rather than dead-ending — as long
        // as text can actually read the file.
        const t = await pptxReadText(filePath, tmpDir);
        if (t.ok) {
          electronLog.info('[pptx] fell back to text:', t.slides.length, 'slides');
          return { ok: true, mode: 'text', fellBack: true, name, slides: t.slides,
            reason: img.missing
              ? 'No slideshow app (PowerPoint, WPS Presentation or LibreOffice) is installed on this computer, so the slides were rebuilt as editable text.'
              : 'The slideshow app could not export those slides (' + String(img.error).slice(0, 160) + '), so they were rebuilt as editable text.' };
        }
        return failImport(win, img.error || t.error);
      }
    }

    const t = await pptxReadText(filePath, tmpDir);
    if (!t.ok) return failImport(win, t.error);
    electronLog.info('[pptx] text slides:', t.slides.length);
    return { ok: true, mode: 'text', name, slides: t.slides };
  } catch (e) {
    return failImport(win, (e && e.message) || 'Import failed.');
  } finally {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} }
  }
});

// ---- Downloadable backgrounds: search (Openverse, no key) + download into media library ----
ipcMain.handle('search-backgrounds', async (event, query) => {
  try {
    const q = encodeURIComponent(String(query || 'worship church').trim() || 'worship church');
    const res = await fetch(`https://api.openverse.org/v1/images/?q=${q}&page_size=18&mature=false`, {
      headers: { 'User-Agent': 'KOGWorship/1.0', 'Accept': 'application/json' }
    });
    if (!res.ok) return { error: `Search failed (HTTP ${res.status})` };
    const data = await res.json();
    const results = (data.results || [])
      .filter(r => r && (r.thumbnail || r.url))
      .map(r => ({ id: r.id, thumbnail: r.thumbnail || r.url, url: r.url, title: r.title || 'Background', creator: r.creator || '' }));
    return { results };
  } catch (e) {
    return { error: 'Search failed: ' + e.message };
  }
});

ipcMain.handle('download-background', async (event, payload) => {
  try {
    const url = payload && payload.url;
    if (!url) return { error: 'No image URL' };
    const res = await fetch(url, { headers: { 'User-Agent': 'KOGWorship/1.0' } });
    if (!res.ok) return { error: `Download failed (HTTP ${res.status})` };
    const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    const extMap = { 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp' };
    const ext = extMap[contentType] || '.jpg';
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    const ab = await res.arrayBuffer();
    fs.writeFileSync(path.join(MEDIA_DIR, fileName), Buffer.from(ab));
    const mediaUrl = `media://kog-media/${encodeURIComponent(fileName)}`;
    addMediaAsset(mediaUrl, 'image', String(payload.name || 'Background').slice(0, 80));
    return { url: mediaUrl, name: payload.name || 'Background' };
  } catch (e) {
    return { error: 'Download failed: ' + e.message };
  }
});

// ---------------- WEB SONG IMPORT: universal lyrics / chord chart extractor ----------------
const decodeHtmlEntities = (s) => String(s || '')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ').replace(/&#\d+;/g, ' ');

// Convert raw HTML into clean line-per-verse text (handles <br> + block tags as newlines)
function htmlToText(html) {
  let t = String(html || '');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/(?:p|div|li|h[1-6]|tr|td|section|article|blockquote|pre|figcaption|table|header|footer|dl|dt|dd|ul|ol|span)>/gi, '\n');
  t = t.replace(/<script[\s\S]*?<\/script>/gi, '\n')
       .replace(/<style[\s\S]*?<\/style>/gi, '\n')
       .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
       .replace(/<svg[\s\S]*?<\/svg>/gi, '\n')
       .replace(/<!--[\s\S]*?-->/g, '\n');
  t = t.replace(/<[^>]+>/g, ' ');
  t = decodeHtmlEntities(t);
  t = t.replace(/[ \t]+/g, ' ');
  t = t.split('\n').map(l => l.trim()).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

// Boilerplate / website-chrome lines that should never appear inside song text
const JUNK_LINES = [
  /^\s*(sign\s*in|log\s*in|logout|log\s*out|sign\s*up|create\s+(an\s+)?account)\b/i,
  /^\s*(accept|allow|customize)\s*(all\s+cookies|cookies|all)?\.?\s*$/i,
  /^\s*(cookie|cookies|privacy)\s*(policy|notice)?\s*$/i,
  /^\s*(subscribe|join|follow|share\b|share\s+on|tweet|pin\s+it|print\b|favorite|add\s+to\s+(favorites|circle)|report\s+(a\s+)?(problem|issue)|vote\b|upvote|downvote|donate)\b/i,
  /^\s*(you\s+may\s+also\s+like|recommended\s*(for\s+you)?|more\s+(from|like|songs)?\s*(from)?|related\s+(songs|artists|chords)|similar\s+songs|top\s+songs)\b/i,
  /^\s*(advertisement|sponsored|ad\b|ads\b|advertisement\s+scroll)\s*$/i,
  /^\s*was\s+this\s+helpful\s*\??$/i,
  /^\s*comments?\s*$/i,
  /^\s*this\s+(song|page|tab)\s*(is|are)?\s*(copyrighted|the\s+property)\b/i,
  /^\s*all\s+(rights\s+(reserved|belong|and\s+their)|lyrics\s+and\s+their)\b/i,
  /^\s*(we\s+do\s+not\s+claim|we\s+don.t\s+own|no\s+copyright\s+infringement)\b/i,
  /^\s*chord\s+diagram(s)?\b/i,
  /^\s*get\s+(the\s+)?(ultimate|pro|plus|premium|lifetime|access)\b/i,
  /^\s*upgrade\s*(to\s+)?(plus|pro|premium)?\b/i,
  /^\s*(transpose|capo\s+\d+|tuning)\b/i,
  /^\s*(request\s*(a\s+)?(song|tab|chords?))\b/i,
  /^\s*[\w'’-]+(?:\s+[\w'’-]+){0,6}\s+lyrics\s*$/i,
];

// Same line filters as before, but paragraph breaks survive: stanza
// detection in songParse.js splits plain lyrics into blocks on blank
// lines, and the old .filter(Boolean) welded every verse into one wall.
const cleanSongLines = (text) => {
  const out = [];
  for (const rawLine of String(text || '').split('\n')) {
    const l = rawLine.trim();
    if (!l) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (/^[a-g]?[\|*]?[\s\-0-9\|]{4,}$/.test(l)) continue;
    if (JUNK_LINES.some(r => r.test(l))) continue;
    if (/^[\s│|·•*_=+#~-]{3,}$/.test(l)) continue;
    if (!/^https?:\/\/\S+$/i.test(l)) out.push(l);
  }
  while (out.length && out[0] === '') out.shift();
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
};

// Return the inner HTML of a balanced <tag>...</tag> block starting at openIdx
function balancedTagContent(str, openIdx, tag = 'div') {
  let depth = 0;
  const re = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = openIdx;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m[0][1] === '/') depth--;
    else depth++;
    if (depth === 0) return str.slice(openIdx, m.index);
  }
  return null;
}

// Ultimate Guitar stores the actual tab in a js-store JSON blob
function extractUltimateGuitar(html) {
  const anchor = html.search(/class="js-store"/i);
  if (anchor === -1) return null;
  let json = null;
  const dataContent = html.slice(anchor, anchor + 500000).match(/data-content=(["'])([\s\S]*?)\1/);
  if (dataContent) {
    try { json = JSON.parse(decodeHtmlEntities(dataContent[2])); } catch (e) { json = null; }
  }
  if (!json) {
    const inner = balancedTagContent(html, anchor, 'div');
    if (inner) {
      const start = inner.search(/\{/);
      if (start !== -1) {
        try { json = JSON.parse(decodeHtmlEntities(inner.slice(start))); } catch (e) { json = null; }
      }
    }
  }
  if (!json) return null;
  // Current UG layout: store.page.data.tab_view — older layout: data.content.tab_view
  const tv =
    (json.store && json.store.page && json.store.page.data && json.store.page.data.tab_view) ||
    (json.data && json.data.content && json.data.content.tab_view) ||
    {};
  const content = (tv.wiki_tab && tv.wiki_tab.content) || (tv.tab && tv.tab.content);
  if (typeof content === 'string' && content.trim().length > 10) {
    return content
      .replace(/\[\/?tab\]/gi, '')
      .replace(/\[\/?ch\]/gi, '')
      .replace(/\r/g, '')
      .trim();
  }
  return null;
}

// Look for embedded structured lyrics (JSON-LD) used by many lyric sites
function extractJsonLdLyrics(html) {
  const blocks = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of blocks) {
    try {
      const obj = JSON.parse(m[1].trim());
      const queue = [obj];
      while (queue.length) {
        const node = queue.shift();
        if (!node || typeof node !== 'object') continue;
        for (const [key, value] of Object.entries(node)) {
          const k = key.toLowerCase();
          if ((k === 'lyrics' || k === 'parsedlyrics' || k === 'parsed_lyrics')) {
            if (typeof value === 'string') return value;
            if (value && typeof value === 'object' && typeof value.text === 'string') return value.text;
          }
          if (Array.isArray(value)) queue.push(...value);
          else if (value && typeof value === 'object') queue.push(value);
        }
      }
    } catch (e) { /* keep searching */ }
  }
  return null;
}

// ---------- Generic extraction v2: page-aware, title-driven ----------
// Page <title> / OG metadata — used to identify the true song container.
function extractPageMeta(html) {
  const meta = { title: '', ogTitle: '', description: '' };
  const t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (t) meta.title = decodeHtmlEntities(t[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const og = /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i.exec(html)
    || /<meta\b[^>]*content=["']([^"']*)["'][^>]*property=["']og:title["']/i.exec(html);
  if (og) meta.ogTitle = decodeHtmlEntities(og[1]).replace(/\s+/g, ' ').trim();
  const d = /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(html)
    || /<meta\b[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(html);
  if (d) meta.description = decodeHtmlEntities(d[1]).replace(/\s+/g, ' ').trim();
  return meta;
}

// "Song Title - SiteName" / "Song Title | Site" -> "Song Title"
function cleanPageTitle(title, host) {
  if (!title) return '';
  const parts = title.replace(/\s+/g, ' ').trim().split(/\s+[-–—|•]\s+/).map(p => p.trim()).filter(Boolean);
  const hostWord = (host || '').replace(/^www\./i, '').split('.')[0].toLowerCase();
  if (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    const looksLikeSite = /\.(com|net|org|io|tv|co|ly|ph)\b/i.test(last) || (hostWord && last.includes(hostWord));
    if (looksLikeSite) parts.pop();
  }
  const cleaned = parts.join(' - ').trim();
  return cleaned.length > 100 ? cleaned.slice(0, 100) : cleaned;
}

const TITLE_STOP = new Set(['lyrics','lyric','songs','song','chords','chord','tab','tabs','music','official','video','with','karaoke','cover','live','full','and','the','of','to','remix','feat','ft','new','best','top']);
function titleTokens(title) {
  return (title || '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !TITLE_STOP.has(w));
}

// Remove obvious non-song chrome so "related lyrics" blocks can't win.
const CHROME_CONTAINER = /<(?:ul|div|section|aside|footer|nav)\b[^>]*(?:class|id)=["'][^"']*(?:comment|related|recommended|similar|share|social|sidebar|widget|popular|trending|more-|you-may|you-might|even-more|next-|prev-|breadcrumb|copyright|menu|nav-|bottom-|footer-|loop|recent-|latest-)[^"']*["'][^>]*>[\s\S]*?<\/(?:ul|div|section|aside|footer|nav)>/gi;
function stripSongChrome(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ')
    .replace(/<(?:header|footer|aside|nav)\b[^>]*>[\s\S]*?<\/(?:header|footer|aside|nav)>/gi, ' ')
    .replace(CHROME_CONTAINER, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

// Stop extraction at blocks that start listing other artists / songs.
const RELATED_HEADING = /^\s*(related\s*(songs|lyrics|posts|tabs|guitar)?|more\s*(from|lyrics|songs|tabs)?|you\s+may\s+also\s+like|recommended\s*(for)?(\s+you)?|similar\s*songs?|popular\s*(songs|lyrics|posts)?|top\s*(songs|lyrics|posts)?|next\s*(song|lyrics|chords?)?|previous\s*(song|lyrics|chords?)?|recent\s*(posts|lyrics|songs)?|other\s*(songs|lyrics|posts)?|latest\s*(lyrics|songs|posts)?|tags?\b|post\s*navigation|leave\s+a\s+comment|\d+\s*comments?|random\s*(song|post|lyrics)?)\b.*$/i;
function cutRelatedTail(text) {
  const lines = text.split('\n');
  const n = lines.length;
  for (let i = Math.floor(n * 0.25); i < n; i++) {
    if (RELATED_HEADING.test(lines[i])) return lines.slice(0, i).join('\n').trim();
  }
  return text;
}

function stripLeadingTitleLine(text, titleStr) {
  if (!titleStr || !text) return text;
  const first = text.split('\n')[0];
  if (first.length > 60) return text;
  const norm = s => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const a = norm(first), b = norm(titleStr);
  if (!a || !b) return text;
  if (a === b) return text.split('\n').slice(1).join('\n').trim();
  const words = a.split(' ');
  if (words.length <= 6 && words.some(w => w.length > 2 && b.includes(w))) {
    const hit = words.filter(w => w.length > 2 && b.includes(w)).length;
    if (hit >= Math.min(2, words.length)) return text.split('\n').slice(1).join('\n').trim();
  }
  return text;
}

// Editorial/intro sentences that can appear before the actual lyrics.
const LEAD_EDITORIAL = /(is not a word|here is(\s+(a|one|our|the|another|a+|-|a|one))?|titled|another philippine|means\s|was written|this\b[\s\S]*\bsong\b|you can|below is|the origin|subscribe|please share|comment|and recording|version of the|all rights|the asidors|new collections|like this reading)/i;

// Skip intro paragraphs so extraction starts at the real song text.
function trimLyricLead(text, titleStr) {
  const tokens = titleTokens(titleStr);
  const lines = text.split('\n');
  if (!tokens.length) return text;
  const n = Math.min(lines.length, 25);
  for (let i = 0; i < n; i++) {
    const ln = lines[i];
    if (ln.length >= 90 || /^https?:\/\//i.test(ln)) continue;
    const lower = ln.toLowerCase();
    if (!tokens.some(t => lower.includes(t))) continue;
    if (LEAD_EDITORIAL.test(lower)) continue;
    return lines.slice(i).join('\n');
  }
  return text;
}

// Extract lyrics / chords from the most promising generic content container.
// Prefers <article>/<main>, scores by line count, and awards a big bonus to
// the container that contains the page title's distinctive words — so it picks
// THE song instead of a sidebar / related-lyrics block on small lyric blogs.
function extractGenericContainer(html, titleStr) {
  const tokens = titleTokens(titleStr);
  const searchable = stripSongChrome(html);
  const re = /<(div|section|article|main)\b[^>]*(?:class|id)=["'][^"']*(?:lyric|lyrics|song|songs|content|entry|article-content|post|song_content|songText|music|text|article)[^"']*["'][^>]*>/gi;
  let m;
  let best = null;
  while ((m = re.exec(searchable)) !== null) {
    const tag = m[1];
    const inner = balancedTagContent(searchable, m.index, tag);
    if (!inner) continue;
    const raw = htmlToText(inner);
    let text = cleanSongLines(raw);
    if (!text || text.length < 30 || text.startsWith('{')) continue;
    text = cutRelatedTail(text);
    if (!text || text.length < 30) continue;
    const stripped = stripLeadingTitleLine(text, titleStr);
    if (stripped) text = stripped;
    const lead = trimLyricLead(text, titleStr);
    if (lead) text = lead;
    const lines = text.split('\n').length;
    let score = lines;
    const lower = text.toLowerCase();
    if (tokens.length) {
      const hits = tokens.filter(t => lower.includes(t)).length;
      const ratio = hits / tokens.length;
      score += ratio >= 0.75 ? 60 : ratio >= 0.4 ? 25 : ratio > 0 ? 8 : 0;
    }
    if (tag === 'article' || tag === 'main') score += 15;
    if (lines > 140) score -= Math.floor((lines - 140) / 40) * 10;
    if (!best || score > best.score) best = { text, score };
  }
  return best ? best.text : null;
}

ipcMain.handle('fetch-song-url', async (event, url) => {
  try {
    if (!/^https?:\/\//i.test(url || '')) {
      return { error: 'Invalid URL. Make sure it starts with http:// or https://' };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    clearTimeout(timeout);
    if (!res.ok) return { error: `Page returned status ${res.status}` };
    const html = await res.text();
    let host = '';
    try { host = new URL(url).hostname; } catch (e) { host = ''; }
    const meta = extractPageMeta(html);

    // Channel 1: site-specific minor extraction for chord chart sources
    let text = null;
    let source = 'page';
    if (/ultimate-guitar\.com$/i.test(host)) { const t = extractUltimateGuitar(html); if (t) { text = t; source = 'Ultimate Guitar'; } }
    if (!text && /genius\.com$/i.test(host)) {
      const parts = [];
      const gRe = /<div\b[^>]*data-lyrics-container="true"[^>]*>/gi;
      let gMatch;
      while ((gMatch = gRe.exec(html)) !== null) {
        const inner = balancedTagContent(html, gMatch.index, 'div');
        if (inner) { const t = cleanSongLines(htmlToText(inner)); if (t) parts.push(t); }
      }
      if (parts.length) { text = parts.join('\n\n'); source = 'Genius'; }
    }
    if (!text && /azlyrics\.com$/i.test(host)) {
      const s = html.indexOf('<!-- start of lyrics -->');
      const e = html.indexOf('<!-- end of lyrics -->');
      if (s !== -1 && e !== -1 && e > s) {
        const t = cleanSongLines(htmlToText(html.slice(s, e)));
        if (t) { text = t; source = 'AZLyrics'; }
      }
    }

    // Channel 2: structured data (Covers many lyric sites transparently)
    if (!text) { const t = extractJsonLdLyrics(html); if (t) { text = t; source = 'Song text (structured data)'; } }

    // Channel 3: generic containers, title-aware so it picks THE song
    // (not a sidebar / related-lyrics block) even on small lyric blogs.
    if (!text) { const t = extractGenericContainer(html, meta.ogTitle || meta.title); if (t) { text = t; source = 'Song text (auto-located)'; } }

    // Channel 4: whole page stripped of navigation chrome
    if (!text) {
      const body = html
        .replace(/<script[\s\S]*?<\/script>/gi, '\n')
        .replace(/<style[\s\S]*?<\/style>/gi, '\n')
        .replace(/<form[\s\S]*?<\/form>/gi, '\n')
        .replace(/<ul\b[^>]*(?:class|id)=["'][^"']*(?:menu|nav)[^"']*["'][^>]*>[\s\S]*?<\/ul>/gi, '\n');
      let t = cutRelatedTail(cleanSongLines(htmlToText(stripSongChrome(body))));
      t = stripLeadingTitleLine(t, meta.ogTitle || meta.title);
      t = trimLyricLead(t, meta.ogTitle || meta.title);
      if (t) { text = t; source = 'Full page (best effort)'; }
    }

    if (!text) return { error: 'No readable lyrics or chord chart found on that page.' };
    if (text.length < 20) return { error: 'That page has too little song text to import.' };
    return { text, source, title: (meta.ogTitle || meta.title) ? cleanPageTitle(meta.ogTitle || meta.title, host) : null };
  } catch (err) {
    return { error: `Could not reach that page: ${err.message}` };
  }
});

ipcMain.handle('fetch-scripture', async (event, { reference, translation = 'kjv' } = {}) => {
  try {
    if (!reference || !/^[a-zA-Z0-9\s:.\- ,]+$/.test(reference)) {
      return { error: 'Enter a valid passage, e.g. John 3:16 or Psalm 23.' };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(`https://bible-api.com/${encodeURIComponent(reference)}?translation=${encodeURIComponent(translation)}`, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return { error: `Could not find that passage (${res.status}). Try "John 3:16".` };
    const data = await res.json();
    if (!data.text || !data.verses) return { error: 'No text returned for that reference.' };
    const text = data.verses
      .map(v => `${v.verse} ${(v.text || '').replace(/^(\s*)/, '')}`)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      reference: data.reference || reference,
      translation: data.translation_name || translation.toUpperCase(),
      text
    };
  } catch (err) {
    return { error: `Scripture lookup failed: ${err.message}` };
  }
});

// --- OFFLINE BIBLE LIBRARY (downloaded translations cached locally) ---
const BIBLE_DIR = path.join(app.getPath('userData'), 'bible');
const BIBLE_CATALOG_URL = 'https://api.getbible.net/v2/translations.json';

// Only offer versions useful for the Philippines: English + Philippine-language Bibles.
const BIBLE_PH_ABBREVS = new Set(['tagalog', 'tausug', 'cebuano', 'hiligaynon', 'iloko', 'bikol', 'waray', 'ceb', 'hil', 'tgl']);
function bibleKeep(entry) {
  return entry.langCode === 'en' || BIBLE_PH_ABBREVS.has(entry.abbrev);
}

// --- BEBLIA FALLBACK SOURCE (open XML Bible archive on GitHub) ---
// Used for Philippine-language versions that getbible does not carry, e.g. Cebuano RCPV/APSD.
const BEBLIA_BASE_URL = 'https://raw.githubusercontent.com/Beblia/Holy-Bible-XML-Format/master/';

const BIBLE_BOOK_NAMES = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
  '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah',
  'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah',
  'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah', 'Nahum',
  'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts',
  'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians',
  '1 Thessalonians', '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews',
  'James', '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation'
];

const BIBLE_BOOK_ABBREVS = [
  'Gen', 'Exo', 'Lev', 'Num', 'Deu', 'Jos', 'Jdg', 'Rut', '1Sa', '2Sa', '1Ki', '2Ki', '1Ch', '2Ch',
  'Ezr', 'Neh', 'Est', 'Job', 'Psa', 'Pro', 'Ecc', 'Sng', 'Isa', 'Jer', 'Lam', 'Eze', 'Dan', 'Hos',
  'Joe', 'Amo', 'Oba', 'Jon', 'Mic', 'Nah', 'Hab', 'Zep', 'Hag', 'Zec', 'Mal', 'Mat', 'Mar', 'Luk',
  'Jhn', 'Act', 'Rom', '1Co', '2Co', 'Gal', 'Eph', 'Php', 'Col', '1Th', '2Th', '1Ti', '2Ti', 'Tit',
  'Phm', 'Heb', 'Jas', '1Pe', '2Pe', '1Jn', '2Jn', '3Jn', 'Jud', 'Rev'
];

// Localized display names for the 66 canonical books, keyed by language code.
// Beblia XML files only carry the canonical book number, so the name is supplied here.
// Sources: the published book lists of each translation (YouVersion / eBible).
const BIBLE_BOOK_NAMES_BY_LANG = {
  ceb: [
    'Genesis', 'Exodo', 'Levitico', 'Numeros', 'Deuteronomio', 'Josue', 'Mga Maghuhukom', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Mga Hari', '2 Mga Hari', '1 Cronicas', '2 Cronicas', 'Esdras', 'Nehemias',
    'Ester', 'Job', 'Mga Salmo', 'Mga Panultihon', 'Ecclesiastes', 'Awit sa mga Awit', 'Isaias', 'Jeremias',
    'Mga Pagbangotan', 'Ezequiel', 'Daniel', 'Oseas', 'Joel', 'Amos', 'Abdias', 'Jonas', 'Miqueas', 'Nahum',
    'Habacuc', 'Sofonias', 'Hageo', 'Zacarias', 'Malaquias', 'Mateo', 'Marcos', 'Lucas', 'Juan', 'Mga Buhat',
    'Mga Taga-Roma', '1 Mga Taga-Corinto', '2 Mga Taga-Corinto', 'Mga Taga-Galacia', 'Mga Taga-Efeso',
    'Mga Taga-Filipos', 'Mga Taga-Colosas', '1 Mga Taga-Tesalonica', '2 Mga Taga-Tesalonica', '1 Timoteo',
    '2 Timoteo', 'Tito', 'Filemon', 'Mga Hebreo', 'Santiago', '1 Pedro', '2 Pedro', '1 Juan', '2 Juan',
    '3 Juan', 'Judas', 'Gipadayag'
  ],
  tl: [
    'Genesis', 'Exodo', 'Levitico', 'Mga Bilang', 'Deuteronomio', 'Josue', 'Mga Hukom', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Mga Hari', '2 Mga Hari', '1 Mga Cronica', '2 Mga Cronica', 'Ezra', 'Nehemias',
    'Ester', 'Job', 'Mga Awit', 'Mga Kawikaan', 'Ang Mangangaral', 'Ang Awit ni Solomon', 'Isaias', 'Jeremias',
    'Mga Panaghoy', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadias', 'Jonas', 'Mikas', 'Nahum',
    'Habakuk', 'Zefanias', 'Hagai', 'Zacarias', 'Malakias', 'Mateo', 'Marcos', 'Lucas', 'Juan', 'Mga Gawa',
    'Mga Taga-Roma', '1 Mga Taga-Corinto', '2 Mga Taga-Corinto', 'Mga Taga-Galacia', 'Mga Taga-Efeso',
    'Mga Taga-Filipos', 'Mga Taga-Colosas', '1 Mga Taga-Tesalonica', '2 Mga Taga-Tesalonica', '1 Timoteo',
    '2 Timoteo', 'Tito', 'Filemon', 'Mga Hebreo', 'Santiago', '1 Pedro', '2 Pedro', '1 Juan', '2 Juan',
    '3 Juan', 'Judas', 'Pahayag'
  ],
  ilo: [
    'Genesis', 'Exodo', 'Levitico', 'Numero', 'Deuteronomio', 'Josue', 'Uk-ukom', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Ar-ari', '2 Ar-ari', '1 Cronicas', '2 Cronicas', 'Ezra', 'Nehemias',
    'Ester', 'Job', 'Dagiti Salmo', 'Dagiti Proverbio', 'Eclesiastes', 'Kanta ni Solomon', 'Isaias', 'Jeremias',
    'Dungdung-aw', 'Ezekiel', 'Daniel', 'Oseas', 'Joel', 'Amos', 'Obadias', 'Jonas', 'Mikias', 'Nahum',
    'Habakuk', 'Sofonias', 'Haggeo', 'Zacarias', 'Malakias', 'San Mateo', 'San Marcos', 'San Lucas', 'San Juan',
    'Dagiti Aramid', 'Taga-Roma', '1 Taga-Corinto', '2 Taga-Corinto', 'Taga-Galacia', 'Taga-Efeso',
    'Taga-Filipos', 'Taga-Colosas', '1 Taga-Tesalonica', '2 Taga-Tesalonica', '1 Timoteo', '2 Timoteo',
    'Tito', 'Filemon', 'Hebreo', 'Santiago', '1 Pedro', '2 Pedro', '1 Juan', '2 Juan', '3 Juan', 'San Judas',
    'Paltiing'
  ],
  hil: [
    'Genesis', 'Exodo', 'Levitico', 'Numeros', 'Deuteronomio', 'Josue', 'Mga Hukom', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Mga Hari', '2 Mga Hari', '1 Mga Cronica', '2 Mga Cronica', 'Esdras', 'Nehemias',
    'Ester', 'Job', 'Mga Salmo', 'Mga Hulobaton', 'Ang Manugwali', 'Ang Amba sang Mga Ambahanon', 'Isaias',
    'Jeremias', 'Mga Panalambiton', 'Ezequiel', 'Daniel', 'Oseas', 'Joel', 'Amos', 'Abdias', 'Jonas', 'Miqueas',
    'Nahum', 'Habakuk', 'Sofonias', 'Hageo', 'Zacarias', 'Malaquias', 'Mateo', 'Marcos', 'Lucas', 'Juan',
    'Mga Binuhatan', 'Mga Taga-Roma', '1 Mga Taga-Corinto', '2 Mga Taga-Corinto', 'Mga Taga-Galacia',
    'Mga Taga-Efeso', 'Mga Taga-Filipos', 'Mga Taga-Colosas', '1 Mga Taga-Tesalonica', '2 Mga Taga-Tesalonica',
    '1 Timoteo', '2 Timoteo', 'Tito', 'Filemon', 'Mga Hebreo', 'Santiago', '1 Pedro', '2 Pedro', '1 Juan',
    '2 Juan', '3 Juan', 'Judas', 'Bugna'
  ],
  pam: [
    'Genesis', 'Exodo', 'Levitico', 'Ding Bilang', 'Deuteronomio', 'Josue', 'Ukum', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Ari', '2 Ari', '1 Cronica', '2 Cronica', 'Ezra', 'Nehemias',
    'Ester', 'Job', 'Ding Dalit', 'Ding Kasebian', 'Ecclesiastes', 'Ing Malagung Diling Kanta', 'Isaias',
    'Jeremias', 'Ding Tagulele', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadias', 'Jonas', 'Mikeas',
    'Nahum', 'Habakuk', 'Zepania', 'Hageo', 'Zacarias', 'Malakias', 'Mateo', 'Marcos', 'Lucas', 'Juan',
    'Ding Dapat', 'Roma', '1 Corinto', '2 Corinto', 'Galacia', 'Efeso', 'Filipos', 'Colosas', '1 Tesalonica',
    '2 Tesalonica', '1 Timoteo', '2 Timoteo', 'Tito', 'Filemon', 'Hebreo', 'Santiago', '1 Pedro', '2 Pedro',
    '1 Juan', '2 Juan', '3 Juan', 'Judas', 'Kapahayagan'
  ],
  war: [
    'Genesis', 'Exodo', 'Levitico', 'Numero', 'Deuteronomio', 'Josue', 'Mga Maghurukom', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Hadi', '2 Hadi', '1 Cronicas', '2 Cronicas', 'Esdras', 'Nehemias',
    'Ester', 'Job', 'Mga Salmo', 'Mga Darahonon', 'Ecclesiastes', 'Kanta han mga Kanta', 'Isaias', 'Jeremias',
    'Pagnguyngoy', 'Ezequiel', 'Daniel', 'Oseas', 'Joel', 'Amos', 'Abdias', 'Jonas', 'Miqueas', 'Nahum',
    'Habacuc', 'Sofonias', 'Hageo', 'Zacarias', 'Malaquias', 'Mateo', 'Marcos', 'Lucas', 'Juan', 'Mga Buhat',
    'Mga Taga-Roma', '1 Mga Taga-Corinto', '2 Mga Taga-Corinto', 'Mga Taga-Galacia', 'Mga Taga-Efeso',
    'Mga Taga-Filipos', 'Mga Taga-Colosas', '1 Mga Taga-Tesalonica', '2 Mga Taga-Tesalonica', '1 Timoteo',
    '2 Timoteo', 'Tito', 'Filemon', 'Hebreo', 'Santiago', '1 Pedro', '2 Pedro', '1 Juan', '2 Juan', '3 Juan',
    'Judas', 'Ginpadayag'
  ]
};

function localizedBookName(langCode, nr) {
  const table = BIBLE_BOOK_NAMES_BY_LANG[langCode];
  return (table && table[nr - 1]) || BIBLE_BOOK_NAMES[nr - 1] || `Book ${nr}`;
}

// `file` points at a Beblia XML; `size` is an offline estimate shown before download.
const BEBLIA_CATALOG = [
  { abbrev: 'esv', source: 'beblia', file: 'EnglishESVBible.xml', name: 'English Standard Version (ESV)', lang: 'English', langCode: 'en', code: 'ESV', size: '4.7 MB', copyright: '© Crossway' },
  { abbrev: 'niv', source: 'beblia', file: 'EnglishNIVBible.xml', name: 'New International Version (NIV)', lang: 'English', langCode: 'en', code: 'NIV', size: '4.8 MB', copyright: '© Biblica, Inc' },
  { abbrev: 'nkjv', source: 'beblia', file: 'EnglishNKJBible.xml', name: 'New King James Version (NKJV)', lang: 'English', langCode: 'en', code: 'NKJV', size: '4.9 MB', copyright: '© Thomas Nelson' },
  { abbrev: 'ceb1917', source: 'beblia', file: 'CebuanoBible.xml', name: 'Cebuano Ang Biblia (1917)', lang: 'Cebuano', langCode: 'ceb', code: 'CBV', size: '5.8 MB', copyright: 'Public domain' },
  { abbrev: 'cebrcpv', source: 'beblia', file: 'CebuanoRCPVBible.xml', name: 'Cebuano Ang Bag-ong Maayong Balita Biblia (RCPV, 1999)', lang: 'Cebuano', langCode: 'ceb', code: 'RCPV', size: '5.1 MB', copyright: '© 1999 Philippine Bible Society' },
  { abbrev: 'ceb99', source: 'beblia', file: 'Cebuano1999Bible.xml', name: 'Cebuano Maayong Balita Biblia (1999)', lang: 'Cebuano', langCode: 'ceb', code: 'MBBCEB99', size: '5.1 MB', copyright: '© 1999 Philippine Bible Society' },
  { abbrev: 'ceb2011', source: 'beblia', file: 'Cebuano2011Bible.xml', name: 'Cebuano Ang Biblia (2011)', lang: 'Cebuano', langCode: 'ceb', code: 'ABCEB', size: '5.5 MB', copyright: '© 2011 Philippine Bible Society' },
  { abbrev: 'cebapsd', source: 'beblia', file: 'CebuanoAPSDBible.xml', name: 'Cebuano Ang Pulong sa Dios (APD/APSD)', lang: 'Cebuano', langCode: 'ceb', code: 'APD', size: '5.4 MB', copyright: '© Biblica, Inc' },
  { abbrev: 'tgl1905', source: 'beblia', file: 'TagalogBible.xml', name: 'Tagalog Ang Biblia (1905/1982)', lang: 'Tagalog', langCode: 'tl', code: 'TLAB', size: '5.7 MB', copyright: '© Philippine Bible Society, 1982' },
  { abbrev: 'tgl2001', source: 'beblia', file: 'Tagalog2001Bible.xml', name: 'Tagalog Ang Biblia (2001)', lang: 'Tagalog', langCode: 'tl', code: 'ABTAG01', size: '5.5 MB', copyright: '© Philippine Bible Society, 2001' },
  { abbrev: 'tglmbb05', source: 'beblia', file: 'Tagalog2005Bible.xml', name: 'Tagalog Magandang Balita Biblia (2005)', lang: 'Tagalog', langCode: 'tl', code: 'MBB', size: '5.0 MB', copyright: '© 2005 Philippine Bible Society' },
  { abbrev: 'tglmbb12', source: 'beblia', file: 'Tagalog2012Bible.xml', name: 'Tagalog Magandang Balita Biblia (2012)', lang: 'Tagalog', langCode: 'tl', code: 'MBB12', size: '5.0 MB', copyright: '© Philippine Bible Society' },
  { abbrev: 'tglmbb05r', source: 'beblia', file: 'TagalogRevised2005Bible.xml', name: 'Tagalog Magandang Balita Biblia (Revised, 2005)', lang: 'Tagalog', langCode: 'tl', code: 'MBBR', size: '5.0 MB', copyright: '© 2005 Philippine Bible Society' },
  { abbrev: 'tgltlba', source: 'beblia', file: 'TagalogTLBABible.xml', name: 'Tagalog Ang Biblia (TLBA)', lang: 'Tagalog', langCode: 'tl', code: 'TLBA', size: '5.6 MB', copyright: '' },
  { abbrev: 'tgldios', source: 'beblia', file: 'Tagalog2015Bible.xml', name: 'Tagalog Ang Salita ng Dios (2015)', lang: 'Tagalog', langCode: 'tl', code: 'ASD', size: '5.3 MB', copyright: '© Biblica, Inc' },
  { abbrev: 'ilo1996', source: 'beblia', file: 'IlokanoBible.xml', name: 'Ilokano Ti Baro a Naimbag a Damag Biblia (1996)', lang: 'Ilokano', langCode: 'ilo', code: 'IBNBD', size: '4.9 MB', copyright: '© 1996 Philippine Bible Society' },
  { abbrev: 'ilo1973', source: 'beblia', file: 'Ilokano1973Bible.xml', name: 'Ilokano Ti Biblia (1973)', lang: 'Ilokano', langCode: 'ilo', code: 'ILO73', size: '5.4 MB', copyright: '© 1973 Philippine Bible Society' },
  { abbrev: 'hil1982', source: 'beblia', file: 'IlonggoBible.xml', name: 'Hiligaynon Ang Biblia (1982)', lang: 'Hiligaynon', langCode: 'hil', code: 'HLG', size: '5.5 MB', copyright: '© 1982 Philippine Bible Society' },
  { abbrev: 'hil2012', source: 'beblia', file: 'Ilonggo2012Bible.xml', name: 'Hiligaynon Maayong Balita nga Biblia (2012)', lang: 'Hiligaynon', langCode: 'hil', code: 'MBBHIL', size: '5.5 MB', copyright: '© 2012 Philippine Bible Society' },
  { abbrev: 'hilapd', source: 'beblia', file: 'IlonggoAPDBible.xml', name: 'Hiligaynon Ang Pulong sa Dios (APD)', lang: 'Hiligaynon', langCode: 'hil', code: 'APD', size: '5.5 MB', copyright: '© Biblica, Inc' },
  { abbrev: 'pampanga94', source: 'beblia', file: 'PampangaBible.xml', name: 'Kapampangan Ing Mayap a Balita Biblia (1994)', lang: 'Kapampangan', langCode: 'pam', code: 'PMPV', size: '5.2 MB', copyright: '© Philippine Bible Society' },
  { abbrev: 'waray84', source: 'beblia', file: 'WarayBible.xml', name: 'Waray Baraan nga Biblia (1984)', lang: 'Waray', langCode: 'war', code: 'MBBSAM', size: '5.5 MB', copyright: '© Philippine Bible Society, 1984' }
];

function decodeXmlEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanBibleText(raw) {
  const stripped = String(raw).replace(/<[^>]*>/g, ' ').replace(/\[[a-z]{1,2}\d?\]/g, ' ');
  return decodeXmlEntities(stripped).replace(/\s+/g, ' ').trim();
}

// Convert Beblia's flat XML into the same shape as a getbible translation file.
function parseBebliaXml(xml, meta) {
  const books = [];
  const testamentRe = /<testament\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/testament>/gi;
  let t;
  while ((t = testamentRe.exec(xml))) {
    const bookRe = /<book\s+number="(\d+)"[^>]*>([\s\S]*?)<\/book>/gi;
    let b;
    while ((b = bookRe.exec(t[2]))) {
      const nr = Number(b[1]);
      const name = localizedBookName(meta.langCode, nr);
      const chapters = [];
      const chapterRe = /<chapter\s+number="(\d+)"[^>]*>([\s\S]*?)<\/chapter>/gi;
      let c;
      while ((c = chapterRe.exec(b[2]))) {
        const chapterNr = Number(c[1]);
        const verses = [];
        const verseRe = /<verse\s+number="(\d+)"[^>]*>([\s\S]*?)<\/verse>/gi;
        let v;
        while ((v = verseRe.exec(c[2]))) {
          const text = cleanBibleText(v[2]);
          if (text) verses.push({ chapter: chapterNr, verse: Number(v[1]), name: `${name} ${chapterNr}:${v[1]}`, text });
        }
        chapters.push({ chapter: chapterNr, name: `${name} ${chapterNr}`, verses });
      }
      books.push({ nr, name, chapters });
    }
  }
  books.sort((a, b) => a.nr - b.nr);
  return { translation: meta.name, abbreviation: meta.code, books };
}

let onlineCatalog = null; // full list of all translations available on getbible
let onlineCatalogAt = 0;
const bibleSizeCache = new Map(); // abbrev -> formatted size string

async function bibleFileSize(abbrev) {
  if (bibleSizeCache.has(abbrev)) return bibleSizeCache.get(abbrev);
  try {
    // Short budget: this feeds a best-effort size label, never the list
    // itself — a slow network must not hold the Bible library hostage.
    const res = await fetch(`https://api.getbible.net/v2/${abbrev}.json`, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    const bytes = Number(res.headers.get('content-length')) || 0;
    const size = bytes ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : '';
    bibleSizeCache.set(abbrev, size);
    return size;
  } catch (_) { return ''; }
}

// Fetch the complete list of translations available online, cached for 1 hour,
// filtered to English + Philippine versions. Short timeout: on a slow or
// missing network this must fall back to the bundled catalog fast instead of
// hanging the Bible library for half a minute. Concurrent callers share one
// in-flight fetch instead of stampeding the API.
let catalogFlight = null;
async function getBibleCatalog() {
  if (onlineCatalog && Date.now() - onlineCatalogAt < 3600000) return onlineCatalog;
  if (catalogFlight) return catalogFlight;
  catalogFlight = (async () => {
    try {
      const res = await fetch(BIBLE_CATALOG_URL, { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const dict = await res.json();
      const online = Object.keys(dict || {}).map(k => {
        const e = dict[k] || {};
        return {
          abbrev: k,
          source: 'getbible',
          name: e.translation || e.description || k,
          lang: e.language || e.lang || '',
          langCode: e.lang || '',
          code: e.abbreviation || k,
          description: e.description || '',
        };
      }).filter(bibleKeep);
      const seen = new Set(online.map(e => e.abbrev));
      const merged = [...online, ...BEBLIA_CATALOG.filter(b => !seen.has(b.abbrev))]
        .sort((a, b) => a.name.localeCompare(b.name));
      if (merged.length) { onlineCatalog = merged; onlineCatalogAt = Date.now(); }
      }
    } catch (_) {}
    return onlineCatalog || BIBLE_FALLBACK_CATALOG;
  })();
  try {
    return await catalogFlight;
  } finally {
    catalogFlight = null;
  }
}

// Instant catalog for entry lookups (books / chapter / search / resolve /
// download start): bundled data answers immediately while a refresh fills
// the cache in the background. The fallback already carries every Beblia
// entry (with langCode), and anything unknown is getbible-shaped anyway —
// exactly what every caller assumes — so nothing waits on the network.
function getBibleCatalogSync() {
  if (onlineCatalog && Date.now() - onlineCatalogAt < 3600000) return onlineCatalog;
  getBibleCatalog().catch(() => {});
  const seen = new Set(BIBLE_FALLBACK_CATALOG.map((e) => e.abbrev));
  return [...BIBLE_FALLBACK_CATALOG, ...BEBLIA_CATALOG.filter((b) => !seen.has(b.abbrev))]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// Fallback if offline: still list English + Philippine versions we know exist.
const BIBLE_FALLBACK_CATALOG = [
  { abbrev: 'kjv', name: 'King James Version (KJV)', lang: 'English', langCode: 'en', code: 'KJV' },
  { abbrev: 'web', name: 'World English Bible (WEB)', lang: 'English', langCode: 'en', code: 'WEB' },
  { abbrev: 'asv', name: 'American Standard Version (ASV)', lang: 'English', langCode: 'en', code: 'ASV' },
  { abbrev: 'basicenglish', name: 'Basic English Bible (BBE)', lang: 'English', langCode: 'en', code: 'BBE' },
  { abbrev: 'akjv', name: 'American King James Version (AKJV)', lang: 'English', langCode: 'en', code: 'AKJV' },
  { abbrev: 'douayrheims', name: 'Douay-Rheims', lang: 'English', langCode: 'en', code: 'DRA' },
  { abbrev: 'wb', name: "Webster's Bible", lang: 'English', langCode: 'en', code: 'WBT' },
  { abbrev: 'ylt', name: "Young's Literal Translation (YLT)", lang: 'English', langCode: 'en', code: 'YLT' },
  { abbrev: 'tyndale', name: 'William Tyndale Bible', lang: 'English', langCode: 'en', code: 'TYNDALE' },
  { abbrev: 'weymouth', name: 'Weymouth NT', lang: 'English', langCode: 'en', code: 'WEY' },
  { abbrev: 'wycliffe', name: 'Wycliffe Bible', lang: 'English', langCode: 'en', code: 'WYC' },
  { abbrev: 'tagalog', name: 'Ang Dating Biblia (1905)', lang: 'Tagalog', langCode: 'tl', code: 'ADB' },
  ...BEBLIA_CATALOG
];

// Cache parsed translations in memory so chapter lookups are fast after first read
const bibleCache = new Map();
function bibleFilePath(abbrev) { return path.join(BIBLE_DIR, `${abbrev}.json`); }

function loadBibleTranslation(abbrev) {
  if (bibleCache.has(abbrev)) return bibleCache.get(abbrev);
  const file = bibleFilePath(abbrev);
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  bibleCache.set(abbrev, data);
  return data;
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function findBibleEntry(abbrev) {
  const catalog = getBibleCatalogSync();
  return catalog.find(e => e.abbrev === abbrev) || null;
}

ipcMain.handle('scripture-list-bibles', async () => {
  if (!fs.existsSync(BIBLE_DIR)) fs.mkdirSync(BIBLE_DIR, { recursive: true });
  const catalog = await getBibleCatalog();
  // Everything local resolves synchronously — installed flags, on-disk sizes
  // and book counts (parsed translations stay cached after the first read).
  // Remote download sizes are best-effort inside a short budget: the list
  // returns on time regardless, and stragglers land in the size cache for
  // the next visit instead of stalling this one.
  const base = catalog.map((b) => {
    let installed = false;
    let fileSize = 0;
    try {
      const st = fs.statSync(bibleFilePath(b.abbrev));
      if (st.isFile()) { installed = true; fileSize = st.size; }
    } catch { /* not installed */ }
    let books = 0;
    if (installed) {
      try { books = (loadBibleTranslation(b.abbrev)?.books || []).length; } catch { books = 0; }
    }
    return {
      ...b,
      installed,
      fileSize,
      size: installed
        ? `${(fileSize / (1024 * 1024)).toFixed(1)} MB`
        : (b.source === 'beblia' ? (b.size || '') : (bibleSizeCache.get(b.abbrev) || '')),
      books,
    };
  });
  const need = base.filter((b) => !b.installed && b.source !== 'beblia' && !b.size);
  if (need.length) {
    const fill = mapWithConcurrency(need, 6, async (b) => {
      try { b.size = await bibleFileSize(b.abbrev); } catch { b.size = ''; }
    });
    await Promise.race([fill, new Promise((r) => setTimeout(r, 1200))]);
  }
  return base;
});

ipcMain.handle('scripture-download-bible', async (event, abbrev) => {
  if (!/^[a-zA-Z0-9_-]{1,30}$/.test(String(abbrev || ''))) return { error: 'Unknown translation.' };
  if (!fs.existsSync(BIBLE_DIR)) fs.mkdirSync(BIBLE_DIR, { recursive: true });
  const target = bibleFilePath(abbrev) + '.part';
  const entry = await findBibleEntry(abbrev);
  const source = entry && entry.source === 'beblia' ? 'beblia' : 'getbible';
  const url = source === 'beblia' && entry.file
    ? BEBLIA_BASE_URL + entry.file
    : `https://api.getbible.net/v2/${abbrev}.json`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!res.ok) return { error: `Download failed (${res.status}).` };
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send('scripture-download-progress', { abbrev, progress: total ? received / total : 0, loaded: received, total });
      }
    }
    let buf;
    if (source === 'beblia') {
      const parsed = parseBebliaXml(Buffer.concat(chunks).toString('utf8'), entry);
      if (!parsed.books.length) return { error: 'Could not read that Bible file.' };
      buf = Buffer.from(JSON.stringify(parsed));
    } else {
      buf = Buffer.concat(chunks);
    }
    fs.writeFileSync(target, buf);
    fs.renameSync(target, bibleFilePath(abbrev));
    bibleCache.delete(abbrev);
    if (event.sender && !event.sender.isDestroyed()) {
      event.sender.send('scripture-download-progress', { abbrev, progress: 1, done: true });
    }
    return { ok: true, size: buf.length };
  } catch (err) {
    if (fs.existsSync(target)) { try { fs.unlinkSync(target); } catch (_) {} }
    return { error: `Download failed: ${err.message}` };
  }
});

ipcMain.handle('scripture-delete-bible', (event, abbrev) => {
  const file = bibleFilePath(abbrev);
  if (fs.existsSync(file)) { try { fs.unlinkSync(file); } catch (_) {} }
  bibleCache.delete(abbrev);
  return { ok: true };
});

// Full Google Fonts family catalog for the Countdown font picker. Fetched
// once per session through the main process (the renderer cannot read the
// metadata endpoint directly: it sends no CORS header). The picker has a
// bundled fallback list, so an offline run still offers its common families.
let googleFontsCache = null;
ipcMain.handle('fonts-google-list', async () => {
  if (googleFontsCache) return googleFontsCache;
  try {
    const res = await fetch('https://fonts.google.com/metadata/fonts', {
      headers: { 'User-Agent': 'KOGWorship/1.0', 'Accept': 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { error: `Font list failed (HTTP ${res.status})` };
    const raw = await res.text();
    const data = JSON.parse(raw.replace(/^\)\]\}'\s*/, ''));
    const fonts = (data.familyMetadataList || [])
      .filter((f) => f && f.family && (!Array.isArray(f.subsets) || f.subsets.includes('latin')) && f.category !== 'Icons')
      .map((f) => ({ family: String(f.family), category: String(f.category || 'sans-serif') }))
      .sort((a, b) => a.family.localeCompare(b.family));
    if (!fonts.length) return { error: 'Font list was empty.' };
    googleFontsCache = { fonts };
    return googleFontsCache;
  } catch (e) {
    return { error: (e && e.message) || 'Could not load the Google Fonts list.' };
  }
});

// Books list from an installed translation (66 canonical books, OT first 39)
ipcMain.handle('scripture-books', async (event, abbrev) => {
  const bible = loadBibleTranslation(abbrev);
  if (!bible) return { error: 'Translation not installed. Download it first.' };
  const entry = await findBibleEntry(abbrev);
  const lang = entry && entry.source === 'beblia' ? entry.langCode : null;
  const totalChapters = { ot: 0, nt: 0 };
  const books = bible.books.map((b, i) => {
    const isNT = i >= 39;
    const count = b.chapters ? b.chapters.length : 0;
    if (isNT) totalChapters.nt += count; else totalChapters.ot += count;
    return { nr: b.nr, name: lang ? localizedBookName(lang, b.nr) : b.name, abbr: BIBLE_BOOK_ABBREVS[i] || b.name.slice(0, 3), chapters: count, testament: isNT ? 'nt' : 'ot' };
  });
  return { translation: bible.translation, abbreviation: bible.abbreviation, books, totalChapters };
});

// A single chapter from an installed translation
ipcMain.handle('scripture-chapter', async (event, abbrev, bookNr, chapterNr) => {
  const bible = loadBibleTranslation(abbrev);
  if (!bible) return { error: 'Translation not installed. Download it first.' };
  const book = bible.books.find(b => b.nr === Number(bookNr));
  if (!book) return { error: 'Book not found.' };
  const entry = await findBibleEntry(abbrev);
  const lang = entry && entry.source === 'beblia' ? entry.langCode : null;
  const ch = (book.chapters || []).find(c => Number(c.chapter) === Number(chapterNr));
  if (!ch) return { error: 'Chapter not found.' };
  return {
    translation: bible.translation,
    abbreviation: bible.abbreviation,
    bookIndex: book.nr,
    book: lang ? localizedBookName(lang, book.nr) : book.name,
    chapter: Number(ch.chapter),
    verses: (ch.verses || []).map(v => ({ verse: Number(v.verse), text: v.text })),
    prev: chapterNr > 1 ? Number(chapterNr) - 1 : null,
    next: chapterNr < (book.chapters.length) ? Number(chapterNr) + 1 : null,
    totalChapters: book.chapters.length
  };
});

// Keyword search across an installed translation
ipcMain.handle('scripture-search', async (event, abbrev, query, limit = 40) => {
  const bible = loadBibleTranslation(abbrev);
  if (!bible) return { error: 'Translation not installed. Download it first.' };
  const entry = await findBibleEntry(abbrev);
  const lang = entry && entry.source === 'beblia' ? entry.langCode : null;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { results: [] };
  const results = [];
  for (const book of bible.books) {
    if (results.length >= limit) break;
    const bookName = lang ? localizedBookName(lang, book.nr) : book.name;
    for (const ch of (book.chapters || [])) {
      for (const v of (ch.verses || [])) {
        if ((v.text || '').toLowerCase().includes(q)) {
          results.push({ bookIndex: book.nr, book: bookName, chapter: Number(ch.chapter), verse: Number(v.verse), ref: `${bookName} ${ch.chapter}:${v.verse}`, text: v.text });
          if (results.length >= limit) break;
        }
      }
      if (results.length >= limit) break;
    }
  }
  return { results };
});

// Parse a direct reference like "John 3:16", "Psalm 23" or "1 Peter 1:5"
// against an installed translation. Numbered books (1–3 …) parse correctly;
// anything that is not a reference returns an error so the renderer can
// fall back to the keyword search.
ipcMain.handle('scripture-resolve', async (event, abbrev, reference) => {
  const bible = loadBibleTranslation(abbrev);
  if (!bible) return { error: 'Translation not installed. Download it first.' };
  const entry = await findBibleEntry(abbrev);
  const lang = entry && entry.source === 'beblia' ? entry.langCode : null;
  const nameOf = (b) => (lang ? localizedBookName(lang, b.nr) : b.name);
  const raw = String(reference || '').trim();
  const parsed = parseReference(raw);
  if (!parsed) return { error: 'Enter a reference like John 3:16 or Psalm 23.' };
  const book = bible.books.find(b => matchBook([nameOf(b), b.name, BIBLE_BOOK_NAMES[b.nr - 1]], parsed));
  if (!book) return { error: `Book "${raw}" not found.` };
  return {
    bookIndex: book.nr,
    book: nameOf(book),
    chapter: parsed.chapter || 1,
    verse: parsed.verse || null,
    totalChapters: (book.chapters || []).length
  };
});

ipcMain.handle('app-info', () => {
  // Storage accounting for Settings → Application (best-effort: any stat
  // failure yields 0, never a throw — this runs on every Settings visit).
  let dbBytes = 0;
  let bibleBytes = 0;
  try { dbBytes = fs.statSync(path.join(app.getPath('userData'), 'kog-worship.db')).size || 0; } catch {}
  try {
    if (fs.existsSync(BIBLE_DIR)) {
      for (const f of fs.readdirSync(BIBLE_DIR)) {
        try { bibleBytes += fs.statSync(path.join(BIBLE_DIR, f)).size || 0; } catch {}
      }
    }
  } catch {}
  return {
    version: app.getVersion(),
    userData: app.getPath('userData'),
    mediaDir: MEDIA_DIR,
    dbPath: path.join(app.getPath('userData'), 'kog-worship.db'),
    storage: { dbBytes, bibleBytes },
  };
});

ipcMain.handle('open-data-folder', () => shell.openPath(app.getPath('userData')));

// Settings → Diagnostic log: reveal the electron-log file itself.
ipcMain.handle('open-log-file', () => shell.openPath(path.join(app.getPath('userData'), 'logs', 'main.log')));

// Settings → Website / What's New: external links through an allowlist, so
// renderer clicks can never be turned into an open-arbitrary-URL primitive.
ipcMain.handle('open-external', (event, url) => {
  try {
    const u = new URL(String(url || ''));
    if ((u.protocol === 'https:' && /(^|\.)github\.com$/.test(u.hostname))) {
      return shell.openExternal(u.toString());
    }
    return 'Blocked: only github.com links may open from Settings.';
  } catch (e) {
    return String((e && e.message) || e);
  }
});

// --- LAN REMOTE IPC ---
ipcMain.handle('lan-info', () => lanInfoWithQr());
ipcMain.handle('lan-start', async () => { await startLan(); return lanInfoWithQr(); });
ipcMain.handle('lan-stop', async () => { lan.stop(); return lanInfoWithQr(); });
ipcMain.handle('lan-new-pin', async () => { lan.regeneratePin(); return lanInfoWithQr(); });
ipcMain.handle('lan-revoke', async () => { lan.revokeAll(); return lanInfoWithQr(); });
// Pick which adapter the phone links point at. Needed when a machine has two
// plausible networks (wired + hotspot, dual NIC, a VPN that must be used):
// detection gets it right the overwhelming majority of the time, but the
// operator must be able to override it, and the choice is remembered.
ipcMain.handle('lan-set-address', async (_e, address) => { lan.setPreferredAddress(address); return lanInfoWithQr(); });

// --- GEMINI KEY: bring your own ------------------------------------------
// The key never ships in the installer (it would be public). It lives in
// userData\.env, which the startup loader at the top of this file reads.
const GEMINI_KEY_NAME = 'GEMINI_API_KEY';
const userEnvPath = () => path.join(app.getPath('userData'), '.env');

const readUserEnv = () => {
  try {
    if (!fs.existsSync(userEnvPath())) return {};
    const out = {};
    for (const line of fs.readFileSync(userEnvPath(), 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1);
    }
    return out;
  } catch { return {}; }
};

const writeUserEnv = (vars) => {
  try {
    const current = readUserEnv();
    Object.assign(current, vars);
    fs.mkdirSync(path.dirname(userEnvPath()), { recursive: true });
    fs.writeFileSync(userEnvPath(), Object.entries(current).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    return true;
  } catch (e) {
    electronLog.warn('[gemini] could not write userData/.env:', e.message);
    return false;
  }
};

const rawGeminiKey = () =>
  String(process.env[GEMINI_KEY_NAME] || '').trim().replace(/^["']|["']$/g, '');

const geminiStatus = () => {
  const raw = rawGeminiKey();
  return { hasKey: raw.length >= 20, masked: raw ? `${raw.slice(0, 6)}…${raw.slice(-4)}` : '' };
};

ipcMain.handle('gemini-status', () => geminiStatus());

ipcMain.handle('gemini-set-key', async (event, key) => {
  const clean = String(key || '').trim().replace(/^["']|["']$/g, '');
  if (clean.length < 20 || /\s/.test(clean)) {
    return { ...geminiStatus(), error: 'That does not look like an API key.' };
  }
  // Save to disk first, then update the live env so it takes effect without
  // restarting the app.
  if (!writeUserEnv({ [GEMINI_KEY_NAME]: clean })) {
    return { ...geminiStatus(), error: 'Could not save to the app data folder.' };
  }
  process.env[GEMINI_KEY_NAME] = clean;
  return geminiStatus();
});

ipcMain.handle('gemini-clear-key', async () => {
  // Writing an EMPTY value instead of deleting the file is deliberate: the
  // startup loader reads userData/.env before the local dev .env, and dotenv
  // never overwrites a key that already exists — so an empty value also
  // suppresses a dev .env, meaning "cleared" actually stays cleared.
  writeUserEnv({ [GEMINI_KEY_NAME]: '' });
  delete process.env[GEMINI_KEY_NAME];
  return geminiStatus();
});

ipcMain.handle('gemini-test-key', async () => {
  const raw = rawGeminiKey();
  if (raw.length < 20) return { ok: false, error: 'No API key set.' };
  try {
    const ai = new GoogleGenAI({ apiKey: raw });
    const r = await ai.models.generateContent({
      model: 'gemini-3.6-flash',
      contents: 'Reply with the single word OK.',
    });
    const text = String(r.text || '').trim();
    return { ok: !!text, error: text ? '' : 'The key returned nothing — check that it is active.' };
  } catch (e) {
    const msg = String((e && e.message) || 'Request failed.').slice(0, 220);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('db-export', async () => {
  const data = exportLibrary();
  const { filePath } = await dialog.showSaveDialog({ title: 'Export Song Library', defaultPath: 'kog-library-backup.json', filters: [{ name: 'JSON Files', extensions: ['json'] }] });
  if (filePath) {
    fs.writeFileSync(filePath, data);
    return true;
  }
  return false;
});

// Selected-songs backup for laptop-to-laptop transfer: same JSON shape as a
// full backup (the regular Import accepts it), plus the list of local media
// files referenced so the operator knows what else to copy.
ipcMain.handle('db-export-songs', async (event, ids) => {
  const { json, count, media } = exportSongs(ids);
  if (!count) return { ok: false, error: 'No songs found for those ids.' };
  const stamp = new Date().toISOString().split('T')[0];
  const { filePath } = await dialog.showSaveDialog({ title: `Export ${count} song${count === 1 ? '' : 's'}`, defaultPath: `kog-songs-${stamp}.json`, filters: [{ name: 'JSON Files', extensions: ['json'] }] });
  if (!filePath) return { ok: false, canceled: true };
  fs.writeFileSync(filePath, json);
  return { ok: true, count, media };
});

ipcMain.handle('db-import', async () => {
  const { filePaths } = await dialog.showOpenDialog({ title: 'Import Song Library', filters: [{ name: 'JSON Files', extensions: ['json'] }], properties: ['openFile'] });
  if (filePaths && filePaths[0]) {
    const data = fs.readFileSync(filePaths[0], 'utf8');
    const ok = importLibrary(data);
    // A restore from another machine lands paths this computer may not have:
    // audit once so the Media tab names exactly which entries need a relink.
    if (ok) { try { auditMediaSources({ force: true }); } catch {} }
    return ok;
  }
  return false;
});
