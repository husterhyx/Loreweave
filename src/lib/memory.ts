import { invoke } from "./project-api";

export const projectTypes = {
  general: "通用", novel: "小说", game: "游戏剧本", animation: "动画剧本",
  screen: "影视剧本", comic: "漫画", custom: "自定义",
};
export const kinds = {
  principle: "创作原则", decision: "已定决策", preference: "创作偏好",
  rejected: "已否决方案", question: "待解决问题", summary: "文档摘要", event: "关键事件",
};
export type Kind = keyof typeof kinds;
export const statuses = { candidate: "待确认", confirmed: "已确认", superseded: "已替代", archived: "已归档" };
export type Profile = {
  projectType: keyof typeof projectTypes;
  customName: string;
  brief: string;
  autoAccept: Kind[];
  modules: Record<string, unknown>;
};
export const initialProfile: Profile = { projectType: "general", customName: "", brief: "", autoAccept: [], modules: {} };
export const autoAcceptKinds: Kind[] = ["summary", "event", "question"];
export const newProjectProfile: Profile = { ...initialProfile, autoAccept: autoAcceptKinds };
export const validProfile = (p: Profile) => p.projectType !== "custom" || !!p.customName.trim();
export type Memory = {
  event?: { eventId:string; title:string; start?:string };
  id: string;
  status: keyof typeof statuses;
  kind: Kind;
  text: string;
  tags: string[];
  documentId: string | null;
  sourceState: "none" | "missing" | "stale" | "current";
  excerpt: string | null;
  replaces: string | null;
  revision: string;
  author: "mcp" | "author";
  updatedAt: number;
};
export type Library = { revision: string; profile: Profile; entries: Memory[] };
export type LibraryAction =
  | { type: "add"; draft: Pick<Memory, "text" | "tags" | "kind" | "documentId" | "excerpt"> & {
    sourceRevision?: string; replaces?: string; replacesRevision?: string;
  }; candidateId?: string }
  | { type: "profile"; profile: Profile }
  | { type: "confirmSource"; id: string; sourceRevision: string }
  | { type: "accept" | "archive" | "delete"; id: string };

export const libraryApi = {
  load: (projectId: string) => invoke<Library>("project_library", { projectId }),
  save: (projectId: string, expectedRevision: string, action: LibraryAction) =>
    invoke<Library>("save_library", { projectId, expectedRevision, action }),
};
