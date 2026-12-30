import { invoke } from "@tauri-apps/api/core";
import { leaves, ruleNames, type Choices, type Rule, type Story } from "./branches";
import { dateLabel, type Board, type Schedule } from "./timeline";
import { categories, worldOf, type Change, type Phase } from "./relations";
import type { Report } from "./flagPlans";

export type AuditOpen = {
  issueId?: string;
  mode: "compare" | "issues";
  eventId?: string;
  nodeId?: string;
  focus?: boolean;
};
export type AuditLink = (target: AuditOpen) => void;
export type AuditSourceStatus = "loading" | "ready" | "failed" | "workspaceFailed";
export type AuditPreview = { choices: Choices; nodeId?: string; routeId?: string };
export type Issue = {
  issueId: string;
  actual?: { id: string; value?: string; eventId?: string; level?: number; needsReview?: boolean }[];
  kind: "time" | "jump" | "condition" | "choice" | "requirement" | "flag" | "coverage";
  message: string;
  title?: string;
  level: "check" | "error" | "info";
  routeId: string;
  fingerprint: string;
  stale?: boolean;
  decision?: "intentional" | "ignored" | "deferred";
  reason?: string;
  documentId?: string;
  documentIds?: string[];
  eventId?: string;
  flagId?: string;
  nodeId?: string;
  key?: string;
  tokenId?: string;
  factIds?: string[];
  requirement?: Rule;
};
type Fact = Change & { eventId?: string; needsReview?: boolean };
export type Lane = {
  routeId: string;
  finished: boolean;
  incomplete: boolean;
  endingUncertain?: boolean;
  readingIncomplete?: boolean;
  status?: "reached" | "skipped" | "unknown";
  eventId?: string;
  time?: Schedule;
  documentId?: string;
  flags?: Record<string, Report>;
  skippedIds?: string[];
  events?: Record<string, string>;
  facts?: Fact[];
};
export type Inspection = {
  lanes: Lane[];
  items: Issue[];
  finished: string[];
  incomplete: string[];
  revision: string;
};
export type Search = {
  paths: number;
  exhaustive: boolean;
  cancelled: boolean;
  truncated: boolean;
  status?: "found" | "unknown" | "limited" | "unreachable";
  choices?: Choices;
  items?: { nodeId: string; title: string; status: "unknown" | "unreachable" | "uncovered" }[];
  reached?: number;
  examples?: Record<string, Choices>;
};
export const inspect = <T = Inspection>(projectId: string, request: object) =>
  invoke<T>("inspect_story", { projectId, request });
export const decisions = { intentional: "刻意安排", ignored: "已忽略", deferred: "已暂缓" };
export const flagStatus = {
  absent: "未出现",
  open: "待交代",
  resolved: "已回收",
  deferred: "有意留白",
  incomplete: "未查完",
  review: "待核对",
};
export const kinds = { ...categories, event: "事件", time: "时间", flag: "伏笔" };
export type View = {
  line: string;
  event: string;
  phase: Phase;
  routes: string[];
  filter: "diff" | "check" | "all";
  row: string;
  route: string;
  setting: string;
  kind: string;
  plot: string;
  advanced: boolean;
  left: number;
  top: number;
};
export const auditKey = (
  projectId: string,
  revision: string,
  auditRevision: string | undefined,
  docs: import("./project-api").ProjectDocument[],
) =>
  JSON.stringify([
    projectId,
    revision,
    auditRevision,
    docs.map((d) => [d.id, d.revision ?? d.updatedAt, d.directoryId, d.sortOrder]),
  ]);
export const initialView: View = {
  line: "",
  event: "",
  phase: "before",
  routes: [],
  filter: "diff",
  row: "",
  route: "",
  setting: "",
  kind: "",
  plot: "",
  advanced: false,
  left: 0,
  top: 0,
};
export function grouped(items: Issue[]) {
  const map = new Map<string, Issue[]>();
  for (const item of items) {
    if (!map.has(item.issueId)) map.set(item.issueId, []);
    map.get(item.issueId)!.push(item);
  }
  return [...map.values()];
}
export function ruleText(rule: Rule, b: Board, names: Map<string, string>): string {
  if (rule.items?.length)
    return ruleNames[rule.kind] + "（" + rule.items.map((r) => ruleText(r, b, names)).join("、") + "）";
  const n = b.branches?.nodes.find((x) => x.id === rule.nodeId);
  const f =
    worldOf(b).initial.find((x) => x.id === rule.factId) ??
    b.events.flatMap((e) => e.changes ?? []).find((x) => x.id === rule.factId);
  if (rule.kind === "fact" && f)
    return [
      names.get(f.subject),
      f.name || names.get(f.target || ""),
      ({ exists: "存在", eq: "等于", gte: "≥", lte: "≤" } as Record<string, string>)[rule.op || "exists"],
      rule.value,
    ]
      .filter(Boolean)
      .join(" ");
  return [
    rule.label || ruleNames[rule.kind],
    n?.title,
    n?.options?.find((o) => o.id === rule.optionId)?.label,
    b.events.find((e) => e.id === rule.eventId)?.title,
    rule.value,
  ]
    .filter(Boolean)
    .join(" ");
}
export function mergeEvent(s: Story, nodeId: string) {
  const queue = [nodeId],
    seen = new Set<string>(),
    matches = new Set<string>();
  for (const id of queue) {
    if (seen.has(id)) continue;
    seen.add(id);
    const event = s.nodes.find((n) => n.id === id)?.eventId;
    if (event) matches.add(event);
    else queue.push(...s.links.filter((l) => l.from === id).map((l) => l.to));
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}
export type Cell = {
  text: string;
  hint?: string;
  eventId?: string;
  documentId?: string;
  fact?: Fact;
  flagId?: string;
  issue?: Issue;
  warn?: boolean;
  dim?: boolean;
};
export type Row = {
  key: string;
  kind: keyof typeof kinds;
  name: string;
  cells: Cell[];
  diff: boolean;
  check: boolean;
  settings: string[];
  plots: string[];
};
export function matrix(data: Inspection, b: Board, names: Map<string, string>, view: View) {
  const rows: Row[] = [];
  const events = new Map(b.events.map((e) => [e.id, e]));
  const facts = new Map(
    [...worldOf(b).initial, ...b.events.flatMap((e) => e.changes ?? [])].map((f) => [f.id, f]),
  );
  const laneFacts = data.lanes.map((l) => new Map(l.facts?.map((f) => [f.id, f])));
  const add = (
    kind: Row["kind"],
    id: string,
    name: string,
    settings: string[],
    cell: (l: Lane, i: number) => Cell,
  ) => {
    const cells = data.lanes.map((l, i): Cell => {
      if (l.status === "skipped") return { text: "未经过", dim: true };
      if (l.status === "unknown" && kind !== "flag") return { text: "时点未定", dim: true, warn: true };
      const c = cell(l, i);
      const issue = data.items.find((x) => {
        if (x.routeId !== l.routeId) return false;
        if (kind === "flag") return x.flagId === id;
        if (kind === "time") return x.kind === "time" && x.eventId === view.event;
        if (x.kind !== "requirement") return false;
        const rules = leaves(x.requirement);
        if (kind !== "event") return x.factIds?.includes(id) || rules.some((r) => r.factId === id);
        // Only manual or choice-only requirements lack a fact or prerequisite event row.
        return (
          rules.some((r) => r.eventId === id) ||
          (x.eventId === id && !x.factIds?.length && !rules.some((r) => r.eventId || r.factId))
        );
      });
      return { ...c, issue, warn: !!c.warn || (!!issue && !issue.decision) };
    });
    const diff = new Set(cells.map((c) => c.text)).size > 1;
    const check = cells.some((c) => c.warn);
    const plots = cells.flatMap((c) => events.get(c.eventId || "")?.plotIds ?? []);
    rows.push({ kind, name, key: kind + ":" + id, cells, settings, plots, diff, check });
  };
  add("time", "point", view.event ? "当前时刻" : "最后时点", [], (l) => ({
    text: l.time
      ? dateLabel(
          l.time,
          b.clocks.find((c) => c.id === l.time?.timelineId),
        )
      : "初始状态",
    eventId: l.eventId,
    documentId: l.documentId,
    hint: events.get(l.eventId || "")?.title,
  }));
  for (const [id, f] of facts) {
    const a = names.get(f.subject) || "失效设定",
      z = names.get(f.target || "") || "失效资料";
    add(
      f.kind,
      id,
      f.kind === "attribute" ? a + " · " + f.name : a + (f.kind === "knowledge" ? " · " : " → ") + z,
      [f.subject, f.target || ""],
      (_l, i) => {
        const v = laneFacts[i].get(id);
        return v?.needsReview
          ? { text: "待核对", warn: true, hint: "同时变化冲突" }
          : !v
            ? { text: "无生效记录", dim: true }
            : {
                text:
                  v.value +
                  (v.level != null ? " · " + v.level : "") +
                  (v.reverse && v.reverse !== v.value ? " / " + v.reverse : ""),
                fact: v,
                eventId: v.eventId,
                hint: events.get(v.eventId || "")?.title || "初始资料",
              };
      },
    );
  }
  for (const e of b.events) {
    if (!data.lanes.some((l) => l.events?.[e.id])) continue;
    add("event", e.id, e.title, [...(e.participantIds ?? []), e.placeId || ""], (l) => {
      const status = l.events?.[e.id],
        uncertain = status === "unknown" || status === "pending";
      return {
        text:
          status === "reached"
            ? "已发生"
            : uncertain
              ? "待确定"
              : l.skippedIds?.includes(e.id)
                ? "未经过"
                : status === "blocked"
                  ? "尚未发生"
                  : "不在此时间线",
        eventId: e.id,
        warn: uncertain,
        dim: status !== "reached",
      };
    });
  }
  for (const id of new Set(data.lanes.flatMap((l) => Object.keys(l.flags ?? {})))) {
    add("flag", id, names.get(id) || "伏笔", [], (l) => {
      const r = l.flags?.[id];
      return !r
        ? { text: "未定位", hint: "缺少唯一的同阶段时间锚点", dim: true }
        : {
            text:
              (r.status === "open" && r.items.some((i) => i.status === "stage")
                ? "阶段回收"
                : flagStatus[r.status]) + (r.pending > 0 ? " · " + r.pending : ""),
            hint: r.status === "absent" ? undefined : "已回收 " + r.resolved + " · 留白 " + r.deferred,
            documentId: r.items.at(-1)?.documentId,
            flagId: id,
            dim: r.status === "absent",
            warn: r.status === "review",
          };
    });
  }
  return rows.filter(
    (r) =>
      (!view.setting || r.settings.includes(view.setting)) &&
      (!view.kind || r.kind === view.kind) &&
      (!view.plot || r.plots.includes(view.plot)),
  );
}
