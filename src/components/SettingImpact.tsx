import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { ProjectDocument } from "../lib/project-api";
import { type BaseType, settingTypes } from "../lib/settings";
import { settingDocuments, settingEvents, settingFacts, type Usage } from "../lib/settingImpact";
import { timelineApi, type Board } from "../lib/timeline";
import type { useStoryTime } from "./StoryTime";

export type ImpactTimeline = Pick<ReturnType<typeof useStoryTime>, "board" | "timelineStatus" | "refresh" | "timelineCurrent"> & {
  workspaceStatus?: "ready" | "loading" | "failed";
};

function Locations({ label, rows }: { label: string; rows: Usage[] }) {
  if (!rows.length) return null;
  return (
    <details>
      <summary>{label} · {rows.length}</summary>
      <ul>{rows.map((row, i) => (
        <li key={i} className={row.warning ? "lw-impact-warning" : undefined}>
          <b>{row.title}</b>
          {row.reasons.map((reason, j) => <span key={j}>{reason}</span>)}
        </li>
      ))}</ul>
    </details>
  );
}

export default function SettingImpact({ projectId, ids, docs, next, timeline, onChecking }: {
  projectId: string;
  ids: string[];
  docs: ProjectDocument[];
  next?: BaseType;
  timeline?: ImpactTimeline;
  onChecking?: (checking: boolean) => void;
}) {
  const key = JSON.stringify(ids);
  const selected = useMemo(() => new Set<string>(JSON.parse(key)), [key]);
  // In the workspace read the very same snapshot that drives the editor.
  // A standalone form without a workspace owns its own request instead.
  const [local, setBoard] = useState<Board | null>();
  const refresh = timeline?.refresh;
  const board = !timeline ? local : timeline.timelineStatus === "failed" ? null :
    timeline.timelineStatus === "ready" ? timeline.board : undefined;
  const workspace = timeline?.workspaceStatus ?? "ready";
  const checking = workspace === "loading" || (workspace === "ready" && !!selected.size && board === undefined);
  useLayoutEffect(() => {
    if (selected.size) refresh?.();
  }, [refresh, selected]);
  useLayoutEffect(() => {
    onChecking?.(checking);
    return () => onChecking?.(false);
  }, [checking, onChecking]);
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (refresh || !selected.size) return;
    const changed = (e: Event) => {
      if ((e as CustomEvent).detail === projectId) reload(n => n + 1);
    };
    window.addEventListener("loreweave-timeline-changed", changed);
    return () => window.removeEventListener("loreweave-timeline-changed", changed);
  }, [projectId, refresh, selected]);
  useEffect(() => {
    if (refresh || !selected.size) return;
    let current = true;
    setBoard(undefined);
    timelineApi.load(projectId).then(
      data => { if (current) setBoard(data); },
      () => { if (current) setBoard(null); },
    );
    return () => { current = false; };
  }, [projectId, revision, refresh, selected]);
  const events = useMemo(() => board ? settingEvents(board, selected, docs) : [], [board, selected, docs]);
  const facts = useMemo(() => board ? settingFacts(board, selected, docs) : [], [board, selected, docs]);
  const { scenes, references, invalid, count, plans } = useMemo(
    () => settingDocuments(docs, selected, next), [docs, selected, next],
  );
  if (!selected.size && workspace === "ready") return null;
  const previous = next && docs.find(d => selected.has(d.id))?.setting?.base;
  return (
    <section className="lw-usage" aria-label="设定修改影响">
      <header>
        <strong>{next ? (previous ? "从「" + settingTypes[previous] + "」" : "") + "改为「" + settingTypes[next] + "」" : "删除设定"}的影响</strong>
        <button type="button" disabled={checking} onClick={() => refresh ? refresh() : reload(n => n + 1)}>重新核对</button>
      </header>
      {workspace === "failed" ? (
        <div role="alert" className="lw-impact-warning">
          正文刷新失败，影响清单可能不完整。请点「重新核对」读取正文和时间线，核对后再{next ? "保存" : "删除"}。
        </div>
      ) : workspace === "loading" ? <div role="status">正在刷新工作区资料…</div> : <>
        <div role="status">
          {checking ? "正在核对事件…" : board === null ?
            "暂时无法核对时间线关联。以下仅包含文档中的记录。可重新核对，或在清单不完整时继续" + (next ? "保存。" : "删除。") :
            !events.length && !facts.length && !scenes.length && !plans.length && !count ? "未找到直接关联的资料。" : null}
          {!!invalid && <span className="lw-impact-warning">{invalid} 个限知场景需核对视角。</span>}
          {!!count && (next ? count + " 处引用将保留关联。" : count + " 处引用将解除关联，保留原文字。")}
        </div>
        <Locations label="事件与候选" rows={events} />
        <Locations label="相关场景" rows={scenes} />
        <Locations label="引用文档" rows={references} />
        <Locations label="伏笔计划" rows={plans} />
        <Locations label="关系中心" rows={facts} />
        {!!events.length && <small>事件中的原称谓会保留。请核对参与者、地点和设定变化。</small>}
        {!next && (!!facts.length || !!plans.length) && <small>删除后，请手动核对以上计划或关系资料中的设定关联。</small>}
      </>}
    </section>
  );
}
