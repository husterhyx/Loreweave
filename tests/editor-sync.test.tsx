// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import RichEditor from "../src/components/RichEditor";
import { checkLocal } from "../src/lib/reviews";
import { checkProgress } from "../src/lib/localChecks";
import { localQueue } from "../src/components/LocalChecks";
import { markDocumentReferences } from "../src/components/DocumentReference";
import "../src/styles/branches.css";
import { SettingHistoryDialog } from "../src/components/SettingCard";
import { TimeChip, useStoryTime } from "../src/components/StoryTime";
import { blank, timelineApi, type Board } from "../src/lib/timeline";
import * as branches from "../src/lib/branches";
import * as projectApi from "../src/lib/project-api";
import { emptyWorld } from "../src/lib/relations";
import type { ProjectDocument } from "../src/lib/project-api";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
afterEach(cleanup);
const content = (text: string) =>
  JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
function editorProps(): ComponentProps<typeof RichEditor> {
  return {
    documentId: "document",
    content: content("旧内容"),
    preview: false,
    spacing: "standard",
    textScale: "standard",
    font: "default",
    referenceTargets: [],
    linkTargets: [],
    flagPreviewTargets: [],
    projectId: "project",
    imagePickerRef: { current: null },
    onClipboardImages: async () => null,
    onImageFiles: async () => [],
    onImageUrls: async () => [],
    flagFocusRequest: null,
    onFlagFocused: vi.fn(),
    searchFocusRequest: null,
    onSearchFocused: vi.fn(),
    outlineFocusRequest: null,
    onOutlineFocused: vi.fn(),
    onOutlineActive: vi.fn(),
    onNavigate: vi.fn(),
    onChange: vi.fn(),
  };
}
it("applies incoming cloud content to the open document without generating a local edit", async () => {
  const props = editorProps();
  const { onChange } = props;
  const view = render(<RichEditor {...props} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("旧内容"));
  view.rerender(<RichEditor {...props} content={content("云端新内容")} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容"));
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(
    <RichEditor
      {...props}
      content={JSON.stringify({
        content: [{ content: [{ text: "云端新内容", type: "text" }], type: "paragraph" }],
        type: "doc",
      })}
    />,
  );
  expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容");
  expect(onChange).not.toHaveBeenCalled();
});

it("locates the requested formatted duplicate, Flag token and scene after blocks without mutating prose", async () => {
  const mark = { type: "documentReference", attrs: { targetId: "gone" } };
  const link = { type: "text", text: "旧称", marks: [mark] };
  const data = JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [link] }, { type: "horizontalRule" }, { type: "paragraph" },
    { type: "image", attrs: { src: "local.png" } },
    { type: "blockquote", content: [{ type: "paragraph", content: [
      { type:"text",text:"前文😀" }, { type:"hardBreak" },
      { ...link, text:"旧", marks:[mark, { type:"bold" }] }, { ...link, text:"称" },
      { type: "flagToken", attrs: { targetId: "gone", tokenId: "flag1", title: "旧称" } },
    ] }] },
    { type: "paragraph", attrs: { sceneBoundary: { id:"s", title:"场景", stage:"draft", view:"limited", pov:"old" } },
      content: [{ type:"text",text:"最后" }] },
  ] });
  const props = { ...editorProps(), content: data };
  const ui = render(<RichEditor {...props} />);
  const editor = ui.container.querySelector<HTMLElement & { editor: import("@tiptap/core").Editor }>(".tiptap")!.editor;
  editor.view.setProps({ handleScrollToSelection: () => true });
  const steps = localQueue(checkLocal([{ id:props.documentId, content:data, kind:"body" } as ProjectDocument], []), "all");
  expect(steps).toHaveLength(4);
  const jump = (index:number, id:number, content = data) =>
    ui.rerender(<RichEditor {...props} content={content} searchFocusRequest={{ id, local:steps[index].location }} />);
  jump(1, 1);
  const selected = () => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to);
  expect(selected()).toBe("旧称");
  expect(editor.state.selection.$from.depth).toBe(2);
  jump(2, 2);
  expect(editor.state.selection.$from.nodeAfter?.attrs.tokenId).toBe("flag1");
  jump(3, 3);
  expect(editor.state.selection.$from.parent.textContent).toBe("最后");
  jump(1, 4, data.replace("前文", "其他"));
  expect(props.onSearchFocused).toHaveBeenLastCalledWith(expect.stringContaining("原文已变化"));
  expect(selected()).not.toBe("旧称");
  expect(props.onChange).not.toHaveBeenCalled();
});

const lastParagraph = { type: "paragraph", content: [{ type: "text", text: "末行" }] };
it.each([
  lastParagraph,
  { ...lastParagraph, type: "heading", attrs: { level: 2 } },
  { type: "blockquote", content: [lastParagraph] },
  { type: "bulletList", content: [{ type: "listItem", content: [lastParagraph] }] },
  { type: "image", attrs: { src: "end.png" } },
  { type: "horizontalRule" },
].flatMap(end => [false, true].map(trailing => ({ end, type: end.type, trailing }))))(
  "locates both checks before a final $type (saved empty paragraph: $trailing)", ({ end, trailing }) => {
    const content = JSON.stringify({ type: "doc", content: [{
      type: "paragraph", attrs: { sceneBoundary: { id: "s", stage: "draft", view: "limited", pov: "gone" } },
      content: [{ type: "text", text: "旧称", marks: [{ type: "manualLink", attrs: { targetId: "lost" } }] }],
    }, end, ...(trailing ? [{ type: "paragraph" }] : [])] });
    const { editor, props, ui } = delayedImages({ content });
    const steps = localQueue(checkLocal([{ id: props.documentId, content, kind: "body" } as ProjectDocument], []), "all");
    expect(steps).toHaveLength(2);
    for (const { index, location } of steps) {
      act(() => { editor.commands.selectAll(); });
      ui.rerender(<RichEditor {...props} searchFocusRequest={{ id: index + 1, local: location }} />);
      expect(props.onSearchFocused).toHaveBeenLastCalledWith("sceneId" in location ? expect.stringContaining("已定位场景") : undefined);
      expect(editor.state.selection.$from.parent.textContent).toBe("旧称");
      expect(editor.state.selection.empty).toBe("sceneId" in location);
    }
    expect(props.onChange).not.toHaveBeenCalled();
  },
);

it("refuses local jumps after edits to the document or to an automatically inserted paragraph", () => {
  const content = JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "旧称", marks: [{ type: "manualLink", attrs: { targetId: "lost" } }] }] },
    { type: "horizontalRule" },
  ] });
  const { editor, props, ui } = delayedImages({ content });
  const [step] = localQueue(checkLocal([{ id: props.documentId, content, kind: "body" } as ProjectDocument], []), "all");
  for (const [i, pos] of [editor.state.doc.content.size - 1, 1].entries()) {
    act(() => { editor.commands.insertContentAt(pos, "新"); });
    ui.rerender(<RichEditor {...props} searchFocusRequest={{ id: i + 1, local: step.location }} />);
    expect(props.onSearchFocused).toHaveBeenLastCalledWith(expect.stringContaining("原文已变化"));
    act(() => { editor.commands.undo(); });
  }
});

it.each(["manualLink", "documentReference"].flatMap(type => [false, true].map(removeText => ({ type, removeText }))))(
  "continues at the next repeated $type after merging text nodes (delete text: $removeText)", async ({ type, removeText }) => {
    const port = { type:"text", text:"旧港", marks:[{ type, attrs:{ targetId:"lost" } }] };
    const content = JSON.stringify({ type:"doc", content:[{ type:"paragraph", content:[
      { type:"text", text:"傍晚，" }, port, { type:"text", text:"的钟响了。阿甲在" }, port,
      { type:"text", text:"遇见了他。两人决定暂时离开" }, port, { type:"text", text:"。" },
    ] }] });
    const { ui, editor, props } = delayedImages({ content });
    const queue = (data: string) => localQueue(checkLocal([{
      id:props.documentId, content:data, kind:"body",
    } as ProjectDocument], []), "reference");
    const [first] = queue(content);
    const bounds = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () => new DOMRect(12, 36, 10, 20);
    try {
      ui.rerender(<RichEditor {...props} searchFocusRequest={{ id:1, local:first.location }} />);
      if (removeText) act(() => { editor.commands.deleteSelection(); });
      else {
        const setting = type === "documentReference";
        fireEvent.click(await screen.findByTitle(setting ? "关联设定或修改此次关联" : "添加链接"));
        fireEvent.click(screen.getByText(setting ? "解除此次关联" : "移除链接"));
      }
      const remaining = queue(JSON.stringify(editor.getJSON()));
      expect(remaining).toHaveLength(2);
      const { next, kept } = checkProgress(remaining, first);
      expect(kept).toBe(false);
      expect(next).toBe(remaining[0]);
      ui.rerender(<RichEditor {...props} content={next.location.content} searchFocusRequest={{ id:2, local:next.location }} />);
      const { from, to } = editor.state.selection;
      expect(editor.state.doc.textBetween(0, from)).toMatch(/阿甲在$/);
      expect(editor.state.doc.textBetween(from, to)).toBe("旧港");
    } finally {
      Range.prototype.getBoundingClientRect = bounds;
    }
  },
);

it.each(["manualLink", "documentReference"])("repairs a %s spanning a soft break and a leftover break using the toolbar", async type => {
  const mark = { type, attrs: { targetId: "gone" } };
  const content = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "甲", marks: [mark, { type: "bold" }] },
    { type: "hardBreak", marks: [mark] },
    { type: "text", text: "乙", marks: [mark] },
    { type: "text", text: "间隔" },
    { type: "hardBreak", marks: [mark] },
    { type: "text", text: "丙" },
  ] }] });
  const { editor, props, ui } = delayedImages({ content });
  const queue = (data: string) => localQueue(checkLocal([{ id: props.documentId, content: data, kind: "body" } as ProjectDocument], []), "reference");
  const checks = queue(content);
  expect(checks).toHaveLength(2);
  expect(checks[0].location.excerpt).toContain("甲↵乙");
  const setting = type === "documentReference";
  const orig = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 1, 10);
  try {
    for (const [index, expected] of ["甲\n乙", "\n"].entries()) {
      const data = index ? JSON.stringify(editor.getJSON()) : content;
      const [step] = queue(data);
      ui.rerender(<RichEditor {...props} content={data} searchFocusRequest={{ id: index + 1, local: step.location }} />);
      const { from, to } = editor.state.selection;
      expect(editor.state.doc.textBetween(from, to, "", "\n")).toBe(expected);
      fireEvent.click(await screen.findByTitle(setting ? "关联设定或修改此次关联" : "添加链接"));
      fireEvent.click(screen.getByText(setting ? "解除此次关联" : "移除链接"));
      expect(queue(JSON.stringify(editor.getJSON()))).toHaveLength(1 - index);
    }
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "", "\n")).toBe("甲\n乙间隔\n丙");
    expect(editor.getJSON().content![0].content![0].marks).toContainEqual({ type: "bold" });
  } finally {
    Range.prototype.getBoundingClientRect = orig;
  }
});

it.each(["manualLink", "documentReference"].flatMap(type =>
  [" ", "　", "\t", " \n", "\n ", "　\n\t "].map(space => ({ type, space }))))(
  "removes a whitespace-only $type ($space) without changing the original spacing", async ({ type, space }) => {
    const marks = [{ type, attrs:{ targetId:"lost" } }];
    const pieces = space.split(/(\n)/).filter(Boolean).map(text =>
      text === "\n" ? { type:"hardBreak", marks } : { type:"text", text, marks });
    const content = JSON.stringify({ type:"doc", content:[{ type:"paragraph", content:[
      { type:"text", text:"晚安" }, ...pieces, { type:"text", text:"再见" },
    ] }] });
    const { ui, editor, props } = delayedImages({ content });
    const [step] = localQueue(checkLocal([{ id:props.documentId, content, kind:"body" } as ProjectDocument], []), "reference");
    const before = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () => new DOMRect(12, 36, 10, 20);
    try {
      ui.rerender(<RichEditor {...props} searchFocusRequest={{ id:1, local:step.location }}/>);
      const setting = type === "documentReference";
      const title = setting ? "关联设定或修改此次关联" : "添加链接";
      await screen.findByTitle(title);
      fireEvent.mouseUp(editor.view.dom);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
      expect(editor.isActive(type)).toBe(true);
      expect(props.onChange).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTitle(title));
      fireEvent.click(screen.getByText(setting ? "解除此次关联" : "移除链接"));
      expect(JSON.stringify(editor.getJSON())).not.toContain("lost");
      const doc = editor.state.doc;
      expect(doc.textBetween(0, doc.content.size, "", "\n")).toBe("晚安" + space + "再见");
      act(() => { editor.commands.undo(); });
      expect(JSON.stringify(editor.getJSON())).toContain("lost");
    } finally {
      Range.prototype.getBoundingClientRect = before;
    }
  },
);

function delayedImages(overrides: Partial<ComponentProps<typeof RichEditor>> = {}) {
  const loads: ((images: projectApi.ImportedImage[]) => void)[] = [];
  const load = () => new Promise<projectApi.ImportedImage[]>(resolve => loads.push(resolve));
  const props = { ...editorProps(), content: content("ABCXYZ"), onImageFiles: load, onImageUrls: load,
    onImageCancelled: vi.fn(), ...overrides };
  const ui = render(<RichEditor {...props} />);
  const editor = ui.container.querySelector<HTMLElement & { editor: import("@tiptap/core").Editor }>(".tiptap")!.editor;
  editor.view.setProps({ handleScrollToSelection: () => true });
  const select = (from: number, to = from) => act(() => { editor.commands.setTextSelection({ from, to }); });
  function paste(kind: "file" | "url" | "drop" = "file", dropPos = 4) {
    const transfer = {
      files: kind === "url" ? [] : [new File(["x"], "x.png", { type: "image/png" })],
      getData: (type: string) => type === "text/uri-list" ? "https://example.org/x.png" : "",
    };
    const index = loads.length;
    if (kind === "drop") {
      vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: dropPos, inside: 0 });
      fireEvent.drop(editor.view.dom, { dataTransfer: transfer });
    } else {
      fireEvent.paste(editor.view.dom, { clipboardData: transfer });
    }
    expect(loads).toHaveLength(index + 1);
    return (...ids: string[]) => act(async () => {
      loads[index](ids.map(id => ({ src: "asset://" + id, assetId: id, title: id })));
    });
  }
  const images = () => editor.getJSON().content!.filter(n => n.type === "image").map(n => n.attrs!.assetId);
  return { editor, props, ui, paste, select, images };
}

function clipboardEditor() {
  const onImageFiles = vi.fn(async () => []);
  const onImageUrls = vi.fn(async (_urls: string[]) => []);
  const { editor } = delayedImages({ content: "<p></p>", onImageFiles, onImageUrls });
  function pasteData(values: Record<string, string>, files: File[] = []) {
    fireEvent.paste(editor.view.dom, { clipboardData: {
      files, types: Object.keys(values), getData: (type: string) => values[type] ?? "",
    } });
  }
  return { editor, pasteData, onImageFiles, onImageUrls };
}

it.each([
  ["asset://localhost/book/p.png", "local"],
  ["https://asset.localhost/book/p.png", "windows"],
  ["https://example.org/p.png", null],
])("round-trips internal rich text and repeated images with %s", (src, assetId) => {
  const { editor, pasteData, onImageFiles, onImageUrls } = clipboardEditor();
  const photo = { type: "image", attrs: { src, assetId, width: 43, alignment: "right", title: "灯塔", alt: "插图" } };
  const original = editor.schema.nodeFromJSON({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }], text: "第一段" }] },
    photo, photo, { type: "paragraph", content: [{ type: "text", text: "第二段" }] },
  ] });
  const { dom, text } = editor.view.serializeForClipboard(original.slice(0, original.content.size));
  pasteData({ "text/html": dom.innerHTML, "text/plain": text });
  expect(onImageUrls).not.toHaveBeenCalled();
  expect(onImageFiles).not.toHaveBeenCalled();
  expect(editor.getJSON().content).toEqual(original.toJSON().content);
});

it("prefers a serialized image node over a parallel file or URI flavour", () => {
  const { editor, pasteData, onImageFiles, onImageUrls } = clipboardEditor();
  const src = "https://asset.localhost/book/p.png";
  const original = editor.schema.nodeFromJSON({ type: "doc", content: [
    { type: "image", attrs: { src, assetId: "cover", width: 59 } },
  ] });
  const { dom } = editor.view.serializeForClipboard(original.slice(0, original.content.size));
  pasteData({ "text/html": dom.innerHTML, "text/uri-list": src }, [new File(["copy"], "copy.png")]);
  expect(onImageFiles).not.toHaveBeenCalled();
  expect(onImageUrls).not.toHaveBeenCalled();
  expect(editor.getJSON().content![0].attrs).toMatchObject({ src, assetId: "cover", width: 59 });
});

it.each([false, true])("keeps external text, marks and duplicate images together (file included: %s)", withFile => {
  const { editor, pasteData, onImageFiles, onImageUrls } = clipboardEditor();
  const img = '<img src="https://example.org/image.png">';
  pasteData({ "text/html": '<p><em>灯塔</em></p>' + img + img + '<p>归港</p>', "text/plain": "灯塔\n归港" },
    withFile ? [new File(["copy"], "copy.png")] : []);
  expect(onImageFiles).not.toHaveBeenCalled();
  expect(onImageUrls).not.toHaveBeenCalled();
  expect(editor.getJSON().content!.map(n => n.attrs?.src ?? n.content?.[0].text)).toEqual([
    "灯塔", "https://example.org/image.png", "https://example.org/image.png", "归港",
  ]);
  expect(editor.getJSON().content![0].content![0].marks![0].type).toBe("italic");
});

it.each([
  "https://example.org/article?cover=x.png", "https://asset.localhost/images/local.png",
  "http://asset.localhost/images/local.png", "https://example.org/img.png\r\nhttps://example.org/post",
])("keeps non-image or mixed URI lists as text: %s", value => {
  const { editor, pasteData, onImageUrls } = clipboardEditor();
  pasteData({ "text/uri-list": value });
  expect(onImageUrls).not.toHaveBeenCalled();
  expect(editor.state.doc.textContent).toBe(value.replace("\r\n", " "));
});

it("keeps plain URL text and a web link instead of downloading their URI-list alternative", () => {
  const { editor, pasteData, onImageUrls } = clipboardEditor();
  const url = "https://example.org/article";
  pasteData({ "text/plain": "https://example.org/a.png" });
  pasteData({ "text/html": '<a href="' + url + '">故事</a>', "text/uri-list": url, "text/plain": "故事" });
  expect(onImageUrls).not.toHaveBeenCalled();
  expect(editor.state.doc.textContent).toBe("https://example.org/a.png故事");
});

it("uses an explicit image-only HTML payload once, preserving duplicate sources and their order", () => {
  const { pasteData, onImageUrls } = clipboardEditor();
  const a = "https://example.org/photo?i=1", b = "https://example.org/photo?i=2";
  pasteData({ "text/html": [a, b, a].map(src => '<img src="' + src + '">').join(""), "text/uri-list": a });
  expect(onImageUrls).toHaveBeenCalledExactlyOnceWith([a, b, a]);
});

it.each([0, 1])("drops an image on the correct side of the first block at position %i", async pos => {
  const { editor, paste, images } = delayedImages({ content: JSON.stringify({ type: "doc", content: [
    { type: "image", attrs: { assetId: "old", src: "asset://old" } }, { type: "paragraph" },
  ] }) });
  const finish = paste("drop", pos);
  await finish("new");
  expect(images()).toEqual(pos === 0 ? ["new", "old"] : ["old", "new"]);
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual(["old"]);
});

function pendingImage(kind: "file" | "url" | "drop") {
  const ctx = delayedImages();
  ctx.select(4, 7);
  const finish = ctx.paste(kind);
  return { ...ctx, finish: () => finish("x") };
}

const autoTargets = [
  { id: "person", title: "阿禾", preview: "", aliases: [{ name: "小禾", auto: true }] },
  { id: "elder", title: "阿禾先生", preview: "" },
];

it("links a completed sentence without Enter but leaves an unfinished name and older paragraphs alone", async () => {
  const { editor, select, props } = delayedImages({ content: "<p>小禾</p><p></p>", referenceTargets: autoTargets });
  select(5);
  act(() => { editor.commands.insertContent("阿禾"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(editor.view.dom.querySelector("[data-document-reference]")).toBeNull();
  act(() => { editor.commands.insertContent("先生遇到了小禾。"); });
  const cursor = editor.state.selection.from;
  await waitFor(() => expect(editor.view.dom.querySelectorAll("[data-document-reference]")).toHaveLength(2));
  expect(editor.view.dom.querySelector("[data-target-id=elder]")?.textContent).toBe("阿禾先生");
  expect(editor.view.dom.querySelector("p:first-child [data-document-reference]")).toBeNull();
  expect(editor.state.selection.from).toBe(cursor);
  expect(props.onChange).toHaveBeenCalledTimes(3);
});

it("reuses checks on unchanged paragraphs until a new setting or alias is available", () => {
  const { editor } = delayedImages({ content: "<p>旧港</p>".repeat(100) + "<p>海面</p>", referenceTargets: autoTargets });
  const first = editor.state.doc.firstChild!;
  const walk = vi.spyOn(first, "forEach");
  const check = () => markDocumentReferences(editor.view, autoTargets);
  act(check);
  expect(walk).toHaveBeenCalledTimes(1);
  act(() => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, "小禾"); });
  expect(editor.state.doc.firstChild).toBe(first);
  walk.mockClear();
  act(check);
  expect(walk).not.toHaveBeenCalled();
  expect(editor.view.dom.querySelector("[data-target-id=person]")?.textContent).toBe("小禾");
  const targets = [...autoTargets, { id: "place", title: "旧港", preview: "" }];
  act(() => markDocumentReferences(editor.view, targets));
  expect(editor.view.dom.querySelectorAll("[data-target-id=place]")).toHaveLength(100);
  walk.mockRestore();
});

it("waits for composition to end before linking the committed sentence", async () => {
  const { editor } = delayedImages({ content: "<p></p>", referenceTargets: autoTargets });
  fireEvent.compositionStart(editor.view.dom);
  act(() => { editor.commands.insertContent("小禾。"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(editor.view.dom.querySelector("[data-document-reference]")).toBeNull();
  fireEvent.compositionEnd(editor.view.dom);
  await waitFor(() => expect(editor.view.dom.querySelector("[data-target-id=person]")?.textContent).toBe("小禾"));
});

it("links the last pasted paragraph without a trailing return and respects opt-outs", async () => {
  const { editor, select } = delayedImages({ content: "<p></p>", referenceTargets: autoTargets });
  select(1);
  act(() => {
    editor.chain().insertContent("<p>小禾。</p><p><span data-ignore-reference>阿禾</span></p><p>阿禾先生</p>")
      .setMeta("paste", true).run();
  });
  await waitFor(() => expect(editor.view.dom.querySelectorAll("[data-document-reference]")).toHaveLength(2));
  expect(editor.view.dom.querySelector("[data-ignore-reference]")?.textContent).toBe("阿禾");
  expect(editor.view.dom.querySelector("[data-target-id=elder]")?.textContent).toBe("阿禾先生");
  act(() => { editor.commands.undo(); });
  expect(editor.state.doc.textContent).toBe("");
});

it("accepts MCP references without a local write or a stale pending match", async () => {
  const { editor, ui, props } = delayedImages({ content: "<p></p>", referenceTargets: autoTargets });
  act(() => { editor.commands.insertContent("小禾。"); });
  const incoming = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "小禾。阿禾" },
    { type: "text", text: "小禾", marks: [{ type: "documentReference", attrs: { targetId: "person" } }] },
  ] }] });
  ui.rerender(<RichEditor {...props} content={incoming} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(editor.view.dom.querySelectorAll("[data-document-reference]")).toHaveLength(1);
  expect(props.onChange).toHaveBeenCalledTimes(1);
});

it("keeps a pending paste in the first paragraph when Enter links an alias in the next", async () => {
  const { editor, paste, select, images, props } = delayedImages({
    content: JSON.stringify({ type: "doc", content: [
      JSON.parse(content("ABCXYZ")).content[0], { type: "paragraph" },
    ] }),
    referenceTargets: [{ id: "person", title: "林照", preview: "", aliases: [{ name: "阿照", auto: true }] }],
  });
  select(4, 7);
  const finish = paste();
  const original = editor.state.doc.firstChild;
  select(9);
  act(() => { editor.commands.insertContent("船上有阿照。"); });
  fireEvent.keyDown(editor.view.dom, { key: "Enter", code: "Enter", keyCode: 13 });
  await waitFor(() => expect(editor.view.dom.querySelector("[data-target-id=person]")?.textContent).toBe("阿照"));
  const first = editor.state.doc.firstChild;
  await finish("photo");
  expect(images()).toEqual(["photo"]);
  expect(first).toBe(original);
  expect(editor.state.doc.textContent).toBe("ABC船上有阿照。");
  expect(editor.state.selection.$from.parent.textContent).toBe("");
  expect(props.onImageCancelled).not.toHaveBeenCalled();
  act(() => { editor.commands.undo(); });
  expect(editor.state.doc.textContent).toBe("ABCXYZ船上有阿照。");
  expect(editor.view.dom.querySelector("[data-target-id=person]")).toBeTruthy();
});

it.each(["single", "forward", "reverse", "later"])("holds ready images through IME composition (%s)", async order => {
  const { editor, select, paste, images, props } = delayedImages({ content: "<p>ABC</p><p>XYZ</p>" });
  select(4);
  const a = paste(), b = order === "single" ? null : paste("url");
  select(6);
  const dom = editor.view.dom;
  fireEvent.compositionStart(dom);
  expect(editor.view.composing).toBe(true);
  if (order === "reverse") await b!("B");
  await a("A");
  if (order === "forward") await b!("B");
  expect(images()).toEqual([]);
  expect(props.onImageCancelled).not.toHaveBeenCalled();
  act(() => { editor.commands.insertContent("雪夜"); });
  fireEvent.compositionEnd(dom, { data: "雪夜" });
  await waitFor(() => expect(images()).toEqual(order === "single" || order === "later" ? ["A"] : ["A", "B"]));
  if (order === "later") await b!("B");
  expect(images()).toEqual(b ? ["A", "B"] : ["A"]);
  expect(editor.state.selection.$from.parent.textContent).toBe("雪夜XYZ");
  expect(editor.state.selection.$from.parentOffset).toBe(2);
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual(b ? ["A"] : []);
  expect(editor.state.doc.textContent).toBe("ABC雪夜XYZ");
});

it("waits through a restarted composition and releases later images after an import failure", async () => {
  const { editor, select, paste, images } = delayedImages();
  select(4);
  const first = paste(), second = paste();
  const dom = editor.view.dom;
  fireEvent.compositionStart(dom);
  await second("B");
  fireEvent.compositionEnd(dom);
  fireEvent.compositionStart(dom);
  await first();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  expect(images()).toEqual([]);
  fireEvent.compositionEnd(dom);
  await waitFor(() => expect(images()).toEqual(["B"]));
});

it.each(["changed", "preview", "document"])("does not revive a queued IME paste after %s", async mode => {
  const { editor, select, paste, images, props, ui } = delayedImages();
  select(4, 7);
  const a = paste(), b = paste();
  const dom = editor.view.dom;
  fireEvent.compositionStart(dom);
  await a("A");
  await b("B");
  expect(props.onImageCancelled).not.toHaveBeenCalled();
  fireEvent.compositionEnd(dom);
  // A final composition update can arrive just after the DOM event.
  if (mode === "changed") act(() => { editor.commands.insertContent("新文"); });
  if (mode === "preview") {
    ui.rerender(<RichEditor {...props} preview />);
    ui.rerender(<RichEditor {...props} />);
  }
  if (mode === "document") ui.rerender(<RichEditor {...props} documentId="other" />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  expect(images()).toEqual([]);
  expect(editor.state.doc.textContent).toBe(mode === "changed" ? "ABC新文" : "ABCXYZ");
});

it.each([false, true])("preserves paste order at the same caret (second finishes first: %s)", async reverse => {
  const { editor, select, paste, images } = delayedImages();
  select(4);
  const a = paste(), b = paste("url");
  if (reverse) {
    await b("B");
    expect(images()).toEqual([]);
    await a("A");
  } else {
    await a("A");
    expect(images()).toEqual(["A"]);
    await b("B");
  }
  expect(images()).toEqual(["A", "B"]);
  expect(editor.state.doc.textContent).toBe("ABCXYZ");
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual(["A"]);
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual([]);
  expect(editor.state.doc.textContent).toBe("ABCXYZ");
});

it("does not confuse derived links on the pending text with an author's formatting change", async () => {
  const { editor, paste, select, images } = delayedImages({
    content: "<p>旅店门口的林照</p><p>阿照</p>",
    referenceTargets: [{ id: "person", title: "林照", preview: "", aliases: [{ name: "阿照", auto: true }] }],
  });
  select(6, 8);
  const finish = paste();
  select(12);
  fireEvent.keyDown(editor.view.dom, { key: "Enter", code: "Enter", keyCode: 13 });
  await waitFor(() => expect(editor.view.dom.querySelectorAll("[data-target-id=person]")).toHaveLength(2));
  await finish("photo");
  expect(images()).toEqual(["photo"]);
  expect(editor.state.doc.textContent).toBe("旅店门口的阿照");
  act(() => { editor.commands.undo(); });
  expect(editor.view.dom.querySelectorAll("[data-target-id=person]")).toHaveLength(2);
});

it.each([
  { text: "", from: 1, to: 1, rest: "" },
  { text: "ABCXYZ", from: 1, to: 1, rest: "ABCXYZ" },
  { text: "ABCXYZ", from: 7, to: 7, rest: "ABCXYZ" },
  { text: "ABCXYZ", from: 4, to: 7, rest: "ABC" },
])("queues repeated pastes at paragraph boundaries and selections ($from to $to, '$text')", async ({ text, from, to, rest }) => {
  const { editor, select, paste, images } = delayedImages({ content: text ? content(text) : "<p></p>" });
  select(from, to);
  const a = paste(), b = paste(), c = paste();
  await c("C");
  await a("A1", "A2");
  expect(images()).toEqual(["A1", "A2"]);
  await b("B");
  expect(images()).toEqual(["A1", "A2", "B", "C"]);
  expect(editor.state.doc.textContent).toBe(rest);
  act(() => { editor.commands.undo(); editor.commands.undo(); });
  expect(images()).toEqual(["A1", "A2"]);
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual([]);
  expect(editor.state.doc.textContent).toBe(text);
});

it.each([
  { text: "", pos: 1 },
  { text: "ABCXYZ", pos: 4 },
  { text: "ABCXYZ", pos: 7 },
])("preserves an already loaded paste before the next paste at $pos in '$text'", async ({ text, pos }) => {
  const { select, paste, images, editor } = delayedImages({ content: text ? content(text) : "<p></p>" });
  select(pos);
  await paste()("A");
  await paste()("B");
  expect(images()).toEqual(["A", "B"]);
  expect(editor.state.doc.textContent).toBe(text);
});

it("does not block other positions or leave later pastes stuck after a failed import", async () => {
  const { editor, select, paste, images } = delayedImages();
  select(5);
  const failed = paste(), next = paste();
  select(2);
  const elsewhere = paste();
  await next("B");
  await elsewhere("C");
  expect(images()).toEqual(["C"]);
  await failed();
  expect(images()).toEqual(["C", "B"]);
  expect(editor.getJSON().content!.map(n => n.content?.[0].text ?? n.attrs?.assetId)).toEqual(["A", "C", "BCX", "B", "YZ"]);
});

it.each(["edit", "preview"])("invalidates loaded and loading pastes together after %s", async change => {
  const { editor, select, paste, images, props, ui } = delayedImages();
  select(4, 7);
  const a = paste(), b = paste();
  await b("B");
  if (change === "edit") act(() => { editor.commands.insertContent("NEW"); });
  else ui.rerender(<RichEditor {...props} preview />);
  await a("A");
  expect(images()).toEqual([]);
  expect(editor.state.doc.textContent).toBe(change === "edit" ? "ABCNEW" : "ABCXYZ");
});

it("does not undo the image along with immediately following typing", async () => {
  const { editor, select, paste, images } = delayedImages();
  select(4);
  await paste()("photo");
  act(() => { editor.commands.insertContent("NEW"); });
  expect(editor.state.doc.textContent).toBe("ABCNEWXYZ");
  act(() => { editor.commands.undo(); });
  expect(images()).toEqual(["photo"]);
  expect(editor.state.doc.textContent).toBe("ABCXYZ");
});

it.each([80, 810])("keeps prior typing and the delayed image in separate undo steps (%i ms)", async delay => {
  const { editor, select, paste, images } = delayedImages();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    select(4);
    const finish = paste();
    act(() => { editor.commands.insertContent("NEW"); });
    clock.mockReturnValue(now + delay);
    await finish("photo");
    expect(images()).toEqual(["photo"]);
    act(() => { editor.commands.undo(); });
    expect(images()).toEqual([]);
    expect(editor.state.doc.textContent).toBe("ABCNEWXYZ");
    act(() => { editor.commands.redo(); });
    expect(images()).toEqual(["photo"]);
    act(() => { editor.commands.undo(); editor.commands.undo(); });
    expect(editor.state.doc.textContent).toBe("ABCXYZ");
  } finally { clock.mockRestore(); }
});

it.each(["file", "url", "drop"] as const)("maps a delayed %s insertion through edits before the original selection", async kind => {
  const { editor, finish } = pendingImage(kind);
  act(() => { editor.commands.insertContentAt(1, "NEW"); });
  await finish();
  expect(editor.state.doc.firstChild!.textContent).toBe("NEWABC");
  expect(editor.state.doc.child(1).type.name).toBe("image");
  expect(editor.state.doc.textContent).toBe(kind === "drop" ? "NEWABCXYZ" : "NEWABC");
  expect(editor.state.selection.from).toBe(4);
});

it.each(["rewrite", "inside", "mark", "retype", "preview", "preview-back", "switch"] as const)(
  "cancels a pending paste after %s without updating the document", async change => {
    const { editor, props, ui, finish } = pendingImage("file");
    act(() => {
      if (change === "rewrite") editor.commands.insertContent("NEW");
      if (change === "inside") editor.commands.insertContentAt(5, "NEW");
      if (change === "mark") editor.commands.toggleBold();
      if (change === "retype") {
        editor.commands.insertContent("NEW");
        editor.commands.insertContentAt({ from: 4, to: 7 }, "XYZ");
      }
    });
    if (change.startsWith("preview")) ui.rerender(<RichEditor {...props} preview />);
    if (change === "preview-back") ui.rerender(<RichEditor {...props} />);
    if (change === "switch") ui.rerender(<RichEditor {...props} documentId="other" />);
    const before = editor.getJSON();
    vi.mocked(props.onChange).mockClear();
    await finish();
    expect(editor.getJSON()).toEqual(before);
    expect(props.onChange).not.toHaveBeenCalled();
  },
);

it("detaches the picker in preview and does not revive the old editing session", () => {
  const props = editorProps();
  const ui = render(<RichEditor {...props} />);
  const target = props.imagePickerRef!.current!;
  expect(target).toMatchObject({ projectId: "project", documentId: "document" });
  ui.rerender(<RichEditor {...props} preview />);
  expect(props.imagePickerRef!.current).toBeNull();
  ui.rerender(<RichEditor {...props} />);
  expect(props.imagePickerRef!.current).not.toBe(target);
  const load = vi.fn();
  target.insert(load);
  expect(load).not.toHaveBeenCalled();
  expect(props.onChange).not.toHaveBeenCalled();
});

it("still replaces the original selection when a paste finishes without intervening edits", async () => {
  const { editor, finish } = pendingImage("file");
  await finish();
  expect(editor.state.doc.textContent).toBe("ABC");
  expect(editor.state.doc.child(1).attrs.assetId).toBe("x");
});

function mockDialogs() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

it("switches story order within each timeline while preserving the search and original history", () => {
  mockDialogs();
  const groups = ["旅店", "故乡"].map((id) => ({
    id,
    clock: { id, name: id, mode: "day" as const },
    when: id + " · 第 7 天",
    events: [6, 5, 4, 3, 2, 1].map((day) => ({
      ...blank(id),
      id: id + day,
      start: String(day),
      title: id + (day % 2 ? "点灯" : "出海") + day,
    })),
  }));
  const history = { groups, total: 12, when: "第 7 天", recent: [] };
  render(<SettingHistoryDialog history={history} name="阿禾" close={vi.fn()} />);
  const titles = () =>
    screen.getAllByRole("list").map((list) => Array.from(list.querySelectorAll("b"), (b) => b.textContent));
  expect(screen.getByRole("button", { name: "倒序", pressed: true })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("关闭此前经历"));
  const search = screen.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "点灯" } });
  const descending = [
    ["旅店点灯5", "旅店点灯3", "旅店点灯1"],
    ["故乡点灯5", "故乡点灯3", "故乡点灯1"],
  ];
  expect(titles()).toEqual(descending);
  fireEvent.click(screen.getByRole("button", { name: "正序" }));
  expect(search.value).toBe("点灯");
  expect(titles()).toEqual(descending.map((titles) => [...titles].reverse()));
  fireEvent.change(search, { target: { value: "" } });
  expect(titles().map((group) => group[0])).toEqual(["旅店点灯1", "故乡点灯1"]);
  expect(groups[0].events[0].start).toBe("6");
  fireEvent.click(screen.getByRole("button", { name: "倒序" }));
  expect(titles().map((group) => group[0])).toEqual(["旅店出海6", "故乡出海6"]);
});

it.each(["chapter", "selection", "event"])("opens at the first %s anchor and follows each hovered occurrence", async (scope) => {
  mockDialogs();
  const local = scope === "selection";
  const slot = { timelineId: "a", start: "1", end: "", duration: "", at: "16:20" };
  const pine = { title: "西岔路保留松林", slot, varies: false, conflict: false };
  const board: Board = {
    selected: "", revision: "r", views: [], pending: [], direct: false,
    clocks: [{ id: "a", name: "故事时间", mode: "day" }],
    branches: {
      ...branches.emptyStory,
      routes: [{ id: "east", name: "东路", choices: {} }],
      nodes: [{ id: "n", groupId: "g", kind: "event", title: pine.title, eventId: "pine" }],
    },
    events: [
      { ...blank("a"), ...slot, id: "pine", title: pine.title, placeId: "inn" },
      { ...blank("a"), ...slot, id: "storm", title: "暴风雪", placeId: "inn" },
    ],
    world: {
      ...emptyWorld,
      initial: [{ id: "door", kind: "attribute", subject: "inn", name: "店门", value: "已上锁" }],
    },
  };
  const load = vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  let resolve!: (result: branches.Projection) => void;
  const pending = new Promise<branches.Projection>((done) => { resolve = done; });
  const run = { choices: {}, status: {}, events: {}, order: [], unanswered: 1, reasons: {} };
  const preview = vi.spyOn(branches, "previewRoute").mockImplementation(async (_, route) =>
    route ? { board: { ...board, events: board.events.map((e) => ({ ...e, at: "19:30" })) }, run } : pending,
  );
  const props = editorProps();
  props.referenceTargets = [{
    id: "inn", title: "石桥旅店", preview: "旅店",
    card: { name: "石桥旅店", type: "地点", color: "teal", aliases: "", summary: "旅店", attributes: [] },
  }];
  props.content = JSON.stringify({
    type: "doc",
    attrs: { routeId: local ? "east" : null, storyScope: scope === "event" ? { kind: "event", id: "pine" } : null },
    // In the local case the shared scope includes the clock as well as
    // the words. The last (east-only) clock must not leak into shared text.
    content: ["during", "after", "during", "after"].map((phase, i) => ({
      type: "paragraph",
      content: [
        { type: "timeAnchor", marks: local && i !== 3 ? [{ type: "storyRoute", attrs: { routeId: "" } }] : [],
          attrs: { stamp: {
          id: "s" + i, timelineId: "a", name: "故事时间", mode: "day", value: "旧时间",
          eventId: i === 2 ? "storm" : "pine", phase,
        } } },
        { type: "text", text: "石桥旅店", marks: [
          { type: "documentReference", attrs: { targetId: "inn" } },
          ...(local ? [{ type: "storyRoute", attrs: { routeId: "" } }] : []),
        ] },
      ],
    })),
  });
  const docs = [{ id: props.documentId, kind: "body", title: "01A　留下松林", content: props.content }] as ProjectDocument[];
  const status = vi.fn();
  function Fixture() {
    const story = useStoryTime({
      projectId: "p", activeId: props.documentId, docs, status,
      backup: vi.fn(), navigate: vi.fn(), prepare: async () => {},
    });
    return <><TimeChip model={story} /><RichEditor {...props} story={story} /></>;
  }
  try {
    const { container } = render(<Fixture />);
    const [first, second, third, fourth] = await screen.findAllByText("石桥旅店");
    await waitFor(() => expect(preview).toHaveBeenCalledWith("p", ""));
    const tooltip = () => screen.getByRole("tooltip").textContent;
    fireEvent.mouseMove(first);
    expect(tooltip()).not.toContain("旧时间");
    expect(tooltip()).not.toContain("19:30");
    await act(async () => resolve({
      board: {
        ...board, events: [], excludedEvents: ["pine", "storm"], uncertainEvents: ["pine", "storm"],
        anchorTimes: { pine: { a: pine }, storm: { a: { ...pine, title: "暴风雪", varies: true } } },
      },
      run,
    }));
    const time = "故事时间 · 第 1 天 · 16:20 · 西岔路保留松林 · ";
    expect(container.querySelector(".story-chip")?.textContent).toBe(time + "进行中");
    expect(tooltip()).toContain(time + "进行中");
    expect(tooltip()).not.toContain("请指定剧情路线");
    expect(tooltip()).not.toContain("已上锁");
    fireEvent.mouseMove(second);
    expect(tooltip()).toContain(time + "发生后");
    expect(tooltip()).not.toContain("此前经历 · 共");
    fireEvent.mouseMove(third);
    expect(tooltip()).toContain("故事时间 · 时间因路线而异");
    expect(tooltip()).not.toContain("16:20");
    fireEvent.mouseMove(fourth);
    expect(tooltip()).toContain(local ? "故事时间 · 时间因路线而异" : time + "发生后");
    fireEvent.click(first, { altKey: true });
    expect(screen.getByRole("dialog").textContent).toContain(time + "进行中");
    expect(preview).toHaveBeenCalledTimes(local ? 2 : 1);
    expect(props.onChange).not.toHaveBeenCalled();
  } finally {
    preview.mockRestore();
    load.mockRestore();
  }
});

it("previews three prior events and opens the clicked occurrence's complete history only on Alt-click", async () => {
  mockDialogs();
  const board: Board = {
    selected: "",
    revision: "r",
    clocks: [{ id: "a", name: "旅店", mode: "day" }],
    views: [],
    pending: [],
    direct: false,
    events: Array.from({ length: 13 }, (_, i) => ({
      ...blank("a"),
      id: "e" + i,
      participantIds: ["pilot"],
      start: String(i + 1),
      title: i === 12 ? "后续情节" : "经历 " + (i + 1),
    })),
  };
  const load = vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  const props = editorProps();
  props.referenceTargets = [
    {
      id: "pilot",
      title: "阿禾",
      preview: "守灯人",
      aliases: [{ name: "小禾", auto: true }],
      card: { name: "阿禾", type: "人物", color: "teal", aliases: "小禾", summary: "守灯人", attributes: [] },
    },
  ];
  props.content = JSON.stringify({
    type: "doc",
    content: ["13", "3"].map((day, i) => ({
      type: "paragraph",
      content: [
        {
          type: "timeAnchor",
          attrs: { stamp: { id: day, timelineId: "a", name: "旅店", mode: "day", value: day } },
        },
        {
          type: "text",
          text: i ? "小禾" : "阿禾",
          marks: [{ type: "documentReference", attrs: { targetId: "pilot" } }],
        },
      ],
    })),
  });
  const docs = [
    { id: props.documentId, kind: "body", title: "故事", content: props.content },
  ] as ProjectDocument[];
  const status = vi.fn();
  function Fixture({ preview = false }: { preview?: boolean }) {
    const story = useStoryTime({
      projectId: "p",
      activeId: props.documentId,
      docs,
      status,
      backup: vi.fn(),
      navigate: vi.fn(),
      prepare: async () => {},
    });
    return <RichEditor {...props} preview={preview} story={story} />;
  }
  try {
    const view = render(<Fixture />);
    const first = await screen.findByText("阿禾");
    const second = screen.getByText("小禾");
    fireEvent.mouseMove(first);
    const preview = screen.getByRole("tooltip");
    expect(preview.textContent).toContain("此前经历 · 共 12 条");
    expect(preview.textContent).toContain("通用资料");
    expect(preview.textContent).toContain("Alt");
    expect(preview.querySelectorAll(".story-recent")).toHaveLength(3);
    expect(preview.querySelector("button")).toBeNull();
    expect(preview.textContent).not.toContain("后续情节");
    expect(fireEvent.mouseDown(second, { altKey: true, button: 0 })).toBe(false);
    fireEvent.click(second, { altKey: true });
    const early = screen.getByRole("dialog", { name: "阿禾的此前经历" });
    expect(early.textContent).toContain("旅店 · 第 3 天");
    expect(within(early).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("关闭此前经历"));
    fireEvent.click(first, { altKey: true });
    const full = screen.getByRole("dialog");
    expect(within(full).getAllByRole("listitem")).toHaveLength(12);
    expect(full.textContent).not.toContain("后续情节");
    fireEvent.change(screen.getByLabelText("搜索此前经历"), { target: { value: "第4天" } });
    expect(within(full).getAllByRole("listitem")).toHaveLength(1);
    expect(full.textContent).toContain("经历 4");
    fireEvent(full, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onNavigate).not.toHaveBeenCalled();
    expect(fireEvent.contextMenu(first)).toBe(true);
    fireEvent.click(first);
    expect(props.onNavigate).toHaveBeenCalledWith("pilot");
    view.rerender(<Fixture preview />);
    fireEvent.click(first, { altKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onChange).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    load.mockRestore();
  }
});

it("refreshes local route names across projects, renames and preview without editing the draft", async () => {
  const props = editorProps();
  props.content = JSON.stringify({
    type: "doc", content: [{type: "paragraph", content: [
      { type: "text", text: "开门", marks: [{ type: "storyRoute", attrs: {routeId: "warm"} }] },
      { type: "text", text: "雪停了。", marks: [{ type: "bold" }] },
    ]}],
  });
  const board = (name: string): Board => ({
    selected: "", revision: name, views: [], pending: [], direct: false, clocks: [], events: [],
    branches: { ...branches.emptyStory, routes: [{id: "warm", name, choices: {}}] },
  });
  const load = vi.spyOn(timelineApi, "load")
    .mockResolvedValueOnce(board("灯火长明"))
    .mockResolvedValueOnce(board("追问七号房"))
    .mockResolvedValueOnce(board("留下松林"));
  const options = { status: vi.fn(), backup: vi.fn(), prepare: async () => {}, navigate: vi.fn(), docs: [] };
  function Fixture({id, preview = false}: {id: string; preview?: boolean}) {
    const story = useStoryTime({ ...options, projectId: id, activeId: props.documentId });
    return <RichEditor {...props} story={story} preview={preview} />;
  }
  try {
    const view = render(<Fixture id="inn" />);
    const labels = () => Array.from(view.container.querySelectorAll<HTMLElement>("[data-route-label]"), el => el.dataset.routeLabel);
    await waitFor(() => expect(labels()).toEqual(["灯火长明"]));
    act(() => { window.dispatchEvent(new CustomEvent("loreweave-timeline-changed", {detail: "inn"})); });
    await waitFor(() => expect(labels()).toEqual(["追问七号房"]));
    view.rerender(<Fixture id="forest" />);
    expect(labels()).not.toContain("追问七号房");
    await waitFor(() => expect(labels()).toEqual(["留下松林"]));
    const label = view.container.querySelector("[data-route-label]");
    const underline = (text: string) => getComputedStyle(screen.getByText(text)).borderBottomStyle;
    expect(underline("开门")).toBe("dashed");
    view.rerender(<Fixture id="forest" preview />);
    expect(labels()).toEqual(["留下松林"]);
    expect(underline("开门")).toBe("dashed");
    expect(underline("雪停了。")).not.toBe("dashed");
    expect(view.container.querySelector('.is-preview [contenteditable="false"] [data-route-label]')).toBe(label);
    view.rerender(<Fixture id="forest" />);
    expect(labels()).toEqual(["留下松林"]);
    expect(props.onChange).not.toHaveBeenCalled();
  } finally {
    load.mockRestore();
  }
});

function flagFixture() {
  const token = (tokenId: string, phase: string, planId: string) => ({
    type: "flagToken", attrs: { tokenId, phase, planId, title: "旧钥匙", targetId: "f" },
  });
  const book = { id: "f", title: "旧钥匙", content: JSON.stringify({type:"doc",content:[
    {type:"paragraph",content:[{type:"text",text:"旧版构思摘要"}]},
    ...[
      {id:"one",phase:"setup",title:"没有房号"},
      {id:"two",phase:"setup",title:"两道刻痕",note:"为什么偏偏是两道？"},
      {id:"three",phase:"payoff",title:"确认归属",stage:true},
    ].map(attrs => ({type:"flagPlan",attrs}))
  ]})};
  return {...editorProps(),flagContext:{projectId:"project",chapters:[{id:"end",title:"第六章"}],saved:1,previewLimit:80},
    flagPreviewTargets:[book],content:JSON.stringify({type:"doc",content:[{type:"paragraph",content:[
      token("x","setup","one"), token("y","setup","two"), token("z","payoff","three"), token("w","setup","deleted"),
      {type:"text",text:"老标记",marks:[{type:"flagReference",attrs:{targetId:"f"}}]}
    ]}]})};
}

it("shows the hovered plan and its two reading horizons, keeping click navigation and preview clean",async()=>{
  const props=flagFixture();
  const invoke=vi.spyOn(projectApi,"invoke").mockResolvedValueOnce({here:"open",end:"resolved",recoveredIn:"end",routeName:"灯火长明"})
    .mockResolvedValueOnce({here:"open",end:"deferred",routeName:"留宿不追问"})
    .mockResolvedValueOnce({here:"stage",end:"stage",targets:[{key:"one"},{key:"two"}]});
  try{
    const view=render(<RichEditor {...props}/>);
    await waitFor(()=>expect(view.container.querySelectorAll("[data-flag-token]")).toHaveLength(4));
    const [first,second,last]=view.container.querySelectorAll("[data-flag-token]");
    expect(first.getAttribute("title")).toBe("");
    fireEvent.mouseMove(first);
    expect(screen.queryByRole("tooltip")).toBeNull();
    await screen.findByText("已回收 · 第六章");
    expect(screen.getByRole("tooltip").textContent).toContain("没有房号");
    expect(screen.getByRole("tooltip").textContent).toContain("读到此处待交代");
    expect(screen.getByRole("tooltip").textContent).not.toContain("旧版构思摘要");
    expect(invoke).toHaveBeenCalledWith("flag_report",{projectId:"project",request:{documentId:"f",hover:{
      documentId:"document",tokenId:"x",content:props.content}}});
    fireEvent.mouseMove(first,{clientX:10});
    fireEvent.mouseMove(second);
    await screen.findByText("有意留白");
    expect(screen.getByRole("tooltip").textContent).toContain("为什么偏偏是两道？");
    expect(screen.getByRole("tooltip").textContent).not.toContain("第六章");
    fireEvent.mouseMove(last);
    await screen.findByText("没有房号、两道刻痕");
    expect(screen.getByRole("tooltip").textContent).toContain("阶段回收");
    expect(screen.getByRole("tooltip").querySelector("button")).toBeNull();
    fireEvent.mouseMove(first);
    await screen.findByText("已回收 · 第六章");
    expect(invoke).toHaveBeenCalledTimes(3);
    fireEvent.click(first);
    expect(props.onNavigate).toHaveBeenCalledWith("f");
    expect(screen.queryByRole("tooltip")).toBeNull();
    view.rerender(<RichEditor {...props} preview/>);
    fireEvent.mouseMove(first);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(props.onChange).not.toHaveBeenCalled();
  } finally {invoke.mockRestore()}
});

it("ignores stale card responses, warns on invalid plans and falls back to a short legacy preview",async()=>{
  const props=flagFixture();
  let reply!:(value:unknown)=>void;
  const invoke=vi.spyOn(projectApi,"invoke").mockReturnValueOnce(new Promise(resolve=>{reply=resolve}))
    .mockResolvedValueOnce({here:"open",end:"mixed"});
  try{
    const view=render(<RichEditor {...props}/>);
    await waitFor(()=>expect(view.container.querySelector("[data-flag-reference]")).toBeTruthy());
    const [first,second,,missing]=view.container.querySelectorAll("[data-flag-token]");
    fireEvent.mouseMove(first);
    await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
    fireEvent.mouseMove(second);
    await screen.findByText("因路线而异");
    await act(async()=>reply({here:"open",end:"resolved",recoveredIn:"end"}));
    expect(screen.getByRole("tooltip").textContent).not.toContain("第六章");
    fireEvent.mouseMove(missing);
    expect(screen.getByRole("tooltip").textContent).toContain("待核对");
    expect(screen.getByRole("tooltip").textContent).not.toContain("旧版构思");
    fireEvent.mouseMove(view.container.querySelector("[data-flag-reference]")!);
    expect(screen.getByRole("tooltip").textContent).toContain("旧版构思摘要");
    fireEvent.wheel(window);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {invoke.mockRestore()}
});

it.each(["Backspace", "Delete"])("%s removes one setup and undo restores its original identity",async key=>{
  const props=editorProps();
  let editor: import("@tiptap/core").Editor | null=null;
  const token=(id:string,phase:string)=>({type:"flagToken",attrs:{targetId:"flag",tokenId:id,phase,title:"旧钥匙"}});
  const body=JSON.stringify({type:"doc",content:[{type:"paragraph",content:[
    {type:"text",text:"甲"},token("a","setup"),token("b","payoff"),{type:"text",text:"乙"}
  ]}]});
  const view=render(<RichEditor {...props} content={body} attachFlag={e=>{editor=e}}/>);
  await waitFor(()=>expect(editor).toBeTruthy());
  const ids=()=>Array.from(view.container.querySelectorAll("[data-flag-token-id]")).map(n=>n.getAttribute("data-flag-token-id"));
  expect(ids()).toEqual(["a","b"]);
  act(()=>{editor!.commands.setTextSelection(key==="Delete"?2:3)});
  fireEvent.keyDown(view.container.querySelector(".tiptap")!,{key});
  expect(ids()).toEqual(["b"]);
  act(()=>{editor!.commands.undo()});
  expect(ids()).toEqual(["a","b"]);
});
