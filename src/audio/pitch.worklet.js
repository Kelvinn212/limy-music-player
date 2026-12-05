import createSignalsmith from './vendor/signalsmith-wasm.js';

// One permanent stereo processor. Speed belongs to the media element; this
// processor only transposes. Parameter changes never flush or rebuild the DSP.
class LimyPitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'semitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.wasm = null;
    this.failed = false;
    this.pitch = 0;
    this.mix = 0;
    this.processing = false;
    this.warmup = 0;
    createSignalsmith().then(wasm => {
      wasm._main();
      wasm._presetDefault(2, sampleRate);
      this.latency = wasm._inputLatency() + wasm._outputLatency();
      this.capacity = Math.max(128, this.latency);
      this.pointer = wasm._setBuffers(2, this.capacity);
      this.wasm = wasm;
      this.port.postMessage({ type: 'ready', latency: this.latency / sampleRate });
    }).catch(error => this.fail(error));
  }

  fail(error) {
    this.failed = true;
    this.mix = 0;
    this.port.postMessage({ type: 'error', message: String(error) });
  }

  dry(input, output) {
    for (let c = 0; c < output.length; c++) {
      const channel = input[c] || input[0];
      if (channel) output[c].set(channel);
      else output[c].fill(0);
    }
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0] || [];
    const output = outputs[0];
    if (!output?.length) return true;
    const frames = output[0].length;
    const bypass = parameters.bypass[0] >= 0.5;
    // Exact sample copy, with no WASM processing, in both zero-pitch modes.
    if (!this.wasm || this.failed || (bypass && this.mix === 0)) {
      this.processing = false;
      this.dry(input, output);
      return true;
    }
    try {
      if (!this.processing) {
        this.processing = true;
        // Replace old overlap history with current input while dry stays audible.
        this.warmup = this.latency;
      }
      const targetPitch = parameters.semitones[0];
      this.pitch += (targetPitch - this.pitch) * (1 - Math.exp(-frames / (sampleRate * 0.025)));
      this.wasm._setTransposeSemitones(this.pitch, 8000 / sampleRate);
      const memory = this.wasm.HEAP8.buffer;
      if (this.memory !== memory || this.frames !== frames) {
        this.memory = memory;
        this.frames = frames;
        this.inputBuffers = [0, 1].map(c => new Float32Array(memory, this.pointer + c * this.capacity * 4, frames));
        this.outputBuffers = [0, 1].map(c => new Float32Array(memory, this.pointer + (c + 2) * this.capacity * 4, frames));
      }
      for (let c = 0; c < 2; c++) {
        const channel = input[c] || input[0];
        if (channel) this.inputBuffers[c].set(channel);
        else this.inputBuffers[c].fill(0);
      }
      this.wasm._process(frames, frames);
      const targetMix = !bypass && this.warmup <= 0 ? 1 : 0;
      this.warmup = Math.max(0, this.warmup - frames);
      const step = 1 / (sampleRate * 0.020);
      for (let i = 0; i < frames; i++) {
        this.mix = targetMix > this.mix ? Math.min(targetMix, this.mix + step) : Math.max(targetMix, this.mix - step);
        for (let c = 0; c < output.length; c++) {
          const dry = (input[c] || input[0])?.[i] || 0;
          output[c][i] = dry * (1 - this.mix) + this.outputBuffers[c % 2][i] * this.mix;
        }
      }
    } catch (error) {
      this.fail(error);
      this.dry(input, output);
    }
    return true;
  }
}

registerProcessor('limy-pitch', LimyPitchProcessor);
