import { Node, type JSONContent, type Editor } from "@tiptap/core";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { invoke, type ProjectDocument } from "./project-api";

export type Phase = "setup" | "payoff";
export type Plan = {
  id: string;
  phase: Phase;
  title: string;
  note?: string;
  stage?: boolean;
  setupIds?: string[] | null;
  routeIds?: string[];
  leaves?: { routeId: string; reason?: string }[];
  settingId?: string;
  eventId?: string;
  secretId?: string;
};
export type Token = {
  targetId: string;
  tokenId: string;
  title: string;
  phase: Phase;
  planId?: string | null;
  setupIds?: string[] | null;
  stage?: boolean;
};
export type Hit = Token & { documentId: string; excerpt: string; index: number };
export type Row = {
  key: string;
  documentId: string;
  tokenId: string;
  phase: Phase;
  status?: "open" | "resolved" | "deferred" | "review" | "stage";
  issue?: string;
  repeat?: boolean;
  automatic?: boolean;
  stage?: boolean;
  setupIds?: string[];
  reason?: string;
};
export type Report = {
  items: Row[];
  status: "absent" | "resolved" | "open" | "deferred" | "incomplete" | "review";
  pending: number;
  resolved: number;
  deferred: number;
};
export type Reports = { incomplete: boolean; routeId?: string; reports: Record<string, Report> };
export const flagReport = (projectId: string, request: object) =>
  invoke<Reports>("flag_report", { projectId, request });
export const newId = () => crypto.randomUUID();
export const planTitle = (p: Plan) =>
  p.title || p.note?.slice(0, 24) || (p.phase === "setup" ? "未命名铺垫" : "未命名回收");
export const phaseName = (p: { phase: Phase; stage?: boolean }) =>
  p.phase === "setup" ? "铺垫" : p.stage ? "阶段回收" : "最终回收";

export function readPlans(content: string): Plan[] {
  try {
    return (JSON.parse(content).content ?? [])
      .filter((n: JSONContent) => n.type === "flagPlan" && n.attrs?.id)
      .map((n: JSONContent) => n.attrs);
  } catch {
    return [];
  }
}
export function occurrences(documentId: string, content: string, through = Infinity): Hit[] {
  const hits: Hit[] = [];
  function visit(n: JSONContent, pos: number, context: string): number {
    if (pos <= through)
      for (const mark of [n, ...(n.marks ?? [])]) {
        if (mark.type !== "flagToken" && mark.type !== "flagReference") continue;
        const a = mark.attrs;
        if (a?.targetId)
          hits.push({
            ...a,
            targetId: a.targetId,
            phase: a.phase === "payoff" ? "payoff" : "setup",
            tokenId: a.tokenId ?? "",
            title: a.title ?? "",
            documentId,
            index: hits.length,
            excerpt: context,
          });
      }
    if (n.type === "text") return pos + (n.text?.length ?? 0);
    if (
      ["image", "timeAnchor", "storyCue", "flagToken", "hardBreak", "horizontalRule"].includes(n.type ?? "")
    )
      return pos + 1;
    let excerpt = "";
    if (
      through === Infinity &&
      n.content?.some((c) => c.type === "flagToken" || c.marks?.some((m) => m.type === "flagReference"))
    ) {
      excerpt = n.content
        .map((c) => c.text ?? (c.type === "flagToken" ? "⚑" : ""))
        .join("")
        .trim()
        .slice(0, 100);
    }
    return (n.content ?? []).reduce((p, c) => visit(c, p, excerpt), pos + 1) + 1;
  }
  try {
    visit(JSON.parse(content), -1, "");
  } catch {
    /* Unstructured legacy text. */
  }
  return hits;
}
const cache = new WeakMap<ProjectDocument, Hit[]>();
export function markers(docs: ProjectDocument[], targetId?: string) {
  return docs.flatMap((d) => {
    if (d.kind !== "body") return [];
    let rows = cache.get(d);
    if (!rows) {
      rows = occurrences(d.id, d.content);
      cache.set(d, rows);
    }
    return targetId ? rows.filter((r) => r.targetId === targetId) : rows;
  });
}
export const FlagPlan = Node.create({
  name: "flagPlan",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return Object.fromEntries(
      [
        "id",
        "phase",
        "title",
        "note",
        "stage",
        "setupIds",
        "routeIds",
        "leaves",
        "eventId",
        "settingId",
        "secretId",
      ].map((k) => [
        k,
        {
          default: null,
          parseHTML: (el: HTMLElement) => {
            try {
              return JSON.parse(el.getAttribute("data-plan") ?? "{}")[k] ?? null;
            } catch {
              return null;
            }
          },
          rendered: false,
        },
      ]),
    );
  },
  parseHTML() {
    return [{ tag: "div[data-flag-plan]" }];
  },
  renderHTML({ node }) {
    const p = node.attrs as Plan;
    return [
      "div",
      {
        "data-flag-plan": p.id,
        "data-plan": JSON.stringify(p),
        class: "fp-block is-" + p.phase,
        contenteditable: "false",
      },
      [
        "div",
        { class: "fp-heading" },
        ["span", {}, phaseName(p)],
        ["strong", {}, planTitle(p)],
        ["small", {}, "编辑"],
      ],
      ...(p.note ? [["div", { class: "fp-note" }, p.note]] : []),
      [
        "small",
        {},
        [
          p.phase === "payoff"
            ? p.setupIds == null
              ? "自动对应"
              : p.setupIds.length
                ? "对应 " + p.setupIds.length + " 处铺垫"
                : "待指定铺垫"
            : "",
          p.routeIds?.length ? "指定 " + p.routeIds.length + " 条路线" : "通用",
          p.leaves?.length ? "有意留白" : "",
          p.eventId ? "已关联事件" : "",
          p.settingId ? "已关联设定" : "",
          p.secretId ? "关联秘密" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ],
    ];
  },
});

function flagId(n: PMNode) {
  return n.type.name === "flagPlan" ? n.attrs.id : n.type.name === "flagToken" ? n.attrs.tokenId : null;
}

// ProseMirror also calls transformPasted for drops inside the same editor.
// A move keeps existing external links. A cut is consumed once and only when
// those IDs really left the document (the author may have undone the cut).
export function flagClipboard() {
  const cut = new Set<string>();
  let moving = false;
  return {
    cut(slice: Slice) {
      cut.clear();
      slice.content.descendants((n) => {
        const id = flagId(n);
        if (id) cut.add(id);
      });
    },
    drop(copy: boolean) {
      moving = !copy;
    },
    paste(slice: Slice, doc: PMNode, allowPlans: boolean, dragging: boolean) {
      if (dragging && moving) return slice;
      if (!dragging && cut.size) {
        doc.descendants((n) => {
          const id = flagId(n);
          if (id) cut.delete(id);
        });
        const pasted = copyFlags(slice, allowPlans, cut);
        cut.clear();
        return pasted;
      }
      return copyFlags(slice, allowPlans);
    },
  };
}

// Assign fresh identities to a copied group, keeping references inside the
// pasted group together. Existing plan references outside the group survive.
export function copyFlags(slice: Slice, allowPlans: boolean, keep?: ReadonlySet<string>) {
  const ids = new Map<string, string>();
  slice.content.descendants((n) => {
    const id = flagId(n);
    if (id) ids.set(id, keep?.has(id) ? id : newId());
  });
  function remap(f: Fragment): Fragment {
    const out: PMNode[] = [];
    f.forEach((n) => {
      const plan = n.type.name === "flagPlan";
      if (plan && !allowPlans) return;
      if (plan || n.type.name === "flagToken") {
        const a = { ...n.attrs },
          key = plan ? "id" : "tokenId";
        a[key] = ids.get(a[key]) ?? newId();
        if (a.planId) a.planId = ids.get(a.planId) ?? a.planId;
        if (a.setupIds) a.setupIds = a.setupIds.map((id: string) => ids.get(id) ?? id);
        out.push(n.type.create(a, undefined, n.marks));
      } else out.push(n.isLeaf ? n : n.copy(remap(n.content)));
    });
    return Fragment.fromArray(out);
  }
  return new Slice(remap(slice.content), slice.openStart, slice.openEnd);
}
export function savePlan(editor: Editor, p: Plan, existing: boolean) {
  const { state } = editor;
  if (existing) {
    let pos = -1;
    state.doc.forEach((n, i) => {
      if (n.type.name === "flagPlan" && n.attrs.id === p.id) pos = i;
    });
    if (pos < 0) return false;
    editor.view.dispatch(state.tr.setNodeMarkup(pos, undefined, p));
    return true;
  }
  const s = state.selection;
  const at = s.$from.depth ? s.$from.after(1) : s.to;
  return editor.chain().focus().insertContentAt(at, { type: "flagPlan", attrs: p }).run();
}
export function insertMarker(editor: Editor, attrs: Token, scope: "left" | "right" | "chapter" = "left") {
  const { state } = editor;
  const { $from } = state.selection;
  const node = scope === "right" ? $from.nodeAfter : $from.nodeBefore;
  const local =
    scope === "chapter"
      ? undefined
      : (node?.marks.find((m) => m.type.name === "storyRoute") ??
        (!node ? $from.nodeAfter?.marks.find((m) => m.type.name === "storyRoute") : undefined));
  return editor
    .chain()
    .focus()
    .insertContentAt($from.pos, { type: "flagToken", attrs, marks: local ? [local.toJSON()] : [] })
    .run();
}

const routeMemory = new Map<string, string>();
export const flagRoute = (project: string, flag: string) => routeMemory.get(project + "/" + flag);
export function rememberFlagRoute(project: string, flag: string, route: string) {
  routeMemory.set(project + "/" + flag, route);
}

// A legacy mark belongs to text. Give it an identity only when the author
// explicitly edits this occurrence, leaving that text and its formatting intact.
export function replaceMarker(editor: Editor, hit: Hit, attrs: Token) {
  const { state } = editor;
  let index = 0;
  let matched = false;
  const tr = state.tr;
  state.doc.descendants((node, pos) => {
    if (matched) return false;
    if (node.type.name === "flagToken" && index++ === hit.index) {
      if (node.attrs.targetId === hit.targetId && (node.attrs.tokenId ?? "") === hit.tokenId) {
        tr.setNodeMarkup(pos, undefined, attrs);
        matched = true;
      }
      return false;
    }
    for (const mark of node.marks) {
      if (mark.type.name !== "flagReference" || index++ !== hit.index) continue;
      if (!node.isText || mark.attrs.targetId !== hit.targetId || hit.tokenId) return false;
      const end = pos + node.nodeSize;
      tr.removeMark(pos, end, mark);
      tr.insert(
        end,
        state.schema.nodes.flagToken.create(
          attrs,
          null,
          node.marks.filter((m) => m.type.name === "storyRoute"),
        ),
      );
      matched = true;
      return false;
    }
    return true;
  });
  if (matched) editor.view.dispatch(tr);
  return matched;
}
