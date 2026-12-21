import { useEffect, useState } from "react";
import { mcpApi, type McpStatus, type RecoveryRecord } from "../lib/mcp-api";
import type { Project } from "../lib/project-api";

export default function McpSettings({ projects, beforeRestore, onChanged, onRestoreDraft }: { projects: Project[]; beforeRestore: () => Promise<void>; onChanged: () => Promise<void>; onRestoreDraft?: () => void }) {
  const [state, setState] = useState<McpStatus | null>(null);
  const [records, setRecords] = useState<RecoveryRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const settingsBusy = busy || switching;
  const [message, setMessage] = useState("");
  const [config, setConfig] = useState("");
  const [token, setToken] = useState("");
  async function reload() { const [status, history] = await Promise.all([mcpApi.status(), mcpApi.history()]); setState(status); setRecords(history.items); }
  useEffect(() => { void reload().catch(e => setMessage(String(e))); }, []);
  async function run(action: () => Promise<unknown>, success = "已完成", refresh = true) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      if (refresh) await reload();
      setMessage(success);
    } catch (e) { setMessage(String(e)); }
    finally { setBusy(false); }
  }
  async function copy(format: "codex" | "json") { await run(async () => { const text = await mcpApi.config(format); setConfig(text); await navigator.clipboard.writeText(text); }, format === "codex" ? "已复制 Codex TOML 配置" : "已复制 MCP JSON 配置", false); }
  if (!state) return <div className="settings-info-card">{message || "正在读取 MCP 设置…"}</div>;
  const settings = state.settings;
  async function switchService(enabled: boolean) {
    if (settingsBusy) return;
    setSwitching(true);
    setMessage("");
    try {
      // configure returns the new status. Switching does not change the connection credentials or history.
      setState(await mcpApi.configure({ ...settings, enabled }));
    } catch (e) { setMessage(String(e)); }
    finally { setSwitching(false); }
  }
  return <div className="mcp-settings settings-surface">
    <div className="settings-panel-heading"><b>MCP · 连接 AI</b><p>只读权限包含时间线、项目记忆、审阅讨论与历史。仅完整读写允许直接修改正文。Loreweave 打开时服务可用。</p></div>
    <div className="mcp-service-card"><div className="mcp-section-title"><b>本机服务</b><span className={`mcp-status-badge ${state.running ? "is-running" : ""}`}>{state.running ? "运行中" : "已停止"}</span></div>
    {state.tools && <details className="mcp-tool-list">
      <summary>Loreweave {state.serverVersion} · 本机已注册 {state.tools.length} 个工具</summary>
      <p>{state.running ? "若客户端显示的数量不同，请核对连接地址，重新连接后再查询工具列表。" : "服务已停止。启用后，客户端才能调用这些工具。"}</p>
      <ul>{state.tools.map(name => <li key={name}><code>{name}</code></li>)}</ul>
    </details>}
    <label className="settings-row"><span><b>启用 MCP 服务</b><small>{state.url}</small></span><input className="mcp-switch" type="checkbox" disabled={settingsBusy} checked={settings.enabled} onChange={e => void switchService(e.target.checked)} /></label>
    <div className="settings-row mcp-port-row" inert={switching}><label htmlFor="mcp-port"><b>本机端口</b><small>更改端口后需要重新复制配置</small></label><div className="mcp-port-controls"><input id="mcp-port" disabled={busy} aria-label="MCP 端口" type="number" min={1024} max={65535} value={settings.port} onChange={e => setState({ ...state, settings: { ...settings, port: Number(e.target.value) } })} /><button disabled={busy} onClick={() => void run(() => mcpApi.configure(settings))}>应用端口</button></div></div>
    </div>
    {state.error && <p className="mcp-message is-error" role="alert">{state.error}</p>}
    <section className="settings-info-card mcp-section"><b>复制连接配置</b><small>Codex：粘贴到 config.toml。JSON：适用于支持 Streamable HTTP 和 headers 的客户端；不同客户端的导入格式可能不同。仅支持本机连接。</small>
      <div className="mcp-actions"><button className="mcp-primary-button" disabled={busy} onClick={() => void copy("codex")}>复制 Codex 配置</button><button disabled={busy} onClick={() => void copy("json")}>复制 MCP JSON 配置</button></div>
      <small>配置含当前 Token，请仅粘贴到可信客户端。若剪贴板不可用，可以选中下方配置手动复制。</small>
      {config && <textarea aria-label="MCP 连接配置" readOnly value={config} rows={8} spellCheck={false} />}
      <div className="mcp-actions mcp-token-actions"><button disabled={busy} onClick={() => void run(async () => setToken(token ? "" : await mcpApi.config("token")), "", false)}>{token ? "隐藏 Token" : "显示 Token"}</button><button className="mcp-caution-button" disabled={busy} onClick={() => void run(async () => { await mcpApi.resetToken(); setToken(""); setConfig(""); }, "Token 已重置，请重新复制配置", false)}>重置 Token</button></div>
      {token && <input aria-label="MCP Token" readOnly value={token} />}
    </section>
    <section className="settings-info-card mcp-section" inert={switching}><b>项目权限</b><small>读写建议可提交审阅意见、回复、候选事件、正文时间节点建议和待确认记忆。完整读写允许直接保存或删除，保留本地恢复记录。</small>
      {!projects.length && <div className="mcp-empty-state">暂无项目，创建项目后可在此设置访问权限。</div>}
      {projects.map(project => <label className="settings-row" key={project.id}><span className="mcp-project-name" title={project.name}>{project.name}</span><select aria-label={`${project.name} MCP 权限`} disabled={busy} value={settings.projects[project.id] ?? "none"} onChange={e => { const permissions = { ...settings.projects }; if (e.target.value === "none") delete permissions[project.id]; else permissions[project.id] = e.target.value as "read" | "suggest" | "write"; void run(() => mcpApi.configure({ ...settings, projects: permissions })); }}><option value="none">不允许访问</option><option value="read">只读</option><option value="suggest">读写建议</option><option value="write">完整读写</option></select></label>)}
      <label className="settings-row"><span><b>允许 AI 创建项目</b><small>AI 可指定项目类型和创作说明，对它新建的项目拥有完整读写权限。</small></span><input className="mcp-switch" type="checkbox" disabled={busy} checked={settings.allowCreate} onChange={e => void run(() => mcpApi.configure({ ...settings, allowCreate: e.target.checked }))} /></label>
    </section>
    <section className="settings-info-card mcp-section" inert={switching}><b>操作与恢复记录</b><small>原位恢复仅在操作后没有其他修改时可用。恢复副本不会覆盖当前项目。</small>
      <div className="mcp-actions">{onRestoreDraft && <button disabled={busy} onClick={onRestoreDraft}>查看上次冲突草稿</button>}<button disabled={busy} onClick={() => void run(reload, "已刷新", false)}>刷新记录</button><button disabled={busy} onClick={() => void run(() => mcpApi.clearHistory(), "已清理超过 30 天的已完成记录")}>清理 30 天前记录</button></div>
      {!records.length && <div className="mcp-empty-state">暂无 MCP 操作记录<small>AI 修改项目后，可在这里查看和恢复。</small></div>}
      {records.map(record => <div className="mcp-record" key={record.id}><b>{record.name}</b><small>{new Date(record.createdAt * 1000).toLocaleString()} · {record.state} · {record.documentCount} 篇 · {(record.bytes / 1024).toFixed(1)} KB</small><div className="mcp-actions"><button disabled={busy || record.state !== "completed"} onClick={() => void run(async () => { await beforeRestore(); await mcpApi.restore(record.id, false); await onChanged(); }, "已恢复")}>原位恢复</button><button disabled={busy} onClick={() => void run(async () => { await beforeRestore(); await mcpApi.restore(record.id, true); await onChanged(); }, "已恢复为独立副本")}>恢复副本</button></div></div>)}
    </section>
    {message && <p role="status" className="mcp-message">{message}</p>}
  </div>;
}
