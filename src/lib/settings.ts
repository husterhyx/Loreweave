import { linkPreview } from "./workspace";
import type { ProjectDocument } from "./project-api";

export const settingTypes = {
  general: "通用",
  character: "人物",
  place: "地点",
  group: "组织与群体",
  item: "物品",
  concept: "规则与概念",
};
export type BaseType = keyof typeof settingTypes;
export const typePalette = {
  violet: "紫色（默认）",
  blue: "蓝色",
  teal: "青色",
  green: "绿色",
  amber: "金色",
  orange: "橙色",
  rose: "红色",
  pink: "粉色",
  slate: "灰色",
};
export type TypeColor = keyof typeof typePalette;
export type TypeColors = ReadonlyMap<string, TypeColor>;
const baseColors: Record<BaseType, TypeColor> = {
  general: "slate",
  character: "blue",
  place: "green",
  group: "orange",
  item: "amber",
  concept: "rose",
};
export function settingColor(p?: SettingProfile, colors?: TypeColors): TypeColor {
  if (p?.custom) return colors?.get(p.custom.trim()) ?? "violet";
  return baseColors[p?.base ?? "general"];
}
export type SettingProfile = {
  base: BaseType;
  custom: string;
  summary: string;
  aliases: { name: string; auto: boolean }[];
  attributes: { key: string; value: string; showOnHover?: boolean }[];
  coverAssetId?: string;
};
export const MAX_HOVER_ATTRIBUTES = 4;

export type BodyImage = { src: string; assetId?: string };
export function bodyImages(content: string, sources: ReadonlyMap<string, string>): BodyImage[] {
  const unique = new Map<string, BodyImage>();
  type Node = { type?: string; attrs?: { assetId?: string; src?: string }; content?: Node[] };
  function visit(node: Node) {
    if (node.type === "image") {
      const { assetId, src } = node.attrs ?? {};
      const local = assetId && sources.get(assetId);
      if (local) unique.set(local, { src: local, assetId });
      else if (!assetId && typeof src === "string" && /^https?:\/\//i.test(src)) unique.set(src, { src });
    }
    if (Array.isArray(node.content)) node.content.forEach(visit);
  }
  try {
    visit(JSON.parse(content));
  } catch {
    return [];
  }
  return [...unique.values()];
}
export const blankSetting = (): SettingProfile => ({
  base: "general",
  custom: "",
  summary: "",
  aliases: [],
  attributes: [],
});
export function typeLabel(doc: ProjectDocument) {
  return doc.setting?.custom || settingTypes[doc.setting?.base ?? "general"];
}

// Older projects allowed an untyped document as a scene POV. Keep that
// selection editable, but do not use it to query structured knowledge.
export function povProblem(doc?: ProjectDocument): string | undefined {
  if (!doc || doc.kind !== "setting") return "原视角设定已失效，请重新选择人物。";
  if (!doc.setting) return "尚未填写人物资料。请在原设定中选择人物类型并补充简介。";
  if (doc.setting.base === "character") return;
  if (doc.setting.base === "group") return "群体可在关系中心查询知情情况。本场视角请选择具体人物。";
  return "当前类型为「" + typeLabel(doc) + "」，请重选人物或核对原设定类型。";
}
export function settingText(doc: ProjectDocument) {
  const p = doc.setting;
  return p
    ? [
        typeLabel(doc),
        p.summary,
        ...p.aliases.map((a) => a.name),
        ...p.attributes.map((a) => a.key + " " + a.value),
      ].join(" ")
    : "";
}
export function matchesSetting(doc: ProjectDocument, query: string) {
  return (doc.title + " " + settingText(doc)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}
export function nameConflict(docs: ProjectDocument[], id: string, title: string, p?: SettingProfile) {
  const names = new Map([[title, true]]);
  for (const a of p?.aliases ?? []) {
    if (names.has(a.name)) return "「" + a.name + "」已经在当前设定中使用";
    names.set(a.name, a.auto);
  }
  for (const d of docs) {
    if (d.kind !== "setting" || d.id === id) continue;
    for (const a of [{ name: d.title, auto: true }, ...(d.setting?.aliases ?? [])]) {
      if (names.has(a.name) && (names.get(a.name) || a.auto))
        return "「" + a.name + "」与设定《" + d.title + "》冲突，请更名或关闭对应别名的自动关联。";
    }
  }
  return "";
}

export function settingPreview(doc: ProjectDocument, sources: ReadonlyMap<string, string>, limit: number, colors?: TypeColors) {
  const p = doc.setting;
  if (!p) return { ...linkPreview(doc, limit), card: undefined };
  const summary = Array.from(p.summary);
  const text = summary.length > limit ? summary.slice(0, limit).join("").trimEnd() + "…" : p.summary;
  return {
    text,
    parts: [],
    card: {
      name: doc.title,
      type: typeLabel(doc),
      color: settingColor(p, colors),
      cover: p.coverAssetId ? sources.get(p.coverAssetId) : undefined,
      aliases: p.aliases.map((a) => a.name).join("、"),
      summary: text,
      attributes: p.attributes.filter((a) => a.showOnHover).slice(0, MAX_HOVER_ATTRIBUTES),
    },
  };
}
export type SettingCardData = NonNullable<ReturnType<typeof settingPreview>["card"]>;
