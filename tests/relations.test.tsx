// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { blank, timelineApi, type Board } from "../src/lib/timeline";
import {
  type Change,
  snapshot,
  projectState,
  emptyWorld,
  cardState,
  describe,
  labels,
  relationCount,
} from "../src/lib/relations";
import type { ProjectDocument } from "../src/lib/project-api";
import Relations from "../src/components/Relations";
import { ChangesEditor, FactForm } from "../src/components/FactEditor";
import { useState } from "react";
import * as branches from "../src/lib/branches";

const docs = ["阿禾", "沈砚", "白鸥队"].map((title, i) => ({
  id: "p" + i,
  title,
  kind: "setting",
  setting: { base: i === 2 ? "group" : "character", aliases: [], attributes: [] },
})) as ProjectDocument[];
const f: Change = { id: "x", subject: "p0", target: "p1", value: "伙伴", reverse: "伙伴", kind: "relation" };
function board(): Board {
  return {
    revision: "r",
    selected: "",
    pending: [],
    views: [],
    direct: false,
    world: { ...emptyWorld, initial: [f] },
    clocks: [{ id: "main", mode: "day", name: "天数" }],
    events: [
      {
        ...blank("main"),
        id: "e",
        title: "背叛",
        start: "9",
        at: "21:30",
        revision: "v",
        changes: [
          { ...f, value: "敌对", reverse: "敌对", previous: "伙伴", phase: "after" },
          { kind: "attribute", id: "state", subject: "p0", name: "状态", value: "受伤", phase: "during" },
        ],
      },
      {
        ...blank("main"),
        id: "reveal",
        title: "真相",
        start: "12",
        changes: [{ ...f, value: "朋友", reverse: "朋友", phase: "after" }],
      },
    ],
  };
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("opens pair history on the requested line in both directions without including other relationships", () => {
  const b = board();
  b.world!.initial.push({ ...f, id: "else", target: "p2", value: "从属" },
    { ...f, id: "back", subject: "p1", target: "p0", value: "崇敬" });
  mount(b, { tab: "history", line: "main", focus: "p0", counterpart: "p1" });
  expect(screen.getByText("截至当前时点 · 4 条")).toBeTruthy();
  expect(screen.getByText(/崇敬/, { selector: ".rw-block > strong" })).toBeTruthy();
  expect(screen.queryByText(/从属/, { selector: ".rw-block > strong" })).toBeNull();
  fireEvent.click(screen.getByLabelText(/只看与/));
  expect(screen.getByText("截至当前时点 · 6 条")).toBeTruthy();
});
function pairClocks() {
  const b = board();
  b.clocks.push({ id: "past", name: "过往", mode: "day" });
  b.world!.initial = [];
  b.events = [
    { ...blank("main"), id: "meet", title: "约定", start: "3", changes: [f],
      schedules: ["main", "past"].map(timelineId => ({ timelineId, start: "3", end: "", duration: "" })) },
    { ...blank("past"), id: "end", title: "分道扬镳", start: "9", changes: [{ ...f, value: "决裂" }] },
  ];
  return b;
}
const pairRequest = { tab: "history" as const, focus: "p0", counterpart: "p1", line: "main" };

it.each(["day","date"] as const)("opens pair history at the latest effective change on a %s timeline", mode => {
  const b = board();
  b.clocks[0].mode = mode;
  b.world!.initial = [];
  const day = (n:number) => mode === "day" ? String(n) : "2026-12-"+String(n).padStart(2,"0");
  b.events = [
    {...b.events[0], start:day(1),end:day(10), at:"", changes:[{...f,value:"敌对",phase:"after"}]},
    {...b.events[1], start:day(3), changes:[f]},
  ];
  mount(b,pairRequest);
  const moment = screen.getByLabelText("查看时点") as HTMLSelectElement;
  expect(moment.value).toBe("e");
  expect(screen.getByText("截至当前时点 · 2 条")).toBeTruthy();
  fireEvent.change(moment,{target:{value:"reveal"}});
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
  fireEvent.change(moment,{target:{value:""}});
  expect(screen.getByText("截至当前时点 · 0 条")).toBeTruthy();
});
it("does not lose the only pair change to an unrelated attribute during a voyage",()=>{
  const b=board();
  b.world!.initial=[];
  b.events=[
    {...b.events[0],start:"1",end:"10",at:"",changes:[f]},
    {...b.events[1],start:"3",changes:[{id:"other",subject:"p2",kind:"attribute",name:"位置",value:"港口"}]},
  ];
  mount(b,pairRequest);
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
  expect(screen.getByText(/伙伴/,{selector:".rw-block > strong"})).toBeTruthy();
});

it.each([
  {day:"11",phase:"after",expected:"reveal"},
  {day:"3",phase:"during",expected:"reveal"},
  {day:"10",phase:"after",expected:"e"},
] as const)("uses the effective phase for a voyage and an unrelated change on day $day ($phase)",({day,phase,expected})=>{
  const b=board();
  b.world!.initial=[];
  b.events=[
    {...b.events[0],start:"1",end:"10",at:"",changes:[{...f,phase}]},
    {...b.events[1],start:day,changes:[{id:"other",subject:"p2",kind:"attribute",name:"位置",value:"港口"}]},
  ];
  mount(b,pairRequest);
  expect((screen.getByLabelText("查看时点") as HTMLSelectElement).value).toBe(expected);
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
});

it.each(["free", "custom"] as const)("applies an ordered symbolic interval on %s to history and hover in both directions",mode=>{
  const b = board();
  b.clocks[0].mode = mode;
  const voyage = {...b.events[0],start:"首航日",end:"归港日",at:""};
  const home = {...b.events[1],start:"次年返乡",changes:[],relations:[{kind:"after" as const,target:"e"}]};
  b.events = [voyage,home];
  const point = {timelineId:"main",eventId:"reveal",phase:"after" as const};
  const atHome = (b:Board)=>snapshot(b,[point]);
  expect(atHome(b).now.get("x")?.fact.value).toBe("敌对");
  const times:any=new Map([["main",{point:{stamp:point}}]]);
  expect(cardState(b,times,"p1",docs).facts).toContain("敌对 · 阿禾");
  const reverse:Board={...b,events:[{...voyage,relations:[{kind:"before",target:home.id}]},{...home,relations:[]}]};
  expect(atHome(reverse).now.get("x")?.fact.value).toBe("敌对");
  const ambiguous={...b,events:[voyage,{...home,relations:[]}]};
  expect(atHome(ambiguous).conflicts.has("x")).toBe(true);
  expect(cardState(ambiguous,times,"p1",docs)).toMatchObject({facts:[],uncertain:true});
  expect(cardState({...ambiguous,world:emptyWorld},times,"p1",docs).uncertain).toBe(true);
  const arrival = {...blank("main"),id:"arrival",start:"归港日",relations:[{kind:"after" as const,target:"e"}]};
  const bell = {...blank("main"),id:"bell",start:"归港日",relations:[{kind:"same" as const,target:arrival.id}]};
  const throughGroup: Board = {...b,events:[voyage,arrival,bell,{...home,relations:[{kind:"after",target:bell.id}]}]};
  expect(atHome(throughGroup).now.get("x")?.fact.value).toBe("敌对");
  mount(b,{...pairRequest,event:"reveal"});
  expect(screen.getByText("截至当前时点 · 2 条")).toBeTruthy();
  expect(screen.getByText(/敌对/,{selector:".rw-block > strong"})).toBeTruthy();
});
it("orders simultaneous intervals by their own ends and checks changes at a shared end together", () => {
  const b = board();
  b.events = [
    {...b.events[0], start: "1", at: "", end: "10", relations: [{kind: "same", target: "reveal"}]},
    {...b.events[1], start: "1", end: "5"},
  ];
  const after = (board: Board, eventId: string) => snapshot(board, [{timelineId:"main", eventId, phase:"after"}]);
  expect(after(b, "reveal").now.get("x")?.fact.value).toBe("朋友");
  expect(after(b, "e").now.get("x")?.fact.value).toBe("敌对");
  const together = structuredClone(b);
  together.events[1].end = "10";
  expect(after(together, "e").conflicts.has("x")).toBe(true);
});
it("orders changes by effective date in pair history even when a later start ends earlier",()=>{
  const b=board();
  const voyage={...b.events[0],start:"1",end:"10",at:"",changes:[{...f,value:"决裂",phase:"after" as const,previous:"朋友"}]};
  b.events=[voyage,{...b.events[1],start:"3",end:"5"},{...blank("main"),start:"11",id:"home",title:"返乡"}];
  const state=snapshot(b,[{timelineId:"main",eventId:"e",phase:"after"}]);
  expect(state.history.map(r=>r.fact.value)).toEqual(["伙伴","朋友","决裂"]);
  expect(state.now.get("x")?.prior?.value).toBe("朋友");
  expect(state.issues).toEqual([]);
  expect(snapshot(b,[{timelineId:"main",value:"11"}]).now.get("x")?.fact.value).toBe("决裂");
  mount(b,{...pairRequest,event:"e"});
  expect(screen.getByText("截至当前时点 · 3 条")).toBeTruthy();
});
it("distinguishes a conflicting viewing moment from an empty pair history", () => {
  const b = pairClocks();
  b.events.push(
    { ...blank("main"), id:"rain", title:"暴雨", start:"4", timeConflict:true },
    { ...blank("main"), id:"shelter", title:"避雨", start:"5", timeConflict:true,
      changes:[{ id:"wet", kind:"attribute", subject:"p2", name:"状态", value:"避雨" }] },
  );
  mount(b, pairRequest);
  const moment = screen.getByLabelText("查看时点") as HTMLSelectElement;
  expect(moment.value).toBe("shelter");
  expect(screen.getByText(/当前查看时点存在时间冲突/).textContent).toContain("切换至较早时点");
  expect(screen.queryByText("截至当前时点 · 0 条")).toBeNull();
  expect(screen.queryByText(/此时还没有符合条件/)).toBeNull();
  fireEvent.change(moment, { target: { value:"meet" } });
  expect(screen.queryByText(/当前查看时点存在时间冲突/)).toBeNull();
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
  fireEvent.change(moment, { target: { value:"" } });
  expect(screen.getByText(/此时还没有符合条件/)).toBeTruthy();
});
it("uses the latest change when switching pair history clocks, respecting a later explicit initial selection", () => {
  mount(pairClocks(), pairRequest);
  const line = screen.getByLabelText("关系时间线");
  const moment = screen.getByLabelText("查看时点") as HTMLSelectElement;
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
  fireEvent.change(line, { target: { value: "past" } });
  expect(moment.value).toBe("end");
  expect(screen.getByText("截至当前时点 · 2 条")).toBeTruthy();
  fireEvent.change(moment, { target: { value: "" } });
  expect(screen.getByText("截至当前时点 · 0 条")).toBeTruthy();
  fireEvent.change(line, { target: { value: "main" } });
  expect(moment.value).toBe("meet");
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
});
it("keeps ordinary anchor queries at initial state when switching clocks", () => {
  mount(pairClocks(), { tab:"history", line:"main", event:"meet" });
  fireEvent.change(screen.getByLabelText("关系时间线"), { target: { value: "past" } });
  expect((screen.getByLabelText("查看时点") as HTMLSelectElement).value).toBe("");
});
it("returns the current clock and route from history and the event sidebar, including a single participant event", async () => {
  const b = pairClocks();
  b.branches = { ...branches.emptyStory, routes: [{ id:"late", name:"延迟相遇", choices:{} }] };
  const route = structuredClone(b);
  route.events[0].schedules![1].start = "8";
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: route, run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  const onEvent = vi.fn();
  render(<Relations projectId="p" initial={b} docs={docs} request={pairRequest}
    saved={vi.fn()} close={vi.fn()} onEvent={onEvent} />);
  fireEvent.change(screen.getByLabelText("关系时间线"), { target: { value: "past" } });
  fireEvent.change(screen.getByLabelText("按剧情路线查看"), { target: { value: "late" } });
  await screen.findByText(/正在查看路线状态/);
  fireEvent.click(screen.getByText("约定 ↗"));
  expect(onEvent).toHaveBeenLastCalledWith({ eventId:"meet", timelineId:"past", routeId:"late", returnToPair:true });
  fireEvent.click(screen.getByText("查看事件 ↗"));
  expect(onEvent).toHaveBeenLastCalledWith({ eventId:"end", timelineId:"past", routeId:"late", returnToPair:true });
});
it.each([false, true])("requires a new clock if the requested line was removed (on refresh: %s)", async refresh => {
  const b = pairClocks();
  const latest = { ...b, clocks: [b.clocks[0]], events: [b.events[0]], revision: "r2" };
  vi.spyOn(timelineApi, "load").mockResolvedValue(latest);
  mount(refresh ? b : latest, { ...pairRequest, line: "past" });
  if (refresh) fireEvent.click(screen.getByTitle("刷新"));
  expect((await screen.findByRole("alert")).textContent).toContain("时间线已失效");
  expect(screen.queryByText(/截至当前时点/)).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录变化" }).disabled).toBe(true);
  const line = screen.getByLabelText("关系时间线") as HTMLSelectElement;
  expect(line.value).toBe("");
  fireEvent.change(line, { target: { value: "main" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("截至当前时点 · 1 条")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录变化" }).disabled).toBe(false);
});
it("resolves initial facts, stages and inherited schedules without revealing later or protected facts", () => {
  const b = board();
  const at = (phase: "before" | "during" | "after") =>
    snapshot(b, [{ timelineId: "main", eventId: "e", phase }]).rows.map((r) => r.fact.value);
  expect(at("before")).toEqual(["伙伴"]);
  expect(at("during")).toEqual(["伙伴", "受伤"]);
  expect(at("after")).toEqual(["敌对", "受伤"]);
  b.world!.initial.push({ ...f, id: "k", value: "妹妹", reverse: "哥哥", secretId: "s" });
  const times: any = new Map([["main", { point: { stamp: { timelineId: "main", value: "10" } } }]]);
  expect(cardState(b, times, "p1", docs).facts).toEqual(["敌对 · 阿禾"]);
  expect(describe(b.world!.initial[1], labels(b, docs), "p1")).toContain("哥哥");
  b.events[0].start = "11";
  expect(cardState(b, times, "p1", docs).facts).toEqual(["伙伴 · 阿禾"]);
});
it("restores nearby event checkpoints without leaking later phases, route changes or concurrent conflicts", () => {
  const b = board();
  b.events = Array.from({ length: 650 }, (_, i) => ({
    ...blank("main"),
    title: "旅店" + i,
    id: "event" + i,
    start: String(i + 1),
    changes: [
      { ...f, value: "伙伴" + i, phase: "during" as const },
      {
        ...f,
        id: "y",
        phase: "after" as const,
        ended: i % 3 === 0,
        value: "同行" + i,
      },
    ],
  }));
  for (const i of [600, 610, 595, 130, 640, 300])
    for (const phase of ["before", "during", "after"] as const) {
      const points = [{ eventId: "event" + i, timelineId: "main", phase }];
      expect(snapshot(b, points)).toEqual(projectState(b, points));
    }
  const revised = structuredClone(b);
  revised.events[619].relations = [{ kind: "same", target: "event620" }];
  const point = [{ timelineId: "main", eventId: "event620" }];
  expect(snapshot(revised, point).conflicts.has("x")).toBe(true);
  expect(snapshot(b, point).conflicts.has("x")).toBe(false);
  const duplicate = structuredClone(b);
  duplicate.events[610].changes.push({ ...f, value: "分歧", phase: "during" });
  expect(snapshot(duplicate, point)).toEqual(projectState(duplicate, point));
});
it("limits a dense graph by default and permits a third layer and full view", () => {
  const b = board();
  b.world!.initial = Array.from({ length: 125 }, (_, i) => ({
    ...f,
    id: "r" + i,
    subject: "p" + i,
    target: "p" + (i + 1),
  }));
  mount(b, { line: "main", tab: "graph" });
  expect(screen.getByText(/自动聚焦 · 1 \/ 125/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("关系层数"), {
    target: { value: "3" },
  });
  expect(screen.getByText(/3 \/ 125/)).toBeTruthy();
  fireEvent.click(screen.getByText("查看全部关系"));
  expect(screen.getByText("125 条关系")).toBeTruthy();
  expect(document.querySelectorAll(".rw-node").length).toBeLessThan(126);
});
it("checks simultaneous contradictions, duplicates and multi-clock disagreements", () => {
  const b = board();
  b.events[1].relations = [{ kind: "same", target: "e" }];
  b.events[1].start = "9";
  expect(snapshot(b, [{ timelineId: "main", eventId: "e", phase: "after" }]).conflicts.has("x")).toBe(true);
  b.events.pop();
  b.events[0].changes![0].previous = "家人";
  expect(snapshot(b, [{ timelineId: "main", eventId: "e", phase: "after" }]).issues[0]).toContain("原状态");
  b.clocks.push({ id: "past", name: "过去", mode: "day" });
  b.events[0].schedules = ["main", "past"].map((timelineId) => ({
    timelineId,
    start: "9",
    end: "",
    duration: "",
  }));
  const state = snapshot(b, [
    { timelineId: "main", value: "10" },
    { timelineId: "past", value: "8" },
  ]);
  expect(state.conflicts.has("x")).toBe(true);
  expect(state.rows).toHaveLength(0);
});
it.each([
  ["day", "2", "", false],
  ["day", "4", "09:15", false],
  ["day", "4", "12:30", true],
  ["day", "5", "", true],
  ["date", "2026-03-02", "", false],
  ["date", "2026-03-05", "", true],
  ["order", "2", "", false],
  ["order", "5", "", true],
] as const)("opens history at the exact %s anchor %s %s without jumping to the latest change", (mode, value, detail, known) => {
  const b = board();
  b.clocks[0].mode = mode;
  b.world!.initial = [];
  b.world!.secrets = [{ id: "letter", title: "信件", content: "", settingIds: [], eventIds: ["reveal"] }];
  b.events = [{ ...b.events[1], start: mode === "date" ? "2026-03-04" : mode === "day" ? "4" : "",
    rank: 4, at: "10:00", changes: [{ kind: "knowledge", subject: "p0", target: "letter", value: "知情", id: "k" }] }];
  const stamp = { id: "a", name: "主线", timelineId: "main", mode, value, detail };
  mount(b, { stamp, focus: "p0", tab: "history" });
  expect(screen.getByText(/截至当前时点/).textContent).toContain(known ? "1 条" : "0 条");
  expect(!!screen.queryByRole("button", { name: "真相 ↗" })).toBe(known);
  expect(screen.getByText(/正文 · /, { selector: "strong" }).textContent).toContain(value);
  fireEvent.change(screen.getByLabelText("查看时点"), { target: { value: "reveal" } });
  expect(screen.getByText(/截至当前时点/).textContent).toContain("1 条");
});
it("opens at the supplied scene phase or the last scheduled event on the projected route", async () => {
  const b = board();
  b.branches = { ...branches.emptyStory, routes: [{ id: "send", name: "寄信", choices: {} }] };
  const last = { ...b.events[0], id: "post", title: "投信", start: "10", changes: [] };
  b.events.splice(1, 0, last);
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: { ...b, events: [b.events[0], last] },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  const props = { projectId: "p", initial: b, docs, saved: vi.fn(), close: vi.fn(), onEvent: vi.fn() };
  const view = render(<Relations {...props} request={{ routeId: "send" }} />);
  await screen.findByText(/正在查看路线状态/);
  expect((screen.getByLabelText("查看时点") as HTMLSelectElement).value).toBe("post");
  expect(screen.queryByText(/此路线未经过/)).toBeNull();
  view.unmount();
  const stamp = { id: "s", name: "天数", timelineId: "main", eventId: "e", phase: "during" as const, mode: "day" as const, value: "9" };
  render(<Relations {...props} request={{ routeId: "send", stamp }} />);
  await screen.findByText(/正在查看路线状态/);
  expect((screen.getByLabelText("查看时点") as HTMLSelectElement).value).toBe("e");
  expect((screen.getByLabelText("查看阶段") as HTMLSelectElement).value).toBe("during");
});
it("requires an explicit choice if a pair's requested route has already been deleted", async () => {
  const b = board();
  b.branches = { ...branches.emptyStory, routes: [{ id: "other", name: "其他", choices: {} }] };
  const preview = vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: { ...b, events: [b.events[0]] },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  mount(b, { routeId: "lost", tab: "history", focus: "p0", counterpart: "p1" });
  expect(screen.getByRole("alert").textContent).toMatch(/路线已失效.*重新选择/);
  expect(document.querySelector(".rw-block")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录变化" }).disabled).toBe(true);
  expect(preview).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("按剧情路线查看"), { target: { value: "other" } });
  await screen.findByText(/正在查看路线状态/);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("截至当前时点 · 2 条")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录变化" }).disabled).toBe(true);
});
it("hides pair results after refresh deletes the last route until the author selects all routes", async () => {
  const b = board();
  const previous = { ...b, branches: { ...branches.emptyStory, routes: [{ id: "stay", name: "留下", choices: {} }] } };
  vi.spyOn(timelineApi, "load").mockResolvedValue({ ...b, revision: "r2" });
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: { ...previous, events: [b.events[0]] },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  mount(previous, { routeId: "stay", tab: "history", focus: "p0", counterpart: "p1" });
  await screen.findByText(/正在查看路线状态/);
  fireEvent.click(screen.getByTitle("刷新"));
  expect((await screen.findByRole("alert")).textContent).toContain("路线已失效");
  expect(screen.queryByText(/截至当前时点/)).toBeNull();
  const changes = screen.getByRole<HTMLButtonElement>("button", { name: "记录变化" });
  expect(changes.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("按剧情路线查看"), { target: { value: "" } });
  expect(screen.getByText("截至当前时点 · 3 条")).toBeTruthy();
  expect(changes.disabled).toBe(false);
});
it("makes route previews read-only even on an empty list and drops the restriction on all routes", async () => {
  const b = board();
  b.events = [];
  b.world!.initial = [];
  b.branches = { ...branches.emptyStory, routes: [{ id: "send", name: "寄信", choices: {} }] };
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: b, run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  render(<Relations projectId="p" initial={b} docs={docs} request={{ routeId: "send" }}
    saved={vi.fn()} close={vi.fn()} onEvent={vi.fn()} />);
  await screen.findByText(/正在查看路线状态/);
  const select = screen.getByLabelText("按剧情路线查看");
  const buttons = ["管理", "初始资料", "记录变化", "添加关系", /添加初始资料/].map(name =>
    screen.getByRole<HTMLButtonElement>("button", { name }));
  for (const button of buttons) {
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(select, { target: { value: "" } });
  expect(screen.queryByText(/全部路线.*编辑|修改资料请切回/)).toBeNull();
  for (const button of buttons) expect(button.disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /添加初始资料/ }));
  expect(screen.getByText("添加初始资料")).toBeTruthy();
});
it("keeps route history, secrets and event links readable while blocking all shared edits", async () => {
  const b = board();
  b.branches = { ...branches.emptyStory, routes: [{ id: "send", name: "寄信", choices: {} }] };
  b.world!.secrets = [{ id: "s", title: "暗号", content: "秘密", settingIds: [], eventIds: ["e"] }];
  b.world!.pending = [{ id: "candidate", items: [f] }];
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: b, run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  const onEvent = vi.fn();
  render(<Relations projectId="p" initial={b} docs={docs} request={{ routeId: "send", tab: "graph" }}
    saved={vi.fn()} close={vi.fn()} onEvent={onEvent} />);
  await screen.findByText(/正在查看路线状态/);
  const locked = (name: string | RegExp) => {
    for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name })) expect(button.disabled).toBe(true);
  };
  locked("保存视图");
  locked("编辑变化");
  fireEvent.click(screen.getByText("列表"));
  fireEvent.click(screen.getByRole("button", { name: /阿禾.*朋友.*沈砚/ }));
  locked("记录一次变化");
  fireEvent.click(screen.getByText("变化历史"));
  locked("修改初始资料");
  locked("修改本次变化");
  fireEvent.click(screen.getByText("秘密与信息"));
  locked(/新建秘密/);
  locked("编辑秘密");
  locked(/记录知情变化/);
  fireEvent.click(screen.getByText("背叛 ↗"));
  expect(onEvent).toHaveBeenCalledWith({ eventId:"e", routeId:"send", timelineId:"main", returnToPair:false });
  fireEvent.click(screen.getByText("待确认 1"));
  locked("确认这组资料");
  locked("拒绝");
});
it("distinguishes a hidden secret event from a deleted one", async () => {
  const b = board();
  b.branches = { ...branches.emptyStory, routes: [{ id: "stay", name: "留信", choices: {} }] };
  b.world!.secrets = [
    { id: "s", title: "半枚邮戳", content: "隐藏事件", settingIds: [], eventIds: ["reveal", "e"] },
    { id: "lost", title: "旧信", content: "缺少事件", settingIds: [], eventIds: ["deleted"] },
  ];
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: { ...b, events: [b.events[0]] },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  render(<Relations projectId="p" initial={b} docs={docs} request={{ routeId: "stay", tab: "secrets" }}
    saved={vi.fn()} close={vi.fn()} onEvent={vi.fn()} />);
  await screen.findByText(/正在查看路线状态/);
  expect(screen.queryByText("秘密关联已失效 · 半枚邮戳")).toBeNull();
  expect(screen.getByText("秘密关联已失效 · 旧信")).toBeTruthy();
  expect(screen.queryByText("真相 ↗")).toBeNull();
  expect(screen.getByText("背叛 ↗")).toBeTruthy();
  expect(screen.getAllByText("事件已删除")).toHaveLength(1);
});
it("compares moments, follows an edge and keeps a draft until confirmed", async () => {
  const b = board(),
    save = vi.spyOn(timelineApi, "save").mockResolvedValue(b);
  render(
    <Relations
      projectId="p"
      initial={b}
      docs={docs}
      request={{ event: "e", tab: "graph" }}
      saved={() => {}}
      close={() => {}}
      onEvent={() => {}}
    />,
  );
  expect(document.querySelectorAll(".rw-node")).toHaveLength(2);
  fireEvent.click(screen.getByText("对比"));
  expect(document.querySelector('.rw-edge[data-delta="改变"]')).toBeTruthy();
  fireEvent.change(screen.getByLabelText("查看阶段"), { target: { value: "before" } });
  expect(document.querySelector('.rw-edge[data-delta="改变"]')).toBeNull();
  fireEvent.click(screen.getByText("编辑变化"));
  fireEvent.change(screen.getByLabelText("关系称谓"), { target: { value: "怀疑" } });
  fireEvent.click(screen.getByText("取消"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("继续编辑"));
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][2]).toMatchObject({
    type: "save",
    event: {
      expectedRevision: "v",
      eventId: "e",
      changes: [{ id: "x", value: "怀疑", reverse: "" }, { id: "state" }],
    },
  });
});
it("allows creating the first asymmetric initial relation with custom properties", async () => {
  const b = board();
  b.world = { ...emptyWorld };
  b.events = [];
  const save = vi.spyOn(timelineApi, "save").mockResolvedValue(b);
  render(
    <Relations
      projectId="p"
      initial={b}
      docs={docs}
      request={{ focus: "p0", initial: true }}
      saved={() => {}}
      close={() => {}}
      onEvent={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("关系对象"), { target: { value: "p1" } });
  fireEvent.change(screen.getByLabelText("常用关系"), { target: { value: "师父" } });
  fireEvent.change(screen.getByLabelText("自定义属性名称"), { target: { value: "传承" } });
  fireEvent.click(screen.getByText("添加属性"));
  fireEvent.change(screen.getByLabelText("传承"), { target: { value: "引航" } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][2]).toMatchObject({
    type: "world",
    initial: [{ subject: "p0", target: "p1", value: "师父", reverse: "徒弟", properties: { 传承: "引航" } }],
  });
});
it("does not mark participants as informed unless the author explicitly chooses them", () => {
  const b = board();
  b.world!.secrets = [{ id: "s", title: "身世", content: "秘密", settingIds: [], eventIds: [] }];
  function Editor() {
    const [changes, set] = useState<Change[]>([]);
    return (
      <>
        <ChangesEditor
          board={b}
          docs={docs}
          event={{ ...blank("main"), participantIds: ["p0", "p1"], changes }}
          onChange={set}
        />
        <output>{changes.length}</output>
      </>
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByText("新建变化"));
  fireEvent.click(screen.getByText("知情"));
  fireEvent.change(screen.getByLabelText("关联秘密"), { target: { value: "s" } });
  expect(screen.getByRole("status").textContent).toBe("1");
  fireEvent.click(screen.getByText("添加全部已关联参与者为知情者"));
  expect(screen.getByRole("status").textContent).toBe("2");
});

it("keeps drafts separate when switching between events and only submits the active one", async () => {
  const b = board(),
    save = vi.spyOn(timelineApi, "save").mockResolvedValue(b);
  render(
    <Relations
      projectId="p"
      initial={b}
      docs={docs}
      request={{ event: "e", edit: true }}
      saved={() => {}}
      close={() => {}}
      onEvent={() => {}}
    />,
  );
  const switchTo = (value: string) =>
    fireEvent.change(screen.getByLabelText("变化依据"), { target: { value } });
  const name = () => screen.getByLabelText("关系称谓") as HTMLInputElement;
  fireEvent.change(name(), { target: { value: "疏远" } });
  switchTo("reveal");
  fireEvent.click(screen.getByText("继续编辑"));
  expect(name().value).toBe("疏远");
  switchTo("reveal");
  fireEvent.click(screen.getByText("暂存并切换"));
  expect(name().value).toBe("朋友");
  switchTo("e");
  expect(name().value).toBe("疏远");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][2]).toMatchObject({
    type: "save",
    event: { eventId: "e", changes: [{ value: "疏远" }, { id: "state" }] },
  });
  expect(b.events[1].changes![0].value).toBe("朋友");
});

it("takes the selected relation to an existing event without adding it twice or losing other changes", async () => {
  const b = board();
  b.events[0].changes!.shift();
  const save = vi.spyOn(timelineApi, "save").mockResolvedValue(b);
  render(
    <Relations
      projectId="p"
      initial={b}
      docs={docs}
      request={{ line: "main", tab: "list" }}
      saved={() => {}}
      close={() => {}}
      onEvent={() => {}}
    />,
  );
  expect(screen.queryByText("记录一次变化")).toBeNull();
  fireEvent.click(document.querySelector(".rw-record")!);
  fireEvent.click(screen.getByText("记录一次变化"));
  fireEvent.change(screen.getByLabelText("变化依据"), { target: { value: "e" } });
  expect(screen.queryByText("暂存并切换")).toBeNull();
  fireEvent.change(screen.getByLabelText("关系称谓"), { target: { value: "怀疑" } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][2]).toMatchObject({
    type: "save",
    event: { eventId: "e", changes: [{ id: "x", value: "怀疑", previous: "伙伴" }, { id: "state" }] },
  });
});

function mount(b: Board, request: React.ComponentProps<typeof Relations>["request"] = { event: "e" }) {
  render(
    <Relations
      projectId="p"
      initial={b}
      docs={docs}
      request={request}
      saved={() => {}}
      close={() => {}}
      onEvent={() => {}}
    />,
  );
}
it("lists initial relationships until a row or edge is chosen and restores the list on deselection", () => {
  mount(board(), { line: "main", tab: "graph" });
  const sidebar = document.querySelector<HTMLElement>(".rw-side")!;
  const edge = document.querySelector(".rw-edge")!;
  function expectOverview() {
    expect(sidebar.hidden).toBe(false);
    expect(screen.queryByText("选中资料")).toBeNull();
    expect(screen.getByText("初始关系 · 1")).toBeTruthy();
    expect(screen.getByLabelText("初始关系").textContent).toContain("伙伴");
  }
  expectOverview();
  fireEvent.click(screen.getByRole("button", { name: /阿禾 ↔ 沈砚/ }));
  expect(edge.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("选中资料")).toBeTruthy();
  fireEvent.click(edge);
  expectOverview();
  fireEvent.keyDown(edge, { key: "Enter" });
  expect(screen.getByText("修改初始资料")).toBeTruthy();
  const canvas = screen.getByLabelText("动态关系图");
  fireEvent.pointerDown(canvas);
  fireEvent.pointerUp(canvas);
  expectOverview();
  fireEvent.click(screen.getByText("列表"));
  const row = document.querySelector(".rw-record")!;
  fireEvent.click(row);
  expect(screen.getByText("选中资料")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("取消选择"));
  expectOverview();
  fireEvent.click(row);
  fireEvent.click(row);
  expectOverview();
});
it("filters the initial overview and excludes attributes and comparison-only relationships", () => {
  const b = board();
  b.world!.initial = [
    f,
    { ...f, id: "teacher", value: "师父", reverse: "徒弟" },
    { kind: "attribute", id: "job", name: "身份", subject: "p1", value: "队长" },
  ];
  b.events[0].changes!.push({ ...f, id: "later", value: "盟友", reverse: "盟友", phase: "after" });
  mount(b, { line: "main", tab: "graph" });
  fireEvent.click(screen.getByText("对比"));
  fireEvent.change(screen.getByLabelText("对比起点"), { target: { value: "e" } });
  const group = screen.getByLabelText("初始关系");
  expect(group.querySelectorAll("button")).toHaveLength(2);
  expect(group.textContent).toContain("师父 / 徒弟");
  expect(group.textContent).not.toMatch(/队长|盟友/);
  fireEvent.change(screen.getByLabelText("搜索关系"), { target: { value: "师父" } });
  expect(group.querySelectorAll("button")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("搜索关系"), { target: { value: "找不到" } });
  expect(group.textContent).toContain("当前筛选下没有初始关系");
});
it("keeps the step controls and phase field mounted for continuous navigation in both directions", () => {
  const b = board();
  b.world!.initial = [];
  mount(b, { line: "main", tab: "graph" });
  const prev = screen.getByLabelText("上一个变化事件") as HTMLButtonElement;
  const next = screen.getByLabelText("下一个变化事件") as HTMLButtonElement;
  const phase = screen.getByLabelText("查看阶段") as HTMLSelectElement;
  expect(prev.disabled).toBe(true);
  expect(phase.disabled).toBe(true);
  expect(screen.getByText("初始关系 · 0")).toBeTruthy();
  for (const [button, id] of [
    [next, "e"],
    [next, "reveal"],
    [prev, "e"],
    [prev, ""],
  ] as const) {
    fireEvent.click(button);
    expect(screen.getByLabelText("上一个变化事件")).toBe(prev);
    expect(screen.getByLabelText("下一个变化事件")).toBe(next);
    expect(screen.getByLabelText("查看阶段")).toBe(phase);
    expect(phase.disabled).toBe(!id);
    expect(next.disabled).toBe(id === "reveal");
    expect(prev.disabled).toBe(!id);
    expect((screen.getByLabelText("查看时点") as HTMLSelectElement).value).toBe(id);
    expect(document.querySelector<HTMLElement>(".rw-side")!.hidden).toBe(false);
  }
  fireEvent.click(screen.getByText("添加关系"));
  expect(screen.getByText("添加初始资料")).toBeTruthy();
});
it("keeps event context without a selection and labels each kind in both views", () => {
  const b = board();
  b.world!.secrets = [{ id: "s", title: "身世", content: "秘密", settingIds: [], eventIds: [] }];
  b.events[0].changes!.push({ id: "k", kind: "knowledge", target: "s", value: "线索", subject: "p0" });
  mount(b, { event: "e", tab: "list" });
  for (const scope of [".rw-record", ".rw-summary"]) {
    const labels = document.querySelectorAll(scope + " .rw-badge");
    expect(Array.from(labels, (el) => el.getAttribute("data-fact-kind"))).toEqual([
      "relation",
      "attribute",
      "knowledge",
    ]);
  }
  fireEvent.click(document.querySelector(".rw-record")!);
  expect(screen.getByText("选中资料")).toBeTruthy();
  fireEvent.click(screen.getByText("关系图"));
  expect(screen.queryByText("选中资料")).toBeNull();
  expect(screen.getByText("本次变化 · 3")).toBeTruthy();
  expect(document.querySelector<HTMLElement>(".rw-side")!.hidden).toBe(false);
});
it("offers a symmetric marriage preset without overriding existing project templates", () => {
  const b = board();
  const change = vi.fn();
  const form = () => <FactForm board={b} docs={docs} f={f} onChange={change} />;
  const { rerender } = render(form());
  const choose = () => fireEvent.change(screen.getByLabelText("常用关系"), { target: { value: "夫妻" } });
  choose();
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ value: "夫妻", reverse: "夫妻" }));
  b.world!.types = [{ name: "夫妻", reverse: "配偶" }];
  rerender(form());
  expect(screen.getAllByRole("option", { name: "夫妻" })).toHaveLength(1);
  choose();
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ value: "夫妻", reverse: "配偶" }));
});
it("labels an ended relationship even with an empty new value and preserves it until discard", () => {
  const save = vi.spyOn(timelineApi, "save");
  mount(board(), { event: "e", edit: true });
  const title = () => document.querySelector(".rw-item button[aria-expanded]")!;
  fireEvent.change(screen.getByLabelText("关系称谓"), { target: { value: "" } });
  expect(title().textContent).toContain("填写关系变化");
  fireEvent.click(screen.getByLabelText("结束关系"));
  expect(title().textContent).toContain("结束关系 · 阿禾 → 沈砚（伙伴）");
  fireEvent.click(title());
  expect(title().textContent).toContain("结束关系");
  fireEvent.click(screen.getByText("取消"));
  expect(document.activeElement).toBe(screen.getByText("继续编辑"));
  fireEvent.click(screen.getByText("继续编辑"));
  fireEvent.click(title());
  expect((screen.getByLabelText("结束关系") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByLabelText("结束关系"));
  expect(title().textContent).toContain("填写关系变化");
  fireEvent.click(screen.getByText("取消"));
  expect(screen.queryByText("请补全设定变化的对象与内容")).toBeNull();
  fireEvent.click(screen.getByText("放弃修改"));
  expect(screen.queryByText("继续编辑")).toBeNull();
  expect(screen.getByText("编辑变化")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
it("keeps conflict edges visible without treating them as ended or added", () => {
  const b = board();
  b.events[1].relations = [{ kind: "same", target: "e" }];
  b.events[1].start = "9";
  mount(b);
  fireEvent.click(screen.getByText("对比"));
  expect(document.querySelector('.rw-edge[data-delta="待核对"] text')?.textContent).toBe("待核对");
  expect(document.querySelector('.rw-edge[data-delta="结束"]')).toBeNull();
  fireEvent.click(screen.getByText("列表"));
  expect(document.querySelector('.rw-record[data-delta="待核对"]')?.textContent).toContain("阿禾 与 沈砚");
  expect(document.querySelector('.rw-record[data-delta="结束"]')).toBeNull();
  expect(screen.queryByText("核对 · 背叛 ↗")).toBeNull();
  fireEvent.click(document.querySelector('.rw-record[data-delta="待核对"]')!);
  expect(screen.getByText("核对 · 背叛 ↗")).toBeTruthy();
});
it("uses separate parallel lanes for forward, reciprocal and reverse relationships", () => {
  const b = board();
  b.world!.initial = [
    { ...f, value: "师父", reverse: "徒弟" },
    { ...f, id: "trust", value: "信任", reverse: "" },
    { ...f, id: "guard", subject: "p1", target: "p0", value: "暗中保护", reverse: "" },
  ];
  mount(b, { line: "main" });
  const edges = Array.from(document.querySelectorAll(".rw-edge"));
  expect(edges).toHaveLength(3);
  const y = edges.map((e) => Number(e.querySelector("rect")!.getAttribute("y"))).sort((a, b) => a - b);
  expect(y[1] - y[0]).toBeGreaterThan(24);
  expect(y[2] - y[1]).toBeGreaterThan(24);
  expect(edges[0].querySelector("path")!.getAttribute("marker-start")).toBeTruthy();
  expect(edges[2].querySelector("path")!.getAttribute("marker-end")).toBeTruthy();
});
it("counts initial proposal groups and only event proposals that carry changes", () => {
  const b = board();
  b.world!.pending = [{ id: "i", items: [f, { ...f, id: "second" }] }];
  b.pending = [0, 1, 2, 3].map((i) => ({
    id: String(i),
    base: "",
    event: i === 3 ? { ...b.events[1], changes: [] } : b.events[0],
  }));
  expect(relationCount(b)).toBe(4);
  mount(b);
  expect(screen.getByText("待确认 4")).toBeTruthy();
  b.world!.pending = [];
  expect(relationCount(b)).toBe(3);
});
it("shows a newly acquired item before standing relationships, but only at the matching phase", () => {
  const b = board();
  b.world!.initial = [
    f,
    { ...f, id: "y", value: "师父", reverse: "徒弟" },
    { id: "job", kind: "attribute", name: "职务", value: "见习", subject: "p0" },
  ];
  b.events[0].changes = [
    {
      kind: "attribute",
      id: "whistle",
      subject: "p0",
      name: "持有铜哨",
      value: "是",
      format: "boolean",
      phase: "during",
    },
    { ...f, id: "private", value: "机密", secretId: "s", phase: "during" },
  ];
  const at = (phase: string) =>
    cardState(
      b,
      new Map([["main", { point: { stamp: { timelineId: "main", eventId: "e", phase } } }]]) as any,
      "p0",
      docs,
    ).facts;
  expect(at("during")[0]).toContain("持有铜哨");
  expect(at("before").join("")).not.toContain("持有铜哨");
  expect(at("during").join("")).not.toContain("机密");
});
it("keeps format and options on an existing attribute and requires an explicit release", () => {
  const b = board();
  const role: Change = {
    kind: "attribute",
    id: "role",
    subject: "p0",
    name: "职务",
    value: "领航",
    format: "choice",
    options: ["见习", "领航"],
    secretId: "s",
  };
  b.world!.initial = [role];
  b.world!.secrets = [{ id: "s", title: "身份", content: "秘密", settingIds: [], eventIds: [] }];
  const change = vi.fn();
  render(<FactForm board={b} docs={docs} f={role} onChange={change} />);
  expect((screen.getByLabelText("属性类型") as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByLabelText("可选值") as HTMLInputElement).readOnly).toBe(true);
  fireEvent.click(screen.getByLabelText("从本次变化生效时解除保护"));
  expect(change.mock.calls[0][0]).toMatchObject({ reveal: true, secretId: undefined });
});
