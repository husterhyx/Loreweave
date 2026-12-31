import "../styles/branches.css";
import "../styles/setting-links.css";
import {BodyRoute} from "../components/RouteScope";
import { PreviewRoutes } from "../components/PreviewRoutes";
import { PassageTools } from "../components/PassageTools";
import {GitBranch} from "lucide-react";
import Relations, {SettingRelations} from "../components/Relations";
import {Network as RelationIcon} from "lucide-react";
import {relationCount, type Request as RelationRequest} from "../lib/relations";
import {timelineApi,type Board} from "../lib/timeline";
import SettingCard, { CoverImage } from "../components/SettingCard";
import SettingForm from "../components/SettingForm";
import SettingImpact from "../components/SettingImpact";
import { settingPreview, type SettingCardData, settingColor, type TypeColor, typeLabel, nameConflict, settingText, type SettingProfile } from "../lib/settings";
import {useStoryTime,TimeChip,TimePanel} from "../components/StoryTime";
import { openTimelineSession, type TimelineRequest, type TimelineSession } from "../lib/timeline";
import { GitCommitVertical } from "lucide-react";
import ReviewCenter, { ReviewCounts } from "../components/ReviewCenter";
import type { WritingSeed } from "../lib/writingContext";
import { useReviews } from "../lib/reviews";
import { LocalCheckBar, type VisitLocation } from "../components/LocalChecks";
import { stillNeedsCheck, type CheckVisit } from "../lib/localChecks";
import MemoryCenter, { ProfileFields, type LibraryRequest } from "../components/MemoryCenter";
import { newProjectProfile, validProfile } from "../lib/memory";
import { NewLayout, WorkbenchSettings, useWorkbench, withLayout, layoutFor } from "../components/Workbench";
import { ScenePanel, SceneEditor, SceneTree } from "../components/ScenePanel";
import { DocumentIcon, DocumentIconPicker } from "../components/DocumentIcons";
import { goToScene } from "../components/SceneBoundary";
import SceneBoard from "../components/SceneBoard";
import { UpdateNotice, useUpdateDownload, type UpdateInfo } from "../components/AppUpdate";
import type { SceneMutation } from "../lib/scenes";
import { invoke as invokeProject } from "../lib/project-api";
import { PanelsTopLeft, PanelLeftClose, PanelLeftOpen, SlidersHorizontal as WorkbenchIcon } from "lucide-react";
import { mcpApi } from "../lib/mcp-api";
import { mergeDeltas, mergeDocuments, readDelta, type WorkspaceDelta } from "../lib/mcp-refresh";
import { waitForMcpEditor, type EditorBusyReason } from "../lib/mcp-editor-ready";
import { listen } from "@tauri-apps/api/event";
import { cloudApi } from "../lib/cloud-api";
import { type LinkBatch, type RelatedEdit, type SavedDocument, type PlacementChange, settleLocalWrites, localWriteGeneration, hasLocalWrites } from "../lib/project-api";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type * as React from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyPlacementChange, rebaseRecoveryDraft, SaveFailures, SaveQueue, clearDraft, conflictRecords, removeConflictRecord, type ConflictRecord, type ConflictLocation, type ConflictDraft, linkPreview, manualTargetFor, otherDocuments, recoverable, searchIndex, type Draft } from "../lib/workspace";
import { ProjectHealth, Recovery } from "../components/ProjectSafety";
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen, GripVertical, Search, Trash2 } from "lucide-react";
import {
  BookMarked,
  Clock,
  Flag,
  Plus,
} from "lucide-react";
import { importEmbeddedImage, readClipboardFile, type ImportClipboardImages } from "../lib/richPaste";
import RichEditor, { type ImagePickerTarget } from "../components/RichEditor";
import { addDocumentReferences, countReferenceOccurrences, extractReferenceIds } from "../components/DocumentReference";
import { countManualDocumentLinkOccurrences, extractManualDocumentLinkIds } from "../components/ManualLink";
import { FlagInspector, FlagPlanCount } from "../components/FlagInspector";
import { alignFlagTokenTitles, flagTokenTitles, renameFlagTokenTitles } from "../components/FlagReference";
import { compareVersions, documentCharacterCount, documentOutline, searchSnippet, type OutlineItem, type PreviewPayload, type PreviewPart } from "../lib/content-utils";
import {
  projectApi,
  type Backlink,
  type DocumentKind,
  type ProjectDirectory,
  type Project,
  type ProjectDocument,
  type ImageAsset,
  type ImportedImage,
} from "../lib/project-api";

const Branches = lazy(() => import("../components/Branches"));
const Timeline = lazy(() => import("../components/Timeline"));
const McpSettings = lazy(() => import("../components/McpSettings"));
const CloudSettings = lazy(() => import("../components/CloudSettings"));
const ReadingRoom = lazy(() => import("../components/ReadingRoom"));
const kinds: { value: DocumentKind; label: string }[] = [
  { value: "setting", label: "设定" },
  { value: "body", label: "正文" },
  { value: "note", label: "补充说明" },
  { value: "flag", label: "伏笔（Flag）" },
];
const fonts = [
  { value: "default", label: "默认字体" },
  { value: "serif", label: "衬线" },
  { value: "sans", label: "无衬线" },
  { value: "songti", label: "宋体" },
  { value: "yahei", label: "微软雅黑" },
  { value: "heiti", label: "黑体" },
  { value: "kaiti", label: "楷体" },
  { value: "fangsong", label: "仿宋" },
] as const;
type EditorFont = (typeof fonts)[number]["value"];
type EditorSpacing = "compact" | "standard" | "relaxed";
type EditorTextScale = "small" | "standard" | "large";
const kindLabel = (kind: DocumentKind) =>
  kinds.find((item) => item.value === kind)?.label ?? kind;
// Kept as a named setting so the future preferences panel can expose it
// without changing how previews and automatic references are generated.
const DEFAULT_REFERENCE_PREVIEW_CHARACTER_LIMIT = 180;
const MAX_DOCUMENT_TITLE_LENGTH = 20;
const PREVIEW_BOUNDARY_WHEEL_DISTANCE = 1000;
const PREVIEW_BOUNDARY_KEY_ATTEMPTS = 2;
const PREVIEW_BOUNDARY_IDLE_MS = 520;
type SearchResult = { document: ProjectDocument; snippet: string };
type SettingsTab = "appearance" | "writing" | "storage" | "about" | "ai";
type ThemeMode = "dark" | "light" | "auto";
type NavigationEntry = { documentId: string; scrollTop: number; preview: boolean };
type NavigationHistory = { entries: NavigationEntry[]; index: number };
type WorkspaceState = { projectId: string; documentId: string; scrollTop: number; preview: boolean };
// Navigation history is optional. Exhausted browser storage must not prevent a
// pending document from reaching the database or block conflict recovery.
function cacheWorkspace(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Keep the workspace usable without persisting its position. */ }
}
const WORKSPACE_STATE_KEY = "loreweave.workspace-state";
const PROJECT_WORKSPACES_KEY = "loreweave.project-workspaces";
const PROJECT_RECENCY_KEY = "loreweave.project-recency";
const DOCUMENT_POSITIONS_KEY = "loreweave.document-positions";
function readWorkspaceState(): WorkspaceState | null {
  try {
    const state = JSON.parse(localStorage.getItem(WORKSPACE_STATE_KEY) ?? "null");
    return state && typeof state.projectId === "string" && typeof state.documentId === "string"
      ? state as WorkspaceState
      : null;
  } catch {
    return null;
  }
}
function readProjectWorkspaces(): Record<string, WorkspaceState> {
  try {
    const workspaces = JSON.parse(localStorage.getItem(PROJECT_WORKSPACES_KEY) ?? "{}");
    return workspaces && typeof workspaces === "object" ? workspaces as Record<string, WorkspaceState> : {};
  } catch {
    return {};
  }
}
function readProjectRecency(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(PROJECT_RECENCY_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
function orderProjectsByRecency(items: Project[]): Project[] {
  const ranks = new Map(readProjectRecency().map((id, index) => [id, index]));
  return [...items].sort((left, right) => (ranks.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(right.id) ?? Number.MAX_SAFE_INTEGER) || left.name.localeCompare(right.name));
}
function documentPositionKey(projectId: string, documentId: string) {
  return `${projectId}:${documentId}`;
}
const previewLimitOptions = [100, 180, 240, 360];
const autoSaveDelayOptions = [
  { value: 300, label: "快速（0.3 秒）" },
  { value: 550, label: "标准（0.5 秒）" },
  { value: 1000, label: "舒缓（1 秒）" },
  { value: 2000, label: "节省写入（2 秒）" },
];
function assetSources(assets: ImageAsset[]) {
  return new Map(assets.map((asset) => [asset.id, convertFileSrc(asset.path)]));
}
function hydrateDocumentImageSources(documents: ProjectDocument[], sourceByAssetId: ReadonlyMap<string,string>) {
  if (!sourceByAssetId.size) return documents;
  return documents.map((document) => {
    if (!document.content.includes('"assetId"')) return document;
    try {
      const content = JSON.parse(document.content) as unknown;
      let changed = false;
      const visit = (value: unknown) => {
        if (Array.isArray(value)) { value.forEach(visit); return; }
        if (!value || typeof value !== "object") return;
        const node = value as Record<string, unknown>;
        const attrs = node.attrs;
        if (node.type === "image" && attrs && typeof attrs === "object") {
          const imageAttributes = attrs as Record<string, unknown>;
          const source = typeof imageAttributes.assetId === "string" ? sourceByAssetId.get(imageAttributes.assetId) : null;
          if (source && imageAttributes.src !== source) { imageAttributes.src = source; changed = true; }
        }
        Object.values(node).forEach(visit);
      };
      visit(content);
      return changed ? { ...document, content: JSON.stringify(content) } : document;
    } catch { return document; }
  });
}
const autoBackupIntervalOptions = [
  { value: 0, label: "关闭" },
  { value: 15 * 60 * 1000, label: "每 15 分钟" },
  { value: 30 * 60 * 1000, label: "每 30 分钟" },
  { value: 60 * 60 * 1000, label: "每 1 小时" },
];
const autoBackupRetentionOptions = [3, 5, 10, 20];
const AUTO_BACKUP_LAST_RUN_KEY = "loreweave.auto-backup-last-run";
const UPDATE_CHECK_LAST_RUN_KEY = "loreweave.update-check-last-run";
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/husterhyx/Loreweave/releases/latest";
async function readAppVersion() {
  const version = (await getVersion()).trim();
  if (!/^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/i.test(version)) throw new Error("当前应用版本号无效");
  return version;
}
function updatePublishedLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "发布日期未知" : date.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

function SearchHighlight({ text, query }: { text: string; query: string }) {
  const keyword = query.trim();
  if (!keyword) return text;
  const normalizedText = text.toLocaleLowerCase();
  const normalizedKeyword = keyword.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = normalizedText.indexOf(normalizedKeyword, cursor);
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(<mark key={`${index}-${cursor}`}>{text.slice(index, index + keyword.length)}</mark>);
    cursor = index + keyword.length;
    index = normalizedText.indexOf(normalizedKeyword, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function displayUpdatedAt(updatedAt: string) {
  if (!updatedAt || updatedAt === "刚刚") return "刚刚";
  const date = new Date(`${updatedAt.replace(" ", "T").replace(/Z$/, "")}Z`);
  if (Number.isNaN(date.getTime())) return updatedAt.slice(0, 16);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const importingImage = "正在导入图片…";
const fetchingImage = "正在获取图片…";
function statusTone(status: string) {
  if (status.includes("失败") || status.includes("无法")) return "is-error";
  if (status.includes("不能") || status.includes("不能为空") || status.includes("最多")) return "is-warning";
  return status === "所有更改已保存" ? "is-saved" : "";
}

type DeleteTarget = {
  projectId: string;
  id: string;
  kind: DocumentKind;
  title: string;
} & ({ scope: "document"; revision: string } | { scope: "directory"; revisions: Record<string, string> });

function matchesDeleteTarget(target: DeleteTarget, docs: ProjectDocument[], folders: ProjectDirectory[]) {
  if (target.scope === "document") {
    const doc = docs.find(d => d.id === target.id);
    return doc?.revision === target.revision && doc.title === target.title && doc.kind === target.kind;
  }
  const folder = folders.find(f => f.id === target.id);
  if (folder?.title !== target.title || folder.kind !== target.kind) return false;
  const members = docs.filter(d => d.directoryId === target.id);
  return members.length === Object.keys(target.revisions).length &&
    members.every(d => d.revision && d.revision === target.revisions[d.id]);
}

type Placement = { projectId: string; directoryId: string | null; order: Map<string, number> };
function placedDocuments(items: ProjectDocument[], placement: Placement) {
  return items.map(item => {
    const sortOrder = placement.order.get(item.id);
    if (sortOrder === undefined || (item.directoryId === placement.directoryId && item.sortOrder === sortOrder)) return item;
    return { ...item, directoryId: placement.directoryId, sortOrder };
  });
}

type RowActions = {
  scene: (docId:string,id:string)=>void;
  hover: (event: React.MouseEvent, item: ProjectDocument) => void;
  leave: () => void;
  select: (id: string) => void;
  menu: (event: React.MouseEvent, id: string) => void;
  drag: (event: React.PointerEvent, item: ProjectDocument) => void;
};
const SidebarRow = memo(function SidebarRow({ item, actions, detailed, draggable, className, scenes }: {
  scenes: string | undefined;
  item: ProjectDocument; actions: React.RefObject<RowActions>; detailed: boolean;
  draggable: boolean; className: string;
}) {
  const row = <div role="button" tabIndex={0} data-document-id={item.id} data-document-kind={item.kind}
    className={className}
    onMouseEnter={event => actions.current.hover(event, item)}
    onMouseLeave={() => actions.current.leave()}
    onContextMenu={event => actions.current.menu(event, item.id)}
    onKeyDown={event => {
      if (event.key === "Enter" || event.key === " ") actions.current.select(item.id);
    }}
    onClick={() => actions.current.select(item.id)}>
    <DocumentIcon icon={item.icon} kind={item.kind} color={item.iconColor} />
    {detailed ? <span className="lw-subtitle">{item.title}<small>{item.setting?.summary || "待补充介绍"}</small></span> : <span>{item.title}</span>}
    {draggable && <span className="drag-handle" title="拖动以调整顺序" onPointerDown={event => actions.current.drag(event, item)}><GripVertical size={14} strokeWidth={1.7} /></span>}
  </div>;
  return scenes && item.kind === "body"
    ? <SceneTree key={scenes} projectId={scenes} doc={item} jump={id => actions.current.scene(item.id,id)}>{row}</SceneTree>
    : row;
});

// Reconcile only the groups containing a changed, selected or dragged item.
// Keep the DOM order used for keyboard focus and drop targets. Schedule
// off-screen layout once per group instead of once per document.
type RowGroup = {
  scenes: string | undefined;
  items: ProjectDocument[]; actions: React.RefObject<RowActions>;
  detailed: boolean; draggable: boolean; large: boolean;
  active: string | null; dragging: string | null; over: string | null;
};
const SidebarGroup = memo(function SidebarGroup({items, actions, detailed, draggable, large, active, dragging, over, scenes}: RowGroup) {
  const rows = items.map(item => <SidebarRow key={item.id} actions={actions} item={item} detailed={detailed}
    scenes={scenes}
    draggable={draggable}
    className={`${item.id === active ? "active " : ""}document-item ${dragging === item.id ? "is-dragging" : ""} ${over === item.id ? "is-drag-over" : ""}`} />);
  if (!large) return rows;
  return <div className="lw-doc-group" style={{
    contentVisibility: items.some(item => item.id === active) ? "visible" : "auto",
    containIntrinsicHeight: `auto ${items.length * (detailed ? 48 : 30)}px`,
  }}>{rows}</div>;
}, (a, b) => a.actions === b.actions && a.large === b.large && a.detailed === b.detailed && a.scenes === b.scenes &&
  a.draggable === b.draggable && a.items.length === b.items.length &&
  a.items.every((item, i) => item === b.items[i] &&
    (item.id === a.active) === (item.id === b.active) &&
    (item.id === a.dragging) === (item.id === b.dragging) &&
    (item.id === a.over) === (item.id === b.over)));

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProjectState] = useState<Project | null>(null);
  const selecting = useRef(0);
  const activeProjectId = useRef<string | undefined>(undefined);
  function setProject(next: Project | null) {
    if (activeProjectId.current !== next?.id) {
      clearExternalRefresh();
      workspaceLoaded();
      setLinkBatch(null);
      setRecallFocus(undefined);
      profileRequest.current++;
      setProfileDraft(null);
      setSavingDocumentForm(false);
      setDialog(current => current === "setting" || current === "document" || current === "directory" ? null : current);
      setPlacement(null);
      setDirectoryPlacement(null);
      directoryDragRef.current = null;
      directoryDragOverRef.current = null;
      setPromotion(null);
      setDeleteTarget(null);
      setDeleteError("");
      setImagePickerOpen(false);
      setInspectorPreview(null);
      setRenameDirectoryId(null);
      setRenameDocumentId(null);
      setDirectoryContextMenu(null);
      setContextMenu(null);
      dragRef.current = null;
      dragOverRef.current = null;
    }
    activeProjectId.current = next?.id;
    setProjectState(next);
  }
  // A refresh may start after navigation begins, while the old project is
  // still rendered. Check both the navigation request and the committed ID.
  function isActiveProject(request: number) {
    return request === selecting.current && project?.id === activeProjectId.current;
  }
  const [workspaceDocs, setDocumentsState] = useState<ProjectDocument[]>([]);
  // Only navigation, editing and local recovery operate on the entire workspace.
  // All story, review, search and link pickers receive published documents.
  const documents = useMemo(() => workspaceDocs.filter(d => !d.recovery), [workspaceDocs]);
  const copies = useMemo(() => workspaceDocs.filter(d => d.recovery), [workspaceDocs]);
  const repeatedCopyTitles = useMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const doc of copies) {
      if (seen.has(doc.title)) repeated.add(doc.title);
      seen.add(doc.title);
    }
    return repeated;
  }, [copies]);
  // A save can commit before React renders its new revision. Follow-up writes
  // need the committed base even in that interval.
  const documentsRef = useRef(workspaceDocs);
  function setDocuments(update: ProjectDocument[] | ((items: ProjectDocument[]) => ProjectDocument[])) {
    const next = typeof update === "function" ? update(documentsRef.current) : update;
    documentsRef.current = next;
    setDocumentsState(next);
  }
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(
    () => localStorage.getItem("loreweave.inspector-open") !== "false",
  );
  const [projectPopup, setProjectPopup] = useState<"picker" | "menu" | null>(null);
  const [projectPickerQuery, setProjectPickerQuery] = useState("");
  const [welcomeProjectQuery, setWelcomeProjectQuery] = useState("");
  const [flagEditor,attachFlag]=useState<import("@tiptap/core").Editor|null>(null);
  const [flagCountHost, setFlagCountHost] = useState<HTMLSpanElement | null>(null);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [imageMode, setImageMode] = useState<"local" | "url">("local");
  const [imageUrl, setImageUrl] = useState("");
  const [saveRemoteImage, setSaveRemoteImage] = useState(true);
  const [imageError, setImageError] = useState("");
  const imagePickerRef = useRef<ImagePickerTarget | null>(null);
  const imagePickerRevision = useRef(0);
  const [flagFocusRequest, setFlagFocusRequest] = useState<{ id: number; tokenId: string | null; targetId?: string; occurrenceIndex?: number } | null>(null);
  const [sources, setSources] = useState(() => new Map<string, string>());
  function hydrateProject(items: ProjectDocument[], assets: ImageAsset[]) {
    const next = assetSources(assets);
    setSources(next);
    return hydrateDocumentImageSources(items,next);
  }
  const [inspectorPreview, setInspectorPreview] = useState<{ card?: SettingCardData; right?:number; title: string; kind: DocumentKind; preview: string; previewParts: PreviewPart[]; x: number; y: number } | null>(null);
  const flagFocusSequenceRef = useRef(0);
  const [query, setQuery] = useState("");
  const [searchKind, setSearchKind] = useState<"all" | DocumentKind>("all");
  const [searchFocusRequest, setSearchFocusRequest] = useState<import("../components/RichEditor").SearchFocus | null>(null);
  const searchFocusSequenceRef = useRef(0);
  const [recallFocus, setRecallFocus] = useState<import("../components/recall").RecallRequest>();
  const [outlineFocusRequest, setOutlineFocusRequest] = useState<{ id: number; index: number } | null>(null);
  const outlineFocusSequenceRef = useRef(0);
  const sidebarNavRef = useRef<HTMLElement | null>(null);
  const sidebarNavigationRequestRef = useRef(false);
  const [activeOutlineIndex, setActiveOutlineIndex] = useState<number | null>(null);
  const [newProfile, setNewProfile] = useState(newProjectProfile);
  const bench=useWorkbench(project?.id);
  const [configuring,configure]=useState(false);
  const [focused,focusWriting]=useState(false);
  const [boardOpen,openScenes]=useState(false);
  const [sceneEpoch,resetSceneEditor]=useState(0);
  const [sceneTarget,targetScene]=useState<{projectId:string;docId:string;id:string}>();
  const sceneWrite=useRef(false);
  useEffect(()=>{configure(false);focusWriting(false);openScenes(false)},[project?.id]);
  useEffect(()=>{
    if(!focused)return;
    const leave=(e:KeyboardEvent)=>{
      if(e.key==="Escape"&&!e.isComposing&&!document.querySelector(".overlay,[role=dialog]"))focusWriting(false)
    };
    window.addEventListener("keydown",leave);
    return ()=>window.removeEventListener("keydown",leave)
  },[focused]);
  const [branchView,setBranchView]=useState<{projectId:string;active:boolean;seed?:import("../lib/audit").AuditPreview}>();
  const [readingProject,readProject]=useState<string>();
  const [resumeTrial,offerResume]=useState(false);
  useEffect(()=>{readProject(undefined);offerResume(false)},[project?.id]);
  async function withSavedProject(open: (current: () => boolean) => void | Promise<void>, checkBusy = true) {
    if (!project) return;
    const request = selecting.current;
    const current = () => isActiveProject(request);
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (!current()) return;
      if (checkBusy && mcpBusyRef.current()) throw Error("请先处理草稿或等待同步完成");
      await open(current);
    } catch (error) {
      if (current()) setStatus(String(error));
    }
  }
  async function openReader() {
    if (project) await withSavedProject(() => readProject(project.id));
  }
  useEffect(()=>setBranchView(undefined),[project?.id]);
  async function openBranches(seed?: import("../lib/audit").AuditPreview) {
    if (!project) return;
    await withSavedProject(() => {
      story.refresh();
      setBranchView({projectId:project.id,active:true,seed});
    });
  }
  const [relationRequest,showRelations]=useState<{projectId:string;request:RelationRequest;board:Board}>()
  useEffect(()=>{showRelations(undefined)},[project?.id])
  const [timelineSession, setTimelineSession] = useState<TimelineSession | null>(null);
  useEffect(() => {
    setTimelineSession(current => current?.projectId === project?.id ? current : null);
  }, [project?.id]);
  type ReviewRequest = {
    selection?: string;
    reviewId?: string;
    local?: boolean;
    inspection?: import("../lib/audit").AuditOpen;
    sceneId?: string;
    writingSeed?: WritingSeed;
  };
  const [reviewRequest, setReviewRequest] = useState<(ReviewRequest & { projectId: string }) | null>(null);
  const [visit, setVisit] = useState<CheckVisit>();
  const [visitError, setVisitError] = useState("");
  const [visitDeferred, deferVisit] = useState(false);
  const localVisit = visit?.projectId === project?.id ? visit : undefined;
  useEffect(() => { setVisit(undefined); setVisitError(""); }, [project?.id]);
  const [memoryRequest, setMemoryRequest] = useState<(LibraryRequest & { projectId: string }) | null>(null);
  const [projectName, setProjectName] = useState("");
  const [projectRenameName, setProjectRenameName] = useState("");
  const [documentName, setDocumentName] = useState("");
  const [newDocumentDirectoryId, setNewDocumentDirectoryId] = useState<string | null>(null);
  const [directoryName, setDirectoryName] = useState("");
  const [directoryTitleError, setDirectoryTitleError] = useState("");
  const [renameDirectoryId, setRenameDirectoryId] = useState<string | null>(null);
  const [renameDirectoryTitle, setRenameDirectoryTitle] = useState("");
  const [renameDirectoryError, setRenameDirectoryError] = useState("");
  const [documentTitleError, setDocumentTitleError] = useState("");
  const [documentKind, setDocumentKind] = useState<DocumentKind>("body");
  const [dialog, setDialog] = useState<"project" | "document" | "directory" | "setting" | null>(null);
  const [typeColors, setTypeColors] = useState(() => new Map<string, TypeColor>());
  const [byType,setByType]=useState(()=>localStorage.getItem("lw-setting-view")==="type");
  const [savingDocumentForm, setSavingDocumentForm] = useState(false);
  const profileRequest = useRef(0);
  const [profileDraft, setProfileDraft] = useState<{
    projectId: string; navigation: number; request: number; editGeneration: number; document: ProjectDocument;
  } | null>(null);
  const formContext = useRef({ activeId, dialog });
  formContext.current = { activeId, dialog };
  const [renameProjectOpen, setRenameProjectOpen] = useState(false);
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [entering, setEntering] = useState(false);
  const [status, setStatus] = useState("正在加载…");
  const [collapsedKinds, setCollapsedKinds] = useState<Set<DocumentKind>>(
    () => new Set(),
  );
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [iconAnchor, setIconAnchor] = useState<HTMLButtonElement | null>(null);
  const [editorFont, setEditorFont] = useState<EditorFont>(
    () =>
      (localStorage.getItem("loreweave.editor-font") as EditorFont) ||
      "default",
  );
  const [editorSpacing, setEditorSpacing] = useState<EditorSpacing>(
    () =>
      (localStorage.getItem("loreweave.editor-spacing") as EditorSpacing) ||
      "standard",
  );
  const [editorTextScale, setEditorTextScale] = useState<EditorTextScale>(() => {
    const saved = localStorage.getItem("loreweave.editor-text-scale");
    return saved === "small" || saved === "large" || saved === "standard" ? saved : "standard";
  });
  const [collapsedDirectories, setCollapsedDirectories] = useState<Set<string>>(() => new Set());
  const [directories, setDirectories] = useState<ProjectDirectory[]>([]);
  const [referencePreviewCharacterLimit, setReferencePreviewCharacterLimit] = useState(() => {
    const saved = Number(localStorage.getItem("loreweave.reference-preview-limit"));
    return previewLimitOptions.includes(saved) ? saved : DEFAULT_REFERENCE_PREVIEW_CHARACTER_LIMIT;
  });
  const [autoSaveDelay, setAutoSaveDelay] = useState(() => {
    const saved = Number(localStorage.getItem("loreweave.auto-save-delay"));
    return autoSaveDelayOptions.some((option) => option.value === saved) ? saved : 550;
  });
  const [autoBackupInterval, setAutoBackupInterval] = useState(() => {
    const saved = Number(localStorage.getItem("loreweave.auto-backup-interval"));
    return autoBackupIntervalOptions.some((option) => option.value === saved) ? saved : 30 * 60 * 1000;
  });
  const [autoBackupRetention, setAutoBackupRetention] = useState(() => {
    const saved = Number(localStorage.getItem("loreweave.auto-backup-retention"));
    return autoBackupRetentionOptions.includes(saved) ? saved : 10;
  });
  const [reducedMotion, setReducedMotion] = useState(
    () => localStorage.getItem("loreweave.reduced-motion") === "true",
  );
  const [previewAutoPaging, setPreviewAutoPaging] = useState(
    () => localStorage.getItem("loreweave.preview-auto-paging") !== "false",
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("loreweave.theme-mode");
    return saved === "dark" || saved === "light" || saved === "auto" ? saved : "dark";
  });
  const [themeClock, setThemeClock] = useState(() => Date.now());
  const [projectsRootPath, setProjectsRootPath] = useState("");
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [autoUpdateCheck, setAutoUpdateCheck] = useState(() => localStorage.getItem("loreweave.auto-update-check") !== "false");
  const [lastUpdateCheck, setLastUpdateCheck] = useState(() => Number(localStorage.getItem(UPDATE_CHECK_LAST_RUN_KEY)) || 0);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState("");
  const [updateNoticeOpen, setUpdateNoticeOpen] = useState(false);
  const transfer = useUpdateDownload(updateInfo?.version);
  const upgrading = useRef(false);
  const closingWindow = useRef(false);
  const [navigationHistory, setNavigationHistory] = useState<NavigationHistory>({ entries: [], index: -1 });
  const [notification, setNotification] = useState<string | null>(null);
  const [linkBatch, setLinkBatch] = useState<LinkBatch | null>(null);
  const [undoingLinks, setUndoingLinks] = useState(false);
  const [previewReadingHint, setPreviewReadingHint] = useState<string | null>(null);
  const [previewReadingHintVisible, setPreviewReadingHintVisible] = useState(false);
  const notificationTimer = useRef<number | null>(null);
  const saveTimer = useRef<number | null>(null);
  const autoBackupInProgressRef = useRef<Promise<string> | null>(null);
  const autoBackupLastRunRef = useRef<Record<string, number>>((() => {
    try {
      const stored = JSON.parse(localStorage.getItem(AUTO_BACKUP_LAST_RUN_KEY) ?? "{}");
      return stored && typeof stored === "object" ? stored as Record<string, number> : {};
    } catch {
      return {};
    }
  })());
  const pageWrapRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRestoreRef = useRef<number | "end" | null>(null);
  const previewBoundaryNavigationRef = useRef<string | null>(null);
  const previewBoundaryWheelRef = useRef<{ direction: -1 | 1 | null; distance: number }>({ direction: null, distance: 0 });
  const previewBoundaryKeyRef = useRef<{ direction: -1 | 1 | null; attempts: number }>({ direction: null, attempts: 0 });
  const previewBoundaryIdleTimer = useRef<number | null>(null);
  const scrollSaveTimer = useRef<number | null>(null);
  const documentPositionsRef = useRef<Record<string, number>>((() => {
    try {
      const stored = JSON.parse(localStorage.getItem(DOCUMENT_POSITIONS_KEY) ?? "{}");
      return stored && typeof stored === "object" ? stored as Record<string, number> : {};
    } catch {
      return {};
    }
  })());
  const [conflict, setConflict] = useState<{
    draft: ConflictDraft;
    location: ConflictLocation;
    history?: ConflictRecord[];
    removing?: boolean;
  } | null>(null);
  const saveConflict = conflict?.draft;
  const [pendingSaveRef] = useState(() => new SaveQueue());
  const placementWrite = useRef<Promise<void> | null>(null);
  const [importing, setImporting] = useState(false);
  const [healthOpen,openHealth] = useState(false);
  const [recovery,setRecovery] = useState<Draft[]>([]);
  const draft = recovery[0];
  const [draftAction, setDraftAction] = useState<"restore" | "copy" | "keep" | "publish" | null>(null);
  const [promotion, setPromotion] = useState<{ doc: ProjectDocument; navigation: number; plain: boolean; error?: string } | null>(null);
  const [copyError, setCopyError] = useState("");
  const draftWrite = useRef<"savingCopies" | "writing" | null>(null);
  const closeFlush=useRef(flushPendingSave);
  closeFlush.current=flushPendingSave;
  useEffect(()=>{
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed=false;
    const win=getCurrentWindow();
    const listener=win.onCloseRequested(async e=>{
      if(disposed)return;
      e.preventDefault();
      if(closingWindow.current || upgrading.current)return;
      closingWindow.current=true;
      try {
        await saveBeforeExit();
        await win.destroy();
      } catch(e){setStatus("尚未关闭，保存失败 · "+String(e));closingWindow.current=false;}
    });
    return ()=>{disposed=true;void listener.then(stop=>stop());};
  },[pendingSaveRef]);
  const cloudBusyRef = useRef(false);
  const workspaceEditGeneration = useRef(0);
  const refreshSequence = useRef(0);
  type RefreshRequest = { projectId?: string; delta?: WorkspaceDelta };
  const pendingRefresh = useRef<RefreshRequest | null>(null);
  const [workspaceStatus, setWorkspaceStatus] = useState<"ready" | "loading" | "failed">("ready");
  // Once a notification was missed, an unrelated delta cannot certify the
  // cached documents. Keep this flag across dialog closes and retry attempts.
  const workspaceStale = useRef(false);
  function workspaceLoaded() {
    workspaceStale.current = false;
    setWorkspaceStatus("ready");
  }
  const refreshTimer = useRef<number | undefined>(undefined);
  const loadingDelta = useRef<RefreshRequest | null>(null);
  const externalRefreshRef = useRef<(delta?: WorkspaceDelta) => Promise<void>>(async () => {});
  externalRefreshRef.current = refreshExternalChanges;
  const drainRefreshRef = useRef<() => Promise<void>>(async () => {});
  drainRefreshRef.current = drainExternalRefresh;
  const mcpBusyRef = useRef<() => EditorBusyReason | null>(() => "local_write");
  mcpBusyRef.current = () => saveConflict || draft ? "save_conflict"
    : pendingSaveRef.current ? "pending_save"
    : dialog==="setting" || placementWrite.current || sceneWrite.current || hasLocalWrites() ? "local_write"
    : cloudBusyRef.current ? "cloud_sync" : null;
  useEffect(() => {
    let disposed = false;
    const removers: (() => void)[] = [];
    const register = async () => {
      const preflight = await listen<{ requestId: string }>("loreweave-mcp-preflight", e => {
        void waitForMcpEditor(() => disposed || upgrading.current ? "local_write" : mcpBusyRef.current())
          .then(reason => { if (!disposed) return mcpApi.ack(e.payload.requestId, reason !== null, reason); })
          .catch(error => setStatus(String(error)));
      });
      if (disposed) preflight(); else removers.push(preflight);
      const changed = await listen<{ delta?: WorkspaceDelta; autoLinks?: LinkBatch; undoneAutoLinks?: string; timelineOnly?:boolean; reviewOnly?: boolean; memoryOnly?: boolean; projectId?: string }>("loreweave-mcp-changed", e => {
        if(e.payload.timelineOnly && e.payload.projectId){
          window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:e.payload.projectId}));
          return;
        }
        if (e.payload.reviewOnly && e.payload.projectId) {
          window.dispatchEvent(new CustomEvent("loreweave-review-changed", { detail: e.payload.projectId }));
          return;
        }
        if (e.payload.memoryOnly && e.payload.projectId) {
          window.dispatchEvent(new CustomEvent("loreweave-memory-changed", { detail: e.payload.projectId }));
          return;
        }
        if (e.payload.delta && e.payload.projectId !== activeProjectId.current) {
          window.dispatchEvent(new Event("loreweave-local-saved"));
          return;
        }
        if (e.payload.projectId === activeProjectId.current) {
          if (e.payload.autoLinks) setLinkBatch(e.payload.autoLinks);
          if (e.payload.undoneAutoLinks) setLinkBatch(current =>
            current?.batchId === e.payload.undoneAutoLinks ? null : current);
        }
        void externalRefreshRef.current(e.payload.delta ?? undefined).catch(e => setStatus(String(e)));
        window.dispatchEvent(new Event("loreweave-local-saved"));
      });
      if (disposed) changed(); else removers.push(changed);
    };
    void register().catch(() => {});
    return () => { disposed = true; clearExternalRefresh(); removers.forEach(fn => fn()); };
  }, []);
  function clearExternalRefresh() {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = undefined;
    pendingRefresh.current = null;
    loadingDelta.current = null;
  }
  function scheduleExternalRefresh() {
    if (!pendingRefresh.current || refreshTimer.current !== undefined || pendingSaveRef.busy) return;
    if (loadingDelta.current && pendingRefresh.current.delta) return;
    // One bounded window, even during a continuous stream of notifications.
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = undefined;
      void drainRefreshRef.current().catch(e => setStatus(String(e)));
    }, 100);
  }
  async function refreshExternalChanges(delta?: WorkspaceDelta) {
    if (project?.id !== activeProjectId.current) return;
    if (workspaceStale.current) delta = undefined;
    setWorkspaceStatus("loading");
    const prior = pendingRefresh.current;
    pendingRefresh.current = {
      projectId: project?.id,
      delta: prior ? prior.delta && delta && mergeDeltas(prior.delta, delta) : delta,
    };
    if (delta) scheduleExternalRefresh();
    else {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = undefined;
      await drainExternalRefresh();
    }
  }
  async function drainExternalRefresh() {
    const job = pendingRefresh.current;
    if (!job || job.projectId !== activeProjectId.current || project?.id !== job.projectId) return;
    if (pendingSaveRef.busy) return; // flushPendingSave resumes after a successful save.
    if (hasLocalWrites()) {
      try { await settleLocalWrites(); } finally { scheduleExternalRefresh(); }
      return;
    }
    if (!job.delta) return refreshWorkspace("external", job);
    if (loadingDelta.current) return;
    loadingDelta.current = job;
    try {
      await refreshWorkspace("external", job);
    } finally {
      if (loadingDelta.current === job) {
        loadingDelta.current = null;
        scheduleExternalRefresh();
      }
    }
  }
  async function refreshWorkspace(source: "external" | "cloud", job?: RefreshRequest): Promise<void> {
    const refresh = ++refreshSequence.current;
    const atStart = pendingRefresh.current;
    const request = selecting.current;
    const editGeneration = workspaceEditGeneration.current;
    const writeGeneration = localWriteGeneration;
    const valid = () => refresh === refreshSequence.current && isActiveProject(request) &&
      pendingRefresh.current === atStart &&
      editGeneration === workspaceEditGeneration.current && writeGeneration === localWriteGeneration &&
      !pendingSaveRef.busy && !hasLocalWrites();
    let readingWorkspace = false;
    try {
      if (source === "cloud") {
        const result = await cloudApi.sync();
        if (result.error) throw new Error(result.error);
        if (!valid()) return;
      }
      readingWorkspace = true;
      if (job?.delta && project && !workspaceStale.current) {
        const { documentIds } = job.delta;
        const data = await readDelta(project.id, job.delta);
        if (!valid()) return;
        const docs = mergeDocuments(documentsRef.current, documentIds,
          hydrateDocumentImageSources(data.documents, sources),
          data.drafts && hydrateDocumentImageSources(data.drafts, sources));
        if (data.directories) setDirectories(data.directories);
        if (data.types) setTypeColors(new Map(Object.entries(data.types)));
        setDocuments(docs);
        setActiveId(id => docs.some(d => d.id === id) ? id : docs[0]?.id ?? null);
        setLinkBatch(batch => batch && docs.some(d => d.id === batch.settingId) ? batch : null);
        setReferenceRevision(v => v + 1);
        if (job.delta.timeline) story.refresh();
        if (job.delta.workbench) void bench.refresh();
        clearExternalRefresh();
        setWorkspaceStatus("ready");
        setStatus("AI 修改已同步到界面");
        return;
      }
      const items = await projectApi.listProjects();
      if (!valid()) return;
      const current = items.find(p => p.id === project?.id);
      const data = current ? await loadProjectData(current.id) : null;
      if (!valid()) return;
      setProjects(orderProjectsByRecency(items));
      if (project) {
        setProject(current ?? null);
        void bench.refresh();
        setTypeColors(new Map(Object.entries(data?.colors ?? {})));
        const docs = data ? hydrateProject(data.rawItems, data.imageAssets) : [];
        setLinkBatch(batch => batch && docs.some(d => d.id === batch.settingId) ? batch : null);
        setDocuments(docs);
        setDirectories(data?.directoryItems ?? []);
        setActiveId(id => docs.some(d => d.id === id) ? id : docs[0]?.id ?? null);
      }
      setReferenceRevision(v => v + 1);
      clearExternalRefresh();
      if (source === "external" || workspaceStale.current || atStart) story.refresh();
      if (source === "external") setStatus(workspaceStale.current ? "工作区资料已重新加载" : "AI 修改已同步到界面");
      workspaceLoaded();
    } catch (error) {
      if (valid()) {
        if (job) clearExternalRefresh();
        if (job?.delta && !workspaceStale.current) return refreshExternalChanges();
        if (readingWorkspace && project) {
          workspaceStale.current = true;
          setWorkspaceStatus("failed");
        }
        throw error;
      }
    } finally {
      // An edit may have started and finished while IPC was in flight.
      if (job && !job.delta && pendingRefresh.current === job) scheduleExternalRefresh();
    }
  }
  const cloudSyncRef = useRef<() => Promise<void>>(async () => {});
  cloudSyncRef.current = synchronizeCloud;
  useEffect(() => {
    let timer: number | undefined;
    let failures = 0;
    let retryAfter = 0;
    let live = true;
    const run = async () => {
      if (!live || Date.now() < retryAfter) return;
      try {
        const state = await cloudApi.status();
        if (!state.settings.enabled) return;
        await cloudSyncRef.current();
        const next = await cloudApi.status();
        if (next.error) throw new Error(next.error);
        failures = 0; retryAfter = 0;
      } catch { failures++; retryAfter = Date.now() + Math.min(300000, 3000 * 2 ** Math.min(failures, 7)); }
    };
    const saved = () => { clearTimeout(timer); timer = window.setTimeout(() => void run(), 3000); };
    const configured = () => { failures = 0; retryAfter = 0; void run(); };
    window.addEventListener("loreweave-local-saved", saved);
    window.addEventListener("loreweave-cloud-configured", configured);
    window.addEventListener("online", configured);
    const interval = window.setInterval(() => void run(), 30000);
    timer = window.setTimeout(() => void run(), 3000);
    return () => { live = false; clearTimeout(timer); clearInterval(interval); window.removeEventListener("loreweave-local-saved", saved); window.removeEventListener("loreweave-cloud-configured", configured); window.removeEventListener("online", configured); };
  }, []);
  async function synchronizeCloud() {
    const request = selecting.current;
    if (upgrading.current || cloudBusyRef.current || !isActiveProject(request)) return;
    cloudBusyRef.current = true;
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (!isActiveProject(request) || pendingSaveRef.busy || hasLocalWrites()) return;
      await refreshWorkspace("cloud");
    } finally { cloudBusyRef.current = false; }
  }

  const [directoryPlacement, setDirectoryPlacement] = useState<{ projectId: string; order: Map<string, number> } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dragOverDirectoryId, setDragOverDirectoryId] = useState<string | null>(null);
  const [dragOverRootKind, setDragOverRootKind] = useState<DocumentKind | null>(null);
  const [draggedDirectoryId, setDraggedDirectoryId] = useState<string | null>(null);
  const [dragOverDirectorySortId, setDragOverDirectorySortId] = useState<string | null>(null);
  const directoryDragOverRef = useRef<string | null>(null);
  const directoryDragRef = useRef<{ directoryId: string; kind: DocumentKind; startX: number; startY: number; dragging: boolean } | null>(null);
  const dragOverRef = useRef<{ documentId?: string; directoryId?: string | null } | null>(null);
  const dragRef = useRef<{
    documentId: string;
    kind: DocumentKind;
    startX: number;
    startY: number;
    dragging: boolean;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const deletionValid = deleteTarget && deleteTarget.projectId === project?.id &&
    (deleteTarget.scope === "directory" || deleteTarget.id === activeId) &&
    matchesDeleteTarget(deleteTarget, workspaceDocs, directories);
  useEffect(() => {
    if (deleteTarget && !deletionValid && !deleting) cancelChangedDeletion();
  }, [deleteTarget, deletionValid, deleting]);
  const [contextMenu, setContextMenu] = useState<{
    documentId: string;
    x: number;
    y: number;
  } | null>(null);
  const [kindContextMenu, setKindContextMenu] = useState<{ kind: DocumentKind; x: number; y: number } | null>(null);
  const [directoryContextMenu, setDirectoryContextMenu] = useState<{ directoryId: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDocumentId, setRenameDocumentId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameDocumentError, setRenameDocumentError] = useState("");
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [referenceRevision, setReferenceRevision] = useState(0);
  const isDayTheme = themeMode === "light" || (themeMode === "auto" && new Date(themeClock).getHours() >= 7 && new Date(themeClock).getHours() < 19);
  useEffect(() => setIconAnchor(null), [activeId, project?.id, preview]);
  const active = workspaceDocs.find((document) => document.id === activeId) ?? null;
  const welcomeProjectMatches = useMemo(() => {
    const query = welcomeProjectQuery.trim().toLocaleLowerCase();
    return query ? projects.filter((item) => item.name.toLocaleLowerCase().includes(query)) : projects;
  }, [projects, welcomeProjectQuery]);
  const projectPickerMatches = useMemo(() => {
    const query = projectPickerQuery.trim().toLocaleLowerCase();
    return query ? projects.filter((item) => item.name.toLocaleLowerCase().includes(query)) : projects;
  }, [projects, projectPickerQuery]);
  const readingBodyDocuments = useMemo(() => {
    const bodyDocuments = documents.filter((document) => document.kind === "body");
    const orderedDirectories = directories
      .filter((directory) => directory.kind === "body")
      .sort((left, right) => left.sortOrder - right.sortOrder);
    return [
      ...orderedDirectories.flatMap((directory) => bodyDocuments.filter((document) => document.directoryId === directory.id).sort((left, right) => left.sortOrder - right.sortOrder)),
      ...bodyDocuments.filter((document) => !document.directoryId).sort((left, right) => left.sortOrder - right.sortOrder),
    ];
  }, [directories, documents]);
  const story=useStoryTime({scenes:bench.shown("scenes"),projectId:project?.id,activeId:active?.recovery ? null : activeId,docs:readingBodyDocuments,status:setStatus,settings:documents,openRelations:point=>{void openRelations({stamp:point.stamp,edit:true})},
    navigate:id=>{navigateToDocument(id,{preview:false});pendingScrollRestoreRef.current=null},backup:()=>{if(project)void createAutomaticBackup(project.id)},
    prepare:async()=>{await flushPendingSave();await settleLocalWrites();if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成")}
  });
  const refreshInspection = useCallback(() => {
    if (workspaceStale.current) {
      // A successful full read also requests the current timeline.
      if (!pendingRefresh.current) void externalRefreshRef.current().catch(e => setStatus(String(e)));
    } else story.refresh();
  }, [story.refresh]);
  const impactTimeline = {
    board:story.board, timelineStatus:story.timelineStatus, timelineCurrent:story.timelineCurrent,
    workspaceStatus, refresh:refreshInspection,
  };
  const checkSettingDeletion = deleteTarget?.kind === "setting" &&
    (workspaceStatus !== "ready" || deleteTarget.scope === "document" || Object.keys(deleteTarget.revisions).length > 0);
  const waitingForImpact = checkSettingDeletion && (workspaceStatus !== "ready" || story.timelineStatus === "loading");
  const reviews = useReviews(project?.id, documents, referenceRevision, () => !!mcpBusyRef.current(),readingBodyDocuments,story.board,bench.shown("check")||!!reviewRequest||!!localVisit);
  useEffect(() => { if (!reviews.enabled) setVisit(undefined); }, [reviews.enabled]);
  useEffect(() => { deferVisit(false); }, [reviews.issues]);
  const localMessage = visitDeferred ? "资料正在更新，请检查保存状态后再定位。" : visitError;
  const visitLocal: VisitLocation = (step, filter, settingId) => {
    if (!project) return;
    const { location, group } = step;
    if (mcpBusyRef.current() || reviews.checking || reviews.error || !stillNeedsCheck(step, documents) ||
        !reviews.issues.includes(group) || (settingId && !documents.some(d => d.id === settingId && d.kind === "setting"))) {
      deferVisit(true);
      reviews.reload();
      return;
    }
    setVisitError("");
    deferVisit(false);
    setVisit({ projectId: project.id, step, filter });
    setReviewRequest(null);
    navigateToDocument(settingId || location.documentId, { preview: false, readingPosition: "start" });
    if (!settingId) {
      pendingScrollRestoreRef.current = null;
      setSearchFocusRequest({ id: ++searchFocusSequenceRef.current, local: location });
    }
  };
  const sceneTools = bench.shown("scenes");
  function jumpScene(docId:string,id:string){
    if(!project)return;
    openScenes(false);
    if(activeId!==docId)navigateToDocument(docId);
    pendingScrollRestoreRef.current=null;
    targetScene({projectId:project.id,docId,id});
  }
  useEffect(()=>{
    if(!sceneTarget||!story.editor||story.editor.isDestroyed||activeId!==sceneTarget.docId||project?.id!==sceneTarget.projectId)return;
    const editor=story.editor;
    const frame=requestAnimationFrame(()=>{
      if(editor.isDestroyed)return;
      if(!goToScene(editor,sceneTarget.id))setStatus("场景已变化，请重新选择");
      targetScene(undefined);
    });
    return ()=>cancelAnimationFrame(frame);
  },[sceneTarget,story.editor,activeId,project?.id,boardOpen]);
  function showScenes(){
    void withSavedProject(()=>{void bench.refresh();openScenes(true)});
  }
  async function saveScenes(edit:SceneMutation){
    if(!project||sceneWrite.current||mcpBusyRef.current())throw Error("请等待当前操作完成");
    const request=selecting.current;
    if(!isActiveProject(request)||activeProjectId.current!==project.id)throw Error("项目已切换");
    sceneWrite.current=true;
    try{
      const saved=await invokeProject<ProjectDocument[]>("save_scene_changes",{projectId:project.id,...edit});
      if(!isActiveProject(request))return;
      if(saved.length){
        const next=new Map(hydrateDocumentImageSources(saved,sources).map(d=>[d.id,d]));
        setDocuments(items=>items.map(d=>pendingSaveRef.latest(project.id,d.id)?.document??next.get(d.id)??d));
        if(activeId&&next.has(activeId))resetSceneEditor(v=>v+1);
        setReferenceRevision(n=>n+1);
        story.refresh();
      }
      await bench.refresh();
      void createAutomaticBackup(project.id);
    }finally{sceneWrite.current=false}
  }
  const activeBodyReadingIndex = active?.kind === "body" ? readingBodyDocuments.findIndex((document) => document.id === active.id) : -1;
  const previousBodyDocument = activeBodyReadingIndex > 0 ? readingBodyDocuments[activeBodyReadingIndex - 1] : null;
  const nextBodyDocument = activeBodyReadingIndex >= 0 && activeBodyReadingIndex < readingBodyDocuments.length - 1 ? readingBodyDocuments[activeBodyReadingIndex + 1] : null;
  // Preview the drop in the sidebar only. A rejected write must never replace
  // the editor's text, revision, or an edit queued while the drop was pending.
  const visible = useMemo(() => {
    const items = placement && placement.projectId === project?.id
      ? placedDocuments(documents, placement) : documents;
    return preview ? items.filter(d => d.kind !== "note" && d.kind !== "flag") : items;
  }, [documents, placement, project?.id, preview]);
  const searchResults = useMemo(() => {
    const keyword = query.trim();
    if (!keyword) return [];
    const normalizedKeyword = keyword.toLocaleLowerCase();
    return documents.filter((document) => (!preview || !["note", "flag"].includes(document.kind)) && (searchKind === "all" || document.kind === searchKind)).flatMap((document): SearchResult[] => {
      const titleIndex = document.title.toLocaleLowerCase().indexOf(normalizedKeyword);
      const {text:content, lower} = searchIndex(document);
      const contentIndex = lower.indexOf(normalizedKeyword);
      if (titleIndex < 0 && contentIndex < 0) {
        const text=settingText(document);
        const hit=text.toLocaleLowerCase().indexOf(normalizedKeyword);
        return hit<0 ? [] : [{document,snippet:searchSnippet(text,hit,keyword.length)}];
      }
      return [{ document, snippet: contentIndex >= 0 ? searchSnippet(content, contentIndex, keyword.length) : "" }];
    });
  }, [documents, preview, query, searchKind]);
  const outlineItems = useMemo(
    () => (active ? documentOutline(active.content) : []),
    [active?.content, active?.id],
  );
  const [selectOthers] = useState(() => otherDocuments());
  const [selectSettings] = useState(() => otherDocuments("setting"));
  const settingDocs = useMemo(() => selectSettings(documents, activeId), [documents, activeId, selectSettings]);
  const others = useMemo(() => selectOthers(documents, activeId), [documents, activeId, selectOthers]);
  const referenceTargets = useMemo(
    () => settingDocs.map((document) => { const preview = settingPreview(document, sources, referencePreviewCharacterLimit, typeColors); return { id: document.id, title: document.title, card:preview.card, aliases:document.setting?.aliases, description:typeLabel(document)+" · "+(document.setting?.summary||preview.text), preview: preview.text, previewParts: preview.parts }; }),
    [settingDocs, referencePreviewCharacterLimit, sources, typeColors],
  );
  const targetFor = useMemo(() => manualTargetFor(referencePreviewCharacterLimit), [referencePreviewCharacterLimit]);
  const manualLinkTargets = useMemo(
    () => others.filter(d=>d.kind==="body" || d.kind==="note")
      .sort((a,b)=>Number(b.kind==="note")-Number(a.kind==="note"))
      .map(targetFor),
    [others, targetFor],
  );
  const flagTargets = useMemo(
    () => others.filter((document) => document.kind === "flag"),
    [others],
  );
  const activeBodyLinks = useMemo(() => {
    if (active?.kind !== "body") return [];
    const linkedIds = new Set([...extractReferenceIds(active.content), ...extractManualDocumentLinkIds(active.content)]);
    return [...linkedIds].map((id) => documents.find((document) => document.id === id)).filter((document): document is ProjectDocument => Boolean(document));
  }, [active, documents]);
  const backlinkItems = useMemo(() => {
    if (!active || active.kind === "body" || active.kind === "flag") return [];
    return backlinks.map((backlink) => {
      const source = documents.find((document) => document.id === backlink.id);
      const count = source ? countReferenceOccurrences(source.content, active.id) + countManualDocumentLinkOccurrences(source.content, active.id) : 1;
      return { ...backlink, count };
    }).sort((left, right) => right.count - left.count || left.title.localeCompare(right.title));
  }, [active, backlinks, documents]);
  useEffect(() => {
    void loadProjects().finally(() => {
      setEntering(true);
      window.setTimeout(() => setLoading(false), 280);
      window.setTimeout(() => setEntering(false), 850);
    });
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
      if (previewBoundaryIdleTimer.current) window.clearTimeout(previewBoundaryIdleTimer.current);
    };
  }, []);
  useEffect(() => {
    const closeContextMenu = () => { setContextMenu(null); setKindContextMenu(null); setDirectoryContextMenu(null); setProjectPopup(null); setPreferencesOpen(false); setImagePickerOpen(false); };
    document.addEventListener("click", closeContextMenu);
    return () => document.removeEventListener("click", closeContextMenu);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("reduced-motion", reducedMotion);
  }, [reducedMotion]);
  useEffect(() => {
    document.documentElement.classList.toggle("light-theme", isDayTheme);
  }, [isDayTheme]);
  useEffect(() => {
    if (themeMode !== "auto") return;
    const timer = window.setInterval(() => setThemeClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [themeMode]);
  useEffect(() => {
    let active = true;
    void readAppVersion().then(version => {
      if (active) setAppVersion(version);
    }).catch(() => {
      if (!active) return;
      setAppVersion("");
      setUpdateCheckError("未能读取当前应用版本，请点击「检查更新」重试");
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (import.meta.env.DEV || !appVersion || !autoUpdateCheck || Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS) return;
    void checkForUpdates(false);
  }, [appVersion, autoUpdateCheck, lastUpdateCheck]);
  useEffect(() => {
    if (!settingsOpen || projectsRootPath) return;
    void projectApi.projectsRootPath().then(setProjectsRootPath).catch(() => setProjectsRootPath("无法读取本地项目目录"));
  }, [projectsRootPath, settingsOpen]);
  useEffect(() => {
    setInspectorPreview(null);
    setImagePickerOpen(false);
    setImageError("");
    setActiveOutlineIndex(null);
  }, [activeId, preview]);
  const editorReadOnly = preview || !!promotion || boardOpen;
  useEffect(() => {
    // The cancelled session's callbacks can no longer clear their progress.
    // Leave any newer save or conflict message intact.
    setStatus(message => message === importingImage || message === fetchingImage ? "已取消图片插入" : message);
  }, [activeId, editorReadOnly]);
  useEffect(()=>{
    if(!inspectorPreview) return;
    const hide = ()=>setInspectorPreview(null);
    window.addEventListener("scroll",hide,true);
    window.addEventListener("pointerdown",hide,true);
    return ()=>{
      window.removeEventListener("scroll",hide,true);
      window.removeEventListener("pointerdown",hide,true);
    }
  },[inspectorPreview]);
  useEffect(() => {
    const targetDocument = documents.find((document) => document.id === activeId);
    if (!targetDocument) return;
    setCollapsedKinds((current) => {
      if (!current.has(targetDocument.kind)) return current;
      const next = new Set(current);
      next.delete(targetDocument.kind);
      return next;
    });
    if (targetDocument.directoryId) {
      setCollapsedDirectories((current) => {
        if (!current.has(targetDocument.directoryId!)) return current;
        const next = new Set(current);
        next.delete(targetDocument.directoryId!);
        return next;
      });
    }
  }, [activeId, documents]);
  useEffect(() => {
    if (!activeId || !sidebarNavigationRequestRef.current) return;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        const navigation = sidebarNavRef.current;
        const target = navigation?.querySelector<HTMLElement>(`[data-document-id="${activeId}"]`);
        if (!navigation || !target) return;
        const navigationBounds = navigation.getBoundingClientRect();
        const targetBounds = target.getBoundingClientRect();
        navigation.scrollTo({
          top: Math.max(0, navigation.scrollTop + targetBounds.top - navigationBounds.top - 12),
          behavior: "smooth",
        });
        sidebarNavigationRequestRef.current = false;
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeId, documents, collapsedDirectories, collapsedKinds]);
  useEffect(() => {
    const target = pendingScrollRestoreRef.current;
    if (target === null) return;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        pageWrapRef.current?.scrollTo({ top: target === "end" ? pageWrapRef.current.scrollHeight : target, behavior: "auto" });
        pendingScrollRestoreRef.current = null;
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeId]);
  useEffect(() => {
    previewBoundaryNavigationRef.current = null;
    previewBoundaryWheelRef.current = { direction: null, distance: 0 };
    previewBoundaryKeyRef.current = { direction: null, attempts: 0 };
    if (previewBoundaryIdleTimer.current) window.clearTimeout(previewBoundaryIdleTimer.current);
    setPreviewReadingHintVisible(false);
  }, [activeId]);
  useEffect(() => {
    if (!project || !active || active.recovery) { setBacklinks([]); return; }
    let stale = false;
    void projectApi.listBacklinks(project.id, active.id)
      .then(rows => { if (!stale) setBacklinks(rows); })
      .catch(() => { if (!stale) setBacklinks([]); });
    return () => { stale = true; };
  }, [project, active?.id, active?.kind, referenceRevision]);
  useEffect(() => {
    const saveWorkspaceBeforeExit = () => persistCurrentWorkspace();
    window.addEventListener("pagehide", saveWorkspaceBeforeExit);
    return () => window.removeEventListener("pagehide", saveWorkspaceBeforeExit);
  }, [project, activeId, preview]);
  useEffect(() => {
    const finishDocumentDrag = () => {
      const drag = dragRef.current;
      if (!drag) return;
      const target = dragOverRef.current;
      dragRef.current = null;
      dragOverRef.current = null;
      setDraggedId(null);
      setDragOverId(null);
      setDragOverDirectoryId(null);
      setDragOverRootKind(null);
      if (!drag.dragging || !target) return;
      if (target.documentId) void reorderDocuments(drag.kind, drag.documentId, target.documentId);
      else if (target.directoryId !== undefined) void moveDocumentToDirectory(drag.documentId, target.directoryId);
    };
    const moveDocumentDrag = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.dragging) {
        if (
          Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <
          4
        )
          return;
        drag.dragging = true;
        setDraggedId(drag.documentId);
        document.body.classList.add("is-document-dragging");
      }
      const documentTarget = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-document-id]");
      const targetId = documentTarget?.dataset.documentKind === drag.kind && documentTarget.dataset.documentId !== drag.documentId ? (documentTarget.dataset.documentId ?? null) : null;
      if (targetId) {
        dragOverRef.current = { documentId: targetId };
        setDragOverId(targetId);
        setDragOverDirectoryId(null);
        setDragOverRootKind(null);
        return;
      }
      const directoryTarget = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-directory-dropzone]");
      const kind = directoryTarget?.dataset.directoryKind as DocumentKind | undefined;
      if (directoryTarget && kind === drag.kind) {
        const directoryId = directoryTarget.dataset.directoryId || null;
        dragOverRef.current = { directoryId };
        setDragOverId(null);
        setDragOverDirectoryId(directoryId);
        setDragOverRootKind(directoryId === null ? kind : null);
        return;
      }
      dragOverRef.current = null;
      setDragOverId(null);
      setDragOverDirectoryId(null);
      setDragOverRootKind(null);
    };
    const cancelDocumentDrag = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      dragOverRef.current = null;
      setDraggedId(null);
      setDragOverId(null);
      setDragOverDirectoryId(null);
      setDragOverRootKind(null);
      document.body.classList.remove("is-document-dragging");
    };
    const endDocumentDrag = () => {
      document.body.classList.remove("is-document-dragging");
      finishDocumentDrag();
    };
    window.addEventListener("pointermove", moveDocumentDrag);
    window.addEventListener("pointerup", endDocumentDrag);
    window.addEventListener("blur", cancelDocumentDrag);
    return () => {
      window.removeEventListener("pointermove", moveDocumentDrag);
      window.removeEventListener("pointerup", endDocumentDrag);
      window.removeEventListener("blur", cancelDocumentDrag);
      document.body.classList.remove("is-document-dragging");
    };
  }, [documents, project, preview, query, placement]);
  useEffect(() => {
    const finishDirectoryDrag = () => {
      const drag = directoryDragRef.current;
      const targetId = directoryDragOverRef.current;
      directoryDragRef.current = null;
      directoryDragOverRef.current = null;
      document.body.classList.remove("is-directory-dragging");
      setDraggedDirectoryId(null);
      setDragOverDirectorySortId(null);
      if (drag?.dragging && targetId) void reorderDirectories(drag.kind, drag.directoryId, targetId);
    };
    const moveDirectoryDrag = (event: PointerEvent) => {
      const drag = directoryDragRef.current;
      if (!drag) return;
      if (!drag.dragging) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
        drag.dragging = true;
        setDraggedDirectoryId(drag.directoryId);
        document.body.classList.add("is-directory-dragging");
      }
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-directory-sort-id]");
      const targetId = target?.dataset.directoryKind === drag.kind && target.dataset.directorySortId !== drag.directoryId ? (target.dataset.directorySortId ?? null) : null;
      directoryDragOverRef.current = targetId;
      setDragOverDirectorySortId(targetId);
    };
    const cancelDirectoryDrag = () => {
      directoryDragRef.current = null;
      directoryDragOverRef.current = null;
      document.body.classList.remove("is-directory-dragging");
      setDraggedDirectoryId(null);
      setDragOverDirectorySortId(null);
    };
    window.addEventListener("pointermove", moveDirectoryDrag);
    window.addEventListener("pointerup", finishDirectoryDrag);
    window.addEventListener("blur", cancelDirectoryDrag);
    return () => {
      window.removeEventListener("pointermove", moveDirectoryDrag);
      window.removeEventListener("pointerup", finishDirectoryDrag);
      window.removeEventListener("blur", cancelDirectoryDrag);
      document.body.classList.remove("is-directory-dragging");
    };
  }, [directories, project, preview, query, directoryPlacement]);
  function currentScrollTop() {
    return Math.max(0, pageWrapRef.current?.scrollTop ?? 0);
  }
  function storedScrollTop(projectId: string, documentId: string) {
    return Math.max(0, documentPositionsRef.current[documentPositionKey(projectId, documentId)] ?? 0);
  }
  function persistCurrentWorkspace(scrollTop = currentScrollTop(), mode = preview) {
    if (!project || !activeId) return scrollTop;
    documentPositionsRef.current[documentPositionKey(project.id, activeId)] = scrollTop;
    cacheWorkspace(DOCUMENT_POSITIONS_KEY, documentPositionsRef.current);
    const workspace = {
      projectId: project.id,
      documentId: activeId,
      scrollTop,
      preview: mode,
    } satisfies WorkspaceState;
    cacheWorkspace(WORKSPACE_STATE_KEY, workspace);
    const workspaces = readProjectWorkspaces();
    workspaces[project.id] = workspace;
    cacheWorkspace(PROJECT_WORKSPACES_KEY, workspaces);
    return scrollTop;
  }
  function prioritizeProject(projectId: string) {
    const recent = [projectId, ...readProjectRecency().filter((id) => id !== projectId)];
    cacheWorkspace(PROJECT_RECENCY_KEY, recent);
    setProjects((items) => orderProjectsByRecency(items));
  }
  function onPageScroll() {
    if (!project || !activeId) return;
    if (scrollSaveTimer.current) window.clearTimeout(scrollSaveTimer.current);
    scrollSaveTimer.current = window.setTimeout(() => {
      scrollSaveTimer.current = null;
      persistCurrentWorkspace();
    }, 120);
  }
  function resetNavigation(documentId: string | null, mode = false, scrollTop = 0) {
    if (!documentId) {
      setNavigationHistory({ entries: [], index: -1 });
      return;
    }
    setNavigationHistory({ entries: [{ documentId, scrollTop, preview: mode }], index: 0 });
  }
  function navigateToDocument(documentId: string, options: { preview?: boolean; record?: boolean; scrollSidebar?: boolean; readingPosition?: "start" | "end" } = {}) {
    if (!project || !workspaceDocs.some((document) => document.id === documentId)) return;
    setRecallFocus(undefined);
    setSearchFocusRequest(null);
    const nextPreview = options.preview ?? preview;
    const currentScroll = persistCurrentWorkspace();
    const targetScroll = options.readingPosition === "start" ? 0 : storedScrollTop(project.id, documentId);
    if (documentId !== activeId && options.record !== false) {
      setNavigationHistory((history) => {
        const entries = history.entries.slice(0, history.index + 1);
        if (activeId) {
          const currentEntry: NavigationEntry = { documentId: activeId, scrollTop: currentScroll, preview };
          if (entries[history.index]?.documentId === activeId) entries[history.index] = currentEntry;
          else entries.push(currentEntry);
        }
        entries.push({ documentId, scrollTop: targetScroll, preview: nextPreview });
        return { entries, index: entries.length - 1 };
      });
    }
    sidebarNavigationRequestRef.current = documentId !== activeId && (options.scrollSidebar ?? true);
    setActiveId(documentId);
    setPreview(nextPreview);
    pendingScrollRestoreRef.current = options.readingPosition === "end" ? "end" : targetScroll;
    documentPositionsRef.current[documentPositionKey(project.id, documentId)] = targetScroll;
    cacheWorkspace(WORKSPACE_STATE_KEY, { projectId: project.id, documentId, scrollTop: targetScroll, preview: nextPreview } satisfies WorkspaceState);
  }
  function setDocumentMode(nextPreview: boolean) {
    if (!activeId) return;
    const scrollTop = persistCurrentWorkspace(currentScrollTop(), nextPreview);
    setPreview(nextPreview);
    setNavigationHistory((history) => {
      if (history.index < 0 || history.entries[history.index]?.documentId !== activeId) return history;
      const entries = [...history.entries];
      entries[history.index] = { documentId: activeId, scrollTop, preview: nextPreview };
      return { ...history, entries };
    });
  }
  function navigateHistory(direction: -1 | 1) {
    if (!project) return;
    const targetIndex = navigationHistory.index + direction;
    if (targetIndex < 0 || targetIndex >= navigationHistory.entries.length) return;
    const target = navigationHistory.entries[targetIndex];
    if (!workspaceDocs.some((document) => document.id === target.documentId)) return;
    const currentScroll = persistCurrentWorkspace();
    setNavigationHistory((history) => {
      const entries = [...history.entries];
      if (activeId && entries[history.index]?.documentId === activeId)
        entries[history.index] = { documentId: activeId, scrollTop: currentScroll, preview };
      return { entries, index: targetIndex };
    });
    sidebarNavigationRequestRef.current = true;
    setActiveId(target.documentId);
    setPreview(target.preview);
    pendingScrollRestoreRef.current = target.scrollTop;
    cacheWorkspace(WORKSPACE_STATE_KEY, { projectId: project.id, documentId: target.documentId, scrollTop: target.scrollTop, preview: target.preview } satisfies WorkspaceState);
  }
  function navigatePreviewBody(direction: -1 | 1) {
    if (!preview || active?.kind !== "body" || previewBoundaryNavigationRef.current === active.id) return;
    const target = direction === -1 ? previousBodyDocument : nextBodyDocument;
    if (!target) return;
    previewBoundaryNavigationRef.current = active.id;
    navigateToDocument(target.id, {
      preview: true,
      readingPosition: direction === -1 ? "end" : "start",
    });
  }
  function resetPreviewBoundaryBuffer() {
    if (previewBoundaryIdleTimer.current) window.clearTimeout(previewBoundaryIdleTimer.current);
    previewBoundaryIdleTimer.current = null;
    previewBoundaryWheelRef.current = { direction: null, distance: 0 };
    previewBoundaryKeyRef.current = { direction: null, attempts: 0 };
    setPreviewReadingHintVisible(false);
  }
  function continuePreviewBoundaryBuffer(direction: -1 | 1, title: string) {
    if (previewBoundaryIdleTimer.current) window.clearTimeout(previewBoundaryIdleTimer.current);
    previewBoundaryIdleTimer.current = window.setTimeout(() => resetPreviewBoundaryBuffer(), PREVIEW_BOUNDARY_IDLE_MS);
    const verb = direction === 1 ? "向下" : "向上";
    setPreviewReadingHint(`继续${verb}滚动以进入《${title}》`);
    setPreviewReadingHintVisible(true);
  }
  function handlePreviewReadingWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (!previewAutoPaging || !preview || active?.kind !== "body" || event.deltaY === 0) return;
    const container = event.currentTarget;
    const atTop = container.scrollTop <= 2;
    const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 2;
    const direction = event.deltaY < 0 ? -1 : 1;
    const atBoundary = direction === -1 ? atTop : atBottom;
    const target = direction === -1 ? previousBodyDocument : nextBodyDocument;
    if (!atBoundary || !target) {
      resetPreviewBoundaryBuffer();
      return;
    }
    const current = previewBoundaryWheelRef.current;
    const distance = (current.direction === direction ? current.distance : 0) + Math.abs(event.deltaY);
    previewBoundaryWheelRef.current = { direction, distance };
    continuePreviewBoundaryBuffer(direction, target.title);
    if (distance < PREVIEW_BOUNDARY_WHEEL_DISTANCE) return;
    event.preventDefault();
    resetPreviewBoundaryBuffer();
    navigatePreviewBody(direction);
  }
  function handlePreviewReadingKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!previewAutoPaging || !preview || active?.kind !== "body" || event.altKey || event.ctrlKey || event.metaKey) return;
    const container = event.currentTarget;
    const atTop = container.scrollTop <= 2;
    const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 2;
    const towardPrevious = event.key === "ArrowUp" || event.key === "PageUp";
    const towardNext = event.key === "ArrowDown" || event.key === "PageDown" || event.key === " ";
    const direction = towardPrevious ? -1 : towardNext ? 1 : null;
    if (!direction) return;
    const atBoundary = direction === -1 ? atTop : atBottom;
    const target = direction === -1 ? previousBodyDocument : nextBodyDocument;
    if (!atBoundary || !target) {
      previewBoundaryKeyRef.current = { direction: null, attempts: 0 };
      return;
    }
    const current = previewBoundaryKeyRef.current;
    const attempts = (current.direction === direction ? current.attempts : 0) + 1;
    previewBoundaryKeyRef.current = { direction, attempts };
    continuePreviewBoundaryBuffer(direction, target.title);
    if (attempts < PREVIEW_BOUNDARY_KEY_ATTEMPTS) return;
    event.preventDefault();
    resetPreviewBoundaryBuffer();
    navigatePreviewBody(direction);
  }
  async function loadProjects() {
    try {
      const items = await projectApi.listProjects();
      const orderedItems = orderProjectsByRecency(items);
      setProjects(orderedItems);
      if (await projectApi.consumeInitialWelcomeState()) {
        setStatus("选择一个项目继续创作，或创建新的故事世界");
        return;
      }
      const workspace = readWorkspaceState();
      const restoredProject = orderedItems.find((item) => item.id === workspace?.projectId) ?? orderedItems[0];
      if (restoredProject) await selectProject(restoredProject, workspace?.projectId === restoredProject.id ? workspace : null);
      else setStatus("创建一个项目，开始编织故事世界");
    } catch (error) {
      setStatus(`无法读取本地项目：${String(error)}`);
    }
  }
  function openFromPicker(next: Project) {
    const task = selectProject(next);
    const request = selecting.current;
    void task.catch(error => {
      if (request === selecting.current) setStatus("打开项目失败 · " + String(error));
    });
  }
  async function loadProjectData(id: string) {
    const [published, directoryItems, imageAssets, colors, drafts] = await Promise.all([
      projectApi.listDocuments(id),
      projectApi.listDirectories(id),
      projectApi.listImageAssets(id),
      projectApi.listSettingTypeColors(id),
      projectApi.listRecoveryDrafts(id),
    ]);
    return { rawItems: [...published, ...drafts], directoryItems, imageAssets, colors };
  }
  async function selectProject(next: Project, workspace: WorkspaceState | null = null) {
    const request=++selecting.current;
    const generation = ++workspaceEditGeneration.current;
    persistCurrentWorkspace();
    await flushPendingSave();
    if (request !== selecting.current) return;
    setMemoryRequest(null);
    setReviewRequest(null);
    setStatus("正在读取文档…");
    const { rawItems, directoryItems, imageAssets, colors } = await loadProjectData(next.id);
    if (request !== selecting.current) return;
    await flushPendingSave();
    if (request !== selecting.current) return;
    if (next.id === project?.id && generation !== workspaceEditGeneration.current) return;
    setProject(next);
    workspaceLoaded();
    openHealth(false);
    setTypeColors(new Map(Object.entries(colors)));
    const items = hydrateProject(rawItems, imageAssets);
    try {setRecovery(recoverable(next.id,items));} catch {setRecovery([]);}
    setDocuments(items);
    setDirectories(directoryItems);
    const restoredWorkspace = workspace ?? readProjectWorkspaces()[next.id] ?? null;
    const restoredDocument = items.find((item) => item.id === restoredWorkspace?.documentId) ?? items[0] ?? null;
    const restoredPreview = Boolean(restoredWorkspace?.preview) && (!!restoredDocument?.recovery || (restoredDocument?.kind !== "note" && restoredDocument?.kind !== "flag"));
    const restoredScroll = restoredDocument
      ? restoredWorkspace?.documentId === restoredDocument.id ? Math.max(0, restoredWorkspace.scrollTop) : storedScrollTop(next.id, restoredDocument.id)
      : 0;
    setActiveId(restoredDocument?.id ?? null);
    setPreview(restoredPreview);
    pendingScrollRestoreRef.current = restoredScroll;
    resetNavigation(restoredDocument?.id ?? null, restoredPreview, restoredScroll);
    if (restoredDocument) {
      documentPositionsRef.current[documentPositionKey(next.id, restoredDocument.id)] = restoredScroll;
      const restoredState = { projectId: next.id, documentId: restoredDocument.id, scrollTop: restoredScroll, preview: restoredPreview } satisfies WorkspaceState;
      cacheWorkspace(WORKSPACE_STATE_KEY, restoredState);
      const workspaces = readProjectWorkspaces();
      workspaces[next.id] = restoredState;
      cacheWorkspace(PROJECT_WORKSPACES_KEY, workspaces);
    }
    prioritizeProject(next.id);
    setStatus(items.length ? "所有更改已保存" : "新建一篇文档开始写作");
  }
  useEffect(() => {
    function memoryChanged(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (project?.id === id) setStatus("AI 已提交项目记忆，可在项目记忆中查看");
      void createAutomaticBackup(id);
    }
    const timelineChanged=(event:Event)=>{
      const id=(event as CustomEvent<string>).detail;
      if(project?.id===id)setStatus("时间线有更新，可查看事件和时间节点");
      void createAutomaticBackup(id);
    };
    window.addEventListener("loreweave-timeline-changed",timelineChanged);
    const reviewChanged = (event:Event) => void createAutomaticBackup((event as CustomEvent<string>).detail);
    window.addEventListener("loreweave-review-changed", reviewChanged);
    window.addEventListener("loreweave-memory-changed", memoryChanged);
    return () => { window.removeEventListener("loreweave-timeline-changed",timelineChanged); window.removeEventListener("loreweave-review-changed", reviewChanged); window.removeEventListener("loreweave-memory-changed", memoryChanged); };
  });
  const relationPending=relationCount(story.board)
  async function openRelations(request?: RelationRequest) {
    if (!project) return;
    const point = active?.kind === "body" ? story.main?.point : undefined;
    request ??= point?.stamp.eventId && !point.warning
      ? { stamp: { ...point.stamp, phase: point.stamp.phase ?? "during" } }
      : {};
    const editor = story.editor;
    const excerpt = editor && !editor.isDestroyed
      ? editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "\n") : "";
    await withSavedProject(async current => {
      const board = await timelineApi.load(project.id);
      if (!current()) return;
      let source;
      if (request.edit && request.stamp && !request.stamp.eventId && active?.kind === "body") {
        const latest = await projectApi.readDocument(project.id, active.id);
        if (!current()) return;
        if (latest?.revision) source = { id: active.id, revision: latest.revision, excerpt };
      }
      if (request.counterpart) setTimelineSession(session => session && { ...session, paused: true });
      showRelations({
        projectId: project.id, board,
        request: { routeId: active?.kind === "body" && !request.edit ? story.routeId : undefined, ...request, source },
      });
    });
  }
  async function openTimeline(request?: TimelineRequest) {
    if (!project) return;
    await withSavedProject(() => {
      setMemoryRequest(null);
      setTimelineSession(current => openTimelineSession(current, project.id, request));
    });
  }
  async function openReviews(request: ReviewRequest = {}) {
    if (!project) return;
    await withSavedProject(() => {
      reviews.reload();
      setVisitError("");
      setReviewRequest({ projectId: project.id, ...request });
    });
  }
  async function openMemory(request: LibraryRequest) {
    setProjectPopup(null);
    if (project) await withSavedProject(() => setMemoryRequest({ ...request, projectId: project.id }), false);
  }
  async function createProject() {
    if (!projectName.trim() || !validProfile(newProfile)) return;
    const request = selecting.current;
    try { await flushPendingSave(); } catch { return; }
    if (!isActiveProject(request)) return;
    const created = await projectApi.createProject(projectName.trim(), withLayout(newProfile,newProfile.modules.workbench?layoutFor(newProfile):undefined));
    setProjects((items) => orderProjectsByRecency([...items, created]));
    if (!isActiveProject(request)) return;
    setNewProfile(newProjectProfile);
    setProjectName("");
    setDialog(null);
    await selectProject(created);
  }
  async function renameProject() {
    if (!project || !projectRenameName.trim()) return;
    const request = selecting.current;
    const renamed = await projectApi.renameProject(project.id, projectRenameName.trim());
    if (!isActiveProject(request)) return;
    setProjects((items) => orderProjectsByRecency(items.map((item) => item.id === renamed.id ? renamed : item)));
    setProject(renamed);
    setProjectRenameName("");
    setRenameProjectOpen(false);
    setStatus("所有更改已保存");
  }
  async function deleteProject() {
    if (!project) return;
    const deletedId = project.id;
    const request = ++selecting.current;
    await flushPendingSave();
    if (!isActiveProject(request)) return;
    await projectApi.deleteProject(deletedId);
    if (!isActiveProject(request)) return;
    const remaining = projects.filter((item) => item.id !== deletedId);
    setProjects(remaining);
    cacheWorkspace(PROJECT_RECENCY_KEY, readProjectRecency().filter((id) => id !== deletedId));
    const workspaces = readProjectWorkspaces();
    delete workspaces[deletedId];
    cacheWorkspace(PROJECT_WORKSPACES_KEY, workspaces);
    setDeleteProjectOpen(false);
    setProjectPopup(null);
    setDocuments([]);
    setDirectories([]);
    setActiveId(null);
    setProject(null);
    setPreview(false);
    resetNavigation(null);
    if (remaining[0]) await selectProject(remaining[0]);
    else setStatus("创建一个项目，开始编织故事世界");
  }
  async function exportCurrentProject() {
    if (!project) return;
    const request = selecting.current;
    try { await flushPendingSave(); } catch { return; }
    if (!isActiveProject(request)) return;
    const destination = await saveFileDialog({
      defaultPath: `${project.name}.loreweave`,
      filters: [{ name: "Loreweave 项目备份", extensions: ["loreweave"] }],
    });
    if (typeof destination !== "string" || !isActiveProject(request)) return;
    setStatus("正在导出项目备份…");
    try {
      await projectApi.exportProject(project.id, destination);
      if (isActiveProject(request)) setStatus("项目备份已导出");
    } catch (error) {
      if (isActiveProject(request)) setStatus(`导出备份失败：${String(error)}`);
    }
  }
  function notify(message: string) {
    if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
    setNotification(message);
    notificationTimer.current = window.setTimeout(() => setNotification(null), 6000);
  }
  async function importProjectBackup() {
    if (importing) return;
    setImporting(true);
    const request = selecting.current;
    try {
      let restored: Project;
      try {
        const source = await openFileDialog({
          multiple: false,
          directory: false,
          filters: [{ name: "Loreweave 项目备份", extensions: ["loreweave"] }],
        });
        if (typeof source !== "string" || !isActiveProject(request)) return;
        try {
          await flushPendingSave();
          await settleLocalWrites();
          if (pendingSaveRef.busy) await flushPendingSave();
        } catch (error) {
          if (isActiveProject(request)) {
            setStatus("当前项目保存失败，尚未导入备份 · " + String(error));
            notify("当前项目保存失败，尚未导入备份");
          }
          return;
        }
        if (!isActiveProject(request)) return;
        setStatus("正在导入项目备份…");
        restored = await projectApi.importProject(source);
      } catch (error) {
        if (isActiveProject(request)) {
          setStatus("导入备份失败 · " + String(error));
          notify("导入备份失败 · " + String(error));
        }
        return;
      }
      // Import is committed. Keep the project selectable even if opening it fails.
      setProjects(items => orderProjectsByRecency([...items.filter(item => item.id !== restored.id), restored]));
      const imported = `已导入项目「${restored.name}」`;
      if (!isActiveProject(request)) {
        notify(imported + "，可从项目列表打开");
        return;
      }
      setSettingsOpen(false);
      setProjectPopup(null);
      const opening = selectProject(restored);
      const navigation = selecting.current;
      try {
        await opening;
      } catch (error) {
        if (navigation === selecting.current) {
          const message = imported + "，暂时无法打开。请从项目列表重试，无需重复导入";
          setStatus(message + " · " + String(error));
          notify(message);
        }
        return;
      }
      if (navigation === selecting.current && activeProjectId.current === restored.id) {
        setStatus("项目备份已导入");
        notify(imported);
      }
    } finally {
      setImporting(false);
    }
  }
  async function returnToWelcome() {
    const request = ++selecting.current;
    await flushPendingSave();
    if (!isActiveProject(request)) return;
    persistCurrentWorkspace();
    setProjectPopup(null);
    setProject(null);
    setDocuments([]);
    setDirectories([]);
    setActiveId(null);
    setPreview(false);
    resetNavigation(null);
    setQuery("");
    setStatus(projects.length ? "选择一个项目继续创作，或创建新的故事世界" : "创建一个项目，开始编织故事世界");
  }
  async function editSetting(doc: ProjectDocument, originId = doc.id) {
    if (!project || doc.kind !== "setting") return;
    const navigation = selecting.current;
    const request = ++profileRequest.current;
    const editGeneration = workspaceEditGeneration.current;
    const current = () => isActiveProject(navigation) && request === profileRequest.current &&
      formContext.current.activeId === originId && !formContext.current.dialog;
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (!current()) return;
      const [fresh, assets] = await Promise.all([
        projectApi.readDocument(project.id, doc.id), projectApi.listImageAssets(project.id),
      ]);
      if (!current()) return;
      if (!fresh || fresh.id !== doc.id || fresh.kind !== "setting") throw Error("设定已删除，请刷新项目");
      if (editGeneration !== workspaceEditGeneration.current || pendingSaveRef.latest(project.id, doc.id)) {
        setStatus("正文已继续编辑，请保存后重新打开设定资料");
        return;
      }
      const images = assetSources(assets);
      const [document] = hydrateDocumentImageSources([fresh], images);
      setSources(images);
      setDocuments(items => items.map(item => item.id === doc.id ? document : item));
      setProfileDraft({ projectId: project.id, navigation, request, editGeneration, document });
      setDocumentName(fresh.title);
      setDialog("setting");
    } catch (error) {
      if (current()) setStatus(String(error));
    }
  }
  function applyChapterLinks(projectId: string, edits: RelatedEdit[]) {
    if (projectId !== activeProjectId.current || !edits.length) return;
    const updated = new Map(hydrateDocumentImageSources(edits, sources).map(d => [d.id, d]));
    const bases = new Map(edits.map(d => [d.id, d.previousRevision]));
    setDocuments(items => items.map(item => {
      const edit = updated.get(item.id);
      // A pending draft must keep its original revision for the normal conflict check.
      if (!edit || item.revision !== bases.get(item.id) || pendingSaveRef.latest(projectId, item.id)) return item;
      return { ...item, content: edit.content, updatedAt: edit.updatedAt, revision: edit.revision };
    }));
    setReferenceRevision(v => v + 1);
  }
  function acceptLinkBatch(projectId: string, result: SavedDocument["autoLinks"]) {
    if (!result || projectId !== activeProjectId.current) return;
    const { updates, ...summary } = result;
    applyChapterLinks(projectId, updates);
    setLinkBatch(summary);
  }
  async function undoSettingLinks(batch: LinkBatch) {
    if (!project || undoingLinks) return;
    const request = selecting.current;
    setUndoingLinks(true);
    try {
      await flushPendingSave();
      if (!isActiveProject(request) || pendingSaveRef.busy) return;
      const edits = await projectApi.undoSettingLinks(project.id, batch.settingId, batch.batchId);
      if (!isActiveProject(request)) return;
      applyChapterLinks(project.id, edits);
      setLinkBatch(current => current?.batchId === batch.batchId ? null : current);
      notify("已撤销本批自动关联，设定和原有链接已保留");
      void createAutomaticBackup(project.id);
    } catch (error) {
      if (isActiveProject(request)) notify("撤销自动关联失败 · " + String(error));
    } finally {
      setUndoingLinks(false);
    }
  }
  async function saveSetting(setting: SettingProfile, typeColor?: TypeColor) {
    if (!profileDraft || profileDraft.projectId !== project?.id) throw Error("请在原项目中重新打开设定资料");
    const { projectId, navigation, request, editGeneration, document } = profileDraft;
    const current = () => isActiveProject(navigation) && request === profileRequest.current;
    const edited = () => workspaceEditGeneration.current !== editGeneration || !!pendingSaveRef.latest(projectId, document.id);
    if (!current()) throw Error("项目已切换，请重新打开设定资料");
    if (edited()) throw Error("正文已继续编辑，请保存后重新打开设定资料");
    if ((document.setting?.base ?? "general") !== setting.base &&
        (pendingRefresh.current || workspaceStale.current || workspaceDocs !== documentsRef.current))
      throw Error("资料尚未核对或已变化，请重新核对影响后再次保存。");
    const next = { ...document, title: documentName.trim(), setting };
    const { autoLinks, ...saved } = await projectApi.saveDocument(projectId, next, typeColor);
    if (!current()) return;
    acceptLinkBatch(projectId, autoLinks);
    if (typeColor) setTypeColors(prev => new Map(prev).set(setting.custom, typeColor));
    // Never attach a committed revision to a different body. A concurrent edit
    // keeps its own base revision and goes through the normal conflict check.
    if (!edited()) {
      const [complete] = hydrateDocumentImageSources([saved], sources);
      setDocuments(items => items.map(item => item.id === saved.id ? complete : item));
      setStatus("设定已保存");
    } else {
      setStatus("资料已保存，已保留期间编辑的正文，请核对版本");
    }
    setReferenceRevision(n => n + 1);
    setDialog(null);
    setProfileDraft(null);
    void createAutomaticBackup(projectId);
  }
  async function createDocument(setting?:SettingProfile, typeColor?:TypeColor) {
    if (!project) return;
    const request = selecting.current;
    const title = documentName.trim() || "未命名文档";
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) { setDocumentTitleError(`文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符`); return; }
    if (documents.some((document) => document.kind === documentKind && document.title === title)) { setDocumentTitleError("同一文档类型下不能使用重复标题"); return; }
    try {
      await flushPendingSave();
      if (!isActiveProject(request)) return;
      const { autoLinks, ...created } = await projectApi.createDocument(project.id, title, documentKind, newDocumentDirectoryId,setting,typeColor);
      if (!isActiveProject(request)) return;
      acceptLinkBatch(project.id, autoLinks);
      if (setting && typeColor) setTypeColors(prev => new Map(prev).set(setting.custom, typeColor));
      setDocuments((items) => [...items, created]);
      setActiveId(created.id);
      setPreview(false);
      pendingScrollRestoreRef.current = 0;
      resetNavigation(created.id);
      cacheWorkspace(WORKSPACE_STATE_KEY, { projectId: project.id, documentId: created.id, scrollTop: 0, preview: false } satisfies WorkspaceState);
      setDocumentName("");
      setNewDocumentDirectoryId(null);
      setDocumentTitleError("");
      setDialog(null);
      setStatus("所有更改已保存");
    } catch (error) {
      if (!isActiveProject(request)) return;
      if(setting)throw error;
      setDocumentTitleError(String(error));
    }
  }
  function dismissRecovery(item: Draft) {
    // Match the exact snapshot. A late completion must not consume a newer
    // draft of the same document or the next item in the queue.
    setRecovery(items => items.filter(candidate => candidate !== item));
  }
  async function restoreDraft(item: Draft) {
    if (draftWrite.current || item.projectId !== activeProjectId.current) return;
    const request = selecting.current;
    draftWrite.current = "writing";
    setDraftAction("restore");
    try {
      const [doc] = hydrateDocumentImageSources([item.document], sources);
      let restored = doc;
      if (!doc.recovery?.detached && doc.content.includes("flagToken")) {
        const titles = new Map(documentsRef.current.filter(d => !d.recovery && d.kind === "flag").map(d => [d.id, d.title]));
        restored = { ...doc, content: alignFlagTokenTitles(doc.content, titles) };
      }
      const saved = await persistDocument(item.projectId, restored);
      clearDraft(item);
      if (!isActiveProject(request)) return;
      setDocuments(items => items.map(d => d.id === doc.id ? saved : d));
      dismissRecovery(item);
      navigateToDocument(doc.id, { preview: false });
      setStatus("已恢复草稿");
    } catch (error) {
      if (isActiveProject(request) && String(error).includes("VERSION_CONFLICT")) {
        dismissRecovery(item);
        showConflict(item);
        return;
      }
      throw error;
    } finally {
      draftWrite.current = null;
      setDraftAction(null);
    }
  }
  function openConflictHistory() {
    setCopyError("");
    try {
      const history = conflictRecords();
      setConflict(history.length ? { draft: history[0].draft, location: "conflict", history } : null);
      if (!history.length) setStatus("没有保存的冲突草稿");
    } catch {
      setStatus("无法读取本机冲突草稿");
    }
  }
  function removeSelectedConflict() {
    const record = conflict?.history?.find(item => item.draft === conflict.draft);
    if (!record || !conflict?.removing || draftWrite.current) return;
    try {
      removeConflictRecord(record);
      openConflictHistory();
    } catch {
      setCopyError("无法移除此记录，请检查本机存储后重试");
    }
  }
  function showConflict(draft: ConflictDraft) {
    setCopyError("");
    setConflict({ draft, location: pendingSaveRef.protectConflict(draft) });
  }
  async function finishConflict(draft: ConflictDraft, copied: boolean) {
    const latest = pendingSaveRef.latest(draft.projectId, draft.document.id);
    if (latest && latest !== draft) {
      showConflict(latest);
      return;
    }
    if (copied) pendingSaveRef.markSaved(draft);
    else if (!pendingSaveRef.keepConflict(draft)) {
      setConflict({ draft, location: "memory" });
      setStatus("本机暂存失败，已保留当前窗口中的修改");
      return;
    }
    setConflict(null);
    await flushPendingSave();
    await refreshExternalChanges();
  }
  async function resolveConflict(item: ConflictDraft, copy: boolean) {
    if (draftWrite.current) return;
    draftWrite.current = "writing";
    setDraftAction(copy ? "copy" : "keep");
    setCopyError("");
    let committed = false;
    let destination: string | undefined;
    try {
      if (copy) {
        // The editable copy may live in a recovery project after the original
        // was deleted. Flush its actual owner before checking for a duplicate.
        // Never retry the conflicting write itself as a prerequisite to copying it.
        const owner = activeProjectId.current;
        if (owner && pendingSaveRef.hasPendingRecovery(owner) && !pendingSaveRef.latest(item.projectId, item.document.id)) {
          draftWrite.current = "savingCopies";
          await flushPendingSave();
          draftWrite.current = "writing";
        }
        const doc = item.document;
        const suffix = item.at?.toString().slice(-6) ?? doc.id.slice(-6);
        const title = Array.from(doc.title).slice(0, 10).join("") + "草稿" + suffix;
        destination = await projectApi.createRecoveryCopy(item.projectId, { ...doc, title }, item.at);
        committed = true;
      }
      await finishConflict(item, copy);
      if (destination) setStatus(destination === item.projectId ? "副本已保存到项目的「恢复草稿」" : "副本已保存到「恢复草稿」项目，请核对图片与关联");
    } catch (error) {
      const message = (committed ? "草稿副本已保存，刷新失败" : copy ? "保存草稿副本失败" : "读取最新版本失败") + " · " + String(error);
      if (!committed) setCopyError(message);
      setStatus(message);
    } finally {
      draftWrite.current = null;
      setDraftAction(null);
    }
  }
  async function preparePromotion(doc: ProjectDocument) {
    if (!project || draftWrite.current) return;
    const request = selecting.current;
    try {
      await flushPendingSave();
      if (!isActiveProject(request) || formContext.current.activeId !== doc.id || pendingSaveRef.busy) return;
      const current = documentsRef.current.find(d => d.id === doc.id);
      if (current?.recovery && current.revision) {
        setDocumentName(current.title);
        setPromotion({ doc: current, navigation: request, plain: current.recovery.detached });
      }
    } catch { /* The save queue already shows a recoverable error. */ }
  }
  async function publishCopy(setting?: SettingProfile, typeColor?: TypeColor) {
    if (!project || !promotion?.doc.revision || draftWrite.current) return;
    const { doc, plain, navigation: request } = promotion;
    if (!isActiveProject(request)) throw Error("项目已切换，请重新打开草稿");
    const current = documentsRef.current.find(d => d.id === doc.id);
    if (pendingSaveRef.busy || current?.revision !== doc.revision || formContext.current.activeId !== doc.id) {
      setPromotion(null);
      setStatus("草稿已变化，请重新核对后再转正");
      return;
    }
    draftWrite.current = "writing";
    setDraftAction("publish");
    try {
      const profile = setting ? { title: documentName.trim(), setting, typeColor } : undefined;
      const { autoLinks, ...saved } = await projectApi.promoteRecoveryDraft(project.id, doc.id, promotion.doc.revision, plain, profile);
      if (!isActiveProject(request)) return;
      acceptLinkBatch(project.id, autoLinks);
      if (setting && typeColor) setTypeColors(prev => new Map(prev).set(setting.custom, typeColor));
      const [published] = hydrateDocumentImageSources([saved], sources);
      setDocuments(items => [...items.filter(d => d.id !== saved.id && (plain || d.id !== doc.id)), published]);
      setPromotion(null);
      setActiveId(saved.id);
      setPreview(false);
      resetNavigation(saved.id);
      setReferenceRevision(v => v + 1);
      setStatus(plain ? "已生成正式文档，完整草稿仍保留" : "草稿已转为正式文档");
      void createAutomaticBackup(project.id);
    } catch (error) {
      if (setting) throw error;
      if (isActiveProject(request)) setPromotion({ ...promotion, error: String(error) });
    } finally {
      draftWrite.current = null;
      setDraftAction(null);
    }
  }
  async function persistDocument(projectId: string, document: ProjectDocument) {
    let result: SavedDocument;
    try {
      result = document.recovery
        ? await projectApi.saveRecoveryDraft(projectId, document)
        : await projectApi.saveDocument(projectId, document);
    } catch (error) {
      if (document.recovery || document.kind !== "body" || !document.revision ||
          !pendingSaveRef.latest(projectId, document.id) ||
          !String(error).includes("VERSION_CONFLICT") || activeProjectId.current !== projectId) throw error;
      // The common path pays no extra IPC. Only the backend can prove that
      // every intervening revision was a setting backfill, never a user edit.
      const base = document.revision;
      const plan = await projectApi.settingLinkRebase(projectId, document.id, base).catch(() => null);
      if (!plan?.revision || !plan.targets || !plan.allowed || activeProjectId.current !== projectId) throw error;
      const relink = (item: ProjectDocument) => {
        if (item.revision !== base) return item;
        let tree;
        try { tree = JSON.parse(item.content); } catch { throw error; }
        if (tree?.type !== "doc" || !Array.isArray(tree.content)) throw error;
        return { ...item, revision: plan.revision,
          content: JSON.stringify(addDocumentReferences(tree, plan.targets, plan.allowed)) };
      };
      // The author may have kept typing during the failed save. Keep that
      // newer draft queued on its own content and reapply the same marks.
      const original = document;
      document = relink(original);
      pendingSaveRef.rebase(projectId, document.id, item => item === original ? document : relink(item));
      const latest = pendingSaveRef.latest(projectId, document.id)?.document;
      setDocuments(items => items.map(item => item.id === document.id && item.revision === base ? latest ?? document : item));
      // Exactly one versioned retry. Any further conflict follows the usual
      // draft protection flow, with no unversioned overwrite.
      result = await projectApi.saveDocument(projectId, document);
    }
    const { renamedLinks, autoLinks, ...saved } = result;
    if (activeProjectId.current !== projectId) return saved;
    acceptLinkBatch(projectId, autoLinks);
    // Apply only the token title to a newer local draft based on the same
    // revision. Never give an unrelated, stale draft the new version number.
    const links = new Map<string, ProjectDocument>();
    const rebased = new Map<Draft, Draft>();
    const recovering = new Map(recovery.filter(d => d.projectId === projectId).map(d => [d.document.id, d]));
    function applyLinkedUpdate(id: string, update: (item: ProjectDocument) => ProjectDocument, fallback: ProjectDocument) {
      pendingSaveRef.rebase(projectId, id, update);
      const pending = pendingSaveRef.latest(projectId, id);
      const waiting = recovering.get(id);
      if (waiting && !pending) rebased.set(waiting, rebaseRecoveryDraft(waiting, update));
      links.set(id, pending?.document ?? fallback);
    }
    for (const { previousRevision, ...linked } of renamedLinks ?? []) {
      const rename = (item: ProjectDocument) => item.revision !== previousRevision ? item : {
        ...item, revision: linked.revision, updatedAt: linked.updatedAt,
        content: renameFlagTokenTitles(item.content, saved.id, saved.title),
      };
      applyLinkedUpdate(linked.id, rename, hydrateDocumentImageSources([linked], sources)[0]);
    }
    // Recovery copies never appear in the official reference index. Their Flag
    // titles are derived on read, without changing the copy's stored revision.
    if (!saved.recovery && saved.kind === "flag") {
      const rename = (item: ProjectDocument) => {
        if (!item.recovery || item.recovery.detached) return item;
        const content = renameFlagTokenTitles(item.content, saved.id, saved.title);
        return content === item.content ? item : { ...item, content };
      };
      for (const item of documentsRef.current) {
        if (item.recovery && !item.recovery.detached) applyLinkedUpdate(item.id, rename, rename(item));
      }
    }
    const corrected = saved.content !== document.content && !document.recovery?.detached
      ? flagTokenTitles(saved.content) : undefined;
    const align = (item: ProjectDocument) => {
      if (!corrected?.size || item.revision !== document.revision) return item;
      const content = alignFlagTokenTitles(item.content, corrected);
      return content === item.content ? item : { ...item, content };
    };
    if (corrected?.size && pendingSaveRef.latest(projectId, document.id)?.document !== document)
      pendingSaveRef.rebase(projectId, document.id, align);
    if (rebased.size) setRecovery(items => items.map(item => rebased.get(item) ?? item));
    setDocuments(items => items.map(item => {
      if (item.id !== document.id) return links.get(item.id) ?? item;
      if (item.revision !== document.revision) return item;
      return {
        ...align(item), updatedAt: saved.updatedAt, revision: saved.revision,
        ...(saved.recovery ? { recovery: saved.recovery } : {}),
        title: pendingSaveRef.latest(projectId, item.id) ? item.title : saved.title,
      };
    }));
    if (!document.recovery) setReferenceRevision((revision) => revision + 1);
    void createAutomaticBackup(projectId);
    return saved;
  }
  function openDocumentDialog(directoryId: string | null = null) {
    const directory = directoryId ? directories.find((item) => item.id === directoryId) : null;
    setDocumentName("");
    setDocumentTitleError("");
    setNewDocumentDirectoryId(directory?.id ?? null);
    if (directory) setDocumentKind(directory.kind);
    setDirectoryContextMenu(null);
    setDialog("document");
  }
  async function createAutomaticBackup(projectId: string, force = false) {
    if (autoBackupInProgressRef.current || (!force && !autoBackupInterval)) return;
    const lastRun = autoBackupLastRunRef.current[projectId] ?? 0;
    if (!force && Date.now() - lastRun < autoBackupInterval) return;
    try {
      autoBackupInProgressRef.current = projectApi.createAutoBackup(projectId, autoBackupRetention);
      await autoBackupInProgressRef.current;
      autoBackupLastRunRef.current = { ...autoBackupLastRunRef.current, [projectId]: Date.now() };
      localStorage.setItem(AUTO_BACKUP_LAST_RUN_KEY, JSON.stringify(autoBackupLastRunRef.current));
      if (force && projectId === activeProjectId.current) {
        setStatus("本地安全备份已创建");
        if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
        setNotification("已在项目 backups 文件夹中创建安全备份");
        notificationTimer.current = window.setTimeout(() => setNotification(null), 3600);
      }
    } catch (error) {
      if (projectId === activeProjectId.current) setStatus(`创建本地备份失败：${String(error)}`);
    } finally {
      autoBackupInProgressRef.current = null;
    }
  }
  async function flushPendingSave() {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    // A drag changes the base revision even if the text hasn't changed.
    if (placementWrite.current) await placementWrite.current;
    if (!pendingSaveRef.busy) return;
    setStatus("正在保存…");
    try {
      await pendingSaveRef.flush(persistDocument);
      if (!pendingSaveRef.busy) {
        setStatus(pendingRefresh.current ? "本地已保存，正在同步 AI 修改…" : "所有更改已保存");
        scheduleExternalRefresh();
      }
    } catch (error) {
      // During a Settings retry, a conflict saving the edited copy must not
      // replace the original in the dialog or the shared conflict slot.
      if (error instanceof SaveFailures && draftWrite.current !== "savingCopies") {
        const first = error.failures.find(f => String(f.error).includes("VERSION_CONFLICT"));
        if (first) {
          const latest = pendingSaveRef.latest(first.draft.projectId, first.draft.document.id);
          if (latest) showConflict(latest);
        }
      }
      setStatus("保存失败 · "+String(error));
      throw error;
    }
  }
  function scheduleSave(next: ProjectDocument) {
    if (!project) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    const protectedDraft=pendingSaveRef.enqueue(project.id,next);
    setStatus(protectedDraft?"等待保存…":"草稿空间不足，正在立即保存…");
    saveTimer.current = window.setTimeout(()=>void flushPendingSave().catch(()=>{}), protectedDraft?autoSaveDelay:0);
  }
  function updateActive(patch: Partial<ProjectDocument>) {
    workspaceEditGeneration.current += 1;
    if (!active) return;
    if (activeProjectId.current !== project?.id) return;
    const current = documentsRef.current.find(item => item.id === active.id);
    if (!current) return;
    const base = current.revision !== active.revision && current.content !== active.content ? active : current;
    const next = { ...base, ...patch };
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if(active.kind==="setting"){const message=nameConflict(documents,active.id,title,active.setting);if(message){setStatus(message);return;}}
      if (!title || title.length > MAX_DOCUMENT_TITLE_LENGTH || (!active.recovery && documents.some((document) => document.id !== active.id && document.kind === active.kind && document.title === title))) {
        setStatus(!title ? "文档标题不能为空" : title.length > MAX_DOCUMENT_TITLE_LENGTH ? `文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符。` : "同一文档类型下不能使用重复标题。");
        return;
      }
    }
    setDocuments((items) =>
      items.map((item) => (item.id === next.id ? next : item)),
    );
    scheduleSave(next);
  }
  // Update the same asset map used by the cover picker, once per import.
  // Call only after checking the project and the target of the async import.
  function rememberImages(images: Pick<ImportedImage, "assetId" | "src">[]) {
    setSources(previous => {
      const next = new Map(previous);
      for (const { assetId, src } of images) next.set(assetId, src);
      return next;
    });
  }
  function rememberImage(asset: ImageAsset) {
    const src = convertFileSrc(asset.path);
    rememberImages([{ assetId: asset.id, src }]);
    return src;
  }
  // Project clones can share document IDs. Leaving and returning to the
  // same document also starts a new editor session, including after preview.
  function imageDestination() {
    const request = selecting.current;
    const target = imagePickerRef.current;
    return () => !!target && target === imagePickerRef.current && isActiveProject(request)
      && target.projectId === project?.id && target.documentId === activeId && formContext.current.activeId === activeId;
  }
  function resetImagePickerFeedback() {
    imagePickerRevision.current++;
    setImageError("");
  }
  function insertPickedImage(title: string, load: (current: () => boolean) => Promise<ImageAsset | URL | null>) {
    const current = imageDestination();
    if (!current()) return;
    const request = ++imagePickerRevision.current;
    setImageError("");
    imagePickerRef.current?.insert(async () => {
      try {
        const source = await load(current);
        if (!source || !current()) return [];
        const image = source instanceof URL
          ? { src: source.href, assetId: null, title }
          : { src: rememberImage(source), assetId: source.id, title };
        // Every request owns a queue entry. Only the latest submission may
        // dismiss the picker, and only if its form hasn't changed meanwhile.
        if (request === imagePickerRevision.current) {
          setImagePickerOpen(false);
          if (imageMode === "url") setImageUrl("");
        }
        return [image];
      } catch (error) {
        if (current()) {
          const message = (imageMode === "url" ? "获取在线图片失败 " : "导入图片失败 ") + String(error);
          if (request === imagePickerRevision.current) setImageError(message);
          else setStatus(message);
        }
        return [];
      }
    });
  }
  function chooseLocalImage() {
    if (!project) return;
    insertPickedImage("本地图片", async current => {
      const selected = await openFileDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "avif"] }],
      });
      if (typeof selected !== "string" || !current()) return null;
      return projectApi.importLocalImage(project.id, selected);
    });
  }
  const importClipboardImages: ImportClipboardImages = async requests => {
    if (!project) return null;
    const current = imageDestination();
    if (!current()) return null;
    const results: (ImageAsset | null)[] = [];
    setStatus(importingImage);
    for (const request of requests) {
      if (!current()) return null;
      try {
        if (request.kind === "project") {
          if (!request.projectId || !request.assetId) throw Error("缺少来源素材编号");
          results.push(await projectApi.copyProjectImage(project.id, request.projectId, request.assetId));
        } else {
          results.push(await importEmbeddedImage(request, async ({ bytes, extension }) => {
            if (!current()) return null;
            return projectApi.importImageBytes(project.id, Array.from(bytes), extension);
          }));
        }
      } catch {
        // Preserve all text and the remaining pictures even if one file is missing.
        results.push(null);
      }
    }
    if (!current()) return null;
    const images = results.map(asset => asset && ({ assetId: asset.id, src: convertFileSrc(asset.path) }));
    const imported = images.filter(image => image !== null);
    if (imported.length) rememberImages(imported);
    if (images.includes(null)) {
      notify("有图片无法导入，请检查来源后重新插入");
      setStatus(previous => previous === importingImage ? "" : previous);
    } else setStatus("图片已导入");
    return images;
  };
  async function importImageFiles(files: File[]): Promise<ImportedImage[]> {
    if (!project || !files.length) return [];
    const current = imageDestination();
    try {
      setImageError("");
      setStatus(importingImage);
      const imported: ImportedImage[] = [];
      for (const file of files) {
        const { bytes, extension } = await readClipboardFile(file);
        if (!current()) return [];
        const asset = await projectApi.importImageBytes(project.id, Array.from(bytes), extension);
        if (!current()) return [];
        imported.push({ src: convertFileSrc(asset.path), assetId: asset.id, title: file.name || "粘贴图片" });
      }
      rememberImages(imported);
      setStatus("图片已导入");
      return imported;
    } catch (error) {
      if (!current()) return [];
      setImageError(`导入图片失败：${String(error)}`);
      setStatus("图片导入失败");
      return [];
    }
  }
  async function importImageUrls(urls: string[]): Promise<ImportedImage[]> {
    if (!project || !urls.length) return [];
    const current = imageDestination();
    try {
      setImageError("");
      setStatus(fetchingImage);
      const imported: ImportedImage[] = [];
      // Reuse the download within this paste, keeping one node per occurrence.
      const assets = new Map<string, ImageAsset>();
      for (const url of urls) {
        let asset = assets.get(url);
        if (!asset) {
          asset = await projectApi.importRemoteImage(project.id, url);
          if (!current()) return [];
          assets.set(url, asset);
        }
        imported.push({ src: convertFileSrc(asset.path), assetId: asset.id, title: "粘贴图片副本" });
      }
      rememberImages(imported);
      setStatus("图片已导入");
      return imported;
    } catch (error) {
      if (!current()) return [];
      setImageError(`获取图片失败：${String(error)}`);
      setStatus("图片导入失败");
      return [];
    }
  }
  async function createDirectory() {
    if (!project) return;
    const title = directoryName.trim();
    if (!title) return;
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) {
      setDirectoryTitleError(`目录标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符`);
      return;
    }
    if (directories.some((directory) => directory.kind === documentKind && directory.title === title)) {
      setDirectoryTitleError("同一文档类型下不能使用重复目录标题");
      return;
    }
    const request = selecting.current;
    try {
      const created = await projectApi.createDirectory(project.id, title, documentKind);
      if (!isActiveProject(request)) return;
      setDirectories((items) => [...items, created]);
      setDirectoryName("");
      setDirectoryTitleError("");
      setDialog(null);
      setStatus("所有更改已保存");
    } catch (error) {
      if (isActiveProject(request)) setDirectoryTitleError(String(error));
    }
  }
  function cancelChangedDeletion() {
    setDeleteTarget(null);
    setDeleteError("");
    setStatus("删除对象已变化或已不存在，本次删除已取消。请核对后重新确认");
  }
  async function requestDeletion(scope: DeleteTarget["scope"], id: string) {
    if (!project || deleting) return;
    const request = selecting.current;
    // Finish local edits before taking the snapshot. Never advance the version
    // shown in an already open confirmation dialog.
    if (pendingSaveRef.busy || placementWrite.current) {
      try { await flushPendingSave(); } catch { return; }
    }
    if (!isActiveProject(request)) return;
    const docs = documentsRef.current;
    setDeleteError("");
    if (scope === "document") {
      const doc = docs.find(item => item.id === id);
      if (!doc?.revision) return cancelChangedDeletion();
      setDeleteTarget({ projectId: project.id, scope, id, kind: doc.kind, title: doc.title, revision: doc.revision });
    } else {
      const folder = directories.find(item => item.id === id);
      const members = docs.filter(item => item.directoryId === id);
      if (!folder || members.some(item => !item.revision)) return cancelChangedDeletion();
      const revisions = Object.fromEntries(members.map(item => [item.id, item.revision!]));
      setDeleteTarget({ projectId: project.id, scope, id, kind: folder.kind, title: folder.title, revisions });
    }
  }
  async function deleteSelection(target: DeleteTarget) {
    if (!project || deleting || waitingForImpact || target.projectId !== project.id || !deletionValid) return;
    const directory = target.scope === "directory";
    const request = selecting.current;
    setDeleting(true);
    setDeleteError("");
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (!isActiveProject(request)) return;
      if (pendingSaveRef.busy) throw Error("请等待当前编辑保存完成");
      if (!matchesDeleteTarget(target, documentsRef.current, directories) ||
          (!directory && formContext.current.activeId !== target.id)) return cancelChangedDeletion();
      if (checkSettingDeletion && (pendingRefresh.current || workspaceStale.current ||
          workspaceDocs !== documentsRef.current || !story.timelineCurrent())) {
        setDeleteError("资料正在更新或已变化，请核对最新影响后再次确认。");
        return;
      }
      // The database commits reference cleanup, deletion and review pruning
      // together. Never show a partial cleanup, even if the author retries.
      const result = directory
        ? await projectApi.deleteDirectory(target.projectId, target.id, target.title, target.revisions)
        : documentsRef.current.some(d => d.id === target.id && d.recovery)
          ? await projectApi.deleteRecoveryDraft(target.projectId, target.id, target.revision)
          : await projectApi.deleteDocument(target.projectId, target.id, target.revision);
      if (!isActiveProject(request)) return;
      const removed = new Set(result.removedIds);
      setLinkBatch(batch => batch && removed.has(batch.settingId) ? null : batch);
      const updated = new Map(hydrateDocumentImageSources(result.updated, sources).map(doc => [doc.id, doc]));
      const remaining = documentsRef.current.filter(item => !removed.has(item.id)).map(item =>
        pendingSaveRef.latest(project.id, item.id) ? item : updated.get(item.id) ?? item);
      setDocuments(remaining);
      if (directory) setDirectories(items => items.filter(item => item.id !== target.id));
      if (activeId && removed.has(activeId)) {
        const nextId = remaining.find(item => item.kind === target.kind)?.id ?? remaining[0]?.id ?? null;
        setActiveId(nextId);
        pendingScrollRestoreRef.current = nextId ? storedScrollTop(project.id, nextId) : 0;
        resetNavigation(nextId, false, pendingScrollRestoreRef.current);
      }
      setReferenceRevision(value => value + 1);
      setDeleteTarget(null);
      setStatus(directory ? "目录及其中的文档已删除" : "文档已删除");
    } catch (error) {
      if (!isActiveProject(request)) return;
      if (String(error).includes("DELETE_TARGET_CHANGED")) {
        setDeleteTarget(null);
        try { await refreshExternalChanges(); } catch { /* Keep the confirmation closed even if refresh fails. */ }
        if (isActiveProject(request)) cancelChangedDeletion();
        return;
      }
      const message = (directory ? "删除目录失败" : "删除文档失败") + " · " + String(error);
      setDeleteError(message);
      setStatus(message);
    } finally {
      setDeleting(false);
    }
  }
  function beginRenameDirectory(directoryId: string) {
    const directory = directories.find((item) => item.id === directoryId);
    if (!directory) return;
    setRenameDirectoryId(directory.id);
    setRenameDirectoryTitle(directory.title);
    setRenameDirectoryError("");
    setDirectoryContextMenu(null);
  }
  async function renameDirectory() {
    if (!project || !renameDirectoryId) return;
    const title = renameDirectoryTitle.trim();
    if (!title) return;
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) { setRenameDirectoryError(`目录标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符`); return; }
    const directory = directories.find((item) => item.id === renameDirectoryId);
    if (!directory) return;
    if (directories.some((item) => item.id !== directory.id && item.kind === directory.kind && item.title === title)) { setRenameDirectoryError("同一文档类型下不能使用重复目录标题"); return; }
    const request = selecting.current;
    try {
      const renamed = await projectApi.renameDirectory(project.id, directory.id, title);
      if (!isActiveProject(request)) return;
      setDirectories((items) => items.map((item) => item.id === renamed.id ? renamed : item));
      setRenameDirectoryId(null);
      setRenameDirectoryTitle("");
      setRenameDirectoryError("");
      setStatus("所有更改已保存");
    } catch (error) {
      if (isActiveProject(request)) setRenameDirectoryError(String(error));
    }
  }
  async function reorderDirectories(kind: DocumentKind, sourceId: string, targetId: string) {
    if (!project || sourceId === targetId || preview || query || directoryPlacement) return;
    const request = selecting.current;
    const group = directories.filter((directory) => directory.kind === kind).sort((left, right) => left.sortOrder - right.sortOrder);
    const sourceIndex = group.findIndex((directory) => directory.id === sourceId);
    const targetIndex = group.findIndex((directory) => directory.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const reordered = [...group];
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    const order = new Map(reordered.map((directory, index) => [directory.id, index]));
    const next = { projectId: project.id, order };
    setDirectoryPlacement(next);
    setStatus("正在保存目录排序…");
    try {
      await projectApi.reorderDirectories(project.id, kind, reordered.map((directory) => directory.id));
      if (!isActiveProject(request)) return;
      setDirectories(items => items.map(item => order.has(item.id) ? { ...item, sortOrder: order.get(item.id)! } : item));
      story.refresh();
      setReferenceRevision(value => value + 1);
      if (!pendingSaveRef.busy) setStatus("所有更改已保存");
    } catch (error) {
      if (isActiveProject(request)) setStatus("目录排序失败 · " + String(error));
    } finally {
      setDirectoryPlacement(current => current === next ? null : current);
    }
  }
  function insertOnlineImage() {
    if (!project) return;
    let parsed: URL;
    try {
      parsed = new URL(imageUrl.trim());
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("仅支持 http 或 https 地址");
    } catch (error) {
      setImageError(error instanceof Error && error.message ? error.message : "请输入有效的图片地址");
      return;
    }
    insertPickedImage(saveRemoteImage ? "在线图片副本" : "在线图片",
      async () => saveRemoteImage ? projectApi.importRemoteImage(project.id, parsed.href) : parsed);
  }
  function openSearchResult(result: SearchResult) {
    navigateToDocument(result.document.id, { preview: false });
    searchFocusSequenceRef.current += 1;
    setSearchFocusRequest({ id: searchFocusSequenceRef.current, query: query.trim() });
  }
  function focusOutline(index: number) {
    outlineFocusSequenceRef.current += 1;
    setOutlineFocusRequest({ id: outlineFocusSequenceRef.current, index });
  }
  function navigateToFlag(documentId: string, tokenId: string | null, targetId?: string, occurrenceIndex?: number) {
    setInspectorPreview(null);
    navigateToDocument(documentId, { preview: false });
    if (!tokenId && occurrenceIndex === undefined) return;
    // An explicit marker takes priority over the chapter's remembered scroll position.
    pendingScrollRestoreRef.current = null;
    flagFocusSequenceRef.current += 1;
    setFlagFocusRequest({ id: flagFocusSequenceRef.current, tokenId, targetId, occurrenceIndex });
  }
  function focusBodyFlagReference(targetId: string, tokenId: string | null, occurrenceIndex: number) {
    setInspectorPreview(null);
    flagFocusSequenceRef.current += 1;
    setFlagFocusRequest({ id: flagFocusSequenceRef.current, tokenId, targetId, occurrenceIndex });
  }
  function showDocumentPreview(event: React.MouseEvent<HTMLElement>, document: ProjectDocument) {
    const payload = document.kind === "setting"
      ? settingPreview(document, sources, referencePreviewCharacterLimit, typeColors)
      : linkPreview(document, referencePreviewCharacterLimit);
    showInspectorPreview(event, document, payload);
  }
  function showInspectorPreview(event: React.MouseEvent<HTMLElement>, document: ProjectDocument, preview: string | (PreviewPayload & {card?:SettingCardData})) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (typeof preview !== "string" && preview.card) {
      setInspectorPreview({title:document.title, kind:document.kind, card:preview.card, preview:preview.text,
        previewParts:[], x:bounds.left, right:bounds.right, y:bounds.top});
      return;
    }
    const previewWidth = Math.min(270, window.innerWidth - 24);
    const gap = 12;
    const left = bounds.right + gap + previewWidth <= window.innerWidth - 12
      ? bounds.right + gap
      : Math.max(12, bounds.left - gap - previewWidth);
    const estimatedHeight = typeof preview === "string" ? 160 : Math.min(390, 54 + preview.parts.reduce((height, part) => height + (part.type === "image" ? 92 : 42), 0));
    const top = bounds.top + estimatedHeight <= window.innerHeight - 12
      ? bounds.top
      : Math.max(12, bounds.top - estimatedHeight - gap);
    setInspectorPreview({
      title: document.title,
      kind: document.kind,
      preview: typeof preview === "string" ? preview : preview.text,
      previewParts: typeof preview === "string" ? (preview ? [{ type: "text", value: preview }] : []) : preview.parts,
      x: left,
      y: top,
    });
  }
  function beginRename(documentId: string) {
    const document = documents.find((item) => item.id === documentId);
    if (!document) return;
    navigateToDocument(documentId);
    setRenameDocumentId(documentId);
    setRenameTitle(document.title);
    setRenameDocumentError("");
    setContextMenu(null);
  }
  async function renameDocument() {
    if (!project || renaming || !renameDocumentId || !renameTitle.trim()) return;
    const request = selecting.current;
    try { await flushPendingSave(); await settleLocalWrites(); }
    catch (error) { if (isActiveProject(request)) setRenameDocumentError(String(error)); return; }
    if (!isActiveProject(request) || pendingSaveRef.busy) return;
    const documents = documentsRef.current.filter(item => !item.recovery);
    const document = documents.find((item) => item.id === renameDocumentId);
    if (!document) return;
    const title = renameTitle.trim();
    if(document.kind==="setting"){const message=nameConflict(documents,document.id,title,document.setting);if(message){setRenameDocumentError(message);return;}}
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) { setRenameDocumentError(`文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符。`); return; }
    if (documents.some((item) => item.id !== document.id && item.kind === document.kind && item.title === title)) { setRenameDocumentError("同一文档类型下不能使用重复标题。"); return; }
    try {
      setRenaming(true);
      await persistDocument(project.id, { ...document, title });
      if (!isActiveProject(request)) return;
      setRenameDocumentId(null);
      setRenameTitle("");
      setRenameDocumentError("");
      if (!pendingSaveRef.busy) setStatus("所有更改已保存");
    } catch (error) {
      if (isActiveProject(request)) setRenameDocumentError("重命名失败 · " + String(error));
    } finally {
      setRenaming(false);
    }
  }
  function startDocumentDrag(event: React.PointerEvent, item: ProjectDocument) {
    if (preview || query || placement || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      documentId: item.id,
      kind: item.kind,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
  }
  function startDirectoryDrag(event: React.PointerEvent, directory: ProjectDirectory) {
    if (preview || query || directoryPlacement || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    directoryDragRef.current = {
      directoryId: directory.id,
      kind: directory.kind,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
  }
  async function savePlacement(
    next: Placement, action: string,
    write: (expected: Record<string, string>) => Promise<PlacementChange[]>,
  ) {
    if (placement || placementWrite.current || activeProjectId.current !== next.projectId) return;
    const request = selecting.current;
    setPlacement(next);
    setStatus(`正在${action}…`);
    try {
      await flushPendingSave();
      if (!isActiveProject(request)) return;
      const expected = Object.fromEntries(documentsRef.current
        .filter(item => next.order.has(item.id) && item.revision)
        .map(item => [item.id, item.revision!]));
      if (Object.keys(expected).length !== next.order.size) throw Error("文档版本已变化，请刷新后重试");
      const commit = write(expected).then(changes => {
        // Navigation waits for this write too. Rebase drafts for the original
        // project even when a switch was requested while the move was in flight.
        for (const change of changes) {
          pendingSaveRef.rebase(next.projectId, change.id, doc => applyPlacementChange(doc, change));
        }
        if (activeProjectId.current !== next.projectId) return;
        const byId = new Map(changes.map(change => [change.id, change]));
        setDocuments(items => items.map(item => applyPlacementChange(item, byId.get(item.id))));
      });
      // A failed move leaves the old base valid for independent edits.
      placementWrite.current = commit.catch(() => {});
      await commit;
      if (!isActiveProject(request)) return;
      story.refresh();
      setReferenceRevision(value => value + 1);
      if (!pendingSaveRef.busy) setStatus("所有更改已保存");
    } catch (error) {
      if (isActiveProject(request)) setStatus(`${action}失败：${String(error)}`);
    } finally {
      placementWrite.current = null;
      setPlacement(current => current === next ? null : current);
    }
  }
  async function reorderDocuments(
    kind: DocumentKind,
    sourceId: string | null,
    targetId: string,
  ) {
    if (!project || !sourceId || sourceId === targetId || preview || query)
      return;
    const target = documents.find((document) => document.id === targetId);
    if (!target) return;
    const destinationDirectoryId = target.directoryId;
    const group = documents
      .filter((document) => document.kind === kind && (document.directoryId === destinationDirectoryId || document.id === sourceId))
      .sort((left, right) => left.sortOrder - right.sortOrder);
    const sourceIndex = group.findIndex((document) => document.id === sourceId);
    const targetIndex = group.findIndex((document) => document.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const reordered = [...group];
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    const ids = reordered.map(d => d.id);
    const order = new Map(ids.map((id, index) => [id, index]));
    await savePlacement({ projectId: project.id, directoryId: destinationDirectoryId, order }, "排序",
      expected => projectApi.reorderDocuments(project.id, kind, destinationDirectoryId, ids, expected));
  }
  async function moveDocumentToDirectory(documentId: string, directoryId: string | null) {
    if (!project || preview || query) return;
    const source = documents.find(d => d.id === documentId);
    if (!source || source.directoryId === directoryId) return;
    const nextOrder = documents.reduce((order, d) =>
      d.kind === source.kind && d.directoryId === directoryId ? Math.max(order, d.sortOrder + 1) : order, 0);
    const order = new Map([[documentId, nextOrder]]);
    await savePlacement({ projectId: project.id, directoryId, order }, "移动文档",
      expected => projectApi.moveDocument(project.id, documentId, directoryId, expected[documentId]));
  }
  function enterPreview() {
    if (active && !active.recovery && ["note", "flag"].includes(active.kind)) {
      const bodyDocument = documents.find((item) => item.kind === "body");
      if (bodyDocument) navigateToDocument(bodyDocument.id, { preview: true });
      return;
    }
    setDocumentMode(true);
  }
  function updateFont(font: EditorFont) {
    setEditorFont(font);
    localStorage.setItem("loreweave.editor-font", font);
  }
  function updateSpacing(spacing: EditorSpacing) {
    setEditorSpacing(spacing);
    localStorage.setItem("loreweave.editor-spacing", spacing);
  }
  function updateTextScale(scale: EditorTextScale) {
    setEditorTextScale(scale);
    localStorage.setItem("loreweave.editor-text-scale", scale);
  }
  function updateReferencePreviewLimit(limit: number) {
    setReferencePreviewCharacterLimit(limit);
    localStorage.setItem("loreweave.reference-preview-limit", String(limit));
  }
  function updateAutoSaveDelay(delay: number) {
    setAutoSaveDelay(delay);
    localStorage.setItem("loreweave.auto-save-delay", String(delay));
  }
  function updateAutoBackupInterval(interval: number) {
    setAutoBackupInterval(interval);
    localStorage.setItem("loreweave.auto-backup-interval", String(interval));
  }
  function updateAutoBackupRetention(retention: number) {
    setAutoBackupRetention(retention);
    localStorage.setItem("loreweave.auto-backup-retention", String(retention));
  }
  function updateInspectorPreference(open: boolean) {
    setInspectorOpen(open);
    localStorage.setItem("loreweave.inspector-open", String(open));
  }
  function updateReducedMotion(value: boolean) {
    setReducedMotion(value);
    localStorage.setItem("loreweave.reduced-motion", String(value));
  }
  function updatePreviewAutoPaging(value: boolean) {
    setPreviewAutoPaging(value);
    localStorage.setItem("loreweave.preview-auto-paging", String(value));
    if (!value) resetPreviewBoundaryBuffer();
  }
  function updateThemeMode(mode: ThemeMode) {
    setThemeMode(mode);
    setThemeClock(Date.now());
    localStorage.setItem("loreweave.theme-mode", mode);
  }
  function updateAutoUpdateCheck(value: boolean) {
    setAutoUpdateCheck(value);
    localStorage.setItem("loreweave.auto-update-check", String(value));
  }
  async function saveBeforeExit() {
    do {
      await closeFlush.current();
      await settleLocalWrites();
      await autoBackupInProgressRef.current;
    } while (pendingSaveRef.busy || hasLocalWrites());
  }
  const unfinishedForm = useRef(false);
  unfinishedForm.current = !!(dialog || profileDraft || promotion || draftAction || importing || imagePickerOpen
    || savingDocumentForm || renameProjectOpen || renameDirectoryId || sceneTarget || boardOpen || configuring
    || reviewRequest || memoryRequest || relationRequest || timelineSession?.paused === false || branchView?.active
    || (settingsOpen && settingsTab !== "about"));
  function upgradeBlocked() {
    // Scene, Flag and time forms can hold unsaved input outside SaveQueue.
    // A paused timeline stays mounted but its native dialog is closed.
    return closingWindow.current || unfinishedForm.current ||
      !!document.querySelector("dialog[open]:not(.update-notice-overlay), .overlay.lw-setup");
  }
  async function prepareUpgrade() {
    if (upgradeBlocked()) throw Error("请先完成当前操作或关闭其他编辑窗口。");
    if (mcpBusyRef.current() === "save_conflict") throw Error("请先处理冲突或恢复草稿。");
    try { await saveBeforeExit(); }
    catch (error) { throw Error("保存失败，请检查草稿后重试 · " + String(error)); }
    if (upgradeBlocked() || draftWrite.current || mcpBusyRef.current())
      throw Error("请先处理草稿或等待同步和本地写入完成。");
  }
  async function installUpgrade() {
    if (!updateInfo?.inApp || upgrading.current || transfer.value.stage !== "verified") return;
    upgrading.current = true;
    try {
      await prepareUpgrade();
      await invokeProject("install_update", { version: updateInfo.version });
    } finally { upgrading.current = false; }
  }
  async function checkForUpdates(manual = true) {
    if (checkingForUpdates || transfer.busy || appVersion === null) return;
    setCheckingForUpdates(true);
    setUpdateCheckError("");
    try {
      const currentVersion = appVersion || await readAppVersion();
      if (!appVersion) setAppVersion(currentVersion);
      const response = await fetch(GITHUB_LATEST_RELEASE_URL, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
        signal: AbortSignal.timeout(25000),
      });
      if (response.status === 404) {
        const checkedAt = Date.now();
        setLastUpdateCheck(checkedAt);
        localStorage.setItem(UPDATE_CHECK_LAST_RUN_KEY, String(checkedAt));
        setUpdateInfo(null);
        if (manual) {
          if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
          setNotification("暂未发布可用更新");
          notificationTimer.current = window.setTimeout(() => setNotification(null), 2800);
        }
        return;
      }
      if (!response.ok) throw new Error(`更新服务返回 ${response.status}`);
      const release = await response.json() as { tag_name?: string; name?: string; html_url?: string; published_at?: string; body?: string; prerelease?: boolean; draft?: boolean; assets?: { name: string }[] };
      const version = release.tag_name?.trim().replace(/^v/i, "");
      if (!version || !/^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(version) || !release.html_url || release.draft || release.prerelease) throw new Error("暂时没有可用的正式版更新");
      const checkedAt = Date.now();
      setLastUpdateCheck(checkedAt);
      localStorage.setItem(UPDATE_CHECK_LAST_RUN_KEY, String(checkedAt));
      const comparison = compareVersions(version, currentVersion);
      if (comparison > 0) {
        const inApp = !import.meta.env.DEV && /^\d+\.\d+\.\d+$/.test(version)
          && !!release.assets?.some(asset => asset.name === "latest.json")
          && await invokeProject<boolean>("can_install_update").catch(() => false) === true;
        const nextUpdate = { version, inApp, title: release.name?.trim() || `Loreweave ${version}`, publishedAt: release.published_at ?? "", notes: release.body?.trim() || "本次发布未提供更新说明" };
        setUpdateInfo(nextUpdate);
        setUpdateNoticeOpen(true);
      } else {
        setUpdateInfo(null);
        if (manual) {
          if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
          setNotification(comparison < 0 ? `当前版本 ${currentVersion} 高于最新正式版 ${version}，无需更新` : "当前已是最新版本");
          notificationTimer.current = window.setTimeout(() => setNotification(null), 2800);
        }
      }
    } catch (error) {
      setUpdateCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckingForUpdates(false);
    }
  }
  const actions: RowActions = {
    scene:jumpScene,
    hover: (event, item) => {
      if (item.kind === "setting" && !draggedId && !contextMenu)
        showDocumentPreview(event as React.MouseEvent<HTMLElement>, item);
    },
    leave: () => setInspectorPreview(null),
    select: id => navigateToDocument(id, { scrollSidebar: false }),
    drag: startDocumentDrag,
    menu: (event, documentId) => {
      event.preventDefault();
      setKindContextMenu(null);
      setDirectoryContextMenu(null);
      setContextMenu({ documentId, x: Math.min(event.clientX, window.innerWidth - 176), y: Math.min(event.clientY, window.innerHeight - 150) });
    },
  };
  const rowActions = useRef(actions);
  rowActions.current = actions;
  const renderSidebarDocuments = (items: ProjectDocument[]) => {
    const detailed = byType && items[0]?.kind === "setting";
    const groups = [];
    for (let offset = 0; offset < items.length; offset += 80) {
      groups.push(<SidebarGroup key={offset} items={items.slice(offset, offset + 80)} actions={rowActions}
        scenes={sceneTools ? project?.id : undefined}
        detailed={detailed} draggable={!preview && !query && !detailed} large={documents.length > 300}
        active={activeId} dragging={draggedId} over={dragOverId} />);
    }
    return groups;
  };
  const updateNotice = updateNoticeOpen && updateInfo && <UpdateNotice key={updateInfo.version}
    info={updateInfo} date={updatePublishedLabel(updateInfo.publishedAt)} transfer={transfer}
    prepare={prepareUpgrade} install={installUpgrade} close={() => setUpdateNoticeOpen(false)} />;
  if (loading)
    return (
      <main className={`startup-screen ${entering ? "is-leaving" : ""}`}>
        <div className="startup-content">
          <i className="startup-mark">L</i>
          <b>Loreweave</b>
          <span className="startup-spinner" />
          <p>正在载入你的故事世界…</p>
        </div>
      </main>
    );
  if (!project)
    return (
      <main className="empty-state">
        <div>
          <p className="eyebrow">LOREWEAVE</p>
          <h1>开始你的故事世界</h1>
          <p>{status}</p>
          <div className="welcome-actions">
            <button
              className="primary-action"
              onClick={() => { setNewProfile(newProjectProfile); setDialog("project"); }}
            >
              ＋ 创建项目
            </button>
            <button className="welcome-import-action" disabled={importing} onClick={() => void importProjectBackup()}>导入项目备份</button>
            {updateInfo && <button onClick={() => setUpdateNoticeOpen(true)}>发现新版本 {updateInfo.version}</button>}
          </div>
          {projects.length > 0 && <div className="welcome-projects"><small>本地项目</small><label className="welcome-project-search"><Search size={14} strokeWidth={1.8} /><input value={welcomeProjectQuery} onChange={(event) => setWelcomeProjectQuery(event.target.value)} placeholder="搜索项目" /></label>{welcomeProjectMatches.map((item) => <button key={item.id} onClick={() => openFromPicker(item)}>{item.name}<i>›</i></button>)}{!welcomeProjectMatches.length && <p className="empty-copy">没有匹配的项目</p>}</div>}
        </div>
        {updateNotice}
        {dialog === "project" && (
          <Dialog title="创建项目" onClose={() => setDialog(null)}>
            <input
              autoFocus
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              placeholder="项目名称"
            />
            <ProfileFields value={newProfile} change={p=>setNewProfile(p.projectType===newProfile.projectType?p:withLayout(p))}/>
            <NewLayout profile={newProfile} change={setNewProfile}/>
            <button
              className="primary-action" disabled={!projectName.trim() || !validProfile(newProfile)}
              onClick={() => void createProject()}
            >
              创建项目
            </button>
          </Dialog>
        )}
      </main>
    );
  const promotingSetting = promotion?.doc.recovery?.kind === "setting";
  const promotionOptions = promotion?.doc.recovery && <>
    {promotingSetting
      ? <p>{promotion.doc.setting?.summary?.trim() ? "请核对新设定的资料。" : "请补全主类型、名称和简短介绍。"}原设定保持不变，别名需重新添加。</p>
      : <p>将《{promotion.doc.title}》作为新文档加入项目，原文档保持不变。</p>}
    {!promotion.doc.recovery.detached && <label><input type="checkbox" checked={promotion.plain} disabled={!!draftAction}
      onChange={e => setPromotion({ ...promotion, plain: e.target.checked, error: undefined })} /> 仅保留文字、格式和可用图片</label>}
    <p>{promotion.plain
      ? "新文档会去掉剧情标记、伏笔计划和文档链接，缺失的图片会留下文字提示。完整草稿仍会保留。"
      : "转正时会重新编号并核对剧情标记。成功后，这份副本将从恢复草稿中移出。"}</p>
  </>;
  return (
    <main
      className={`workbench ${inspectorOpen ? "" : "inspector-collapsed"} ${entering ? "is-entering" : ""} ${focused?"lw-focus":""}`}
    >
      {inspectorPreview?.card && <SettingCard card={inspectorPreview.card} x={inspectorPreview.x} right={inspectorPreview.right} y={inspectorPreview.y} />}
      {inspectorPreview && !inspectorPreview.card && <div className="reference-preview flag-source-preview" style={{ left: inspectorPreview.x, top: inspectorPreview.y }}><b><i className={`reference-kind kind-${inspectorPreview.kind}`}>{kindLabel(inspectorPreview.kind)}</i>{inspectorPreview.title}</b>{inspectorPreview.previewParts.length ? <div className="reference-preview-content">{inspectorPreview.previewParts.map((part, index) => part.type === "image" ? <img key={`${part.value}-${index}`} src={part.value} alt="文档预览图片" /> : <p key={`${part.value}-${index}`}>{part.value}</p>)}</div> : <p>文档内容为空</p>}</div>}
      {linkBatch && !dialog && <div className="app-notification setting-link-notice">
        <span role="status">已在 {linkBatch.documentCount} 篇正文中关联「{linkBatch.title}」及其别名，共 {linkBatch.occurrences} 处</span>
        <button disabled={undoingLinks} onClick={() => void undoSettingLinks(linkBatch)}
          title="只撤销这次新增的关联，保留设定和原有链接">{undoingLinks ? "撤销中…" : "撤销本次关联"}</button>
        <button disabled={undoingLinks} aria-label="关闭自动关联提示" onClick={() => setLinkBatch(null)}>×</button>
      </div>}
      {notification && (statusTone(notification) === "is-error"
        ? <div className="app-notification is-error" role="alert">{notification}</div>
        : <div className="app-notification" role="status">✓　{notification}</div>)}
      {previewReadingHint && <div className={`preview-reading-hint ${previewReadingHintVisible ? "is-visible" : ""}`} role="status" onTransitionEnd={(event) => { if (event.propertyName === "opacity" && !previewReadingHintVisible) setPreviewReadingHint(null); }}>{previewReadingHint}</div>}
      <button
        className="inspector-toggle"
        title={inspectorOpen ? "收起信息栏" : "显示信息栏"}
        onClick={() => updateInspectorPreference(!inspectorOpen)}
      >
        ▤
      </button>
      <aside className="sidebar">
        <header className="brand">
          <i>L</i>
          <div>
            <b>Loreweave</b>
            <small>故事工作台</small>
          </div>
          <button className="lw-configure" title="工作台设置" aria-label="工作台设置" onClick={()=>{void bench.refresh();configure(true)}}><WorkbenchIcon size={16}/></button>
          <button className="project-menu-trigger" title="项目管理" aria-expanded={projectPopup === "menu"} onClick={(event) => { event.stopPropagation(); setProjectPopup(open => open === "menu" ? null : "menu"); }}>⋯</button>
          {projectPopup === "menu" && <div className="project-management-menu" onClick={(event) => event.stopPropagation()}>
            <button onClick={() => { setProjectPopup(null); setProjectName(""); setNewProfile(newProjectProfile); setDialog("project"); }}>＋　新建项目</button>
            <button onClick={() => void openMemory({ tab: "profile" })}>⚙　项目设置</button>
            <button onClick={() => { setProjectPopup(null); void flushPendingSave().then(()=>openHealth(true)).catch(()=>{}); }}>✓　项目健康检查</button>
            <button onClick={() => void exportCurrentProject()}>⇧　导出项目备份</button>
            <button disabled={importing} onClick={() => void importProjectBackup()}>⇩　导入项目备份</button>
            <button onClick={() => { setProjectPopup(null); setProjectRenameName(project.name); setRenameProjectOpen(true); }}>✎　重命名项目</button>
            <button onClick={() => void returnToWelcome()}>⌂　返回欢迎页</button>
            <button onClick={() => { setProjectPopup(null); setSettingsTab("appearance"); setSettingsOpen(true); }}>⚙　应用设置</button>
            <i />
            <button className="danger" onClick={() => { setProjectPopup(null); setDeleteProjectOpen(true); }}>♲　删除项目</button>
          </div>}
        </header>
        <div className="project-switcher">
          <button className="project-select" aria-expanded={projectPopup === "picker"} onClick={(event) => {
            event.stopPropagation();
            setProjectPickerQuery("");
            setProjectPopup(open => open === "picker" ? null : "picker");
          }}><span>{project.name}</span><ChevronDown size={16} strokeWidth={2} /></button>
          {projectPopup === "picker" && <div className="project-options" onClick={(event) => event.stopPropagation()}><label className="project-options-search"><Search size={14} strokeWidth={1.8} /><input autoFocus value={projectPickerQuery} onChange={(event) => setProjectPickerQuery(event.target.value)} placeholder="搜索项目" /></label>{projectPickerMatches.map((item) => <button key={item.id} className={item.id === project.id ? "active" : ""} onClick={() => { setProjectPopup(null); setProjectPickerQuery(""); openFromPicker(item); }}>{item.name}</button>)}{!projectPickerMatches.length && <p className="empty-copy">没有匹配的项目</p>}</div>}
        </div>
        <div className={"sidebar-actions"+(bench.layout.compact?" lw-compact":"")}>
          <button className="new-document" onClick={() => openDocumentDialog()}>
            <Plus size={15} aria-hidden />新建文档
          </button>
          {bench.layout.order.filter(bench.shown).map(key=>{
            switch(key){
              case "memory":return <button key={key} onClick={()=>void openMemory({tab:"all"})}><BookMarked size={15}/>项目记忆</button>
              case "branches":return <button key={key} onClick={()=>void openBranches()}><GitBranch size={15}/>剧情结构</button>
              case "timeline":return <button key={key} onClick={()=>void openTimeline()}><GitCommitVertical size={15}/>时间线</button>
              case "relations":return <button key={key} onClick={()=>void openRelations()}><RelationIcon size={15}/>关系中心{relationPending ? " " + relationPending : ""}</button>
              case "scenes":return <button key={key} onClick={showScenes}><PanelsTopLeft size={15}/>场景板</button>
              case "flags":return null
              default:return <ReviewCounts key={key} only={key} model={reviews} onOpen={()=>void openReviews()} onLocal={()=>void openReviews({local:true})}/>
            }
          })}
        </div>
        <label className="search">
          <Search className="search-icon" size={16} strokeWidth={1.8} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文档"
          />
        </label>
        <nav ref={sidebarNavRef}>
          {!!copies.length && !query.trim() && <section className="lw-drafts" aria-label="恢复草稿">
            <div className="section-heading"><span>恢复草稿</span><small>{copies.length}</small></div>
            {copies.map(doc => <button key={doc.id} title={doc.title} className={"document-item" + (activeId === doc.id ? " active" : "")}
              onClick={() => navigateToDocument(doc.id)}>
              <DocumentIcon kind={doc.recovery!.kind} icon={doc.icon} color={doc.iconColor} />
              <span className="lw-subtitle">{doc.title}{repeatedCopyTitles.has(doc.title) &&
                <small>{linkPreview(doc, 48).text || kindLabel(doc.recovery!.kind)}</small>}</span>
            </button>)}
          </section>}
          {query.trim() ? <>
            <div className="search-kind-filters">
              <button className={searchKind === "all" ? "active" : ""} onClick={() => setSearchKind("all")}>全部</button>
              {kinds.filter((kind) => !preview || !["note", "flag"].includes(kind.value)).map((kind) => <button key={kind.value} className={searchKind === kind.value ? "active" : ""} onClick={() => setSearchKind(kind.value)}>{kind.label}</button>)}
            </div>
            <p className="search-result-summary">找到 {searchResults.length} 个结果</p>
            <div className="search-results">
              {searchResults.map((result) => <button key={result.document.id} className={result.document.id === activeId ? "active" : ""} onClick={() => openSearchResult(result)}><DocumentIcon icon={result.document.icon} kind={result.document.kind} color={result.document.iconColor} /><span><b><SearchHighlight text={result.document.title} query={query} /></b><small><em>{kindLabel(result.document.kind)}</em>{result.snippet && <SearchHighlight text={result.snippet} query={query} />}</small></span></button>)}
              {!searchResults.length && <p className="empty-search-result">没有找到匹配内容</p>}
            </div>
          </> : kinds
            .filter(
              (kind) => !preview || !["note", "flag"].includes(kind.value),
            )
            .map((kind) => {
              const entries = visible
                .filter((item) => item.kind === kind.value)
                .sort((left, right) => left.sortOrder - right.sortOrder);
              const pendingOrder = directoryPlacement?.projectId === project.id ? directoryPlacement.order : undefined;
              const kindDirectories = directories
                .filter((directory) => directory.kind === kind.value)
                .sort((left, right) => (pendingOrder?.get(left.id) ?? left.sortOrder) - (pendingOrder?.get(right.id) ?? right.sortOrder));
              const collapsed = collapsedKinds.has(kind.value);
              return (
                <section key={kind.value} data-directory-dropzone data-directory-kind={kind.value} data-directory-id="" className={dragOverRootKind === kind.value ? "is-directory-drop-target" : ""}>
                  <button
                    className="section-heading"
                    onContextMenu={(event) => {
                      if (preview) return;
                      event.preventDefault();
                      setContextMenu(null);
                      setDirectoryContextMenu(null);
                      setKindContextMenu({ kind: kind.value, x: Math.min(event.clientX, window.innerWidth - 172), y: Math.min(event.clientY, window.innerHeight - 74) });
                    }}
                    onClick={() =>
                      setCollapsedKinds((current) => {
                        const next = new Set(current);
                        next.has(kind.value)
                          ? next.delete(kind.value)
                          : next.add(kind.value);
                        return next;
                      })
                    }
                  >
                    <span>
                      {collapsed ? <ChevronRight size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                      {kind.label}
                    </span>
                    <small>{entries.length}</small>
                  </button>
                  {!collapsed && <>
                    {kind.value==="setting"&&<div className="lw-setting-switch">
                      <button aria-pressed={!byType} onClick={()=>{setByType(false);localStorage.setItem("lw-setting-view","dir")}}>目录</button>
                      <button aria-pressed={byType} onClick={()=>{setByType(true);localStorage.setItem("lw-setting-view","type")}}>类型</button>
                      {!preview&&<button onClick={()=>{setDocumentKind("setting");openDocumentDialog()}}><Plus size={13}/> 新建设定</button>}
                    </div>}
                    {byType&&kind.value==="setting"?[...new Set(entries.map(typeLabel))].sort((a,b)=>a.localeCompare(b,"zh")).map(label=>{
                      const group=entries.filter(d=>typeLabel(d)===label);
                      return <details className="lw-by-type" key={label} open>
                        <summary data-type-color={settingColor(group[0].setting, typeColors)}>
                          <ChevronRight size={14} aria-hidden="true" />
                          <strong title={label}>{label}</strong>
                          <small>{group.length}</small>
                        </summary>
                        {renderSidebarDocuments(group)}
                      </details>
                    }):<>
                    {renderSidebarDocuments(entries.filter((item) => !item.directoryId))}
                  {kindDirectories.map((directory) => {
                    const directoryEntries = entries.filter((item) => item.directoryId === directory.id);
                    const directoryCollapsed = collapsedDirectories.has(directory.id);
                    return <div key={directory.id} data-directory-dropzone data-directory-sort-id={directory.id} data-directory-kind={kind.value} data-directory-id={directory.id} className={`directory-node ${dragOverDirectoryId === directory.id ? "is-directory-drop-target" : ""} ${draggedDirectoryId === directory.id ? "is-directory-dragging" : ""} ${dragOverDirectorySortId === directory.id ? "is-directory-sort-target" : ""}`}>
                      <div className="directory-heading">
                        <button onContextMenu={(event) => { if (preview) return; event.preventDefault(); setContextMenu(null); setKindContextMenu(null); setDirectoryContextMenu({ directoryId: directory.id, x: Math.min(event.clientX, window.innerWidth - 190), y: Math.min(event.clientY, window.innerHeight - 112) }); }} onClick={() => setCollapsedDirectories((current) => { const next = new Set(current); next.has(directory.id) ? next.delete(directory.id) : next.add(directory.id); return next; })}>
                          {directoryCollapsed ? <Folder size={15} /> : <FolderOpen size={15} />}<span>{directory.title}</span><small>{directoryEntries.length}</small>{!preview && !query && <i className="directory-drag-handle" title="拖动以调整目录顺序" onPointerDown={(event) => startDirectoryDrag(event, directory)}><GripVertical size={14} strokeWidth={1.7} /></i>}
                        </button>
                      </div>
                      {!directoryCollapsed && renderSidebarDocuments(directoryEntries)}
                    </div>;
                  })}
                  </>}
                  </>}
                </section>
              );
            })}
        </nav>
      </aside>
      <section className="editor">
        <header className="topbar">
          <div className="topbar-navigation">
            <div className="navigation-history" aria-label="文档导航">
              <button
                title="后退"
                aria-label="后退"
                disabled={navigationHistory.index <= 0}
                onClick={() => navigateHistory(-1)}
              >
                <ChevronLeft size={16} strokeWidth={1.9} />
              </button>
              <button
                title="前进"
                aria-label="前进"
                disabled={navigationHistory.index >= navigationHistory.entries.length - 1}
                onClick={() => navigateHistory(1)}
              >
                <ChevronRight size={16} strokeWidth={1.9} />
              </button>
            </div>
            <p className="breadcrumb" title={active ? `${project.name} / ${active.recovery ? "恢复草稿" : kindLabel(active.kind)} / ${active.title}` : project.name}>
              <span>{project.name}</span><i>/</i>{active ? <><span>{active.recovery ? "恢复草稿" : kindLabel(active.kind)}</span><i>/</i><b>{active.title}</b></> : <b>文档</b>}
            </p>
          </div>
          {active?.kind==="body"&&!preview&&(bench.shown("timeline")||story.used)&&<TimeChip model={story}/>}
          <div className="topbar-actions">
            <small className={`save-state ${statusTone(status)}`}>{status}</small>
            <button className="lw-focus-button" title={focused?"退出专注写作 (Esc)":"专注写作"} onClick={()=>focusWriting(!focused)}>
              {focused?<><PanelLeftOpen size={15}/>退出专注</>:<PanelLeftClose size={16}/>}
            </button>
            <div className="preferences">
              <button
                className={
                  preferencesOpen
                    ? "preferences-button active"
                    : "preferences-button"
                }
                title="全局版式偏好"
                onClick={(event) => { event.stopPropagation(); setPreferencesOpen((open) => !open); }}
              >
                Aa
              </button>
              {preferencesOpen && (
                <div className="preferences-popover" onClick={(event) => event.stopPropagation()}>
                  <b>全局版式</b>
                  <label>字体</label>
                  <div className="font-options">
                    {fonts.map((font) => (
                      <button
                        key={font.value}
                        className={editorFont === font.value ? "active" : ""}
                        onClick={() => updateFont(font.value)}
                      >
                        {font.label}
                      </button>
                    ))}
                  </div>
                  <label>正文字号</label>
                  <div className="text-scale-options">
                    {(["small", "standard", "large"] as EditorTextScale[]).map((scale, index) => (
                      <button
                        key={scale}
                        className={editorTextScale === scale ? "active" : ""}
                        onClick={() => updateTextScale(scale)}
                      >
                        {["小", "中", "大"][index]}
                      </button>
                    ))}
                  </div>
                  <label>行距与段距</label>
                  <div className="spacing-options">
                    {(
                      ["compact", "standard", "relaxed"] as EditorSpacing[]
                    ).map((spacing, index) => (
                      <button
                        key={spacing}
                        className={editorSpacing === spacing ? "active" : ""}
                        onClick={() => updateSpacing(spacing)}
                      >
                        {["紧", "中", "松"][index]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <span>
              <button
                className={!preview ? "selected" : ""}
                onClick={() => setDocumentMode(false)}
              >
                ✎ 编辑
              </button>
              <button
                className={preview ? "selected" : ""}
                onClick={enterPreview}
              >
                ◉ 预览
              </button>
              {active?.kind==="body"&&!!(story.board?.branches?.nodes.length||story.board?.branches?.routes.length)&&
                <button className="rr-launch" onClick={()=>void openReader()} title="按剧情路线阅读或互动试读"><GitBranch size={14}/>{resumeTrial?"继续试读":"路线试读"}</button>}
            </span>
          </div>
        </header>
        {localVisit && !reviewRequest && <LocalCheckBar session={localVisit} issues={reviews.issues}
          documents={documents} visit={visitLocal} error={reviews.error || localMessage}
          checking={reviews.checking} back={() => void openReviews({local:true})}
          close={() => setVisit(undefined)} />}
        {active ? (
          <div
            className="page-wrap"
            ref={pageWrapRef}
            tabIndex={preview && active.kind === "body" ? 0 : -1}
            onScroll={onPageScroll}
            onWheel={handlePreviewReadingWheel}
            onKeyDown={handlePreviewReadingKeyDown}
            onMouseDown={(event) => {
              if (preview && active.kind === "body" && !(event.target instanceof Element && event.target.closest("button, input"))) event.currentTarget.focus({ preventScroll: true });
            }}
          >
            <article>
              {active.recovery ? <div className="lw-recovery-banner">
                <div><b>恢复草稿 · {kindLabel(active.recovery.kind)}</b>
                  <small>仅保存在本地项目和完整备份中，暂不参与剧情计算。</small>
                  {active.setting && <small>{active.setting.summary}</small>}
                  {active.recovery.detached && <small>已与原项目隔离，转正时将移除原有剧情标记和文档链接。</small>}
                  {!!active.recovery.missingImages && <small role="alert" data-type-color="orange">缺少 {active.recovery.missingImages} 张图片，请重新插入。</small>}
                </div>
                {!preview && <button className="primary-action" disabled={!!draftAction} onClick={() => void preparePromotion(active)}>
                  转为正式{kindLabel(active.recovery.kind)}
                </button>}
              </div> : <div className={`tag kind-${active.kind}`}>{kindLabel(active.kind)}</div>}
              <div className="document-heading">
                <button
                  className="document-icon-trigger"
                  title="更改文档图标"
                  disabled={preview || !!promotion}
                  aria-haspopup="dialog"
                  aria-expanded={!!iconAnchor}
                  onClick={event => setIconAnchor(iconAnchor ? null : event.currentTarget)}
                >
                  <DocumentIcon
                    icon={active.icon}
                    kind={active.kind}
                    color={active.iconColor}
                    size={28}
                  />
                </button>
                <input
                  className="document-title"
                  value={active.title}
                  maxLength={MAX_DOCUMENT_TITLE_LENGTH}
                  onChange={(event) =>
                    updateActive({ title: event.target.value })
                  }
                  disabled={preview || !!promotion}
                />
                {iconAnchor && !preview && !promotion && (
                  <DocumentIconPicker key={active.id} doc={active} anchor={iconAnchor}
                    change={patch => updateActive(patch)} close={() => setIconAnchor(null)} />
                )}
              </div>
              <p className="meta">
                <Clock size={12} aria-hidden="true" />{displayUpdatedAt(active.updatedAt)}
                {active.kind === "flag" && <>
                  <FlagPlanCount content={active.content} />
                  <span className="fp-route-count" ref={setFlagCountHost} />
                </>}
              </p>
              {active.kind==="setting"&&<div className="lw-summary">
                <CoverImage className="lw-cover-image" src={active.setting?.coverAssetId && sources.get(active.setting.coverAssetId)} />
                <button data-type-color={settingColor(active.setting, typeColors)} disabled={preview} onClick={()=>void editSetting(active)}>
                  {typeLabel(active)}{!preview&&" · 编辑资料"}
                </button>
                <div>{active.setting?.summary || "待补充简短介绍"}
                {active.setting && (active.setting.aliases.length>0||active.setting.attributes.length>0)&&<details className="lw-read-profile" key={active.id}>
                  <summary>别名与属性</summary>
                  {!!active.setting.aliases.length&&<div><b>别名</b><span>{active.setting.aliases.map(a=>a.name).join("、")}</span></div>}
                  {active.setting.attributes.map(a=><div key={a.key}><b>{a.key}</b><span>{a.value}</span></div>)}
                </details>}</div>
              </div>}
              {!preview&&active.kind==="setting"&&story.board&&<SettingRelations key={"relation-"+active.id} id={active.id} board={story.board} docs={documents} open={r=>void openRelations(r)}/>}
              <RichEditor key={project.id + ":" + active.id+":"+sceneEpoch} story={active.kind==="body"?story:undefined}
                onEvent={active.recovery ? undefined : selection=>void openTimeline({selection})}
                onReview={active.recovery ? undefined : (selection, reviewId) => void openReviews({selection, reviewId})} reviewThreads={reviews.marks && !preview && !active.recovery ? reviews.board.threads : undefined}
                onRemember={active.recovery ? undefined : selection => void openMemory({ tab: "current", selection })}
                documentId={active.id}
                content={active.content}
                preview={editorReadOnly}
                spacing={editorSpacing}
                textScale={editorTextScale}
                font={editorFont}
                referenceTargets={active.recovery?.detached ? [] : referenceTargets}
                linkTargets={active.recovery?.detached ? [] : manualLinkTargets}
                flagPreviewTargets={active.recovery?.detached ? [] : flagTargets}
                flagContext={active.kind === "body" ? {
                  projectId: project.id, chapters: readingBodyDocuments, saved: referenceRevision,
                  previewLimit: referencePreviewCharacterLimit,
                } : undefined}
                flagNotebook={active.kind === "flag" ? { chapters: readingBodyDocuments, docs: documents, board: story.board } : undefined}
                attachFlag={active.kind==="flag"?attachFlag:undefined}
                projectId={project.id}
                imagePickerRef={imagePickerRef}
                onImageCancelled={() => setStatus("编辑状态或选区已变化，图片未插入")}
                onClipboardImages={importClipboardImages}
                onImageFiles={importImageFiles}
                onImageUrls={importImageUrls}
                flagFocusRequest={flagFocusRequest}
                onFlagFocused={() => setFlagFocusRequest(null)}
                searchFocusRequest={searchFocusRequest}
                onSearchFocused={(message) => { setSearchFocusRequest(null); if (message) setVisitError(message); }}
                outlineFocusRequest={outlineFocusRequest}
                onOutlineFocused={() => setOutlineFocusRequest(null)}
                onOutlineActive={setActiveOutlineIndex}
                onNavigate={(documentId) => navigateToDocument(documentId, { preview: false })}
                onChange={(content) => updateActive({ content })}
              />
            </article>
          </div>
        ) : (
          <div className="empty-document">
            还没有文档。点击“新建文档”开始创作。
          </div>
        )}
      </section>
      {inspectorOpen && (
        <aside className="inspector">
          <header>
            <div>
              <b>文档信息</b>
            </div>
            {active && <small className="inspector-word-count">{documentCharacterCount(active.content).toLocaleString()} 字</small>}
          </header>
          {active ? (
            <>
              {active.kind==="body"&&sceneTools&&<ScenePanel key={"scene-panel:"+project.id+":"+active.id} doc={active} docs={documents} story={story} preview={preview} open={showScenes}
                editSetting={doc=>void editSetting(doc, active.id)}
                relations={(focus,routeId,stamp)=>void openRelations({focus,routeId,stamp,tab:"history"})}
                recall={recallFocus?.projectId===project.id && recallFocus.documentId===active.id ? recallFocus : undefined}
                consumed={()=>setRecallFocus(undefined)}
                ask={sceneId=>void openReviews({sceneId})}
                prepareWriting={writingSeed=>void openReviews({writingSeed})}
                event={eventId=>void openTimeline({eventId})} review={reviewId=>void openReviews({reviewId})} link={id=>navigateToDocument(id,{preview:false})} threads={reviews.board.threads}/>}
              {preview && active.kind === "body" && story.board && (
                <PreviewRoutes key={active.id} projectId={project.id} board={story.board} content={active.content} />
              )}
              {!preview && !active.recovery && (
                <>
                  {active.kind === "body" && <>{(bench.shown("branches")||story.routeId||/storyRoute|storyCue|"storyScope":\{/.test(active.content))&&<BodyRoute editor={story.editor} board={story.board}/>}{(bench.shown("timeline")||story.used)&&<TimePanel model={story} />}</>}
                  {bench.shown("timeline")&&<button className="memory-inspector-link" onClick={() => void openTimeline({ documentId: active.id })}>
                    {active.kind === "setting" ? "相关事件与人物经历" : "本文事件"} <span>›</span>
                  </button>}
                  {bench.shown("memory")&&<button className="memory-inspector-link" onClick={() => void openMemory({ tab: "current" })}>
                    本文记忆与摘要 <span>›</span>
                  </button>}
                </>
              )}
              {outlineItems.length > 0 && <section className="document-outline">
                <h2>☷　文档大纲 <small>{outlineItems.length}</small></h2>
                <div className="outline-list">
                  {outlineItems.map((item) => <button key={item.index} className={`level-${item.level}${activeOutlineIndex === item.index ? " active" : ""}`} onClick={() => focusOutline(item.index)}>
                    <span>H{item.level}</span><b title={item.title}>{item.title}</b>
                  </button>)}
                </div>
              </section>}
              {!preview && active.kind === "body" ? <section className="backlinks-section">
                <h2>↗　本文关联 <small>{activeBodyLinks.length}</small></h2>
                {activeBodyLinks.length ? <div className="backlink-list">{activeBodyLinks.map((document) => <button key={document.id} className="backlink-item" onClick={() => { setInspectorPreview(null); navigateToDocument(document.id, { preview: false }); }} onMouseEnter={(event) => showDocumentPreview(event, document)} onMouseLeave={() => setInspectorPreview(null)}><DocumentIcon icon={document.icon} kind={document.kind} color={document.iconColor} /><span>{document.title}</span><small className="backlink-count">{countReferenceOccurrences(active.content, document.id) + countManualDocumentLinkOccurrences(active.content, document.id)} 次</small></button>)}</div> : <p className="empty-copy">本文档尚未引用其他项目文档。</p>}
              </section> : !preview && !active.recovery && active.kind !== "flag" ? <section className="backlinks-section">
                <h2>⌁　相关提及 <small>{backlinkItems.length}</small></h2>
                {backlinkItems.length ? <div className="backlink-list">{backlinkItems.map((backlink) => <button key={backlink.id} className="backlink-item" onClick={() => navigateToDocument(backlink.id, { preview: false })}><DocumentIcon icon={backlink.icon} kind={backlink.kind} color={backlink.iconColor} /><span>{backlink.title}</span><small className="backlink-count">{backlink.count} 次</small></button>)}</div> : <p className="empty-copy">尚未有文档链接到此处。</p>}
              </section> : null}
              {!preview && (active.kind==="flag"||active.kind==="body"&&bench.shown("flags")) && <FlagInspector key={active.id} countHost={flagCountHost} active={active} projectId={project.id} board={story.board} docs={documents} chapters={readingBodyDocuments} saved={referenceRevision} editor={active.kind==="flag"?flagEditor:story.editor} navigate={navigateToFlag} focus={focusBodyFlagReference}/>}
              {!preview && <section className="image-insert-section">
                <h2>▧　图片</h2>
                <button className="image-insert-trigger" title="图片将作为独立段落插入到当前光标处" onClick={(event) => { event.stopPropagation(); setImagePickerOpen((open) => !open); resetImagePickerFeedback(); }}>＋　插入图片</button>
                {imagePickerOpen && <div className="image-insert-picker" onChange={resetImagePickerFeedback} onClick={(event) => event.stopPropagation()}>
                  <div className="image-insert-modes"><button className={imageMode === "local" ? "active" : ""} onClick={() => { setImageMode("local"); resetImagePickerFeedback(); }}>本地图片</button><button className={imageMode === "url" ? "active" : ""} onClick={() => { setImageMode("url"); resetImagePickerFeedback(); }}>在线图片</button></div>
                  {imageMode === "local" ? <><p>导入后将复制到当前项目的素材文件夹</p><button className="image-file-picker" onClick={() => void chooseLocalImage()}>选择本地图片</button></> : <><input autoFocus value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void insertOnlineImage(); }} placeholder="https://example.com/image.png" /><label className="image-local-copy"><input type="checkbox" checked={saveRemoteImage} onChange={(event) => setSaveRemoteImage(event.target.checked)} /> 保存一份本地副本</label><button className="image-file-picker" onClick={() => void insertOnlineImage()}>插入在线图片</button></>}
                  {imageError && <small className="image-insert-error">{imageError}</small>}
                </div>}
              </section>}

              <div className="inspector-bottom-actions">
                {preview && active.kind === "body" && readingBodyDocuments.length > 1 && (
                  <section className="preview-reading-navigation" aria-label="正文连续阅读">
                    <h2>连续阅读</h2>
                    <button disabled={!previousBodyDocument} onClick={() => navigatePreviewBody(-1)}>
                      <ChevronLeft size={18} />
                      <span><small>上一篇正文</small><b>{previousBodyDocument?.title ?? "已经是第一篇"}</b></span>
                    </button>
                    <button disabled={!nextBodyDocument} onClick={() => navigatePreviewBody(1)}>
                      <span><small>下一篇正文</small><b>{nextBodyDocument?.title ?? "已经是最后一篇"}</b></span>
                      <ChevronRight size={18} />
                    </button>
                  </section>
                )}
                <section className="document-actions">
                  <button onClick={() => void requestDeletion("document", active.id)}>
                    <Trash2 size={14} strokeWidth={1.8} /> 删除文档
                  </button>
                </section>
              </div>
            </>
          ) : (
            <p className="empty-copy">选择一篇文档查看信息。</p>
          )}
        </aside>
      )}
      {settingsOpen && (
        <div className="overlay application-settings-overlay" onMouseDown={() => setSettingsOpen(false)}>
          <section className="application-settings" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div><b>应用设置</b><small>全局偏好会自动保存在本机</small></div>
              <button title="关闭设置" onClick={() => setSettingsOpen(false)}>×</button>
            </header>
            <div className="application-settings-body">
              <nav className="settings-tabs">
                <button className={settingsTab === "appearance" ? "active" : ""} onClick={() => setSettingsTab("appearance")}>外观与界面</button>
                <button className={settingsTab === "writing" ? "active" : ""} onClick={() => setSettingsTab("writing")}>写作与预览</button>
                <button className={settingsTab === "storage" ? "active" : ""} onClick={() => setSettingsTab("storage")}>本地存储</button>
                <button className={settingsTab === "about" ? "active" : ""} onClick={() => setSettingsTab("about")}>关于与更新</button>
                <button className={settingsTab === "ai" ? "active" : ""} onClick={() => setSettingsTab("ai")}>AI 功能</button>
              </nav>
              <div className="settings-panel"><Suspense fallback={<p role="status">正在读取设置…</p>}>
                {settingsTab === "appearance" && <>
                  <div className="settings-panel-heading"><b>外观与界面</b><p>字体与行距仍可通过顶部的 Aa 快捷按钮随时调整</p></div>
                  <label className="settings-row"><span><b>颜色主题</b><small>{themeMode === "auto" ? `根据本地时间自动切换，当前为${isDayTheme ? "日间模式" : "夜间模式"}` : "日间模式以白色为主，夜间模式沿用当前深色外观"}</small></span><select value={themeMode} onChange={(event) => updateThemeMode(event.target.value as ThemeMode)}><option value="dark">夜间模式</option><option value="light">日间模式</option><option value="auto">跟随时间</option></select></label>
                  <label className="settings-row"><span><b>顶部显示故事时间</b><small>正文使用时间节点后，跟随光标显示当前时间</small></span><input type="checkbox" checked={story.show} onChange={e=>story.toggle(e.target.checked)}/></label>
                  <label className="settings-row"><span><b>启动时显示信息栏</b><small>记住右侧文档信息栏当前的显示偏好</small></span><input type="checkbox" checked={inspectorOpen} onChange={(event) => updateInspectorPreference(event.target.checked)} /></label>
                  <label className="settings-row"><span><b>减少界面动效</b><small>减弱页面进入与控件过渡动画</small></span><input type="checkbox" checked={reducedMotion} onChange={(event) => updateReducedMotion(event.target.checked)} /></label>
                </>}
                {settingsTab === "writing" && <>
                  <div className="settings-panel-heading"><b>写作与预览</b><p>这些偏好会立即作用于当前项目与之后打开的项目</p></div>
                  <label className="settings-row"><span><b>悬浮预览字数</b><small>用于链接、Flag 和关联卡片中的内容摘要</small></span><select value={referencePreviewCharacterLimit} onChange={(event) => updateReferencePreviewLimit(Number(event.target.value))}>{previewLimitOptions.map((limit) => <option key={limit} value={limit}>{limit} 字</option>)}</select></label>
                  <label className="settings-row"><span><b>预览自动翻页</b><small>正文预览滚动到边界后，继续滚动可自动进入相邻正文</small></span><input type="checkbox" checked={previewAutoPaging} onChange={(event) => updatePreviewAutoPaging(event.target.checked)} /></label>
                  <label className="settings-row"><span><b>自动保存节奏</b><small>停止输入后等待多久写入本地数据库</small></span><select value={autoSaveDelay} onChange={(event) => updateAutoSaveDelay(Number(event.target.value))}>{autoSaveDelayOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                </>}
                {settingsTab === "storage" && <div className="settings-surface storage-settings">
                  <div className="settings-panel-heading"><b>存储与同步</b><p>项目默认保存在本机，主动启用云同步后上传到你配置的服务器</p></div>
                  <section className="settings-info-card storage-card"><b>项目目录</b><code className="storage-path">{projectsRootPath || "正在读取本地目录…"}</code><small>每个项目将保存在各自 UUID 文件夹中的 loreweave.sqlite 文件内</small></section>
                  <section className="settings-info-card storage-card"><b>本地安全备份</b><small>定期保留完整项目副本，便于恢复文档与图片素材。</small>
                    <label className="settings-row"><span><b>自动安全备份</b><small>文档保存后按设定间隔创建备份，存放于项目的 backups 文件夹</small></span><select value={autoBackupInterval} onChange={(event) => updateAutoBackupInterval(Number(event.target.value))}>{autoBackupIntervalOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                    <label className="settings-row"><span><b>自动备份保留数量</b><small>超过数量后会自动清理最早的备份文件</small></span><select value={autoBackupRetention} disabled={!autoBackupInterval} onChange={(event) => updateAutoBackupRetention(Number(event.target.value))}>{autoBackupRetentionOptions.map((count) => <option key={count} value={count}>保留 {count} 份</option>)}</select></label>
                    <div className="settings-actions"><button className="settings-primary-button" disabled={!project} onClick={() => project && void createAutomaticBackup(project.id, true)}>立即创建本地安全备份</button></div>
                  </section>
                  <section className="settings-info-card storage-card"><b>项目导入与导出</b><small>导出包含项目数据库和图片素材；导入会恢复为新项目，不会覆盖已有数据。</small><div className="settings-actions"><button disabled={!project} onClick={() => void exportCurrentProject()}>导出当前项目</button><button disabled={importing} onClick={() => void importProjectBackup()}>导入项目备份</button></div>{!project && <small>打开项目后可导出或创建安全备份。</small>}</section>
                  <CloudSettings synchronize={synchronizeCloud} />
                </div>}
                {settingsTab === "about" && <>
                  <div className="settings-panel-heading"><b>关于与更新</b><p>更新检查只会读取当前版本、系统平台与发布信息，不会上传你的项目内容</p></div>
                  <div className="settings-info-card about-version-card"><b>Loreweave {appVersion === null ? "正在读取版本…" : appVersion || "版本未知"}</b><small>当前安装的应用版本</small></div>
                  <label className="settings-row"><span><b>自动检查更新</b><small>{import.meta.env.DEV ? "开发模式下仅手动检查更新" : "启动应用后最多每 24 小时检查一次 GitHub 正式发布版本"}</small></span><input type="checkbox" checked={autoUpdateCheck} onChange={(event) => updateAutoUpdateCheck(event.target.checked)} /></label>
                  <div className="update-check-row"><span>{lastUpdateCheck ? `上次检查：${new Date(lastUpdateCheck).toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit" })}` : "尚未检查更新"}</span><button disabled={checkingForUpdates || transfer.busy || appVersion === null} onClick={() => void checkForUpdates(true)}>{checkingForUpdates ? "正在检查…" : "检查更新"}</button></div>
                  {updateInfo && <div className="settings-info-card update-available-card"><b>发现新版本 {updateInfo.version}</b><small>{updatePublishedLabel(updateInfo.publishedAt)}</small><button disabled={checkingForUpdates} onClick={() => setUpdateNoticeOpen(true)}>{transfer.label}</button></div>}
                  {updateCheckError && <p className="update-check-error">检查更新失败：{updateCheckError}</p>}
                  <div className="settings-info-card about-links"><b>项目与反馈</b><small>问题反馈、版本记录和安装程序均发布在 GitHub Releases</small><button onClick={() => void openUrl("https://github.com/husterhyx/Loreweave")}>打开 Loreweave GitHub 仓库</button></div>
                </>}
                {settingsTab === "ai" && <McpSettings projects={projects} beforeRestore={async () => { if (pendingSaveRef.current || hasLocalWrites()) throw new Error("请先保存或处理本地草稿，再恢复项目"); }} onChanged={refreshExternalChanges} onRestoreDraft={openConflictHistory} />}
              </Suspense></div>
            </div>
          </section>
        </div>
      )}
      {healthOpen && project && <Dialog title="项目健康检查" className="lw-safety-dialog" onClose={()=>openHealth(false)}>
        <ProjectHealth key={"health:"+project.id} pid={project.id} retention={autoBackupRetention} onRebuild={()=>setReferenceRevision(r=>r+1)}/>
      </Dialog>}
      {draft && project && draft.projectId === project.id && !saveConflict && (
        <Dialog title="发现尚未保存的修改" className="lw-safety-dialog" busy={!!draftAction}
          onClose={() => dismissRecovery(draft)}>
          <Recovery key={JSON.stringify([draft.projectId, draft.document.id, draft.at])} draft={draft}
            busy={!!draftAction} current={workspaceDocs.find(d => d.id === draft.document.id)}
            discard={() => { clearDraft(draft); dismissRecovery(draft); }}
            copy={() => {
              setCopyError("");
              setConflict({ draft, location: "document" });
              dismissRecovery(draft);
            }}
            restore={() => restoreDraft(draft)} />
        </Dialog>
      )}
      {promotion && promotion.doc.recovery && project && <Dialog title={"转为正式" + kindLabel(promotion.doc.recovery.kind)}
        className={promotingSetting ? "lw-profile-dialog" : "lw-safety-dialog"}
        busy={!!draftAction || savingDocumentForm} onClose={() => setPromotion(null)}>
        {promotingSetting ? <SettingForm key={promotion.doc.id} projectId={project.id} docs={documents}
          typeColors={typeColors} sources={sources} maxLength={MAX_DOCUMENT_TITLE_LENGTH}
          doc={{ ...promotion.doc, setting: promotion.doc.setting && { ...promotion.doc.setting, aliases: [] } }}
          title={documentName} onTitle={setDocumentName} save={publishCopy} submitLabel="确认转正"
          onBusyChange={busy => { if (isActiveProject(promotion.navigation)) setSavingDocumentForm(busy); }}
          onImported={asset => {
            if (isActiveProject(promotion.navigation)) rememberImage(asset);
          }}>
          <div className="lw-promotion-options">{promotionOptions}</div>
        </SettingForm> : <div className="lw-safety profile-fields">
          {promotionOptions}
          {promotion.error && <p role="alert">{promotion.error}</p>}
          <div className="lw-safety-bar">
            <button disabled={!!draftAction} onClick={() => setPromotion(null)}>继续核对</button>
            <button className="lw-main" disabled={!!draftAction} onClick={() => void publishCopy()}>{draftAction === "publish" ? "正在转正…" : "确认转正"}</button>
          </div>
        </div>}
      </Dialog>}
      {conflict && saveConflict && <Dialog className="lw-safety-dialog" title={conflict.history ? "本机冲突草稿" : "文档已被其他操作修改"} busy={!!draftAction}
        onClose={() => { setCopyError(""); setConflict(null); }}>
        <div className="lw-safety lw-conflict">
          {conflict.history && conflict.history.length > 1
            ? <label>选择草稿 · 共 {conflict.history.length} 份
                <select aria-label="本机冲突草稿" disabled={!!draftAction || conflict.removing}
                  value={conflict.history.findIndex(item => item.draft === saveConflict)}
                  onChange={event => {
                    const item = conflict.history?.[Number(event.target.value)];
                    if (item) {
                      setCopyError("");
                      setConflict({ ...conflict, draft: item.draft });
                    }
                  }}>
                  {conflict.history.map(({ draft }, i) => <option key={i} value={i}>
                    {i + 1}. {draft.document.title} · {projects.find(p => p.id === draft.projectId)?.name ?? "原项目不可用"}
                    {draft.at != null ? " · " + new Date(draft.at).toLocaleString() : ""}
                  </option>)}
                </select>
              </label>
            : <p>「{saveConflict.document.title}」</p>}
          {conflict.location === "memory"
            ? <p role="alert">本机暂存失败，最新草稿仅保留在当前窗口。请复制草稿或另存副本，也可以释放空间后重试。</p>
            : <p>{conflict.location === "document" ? "草稿已暂存在本机，重新打开项目时可恢复。" : "你的草稿已保存在本机，可在 AI 设置中切换查看各份冲突草稿。"}另存的副本可在「恢复草稿」中编辑，转正前不参与剧情计算。</p>}
          <textarea aria-label="冲突草稿" readOnly rows={8} value={saveConflict.document.content} />
          {copyError && <p role="alert" className="form-error">{copyError}</p>}
          {conflict.removing ? <>
            <p>确认从本机冲突记录移除「{saveConflict.document.title}」？移除后无法从这里恢复。自动暂存和项目中的副本不受影响。</p>
            <div className="delete-dialog-actions">
              <button onClick={() => setConflict({ ...conflict, removing: false })}>取消</button>
              <button className="danger-action" onClick={removeSelectedConflict}>确认移除</button>
            </div>
          </> : <div className="lw-safety-bar">
            {conflict.history && <button className="lw-remove-record" disabled={!!draftAction} onClick={() => setConflict({ ...conflict, removing: true })}>
              移除此记录
            </button>}
            <button disabled={!!draftAction} onClick={() => void navigator.clipboard.writeText(saveConflict.document.content).then(() => setStatus("已复制草稿 JSON"))}>复制草稿</button>
            <button disabled={!!draftAction} onClick={() => void resolveConflict(saveConflict, false)}>
              {conflict.location === "memory" ? "重试暂存并读取最新版本" : "保留草稿并读取最新版本"}
            </button>
            <button className="lw-main" disabled={!!draftAction} onClick={() => void resolveConflict(saveConflict, true)}>
              {draftAction === "copy" ? "正在保存副本…" : "保存为草稿副本"}
            </button>
          </div>}
        </div>
      </Dialog>}
      {updateNotice}
      {kindContextMenu && (
        <div className="document-context-menu kind-context-menu" style={{ left: kindContextMenu.x, top: kindContextMenu.y }} onClick={(event) => event.stopPropagation()}>
          <button onClick={() => { setDocumentKind(kindContextMenu.kind); setDirectoryName(""); setDirectoryTitleError(""); setKindContextMenu(null); setDialog("directory"); }}>＋　新建目录</button>
        </div>
      )}
      {directoryContextMenu && (
        <div className="document-context-menu directory-context-menu" style={{ left: directoryContextMenu.x, top: directoryContextMenu.y }} onClick={(event) => event.stopPropagation()}>
          <button onClick={() => openDocumentDialog(directoryContextMenu.directoryId)}>＋　新建文档</button>
          <button onClick={() => beginRenameDirectory(directoryContextMenu.directoryId)}>重命名目录</button>
          <button className="danger" onClick={() => { void requestDeletion("directory", directoryContextMenu.directoryId); setDirectoryContextMenu(null); }}>删除目录及文档</button>
        </div>
      )}
      {contextMenu && (
        <div
          className="document-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            onClick={() => {
              navigateToDocument(contextMenu.documentId);
              setContextMenu(null);
            }}
          >
            打开文档
          </button>
          <button onClick={() => beginRename(contextMenu.documentId)}>
            重命名
          </button>
          <button
            onClick={() => {
              navigateToDocument(contextMenu.documentId);
              setContextMenu(null);
              void requestDeletion("document", contextMenu.documentId);
            }}
          >
            删除文档
          </button>
        </div>
      )}
      {project && ((dialog==="setting" && profileDraft?.projectId === project.id) || dialog==="document") && (
        <Dialog className="lw-profile-dialog" busy={savingDocumentForm}
          title={dialog==="setting"?"编辑设定":documentKind==="setting"?"新建设定":"新建文档"}
          onClose={()=>{profileRequest.current++;setDialog(null);setNewDocumentDirectoryId(null);setProfileDraft(null)}}>
          <SettingForm key={project.id} typeColors={typeColors} projectId={project.id} docs={documents} timeline={impactTimeline}
            doc={dialog==="setting" ? profileDraft?.document : undefined}
            onBusyChange={busy => { if (project.id === activeProjectId.current) setSavingDocumentForm(busy); }}
            sources={sources} onImported={asset => {
              if (project.id === activeProjectId.current && (!profileDraft || isActiveProject(profileDraft.navigation)))
                rememberImage(asset);
            }}
            maxLength={MAX_DOCUMENT_TITLE_LENGTH} title={documentName}
            basic={dialog==="document"&&documentKind!=="setting"?{create:()=>createDocument(),error:documentTitleError}:undefined}
            onTitle={name=>{setDocumentName(name);setDocumentTitleError("")}}
            save={dialog==="setting"?saveSetting:createDocument}>
            {dialog==="document" && <label>文档类别
              <select value={documentKind} disabled={Boolean(newDocumentDirectoryId)}
                onChange={e=>{setDocumentKind(e.target.value as DocumentKind);setDocumentTitleError("")}}>
                {kinds.map(k=><option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>}
          </SettingForm>
        </Dialog>
      )}
      {dialog === "directory" && (
        <Dialog title="新建目录" onClose={() => setDialog(null)}>
          <input
            autoFocus
            value={directoryName}
            maxLength={MAX_DOCUMENT_TITLE_LENGTH}
            onChange={(event) => { setDirectoryName(event.target.value); setDirectoryTitleError(""); }}
            placeholder="目录标题"
            onKeyDown={(event) => { if (event.key === "Enter") void createDirectory(); }}
          />
          <select value={documentKind} onChange={(event) => setDocumentKind(event.target.value as DocumentKind)}>
            {kinds.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
          {newDocumentDirectoryId && <small className="create-document-directory-hint">将创建在“{directories.find((item) => item.id === newDocumentDirectoryId)?.title ?? "当前目录"}”中</small>}
          {directoryTitleError && <p className="form-error">{directoryTitleError}</p>}
          <button className="primary-action" onClick={() => void createDirectory()}>创建目录</button>
        </Dialog>
      )}
      {active?.kind==="body"&&sceneTools&&<SceneEditor key={"scene-editor:"+project.id+":"+active.id} story={story} docs={documents} doc={active} preview={editorReadOnly}/>}
      {boardOpen&&<SceneBoard key={"scene-board:"+project.id} docs={documents} chapters={readingBodyDocuments} activeId={activeId} board={story.board}
        plans={bench.plans} error={bench.error} ready={bench.ready} close={()=>openScenes(false)} jump={jumpScene} save={saveScenes}/>}
      {story.dialog}
      {active?.kind==="body"&&!preview&&<PassageTools key={project.id + ":" + active.id} editor={story.editor}
        board={story.board} activeId={active.id} docs={readingBodyDocuments} projectId={project.id} settings={documents}
        refresh={story.refresh} openBranches={seed=>void openBranches(seed)} openEvent={eventId=>void openTimeline({eventId})}/>}
      {readingProject===project.id&&story.board&&active&&<Suspense fallback={null}>
        <ReadingRoom key={"reader:"+project.id} projectId={project.id} activeId={active.id} board={story.board} docs={documents}
          bodies={readingBodyDocuments} sources={sources} autoPage={previewAutoPaging} resumeTrial={resumeTrial}
          styleClass={`spacing-${editorSpacing} text-scale-${editorTextScale} font-${editorFont}`}
          close={()=>{readProject(undefined);offerResume(false)}}
          full={()=>{readProject(undefined);offerResume(false);enterPreview()}}
          edit={(id,trial)=>{readProject(undefined);offerResume(trial);navigateToDocument(id,{preview:false})}}
          structure={()=>{readProject(undefined);void openBranches()}}
          saved={()=>{window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:project.id}));void createAutomaticBackup(project.id)}}
        />
      </Suspense>}
      {branchView?.projectId===project.id&&story.board&&<Suspense fallback={null}><Branches key={project.id} projectId={project.id} board={story.board} docs={documents} active={branchView.active} seed={branchView.seed}
        audit={inspection=>{setBranchView({...branchView,active:false});void openReviews({inspection})}}
        ready={()=>!mcpBusyRef.current()} close={()=>setBranchView({...branchView,active:false})}
        saved={()=>{window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:project.id}));void createAutomaticBackup(project.id)}}
        openEvent={eventId=>{setBranchView({...branchView,active:false});void openTimeline({eventId})}}
        locate={(id,q)=>{setBranchView({...branchView,active:false});navigateToDocument(id,{preview:false});if(q)setSearchFocusRequest({id:++searchFocusSequenceRef.current,query:q,exact:true})}}/></Suspense>}
      {relationRequest?.projectId===project.id&&<Relations projectId={project.id} docs={documents} initial={relationRequest.board} request={relationRequest.request}
        close={()=>{
          showRelations(undefined);
          if (relationRequest.request.counterpart) setTimelineSession(session => session && { ...session, paused: false });
        }} saved={(update, preferencesOnly)=>{
          if (preferencesOnly) story.applyPreferences(update);
          else {
            story.refresh();
            setTimelineSession(session => session?.projectId === project.id && session.paused
              ? { ...session, relationBoard: update.board } : session);
          }
          void createAutomaticBackup(project.id);
        }}
        onEvent={request=>{showRelations(undefined);void openTimeline(request)}}/>}
      {timelineSession?.projectId === project.id && (
        <Suspense fallback={<div role="status" className="lw-opening">正在打开时间线…</div>}><Timeline key={timelineSession.key} projectId={project.id} projectName={project.name}
          docs={[...readingBodyDocuments, ...documents.filter(d => d.kind !== "body")]} activeId={active?.recovery ? null : activeId}
          request={timelineSession.request} paused={timelineSession.paused} preferences={story.preferences}
          relationBoard={timelineSession.relationBoard}
          pairHistory={request=>void openRelations(request)}
          refreshDocuments={()=>refreshExternalChanges()}
          audit={inspection=>{setTimelineSession({...timelineSession,paused:true});void openReviews({inspection})}}
          timeChapters={story.chapters} locateTime={point=>{setPreview(false);story.locate(point)}}
          inspectRecall={sceneTools ? (documentId,eventId,excerpt,revision)=>{
            navigateToDocument(documentId, { preview: false });
            pendingScrollRestoreRef.current=null;
            setSearchFocusRequest(null);
            if (story.board?.revision !== revision && story.timelineStatus !== "loading") story.refresh();
            setRecallFocus({projectId:project.id,documentId,eventId,excerpt,revision});
          } : undefined}
          ready={() => !mcpBusyRef.current()} close={() => setTimelineSession({ ...timelineSession, paused: true })}
          onSaved={(changed,preferences)=>{
            if(preferences) story.applyPreferences(preferences);
            else if(changed) void refreshExternalChanges();
            else story.refresh();
            void createAutomaticBackup(project.id);
          }}
          locate={(id, q) => {
            navigateToDocument(id, { preview: false });
            if (q) setSearchFocusRequest({ id: ++searchFocusSequenceRef.current, query: q, exact: true });
          }}
        /></Suspense>
      )}
      {reviewRequest?.projectId === project.id && <ReviewCenter key={"review:"+project.id} {...reviewRequest} suspended={memoryRequest?.projectId === project.id} storyBoard={story.board}
        writingSource={{story, bodies:readingBodyDocuments, brief:bench.profile.brief ?? "",
          briefStatus:bench.briefStatus, briefCurrent:bench.briefCurrent, refreshBrief:()=>void bench.refresh()}}
        openEvent={eventId=>{setReviewRequest(null);void openTimeline({eventId})}}
        timelineStatus={workspaceStatus === "failed" ? "workspaceFailed" : workspaceStatus === "loading" ? "loading" : story.timelineStatus}
        refreshTimeline={refreshInspection}
        previewPath={seed=>{setReviewRequest(null);setBranchView({projectId:project.id,active:true,seed})}}
        routes={story.board?.branches?.routes} model={reviews} documents={documents} activeId={active?.recovery ? null : activeId}
        localSession={reviewRequest.local ? localVisit : undefined} visitLocal={visitLocal} visitError={localMessage}
        ready={() => !mcpBusyRef.current()} onClose={() => {setReviewRequest(null); if (reviewRequest.local) setVisit(undefined);}}
        locate={(id, excerpt) => {
          setReviewRequest(null);
          navigateToDocument(id,{preview:false});
          if (excerpt) setSearchFocusRequest({id:++searchFocusSequenceRef.current, query:excerpt, exact:true});
        }}
        memory={draft=>{setReviewRequest(null); void openMemory({tab:"all",draft});}}
        reviewMemory={reviewMemoryId=>void openMemory({tab:"all",reviewMemoryId})}
        onSaved={async data=>{
          const request = selecting.current;
          if (!isActiveProject(request)) return;
          reviews.update(data);
          void createAutomaticBackup(project.id);
          if (data.document) {
            const doc = data.document;
            const assets = await projectApi.listImageAssets(project.id).catch(() => []);
            if (!isActiveProject(request) || pendingSaveRef.latest(project.id, doc.id)) return;
            const [hydrated] = hydrateDocumentImageSources([doc],assetSources(assets));
            setDocuments(items=>items.map(d=>d.id===doc.id ? hydrated : d));
            setReferenceRevision(r=>r+1);
          }
        }}/>}
      {memoryRequest?.projectId === project.id && <MemoryCenter key={"memory:"+project.id} projectId={project.id} projectName={project.name}
        documents={documents} activeId={active?.recovery ? null : activeId} request={memoryRequest}
        onEvent={m=>{setReviewRequest(null);void openTimeline(m.event?{eventId:m.event.eventId}:{memory:m})}}
        onClose={() => setMemoryRequest(null)}
        onAlreadyReviewed={entries => {
          reviews.syncMemories(entries);
          setMemoryRequest(null);
        }}
        onSaved={(entries, savedProfile) => {
          if (activeProjectId.current !== project.id) return;
          reviews.syncMemories(entries);
          if (memoryRequest.reviewMemoryId) setMemoryRequest(null);
          void bench.refresh(savedProfile);
          void createAutomaticBackup(project.id);
        }}
        onSource={(id, excerpt) => {
          setReviewRequest(null);
          setMemoryRequest(null);
          navigateToDocument(id, { preview: false });
          if (excerpt) setSearchFocusRequest({ id: ++searchFocusSequenceRef.current, query: excerpt });
        }}/>}
      {configuring&&(bench.ready&&!bench.error?<WorkbenchSettings key={"workbench-settings:"+project.id} id={project.id} profile={bench.profile} close={()=>configure(false)}
        done={()=>{configure(false);void bench.refresh();void createAutomaticBackup(project.id)}}/>:<Dialog title="工作台设置" onClose={()=>configure(false)}>{bench.error||"正在读取…"}</Dialog>)}
      {dialog === "project" && (
        <Dialog title="新建项目" onClose={() => setDialog(null)}>
          <input
            autoFocus
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="项目名称"
            onKeyDown={(event) => { if (event.key === "Enter") void createProject(); }}
          />
          <ProfileFields value={newProfile} change={p=>setNewProfile(p.projectType===newProfile.projectType?p:withLayout(p))}/>
            <NewLayout profile={newProfile} change={setNewProfile}/>
          <div className="project-dialog-actions">
            <button className="cancel-action" onClick={() => setDialog(null)}>取消</button>
            <button className="primary-action" disabled={!projectName.trim() || !validProfile(newProfile)} onClick={() => void createProject()}>创建项目</button>
          </div>
        </Dialog>
      )}
      {renameProjectOpen && project && (
        <Dialog title="重命名项目" onClose={() => setRenameProjectOpen(false)}>
          <input
            autoFocus
            value={projectRenameName}
            onChange={(event) => setProjectRenameName(event.target.value)}
            placeholder="项目名称"
            onKeyDown={(event) => { if (event.key === "Enter") void renameProject(); }}
          />
          <div className="project-dialog-actions">
            <button className="cancel-action" onClick={() => setRenameProjectOpen(false)}>取消</button>
            <button className="primary-action" onClick={() => void renameProject()}>保存</button>
          </div>
        </Dialog>
      )}
      {deleteProjectOpen && project && (
        <Dialog title="删除项目" onClose={() => setDeleteProjectOpen(false)}>
          <p className="delete-copy">确定删除“{project.name}”吗？该项目中的全部文档、本地数据库和素材文件都会被永久删除，无法撤销。</p>
          <div className="delete-dialog-actions">
            <button onClick={() => setDeleteProjectOpen(false)}>取消</button>
            <button className="danger-action" onClick={() => void deleteProject()}>删除项目</button>
          </div>
        </Dialog>
      )}
      {renameDocumentId && (
        <Dialog title="重命名文档" busy={renaming} onClose={() => setRenameDocumentId(null)}>
          <input
            autoFocus
            disabled={renaming}
            value={renameTitle}
            maxLength={MAX_DOCUMENT_TITLE_LENGTH}
            onChange={(event) => { setRenameTitle(event.target.value); setRenameDocumentError(""); }}
            placeholder="文档标题"
            onKeyDown={(event) => {
              if (event.key === "Enter") renameDocument();
            }}
          />
          {renameDocumentError && <p className="form-error">{renameDocumentError}</p>}
          <div className="delete-dialog-actions">
            <button disabled={renaming} onClick={() => setRenameDocumentId(null)}>取消</button>
            <button disabled={renaming} className="primary-action" onClick={renameDocument}>
              保存
            </button>
          </div>
        </Dialog>
      )}
      {renameDirectoryId && (
        <Dialog title="重命名目录" onClose={() => setRenameDirectoryId(null)}>
          <input autoFocus value={renameDirectoryTitle} maxLength={MAX_DOCUMENT_TITLE_LENGTH} onChange={(event) => { setRenameDirectoryTitle(event.target.value); setRenameDirectoryError(""); }} placeholder="目录标题" onKeyDown={(event) => { if (event.key === "Enter") void renameDirectory(); }} />
          {renameDirectoryError && <p className="form-error">{renameDirectoryError}</p>}
          <div className="delete-dialog-actions">
            <button onClick={() => setRenameDirectoryId(null)}>取消</button>
            <button className="primary-action" onClick={() => void renameDirectory()}>保存</button>
          </div>
        </Dialog>
      )}
      {deleteTarget && deletionValid && (
        <Dialog title={deleteTarget.scope === "directory" ? "删除目录" : "删除文档"}
          busy={deleting} onClose={() => setDeleteTarget(null)}>
          <p className="delete-copy">
            确定删除“{deleteTarget.title}”吗？
            {deleteTarget.scope === "directory"
              ? `目录中的 ${Object.keys(deleteTarget.revisions).length} 篇文档也会被一并永久删除。`
              : deleteTarget.kind === "flag" && "这会同时移除所有正文中对应的铺垫与回收标记。"}
            此操作无法撤销。
          </p>
          {checkSettingDeletion && <SettingImpact projectId={deleteTarget.projectId} docs={documents} timeline={impactTimeline}
            ids={deleteTarget.scope === "directory" ? Object.keys(deleteTarget.revisions) : [deleteTarget.id]} />}
          {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
          <div className="delete-dialog-actions">
            <button disabled={deleting} onClick={() => setDeleteTarget(null)}>取消</button>
            <button className="danger-action" disabled={deleting || waitingForImpact} onClick={() => void deleteSelection(deleteTarget)}>
              {deleteTarget.scope === "directory" ? "删除目录及文档" : "删除文档"}
            </button>
          </div>
        </Dialog>
      )}
    </main>
  );
}
function Dialog({
  title,
  children,
  onClose,
  busy = false,
  className = "",
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
}) {
  return (
    <div className={`overlay ${className}`.trim()} onMouseDown={busy ? undefined : onClose}>
      <section
        className="settings create-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <b>{title}</b>
          <button disabled={busy} onClick={onClose}>×</button>
        </header>
        {children}
      </section>
    </div>
  );
}
