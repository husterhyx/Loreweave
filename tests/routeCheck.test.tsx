// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import { applyScope, openPassage, PassageTools } from "../src/components/PassageTools";
import { BodyRoute, scopeAt } from "../src/components/RouteScope";
import { selectionProblem } from "../src/components/recall";
import type { Scope } from "../src/lib/branches";
import { passageTarget, type Report } from "../src/lib/routeCheck";
import type { Board } from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

const nodes = [
  { id: "go", kind: "choice", title: "如何探索",
    options: [{ id: "both", label: "结伴" }, { id: "hear", label: "听人转述" }] },
  { id: "talk", kind: "choice", title: "是否叙旧",
    options: [{ id: "stay", label: "留下" }, { id: "skip", label: "赶路" }] },
  { id: "check", kind: "condition", title: "了解秘密" },
];
const routes = [
  { id: "friends", name: "同行", choices: { go: "both", talk: "stay" } },
  { id: "heard", name: "转述", choices: { go: "hear", talk: "stay" } },
  { id: "open", name: "未决定", choices: { talk: "stay" } },
  { id: "quick", name: "匆匆赶路", choices: { go: "both", talk: "skip" } },
];
const board = {
  revision: "v1", branches: { nodes, routes, groups: [], links: [], overrides: [] },
  events: [{ id: "trip", title: "共同进入遗迹", changes: [
    { id: "f", kind: "knowledge", subject: "traveler", target: "clue", value: "知情" },
  ] }],
} as unknown as Board;
const docs = [
  { id: "a", title: "出发" }, { id: "b", title: "重逢" },
  { id: "traveler", title: "旅人" }, { id: "clue", title: "藏匿地点" },
] as ProjectDocument[];
const report: Report = {
  revision: "v1", scope: { kind: "event", id: "trip" }, source: "local",
  rows: [
    { routeId: "friends", status: "reached", reading: "visible",
      evidence: [{ kind: "event", eventId: "trip", status: "reached" }] },
    { routeId: "heard", status: "blocked", reading: "hidden", evidence: [
      { kind: "choice", nodeId: "go", optionId: "both", actualId: "hear", active: true, status: "blocked" },
    ] },
    { routeId: "open", status: "unknown", reading: "unknown", evidence: [
      { kind: "choice", nodeId: "go", optionId: "both", active: true, status: "unknown" },
    ] },
    { routeId: "quick", status: "reached", reading: "jump", evidence: [{ kind: "event", eventId: "trip" }],
      jump: { nodeId: "talk", optionId: "skip", documentId: "a", targetId: "b", pointId: "end" } },
  ],
};

const invoke = vi.fn();
const props = { board, docs, projectId: "p", activeId: "b", openBranches: vi.fn(), openEvent: vi.fn(), refresh: vi.fn() };
let editor: Editor;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: invoke.mockResolvedValue(report) });
  editor = new Editor({ extensions: readingExtensions(), content: "<p>走进遗迹。走进遗迹。</p>" });
  editor.commands.setTextSelection({ from: 6, to: 11 });
  applyScope(editor, true, report.scope);
});
afterEach(() => {
  cleanup();
  editor.destroy();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const open = () => act(() => openPassage(editor, "inspect"));

it.each([
  ["friends", "同行"],
  [{ kind: "event", id: "trip" }, "跟随 · 共同进入遗迹"],
  [{ kind: "node", id: "go", optionId:"both" }, "结伴"],
  [{ kind: "routes", ids: ["friends", "quick"] }, "同行、匆匆赶路"],
  [{ kind: "common" }, "通用"],
] as [Scope | string, string][])("uses the same local scope at both edges and inside a run (%j)", (scope, label) => {
  applyScope(editor, false, "heard");
  applyScope(editor, true, scope);
  const {container} = render(<BodyRoute board={board} editor={editor} />);
  const title = () => container.querySelector("summary")?.textContent;
  const select = screen.getByLabelText("局部剧情路线") as HTMLSelectElement;
  for (const pos of [6, 8, 11]) {
    act(() => {editor.commands.setTextSelection(pos);});
    expect(title()).toBe("剧情路线 · " + label);
    expect(select.selectedOptions[0].textContent).toBe(label);
    expect(scopeAt(editor)).toEqual(scope === "friends" ? {kind:"routes",ids:["friends"]} : scope);
    expect(passageTarget({doc:editor.state.doc, from:pos, to:pos})).toEqual({first:1,last:1,quote:"走进遗迹。"});
  }
  act(() => {editor.commands.setTextSelection(5);});
  expect(title()).toBe("剧情路线 · 转述");
});

it.each([1,2])("uses the first local run before %i leading soft breaks", count => {
  editor.commands.setContent("<p>旅人点头。</p>");
  applyScope(editor, false, "quick");
  editor.commands.setTextSelection({from:1,to:6});
  applyScope(editor, true, "friends");
  editor.commands.setTextSelection(1);
  for(let i=0; i<count; i++) editor.commands.setHardBreak();
  for(let i=1; i<=count+1; i++) {
    editor.commands.setTextSelection(i);
    expect(scopeAt(editor)).toEqual({kind:"routes",ids:["friends"]});
    expect(passageTarget({doc:editor.state.doc,from:i,to:i})).toEqual({first:0,last:0,quote:"旅人点头。"});
  }
});

it("retains the local scope after consecutive soft breaks but not across an empty paragraph",()=>{
  editor.commands.setContent("<p>旅人点头。</p>");
  applyScope(editor, false, "quick");
  editor.commands.setTextSelection({from:1,to:6});
  applyScope(editor, true, "friends");
  editor.commands.setTextSelection(6);
  for (let i=0; i<2; i++) {
    editor.commands.setHardBreak();
    const {from,to}=editor.state.selection;
    expect(scopeAt(editor)).toEqual({kind:"routes",ids:["friends"]});
    expect(passageTarget({doc:editor.state.doc,from,to})).toEqual({first:0,last:0,quote:"旅人点头。"});
  }
  editor.commands.splitBlock();
  expect(scopeAt(editor)).toEqual({kind:"routes",ids:["quick"]});
});

it.each(["<p>旅人点头。</p>", "<blockquote><p>旅人点头。</p></blockquote>",
  "<ul><li><p>旅人点头。</p></li></ul>", "<p></p><p>旅人点头。</p><p></p>"])(
  "uses the first selected content for Ctrl+A and manual selection in %s", html => {
    editor.commands.setContent(html);
    applyScope(editor, false, "quick");
    editor.commands.selectAll();
    applyScope(editor, true, "friends");
    const doc = editor.state.doc;
    let start = -1;
    doc.descendants((n, pos) => { if (n.isText) start = pos; });
    editor.commands.setTextSelection({from:start,to:start+5});
    const {container} = render(<BodyRoute board={board} editor={editor}/>);
    const check = () => {
      expect(container.querySelector("summary")?.textContent).toBe("剧情路线 · 同行");
      expect((screen.getByLabelText("局部剧情路线") as HTMLSelectElement).value).toBe("friends");
      expect(scopeAt(editor)).toEqual({kind:"routes",ids:["friends"]});
      expect(selectionProblem(editor)).toBeUndefined();
      const {from,to} = editor.state.selection;
      expect(passageTarget({doc,from,to})).toEqual({first:0,last:0,quote:"旅人点头。"});
    };
    check();
    act(() => { editor.commands.selectAll(); });
    expect(editor.state.selection.from).toBe(0);
    check();
  });

it.each(["<p></p>", "<p></p><p></p>", "<blockquote><p></p></blockquote>"])(
  "ignores unmarked blank paragraphs between local ranges: %s", blank => {
    editor.commands.setContent("<p>旅人点头。</p>" + blank + "<p>她留了下来。</p>");
    applyScope(editor, false, "quick");
    editor.commands.selectAll();
    applyScope(editor, true, "friends");
    const end = editor.state.doc.content.size - 1;
    editor.commands.setTextSelection({from:1, to:end});
    expect(selectionProblem(editor)).toBeUndefined();
    editor.commands.selectAll();
    expect(selectionProblem(editor)).toBeUndefined();
    editor.commands.setTextSelection({from:end-2,to:end-1});
    applyScope(editor, true, "heard");
    editor.commands.selectAll();
    expect(selectionProblem(editor)).toContain("不同路线");
  });

it.each([[1, 0], [0, 1], [2, 1]])(
  "treats outer Shift+Enter breaks like blank space when selecting the whole passage (%i, %i)", (before, after) => {
    editor.commands.setContent("<p>" + "<br>".repeat(before) + "晚安" + "<br>".repeat(after) + "</p>");
    applyScope(editor, false, "quick");
    const from = 1 + before;
    editor.commands.setTextSelection({from, to:from+2});
    applyScope(editor, true, "friends");
    const {container} = render(<BodyRoute board={board} editor={editor} />);
    const check = () => {
      expect(container.querySelector("summary")?.textContent).toBe("剧情路线 · 同行");
      expect((screen.getByLabelText("局部剧情路线") as HTMLSelectElement).value).toBe("friends");
      expect(selectionProblem(editor)).toBeUndefined();
      const {doc,selection:{from,to}} = editor.state;
      expect(passageTarget({doc,from,to})).toEqual({first:0,last:0,quote:"晚安"});
    };
    check();
    act(() => { editor.commands.selectAll(); });
    check();
  });

it("preserves internal Shift+Enter breaks in the quote and still detects a route change after them", async () => {
  const word = (text:string) => ({type:"text",text,marks:[{type:"storyRoute",attrs:{routeId:"friends"}}]});
  const line = {type:"hardBreak"};
  editor.commands.setContent({type:"doc",content:[{type:"paragraph",
    content:[line,word("晚安。"),line,line,word("明天见。"),line]}]});
  applyScope(editor,false,"quick");
  editor.commands.selectAll();
  const doc = editor.state.doc;
  expect(passageTarget({doc,from:0,to:doc.content.size})).toEqual({first:0,last:1,quote:"晚安。\n\n明天见。"});
  expect(selectionProblem(editor)).toBeUndefined();
  const view = render(<PassageTools {...props} editor={editor} />);
  open();
  await screen.findByText("全部路线 4");
  expect(view.container.querySelector("blockquote")?.textContent).toBe("晚安。\n\n明天见。");
  view.unmount();
  editor.commands.setTextSelection({from:7,to:11});
  applyScope(editor,true,"quick");
  editor.commands.selectAll();
  expect(selectionProblem(editor)).toContain("不同路线");
});

it("uses the first selected image for advanced scope settings without changing the actual selection", () => {
  editor.commands.setContent({type:"doc",content:[
    {type:"paragraph"},{type:"image",attrs:{src:"inn.png"}},{type:"paragraph"}]});
  applyScope(editor,false,"quick");
  expect(editor.state.doc.attrs.routeId).toBe("quick");
  editor.commands.setNodeSelection(2);
  applyScope(editor, true, "friends");
  editor.commands.selectAll();
  render(<PassageTools {...props} editor={editor} />);
  act(() => openPassage(editor,"scope"));
  const friend = screen.getByLabelText("同行") as HTMLInputElement;
  expect(friend.checked).toBe(true);
  expect((screen.getByText("应用范围") as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByText("整篇正文"));
  expect((screen.getByLabelText("匆匆赶路") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByText("仅选中内容"));
  expect(friend.checked).toBe(true);
  fireEvent.click(screen.getByLabelText("转述"));
  fireEvent.click(screen.getByText("应用范围"));
  expect(editor.state.doc.nodeAt(2)?.attrs.storyScope).toEqual({kind:"routes",ids:["friends","heard"]});
  expect(editor.state.doc.attrs.routeId).toBe("quick");
  expect(editor.state.selection.from).toBe(0);
  act(() => {
    expect(editor.commands.undo()).toBe(true);
    expect(editor.commands.redo()).toBe(true);
    editor.commands.selectAll();
    openPassage(editor,"scope");
  });
  expect((screen.getByLabelText("同行") as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("转述") as HTMLInputElement).checked).toBe(true);
});

it("compares local scopes by membership when checking a recall across two paragraphs", () => {
  editor.commands.setContent("<p>旅人走来。</p><p>雪还在下。</p>");
  editor.commands.setTextSelection({from:1,to:6});
  applyScope(editor, true, {kind:"routes",ids:["friends","heard"]});
  editor.commands.setTextSelection({from:8,to:13});
  applyScope(editor, true, {kind:"routes",ids:["heard","friends"]});
  expect(selectionProblem(editor,{from:1,to:13})).toBeUndefined();
  applyScope(editor, true, {kind:"routes",ids:["heard","quick"]});
  expect(selectionProblem(editor,{from:1,to:13})).toContain("不同路线");
});

it("shows distinct labels for jumps to two points in one chapter and keeps each route on drill-down", async () => {
  const jumps = ["山腰","山顶"].map((pointLabel,i) => ({
    ...report.rows[3], routeId:routes[i].id, jump:{...report.rows[3].jump, pointId:"p"+i, pointLabel},
  }));
  invoke.mockResolvedValueOnce({...report, rows:jumps});
  render(<PassageTools {...props} editor={editor}/>);
  open();
  await screen.findByText("全部路线 2");
  for (const [i,label] of ["山腰","山顶"].entries()) {
    const row = screen.getByText(routes[i].name).closest("details")!;
    fireEvent.click(row.querySelector("summary")!);
    expect(row.textContent).toContain("跳至《重逢》中的「"+label+"」");
  }
  const second = screen.getByText("转述").closest("details")!;
  fireEvent.click(within(second).getByTitle("在剧情结构中查看「是否叙旧」"));
  expect(props.openBranches).toHaveBeenCalledWith({nodeId:"talk",routeId:"heard",choices:routes[1].choices});
});

it("counts actual leaves across formatting, emoji, images and empty paragraphs, and refuses a range across a cue or rule", () => {
  editor.commands.setContent({ type: "doc", content: [
    { type: "paragraph", content: [{type: "text", text: "🧭甲"}, {type: "text", text: "乙", marks: [{type: "bold"}]}] },
    { type: "paragraph" },
    { type: "image", attrs: {src: "map.png"} },
    { type: "horizontalRule" },
    { type: "paragraph", content: [{type: "text", text: "丙"}, {type: "storyCue", attrs: {kind:"point", id:"p"}},
      {type: "text", text: "丁"}] },
  ] });
  const doc = editor.state.doc;
  const target = (from: number, to = from) => passageTarget({ doc, from, to });
  expect(target(1, 5)).toEqual({first: 0, last: 1, quote: "🧭甲乙"});
  expect(target(4)).toEqual({first: 1, last: 1, quote: "乙"});
  expect(target(7).error).toContain("请选中");
  expect(target(8, 9)).toEqual({first: 2, last: 2, quote: "〔图片〕"});
  expect(target(1, 10).error).toContain("分隔线");
  expect(target(11, 14).error).toContain("定位点");
  expect(target(13, 14)).toEqual({first: 4, last: 4, quote: "丁"});
});

it("preserves paragraph boundaries in the quote and never splits an emoji when shortening it", () => {
  const long = "甲".repeat(147);
  editor.commands.setContent("<p>乙</p><p>" + long + "🧭丙丁</p>");
  const doc = editor.state.doc;
  expect(passageTarget({doc, from: 1, to: doc.content.size - 1})).toEqual({
    first:0, last:1, quote:"乙\n" + long + "…",
  });
  expect(passageTarget({doc, from: 1, to: doc.content.size + 1}).error).toContain("重新选择");
});

it("compares just the marked duplicate in the current draft, explains actual choices and drills into the saved path", async () => {
  const before = editor.getJSON();
  render(<><BodyRoute board={board} editor={editor} /><PassageTools {...props} editor={editor} /></>);
  fireEvent.click(screen.getByText("路线核对"));
  await screen.findByText("全部路线 4");
  expect(invoke.mock.calls[0].slice(0, 2)).toEqual(["inspect_passage", {projectId: "p", request: {
    documentId: "b", revision: "v1", draft: before, first: 1, last: 1,
  }}]);
  expect(screen.getByText("走进遗迹。").tagName).toBe("BLOCKQUOTE");
  const row = within(screen.getByRole("dialog")).getByText("转述").closest("details")!;
  expect(row.querySelector("summary")!.textContent).toContain("不符合未显示");
  fireEvent.click(row.querySelector("summary")!);
  expect(row.textContent).toContain("需要「结伴」，实际选择「听人转述」");
  fireEvent.click(within(row).getByTitle("在剧情结构中查看「如何探索」"));
  expect(props.openBranches).toHaveBeenCalledWith({nodeId: "go", routeId:"heard", choices: routes[1].choices});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(editor.getJSON()).toEqual(before);
});

it("separates matching-but-skipped passages from unresolved choices and shows both ends of a jump", async () => {
  render(<PassageTools {...props} editor={editor} />);
  open();
  fireEvent.click(await screen.findByText("跳过 1"));
  expect(screen.queryByText("同行")).toBeNull();
  const row = screen.getByText("匆匆赶路").closest("details")!;
  expect(row.querySelector("summary")!.textContent).toContain("符合跳过");
  fireEvent.click(row.querySelector("summary")!);
  expect(row.textContent).toContain("《出发》选择「赶路」");
  expect(row.textContent).toContain("《重逢》的定位点");
  fireEvent.click(screen.getByText("待确定 1"));
  expect(screen.queryByText("匆匆赶路")).toBeNull();
  expect(screen.getByText("未决定").closest("summary")!.textContent).toContain("尚未选择");
  fireEvent.click(screen.getByText("未显示 1"));
  expect(screen.getByText("转述")).toBeTruthy();
  fireEvent.click(screen.getByText("可读到 1"));
  expect(screen.queryByText("转述")).toBeNull();
  fireEvent.click(screen.getByText("全部路线 4"));
  expect(screen.getByText("同行")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("attributes nested facts to the setting and the event that supplied this value", async () => {
  invoke.mockResolvedValueOnce({ ...report, scope: {kind:"node", id:"check"}, source: "scene", rows: [
    { ...report.rows[0], evidence: [
      { kind:"all", status:"reached" },
      { kind:"fact", status:"reached", depth:1, factId:"f", op:"eq", expected:"知情",
        values:[{value:"知情", ended:false, eventId:"trip"}] },
      { kind:"manual", status:"reached", depth:1, label:"已见过旅人" },
    ] },
  ] });
  render(<PassageTools {...props} editor={editor} />);
  open();
  fireEvent.click(await screen.findByText("同行"));
  expect(screen.getByText("沿用场景")).toBeTruthy();
  const row = screen.getByText("同行").closest("details")!;
  expect(row.textContent).toContain("旅人 · 藏匿地点 · 要求等于「知情」");
  expect(row.textContent).toContain("实际为「知情」 · 共同进入遗迹");
  expect(row.textContent).toContain("作者判断 · 已见过旅人");
  fireEvent.click(screen.getByTitle("查看事件「共同进入遗迹」"));
  expect(props.openEvent).toHaveBeenCalledWith("trip");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("suppresses the entry on linear works and offers route setup without querying an empty list", () => {
  const empty = { ...board, branches: { ...board.branches!, nodes: [], routes: [] } };
  const view = render(<BodyRoute board={empty} editor={editor} />);
  expect(screen.queryByText("路线核对")).toBeNull();
  view.rerender(<PassageTools {...props} editor={editor} board={{ ...board, branches:{ ...board.branches!, routes:[] } }} />);
  open();
  fireEvent.click(screen.getByText("打开剧情结构"));
  expect(props.openBranches).toHaveBeenCalledWith();
  expect(invoke).not.toHaveBeenCalled();
});

it("ignores a slow answer from the old revision, keeps the selected snapshot on blur, and drops a changed draft", async () => {
  let complete!: (r: Report) => void;
  invoke.mockReturnValueOnce(new Promise<Report>(resolve => { complete = resolve; }));
  invoke.mockResolvedValueOnce({ ...report, revision: "v2", rows: [report.rows[0]] });
  const view = render(<PassageTools {...props} editor={editor} />);
  open();
  act(() => { editor.commands.setTextSelection(2); });
  view.rerender(<PassageTools {...props} editor={editor} board={{ ...board, revision:"v2" }} />);
  await screen.findByText("全部路线 1");
  expect(invoke.mock.calls[1][1].request.first).toBe(1);
  await act(async () => complete(report));
  expect(screen.queryByText("全部路线 4")).toBeNull();
  act(() => { editor.commands.insertContent("改稿"); });
  expect(screen.getByRole("alert").textContent).toContain("正文已变化");
  expect(screen.queryByText("全部路线 1")).toBeNull();
});

it("does not present a mismatched revision as a result and can retry after refresh", async () => {
  invoke.mockResolvedValueOnce({ ...report, revision:"old" });
  render(<PassageTools {...props} editor={editor} />);
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("资料已变化");
  fireEvent.click(screen.getByText("重新核对"));
  expect(props.refresh).toHaveBeenCalledTimes(1);
  await screen.findByText("全部路线 4");
});

it("rechecks external chapter revisions and reading order without replacing the active draft on autosave", async () => {
  const tools = (chapters: ProjectDocument[]) => <PassageTools {...props} editor={editor} docs={chapters} />;
  const view = render(tools(docs));
  open();
  await screen.findByText("全部路线 4");
  const saved = docs.map(d => d.id === "b" ? {...d, revision:"active-saved"} : d);
  view.rerender(tools(saved));
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("跳过 1"));
  const edited = saved.map(d => d.id === "a" ? {...d, revision:"new-jump"} : d);
  invoke.mockResolvedValueOnce({...report, rows: [report.rows[0], report.rows[1]]});
  view.rerender(tools(edited));
  await screen.findByText("全部路线 2");
  expect(screen.queryByText("跳过 1")).toBeNull();
  expect(screen.getByText("同行")).toBeTruthy();
  view.rerender(tools([...edited].reverse()));
  await screen.findByText("全部路线 4");
  expect(invoke).toHaveBeenCalledTimes(3);
});
