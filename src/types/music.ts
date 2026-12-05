export interface Track {
  id: string;
  videoId?: string;
  title: string;
  artist: string;
  artistId?: string;
  album: string;
  albumId?: string;
  artwork: string;
  duration: number;
  explicit: boolean;
  previewUrl?: string;
  source: 'ytmusic' | 'deezer' | 'itunes' | 'local';
  localBlobKey?: string;
  cachedAt?: number;
}

export interface ArtistItem {
  id: string;
  name: string;
  picture: string;
  fans?: number;
}

export interface AlbumItem {
  id: string;
  title: string;
  artist: string;
  artwork: string;
  trackCount?: number;
  explicit?: boolean;
}

export interface PublicPlaylistItem {
  id: string;
  title: string;
  subtitle: string;
  artwork: string;
  trackCount: number;
}

export interface UserPlaylist {
  id: string;
  title: string;
  description?: string;
  artwork?: string;
  tracks: Track[];
  pinned: boolean;
  createdAt: number;
}

export interface LyricWordSpan {
  text: string;
  start: number;
  end: number;
}

export interface SyncedLyricLine {
  time: number;
  endTime: number;
  text: string;
  words: LyricWordSpan[];
  bgVocal?: string;
  bgWords?: LyricWordSpan[];
}

export interface LyricsPayload {
  trackId: string;
  sourceName: string;
  hasWordSync: boolean;
  synced: SyncedLyricLine[];
  plain: string | null;
  instrumental?: boolean;
}

export type ThemePreference = 'light' | 'dark' | 'system';

export type EqCategory = 'enhance' | 'genres' | 'accents' | 'mine';

export interface CustomEqCurve {
  id: string;
  name: string;
  gains: number[];
}

export interface DspState {
  eqEnabled: boolean;
  activePreset: string;
  eqGains: number[]; // length 10: [32, 64, 125, 250, 500, 1k, 2k, 4k, 8k, 16k]
  speed: number; // 0.50 .. 2.00
  pitch: number; // -12.0 .. +12.0 semitones
  linkSpeedToPitch: boolean;
  keepAcrossTracks: boolean;
}

export type OverlayPosition = 'top-left' | 'top-middle' | 'top-right';

export interface LimySettings {
  theme: ThemePreference;
  language: 'en' | 'az' | 'tr';
  autoplaySimilar: boolean;
  doubleClickAction: 'play' | 'queue';
  startupContext: 'resume' | 'empty';
  pauseOnDeviceChange: boolean;
  preferYtdlp: boolean;
  ytdlpPath: string;
  autoCachePlayedTracks: boolean;
  discordRpc: boolean;
  showExplicitBadges: boolean;
  enableOverlay: boolean;
  overlayPosition: OverlayPosition;
  autoShowOnMinimize: boolean;
  alwaysOnTop: boolean;
}

export type RecentSearchEntry =
  | { kind: 'track'; id: string; track: Track; timestamp: number }
  | { kind: 'query'; id: string; query: string; timestamp: number };

export type RouteView =
  | { kind: 'home' }
  | { kind: 'library' }
  | {
      kind: 'collection';
      collectionType:
        | 'liked'
        | 'cached'
        | 'user-playlist'
        | 'artist'
        | 'album'
        | 'public-playlist';
      id: string;
      title: string;
      subtitle?: string;
      artwork?: string;
    };

export type AudioEngineSource =
  | 'idle'
  | 'ytmusic-stream'
  | 'cached'
  | 'local';
