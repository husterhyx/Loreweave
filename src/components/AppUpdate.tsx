import { Component, lazy, Suspense, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, RotateCw, ShieldCheck } from "lucide-react";
import "../styles/app-update.css";

const ReleaseNotes = lazy(() => import("./ReleaseNotes"));

// Keep the update controls usable even if the renderer or the release body fails.
class UpdateDescription extends Component<{ info: UpdateInfo; onError: (message: string) => void }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { info, onError } = this.props;
    if (this.state.failed) return <p>{info.notes}</p>;
    return <Suspense fallback={<p>正在加载更新说明…</p>}>
      <ReleaseNotes notes={info.notes} version={info.version} onError={onError} />
    </Suspense>;
  }
}

export type UpdateInfo = { version: string; title: string; publishedAt: string; notes: string; inApp: boolean };
type Progress = { stage: "downloading"; received: number; total: number | null } | { stage: "verifying" };
type Transfer = Progress | { stage: "verified" } | { stage: "idle"; error?: string };
const mb = (bytes: number) => (bytes / 1048576).toFixed(1) + " MB";

// The transfer belongs to the application, so dismissing the dialog lets
// the writer continue editing without discarding the verified package.
export function useUpdateDownload(version?: string) {
  const [transfer, setTransfer] = useState<{ version: string; value: Transfer }>();
  const current = transfer?.version === version ? transfer?.value : undefined;
  const value: Transfer = current ?? { stage: "idle" };
  const busy = value.stage === "downloading" || value.stage === "verifying";
  const label = value.stage === "verified" ? "已验证，查看升级选项"
    : value.stage === "verifying" ? "正在验证签名…"
    : value.stage === "downloading" ? (value.total ? "正在下载 " + Math.floor(value.received * 100 / value.total) + "%" : "正在下载…")
    : value.error ? "下载失败，查看详情" : "查看更新说明";

  async function download() {
    if (!version || busy) return;
    const set = (value: Transfer) => setTransfer({ version, value });
    set({ stage: "downloading", received: 0, total: null });
    let progress: Channel<Progress> | undefined;
    try {
      progress = new Channel<Progress>();
      progress.onmessage = set;
      await invoke("download_update", { version, progress });
      set({ stage: "verified" });
    } catch (error) {
      set({ stage: "idle", error: String(error) === "已取消下载。" ? undefined : String(error) });
    } finally {
      if (progress) progress.onmessage = () => {};
    }
  }
  return { value, busy, label, download };
}

export function UpdateNotice({ info, date, transfer, prepare, install, close }: {
  info: UpdateInfo; date: string; transfer: ReturnType<typeof useUpdateDownload>;
  prepare: () => Promise<void>; install: () => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<"saving" | "blocked" | "ready" | "installing">("saving");
  const [error, setError] = useState("");
  const value = transfer.value;
  const verified = value.stage === "verified";
  const installing = step === "installing";
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  useEffect(() => {
    const node = dialog.current!;
    if (node.showModal) node.showModal();
    else node.open = true;
    return () => node.close?.();
  }, []);

  async function checkSave() {
    setStep("saving");
    setError("");
    try {
      await prepareRef.current();
      setStep("ready");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setStep("blocked");
    }
  }
  useEffect(() => { if (verified) void checkSave(); }, [verified]);

  async function confirm() {
    setStep("installing");
    setError("");
    try {
      await install();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setStep("blocked");
    }
  }
  const manual = () => openUrl("https://github.com/husterhyx/Loreweave/releases/tag/v" + info.version)
    .catch(() => setError("无法打开浏览器，请前往 Loreweave 的 GitHub 发布页。"));

  return <dialog ref={dialog} aria-labelledby="update-title" className="update-notice-overlay settings create-dialog"
    onCancel={event => { event.preventDefault(); if (!installing) close(); }}>
    <header><b id="update-title">发现新版本 {info.version}</b>
      <button aria-label="关闭更新" disabled={installing} onClick={close}>×</button></header>
    <p className="update-dialog-summary">{info.title}　·　{date}</p>
    <div className="update-release-notes" role="region" aria-label="更新说明" tabIndex={0}>
      <UpdateDescription key={info.version} info={info} onError={setError} />
    </div>
    <div className="update-status" role="status">
      {!info.inApp ? <p>此版本需手动下载。请先保存作品并退出，再运行安装包。</p>
        : value.stage === "downloading" ? <>
          <div><b>{transfer.label}</b><span>{mb(value.received)}{value.total ? " / " + mb(value.total) : ""}</span></div>
          <progress aria-label="下载进度" max={value.total || 1} value={value.total ? value.received : undefined} />
          <p>关闭这个窗口后，下载会继续。可在「关于与更新」查看进度。</p>
        </> : value.stage === "verifying" ? <p>下载完成，正在验证安装包签名和版本…</p>
        : verified ? <>
          <b><ShieldCheck size={15}/> 签名和版本验证通过</b>
          <p>{step === "saving" ? "正在检查并保存本地草稿…" : installing ? "正在保存并启动安装程序…"
            : step === "ready" ? "草稿已保存。升级将退出 Loreweave，在原目录安装并自动重启。"
            : "已暂停升级，当前窗口将保持打开。"}</p>
        </> : <p>将下载 Windows x64 安装包并验证签名。你可以继续写作，确认升级后才会退出。</p>}
    </div>
    {(error || (value.stage === "idle" && value.error)) &&
      <p role="alert" className="update-check-error">{error || (value.stage === "idle" && value.error)}</p>}
    <div className="delete-dialog-actions update-dialog-actions">
      <button onClick={manual} disabled={installing}>手动下载</button>
      {value.stage === "downloading" && <button onClick={() => void invoke("cancel_update").catch(() => setError("取消失败，请重试。"))}>取消下载</button>}
      <button onClick={close} disabled={installing}>{transfer.busy ? "后台继续" : "稍后再说"}</button>
      {info.inApp && value.stage === "idle" && <button className="primary-action" onClick={transfer.download}>
        <Download size={14}/>{value.error ? "重新下载" : "下载并验证"}</button>}
      {verified && step === "blocked" && <button className="primary-action" onClick={checkSave}>重新检查</button>}
      {verified && step === "ready" && <button className="primary-action" onClick={confirm}><RotateCw size={14}/>退出并升级</button>}
    </div>
  </dialog>;
}
