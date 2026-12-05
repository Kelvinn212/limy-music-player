import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppIcon } from './AppIcon';
import { SmartArtwork } from './SmartArtwork';
import type { RouteView, Track, UserPlaylist } from '../types/music';
import './LibraryView.css';

interface LibraryViewProps {
  likedTracks: Track[];
  cachedTracks: Track[];
  userPlaylists: UserPlaylist[];
  onNavigate: (view: RouteView) => void;
  onCreatePlaylist: (title: string, artwork?: string) => Promise<void>;
  onImportPlaylist: (url: string, onProgress: (p: { completed: number; total: number }) => void) => Promise<void>;
  onDeletePlaylist: (id: string) => void;
}

async function readCover(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image for your playlist cover.');
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose an image smaller than 10 MB.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('This image could not be opened.'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image processing is unavailable.');
    const size = Math.min(img.naturalWidth, img.naturalHeight);
    context.drawImage(img, (img.naturalWidth - size) / 2, (img.naturalHeight - size) / 2, size, size, 0, 0, 512, 512);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

export const LibraryView: React.FC<LibraryViewProps> = ({ likedTracks, cachedTracks, userPlaylists, onNavigate, onCreatePlaylist, onImportPlaylist, onDeletePlaylist }) => {
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'create' | 'import'>('create');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [artwork, setArtwork] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [menu, setMenu] = useState<string | null>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);
  const collections = useMemo(() => [
    { id: 'liked', title: 'Liked Songs', count: likedTracks.length, type: 'liked' as const, artwork: undefined as string | undefined },
    { id: 'cached', title: 'Cached songs', count: cachedTracks.length, type: 'cached' as const, artwork: undefined as string | undefined },
    ...userPlaylists.map((p) => ({ id: p.id, title: p.title, count: p.tracks.length, type: 'user' as const, artwork: p.artwork || p.tracks[0]?.artwork })),
  ].filter((p) => p.title.toLowerCase().includes(query.trim().toLowerCase())), [likedTracks.length, cachedTracks.length, userPlaylists, query]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || coverBusy) return;
    setError(''); setBusy(true); setProgress(null);
    try {
      if (tab === 'create') {
        if (!name.trim()) throw new Error('Enter a playlist name.');
        await onCreatePlaylist(name.trim(), artwork);
      } else {
        await onImportPlaylist(url.trim(), setProgress);
      }
      setOpen(false); setName(''); setUrl(''); setArtwork(undefined);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  return (
    <div className="min-h-full px-[28px] pt-0 pb-[112px]">
      <div className="flex flex-wrap items-center justify-between gap-[12px]">
        <span className="text-[13px] font-semibold text-[var(--text-secondary)]">Your collections</span>
        <div className="flex flex-wrap items-center gap-[8px]">
          <label className="library-search"><AppIcon icon="mingcute:search-line" size={16} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search library" aria-label="Search library" /></label>
          <button className="library-layout" aria-label={viewMode === 'grid' ? 'Show list' : 'Show grid'} onClick={() => setViewMode((v) => v === 'grid' ? 'list' : 'grid')}><AppIcon icon={viewMode === 'grid' ? 'solar:list-bold' : 'solar:widget-2-bold'} size={17} /></button>
          <button className="library-create" onClick={() => { setOpen(true); setError(''); }}><AppIcon icon="mingcute:add-line" size={17} />Create playlist</button>
        </div>
      </div>
      <div className={`library-collections ${viewMode}`}>
        {collections.map((p) => <div key={p.id} className="library-collection">
          <button className="library-collection-open" onClick={() => onNavigate({ kind: 'collection', collectionType: p.type === 'user' ? 'user-playlist' : p.type, id: p.id, title: p.title })}>
            <div className={`library-cover ${p.type === 'liked' ? 'smart-card-liked' : p.type === 'cached' ? 'smart-card-cached' : ''}`}>
              {p.type === 'liked' ? <AppIcon icon="solar:heart-bold" size={viewMode === 'grid' ? 56 : 25} className="text-white" /> : p.type === 'cached' ? <AppIcon icon="solar:clock-circle-linear" size={viewMode === 'grid' ? 54 : 25} className="text-white" /> : <SmartArtwork src={p.artwork} alt={p.title} />}
            </div>
            <div className="library-collection-copy"><div className="library-collection-title">{p.title}</div><div className="library-collection-count">{p.count} {p.count === 1 ? 'song' : 'songs'}</div></div>
          </button>
          {p.type === 'user' && <div className="library-card-actions">
            <button className="library-menu-button" aria-label={`Options for ${p.title}`} aria-expanded={menu === p.id} onClick={(e) => { e.stopPropagation(); setMenu((v) => v === p.id ? null : p.id); }}><AppIcon icon="solar:menu-dots-bold" size={20} /></button>
            {menu === p.id && <div className="library-card-menu" role="menu"><button role="menuitem" onClick={() => onDeletePlaylist(p.id)}><AppIcon icon="solar:trash-bin-trash-linear" size={17} />Delete playlist</button></div>}
          </div>}
        </div>)}
      </div>
      {collections.length === 0 && <p className="mt-12 text-[var(--text-secondary)] text-center">No collections match “{query}”.</p>}
      <dialog ref={dialogRef} className="library-dialog" aria-labelledby="playlist-dialog-title" onClose={() => setOpen(false)} onCancel={(e) => { if (busy || coverBusy) e.preventDefault(); }} onClick={(e) => { if (e.target === e.currentTarget && !busy && !coverBusy) { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) setOpen(false); } }}>
        <form onSubmit={submit}>
          <div className="flex items-center justify-between mb-5"><h2 id="playlist-dialog-title">Create playlist</h2><button type="button" className="library-layout" disabled={busy || coverBusy} onClick={() => setOpen(false)} aria-label="Close playlist dialog"><AppIcon icon="mingcute:close-line" size={18} /></button></div>
          <div className="library-dialog-tabs" role="tablist" aria-label="Playlist creation method">
            <button type="button" role="tab" aria-selected={tab === 'create'} disabled={busy} onClick={() => { setTab('create'); setError(''); }}>Create New</button>
            <button type="button" role="tab" aria-selected={tab === 'import'} disabled={busy} onClick={() => { setTab('import'); setError(''); }}>Import from Link</button>
          </div>
          {tab === 'create' ? <div className="library-dialog-fields">
            <label>Playlist name<input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="My playlist" disabled={busy} required /></label>
            <label className="library-cover-upload">{artwork ? <img src={artwork} alt="Playlist cover preview" /> : <AppIcon icon="solar:album-linear" size={30} />}<span>{coverBusy ? 'Preparing cover…' : 'Choose cover image'}<small>Optional · JPG, PNG, HEIC supported by your browser</small></span><input type="file" accept="image/*" disabled={busy || coverBusy} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; setCoverBusy(true); setError(''); try { setArtwork(await readCover(file)); } catch (err) { setError(String(err instanceof Error ? err.message : err)); } finally { setCoverBusy(false); } e.target.value = ''; }} /></label>
          </div> : <div className="library-dialog-fields"><label>Public playlist URL<input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://open.spotify.com/playlist/…" disabled={busy} required /></label><p className="text-[12px] text-[var(--text-secondary)]">Spotify, Apple Music, or SoundCloud. Tracks are matched to playable YouTube Music recordings.</p></div>}
          {busy && tab === 'import' && <div className="library-import-progress" role="status"><span>{progress?.total ? `Importing ${progress.completed} / ${progress.total} tracks…` : 'Reading playlist…'}</span><progress max={progress?.total || 1} value={progress ? progress.completed : undefined} /></div>}
          {error && <p className="library-dialog-error" role="alert">{error}</p>}
          <div className="flex justify-end gap-2 mt-6"><button className="library-layout px-4" type="button" disabled={busy || coverBusy} onClick={() => setOpen(false)}>Cancel</button><button className="library-create" disabled={busy || coverBusy} type="submit">{busy ? 'Saving…' : tab === 'create' ? 'Create playlist' : 'Import playlist'}</button></div>
        </form>
      </dialog>
    </div>
  );
};
