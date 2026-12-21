import type { JSONContent } from "@tiptap/core";
import { GitBranch } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import { scopeDetails, type Scope } from "./PassageTools";
import { scopeFromAttrs, scopeKey } from "./routeLabels";

type Props = { projectId: string; board: Board; content: string };
type Condition = Extract<Scope, { kind: "event" | "node" }>;
type Matches = { revision: string; matched: string[]; uncertain: string[] };

// Use the whole manuscript page, never the selection or the previous editor.
function pageScopes(content: string) {
  const locals = new Map<string, Scope>();
  function visit(node: JSONContent) {
    const scene=node.attrs?.sceneBoundary?.storyScope;
    if(scene)locals.set(scopeKey(scene),scene);
    const mark = node.marks?.find((m) => m.type === "storyRoute");
    const scope = mark ? scopeFromAttrs(mark.attrs) : node.attrs?.storyScope;
    if (scope) locals.set(scopeKey(scope), scope);
    node.content?.forEach(visit);
  }
  let doc: JSONContent = {};
  if (/"(routeId|storyScope|storyRoute)"/.test(content)) {
    try {
      doc = JSON.parse(content);
    } catch {
      // Legacy plain-text pages have no route metadata.
    }
  }
  doc.content?.forEach(visit);
  return { whole: scopeFromAttrs(doc.attrs), locals: [...locals.values()] };
}

function ScopeTag({ scope, board }: { scope: Scope; board: Board }) {
  const { label, warning } = scopeDetails(scope, board);
  return (
    <span data-type-color={warning ? "amber" : scope.kind === "common" ? "slate" : "violet"}>{label}</span>
  );
}

function MatchingRoutes({ projectId, board, scope }: Omit<Props, "content"> & { scope: Condition }) {
  const [result, setResult] = useState<Matches | null>();
  const { revision } = board;
  useEffect(() => {
    let current = true;
    invoke<Matches>("preview_route", { projectId, request: { matchScope: scope } })
      .then((data) => {
        if (current) setResult(data.revision === revision ? data : null);
      })
      .catch(() => {
        if (current) setResult(null);
      });
    return () => {
      current = false;
    };
  }, [projectId, revision, scope]);

  if (result === undefined) return <span className="preview-scope-loading">正在核对路线…</span>;
  if (!result) return <span data-type-color="amber">暂时无法核对路线</span>;
  if (!result.matched.length && !result.uncertain.length) return <span>暂无已保存的路线符合条件</span>;
  const names = new Map(board.branches?.routes.map((r) => [r.id, r.name]));
  return (
    <>
      {result.matched.map((id) => (
        <span key={id} data-type-color="violet">
          {names.get(id)}
        </span>
      ))}
      {result.uncertain.map((id) => (
        <span key={id} data-type-color="amber">
          {names.get(id)} · 待确定
        </span>
      ))}
    </>
  );
}

export function PreviewRoutes({ projectId, board, content }: Props) {
  const { whole, locals } = useMemo(() => pageScopes(content), [content]);
  const story = board.branches;
  if (!story?.routes.length && !story?.nodes.length && whole.kind === "common" && !locals.length) return null;

  const condition = whole.kind === "node" || whole.kind === "event" ? whole : undefined;
  const match =
    condition && story?.routes.length && !scopeDetails(condition, board).warning ? condition : undefined;
  const localTags = (
    <div className="preview-scope-tags">
      {locals.map((scope) => (
        <ScopeTag key={scopeKey(scope)} scope={scope} board={board} />
      ))}
    </div>
  );
  return (
    <section className="preview-routes" aria-label="剧情路线">
      <h2>
        <GitBranch size={14} aria-hidden="true" />
        剧情路线
      </h2>
      <div className="preview-scope-row">
        <span>整篇</span>
        <div className="preview-scope-tags">
          {match ? (
            <MatchingRoutes
              key={JSON.stringify([projectId, board.storyRevision ?? board.revision, scopeKey(match)])}
              projectId={projectId}
              board={board}
              scope={match}
            />
          ) : whole.kind === "routes" && whole.ids.length ? (
            whole.ids.map((id) => <ScopeTag key={id} scope={{ kind: "routes", ids: [id] }} board={board} />)
          ) : (
            <ScopeTag scope={whole} board={board} />
          )}
        </div>
      </div>
      {match && (
        <div className="preview-scope-source">
          {match.kind === "node" && "条件 · "}
          {scopeDetails(match, board).label}
        </div>
      )}
      {locals.length > 3 ? (
        <details>
          <summary>局部范围 · {locals.length}</summary>
          {localTags}
        </details>
      ) : (
        locals.length > 0 && (
          <div className="preview-scope-row">
            <span>局部</span>
            {localTags}
          </div>
        )
      )}
    </section>
  );
}
