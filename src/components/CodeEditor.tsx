import React, { useRef, useEffect, useCallback, useMemo } from 'react';
import Prism from 'prismjs';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-markup'; // html, xml
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-ini';
import 'prismjs/components/prism-docker';

// ===== Language mapping =====
const EXT_LANG_MAP: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript',
  jsx: 'jsx',
  tsx: 'tsx',
  json: 'json',
  css: 'css', scss: 'css', less: 'css',
  html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup',
  py: 'python',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  yml: 'yaml', yaml: 'yaml',
  md: 'markdown',
  sql: 'sql',
  java: 'java',
  go: 'go',
  rs: 'rust',
  c: 'c', h: 'c',
  cpp: 'cpp', hpp: 'cpp', cc: 'cpp',
  toml: 'toml',
  ini: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', env: 'ini',
  vue: 'markup',
  dockerfile: 'docker',
};

function getLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile') return 'docker';
  if (lower === '.env' || lower.startsWith('.env.')) return 'ini';
  const ext = lower.split('.').pop() || '';
  return EXT_LANG_MAP[ext] || 'none';
}

// ===== Inline Prism dark theme =====
const prismThemeCSS = `
code[class*="language-"], pre[class*="language-"] {
  color: #e6e6e6;
  font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  tab-size: 2;
}
.token.comment, .token.prolog, .token.doctype, .token.cdata { color: #6b7280; }
.token.punctuation { color: #9ca3af; }
.token.property, .token.tag, .token.boolean, .token.number, .token.constant, .token.symbol { color: #f0abfc; }
.token.selector, .token.attr-name, .token.string, .token.char, .token.builtin, .token.inserted { color: #86efac; }
.token.operator, .token.entity, .token.url, .language-css .token.string, .style .token.string { color: #fbbf24; }
.token.atrule, .token.attr-value, .token.keyword { color: #60a5fa; }
.token.function, .token.class-name { color: #fde68a; }
.token.regex, .token.important, .token.variable { color: #fb923c; }
.token.important, .token.bold { font-weight: bold; }
.token.italic { font-style: italic; }
.token.deleted { color: #fca5a5; }
.token.namespace { opacity: 0.7; }
`;

// Inject theme once
let themeInjected = false;
function injectTheme() {
  if (themeInjected) return;
  const style = document.createElement('style');
  style.textContent = prismThemeCSS;
  document.head.appendChild(style);
  themeInjected = true;
}

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language?: string; // filename for auto-detection, or explicit language
  readOnly?: boolean;
  placeholder?: string;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  minLines?: number;
  maxLines?: number;
  /** Skip Prism syntax highlighting for large files to avoid UI freeze */
  skipHighlight?: boolean;
  /** When true, editor fills 100% of its parent container height */
  fillParent?: boolean;
}

const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  onChange,
  language,
  readOnly = false,
  placeholder,
  onKeyDown,
  minLines = 20,
  maxLines = 40,
  skipHighlight = false,
  fillParent = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => { injectTheme(); }, []);

  const prismLang = useMemo(() => {
    const lang = getLanguage(language || '');
    return lang === 'none' ? null : lang;
  }, [language]);

  const highlightedHtml = useMemo(() => {
    if (!value) return '';
    // Skip Prism for large files — render as plain text to avoid UI freeze
    if (skipHighlight) return value;
    if (!prismLang) return value;
    try {
      const grammar = Prism.languages[prismLang];
      if (grammar) {
        return Prism.highlight(value, grammar, prismLang);
      }
    } catch { /* ignore */ }
    return value;
  }, [value, prismLang, skipHighlight]);

  // Sync scroll
  const handleScroll = useCallback(() => {
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  }, []);

  // Tab key support
  const handleKeyDownInternal = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !readOnly) {
      e.preventDefault();
      const textarea = e.currentTarget;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const newValue = value.substring(0, start) + '  ' + value.substring(end);
      onChange(newValue);
      // Restore cursor position after React updates
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 2;
      });
    }
    onKeyDown?.(e);
  }, [value, onChange, readOnly, onKeyDown]);

  // Compute height based on content lines, capped to prevent browser crashes on huge files
  const computedStyle = useMemo(() => {
    const lineCount = (value || '').split('\n').length;
    const minPx = minLines * 22 + 8;
    const maxPx = maxLines * 22 + 8;
    // Cap height at 600px regardless of line count (use scroll instead)
    const contentPx = Math.min(lineCount * 22 + 8, 600);
    return {
      minHeight: minPx,
      maxHeight: maxPx,
      height: Math.min(Math.max(contentPx, minPx), maxPx),
    };
  }, [value, minLines, maxLines]);

  const textareaStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    width: '100%',
    height: '100%',
    margin: 0,
    border: 'none',
    padding: '8px 12px',
    background: 'transparent',
    color: 'transparent',
    caretColor: '#e6e6e6',
    resize: 'none',
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    fontSize: 13,
    lineHeight: '1.6',
    tabSize: 2,
    outline: 'none',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    zIndex: 2,
  };

  const preStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    width: '100%',
    height: '100%',
    margin: 0,
    padding: '8px 12px',
    background: '#1e1e2e',
    color: '#e6e6e6',
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    fontSize: 13,
    lineHeight: '1.6',
    tabSize: 2,
    overflow: 'hidden',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    borderRadius: 6,
    pointerEvents: 'none',
    zIndex: 1,
  };

  const rootStyle: React.CSSProperties = fillParent
    ? { position: 'relative', height: '100%', width: '100%' }
    : { position: 'relative', height: computedStyle.height, maxHeight: computedStyle.maxHeight, minHeight: computedStyle.minHeight };

  return (
    <div style={rootStyle}>
      <pre ref={preRef} style={preStyle} aria-hidden="true">
        <code
          className={prismLang ? `language-${prismLang}` : ''}
          dangerouslySetInnerHTML={{ __html: highlightedHtml + '\n' }}
        />
      </pre>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={handleScroll}
        onKeyDown={handleKeyDownInternal}
        disabled={readOnly}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        style={textareaStyle}
      />
    </div>
  );
};

export default CodeEditor;
