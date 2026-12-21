// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { emptyStory } from "../src/lib/branches";
import { blank, type Board } from "../src/lib/timeline";
import { checkLocal, checkPassages } from "../src/lib/reviews";
import { matrix, initialView, grouped, mergeEvent, type Inspection, type Issue } from "../src/lib/audit";
import type { ProjectDocument } from "../src/lib/project-api";
import AuditPanel from "../src/components/AuditPanel";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const b: Board = {
  clocks: [{ id: "day", name: "营业日", mode: "day" }],
  events: [
    {
      ...blank("day"),
      id: "gate",
      title: "开门",
      start: "2",
      changes: [{ kind: "attribute", subject: "owner", name: "钥匙", value: "是", id: "key" }],
    },
  ],
  branches: {
    ...emptyStory,
    routes: [
      { id: "a", name: "长明", choices: {} },
      { id: "b", name: "归途", choices: {} },
    ],
    nodes: [
      { id: "join", kind: "merge", groupId: "g", title: "雪夜" },
      { id: "gate", kind: "event", groupId: "g", title: "开门", eventId: "gate" },
    ],
    links: [{ from: "join", to: "gate" }],
  },
  revision: "1",
  selected: "",
  views: [],
  pending: [],
  direct: false,
};
const result: Inspection = {
  revision: "1",
  incomplete: [],
  finished: [],
  items: [],
  lanes: ["a", "b"].map((id) => ({
    routeId: id,
    finished: false,
    incomplete: false,
    status: "reached",
    facts: [
      {
        id: "key",
        kind: "attribute",
        subject: "owner",
        name: "钥匙",
        value: id === "a" ? "是" : "否",
        eventId: id === "a" ? "gate" : undefined,
      },
    ],
  })),
};
const docs = [{ id: "owner", kind: "setting", title: "掌柜", content: "" } as ProjectDocument];
const names = new Map([["owner", "掌柜"]]);
it("keeps differences, unknowns and structural omissions separate", () => {
  expect(mergeEvent(b.branches!, "join")).toBe("gate");
  const rows = matrix(result, b, names, initialView);
  expect(rows.filter((row) => row.diff).map((row) => row.name)).toEqual(["掌柜 · 钥匙"]);
  expect(rows.some((row) => row.check)).toBe(false);
  const next = structuredClone(result);
  next.lanes[0].status = "unknown";
  next.lanes[1].status = "skipped";
  expect(matrix(next, b, names, initialView)[1].cells.map((c) => c.text)).toEqual(["时点未定", "未经过"]);
});
it("marks a failed requirement on the relevant fact, keeping the clock for time issues", () => {
  const report = structuredClone(result);
  const item: Issue = {
    kind: "requirement",
    routeId: "b",
    issueId: "missing",
    level: "check",
    eventId: "gate",
    factIds: ["key"],
    message: "缺钥匙",
    fingerprint: "v1",
  };
  report.items = [item];
  const checks = () =>
    matrix(report, b, names, { ...initialView, event: "gate" })
      .filter((r) => r.check)
      .map((r) => r.key);
  expect(checks()).toEqual(["attribute:key"]);
  report.items.push({ ...item, kind: "time", issueId: "time" });
  expect(checks()).toEqual(["time:point", "attribute:key"]);
  item.decision = "deferred";
  expect(checks()).toEqual(["time:point"]);
});
it("keeps an unfinished setup out of save reminders without hiding a missing setup", () => {
  const flag = { id: "f", kind: "flag", content: "" } as ProjectDocument;
  const chapter = (phase: string) =>
    ({
      id: "a",
      kind: "body",
      content: JSON.stringify({
        type: "doc",
        content: [{ type: "flagToken", attrs: { targetId: "f", phase } }],
      }),
    }) as ProjectDocument;
  const cache = new Map();
  expect(checkLocal([flag, chapter("setup")], [], cache, false)).toEqual([]);
  expect(checkLocal([flag, chapter("setup")], [], cache)).toHaveLength(1);
  expect(checkLocal([flag, chapter("payoff")], [], cache, false)[0].text).toContain("铺垫");
});
it("checks jump destinations and order again without re-parsing unchanged prose", () => {
  const cue = (kind: string) => ({
    type: "storyCue",
    attrs: { kind, id: "dest", nodeId: "n", jumps: { yes: { documentId: "2", pointId: "dest" } } },
  });
  const chapters = ["choice", "point"].map(
    (kind, i) =>
      ({
        id: String(i + 1),
        content: JSON.stringify({ type: "doc", content: [cue(kind)] }),
      }) as ProjectDocument,
  );
  const story = {
    ...b,
    branches: {
      ...emptyStory,
      nodes: [
        {
          id: "n",
          kind: "choice" as const,
          groupId: "g",
          title: "走吗",
          options: [{ id: "yes", label: "走" }],
        },
      ],
    },
  };
  const cache = new Map();
  expect(checkPassages(chapters, story, cache)).toEqual([]);
  expect(checkPassages([...chapters].reverse(), story, cache)[0].text).toContain("前文");
  expect(checkPassages(chapters.slice(0, 1), story, cache)[0].text).toContain("已失效");
});
function show(projectId: string, mode: "compare" | "issues" = "compare") {
  const openEvent = vi.fn(),
    preview = vi.fn();
  const view = render(
    <AuditPanel
      projectId={projectId}
      board={b}
      docs={docs}
      target={{ mode }}
      ready={() => true}
      locate={vi.fn()}
      save={vi.fn()}
      openEvent={openEvent}
      switchTo={vi.fn()}
      preview={preview}
    />,
  );
  return { ...view, openEvent, preview };
}
it("retains the chosen fact, scroll and filters per project, reusing a current report", async () => {
  vi.mocked(invoke).mockResolvedValue(result);
  const first = show("one");
  fireEvent.click(await screen.findByText("是"));
  fireEvent.click(screen.getByText(/查看事件/));
  expect(first.openEvent).toHaveBeenCalledWith("gate");
  fireEvent.click(screen.getByText("筛选"));
  fireEvent.change(screen.getByLabelText("资料类型"), { target: { value: "attribute" } });
  const scroll = screen.getByRole("table").parentElement!;
  await waitFor(() => expect(scroll.getAttribute("aria-busy")).toBe("false"));
  fireEvent.scroll(scroll, { target: { scrollLeft: 97 } });
  first.unmount();
  const second = show("one");
  await screen.findByText(/查看事件/);
  expect((screen.getByLabelText("资料类型") as HTMLSelectElement).value).toBe("attribute");
  await waitFor(() => expect(screen.getByRole("table").parentElement!.scrollLeft).toBe(97));
  expect(invoke).toHaveBeenCalledTimes(1);
  second.unmount();
  show("two");
  await screen.findByRole("table");
  expect(screen.queryByText(/查看事件/)).toBeNull();
});
it("counts a shared issue once and attaches a decision to one route and fingerprint", async () => {
  const items = ["a", "b"].map(
    (routeId) =>
      ({
        issueId: "shared",
        routeId,
        fingerprint: "fp" + routeId,
        kind: "requirement",
        level: "check",
        title: "开门",
        message: "缺钥匙",
        eventId: "gate",
      }) as Issue,
  );
  expect(grouped(items)).toHaveLength(1);
  vi.mocked(invoke).mockResolvedValue({ ...result, items });
  show("three", "issues");
  const buttons = await screen.findAllByText("刻意安排");
  fireEvent.change(screen.getAllByLabelText("处理说明")[1], { target: { value: "试探" } });
  fireEvent.click(buttons[1]);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("save_review", {
      projectId: "three",
      action: expect.objectContaining({
        issueId: "shared",
        routeId: "b",
        fingerprint: "fpb",
        reason: "试探",
      }),
    }),
  );
});
it("shows each actual decision in the processed issue heading", async () => {
  const items = ["deferred", "ignored", "intentional"].map((decision) => ({
    decision,
    routeId: "a",
    issueId: decision,
    fingerprint: "fp",
    kind: "requirement",
    level: "check",
    title: "开门",
    message: "核对" + decision,
    eventId: "gate",
  }));
  vi.mocked(invoke).mockResolvedValue({ ...result, items });
  show("decisions", "issues");
  fireEvent.click(await screen.findByText("已处理 3"));
  for (const [i, label] of ["已暂缓", "已忽略", "刻意安排"].entries()) {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(items[i].message) }));
    expect(screen.getByText(label + " · 长明 · " + items[i].message)).toBeTruthy();
  }
});
it("distinguishes an undecided ending from a stopped reading", async () => {
  const report = structuredClone(result);
  report.incomplete = ["a", "b"];
  Object.assign(report.lanes[0], { incomplete: true, endingUncertain: true, readingIncomplete: false });
  Object.assign(report.lanes[1], { incomplete: true, readingIncomplete: true });
  vi.mocked(invoke).mockResolvedValue(report);
  show("undecided");
  expect(await screen.findByText("结局条件未定")).toBeTruthy();
  expect(screen.getByText("未查完")).toBeTruthy();
});
it("keeps coverage separate from exhaustive search and opens the selected preview", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      ...result,
      items: [{ kind: "coverage", level: "info", nodeId: "gate", message: "未经过" }],
    })
    .mockResolvedValueOnce({ paths: 2, choices: { n: "yes" }, status: "found" });
  const { preview } = show("four", "issues");
  fireEvent.click(await screen.findByText("未覆盖 1"));
  fireEvent.click(screen.getByText("寻找可达路线"));
  fireEvent.click(await screen.findByText(/带入预演/));
  expect(preview).toHaveBeenCalledWith({ nodeId: "gate", choices: { n: "yes" } });
});
