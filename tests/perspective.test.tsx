// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Editor, type JSONContent } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import { ScenePanel } from "../src/components/ScenePanel";
import { useBodyRoutes } from "../src/components/RouteScope";
import * as branches from "../src/lib/branches";
import * as relations from "../src/lib/relations";
import SceneForm from "../src/components/SceneForm";
import type { StoryModel } from "../src/components/StoryTime";
import { recallSelection, recallSpans, routeProblem, selectionProblem } from "../src/components/recall";
import { selectionSource, textMap } from "../src/components/reviewMarks";
import { chapterScenes, type Scene } from "../src/lib/scenes";
import { povCheck, sceneDetails } from "../src/lib/sceneContext";
import { blank, type Board, type StoryEvent } from "../src/lib/timeline";
import { storyTime } from "../src/lib/storyTime";
import { emptyWorld, type Change } from "../src/lib/relations";
import type { ProjectDocument } from "../src/lib/project-api";
import { povProblem } from "../src/lib/settings";

const scene: Scene = { id: "s", stage: "draft", title: "证词", view: "limited", pov: "p" };
const text = (text: string): JSONContent => ({ type: "text", text });
const anchor = (eventId: string, phase = "after") => ({
  type: "timeAnchor", attrs: { stamp: { id: eventId, timelineId: "line", name: "天数", mode: "day", eventId, phase } },
});
const excerpt = "我听说过。";
const para = (content: JSONContent[], s?: Scene) => ({ type: "paragraph", attrs: { sceneBoundary: s }, content });
const body = (content: JSONContent[]) => ({
  id: "d", kind: "body", title: "作证", content: JSON.stringify({ type: "doc", content }), revision: "1",
}) as ProjectDocument;
const person = { id: "p", title: "证人", kind: "setting", setting: {
  base: "character", custom: "侦探", summary: "证人", aliases: [], attributes: [],
} } as ProjectDocument;
const legacy = { ...person, setting: undefined };
const knowledge: Change = { id: "k", kind: "knowledge", subject: "p", target: "secret", value: "知情" };
function makeEvent(id: string, title: string, day: number, changes: Change[] = []): StoryEvent {
  return { ...blank("line"), id, title, start: String(day), progress: "written", changes };
}
const find = makeEvent("find", "发现", 1);
find.sources = [{ role: "recall", documentId: "d", excerpt, state: "current", sourceRevision: "1" }];
const tell = makeEvent("tell", "转述", 2, [knowledge]);
const meet = makeEvent("meet", "重逢", 3);
const board: Board = {
  events: [find, tell, meet], revision: "1", selected: "", pending: [], views: [], direct: false,
  clocks: [{ id: "line", name: "天数", mode: "day" }],
  world: { ...emptyWorld, secrets: [{ id: "secret", title: "来信", content: "不可自动复制", eventIds: ["find"], settingIds: [] }] },
};
const doc = body([para([anchor("meet"), text(excerpt)], scene)]);
let editor: Editor;
function open(d = doc) {
  editor = new Editor({ extensions: readingExtensions(), content: JSON.parse(d.content) });
  return editor;
}
afterEach(() => { cleanup(); editor?.destroy(); vi.restoreAllMocks(); });
const labels = (b: Board, eventId: string, phase = "after") => {
  const c = storyTime([body([para([anchor(eventId, phase)])])], b).get("d")!;
  return povCheck(scene, b, c.states[0], new Set(["find"]))[0];
};

it("distinguishes missing types, incompatible roles and custom characters", () => {
  expect(povProblem(legacy)).toContain("尚未填写");
  expect(povProblem(person)).toBeUndefined();
  expect(povProblem()).toContain("失效");
  for (const base of ["general", "group", "place"] as const)
    expect(povProblem({ ...person, setting: { ...person.setting!, custom: "", base } })).toBeTruthy();
});
it.each([1, 12])("preserves an old POV in the picker with %i settings", async count => {
  const save = vi.fn();
  render(<SceneForm initial={scene} docs={[legacy, ...Array.from({ length: count - 1 }, (_, i) =>
    ({ ...person, id: String(i), title: "人物" + i }))]} close={vi.fn()} save={save} />);
  expect(screen.getByText(/尚未填写人物资料/)).toBeTruthy();
  fireEvent.click(screen.getByText("保存场景"));
  expect(save.mock.calls[0][0].pov).toBe("p");
});
it("uses the telling phase, distinguishes clues and ended records, and ignores unrelated warnings", () => {
  expect(labels(board, "tell", "before").label).toBe("无知情记录");
  expect(labels(board, "tell").evidence?.event?.id).toBe("tell");
  expect(labels(board, "find").label).toBe("无知情记录");
  const after = (...changes: Change[]) => ({ ...board, events: [find, tell, { ...meet, changes }] });
  expect(labels(after({ ...knowledge, value: "线索" }), "meet").label).toBe("仅有线索");
  expect(labels(after({ ...knowledge, ended: true, value: "" }), "meet").label).toBe("记录已结束");
  expect(labels(after({ ...knowledge, id: "x", subject: "other", previous: "线索" }), "meet").label).toBe("已知情");
  expect(labels(after({ ...knowledge, value: "线索", previous: "未知" }), "meet").reason).toBe("原状态已改变");
});
it("reports an ambiguous knowledge change without promoting it to a known fact", () => {
  const b = { ...board, events: [find, tell, {
    ...meet, relations: [{ target: "tell", kind: "same" as const }], changes: [{ ...knowledge, value: "线索" }],
  }] };
  expect(labels(b, "meet").reason).toBe("依据冲突");
});
it("maps a unique excerpt through flags, nested paragraphs and Unicode", () => {
  const q = "口供😀线索\n下一段";
  const d = body([{ type: "blockquote", attrs: { sceneBoundary: scene }, content: [
    para([text("口供😀"), { type: "flagToken", attrs: { title: "线索", targetId: "f" } }]),
    para([text("下一段")]),
  ] }]);
  const b = { ...board, events: [{ ...find, sources: [{ ...find.sources[0], excerpt: q }] }] };
  expect(sceneDetails(d, chapterScenes(d)[0], b).events[0].via).toBe("回忆");
  expect(recallSpans(open(d).state.doc, "d", b)).toHaveLength(1);
});
it.each([["image", "[图片]"], ["horizontalRule", ""]])("maps real %s blocks to the correct scene across empty paragraphs", (type, token) => {
  const block = { type, attrs: type === "image" ? { src: "x" } : {} };
  const d = body([para([text("甲")], scene), block, para([text("乙")]),
    para([text("甲")], { ...scene, id: "second" }), para([]), block, para([text("乙")])]);
  const q = "甲\n" + token + "\n乙";
  const b = { ...board, events: [{ ...find, sources: [{ ...find.sources[0], excerpt: q }] }] };
  const live = open(d).state.doc;
  live.check();
  expect(recallSpans(live, "d", b)).toMatchObject([{ from: 1, to: 6 }]);
  expect(selectionSource(live, 1, 6)).toBe(q);
  expect(selectionSource(live, 8, 15)).toBe("甲\n\n" + token + "\n乙");
  expect(textMap(live).text).toBe(q + "\n甲\n\n" + token + "\n乙");
});
it("does not match duplicate or obsolete sources, mentions, or an entire chapter", () => {
  const duplicate = body([para([text(excerpt)], scene), para([text(excerpt)])]);
  expect(recallSpans(open(duplicate).state.doc, "d", board)).toEqual([]);
  const source = find.sources[0];
  const sources = [{ ...source, state: "stale" as const }, { ...source, role: "mention" as const }, { ...source, excerpt: "" }];
  editor.commands.setContent(JSON.parse(doc.content));
  expect(recallSpans(editor.state.doc, "d", { ...board, events: [{ ...find, sources }] })).toEqual([]);
});
it("keeps image endpoints inside the source, without selecting text from adjacent scenes", () => {
  const image = { type: "image", attrs: { src: "x" } };
  const d = body([para([text("甲")], scene), image, para([text("乙")], { ...scene, id: "second" })]);
  const live = open(d).state.doc;
  live.check();
  expect(recallSelection(live, { from: 3, to: 4 })).toMatchObject({ from: 3, to: 4, node: live.child(1) });
  expect(recallSelection(live, { from: 1, to: 4 })).toMatchObject({ from: 1, to: 2 });
  const span = { from: 3, to: 6 };
  expect(recallSelection(live, span)).toMatchObject({ from: 3, to: 4 });
  expect(selectionProblem(editor, span)).toContain("场景边界");
});
it("requests a point when a selection crosses time, scene or local route boundaries", () => {
  const d = body([para([text("甲"), anchor("tell"), text("乙")], scene),
    para([text("丙"), { ...text("丁"), marks: [{ type: "storyRoute", attrs: { routeId: "a" } }] },
      text("戊")], { ...scene, id: "s2" })]);
  open(d);
  for (const [from, to, problem] of [[1, 4, "时间"], [3, 7, "场景"], [6, 9, "路线"]] as const) {
    editor.commands.setTextSelection({ from, to });
    expect(selectionProblem(editor)).toContain(problem);
  }
});
it("keeps pending conditions separate from a route that skips the passage", () => {
  const scope = { kind: "event" as const, id: "tell" };
  expect(routeProblem(scope, { ...board, uncertainEvents: ["tell"] })).toContain("未定");
  expect(routeProblem(scope, { ...board, excludedEvents: ["tell"] })).toContain("不经过");
  expect(routeProblem({ kind: "node", id: "choice", optionId: "a" },
    { ...board, projectedNodes: { status: { choice: "reached" }, choices: { choice: "b" } } })).toContain("不在");
});

const request = { documentId: "d", projectId: "project", eventId: find.id, excerpt, revision: "2" };
function panel(d: ProjectDocument, b: Board, actor = person, recall?: typeof request) {
  open(d);
  const chapters = storyTime([d], b);
  const routes = new Map([["a", b.events], ["b", [find, meet]]].map(([id, events]) => {
    const projected = { ...b, events, projectedRoute: id } as Board;
    return [id, { board: projected, chapters: storyTime([d], projected) }];
  }));
  const story = { editor, board: b, chapters, chapter: chapters.get("d"), chapterForRoute: () => chapters.get("d"),
    routes, loading: () => false, inspectRoute: vi.fn() } as unknown as StoryModel;
  const edit = vi.fn(), ask = vi.fn(), relations = vi.fn(), consumed = vi.fn(), refresh = vi.fn();
  const show = (p: ProjectDocument, board = b, timelineStatus: StoryModel["timelineStatus"] = "ready") =>
    <ScenePanel story={{...story, board, timelineStatus, refresh}} doc={d} docs={[d, p]} preview={false}
    editSetting={edit} relations={relations} open={vi.fn()} event={vi.fn()} review={vi.fn()} ask={ask} threads={[]}
    link={vi.fn()} recall={consumed.mock.calls.length ? undefined : recall} consumed={consumed} />;
  const view = render(show(actor, b, recall && recall.revision !== b.revision ? "loading" : "ready"));
  if (!recall) fireEvent.click(screen.getByText(chapterScenes(d).length ? "本场资料" : "核对此处视角"));
  return { edit, ask, relations, consumed, refresh, update: (p: ProjectDocument, board = b,
    status?: StoryModel["timelineStatus"]) => view.rerender(show(p, board, status)) };
}
it("matches an entire recall across blank lines when Ctrl+A includes the outer blocks", () => {
  const local = (s: string) => ({ ...text(s), marks: [{ type: "storyRoute", attrs: { routeId: "a" } }] });
  const d = body([para([local("旅人点头。")], { ...scene, storyScope: { kind: "routes", ids: ["b"] } }),
    para([]), para([local("她留了下来。")]), para([])]);
  const routes = [{ id: "a", name: "留宿", choices: {} }, { id: "b", name: "赶路", choices: {} }];
  const source = { ...find.sources[0], excerpt: "旅人点头。\n\n她留了下来。" };
  panel(d, { ...board, branches: { ...branches.emptyStory, routes },
    events: [{ ...find, sources: [source] }, tell, meet] });
  act(() => { editor.commands.selectAll(); });
  expect(editor.state.selection.from).toBe(0);
  expect(screen.getByText("核对本场锚点")).toBeTruthy();
  expect(document.querySelector(".sc-pov .sc-lane > strong")?.textContent).toBe("留宿");
  expect(screen.queryByText(/选区跨过回忆范围|选区含不同路线/)).toBeNull();
});
it.each([
  ["场景边界", para([], { ...scene, id: "s2" })],
  ["时间锚点", para([anchor("meet")])],
] as const)("checks a %s between blank paragraphs even on Ctrl+A", (problem, marker) => {
  open(body([para([text("甲")], scene), para([]), marker, para([]), para([text("乙")])]));
  editor.commands.selectAll();
  expect(selectionProblem(editor)).toContain(problem);
});
it.each(["image", "horizontalRule"])("blocks an A–B–A recall with a route-specific %s", type => {
  const scope = (id: string) => ({ kind: "routes" as const, ids: [id] });
  const block = { type, attrs: { src: "x", storyScope: scope("b") } };
  const d = body([para([anchor("meet"), text("甲")], { ...scene, storyScope: scope("a") }),
    block, para([text("乙")])]);
  const quote = "甲\n" + (type === "image" ? "[图片]" : "") + "\n乙";
  const routes = ["a", "b"].map(id => ({ id, name: id, choices: {} }));
  const b = { ...board, revision: request.revision, branches: { ...branches.emptyStory, routes },
    events: [{ ...find, sources: [{ ...find.sources[0], excerpt: quote }] }, tell, meet] };
  panel(d, b, person, { ...request, excerpt: quote });
  editor.state.doc.check();
  expect(screen.getByText(/选区含不同路线/)).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
  act(() => { editor.commands.setTextSelection(2); });
  expect(screen.getByText("已知情")).toBeTruthy();
});
it("allows images and rules sharing the surrounding scene and route", () => {
  const storyScope = { kind: "routes" as const, ids: ["a"] };
  const d = body([para([text("甲")], { ...scene, storyScope }),
    { type: "image", attrs: { src: "x", storyScope } }, { type: "horizontalRule" }, para([text("乙")])]);
  const live = open(d).state.doc;
  live.check();
  expect(selectionProblem(editor, { from: 1, to: live.content.size - 1 })).toBeUndefined();
});
it("checks the final image's scene even when text selection ends before the image", () => {
  const quote = "甲\n[图片]";
  const d = body([para([anchor("meet"), text("甲")], scene),
    { type: "image", attrs: { src: "x", sceneBoundary: { ...scene, id: "second" } } }]);
  panel(d, { ...board, revision: request.revision,
    events: [{ ...find, sources: [{ ...find.sources[0], excerpt: quote }] }, tell, meet] },
    person, { ...request, excerpt: quote });
  editor.state.doc.check();
  expect(editor.state.selection.to).toBe(3);
  expect(screen.getByText(/选区跨过场景边界/)).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
});
const follows = { ...scene, storyScope: { kind: "event" as const, id: "find" } };
const following = body([para([anchor("find"), text("前文")]), para([anchor("meet"), text(excerpt)], follows)]);
it("uses the telling anchor in a linear scene following an event without requiring a route", () => {
  panel(following, { ...board, revision: request.revision }, person, request);
  expect(screen.queryByText(/保存适用的路线/)).toBeNull();
  expect(screen.getByText(/讲述时点 · 第 3 天/)).toBeTruthy();
  expect(screen.getByText("已知情")).toBeTruthy();
  expect(screen.getByText(/依据 · 转述/)).toBeTruthy();
});
it("keeps a missing event out of linear POV checks", () => {
  const d = body([para([anchor("meet"), text(excerpt)], {
    ...scene, storyScope: { kind: "event", id: "removed" },
  })]);
  panel(d, board);
  expect(screen.getByText("所跟随的事件已失效")).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
});
it("still requires a named route when following events in branching stories", () => {
  const routes = ["a", "b"].map(id => ({ id, name: id, choices: {} }));
  const nodes = [{ id: "join", groupId: "g", kind: "merge" as const, title: "汇合" }];
  panel(following, { ...board, revision: request.revision,
    branches: { ...branches.emptyStory, nodes, routes } }, person, request);
  expect(screen.getByText("请先选择一条路线核对。")).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
  fireEvent.change(screen.getByLabelText("核对剧情路线"), { target: { value: "a" } });
  expect(screen.getByText("已知情")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("核对剧情路线"), { target: { value: "b" } });
  expect(screen.getByText("无知情记录")).toBeTruthy();
});
it("waits for the timeline save revision before consuming a recall request", () => {
  const old = { ...board, events: [tell, meet] };
  const { consumed, update } = panel(doc, old, person, request);
  expect(consumed).not.toHaveBeenCalled();
  expect(screen.getByText(/正在同步回忆来源/)).toBeTruthy();
  expect(screen.queryByText(/请重新关联原文/)).toBeNull();
  update(person, { ...board, revision: "2" });
  expect(consumed).toHaveBeenCalledOnce();
  expect(screen.getByText("已知情")).toBeTruthy();
  expect(editor.state.selection.from).toBe(2);
  expect(screen.queryByText(/请重新关联原文/)).toBeNull();
});
it("retries a failed refresh and never treats a mismatched version as an invalid quote", () => {
  const { consumed, update, refresh } = panel(doc, board, person, request);
  update(person, board, "failed");
  fireEvent.click(screen.getByText("重新读取"));
  expect(refresh).toHaveBeenCalledOnce();
  update(person, { ...board, revision: "3" });
  expect(screen.getByText(/时间线版本已变化/)).toBeTruthy();
  expect(screen.queryByText(/请重新关联原文/)).toBeNull();
  expect(consumed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("取消核对"));
  expect(consumed).toHaveBeenCalledOnce();
});
it("asks to locate again only if the matching revision really lost the requested source", () => {
  panel(doc, { ...board, revision: request.revision, events: [tell, meet] }, person, request);
  expect(screen.getByText(/请重新关联原文/)).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
});
it("separates a clicked source, cursor recalls and all scene anchors", () => {
  const b = { ...board, revision: "2", events: [find, { ...tell, sources: find.sources }, meet],
    world: { ...board.world!, secrets: [board.world!.secrets[0],
      { ...board.world!.secrets[0], id: "two", title: "旁证", eventIds: ["tell"] },
      { ...board.world!.secrets[0], id: "three", title: "另案", eventIds: ["meet"] }] } };
  panel(doc, b, person, request);
  const info = () => document.querySelector(".sc-pov")!.textContent!;
  expect(info()).toContain("来信");
  expect(info()).not.toMatch(/旁证|另案/);
  act(() => { editor.commands.setTextSelection(3); });
  expect(info()).toContain("旁证");
  expect(info()).not.toContain("另案");
  fireEvent.click(screen.getByText("核对本场锚点"));
  expect(info()).toContain("另案");
  expect(info()).not.toMatch(/旁证|来信/);
  fireEvent.click(screen.getByText("返回回忆核对"));
  expect(info()).toContain("旁证");
  expect(info()).not.toContain("另案");
});
it("requires one explicit moment before opening history with multiple active clocks", () => {
  const other = { id: "other", name: "第二条", mode: "day" as const };
  const d = body([para([anchor("meet"), { type: "timeAnchor", attrs: {
    stamp: { id: "x", timelineId: other.id, name: other.name, mode: other.mode, value: "2" },
  } }, text(excerpt)], scene)]);
  const { relations } = panel(d, { ...board, clocks: [...board.clocks, other] });
  act(() => { editor.commands.setTextSelection(3); });
  expect(screen.queryByText(/查看关系与知情记录/)).toBeNull();
  expect(screen.getByText(/请临时选择一个明确时点/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("临时核对时点"), { target: { value: JSON.stringify(["tell","line"]) } });
  fireEvent.change(screen.getByLabelText("临时核对阶段"), { target: { value: "before" } });
  fireEvent.click(screen.getByText(/查看关系与知情记录/));
  expect(relations).toHaveBeenCalledWith("p", "", expect.objectContaining({ eventId: "tell", phase: "before" }));
});
it("passes a manually dated anchor to history and blocks an undated jump", () => {
  const stamp = { id: "day", mode: "day", timelineId: "line", name: "天数", value: "2", detail: "09:30" };
  const d = body([para([text("开场"), { type: "timeAnchor", attrs: { stamp } }, text(excerpt)], scene)]);
  const { relations } = panel(d, board);
  const link = () => screen.queryByText(/查看关系与知情记录/) as HTMLButtonElement | null;
  link()?.click();
  expect(relations).not.toHaveBeenCalled();
  act(() => { editor.commands.setTextSelection(4); });
  fireEvent.click(link()!);
  expect(relations).toHaveBeenCalledWith("p", "", expect.objectContaining(stamp));
});
it("checks unscened prose with a temporary person and reuses the clock until an anchor changes", () => {
  const d = body([para([anchor("meet"), text(excerpt), anchor("find"), text("那天")])]);
  const compute = vi.spyOn(relations, "snapshot");
  panel(d, board);
  const move = (pos: number) => act(() => { editor.commands.setTextSelection(pos); });
  const before = editor.getJSON();
  move(2);
  expect(screen.getByText(/所述事件 · 发现/)).toBeTruthy();
  expect(screen.queryByText("已知情")).toBeNull();
  fireEvent.change(screen.getByLabelText("临时核对人物"), { target: { value: person.id } });
  expect(screen.getByText("已知情")).toBeTruthy();
  move(3);
  expect(compute).toHaveBeenCalledTimes(1);
  move(3 + excerpt.length);
  expect(compute).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("已知情")).toBeNull();
  expect(editor.getJSON()).toEqual(before);
});
it("discards late route results after switching A to B to A and revising the disclosure", async () => {
  const routes = ["a", "b"].map(id => ({ id, name: id, choices: {} }));
  const base: Board = { ...board, branches: { ...branches.emptyStory, routes } };
  const changed: Board = { ...base, revision: "2", events: [find, { ...tell, changes: [] }, meet] };
  const view = (b: Board): branches.Projection => ({
    board: b, run: { choices: {}, status: {}, order: [], events: {}, unanswered: 0, reasons: {} },
  });
  let release!: (v: branches.Projection) => void;
  const slow = new Promise<branches.Projection>(resolve => { release = resolve; });
  let current = base;
  vi.spyOn(branches, "previewRoute").mockImplementation(async (_, id) =>
    id === "a" && current === base ? slow : view(current));
  const docs = [doc];
  const { result, rerender } = renderHook((b: Board) => useBodyRoutes("project", b, docs, doc.id),
    { initialProps: base });
  const pick = (id: string) => act(() => result.current.inspectRoute(id));
  pick("a");
  expect(result.current.loading("a")).toBe(true);
  pick("b");
  await waitFor(() => expect(result.current.routes.has("b")).toBe(true));
  current = changed;
  rerender(changed);
  pick("a");
  expect(result.current.routes.has("b")).toBe(false);
  await waitFor(() => expect(result.current.routes.get("a")?.board.revision).toBe("2"));
  await act(async () => release(view(base)));
  expect(labels(result.current.routes.get("a")!.board, "meet").label).toBe("无知情记录");
});
it("resumes in place after completing a legacy profile and guards review generation", () => {
  const { edit, ask, update } = panel(doc, board, legacy);
  const before = editor.getJSON();
  const request = screen.getByText(/请求本场视角审阅/) as HTMLButtonElement;
  expect(request.disabled).toBe(true);
  fireEvent.click(screen.getByText("查看设定 ↗"));
  expect(edit).toHaveBeenCalledWith(legacy);
  update(person);
  expect(request.disabled).toBe(false);
  fireEvent.click(request);
  expect(ask).toHaveBeenCalledWith("s");
  expect(editor.getJSON()).toEqual(before);
});
it("locates a recalled event, keeps route histories separate at a shared clock and resets trial changes", () => {
  const d = body([para([anchor("meet"), text(excerpt)], { ...scene, storyScope: { kind: "routes", ids: ["a","b"] } })]);
  const b = { ...board, branches: { groups: [], links: [], nodes: [], overrides: [],
    routes: [{ id: "a", name: "甲线", choices: {} }, { id: "b", name: "乙线", choices: {} }] } };
  panel(d, b);
  const before = editor.getJSON();
  fireEvent.click(screen.getByText("全文资料"));
  editor.commands.setTextSelection({ from: 2, to: 2 + excerpt.length });
  fireEvent.click(screen.getByText("本场资料"));
  const lane = (name: string) => within(screen.getByText(name, {selector:"strong"}).parentElement!);
  expect(lane("甲线").getByText("已知情")).toBeTruthy();
  expect(lane("乙线").getByText("无知情记录")).toBeTruthy();
  expect(lane("甲线").getByText(/依据 · 转述/)).toBeTruthy();
  expect(screen.getByText(/所述事件 · 发现/)).toBeTruthy();
  expect(screen.queryByText(/不可自动复制/)).toBeNull();
  fireEvent.change(screen.getByLabelText("核对剧情路线"), { target: { value: "a" } });
  fireEvent.change(screen.getByLabelText("核对剧情路线"), { target: { value: "b" } });
  expect(screen.queryByText("已知情")).toBeNull();
  fireEvent.change(screen.getByLabelText("核对剧情路线"), { target: { value: "a" } });
  expect(lane("甲线").getByText("已知情")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("临时核对时点"), { target: { value: JSON.stringify(["tell","line"]) } });
  fireEvent.change(screen.getByLabelText("临时核对阶段"), { target: { value: "before" } });
  expect(lane("甲线").getByText("无知情记录")).toBeTruthy();
  fireEvent.click(screen.getByText("恢复原视角与时点"));
  expect(lane("甲线").getByText("已知情")).toBeTruthy();
  expect(lane("乙线").getByText("无知情记录")).toBeTruthy();
  expect(editor.getJSON()).toEqual(before);
});
