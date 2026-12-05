import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './AppIcon';
import { audioEngine } from '../services/audioEngine';
import { EqualizerPopover } from './EqualizerPopover';
import { AudioEffectsPopover } from './AudioEffectsPopover';
import { VolumePopover } from './VolumePopover';
import { PlayPauseGlyph, SpeakerGlyph } from './PlaybackControls';
import { SmartArtwork } from './SmartArtwork';
import type { CustomEqCurve, DspState, RouteView, Track } from '../types/music';

interface PlayerBarProps {
  track: Track | null;
  isPlaying: boolean;
  isBuffering: boolean;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: 'off' | 'all' | 'one';
  liked: boolean;
  showExplicit: boolean;
  queueOpen: boolean;
  dsp: DspState;
  customEqCurves: CustomEqCurve[];
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (seconds: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: () => void;
  onToggleQueue: () => void;
  onOpenFullscreenPlayer: () => void;
  onChangeDsp: (patch: Partial<DspState>) => void;
  onSaveCustomEqCurve: (name: string) => void;
  onDeleteCustomEqCurve: (id: string) => void;
  onNavigate: (view: RouteView) => void;
}

const CapsuleUtilityBtn: React.FC<{
  tooltip: string;
  active?: boolean;
  pillHighlight?: boolean;
  buttonRef?: React.RefObject<HTMLButtonElement>;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  feedback?: 'toggle' | 'repeat' | 'mute';
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
  onWheel?: (e: React.WheelEvent) => void;
  children: React.ReactNode;
}> = ({
  tooltip,
  active = false,
  pillHighlight = false,
  buttonRef,
  onClick,
  onWheel,
  feedback,
  onKeyDown,
  children,
}) => (
  <div className="relative group flex items-center justify-center">
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      onKeyDown={onKeyDown}
      data-enabled={active}
      onWheel={onWheel}
      aria-label={tooltip}
      className={`${feedback === 'toggle' || feedback === 'repeat' ? 'limy-control-state' : ''} w-[34px] h-[34px] rounded-[10px] flex items-center justify-center transition-all duration-150 active:scale-95 ${
        pillHighlight
          ? 'bg-[rgba(255,255,255,0.12)] text-[var(--text-primary)]'
          : active
          ? 'bg-[var(--bg-utility-hover)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[rgba(255,255,255,0.08)]'
      }`}
    >
      {children}
    </button>
    <div
      role="tooltip"
      className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute bottom-[44px] left-1/2 -translate-x-1/2 z-50 px-[8px] py-[4px] rounded-[7px] text-[11.5px] font-medium whitespace-nowrap"
      style={{
        backgroundColor: 'var(--bg-popover)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-popover)',
        boxShadow: 'var(--shadow-popover)',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
      }}
    >
      {tooltip}
    </div>
  </div>
);

export const PlayerBar: React.FC<PlayerBarProps> = ({
  track,
  isPlaying,
  isBuffering,
  duration,
  volume,
  muted,
  shuffle,
  repeatMode,
  liked,
  showExplicit,
  queueOpen,
  dsp,
  customEqCurves,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onToggleQueue,
  onOpenFullscreenPlayer,
  onChangeDsp,
  onSaveCustomEqCurve,
  onDeleteCustomEqCurve,
  onNavigate,
}) => {
  const [openPopover, setOpenPopover] = useState<'none' | 'eq' | 'fx' | 'vol'>('none');
  const seekBarRef = useRef<HTMLDivElement>(null);
  const seekingPointer = useRef<number | null>(null);
  const barRootRef = useRef<HTMLElement | null>(null);

  const eqBtnRef = useRef<HTMLButtonElement>(null);
  const fxBtnRef = useRef<HTMLButtonElement>(null);
  const volBtnRef = useRef<HTMLButtonElement>(null);
  const lyricsBtnRef = useRef<HTMLButtonElement>(null);
  const volCloseTimerRef = useRef<number | null>(null);

  const safeDur = Number.isFinite(duration) && duration > 0 ? duration : Math.max(0, track?.duration || 0);
  const canSeek = Boolean(track && safeDur > 0);
  const drawProgress = useCallback((seconds: number) => {
    const ratio = safeDur > 0 ? Math.max(0, Math.min(1, seconds / safeDur)) : 0;
    seekBarRef.current?.style.setProperty('--seek-progress', String(ratio));
    seekBarRef.current?.setAttribute('aria-valuenow', String(Math.round(seconds)));
  }, [safeDur]);
  const seekFromPointer = (clientX: number) => {
    const rect = seekBarRef.current?.getBoundingClientRect();
    if (!canSeek || !rect || !rect.width) return;
    const seconds = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * safeDur;
    drawProgress(seconds);
    onSeek(seconds);
  };
  const effectiveVolume = muted ? 0 : volume;

  const clearVolTimer = useCallback(() => {
    if (volCloseTimerRef.current !== null) {
      window.clearTimeout(volCloseTimerRef.current);
      volCloseTimerRef.current = null;
    }
  }, []);

  const scheduleVolClose = useCallback(() => {
    clearVolTimer();
    volCloseTimerRef.current = window.setTimeout(() => {
      volCloseTimerRef.current = null;
      setOpenPopover((p) => (p === 'vol' ? 'none' : p));
    }, 180);
  }, [clearVolTimer]);

  useEffect(() => clearVolTimer, [clearVolTimer]);

  useEffect(() => {
    let rafId = 0;
    let timer = 0;
    const syncBar = () => {
      const cur = audioEngine.getCurrentTime();
      if (seekingPointer.current === null) drawProgress(track ? cur : 0);
      if (isPlaying) {
        rafId = requestAnimationFrame(syncBar);
      } else if (track) {
        timer = window.setTimeout(syncBar, 250);
      }
    };
    syncBar();
    return () => { cancelAnimationFrame(rafId); clearTimeout(timer); };
  }, [isPlaying, drawProgress, track?.id]);

  useEffect(() => { seekingPointer.current = null; }, [track?.id]);

  useEffect(() => {
    if (openPopover === 'none') return;
    const onDocPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-limy-portal-popover]')) return;
      if (barRootRef.current && !barRootRef.current.contains(e.target as Node)) {
        setOpenPopover('none');
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover('none');
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [openPopover]);

  const hasActiveEq = dsp.eqEnabled && dsp.eqGains.some((g) => Math.abs(g) > 0.05);
  const hasActiveFx =
    Math.abs(dsp.speed - 1.0) > 0.01 || Math.abs(dsp.pitch) > 0.05;

  const computePortalRightAnchor = (btn: HTMLButtonElement | null, width: number) => {
    if (!btn || typeof window === 'undefined') return { right: 20, bottom: 86 };
    const rect = btn.getBoundingClientRect();
    const idealLeft = rect.left + rect.width / 2 - width / 2;
    const clampedLeft = Math.max(16, Math.min(window.innerWidth - width - 16, idealLeft));
    return {
      left: clampedLeft,
      bottom: window.innerHeight - rect.top + 12,
    };
  };

  const eqPos = openPopover === 'eq' ? computePortalRightAnchor(eqBtnRef.current, 372) : null;
  const fxPos = openPopover === 'fx' ? computePortalRightAnchor(fxBtnRef.current, 352) : null;

  return (
    <footer
      ref={barRootRef}
      className="w-full h-[76px] relative z-30 shrink-0 chrome-no-select limy-docked-player theme-surface"
    >
      <div className="limy-player-tint" aria-hidden="true" />
      <div
        ref={seekBarRef}
        className="limy-docked-seek"
        role="slider"
        aria-label="Seek track"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDur)}
        aria-valuenow={Math.round(track ? audioEngine.getCurrentTime() : 0)}
        aria-disabled={!canSeek}
        tabIndex={canSeek ? 0 : -1}
        onKeyDown={e => {
          const current = audioEngine.getCurrentTime();
          const targets: Record<string, number> = { Home: 0, End: safeDur, ArrowLeft: current - 5, ArrowRight: current + 5, ArrowDown: current - 5, ArrowUp: current + 5 };
          if (!canSeek || !(e.key in targets)) return;
          e.preventDefault();
          e.stopPropagation();
          const seconds = Math.max(0, Math.min(safeDur, targets[e.key]));
          drawProgress(seconds);
          onSeek(seconds);
        }}
        onPointerDown={e => {
          if (e.button !== 0 || !canSeek) return;
          e.preventDefault();
          seekingPointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.dataset.dragging = 'true';
          seekFromPointer(e.clientX);
        }}
        onPointerMove={e => {
          if (seekingPointer.current === e.pointerId) seekFromPointer(e.clientX);
        }}
        onPointerUp={e => {
          if (seekingPointer.current !== e.pointerId) return;
          seekFromPointer(e.clientX);
          seekingPointer.current = null;
          e.currentTarget.dataset.dragging = 'false';
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onLostPointerCapture={e => {
          seekingPointer.current = null;
          e.currentTarget.dataset.dragging = 'false';
        }}
        onPointerCancel={e => {
          seekingPointer.current = null;
          e.currentTarget.dataset.dragging = 'false';
        }}
      >
        <span className="limy-docked-seek-track"><span className="limy-docked-seek-fill" /></span>
        <span className="limy-docked-seek-thumb" />
      </div>

      {/* Main 3-Zone Translucent Glass Bar */}
      <div
        className="relative z-10 w-full h-full px-[20px] grid items-center"
        style={{ gridTemplateColumns: '1.1fr 0.8fr 1.1fr' }}
      >
        {/* LEFT ZONE: Artwork + Title/Artist + Solid Heart */}
        <div className="flex items-center min-w-0 pr-[12px] cursor-default">
          {track ? (
            <>
              <button
                type="button"
                onClick={onOpenFullscreenPlayer}
                title="Open lyrics player"
                className="w-[48px] h-[48px] rounded-[9px] overflow-hidden shrink-0 flex items-center justify-center group"
                style={{
                  backgroundColor: 'var(--bg-pill)',
                  border: '1px solid var(--artwork-ring)',
                }}
              >
                <SmartArtwork
                  src={track.artwork}
                  alt={track.title}
                  title={track.title}
                  artist={track.artist}
                  videoId={track.videoId}
                  iconSize={20}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                />
              </button>

              <div className="ml-[13px] min-w-0">
                <button
                  type="button"
                  onClick={onOpenFullscreenPlayer}
                  className="block max-w-full text-left text-[14px] font-bold text-[var(--text-primary)] hover:underline truncate leading-tight"
                >
                  {track.title}
                </button>
                <div className="flex items-center gap-[5px] mt-[2.5px]">
                  {showExplicit && track.explicit && (
                    <span
                      className="px-[4px] h-[13px] rounded-[3px] text-[9px] font-bold inline-flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-pill-hover)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      E
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate({
                        kind: 'collection',
                        collectionType: 'artist',
                        id: track.artistId || `dz-${track.artist}`,
                        title: track.artist,
                      });
                    }}
                    className="text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate transition-colors"
                  >
                    {track.artist}
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={onToggleLike}
                aria-label={liked ? 'Remove from Liked songs' : 'Save to Liked songs'}
                className={`ml-[12px] w-[32px] h-[32px] rounded-[9px] flex items-center justify-center shrink-0 transition-all active:scale-95 hover:bg-[var(--bg-utility-hover)] ${
                  liked
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--nav-inactive)] hover:text-[var(--text-primary)]'
                }`}
              >
                <AppIcon
                  icon={liked ? 'solar:heart-bold' : 'solar:heart-linear'}
                  size={19}
                />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-[12px] text-[var(--text-muted)] text-[12.5px]">
              <div
                className="w-[48px] h-[48px] rounded-[9px] flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--bg-pill)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <AppIcon icon="solar:vinyl-record-bold" size={22} />
              </div>
              <span>No track selected</span>
            </div>
          )}
        </div>

        {/* CENTER ZONE: Soft-Rounded Solid Transport Icons */}
        <div className="flex items-center justify-center gap-[18px]">
          <button
            type="button"
            onClick={onPrev}
            aria-label="Previous"
            className="w-[34px] h-[34px] rounded-full flex items-center justify-center text-[var(--text-primary)] opacity-85 hover:opacity-100 hover:bg-[var(--bg-utility-hover)] active:scale-95 transition-all"
          >
            <AppIcon icon="solar:skip-previous-bold" size={21} />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="limy-transport-button relative w-[42px] h-[42px] rounded-full flex items-center justify-center"
            aria-busy={isBuffering}
            style={{
              backgroundColor: 'var(--cta-bg)',
              color: 'var(--cta-ink)',
            }}
          >
            <PlayPauseGlyph playing={isPlaying} size={20} />
            {isBuffering && <span aria-hidden="true" className="absolute inset-[3px] border border-transparent border-t-current rounded-full animate-spin" />}
          </button>

          <button
            type="button"
            onClick={onNext}
            aria-label="Next"
            className="w-[34px] h-[34px] rounded-full flex items-center justify-center text-[var(--text-primary)] opacity-85 hover:opacity-100 hover:bg-[var(--bg-utility-hover)] active:scale-95 transition-all"
          >
            <AppIcon icon="solar:skip-next-bold" size={21} />
          </button>
        </div>

        {/* RIGHT ZONE: Unified Sleek Dark Rounded Control Capsule */}
        <div className="flex items-center justify-end cursor-default">
          <div
            className="flex items-center"
            style={{
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              borderRadius: '14px',
              padding: '4px 6px',
              gap: '4px',
            }}
          >
            {/* 1. Shuffle */}
            <CapsuleUtilityBtn
              tooltip={`Shuffle: ${shuffle ? 'on' : 'off'}`}
              active={shuffle}
              feedback="toggle"
              onClick={onToggleShuffle}
            >
              <AppIcon icon="solar:shuffle-linear" size={18.5} />
            </CapsuleUtilityBtn>

            {/* 2. Repeat */}
            <CapsuleUtilityBtn
              tooltip={`Repeat: ${repeatMode}`}
              active={repeatMode !== 'off'}
              feedback="repeat"
              onClick={onCycleRepeat}
            >
              <AppIcon
                icon={
                  repeatMode === 'one'
                    ? 'solar:repeat-one-minimalistic-linear'
                    : 'solar:repeat-linear'
                }
                size={18.5}
              />
            </CapsuleUtilityBtn>

            {/* 3. Equalizer */}
            <CapsuleUtilityBtn
              buttonRef={eqBtnRef}
              tooltip="Equalizer"
              pillHighlight={openPopover === 'eq' || hasActiveEq}
              onClick={() => {
                void audioEngine.ensureContextResumed();
                setOpenPopover((p) => (p === 'eq' ? 'none' : 'eq'));
              }}
            >
              <AppIcon icon="solar:tuning-2-linear" size={19} />
            </CapsuleUtilityBtn>

            {/* 4. Speed & Pitch */}
            <CapsuleUtilityBtn
              buttonRef={fxBtnRef}
              tooltip="Speed & Pitch"
              pillHighlight={openPopover === 'fx' || hasActiveFx}
              onClick={() => {
                void audioEngine.ensureContextResumed();
                setOpenPopover((p) => (p === 'fx' ? 'none' : 'fx'));
              }}
            >
              <AppIcon icon="solar:play-circle-linear" size={19.5} />
            </CapsuleUtilityBtn>

            {/* Volume */}
            <div
              onMouseEnter={() => {
                clearVolTimer();
                if (openPopover === 'none' || openPopover === 'vol') {
                  setOpenPopover('vol');
                }
              }}
              onFocus={() => { clearVolTimer(); setOpenPopover('vol'); }}
              onBlur={scheduleVolClose}
              onMouseLeave={scheduleVolClose}
            >
              <CapsuleUtilityBtn
                buttonRef={volBtnRef}
                tooltip={`${muted ? 'Unmute' : 'Mute'} (${effectiveVolume}%)`}
                feedback="mute"
                onKeyDown={e => {
                  if (e.key === 'ArrowUp' || (e.key === 'Tab' && !e.shiftKey && openPopover === 'vol')) {
                    e.preventDefault();
                    setOpenPopover('vol');
                    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#limy-volume-popover input')?.focus());
                  }
                }}
                pillHighlight={openPopover === 'vol'}
                onClick={() => {
                  clearVolTimer();
                  setOpenPopover('vol');
                  onToggleMute();
                }}
                onWheel={(e) => {
                  e.preventDefault();
                  const step = e.deltaY < 0 ? 4 : -4;
                  onVolumeChange(Math.max(0, Math.min(100, effectiveVolume + step)));
                }}
              >
                <SpeakerGlyph level={effectiveVolume} />
              </CapsuleUtilityBtn>
            </div>

            {/* 6. Open Fullscreen Lyrics Player */}
            <CapsuleUtilityBtn
              tooltip="Lyrics & Player (F)"
              buttonRef={lyricsBtnRef}
              onClick={onOpenFullscreenPlayer}
            >
              <AppIcon icon="solar:maximize-square-minimalistic-linear" size={18.5} />
            </CapsuleUtilityBtn>

            {/* 7. Subtle Vertical Divider (1px × 18px) */}
            <span
              aria-hidden="true"
              className="mx-[2px] shrink-0"
              style={{
                width: '1px',
                height: '18px',
                backgroundColor: 'rgba(255, 255, 255, 0.14)',
              }}
            />

            {/* 8. Queue Drawer */}
            <CapsuleUtilityBtn
              tooltip="Queue (Q)"
              pillHighlight={queueOpen}
              onClick={onToggleQueue}
            >
              <AppIcon icon="solar:playlist-linear" size={18.5} />
            </CapsuleUtilityBtn>
          </div>
        </div>
      </div>

      {/* Portal Popovers (Never clipped by overflow or stacking contexts!) */}
      <VolumePopover
        open={openPopover === 'vol'}
        anchorEl={volBtnRef.current}
        nextButton={lyricsBtnRef.current}
        volume={volume}
        muted={muted}
        onVolumeChange={onVolumeChange}
        onToggleMute={onToggleMute}
        onMouseEnter={clearVolTimer}
        onMouseLeave={scheduleVolClose}
      />

      {openPopover === 'eq' &&
        eqPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-limy-portal-popover="eq"
            className="fixed"
            style={{
              left: `${eqPos.left}px`,
              bottom: `${eqPos.bottom}px`,
              zIndex: 9998,
            }}
          >
            <EqualizerPopover
              dsp={dsp}
              customCurves={customEqCurves}
              onChangeDsp={onChangeDsp}
              onSaveCustomCurve={onSaveCustomEqCurve}
              onDeleteCustomCurve={onDeleteCustomEqCurve}
            />
          </div>,
          document.body
        )}

      {openPopover === 'fx' &&
        fxPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-limy-portal-popover="fx"
            className="fixed"
            style={{
              left: `${fxPos.left}px`,
              bottom: `${fxPos.bottom}px`,
              zIndex: 9998,
            }}
          >
            <AudioEffectsPopover dsp={dsp} onChangeDsp={onChangeDsp} />
          </div>,
          document.body
        )}
    </footer>
  );
};
