import type { ProjectDocument } from "./project-api";
import type { Board, StoryEvent } from "./timeline";
import { chapterScenes, manuscript, sceneTitle } from "./scenes";
import { blankSetting, povProblem, type BaseType } from "./settings";
import { referenceRuns } from "./localChecks";
import { readPlans } from "./flagPlans";
import { categories, worldOf, type Change } from "./relations";

export type Usage = { title: string; reasons: string[]; warning?: boolean };

// A missing next type means the whole selection will be removed. Use document
// ids throughout, including when a directory contains several namesakes.
export function settingDocuments(docs: ProjectDocument[], ids: ReadonlySet<string>, next?: BaseType) {
  const selected = new Map(docs.filter(d => ids.has(d.id)).map(d => [d.id, d]));
  const name = (id: string) => selected.get(id)?.title || id;
  const detail = (id: string, role: string) => ids.size > 1 ? role + " · " + name(id) : role;
  const scenes: Usage[] = [], references: Usage[] = [], plans: Usage[] = [];
  let count = 0, invalid = 0;
  for (const doc of docs) {
    if (doc.recovery || (!next && ids.has(doc.id))) continue;
    if (doc.kind === "body") chapterScenes(doc).forEach(({ scene }, index) => {
      const reasons: string[] = [];
      let warning = false;
      if (scene.view === "limited" && scene.pov && ids.has(scene.pov)) {
        const original = selected.get(scene.pov);
        const changed = original && next ? { ...original, setting: { ...blankSetting(), base: next } } : undefined;
        const problem = povProblem(changed);
        warning = !!problem;
        if (warning) invalid++;
        const outcome = !next ? "删除后需重选人物" : problem
          ? (povProblem(original) ? "仍需核对人物类型" : "变更后需重选人物")
          : "可用作人物视角";
        reasons.push(detail(scene.pov, "限知视角") + " · " + outcome);
      }
      if (scene.place && ids.has(scene.place)) reasons.push(detail(scene.place, "场景地点"));
      for (const id of scene.cast ?? []) if (ids.has(id)) reasons.push(detail(id, "计划出场"));
      if (reasons.length) scenes.push({
        title: doc.title + " · " + sceneTitle({ ...scene, title: scene.title || "" }, index),
        reasons, warning,
      });
    });
    if (doc.kind === "flag") {
      for (const plan of readPlans(doc.content)) {
        if (!plan.settingId || !ids.has(plan.settingId)) continue;
        const phase = plan.phase === "payoff" ? "回收" : "铺垫";
        plans.push({ title: doc.title, reasons: [detail(plan.settingId, phase) + " · " + (plan.title || "未命名计划")] });
      }
    }
    if (!doc.content || (!doc.content.includes("targetId") && !doc.content.includes("\\u"))) continue;
    const refs = referenceRuns(manuscript(doc.content)).filter(r => ids.has(r.id));
    if (!refs.length) continue;
    count += refs.length;
    references.push({
      title: doc.title + " · " + refs.length + " 处",
      reasons: refs.map(r => detail(r.id, r.type === "manualLink" ? "文档链接" : "设定关联") + " · " + r.excerpt),
    });
  }
  return { scenes, invalid, references, count, plans };
}

// These references survive unlinking the text. Only show who is involved,
// without exposing secret contents or attribute values in a deletion dialog.
export function settingFacts(board: Board, ids: ReadonlySet<string>, docs: ProjectDocument[]) {
  const rows: Usage[] = [];
  const world = worldOf(board);
  const names = new Map(docs.map(d => [d.id, d.title]));
  const name = (id: string) => names.get(id) || "设定已失效";
  function add(fact: Change, origin: string) {
    const target = fact.kind === "relation" && fact.target;
    if (!ids.has(fact.subject) && !(target && ids.has(target))) return;
    const role = target ? " → " + name(target) : fact.kind === "attribute" && fact.name ? " · " + fact.name : "";
    rows.push({ title: origin + categories[fact.kind], reasons: [name(fact.subject) + role] });
  }
  for (const fact of world.initial ?? []) add(fact, "初始");
  for (const p of world.pending ?? []) for (const fact of p.items) add(fact, "候选");
  for (const secret of world.secrets ?? []) {
    const linked = secret.settingIds?.filter(id => ids.has(id));
    if (linked?.length) rows.push({ title: "秘密 · " + secret.title, reasons: linked.map(name) });
  }
  return rows;
}

export function settingEvents(board: Board, ids: ReadonlySet<string>, docs: ProjectDocument[]) {
  const result: Usage[] = [];
  const names = new Map(docs.map(d => [d.id, d.title]));
  const seen = new Set<string>(), duplicate = new Set<string>();
  for (const event of board.events ?? []) {
    if (seen.has(event.title)) duplicate.add(event.title);
    seen.add(event.title);
  }
  function add(event: StoryEvent, candidate: boolean) {
    const roles = new Map<string, Set<string>>();
    const use = (id: string | undefined, role: string) => {
      if (!id || !ids.has(id)) return;
      if (!roles.has(id)) roles.set(id, new Set());
      roles.get(id)!.add(role);
    };
    for (const id of event.participantIds ?? []) use(id, "参与者");
    use(event.placeId, "发生地点");
    for (const id of event.documentIds ?? []) use(id, "关联文档");
    for (const source of event.sources ?? []) use(source.documentId, "原文来源");
    for (const change of event.changes ?? []) {
      use(change.subject, categories[change.kind] + "变化");
      // Knowledge targets a secret id, not a setting with the same id.
      if (change.kind === "relation") use(change.target, "关系变化");
    }
    if (roles.size) result.push({
      title: (candidate ? "候选 · " : event.progress === "discarded" ? "已废弃 · " : "") + event.title +
        (!candidate && duplicate.has(event.title) ? " · " + event.id : ""),
      reasons: [...roles].map(([id, labels]) => (ids.size > 1 ? (names.get(id) || id) + " · " : "") + [...labels].join("、")),
    });
  }
  for (const e of board.events ?? []) add(e, false);
  for (const p of board.pending ?? []) add(p.event, true);
  return result;
}
