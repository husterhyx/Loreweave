import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { SettingProfile, TypeColor } from "./settings";

const writes = new Set<Promise<unknown>>();
export let localWriteGeneration = 0;
export const hasLocalWrites = () => writes.size > 0;
export async function settleLocalWrites() { while (writes.size) await Promise.all([...writes]); }
export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const mutating = /^(create_|undo_setting_links|save_timeline|save_review|save_library|save_document|save_recovery_|promote_recovery_|delete_|rename_|reorder_|move_|import_)/.test(command) && command !== "create_auto_backup";
  const promise = tauriInvoke<T>(command, args);
  if (mutating) {
    localWriteGeneration++;
    writes.add(promise);
    const reviewAction = (args?.action as { type?: string })?.type;
    const localOnly = command === "save_timeline" || command === "save_library" || (command === "save_review" && reviewAction !== "apply" && reviewAction !== "undo" && reviewAction !== "flagLeave");
    void promise.then(() => {
      writes.delete(promise);
      if (!localOnly) window.dispatchEvent(new Event("loreweave-local-saved"));
    }, () => { writes.delete(promise); });
  }
  return promise;
}

export type Project = { id: string; name: string };
export type Backlink = { id: string; title: string; kind: DocumentKind; icon: string; iconColor: string };
export type DocumentKind = "setting" | "body" | "note" | "flag";
export type ProjectDocument = {
  recovery?: { kind: DocumentKind; sourceDocumentId: string; detached: boolean; missingImages: number };
  id: string;
  title: string;
  kind: DocumentKind;
  icon: string;
  iconColor: string;
  content: string;
  directoryId: string | null;
  sortOrder: number;
  updatedAt: string;
  revision?: string;
  setting?: SettingProfile;
};
export type Deletion = { removedIds: string[]; updated: ProjectDocument[] };
export type RelatedEdit = ProjectDocument & { previousRevision: string };
export type LinkRebase = {
  revision: string;
  targets: import("../components/DocumentReference").ReferenceTarget[];
  allowed: Record<string, string[]>;
};
export type LinkBatch = {
  batchId: string; settingId: string; title: string; occurrences: number; documentCount: number;
};
export type SavedDocument = ProjectDocument & {
  autoLinks?: LinkBatch & { updates: RelatedEdit[] };
  renamedLinks?: RelatedEdit[];
};
export type PlacementChange = Pick<ProjectDocument, "id" | "directoryId" | "sortOrder"> & {
  previousRevision: string;
  revision: string;
};
export type ProjectDirectory = {
  id: string;
  title: string;
  kind: DocumentKind;
  sortOrder: number;
  documentCount: number;
};
export type ImageAsset = { id: string; path: string };
export type ImportedImage = { src: string; assetId: string; title: string };

export const projectApi = {
  projectsRootPath: () => invoke<string>("projects_root_path"),
  consumeInitialWelcomeState: () => invoke<boolean>("consume_initial_welcome_state"),
  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (name: string, profile?: import("./memory").Profile) => invoke<Project>("create_typed_project", { name, profile }),
  exportProject: (projectId: string, destination: string) => invoke<void>("export_project", { projectId, destination }),
  createAutoBackup: (projectId: string, keepCount: number) => invoke<string>("create_auto_backup", { projectId, keepCount }),
  importProject: (sourcePath: string) => invoke<Project>("import_project", { sourcePath }),
  importLocalImage: (projectId: string, sourcePath: string) => invoke<ImageAsset>("import_local_image", { projectId, sourcePath }),
  copyProjectImage: (projectId: string, sourceProjectId: string, assetId: string) =>
    invoke<ImageAsset>("copy_project_image", { projectId, sourceProjectId, assetId }),
  importImageBytes: (projectId: string, bytes: number[], extension: string) => invoke<ImageAsset>("import_image_bytes", { projectId, bytes, extension }),
  listImageAssets: (projectId: string) => invoke<ImageAsset[]>("list_image_assets", { projectId }),
  importRemoteImage: (projectId: string, url: string) => invoke<ImageAsset>("import_remote_image", { projectId, url }),
  renameProject: (projectId: string, name: string) => invoke<Project>("rename_project", { projectId, name }),
  deleteProject: (projectId: string) => invoke<void>("delete_project", { projectId }),
  listRecoveryDrafts: (projectId: string) => invoke<ProjectDocument[]>("list_recovery_drafts", { projectId }),
  createRecoveryCopy: (projectId: string, document: ProjectDocument, at = 0) =>
    invoke<string>("create_recovery_copy", { projectId, document, at, origin: document.recovery }),
  saveRecoveryDraft: (projectId: string, document: ProjectDocument) =>
    invoke<SavedDocument>("save_recovery_draft", { projectId, document }),
  promoteRecoveryDraft: (projectId: string, documentId: string, expectedRevision: string, plain: boolean,
    profile?: { title: string; setting: SettingProfile; typeColor?: TypeColor }) =>
    invoke<SavedDocument>("promote_recovery_draft", { projectId, documentId, expectedRevision, plain, profile }),
  deleteRecoveryDraft: (projectId: string, documentId: string, expectedRevision: string) =>
    invoke<Deletion>("delete_recovery_draft", { projectId, documentId, expectedRevision }),
  listDocuments: (projectId: string) => invoke<ProjectDocument[]>("list_documents", { projectId }),
  readChangedDocuments: (projectId: string, documentIds: string[]) =>
    invoke<ProjectDocument[]>("read_changed_documents", { projectId, documentIds }),
  readDocument: (projectId: string, documentId: string) => invoke<ProjectDocument | null>("read_project_document", { projectId, documentId }),
  listDirectories: (projectId: string) => invoke<ProjectDirectory[]>("list_directories", { projectId }),
  listSettingTypeColors: (projectId: string) => invoke<Record<string, TypeColor>>("list_setting_type_colors", { projectId }),
  createDocument: (projectId: string, title: string, kind: DocumentKind, directoryId: string | null = null, setting?: SettingProfile, typeColor?: TypeColor, initialContent?: string) => invoke<SavedDocument>("create_document_with_profile", { projectId, title, kind, directoryId, setting, typeColor, initialContent }),
  createDirectory: (projectId: string, title: string, kind: DocumentKind) => invoke<ProjectDirectory>("create_directory", { projectId, title, kind }),
  renameDirectory: (projectId: string, directoryId: string, title: string) => invoke<ProjectDirectory>("rename_directory", { projectId, directoryId, title }),
  settingLinkRebase: (projectId: string, documentId: string, revision: string) =>
    invoke<LinkRebase | null>("setting_link_rebase", { projectId, documentId, revision }),
  undoSettingLinks: (projectId: string, settingId: string, batchId: string) =>
    invoke<RelatedEdit[]>("undo_setting_links", { projectId, settingId, batchId }),
  saveDocument: (projectId: string, document: ProjectDocument, typeColor?: TypeColor) => invoke<SavedDocument>("save_document_versioned", { projectId, document, typeColor }),
  deleteDocument: (projectId: string, documentId: string, expectedRevision: string) => invoke<Deletion>("delete_document", { projectId, documentId, expectedRevision }),
  deleteDirectory: (projectId: string, directoryId: string, expectedTitle: string, expectedRevisions: Record<string, string>) => invoke<Deletion>("delete_directory", { projectId, directoryId, expectedTitle, expectedRevisions }),
  reorderDocuments: (projectId: string, kind: DocumentKind, directoryId: string | null, documentIds: string[], expectedRevisions: Record<string, string>) => invoke<PlacementChange[]>("reorder_documents", { projectId, kind, directoryId, documentIds, expectedRevisions }),
  moveDocument: (projectId: string, documentId: string, directoryId: string | null, expectedRevision: string) => invoke<PlacementChange[]>("move_document", { projectId, documentId, directoryId, expectedRevision }),
  reorderDirectories: (projectId: string, kind: DocumentKind, directoryIds: string[]) => invoke<void>("reorder_directories", { projectId, kind, directoryIds }),
  listBacklinks: (projectId: string, targetDocumentId: string) => invoke<Backlink[]>("list_backlinks", { projectId, targetDocumentId }),
};
