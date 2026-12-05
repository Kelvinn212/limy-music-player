import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { audioEngine } from '../services/audioEngine';
import type { DspState } from '../types/music';
import './AudioEffectsPopover.css';

interface AudioEffectsPopoverProps {
  dsp: DspState;
  onChangeDsp: (patch: Partial<DspState>) => void;
}

type Parameter = 'speed' | 'pitch';
type PlaybackEffects = Pick<DspState, Parameter | 'linkSpeedToPitch'>;
const limits = {
  speed: { label: 'Speed', min: 0.5, max: 2, step: 0.05, precision: 100, neutral: 1 },
  pitch: { label: 'Pitch', min: -12, max: 12, step: 0.5, precision: 10, neutral: 0 },
};
const presets = [0.8, 0.9, 1, 1.15, 1.25, 1.35];
const tickSpacing = 8.5;
// The strip loops by one tick, with extra ticks outside both edges even at either limit.
const ticks = Array.from({ length: 55 }, (_, index) => <i key={index} />);

function clamp(parameter: Parameter, value: number) {
  const { min, max } = limits[parameter];
  return Math.min(max, Math.max(min, value));
}

function round(parameter: Parameter, value: number) {
  const { precision } = limits[parameter];
  return Math.round(clamp(parameter, value) * precision) / precision;
}

function format(parameter: Parameter, value: number) {
  return parameter === 'speed' ? `x${value.toFixed(2)}` : `${value > 0 ? '+' : ''}${value.toFixed(1)} st`;
}

interface RulerHandle {
  paint(value: number, visualValue?: number): void;
  cancelDrag(): void;
}

interface RulerProps {
  parameter: Parameter;
  value: number;
  onAdjust(parameter: Parameter, raw: number, commit: boolean): void;
}

const Ruler = forwardRef<RulerHandle, RulerProps>(function Ruler({ parameter, value, onAdjust }, ref) {
  const { min, max, step, neutral, label } = limits[parameter];
  const slider = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const display = useRef<HTMLButtonElement>(null);
  const minus = useRef<HTMLButtonElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const current = useRef(value);
  const gesture = useRef<{ id: number; x: number; start: number; raw: number } | null>(null);
  const frame = useRef(0);

  function cancelDrag() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    gesture.current = null;
  }

  useImperativeHandle(ref, () => ({
    cancelDrag,
    paint(next, visual = next) {
      current.current = next;
      if (!strip.current || !display.current || !slider.current || !minus.current || !plus.current) return;
      const steps = (visual - neutral) / step;
      const offset = (Math.round(steps) - steps) * tickSpacing;
      strip.current.style.transform = `translate3d(calc(-50% + ${offset}px), 0, 0)`;
      const text = format(parameter, next);
      if (display.current.textContent !== text) display.current.textContent = text;
      slider.current.setAttribute('aria-valuenow', String(next));
      slider.current.setAttribute('aria-valuetext', text);
      minus.current.disabled = next <= min;
      plus.current.disabled = next >= max;
    },
  }));
  useLayoutEffect(() => cancelDrag, []);

  function updateDrag(clientX: number) {
    const drag = gesture.current;
    if (!drag) return;
    drag.raw = clamp(parameter, drag.start + (drag.x - clientX) * step / tickSpacing);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (gesture.current === drag) onAdjust(parameter, drag.raw, false);
    });
  }

  function finishDrag(id: number, clientX?: number) {
    const drag = gesture.current;
    if (!drag || drag.id !== id) return;
    if (clientX !== undefined) updateDrag(clientX);
    cancelDrag();
    onAdjust(parameter, drag.raw, true);
  }

  return (
    <section className="effects-section">
      <h3>{label}</h3>
      <div className="effects-ruler" ref={slider} role="slider" tabIndex={0} aria-label={label}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={format(parameter, value)}
        onKeyDown={(event) => {
          let next: number;
          switch (event.key) {
            case 'ArrowRight': case 'ArrowUp': next = current.current + step; break;
            case 'ArrowLeft': case 'ArrowDown': next = current.current - step; break;
            case 'Home': next = min; break;
            case 'End': next = max; break;
            default: return;
          }
          event.preventDefault();
          onAdjust(parameter, next, true);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || gesture.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          gesture.current = { id: event.pointerId, x: event.clientX, start: current.current, raw: current.current };
        }}
        onPointerMove={(event) => {
          if (event.pointerId === gesture.current?.id) updateDrag(event.clientX);
        }}
        onPointerUp={(event) => finishDrag(event.pointerId, event.clientX)}
        onPointerCancel={(event) => finishDrag(event.pointerId)}
        onLostPointerCapture={(event) => finishDrag(event.pointerId)}>
        <svg className="effects-pointer" aria-hidden="true" viewBox="0 0 14 10">
          <path fill="currentColor" d="M1.6.8h10.8c1 0 1.5 1.1.9 1.9L8 9a1.3 1.3 0 0 1-2 0L.7 2.7C.1 1.9.6.8 1.6.8Z" />
        </svg>
        <div className="effects-ticks" aria-hidden="true"><div className="effects-strip" ref={strip}>{ticks}</div></div>
        <span className="effects-center" aria-hidden="true" />
      </div>
      <div className="effects-steppers">
        <button ref={minus} type="button" aria-label={`Decrease ${label}`} disabled={value <= min}
          onClick={() => onAdjust(parameter, current.current - step, true)}>−</button>
        <button ref={display} type="button" className="effects-value" aria-label={`Reset ${label}`} title={`Reset ${label}`}
          onClick={() => onAdjust(parameter, neutral, true)}>{format(parameter, value)}</button>
        <button ref={plus} type="button" aria-label={`Increase ${label}`} disabled={value >= max}
          onClick={() => onAdjust(parameter, current.current + step, true)}>+</button>
      </div>
    </section>
  );
});

export function AudioEffectsPopover({ dsp, onChangeDsp }: AudioEffectsPopoverProps) {
  const speedRuler = useRef<RulerHandle>(null);
  const pitchRuler = useRef<RulerHandle>(null);
  const presetGroup = useRef<HTMLDivElement>(null);
  const { speed, pitch, linkSpeedToPitch } = dsp;
  const draft = useRef<PlaybackEffects>({ speed, pitch, linkSpeedToPitch });
  const committed = useRef(draft.current);
  const previewing = useRef(false);

  function paint(effects: PlaybackEffects, visualSpeed = effects.speed, visualPitch = effects.pitch) {
    speedRuler.current?.paint(effects.speed, visualSpeed);
    pitchRuler.current?.paint(effects.pitch, visualPitch);
    presets.forEach((rate, index) => {
      presetGroup.current?.children[index]?.setAttribute('aria-pressed', String(effects.speed === rate));
    });
  }

  useLayoutEffect(() => {
    const received = { speed, pitch, linkSpeedToPitch };
    draft.current = received;
    committed.current = received;
    previewing.current = false;
    speedRuler.current?.cancelDrag();
    pitchRuler.current?.cancelDrag();
    paint(received);
  }, [speed, pitch, linkSpeedToPitch]);

  useLayoutEffect(() => () => {
    if (previewing.current) audioEngine.previewPlaybackEffects(committed.current);
  }, []);

  function adjust(parameter: Parameter, raw: number, commit: boolean) {
    const previous = draft.current;
    const visual = clamp(parameter, raw);
    const next = { ...previous, [parameter]: round(parameter, visual) };
    let visualSpeed = parameter === 'speed' ? visual : next.speed;
    let visualPitch = parameter === 'pitch' ? visual : next.pitch;
    if (next.linkSpeedToPitch) {
      if (parameter === 'speed') {
        visualPitch = 12 * Math.log2(visualSpeed);
        next.pitch = round('pitch', 12 * Math.log2(next.speed));
      } else {
        visualSpeed = 2 ** (visualPitch / 12);
        next.speed = round('speed', 2 ** (next.pitch / 12));
      }
    }
    draft.current = next;
    previewing.current = !commit;
    paint(next, commit ? next.speed : visualSpeed, commit ? next.pitch : visualPitch);
    if (previous.speed !== next.speed || previous.pitch !== next.pitch) audioEngine.previewPlaybackEffects(next);
    if (commit) {
      committed.current = next;
      onChangeDsp(next);
    }
  }

  function toggleLink() {
    const next = { ...draft.current, linkSpeedToPitch: !draft.current.linkSpeedToPitch };
    if (next.linkSpeedToPitch) next.pitch = round('pitch', 12 * Math.log2(next.speed));
    audioEngine.previewPlaybackEffects(next);
    onChangeDsp(next);
  }

  return (
    <div className="effects-popover popover-spring-in limy-liquid-glass chrome-no-select" onClick={(event) => event.stopPropagation()}>
      <div className="effects-presets" ref={presetGroup}>
        {presets.map((rate) => <button key={rate} type="button" aria-pressed={rate === speed}
          onClick={() => adjust('speed', rate, true)}>x{rate === 1 ? '1.0' : rate}</button>)}
      </div>
      <Ruler ref={speedRuler} parameter="speed" value={speed} onAdjust={adjust} />
      <Ruler ref={pitchRuler} parameter="pitch" value={pitch} onAdjust={adjust} />
      <div className="effects-options">
        <EffectSwitch label="Link speed to pitch" subtitle="Vinyl & tape style: speed alters pitch" checked={linkSpeedToPitch} onClick={toggleLink} />
        <EffectSwitch label="Keep across tracks" subtitle="Keep settings active for upcoming tracks" checked={dsp.keepAcrossTracks}
          onClick={() => onChangeDsp({ keepAcrossTracks: !dsp.keepAcrossTracks })} />
      </div>
    </div>
  );
}

function EffectSwitch({ label, subtitle, checked, onClick }: { label: string; subtitle: string; checked: boolean; onClick(): void }) {
  return (
    <div className="effects-option">
      <div><strong>{label}</strong><small>{subtitle}</small></div>
      <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={onClick}><span /></button>
    </div>
  );
}
