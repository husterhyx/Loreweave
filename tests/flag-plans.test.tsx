// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Slice } from "@tiptap/pm/model";
import { FlagToken, FlagReference } from "../src/components/FlagReference";
import { StoryRoute } from "../src/components/RouteScope";
import { FlagInspector } from "../src/components/FlagInspector";
import {
  replaceMarker,
  flagClipboard,
  copyFlags,
  insertMarker,
  setupOptions,
  isStage,
  payoffUsage,
  planUsagePlugin,
  planUsageKey,
  occurrences,
  readPlans,
  savePlan,
  type Plan,
} from "../src/lib/flagPlans";
import { FlagPlan } from "../src/lib/flagPlans";
import type { ProjectDocument } from "../src/lib/project-api";
import type { Board } from "../src/lib/timeline";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
let editor: Editor;
function create(content: object[] = [{ type: "paragraph" }]) {
  editor = new Editor({
    extensions: [StarterKit, FlagReference, FlagToken, FlagPlan, StoryRoute],
    content: { type: "doc", content },
  });
  return editor;
}
afterEach(() => {
  cleanup();
  editor?.destroy();
  vi.clearAllMocks();
});
const setup: Plan = { id: "key", phase: "setup", title: "两道刻痕" };
it("round-trips inherited and explicit payoff stages without changing the plan", () => {
  const plan: Plan = { id: "door", title: "开门", phase: "payoff", stage: true };
  const markers = [{ stage: false }, { stage: false, stageExplicit: true }, { stage: true }];
  create([{ type: "paragraph", content: markers.map((attrs, i) => ({
    type: "flagToken",
    attrs: { phase: "payoff", planId: plan.id, tokenId: "p" + i, targetId: "flag", ...attrs },
  })) }]);
  editor.commands.setContent(editor.getHTML());
  const hits = occurrences("chapter", JSON.stringify(editor.getJSON()));
  expect(hits.map(h => isStage(h, plan))).toEqual([true, false, true]);
  expect(hits.map(h => isStage(h, { ...plan, stage: false }))).toEqual([false, false, true]);
  expect(payoffUsage(plan, hits)).toBe("正文中阶段回收 2 次、最终回收 1 次");
  expect(payoffUsage(plan, [hits[0]])).toBe("");
  expect(payoffUsage(setup, hits)).toBe("");
});
it("shows counts and related names in the notebook without writing them to the manuscript", () => {
  const payoff = { id: "door", title: "开门", phase: "payoff", setupIds: ["key"] };
  create([
    { type: "flagPlan", attrs: { ...setup, settingId: "place", leaves: [{ routeId: "*", reason: "" }] } },
    { type: "flagPlan", attrs: payoff },
  ]);
  const before = editor.getJSON();
  const hits = occurrences("chapter", JSON.stringify({
    type: "doc",
    content: ["1", "2"].map(tokenId => ({
      type: "flagToken", attrs: { tokenId, phase: "setup", planId: "key", targetId: "f" },
    })),
  }));
  editor.registerPlugin(planUsagePlugin(hits, [{ id: "place", kind: "setting", title: "旅店" } as ProjectDocument]));
  const card = (id: string) => editor.view.dom.querySelector('[data-flag-plan="' + id + '"]')!.textContent;
  expect(card("key")).toContain("已出现 2 次");
  expect(card("key")).toContain("留白 全部路线");
  expect(card("key")).toContain("设定 旅店");
  expect(card("door")).toContain("尚未写入");
  expect(card("door")).toContain("回应 两道刻痕");
  expect(editor.getJSON()).toEqual(before);
  expect(editor.getHTML()).not.toContain("已出现");
  editor.unregisterPlugin(planUsageKey);
  expect(card("key")).not.toContain("已出现");
});
it("edits a plan where it was written and remaps internal IDs on paste", () => {
  create([
    { type: "paragraph", content: [{ type: "text", text: "自由构思" }] },
    { type: "flagPlan", attrs: setup },
    { type: "flagPlan", attrs: { phase: "payoff", id: "door", setupIds: ["key", "elsewhere"], stage: true } },
  ]);
  expect(savePlan(editor, { ...setup, note: "在旅客的钥匙柄上" }, true)).toBe(true);
  expect(editor.getJSON().content![0].content![0].text).toBe("自由构思");
  const original = new Slice(editor.state.doc.content, 0, 0);
  const paste = copyFlags(original, true);
  expect(paste.content.child(1).attrs.id).not.toBe("key");
  expect(paste.content.child(1).attrs.note).toBe("在旅客的钥匙柄上");
  expect(paste.content.child(2).attrs.setupIds).toEqual([paste.content.child(1).attrs.id, "elsewhere"]);
  const body = copyFlags(original, false);
  expect(body.content.firstChild?.textContent).toBe("自由构思");
  body.content.forEach((n) => expect(n.type.name).not.toBe("flagPlan"));
});
it("keeps plan IDs for moves and a single cut but never duplicates them after undo", () => {
  create([{ type: "flagPlan", attrs: setup }]);
  const clip = flagClipboard(),
    doc = editor.state.doc;
  const original = new Slice(doc.content, 0, 0);
  const paste = (target = doc, drag = false) =>
    clip.paste(original, target, true, drag).content.firstChild!.attrs.id;
  clip.drop(false);
  expect(paste(doc, true)).toBe("key");
  clip.drop(true);
  expect(paste(doc, true)).not.toBe("key");
  clip.cut(original);
  expect(paste()).not.toBe("key");
  clip.cut(original);
  const empty = doc.type.createAndFill()!;
  expect(paste(empty)).toBe("key");
  expect(paste(empty)).not.toBe("key");
});
it("uses PM positions for visible text, repeated markers and local scope", () => {
  create([
    {
      type: "paragraph",
      content: [
        { type: "text", text: "🌲甲", marks: [{ type: "storyRoute", attrs: { routeId: "warm" } }] },
        { type: "text", text: "乙" },
      ],
    },
  ]);
  editor.commands.setTextSelection(4);
  const attrs = { phase: "setup" as const, tokenId: "a", targetId: "flag", title: "钥匙", planId: "key" };
  insertMarker(editor, attrs);
  expect(editor.getJSON().content![0].content![1].marks?.[0].attrs?.routeId).toBe("warm");
  insertMarker(editor, { ...attrs, tokenId: "b" }, "chapter");
  const body = JSON.stringify(editor.getJSON());
  expect(occurrences("a", body, 3)).toHaveLength(0);
  expect(occurrences("a", body, 4)).toHaveLength(1);
  const all = occurrences("a", body);
  expect(all).toHaveLength(2);
  expect(setupOptions([setup], all, [])).toHaveLength(1);
  expect(editor.getJSON().content![0].content![2].marks).toBeUndefined();
});
it("repairs one explicitly selected old mark without deleting or reformatting its text", () => {
  create([
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "铜铃",
          marks: [{ type: "bold" }, { type: "flagReference", attrs: { targetId: "flag" } }],
        },
      ],
    },
  ]);
  const hits = () => occurrences("a", JSON.stringify(editor.getJSON()));
  expect(hits()[0].tokenId).toBe("");
  expect(
    replaceMarker(editor, hits()[0], { tokenId: "new", phase: "setup", title: "约定", targetId: "flag" }),
  ).toBe(true);
  expect(hits().map((h) => h.tokenId)).toEqual(["new"]);
  expect(editor.getJSON().content![0].content![0]).toEqual({
    type: "text",
    text: "铜铃",
    marks: [{ type: "bold" }],
  });
  editor.commands.undo();
  expect(hits()[0].tokenId).toBe("");
});
it("creates a rich Flag plan, compares routes and records a scoped leave", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const r = (args as { request: { routeId: string } }).request.routeId;
    const visible = r === "warm";
    return {
      reports: {
        flag: {
          status: visible ? "open" : "absent",
          pending: +visible,
          resolved: 0,
          deferred: 0,
          items: visible
            ? [{ key: "key", tokenId: "a", phase: "setup", documentId: "a", status: "open" }]
            : [],
        },
      },
    };
  });
  create([{ type: "paragraph" }, { type: "flagPlan", attrs: setup }]);
  const active = {
    id: "flag",
    kind: "flag",
    title: "旧钥匙",
    content: JSON.stringify(editor.getJSON()),
  } as ProjectDocument;
  const board = {
    branches: {
      routes: [
        { id: "warm", name: "灯火长明" },
        { id: "cold", name: "雪夜归途" },
      ],
    },
  } as Board;
  const source = {
    id: "a",
    kind: "body",
    title: "第一章",
    content: JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "flagToken", attrs: { tokenId: "a", planId: "key", targetId: "flag", phase: "setup" } },
          ],
        },
      ],
    }),
  } as ProjectDocument;
  const countHost = document.createElement("span");
  render(
    <FlagInspector
      countHost={countHost}
      projectId="p"
      docs={[active, source]}
      chapters={[source]}
      editor={editor}
      active={active}
      saved={0}
      navigate={vi.fn()}
      focus={vi.fn()}
      board={board}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "路线对照" }));
  await screen.findByText("已核对 2 / 2 条命名路线");
  fireEvent.click(screen.getByRole("button", { name: "—" }));
  expect((screen.getByLabelText("核对路线") as HTMLSelectElement).value).toBe("cold");
  await waitFor(() => expect(countHost.textContent).toContain("雪夜归途 · 已回收 0 · 待交代 0 · 留白 0"));
  fireEvent.change(screen.getByLabelText("核对路线"), { target: { value: "warm" } });
  await waitFor(() => expect(countHost.textContent).toContain("灯火长明 · 已回收 0 · 待交代 1 · 留白 0"));
  fireEvent.click(await screen.findByRole("button", { name: "有意留白" }));
  fireEvent.change(screen.getByLabelText("留白原因（可选）"), { target: { value: "等续作" } });
  fireEvent.click(screen.getByRole("button", { name: "确认留白" }));
  expect(readPlans(JSON.stringify(editor.getJSON()))[0].leaves).toEqual([
    { routeId: "warm", reason: "等续作" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "回收" }));
  fireEvent.change(screen.getByLabelText("短标题"), { target: { value: "七号房" } });
  fireEvent.change(screen.getByLabelText("默认回收程度"), { target: { value: "stage" } });
  fireEvent.click(screen.getByText("全部选择"));
  fireEvent.click(screen.getByRole("button", { name: "插入计划块" }));
  await waitFor(() =>
    expect(readPlans(JSON.stringify(editor.getJSON()))).toContainEqual(
      expect.objectContaining({ title: "七号房", stage: true, setupIds: ["key"] }),
    ),
  );
});
