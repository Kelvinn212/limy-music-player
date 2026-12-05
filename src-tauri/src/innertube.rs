use reqwest::header::{
    HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, ORIGIN, REFERER, USER_AGENT,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;

const WEB_REMIX_VERSION: &str = "1.20261125.01.00";
const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const VISIONOS_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const VISIONOS_VERSION: &str = "1.02";

// 4-hour stream URL TTL cache (automatically invalidated on any 403/410)
const STREAM_TTL_SECS: u64 = 4 * 3600;
const SESSION_TTL_SECS: u64 = 2 * 3600;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmTrack {
    pub id: String,
    #[serde(rename = "videoId")]
    pub video_id: String,
    pub title: String,
    pub artist: String,
    #[serde(rename = "artistId", skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    pub album: String,
    #[serde(rename = "albumId", skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    pub artwork: String,
    pub duration: u64,
    pub explicit: bool,
    pub source: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmArtist {
    pub id: String,
    pub name: String,
    pub picture: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fans: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmAlbum {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artwork: String,
    #[serde(rename = "trackCount", skip_serializing_if = "Option::is_none")]
    pub track_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explicit: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmPlaylist {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub artwork: String,
    #[serde(rename = "trackCount")]
    pub track_count: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmSearchBundle {
    pub tracks: Vec<YtmTrack>,
    pub artists: Vec<YtmArtist>,
    pub albums: Vec<YtmAlbum>,
    pub playlists: Vec<YtmPlaylist>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmHomeFeed {
    #[serde(rename = "listeningRightNow")]
    pub listening_right_now: Vec<YtmTrack>,
    #[serde(rename = "jumpBackIn")]
    pub jump_back_in: Vec<YtmTrack>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YtmCollectionPayload {
    pub title: String,
    pub subtitle: String,
    pub artwork: String,
    pub tracks: Vec<YtmTrack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub albums: Option<Vec<YtmAlbum>>,
}

#[derive(Debug, Clone)]
pub struct ResolvedAudioStream {
    pub direct_url: String,
    pub mime_type: String,
    pub content_length: Option<u64>,
    pub duration_seconds: Option<f64>,
    pub request_headers: HeaderMap,
    pub source: &'static str,
    pub expires_at: u64,
}

#[derive(Debug, Clone)]
struct VisionOsSession {
    cookie_header: String,
    visitor_id: String,
    sts: u64,
    expires_at: u64,
}

fn visionos_session_cache() -> &'static tokio::sync::Mutex<Option<VisionOsSession>> {
    static SESS: OnceLock<tokio::sync::Mutex<Option<VisionOsSession>>> = OnceLock::new();
    SESS.get_or_init(|| tokio::sync::Mutex::new(None))
}

// Prefetch, the initial media probe and seeks can request the same signed URL concurrently.
type StreamSlot = Arc<tokio::sync::Mutex<Option<ResolvedAudioStream>>>;

fn stream_slot(video_id: &str) -> StreamSlot {
    static CACHE: OnceLock<Mutex<HashMap<String, StreamSlot>>> = OnceLock::new();
    let mut entries = CACHE.get_or_init(Default::default).lock().unwrap();
    if let Some(slot) = entries.get(video_id) {
        return Arc::clone(slot);
    }
    let now = now_secs();
    entries.retain(|_, slot| {
        Arc::strong_count(slot) > 1
            || slot
                .try_lock()
                .is_ok_and(|cached| cached.as_ref().is_some_and(|s| s.expires_at > now))
    });
    Arc::clone(entries.entry(video_id.to_string()).or_default())
}

fn prefetch_sem() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(2))
}

pub fn shared_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .pool_max_idle_per_host(12)
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(9))
            .build()
            .expect("reqwest client")
    })
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn clean_video_id(raw: &str) -> String {
    let trimmed = raw.trim().strip_prefix("ytm-").unwrap_or(raw.trim());
    trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(16)
        .collect()
}

/// Rewrites Google/YouTube thumbnail URLs safely for both square album covers (`lh3.googleusercontent.com`)
/// and circular/avatar channel icons (`yt3.ggpht.com` / `yt3.googleusercontent.com/ytc`) without 400 errors!
pub fn upgrade_artwork_url(raw: &str, fallback_vid: &str) -> String {
    if raw.is_empty() {
        if !fallback_vid.is_empty() {
            return format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", fallback_vid);
        }
        return String::new();
    }

    if raw.contains("ggpht.com")
        || raw.contains("googleusercontent.com/ytc")
        || raw.contains("googleusercontent.com/a/")
    {
        if let Some(eq_idx) = raw.rfind('=') {
            return format!("{}=s544-c-k-c0x00ffffff-no-rj", &raw[..eq_idx]);
        }
        return raw.to_string();
    }

    if raw.contains("googleusercontent.com") {
        if let Some(eq_idx) = raw.rfind('=') {
            let suffix = &raw[eq_idx..];
            if suffix.starts_with("=s") {
                return format!("{}=s544-c-k-c0x00ffffff-no-rj", &raw[..eq_idx]);
            }
            return format!("{}=w544-h544-l90-rj", &raw[..eq_idx]);
        }
        return raw.to_string();
    }

    if raw.contains("ytimg.com") && !fallback_vid.is_empty() {
        return format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", fallback_vid);
    }

    raw.to_string()
}

/// Secondary free metadata artwork lookup via iTunes Search API (`600x600bb.jpg`)
pub async fn lookup_itunes_artwork_fallback(title: &str, artist: &str) -> Option<String> {
    let clean_t = title.split('(').next().unwrap_or(title).trim();
    let query = format!("{} {}", artist.trim(), clean_t).trim().to_string();
    if query.is_empty() {
        return None;
    }

    let resp = shared_http_client()
        .get("https://itunes.apple.com/search")
        .query(&[
            ("term", query.as_str()),
            ("media", "music"),
            ("entity", "song"),
            ("limit", "1"),
        ])
        .header("User-Agent", WEB_UA)
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }
    let data: Value = resp.json().await.ok()?;
    let art100 = data
        .pointer("/results/0/artworkUrl100")
        .and_then(|v| v.as_str())?;
    if art100.is_empty() {
        return None;
    }
    Some(art100.replace("100x100bb", "600x600bb"))
}

fn parse_duration_str(s: &str) -> Option<u64> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if !(2..=3).contains(&parts.len())
        || parts[0].is_empty()
        || parts[0].len() > 2
        || parts.iter().any(|p| !p.bytes().all(|c| c.is_ascii_digit()))
        || parts.iter().skip(1).any(|p| p.len() != 2)
    {
        return None;
    }
    let values = parts
        .iter()
        .map(|p| p.parse::<u64>())
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if values.iter().skip(1).any(|v| *v >= 60) {
        return None;
    }
    let seconds = values.iter().fold(0, |total, value| total * 60 + value);
    (seconds > 0).then_some(seconds)
}

fn duration_from_text(value: &Value) -> Option<u64> {
    value
        .get("simpleText")
        .and_then(Value::as_str)
        .and_then(parse_duration_str)
        .or_else(|| {
            value
                .get("runs")?
                .as_array()?
                .iter()
                .filter_map(|run| run.get("text").and_then(Value::as_str))
                .find_map(parse_duration_str)
        })
}

fn duration_from_label(label: &str) -> Option<u64> {
    let words: Vec<_> = label
        .split(|c: char| !c.is_ascii_alphanumeric() && c != ':')
        .filter(|word| !word.is_empty())
        .collect();
    if let Some(seconds) = words.iter().find_map(|word| parse_duration_str(word)) {
        return Some(seconds);
    }
    let mut seconds = 0u64;
    for pair in words.windows(2) {
        let Ok(number) = pair[0].parse::<u64>() else {
            continue;
        };
        let multiplier = match pair[1].to_ascii_lowercase().as_str() {
            "hour" | "hours" => 3600,
            "minute" | "minutes" => 60,
            "second" | "seconds" => 1,
            _ => continue,
        };
        seconds = seconds.checked_add(number.checked_mul(multiplier)?)?;
    }
    (seconds > 0).then_some(seconds)
}

/// Renderer shapes vary between search, Home quick picks, albums and the radio queue.
/// Only explicit duration fields / duration text are accepted; unknown stays unknown.
fn renderer_duration(item: &Value) -> Option<u64> {
    item.get("lengthSeconds")
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
        .filter(|seconds| *seconds > 0)
        .or_else(|| item.get("lengthText").and_then(duration_from_text))
        .or_else(|| {
            [
                (
                    "fixedColumns",
                    "/musicResponsiveListItemFixedColumnRenderer/text",
                ),
                (
                    "flexColumns",
                    "/musicResponsiveListItemFlexColumnRenderer/text",
                ),
            ]
            .iter()
            .find_map(|(columns, path)| {
                item.get(*columns)?
                    .as_array()?
                    .iter()
                    .find_map(|column| column.pointer(path).and_then(duration_from_text))
            })
        })
        .or_else(|| item.get("subtitle").and_then(duration_from_text))
        .or_else(|| {
            let mut labels = Vec::new();
            collect_renderers(item, "accessibilityData", &mut labels);
            labels
                .iter()
                .filter_map(|label| label.get("label").and_then(Value::as_str))
                .find_map(duration_from_label)
        })
}

fn collect_renderers<'a>(val: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
    match val {
        Value::Object(map) => {
            if let Some(found) = map.get(key) {
                out.push(found);
            }
            for v in map.values() {
                collect_renderers(v, key, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_renderers(v, key, out);
            }
        }
        _ => {}
    }
}

fn extract_best_thumbnail(renderer: &Value, fallback_vid: &str) -> String {
    let thumbs = renderer
        .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
        .or_else(|| renderer.pointer("/thumbnail/thumbnails"))
        .or_else(|| {
            renderer.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails")
        })
        .and_then(|v| v.as_array());

    if let Some(arr) = thumbs {
        if let Some(last) = arr.last() {
            if let Some(u) = last.get("url").and_then(|u| u.as_str()) {
                return upgrade_artwork_url(u, fallback_vid);
            }
        }
    }
    upgrade_artwork_url("", fallback_vid)
}

fn parse_responsive_track(
    item: &Value,
    default_artist: Option<&str>,
    default_album: Option<&str>,
    default_cover: Option<&str>,
) -> Option<YtmTrack> {
    let mut video_id = item
        .pointer("/playlistItemData/videoId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let flex_cols = item.get("flexColumns")?.as_array()?;
    if flex_cols.is_empty() {
        return None;
    }

    let title_runs = flex_cols[0]
        .pointer("/musicResponsiveListItemFlexColumnRenderer/text/runs")
        .and_then(|r| r.as_array())?;
    let title = title_runs
        .first()
        .and_then(|r| r.get("text"))
        .and_then(|t| t.as_str())?
        .trim()
        .to_string();
    if title.is_empty() {
        return None;
    }

    if video_id.is_empty() {
        if let Some(vid) = title_runs
            .first()
            .and_then(|r| r.pointer("/navigationEndpoint/watchEndpoint/videoId"))
            .and_then(|v| v.as_str())
        {
            video_id = vid.to_string();
        }
    }

    if video_id.len() < 8 {
        return None;
    }

    let mut artist = default_artist.unwrap_or("").to_string();
    let mut artist_id: Option<String> = None;
    let mut album = default_album.unwrap_or(&title).to_string();
    let mut album_id: Option<String> = None;
    let duration = renderer_duration(item).unwrap_or(0);

    for column in flex_cols.iter().skip(1) {
        if let Some(runs) = column
            .pointer("/musicResponsiveListItemFlexColumnRenderer/text/runs")
            .and_then(|r| r.as_array())
        {
            for run in runs {
                let txt = run
                    .get("text")
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .trim();
                if txt.is_empty() || txt == "•" || txt == "·" || txt == "&" || txt == "," {
                    continue;
                }
                if parse_duration_str(txt).is_some() {
                    continue;
                }
                let page_type = run
                    .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                    .and_then(|p| p.as_str())
                    .unwrap_or("");
                let browse_id = run
                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                    .and_then(|b| b.as_str());

                if page_type == "MUSIC_PAGE_TYPE_ARTIST"
                    || browse_id.map(|b| b.starts_with("UC")).unwrap_or(false)
                {
                    if artist.is_empty() {
                        artist = txt.to_string();
                        artist_id = browse_id.map(|s| s.to_string());
                    }
                } else if page_type == "MUSIC_PAGE_TYPE_ALBUM"
                    || browse_id.map(|b| b.starts_with("MPREb")).unwrap_or(false)
                {
                    album = txt.to_string();
                    album_id = browse_id.map(|s| s.to_string());
                } else if artist.is_empty()
                    && txt != "Song"
                    && txt != "Video"
                    && txt != "Single"
                    && txt != "EP"
                {
                    artist = txt.to_string();
                }
            }
        }
    }

    if artist.is_empty() {
        artist = "Unknown Artist".to_string();
    }
    let explicit = item
        .get("badges")
        .and_then(|b| b.as_array())
        .map(|arr| {
            arr.iter().any(|badge| {
                badge
                    .pointer("/musicInlineBadgeRenderer/icon/iconType")
                    .and_then(|t| t.as_str())
                    == Some("MUSIC_EXPLICIT_BADGE")
            })
        })
        .unwrap_or(false);

    let mut artwork = extract_best_thumbnail(item, &video_id);
    if (artwork.is_empty() || artwork.contains("ytimg.com")) && default_cover.is_some() {
        if let Some(dc) = default_cover {
            if !dc.is_empty() {
                artwork = dc.to_string();
            }
        }
    }

    Some(YtmTrack {
        id: format!("ytm-{}", video_id),
        video_id,
        title,
        artist,
        artist_id,
        album,
        album_id,
        artwork,
        duration,
        explicit,
        source: "ytmusic".to_string(),
    })
}

fn parse_music_track(
    item: &Value,
    default_artist: Option<&str>,
    default_album: Option<&str>,
    default_cover: Option<&str>,
) -> Option<YtmTrack> {
    if item.get("flexColumns").is_some() {
        return parse_responsive_track(item, default_artist, default_album, default_cover);
    }
    // Two-row cards use title/subtitle instead of columns. Require a watch endpoint
    // so album/playlist cards never become tracks accidentally.
    let video_id = item.pointer("/navigationEndpoint/watchEndpoint/videoId")
        .or_else(|| item.pointer("/title/runs/0/navigationEndpoint/watchEndpoint/videoId"))
        .or_else(|| item.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
        .and_then(Value::as_str)?;
    let mut row = item.clone();
    row["playlistItemData"] = json!({ "videoId": video_id });
    row["flexColumns"] = json!([
        { "musicResponsiveListItemFlexColumnRenderer": { "text": item["title"] } },
        { "musicResponsiveListItemFlexColumnRenderer": { "text": item["subtitle"] } },
    ]);
    parse_responsive_track(&row, default_artist, default_album, default_cover)
}

fn collect_music_rows<'a>(value: &'a Value, rows: &mut Vec<&'a Value>) {
    collect_renderers(value, "musicResponsiveListItemRenderer", rows);
    collect_renderers(value, "musicTwoRowItemRenderer", rows);
}

fn parse_panel_video_track(item: &Value) -> Option<YtmTrack> {
    let video_id = item.get("videoId")?.as_str()?.to_string();
    if video_id.len() < 8 {
        return None;
    }
    let title = item
        .pointer("/title/runs/0/text")
        .and_then(|t| t.as_str())?
        .trim()
        .to_string();

    let mut artist = String::new();
    let mut artist_id = None;
    let mut album = title.clone();
    let mut album_id = None;

    if let Some(runs) = item
        .pointer("/longBylineText/runs")
        .or_else(|| item.pointer("/shortBylineText/runs"))
        .and_then(|r| r.as_array())
    {
        for run in runs {
            let txt = run
                .get("text")
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .trim();
            if txt.is_empty() || txt == "•" || txt == "·" {
                continue;
            }
            let browse_id = run
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(|b| b.as_str());
            let page_type = run
                .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(|p| p.as_str())
                .unwrap_or("");
            if page_type == "MUSIC_PAGE_TYPE_ARTIST"
                || browse_id.map(|b| b.starts_with("UC")).unwrap_or(false)
            {
                if artist.is_empty() {
                    artist = txt.to_string();
                    artist_id = browse_id.map(|s| s.to_string());
                }
            } else if page_type == "MUSIC_PAGE_TYPE_ALBUM"
                || browse_id.map(|b| b.starts_with("MPREb")).unwrap_or(false)
            {
                album = txt.to_string();
                album_id = browse_id.map(|s| s.to_string());
            } else if artist.is_empty() {
                artist = txt.to_string();
            }
        }
    }

    if artist.is_empty() {
        artist = "Unknown Artist".to_string();
    }

    let duration = renderer_duration(item).unwrap_or(0);

    let explicit = item
        .get("badges")
        .and_then(|b| b.as_array())
        .map(|arr| {
            arr.iter().any(|badge| {
                badge
                    .pointer("/musicInlineBadgeRenderer/icon/iconType")
                    .and_then(|t| t.as_str())
                    == Some("MUSIC_EXPLICIT_BADGE")
            })
        })
        .unwrap_or(false);

    let artwork = extract_best_thumbnail(item, &video_id);

    Some(YtmTrack {
        id: format!("ytm-{}", video_id),
        video_id,
        title,
        artist,
        artist_id,
        album,
        album_id,
        artwork,
        duration,
        explicit,
        source: "ytmusic".to_string(),
    })
}

async fn post_ytm(endpoint: &str, extra: Value) -> Result<Value, String> {
    let mut body = json!({
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": WEB_REMIX_VERSION,
                "hl": "en",
                "gl": "US"
            }
        }
    });

    if let (Some(base_map), Some(extra_map)) = (body.as_object_mut(), extra.as_object()) {
        for (k, v) in extra_map {
            base_map.insert(k.clone(), v.clone());
        }
    }

    let url = format!(
        "https://music.youtube.com/youtubei/v1/{}?prettyPrint=false",
        endpoint
    );

    let resp = shared_http_client()
        .post(&url)
        .header("Content-Type", "application/json")
        .header("User-Agent", WEB_UA)
        .header("Origin", "https://music.youtube.com")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("InnerTube HTTP {}", resp.status()));
    }

    resp.json::<Value>().await.map_err(|e| e.to_string())
}

async fn post_youtube_web(endpoint: &str, extra: Value) -> Result<Value, String> {
    let mut body = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20261125.01.00",
                "hl": "en",
                "gl": "US"
            }
        }
    });

    if let (Some(base_map), Some(extra_map)) = (body.as_object_mut(), extra.as_object()) {
        for (k, v) in extra_map {
            base_map.insert(k.clone(), v.clone());
        }
    }

    let url = format!(
        "https://www.youtube.com/youtubei/v1/{}?prettyPrint=false",
        endpoint
    );

    let resp = shared_http_client()
        .post(&url)
        .header("Content-Type", "application/json")
        .header("User-Agent", WEB_UA)
        .header("Origin", "https://www.youtube.com")
        .timeout(Duration::from_millis(4500))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("YouTube HTTP {}", resp.status()));
    }

    resp.json::<Value>().await.map_err(|e| e.to_string())
}

/// Resolve metadata without downloading media or invoking the stream extractor.
pub(crate) async fn fetch_track_duration(video_id: &str) -> Result<u64, String> {
    if let Ok(player) = post_ytm("player", json!({ "videoId": video_id })).await {
        if let Some(details) = player.get("videoDetails") {
            if details.get("videoId").and_then(Value::as_str) == Some(video_id)
                && details.get("isLiveContent").and_then(Value::as_bool) != Some(true)
            {
                if let Some(seconds) = renderer_duration(details) {
                    return Ok(seconds);
                }
            }
        }
    }

    // Some player clients restrict playback while next still returns queue metadata.
    let next = post_ytm("next", json!({ "videoId": video_id, "isAudioOnly": true })).await?;
    let mut panels = Vec::new();
    collect_renderers(&next, "playlistPanelVideoRenderer", &mut panels);
    panels
        .into_iter()
        .find(|panel| panel.get("videoId").and_then(Value::as_str) == Some(video_id))
        .and_then(renderer_duration)
        .ok_or_else(|| "No finite duration in player or next metadata".to_string())
}

fn normalize_dedup_token(raw: &str, strip_parens: bool) -> String {
    let mut s = raw.to_lowercase();
    if strip_parens {
        while let Some(open) = s.find('(') {
            if let Some(rel_close) = s[open..].find(')') {
                s = format!("{}{}", &s[..open], &s[open + rel_close + 1..]);
            } else {
                break;
            }
        }
        while let Some(open) = s.find('[') {
            if let Some(rel_close) = s[open..].find(']') {
                s = format!("{}{}", &s[..open], &s[open + rel_close + 1..]);
            } else {
                break;
            }
        }
    }
    s.chars().filter(|c| c.is_alphanumeric()).collect()
}

fn parse_youtube_video_track(v: &Value) -> Option<YtmTrack> {
    let raw_vid = v.get("videoId")?.as_str()?;
    let video_id = clean_video_id(raw_vid);
    if video_id.len() < 8 {
        return None;
    }

    // Skip live streams without fixed length (< 15 min = 900s audio filter)
    let duration = renderer_duration(v)?;
    if duration < 25 || duration > 900 {
        return None;
    }

    let raw_title: String = v
        .pointer("/title/runs")
        .and_then(|r| r.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("")
        })
        .or_else(|| {
            v.pointer("/title/simpleText")
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
        })?
        .trim()
        .to_string();

    if raw_title.is_empty() {
        return None;
    }

    let channel_name = v
        .pointer("/ownerText/runs/0/text")
        .or_else(|| v.pointer("/longBylineText/runs/0/text"))
        .or_else(|| v.pointer("/shortBylineText/runs/0/text"))
        .and_then(|t| t.as_str())
        .unwrap_or("YouTube")
        .replace(" - Topic", "")
        .trim()
        .to_string();

    let channel_id = v
        .pointer("/ownerText/runs/0/navigationEndpoint/browseEndpoint/browseId")
        .or_else(|| v.pointer("/longBylineText/runs/0/navigationEndpoint/browseEndpoint/browseId"))
        .and_then(|b| b.as_str())
        .map(|s| s.to_string());

    // Split "Artist - Track Title" cleanly if uploaded on an edit/remix channel
    let (artist, title) = if let Some((left, right)) = raw_title.split_once(" - ") {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() && l.len() <= 42 {
            (l.to_string(), r.to_string())
        } else {
            (channel_name, raw_title)
        }
    } else {
        (channel_name, raw_title)
    };

    let artwork = extract_best_thumbnail(v, &video_id);

    Some(YtmTrack {
        id: format!("ytm-{}", video_id),
        video_id,
        title,
        artist,
        artist_id: channel_id,
        album: "YouTube".to_string(),
        album_id: None,
        artwork,
        duration,
        explicit: false,
        source: "ytmusic".to_string(),
    })
}

pub async fn fetch_ytmusic_suggestions(query: &str) -> Result<Vec<String>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]);
    }

    let data = post_ytm("music/get_search_suggestions", json!({ "input": trimmed })).await?;
    let mut suggestions = Vec::new();
    let mut seen = HashSet::new();

    let mut nodes = Vec::new();
    collect_renderers(&data, "searchSuggestionRenderer", &mut nodes);
    collect_renderers(&data, "historySuggestionRenderer", &mut nodes);

    for node in nodes {
        let text = node
            .pointer("/navigationEndpoint/searchEndpoint/query")
            .and_then(|q| q.as_str())
            .map(|s| s.trim().to_string())
            .or_else(|| {
                node.pointer("/suggestion/runs")
                    .and_then(|r| r.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                            .collect::<Vec<_>>()
                            .join("")
                            .trim()
                            .to_string()
                    })
            });

        if let Some(s) = text {
            let key = s.to_lowercase();
            if !s.is_empty() && seen.insert(key) {
                suggestions.push(s);
                if suggestions.len() >= 7 {
                    break;
                }
            }
        }
    }

    Ok(suggestions)
}

fn parse_two_row_albums(root: &Value, default_artist: Option<&str>) -> Vec<YtmAlbum> {
    let mut nodes = Vec::new();
    collect_renderers(root, "musicTwoRowItemRenderer", &mut nodes);
    let mut albums = Vec::new();
    let mut seen = HashSet::new();

    for node in nodes {
        let browse_id = node
            .pointer("/navigationEndpoint/browseEndpoint/browseId")
            .and_then(|b| b.as_str())
            .unwrap_or("");
        let page_type = node
            .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
            .and_then(|p| p.as_str())
            .unwrap_or("");

        if (!browse_id.starts_with("MPREb") && page_type != "MUSIC_PAGE_TYPE_ALBUM")
            || !seen.insert(browse_id.to_string())
        {
            continue;
        }

        let title = node
            .pointer("/title/runs/0/text")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }

        let sub_artist = node
            .pointer("/subtitle/runs")
            .and_then(|r| r.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                    .find(|s| {
                        let t = s.trim();
                        t != "Album"
                            && t != "Single"
                            && t != "EP"
                            && t != "•"
                            && !t.chars().all(|c| c.is_ascii_digit())
                    })
            })
            .or(default_artist)
            .unwrap_or("")
            .to_string();

        let artwork = extract_best_thumbnail(node, "");
        albums.push(YtmAlbum {
            id: browse_id.to_string(),
            title,
            artist: sub_artist,
            artwork,
            track_count: None,
            explicit: None,
        });
    }

    albums
}

pub(crate) async fn search_ytmusic_songs(query: &str) -> Result<Vec<YtmTrack>, String> {
    let page = post_ytm(
        "search",
        json!({
            "query": query, "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="
        }),
    )
    .await?;
    let mut rows = Vec::new();
    collect_music_rows(&page, &mut rows);
    Ok(rows
        .into_iter()
        .filter(|row| {
            row["musicItemRendererDisplayPolicy"] != "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT"
        })
        .filter_map(|row| parse_music_track(row, None, None, None))
        .collect())
}

pub async fn search_ytmusic(query: &str) -> Result<YtmSearchBundle, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(YtmSearchBundle {
            tracks: vec![],
            artists: vec![],
            albums: vec![],
            playlists: vec![],
        });
    }

    // Dual-Query Spotify-Grade Discovery:
    // Query YTM Songs, General, Artists, Albums, Playlists AND Standard YouTube Videos (<15m) in parallel!
    let (songs_res, general_res, artists_res, albums_res, playlists_res, yt_web_res) = tokio::join!(
        search_ytmusic_songs(trimmed),
        post_ytm("search", json!({ "query": trimmed })),
        post_ytm(
            "search",
            json!({
                "query": trimmed,
                "params": "EgWKAQIgAWoKEAkQChAFEAMQBA=="
            })
        ),
        post_ytm(
            "search",
            json!({
                "query": trimmed,
                "params": "EgWKAQIYAWoKEAkQChAFEAMQBA=="
            })
        ),
        post_ytm(
            "search",
            json!({
                "query": trimmed,
                "params": "EgWKAQIoAWoKEAkQChAFEAMQBA=="
            })
        ),
        post_youtube_web(
            "search",
            json!({
                "query": trimmed,
                "params": "EgIQAQ=="
            })
        )
    );

    let mut tracks = Vec::new();
    let mut seen_vids = HashSet::new();
    let mut seen_song_sigs = HashSet::new();

    let mut push_dedup_track = |tr: YtmTrack| {
        if !seen_vids.insert(tr.video_id.clone()) {
            return;
        }
        // Keep distinct remixes/slowed edits while collapsing identical title+artist+durationBucket duplicates
        let sig = format!(
            "{}::{}::{}",
            normalize_dedup_token(&tr.title, false),
            normalize_dedup_token(&tr.artist, true),
            tr.duration / 6
        );
        if seen_song_sigs.insert(sig) {
            tracks.push(tr);
        }
    };

    if let Ok(songs) = songs_res {
        for song in songs {
            push_dedup_track(song);
        }
    }

    let mut artists = Vec::new();
    let mut albums = Vec::new();
    let mut playlists = Vec::new();
    let mut seen_entities = HashSet::new();

    let mut collect_entities_from_json =
        |json_doc: &Value, allow_tracks: bool, tracks_ref: &mut Vec<YtmTrack>| {
            let mut items = Vec::new();
            collect_music_rows(json_doc, &mut items);
            for it in items {
                if allow_tracks && tracks_ref.len() < 30 {
                    if let Some(tr) = parse_music_track(it, None, None, None) {
                        if seen_vids.insert(tr.video_id.clone()) {
                            let sig = format!(
                                "{}::{}::{}",
                                normalize_dedup_token(&tr.title, false),
                                normalize_dedup_token(&tr.artist, true),
                                tr.duration / 6
                            );
                            if seen_song_sigs.insert(sig) {
                                tracks_ref.push(tr);
                            }
                        }
                        continue;
                    }
                }

                let browse_id = it
                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                    .and_then(|b| b.as_str())
                    .unwrap_or("");
                if browse_id.is_empty() || !seen_entities.insert(browse_id.to_string()) {
                    continue;
                }
                let page_type = it
                .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(|p| p.as_str())
                .unwrap_or("");

                let title = it
                    .pointer(
                        "/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text",
                    )
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if title.is_empty() {
                    continue;
                }

                let art = extract_best_thumbnail(it, "");

                if page_type == "MUSIC_PAGE_TYPE_ARTIST" || browse_id.starts_with("UC") {
                    artists.push(YtmArtist {
                        id: browse_id.to_string(),
                        name: title,
                        picture: art,
                        fans: None,
                    });
                } else if page_type == "MUSIC_PAGE_TYPE_ALBUM" || browse_id.starts_with("MPREb") {
                    let sub = it
                        .pointer(
                            "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs",
                        )
                        .and_then(|r| r.as_array())
                        .and_then(|arr| {
                            arr.iter()
                                .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                                .find(|s| {
                                    *s != "Album" && *s != "Single" && *s != "EP" && *s != " • "
                                })
                        })
                        .unwrap_or("")
                        .to_string();
                    albums.push(YtmAlbum {
                        id: browse_id.to_string(),
                        title,
                        artist: sub,
                        artwork: art,
                        track_count: None,
                        explicit: None,
                    });
                } else if browse_id.starts_with("VL") || page_type.contains("PLAYLIST") {
                    let sub = it
                        .pointer(
                            "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs",
                        )
                        .and_then(|r| r.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                                .filter(|s| *s != "Playlist" && *s != " • ")
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "YouTube Music Playlist".to_string());
                    playlists.push(YtmPlaylist {
                        id: browse_id.to_string(),
                        title,
                        subtitle: sub,
                        artwork: art,
                        track_count: 25,
                    });
                }
            }
        };

    if let Ok(ref gen_json) = general_res {
        collect_entities_from_json(gen_json, true, &mut tracks);
    }
    if let Ok(ref art_json) = artists_res {
        collect_entities_from_json(art_json, false, &mut tracks);
    }
    if let Ok(ref alb_json) = albums_res {
        collect_entities_from_json(alb_json, false, &mut tracks);
    }
    if let Ok(ref pl_json) = playlists_res {
        collect_entities_from_json(pl_json, false, &mut tracks);
    }

    // Merge Standard YouTube InnerTube audio/music videos (< 15 min) so slowed/sped-up edits,
    // remixes, underground uploads, and regional songs are ALWAYS discoverable!
    if let Ok(yt_json) = yt_web_res {
        let mut vnodes = Vec::new();
        collect_renderers(&yt_json, "videoRenderer", &mut vnodes);
        for vn in vnodes {
            if tracks.len() >= 42 {
                break;
            }
            if let Some(tr) = parse_youtube_video_track(vn) {
                if seen_vids.insert(tr.video_id.clone()) {
                    let sig = format!(
                        "{}::{}::{}",
                        normalize_dedup_token(&tr.title, false),
                        normalize_dedup_token(&tr.artist, true),
                        tr.duration / 6
                    );
                    if seen_song_sigs.insert(sig) {
                        tracks.push(tr);
                    }
                }
            }
        }
    }

    // Warm the top 3 search results in background so clicking plays instantaneously!
    let top_ids: Vec<String> = tracks.iter().take(3).map(|t| t.video_id.clone()).collect();
    spawn_prefetch_streams(top_ids);

    Ok(YtmSearchBundle {
        tracks,
        artists,
        albums,
        playlists,
    })
}

pub async fn fetch_ytmusic_home() -> Result<YtmHomeFeed, String> {
    let (home_res, pulse_a, pulse_b) = tokio::join!(
        post_ytm("browse", json!({ "browseId": "FEmusic_home" })),
        post_ytm(
            "search",
            json!({
                "query": "The Weeknd Billie Eilish Kendrick Lamar Travis Scott",
                "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="
            })
        ),
        post_ytm(
            "search",
            json!({
                "query": "Frank Ocean Daft Punk Tame Impala Doja Cat SZA",
                "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="
            })
        )
    );

    let mut seen_vids = HashSet::new();
    let mut seen_sigs = HashSet::new();
    let mut right_now = Vec::new();
    let mut jump_back = Vec::new();

    let mut try_accept = |tr: YtmTrack, prefer_jump: bool| {
        if !seen_vids.insert(tr.video_id.clone()) {
            return;
        }
        let sig = format!(
            "{}::{}",
            normalize_dedup_token(&tr.title, true),
            normalize_dedup_token(&tr.artist, true)
        );
        if !seen_sigs.insert(sig) {
            return;
        }
        if prefer_jump {
            if jump_back.len() < 10 {
                jump_back.push(tr);
            } else if right_now.len() < 10 {
                right_now.push(tr);
            }
        } else if right_now.len() < 10 {
            right_now.push(tr);
        } else if jump_back.len() < 10 {
            jump_back.push(tr);
        }
    };

    if let Ok(hjson) = home_res {
        let mut items = Vec::new();
        collect_music_rows(&hjson, &mut items);
        for it in items {
            if let Some(tr) = parse_music_track(it, None, None, None) {
                try_accept(tr, false);
            }
        }
    }

    if let Ok(pa) = pulse_a {
        let mut items = Vec::new();
        collect_music_rows(&pa, &mut items);
        for it in items {
            if let Some(tr) = parse_music_track(it, None, None, None) {
                try_accept(tr, false);
            }
        }
    }

    if let Ok(pb) = pulse_b {
        let mut items = Vec::new();
        collect_music_rows(&pb, &mut items);
        for it in items {
            if let Some(tr) = parse_music_track(it, None, None, None) {
                try_accept(tr, true);
            }
        }
    }

    // Automatically pre-resolve the top 4 Home tracks in background!
    let top_ids: Vec<String> = right_now
        .iter()
        .take(4)
        .map(|t| t.video_id.clone())
        .collect();
    spawn_prefetch_streams(top_ids);

    Ok(YtmHomeFeed {
        listening_right_now: right_now,
        jump_back_in: jump_back,
    })
}

pub async fn fetch_ytmusic_radio(seed_video_id_or_query: &str) -> Result<Vec<YtmTrack>, String> {
    let trimmed = seed_video_id_or_query.trim();
    let maybe_vid = clean_video_id(trimmed);

    if maybe_vid.len() == 11 && !trimmed.contains(' ') {
        if let Ok(next_json) = post_ytm(
            "next",
            json!({
                "videoId": maybe_vid,
                "playlistId": format!("RDAMVM{}", maybe_vid),
                "isAudioOnly": true
            }),
        )
        .await
        {
            let mut panels = Vec::new();
            collect_renderers(&next_json, "playlistPanelVideoRenderer", &mut panels);
            let mut tracks = Vec::new();
            let mut seen = HashSet::new();
            for p in panels {
                if let Some(tr) = parse_panel_video_track(p) {
                    if tr.video_id != maybe_vid && seen.insert(tr.video_id.clone()) {
                        tracks.push(tr);
                    }
                }
            }
            if !tracks.is_empty() {
                return Ok(tracks);
            }
        }
    }

    let bundle = search_ytmusic(if trimmed.is_empty() {
        "The Weeknd"
    } else {
        trimmed
    })
    .await?;
    Ok(bundle.tracks)
}

pub async fn fetch_ytmusic_collection(
    kind: &str,
    raw_id: &str,
) -> Result<YtmCollectionPayload, String> {
    let browse_id = raw_id.trim();
    if browse_id.is_empty() {
        return Ok(YtmCollectionPayload {
            title: "Collection".to_string(),
            subtitle: "0 tracks".to_string(),
            artwork: String::new(),
            tracks: vec![],
            albums: None,
        });
    }

    if browse_id.starts_with("dz-") || browse_id.starts_with("it-") {
        let bundle = search_ytmusic(browse_id).await?;
        let cover = bundle
            .tracks
            .first()
            .map(|t| t.artwork.clone())
            .unwrap_or_default();
        return Ok(YtmCollectionPayload {
            title: kind.to_string(),
            subtitle: format!("{} tracks", bundle.tracks.len()),
            artwork: cover,
            tracks: bundle.tracks,
            albums: if bundle.albums.is_empty() {
                None
            } else {
                Some(bundle.albums)
            },
        });
    }

    let data = post_ytm("browse", json!({ "browseId": browse_id })).await?;

    let header_title = data
        .pointer("/header/musicImmersiveHeaderRenderer/title/runs/0/text")
        .or_else(|| data.pointer("/header/musicDetailHeaderRenderer/title/runs/0/text"))
        .or_else(|| data.pointer("/header/musicResponsiveHeaderRenderer/title/runs/0/text"))
        .or_else(|| data.pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer/title/runs/0/text"))
        .and_then(|t| t.as_str())
        .unwrap_or("Collection")
        .to_string();

    let mut header_artist: Option<String> = None;
    if kind == "artist" {
        header_artist = Some(header_title.clone());
    } else if let Some(strap) = data
        .pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer/straplineTextOne/runs/0/text")
        .and_then(|t| t.as_str())
    {
        header_artist = Some(strap.to_string());
    }

    let mut header_cover = String::new();
    let mut thumb_nodes = Vec::new();
    collect_renderers(&data, "musicThumbnailRenderer", &mut thumb_nodes);
    if let Some(first_thumb) = thumb_nodes.first() {
        header_cover = extract_best_thumbnail(first_thumb, "");
    }

    let mut items = Vec::new();
    collect_music_rows(&data, &mut items);

    let mut tracks = Vec::new();
    let mut seen = HashSet::new();
    for it in items {
        if let Some(tr) = parse_music_track(
            it,
            header_artist.as_deref(),
            if kind == "album" {
                Some(&header_title)
            } else {
                None
            },
            if !header_cover.is_empty() {
                Some(&header_cover)
            } else {
                None
            },
        ) {
            if seen.insert(tr.video_id.clone()) {
                tracks.push(tr);
            }
        }
    }

    if header_cover.is_empty() {
        if let Some(first) = tracks.first() {
            header_cover = first.artwork.clone();
        }
    }

    let mut artist_albums: Option<Vec<YtmAlbum>> = None;
    if kind == "artist" {
        let parsed_albums = parse_two_row_albums(&data, Some(&header_title));
        if !parsed_albums.is_empty() {
            artist_albums = Some(parsed_albums);
        }
        // Enrich Artist Top Songs if overview shelf only returned 5 songs
        if tracks.len() < 10 && header_title != "Collection" {
            if let Ok(extra_songs) = post_ytm(
                "search",
                json!({
                    "query": &header_title,
                    "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="
                }),
            )
            .await
            {
                let mut s_items = Vec::new();
                collect_music_rows(&extra_songs, &mut s_items);
                for it in s_items {
                    if tracks.len() >= 18 {
                        break;
                    }
                    if let Some(tr) = parse_music_track(it, Some(&header_title), None, None) {
                        if seen.insert(tr.video_id.clone()) {
                            tracks.push(tr);
                        }
                    }
                }
            }
        }
    }

    let top_ids: Vec<String> = tracks.iter().take(3).map(|t| t.video_id.clone()).collect();
    spawn_prefetch_streams(top_ids);

    Ok(YtmCollectionPayload {
        title: header_title,
        subtitle: format!("{} full-length tracks", tracks.len()),
        artwork: header_cover,
        tracks,
        albums: artist_albums,
    })
}

fn extract_between<'a>(haystack: &'a str, prefix: &str, suffix: &str) -> Option<&'a str> {
    let start = haystack.find(prefix)? + prefix.len();
    let rest = &haystack[start..];
    let end = rest.find(suffix)?;
    Some(&rest[..end])
}

fn extract_clen_from_url(url: &str) -> Option<u64> {
    let (_, query) = url.split_once('?')?;
    for pair in query.split('&') {
        if let Some(val) = pair.strip_prefix("clen=") {
            if let Ok(n) = val.parse::<u64>() {
                if n > 0 {
                    return Some(n);
                }
            }
        }
    }
    None
}

async fn get_or_refresh_visionos_session(force_refresh: bool) -> Option<VisionOsSession> {
    let mut guard = visionos_session_cache().lock().await;
    if !force_refresh {
        if let Some(ref existing) = *guard {
            if existing.expires_at > now_secs() {
                return Some(existing.clone());
            }
        }
    }

    let resp = shared_http_client()
        .get("https://www.youtube.com/watch?v=8MvGyEb43-M&bpctr=9999999999&has_verified=1")
        .header("User-Agent", VISIONOS_UA)
        .header("Accept-Language", "en-us,en;q=0.5")
        .header("Cookie", "PREF=hl=en&tz=UTC; SOCS=CAI")
        .timeout(Duration::from_millis(5500))
        .send()
        .await
        .ok()?;

    let mut cookies: Vec<String> = vec!["PREF=hl=en&tz=UTC".to_string(), "SOCS=CAI".to_string()];
    for val in resp.headers().get_all("set-cookie") {
        if let Ok(s) = val.to_str() {
            if let Some(kv) = s.split(';').next() {
                let trimmed = kv.trim();
                if !trimmed.is_empty() && trimmed.contains('=') {
                    cookies.push(trimmed.to_string());
                }
            }
        }
    }

    let html = resp.text().await.ok()?;
    let visitor_id = extract_between(&html, "\"VISITOR_DATA\":\"", "\"")
        .or_else(|| extract_between(&html, "\"visitorData\":\"", "\""))
        .unwrap_or("")
        .to_string();

    let sts = extract_between(&html, "\"STS\":", ",")
        .or_else(|| extract_between(&html, "\"STS\":", "}"))
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(20788);

    let session = VisionOsSession {
        cookie_header: cookies.join("; "),
        visitor_id,
        sts,
        expires_at: now_secs() + SESSION_TTL_SECS,
    };
    *guard = Some(session.clone());
    Some(session)
}

pub async fn warm_innertube_session() {
    let _ = get_or_refresh_visionos_session(false).await;
}

fn positive_number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|number| number.is_finite() && *number > 0.0)
}

pub fn validate_audio_duration(
    actual_seconds: Option<f64>,
    expected_seconds: Option<f64>,
) -> Result<(), String> {
    let sane = |seconds: &f64| seconds.is_finite() && *seconds > 0.0;
    if let (Some(actual), Some(expected)) =
        (actual_seconds.filter(sane), expected_seconds.filter(sane))
    {
        // A few seconds of silence or an alternate master is fine. A loop,
        // extended upload or half-rate/SBR timeline is not the requested song.
        if (actual - expected).abs() > (expected * 0.15).max(12.0) {
            return Err(format!(
                "Audio duration {actual:.1}s does not match track metadata {expected:.1}s"
            ));
        }
    }
    Ok(())
}

pub fn validate_stream_duration(
    stream: &ResolvedAudioStream,
    expected_seconds: Option<f64>,
) -> Result<(), String> {
    validate_audio_duration(stream.duration_seconds, expected_seconds)
}

fn is_aac_lc_mime(mime: &str, itag: Option<u64>) -> bool {
    let mime = mime.to_ascii_lowercase();
    let (container, params) = mime.split_once(';').unwrap_or((&mime, ""));
    if container.trim().is_empty() {
        return matches!(itag, Some(140 | 141));
    }
    if !matches!(container.trim(), "audio/mp4" | "audio/x-m4a") {
        return false;
    }
    if let Some(codec) = params.split(';').find_map(|param| {
        let (key, value) = param.split_once('=')?;
        (key.trim() == "codecs").then(|| value.trim().trim_matches(['\"', '\'']))
    }) {
        // mp4a.40.5 and mp4a.40.29 are HE-AAC/SBR profiles, not AAC-LC.
        return codec == "mp4a.40.2";
    }
    matches!(itag, Some(140 | 141))
}

// Only standard AAC-LC in an audio-only MP4 container reaches WKWebView.
// Prefer YouTube's 128 kbps, 44.1 kHz stereo itag 140 over higher-bitrate variants.
fn pick_best_m4a_format(formats: &[Value]) -> Option<&Value> {
    formats
        .iter()
        .filter(|format| {
            if !format["url"]
                .as_str()
                .is_some_and(|url| url.starts_with("https://"))
            {
                return false;
            }
            is_aac_lc_mime(
                format["mimeType"].as_str().unwrap_or(""),
                format["itag"].as_u64(),
            ) && positive_number(&format["audioSampleRate"])
                .is_none_or(|sample_rate| sample_rate == 44_100.0)
                && positive_number(&format["audioChannels"]).is_none_or(|channels| channels == 2.0)
        })
        .max_by_key(|format| {
            let priority = match format["itag"].as_u64() {
                Some(140) => 2,
                Some(141) => 1,
                _ => 0,
            };
            (priority, format["bitrate"].as_u64().unwrap_or(0))
        })
}

async fn try_innertube_visionos(
    video_id: &str,
    force_refresh: bool,
) -> Option<ResolvedAudioStream> {
    let sess = get_or_refresh_visionos_session(force_refresh).await?;

    let body = json!({
        "context": {
            "client": {
                "clientName": "VISIONOS",
                "clientVersion": VISIONOS_VERSION,
                "deviceMake": "Apple",
                "deviceModel": "RealityDevice17,1",
                "userAgent": VISIONOS_UA,
                "osName": "visionOS",
                "osVersion": "26.5.23O471",
                "hl": "en",
                "gl": "US",
                "timeZone": "UTC",
                "utcOffsetMinutes": 0
            }
        },
        "videoId": video_id,
        "playbackContext": {
            "contentPlaybackContext": {
                "html5Preference": "HTML5_PREF_WANTS",
                "signatureTimestamp": sess.sts
            }
        },
        "contentCheckOk": true,
        "racyCheckOk": true
    });

    let mut req = shared_http_client()
        .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("Content-Type", "application/json")
        .header("User-Agent", VISIONOS_UA)
        .header("X-Youtube-Client-Name", "101")
        .header("X-Youtube-Client-Version", VISIONOS_VERSION)
        .header("Origin", "https://www.youtube.com")
        .header("Cookie", &sess.cookie_header)
        .timeout(Duration::from_millis(5500));

    if !sess.visitor_id.is_empty() {
        req = req.header("X-Goog-Visitor-Id", &sess.visitor_id);
    }

    let resp = req.json(&body).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let data: Value = resp.json().await.ok()?;
    if data
        .pointer("/playabilityStatus/status")
        .and_then(|s| s.as_str())
        != Some("OK")
    {
        return None;
    }

    let formats = data
        .pointer("/streamingData/adaptiveFormats")
        .and_then(|f| f.as_array())?;

    let chosen = pick_best_m4a_format(formats)?;
    let video_duration = positive_number(&data["videoDetails"]["lengthSeconds"]);
    let format_duration = positive_number(&chosen["approxDurationMs"]).map(|ms| ms / 1000.0);
    if let Err(error) = validate_audio_duration(format_duration, video_duration) {
        eprintln!("[resolve] track={video_id} source=innertube rejected: {error}");
        return None;
    }
    let direct_url = chosen.get("url")?.as_str()?.to_string();
    let content_length = chosen
        .get("contentLength")
        .and_then(|c| c.as_str())
        .and_then(|s| s.parse::<u64>().ok())
        .or_else(|| extract_clen_from_url(&direct_url));

    Some(ResolvedAudioStream {
        direct_url,
        mime_type: "audio/mp4".to_string(),
        content_length,
        duration_seconds: format_duration.or(video_duration),
        request_headers: HeaderMap::from_iter([(
            USER_AGENT,
            HeaderValue::from_static(VISIONOS_UA),
        )]),
        source: "innertube",
        expires_at: now_secs() + STREAM_TTL_SECS,
    })
}

static YTDLP_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn set_ytdlp_resource_dir(resource_dir: PathBuf) {
    let _ = YTDLP_RESOURCE_DIR.set(resource_dir);
}

fn bundled_ytdlp_candidates(resource_dir: &Path, binary_name: &str) -> Vec<PathBuf> {
    ["", "binaries", ".bin"]
        .into_iter()
        .map(|subdir| resource_dir.join(subdir).join(binary_name))
        .collect()
}

#[cfg(any(target_os = "windows", test))]
fn windows_ytdlp_candidates(
    local_app_data: Option<&Path>,
    user_profile: Option<&Path>,
    scoop_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(local) = local_app_data {
        candidates.extend([
            local.join("Microsoft/WinGet/Links/yt-dlp.exe"),
            local.join("Programs/yt-dlp/yt-dlp.exe"),
            local.join("yt-dlp/yt-dlp.exe"),
        ]);
        // WinGet portable installs may exist before its Links directory is
        // refreshed in Explorer's environment. Only inspect the yt-dlp package.
        if let Ok(packages) = std::fs::read_dir(local.join("Microsoft/WinGet/Packages")) {
            let mut installed: Vec<_> = packages
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .to_ascii_lowercase()
                        .starts_with("yt-dlp.yt-dlp_")
                })
                .map(|entry| entry.path().join("yt-dlp.exe"))
                .collect();
            installed.sort();
            candidates.extend(installed);
        }
    }
    if let Some(scoop) = scoop_dir {
        candidates.push(scoop.join("shims/yt-dlp.exe"));
        candidates.push(scoop.join("apps/yt-dlp/current/yt-dlp.exe"));
    }
    if let Some(home) = user_profile {
        candidates.push(home.join("scoop/shims/yt-dlp.exe"));
        candidates.push(home.join("scoop/apps/yt-dlp/current/yt-dlp.exe"));
        candidates.push(home.join(".local/bin/yt-dlp.exe"));
    }
    candidates
}

fn first_executable(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|path| {
        let Ok(metadata) = path.metadata() else {
            return false;
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        metadata.is_file()
    })
}

fn resolve_ytdlp_binary() -> PathBuf {
    let binary_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let mut candidates = Vec::new();
    if let Some(resource_dir) = YTDLP_RESOURCE_DIR.get() {
        candidates.extend(bundled_ytdlp_candidates(resource_dir, binary_name));
    }
    #[cfg(target_os = "macos")]
    candidates.extend([
        PathBuf::from("/opt/homebrew/bin/yt-dlp"),
        PathBuf::from("/usr/local/bin/yt-dlp"),
    ]);
    candidates.extend(
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|directory| directory.join(binary_name)),
    );
    #[cfg(target_os = "windows")]
    {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let scoop = std::env::var_os("SCOOP").map(PathBuf::from);
        candidates.extend(windows_ytdlp_candidates(
            local.as_deref(),
            profile.as_deref(),
            scoop.as_deref(),
        ));
    }
    #[cfg(not(target_os = "windows"))]
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(PathBuf::from(home).join(".local/bin").join(binary_name));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../.bin")
            .join(binary_name),
    );
    candidates.push(PathBuf::from("../.bin").join(binary_name));
    candidates.push(PathBuf::from(".bin").join(binary_name));

    first_executable(candidates).unwrap_or_else(|| PathBuf::from(binary_name))
}

#[cfg(target_os = "macos")]
fn augment_ytdlp_path(command: &mut tokio::process::Command) {
    let mut paths = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    paths.extend(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    ));
    if let Ok(path) = std::env::join_paths(paths) {
        command.env("PATH", path);
    }
}

#[derive(Deserialize)]
struct YtdlpFormat {
    url: String,
    ext: String,
    acodec: String,
    vcodec: String,
    protocol: String,
    filesize: Option<u64>,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    asr: Option<u32>,
    #[serde(default)]
    audio_channels: Option<u32>,
    http_headers: HashMap<String, String>,
}

fn ytdlp_audio(format: YtdlpFormat) -> Option<ResolvedAudioStream> {
    // Metadata validation also guards extractor version changes. HLS and
    // fragmented DASH cannot be served as one seekable MP4 by the byte-range proxy.
    if !matches!(format.ext.as_str(), "m4a" | "mp4")
        || format.acodec != "mp4a.40.2"
        || format.asr.is_some_and(|rate| rate != 44_100)
        || format.audio_channels.is_some_and(|channels| channels != 2)
        || format.vcodec != "none"
        || format.protocol != "https"
        || !format.url.starts_with("https://")
    {
        return None;
    }

    let mut headers = HeaderMap::new();
    for (name, value) in format.http_headers {
        let name = match name.to_ascii_lowercase().as_str() {
            "user-agent" => USER_AGENT,
            "accept" => ACCEPT,
            "accept-language" => ACCEPT_LANGUAGE,
            "referer" => REFERER,
            "origin" => ORIGIN,
            _ => continue,
        };
        headers.insert(name, HeaderValue::from_str(&value).ok()?);
    }
    let content_length = format
        .filesize
        .filter(|size| *size > 0)
        .or_else(|| extract_clen_from_url(&format.url));
    Some(ResolvedAudioStream {
        direct_url: format.url,
        mime_type: "audio/mp4".to_string(),
        content_length,
        duration_seconds: format
            .duration
            .filter(|value| value.is_finite() && *value > 0.0),
        request_headers: headers,
        source: "yt-dlp",
        expires_at: now_secs() + STREAM_TTL_SECS,
    })
}

async fn try_ytdlp_fallback(video_id: &str) -> Result<ResolvedAudioStream, String> {
    let mut command = tokio::process::Command::new(resolve_ytdlp_binary());
    #[cfg(target_os = "macos")]
    augment_ytdlp_path(&mut command);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: keep GUI playback console-free.

    let output = command
        .kill_on_drop(true)
        .args([
            "--no-playlist",
            "--no-warnings",
            "-f",
            "140/bestaudio[ext=m4a][acodec=mp4a.40.2][asr=44100][audio_channels=2]/bestaudio[acodec=mp4a.40.2]",
            "--format-sort-force",
            "-S",
            "proto",
            "--print",
            "%(.{url,ext,acodec,vcodec,protocol,filesize,duration,asr,audio_channels,http_headers})j",
            &format!("https://www.youtube.com/watch?v={video_id}"),
        ])
        .output();
    let out = tokio::time::timeout(Duration::from_secs(30), output)
        .await
        .map_err(|_| "yt-dlp timed out".to_string())?
        .map_err(|err| format!("Could not launch yt-dlp: {err}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let message = stderr
            .lines()
            .rev()
            .find(|line| line.starts_with("ERROR:"))
            .or_else(|| stderr.lines().rfind(|line| !line.trim().is_empty()))
            .unwrap_or("no diagnostic output");
        // Signed media URLs can appear in extractor errors.
        let message = message
            .split("http://")
            .next()
            .unwrap_or(message)
            .split("https://")
            .next()
            .unwrap_or(message);
        let detail: String = message
            .chars()
            .filter(|ch| !ch.is_control())
            .take(360)
            .collect();
        return Err(format!(
            "yt-dlp exited with {}: {}",
            out.status,
            detail.trim()
        ));
    }
    let format = serde_json::from_slice(&out.stdout)
        .map_err(|err| format!("Invalid yt-dlp format metadata: {err}"))?;
    ytdlp_audio(format)
        .ok_or_else(|| "yt-dlp found no direct 44.1 kHz stereo AAC-LC/M4A stream".to_string())
}

pub async fn resolve_youtube_stream(raw_video_id: &str) -> Result<ResolvedAudioStream, String> {
    resolve_stream(raw_video_id, None).await
}

pub async fn retry_youtube_stream(
    raw_video_id: &str,
    rejected: &ResolvedAudioStream,
) -> Result<ResolvedAudioStream, String> {
    resolve_stream(raw_video_id, Some(rejected)).await
}

async fn resolve_stream(
    raw_video_id: &str,
    rejected: Option<&ResolvedAudioStream>,
) -> Result<ResolvedAudioStream, String> {
    let video_id = clean_video_id(raw_video_id);
    if video_id.len() < 8 {
        return Err("Invalid videoId".to_string());
    }

    let slot = stream_slot(&video_id);
    let mut cached = slot.lock().await;
    if let Some(stream) = cached.as_ref() {
        let rejected_url = rejected
            .is_some_and(|bad| bad.direct_url == stream.direct_url && bad.source == stream.source);
        if stream.expires_at > now_secs() && !rejected_url {
            eprintln!(
                "[resolve] track={video_id} source={} mime={} codec=mp4a.40.2 duration={:?} cached=true",
                stream.source, stream.mime_type, stream.duration_seconds
            );
            return Ok(stream.clone());
        }
    }
    *cached = None;

    // When the media server rejects an InnerTube URL, switch extractors
    // instead of repeatedly returning the same unusable signature.
    let inner_rejected = rejected.is_some_and(|bad| bad.source == "innertube");
    let inner = if inner_rejected {
        None
    } else {
        try_innertube_visionos(&video_id, false).await
    };
    let stream = match inner {
        Some(stream) => stream,
        None => match try_ytdlp_fallback(&video_id).await {
            Ok(stream) => stream,
            Err(error) => {
                // A fresh native session can still recover if yt-dlp is unavailable.
                if let Some(stream) = try_innertube_visionos(&video_id, true).await {
                    stream
                } else {
                    eprintln!("[resolve] track={video_id} failed: {error}");
                    return Err(format!("Could not resolve AAC for {video_id}: {error}"));
                }
            }
        },
    };
    eprintln!(
        "[resolve] track={video_id} source={} mime={} codec=mp4a.40.2 duration={:?}",
        stream.source, stream.mime_type, stream.duration_seconds
    );
    *cached = Some(stream.clone());
    Ok(stream)
}

pub fn spawn_prefetch_streams(video_ids: Vec<String>) {
    for raw in video_ids.into_iter().take(5) {
        let vid = clean_video_id(&raw);
        if vid.len() < 8 {
            continue;
        }
        let slot = stream_slot(&vid);
        // An active fetch owns the lock. Leave prefetch capacity for other tracks.
        match slot.try_lock() {
            Ok(cached) if cached.as_ref().is_some_and(|s| s.expires_at > now_secs()) => continue,
            Err(_) => continue,
            _ => {}
        }
        tauri::async_runtime::spawn(async move {
            let _permit = prefetch_sem().acquire().await;
            let _ = resolve_youtube_stream(&vid).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_discovery_covers_winget_scoop_and_local_installs() {
        let root = std::env::temp_dir().join(format!("limy-discovery-{}", uuid::Uuid::new_v4()));
        let local = root.join("Local AppData");
        let profile = root.join("User Profile");
        let scoop = root.join("Custom Scoop");
        let package = local.join("Microsoft/WinGet/Packages/yt-dlp.yt-dlp_TestSource");
        std::fs::create_dir_all(&package).unwrap();
        let unrelated = local.join("Microsoft/WinGet/Packages/Other.Package_TestSource");
        std::fs::create_dir_all(&unrelated).unwrap();

        let candidates = windows_ytdlp_candidates(Some(&local), Some(&profile), Some(&scoop));
        for expected in [
            local.join("Microsoft/WinGet/Links/yt-dlp.exe"),
            local.join("Programs/yt-dlp/yt-dlp.exe"),
            package.join("yt-dlp.exe"),
            scoop.join("shims/yt-dlp.exe"),
            profile.join("scoop/shims/yt-dlp.exe"),
        ] {
            assert!(candidates.contains(&expected), "missing {expected:?}");
        }
        assert!(!candidates.contains(&unrelated.join("yt-dlp.exe")));
        assert!(windows_ytdlp_candidates(None, None, None).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn bundled_binary_lookup_skips_missing_files_and_directories() {
        let root = std::env::temp_dir().join(format!("limy-binary-{}", uuid::Uuid::new_v4()));
        let candidates = bundled_ytdlp_candidates(&root, "yt-dlp.exe");
        std::fs::create_dir_all(&candidates[0]).unwrap();
        std::fs::create_dir_all(candidates[2].parent().unwrap()).unwrap();
        std::fs::write(&candidates[2], []).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(first_executable(candidates.clone()).is_none());
            std::fs::set_permissions(&candidates[2], std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        assert_eq!(
            first_executable(candidates.clone()),
            Some(candidates[2].clone())
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn durations_scan_every_run_and_accessibility_without_accepting_bad_timestamps() {
        for (value, expected) in [
            (json!({"lengthSeconds": "209"}), 209),
            (json!({"lengthSeconds": 258}), 258),
            (
                json!({"lengthText": {"runs": [{"text": "Duration"}, {"text": "4:40"}]}}),
                280,
            ),
            (
                json!({"fixedColumns": [{"musicResponsiveListItemFixedColumnRenderer": {"text": {"runs": [{"text": "•"}, {"text": "3:29"}]}}}]}),
                209,
            ),
            (
                json!({"flexColumns": [{"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Title"}, {"text": "4:18"}]}}}]}),
                258,
            ),
            (
                json!({"accessibility": {"accessibilityData": {"label": "Play Song, 4 minutes, 40 seconds"}}}),
                280,
            ),
            (
                json!({"title": {"accessibility": {"accessibilityData": {"label": "Song, 1 hour, 2 minutes, 3 seconds"}}}}),
                3723,
            ),
            (
                json!({"accessibility": {"accessibilityData": {"label": "Song (3:29)"}}}),
                209,
            ),
        ] {
            assert_eq!(renderer_duration(&value), Some(expected), "{value}");
        }
        for value in [
            "0:00", "3:99", "1:60:00", "2026", "LIVE", "3:2", "-1:20", "123:12",
        ] {
            assert_eq!(parse_duration_str(value), None, "{value}");
        }
    }

    #[test]
    fn two_row_song_and_video_renderers_keep_their_duration_fields() {
        let mut two_row = json!({
            "navigationEndpoint": {"watchEndpoint": {"videoId": "abcdefghijk"}},
            "title": {"runs": [{"text": "Song"}]},
            "subtitle": {"runs": [{"text": "Artist"}, {"text": "•"}, {"text": "4:40"}]}
        });
        assert_eq!(
            parse_music_track(&two_row, None, None, None)
                .unwrap()
                .duration,
            280
        );
        two_row["subtitle"] = json!({"runs": [{"text": "Artist"}]});
        assert_eq!(
            parse_music_track(&two_row, None, None, None)
                .unwrap()
                .duration,
            0
        );
        two_row["navigationEndpoint"] = json!({"browseEndpoint": {"browseId": "MPREb_album"}});
        assert!(parse_music_track(&two_row, None, None, None).is_none());
        let video = json!({"videoId": "abcdefghijk", "title": {"simpleText": "Song"}, "lengthSeconds": 209});
        assert_eq!(parse_youtube_video_track(&video).unwrap().duration, 209);
    }

    #[test]
    fn radio_metadata_reads_both_duration_shapes_and_keeps_unknown_duration() {
        let mut item = json!({
            "videoId": "abcdefghijk",
            "title": {"runs": [{"text": "Radio Song"}]},
            "lengthText": {"runs": [{"text": "5:32"}]}
        });
        assert_eq!(parse_panel_video_track(&item).unwrap().duration, 332);

        item["lengthText"] = json!({"simpleText": "1:02:03"});
        assert_eq!(parse_panel_video_track(&item).unwrap().duration, 3723);

        // Some panel renderers expose both shapes, with an unusable runs value.
        item["lengthText"] = json!({"runs": [{"text": "LIVE"}], "simpleText": "2:05"});
        assert_eq!(parse_panel_video_track(&item).unwrap().duration, 125);

        for unknown in [
            Value::Null,
            json!({"runs": [{"text": "LIVE"}]}),
            json!({"simpleText": ""}),
        ] {
            item["lengthText"] = unknown;
            let duration = parse_panel_video_track(&item).unwrap().duration;
            assert_eq!(duration, 0);
            assert!(validate_audio_duration(Some(332.0), Some(duration as f64)).is_ok());
        }
    }

    #[test]
    fn song_metadata_reads_all_columns_and_keeps_unknown_duration() {
        let column = |runs: Value| json!({"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":runs}}});
        let mut item = json!({
            "playlistItemData": {"videoId": "abcdefghijk"},
            "flexColumns": [
                column(json!([{"text":"Song Title"}])),
                column(json!([{"text":"Artist", "navigationEndpoint":{"browseEndpoint":{"browseId":"UCxyz"}}}])),
                column(json!([{"text":"Album", "navigationEndpoint":{"browseEndpoint":{"browseId":"MPREbxyz"}}}])),
                column(json!([{"text":"3:12"}]))
            ]
        });
        let track = parse_responsive_track(&item, None, None, None).unwrap();
        assert_eq!(
            (track.artist.as_str(), track.album.as_str(), track.duration),
            ("Artist", "Album", 192)
        );
        item["flexColumns"].as_array_mut().unwrap().pop();
        assert_eq!(
            parse_responsive_track(&item, None, None, None)
                .unwrap()
                .duration,
            0
        );
    }

    #[test]
    fn innertube_prefers_direct_aac_and_rejects_conflicting_metadata() {
        let formats = [
            json!({"itag": 141, "mimeType": "audio/webm; codecs=\"opus\"", "url": "https://cdn/webm"}),
            json!({"itag": 141, "mimeType": "audio/mp4; codecs=\"opus\"", "url": "https://cdn/opus"}),
            json!({"itag": 141, "mimeType": "audio/mp4; codecs=\"flac\"", "url": "https://cdn/flac"}),
            json!({"itag": 141, "mimeType": "audio/mp4", "signatureCipher": "cipher"}),
            json!({"itag": 139, "mimeType": "audio/mp4; codecs=\"mp4a.40.5\"", "url": "https://cdn/low"}),
            json!({"itag": 140, "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "url": "https://cdn/aac"}),
        ];
        assert!(pick_best_m4a_format(&formats[..5]).is_none());
        assert_eq!(
            pick_best_m4a_format(&formats).unwrap()["url"],
            "https://cdn/aac"
        );

        let mut standard = formats[5].clone();
        standard["audioSampleRate"] = json!("44100");
        standard["audioChannels"] = json!(2);
        let mut high_bitrate = standard.clone();
        high_bitrate["itag"] = json!(141);
        high_bitrate["bitrate"] = json!(256000);
        let alternatives = [high_bitrate, standard.clone()];
        assert_eq!(pick_best_m4a_format(&alternatives).unwrap()["itag"], 140);
        for (key, incompatible) in [
            ("audioSampleRate", json!("22050")),
            ("audioChannels", json!(1)),
            ("mimeType", json!("audio/mp4; codecs=\"mp4a.40.29\"")),
        ] {
            let mut other = standard.clone();
            other[key] = incompatible;
            assert!(pick_best_m4a_format(&[other]).is_none());
        }
    }

    #[test]
    fn ytdlp_requires_direct_aac_and_retains_extractor_headers_and_size() {
        // Opaque URLs have no MIME hint. The selected format is authoritative.
        let metadata = json!({
            "url": "https://cdn/object", "ext": "m4a", "acodec": "mp4a.40.2",
            "vcodec": "none", "protocol": "https", "filesize": 1234,
            "duration": 237.8, "asr": 44100, "audio_channels": 2,
            "http_headers": { "User-Agent": "extractor-agent", "Referer": "https://www.youtube.com/" }
        });
        let stream = ytdlp_audio(serde_json::from_value(metadata.clone()).unwrap()).unwrap();
        assert_eq!(stream.mime_type, "audio/mp4");
        assert_eq!(stream.request_headers[USER_AGENT], "extractor-agent");
        assert_eq!(stream.content_length, Some(1234));
        assert_eq!(stream.duration_seconds, Some(237.8));

        for (key, incompatible) in [
            ("acodec", "opus"),
            ("acodec", "mp4a.40.5"),
            ("acodec", "mp4a.40.29"),
            ("acodec", "aac"),
            ("ext", "webm"),
            ("protocol", "m3u8_native"),
            ("vcodec", "avc1"),
        ] {
            let mut other = metadata.clone();
            other[key] = json!(incompatible);
            assert!(ytdlp_audio(serde_json::from_value(other).unwrap()).is_none());
        }
        for (key, incompatible) in [("asr", 22050), ("audio_channels", 1)] {
            let mut other = metadata.clone();
            other[key] = json!(incompatible);
            assert!(ytdlp_audio(serde_json::from_value(other).unwrap()).is_none());
        }
    }

    #[test]
    fn duration_validation_rejects_extended_looped_and_half_rate_streams() {
        assert!(validate_audio_duration(Some(237.8), Some(237.0)).is_ok());
        assert!(validate_audio_duration(Some(242.0), Some(237.0)).is_ok());
        assert!(validate_audio_duration(Some(475.0), Some(237.0)).is_err());
        assert!(validate_audio_duration(Some(120.0), Some(237.0)).is_err());
        assert!(validate_audio_duration(None, Some(237.0)).is_ok());
        assert!(validate_audio_duration(Some(237.0), None).is_ok());
        assert!(validate_audio_duration(Some(237.0), Some(0.0)).is_ok());
    }

    #[tokio::test]
    #[ignore = "requires YouTube Music network access; optional LIMY_AUDIO_PROBE_FILE saves AAC for native media inspection"]
    async fn live_just_a_lil_bit_matches_official_metadata() {
        let tracks = search_ytmusic_songs("50 Cent Just A Lil Bit")
            .await
            .unwrap();
        for track in tracks.iter().take(8) {
            eprintln!(
                "[test] search title={} artist={} track={} duration={}",
                track.title, track.artist, track.video_id, track.duration
            );
        }
        let track = tracks
            .iter()
            .find(|track| {
                track.title.eq_ignore_ascii_case("Just A Lil Bit")
                    && track.artist == "50 Cent"
                    && (235..=240).contains(&track.duration)
            })
            .expect("official 50 Cent album audio in YouTube Music song results");
        let stream = resolve_youtube_stream(&track.video_id).await.unwrap();
        validate_stream_duration(&stream, Some(track.duration as f64)).unwrap();
        assert_eq!(stream.mime_type, "audio/mp4");
        assert!(stream
            .duration_seconds
            .is_some_and(|duration| (235.0..=240.0).contains(&duration)));
        if let Some(path) = std::env::var_os("LIMY_AUDIO_PROBE_FILE") {
            let response = shared_http_client()
                .get(&stream.direct_url)
                .headers(stream.request_headers)
                .timeout(Duration::from_secs(60))
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            let bytes = response.bytes().await.unwrap();
            assert_eq!(Some(bytes.len() as u64), stream.content_length);
            std::fs::write(path, &bytes).unwrap();
            eprintln!("[test] saved complete AAC file bytes={}", bytes.len());
        }
    }
}
