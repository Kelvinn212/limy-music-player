use super::{Song, SourcePlaylist};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{stream, StreamExt};
use reqwest::{redirect, Client, Url};
use scraper::{Html, Selector};
use serde_json::Value;
use std::{collections::HashMap, time::Duration};

const LINK_ERROR: &str = "Enter a public Spotify, Apple Music, or SoundCloud playlist link.";
const PAGE_LIMIT: usize = 16 * 1024 * 1024;
const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

fn short_host(host: &str) -> bool {
    matches!(host, "spotify.link" | "apple.co" | "on.soundcloud.com")
}

fn safe_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            short_host(host)
                || matches!(
                    host,
                    "open.spotify.com"
                        | "api.spotify.com"
                        | "music.apple.com"
                        | "geo.music.apple.com"
                        | "embed.music.apple.com"
                        | "itunes.apple.com"
                        | "soundcloud.com"
                        | "www.soundcloud.com"
                        | "m.soundcloud.com"
                )
        })
}

enum Provider {
    Spotify(String),
    Apple(Url, String),
    SoundCloud(Url),
}

fn provider(url: &Url) -> Option<Provider> {
    if !safe_url(url) {
        return None;
    }
    let parts: Vec<_> = url.path_segments()?.filter(|p| !p.is_empty()).collect();
    let clean_url = || {
        let mut clean = url.clone();
        clean.set_query(None);
        clean.set_fragment(None);
        clean
    };
    match url.host_str()? {
        "open.spotify.com" => {
            let parts = if matches!(parts.first(), Some(&"embed"))
                || parts.first().is_some_and(|p| p.starts_with("intl-"))
            {
                &parts[1..]
            } else {
                &parts[..]
            };
            let ["playlist", id] = parts else { return None };
            (id.len() == 22 && id.bytes().all(|c| c.is_ascii_alphanumeric()))
                .then(|| Provider::Spotify(id.to_string()))
        }
        "music.apple.com" | "geo.music.apple.com" | "embed.music.apple.com" => {
            let (cc, id) = match parts.as_slice() {
                [cc, "playlist", id] | [cc, "playlist", _, id] => (*cc, *id),
                _ => return None,
            };
            if cc.len() != 2
                || !cc.bytes().all(|c| c.is_ascii_alphabetic())
                || !id.strip_prefix("pl.").is_some_and(|id| {
                    !id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
            {
                return None;
            }
            let mut page = clean_url();
            page.set_host(Some("music.apple.com")).ok()?;
            Some(Provider::Apple(page, cc.into()))
        }
        "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com"
            if matches!(parts.as_slice(), [_, "sets", _]) =>
        {
            let mut page = clean_url();
            page.set_host(Some("soundcloud.com")).ok()?;
            Some(Provider::SoundCloud(page))
        }
        _ => None,
    }
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent(WEB_UA)
        .timeout(Duration::from_secs(15))
        .redirect(redirect::Policy::custom(|attempt| {
            if safe_url(attempt.url()) && attempt.previous().len() < 8 {
                attempt.follow()
            } else {
                attempt.error("Unsupported playlist redirect")
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

async fn get_text(request: reqwest::RequestBuilder) -> Result<String, String> {
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach the playlist provider: {}", e.without_url()))?
        .error_for_status()
        .map_err(|e| {
            format!(
                "Playlist provider returned {}",
                e.status()
                    .map(|code| code.to_string())
                    .unwrap_or_else(|| "an error".into())
            )
        })?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        if bytes.len().saturating_add(chunk.len()) > PAGE_LIMIT {
            return Err("The provider's playlist page is too large to read.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes)
        .map_err(|_| "The provider returned unreadable playlist metadata.".into())
}

pub(super) async fn extract(link: &str) -> Result<SourcePlaylist, String> {
    let mut url = Url::parse(link.trim()).map_err(|_| LINK_ERROR.to_string())?;
    let client = http_client()?;
    if safe_url(&url) && url.host_str().is_some_and(short_host) {
        url = client
            .get(url)
            .send()
            .await
            .map_err(|_| LINK_ERROR.to_string())?
            .url()
            .clone();
    }
    match provider(&url).ok_or_else(|| LINK_ERROR.to_string())? {
        Provider::Spotify(id) => spotify(&client, &id).await,
        Provider::Apple(url, country) => apple(&client, url, &country).await,
        Provider::SoundCloud(url) => soundcloud(&client, url).await,
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn image(value: &str) -> Option<String> {
    Url::parse(value)
        .ok()
        .filter(|url| url.scheme() == "https")
        .map(Into::into)
}

fn script(doc: &Html, selector: &str) -> Option<String> {
    Some(
        doc.select(&Selector::parse(selector).ok()?)
            .next()?
            .inner_html(),
    )
}

fn json_script(doc: &Html, selector: &str) -> Option<Value> {
    serde_json::from_str(&script(doc, selector)?).ok()
}

fn meta(doc: &Html, key: &str) -> Option<String> {
    let sel = Selector::parse(&format!(r#"meta[property="{key}"], meta[name="{key}"]"#)).ok()?;
    Some(doc.select(&sel).next()?.value().attr("content")?.to_owned())
}

struct SpotifyEmbed {
    playlist: SourcePlaylist,
    token: Option<String>,
    item_count: usize,
}

fn spotify_embed(html: &str) -> Result<SpotifyEmbed, String> {
    let doc = Html::parse_document(html);
    let error =
        || "Spotify did not publish this playlist. Check that its link is public.".to_string();
    let data = json_script(&doc, "script#__NEXT_DATA__").ok_or_else(error)?;
    let entity = data
        .pointer("/props/pageProps/state/data/entity")
        .filter(|e| e["type"] == "playlist")
        .ok_or_else(error)?;
    let items = entity["trackList"].as_array().ok_or_else(error)?;
    let songs = items
        .iter()
        .filter(|t| text(&t["uri"]).starts_with("spotify:track:"))
        .filter_map(|track| {
            Song::new(
                text(&track["title"]),
                text(&track["subtitle"]),
                track["duration"].as_u64().unwrap_or(0),
            )
        })
        .collect();
    let artwork = list(&entity["coverArt"]["sources"])
        .iter()
        .filter_map(|src| image(text(&src["url"])))
        .next();
    Ok(SpotifyEmbed {
        playlist: SourcePlaylist {
            title: entity["name"]
                .as_str()
                .or_else(|| entity["title"].as_str())
                .ok_or_else(error)?
                .into(),
            artwork,
            songs,
            total: items.len(),
            warnings: vec![],
        },
        token: data
            .pointer("/props/pageProps/state/settings/session/accessToken")
            .and_then(Value::as_str)
            .map(String::from),
        item_count: items.len(),
    })
}

fn spotify_total(html: &str, id: &str) -> Option<usize> {
    let doc = Html::parse_document(html);
    let encoded = script(&doc, "script#initialState")?;
    let state: Value = serde_json::from_slice(&STANDARD.decode(encoded.trim()).ok()?).ok()?;
    state["entities"]["items"][format!("spotify:playlist:{id}")]["content"]["totalCount"]
        .as_u64()
        .and_then(|n| n.try_into().ok())
}

struct SpotifyPage {
    songs: Vec<Song>,
    entries: usize,
    total: Option<usize>,
    has_next: bool,
}

fn spotify_page(body: &str) -> Option<SpotifyPage> {
    let data: Value = serde_json::from_str(body).ok()?;
    let items = data["items"].as_array()?;
    let songs = items
        .iter()
        .filter_map(|row| {
            let track = row.get("item").or_else(|| row.get("track"))?;
            if track["type"] != "track" {
                return None;
            }
            let artist = list(&track["artists"])
                .iter()
                .filter_map(|a| a["name"].as_str())
                .collect::<Vec<_>>()
                .join(", ");
            Song::new(
                text(&track["name"]),
                &artist,
                track["duration_ms"].as_u64().unwrap_or(0),
            )
        })
        .collect();
    Some(SpotifyPage {
        songs,
        entries: items.len(),
        total: data["total"].as_u64().and_then(|n| n.try_into().ok()),
        has_next: data["next"].as_str().is_some(),
    })
}

async fn spotify(client: &Client, id: &str) -> Result<SourcePlaylist, String> {
    let (embed, web) = tokio::join!(
        get_text(client.get(format!("https://open.spotify.com/embed/playlist/{id}"))),
        get_text(client.get(format!("https://open.spotify.com/playlist/{id}")))
    );
    let SpotifyEmbed {
        mut playlist,
        token,
        item_count,
    } = spotify_embed(&embed?)?;
    let mut reported = web.ok().and_then(|html| spotify_total(&html, id));
    if let Some(total) = reported {
        playlist.total = total.max(item_count);
    }
    if reported.map_or(item_count < 100, |total| item_count >= total) {
        return Ok(playlist);
    }

    let mut offset = item_count;
    let mut complete = false;
    if let Some(token) = token {
        // Each URL is built locally to keep the public embed session scoped to Spotify's API.
        loop {
            let req = client
                .get(format!("https://api.spotify.com/v1/playlists/{id}/items"))
                .query(&[("offset", offset), ("limit", 50)])
                .bearer_auth(&token);
            let page = match get_text(req).await {
                Ok(body) => spotify_page(&body),
                Err(_) => None,
            };
            let Some(page) = page else { break };
            if let Some(total) = page.total {
                reported = Some(total);
            }
            playlist.songs.extend(page.songs);
            offset += page.entries;
            playlist.total = offset.max(reported.unwrap_or(0));
            if !page.has_next {
                complete = true;
                break;
            }
            if page.entries == 0 {
                break;
            }
        }
    }
    if !complete && reported.is_none() {
        playlist.warnings.push(format!(
            "Spotify exposed the first {offset} entries and could not confirm the full length."
        ));
    }
    Ok(playlist)
}

struct ApplePage {
    playlist: SourcePlaylist,
    order: Vec<(String, Option<Song>)>,
}

fn apple_page(html: &str) -> Result<ApplePage, String> {
    let doc = Html::parse_document(html);
    let error = || {
        "Apple Music did not publish tracks for this playlist. Check that the link is public."
            .to_string()
    };
    let state = json_script(&doc, "script#serialized-server-data").unwrap_or_default();
    let sections = state
        .pointer("/data/0/data/sections")
        .and_then(Value::as_array);
    let schema = json_script(&doc, r#"script[id="schema:music-playlist"]"#).unwrap_or_default();
    let header = sections
        .into_iter()
        .flatten()
        .find(|s| s["itemKind"] == "containerDetailHeaderLockup")
        .and_then(|s| s.pointer("/items/0"));
    let title = schema["name"]
        .as_str()
        .or_else(|| header.and_then(|v| v["title"].as_str()))
        .ok_or_else(error)?
        .into();
    let mut locked = Vec::new();
    for section in sections
        .into_iter()
        .flatten()
        .filter(|s| s["itemKind"] == "trackLockup")
    {
        for track in list(&section["items"]) {
            let id = track
                .pointer("/contentDescriptor/identifiers/storeAdamID")
                .map(|id| {
                    id.as_str()
                        .map(String::from)
                        .unwrap_or_else(|| id.to_string())
                })
                .unwrap_or_default();
            let song = Song::new(
                text(&track["title"]),
                text(&track["artistName"]),
                track["duration"].as_u64().unwrap_or_default(),
            );
            locked.push((id, song));
        }
    }
    let mut order = Vec::new();
    if list(&schema["track"]).len() > locked.len() || locked.is_empty() {
        let map: HashMap<_, _> = locked.iter().cloned().collect();
        for track in list(&schema["track"]) {
            let url = Url::parse(text(&track["url"])).ok();
            let id = url
                .as_ref()
                .and_then(|url| {
                    url.query_pairs()
                        .find(|(k, _)| k == "i")
                        .map(|(_, v)| v.into_owned())
                        .or_else(|| url.path_segments()?.next_back().map(String::from))
                })
                .unwrap_or_default();
            let song =
                map.get(&id).cloned().flatten().or_else(|| {
                    Song::new(text(&track["name"]), text(&track["byArtist"]["name"]), 0)
                });
            order.push((id, song));
        }
    } else {
        order = locked;
    }
    let total = schema["numTracks"]
        .as_u64()
        .or_else(|| header.and_then(|h| h["trackCount"].as_u64()))
        .or_else(|| meta(&doc, "music:song_count").and_then(|count| count.parse().ok()))
        .unwrap_or_default() as usize;
    let artwork = meta(&doc, "og:image").and_then(|url| image(&url));
    let playlist = SourcePlaylist {
        title,
        artwork,
        songs: vec![],
        total: total.max(order.len()),
        warnings: vec![],
    };
    Ok(ApplePage { playlist, order })
}

async fn apple(client: &Client, url: Url, country: &str) -> Result<SourcePlaylist, String> {
    let html = get_text(client.get(url)).await?;
    let ApplePage {
        mut playlist,
        order,
    } = apple_page(&html)?;
    let missing: Vec<_> = order
        .iter()
        .filter(|(id, s)| s.is_none() && !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit()))
        .map(|(id, _)| id.as_str())
        .collect();
    let mut lookup = HashMap::new();
    for batch in missing.chunks(100) {
        let req = client.get("https://itunes.apple.com/lookup").query(&[
            ("id", batch.join(",").as_str()),
            ("country", country),
            ("entity", "song"),
            ("limit", "200"),
        ]);
        let Ok(body) = get_text(req).await else {
            continue;
        };
        let Ok(data) = serde_json::from_str::<Value>(&body) else {
            continue;
        };
        for track in list(&data["results"]) {
            if let (Some(id), Some(song)) = (
                track["trackId"].as_u64(),
                Song::new(
                    text(&track["trackName"]),
                    text(&track["artistName"]),
                    track["trackTimeMillis"].as_u64().unwrap_or(0),
                ),
            ) {
                lookup.insert(id.to_string(), song);
            }
        }
    }
    playlist.songs = order
        .into_iter()
        .filter_map(|(id, song)| song.or_else(|| lookup.get(&id).cloned()))
        .collect();
    Ok(playlist)
}

fn soundcloud_song(
    title: &str,
    author: &str,
    metadata_artist: Option<&str>,
    millis: u64,
) -> Option<Song> {
    // Label uploads commonly use "Performer - Recording" as the public title.
    let (artist, title) = title
        .split_once(" - ")
        .or_else(|| title.split_once(" – "))
        .map(|(artist, title)| (metadata_artist.unwrap_or(artist), title))
        .unwrap_or((metadata_artist.unwrap_or(author), title));
    Song::new(title, artist, millis)
}

fn soundcloud_page(
    html: &str,
) -> Result<(SourcePlaylist, Vec<(Option<u64>, Option<Song>)>), String> {
    let doc = Html::parse_document(html);
    let hydrate = doc
        .select(&Selector::parse("script").unwrap())
        .find_map(|script| {
            let code = script.inner_html();
            let (_, after) = code.split_once("window.__sc_hydration")?;
            let json = after.trim_start().strip_prefix('=')?.trim_start();
            serde_json::Deserializer::from_str(json)
                .into_iter::<Value>()
                .next()?
                .ok()
        });
    let data = hydrate
        .as_ref()
        .and_then(Value::as_array)
        .and_then(|rows| rows.iter().find(|r| r["hydratable"] == "playlist"))
        .map(|row| &row["data"])
        .ok_or("SoundCloud did not publish this set. Check that the playlist is public.")?;
    let title = data["title"]
        .as_str()
        .ok_or("SoundCloud did not provide a playlist title.")?
        .into();
    let order: Vec<_> = list(&data["tracks"])
        .iter()
        .map(|track| {
            let song = soundcloud_song(
                text(&track["title"]),
                text(&track["user"]["username"]),
                track
                    .pointer("/publisher_metadata/artist")
                    .and_then(Value::as_str),
                track["duration"].as_u64().unwrap_or(0),
            );
            (track["id"].as_u64(), song)
        })
        .collect();
    let artwork = image(text(&data["artwork_url"]))
        .or_else(|| meta(&doc, "og:image").and_then(|u| image(&u)));
    let total = (data["track_count"].as_u64().unwrap_or(0) as usize).max(order.len());
    Ok((
        SourcePlaylist {
            title,
            artwork,
            songs: vec![],
            total,
            warnings: vec![],
        },
        order,
    ))
}

async fn soundcloud(client: &Client, url: Url) -> Result<SourcePlaylist, String> {
    let html = get_text(client.get(url)).await?;
    let (mut playlist, order) = soundcloud_page(&html)?;
    playlist.songs = stream::iter(order)
        .map(|(id, song)| async move {
            if song.is_some() {
                return song;
            }
            let track_url = format!("https://api.soundcloud.com/tracks/{}", id?);
            let req = client
                .get("https://soundcloud.com/oembed")
                .query(&[("format", "json"), ("url", &track_url)]);
            let json: Value = serde_json::from_str(&get_text(req).await.ok()?).ok()?;
            let author = json["author_name"].as_str()?;
            let raw = json["title"].as_str()?;
            let title = raw.strip_suffix(&format!(" by {author}")).unwrap_or(raw);
            soundcloud_song(title, author, None, 0)
        })
        .buffered(5)
        .filter_map(|song| async { song })
        .collect()
        .await;
    Ok(playlist)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_supported_links_only_and_drops_query_strings() {
        let parse = |s| provider(&Url::parse(s).unwrap());
        assert!(matches!(
            parse("https://open.spotify.com/intl-en/playlist/37i9dQZF1DXcBWIGoYBM5M?si=share"),
            Some(Provider::Spotify(_))
        ));
        assert!(matches!(
            parse("https://music.apple.com/us/playlist/title/pl.u-123"),
            Some(Provider::Apple(..))
        ));
        assert!(
            matches!(parse("https://music.apple.com/us/playlist/my-playlist/pl.a1b2"), Some(Provider::Apple(_, cc)) if cc=="us")
        );
        assert!(
            matches!(parse("https://m.soundcloud.com/artist/sets/list?si=share"), Some(Provider::SoundCloud(url)) if url.as_str()=="https://soundcloud.com/artist/sets/list")
        );
        for invalid in [
            "https://soundcloud.com/artist/track",
            "https://music.apple.com/us/album/title/1234",
            "https://evil.example/artist/sets/list",
            "https://soundcloud.com@other.example/artist/sets/list",
            "http://soundcloud.com/artist/sets/list",
        ] {
            assert!(parse(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn spotify_embed_and_continuation_count_unavailable_entries() {
        let entity = json!({"name":"A Mix", "type":"playlist", "coverArt":{"sources":[{"url":"https://cover.example/1.jpg"}]}, "trackList":[
            {"uri":"spotify:track:first","title":"First","subtitle":"Artist","duration":123000},
            {"uri":"spotify:episode:one","title":"Episode","subtitle":"Host"}
        ]});
        let html = format!(
            "<script id='__NEXT_DATA__'>{}</script>",
            json!({"props":{"pageProps":{"state":{"data":{"entity":entity}}}}})
        );
        let embed = spotify_embed(&html).unwrap();
        assert_eq!(embed.item_count, 2);
        assert_eq!(embed.playlist.songs.len(), 1);
        assert_eq!(embed.playlist.songs[0].seconds, 123);
        let initial = STANDARD.encode(
            json!({"entities":{"items":{"spotify:playlist:id":{"content":{"totalCount":6}}}}})
                .to_string(),
        );
        assert_eq!(
            spotify_total(
                &format!("<script id='initialState'>{initial}</script>"),
                "id"
            ),
            Some(6)
        );
        let full = json!({"type":"track","name":"Second","artists":[{"name":"A"},{"name":"B"}],"duration_ms":97000});
        let page = spotify_page(&json!({"items":[{"track":full},{"item":null}],"next":"https://api.spotify.com/next","total":6}).to_string()).unwrap();
        assert_eq!(
            (page.entries, page.total, page.has_next),
            (2, Some(6), true)
        );
        assert_eq!(page.songs.len(), 1);
        assert_eq!(page.songs[0].artist, "A, B");
    }

    #[test]
    fn apple_schema_restores_order_and_uses_locked_artist_metadata() {
        let schema = json!({"name":"Apple Mix", "numTracks":3, "track":[
            {"url":"https://music.apple.com/us/album/foo/9?i=2","name":"Second","byArtist":{"name":"Guest"}},
            {"url":"https://music.apple.com/us/song/first/1","name":"First"},
            {"url":"https://music.apple.com/us/song/third/3","name":"Third"}
        ]});
        let state = json!({"data":[{"data":{"sections":[{"itemKind":"trackLockup","items":[{"title":"First","artistName":"Main","duration":97000,"contentDescriptor":{"identifiers":{"storeAdamID":"1"}}}]}]}}]});
        let html = format!(
            r#"<meta property="og:image" content="https://cover.example/x"><script id="schema:music-playlist">{schema}</script><script id="serialized-server-data">{state}</script>"#
        );
        let page = apple_page(&html).unwrap();
        assert_eq!(page.playlist.title, "Apple Mix");
        assert_eq!(page.playlist.total, 3);
        assert_eq!(
            page.order
                .iter()
                .map(|(id, _)| id.as_str())
                .collect::<Vec<_>>(),
            ["2", "1", "3"]
        );
        assert_eq!(page.order[1].1.as_ref().unwrap().seconds, 97);
        assert!(page.order[2].1.is_none());
    }

    #[test]
    fn soundcloud_hydration_preserves_sparse_track_ids_and_artist_credits() {
        let state = json!([{"hydratable":"playlist","data":{"title":"My Set","track_count":3,"tracks":[
            {"id":8}, {"id":5,"title":"Artist - Recording","user":{"username":"Label"},"duration":60000},
            {"id":9,"title":"Untitled","user":{"username":"Uploader"},"publisher_metadata":{"artist":"Composer"}}
        ]}}]);
        let html = format!("<script>window.__sc_hydration = {state}; var done=true;</script>");
        let (playlist, order) = soundcloud_page(&html).unwrap();
        assert_eq!(playlist.total, 3);
        assert_eq!(order[0].0, Some(8));
        assert!(order[0].1.is_none());
        assert_eq!(order[1].1.as_ref().unwrap().title, "Recording");
        assert_eq!(order[2].1.as_ref().unwrap().artist, "Composer");
        assert!(soundcloud_page("<html></html>").is_err());
    }
}
