import React from 'react';
import { AppIcon } from './AppIcon';
import { SmartArtwork } from './SmartArtwork';
import type { OverlayPosition, Track } from '../types/music';

interface MiniOverlayHudProps {
  enabled: boolean;
  position: OverlayPosition;
  track: Track | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onNext: () => void;
  onClose: () => void;
}

export const MiniOverlayHud: React.FC<MiniOverlayHudProps> = ({
  enabled,
  position,
  track,
  isPlaying,
  onTogglePlay,
  onNext,
  onClose,
}) => {
  if (!enabled || !track) return null;

  const posClass =
    position === 'top-left'
      ? 'top-[58px] left-[76px]'
      : position === 'top-middle'
      ? 'top-[58px] left-1/2 -translate-x-1/2'
      : 'top-[58px] right-[18px]';

  return (
    <div
      className={`popover-spring-in fixed ${posClass} z-40 h-[48px] pl-[7px] pr-[10px] rounded-full flex items-center gap-[10px] chrome-no-select`}
      style={{
        backgroundColor: 'var(--bg-popover)',
        border: '1px solid var(--border-popover)',
        boxShadow: 'var(--shadow-popover)',
      }}
    >
      <div className="w-[34px] h-[34px] rounded-full overflow-hidden bg-[var(--bg-pill)] shrink-0 flex items-center justify-center">
        <SmartArtwork
          src={track.artwork}
          title={track.title}
          artist={track.artist}
          videoId={track.videoId}
          iconSize={15}
        />
      </div>

      <div className="max-w-[140px] min-w-0">
        <div className="text-[12px] font-bold text-[var(--text-primary)] truncate leading-tight">
          {track.title}
        </div>
        <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
          {track.artist}
        </div>
      </div>

      <button
        type="button"
        onClick={onTogglePlay}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        className="w-[26px] h-[26px] rounded-full flex items-center justify-center"
        style={{
          backgroundColor: 'var(--cta-bg)',
          color: 'var(--cta-ink)',
        }}
      >
        {isPlaying ? (
          <AppIcon icon="solar:pause-bold" size={13} />
        ) : (
          <AppIcon icon="solar:play-bold" size={13} className="ml-[0.5px]" />
        )}
      </button>

      <button
        type="button"
        onClick={onNext}
        aria-label="Next"
        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <AppIcon icon="solar:skip-next-bold" size={15} />
      </button>

      <button
        type="button"
        onClick={onClose}
        aria-label="Hide overlay"
        className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <AppIcon icon="mingcute:close-line" size={14} />
      </button>
    </div>
  );
};
