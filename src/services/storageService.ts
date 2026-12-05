import type {
  CustomEqCurve,
  DspState,
  LimySettings,
  RecentSearchEntry,
  ThemePreference,
  Track,
  UserPlaylist,
} from '../types/music';
import {
  isTauriDesktop,
  nativeClearDiskCache,
  nativeGetDiskCacheStats,
  nativeKvGet,
  nativeKvSet,
  nativeSaveUserPlaylists,
  nativeSetAlwaysOnTop,
} from './nativeBridge';

const STORAGE_KEYS = {
  COLOR_SCHEME: 'color-scheme',
  LIKED: 'limy_liked_songs_v1',
  PLAYLISTS: 'limy_user_playlists_v1',
  SETTINGS: 'limy_settings_v3',
  DSP: 'limy_dsp_state_v2',
  CUSTOM_EQ: 'limy_custom_eq_curves_v1',
  RECENT_SEARCHES: 'limy_recent_searches_v1',
  RECENT_PLAYED: 'limy_recent_played_v1',
  LAST_QUEUE: 'limy_last_queue_v1',
  CACHED_META: 'limy_cached_meta_v1',
};

function readInitialThemePreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.COLOR_SCHEME);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Ignore
  }
  return 'dark';
}

export const DEFAULT_SETTINGS: LimySettings = {
  theme: 'dark',
  language: 'en',
  autoplaySimilar: true,
  doubleClickAction: 'play',
  startupContext: 'resume',
  pauseOnDeviceChange: true,
  preferYtdlp: true,
  ytdlpPath: 'yt-dlp',
  autoCachePlayedTracks: true,
  discordRpc: false,
  showExplicitBadges: true,
  enableOverlay: false,
  overlayPosition: 'top-right',
  autoShowOnMinimize: false,
  alwaysOnTop: true,
};

export const DEFAULT_DSP_STATE: DspState = {
  eqEnabled: true,
  activePreset: 'Flat',
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  speed: 1.0,
  pitch: 0.0,
  linkSpeedToPitch: false,
  keepAcrossTracks: true,
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  const serialized = JSON.stringify(value);
  try {
    localStorage.setItem(key, serialized);
  } catch {
    // Ignore quota errors
  }
  void nativeKvSet(key, serialized);
}

export async function hydrateFromNativeSqlite(): Promise<{
  liked?: Track[];
  playlists?: UserPlaylist[];
  settings?: LimySettings;
  dsp?: DspState;
}> {
  const [likedRaw, plRaw, setRaw, dspRaw] = await Promise.all([
    nativeKvGet(STORAGE_KEYS.LIKED),
    nativeKvGet(STORAGE_KEYS.PLAYLISTS),
    nativeKvGet(STORAGE_KEYS.SETTINGS),
    nativeKvGet(STORAGE_KEYS.DSP),
  ]);

  const out: {
    liked?: Track[];
    playlists?: UserPlaylist[];
    settings?: LimySettings;
    dsp?: DspState;
  } = {};

  if (plRaw !== null) {
    const playlists = JSON.parse(plRaw);
    if (!Array.isArray(playlists) || !playlists.every(
      (p) => p && typeof p.id === 'string' && typeof p.title === 'string' && Array.isArray(p.tracks)
    )) {
      throw new Error('The saved playlists could not be read.');
    }
    out.playlists = playlists;
  }

  try {
    if (likedRaw) out.liked = JSON.parse(likedRaw);
    if (setRaw) out.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(setRaw) };
    if (dspRaw) {
      const parsed = JSON.parse(dspRaw);
      out.dsp = {
        ...DEFAULT_DSP_STATE,
        eqEnabled: Boolean(parsed.eqEnabled ?? true),
        activePreset: String(parsed.activePreset || 'Flat'),
        eqGains:
          Array.isArray(parsed.eqGains) && parsed.eqGains.length === 10
            ? parsed.eqGains
            : [...DEFAULT_DSP_STATE.eqGains],
        speed: Number(parsed.speed || 1.0),
        pitch: Number(parsed.pitch || 0.0),
        linkSpeedToPitch: Boolean(parsed.linkSpeedToPitch),
        keepAcrossTracks: Boolean(parsed.keepAcrossTracks ?? true),
      };
    }
  } catch {
    // Ignore
  }
  return out;
}

export function resolveEffectiveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

export function applyThemeToDocument(pref: ThemePreference): 'dark' | 'light' {
  const resolved = resolveEffectiveTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    const meta = document.querySelector('meta[name="color-scheme"]') as HTMLMetaElement | null;
    if (meta) {
      meta.content = pref === 'system' ? 'light dark' : pref;
    }
  }
  try {
    if (pref === 'system') {
      localStorage.removeItem(STORAGE_KEYS.COLOR_SCHEME);
    } else {
      localStorage.setItem(STORAGE_KEYS.COLOR_SCHEME, pref);
    }
  } catch {
    // Ignore
  }
  return resolved;
}

export function loadSettings(): LimySettings {
  const saved = readJson<Partial<LimySettings>>(STORAGE_KEYS.SETTINGS, {});
  const theme = saved.theme || readInitialThemePreference();
  return { ...DEFAULT_SETTINGS, ...saved, theme };
}

export function saveSettings(settings: LimySettings): void {
  writeJson(STORAGE_KEYS.SETTINGS, settings);
  applyThemeToDocument(settings.theme);
  if (settings.enableOverlay) {
    void nativeSetAlwaysOnTop(settings.alwaysOnTop);
  }
}

export function loadDspState(): DspState {
  const saved = readJson<Partial<DspState>>(STORAGE_KEYS.DSP, {});
  const gains =
    Array.isArray(saved.eqGains) && saved.eqGains.length === 10
      ? saved.eqGains
      : DEFAULT_DSP_STATE.eqGains;
  return { ...DEFAULT_DSP_STATE, ...saved, eqGains: [...gains] };
}

export function saveDspState(dsp: DspState): void {
  writeJson(STORAGE_KEYS.DSP, dsp);
}

export function loadCustomEqCurves(): CustomEqCurve[] {
  return readJson<CustomEqCurve[]>(STORAGE_KEYS.CUSTOM_EQ, []);
}

export function saveCustomEqCurves(curves: CustomEqCurve[]): void {
  writeJson(STORAGE_KEYS.CUSTOM_EQ, curves);
}

export function loadRecentSearches(): RecentSearchEntry[] {
  return readJson<RecentSearchEntry[]>(STORAGE_KEYS.RECENT_SEARCHES, []);
}

export function saveRecentSearches(items: RecentSearchEntry[]): void {
  writeJson(STORAGE_KEYS.RECENT_SEARCHES, items.slice(0, 14));
}

export function pushRecentSearchTrack(track: Track): RecentSearchEntry[] {
  const cur = loadRecentSearches().filter(
    (it) => !(it.kind === 'track' && it.track.id === track.id)
  );
  const entry: RecentSearchEntry = {
    kind: 'track',
    id: `tr-${track.id}`,
    track,
    timestamp: Date.now(),
  };
  const next: RecentSearchEntry[] = [entry, ...cur].slice(0, 14);
  saveRecentSearches(next);
  return next;
}

export function pushRecentSearchQuery(query: string): RecentSearchEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return loadRecentSearches();
  const cur = loadRecentSearches().filter(
    (it) => !(it.kind === 'query' && it.query.toLowerCase() === trimmed.toLowerCase())
  );
  const entry: RecentSearchEntry = {
    kind: 'query',
    id: `q-${trimmed.toLowerCase()}`,
    query: trimmed,
    timestamp: Date.now(),
  };
  const next: RecentSearchEntry[] = [entry, ...cur].slice(0, 14);
  saveRecentSearches(next);
  return next;
}

export function loadRecentPlayedTracks(): Track[] {
  return readJson<Track[]>(STORAGE_KEYS.RECENT_PLAYED, []);
}

export function saveRecentPlayedTracks(tracks: Track[]): void {
  writeJson(STORAGE_KEYS.RECENT_PLAYED, tracks.slice(0, 16));
}

export function pushRecentPlayedTrack(track: Track): Track[] {
  const cur = loadRecentPlayedTracks().filter((t) => t.id !== track.id);
  const next = [track, ...cur].slice(0, 16);
  writeJson(STORAGE_KEYS.RECENT_PLAYED, next);
  return next;
}

export function loadLikedTracks(): Track[] {
  return readJson<Track[]>(STORAGE_KEYS.LIKED, []);
}

export function saveLikedTracks(tracks: Track[]): void {
  writeJson(STORAGE_KEYS.LIKED, tracks);
}

export function loadUserPlaylists(): UserPlaylist[] {
  return readJson<UserPlaylist[]>(STORAGE_KEYS.PLAYLISTS, []);
}

export async function saveUserPlaylists(playlists: UserPlaylist[]): Promise<void> {
  const serialized = JSON.stringify(playlists);
  if (isTauriDesktop()) {
    await nativeSaveUserPlaylists(playlists);
    try {
      localStorage.setItem(STORAGE_KEYS.PLAYLISTS, serialized);
    } catch {
      // SQLite holds the complete playlist even when the webview mirror is full.
    }
    return;
  }
  localStorage.setItem(STORAGE_KEYS.PLAYLISTS, serialized);
}

export function loadLastQueueState(): {
  queue: Track[];
  currentIndex: number;
  volume: number;
} | null {
  return readJson(STORAGE_KEYS.LAST_QUEUE, null);
}

export function saveLastQueueState(state: {
  queue: Track[];
  currentIndex: number;
  volume: number;
}): void {
  writeJson(STORAGE_KEYS.LAST_QUEUE, {
    queue: state.queue.slice(0, 60),
    currentIndex: state.currentIndex,
    volume: state.volume,
  });
}

const DB_NAME = 'limy_audio_db';
const DB_VERSION = 1;
const STORE_BLOBS = 'audio_blobs';

function openAudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putAudioBlob(key: string, blob: Blob): Promise<void> {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAudioBlob(key: string): Promise<Blob | null> {
  try {
    const db = await openAudioDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(key);
      req.onsuccess = () => resolve((req.result as Blob) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteAudioBlob(key: string): Promise<void> {
  try {
    const db = await openAudioDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      tx.objectStore(STORE_BLOBS).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export function loadCachedTracksMeta(): Track[] {
  return readJson<Track[]>(STORAGE_KEYS.CACHED_META, []);
}

export function saveCachedTracksMeta(tracks: Track[]): void {
  writeJson(STORAGE_KEYS.CACHED_META, tracks);
}

export async function registerCachedTrack(track: Track, audioUrl?: string): Promise<Track[]> {
  const current = loadCachedTracksMeta();
  const exists = current.some((t) => t.id === track.id);
  let blobKey = track.localBlobKey;

  if (audioUrl && !blobKey) {
    const fetchUrl = audioUrl.startsWith('/api/')
      ? audioUrl
      : `/api/audio-proxy?url=${encodeURIComponent(audioUrl)}`;
    try {
      const res = await fetch(fetchUrl);
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 1024) {
          blobKey = `cache-${track.id}`;
          await putAudioBlob(blobKey, blob);
        }
      }
    } catch {
      // Metadata-cached entry
    }
  }

  const entry: Track = {
    ...track,
    localBlobKey: blobKey,
    cachedAt: Date.now(),
  };

  const updated = exists
    ? current.map((t) => (t.id === track.id ? entry : t))
    : [entry, ...current].slice(0, 200);
  saveCachedTracksMeta(updated);
  return updated;
}

export async function clearAllCachedAudio(): Promise<void> {
  await nativeClearDiskCache();
  const cached = loadCachedTracksMeta();
  for (const item of cached) {
    if (item.localBlobKey?.startsWith('cache-')) {
      await deleteAudioBlob(item.localBlobKey);
    }
  }
  saveCachedTracksMeta([]);
}

export async function estimateStorageUsageBytes(): Promise<number> {
  const nativeStats = await nativeGetDiskCacheStats();
  if (nativeStats && nativeStats.bytes > 0) {
    return nativeStats.bytes;
  }
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') return est.usage;
    }
  } catch {
    // Ignore
  }
  return 0;
}
