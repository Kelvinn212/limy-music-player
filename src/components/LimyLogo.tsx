import React from 'react';

const logoUrl = new URL('../assets/limy-logo.svg', import.meta.url).href;
const logoMask = `url("${logoUrl}") center / contain no-repeat`;

interface LimyLogoProps {
  size?: number;
  className?: string;
}

export const LimyLogo: React.FC<LimyLogoProps> = ({
  size = 28,
  className = '',
}) => {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: 'currentColor',
        mask: logoMask,
        WebkitMask: logoMask,
      }}
    />
  );
};

export function formatDuration(seconds: number, elapsed = false): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return elapsed ? '0:00' : '--:--';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
