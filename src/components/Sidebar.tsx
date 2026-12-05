import React from 'react';
import { AppIcon } from './AppIcon';
import { LimyLogo } from './LimyLogo';
import { isMacOS } from '../services/nativeBridge';
import type { RouteView } from '../types/music';

interface SidebarProps {
  route: RouteView;
  searchOpen: boolean;
  onNavigate: (view: RouteView) => void;
  onToggleSearch: () => void;
  onOpenSettings: () => void;
}

interface RailButtonProps {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

const RailButton: React.FC<RailButtonProps> = ({
  label,
  active = false,
  onClick,
  children,
}) => (
  <div className="relative group flex items-center justify-center">
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={`w-[44px] h-[44px] rounded-[12px] flex items-center justify-center transition-all duration-150 ease-out active:scale-95 ${
        active
          ? 'bg-[var(--bg-active-row)] text-[var(--text-primary)]'
          : 'text-[var(--nav-inactive)] hover:text-[var(--nav-hover)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {children}
    </button>

    <div
      role="tooltip"
      className="pointer-events-none opacity-0 group-hover:opacity-100 translate-x-[-4px] group-hover:translate-x-0 transition-all duration-150 absolute left-[54px] z-50 px-[10px] py-[5px] rounded-[9px] text-[12px] font-medium whitespace-nowrap"
      style={{
        backgroundColor: 'var(--bg-popover)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-popover)',
        boxShadow: 'var(--shadow-popover)',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
      }}
    >
      {label}
    </div>
  </div>
);

export const Sidebar: React.FC<SidebarProps> = ({
  route,
  searchOpen,
  onNavigate,
  onToggleSearch,
  onOpenSettings,
}) => {
  const isHome = !searchOpen && route.kind === 'home';
  const isLibrary =
    !searchOpen && (route.kind === 'library' || route.kind === 'collection');

  return (
    <aside
      className="w-[68px] h-full flex flex-col items-center shrink-0 z-30 chrome-no-select theme-surface"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
      }}
      aria-label="Primary navigation"
    >
      <button
        type="button"
        onClick={() => onNavigate({ kind: 'home' })}
        aria-label="Limy Home"
        className="pt-[16px] w-[44px] h-[44px] box-content flex items-center justify-center text-[var(--text-primary)] hover:opacity-85 active:scale-95 transition-all"
      >
        <LimyLogo size={28} />
      </button>

      <nav className="mt-[20px] flex flex-col items-center gap-[14px]">
        <RailButton
          label="Home"
          active={isHome}
          onClick={() => onNavigate({ kind: 'home' })}
        >
          <AppIcon icon="solar:home-2-bold" size={24.5} />
        </RailButton>

        <RailButton label={`Search (${isMacOS() ? '⌘K' : 'Ctrl+K'})`} active={searchOpen} onClick={onToggleSearch}>
          <AppIcon icon="mingcute:search-line" size={24.5} />
        </RailButton>

        <RailButton
          label="Library"
          active={isLibrary}
          onClick={() => onNavigate({ kind: 'library' })}
        >
          <AppIcon icon="solar:bookmark-bold" size={24.5} />
        </RailButton>
      </nav>

      <div className="mt-auto pb-[18px] flex flex-col items-center">
        <RailButton label="Settings" onClick={onOpenSettings}>
          <AppIcon icon="solar:settings-bold" size={24.5} />
        </RailButton>
      </div>
    </aside>
  );
};
