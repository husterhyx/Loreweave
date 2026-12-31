import type { EditorView } from "@tiptap/pm/view";
import { imageTransfers, type ImageInsertion } from "../lib/imageTarget";
import { prepareRichPaste, type ImportClipboardImages } from "../lib/richPaste";
import type { Node as RichNode, Slice } from "@tiptap/pm/model";
import { hasImageFile, imageTransfer, type ImageTransfer } from "../lib/imageClipboard";
import {serializeEditor} from "../lib/workspace";
import { FlagHoverCard, flagMarker, useFlagLookup, type FlagBook, type FlagContext } from "./FlagHoverCard";
import {FlagPlan,flagClipboard,markers,planUsageKey,planUsagePlugin} from "../lib/flagPlans";
import {StoryRoute} from "./RouteScope";
import { hasRouteStructure } from "../lib/branches";
import { routeLabelKey, routeLabelPlugin } from "./routeLabels";
import {StoryCue, openPassage} from "./PassageTools";
import {TimeAnchor} from "./TimeAnchor";
import type {StoryModel} from "./StoryTime";
import SettingCard, { SettingHistoryDialog } from "./SettingCard";
import { SceneBoundary, sceneHeaders, dispatchScene, sceneKey, crossesSceneBoundary, goToScene } from "./SceneBoundary";
import { referenceRange, type CheckLocation } from "../lib/localChecks";
import { sceneIndex } from "../lib/scenes";
import type { SettingHistory } from "../lib/storyTime";
import { reviewKey, reviewPlugin, selectionSource, textMap } from "./reviewMarks";
import type { Review } from "../lib/reviews";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { Callout } from "./Callout";
import { autoReferenceMeta, markDocumentReferences, DocumentReference, IgnoreReference, type ReferenceTarget } from "./DocumentReference";
import { ManualLink, type ManualLinkTarget } from "./ManualLink";
import { FlagReference, FlagToken } from "./FlagReference";
import { StoryImage } from "./StoryImage";
import { Spoiler } from "./Spoiler";
import type { ImportedImage } from "../lib/project-api";

type ImageLoader = () => Promise<ImageInsertion>;
export type ImagePickerTarget = {
  projectId: string;
  documentId: string;
  insert: (load: ImageLoader) => void;
};

export type SearchFocus = { id: number } & (
  | { query: string; exact?: boolean }
  | { local: CheckLocation }
);
type Props = { story?:StoryModel; onEvent?:(selection:string)=>void; reviewThreads?:Review[]; onReview?:(selection?: string, reviewId?:string)=>void; onRemember?: (selection: string) => void; documentId: string; content: string; preview: boolean; spacing: "compact" | "standard" | "relaxed"; textScale: "small" | "standard" | "large"; font: "default" | "serif" | "sans" | "songti" | "yahei" | "heiti" | "kaiti" | "fangsong"; referenceTargets: ReferenceTarget[]; linkTargets: ManualLinkTarget[]; flagPreviewTargets: FlagBook[]; flagContext?: FlagContext; flagNotebook?: import("../lib/flagPlans").FlagNotebook; attachFlag?: (editor:Editor|null)=>void; projectId: string; imagePickerRef?: RefObject<ImagePickerTarget | null>; onImageCancelled?: () => void; onClipboardImages: ImportClipboardImages; onImageFiles: (files: File[]) => Promise<ImportedImage[]>; onImageUrls: (urls: string[]) => Promise<ImportedImage[]>; flagFocusRequest: { id: number; tokenId: string | null; targetId?: string; occurrenceIndex?: number } | null; onFlagFocused: () => void; searchFocusRequest: SearchFocus | null; onSearchFocused: (message?: string) => void; outlineFocusRequest: { id: number; index: number } | null; onOutlineFocused: () => void; onOutlineActive: (index: number | null) => void; onNavigate: (documentId: string) => void; onChange: (content: string) => void };
type FloatingMenu = { left: number; top: number; placement: "above" | "below"; visible: boolean };
type ImageMenu = { left: number; top: number; alignment: "left" | "center" | "right"; visible: boolean };
type HoverReference = { target: { flag?: ReturnType<typeof flagMarker>; position?: number; card?: ReferenceTarget["card"]; id?: string; title: string; preview: string; previewParts?: { type: "text" | "image"; value: string }[]; kind?: "setting" | "body" | "note" | "flag" | "url" }; x: number; y: number; placement: "above" | "below" };
export function readingExtensions(projectId?: string) {
  // Keep embedded images in the parsed slice until handlePaste can localize
  // them. The standalone reader never needs to accept data URLs.
  const image = projectId ? StoryImage.configure({
    allowBase64: true, HTMLAttributes: { "data-loreweave-project": projectId },
  }) : StoryImage;
  return [StarterKit.configure({ underline: false }), Underline, TextStyle, Color, Highlight.configure({ multicolor: true }), Callout, Spoiler, DocumentReference, IgnoreReference, ManualLink, FlagReference, FlagToken, FlagPlan, TimeAnchor, StoryRoute, StoryCue, SceneBoundary, image];
}
const colors = [{ label: "默认", value: null }, { label: "墨白", value: "#d7d4dc" }, { label: "绯红", value: "#ef9a9a" }, { label: "琥珀", value: "#e5bb77" }, { label: "青绿", value: "#85c9b4" }, { label: "天青", value: "#91c6f2" }, { label: "紫罗兰", value: "#d5b4ff" }];
const highlights = [{ label: "绯红高亮", value: "#7b4049", swatch: "#ef9a9a" }, { label: "琥珀高亮", value: "#6b562f", swatch: "#e5bb77" }, { label: "青绿高亮", value: "#365f53", swatch: "#85c9b4" }, { label: "天青高亮", value: "#3d5f7d", swatch: "#91c6f2" }, { label: "紫罗兰高亮", value: "#574672", swatch: "#d5b4ff" }];
function contentValue(content: string) { try { return JSON.parse(content); } catch { return content; } }
function matchesSavedDoc(doc: RichNode, saved: RichNode) {
  if (doc.eq(saved)) return true;
  // StarterKit appends one default paragraph after a non-paragraph block.
  // Preserve every authored node and attribute, including authored blank lines.
  const paragraph = doc.type.schema.nodes.paragraph;
  const tail = doc.lastChild;
  return !!saved.lastChild && saved.lastChild.type !== paragraph &&
    doc.childCount === saved.childCount + 1 && !!tail && tail.eq(paragraph.create()) &&
    doc.cut(0, doc.content.size - tail.nodeSize).eq(saved);
}
function normalizeUrl(value: string) {
  try {
    const href = /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;
    const url = new URL(href);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

export default function RichEditor({ story,onEvent, onReview, reviewThreads, onRemember, documentId, content, preview, spacing, textScale, font, referenceTargets, linkTargets, flagPreviewTargets, flagContext, flagNotebook, attachFlag, projectId, imagePickerRef, onImageCancelled, onClipboardImages, onImageFiles, onImageUrls, flagFocusRequest, onFlagFocused, searchFocusRequest, onSearchFocused, outlineFocusRequest, onOutlineFocused, onOutlineActive, onNavigate, onChange }: Props) {
  const [menu, setMenu] = useState<FloatingMenu>({ left: 0, top: 0, placement: "above", visible: false });
  const [imageMenu, setImageMenu] = useState<ImageMenu>({ left: 0, top: 0, alignment: "center", visible: false });
  const flagLookup = useFlagLookup(flagContext, documentId, content, story?.board?.revision);
  const [hoveredReference, setHoveredReference] = useState<HoverReference | null>(null);
  const [experiences, setExperiences] = useState<{ name: string; history: SettingHistory } | null>(null);
  useEffect(() => { setExperiences(null); }, [documentId, preview]);
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);
  const [settingQuery,setSettingQuery]=useState("");
  const [settingTarget,setSettingTarget]=useState("");
  const [linkMode, setLinkMode] = useState<"setting" | "url" | "document">("document");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkTargetId, setLinkTargetId] = useState("");
  const [linkTargetPickerOpen, setLinkTargetPickerOpen] = useState(false);
  const [linkError, setLinkError] = useState("");
  const referenceTargetsRef = useRef(referenceTargets); const onChangeRef = useRef(onChange); const onImageFilesRef = useRef(onImageFiles); const onImageUrlsRef = useRef(onImageUrls); const normalizeAfterParagraphRef = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const referencePreviewRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef=useRef<HTMLDivElement|null>(null);
  useLayoutEffect(()=>{
    const node=toolbarRef.current;
    if(!node || !menu.visible || linkPickerOpen)return;
    const gutter=node.offsetWidth/2+12;
    node.style.left=Math.max(gutter,Math.min(window.innerWidth-gutter,menu.left))+"px";
  },[menu,linkPickerOpen]);
  const savedLinkSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const linkPickerOpenRef = useRef(false);
  const onImageCancelledRef = useRef(onImageCancelled);
  const onClipboardImagesRef = useRef(onClipboardImages);
  useLayoutEffect(() => { onClipboardImagesRef.current = onClipboardImages; }, [onClipboardImages]);
  const imagePointerSelectionRef = useRef(false);
  const handledFlagFocusRef = useRef<number | null>(null);
  const clearFlagTarget = useRef<() => void>(() => {});
  const handledSearchFocusRef = useRef<number | null>(null);
  const handledOutlineFocusRef = useRef<number | null>(null);
  const suppressFloatingMenuRef = useRef(false);
  const onOutlineActiveRef = useRef(onOutlineActive);
  useEffect(() => { referenceTargetsRef.current = referenceTargets; }, [referenceTargets]);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onImageCancelledRef.current = onImageCancelled; }, [onImageCancelled]);
  useEffect(() => { onImageFilesRef.current = onImageFiles; }, [onImageFiles]);
  useEffect(() => { onImageUrlsRef.current = onImageUrls; }, [onImageUrls]);
  useEffect(() => { onOutlineActiveRef.current = onOutlineActive; }, [onOutlineActive]);
  useEffect(() => { if (!linkTargetId && linkTargets[0]) setLinkTargetId(linkTargets[0].id); }, [linkTargetId, linkTargets]);
  const updateOutlineFromCursor = useCallback((instance: Editor) => {
    const cursor = instance.state.selection.from;
    let headingIndex = -1;
    let currentIndex = 0;
    instance.state.doc.descendants((node, position) => {
      if (node.type.name === "heading" && (node.attrs.level === 1 || node.attrs.level === 2)) {
        if (position <= cursor) headingIndex = currentIndex;
        currentIndex += 1;
      }
      return true;
    });
    onOutlineActiveRef.current(headingIndex >= 0 ? headingIndex : null);
  }, []);
  const hideMenu = useCallback(() => setMenu((current) => ({ ...current, visible: false })), []);
  const hideImageMenu = useCallback(() => setImageMenu((current) => ({ ...current, visible: false })), []);
  const showHoveredReference = (target: HoverReference["target"], x: number, y: number) => setHoveredReference((current) => ({ target, x, y, placement: current && current.target.id === target.id ? current.placement : "below" }));
  const revealMenu = useCallback(() => {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const editorRoot = editorRootRef.current;
    if (!range || selection?.isCollapsed || !editorRoot?.contains(range.commonAncestorContainer)) {
      hideMenu();
      return;
    }
    let rect = range.getBoundingClientRect?.();
    if (!selection?.toString().trim()) {
      // A link can remain on spaces, indentation or soft breaks after a
      // partial unlink. Both mouseup and local jumps need the same actions.
      const instance = editorRef.current;
      const selected = instance?.state.selection;
      if (!instance || !selected || selected.empty ||
          !(instance.isActive("manualLink") || instance.isActive("documentReference"))) return hideMenu();
      const marker = instance.view.nodeDOM(selected.from);
      if (marker instanceof Element) rect = marker.getBoundingClientRect();
    }
    if (!rect) return;
    const showBelow = rect.top < 72;
    setMenu({ left: Math.max(18, Math.min(window.innerWidth - 18, rect.left + rect.width / 2)), top: showBelow ? rect.bottom + 10 : rect.top - 10, placement: showBelow ? "below" : "above", visible: true });
  }, [hideMenu]);
  const normalizeReferences = useCallback((instance: Editor, range?: { from: number; to: number }) => {
    if (instance.isDestroyed || !instance.isEditable || instance.view.composing || linkPickerOpenRef.current) return;
    markDocumentReferences(instance.view, referenceTargetsRef.current, range);
  }, []);
  // Run after ProseMirror finishes its transaction. A remote replacement or an
  // undo in the meantime must never receive marks from the superseded edit.
  const queueReferences = useCallback((instance: Editor, range?: { from: number; to: number }) => {
    const doc = instance.state.doc;
    window.setTimeout(() => {
      if (editorRef.current === instance && !instance.isDestroyed && instance.state.doc === doc) {
        normalizeReferences(instance, range);
      }
    }, 0);
  }, [normalizeReferences]);
  const linkCompletedSentence = useCallback((instance: Editor) => {
    const { $from, empty } = instance.state.selection;
    if (!empty || !$from.parent.isTextblock) return;
    // A pause or an IME candidate may still be a prefix of a longer setting name.
    const last = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset);
    if (!/[。！？；，、：…!?;,]/.test(last)) return;
    queueReferences(instance, { from: $from.start(), to: $from.pos });
  }, [queueReferences]);
  const [clipboard] = useState(flagClipboard);
  const lastLocal = useRef<{serialized:string;doc:object} | null>(null);
  const [transfers] = useState(imageTransfers);
  const insertTransfer = useCallback(async (view: EditorView, from: number, to: number, load: ImageLoader) => {
    // Reserve synchronously, including the time spent in a native file dialog.
    const finish = transfers.reserve(view.state.doc, from, to);
    let images: ImageInsertion = [];
    try {
      images = await load();
    } finally {
      const instance = editorRef.current;
      if (instance && !instance.isDestroyed && instance.view === view) {
        const accepted = finish(instance, images);
        if (!accepted && (Array.isArray(images) ? images.length : images.size)) onImageCancelledRef.current?.();
      }
    }
  }, [transfers]);
  function insertClipboardImages(view: EditorView, { files, urls }: ImageTransfer, from: number, to = from) {
    void insertTransfer(view, from, to, () => files.length ? onImageFilesRef.current(files) : onImageUrlsRef.current(urls));
  }
  function richPaste(view: EditorView, slice: Slice, data: DataTransfer | null, drop?: number) {
    if (!view.editable) return false;
    const prepare = prepareRichPaste(slice, data, projectId);
    if (!prepare) return false;
    const { from, to } = view.state.selection;
    void insertTransfer(view, drop ?? from, drop ?? to, () => prepare(onClipboardImagesRef.current));
    return true;
  }
  const editor = useEditor({
    extensions: [...readingExtensions(projectId), Placeholder.configure({ placeholder: "开始书写你的故事…" })],
    content: contentValue(content), editorProps: {
      handlePaste: (view, event, slice) => richPaste(view, slice, event.clipboardData),
      handleDrop: (view, event, slice) => {
        if (view.dragging) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        return pos !== undefined && richPaste(view, slice, event.dataTransfer, pos);
      },
      transformPasted: (slice,view)=>clipboard.paste(slice,view.state.doc,!!attachFlag,!!view.dragging), attributes: { class: "tiptap-prose" }, handleDOMEvents: {
      compositionend: view => {
        const instance = editorRef.current;
        if (instance && !instance.isDestroyed && instance.view === view) {
          transfers.afterComposition(instance);
          // ProseMirror may commit the last input after this DOM handler.
          window.setTimeout(() => {
            if (editorRef.current === instance && !instance.isDestroyed && lastLocal.current?.doc === instance.state.doc) {
              linkCompletedSentence(instance);
            }
          }, 0);
        }
        return false;
      },
      mousedown: (_view, event) => { imagePointerSelectionRef.current = event.target instanceof Element && Boolean(event.target.closest("[data-story-image]")); hideMenu(); return false; },
      keyup: () => { window.setTimeout(revealMenu, 0); return false; },
      keydown: (view, event) => {
        if (event.isComposing || !view.editable) return false;
        if (event.key === "Enter") normalizeAfterParagraphRef.current = true;
        if (!view.state.selection.empty || !["Backspace", "Delete"].includes(event.key)) return false;
        const { $from } = view.state.selection;
        const backwards = event.key === "Backspace";
        if ((backwards ? $from.nodeBefore : $from.nodeAfter)?.type.name !== "flagToken") return false;
        event.preventDefault();
        const start = $from.pos - Number(backwards);
        view.dispatch(view.state.tr.delete(start, start + 1).scrollIntoView());
        return true;
      },
      dragover: (_view, event) => {
        const transfer = (event as DragEvent).dataTransfer;
        if (!transfer || !hasImageFile(transfer)) return false;
        event.preventDefault();
        transfer.dropEffect = "copy";
        return true;
      },
      cut: (view) => {
        if (view.editable) clipboard.cut(view.state.selection.content());
        return false;
      },
      drop: (view, event) => {
        if (!view.editable) return false;
        if (view.dragging) {
          clipboard.drop(/Mac/.test(navigator.platform) ? event.altKey : event.ctrlKey);
          return false;
        }
        const images = imageTransfer((event as DragEvent).dataTransfer);
        if (!images) return false;
        event.preventDefault();
        const position = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos ?? view.state.selection.from;
        const from = Math.max(0, Math.min(position, view.state.doc.content.size));
        insertClipboardImages(view, images, from);
        return true;
      },
      paste: (view, event) => {
        if (!view.editable) return false;
        const images = imageTransfer((event as ClipboardEvent).clipboardData);
        if (!images) return false;
        event.preventDefault();
        const { from, to } = view.state.selection;
        insertClipboardImages(view, images, from, to);
        return true;
      },
    } },
    onTransaction: ({ transaction, appendedTransactions }) => {
      transfers.map(transaction);
      appendedTransactions.forEach(transfers.map);
    },
    onUpdate: ({ editor: instance, transaction }) => {
      const serialized = serializeEditor(instance.state.doc);
      lastLocal.current={serialized,doc:instance.state.doc};
      onChangeRef.current(serialized);
      if (transaction.getMeta(autoReferenceMeta)) return;
      const paragraph = normalizeAfterParagraphRef.current;
      normalizeAfterParagraphRef.current = false;
      if (!referenceTargetsRef.current.length) return;
      if (paragraph) {
        queueReferences(instance);
      } else if (transaction.getMeta("paste") || ["paste", "drop"].includes(transaction.getMeta("uiEvent"))) {
        const doc = instance.state.doc;
        const from = transaction.before.content.findDiffStart(doc.content);
        const to = transaction.before.content.findDiffEnd(doc.content)?.b;
        if (from != null && to != null) queueReferences(instance, { from, to: Math.max(from, to) });
      } else if (!instance.view.composing) {
        linkCompletedSentence(instance);
      }
    },
    onBlur: ({ editor: instance }) => normalizeReferences(instance),
    onSelectionUpdate: ({ editor: instance }) => {
      const currentSelection = instance.state.selection;
      updateOutlineFromCursor(instance);
      if (currentSelection.empty) { hideMenu(); hideImageMenu(); return; }
      if (currentSelection instanceof NodeSelection && currentSelection.node.type.name === "image" && imagePointerSelectionRef.current) {
        hideMenu();
        const imageNode = instance.view.nodeDOM(currentSelection.from) as HTMLElement | null;
        const rect = imageNode?.getBoundingClientRect();
        if (rect) {
          const alignment = ["left", "center", "right"].includes(currentSelection.node.attrs.alignment)
            ? currentSelection.node.attrs.alignment as "left" | "center" | "right"
            : "center";
          setImageMenu({ left: Math.max(18, Math.min(window.innerWidth - 18, rect.left + rect.width / 2)), top: Math.max(12, rect.top - 10), alignment, visible: true });
          imagePointerSelectionRef.current = false;
          return;
        }
      }
      hideImageMenu();
    },
  });
  useLayoutEffect(() => {
    editorRef.current = preview ? null : editor;
    // The identity of this handle is valid for one uninterrupted edit session.
    if (editor && !preview && imagePickerRef) {
      const target: ImagePickerTarget = {
        projectId, documentId,
        insert(load) {
          if (imagePickerRef.current !== target || editor.isDestroyed) return;
          if (!editor.isEditable) {
            onImageCancelledRef.current?.();
            return;
          }
          // The picker inserts at the caret, without replacing selected text.
          const { from } = editor.state.selection;
          void insertTransfer(editor.view, from, from, load);
        },
      };
      imagePickerRef.current = target;
    }
    return () => {
      if (imagePickerRef) imagePickerRef.current = null;
      editorRef.current = null;
      transfers.clear();
    };
  }, [projectId, documentId, editor, preview, transfers, imagePickerRef, insertTransfer]);
  const { chapters: flagChapters, docs: flagDocs, board: flagBoard } = flagNotebook ?? {};
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !flagChapters || !flagDocs) return;
    editor.registerPlugin(planUsagePlugin(markers(flagChapters, documentId), flagDocs, flagBoard));
    return () => { if (!editor.isDestroyed) editor.unregisterPlugin(planUsageKey); };
  }, [editor, documentId, flagChapters, flagDocs, flagBoard]);
  const attachStory=story?.attach ?? attachFlag;
  useLayoutEffect(() => {
    if (!attachStory) return;
    attachStory(editor);
    return () => attachStory(null);
  }, [editor, attachStory]);
  const routeBoard = story?.board;
  const sceneTools = !!story && story.scenes !== false;
  useLayoutEffect(()=>{
    if(!editor || editor.isDestroyed || !sceneTools)return;
    editor.registerPlugin(sceneHeaders(routeBoard,preview));
    return ()=>{if(!editor.isDestroyed)editor.unregisterPlugin(sceneKey)}
  },[editor,routeBoard,sceneTools,preview]);
  // Editing and full-text preview both show every branch. ReadingRoom uses
  // its own filtered editor without this plugin.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !routeBoard) return;
    editor.registerPlugin(routeLabelPlugin(routeBoard));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(routeLabelKey);
    };
  }, [editor, routeBoard]);
  const openReview = useRef(onReview);
  openReview.current = onReview;
  // Reference targets are updated whenever the parent saves a keystroke.
  // They must not themselves trigger normalization, or a pause while typing
  // would incorrectly turn a partial title into a link.
  // useEditor already loaded this document. Replacing it again on mount
  // moves the initial selection (and the story clock) to the last paragraph.
  useEffect(() => {
    // Let the trailing paragraph plugin run before the first user action
    // without recording its normalization as an edit or an undo step.
    if (editor && !editor.isDestroyed && editor.state.doc.lastChild?.type.name !== "paragraph")
      editor.view.dispatch(editor.state.tr.setMeta("preventUpdate", true).setMeta("addToHistory", false));
    onOutlineActiveRef.current(null);
    hideMenu();
    hideImageMenu();
    setHoveredReference(null);
    linkPickerOpenRef.current = false;
    setLinkPickerOpen(false);
  }, [documentId, editor, hideMenu, hideImageMenu]);
  useEffect(() => {
    if (!editor) return;
    if (lastLocal.current?.serialized === content && lastLocal.current.doc === editor.state.doc) return;
    const incoming = contentValue(content);
    // Rust serialization can reorder JSON keys. Compare normalized ProseMirror
    // nodes to avoid resetting undo/selection on every unchanged cloud poll.
    try {
      if (incoming && typeof incoming === "object" && matchesSavedDoc(editor.state.doc, editor.schema.nodeFromJSON(incoming))) return;
    } catch { /* Let TipTap apply its existing content normalization below. */ }
    if (typeof incoming === "string" && editor.getHTML() === incoming) return;
    const { from, to } = editor.state.selection;
    editor.commands.setContent(incoming, { emitUpdate: false });
    const routeId=incoming?.attrs?.routeId??null;
    const scope=incoming?.attrs?.storyScope??null;
    if(JSON.stringify(editor.state.doc.attrs.storyScope)!==JSON.stringify(scope))
      editor.view.dispatch(editor.state.tr.setDocAttribute("storyScope",scope).setMeta("preventUpdate",true).setMeta("addToHistory",false));
    if(editor.state.doc.attrs.routeId!==routeId)
      editor.view.dispatch(editor.state.tr.setDocAttribute("routeId",routeId).setMeta("preventUpdate",true).setMeta("addToHistory",false));
    const timeMode=incoming?.attrs?.timeMode??null;
    if(editor.state.doc.attrs.timeMode!==timeMode)
      editor.view.dispatch(editor.state.tr.setDocAttribute("timeMode",timeMode).setMeta("preventUpdate",true).setMeta("addToHistory",false));
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
  }, [content, editor]);
  useEffect(() => { editor?.setEditable(!preview, false); if (preview) { hideMenu(); hideImageMenu(); setHoveredReference(null); linkPickerOpenRef.current = false; setLinkPickerOpen(false); } }, [editor, preview, hideMenu, hideImageMenu]);
  useLayoutEffect(() => {
    const container = editorRootRef.current?.closest(".editor")?.querySelector<HTMLElement>(".page-wrap");
    if (!container) return;
    const updateLongContentState = () => {
      // Measure with the normal bottom padding first. Extra end spacing is only
      // useful when the document already needs scrolling on its own.
      container.classList.remove("has-long-content");
      container.classList.toggle("has-long-content", container.scrollHeight > container.clientHeight + 1);
    };
    const frame = window.requestAnimationFrame(updateLongContentState);
    window.addEventListener("resize", updateLongContentState);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateLongContentState);
    };
  }, [content, documentId, editor, preview]);
  useEffect(() => { const finishSelection = () => window.setTimeout(() => { if (suppressFloatingMenuRef.current) { suppressFloatingMenuRef.current = false; hideMenu(); return; } revealMenu(); }, 0); document.addEventListener("mouseup", finishSelection); return () => document.removeEventListener("mouseup", finishSelection); }, [hideMenu, revealMenu]);
  useEffect(() => {
    const dismissReferencePreview = () => { setHoveredReference(null); hideImageMenu(); };
    // Capture also receives scroll events from the editor's scroll container.
    window.addEventListener("scroll", dismissReferencePreview, true);
    window.addEventListener("wheel", dismissReferencePreview, { passive: true });
    return () => {
      window.removeEventListener("scroll", dismissReferencePreview, true);
      window.removeEventListener("wheel", dismissReferencePreview);
    };
  }, [hideImageMenu]);
  useLayoutEffect(() => {
    if (!hoveredReference || hoveredReference.target.flag || hoveredReference.target.card || hoveredReference.placement === "above") return;
    const bounds = referencePreviewRef.current?.getBoundingClientRect();
    if (bounds && bounds.bottom > window.innerHeight - 12) {
      setHoveredReference((current) => current?.placement === "below" ? { ...current, placement: "above" } : current);
    }
  }, [hoveredReference]);
  useEffect(() => () => {
    clearFlagTarget.current();
    handledFlagFocusRef.current = null;
  }, [editor, documentId]);
  useEffect(() => {
    if (!editor || !flagFocusRequest || handledFlagFocusRef.current === flagFocusRequest.id) return;
    let position: number | null = null;
    let occurrenceIndex = 0;
    editor.state.doc.descendants((node, offset) => {
      if (position !== null) return false;
      if (node.type.name === "flagToken") {
        const isRequestedToken = flagFocusRequest.tokenId && node.attrs.tokenId === flagFocusRequest.tokenId &&
          (!flagFocusRequest.targetId || node.attrs.targetId === flagFocusRequest.targetId);
        const isRequestedLegacyOccurrence = !flagFocusRequest.tokenId && occurrenceIndex === flagFocusRequest.occurrenceIndex && node.attrs.targetId === flagFocusRequest.targetId;
        if (isRequestedToken || isRequestedLegacyOccurrence) {
          position = offset;
          return false;
        }
        occurrenceIndex += 1;
      }
      for (const mark of node.marks) {
        if (mark.type.name !== "flagReference") continue;
        const isRequestedLegacyOccurrence = !flagFocusRequest.tokenId && occurrenceIndex === flagFocusRequest.occurrenceIndex && mark.attrs.targetId === flagFocusRequest.targetId;
        if (isRequestedLegacyOccurrence) {
          position = offset;
          return false;
        }
        occurrenceIndex += 1;
      }
      return true;
    });
    clearFlagTarget.current();
    if (position !== null) {
      const pos = position;
      editor.chain().focus(undefined, { scrollIntoView: false }).setTextSelection(pos).run();
      // Wait for the editor layout, then scroll exactly once, including old inline Flag marks.
      const frame = window.requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        const node = editor.view.nodeDOM(pos);
        const marker = (node instanceof HTMLElement ? node : node?.parentElement)?.closest<HTMLElement>(".flag-reference");
        if (!marker) return;
        marker.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        marker.classList.add("is-flag-target");
        const timeout = window.setTimeout(() => marker.classList.remove("is-flag-target"), 2200);
        clearFlagTarget.current = () => {
          window.clearTimeout(timeout);
          marker.classList.remove("is-flag-target");
        };
      });
      clearFlagTarget.current = () => window.cancelAnimationFrame(frame);
    }
    handledFlagFocusRef.current = flagFocusRequest.id;
    onFlagFocused();
  }, [editor, flagFocusRequest, onFlagFocused]);
  useEffect(() => {
    if (!editor || !searchFocusRequest || handledSearchFocusRef.current === searchFocusRequest.id) return;
    if ("local" in searchFocusRequest) {
      handledSearchFocusRef.current = searchFocusRequest.id;
      const source = searchFocusRequest.local;
      const doc = editor.state.doc;
      let located = false;
      if (source.documentId === documentId && source.content === content) {
        try {
          if (matchesSavedDoc(doc, editor.schema.nodeFromJSON(JSON.parse(content)))) {
            if ("sceneId" in source) {
              if (sceneIndex(doc).ranges.filter(r => r.scene.id === source.sceneId).length === 1) {
                located = goToScene(editor, source.sceneId);
                if (located) editor.commands.scrollIntoView();
              }
            } else {
              const range = referenceRange(doc, source.ref);
              if (range) {
                hideMenu();
                located = editor.chain().focus().setTextSelection(range).scrollIntoView().run();
                if (located) window.requestAnimationFrame(() => {
                  if (editor.isDestroyed || editor.state.doc !== doc ||
                    editor.state.selection.from !== range.from || editor.state.selection.to !== range.to) return;
                  revealMenu();
                });
              }
            }
          }
        } catch { /* Never fall back to the first matching text in a changed document. */ }
      }
      onSearchFocused(!located ? "原文已变化或无法唯一定位，请返回检查重新核对。" :
        "sceneId" in source && !sceneTools ? "已定位场景，请在工作台开启场景工具后编辑视角。" : undefined);
      return;
    }
    const keyword = searchFocusRequest.query.trim();
    if (!keyword) { handledSearchFocusRef.current = searchFocusRequest.id; onSearchFocused(); return; }
    let text = "";
    const positions: number[] = [];
    editor.state.doc.descendants((node, position) => {
      if (!node.isText || !node.text) return true;
      text += node.text;
      for (let offset = 0; offset < node.text.length; offset += 1) positions.push(position + offset);
      return true;
    });
    if (searchFocusRequest.exact) {
      const mapped = textMap(editor.state.doc);
      text = mapped.text;
      positions.length = 0;
      for (const p of mapped.positions) positions.push(p);
    }
    const index = searchFocusRequest.exact ? (text.indexOf(keyword) === text.lastIndexOf(keyword) ? text.indexOf(keyword) : -1) : text.toLocaleLowerCase().indexOf(keyword.toLocaleLowerCase());
    if (index >= 0 && positions[index] !== undefined) {
      const from = positions[index];
      const lastPosition = positions[Math.min(positions.length - 1, index + keyword.length - 1)];
      const to = lastPosition + 1;
      suppressFloatingMenuRef.current = true;
      editor.chain().focus().setTextSelection(TextSelection.create(editor.state.doc, from, to)).run();
      hideMenu();
      window.setTimeout(() => { suppressFloatingMenuRef.current = false; }, 0);
      window.requestAnimationFrame(() => {
        const container = editorRootRef.current?.closest(".editor")?.querySelector<HTMLElement>(".page-wrap");
        if (!container) return;
        const coordinates = editor.view.coordsAtPos(from);
        const bounds = container.getBoundingClientRect();
        container.scrollTo({ top: container.scrollTop + coordinates.top - bounds.top - container.clientHeight / 2, behavior: "smooth" });
      });
    }
    handledSearchFocusRef.current = searchFocusRequest.id;
    onSearchFocused();
  }, [editor, hideMenu, revealMenu, onSearchFocused, searchFocusRequest, documentId, content, sceneTools]);
  useEffect(() => {
    const marks = reviewThreads?.filter(t=>t.documentId===documentId && t.status==="pending" && t.located && !t.stale);
    if (!editor || editor.isDestroyed || !marks?.length) return;
    editor.registerPlugin(reviewPlugin(marks, id=>openReview.current?.(undefined,id)));
    return () => { if (!editor.isDestroyed) editor.unregisterPlugin(reviewKey); };
  },[documentId,editor,reviewThreads]);
  useEffect(() => {
    if (!editor || !outlineFocusRequest || handledOutlineFocusRef.current === outlineFocusRequest.id) return;
    let headingPosition: number | null = null;
    let currentIndex = 0;
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== "heading" || (node.attrs.level !== 1 && node.attrs.level !== 2)) return true;
      if (currentIndex === outlineFocusRequest.index) { headingPosition = position; return false; }
      currentIndex += 1;
      return true;
    });
    if (headingPosition !== null) editor.chain().focus().setTextSelection(headingPosition + 1).run();
    const headings = Array.from(editorRootRef.current?.querySelectorAll<HTMLElement>("h1, h2") ?? []);
    headings[outlineFocusRequest.index]?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    handledOutlineFocusRef.current = outlineFocusRequest.id;
    onOutlineFocused();
  }, [editor, onOutlineFocused, outlineFocusRequest]);
  useEffect(() => {
    if (!editor || !preview) return;
    const container = editorRootRef.current?.closest(".editor")?.querySelector<HTMLElement>(".page-wrap");
    if (!container) return;
    let frame: number | null = null;
    const updateActiveHeading = () => {
      frame = null;
      const headings = Array.from(editorRootRef.current?.querySelectorAll<HTMLElement>("h1, h2") ?? []);
      if (!headings.length) { onOutlineActiveRef.current(null); return; }
      const threshold = container.getBoundingClientRect().top + Math.min(136, container.clientHeight * 0.28);
      let activeIndex = 0;
      headings.forEach((heading, index) => {
        if (heading.getBoundingClientRect().top <= threshold) activeIndex = index;
      });
      onOutlineActiveRef.current(activeIndex);
    };
    const scheduleUpdate = () => {
      if (frame === null) frame = window.requestAnimationFrame(updateActiveHeading);
    };
    container.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    scheduleUpdate();
    return () => {
      container.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [content, documentId, editor, preview]);
  if (!editor) return null;
  const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();
  const command = (action: () => void) => () => action();
  const mixedScenes = menu.visible && crossesSceneBoundary(editor);
  const openLinkPicker = () => { const { from, to } = editor.state.selection; if (from === to) return; savedLinkSelectionRef.current = { from, to }; linkPickerOpenRef.current = true; setLinkMode(linkTargets.length ? "document" : "url"); setLinkTargetPickerOpen(false); setLinkError(""); setLinkPickerOpen(true); };
  const chooseSetting = () => {
    setSettingQuery("");
    const selected=editor.getAttributes("documentReference").targetId;
    setSettingTarget(selected??""); setLinkMode("setting");setLinkError("");
  };
  const closeLinkPicker = () => { linkPickerOpenRef.current = false; setLinkTargetPickerOpen(false); setLinkPickerOpen(false); setLinkError(""); };
  const applyManualLink = () => {
    const range = savedLinkSelectionRef.current;
    if (!range) return;
    if(linkMode==="setting"){
      if(!referenceTargets.some(t=>t.id===settingTarget)){setLinkError("请选择要关联的设定。");return;}
      editor.chain().focus().setTextSelection(range).unsetMark("manualLink").unsetMark("ignoreReference").setMark("documentReference",{targetId:settingTarget}).run();
      closeLinkPicker();hideMenu();return;
    }
    const attributes = linkMode === "url" ? { href: normalizeUrl(linkUrl), targetId: null } : { href: null, targetId: linkTargetId };
    if (linkMode === "url" && !attributes.href) { setLinkError("请输入有效的 http 或 https 地址。"); return; }
    if (linkMode === "document" && !linkTargets.some((target) => target.id === linkTargetId)) { setLinkError("请选择要链接的项目文档。"); return; }
    editor.chain().focus().setTextSelection(range).unsetMark("documentReference").unsetMark("ignoreReference").setMark("manualLink", attributes).run();
    closeLinkPicker();
    hideMenu();
  };
  const removeManualLink = () => { const range = savedLinkSelectionRef.current; if (!range) return;
    if(linkMode==="setting"){
      editor.chain().focus().setTextSelection(range).unsetMark("documentReference").setMark("ignoreReference").run();
      closeLinkPicker();hideMenu();return;
    } editor.chain().focus().setTextSelection(range).unsetMark("manualLink").run(); closeLinkPicker(); hideMenu(); };
  const alignSelectedImage = (alignment: "left" | "center" | "right") => {
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    imagePointerSelectionRef.current = true;
    editor.chain().focus().updateAttributes("image", { alignment }).run();
    setImageMenu((current) => ({ ...current, alignment }));
  };
  const findReference = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("[data-document-reference]") : null;
  const findManualLink = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("[data-manual-link]") : null;
  const findFlagReference = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("[data-flag-token], [data-flag-reference]") : null;
  // Refresh an open card when the route preview arrives, even with a stationary mouse.
  const hovered = hoveredReference?.target;
  const hoverHistory = !preview && hovered?.card && hovered.id && hovered.position != null
    ? story?.hover(hovered.position, hovered.id)
    : undefined;

  return <><div ref={editorRootRef} className={`rich-editor ${story?.hidden||!story?"hide-story-time":""} spacing-${spacing} text-scale-${textScale} font-${font} ${preview ? "is-preview" : ""}`}
    data-route-ranges={story ? "" : undefined}
    onMouseDownCapture={(event) => {
      if (!preview && event.altKey && event.button === 0 && story?.used && findReference(event.target))
        event.preventDefault();
    }}
    onClick={(event) => { setHoveredReference(null); if(preview)return;
    const cue = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-story-cue]") : null;
    if (cue && story) {
      const pos = editor.view.posAtDOM(cue,0);
      openPassage(editor, "change", pos);
      return;
    }
    if (event.altKey && story) {
      const reference = findReference(event.target);
      const setting = reference && referenceTargets.find((t) => t.id === reference.dataset.targetId);
      if (reference && setting) {
        // Read the clicked occurrence even if there was no preceding mouse move.
        const history = story.hover(editor.view.posAtDOM(reference, 0), setting.id);
        if (history) {
          event.preventDefault();
          hideMenu();
          setExperiences({ name: setting.title, history });
          return;
        }
      }
    }
    const token=event.target instanceof Element?event.target.closest<HTMLElement>("[data-time-id]"):null;
    if (token?.dataset.timeId && story) {
      story.openAnchor(token.dataset.timeId);
      return;
    }
    if(!window.getSelection()?.isCollapsed)return; const flagReference = findFlagReference(event.target); if (flagReference?.dataset.targetId) { onNavigate(flagReference.dataset.targetId); return; } const manualLink = findManualLink(event.target); if (manualLink?.dataset.targetId) { onNavigate(manualLink.dataset.targetId); return; } if (manualLink?.dataset.href) { void openUrl(manualLink.dataset.href); return; } const reference = findReference(event.target); const targetId = reference?.dataset.targetId; if (targetId) onNavigate(targetId); }} onMouseMove={(event) => { if (preview) return; const flagReference = findFlagReference(event.target); if (flagReference?.dataset.targetId) {
        const flag = flagMarker(flagReference);
        showHoveredReference({ id: flag.targetId, kind: "flag", flag, title: flag.title || "伏笔", preview: "" }, event.clientX, event.clientY);
        return;
      } const manualLink = findManualLink(event.target); if (manualLink?.dataset.targetId) { const target = linkTargets.find((item) => item.id === manualLink.dataset.targetId); if (target) showHoveredReference(target, event.clientX, event.clientY); else setHoveredReference(null); return; } if (manualLink?.dataset.href) { showHoveredReference({ id: manualLink.dataset.href, title: "外部链接", preview: `前往：${manualLink.dataset.href}`, kind: "url" }, event.clientX, event.clientY); return; } const reference = findReference(event.target); const targetId = reference?.dataset.targetId; const target = referenceTargets.find((item) => item.id === targetId); if (target) showHoveredReference({ ...target, position: reference && story ? editor.view.posAtDOM(reference, 0) : undefined, kind: "setting" }, event.clientX, event.clientY); else setHoveredReference(null); }} onMouseLeave={() => setHoveredReference(null)}>
    {!preview && !linkPickerOpen && menu.visible && <div ref={toolbarRef} className={`selection-toolbar is-${menu.placement}`} style={{ left: menu.left, top: menu.top }} onMouseDown={(event) => event.preventDefault()}>
      {onReview && <button title="添加批注或审阅选区" onMouseDown={keepSelection} onClick={()=>{
        const {from,to}=editor.state.selection;
        const selection=selectionSource(editor.state.doc,from,to);
        hideMenu(); if(selection)onReview(selection);
      }}>评</button>}
      {sceneTools&&<button title="将选中段落设为场景" onMouseDown={keepSelection} onClick={()=>{hideMenu();dispatchScene(editor)}}>场</button>}
      {story && hasRouteStructure(story.board?.branches) &&
        <button title="核对所选原文的剧情路线" aria-label="路线核对" onMouseDown={keepSelection}
          onClick={() => {hideMenu();openPassage(editor,"inspect")}}>路</button>}
      {story&&<button title="为选区设置故事时间" onMouseDown={keepSelection} onClick={()=>{hideMenu();story.open()}}>时</button>}
      {onEvent && <button title="创建或关联时间线事件" onMouseDown={keepSelection} onClick={()=>{
        const {from,to}=editor.state.selection;
        const selection=selectionSource(editor.state.doc,from,to);
        hideMenu(); if(selection)onEvent(selection);
      }}>事</button>}
      {onRemember && <button title="添加到项目记忆" onMouseDown={keepSelection} onClick={() => {
        const { from, to } = editor.state.selection;
        const selection = editor.state.doc.textBetween(from, to, "\n").trim();
        hideMenu();
        if (selection) onRemember(selection);
      }}>记</button>}
      <button className={editor.isActive("bold") ? "active" : ""} title="粗体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBold().run())}><b>B</b></button><button className={editor.isActive("italic") ? "active" : ""} title="斜体" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleItalic().run())}><em>I</em></button><button className={editor.isActive("strike") ? "active" : ""} title="删除线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleStrike().run())}><s>S</s></button><button className={editor.isActive("underline") ? "active" : ""} title="下划线" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleUnderline().run())}><u>U</u></button><button className={editor.isActive("manualLink") ? "active" : ""} title="添加链接" onMouseDown={keepSelection} onClick={openLinkPicker}>↗</button><button title="关联设定或修改此次关联" className={editor.isActive("documentReference")?"active":""} onMouseDown={keepSelection} onClick={()=>{openLinkPicker();chooseSetting()}}>设</button><i />
      <button title="一级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 1 }).run())}>H1</button><button title="二级标题" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}>H2</button><button className={editor.isActive("callout") ? "active callout-button" : "callout-button"} title="标注块" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleNode("callout", "paragraph").run())}>▣</button><button className={editor.isActive("blockquote") ? "active quote-button" : "quote-button"} title={mixedScenes ? "选区跨越场景边界，请分段设置引用" : "引用块"} disabled={mixedScenes} onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleBlockquote().run())}>❝</button><i />
      <button className={editor.isActive("spoiler") ? "active spoiler-button" : "spoiler-button"} title="文字遮罩（鼠标悬浮显示）" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleMark("spoiler").run())}>遮</button><i />
      {colors.map((color) => <button key={color.label} className={`color-swatch ${color.value === null ? "reset" : ""}`} title={color.label} style={color.value ? { "--swatch": color.value } as CSSProperties : undefined} onMouseDown={keepSelection} onClick={command(() => { const chain = editor.chain().focus(); color.value ? chain.setColor(color.value).run() : chain.unsetColor().run(); })} />)}<i />
      {highlights.map((highlight) => <button key={highlight.label} className="highlight-button" title={highlight.label} style={{ "--highlight-swatch": highlight.swatch } as CSSProperties} onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().toggleHighlight({ color: highlight.value }).run())}>▰</button>)}<button className="clear-highlight" title="清除高亮" onMouseDown={keepSelection} onClick={command(() => editor.chain().focus().unsetHighlight().run())}>×</button>
    </div>}
    {!preview && imageMenu.visible && <div className="image-toolbar" style={{ left: imageMenu.left, top: imageMenu.top }} onMouseDown={(event) => event.preventDefault()}><span>图片对齐</span><button className={imageMenu.alignment === "left" ? "active" : ""} title="居左" onClick={() => alignSelectedImage("left")}>≡</button><button className={imageMenu.alignment === "center" ? "active" : ""} title="居中" onClick={() => alignSelectedImage("center")}>≡</button><button className={imageMenu.alignment === "right" ? "active" : ""} title="居右" onClick={() => alignSelectedImage("right")}>≡</button></div>}
    {!preview && linkPickerOpen && <div className="manual-link-popover" onMouseDown={(event) => event.stopPropagation()}>
      <header><b>{linkMode==="setting"?"关联设定":"添加链接"}</b><button title="关闭" onClick={closeLinkPicker}>×</button></header>
      <div className="manual-link-modes" style={{gridTemplateColumns:"1fr 1fr 1fr"}}><button className={linkMode==="setting"?"active":""} onClick={chooseSetting}>设定</button><button className={linkMode === "document" ? "active" : ""} onClick={() => { setLinkMode("document"); setLinkError(""); }}>项目文档</button><button className={linkMode === "url" ? "active" : ""} onClick={() => { setLinkMode("url"); setLinkError(""); }}>网址</button></div>
      {linkMode==="setting"?<><input autoFocus placeholder="搜索名称或别名" value={settingQuery} onChange={e=>{setSettingQuery(e.target.value);setSettingTarget("");}}/>
        <div className="lw-targets">{referenceTargets.filter(t=>[t.title,...(t.aliases??[]).map(a=>a.name)].some(s=>s.toLowerCase().includes(settingQuery.trim().toLowerCase()))).map(t=><button key={t.id} aria-pressed={settingTarget===t.id} onClick={()=>setSettingTarget(t.id)}>{t.title}<small>{t.description}</small></button>)}<small>没有可选的设定</small></div></>:linkMode === "url" ? <input autoFocus value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") applyManualLink(); }} placeholder="https://example.com" /> : <div className="manual-link-target-picker"><button className="manual-link-target-trigger" disabled={!linkTargets.length} onClick={() => setLinkTargetPickerOpen((open) => !open)}>{linkTargets.find((target) => target.id === linkTargetId) ? `${linkTargets.find((target) => target.id === linkTargetId)!.kind === "body" ? "正文" : "补充说明"} · ${linkTargets.find((target) => target.id === linkTargetId)!.title}` : "没有可链接的正文或补充说明"}<ChevronDown size={15} strokeWidth={2} /></button>{linkTargetPickerOpen && <div className="manual-link-target-options">{linkTargets.map((target) => <button key={target.id} className={target.id === linkTargetId ? "active" : ""} onClick={() => { setLinkTargetId(target.id); setLinkTargetPickerOpen(false); }}>{target.kind === "body" ? "正文" : "补充说明"} · {target.title}</button>)}</div>}</div>}
      {linkError && <p className="manual-link-error">{linkError}</p>}
      <footer>{(linkMode!=="setting"||editor.isActive("documentReference"))&&<button onClick={removeManualLink}>{linkMode==="setting"?"解除此次关联":"移除链接"}</button>}
      {linkMode==="setting"&&editor.isActive("ignoreReference")&&<button onClick={()=>{const range=savedLinkSelectionRef.current;if(range){editor.chain().focus().setTextSelection(range).unsetMark("ignoreReference").run();closeLinkPicker();hideMenu();normalizeReferences(editor);}}}>恢复自动关联</button>}
      <button className="primary-action" disabled={linkMode==="setting"&&!settingTarget} onClick={applyManualLink}>完成</button></footer>
    </div>}
    <EditorContent editor={editor} />
    {!preview && hoveredReference?.target.card && <SettingCard history={hoverHistory} card={hoveredReference.target.card} x={hoveredReference.x} y={hoveredReference.y} />}
    {!preview && hoveredReference && hovered?.flag && (
      <FlagHoverCard
        key={JSON.stringify([hovered.id, hovered.flag.tokenId, hovered.flag.planId])}
        marker={hovered.flag} book={flagPreviewTargets.find(book => book.id === hovered.id)}
        context={flagContext} lookup={flagLookup} x={hoveredReference.x} y={hoveredReference.y}
      />
    )}
    {!preview && hoveredReference && !hoveredReference.target.flag && !hoveredReference.target.card && <div ref={referencePreviewRef} className={`reference-preview ${hoveredReference.placement === "above" ? "is-above" : ""}`} style={{ left: hoveredReference.x + 14, top: hoveredReference.placement === "above" ? hoveredReference.y - 12 : hoveredReference.y + 16 }}><b>{hoveredReference.target.kind && hoveredReference.target.kind !== "url" && <i className={`reference-kind kind-${hoveredReference.target.kind}`}>{hoveredReference.target.kind === "setting" ? "设定" : hoveredReference.target.kind === "body" ? "正文" : hoveredReference.target.kind === "flag" ? "Flag" : "补充说明"}</i>}{hoveredReference.target.title}</b>{hoveredReference.target.previewParts?.length ? <div className="reference-preview-content">{hoveredReference.target.previewParts.map((part, index) => part.type === "image" ? <img key={`${part.value}-${index}`} src={part.value} alt="文档预览图片" /> : <p key={`${part.value}-${index}`}>{part.value}</p>)}</div> : <p>{hoveredReference.target.preview || "设定内容为空"}</p>}</div>}
  </div>
    {!preview && experiences && (
      <SettingHistoryDialog {...experiences} close={() => setExperiences(null)} />
    )}
  </>;
}
