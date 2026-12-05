use crate::innertube::{
    clean_video_id, lookup_itunes_artwork_fallback, resolve_youtube_stream, retry_youtube_stream,
    shared_http_client, upgrade_artwork_url, validate_audio_duration, validate_stream_duration,
    ResolvedAudioStream,
};
use rusqlite::{params, Connection};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, Mutex};

pub const PREFERRED_STREAM_PORT: u16 = 38471;
const DOWNLOAD_CHUNK_BYTES: u64 = 256 * 1024;
const CACHE_FORMAT_VERSION: u32 = 2;

const IMG_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub struct StreamServerCtx {
    pub cache_dir: PathBuf,
    pub img_cache_dir: PathBuf,
    pub db_path: PathBuf,
}

pub async fn bind_local_stream_server() -> std::io::Result<TcpListener> {
    match TcpListener::bind(("127.0.0.1", PREFERRED_STREAM_PORT)).await {
        Ok(listener) => Ok(listener),
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
            TcpListener::bind(("127.0.0.1", 0)).await
        }
        Err(error) => Err(error),
    }
}

pub async fn serve(listener: TcpListener, ctx: Arc<StreamServerCtx>) {
    loop {
        match listener.accept().await {
            Ok((socket, _)) => {
                let ctx = Arc::clone(&ctx);
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = handle_client(socket, ctx).await {
                        eprintln!("[proxy] {error}");
                    }
                });
            }
            Err(error) => {
                eprintln!("[proxy] accept: {error}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_query_params(raw_query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw_query.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(percent_decode(k), percent_decode(v));
        } else {
            map.insert(percent_decode(pair), String::new());
        }
    }
    map
}

fn hash_key(s: &str) -> String {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    format!("{:016x}", h.finish())
}

const AUDIO_HEADERS: &str = "Accept-Ranges: bytes\r\n\
    Access-Control-Allow-Origin: *\r\n\
    Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
    Access-Control-Allow-Headers: Range, Content-Type\r\n\
    Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ByteRange {
    start: u64,
    end: u64,
    total: u64,
}

impl ByteRange {
    fn parse(request: &str, total: u64) -> Option<Self> {
        let (unit, spec) = request.trim().split_once('=')?;
        if !unit.eq_ignore_ascii_case("bytes") || total == 0 {
            return None;
        }
        let (first, last) = spec.trim().split_once('-')?;
        let number = |value: &str| {
            (!value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
                .then(|| value.parse::<u64>().ok())
                .flatten()
        };
        let start = if first.is_empty() {
            total.saturating_sub(number(last)?)
        } else {
            number(first)?
        };
        let end = if first.is_empty() || last.is_empty() {
            total - 1
        } else {
            number(last)?.min(total - 1)
        };
        (start <= end).then_some(Self { start, end, total })
    }

    fn len(self) -> u64 {
        self.end - self.start + 1
    }
}

#[derive(Debug)]
enum StreamError {
    Range(Option<u64>),
    Upstream(String),
}

async fn send_stream_error(socket: &mut TcpStream, error: StreamError) -> Result<(), String> {
    let (status, extra) = match error {
        StreamError::Range(total) => (
            "416 Range Not Satisfiable",
            total
                .map(|n| format!("Content-Range: bytes */{n}\r\n"))
                .unwrap_or_default(),
        ),
        StreamError::Upstream(message) => {
            eprintln!("[stream] {message}");
            ("502 Bad Gateway", String::new())
        }
    };
    let headers = format!(
        "HTTP/1.1 {status}\r\n{AUDIO_HEADERS}{extra}Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    socket
        .write_all(headers.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

async fn send_audio_headers(
    socket: &mut TcpStream,
    range: Option<ByteRange>,
    length: u64,
) -> Result<(), String> {
    let status = if range.is_some() {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let mut headers = format!("HTTP/1.1 {status}\r\nContent-Type: audio/mp4\r\n{AUDIO_HEADERS}");
    if let Some(r) = range {
        headers.push_str(&format!(
            "Content-Range: bytes {}-{}/{}\r\n",
            r.start, r.end, r.total
        ));
    }
    headers.push_str(&format!("Content-Length: {length}\r\n"));
    headers.push_str("Connection: close\r\n\r\n");
    socket
        .write_all(headers.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    eprintln!(
        "[stream] status={} bytes={length}",
        if range.is_some() { 206 } else { 200 }
    );
    if let Some(r) = range {
        eprintln!("[proxy] 206 range={}-{}/{}", r.start, r.end, r.total);
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct CacheMetadata {
    #[serde(default)]
    format_version: u32,
    content_length: u64,
    duration_seconds: Option<f64>,
}

async fn cached_m4a(path: &Path, expected_duration: Option<f64>) -> Option<tokio::fs::File> {
    // A format prefix alone cannot distinguish a complete file from an old truncated cache.
    let manifest: CacheMetadata =
        serde_json::from_slice(&tokio::fs::read(path.with_extension("json")).await.ok()?).ok()?;
    if manifest.format_version != CACHE_FORMAT_VERSION {
        return None;
    }
    validate_audio_duration(manifest.duration_seconds, expected_duration).ok()?;
    let mut file = tokio::fs::File::open(path).await.ok()?;
    if file.metadata().await.ok()?.len() != manifest.content_length || manifest.content_length < 8 {
        return None;
    }
    let mut prefix = [0; 8];
    file.read_exact(&mut prefix).await.ok()?;
    (&prefix[4..8] == b"ftyp").then_some(file)
}

async fn serve_cached_file_range(
    socket: &mut TcpStream,
    mut file: tokio::fs::File,
    request: Option<&str>,
    is_head: bool,
) -> Result<(), String> {
    let total = file.metadata().await.map_err(|e| e.to_string())?.len();
    let range = match request {
        Some(spec) => match ByteRange::parse(spec, total) {
            Some(range) => Some(range),
            None => return send_stream_error(socket, StreamError::Range(Some(total))).await,
        },
        None => None,
    };
    let length = range.map_or(total, ByteRange::len);
    file.seek(SeekFrom::Start(range.map_or(0, |r| r.start)))
        .await
        .map_err(|e| e.to_string())?;
    send_audio_headers(socket, range, length).await?;
    if !is_head {
        tokio::io::copy(&mut file.take(length), socket)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Serves album artwork with disk caching, zero Referer blocking, and automatic iTunes 600x600bb / hqdefault fallback!
async fn handle_image_proxy(
    socket: &mut TcpStream,
    query_map: &HashMap<String, String>,
    ctx: &Arc<StreamServerCtx>,
) -> Result<(), String> {
    let raw_url = query_map.get("url").cloned().unwrap_or_default();
    let title = query_map.get("title").cloned().unwrap_or_default();
    let artist = query_map.get("artist").cloned().unwrap_or_default();
    let vid = clean_video_id(query_map.get("vid").map(|s| s.as_str()).unwrap_or(""));

    let cache_id_seed = if !raw_url.is_empty() {
        format!("url::{}", raw_url)
    } else {
        format!("meta::{}::{}::{}", artist, title, vid)
    };
    let disk_file = ctx
        .img_cache_dir
        .join(format!("{}.img", hash_key(&cache_id_seed)));

    if disk_file.exists() {
        if let Ok(bytes) = tokio::fs::read(&disk_file).await {
            if bytes.len() > 256 {
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\n\
                     Content-Type: image/jpeg\r\n\
                     Content-Length: {}\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Cache-Control: public, max-age=604800\r\n\
                     Connection: close\r\n\r\n",
                    bytes.len()
                );
                let _ = socket.write_all(hdr.as_bytes()).await;
                let _ = socket.write_all(&bytes).await;
                return Ok(());
            }
        }
    }

    let mut candidate_urls: Vec<String> = Vec::new();
    if !raw_url.is_empty() && raw_url.starts_with("https://") {
        candidate_urls.push(upgrade_artwork_url(&raw_url, &vid));
        if candidate_urls[0] != raw_url {
            candidate_urls.push(raw_url.clone());
        }
    }

    // Check SQLite cached fallback URL for artist::title
    let meta_key = format!(
        "{}::{}",
        artist.to_lowercase().trim(),
        title.to_lowercase().trim()
    );
    if !title.is_empty() {
        if let Ok(conn) = Connection::open(&ctx.db_path) {
            if let Ok(mut stmt) =
                conn.prepare("SELECT artwork_url FROM artwork_cache WHERE track_key = ?1")
            {
                if let Ok(mut rows) = stmt.query(params![&meta_key]) {
                    if let Ok(Some(row)) = rows.next() {
                        if let Ok(saved_u) = row.get::<_, String>(0) {
                            if !saved_u.is_empty() {
                                candidate_urls.push(saved_u);
                            }
                        }
                    }
                }
            }
        }
    }

    if !vid.is_empty() {
        candidate_urls.push(format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid));
    }

    let fetch_img_bytes = |target: String| async move {
        let resp = shared_http_client()
            .get(&target)
            .header("User-Agent", IMG_UA)
            .header(
                "Accept",
                "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            )
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let ct = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/jpeg")
            .to_string();
        let bytes = resp.bytes().await.ok()?.to_vec();
        if bytes.len() < 300 {
            return None;
        }
        Some((bytes, ct))
    };

    let mut resolved_img: Option<(Vec<u8>, String)> = None;

    for u in candidate_urls {
        if let Some(found) = fetch_img_bytes(u).await {
            resolved_img = Some(found);
            break;
        }
    }

    // Automatic secondary iTunes 600x600bb fallback if primary URL failed or was missing!
    if resolved_img.is_none() && (!title.is_empty() || !artist.is_empty()) {
        if let Some(itunes_url) = lookup_itunes_artwork_fallback(&title, &artist).await {
            if let Some(found) = fetch_img_bytes(itunes_url.clone()).await {
                if let Ok(conn) = Connection::open(&ctx.db_path) {
                    let _ = conn.execute(
                        "INSERT OR REPLACE INTO artwork_cache (track_key, artwork_url) VALUES (?1, ?2)",
                        params![&meta_key, &itunes_url],
                    );
                }
                resolved_img = Some(found);
            }
        }
    }

    if let Some((bytes, ct)) = resolved_img {
        let _ = tokio::fs::write(&disk_file, &bytes).await;
        let hdr = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: {}\r\n\
             Content-Length: {}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Cache-Control: public, max-age=604800\r\n\
             Connection: close\r\n\r\n",
            ct,
            bytes.len()
        );
        let _ = socket.write_all(hdr.as_bytes()).await;
        let _ = socket.write_all(&bytes).await;
        return Ok(());
    }

    let _ = socket
        .write_all(
            b"HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        )
        .await;
    Ok(())
}

async fn handle_client(mut socket: TcpStream, ctx: Arc<StreamServerCtx>) -> Result<(), String> {
    // A TCP read may end in the middle of the Range header.
    let mut req_buf = Vec::new();
    let mut buf = [0u8; 2048];
    while !req_buf.windows(4).any(|end| end == b"\r\n\r\n") {
        let n = socket.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        req_buf.extend_from_slice(&buf[..n]);
        if req_buf.len() > 32 * 1024 {
            return Err("request headers too large".into());
        }
    }
    let req_str = String::from_utf8_lossy(&req_buf);
    let mut lines = req_str.lines();
    let first_line = lines.next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_target = parts.next().unwrap_or("/");

    if method == "OPTIONS" {
        let preflight = "HTTP/1.1 204 No Content\r\n\
            Access-Control-Allow-Origin: *\r\n\
            Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
            Access-Control-Allow-Headers: Range, Content-Type\r\n\
            Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n\
            Access-Control-Max-Age: 86400\r\n\
            Connection: close\r\n\r\n";
        let _ = socket.write_all(preflight.as_bytes()).await;
        return Ok(());
    }

    let mut range_header: Option<String> = None;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    let (path_only, raw_query) = raw_target.split_once('?').unwrap_or((raw_target, ""));

    if path_only == "/health" {
        let body = b"{\"ok\":true}";
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = socket.write_all(resp.as_bytes()).await;
        let _ = socket.write_all(body).await;
        return Ok(());
    }

    if path_only == "/img" {
        let qmap = parse_query_params(raw_query);
        return handle_image_proxy(&mut socket, &qmap, &ctx).await;
    }

    if let Some(raw_vid) = path_only.strip_prefix("/stream/") {
        let video_id = clean_video_id(raw_vid);
        if video_id.len() < 8 {
            let _ = socket
                .write_all(b"HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        }

        if !matches!(method, "GET" | "HEAD") {
            return socket.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, HEAD, OPTIONS\r\nConnection: close\r\n\r\n")
                .await.map_err(|e| e.to_string());
        }
        let cache_path = ctx.cache_dir.join(format!("{video_id}.m4a"));
        let range = range_header.as_deref();
        let is_head = method == "HEAD";
        let expected_duration = parse_query_params(raw_query)
            .get("duration")
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0);
        if let Some(file) = cached_m4a(&cache_path, expected_duration).await {
            return serve_cached_file_range(&mut socket, file, range, is_head).await;
        }
        let download = match shared_download(&ctx, &video_id, expected_duration).await {
            Ok(download) => download,
            Err(reason) => {
                return send_stream_error(&mut socket, StreamError::Upstream(reason)).await
            }
        };
        return serve_download(&mut socket, download, range, is_head, expected_duration).await;
    }

    let _ = socket
        .write_all(b"HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n")
        .await;
    Ok(())
}

// All HTTP consumers share one background writer. Cancelling a probe or seeking never
// cancels the download, and only published byte intervals are readable from the sparse file.
#[derive(Clone, Default)]
struct DownloadProgress {
    total: Option<u64>,
    header_ready: bool,
    duration_seconds: Option<f64>,
    spans: Vec<(u64, u64)>, // half-open, sorted, merged intervals
    complete: bool,
    error: Option<String>,
}

impl DownloadProgress {
    fn publish(&mut self, start: u64, end: u64) {
        self.spans.push((start, end));
        self.spans.sort_unstable();
        let mut merged: Vec<(u64, u64)> = Vec::new();
        for &(start, end) in &self.spans {
            if let Some(last) = merged.last_mut().filter(|last| start <= last.1) {
                last.1 = last.1.max(end);
            } else {
                merged.push((start, end));
            }
        }
        self.spans = merged;
    }

    fn available_end(&self, offset: u64) -> u64 {
        self.spans
            .iter()
            .find(|&&(start, end)| start <= offset && offset < end)
            .map_or(offset, |&(_, end)| end)
    }

    fn first_gap(&self, offset: u64, total: u64) -> Option<u64> {
        let mut position = offset;
        for &(start, end) in &self.spans {
            if start > position {
                break;
            }
            position = position.max(end);
        }
        (position < total).then_some(position)
    }
}

struct Download {
    part_path: PathBuf,
    final_path: PathBuf,
    progress: watch::Sender<DownloadProgress>,
    priority: mpsc::UnboundedSender<u64>,
    cancel: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
}

type Downloads = Mutex<HashMap<PathBuf, Arc<Download>>>;
fn downloads() -> &'static Downloads {
    static DOWNLOADS: OnceLock<Downloads> = OnceLock::new();
    DOWNLOADS.get_or_init(Default::default)
}

pub async fn clear_inflight_downloads(cache_dir: &Path) {
    let active: Vec<_> = {
        let mut entries = downloads().lock().await;
        let active = entries
            .iter()
            .filter(|(path, _)| path.starts_with(cache_dir))
            .map(|(_, download)| Arc::clone(download))
            .collect::<Vec<_>>();
        entries.retain(|path, _| !path.starts_with(cache_dir));
        active
    };
    for download in &active {
        download.cancel.send_replace(true);
    }
    for download in active {
        let mut stopped = download.stopped.subscribe();
        while !*stopped.borrow_and_update() {
            if stopped.changed().await.is_err() {
                break;
            }
        }
    }
}

async fn shared_download(
    ctx: &Arc<StreamServerCtx>,
    video_id: &str,
    expected_duration: Option<f64>,
) -> Result<Arc<Download>, String> {
    let final_path = ctx.cache_dir.join(format!("{video_id}.m4a"));
    let mut entries = downloads().lock().await;
    if let Some(download) = entries.get(&final_path) {
        if download.progress.borrow().error.is_none() {
            return Ok(Arc::clone(download));
        }
    }
    entries.retain(|_, download| {
        !download.progress.borrow().complete && download.progress.borrow().error.is_none()
    });
    let (part, output) = CachePart::create(&ctx.cache_dir, video_id)
        .await
        .map_err(|error| error.to_string())?;
    let (progress, _) = watch::channel(DownloadProgress::default());
    let (priority, priorities) = mpsc::unbounded_channel();
    let (cancel, cancelled) = watch::channel(false);
    let (stopped, _) = watch::channel(false);
    let download = Arc::new(Download {
        part_path: part.0.clone(),
        final_path: final_path.clone(),
        progress,
        priority,
        cancel,
        stopped,
    });
    entries.insert(final_path, Arc::clone(&download));
    let task_download = Arc::clone(&download);
    let ctx = Arc::clone(ctx);
    let video_id = video_id.to_string();
    tauri::async_runtime::spawn(async move {
        let result = run_download(
            &ctx,
            &video_id,
            expected_duration,
            &task_download,
            part,
            output,
            priorities,
            cancelled,
        )
        .await;
        if let Err(reason) = result {
            eprintln!("[proxy] track={video_id} download failed: {reason}");
            task_download
                .progress
                .send_modify(|state| state.error = Some(reason));
        }
        task_download.stopped.send_replace(true);
    });
    Ok(download)
}

struct CachePart(PathBuf);
impl CachePart {
    async fn create(dir: &Path, video_id: &str) -> std::io::Result<(Self, tokio::fs::File)> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        tokio::fs::create_dir_all(dir).await?;
        loop {
            let path = dir.join(format!(
                "{video_id}.{}.{}.part",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            match tokio::fs::File::options()
                .create_new(true)
                .read(true)
                .write(true)
                .open(&path)
                .await
            {
                Ok(file) => return Ok((Self(path), file)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
    }

    async fn commit(
        &self,
        ctx: &StreamServerCtx,
        video_id: &str,
        metadata: CacheMetadata,
    ) -> Result<(), String> {
        let final_path = ctx.cache_dir.join(format!("{video_id}.m4a"));
        let manifest = self.0.with_extension("json.part");
        tokio::fs::write(
            &manifest,
            serde_json::to_vec(&metadata).map_err(|e| e.to_string())?,
        )
        .await
        .map_err(|e| e.to_string())?;
        // A complete marker is written last; an interrupted commit is never reused.
        let _ = tokio::fs::remove_file(final_path.with_extension("json")).await;
        tokio::fs::rename(&self.0, &final_path)
            .await
            .map_err(|e| e.to_string())?;
        tokio::fs::rename(&manifest, final_path.with_extension("json"))
            .await
            .map_err(|e| e.to_string())?;
        if let Ok(conn) = Connection::open(&ctx.db_path) {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO disk_audio_cache (track_id, file_path, byte_size, cached_at) VALUES (?1, ?2, ?3, unixepoch())",
                params![format!("ytm-{video_id}"), final_path.to_string_lossy(), metadata.content_length],
            );
        }
        Ok(())
    }
}
impl Drop for CachePart {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("json.part"));
    }
}

#[derive(Debug)]
enum FetchError {
    Expired(u16),
    Retry(String),
    Invalid(String),
}
impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Expired(status) => write!(f, "upstream HTTP {status}"),
            Self::Retry(reason) | Self::Invalid(reason) => f.write_str(reason),
        }
    }
}

#[derive(Debug)]
struct UpstreamSpan {
    start: u64,
    end: u64,
    total: u64,
}

fn upstream_span(
    response: &reqwest::Response,
    known_total: Option<u64>,
) -> Result<UpstreamSpan, FetchError> {
    let invalid = |reason: &str| FetchError::Invalid(reason.to_string());
    let status = response.status().as_u16();
    if status == 403 || status == 410 {
        return Err(FetchError::Expired(status));
    }
    if status == 429 || status >= 500 {
        return Err(FetchError::Retry(format!("upstream HTTP {status}")));
    }
    if status != 200 && status != 206 {
        return Err(invalid(&format!("upstream HTTP {status}")));
    }
    let header = |name: &str| response.headers().get(name).and_then(|h| h.to_str().ok());
    if header("content-encoding").is_some_and(|encoding| !encoding.eq_ignore_ascii_case("identity"))
    {
        return Err(invalid("encoded upstream cannot be byte addressed"));
    }
    if let Some(mime) = header("content-type") {
        let mime = mime.to_ascii_lowercase();
        let base = mime.split(';').next().unwrap_or("").trim();
        if !matches!(
            base,
            "audio/mp4"
                | "audio/m4a"
                | "audio/x-m4a"
                | "application/octet-stream"
                | "binary/octet-stream"
        ) || mime.contains("opus")
        {
            return Err(invalid(&format!("unexpected upstream content type {mime}")));
        }
    }
    let length = response.content_length();
    let span = if status == 206 {
        let (span, total) = header("content-range")
            .and_then(|v| v.strip_prefix("bytes "))
            .and_then(|v| v.split_once('/'))
            .ok_or_else(|| invalid("206 missing Content-Range"))?;
        let (start, end) = span
            .split_once('-')
            .ok_or_else(|| invalid("invalid upstream byte offsets"))?;
        let start: u64 = start
            .parse()
            .map_err(|_| invalid("invalid upstream start"))?;
        let end: u64 = end.parse().map_err(|_| invalid("invalid upstream end"))?;
        let total: u64 = total
            .parse()
            .map_err(|_| invalid("upstream length is unknown"))?;
        if start > end || end >= total || length.is_some_and(|n| n != end - start + 1) {
            return Err(invalid("upstream byte offsets and length disagree"));
        }
        UpstreamSpan { start, end, total }
    } else {
        let total = length
            .or(known_total)
            .filter(|total| *total > 0)
            .ok_or_else(|| invalid("upstream did not provide an exact total byte length"))?;
        UpstreamSpan {
            start: 0,
            end: total - 1,
            total,
        }
    };
    if known_total.is_some_and(|known| known != span.total) {
        return Err(invalid("upstream representation length changed"));
    }
    Ok(span)
}

async fn request_audio(
    meta: &ResolvedAudioStream,
    start: u64,
    end: u64,
) -> Result<reqwest::Response, FetchError> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(Duration::from_secs(20))
            .build()
            .expect("audio HTTP client")
    });
    client
        .get(&meta.direct_url)
        .headers(meta.request_headers.clone())
        .header("Accept-Encoding", "identity")
        .header("Range", format!("bytes={start}-{end}"))
        .send()
        .await
        .map_err(|e| FetchError::Retry(e.without_url().to_string()))
}

async fn fetch_bytes(
    meta: &ResolvedAudioStream,
    output: &mut tokio::fs::File,
    download: &Download,
    start: u64,
    end: u64,
) -> Result<u64, FetchError> {
    let mut response = request_audio(meta, start, end).await?;
    let known_total = download.progress.borrow().total.or(meta.content_length);
    let span = upstream_span(&response, known_total)?;
    if span.total < 8 {
        return Err(FetchError::Invalid(
            "upstream is too short for an MP4 header".into(),
        ));
    }
    if span.start > start || span.end < start {
        return Err(FetchError::Invalid(
            "upstream misses the requested offset".into(),
        ));
    }
    let end = end.min(span.end);
    let mut position = span.start;
    let mut written = 0;
    output
        .seek(SeekFrom::Start(start))
        .await
        .map_err(|e| FetchError::Invalid(e.to_string()))?;
    while position <= end {
        let chunk = response
            .chunk()
            .await
            .map_err(|e| FetchError::Retry(e.without_url().to_string()))?
            .ok_or_else(|| FetchError::Retry("upstream closed before its declared end".into()))?;
        let chunk_end = position.saturating_add(chunk.len() as u64);
        let begin = start.max(position);
        let finish = (end + 1).min(chunk_end);
        if begin < finish {
            let bytes = &chunk[(begin - position) as usize..(finish - position) as usize];
            output
                .write_all(bytes)
                .await
                .map_err(|e| FetchError::Invalid(e.to_string()))?;
            // Flush before publishing: tokio::fs uses blocking writes internally.
            output
                .flush()
                .await
                .map_err(|e| FetchError::Invalid(e.to_string()))?;
            download.progress.send_modify(|state| {
                state.publish(begin, finish);
                state.duration_seconds = meta.duration_seconds;
            });
            written += finish - begin;
        }
        position = chunk_end;
    }
    // Expose a known size only after confirming the file really is an MP4 container.
    if download.progress.borrow().total.is_none() {
        if download.progress.borrow().available_end(0) < 8 {
            // A CDN can cap even the initial probe. Continue at the missing prefix byte.
            return Ok(written);
        }
        let mut file = tokio::fs::File::open(&download.part_path)
            .await
            .map_err(|e| FetchError::Invalid(e.to_string()))?;
        let mut prefix = [0; 8];
        file.read_exact(&mut prefix)
            .await
            .map_err(|e| FetchError::Invalid(e.to_string()))?;
        if &prefix[4..8] != b"ftyp" {
            return Err(FetchError::Invalid(
                "upstream is not an MP4 container".into(),
            ));
        }
        download
            .progress
            .send_modify(|state| state.total = Some(span.total));
    }
    Ok(written)
}

/// Parses only bounded MP4 boxes. All changes preserve box sizes and media offsets.
fn mp4_boxes(bytes: &[u8], start: usize, end: usize) -> Result<Vec<(usize, usize, usize)>, String> {
    let mut boxes = Vec::new();
    let mut offset = start;
    while offset < end {
        if end - offset < 8 {
            return Err("truncated MP4 box header".into());
        }
        let size32 = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap());
        let (size, header) = match size32 {
            0 => ((end - offset) as u64, 8),
            1 => {
                if end - offset < 16 {
                    return Err("truncated extended MP4 box header".into());
                }
                (
                    u64::from_be_bytes(bytes[offset + 8..offset + 16].try_into().unwrap()),
                    16,
                )
            }
            size => (u64::from(size), 8),
        };
        if size < header as u64 || size > (end - offset) as u64 {
            return Err("invalid MP4 box size".into());
        }
        let next = offset + size as usize;
        boxes.push((offset, offset + header, next));
        offset = next;
    }
    Ok(boxes)
}

fn normalize_fragmented_moov(moov: &mut [u8]) -> Result<usize, String> {
    let root = mp4_boxes(moov, 0, moov.len())?;
    if root.len() != 1 || &moov[4..8] != b"moov" {
        return Err("invalid MP4 movie header".into());
    }
    let (_, payload, end) = root[0];
    let children = mp4_boxes(moov, payload, end)?;
    if !children
        .iter()
        .any(|&(start, _, _)| &moov[start + 4..start + 8] == b"mvex")
    {
        return Ok(0); // Ordinary MP4 uses these durations; leave it byte-identical.
    }
    fn clear_durations(bytes: &mut [u8], start: usize, end: usize) -> Result<usize, String> {
        let mut changed = 0;
        for (offset, payload, next) in mp4_boxes(bytes, start, end)? {
            let kind = &bytes[offset + 4..offset + 8];
            if kind == b"trak" || kind == b"mdia" {
                changed += clear_durations(bytes, payload, next)?;
            } else if kind == b"mvhd" || kind == b"tkhd" || kind == b"mdhd" {
                let version = *bytes.get(payload).ok_or("missing MP4 header version")?;
                let (relative, width) = match (kind == b"tkhd", version) {
                    (false, 0) => (16, 4),
                    (false, 1) => (24, 8),
                    (true, 0) => (20, 4),
                    (true, 1) => (28, 8),
                    _ => return Err("unsupported MP4 duration version".into()),
                };
                let duration = payload + relative;
                if duration + width > next {
                    return Err("truncated MP4 duration field".into());
                }
                if bytes[duration..duration + width]
                    .iter()
                    .any(|&byte| byte != 0)
                {
                    bytes[duration..duration + width].fill(0);
                    changed += 1;
                }
            }
        }
        Ok(changed)
    }
    clear_durations(moov, payload, end)
}

/// Returns the next missing metadata offset, or None once it is safe to expose bytes.
async fn normalize_mp4_header(
    output: &mut tokio::fs::File,
    state: &DownloadProgress,
) -> Result<Option<u64>, String> {
    let total = state.total.ok_or("missing MP4 length")?;
    let mut offset = 0;
    while offset < total {
        if total - offset < 8 {
            return Err("truncated MP4 top-level header".into());
        }
        let available = state.available_end(offset);
        if available < offset + 8 {
            return Ok(Some(available));
        }
        output
            .seek(SeekFrom::Start(offset))
            .await
            .map_err(|e| e.to_string())?;
        let mut header = [0; 16];
        output
            .read_exact(&mut header[..8])
            .await
            .map_err(|e| e.to_string())?;
        let size32 = u32::from_be_bytes(header[..4].try_into().unwrap());
        let (size, header_size) = match size32 {
            0 => (total - offset, 8),
            1 => {
                if available < offset + 16 {
                    return Ok(Some(available));
                }
                output
                    .read_exact(&mut header[8..])
                    .await
                    .map_err(|e| e.to_string())?;
                (u64::from_be_bytes(header[8..].try_into().unwrap()), 16)
            }
            size => (u64::from(size), 8),
        };
        if size < header_size || size > total - offset {
            return Err("invalid MP4 top-level box size".into());
        }
        if &header[4..8] == b"moov" {
            if size > 8 * 1024 * 1024 {
                return Err("MP4 movie header exceeds 8 MiB".into());
            }
            if available < offset + size {
                return Ok(Some(available));
            }
            output
                .seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| e.to_string())?;
            let mut moov = vec![0; size as usize];
            output
                .read_exact(&mut moov)
                .await
                .map_err(|e| e.to_string())?;
            let changed = normalize_fragmented_moov(&mut moov)?;
            if changed > 0 {
                output
                    .seek(SeekFrom::Start(offset))
                    .await
                    .map_err(|e| e.to_string())?;
                output.write_all(&moov).await.map_err(|e| e.to_string())?;
                output.flush().await.map_err(|e| e.to_string())?;
                eprintln!(
                    "[proxy] normalized {changed} fragmented MP4 duration fields for WKWebView"
                );
            }
            return Ok(None);
        }
        offset += size;
    }
    Err("MP4 movie header is missing".into())
}

#[allow(clippy::too_many_arguments)]
async fn run_download(
    ctx: &StreamServerCtx,
    video_id: &str,
    expected_duration: Option<f64>,
    download: &Download,
    part: CachePart,
    mut output: tokio::fs::File,
    mut priorities: mpsc::UnboundedReceiver<u64>,
    mut cancelled: watch::Receiver<bool>,
) -> Result<(), String> {
    let work = async {
        let mut meta = resolve_youtube_stream(video_id).await?;
        validate_stream_duration(&meta, expected_duration)?;
        download_bytes(
            &mut meta,
            video_id,
            expected_duration,
            download,
            &mut output,
            &mut priorities,
        )
        .await?;
        output.flush().await.map_err(|e| e.to_string())?;
        output.sync_data().await.map_err(|e| e.to_string())?;
        // Release the writable handle before promoting the cache file.
        drop(output);
        let total = download
            .progress
            .borrow()
            .total
            .ok_or("missing complete length")?;
        part.commit(
            ctx,
            video_id,
            CacheMetadata {
                format_version: CACHE_FORMAT_VERSION,
                content_length: total,
                duration_seconds: meta.duration_seconds,
            },
        )
        .await?;
        download.progress.send_modify(|state| state.complete = true);
        Ok(())
    };
    tokio::select! {
        result = work => result,
        _ = cancelled.changed() => Err("audio cache cleared".into()),
    }
}

async fn download_bytes(
    meta: &mut ResolvedAudioStream,
    video_id: &str,
    expected_duration: Option<f64>,
    download: &Download,
    output: &mut tokio::fs::File,
    priorities: &mut mpsc::UnboundedReceiver<u64>,
) -> Result<(), String> {
    let mut failures = 0;
    let mut refreshed = false;
    let mut preferred = None;
    loop {
        while let Ok(offset) = priorities.try_recv() {
            preferred = Some(offset);
        }
        let state = download.progress.borrow().clone();
        // No consumer may see the original fragmented-MP4 duration fields. WebKit adds
        // their initial duration to the fragment timeline, doubling YouTube M4A length.
        // Wait only for moov, patch it in place, then allow progressive playback.
        let header_offset = if state.total.is_some() && !state.header_ready {
            match normalize_mp4_header(output, &state).await? {
                Some(offset) => Some(offset),
                None => {
                    download
                        .progress
                        .send_modify(|state| state.header_ready = true);
                    None
                }
            }
        } else {
            None
        };
        let start = match (header_offset, state.total) {
            (Some(offset), _) => offset,
            (None, Some(total)) => {
                if state.first_gap(0, total).is_none() {
                    break;
                }
                preferred
                    .take()
                    .filter(|offset| *offset < total && state.available_end(*offset) == *offset)
                    .or_else(|| state.first_gap(0, total))
                    .unwrap()
            }
            (None, None) => state.available_end(0),
        };
        // Bootstrap with only the MP4 header; publish the total before fetching large blocks.
        let mut end = state
            .total
            .map_or(7, |total| (start + DOWNLOAD_CHUNK_BYTES - 1).min(total - 1));
        if let Some(&(next, _)) = state.spans.iter().find(|&&(next, _)| next > start) {
            // Never overwrite verified bytes, especially a normalized moov fetched
            // ahead of the ordinary sequential cache fill.
            end = end.min(next - 1);
        }
        if start > end {
            return Err("MP4 prefix has no verified total length".into());
        }
        match fetch_bytes(meta, output, download, start, end).await {
            Ok(_) => failures = 0,
            Err(FetchError::Expired(status)) if !refreshed => {
                eprintln!("[proxy] track={video_id} HTTP {status}; refreshing URL once");
                *meta = retry_youtube_stream(video_id, meta).await?;
                validate_stream_duration(meta, expected_duration)?;
                refreshed = true;
            }
            Err(FetchError::Retry(reason)) if failures < 5 => {
                failures += 1;
                eprintln!("[proxy] track={video_id} reconnect={failures} byte={start}: {reason}");
                tokio::time::sleep(Duration::from_millis(150 * failures)).await;
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

async fn serve_download(
    socket: &mut TcpStream,
    download: Arc<Download>,
    request: Option<&str>,
    is_head: bool,
    expected_duration: Option<f64>,
) -> Result<(), String> {
    let mut updates = download.progress.subscribe();
    let total = loop {
        let state = updates.borrow_and_update().clone();
        if let Some(reason) = state.error {
            return send_stream_error(socket, StreamError::Upstream(reason)).await;
        }
        if let Some(total) = state.total.filter(|_| state.header_ready) {
            if let Err(reason) = validate_audio_duration(state.duration_seconds, expected_duration)
            {
                return send_stream_error(socket, StreamError::Upstream(reason)).await;
            }
            break total;
        }
        updates.changed().await.map_err(|e| e.to_string())?;
    };
    let range = match request {
        Some(spec) => match ByteRange::parse(spec, total) {
            Some(range) => Some(range),
            None => return send_stream_error(socket, StreamError::Range(Some(total))).await,
        },
        None => None,
    };
    let start = range.map_or(0, |range| range.start);
    let length = range.map_or(total, ByteRange::len);
    let end = start + length;
    send_audio_headers(socket, range, length).await?;
    if is_head {
        return Ok(());
    }
    let mut file = match tokio::fs::File::open(&download.part_path).await {
        Ok(file) => file,
        Err(_) => tokio::fs::File::open(&download.final_path)
            .await
            .map_err(|e| e.to_string())?,
    };
    let mut position = start;
    let mut buf = vec![0; 64 * 1024];
    while position < end {
        let state = updates.borrow_and_update().clone();
        let available = state.available_end(position).min(end);
        if available > position {
            let count = (available - position).min(buf.len() as u64) as usize;
            file.seek(SeekFrom::Start(position))
                .await
                .map_err(|e| e.to_string())?;
            file.read_exact(&mut buf[..count])
                .await
                .map_err(|e| e.to_string())?;
            socket
                .write_all(&buf[..count])
                .await
                .map_err(|e| e.to_string())?;
            position += count as u64;
            continue;
        }
        if let Some(reason) = state.error {
            return Err(reason);
        }
        if state.complete {
            return Err("complete cache is missing requested bytes".into());
        }
        let _ = download.priority.send(position);
        updates.changed().await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
