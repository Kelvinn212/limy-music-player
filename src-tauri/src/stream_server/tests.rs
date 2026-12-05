use super::*;
use std::sync::Mutex as StdMutex;

const VIDEO_ID: &str = "testVideoId";
const PAYLOAD: &[u8] = b"\x00\x00\x00\x14ftypM4A \x00\x00\x00\x00isom";

struct Fixture(Arc<StreamServerCtx>);
impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "limy-stream-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&dir).unwrap();
        Self(Arc::new(StreamServerCtx {
            db_path: dir.join("test.sqlite"),
            img_cache_dir: dir.clone(),
            cache_dir: dir,
        }))
    }
    fn path(&self) -> PathBuf {
        self.0.cache_dir.join(format!("{VIDEO_ID}.m4a"))
    }
    async fn cache(&self, payload: &[u8], duration: Option<f64>) {
        tokio::fs::write(self.path(), payload).await.unwrap();
        tokio::fs::write(
            self.path().with_extension("json"),
            serde_json::to_vec(&CacheMetadata {
                format_version: CACHE_FORMAT_VERSION,
                content_length: payload.len() as u64,
                duration_seconds: duration,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0.cache_dir);
    }
}
async fn connected_pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let (client, server) = tokio::join!(
        TcpStream::connect(listener.local_addr().unwrap()),
        listener.accept()
    );
    (client.unwrap(), server.unwrap().0)
}
fn split_response(bytes: &[u8]) -> (&str, &[u8]) {
    let end = bytes.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    (
        std::str::from_utf8(&bytes[..end]).unwrap(),
        &bytes[end + 4..],
    )
}
async fn upstream(status_headers: &str, payload: &[u8]) -> reqwest::Response {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let response = [
        status_headers.as_bytes(),
        b"\r\nConnection: close\r\n\r\n",
        payload,
    ]
    .concat();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0; 1024];
        socket.read(&mut request).await.unwrap();
        socket.write_all(&response).await.unwrap();
    });
    reqwest::get(format!("http://{addr}/audio")).await.unwrap()
}

#[test]
fn exact_ranges_include_suffix_open_clamped_and_reject_invalid_values() {
    for (request, start, end) in [
        ("bytes=0-1", 0, 1),
        ("bytes=10-", 10, 19),
        ("bytes=-4", 16, 19),
        ("bytes=-50", 0, 19),
        ("bytes=12-999", 12, 19),
        ("bytes=19-19", 19, 19),
    ] {
        assert_eq!(
            ByteRange::parse(request, 20),
            Some(ByteRange {
                start,
                end,
                total: 20
            })
        );
    }
    for request in [
        "bytes=20-",
        "bytes=8-7",
        "bytes=-0",
        "bytes=-",
        "bytes=0-1,3-4",
        "items=0-1",
        "bytes=+1-2",
        "bytes=1-+2",
        "bytes=0-18446744073709551616",
    ] {
        assert_eq!(ByteRange::parse(request, 20), None, "{request}");
    }
    assert!(ByteRange::parse("bytes=0-1", 0).is_none());
}

#[tokio::test]
async fn cached_endpoint_handles_probe_seek_head_full_get_and_unsatisfiable_range() {
    let fixture = Fixture::new();
    fixture.cache(PAYLOAD, Some(237.0)).await;
    for (method, spec, status, span, expected_len, expected_body) in [
        ("GET", "bytes=0-1", "206", "bytes 0-1/20", 2, &PAYLOAD[..2]),
        (
            "GET",
            "bytes=12-",
            "206",
            "bytes 12-19/20",
            8,
            &PAYLOAD[12..],
        ),
        ("GET", "bytes=4-7", "206", "bytes 4-7/20", 4, &PAYLOAD[4..8]),
        (
            "GET",
            "bytes=-4",
            "206",
            "bytes 16-19/20",
            4,
            &PAYLOAD[16..],
        ),
        (
            "HEAD",
            "bytes=12-",
            "206",
            "bytes 12-19/20",
            8,
            &PAYLOAD[..0],
        ),
        ("GET", "bytes=20-", "416", "bytes */20", 0, &PAYLOAD[..0]),
        ("GET", "", "200", "", 20, PAYLOAD),
    ] {
        let (mut client, server) = connected_pair().await;
        let handle = tokio::spawn(handle_client(server, Arc::clone(&fixture.0)));
        client
            .write_all(format!("{method} /stream/{VIDEO_ID}?duration=237 HTTP/1.1\r\n").as_bytes())
            .await
            .unwrap();
        tokio::task::yield_now().await;
        if !spec.is_empty() {
            client
                .write_all(format!("Range: {spec}\r\n").as_bytes())
                .await
                .unwrap();
        }
        client.write_all(b"\r\n").await.unwrap();
        let mut raw = Vec::new();
        client.read_to_end(&mut raw).await.unwrap();
        handle.await.unwrap().unwrap();
        let (head, body) = split_response(&raw);
        assert!(head.starts_with(&format!("HTTP/1.1 {status}")), "{head}");
        for header in [
            "Access-Control-Allow-Origin: *",
            "Accept-Ranges: bytes",
            "Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges",
        ] {
            assert!(head.contains(header), "{head}");
        }
        if status != "416" {
            assert!(head.contains("Content-Type: audio/mp4"));
        }
        assert!(head.contains(&format!("Content-Length: {expected_len}")));
        if !span.is_empty() {
            assert!(head.contains(&format!("Content-Range: {span}")));
        }
        assert_eq!(body, expected_body);
    }
}

#[tokio::test]
async fn rejects_unknown_total_invalid_partial_metadata_encoding_and_wrong_mime() {
    for headers in [
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 2",
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 2\r\nContent-Range: bytes 0-4/20",
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 2\r\nContent-Range: bytes 0-1/*",
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 2\r\nContent-Range: bytes 19-20/20",
        "HTTP/1.1 200 OK\r\nContent-Type: audio/webm",
        "HTTP/1.1 200 OK\r\nContent-Encoding: gzip",
        "HTTP/1.1 200 OK",
    ] {
        assert!(matches!(
            upstream_span(&upstream(headers, b"ab").await, None),
            Err(FetchError::Invalid(_))
        ));
    }
    assert!(matches!(
        upstream_span(&upstream("HTTP/1.1 403 Forbidden", b"").await, None),
        Err(FetchError::Expired(403))
    ));
    assert!(matches!(
        upstream_span(&upstream("HTTP/1.1 410 Gone", b"").await, None),
        Err(FetchError::Expired(410))
    ));
    let response = upstream(
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 2\r\nContent-Range: bytes 0-1/20",
        b"ab",
    )
    .await;
    assert!(
        upstream_span(&response, Some(21)).is_err(),
        "changed representation must never be spliced into a cache"
    );
}

#[tokio::test]
async fn rejects_unverified_truncated_wrong_duration_and_mislabeled_cache() {
    let fixture = Fixture::new();
    tokio::fs::write(fixture.path(), PAYLOAD).await.unwrap();
    assert!(
        cached_m4a(&fixture.path(), None).await.is_none(),
        "legacy cache has no complete marker"
    );
    fixture.cache(PAYLOAD, Some(475.0)).await;
    assert!(cached_m4a(&fixture.path(), Some(237.0)).await.is_none());
    assert!(cached_m4a(&fixture.path(), Some(475.0)).await.is_some());
    tokio::fs::write(
        fixture.path().with_extension("json"),
        br#"{"content_length":20,"duration_seconds":475}"#,
    )
    .await
    .unwrap();
    assert!(
        cached_m4a(&fixture.path(), None).await.is_none(),
        "old fragmented MP4 caches must be normalized again"
    );
    tokio::fs::write(fixture.path(), &PAYLOAD[..10])
        .await
        .unwrap();
    assert!(cached_m4a(&fixture.path(), None).await.is_none());
    fixture
        .cache(b"ID3\x03\x00\x00\x00\x00\x01\x00", None)
        .await;
    assert!(cached_m4a(&fixture.path(), None).await.is_none());
}

#[tokio::test]
async fn cache_replacement_preserves_open_readers_and_allows_cleanup() {
    let fixture = Fixture::new();
    fixture.cache(PAYLOAD, Some(237.0)).await;
    let mut old_reader = tokio::fs::File::open(fixture.path()).await.unwrap();
    let replacement = [PAYLOAD, b"replacement"].concat();
    let (part, mut writer) = CachePart::create(&fixture.0.cache_dir, VIDEO_ID)
        .await
        .unwrap();
    writer.write_all(&replacement).await.unwrap();
    writer.flush().await.unwrap();
    writer.sync_data().await.unwrap();
    drop(writer);
    let mut progressive_reader = tokio::fs::File::open(&part.0).await.unwrap();

    part.commit(
        &fixture.0,
        VIDEO_ID,
        CacheMetadata {
            format_version: CACHE_FORMAT_VERSION,
            content_length: replacement.len() as u64,
            duration_seconds: Some(237.0),
        },
    )
    .await
    .unwrap();
    assert!(!part.0.exists());
    assert_eq!(tokio::fs::read(fixture.path()).await.unwrap(), replacement);
    assert!(cached_m4a(&fixture.path(), Some(237.0)).await.is_some());

    // Windows shares deletion on these handles, so cache clearing must also
    // succeed while playback still owns readers for both representations.
    tokio::fs::remove_file(fixture.path()).await.unwrap();
    tokio::fs::remove_file(fixture.path().with_extension("json"))
        .await
        .unwrap();
    let mut old_bytes = Vec::new();
    old_reader.read_to_end(&mut old_bytes).await.unwrap();
    assert_eq!(old_bytes, PAYLOAD);
    let mut new_bytes = Vec::new();
    progressive_reader
        .read_to_end(&mut new_bytes)
        .await
        .unwrap();
    assert_eq!(new_bytes, replacement);
}

fn mp4_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    [
        (payload.len() as u32 + 8).to_be_bytes().as_slice(),
        kind,
        payload,
    ]
    .concat()
}

fn movie_fixture(version: u8, fragmented: bool) -> (Vec<u8>, Vec<u8>) {
    let duration_box = |kind: &[u8; 4], track: bool, cleared: bool| {
        let duration_offset = match (track, version) {
            (false, 0) => 16,
            (false, _) => 24,
            (true, 0) => 20,
            (true, _) => 28,
        };
        let width = if version == 0 { 4 } else { 8 };
        let mut payload = vec![0x2a; duration_offset + width];
        payload[0] = version;
        payload[duration_offset..].fill(if cleared { 0 } else { 0x17 });
        mp4_box(kind, &payload)
    };
    let movie = |cleared| {
        let mvhd = duration_box(b"mvhd", false, cleared);
        let tkhd = duration_box(b"tkhd", true, cleared);
        let mdhd = duration_box(b"mdhd", false, cleared);
        let mdia = mp4_box(b"mdia", &mdhd);
        let trak = mp4_box(b"trak", &[tkhd, mdia].concat());
        let mvex = if fragmented {
            mp4_box(b"mvex", &[])
        } else {
            vec![]
        };
        mp4_box(b"moov", &[mvhd, trak, mvex].concat())
    };
    (movie(false), movie(true))
}

#[test]
fn fragmented_initial_durations_are_cleared_without_changing_offsets_or_regular_mp4() {
    for version in [0, 1] {
        let (mut fragmented, expected) = movie_fixture(version, true);
        assert_eq!(normalize_fragmented_moov(&mut fragmented).unwrap(), 3);
        assert_eq!(
            fragmented, expected,
            "only three duration fields may change"
        );
        assert_eq!(normalize_fragmented_moov(&mut fragmented).unwrap(), 0);
        let (mut ordinary, _) = movie_fixture(version, false);
        let original = ordinary.clone();
        assert_eq!(normalize_fragmented_moov(&mut ordinary).unwrap(), 0);
        assert_eq!(ordinary, original);
    }
    let (mut malformed, _) = movie_fixture(2, true);
    assert!(normalize_fragmented_moov(&mut malformed).is_err());
    let (mut truncated, _) = movie_fixture(0, true);
    truncated.pop();
    assert!(normalize_fragmented_moov(&mut truncated).is_err());
}

#[test]
fn progress_tracker_never_exposes_sparse_holes() {
    let mut state = DownloadProgress::default();
    state.publish(0, 8);
    state.publish(40, 50);
    state.publish(45, 60);
    assert_eq!(state.available_end(8), 8);
    assert_eq!(state.available_end(41), 60);
    assert_eq!(state.first_gap(0, 100), Some(8));
    state.publish(8, 40);
    assert_eq!(state.spans, vec![(0, 60)]);
    state.publish(60, 100);
    assert_eq!(state.first_gap(0, 100), None);
}

struct FakeCdn {
    meta: ResolvedAudioStream,
    requests: Arc<StdMutex<Vec<(u64, u64)>>>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for FakeCdn {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl FakeCdn {
    async fn start(
        payload: Vec<u8>,
        cap: usize,
        drop_once: bool,
        ignore_range: bool,
        delay_ms: u64,
    ) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let total = payload.len();
        let requests = Arc::new(StdMutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        let task = tokio::spawn(async move {
            let mut dropped = false;
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buf = [0; 2048];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    let size = socket.read(&mut buf).await.unwrap();
                    if size == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..size]);
                }
                let text = String::from_utf8_lossy(&request);
                let requested = text
                    .lines()
                    .find_map(|line| {
                        line.split_once(':')
                            .filter(|(name, _)| name.eq_ignore_ascii_case("range"))
                            .map(|(_, value)| value.trim())
                    })
                    .unwrap();
                let range = ByteRange::parse(requested, total as u64).unwrap();
                recorded.lock().unwrap().push((range.start, range.end));
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                let (start, end, headers) = if ignore_range {
                    (
                        0,
                        total - 1,
                        format!("HTTP/1.1 200 OK\r\nContent-Length: {total}\r\n"),
                    )
                } else {
                    let start = range.start as usize;
                    let end = (range.end as usize).min(start + cap - 1);
                    (start, end, format!("HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{total}\r\n", end - start + 1))
                };
                let header =
                    format!("{headers}Content-Type: audio/mp4\r\nConnection: close\r\n\r\n");
                if socket.write_all(header.as_bytes()).await.is_err() {
                    continue;
                }
                let body_end = if drop_once && !dropped && start >= 8 && end > start + 1024 {
                    dropped = true;
                    start + 1023
                } else {
                    end
                };
                let _ = socket.write_all(&payload[start..=body_end]).await;
            }
        });
        Self {
            meta: ResolvedAudioStream {
                direct_url: format!("http://{addr}/audio"),
                mime_type: "audio/mp4; codecs=\"mp4a.40.2\"".into(),
                content_length: None,
                duration_seconds: Some(237.0),
                request_headers: Default::default(),
                source: "test",
                expires_at: u64::MAX,
            },
            requests,
            task,
        }
    }
}

async fn start_test_download(
    fixture: &Fixture,
    mut meta: ResolvedAudioStream,
) -> (Arc<Download>, tokio::task::JoinHandle<Result<(), String>>) {
    let (part, mut output) = CachePart::create(&fixture.0.cache_dir, VIDEO_ID)
        .await
        .unwrap();
    let (progress, _) = watch::channel(DownloadProgress::default());
    let (priority, mut priorities) = mpsc::unbounded_channel();
    let (cancel, _) = watch::channel(false);
    let (stopped, _) = watch::channel(false);
    let download = Arc::new(Download {
        part_path: part.0.clone(),
        final_path: fixture.path(),
        progress,
        priority,
        cancel,
        stopped,
    });
    let task_download = Arc::clone(&download);
    let ctx = Arc::clone(&fixture.0);
    let task = tokio::spawn(async move {
        let result = download_bytes(
            &mut meta,
            VIDEO_ID,
            Some(237.0),
            &task_download,
            &mut output,
            &mut priorities,
        )
        .await;
        if let Err(reason) = &result {
            task_download
                .progress
                .send_modify(|state| state.error = Some(reason.clone()));
        }
        result?;
        output.flush().await.unwrap();
        let length = task_download.progress.borrow().total.unwrap();
        part.commit(
            &ctx,
            VIDEO_ID,
            CacheMetadata {
                format_version: CACHE_FORMAT_VERSION,
                content_length: length,
                duration_seconds: meta.duration_seconds,
            },
        )
        .await?;
        task_download
            .progress
            .send_modify(|state| state.complete = true);
        task_download.stopped.send_replace(true);
        Ok(())
    });
    (download, task)
}

async fn local_range(download: Arc<Download>, range: Option<&str>) -> Vec<u8> {
    let (mut client, mut server) = connected_pair().await;
    let range = range.map(str::to_string);
    let task = tokio::spawn(async move {
        serve_download(&mut server, download, range.as_deref(), false, Some(237.0)).await
    });
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut raw))
        .await
        .unwrap()
        .unwrap();
    task.await.unwrap().unwrap();
    raw
}

#[tokio::test]
async fn progressive_cache_survives_closed_probe_seeks_and_a_dropped_capped_transfer() {
    let fixture = Fixture::new();
    let mut payload = (0..DOWNLOAD_CHUNK_BYTES as usize * 3)
        .map(|n| (n % 251) as u8)
        .collect::<Vec<_>>();
    payload[..PAYLOAD.len()].copy_from_slice(PAYLOAD);
    payload[20..28].copy_from_slice(b"\x00\x00\x00\x08moov");
    let cdn = FakeCdn::start(payload.clone(), 32 * 1024, true, false, 8).await;
    let (download, writer) = start_test_download(&fixture, cdn.meta.clone()).await;
    let probe = local_range(Arc::clone(&download), Some("bytes=0-1")).await;
    let (headers, body) = split_response(&probe);
    assert!(headers.contains(&format!("Content-Range: bytes 0-1/{}", payload.len())));
    assert_eq!(body, &payload[..2]);
    assert!(
        !download.progress.borrow().complete,
        "probe must finish before the independent download"
    );
    assert!(
        !fixture.path().exists(),
        "partial cache must never be renamed early"
    );
    let tail_start = payload.len() - 64;
    let tail = local_range(Arc::clone(&download), Some(&format!("bytes={tail_start}-"))).await;
    assert_eq!(split_response(&tail).1, &payload[tail_start..]);
    assert!(
        cdn.requests
            .lock()
            .unwrap()
            .iter()
            .take(6)
            .any(|&(start, _)| start == tail_start as u64),
        "seek should prioritize the tail, not wait for the whole file"
    );
    let backwards = local_range(Arc::clone(&download), Some("bytes=4-7")).await;
    assert_eq!(split_response(&backwards).1, &payload[4..8]);
    let whole = local_range(Arc::clone(&download), None).await;
    let (headers, body) = split_response(&whole);
    assert!(headers.starts_with("HTTP/1.1 200"));
    assert!(headers.contains(&format!("Content-Length: {}", payload.len())));
    assert_eq!(body, payload);
    writer.await.unwrap().unwrap();
    assert_eq!(tokio::fs::read(fixture.path()).await.unwrap(), payload);
    assert!(cached_m4a(&fixture.path(), Some(237.0)).await.is_some());
    assert!(
        cdn.requests
            .lock()
            .unwrap()
            .iter()
            .any(|&(start, _)| start == 1044),
        "interrupted body must resume at its first missing byte"
    );
}

#[tokio::test]
async fn upstream_that_ignores_range_is_sliced_without_duplicate_or_missing_bytes() {
    let fixture = Fixture::new();
    let payload = [PAYLOAD, b"\x00\x00\x00\x08moov"].concat();
    let cdn = FakeCdn::start(payload.clone(), 28, false, true, 0).await;
    let (download, writer) = start_test_download(&fixture, cdn.meta.clone()).await;
    let response = local_range(download, Some("bytes=-4")).await;
    let (headers, body) = split_response(&response);
    assert!(headers.contains("Content-Range: bytes 24-27/28"));
    assert!(headers.contains("Content-Length: 4"));
    assert_eq!(body, b"moov");
    writer.await.unwrap().unwrap();
    assert_eq!(tokio::fs::read(fixture.path()).await.unwrap(), payload);
}

#[tokio::test]
async fn capped_mp4_prefix_is_completed_before_exposing_audio_headers() {
    let fixture = Fixture::new();
    let payload = [PAYLOAD, b"\x00\x00\x00\x08moov"].concat();
    let cdn = FakeCdn::start(payload.clone(), 2, false, false, 0).await;
    let (download, writer) = start_test_download(&fixture, cdn.meta.clone()).await;
    let response = local_range(download, Some("bytes=0-1")).await;
    let (headers, body) = split_response(&response);
    assert!(headers.contains("Content-Range: bytes 0-1/28"));
    assert_eq!(body, &PAYLOAD[..2]);
    writer.await.unwrap().unwrap();
    assert_eq!(tokio::fs::read(fixture.path()).await.unwrap(), payload);
}

#[tokio::test]
async fn fragmented_header_is_normalized_before_streaming_and_stays_normalized_in_cache() {
    for movie_at_end in [false, true] {
        let fixture = Fixture::new();
        let (moov, normalized) = movie_fixture(0, true);
        let media = mp4_box(b"mdat", &vec![0x5c; 20 * 1024]);
        let (payload, expected) = if movie_at_end {
            (
                [PAYLOAD, &media, &moov].concat(),
                [PAYLOAD, &media, &normalized].concat(),
            )
        } else {
            (
                [PAYLOAD, &moov, &media].concat(),
                [PAYLOAD, &normalized, &media].concat(),
            )
        };
        let moov_offset = if movie_at_end {
            PAYLOAD.len() + media.len()
        } else {
            PAYLOAD.len()
        };
        let cdn = FakeCdn::start(payload.clone(), 73, false, false, 0).await;
        let (download, writer) = start_test_download(&fixture, cdn.meta.clone()).await;
        let range = format!("bytes={moov_offset}-{}", moov_offset + moov.len() - 1);
        let response = local_range(Arc::clone(&download), Some(&range)).await;
        assert_eq!(
            split_response(&response).1,
            normalized,
            "WebKit must never see initial nonzero fragment durations"
        );
        assert!(
            !download.progress.borrow().complete,
            "the whole media file is not needed to normalize moov"
        );
        writer.await.unwrap().unwrap();
        assert_eq!(
            tokio::fs::read(fixture.path()).await.unwrap(),
            expected,
            "later gap fills must not overwrite the patched moov"
        );
        assert!(cached_m4a(&fixture.path(), Some(237.0)).await.is_some());
    }
}

#[tokio::test]
#[ignore = "live YouTube smoke test; requires network access"]
async fn live_just_a_lil_bit_probe_seeks_and_complete_background_cache() {
    let fixture = Fixture::new();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve(listener, Arc::clone(&fixture.0)));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .unwrap();
    let url = format!("http://{address}/stream/JlR6Isnf6Z8?duration=238");
    let result: Result<(), String> = async {
        let probe = client.get(&url).header("Range", "bytes=0-1").send().await.map_err(|e| e.to_string())?;
        assert_eq!(probe.status(), 206);
        assert_eq!(probe.headers()["content-type"], "audio/mp4");
        assert_eq!(probe.headers()["content-length"], "2");
        let content_range = probe.headers()["content-range"].to_str().unwrap().to_string();
        let total: usize = content_range.strip_prefix("bytes 0-1/").unwrap().parse().unwrap();
        assert!(total > 1_000_000);
        let first_bytes = probe.bytes().await.map_err(|e| e.to_string())?;
        assert_eq!(first_bytes.len(), 2);

        let tail_start = total - 4096;
        let tail = client.get(&url).header("Range", format!("bytes={tail_start}-")).send().await.map_err(|e| e.to_string())?;
        assert_eq!(tail.status(), 206);
        assert_eq!(tail.headers()["content-range"], format!("bytes {tail_start}-{}/{total}", total - 1));
        let tail_bytes = tail.bytes().await.map_err(|e| e.to_string())?;
        assert_eq!(tail_bytes.len(), 4096);
        let backwards = client.get(&url).header("Range", "bytes=4-7").send().await.map_err(|e| e.to_string())?;
        assert_eq!(backwards.status(), 206);
        assert_eq!(backwards.bytes().await.map_err(|e| e.to_string())?.as_ref(), b"ftyp");

        // No active HTTP reader remains while the shared writer completes the file.
        let download = shared_download(&fixture.0, "JlR6Isnf6Z8", Some(238.0)).await?;
        let mut updates = download.progress.subscribe();
        tokio::time::timeout(Duration::from_secs(120), async {
            loop {
                let state = updates.borrow_and_update().clone();
                if let Some(reason) = state.error { return Err(reason); }
                if state.complete { return Ok(()); }
                updates.changed().await.map_err(|e| e.to_string())?;
            }
        }).await.map_err(|e| e.to_string())??;
        let path = fixture.0.cache_dir.join("JlR6Isnf6Z8.m4a");
        assert!(cached_m4a(&path, Some(238.0)).await.is_some());
        let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
        assert_eq!(bytes.len(), total);
        assert_eq!(&bytes[..2], first_bytes.as_ref());
        assert_eq!(&bytes[tail_start..], tail_bytes.as_ref());
        eprintln!("[live-proxy] complete AAC cache bytes={total}; initial probe, forward seek, backward seek and detached download passed");
        Ok(())
    }.await;
    clear_inflight_downloads(&fixture.0.cache_dir).await;
    server.abort();
    result.unwrap();
}
