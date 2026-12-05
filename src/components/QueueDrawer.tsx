import React, { useState } from 'react';
import { AppIcon } from './AppIcon';
import { formatDuration } from './LimyLogo';
import { SmartArtwork } from './SmartArtwork';
import type { Track } from '../types/music';

interface QueueDrawerProps {
  open: boolean;
  queue: Track[];
  currentIndex: number;
  shuffle: boolean;
  repeatMode: 'off' | 'all' | 'one';
  onSelectIndex: (index: number) => void;
  onReorderQueue: (fromIndex: number, toIndex: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onClearQueue: () => void;
  onClose: () => void;
}

export const QueueDrawer: React.FC<QueueDrawerProps> = ({
  open,
  queue,
  currentIndex,
  shuffle,
  repeatMode,
  onSelectIndex,
  onReorderQueue,
  onToggleShuffle,
  onCycleRepeat,
  onClearQueue,
  onClose,
}) => {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const moveWithAnnouncement = (from: number, to: number) => {
    if (to < 0 || to >= queue.length || from === to) return;
    const item = queue[from];
    onReorderQueue(from, to);
    setLiveAnnouncement(`${item.title} moved to position ${to + 1}`);
  };

  return (
    <aside
      aria-label="Playback Queue"
      aria-hidden={!open}
      className={`absolute top-0 right-[10px] bottom-[8px] w-[350px] rounded-[16px] z-40 flex flex-col transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        open ? 'translate-x-0 pointer-events-auto' : 'translate-x-[108%] pointer-events-none'
      }`}
      style={{
        backgroundColor: 'var(--bg-popover)',
        border: '1px solid var(--border-subtle)',
        boxShadow: 'var(--shadow-elevated)',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
      }}
    >
      <div className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div
        className="px-[16px] py-[14px] flex items-center justify-between shrink-0 chrome-no-select"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div>
          <h2 className="text-[15px] text-[var(--text-primary)] leading-tight">
            Queue
          </h2>
          <div className="text-[12px] text-[var(--text-secondary)] tabular-nums mt-[1px]">
            {queue.length} tracks
          </div>
        </div>

        <div className="flex items-center gap-[4px]">
          <button
            type="button"
            onClick={onToggleShuffle}
            title={`Shuffle: ${shuffle ? 'on' : 'off'}`}
            aria-label="Shuffle queue"
            className={`w-[28px] h-[28px] rounded-[7px] flex items-center justify-center transition-colors ${
              shuffle
                ? 'bg-[var(--bg-active-row)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <AppIcon icon="solar:shuffle-linear" size={15} />
          </button>

          <button
            type="button"
            onClick={onCycleRepeat}
            title={`Repeat: ${repeatMode}`}
            aria-label="Repeat mode"
            className={`w-[28px] h-[28px] rounded-[7px] flex items-center justify-center transition-colors ${
              repeatMode !== 'off'
                ? 'bg-[var(--bg-active-row)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <AppIcon
              icon={
                repeatMode === 'one'
                  ? 'solar:repeat-one-minimalistic-linear'
                  : 'solar:repeat-linear'
              }
              size={15}
            />
          </button>

          <button
            type="button"
            onClick={onClearQueue}
            title="Clear queue"
            aria-label="Clear queue"
            className="w-[28px] h-[28px] rounded-[7px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <AppIcon icon="solar:trash-bin-trash-linear" size={15} />
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close queue"
            className="w-[28px] h-[28px] rounded-[7px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <AppIcon icon="mingcute:close-line" size={15.5} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto limy-scroll p-[10px] flex flex-col gap-[3px]">
        {queue.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[13px] text-[var(--text-secondary)] px-[20px] text-center">
            Queue is empty. Play any song or playlist to populate the queue.
          </div>
        ) : (
          queue.map((track, idx) => {
            const isCurrent = idx === currentIndex;
            const isOver = dragOver === idx && dragFrom !== idx;

            return (
              <div
                key={`${track.id}-${idx}`}
                data-queue-idx={idx}
                onClick={() => onSelectIndex(idx)}
                className={`h-[52px] px-[8px] rounded-[10px] flex items-center gap-[8px] cursor-pointer transition-colors group ${
                  isCurrent
                    ? 'bg-[var(--bg-active-row)]'
                    : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={
                  isOver
                    ? { borderTop: '2px solid var(--text-primary)' }
                    : undefined
                }
              >
                <button
                  type="button"
                  aria-label={`Reorder ${track.title}. Use Up and Down arrow keys to move.`}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      moveWithAnnouncement(idx, idx - 1);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      moveWithAnnouncement(idx, idx + 1);
                    }
                  }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDragFrom(idx);
                    setDragOver(idx);
                  }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                    const el = document.elementFromPoint(e.clientX, e.clientY);
                    const row = el?.closest('[data-queue-idx]') as HTMLElement | null;
                    if (row) {
                      const overIdx = Number(row.dataset.queueIdx);
                      if (!Number.isNaN(overIdx)) setDragOver(overIdx);
                    }
                  }}
                  onPointerUp={(e) => {
                    if (
                      e.currentTarget.hasPointerCapture(e.pointerId) &&
                      dragFrom !== null &&
                      dragOver !== null &&
                      dragFrom !== dragOver
                    ) {
                      moveWithAnnouncement(dragFrom, dragOver);
                    }
                    setDragFrom(null);
                    setDragOver(null);
                  }}
                  onLostPointerCapture={() => {
                    setDragFrom(null);
                    setDragOver(null);
                  }}
                  className="drag-grip w-[18px] h-[28px] flex items-center justify-center text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--text-primary)] shrink-0"
                >
                  <AppIcon icon="mingcute:dots-vertical-line" size={15} />
                </button>

                <div
                  className="w-[38px] h-[38px] rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-pill)',
                    border: '1px solid var(--artwork-ring)',
                  }}
                >
                  <SmartArtwork
                    src={track.artwork}
                    title={track.title}
                    artist={track.artist}
                    videoId={track.videoId}
                    iconSize={15}
                  />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-bold text-[var(--text-primary)] truncate">
                    {track.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                    {track.artist}
                  </div>
                </div>

                <span className={`text-[12px] text-[var(--text-secondary)] tabular-nums min-w-[4ch] text-right shrink-0 pr-[4px] transition-opacity duration-200 ${track.duration > 0 ? 'opacity-100' : 'opacity-40'}`}>
                  {formatDuration(track.duration)}
                </span>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
