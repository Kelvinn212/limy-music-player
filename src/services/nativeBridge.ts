import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  AlbumItem,
  ArtistItem,
  PublicPlaylistItem,
  UserPlaylist,
  Track,
} from '../types/music';

let cachedStreamPort: number | null = null;
let portProbePromise: Promise<number | null> | null = null;

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
}

export function getKnownStreamServerPort(): number | null {
  return cachedStreamPort;
}

export async function nativeGetStreamServerPort(): Promise<number | null> {
  if (cachedStreamPort) return cachedStreamPort;
  if (portProbePromise) return portProbePromise;

  portProbePromise = (async () => {
    if (isTauriDesktop()) {
      try {
        const port = await invoke<number>('get_stream_server_port');
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          cachedStreamPort = port;
          return port;
        }
      } catch (error) {
        console.error('[proxy] Failed to get the local audio server port', error);
      }
      return null;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 450);
    try {
      const res = await fetch('http://127.0.0.1:38471/health', { signal: ctrl.signal });
      if (res.ok && (await res.json()).ok === true) {
        cachedStreamPort = 38471;
        return 38471;
      }
    } catch {
      // Browser preview also works with its own /api endpoints.
    } finally {
      clearTimeout(timer);
    }
    return null;
  })();

  const resolved = await portProbePromise;
  if (!resolved) portProbePromise = null;
  return resolved;
}

// Kick off port discovery immediately on module load
if (typeof window !== 'undefined') {
  void nativeGetStreamServerPort();
}

export function buildProxiedImageUrl(opts: {
  url?: string;
  title?: string;
  artist?: string;
  videoId?: string;
}): string {
  const raw = opts.url || '';
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return raw;

  const port = cachedStreamPort;
  if (port) {
    const params = new URLSearchParams();
    if (raw) params.set('url', raw);
    if (opts.title) params.set('title', opts.title);
    if (opts.artist) params.set('artist', opts.artist);
    if (opts.videoId) params.set('vid', opts.videoId);
    return `http://127.0.0.1:${port}/img?${params.toString()}`;
  }

  if (raw) {
    return `/api/image-proxy?url=${encodeURIComponent(raw)}`;
  }
  return '';
}

export function nativePrefetchStreams(videoIds: string[]): void {
  const clean = videoIds.filter((v) => v && v.length >= 8).slice(0, 5);
  if (clean.length === 0 || !isTauriDesktop()) return;
  invoke('prefetch_streams', { videoIds: clean }).catch(() => {});
}

export async function nativeYtmSearch(query: string): Promise<{
  tracks: Track[];
  artists: ArtistItem[];
  albums: AlbumItem[];
  playlists: PublicPlaylistItem[];
} | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke('ytm_search', { query });
  } catch {
    return null;
  }
}

export async function nativeYtmSearchSuggestions(query: string): Promise<string[]> {
  if (!isTauriDesktop()) return [];
  try {
    const list = await invoke<string[]>('ytm_search_suggestions', { query });
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function nativeYtmHome(): Promise<{
  listeningRightNow: Track[];
  jumpBackIn: Track[];
} | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke('ytm_home');
  } catch {
    return null;
  }
}

export async function nativeYtmSimilar(seed: string): Promise<Track[] | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke('ytm_similar', { seed });
  } catch {
    return null;
  }
}

export async function nativeEnrichTrackDurations(videoIds: string[]): Promise<Record<string, number>> {
  if (!isTauriDesktop() || videoIds.length === 0) return {};
  try {
    return await invoke('enrich_track_durations', { videoIds });
  } catch (error) {
    console.warn('[duration] Metadata enrichment failed', error);
    return {};
  }
}

export async function nativeRecordTrackDuration(videoId: string, durationSeconds: number): Promise<number | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke('record_track_duration', { videoId, durationSeconds });
  } catch (error) {
    console.warn('[duration] Could not save media duration', error);
    return null;
  }
}

export async function nativeYtmCollection(
  kind: 'artist' | 'album' | 'playlist',
  id: string
): Promise<{
  title: string;
  subtitle: string;
  artwork: string;
  tracks: Track[];
  albums?: AlbumItem[];
} | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke('ytm_collection', { kind, id });
  } catch {
    return null;
  }
}

export interface NativeRawLyrics {
  trackId: string;
  sourceName: string;
  syncedLrc: string | null;
  plainLyrics: string | null;
  instrumental: boolean;
}

export async function nativeFetchLyrics(track: Track): Promise<NativeRawLyrics | null> {
  if (!isTauriDesktop()) return null;
  try {
    const videoId =
      track.videoId || (track.id.startsWith('ytm-') ? track.id.slice(4) : '');
    return await invoke<NativeRawLyrics>('fetch_lyrics', {
      trackId: track.id,
      videoId,
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      duration: Math.max(0, Math.round(track.duration || 0)),
    });
  } catch {
    return null;
  }
}

export async function nativeGetLyricOffset(trackId: string): Promise<number | null> {
  if (!isTauriDesktop()) return null;
  try {
    const val = await invoke<number>('get_lyric_offset', { trackId });
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  } catch {
    return null;
  }
}

export async function nativeSetLyricOffset(
  trackId: string,
  offsetSec: number
): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invoke('set_lyric_offset', { trackId, offsetSec });
  } catch {
    // Ignore
  }
}

export async function nativeKvGet(key: string): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  return invoke<string | null>('kv_get', { key });
}

export async function nativeKvSet(key: string, valJson: string): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invoke('kv_set', { key, valJson });
  } catch {
    // Ignore
  }
}

export async function nativeImportPlaylist(
  url: string,
  onProgress: (progress: { completed: number; total: number }) => void,
): Promise<{ playlist: UserPlaylist; skipped: number; warnings: string[] }> {
  if (!isTauriDesktop()) throw new Error('Open Limy on your desktop to import a playlist.');
  const channel = new Channel<{ completed: number; total: number }>();
  channel.onmessage = onProgress;
  return invoke('import_playlist', { url, onProgress: channel });
}

export async function nativeSaveUserPlaylists(playlists: UserPlaylist[]): Promise<void> {
  if (!isTauriDesktop()) throw new Error('The playlist database requires the desktop app.');
  await invoke('kv_set', { key: 'limy_user_playlists_v1', valJson: JSON.stringify(playlists) });
}

export async function nativeToggleFullscreen(): Promise<boolean> {
  try {
    if (!isTauriDesktop()) {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return false;
      }
      await document.documentElement.requestFullscreen();
      return true;
    }
    try {
      return await invoke<boolean>('toggle_native_fullscreen');
    } catch {
      const win = getCurrentWindow();
      const current = await win.isFullscreen();
      await win.setFullscreen(!current);
      return !current;
    }
  } catch (error) {
    console.error('[window] Fullscreen change failed', error);
    return nativeIsFullscreen();
  } finally {
    window.dispatchEvent(new Event('limy:window-state'));
  }
}

export async function nativeIsFullscreen(): Promise<boolean> {
  if (!isTauriDesktop()) {
    return Boolean(typeof document !== 'undefined' && document.fullscreenElement);
  }
  try {
    return await invoke<boolean>('is_native_fullscreen');
  } catch {
    try {
      return await getCurrentWindow().isFullscreen();
    } catch {
      return false;
    }
  }
}

export interface NativeWindowState {
  isFullscreen: boolean;
  isMaximized: boolean;
}

export function isMacOS(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
}

export async function nativeGetWindowState(): Promise<NativeWindowState> {
  const [isFullscreen, isMaximized] = await Promise.all([
    nativeIsFullscreen(),
    isTauriDesktop() ? getCurrentWindow().isMaximized().catch(() => false) : false,
  ]);
  return { isFullscreen, isMaximized };
}

export function subscribeWindowState(cb: (state: NativeWindowState) => void): () => void {
  let active = true;
  let revision = 0;
  let unlistenTauri: (() => void) | null = null;
  const check = () => {
    const request = ++revision;
    void nativeGetWindowState().then((state) => {
      if (active && request === revision) cb(state);
    });
  };
  check();
  window.addEventListener('resize', check);
  window.addEventListener('focus', check);
  window.addEventListener('limy:window-state', check);
  document.addEventListener('fullscreenchange', check);
  if (isTauriDesktop()) {
    void getCurrentWindow().onResized(check).then((unlisten) => {
      if (active) unlistenTauri = unlisten;
      else unlisten();
    }).catch((error) => console.warn('[window] Resize listener unavailable', error));
  }
  return () => {
    active = false;
    window.removeEventListener('resize', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('limy:window-state', check);
    document.removeEventListener('fullscreenchange', check);
    unlistenTauri?.();
  };
}

export async function nativeWindowControl(
  action: 'minimize' | 'maximize' | 'close'
): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const win = getCurrentWindow();
    if (action === 'maximize') {
      if (isMacOS()) await nativeToggleFullscreen();
      else if (await win.isFullscreen()) await win.setFullscreen(false);
      else await win.toggleMaximize();
    } else if (action === 'minimize') await win.minimize();
    else if (action === 'close') await win.close();
    window.dispatchEvent(new Event('limy:window-state'));
    return true;
  } catch (error) {
    console.error(`[window] ${action} failed`, error);
    return false;
  }
}

export async function nativeSetAlwaysOnTop(alwaysOnTop: boolean): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invoke('set_window_always_on_top', { alwaysOnTop });
  } catch {
    // Ignore
  }
}

export async function nativeClearDiskCache(): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invoke('clear_disk_audio_cache');
  } catch {
    // Ignore
  }
}

export async function nativeGetDiskCacheStats(): Promise<{
  count: number;
  bytes: number;
} | null> {
  if (!isTauriDesktop()) return null;
  try {
    const [count, bytes] = await invoke<[number, number]>('get_disk_cache_stats');
    return { count, bytes };
  } catch {
    return null;
  }
}
