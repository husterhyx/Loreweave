import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";

type Props = { notes: string; version: string; onError: (message: string) => void };

function webUrl(value: string) {
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  } catch { /* Relative and malformed destinations stay as text. */ }
  return "";
}

// Download progress can change many times while the same release is visible.
export default memo(function ReleaseNotes({ notes, version, onError }: Props) {
  // Our release files begin with the version already shown by the dialog.
  const heading = /^#[ \t]+Loreweave[ \t]+v?(\S+)[ \t]*\r?\n+/i.exec(notes);
  const body = heading?.[1] === version ? notes.slice(heading[0].length).trimStart() : notes;
  return (
    <Markdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={webUrl} components={{
      // Release notes come from GitHub. Never load remote media in the editor.
      img: ({ alt }) => alt || null,
      a: ({ href, title, children }) => href ? (
        <a href={href} title={title ?? href} onAuxClick={event => event.preventDefault()}
          onClick={event => {
            event.preventDefault();
            void openUrl(href).catch(() => onError("无法打开浏览器，请复制链接后重试。"));
          }}>{children}</a>
      ) : <>{children}</>,
      table: ({ children }) => <div className="release-table"><table>{children}</table></div>,
    }}>{body || notes}</Markdown>
  );
});
