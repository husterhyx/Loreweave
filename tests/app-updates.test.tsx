// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getVersion } from "@tauri-apps/api/app";
import App from "../src/app/App";
import { projectApi, type ProjectDocument } from "../src/lib/project-api";
import { blankSetting } from "../src/lib/settings";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  invoke: async (command: string) => {
    if (command === "list_projects") return [{ id: "p", name: "示例" }];
    if (command === "consume_initial_welcome_state") return false;
    if (command === "project_reviews") return { threads: [], checked: 0 };
    if (command === "project_timeline")
      return {
        clocks: [{ id: "main", name: "故事时间", mode: "free" }],
        events: [],
        pending: [],
        views: [],
        direct: false,
        revision: "1",
        selected: "",
      };
    return [];
  },
}));

const releases = vi.fn();
function release(tag: string) {
  releases.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ tag_name: tag, html_url: "https://github.com/husterhyx/Loreweave/releases" }),
  });
}
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  vi.stubGlobal("fetch", releases);
  vi.mocked(getVersion).mockResolvedValue("1.6.0");
  release("v1.2.0");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
});
async function start() {
  render(<App />);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByTitle("项目管理")).toBeTruthy();
}
function openAbout() {
  fireEvent.click(screen.getByTitle("项目管理"));
  fireEvent.click(screen.getByText(/应用设置/));
  fireEvent.click(screen.getByText("关于与更新"));
}
it("waits for Tauri before comparing an older release on startup", async () => {
  let ready!: (v: string) => void;
  vi.mocked(getVersion).mockImplementation(
    () =>
      new Promise((resolve) => {
        ready = resolve;
      }),
  );
  await start();
  expect(screen.queryByText("发现新版本 1.2.0")).toBeNull();
  expect(releases).not.toHaveBeenCalled();
  openAbout();
  expect(screen.getByText<HTMLButtonElement>("检查更新").disabled).toBe(true);
  await act(async () => ready("1.6.0"));
  expect(releases).toHaveBeenCalledTimes(1);
  expect(screen.getByText<HTMLButtonElement>("检查更新").disabled).toBe(false);
  expect(screen.getByText("Loreweave 1.6.0")).toBeTruthy();
  expect(screen.queryByText(/发现新版本/)).toBeNull();
});

it.each(["v1.6.0", "v1.6.0+build.22", "v1.6.1-beta.1", "not-a-version"])(
  "does not announce %s as a newer official release",
  async (tag) => {
    release(tag);
    await start();
    expect(releases).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/发现新版本/)).toBeNull();
  },
);

it("still announces a newer stable release on startup", async () => {
  release("v1.10.0");
  await start();
  expect(screen.getByText("发现新版本 1.10.0")).toBeTruthy();
  expect(releases).toHaveBeenCalledTimes(1);
});

it("does not check automatically on a development server, but permits manual checks", async () => {
  vi.stubEnv("DEV", true);
  release("v1.7.0");
  await start();
  expect(releases).not.toHaveBeenCalled();
  openAbout();
  await act(async () => {
    fireEvent.click(screen.getByText("检查更新"));
  });
  expect(releases).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".update-notice-overlay")?.textContent).toContain("发现新版本 1.7.0");
});

it("skips version lookup failures without caching a false result, then allows manual retry", async () => {
  vi.mocked(getVersion).mockRejectedValueOnce(new Error("unavailable"));
  await start();
  expect(releases).not.toHaveBeenCalled();
  expect(localStorage.getItem("loreweave.update-check-last-run")).toBeNull();
  openAbout();
  expect(screen.getByText(/未能读取当前应用版本/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByText("检查更新"));
  });
  expect(releases).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Loreweave 1.6.0")).toBeTruthy();
  expect(screen.queryByText(/发现新版本/)).toBeNull();
  expect(screen.getByText(/当前版本 1.6.0 高于最新正式版 1.2.0，无需更新/)).toBeTruthy();
});

it.each(["disabled", "recent"])("respects %s update checks", async (mode) => {
  if (mode === "disabled") localStorage.setItem("loreweave.auto-update-check", "false");
  else localStorage.setItem("loreweave.update-check-last-run", String(Date.now() - 60_000));
  await start();
  expect(releases).not.toHaveBeenCalled();
});

it("keeps the sidebar caption and the same timeline after closing and reopening", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  await start();
  const launch = screen.getByRole("button", { name: "时间线" });
  await act(async () => {
    fireEvent.click(launch);
  });
  fireEvent.click(screen.getByText("参与者对照"));
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  expect(launch.textContent).toBe("时间线");
  await act(async () => {
    fireEvent.click(launch);
  });
  expect(screen.getByText("参与者对照").getAttribute("aria-pressed")).toBe("true");
});

it("keeps the category first and retains the name and setting draft within one create dialog", async () => {
  await start();
  fireEvent.click(screen.getByRole("button", { name: "新建文档" }));
  const changeKind = async (value: string) => {
    await act(async () => fireEvent.change(screen.getByLabelText("文档类别"), { target: { value } }));
    expect(document.querySelector(".lw-setting-form select, .lw-setting-form input")).toBe(
      screen.getByLabelText("文档类别"),
    );
  };
  fireEvent.change(screen.getByPlaceholderText("文档标题"), { target: { value: "海岬" } });
  await changeKind("setting");
  fireEvent.change(screen.getByLabelText(/^主类型/), { target: { value: "place" } });
  fireEvent.change(screen.getByLabelText(/^简短介绍/), { target: { value: "镇北灯塔所在地" } });
  fireEvent.click(screen.getByText("添加属性"));
  fireEvent.change(screen.getByLabelText("属性名"), { target: { value: "坐标" } });
  fireEvent.click(screen.getByLabelText("悬浮显示"));
  for (const kind of ["body", "note", "flag"]) {
    await changeKind(kind);
    expect(screen.getByPlaceholderText<HTMLInputElement>("文档标题").value).toBe("海岬");
  }
  await changeKind("setting");
  expect(screen.getByLabelText<HTMLInputElement>(/^名称/).value).toBe("海岬");
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^简短介绍/).value).toBe("镇北灯塔所在地");
  expect(screen.getByLabelText<HTMLSelectElement>(/^主类型/).value).toBe("place");
  expect(screen.getByLabelText<HTMLInputElement>("属性名").value).toBe("坐标");
  expect(screen.getByLabelText<HTMLInputElement>("悬浮显示").checked).toBe(true);
  fireEvent.click(document.querySelector(".lw-profile-dialog header button")!);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "新建文档" })));
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^简短介绍/).value).toBe("");
  expect(screen.queryByLabelText("属性名")).toBeNull();
});

it.each(["setting", "body", "note", "flag"] as const)(
  "locks %s above the name when creating in a directory",
  async (kind) => {
    vi.spyOn(projectApi, "listDirectories").mockResolvedValue([
      { id: "dir", kind, title: "海湾", sortOrder: 0, documentCount: 0 },
    ]);
    await start();
    fireEvent.contextMenu(screen.getByText("海湾"));
    await act(async () => {
      fireEvent.click(document.querySelector(".directory-context-menu button")!);
    });
    const select = screen.getByLabelText<HTMLSelectElement>("文档类别");
    expect(select.disabled).toBe(true);
    expect(select.value).toBe(kind);
    expect(document.querySelector(".lw-setting-form select, .lw-setting-form input")).toBe(select);
  },
);

it("keeps the create dialog and draft while a save is in progress or fails", async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(projectApi, "createDocument").mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await start();
  fireEvent.click(screen.getByRole("button", { name: "新建文档" }));
  fireEvent.change(screen.getByPlaceholderText("文档标题"), { target: { value: "海岬" } });
  await act(async () => {
    fireEvent.click(screen.getByText("创建文档"));
  });
  const close = document.querySelector<HTMLButtonElement>(".lw-profile-dialog header button")!;
  expect(close.disabled).toBe(true);
  fireEvent.mouseDown(document.querySelector(".lw-profile-dialog")!);
  await act(async () => reject(new Error("写入失败")));
  expect(close.disabled).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("写入失败");
  expect(screen.getByPlaceholderText<HTMLInputElement>("文档标题").value).toBe("海岬");
});

it("places the timestamp above the profile and applies a saved color to the entire type", async () => {
  localStorage.setItem("lw-setting-view", "type");
  const docs: ProjectDocument[] = ["沈砚", "罗远"].map((title, i) => ({
    id: String(i),
    title,
    kind: "setting",
    content: "",
    directoryId: null,
    icon: "notebook-pen",
    iconColor: "#d7d4dc",
    updatedAt: "2026-12-16 07:56:00",
    sortOrder: i,
    setting: { ...blankSetting(), base: "character", custom: "引航员", summary: "引导船只进港" },
  }));
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue(docs);
  vi.spyOn(projectApi, "listSettingTypeColors").mockResolvedValue({ 引航员: "green" });
  const save = vi.spyOn(projectApi, "saveDocument").mockResolvedValue(docs[0]);
  await start();
  const summary = document.querySelector(".lw-by-type summary")!;
  expect(summary.querySelector("strong")?.textContent).toBe("引航员");
  expect(summary.querySelector("small")?.textContent).toBe("2");
  const edit = document.querySelector<HTMLButtonElement>(".document-heading + .meta + .lw-summary button")!;
  expect(edit.dataset.typeColor).toBe("green");
  await act(async () => edit.click());
  expect(screen.getByLabelText<HTMLInputElement>("绿色").checked).toBe(true);
  fireEvent.click(screen.getByLabelText("青色"));
  expect(edit.dataset.typeColor).toBe("green");
  await act(async () => fireEvent.click(screen.getByText("保存设定")));
  expect(save).toHaveBeenCalledWith("p", docs[0], "teal");
  expect(edit.dataset.typeColor).toBe("teal");
  expect(summary.getAttribute("data-type-color")).toBe("teal");
  fireEvent.mouseEnter(document.querySelector('[data-document-id="1"]')!);
  expect(screen.getByRole("tooltip").querySelector("span")?.dataset.typeColor).toBe("teal");
});
