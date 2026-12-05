import React, { useRef } from 'react';
import {
  isMacOS,
  nativeWindowControl,
  type NativeWindowState,
} from '../services/nativeBridge';

export function WindowGlyph({
  variant,
  size = 14,
}: {
  variant: 'minimize' | 'maximize' | 'restore' | 'close';
  size?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none"
      stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      {variant === 'minimize' && <path d="M2.5 7h9" />}
      {variant === 'maximize' && <rect x="2.5" y="2.5" width="9" height="9" rx="1.5" />}
      {variant === 'restore' && <><path d="M5 2h7v7" /><rect x="2" y="5" width="7" height="7" rx="1" /></>}
      {variant === 'close' && <path d="M3 3l8 8M11 3l-8 8" />}
    </svg>
  );
}

export const TopChrome: React.FC<NativeWindowState> = React.memo(
  ({ isFullscreen, isMaximized }) => {
    const changingWindow = useRef(false);
    const expanded = isFullscreen || isMaximized;
    const maximizeLabel = isFullscreen ? 'Exit fullscreen' : isMacOS()
      ? 'Enter fullscreen' : isMaximized ? 'Restore window' : 'Maximize window';

    const toggleWindowSize = async () => {
      if (changingWindow.current) return;
      changingWindow.current = true;
      try { await nativeWindowControl('maximize'); }
      finally { changingWindow.current = false; }
    };

    return (
      <header
        data-tauri-drag-region
        aria-label="Window title bar"
        className="limy-titlebar chrome-no-select"
      >
        <div
          data-tauri-drag-region
          className="limy-titlebar-drag-region"
          aria-hidden="true"
        />
        <div className="limy-window-controls theme-surface" role="group" aria-label="Window controls">
          <button type="button" onClick={() => void nativeWindowControl('minimize')}
            aria-label="Minimize window" title="Minimize window" className="limy-window-button">
            <WindowGlyph variant="minimize" />
          </button>
          <button type="button" onClick={() => void toggleWindowSize()}
            aria-label={maximizeLabel} title={maximizeLabel} className="limy-window-button">
            <WindowGlyph variant={expanded ? 'restore' : 'maximize'} />
          </button>
          <button type="button" onClick={() => void nativeWindowControl('close')}
            aria-label="Close window" title="Close window" className="limy-window-button limy-window-close">
            <WindowGlyph variant="close" />
          </button>
        </div>
      </header>
    );
  }
);
