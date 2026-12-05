import assert from 'node:assert/strict';

// Exercise the production render callback with the real vendored WASM.
let Processor;
globalThis.AudioWorkletProcessor = class {
  port = { postMessage: message => this.messages.push(message) };
  messages = [];
};
globalThis.registerProcessor = (name, implementation) => {
  assert.equal(name, 'limy-pitch');
  Processor = implementation;
};
await import('../src/audio/pitch.worklet.js');

const frames = 128;
const sine = (frequency, position) => 0.4 * Math.sin(2 * Math.PI * frequency * position / sampleRate);
const identicalStereo = position => [sine(440, position), sine(440, position)];
const distinctStereo = position => [sine(330, position), sine(700, position)];

function frequencyOf(samples) {
  const crossings = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      crossings.push(i - 1 - samples[i - 1] / (samples[i] - samples[i - 1]));
    }
  }
  assert.ok(crossings.length > 2, 'a pitched channel must contain a periodic signal');
  return (crossings.length - 1) * sampleRate / (crossings.at(-1) - crossings[0]);
}

function stereoCoherence([left, right]) {
  let leftEnergy = 0;
  let rightEnergy = 0;
  let dot = 0;
  let errorEnergy = 0;
  for (let i = 0; i < left.length; i++) {
    leftEnergy += left[i] ** 2;
    rightEnergy += right[i] ** 2;
    dot += left[i] * right[i];
    errorEnergy += (left[i] - right[i]) ** 2;
  }
  return {
    rmsError: Math.sqrt(errorEnergy / left.length),
    relativeRmsError: Math.sqrt(errorEnergy / leftEnergy),
    correlation: dot / Math.sqrt(leftEnergy * rightEnergy),
  };
}

for (const rate of [44100, 48000]) {
  globalThis.sampleRate = rate;
  const processor = new Processor();
  for (let i = 0; i < 200 && !processor.wasm && !processor.failed; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(processor.failed, false, JSON.stringify(processor.messages));
  assert.ok(processor.wasm, 'WASM must initialize');
  let wasmCalls = 0;
  const processWasm = processor.wasm._process;
  processor.wasm._process = (...args) => { wasmCalls++; return processWasm(...args); };
  let position = 0;

  const render = (pitch, bypass, signal = identicalStereo) => {
    const input = [new Float32Array(frames), new Float32Array(frames)];
    for (let i = 0; i < frames; i++) {
      const samples = signal(position + i);
      input[0][i] = samples[0];
      input[1][i] = samples[1];
    }
    position += frames;
    const output = [new Float32Array(frames), new Float32Array(frames)];
    assert.equal(processor.process([input], [output], {
      semitones: new Float32Array([pitch]), bypass: new Float32Array([bypass]),
    }), true);
    for (const channel of output) assert.ok(channel.every(Number.isFinite), 'finite output on both channels');
    return { input, output };
  };

  for (let i = 0; i < 50; i++) {
    const { input, output } = render(0, 1, distinctStereo);
    assert.deepEqual(output, input, 'bypass must copy exact float samples on both channels');
  }
  assert.equal(wasmCalls, 0, 'bypass must not run WASM processing');

  for (const [pitch, expected] of [[-12, 220], [12, 880], [3, 440 * 2 ** (3 / 12)]]) {
    const samples = [[], []];
    let silentBlocks = 0;
    let maxStereoError = 0;
    for (let i = 0; i < 1000; i++) {
      const { output } = render(pitch, 0);
      for (let c = 0; c < 2; c++) {
        if (Math.max(...output[c].map(Math.abs)) < 0.0001) silentBlocks++;
        if (i >= 500) samples[c].push(...output[c]);
      }
      // The first activation also replaces the preceding distinct-stereo dry
      // history. Measure identical-channel coherence after that warmup/fade.
      if (i >= 100) {
        for (let j = 0; j < frames; j++) {
          maxStereoError = Math.max(maxStereoError, Math.abs(output[0][j] - output[1][j]));
        }
      }
    }
    const frequencies = samples.map(frequencyOf);
    for (const frequency of frequencies) {
      assert.ok(Math.abs(frequency - expected) < 2, `${rate} Hz, pitch ${pitch}: expected ${expected}, got ${frequency}`);
    }
    assert.equal(silentBlocks, 0, 'pitch transitions must not insert silent render blocks on either channel');

    // Signalsmith 1.3.2 uses different phase normalization/noise-floor paths
    // for the strongest spectral channel and the channels locked to it. Even
    // identical input therefore has small residuals in the bare WASM itself:
    // measured max ~2.7e-4, relative RMS ~1.1e-4, correlation >0.99999999.
    // Assert coherence quantitatively; pointwise equality incorrectly rejects
    // that algorithm, while the strict bypass equality above remains required.
    const coherence = stereoCoherence(samples);
    assert.ok(maxStereoError < 0.001, `stereo peak residual ${maxStereoError}`);
    assert.ok(coherence.relativeRmsError < 0.0003, `stereo relative RMS residual ${coherence.relativeRmsError}`);
    assert.ok(coherence.correlation > 0.9999999, `stereo correlation ${coherence.correlation}`);
    console.log(`${rate} Hz, pitch ${pitch} st: ${frequencies.map(f => f.toFixed(2)).join('/')} Hz; stereo max=${maxStereoError.toExponential(2)}, RMS=${coherence.rmsError.toExponential(2)}, correlation=${coherence.correlation.toFixed(10)}; no silent blocks`);
  }

  // Distinct frequencies catch copied, mixed, swapped or misaligned channels
  // which an identical-input coherence test alone cannot detect.
  const separateSamples = [[], []];
  for (let i = 0; i < 1000; i++) {
    const { output } = render(7, 0, distinctStereo);
    if (i >= 500) for (let c = 0; c < 2; c++) separateSamples[c].push(...output[c]);
  }
  for (const [c, original] of [330, 700].entries()) {
    const frequency = frequencyOf(separateSamples[c]);
    const expected = original * 2 ** (7 / 12);
    assert.ok(Math.abs(frequency - expected) < 2, `channel ${c}: expected ${expected}, got ${frequency}`);
  }

  for (let i = 0; i < 100; i++) render(0, 1, distinctStereo);
  const callsAfterFade = wasmCalls;
  for (let i = 0; i < 50; i++) {
    const { input, output } = render(0, 1, distinctStereo);
    assert.deepEqual(output, input, 'returning to bypass must copy exact float samples on both channels');
  }
  assert.equal(wasmCalls, callsAfterFade, 'WASM must stop after the bypass crossfade');
  assert.equal(processor.failed, false, JSON.stringify(processor.messages));
  console.log(`${rate} Hz: independent stereo channels, exact bypass before/after pitch and zero bypass DSP calls passed.`);
}
