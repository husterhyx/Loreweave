import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  CircleAlert,
  Database,
  FileCheck2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { invoke, projectApi, type ProjectDocument } from "../lib/project-api";
import { documentSearchText } from "../lib/content-utils";
import type { Draft } from "../lib/workspace";
import "../styles/project-safety.css";

type Report = {
  documents: number;
  references: number;
  images: number;
  issues: string[];
  total: number;
  indexDiff: number;
  backup?: string;
};

export function ProjectHealth({
  pid,
  retention,
  onRebuild,
}: {
  pid: string;
  retention: number;
  onRebuild: () => void;
}) {
  const [report, show] = useState<Report>();
  const [busy, setBusy] = useState("");
  const [note, notify] = useState("");
  const [error, fail] = useState("");
  async function run(action: "check" | "backup" | "verify" | "rebuild") {
    if (busy) return;
    setBusy(
      {
        check: "正在检查项目",
        backup: "正在备份",
        verify: "正在核对备份",
        rebuild: "正在重建索引",
      }[action],
    );
    fail("");
    notify("");
    try {
      if (action === "verify") {
        const path = await open({
          multiple: false,
          filters: [{ name: "Loreweave 备份", extensions: ["loreweave"] }],
        });
        if (typeof path === "string")
          show(await invoke<Report>("verify_backup", { sourcePath: path }));
      } else if (action === "backup") {
        await projectApi.createAutoBackup(pid, retention);
        notify("已在项目 backups 目录创建安全备份");
      } else {
        show(
          await invoke<Report>("project_health", {
            projectId: pid,
            rebuild: action === "rebuild",
          }),
        );
        if (action === "rebuild") {
          onRebuild();
          notify("已重建引用索引，项目内容保持不变");
        }
      }
    } catch (e) {
      fail(String(e));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    void run("check");
  }, [pid]);
  return (
    <div className="lw-safety profile-fields">
      <div className="lw-safety-bar">
        <button
          disabled={!!busy}
          aria-pressed={!report?.backup}
          onClick={() => void run("check")}
        >
          <Database size={15} />
          当前项目
        </button>
        <button
          disabled={!!busy}
          aria-pressed={!!report?.backup}
          onClick={() => void run("verify")}
        >
          <FileCheck2 size={15} />
          核对备份文件
        </button>
      </div>
      {busy ? (
        <p role="status">{busy}…</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        report && (
          <>
            <div className="lw-check-result" data-warning={report.total > 0}>
              {report.total ? (
                <CircleAlert size={22} />
              ) : (
                <CheckCircle2 size={22} />
              )}
              <div>
                <b>
                  {report.total
                    ? `${report.total} 项需要核对`
                    : "未发现存储问题"}
                </b>
                <small>
                  {report.backup
                    ? "备份文件 · " + report.backup + "（未导入）"
                    : "当前项目"}{" "}
                  · 数据库完整性检查通过
                </small>
              </div>
            </div>
            <div className="lw-check-counts">
              {[
                [report.documents, "篇文档"],
                [report.images, "张引用图片"],
                [report.references, "条有效文档引用"],
              ].map(([n, label]) => (
                <div key={label}>
                  <b>{n}</b>
                  <small>{label}</small>
                </div>
              ))}
            </div>
            {report.total > 0 && (
              <ul>
                {report.issues.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
                {report.total > 100 && <li>仅展示前 100 项</li>}
              </ul>
            )}
            <small>
              核对数据库、资料读取、图片文件和文档引用。剧情内容请在审阅中心检查。
            </small>
            {!report.backup && (
              <div className="lw-safety-bar">
                <button disabled={!!busy} onClick={() => void run("rebuild")}>
                  <RefreshCw size={15} />
                  重建引用索引
                </button>
                <button
                  disabled={!!busy}
                  className="lw-main"
                  onClick={() => void run("backup")}
                >
                  <ShieldCheck size={15} />
                  创建安全备份
                </button>
              </div>
            )}
            {note && <p role="status">{note}</p>}
          </>
        )
      )}
    </div>
  );
}

export function Recovery({
  draft,
  current,
  busy = false,
  restore,
  discard,
  copy,
}: {
  draft: Draft;
  current?: ProjectDocument;
  busy?: boolean;
  restore: () => Promise<void>;
  discard: () => void;
  copy: () => void;
}) {
  const [compare, toggle] = useState(false);
  const [error, fail] = useState("");
  const conflict = !current || current.revision !== draft.document.revision;
  const submitted = async () => {
    fail("");
    try {
      await restore();
    } catch (e) {
      fail(String(e));
    }
  };
  return (
    <div className="lw-safety profile-fields">
      <b>《{draft.document.title}》</b>
      <small>
        恢复草稿 · {new Date(draft.at).toLocaleString()}
        <br />
        正式版本 · {current?.updatedAt || "文档已删除"}
      </small>
      {conflict && (
        <p role="alert">原稿已经变化或被删除。可以另存副本，保留现有内容。</p>
      )}
      <button className="lw-compare" onClick={() => toggle(!compare)}>
        {compare ? "收起对照" : "对照正文"}
      </button>
      {compare && (
        <div className="lw-compare-text">
          {[current, draft.document].map((d, i) => (
            <section key={i}>
              <b>{i ? "恢复草稿" : "正式版本"}</b>
              <p>
                {d ? documentSearchText(d.content) || "（无文字）" : "已删除"}
              </p>
            </section>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="lw-safety-bar">
        <button disabled={busy} onClick={discard}>
          保留正式版本并丢弃草稿
        </button>
        <button
          className="lw-main"
          disabled={busy}
          onClick={conflict ? copy : () => void submitted()}
        >
          {busy ? "正在恢复…" : conflict ? "另存草稿…" : "恢复草稿"}
        </button>
      </div>
    </div>
  );
}
