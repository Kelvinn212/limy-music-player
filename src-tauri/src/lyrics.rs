use crate::innertube::{clean_video_id, shared_http_client};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LYRICS_UA: &str = "LimyDesktop/2.0 (https://github.com/limy-music)";
const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WEB_REMIX_VERSION: &str = "1.20261125.01.00";

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RawLyricsResponse {
    #[serde(rename = "trackId")]
    pub track_id: String,
    #[serde(rename = "sourceName")]
    pub source_name: String,
    #[serde(rename = "syncedLrc")]
    pub synced_lrc: Option<String>,
    #[serde(rename = "plainLyrics")]
    pub plain_lyrics: Option<String>,
    pub instrumental: bool,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Strips noise tags like `(Official Audio)`, `(Official Video)`, `(Lyrics)`, `(Slowed)`,
/// `(Sped Up)`, `[Explicit]`, extra brackets, and extracts the primary artist cleanly.
pub fn clean_track_and_artist(raw_title: &str, raw_artist: &str) -> (String, String) {
    let mut title = raw_title.to_string();

    // Strip parenthetical and bracketed metadata noise
    for (open_ch, close_ch) in [('(', ')'), ('[', ']')] {
        loop {
            if let Some(start) = title.find(open_ch) {
                if let Some(rel_end) = title[start..].find(close_ch) {
                    let end = start + rel_end;
                    let inner = title[start + 1..end].to_ascii_lowercase();
                    let is_noise = inner.contains("official")
                        || inner.contains("audio")
                        || inner.contains("video")
                        || inner.contains("lyric")
                        || inner.contains("visual")
                        || inner.contains("slowed")
                        || inner.contains("sped up")
                        || inner.contains("speed up")
                        || inner.contains("reverb")
                        || inner.contains("nightcore")
                        || inner.contains("explicit")
                        || inner.contains("clean")
                        || inner.contains("remaster")
                        || inner.contains("feat")
                        || inner.contains("ft.")
                        || inner.contains("with ")
                        || inner.contains("prod")
                        || inner == "hd"
                        || inner == "4k"
                        || inner == "hq";
                    if is_noise {
                        title = format!("{}{}", &title[..start], &title[end + 1..]);
                        continue;
                    }
                }
            }
            break;
        }
    }

    // Strip trailing " - Slowed", " - Official Audio", " - Lyrics", etc.
    if let Some(dash_idx) = title.find(" - ") {
        let tail = title[dash_idx + 3..].to_ascii_lowercase();
        if tail.contains("official")
            || tail.contains("slowed")
            || tail.contains("sped up")
            || tail.contains("reverb")
            || tail.contains("lyric")
            || tail.contains("audio")
            || tail.contains("remaster")
        {
            title = title[..dash_idx].to_string();
        }
    }

    // Strip inline "feat." / "ft." outside parentheses
    let lower_t = title.to_ascii_lowercase();
    for marker in [" feat.", " feat ", " ft.", " ft "] {
        if let Some(pos) = lower_t.find(marker) {
            title = title[..pos].to_string();
            break;
        }
    }

    let clean_title = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string();

    // Clean artist: strip "- Topic", "VEVO", and split featured artists cleanly
    let mut artist = raw_artist
        .replace(" - Topic", "")
        .replace("VEVO", "")
        .trim()
        .to_string();

    for sep in [
        " feat.",
        " ft.",
        " Featuring ",
        " featuring ",
        ",",
        " & ",
        " x ",
        " X ",
    ] {
        if let Some(idx) = artist.find(sep) {
            let first = artist[..idx].trim();
            if !first.is_empty() {
                artist = first.to_string();
                break;
            }
        }
    }

    let final_title = if clean_title.is_empty() {
        raw_title.trim().to_string()
    } else {
        clean_title
    };
    let final_artist = if artist.is_empty() {
        raw_artist.trim().to_string()
    } else {
        artist
    };

    (final_title, final_artist)
}

fn has_valid_lrc_timestamps(s: &str) -> bool {
    let mut count = 0usize;
    for line in s.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.contains(':') && trimmed.contains(']') {
            let inside = &trimmed[1..trimmed.find(']').unwrap_or(1)];
            if inside
                .chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
            {
                count += 1;
                if count >= 2 {
                    return true;
                }
            }
        }
    }
    false
}

/// 1. Primary Source: LRCLIB (`get` + `search` with ±4s duration priority)
async fn query_lrclib(
    clean_title: &str,
    clean_artist: &str,
    album: &str,
    duration_sec: u64,
) -> (Option<(String, &'static str)>, Option<String>, bool) {
    let mut best_plain: Option<String> = None;
    let mut is_instrumental = false;

    // 1a. Exact LRCLIB /api/get when duration > 0
    if duration_sec > 0 && !clean_title.is_empty() && !clean_artist.is_empty() {
        let mut get_url = format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}&duration={}",
            url_encode(clean_title),
            url_encode(clean_artist),
            duration_sec
        );
        if !album.is_empty() && album != "Single" {
            get_url.push_str(&format!("&album_name={}", url_encode(album)));
        }

        if let Ok(resp) = shared_http_client()
            .get(&get_url)
            .header("User-Agent", LYRICS_UA)
            .timeout(Duration::from_millis(3800))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(item) = resp.json::<Value>().await {
                    if item.get("instrumental").and_then(|b| b.as_bool()) == Some(true) {
                        is_instrumental = true;
                    }
                    if let Some(synced) = item.get("syncedLyrics").and_then(|v| v.as_str()) {
                        if has_valid_lrc_timestamps(synced) {
                            let plain = item
                                .get("plainLyrics")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            return (Some((synced.to_string(), "LRCLIB")), plain, is_instrumental);
                        }
                    }
                    if let Some(plain) = item.get("plainLyrics").and_then(|v| v.as_str()) {
                        if !plain.trim().is_empty() {
                            best_plain = Some(plain.to_string());
                        }
                    }
                }
            }
        }
    }

    // 1b. LRCLIB /api/search with ±4s duration priority
    let search_urls = [
        format!(
            "https://lrclib.net/api/search?track_name={}&artist_name={}",
            url_encode(clean_title),
            url_encode(clean_artist)
        ),
        format!(
            "https://lrclib.net/api/search?q={}",
            url_encode(&format!("{} {}", clean_artist, clean_title))
        ),
    ];

    for url in search_urls {
        let resp = match shared_http_client()
            .get(&url)
            .header("User-Agent", LYRICS_UA)
            .timeout(Duration::from_millis(4200))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => continue,
        };

        let list = match resp.json::<Value>().await {
            Ok(Value::Array(arr)) if !arr.is_empty() => arr,
            _ => continue,
        };

        let mut best_synced_within_4s: Option<(String, Option<String>, f64)> = None;
        let mut best_synced_any: Option<(String, Option<String>, f64)> = None;

        for item in &list {
            if item.get("instrumental").and_then(|b| b.as_bool()) == Some(true) {
                is_instrumental = true;
            }
            let item_dur = item
                .get("duration")
                .and_then(|d| d.as_f64())
                .unwrap_or(duration_sec as f64);
            let diff = if duration_sec > 0 {
                (item_dur - duration_sec as f64).abs()
            } else {
                0.0
            };

            let plain_opt = item
                .get("plainLyrics")
                .and_then(|p| p.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string());

            if best_plain.is_none() && plain_opt.is_some() {
                best_plain = plain_opt.clone();
            }

            if let Some(synced) = item.get("syncedLyrics").and_then(|s| s.as_str()) {
                if has_valid_lrc_timestamps(synced) {
                    if diff <= 4.5 {
                        if best_synced_within_4s
                            .as_ref()
                            .map(|(_, _, bdiff)| diff < *bdiff)
                            .unwrap_or(true)
                        {
                            best_synced_within_4s =
                                Some((synced.to_string(), plain_opt.clone(), diff));
                        }
                    }
                    if best_synced_any
                        .as_ref()
                        .map(|(_, _, bdiff)| diff < *bdiff)
                        .unwrap_or(true)
                    {
                        best_synced_any = Some((synced.to_string(), plain_opt, diff));
                    }
                }
            }
        }

        if let Some((synced, plain, _)) = best_synced_within_4s.or(best_synced_any) {
            return (Some((synced, "LRCLIB")), plain.or(best_plain), false);
        }
    }

    (None, best_plain, is_instrumental)
}

fn ms_to_lrc_tag(ms: u64, angle: bool) -> String {
    let mins = ms / 60_000;
    let secs = (ms % 60_000) / 1000;
    let millis = ms % 1000;
    if angle {
        format!("<{:02}:{:02}.{:03}>", mins, secs, millis)
    } else {
        format!("[{:02}:{:02}.{:03}]", mins, secs, millis)
    }
}

/// Converts NetEase YRC word-synced format `[startMs,durMs](wordStartMs,wordDurMs,0)word`
/// into Enhanced LRC `[mm:ss.xxx]<mm:ss.xxx>word`!
fn convert_netease_yrc_to_enhanced_lrc(yrc: &str) -> Option<String> {
    let mut out_lines = Vec::new();
    for line in yrc.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('[') {
            continue;
        }
        let close_bracket = match trimmed.find(']') {
            Some(i) => i,
            None => continue,
        };
        let meta = &trimmed[1..close_bracket];
        let line_start_ms: u64 = match meta.split(',').next().and_then(|s| s.parse().ok()) {
            Some(ms) => ms,
            None => continue,
        };

        let rest = &trimmed[close_bracket + 1..];
        let mut built = ms_to_lrc_tag(line_start_ms, false);
        let mut cursor = rest;
        let mut word_count = 0usize;

        while let Some(open_p) = cursor.find('(') {
            if let Some(rel_close) = cursor[open_p..].find(')') {
                let close_p = open_p + rel_close;
                let wmeta = &cursor[open_p + 1..close_p];
                let after = &cursor[close_p + 1..];
                let next_open = after.find('(').unwrap_or(after.len());
                let word_txt = &after[..next_open];

                if let Some(w_ms) = wmeta.split(',').next().and_then(|s| s.parse::<u64>().ok()) {
                    if !word_txt.trim().is_empty() {
                        built.push_str(&ms_to_lrc_tag(w_ms, true));
                        built.push_str(word_txt);
                        word_count += 1;
                    }
                }
                cursor = &after[next_open..];
            } else {
                break;
            }
        }

        if word_count > 0 {
            out_lines.push(built);
        }
    }

    if out_lines.len() >= 2 {
        Some(out_lines.join("\n"))
    } else {
        None
    }
}

/// 2. Secondary Source A: NetEase Cloud Music LRC / YRC (word-level & line-level timestamps)
async fn query_netease_lyrics(
    clean_title: &str,
    clean_artist: &str,
    duration_sec: u64,
) -> Option<(String, &'static str)> {
    let q = format!("{} {}", clean_title, clean_artist);
    let search_url = format!(
        "https://music.163.com/api/search/get?s={}&type=1&limit=6&offset=0",
        url_encode(&q)
    );

    let sresp = shared_http_client()
        .post(&search_url)
        .header("User-Agent", BROWSER_UA)
        .header("Referer", "https://music.163.com/")
        .timeout(Duration::from_millis(3800))
        .send()
        .await
        .ok()?;

    let sjson: Value = sresp.json().await.ok()?;
    let songs = sjson.pointer("/result/songs")?.as_array()?;
    if songs.is_empty() {
        return None;
    }

    let title_lower = clean_title.to_ascii_lowercase();
    let mut chosen_id: Option<u64> = None;
    let mut best_score = i64::MIN;

    for s in songs {
        let sid = match s.get("id").and_then(|v| v.as_u64()) {
            Some(id) => id,
            None => continue,
        };
        let sname = s
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let dur_ms = s.get("duration").and_then(|v| v.as_u64()).unwrap_or(0);
        let dur_s = dur_ms / 1000;

        let mut score: i64 = 0;
        if sname == title_lower {
            score += 50;
        } else if sname.contains(&title_lower) || title_lower.contains(&sname) {
            score += 25;
        }
        if duration_sec > 0 && dur_s > 0 {
            let diff = (dur_s as i64 - duration_sec as i64).abs();
            if diff <= 4 {
                score += 40;
            } else if diff <= 10 {
                score += 15;
            } else {
                score -= diff;
            }
        }

        if score > best_score {
            best_score = score;
            chosen_id = Some(sid);
        }
    }

    let song_id = chosen_id?;
    let lyric_url = format!(
        "https://music.163.com/api/song/lyric?id={}&lv=1&kv=1&yv=1",
        song_id
    );
    let lresp = shared_http_client()
        .get(&lyric_url)
        .header("User-Agent", BROWSER_UA)
        .header("Referer", "https://music.163.com/")
        .timeout(Duration::from_millis(3800))
        .send()
        .await
        .ok()?;

    let ljson: Value = lresp.json().await.ok()?;

    // Prefer word-level YRC if available!
    if let Some(yrc_str) = ljson.pointer("/yrc/lyric").and_then(|v| v.as_str()) {
        if let Some(enhanced) = convert_netease_yrc_to_enhanced_lrc(yrc_str) {
            return Some((enhanced, "NetEase Word-Sync"));
        }
    }

    if let Some(lrc_str) = ljson.pointer("/lrc/lyric").and_then(|v| v.as_str()) {
        if has_valid_lrc_timestamps(lrc_str) {
            return Some((lrc_str.to_string(), "NetEase LRC"));
        }
    }

    None
}

fn find_json_key_values<'a>(val: &'a Value, target_key: &str, out: &mut Vec<&'a Value>) {
    match val {
        Value::Object(map) => {
            if let Some(found) = map.get(target_key) {
                out.push(found);
            }
            for v in map.values() {
                find_json_key_values(v, target_key, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                find_json_key_values(item, target_key, out);
            }
        }
        _ => {}
    }
}

/// 3. Secondary Source B: YouTube Music InnerTube Lyrics Tab (`timedLyricsData` + plain fallback)
async fn query_ytmusic_lyrics(video_id: &str) -> (Option<(String, &'static str)>, Option<String>) {
    let vid = clean_video_id(video_id);
    if vid.len() < 8 {
        return (None, None);
    }

    let next_body = json!({
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": WEB_REMIX_VERSION,
                "hl": "en",
                "gl": "US"
            }
        },
        "videoId": vid
    });

    let next_resp = match shared_http_client()
        .post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false")
        .header("Content-Type", "application/json")
        .header("User-Agent", BROWSER_UA)
        .header("Origin", "https://music.youtube.com")
        .timeout(Duration::from_millis(3800))
        .json(&next_body)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return (None, None),
    };

    let next_json: Value = match next_resp.json().await {
        Ok(v) => v,
        Err(_) => return (None, None),
    };

    let mut browse_ids = Vec::new();
    find_json_key_values(&next_json, "browseId", &mut browse_ids);
    let lyrics_browse_id = browse_ids
        .iter()
        .filter_map(|v| v.as_str())
        .find(|s| s.starts_with("MPLYt"))
        .map(|s| s.to_string());

    let browse_id = match lyrics_browse_id {
        Some(b) => b,
        None => return (None, None),
    };

    let browse_body = json!({
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": WEB_REMIX_VERSION,
                "hl": "en",
                "gl": "US"
            }
        },
        "browseId": browse_id
    });

    let bresp = match shared_http_client()
        .post("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false")
        .header("Content-Type", "application/json")
        .header("User-Agent", BROWSER_UA)
        .header("Origin", "https://music.youtube.com")
        .timeout(Duration::from_millis(3800))
        .json(&browse_body)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return (None, None),
    };

    let bjson: Value = match bresp.json().await {
        Ok(v) => v,
        Err(_) => return (None, None),
    };

    // Check timedLyricsData first
    let mut timed_arrays = Vec::new();
    find_json_key_values(&bjson, "timedLyricsData", &mut timed_arrays);
    for arr_val in timed_arrays {
        if let Some(arr) = arr_val.as_array() {
            let mut lrc_lines = Vec::new();
            for entry in arr {
                let text = entry
                    .get("lyricLine")
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .trim();
                let start_ms = entry
                    .pointer("/cueRange/startTimeMilliseconds")
                    .and_then(|s| {
                        s.as_str()
                            .and_then(|x| x.parse::<u64>().ok())
                            .or_else(|| s.as_u64())
                    });
                if let Some(ms) = start_ms {
                    lrc_lines.push(format!("{}{}", ms_to_lrc_tag(ms, false), text));
                }
            }
            if lrc_lines.len() >= 2 {
                return (Some((lrc_lines.join("\n"), "YouTube Music")), None);
            }
        }
    }

    // Plain lyrics fallback from musicDescriptionShelfRenderer
    let mut desc_shelves = Vec::new();
    find_json_key_values(&bjson, "musicDescriptionShelfRenderer", &mut desc_shelves);
    for shelf in desc_shelves {
        if let Some(runs) = shelf
            .pointer("/description/runs")
            .and_then(|r| r.as_array())
        {
            let plain: String = runs
                .iter()
                .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
                .collect();
            if plain.trim().len() > 20 {
                return (None, Some(plain.trim().to_string()));
            }
        }
    }

    (None, None)
}

/// Multi-Source Free Synced Lyrics Resolver with Local SQLite Persistence
pub async fn resolve_lyrics_multi_source(
    db_path: &PathBuf,
    track_id: &str,
    video_id: &str,
    title: &str,
    artist: &str,
    album: &str,
    duration_sec: u64,
) -> Result<RawLyricsResponse, String> {
    // 1. Check local SQLite cache first for instantaneous <1ms reopen
    if let Ok(conn) = Connection::open(db_path) {
        if let Ok(mut stmt) =
            conn.prepare("SELECT payload_json FROM lyrics_cache WHERE track_id = ?1")
        {
            if let Ok(mut rows) = stmt.query(params![track_id]) {
                if let Ok(Some(row)) = rows.next() {
                    if let Ok(json_str) = row.get::<_, String>(0) {
                        if let Ok(cached) = serde_json::from_str::<RawLyricsResponse>(&json_str) {
                            if cached.synced_lrc.is_some()
                                || cached.plain_lyrics.is_some()
                                || cached.instrumental
                            {
                                return Ok(cached);
                            }
                        }
                    }
                }
            }
        }
    }

    let (clean_title, clean_artist) = clean_track_and_artist(title, artist);

    // 2. Primary: LRCLIB (`get` + `search` within ±4s)
    let (lrc_primary, mut best_plain, is_instrumental) =
        query_lrclib(&clean_title, &clean_artist, album, duration_sec).await;

    if let Some((synced_lrc, source_name)) = lrc_primary {
        let payload = RawLyricsResponse {
            track_id: track_id.to_string(),
            source_name: source_name.to_string(),
            synced_lrc: Some(synced_lrc),
            plain_lyrics: best_plain,
            instrumental: false,
        };
        save_lyrics_to_sqlite(db_path, track_id, &payload);
        return Ok(payload);
    }

    // 3. Secondary: Race NetEase LRC/YRC and YouTube Music Timed Lyrics concurrently!
    let (netease_opt, (ytm_synced_opt, ytm_plain_opt)) = tokio::join!(
        query_netease_lyrics(&clean_title, &clean_artist, duration_sec),
        query_ytmusic_lyrics(video_id)
    );

    if best_plain.is_none() {
        best_plain = ytm_plain_opt;
    }

    if let Some((synced_lrc, source_name)) = netease_opt.or(ytm_synced_opt) {
        let payload = RawLyricsResponse {
            track_id: track_id.to_string(),
            source_name: source_name.to_string(),
            synced_lrc: Some(synced_lrc),
            plain_lyrics: best_plain,
            instrumental: false,
        };
        save_lyrics_to_sqlite(db_path, track_id, &payload);
        return Ok(payload);
    }

    // 4. Plain / Unsynced fallback (or Instrumental)
    let payload = RawLyricsResponse {
        track_id: track_id.to_string(),
        source_name: if best_plain.is_some() {
            "Unsynced lyrics".to_string()
        } else {
            "LRCLIB".to_string()
        },
        synced_lrc: None,
        plain_lyrics: best_plain,
        instrumental: is_instrumental,
    };

    if payload.plain_lyrics.is_some() || payload.instrumental {
        save_lyrics_to_sqlite(db_path, track_id, &payload);
    }

    Ok(payload)
}

fn save_lyrics_to_sqlite(db_path: &PathBuf, track_id: &str, payload: &RawLyricsResponse) {
    if let Ok(serialized) = serde_json::to_string(payload) {
        if let Ok(conn) = Connection::open(db_path) {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO lyrics_cache (track_id, payload_json, updated_at)
                 VALUES (?1, ?2, ?3)",
                params![track_id, serialized, now_secs()],
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_title_tags_and_splits_featured_artists() {
        let (t1, a1) = clean_track_and_artist(
            "goosebumps (Official Video) [Explicit] (Slowed + Reverb)",
            "Travis Scott feat. Kendrick Lamar - Topic",
        );
        assert_eq!(t1, "goosebumps");
        assert_eq!(a1, "Travis Scott");

        let (t2, a2) =
            clean_track_and_artist("Blinding Lights - Sped Up", "The Weeknd, Ariana Grande");
        assert_eq!(t2, "Blinding Lights");
        assert_eq!(a2, "The Weeknd");
    }

    #[test]
    fn converts_netease_yrc_into_enhanced_word_lrc() {
        let sample_yrc = "[12000,3200](12000,500,0)I (12500,700,0)feel (13200,800,0)it\n[15500,2800](15500,600,0)coming (16100,900,0)now";
        let out = convert_netease_yrc_to_enhanced_lrc(sample_yrc).expect("valid yrc");
        assert!(out.contains("[00:12.000]<00:12.000>I <00:12.500>feel <00:13.200>it"));
        assert!(out.contains("[00:15.500]<00:15.500>coming <00:16.100>now"));
    }
}
