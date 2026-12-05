mod providers;

use crate::innertube::{search_ytmusic_songs, YtmTrack};
use futures_util::{stream, StreamExt};
use serde::Serialize;
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;

#[derive(Debug, Clone)]
struct Song {
    title: String,
    artist: String,
    seconds: u64,
}

impl Song {
    fn new(title: &str, artist: &str, millis: u64) -> Option<Self> {
        let (title, artist) = (title.trim(), artist.trim());
        if title.is_empty() || artist.is_empty() {
            return None;
        }
        Some(Self {
            title: title.into(),
            artist: artist.into(),
            seconds: millis / 1000,
        })
    }
}

struct SourcePlaylist {
    title: String,
    artwork: Option<String>,
    songs: Vec<Song>,
    total: usize,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Playlist {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    artwork: Option<String>,
    tracks: Vec<YtmTrack>,
    pinned: bool,
    created_at: u64,
}

#[derive(Serialize)]
pub(crate) struct ImportResult {
    playlist: Playlist,
    skipped: usize,
    warnings: Vec<String>,
}

#[derive(Serialize, Clone)]
pub(crate) struct Progress {
    completed: usize,
    total: usize,
}

fn words(value: &str) -> HashSet<String> {
    value
        .to_lowercase()
        .split(|letter: char| !letter.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(String::from)
        .collect()
}

fn primary_title(value: &str) -> HashSet<String> {
    let lower = value.to_lowercase();
    let end = [" (feat.", " (ft.", " [feat.", " feat.", " ft."]
        .iter()
        .filter_map(|marker| lower.find(marker))
        .min()
        .unwrap_or(lower.len());
    words(&lower[..end])
}

fn best_match(source: &Song, candidates: Vec<YtmTrack>) -> Option<YtmTrack> {
    let title = primary_title(&source.title);
    let artist = words(&source.artist);
    let mut best = None;
    let mut best_score = 0.0;
    for track in candidates {
        if track.video_id.len() != 11
            || !track
                .video_id
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_')
        {
            continue;
        }
        let other_title = primary_title(&track.title);
        let other_artist = words(&track.artist);
        let title_similarity = title.intersection(&other_title).count() as f64
            / title.union(&other_title).count().max(1) as f64;
        let artist_overlap = artist.intersection(&other_artist).count() as f64;
        let artist_similarity = artist_overlap / artist.len().min(other_artist.len()).max(1) as f64;
        let artist_precision = artist_overlap / other_artist.len().max(1) as f64;
        let versions = [
            "live",
            "remix",
            "karaoke",
            "cover",
            "slowed",
            "sped",
            "acoustic",
            "instrumental",
        ];
        if title_similarity < 0.63
            || artist_similarity < 0.58
            || artist_precision < 0.45
            || versions
                .iter()
                .any(|version| title.contains(*version) != other_title.contains(*version))
        {
            continue;
        }
        let duration_score = if source.seconds > 0 && track.duration > 0 {
            let delta = source.seconds.abs_diff(track.duration);
            if delta > (source.seconds / 6).max(25) {
                continue;
            }
            1.0 / (1.0 + delta as f64 / 8.0)
        } else {
            0.5
        };
        let score = 0.58 * title_similarity + 0.30 * artist_similarity + 0.12 * duration_score;
        if score > best_score {
            best_score = score;
            best = Some(track);
        }
    }
    best
}

async fn match_song(song: Song) -> Result<Option<YtmTrack>, String> {
    let candidates = search_ytmusic_songs(&format!("{} {}", song.artist, song.title)).await?;
    Ok(best_match(&song, candidates))
}

#[tauri::command]
pub(crate) async fn import_playlist(
    state: tauri::State<'_, crate::AppDbState>,
    url: String,
    on_progress: Channel<Progress>,
) -> Result<ImportResult, String> {
    let source = providers::extract(&url).await?;
    let mut result = import_with(source, match_song, |progress| {
        on_progress.send(progress).map_err(|e| e.to_string())
    })
    .await?;
    crate::track_metadata::enrich_tracks(&state.db_path, &mut result.playlist.tracks).await;
    Ok(result)
}

async fn import_with<F, Fut>(
    source: SourcePlaylist,
    lookup: F,
    progress: impl Fn(Progress) -> Result<(), String>,
) -> Result<ImportResult, String>
where
    F: Fn(Song) -> Fut,
    Fut: std::future::Future<Output = Result<Option<YtmTrack>, String>>,
{
    let SourcePlaylist {
        title,
        artwork,
        songs,
        total,
        mut warnings,
    } = source;
    let total = total.max(songs.len());
    if songs.is_empty() {
        return Err(
            "The provider returned no public songs with title and artist information.".into(),
        );
    }
    progress(Progress {
        completed: 0,
        total,
    })?;
    let mut completed = total - songs.len();
    if completed > 0 {
        warnings.push(format!(
            "The provider did not expose metadata for {completed} of {total} tracks."
        ));
        progress(Progress { completed, total })?;
    }
    let mut ordered = vec![None; songs.len()];
    let mut results = stream::iter(songs.into_iter().enumerate())
        .map(|(index, song)| {
            let result = lookup(song);
            async move { (index, result.await) }
        })
        .buffer_unordered(4);
    let mut lookup_errors = 0;
    let mut no_match = 0;
    let mut first_error = None;
    while let Some((index, result)) = results.next().await {
        match result {
            Ok(Some(track)) => ordered[index] = Some(track),
            Ok(None) => no_match += 1,
            Err(error) => {
                lookup_errors += 1;
                first_error.get_or_insert(error);
            }
        }
        completed += 1;
        progress(Progress { completed, total })?;
    }
    let tracks: Vec<_> = ordered.into_iter().flatten().collect();
    if tracks.is_empty() {
        return Err(match first_error {
            Some(reason) => format!("No tracks could be imported. YouTube Music search failed for {lookup_errors} tracks: {reason}"),
            None => "No matching songs were available on YouTube Music.".into(),
        });
    }
    if no_match > 0 {
        warnings.push(format!(
            "No confident YouTube Music match for {no_match} tracks."
        ));
    }
    if lookup_errors > 0 {
        warnings.push(format!(
            "YouTube Music could not search {lookup_errors} tracks. Try again later."
        ));
    }
    Ok(ImportResult {
        skipped: total - tracks.len(),
        warnings,
        playlist: Playlist {
            id: format!("pl-{}", uuid::Uuid::new_v4()),
            title,
            artwork,
            tracks,
            pinned: true,
            created_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        },
    })
}

#[cfg(test)]
mod tests;
