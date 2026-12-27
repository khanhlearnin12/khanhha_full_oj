import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";

type Props = {
  content: string;
  className?: string;
};

/** Renders user-authored Markdown with GFM and strict HTML sanitization (XSS-safe). */
export default function Markdown({ content, className = "" }: Props) {
  return (
    <div className={`markdown-body ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
      >
        {content || ""}
      </ReactMarkdown>
    </div>
  );
}
