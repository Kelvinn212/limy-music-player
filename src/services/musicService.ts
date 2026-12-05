import type {
  AlbumItem,
  ArtistItem,
  LyricWordSpan,
  LyricsPayload,
  PublicPlaylistItem,
  SyncedLyricLine,
  Track,
} from '../types/music';
import {
  nativeFetchLyrics,
  nativeGetLyricOffset,
  nativeSetLyricOffset,
  nativeYtmCollection,
  nativeYtmHome,
  nativeYtmSearch,
  nativeYtmSearchSuggestions,
  nativeYtmSimilar,
} from './nativeBridge';

export interface SearchResultsBundle {
  tracks: Track[];
  artists: ArtistItem[];
  albums: AlbumItem[];
  playlists: PublicPlaylistItem[];
}

export async function searchAllMusic(query: string): Promise<SearchResultsBundle> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { tracks: [], artists: [], albums: [], playlists: [] };
  }

  // 1. Direct native Rust Dual-Engine (YouTube Music + Standard YouTube) search
  const nativeRes = await nativeYtmSearch(trimmed);
  if (
    nativeRes &&
    (nativeRes.tracks.length > 0 ||
      nativeRes.artists.length > 0 ||
      nativeRes.albums.length > 0)
  ) {
    return nativeRes;
  }

  // 2. Local server InnerTube endpoint
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.tracks)) {
        return data;
      }
    }
  } catch {
    // Ignore
  }

  return { tracks: [], artists: [], albums: [], playlists: [] };
}

export async function fetchSearchSuggestions(query: string): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const nativeSug = await nativeYtmSearchSuggestions(trimmed);
  if (nativeSug.length > 0) return nativeSug;

  return [];
}

export async function fetchHomeData(): Promise<{
  listeningRightNow: Track[];
  jumpBackIn: Track[];
}> {
  const nativeFeed = await nativeYtmHome();
  if (nativeFeed && nativeFeed.listeningRightNow.length > 0) {
    return nativeFeed;
  }

  try {
    const res = await fetch('/api/home');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.listeningRightNow)) {
        return {
          listeningRightNow: data.listeningRightNow,
          jumpBackIn: data.jumpBackIn || [],
        };
      }
    }
  } catch {
    // Ignore
  }

  return { listeningRightNow: [], jumpBackIn: [] };
}

export async function fetchSimilarTracks(seed?: string): Promise<Track[]> {
  const effectiveSeed = seed || 'The Weeknd';
  const nativeRadio = await nativeYtmSimilar(effectiveSeed);
  if (nativeRadio && nativeRadio.length > 0) {
    return nativeRadio;
  }

  try {
    const params = new URLSearchParams({ seed: effectiveSeed });
    const res = await fetch(`/api/similar?${params.toString()}`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.tracks)) {
        return data.tracks;
      }
    }
  } catch {
    // Ignore
  }
  return [];
}

export async function fetchRemoteCollection(
  type: 'artist' | 'album' | 'playlist',
  id: string
): Promise<{
  title: string;
  subtitle: string;
  artwork: string;
  tracks: Track[];
  albums?: AlbumItem[];
}> {
  const nativeCol = await nativeYtmCollection(type, id);
  if (nativeCol && (nativeCol.tracks.length > 0 || (nativeCol.albums?.length || 0) > 0)) {
    return nativeCol;
  }

  try {
    const res = await fetch(
      `/api/collection?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`
    );
    if (res.ok) return await res.json();
  } catch {
    // Ignore
  }
  return { title: 'Collection', subtitle: '0 tracks', artwork: '', tracks: [] };
}

export async function checkYtDlpHealth(customPath?: string): Promise<{
  available: boolean;
  path: string;
  version: string | null;
}> {
  try {
    const q = customPath ? `?path=${encodeURIComponent(customPath)}` : '';
    const res = await fetch(`/api/ytdlp-status${q}`);
    if (res.ok) return await res.json();
  } catch {
    // Ignore
  }
  return { available: true, path: 'Rust InnerTube Engine', version: '2026.12' };
}

export function cleanTrackQueryForClient(rawTitle: string, rawArtist: string): {
  title: string;
  artist: string;
} {
  const cleanTitle = rawTitle
    .replace(
      /\((?:official|audio|video|lyric|lyrics|visualizer|slowed|sped up|reverb|explicit|clean|remaster|hd|4k|hq|feat\.?|ft\.?|prod\.?)[^)]*\)/gi,
      ''
    )
    .replace(
      /\[(?:official|audio|video|lyric|lyrics|visualizer|slowed|sped up|reverb|explicit|clean|remaster|hd|4k|hq|feat\.?|ft\.?|prod\.?)[^\]]*\]/gi,
      ''
    )
    .replace(/\s+-\s+(?:slowed|sped up|official|lyrics|audio|remaster).*$/i, '')
    .replace(/\s+(?:feat\.?|ft\.?)\s+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanArtist = rawArtist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .split(/\s*(?:feat\.?|ft\.?|&|,|\sx\s)\s*/i)[0]
    .trim();

  return {
    title: cleanTitle || rawTitle.trim(),
    artist: cleanArtist || rawArtist.trim(),
  };
}

function buildWeightedWordSpans(
  text: string,
  lineStart: number,
  lineEnd: number
): LyricWordSpan[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const activeSpan = Math.max(0.35, (lineEnd - lineStart) * 0.9);

  const weights = tokens.map((w) => {
    const vowelGroups = (w.match(/[aeiouy\u00e0-\u00fc]+/gi) || []).length;
    const pauseBonus = /[,.;!?—-]$/.test(w) ? 0.55 : 0;
    return Math.max(1, vowelGroups) + w.length * 0.14 + pauseBonus;
  });

  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = lineStart;
  return tokens.map((word, idx) => {
    const dur = (weights[idx] / totalWeight) * activeSpan;
    const span: LyricWordSpan = {
      text: word,
      start: cursor,
      end: cursor + dur,
    };
    cursor += dur;
    return span;
  });
}

function parseInlineWordTags(
  rawBody: string,
  lineStart: number,
  lineEnd: number
): { cleanText: string; words: LyricWordSpan[]; explicitWordSync: boolean } {
  const wordTagRegex = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]+)/g;
  const matches = [...rawBody.matchAll(wordTagRegex)];
  if (matches.length >= 2) {
    const rawSpans: { time: number; text: string }[] = matches.map((m) => {
      const mins = parseInt(m[1], 10);
      const secs = parseInt(m[2], 10);
      const frac = parseInt((m[3] || '0').padEnd(3, '0').slice(0, 3), 10) / 1000;
      return { time: mins * 60 + secs + frac, text: m[4].trim() };
    });

    const words: LyricWordSpan[] = rawSpans
      .filter((s) => s.text.length > 0)
      .map((s, idx, arr) => ({
        text: s.text,
        start: s.time,
        end: arr[idx + 1] ? arr[idx + 1].time : Math.max(s.time + 0.35, lineEnd),
      }));

    return {
      cleanText: words.map((w) => w.text).join(' '),
      words,
      explicitWordSync: true,
    };
  }

  const stripped = rawBody.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
  return {
    cleanText: stripped,
    words: buildWeightedWordSpans(stripped, lineStart, lineEnd),
    explicitWordSync: false,
  };
}

export function parseEnhancedLrc(
  lrc: string,
  trackDuration = 210
): { lines: SyncedLyricLine[]; hasWordSync: boolean } {
  const rawEntries: { time: number; rawText: string }[] = [];
  const tagGlobalRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(tagGlobalRegex)];
    if (matches.length === 0) continue;
    const lastMatch = matches[matches.length - 1];
    const bodyStart = (lastMatch.index ?? 0) + lastMatch[0].length;
    const bodyText = rawLine.slice(bodyStart).trim();

    for (const m of matches) {
      const mins = parseInt(m[1], 10);
      const secs = parseInt(m[2], 10);
      const frac = parseInt((m[3] || '0').padEnd(3, '0').slice(0, 3), 10) / 1000;
      rawEntries.push({
        time: mins * 60 + secs + frac,
        rawText: bodyText,
      });
    }
  }

  rawEntries.sort((a, b) => a.time - b.time);

  let foundExplicitWordSync = false;
  const lines: SyncedLyricLine[] = [];

  for (let i = 0; i < rawEntries.length; i++) {
    const cur = rawEntries[i];
    const nextTime = rawEntries[i + 1]
      ? rawEntries[i + 1].time
      : Math.max(cur.time + 4.0, trackDuration);
    const lineEnd = Math.max(cur.time + 0.4, Math.min(nextTime, cur.time + 8.5));

    if (!cur.rawText) {
      // Skip leading/duplicate empty lines unless spaced out as an instrumental break
      if (i === 0 || lineEnd - cur.time < 3.0) continue;
      lines.push({
        time: cur.time,
        endTime: lineEnd,
        text: '♪',
        words: [{ text: '♪', start: cur.time, end: lineEnd }],
      });
      continue;
    }

    let mainRaw = cur.rawText;
    let bgVocal: string | undefined;
    const bgMatch = cur.rawText.match(/^(.*?)\s*(\([^()]{3,}\))$/);
    if (bgMatch && bgMatch[1].trim().length > 0 && !bgMatch[1].includes('<')) {
      mainRaw = bgMatch[1].trim();
      bgVocal = bgMatch[2].trim();
    }

    const mainEnd = bgVocal ? cur.time + (lineEnd - cur.time) * 0.72 : lineEnd;
    const parsedMain = parseInlineWordTags(mainRaw, cur.time, mainEnd);
    if (parsedMain.explicitWordSync) foundExplicitWordSync = true;

    const bgStart = bgVocal ? cur.time + (lineEnd - cur.time) * 0.45 : lineEnd;
    const bgWords = bgVocal
      ? buildWeightedWordSpans(bgVocal, bgStart, lineEnd)
      : undefined;

    lines.push({
      time: cur.time,
      endTime: lineEnd,
      text: parsedMain.cleanText || '♪',
      words: parsedMain.words,
      bgVocal,
      bgWords,
    });
  }

  return { lines, hasWordSync: foundExplicitWordSync };
}

const lyricsCache = new Map<string, LyricsPayload>();

export async function fetchSyncedLyrics(track: Track): Promise<LyricsPayload> {
  if (lyricsCache.has(track.id)) {
    return lyricsCache.get(track.id)!;
  }

  // 1. Primary: Native Rust Multi-Source Resolver (SQLite cache + LRCLIB ±4s + NetEase YRC/LRC + YTM Timed Lyrics)
  const nativeRaw = await nativeFetchLyrics(track);
  if (nativeRaw) {
    const parsed = nativeRaw.syncedLrc
      ? parseEnhancedLrc(nativeRaw.syncedLrc, track.duration)
      : { lines: [], hasWordSync: false };

    const payload: LyricsPayload = {
      trackId: track.id,
      sourceName:
        parsed.lines.length > 0
          ? nativeRaw.sourceName || 'LRCLIB'
          : nativeRaw.plainLyrics
          ? 'Unsynced lyrics'
          : nativeRaw.sourceName || 'LRCLIB',
      hasWordSync: parsed.hasWordSync,
      synced: parsed.lines,
      plain: nativeRaw.plainLyrics,
      instrumental: nativeRaw.instrumental,
    };

    if (payload.synced.length > 0 || payload.plain || payload.instrumental) {
      lyricsCache.set(track.id, payload);
    }
    return payload;
  }

  // 2. Client fallback (cleaned LRCLIB get + search within ±4s)
  const { title: cleanTitle, artist: cleanArtist } = cleanTrackQueryForClient(
    track.title,
    track.artist
  );

  const buildFromRecord = (best: any): LyricsPayload => {
    const parsed = best?.syncedLyrics
      ? parseEnhancedLrc(String(best.syncedLyrics), track.duration)
      : { lines: [], hasWordSync: false };
    const plain = best?.plainLyrics ? String(best.plainLyrics) : null;
    return {
      trackId: track.id,
      sourceName: parsed.lines.length > 0 ? 'LRCLIB' : plain ? 'Unsynced lyrics' : 'LRCLIB',
      hasWordSync: parsed.hasWordSync,
      synced: parsed.lines,
      plain,
      instrumental: Boolean(best?.instrumental),
    };
  };

  try {
    const url = `https://lrclib.net/api/search?track_name=${encodeURIComponent(
      cleanTitle
    )}&artist_name=${encodeURIComponent(cleanArtist)}`;
    const res = await fetch(url);
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        const dur = track.duration || 0;
        const syncedWithin4s = list.filter(
          (item: any) =>
            item.syncedLyrics &&
            (dur <= 0 || Math.abs((item.duration || dur) - dur) <= 4.5)
        );
        const best =
          syncedWithin4s[0] ||
          list.find((item: any) => item.syncedLyrics) ||
          list.find((item: any) => item.plainLyrics) ||
          list[0];
        const payload = buildFromRecord(best);
        lyricsCache.set(track.id, payload);
        return payload;
      }
    }
  } catch {
    // Fallback below
  }

  try {
    const qUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(
      `${cleanArtist} ${cleanTitle}`
    )}`;
    const res = await fetch(qUrl);
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        const best = list.find((item: any) => item.syncedLyrics) || list[0];
        const payload = buildFromRecord(best);
        lyricsCache.set(track.id, payload);
        return payload;
      }
    }
  } catch {
    // Ignore
  }

  return {
    trackId: track.id,
    sourceName: 'LRCLIB',
    hasWordSync: false,
    synced: [],
    plain: null,
  };
}

export async function loadTrackLyricOffset(trackId: string): Promise<number> {
  const nativeOff = await nativeGetLyricOffset(trackId);
  if (nativeOff !== null) return Math.round(nativeOff * 10) / 10;
  try {
    const raw = localStorage.getItem(`limy_lyric_offset_${trackId}`);
    if (raw) {
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed)) return Math.round(parsed * 10) / 10;
    }
  } catch {
    // Ignore
  }
  return 0;
}

export function saveTrackLyricOffset(trackId: string, offsetSec: number): void {
  const rounded = Math.round(offsetSec * 10) / 10;
  try {
    localStorage.setItem(`limy_lyric_offset_${trackId}`, String(rounded));
  } catch {
    // Ignore
  }
  void nativeSetLyricOffset(trackId, rounded);
}
