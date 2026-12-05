/// <reference types="vite/client" />
import pitchWorkletUrl from '../audio/pitch.worklet.js?worker&url';
import type { AudioEngineSource, DspState, EqCategory, Track } from '../types/music';
import { searchAllMusic } from './musicService';
import { isTauriDesktop, nativeGetStreamServerPort, nativePrefetchStreams } from './nativeBridge';
import { DEFAULT_DSP_STATE, getAudioBlob } from './storageService';

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

export const EQ_BANDS = [
  { freq: 32, label: '32' },
  { freq: 64, label: '64' },
  { freq: 125, label: '125' },
  { freq: 250, label: '250' },
  { freq: 500, label: '500' },
  { freq: 1000, label: '1k' },
  { freq: 2000, label: '2k' },
  { freq: 4000, label: '4k' },
  { freq: 8000, label: '8k' },
  { freq: 16000, label: '16k' },
] as const;

export interface BuiltInEqPreset {
  name: string;
  category: Exclude<EqCategory, 'mine'>;
  gains: number[];
}

export const BUILT_IN_EQ_PRESETS: BuiltInEqPreset[] = [
  // Enhance (9)
  { name: 'Hi-Fi', category: 'enhance', gains: [4.2, 3.2, 1.0, -0.8, -1.4, 0.6, 2.2, 3.6, 4.4, 5.0] },
  { name: 'Clarity', category: 'enhance', gains: [-1.8, -1.2, -0.5, 0.4, 1.6, 3.2, 4.6, 5.2, 4.2, 3.0] },
  { name: 'Warmth', category: 'enhance', gains: [3.6, 4.4, 3.6, 2.2, 0.8, -0.6, -1.6, -2.2, -2.6, -3.0] },
  { name: 'Headphones', category: 'enhance', gains: [4.4, 3.4, 1.4, -0.6, -1.0, 0.8, 2.4, 3.8, 3.4, 2.6] },
  { name: 'Speakers', category: 'enhance', gains: [5.0, 4.0, 1.8, 0.0, -1.0, 0.6, 2.0, 3.0, 3.6, 4.0] },
  { name: 'Laptop', category: 'enhance', gains: [6.0, 5.4, 3.8, 1.8, 0.0, 1.0, 2.2, 2.8, 2.4, 1.6] },
  { name: 'Night', category: 'enhance', gains: [-4.5, -3.0, -1.2, 1.0, 2.0, 2.6, 1.8, -0.8, -2.4, -3.4] },
  { name: 'Punch', category: 'enhance', gains: [5.2, 6.0, 3.2, -1.6, -1.8, 1.0, 3.0, 3.4, 2.2, 1.2] },
  { name: 'Smooth', category: 'enhance', gains: [2.0, 2.4, 1.6, 0.8, 0.0, -1.0, -2.0, -2.6, -1.8, -1.0] },

  // Genres (9)
  { name: 'Pop', category: 'genres', gains: [-1.2, 2.0, 3.8, 4.4, 2.4, -0.6, -1.2, 1.6, 3.0, 3.4] },
  { name: 'Rock', category: 'genres', gains: [5.0, 3.8, 1.4, -1.8, -2.4, -0.4, 2.8, 4.4, 5.0, 5.0] },
  { name: 'Hip-Hop', category: 'genres', gains: [6.4, 5.6, 2.8, 0.6, -1.2, -1.0, 1.6, 2.4, 3.4, 3.6] },
  { name: 'Electronic', category: 'genres', gains: [5.6, 4.8, 1.6, -1.0, -2.0, 0.8, 2.2, 4.0, 5.0, 5.4] },
  { name: 'Jazz', category: 'genres', gains: [3.6, 2.8, 1.2, 2.0, -1.4, -1.4, 0.0, 1.8, 3.2, 4.0] },
  { name: 'Classical', category: 'genres', gains: [4.0, 3.2, 1.8, 0.6, -0.8, -0.8, 0.0, 2.0, 3.4, 4.4] },
  { name: 'Acoustic', category: 'genres', gains: [3.8, 3.4, 2.2, 0.8, 1.6, 1.4, 2.6, 3.2, 2.8, 1.8] },
  { name: 'R&B', category: 'genres', gains: [4.8, 6.0, 4.0, 1.0, -1.4, -0.4, 2.0, 2.8, 3.0, 3.4] },
  { name: 'Lo-Fi', category: 'genres', gains: [3.0, 4.0, 3.2, 1.6, 0.4, -2.2, -4.2, -5.8, -7.2, -8.0] },

  // Accents (6)
  { name: 'Bass', category: 'accents', gains: [6.8, 6.0, 4.2, 1.8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
  { name: 'Deep Bass', category: 'accents', gains: [9.0, 7.2, 3.6, 0.6, -0.8, 0.0, 0.0, 0.6, 1.0, 1.0] },
  { name: 'Less Bass', category: 'accents', gains: [-7.0, -5.8, -3.8, -1.6, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
  { name: 'Vocal', category: 'accents', gains: [-2.8, -2.0, -0.8, 1.8, 4.6, 5.6, 4.6, 2.0, -0.6, -1.6] },
  { name: 'Treble', category: 'accents', gains: [0.0, 0.0, 0.0, 0.0, 0.0, 1.4, 3.2, 5.0, 6.4, 7.2] },
  { name: 'Loudness', category: 'accents', gains: [6.0, 4.8, 1.6, -0.8, -1.6, -0.4, 1.6, 3.6, 5.2, 6.0] },
];

export interface PlaybackSnapshot {
  currentTrack: Track | null;
  isPlaying: boolean;
  isBuffering: boolean;
  duration: number;
  volume: number;
  muted: boolean;
  engineSource: AudioEngineSource;
  playbackError: string | null;
}

type PlaybackEffects = Pick<DspState, 'speed' | 'pitch' | 'linkSpeedToPitch'>;

type DiscreteListener = (snap: PlaybackSnapshot) => void;

/**
 * Full-Length Free Music Streaming + Studio 10-Band Web Audio DSP Engine:
 * Streams full 3–6 minute songs from the local Rust HTTP 206 Range server
 * (`http://127.0.0.1:<port>/stream/<videoId>` with `Access-Control-Allow-Origin: *`)
 * straight through:
 *   MediaElementAudioSourceNode -> native or live stereo Signalsmith Stretch path
 *   -> Preamp GainNode
 *   -> Pre-EQ AnalyserNode
 *   -> 10x BiquadFilterNodes [32Hz lowshelf, 64..8kHz peaking Q=1.4, 16kHz highshelf]
 *   -> Post-EQ AnalyserNode
 *   -> Safety DynamicsCompressorNode (soft limiter)
 *   -> Master GainNode
 *   -> AudioContext.destination
 */
class StudioEqAudioEngine {
  private audio: HTMLAudioElement;
  private useNativeOutput = false;
  private audioEvents = new AbortController();
  private resolving = false;
  private playbackRequested = false;
  private lastSourceError: string | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaElementSource: MediaElementAudioSourceNode | null = null;
  private mediaElementGain: GainNode | null = null;

  private stretchNode: AudioWorkletNode | null = null;
  private stretchGain: GainNode | null = null;
  private stretchReady = false;
  private wet = false;
  private targetSpeed = 1;
  private rateCommitTimer: number | undefined;
  private expectedDuration = 0;
  private rejectedDuration = false;
  private pendingSeek: number | null = null;

  private preampGain: GainNode | null = null;
  private preEqAnalyser: AnalyserNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private postEqAnalyser: AnalyserNode | null = null;
  private softLimiter: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  private activeObjectUrl: string | null = null;
  private activeStreamUrl: string | null = null;
  private sourceMatchesTrack = false;

  private activeMode: 'none' | 'html5-eq' = 'none';
  private playRequestToken = 0;
  private currentDsp: DspState = { ...DEFAULT_DSP_STATE };

  private snapshot: PlaybackSnapshot = {
    currentTrack: null,
    isPlaying: false,
    isBuffering: false,
    duration: 0,
    volume: 85,
    muted: false,
    engineSource: 'idle',
    playbackError: null,
  };

  private listeners = new Set<DiscreteListener>();
  private onEndedCallback: (() => void) | null = null;

  constructor() {
    this.audio = this.createAudioElement();
  }

  private createAudioElement(): HTMLAudioElement {
    const audio = document.createElement('audio');
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.setAttribute('playsinline', 'true');
    audio.style.display = 'none';
    audio.volume = this.snapshot.muted ? 0 : this.snapshot.volume / 100;
    const events = { signal: this.audioEvents.signal };
    if (document.body) document.body.appendChild(audio);
    else window.addEventListener('DOMContentLoaded', () => document.body.appendChild(audio), events);

    const updateDuration = () => {
      if (this.activeMode !== 'html5-eq' || !Number.isFinite(audio.duration) || audio.duration <= 1) return;
      if (this.expectedDuration > 0 && Math.abs(audio.duration - this.expectedDuration) > Math.max(12, this.expectedDuration * 0.15)) {
        this.rejectedDuration = true;
        this.lastSourceError = `Stream duration (${Math.round(audio.duration)}s) does not match this track (${Math.round(this.expectedDuration)}s).`;
        console.error('[audio] error duration mismatch', { track: this.snapshot.currentTrack?.id, expected: this.expectedDuration, actual: audio.duration });
        audio.pause();
        if (!this.resolving) this.showPlaybackError(this.lastSourceError);
        return;
      }
      // Media duration is in source seconds, independent of playback speed.
      this.update({ duration: audio.duration });
    };
    audio.addEventListener('loadedmetadata', () => {
      updateDuration();
      if (!this.rejectedDuration) this.applyPendingSeek();
    }, events);
    audio.addEventListener('durationchange', updateDuration, events);
    audio.addEventListener('seeked', () => {
      if (this.pendingSeek !== null && Math.abs(audio.currentTime - this.pendingSeek) < 0.5) this.pendingSeek = null;
      if (!audio.paused) this.update({ isBuffering: false });
    }, events);
    audio.addEventListener('playing', () => {
      if (this.activeMode === 'html5-eq' && !audio.paused) {
        this.update({ isPlaying: true, isBuffering: false, playbackError: null });
      }
    }, events);
    audio.addEventListener('pause', () => {
      if (this.activeMode === 'html5-eq' && audio.paused && !audio.ended) {
        this.update({ isPlaying: false });
      }
    }, events);
    audio.addEventListener('waiting', () => {
      if (this.activeMode === 'html5-eq' && !audio.paused) this.update({ isBuffering: true });
    }, events);
    audio.addEventListener('canplay', () => {
      this.applyPendingSeek();
      if (this.activeMode === 'html5-eq' && !audio.paused) this.update({ isBuffering: false });
    }, events);
    audio.addEventListener('ended', () => {
      if (this.activeMode !== 'html5-eq' || !audio.ended) return;
      this.playbackRequested = false;
      this.update({ isPlaying: false });
      this.onEndedCallback?.();
    }, events);
    audio.addEventListener('error', () => {
      if (this.activeMode !== 'html5-eq' || !audio.error || !audio.getAttribute('src')) return;
      const detail = this.describeFailure('media error');
      this.lastSourceError = detail;
      if (!this.resolving && this.playbackRequested) {
        this.showPlaybackError(detail);
      }
    }, events);
    return audio;
  }

  private describeFailure(operation: string, reason?: unknown): string {
    const media = this.audio.error;
    const message = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? '');
    console.error(`[audio] error operation=${operation}`, {
      track: this.snapshot.currentTrack?.id,
      src: this.audio.currentSrc || this.audio.src,
      mediaCode: media?.code,
      mediaMessage: media?.message,
      networkState: this.audio.networkState,
      readyState: this.audio.readyState,
      contextState: this.audioCtx?.state,
      reason,
    });
    if (!media) return message || 'No playable audio stream was available.';
    const detail = media.message || ({
      1: 'Playback was interrupted.',
      2: 'The audio stream could not be downloaded.',
      3: 'The audio stream could not be decoded.',
      4: 'The stream is unavailable or its format is unsupported.',
    } as Record<number, string>)[media.code];
    return detail ? `Media error ${media.code}: ${detail}` : `Media error ${media.code}`;
  }

  private showPlaybackError(detail: string) {
    this.playbackRequested = false;
    this.update({
      playbackError: `Couldn’t play ${this.snapshot.currentTrack?.title || 'this track'}. ${detail}`,
      isPlaying: false,
      isBuffering: false,
    });
  }

  public dismissPlaybackError() {
    this.update({ playbackError: null });
  }

  public setOnEnded(cb: () => void) {
    this.onEndedCallback = cb;
  }

  public getSnapshot(): PlaybackSnapshot {
    return this.snapshot;
  }

  public setTrackDuration(trackId: string, duration: number) {
    const track = this.snapshot.currentTrack;
    if (!track || track.id !== trackId || track.duration > 0 || !Number.isFinite(duration) || duration <= 0) return;
    this.update({
      currentTrack: { ...track, duration },
      duration: this.snapshot.duration > 0 ? this.snapshot.duration : duration,
    });
  }

  /** Alternate recordings may play successfully but must not rewrite the original track's metadata. */
  public getObservedTrackDuration(): number | null {
    const duration = this.audio.duration;
    return this.sourceMatchesTrack && this.activeMode === 'html5-eq' && !this.rejectedDuration &&
      Number.isFinite(duration) && duration > 1 ? duration : null;
  }

  public getCurrentTime(): number {
    return this.pendingSeek ?? (this.activeMode === 'html5-eq' ? this.audio.currentTime || 0 : 0);
  }

  public subscribe(listener: DiscreteListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<PlaybackSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) {
      l(this.snapshot);
    }
  }

  public async ensureContextResumed(): Promise<void> {
    if (this.useNativeOutput) return;
    try {
      if (!this.audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) {
          this.useNativeOutput = true;
          return;
        }
        this.buildAudioGraph(new Ctx({ latencyHint: 'interactive' }));
      }
      const ctx = this.audioCtx;
      if (ctx && ctx.state !== 'running') await ctx.resume();
    } catch (error) {
      if (!this.useNativeOutput) this.fallBackToNativeOutput(error);
    }
  }

  private fallBackToNativeOutput(error: unknown) {
    console.warn('[playback] Equalizer unavailable, using native audio output', error);
    this.useNativeOutput = true;
    const ctx = this.audioCtx;
    const position = this.getCurrentTime();
    const wasPlaying = this.snapshot.isPlaying;
    this.stretchReady = false;
    this.wet = false;
    if (this.mediaElementSource) {
      // A media element captured by Web Audio cannot be detached for direct output.
      this.audioEvents.abort();
      this.audioEvents = new AbortController();
      const previous = this.audio;
      const src = previous.getAttribute('src');
      previous.pause();
      previous.removeAttribute('src');
      previous.load();
      previous.remove();
      this.audio = this.createAudioElement();
      if (src) {
        this.activeMode = 'html5-eq';
        this.audio.src = src;
        if (position > 0) this.audio.currentTime = position;
      }
    }
    this.audioCtx = null;
    this.mediaElementSource = null;
    this.mediaElementGain = null;
    this.masterGain = null;
    this.preampGain = null;
    this.preEqAnalyser = null;
    this.postEqAnalyser = null;
    this.eqFilters = [];
    this.softLimiter = null;
    this.stretchNode = null;
    this.stretchGain = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(console.warn);
    this.syncPlaybackEffects(this.currentDsp, true);
    if (wasPlaying && this.activeStreamUrl) {
      const token = this.playRequestToken;
      void this.audio.play().catch((reason) => {
        if (token === this.playRequestToken) this.showPlaybackError(this.describeFailure('play', reason));
      });
    }
  }

  private buildAudioGraph(ctx: AudioContext) {
    this.audioCtx = ctx;
    const mediaGain = ctx.createGain();
    mediaGain.gain.value = 1;
    this.mediaElementGain = mediaGain;

    const stretchGain = ctx.createGain();
    stretchGain.gain.value = 0;
    this.stretchGain = stretchGain;

    const preamp = ctx.createGain();
    preamp.gain.value = 1;
    this.preampGain = preamp;

    mediaGain.connect(preamp);
    stretchGain.connect(preamp);

    const preAnalyser = ctx.createAnalyser();
    preAnalyser.fftSize = 1024;
    preAnalyser.smoothingTimeConstant = 0.6;
    this.preEqAnalyser = preAnalyser;
    preamp.connect(preAnalyser);

    this.eqFilters = EQ_BANDS.map((band, idx) => {
      const f = ctx.createBiquadFilter();
      if (idx === 0) {
        f.type = 'lowshelf';
      } else if (idx === EQ_BANDS.length - 1) {
        f.type = 'highshelf';
      } else {
        f.type = 'peaking';
        f.Q.value = 1.4;
      }
      f.frequency.value = band.freq;
      f.gain.value = 0;
      return f;
    });

    let node: AudioNode = preAnalyser;
    for (const f of this.eqFilters) {
      node.connect(f);
      node = f;
    }

    const postAnalyser = ctx.createAnalyser();
    postAnalyser.fftSize = 1024;
    postAnalyser.smoothingTimeConstant = 0.6;
    this.postEqAnalyser = postAnalyser;
    node.connect(postAnalyser);

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.5;
    limiter.knee.value = 6.0;
    limiter.ratio.value = 12.0;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;
    this.softLimiter = limiter;
    postAnalyser.connect(limiter);

    const master = ctx.createGain();
    master.gain.value = this.snapshot.muted ? 0 : this.snapshot.volume / 100;
    this.masterGain = master;
    limiter.connect(master);
    master.connect(ctx.destination);

    this.syncEqAndLimiterGains();
    // Capture only after the downstream graph is ready. Each element is captured once.
    this.mediaElementSource = ctx.createMediaElementSource(this.audio);
    this.mediaElementSource.connect(mediaGain);
    this.audio.volume = 1;
    void this.initSignalsmithWorklet(ctx, stretchGain);
  }

  private async initSignalsmithWorklet(ctx: AudioContext, stretchGain: GainNode) {
    try {
      await ctx.audioWorklet.addModule(pitchWorkletUrl);
      if (this.audioCtx !== ctx || !this.mediaElementSource) return;
      const stretch = new AudioWorkletNode(ctx, 'limy-pitch', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
      });
      this.stretchNode = stretch;
      stretch.addEventListener('processorerror', (error) => this.bypassFailedWorklet(stretch, error));
      stretch.port.onmessage = ({ data }) => {
        if (this.stretchNode !== stretch) return;
        if (data.type === 'error') this.bypassFailedWorklet(stretch, data.message);
        if (data.type === 'ready') {
          this.stretchReady = true;
          // Once ready all modes travel through the worklet, including pure bypass.
          this.setWet(true);
          this.syncPlaybackEffects(this.currentDsp);
        }
      };
      this.mediaElementSource.connect(stretch);
      stretch.connect(stretchGain);
    } catch (error) {
      if (ctx === this.audioCtx) this.bypassFailedWorklet(this.stretchNode, error);
    }
  }

  private bypassFailedWorklet(node: AudioWorkletNode | null, error: unknown) {
    if (node !== this.stretchNode) return;
    console.warn('[playback] Independent pitch unavailable, using native playback', error);
    this.stretchNode = null;
    this.stretchReady = false;
    this.setWet(false);
  }

  private setWet(wet: boolean) {
    const ctx = this.audioCtx;
    if (this.wet === wet || !ctx || !this.mediaElementGain || !this.stretchGain) return;
    this.wet = wet;
    const now = ctx.currentTime;
    // Complementary gain envelopes crossfade the permanent paths in about 25 ms.
    this.mediaElementGain.gain.setTargetAtTime(wet ? 0 : 1, now, 0.006);
    this.stretchGain.gain.setTargetAtTime(wet ? 1 : 0, now, 0.006);
  }

  private syncEqAndLimiterGains() {
    if (!this.audioCtx || this.eqFilters.length !== 10) return;
    const now = this.audioCtx.currentTime;
    const dsp = this.currentDsp;

    let maxPositiveBoostDb = 0;
    for (let i = 0; i < 10; i++) {
      const clamped = Math.max(-12, Math.min(12, dsp.eqGains[i] || 0));
      const targetDb = dsp.eqEnabled ? clamped : 0;
      if (targetDb > maxPositiveBoostDb) maxPositiveBoostDb = targetDb;
      this.eqFilters[i].gain.setTargetAtTime(targetDb, now, 0.015);
    }

    if (this.preampGain) {
      const trimDb =
        dsp.eqEnabled && maxPositiveBoostDb > 4
          ? -(maxPositiveBoostDb - 4) * 0.3
          : 0;
      const linearPreamp = Math.pow(10, trimDb / 20);
      this.preampGain.gain.setTargetAtTime(linearPreamp, now, 0.015);
    }

    if (this.masterGain) {
      const vol = this.snapshot.muted ? 0 : this.snapshot.volume / 100;
      this.masterGain.gain.setTargetAtTime(vol, now, 0.015);
    }
  }

  public applyDsp(dsp: DspState) {
    this.currentDsp = dsp;
    this.syncEqAndLimiterGains();
    this.syncPlaybackEffects(dsp);
  }

  public previewPlaybackEffects(effects: PlaybackEffects) {
    this.currentDsp = { ...this.currentDsp, ...effects };
    this.syncPlaybackEffects(effects);
  }

  private syncPlaybackEffects(effects: PlaybackEffects, immediate = false) {
    const speed = Number.isFinite(effects.speed) ? Math.max(0.5, Math.min(2, effects.speed)) : 1;
    const pitch = effects.linkSpeedToPitch || !Number.isFinite(effects.pitch) ? 0 : Math.max(-12, Math.min(12, effects.pitch));
    const audio = this.audio as HTMLAudioElement & { webkitPreservesPitch?: boolean };
    const preserve = !effects.linkSpeedToPitch;
    if (audio.preservesPitch !== preserve) audio.preservesPitch = preserve;
    if (audio.webkitPreservesPitch !== preserve) audio.webkitPreservesPitch = preserve;
    const stretch = this.stretchReady ? this.stretchNode : null;
    if (stretch && this.audioCtx) {
      // Targets only: smoothing and dry/wet transitions run on the render thread.
      stretch.parameters.get('semitones')!.setValueAtTime(pitch, this.audioCtx.currentTime);
      stretch.parameters.get('bypass')!.setValueAtTime(pitch === 0 ? 1 : 0, this.audioCtx.currentTime);
    }
    if (!immediate && this.targetSpeed === speed) return;
    this.targetSpeed = speed;
    window.clearTimeout(this.rateCommitTimer);
    const commit = () => {
      this.rateCommitTimer = undefined;
      if (audio.playbackRate !== this.targetSpeed) audio.playbackRate = this.targetSpeed;
    };
    // WebKit rebuilds its native media rate converter on each assignment. An RAF
    // ramp repeatedly interrupts its output. Coalesce ruler input, then commit a
    // single native rate change; pitch smoothing stays on the audio render thread.
    if (immediate || audio.paused) commit();
    else this.rateCommitTimer = window.setTimeout(commit, 80);
  }

  private stopAll() {
    this.pendingSeek = null;
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      // Ignore
    }
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
  }

  private async startRangeStreamUrl(
    corsSafeUrl: string,
    sourceType: AudioEngineSource,
    fallbackDuration: number,
    token: number,
    autoPlay: boolean,
    sourceMatchesTrack = true
  ): Promise<boolean> {
    if (token !== this.playRequestToken) return false;

    this.activeMode = 'html5-eq';
    this.activeStreamUrl = corsSafeUrl;
    this.sourceMatchesTrack = sourceMatchesTrack;
    this.lastSourceError = null;
    this.rejectedDuration = false;
    this.audio.crossOrigin = 'anonymous';
    this.audio.src = corsSafeUrl;
    this.syncPlaybackEffects(this.currentDsp, true);

    this.update({
      engineSource: sourceType,
      duration: fallbackDuration,
    });

    if (!autoPlay) {
      this.update({ isPlaying: false, isBuffering: false });
      return true;
    }

    try {
      await this.ensureContextResumed();
      if (token !== this.playRequestToken) return false;
      console.info('[audio] play', { track: this.snapshot.currentTrack?.id, source: sourceType, expectedDuration: this.expectedDuration });
      await this.audio.play();
      if (token !== this.playRequestToken || this.rejectedDuration) return false;
      this.update({ isPlaying: true, isBuffering: false });

      return true;
    } catch (reason) {
      if (token !== this.playRequestToken) return false;
      if (!this.rejectedDuration) this.lastSourceError = this.describeFailure('play', reason);
      if (reason instanceof Error && reason.name === 'NotAllowedError') throw reason;
      return false;
    }
  }

  private extractOrResolveVideoId(track: Track): Promise<string | null> {
    if (track.videoId && track.videoId.length >= 8) {
      return Promise.resolve(track.videoId);
    }
    if (track.id.startsWith('ytm-') && track.id.length >= 12) {
      return Promise.resolve(track.id.slice(4));
    }
    // Upgrade legacy saved Deezer/iTunes tracks automatically to full-length YouTube Music streams!
    return searchAllMusic(`${track.artist} ${track.title}`)
      .then((bundle) => bundle.tracks.find(candidate => this.matchesTrackDuration(track, candidate))?.videoId || null)
      .catch(() => null);
  }

  public prefetchTracks(tracks: Track[]) {
    const vids: string[] = [];
    for (const t of tracks) {
      const vid = t.videoId || (t.id.startsWith('ytm-') ? t.id.slice(4) : '');
      if (vid && vid.length >= 8) vids.push(vid);
      if (vids.length >= 4) break;
    }
    if (vids.length > 0) {
      nativePrefetchStreams(vids);
    }
  }

  private async tryPlayVideoId(
    videoId: string,
    fallbackDuration: number,
    token: number,
    autoPlay: boolean
  ): Promise<boolean> {
    const rustPort = await nativeGetStreamServerPort();
    if (token !== this.playRequestToken) return false;
    const track = this.snapshot.currentTrack;
    const originalVideoId = track?.videoId || (track?.id.startsWith('ytm-') ? track.id.slice(4) : null);
    const sourceMatchesTrack = videoId === originalVideoId;

    if (rustPort) {
      const localRustStreamUrl = `http://127.0.0.1:${rustPort}/stream/${encodeURIComponent(
        videoId
      )}${fallbackDuration > 0 ? `?duration=${encodeURIComponent(fallbackDuration)}` : ''}`;
      const ok = await this.startRangeStreamUrl(
        localRustStreamUrl,
        'ytmusic-stream',
        fallbackDuration,
        token,
        autoPlay,
        sourceMatchesTrack
      );
      if (ok || isTauriDesktop()) return ok;
    } else if (isTauriDesktop()) {
      throw new Error('The local audio server is unavailable.');
    }

    const viteStreamUrl = `/api/stream?videoId=${encodeURIComponent(videoId)}`;
    return await this.startRangeStreamUrl(
      viteStreamUrl,
      'ytmusic-stream',
      fallbackDuration,
      token,
      autoPlay,
      sourceMatchesTrack
    );
  }

  public async loadAndPlay(
    track: Track,
    options: {
      preferYtdlp?: boolean;
      ytdlpPath?: string;
      autoPlay?: boolean;
      initialSeek?: number;
      onStreamResolved?: (directAudioUrl?: string) => void;
    } = {}
  ) {
    const token = ++this.playRequestToken;
    const autoPlay = options.autoPlay !== false;

    this.activeMode = 'none';
    this.sourceMatchesTrack = false;
    this.stopAll();
    this.expectedDuration = Number.isFinite(track.duration) && track.duration > 0 ? track.duration : 0;
    if (options.initialSeek !== undefined && Number.isFinite(options.initialSeek)) {
      this.pendingSeek = Math.max(0, this.expectedDuration > 0
        ? Math.min(this.expectedDuration, options.initialSeek)
        : options.initialSeek);
    }
    this.rejectedDuration = false;
    this.lastSourceError = null;
    this.resolving = true;
    this.playbackRequested = autoPlay;
    this.activeStreamUrl = null;

    this.update({
      currentTrack: track,
      duration: this.expectedDuration,
      isBuffering: autoPlay,
      isPlaying: false,
      engineSource: 'idle',
      playbackError: null,
    });

    try {
      if (autoPlay) await this.ensureContextResumed();
      if (token !== this.playRequestToken) return;
      this.syncMediaSession(track);

      // 1. Local imported audio file or IndexedDB cached blob
      if (track.localBlobKey) {
        const blob = await getAudioBlob(track.localBlobKey);
        if (token !== this.playRequestToken) return;
        if (blob) {
          const objUrl = URL.createObjectURL(blob);
          this.activeObjectUrl = objUrl;
          const ok = await this.startRangeStreamUrl(
            objUrl,
            track.source === 'local' ? 'local' : 'cached',
            this.expectedDuration,
            token,
            autoPlay
          );
          if (ok) return;
        }
      }

      // 2. Primary full-length YouTube Music stream via local Rust 127.0.0.1 HTTP 206 Range server
      const videoId = await this.extractOrResolveVideoId(track);
      if (token !== this.playRequestToken) return;

      if (videoId) {
        const ok = await this.tryPlayVideoId(
          videoId,
          this.expectedDuration,
          token,
          autoPlay
        );
        if (ok) {
          options.onStreamResolved?.();
          return;
        }
      }

      // Try another recording if the original video is unavailable.
      if (token !== this.playRequestToken) return;
      const altBundle = await searchAllMusic(`${track.title} ${track.artist} audio`);
      if (token !== this.playRequestToken) return;
      const alt = altBundle.tracks.find((candidate) => candidate.videoId && candidate.videoId !== videoId && this.matchesTrackDuration(track, candidate));
      if (alt?.videoId && await this.tryPlayVideoId(alt.videoId, this.expectedDuration, token, autoPlay)) {
        options.onStreamResolved?.();
        return;
      }
      if (token === this.playRequestToken) {
        throw new Error(this.lastSourceError || 'No playable audio stream was available.');
      }
    } catch (error) {
      if (token !== this.playRequestToken) return;
      const detail = this.describeFailure('load', error);
      if (autoPlay) this.showPlaybackError(this.lastSourceError || detail);
    } finally {
      if (token === this.playRequestToken) this.resolving = false;
    }
  }

  public async togglePlay() {
    const track = this.snapshot.currentTrack;
    if (!track) return;
    if (!this.audio.paused || (this.playbackRequested && this.snapshot.isBuffering)) {
      this.pause();
      return;
    }
    if (this.activeMode === 'none' || (this.activeMode === 'html5-eq' && (this.audio.error || this.rejectedDuration))) {
      // Pausing while the source resolves cancels that load. Keep a seek made
      // during resolution when resuming this same track; new selections reset it.
      await this.loadAndPlay(track, { initialSeek: this.pendingSeek ?? undefined });
      return;
    }
    const token = this.playRequestToken;
    this.playbackRequested = true;
    this.update({ isBuffering: true, playbackError: null });
    await this.ensureContextResumed();
    if (token !== this.playRequestToken) return;
    try {
      console.info('[audio] play', { track: track.id, position: this.getCurrentTime() });
      await this.audio.play();
    } catch (error) {
      if (token === this.playRequestToken && this.playbackRequested) {
        this.showPlaybackError(this.describeFailure('play', error));
      }
    }
  }

  public pause() {
    if (this.audio.paused && !this.playbackRequested) return;
    // A play promise can still be waiting on the server when Pause is clicked.
    ++this.playRequestToken;
    this.playbackRequested = false;
    this.resolving = false;
    this.audio.pause();
    this.update({ isPlaying: false, isBuffering: false });
  }

  public seek(seconds: number) {
    if (!Number.isFinite(seconds) || !this.snapshot.currentTrack) return;
    const duration = this.snapshot.duration;
    this.pendingSeek = Math.max(0, duration > 0 ? Math.min(duration, seconds) : seconds);
    console.info('[audio] seek', { track: this.snapshot.currentTrack?.id, from: this.audio.currentTime, to: this.pendingSeek });
    this.applyPendingSeek();
  }

  private applyPendingSeek() {
    if (this.pendingSeek === null || this.activeMode !== 'html5-eq' || this.audio.readyState === 0) return;
    try {
      if (this.snapshot.duration > 0) this.pendingSeek = Math.min(this.pendingSeek, this.snapshot.duration);
      this.audio.currentTime = this.pendingSeek;
      if (!this.audio.seeking && Math.abs(this.audio.currentTime - this.pendingSeek) < 0.25) this.pendingSeek = null;
    } catch (error) {
      const detail = this.describeFailure('seek', error);
      this.pendingSeek = null;
      this.update({ playbackError: `Couldn’t seek in this track. ${detail}` });
    }
  }

  private matchesTrackDuration(track: Track, candidate: Track): boolean {
    if (!candidate.videoId) return false;
    if (!track.duration || track.duration <= 0) return true;
    return candidate.duration > 0 && Math.abs(candidate.duration - track.duration) <= Math.max(12, track.duration * 0.15);
  }

  public setVolume(vol: number) {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    const muted = clamped === 0;
    const ctx = this.audioCtx;
    if (ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        muted ? 0 : clamped / 100,
        ctx.currentTime,
        0.015
      );
    } else {
      this.audio.volume = muted ? 0 : clamped / 100;
    }
    this.update({ volume: clamped, muted });
  }

  public toggleMute() {
    const nextMuted = !this.snapshot.muted;
    const ctx = this.audioCtx;
    if (ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        nextMuted ? 0 : this.snapshot.volume / 100,
        ctx.currentTime,
        0.015
      );
    } else {
      this.audio.volume = nextMuted ? 0 : this.snapshot.volume / 100;
    }
    this.update({ muted: nextMuted });
  }

  public getLiveEqFilterDiagnostics() {
    const measureLowBandDb = (an: AnalyserNode | null): number | null => {
      if (!an) return null;
      const bins = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(bins);
      let sum = 0;
      let count = 0;
      for (let i = 1; i <= 4 && i < bins.length; i++) {
        if (Number.isFinite(bins[i]) && bins[i] > -140) {
          sum += bins[i];
          count++;
        }
      }
      return count > 0 ? Math.round((sum / count) * 100) / 100 : null;
    };

    const preBassDb = measureLowBandDb(this.preEqAnalyser);
    const postBassDb = measureLowBandDb(this.postEqAnalyser);

    return {
      contextState: this.audioCtx?.state || 'uninitialized',
      activeMode: this.activeMode,
      activeStreamUrl: this.activeStreamUrl,
      durationSec: Math.round((this.snapshot.duration || 0) * 10) / 10,
      hasSoftLimiter: Boolean(this.softLimiter),
      preEqBassDb: preBassDb,
      postEqBassDb: postBassDb,
      measuredBassDeltaDb:
        preBassDb !== null && postBassDb !== null
          ? Math.round((postBassDb - preBassDb) * 100) / 100
          : null,
      bands: this.eqFilters.map((f) => ({
        freq: f.frequency.value,
        type: f.type,
        q: Math.round(f.Q.value * 100) / 100,
        gainDb: Math.round(f.gain.value * 100) / 100,
      })),
    };
  }

  private syncMediaSession(track: Track) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: track.artwork
          ? [{ src: track.artwork, sizes: '512x512', type: 'image/jpeg' }]
          : [],
      });
    } catch {
      // Ignore
    }
  }
}

export const audioEngine = new StudioEqAudioEngine();
if (typeof window !== 'undefined') {
  (window as any).__limyAudioEngine = audioEngine;
}
