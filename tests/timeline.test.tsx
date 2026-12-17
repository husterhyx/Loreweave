// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { storyTime } from "../src/lib/storyTime";
import Timeline from "../src/components/Timeline";
import {
  blank,
  cleanFilter,
  eventInput,
  openTimelineSession,
  timelineApi,
  timelineRows,
  trackGroups,
  type Board,
  type TimelineRequest,
  type StoryEvent,
} from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

const docs = [
  { id: "a", kind: "body", title: "告别", revision: "r1" },
  { id: "b", kind: "body", title: "重访", revision: "r2" },
  { id: "p", kind: "setting", title: "阿棠" },
] as ProjectDocument[];
const event: StoryEvent = {
  ...blank("main"),
  id: "x",
  title: "阿棠离开",
  start: "60",
  revision: "v1",
  people: ["阿棠", "小禾"],
  progress: "written",
  sources: [
    { documentId: "b", sourceRevision: "r2", excerpt: "小禾回忆", role: "recall", state: "stale" },
    {
      documentId: "a",
      sourceRevision: "r1",
      excerpt: "她挥挥手",
      role: "primary",
      state: "current",
      position: 5,
    },
  ],
};
const board: Board = {
  clocks: [{ id: "main", name: "旅店", mode: "day" }],
  events: [event],
  views: [],
  revision: "v",
  selected: "",
  pending: [],
  direct: false,
};
const locate = vi.fn(),
  close = vi.fn(),
  saved = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  vi.spyOn(timelineApi, "save").mockResolvedValue({ ...board, selected: "x" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function show(request: TimelineRequest = {}, documents = docs, activeId: string | null = "a") {
  render(
    <Timeline
      projectId="p"
      projectName="旅店样例"
      activeId={activeId}
      docs={documents}
      request={request}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
}
it("keeps a single story event and orders occurrences by reading position", () => {
  const rows = (mode: string) => timelineRows([event], cleanFilter, mode, docs, new Set());
  expect(rows("story")).toHaveLength(1);
  expect(rows("narrative").map((x) => x.source?.role)).toEqual(["primary", "recall"]);
  expect(timelineRows([event], { ...cleanFilter, documentId: "p" }, "story", docs, new Set())).toHaveLength(
    1,
  );
  expect(timelineRows([event], { ...cleanFilter, range: "stale" }, "story", docs, new Set())).toHaveLength(1);
  const input = eventInput(event);
  expect(input.sources[1]).not.toHaveProperty("position");
  expect(input.sources[1]).not.toHaveProperty("state");
  expect(input.expectedRevision).toBe("v1");
});
it("folds hierarchy independently of time, keeps filtered descendants, groups same-day appearances", () => {
  const child = { ...event, id: "y", parentId: "x", importance: "detail" as const };
  const items = [child, event];
  expect(timelineRows(items, cleanFilter, "tree", docs, new Set(["x"])).map((r) => r.event.id)).toEqual([
    "x",
  ]);
  expect(
    timelineRows(items, { ...cleanFilter, importance: "detail" }, "tree", docs, new Set(["x"]))[0].depth,
  ).toBe(0);
  expect(trackGroups(items, board.clocks[0])).toHaveLength(1);
  expect(trackGroups(items, { ...board.clocks[0], mode: "free" })).toHaveLength(2);
});
it("offers navigation for the exact source only and avoids focusing ambiguous text", async () => {
  show();
  fireEvent.click(await screen.findByText("叙述顺序"));
  expect(screen.getAllByText("阿棠离开")).toHaveLength(2);
  fireEvent.click(screen.getByText("她挥挥手"));
  fireEvent.click(screen.getByText(/主要来源 · 告别/));
  expect(locate).toHaveBeenCalledWith("a", "她挥挥手");
  fireEvent.click(screen.getByText(/回忆 · 重访/));
  expect(locate).toHaveBeenCalledWith("b", undefined);
});
it("saves a title alone and protects an unfinished draft when closing", async () => {
  show();
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "故乡" } });
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("继续编辑"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith(
    "p",
    "v",
    expect.objectContaining({ type: "save", event: expect.objectContaining({ title: "故乡", sources: [] }) }),
  );
});
it("copies a document request only from a new event without saving the draft", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  show();
  fireEvent.click(await screen.findByText("管理"));
  expect(screen.queryByText(/事件提取请求/)).toBeNull();
  fireEvent.click(screen.getByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "草稿" } });
  fireEvent.click(screen.getByText("复制本文事件提取请求"));
  await screen.findByText(/已复制，请发送/);
  expect(writeText.mock.calls[0][0]).toContain("项目 p 的文档 a《告别》");
  expect(writeText.mock.calls[0][0]).toContain("propose_events");
  expect(screen.getByDisplayValue("草稿")).toBeTruthy();
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("offers manual copy for recent chapters without a current document or clipboard access", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(Error("denied")) } });
  show({}, docs, null);
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.click(screen.getByText("复制事件提取请求"));
  const text = await screen.findByLabelText<HTMLTextAreaElement>("事件提取请求");
  expect(text.readOnly).toBe(true);
  expect(text.value).toContain("项目 p 的近期正文");
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("attaches a selection to an existing event and preserves the draft on conflict", async () => {
  vi.mocked(timelineApi.save).mockRejectedValueOnce(Error("VERSION_CONFLICT"));
  show({ selection: "雨停了" });
  fireEvent.change(await screen.findByLabelText(/将选区加入/), { target: { value: "x" } });
  expect(screen.queryByText(/事件提取请求/)).toBeNull();
  fireEvent.click(screen.getByText("保存事件"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe(event.title);
  const action = vi.mocked(timelineApi.save).mock.calls[0][2] as { event: StoryEvent };
  expect(action.event.sources.at(-1)).toMatchObject({
    role: "mention",
    sourceRevision: "r1",
    excerpt: "雨停了",
  });
});
it("displays the same event across two character tracks without duplicate records", async () => {
  show();
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getAllByText("阿棠离开")).toHaveLength(1);
  expect(screen.queryByText("全部事件")).toBeNull();
  expect(screen.getByRole("button", { name: "阿棠参与《阿棠离开》" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "小禾参与《阿棠离开》" }));
  expect(screen.getByText("事件详情")).toBeTruthy();
});
it("keeps suggestions out of the story until confirmed", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    pending: [{ id: "proposal", base: "v1", event: { ...event, title: "归来" } }],
  });
  show();
  fireEvent.click(await screen.findByText(/待确认 1/));
  fireEvent.click(screen.getByText("确认事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "accept", id: "proposal" });
});

it("refresh keeps an obsolete draft and allows turning it into a new event", async () => {
  show({ eventId: "x" });
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "我的版本" } });
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    revision: "v2",
    events: [{ ...event, revision: "v2", title: "新版" }],
  });
  fireEvent.click(screen.getByTitle("刷新"));
  fireEvent.click(await screen.findByText("转为新事件草稿"));
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe("我的版本（副本）");
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).not.toHaveProperty("eventId");
});
it("opens a linked event beyond the first 100 records", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: Array.from({ length: 121 }, (_, i) => ({ ...event, id: String(i), title: "事件" + i })),
  });
  show({ eventId: "120" });
  await waitFor(() => expect(screen.getAllByText("事件120")).toHaveLength(2), { timeout: 3500 });
});
it("saves a named view without editing any event", async () => {
  show();
  fireEvent.click(await screen.findByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "小禾" } });
  fireEvent.click(screen.getByText("保存视图"));
  fireEvent.change(screen.getByLabelText("视图名称"), { target: { value: "小禾的经历" } });
  fireEvent.click(screen.getByText("保存当前筛选"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", {
    type: "view",
    name: "小禾的经历",
    filters: { ...cleanFilter, person: "小禾" },
  });
});

it("stores IDs rather than query strings when searching long filter lists", async () => {
  const settings = Array.from({ length: 55 }, (_, i) => ({
    id: "d" + i,
    title: "引航员" + i,
    kind: "setting",
    setting: {
      base: "character",
      custom: "",
      summary: "",
      aliases: [{ name: "船长" + i, auto: false }],
      attributes: [],
    },
  })) as ProjectDocument[];
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: settings.map((d, i) => ({
      ...event,
      id: "e" + i,
      people: [d.title],
      participantIds: [d.id],
      tags: ["支线" + i],
      documentIds: [d.id],
    })),
  });
  show({}, settings);
  fireEvent.click(await screen.findByText("筛选"));
  for (const [label, query] of [
    ["全部参与者", "船长54"],
    ["全部文档", "引航员54"],
    ["全部标签", "支线54"],
  ]) {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: query } });
    fireEvent.keyDown(field, { key: "Enter" });
  }
  expect(screen.getByText("1 个事件")).toBeTruthy();
  fireEvent.click(screen.getByText("保存视图"));
  fireEvent.change(screen.getByLabelText("视图名称"), { target: { value: "引航员视角" } });
  fireEvent.click(screen.getByText("保存当前筛选"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].filters).toEqual({
    ...cleanFilter,
    person: "id:d54",
    documentId: "d54",
    tag: "支线54",
  });
});

it("keeps a shared day header and opens even unassigned events", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: [event, { ...event, id: "no-actor", title: "大雨", people: [] }],
  });
  show();
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getByText("第 60 天").getAttribute("colspan")).toBe("2");
  expect(screen.getAllByText("大雨")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "未标注参与者 · 大雨" }));
  expect(screen.getByText("事件详情")).toBeTruthy();
});
it("keeps decision controls outside the long scrolling detail, with separate alternatives for one event", async () => {
  const proposal = (id: string) => ({
    id,
    base: "v1",
    event: { ...event, description: id.repeat(500), title: id },
  });
  const pending = [proposal("第一案"), proposal("第二案"), proposal("第三案")];
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, pending });
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...board, pending: [pending[0], pending[2]] });
  show();
  fireEvent.click(await screen.findByText(/待确认 3/));
  fireEvent.click(screen.getByText("第二案"));
  expect(screen.getByText("拒绝").closest("fieldset")).toBeNull();
  expect(screen.getByText("确认事件").closest("fieldset")).toBeNull();
  expect(screen.getByText("确认事件").closest(".tl-decisions")).toBeTruthy();
  fireEvent.click(screen.getByText("拒绝"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "reject", id: "第二案" });
  expect(screen.getByRole("heading", { name: "第三案" })).toBeTruthy();
});

const withNewClock: Board = {
  ...board,
  revision: "v2",
  selected: "past",
  clocks: [...board.clocks, { id: "past", name: "旧港", mode: "free" }],
};
const changeClock = (name: string) =>
  fireEvent.change(screen.getByLabelText("时间线名称"), { target: { value: name } });

it("creates from the toolbar and starts the first event on the new line without previous filters", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "阿棠" },
  });
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  expect(document.activeElement).toBe(screen.getByLabelText("时间线名称"));
  changeClock(" 旅店 ");
  expect(screen.getByRole("alert").textContent).toContain("同名");
  fireEvent.click(screen.getByText("创建时间线"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  changeClock(" 旧港 ");
  fireEvent.click(screen.getByText("创建时间线"));
  expect(await screen.findByText("「旧港」还没有事件")).toBeTruthy();
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "clock", name: "旧港", mode: "free" });
  expect((screen.getByLabelText("全部时间线") as HTMLSelectElement).value).toBe("past");
  expect((screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间") as HTMLInputElement).value).toBe(
    "",
  );
  fireEvent.click(screen.getAllByText("新建事件").at(-1)!);
  expect((screen.getByLabelText("所属时间线") as HTMLSelectElement).value).toBe("past");
});

it("keeps a pending rename independent of create, including cancel and a second save", async () => {
  vi.mocked(timelineApi.save)
    .mockResolvedValueOnce(withNewClock)
    .mockResolvedValueOnce({
      ...withNewClock,
      clocks: [{ ...board.clocks[0], name: "老旅店" }, withNewClock.clocks[1]],
      selected: "",
    });
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  changeClock("老旅店");
  const create = screen.getByRole("button", { name: "新建时间线" });
  fireEvent.click(create);
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("时间表达") as HTMLSelectElement).value).toBe("free");
  fireEvent.click(screen.getByText("取消"));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("老旅店");
  fireEvent.click(create);
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  await screen.findByText("保存修改");
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("老旅店");
  fireEvent.click(screen.getByText("保存修改"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls).toEqual([
    ["p", "v", { type: "clock", name: "旧港", mode: "free" }],
    ["p", "v2", { type: "clock", id: "main", name: "老旅店", mode: "day" }],
  ]);
  expect(screen.getByRole("button", { name: "编辑时间线「老旅店」" })).toBeTruthy();
});

it("returns to the event draft and selects the newly created line without saving the event", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show({ selection: "原文摘录" });
  fireEvent.change(await screen.findByLabelText("事件名称"), { target: { value: "旧港重逢" } });
  fireEvent.change(screen.getByLabelText("人物"), { target: { value: "小满、阿棠" } });
  fireEvent.click(screen.getAllByRole("button", { name: "新建时间线" }).at(-1)!);
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建并选用"));
  await waitFor(() => expect((screen.getByLabelText("所属时间线") as HTMLSelectElement).value).toBe("past"));
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe("旧港重逢");
  expect(timelineApi.save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls[1][2].event).toMatchObject({
    title: "旧港重逢",
    timelineId: "past",
    people: ["小满", "阿棠"],
    sources: [{ excerpt: "原文摘录" }],
  });
});

it("protects the timeline form on conflict, refresh and Escape", async () => {
  vi.mocked(timelineApi.save).mockRejectedValueOnce(Error("VERSION_CONFLICT"));
  show();
  fireEvent.click(await screen.findByText("新建时间线"));
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
  fireEvent.click(screen.getByTitle("刷新"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  const dialog = screen.getByRole("dialog");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(screen.getByText("继续编辑"));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("旧港");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(screen.getByText("放弃修改"));
  expect(screen.queryByLabelText("时间线名称")).toBeNull();
  expect(close).not.toHaveBeenCalled();
});

it("opens the new line when switching directly from an unchanged editor", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  await screen.findByText("「旧港」还没有事件");
  expect(vi.mocked(timelineApi.save).mock.calls[0][2]).not.toHaveProperty("id");
  expect(screen.queryByRole("form", { name: "编辑时间线" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("");
});

it("prevents overwriting a timeline changed during refresh and returns to management", async () => {
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  changeClock("原稿");
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    revision: "v2",
    clocks: [{ ...board.clocks[0], name: "他处改名" }],
  });
  fireEvent.click(screen.getByTitle("刷新"));
  await screen.findByText(/原时间线已更改或删除/);
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("原稿");
  fireEvent.click(screen.getByText("保存修改"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("button", { name: "编辑时间线「他处改名」" })).toBeTruthy();
});

it.each([true, false])(
  "keeps other controls stable and checks immediately while saving direct writes to %s",
  async (enabled) => {
    vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, direct: !enabled });
    let resolve!: (b: Board) => void;
    vi.mocked(timelineApi.save).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    show();
    const manage = await screen.findByText("管理");
    fireEvent.click(manage);
    const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ });
    const edit = screen.getByRole("button", { name: /编辑时间线「旅店」/ });
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(enabled);
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector(".tl-main")?.hasAttribute("inert")).toBe(false);
    expect(manage.matches(":disabled")).toBe(false);
    expect(edit.matches(":disabled")).toBe(false);
    expect(toggle.closest("fieldset")?.disabled).toBe(false);
    fireEvent.click(toggle);
    expect(timelineApi.save).toHaveBeenCalledTimes(1);
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "direct", enabled });
    resolve({ ...board, revision: "v2", direct: enabled });
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(toggle.checked).toBe(enabled);
    expect(screen.getByRole("button", { name: /编辑时间线「旅店」/ })).toBe(edit);
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
  },
);

it("rolls back a failed direct-write change and allows retry", async () => {
  vi.mocked(timelineApi.save)
    .mockRejectedValueOnce(Error("版本冲突"))
    .mockResolvedValueOnce({ ...board, direct: true });
  show();
  fireEvent.click(await screen.findByText("管理"));
  const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ });
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  await screen.findByText(/版本冲突/);
  expect(toggle.checked).toBe(false);
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(toggle.checked).toBe(true);
});

function showWithResume() {
  let session = openTimelineSession(null, "p");
  const view = (items = docs) => (
    <Timeline
      key={session.key}
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={items}
      request={session.request}
      paused={session.paused}
      close={() => {
        session = { ...session, paused: true };
        rerender(view(items));
      }}
      onSaved={saved}
      ready={() => true}
      locate={locate}
    />
  );
  const { rerender } = render(view());
  return (items = docs, request?: TimelineRequest) => {
    session = openTimelineSession(session, "p", request);
    rerender(view(items));
  };
}

it("returns to the same occurrence, filters and both scroll positions without reloading", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.click(screen.getByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "小禾" } });
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "离开" },
  });
  fireEvent.click(screen.getByText("她挥挥手"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  const list = dialog.querySelector<HTMLElement>(".tl-scroll")!;
  const pane = dialog.querySelector<HTMLElement>(".tl-panel")!;
  list.scrollTop = 237;
  pane.scrollTop = 470;
  fireEvent.click(screen.getByText(/主要来源 · 告别/));
  expect(dialog.open).toBe(false);
  expect(locate).toHaveBeenCalledWith("a", "她挥挥手");
  list.scrollTop = pane.scrollTop = 0;
  resume([...docs]);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector(".tl-source.is-current")?.textContent).toContain("她挥挥手");
  expect(screen.getByText("叙述顺序").getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByLabelText("全部参与者") as HTMLSelectElement).value).toBe("小禾");
  expect(screen.getByDisplayValue("离开")).toBeTruthy();
  expect(list.scrollTop).toBe(237);
  expect(pane.scrollTop).toBe(470);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("resumes a related document jump with horizontal track scroll and gives explicit targets priority", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [{ ...event, documentIds: ["p"] }] });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("参与者对照"));
  const cell = screen.getByRole("button", { name: "小禾参与《阿棠离开》" });
  fireEvent.click(cell);
  const table = document.querySelector<HTMLElement>(".tl-table")!;
  table.scrollLeft = 432;
  fireEvent.click(screen.getByRole("button", { name: "阿棠" }));
  expect(locate).toHaveBeenCalledWith("p", undefined);
  table.scrollLeft = 0;
  resume();
  expect(table.scrollLeft).toBe(432);
  expect(cell.getAttribute("aria-pressed")).toBe("true");
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "阿棠" }));
  resume(docs, { documentId: "b" });
  expect(((await screen.findByLabelText("全部文档")) as HTMLSelectElement).value).toBe("b");
  expect(screen.queryByText("事件详情")).toBeNull();
  expect(timelineApi.load).toHaveBeenCalledTimes(2);
});

it("keeps the pending proposal, expanded comparison and nested scroll when the source has changed", async () => {
  const pending = ["提案一", "提案二"].map((title) => ({
    id: title,
    base: "v1",
    event: { ...event, title },
  }));
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, pending });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText(/待确认 2/));
  fireEvent.click(screen.getByText("提案二"));
  const details = screen.getByText("对照当前正式事件").closest("details")!;
  details.open = true;
  const fieldset = details.closest("fieldset")!;
  fieldset.scrollTop = 197;
  fireEvent.click(screen.getAllByText(/主要来源 · 告别/)[0]);
  fieldset.scrollTop = 0;
  resume([{ ...docs[0], revision: "changed" }, ...docs.slice(1)]);
  expect(screen.getByRole("heading", { name: "提案二" })).toBeTruthy();
  expect(details.open).toBe(true);
  expect(fieldset.scrollTop).toBe(197);
  expect(screen.getByText(/文档已有改动/)).toBeTruthy();
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("never resumes an old timeline across projects or over an explicit creation request", () => {
  const current = { ...openTimelineSession(null, "p", { eventId: "x" }), paused: true };
  expect(openTimelineSession(current, "q")).toMatchObject({
    projectId: "q",
    request: {},
    paused: false,
    key: current.key + 1,
  });
  expect(openTimelineSession(current, "p", { selection: "新选区" })).toMatchObject({
    request: { selection: "新选区" },
    key: current.key + 1,
  });
});

it("resumes the most recent reading position after repeated close, Escape and source jumps", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "main" } });
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "阿棠" },
  });
  fireEvent.click(screen.getByText("她挥挥手"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  const list = dialog.querySelector<HTMLElement>(".tl-scroll")!;
  const details = dialog.querySelector<HTMLElement>(".tl-panel")!;
  for (const [i, exit] of ["close", "escape", "link", "close"].entries()) {
    list.scrollTop = 110 * (i + 1);
    details.scrollTop = 47 * (i + 1);
    if (exit === "close") fireEvent.click(screen.getByLabelText("关闭时间线"));
    else if (exit === "escape") fireEvent(dialog, new Event("cancel", { cancelable: true }));
    else fireEvent.click(screen.getByText(/主要来源 · 告别/));
    expect(dialog.open).toBe(false);
    list.scrollTop = details.scrollTop = 0;
    resume();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.getByText("叙述顺序").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByDisplayValue("阿棠")).toBeTruthy();
    expect((screen.getByLabelText("全部时间线") as HTMLSelectElement).value).toBe("main");
    expect(dialog.querySelector(".tl-source.is-current")?.textContent).toContain("她挥挥手");
    expect(list.scrollTop).toBe(110 * (i + 1));
    expect(details.scrollTop).toBe(47 * (i + 1));
  }
  expect(locate).toHaveBeenCalledTimes(1);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("keeps expanded pages and collapsed branches when dismissing a timeline", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: [
      event,
      { ...event, id: "child", parentId: "x", title: "离开前" },
      ...Array.from({ length: 101 }, (_, i) => ({ ...event, id: "row" + i, title: "海边" + i })),
    ],
  });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("事件层级"));
  fireEvent.click(screen.getByTitle("收起子事件"));
  fireEvent.click(screen.getByText(/加载更多/));
  fireEvent.click(screen.getByText("海边100"));
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  resume();
  expect(screen.getByTitle("展开子事件")).toBeTruthy();
  expect(screen.queryByText("离开前")).toBeNull();
  expect(screen.getAllByText("海边100")).toHaveLength(2);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("returns to the selected event without resurrecting an explicitly discarded draft", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("阿棠离开"));
  fireEvent.click(screen.getByText("编辑"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "放弃的草稿" } });
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  fireEvent.click(screen.getByText("放弃并关闭"));
  expect(screen.queryByRole("dialog")).toBeNull();
  resume();
  expect(screen.getByText("事件详情")).toBeTruthy();
  expect(screen.queryByLabelText("事件名称")).toBeNull();
  expect(screen.queryByText("放弃并关闭")).toBeNull();
  expect(timelineApi.save).not.toHaveBeenCalled();
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("allows retry after closing with a loading error", async () => {
  vi.mocked(timelineApi.load).mockRejectedValueOnce(Error("读取失败"));
  const resume = showWithResume();
  await screen.findByText(/读取失败/);
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  resume();
  fireEvent.click(screen.getByText("重新加载"));
  expect(await screen.findByText("阿棠离开")).toBeTruthy();
  expect(timelineApi.load).toHaveBeenCalledTimes(2);
});

it("uses IDs for namesakes, multiple labels, group filters and reverse lookup", async () => {
  const settings = [
    ["p1", "林远", "character"],
    ["p2", "陈山", "character"],
    ["g", "渔民", "group"],
    ["l", "旧灯塔", "place"],
  ].map(([id, title, base]) => ({
    id,
    title,
    kind: "setting",
    setting: { base, custom: "", summary: "简介", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  const first = {
    ...event,
    people: ["父亲", "渔民"],
    participantIds: ["p1", "g"],
    placeId: "l",
    place: "塔下",
  };
  const second = { ...event, id: "y", title: "归港", people: ["老林", "父亲"], participantIds: ["p1", "p2"] };
  const events = [first, second];
  for (const [documentId, n] of [
    ["p1", 2],
    ["p2", 1],
    ["l", 1],
    ["g", 1],
  ] as const) {
    expect(timelineRows(events, { ...cleanFilter, documentId }, "story", settings, new Set())).toHaveLength(
      n,
    );
  }
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events });
  render(
    <Timeline
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={settings}
      request={{}}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getByRole("button", { name: "林远参与《归港》" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "陈山参与《归港》" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "林远参与《阿棠离开》" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("显示范围"), { target: { value: "group" } });
  expect(screen.queryByText("林远")).toBeNull();
  expect(screen.getByRole("button", { name: "渔民参与《阿棠离开》" })).toBeTruthy();
});

it("offers only eligible subtypes and preserves original event wording", async () => {
  const settings = [
    ["c", "林远", "character", "神明"],
    ["g", "渔民", "group", ""],
    ["l", "海岬", "place", ""],
    ["i", "铜铃", "item", ""],
  ].map(([id, title, base, custom]) => ({
    id,
    title,
    kind: "setting",
    setting: { base, custom, summary: "简介", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  render(
    <Timeline
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={settings}
      request={{}}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "约定" } });
  fireEvent.change(screen.getByLabelText("人物"), { target: { value: "父亲" } });
  fireEvent.click(screen.getByLabelText("关联参与者 1"));
  const people = within(screen.getByRole("listbox"));
  expect(people.getAllByRole("option")).toHaveLength(3);
  expect(people.getByText("渔民")).toBeTruthy();
  fireEvent.click(people.getByText("林远"));
  fireEvent.click(screen.getByLabelText("关联地点"));
  const places = within(screen.getByRole("listbox"));
  expect(places.getAllByRole("option")).toHaveLength(2);
  fireEvent.click(places.getByText("海岬"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    people: ["父亲"],
    participantIds: ["c"],
    place: "海岬",
    placeId: "l",
  });
});

it("searches beyond the first page by alias and type, keeps custom names and excludes linked people", async () => {
  const settings = Array.from({ length: 150 }, (_, i) => ({
    id: "s" + i,
    title: "路人" + i,
    kind: "setting",
    setting: { base: "character", custom: "", summary: "", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  settings.push(
    {
      ...settings[0],
      id: "c",
      title: "沈砚",
      setting: { ...settings[0].setting!, custom: "引航员", aliases: [{ name: "老船长", auto: false }] },
    },
    {
      ...settings[0],
      id: "l",
      title: "北堤灯塔",
      setting: { ...settings[0].setting!, base: "place", aliases: [{ name: "旧灯塔", auto: true }] },
    },
  );
  show({}, settings);
  fireEvent.click(await screen.findByText("新建事件"));
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("事件名称", "守夜");
  type("人物", "父亲");
  const person = screen.getByLabelText<HTMLInputElement>("关联参与者 1");
  fireEvent.click(person);
  expect(screen.getByRole("listbox").children.length).toBeLessThan(150);
  type("关联参与者 1", "引航员");
  expect(within(screen.getByRole("listbox")).getByText("沈砚")).toBeTruthy();
  type("关联参与者 1", "船长");
  expect(screen.getByText(/别名 老船长/)).toBeTruthy();
  fireEvent.keyDown(person, { key: "Enter", isComposing: true });
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(person, { key: "Enter" });
  expect(person.value).toContain("沈砚");
  type("关联参与者 1", "未知");
  fireEvent.keyDown(person, { key: "Escape" });
  expect(person.value).toContain("沈砚");
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "添加参与者" }));
  type("关联参与者 2", "船长");
  expect(screen.getByText("没有匹配项")).toBeTruthy();
  fireEvent.blur(screen.getByLabelText("关联参与者 2"));
  type("关联地点", "旧灯塔");
  fireEvent.click(screen.getByText("北堤灯塔"));
  fireEvent.click(screen.getByLabelText("关联地点"));
  fireEvent.click(screen.getByText("仅保留文字"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    people: ["父亲"],
    participantIds: ["c"],
    place: "北堤灯塔",
    placeId: "",
  });
});

it("shows searchable fields for a single candidate and separates parent and relation changes", async () => {
  show();
  fireEvent.click(await screen.findByText("新建事件"));
  const summary = screen.getByText(/父事件与先后关系/);
  fireEvent.click(summary);
  const parent = screen.getByPlaceholderText<HTMLInputElement>("搜索父事件");
  const other = screen.getByPlaceholderText<HTMLInputElement>("搜索关联事件");
  fireEvent.change(parent, { target: { value: "阿棠" } });
  fireEvent.keyDown(parent, { key: "Enter" });
  expect(parent.value).toContain("阿棠离开");
  fireEvent.click(screen.getByText("设为独立事件"));
  expect(parent.value).toBe("");
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "添加事件关系" });
  expect(add.disabled).toBe(true);
  function choose() {
    fireEvent.change(other, { target: { value: "旅店" } });
    fireEvent.click(within(screen.getByRole("listbox")).getByText("阿棠离开"));
  }
  choose();
  fireEvent.change(screen.getByLabelText("关系类型"), { target: { value: "before" } });
  fireEvent.click(add);
  expect(screen.getByText("早于")).toBeTruthy();
  expect(screen.getByText("旅店 · 第 60 天")).toBeTruthy();
  expect(summary.textContent).toContain("1 条关系");
  choose();
  expect(add.disabled).toBe(true);
  expect(screen.getByText("已添加这条关系。")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("移除关系"));
  expect(add.disabled).toBe(false);
  expect(summary.textContent).not.toContain("1 条关系");
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("explains why an event cannot link to itself if no other events exist", async () => {
  show({ eventId: "x" });
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.click(screen.getByText(/父事件与先后关系/));
  expect(screen.getByText(/还没有其他事件/)).toBeTruthy();
  expect(screen.queryByLabelText("添加事件关系")).toBeNull();
});

it("distinguishes events by timeline and date when linking a parent or another event", async () => {
  const events = Array.from({ length: 80 }, (_, n) => ({ ...event, id: "e" + n, start: String(n + 1) }));
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events });
  show({ selection: "海上起雾了" });
  const chooseDay = (label: string, day: number) => {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: "第 " + day + " 天" } });
    expect(screen.getByRole("listbox").textContent).toContain("旅店 · 第 " + day + " 天");
    fireEvent.keyDown(field, { key: "Enter" });
  };
  await screen.findByLabelText("将选区加入");
  chooseDay("将选区加入", 80);
  fireEvent.click(screen.getByText(/父事件与先后关系/));
  chooseDay("父事件", 78);
  chooseDay("关联事件", 79);
  const relations = screen.getByLabelText("关联事件").closest("details")!;
  fireEvent.click(within(relations).getByText("添加"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    eventId: "e79",
    parentId: "e77",
    relations: [{ target: "e78", kind: "after" }],
  });
});

it("saves time anchor permission independently of event permission", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...board, directAnchors: true });
  show();
  fireEvent.click(await screen.findByText("管理"));
  const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /直接插入正文时间节点/ });
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "directAnchors", enabled: true });
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ }).checked).toBe(false);
});
it("reviews a body time proposal when no event candidates are waiting", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    anchorProposals: [
      {
        id: "candidate",
        documentId: "a",
        expectedRevision: "r1",
        items: [
          {
            stamp: { id: "id", timelineId: "main", name: "旅店", mode: "day", value: "3" },
            blockIndex: 1,
            offset: 2,
            excerpt: "她挥挥手",
          },
        ],
      },
    ],
  });
  show();
  fireEvent.click(await screen.findByText(/待确认 1/));
  expect(screen.getByText("时间节点 · 告别")).toBeTruthy();
  fireEvent.click(screen.getByText("确认插入 1 项"));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(true));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "acceptAnchors", id: "candidate" });
});

it("lists events linked only by time markers and jumps separately from sources", async () => {
  const stamp = {
    id: "only-anchor",
    name: "旅店",
    timelineId: "main",
    mode: "day",
    value: "第 60 天",
    eventId: "x",
    phase: "after",
  };
  const body = {
    ...docs[0],
    content: JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "timeAnchor", attrs: { stamp } }] }],
    }),
  };
  const data = { ...board, events: [{ ...event, sources: [] }] };
  vi.mocked(timelineApi.load).mockResolvedValueOnce(data);
  const chapters = storyTime([body], data);
  const locateTime = vi.fn();
  render(
    <Timeline
      projectId="p"
      projectName="旅店样例"
      activeId="a"
      docs={[body]}
      request={{ documentId: "a" }}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
      timeChapters={chapters}
      locateTime={locateTime}
    />,
  );
  fireEvent.click(await screen.findByText("阿棠离开"));
  expect(screen.getByText("原文来源 · 0")).toBeTruthy();
  expect(screen.getByText("正文时间节点 · 1")).toBeTruthy();
  fireEvent.click(screen.getByText(/告别 · 发生后/));
  expect(locateTime).toHaveBeenCalledWith(chapters.get("a")!.points[0]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(locate).not.toHaveBeenCalled();
});

function plannedBoard(): Board {
  const later = {
    ...event,
    id: "late",
    title: "航海日志",
    start: "62",
    plotIds: ["sea"],
    schedules: [
      { timelineId: "main", start: "62", end: "", duration: "" },
      { timelineId: "past", start: "", end: "", duration: "" },
    ],
  };
  const shared = {
    ...event,
    plotIds: ["tower", "sea"],
    schedules: [
      { timelineId: "main", start: "60", end: "", duration: "" },
      { timelineId: "past", start: "入夜后", end: "", duration: "" },
    ],
  };
  const same = {
    ...event,
    id: "flag",
    title: "升旗",
    plotIds: ["tower"],
    relations: [{ kind: "same" as const, target: "x" }],
  };
  return {
    ...withNewClock,
    events: [shared, same, later],
    plots: [
      { name: "船队线", id: "sea", group: "主线", color: "teal", description: "" },
      { name: "灯塔线", id: "tower", group: "主线", color: "violet", description: "" },
    ],
  };
}
it("shows simultaneous events on one node, shares lane selection and preserves the plotted event", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  show();
  const row = (await screen.findByText(/同时发生 · 2/)).closest(".tl-row")!;
  expect(row.querySelectorAll(".tl-card")).toHaveLength(2);
  expect(screen.getByText(/待安排 · 1/)).toBeTruthy();
  fireEvent.click(screen.getByText("剧情线泳道"));
  const table = screen.getByRole("table", { name: "旅店 · 剧情线泳道" });
  const forks = within(table).getAllByText("阿棠离开");
  expect(forks).toHaveLength(2);
  fireEvent.click(forks[0]);
  expect(table.querySelectorAll("button[aria-pressed=true]")).toHaveLength(2);
  expect(document.querySelector(".pl-positions")?.textContent).toContain("入夜后");
  fireEvent.click(screen.getByText("单独解除同时关系"));
  await waitFor(() =>
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v2", { type: "detachSame", id: "x" }),
  );
});
it("allows an event to exist without a timeline and batches only checked library items", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...plannedBoard(), revision: "3" });
  show();
  fireEvent.click(await screen.findByText("事件库"));
  expect(document.querySelectorAll(".pl-library-row")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: /待安排 1/ }));
  expect(document.querySelectorAll(".pl-library-row")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("选择「航海日志」"));
  fireEvent.change(screen.getByLabelText("批量目标"), { target: { value: "tower" } });
  fireEvent.click(screen.getByText("应用"));
  await waitFor(() =>
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v2", {
      type: "batch",
      kind: "plot",
      target: "tower",
      ids: ["late"],
    }),
  );
  fireEvent.click(screen.getByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "灵感" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls[1][2].event).toMatchObject({ title: "灵感", schedules: [] });
});
it("edits each schedule independently and strips internal sort keys", async () => {
  const b = plannedBoard();
  b.events[0].schedules![1].sequence = 2048;
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click((await screen.findAllByText("阿棠离开"))[1]);
  fireEvent.click(screen.getByText("编辑"));
  expect(screen.queryByText("排序序号")).toBeNull();
  fireEvent.change(screen.getByDisplayValue("入夜后"), { target: { value: "黎明前" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  const savedEvent = vi.mocked(timelineApi.save).mock.calls[0][2].event as StoryEvent;
  expect(savedEvent.schedules).toEqual([
    { timelineId: "main", start: "60", end: "", duration: "" },
    { timelineId: "past", start: "黎明前", end: "", duration: "" },
  ]);
  expect(savedEvent.plotIds).toEqual(["tower", "sea"]);
});
it("inserts in a gap without adding an implicit relationship and can opt into one", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("在「阿棠离开」之前新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "来信" } });
  expect(screen.getByDisplayValue("60")).toBeTruthy();
  const check = screen.getByLabelText(/同时建立/) as HTMLInputElement;
  expect(check.checked).toBe(false);
  fireEvent.click(check);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    title: "来信",
    schedules: [{ timelineId: "main", start: "60", position: "before", relativeTo: "x" }],
    relations: [{ kind: "before", target: "x" }],
  });
});
it("asks before dragging a dated event to another day and preserves its other schedule", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  show();
  const target = (await screen.findAllByLabelText("在「阿棠离开」之前新建事件"))[0];
  const item = document.querySelector(".pl-tile[data-event=late][data-line=main]")!;
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(item, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认移动"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    eventId: "late",
    schedules: [
      { timelineId: "main", start: "60", position: "before", relativeTo: "x" },
      { timelineId: "past", start: "" },
    ],
  });
});
it("creates a grouped colored plot, filters by multiple plots and seeds new events", async () => {
  const b = plannedBoard();
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...b, revision: "3" });
  show();
  fireEvent.click(await screen.findByText("剧情线"));
  fireEvent.change(screen.getByLabelText("剧情线名称"), { target: { value: "追查旧案" } });
  fireEvent.change(screen.getByLabelText("分组"), { target: { value: "支线" } });
  fireEvent.change(screen.getByLabelText("颜色"), { target: { value: "blue" } });
  fireEvent.click(screen.getByText("创建剧情线"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith(
    "p",
    "v2",
    expect.objectContaining({ type: "plot", name: "追查旧案", group: "支线", color: "blue" }),
  );
  fireEvent.click(screen.getByLabelText("关闭剧情线管理"));
  const bar = within(document.querySelector(".pl-filter")! as HTMLElement);
  fireEvent.click(bar.getByText("灯塔线"));
  expect(screen.queryByText("航海日志")).toBeNull();
  fireEvent.click(bar.getByText("船队线"));
  expect(screen.getAllByText("航海日志")).toHaveLength(2);
  fireEvent.click(screen.getByText("新建事件"));
  expect(screen.getByLabelText("移除剧情线 灯塔线")).toBeTruthy();
  expect(screen.getByLabelText("移除剧情线 船队线")).toBeTruthy();
});

it("clears only the draft placement constraint when the author chooses a different position", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("在「阿棠离开」之前新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "来信" } });
  fireEvent.click(screen.getByLabelText(/同时建立/));
  fireEvent.change(screen.getByLabelText("同日位置"), { target: { value: "last" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    schedules: [{ position: "last" }],
    relations: [],
  });
});
it("scopes the waiting count to the selected clock and keeps simultaneous waiting cards together", async () => {
  const b = plannedBoard();
  b.events.push({
    ...event,
    id: "dusk",
    title: "退潮",
    start: "",
    schedules: [{ timelineId: "past", start: "", end: "", duration: "" }],
    relations: [{ kind: "same", target: "late" }],
  });
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  const waiting = (await screen.findByText(/待安排 · 2/)).closest("details")!;
  expect(waiting.querySelectorAll(".pl-unplaced .tl-card")).toHaveLength(2);
  fireEvent.click(screen.getByText("事件库"));
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "main" } });
  expect(screen.getByRole("button", { name: /待安排 0/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /全部事件 3/ })).toBeTruthy();
});

it("explains inherited group time, keeps it dynamic on edit and confirms explicit detachment", async () => {
  const b = plannedBoard();
  const flag = b.events[1];
  flag.schedules = [
    { timelineId: "main", start: "60", at: "20:00", duration: "", end: "", inheritedFrom: "x" },
  ];
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click(await screen.findByText("升旗"));
  expect(screen.getByText("随「阿棠离开」同时发生")).toBeTruthy();
  expect(eventInput(flag).schedules).toEqual([
    { timelineId: "main", start: "", at: "", duration: "", end: "" },
  ]);
  fireEvent.click(screen.getByText("编辑"));
  const select = screen.getByLabelText("同日位置");
  fireEvent.change(select, { target: { value: "waiting" } });
  expect(screen.getByText("解除同时关系并移至待安排？")).toBeTruthy();
  expect((screen.getByText("保存事件") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("保留同时关系"));
  expect((select as HTMLSelectElement).value).toBe("");
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: "waiting" } });
  fireEvent.click(screen.getByText("解除并移至待安排"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledTimes(1));
  expect(vi.mocked(timelineApi.save).mock.calls[0][2]).toMatchObject({
    detachSame: true,
    event: { eventId: "flag", relations: [], schedules: [{ timelineId: "main", position: "waiting" }] },
  });
});
it("searches by plot, group, clock and local time in the event library", async () => {
  const b = plannedBoard();
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click(await screen.findByText("事件库"));
  const search = screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间");
  for (const [term, count] of [
    ["灯塔线", 2],
    ["主线", 3],
    ["旅店", 3],
    ["入夜后", 1],
    ["第 62 天", 1],
  ] as const) {
    fireEvent.change(search, { target: { value: term } });
    expect(document.querySelectorAll(".pl-library-row")).toHaveLength(count);
  }
});
