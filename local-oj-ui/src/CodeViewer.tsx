import { useMemo } from "react";
import Prism from "prismjs";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-python";
import type { Language } from "./types";

const LANG_MAP: Record<Language, string> = {
  cpp: "cpp",
  c: "c",
  python: "python",
};

type Props = {
  code: string;
  language: Language;
};

export default function CodeViewer({ code, language }: Props) {
  const normalized = useMemo(
    () => code.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
    [code],
  );

  const highlighted = useMemo(() => {
    const lang = LANG_MAP[language];
    const grammar = Prism.languages[lang] || Prism.languages.clike;
    return Prism.highlight(normalized, grammar, lang);
  }, [normalized, language]);

  const lineCount = Math.max(1, normalized.split("\n").length);
  const htmlContent = normalized.endsWith("\n") ? highlighted + " " : highlighted;

  return (
    <div className="code-viewer">
      <div className="code-viewer-inner">
        <div className="code-viewer-gutter" aria-hidden="true">
          {Array.from({ length: lineCount }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
        <pre className={`code-viewer-code prism-${LANG_MAP[language]}`}>
          <code
            className={`language-${LANG_MAP[language]}`}
            dangerouslySetInnerHTML={{ __html: htmlContent }}
          />
        </pre>
      </div>
    </div>
  );
}
