pub mod innertube;
pub mod lyrics;
mod playlist_import;
pub mod stream_server;
mod track_metadata;

use innertube::{
    fetch_ytmusic_collection, fetch_ytmusic_home, fetch_ytmusic_radio, fetch_ytmusic_suggestions,
    search_ytmusic, spawn_prefetch_streams, warm_innertube_session, YtmCollectionPayload,
    YtmHomeFeed, YtmSearchBundle, YtmTrack,
};
use lyrics::{resolve_lyrics_multi_source, RawLyricsResponse};
use rusqlite::{params, Connection};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use stream_server::{bind_local_stream_server, serve as serve_stream_server, StreamServerCtx};
use tauri::{Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};

pub struct AppDbState {
    pub conn: Mutex<Connection>,
    pub db_path: PathBuf,
    pub cache_dir: PathBuf,
    pub img_cache_dir: PathBuf,
    pub stream_port: u16,
    pub saved_window_bounds: Mutex<Option<(i32, i32, u32, u32)>>,
}

fn init_sqlite(app_dir: &Path) -> Result<(Connection, PathBuf), rusqlite::Error> {
    let db_path = app_dir.join("limy_v2.sqlite");
    let conn = Connection::open(&db_path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS kv_store (
             key TEXT PRIMARY KEY,
             val_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );
         DELETE FROM kv_store WHERE key = 'limy_local_meta_v1';
         CREATE TABLE IF NOT EXISTS disk_audio_cache (
             track_id TEXT PRIMARY KEY,
             file_path TEXT NOT NULL,
             byte_size INTEGER NOT NULL,
             cached_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS artwork_cache (
             track_key TEXT PRIMARY KEY,
             artwork_url TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS lyrics_cache (
             track_id TEXT PRIMARY KEY,
             payload_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS lyrics_offsets (
             track_id TEXT PRIMARY KEY,
             offset_sec REAL NOT NULL
         );
         CREATE TABLE IF NOT EXISTS track_metadata (
             video_id TEXT PRIMARY KEY,
             duration_seconds INTEGER NOT NULL CHECK(duration_seconds > 0),
             updated_at INTEGER NOT NULL
         );",
    )?;
    Ok((conn, db_path))
}

fn prune_audio_cache_index(conn: &Connection, cache_dir: &Path) -> rusqlite::Result<()> {
    // Audio is disposable cache data. Ignore old platform-specific locations
    // without moving or removing files outside the active application cache.
    let mut statement = conn.prepare("SELECT track_id, file_path FROM disk_audio_cache")?;
    let entries = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for entry in entries {
        let (track_id, file_path) = entry;
        let path = Path::new(&file_path);
        if path.parent() != Some(cache_dir) || !path.is_file() {
            conn.execute(
                "DELETE FROM disk_audio_cache WHERE track_id = ?1",
                params![track_id],
            )?;
        }
    }
    Ok(())
}

#[tauri::command]
fn get_stream_server_port(state: State<'_, AppDbState>) -> u16 {
    state.stream_port
}

#[tauri::command]
async fn prefetch_streams(video_ids: Vec<String>) {
    spawn_prefetch_streams(video_ids);
}

#[tauri::command]
async fn ytm_search(
    state: State<'_, AppDbState>,
    query: String,
) -> Result<YtmSearchBundle, String> {
    let mut result = search_ytmusic(&query).await?;
    track_metadata::enrich_tracks(&state.db_path, &mut result.tracks).await;
    Ok(result)
}

#[tauri::command]
async fn ytm_search_suggestions(query: String) -> Result<Vec<String>, String> {
    fetch_ytmusic_suggestions(&query).await
}

#[tauri::command]
async fn ytm_home(state: State<'_, AppDbState>) -> Result<YtmHomeFeed, String> {
    let mut result = fetch_ytmusic_home().await?;
    let split = result.listening_right_now.len();
    result.listening_right_now.append(&mut result.jump_back_in);
    track_metadata::enrich_tracks(&state.db_path, &mut result.listening_right_now).await;
    result.jump_back_in = result.listening_right_now.split_off(split);
    Ok(result)
}

#[tauri::command]
async fn ytm_similar(state: State<'_, AppDbState>, seed: String) -> Result<Vec<YtmTrack>, String> {
    let mut tracks = fetch_ytmusic_radio(&seed).await?;
    track_metadata::enrich_tracks(&state.db_path, &mut tracks).await;
    Ok(tracks)
}

#[tauri::command]
async fn ytm_collection(
    state: State<'_, AppDbState>,
    kind: String,
    id: String,
) -> Result<YtmCollectionPayload, String> {
    let mut result = fetch_ytmusic_collection(&kind, &id).await?;
    track_metadata::enrich_tracks(&state.db_path, &mut result.tracks).await;
    Ok(result)
}

#[tauri::command]
async fn enrich_track_durations(
    state: State<'_, AppDbState>,
    video_ids: Vec<String>,
) -> Result<std::collections::HashMap<String, u64>, String> {
    Ok(track_metadata::resolve_durations(&state.db_path, video_ids).await)
}

#[tauri::command]
fn record_track_duration(
    state: State<'_, AppDbState>,
    video_id: String,
    duration_seconds: f64,
) -> Result<u64, String> {
    track_metadata::record_duration(&state.db_path, &video_id, duration_seconds)
}

#[tauri::command]
async fn fetch_lyrics(
    state: State<'_, AppDbState>,
    track_id: String,
    video_id: String,
    title: String,
    artist: String,
    album: String,
    duration: u64,
) -> Result<RawLyricsResponse, String> {
    let db_path = state.db_path.clone();
    resolve_lyrics_multi_source(
        &db_path, &track_id, &video_id, &title, &artist, &album, duration,
    )
    .await
}

#[tauri::command]
fn get_lyric_offset(state: State<'_, AppDbState>, track_id: String) -> Result<f64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT offset_sec FROM lyrics_offsets WHERE track_id = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![track_id]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let off: f64 = row.get(0).unwrap_or(0.0);
        Ok(off)
    } else {
        Ok(0.0)
    }
}

#[tauri::command]
fn set_lyric_offset(
    state: State<'_, AppDbState>,
    track_id: String,
    offset_sec: f64,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO lyrics_offsets (track_id, offset_sec) VALUES (?1, ?2)
         ON CONFLICT(track_id) DO UPDATE SET offset_sec = excluded.offset_sec",
        params![track_id, offset_sec],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn kv_get(state: State<'_, AppDbState>, key: String) -> Result<Option<String>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT val_json FROM kv_store WHERE key = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let val: String = row.get(0).map_err(|e| e.to_string())?;
        Ok(Some(val))
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn kv_set(state: State<'_, AppDbState>, key: String, val_json: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    conn.execute(
        "INSERT INTO kv_store (key, val_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET val_json = excluded.val_json, updated_at = excluded.updated_at",
        params![key, val_json, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_disk_cache_stats(state: State<'_, AppDbState>) -> Result<(usize, u64), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT COUNT(*), COALESCE(SUM(byte_size), 0) FROM disk_audio_cache")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    if let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let count: i64 = r.get(0).unwrap_or(0);
        let bytes: i64 = r.get(1).unwrap_or(0);
        Ok((count as usize, bytes as u64))
    } else {
        Ok((0, 0))
    }
}

#[tauri::command]
async fn clear_disk_audio_cache(state: State<'_, AppDbState>) -> Result<(), String> {
    stream_server::clear_inflight_downloads(&state.cache_dir).await;
    for cache_dir in [&state.cache_dir, &state.img_cache_dir] {
        match tokio::fs::remove_dir_all(cache_dir).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not clear media cache: {error}")),
        }
        tokio::fs::create_dir_all(cache_dir)
            .await
            .map_err(|error| format!("Could not recreate media cache: {error}"))?;
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM disk_audio_cache", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_window_always_on_top(window: WebviewWindow, always_on_top: bool) -> Result<(), String> {
    window
        .set_always_on_top(always_on_top)
        .map_err(|e| e.to_string())
}

/// Native fullscreen (a dedicated Space on macOS, borderless fullscreen on Windows).
#[tauri::command]
fn toggle_native_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    let cur = window.is_fullscreen().map_err(|e| e.to_string())?;
    let next = !cur;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn is_native_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    window.is_fullscreen().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_fill_window(state: State<'_, AppDbState>, window: WebviewWindow) -> Result<bool, String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "No active monitor found".to_string())?;

    let work = monitor.work_area();
    let cur_pos = window.outer_position().map_err(|e| e.to_string())?;
    let cur_size = window.outer_size().map_err(|e| e.to_string())?;

    let mut saved_guard = state
        .saved_window_bounds
        .lock()
        .map_err(|e| e.to_string())?;

    let width_diff = (cur_size.width as i64 - work.size.width as i64).abs();
    let height_diff = (cur_size.height as i64 - work.size.height as i64).abs();
    let is_currently_filled = width_diff <= 28 && height_diff <= 36;

    if is_currently_filled {
        let (rx, ry, rw, rh) = saved_guard.take().unwrap_or_else(|| {
            let def_w = (work.size.width as f64 * 0.82).round() as u32;
            let def_h = (work.size.height as f64 * 0.84).round() as u32;
            let def_x = work.position.x + ((work.size.width.saturating_sub(def_w)) / 2) as i32;
            let def_y = work.position.y + ((work.size.height.saturating_sub(def_h)) / 2) as i32;
            (def_x, def_y, def_w, def_h)
        });
        window
            .set_size(PhysicalSize::new(rw, rh))
            .map_err(|e| e.to_string())?;
        window
            .set_position(PhysicalPosition::new(rx, ry))
            .map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        *saved_guard = Some((cur_pos.x, cur_pos.y, cur_size.width, cur_size.height));
        window
            .set_position(PhysicalPosition::new(work.position.x, work.position.y))
            .map_err(|e| e.to_string())?;
        window
            .set_size(PhysicalSize::new(work.size.width, work.size.height))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn is_window_filled(window: WebviewWindow) -> Result<bool, String> {
    let monitor = match window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
    {
        Some(m) => m,
        None => return Ok(false),
    };
    let work = monitor.work_area();
    let cur_size = window.outer_size().map_err(|e| e.to_string())?;
    let width_diff = (cur_size.width as i64 - work.size.width as i64).abs();
    let height_diff = (cur_size.height as i64 - work.size.height as i64).abs();
    Ok(width_diff <= 28 && height_diff <= 36)
}

#[cfg(target_os = "macos")]
fn configure_macos_window_and_dock_icon(window: &WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};

    // NSWindowCollectionBehaviorFullScreenPrimary = 1 << 7 (128)
    // NSWindowCollectionBehaviorFullScreenAuxiliary = 1 << 8 (256)
    // NSWindowCollectionBehaviorFullScreenDisallowsTiling = 1 << 12 (4096)
    const FULL_SCREEN_PRIMARY: usize = 1 << 7;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    const STYLE_MASK_RESIZABLE: usize = 1 << 3;

    unsafe {
        if let Ok(raw_ns_win) = window.ns_window() {
            let ns_win = raw_ns_win as *mut AnyObject;
            if !ns_win.is_null() {
                // Ensure resizable style mask is active so macOS Spaces Fullscreen is allowed
                let cur_style: usize = msg_send![ns_win, styleMask];
                let _: () = msg_send![ns_win, setStyleMask: (cur_style | STYLE_MASK_RESIZABLE)];

                // Explicitly enable NSWindowCollectionBehaviorFullScreenPrimary for dedicated macOS Space fullscreen
                let cur_behavior: usize = msg_send![ns_win, collectionBehavior];
                let next_behavior = (cur_behavior & !FULL_SCREEN_AUXILIARY) | FULL_SCREEN_PRIMARY;
                let _: () = msg_send![ns_win, setCollectionBehavior: next_behavior];

                for btn_idx in 0usize..=2usize {
                    let btn: *mut AnyObject = msg_send![ns_win, standardWindowButton: btn_idx];
                    if !btn.is_null() {
                        if btn_idx == 2 {
                            // Keep zoom/fullscreen button enabled underneath so toggleFullScreen: works reliably
                            let _: () = msg_send![btn, setEnabled: Bool::YES];
                        }
                        let _: () = msg_send![btn, setHidden: Bool::YES];
                    }
                }
                let _: () = msg_send![ns_win, setHasShadow: Bool::YES];
            }
        }

        const DOCK_ICON_PNG: &[u8] = include_bytes!("../icons/app-icon.png");
        if let (Some(ns_data_cls), Some(ns_img_cls), Some(ns_app_cls)) = (
            AnyClass::get(c"NSData"),
            AnyClass::get(c"NSImage"),
            AnyClass::get(c"NSApplication"),
        ) {
            let data: *mut AnyObject = msg_send![
                ns_data_cls,
                dataWithBytes: DOCK_ICON_PNG.as_ptr(),
                length: DOCK_ICON_PNG.len()
            ];
            if !data.is_null() {
                let alloc_img: *mut AnyObject = msg_send![ns_img_cls, alloc];
                let ns_img: *mut AnyObject = msg_send![alloc_img, initWithData: data];
                if !ns_img.is_null() {
                    let ns_app: *mut AnyObject = msg_send![ns_app_cls, sharedApplication];
                    if !ns_app.is_null() {
                        let _: () = msg_send![ns_app, setApplicationIconImage: ns_img];
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn configure_windows_window(window: &WebviewWindow) -> tauri::Result<()> {
    window.set_decorations(false)?;
    // Tauri retains native resizing and DWM shadows, including Windows 11
    // rounded corners. DWM removes rounding while maximized or fullscreen.
    window.set_shadow(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app: &mut tauri::App| {
            let app_dir = app.path().app_data_dir()?;
            let app_cache_dir = app.path().app_cache_dir()?;
            let cache_dir = app_cache_dir.join("audio");
            let img_cache_dir = app_cache_dir.join("images");
            fs::create_dir_all(&app_dir)?;
            fs::create_dir_all(&cache_dir)?;
            fs::create_dir_all(&img_cache_dir)?;
            let (conn, db_path) = init_sqlite(&app_dir)?;
            prune_audio_cache_index(&conn, &cache_dir)?;
            innertube::set_ytdlp_resource_dir(app.path().resource_dir()?);

            let server_ctx = Arc::new(StreamServerCtx {
                cache_dir: cache_dir.clone(),
                img_cache_dir: img_cache_dir.clone(),
                db_path: db_path.clone(),
            });
            let listener = tauri::async_runtime::block_on(bind_local_stream_server())?;
            let stream_port = listener.local_addr()?.port();
            app.manage(AppDbState {
                conn: Mutex::new(conn),
                db_path,
                cache_dir,
                img_cache_dir,
                stream_port,
                saved_window_bounds: Mutex::new(None),
            });
            eprintln!("[proxy] listening on 127.0.0.1:{stream_port}");
            tauri::async_runtime::spawn(serve_stream_server(listener, server_ctx));

            // Warm InnerTube M4A session asynchronously so first Play click resolves in ~400ms
            tauri::async_runtime::spawn(async {
                warm_innertube_session().await;
            });

            #[cfg(target_os = "macos")]
            if let Some(main_win) = app.get_webview_window("main") {
                configure_macos_window_and_dock_icon(&main_win);
            }

            #[cfg(target_os = "windows")]
            if let Some(main_win) = app.get_webview_window("main") {
                configure_windows_window(&main_win)?;
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_stream_server_port,
            prefetch_streams,
            ytm_search,
            ytm_search_suggestions,
            ytm_home,
            ytm_similar,
            ytm_collection,
            enrich_track_durations,
            record_track_duration,
            fetch_lyrics,
            get_lyric_offset,
            set_lyric_offset,
            kv_get,
            kv_set,
            playlist_import::import_playlist,
            get_disk_cache_stats,
            clear_disk_audio_cache,
            set_window_always_on_top,
            toggle_native_fullscreen,
            is_native_fullscreen,
            toggle_fill_window,
            is_window_filled
        ])
        .run(tauri::generate_context!())
        .expect("error while running Limy native desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_index_prunes_previous_locations_and_missing_files() {
        let root = std::env::temp_dir().join(format!("limy-index-{}", uuid::Uuid::new_v4()));
        let cache_dir = root.join("audio");
        fs::create_dir_all(&cache_dir).unwrap();
        let (conn, _) = init_sqlite(&root).unwrap();
        let valid = cache_dir.join("valid.m4a");
        let old = root.join("old.m4a");
        fs::write(&valid, [0]).unwrap();
        fs::write(&old, [0]).unwrap();
        for (track, path) in [
            ("valid", valid),
            ("old", old.clone()),
            ("missing", cache_dir.join("missing.m4a")),
        ] {
            conn.execute(
                "INSERT INTO disk_audio_cache VALUES (?1, ?2, 1, 0)",
                params![track, path.to_string_lossy().as_ref()],
            )
            .unwrap();
        }
        prune_audio_cache_index(&conn, &cache_dir).unwrap();
        let tracks: Vec<String> = conn
            .prepare("SELECT track_id FROM disk_audio_cache")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(tracks, ["valid"]);
        assert!(old.is_file());
        drop(conn);
        fs::remove_dir_all(root).unwrap();
    }
}
