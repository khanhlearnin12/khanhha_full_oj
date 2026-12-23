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

const INDENT_UNIT = "    ";

const isWordChar = (ch?: string): boolean => !!ch && /[A-Za-z0-9_]/.test(ch);

/** Kiểm tra con trỏ có đang nằm trong chuỗi/comment hay phía trước 1 từ không. */
function caretContext(text: string, pos: number): {
  inString: boolean;
  inComment: boolean;
  nextIsWord: boolean;
} {
  const prefix = text.slice(0, pos);
  let inLineComment = false;
  let inBlockComment = false;
  let quote: string | null = null;
  for (let i = 0; i < prefix.length; i++) {
    const c = prefix[i];
    const next = prefix[i + 1];
    if (inLineComment) {
      if (c === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
    }
  }
  return {
    inString: !!quote,
    inComment: inLineComment || inBlockComment,
    nextIsWord: isWordChar(text[pos]),
  };
}

export default function CodeEditor({ value, language, onChange, onSubmitShortcut }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);

  const normalizedValue = value.replace(/\r\n?/g, "\n");
  const lineCount = useMemo(() => normalizedValue.split("\n").length, [normalizedValue]);
  const lineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, i) => i + 1).join("\n"),
    [lineCount],
  );

  const highlighted = useMemo(() => {
    const grammar = Prism.languages[LANG_MAP[language]] || Prism.languages.clike;
    const html = Prism.highlight(normalizedValue, grammar, LANG_MAP[language]);
    // Giữ 1 ký tự ở dòng cuối để <pre> không bị co chiều cao khi code kết thúc bằng \n.
    return html.endsWith("\n") ? `${html} ` : `${html}\n`;
  }, [normalizedValue, language]);

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (pendingSelectionRef.current && ta) {
      const { start, end } = pendingSelectionRef.current;
      ta.selectionStart = start;
      ta.selectionEnd = end;
      pendingSelectionRef.current = null;
    }
    syncScroll();
  }, [value]);

  useEffect(() => {
    syncScroll();
  }, [language]);

  const applyEdit = (nextValue: string, selStart: number, selEnd = selStart) => {
    pendingSelectionRef.current = { start: selStart, end: selEnd };
    onChange(nextValue);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Không can thiệp khi đang gõ IME (tiếng Việt / tiếng Trung) hay đang undo/redo.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") return;

    if ((e.altKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      onSubmitShortcut?.();
      return;
    }

    const target = e.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const text = value;
    const hasModifier = e.ctrlKey || e.metaKey || e.altKey;
    const ctx = caretContext(text, start);
    // Không tự đóng cặp khi đang ở trong chuỗi/comment hoặc ngay trước một từ
    // (vd. `if (|x > 0)` hay `printf("it's|")`).
    const shouldAutoClose = !ctx.inString && !ctx.inComment && !(start === end && ctx.nextIsWord);

    if (!hasModifier && shouldAutoClose && e.key in BRACKET_PAIRS) {
      e.preventDefault();
      const close = BRACKET_PAIRS[e.key];
      const selected = text.slice(start, end);
      const updated = text.slice(0, start) + e.key + selected + close + text.slice(end);
      if (selected.length > 0) {
        applyEdit(updated, start + 1, end + 1);
      } else {
        applyEdit(updated, start + 1);
      }
      return;
    }

    if (!hasModifier && QUOTE_CHARS.has(e.key)) {
      if (start === end && text[start] === e.key) {
        // Đang nằm trước dấu đóng của chuỗi -> nhảy qua; ngược lại cứ gõ dấu mở (không tự chèn cặp).
        if (ctx.inString && !ctx.inComment) {
          e.preventDefault();
          target.selectionStart = target.selectionEnd = start + 1;
        }
        return;
      }
      if (!shouldAutoClose) return;
      e.preventDefault();
      const quote = e.key;
      const selected = text.slice(start, end);
      const updated = text.slice(0, start) + quote + selected + quote + text.slice(end);
      if (selected.length > 0) {
        applyEdit(updated, start + 1, end + 1);
      } else {
        applyEdit(updated, start + 1);
      }
      return;
    }

    if (!hasModifier && CLOSING_BRACKETS.has(e.key) && start === end && text[start] === e.key) {
      e.preventDefault();
      target.selectionStart = target.selectionEnd = start + 1;
      return;
    }

    if (
      e.key === "Backspace" &&
      !hasModifier &&
      start === end &&
      start > 0
    ) {
      const prev = text[start - 1];
      const next = text[start];
      if (BRACKET_PAIRS[prev] === next || (QUOTE_CHARS.has(prev) && prev === next)) {
        e.preventDefault();
        applyEdit(text.slice(0, start - 1) + text.slice(start + 1), start - 1);
        return;
      }
    }

    if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) {
        // Shift+Tab: bỏ 1 mức thụt lề của dòng/đoạn đang chọn
        const from = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const blockEnd = end > start ? end : text.indexOf("\n", end) === -1 ? text.length : text.indexOf("\n", end);
        const block = text.slice(from, blockEnd);
        const lines = block.split("\n");
        let removed = 0;
        const nextLines = lines.map((line) => {
          if (line.startsWith(INDENT_UNIT)) {
            removed += INDENT_UNIT.length;
            return line.slice(INDENT_UNIT.length);
          }
          const m = line.match(/^ {1,4}/);
          if (m) {
            removed += m[0].length;
            return line.slice(m[0].length);
          }
          return line;
        });
        const deltaFirst = nextLines[0].length - lines[0].length;
        const updated = text.slice(0, from) + nextLines.join("\n") + text.slice(blockEnd);
        applyEdit(
          updated,
          Math.max(from, start + deltaFirst),
          Math.max(from, end + removed),
        );
        return;
      }
      if (start !== end) {
        // Tab với vùng chọn: thụt tất cả dòng được chọn
        const from = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const blockEnd = text.indexOf("\n", end) === -1 ? text.length : text.indexOf("\n", end);
        const block = text.slice(from, blockEnd);
        const added = block.split("\n").length * INDENT_UNIT.length;
        const updated = text.slice(0, from) + INDENT_UNIT + block.replace(/\n/g, "\n" + INDENT_UNIT) + text.slice(blockEnd);
        applyEdit(updated, start + INDENT_UNIT.length, end + added);
        return;
      }
      const updated = text.slice(0, start) + INDENT_UNIT + text.slice(end);
      applyEdit(updated, start + INDENT_UNIT.length);
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const currentLine = text.slice(lineStart, start);
      const indent = (currentLine.match(/^\s*/) || [""])[0];
      const prevChar = start > 0 ? text[start - 1] : "";
      const nextChar = end < text.length ? text[end] : "";
      e.preventDefault();

      if (start === end && BRACKET_PAIRS[prevChar] === nextChar) {
        const innerIndent = indent + INDENT_UNIT;
        const insert = "\n" + innerIndent + "\n" + indent;
        const updated = text.slice(0, start) + insert + text.slice(end);
        applyEdit(updated, start + 1 + innerIndent.length);
        return;
      }

      const extra = /[{:([]\s*$/.test(currentLine) ? INDENT_UNIT : "";
      const insert = "\n" + indent + extra;
      const updated = text.slice(0, start) + insert + text.slice(end);
      applyEdit(updated, start + insert.length);
    }
  };

  return (
    <div className="code-editor-shell">
      <div className="code-editor-gutter" ref={gutterRef} aria-hidden="true">
        <pre>{lineNumbers}</pre>
      </div>
      <div className="code-editor-layers">
        <pre
          ref={preRef}
          className={`code-highlight prism-${LANG_MAP[language]}`}
          aria-hidden="true"
        >
          <code
            className={`language-${LANG_MAP[language]}`}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        </pre>
        {!value && <div className="code-editor-placeholder">Viết code ở đây...</div>}
        <textarea
          ref={textareaRef}
          className="code-input"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          wrap="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
          aria-label="Code editor"
        />
      </div>
    </div>
  );
}
