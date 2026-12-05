import React, { useEffect, useRef, useState } from 'react';
import { AppIcon } from './AppIcon';
import { checkYtDlpHealth } from '../services/musicService';
import { estimateStorageUsageBytes } from '../services/storageService';
import type {
  LimySettings,
  OverlayPosition,
  ThemePreference,
} from '../types/music';

interface SettingsModalProps {
  open: boolean;
  settings: LimySettings;
  cachedCount: number;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<LimySettings>) => void;
  onClearCache: () => Promise<void>;
}

type SettingsSectionId =
  | 'playback'
  | 'shortcuts'
  | 'appearance'
  | 'overlay'
  | 'youtube'
  | 'discord'
  | 'cache'
  | 'about'
  | 'docs'
  | 'support';

type ShortcutScope = 'main' | 'overlay' | 'global';

interface ShortcutDef {
  title: string;
  subtitle: string;
  scope: ShortcutScope;
  keys: string[];
}

const SHORTCUTS_LIST: ShortcutDef[] = [
  // Main App (11)
  { title: 'Play / Pause', subtitle: 'Main App · Transport', scope: 'main', keys: ['Space'] },
  { title: 'Next track', subtitle: 'Main App · Transport', scope: 'main', keys: ['Ctrl', 'Right'] },
  { title: 'Previous track', subtitle: 'Main App · Transport', scope: 'main', keys: ['Ctrl', 'Left'] },
  { title: 'Open fullscreen player', subtitle: 'Main App · Lyrics', scope: 'main', keys: ['F'] },
  { title: 'Open search modal', subtitle: 'Main App · Navigation', scope: 'main', keys: ['Ctrl', 'K'] },
  { title: 'Toggle mute', subtitle: 'Main App · Audio', scope: 'main', keys: ['M'] },
  { title: 'Toggle shuffle', subtitle: 'Main App · Queue', scope: 'main', keys: ['S'] },
  { title: 'Cycle repeat mode', subtitle: 'Main App · Queue', scope: 'main', keys: ['R'] },
  { title: 'Toggle queue drawer', subtitle: 'Main App · Queue', scope: 'main', keys: ['Q'] },
  { title: 'Like current track', subtitle: 'Main App · Library', scope: 'main', keys: ['L'] },
  { title: 'Open settings', subtitle: 'Main App · Preferences', scope: 'main', keys: ['Ctrl', ','] },

  // Overlay (3)
  { title: 'Toggle mini overlay', subtitle: 'Overlay · Window', scope: 'overlay', keys: ['Alt', 'Shift', 'O'] },
  { title: 'Pin overlay on top', subtitle: 'Overlay · Window', scope: 'overlay', keys: ['Alt', 'Shift', 'P'] },
  { title: 'Hide overlay HUD', subtitle: 'Overlay · Window', scope: 'overlay', keys: ['Esc'] },

  // Global (2)
  { title: 'Global Play / Pause', subtitle: 'Global · Media Key', scope: 'global', keys: ['MediaPlay'] },
  { title: 'Global Next Track', subtitle: 'Global · Media Key', scope: 'global', keys: ['MediaNext'] },
];

const PillSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={() => onChange(!checked)}
    className="w-[42px] h-[24px] rounded-full p-[3px] transition-colors flex items-center shrink-0"
    style={{
      backgroundColor: checked ? 'var(--toggle-on)' : 'var(--toggle-off)',
    }}
  >
    <span
      className={`w-[18px] h-[18px] rounded-full transition-transform duration-150 ${
        checked ? 'translate-x-[18px]' : 'translate-x-0'
      }`}
      style={{ backgroundColor: 'var(--toggle-thumb)' }}
    />
  </button>
);

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (val: T) => void;
}) {
  return (
    <div
      className="p-[3px] rounded-[9px] flex items-center shrink-0"
      style={{ backgroundColor: 'var(--bg-input)' }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className="px-[12px] py-[6px] rounded-[7px] text-[12.5px] transition-all"
            style={
              active
                ? {
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-ink)',
                    fontWeight: 700,
                  }
                : { color: 'var(--text-secondary)', fontWeight: 500 }
            }
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// Miniature Wireframe UI Preview Card for System / Light / Dark
const ThemeWireframeCard: React.FC<{
  mode: ThemePreference;
  label: string;
  selected: boolean;
  onSelect: () => void;
}> = ({ mode, label, selected, onSelect }) => {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex flex-col items-start text-left group focus:outline-none"
    >
      <div
        className="relative w-full aspect-[16/10] rounded-[12px] overflow-hidden transition-all"
        style={{
          border: selected
            ? '2px solid var(--text-primary)'
            : '1px solid var(--border-subtle)',
        }}
      >
        {mode === 'system' ? (
          <div className="w-full h-full grid grid-cols-2">
            {/* Left Half Light Wireframe */}
            <div className="bg-[#f4f4f6] p-[8px] flex flex-col justify-between border-r border-black/10">
              <div className="w-[65%] h-[6px] rounded-full bg-black/20" />
              <div className="space-y-[4px]">
                <div className="w-full h-[10px] rounded-[3px] bg-white border border-black/10" />
                <div className="w-[82%] h-[10px] rounded-[3px] bg-white border border-black/10" />
              </div>
              <div className="w-full h-[8px] rounded-[3px] bg-black/15" />
            </div>
            {/* Right Half Dark Wireframe */}
            <div className="bg-[#0c0c0f] p-[8px] flex flex-col justify-between">
              <div className="w-[65%] h-[6px] rounded-full bg-white/25" />
              <div className="space-y-[4px]">
                <div className="w-full h-[10px] rounded-[3px] bg-white/10" />
                <div className="w-[82%] h-[10px] rounded-[3px] bg-white/10" />
              </div>
              <div className="w-full h-[8px] rounded-[3px] bg-white/20" />
            </div>
          </div>
        ) : mode === 'light' ? (
          <div className="w-full h-full bg-[#ffffff] flex">
            <div className="w-[22%] h-full bg-[#f2f2f5] border-r border-black/10 p-[6px] flex flex-col gap-[4px]">
              <div className="w-[10px] h-[10px] rounded-[3px] bg-black/75" />
              <div className="w-[10px] h-[6px] rounded-[2px] bg-black/20 mt-[4px]" />
              <div className="w-[10px] h-[6px] rounded-[2px] bg-black/20" />
            </div>
            <div className="flex-1 p-[8px] flex flex-col justify-between">
              <div className="w-[45%] h-[6px] rounded-full bg-black/75" />
              <div className="grid grid-cols-2 gap-[4px]">
                <div className="h-[14px] rounded-[3px] bg-[#f2f2f5]" />
                <div className="h-[14px] rounded-[3px] bg-[#f2f2f5]" />
              </div>
              <div className="w-full h-[10px] rounded-[4px] bg-[#f2f2f5] border border-black/10" />
            </div>
          </div>
        ) : (
          <div className="w-full h-full bg-[#0a0a0b] flex">
            <div className="w-[22%] h-full bg-[#111114] border-r border-white/10 p-[6px] flex flex-col gap-[4px]">
              <div className="w-[10px] h-[10px] rounded-[3px] bg-white/85" />
              <div className="w-[10px] h-[6px] rounded-[2px] bg-white/20 mt-[4px]" />
              <div className="w-[10px] h-[6px] rounded-[2px] bg-white/20" />
            </div>
            <div className="flex-1 p-[8px] flex flex-col justify-between">
              <div className="w-[45%] h-[6px] rounded-full bg-white/80" />
              <div className="grid grid-cols-2 gap-[4px]">
                <div className="h-[14px] rounded-[3px] bg-white/[0.08]" />
                <div className="h-[14px] rounded-[3px] bg-white/[0.08]" />
              </div>
              <div className="w-full h-[10px] rounded-[4px] bg-white/[0.1] border border-white/10" />
            </div>
          </div>
        )}

        {/* Top-Right Circular Checkmark Badge when Selected */}
        {selected && (
          <span
            className="absolute top-[7px] right-[7px] w-[19px] h-[19px] rounded-full flex items-center justify-center shadow"
            style={{
              backgroundColor: 'var(--cta-bg)',
              color: 'var(--cta-ink)',
            }}
          >
            <AppIcon icon="mingcute:check-line" size={12} />
          </span>
        )}
      </div>

      <span
        className={`mt-[7px] text-[12.5px] ${
          selected
            ? 'font-bold text-[var(--text-primary)]'
            : 'font-medium text-[var(--text-secondary)]'
        }`}
      >
        {label}
      </span>
    </button>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  cachedCount,
  onClose,
  onUpdateSettings,
  onClearCache,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [section, setSection] = useState<SettingsSectionId>('appearance');
  const [navSearch, setNavSearch] = useState('');
  const [shortcutScope, setShortcutScope] = useState<ShortcutScope>('main');
  const [shortcutQuery, setShortcutQuery] = useState('');
  const [ytStatus, setYtStatus] = useState<{
    available: boolean;
    path: string;
    version: string | null;
  } | null>(null);
  const [storageBytes, setStorageBytes] = useState<number>(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => onClose();
    dialog.addEventListener('close', handleClose);

    let cleanupClick: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const onClick = (event: MouseEvent) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) dialog.close();
      };
      dialog.addEventListener('click', onClick);
      cleanupClick = () => dialog.removeEventListener('click', onClick);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupClick?.();
    };
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    if (section === 'youtube') {
      checkYtDlpHealth(settings.ytdlpPath).then(setYtStatus);
    }
    if (section === 'cache') {
      estimateStorageUsageBytes().then(setStorageBytes);
    }
  }, [open, section, settings.ytdlpPath]);

  const navGroups: {
    group: string;
    items: { id: SettingsSectionId; label: string; icon: React.ReactNode }[];
  }[] = [
    {
      group: 'Player',
      items: [
        {
          id: 'playback',
          label: 'Playback',
          icon: <AppIcon icon="solar:play-bold" size={15.5} />,
        },
        {
          id: 'shortcuts',
          label: 'Shortcuts',
          icon: <AppIcon icon="solar:keyboard-bold" size={16} />,
        },
      ],
    },
    {
      group: 'Interface',
      items: [
        {
          id: 'appearance',
          label: 'Appearance',
          icon: <AppIcon icon="solar:palette-bold" size={16} />,
        },
        {
          id: 'overlay',
          label: 'Overlay',
          icon: <AppIcon icon="solar:layers-bold" size={16} />,
        },
      ],
    },
    {
      group: 'Integrations',
      items: [
        {
          id: 'youtube',
          label: 'YouTube',
          icon: <AppIcon icon="mingcute:youtube-fill" size={16.5} />,
        },
        {
          id: 'discord',
          label: 'Discord RPC',
          icon: <AppIcon icon="mingcute:discord-fill" size={16.5} />,
        },
      ],
    },
    {
      group: 'Application',
      items: [
        {
          id: 'cache',
          label: 'Cache & Storage',
          icon: <AppIcon icon="solar:database-bold" size={16} />,
        },
        {
          id: 'about',
          label: 'About',
          icon: <AppIcon icon="solar:info-circle-bold" size={16} />,
        },
      ],
    },
    {
      group: 'Help',
      items: [
        {
          id: 'docs',
          label: 'Docs',
          icon: <AppIcon icon="solar:book-2-bold" size={16} />,
        },
        {
          id: 'support',
          label: 'Support',
          icon: <AppIcon icon="solar:question-circle-bold" size={16} />,
        },
      ],
    },
  ];

  const q = navSearch.trim().toLowerCase();

  const headerMeta: Record<SettingsSectionId, { title: string; subtitle: string }> = {
    playback: {
      title: 'Playback',
      subtitle: 'Queue behavior, click actions and audio output.',
    },
    shortcuts: {
      title: 'Shortcuts',
      subtitle: 'Keyboard bindings across the main window, mini overlay, and OS.',
    },
    appearance: {
      title: 'Appearance',
      subtitle: 'Customize interface language and color theme.',
    },
    overlay: {
      title: 'Overlay',
      subtitle: 'Configure the compact floating always-on-top mini HUD.',
    },
    youtube: {
      title: 'YouTube',
      subtitle: 'Zero-cost full-length audio resolution and optional yt-dlp path.',
    },
    discord: {
      title: 'Discord RPC',
      subtitle: 'Broadcast live track activity via desktop Rich Presence.',
    },
    cache: {
      title: 'Cache & Storage',
      subtitle: 'Manage cached songs and their storage usage.',
    },
    about: {
      title: 'About',
      subtitle: 'Limy desktop & web music player architecture.',
    },
    docs: {
      title: 'Docs',
      subtitle: 'Real-time Web Audio DSP, word-synced lyrics, and free sources.',
    },
    support: {
      title: 'Support',
      subtitle: 'Diagnostics and playback troubleshooting.',
    },
  };

  const sq = shortcutQuery.trim().toLowerCase();
  const visibleShortcuts = SHORTCUTS_LIST.filter(
    (s) =>
      s.scope === shortcutScope &&
      (!sq ||
        s.title.toLowerCase().includes(sq) ||
        s.keys.join(' ').toLowerCase().includes(sq))
  );

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="settings-modal-heading"
      className="limy-dialog rounded-[16px] overflow-hidden"
      style={{
        width: 'min(820px, 88vw)',
        height: 'min(610px, 85vh)',
      }}
    >
      <div className="w-full h-full flex overflow-hidden">
        {/* LEFT NAVIGATION RAIL (220px) */}
        <div
          className="w-[220px] h-full flex flex-col p-[12px] shrink-0"
          style={{
            backgroundColor: 'var(--bg-modal-sidebar)',
            borderRight: '1px solid var(--border-subtle)',
          }}
        >
          <div className="relative h-[36px] shrink-0">
            <AppIcon
              icon="mingcute:search-line"
              size={14.5}
              className="absolute left-[11px] top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="text"
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="Search settings..."
              aria-label="Search settings"
              className="w-full h-full pl-[32px] pr-[10px] rounded-[8px] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
              }}
            />
          </div>

          <div className="flex-1 overflow-y-auto limy-scroll pr-[2px] mt-[4px]">
            {navGroups.map((grp) => {
              const items = grp.items.filter(
                (it) =>
                  !q ||
                  it.label.toLowerCase().includes(q) ||
                  grp.group.toLowerCase().includes(q)
              );
              if (items.length === 0) return null;
              return (
                <div key={grp.group}>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mt-[14px] mb-[5px] ml-[10px]">
                    {grp.group}
                  </div>
                  <div className="flex flex-col gap-[2px]">
                    {items.map((it) => {
                      const active = section === it.id;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => setSection(it.id)}
                          className={`h-[33px] px-[10px] rounded-[8px] text-[13px] flex items-center gap-[10px] transition-colors ${
                            active
                              ? 'bg-[var(--bg-active-row)] text-[var(--text-primary)] font-bold'
                              : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span>{it.icon}</span>
                          <span>{it.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

        </div>

        {/* RIGHT CONTENT PANE */}
        <div
          className="flex-1 h-full overflow-y-auto limy-scroll py-[22px] px-[26px]"
          style={{ backgroundColor: 'var(--bg-modal)' }}
        >
          <div className="flex items-start justify-between">
            <div>
              <h1
                id="settings-modal-heading"
                className="text-[19px] text-[var(--text-primary)] leading-tight"
              >
                {headerMeta[section].title}
              </h1>
              <p className="text-[12.5px] text-[var(--text-secondary)] mt-[3px]">
                {headerMeta[section].subtitle}
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="w-[28px] h-[28px] rounded-[8px] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <AppIcon icon="mingcute:close-line" size={16.5} />
            </button>
          </div>

          {/* APPEARANCE: Language Dropdown + 3 Wireframe Theme Preview Cards */}
          {section === 'appearance' && (
            <div className="mt-[20px] space-y-[18px]">
              <div
                className="rounded-[12px] px-[16px] py-[14px] flex items-center justify-between gap-[16px]"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Language
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Display language for navigation and controls.
                  </div>
                </div>

                <div
                  className="h-[34px] px-[10px] rounded-[8px] flex items-center gap-[8px]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <AppIcon
                    icon="solar:global-bold"
                    size={15.5}
                    className="text-[var(--text-secondary)]"
                  />
                  <select
                    aria-label="Language"
                    value={settings.language}
                    onChange={(e) =>
                      onUpdateSettings({
                        language: e.target.value as LimySettings['language'],
                      })
                    }
                    className="bg-transparent text-[13px] font-medium text-[var(--text-primary)] focus:outline-none pr-[4px]"
                  >
                    <option value="en">EN · English</option>
                    <option value="az">AZ · Azərbaycanca</option>
                    <option value="tr">TR · Türkçe</option>
                  </select>
                </div>
              </div>

              <div
                className="rounded-[12px] p-[16px]"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                  Theme
                </div>
                <div className="text-[12px] text-[var(--text-secondary)] mt-[1px] mb-[14px]">
                  Select your preferred interface appearance.
                </div>

                <div className="grid grid-cols-3 gap-[14px]">
                  <ThemeWireframeCard
                    mode="system"
                    label="System"
                    selected={settings.theme === 'system'}
                    onSelect={() => onUpdateSettings({ theme: 'system' })}
                  />
                  <ThemeWireframeCard
                    mode="light"
                    label="Light"
                    selected={settings.theme === 'light'}
                    onSelect={() => onUpdateSettings({ theme: 'light' })}
                  />
                  <ThemeWireframeCard
                    mode="dark"
                    label="Dark"
                    selected={settings.theme === 'dark'}
                    onSelect={() => onUpdateSettings({ theme: 'dark' })}
                  />
                </div>
              </div>

              <div
                className="rounded-[12px] px-[16px] py-[14px] flex items-center justify-between gap-[16px]"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Explicit content tags
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Display [E] indicators beside explicit songs.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.showExplicitBadges}
                  onChange={(v) => onUpdateSettings({ showExplicitBadges: v })}
                  ariaLabel="Show explicit badges"
                />
              </div>
            </div>
          )}

          {/* SHORTCUTS: Scope Pills with Counts + Search + 2-Column Keycap Grid */}
          {section === 'shortcuts' && (
            <div className="mt-[18px]">
              <div className="flex flex-wrap items-center justify-between gap-[10px]">
                <div className="flex items-center gap-[6px]">
                  {(
                    [
                      { id: 'main', label: 'Main App', count: 11 },
                      { id: 'overlay', label: 'Overlay', count: 3 },
                      { id: 'global', label: 'Global', count: 2 },
                    ] as const
                  ).map((pill) => {
                    const active = shortcutScope === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setShortcutScope(pill.id)}
                        className="h-[31px] px-[12px] rounded-full text-[12px] flex items-center gap-[6px] tabular-nums transition-all"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--cta-bg)',
                                color: 'var(--cta-ink)',
                                fontWeight: 700,
                              }
                            : {
                                backgroundColor: 'var(--bg-pill)',
                                color: 'var(--text-secondary)',
                                fontWeight: 500,
                              }
                        }
                      >
                        <span>{pill.label}</span>
                        <span className="opacity-70">{pill.count}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="relative w-[190px] h-[32px]">
                  <AppIcon
                    icon="mingcute:search-line"
                    size={14}
                    className="absolute left-[10px] top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                  />
                  <input
                    type="text"
                    value={shortcutQuery}
                    onChange={(e) => setShortcutQuery(e.target.value)}
                    placeholder="Search shortcuts..."
                    aria-label="Search shortcuts"
                    className="w-full h-full pl-[29px] pr-[10px] rounded-[8px] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  />
                </div>
              </div>

              <div className="mt-[14px] grid grid-cols-1 sm:grid-cols-2 gap-[10px]">
                {visibleShortcuts.map((sc) => (
                  <div
                    key={sc.title}
                    className="rounded-[11px] px-[13px] py-[11px] flex items-center justify-between gap-[10px]"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {sc.title}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)] truncate mt-[1px]">
                        {sc.subtitle}
                      </div>
                    </div>

                    <div className="flex items-center gap-[4px] shrink-0">
                      {sc.keys.map((k) => (
                        <kbd
                          key={k}
                          className="px-[7px] py-[3px] rounded-[6px] text-[11px] font-semibold font-mono text-[var(--text-primary)]"
                          style={{
                            backgroundColor: 'var(--bg-pill)',
                            border: '1px solid var(--border-subtle)',
                            boxShadow: '0 1px 0 var(--border-subtle)',
                          }}
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* OVERLAY */}
          {section === 'overlay' && (
            <div
              className="mt-[20px] rounded-[12px] px-[16px] py-[6px] divide-y divide-[var(--border-subtle)]"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Enable overlay
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Show a compact floating Now Playing capsule.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.enableOverlay}
                  onChange={(v) => onUpdateSettings({ enableOverlay: v })}
                  ariaLabel="Enable overlay"
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Position
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Screen anchor for the floating overlay HUD.
                  </div>
                </div>
                <Segmented<OverlayPosition>
                  value={settings.overlayPosition}
                  options={[
                    { value: 'top-left', label: 'Top Left' },
                    { value: 'top-middle', label: 'Top Middle' },
                    { value: 'top-right', label: 'Top Right' },
                  ]}
                  onChange={(pos) => onUpdateSettings({ overlayPosition: pos })}
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Global shortcut
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Toggle the floating overlay from anywhere.
                  </div>
                </div>
                <kbd
                  className="px-[10px] py-[5px] rounded-[7px] text-[12px] font-mono font-medium text-[var(--text-primary)]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  Alt + Shift + O
                </kbd>
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Auto-show on minimize
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Automatically display overlay when main window minimizes.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.autoShowOnMinimize}
                  onChange={(v) => onUpdateSettings({ autoShowOnMinimize: v })}
                  ariaLabel="Auto-show on minimize"
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Always on top
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Keep the Tauri mini-overlay window above other desktop apps.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.alwaysOnTop}
                  onChange={(v) => onUpdateSettings({ alwaysOnTop: v })}
                  ariaLabel="Always on top"
                />
              </div>
            </div>
          )}

          {/* PLAYBACK */}
          {section === 'playback' && (
            <div
              className="mt-[20px] rounded-[12px] px-[16px] py-[6px] divide-y divide-[var(--border-subtle)]"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Autoplay similar tracks
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Continue playing related songs when the queue ends.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.autoplaySimilar}
                  onChange={(v) => onUpdateSettings({ autoplaySimilar: v })}
                  ariaLabel="Autoplay similar tracks"
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Double-click on track
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Action when selecting a song row.
                  </div>
                </div>
                <Segmented
                  value={settings.doubleClickAction}
                  options={[
                    { value: 'play', label: 'Play instantly' },
                    { value: 'queue', label: 'Add to queue' },
                  ]}
                  onChange={(val) => onUpdateSettings({ doubleClickAction: val })}
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Default playback context
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Restore last queue on launch or start empty.
                  </div>
                </div>
                <Segmented
                  value={settings.startupContext}
                  options={[
                    { value: 'resume', label: 'Resume last queue' },
                    { value: 'empty', label: 'Start empty' },
                  ]}
                  onChange={(val) => onUpdateSettings({ startupContext: val })}
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Pause on device change
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Automatically pause when headphones disconnect.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.pauseOnDeviceChange}
                  onChange={(v) => onUpdateSettings({ pauseOnDeviceChange: v })}
                  ariaLabel="Pause on device change"
                />
              </div>
            </div>
          )}

          {/* YOUTUBE */}
          {section === 'youtube' && (
            <div
              className="mt-[20px] rounded-[12px] px-[16px] py-[6px] divide-y divide-[var(--border-subtle)]"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Prefer local yt-dlp stream
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Route direct audio through the 10-band Web Audio DSP chain.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.preferYtdlp}
                  onChange={(v) => onUpdateSettings({ preferYtdlp: v })}
                  ariaLabel="Prefer yt-dlp"
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    yt-dlp binary path
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    {ytStatus?.available
                      ? `Detected v${ytStatus.version}`
                      : 'Using built-in YouTube Audio Bridge'}
                  </div>
                </div>
                <input
                  type="text"
                  value={settings.ytdlpPath}
                  onChange={(e) => onUpdateSettings({ ytdlpPath: e.target.value })}
                  className="w-[175px] h-[32px] px-[10px] rounded-[8px] text-[12.5px] text-[var(--text-primary)] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </div>
            </div>
          )}

          {/* DISCORD */}
          {section === 'discord' && (
            <div
              className="mt-[20px] rounded-[12px] px-[16px] py-[13px] flex items-center justify-between"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div>
                <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                  Discord Rich Presence
                </div>
                <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                  Share current song, artist, and timestamp in desktop builds.
                </div>
              </div>
              <PillSwitch
                checked={settings.discordRpc}
                onChange={(v) => onUpdateSettings({ discordRpc: v })}
                ariaLabel="Discord RPC"
              />
            </div>
          )}

          {/* CACHE & STORAGE */}
          {section === 'cache' && (
            <div
              className="mt-[20px] rounded-[12px] px-[16px] py-[6px] divide-y divide-[var(--border-subtle)]"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Auto-cache streamed songs
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px]">
                    Save streamed tracks into Library → Cached songs.
                  </div>
                </div>
                <PillSwitch
                  checked={settings.autoCachePlayedTracks}
                  onChange={(v) => onUpdateSettings({ autoCachePlayedTracks: v })}
                  ariaLabel="Auto-cache tracks"
                />
              </div>

              <div className="py-[13px] flex items-center justify-between gap-[16px]">
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Storage footprint
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-[1px] tabular-nums">
                    {cachedCount} cached ·{' '}
                    {(storageBytes / (1024 * 1024)).toFixed(1)} MB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await onClearCache();
                    const nextBytes = await estimateStorageUsageBytes();
                    setStorageBytes(nextBytes);
                  }}
                  className="h-[32px] px-[14px] rounded-[8px] text-[12.5px] font-bold text-[var(--text-primary)]"
                  style={{
                    backgroundColor: 'var(--bg-pill)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  Clear cache
                </button>
              </div>
            </div>
          )}

          {/* ABOUT / DOCS / SUPPORT */}
          {(section === 'about' || section === 'docs' || section === 'support') && (
            <div
              className="mt-[20px] rounded-[12px] p-[16px] text-[12.5px] text-[var(--text-secondary)] space-y-2.5 leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                Limy Desktop & Web Player v2.0
              </div>
              <p>
                Engineered with real-time 10-band Web Audio DSP, precision speed &amp; pitch controls, dynamic cover-art color extraction, and word-synchronized LRCLIB karaoke lyrics.
              </p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
};
