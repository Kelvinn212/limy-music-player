import React, { useMemo } from 'react';
import { AppIcon } from './AppIcon';
import { formatDuration } from './LimyLogo';
import { SmartArtwork } from './SmartArtwork';
import './HomeView.css';
import type { RouteView, Track } from '../types/music';

interface HomeViewProps {
  listeningRightNow: Track[];
  jumpBackIn: Track[];
  currentTrack: Track | null;
  isPlaying: boolean;
  showExplicit: boolean;
  onPlayTrack: (track: Track, contextQueue: Track[]) => void;
  onOpenTrackMenu: (track: Track, x: number, y: number) => void;
  onNavigate: (view: RouteView) => void;
}

function normalizeTrackSig(track: Track): string {
  const cleanTitle = track.title
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff]/g, '');
  const cleanArtist = track.artist
    .toLowerCase()
    .split(/,|&|feat\.?|ft\.?/)[0]
    .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff]/g, '');
  return `${cleanTitle || track.title.toLowerCase()}::${cleanArtist || track.artist.toLowerCase()}`;
}

function deduplicateTracks(list: Track[], limit: number): Track[] {
  const seenIds = new Set<string>();
  const seenVids = new Set<string>();
  const seenSigs = new Set<string>();
  const out: Track[] = [];

  for (const t of list) {
    if (seenIds.has(t.id)) continue;
    if (t.videoId && seenVids.has(t.videoId)) continue;
    const sig = normalizeTrackSig(t);
    if (seenSigs.has(sig)) continue;

    seenIds.add(t.id);
    if (t.videoId) seenVids.add(t.videoId);
    seenSigs.add(sig);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

const MemoHomeRow = React.memo<{
  track: Track;
  active: boolean;
  isPlaying: boolean;
  showExplicit: boolean;
  onPlay: () => void;
  onOpenMenu: (x: number, y: number) => void;
  onGoToArtist: () => void;
}>(
  ({
    track,
    active,
    isPlaying,
    showExplicit,
    onPlay,
    onOpenMenu,
    onGoToArtist,
  }) => (
    <div
      onClick={onPlay}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu(e.clientX, e.clientY);
      }}
      className={`track-row-cv relative flex items-center py-[6px] px-[10px] rounded-[11px] cursor-pointer transition-colors duration-150 group ${
        active ? 'bg-[var(--bg-active-row)]' : 'hover:bg-[var(--bg-hover)]'
      }`}
    >
      <div
        className="limy-home-row-artwork relative w-[44px] h-[44px] rounded-[8px] overflow-hidden shrink-0 flex items-center justify-center"
        style={{
          backgroundColor: 'var(--bg-pill)',
        }}
      >
        <SmartArtwork
          src={track.artwork}
          alt={track.title}
          title={track.title}
          artist={track.artist}
          videoId={track.videoId}
          iconSize={20}
        />
        <div
          className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${
            active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {active && isPlaying ? (
            <AppIcon icon="solar:pause-bold" size={18} className="text-white" />
          ) : (
            <AppIcon icon="solar:play-bold" size={18} className="text-white ml-[1px]" />
          )}
        </div>
      </div>

      <div className="ml-[13px] flex-1 min-w-0">
        <div className="text-[14.5px] font-bold text-[var(--text-primary)] truncate leading-snug">
          {track.title}
        </div>
        <div className="flex items-center gap-[5px] mt-[1.5px]">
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
            onClick={(e) => {
              e.stopPropagation();
              onGoToArtist();
            }}
            className="font-medium text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline truncate transition-colors text-left"
          >
            {track.artist}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-[10px] ml-[12px] shrink-0">
        <span className={`text-[12.5px] text-[var(--text-secondary)] tabular-nums min-w-[4ch] text-right transition-opacity duration-200 ${track.duration > 0 ? 'opacity-100' : 'opacity-40'}`}>
          {formatDuration(track.duration)}
        </span>
        <button
          type="button"
          aria-label="Track options"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenMenu(rect.right, rect.bottom + 4);
          }}
          className="w-[28px] h-[28px] rounded-[8px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <AppIcon icon="mingcute:more-2-fill" size={17.5} />
        </button>
      </div>
    </div>
  )
);

export const HomeView: React.FC<HomeViewProps> = React.memo(
  ({
    listeningRightNow,
    jumpBackIn,
    currentTrack,
    isPlaying,
    showExplicit,
    onPlayTrack,
    onOpenTrackMenu,
    onNavigate,
  }) => {
    const dedupRightNow = useMemo(
      () => deduplicateTracks(listeningRightNow, 10),
      [listeningRightNow]
    );
    const dedupJumpBack = useMemo(
      () => deduplicateTracks(jumpBackIn, 10),
      [jumpBackIn]
    );

    return (
      <div className="limy-home">
        {/* SECTION 1: Listening right now */}
        <section className="limy-home-listening">
          <div className="limy-home-heading flex items-center gap-[10px]">
            <AppIcon
              icon="solar:fire-bold"
              size={23}
              className="text-[var(--text-primary)]"
            />
            <h2 className="text-[22px] text-[var(--text-primary)] leading-tight">
              Listening right now
            </h2>
          </div>

          <div
            className="rounded-[16px] p-[6px]"
            style={{
              backgroundColor: 'var(--bg-section-panel)',
            }}
          >
            <div className="limy-home-rows">
              {dedupRightNow.map((track) => (
                <MemoHomeRow
                  key={track.id}
                  track={track}
                  active={currentTrack?.id === track.id}
                  isPlaying={isPlaying}
                  showExplicit={showExplicit}
                  onPlay={() => onPlayTrack(track, dedupRightNow)}
                  onOpenMenu={(x, y) => onOpenTrackMenu(track, x, y)}
                  onGoToArtist={() =>
                    onNavigate({
                      kind: 'collection',
                      collectionType: 'artist',
                      id: track.artistId || `dz-${track.artist}`,
                      title: track.artist,
                      subtitle: 'Artist',
                      artwork: track.artwork,
                    })
                  }
                />
              ))}
            </div>
          </div>
        </section>

        {/* The shelf uses the remaining viewport height, including its two caption lines. */}
        <section className="limy-home-jump">
          <div className="limy-home-heading flex items-center gap-[10px]">
            <AppIcon
              icon="solar:clock-circle-bold"
              size={22}
              className="text-[var(--text-primary)]"
            />
            <h2 className="text-[22px] text-[var(--text-primary)] leading-tight">
              Jump back in
            </h2>
          </div>

          <div className="limy-home-shelf limy-scroll">
            {dedupJumpBack.map((track) => {
              const active = currentTrack?.id === track.id;
              return (
                <div
                  key={track.id}
                  onClick={() => onPlayTrack(track, dedupJumpBack)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onOpenTrackMenu(track, e.clientX, e.clientY);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPlayTrack(track, dedupJumpBack);
                    }
                  }}
                  className="limy-home-card shrink-0 cursor-pointer group focus:outline-none"
                >
                  <div
                    className="relative w-full aspect-square rounded-[12px] overflow-hidden transition-transform duration-200 ease-out group-hover:scale-[1.018] flex items-center justify-center"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--artwork-ring)',
                    }}
                  >
                    <SmartArtwork
                      src={track.artwork}
                      alt={track.title}
                      title={track.title}
                      artist={track.artist}
                      videoId={track.videoId}
                      iconSize={44}
                    />

                    <span
                      className={`absolute bottom-[12px] right-[12px] w-[42px] h-[42px] rounded-full flex items-center justify-center transition-all duration-150 shadow-xl ${
                        active && isPlaying
                          ? 'opacity-100 translate-y-0'
                          : 'opacity-0 translate-y-[4px] group-hover:opacity-100 group-hover:translate-y-0'
                      }`}
                      style={{
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-ink)',
                      }}
                    >
                      {active && isPlaying ? (
                        <AppIcon icon="solar:pause-bold" size={18} />
                      ) : (
                        <AppIcon icon="solar:play-bold" size={18} className="ml-[1px]" />
                      )}
                    </span>
                  </div>

                  <div className="mt-[8px] text-[14px] font-bold text-[var(--text-primary)] truncate leading-snug">
                    {track.title}
                  </div>
                  <div className="mt-[2px] text-[12.5px] text-[var(--text-secondary)] truncate leading-snug">
                    {track.artist}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    );
  }
);
