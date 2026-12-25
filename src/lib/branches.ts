import { invoke } from "./project-api";
import type { Board } from "./timeline";

export const kinds = { event: "事件", choice: "选择", condition: "条件", merge: "汇合", ending: "结局" };
export const statuses = { reached: "可达", blocked: "不可达", unknown: "信息不足", pending: "待确定" };
export const ruleNames = {
  choice: "指定选择",
  event: "事件已发生",
  fact: "属性、关系或知情",
  manual: "作者判断",
  all: "全部满足",
  any: "任一满足",
  not: "不满足",
  pending: "待确定",
};
export type Rule = {
  kind: keyof typeof ruleNames;
  items?: Rule[];
  eventId?: string;
  nodeId?: string;
  optionId?: string;
  factId?: string;
  op?: string;
  label?: string;
  value?: string;
};
export type Option = { id: string; label: string };
export type Point = { x: number; y: number };
export type BranchNode = {
  id: string;
  groupId: string;
  kind: keyof typeof kinds;
  title: string;
  eventId?: string;
  options?: Option[];
  condition?: Rule;
} & Partial<Point>;
export type Link = { from: string; to: string; optionId?: string };
export type Choices = Record<string, string>;
export type Scope =
  | { kind: "routes"; ids: string[] }
  | { kind: "event"; id: string }
  | { kind: "node"; id: string; optionId?: string }
  | { kind: "common" | "pending" };

export function scopeFromAttrs(attrs?: { storyScope?: Scope; routeId?: string | null }): Scope {
  if (attrs?.storyScope) return attrs.storyScope;
  const id = attrs?.routeId;
  if (id === "?") return { kind: "pending" };
  return id ? { kind: "routes", ids: [id] } : { kind: "common" };
}

export type Named = { id: string; name: string };
export type Route = Named & { choices: Choices };
export type Override = {
  routeId: string;
  eventId: string;
  timelineId: string;
  start: string;
  at?: string;
  end?: string;
};
export type Story = {
  groups: Named[];
  nodes: BranchNode[];
  links: Link[];
  routes: Route[];
  overrides: Override[];
};
export type Run = {
  choices: Choices;
  status: Record<string, keyof typeof statuses>;
  events: Record<string, keyof typeof statuses>;
  order: string[];
  unanswered: number;
  reasons: Record<string, string[]>;
};
export type Projection = { board: Board; run: Run };
export const emptyStory: Story = { groups: [], nodes: [], links: [], routes: [], overrides: [] };
export function hasRouteStructure(story?: Story) {
  return !!(story?.nodes.length || story?.overrides.length || story?.routes.length);
}
export const uid = () => crypto.randomUUID();
export function initialRule(kind: Rule["kind"]): Rule {
  if (kind === "manual") return { kind, label: "", value: "unknown" };
  if (kind === "fact") return { kind, op: "exists" };
  if (kind === "all" || kind === "any" || kind === "not") return { kind, items: [{ kind: "choice" }] };
  return { kind };
}
export function newNode(groupId: string, kind: BranchNode["kind"]): BranchNode {
  return {
    id: uid(),
    groupId,
    kind,
    title: "",
    ...(kind === "choice" ? { options: ["", ""].map((label) => ({ id: uid(), label })) } : {}),
    ...(kind === "condition" ? { condition: initialRule("choice") } : {}),
  };
}
export function upsert<T extends { id: string }>(items: T[], item: T) {
  return items.some((n) => n.id === item.id)
    ? items.map((n) => (n.id === item.id ? item : n))
    : [...items, item];
}
export function withoutNode(s: Story, n: BranchNode): Story {
  return {
    ...s,
    nodes: s.nodes.filter((v) => v.id !== n.id),
    links: s.links.filter((l) => l.from !== n.id && l.to !== n.id),
    routes: s.routes.map((r) => {
      const choices = { ...r.choices };
      delete choices[n.id];
      return { ...r, choices };
    }),
  };
}
export function leaves(r?: Rule): Rule[] {
  return !r ? [] : r.items ? r.items.flatMap(leaves) : [r];
}
export function dependencies(story: Story, n: BranchNode) {
  const rules = leaves(n.condition);
  return story.nodes.filter(
    (v) =>
      v.id !== n.id &&
      (story.links.some((l) => l.from === v.id && l.to === n.id) ||
        rules.some((r) => r.nodeId === v.id || (r.eventId && r.eventId === v.eventId))),
  );
}
export function previewRoute(projectId: string, routeId?: string, choices?: Choices) {
  return invoke<Projection>("preview_route", {
    projectId,
    request: { routeId: routeId || undefined, choices },
  });
}
export const width = 190,
  height = 84;
export function layout(nodes: BranchNode[], links: Link[], horizontal: boolean) {
  const ids = new Set(nodes.map((n) => n.id));
  const depth = new Map<string, number>(),
    counts = new Map<string, number>(),
    next = new Map<string, string[]>();
  for (const { from, to } of links) {
    if (!ids.has(from) || !ids.has(to)) continue;
    counts.set(to, (counts.get(to) || 0) + 1);
    const a = next.get(from) ?? [];
    a.push(to);
    next.set(from, a);
  }
  const queue = nodes.filter((n) => !counts.has(n.id)).map((n) => n.id);
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i];
    for (const id of next.get(from) ?? []) {
      depth.set(id, Math.max(depth.get(id) ?? 0, (depth.get(from) ?? 0) + 1));
      counts.set(id, counts.get(id)! - 1);
      if (!counts.get(id)) queue.push(id);
    }
  }
  const levels = new Map<number, BranchNode[]>();
  for (const n of nodes) {
    const d = depth.get(n.id) ?? 0;
    const a = levels.get(d) ?? [];
    a.push(n);
    levels.set(d, a);
  }
  const max = Math.max(1, ...Array.from(levels.values(), (a) => a.length));
  const result = new Map<string, Point>();
  for (const [d, items] of levels) {
    items.forEach((n, i) => {
      const cross = i + (max - items.length) / 2;
      result.set(n.id, {
        x: n.x ?? (horizontal ? d * 294 : cross * 238),
        y: n.y ?? (horizontal ? cross * 140 : d * 148),
      });
    });
  }
  return result;
}
