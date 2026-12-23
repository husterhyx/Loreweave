import { useEffect, useMemo, useState } from "react";
import { invoke, type ProjectDocument } from "../lib/project-api";
import { documentPreviewPayload } from "../lib/content-utils";
import { isStage, phaseName, planTitle, readPlans, type Phase } from "../lib/flagPlans";
import { HoverCard } from "./HoverCard";
import "../styles/flag-plans.css";

export type FlagBook = Pick<ProjectDocument, "id" | "title" | "content">;
export type FlagContext = {
  projectId: string;
  chapters: Pick<ProjectDocument, "id" | "title">[];
  saved: number;
  previewLimit: number;
};
type Marker = {
  targetId: string;
  tokenId?: string;
  planId?: string;
  phase: Phase;
  stage: boolean;
  stageExplicit?: boolean;
  title?: string;
};
export function flagMarker(el: HTMLElement): Marker {
  const data = el.dataset;
  return {
    targetId: data.targetId!,
    title: data.flagTitle,
    phase: data.flagPhase === "payoff" ? "payoff" : "setup",
    tokenId: data.flagTokenId,
    planId: data.planId,
    stage: data.stage === "true",
    stageExplicit: data.stageExplicit === "true",
  };
}

const labels = {
  open: "待交代",
  stage: "仍待最终回收",
  resolved: "已回收",
  review: "待核对",
  incomplete: "路线待确定",
  deferred: "有意留白",
  mixed: "因路线而异",
  partial: "各处状态不同",
};
type Status = keyof typeof labels;
type Result = {
  issue?: string;
  here?: Status;
  end?: Status;
  recoveredIn?: string;
  routeName?: string;
  targets?: { key: string; documentId: string }[];
  differentTargets?: boolean;
  repeat?: boolean;
};

// One cache per editor snapshot. Moving the pointer within a marker, or back
// to the same marker, must not replay a whole reading route.
export function useFlagLookup(
  context: FlagContext | undefined,
  documentId: string,
  content: string,
  revision?: string,
) {
  const projectId = context?.projectId;
  return useMemo(() => {
    if (!projectId) return;
    const cache = new Map<string, Promise<Result>>();
    return (targetId: string, tokenId: string) => {
      const key = JSON.stringify([targetId, tokenId]);
      const read = () => {
        const pending = cache.get(key);
        if (pending) return pending;
        const request = invoke<Result>("flag_report", {
          projectId,
          request: {
            documentId: targetId,
            hover: { documentId, tokenId, content },
          },
        }).catch(() => {
          cache.delete(key);
          return { issue: "暂时无法核对阅读顺序" };
        });
        cache.set(key, request);
        return request;
      };
      return { cached: cache.get(key), read };
    };
  }, [projectId, documentId, content, revision, context?.saved, context?.chapters]);
}

export function FlagHoverCard({
  marker,
  book,
  context,
  lookup,
  x,
  y,
}: {
  marker: Marker;
  book?: FlagBook;
  context?: FlagContext;
  lookup: ReturnType<typeof useFlagLookup>;
  x: number;
  y: number;
}) {
  const plans = useMemo(() => readPlans(book?.content ?? ""), [book?.content]);
  const plan = plans.find((p) => p.id === marker.planId);
  const phase = phaseName({ phase: marker.phase, stage: isStage(marker, plan) });
  const fallback = useMemo(
    () => (!marker.planId && book ? documentPreviewPayload(book.content, context?.previewLimit).text : ""),
    [book?.content, context?.previewLimit, marker.planId],
  );
  const problem = !book
    ? "关联的伏笔文档已移除"
    : marker.planId && (!plan || plan.phase !== marker.phase)
      ? "原计划已移除或类型改变"
      : undefined;
  const { tokenId, targetId } = marker;
  const [data, setData] = useState<{ lookup: typeof lookup; result?: Result }>();
  useEffect(() => {
    if (problem || !tokenId || !lookup) return;
    let live = true;
    // Skip quick passes and avoid flashing a loading row on fast local reads.
    const { cached, read } = lookup(targetId, tokenId);
    const slow = window.setTimeout(() => setData({ lookup }), 300);
    const receive = (result: Result) => {
      window.clearTimeout(slow);
      if (live) setData({ lookup, result });
    };
    let timer: number | undefined;
    if (cached) void cached.then(receive);
    else timer = window.setTimeout(() => void read().then(receive), 90);
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.clearTimeout(slow);
    };
  }, [lookup, tokenId, targetId, problem]);
  if (!problem && tokenId && lookup && data?.lookup !== lookup) return null;
  const info = data?.lookup === lookup ? data?.result : undefined;
  const issue = problem ?? info?.issue;
  const chapter = (id?: string) => context?.chapters.find((d) => d.id === id)?.title;
  const recovered = chapter(info?.recoveredIn);
  const name = book?.title || marker.title || "伏笔";
  const targets = info?.targets ?? [];
  const replies = targets.slice(0, 2).map((t) => {
    const source = plans.find((p) => p.id === t.key && p.phase === "setup");
    return source ? planTitle(source) : (chapter(t.documentId) ?? "未命名铺垫");
  });
  const note = plan?.title ? plan.note : fallback;
  return (
    <HoverCard className="fp-hover" x={x} y={y}>
      <div className="fp-hover-heading">
        <span data-phase={marker.phase}>{info?.repeat && marker.phase === "setup" ? "再次铺垫" : phase}</span>
        {plan && !problem && <span>{name}</span>}
      </div>
      <strong className="fp-hover-title">{plan && !problem ? planTitle(plan) : name}</strong>
      {note && !problem && <p>{note}</p>}
      {(issue || (tokenId && lookup)) && (
        <div className="fp-hover-details">
          {issue ? (
            <div data-state="review">
              <span>待核对</span>
              <b>{issue}</b>
            </div>
          ) : !info ? (
            <div>
              <span>正在核对阅读顺序…</span>
            </div>
          ) : (
            <>
              {(info.differentTargets || replies.length > 0) && (
                <div>
                  <span>回应铺垫</span>
                  <b>
                    {info.differentTargets
                      ? "因路线而异"
                      : replies.join("、") +
                        (targets.length > replies.length ? " 等 " + targets.length + " 处" : "")}
                  </b>
                </div>
              )}
              {info.here && (
                <div data-state={info.here}>
                  <span>读到此处</span>
                  <b>{labels[info.here]}</b>
                </div>
              )}
              {info.end && (marker.phase === "setup" || info.here !== info.end) && (
                <div data-state={info.end}>
                  <span>{info.routeName || "全篇"}</span>
                  <b>
                    {labels[info.end]}
                    {info.end === "resolved" && recovered && " · " + recovered}
                  </b>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </HoverCard>
  );
}
