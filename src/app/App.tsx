import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import RichEditor from "../components/RichEditor";
import { projectApi, type DocumentKind, type Project, type ProjectDocument } from "../lib/project-api";

const kinds: { value: DocumentKind; label: string }[] = [
  { value: "setting", label: "设定" }, { value: "body", label: "正文" }, { value: "note", label: "补充说明" }, { value: "flag", label: "Flag" },
];
const fonts = [{ value: "default", label: "默认字体" }, { value: "serif", label: "衬线" }, { value: "sans", label: "无衬线" }, { value: "songti", label: "宋体" }, { value: "yahei", label: "微软雅黑" }, { value: "heiti", label: "黑体" }, { value: "kaiti", label: "楷体" }, { value: "fangsong", label: "仿宋" }] as const;
type EditorFont = typeof fonts[number]["value"];
type EditorSpacing = "compact" | "standard" | "relaxed";
const kindLabel = (kind: DocumentKind) => kinds.find((item) => item.value === kind)?.label ?? kind;

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [documents, setDocuments] = useState<ProjectDocument[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [projectName, setProjectName] = useState("");
  const [documentName, setDocumentName] = useState("");
  const [documentKind, setDocumentKind] = useState<DocumentKind>("body");
  const [dialog, setDialog] = useState<"project" | "document" | null>(null);
  const [loading, setLoading] = useState(true);
  const [entering, setEntering] = useState(false);
  const [status, setStatus] = useState("正在加载…");
  const [collapsedKinds, setCollapsedKinds] = useState<Set<DocumentKind>>(() => new Set());
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [editorFont, setEditorFont] = useState<EditorFont>(() => (localStorage.getItem("loreweave.editor-font") as EditorFont) || "default");
  const [editorSpacing, setEditorSpacing] = useState<EditorSpacing>(() => (localStorage.getItem("loreweave.editor-spacing") as EditorSpacing) || "standard");
  const saveTimer = useRef<number | null>(null);
  const active = documents.find((document) => document.id === activeId) ?? null;
  const visible = useMemo(() => documents.filter((document) => document.title.includes(query) && (!preview || !["note", "flag"].includes(document.kind))), [documents, preview, query]);

  useEffect(() => { void loadProjects().finally(() => { setEntering(true); window.setTimeout(() => setLoading(false), 280); window.setTimeout(() => setEntering(false), 850); }); return () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); }; }, []);
  async function loadProjects() { try { const items = await projectApi.listProjects(); setProjects(items); if (items[0]) await selectProject(items[0]); else setStatus("创建一个项目，开始编织故事世界"); } catch (error) { setStatus(`无法读取本地项目：${String(error)}`); } }
  async function selectProject(next: Project) { if (saveTimer.current) window.clearTimeout(saveTimer.current); setProject(next); setStatus("正在读取文档…"); const items = await projectApi.listDocuments(next.id); setDocuments(items); setActiveId(items[0]?.id ?? null); setStatus(items.length ? "所有更改已保存" : "新建一篇文档开始写作"); }
  async function createProject() { if (!projectName.trim()) return; const created = await projectApi.createProject(projectName.trim()); setProjects((items) => [...items, created]); setProjectName(""); setDialog(null); await selectProject(created); }
  async function createDocument() { if (!project) return; const created = await projectApi.createDocument(project.id, documentName.trim() || "未命名文档", documentKind); setDocuments((items) => [...items, created]); setActiveId(created.id); setDocumentName(""); setDialog(null); setStatus("所有更改已保存"); }
  function scheduleSave(next: ProjectDocument) { if (!project) return; if (saveTimer.current) window.clearTimeout(saveTimer.current); setStatus("等待保存…"); const projectId = project.id; saveTimer.current = window.setTimeout(async () => { setStatus("正在保存…"); try { await projectApi.saveDocument(projectId, next); setStatus("所有更改已保存"); } catch (error) { setStatus(`保存失败：${String(error)}`); } }, 550); }
  function updateActive(patch: Partial<ProjectDocument>) { if (!active) return; const next = { ...active, ...patch }; setDocuments((items) => items.map((item) => item.id === next.id ? next : item)); scheduleSave(next); }
  function enterPreview() { if (active && ["note", "flag"].includes(active.kind)) setActiveId(documents.find((item) => item.kind === "body")?.id ?? null); setPreview(true); }
  function updateFont(font: EditorFont) { setEditorFont(font); localStorage.setItem("loreweave.editor-font", font); }
  function updateSpacing(spacing: EditorSpacing) { setEditorSpacing(spacing); localStorage.setItem("loreweave.editor-spacing", spacing); }

  if (loading) return <main className={`startup-screen ${entering ? "is-leaving" : ""}`}><div className="startup-content"><i className="startup-mark">L</i><b>Loreweave</b><span className="startup-spinner" /><p>正在载入你的故事世界…</p></div></main>;
  if (!project) return <main className="empty-state"><div><p className="eyebrow">LOREWEAVE</p><h1>开始你的故事世界</h1><p>{status}</p><button className="primary-action" onClick={() => setDialog("project")}>＋ 创建项目</button></div>{dialog === "project" && <Dialog title="创建项目" onClose={() => setDialog(null)}><input autoFocus value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="项目名称" /><button className="primary-action" onClick={() => void createProject()}>创建项目</button></Dialog>}</main>;

  return <main className={`workbench ${inspectorOpen ? "" : "inspector-collapsed"} ${entering ? "is-entering" : ""}`}>
    <button className="inspector-toggle" title={inspectorOpen ? "收起信息栏" : "显示信息栏"} onClick={() => setInspectorOpen((open) => !open)}>▤</button>
    <aside className="sidebar"><header className="brand"><i>L</i><div><b>Loreweave</b><small>故事工作台</small></div></header><select className="project-select" value={project.id} onChange={(event) => { const next = projects.find((item) => item.id === event.target.value); if (next) void selectProject(next); }}>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><div className="create"><button onClick={() => setDialog("document")}>＋　新建文档</button></div><label className="search">⌕　<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索文档" /></label><nav>{kinds.filter((kind) => !preview || !["note", "flag"].includes(kind.value)).map((kind) => { const entries = visible.filter((item) => item.kind === kind.value); const collapsed = collapsedKinds.has(kind.value); return <section key={kind.value}><button className="section-heading" onClick={() => setCollapsedKinds((current) => { const next = new Set(current); next.has(kind.value) ? next.delete(kind.value) : next.add(kind.value); return next; })}><span>{collapsed ? "›" : "⌄"}　{kind.label}</span><small>{entries.length}</small></button>{!collapsed && entries.map((item) => <button key={item.id} className={item.id === activeId ? "active" : ""} onClick={() => setActiveId(item.id)}>▤　{item.title}</button>)}</section>; })}</nav><footer><small>{status}</small></footer></aside>
    <section className="editor"><header className="topbar"><p>{project.name}　/　{active ? kindLabel(active.kind) : "文档"}</p><div><small className={status === "所有更改已保存" ? "save-state is-saved" : "save-state"}>{status}</small><div className="preferences"><button className={preferencesOpen ? "preferences-button active" : "preferences-button"} title="全局版式偏好" onClick={() => setPreferencesOpen((open) => !open)}>Aa</button>{preferencesOpen && <div className="preferences-popover"><b>全局版式</b><label>字体</label><div className="font-options">{fonts.map((font) => <button key={font.value} className={editorFont === font.value ? "active" : ""} onClick={() => updateFont(font.value)}>{font.label}</button>)}</div><label>行距与段距</label><div className="spacing-options">{(["compact", "standard", "relaxed"] as EditorSpacing[]).map((spacing, index) => <button key={spacing} className={editorSpacing === spacing ? "active" : ""} onClick={() => updateSpacing(spacing)}>{["紧", "中", "松"][index]}</button>)}</div></div>}</div><span><button className={!preview ? "selected" : ""} onClick={() => setPreview(false)}>✎ 编辑</button><button className={preview ? "selected" : ""} onClick={enterPreview}>◉ 预览</button></span></div></header>{active ? <div className="page-wrap"><article><div className="tag">{kindLabel(active.kind)}</div><input className="document-title" value={active.title} onChange={(event) => updateActive({ title: event.target.value })} disabled={preview} /><p className="meta">◷　{active.updatedAt || "刚刚"}</p><RichEditor documentId={active.id} content={active.content} preview={preview} spacing={editorSpacing} font={editorFont} onChange={(content) => updateActive({ content })} /></article></div> : <div className="empty-document">还没有文档。点击“新建文档”开始创作。</div>}</section>
    {inspectorOpen && <aside className="inspector"><header><div><b>文档信息</b><small>概览与关联</small></div></header>{active ? <><div className="summary"><p>文档类型 <b>{kindLabel(active.kind)}</b></p><p>字数 <b>{active.content.length}</b></p><p>最后修改 <b>{active.updatedAt || "刚刚"}</b></p></div><section><h2>⌁　反向链接</h2><p className="empty-copy">保存设定关联后将在这里显示。</p></section><section><h2>⚑　相关 Flag</h2><p className="empty-copy">Flag 引用与回收状态将在后续加入。</p></section></> : <p className="empty-copy">选择一篇文档查看信息。</p>}</aside>}
    {dialog === "document" && <Dialog title="新建文档" onClose={() => setDialog(null)}><input autoFocus value={documentName} onChange={(event) => setDocumentName(event.target.value)} placeholder="文档标题" /><select value={documentKind} onChange={(event) => setDocumentKind(event.target.value as DocumentKind)}>{kinds.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select><button className="primary-action" onClick={() => void createDocument()}>创建文档</button></Dialog>}
  </main>;
}
function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) { return <div className="overlay" onMouseDown={onClose}><section className="settings create-dialog" onMouseDown={(event) => event.stopPropagation()}><header><b>{title}</b><button onClick={onClose}>×</button></header>{children}</section></div>; }
