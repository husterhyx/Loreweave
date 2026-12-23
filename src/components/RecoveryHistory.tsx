import type { HistoryQuery, RecoveryPage } from "../lib/mcp-api";
import type { Project } from "../lib/project-api";

const actions: Record<string, string> = {
  create_project: "新建项目", rename_project: "重命名项目", delete_project: "删除项目",
  create_directory: "新建目录", rename_directory: "重命名目录", delete_directory: "删除目录",
  reorder_directories: "调整目录顺序", create_document: "新建文档", update_document: "更新文档资料",
  edit_document: "编辑文档", move_document: "移动文档", delete_document: "删除文档",
  reorder_documents: "调整文档顺序", update_document_icons: "批量修改图标",
  insert_reference: "插入引用", remove_reference: "移除引用", insert_flag: "插入伏笔",
  update_flag: "修改伏笔", remove_flag: "移除伏笔", manage_branches: "管理路线",
  propose_relations: "建议关系", propose_time_anchors: "建议时间节点", manage_timeline: "管理时间线",
  propose_events: "建议事件", submit_review: "提交审阅", propose_memory: "建议项目记忆",
  restore_operation: "恢复操作",
};
const states: Record<string, string> = {
  prepared: "已准备", committed: "已写入，待确认", completed: "已完成",
};

export default function RecoveryHistory({ projects, page, query, load, restore, busy }: {
  projects: Project[];
  page: RecoveryPage;
  query: HistoryQuery;
  load: (next: HistoryQuery) => void;
  restore: (id: string, copy: boolean) => void;
  busy: boolean;
}) {
  const { projectId, action } = query;
  const { items, offset, total, nextOffset, limit } = page;
  const names = new Map(projects.map(p => [p.id, p.name]));
  for (const record of items) {
    if (record.projectName && !names.has(record.projectId)) names.set(record.projectId, record.projectName);
  }
  const projectName = (id: string) => names.get(id) || (id ? `历史项目 · ${id.slice(0, 8)}` : "未命名项目");
  const projectOptions = new Set([...(page.projectIds ?? []), projectId]);
  const actionOptions = new Set([...(page.actions ?? []), action]);
  return <>
    <div className="mcp-history-filters">
      <select aria-label="按项目筛选" disabled={busy} value={projectId}
        onChange={e => load({ action, projectId: e.target.value, offset: 0 })}>
        <option value="">全部项目</option>
        {Array.from(projectOptions).filter(Boolean).map(id => <option key={id} value={id}>{projectName(id)}</option>)}
      </select>
      <select aria-label="按操作筛选" disabled={busy} value={action}
        onChange={e => load({ projectId, action: e.target.value, offset: 0 })}>
        <option value="">全部操作</option>
        {Array.from(actionOptions).filter(Boolean).map(a => <option key={a} value={a}>{actions[a] ?? a}</option>)}
      </select>
    </div>
    {items.length ? <>
      <div className="mcp-history-list" role="region" tabIndex={0} aria-label="恢复记录列表"
        key={JSON.stringify([projectId, action, offset])}>
        {items.map(record => (
          <div className="mcp-record" key={record.id}>
            <div>
              <b title={record.name}>{actions[record.name] ?? record.name}</b>
              <span title={record.projectId}>{projectName(record.projectId)}</span>
              <small>{new Date(record.createdAt * 1000).toLocaleString()} · {states[record.state] ?? record.state} · {record.documentCount} 篇 · {(record.bytes / 1024).toFixed(1)} KB</small>
            </div>
            <div className="mcp-actions">
              <button disabled={busy || record.state !== "completed"} onClick={() => restore(record.id, false)}>原位恢复</button>
              <button disabled={busy} onClick={() => restore(record.id, true)}>恢复副本</button>
            </div>
          </div>
        ))}
      </div>
      <div className="mcp-actions mcp-pager">
        <small aria-live="polite">共 {total} 条 · 第 {Math.floor(offset / limit) + 1} / {Math.ceil(total / limit)} 页</small>
        <button disabled={busy || !offset} onClick={() => load({ ...query, offset: Math.max(0, offset - limit) })}>上一页</button>
        <button disabled={busy || nextOffset == null} onClick={() => nextOffset != null && load({ ...query, offset: nextOffset })}>下一页</button>
      </div>
    </> : <div className="mcp-empty-state">{projectId || action ? "没有匹配的操作记录" :
      <>暂无 MCP 操作记录<small>AI 修改项目后，可在这里查看和恢复。</small></>}</div>}
  </>;
}
