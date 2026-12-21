// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import { sceneHeaders, insertScene, reviseScene, endScene, goToScene } from "../src/components/SceneBoundary";
import { sceneAt, sceneIndex, chapterScenes, arrange, updateScene, type Scene } from "../src/lib/scenes";
import { sceneDetails, povCheck } from "../src/lib/sceneContext";
import { withLayout, layoutFor, preset, moduleNames } from "../src/components/Workbench";
import { initialProfile, projectTypes } from "../src/lib/memory";
import presets from "../src/lib/workbenchPresets.json";
import { atRoute } from "../src/components/RouteScope";
import { storyTime, bodyTime, timesAt } from "../src/lib/storyTime";
import { documentCharacterCount } from "../src/lib/content-utils";
import type { ProjectDocument } from "../src/lib/project-api";
import { blank, type Board } from "../src/lib/timeline";
import { emptyWorld } from "../src/lib/relations";

const scene: Scene = {
  id: "s",
  title: "夜里的敲门声",
  stage: "draft",
  storyScope: { kind: "routes", ids: ["cold"] },
};
const para = (text: string, s?: Scene | { end: true }): JSONContent => ({
  type: "paragraph",
  attrs: s ? { sceneBoundary: s } : undefined,
  content: [{ type: "text", text }],
});
const doc = (id: string, blocks: JSONContent[], routeId = ""): ProjectDocument => ({
  id,
  title: id,
  kind: "body",
  directoryId: null,
  sortOrder: 0,
  icon: "",
  iconColor: "",
  revision: "v1",
  updatedAt: "",
  content: JSON.stringify({ type: "doc", attrs: { routeId }, content: blocks }),
});
let ed: Editor;
const open = (d: ProjectDocument) => {
  ed = new Editor({ extensions: readingExtensions(), content: JSON.parse(d.content) });
  ed.registerPlugin(sceneHeaders());
  return ed;
};
afterEach(() => ed?.destroy());

it("offers the same complete workbench presets in the desktop picker and MCP", () => {
  expect(Object.keys(presets).sort()).toEqual(Object.keys(projectTypes).sort());
  for (const type of Object.keys(projectTypes) as (keyof typeof projectTypes)[]) {
    const saved = presets[type];
    expect([...saved.order].sort()).toEqual(Object.keys(moduleNames).sort());
    expect(preset(type)).toEqual(saved);
    expect(layoutFor({ ...initialProfile, projectType: type, modules: { workbench: saved } })).toEqual(saved);
  }
  expect(preset("custom")).toEqual(preset("general"));
  for (const kind of ["screen", "animation", "comic"] as const) {
    expect(preset(kind).order.slice(0, 2)).toEqual(["scenes", "timeline"]);
    expect(preset(kind).hidden).toEqual(["branches"]);
  }
});

it("keeps every entry for old projects, customizes defaults without altering unknown profile settings", () => {
  expect(layoutFor({ ...initialProfile, projectType: "novel" }).hidden).toEqual([]);
  const p = withLayout({ ...initialProfile, modules: { unrelated: 1 }, projectType: "game" });
  expect(layoutFor(p).order.slice(0, 2)).toEqual(["branches", "scenes"]);
  expect(p.modules.unrelated).toBe(1);
  expect(preset("novel").hidden).toContain("branches");
  const bad = {
    ...p,
    modules: { workbench: { order: ["timeline", "timeline", "future"], hidden: ["invalid", "memory"] } },
  };
  expect(layoutFor(bad).order[0]).toBe("timeline");
  expect(new Set(layoutFor(bad).order).size).toBe(layoutFor(bad).order.length);
  expect(layoutFor(bad).hidden).toEqual(["memory"]);
});
it("selection marks whole paragraphs and removing a scene leaves the text untouched", () => {
  const d = doc("a", [para("一"), para("二"), para("三"), para("四")]);
  const editor = open(d);
  editor.commands.setTextSelection({ from: 4, to: 8 });
  insertScene(editor, scene);
  expect(sceneIndex(editor.state.doc).ranges).toEqual([{ scene, start: 1, end: 3 }]);
  expect(sceneAt(editor.state.doc, 10)).toBeUndefined();
  expect(documentCharacterCount(JSON.stringify(editor.getJSON()))).toBe(documentCharacterCount(d.content));
  expect(editor.getHTML()).not.toContain(scene.title);
  expect(editor.view.dom.querySelectorAll(".sc-header")).toHaveLength(1);
  expect(goToScene(editor, scene.id)).toBe(true);
  expect(atRoute(editor)).toBe("cold");
  reviseScene(editor, "s", null);
  expect(editor.getText().replaceAll("\n", "")).toBe("一二三四");
  expect(sceneIndex(editor.state.doc).ranges).toEqual([]);
  expect(editor.commands.undo()).toBe(true);
  expect(sceneIndex(editor.state.doc).ranges).toHaveLength(1);
});
it("shortening a scene leaves the following free paragraphs available to mark together", () => {
  const editor = open(doc("a", [para("一", scene), para("二"), para("三"), para("四", { end: true })]));
  editor.commands.setTextSelection(1);
  endScene(editor, sceneIndex(editor.state.doc).ranges[0]);
  expect(editor.state.doc.child(3).attrs.sceneBoundary).toBeNull();
  editor.commands.setTextSelection({ from: 4, to: 11 });
  insertScene(editor, { ...scene, id: "second" });
  expect(sceneIndex(editor.state.doc).ranges.map((r) => [r.start, r.end])).toEqual([
    [0, 1],
    [1, 4],
  ]);
});
it("supports a manual end without resetting time and refuses overlapping ranges", () => {
  const editor = open(doc("a", [para("一", scene), para("二"), para("三")]));
  editor.commands.setTextSelection(1);
  endScene(editor, sceneIndex(editor.state.doc).ranges[0]);
  expect(sceneIndex(editor.state.doc).ranges[0].end).toBe(1);
  editor.commands.setTextSelection(7);
  insertScene(editor, { ...scene, id: "s2" });
  editor.commands.setTextSelection({ from: 4, to: 8 });
  expect(() => insertScene(editor, { ...scene, id: "s3" })).toThrow(/跨越/);
});
it("keeps a single stable boundary across paragraph splits, heading toggles and undo", () => {
  const editor = open(doc("a", [para("一二三", scene), para("四")]));
  editor.commands.setTextSelection(2);
  editor.commands.splitBlock();
  expect(sceneIndex(editor.state.doc).ranges).toEqual([{ scene, start: 0, end: 3 }]);
  editor.commands.setTextSelection(1);
  editor.commands.toggleHeading({ level: 2 });
  expect(sceneAt(editor.state.doc, 1)?.scene.id).toBe(scene.id);
  editor.commands.toggleBulletList();
  expect(sceneAt(editor.state.doc, 1)?.scene.id).toBe(scene.id);
  editor.commands.toggleBulletList();
  expect(sceneAt(editor.state.doc, 1)?.scene.id).toBe(scene.id);
});
it.each(["blockquote", "bulletList"])(
  "does not move a start or end into earlier text when wrapping a %s",
  (type) => {
    const editor = open(doc("a", [para("甲"), para("乙", scene), para("丙"), para("丁", { end: true })]));
    const before = editor.getJSON();
    for (const from of [1, 7]) {
      editor.commands.setTextSelection({ from, to: from + 4 });
      if (type === "blockquote") editor.commands.toggleBlockquote();
      else editor.commands.toggleBulletList();
      expect(editor.getJSON()).toEqual(before);
    }
    editor.commands.setTextSelection({ from: 4, to: 8 });
    if (type === "blockquote") editor.commands.toggleBlockquote();
    else editor.commands.toggleBulletList();
    expect(editor.state.doc.child(1).type.name).toBe(type);
    expect(sceneIndex(editor.state.doc).ranges).toEqual([{ scene, start: 1, end: 2 }]);
  },
);
it("uses local overrides above scene scope above document and clears inherited range at next scene", () => {
  const p = para("暖");
  p.content![0].marks = [{ type: "storyRoute", attrs: { routeId: "warm" } }];
  const editor = open(
    doc(
      "a",
      [
        para("甲", scene),
        p,
        para("乙", { ...scene, id: "other", storyScope: { kind: "common" } }),
        para("丙", { end: true }),
      ],
      "base",
    ),
  );
  expect([1, 4, 7, 10].map((pos) => atRoute(editor, pos))).toEqual(["cold", "warm", "", "base"]);
});
it("projects scene clocks per route without emitting markers or resetting ordinary scene starts", () => {
  const clock = (id: string) => ({
    type: "timeAnchor",
    attrs: { stamp: { id, timelineId: "line", mode: "free", value: id } },
  });
  const once = para("甲");
  once.content!.unshift(clock("shared"));
  const twice = para("乙");
  twice.content!.unshift(clock("cold"));
  const d = doc("a", [once, para("冰", scene), twice, para("雪", { end: true })]);
  const next = doc("b", [para("乙")], "cold"),
    other = doc("c", [para("丙")], "warm");
  const state = storyTime([d, next, other]);
  expect(bodyTime(d).localRoutes.has("cold")).toBe(true);
  expect(timesAt(state.get(next.id), 1).get("line")?.point.stamp.id).toBe("cold");
  expect(timesAt(state.get(other.id), 1).get("line")?.point.stamp.id).toBe("shared");
});
it("moves precisely the source block range, including the original positions of flags and anchors", () => {
  const from = doc("a", [para("自由文字"), para("一", scene), para("二"), para("三", { end: true })]);
  const to = doc("b", [para("保留"), para("四", { ...scene, id: "last" })]);
  const mutation = arrange({ from, to, scene, before: "last" });
  expect(mutation.changes.map((c) => c.blocks.map((b) => b.source + ":" + b.index))).toEqual([
    ["b:0", "a:1", "a:2", "b:1"],
    ["a:0", "a:3"],
  ]);
  expect(mutation.changes[0].blocks[1].boundary).toEqual(scene);
  expect(arrange({ scene, to }).plan?.before).toEqual(scene);
  expect(updateScene(from, { ...scene, title: "修改" }).changes[0].blocks[1].boundary).toMatchObject({
    title: "修改",
    id: "s",
  });
  expect(() => arrange({ from, to: { ...to, kind: "note" }, scene })).toThrow();
  const one = doc("c", [para("甲", scene), para("乙", { ...scene, id: "other" })]);
  expect(arrange({ from: one, to: one, scene }).changes[0].blocks.map((b) => b.index)).toEqual([1, 0]);
});
it("separates plans, anchored events and unique sources, and checks only linked secrets at the selected moment", () => {
  const p = para("旧钥匙", { ...scene, events: ["plan"] });
  p.content!.push(
    { type: "timeAnchor", attrs: { stamp: { eventId: "lit" } } },
    { type: "flagToken", attrs: { targetId: "flag", phase: "setup" } },
  );
  const docA = doc("d", [p, para("尾声", { end: true })]);
  const board = {
    events: ["plan", "lit", "third"].map((id) => ({
      ...blank("line"),
      id,
      title: id,
      sources: id === "third" ? [{ documentId: "d", role: "mention", excerpt: "旧钥匙" }] : [],
    })),
    clocks: [],
    world: {
      ...emptyWorld,
      secrets: [{ id: "secret", title: "身份", eventIds: ["lit"] }],
      initial: [{ kind: "knowledge", id: "knowledge", subject: "c", target: "secret", value: "线索" }],
    },
  } as Board;
  const details = sceneDetails(docA, chapterScenes(docA)[0], board);
  expect(details.events.map((e) => e.via)).toEqual(["计划", "时间锚点", "提及"]);
  expect(details.flags[0].phase).toBe("铺垫");
  const pov = { ...scene, pov: "c", view: "limited" as const };
  expect(povCheck(pov, board, new Map(), details.anchors)[0].label).toBe("待核对");
  expect(
    povCheck(
      pov,
      board,
      new Map([["line", { point: { stamp: { timelineId: "line" } } } as never]]),
      details.anchors,
    )[0].label,
  ).toBe("仅有线索");
  expect(povCheck({ ...pov, view: "all" }, board, new Map(), details.anchors)).toEqual([]);
});
