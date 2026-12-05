import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppIcon } from './components/AppIcon';
import { TopChrome } from './components/TopChrome';
import { Sidebar } from './components/Sidebar';
import { HomeView } from './components/HomeView';
import { LibraryView } from './components/LibraryView';
import { CollectionDetailView } from './components/CollectionDetailView';
import { SearchOverlay } from './components/SearchOverlay';
import { SettingsModal } from './components/SettingsModal';
import { PlayerBar } from './components/PlayerBar';
import { QueueDrawer } from './components/QueueDrawer';
import { FullscreenLyricsPlayer } from './components/FullscreenLyricsPlayer';
import { MiniOverlayHud } from './components/MiniOverlayHud';
import { WebGLAmbientCanvas } from './components/WebGLAmbientCanvas';
import {
  TrackContextMenu,
  type TrackContextMenuState,
} from './components/TrackContextMenu';
import { audioEngine, type PlaybackSnapshot } from './services/audioEngine';
import { fetchHomeData, fetchSimilarTracks } from './services/musicService';
import { nativeImportPlaylist, nativeToggleFullscreen, subscribeWindowState } from './services/nativeBridge';
import {
  enrichMissingTrackDurations,
  recordObservedTrackDuration,
  subscribeTrackDurations,
  withKnownTrackDuration,
  withKnownTrackDurations,
} from './services/trackDurationService';
import { extractAmbientColorsFromArtwork } from './utils/colorExtractor';
import {
  applyThemeToDocument,
  clearAllCachedAudio,
  DEFAULT_DSP_STATE,
  hydrateFromNativeSqlite,
  loadCachedTracksMeta,
  loadCustomEqCurves,
  loadDspState,
  loadLastQueueState,
  loadLikedTracks,
  loadRecentPlayedTracks,
  loadRecentSearches,
  loadSettings,
  loadUserPlaylists,
  pushRecentPlayedTrack,
  pushRecentSearchQuery,
  pushRecentSearchTrack,
  registerCachedTrack,
  resolveEffectiveTheme,
  saveCustomEqCurves,
  saveCachedTracksMeta,
  saveDspState,
  saveLikedTracks,
  saveLastQueueState,
  saveRecentSearches,
  saveRecentPlayedTracks,
  saveSettings,
  saveUserPlaylists,
} from './services/storageService';
import type {
  CustomEqCurve,
  DspState,
  LimySettings,
  RecentSearchEntry,
  RouteView,
  ThemePreference,
  Track,
  UserPlaylist,
} from './types/music';

export const App: React.FC = () => {
  const [history, setHistory] = useState<RouteView[]>([{ kind: 'home' }]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const currentRoute = history[historyIdx] || { kind: 'home' };

  // Overlays, portals & native fullscreen state
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [fullscreenPlayerOpen, setFullscreenPlayerOpen] = useState(false);
  const [windowState, setWindowState] = useState({ isFullscreen: false, isMaximized: false });
  const [trackMenu, setTrackMenu] = useState<TrackContextMenuState | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Persistent state
  const [settings, setSettings] = useState<LimySettings>(() => loadSettings());
  const [dsp, setDsp] = useState<DspState>(() => loadDspState());
  const [customEqCurves, setCustomEqCurves] = useState<CustomEqCurve[]>(() =>
    loadCustomEqCurves()
  );
  const [recentSearches, setRecentSearches] = useState<RecentSearchEntry[]>(() =>
    loadRecentSearches()
  );
  const [recentPlayed, setRecentPlayed] = useState<Track[]>(() =>
    loadRecentPlayedTracks()
  );

  const [likedTracks, setLikedTracks] = useState<Track[]>(() => loadLikedTracks());
  const [cachedTracks, setCachedTracks] = useState<Track[]>(() => loadCachedTracksMeta());
  const [userPlaylists, setUserPlaylists] = useState<UserPlaylist[]>(() =>
    loadUserPlaylists()
  );
  const durablePlaylistsRef = useRef(userPlaylists);
  const hydrationRef = useRef<Promise<void> | null>(null);
  const playlistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [playlistToDelete, setPlaylistToDelete] = useState<{ id: string; title: string } | null>(null);
  const [deletingPlaylist, setDeletingPlaylist] = useState(false);
  const [playlistDeleteError, setPlaylistDeleteError] = useState('');
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  // Home feed state
  const [listeningRightNow, setListeningRightNow] = useState<Track[]>([]);
  const [catalogJumpBack, setCatalogJumpBack] = useState<Track[]>([]);

  // Discrete Playback & Queue state
  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('off');
  const [playback, setPlayback] = useState<PlaybackSnapshot>(() =>
    audioEngine.getSnapshot()
  );

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const dspRef = useRef(dsp);
  dspRef.current = dsp;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const indexRef = useRef(currentIndex);
  indexRef.current = currentIndex;
  const repeatRef = useRef(repeatMode);
  repeatRef.current = repeatMode;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const playbackIntentRef = useRef(0);

  const isLightTheme = resolveEffectiveTheme(settings.theme) === 'light';

  const showToast = useCallback((msg: string) => {
    setStatusToast(msg);
  }, []);

  useEffect(() => {
    if (!statusToast) return;
    const timer = window.setTimeout(() => setStatusToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [statusToast]);

  // Track native resize, maximize, restore, and macOS Spaces transitions.
  useEffect(() => {
    return subscribeWindowState(setWindowState);
  }, []);

  const likedIds = useMemo(
    () => new Set(likedTracks.map((t) => t.id)),
    [likedTracks]
  );

  const cachedIds = useMemo(
    () => new Set(cachedTracks.map((t) => t.id)),
    [cachedTracks]
  );

  const jumpBackInTracks = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of [...recentPlayed, ...catalogJumpBack]) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= 10) break;
    }
    return out;
  }, [catalogJumpBack, recentPlayed]);

  // Every playlist mutation waits for the same initial database read.
  const ensureHydrated = useCallback((): Promise<void> => {
    if (!hydrationRef.current) {
      hydrationRef.current = hydrateFromNativeSqlite().then((hydrated) => {
        if (hydrated.liked) setLikedTracks(hydrated.liked);
        if (hydrated.playlists) {
          durablePlaylistsRef.current = hydrated.playlists;
          setUserPlaylists(hydrated.playlists);
        }
        if (hydrated.settings) {
          setSettings(hydrated.settings);
          applyThemeToDocument(hydrated.settings.theme);
        }
        if (hydrated.dsp) setDsp(hydrated.dsp);
      }).catch((error: unknown) => {
        hydrationRef.current = null;
        throw error;
      });
    }
    return hydrationRef.current;
  }, []);

  useEffect(() => {
    void ensureHydrated().catch((error: unknown) => {
      console.error('[playlists] Initial database read failed', error);
      showToast('Could not load your saved playlists. Please try again.');
    });
  }, [ensureHydrated, showToast]);

  const mutatePlaylists = useCallback((mutate: (playlists: UserPlaylist[]) => UserPlaylist[]): Promise<void> => {
    const operation = playlistQueueRef.current.then(async () => {
      await ensureHydrated();
      const next = mutate(durablePlaylistsRef.current);
      if (next === durablePlaylistsRef.current) return;
      await saveUserPlaylists(next);
      durablePlaylistsRef.current = next;
      setUserPlaylists(next);
    });
    // A failed save must not block later operations or publish unsaved state.
    playlistQueueRef.current = operation.catch(() => {});
    return operation;
  }, [ensureHydrated]);

  const applyKnownDurations = useCallback(() => {
    setListeningRightNow(withKnownTrackDurations);
    setCatalogJumpBack(withKnownTrackDurations);
    setQueue(withKnownTrackDurations);
    setLikedTracks((previous) => {
      const next = withKnownTrackDurations(previous);
      if (next !== previous) saveLikedTracks(next);
      return next;
    });
    setCachedTracks((previous) => {
      const next = withKnownTrackDurations(previous);
      if (next !== previous) saveCachedTracksMeta(next);
      return next;
    });
    setRecentPlayed((previous) => {
      const next = withKnownTrackDurations(previous);
      if (next !== previous) saveRecentPlayedTracks(next);
      return next;
    });
    setRecentSearches((previous) => {
      const next = previous.map((entry) => {
        if (entry.kind !== 'track') return entry;
        const track = withKnownTrackDuration(entry.track);
        return track === entry.track ? entry : { ...entry, track };
      });
      if (next.every((entry, index) => entry === previous[index])) return previous;
      saveRecentSearches(next);
      return next;
    });
    // Keep metadata repairs in the same save queue as playlist edits/imports.
    void mutatePlaylists((previous) => {
      const next = previous.map((playlist) => {
        const tracks = withKnownTrackDurations(playlist.tracks);
        return tracks === playlist.tracks ? playlist : { ...playlist, tracks };
      });
      return next.every((playlist, index) => playlist === previous[index]) ? previous : next;
    }).catch((error: unknown) => console.warn('[duration] Could not update saved playlists', error));
    const current = audioEngine.getSnapshot().currentTrack;
    if (current) {
      const enriched = withKnownTrackDuration(current);
      if (enriched !== current) audioEngine.setTrackDuration(current.id, enriched.duration);
    }
  }, [mutatePlaylists]);

  useEffect(() => subscribeTrackDurations(applyKnownDurations), [applyKnownDurations]);

  useEffect(() => {
    const tracks = [
      ...listeningRightNow, ...catalogJumpBack, ...queue, ...likedTracks,
      ...cachedTracks, ...recentPlayed, ...userPlaylists.flatMap((playlist) => playlist.tracks),
      ...recentSearches.flatMap((entry) => entry.kind === 'track' ? [entry.track] : []),
    ];
    void enrichMissingTrackDurations(tracks);
    applyKnownDurations();
  }, [listeningRightNow, catalogJumpBack, queue, likedTracks, cachedTracks,
    recentPlayed, userPlaylists, recentSearches, applyKnownDurations]);

  useEffect(() => {
    const track = playback.currentTrack;
    const observed = audioEngine.getObservedTrackDuration();
    if (track && !(track.duration > 0) && observed !== null) {
      void recordObservedTrackDuration(track, observed);
    }
  }, [playback.currentTrack, playback.duration]);

  const reportPlaylistError = useCallback((error: unknown) => {
    console.error('[playlists] Save failed', error);
    showToast(`Could not save playlist: ${error instanceof Error ? error.message : String(error)}`);
  }, [showToast]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (playlistToDelete && !dialog.open) dialog.showModal();
    else if (!playlistToDelete && dialog.open) dialog.close();
  }, [playlistToDelete]);

  useEffect(() => {
    applyThemeToDocument(settings.theme);
    const raf = requestAnimationFrame(() => {
      document.documentElement.classList.add('theme-ready');
    });
    return () => cancelAnimationFrame(raf);
  }, [settings.theme]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMqChange = () => {
      if (settingsRef.current.theme === 'system') {
        applyThemeToDocument('system');
      }
    };
    mq.addEventListener('change', onMqChange);

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'color-scheme') {
        const nextPref: ThemePreference =
          ev.newValue === 'light' || ev.newValue === 'dark'
            ? ev.newValue
            : 'system';
        setSettings((prev) => ({ ...prev, theme: nextPref }));
        applyThemeToDocument(nextPref);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', onMqChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    return audioEngine.subscribe(setPlayback);
  }, []);

  useEffect(() => {
    audioEngine.applyDsp(dsp);
    saveDspState(dsp);
  }, [dsp]);

  useEffect(() => {
    const cur = playback.currentTrack;
    extractAmbientColorsFromArtwork(cur?.artwork, {
      title: cur?.title,
      artist: cur?.artist,
      videoId: cur?.videoId,
    });
  }, [playback.currentTrack?.id, playback.currentTrack?.artwork]);

  // Smart background pre-fetching of next 2 Queue items + top 3 visible Home tracks
  useEffect(() => {
    const upcoming: Track[] = [];
    if (queue.length > 1) {
      const next1 = queue[(currentIndex + 1) % queue.length];
      const next2 = queue[(currentIndex + 2) % queue.length];
      if (next1) upcoming.push(next1);
      if (next2 && next2.id !== next1?.id) upcoming.push(next2);
    }
    for (const h of listeningRightNow.slice(0, 3)) {
      if (!upcoming.some((u) => u.id === h.id)) upcoming.push(h);
    }
    if (upcoming.length > 0) {
      audioEngine.prefetchTracks(upcoming);
    }
  }, [queue, currentIndex, listeningRightNow]);

  const updateSettings = useCallback((patch: Partial<LimySettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const updateDsp = useCallback((patch: Partial<DspState>) => {
    setDsp((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleTogglePlayback = useCallback(() => {
    ++playbackIntentRef.current;
    void audioEngine.togglePlay();
  }, []);

  const handlePausePlayback = useCallback(() => {
    ++playbackIntentRef.current;
    audioEngine.pause();
  }, []);

  const handleSeek = useCallback((seconds: number) => {
    ++playbackIntentRef.current;
    audioEngine.seek(seconds);
  }, []);

  const startPlayback = useCallback((track: Track, contextQueue?: Track[]) => {
    ++playbackIntentRef.current;
    const nextQueue =
      contextQueue && contextQueue.length > 0 ? contextQueue : [track];
    const idx = Math.max(
      0,
      nextQueue.findIndex((t) => t.id === track.id)
    );
    queueRef.current = nextQueue;
    indexRef.current = idx;
    setQueue(nextQueue);
    setCurrentIndex(idx);
    setRecentPlayed(pushRecentPlayedTrack(track));

    if (!dspRef.current.keepAcrossTracks) {
      setDsp((prev) => ({
        ...prev,
        speed: DEFAULT_DSP_STATE.speed,
        pitch: DEFAULT_DSP_STATE.pitch,
      }));
    }

    void audioEngine.loadAndPlay(track, {
      autoPlay: true,
      preferYtdlp: settingsRef.current.preferYtdlp,
      ytdlpPath: settingsRef.current.ytdlpPath,
      onStreamResolved: (directUrl) => {
        if (settingsRef.current.autoCachePlayedTracks && track.source !== 'local') {
          registerCachedTrack(track, directUrl).then(setCachedTracks);
        }
      },
    });
  }, []);

  const handleNext = useCallback(async () => {
    const intent = ++playbackIntentRef.current;
    const q = queueRef.current;
    const idx = indexRef.current;
    if (q.length === 0) return;

    if (repeatRef.current === 'one' && q[idx]) {
      audioEngine.seek(0);
      if (!audioEngine.getSnapshot().isPlaying) audioEngine.togglePlay();
      return;
    }

    if (shuffleRef.current && q.length > 1) {
      let rand = Math.floor(Math.random() * q.length);
      if (rand === idx) rand = (idx + 1) % q.length;
      setCurrentIndex(rand);
      startPlayback(q[rand], q);
      return;
    }

    if (idx + 1 < q.length) {
      const nextIdx = idx + 1;
      setCurrentIndex(nextIdx);
      startPlayback(q[nextIdx], q);
      return;
    }

    if (repeatRef.current === 'all') {
      setCurrentIndex(0);
      startPlayback(q[0], q);
      return;
    }

    if (settingsRef.current.autoplaySimilar && q[idx]) {
      const seed = q[idx].videoId || q[idx].id || q[idx].artist;
      const similar = await fetchSimilarTracks(seed);
      // A delayed radio response must not undo a newer playback or queue choice.
      if (
        intent !== playbackIntentRef.current || queueRef.current !== q ||
        indexRef.current !== idx || !settingsRef.current.autoplaySimilar ||
        repeatRef.current !== 'off'
      ) return;
      const fresh = similar.filter((cand) => !q.some((ex) => ex.id === cand.id));
      if (fresh.length > 0) {
        const merged = [...q, ...fresh];
        const nextIdx = idx + 1;
        setQueue(merged);
        setCurrentIndex(nextIdx);
        startPlayback(merged[nextIdx], merged);
      }
    }
  }, [startPlayback]);

  const handlePrev = useCallback(() => {
    ++playbackIntentRef.current;
    if (audioEngine.getCurrentTime() > 3.5) {
      audioEngine.seek(0);
      return;
    }
    const q = queueRef.current;
    const idx = indexRef.current;
    if (q.length === 0) return;
    const prevIdx = idx > 0 ? idx - 1 : q.length - 1;
    setCurrentIndex(prevIdx);
    startPlayback(q[prevIdx], q);
  }, [startPlayback]);

  useEffect(() => {
    audioEngine.setOnEnded(() => {
      void handleNext();
    });
  }, [handleNext]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', handleTogglePlayback);
      navigator.mediaSession.setActionHandler('pause', handlePausePlayback);
      navigator.mediaSession.setActionHandler('previoustrack', handlePrev);
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        void handleNext();
      });
    } catch {
      // Ignore
    }
  }, [handleNext, handlePrev, handleTogglePlayback, handlePausePlayback]);

  useEffect(() => {
    if (!settings.pauseOnDeviceChange || !navigator.mediaDevices) return;
    const onDeviceChange = handlePausePlayback;
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () =>
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  }, [settings.pauseOnDeviceChange, handlePausePlayback]);

  useEffect(() => {
    let cancelled = false;
    fetchHomeData().then((feed) => {
      if (cancelled) return;
      setListeningRightNow(feed.listeningRightNow);
      setCatalogJumpBack(feed.jumpBackIn);

      // A late Home response must not replace a track the user already chose.
      if (audioEngine.getSnapshot().currentTrack) return;

      const saved = loadLastQueueState();
      const hasFullSavedQueue =
        saved &&
        saved.queue.length > 0 &&
        (saved.queue[0].source === 'ytmusic' || saved.queue[0].source === 'local');

      if (settingsRef.current.startupContext === 'resume' && hasFullSavedQueue && saved) {
        const idx = Math.min(saved.queue.length - 1, Math.max(0, saved.currentIndex));
        setQueue(saved.queue);
        setCurrentIndex(idx);
        audioEngine.setVolume(saved.volume ?? 85);
        void audioEngine.loadAndPlay(saved.queue[idx], { autoPlay: false });
      } else if (
        settingsRef.current.startupContext === 'resume' &&
        feed.listeningRightNow[0]
      ) {
        setQueue(feed.listeningRightNow);
        setCurrentIndex(0);
        void audioEngine.loadAndPlay(feed.listeningRightNow[0], { autoPlay: false });
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (queue.length > 0) {
      saveLastQueueState({
        queue,
        currentIndex,
        volume: playback.volume,
      });
    }
  }, [queue, currentIndex, playback.volume]);

  const handleToggleLike = useCallback((track: Track) => {
    setLikedTracks((prev) => {
      const exists = prev.some((t) => t.id === track.id);
      const next = exists ? prev.filter((t) => t.id !== track.id) : [track, ...prev];
      saveLikedTracks(next);
      return next;
    });
  }, []);

  const navigateTo = useCallback(
    (view: RouteView) => {
      setSearchOpen(false);
      setFullscreenPlayerOpen(false);
      setHistory((prev) => [...prev.slice(0, historyIdx + 1), view]);
      setHistoryIdx((idx) => idx + 1);
    },
    [historyIdx]
  );

  const handlePlayNext = useCallback(
    (track: Track) => {
      ++playbackIntentRef.current;
      if (queueRef.current.length === 0) {
        startPlayback(track, [track]);
        return;
      }
      setQueue((prev) => {
        const next = [...prev];
        next.splice(indexRef.current + 1, 0, track);
        return next;
      });
      showToast(`Playing next: ${track.title}`);
    },
    [startPlayback, showToast]
  );

  const handleAddToQueue = useCallback(
    (track: Track) => {
      ++playbackIntentRef.current;
      if (queueRef.current.length === 0) {
        startPlayback(track, [track]);
        return;
      }
      setQueue((prev) => [...prev, track]);
      showToast(`Added "${track.title}" to queue`);
    },
    [startPlayback, showToast]
  );

  const handleAddTrackToPlaylist = useCallback(
    (plId: string, track: Track) => {
      void mutatePlaylists((prev) => {
        if (!prev.some((p) => p.id === plId)) throw new Error('This playlist was deleted.');
        return prev.map((p) =>
          p.id === plId && !p.tracks.some((x) => x.id === track.id)
            ? { ...p, tracks: [...p.tracks, track] }
            : p
        );
      }).then(() => showToast(`Saved "${track.title}" to playlist`)).catch(reportPlaylistError);
    },
    [mutatePlaylists, reportPlaylistError, showToast]
  );

  const handleCreatePlaylistWithTrack = useCallback(
    (track: Track) => {
      const newPl: UserPlaylist = {
        id: `pl-${crypto.randomUUID()}`,
        title: `${track.title} Mix`,
        tracks: [track],
        pinned: true,
        createdAt: Date.now(),
      };
      void mutatePlaylists((prev) => [newPl, ...prev])
        .then(() => showToast(`Created "${newPl.title}"`)).catch(reportPlaylistError);
    },
    [mutatePlaylists, reportPlaylistError, showToast]
  );

  const handleCreatePlaylist = useCallback(async (title: string, artwork?: string) => {
    const name = title.trim();
    if (!name) throw new Error('Enter a playlist name.');
    const playlist: UserPlaylist = {
      id: `pl-${crypto.randomUUID()}`, title: name, artwork,
      tracks: [], pinned: true, createdAt: Date.now(),
    };
    await mutatePlaylists((prev) => [playlist, ...prev]);
    showToast(`Created "${playlist.title}"`);
  }, [mutatePlaylists, showToast]);

  const handleImportPlaylist = useCallback(async (
    url: string, onProgress: (progress: { completed: number; total: number }) => void,
  ) => {
    const result = await nativeImportPlaylist(url, onProgress);
    await mutatePlaylists((prev) => [result.playlist, ...prev]);
    const details = [
      result.skipped ? `${result.skipped} unmatched ${result.skipped === 1 ? 'track' : 'tracks'} skipped.` : '',
      ...result.warnings,
    ].filter(Boolean).join(' ');
    showToast(`Imported "${result.playlist.title}".${details ? ` ${details}` : ''}`);
  }, [mutatePlaylists, showToast]);

  const handleRequestDeletePlaylist = useCallback((id: string) => {
    const playlist = durablePlaylistsRef.current.find((item) => item.id === id);
    if (!playlist) return;
    setPlaylistDeleteError('');
    setPlaylistToDelete({ id: playlist.id, title: playlist.title });
  }, []);

  const handleDeletePlaylist = async () => {
    if (!playlistToDelete || deletingPlaylist) return;
    const { id, title } = playlistToDelete;
    setDeletingPlaylist(true);
    setPlaylistDeleteError('');
    try {
      await mutatePlaylists((prev) => {
        if (!prev.some((p) => p.id === id)) throw new Error('This playlist was already deleted.');
        return prev.filter((p) => p.id !== id);
      });
      setPlaylistToDelete(null);
      if (currentRoute.kind === 'collection' && currentRoute.id === id) navigateTo({ kind: 'library' });
      showToast(`Deleted "${title}"`);
    } catch (error) {
      console.error('[playlists] Delete failed', error);
      setPlaylistDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeletingPlaylist(false);
    }
  };

  const handleRemoveFromPlaylist = useCallback((plId: string, trackId: string) => {
    void mutatePlaylists((prev) => {
      if (!prev.some((p) => p.id === plId)) throw new Error('This playlist was deleted.');
      return prev.map((p) => p.id === plId ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId) } : p);
    }).catch(reportPlaylistError);
  }, [mutatePlaylists, reportPlaylistError]);

  const handleCacheOffline = useCallback(
    async (track: Track) => {
      showToast(`Caching "${track.title}" offline...`);
      const vid =
        track.videoId || (track.id.startsWith('ytm-') ? track.id.slice(4) : '');
      if (vid) {
        audioEngine.prefetchTracks([track]);
      }
      const updated = await registerCachedTrack(track, track.previewUrl);
      setCachedTracks(updated);
      showToast(`Cached "${track.title}" offline`);
    },
    [showToast]
  );

  const handleOpenTrackMenu = useCallback((track: Track, x: number, y: number) => {
    setTrackMenu({ track, x, y });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        if (!e.repeat) void nativeToggleFullscreen();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (isInput || document.querySelector('dialog[open]')) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }

      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        updateSettings({ enableOverlay: !settingsRef.current.enableOverlay });
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowRight' && !isInput) {
        e.preventDefault();
        void handleNext();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowLeft' && !isInput) {
        e.preventDefault();
        handlePrev();
        return;
      }

      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlayback();
      } else if (key === 'f' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setFullscreenPlayerOpen((v) => !v);
      } else if (key === 'm' && !e.metaKey && !e.ctrlKey) {
        audioEngine.toggleMute();
      } else if (key === 's' && !e.metaKey && !e.ctrlKey) {
        setShuffle((v) => !v);
      } else if (key === 'r' && !e.metaKey && !e.ctrlKey) {
        setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'));
      } else if (key === 'q' && !e.metaKey && !e.ctrlKey) {
        setQueueOpen((v) => !v);
      } else if (key === 'l' && !e.metaKey && !e.ctrlKey) {
        const cur = audioEngine.getSnapshot().currentTrack;
        if (cur) handleToggleLike(cur);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNext, handlePrev, handleToggleLike, handleTogglePlayback, updateSettings]);

  const handleReorderQueue = useCallback((fromIdx: number, toIdx: number) => {
    ++playbackIntentRef.current;
    setQueue((prev) => {
      if (fromIdx < 0 || toIdx < 0 || fromIdx >= prev.length || toIdx >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);

      setCurrentIndex((cur) => {
        if (cur === fromIdx) return toIdx;
        if (fromIdx < cur && toIdx >= cur) return cur - 1;
        if (fromIdx > cur && toIdx <= cur) return cur + 1;
        return cur;
      });

      return next;
    });
  }, []);

  const topHeading =
    currentRoute.kind === 'home'
      ? 'Home'
      : currentRoute.kind === 'library'
      ? 'Library'
      : currentRoute.title;

  return (
    <div
      className="limy-main-canvas w-screen h-screen flex flex-col overflow-hidden relative bg-[var(--bg-canvas)] theme-surface"
      data-view={currentRoute.kind}
      style={{
        borderRadius: windowState.isFullscreen || windowState.isMaximized ? '0px' : '14px',
      }}
    >
      {/* Living 60fps GPU WebGL2 Ambient Background */}
      {currentRoute.kind === 'home' && <div className="absolute inset-0 pointer-events-none z-0">
        <WebGLAmbientCanvas
          active={!fullscreenPlayerOpen}
          intensity="main"
          isLightTheme={isLightTheme}
          isPlaying={playback.isPlaying}
        />
      </div>}

      <TopChrome {...windowState} />

      {/* UPPER SHELL: SEAMLESS SIDEBAR + MAIN CANVAS */}
      <div className="relative z-10 flex-1 min-h-0 flex overflow-hidden">
        <Sidebar
          route={currentRoute}
          searchOpen={searchOpen}
          onNavigate={navigateTo}
          onToggleSearch={() => setSearchOpen((v) => !v)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        {/* RIGHT SHELL */}
        <div className="limy-content-shell relative flex-1 h-full flex flex-col min-w-0">
          <header className="limy-page-heading">
            <h1>{topHeading}</h1>
          </header>

          <div className="relative flex-1 min-h-0 overflow-hidden">
            <main className="limy-route-content w-full h-full overflow-y-auto limy-scroll">
              {currentRoute.kind === 'home' && (
                <HomeView
                  listeningRightNow={listeningRightNow}
                  jumpBackIn={jumpBackInTracks}
                  currentTrack={playback.currentTrack}
                  isPlaying={playback.isPlaying}
                  showExplicit={settings.showExplicitBadges}
                  onPlayTrack={(t, q) => {
                    if (settings.doubleClickAction === 'queue') {
                      handleAddToQueue(t);
                    } else {
                      startPlayback(t, q);
                    }
                  }}
                  onOpenTrackMenu={handleOpenTrackMenu}
                  onNavigate={navigateTo}
                />
              )}

              {currentRoute.kind === 'library' && (
                <LibraryView
                  likedTracks={likedTracks}
                  cachedTracks={cachedTracks}
                  userPlaylists={userPlaylists}
                  onNavigate={navigateTo}
                  onCreatePlaylist={handleCreatePlaylist}
                  onImportPlaylist={handleImportPlaylist}
                  onDeletePlaylist={handleRequestDeletePlaylist}
                />
              )}

              {currentRoute.kind === 'collection' && (
                <CollectionDetailView
                  route={currentRoute}
                  likedTracks={likedTracks}
                  cachedTracks={cachedTracks}
                  userPlaylists={userPlaylists}
                  currentTrack={playback.currentTrack}
                  isPlaying={playback.isPlaying}
                  likedIds={likedIds}
                  showExplicit={settings.showExplicitBadges}
                  onPlayTrack={(t, q) => startPlayback(t, q)}
                  onShufflePlay={(tracks) => {
                    if (tracks.length === 0) return;
                    const copy = [...tracks].sort(() => Math.random() - 0.5);
                    setShuffle(true);
                    startPlayback(copy[0], copy);
                  }}
                  onAddAllToQueue={(tracks) => {
                    if (tracks.length === 0) return;
                    ++playbackIntentRef.current;
                    setQueue((prev) => [...prev, ...tracks]);
                    showToast(`Added ${tracks.length} tracks to queue`);
                  }}
                  onDownloadCollection={async (tracks) => {
                    let latest = cachedTracks;
                    for (const t of tracks.slice(0, 25)) {
                      latest = await registerCachedTrack(t, t.previewUrl);
                    }
                    setCachedTracks(latest);
                    showToast('Collection cached offline');
                  }}
                  onToggleLike={handleToggleLike}
                  onOpenTrackMenu={handleOpenTrackMenu}
                  onNavigate={navigateTo}
                  onDeletePlaylist={handleRequestDeletePlaylist}
                  onRemoveFromUserPlaylist={handleRemoveFromPlaylist}
                />
              )}
            </main>

            <QueueDrawer
              open={queueOpen}
              queue={queue}
              currentIndex={currentIndex}
              shuffle={shuffle}
              repeatMode={repeatMode}
              onSelectIndex={(idx) => {
                if (queue[idx]) {
                  setCurrentIndex(idx);
                  startPlayback(queue[idx], queue);
                }
              }}
              onReorderQueue={handleReorderQueue}
              onToggleShuffle={() => setShuffle((v) => !v)}
              onCycleRepeat={() =>
                setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
              }
              onClearQueue={() => {
                ++playbackIntentRef.current;
                setQueue((prev) =>
                  prev[currentIndex] ? [prev[currentIndex]] : []
                );
                setCurrentIndex(0);
              }}
              onClose={() => setQueueOpen(false)}
            />
          </div>
        </div>
      </div>

      {/* Diagnostic Playback Error / Status Toast */}
      {(playback.playbackError || statusToast) && (
        <div
          className="popover-spring-in fixed right-[20px] bottom-[90px] z-[9990] max-w-[400px] px-[14px] py-[10px] rounded-[12px] flex items-center gap-[10px] text-[12.5px] font-medium"
          style={{
            background: 'rgba(20, 20, 24, 0.94)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            boxShadow: '0 18px 44px rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(24px)',
            WebkitBackdropFilter: 'blur(24px)',
            color: '#FFFFFF',
          }}
        >
          <AppIcon
            icon={
              playback.playbackError
                ? 'solar:info-circle-bold'
                : 'mingcute:check-line'
            }
            size={16}
            className={playback.playbackError ? 'text-amber-400' : 'text-emerald-400'}
          />
          <span className="flex-1 leading-snug">
            {playback.playbackError || statusToast}
          </span>
          <button
            type="button"
            onClick={() => {
              if (playback.playbackError) audioEngine.dismissPlaybackError();
              setStatusToast(null);
            }}
            aria-label="Dismiss notification"
            className="text-white/60 hover:text-white"
          >
            <AppIcon icon="mingcute:close-line" size={14} />
          </button>
        </div>
      )}

      {/* Edge-to-Edge Docked Bottom Player Bar */}
      <PlayerBar
        track={playback.currentTrack}
        isPlaying={playback.isPlaying}
        isBuffering={playback.isBuffering}
        duration={playback.duration}
        volume={playback.volume}
        muted={playback.muted}
        shuffle={shuffle}
        repeatMode={repeatMode}
        liked={playback.currentTrack ? likedIds.has(playback.currentTrack.id) : false}
        showExplicit={settings.showExplicitBadges}
        queueOpen={queueOpen}
        dsp={dsp}
        customEqCurves={customEqCurves}
        onTogglePlay={() => {
          if (!playback.currentTrack && listeningRightNow[0]) {
            startPlayback(listeningRightNow[0], listeningRightNow);
            return;
          }
          handleTogglePlayback();
        }}
        onSeek={handleSeek}
        onPrev={handlePrev}
        onNext={() => {
          void handleNext();
        }}
        onVolumeChange={(v) => audioEngine.setVolume(v)}
        onToggleMute={() => audioEngine.toggleMute()}
        onToggleShuffle={() => setShuffle((v) => !v)}
        onCycleRepeat={() =>
          setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
        }
        onToggleLike={() => {
          if (playback.currentTrack) handleToggleLike(playback.currentTrack);
        }}
        onToggleQueue={() => setQueueOpen((v) => !v)}
        onOpenFullscreenPlayer={() => setFullscreenPlayerOpen(true)}
        onChangeDsp={updateDsp}
        onSaveCustomEqCurve={(name) => {
          const curve: CustomEqCurve = {
            id: `eq-${Date.now()}`,
            name,
            gains: [...dsp.eqGains],
          };
          setCustomEqCurves((prev) => {
            const next = [curve, ...prev];
            saveCustomEqCurves(next);
            return next;
          });
          updateDsp({ activePreset: name });
        }}
        onDeleteCustomEqCurve={(id) => {
          setCustomEqCurves((prev) => {
            const next = prev.filter((c) => c.id !== id);
            saveCustomEqCurves(next);
            return next;
          });
        }}
        onNavigate={navigateTo}
      />

      {/* Spotify-Grade Search & Discovery Modal */}
      <SearchOverlay
        open={searchOpen}
        showExplicit={settings.showExplicitBadges}
        currentTrack={playback.currentTrack}
        isPlaying={playback.isPlaying}
        recentSearches={recentSearches}
        seedTracks={listeningRightNow}
        onClose={() => setSearchOpen(false)}
        onSelectTrack={(t, q) => {
          setRecentSearches(pushRecentSearchTrack(t));
          startPlayback(t, q);
        }}
        onOpenTrackMenu={handleOpenTrackMenu}
        onRecordQuery={(qStr) => {
          setRecentSearches(pushRecentSearchQuery(qStr));
        }}
        onRemoveRecentItem={(id) => {
          setRecentSearches((prev) => {
            const next = prev.filter((item) => item.id !== id);
            saveRecentSearches(next);
            return next;
          });
        }}
        onClearRecentSearches={() => {
          saveRecentSearches([]);
          setRecentSearches([]);
        }}
        onNavigate={navigateTo}
      />

      {/* Centered Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        cachedCount={cachedTracks.length}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={updateSettings}
        onClearCache={async () => {
          await clearAllCachedAudio();
          setCachedTracks([]);
        }}
      />

      {/* Fullscreen Player & Real-Time Auto-Scrolling Synced Lyrics */}
      <FullscreenLyricsPlayer
        open={fullscreenPlayerOpen}
        track={playback.currentTrack}
        isPlaying={playback.isPlaying}
        isBuffering={playback.isBuffering}
        duration={playback.duration}
        volume={playback.volume}
        muted={playback.muted}
        shuffle={shuffle}
        repeatMode={repeatMode}
        liked={playback.currentTrack ? likedIds.has(playback.currentTrack.id) : false}
        onTogglePlay={handleTogglePlayback}
        onPrev={handlePrev}
        onNext={() => {
          void handleNext();
        }}
        onSeek={handleSeek}
        onVolumeChange={(v) => audioEngine.setVolume(v)}
        onToggleMute={() => audioEngine.toggleMute()}
        onToggleShuffle={() => setShuffle((v) => !v)}
        onCycleRepeat={() =>
          setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
        }
        onToggleLike={() => {
          if (playback.currentTrack) handleToggleLike(playback.currentTrack);
        }}
        onClose={() => setFullscreenPlayerOpen(false)}
      />

      {/* Mini Floating Overlay HUD */}
      <MiniOverlayHud
        enabled={settings.enableOverlay}
        position={settings.overlayPosition}
        track={playback.currentTrack}
        isPlaying={playback.isPlaying}
        onTogglePlay={handleTogglePlayback}
        onNext={() => {
          void handleNext();
        }}
        onClose={() => updateSettings({ enableOverlay: false })}
      />

      {/* Portal Track Context Menu (z-index: 9999, never clipped!) */}
      <TrackContextMenu
        menu={trackMenu}
        liked={trackMenu ? likedIds.has(trackMenu.track.id) : false}
        cached={trackMenu ? cachedIds.has(trackMenu.track.id) : false}
        userPlaylists={userPlaylists}
        onClose={() => setTrackMenu(null)}
        onPlayNext={handlePlayNext}
        onAddToQueue={handleAddToQueue}
        onToggleLike={handleToggleLike}
        onAddTrackToPlaylist={handleAddTrackToPlaylist}
        onCreatePlaylistWithTrack={handleCreatePlaylistWithTrack}
        onNavigate={navigateTo}
        onCacheOffline={(tr) => {
          void handleCacheOffline(tr);
        }}
      />

      <dialog
        ref={deleteDialogRef}
        className="library-dialog"
        aria-labelledby="delete-playlist-title"
        aria-describedby="delete-playlist-description"
        onClose={() => { if (!deletingPlaylist) setPlaylistToDelete(null); }}
        onCancel={(event) => { if (deletingPlaylist) event.preventDefault(); }}
      >
        <form onSubmit={(event) => { event.preventDefault(); void handleDeletePlaylist(); }}>
          <h2 id="delete-playlist-title">Delete playlist?</h2>
          <p id="delete-playlist-description" className="mt-3 text-[13px] text-[var(--text-secondary)]">
            “{playlistToDelete?.title}” will be removed from your library. This cannot be undone.
          </p>
          {playlistDeleteError && <p className="library-dialog-error" role="alert">{playlistDeleteError}</p>}
          <div className="flex justify-end gap-2 mt-6">
            <button type="button" autoFocus className="library-layout px-4" disabled={deletingPlaylist} onClick={() => setPlaylistToDelete(null)}>Cancel</button>
            <button type="submit" className="library-create" disabled={deletingPlaylist}>{deletingPlaylist ? 'Deleting…' : 'Delete playlist'}</button>
          </div>
        </form>
      </dialog>
    </div>
  );
};

export default App;
