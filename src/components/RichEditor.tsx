import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Callout } from "./Callout";
import { addDocumentReferences, DocumentReference, type ReferenceTarget } from "./DocumentReference";

type Props = { documentId: string; content: string; preview: boolean; spacing: "compact" | "standard" | "relaxed"; font: "default" | "serif" | "sans" | "songti" | "yahei" | "heiti" | "kaiti" | "fangsong"; referenceTargets: ReferenceTarget[]; onNavigate: (documentId: string) => void; onChange: (content: string) => void };
type FloatingMenu = { left: number; top: number; placement: "above" | "below"; visible: boolean };
type HoverReference = { target: ReferenceTarget; x: number; y: number };
const colors = [{ label: "默认", value: null }, { label: "墨白", value: "#d7d4dc" }, { label: "绯红", value: "#ef9a9a" }, { label: "琥珀", value: "#e5bb77" }, { label: "青绿", value: "#85c9b4" }, { label: "天青", value: "#91c6f2" }, { label: "紫罗兰", value: "#d5b4ff" }];
const highlights = [{ label: "绯红高亮", value: "#7b4049", swatch: "#ef9a9a" }, { label: "琥珀高亮", value: "#6b562f", swatch: "#e5bb77" }, { label: "青绿高亮", value: "#365f53", swatch: "#85c9b4" }, { label: "天青高亮", value: "#3d5f7d", swatch: "#91c6f2" }, { label: "紫罗兰高亮", value: "#574672", swatch: "#d5b4ff" }];
function contentValue(content: string) { try { return JSON.parse(content); } catch { return content; } }

export default function RichEditor({ documentId, content, preview, spacing, font, referenceTargets, onNavigate, onChange }: Props) {
  const [menu, setMenu] = useState<FloatingMenu>({ left: 0, top: 0, placement: "above", visible: false });
  const [hoveredReference, setHoveredReference] = useState<HoverReference | null>(null);
  const referenceTargetsRef = useRef(referenceTargets); const onChangeRef = useRef(onChange); const normalizeAfterParagraphRef = useRef(false);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { referenceTargetsRef.current = referenceTargets; }, [referenceTargets]);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  const hideMenu = useCallback(() => setMenu((current) => ({ ...current, visible: false })), []);
  const revealMenu = useCallback(() => {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const editorRoot = editorRootRef.current;
    if (!range || selection?.isCollapsed || !editorRoot || !editorRoot.contains(range.commonAncestorContainer)) {
      hideMenu();
      return;
    }
    const rect = range.getBoundingClientRect();
    const showBelow = rect.top < 72;
    setMenu({ left: Math.max(18, Math.min(window.innerWidth - 18, rect.left + rect.width / 2)), top: showBelow ? rect.bottom + 10 : rect.top - 10, placement: showBelow ? "below" : "above", visible: true });
  }, [hideMenu]);
  const normalizeReferences = useCallback((instance: Editor) => {
    const original = instance.getJSON();
    const normalized = addDocumentReferences(original, referenceTargetsRef.current);
    if (JSON.stringify(original) === JSON.stringify(normalized)) return;

    // Adding a mark should be invisible to the writer: setContent otherwise
    // resets ProseMirror's selection to the end of the document.
    const { from, to } = instance.state.selection;
    instance.commands.setContent(normalized, { emitUpdate: false });
    instance.commands.setTextSelection({ from, to });
    onChangeRef.current(JSON.stringify(normalized));
  }, []);
  const editor = useEditor({
    extensions: [StarterKit, Underline, TextStyle, Color, Highlight.configure({ multicolor: true }), Placeholder.configure({ placeholder: "开始书写你的故事…" }), Callout, DocumentReference],
    content: contentValue(content), editorProps: { attributes: { class: "tiptap-prose" }, handleDOMEvents: { mousedown: () => { hideMenu(); return false; }, keyup: () => { window.setTimeout(revealMenu, 0); return false; }, keydown: (_view, event) => { if (!event.isComposing && event.key === "Enter") normalizeAfterParagraphRef.current = true; return false; } } },
    onUpdate: ({ editor: instance }) => {
      onChangeRef.current(JSON.stringify(instance.getJSON()));
      if (normalizeAfterParagraphRef.current) {
        normalizeAfterParagraphRef.current = false;
        window.setTimeout(() => normalizeReferences(instance), 0);
      }
    },
    onBlur: ({ editor: instance }) => normalizeReferences(instance),
    onSelectionUpdate: ({ editor: instance }) => { if (instance.state.selection.empty) hideMenu(); },
  });
  // Reference targets are updated whenever the parent saves a keystroke.
  // They must not themselves trigger normalization, or a pause while typing
  // would incorrectly turn a partial title into a link.
  useEffect(() => { editor?.commands.setContent(contentValue(content), { emitUpdate: false }); hideMenu(); setHoveredReference(null); }, [documentId, editor, hideMenu]);
  useEffect(() => { editor?.setEditable(!preview); if (preview) { hideMenu(); setHoveredReference(null); } }, [editor, preview, hideMenu]);
  useEffect(() => { const finishSelection = () => window.setTimeout(revealMenu, 0); document.addEventListener("mouseup", finishSelection); return () => document.removeEventListener("mouseup", finishSelection); }, [revealMenu]);
  useEffect(() => {
    const dismissReferencePreview = () => setHoveredReference(null);
    // Capture also receives scroll events from the editor's scroll container.
    window.addEventListener("scroll", dismissReferencePreview, true);
    window.addEventListener("wheel", dismissReferencePreview, { passive: true });
    return () => {
      window.removeEventListener("scroll", dismissReferencePreview, true);
      window.removeEventListener("wheel", dismissReferencePreview);
    };
  }, []);
  if (!editor) return null;
  const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();
  const command = (action: () => void) => () => action();
  const findReference = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("[data-document-reference]") : null;
  return <div ref={editorRootRef} className={`rich-editor spacing-${spacing} font-${font} ${preview ? "is-preview" : ""}`} onClick={(event) => { const reference = findReference(event.target); const targetId = reference?.dataset.targetId; if (!preview && targetId) onNavigate(targetId); }} onMouseMove={(event) => { if (preview) return; const reference = findReference(event.target); const targetId = reference?.dataset.targetId; const target = referenceTargets.find((item) => item.id === targetId); if (target) setHoveredReference({ target, x: event.clientX, y: event.clientY }); else setHoveredReference(null); }} onMouseLeave={() => setHoveredReference(null)}>
    {!preview && menu.visible && <div className={`selection-toolbar is-${menu.placement}`} style={{ left: menu.left, top: menu.top }} onMouseDown={(event) => event.preventDefault()}>
      <button className={editor.isActive("bold") ? "active" : ""} title="粗体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBold().run())}><b>B</b></button><button className={editor.isActive("italic") ? "active" : ""} title="斜体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleItalic().run())}><em>I</em></button><button className={editor.isActive("strike") ? "active" : ""} title="删除线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleStrike().run())}><s>S</s></button><button className={editor.isActive("underline") ? "active" : ""} title="下划线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleUnderline().run())}><u>U</u></button><i />
      <button title="一级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 1 }).run())}>H1</button><button title="二级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}>H2</button><button className={editor.isActive("callout") ? "active callout-button" : "callout-button"} title="标注块" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleNode("callout", "paragraph").run())}>▣</button><button className={editor.isActive("blockquote") ? "active quote-button" : "quote-button"} title="引用块" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBlockquote().run())}>❝</button><i />
      {colors.map((color) => <button key={color.label} className={`color-swatch ${color.value === null ? "reset" : ""}`} title={color.label} style={color.value ? { "--swatch": color.value } as CSSProperties : undefined} onMouseDown={keepSelection} onClick={command(() => { const chain = editor.chain().focus(); color.value ? chain.setColor(color.value).run() : chain.unsetColor().run(); })} />)}<i />
      {highlights.map((highlight) => <button key={highlight.label} className="highlight-button" title={highlight.label} style={{ "--highlight-swatch": highlight.swatch } as CSSProperties} onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHighlight({ color: highlight.value }).run())}>▰</button>)}<button className="clear-highlight" title="清除高亮" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().unsetHighlight().run())}>×</button>
    </div>}
    <EditorContent editor={editor} />
    {!preview && hoveredReference && <div className="reference-preview" style={{ left: hoveredReference.x + 14, top: hoveredReference.y + 16 }}><b>{hoveredReference.target.title}</b><p>{hoveredReference.target.preview || "设定内容为空"}</p></div>}
  </div>;
}
