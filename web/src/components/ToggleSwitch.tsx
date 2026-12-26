import React from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  decorative?: boolean;
  ariaLabel?: string;
  className?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  size = 'sm',
  decorative = false,
  ariaLabel,
  className = '',
}) => {
  const isMd = size === 'md';
  const trackSize = isMd ? 'w-11 h-6' : 'w-9 h-5';
  const thumbSize = isMd ? 'w-4 h-4' : 'w-3.5 h-3.5';
  const thumbShift = isMd
    ? checked
      ? 'translate-x-[22px]'
      : 'translate-x-[3px]'
    : checked
      ? 'translate-x-[17px]'
      : 'translate-x-[2px]';

  const trackStyle: React.CSSProperties = checked
    ? {
        backgroundColor: 'var(--md-primary)',
        borderColor: 'var(--md-primary)',
      }
    : {
        backgroundColor: 'var(--md-surface-high)',
        borderColor: 'var(--md-outline)',
      };

  const thumbStyle: React.CSSProperties = checked
    ? { backgroundColor: 'var(--md-on-primary)' }
    : { backgroundColor: 'var(--md-text-muted)' };

  const sharedClasses = `relative inline-flex items-center rounded-full border transition-colors duration-150 shrink-0 ${trackSize} ${
    disabled ? 'opacity-40 cursor-not-allowed' : decorative ? '' : 'cursor-pointer'
  } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--md-primary)]/45 ${className}`;

  const thumb = (
    <span
      aria-hidden="true"
      className={`pointer-events-none block rounded-full shadow-xs transition-transform duration-200 ease-out ${thumbSize} ${thumbShift}`}
      style={thumbStyle}
    />
  );

  if (decorative) {
    return (
      <span aria-hidden="true" className={sharedClasses} style={trackStyle}>
        {thumb}
      </span>
    );
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange?.(!checked)}
      className={sharedClasses}
      style={trackStyle}
    >
      {thumb}
    </button>
  );
};
