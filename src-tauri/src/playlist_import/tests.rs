use super::*;
use serde_json::json;
use std::cell::RefCell;

fn song(title: &str) -> Song {
    Song::new(title, "The Artist", 180_000).unwrap()
}

fn candidate(title: &str, artist: &str, duration: u64) -> YtmTrack {
    serde_json::from_value(json!({
        "id": "ytm-abcdefghijk", "videoId": "abcdefghijk", "title": title,
        "artist": artist, "album":"Album", "artwork":"", "duration":duration,
        "explicit":false, "source":"ytmusic"
    }))
    .unwrap()
}

#[test]
fn rejects_wrong_version_artist_and_duration_without_inventing_missing_duration() {
    let song = song("A Long Summer Night (feat. Guest)");
    let title = "A Long Summer Night";
    let candidates = vec![
        candidate(title, "Someone Else", 180),
        candidate("A Long Summer Night (live)", "The Artist", 180),
        candidate(title, "The Artist", 280),
        candidate("Another Song", "The Artist", 180),
    ];
    assert!(best_match(&song, candidates).is_none());
    // The provider recording may differ from the matched video. Resolve its own metadata later.
    assert_eq!(
        best_match(&song, vec![candidate(title, "The Artist", 0)])
            .unwrap()
            .duration,
        0
    );
}

#[tokio::test]
async fn parallel_matches_preserve_duplicates_order_and_progress_with_partial_results() {
    let source = SourcePlaylist {
        title: "Playlist".into(),
        artwork: Some("https://example.com/cover".into()),
        songs: ["Slow", "Fast", "Missing", "Fast", "Search error"]
            .map(song)
            .to_vec(),
        total: 6,
        warnings: vec![],
    };
    let progress = RefCell::new(vec![]);
    let result = import_with(
        source,
        |song| async move {
            match song.title.as_str() {
                "Slow" => tokio::time::sleep(std::time::Duration::from_millis(5)).await,
                "Missing" => return Ok(None),
                "Search error" => return Err("Upstream unavailable".into()),
                _ => (),
            }
            Ok(Some(candidate(&song.title, &song.artist, song.seconds)))
        },
        |p| {
            progress.borrow_mut().push((p.completed, p.total));
            Ok(())
        },
    )
    .await
    .unwrap();
    assert_eq!(
        result
            .playlist
            .tracks
            .iter()
            .map(|t| t.title.as_str())
            .collect::<Vec<_>>(),
        ["Slow", "Fast", "Fast"]
    );
    assert_eq!(result.skipped, 3);
    assert_eq!(result.warnings.len(), 3);
    let json = serde_json::to_value(result.playlist).unwrap();
    assert!(json["id"].as_str().unwrap().starts_with("pl-"));
    assert_eq!(json["artwork"], "https://example.com/cover");
    assert!(json["createdAt"].as_u64().is_some());
    assert_eq!(
        *progress.borrow(),
        (0..=6).map(|n| (n, 6)).collect::<Vec<_>>()
    );
}

#[tokio::test]
async fn all_failed_matches_do_not_create_an_empty_playlist() {
    let source = || SourcePlaylist {
        title: "Empty".into(),
        artwork: None,
        songs: vec![song("Missing")],
        total: 1,
        warnings: vec![],
    };
    assert!(import_with(source(), |_| async { Ok(None) }, |_| Ok(()))
        .await
        .err()
        .unwrap()
        .contains("No matching"));
    assert!(import_with(
        source(),
        |_| async { Err("Service unavailable".into()) },
        |_| Ok(())
    )
    .await
    .err()
    .unwrap()
    .contains("Service unavailable"));
}

async fn check_live_import(url: &str) {
    let mut source = providers::extract(url).await.unwrap();
    eprintln!(
        "{} exposed {} of {} tracks",
        source.title,
        source.songs.len(),
        source.total
    );
    assert!(!source.songs.is_empty() && source.total >= source.songs.len());
    assert!(source.artwork.is_some());
    // Keep this network smoke to a representative sample per provider.
    source.songs.truncate(3);
    source.total = source.songs.len();
    let imported = import_with(source, match_song, |_| Ok(())).await.unwrap();
    let matched = &imported.playlist.tracks[0];
    eprintln!(
        "Matched {} of {} samples",
        imported.playlist.tracks.len(),
        imported.playlist.tracks.len() + imported.skipped
    );
    let stream = crate::innertube::resolve_youtube_stream(&matched.video_id)
        .await
        .unwrap();
    assert_eq!(stream.mime_type, "audio/mp4");
}

#[tokio::test]
#[ignore = "requires public Spotify and YouTube Music network access"]
async fn live_spotify_import() {
    check_live_import("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M").await;
}

#[tokio::test]
#[ignore = "requires public Apple Music and YouTube Music network access"]
async fn live_apple_music_import() {
    check_live_import(
        "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb",
    )
    .await;
}

#[tokio::test]
#[ignore = "requires public SoundCloud and YouTube Music network access"]
async fn live_soundcloud_import() {
    check_live_import("https://soundcloud.com/monstercat/sets/monstercat-030-finale").await;
}
