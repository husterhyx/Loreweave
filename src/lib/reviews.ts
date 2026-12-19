import { flagReport, markers, readPlans, type Reports } from "./flagPlans";
import { useEffect, useRef, useState } from "react";
import { invoke, type ProjectDocument } from "./project-api";
import type { Memory } from "./memory";
type StaleMemory = Pick<Memory, "id" | "kind" | "documentId" | "sourceState" | "status" | "text">;

export const states = {
  pending: "待处理",
  deferred: "暂缓",
  accepted: "已接受",
  resolved: "手动解决",
  ignored: "已忽略",
};
export type Review = {
  id: string;
  revision: string;
  documentId: string;
  sourceRevision: string;
  excerpt: string;
  text: string;
  author: string;
  createdAt: number;
  status: keyof typeof states;
  kind: string;
  evidenceId?: string;
  replacement?: string;
  applied?: string;
  stale: boolean;
  sourceChanged?: boolean;
  evidenceChanged?: boolean;
  located: boolean;
  replies: { text: string; at: number; author: string; status?: string; from?: string; to?: string }[];
};
export type Board = { threads: Review[]; checked: number; selected?: string; document?: ProjectDocument };
export function needsReview(t: Review) {
  return t.status === "pending" || t.stale;
}
export type Notice = { documentId: string | null; text: string } & (
  | { category: "reference" | "flag" }
  | { category: "memory"; memoryId: string; kind: Memory["kind"]; missing: boolean }
);
export const reviewApi = {
  load: (projectId: string) => invoke<Board>("project_reviews", { projectId }),
  save: (projectId: string, action: Record<string, unknown>) =>
    invoke<Board>("save_review", { projectId, action }),
};

type Node = {
  type?: string;
  text?: string;
  attrs?: { title?: string; targetId?: string; phase?: string; planId?: string; tokenId?: string };
  marks?: Node[];
  content?: Node[];
};
type Ref = { id: string; phase?: string; key?: string };
function parse(content: string): Node {
  try {
    const n = JSON.parse(content);
    if (n?.type === "doc") return n;
  } catch {
    /* legacy text */
  }
  return { text: content };
}
export function plainText(content: string) {
  function render(n: Node): string {
    if (n.type === "flagToken") return n.attrs?.title ?? "Flag";
    if (n.type === "image") return "[图片]";
    if (n.type === "hardBreak") return "\n";
    return (
      n.text ??
      n.content
        ?.map(
          (child, i) =>
            (i &&
            (n.type === "doc" ||
              [
                "paragraph",
                "heading",
                "callout",
                "listItem",
                "blockquote",
                "bulletList",
                "orderedList",
              ].includes(child.type ?? ""))
              ? "\n"
              : "") + render(child),
        )
        .join("") ??
      ""
    );
  }
  return render(parse(content));
}

export function compareDraft(original: string, suggestions: Review[]) {
  const edits = suggestions
    .flatMap((t) => {
      if (!t.replacement || !t.excerpt || t.stale || t.status !== "pending") return [];
      const start = original.indexOf(t.excerpt);
      return [
        {
          start,
          end: start + t.excerpt.length,
          ambiguous: start < 0 || start !== original.lastIndexOf(t.excerpt),
          t,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
  let cursor = 0;
  const parts: { before: string; after: string; id?: string }[] = [];
  const conflicts = new Set<string>();
  for (const edit of edits) {
    if (edit.ambiguous) {
      conflicts.add(edit.t.id);
      continue;
    }
    for (const other of edits) {
      if (other.start >= edit.end) break;
      if (edit !== other && !other.ambiguous && other.end > edit.start) {
        conflicts.add(other.t.id);
        conflicts.add(edit.t.id);
      }
    }
    if (conflicts.has(edit.t.id)) continue;
    const same = original.slice(cursor, edit.start);
    parts.push(
      { before: same, after: same },
      { before: edit.t.excerpt, after: edit.t.replacement!, id: edit.t.id },
    );
    cursor = edit.end;
  }
  const tail = original.slice(cursor);
  parts.push({ before: tail, after: tail });
  return { parts, conflicts };
}

export function checkLocal(
  docs: ProjectDocument[],
  memories: StaleMemory[],
  cache = new Map<string, { content: string; refs: Ref[] }>(),
) {
  const ids = new Set(docs.map((d) => d.id));
  const issues: Notice[] = [];
  const phases = new Map<string, Set<string>>();
  const setups = new Map<string, Set<string>>();
  for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
  for (const d of docs) {
    let row = cache.get(d.id);
    if (!row || row.content !== d.content) {
      const refs: Ref[] = [];
      function walk(n: Node) {
        const id = n.attrs?.targetId;
        if (id && ["documentReference", "manualLink", "flagReference", "flagToken"].includes(n.type ?? "")) {
          refs.push({
            id,
            key: n.attrs?.planId || n.attrs?.tokenId,
            phase: n.type?.startsWith("flag") ? (n.attrs?.phase ?? "setup") : undefined,
          });
        }
        n.marks?.forEach(walk);
        n.content?.forEach(walk);
      }
      walk(parse(d.content));
      row = { content: d.content, refs };
      cache.set(d.id, row);
    }
    const missing = new Set<string>();
    for (const r of row.refs) {
      if (!ids.has(r.id)) missing.add(r.id);
      if (r.phase && d.kind === "body") {
        if (!phases.has(r.id)) phases.set(r.id, new Set());
        phases.get(r.id)!.add(r.phase);
        if (r.phase === "setup") {
          if (!setups.has(r.id)) setups.set(r.id, new Set());
          setups.get(r.id)!.add(r.key ?? "");
        }
      }
    }
    if (missing.size)
      issues.push({
        category: "reference",
        documentId: d.id,
        text: "有 " + missing.size + " 个引用目标已失效",
      });
  }
  for (const d of docs.filter((d) => d.kind === "flag")) {
    const seen = phases.get(d.id);
    if (seen?.has("setup") && !seen.has("payoff") && d.content.includes('"leaves"')) {
      const left = new Set(
        readPlans(d.content)
          .filter((p) => p.phase === "setup" && p.leaves?.some((l) => l.routeId === "*"))
          .map((p) => p.id),
      );
      if ([...setups.get(d.id)!].every((id) => left.has(id))) continue;
    }
    const absent = ["setup", "payoff"]
      .filter((key) => !seen?.has(key))
      .map((p) => (p === "setup" ? "铺垫" : "回收"));
    if (absent.length)
      issues.push({ category: "flag", documentId: d.id, text: "Flag 尚无" + absent.join("、") + "标记" });
  }
  for (const m of memories)
    if (m.status === "confirmed" && ["missing", "stale"].includes(m.sourceState))
      issues.push({
        documentId: m.documentId,
        category: "memory",
        memoryId: m.id,
        kind: m.kind,
        missing: m.sourceState === "missing",
        text: m.text,
      });
  return issues;
}

export function flagIssues(data: Reports): Notice[] {
  const issues: Notice[] = [];
  for (const [documentId, r] of Object.entries(data.reports)) {
    const text =
      r.status === "review"
        ? (r.items.find((i) => i.issue)?.issue ?? "对应关系待核对")
        : r.status === "open"
          ? r.pending + " 处铺垫尚待最终回收"
          : "";
    if (text) issues.push({ documentId, category: "flag", text });
  }
  return issues;
}

export function useReviews(
  projectId: string | undefined,
  docs: ProjectDocument[],
  saved: number,
  busy: () => boolean,
  chapters?: ProjectDocument[],
) {
  const [board, setBoard] = useState<Board>({ threads: [], checked: 0 });
  const [issues, setIssues] = useState<Notice[]>([]);
  const [enabled, setEnabled] = useState(() => localStorage.getItem("loreweave.local-check") !== "off");
  const [marks, setMarks] = useState(() => localStorage.getItem("loreweave.review-marks") !== "off");
  const [generation, refresh] = useState(0);
  const [error, setError] = useState("");
  const cache = useRef(new Map<string, { content: string; refs: Ref[] }>());
  const lastCheck = useRef<
    { generation: number; versions: Map<string, string | undefined>; stale: StaleMemory[] } | undefined
  >(undefined);
  const current = useRef({ docs, busy, chapters });
  current.current = { docs, busy, chapters };
  const seq = useRef(0);
  useEffect(() => {
    cache.current.clear();
    lastCheck.current = undefined;
    setBoard({ threads: [], checked: 0 });
    setIssues([]);
    setError("");
    const changed = (e: Event) => {
      if ((e as CustomEvent).detail === projectId) refresh((v) => v + 1);
    };
    window.addEventListener("loreweave-review-changed", changed);
    window.addEventListener("loreweave-memory-changed", changed);
    return () => {
      window.removeEventListener("loreweave-review-changed", changed);
      window.removeEventListener("loreweave-memory-changed", changed);
    };
  }, [projectId]);
  useEffect(() => {
    localStorage.setItem("loreweave.local-check", enabled ? "on" : "off");
    localStorage.setItem("loreweave.review-marks", marks ? "on" : "off");
    if (!enabled) {
      setIssues([]);
      lastCheck.current = undefined;
    }
  }, [enabled, marks]);
  useEffect(() => {
    if (!projectId) return;
    const token = ++seq.current;
    let timer: number;
    const load = async () => {
      if (token !== seq.current) return;
      if (current.current.busy()) {
        timer = window.setTimeout(load, 750);
        return;
      }
      try {
        const old = lastCheck.current;
        const versions = new Map(current.current.docs.map((d) => [d.id, d.revision]));
        const changed =
          old && old.generation === generation
            ? [...new Set([...versions.keys(), ...old.versions.keys()])].filter(
                (id) => old.versions.get(id) !== versions.get(id),
              )
            : null;
        const [data, stale] = await Promise.all([
          reviewApi.load(projectId),
          enabled
            ? changed?.length === 0
              ? []
              : invoke<StaleMemory[]>("stale_memories", { projectId, documentIds: changed })
            : undefined,
        ]);
        if (token !== seq.current) return;
        setBoard(data);
        setError("");
        if (stale && !current.current.busy()) {
          const ids = new Set(changed);
          const merged =
            changed && old ? [...old.stale.filter((m) => !ids.has(m.documentId!)), ...stale] : stale;
          lastCheck.current = { generation, versions, stale: merged };
          let next = checkLocal(current.current.docs, merged, cache.current);
          const bodies = current.current.chapters;
          if (
            bodies &&
            current.current.docs.some((d) => d.kind === "flag") &&
            !bodies.some((d) =>
              /storyRoute|"storyScope"\s*:\s*\{|storyCue|"routeId"\s*:\s*"[^"]+/.test(d.content),
            )
          ) {
            const hits = markers(bodies);
            if (hits.length) {
              const data = await flagReport(projectId, {
                prefix: hits.map((h) => ({ ...h, planId: h.planId ?? "", excerpt: "" })),
                complete: true,
              });
              if (token !== seq.current || current.current.busy()) return;
              if (data?.reports) {
                const present = new Set(hits.map((h) => h.targetId));
                next = next
                  .filter((i) => i.category !== "flag" || !present.has(i.documentId ?? ""))
                  .concat(flagIssues(data));
              }
            }
          }
          setIssues(next);
        }
      } catch (e) {
        if (token === seq.current) setError(String(e));
      }
    };
    timer = window.setTimeout(load, 450);
    return () => {
      seq.current++;
      window.clearTimeout(timer);
    };
  }, [projectId, docs.length, saved, enabled, generation]);
  return {
    board,
    issues,
    enabled,
    marks,
    setEnabled,
    setMarks,
    error,
    update(data: Board) {
      seq.current++;
      setBoard(data);
      setError("");
      refresh((v) => v + 1);
    },
    reload() {
      refresh((v) => v + 1);
    },
  };
}
