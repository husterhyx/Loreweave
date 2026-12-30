import type { JSONContent } from "@tiptap/core";
import type { Node as RichNode } from "@tiptap/pm/model";
import type { ProjectDocument } from "./project-api";
import { chapterScenes, sceneTitle } from "./scenes";
import { povProblem } from "./settings";

const marks = new Set(["documentReference", "manualLink", "flagReference"]);
export type ReferenceRun = {
  id: string;
  type: string;
  key?: string;
  phase?: string;
  path: number[];
  fromEnd: number;
  count: number;
  label: string;
  excerpt: string;
};
type Source = { documentId: string; content: string; excerpt: string };
export type CheckLocation = Source & ({ sceneId: string } | { ref: ReferenceRun });
export type CheckGroup = {
  category: "reference" | "pov";
  targetId: string;
  documentId: string;
  text: string;
  locations: CheckLocation[];
};

// Keep a child path, not a character offset. Block images, list wrappers and
// inline atoms have different sizes in the editor and in extracted text.
export function referenceRuns(doc: JSONContent) {
  const refs: ReferenceRun[] = [];
  const path: number[] = [];
  function visit(parent: JSONContent) {
    const children = parent.content ?? [];
    const first = refs.length;
    let previous = new Map<string, ReferenceRun>();
    children.forEach((node, index) => {
      path.push(index);
      const current = new Map<string, ReferenceRun>();
      const add = (type: string, attrs: JSONContent["attrs"]) => {
        const id = attrs?.targetId;
        if (!id || typeof id !== "string") return;
        const phase = type.startsWith("flag") ? attrs?.phase ?? "setup" : undefined;
        const key = attrs?.planId || attrs?.tokenId || undefined;
        const last = previous.get(type);
        const joinable = node.type === "text" || node.type === "hardBreak";
        const text = node.text ?? (node.type === "hardBreak" ? "↵" : node.type === "flagToken" ? attrs?.title || "Flag" : "引用");
        if (joinable && last && last.id === id && last.key === key && last.phase === phase) {
          last.count++;
          last.label = (last.label + text).slice(0, 96);
          current.set(type, last);
          return;
        }
        const run = { id, key, type, phase, path: [...path], fromEnd: 0, count: 1, label: String(text).slice(0, 96), excerpt: "" };
        refs.push(run);
        if (joinable) current.set(type, run);
      };
      if (node.type === "flagToken") add(node.type, node.attrs);
      for (const mark of node.marks ?? []) if (marks.has(mark.type)) add(mark.type, mark.attrs);
      if (node.content) visit(node);
      previous = current;
      path.pop();
    });
    // Short surrounding text helps distinguish several occurrences in one chapter.
    const context = (n?: JSONContent) => n?.text ?? "";
    // A repair can merge text nodes or delete the linked text. For the
    // untouched suffix, distance from the end of the block stays stable.
    let cursor = children.length, fromEnd = 0;
    for (let i = refs.length - 1; i >= first; i--) {
      const run = refs[i];
      if (run.path.length !== path.length + 1) continue;
      const start = run.path[path.length];
      while (cursor > start) fromEnd += children[--cursor].text?.length ?? 1;
      run.fromEnd = fromEnd;
      run.excerpt = context(children[start - 1]).slice(-20) + "「" + run.label + "」" +
        context(children[start + run.count]).slice(0, 20);
    }
  }
  visit(doc);
  return refs;
}

export function localGroups(docs: ProjectDocument[], refs: Map<string, { refs: ReferenceRun[] }>) {
  const targets = new Map(docs.map(d => [d.id, d]));
  const groups = new Map<string, CheckGroup>();
  function add(category: CheckGroup["category"], targetId: string, text: string, location: CheckLocation) {
    const key = category + ":" + targetId;
    const group = groups.get(key) ?? {
      category, targetId, text, documentId: location.documentId, locations: [] as CheckLocation[],
    };
    group.locations.push(location);
    groups.set(key, group);
  }
  for (const d of docs) {
    for (const ref of refs.get(d.id)?.refs ?? []) {
      if (targets.has(ref.id)) continue;
      add("reference", ref.id, "引用目标已失效", {
        documentId: d.id, content: d.content, ref, excerpt: ref.excerpt,
      });
    }
    if (d.kind !== "body") continue;
    chapterScenes(d).forEach(({ scene }, index) => {
      if (scene.view !== "limited" || !scene.pov) return;
      const problem = povProblem(targets.get(scene.pov));
      if (problem) add("pov", scene.pov, problem, {
        documentId: d.id, content: d.content, sceneId: scene.id,
        excerpt: sceneTitle({ ...scene, title: scene.title || "" }, index),
      });
    });
  }
  return [...groups.values()];
}

export function stillNeedsCheck(step: CheckStep, documents: ProjectDocument[]) {
  const { group, location } = step;
  if (documents.find(d => d.id === location.documentId)?.content !== location.content) return false;
  const target = documents.find(d => d.id === group.targetId);
  return group.category === "reference" ? !target : povProblem(target) === group.text;
}

export function referenceRange(doc: RichNode, ref: ReferenceRun) {
  let parent = doc, offset = 0;
  for (const [depth, index] of ref.path.entries()) {
    const node = parent.maybeChild(index);
    if (!node) return;
    for (let i = 0; i < index; i++) offset += parent.child(i).nodeSize;
    if (depth < ref.path.length - 1) {
      parent = node;
      offset++;
      continue;
    }
    let to = offset;
    for (let i = 0; i < ref.count; i++) {
      const child = parent.maybeChild(index + i);
      if (!child) return;
      const attrs = ref.type === "flagToken" && child.type.name === ref.type
        ? child.attrs : child.marks.find(m => m.type.name === ref.type)?.attrs;
      if (attrs?.targetId !== ref.id || (attrs.planId || attrs.tokenId || undefined) !== ref.key) return;
      to += child.nodeSize;
    }
    return { from: offset, to };
  }
}

export type CheckFilter = "all" | CheckGroup["category"];
export type CheckStep = {
  group: CheckGroup;
  location: CheckLocation;
  index: number;
  ordinal: number;
  inDocument: number;
};
export type CheckVisit = {
  projectId: string;
  filter: CheckFilter;
  step: CheckStep;
};

export function checkSteps(groups: CheckGroup[]) {
  const steps: CheckStep[] = [];
  for (const group of groups) {
    const counts = new Map<string, number>();
    const seen = new Map<string, number>();
    for (const { documentId } of group.locations) counts.set(documentId, (counts.get(documentId) ?? 0) + 1);
    for (const location of group.locations) {
      const id = location.documentId;
      const ordinal = seen.get(id) ?? 0;
      seen.set(id, ordinal + 1);
      steps.push({ group, location, index: steps.length, ordinal, inDocument: counts.get(id)! });
    }
  }
  return steps;
}

// Removing several marks can renumber both the occurrences and the inline
// nodes around them. Only trust a match that is unique in both versions.
function survivingReference(sameDoc: CheckStep[], previous: CheckStep) {
  const old = previous.group.locations.filter(l => l.documentId === previous.location.documentId);
  const unique = (locations: CheckLocation[], skipPosition = -1) => {
    const index = new Map<string, number>();
    locations.forEach((location, i) => {
      if (!("ref" in location)) return;
      const { type, key, phase, label, path, fromEnd } = location.ref;
      const base = [type, key, phase, label];
      const identities: unknown[][] = [base, [...base, location.excerpt]];
      // Only trust a position in the untouched suffix, with the same number
      // of references following it. The repaired slot itself can be reused.
      if (i !== skipPosition) identities.push([...base, path.slice(0, -1), fromEnd, locations.length - i]);
      for (const identity of identities) {
        const id = JSON.stringify(identity);
        index.set(id, index.has(id) ? -1 : i);
      }
    });
    return index;
  };
  const remaining = unique(sameDoc.map(s => s.location));
  const removed = old.length - sameDoc.length;
  let first = Infinity, match: CheckStep | undefined;
  for (const [key, i] of unique(old, previous.ordinal)) {
    if (i < previous.ordinal || i >= first) continue;
    const j = remaining.get(key);
    // After removals, neither the current reference nor its first surviving
    // successor can be later than the old slot. A merged text node can give
    // a later duplicate the very same path as that successor.
    if (j === undefined || j < 0 || j > previous.ordinal || i - j > removed) continue;
    first = i;
    match = sameDoc[j];
  }
  return { match, kept: first === previous.ordinal };
}

// Re-select in the checked list, never move a writer's caret on autosave.
export function checkProgress(steps: CheckStep[], previous: CheckStep) {
  const sameGroup = steps.filter(s => s.group.category === previous.group.category &&
    s.group.targetId === previous.group.targetId);
  const source = previous.location;
  const sameDoc = sameGroup.filter(s => s.location.documentId === source.documentId);
  const survivor = "ref" in source && sameDoc.length > 0 && sameDoc.length < previous.inDocument
    ? survivingReference(sameDoc, previous) : undefined;
  let kept: CheckStep | undefined;
  if ("sceneId" in source) kept = sameDoc.find(s => "sceneId" in s.location && s.location.sceneId === source.sceneId);
  else if (survivor?.kept) kept = survivor.match;
  else if (sameDoc.length === previous.inDocument) kept = sameDoc[previous.ordinal];
  // Repairing one POV setting can remove the entire group in a single save.
  const offset = previous.group.locations.indexOf(source);
  const afterGroup = previous.index - offset + sameGroup.length;
  let current: CheckStep | undefined = kept ?? survivor?.match ?? sameDoc[previous.ordinal];
  if (!current && sameGroup.length) {
    const later = new Set(previous.group.locations.slice(offset + 1).map(l => l.documentId));
    current = sameGroup.find(s => s.location.documentId !== source.documentId && later.has(s.location.documentId));
  }
  current ??= steps[afterGroup] ?? steps[0];
  return { current, next: kept ? steps[(kept.index + 1) % steps.length] : current, kept: !!kept };
}
