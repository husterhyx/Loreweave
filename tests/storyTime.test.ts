// @vitest-environment jsdom
import { it, expect } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TimeAnchor, insertTime, pastedTime, trackTimeIds } from "../src/components/TimeAnchor";
import { documentCharacterCount, documentPreviewPayload } from "../src/lib/content-utils";
import {
  sharedChapter,
  storyTime,
  timeInputs,
  timesAt,
  parseTime,
  pastEvents,
  settingHistory,
  validValue,
  type Stamp,
} from "../src/lib/storyTime";
import { blank, type Board } from "../src/lib/timeline";
const board: Board = {
  revision: "",
  views: [],
  direct: false,
  pending: [],
  selected: "",
  events: [],
  clocks: ["A", "B"].map((id) => ({ name: id, id, mode: "day" })),
};
function stamp(id: string, endOf?: string): Stamp {
  return { id, name: id[0], timelineId: id[0], mode: "day", value: id.slice(1), endOf };
}
function chapter(id: string, stamps: Stamp[], timeMode = "continuous") {
  return {
    id,
    title: id,
    content: JSON.stringify({
      type: "doc",
      attrs: { timeMode },
      content: [
        { type: "paragraph", content: stamps.map((stamp) => ({ type: "timeAnchor", attrs: { stamp } })) },
      ],
    }),
  };
}
it("keeps the saved warning on both endpoints and confines it to the affected clock", () => {
  const events = ["letter", "bell"].map((id, i) => ({
    ...blank("A"), id, title: i ? "钟响" : "捡到信", timeConflict: true, timeConflictLines: ["A"],
    schedules: [
      { timelineId: "A", start: i ? "3" : "5", end: "", duration: "" },
      { timelineId: "B", start: i ? "6" : "2", end: "", duration: "" },
    ],
    relations: i ? [{ kind: "after" as const, target: "letter" }] : [],
  }));
  const marks = events.flatMap(({ id: eventId }, i) => ["A", "B"].map(line => ({
    ...stamp(line + (i + 1)), eventId,
  })));
  const docs = [chapter("1", marks), chapter("2", [])];
  const saved = storyTime(docs, { ...board, events });
  expect(saved.get("1")!.points.map(p => p.label)).toEqual([
    "关联事件存在时间冲突", "第 2 天 · 捡到信 · 进行中",
    "关联事件存在时间冲突", "第 6 天 · 钟响 · 进行中",
  ]);
  expect(saved.get("2")!.initial.get("A")!.point.warning).toContain("时间冲突");
  expect(saved.get("2")!.initial.get("B")!.point.warning).toBeUndefined();
  const corrected = events.map(({ timeConflict, timeConflictLines, ...e }) => ({
    ...e, schedules: e.schedules.map(s => e.id === "letter" && s.timelineId === "A" ? { ...s, start: "1" } : s),
  }));
  const fixed = storyTime(docs, { ...board, events: corrected });
  expect(fixed.get("1")!.points.every(p => !p.warning)).toBe(true);
  expect(fixed.get("2")!.initial.get("A")!.point.warning).toBeUndefined();
});
it("reuses a projection for plain edits only when the order, routes and anchor positions match", () => {
  const first = chapter("1", [stamp("A1")]), second = chapter("2", []);
  const select = timeInputs();
  const initial = select([first, second]);
  const raw = JSON.parse(first.content);
  const nodes = raw.content[0].content;
  const edit = () => ({ ...first, content: JSON.stringify(raw) });
  nodes.push({type:"text", text:"正文"});
  expect(select([edit(), second])).toBe(initial);
  nodes.unshift({type:"text",text:"开头"});
  const moved = select([edit(), second]);
  expect(moved).not.toBe(initial);
  nodes[2].marks = [{type:"storyRoute",attrs:{routeId:"留宿"}}];
  const routed = select([edit(), second]);
  expect(routed).not.toBe(moved);
  raw.attrs.timeMode = "independent";
  const independent = select([edit(), second]);
  expect(independent).not.toBe(routed);
  expect(select([second, edit()])).not.toBe(independent);
});

function scopedChapter(id: string, attrs: object, stamps: Stamp[] = []) {
  const d = chapter(id, stamps);
  return { ...d, content: JSON.stringify({ ...JSON.parse(d.content), attrs }) };
}
it("checks shared clocks independently and restores route-specific times after a common range", () => {
  const docs = [
    chapter("intro", [stamp("A1"), stamp("B2")]),
    scopedChapter("send", { routeId: "send" }, [{ ...stamp("A3"), detail: "23:59" }]),
    scopedChapter("keep", { routeId: "keep" }, [{ ...stamp("A4"), value: "3", detail: "23:58" }]),
    scopedChapter("both", { storyScope: { kind: "routes", ids: ["keep", "send"] } }, [
      { ...stamp("A5"), detail: "00:12" }, stamp("Ae", "A5"),
    ]),
  ];
  const path = (projectedRoute: string) => storyTime(docs, { ...board, projectedRoute }).get("both")!;
  const combined = sharedChapter(path(""), [path("keep"), path("send")]);
  expect(combined.initial.get("A")?.point.warning).toBe("时间因路线而异");
  expect(combined.states[0].get("A")?.point.label).toContain("00:12");
  expect(combined.states[0].get("A")?.previous?.warning).toBe("时间因路线而异");
  expect(combined.states[1].get("A")?.point.warning).toBe("时间因路线而异");
  for (const state of [combined.initial, ...combined.states]) {
    expect(state.get("B")?.point.stamp.id).toBe("B2");
    expect(state.get("B")?.point.warning).toBeUndefined();
  }
});
it("continues from the nearest common or matching chapter, including multi-route scopes", () => {
  const pier = scopedChapter("栈桥", { storyScope: { kind: "routes", ids: ["buy", "rush"] } }, [stamp("A9")]);
  const hall = scopedChapter("候船室", { routeId: "stay" });
  const shared = chapter("共用", [stamp("A1"), stamp("B2")]);
  const leave = scopedChapter("登船", { routeId: "buy" });
  const path = (projectedRoute: string, docs = [shared, pier, hall]) =>
    storyTime(docs, { ...board, projectedRoute });
  expect(path("stay", [pier, hall]).get(hall.id)!.initial.size).toBe(0);
  for (const route of ["stay", "buy", "rush", ""]) {
    const next = chapter("next", []);
    const initial = path(route, [shared, pier, next]).get(next.id)!.initial;
    expect(initial.get("A")!.point.docId).toBe(["buy", "rush"].includes(route) ? pier.id : shared.id);
    expect(initial.get("B")!.point.docId).toBe(shared.id);
  }
  const raw = storyTime([shared, pier, hall, leave, chapter("tail", [])], board);
  expect(raw.get(hall.id)!.initial.get("A")!.point.docId).toBe(shared.id);
  expect(raw.get(leave.id)!.initial.get("A")!.point.docId).toBe(pier.id);
  expect(raw.get("tail")!.initial.get("A")!.point.docId).toBe(shared.id);
  const select = timeInputs();
  const previous = select([pier, hall]);
  expect(select([scopedChapter("栈桥", { storyScope: { kind: "routes", ids: ["stay"] } }, [stamp("A9")]), hall])).not.toBe(previous);
});
it("skips a foreign reset and local branches without disturbing time ranges", () => {
  const first = chapter("first", [stamp("A1"), stamp("A5"), stamp("B2")]);
  const reset = scopedChapter("reset", { timeMode: "reset", storyScope: { kind: "routes", ids: ["buy","rush"] } });
  const mix = chapter("mix", [stamp("A9"), stamp("B8")]);
  const json = JSON.parse(mix.content);
  for (const [i, id] of ["buy", "stay"].entries()) {
    json.content[0].content[i].marks = [{ type: "storyRoute", attrs: { routeId: id } }];
  }
  mix.content = JSON.stringify(json);
  const end = scopedChapter("end", { routeId: "stay" }, [stamp("Ae", "A5")]);
  const view = storyTime([first, reset, mix, end], { ...board, projectedRoute: "stay" });
  expect(view.get("mix")!.points).toHaveLength(2);
  expect(view.get("end")!.initial.get("A")!.point.stamp.id).toBe("A5");
  expect(view.get("end")!.initial.get("B")!.point.stamp.id).toBe("B8");
  expect(timesAt(view.get("end"), 4).get("A")!.point.stamp.id).toBe("A1");
  expect(storyTime([first, reset, chapter("next", [])], { ...board, projectedRoute: "buy" }).get("next")!.initial.size).toBe(0);
});

it("inherits the selected route before an overriding scene, skipping the host chapter's clock", () => {
  const send = scopedChapter("蓝筒收信", { routeId: "send" }, [stamp("A1"), stamp("B2")]);
  const keep = scopedChapter("炉边留下信", { routeId: "keep" }, [stamp("A3")]);
  const routes = (id: string) => ({ kind: "routes", ids: [id] });
  const scene = { id: "post", storyScope: routes("send") };
  const anchor = (id: string) => ({ type: "timeAnchor", attrs: { stamp: stamp(id) } });
  for (const timeMode of ["continuous", "reset"]) {
    const doc = { id: "post", title: "回信", content: JSON.stringify({
      type: "doc", attrs: { routeId: "keep", timeMode }, content: [
        { type: "paragraph", content: [anchor("A4")] },
        { type: "paragraph", attrs: { sceneBoundary: scene }, content: [
          { type: "text", text: "寄信" }, { ...anchor("A5"), marks: [{ type: "storyRoute", attrs: { routeId: "keep" } }] },
        ] },
        { type: "paragraph", attrs: { sceneBoundary: { end: true } }, content: [anchor("B6")] },
      ],
    }) };
    const view = (projectedRoute: string) => storyTime([send, keep, doc], { ...board, projectedRoute }).get(doc.id)!;
    const projected = view("send");
    expect(projected.points).toHaveLength(3);
    expect(timesAt(projected, 5).get("A")?.point.docId).toBe("蓝筒收信");
    expect(timesAt(projected, 99).get("A")?.point.stamp.id).toBe("A1");
    expect(timesAt(projected, 99).get("B")?.point.stamp.id).toBe("B2");
    expect(timesAt(view("keep"), 5).get("A")?.point.stamp.id).toBe("A4");
    expect(timesAt(view("keep"), 99).get("A")?.point.stamp.id).toBe("A5");
  }
});

it("keeps common clocks open when only a branch ends them or adds a local common marker", () => {
  const first = chapter("first", [stamp("A1"), stamp("B2")]);
  const branch = scopedChapter("branch", { storyScope: { kind: "routes", ids: ["rush", "buy"] } },
    [stamp("Ae", "A1"), stamp("B9")]);
  const json = JSON.parse(branch.content);
  json.content[0].content[1].marks = [{ type: "storyRoute", attrs: { routeId: "" } }];
  branch.content = JSON.stringify(json);
  const docs = [first, branch, chapter("next", [])];
  const common = storyTime(docs, { ...board, projectedRoute: "" }).get("next")!.initial;
  expect(common.get("A")!.point.stamp.id).toBe("A1");
  expect(common.get("A")!.point.closedBy).toBeUndefined();
  expect(common.get("B")!.point.stamp.id).toBe("B9");
  expect(storyTime(docs, { ...board, projectedRoute: "buy" }).get("next")!.initial.has("A")).toBe(false);
});

it("inherits linear event-bound time only for a confirmed, active event", () => {
  const event = { ...blank("A"), id: "check" };
  const docs = [chapter("start", [stamp("A1")]),
    scopedChapter("event", { storyScope: { kind: "event", id: event.id } }, [stamp("A3")]),
    chapter("next", [])];
  const inherited = (extra: Partial<Board>) => storyTime(docs, { ...board, events: [event], ...extra })
    .get("next")!.initial.get("A")!.point.stamp.id;
  expect(inherited({})).toBe("A3");
  expect(inherited({ projectedRoute: "" })).toBe("A3");
  expect(inherited({ events: [] })).toBe("A1");
  expect(inherited({ events: [{ ...event, progress: "discarded" }] })).toBe("A1");
  expect(inherited({ uncertainEvents: ["check"] })).toBe("A1");
  expect(inherited({ excludedEvents: ["check"] })).toBe("A1");
});
it("inherits confirmed event and choice scopes only on matching routes", () => {
  const shared = chapter("shared", [stamp("A1"), stamp("B1")]);
  const decision = scopedChapter("choice", { storyScope: { kind: "node", id: "ticket", optionId: "buy" } }, [stamp("A2")]);
  const event = scopedChapter("event", { storyScope: { kind: "event", id: "check" } }, [stamp("B3")]);
  const pending = scopedChapter("pending", { routeId: "?" }, [stamp("A4")]);
  const docs = [shared, decision, event, pending, chapter("next", [])];
  for (const route of ["buy", "stay", ""]) {
    const projectedNodes = { choices: { ticket: route }, status: { ticket: "reached" as const } };
    const events = route === "buy" ? [{ ...blank("B"), id: "check" }] : [];
    const initial = storyTime(docs, { ...board, projectedRoute: route, projectedNodes, events }).get("next")!.initial;
    expect(initial.get("A")!.point.docId).toBe(route === "buy" ? "choice" : "shared");
    expect(initial.get("B")!.point.docId).toBe(route === "buy" ? "event" : "shared");
  }
});

it("keeps each clock, its origin and open range across chapters", () => {
  const docs = [
    chapter("3", [stamp("A60"), stamp("B1"), stamp("A5")]),
    chapter("side", [stamp("A100")], "independent"),
    chapter("4", [stamp("B2"), stamp("Ae", "A5")]),
    chapter("5", []),
    chapter("6", [stamp("B3")], "reset"),
    chapter("7", []),
  ];
  const r = storyTime(docs, board);
  const at = (doc: string, pos = 1) =>
    Array.from(timesAt(r.get(doc), pos).values()).map((x) => x.point.stamp.id);
  expect(at("3", 2)).toEqual(["A60"]);
  expect(at("4")).toEqual(["A5", "B1"]);
  expect(at("4", 2)).toEqual(["A5", "B2"]);
  expect(at("4", 3)).toEqual(["A60", "B2"]);
  expect(at("5")).toEqual(["A60", "B2"]);
  expect(r.get("5")!.initial.get("B")!.point.docId).toBe("4");
  expect(at("side")).toEqual([]);
  expect(at("6")).toEqual([]);
  expect(at("7")).toEqual(["B3"]);
});
it("warns on orphaned and overlapping pairs without popping a new switch", () => {
  const ch = storyTime(
    [
      chapter("a", [
        { ...stamp("A3"), paired: true },
        stamp("B1"),
        stamp("A2"),
        stamp("Ae", "A3"),
        stamp("Be", "B1"),
      ]),
    ],
    board,
  ).get("a")!;
  expect(ch.points.map((p) => !!p.warning)).toEqual([true, false, false, true, false]);
  expect([...timesAt(ch, 6).keys()]).toEqual(["A"]);
  expect(timesAt(ch, 6).get("A")?.point.stamp.id).toBe("A2");
});
it("resolves event changes and only shows justified past experiences", () => {
  const e = { ...blank("A"), participantIds: ["pilot"], id: "e", title: "点灯", start: "7" };
  const b = {
    ...board,
    events: [
      e,
      { ...e, id: "past", start: "2" },
      { ...e, id: "future", start: "8" },
      { ...e, id: "other", timelineId: "B", start: "1" },
    ],
  };
  const doc = chapter("c", [{ ...stamp("A5"), value: "原时间", eventId: "e", phase: "before" }]);
  const at = (b: Board) => timesAt(storyTime([doc], b).get("c"), 2);
  expect(at(b).get("A")?.point.label).toContain("第 7 天");
  expect(pastEvents(b, at(b), "pilot").map((e) => e.id)).toEqual(["past"]);
  expect(at(board).get("A")?.point.warning).toBeTruthy();
  expect(at(board).get("A")?.point.label).toBe("关联事件已失效");
  expect(at(board).get("A")?.point.stamp.value).toBe("原时间");
  expect(validValue("date", "2024-02-29")).toBe(true);
  expect(validValue("date", "2023-02-29")).toBe(false);
});
it("counts only time-supported history and prioritizes the chosen clock for the three preview rows", () => {
  const first = { ...blank("A"), id: "one", title: "出海", participantIds: ["pilot"], start: "1" };
  const b: Board = {
    ...board,
    events: [
      first,
      { ...first, id: "two", title: "归港", start: "2", documentIds: ["pilot"] },
      { ...first, id: "three", title: "点灯", start: "3", participantIds: [], placeId: "pilot" },
      { ...first, id: "four", title: "修灯", start: "4", participantIds: [], documentIds: ["pilot"] },
      { ...first, id: "ongoing", end: "8" },
      { ...first, id: "tie", start: "5" },
      { ...first, id: "unplanned", start: "" },
      { ...first, id: "conflict", timeConflict: true },
      { ...first, id: "discarded", progress: "discarded" },
      { ...first, id: "other", participantIds: ["someone"] },
      { ...first, id: "b", timelineId: "B", title: "回乡" },
    ],
  };
  const times = timesAt(storyTime([chapter("c", [stamp("A5"), stamp("B2")])], b).get("c"), 4);
  const history = settingHistory(b, times, "pilot", "A");
  expect(history.total).toBe(5);
  expect(history.recent.map((e) => e.id)).toEqual(["four", "three", "two"]);
  expect(history.groups.map((g) => g.events.map((e) => e.id))).toEqual([
    ["four", "three", "two", "one"],
    ["b"],
  ]);
  expect(settingHistory(b, times, "pilot", "B").recent.map((e) => e.id)).toEqual(["b", "four", "three"]);
  expect(settingHistory(b, new Map(), "pilot", "A").total).toBe(0);
  expect(b.events[0].id).toBe("one");
});

it("respects the event phase and suppresses history when its reference is invalid", () => {
  const anchor = { ...blank("A"), id: "anchor", title: "归港", participantIds: ["p"] };
  const earlier = {
    ...anchor,
    id: "earlier",
    title: "出海",
    relations: [{ kind: "before" as const, target: "anchor" }],
  };
  const b = { ...board, events: [earlier, anchor] };
  function at(phase: Stamp["phase"], data: Board) {
    const doc = chapter("d", [{ ...stamp("A5"), eventId: "anchor", phase }]);
    return settingHistory(data, timesAt(storyTime([doc], data).get("d"), 2), "p", "A");
  }
  expect(at("before", b).total).toBe(1);
  expect(at("during", b).total).toBe(1);
  expect(at("after", b).total).toBe(2);
  expect(at("after", { ...b, events: [earlier] }).total).toBe(0);
});

it("keeps rich text intact, remaps pasted pairs, and undoes a range in one step", () => {
  const editor = new Editor({ extensions: [StarterKit, TimeAnchor], content: "<p>⏰<b>月光</b>下</p>" });
  const raw = () => JSON.stringify(editor.getJSON());
  const initial = raw();
  expect(insertTime(editor, 2, 4, [stamp("A5")])).toBe(true);
  const marks = parseTime(raw()).marks;
  expect(marks.map((m) => m.pos)).toEqual([2, 5]);
  expect(documentCharacterCount(raw())).toEqual(documentCharacterCount(initial));
  expect(documentPreviewPayload(raw())).toEqual(documentPreviewPayload(initial));
  const slice = editor.state.doc.slice(2, 6);
  const copy = pastedTime(slice, true);
  expect(copy.content.firstChild?.attrs.stamp.id).not.toBe("A5");
  expect(copy.content.lastChild?.attrs.stamp.endOf).toBe(copy.content.firstChild?.attrs.stamp.id);
  expect(pastedTime(slice, false).content.childCount).toBe(1);
  editor.commands.undo();
  expect(raw()).toBe(initial);
  editor.commands.redo();
  expect(parseTime(raw()).marks).toEqual(marks);
  editor.destroy();
});

it("preserves cut identity only on the first paste and isolates a copied orphan", () => {
  const ed = new Editor({ extensions: [StarterKit, TimeAnchor], content: "<p>风铃响起</p>" });
  insertTime(ed, 1, 4, [stamp("A3")]);
  const { view } = ed;
  view.dom.dataset.timeBody = "true";
  view.dom.dataset.timeProject = "one";
  trackTimeIds(view.dom, () => new Set(parseTime(JSON.stringify(ed.getJSON())).marks.map((p) => p.stamp.id)));
  ed.commands.setTextSelection({ from: 1, to: 2 });
  const slice = ed.state.doc.slice(1, 2);
  const plugin = ed.state.plugins.find((p) => p.props.handleDOMEvents?.cut && p.props.transformPasted)!;
  plugin.props.handleDOMEvents!.cut!.call(plugin, view, new Event("cut") as ClipboardEvent);
  ed.commands.deleteSelection();
  const paste = () => plugin.props.transformPasted!.call(plugin, slice, view, false);
  expect(paste().content.firstChild!.attrs.stamp.id).toBe("A3");
  const copy = paste();
  expect(copy.content.firstChild!.attrs.stamp.id).not.toBe("A3");
  const source = chapter("a", [copy.content.firstChild!.attrs.stamp]);
  expect(storyTime([source], board).get("a")!.points[0].warning).toMatch(/缺少/);
  ed.destroy();
});
it("preserves time markers through rich clipboard HTML and keeps plain text clean", () => {
  const ed = new Editor({ extensions: [StarterKit, TimeAnchor], content: "<p>见面</p>" });
  insertTime(ed, 1, 2, [stamp("A3")]);
  const html = ed.getHTML();
  ed.commands.setContent(html);
  expect(parseTime(JSON.stringify(ed.getJSON())).marks.map((p) => p.stamp.id)[0]).toBe("A3");
  expect(ed.getText()).toBe("见面");
  ed.destroy();
});

it("does not split a code block or create a partial range at an invalid endpoint", () => {
  const editor = new Editor({
    extensions: [StarterKit, TimeAnchor],
    content: "<p>正文</p><pre><code>const n = 7</code></pre>",
  });
  const before = editor.getJSON();
  expect(insertTime(editor, 1, 7, [stamp("A1")])).toBe(false);
  expect(editor.getJSON()).toEqual(before);
  editor.destroy();
});

it("counts shared past events once and hides inconsistent or simultaneous experiences", () => {
  const both = {
    ...blank("A"),
    id: "x",
    title: "回家",
    participantIds: ["p"],
    schedules: [
      { timelineId: "A", start: "1", end: "", duration: "" },
      { timelineId: "B", start: "7", end: "", duration: "", at: "18:00" },
    ],
  };
  const b = { ...board, events: [both] };
  const history = (second: Stamp) =>
    settingHistory(b, timesAt(storyTime([chapter("d", [stamp("A3"), second])], b).get("d"), 4), "p", "B");
  const past = history({ ...stamp("B7"), detail: "19:00" });
  expect(past.total).toBe(1);
  expect(past.groups[0].events[0].start).toBe("7");
  expect(history({ ...stamp("B7"), detail: "17:00" })).toMatchObject({ total: 0, conflicts: 1 });
  const e = {
    ...blank("B"),
    title: "转身",
    id: "ref",
    participantIds: ["p"],
    relations: [{ kind: "same" as const, target: "x" }],
  };
  const grouped = { ...board, events: [both, e] };
  for (const phase of ["before", "during", "after"] as const) {
    const ch = storyTime([chapter("d", [{ ...stamp("B7"), eventId: "ref", phase }])], grouped);
    expect(settingHistory(grouped, timesAt(ch.get("d"), 3), "p", "B").total).toBe(phase === "after" ? 2 : 0);
  }
});

it("does not turn visual tie-breaks or free text into past experiences", () => {
  const past = (mode: "order" | "free", key: number) => {
    const local: Board = {
      ...board,
      clocks: [{ id: "A", name: "A", mode }],
      events: [
        { ...blank("A"), id: "past", sequence: key, participantIds: ["p"] },
        { ...blank("A"), id: "ref", sequence: 100 },
      ],
    };
    const ch = storyTime([chapter("d", [{ ...stamp("A3"), mode, eventId: "ref", phase: "before" }])], local);
    return pastEvents(local, timesAt(ch.get("d"), 3), "p").length;
  };
  expect(past("order", 50)).toBe(1);
  expect(past("order", 100)).toBe(0);
  expect(past("free", 50)).toBe(0);
});
