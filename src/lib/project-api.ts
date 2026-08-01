import { invoke } from "@tauri-apps/api/core";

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
  sortOrder: number;
  updatedAt: string;
};
export type ImageAsset = { id: string; path: string };

export const projectApi = {
  projectsRootPath: () => invoke<string>("projects_root_path"),
  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (name: string) => invoke<Project>("create_project", { name }),
  exportProject: (projectId: string, destination: string) => invoke<void>("export_project", { projectId, destination }),
  importProject: (sourcePath: string) => invoke<Project>("import_project", { sourcePath }),
  importLocalImage: (projectId: string, sourcePath: string) => invoke<ImageAsset>("import_local_image", { projectId, sourcePath }),
  importRemoteImage: (projectId: string, url: string) => invoke<ImageAsset>("import_remote_image", { projectId, url }),
  renameProject: (projectId: string, name: string) => invoke<Project>("rename_project", { projectId, name }),
  deleteProject: (projectId: string) => invoke<void>("delete_project", { projectId }),
  listDocuments: (projectId: string) => invoke<ProjectDocument[]>("list_documents", { projectId }),
  createDocument: (projectId: string, title: string, kind: DocumentKind) => invoke<ProjectDocument>("create_document", { projectId, title, kind }),
  saveDocument: (projectId: string, document: ProjectDocument) => invoke<string>("save_document", { projectId, document }),
  deleteDocument: (projectId: string, documentId: string) => invoke<void>("delete_document", { projectId, documentId }),
  reorderDocuments: (projectId: string, kind: DocumentKind, documentIds: string[]) => invoke<void>("reorder_documents", { projectId, kind, documentIds }),
  syncDocumentReferences: (projectId: string, sourceDocumentId: string, targetDocumentIds: string[]) => invoke<void>("sync_document_references", { projectId, sourceDocumentId, targetDocumentIds }),
  listBacklinks: (projectId: string, targetDocumentId: string) => invoke<Backlink[]>("list_backlinks", { projectId, targetDocumentId }),
};
