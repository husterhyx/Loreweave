import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import { useCallback, useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { Callout } from "./Callout";

type Props = { documentId: string; content: string; preview: boolean; spacing: "compact" | "standard" | "relaxed"; font: "default" | "serif" | "sans" | "songti" | "yahei" | "heiti" | "kaiti" | "fangsong"; onChange: (content: string) => void };
type FloatingMenu = { left: number; top: number; placement: "above" | "below"; visible: boolean };
const colors = [{ label: "默认", value: null }, { label: "墨白", value: "#d7d4dc" }, { label: "绯红", value: "#ef9a9a" }, { label: "琥珀", value: "#e5bb77" }, { label: "青绿", value: "#85c9b4" }, { label: "天青", value: "#91c6f2" }, { label: "紫罗兰", value: "#d5b4ff" }];
const highlights = [{ label: "绯红高亮", value: "#7b4049", swatch: "#ef9a9a" }, { label: "琥珀高亮", value: "#6b562f", swatch: "#e5bb77" }, { label: "青绿高亮", value: "#365f53", swatch: "#85c9b4" }, { label: "天青高亮", value: "#3d5f7d", swatch: "#91c6f2" }, { label: "紫罗兰高亮", value: "#574672", swatch: "#d5b4ff" }];
function contentValue(content: string) { try { return JSON.parse(content); } catch { return content; } }

export default function RichEditor({ documentId, content, preview, spacing, font, onChange }: Props) {
  const [menu, setMenu] = useState<FloatingMenu>({ left: 0, top: 0, placement: "above", visible: false });
  const hideMenu = useCallback(() => setMenu((current) => ({ ...current, visible: false })), []);
  const revealMenu = useCallback(() => {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || selection?.isCollapsed) { hideMenu(); return; }
    const rect = range.getBoundingClientRect();
    const showBelow = rect.top < 72;
    setMenu({ left: Math.max(18, Math.min(window.innerWidth - 18, rect.left + rect.width / 2)), top: showBelow ? rect.bottom + 10 : rect.top - 10, placement: showBelow ? "below" : "above", visible: true });
  }, [hideMenu]);
  const editor = useEditor({
    extensions: [StarterKit, Underline, TextStyle, Color, Highlight.configure({ multicolor: true }), Placeholder.configure({ placeholder: "开始书写你的故事…" }), Callout],
    content: contentValue(content),
    editorProps: {
      attributes: { class: "tiptap-prose" },
      handleDOMEvents: {
        mousedown: () => { hideMenu(); return false; },
        keyup: () => { window.setTimeout(revealMenu, 0); return false; },
      },
    },
    onUpdate: ({ editor: instance }) => onChange(JSON.stringify(instance.getJSON())),
    onSelectionUpdate: ({ editor: instance }) => { if (instance.state.selection.empty) hideMenu(); },
  });
  useEffect(() => { editor?.commands.setContent(contentValue(content), { emitUpdate: false }); hideMenu(); }, [documentId, editor]);
  useEffect(() => { editor?.setEditable(!preview); if (preview) hideMenu(); }, [editor, preview]);
  useEffect(() => {
    const finishSelection = () => window.setTimeout(revealMenu, 0);
    document.addEventListener("mouseup", finishSelection);
    return () => document.removeEventListener("mouseup", finishSelection);
  }, [revealMenu]);
  if (!editor) return null;
  const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();
  const command = (action: () => void) => () => action();
  return <div className={`rich-editor spacing-${spacing} font-${font} ${preview ? "is-preview" : ""}`}>
    {!preview && menu.visible && <div className={`selection-toolbar is-${menu.placement}`} style={{ left: menu.left, top: menu.top }} onMouseDown={(event) => event.preventDefault()}>
      <button className={editor.isActive("bold") ? "active" : ""} title="粗体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBold().run())}><b>B</b></button><button className={editor.isActive("italic") ? "active" : ""} title="斜体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleItalic().run())}><em>I</em></button><button className={editor.isActive("strike") ? "active" : ""} title="删除线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleStrike().run())}><s>S</s></button><button className={editor.isActive("underline") ? "active" : ""} title="下划线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleUnderline().run())}><u>U</u></button><i />
      <button title="一级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 1 }).run())}>H1</button><button title="二级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}>H2</button><button className={editor.isActive("callout") ? "active callout-button" : "callout-button"} title="标注块" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleNode("callout", "paragraph").run())}>▣</button><button className={editor.isActive("blockquote") ? "active quote-button" : "quote-button"} title="引用块" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBlockquote().run())}>❝</button><i />
      {colors.map((color) => <button key={color.label} className={`color-swatch ${color.value === null ? "reset" : ""}`} title={color.label} style={color.value ? { "--swatch": color.value } as CSSProperties : undefined} onMouseDown={keepSelection} onClick={command(() => { const chain = editor.chain().focus(); color.value ? chain.setColor(color.value).run() : chain.unsetColor().run(); })} />)}<i />
      {highlights.map((highlight) => <button key={highlight.label} className="highlight-button" title={highlight.label} style={{ "--highlight-swatch": highlight.swatch } as CSSProperties} onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHighlight({ color: highlight.value }).run())}>▰</button>)}<button className="clear-highlight" title="清除高亮" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().unsetHighlight().run())}>×</button>
    </div>}
    <EditorContent editor={editor} />
  </div>;
}
