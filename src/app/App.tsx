import "../styles/branches.css";
import {BodyRoute} from "../components/RouteScope";
import { PassageTools } from "../components/PassageTools";
import {GitBranch} from "lucide-react";
import Relations, {SettingRelations} from "../components/Relations";
import {Network as RelationIcon} from "lucide-react";
import {relationCount, type Request as RelationRequest} from "../lib/relations";
import {timelineApi,type Board} from "../lib/timeline";
import SettingCard, { CoverImage } from "../components/SettingCard";
import SettingForm, { SettingUsage } from "../components/SettingForm";
import { blankSetting, settingPreview, type SettingCardData, settingColor, type TypeColor, typeLabel, nameConflict, settingText, type SettingProfile } from "../lib/settings";
import {useStoryTime,TimeChip,TimePanel} from "../components/StoryTime";
import Timeline from "../components/Timeline";
import { openTimelineSession, type TimelineRequest, type TimelineSession } from "../lib/timeline";
import { GitCommitVertical } from "lucide-react";
import ReviewCenter, { ReviewCounts } from "../components/ReviewCenter";
import { useReviews } from "../lib/reviews";
import MemoryCenter, { ProfileFields, type LibraryRequest } from "../components/MemoryCenter";
import { initialProfile, validProfile } from "../lib/memory";
import McpSettings from "../components/McpSettings";
import { mcpApi } from "../lib/mcp-api";
import { waitForMcpEditor, type EditorBusyReason } from "../lib/mcp-editor-ready";
import { listen } from "@tauri-apps/api/event";
import CloudSettings from "../components/CloudSettings";
import { cloudApi } from "../lib/cloud-api";
import { settleLocalWrites, localWriteGeneration, hasLocalWrites } from "../lib/project-api";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type * as React from "react";
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen, GripVertical, Search, Trash2 } from "lucide-react";
import {
  AlarmClock,
  BookMarked,
  BookOpen,
  CalendarClock,
  CalendarDays,
  Castle,
  Clapperboard,
  Clock,
  Coffee,
  Compass,
  Crown,
  Eye,
  Feather,
  FileText,
  Flag,
  Flame,
  FlaskConical,
  Flower2,
  Gem,
  Ghost,
  Globe2,
  Heart,
  Hourglass,
  KeyRound,
  Landmark,
  LibraryBig,
  Lightbulb,
  Map as MapIcon,
  MapPin,
  MessageCircle,
  Moon,
  Music,
  NotebookPen,
  Palette,
  PenTool,
  Plus,
  Scroll,
  ScrollText,
  Shield,
  Skull,
  Sparkles,
  Star,
  Sun,
  Sword,
  Swords,
  Target,
  Telescope,
  Timer,
  TreePine,
  Users,
  UserRound,
  WandSparkles,
  Watch,
  Zap,
  type LucideIcon,
} from "lucide-react";
import RichEditor from "../components/RichEditor";
import { countReferenceOccurrences, extractReferenceIds, removeDocumentReferences } from "../components/DocumentReference";
import { countManualDocumentLinkOccurrences, extractManualDocumentLinkIds, removeManualDocumentLinks } from "../components/ManualLink";
import { extractFlagReferenceContexts, extractFlagReferences, removeFlagReferences, removeFlagSetupAndPayoffs, renameFlagTokenTitles } from "../components/FlagReference";
import { compareVersions, documentCharacterCount, documentOutline, documentPreviewPayload, documentSearchText, searchSnippet, type OutlineItem, type PreviewPayload, type PreviewPart } from "../lib/content-utils";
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
const ReadingRoom = lazy(() => import("../components/ReadingRoom"));
const kinds: { value: DocumentKind; label: string }[] = [
  { value: "setting", label: "设定" },
  { value: "body", label: "正文" },
  { value: "note", label: "补充说明" },
  { value: "flag", label: "Flag" },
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
const iconChoices: { value: string; label: string; Icon: LucideIcon }[] = [
  { value: "file-text", label: "文档", Icon: FileText },
  { value: "notebook-pen", label: "笔记", Icon: NotebookPen },
  { value: "scroll-text", label: "卷轴", Icon: ScrollText },
  { value: "flag", label: "Flag", Icon: Flag },
  { value: "book-open", label: "书籍", Icon: BookOpen },
  { value: "library", label: "图书馆", Icon: LibraryBig },
  { value: "clock", label: "时钟 时间", Icon: Clock },
  { value: "alarm-clock", label: "闹钟 时间", Icon: AlarmClock },
  { value: "calendar", label: "日历 时间", Icon: CalendarDays },
  { value: "calendar-clock", label: "日历时钟 时间", Icon: CalendarClock },
  { value: "hourglass", label: "沙漏 时间", Icon: Hourglass },
  { value: "timer", label: "计时器 时间", Icon: Timer },
  { value: "watch", label: "手表 时间", Icon: Watch },
  { value: "users", label: "人物", Icon: Users },
  { value: "user", label: "角色", Icon: UserRound },
  { value: "heart", label: "情感", Icon: Heart },
  { value: "crown", label: "王冠", Icon: Crown },
  { value: "castle", label: "城堡", Icon: Castle },
  { value: "map", label: "地图", Icon: MapIcon },
  { value: "map-pin", label: "地点", Icon: MapPin },
  { value: "compass", label: "罗盘", Icon: Compass },
  { value: "globe", label: "世界", Icon: Globe2 },
  { value: "sword", label: "武器", Icon: Sword },
  { value: "swords", label: "战斗", Icon: Swords },
  { value: "shield", label: "盾牌", Icon: Shield },
  { value: "target", label: "目标", Icon: Target },
  { value: "key", label: "钥匙", Icon: KeyRound },
  { value: "gem", label: "宝石", Icon: Gem },
  { value: "flask", label: "药剂", Icon: FlaskConical },
  { value: "flame", label: "火焰", Icon: Flame },
  { value: "moon", label: "月亮", Icon: Moon },
  { value: "sun", label: "太阳", Icon: Sun },
  { value: "sparkles", label: "灵感", Icon: Sparkles },
  { value: "wand", label: "魔法", Icon: WandSparkles },
  { value: "ghost", label: "幽灵", Icon: Ghost },
  { value: "skull", label: "危险", Icon: Skull },
  { value: "eye", label: "观察", Icon: Eye },
  { value: "message", label: "对话", Icon: MessageCircle },
  { value: "feather", label: "羽毛", Icon: Feather },
  { value: "palette", label: "艺术", Icon: Palette },
  { value: "pen", label: "创作", Icon: PenTool },
  { value: "music", label: "音乐", Icon: Music },
  { value: "clapperboard", label: "剧本", Icon: Clapperboard },
  { value: "landmark", label: "地标", Icon: Landmark },
  { value: "telescope", label: "望远镜", Icon: Telescope },
  { value: "tree", label: "森林", Icon: TreePine },
  { value: "flower", label: "花朵", Icon: Flower2 },
  { value: "coffee", label: "咖啡", Icon: Coffee },
  { value: "lightbulb", label: "想法", Icon: Lightbulb },
  { value: "scroll", label: "手稿", Icon: Scroll },
];
const iconColors = [
  { label: "默认", value: "#d7d4dc" },
  { label: "绯红", value: "#ef9a9a" },
  { label: "琥珀", value: "#e5bb77" },
  { label: "青绿", value: "#85c9b4" },
  { label: "天青", value: "#91c6f2" },
  { label: "紫罗兰", value: "#d5b4ff" },
  { label: "玫红", value: "#dc8cb7" },
  { label: "橙色", value: "#ed9c68" },
];
type EditorFont = (typeof fonts)[number]["value"];
type EditorSpacing = "compact" | "standard" | "relaxed";
type EditorTextScale = "small" | "standard" | "large";
const kindLabel = (kind: DocumentKind) =>
  kinds.find((item) => item.value === kind)?.label ?? kind;
function DocumentIcon({
  icon,
  kind,
  color,
  size = 15,
}: {
  icon: string;
  kind: DocumentKind;
  color?: string;
  size?: number;
}) {
  const fallback =
    kind === "setting"
      ? "notebook-pen"
      : kind === "note"
        ? "scroll-text"
        : kind === "flag"
          ? "flag"
          : "file-text";
  const Icon =
    iconChoices.find((choice) => choice.value === icon)?.Icon ??
    iconChoices.find((choice) => choice.value === fallback)!.Icon;
  const isDefaultColor = !color || color.toLowerCase() === "#d7d4dc";
  const colorClassName = `icon-color-${(color || "#d7d4dc").replace("#", "").toLowerCase()}`;
  return (
    <Icon
      className={`document-icon ${colorClassName}${isDefaultColor ? " is-default" : ""}`}
      size={size}
      strokeWidth={1.7}
      style={{ color: isDefaultColor ? "var(--document-icon-default-color)" : color }}
    />
  );
}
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
type UpdateInfo = { version: string; title: string; url: string; publishedAt: string; notes: string };
type NavigationEntry = { documentId: string; scrollTop: number; preview: boolean };
type NavigationHistory = { entries: NavigationEntry[]; index: number };
type WorkspaceState = { projectId: string; documentId: string; scrollTop: number; preview: boolean };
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
const imageMimeExtensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
function imageExtensionForFile(file: File) {
  const fromName = file.name.match(/\.(png|jpe?g|gif|webp|avif)$/i)?.[1]?.toLowerCase();
  return fromName === "jpeg" ? "jpg" : fromName ?? imageMimeExtensions[file.type] ?? null;
}
function assetSources(assets: ImageAsset[]) {
  return new Map(assets.map((asset) => [asset.id, convertFileSrc(asset.path)]));
}
function hydrateDocumentImageSources(documents: ProjectDocument[], sourceByAssetId: ReadonlyMap<string,string>) {
  return documents.map((document) => {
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

function FlagUsageCounts({ setup, payoff }: { setup: number; payoff: number }) {
  return <small className="flag-usage-counts"><i className="is-setup">铺垫 {setup}</i><span>·</span><i className="is-payoff">回收 {payoff}</i></small>;
}
function displayUpdatedAt(updatedAt: string) {
  if (!updatedAt || updatedAt === "刚刚") return "刚刚";
  const date = new Date(`${updatedAt.replace(" ", "T").replace(/Z$/, "")}Z`);
  if (Number.isNaN(date.getTime())) return updatedAt.slice(0, 16);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusTone(status: string) {
  if (status.includes("失败") || status.includes("无法")) return "is-error";
  if (status.includes("不能") || status.includes("不能为空") || status.includes("最多")) return "is-warning";
  return status === "所有更改已保存" ? "is-saved" : "";
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [documents, setDocuments] = useState<ProjectDocument[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(
    () => localStorage.getItem("loreweave.inspector-open") !== "false",
  );
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectPickerQuery, setProjectPickerQuery] = useState("");
  const [welcomeProjectQuery, setWelcomeProjectQuery] = useState("");
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [flagPickerOpen, setFlagPickerOpen] = useState(false);
  const [selectedFlagTargetId, setSelectedFlagTargetId] = useState<string | null>(null);
  const [flagInsertRequest, setFlagInsertRequest] = useState<{ id: number; target: { id: string; title: string }; phase: "setup" | "payoff" } | null>(null);
  const [flagInsertSequence, setFlagInsertSequence] = useState(0);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [imageMode, setImageMode] = useState<"local" | "url">("local");
  const [imageUrl, setImageUrl] = useState("");
  const [saveRemoteImage, setSaveRemoteImage] = useState(true);
  const [imageError, setImageError] = useState("");
  const [imageInsertRequest, setImageInsertRequest] = useState<{ id: number; src: string; assetId: string | null; title: string } | null>(null);
  const [imageInsertSequence, setImageInsertSequence] = useState(0);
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
  const [searchFocusRequest, setSearchFocusRequest] = useState<{ id: number; query: string; exact?: boolean } | null>(null);
  const searchFocusSequenceRef = useRef(0);
  const [outlineFocusRequest, setOutlineFocusRequest] = useState<{ id: number; index: number } | null>(null);
  const outlineFocusSequenceRef = useRef(0);
  const sidebarNavRef = useRef<HTMLElement | null>(null);
  const sidebarNavigationRequestRef = useRef(false);
  const [activeOutlineIndex, setActiveOutlineIndex] = useState<number | null>(null);
  const [newProfile, setNewProfile] = useState(initialProfile);
  const [branchView,setBranchView]=useState<{projectId:string;active:boolean}>();
  const [readingProject,readProject]=useState<string>();
  const [resumeTrial,offerResume]=useState(false);
  useEffect(()=>{readProject(undefined);offerResume(false)},[project?.id]);
  async function openReader(){
    if(!project)return;
    try{
      await flushPendingSave();
      await settleLocalWrites();
      if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成");
      readProject(project.id);
    }catch(e){setStatus(String(e))}
  }
  useEffect(()=>setBranchView(undefined),[project?.id]);
  async function openBranches(){
    if(!project)return;
    try{
      await flushPendingSave();await settleLocalWrites();
      if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成");
      story.refresh();
      setBranchView({projectId:project.id,active:true});
    }catch(e){setStatus(String(e))}
  }
  const [relationRequest,showRelations]=useState<{projectId:string;request:RelationRequest;board:Board}>()
  useEffect(()=>{showRelations(undefined)},[project?.id])
  const [timelineSession, setTimelineSession] = useState<TimelineSession | null>(null);
  useEffect(() => {
    setTimelineSession(current => current?.projectId === project?.id ? current : null);
  }, [project?.id]);
  const [reviewRequest, setReviewRequest] = useState<{projectId:string; selection?:string; reviewId?:string; local?:boolean} | null>(null);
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
  const [profileDraft,setProfileDraft]=useState<ProjectDocument|null>(null);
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
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [iconQuery, setIconQuery] = useState("");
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
  const [deleteDirectoryId, setDeleteDirectoryId] = useState<string | null>(null);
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
  const [navigationHistory, setNavigationHistory] = useState<NavigationHistory>({ entries: [], index: -1 });
  const [notification, setNotification] = useState<string | null>(null);
  const [previewReadingHint, setPreviewReadingHint] = useState<string | null>(null);
  const [previewReadingHintVisible, setPreviewReadingHintVisible] = useState(false);
  const notificationTimer = useRef<number | null>(null);
  const saveTimer = useRef<number | null>(null);
  const autoBackupInProgressRef = useRef(false);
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
  const [saveConflict, setSaveConflict] = useState<{ projectId: string; document: ProjectDocument } | null>(null);
  const pendingSaveRef = useRef<{ projectId: string; document: ProjectDocument } | null>(null);
  const cloudBusyRef = useRef(false);
  const cloudEditGeneration = useRef(0);
  const externalRefreshRef = useRef<() => Promise<void>>(async () => {});
  externalRefreshRef.current = refreshExternalChanges;
  const mcpBusyRef = useRef<() => EditorBusyReason | null>(() => "local_write");
  mcpBusyRef.current = () => saveConflict ? "save_conflict"
    : pendingSaveRef.current ? "pending_save"
    : dialog==="setting" || hasLocalWrites() ? "local_write"
    : cloudBusyRef.current ? "cloud_sync" : null;
  useEffect(() => {
    let disposed = false;
    const removers: (() => void)[] = [];
    const register = async () => {
      const preflight = await listen<{ requestId: string }>("loreweave-mcp-preflight", e => {
        void waitForMcpEditor(() => disposed ? "local_write" : mcpBusyRef.current())
          .then(reason => { if (!disposed) return mcpApi.ack(e.payload.requestId, reason !== null, reason); })
          .catch(error => setStatus(String(error)));
      });
      if (disposed) preflight(); else removers.push(preflight);
      const changed = await listen<{ timelineOnly?:boolean; reviewOnly?: boolean; memoryOnly?: boolean; projectId?: string }>("loreweave-mcp-changed", e => {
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
        void externalRefreshRef.current().catch(e => setStatus(String(e)));
        window.dispatchEvent(new Event("loreweave-local-saved"));
      });
      if (disposed) changed(); else removers.push(changed);
    };
    void register().catch(() => {});
    return () => { disposed = true; removers.forEach(fn => fn()); };
  }, []);
  async function refreshExternalChanges() {
    story.refresh();
    const generation = cloudEditGeneration.current;
    if (pendingSaveRef.current || hasLocalWrites()) { setStatus("AI 已修改项目；本地草稿保留，保存时将检查版本"); return; }
    const items = await projectApi.listProjects();
    const current = items.find(p => p.id === project?.id);
    const docs = current ? await projectApi.listDocuments(current.id) : [];
    const dirs = current ? await projectApi.listDirectories(current.id) : [];
    const assets = current ? await projectApi.listImageAssets(current.id) : [];
    const colors = current ? await projectApi.listSettingTypeColors(current.id) : {};
    if (generation !== cloudEditGeneration.current || pendingSaveRef.current || hasLocalWrites()) return;
    setProjects(orderProjectsByRecency(items));
    if (project) {
      setTypeColors(new Map(Object.entries(colors)));
      setProject(current ?? null); setDocuments(hydrateProject(docs, assets)); setDirectories(dirs);
      setActiveId(id => docs.some(d => d.id === id) ? id : docs[0]?.id ?? null);
    }
    setReferenceRevision(v => v + 1);
    setStatus("AI 修改已同步到界面");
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
    if (cloudBusyRef.current) return;
    cloudBusyRef.current = true;
    try {
      await flushPendingSave();
      await settleLocalWrites();
      const editGeneration = cloudEditGeneration.current;
      const writeGeneration = localWriteGeneration;
      const result = await cloudApi.sync();
      if (result.error) throw new Error(result.error);
      if (editGeneration !== cloudEditGeneration.current || writeGeneration !== localWriteGeneration || pendingSaveRef.current) return;
      const items = await projectApi.listProjects();
      if (editGeneration !== cloudEditGeneration.current || writeGeneration !== localWriteGeneration) return;
      setProjects(orderProjectsByRecency(items));
      if (!project) return;
      const current = items.find(p => p.id === project.id);
      if (!current) { setProject(null); setDocuments([]); setDirectories([]); setActiveId(null); return; }
      const [docs, dirs, assets] = await Promise.all([projectApi.listDocuments(current.id), projectApi.listDirectories(current.id), projectApi.listImageAssets(current.id)]);
      if (editGeneration !== cloudEditGeneration.current || writeGeneration !== localWriteGeneration || pendingSaveRef.current) return;
      setProject(current);
      setDocuments(hydrateProject(docs, assets));
      setDirectories(dirs);
      setActiveId(id => docs.some(d => d.id === id) ? id : docs[0]?.id ?? null);
      setReferenceRevision(v => v + 1);
    } finally { cloudBusyRef.current = false; }
  }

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
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    documentId: string;
    x: number;
    y: number;
  } | null>(null);
  const [kindContextMenu, setKindContextMenu] = useState<{ kind: DocumentKind; x: number; y: number } | null>(null);
  const [directoryContextMenu, setDirectoryContextMenu] = useState<{ directoryId: string; x: number; y: number } | null>(null);
  const [renameDocumentId, setRenameDocumentId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameDocumentError, setRenameDocumentError] = useState("");
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [referenceRevision, setReferenceRevision] = useState(0);
  const reviews = useReviews(project?.id, documents, referenceRevision, () => !!mcpBusyRef.current());
  const isDayTheme = themeMode === "light" || (themeMode === "auto" && new Date(themeClock).getHours() >= 7 && new Date(themeClock).getHours() < 19);
  const active = documents.find((document) => document.id === activeId) ?? null;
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
  const story=useStoryTime({projectId:project?.id,activeId,docs:readingBodyDocuments,status:setStatus,settings:documents,openRelations:point=>{void openRelations({stamp:point.stamp,edit:true})},
    navigate:id=>{navigateToDocument(id,{preview:false});pendingScrollRestoreRef.current=null},backup:()=>{if(project)void createAutomaticBackup(project.id)},
    prepare:async()=>{await flushPendingSave();await settleLocalWrites();if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成")}
  });
  const activeBodyReadingIndex = active?.kind === "body" ? readingBodyDocuments.findIndex((document) => document.id === active.id) : -1;
  const previousBodyDocument = activeBodyReadingIndex > 0 ? readingBodyDocuments[activeBodyReadingIndex - 1] : null;
  const nextBodyDocument = activeBodyReadingIndex >= 0 && activeBodyReadingIndex < readingBodyDocuments.length - 1 ? readingBodyDocuments[activeBodyReadingIndex + 1] : null;
  const visible = useMemo(
    () =>
      documents.filter(
        (document) =>
          !preview || !["note", "flag"].includes(document.kind),
      ),
    [documents, preview],
  );
  const searchResults = useMemo(() => {
    const keyword = query.trim();
    if (!keyword) return [];
    const normalizedKeyword = keyword.toLocaleLowerCase();
    return documents.filter((document) => (!preview || !["note", "flag"].includes(document.kind)) && (searchKind === "all" || document.kind === searchKind)).flatMap((document): SearchResult[] => {
      const titleIndex = document.title.toLocaleLowerCase().indexOf(normalizedKeyword);
      const content = documentSearchText(document.content);
      const contentIndex = content.toLocaleLowerCase().indexOf(normalizedKeyword);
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
  const matchingIcons = useMemo(
    () =>
      iconChoices.filter(
        (choice) =>
          choice.label.includes(iconQuery) ||
          choice.value.includes(iconQuery.toLowerCase()),
      ),
    [iconQuery],
  );
  const referenceTargets = useMemo(
    () => documents.filter((document) => document.kind === "setting" && document.id !== activeId).map((document) => { const preview = settingPreview(document, sources, referencePreviewCharacterLimit, typeColors); return { id: document.id, title: document.title, card:preview.card, aliases:document.setting?.aliases, description:typeLabel(document)+" · "+(document.setting?.summary||preview.text), preview: preview.text, previewParts: preview.parts }; }),
    [documents, activeId, referencePreviewCharacterLimit, sources, typeColors],
  );
  const manualLinkTargets = useMemo(
    () => documents.filter((document) => document.id !== activeId && (document.kind === "body" || document.kind === "note")).sort((left, right) => Number(right.kind === "note") - Number(left.kind === "note")).map((document) => { const preview = documentPreviewPayload(document.content, referencePreviewCharacterLimit); return { id: document.id, title: document.title, kind: document.kind as "body" | "note", preview: preview.text, previewParts: preview.parts }; }),
    [documents, activeId, referencePreviewCharacterLimit],
  );
  const flagTargets = useMemo(
    () => documents.filter((document) => document.kind === "flag" && document.id !== activeId).map((document) => { const preview = documentPreviewPayload(document.content, referencePreviewCharacterLimit); return { id: document.id, title: document.title, preview: preview.text, previewParts: preview.parts }; }),
    [documents, activeId, referencePreviewCharacterLimit],
  );
  const flagUsage = useMemo(() => {
    const usage = new Map<string, { count: number; setupCount: number; payoffCount: number; sources: { document: ProjectDocument; occurrences: ({ targetId: string; phase: "setup" | "payoff"; tokenId: string | null; context: string })[] }[] }>();
    documents.filter((document) => document.kind !== "flag").forEach((document) => {
      const contexts = new Map(extractFlagReferenceContexts(document.content, referencePreviewCharacterLimit).filter((occurrence) => occurrence.tokenId).map((occurrence) => [occurrence.tokenId!, occurrence.context]));
      const byFlag = new Map<string, { targetId: string; phase: "setup" | "payoff"; tokenId: string | null; context: string }[]>();
      extractFlagReferences(document.content).forEach((reference) => {
        const occurrence = { ...reference, context: reference.tokenId ? contexts.get(reference.tokenId) ?? "所在段落" : "所在段落" };
        const items = byFlag.get(occurrence.targetId) ?? [];
        items.push(occurrence);
        byFlag.set(occurrence.targetId, items);
      });
      byFlag.forEach((occurrences, flagId) => {
        const current = usage.get(flagId) ?? { count: 0, setupCount: 0, payoffCount: 0, sources: [] };
        current.count += occurrences.length;
        current.setupCount += occurrences.filter((occurrence) => occurrence.phase === "setup").length;
        current.payoffCount += occurrences.filter((occurrence) => occurrence.phase === "payoff").length;
        current.sources.push({ document, occurrences });
        usage.set(flagId, current);
      });
    });
    return usage;
  }, [documents, referencePreviewCharacterLimit]);
  const activeFlagUsage = active?.kind === "flag" ? flagUsage.get(active.id) ?? { count: 0, setupCount: 0, payoffCount: 0, sources: [] } : null;
  const flagPickerTargets = useMemo(
    () => flagTargets.map((target) => { const usage = flagUsage.get(target.id); return { ...target, setupCount: usage?.setupCount ?? 0, payoffCount: usage?.payoffCount ?? 0, isComplete: Boolean(usage?.setupCount && usage?.payoffCount) }; }).sort((left, right) => Number(left.isComplete) - Number(right.isComplete)),
    [flagTargets, flagUsage],
  );
  const selectedFlagTarget = flagPickerTargets.find((target) => target.id === selectedFlagTargetId) ?? null;
  const activeBodyFlags = useMemo(() => {
    if (active?.kind !== "body") return [];
    return extractFlagReferences(active.content).map((occurrence) => ({ target: documents.find((document) => document.id === occurrence.targetId), occurrence })).filter((item): item is { target: ProjectDocument; occurrence: { targetId: string; phase: "setup" | "payoff"; tokenId: string | null } } => Boolean(item.target));
  }, [active, documents]);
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
    const closeContextMenu = () => { setContextMenu(null); setKindContextMenu(null); setDirectoryContextMenu(null); setProjectPickerOpen(false); setProjectMenuOpen(false); setPreferencesOpen(false); setFlagPickerOpen(false); setSelectedFlagTargetId(null); setImagePickerOpen(false); };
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
    if (!project || !active) { setBacklinks([]); return; }
    void projectApi.listBacklinks(project.id, active.id).then(setBacklinks).catch(() => setBacklinks([]));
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
  }, [documents, project, preview, query]);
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
  }, [directories, project, preview, query]);
  function currentScrollTop() {
    return Math.max(0, pageWrapRef.current?.scrollTop ?? 0);
  }
  function storedScrollTop(projectId: string, documentId: string) {
    return Math.max(0, documentPositionsRef.current[documentPositionKey(projectId, documentId)] ?? 0);
  }
  function persistCurrentWorkspace(scrollTop = currentScrollTop(), mode = preview) {
    if (!project || !activeId) return scrollTop;
    documentPositionsRef.current[documentPositionKey(project.id, activeId)] = scrollTop;
    localStorage.setItem(DOCUMENT_POSITIONS_KEY, JSON.stringify(documentPositionsRef.current));
    const workspace = {
      projectId: project.id,
      documentId: activeId,
      scrollTop,
      preview: mode,
    } satisfies WorkspaceState;
    localStorage.setItem(WORKSPACE_STATE_KEY, JSON.stringify(workspace));
    const workspaces = readProjectWorkspaces();
    workspaces[project.id] = workspace;
    localStorage.setItem(PROJECT_WORKSPACES_KEY, JSON.stringify(workspaces));
    return scrollTop;
  }
  function prioritizeProject(projectId: string) {
    const recent = [projectId, ...readProjectRecency().filter((id) => id !== projectId)];
    localStorage.setItem(PROJECT_RECENCY_KEY, JSON.stringify(recent));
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
    if (!project || !documents.some((document) => document.id === documentId)) return;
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
    localStorage.setItem(WORKSPACE_STATE_KEY, JSON.stringify({ projectId: project.id, documentId, scrollTop: targetScroll, preview: nextPreview } satisfies WorkspaceState));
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
    if (!documents.some((document) => document.id === target.documentId)) return;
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
    localStorage.setItem(WORKSPACE_STATE_KEY, JSON.stringify({ projectId: project.id, documentId: target.documentId, scrollTop: target.scrollTop, preview: target.preview } satisfies WorkspaceState));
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
  async function selectProject(next: Project, workspace: WorkspaceState | null = null) {
    cloudEditGeneration.current += 1;
    persistCurrentWorkspace();
    await flushPendingSave();
    setMemoryRequest(null);
    setReviewRequest(null);
    setProject(next);
    setStatus("正在读取文档…");
    const [rawItems, directoryItems, imageAssets, colors] = await Promise.all([
      projectApi.listDocuments(next.id),
      projectApi.listDirectories(next.id),
      projectApi.listImageAssets(next.id),
      projectApi.listSettingTypeColors(next.id),
    ]);
    setTypeColors(new Map(Object.entries(colors)));
    const items = hydrateProject(rawItems, imageAssets);
    setDocuments(items);
    setDirectories(directoryItems);
    const restoredWorkspace = workspace ?? readProjectWorkspaces()[next.id] ?? null;
    const restoredDocument = items.find((item) => item.id === restoredWorkspace?.documentId) ?? items[0] ?? null;
    const restoredPreview = Boolean(restoredWorkspace?.preview) && restoredDocument?.kind !== "note" && restoredDocument?.kind !== "flag";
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
      localStorage.setItem(WORKSPACE_STATE_KEY, JSON.stringify(restoredState));
      const workspaces = readProjectWorkspaces();
      workspaces[next.id] = restoredState;
      localStorage.setItem(PROJECT_WORKSPACES_KEY, JSON.stringify(workspaces));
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
  async function openRelations(request:RelationRequest={}):Promise<void>{
    if(!project)return;
    try{
      const editor=story.editor
      const excerpt=editor&&!editor.isDestroyed?editor.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to,"\n"):""
      await flushPendingSave();await settleLocalWrites()
      if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成")
      const board=await timelineApi.load(project.id)
      let source
      if(request.stamp&&!request.stamp.eventId&&active?.kind==="body"){
        const latest=(await projectApi.listDocuments(project.id)).find(d=>d.id===active.id)
        if(latest?.revision)source={id:active.id,revision:latest.revision,excerpt}
      }
      showRelations({projectId:project.id,board,request:{routeId:active?.kind==="body"&&!request.edit?story.routeId:undefined,...request,source}})
    }catch(e){setStatus(String(e))}
  }
  async function openTimeline(request?: TimelineRequest) {
    if(!project)return;
    try{
      await flushPendingSave();
      await settleLocalWrites();
      if(mcpBusyRef.current())throw Error("请先处理草稿或等待同步完成");
      setMemoryRequest(null);
      setTimelineSession(current => openTimelineSession(current, project.id, request));
    }catch(e){setStatus(String(e))}
  }
  async function openReviews(selection?:string, reviewId?:string, local = false) {
    if (!project) return;
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (mcpBusyRef.current()) throw new Error("请先处理草稿或等待同步完成");
      reviews.reload();
      setReviewRequest({ projectId: project.id, selection, reviewId, local });
    } catch(e) { setStatus(String(e)); }
  }
  async function openMemory(request: LibraryRequest) {
    setProjectMenuOpen(false);
    try {
      await flushPendingSave();
      await settleLocalWrites();
      if (project) setMemoryRequest({ ...request, projectId: project.id });
    } catch (e) { setStatus(String(e)); }
  }
  async function createProject() {
    if (!projectName.trim() || !validProfile(newProfile)) return;
    const created = await projectApi.createProject(projectName.trim(), newProfile);
    setNewProfile(initialProfile);
    setProjects((items) => orderProjectsByRecency([...items, created]));
    setProjectName("");
    setDialog(null);
    await selectProject(created);
  }
  async function renameProject() {
    if (!project || !projectRenameName.trim()) return;
    const renamed = await projectApi.renameProject(project.id, projectRenameName.trim());
    setProjects((items) => orderProjectsByRecency(items.map((item) => item.id === renamed.id ? renamed : item)));
    setProject(renamed);
    setProjectRenameName("");
    setRenameProjectOpen(false);
    setStatus("所有更改已保存");
  }
  async function deleteProject() {
    if (!project) return;
    const deletedId = project.id;
    await flushPendingSave();
    await projectApi.deleteProject(deletedId);
    const remaining = projects.filter((item) => item.id !== deletedId);
    setProjects(remaining);
    localStorage.setItem(PROJECT_RECENCY_KEY, JSON.stringify(readProjectRecency().filter((id) => id !== deletedId)));
    const workspaces = readProjectWorkspaces();
    delete workspaces[deletedId];
    localStorage.setItem(PROJECT_WORKSPACES_KEY, JSON.stringify(workspaces));
    setDeleteProjectOpen(false);
    setProjectMenuOpen(false);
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
    await flushPendingSave();
    const destination = await saveFileDialog({
      defaultPath: `${project.name}.loreweave`,
      filters: [{ name: "Loreweave 项目备份", extensions: ["loreweave"] }],
    });
    if (typeof destination !== "string") return;
    setStatus("正在导出项目备份…");
    try {
      await projectApi.exportProject(project.id, destination);
      setStatus("项目备份已导出");
    } catch (error) {
      setStatus(`导出备份失败：${String(error)}`);
    }
  }
  async function importProjectBackup() {
    const source = await openFileDialog({
      multiple: false,
      directory: false,
      filters: [{ name: "Loreweave 项目备份", extensions: ["loreweave"] }],
    });
    if (typeof source !== "string") return;
    setStatus("正在导入项目备份…");
    try {
      const restored = await projectApi.importProject(source);
      const items = await projectApi.listProjects();
      setProjects(orderProjectsByRecency(items));
      setSettingsOpen(false);
      setProjectMenuOpen(false);
      await selectProject(restored);
      setStatus("项目备份已导入");
      if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
      setNotification(`已成功导入项目「${restored.name}」`);
      notificationTimer.current = window.setTimeout(() => setNotification(null), 3600);
    } catch (error) {
      setStatus(`导入备份失败：${String(error)}`);
    }
  }
  async function returnToWelcome() {
    await flushPendingSave();
    persistCurrentWorkspace();
    setProjectMenuOpen(false);
    setProjectPickerOpen(false);
    setProject(null);
    setDocuments([]);
    setDirectories([]);
    setActiveId(null);
    setPreview(false);
    resetNavigation(null);
    setQuery("");
    setStatus(projects.length ? "选择一个项目继续创作，或创建新的故事世界" : "创建一个项目，开始编织故事世界");
  }
  async function editSetting(doc:ProjectDocument) {
    if(!project || doc.kind!=="setting") return;
    try{
      await flushPendingSave();
      await settleLocalWrites();
      const [items, assets] = await Promise.all([projectApi.listDocuments(project.id),projectApi.listImageAssets(project.id)]);
      const fresh=items.find(d=>d.id===doc.id);
      if(!fresh)throw new Error("设定已删除，请刷新项目");
      setSources(assetSources(assets));
      setProfileDraft(fresh);
      setDocumentName(fresh.title);
      setDialog("setting");
    }catch(e){setStatus(String(e));}
  }
  async function saveSetting(setting:SettingProfile, typeColor?:TypeColor){
    if(!project||!profileDraft)return;
    const next={...profileDraft,title:documentName.trim(),setting};
    const saved=await projectApi.saveDocument(project.id,next,typeColor);
    if (typeColor) setTypeColors(prev => new Map(prev).set(setting.custom, typeColor));
    setDocuments(items=>items.map(d=>d.id===next.id?{...d,title:saved.title,setting,revision:saved.revision,updatedAt:saved.updatedAt}:d));
    setReferenceRevision(n=>n+1);
    setDialog(null);setProfileDraft(null);setStatus("设定已保存");
    void createAutomaticBackup(project.id);
  }
  async function createDocument(setting?:SettingProfile, typeColor?:TypeColor) {
    if (!project) return;
    const title = documentName.trim() || "未命名文档";
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) { setDocumentTitleError(`文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符`); return; }
    if (documents.some((document) => document.kind === documentKind && document.title === title)) { setDocumentTitleError("同一文档类型下不能使用重复标题"); return; }
    try {
      await flushPendingSave();
      const created = await projectApi.createDocument(project.id, title, documentKind, newDocumentDirectoryId,setting,typeColor);
      if (setting && typeColor) setTypeColors(prev => new Map(prev).set(setting.custom, typeColor));
      setDocuments((items) => [...items, created]);
      setActiveId(created.id);
      setPreview(false);
      pendingScrollRestoreRef.current = 0;
      resetNavigation(created.id);
      localStorage.setItem(WORKSPACE_STATE_KEY, JSON.stringify({ projectId: project.id, documentId: created.id, scrollTop: 0, preview: false } satisfies WorkspaceState));
      setDocumentName("");
      setNewDocumentDirectoryId(null);
      setDocumentTitleError("");
      setDialog(null);
      setStatus("所有更改已保存");
    } catch (error) {
      if(setting)throw error;
      setDocumentTitleError(String(error));
    }
  }
  async function persistDocument(projectId: string, document: ProjectDocument) {
    let saved: ProjectDocument;
    try { saved = await projectApi.saveDocument(projectId, document); }
    catch (error) {
      if (String(error).includes("VERSION_CONFLICT")) {
        const draft = { projectId, document: pendingSaveRef.current?.document.id === document.id ? pendingSaveRef.current.document : document };
        try { localStorage.setItem("loreweave-conflict-draft", JSON.stringify(draft)); } catch { /* Keep the in-memory draft even when browser storage is full. */ }
        setSaveConflict(draft);
      }
      throw error;
    }
    setDocuments((items) => items.map((item) => item.id === document.id ? { ...item, updatedAt: saved.updatedAt, revision: saved.revision } : item));
    if (pendingSaveRef.current?.document.id === document.id) pendingSaveRef.current.document.revision = saved.revision;

    setReferenceRevision((revision) => revision + 1);
    void createAutomaticBackup(projectId);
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
    autoBackupInProgressRef.current = true;
    try {
      await projectApi.createAutoBackup(projectId, autoBackupRetention);
      autoBackupLastRunRef.current = { ...autoBackupLastRunRef.current, [projectId]: Date.now() };
      localStorage.setItem(AUTO_BACKUP_LAST_RUN_KEY, JSON.stringify(autoBackupLastRunRef.current));
      if (force) {
        setStatus("本地安全备份已创建");
        if (notificationTimer.current) window.clearTimeout(notificationTimer.current);
        setNotification("已在项目 backups 文件夹中创建安全备份");
        notificationTimer.current = window.setTimeout(() => setNotification(null), 3600);
      }
    } catch (error) {
      if (force) setStatus(`创建本地备份失败：${String(error)}`);
    } finally {
      autoBackupInProgressRef.current = false;
    }
  }
  async function flushPendingSave() {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (!pending) return;
    try {
      await persistDocument(pending.projectId, pending.document);
    } catch (error) {
      pendingSaveRef.current ??= pending;
      setStatus(`保存失败：${String(error)}`);
      throw error;
    }
  }
  function scheduleSave(next: ProjectDocument) {
    if (!project) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    setStatus("等待保存…");
    pendingSaveRef.current = { projectId: project.id, document: next };
    saveTimer.current = window.setTimeout(async () => {
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      saveTimer.current = null;
      if (!pending) return;
      setStatus("正在保存…");
      try {
        await persistDocument(pending.projectId, pending.document);
        setStatus("所有更改已保存");
      } catch (error) {
        pendingSaveRef.current ??= pending;
        setStatus(`保存失败：${String(error)}`);
      }
    }, autoSaveDelay);
  }
  function updateActive(patch: Partial<ProjectDocument>) {
    cloudEditGeneration.current += 1;
    if (!active) return;
    const next = { ...active, ...patch };
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if(active.kind==="setting"){const message=nameConflict(documents,active.id,title,active.setting);if(message){setStatus(message);return;}}
      if (!title || title.length > MAX_DOCUMENT_TITLE_LENGTH || documents.some((document) => document.id !== active.id && document.kind === active.kind && document.title === title)) {
        setStatus(!title ? "文档标题不能为空" : title.length > MAX_DOCUMENT_TITLE_LENGTH ? `文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符。` : "同一文档类型下不能使用重复标题。");
        return;
      }
    }
    setDocuments((items) =>
      items.map((item) => (item.id === next.id ? next : item)),
    );
    scheduleSave(next);
  }
  function insertFlagAtCursor(target: { id: string; title: string }, phase: "setup" | "payoff") {
    const id = flagInsertSequence + 1;
    setFlagInsertSequence(id);
    setFlagInsertRequest({ id, target, phase });
    setFlagPickerOpen(false);
    setSelectedFlagTargetId(null);
  }
  function requestImageInsert(src: string, assetId: string | null, title: string) {
    const id = imageInsertSequence + 1;
    setImageInsertSequence(id);
    setImageInsertRequest({ id, src, assetId, title });
    setImagePickerOpen(false);
    setImageError("");
  }
  async function chooseLocalImage() {
    if (!project) return;
    try {
      setImageError("");
      const selected = await openFileDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "avif"] }],
      });
      if (typeof selected !== "string") return;
      const asset = await projectApi.importLocalImage(project.id, selected);
      requestImageInsert(convertFileSrc(asset.path), asset.id, "本地图片");
    } catch (error) {
      setImageError(`导入图片失败 ${String(error)}`);
    }
  }
  async function importImageFiles(files: File[]): Promise<ImportedImage[]> {
    if (!project || !files.length) return [];
    try {
      setImageError("");
      setStatus("正在导入图片…");
      const imported: ImportedImage[] = [];
      for (const file of files) {
        const extension = imageExtensionForFile(file);
        if (!extension) throw new Error("仅支持 PNG、JPG、GIF、WEBP 或 AVIF 图片");
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        const asset = await projectApi.importImageBytes(project.id, bytes, extension);
        imported.push({ src: convertFileSrc(asset.path), assetId: asset.id, title: file.name || "粘贴图片" });
      }
      setStatus(imported.length === 1 ? "图片已插入" : `${imported.length} 张图片已插入`);
      return imported;
    } catch (error) {
      setImageError(`导入图片失败：${String(error)}`);
      setStatus("图片导入失败");
      return [];
    }
  }
  async function importImageUrls(urls: string[]): Promise<ImportedImage[]> {
    if (!project || !urls.length) return [];
    try {
      setImageError("");
      setStatus("正在获取图片…");
      const imported: ImportedImage[] = [];
      for (const url of urls) {
        const asset = await projectApi.importRemoteImage(project.id, url);
        imported.push({ src: convertFileSrc(asset.path), assetId: asset.id, title: "粘贴图片副本" });
      }
      setStatus(imported.length === 1 ? "图片已插入" : `${imported.length} 张图片已插入`);
      return imported;
    } catch (error) {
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
    try {
      const created = await projectApi.createDirectory(project.id, title, documentKind);
      setDirectories((items) => [...items, created]);
      setDirectoryName("");
      setDirectoryTitleError("");
      setDialog(null);
      setStatus("所有更改已保存");
    } catch (error) {
      setDirectoryTitleError(String(error));
    }
  }
  async function deleteDirectory() {
    if (!project || !deleteDirectoryId) return;
    const directory = directories.find((item) => item.id === deleteDirectoryId);
    if (!directory) return;
    const removedIds = new Set(documents.filter((document) => document.directoryId === directory.id).map((document) => document.id));
    try {
      const cleanedDocuments = documents.map((document) => {
        if (removedIds.has(document.id)) return document;
        let content = document.content;
        for (const deletedId of removedIds) {
          const deleted = documents.find((item) => item.id === deletedId);
          if (deleted?.kind === "flag") content = removeFlagReferences(content, deletedId);
          content = removeDocumentReferences(content, deletedId);
          content = removeManualDocumentLinks(content, deletedId);
        }
        return content === document.content ? document : { ...document, content };
      });
      const cleanedChanges = cleanedDocuments.filter((document, index) => document !== documents[index]);
      if (cleanedChanges.length) {
        setDocuments(cleanedDocuments);
        await Promise.all(cleanedChanges.map(async (document) => {
          const saved = await projectApi.saveDocument(project.id, document);
          Object.assign(document, { revision: saved.revision, updatedAt: saved.updatedAt });

        }));
        setReferenceRevision((revision) => revision + 1);
      }
      await projectApi.deleteDirectory(project.id, directory.id);
      const remaining = cleanedDocuments.filter((document) => !removedIds.has(document.id));
      setDocuments(remaining);
      setDirectories((items) => items.filter((item) => item.id !== directory.id));
      if (activeId && removedIds.has(activeId)) {
        const nextActiveId = remaining.find((document) => document.kind === directory.kind)?.id ?? remaining[0]?.id ?? null;
        setActiveId(nextActiveId);
        pendingScrollRestoreRef.current = nextActiveId ? storedScrollTop(project.id, nextActiveId) : 0;
        resetNavigation(nextActiveId, false, pendingScrollRestoreRef.current);
      }
      setDeleteDirectoryId(null);
      setStatus("目录及其中的文档已删除");
    } catch (error) {
      setStatus(`删除目录失败：${String(error)}`);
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
    try {
      const renamed = await projectApi.renameDirectory(project.id, directory.id, title);
      setDirectories((items) => items.map((item) => item.id === renamed.id ? renamed : item));
      setRenameDirectoryId(null);
      setRenameDirectoryTitle("");
      setRenameDirectoryError("");
      setStatus("所有更改已保存");
    } catch (error) {
      setRenameDirectoryError(String(error));
    }
  }
  async function reorderDirectories(kind: DocumentKind, sourceId: string, targetId: string) {
    if (!project || sourceId === targetId || preview || query) return;
    const group = directories.filter((directory) => directory.kind === kind).sort((left, right) => left.sortOrder - right.sortOrder);
    const sourceIndex = group.findIndex((directory) => directory.id === sourceId);
    const targetIndex = group.findIndex((directory) => directory.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const reordered = [...group];
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    const order = Object.fromEntries(reordered.map((directory, index) => [directory.id, index]));
    setDirectories((items) => items.map((directory) => directory.kind === kind ? { ...directory, sortOrder: order[directory.id] ?? directory.sortOrder } : directory));
    setStatus("正在保存目录排序…");
    try {
      await projectApi.reorderDirectories(project.id, kind, reordered.map((directory) => directory.id));
      setStatus("所有更改已保存");
    } catch (error) {
      setStatus(`目录排序失败：${String(error)}`);
      setDirectories(await projectApi.listDirectories(project.id));
    }
  }
  async function insertOnlineImage() {
    if (!project) return;
    let parsed: URL;
    try {
      parsed = new URL(imageUrl.trim());
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("仅支持 http 或 https 地址");
    } catch (error) {
      setImageError(error instanceof Error && error.message ? error.message : "请输入有效的图片地址");
      return;
    }
    try {
      setImageError("");
      if (saveRemoteImage) {
        const asset = await projectApi.importRemoteImage(project.id, parsed.href);
        requestImageInsert(convertFileSrc(asset.path), asset.id, "在线图片副本");
      } else {
        requestImageInsert(parsed.href, null, "在线图片");
      }
      setImageUrl("");
    } catch (error) {
      setImageError(`获取在线图片失败 ${String(error)}`);
    }
  }
  function removeFlagSetupAndPayoffsEverywhere(flagId: string, setupTokenId: string | null, sourceDocumentId: string) {
    if (!project) return null;
    const setupCount = documents.flatMap((document) => extractFlagReferences(document.content)).filter((occurrence) => occurrence.targetId === flagId && occurrence.phase === "setup").length;
    const removePayoffs = setupCount <= 1;
    const updated = documents.map((document) => {
      const content = removeFlagSetupAndPayoffs(document.content, flagId, setupTokenId, document.id === sourceDocumentId, removePayoffs);
      return content === document.content ? document : { ...document, content };
    });
    const changed = updated.filter((document, index) => document !== documents[index]);
    if (!changed.length) return null;
    setDocuments(updated);
    setStatus("正在移除 Flag 标记…");
    void Promise.all(changed.map((document) => persistDocument(project.id, document))).then(() => setStatus("所有更改已保存")).catch((error) => setStatus(`保存失败：${String(error)}`));
    return updated.find((document) => document.id === sourceDocumentId)?.content ?? null;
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
  function navigateToFlag(documentId: string, tokenId: string | null) {
    setInspectorPreview(null);
    navigateToDocument(documentId, { preview: false });
    if (!tokenId) return;
    flagFocusSequenceRef.current += 1;
    setFlagFocusRequest({ id: flagFocusSequenceRef.current, tokenId });
  }
  function focusBodyFlagReference(targetId: string, tokenId: string | null, occurrenceIndex: number) {
    setInspectorPreview(null);
    flagFocusSequenceRef.current += 1;
    setFlagFocusRequest({ id: flagFocusSequenceRef.current, tokenId, targetId, occurrenceIndex });
  }
  function showDocumentPreview(event: React.MouseEvent<HTMLElement>, document: ProjectDocument) {
    const payload = document.kind === "setting"
      ? settingPreview(document, sources, referencePreviewCharacterLimit, typeColors)
      : documentPreviewPayload(document.content, referencePreviewCharacterLimit);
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
  async function deleteActive() {
    if (!project || !active) return;
    const deletedId = active.id;
    try {
      const cleanedDocuments = documents.map((document) => {
        if (document.id === deletedId) return document;
        let content = document.content;
        if (active.kind === "flag") content = removeFlagReferences(content, deletedId);
        content = removeDocumentReferences(content, deletedId);
        content = removeManualDocumentLinks(content, deletedId);
        return content === document.content ? document : { ...document, content };
      });
      const cleanedChanges = cleanedDocuments.filter((document, index) => document !== documents[index]);
      if (cleanedChanges.length) {
        setDocuments(cleanedDocuments);
        await Promise.all(cleanedChanges.map(async (document) => {
          const saved = await projectApi.saveDocument(project.id, document);
          Object.assign(document, { revision: saved.revision, updatedAt: saved.updatedAt });

        }));
        setReferenceRevision((revision) => revision + 1);
      }
      await projectApi.deleteDocument(project.id, deletedId);
      setDirectories(await projectApi.listDirectories(project.id));
      const remaining = cleanedDocuments.filter(
        (document) => document.id !== deletedId,
      );
      setDocuments(remaining);
      const nextActiveId = remaining.find((document) => document.kind === active.kind)?.id ?? remaining[0]?.id ?? null;
      setActiveId(nextActiveId);
      pendingScrollRestoreRef.current = nextActiveId ? storedScrollTop(project.id, nextActiveId) : 0;
      resetNavigation(nextActiveId, false, pendingScrollRestoreRef.current);
      setDeleteDialogOpen(false);
      setStatus("文档已删除");
    } catch (error) {
      setStatus(`删除失败：${String(error)}`);
    }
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
    if (!renameDocumentId || !renameTitle.trim()) return;
    const document = documents.find((item) => item.id === renameDocumentId);
    if (!document) return;
    const title = renameTitle.trim();
    if(document.kind==="setting"){const message=nameConflict(documents,document.id,title,document.setting);if(message){setRenameDocumentError(message);return;}}
    if (title.length > MAX_DOCUMENT_TITLE_LENGTH) { setRenameDocumentError(`文档标题最多 ${MAX_DOCUMENT_TITLE_LENGTH} 个字符。`); return; }
    if (documents.some((item) => item.id !== document.id && item.kind === document.kind && item.title === title)) { setRenameDocumentError("同一文档类型下不能使用重复标题。"); return; }
    const renamedDocuments = documents.map((item) => {
      const content = document.kind === "flag" ? renameFlagTokenTitles(item.content, document.id, title) : item.content;
      if (item.id === document.id) return { ...item, title, content };
      return content === item.content ? item : { ...item, content };
    });
    const changedDocuments = renamedDocuments.filter((item, index) => item !== documents[index]);
    setDocuments(renamedDocuments);
    setRenameDocumentId(null);
    setRenameTitle("");
    setRenameDocumentError("");
    try {
      await Promise.all(changedDocuments.map((item) => persistDocument(project!.id, item)));
      setStatus("所有更改已保存");
    } catch (error) {
      setStatus(`保存失败：${String(error)}`);
    }
  }
  function startDocumentDrag(event: React.PointerEvent, item: ProjectDocument) {
    if (preview || query || event.button !== 0) return;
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
    if (preview || query || event.button !== 0) return;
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
    const order = Object.fromEntries(
      reordered.map((document, index) => [document.id, index]),
    );
    setDocuments((items) =>
      items.map((document) =>
        document.kind === kind && order[document.id] !== undefined
          ? { ...document, directoryId: destinationDirectoryId, sortOrder: order[document.id] }
          : document,
      ),
    );
    setDraggedId(null);
    setStatus("正在保存排序…");
    try {
      await flushPendingSave();
      await projectApi.reorderDocuments(
        project.id,
        kind,
        destinationDirectoryId,
        reordered.map((document) => document.id),
      );
      setDirectories(await projectApi.listDirectories(project.id));
      await refreshExternalChanges();
      setStatus("所有更改已保存");
    } catch (error) {
      setStatus(`排序失败：${String(error)}`);
      const refreshed = await projectApi.listDocuments(project.id);
      setDocuments(hydrateDocumentImageSources(refreshed,sources));
    }
  }
  async function moveDocumentToDirectory(documentId: string, directoryId: string | null) {
    if (!project || preview || query) return;
    const source = documents.find((document) => document.id === documentId);
    if (!source || source.directoryId === directoryId) return;
    const currentDestination = documents.filter((document) => document.kind === source.kind && document.directoryId === directoryId);
    const nextOrder = currentDestination.length;
    setDocuments((items) => items.map((document) => document.id === documentId ? { ...document, directoryId, sortOrder: nextOrder } : document));
    setStatus("正在移动文档…");
    try {
      await flushPendingSave();
      await projectApi.moveDocument(project.id, documentId, directoryId);
      await refreshExternalChanges();
      const directoryItems = await projectApi.listDirectories(project.id);
      setDirectories(directoryItems);
      setStatus("所有更改已保存");
    } catch (error) {
      setStatus(`移动文档失败：${String(error)}`);
      const refreshed = await projectApi.listDocuments(project.id);
      setDocuments(hydrateDocumentImageSources(refreshed,sources));
    }
  }
  function enterPreview() {
    if (active && ["note", "flag"].includes(active.kind)) {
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
  async function checkForUpdates(manual = true) {
    if (checkingForUpdates || appVersion === null) return;
    setCheckingForUpdates(true);
    setUpdateCheckError("");
    try {
      const currentVersion = appVersion || await readAppVersion();
      if (!appVersion) setAppVersion(currentVersion);
      const response = await fetch(GITHUB_LATEST_RELEASE_URL, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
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
      const release = await response.json() as { tag_name?: string; name?: string; html_url?: string; published_at?: string; body?: string; prerelease?: boolean; draft?: boolean };
      const version = release.tag_name?.trim().replace(/^v/i, "");
      if (!version || !/^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(version) || !release.html_url || release.draft || release.prerelease) throw new Error("暂时没有可用的正式版更新");
      const checkedAt = Date.now();
      setLastUpdateCheck(checkedAt);
      localStorage.setItem(UPDATE_CHECK_LAST_RUN_KEY, String(checkedAt));
      const comparison = compareVersions(version, currentVersion);
      if (comparison > 0) {
        const nextUpdate = { version, title: release.name?.trim() || `Loreweave ${version}`, url: release.html_url, publishedAt: release.published_at ?? "", notes: release.body?.trim() || "本次发布未提供更新说明" };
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
  const renderSidebarDocument = (item: ProjectDocument) => (
    <div
      key={item.id}
      role="button"
      tabIndex={0}
      data-document-id={item.id}
      data-document-kind={item.kind}
      onMouseEnter={event=>{if(item.kind==="setting" && !draggedId && !contextMenu) showDocumentPreview(event,item)}}
      onMouseLeave={()=>setInspectorPreview(null)}
      className={`${item.id === activeId ? "active " : ""}document-item ${draggedId === item.id ? "is-dragging" : ""} ${dragOverId === item.id ? "is-drag-over" : ""}`}
      onContextMenu={(event) => {
        event.preventDefault();
        setKindContextMenu(null);
        setDirectoryContextMenu(null);
        setContextMenu({ documentId: item.id, x: Math.min(event.clientX, window.innerWidth - 176), y: Math.min(event.clientY, window.innerHeight - 150) });
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") navigateToDocument(item.id, { scrollSidebar: false });
      }}
      onClick={() => navigateToDocument(item.id, { scrollSidebar: false })}
    >
      <DocumentIcon icon={item.icon} kind={item.kind} color={item.iconColor} />
      {byType&&item.kind==="setting"?<span className="lw-subtitle">{item.title}<small>{item.setting?.summary||"待补充介绍"}</small></span>:<span>{item.title}</span>}
      {!preview && !query && !(byType&&item.kind==="setting") && <span className="drag-handle" title="拖动以调整顺序" onPointerDown={(event) => startDocumentDrag(event, item)}><GripVertical size={14} strokeWidth={1.7} /></span>}
    </div>
  );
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
              onClick={() => { setNewProfile(initialProfile); setDialog("project"); }}
            >
              ＋ 创建项目
            </button>
            <button className="welcome-import-action" onClick={() => void importProjectBackup()}>导入项目备份</button>
          </div>
          {projects.length > 0 && <div className="welcome-projects"><small>本地项目</small><label className="welcome-project-search"><Search size={14} strokeWidth={1.8} /><input value={welcomeProjectQuery} onChange={(event) => setWelcomeProjectQuery(event.target.value)} placeholder="搜索项目" /></label>{welcomeProjectMatches.map((item) => <button key={item.id} onClick={() => void selectProject(item)}>{item.name}<i>›</i></button>)}{!welcomeProjectMatches.length && <p className="empty-copy">没有匹配的项目</p>}</div>}
        </div>
        {dialog === "project" && (
          <Dialog title="创建项目" onClose={() => setDialog(null)}>
            <input
              autoFocus
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              placeholder="项目名称"
            />
            <ProfileFields value={newProfile} change={setNewProfile}/>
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
  return (
    <main
      className={`workbench ${inspectorOpen ? "" : "inspector-collapsed"} ${entering ? "is-entering" : ""}`}
    >
      {inspectorPreview?.card && <SettingCard card={inspectorPreview.card} x={inspectorPreview.x} right={inspectorPreview.right} y={inspectorPreview.y} />}
      {inspectorPreview && !inspectorPreview.card && <div className="reference-preview flag-source-preview" style={{ left: inspectorPreview.x, top: inspectorPreview.y }}><b><i className={`reference-kind kind-${inspectorPreview.kind}`}>{kindLabel(inspectorPreview.kind)}</i>{inspectorPreview.title}</b>{inspectorPreview.previewParts.length ? <div className="reference-preview-content">{inspectorPreview.previewParts.map((part, index) => part.type === "image" ? <img key={`${part.value}-${index}`} src={part.value} alt="文档预览图片" /> : <p key={`${part.value}-${index}`}>{part.value}</p>)}</div> : <p>文档内容为空</p>}</div>}
      {notification && <div className="app-notification" role="status">✓　{notification}</div>}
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
          <button className="project-menu-trigger" title="项目管理" onClick={(event) => { event.stopPropagation(); setProjectMenuOpen((open) => !open); }}>⋯</button>
          {projectMenuOpen && <div className="project-management-menu" onClick={(event) => event.stopPropagation()}>
            <button onClick={() => { setProjectMenuOpen(false); setProjectName(""); setNewProfile(initialProfile); setDialog("project"); }}>＋　新建项目</button>
            <button onClick={() => void openMemory({ tab: "profile" })}>⚙　项目设置</button>
            <button onClick={() => void exportCurrentProject()}>⇧　导出项目备份</button>
            <button onClick={() => void importProjectBackup()}>⇩　导入项目备份</button>
            <button onClick={() => { setProjectMenuOpen(false); setProjectRenameName(project.name); setRenameProjectOpen(true); }}>✎　重命名项目</button>
            <button onClick={() => void returnToWelcome()}>⌂　返回欢迎页</button>
            <button onClick={() => { setProjectMenuOpen(false); setSettingsTab("appearance"); setSettingsOpen(true); }}>⚙　应用设置</button>
            <i />
            <button className="danger" onClick={() => { setProjectMenuOpen(false); setDeleteProjectOpen(true); }}>♲　删除项目</button>
          </div>}
        </header>
        <div className="project-switcher">
          <button className="project-select" onClick={(event) => { event.stopPropagation(); setProjectPickerOpen((open) => { if (!open) setProjectPickerQuery(""); return !open; }); }}><span>{project.name}</span><ChevronDown size={16} strokeWidth={2} /></button>
          {projectPickerOpen && <div className="project-options" onClick={(event) => event.stopPropagation()}><label className="project-options-search"><Search size={14} strokeWidth={1.8} /><input autoFocus value={projectPickerQuery} onChange={(event) => setProjectPickerQuery(event.target.value)} placeholder="搜索项目" /></label>{projectPickerMatches.map((item) => <button key={item.id} className={item.id === project.id ? "active" : ""} onClick={() => { setProjectPickerOpen(false); setProjectPickerQuery(""); void selectProject(item); }}>{item.name}</button>)}{!projectPickerMatches.length && <p className="empty-copy">没有匹配的项目</p>}</div>}
        </div>
        <div className="sidebar-actions">
          <button className="new-document" onClick={() => openDocumentDialog()}>
            <Plus size={15} aria-hidden />新建文档
          </button>
          <button onClick={() => void openMemory({ tab: "all" })}>
            <BookMarked size={15} aria-hidden />项目记忆
          </button>
          <button onClick={() => void openBranches()}>
            <GitBranch size={15} aria-hidden />剧情结构
          </button>
          <button onClick={() => void openTimeline()}>
            <GitCommitVertical size={15} aria-hidden />时间线
          </button>
          <button onClick={() => void openRelations()}>
            <RelationIcon size={15} aria-hidden />关系中心{relationPending ? " " + relationPending : ""}
          </button>
          <ReviewCounts model={reviews} onOpen={() => void openReviews()} onLocal={() => void openReviews(undefined, undefined, true)} />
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
              const kindDirectories = directories
                .filter((directory) => directory.kind === kind.value)
                .sort((left, right) => left.sortOrder - right.sortOrder);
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
                        {group.map(renderSidebarDocument)}
                      </details>
                    }):<>
                    {entries.filter((item) => !item.directoryId).map(renderSidebarDocument)}
                  {kindDirectories.map((directory) => {
                    const directoryEntries = entries.filter((item) => item.directoryId === directory.id);
                    const directoryCollapsed = collapsedDirectories.has(directory.id);
                    return <div key={directory.id} data-directory-dropzone data-directory-sort-id={directory.id} data-directory-kind={kind.value} data-directory-id={directory.id} className={`directory-node ${dragOverDirectoryId === directory.id ? "is-directory-drop-target" : ""} ${draggedDirectoryId === directory.id ? "is-directory-dragging" : ""} ${dragOverDirectorySortId === directory.id ? "is-directory-sort-target" : ""}`}>
                      <div className="directory-heading">
                        <button onContextMenu={(event) => { if (preview) return; event.preventDefault(); setContextMenu(null); setKindContextMenu(null); setDirectoryContextMenu({ directoryId: directory.id, x: Math.min(event.clientX, window.innerWidth - 190), y: Math.min(event.clientY, window.innerHeight - 112) }); }} onClick={() => setCollapsedDirectories((current) => { const next = new Set(current); next.has(directory.id) ? next.delete(directory.id) : next.add(directory.id); return next; })}>
                          {directoryCollapsed ? <Folder size={15} /> : <FolderOpen size={15} />}<span>{directory.title}</span><small>{directoryEntries.length}</small>{!preview && !query && <i className="directory-drag-handle" title="拖动以调整目录顺序" onPointerDown={(event) => startDirectoryDrag(event, directory)}><GripVertical size={14} strokeWidth={1.7} /></i>}
                        </button>
                      </div>
                      {!directoryCollapsed && directoryEntries.map(renderSidebarDocument)}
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
            <p className="breadcrumb" title={active ? `${project.name} / ${kindLabel(active.kind)} / ${active.title}` : project.name}>
              <span>{project.name}</span><i>/</i>{active ? <><span>{kindLabel(active.kind)}</span><i>/</i><b>{active.title}</b></> : <b>文档</b>}
            </p>
          </div>
          {active?.kind==="body"&&!preview&&<TimeChip model={story}/>}
          <div className="topbar-actions">
            <small className={`save-state ${statusTone(status)}`}>{status}</small>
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
              <div className={`tag kind-${active.kind}`}>{kindLabel(active.kind)}</div>
              <div className="document-heading">
                <button
                  className="document-icon-trigger"
                  title="更改文档图标"
                  disabled={preview}
                  onClick={() => setIconPickerOpen((open) => !open)}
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
                  disabled={preview}
                />
                {iconPickerOpen && !preview && (
                  <div className="icon-popover">
                    <header>
                      <b>选择图标</b>
                      <button
                        title="关闭"
                        onClick={() => setIconPickerOpen(false)}
                      >
                        ×
                      </button>
                    </header>
                    <label className="icon-search">
                      ⌕
                      <input
                        autoFocus
                        value={iconQuery}
                        onChange={(event) => setIconQuery(event.target.value)}
                        placeholder="搜索图标"
                      />
                    </label>
                    <small>图标库</small>
                    <div className="icon-library">
                      {matchingIcons.map((choice) => (
                        <button
                          key={choice.value}
                          title={choice.label}
                          className={
                            active.icon === choice.value ? "active" : ""
                          }
                          onClick={() => updateActive({ icon: choice.value })}
                        >
                          <choice.Icon size={19} strokeWidth={1.7} />
                        </button>
                      ))}
                    </div>
                    <small>图标颜色</small>
                    <div className="icon-colors">
                      {iconColors.map((color) => (
                        <button
                          key={color.value}
                          title={color.label}
                          className={
                            `icon-color-swatch icon-color-${color.value.replace("#", "")}${active.iconColor === color.value ? " active" : ""}`
                          }
                          style={
                            {
                              "--icon-color": color.value,
                            } as React.CSSProperties
                          }
                          onClick={() =>
                            updateActive({ iconColor: color.value })
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <p className="meta"><Clock size={12} aria-hidden="true" />{displayUpdatedAt(active.updatedAt)}</p>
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
              <RichEditor key={active.id} story={active.kind==="body"?story:undefined}
                onEvent={selection=>void openTimeline({selection})}
                onReview={openReviews} reviewThreads={reviews.marks && !preview ? reviews.board.threads : undefined}
                onRemember={selection => void openMemory({ tab: "current", selection })}
                documentId={active.id}
                content={active.content}
                preview={preview}
                spacing={editorSpacing}
                textScale={editorTextScale}
                font={editorFont}
                referenceTargets={referenceTargets}
                linkTargets={manualLinkTargets}
                flagPreviewTargets={flagTargets}
                flagInsertRequest={active.kind === "body" ? flagInsertRequest : null}
                onFlagInserted={() => setFlagInsertRequest(null)}
                imageInsertRequest={imageInsertRequest}
                onImageInserted={() => setImageInsertRequest(null)}
                onImageFiles={importImageFiles}
                onImageUrls={importImageUrls}
                flagFocusRequest={flagFocusRequest}
                onFlagFocused={() => setFlagFocusRequest(null)}
                searchFocusRequest={searchFocusRequest}
                onSearchFocused={() => setSearchFocusRequest(null)}
                outlineFocusRequest={outlineFocusRequest}
                onOutlineFocused={() => setOutlineFocusRequest(null)}
                onOutlineActive={setActiveOutlineIndex}
                onRemoveFlagSetupAndPayoffs={removeFlagSetupAndPayoffsEverywhere}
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
              {!preview && (
                <>
                  {active.kind === "body" && <><BodyRoute editor={story.editor} board={story.board}/><TimePanel model={story} /></>}
                  <button className="memory-inspector-link" onClick={() => void openTimeline({ documentId: active.id })}>
                    {active.kind === "setting" ? "相关事件与人物经历" : "本文事件"} <span>›</span>
                  </button>
                  <button className="memory-inspector-link" onClick={() => void openMemory({ tab: "current" })}>
                    本文记忆与摘要 <span>›</span>
                  </button>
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
              </section> : !preview && active.kind !== "flag" ? <section className="backlinks-section">
                <h2>⌁　相关提及 <small>{backlinkItems.length}</small></h2>
                {backlinkItems.length ? <div className="backlink-list">{backlinkItems.map((backlink) => <button key={backlink.id} className="backlink-item" onClick={() => navigateToDocument(backlink.id, { preview: false })}><DocumentIcon icon={backlink.icon} kind={backlink.kind} color={backlink.iconColor} /><span>{backlink.title}</span><small className="backlink-count">{backlink.count} 次</small></button>)}</div> : <p className="empty-copy">尚未有文档链接到此处。</p>}
              </section> : null}
              {!preview && active.kind === "flag" ? <section className="flag-status-section">
                <h2>⚑　Flag 状态</h2>
                <div className={`flag-status-card ${activeFlagUsage!.setupCount > 0 && activeFlagUsage!.payoffCount > 0 ? "is-recovered" : "is-pending"}`}><b>{activeFlagUsage!.setupCount > 0 && activeFlagUsage!.payoffCount > 0 ? "已回收" : "未回收"}</b><p>{activeFlagUsage!.setupCount === 0 ? "尚未插入铺垫；至少需要一个铺垫与一个回收。" : activeFlagUsage!.payoffCount === 0 ? `已有 ${activeFlagUsage!.setupCount} 个铺垫；还需要至少一个回收。` : `已有 ${activeFlagUsage!.setupCount} 个铺垫、${activeFlagUsage!.payoffCount} 个回收。`}</p></div>
                {activeFlagUsage!.sources.length > 0 && <div className="flag-source-list">{activeFlagUsage!.sources.flatMap(({ document, occurrences }) => occurrences.map((occurrence, index) => <button key={`${document.id}-${occurrence.tokenId ?? index}`} className="backlink-item flag-source-item" onClick={() => navigateToFlag(document.id, occurrence.tokenId)} onMouseEnter={(event) => showInspectorPreview(event, document, occurrence.context)} onMouseLeave={() => setInspectorPreview(null)}><DocumentIcon icon={document.icon} kind={document.kind} color={document.iconColor} /><span><b>{document.title}</b><small><em className={`flag-phase is-${occurrence.phase}`}>{occurrence.phase === "setup" ? "铺垫" : "回收"}</em>{occurrence.context}</small></span></button>))}</div>}
              </section> : !preview && active.kind === "body" ? <section className="flag-insert-section">
                <h2>⚑　Flag <small>{activeBodyFlags.length}</small></h2>
                <button className="flag-insert-trigger" title="在正文光标处插入 Flag 标记；先选择 Flag，再明确标记为铺垫或回收。" disabled={!flagPickerTargets.length} onClick={(event) => { event.stopPropagation(); setFlagPickerOpen((open) => !open); }}>＋　插入 Flag</button>
                {flagPickerOpen && <div className="flag-insert-picker" onClick={(event) => event.stopPropagation()}>{selectedFlagTarget ? <div className="flag-phase-picker"><button className="flag-picker-back" onClick={() => setSelectedFlagTargetId(null)}>‹　返回 Flag 列表</button><b>{selectedFlagTarget.title}</b><small>选择这一次标记的用途</small><div className="flag-phase-actions"><button className="is-setup" onClick={() => insertFlagAtCursor(selectedFlagTarget, "setup")}>⚑　作为铺垫</button><button className="is-payoff" onClick={() => insertFlagAtCursor(selectedFlagTarget, "payoff")}>⚑　作为回收</button></div></div> : <>{flagPickerTargets.filter((target) => !target.isComplete).map((target) => <button key={target.id} onClick={() => setSelectedFlagTargetId(target.id)}><span>{target.title}</span><FlagUsageCounts setup={target.setupCount} payoff={target.payoffCount} /></button>)}{flagPickerTargets.some((target) => !target.isComplete) && flagPickerTargets.some((target) => target.isComplete) && <div className="flag-picker-divider">已回收</div>}{flagPickerTargets.filter((target) => target.isComplete).map((target) => <button key={target.id} className="is-recovered" onClick={() => setSelectedFlagTargetId(target.id)}><span>{target.title}</span><FlagUsageCounts setup={target.setupCount} payoff={target.payoffCount} /></button>)}</>}</div>}
                {activeBodyFlags.length > 0 ? <div className="body-flag-list">{activeBodyFlags.map(({ target, occurrence }, index) => <button key={`${target.id}-${index}`} className={occurrence.phase === "payoff" ? "is-payoff" : "is-setup"} title="定位到正文中的 Flag 引用" onClick={() => focusBodyFlagReference(target.id, occurrence.tokenId, index)} onMouseEnter={(event) => showInspectorPreview(event, target, documentPreviewPayload(target.content, referencePreviewCharacterLimit))} onMouseLeave={() => setInspectorPreview(null)}><span>⚑　{target.title}</span><small>{occurrence.phase === "setup" ? "铺垫" : "回收"}</small></button>)}</div> : <p className="empty-copy">本篇正文暂未插入 Flag。</p>}
              </section> : null}
              {!preview && <section className="image-insert-section">
                <h2>▧　图片</h2>
                <button className="image-insert-trigger" title="图片将作为独立段落插入到当前光标处" onClick={(event) => { event.stopPropagation(); setImagePickerOpen((open) => !open); setImageError(""); }}>＋　插入图片</button>
                {imagePickerOpen && <div className="image-insert-picker" onClick={(event) => event.stopPropagation()}>
                  <div className="image-insert-modes"><button className={imageMode === "local" ? "active" : ""} onClick={() => { setImageMode("local"); setImageError(""); }}>本地图片</button><button className={imageMode === "url" ? "active" : ""} onClick={() => { setImageMode("url"); setImageError(""); }}>在线图片</button></div>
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
                  <button onClick={() => setDeleteDialogOpen(true)}>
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
              <div className="settings-panel">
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
                  <section className="settings-info-card storage-card"><b>项目导入与导出</b><small>导出包含项目数据库和图片素材；导入会恢复为新项目，不会覆盖已有数据。</small><div className="settings-actions"><button disabled={!project} onClick={() => void exportCurrentProject()}>导出当前项目</button><button onClick={() => void importProjectBackup()}>导入项目备份</button></div>{!project && <small>打开项目后可导出或创建安全备份。</small>}</section>
                  <CloudSettings synchronize={synchronizeCloud} />
                </div>}
                {settingsTab === "about" && <>
                  <div className="settings-panel-heading"><b>关于与更新</b><p>更新检查只会读取当前版本、系统平台与发布信息，不会上传你的项目内容</p></div>
                  <div className="settings-info-card about-version-card"><b>Loreweave {appVersion === null ? "正在读取版本…" : appVersion || "版本未知"}</b><small>当前安装的应用版本</small></div>
                  <label className="settings-row"><span><b>自动检查更新</b><small>{import.meta.env.DEV ? "开发模式下仅手动检查更新" : "启动应用后最多每 24 小时检查一次 GitHub 正式发布版本"}</small></span><input type="checkbox" checked={autoUpdateCheck} onChange={(event) => updateAutoUpdateCheck(event.target.checked)} /></label>
                  <div className="update-check-row"><span>{lastUpdateCheck ? `上次检查：${new Date(lastUpdateCheck).toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit" })}` : "尚未检查更新"}</span><button disabled={checkingForUpdates || appVersion === null} onClick={() => void checkForUpdates(true)}>{checkingForUpdates ? "正在检查…" : "检查更新"}</button></div>
                  {updateInfo && <div className="settings-info-card update-available-card"><b>发现新版本 {updateInfo.version}</b><small>{updatePublishedLabel(updateInfo.publishedAt)}</small><button onClick={() => setUpdateNoticeOpen(true)}>查看更新说明</button></div>}
                  {updateCheckError && <p className="update-check-error">检查更新失败：{updateCheckError}</p>}
                  <div className="settings-info-card about-links"><b>项目与反馈</b><small>问题反馈、版本记录和安装程序均发布在 GitHub Releases</small><button onClick={() => void openUrl("https://github.com/husterhyx/Loreweave")}>打开 Loreweave GitHub 仓库</button></div>
                </>}
                {settingsTab === "ai" && <McpSettings projects={projects} beforeRestore={async () => { if (pendingSaveRef.current || hasLocalWrites()) throw new Error("请先保存或处理本地草稿，再恢复项目"); }} onChanged={refreshExternalChanges} onRestoreDraft={() => { try { const draft = JSON.parse(localStorage.getItem("loreweave-conflict-draft") ?? "null"); if (typeof draft?.projectId === "string" && typeof draft?.document?.content === "string") setSaveConflict(draft); else setStatus("没有保存的冲突草稿"); } catch { setStatus("无法读取上次冲突草稿"); } }} />}
              </div>
            </div>
          </section>
        </div>
      )}
      {saveConflict && <Dialog title="文档已被其他操作修改" onClose={() => setSaveConflict(null)}>
        <p>你的草稿已保存在本机。复制草稿后可读取最新版本，或将草稿保存为独立文档。</p>
        <textarea aria-label="冲突草稿" readOnly rows={8} value={saveConflict.document.content} style={{ width: "100%" }} />
        <div className="mcp-actions">
          <button onClick={() => void navigator.clipboard.writeText(saveConflict.document.content).then(() => setStatus("已复制草稿 JSON"))}>复制草稿</button>
          <button onClick={() => { if (saveTimer.current) window.clearTimeout(saveTimer.current); pendingSaveRef.current = null; setSaveConflict(null); void refreshExternalChanges(); }}>保留草稿并读取最新版本</button>
          <button onClick={() => void (async () => {
            try {
              const draft = saveConflict;
              const title = Array.from(draft.document.title).slice(0, 10).join("") + "草稿" + Date.now().toString().slice(-6);
              const available = await projectApi.listProjects();
              const destination = available.some(p => p.id === draft.projectId) ? draft.projectId : (await projectApi.createProject("恢复草稿")).id;
              const copied=draft.document.kind==="setting"?{...(draft.document.setting??blankSetting()),summary:draft.document.setting?.summary||"恢复的本地草稿",aliases:[]}:undefined;
              if (copied?.coverAssetId && (destination!==draft.projectId || !(await projectApi.listImageAssets(destination)).some(a=>a.id===copied.coverAssetId))) delete copied.coverAssetId;
              const created = await projectApi.createDocument(destination, title, draft.document.kind,null,copied);
              await projectApi.saveDocument(destination, { ...created, content: draft.document.content });
              if (saveTimer.current) window.clearTimeout(saveTimer.current);
              pendingSaveRef.current = null; setSaveConflict(null); await refreshExternalChanges();
            } catch (error) { setStatus(String(error)); }
          })()}>保存为草稿副本</button>
        </div>
      </Dialog>}
      {updateNoticeOpen && updateInfo && (
        <Dialog
          title={`发现新版本 ${updateInfo.version}`}
          className="update-notice-overlay"
          onClose={() => setUpdateNoticeOpen(false)}
        >
          <p className="update-dialog-summary">{updateInfo.title}　·　{updatePublishedLabel(updateInfo.publishedAt)}</p>
          <div className="update-release-notes">{updateInfo.notes}</div>
          <p className="update-dialog-copy">更新将在浏览器中从 GitHub Releases 下载。安装前请确保当前内容已保存。</p>
          <div className="delete-dialog-actions update-dialog-actions">
            <button onClick={() => setUpdateNoticeOpen(false)}>稍后再说</button>
            <button className="primary-action" onClick={() => { void openUrl(updateInfo.url); setUpdateNoticeOpen(false); }}>前往下载</button>
          </div>
        </Dialog>
      )}
      {kindContextMenu && (
        <div className="document-context-menu kind-context-menu" style={{ left: kindContextMenu.x, top: kindContextMenu.y }} onClick={(event) => event.stopPropagation()}>
          <button onClick={() => { setDocumentKind(kindContextMenu.kind); setDirectoryName(""); setDirectoryTitleError(""); setKindContextMenu(null); setDialog("directory"); }}>＋　新建目录</button>
        </div>
      )}
      {directoryContextMenu && (
        <div className="document-context-menu directory-context-menu" style={{ left: directoryContextMenu.x, top: directoryContextMenu.y }} onClick={(event) => event.stopPropagation()}>
          <button onClick={() => openDocumentDialog(directoryContextMenu.directoryId)}>＋　新建文档</button>
          <button onClick={() => beginRenameDirectory(directoryContextMenu.directoryId)}>重命名目录</button>
          <button className="danger" onClick={() => { setDeleteDirectoryId(directoryContextMenu.directoryId); setDirectoryContextMenu(null); }}>删除目录及文档</button>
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
              setDeleteDialogOpen(true);
            }}
          >
            删除文档
          </button>
        </div>
      )}
      {project && (dialog==="setting" || dialog==="document") && (
        <Dialog className="lw-profile-dialog" busy={savingDocumentForm}
          title={dialog==="setting"?"编辑设定":documentKind==="setting"?"新建设定":"新建文档"}
          onClose={()=>{setDialog(null);setNewDocumentDirectoryId(null);setProfileDraft(null)}}>
          <SettingForm typeColors={typeColors} onBusyChange={setSavingDocumentForm} projectId={project.id} docs={documents} doc={dialog==="setting"?profileDraft??undefined:undefined}
            sources={sources} onImported={asset=>setSources(prev=>new Map(prev).set(asset.id,convertFileSrc(asset.path)))}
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
      {story.dialog}
      {active?.kind==="body"&&!preview&&<PassageTools editor={story.editor} board={story.board} activeId={active.id} docs={readingBodyDocuments} openBranches={()=>void openBranches()}/>}
      {readingProject===project.id&&story.board&&active&&<Suspense fallback={null}>
        <ReadingRoom key={project.id} projectId={project.id} activeId={active.id} board={story.board} docs={documents}
          bodies={readingBodyDocuments} sources={sources} autoPage={previewAutoPaging} resumeTrial={resumeTrial}
          styleClass={`spacing-${editorSpacing} text-scale-${editorTextScale} font-${editorFont}`}
          close={()=>{readProject(undefined);offerResume(false)}}
          full={()=>{readProject(undefined);offerResume(false);enterPreview()}}
          edit={(id,trial)=>{readProject(undefined);offerResume(trial);navigateToDocument(id,{preview:false})}}
          structure={()=>{readProject(undefined);void openBranches()}}
          saved={()=>{window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:project.id}));void createAutomaticBackup(project.id)}}
        />
      </Suspense>}
      {branchView?.projectId===project.id&&story.board&&<Suspense fallback={null}><Branches key={project.id} projectId={project.id} board={story.board} docs={documents} active={branchView.active}
        ready={()=>!mcpBusyRef.current()} close={()=>setBranchView({...branchView,active:false})}
        saved={()=>{window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:project.id}));void createAutomaticBackup(project.id)}}
        openEvent={eventId=>{setBranchView({...branchView,active:false});void openTimeline({eventId})}}
        locate={(id,q)=>{setBranchView({...branchView,active:false});navigateToDocument(id,{preview:false});if(q)setSearchFocusRequest({id:++searchFocusSequenceRef.current,query:q,exact:true})}}/></Suspense>}
      {relationRequest?.projectId===project.id&&<Relations projectId={project.id} docs={documents} initial={relationRequest.board} request={relationRequest.request}
        close={()=>showRelations(undefined)} saved={()=>{window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:project.id}));void createAutomaticBackup(project.id)}}
        onEvent={id=>{showRelations(undefined);void openTimeline(id.startsWith("pending:")?{proposalId:id.slice(8)}:{eventId:id})}}/>}
      {timelineSession?.projectId === project.id && (
        <Timeline key={timelineSession.key} projectId={project.id} projectName={project.name}
          docs={[...readingBodyDocuments, ...documents.filter(d => d.kind !== "body")]} activeId={activeId}
          request={timelineSession.request} paused={timelineSession.paused}
          timeChapters={story.chapters} locateTime={point=>{setPreview(false);story.locate(point)}}
          ready={() => !mcpBusyRef.current()} close={() => setTimelineSession({ ...timelineSession, paused: true })}
          onSaved={changed=>{story.refresh();if(changed)void refreshExternalChanges();void createAutomaticBackup(project.id)}}
          locate={(id, q) => {
            navigateToDocument(id, { preview: false });
            if (q) setSearchFocusRequest({ id: ++searchFocusSequenceRef.current, query: q, exact: true });
          }}
        />
      )}
      {reviewRequest?.projectId === project.id && <ReviewCenter key={project.id} {...reviewRequest} model={reviews} documents={documents} activeId={activeId}
        ready={() => !mcpBusyRef.current()} onClose={() => setReviewRequest(null)}
        locate={(id, excerpt) => {
          setReviewRequest(null);
          navigateToDocument(id,{preview:false});
          if (excerpt) setSearchFocusRequest({id:++searchFocusSequenceRef.current, query:excerpt, exact:true});
        }}
        memory={draft=>{setReviewRequest(null); void openMemory({tab:"all",draft});}}
        reviewMemory={reviewMemoryId=>void openMemory({tab:"all",reviewMemoryId})}
        onSaved={async data=>{
          reviews.update(data);
          void createAutomaticBackup(project.id);
          if (data.document) {
            const doc = data.document;
            const assets = await projectApi.listImageAssets(project.id).catch(() => []);
            const [hydrated] = hydrateDocumentImageSources([doc],assetSources(assets));
            setDocuments(items=>items.map(d=>d.id===doc.id ? hydrated : d));
            setReferenceRevision(r=>r+1);
          }
        }}/>}
      {memoryRequest?.projectId === project.id && <MemoryCenter key={project.id} projectId={project.id} projectName={project.name}
        documents={documents} activeId={activeId} request={memoryRequest}
        onEvent={m=>{setReviewRequest(null);void openTimeline(m.event?{eventId:m.event.eventId}:{memory:m})}}
        onClose={() => setMemoryRequest(null)} onSaved={() => { if(memoryRequest.reviewMemoryId)setMemoryRequest(null); reviews.reload(); void createAutomaticBackup(project.id); }}
        onSource={(id, excerpt) => {
          setReviewRequest(null);
          setMemoryRequest(null);
          navigateToDocument(id, { preview: false });
          if (excerpt) setSearchFocusRequest({ id: ++searchFocusSequenceRef.current, query: excerpt });
        }}/>}
      {dialog === "project" && (
        <Dialog title="新建项目" onClose={() => setDialog(null)}>
          <input
            autoFocus
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="项目名称"
            onKeyDown={(event) => { if (event.key === "Enter") void createProject(); }}
          />
          <ProfileFields value={newProfile} change={setNewProfile}/>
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
        <Dialog title="重命名文档" onClose={() => setRenameDocumentId(null)}>
          <input
            autoFocus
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
            <button onClick={() => setRenameDocumentId(null)}>取消</button>
            <button className="primary-action" onClick={renameDocument}>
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
      {deleteDirectoryId && (() => {
        const directory = directories.find((item) => item.id === deleteDirectoryId);
        if (!directory) return null;
        const documentCount = documents.filter((document) => document.directoryId === directory.id).length;
        return <Dialog title="删除目录" onClose={() => setDeleteDirectoryId(null)}>
          <p className="delete-copy">确定删除“{directory.title}”吗？目录中的 {documentCount} 篇文档也会被一并永久删除，此操作无法撤销</p>
          {directory.kind==="setting"&&project&&<SettingUsage remove projectId={project.id} ids={documents.filter(d=>d.directoryId===directory.id).map(d=>d.id)}/>}
          <div className="delete-dialog-actions">
            <button onClick={() => setDeleteDirectoryId(null)}>取消</button>
            <button className="danger-action" onClick={() => void deleteDirectory()}>删除目录及文档</button>
          </div>
        </Dialog>;
      })()}
      {deleteDialogOpen && active && (
        <Dialog title="删除文档" onClose={() => setDeleteDialogOpen(false)}>
          <p className="delete-copy">
            确定删除“{active.title}”吗？此操作无法撤销。
          </p>
          {active.kind==="setting"&&project&&<SettingUsage remove projectId={project.id} ids={[active.id]}/>}
          <div className="delete-dialog-actions">
            <button onClick={() => setDeleteDialogOpen(false)}>取消</button>
            <button
              className="danger-action"
              onClick={() => void deleteActive()}
            >
              删除文档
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
