import { projectApi, type ProjectDocument } from "./project-api";

export type WorkspaceDelta = {
  documentIds: string[];
  directories: boolean;
  types: boolean;
  drafts: boolean;
  timeline: boolean;
  workbench: boolean;
};

// Undefined means a full refresh is needed, e.g. project restore or legacy events.
export function mergeDeltas(a: WorkspaceDelta, b: WorkspaceDelta): WorkspaceDelta {
  return {
    documentIds: [...new Set([...a.documentIds, ...b.documentIds])],
    directories: a.directories || b.directories,
    types: a.types || b.types,
    drafts: a.drafts || b.drafts,
    timeline: a.timeline || b.timeline,
    workbench: a.workbench || b.workbench,
  };
}

export async function readDelta(id: string, delta: WorkspaceDelta) {
  const [documents, directories, types, drafts] = await Promise.all([
    delta.documentIds.length ? projectApi.readChangedDocuments(id, delta.documentIds) : [],
    delta.directories ? projectApi.listDirectories(id) : undefined,
    delta.types ? projectApi.listSettingTypeColors(id) : undefined,
    delta.drafts ? projectApi.listRecoveryDrafts(id) : undefined,
  ]);
  return { documents, directories, types, drafts };
}

// Preserve identity for unaffected chapters, especially the active editor
// and its memoized setting list. Missing requested rows have been deleted.
export function mergeDocuments(current: ProjectDocument[], requested: string[], updates: ProjectDocument[], drafts?: ProjectDocument[]) {
  const ids = new Set(requested);
  const byId = new Map(updates.map(d => [d.id, d]));
  const merged: ProjectDocument[] = [];
  const copies: ProjectDocument[] = [];
  for (const row of current) {
    if (row.recovery) {
      if (!drafts) copies.push(row);
    } else if (!ids.has(row.id)) {
      merged.push(row);
    } else {
      const next = byId.get(row.id);
      if (next) merged.push(next.revision === row.revision && next.updatedAt === row.updatedAt ? row : next);
      byId.delete(row.id);
    }
  }
  return merged.concat([...byId.values()], drafts ?? copies);
}
