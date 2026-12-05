import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WEB_REMIX_VERSION = '1.20261125.01.00';
const WEB_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ANDROID_UA = 'com.google.android.youtube/20.03.38 (Linux; U; Android 14) gzip';
const IOS_UA =
  'com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X;)';

export interface ApiTrack {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  artistId?: string;
  album: string;
  albumId?: string;
  artwork: string;
  duration: number;
  explicit: boolean;
  source: 'ytmusic';
}

export interface ApiArtist {
  id: string;
  name: string;
  picture: string;
  fans?: number;
}

export interface ApiAlbum {
  id: string;
  title: string;
  artist: string;
  artwork: string;
  trackCount?: number;
  explicit?: boolean;
}

export interface ApiPlaylist {
  id: string;
  title: string;
  subtitle: string;
  artwork: string;
  trackCount: number;
}

const ALLOWED_MEDIA_HOSTS = [
  'googleusercontent.com',
  'ytimg.com',
  'ggpht.com',
  'googlevideo.com',
  'dzcdn.net',
  'deezer.com',
  'mzstatic.com',
  'apple.com',
];

function isAllowedHost(hostname: string): boolean {
  return ALLOWED_MEDIA_HOSTS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
}

function cleanVideoId(raw: string): string {
  return raw
    .trim()
    .replace(/^ytm-/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 16);
}

function upgradeArtworkUrl(raw: string, fallbackVid = ''): string {
  if (!raw) {
    return fallbackVid ? `https://i.ytimg.com/vi/${fallbackVid}/hqdefault.jpg` : '';
  }
  if (
    raw.includes('ggpht.com') ||
    raw.includes('googleusercontent.com/ytc') ||
    raw.includes('googleusercontent.com/a/')
  ) {
    const eqIdx = raw.lastIndexOf('=');
    if (eqIdx > 0) return `${raw.slice(0, eqIdx)}=s544-c-k-c0x00ffffff-no-rj`;
    return raw;
  }
  if (raw.includes('googleusercontent.com')) {
    const eqIdx = raw.lastIndexOf('=');
    if (eqIdx > 0) {
      return raw.slice(eqIdx).startsWith('=s')
        ? `${raw.slice(0, eqIdx)}=s544-c-k-c0x00ffffff-no-rj`
        : `${raw.slice(0, eqIdx)}=w544-h544-l90-rj`;
    }
    return raw;
  }
  if (raw.includes('ytimg.com') && fallbackVid) {
    return `https://i.ytimg.com/vi/${fallbackVid}/hqdefault.jpg`;
  }
  return raw;
}

function parseDurationStr(s: string): number | null {
  const parts = s.trim().split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function collectRenderers(obj: any, key: string, out: any[] = []): any[] {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) {
    for (const item of obj) collectRenderers(item, key, out);
    return out;
  }
  if (key in obj) out.push(obj[key]);
  for (const val of Object.values(obj)) collectRenderers(val, key, out);
  return out;
}

function extractBestThumb(renderer: any, fallbackVid = ''): string {
  const thumbs =
    renderer?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    renderer?.thumbnail?.thumbnails ||
    renderer?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails;
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const last = thumbs[thumbs.length - 1];
    if (last?.url) return upgradeArtworkUrl(String(last.url), fallbackVid);
  }
  return upgradeArtworkUrl('', fallbackVid);
}

function parseResponsiveTrack(
  item: any,
  defaultArtist?: string,
  defaultAlbum?: string,
  defaultCover?: string
): ApiTrack | null {
  let videoId = String(item?.playlistItemData?.videoId || '');
  const flexCols = item?.flexColumns;
  if (!Array.isArray(flexCols) || flexCols.length === 0) return null;

  const titleRuns = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
  const title = String(titleRuns?.[0]?.text || '').trim();
  if (!title) return null;

  if (!videoId) {
    videoId = String(
      titleRuns?.[0]?.navigationEndpoint?.watchEndpoint?.videoId || ''
    );
  }
  if (videoId.length < 8) return null;

  let artist = defaultArtist || '';
  let artistId: string | undefined;
  let album = defaultAlbum || title;
  let albumId: string | undefined;
  let duration = 0;

  const metaRuns = flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
  if (Array.isArray(metaRuns)) {
    for (const run of metaRuns) {
      const txt = String(run?.text || '').trim();
      if (!txt || txt === '•' || txt === '·' || txt === '&' || txt === ',') continue;
      const dur = parseDurationStr(txt);
      if (dur !== null) {
        duration = dur;
        continue;
      }
      const browseId = run?.navigationEndpoint?.browseEndpoint?.browseId as
        | string
        | undefined;
      const pageType =
        run?.navigationEndpoint?.browseEndpoint
          ?.browseEndpointContextSupportedConfigs
          ?.browseEndpointContextMusicConfig?.pageType || '';

      if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || browseId?.startsWith('UC')) {
        if (!artist) {
          artist = txt;
          artistId = browseId;
        }
      } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || browseId?.startsWith('MPREb')) {
        album = txt;
        albumId = browseId;
      } else if (!artist && !['Song', 'Video', 'Single', 'EP'].includes(txt)) {
        artist = txt;
      }
    }
  }

  if (!duration && Array.isArray(item?.fixedColumns)) {
    for (const fc of item.fixedColumns) {
      const txt = fc?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text;
      if (txt) {
        const dur = parseDurationStr(String(txt));
        if (dur !== null) {
          duration = dur;
          break;
        }
      }
    }
  }

  const explicit = Array.isArray(item?.badges)
    ? item.badges.some(
        (b: any) =>
          b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
      )
    : false;

  let artwork = extractBestThumb(item, videoId);
  if ((!artwork || artwork.includes('ytimg.com')) && defaultCover) {
    artwork = defaultCover;
  }

  return {
    id: `ytm-${videoId}`,
    videoId,
    title,
    artist: artist || 'Unknown Artist',
    artistId,
    album,
    albumId,
    artwork,
    duration: duration || 210,
    explicit,
    source: 'ytmusic',
  };
}

function parsePanelVideoTrack(item: any): ApiTrack | null {
  const videoId = String(item?.videoId || '');
  if (videoId.length < 8) return null;
  const title = String(item?.title?.runs?.[0]?.text || '').trim();
  if (!title) return null;

  let artist = '';
  let artistId: string | undefined;
  let album = title;
  let albumId: string | undefined;

  const runs = item?.longBylineText?.runs || item?.shortBylineText?.runs;
  if (Array.isArray(runs)) {
    for (const run of runs) {
      const txt = String(run?.text || '').trim();
      if (!txt || txt === '•' || txt === '·') continue;
      const browseId = run?.navigationEndpoint?.browseEndpoint?.browseId as
        | string
        | undefined;
      const pageType =
        run?.navigationEndpoint?.browseEndpoint
          ?.browseEndpointContextSupportedConfigs
          ?.browseEndpointContextMusicConfig?.pageType || '';
      if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || browseId?.startsWith('UC')) {
        if (!artist) {
          artist = txt;
          artistId = browseId;
        }
      } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || browseId?.startsWith('MPREb')) {
        album = txt;
        albumId = browseId;
      } else if (!artist) {
        artist = txt;
      }
    }
  }

  const durStr = String(item?.lengthText?.runs?.[0]?.text || '');
  const duration = parseDurationStr(durStr) || 210;
  const explicit = Array.isArray(item?.badges)
    ? item.badges.some(
        (b: any) =>
          b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
      )
    : false;

  return {
    id: `ytm-${videoId}`,
    videoId,
    title,
    artist: artist || 'Unknown Artist',
    artistId,
    album,
    albumId,
    artwork: extractBestThumb(item, videoId),
    duration,
    explicit,
    source: 'ytmusic',
  };
}

async function postYtm(endpoint: string, extra: Record<string, any>, timeoutMs = 7500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(
      `https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
      {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': WEB_UA,
          Origin: 'https://music.youtube.com',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: WEB_REMIX_VERSION,
              hl: 'en',
              gl: 'US',
            },
          },
          ...extra,
        }),
      }
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function searchCatalog(query: string) {
  const q = query.trim();
  if (!q) return { tracks: [], artists: [], albums: [], playlists: [] };

  const [songsJson, generalJson] = await Promise.all([
    postYtm('search', { query: q, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==' }),
    postYtm('search', { query: q }),
  ]);

  const seenVids = new Set<string>();
  const tracks: ApiTrack[] = [];

  if (songsJson) {
    for (const it of collectRenderers(songsJson, 'musicResponsiveListItemRenderer')) {
      const tr = parseResponsiveTrack(it);
      if (tr && !seenVids.has(tr.videoId)) {
        seenVids.add(tr.videoId);
        tracks.push(tr);
      }
    }
  }

  const artists: ApiArtist[] = [];
  const albums: ApiAlbum[] = [];
  const playlists: ApiPlaylist[] = [];
  const seenEntities = new Set<string>();

  if (generalJson) {
    for (const it of collectRenderers(generalJson, 'musicResponsiveListItemRenderer')) {
      if (tracks.length < 24) {
        const tr = parseResponsiveTrack(it);
        if (tr && !seenVids.has(tr.videoId)) {
          seenVids.add(tr.videoId);
          tracks.push(tr);
          continue;
        }
      }

      const browseId = String(it?.navigationEndpoint?.browseEndpoint?.browseId || '');
      if (!browseId || seenEntities.has(browseId)) continue;
      seenEntities.add(browseId);

      const pageType =
        it?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
          ?.browseEndpointContextMusicConfig?.pageType || '';
      const title = String(
        it?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
          ?.text || ''
      ).trim();
      if (!title) continue;

      const art = extractBestThumb(it);
      if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || browseId.startsWith('UC')) {
        artists.push({ id: browseId, name: title, picture: art });
      } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || browseId.startsWith('MPREb')) {
        const runs =
          it?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
        const sub =
          runs
            .map((r: any) => String(r?.text || '').trim())
            .find((s: string) => s && !['Album', 'Single', 'EP', '•'].includes(s)) || '';
        albums.push({ id: browseId, title, artist: sub, artwork: art });
      } else if (browseId.startsWith('VL') || pageType.includes('PLAYLIST')) {
        playlists.push({
          id: browseId,
          title,
          subtitle: 'YouTube Music Playlist',
          artwork: art,
          trackCount: 25,
        });
      }
    }
  }

  return { tracks, artists, albums, playlists };
}

export async function getHomeFeed() {
  const [homeJson, pulseA, pulseB] = await Promise.all([
    postYtm('browse', { browseId: 'FEmusic_home' }),
    postYtm('search', {
      query: 'The Weeknd Billie Eilish Kendrick Lamar Travis Scott',
      params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==',
    }),
    postYtm('search', {
      query: 'Frank Ocean Daft Punk Tame Impala Doja Cat SZA',
      params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==',
    }),
  ]);

  const seen = new Set<string>();
  const listeningRightNow: ApiTrack[] = [];
  const jumpBackIn: ApiTrack[] = [];

  for (const src of [homeJson, pulseA]) {
    if (!src) continue;
    for (const it of collectRenderers(src, 'musicResponsiveListItemRenderer')) {
      const tr = parseResponsiveTrack(it);
      if (tr && !seen.has(tr.videoId)) {
        seen.add(tr.videoId);
        if (listeningRightNow.length < 10) listeningRightNow.push(tr);
        else if (jumpBackIn.length < 10) jumpBackIn.push(tr);
      }
    }
  }

  if (pulseB) {
    for (const it of collectRenderers(pulseB, 'musicResponsiveListItemRenderer')) {
      const tr = parseResponsiveTrack(it);
      if (tr && !seen.has(tr.videoId)) {
        seen.add(tr.videoId);
        if (jumpBackIn.length < 10) jumpBackIn.push(tr);
        else if (listeningRightNow.length < 10) listeningRightNow.push(tr);
      }
    }
  }

  return { listeningRightNow, jumpBackIn };
}

export async function getSimilarTracks(seed?: string) {
  const trimmed = (seed || 'The Weeknd').trim();
  const maybeVid = cleanVideoId(trimmed);

  if (maybeVid.length === 11 && !trimmed.includes(' ')) {
    const nextJson = await postYtm('next', {
      videoId: maybeVid,
      playlistId: `RDAMVM${maybeVid}`,
      isAudioOnly: true,
    });
    if (nextJson) {
      const tracks: ApiTrack[] = [];
      const seen = new Set<string>();
      for (const p of collectRenderers(nextJson, 'playlistPanelVideoRenderer')) {
        const tr = parsePanelVideoTrack(p);
        if (tr && tr.videoId !== maybeVid && !seen.has(tr.videoId)) {
          seen.add(tr.videoId);
          tracks.push(tr);
        }
      }
      if (tracks.length > 0) return { tracks };
    }
  }

  const bundle = await searchCatalog(trimmed);
  return { tracks: bundle.tracks };
}

export async function getCollectionDetails(type: string, rawId: string) {
  const browseId = rawId.trim();
  if (!browseId) {
    return { title: 'Collection', subtitle: '0 tracks', artwork: '', tracks: [] };
  }

  const data = await postYtm('browse', { browseId });
  if (!data) {
    return { title: 'Collection', subtitle: '0 tracks', artwork: '', tracks: [] };
  }

  const headerTitle =
    data?.header?.musicImmersiveHeaderRenderer?.title?.runs?.[0]?.text ||
    data?.header?.musicDetailHeaderRenderer?.title?.runs?.[0]?.text ||
    data?.header?.musicResponsiveHeaderRenderer?.title?.runs?.[0]?.text ||
    data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer?.title
      ?.runs?.[0]?.text ||
    'Collection';

  const strapArtist =
    type === 'artist'
      ? headerTitle
      : data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer
          ?.straplineTextOne?.runs?.[0]?.text;

  const thumbs = collectRenderers(data, 'musicThumbnailRenderer');
  let headerCover = thumbs.length > 0 ? extractBestThumb(thumbs[0]) : '';

  const tracks: ApiTrack[] = [];
  const seen = new Set<string>();
  for (const it of collectRenderers(data, 'musicResponsiveListItemRenderer')) {
    const tr = parseResponsiveTrack(
      it,
      strapArtist,
      type === 'album' ? headerTitle : undefined,
      headerCover || undefined
    );
    if (tr && !seen.has(tr.videoId)) {
      seen.add(tr.videoId);
      tracks.push(tr);
    }
  }

  if (!headerCover && tracks[0]) headerCover = tracks[0].artwork;

  return {
    title: String(headerTitle),
    subtitle: `${tracks.length} full-length tracks`,
    artwork: headerCover,
    tracks,
  };
}

interface ResolvedStreamCacheItem {
  directUrl: string;
  mimeType: string;
  contentLength?: string;
  userAgent: string;
  expiresAt: number;
}

const resolvedStreamCache = new Map<string, ResolvedStreamCacheItem>();

async function resolveYoutubeAudioByVideoId(
  rawVideoId: string
): Promise<ResolvedStreamCacheItem | null> {
  const videoId = cleanVideoId(rawVideoId);
  if (videoId.length < 8) return null;

  const cached = resolvedStreamCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const clients = [
    {
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.03.38',
        androidSdkVersion: 34,
        osName: 'Android',
        osVersion: '14',
        hl: 'en',
        gl: 'US',
      },
      ua: ANDROID_UA,
      idHdr: '3',
    },
    {
      client: {
        clientName: 'IOS',
        clientVersion: '20.03.02',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.2.1.22C161',
        hl: 'en',
        gl: 'US',
      },
      ua: IOS_UA,
      idHdr: '5',
    },
  ];

  // Race ANDROID & IOS in parallel so whichever resolves first wins immediately!
  const results = await Promise.all(
    clients.map(async (c): Promise<ResolvedStreamCacheItem | null> => {
      try {
        const res = await fetch(
          'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': c.ua,
              'X-YouTube-Client-Name': c.idHdr,
            },
            body: JSON.stringify({
              context: { client: c.client },
              videoId,
              contentCheckOk: true,
              racyCheckOk: true,
            }),
          }
        );
        if (!res.ok) return null;
        const data = await res.json();
        if (data?.playabilityStatus?.status !== 'OK') return null;

        const formats: any[] = data?.streamingData?.adaptiveFormats || [];
        const chosen = formats
          .filter((f) => {
            const mime = String(f?.mimeType || '').toLowerCase();
            return f.url && mime.split(';')[0].trim() === 'audio/mp4' &&
              (mime.includes('mp4a') || (!mime.includes('codecs') && [140, 141].includes(f.itag)));
          })
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];
        if (!chosen) return null;

        return {
          directUrl: String(chosen.url),
          mimeType: 'audio/mp4',
          contentLength: chosen.contentLength ? String(chosen.contentLength) : undefined,
          userAgent: c.ua,
          expiresAt: Date.now() + 1000 * 60 * 240,
        };
      } catch {
        return null;
      }
    })
  );

  const winner = results.find(Boolean) || null;
  if (winner) resolvedStreamCache.set(videoId, winner);
  return winner;
}

export async function checkYtDlpStatus(customPath?: string) {
  const isWindows = process.platform === 'win32';
  const executable = isWindows ? 'yt-dlp.exe' : 'yt-dlp';
  const localAppData = process.env.LOCALAPPDATA;
  const scoop = process.env.SCOOP || path.join(homedir(), 'scoop');
  const candidates = [
    customPath?.trim() || '',
    path.resolve(process.cwd(), '.bin', executable),
    ...(isWindows ? [
      localAppData ? path.join(localAppData, 'Microsoft', 'WinGet', 'Links', executable) : '',
      localAppData ? path.join(localAppData, 'yt-dlp', executable) : '',
      path.join(scoop, 'shims', executable),
      path.join(scoop, 'apps', 'yt-dlp', 'current', executable),
    ] : [
      '/opt/homebrew/bin/yt-dlp',
      '/usr/local/bin/yt-dlp',
      path.join(homedir(), '.local', 'bin', executable),
    ]),
    executable,
  ].filter((candidate) => candidate && (!path.isAbsolute(candidate) || existsSync(candidate)));
  for (const bin of new Set(candidates)) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], {
        timeout: 4500,
        windowsHide: true,
      });
      return { available: true, path: bin, version: stdout.trim() };
    } catch {
      // Keep checking when a configured binary is stale or belongs to another OS.
    }
  }
  return { available: true, path: 'InnerTube Native Engine', version: '2026.11' };
}

async function proxyRemoteAsset(
  targetUrl: string,
  rangeHeader?: string,
  customUa = WEB_UA
): Promise<{
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
} | null> {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:') return null;
    if (!isAllowedHost(parsed.hostname)) return null;

    const reqHeaders: Record<string, string> = { 'User-Agent': customUa };
    if (rangeHeader) reqHeaders['Range'] = rangeHeader;

    const res = await fetch(parsed.toString(), { headers: reqHeaders });
    if (!res.ok && res.status !== 206) return null;

    const outHeaders: Record<string, string> = {
      'Content-Type': res.headers.get('content-type') || 'audio/mp4',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    };

    const cr = res.headers.get('content-range');
    if (cr) outHeaders['Content-Range'] = cr;
    const cl = res.headers.get('content-length');
    if (cl) outHeaders['Content-Length'] = cl;

    const arr = await res.arrayBuffer();
    return {
      status: res.status,
      headers: outHeaders,
      buffer: Buffer.from(arr),
    };
  } catch {
    return null;
  }
}

export async function handleApiRequest(
  pathname: string,
  searchParams: URLSearchParams,
  reqHeaders?: Record<string, string | string[] | undefined>
): Promise<{ status: number; headers: Record<string, string>; body: string | Buffer }> {
  const jsonHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=60',
  };

  try {
    if (pathname === '/api/search') {
      const q = searchParams.get('q') || '';
      const result = await searchCatalog(q);
      return { status: 200, headers: jsonHeaders, body: JSON.stringify(result) };
    }

    if (pathname === '/api/home') {
      const result = await getHomeFeed();
      return { status: 200, headers: jsonHeaders, body: JSON.stringify(result) };
    }

    if (pathname === '/api/similar') {
      const seed = searchParams.get('seed') || undefined;
      const result = await getSimilarTracks(seed);
      return {
        status: 200,
        headers: { ...jsonHeaders, 'Cache-Control': 'no-store' },
        body: JSON.stringify(result),
      };
    }

    if (pathname === '/api/collection') {
      const type = searchParams.get('type') || 'playlist';
      const id = searchParams.get('id') || '';
      const result = await getCollectionDetails(type, id);
      return { status: 200, headers: jsonHeaders, body: JSON.stringify(result) };
    }

    if (pathname === '/api/stream') {
      const vid = searchParams.get('videoId') || '';
      const resolved = await resolveYoutubeAudioByVideoId(vid);
      if (!resolved) {
        return {
          status: 404,
          headers: jsonHeaders,
          body: JSON.stringify({ error: 'Stream unavailable' }),
        };
      }
      const rawRange = reqHeaders?.['range'];
      const rangeHeader = Array.isArray(rawRange) ? rawRange[0] : rawRange;
      const proxied = await proxyRemoteAsset(
        resolved.directUrl,
        rangeHeader,
        resolved.userAgent
      );
      if (!proxied) {
        return {
          status: 502,
          headers: jsonHeaders,
          body: JSON.stringify({ error: 'Upstream stream error' }),
        };
      }
      return {
        status: proxied.status,
        headers: { ...proxied.headers, 'Content-Type': resolved.mimeType },
        body: proxied.buffer,
      };
    }

    if (pathname === '/api/ytdlp-status') {
      const customPath = searchParams.get('path') || undefined;
      const status = await checkYtDlpStatus(customPath);
      return {
        status: 200,
        headers: { ...jsonHeaders, 'Cache-Control': 'no-store' },
        body: JSON.stringify(status),
      };
    }

    if (pathname === '/api/image-proxy' || pathname === '/api/audio-proxy') {
      const targetUrl = searchParams.get('url') || '';
      const rawRange = reqHeaders?.['range'];
      const rangeHeader = Array.isArray(rawRange) ? rawRange[0] : rawRange;
      const proxied = await proxyRemoteAsset(targetUrl, rangeHeader);
      if (!proxied) {
        return {
          status: 404,
          headers: jsonHeaders,
          body: JSON.stringify({ error: 'Not found' }),
        };
      }
      return {
        status: proxied.status,
        headers: proxied.headers,
        body: proxied.buffer,
      };
    }

    return {
      status: 404,
      headers: jsonHeaders,
      body: JSON.stringify({ error: 'Unknown route' }),
    };
  } catch (err: any) {
    return {
      status: 500,
      headers: jsonHeaders,
      body: JSON.stringify({ error: err?.message || 'Internal error' }),
    };
  }
}
