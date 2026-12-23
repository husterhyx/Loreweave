// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import ReleaseNotes from "../src/components/ReleaseNotes";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(notes: string, onError = vi.fn()) {
  return render(<ReleaseNotes notes={notes} version="2.0.1" onError={onError} />).container;
}

it("renders the published release file and sends a download link to the browser only on click", () => {
  vi.mocked(openUrl).mockResolvedValue(undefined);
  const notes = show(readFileSync("docs/releases/2.0.1.md", "utf8"));
  expect(notes.querySelector("h1")).toBeNull();
  expect(screen.getByRole("heading", { name: "以后如何升级", level: 2 })).toBeTruthy();
  expect(notes.querySelector("strong")?.textContent).toContain("请手动运行一次安装包");
  expect(notes.querySelectorAll("ol li")).toHaveLength(3);
  expect(notes.querySelectorAll("ul li")).toHaveLength(4);
  expect(openUrl).not.toHaveBeenCalled();
  expect(fireEvent.click(screen.getByRole("link", { name: "Windows x64 安装包" }))).toBe(false);
  expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://github.com/husterhyx/Loreweave/releases/download/v2.0.1/Loreweave_2.0.1_x64-setup.exe");
});

it("keeps other headings, plain lines, tables, tasks, quotes and code", () => {
  const notes = show([
    "# 升级须知", "", "第一行", "第二行", "", "> `备份`", "", "- [x] 已修复", "",
    "| 版本 | 变更 |", "| --- | --- |", "| 2.0.1 | 更新 |", "", "```", "<example>", "```",
  ].join("\n"));
  expect(notes.querySelector("h1")?.textContent).toBe("升级须知");
  expect(notes.querySelector("p")?.textContent).toBe("第一行\n第二行");
  expect(notes.querySelector("blockquote code")?.textContent).toBe("备份");
  expect(screen.getByRole<HTMLInputElement>("checkbox", { checked: true }).disabled).toBe(true);
  expect(screen.getByRole("cell", { name: "更新" })).toBeTruthy();
  expect(notes.querySelector("pre code")?.textContent).toContain("<example>");
});

it("never embeds remote media, raw HTML or links with unsafe destinations", () => {
  const notes = show([
    "![截图](https://example.org/image.png)", '[脚本](javascript:alert%281%29) [本地](file:///C:/a)',
    "[内嵌](data:text/html,html) [相对](../readme) [冒充](https://github.com@example.org/)",
    "", '<img src="https://example.org/raw.png" onerror="alert(1)">', "", "<script>alert(1)</script>",
  ].join("\n"));
  expect(notes.querySelector("a, img, script")).toBeNull();
  expect(notes.textContent).toContain("截图");
  expect(notes.textContent).toContain("本地");
  expect(openUrl).not.toHaveBeenCalled();
});

it("reports a failure to open an external link", async () => {
  vi.mocked(openUrl).mockRejectedValueOnce(new Error("unavailable"));
  const onError = vi.fn();
  show("https://example.org/releases", onError);
  fireEvent.click(screen.getByRole("link"));
  await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("无法打开浏览器")));
});
