// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import SettingForm from "../src/components/SettingForm";
import { blankSetting, nameConflict, matchesSetting, settingColor, settingTypes, type BaseType } from "../src/lib/settings";
import { projectApi, type ProjectDocument } from "../src/lib/project-api";
import { settingPreview, bodyImages } from "../src/lib/settings";
import SettingCard from "../src/components/SettingCard";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => ({ 法器: "item" }) }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const original = {
  id: "a",
  title: "阿禾",
  kind: "setting",
  setting: {
    ...blankSetting(),
    base: "character",
    summary: "守灯人",
    aliases: [
      { name: "小禾", auto: true },
      { name: "父亲", auto: false },
    ],
  },
} as ProjectDocument;
it("reserves titles across types and allows shared search aliases", () => {
  const p = { ...blankSetting(), aliases: [{ name: "父亲", auto: false }] };
  expect(nameConflict([original], "b", "阿禾", p)).toContain("阿禾");
  expect(nameConflict([original], "b", "小禾", p)).toContain("阿禾");
  expect(nameConflict([original], "b", "林远", p)).toBe("");
  p.aliases[0].auto = true;
  expect(nameConflict([original], "b", "林远", p)).toContain("父亲");
  expect(matchesSetting(original, "父亲")).toBe(true);
});
it("saves a custom type with one base, summary, optional aliases and attributes", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <SettingForm
      projectId="p"
      title="林远"
      docs={[original]}
      onTitle={() => {}}
      save={save}
      maxLength={20}
    />,
  );
  const fill = (node: HTMLElement, value: string) => fireEvent.change(node, { target: { value } });
  await screen.findByText("法器 · 物品");
  fill(screen.getByLabelText(/^主类型/), "new");
  fill(screen.getByLabelText(/^新类型名称/), "神明");
  fill(screen.getByLabelText(/^继承功能/), "character");
  fill(screen.getByLabelText(/^简短介绍/), "  海神  ");
  fireEvent.click(screen.getByText("添加别名"));
  fill(screen.getByLabelText("别名"), "父亲");
  expect((screen.getByLabelText("自动关联") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByText("添加属性"));
  fill(screen.getByLabelText("属性名"), "故乡");
  fill(screen.getByLabelText("属性值"), "潮汐镇");
  fireEvent.click(screen.getByText("创建设定"));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      base: "character",
      custom: "神明",
      summary: "海神",
      aliases: [{ name: "父亲", auto: false }],
      attributes: [{ key: "故乡", value: "潮汐镇" }],
    }),
  );
});

it("uses distinct base colors, a shared custom default and per-type project overrides", () => {
  const p = original.setting!;
  const bases = Object.keys(settingTypes) as BaseType[];
  const fixed = bases.map((base) => settingColor({ ...p, base }));
  expect(new Set(fixed).size).toBe(bases.length);
  expect(settingColor()).toBe(settingColor(blankSetting()));
  const pilot = { ...p, custom: "引航员" };
  expect(settingColor(pilot)).toBe("violet");
  expect(fixed).not.toContain("violet");
  const colors = new Map([["引航员", "teal"]] as const);
  expect(settingPreview({ ...original, setting: pilot }, pictures, 180, colors).card?.color).toBe("teal");
  expect(settingColor({ ...pilot, custom: "守灯人" }, colors)).toBe("violet");
  expect(settingColor(p, colors)).toBe("blue");
});

it("edits color only for the selected custom type and submits it separately from the document profile", async () => {
  const { save } = form(original);
  await screen.findByText("法器 · 物品");
  const select = screen.getByLabelText(/^主类型/);
  expect(screen.queryByRole("radiogroup")).toBeNull();
  fireEvent.change(select, { target: { value: "custom:法器" } });
  fireEvent.click(screen.getByLabelText("红色"));
  fireEvent.change(select, { target: { value: "new" } });
  expect(screen.getByLabelText<HTMLInputElement>("紫色（默认）").checked).toBe(true);
  fireEvent.change(screen.getByLabelText(/^新类型名称/), { target: { value: "引航员" } });
  fireEvent.click(screen.getByLabelText("青色"));
  await waitFor(() => expect(screen.getByText<HTMLButtonElement>("保存设定").disabled).toBe(false));
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...original.setting, base: "item", custom: "引航员" }, "teal"));
});

it("retains a draft after a save error and explains automatic alias conflicts", async () => {
  const save = vi.fn().mockRejectedValue(new Error("VERSION_CONFLICT"));
  render(
    <SettingForm
      projectId="p"
      title="林远"
      docs={[original]}
      onTitle={() => {}}
      save={save}
      maxLength={20}
    />,
  );
  await screen.findByText("法器 · 物品");
  const intro = screen.getByLabelText(/^简短介绍/) as HTMLTextAreaElement;
  fireEvent.change(intro, { target: { value: "  " } });
  fireEvent.click(screen.getByText("创建设定"));
  expect(screen.getByRole("alert").textContent).toContain("简短介绍");
  fireEvent.change(intro, { target: { value: "阿禾的父亲" } });
  fireEvent.click(screen.getByText("添加别名"));
  fireEvent.change(screen.getByLabelText("别名"), { target: { value: "小禾" } });
  fireEvent.click(screen.getByText("创建设定"));
  expect(screen.getByRole("alert").textContent).toContain("阿禾");
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("别名"), { target: { value: "父亲" } });
  fireEvent.click(screen.getByText("创建设定"));
  expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
  expect(intro.value).toBe("阿禾的父亲");
});

const pictures = new Map([
  ["cover", "asset://project/cover.png"],
  ["img", "asset://project/img.png"],
]);
const image = { type: "image", attrs: { assetId: "img", src: "asset://other/old.png" } };
const withImages: ProjectDocument = {
  ...original,
  content: JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "正文第一段" }] },
      image,
      {
        type: "blockquote",
        content: [image, { type: "image", attrs: { src: "https://example.org/scene.jpg" } }],
      },
      { type: "image", attrs: { src: "file:///missing.png", assetId: "missing" } },
    ],
  }),
  setting: {
    ...original.setting!,
    coverAssetId: "cover",
    attributes: [
      { key: "年龄", value: "19", showOnHover: true },
      { key: "结局", value: "隐藏信息" },
    ],
  },
};
function form(doc: ProjectDocument = withImages) {
  const save = vi.fn().mockResolvedValue(undefined);
  const onImported = vi.fn();
  render(
    <SettingForm
      projectId="p"
      doc={doc}
      title={doc.title}
      docs={[doc]}
      sources={pictures}
      onTitle={() => {}}
      onImported={onImported}
      save={save}
      maxLength={20}
    />,
  );
  return { save, onImported };
}
function detachedSetting(custom: string, base: BaseType): ProjectDocument {
  return {
    ...original, kind: "note", setting: { ...blankSetting(), summary: "守灯人", custom, base },
    recovery: { kind: "setting", sourceDocumentId: "old", detached: true, missingImages: 0 },
  };
}

it("keeps the recovered custom type selected and marks it for creation only if missing", async () => {
  const draft = detachedSetting("引航员", "character");
  const { save } = form(draft);
  const select = screen.getByLabelText<HTMLSelectElement>(/^主类型/);
  expect(select.value).toBe("custom:引航员");
  await screen.findByText("法器 · 物品");
  expect(select.selectedOptions[0].textContent).toContain("引航员 · 人物");
  expect(select.selectedOptions[0].textContent).toContain("转正时创建");
  fireEvent.change(select, { target: { value: "place" } });
  fireEvent.change(select, { target: { value: "custom:引航员" } });
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith(draft.setting));
});

it("reuses an existing project type without offering to recreate it", async () => {
  const draft = detachedSetting("法器", "item");
  const { save } = form(draft);
  const select = screen.getByLabelText<HTMLSelectElement>(/^主类型/);
  await waitFor(() => expect(select.selectedOptions[0].textContent).toBe("法器 · 物品"));
  expect(select.querySelectorAll('[value="custom:法器"]')).toHaveLength(1);
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith(draft.setting));
});

it("requires an explicit choice when the project defines a different base for a recovered type", async () => {
  const { save } = form(detachedSetting("法器", "character"));
  const select = screen.getByLabelText<HTMLSelectElement>(/^主类型/);
  await screen.findByText("法器 · 物品");
  expect(select.selectedOptions[0].textContent).toContain("法器 · 人物");
  expect(screen.getByRole("alert").textContent).toContain("物品");
  fireEvent.click(screen.getByText("保存设定"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: "custom:法器" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ custom: "法器", base: "item" })));
});

it("shows the profile instead of body excerpts, omits unselected fields and falls back on legacy documents", () => {
  const { card, parts } = settingPreview(withImages, pictures, 180);
  expect(parts).toEqual([]);
  const view = render(<SettingCard card={card!} x={1000} y={900} />);
  const tooltip = screen.getByRole("tooltip");
  for (const s of ["人物", "阿禾", "小禾", "守灯人", "年龄", "19"]) expect(tooltip.textContent).toContain(s);
  for (const s of ["正文第一段", "结局", "隐藏信息"]) expect(tooltip.textContent).not.toContain(s);
  expect(screen.getByAltText("设定封面").getAttribute("src")).toBe(pictures.get("cover"));
  fireEvent.error(screen.getByAltText("设定封面"));
  expect(screen.queryByRole("img")).toBeNull();
  view.rerender(<SettingCard card={settingPreview(withImages, new Map(), 2).card!} x={10} y={10} />);
  expect(tooltip.textContent).toContain("守灯…");
  expect(screen.queryByRole("img")).toBeNull();
  const legacy = settingPreview({ ...withImages, setting: undefined }, pictures, 180);
  expect(legacy.card).toBeUndefined();
  expect(legacy.text).toBe("正文第一段");
  expect(legacy.parts[1].type).toBe("image");
});
it("preserves existing covers and caps hover attributes at four without dropping hidden values", async () => {
  const attrs = Array.from({ length: 5 }, (_, i) => ({
    key: "属性" + i,
    value: String(i),
    showOnHover: i < 4,
  }));
  const { save } = form({ ...withImages, setting: { ...withImages.setting!, attributes: attrs } });
  await screen.findByText("法器 · 物品");
  const toggles = screen.getAllByLabelText<HTMLInputElement>("悬浮显示");
  expect(toggles[4].disabled).toBe(true);
  fireEvent.click(toggles[0]);
  expect(toggles[4].disabled).toBe(false);
  fireEvent.click(toggles[4]);
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const saved = save.mock.calls[0][0];
  expect(saved.coverAssetId).toBe("cover");
  expect(saved.attributes).toHaveLength(5);
  expect(
    settingPreview({ ...withImages, setting: saved }, pictures, 180).card!.attributes.map((a) => a.value),
  ).toEqual(["1", "2", "3", "4"]);
});
it("selects a deduplicated body image by asset id, without reimport or modifying content", async () => {
  expect(bodyImages(withImages.content, pictures)).toEqual([
    { assetId: "img", src: pictures.get("img") },
    { src: "https://example.org/scene.jpg" },
  ]);
  const { save, onImported } = form();
  await screen.findByText("法器 · 物品");
  fireEvent.click(screen.getByText("从正文选取"));
  fireEvent.click(screen.getByLabelText("选择正文图片 1"));
  expect(screen.getByAltText("设定封面").getAttribute("src")).toBe(pictures.get("img"));
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...withImages.setting, coverAssetId: "img" }));
  expect(onImported).not.toHaveBeenCalled();
});
it("can remove a cover without deleting the body image", async () => {
  const { save } = form();
  await screen.findByText("法器 · 物品");
  fireEvent.click(screen.getByText("移除封面"));
  expect(screen.queryByAltText("设定封面")).toBeNull();
  expect(screen.getByText("从正文选取")).toBeTruthy();
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0].coverAssetId).toBeUndefined();
});
it("downloads a selected online picture only on save and keeps the draft after an import error", async () => {
  const remote = vi
    .spyOn(projectApi, "importRemoteImage")
    .mockRejectedValueOnce(new Error("下载失败"))
    .mockResolvedValue({ id: "copy", path: "project/copy.jpg" });
  const { save, onImported } = form();
  await screen.findByText("法器 · 物品");
  fireEvent.click(screen.getByText("从正文选取"));
  fireEvent.click(screen.getByLabelText("选择正文图片 2"));
  expect(remote).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存设定"));
  expect((await screen.findByRole("alert")).textContent).toContain("下载失败");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...withImages.setting, coverAssetId: "copy" }));
  expect(remote).toHaveBeenCalledWith("p", "https://example.org/scene.jpg");
  expect(onImported).toHaveBeenCalledWith({ id: "copy", path: "project/copy.jpg" });
});
it("defers local imports until save and reuses the asset after a failed save", async () => {
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:photo";
      static revokeObjectURL = revoke;
    },
  );
  const local = vi
    .spyOn(projectApi, "importImageBytes")
    .mockResolvedValue({ id: "img", path: "project/img.png" });
  const { save } = form();
  save.mockRejectedValueOnce(new Error("VERSION_CONFLICT"));
  await screen.findByText("法器 · 物品");
  const input = screen.getByLabelText("选择本地封面");
  fireEvent.change(input, { target: { files: [new File(["x"], "x.txt")] } });
  expect(screen.getByRole("alert").textContent).toContain("20 MB");
  const file = Object.assign(new File(["img"], "IMG.PNG"), {
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  });
  fireEvent.change(input, { target: { files: [file] } });
  expect(local).not.toHaveBeenCalled();
  expect(screen.getByAltText("设定封面").getAttribute("src")).toBe("blob:photo");
  fireEvent.click(screen.getByText("保存设定"));
  expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
  expect(screen.getByAltText("设定封面").getAttribute("src")).toBe(pictures.get("img"));
  expect(revoke).toHaveBeenCalledWith("blob:photo");
  fireEvent.click(screen.getByText("保存设定"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(local).toHaveBeenCalledWith("p", [1, 2, 3], "png");
  expect(local).toHaveBeenCalledOnce();
  expect(save).toHaveBeenLastCalledWith({ ...withImages.setting, coverAssetId: "img" });
});
