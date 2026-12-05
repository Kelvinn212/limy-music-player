import React, { useEffect, useState } from 'react';
import { AppIcon } from './AppIcon';
import { buildProxiedImageUrl, nativeGetStreamServerPort } from '../services/nativeBridge';

interface SmartArtworkProps {
  src?: string;
  alt?: string;
  title?: string;
  artist?: string;
  videoId?: string;
  className?: string;
  iconSize?: number;
  onReady?: () => void;
}

const itunesFallbackCache = new Map<string, string>();

function upgradeDirectUrl(raw: string, vid?: string): string {
  if (!raw) {
    return vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : '';
  }
  if (
    raw.includes('ggpht.com') ||
    raw.includes('googleusercontent.com/ytc') ||
    raw.includes('googleusercontent.com/a/')
  ) {
    const eq = raw.lastIndexOf('=');
    return eq > 0 ? `${raw.slice(0, eq)}=s544-c-k-c0x00ffffff-no-rj` : raw;
  }
  if (raw.includes('googleusercontent.com')) {
    const eq = raw.lastIndexOf('=');
    if (eq > 0) {
      return raw.slice(eq).startsWith('=s')
        ? `${raw.slice(0, eq)}=s544-c-k-c0x00ffffff-no-rj`
        : `${raw.slice(0, eq)}=w544-h544-l90-rj`;
    }
  }
  return raw;
}

async function fetchClientItunesCover(title?: string, artist?: string): Promise<string | null> {
  const key = `${(artist || '').toLowerCase()}::${(title || '').toLowerCase()}`;
  if (itunesFallbackCache.has(key)) {
    return itunesFallbackCache.get(key) || null;
  }
  const cleanTitle = (title || '').replace(/\(.*?\)/g, '').trim();
  const term = `${artist || ''} ${cleanTitle}`.trim();
  if (!term) return null;

  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(
        term
      )}&media=music&entity=song&limit=1`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const raw100 = data?.results?.[0]?.artworkUrl100;
    if (typeof raw100 === 'string' && raw100) {
      const hiRes = raw100.replace('100x100bb', '600x600bb');
      itunesFallbackCache.set(key, hiRes);
      return hiRes;
    }
  } catch {
    // Ignore
  }
  return null;
}

export const SmartArtwork: React.FC<SmartArtworkProps> = React.memo(
  ({
    src,
    alt = '',
    title,
    artist,
    videoId,
    className = 'w-full h-full object-cover',
    iconSize = 20,
    onReady,
  }) => {
    const [stage, setStage] = useState<'proxy' | 'direct' | 'itunes' | 'yt' | 'icon'>('proxy');
    const [resolvedUrl, setResolvedUrl] = useState<string>('');
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
      let cancelled = false;
      setLoaded(false);

      const init = async () => {
        if (src?.startsWith('data:') || src?.startsWith('blob:')) {
          setStage('direct');
          setResolvedUrl(src);
          return;
        }

        const port = await nativeGetStreamServerPort();
        if (cancelled) return;

        if (port && (src || title || videoId)) {
          setStage('proxy');
          setResolvedUrl(buildProxiedImageUrl({ url: src, title, artist, videoId }));
          return;
        }

        if (src) {
          setStage('direct');
          setResolvedUrl(upgradeDirectUrl(src, videoId));
          return;
        }

        if (title || artist) {
          const itCover = await fetchClientItunesCover(title, artist);
          if (cancelled) return;
          if (itCover) {
            setStage('itunes');
            setResolvedUrl(itCover);
            return;
          }
        }

        if (videoId) {
          setStage('yt');
          setResolvedUrl(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
          return;
        }

        setStage('icon');
      };

      void init();
      return () => {
        cancelled = true;
      };
    }, [src, title, artist, videoId]);

    useEffect(() => {
      if (loaded || stage === 'icon') onReady?.();
    }, [loaded, stage, onReady]);

    const handleError = async () => {
      setLoaded(false);
      if (stage === 'proxy' && src) {
        setStage('direct');
        setResolvedUrl(upgradeDirectUrl(src, videoId));
        return;
      }
      if (stage === 'proxy' || stage === 'direct') {
        const itCover = await fetchClientItunesCover(title, artist);
        if (itCover) {
          setStage('itunes');
          setResolvedUrl(itCover);
          return;
        }
        if (videoId) {
          setStage('yt');
          setResolvedUrl(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
          return;
        }
      } else if (stage === 'itunes' && videoId) {
        setStage('yt');
        setResolvedUrl(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
        return;
      }
      setStage('icon');
    };

    if (stage === 'icon' || !resolvedUrl) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-[rgba(255,255,255,0.04)]">
          <AppIcon
            icon="solar:vinyl-record-bold"
            size={iconSize}
            className="text-[var(--text-muted)]"
          />
        </div>
      );
    }

    return (
      <div className="relative w-full h-full overflow-hidden">
        {!loaded && <div className="absolute inset-0 limy-art-shimmer" />}
        <img
          src={resolvedUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          crossOrigin={stage === 'proxy' ? 'anonymous' : undefined}
          onLoad={() => setLoaded(true)}
          onError={() => {
            void handleError();
          }}
          className={`${className} transition-opacity duration-200 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    );
  }
);
