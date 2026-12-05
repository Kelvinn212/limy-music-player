import type { Track } from '../types/music';
import { isTauriDesktop, nativeEnrichTrackDurations, nativeRecordTrackDuration } from './nativeBridge';

const durations = new Map<string, number>();
const pending = new Set<string>();
const lastAttempt = new Map<string, number>();
const listeners = new Set<() => void>();

const hasDuration = (seconds: number) => Number.isFinite(seconds) && seconds > 0;

function videoIdForTrack(track: Track): string | null {
  if (track.source === 'local') return null;
  const id = track.videoId || (track.id.startsWith('ytm-') ? track.id.slice(4) : '');
  return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
}

function durationKey(track: Track): string {
  const videoId = videoIdForTrack(track);
  return videoId ? `ytm:${videoId}` : `track:${track.id}`;
}

function publish() {
  for (const listener of listeners) listener();
}

export function subscribeTrackDurations(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Fill missing values only; known catalog durations are never replaced by guesses. */
export function withKnownTrackDuration(track: Track): Track {
  if (hasDuration(track.duration)) return track;
  const duration = durations.get(durationKey(track));
  return duration ? { ...track, duration } : track;
}

export function withKnownTrackDurations(tracks: Track[]): Track[] {
  const next = tracks.map(withKnownTrackDuration);
  return next.some((track, index) => track !== tracks[index]) ? next : tracks;
}

/** Native results, saved collections, and media metadata share the same identity cache. */
export function rememberTrackDurations(tracks: Track[]): void {
  let changed = false;
  for (const track of tracks) {
    const key = durationKey(track);
    if (hasDuration(track.duration) && !durations.has(key)) {
      durations.set(key, track.duration);
      changed = true;
    }
  }
  if (changed) publish();
}

export async function enrichMissingTrackDurations(tracks: Track[]): Promise<void> {
  rememberTrackDurations(tracks);
  if (!isTauriDesktop()) return;
  const now = Date.now();
  const videoIds = [...new Set(tracks.filter((track) => !hasDuration(track.duration))
    .map(videoIdForTrack).filter((id): id is string => Boolean(id)))]
    .filter((id) => !durations.has(`ytm:${id}`) && !pending.has(id) &&
      now - (lastAttempt.get(id) ?? -Infinity) >= 60_000);
  if (videoIds.length === 0) return;
  for (const id of videoIds) {
    pending.add(id);
    lastAttempt.set(id, now);
  }
  try {
    // The Rust command limits metadata requests to six concurrent operations.
    const resolved = await nativeEnrichTrackDurations(videoIds);
    let changed = false;
    for (const id of videoIds) {
      const seconds = resolved[id];
      if (hasDuration(seconds) && !durations.has(`ytm:${id}`)) {
        durations.set(`ytm:${id}`, seconds);
        changed = true;
      }
    }
    if (changed) publish();
  } finally {
    for (const id of videoIds) pending.delete(id);
  }
}

export async function recordObservedTrackDuration(track: Track, seconds: number): Promise<void> {
  if (!hasDuration(seconds) || hasDuration(track.duration)) return;
  const key = durationKey(track);
  const videoId = videoIdForTrack(track);
  // HTML media duration is source time and must not be multiplied by playbackRate.
  // Match catalog whole seconds and the duration formatter; AAC padding can add
  // a fractional second that must not round the displayed track length upward.
  const observed = Math.max(1, Math.floor(seconds));
  const stored = videoId ? await nativeRecordTrackDuration(videoId, observed) : null;
  const duration = stored && hasDuration(stored) ? stored : (durations.get(key) || observed);
  if (durations.get(key) !== duration) {
    durations.set(key, duration);
    publish();
  }
}
