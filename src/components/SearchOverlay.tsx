import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppIcon } from './AppIcon';
import {
  fetchSearchSuggestions,
  searchAllMusic,
  type SearchResultsBundle,
} from '../services/musicService';
import { formatDuration } from './LimyLogo';
import { SmartArtwork } from './SmartArtwork';
import { enrichMissingTrackDurations, subscribeTrackDurations, withKnownTrackDurations } from '../services/trackDurationService';
import type { RecentSearchEntry, RouteView, Track } from '../types/music';

interface SearchOverlayProps {
  open: boolean;
  showExplicit: boolean;
  currentTrack: Track | null;
  isPlaying: boolean;
  recentSearches: RecentSearchEntry[];
  seedTracks: Track[];
  onClose: () => void;
  onSelectTrack: (track: Track, resultQueue: Track[]) => void;
  onOpenTrackMenu: (track: Track, x: number, y: number) => void;
  onRecordQuery: (query: string) => void;
  onRemoveRecentItem: (id: string) => void;
  onClearRecentSearches: () => void;
  onNavigate: (view: RouteView) => void;
}

type SearchFilterTab = 'all' | 'songs' | 'artists' | 'albums' | 'playlists';

export const SearchOverlay: React.FC<SearchOverlayProps> = ({
  open,
  showExplicit,
  currentTrack,
  isPlaying,
  recentSearches,
  seedTracks,
  onClose,
  onSelectTrack,
  onOpenTrackMenu,
  onRecordQuery,
  onRemoveRecentItem,
  onClearRecentSearches,
  onNavigate,
}) => {
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState<SearchFilterTab>('all');
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [results, setResults] = useState<SearchResultsBundle>({
    tracks: [],
    artists: [],
    albums: [],
    playlists: [],
  });

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const apply = () => setResults((previous) => {
      const tracks = withKnownTrackDurations(previous.tracks);
      return tracks === previous.tracks ? previous : { ...previous, tracks };
    });
    const unsubscribe = subscribeTrackDurations(apply);
    void enrichMissingTrackDurations(results.tracks);
    apply();
    return unsubscribe;
  }, [results.tracks]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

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

  // Live 180ms Debounced Autocomplete + Full Dual-Engine Search
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults({ tracks: [], artists: [], albums: [], playlists: [] });
      setSuggestions([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      const [sugList, bundle] = await Promise.all([
        fetchSearchSuggestions(trimmed),
        searchAllMusic(trimmed),
      ]);
      if (cancelled) return;
      setSuggestions(sugList);
      setResults(bundle);
      setLoading(false);
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  // Decide Top Result hero card (if artist exact-matches query, feature Artist; otherwise top Song)
  const topHero = useMemo(() => {
    const qLower = query.trim().toLowerCase();
    if (!qLower) return null;

    const exactArtist = results.artists.find(
      (a) => a.name.toLowerCase() === qLower
    );
    if (exactArtist) {
      return { kind: 'artist' as const, artist: exactArtist };
    }
    if (results.tracks[0]) {
      return { kind: 'song' as const, track: results.tracks[0] };
    }
    if (results.artists[0]) {
      return { kind: 'artist' as const, artist: results.artists[0] };
    }
    if (results.albums[0]) {
      return { kind: 'album' as const, album: results.albums[0] };
    }
    return null;
  }, [query, results]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;

  const effectiveRecents: RecentSearchEntry[] =
    recentSearches.length > 0
      ? recentSearches
      : [
          ...(seedTracks.slice(0, 4).map((t) => ({
            kind: 'track' as const,
            id: `seed-${t.id}`,
            track: t,
            timestamp: 0,
          })) || []),
          { kind: 'query', id: 'seed-q-1', query: 'The Weeknd', timestamp: 0 },
          { kind: 'query', id: 'seed-q-2', query: 'Frank Ocean', timestamp: 0 },
        ];

  const hasAnyResults =
    results.tracks.length > 0 ||
    results.artists.length > 0 ||
    results.albums.length > 0 ||
    results.playlists.length > 0;

  const renderSongRow = (track: Track, queueContext: Track[], compact = false) => {
    const active = currentTrack?.id === track.id;
    return (
      <div
        key={track.id}
        onClick={() => {
          onRecordQuery(query.trim() || track.title);
          onSelectTrack(track, queueContext);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenTrackMenu(track, e.clientX, e.clientY);
        }}
        className={`${
          compact ? 'h-[52px]' : 'h-[56px]'
        } px-[10px] rounded-[10px] flex items-center cursor-pointer group transition-colors ${
          active ? 'bg-[var(--bg-active-row)]' : 'hover:bg-[var(--bg-hover)]'
        }`}
      >
        <div
          className="relative w-[42px] h-[42px] rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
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
            iconSize={16}
          />
          <div
            className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${
              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <AppIcon
              icon={active && isPlaying ? 'solar:pause-bold' : 'solar:play-bold'}
              size={15}
              className="text-white"
            />
          </div>
        </div>

        <div className="ml-[11px] flex-1 min-w-0">
          <div className="text-[13.5px] font-bold text-[var(--text-primary)] truncate">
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
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRecordQuery(query.trim() || track.artist);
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
              className="font-medium text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline truncate text-left"
            >
              {track.artist}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-[8px] ml-[10px] shrink-0">
          <span className={`text-[12px] text-[var(--text-secondary)] tabular-nums min-w-[4ch] text-right transition-opacity duration-200 ${track.duration > 0 ? 'opacity-100' : 'opacity-40'}`}>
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
            className="w-[28px] h-[28px] rounded-[7px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] opacity-70 group-hover:opacity-100 transition-all"
          >
            <AppIcon icon="mingcute:more-2-fill" size={16.5} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="limy-search-page fixed top-0 pt-[44px] left-[68px] right-0 bottom-[76px] z-20 flex flex-col min-h-0 bg-[var(--bg-canvas)]"
    >
      <header className="limy-page-heading">
        <h1>Search</h1>
      </header>
      <div className="flex-1 min-h-0 px-[28px] pb-[24px] flex flex-col">
      <div
        className="popover-spring-in w-full min-h-0 flex-1 rounded-[18px] overflow-hidden flex flex-col"
        style={{
          backgroundColor: 'var(--bg-modal)',
          border: '1px solid var(--border-popover)',
          boxShadow: 'var(--shadow-elevated)',
        }}
      >
        {/* Top Search Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) {
              onRecordQuery(query.trim());
              setShowSuggestions(false);
            }
          }}
          className="h-[56px] px-[18px] flex items-center gap-[12px] shrink-0"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <AppIcon
            icon="mingcute:search-line"
            size={19}
            className="text-[var(--text-secondary)]"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onFocus={() => setShowSuggestions(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setShowSuggestions(true);
            }}
            placeholder="What do you want to play? (Songs, artists, albums, remixes, slowed...)"
            aria-label="Search tracks, artists, albums, playlists"
            className="flex-1 bg-transparent text-[15.5px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none"
          />
          {loading && (
            <AppIcon
              icon="mingcute:loading-3-line"
              size={17}
              className="text-[var(--text-secondary)] animate-spin"
            />
          )}
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveTab('all');
                inputRef.current?.focus();
              }}
              aria-label="Clear input"
              className="w-[24px] h-[24px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <AppIcon icon="mingcute:close-line" size={14.5} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="h-[26px] px-[8px] rounded-[7px] text-[11.5px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            style={{ border: '1px solid var(--border-subtle)' }}
          >
            Esc
          </button>
        </form>

        {/* Live Instant Autocomplete Suggestion Pills + Category Filter Tabs */}
        {hasQuery && (
          <div
            className="px-[18px] py-[10px] flex flex-col gap-[10px] shrink-0"
            style={{ borderBottom: '1px solid var(--border-subtle)' }}
          >
            {showSuggestions && suggestions.length > 0 && (
              <div className="flex items-center gap-[6px] overflow-x-auto no-scrollbar">
                {suggestions.slice(0, 6).map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    onClick={() => {
                      setQuery(sug);
                      onRecordQuery(sug);
                      setShowSuggestions(false);
                    }}
                    className="h-[26px] px-[10px] rounded-full text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-[5px] shrink-0 transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-pill)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <AppIcon icon="mingcute:search-line" size={12} />
                    <span>{sug}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Filter Pills: All | Songs | Artists | Albums | Playlists */}
            <div className="flex items-center gap-[7px]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'songs', label: 'Songs' },
                  { id: 'artists', label: 'Artists' },
                  { id: 'albums', label: 'Albums' },
                  { id: 'playlists', label: 'Playlists' },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className="h-[31px] px-[14px] rounded-full text-[12.5px] transition-all"
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--cta-bg)',
                            color: 'var(--cta-ink)',
                            fontWeight: 700,
                          }
                        : {
                            backgroundColor: 'var(--bg-pill)',
                            color: 'var(--text-secondary)',
                            fontWeight: 500,
                          }
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Scrollable Discovery Body */}
        <div className="flex-1 overflow-y-auto limy-scroll p-[18px]">
          {!hasQuery ? (
            <>
              <div className="px-[4px] pb-[8px] flex items-center justify-between">
                <span className="text-[13px] heading-tight text-[var(--text-secondary)]">
                  Recent searches
                </span>
                {recentSearches.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearRecentSearches}
                    className="text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    Clear all
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-[4px]">
                {effectiveRecents.map((item) => {
                  if (item.kind === 'track') {
                    const t = item.track;
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          onSelectTrack(t, [t]);
                          onClose();
                        }}
                        className="h-[54px] px-[10px] rounded-[10px] hover:bg-[var(--bg-hover)] flex items-center cursor-pointer group transition-colors"
                      >
                        <div
                          className="w-[40px] h-[40px] rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{
                            backgroundColor: 'var(--bg-pill)',
                            border: '1px solid var(--artwork-ring)',
                          }}
                        >
                          <SmartArtwork
                            src={t.artwork}
                            title={t.title}
                            artist={t.artist}
                            videoId={t.videoId}
                            iconSize={16}
                          />
                        </div>

                        <div className="ml-[11px] flex-1 min-w-0">
                          <div className="text-[13.5px] font-bold text-[var(--text-primary)] truncate">
                            {t.title}
                          </div>
                          <div className="text-[12px] text-[var(--text-secondary)] truncate">
                            {t.artist}
                          </div>
                        </div>

                        {recentSearches.length > 0 && (
                          <button
                            type="button"
                            aria-label="Remove recent item"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveRecentItem(item.id);
                            }}
                            className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            <AppIcon icon="mingcute:close-line" size={13.5} />
                          </button>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      onClick={() => setQuery(item.query)}
                      className="h-[46px] px-[10px] rounded-[10px] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-[11px] min-w-0">
                        <AppIcon
                          icon="mingcute:search-line"
                          size={15}
                          className="text-[var(--text-secondary)]"
                        />
                        <span className="text-[13.5px] text-[var(--text-primary)] truncate">
                          {item.query}
                        </span>
                      </div>

                      {recentSearches.length > 0 && (
                        <button
                          type="button"
                          aria-label="Remove recent search query"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveRecentItem(item.id);
                          }}
                          className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          <AppIcon icon="mingcute:close-line" size={13.5} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : !hasAnyResults && !loading ? (
            <div className="py-[48px] text-center text-[13.5px] text-[var(--text-secondary)]">
              No results found for "{query}".
            </div>
          ) : activeTab === 'all' ? (
            <div className="space-y-[26px]">
              {/* Top Row: Spotify-Style Top Result Hero Card + Top 5 Songs */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-[20px]">
                {topHero && (
                  <div className="lg:col-span-5 flex flex-col">
                    <h3 className="text-[16px] text-[var(--text-primary)] mb-[10px]">
                      Top result
                    </h3>
                    <div
                      onClick={() => {
                        onRecordQuery(query.trim());
                        if (topHero.kind === 'song') {
                          onSelectTrack(topHero.track, results.tracks);
                        } else if (topHero.kind === 'artist') {
                          onNavigate({
                            kind: 'collection',
                            collectionType: 'artist',
                            id: topHero.artist.id,
                            title: topHero.artist.name,
                            subtitle: 'Artist',
                            artwork: topHero.artist.picture,
                          });
                          onClose();
                        } else if (topHero.kind === 'album') {
                          onNavigate({
                            kind: 'collection',
                            collectionType: 'album',
                            id: topHero.album.id,
                            title: topHero.album.title,
                            subtitle: topHero.album.artist,
                            artwork: topHero.album.artwork,
                          });
                          onClose();
                        }
                      }}
                      className="relative flex-1 rounded-[14px] p-[18px] cursor-pointer group transition-colors flex flex-col justify-between min-h-[214px]"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div
                        className={`w-[96px] h-[96px] ${
                          topHero.kind === 'artist' ? 'rounded-full' : 'rounded-[12px]'
                        } overflow-hidden shadow-lg`}
                        style={{ border: '1px solid var(--artwork-ring)' }}
                      >
                        <SmartArtwork
                          src={
                            topHero.kind === 'song'
                              ? topHero.track.artwork
                              : topHero.kind === 'artist'
                              ? topHero.artist.picture
                              : topHero.album.artwork
                          }
                          title={
                            topHero.kind === 'song'
                              ? topHero.track.title
                              : topHero.kind === 'album'
                              ? topHero.album.title
                              : undefined
                          }
                          artist={
                            topHero.kind === 'song'
                              ? topHero.track.artist
                              : topHero.kind === 'artist'
                              ? topHero.artist.name
                              : topHero.album.artist
                          }
                          videoId={
                            topHero.kind === 'song' ? topHero.track.videoId : undefined
                          }
                          iconSize={34}
                        />
                      </div>

                      <div className="mt-[16px] pr-[52px]">
                        <div className="text-[22px] font-bold text-[var(--text-primary)] truncate leading-tight tracking-[-0.02em]">
                          {topHero.kind === 'song'
                            ? topHero.track.title
                            : topHero.kind === 'artist'
                            ? topHero.artist.name
                            : topHero.album.title}
                        </div>
                        <div className="mt-[6px] flex items-center gap-[8px] text-[13px] text-[var(--text-secondary)]">
                          {topHero.kind !== 'artist' && (
                            <span className="truncate">
                              {topHero.kind === 'song'
                                ? topHero.track.artist
                                : topHero.album.artist}
                            </span>
                          )}
                          <span
                            className="px-[9px] py-[2px] rounded-full text-[11px] font-semibold text-[var(--text-primary)] shrink-0"
                            style={{ backgroundColor: 'var(--bg-pill)' }}
                          >
                            {topHero.kind === 'song'
                              ? 'Song'
                              : topHero.kind === 'artist'
                              ? 'Artist'
                              : 'Album'}
                          </span>
                        </div>
                      </div>

                      {/* Floating Play CTA */}
                      <span
                        className="absolute right-[18px] bottom-[18px] w-[44px] h-[44px] rounded-full flex items-center justify-center shadow-xl opacity-90 group-hover:opacity-100 group-hover:scale-[1.05] transition-all"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-ink)',
                        }}
                      >
                        <AppIcon icon="solar:play-bold" size={20} className="ml-[1px]" />
                      </span>
                    </div>
                  </div>
                )}

                {results.tracks.length > 0 && (
                  <div className={topHero ? 'lg:col-span-7' : 'lg:col-span-12'}>
                    <div className="flex items-center justify-between mb-[10px]">
                      <h3 className="text-[16px] text-[var(--text-primary)]">
                        Songs
                      </h3>
                      {results.tracks.length > 5 && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('songs')}
                          className="text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          Show all ({results.tracks.length})
                        </button>
                      )}
                    </div>
                    <div className="flex flex-col gap-[2px]">
                      {results.tracks
                        .slice(0, 5)
                        .map((tr) => renderSongRow(tr, results.tracks, true))}
                    </div>
                  </div>
                )}
              </div>

              {/* Artists Shelf */}
              {results.artists.length > 0 && (
                <section>
                  <div className="flex items-center justify-between mb-[12px]">
                    <h3 className="text-[16px] text-[var(--text-primary)]">
                      Artists
                    </h3>
                    {results.artists.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('artists')}
                        className="text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className="flex gap-[16px] overflow-x-auto pb-[6px] limy-scroll">
                    {results.artists.slice(0, 8).map((ar) => (
                      <div
                        key={ar.id}
                        onClick={() => {
                          onRecordQuery(query.trim());
                          onNavigate({
                            kind: 'collection',
                            collectionType: 'artist',
                            id: ar.id,
                            title: ar.name,
                            subtitle: 'Artist',
                            artwork: ar.picture,
                          });
                          onClose();
                        }}
                        className="w-[132px] shrink-0 cursor-pointer group"
                      >
                        <div
                          className="w-[132px] h-[132px] rounded-full overflow-hidden transition-transform duration-200 group-hover:scale-[1.03]"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--artwork-ring)',
                          }}
                        >
                          <SmartArtwork
                            src={ar.picture}
                            alt={ar.name}
                            artist={ar.name}
                            iconSize={28}
                          />
                        </div>
                        <div className="mt-[8px] text-[13.5px] font-bold text-[var(--text-primary)] text-center truncate">
                          {ar.name}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-secondary)] text-center">
                          Artist
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Albums Shelf */}
              {results.albums.length > 0 && (
                <section>
                  <div className="flex items-center justify-between mb-[12px]">
                    <h3 className="text-[16px] text-[var(--text-primary)]">
                      Albums
                    </h3>
                    {results.albums.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('albums')}
                        className="text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className="flex gap-[16px] overflow-x-auto pb-[6px] limy-scroll">
                    {results.albums.slice(0, 8).map((al) => (
                      <div
                        key={al.id}
                        onClick={() => {
                          onRecordQuery(query.trim());
                          onNavigate({
                            kind: 'collection',
                            collectionType: 'album',
                            id: al.id,
                            title: al.title,
                            subtitle: al.artist,
                            artwork: al.artwork,
                          });
                          onClose();
                        }}
                        className="w-[144px] shrink-0 cursor-pointer group"
                      >
                        <div
                          className="w-[144px] h-[144px] rounded-[11px] overflow-hidden transition-transform duration-200 group-hover:scale-[1.02]"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--artwork-ring)',
                          }}
                        >
                          <SmartArtwork
                            src={al.artwork}
                            alt={al.title}
                            title={al.title}
                            artist={al.artist}
                            iconSize={28}
                          />
                        </div>
                        <div className="mt-[8px] text-[13px] font-bold text-[var(--text-primary)] truncate">
                          {al.title}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                          {al.artist}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Playlists Shelf */}
              {results.playlists.length > 0 && (
                <section>
                  <div className="flex items-center justify-between mb-[12px]">
                    <h3 className="text-[16px] text-[var(--text-primary)]">
                      Playlists
                    </h3>
                    {results.playlists.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('playlists')}
                        className="text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className="flex gap-[16px] overflow-x-auto pb-[6px] limy-scroll">
                    {results.playlists.slice(0, 8).map((pl) => (
                      <div
                        key={pl.id}
                        onClick={() => {
                          onRecordQuery(query.trim());
                          onNavigate({
                            kind: 'collection',
                            collectionType: 'public-playlist',
                            id: pl.id,
                            title: pl.title,
                            subtitle: pl.subtitle,
                            artwork: pl.artwork,
                          });
                          onClose();
                        }}
                        className="w-[144px] shrink-0 cursor-pointer group"
                      >
                        <div
                          className="w-[144px] h-[144px] rounded-[11px] overflow-hidden transition-transform duration-200 group-hover:scale-[1.02]"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--artwork-ring)',
                          }}
                        >
                          <SmartArtwork
                            src={pl.artwork}
                            alt={pl.title}
                            title={pl.title}
                            iconSize={28}
                          />
                        </div>
                        <div className="mt-[8px] text-[13px] font-bold text-[var(--text-primary)] truncate">
                          {pl.title}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                          {pl.subtitle}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : activeTab === 'songs' ? (
            <div className="flex flex-col gap-[2px]">
              {results.tracks.map((tr) => renderSongRow(tr, results.tracks, false))}
            </div>
          ) : activeTab === 'artists' ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-[18px]">
              {results.artists.map((ar) => (
                <div
                  key={ar.id}
                  onClick={() => {
                    onRecordQuery(query.trim());
                    onNavigate({
                      kind: 'collection',
                      collectionType: 'artist',
                      id: ar.id,
                      title: ar.name,
                      subtitle: 'Artist',
                      artwork: ar.picture,
                    });
                    onClose();
                  }}
                  className="cursor-pointer group"
                >
                  <div
                    className="aspect-square rounded-full overflow-hidden transition-transform duration-200 group-hover:scale-[1.03]"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--artwork-ring)',
                    }}
                  >
                    <SmartArtwork
                      src={ar.picture}
                      alt={ar.name}
                      artist={ar.name}
                      iconSize={30}
                    />
                  </div>
                  <div className="mt-[8px] text-[13.5px] font-bold text-[var(--text-primary)] text-center truncate">
                    {ar.name}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)] text-center">
                    Artist
                  </div>
                </div>
              ))}
            </div>
          ) : activeTab === 'albums' ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-[18px]">
              {results.albums.map((al) => (
                <div
                  key={al.id}
                  onClick={() => {
                    onRecordQuery(query.trim());
                    onNavigate({
                      kind: 'collection',
                      collectionType: 'album',
                      id: al.id,
                      title: al.title,
                      subtitle: al.artist,
                      artwork: al.artwork,
                    });
                    onClose();
                  }}
                  className="cursor-pointer group"
                >
                  <div
                    className="aspect-square rounded-[11px] overflow-hidden transition-transform duration-200 group-hover:scale-[1.02]"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--artwork-ring)',
                    }}
                  >
                    <SmartArtwork
                      src={al.artwork}
                      alt={al.title}
                      title={al.title}
                      artist={al.artist}
                      iconSize={30}
                    />
                  </div>
                  <div className="mt-[8px] text-[13px] font-bold text-[var(--text-primary)] truncate">
                    {al.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                    {al.artist}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-[18px]">
              {results.playlists.map((pl) => (
                <div
                  key={pl.id}
                  onClick={() => {
                    onRecordQuery(query.trim());
                    onNavigate({
                      kind: 'collection',
                      collectionType: 'public-playlist',
                      id: pl.id,
                      title: pl.title,
                      subtitle: pl.subtitle,
                      artwork: pl.artwork,
                    });
                    onClose();
                  }}
                  className="cursor-pointer group"
                >
                  <div
                    className="aspect-square rounded-[11px] overflow-hidden transition-transform duration-200 group-hover:scale-[1.02]"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--artwork-ring)',
                    }}
                  >
                    <SmartArtwork
                      src={pl.artwork}
                      alt={pl.title}
                      title={pl.title}
                      iconSize={30}
                    />
                  </div>
                  <div className="mt-[8px] text-[13px] font-bold text-[var(--text-primary)] truncate">
                    {pl.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                    {pl.subtitle}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
};
