// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import catalog from "../src/lib/icon-catalog.json";
import { glyphs } from "../src/lib/icon-glyphs";
import { DocumentIconPicker } from "../src/components/DocumentIcons";
import TypePalette from "../src/components/ColorPalette";
import type { ProjectDocument } from "../src/lib/project-api";

afterEach(() => { cleanup(); localStorage.clear(); });

it("renders all catalog icons and supports keywords, recents, independent colors and a typed reset", () => {
  expect(catalog.icons).toHaveLength(224);
  expect(new Set(catalog.icons.map(i => i.group)).size).toBe(14);
  expect(Object.keys(glyphs).sort()).toEqual(catalog.icons.map(i => i.id).sort());
  const doc = { id: "d", icon: "gem", iconColor: "#ef9a9a", kind: "setting", setting: { base: "place" } } as ProjectDocument;
  const change = vi.fn(), close = vi.fn(), anchor = document.createElement("button");
  const open = () => render(<DocumentIconPicker {...{ doc, change, close, anchor }} />);
  const first = open();
  expect(document.querySelectorAll(".lw-icon-grid button svg")).toHaveLength(224);
  const search = screen.getByRole("textbox", { name: "搜索图标" });
  for (const term of ["宝剑", "SWORD"]) {
    fireEvent.change(search, { target: { value: term } });
    fireEvent.click(document.querySelector('.lw-icon-grid button:has(.lucide-sword)')!);
    expect(change).toHaveBeenLastCalledWith({ icon: "sword" });
  }
  expect(screen.getAllByRole("radio")).toHaveLength(16);
  fireEvent.click(screen.getByRole("radio", { name: "金色" }));
  expect(change).toHaveBeenLastCalledWith({ iconColor: "#f2d56b" });
  fireEvent.click(screen.getByText("恢复默认"));
  expect(change).toHaveBeenLastCalledWith({ icon: "map-pin", iconColor: "#d7d4dc" });
  fireEvent.keyDown(search, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
  first.unmount();
  open();
  fireEvent.click(screen.getByText("最近"));
  expect(document.querySelectorAll(".lw-icon-grid button")).toHaveLength(1);
  expect(document.querySelector(".lw-icon-grid .lucide-sword")).toBeTruthy();
  fireEvent.click(screen.getByText("常用"));
  expect(document.querySelectorAll(".lw-icon-grid button")).toHaveLength(24);
});

it("exposes one named swatch per color with the current choice indicated", () => {
  const onChange = vi.fn();
  render(<TypePalette label="时间节点颜色" value="amber" onChange={onChange} />);
  const group = within(screen.getByRole("radiogroup", { name: "时间节点颜色" }));
  expect(group.getAllByRole("radio")).toHaveLength(9);
  expect(group.getByRole("radio", { checked: true })).toBe(group.getByLabelText("金色"));
  fireEvent.click(group.getByLabelText("蓝色"));
  expect(onChange).toHaveBeenCalledWith("blue");
});
