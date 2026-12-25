import { expect, it } from "vitest";
import { emptyStory } from "../src/lib/branches";
import { eventDeltas, eventImpact, impactIndex } from "../src/lib/eventImpact";
import { emptyWorld, type Change } from "../src/lib/relations";
import { blank, useSlots, type Board, type StoryEvent } from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

const day = (id: string, title: string, n: number): StoryEvent => ({
  ...blank("main"), id, title, start: String(n), revision: id + "-v1", progress: "written",
});
const found = { ...day("found", "发现信件", 1), people: ["门卫"], participantIds: ["guard"],
  sources: [{ documentId: "d", sourceRevision: "1", excerpt: "我看到过信。", state: "current" as const, role: "recall" as const }] };
const learned: Change = { id: "known", kind: "knowledge", subject: "reader", target: "secret", value: "知情" };
const told = { ...day("told", "告知", 2), changes: [learned],
  sources: [{ ...found.sources[0], excerpt: "你听说过吗？", role: "primary" as const }] };
const witness = day("witness", "作证", 3);
const board: Board = {
  clocks: [{ id: "main", name: "天数", mode: "day" }], revision: "v", selected: "", direct: false,
  events: [found, told, witness, { ...day("other", "无关的门卫", 5), people: ["门卫"] }], views: [], pending: [],
  world: { ...emptyWorld, secrets: [{ id: "secret", title: "信件下落", content: "不可展示全文", settingIds: [], eventIds: ["found"] }] },
};
const paragraph = (text: string, eventId?: string) => ({ type: "paragraph", content: [
  ...(eventId ? [{ type: "timeAnchor", attrs: { stamp: { id: "at-" + eventId, eventId, timelineId: "main", phase: "after" } } }] : []),
  { type: "text", text },
] });
const docs = [
  { id: "d", title: "证词", revision: "2", kind: "body", content: JSON.stringify({ type: "doc", content: [
    paragraph("我看到过信。", "witness"), paragraph("你听说过吗？", "told"), paragraph("我也认识门卫。"),
  ] }) },
  { id: "reader", title: "证人", kind: "setting", revision: "r" },
  { id: "guard", title: "门卫", kind: "setting", revision: "g" },
  { id: "guard2", title: "门卫", kind: "setting", revision: "g2" },
] as ProjectDocument[];
function preview(saved: StoryEvent, next: StoryEvent, b = board, documents = docs) {
  return eventImpact(b, documents, saved, next, eventDeltas(b, documents, saved, next));
}
it("links a new participant only by explicit evidence and keeps the project immutable", () => {
  const copy = structuredClone({ board, docs });
  const next = { ...found, people: [...found.people, "证人"], participantIds: ["guard", "reader"] };
  const report = preview(found, next);
  expect(report.expectedImpactDocuments).toEqual({ d: "2", guard: "g", reader: "r" });
  const result = JSON.stringify(report.rows);
  expect(result).toContain("我看到过信。");
  expect(result).toContain("你听说过吗？");
  expect(result).toContain("告知 · 发生后");
  expect(result).not.toMatch(/无关的门卫|我也认识门卫|不可展示全文/);
  expect({ board, docs }).toEqual(copy);
});
it("deduplicates a source and a moving anchor and separates independent testimony", () => {
  const next = { ...told, start: "4" };
  const time = eventDeltas(board, docs, told, next);
  expect(time).toEqual([{ label: "天数", line: "main", before: "第 2 天", after: "第 4 天" }]);
  const { rows } = preview(told, next);
  const passages = rows.filter(r => r.group === "原文");
  expect(passages).toHaveLength(2);
  expect(passages.find(p => p.title.endsWith("第 2 段"))!.reasons.join()).toMatch(/主要来源.*随本事件移动/);
  expect(passages.find(p => p.title.endsWith("第 1 段"))!.reasons.join()).toMatch(/回忆.*信件下落.*另有时间依据.*作证/);
});
it("keeps the chapter that supplies the telling time and does not infer an order across a time change", () => {
  const prior = { ...docs[0], id: "prev", title: "开庭", revision: "origin",
    content: JSON.stringify({ type: "doc", content: [paragraph("开始。", "witness")] }) };
  const next = { ...told, start: "5" };
  const body = { ...docs[0], content: "我看到过信。" };
  const report = preview(told, next, board, [prior, body]);
  expect(report.expectedImpactDocuments.prev).toBe("origin");
  expect(JSON.stringify(report.rows)).toContain("承接《开庭》");
  const split = paragraph("我看");
  split.content.push(...paragraph("到过信。", "witness").content);
  const mixed = { ...body, content: JSON.stringify({ type: "doc", content: [split] }) };
  const rows = preview(told, next, board, [mixed]).rows;
  expect(rows.some(row => row.uncertain && row.reasons.includes("回忆覆盖多个时点，请逐句核对"))).toBe(true);
  const branches = { ...emptyStory, routes: [{ id: "a", name: "另一种可能", choices: {} }] };
  const routed = preview(told, next, { ...board, branches }, [prior, body]);
  expect(JSON.stringify(routed.rows)).toContain("请按实际路线核对讲述时间");
  expect(JSON.stringify(routed.rows)).not.toContain("承接《开庭》");
});
it("uses the draft time or warns that the original anchor will be unavailable, even across chapters", () => {
  const prior = { ...docs[0], id: "prior", title: "信号", content: JSON.stringify({
    type: "doc", content: [paragraph("发出信号。", found.id)],
  }) };
  const body = { ...docs[0], content: "我看到过信。" };
  const b = { ...board, events: [found] };
  const compare = (draft: StoryEvent) => preview(found, draft, b, [prior, body]).rows.filter(r => r.group === "原文");
  const moved = compare({ ...found, start: "4" });
  const quote = moved.find(r => r.excerpts.includes("我看到过信。"))!;
  expect(quote.reasons.join()).toMatch(/讲述时点跟随本事件.*第 4 天.*承接《信号》/);
  expect(quote.reasons.join()).not.toContain("第 1 天");
  for (const before of [{ ...found, progress: "discarded" as const }, { ...found, ...useSlots([]) }]) {
    const restored = preview(before, found, { ...b, events: [before] }, [prior, body]);
    const reason = restored.rows.find(r => r.excerpts.includes("我看到过信。"))!.reasons.join();
    expect(reason).toMatch(/讲述时点跟随本事件.*第 1 天/);
    expect(reason).not.toMatch(/已失效|没有安排/);
  }
  for (const draft of [
    { ...found, ...useSlots([]) },
    { ...found, ...useSlots([{ timelineId: "main", start: "1", end: "", duration: "", position: "waiting" }]) },
    { ...found, start: "4", progress: "discarded" as const },
  ]) {
    const rows = compare(draft);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.uncertain).toBe(true);
      expect(row.reasons.join()).toMatch(draft.progress === "discarded" ? /失效/ : /不可用/);
      expect(row.reasons.join()).not.toMatch(/跟随本事件|随本事件移动|第 1 天/);
    }
    expect(rows.find(r => r.excerpts.includes("我看到过信。"))!.reasons.join()).toContain("《信号》");
  }
});
it("checks every clock when discarding an event, including discard without a schedule edit", () => {
  const saved = { ...day("signal", "发信", 1), ...useSlots(["main", "other"].map(timelineId =>
    ({ timelineId, start: "1", duration: "", end: "" }))) };
  const b: Board = { ...board, events: [saved], clocks: [...board.clocks, { id: "other", name: "次线", mode: "day" }] };
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "other-at", timelineId: "other", eventId: "signal" } } },
    { type: "text", text: "灯亮了。" },
  ] }] }) };
  const moved = { ...saved, ...useSlots([{ ...saved.schedules![0], start: "4" }, saved.schedules![1]]) };
  expect(preview(saved, moved, b, [body]).rows).toHaveLength(0);
  for (const next of [saved, moved]) {
    const draft = { ...next, progress: "discarded" as const };
    expect(eventDeltas(b, [body], saved, draft).some(c => c.after === "已废弃")).toBe(true);
    const report = preview(saved, draft, b, [body]);
    expect(report.rows[0].reasons.join()).toContain("失效");
    expect(report.rows[0].uncertain).toBe(true);
    expect(report.expectedImpactIndex.lines).toEqual([]);
    expect(impactIndex([], report.expectedImpactIndex).pages).not.toEqual(report.expectedImpactIndex.pages);
  }
});
it("only checks switches on the affected clock inside a single quote", () => {
  const b: Board = { ...board, clocks: [...board.clocks, { id: "side", name: "次线", mode: "day" }] };
  const check = (line: string) => {
    const block = paragraph("我看", "witness");
    const content = [...block.content, { type: "timeAnchor", attrs: { stamp: {
      id: "shift", timelineId: line, value: "9", mode: "day",
    } } }, { type: "text", text: "到过信。" }];
    const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [{ ...block, content }] }) };
    return preview(told, { ...told, start: "4" }, b, [body]).rows.find(r => r.excerpts.includes("我看到过信。"))!;
  };
  expect(check("main").reasons.join()).toContain("回忆覆盖多个时点");
  const side = check("side");
  expect(side.uncertain).toBeFalsy();
  expect(side.reasons.join()).toContain("第 3 天");
  expect(side.reasons.join()).not.toMatch(/多个时点|第 9 天/);
});
it("tracks continuity and anchor order without comparing ordinary prose or other clocks", () => {
  const mid = (mode: string, content: object[]) => ({ ...docs[0], id: "mid", content: JSON.stringify({
    type: "doc", attrs: { timeMode: mode }, content,
  }) });
  const a = paragraph("开庭", "witness"), b = paragraph("过渡", "found");
  const report = preview(told, { ...told, start: "4" }, board, [mid("continuous", [a, b]), ...docs]);
  const query = report.expectedImpactIndex;
  const index = (mode: string, blocks: object[]) => impactIndex([mid(mode, blocks), ...docs], query).pages;
  expect(index("continuous", [paragraph("另起一段。"), a, b])).toEqual(query.pages);
  expect(index("reset", [a, b])).not.toEqual(query.pages);
  expect(index("independent", [a, b])).not.toEqual(query.pages);
  expect(index("continuous", [b, a])).not.toEqual(query.pages);
  const other = { type: "paragraph", content: [{ type: "timeAnchor", attrs: {
    stamp: { id: "other", timelineId: "elsewhere", eventId: "told" },
  } }] };
  expect(index("continuous", [a, other, b])).toEqual(query.pages);
});
it("resolves direct and cross-chapter quotes from the draft's own assignments and surviving same relations", () => {
  const bell = day("bell", "钟声响起", 3);
  const link = { kind: "same" as const, target: bell.id };
  const slot = { timelineId: "main", start: "3", end: "", duration: "" };
  const inherited = { ...found, relations: [link], ...useSlots([{ ...slot, inheritedFrom: bell.id }]) };
  const prior = { ...docs[0], id: "prev", title: "上章", content: JSON.stringify({
    type: "doc", content: [paragraph("钟响。", found.id)],
  }) };
  const body = { ...docs[0], content: "我看到过信。" };
  const compare = (old: StoryEvent, draft: StoryEvent, other = bell) =>
    preview(old, draft, { ...board, events: [other, old] }, [prior, body]).rows.filter(r => r.group === "原文");
  const removed = { ...inherited, relations: [] };
  const unavailable = compare(inherited, removed);
  expect(unavailable).toHaveLength(2);
  for (const r of unavailable) {
    expect(r.uncertain).toBe(true);
    expect(r.reasons.join()).toContain("不可用");
    expect(r.reasons.join()).not.toMatch(/第 3 天|跟随本事件/);
  }
  const explicit = { ...inherited, ...useSlots([slot]) };
  const cases: [StoryEvent, StoryEvent, string][] = [
    [inherited, { ...removed, ...useSlots([{ ...slot, start: "6" }]) }, "第 6 天"],
    [explicit, { ...explicit, relations: [] }, "第 3 天"],
    [explicit, { ...explicit, ...useSlots([{ ...slot, start: "" }]) }, "第 3 天"],
  ];
  for (const [old, next, date] of cases) {
    const rows = compare(old, next);
    expect(rows.every(r => !r.uncertain)).toBe(true);
    const quote = rows.find(r => r.excerpts.includes("我看到过信。"))!;
    expect(quote.reasons.join()).toContain(date);
    expect(quote.reasons.join()).toContain("承接《上章》");
  }
});
it("replaces saved timeConflict flags on both the anchor and quote when a draft creates or fixes a conflict", () => {
  const bell = day("bell", "钟声响起", 3);
  const old = { ...found, start: "3", relations: [{ kind: "same" as const, target: bell.id }] };
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [
    paragraph("我看到过信。", found.id),
  ] }) };
  const compare = (saved: StoryEvent, draft: StoryEvent) => preview(saved, draft,
    { ...board, events: [{ ...bell, timeConflict: saved.timeConflict }, saved] }, [body])
    .rows.find(row => row.group === "原文")!;
  const bad = { ...old, start: "4" };
  const r = compare(old, bad);
  expect(r.uncertain).toBe(true);
  expect(r.reasons.join()).toMatch(/时间锚点.*冲突.*讲述时点.*冲突/);
  expect(r.reasons.join()).not.toMatch(/跟随本事件|随本事件移动|第 4 天/);
  const conflicted = { ...bad, timeConflict: true };
  for (const next of [{ ...conflicted, start: "3" }, { ...conflicted, relations: [] }]) {
    const row = compare(conflicted, next);
    expect(row.uncertain).toBeFalsy();
    expect(row.reasons.join()).not.toContain("冲突");
    expect(row.reasons.join()).toContain("第 " + next.start + " 天");
  }
});
it.each(["before", "after"] as const)("checks %s in either direction without borrowing unrelated conflicts", kind => {
  const opposite = kind === "before" ? "after" as const : "before" as const;
  const early = kind === "before";
  const peer = day("bell", "钟响", 3);
  const old = day("letter", "捡到信", early ? 1 : 5);
  const unrelated = day("other", "开门", 7);
  for (const incoming of [true, false]) {
    const saved: StoryEvent = { ...old, relations: incoming ? [] : [{ kind, target: peer.id }] };
    const other: StoryEvent = { ...peer, relations: [
      { kind: "after", target: unrelated.id }, ...(incoming ? [{ kind: opposite, target: old.id }] : []),
    ] };
    const check = (start: string, at = "", peerAt = "", external = true) => {
      const draft = { ...saved, start, at };
      const b = { ...board, events: [saved, { ...other, at: peerAt }, unrelated] };
      const times = Object.fromEntries(b.events.map(e => [e.id, { relations: e.relations,
        schedules: [{ timelineId: "main", start: e.id === old.id ? start : e.start, at: e.id === old.id ? at : e.at,
          duration: "", end: "" }], timeConflict: e.id === peer.id }]));
      return eventImpact(b, [], saved, draft, eventDeltas(b, [], saved, draft), external ? times : undefined);
    };
    for (const external of [true, false]) {
      expect(check(early ? "5" : "1", "", "", external).timeConflict).toBe(true);
      expect(check(early ? "2" : "4", "", "", external).timeConflict).toBe(false);
      expect(check("3", "", "09:30", external).timeConflict).toBe(false);
      expect(check("3", "09:30", "09:30", external).timeConflict).toBe(true);
      expect(check("3", early ? "08:00" : "10:00", "09:30", external).timeConflict).toBe(false);
    }
  }
});
it("limits reverse order warnings to the edited clocks, including calendar dates and quotes", () => {
  const slot = (timelineId: string, start: string) => ({ timelineId, start, duration: "", end: "" });
  const saved = { ...found, ...useSlots([slot("main", "1"), slot("date", "2026-03-03")]) };
  const linked = { ...witness, ...useSlots([slot("main", "3"), slot("date", "2026-03-02")]),
    relations: [{ kind: "after" as const, target: saved.id }], timeConflict: true };
  const b: Board = { ...board, events: [saved, linked],
    clocks: [...board.clocks, { id: "date", mode: "date", name: "公历" }] };
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [paragraph("我看到过信。", saved.id)] }) };
  const check = (main: string, date: string) => preview(saved,
    { ...saved, ...useSlots([slot("main", main), slot("date", date)]) }, b, [body]);
  expect(check("2", "2026-03-03").timeConflict).toBe(false);
  const next = { ...saved, ...useSlots([slot("main", "2"), slot("date", "2026-03-03")]) };
  const times = Object.fromEntries([next, linked].map(e => [e.id, {
    schedules: e.schedules!, relations: e.relations, timeConflict: true, timeConflictLines: ["date"],
  }]));
  const scoped = eventImpact(b, [body], saved, next, eventDeltas(b, [body], saved, next), times);
  expect(scoped.timeConflict).toBe(false);
  expect(scoped.rows.find(r => r.group === "原文")!.reasons.join()).not.toContain("时间冲突");
  expect(check("1", "2026-03-01").timeConflict).toBe(false);
  expect(check("1", "2026-03-04").timeConflict).toBe(true);
  const report = check("4", "2026-03-03");
  expect(report.timeConflict).toBe(true);
  expect(report.rows.find(r => r.group === "原文")!.reasons.join()).toMatch(/时间锚点.*时间冲突.*讲述时点.*时间冲突/);
});
it("tracks inherited and ambiguous simultaneous anchors, including passages with no source link", () => {
  const peer = { ...witness, title: "同时作证", relations: [{ kind: "same" as const, target: "told" }],
    ...useSlots([{ timelineId: "main", start: "2", end: "", duration: "", inheritedFrom: "told" }]) };
  const b = { ...board, events: [found, told, peer] };
  const prose = { ...docs[0], id: "extra", content: JSON.stringify({ type: "doc", content: [paragraph("独立正文。", "witness")] }) };
  const next = { ...told, start: "4" };
  const result = preview(told, next, b, [...docs, prose]);
  expect(result.expectedImpactDocuments.extra).toBe("2");
  const evidence = result.rows.find(r => r.excerpts.includes("我看到过信。"))!.reasons.join();
  expect(evidence).toMatch(/讲述时点.*跟随本事件.*同时作证/);
  expect(evidence).not.toContain("另有时间依据");
  expect(result.rows.find(r => r.excerpts.includes("独立正文。"))!.reasons.join()).toMatch(/同时作证.*继承/);
  const fixed = { ...peer, schedules: undefined, start: "2" };
  const uncertain = preview(told, next, { ...b, events: [found, told, fixed] }, [...docs, prose]);
  const row = uncertain.rows.find(r => r.excerpts.includes("我看到过信。"))!;
  expect(row.uncertain).toBe(true);
  expect(row.reasons.join()).not.toContain("另有时间依据");
  expect(row.reasons.join()).toContain("同时");
});
it("includes a peer's anchor when the edited event first joins its second clock", () => {
  const slot = (timelineId: string, start: string) => ({ timelineId, start, end: "", duration: "" });
  const signal = day("signal", "发出信号", 1);
  const light = { ...day("light", "举灯", 1), ...useSlots([slot("main", "1"), slot("other", "2")]),
    relations: [{ kind: "same" as const, target: signal.id }] };
  const b: Board = { ...board, clocks: [...board.clocks, { id: "other", name: "次线", mode: "day" }], events: [signal, light] };
  const paragraphOn = (timelineId: string, text: string) => ({ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "at-" + timelineId, timelineId, eventId: "light" } } },
    { type: "text", text },
  ] });
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [
    paragraphOn("main", "主线原文。"), paragraphOn("other", "灯亮了。"),
  ] }) };
  const next = { ...signal, ...useSlots([slot("main", "1"), slot("other", "4")]) };
  const report = preview(signal, next, b, [body]);
  const rows = report.rows.filter(r => r.group === "原文");
  expect(rows.map(r => r.excerpts)).toEqual([["灯亮了。"]]);
  expect(rows[0].uncertain).toBe(true);
  expect(report.expectedImpactIndex.peers).toEqual({ other: ["light"] });
  expect(report.expectedImpactDocuments.d).toBe("2");
  expect(preview(next, signal, { ...b, events: [next, light] }, [body]).rows.some(r => r.excerpts.includes("灯亮了。"))).toBe(true);
});
it("does not promise inheritance when a third simultaneous event fixes a conflicting date or time", () => {
  const same = (target: string) => ({ kind: "same" as const, target });
  const closed = { ...day("close", "关门", 2), at: "10:00", relations: [same(told.id)] };
  const peer = { ...witness, title: "举灯", relations: [same(closed.id)],
    ...useSlots([{ timelineId: "main", start: "2", at: "10:00", end: "", duration: "", inheritedFrom: told.id }]) };
  const saved = { ...told, at: "10:00" };
  const b = { ...board, events: [found, saved, peer, closed] };
  const quote = (draft: StoryEvent) => preview(saved, draft, b).rows.find(r => r.excerpts.includes("我看到过信。"))!;
  for (const draft of [{ ...saved, start: "4" }, { ...saved, at: "11:00" }]) {
    const row = quote(draft);
    expect(row.uncertain).toBe(true);
    expect(row.reasons.join()).toMatch(/讲述时点.*时间需核对/);
    expect(row.reasons.join()).not.toMatch(/继承本事件时间|跟随本事件|另有时间依据/);
  }
  expect(quote({ ...saved, duration: "一小时" }).reasons.join()).toContain("讲述时点通过同时事件跟随本事件");
});
it("shows explicit ordering constraints, nested rules and route overrides, without traversing further", () => {
  const b: Board = { ...board, events: [...board.events,
    { ...day("req", "验信", 6), requirement: { kind: "any", items: [{ kind: "event", eventId: "told" }] } },
    { ...day("last", "无关尾声", 7), relations: [{ kind: "after", target: "req" }] }],
    branches: { ...emptyStory, routes: [{ id: "r", name: "支线", choices: {} }],
      overrides: [{ routeId: "r", eventId: "told", timelineId: "main", start: "8" }],
      nodes: [{ kind: "condition", title: "知情分支", id: "n", groupId: "g",
        condition: { kind: "not", items: [{ kind: "fact", factId: "known" }] } }] } };
  const next = { ...told, ...useSlots([{ timelineId: "main", start: "3", duration: "", end: "", position: "after", relativeTo: "witness" }]) };
  expect(eventDeltas(b, docs, told, next)[0].after).toContain("「作证」之后");
  const result = JSON.stringify(preview(told, next, b).rows);
  for (const name of ["验信", "发生前要求", "支线", "排序参照", "知情分支"]) expect(result).toContain(name);
  expect(result).not.toContain("无关尾声");
});
it("does not certify a duplicate quote or confuse plain names with bindings", () => {
  const d = { ...docs[0], content: "我看到过信。\n我看到过信。" };
  const next = { ...found, participantIds: [] };
  const rows = preview(found, next, board, [d]).rows;
  const row = rows.find(r => r.excerpts.includes("我看到过信。"))!;
  expect(row.uncertain).toBe(true);
  expect(row.title).not.toContain("段");
  expect(eventDeltas(board, docs, found, next)[0].after).toBe("门卫（文字）");
  const changed = eventDeltas(board, docs, found, { ...found, participantIds: ["guard2"] })[0];
  expect(changed.before).not.toBe(changed.after);
});
it("includes only directly linked setup and payoff plans even without a body reference", () => {
  const patrol = day("patrol", "巡逻", 5);
  const flag = { ...docs[0], kind: "flag" as const, id: "key", title: "旧钥匙", revision: "k",
    content: JSON.stringify({ type: "doc", content: [
      { type: "flagPlan", attrs: { id: "a", eventId: "patrol", phase: "setup", title: "留下钥匙" } },
      { type: "flagPlan", attrs: { id: "b", eventId: "patrol", phase: "payoff", stage: true, title: "试开旧锁" } },
      { type: "flagPlan", attrs: { id: "c", eventId: "other", phase: "payoff", title: "无关回收" } },
    ] }) };
  const report = preview(patrol, { ...patrol, start: "9" }, { ...board, events: [patrol] }, [flag]);
  expect(report.rows).toHaveLength(2);
  const result = JSON.stringify(report.rows);
  for (const s of ["旧钥匙", "铺垫", "留下钥匙", "阶段回收", "试开旧锁"]) expect(result).toContain(s);
  expect(result).not.toContain("无关回收");
  expect(report.expectedImpactDocuments).toEqual({ key: "k" });
  expect(report.expectedImpactIndex.flags).toEqual(["key"]);
  expect(impactIndex([], report.expectedImpactIndex).flags).toEqual([]);
});
it("resolves two distinct quotes before grouping their evidence into one paragraph", () => {
  const saved = { ...found, sources: ["第二天。", "第三天。"].map(excerpt => ({ ...found.sources[0], excerpt })) };
  const block = paragraph("第二天。", "told");
  block.content.push(...paragraph("第三天。", "witness").content);
  const doc = { ...docs[0], content: JSON.stringify({ type: "doc", content: [block] }) };
  const report = preview(saved, { ...saved, start: "4" }, { ...board, events: [saved, { ...told, sources: [] }, witness] }, [doc]);
  const passages = report.rows.filter(r => r.group === "原文");
  expect(passages).toHaveLength(1);
  expect(passages[0].uncertain).toBeFalsy();
  expect(passages[0].reasons.some(r => /第二天。.*第 2 天/.test(r))).toBe(true);
  expect(passages[0].reasons.some(r => /第三天。.*第 3 天/.test(r))).toBe(true);
});
it("disambiguates names in both ordering and schedule deltas, using ids only as a fallback", () => {
  const a = day("patrol-a", "巡逻", 5), b = day("patrol-b", "巡逻", 9);
  const relative = (target: string) => ({ ...found, relations: [{ kind: "before" as const, target }],
    ...useSlots([{ timelineId: "main", start: "1", end: "", duration: "", position: "after", relativeTo: target }]) });
  const compare = (other: StoryEvent) => eventDeltas({ ...board, events: [found, a, other] }, docs, relative(a.id), relative(b.id));
  expect(compare(b)).toHaveLength(2);
  for (const c of compare(b)) {
    expect(c.before).toMatch(/巡逻.*天数.*第 5 天/);
    expect(c.after).toMatch(/巡逻.*天数.*第 9 天/);
    expect(c.before + c.after).not.toContain("patrol-");
  }
  for (const c of compare({ ...b, start: a.start })) {
    expect(c.before).toContain(a.id);
    expect(c.after).toContain(b.id);
  }
});
it("ignores a title-only edit and display-only order numbers but tracks removed schedules and simultaneous constraints", () => {
  const draft = { ...found, title: "新标题", sequence: 3 };
  expect(eventDeltas(board, docs, found, draft)).toHaveLength(0);
  expect(eventDeltas(board, docs, found, { ...draft, schedules: [] })[0].after).toBe("未关联");
  const link = { target: "told", kind: "same" as const };
  expect(eventDeltas(board, docs, found, { ...draft, relations: [link] })[0].after).toContain("同时发生");
});
