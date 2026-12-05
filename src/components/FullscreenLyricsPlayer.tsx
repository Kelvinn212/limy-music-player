import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppIcon } from './AppIcon';
import { audioEngine } from '../services/audioEngine';
import {
  fetchSyncedLyrics,
  loadTrackLyricOffset,
  saveTrackLyricOffset,
} from '../services/musicService';
import { WebGLAmbientCanvas } from './WebGLAmbientCanvas';
import { PlayPauseGlyph, SaveGlyph, VolumeControl } from './PlaybackControls';
import { WindowGlyph } from './TopChrome';
import { SmartArtwork } from './SmartArtwork';
import { formatDuration } from './LimyLogo';
import type { LyricWordSpan, LyricsPayload, Track } from '../types/music';

interface FullscreenLyricsPlayerProps {
  open: boolean;
  track: Track | null;
  isPlaying: boolean;
  isBuffering: boolean;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: 'off' | 'all' | 'one';
  liked: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (seconds: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: () => void;
  onClose: () => void;
}

export const FullscreenLyricsPlayer: React.FC<FullscreenLyricsPlayerProps> = ({
  open,
  track,
  isPlaying,
  isBuffering,
  duration,
  volume,
  muted,
  shuffle,
  repeatMode,
  liked,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onClose,
}) => {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  const [lyrics, setLyrics] = useState<LyricsPayload | null>(null);
  const [syncOffsetSec, setSyncOffsetSec] = useState(0);
  const seekBarRef = useRef<HTMLDivElement>(null);
  const seekingPointer = useRef<number | null>(null);
  const seekFillRef = useRef<HTMLDivElement>(null);
  const elapsedLabelRef = useRef<HTMLSpanElement>(null);
  const lyricTrack = useRef<string>();
  const [loading, setLoading] = useState(false);
  const [leavingLyrics, setLeavingLyrics] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    } else {
      setVisible(false);
      const timer = window.setTimeout(() => setMounted(false), 350);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (!track) {
      lyricTrack.current = undefined;
      setLyrics(null);
      setSyncOffsetSec(0);
      setLoading(false);
      setLeavingLyrics(false);
      return;
    }
    if (!open) return;
    let cancelled = false;
    const changedTrack = Boolean(lyricTrack.current && lyricTrack.current !== track.id);
    const transitionMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
    setLeavingLyrics(changedTrack);
    setLoading(!changedTrack);
    setSyncOffsetSec(0);
    let timer: number | undefined;
    void loadTrackLyricOffset(track.id).then((value) => {
      if (!cancelled) setSyncOffsetSec(value);
    });
    const incoming = fetchSyncedLyrics(track).catch(() => null);
    const showIncoming = () => {
      setLoading(true);
      void incoming.then(result => {
        if (cancelled) return;
        lyricTrack.current = track.id;
        setLyrics(result);
        setLoading(false);
        setLeavingLyrics(false);
      });
    };
    if (changedTrack && transitionMs > 0) timer = window.setTimeout(showIncoming, transitionMs);
    else showIncoming();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, track?.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const adjustOffset = useCallback(
    (delta: number) => {
      setSyncOffsetSec((prev) => {
        const next = Math.max(-15, Math.min(15, Math.round((prev + delta) * 10) / 10));
        if (track?.id) {
          saveTrackLyricOffset(track.id, next);
        }
        return next;
      });
    },
    [track?.id]
  );

  const safeDur = Number.isFinite(duration) && duration > 0 ? duration : Math.max(0, track?.duration || 0);
  const canSeek = Boolean(track && safeDur > 0);

  useEffect(() => {
    if (!open || !mounted) return;
    let frame = 0;
    let timer = 0;
    let lastSecond = -1;
    const tick = () => {
      const current = audioEngine.getCurrentTime();
      const ratio = safeDur > 0 ? Math.min(1, Math.max(0, current / safeDur)) : 0;
      if (seekingPointer.current === null && seekFillRef.current) seekFillRef.current.style.transform = `scaleX(${ratio})`;
      const second = Math.floor(current);
      if (seekingPointer.current === null && second !== lastSecond) {
        if (elapsedLabelRef.current) elapsedLabelRef.current.textContent = formatDuration(current, true);
        seekBarRef.current?.setAttribute('aria-valuenow', String(second));
        lastSecond = second;
      }
      if (isPlaying) frame = requestAnimationFrame(tick);
      else timer = window.setTimeout(tick, 200);
    };
    tick();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [open, mounted, safeDur, isPlaying]);

  if (!mounted) return null;

  const updateSeekFromPointer = (clientX: number) => {
    const el = seekBarRef.current;
    if (!el || !canSeek) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    if (seekFillRef.current) seekFillRef.current.style.transform = `scaleX(${ratio})`;
    if (elapsedLabelRef.current) {
      elapsedLabelRef.current.textContent = formatDuration(ratio * safeDur, true);
    }
    el.setAttribute('aria-valuenow', String(Math.round(ratio * safeDur)));
    onSeek(ratio * safeDur);
  };

  return (
    <div
      className="fixed inset-0 pt-[44px] z-40 bg-[#070709] text-white flex flex-col overflow-hidden chrome-no-select will-change-transform transition-all duration-[340ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
      style={{
        transform: visible ? 'translate3d(0, 0, 0)' : 'translate3d(0, 100%, 0)',
        opacity: visible ? 1 : 0.4,
      }}
    >
      {/* Dedicated Low-Cost GPU WebGL2 Fluid Ambient Mesh */}
      <div className="absolute inset-0 pointer-events-none">
        <WebGLAmbientCanvas active={mounted} intensity="fullscreen" isPlaying={isPlaying} />
        <div className="absolute inset-0 bg-black/42" />
      </div>

      {/* Player actions stay below the shared native titlebar. */}
      <header
        className="relative z-10 h-[54px] px-[24px] flex items-center justify-between shrink-0"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse fullscreen player"
          className="w-[34px] h-[34px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.1] flex items-center justify-center text-white/90 hover:text-white transition-colors"
        >
          <AppIcon icon="solar:alt-arrow-down-linear" size={19} />
        </button>

        <div className="flex items-center gap-[10px]">
          {lyrics?.trackId === track?.id && Boolean(lyrics?.synced.length) && (
            <div className="h-[30px] px-[6px] rounded-full bg-white/[0.08] border border-white/[0.09] flex items-center gap-[6px] text-[12px]">
              <button
                type="button"
                onClick={() => adjustOffset(-0.1)}
                aria-label="Delay lyric sync (-0.1s)"
                title="Shift lyrics later (-0.1s)"
                className="w-[20px] h-[20px] rounded-full hover:bg-white/12 flex items-center justify-center text-white/75 hover:text-white"
              >
                <WindowGlyph variant="minimize" size={13} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSyncOffsetSec(0);
                  if (track?.id) saveTrackLyricOffset(track.id, 0);
                }}
                title="Click to reset sync offset to 0.0s"
                className="min-w-[40px] text-center text-white/90 font-medium tabular-nums hover:text-white"
              >
                {syncOffsetSec > 0
                  ? `+${syncOffsetSec.toFixed(1)}`
                  : syncOffsetSec.toFixed(1)}
                s
              </button>
              <button
                type="button"
                onClick={() => adjustOffset(0.1)}
                aria-label="Advance lyric sync (+0.1s)"
                title="Shift lyrics earlier (+0.1s)"
                className="w-[20px] h-[20px] rounded-full hover:bg-white/12 flex items-center justify-center text-white/75 hover:text-white"
              >
                <AppIcon icon="mingcute:add-line" size={13} />
              </button>
            </div>
          )}
        </div>

        <div className="w-[34px]" aria-hidden="true" />
      </header>

      {/* 2-Column Split Layout */}
      <div className="relative z-10 flex-1 min-h-0 px-[48px] pb-[32px] grid grid-cols-1 md:grid-cols-12 gap-[40px] items-center">
        {/* LEFT COLUMN */}
        <div className="md:col-span-5 flex flex-col items-center justify-center max-w-[376px] w-full mx-auto">
          <CoverStack track={track} playing={isPlaying} />
          <div className="w-full mt-[22px] flex items-center justify-between gap-[12px]">
            <TrackCaption track={track} />

            <button
              type="button"
              onClick={onToggleLike}
              aria-pressed={liked}
              aria-label={liked ? 'Saved in Liked songs' : 'Save to Liked songs'}
              className={`w-[32px] h-[32px] rounded-full flex items-center justify-center shrink-0 transition-all duration-200 active:scale-95 ${
                liked
                  ? 'bg-white text-[#0A0A0B]'
                  : 'bg-white/[0.1] hover:bg-white/[0.18] text-white border border-white/[0.12]'
              }`}
            >
              <SaveGlyph saved={liked} />
            </button>
          </div>

          {/* GPU Seek Scrubber */}
          <div className="w-full mt-[18px]">
            <div
              ref={seekBarRef}
              role="slider"
              tabIndex={canSeek ? 0 : -1}
              aria-label="Seek position"
              aria-valuemin={0}
              aria-valuemax={Math.round(safeDur)}
              aria-valuenow={Math.round(audioEngine.getCurrentTime())}
              aria-disabled={!canSeek}
              onKeyDown={e => {
                const current = audioEngine.getCurrentTime();
                const targets: Record<string, number> = { Home: 0, End: safeDur, ArrowLeft: current - 5, ArrowRight: current + 5 };
                if (canSeek && e.key in targets) {
                  e.preventDefault();
                  e.stopPropagation();
                  onSeek(Math.max(0, Math.min(safeDur, targets[e.key])));
                }
              }}
              onPointerDown={(e) => {
                if (e.button !== 0 || !canSeek) return;
                e.preventDefault();
                seekingPointer.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateSeekFromPointer(e.clientX);
              }}
              onPointerMove={(e) => {
                if (seekingPointer.current !== e.pointerId) return;
                updateSeekFromPointer(e.clientX);
              }}
              onPointerUp={e => {
                if (seekingPointer.current !== e.pointerId) return;
                updateSeekFromPointer(e.clientX);
                seekingPointer.current = null;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              }}
              onPointerCancel={() => { seekingPointer.current = null; }}
              onLostPointerCapture={() => { seekingPointer.current = null; }}
              className="limy-range-control h-[20px] flex items-center cursor-pointer touch-none"
            >
              <div className="limy-range-track">
                <div
                  ref={seekFillRef}
                  className="w-full h-full rounded-full bg-white origin-left will-change-transform"
                  style={{ transform: 'scaleX(0)' }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-[11.5px] text-white/60 tabular-nums mt-[2px]">
              <span ref={elapsedLabelRef}>0:00</span>
              <span>{formatDuration(safeDur)}</span>
            </div>
          </div>

          {/* Centered Transport */}
          <div className="mt-[14px] flex items-center justify-center gap-[24px]">
            <button
              type="button"
              onClick={onToggleShuffle}
              data-enabled={shuffle}
              aria-pressed={shuffle}
              aria-label="Shuffle"
              className="limy-control-state"
            >
              <AppIcon icon="solar:shuffle-linear" size={19} />
            </button>

            <button
              type="button"
              onClick={onPrev}
              aria-label="Previous"
              className="text-white/85 hover:text-white active:scale-95 transition-all"
            >
              <AppIcon icon="solar:skip-previous-bold" size={23} />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              aria-busy={isBuffering}
              className="limy-transport-button relative w-[52px] h-[52px] flex items-center justify-center text-white"
            >
              <PlayPauseGlyph playing={isPlaying} size={30} />
              {isBuffering && <span aria-hidden="true" className="limy-buffer-ring" />}
            </button>

            <button
              type="button"
              onClick={onNext}
              aria-label="Next"
              className="text-white/85 hover:text-white active:scale-95 transition-all"
            >
              <AppIcon icon="solar:skip-next-bold" size={23} />
            </button>

            <button
              type="button"
              onClick={onCycleRepeat}
              data-enabled={repeatMode !== 'off'}
              aria-pressed={repeatMode !== 'off'}
              aria-label={`Repeat: ${repeatMode}`}
              className="limy-control-state"
            >
              <AppIcon
                icon={
                  repeatMode === 'one'
                    ? 'solar:repeat-one-minimalistic-linear'
                    : 'solar:repeat-linear'
                }
                size={19}
              />
            </button>
          </div>

          <div className="w-full mt-[18px]">
            <VolumeControl volume={volume} muted={muted} onVolumeChange={onVolumeChange} onToggleMute={onToggleMute} />
          </div>
        </div>

        <div className="md:col-span-7 h-full min-h-0 relative lyrics-viewport-mask">
          {loading ? (
            <div className="h-full flex items-center justify-center gap-2 text-white/60">
              <AppIcon icon="mingcute:loading-3-line" size={19} className="animate-spin" />
              <span>Synchronizing lyrics…</span>
            </div>
          ) : (
            <LyricViewport key={lyrics?.trackId} lyrics={lyrics} hasTrack={Boolean(track)} leaving={leavingLyrics}
              playing={open && isPlaying} syncOffset={syncOffsetSec} onSeek={onSeek} />
          )}
        </div>
      </div>
    </div>
  );
};

function CoverStack({ track, playing }: { track: Track | null; playing: boolean }) {
  const [displayed, setDisplayed] = useState(track);
  const [readyId, setReadyId] = useState(track?.id);
  const changing = Boolean(displayed && track && displayed.id !== track.id);
  const ready = readyId === track?.id;
  const onReady = useCallback(() => setReadyId(track?.id), [track?.id]);

  useEffect(() => {
    if (!ready || !track) return;
    const timer = window.setTimeout(() => setDisplayed(track), 320);
    return () => clearTimeout(timer);
  }, [ready, track]);

  const layers = track ? (changing && displayed ? [displayed, track] : [track]) : [];
  return (
    <div className="limy-cover" data-playing={playing}>
      <div className="limy-cover-frame">
        {layers.map(item => (
          <div key={item.id} className="limy-cover-layer"
            data-pose={changing ? (item.id === track?.id ? (ready ? 'visible' : 'waiting') : (ready ? 'outgoing' : 'visible')) : 'visible'}
            aria-hidden={item.id !== track?.id}>
            <SmartArtwork src={item.artwork} alt={item.title} title={item.title} artist={item.artist}
              videoId={item.videoId} iconSize={76} onReady={item.id === track?.id ? onReady : undefined} />
          </div>
        ))}
        {!track && <AppIcon icon="solar:vinyl-record-bold" size={76} className="text-white/35" />}
      </div>
    </div>
  );
}

function Caption({ track, outgoing }: { track: Track | null; outgoing?: boolean }) {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const node = title.current;
    if (!node) return;
    const measure = () => { node.dataset.overflow = String(node.scrollWidth > node.clientWidth + 1); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [track?.title]);
  return <div className={'limy-caption ' + (outgoing ? 'limy-caption-out' : 'limy-caption-in')} aria-hidden={outgoing}>
    <h1 ref={title} className="limy-title text-[20px] font-bold tracking-[-0.025em]" title={track?.title}>
      {track?.title || 'No track selected'}
    </h1>
    <div className="mt-[4px] flex items-center gap-[7px]">
      {track && <div className="w-[18px] h-[18px] rounded-full overflow-hidden border border-white/15 shrink-0">
        <SmartArtwork src={track.artwork} title={track.title} artist={track.artist} videoId={track.videoId} iconSize={10} />
      </div>}
      <span className="text-[14px] text-white/70 truncate">{track?.artist || 'Choose any song'}</span>
    </div>
  </div>;
}

function TrackCaption({ track }: { track: Track | null }) {
  const previous = useRef(track);
  const [outgoing, setOutgoing] = useState<Track | null>(null);
  useLayoutEffect(() => {
    if (previous.current?.id === track?.id) return;
    setOutgoing(previous.current);
    previous.current = track;
    const timer = window.setTimeout(() => setOutgoing(null), 220);
    return () => clearTimeout(timer);
  }, [track?.id]);
  return <div className="limy-caption-stack">
    {outgoing && outgoing.id !== track?.id && <Caption key={outgoing.id} track={outgoing} outgoing />}
    <Caption key={track?.id ?? 'empty'} track={track} />
  </div>;
}

function WordGroup({ words, playing, offset }: { words: LyricWordSpan[]; playing: boolean; offset: number }) {
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nodes = root.current?.children;
    if (!nodes) return;
    const lastProgress = words.map(() => -1);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, timer = 0;
    const tick = () => {
      const time = audioEngine.getCurrentTime() + offset;
      words.forEach(({start, end}, i) => {
        const value = Math.max(0, Math.min(1, (time - start) / Math.max(0.08, end - start)));
        if (lastProgress[i] === value) return;
        const el = nodes[i] as HTMLElement;
        el.style.opacity = String(0.35 + 0.65 * value);
        if (!reduced.matches) el.style.transform = `translateY(${-1.5 * value}px)`;
        lastProgress[i] = value;
      });
      if (playing) frame = requestAnimationFrame(tick);
      else timer = window.setTimeout(tick, 200);
    };
    tick();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [words, playing, offset]);
  return <span ref={root}>{words.map((w, i) => <span key={i} className="limy-lyric-word">{w.text} </span>)}</span>;
}

function LyricViewport({ lyrics, leaving, playing, syncOffset, hasTrack, onSeek }: {
  lyrics: LyricsPayload | null; leaving: boolean; playing: boolean; syncOffset: number;
  hasTrack: boolean; onSeek: (seconds: number) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const lines = useRef<(HTMLButtonElement | null)[]>([]);
  const manualTimer = useRef<number>();
  const manuallyScrolling = useRef(false);
  const [position, setPosition] = useState({ active: -1, gap: -1 });
  const lastPosition = useRef(position);
  const scrollToActive = useCallback(() => {
    const container = viewport.current;
    const {active, gap} = lastPosition.current;
    const line = lines.current[gap >= 0 ? gap : Math.max(0, active)];
    if (container && line) {
      container.scrollTo({
        top: Math.max(0, line.offsetTop - container.clientHeight * 0.32),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
  }, []);
  const manualScroll = () => {
    manuallyScrolling.current = true;
    clearTimeout(manualTimer.current);
    manualTimer.current = window.setTimeout(() => {
      manuallyScrolling.current = false;
      scrollToActive();
    }, 3000);
  };
  useEffect(() => () => clearTimeout(manualTimer.current), []);

  useLayoutEffect(() => {
    if (!lyrics?.synced.length || leaving) return;
    const synced = lyrics.synced;
    let frame = 0, timer = 0;
    const tick = () => {
      const time = audioEngine.getCurrentTime() + syncOffset;
      let lo = 0, hi = synced.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (synced[mid].time <= time) lo = mid + 1;
        else hi = mid - 1;
      }
      const current = synced[hi];
      let gap = -1;
      if (!current) gap = 0;
      else if (current.text === '♪' || time < (current.words[0]?.start ?? current.time)) gap = hi;
      else if (lo < synced.length && time > current.endTime && synced[lo].time - current.endTime > 2.5) gap = lo;
      if (hi !== lastPosition.current.active || gap !== lastPosition.current.gap) {
        lastPosition.current = { active: hi, gap };
        setPosition(lastPosition.current);
      }
      if (playing) frame = requestAnimationFrame(tick);
      else timer = window.setTimeout(tick, 200);
    };
    tick();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [lyrics, leaving, playing, syncOffset]);

  useEffect(() => {
    if (!manuallyScrolling.current && !leaving) scrollToActive();
  }, [position, leaving, scrollToActive]);

  return <div ref={viewport} onWheel={manualScroll} onTouchMove={manualScroll}
    className={'limy-lyric-viewport no-scrollbar ' + (leaving ? 'limy-lyrics-out' : 'limy-lyrics-in')}>
    {lyrics?.synced.length ? (
      <div className="flex flex-col gap-[22px] max-w-[640px]">
        {lyrics.synced.map((line, i) => {
          const active = i === position.active && position.gap < 0;
          const distance = Math.abs(i - Math.max(0, position.gap >= 0 ? position.gap : position.active));
          const explicitNote = line.text === '♪';
          const showNote = position.gap === i;
          return <button key={i} ref={el => { lines.current[i] = el; }} type="button"
            onClick={() => { manuallyScrolling.current = false; clearTimeout(manualTimer.current); onSeek(Math.max(0, line.time - syncOffset)); }}
            className="limy-lyric-line text-left rounded-lg py-1 px-[6px] -mx-[6px] hover:bg-white/[.06]">
            <span className="limy-note-slot" data-visible={showNote} data-explicit={explicitNote}
              data-playing={playing} aria-hidden="true"><span>♪</span></span>
            <span className="limy-lyric-text" style={{
              opacity: explicitNote ? 0 : active ? 1 : distance <= 1 ? 0.46 : distance === 2 ? 0.35 : 0.25,
              transform: active ? 'scale(1.02)' : 'scale(1)',
            }}>
              <span className="block text-[27px] xl:text-[31px] font-bold leading-[1.26] tracking-[-0.02em]">
                {active && line.words.length > 0 ? <WordGroup words={line.words} playing={playing} offset={syncOffset} /> : line.text}
              </span>
              {line.bgVocal && <span className="block mt-1 text-[0.78em] font-bold leading-snug text-white/75">
                {active && line.bgWords?.length ? <WordGroup words={line.bgWords} playing={playing} offset={syncOffset} /> : line.bgVocal}
              </span>}
            </span>
          </button>;
        })}
      </div>
    ) : lyrics?.plain ? <div className="max-w-[600px]">
      <div className="text-sm text-white/60 mb-4">Unsynced lyrics</div>
      <div className="whitespace-pre-wrap text-[22px] font-bold leading-[1.7] text-white/85">{lyrics.plain}</div>
    </div> : <div className="flex flex-col items-center justify-center gap-2 text-white/60">
      <AppIcon icon="solar:music-note-2-bold" size={32} />
      <span className="text-[15px]">{!hasTrack ? 'Select a song to see its lyrics.' : lyrics?.instrumental ? 'Instrumental track' : 'No synchronized lyrics available for this track yet.'}</span>
    </div>}
  </div>;
}
