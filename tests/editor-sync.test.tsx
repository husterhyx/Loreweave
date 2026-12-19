// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import RichEditor from "../src/components/RichEditor";
import "../src/styles/branches.css";
import { SettingHistoryDialog } from "../src/components/SettingCard";
import { useStoryTime } from "../src/components/StoryTime";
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
    imageInsertRequest: null,
    onImageInserted: vi.fn(),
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

it.each(["chapter", "selection"])("shows the shared %s's anchor time on a stationary hover", async (scope) => {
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
    attrs: { routeId: local ? "east" : null },
    content: ["during", "after", "during"].map((phase, i) => ({
      type: "paragraph",
      content: [
        { type: "timeAnchor", attrs: { stamp: {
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
    return <RichEditor {...props} story={story} />;
  }
  try {
    render(<Fixture />);
    const [first, second, third] = await screen.findAllByText("石桥旅店");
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
    expect(tooltip()).toContain(time + "进行中");
    expect(tooltip()).not.toContain("请指定剧情路线");
    expect(tooltip()).not.toContain("已上锁");
    fireEvent.mouseMove(second);
    expect(tooltip()).toContain(time + "发生后");
    expect(tooltip()).not.toContain("此前经历 · 共");
    fireEvent.mouseMove(third);
    expect(tooltip()).toContain("故事时间 · 时间因路线而异");
    expect(tooltip()).not.toContain("16:20");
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
