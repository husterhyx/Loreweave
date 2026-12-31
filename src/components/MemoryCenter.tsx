import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, BookMarked, Check, FileText, History, Inbox, Plus, RefreshCw, Search, Settings2, X } from "lucide-react";
import { autoAcceptKinds, kinds, libraryApi, projectTypes, statuses, validProfile, type Kind, type Library, type LibraryAction, type Memory, type Profile } from "../lib/memory";
import { plainText } from "../lib/reviews";
import type { ProjectDocument } from "../lib/project-api";
import SearchSelect, { documentChoice } from "./SearchSelect";
import "../styles/memory.css";

export function ProfileFields({ value, change }: { value: Profile; change: (v: Profile) => void }) {
  return <div className="profile-fields">
    <label>项目类型<select value={value.projectType} onChange={e => change({ ...value, projectType: e.target.value as Profile["projectType"] })}>
      {Object.entries(projectTypes).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {value.projectType === "custom" && <label>类型名称<input required maxLength={32} value={value.customName} placeholder="例如广播剧" onChange={e => change({ ...value, customName: e.target.value })} /></label>}
    <label>创作说明（可选）<textarea maxLength={500} rows={3} placeholder="例如通过对白与音效交代动作" value={value.brief} onChange={e => change({ ...value, brief: e.target.value })} /></label>
    <small>创作说明可写长期约定，例如「结尾由我写，只提建议」。AI 读取后需自行遵守，原文不会锁定。</small>
  </div>;
}

export type LibraryTab = "all" | "current" | "pending" | "history" | "batch" | "profile";
export type LibraryRequest = { tab: LibraryTab; selection?: string; draft?: string; reviewMemoryId?: string };
type Props = {
  projectId: string; projectName: string; documents: ProjectDocument[]; activeId: string | null;
  request: LibraryRequest; onClose: () => void; onSaved: (entries: Memory[], savedProfile?: Profile) => void;
  onAlreadyReviewed?: (entries: Memory[]) => void;
  onEvent?: (m:Memory)=>void;
  onSource: (id: string, excerpt?: string) => void;
};
const tabs = [
  ["all","全部记忆",BookMarked],["current","当前文档",FileText],["pending","待确认",Inbox],
  ["history","历史记录",History],["batch","批量摘要",FileText],["profile","项目设置",Settings2],
] as const;
const stale = (m: Memory) => m.sourceState === "stale" || m.sourceState === "missing";

export default function MemoryCenter({ projectId, projectName, documents, activeId, request, onClose, onSaved, onAlreadyReviewed, onSource, onEvent }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const focusId = request.reviewMemoryId;
  const [library, setLibrary] = useState<Library>();
  const [profile, setProfile] = useState<Profile>();
  const [tab, setTab] = useState(request.tab);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Memory | "new" | null>(request.selection || request.draft ? "new" : null);
  const [text, setText] = useState(request.draft ?? request.selection ?? "");
  const [quote, setQuote] = useState(Array.from(request.selection ?? "").slice(0,240).join(""));
  const [kind, setKind] = useState<Kind>("decision");
  const [tags, setTags] = useState("");
  const [source, setSource] = useState(request.selection ? activeId ?? "" : "");
  const baseline = useRef(documents);
  const [pendingDelete, setPendingDelete] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const entries = library?.entries ?? [];
  const findDoc = (id: string | null) => documents.find(d => d.id === id);
  const pending = entries.filter(m => m.status === "candidate").length;
  const visible = entries.filter(m => {
    if (focusId) return m.id === focusId && m.status === "confirmed" && stale(m);
    if (tab === "pending") return m.status === "candidate";
    if (tab === "history") return ["archived","superseded"].includes(m.status);
    return m.status === "confirmed" && (tab !== "current" || m.documentId === activeId);
  }).filter(m => (!filter || m.kind === filter) && [m.event?.title??"",m.text, ...m.tags, findDoc(m.documentId)?.title ?? ""]
    .some(s => s.toLowerCase().includes(query.trim().toLowerCase()))).sort((a,b) => b.updatedAt - a.updatedAt);

  useLayoutEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let disposed = false;
    void libraryApi.load(projectId).then(data => {
      if (disposed) return;
      setLibrary(data); setProfile(data.profile);
      if (focusId) {
        const m = data.entries.find(entry => entry.id === focusId && entry.status === "confirmed");
        if (!m || !stale(m)) {
          if (onAlreadyReviewed) onAlreadyReviewed(data.entries);
          else setNotice("这条记忆已更新，无需复核。");
        }
        else if (!m.event) edit(m);
      }
    }, e => { if (!disposed) setError(String(e)); });
    function changed(event: Event) {
      if ((event as CustomEvent<string>).detail === projectId) setNotice("AI 已提交新资料，请点击右上角刷新。");
    }
    window.addEventListener("loreweave-memory-changed", changed);
    return () => { disposed = true; window.removeEventListener("loreweave-memory-changed", changed); };
  }, [projectId, focusId]);

  function switchTab(next: LibraryTab) {
    setEditing(null); setPendingDelete(undefined); setTab(next); setQuery(""); setFilter("");
    setError(""); setNotice("");
    panel.current?.scrollTo?.(0, 0);
  }
  async function update(action?: LibraryAction) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const data = action ? await libraryApi.save(projectId, library!.revision, action) : await libraryApi.load(projectId);
      setLibrary(data); setProfile(data.profile);
      if (action) {
        setEditing(null); setPendingDelete(undefined);
        if (action.type === "add") switchTab(tab === "current" && source === activeId ? "current" : "all");
        setNotice("已保存到本机"); onSaved(data.entries, action.type === "profile" ? data.profile : undefined);
      } else {
        baseline.current = documents;
        setNotice("已重新读取项目资料");
      }
    } catch (e) { setError(String(e)); panel.current?.scrollTo?.(0, 0); }
    finally { setBusy(false); }
  }
  function edit(m?: Memory, suggested: Kind = "decision") {
    baseline.current = documents;
    setEditing(m ?? "new"); setText(m?.text ?? ""); setTags(m?.tags.join("，") ?? "");
    setKind(m?.kind ?? suggested);
    setSource(m ? m.documentId ?? "" : tab === "current" ? activeId ?? "" : "");
    const doc = m && findDoc(m.documentId);
    const keepQuote = focusId && doc && m?.excerpt && plainText(doc.content).includes(m.excerpt);
    setQuote(m && (!stale(m) || keepQuote) ? m.excerpt ?? "" : "");
    setError(""); setNotice(""); setPendingDelete(undefined);
    panel.current?.scrollTo?.(0, 0);
  }
  const original = editing && editing !== "new" ? editing : null;
  const parent = original?.status === "confirmed" && (kind !== "summary" || original.documentId === source) ? original :
    kind === "summary" ? entries.find(m => m.kind === "summary" && m.status === "confirmed" && m.documentId === source) :
    original?.status === "candidate" ? entries.find(m => m.id === original.replaces && m.status === "confirmed") : undefined;
  const requiresSource = kind === "summary" || kind === "event";
  function saveDraft() {
    const doc = baseline.current.find(d => d.id === source);
    if (source && !doc?.revision) { setError("来源已失效，请更换来源或重新打开。"); return; }
    void update({ type: "add", candidateId: original?.status === "candidate" ? original.id : undefined, draft: {
      kind, text, tags: [...new Set(tags.split(/[,，]/).map(t => t.trim()).filter(Boolean))],
      documentId: source || null, sourceRevision: doc?.revision, excerpt: quote || null,
      replaces: parent?.id, replacesRevision: parent?.revision,
    } });
  }
  const missingSummary = !!focusId && original?.kind === "summary" && !findDoc(original.documentId);
  const profileName = library && (library.profile.customName || projectTypes[library.profile.projectType]);
  return <dialog ref={modal} aria-label={focusId ? "复核记忆" : "项目记忆"} className="memory-center" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header><BookMarked size={19}/><strong>{focusId ? "复核记忆" : "项目记忆"}</strong><span title={projectName}>{projectName} · {profileName}</span>
      {focusId ? <button disabled={busy} onClick={onClose}>返回本地检查</button> : <button title="刷新资料" disabled={busy} onClick={() => void update()}><RefreshCw size={15}/></button>}
      <button title="关闭" disabled={busy} onClick={onClose}><X size={18}/></button>
    </header>
    <div className="memory-body" style={focusId ? {gridTemplateColumns:"minmax(0,1fr)"} : undefined}>
      {!focusId && <nav>{tabs.map(([id,label,Icon]) => <button key={id} disabled={busy || (id === "current" && !activeId)} aria-pressed={id === tab} onClick={() => switchTab(id)}>
        <Icon size={15}/>{label}{id === "pending" && pending > 0 && <b>{pending}</b>}
      </button>)}<small>仅保存在本机<br/>包含在项目备份中</small></nav>}
      <div className="memory-main" ref={panel}>
        {error && <p className="memory-alert" role="alert">{error}</p>}
        {notice && <small role="status">{notice}</small>}
        {!library && !error && <p>正在读取本地资料…</p>}
        {library && profile && (tab === "profile" ? <>
          <h3>项目类型与创作说明</h3>
          <ProfileFields value={profile} change={setProfile}/>
          <h3>自动接受外部 AI 提交的资料</h3>
          <small>仅适用于完整读写权限。读写建议提交的资料始终待确认。此处的关键事件只影响记忆。时间线事件需在「时间线 → 管理」单独设置。</small>
          <div className="memory-options">{autoAcceptKinds.map(k => <label key={k}>
            <input type="checkbox" checked={profile.autoAccept.includes(k)} onChange={e => setProfile({ ...profile, autoAccept: e.target.checked ? [...profile.autoAccept,k] : profile.autoAccept.filter(t => t !== k) })}/>{kinds[k]}
          </label>)}</div>
          <button className="memory-primary" disabled={busy || !validProfile(profile)} onClick={() => void update({ type:"profile", profile })}>保存项目设置</button>
        </> : tab === "batch" ? <SummaryBatch projectId={projectId} documents={documents} entries={entries}/> : editing ? <>
          <h3>{original ? "复核并保存新版本" : "新建记忆"}</h3>
          {original && stale(original) && <p className="memory-alert">原文已变化或删除，请核对来源后再保存。{original.excerpt && "原摘录为“" + original.excerpt + "”"}</p>}
          {missingSummary && <p>这篇文档已删除，摘要可以归档。归档后仍可在项目记忆的历史记录中查看。</p>}
          {focusId && findDoc(source) && <details className="review-memory-source">
            <summary>对照当前原文 · {findDoc(source)?.title}</summary>
            <blockquote>{plainText(findDoc(source)!.content)}</blockquote>
          </details>}
          <div className="memory-inputs">
            <label>类型<select value={kind} disabled={!!original} onChange={e => setKind(e.target.value as Kind)}>
              {Object.entries(kinds).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
            <label>来源<SearchSelect label="来源" value={source}
              disabled={missingSummary || (original?.status === "confirmed" && kind === "summary" && !!findDoc(source))}
              empty={requiresSource ? "请选择来源文档" : "项目通用"} missing="原文已删除"
              options={documents.map(documentChoice)} change={id => { setSource(id); setQuote(""); }} />
            </label>
          </div>
          {quote && <blockquote>{quote}<button onClick={() => setQuote("")}>移除摘录</button></blockquote>}
          {parent && <details><summary>将替代当前版本，旧内容保留在历史记录中</summary><p>{parent.text}</p></details>}
          {Array.from(text).length > 1200 && <p className="memory-alert">所选内容超过 1200 字，请先精简后再保存。</p>}
          <label>内容<textarea autoFocus rows={6} value={text} placeholder="记录创作结论、原因或尚待解决的问题" onChange={e => setText(e.target.value)}/></label>
          <label>主题标签<input placeholder="用逗号分隔，例如员工，结局" value={tags} onChange={e => setTags(e.target.value)}/></label>
          <div className="memory-actions">
            {focusId && original && <button disabled={busy} onClick={()=>void update({type:"archive",id:original.id})}>归档这条记忆</button>}
            <button disabled={busy} onClick={() => {if(focusId) onClose(); else {setEditing(null); setError("");}}}>取消</button>
            <button disabled={busy || !text.trim() || Array.from(text).length > 1200 || (requiresSource && !findDoc(source))} className="memory-primary" onClick={saveDraft}>保存并确认</button></div>
        </> : <>
          {!focusId && <div className="memory-tools">
            <label><Search size={15}/><input type="search" placeholder="搜索内容、标签或文档" value={query} onChange={e => setQuery(e.target.value)}/></label>
            <select aria-label="筛选记忆类型" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="">所有类型</option>{Object.entries(kinds).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button disabled={busy} className="memory-primary" onClick={() => edit()}><Plus size={15}/>新建记忆</button>
          </div>}
          {tab === "current" && <div className="memory-actions"><strong>{findDoc(activeId)?.title}</strong>
            <button onClick={() => edit(undefined, "summary")}>写摘要</button><button onClick={() => edit(undefined,"event")}>记事件</button></div>}
          {tab === "pending" && <small>确认后才会用于写作上下文。确认待解决问题会将它保留为问题。</small>}
          {!focusId && !visible.length && <div className="memory-empty"><BookMarked size={28}/><b>{query || filter ? "没有匹配的记忆" : tab === "pending" ? "暂无待确认资料" : tab === "history" ? "暂无历史版本" : "这里还没有记忆"}</b>
            {(tab === "all" || tab === "current") && <small>可以新建记忆，也可以在编辑器中选中文字后添加。</small>}</div>}
          {focusId && visible[0]?.event && <p>这条记忆已关联时间线。核对后可以保留关联并确认来源，事件内容不会改变。若不再需要这条记忆，可以将它归档。</p>}
          {visible.map(m => {
            const doc = findDoc(m.documentId);
            const prior = entries.find(p => p.id === m.replaces);
            return <div key={m.id} className="memory-record">
              <div className="memory-meta"><b>{kinds[m.kind]}</b>{m.status !== "confirmed" && <span>{statuses[m.status]}</span>}
                <span>{m.author === "mcp" ? "外部 AI" : "作者"} · {new Date(m.updatedAt).toLocaleDateString()}</span>
                {stale(m) && <strong>{m.sourceState === "missing" ? "来源已删除" : "原文已变化"} · 待复核</strong>}
              </div>
              {focusId && m.event && <>
                <p>{m.text}</p>
                {doc && <details className="review-memory-source" open><summary>对照当前原文 · {doc.title}</summary><blockquote>{plainText(doc.content)}</blockquote></details>}
                {doc && m.excerpt && !plainText(doc.content).includes(m.excerpt) && <p className="memory-alert">当前原文已不包含原摘录，无法直接确认来源。</p>}
              </>}
              {m.event ? <><p>{m.event.title} {m.event.start&&" · "+m.event.start}</p>{!focusId && <details><summary>查看原始记忆</summary><p>{m.text}</p></details>}</>:<p>{m.text}</p>}
              {!!m.tags.length && <small>{m.tags.map(t => "#" + t).join("  ")}</small>}
              {m.excerpt && <blockquote>{m.excerpt}</blockquote>}
              {prior && <details><summary>查看{m.status === "candidate" ? "拟替代的内容" : "上一版"}</summary><p>{prior.text}</p></details>}
              <div className="memory-actions">
                {focusId && m.event && doc?.revision && (!m.excerpt || plainText(doc.content).includes(m.excerpt)) &&
                  <button className="memory-primary" disabled={busy} onClick={()=>void update({type:"confirmSource",id:m.id,sourceRevision:doc.revision!})}>确认来源仍适用</button>}
                {onEvent&&m.kind==="event"&&m.status==="confirmed"&&<button disabled={busy} onClick={()=>onEvent(m)}>{m.event?"查看时间线":"转为或关联事件"}</button>}
                {doc && <button className="memory-source" title={doc.title} onClick={() => onSource(doc.id, stale(m) ? undefined : m.excerpt ?? undefined)}>{doc.title}<ArrowUpRight size={13}/></button>}
                {pendingDelete === m.id ? <><span>确定永久删除？</span><button onClick={() => setPendingDelete(undefined)}>取消</button>
                  <button disabled={busy} className="memory-alert" onClick={() => void update({ type:"delete",id:m.id })}>确定删除</button></> : <>
                  {m.status === "candidate" && <button disabled={busy || stale(m)} className="memory-primary" onClick={() => void update({ type:"accept",id:m.id })}><Check size={14}/>确认</button>}
                  {!m.event&&<button disabled={busy} onClick={() => edit(m)}>{tab === "history" ? "另存为新记忆" : "编辑"}</button>}
                  {tab !== "history" && <button disabled={busy} onClick={() => void update({ type:"archive",id:m.id })}>{m.status === "candidate" ? "拒绝" : "归档"}</button>}
                  <button disabled={busy} onClick={() => setPendingDelete(m.id)}>删除</button>
                </>}
              </div>
            </div>;
          })}
        </>)}
      </div>
    </div>
  </dialog>;
}

function SummaryBatch({ projectId, documents, entries }: Pick<Props, "projectId" | "documents"> & { entries: Memory[] }) {
  const [ids, setIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const summaries = new Map(entries.filter(m => m.kind === "summary" && m.status === "confirmed").map(m => [m.documentId, m]));
  const matches = documents.filter(d => d.title.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = documents.filter(d => ids.includes(d.id));
  const prompt = [
    "请通过 Loreweave MCP 整理以下文档的短摘要，每篇 100 字以内。不要改正文。",
    "用 read_documents 读取，按需补齐分页。用 propose_memory 批量提交 summary，带 documentId 和读取时的 sourceRevision。已有摘要请带上替代信息。版本冲突时先停止。",
    JSON.stringify({ projectId, documents: selected.map(d => {
      const old = summaries.get(d.id);
      return { documentId:d.id, replaces:old?.id, replacesRevision:old?.revision };
    }) }),
  ].join("\n");
  return <>
    <h3>批量整理文档摘要</h3>
    <small>选择最多 10 篇，复制请求交给已连接 MCP 的外部 AI。只复制操作说明、项目和文档标识及替代版本，不会自动发送正文。</small>
    <div className="memory-tools batch-tools">
      <input type="search" placeholder="搜索文档标题" value={query} onChange={e => setQuery(e.target.value)}/>
      <button disabled={!selected.length} className="memory-primary" onClick={async () => {
        try { await navigator.clipboard.writeText(prompt); setMessage("请求已复制，可粘贴给外部 AI"); }
        catch { setMessage("复制失败，请展开预览并手动复制。"); }
      }}>复制请求（{selected.length}/10）</button>
    </div>
    {message && <small role="status">{message}</small>}
    {!!selected.length && <details><summary>预览请求</summary><p>{prompt}</p></details>}
    {!matches.length && <small>暂无匹配文档</small>}
    {matches.map(d => {
      const summary = summaries.get(d.id);
      return <label className="memory-batch-row" key={d.id}>
        <input type="checkbox" disabled={!ids.includes(d.id) && selected.length >= 10} checked={ids.includes(d.id)}
          onChange={e => { setMessage(""); setIds(e.target.checked ? [...ids,d.id] : ids.filter(i => i !== d.id)); }}/>
        {d.title}<small>{!summary ? "无摘要" : stale(summary) ? "待更新" : "已更新"}</small>
      </label>;
    })}
  </>;
}
