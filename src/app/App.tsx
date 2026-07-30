import { useEffect, useMemo, useState } from "react";
import { projectApi, type DocumentKind, type Project, type ProjectDocument } from "../lib/project-api";

const kinds: { value: DocumentKind; label: string }[] = [
  { value: "setting", label: "设定" }, { value: "body", label: "正文" },
  { value: "note", label: "补充说明" }, { value: "flag", label: "Flag" },
];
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
  const [status, setStatus] = useState("正在加载…");

  const active = documents.find((document) => document.id === activeId) ?? null;
  const visible = useMemo(() => documents.filter((document) => document.title.includes(query) && (!preview || !["note", "flag"].includes(document.kind))), [documents, preview, query]);

  useEffect(() => { void loadProjects().finally(() => setLoading(false)); }, []);

  async function loadProjects() {
    try {
      const items = await projectApi.listProjects();
      setProjects(items);
      if (items[0]) await selectProject(items[0]); else setStatus("创建一个项目，开始编织故事世界");
    } catch (error) { setStatus(`无法读取本地项目：${String(error)}`); }
  }
  async function selectProject(next: Project) {
    setProject(next); setStatus("正在读取文档…");
    const items = await projectApi.listDocuments(next.id);
    setDocuments(items); setActiveId(items[0]?.id ?? null); setStatus(items.length ? "所有更改已保存" : "新建一篇文档开始写作");
  }
  async function createProject() {
    if (!projectName.trim()) return;
    const created = await projectApi.createProject(projectName);
    setProjects((items) => [...items, created]); setProjectName(""); setDialog(null); await selectProject(created);
  }
  async function createDocument() {
    if (!project) return;
    const created = await projectApi.createDocument(project.id, documentName.trim() || "未命名文档", documentKind);
    setDocuments((items) => [...items, created]); setActiveId(created.id); setDocumentName(""); setDialog(null); setStatus("所有更改已保存");
  }
  async function saveDocument(next: ProjectDocument) {
    if (!project) return;
    setStatus("正在保存…");
    try { await projectApi.saveDocument(project.id, next); setStatus("所有更改已保存"); }
    catch (error) { setStatus(`保存失败：${String(error)}`); }
  }
  function updateActive(patch: Partial<ProjectDocument>) {
    if (!active) return;
    const next = { ...active, ...patch };
    setDocuments((items) => items.map((item) => item.id === next.id ? next : item));
    void saveDocument(next);
  }
  function enterPreview() {
    if (active && ["note", "flag"].includes(active.kind)) setActiveId(documents.find((item) => item.kind === "body")?.id ?? null);
    setPreview(true);
  }

  if (loading) return <main className="startup-screen">正在打开 Loreweave…</main>;
  if (!project) return <main className="empty-state"><div><p className="eyebrow">LOREWEAVE</p><h1>开始你的故事世界</h1><p>{status}</p><button className="primary-action" onClick={() => setDialog("project")}>＋ 创建项目</button></div>{dialog === "project" && <Dialog title="创建项目" onClose={() => setDialog(null)}><input autoFocus value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="项目名称" /><button className="primary-action" onClick={() => void createProject()}>创建项目</button></Dialog>}</main>;

  return <main className={`workbench ${inspectorOpen ? "" : "inspector-collapsed"}`}>
    <button className="inspector-toggle" title={inspectorOpen ? "收起信息栏" : "显示信息栏"} onClick={() => setInspectorOpen((open) => !open)}>▤</button>
    <aside className="sidebar"><header className="brand"><i>L</i><div><b>Loreweave</b><small>故事工作台</small></div></header><select className="project-select" value={project.id} onChange={(event) => { const next = projects.find((item) => item.id === event.target.value); if (next) void selectProject(next); }}>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><div className="create"><button onClick={() => setDialog("document")}>＋　新建文档</button></div><label className="search">⌕　<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索文档" /></label><nav>{kinds.filter((kind) => !preview || !["note", "flag"].includes(kind.value)).map((kind) => <section key={kind.value}><h3>⌄　{kind.label}<small>{visible.filter((item) => item.kind === kind.value).length}</small></h3>{visible.filter((item) => item.kind === kind.value).map((item) => <button key={item.id} className={item.id === activeId ? "active" : ""} onClick={() => setActiveId(item.id)}>▤　{item.title}</button>)}</section>)}</nav><footer><small>{status}</small></footer></aside>
    <section className="editor"><header className="topbar"><p>{project.name}　/　{active ? kindLabel(active.kind) : "文档"}</p><div><small>{status}</small><span><button className={!preview ? "selected" : ""} onClick={() => setPreview(false)}>✎ 编辑</button><button className={preview ? "selected" : ""} onClick={enterPreview}>◉ 预览</button></span></div></header>{active ? <div className="page-wrap"><article><div className="tag">{kindLabel(active.kind)}</div><input className="document-title" value={active.title} onChange={(event) => updateActive({ title: event.target.value })} disabled={preview} /><p className="meta">◷　{active.updatedAt || "刚刚"}</p>{!preview && <div className="toolbar"><b>B</b>　<em>I</em>　<s>S</s>　│　H1　H2　●　•••</div>}<div className="prose" contentEditable={!preview} suppressContentEditableWarning onBlur={(event) => updateActive({ content: event.currentTarget.textContent ?? "" })}>{active.content || "开始书写你的故事…"}</div></article></div> : <div className="empty-document">还没有文档。点击“新建文档”开始创作。</div>}</section>
    {inspectorOpen && <aside className="inspector"><header><div><b>文档信息</b><small>概览与关联</small></div></header>{active ? <><div className="summary"><p>文档类型 <b>{kindLabel(active.kind)}</b></p><p>字数 <b>{active.content.length}</b></p><p>最后修改 <b>{active.updatedAt || "刚刚"}</b></p></div><section><h2>⌁　反向链接</h2><p className="empty-copy">保存设定关联后将在这里显示。</p></section><section><h2>⚑　相关 Flag</h2><p className="empty-copy">Flag 引用与回收状态将在后续加入。</p></section></> : <p className="empty-copy">选择一篇文档查看信息。</p>}</aside>}
    {dialog === "document" && <Dialog title="新建文档" onClose={() => setDialog(null)}><input autoFocus value={documentName} onChange={(event) => setDocumentName(event.target.value)} placeholder="文档标题" /><select value={documentKind} onChange={(event) => setDocumentKind(event.target.value as DocumentKind)}>{kinds.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select><button className="primary-action" onClick={() => void createDocument()}>创建文档</button></Dialog>}
  </main>;
}

function Dialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) { return <div className="overlay" onMouseDown={onClose}><section className="settings create-dialog" onMouseDown={(event) => event.stopPropagation()}><header><b>{title}</b><button onClick={onClose}>×</button></header>{children}</section></div>; }
