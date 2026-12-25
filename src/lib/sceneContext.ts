import type { JSONContent } from "@tiptap/core";
import { snapshot, timeMoments, worldOf, type Change, type RecordAt } from "./relations";
import { manuscript, type Scene, type SceneRange } from "./scenes";
import type { ProjectDocument } from "./project-api";
import { roles, type Board } from "./timeline";
import type { Times } from "./storyTime";
import type { Review } from "./reviews";
import { sourceBlock } from "./sourceText";

export function sceneDetails(doc: ProjectDocument, r: SceneRange, board?: Board, reviews: Review[] = []) {
  const blocks = manuscript(doc.content).content ?? [];
  const text = blocks.map(sourceBlock);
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
        if (s.documentId === doc.id && (!s.state || s.state === "current") && contains(s.excerpt)) via.add(roles[s.role]);
      if (!via.size && r.scene.events?.includes(e.id)) via.add("计划");
      return via.size ? [{ id: e.id, title: e.title, via: [...via].join("、") }] : [];
    });
  const threads = reviews.filter((t) => t.documentId === doc.id && contains(t.excerpt));
  return { passage, mentions, anchors, flags, events, threads };
}

// Events select the information to inspect, never the time of acquisition.
// The caller supplies the telling position and its independently projected route.
export function povCheck(s: Pick<Scene, "view" | "pov">, b: Board, times: Times, events: Set<string>,
  original = b, resolved?: ReturnType<typeof snapshot>) {
  if (s.view !== "limited" || !s.pov) return [];
  const linked = worldOf(b).secrets.filter((secret) => secret.eventIds.some((id) => events.has(id)));
  if (!linked.length) return [];
  const moments = timeMoments(times);
  const uncertain = !times.size || b.orderWarning || moments.some(t => t.uncertain);
  const state = uncertain ? null : resolved ?? snapshot(b, moments);
  const mine = (f: Change) => f.kind === "knowledge" && f.subject === s.pov;
  const conflicts = new Set<string>(), pending = new Set<string>();
  const unknown = new Set(b.uncertainEvents);
  if (state && (state.conflicts.size || unknown.size)) {
    for (const e of original.events) {
      for (const f of e.changes ?? []) {
        if (!mine(f) || !f.target) continue;
        if (state.conflicts.has(f.id)) conflicts.add(f.target);
        if (unknown.has(e.id)) pending.add(f.target);
      }
    }
  }
  const current = new Map<string, RecordAt>();
  for (const row of state?.now.values() ?? []) {
    if (mine(row.fact) && row.fact.target) {
      if (current.has(row.fact.target)) conflicts.add(row.fact.target);
      current.set(row.fact.target, row);
    }
  }
  return linked.map((secret) => {
    const item = current.get(secret.id);
    const reason = !state ? "讲述时间待确定" : pending.has(secret.id) ? "相关事件条件未定"
      : conflicts.has(secret.id) ? "依据冲突" : item?.warning;
    const label = reason ? "待核对" : !item ? "无知情记录" : item.fact.ended ? "记录已结束"
      : item.fact.value === "知情" ? "已知情" : "仅有线索";
    return { id: secret.id, title: secret.title, label, reason, evidence: item,
      eventIds: secret.eventIds.filter(id => events.has(id)) };
  });
}
