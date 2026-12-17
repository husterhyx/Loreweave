// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { blank, timelineApi, type Board } from "../src/lib/timeline";
import {
  type Change,
  snapshot,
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
