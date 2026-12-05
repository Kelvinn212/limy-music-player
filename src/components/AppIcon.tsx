import React from 'react';
import { Icon } from '@iconify/react';
import { ICONIFY_SUBSET } from 'virtual:limy-iconify-subset';

export interface AppIconProps {
  icon: string;
  size?: number | string;
  className?: string;
  style?: React.CSSProperties;
}

export const AppIcon: React.FC<AppIconProps> = React.memo(
  ({ icon, size = 20, className = '', style }) => (
    <Icon
      icon={ICONIFY_SUBSET[icon]}
      width={size}
      height={size}
      className={`shrink-0 ${className}`}
      style={style}
    />
  )
);
