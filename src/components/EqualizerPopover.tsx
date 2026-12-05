import React, { useRef, useState } from 'react';
import { AppIcon } from './AppIcon';
import { audioEngine, BUILT_IN_EQ_PRESETS, EQ_BANDS } from '../services/audioEngine';
import type { CustomEqCurve, DspState, EqCategory } from '../types/music';

interface EqualizerPopoverProps {
  dsp: DspState;
  customCurves: CustomEqCurve[];
  onChangeDsp: (patch: Partial<DspState>) => void;
  onSaveCustomCurve: (name: string) => void;
  onDeleteCustomCurve: (id: string) => void;
}

function formatDb(val: number): string {
  const rounded = Math.round(val * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0';
  const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${str}` : str;
}

export const EqualizerPopover: React.FC<EqualizerPopoverProps> = ({
  dsp,
  customCurves,
  onChangeDsp,
  onSaveCustomCurve,
  onDeleteCustomCurve,
}) => {
  const [category, setCategory] = useState<EqCategory>('enhance');
  const [draggingBand, setDraggingBand] = useState<number | null>(null);
  const [savingNew, setSavingNew] = useState(false);
  const [curveName, setCurveName] = useState('');
  const trackRefs = useRef<(HTMLDivElement | null)[]>([]);

  const updateBandFromPointer = (bandIdx: number, clientY: number) => {
    const el = trackRefs.current[bandIdx];
    if (!el) return;
    void audioEngine.ensureContextResumed();
    const rect = el.getBoundingClientRect();
    const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const db = Math.round((ratio * 24 - 12 + Number.EPSILON) * 5) / 5;
    const next = [...dsp.eqGains];
    next[bandIdx] = Math.max(-12, Math.min(12, db));
    onChangeDsp({ eqGains: next, activePreset: 'Custom', eqEnabled: true });
  };

  const categoryPresets =
    category === 'mine'
      ? []
      : BUILT_IN_EQ_PRESETS.filter((p) => p.category === category);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="popover-spring-in limy-liquid-glass w-[372px] p-[17px] chrome-no-select"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-[12px]">
        <div>
          <div className="text-[15px] heading-tight text-[var(--text-primary)] leading-tight">
            Equalizer
          </div>
          <div className="text-[12px] text-[var(--text-secondary)] mt-[2px]">
            Shape the sound band by band
          </div>
        </div>

        <div className="flex items-center gap-[8px]">
          <button
            type="button"
            title="Reset flat (0 dB)"
            onClick={() => {
              void audioEngine.ensureContextResumed();
              onChangeDsp({
                eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                activePreset: 'Flat',
              });
            }}
            className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-95 transition-all"
            style={{
              backgroundColor: 'var(--glass-recessed)',
              border: '1px solid var(--glass-recessed-border)',
            }}
          >
            <AppIcon icon="solar:restart-linear" size={14} />
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={dsp.eqEnabled}
            aria-label="Enable Equalizer"
            onClick={() => {
              void audioEngine.ensureContextResumed();
              onChangeDsp({ eqEnabled: !dsp.eqEnabled });
            }}
            className="w-[40px] h-[22px] rounded-full p-[2.5px] flex items-center transition-colors duration-200"
            style={{
              backgroundColor: dsp.eqEnabled
                ? 'var(--toggle-on)'
                : 'var(--toggle-off)',
            }}
          >
            <span
              className={`w-[17px] h-[17px] rounded-full shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                dsp.eqEnabled ? 'translate-x-[18px]' : 'translate-x-0'
              }`}
              style={{ backgroundColor: 'var(--toggle-thumb)' }}
            />
          </button>
        </div>
      </div>

      {/* 4 Category Segmented Glass Tabs */}
      <div
        className="mt-[14px] p-[3px] rounded-[11px] grid grid-cols-4 gap-[2px]"
        style={{
          backgroundColor: 'var(--glass-recessed)',
          border: '1px solid var(--glass-recessed-border)',
        }}
      >
        {(
          [
            { id: 'enhance', label: 'Enhance' },
            { id: 'genres', label: 'Genres' },
            { id: 'accents', label: 'Accents' },
            { id: 'mine', label: 'Mine' },
          ] as const
        ).map((tab) => {
          const active = category === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className="h-[28px] rounded-[8px] text-[12px] font-medium transition-all duration-150"
              style={
                active
                  ? {
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-ink)',
                      fontWeight: 700,
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Presets Grid / Mine Tab */}
      <div className="mt-[12px] min-h-[104px]">
        {category !== 'mine' ? (
          <div className="grid grid-cols-3 gap-[6px]">
            {categoryPresets.map((preset) => {
              const active = dsp.activePreset === preset.name;
              return (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    void audioEngine.ensureContextResumed();
                    onChangeDsp({
                      activePreset: preset.name,
                      eqGains: [...preset.gains],
                      eqEnabled: true,
                    });
                  }}
                  className="h-[31px] px-[8px] rounded-[9px] text-[12px] truncate transition-all duration-150 active:scale-[0.95]"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-ink)',
                          fontWeight: 700,
                        }
                      : {
                          backgroundColor: 'var(--glass-recessed)',
                          border: '1px solid var(--glass-recessed-border)',
                          color: 'var(--text-primary)',
                          fontWeight: 500,
                        }
                  }
                >
                  {preset.name}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-[8px]">
            {!savingNew ? (
              <button
                type="button"
                onClick={() => setSavingNew(true)}
                className="h-[32px] px-[12px] rounded-[9px] text-[12.5px] font-bold flex items-center justify-center gap-[6px] active:scale-[0.97] transition-transform"
                style={{
                  backgroundColor: 'var(--cta-bg)',
                  color: 'var(--cta-ink)',
                }}
              >
                <AppIcon icon="mingcute:add-line" size={15} />
                <span>Save current</span>
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = curveName.trim() || `Curve ${customCurves.length + 1}`;
                  onSaveCustomCurve(trimmed);
                  setCurveName('');
                  setSavingNew(false);
                }}
                className="flex items-center gap-[6px]"
              >
                <input
                  type="text"
                  autoFocus
                  value={curveName}
                  onChange={(e) => setCurveName(e.target.value)}
                  placeholder="Curve name..."
                  className="flex-1 h-[30px] px-[10px] rounded-[8px] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--glass-recessed)',
                    border: '1px solid var(--glass-recessed-border)',
                  }}
                />
                <button
                  type="submit"
                  className="h-[30px] px-[10px] rounded-[8px] text-[12px] font-bold"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-ink)',
                  }}
                >
                  Save
                </button>
              </form>
            )}

            <div className="text-[11.5px] text-[var(--text-secondary)]">
              Tune the bands and save your curve to reuse it later
            </div>

            {customCurves.length > 0 && (
              <div className="max-h-[76px] overflow-y-auto limy-scroll flex flex-col gap-[4px]">
                {customCurves.map((c) => {
                  const active = dsp.activePreset === c.name;
                  return (
                    <div
                      key={c.id}
                      className="h-[28px] px-[10px] rounded-[8px] flex items-center justify-between text-[12px]"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--cta-bg)',
                              color: 'var(--cta-ink)',
                              fontWeight: 700,
                            }
                          : {
                              backgroundColor: 'var(--glass-recessed)',
                              border: '1px solid var(--glass-recessed-border)',
                              color: 'var(--text-primary)',
                            }
                      }
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void audioEngine.ensureContextResumed();
                          onChangeDsp({
                            activePreset: c.name,
                            eqGains: [...c.gains],
                            eqEnabled: true,
                          });
                        }}
                        className="flex-1 text-left truncate"
                      >
                        {c.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${c.name}`}
                        onClick={() => onDeleteCustomCurve(c.id)}
                        className="opacity-70 hover:opacity-100 ml-2"
                      >
                        <AppIcon icon="solar:trash-bin-trash-linear" size={13.5} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 10 Vertical Fluid EQ Sliders with Horizontal Rounded White Capsule Thumbs (24px × 11px, r=6px) */}
      <div
        className={`mt-[14px] pt-[12px] grid grid-cols-10 gap-[4px] transition-opacity duration-200 ${
          dsp.eqEnabled ? 'opacity-100' : 'opacity-45'
        }`}
        style={{ borderTop: '1px solid var(--border-subtle)' }}
      >
        {EQ_BANDS.map((band, idx) => {
          const db = dsp.eqGains[idx] || 0;
          const pct = ((db + 12) / 24) * 100;
          const fillTop = db >= 0 ? `${100 - pct}%` : '50%';
          const fillHeight = `${Math.abs(pct - 50)}%`;
          const isDragging = draggingBand === idx;

          return (
            <div key={band.label} className="flex flex-col items-center">
              <span className="text-[10px] font-medium text-[var(--text-primary)] opacity-85 tabular-nums h-[14px] leading-none">
                {formatDb(db)}
              </span>

              <div
                ref={(el) => {
                  trackRefs.current[idx] = el;
                }}
                role="slider"
                tabIndex={0}
                aria-label={`${band.label} Hz band`}
                aria-valuemin={-12}
                aria-valuemax={12}
                aria-valuenow={db}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    void audioEngine.ensureContextResumed();
                    const step = e.key === 'ArrowUp' ? 0.5 : -0.5;
                    const next = [...dsp.eqGains];
                    next[idx] = Math.max(-12, Math.min(12, db + step));
                    onChangeDsp({ eqGains: next, activePreset: 'Custom', eqEnabled: true });
                  }
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingBand(idx);
                  updateBandFromPointer(idx, e.clientY);
                }}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  updateBandFromPointer(idx, e.clientY);
                }}
                onLostPointerCapture={() => setDraggingBand(null)}
                className="relative w-[28px] h-[116px] my-[5px] flex items-center justify-center cursor-ns-resize touch-none"
              >
                {/* Subtle 0 dB center reference hairline */}
                <span
                  className="absolute left-[5px] right-[5px] top-1/2 h-[1px] pointer-events-none"
                  style={{ backgroundColor: 'var(--border-strong)' }}
                />

                {/* Crisp vertical center-origin fill track */}
                <div
                  className="relative w-[4px] h-full rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--popover-track)' }}
                >
                  <div
                    className={
                      isDragging
                        ? 'absolute left-0 right-0'
                        : 'absolute left-0 right-0 transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]'
                    }
                    style={{
                      top: fillTop,
                      height: fillHeight,
                      backgroundColor: 'var(--cta-bg)',
                    }}
                  />
                </div>

                {/* Horizontal Rounded White Capsule Thumb (24px × 11px, border-radius: 6px) */}
                <span
                  className={`absolute pointer-events-none ${
                    isDragging
                      ? 'scale-[1.06]'
                      : 'transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]'
                  }`}
                  style={{
                    width: '24px',
                    height: '11px',
                    borderRadius: '6px',
                    top: `calc(${100 - pct}% - 5.5px)`,
                    backgroundColor: 'var(--cta-bg)',
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.45)',
                  }}
                />
              </div>

              <span className="text-[10px] font-medium text-[var(--text-secondary)] tabular-nums">
                {band.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
