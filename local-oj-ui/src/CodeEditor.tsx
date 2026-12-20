import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import Prism from "prismjs";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-python";
import type { Language } from "./types";

type Props = {
  value: string;
  language: Language;
  onChange: (v: string) => void;
  onSubmitShortcut?: () => void;
};

const LANG_MAP: Record<Language, string> = {
  cpp: "cpp",
  c: "c",
  python: "python",
};

const BRACKET_PAIRS: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
};

const CLOSING_BRACKETS = new Set(Object.values(BRACKET_PAIRS));

const QUOTE_CHARS = new Set(["'", '"']);

export default function CodeEditor({ value, language, onChange, onSubmitShortcut }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);

  const highlighted = useMemo(() => {
    const grammar = Prism.languages[LANG_MAP[language]] || Prism.languages.clike;
    return Prism.highlight(value, grammar, LANG_MAP[language]);
  }, [value, language]);

  useLayoutEffect(() => {
    if (pendingSelectionRef.current && textareaRef.current) {
      const { start, end } = pendingSelectionRef.current;
      textareaRef.current.selectionStart = start;
      textareaRef.current.selectionEnd = end;
      pendingSelectionRef.current = null;
    }
  }, [value]);

  useEffect(() => {
    // keep scroll in sync on value/language changes
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  }, [value, language]);

  const syncScroll = () => {
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const applyEdit = (nextValue: string, selStart: number, selEnd = selStart) => {
    pendingSelectionRef.current = { start: selStart, end: selEnd };
    onChange(nextValue);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.altKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      onSubmitShortcut?.();
      return;
    }

    const target = e.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;

    // Auto-close brackets: ( [ { -> () [] {} (also wraps selected text)
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key in BRACKET_PAIRS) {
      e.preventDefault();
      const close = BRACKET_PAIRS[e.key];
      const selected = value.slice(start, end);
      const updated = value.slice(0, start) + e.key + selected + close + value.slice(end);
      if (selected.length > 0) {
        applyEdit(updated, start + 1, end + 1);
      } else {
        applyEdit(updated, start + 1);
      }
      return;
    }

    // Auto-close quotes: ' and " -> '' / "" (also wraps selected text)
    if (!e.ctrlKey && !e.metaKey && !e.altKey && QUOTE_CHARS.has(e.key)) {
      // Skip over an existing matching quote
      if (start === end && value[start] === e.key) {
        e.preventDefault();
        target.selectionStart = target.selectionEnd = start + 1;
        return;
      }

      e.preventDefault();
      const quote = e.key;
      const selected = value.slice(start, end);
      const updated = value.slice(0, start) + quote + selected + quote + value.slice(end);
      if (selected.length > 0) {
        applyEdit(updated, start + 1, end + 1);
      } else {
        applyEdit(updated, start + 1);
      }
      return;
    }

    // Skip over matching closing bracket when typing ) ] }
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      CLOSING_BRACKETS.has(e.key) &&
      start === end &&
      value[start] === e.key
    ) {
      e.preventDefault();
      target.selectionStart = target.selectionEnd = start + 1;
      return;
    }

    // Delete empty bracket/quote pair on Backspace: (|), [|], {|}, '|', "|" -> empty
    if (
      e.key === "Backspace" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      start === end &&
      start > 0
    ) {
      const prev = value[start - 1];
      const next = value[start];
      const isEmptyBracketPair = BRACKET_PAIRS[prev] === next;
      const isEmptyQuotePair = QUOTE_CHARS.has(prev) && prev === next;
      if (isEmptyBracketPair || isEmptyQuotePair) {
        e.preventDefault();
        const updated = value.slice(0, start - 1) + value.slice(start + 1);
        applyEdit(updated, start - 1);
        return;
      }
    }

    if (e.key === "Tab") {
      e.preventDefault();
      const updated = value.substring(0, start) + "    " + value.substring(end);
      applyEdit(updated, start + 4);
      return;
    }

    // Auto-indent on Enter (and split matching bracket pairs nicely)
    if (e.key === "Enter") {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const currentLine = value.slice(lineStart, start);
      const indent = (currentLine.match(/^\s*/) || [""])[0];
      const prevChar = start > 0 ? value[start - 1] : "";
      const nextChar = end < value.length ? value[end] : "";
      e.preventDefault();

      if (start === end && BRACKET_PAIRS[prevChar] === nextChar) {
        const innerIndent = indent + "    ";
        const insert = "\n" + innerIndent + "\n" + indent;
        const updated = value.substring(0, start) + insert + value.substring(end);
        applyEdit(updated, start + 1 + innerIndent.length);
        return;
      }

      const extra = /[{:([]\s*$/.test(currentLine) ? "    " : "";
      const insert = "\n" + indent + extra;
      const updated = value.substring(0, start) + insert + value.substring(end);
      applyEdit(updated, start + insert.length);
    }
  };

  return (
    <div className="code-editor-shell">
      <pre
        ref={preRef}
        className={`code-highlight prism-${LANG_MAP[language]}`}
        aria-hidden="true"
      >
        <code
          className={`language-${LANG_MAP[language]}`}
          dangerouslySetInnerHTML={{ __html: highlighted + "\n" }}
        />
      </pre>
      <textarea
        ref={textareaRef}
        className="code-input"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={syncScroll}
        onKeyDown={handleKeyDown}
        placeholder="Viết code ở đây..."
      />
    </div>
  );
}
