import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { SettingProfile, TypeColor } from "./settings";

const writes = new Set<Promise<unknown>>();
export let localWriteGeneration = 0;
export const hasLocalWrites = () => writes.size > 0;
export async function settleLocalWrites() { while (writes.size) await Promise.all([...writes]); }
export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const mutating = /^(create_|save_timeline|save_review|save_library|save_document|delete_|rename_|reorder_|move_|import_)/.test(command) && command !== "create_auto_backup";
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
  importImageBytes: (projectId: string, bytes: number[], extension: string) => invoke<ImageAsset>("import_image_bytes", { projectId, bytes, extension }),
  listImageAssets: (projectId: string) => invoke<ImageAsset[]>("list_image_assets", { projectId }),
  importRemoteImage: (projectId: string, url: string) => invoke<ImageAsset>("import_remote_image", { projectId, url }),
  renameProject: (projectId: string, name: string) => invoke<Project>("rename_project", { projectId, name }),
  deleteProject: (projectId: string) => invoke<void>("delete_project", { projectId }),
  listDocuments: (projectId: string) => invoke<ProjectDocument[]>("list_documents", { projectId }),
  listDirectories: (projectId: string) => invoke<ProjectDirectory[]>("list_directories", { projectId }),
  listSettingTypeColors: (projectId: string) => invoke<Record<string, TypeColor>>("list_setting_type_colors", { projectId }),
  createDocument: (projectId: string, title: string, kind: DocumentKind, directoryId: string | null = null, setting?: SettingProfile, typeColor?: TypeColor) => invoke<ProjectDocument>("create_document_with_profile", { projectId, title, kind, directoryId, setting, typeColor }),
  createDirectory: (projectId: string, title: string, kind: DocumentKind) => invoke<ProjectDirectory>("create_directory", { projectId, title, kind }),
  renameDirectory: (projectId: string, directoryId: string, title: string) => invoke<ProjectDirectory>("rename_directory", { projectId, directoryId, title }),
  saveDocument: (projectId: string, document: ProjectDocument, typeColor?: TypeColor) => invoke<ProjectDocument>("save_document_versioned", { projectId, document, typeColor }),
  deleteDocument: (projectId: string, documentId: string) => invoke<void>("delete_document", { projectId, documentId }),
  deleteDirectory: (projectId: string, directoryId: string) => invoke<void>("delete_directory", { projectId, directoryId }),
  reorderDocuments: (projectId: string, kind: DocumentKind, directoryId: string | null, documentIds: string[]) => invoke<void>("reorder_documents", { projectId, kind, directoryId, documentIds }),
  moveDocument: (projectId: string, documentId: string, directoryId: string | null) => invoke<void>("move_document", { projectId, documentId, directoryId }),
  reorderDirectories: (projectId: string, kind: DocumentKind, directoryIds: string[]) => invoke<void>("reorder_directories", { projectId, kind, directoryIds }),
  listBacklinks: (projectId: string, targetDocumentId: string) => invoke<Backlink[]>("list_backlinks", { projectId, targetDocumentId }),
};
