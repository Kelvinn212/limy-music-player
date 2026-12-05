import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './AppIcon';
import type { RouteView, Track, UserPlaylist } from '../types/music';

export interface TrackContextMenuState {
  track: Track;
  x: number;
  y: number;
}

interface TrackContextMenuProps {
  menu: TrackContextMenuState | null;
  liked: boolean;
  cached: boolean;
  userPlaylists: UserPlaylist[];
  onClose: () => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onAddTrackToPlaylist: (playlistId: string, track: Track) => void;
  onCreatePlaylistWithTrack?: (track: Track) => void;
  onNavigate: (view: RouteView) => void;
  onCacheOffline: (track: Track) => void;
}

/**
 * Portal Track Context Menu (`createPortal(..., document.body)`):
 * - Fixed `z-index: 9999` Liquid Glass surface (`rgba(22, 22, 26, 0.94)` + `blur(28px)`)
 * - Automatic viewport boundary collision detection (flips upward near bottom/player bar, leftward near right edge)
 * - Closes cleanly on outside click, `Escape`, or scroll
 */
export const TrackContextMenu: React.FC<TrackContextMenuProps> = ({
  menu,
  liked,
  cached,
  userPlaylists,
  onClose,
  onPlayNext,
  onAddToQueue,
  onToggleLike,
  onAddTrackToPlaylist,
  onCreatePlaylistWithTrack,
  onNavigate,
  onCacheOffline,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [playlistSubOpen, setPlaylistSubOpen] = useState(false);
  const [flipSubLeft, setFlipSubLeft] = useState(false);

  useEffect(() => {
    setPlaylistSubOpen(false);
  }, [menu?.track.id, menu?.x, menu?.y]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 12;
    const bottomSafeZone = 84; // Clear bottom docked player bar

    let nextLeft = menu.x;
    let nextTop = menu.y;

    if (nextLeft + rect.width > window.innerWidth - pad) {
      nextLeft = Math.max(pad, menu.x - rect.width);
    }
    if (nextTop + rect.height > window.innerHeight - bottomSafeZone) {
      nextTop = Math.max(pad, menu.y - rect.height - 6);
    }

    setFlipSubLeft(nextLeft + rect.width + 196 > window.innerWidth - pad);
    setPos({ left: nextLeft, top: nextTop });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menu, onClose]);

  if (!menu || typeof document === 'undefined') return null;

  const { track } = menu;

  const itemClass =
    'w-full h-[34px] px-[10px] rounded-[8px] flex items-center justify-between gap-[10px] text-[13px] font-bold text-white/90 hover:text-white hover:bg-white/[0.08] transition-colors text-left';

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="popover-spring-in fixed w-[224px] p-[5px] rounded-[13px] chrome-no-select"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        zIndex: 9999,
        background: 'rgba(22, 22, 26, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.10)',
        boxShadow:
          '0 22px 54px rgba(0, 0, 0, 0.72), 0 4px 14px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.10)',
        backdropFilter: 'blur(28px) saturate(180%)',
        WebkitBackdropFilter: 'blur(28px) saturate(180%)',
      }}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPlayNext(track);
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon icon="solar:skip-next-bold" size={16} className="text-white/75" />
          <span>Play next</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddToQueue(track);
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon
            icon="solar:list-down-minimalistic-linear"
            size={16.5}
            className="text-white/75"
          />
          <span>Add to queue</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleLike(track);
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon
            icon={liked ? 'solar:heart-bold' : 'solar:heart-linear'}
            size={16.5}
            className={liked ? 'text-rose-400' : 'text-white/75'}
          />
          <span>{liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}</span>
        </span>
      </button>

      {/* Add to playlist ▸ submenu trigger */}
      <div
        className="relative"
        onMouseEnter={() => setPlaylistSubOpen(true)}
        onMouseLeave={() => setPlaylistSubOpen(false)}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => setPlaylistSubOpen((v) => !v)}
          className={itemClass}
        >
          <span className="flex items-center gap-[9px] truncate">
            <AppIcon icon="solar:add-circle-linear" size={16.5} className="text-white/75" />
            <span>Add to playlist</span>
          </span>
          <AppIcon icon="solar:alt-arrow-right-linear" size={14} className="text-white/55" />
        </button>

        {playlistSubOpen && (
          <div
            className="popover-spring-in absolute top-0 w-[196px] p-[5px] rounded-[12px] max-h-[210px] overflow-y-auto limy-scroll"
            style={{
              left: flipSubLeft ? '-200px' : '220px',
              background: 'rgba(22, 22, 26, 0.96)',
              border: '1px solid rgba(255, 255, 255, 0.10)',
              boxShadow: '0 18px 44px rgba(0, 0, 0, 0.7)',
              backdropFilter: 'blur(28px)',
              WebkitBackdropFilter: 'blur(28px)',
            }}
          >
            {onCreatePlaylistWithTrack && (
              <button
                type="button"
                onClick={() => {
                  onCreatePlaylistWithTrack(track);
                  onClose();
                }}
                className="w-full h-[32px] px-[9px] rounded-[7px] flex items-center gap-[8px] text-[12.5px] font-bold text-white/90 hover:bg-white/[0.09] text-left"
              >
                <AppIcon icon="mingcute:add-line" size={14.5} />
                <span className="truncate">New playlist</span>
              </button>
            )}

            {userPlaylists.length === 0 ? (
              <div className="px-[9px] py-[8px] text-[12px] text-white/45">
                No custom playlists yet
              </div>
            ) : (
              userPlaylists.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => {
                    onAddTrackToPlaylist(pl.id, track);
                    onClose();
                  }}
                  className="w-full h-[32px] px-[9px] rounded-[7px] flex items-center gap-[8px] text-[12.5px] text-white/85 hover:text-white hover:bg-white/[0.09] text-left truncate"
                >
                  <AppIcon icon="solar:playlist-2-linear" size={14.5} className="text-white/60" />
                  <span className="truncate">{pl.title}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <div className="my-[4px] h-[1px] bg-white/[0.08]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNavigate({
            kind: 'collection',
            collectionType: 'artist',
            id: track.artistId || `dz-${track.artist}`,
            title: track.artist,
            subtitle: 'Artist',
            artwork: track.artwork,
          });
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon icon="solar:user-rounded-linear" size={16.5} className="text-white/75" />
          <span>Go to artist</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNavigate({
            kind: 'collection',
            collectionType: 'album',
            id: track.albumId || `dz-${track.album || track.title} ${track.artist}`,
            title: track.album && track.album !== 'YouTube' ? track.album : track.title,
            subtitle: track.artist,
            artwork: track.artwork,
          });
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon icon="solar:album-linear" size={16.5} className="text-white/75" />
          <span>Go to album</span>
        </span>
      </button>

      <div className="my-[4px] h-[1px] bg-white/[0.08]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onCacheOffline(track);
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-[9px] truncate">
          <AppIcon
            icon={cached ? 'mingcute:check-line' : 'solar:download-minimalistic-linear'}
            size={16.5}
            className="text-white/75"
          />
          <span>{cached ? 'Cached offline' : 'Download / Cache offline'}</span>
        </span>
      </button>
    </div>,
    document.body
  );
};
