import {
  documentPreviewPayload,
  documentSearchText,
  type PreviewPayload,
} from "./content-utils";
import type { PlacementChange, ProjectDocument } from "./project-api";
import type { Node } from "@tiptap/pm/model";
import type { ManualLinkTarget } from "../components/ManualLink";

// ProseMirror nodes are persistent. A normal edit replaces the affected
// paragraph, preserving the rest by identity. Keep the standard JSON format.
const blocks = new WeakMap<Node, string>();
export function serializeEditor(doc: Node) {
  if (doc.childCount < 12 || doc.marks.length)
    return JSON.stringify(doc.toJSON());
  const root = JSON.stringify(doc.copy().toJSON());
  const parts: string[] = [];
  doc.forEach((block) => {
    let text = blocks.get(block);
    if (!text) {
      text = JSON.stringify(block.toJSON());
      blocks.set(block, text);
    }
    parts.push(text);
  });
  return root.slice(0, -1) + ',"content":[' + parts.join(",") + "]}";
}

// Most picker and hover data is independent of edits in the open chapter.
export function otherDocuments(kind?: ProjectDocument["kind"]) {
  let previous: ProjectDocument[] = [];
  return (docs: ProjectDocument[], id: string | null) => {
    const rest = docs.filter((d) => d.id !== id && (!kind || d.kind === kind));
    if (
      rest.length !== previous.length ||
      rest.some((d, i) => d !== previous[i])
    )
      previous = rest;
    return previous;
  };
}

export function manualTargetFor(limit: number) {
  const targets = new WeakMap<ProjectDocument, ManualLinkTarget>();
  return (doc: ProjectDocument) => {
    const previous = targets.get(doc);
    if (previous) return previous;
    const target: ManualLinkTarget = {
      id: doc.id,
      title: doc.title,
      kind: doc.kind as "note" | "body",
      get preview() {
        return linkPreview(doc, limit).text;
      },
      get previewParts() {
        return linkPreview(doc, limit).parts;
      },
    };
    targets.set(doc, target);
    return target;
  };
}

// ProjectDocument objects are replaced on edits. Never cache by bare document ID.
const searches = new WeakMap<
  ProjectDocument,
  { raw: string; text: string; lower: string }
>();
const previews = new WeakMap<
  ProjectDocument,
  { raw: string; limit: number; value: PreviewPayload }
>();

export function searchIndex(doc: ProjectDocument) {
  const cached = searches.get(doc);
  if (cached?.raw === doc.content) return cached;
  const text = documentSearchText(doc.content);
  const index = { raw: doc.content, text, lower: text.toLocaleLowerCase() };
  searches.set(doc, index);
  return index;
}

export function linkPreview(doc: ProjectDocument, limit: number) {
  const cached = previews.get(doc);
  if (cached?.raw === doc.content && cached.limit === limit)
    return cached.value;
  const value = documentPreviewPayload(doc.content, limit);
  previews.set(doc, { raw: doc.content, limit, value });
  return value;
}

export type Draft = {
  projectId: string;
  document: ProjectDocument;
  at: number;
};
const prefix = (pid: string) =>
  "loreweave-draft-v1:" + encodeURIComponent(pid) + ":";
const key = (pid: string, id: string) => prefix(pid) + encodeURIComponent(id);

// Older conflict copies predate per-document autosave timestamps.
export type ConflictDraft = Omit<Draft, "at"> & { at?: number };
export const conflictKey = "loreweave-conflict-draft";
export type ConflictLocation = "memory" | "document" | "conflict";
const conflictPrefix = "loreweave-conflict-history-v1:";
const historyKeys = () => Object.keys(localStorage).filter(k => k.startsWith(conflictPrefix));

// The latest shortcut may be the only surviving snapshot of a deleted project.
// Verify its replacement in history before another conflict can take the slot.
function storeConflict(raw: string) {
  const previous = localStorage.getItem(conflictKey);
  if (previous === raw) return true;
  const keys = historyKeys();
  if (keys.some(k => localStorage.getItem(k) === raw)) return true;
  let archive: string | undefined;
  if (previous !== null && !keys.some(k => localStorage.getItem(k) === previous)) {
    archive = conflictPrefix + crypto.randomUUID();
    localStorage.setItem(archive, previous);
    if (localStorage.getItem(archive) !== previous) return false;
  }
  if (localStorage.getItem(conflictKey) !== previous) return false;
  try {
    localStorage.setItem(conflictKey, raw);
    return localStorage.getItem(conflictKey) === raw;
  } finally {
    // A failed second write must not fill the remaining quota with a duplicate.
    if (archive && localStorage.getItem(conflictKey) === previous) localStorage.removeItem(archive);
  }
}

export type ConflictRecord = { draft: ConflictDraft; raw: string };
export function conflictRecords(): ConflictRecord[] {
  const records: ConflictRecord[] = [];
  const seen = new Set<string>();
  for (const k of [conflictKey, ...historyKeys()]) {
    const raw = localStorage.getItem(k);
    if (!raw || seen.has(raw)) continue;
    try {
      const draft: ConflictDraft = JSON.parse(raw);
      if (!draft?.projectId || !draft.document?.id || typeof draft.document.content !== "string") continue;
      records.push({ draft, raw });
      seen.add(raw);
    } catch {
      // Leave unreadable snapshots untouched without hiding the rest.
    }
  }
  const latest = localStorage.getItem(conflictKey);
  return records.sort((a, b) =>
    Number(b.raw === latest) - Number(a.raw === latest) || (b.draft.at ?? 0) - (a.draft.at ?? 0)
  );
}

export function removeConflictRecord(record: ConflictRecord) {
  // The shortcut may have moved since the author opened Settings. Never
  // remove a newer edit, the per-document autosave or the project copy.
  for (const k of [...historyKeys(), conflictKey]) {
    if (localStorage.getItem(k) === record.raw) localStorage.removeItem(k);
  }
}

// If storage fills up while a related Flag is renamed, keep the previous
// durable copy until this exact draft is restored or explicitly discarded.
const recoveryCopies = new WeakMap<ConflictDraft, string>();
function storedDraft(d: ConflictDraft) {
  return recoveryCopies.get(d) ?? JSON.stringify(d);
}

export function rebaseRecoveryDraft(
  draft: Draft,
  update: (doc: ProjectDocument) => ProjectDocument,
): Draft {
  const document = update(draft.document);
  if (document === draft.document) return draft;
  const next = { ...draft, document };
  const k = key(draft.projectId, document.id);
  const previous = storedDraft(draft);
  try {
    // Never replace a newer edit or recreate a deliberately removed draft.
    if (localStorage.getItem(k) !== previous) return draft;
    localStorage.setItem(k, JSON.stringify(next));
  } catch {
    recoveryCopies.set(next, previous);
  }
  return next;
}

export function clearDraft(d: Draft) {
  const k = key(d.projectId, d.document.id);
  const raw = localStorage.getItem(k);
  if (raw === storedDraft(d)) localStorage.removeItem(k);
}

export function recoverable(projectId: string, docs: ProjectDocument[]) {
  const drafts: Draft[] = [];
  const current = new Map(docs.map((d) => [d.id, d]));
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(prefix(projectId))) continue;
    try {
      const d: Draft = JSON.parse(localStorage.getItem(k)!);
      const doc = d.document;
      if (
        d.projectId !== projectId ||
        !doc?.id ||
        k !== key(projectId, doc.id) ||
        typeof doc.title !== "string" ||
        typeof doc.content !== "string" ||
        !Number.isFinite(d.at)
      )
        continue;
      const saved = current.get(doc.id);
      if (
        saved &&
        saved.title === doc.title &&
        saved.content === doc.content &&
        JSON.stringify(saved.setting) === JSON.stringify(doc.setting) &&
        saved.icon === doc.icon &&
        saved.iconColor === doc.iconColor
      )
        clearDraft(d);
      else drafts.push(d);
    } catch {
      /* Keep unreadable entries for manual recovery. */
    }
  }
  return drafts.sort((a, b) => b.at - a.at);
}

export function applyPlacementChange(
  doc: ProjectDocument,
  change?: PlacementChange,
) {
  if (!change || change.id !== doc.id || doc.revision !== change.previousRevision)
    return doc;
  const { directoryId, sortOrder, revision } = change;
  return { ...doc, directoryId, sortOrder, revision };
}

type SaveFailure = { draft: Draft; error: unknown };
export class SaveFailures extends AggregateError {
  constructor(readonly failures: SaveFailure[]) {
    super(
      failures.map(({ error }) => error),
      failures
        .map(
          ({ draft, error }) => `「${draft.document.title}」${String(error)}`,
        )
        .join("；"),
    );
  }
}

// Serialize writes, including forced flushes during navigation. A newer edit keeps
// its own text and adopts the revision returned for its immediate predecessor.
export class SaveQueue {
  private pending = new Map<string, Draft>();
  // Keep the exact last successful write across quota failures. Timestamps
  // alone cannot distinguish two different edits made in the same millisecond.
  private stored = new Map<string, string>();
  private running?: Promise<void>;
  get current() {
    return this.pending.values().next().value;
  }
  get busy() {
    return !!this.running || this.pending.size > 0;
  }
  latest(pid: string, id: string) {
    return this.pending.get(key(pid, id));
  }
  hasPendingRecovery(projectId: string) {
    for (const draft of this.pending.values()) {
      if (draft.projectId === projectId && draft.document.recovery) return true;
    }
    return false;
  }
  rebase(pid: string, id: string, update: (doc: ProjectDocument) => ProjectDocument) {
    const draft = this.latest(pid, id);
    if (!draft) return;
    const next = update(draft.document);
    if (next === draft.document) return;
    draft.document = next;
    this.store(key(pid, id), draft);
  }
  protectConflict(d: ConflictDraft): ConflictLocation {
    const k = key(d.projectId, d.document.id);
    const pending = this.pending.get(k);
    const raw = JSON.stringify(d);
    if (pending) {
      if (pending !== d) return "memory";
      // The settings shortcut is shared by all documents. A queued edit
      // needs its own recovery copy even if another conflict follows it.
      try {
        const current = localStorage.getItem(k);
        if (current !== raw) {
          if (current !== null && current !== this.stored.get(k))
            return "memory";
          localStorage.setItem(k, raw);
          if (localStorage.getItem(k) !== raw) return "memory";
          this.stored.set(k, raw);
        }
      } catch {
        return "memory";
      }
    }
    try {
      if (storeConflict(raw)) return "conflict";
    } catch {
      // The extra copy for Settings may not fit.
    }
    try {
      if (d.at != null && localStorage.getItem(k) === raw) return "document";
    } catch {
      // Never release an edit based on a copy we cannot read.
    }
    return "memory";
  }
  keepConflict(d: ConflictDraft) {
    // Recheck on the click, even if storage worked when the dialog opened.
    if (this.protectConflict(d) === "memory") return false;
    const k = key(d.projectId, d.document.id);
    this.pending.delete(k);
    this.stored.delete(k);
    return true;
  }
  markSaved(d: ConflictDraft) {
    const k = key(d.projectId, d.document.id);
    const pending = this.pending.get(k);
    if (pending && pending !== d) return false;
    const stored = pending ? this.stored.get(k) : storedDraft(d);
    this.pending.delete(k);
    this.stored.delete(k);
    try {
      if (stored && localStorage.getItem(k) === stored)
        localStorage.removeItem(k);
    } catch {
      // A matching saved copy is also filtered on reopen.
    }
    return true;
  }
  private store(k: string, d: Draft) {
    try {
      const raw = JSON.stringify(d);
      localStorage.setItem(k, raw);
      this.stored.set(k, raw);
      return true;
    } catch {
      return false;
    }
  }
  enqueue(projectId: string, doc: ProjectDocument) {
    const d = { projectId, document: { ...doc }, at: Date.now() };
    const k = key(projectId, doc.id);
    this.pending.set(k, d);
    return this.store(k, d);
  }
  flush(
    save: (pid: string, doc: ProjectDocument) => Promise<ProjectDocument>,
  ): Promise<void> {
    if (this.running) return this.running;
    if (!this.current) return Promise.resolve();
    this.running = Promise.resolve().then(async () => {
      try {
        const failures: SaveFailure[] = [];
        // Map iteration visits appended entries. Keep failed slots in place
        // for a later flush, and move only successful follow-up edits to the tail.
        for (const [k, d] of this.pending) {
          let saved: ProjectDocument;
          try {
            saved = await save(d.projectId, d.document);
          } catch (error) {
            failures.push({ draft: d, error });
            continue;
          }
          const next = this.pending.get(k);
          if (next === d) {
            this.markSaved(d);
          } else if (next) {
            next.document.revision = saved.revision;
            this.pending.delete(k);
            this.pending.set(k, next);
            this.store(k, next);
          }
        }
        if (failures.length) throw new SaveFailures(failures);
      } finally {
        this.running = undefined;
      }
    });
    return this.running;
  }
}
