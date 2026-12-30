import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronRight, X } from "lucide-react";
import {
  checkSteps, type CheckFilter, type CheckGroup, type CheckStep, type CheckVisit, checkProgress,
} from "../lib/localChecks";
import type { Notice } from "../lib/reviews";
import type { ProjectDocument } from "../lib/project-api";

export const localCategories = { reference: "失效引用", pov: "视角待核对" };
export type VisitLocation = (step: CheckStep, filter: CheckFilter, settingId?: string) => void;
export function localQueue(issues: Notice[], filter: string) {
  return checkSteps(issues.filter((n): n is CheckGroup =>
    "locations" in n && (filter === "all" || n.category === filter)));
}

export function LocalGroup({
  group, docs, steps, selected, visit,
}: {
  group: CheckGroup;
  docs: Map<string, ProjectDocument>;
  steps: CheckStep[];
  selected?: CheckStep;
  visit: (step: CheckStep, settingId?: string) => void;
}) {
  const [expanded, expand] = useState(!!selected);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!selected) return;
    expand(true);
    const timer = window.setTimeout(() => active.current?.scrollIntoView?.({ block: "nearest" }), 0);
    return () => window.clearTimeout(timer);
  }, [selected?.index, selected?.location]);
  const target = docs.get(group.targetId);
  const first = group.locations[0];
  const label = "ref" in first ? "「" + first.ref.label + "」" : first.excerpt;
  const shortId = group.targetId.length > 15 ? group.targetId.slice(0, 8) + "…" : group.targetId;
  const count = new Set(group.locations.map(l => l.documentId)).size;
  const pov = group.category === "pov";
  return (
    <article className="review-issue local-group">
      <div className="review-issue-info">
        <div className="review-tags">
          <span className="review-badge warn"><AlertCircle size={13} />{localCategories[group.category]}</span>
          <small>{count} 篇 · {steps.length} {pov ? "个场景" : "处"}</small>
        </div>
        <strong title={group.targetId}>
          {target?.title || label} {!target && <small>目标编号 · {shortId}</small>}
        </strong>
        <p>{group.text}</p>
      </div>
      <div className="local-actions">
        {pov && target?.kind === "setting" && (
          <button className="review-outline" onClick={() => visit(selected ?? steps[0], target.id)}>查看设定</button>
        )}
        <button className="review-outline" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? "收起位置" : "展开位置"}
        </button>
      </div>
      {expanded && <div className="local-places">
        {steps.map(step => {
          const { location, ordinal, inDocument } = step;
          const source = docs.get(location.documentId);
          const current = selected === step;
          return (
            <button key={step.index} ref={current ? active : undefined} aria-current={current ? "true" : undefined}
              onClick={() => visit(step)}>
              <span>
                <b>{source?.title || "文档已删除"}{inDocument > 1 && " · " + (ordinal + 1) + "/" + inDocument}</b>
                <small>{location.excerpt}</small>
              </span>
              {pov ? "定位场景" : "定位引用"}<ChevronRight size={14} />
            </button>
          );
        })}
      </div>}
    </article>
  );
}

export function LocalCheckBar({ session, issues, documents, visit, back, close, error, checking }: {
  session: CheckVisit;
  issues: Notice[];
  documents: ProjectDocument[];
  visit: VisitLocation;
  back: () => void;
  close: () => void;
  error: string;
  checking: boolean;
}) {
  const { steps, current, kept, next } = useMemo(() => {
    const steps = localQueue(issues, session.filter);
    return { steps, ...checkProgress(steps, session.step) };
  }, [issues, session]);
  const title = current && documents.find(d => d.id === current.location.documentId)?.title;
  return (
    <div className="local-check-bar" aria-label="连续核对">
      <button onClick={back}>‹ 返回检查</button>
      <span role="status" title={error || title}>
        {error || (checking ? "正在更新本地检查…" : current
          ? (kept ? "" : "下一处 · ") + (session.filter === "all" ? "资料核对" : localCategories[current.group.category]) +
            " " + (current.index + 1) + "/" + steps.length + " · " + (title || "资料待刷新")
          : session.filter === "all" ? "暂无失效引用或视角问题" : "当前类别已无待核对位置")}
      </span>
      {next && <button disabled={checking} onClick={() => visit(next, session.filter)}>
        {!kept ? "定位下一处" : steps.length === 1 ? "重新定位" : "下一处"}
      </button>}
      <button aria-label="结束连续核对" onClick={close}><X size={15} /></button>
    </div>
  );
}
