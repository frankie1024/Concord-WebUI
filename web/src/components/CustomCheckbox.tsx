import React from 'react';
import { Check } from 'lucide-react';

interface CustomCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export const CustomCheckbox: React.FC<CustomCheckboxProps> = ({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  className = '',
}) => {
  return (
    <span className={`relative inline-flex items-center justify-center shrink-0 ${className}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <span
        aria-hidden="true"
        className={`w-4 h-4 rounded-[5px] border flex items-center justify-center transition-colors duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--md-primary)]/45 ${
          disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
        }`}
        style={
          checked
            ? {
                backgroundColor: 'var(--md-primary)',
                borderColor: 'var(--md-primary)',
                color: 'var(--md-on-primary)',
              }
            : {
                backgroundColor: 'var(--md-surface)',
                borderColor: 'var(--md-outline)',
              }
        }
      >
        {checked && <Check className="w-3 h-3 stroke-[3]" />}
      </span>
    </span>
  );
};
