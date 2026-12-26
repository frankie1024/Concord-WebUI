import { useEffect, useRef } from 'react';

type EscapeHandler = () => void;

const escapeStack: EscapeHandler[] = [];
let listening = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  const top = escapeStack[escapeStack.length - 1];
  if (top) {
    e.preventDefault();
    top();
  }
}

function ensureListener() {
  if (listening || typeof document === 'undefined') return;
  document.addEventListener('keydown', handleGlobalKeyDown);
  listening = true;
}

/**
 * Registers an Escape-key dismissal handler on a LIFO stack so nested modals
 * close one layer at a time from topmost to bottommost.
 */
export function useEscapeKey(active: boolean, onEscape: () => void): void {
  const cbRef = useRef(onEscape);
  cbRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    ensureListener();
    const entry: EscapeHandler = () => cbRef.current();
    escapeStack.push(entry);
    return () => {
      const idx = escapeStack.lastIndexOf(entry);
      if (idx !== -1) escapeStack.splice(idx, 1);
    };
  }, [active]);
}
