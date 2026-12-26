import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Maximize2, Minimize2, WrapText } from 'lucide-react';
import { copyToClipboard } from '../utils/browser';
import { formatBytes } from '../utils/format';

interface YamlEditorProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  title?: string;
  className?: string;
}

const HIGHLIGHT_MAX_LINES = 4000;
const HIGHLIGHT_MAX_CHARS = 256 * 1024;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Single-pass tokenizer for flow-style collections like { name: 'HK', port: 443 } or ['a', 'b']
const FLOW_TOKEN_RE =
  /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[{}\[\],]|([a-zA-Z0-9_@.-]+)(\s*:)|\b(?:true|false|null|~)\b|-?\d+(?:\.\d+)?/g;

function highlightFlow(raw: string): string {
  let out = '';
  let last = 0;
  FLOW_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FLOW_TOKEN_RE.exec(raw)) !== null) {
    if (match.index > last) {
      out += escapeHtml(raw.slice(last, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("'") || tok.startsWith('"')) {
      out += `<span class="text-emerald-700 dark:text-emerald-300">${escapeHtml(tok)}</span>`;
    } else if (tok === '{' || tok === '}' || tok === '[' || tok === ']' || tok === ',') {
      out += `<span class="text-amber-600 dark:text-amber-300">${escapeHtml(tok)}</span>`;
    } else if (match[1] && match[2]) {
      out += `<span class="text-sky-700 dark:text-sky-300">${escapeHtml(match[1])}</span>${escapeHtml(match[2])}`;
    } else if (/^(?:true|false|null|~)$/.test(tok)) {
      out += `<span class="text-violet-700 dark:text-violet-300 font-medium">${tok}</span>`;
    } else {
      out += `<span class="text-teal-700 dark:text-teal-300">${tok}</span>`;
    }
    last = match.index + tok.length;
  }
  if (last < raw.length) {
    out += escapeHtml(raw.slice(last));
  }
  return out;
}

function splitInlineComment(raw: string): [string, string] {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return [raw.slice(0, i), raw.slice(i)];
    }
  }
  return [raw, ''];
}

function highlightScalar(raw: string): string {
  const [valPart, commentPart] = splitInlineComment(raw);
  const trimmed = valPart.trim();
  let highlighted: string;

  if (!trimmed) {
    highlighted = escapeHtml(valPart);
  } else if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    highlighted = highlightFlow(valPart);
  } else if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    highlighted = `<span class="text-emerald-700 dark:text-emerald-300">${escapeHtml(valPart)}</span>`;
  } else if (/^(?:true|false|null|~|yes|no)$/i.test(trimmed)) {
    highlighted = `<span class="text-violet-700 dark:text-violet-300 font-medium">${escapeHtml(valPart)}</span>`;
  } else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    highlighted = `<span class="text-teal-700 dark:text-teal-300">${escapeHtml(valPart)}</span>`;
  } else if (trimmed === '|' || trimmed === '>' || trimmed === '|-' || trimmed === '>-') {
    highlighted = `<span class="text-amber-600 dark:text-amber-300 font-medium">${escapeHtml(valPart)}</span>`;
  } else {
    highlighted = escapeHtml(valPart);
  }

  if (commentPart) {
    highlighted += `<span class="text-slate-400 dark:text-slate-500 italic">${escapeHtml(commentPart)}</span>`;
  }
  return highlighted;
}

const KEY_LINE_RE = /^(\s*)(-\s+)?([^:#\n][^:\n]*?)(\s*:)(.*)$/;

function highlightYamlLine(rawLine: string): string {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  if (!line) return ' ';
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return `<span class="text-slate-400 dark:text-slate-500 italic">${escapeHtml(line)}</span>`;
  }
  if (/^---\s*$/.test(trimmed) || /^\.\.\.\s*$/.test(trimmed)) {
    return `<span class="text-amber-600 dark:text-amber-300 font-semibold">${escapeHtml(line)}</span>`;
  }

  const keyMatch = KEY_LINE_RE.exec(line);
  if (keyMatch) {
    const [, indent, dash, key, colon, rest] = keyMatch;
    const isRuleLine = Boolean(dash) && !rest.trim() && key.includes(',');
    if (!isRuleLine) {
      let out = escapeHtml(indent);
      if (dash) {
        out += `<span class="text-amber-600 dark:text-amber-300 font-semibold">${escapeHtml(dash)}</span>`;
      }
      out += `<span class="text-sky-700 dark:text-sky-300 font-medium">${escapeHtml(key)}</span>`;
      out += `<span class="text-[var(--md-text-muted)]">${escapeHtml(colon)}</span>`;
      if (rest) {
        out += highlightScalar(rest);
      }
      return out;
    }
  }

  const listMatch = /^(\s*)(-\s+)(.*)$/.exec(line);
  if (listMatch) {
    const [, indent, dash, rest] = listMatch;
    return `${escapeHtml(indent)}<span class="text-amber-600 dark:text-amber-300 font-semibold">${escapeHtml(dash)}</span>${highlightScalar(rest)}`;
  }

  return highlightScalar(line);
}

export const YamlEditor: React.FC<YamlEditorProps> = ({
  value,
  onChange,
  readOnly = false,
  placeholder,
  title,
  className = '',
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const [wordWrap, setWordWrap] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => (value ? value.split('\n') : ['']), [value]);
  const lineCount = lines.length;
  const charCount = value.length;
  const highlightEnabled = lineCount <= HIGHLIGHT_MAX_LINES && charCount <= HIGHLIGHT_MAX_CHARS;

  const highlightedHtml = useMemo(() => {
    if (!highlightEnabled) return '';
    return lines.map(highlightYamlLine).join('\n') + '\n';
  }, [highlightEnabled, lines]);

  const gutterNumbers = useMemo(() => {
    const arr = new Array<string>(lineCount);
    for (let i = 0; i < lineCount; i++) {
      arr[i] = String(i + 1);
    }
    return arr.join('\n');
  }, [lineCount]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const syncScroll = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly || !onChange) return;
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    if (e.shiftKey) {
      const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const lineEndIdx = value.indexOf('\n', end);
      const blockEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const block = value.slice(lineStart, blockEnd);
      const unindented = block.replace(/^ {1,2}/gm, '');
      const removedBeforeStart = block.slice(0, start - lineStart).length -
        block.slice(0, start - lineStart).replace(/^ {1,2}/gm, '').length;
      const removedTotal = block.length - unindented.length;
      const next = value.slice(0, lineStart) + unindented + value.slice(blockEnd);
      onChange(next);
      requestAnimationFrame(() => {
        ta.selectionStart = Math.max(lineStart, start - removedBeforeStart);
        ta.selectionEnd = Math.max(ta.selectionStart, end - removedTotal);
      });
      return;
    }

    if (start === end) {
      const next = value.slice(0, start) + '  ' + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        ta.selectionStart = start + 2;
        ta.selectionEnd = start + 2;
      });
      return;
    }

    // Indent multi-line selection
    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const selectedBlock = value.slice(lineStart, end);
    const indented = selectedBlock.replace(/^/gm, '  ');
    const added = indented.length - selectedBlock.length;
    const next = value.slice(0, lineStart) + indented + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      ta.selectionStart = start + 2;
      ta.selectionEnd = end + added;
    });
  };

  const handleCopy = async () => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const wrapClass = wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre';
  const scrollClass = wordWrap ? 'overflow-y-scroll overflow-x-hidden' : 'overflow-y-scroll overflow-x-auto';

  const editorBody = (
    <div
      className={`flex flex-col rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-low)] overflow-hidden ${
        fullscreen ? 'fixed inset-3 sm:inset-6 z-[80] shadow-2xl bg-[var(--md-surface)]' : 'flex-1 min-h-0'
      } ${className}`}
    >
      {/* Compact Editor Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--md-outline-variant)] bg-[var(--md-surface)]/80 text-[11px] text-[var(--md-text-muted)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono font-semibold text-[var(--md-text)]">
            {title || 'YAML'}
          </span>
          <span className="tabular-nums">
            {lineCount.toLocaleString()} 行 · {formatBytes(charCount)}
          </span>
          {!highlightEnabled && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px]">
              超大文件 · 极速纯文本
            </span>
          )}
          {readOnly && (
            <span className="px-1.5 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[10px]">
              只读
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setWordWrap((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--md-surface-high)] cursor-pointer transition-colors ${
              wordWrap ? 'text-[var(--md-primary)] bg-[var(--md-primary-container)]/40' : ''
            }`}
            title={wordWrap ? '关闭自动换行' : '开启自动换行'}
          >
            <WrapText className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">换行</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--md-surface-high)] cursor-pointer transition-colors"
            title="复制全部内容"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">{copied ? '已复制' : '复制'}</span>
          </button>

          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--md-surface-high)] cursor-pointer transition-colors"
            title={fullscreen ? '退出全屏 (Esc)' : '全屏编辑'}
          >
            {fullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">{fullscreen ? '退出' : '全屏'}</span>
          </button>
        </div>
      </div>

      {/* Gutter + Highlighted Code Area */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden font-mono text-xs leading-[1.6]">
        {!wordWrap && (
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="select-none shrink-0 overflow-hidden py-3 px-2.5 text-right text-[var(--md-text-muted)]/60 bg-[var(--md-surface)]/40 border-r border-[var(--md-outline-variant)]/70 whitespace-pre tabular-nums min-w-[3.25rem]"
          >
            {gutterNumbers}
          </div>
        )}

        <div className="relative flex-1 min-w-0 h-full overflow-hidden">
          {highlightEnabled && (
            <pre
              ref={preRef}
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 m-0 p-3 font-mono text-xs leading-[1.6] text-[var(--md-text)] ${wrapClass} ${scrollClass}`}
              dangerouslySetInnerHTML={{
                __html: value
                  ? highlightedHtml
                  : `<span class="text-[var(--md-text-muted)]/55">${escapeHtml(placeholder || '')}</span>`,
              }}
            />
          )}

          <textarea
            ref={textareaRef}
            value={value}
            readOnly={readOnly}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            wrap={wordWrap ? 'soft' : 'off'}
            placeholder={highlightEnabled ? '' : placeholder}
            onChange={(e) => onChange?.(e.target.value)}
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            className={`relative z-10 w-full h-full m-0 p-3 bg-transparent font-mono text-xs leading-[1.6] outline-none resize-none ${wrapClass} ${scrollClass} ${
              highlightEnabled
                ? 'text-transparent caret-[var(--md-text)] selection:bg-[var(--md-primary)]/25'
                : 'text-[var(--md-text)]'
            }`}
          />
        </div>
      </div>
    </div>
  );

  if (fullscreen && typeof document !== 'undefined') {
    return createPortal(
      <>
        <div
          className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-xs"
          onClick={() => setFullscreen(false)}
        />
        {editorBody}
      </>,
      document.body
    );
  }

  return editorBody;
};
