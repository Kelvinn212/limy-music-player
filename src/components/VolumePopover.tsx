import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { VolumeControl } from './PlaybackControls';

interface VolumePopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  nextButton: HTMLElement | null;
  volume: number;
  muted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

export function VolumePopover({ open, anchorEl, nextButton, onMouseEnter, onMouseLeave, ...volumeProps }: VolumePopoverProps) {
  const [coords, setCoords] = useState({ left: 0, bottom: 0 });
  const dragging = useRef(false);
  const popover = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !anchorEl) return;
    const position = () => {
      const rect = anchorEl.getBoundingClientRect();
      setCoords({
        left: Math.max(10, Math.min(window.innerWidth - 215, rect.left + rect.width / 2 - 102.5)),
        bottom: window.innerHeight - rect.top + 8,
      });
    };
    const finishDrag = (event: PointerEvent) => {
      if (!dragging.current) return;
      dragging.current = false;
      const rect = popover.current?.getBoundingClientRect();
      if (event.type === 'pointercancel' || !rect || event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) {
        onMouseLeave();
      }
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('pointerup', finishDrag, true);
    window.addEventListener('pointercancel', finishDrag, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('pointerup', finishDrag, true);
      window.removeEventListener('pointercancel', finishDrag, true);
      dragging.current = false;
    };
  }, [open, anchorEl, onMouseLeave]);

  if (!open || !anchorEl) return null;
  return createPortal(
    <div ref={popover} id="limy-volume-popover" data-limy-portal-popover="volume" className="limy-volume-popover popover-spring-in"
      role="group" aria-label="Volume controls" style={coords} onFocus={onMouseEnter} onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) onMouseLeave();
      }}
      onMouseEnter={onMouseEnter} onMouseLeave={e => {
        if (!dragging.current && !e.currentTarget.contains(document.activeElement)) onMouseLeave();
      }}
      onPointerDown={() => { dragging.current = true; }}
      onKeyDown={e => {
        if (e.key === 'Escape') anchorEl.focus();
        if (e.key === 'Tab' && (e.shiftKey || nextButton)) {
          e.preventDefault();
          (e.shiftKey ? anchorEl : nextButton)?.focus();
        }
      }}
    >
      <VolumeControl {...volumeProps} />
    </div>, document.body);
}
