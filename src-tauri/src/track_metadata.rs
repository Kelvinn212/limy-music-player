use crate::innertube::{clean_video_id, fetch_track_duration, YtmTrack};
use futures_util::{stream, StreamExt};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;

const MAX_CONCURRENT: usize = 6;

fn connection(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(3))
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn cache_values(path: &Path, values: &HashMap<String, u64>) -> Result<(), String> {
    let mut conn = connection(path)?;
    let transaction = conn.transaction().map_err(|e| e.to_string())?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    for (id, seconds) in values {
        if *seconds > 0 {
            transaction.execute(
                "INSERT INTO track_metadata (video_id, duration_seconds, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(video_id) DO UPDATE SET duration_seconds = excluded.duration_seconds, updated_at = excluded.updated_at",
                params![id, seconds, now],
            ).map_err(|e| e.to_string())?;
        }
    }
    transaction.commit().map_err(|e| e.to_string())
}

fn cached_values(path: &Path, ids: &[String]) -> Result<HashMap<String, u64>, String> {
    let conn = connection(path)?;
    let mut statement = conn.prepare(
        "SELECT duration_seconds FROM track_metadata WHERE video_id = ?1 AND duration_seconds > 0",
    ).map_err(|e| e.to_string())?;
    let mut values = HashMap::new();
    for id in ids {
        if let Some(seconds) = statement
            .query_row([id], |row| row.get::<_, u64>(0))
            .optional()
            .map_err(|e| e.to_string())?
        {
            values.insert(id.clone(), seconds);
        }
    }
    Ok(values)
}

/// The shared semaphore also bounds simultaneous Home/Search/import requests.
async fn resolve_metadata(id: String) -> Result<u64, String> {
    static PERMITS: OnceLock<Semaphore> = OnceLock::new();
    let _permit = PERMITS
        .get_or_init(|| Semaphore::new(MAX_CONCURRENT))
        .acquire()
        .await
        .map_err(|e| e.to_string())?;
    fetch_track_duration(&id).await
}

pub(crate) async fn resolve_durations(path: &Path, ids: Vec<String>) -> HashMap<String, u64> {
    resolve_with(path, ids, resolve_metadata).await
}

async fn resolve_with<F, Fut>(path: &Path, ids: Vec<String>, fetch: F) -> HashMap<String, u64>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<u64, String>>,
{
    let mut seen = HashSet::new();
    let ids: Vec<_> = ids
        .into_iter()
        .map(|id| clean_video_id(&id))
        .filter(|id| id.len() == 11 && seen.insert(id.clone()))
        .collect();
    let mut values = cached_values(path, &ids).unwrap_or_else(|error| {
        eprintln!("[duration] cache read: {error}");
        HashMap::new()
    });
    let missing: Vec<_> = ids
        .into_iter()
        .filter(|id| !values.contains_key(id))
        .collect();
    let fetched: HashMap<_, _> = stream::iter(missing)
        .map(|id| {
            let request = fetch(id.clone());
            async move {
                match request.await {
                    Ok(seconds) if seconds > 0 => Some((id, seconds)),
                    Ok(_) => None,
                    Err(error) => {
                        eprintln!("[duration] track={id} unavailable: {error}");
                        None
                    }
                }
            }
        })
        .buffer_unordered(MAX_CONCURRENT)
        .filter_map(|value| async move { value })
        .collect()
        .await;
    if !fetched.is_empty() {
        if let Err(error) = cache_values(path, &fetched) {
            eprintln!("[duration] cache write: {error}");
        }
    }
    values.extend(fetched);
    values
}

pub(crate) async fn enrich_tracks(path: &Path, tracks: &mut [YtmTrack]) {
    let known: HashMap<_, _> = tracks
        .iter()
        .filter(|track| track.duration > 0)
        .map(|track| (track.video_id.clone(), track.duration))
        .collect();
    if !known.is_empty() {
        if let Err(error) = cache_values(path, &known) {
            eprintln!("[duration] cache write: {error}");
        }
    }
    let ids = tracks
        .iter()
        .filter(|track| track.duration == 0)
        .map(|track| track.video_id.clone())
        .collect();
    let values = resolve_durations(path, ids).await;
    for track in tracks {
        if track.duration == 0 {
            if let Some(seconds) = values.get(&track.video_id) {
                track.duration = *seconds;
            }
        }
    }
}

/// Metadata from the playing media fills a gap, but never overwrites a known
/// canonical duration (container padding can add a fraction of a second).
pub(crate) fn record_duration(path: &Path, id: &str, seconds: f64) -> Result<u64, String> {
    let id = clean_video_id(id);
    if id.len() != 11 || !seconds.is_finite() || seconds < 1.0 || seconds > i64::MAX as f64 {
        return Err("Invalid track duration".to_string());
    }
    let conn = connection(path)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    conn.execute(
        "INSERT INTO track_metadata (video_id, duration_seconds, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(video_id) DO NOTHING",
        params![id, seconds.floor() as u64, now],
    )
    .map_err(|e| e.to_string())?;
    conn.query_row(
        "SELECT duration_seconds FROM track_metadata WHERE video_id = ?1",
        [id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    fn database() -> (std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!("limy-duration-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let (_, path) = crate::init_sqlite(&root).unwrap();
        (root, path)
    }

    #[tokio::test]
    async fn batch_deduplicates_reads_cache_and_bounds_concurrency() {
        let (root, path) = database();
        record_duration(&path, "ytm-cachedvideo", 209.8).unwrap();
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let calls = Arc::new(AtomicUsize::new(0));
        let mut ids: Vec<_> = (0..14).map(|index| format!("video{index:06}")).collect();
        ids.extend(["ytm-cachedvideo".to_string(), "video000001".to_string()]);
        let values = resolve_with(&path, ids.clone(), |id| {
            let (active, peak, calls) =
                (Arc::clone(&active), Arc::clone(&peak), Arc::clone(&calls));
            async move {
                assert_ne!(id, "cachedvideo");
                calls.fetch_add(1, Ordering::SeqCst);
                let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(current, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(5)).await;
                active.fetch_sub(1, Ordering::SeqCst);
                Ok(258)
            }
        })
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 14);
        assert_eq!(peak.load(Ordering::SeqCst), 6);
        assert_eq!(values.len(), 15);
        assert_eq!(values["cachedvideo"], 209);
        assert_eq!(
            resolve_with(&path, ids, |_| async { panic!("cache must avoid network") }).await,
            values
        );
        assert_eq!(record_duration(&path, "cachedvideo", 210.2).unwrap(), 209);
        assert!(record_duration(&path, "cachedvideo", f64::INFINITY).is_err());
        assert!(record_duration(&path, "cachedvideo", 0.0).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires YouTube Music network access; uses an isolated temporary SQLite database"]
    async fn live_home_search_collection_durations() {
        let (root, path) = database();
        let home = crate::innertube::fetch_ytmusic_home().await.unwrap();
        let mut tracks = home.listening_right_now;
        tracks.extend(home.jump_back_in);
        assert!(!tracks.is_empty());
        // Home may include duration text today; explicitly exercise six cache misses
        // through player/next too, as quick-pick renderers can omit that text.
        let metadata_ids: Vec<_> = tracks
            .iter()
            .take(6)
            .map(|track| track.video_id.clone())
            .collect();
        let metadata = resolve_durations(&path, metadata_ids.clone()).await;
        for id in &metadata_ids {
            assert!(
                metadata.get(id).is_some_and(|seconds| *seconds > 0),
                "Metadata missing duration: {id}"
            );
        }
        eprintln!(
            "[duration-test] Metadata-only cache misses={} all durations positive",
            metadata_ids.len()
        );
        let missing = tracks.iter().filter(|track| track.duration == 0).count();
        enrich_tracks(&path, &mut tracks).await;
        eprintln!(
            "[duration-test] Home tracks={} initially_missing={missing}",
            tracks.len()
        );
        for track in &tracks {
            eprintln!(
                "[duration-test] track={} title={:?} seconds={}",
                track.video_id, track.title, track.duration
            );
            assert!(
                track.duration > 0,
                "Home missing duration: {}",
                track.video_id
            );
        }
        let ids = tracks.iter().map(|track| track.video_id.clone()).collect();
        let cached = resolve_with(&path, ids, |_| async {
            panic!("Home durations must be cached")
        })
        .await;
        assert_eq!(cached.len(), tracks.len());

        let mut search = crate::innertube::search_ytmusic("Daft Punk One More Time")
            .await
            .unwrap();
        assert!(!search.tracks.is_empty());
        enrich_tracks(&path, &mut search.tracks).await;
        for track in &search.tracks {
            assert!(
                track.duration > 0,
                "Search missing duration: {}",
                track.video_id
            );
        }
        eprintln!(
            "[duration-test] Search tracks={} all durations positive",
            search.tracks.len()
        );
        let album = search
            .albums
            .first()
            .expect("Search must provide a collection to check");
        let mut collection = crate::innertube::fetch_ytmusic_collection("album", &album.id)
            .await
            .unwrap();
        assert!(!collection.tracks.is_empty());
        enrich_tracks(&path, &mut collection.tracks).await;
        for track in &collection.tracks {
            assert!(
                track.duration > 0,
                "Collection missing duration: {}",
                track.video_id
            );
        }
        eprintln!(
            "[duration-test] Collection title={:?} tracks={} all durations positive",
            collection.title,
            collection.tracks.len()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn unavailable_metadata_is_not_fabricated_or_cached() {
        let (root, path) = database();
        let ids = vec!["abcdefghijk".to_string(), "12345678901".to_string()];
        let values = resolve_with(&path, ids.clone(), |id| async move {
            if id == "abcdefghijk" {
                Ok(0)
            } else {
                Err("unavailable".to_string())
            }
        })
        .await;
        assert!(values.is_empty());
        assert!(cached_values(&path, &ids).unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}
