import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

// Run the production engine with deferred native resolution and a minimal media
// element. Browser decoding/range behavior is verified separately in WKWebView.
const filename = fileURLToPath(new URL('../src/services/audioEngine.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

class MediaElement extends EventTarget {
  paused = true;
  readyState = 0;
  currentTime = 0;
  duration = NaN;
  playbackRate = 1;
  seeking = false;
  ended = false;
  error = null;
  failNextPlay = false;
  style = {};
  attributes = new Map();

  set src(value) { this.setAttribute('src', value); }
  get src() { return this.getAttribute('src') || ''; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  remove() {}
  pause() { this.paused = true; }
  async play() {
    if (this.failNextPlay) {
      this.failNextPlay = false;
      throw new Error('Original recording unavailable');
    }
    this.paused = false;
  }
  load() { this.readyState = 0; this.currentTime = 0; this.duration = NaN; }
  metadata(duration) {
    this.readyState = 1;
    this.duration = duration;
    this.dispatchEvent(new Event('loadedmetadata'));
  }
}

const track = {
  id: 'ytm-abcdefghijk', videoId: 'abcdefghijk', title: 'First', artist: 'Artist',
  duration: 240, source: 'youtube',
};

function fixture({ alternateTracks = [] } = {}) {
  const resolutions = [];
  const media = new MediaElement();
  const modules = {
    './musicService': { searchAllMusic: async () => ({ tracks: alternateTracks }) },
    './nativeBridge': {
      isTauriDesktop: () => true,
      nativePrefetchStreams() {},
      nativeGetStreamServerPort: () => new Promise(resolve => resolutions.push(resolve)),
    },
    './storageService': {
      DEFAULT_DSP_STATE: { eqEnabled: false, eqGains: Array(10).fill(0), speed: 1, pitch: 0, linkSpeedToPitch: false },
      getAudioBlob: async () => null,
    },
  };
  const context = {
    exports: {}, AbortController, URL,
    console: { info() {}, warn() {}, error() {} },
    document: { createElement: () => media, body: { appendChild() {} } },
    window: { addEventListener() {}, setTimeout, clearTimeout },
    navigator: {},
    require(id) {
      if (id.includes('pitch.worklet')) return { default: 'worklet.js' };
      assert.ok(Object.hasOwn(modules, id), `Unexpected production dependency: ${id}`);
      return modules[id];
    },
  };
  vm.runInNewContext(compiled, context, { filename });
  return {
    engine: context.exports.audioEngine,
    media,
    resolutions,
    async waitForResolution(count) {
      for (let i = 0; i < 20 && resolutions.length < count; i++) await Promise.resolve();
      assert.equal(resolutions.length, count, 'engine must reach native stream resolution');
    },
  };
}

test('seek during resolution applies when media metadata arrives', async () => {
  const { engine, media, resolutions, waitForResolution } = fixture();
  const loading = engine.loadAndPlay(track);
  await waitForResolution(1);
  engine.seek(100);
  assert.equal(engine.getCurrentTime(), 100, 'progress reflects the pending seek immediately');
  resolutions[0](1234);
  await loading;
  media.metadata(track.duration);
  assert.equal(media.currentTime, 100);
  media.currentTime = 101;
  assert.equal(engine.getCurrentTime(), 101, 'progress follows media after the seek completes');
});

for (const requested of [100, 999]) {
  test(`pause/resume preserves and clamps a pending ${requested}s seek`, async () => {
    const { engine, media, resolutions, waitForResolution } = fixture();
    const original = engine.loadAndPlay(track);
    await waitForResolution(1);
    engine.seek(requested);
    engine.pause();
    const resumed = engine.togglePlay();
    await waitForResolution(2);
    resolutions[0](1234);
    await original;
    assert.equal(media.getAttribute('src'), null, 'cancelled resolution cannot install its source');
    assert.equal(engine.getCurrentTime(), Math.min(requested, track.duration));
    resolutions[1](1234);
    await resumed;
    media.metadata(track.duration);
    assert.equal(media.currentTime, Math.min(requested, track.duration));
    assert.equal(engine.getSnapshot().isPlaying, true);
  });
}

for (const nextTrack of [track, { ...track, id: 'ytm-lmnopqrstuv', videoId: 'lmnopqrstuv', title: 'Second' }]) {
  test(`explicit ${nextTrack === track ? 'same-track' : 'new-track'} selection clears the old pending seek`, async () => {
    const { engine, media, resolutions, waitForResolution } = fixture();
    const original = engine.loadAndPlay(track);
    await waitForResolution(1);
    engine.seek(100);
    engine.pause();
    const selected = engine.loadAndPlay(nextTrack);
    await waitForResolution(2);
    assert.equal(engine.getCurrentTime(), 0);
    resolutions[1](1234);
    await selected;
    resolutions[0](1234);
    await original;
    media.metadata(nextTrack.duration);
    assert.equal(engine.getSnapshot().currentTrack.id, nextTrack.id);
    assert.equal(media.currentTime, 0);
    assert.equal(engine.getCurrentTime(), 0);
    assert.ok(media.src.includes(nextTrack.videoId));
  });
}

test('missing track metadata can be repaired without changing decoded duration or seek state', async () => {
  const { engine, media, resolutions, waitForResolution } = fixture();
  const loading = engine.loadAndPlay({ ...track, duration: 0 });
  await waitForResolution(1);
  resolutions[0](1234);
  await loading;
  assert.equal(engine.getObservedTrackDuration(), null, 'fallback duration is not decoded metadata');
  media.metadata(240.125);
  assert.equal(engine.getObservedTrackDuration(), 240.125);
  engine.seek(100);
  engine.setTrackDuration('ytm-stale-track', 999);
  assert.equal(engine.getSnapshot().currentTrack.duration, 0, 'stale metadata must not update the next track');
  engine.setTrackDuration(track.id, 240);
  assert.equal(engine.getSnapshot().currentTrack.duration, 240);
  assert.equal(engine.getSnapshot().duration, 240.125, 'decoded source duration stays precise');
  assert.equal(engine.getCurrentTime(), 100);
  engine.setTrackDuration(track.id, 999);
  assert.equal(engine.getSnapshot().currentTrack.duration, 240, 'known catalog metadata is preserved');
});

test('an alternate recording cannot supply metadata for the original video ID', async () => {
  const alternate = { ...track, id: 'ytm-lmnopqrstuv', videoId: 'lmnopqrstuv' };
  const { engine, media, resolutions, waitForResolution } = fixture({ alternateTracks: [alternate] });
  media.failNextPlay = true;
  const loading = engine.loadAndPlay({ ...track, duration: 0 });
  await waitForResolution(1);
  resolutions[0](1234);
  await waitForResolution(2);
  resolutions[1](1234);
  await loading;
  media.metadata(258);
  assert.ok(media.src.includes(alternate.videoId));
  assert.equal(engine.getSnapshot().currentTrack.videoId, track.videoId);
  assert.equal(engine.getSnapshot().duration, 258, 'playback still reflects the decoded source');
  assert.equal(engine.getObservedTrackDuration(), null, 'original catalog metadata stays unmodified');
});
