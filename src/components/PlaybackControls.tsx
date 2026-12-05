import { AppIcon } from './AppIcon';
import '../styles/playback-motion.css';

export function PlayPauseGlyph({ playing, size }: { playing: boolean; size: number }) {
  return <AppIcon icon={playing ? 'solar:pause-bold' : 'solar:play-bold'} size={size} />;
}

export function SpeakerGlyph({ level, size = 20 }: { level: number; size?: number }) {
  const icon = level === 0 ? 'solar:volume-cross-linear' : level > 50 ? 'solar:volume-loud-linear' : 'solar:volume-small-linear';
  return <AppIcon icon={icon} size={size} />;
}

export function SaveGlyph({ saved }: { saved: boolean }) {
  return <AppIcon icon={saved ? 'mingcute:check-line' : 'mingcute:add-line'} size={18} />;
}

interface VolumeControlProps {
  volume: number;
  muted: boolean;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
}

export function VolumeControl({ volume, muted, onVolumeChange, onToggleMute }: VolumeControlProps) {
  const level = muted ? 0 : Math.max(0, Math.min(100, Math.round(volume)));
  return <div className="limy-volume-row">
    <button type="button" className="limy-speaker" aria-label={muted ? 'Unmute' : 'Mute'} onClick={onToggleMute}>
      <SpeakerGlyph level={level} size={18} />
    </button>
    <label className="limy-volume-slider">
      <span className="limy-range-track"><span className="limy-volume-fill" style={{ transform: `scaleX(${level / 100})` }} /></span>
      <input type="range" min="0" max="100" value={level} aria-label="Volume" aria-valuetext={`${level}%`} onChange={e => onVolumeChange(e.currentTarget.valueAsNumber)}
        onWheel={e => onVolumeChange(Math.max(0, Math.min(100, level + (e.deltaY < 0 ? 4 : -4))))} />
    </label>
    <span className="limy-volume-percent">{level}%</span>
  </div>;
}
