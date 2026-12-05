import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const filename = fileURLToPath(new URL('../src/services/trackDurationService.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const first = {
  id: 'ytm-abcdefghijk', videoId: 'abcdefghijk', title: 'First', artist: 'Artist',
  source: 'youtube', duration: 0,
};
const second = { ...first, id: 'ytm-lmnopqrstuv', videoId: 'lmnopqrstuv', title: 'Second' };

function fixture({ native = true, resolve = async () => ({}), record = async () => null } = {}) {
  let now = 1_000;
  const requests = [];
  const observations = [];
  const context = {
    exports: {},
    Date: { now: () => now },
    require(id) {
      assert.equal(id, './nativeBridge');
      return {
        isTauriDesktop: () => native,
        async nativeEnrichTrackDurations(videoIds) {
          requests.push([...videoIds]);
          return resolve(videoIds);
        },
        async nativeRecordTrackDuration(videoId, durationSeconds) {
          observations.push({ videoId, durationSeconds });
          return record(videoId, durationSeconds);
        },
      };
    },
  };
  vm.runInNewContext(compiled, context, { filename });
  return { ...context.exports, requests, observations, advance(ms) { now += ms; } };
}

test('concurrent views share one request per video and publish resolved durations', async () => {
  let finish;
  const service = fixture({ resolve: () => new Promise(resolve => { finish = resolve; }) });
  let notifications = 0;
  const unsubscribe = service.subscribeTrackDurations(() => { notifications++; });
  const rows = [first, second];
  const loading = service.enrichMissingTrackDurations([...rows, first]);
  await service.enrichMissingTrackDurations([second, first]);
  assert.deepEqual(service.requests, [[first.videoId, second.videoId]]);
  assert.equal(service.withKnownTrackDurations(rows), rows, 'unresolved rows remain unchanged');
  finish({ [first.videoId]: 209, [second.videoId]: 258 });
  await loading;
  assert.deepEqual(Array.from(service.withKnownTrackDurations(rows), track => track.duration), [209, 258]);
  assert.equal(notifications, 1);
  unsubscribe();
  service.rememberTrackDurations([{ ...first, id: 'local', source: 'local', duration: 21 }]);
  assert.equal(notifications, 1, 'unmounted views are not notified');
});

test('known catalog durations fill older saved copies without fetching or overwriting positive values', async () => {
  const service = fixture();
  const known = { ...first, duration: 280 };
  await service.enrichMissingTrackDurations([first, known]);
  assert.equal(service.requests.length, 0);
  assert.equal(service.withKnownTrackDuration(first).duration, 280);
  const alias = { ...first, id: 'saved-copy', videoId: first.videoId };
  assert.equal(service.withKnownTrackDuration(alias).duration, 280);
  const withoutExplicitId = { ...first, videoId: undefined };
  assert.equal(service.withKnownTrackDuration(withoutExplicitId).duration, 280);
  const positive = { ...first, duration: 281 };
  assert.equal(service.withKnownTrackDuration(positive), positive);
  const rows = [known, positive];
  assert.equal(service.withKnownTrackDurations(rows), rows, 'unchanged arrays retain their React identity');
});

test('missing and invalid results stay unknown; repeated renders cannot flood metadata requests', async () => {
  const service = fixture({ resolve: async () => ({ [first.videoId]: 0, [second.videoId]: NaN }) });
  await service.enrichMissingTrackDurations([first, second]);
  assert.equal(service.withKnownTrackDuration(first), first);
  assert.equal(service.withKnownTrackDuration(second), second);
  await service.enrichMissingTrackDurations([first, second]);
  assert.equal(service.requests.length, 1);
  service.advance(60_000);
  await service.enrichMissingTrackDurations([first, second]);
  assert.equal(service.requests.length, 2, 'missing metadata can be retried after the cooldown');
});

test('only requested YouTube IDs can populate the duration cache', async () => {
  const service = fixture({ resolve: async () => ({ [first.videoId]: 209, [second.videoId]: 258 }) });
  const local = { ...first, id: 'local-audio', source: 'local' };
  await service.enrichMissingTrackDurations([first, local, { ...first, videoId: 'invalid-id' }]);
  assert.deepEqual(service.requests, [[first.videoId]]);
  assert.equal(service.withKnownTrackDuration(second), second);
  assert.equal(service.withKnownTrackDuration(local), local);
});

test('real media metadata persists source seconds and uses the canonical SQLite duration', async () => {
  const service = fixture({ record: async () => 209 });
  await service.recordObservedTrackDuration(first, 209.62);
  assert.deepEqual(service.observations, [{ videoId: first.videoId, durationSeconds: 209 }]);
  assert.equal(service.withKnownTrackDuration(first).duration, 209);
  await service.recordObservedTrackDuration({ ...first, duration: 209 }, 300);
  await service.recordObservedTrackDuration(second, Infinity);
  await service.recordObservedTrackDuration(second, 0);
  assert.equal(service.observations.length, 1, 'known or invalid metadata is not persisted');
});

test('local media metadata updates views without requesting YouTube metadata', async () => {
  const service = fixture();
  const local = { ...first, id: 'local-audio', source: 'local' };
  await service.recordObservedTrackDuration(local, 258.1);
  assert.equal(service.withKnownTrackDuration(local).duration, 258);
  assert.equal(service.observations.length, 0);
  assert.equal(service.withKnownTrackDuration(first), first, 'local files do not share YouTube identity');
});

test('media duration remains usable when native persistence is unavailable', async () => {
  const service = fixture({ record: async () => null });
  await service.recordObservedTrackDuration(first, 280.8);
  assert.equal(service.withKnownTrackDuration(first).duration, 280);
});

test('browser preview uses known durations without invoking desktop enrichment', async () => {
  const service = fixture({ native: false });
  await service.enrichMissingTrackDurations([first, { ...second, duration: 258 }]);
  assert.equal(service.requests.length, 0);
  assert.equal(service.withKnownTrackDuration(first), first);
  assert.equal(service.withKnownTrackDuration(second).duration, 258);
});
