# Limy

A desktop music player for macOS and Windows, built with Tauri 2, Rust, React, TypeScript, and SQLite.

## Features

- API-key-free YouTube Music search and stream resolution, with a `yt-dlp` fallback. AAC/M4A audio runs through a local HTTP proxy with byte-range seeking and a progressive disk cache.
- Synchronized lyrics, with word timing when available, plus artwork, playlists, queue controls, and locally saved preferences.
- A 10-band equalizer and Speed/Pitch controls: 0.5–2× speed, ±12 semitones, and a linked mode where speed changes pitch like a record player. Pitch transitions are smoothed in an AudioWorklet using Signalsmith Stretch; neutral pitch bypasses that processor.
- Public playlist imports from Spotify, Apple Music, and SoundCloud. Imports read playlist metadata and match tracks to playable YouTube Music recordings.
- A responsive desktop interface with light/dark themes, artwork colors, keyboard controls, and reduced-motion support.

Streaming and imports depend on provider availability, region, network access, and matching quality. They do not use Spotify, Apple Music, or SoundCloud accounts to stream those services' audio. Lyrics and exact recording matches are not available for every track. Speed changes use the system webview's media engine; timing, latency, and audible artifacts can vary by platform and material, particularly at extreme settings.

## Prerequisites

- **Node.js 20 or 22** and npm.
- **Rust stable**, installed through [rustup](https://rustup.rs/).
- A recent [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation) installation for fallback stream resolution. Keep it updated when provider changes break extraction. Install it on `PATH`; macOS also checks the standard Homebrew and `~/.local/bin` locations. Local development can use `.bin/yt-dlp` (or `.bin/yt-dlp.exe` on Windows). It is not bundled into release installers.
- **macOS:** Xcode Command Line Tools (`xcode-select --install`). Homebrew users can install the extractor with `brew install yt-dlp`.
- **Windows:** Microsoft C++ Build Tools with the **Desktop development with C++** workload and Windows SDK, the Rust MSVC toolchain, and Microsoft Edge WebView2 Runtime.

See the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/) for current OS and toolchain requirements.

## Develop

Run these commands in the project folder:

```sh
npm install
npm run tauri dev
```

The native development command starts Vite and the Rust backend together. `npm run dev` starts only the browser preview, which does not provide every native feature.

## Build and check

```sh
npm run tauri build
```

Build on the target operating system. Bundles are written beneath `src-tauri/target/release/bundle/` (or `src-tauri/target/<target>/release/bundle/` when an explicit Rust target is selected). macOS produces an app and DMG; Windows produces NSIS and MSI installers.

```sh
npm run build
npm run test:audio
npm run test:audio-engine
npm run test:durations
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

Network-dependent Rust diagnostics are ignored by default. The regular tests use local fixtures for range requests, cache integrity, duration validation, and audio engine behavior.

## Releases

The [release workflow](.github/workflows/release.yml) runs when a `v*` tag is pushed. Keep the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` aligned, then tag that commit as `v<version>` (for example, `v1.0.0`). Manual dispatch requires an existing tag and builds that tag's commit.

The workflow tests and builds on `macos-latest` for Apple Silicon (`aarch64-apple-darwin`) and `windows-latest` for x64 (`x86_64-pc-windows-msvc`). It uploads the macOS app archive/DMG and Windows NSIS/MSI installers to the same published GitHub release. Each platform’s installers appear as its build completes. Intel Mac and Windows ARM installers are not part of this matrix.

Signing and macOS notarization are not configured. These builds are unsigned; public distribution should add the appropriate Apple and Windows signing credentials. CI configuration is included here, but a successful local macOS build does not verify Windows runtime playback.

## Source layout

- `src/` — React interface, playback controller, equalizer, and pitch worklet.
- `src-tauri/` — native app, resolver, streaming/cache server, SQLite storage, and platform configuration.
- `server/` — browser development middleware.
- `scripts/` — audio engine and worklet checks.

Signalsmith Stretch is distributed under the MIT license; its notice is in [`src/audio/vendor/LICENSE.signalsmith.txt`](src/audio/vendor/LICENSE.signalsmith.txt).
