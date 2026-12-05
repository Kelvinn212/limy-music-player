import React, { useEffect, useMemo, useState } from 'react';
import { AppIcon } from './AppIcon';
import { formatDuration } from './LimyLogo';
import { SmartArtwork } from './SmartArtwork';
import { fetchRemoteCollection } from '../services/musicService';
import { enrichMissingTrackDurations, subscribeTrackDurations, withKnownTrackDurations } from '../services/trackDurationService';
import type { AlbumItem, RouteView, Track, UserPlaylist } from '../types/music';

interface CollectionDetailViewProps {
  route: Extract<RouteView, { kind: 'collection' }>;
  likedTracks: Track[];
  cachedTracks: Track[];
  userPlaylists: UserPlaylist[];
  currentTrack: Track | null;
  isPlaying: boolean;
  likedIds: Set<string>;
  showExplicit: boolean;
  onPlayTrack: (track: Track, queue: Track[]) => void;
  onShufflePlay: (tracks: Track[]) => void;
  onAddAllToQueue: (tracks: Track[]) => void;
  onDownloadCollection: (tracks: Track[]) => void;
  onToggleLike: (track: Track) => void;
  onOpenTrackMenu: (track: Track, x: number, y: number) => void;
  onNavigate: (view: RouteView) => void;
  onDeletePlaylist: (id: string) => void;
  onRemoveFromUserPlaylist: (playlistId: string, trackId: string) => void;
}

export const CollectionDetailView: React.FC<CollectionDetailViewProps> = ({
  route,
  likedTracks,
  cachedTracks,
  userPlaylists,
  currentTrack,
  isPlaying,
  likedIds,
  showExplicit,
  onPlayTrack,
  onShufflePlay,
  onAddAllToQueue,
  onDownloadCollection,
  onToggleLike,
  onOpenTrackMenu,
  onNavigate,
  onDeletePlaylist,
  onRemoveFromUserPlaylist,
}) => {
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteData, setRemoteData] = useState<{
    title: string;
    subtitle: string;
    artwork: string;
    tracks: Track[];
    albums?: AlbumItem[];
  } | null>(null);
  const [inPlaylistQuery, setInPlaylistQuery] = useState('');
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);

  useEffect(() => {
    const apply = () => setRemoteData((previous) => {
      if (!previous) return previous;
      const tracks = withKnownTrackDurations(previous.tracks);
      return tracks === previous.tracks ? previous : { ...previous, tracks };
    });
    const unsubscribe = subscribeTrackDurations(apply);
    if (remoteData) void enrichMissingTrackDurations(remoteData.tracks);
    apply();
    return unsubscribe;
  }, [remoteData?.tracks]);

  useEffect(() => {
    setInPlaylistQuery('');
    setHeaderMenuOpen(false);
    setRemoteData(null);
    const isRemote =
      route.collectionType === 'artist' ||
      route.collectionType === 'album' ||
      route.collectionType === 'public-playlist';

    if (!isRemote) {
      setRemoteLoading(false);
      return;
    }

    let cancelled = false;
    setRemoteLoading(true);
    const mappedType: 'artist' | 'album' | 'playlist' =
      route.collectionType === 'artist'
        ? 'artist'
        : route.collectionType === 'album'
        ? 'album'
        : 'playlist';

    fetchRemoteCollection(mappedType, route.id).then((res) => {
      if (cancelled) return;
      setRemoteData(res);
      setRemoteLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [route.collectionType, route.id]);

  let baseTracks: Track[] = [];
  let title = route.title;
  let artwork = route.artwork || '';

  if (route.collectionType === 'liked') {
    baseTracks = likedTracks;
    title = 'Liked songs';
  } else if (route.collectionType === 'cached') {
    baseTracks = cachedTracks;
    title = 'Cached songs';
  } else if (route.collectionType === 'user-playlist') {
    const playlist = userPlaylists.find((item) => item.id === route.id);
    baseTracks = playlist?.tracks || [];
    title = playlist?.title || route.title;
    artwork = playlist?.artwork || baseTracks[0]?.artwork || '';
  } else if (remoteData) {
    baseTracks = remoteData.tracks;
    title = remoteData.title || title;
    artwork = remoteData.artwork || artwork;
  }

  const artistAlbums = remoteData?.albums || [];

  const isSmartCover = route.collectionType === 'liked' || route.collectionType === 'cached';

  const q = inPlaylistQuery.trim().toLowerCase();
  const visibleTracks = useMemo(
    () =>
      !q
        ? baseTracks
        : baseTracks.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q)
          ),
    [baseTracks, q]
  );

  return (
    <div
      className="min-h-full px-[28px] pt-0 pb-[112px]"
      onClick={() => {
        if (headerMenuOpen) setHeaderMenuOpen(false);
      }}
    >
      {/* Living Breathing Ambient Playlist / Artist Hero Header */}
      <div
        className="playlist-breathing-hero rounded-[16px] p-[20px] flex flex-wrap items-center gap-[22px]"
        style={{ border: '1px solid var(--border-subtle)' }}
      >
        <div
          className={`w-[156px] h-[156px] ${
            route.collectionType === 'artist' ? 'rounded-full' : 'rounded-[14px]'
          } overflow-hidden shrink-0 flex items-center justify-center ${isSmartCover ? `smart-card-${route.collectionType}` : ''}`}
          style={isSmartCover ? undefined : {
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--artwork-ring)',
          }}
        >
          {route.collectionType === 'liked' ? (
            <AppIcon icon="solar:heart-bold" size={60} className="text-white" />
          ) : route.collectionType === 'cached' ? (
            <AppIcon icon="solar:clock-circle-linear" size={60} className="text-white" />
          ) : artwork || baseTracks[0] ? (
            <SmartArtwork
              src={artwork || baseTracks[0]?.artwork}
              alt={title}
              title={baseTracks[0]?.title || title}
              artist={baseTracks[0]?.artist || title}
              videoId={baseTracks[0]?.videoId}
              iconSize={54}
            />
          ) : (
            <AppIcon
              icon="solar:vinyl-record-bold"
              size={54}
              className="text-[var(--text-muted)]"
            />
          )}
        </div>

        <div className="flex-1 min-w-[220px]">
          {(route.collectionType === 'artist' || route.collectionType === 'album') && (
            <div className="text-[11.5px] uppercase tracking-[0.08em] font-semibold text-[var(--text-secondary)] mb-[4px]">
              {route.collectionType === 'artist' ? 'Artist' : 'Album'}
            </div>
          )}
          <h2 className="text-[30px] text-[var(--text-primary)] leading-tight">
            {title}
          </h2>
          {route.collectionType === 'album' && route.subtitle && (
            <div className="mt-[4px] text-[13px] text-[var(--text-secondary)] font-medium">
              {route.subtitle}
            </div>
          )}
        </div>
      </div>

      {/* Controls Bar */}
      <div className="mt-[18px] flex flex-wrap items-center justify-between gap-[12px]">
        <div className="flex items-center gap-[10px]">
          <button
            type="button"
            disabled={baseTracks.length === 0}
            onClick={() => baseTracks[0] && onPlayTrack(baseTracks[0], baseTracks)}
            className="h-[36px] px-[20px] rounded-full text-[13.5px] font-bold flex items-center gap-[8px] disabled:opacity-40 transition-transform active:scale-95"
            style={{
              backgroundColor: 'var(--cta-bg)',
              color: 'var(--cta-ink)',
            }}
          >
            <AppIcon icon="solar:play-bold" size={14.5} />
            <span>Play all</span>
          </button>

          <button
            type="button"
            disabled={baseTracks.length === 0}
            onClick={() => onShufflePlay(baseTracks)}
            aria-label="Shuffle play"
            title="Shuffle"
            className="w-[36px] h-[36px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors"
            style={{
              backgroundColor: 'var(--bg-pill)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <AppIcon icon="solar:shuffle-linear" size={16} />
          </button>

          <button
            type="button"
            disabled={baseTracks.length === 0}
            onClick={() => onDownloadCollection(baseTracks)}
            aria-label="Cache tracks offline"
            title="Cache tracks offline"
            className="w-[36px] h-[36px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors"
            style={{
              backgroundColor: 'var(--bg-pill)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <AppIcon icon="solar:download-minimalistic-linear" size={16} />
          </button>
        </div>

        <div className="flex items-center gap-[8px] relative">
          <div className="relative w-[195px] h-[34px]">
            <AppIcon
              icon="mingcute:search-line"
              size={14.5}
              className="absolute left-[12px] top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none"
            />
            <input
              type="text"
              value={inPlaylistQuery}
              onChange={(e) => setInPlaylistQuery(e.target.value)}
              placeholder="Filter tracks"
              aria-label="Filter tracks"
              className="w-full h-full pl-[33px] pr-[10px] rounded-full text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-pill)',
                border: '1px solid var(--border-subtle)',
              }}
            />
          </div>

          <button
            type="button"
            disabled={baseTracks.length === 0}
            onClick={() => onAddAllToQueue(baseTracks)}
            className="h-[34px] px-[14px] rounded-full text-[12.5px] font-bold text-[var(--text-primary)] flex items-center gap-[6px] disabled:opacity-40 transition-colors hover:bg-[var(--bg-pill-hover)]"
            style={{
              backgroundColor: 'var(--bg-pill)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <AppIcon icon="mingcute:add-line" size={15} />
            <span>Add to queue</span>
          </button>

          <button
            type="button"
            aria-label="Collection menu"
            aria-expanded={headerMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setHeaderMenuOpen((v) => !v);
            }}
            className="w-[34px] h-[34px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            style={{
              backgroundColor: 'var(--bg-pill)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <AppIcon icon="solar:menu-dots-bold" size={17} />
          </button>

          {headerMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="popover-spring-in absolute right-0 top-[42px] z-40 w-[190px] rounded-[11px] p-[5px] text-[12.5px]"
              style={{
                backgroundColor: 'var(--bg-popover)',
                border: '1px solid var(--border-popover)',
                boxShadow: 'var(--shadow-popover)',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  onShufflePlay(baseTracks);
                  setHeaderMenuOpen(false);
                }}
                className="w-full px-[10px] py-[7px] rounded-[7px] text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Shuffle play
              </button>
              <button
                type="button"
                onClick={() => {
                  onDownloadCollection(baseTracks);
                  setHeaderMenuOpen(false);
                }}
                className="w-full px-[10px] py-[7px] rounded-[7px] text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Cache all tracks
              </button>
              {route.collectionType === 'user-playlist' && (
                <button
                  type="button"
                  onClick={() => {
                    setHeaderMenuOpen(false);
                    onDeletePlaylist(route.id);
                  }}
                  className="w-full px-[10px] py-[7px] rounded-[7px] text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  Delete playlist
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Top Songs / Tracklist */}
      <div className="mt-[18px]">
        {route.collectionType === 'artist' && visibleTracks.length > 0 && (
          <h3 className="text-[18px] text-[var(--text-primary)] mb-[10px]">
            Top Songs
          </h3>
        )}

        {remoteLoading ? (
          <div className="py-[42px] flex items-center justify-center gap-[8px] text-[13px] text-[var(--text-secondary)]">
            <AppIcon icon="mingcute:loading-3-line" size={16} className="animate-spin" />
            <span>Loading tracks...</span>
          </div>
        ) : visibleTracks.length === 0 ? (
          <div className="py-[44px] text-center text-[13px] text-[var(--text-secondary)]">
            {baseTracks.length === 0
              ? 'No tracks saved here yet. Use Search to find any artist or song.'
              : 'No matching tracks in this collection.'}
          </div>
        ) : (
          <div className="flex flex-col gap-[2px]">
            {visibleTracks.map((track, idx) => {
              const active = currentTrack?.id === track.id;
              const liked = likedIds.has(track.id);
              return (
                <div
                  key={`${track.id}-${idx}`}
                  onClick={() => onPlayTrack(track, visibleTracks)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onOpenTrackMenu(track, e.clientX, e.clientY);
                  }}
                  className={`track-row-cv h-[56px] px-[10px] rounded-[10px] flex items-center cursor-pointer group transition-colors ${
                    active ? 'bg-[var(--bg-active-row)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div
                    className="relative w-[44px] h-[44px] rounded-[8px] overflow-hidden shrink-0 flex items-center justify-center"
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
                      iconSize={17}
                    />
                    <div
                      className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${
                        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      {active && isPlaying ? (
                        <AppIcon icon="solar:pause-bold" size={16} className="text-white" />
                      ) : (
                        <AppIcon
                          icon="solar:play-bold"
                          size={16}
                          className="text-white ml-[1px]"
                        />
                      )}
                    </div>
                  </div>

                  <div className="ml-[12px] flex-1 min-w-0">
                    <div className="text-[14px] font-bold text-[var(--text-primary)] truncate">
                      {track.title}
                    </div>
                    <div className="flex items-center gap-[5px] mt-[1px]">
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
                      <span className="text-[12.5px] text-[var(--text-secondary)] truncate">
                        {track.artist}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-[10px] ml-[12px] shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLike(track);
                      }}
                      aria-label="Toggle like"
                      className={`transition-opacity ${
                        liked
                          ? 'opacity-100 text-[var(--text-primary)]'
                          : 'opacity-0 group-hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <AppIcon
                        icon={liked ? 'solar:heart-bold' : 'solar:heart-linear'}
                        size={16.5}
                      />
                    </button>

                    {route.collectionType === 'user-playlist' && (
                      <button
                        type="button"
                        title="Remove from playlist"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromUserPlaylist(route.id, track.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <AppIcon icon="solar:trash-bin-trash-linear" size={15} />
                      </button>
                    )}

                    <span className={`text-[12.5px] text-[var(--text-secondary)] tabular-nums w-[38px] text-right transition-opacity duration-200 ${track.duration > 0 ? 'opacity-100' : 'opacity-40'}`}>
                      {formatDuration(track.duration)}
                    </span>

                    <button
                      type="button"
                      aria-label="Track options"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        onOpenTrackMenu(track, rect.right, rect.bottom + 4);
                      }}
                      className="w-[28px] h-[28px] rounded-[8px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                    >
                      <AppIcon icon="mingcute:more-2-fill" size={17} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Artist Albums & Singles Shelf */}
      {route.collectionType === 'artist' && artistAlbums.length > 0 && (
        <section className="mt-[32px]">
          <h3 className="text-[18px] text-[var(--text-primary)] mb-[14px]">
            Albums &amp; Releases
          </h3>
          <div className="flex gap-[18px] overflow-x-auto pb-[12px] limy-scroll">
            {artistAlbums.map((al) => (
              <div
                key={al.id}
                onClick={() =>
                  onNavigate({
                    kind: 'collection',
                    collectionType: 'album',
                    id: al.id,
                    title: al.title,
                    subtitle: al.artist || title,
                    artwork: al.artwork,
                  })
                }
                className="w-[172px] shrink-0 cursor-pointer group"
              >
                <div
                  className="w-[172px] h-[172px] rounded-[12px] overflow-hidden transition-transform duration-200 group-hover:scale-[1.02]"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    border: '1px solid var(--artwork-ring)',
                  }}
                >
                  <SmartArtwork
                    src={al.artwork}
                    alt={al.title}
                    title={al.title}
                    artist={al.artist || title}
                    iconSize={32}
                  />
                </div>
                <div className="mt-[8px] text-[13.5px] font-bold text-[var(--text-primary)] truncate">
                  {al.title}
                </div>
                <div className="mt-[1px] text-[12px] text-[var(--text-secondary)] truncate">
                  {al.artist || title}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
