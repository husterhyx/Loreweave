import type { JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { scopeFromAttrs, type Scope } from "./branches";
import type { ProjectDocument } from "./project-api";

export const sceneStages = { idea: "构思", draft: "写作中", revision: "待修订", done: "已完成" };
export const views = { unset: "未指定", limited: "人物限知", multiple: "多视角", all: "全知" };
export type Scene = {
  id: string;
  title: string;
  stage: keyof typeof sceneStages;
  place?: string;
  view?: keyof typeof views;
  pov?: string;
  cast?: string[];
  events?: string[];
  purpose?: string;
  summary?: string;
  mood?: string;
  fields?: { name: string; value: string }[];
  storyScope?: Scope;
};
export type Boundary = Scene | { end: true };
export type SceneRange = { scene: Scene; start: number; end: number };
export const freshScene = (): Scene => ({ id: crypto.randomUUID(), title: "", stage: "draft" });
export const starts = (b?: Boundary | null): b is Scene => !!b && "id" in b && !!b.id;
export function sceneTitle(s: Scene, index?: number) {
  return s.title.trim() || (index === undefined ? "未命名场景" : "场景 " + (index + 1));
}
export function singleRoute(scope?: Scope) {
  if (scope?.kind === "pending") return "?";
  return scope?.kind === "routes" && scope.ids.length === 1 ? scope.ids[0] : "";
}
export function sceneRanges(boundaries: readonly (Boundary | null | undefined)[]): SceneRange[] {
  const ranges: SceneRange[] = [];
  let active: SceneRange | undefined;
  boundaries.forEach((b, i) => {
    if (!b) return;
    if (active) active.end = i;
    active = starts(b) ? { scene: b, start: i, end: boundaries.length } : undefined;
    if (active) ranges.push(active);
  });
  return ranges;
}
export function manuscript(content: string): JSONContent {
  try {
    const doc = JSON.parse(content);
    if (doc.type === "doc") return doc;
  } catch {
    /* pre-rich-text body */
  }
  return {
    type: "doc",
    content: content
      .split(/\r?\n/)
      .map((text) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] })),
  };
}
const cached = new WeakMap<ProjectDocument, SceneRange[]>();
export function chapterScenes(doc: ProjectDocument) {
  let ranges = cached.get(doc);
  if (!ranges) {
    // Imported JSON can escape a field name as well as its value.
    ranges = !/"sceneBoundary"\s*:\s*\{|\\u[0-9a-fA-F]{4}/.test(doc.content)
      ? []
      : sceneRanges((manuscript(doc.content).content ?? []).map((n) => n.attrs?.sceneBoundary));
    cached.set(doc, ranges);
  }
  return ranges;
}
const pmCache = new WeakMap<Node, { ranges: SceneRange[]; positions: number[] }>();
export function sceneIndex(doc: Node) {
  let data = pmCache.get(doc);
  if (!data) {
    const positions: number[] = [],
      bounds: Boundary[] = [];
    doc.forEach((n, p) => {
      positions.push(p);
      bounds.push(n.attrs.sceneBoundary);
    });
    positions.push(doc.content.size);
    data = { ranges: sceneRanges(bounds), positions };
    pmCache.set(doc, data);
  }
  return data;
}
export function sceneAt(doc: Node, pos: number) {
  const i = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size)).index(0);
  return sceneIndex(doc).ranges.find((r) => i >= r.start && i < r.end);
}
export type ScenePlanChange = { before?: Scene; after?: Scene };
export type RefBlock = { source?: string; index?: number; boundary?: Boundary };
export type SceneEdit = { id: string; revision?: string; blocks: RefBlock[] };
export type SceneMutation = { changes: SceneEdit[]; plan?: ScenePlanChange };
export type SceneMove = {
  from?: ProjectDocument;
  to: ProjectDocument;
  scene: Scene;
  before?: string;
  override?: Scene;
};
function chapterChange(doc: ProjectDocument): SceneEdit {
  if (doc.kind !== "body" || doc.recovery) throw Error("只能在正式正文中安排场景");
  const root = manuscript(doc.content);
  return {
    id: doc.id,
    revision: doc.revision,
    blocks: (root.content ?? []).map((n, index) => ({
      source: doc.id,
      index,
      boundary: n.attrs?.sceneBoundary ?? undefined,
    })),
  };
}
// Only send a permutation of block identities. Rust reuses the stored rich
// text and verifies the complete permutation and every participating revision.
export function arrange({ from, to, scene, before, override }: SceneMove): SceneMutation {
  const target = chapterChange(to);
  const changes = [target];
  let moved: RefBlock[];
  if (from) {
    const origin = from.id === to.id ? target : chapterChange(from);
    if (origin !== target) changes.push(origin);
    const span = chapterScenes(from).find((r) => r.scene.id === scene.id);
    if (!span) throw Error("原场景已变化，请重新选择");
    moved = origin.blocks.splice(span.start, span.end - span.start);
  } else {
    moved = [{}];
  }
  moved[0].boundary = override ?? scene;
  const i = before
    ? target.blocks.findIndex((b) => starts(b.boundary) && b.boundary.id === before)
    : target.blocks.length;
  if (i === -1) throw Error("目标场景已变化，请重新选择");
  target.blocks.splice(i, 0, ...moved);
  return { changes, plan: from ? undefined : { before: scene } };
}
export function updateScene(doc: ProjectDocument, scene: Scene): SceneMutation {
  const change = chapterChange(doc);
  const start = change.blocks.find((b) => starts(b.boundary) && b.boundary.id === scene.id);
  if (!start) throw Error("场景已变化，请重新选择");
  start.boundary = scene;
  return { changes: [change] };
}
const inheritedScopes = new WeakMap<ProjectDocument, Scope>();
export function routeOf(doc: ProjectDocument, scene: Scene) {
  if (scene.storyScope) return scene.storyScope;
  let scope = inheritedScopes.get(doc);
  if (!scope) {
    scope = scopeFromAttrs(manuscript(doc.content).attrs);
    inheritedScopes.set(doc, scope);
  }
  return scope;
}
