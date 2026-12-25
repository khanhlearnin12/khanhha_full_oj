import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

type Suggestion = {
  label: string;
  insertText: string;
  detail?: string;
  kind?: "keyword" | "fn" | "ident" | "snippet";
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
const ANGLE_OPEN = "<";
const ANGLE_CLOSE = ">";

function shouldAutoCloseAngleBracket(text: string, start: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const before = text.slice(lineStart, start);
  // #include <...>
  if (/^\s*#\s*include\s*$/.test(before) || /^\s*#\s*include\s*<[^>]*$/.test(before)) return true;
  // template< ... >
  if (/\btemplate\s*$/.test(before)) return true;
  const prev = before.length > 0 ? before[before.length - 1] : "";
  // vector<int>, pair<string, ...> (attached to identifier), but not "<<" and not comparison "a < b"
  if (prev === "<") return false; // avoid turning << into <<>>
  if (/[A-Za-z0-9_]/.test(prev)) return true;
  return false;
}

const INDENT_UNIT = "    ";
const MAX_SUGGESTIONS = 40;

const isWordChar = (ch?: string): boolean => !!ch && /[A-Za-z0-9_]/.test(ch);

const CPP_KEYWORDS = [
  "alignas","alignof","and","auto","break","case","catch","class","const","constexpr","continue","decltype","default","delete","do","else","enum","explicit","export","extern","false","for","friend","goto","if","inline","namespace","new","noexcept","nullptr","operator","private","protected","public","return","sizeof","static","struct","switch","template","this","throw","true","try","typedef","typename","using","virtual","while",
  "int","long","short","char","bool","float","double","void","unsigned","signed","size_t",
  "include","define","ifdef","ifndef","endif","pragma",
];
const CPP_COMMON = [
  "std","cout","cin","cerr","endl","string","vector","pair","map","set","unordered_map","unordered_set","queue","priority_queue","stack","deque","array","tuple","bitset",
  "push_back","emplace_back","pop_back","push","pop","top","front","back","begin","end","rbegin","rend","size","empty","clear","insert","erase","find","count","lower_bound","upper_bound","sort","reverse","swap","first","second",
  "make_pair","make_tuple","getline","substr","to_string","stoi","stoll","abs","max","min","gcd","lcm","__gcd",
  "ios_base::sync_with_stdio(false);","cin.tie(NULL);",
];
const C_KEYWORDS = [
  "auto","break","case","char","const","continue","default","do","double","else","enum","extern","float","for","goto","if","inline","int","long","register","restrict","return","short","signed","sizeof","static","struct","switch","typedef","union","unsigned","void","volatile","while","_Bool","_Alignof","_Alignas",
  "include","define","ifdef","ifndef","endif","pragma",
];
const C_COMMON = [
  "printf","scanf","puts","gets","malloc","calloc","realloc","free","memset","memcpy","strlen","strcmp","strcpy","strcat","size_t","NULL","EOF","stdin","stdout","stderr",
  "main","return 0;",
];
const PY_KEYWORDS = [
  "False","None","True","and","as","assert","async","await","break","class","continue","def","del","elif","else","except","finally","for","from","global","if","import","in","is","lambda","nonlocal","not","or","pass","raise","return","try","while","with","yield","match","case",
];
const PY_COMMON = [
  "print","input","len","range","enumerate","zip","map","filter","sorted","list","dict","set","tuple","int","str","float","bool","sum","min","max","abs","append","extend","pop","split","join","strip","lower","upper","replace","startswith","endswith","keys","values","items","get","open","read","write",
  "sys","math","collections","heapq","bisect","itertools","functools","defaultdict","deque","Counter","stdin","stdout",
  "def main():","if __name__ == \"__main__\":","main()",
];

const MEMBER_SUGGESTIONS: Record<string, string[]> = {
  vector: ["push_back()","emplace_back()","pop_back()","back()","front()","size()","empty()","clear()","begin()","end()","rbegin()","rend()","insert()","erase()","resize()","assign()","at()","data()"],
  string: ["push_back()","pop_back()","back()","front()","size()","length()","empty()","clear()","substr()","find()","rfind()","erase()","insert()","replace()","begin()","end()","c_str()"],
  set: ["insert()","erase()","find()","count()","lower_bound()","upper_bound()","size()","empty()","clear()","begin()","end()"],
  map: ["insert()","erase()","find()","count()","lower_bound()","upper_bound()","size()","empty()","clear()","begin()","end()","at()","operator[]"],
  unordered_map: ["insert()","erase()","find()","count()","size()","empty()","clear()","begin()","end()","at()","operator[]"],
  unordered_set: ["insert()","erase()","find()","count()","size()","empty()","clear()","begin()","end()"],
  queue: ["push()","pop()","front()","back()","size()","empty()"],
  priority_queue: ["push()","pop()","top()","size()","empty()"],
  stack: ["push()","pop()","top()","size()","empty()"],
  deque: ["push_back()","push_front()","pop_back()","pop_front()","front()","back()","size()","empty()","clear()","begin()","end()"],
  list: ["append()","extend()","insert()","remove()","pop()","clear()","index()","count()","sort()","reverse()","copy()"],
  dict: ["get()","keys()","values()","items()","update()","pop()","clear()","setdefault()"],
  pyset: ["add()","remove()","discard()","pop()","clear()","union()","intersection()","difference()"],
  str: ["split()","join()","strip()","lower()","upper()","replace()","startswith()","endswith()","find()","format()"],
};

function getStaticSuggestions(language: Language): Suggestion[] {
  const base: string[] = language === "cpp" ? [...CPP_KEYWORDS, ...CPP_COMMON]
    : language === "c" ? [...C_KEYWORDS, ...C_COMMON]
    : [...PY_KEYWORDS, ...PY_COMMON];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const s of base) {
    if (seen.has(s)) continue;
    seen.add(s);
    out.push({ label: s, insertText: s, kind: s.endsWith("()") || s.includes("(") ? "fn" : "keyword" });
  }
  return out;
}

function collectIdentifiers(text: string): string[] {
  const re = /[A-Za-z_][A-Za-z0-9_]{1,40}/g;
  const counts = new Map<string, number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const w = m[0];
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([w]) => w);
}

function getMemberObjectName(text: string, dotPos: number): string | null {
  // match identifier before '.' (skip whitespace)
  let i = dotPos - 1;
  while (i >= 0 && /[ \t]/.test(text[i])) i--;
  let end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--;
  const name = text.slice(i + 1, end);
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : null;
}

function inferMemberKind(text: string, name: string, language: Language): string | null {
  if (language === "cpp" || language === "c") {
    const decl = new RegExp(`\\b(vector|string|set|map|unordered_map|unordered_set|queue|priority_queue|stack|deque)\\s*<[^;\\n]*>\\s*${name}\\b`);
    const m = text.match(decl);
    if (m) return m[1];
    // simple heuristic: common names
    if (/^(v|vec|arr|nums|a|b)$/.test(name)) return "vector";
    if (/^(s|str)$/.test(name)) return "string";
    if (/^(mp|m|freq|cnt)$/.test(name)) return "map";
    if (/^(st|ms)$/.test(name)) return "set";
    if (/^(q)$/.test(name)) return "queue";
    if (/^(pq|heap)$/.test(name)) return "priority_queue";
    if (/^(dq)$/.test(name)) return "deque";
    if (/^(stk)$/.test(name)) return "stack";
    return null;
  }
  // python heuristics
  if (/^(s|str|line|name|word)$/.test(name)) return "str";
  if (/^(d|dict|mp|freq|cnt|count)$/.test(name)) return "dict";
  if (/^(st|seen|vis)$/.test(name)) return "pyset";
  if (/^(arr|nums|a|b|res|ans|lst)$/.test(name)) return "list";
  return null;
}

type SuggestionContext = {
  start: number;
  end: number;
  query: string;
  kind: "member" | "ident";
};

function getSuggestionContext(text: string, pos: number): SuggestionContext | null {
  if (pos < 0 || pos > text.length) return null;
  // member access: ... name.|partial
  let i = pos - 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--;
  const query = text.slice(i + 1, pos);
  const dotPos = i;
  if (dotPos >= 0 && text[dotPos] === ".") {
    // ensure it's not a decimal like 1.2
    const beforeDot = text[dotPos - 1];
    if (beforeDot && /[0-9]/.test(beforeDot)) return null;
    return { start: i + 1, end: pos, query, kind: "member" };
  }
  // identifier trigger (only when typing an ident of length >= 1)
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(query) && query.length >= 1) {
    return { start: i + 1, end: pos, query, kind: "ident" };
  }
  return null;
}

function buildSuggestions(text: string, pos: number, language: Language, manual: boolean): { items: Suggestion[]; ctx: SuggestionContext } | null {
  const cc = caretContext(text, pos);
  // Don't autocomplete inside comments. In strings allow only manual trigger.
  if (cc.inComment) return null;
  if (cc.inString && !manual) return null;

  const ctx = getSuggestionContext(text, pos);
  // manual trigger (Ctrl+Space): allow empty query at identifier position
  if (!ctx) {
    if (!manual) return null;
    const items = filterAndRank([], "", text, language, "ident");
    if (items.length === 0) return null;
    return { items, ctx: { start: pos, end: pos, query: "", kind: "ident" } };
  }
  if (!manual && ctx.kind === "ident" && ctx.query.length < 2) return null;
  const items = filterAndRank([], ctx.query, text, language, ctx.kind, ctx.start);
  if (items.length === 0) return null;
  return { items, ctx };
}

function filterAndRank(_seed: Suggestion[], query: string, text: string, language: Language, kind: "member" | "ident", tokenStart?: number): Suggestion[] {
  const q = query;
  const ql = q.toLowerCase();
  const seen = new Set<string>();
  const out: Suggestion[] = [];

  const push = (s: Suggestion) => {
    const key = s.insertText + "::" + s.label;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };

  if (kind === "member") {
    const dotPos = (tokenStart ?? 0) - 1;
    const obj = getMemberObjectName(text, dotPos);
    const inferred = obj ? inferMemberKind(text, obj, language) : null;
    const pool: string[] = [];
    if (inferred && MEMBER_SUGGESTIONS[inferred]) pool.push(...MEMBER_SUGGESTIONS[inferred]);
    // generic fallbacks
    pool.push(...(MEMBER_SUGGESTIONS.vector || []));
    if (language === "python") pool.push(...(MEMBER_SUGGESTIONS.list || []), ...(MEMBER_SUGGESTIONS.dict || []), ...(MEMBER_SUGGESTIONS.str || []), ...(MEMBER_SUGGESTIONS.pyset || []));
    for (const name of pool) {
      if (ql && !name.toLowerCase().startsWith(ql) && !name.toLowerCase().includes(ql)) continue;
      push({ label: name, insertText: name, detail: obj ? `${obj}.` : "member", kind: "fn" });
    }
  } else {
    for (const s of getStaticSuggestions(language)) {
      if (ql && !s.label.toLowerCase().startsWith(ql) && !s.label.toLowerCase().includes(ql)) continue;
      push(s);
    }
    for (const id of collectIdentifiers(text)) {
      if (ql && !id.toLowerCase().startsWith(ql) && !id.toLowerCase().includes(ql)) continue;
      push({ label: id, insertText: id, kind: "ident", detail: "buffer" });
    }
  }

  const scored = out.map((s, idx) => {
    const label = s.label.toLowerCase();
    let score = 100;
    if (!ql) score = 50;
    else if (label === ql) score = 0;
    else if (label.startsWith(ql)) score = 1;
    else if (label.includes(ql)) score = 5;
    else score = 50;
    // prefer shorter, then kind
    score += Math.min(s.label.length, 30) * 0.01;
    if (s.kind === "ident") score += 0.02;
    return { s, score, idx };
  });
  scored.sort((a, b) => a.score - b.score || a.s.label.localeCompare(b.s.label) || a.idx - b.idx);
  return scored.slice(0, MAX_SUGGESTIONS).map((x) => x.s);
}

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
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [suggestionCtx, setSuggestionCtx] = useState<SuggestionContext | null>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [popupPos, setPopupPos] = useState({ top: 28, left: 8 });
  const [prevLanguage, setPrevLanguage] = useState(language);
  if (prevLanguage !== language) {
    setPrevLanguage(language);
    setSuggestOpen(false);
    setSuggestions([]);
    setSuggestionIndex(0);
    setSuggestionCtx(null);
  }
  const activeSuggestionIndex = suggestions.length === 0 ? 0 : Math.min(suggestionIndex, suggestions.length - 1);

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

  function closeSuggestions() {
    setSuggestOpen(false);
    setSuggestions([]);
    setSuggestionIndex(0);
    setSuggestionCtx(null);
  }

  const getCaretCoordinates = (caret: number, text: string) => {
    const ta = textareaRef.current;
    const textBefore = text.slice(0, caret);
    const lines = textBefore.split("\n");
    const row = lines.length - 1;
    const col = lines[lines.length - 1].length;
    const lineHeight = 22;
    const paddingTop = 12;
    const paddingLeft = 14;
    const charWidth = 8.2; // approx for 14px monospace
    const top = paddingTop + row * lineHeight - (ta?.scrollTop ?? 0) + lineHeight;
    const left = paddingLeft + col * charWidth - (ta?.scrollLeft ?? 0);
    return { top, left };
  };

  const refreshSuggestions = (nextText: string, caret: number, manual = false) => {
    const built = buildSuggestions(nextText, caret, language, manual);
    if (!built) {
      closeSuggestions();
      return;
    }
    const pos = getCaretCoordinates(caret, nextText);
    const maxLeft = 520;
    setPopupPos({
      top: Math.max(28, Math.min(pos.top, 320)),
      left: Math.max(8, Math.min(pos.left, maxLeft)),
    });
    setSuggestions(built.items);
    setSuggestionCtx(built.ctx);
    setSuggestionIndex(0);
    setSuggestOpen(true);
  };

  const applyEdit = (nextValue: string, selStart: number, selEnd = selStart) => {
    pendingSelectionRef.current = { start: selStart, end: selEnd };
    onChange(nextValue);
    // refresh suggestions based on new caret
    requestAnimationFrame(() => refreshSuggestions(nextValue, selStart, false));
  };

  const acceptSuggestion = (index = activeSuggestionIndex) => {
    const s = suggestions[index];
    const ctx = suggestionCtx;
    const ta = textareaRef.current;
    if (!s || !ctx || !ta) return;
    const start = ctx.start;
    const end = Math.max(ctx.end, ta.selectionStart);
    const next = value.slice(0, start) + s.insertText + value.slice(end);
    let caret = start + s.insertText.length;
    // Place cursor inside () when suggestion ends with ()
    if (s.insertText.endsWith("()")) caret -= 1;
    pendingSelectionRef.current = { start: caret, end: caret };
    onChange(next);
    closeSuggestions();
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    const caret = e.target.selectionStart;
    onChange(next);
    // Defer so textarea selection is stable.
    requestAnimationFrame(() => refreshSuggestions(next, caret, false));
  };

  const handleSelectOrClick = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    // If caret moved away from current token context, close suggestions.
    const built = buildSuggestions(value, ta.selectionStart, language, false);
    if (!built) {
      // keep manual-empty state closed; don't be aggressive
      if (suggestOpen) closeSuggestions();
      return;
    }
    // Update context but keep list stable only when prefix context changed; simplest: refresh.
    setSuggestionCtx(built.ctx);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Không can thiệp khi đang gõ IME (tiếng Việt / tiếng Trung) hay đang undo/redo.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { closeSuggestions(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { closeSuggestions(); return; }

    // Manual autocomplete trigger
    if ((e.ctrlKey || e.metaKey) && e.key === " ") {
      e.preventDefault();
      const ta = e.currentTarget;
      refreshSuggestions(value, ta.selectionStart, true);
      return;
    }

    if ((e.altKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      closeSuggestions();
      onSubmitShortcut?.();
      return;
    }

    const target = e.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const text = value;
    const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

    // Autocomplete navigation/accept/dismiss while popup is open
    if (suggestOpen && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSuggestionIndex((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSuggestionIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        acceptSuggestion();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSuggestions();
        return;
      }
    }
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

    // Smart < > auto-close: only in type/template/include contexts, not comparisons.
    if (!hasModifier && e.key === ANGLE_OPEN && shouldAutoClose) {
      if (start === end && text[start] === ANGLE_OPEN) {
        // don't interfere with typing "<<"
        // fall through to normal insert
      } else if (start !== end || shouldAutoCloseAngleBracket(text, start)) {
        e.preventDefault();
        const selected = text.slice(start, end);
        const updated = text.slice(0, start) + ANGLE_OPEN + selected + ANGLE_CLOSE + text.slice(end);
        if (selected.length > 0) {
          applyEdit(updated, start + 1, end + 1);
        } else {
          applyEdit(updated, start + 1);
        }
        return;
      }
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

    if (!hasModifier && (CLOSING_BRACKETS.has(e.key) || e.key === ANGLE_CLOSE) && start === end && text[start] === e.key) {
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
      if (
        BRACKET_PAIRS[prev] === next ||
        (QUOTE_CHARS.has(prev) && prev === next) ||
        (prev === ANGLE_OPEN && next === ANGLE_CLOSE)
      ) {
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
          onChange={handleChange}
          onScroll={() => { syncScroll(); /* keep popup anchored by re-render not needed */ }}
          onKeyDown={handleKeyDown}
          onClick={handleSelectOrClick}
          onBlur={() => { /* delay so click on suggestion can register */ setTimeout(() => closeSuggestions(), 120); }}
          aria-label="Code editor"
        />
        {suggestOpen && suggestions.length > 0 && suggestionCtx && (
          <div className="code-suggest-popup" style={{ top: popupPos.top, left: popupPos.left }} role="listbox" aria-label="Code suggestions">
            {suggestions.map((s, idx) => (
              <button
                key={`${s.insertText}-${idx}`}
                type="button"
                className={`code-suggest-item${idx === activeSuggestionIndex ? " active" : ""}`}
                onMouseDown={(ev) => { ev.preventDefault(); acceptSuggestion(idx); }}
                onMouseEnter={() => setSuggestionIndex(idx)}
                role="option"
                aria-selected={idx === activeSuggestionIndex}
              >
                <span className="code-suggest-label">{s.label}</span>
                {s.detail && <span className="code-suggest-detail">{s.detail}</span>}
              </button>
            ))}
            <div className="code-suggest-hint">↑↓ chọn · Enter/Tab chèn · Esc đóng</div>
          </div>
        )}
      </div>
    </div>
  );
}
