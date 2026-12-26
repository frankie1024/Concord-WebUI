import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useEscapeKey } from '../utils/hooks';

export interface SelectOption<T extends string | number = string> {
  value: T;
  label: string;
}

export type SelectVariant = 'pill' | 'surface' | 'compact' | 'ghost' | 'field' | 'input';

interface CustomSelectProps<T extends string | number = string> {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  icon?: React.ReactNode;
  disabled?: boolean;
  variant?: SelectVariant;
  className?: string;
  minMenuWidth?: number;
  ariaLabel?: string;
}

const VARIANT_CLASSES: Record<SelectVariant, string> = {
  pill: 'px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-xs font-medium text-[var(--md-text)]',
  surface: 'px-3 py-1.5 rounded-full bg-[var(--md-surface)] shadow-2xs hover:bg-[var(--md-surface-high)] text-xs font-medium text-[var(--md-text)]',
  compact: 'px-2.5 py-0.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[11px] font-medium text-[var(--md-text)]',
  ghost: 'px-1.5 py-0.5 rounded-full hover:bg-[var(--md-surface-high)]/60 text-xs font-medium text-[var(--md-text)]',
  field: 'px-3.5 py-2.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-sm font-medium text-[var(--md-text)]',
  input: 'px-3 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-xs font-medium text-[var(--md-text)]',
};

export function CustomSelect<T extends string | number = string>({
  value,
  options,
  onChange,
  icon,
  disabled = false,
  variant = 'pill',
  className = '',
  minMenuWidth = 132,
  ariaLabel,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selectedLabel =
    selectedIndex >= 0
      ? options[selectedIndex].label
      : value !== undefined && value !== null && String(value) !== ''
        ? String(value)
        : (options[0]?.label ?? '');

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, minMenuWidth);
    const estHeight = Math.min(options.length * 36 + 12, 260);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;

    let left = rect.left;
    if (left + menuWidth > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - menuWidth - 8);
    }
    const top = openUp ? Math.max(8, rect.top - estHeight - 6) : rect.bottom + 6;

    setPos({ top, left, width: menuWidth, openUp });
  }, [minMenuWidth, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setActiveIdx(selectedIndex >= 0 ? selectedIndex : 0);
  }, [open, updatePosition, selectedIndex]);

  // Adjust exact top after menu mounts if opening upward (accurate height)
  useLayoutEffect(() => {
    if (!open || !pos?.openUp || !menuRef.current || !triggerRef.current) return;
    const menuH = menuRef.current.offsetHeight;
    const rect = triggerRef.current.getBoundingClientRect();
    const exactTop = Math.max(8, rect.top - menuH - 6);
    if (Math.abs(exactTop - pos.top) > 1) {
      setPos((prev) => (prev ? { ...prev, top: exactTop } : prev));
    }
  }, [open, pos?.openUp, pos?.top]);

  useEscapeKey(open, () => {
    setOpen(false);
    triggerRef.current?.focus();
  });

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleScrollOrResize = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (options.length ? (i + 1) % options.length : -1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (options.length ? (i - 1 + options.length) % options.length : -1));
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (activeIdx >= 0 && activeIdx < options.length) {
          e.preventDefault();
          onChange(options[activeIdx].value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, options, activeIdx, onChange]);

  const handleSelect = (opt: SelectOption<T>) => {
    if (opt.value !== value) {
      onChange(opt.value);
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed select-none ${VARIANT_CLASSES[variant]} ${
          open ? 'ring-2 ring-[var(--md-primary)]/40 border-[var(--md-primary)]' : ''
        } ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {icon && <span className="shrink-0 text-[var(--md-text-muted)] flex items-center">{icon}</span>}
          <span className="truncate">{selectedLabel}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[var(--md-text-muted)] transition-transform duration-150 ${
            open ? 'rotate-180 text-[var(--md-primary)]' : ''
          }`}
        />
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              minWidth: `${pos.width}px`,
              maxWidth: 'calc(100vw - 16px)',
              maxHeight: '260px',
            }}
            className="z-[90] overflow-y-auto rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] shadow-2xl p-1.5 space-y-0.5 backdrop-blur-md"
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIdx;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => handleSelect(opt)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs font-medium text-left transition-colors cursor-pointer ${
                    isSelected
                      ? ''
                      : isActive
                        ? 'bg-[var(--md-surface-high)] text-[var(--md-text)]'
                        : 'text-[var(--md-text)] hover:bg-[var(--md-surface-high)]'
                  }`}
                  style={
                    isSelected
                      ? {
                          backgroundColor: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : undefined
                  }
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
