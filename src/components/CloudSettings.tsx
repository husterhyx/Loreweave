import { useEffect, useState } from "react";
import { cloudApi, type CloudStatus, type CloudHistory } from "../lib/cloud-api";

export default function CloudSettings({ synchronize }: { synchronize: () => Promise<void> }) {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<CloudHistory[] | null>(null);
  const [selected, setSelected] = useState<CloudHistory | null>(null);
  useEffect(() => {
    let live = true;
    cloudApi.status().then(s => { if (live) { setStatus(s); setAddress(s.settings.address); setEnabled(s.settings.enabled); } }).catch(e => { if (live) setMessage(String(e)); });
    const timer = window.setInterval(() => { void cloudApi.status().then(s => { if (live) setStatus(s); }).catch(() => {}); }, 2000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  async function action(fn: () => Promise<void>) { setBusy(true); setMessage(""); try { await fn(); setStatus(await cloudApi.status()); } catch (e) { setMessage(String(e)); } finally { setBusy(false); } }
  return <section className="cloud-settings settings-info-card storage-card" aria-label="云端同步">
    <div className="mcp-section-title"><h3>云端同步</h3><span className={`mcp-status-badge ${status?.settings.enabled ? "is-running" : ""}`}>{!status ? "读取中" : status.running ? "同步中" : status.settings.enabled ? "已启用" : "已关闭"}</span></div>
    <p>启用后同步全部项目（包括示例项目）和图片。离线仍可编辑；较新修改优先，覆盖及删除记录保留 30 天。</p>
    <label className="cloud-field">服务器地址<input type="url" placeholder="https://sync.example.com" value={address} onChange={e => setAddress(e.target.value)} autoComplete="off" /></label>
    <label className="cloud-field">连接 Token<input type="password" value={token} onChange={e => setToken(e.target.value)} placeholder="已保存时可留空" autoComplete="new-password" /></label>
    <label className="settings-row cloud-toggle"><span><b>启用自动同步全部项目</b><small>点击“保存配置”后生效</small></span><input className="mcp-switch" aria-label="启用自动同步全部项目" type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /></label>
    <div className="cloud-actions settings-actions">
      <button disabled={busy || status?.running} onClick={() => void action(async () => { const h = await cloudApi.test({ address, enabled }, token); setMessage(`连接成功，服务端 ${h.serverVersion}`); })}>测试连接</button>
      <button className="settings-primary-button" disabled={busy || status?.running} onClick={() => void action(async () => { await cloudApi.configure({ address, enabled }, token); setToken(""); setMessage("配置已保存，Token 存储于 Windows 凭据管理器"); window.dispatchEvent(new Event("loreweave-cloud-configured")); })}>保存配置</button>
      <button disabled={busy || status?.running || !status?.settings.enabled} onClick={() => void action(synchronize)}>立即同步</button>
      <button disabled={busy || !status?.settings.enabled} onClick={() => void action(async () => { setHistory(await cloudApi.history()); })}>恢复记录</button>
    </div>
    <small>项目类型、创作说明、记忆和摘要仅保存在本机。换机请导出完整项目备份。</small>
    <p className="cloud-sync-status" role="status">{status?.running ? "正在同步…" : status?.settings.enabled ? "自动同步已启用" : "同步已关闭"} · 待同步 {status?.pending ?? 0} 项<br />上次成功：{status?.lastSuccess ? new Date(status.lastSuccess).toLocaleString() : "尚未同步"}</p>
    {(message || status?.error) && <p className="cloud-message" role="status">{message || status?.error}</p>}
    {status?.epochChanged && <div className="cloud-reconcile"><b>服务器数据已恢复或地址已更换</b><p>继续前先备份本地同步索引。合并会保留本地修改；按云端重建会隐藏云端不存在的本地项目。</p>
      <button disabled={busy} onClick={() => void action(async () => { await cloudApi.reconcile("merge"); await synchronize(); })}>重新合并本地</button>
      <button disabled={busy} onClick={() => { if (window.confirm("以云端数据重建本地？当前本地项目文件及同步索引备份会保留。")) void action(async () => { await cloudApi.reconcile("cloud"); await synchronize(); }); }}>以云端重建本地</button>
    </div>}
    {history && <div className="cloud-history"><h4>恢复记录</h4><p>最近 30 天，最多 1000 条</p>{history.length === 0 && <p className="mcp-empty-state">暂无恢复记录</p>}
      {history.map(h => <button className={`cloud-history-item ${selected?.id === h.id ? "is-selected" : ""}`} aria-pressed={selected?.id === h.id} key={h.id} onClick={() => setSelected(h)}>{h.entity.payload.title || h.entity.payload.name || h.entity.kind} · {h.entity.deleted ? "删除" : "旧版本"} · {new Date(h.savedAt).toLocaleString()}</button>)}
      {selected && <div className="cloud-history-detail"><b>{selected.entity.payload.title || selected.entity.payload.name}</b><pre>{selected.entity.payload.content || JSON.stringify(selected.entity.payload, null, 2)}</pre><button disabled={busy} onClick={() => void action(async () => { await cloudApi.restore(selected.id); setSelected(null); await synchronize(); setHistory(await cloudApi.history()); setMessage("已恢复为新的修改版本"); })}>恢复此版本</button></div>}
    </div>}
  </section>;
}
