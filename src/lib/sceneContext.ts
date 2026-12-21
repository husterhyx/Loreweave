import type { JSONContent } from "@tiptap/core";
import { snapshot, timeMoments, worldOf } from "./relations";
import { manuscript, type Scene, type SceneRange } from "./scenes";
import type { ProjectDocument } from "./project-api";
import { roles, type Board } from "./timeline";
import type { Times } from "./storyTime";
import type { Review } from "./reviews";

function prose(node: JSONContent): string {
  if (node.type === "hardBreak") return "\n";
  if (node.type === "image") return "[图片]";
  return node.text ?? node.content?.map(prose).join("") ?? "";
}
export function sceneDetails(doc: ProjectDocument, r: SceneRange, board?: Board, reviews: Review[] = []) {
  const blocks = manuscript(doc.content).content ?? [];
  const text = blocks.map(prose);
  const passage = text.slice(r.start, r.end).join("\n");
  const full = text.join("\n");
  const mentions = new Set<string>(),
    anchors = new Set<string>();
  const flags: { id: string; token: string; phase: string }[] = [];
  function visit(n: JSONContent) {
    if (n.type === "timeAnchor" && n.attrs?.stamp?.eventId) anchors.add(n.attrs.stamp.eventId);
    for (const item of [n, ...(n.marks ?? [])]) {
      const a = item.attrs;
      if (!a?.targetId) continue;
      if (item.type === "documentReference" || item.type === "manualLink") mentions.add(a.targetId);
      if (item.type === "flagToken" || item.type === "flagReference")
        flags.push({
          id: a.targetId,
          token: a.tokenId,
          phase: a.phase === "payoff" ? "回收" : "铺垫",
        });
    }
    n.content?.forEach(visit);
  }
  blocks.slice(r.start, r.end).forEach(visit);
  // A chapter-level reference or a duplicated quote cannot locate a scene.
  const contains = (excerpt: string) =>
    !!excerpt?.trim() && passage.includes(excerpt) && full.indexOf(excerpt) === full.lastIndexOf(excerpt);
  const events = (board?.events ?? [])
    .filter((e) => e.progress !== "discarded")
    .flatMap((e) => {
      const via = new Set<string>();
      if (anchors.has(e.id)) via.add("时间锚点");
      for (const s of e.sources)
        if (s.documentId === doc.id && s.state !== "missing" && contains(s.excerpt)) via.add(roles[s.role]);
      if (!via.size && r.scene.events?.includes(e.id)) via.add("计划");
      return via.size ? [{ id: e.id, title: e.title, via: [...via].join("、") }] : [];
    });
  const threads = reviews.filter((t) => t.documentId === doc.id && contains(t.excerpt));
  return { passage, mentions, anchors, flags, events, threads };
}

// Only check secrets explicitly connected to the depicted events. A mention of
// a character or a planned event is not evidence of a revelation.
export function povCheck(s: Scene, b: Board, times: Times, events: Set<string>) {
  if (s.view !== "limited" || !s.pov) return [];
  const linked = worldOf(b).secrets.filter((secret) => secret.eventIds.some((id) => events.has(id)));
  if (!linked.length) return [];
  const uncertain = !times.size || [...times.values()].some((t) => t.point.warning);
  const state = uncertain ? null : snapshot(b, timeMoments(times));
  return linked.map((secret) => {
    const item = state?.rows.find(
      (r) => r.fact.kind === "knowledge" && r.fact.subject === s.pov && r.fact.target === secret.id,
    );
    const label =
      !state || state.conflicts.size || state.issues.length
        ? "待核对"
        : item?.fact.value === "知情"
          ? "已知情"
          : item
            ? "仅有线索"
            : "无知情记录";
    return { id: secret.id, title: secret.title, label };
  });
}
