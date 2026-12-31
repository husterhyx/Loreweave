// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import App from "../src/app/App";
import { projectApi, type ProjectDocument } from "../src/lib/project-api";
import { cloudApi } from "../src/lib/cloud-api";
import { blankSetting } from "../src/lib/settings";
import { initialProfile, libraryApi } from "../src/lib/memory";
import { blank, timelineApi, type Board } from "../src/lib/timeline";
import * as audit from "../src/lib/audit";
import { recoverable } from "../src/lib/workspace";
import type { Editor } from "@tiptap/core";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const updates = vi.hoisted(() => ({ download: vi.fn(), cancel: vi.fn(), install: vi.fn(), enabled: vi.fn() }));
const readBench = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    const forward = (event: Event) => handler({ payload: (event as CustomEvent).detail });
    window.addEventListener(name, forward);
    return () => window.removeEventListener(name, forward);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  Channel: class {},
  invoke: async (command: string, args: unknown) => {
    if (command === "can_install_update") return updates.enabled();
    if (command === "download_update") return updates.download(args);
    if (command === "cancel_update") return updates.cancel();
    if (command === "install_update") return updates.install(args);
    if (command === "list_projects") return [{ id: "p", name: "示例" }];
    if (command === "consume_initial_welcome_state") return false;
    if (command === "mcp_status") return { settings: { enabled: false, port: 12345, projects: {}, allowCreate: false } };
    if (command === "mcp_history") return { items: [] };
    if (command === "flag_report") return { reports: {} };
    if (command === "project_reviews") return { threads: [], checked: 0 };
    if (command === "project_workbench") return readBench() ?? { profile: initialProfile, plans: [] };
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
function release(tag: string, signed = false) {
  releases.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ tag_name: tag, html_url: "https://github.com/husterhyx/Loreweave/releases",
      assets: signed ? [{ name: "latest.json" }] : [] }),
  });
}
beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  vi.stubGlobal("fetch", releases);
  vi.mocked(getVersion).mockResolvedValue("1.6.0");
  vi.mocked(openUrl).mockResolvedValue(undefined);
  updates.enabled.mockResolvedValue(true);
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
  const page = document.querySelector<HTMLElement>(".page-wrap");
  if (page && !page.scrollTo) page.scrollTo = vi.fn();
  expect(screen.getByTitle("项目管理")).toBeTruthy();
}
function openAbout() {
  fireEvent.click(screen.getByTitle("项目管理"));
  fireEvent.click(screen.getByText(/应用设置/));
  fireEvent.click(screen.getByText("关于与更新"));
}
it("keeps project pickers and actions mutually exclusive when opening a new project dialog", async () => {
  await start();
  const picker = document.querySelector<HTMLButtonElement>(".project-select")!;
  const actions = screen.getByTitle("项目管理");
  fireEvent.click(actions);
  fireEvent.click(picker);
  expect(screen.queryByText(/新建项目/)).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("搜索项目"), { target: { value: "示例" } });
  fireEvent.click(actions);
  expect(screen.queryByPlaceholderText("搜索项目")).toBeNull();
  fireEvent.click(screen.getByText(/新建项目/));
  expect(document.activeElement).toBe(screen.getByPlaceholderText("项目名称"));
  expect(document.querySelector(".project-options, .project-management-menu")).toBeNull();
  fireEvent.click(screen.getByText("取消"));
  fireEvent.click(picker);
  expect(screen.getByPlaceholderText<HTMLInputElement>("搜索项目").value).toBe("");
});
it("keeps the new project's automatic memory options when changing the workbench preset", async () => {
  const create = vi.spyOn(projectApi, "createProject").mockResolvedValue({ id: "next", name: "回信" });
  await start();
  fireEvent.click(screen.getByTitle("项目管理"));
  fireEvent.click(screen.getByText(/新建项目/));
  fireEvent.change(screen.getByPlaceholderText("项目名称"), { target: { value: "回信" } });
  fireEvent.change(screen.getByLabelText("项目类型"), { target: { value: "novel" } });
  await act(async () => { fireEvent.click(screen.getByText("创建项目")); });
  expect(create).toHaveBeenCalledWith("回信", expect.objectContaining({
    projectType: "novel", autoAccept: ["summary", "event", "question"],
  }));
});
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
  expect(screen.queryByText("下载并验证")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByText("手动下载")); });
  expect(openUrl).toHaveBeenCalledWith("https://github.com/husterhyx/Loreweave/releases/tag/v1.10.0");
});

it("offers only manual downloads on builds without an embedded key or NSIS marker", async () => {
  updates.enabled.mockResolvedValue(false);
  release("v2.0.2", true);
  await start();
  expect(screen.getByText("手动下载")).toBeTruthy();
  expect(screen.queryByText("下载并验证")).toBeNull();
});

it("shows progress, lets the author keep writing and saves before asking to restart", async () => {
  release("v2.0.2", true);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿")]);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => doc);
  let finish!: () => void;
  updates.download.mockImplementation(({ progress }) => new Promise<void>(resolve => {
    progress.onmessage({ stage: "downloading", received: 12, total: 24 });
    finish = resolve;
  }));
  await start();
  expect(updates.download).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
  expect(screen.getByText("正在下载 50%")).toBeTruthy();
  expect(updates.download).toHaveBeenCalledWith({ version: "2.0.2", progress: expect.anything() });
  fireEvent.click(screen.getByText("后台继续"));
  act(() => { editor().commands.setContent("<p>下载期间写的正文</p>"); });
  await act(async () => finish());
  expect(updates.install).not.toHaveBeenCalled();
  openAbout();
  await act(async () => { fireEvent.click(screen.getByText("已验证，查看升级选项")); });
  expect(save).toHaveBeenCalledWith("p", expect.objectContaining({ content: expect.stringContaining("下载期间写的正文") }));
  expect(updates.install).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText("退出并升级")); });
  expect(updates.install).toHaveBeenCalledWith({ version: "2.0.2" });
});

it("cannot install a rejected update and permits a clean retry", async () => {
  release("v2.0.2", true);
  updates.download.mockRejectedValueOnce("签名验证失败").mockResolvedValueOnce(undefined);
  await start();
  await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
  expect(screen.getByText("签名验证失败")).toBeTruthy();
  expect(screen.queryByText("退出并升级")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByText("重新下载")); });
  expect(screen.getByText("退出并升级")).toBeTruthy();
  expect(updates.install).not.toHaveBeenCalled();
});

it("cancels a transfer without making the package installable", async () => {
  release("v2.0.2", true);
  updates.download.mockImplementation(() => new Promise((_, reject) => {
    updates.cancel.mockImplementation(() => reject("已取消下载。"));
  }));
  await start();
  await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
  await act(async () => { fireEvent.click(screen.getByText("取消下载")); });
  expect(screen.getByText("下载并验证")).toBeTruthy();
  expect(screen.queryByText("退出并升级")).toBeNull();
});

it("keeps a verified update available while a separate scene form is open", async () => {
  release("v2.0.2", true);
  await start();
  const form = document.createElement("section");
  form.className = "overlay lw-setup sc-layer";
  document.body.appendChild(form);
  try {
    await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
    expect(screen.getByText(/请先完成当前操作/)).toBeTruthy();
    expect(screen.queryByText("退出并升级")).toBeNull();
  } finally { form.remove(); }
  await act(async () => { fireEvent.click(screen.getByText("重新检查")); });
  expect(screen.getByText("退出并升级")).toBeTruthy();
  expect(updates.download).toHaveBeenCalledTimes(1);
});

it("allows an upgrade after a timeline has closed and retains its view", async () => {
  release("v2.0.2", true);
  await start();
  fireEvent.click(screen.getByText("稍后再说"));
  vi.useRealTimers();
  fireEvent.click(screen.getByRole("button", { name: "时间线" }));
  fireEvent.click(await screen.findByLabelText("关闭时间线", {}, { timeout: 3000 }));
  openAbout();
  fireEvent.click(screen.getByText("查看更新说明"));
  await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
  expect(screen.getByText("退出并升级")).toBeTruthy();
});

it.each(["disk full", "VERSION_CONFLICT"])("does not exit after a late save failure (%s)", async reason => {
  release("v2.0.2", true);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿")]);
  vi.spyOn(projectApi, "saveDocument").mockRejectedValue(Error(reason));
  await start();
  await act(async () => { fireEvent.click(screen.getByText("下载并验证")); });
  act(() => { editor().commands.setContent("<p>最后写下的正文</p>"); });
  await act(async () => { fireEvent.click(screen.getByText("退出并升级")); });
  expect(updates.install).not.toHaveBeenCalled();
  expect(screen.getByText("重新检查")).toBeTruthy();
  expect(editor().getText()).toBe("最后写下的正文");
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
  await start();
  const launch = screen.getByRole("button", { name: "时间线" });
  vi.useRealTimers();
  fireEvent.click(launch);
  fireEvent.click(await screen.findByText("参与者对照", {}, { timeout: 3000 }));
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

it("ignores a late response and retains the current project if another project fails to open", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([
    {id:"p",name:"01 雪夜"}, {id:"slow",name:"旧旅店"}, {id:"new",name:"海港"}, {id:"bad",name:"损坏示例"}
  ]);
  let finish!: (docs: ProjectDocument[]) => void;
  const delayed = new Promise<ProjectDocument[]>(resolve => { finish = resolve; });
  const read = vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => {
    if (id === "slow") return delayed;
    if (id === "bad") throw Error("数据库无法读取");
    return [];
  });
  await start();
  const picker = document.querySelector<HTMLButtonElement>(".project-select")!;
  const pick = async (name: string) => {
    fireEvent.click(picker);
    await act(async () => { fireEvent.click(screen.getByText(name, {selector:".project-options button"})); });
  };
  await pick("旧旅店");
  expect(read).toHaveBeenCalledWith("slow");
  await pick("海港");
  await act(async () => finish([]));
  expect(picker.textContent).toBe("海港");
  await pick("损坏示例");
  expect(picker.textContent).toBe("海港");
  expect(screen.getByText(/打开项目失败.*数据库无法读取/)).toBeTruthy();
});

it.each(["MCP", "cloud"])(
  "does not reopen project A when a %s refresh starts during navigation to B and resolves last",
  async source => {
    vi.spyOn(projectApi, "listProjects").mockResolvedValue([
      { id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" },
    ]);
    const enabled = { settings: { enabled: true, address: "" }, pending: 0, running: false, lastSuccess: null, error: null, epochChanged: false };
    vi.spyOn(cloudApi, "status").mockResolvedValue(enabled);
    const sync = vi.spyOn(cloudApi, "sync").mockResolvedValue(enabled);
    const read = vi.spyOn(projectApi, "listDocuments").mockResolvedValue([]);
    await start();
    const picker = document.querySelector<HTMLButtonElement>(".project-select")!;
    expect(picker.textContent).toBe("01 雪夜");
    let finishB!: () => void;
    let finishA!: () => void;
    const b = new Promise<ProjectDocument[]>(resolve => { finishB = () => resolve([]); });
    const a = new Promise<ProjectDocument[]>(resolve => { finishA = () => resolve([]); });
    read.mockClear().mockImplementation(id => id === "b" ? b : a);
    vi.spyOn(projectApi, "listDirectories").mockImplementation(async id => [
      { id: "dir", kind: "body", title: id === "b" ? "海港目录" : "雪夜目录", sortOrder: 0, documentCount: 0 },
    ]);
    fireEvent.click(picker);
    await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
    expect(read.mock.calls).toEqual([["b"]]);
    const refresh = async () => {
      await act(async () => {
        window.dispatchEvent(source === "MCP"
          ? new CustomEvent("loreweave-mcp-changed", { detail: { projectId: "a" } })
          : new Event("loreweave-cloud-configured"));
      });
    };
    await refresh();
    expect(sync).toHaveBeenCalledTimes(source === "cloud" ? 1 : 0);
    expect(read.mock.calls).toEqual([["b"], ["a"]]);
    await act(async () => finishB());
    expect(picker.textContent).toBe("02 海港");
    await act(async () => finishA());
    expect(picker.textContent).toBe("02 海港");
    expect(screen.getByText("海港目录")).toBeTruthy();
    expect(screen.queryByText("雪夜目录")).toBeNull();
    expect(screen.queryByText("AI 修改已同步到界面")).toBeNull();
    await refresh();
    expect(read).toHaveBeenLastCalledWith("b");
    expect(picker.textContent).toBe("02 海港");
  },
);

it("rejects an older MCP refresh even after returning to the same project", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([
    { id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" },
  ]);
  await start();
  let resolveOld!: () => void;
  const read = vi.spyOn(projectApi, "listDirectories").mockImplementationOnce(() =>
    new Promise(resolve => {
      resolveOld = () => resolve([{ id: "outdated", kind: "body", title: "旧目录", sortOrder: 0, documentCount: 0 }]);
    }),
  );
  await act(async () => {
    window.dispatchEvent(new CustomEvent("loreweave-mcp-changed", { detail: { projectId: "a" } }));
  });
  expect(read).toHaveBeenCalledWith("a");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("full"); });
  const picker = document.querySelector<HTMLButtonElement>(".project-select")!;
  for (const name of ["02 海港", "01 雪夜"]) {
    fireEvent.click(picker);
    await act(async () => { fireEvent.click(screen.getByText(name)); });
    expect(picker.textContent).toBe(name);
    expect(screen.queryByText(/打开项目失败/)).toBeNull();
  }
  await act(async () => resolveOld());
  expect(screen.queryByText("旧目录")).toBeNull();
  expect(screen.queryByText("AI 修改已同步到界面")).toBeNull();
});

function manuscript(text: string, setting = false): ProjectDocument {
  return {
    id: "shared", title: setting ? "旅客" : "第一章", kind: setting ? "setting" : "body",
    content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }),
    revision: "v1", icon: "", iconColor: "", directoryId: null, sortOrder: 0, updatedAt: "2026-12-20",
    ...(setting && { setting: { ...blankSetting(), summary: "原始简介" } }),
  };
}

function editor() {
  return document.querySelector<HTMLElement & { editor: Editor }>(".tiptap")!.editor;
}

async function dropOn(selector: string, source = '[data-document-id="shared"] .drag-handle') {
  const target = document.querySelector(selector)!;
  expect(target).toBeTruthy();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const previous = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  try {
    fireEvent.pointerDown(document.querySelector(source)!, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 50, clientY: 50 });
    await act(async () => { fireEvent.pointerUp(window); });
  } finally {
    if (previous) Object.defineProperty(document, "elementFromPoint", previous);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
}

it.each([
  ["排序", '[data-document-id="second"]'],
  ["移动文档", '[data-directory-id="folder"]'],
])("keeps the editor and draft intact when the save before %s fails", async (action, target) => {
  const docs = [manuscript("旧内容"), { ...manuscript("第二篇正文"), id: "second", title: "第二章", sortOrder: 1 }];
  const read = vi.spyOn(projectApi, "listDocuments").mockResolvedValue(docs);
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([{ id: "folder", kind: "body", title: "卷一", documentCount: 0, sortOrder: 0 }]);
  const save = vi.spyOn(projectApi, "saveDocument").mockRejectedValueOnce(Error("disk full")).mockImplementation(async (_, doc) => doc);
  const move = vi.spyOn(projectApi, "moveDocument");
  const sort = vi.spyOn(projectApi, "reorderDocuments");
  await start();
  act(() => { editor().commands.setContent("<p>新内容</p>"); });
  await dropOn(target);
  expect(screen.getByText(new RegExp(action + "失败.*disk full"))).toBeTruthy();
  expect(move).not.toHaveBeenCalled();
  expect(sort).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(1);
  expect(editor().getText()).toBe("新内容");
  expect(document.querySelector("[data-document-id]")?.getAttribute("data-document-id")).toBe("shared");
  expect(document.querySelector(".directory-node [data-document-id]")).toBeNull();
  act(() => { editor().chain().setTextSelection(4).insertContent("再写").run(); });
  expect(recoverable("p", docs)[0].document.content).toContain("新内容再写");
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save.mock.calls[1][1]).toMatchObject({ directoryId: null, sortOrder: 0, content: expect.stringContaining("新内容再写") });
});

it("undoes only the sidebar preview on a late move failure", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿")]);
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([{ id: "folder", kind: "body", title: "卷一", documentCount: 0, sortOrder: 0 }]);
  let fail!: () => void;
  vi.spyOn(projectApi, "moveDocument").mockImplementation(() => new Promise((_, reject) => {
    fail = () => reject(Error("locked"));
  }));
  await start();
  await dropOn('[data-directory-id="folder"]');
  expect(document.querySelector(".directory-node [data-document-id]")).toBeTruthy();
  act(() => { editor().commands.setContent("<p>移动期间的新内容</p>"); });
  await act(async () => fail());
  expect(document.querySelector(".directory-node [data-document-id]")).toBeNull();
  expect(editor().getText()).toBe("移动期间的新内容");
  expect(recoverable("p", [])[0].document).toMatchObject({
    content: expect.stringContaining("移动期间的新内容"), directoryId: null, revision: "v1",
  });
});

const folder = { id: "folder", kind: "body" as const, title: "卷一", documentCount: 0, sortOrder: 0 };
const second = { ...manuscript("第二篇正文"), id: "second", title: "第二章", sortOrder: 1 };

it("rebases in-flight typing after the pre-move save, including the persisted draft", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("旧稿")]);
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([folder]);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => ({ ...doc, revision: "v2" }));
  let finish!: () => void;
  const move = vi.spyOn(projectApi, "moveDocument").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve([{ id: "shared", previousRevision: "v2", revision: "v3", directoryId: "folder", sortOrder: 4 }]);
  }));
  await start();
  act(() => { editor().commands.setContent("<p>拖动之前</p>"); });
  await dropOn('[data-directory-id="folder"]');
  expect(move).toHaveBeenCalledWith("p", "shared", "folder", "v2");
  act(() => { editor().commands.setContent("<p>拖动中继续写</p>"); });
  await act(async () => finish());
  const expected = { directoryId: "folder", sortOrder: 4, revision: "v3", content: expect.stringContaining("拖动中继续写") };
  expect(recoverable("p", [])[0].document).toMatchObject(expected);
  expect(editor().getText()).toBe("拖动中继续写");
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save.mock.calls[1][1]).toMatchObject(expected);
});

it("holds autosave for every reordered document and keeps both new revisions", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("第一篇正文"), second]);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => doc);
  let finish!: () => void;
  const sort = vi.spyOn(projectApi, "reorderDocuments").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve([
      { id: "second", previousRevision: "v1", revision: "v2-b", directoryId: null, sortOrder: 0 },
      { id: "shared", previousRevision: "v1", revision: "v2-a", directoryId: null, sortOrder: 1 },
    ]);
  }));
  await start();
  await dropOn('[data-document-id="second"]');
  expect(sort).toHaveBeenCalledWith("p", "body", null, ["second", "shared"], { shared: "v1", second: "v1" });
  fireEvent.click(document.querySelector('[data-document-id="second"]')!);
  act(() => { editor().commands.setContent("<p>另一篇继续写</p>"); });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(save.mock.calls[0][1]).toMatchObject({ id: "second", sortOrder: 0, revision: "v2-b", content: expect.stringContaining("另一篇继续写") });
  fireEvent.click(document.querySelector('[data-document-id="shared"]')!);
  act(() => { editor().commands.setContent("<p>回到拖动的文档</p>"); });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save.mock.calls[1][1]).toMatchObject({ id: "shared", sortOrder: 1, revision: "v2-a" });
});

it.each(["reject", "resolve"])("ignores late directory sort %s after switching to a clone", async outcome => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("正文")]);
  const dirs = vi.spyOn(projectApi, "listDirectories").mockImplementation(async pid => [
    { ...folder, title: pid + "卷一" }, { ...folder, id: "two", sortOrder: 1, title: pid + "卷二" },
  ]);
  let finish!: () => void;
  const sort = vi.spyOn(projectApi, "reorderDirectories").mockImplementation(() => new Promise((resolve, reject) => {
    finish = () => outcome === "reject" ? reject(Error("晚到的错误")) : resolve();
  }));
  await start();
  await dropOn('[data-directory-id="two"]', '[data-directory-id="folder"] .directory-drag-handle');
  expect(sort).toHaveBeenCalledWith("a", "body", ["two", "folder"]);
  expect(document.querySelector(".directory-heading")!.textContent).toContain("a卷二");
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  await act(async () => finish());
  expect(document.querySelector(".directory-heading")!.textContent).toContain("b卷一");
  expect(screen.queryByText(/晚到的错误/)).toBeNull();
  expect(dirs).toHaveBeenCalledTimes(2);
});

const mcpRefresh = () => act(async () => {
  window.dispatchEvent(new CustomEvent("loreweave-mcp-changed", { detail: { projectId: "p" } }));
});

it("guards setting deletion until the current workspace timeline is checked, including delta and full reloads", async () => {
  const doc = manuscript("旅客资料", true);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([doc]);
  const remove = vi.spyOn(projectApi, "deleteDocument").mockResolvedValue({removedIds:[doc.id],updated:[]});
  const current: Board = {
    clocks:[{id:"main",name:"故事时间",mode:"day"}], events:[], pending:[], views:[],
    direct:false, revision:"1", selected:"",
  };
  const changed = (title:string) => ({...current, revision:title,
    events:[{...blank("main"),id:"train",title,participantIds:[doc.id],people:["旅客"]}]});
  const load = vi.spyOn(timelineApi,"load").mockResolvedValue(current);
  await start();
  const confirm = () => document.querySelector<HTMLButtonElement>(".delete-dialog-actions .danger-action")!;
  const preview = () => screen.getByLabelText("设定修改影响").textContent;
  let finish!: (b:Board) => void;
  load.mockReturnValueOnce(new Promise(resolve => {finish=resolve;}));
  fireEvent.click(document.querySelector(".document-actions button")!);
  expect(preview()).toContain("正在核对事件");
  expect(confirm().disabled).toBe(true);
  await act(async () => {fireEvent.click(confirm());});
  expect(remove).not.toHaveBeenCalled();
  await act(async () => finish(current));
  expect(preview()).toContain("未找到直接关联");
  expect(confirm().disabled).toBe(false);
  const delta = { documentIds:[], directories:false, types:false, drafts:false, timeline:true, workbench:false };
  load.mockReturnValueOnce(new Promise(resolve => {finish=resolve;}));
  act(() => {window.dispatchEvent(new CustomEvent("loreweave-mcp-changed",{detail:{projectId:"p",delta}}));});
  await tickRefresh(120);
  expect(confirm().disabled).toBe(true);
  expect(preview()).not.toContain("未找到直接关联");
  await act(async () => finish(changed("登车")));
  expect(preview()).toContain("登车");
  load.mockResolvedValueOnce(changed("离站"));
  await mcpRefresh();
  expect(preview()).toContain("离站");
  expect(preview()).not.toContain("登车");
  load.mockRejectedValueOnce(Error("busy"));
  await act(async () => {fireEvent.click(screen.getByText("重新核对"));});
  expect(preview()).toContain("清单不完整时继续删除");
  expect(preview()).not.toContain("离站");
  expect(confirm().disabled).toBe(false);
  load.mockResolvedValueOnce(changed("回程"));
  await act(async () => {fireEvent.click(screen.getByText("重新核对"));});
  expect(preview()).toContain("回程");
  await act(async () => {fireEvent.click(confirm());});
  expect(remove).toHaveBeenCalledExactlyOnceWith("p","shared","v1");
});

it("keeps the setting impact stale after a failed delta and fallback, then reloads both documents and timeline", async () => {
  const doc = manuscript("旅客资料", true);
  const body = { ...manuscript("旅客"), id:"chapter", content:JSON.stringify({
    type:"doc",content:[{type:"paragraph",attrs:{sceneBoundary:{id:"arrival",title:"候车",stage:"draft",view:"limited",pov:"shared"}},
      content:[{type:"text",text:"旅客",marks:[{type:"documentReference",attrs:{targetId:"shared"}}]}]}],
  }) };
  const list = vi.spyOn(projectApi,"listDocuments").mockResolvedValueOnce([doc])
    .mockRejectedValueOnce(Error("读取工作区失败")).mockRejectedValueOnce(Error("再次失败")).mockResolvedValue([doc,body]);
  const delta = vi.spyOn(projectApi,"readChangedDocuments").mockRejectedValue(Error("增量失败"));
  const load = vi.spyOn(timelineApi,"load");
  const remove = vi.spyOn(projectApi,"deleteDocument").mockResolvedValue({removedIds:["shared"],updated:[]});
  await start();
  const confirm = () => document.querySelector<HTMLButtonElement>(".delete-dialog-actions .danger-action")!;
  const preview = () => screen.getByLabelText("设定修改影响").textContent;
  const open = () => act(async () => { fireEvent.click(document.querySelector(".document-actions button")!); });
  await open();
  expect(preview()).toContain("未找到直接关联");
  act(() => notifyMcp(["chapter"]));
  await tickRefresh(160);
  expect(delta).toHaveBeenCalledWith("p",["chapter"]);
  expect(list).toHaveBeenCalledTimes(2);
  expect(preview()).toContain("正文刷新失败");
  expect(preview()).not.toContain("未找到直接关联");
  expect(confirm().disabled).toBe(true);
  await act(async () => {fireEvent.click(confirm());});
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector(".delete-dialog-actions button")!);
  await open();
  expect(preview()).toContain("正文刷新失败");
  expect(confirm().disabled).toBe(true);
  const prior = load.mock.calls.length;
  await act(async () => {fireEvent.click(screen.getByText("重新核对"));});
  expect(load.mock.calls.length).toBeGreaterThan(prior);
  expect(preview()).toContain("1 处引用将解除关联");
  expect(preview()).toContain("1 个限知场景需核对视角");
  expect(preview()).not.toContain("正文刷新失败");
  expect(confirm().disabled).toBe(false);
  await act(async () => {fireEvent.click(confirm());});
  expect(remove).toHaveBeenCalledExactlyOnceWith("p","shared","v1");
});

it("hides stale key story conclusions when the workspace timeline fails and retries with the latest choices", async () => {
  vi.spyOn(projectApi,"listDocuments").mockResolvedValue([manuscript("候车")]);
  const board = (revision:string):Board => ({
    clocks:[{id:"main",name:"故事时间",mode:"day"}],pending:[],views:[],direct:false,selected:"",revision,
    events:[{...blank("main"),title:"登车",id:"ride",start:"1"}],
    branches:{groups:[{id:"g",name:"车站"}],links:[],overrides:[],nodes:[
      {id:"way",title:"如何出发",kind:"choice",groupId:"g",options:[{id:"ride",label:"登车"},{id:"walk",label:"步行"}]},
      {id:"get-on",title:"登车",kind:"event",groupId:"g",eventId:"ride"},
    ],routes:[{id:"path",name:"出发",choices:{way:revision}}]},
  });
  const load = vi.spyOn(timelineApi,"load").mockResolvedValue(board("ride"));
  let revision = "ride";
  const inspect = vi.spyOn(audit,"inspect").mockImplementation(async (_,request:any) => ({
    revision,items:[],finished:[],incomplete:[],lanes:request.inspection !== "keyStory" ? [] :
      [{routeId:"path",status:revision === "ride" ? "primary" : "missing",reason:revision === "ride" ? "登车已完成" : "步行路线有缺口"}],
  }));
  await start();
  const click = (el:Element) => act(async () => {fireEvent.click(el);});
  await click(document.querySelector(".review-check-launch")!);
  await click(screen.getByText("路线检查"));
  await click(screen.getByText("关键剧情"));
  await act(async () => {fireEvent.change(screen.getByLabelText("关键事件"),{target:{value:"ride"}});});
  expect(screen.getByText("登车已完成")).toBeTruthy();
  revision = "walk";
  load.mockRejectedValueOnce(Error("offline")).mockResolvedValue(board("walk"));
  inspect.mockClear();
  await act(async () => {window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:"p"}));});
  expect(screen.queryByText("登车已完成")).toBeNull();
  expect(screen.getByLabelText("关键剧情核对").textContent).toContain("时间线刷新失败");
  expect(screen.queryByText("预演此路线 ↗")).toBeNull();
  expect(inspect.mock.calls.filter(([,q]:any)=>q.inspection==="keyStory")).toHaveLength(0);
  await click(screen.getByLabelText("重新检查"));
  expect(screen.getByText("步行路线有缺口")).toBeTruthy();
  expect(screen.getByLabelText("关键剧情核对").textContent).not.toContain("时间线刷新失败");
});

it.each(["removed", "modified"])("cancels a document deletion when MCP has %s the original", async scenario => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([manuscript("第一篇"), second])
    .mockResolvedValue(scenario === "removed" ? [second] : [{ ...manuscript("已修改"), revision: "v2" }, second]);
  const remove = vi.spyOn(projectApi, "deleteDocument");
  await start();
  fireEvent.click(document.querySelector(".document-actions button")!);
  const oldConfirm = document.querySelector(".delete-dialog-actions .danger-action")!;
  expect(document.querySelector(".delete-copy")?.textContent).toContain("第一章");
  await mcpRefresh();
  expect(document.querySelector(".delete-copy")).toBeNull();
  expect(screen.getByText(/本次删除已取消/)).toBeTruthy();
  expect(editor().getText()).toBe(scenario === "removed" ? "第二篇正文" : "已修改");
  fireEvent.click(oldConfirm);
  expect(remove).not.toHaveBeenCalled();
});

it("binds the confirmation to the revision saved just before it opens", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("第一篇"), second]);
  vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => ({ ...doc, revision: "fresh" }));
  const remove = vi.spyOn(projectApi, "deleteDocument").mockResolvedValue({ removedIds: ["shared"], updated: [] });
  await start();
  act(() => { editor().commands.setContent("<p>刚输入的正文</p>"); });
  await act(async () => { fireEvent.click(document.querySelector(".document-actions button")!); });
  await act(async () => { fireEvent.click(document.querySelector(".delete-dialog-actions .danger-action")!); });
  expect(remove).toHaveBeenCalledExactlyOnceWith("p", "shared", "fresh");
  expect(editor().getText()).toBe("第二篇正文");
});

it("never transfers a confirmation to the same document ID in a cloned project", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => [manuscript(id + "的正文")]);
  const remove = vi.spyOn(projectApi, "deleteDocument");
  await start();
  fireEvent.click(document.querySelector(".document-actions button")!);
  expect(document.querySelector(".delete-copy")).toBeTruthy();
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  expect(document.querySelector(".delete-copy")).toBeNull();
  expect(editor().getText()).toBe("b的正文");
  expect(remove).not.toHaveBeenCalled();
});

it("refuses a stale confirmation even if MCP has not refreshed the editor", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([manuscript("待删除"), second]).mockResolvedValue([second]);
  const remove = vi.spyOn(projectApi, "deleteDocument").mockRejectedValue(Error("DELETE_TARGET_CHANGED"));
  await start();
  fireEvent.click(document.querySelector(".document-actions button")!);
  await act(async () => { fireEvent.click(document.querySelector(".delete-dialog-actions .danger-action")!); });
  expect(remove).toHaveBeenCalledExactlyOnceWith("p", "shared", "v1");
  expect(document.querySelector(".delete-copy")).toBeNull();
  expect(editor().getText()).toBe("第二篇正文");
  expect(screen.getByText(/本次删除已取消/)).toBeTruthy();
});

it("cancels directory deletion if a new document is moved into the directory", async () => {
  const doc = { ...manuscript("正文"), directoryId: folder.id };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([doc, second]).mockResolvedValue([doc, { ...second, directoryId: folder.id }]);
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([folder]);
  const remove = vi.spyOn(projectApi, "deleteDirectory");
  await start();
  fireEvent.contextMenu(document.querySelector(".directory-heading button")!);
  fireEvent.click(screen.getByText("删除目录及文档"));
  expect(document.querySelector(".delete-copy")?.textContent).toContain("1 篇");
  await mcpRefresh();
  expect(document.querySelector(".delete-copy")).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it.each([false, true])("keeps references until a committed delete, including retries (directory=%s)", async directory => {
  const flag = { ...manuscript("线索"), kind: "flag" as const, title: "旧钥匙", id: "f", directoryId: "folder" };
  const body = manuscript("旅客");
  body.content = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "旅客" }, { type: "flagToken", attrs: { targetId: "f", title: "旧钥匙", type: "setup" } },
  ] }] });
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([body, flag]);
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([{ ...folder, kind: "flag", documentCount: 1 }]);
  const save = vi.spyOn(projectApi, "saveDocument");
  const remove = vi.spyOn(projectApi, directory ? "deleteDirectory" : "deleteDocument")
    .mockRejectedValueOnce(Error("B 写入失败"))
    .mockResolvedValue({ removedIds: ["f"], updated: [{ ...manuscript("旅客"), revision: "v2" }] });
  await start();
  if (directory) {
    fireEvent.contextMenu(document.querySelector(".directory-heading button")!);
    fireEvent.click(screen.getByText("删除目录及文档"));
  } else {
    fireEvent.click(document.querySelector('[data-document-id="f"]')!);
    fireEvent.click(document.querySelector(".document-actions button")!);
  }
  const confirm = () => act(async () => { fireEvent.click(document.querySelector(".delete-dialog-actions .danger-action")!); });
  await confirm();
  expect(screen.getByRole("alert").textContent).toContain("B 写入失败");
  expect(document.querySelector('[data-document-id="f"]')).toBeTruthy();
  if (directory) expect(JSON.stringify(editor().getJSON())).toContain("flagToken");
  expect(save).not.toHaveBeenCalled();
  await confirm();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remove.mock.calls[0]).toEqual(directory ? ["p", "folder", "卷一", { f: "v1" }] : ["p", "f", "v1"]);
  expect(document.querySelector('[data-document-id="f"]')).toBeNull();
  expect(JSON.stringify(editor().getJSON())).not.toContain("flagToken");
  expect(editor().getText()).toBe("旅客");
  expect(save).not.toHaveBeenCalled();
  act(() => { editor().commands.setContent("<p>接着写</p>"); });
  expect(recoverable("p", [])[0].document.revision).toBe("v2");
});

it("renames a Flag with a single save and updates drafts edited during the write", async () => {
  const flag: ProjectDocument = { ...manuscript("计划"), kind: "flag", id: "f", title: "钥匙" };
  const body = { ...manuscript("正文"), content: JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [
      { type: "text", text: "正文" },
      { type: "flagToken", attrs: { targetId: "f", title: "钥匙", phase: "setup" } },
    ] },
  ] }) };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([flag, body]);
  let finish!: () => void;
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementationOnce((_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "flag2", renamedLinks: [{
      ...body, previousRevision: "v1", revision: "body2", content: body.content.replace("钥匙", "旧钥匙"),
    }] });
  })).mockImplementation(async (_, doc) => doc);
  await start();
  fireEvent.change(document.querySelector(".document-title")!, { target: { value: "旧钥匙" } });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(document.querySelector('[data-document-id="shared"]')!);
  act(() => { editor().chain().setTextSelection(1).insertContent("继续写").run(); });
  await act(async () => finish());
  expect(save).toHaveBeenCalledTimes(2);
  const next = save.mock.calls[1][1];
  expect(next.revision).toBe("body2");
  expect(next.content).toContain("旧钥匙");
  expect(next.content).toContain("继续写正文");
  expect(editor().getText()).toContain("继续写正文");
});

it("keeps a failed Flag rename retryable without showing partial updates", async () => {
  const flag: ProjectDocument = { ...manuscript("计划"), kind: "flag", id: "f", title: "钥匙" };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([flag, second]);
  const save = vi.spyOn(projectApi, "saveDocument").mockRejectedValueOnce(Error("disk full"))
    .mockImplementation(async (_, doc) => ({ ...doc, revision: "v2" }));
  await start();
  fireEvent.contextMenu(document.querySelector('[data-document-id="f"]')!);
  fireEvent.click(screen.getByText("重命名"));
  fireEvent.change(screen.getByPlaceholderText("文档标题"), { target: { value: "旧钥匙" } });
  const submit = () => act(async () => { fireEvent.click(document.querySelector(".delete-dialog-actions .primary-action")!); });
  await submit();
  expect(screen.getByText(/重命名失败/)).toBeTruthy();
  expect(document.querySelector<HTMLInputElement>(".document-title")?.value).toBe("钥匙");
  await submit();
  expect(document.querySelector<HTMLInputElement>(".document-title")?.value).toBe("旧钥匙");
  expect(save).toHaveBeenCalledTimes(2);
});

function seedRecovery(document: ProjectDocument, at: number, projectId = "p") {
  localStorage.setItem("loreweave-draft-v1:" + projectId + ":" + document.id, JSON.stringify({ projectId, document, at }));
}
const recover = () => act(async () => { fireEvent.click(screen.getByText("恢复草稿")); });

it.each(["restore", "restart", "stale"])("rebases only matching recovery drafts after a Flag rename (%s)", async scenario => {
  const flag: ProjectDocument = { ...manuscript("计划"), id: "f", title: "钥匙", kind: "flag" };
  const body = { ...manuscript("正文"), content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "正文" }, { type: "flagToken", attrs: { targetId: "f", title: "钥匙", phase: "setup" } },
    { type: "flagToken", attrs: { targetId: "other", title: "保留标记", phase: "payoff" } },
  ] }] }) };
  const later = { ...body, content: body.content.replace("钥匙", "旧钥匙"), revision: "body2" };
  const newFlag = { ...flag, title: "旧钥匙", revision: "flag2" };
  const text = { ...body, content: body.content.replace("正文", "正文新增一段"), revision: scenario === "stale" ? "old" : "v1" };
  seedRecovery(text, 100);
  seedRecovery(text, 100, "other");
  seedRecovery({ ...flag, title: "旧钥匙" }, 200);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([body, flag]).mockResolvedValue([later, newFlag]);
  const save = vi.spyOn(projectApi, "saveDocument").mockResolvedValueOnce({
    ...newFlag, renamedLinks: [{ ...later, previousRevision: "v1" }],
  }).mockImplementation(async (_, doc) => ({ ...doc, revision: "body3" }));
  await start();
  expect(screen.getByText("《旧钥匙》")).toBeTruthy();
  await recover();
  expect(recoverable("other", [])[0].document).toEqual(text);
  const waiting = recoverable("p", [later, newFlag]);
  expect(waiting).toHaveLength(1);
  expect(waiting[0].at).toBe(100);
  if (scenario === "stale") {
    expect(waiting[0].document).toEqual(text);
    expect(screen.getByText("另存草稿…")).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    return;
  }
  expect(waiting[0].document.revision).toBe("body2");
  expect(waiting[0].document.content).toContain("旧钥匙");
  if (scenario === "restart") {
    cleanup();
    await start();
  }
  await recover();
  const restored = save.mock.calls[1][1];
  expect(restored.revision).toBe("body2");
  expect(restored.content).toContain("正文新增一段");
  expect(restored.content).toContain("旧钥匙");
  expect(restored.content).toContain("保留标记");
  expect(recoverable("p", [])).toEqual([]);
});

it("locks recovery until the exact draft completes and then prompts for the next", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿"), second]);
  seedRecovery(manuscript("第一篇的草稿"), 200);
  seedRecovery({ ...second, content: manuscript("第二篇的草稿").content }, 100);
  let finish!: () => void;
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementationOnce((_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "v2" });
  })).mockImplementation(async (_, doc) => doc);
  await start();
  await recover();
  const close = document.querySelector<HTMLButtonElement>(".lw-safety-dialog header button")!;
  expect(close.disabled).toBe(true);
  fireEvent.click(close);
  fireEvent.mouseDown(document.querySelector(".lw-safety-dialog")!);
  expect(screen.getByText("《第一章》")).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByText("《第二章》")).toBeTruthy();
  expect(recoverable("p", []).map(d => d.document.id)).toEqual(["second"]);
  await recover();
  expect(save.mock.calls.map(([, d]) => d.id)).toEqual(["shared", "second"]);
  expect(recoverable("p", [])).toEqual([]);
});

it("creates exactly one nonempty draft copy when retrying and double-clicking", async () => {
  const draft = manuscript("需要保留的草稿");
  seedRecovery(draft, 100);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([{ ...manuscript("最新版本"), revision: "v2" }]);
  const save = vi.spyOn(projectApi, "saveDocument");
  let finish!: () => void;
  const create = vi.spyOn(projectApi, "createRecoveryCopy").mockRejectedValueOnce(Error("disk full"))
    .mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve("p");
    }));
  await start();
  fireEvent.click(screen.getByText("另存草稿…"));
  const copy = screen.getByText("保存为草稿副本") as HTMLButtonElement;
  await act(async () => { fireEvent.click(copy); });
  expect(screen.getByRole("alert").textContent).toContain("disk full");
  expect(recoverable("p", [])[0].document).toEqual(draft);
  await act(async () => { fireEvent.click(copy); fireEvent.click(copy); });
  expect(copy.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>(".overlay header button")!.disabled).toBe(true);
  fireEvent.mouseDown(document.querySelector(".overlay")!);
  expect(screen.getByLabelText("冲突草稿")).toBeTruthy();
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1][1].content).toBe(draft.content);
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  await act(async () => finish());
  expect(save).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("冲突草稿")).toBeNull();
  expect(recoverable("p", [])).toEqual([]);
});

it("aligns a restored Flag that only existed in the unsaved chapter", async () => {
  const body = manuscript("原文");
  const flag: ProjectDocument = { ...manuscript("计划"), id: "f", title: "钥匙", kind: "flag" };
  const content = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "新增钥匙" },
    { type: "flagToken", attrs: { phase: "setup", tokenId: "mine", title: "钥匙", targetId: "f" } },
  ] }] });
  seedRecovery({ ...body, content }, 100);
  seedRecovery({ ...flag, title: "旧钥匙" }, 200);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([body, flag]);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => ({
    ...doc, revision: "v2", renamedLinks: [],
  }));
  await start();
  await recover();
  await recover();
  const restored = save.mock.calls[1][1];
  expect(restored.revision).toBe("v1");
  expect(restored.content).toBe(content.replace('"title":"钥匙"', '"title":"旧钥匙"'));
  expect(recoverable("p", [])).toEqual([]);
});

it("keeps a saved recovery copy editable outside the reading queue until the exact revision is published", async () => {
  const body = manuscript("原文");
  const copy: ProjectDocument = { ...manuscript("副本独有"), id: "draft", title: "草稿甲", kind: "note",
    recovery: { kind: "body", sourceDocumentId: body.id, detached: false, missingImages: 0 } };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([body]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([copy]);
  const normal = vi.spyOn(projectApi, "saveDocument");
  const save = vi.spyOn(projectApi, "saveRecoveryDraft").mockImplementation(async (_, doc) => ({ ...doc, revision: "v2" }));
  const publish = vi.spyOn(projectApi, "promoteRecoveryDraft").mockRejectedValueOnce(Error("写入失败"))
    .mockResolvedValue({ ...manuscript("编辑副本独有"), id: "new", title: "草稿甲" });
  await start();
  const copies = screen.getByLabelText("恢复草稿");
  expect(document.querySelectorAll("[data-document-id]")).toHaveLength(1);
  fireEvent.click(copies.querySelector("button")!);
  expect(editor().getText()).toBe("副本独有");
  expect(screen.queryByText("本文时间")).toBeNull();
  fireEvent.click(screen.getByText("◉ 预览"));
  expect(editor().getText()).toBe("副本独有");
  expect(editor().isEditable).toBe(false);
  expect(screen.queryByLabelText("正文连续阅读")).toBeNull();
  fireEvent.click(screen.getByText("✎ 编辑"));
  act(() => { editor().chain().setTextSelection(1).insertContent("编辑").run(); });
  await act(async () => { fireEvent.click(screen.getByText("转为正式正文")); });
  expect(normal).not.toHaveBeenCalled();
  expect(save.mock.calls[0][1].content).toContain("编辑副本独有");
  expect(publish).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText("确认转正")); });
  expect(screen.getByRole("alert").textContent).toContain("写入失败");
  expect(editor().getText()).toBe("编辑副本独有");
  await act(async () => { fireEvent.click(screen.getByText("确认转正")); });
  expect(publish).toHaveBeenCalledWith("p", "draft", "v2", false, undefined);
  expect(screen.queryByLabelText("恢复草稿")).toBeNull();
  expect(document.querySelectorAll("[data-document-id]")).toHaveLength(2);
  expect(editor().getText()).toBe("编辑副本独有");
});

function recoveryCopy(kind: ProjectDocument["kind"], detached = false): ProjectDocument {
  return { ...manuscript("草稿正文"), id: "draft", title: "草稿甲", kind: "note",
    recovery: { kind, sourceDocumentId: "shared", detached, missingImages: 0 } };
}

it.each([
  { source: "p", failure: "" },
  { source: "deleted", failure: "" },
  { source: "deleted", failure: "disk full" },
  { source: "deleted", failure: "VERSION_CONFLICT" },
])("saves the active copy before restoring from Settings ($source, $failure)", async ({ source, failure }) => {
  const original = manuscript("原始草稿");
  const snapshot = JSON.stringify({ projectId: source, document: original, at: 1234 });
  localStorage.setItem("loreweave-conflict-draft", snapshot);
  const copy = { ...recoveryCopy("body", source !== "p"), content: original.content };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue(source === "p" ? [manuscript("正式正文")] : []);
  const stored = [copy];
  vi.spyOn(projectApi, "listRecoveryDrafts").mockImplementation(async () => [...stored]);
  const save = vi.spyOn(projectApi, "saveRecoveryDraft").mockImplementation(async (_, doc) => {
    stored[0] = { ...stored[0], content: doc.content, revision: "v2" };
    return stored[0];
  });
  if (failure) save.mockRejectedValueOnce(Error(failure));
  const retry = vi.spyOn(projectApi, "createRecoveryCopy").mockImplementation(async (_, doc) => {
    if (stored[0].content !== doc.content) stored.unshift({ ...copy, id: "restored", content: doc.content });
    return "p";
  });
  await start();
  fireEvent.click(screen.getByLabelText("恢复草稿").querySelector("button")!);
  act(() => { editor().commands.setContent("<p>作者改稿</p>"); });
  fireEvent.click(screen.getByTitle("项目管理"));
  fireEvent.click(screen.getByText(/应用设置/));
  await act(async () => { fireEvent.click(screen.getByText("AI 功能")); await vi.dynamicImportSettled(); });
  fireEvent.click(screen.getByText("查看上次冲突草稿"));
  const restoreOriginal = () => act(async () => { fireEvent.click(screen.getByText("保存为草稿副本")); });
  await restoreOriginal();
  if (failure) {
    expect(retry).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(failure);
    expect(localStorage.getItem("loreweave-conflict-draft")).toBe(snapshot);
    expect(screen.getByLabelText<HTMLTextAreaElement>("冲突草稿").value).toContain("原始草稿");
    expect(recoverable("p", [])[0].document.content).toContain("作者改稿");
    await restoreOriginal();
  }
  expect(save).toHaveBeenCalledBefore(retry);
  expect(save).toHaveBeenLastCalledWith("p", expect.objectContaining({ id: "draft" }));
  expect(retry).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({ content: original.content }), 1234);
  const drafts = screen.getByLabelText("恢复草稿");
  expect(drafts.querySelectorAll("button")).toHaveLength(2);
  expect(drafts.textContent).toContain("原始草稿");
  expect(drafts.textContent).toContain("作者改稿");
});

it("keeps both the original and the edited detached copy accessible after persistent conflicts", async () => {
  const original = manuscript("原始草稿 A");
  localStorage.setItem("loreweave-conflict-draft", JSON.stringify({ projectId: "deleted", document: original, at: 1234 }));
  const copy = { ...recoveryCopy("body", true), content: original.content };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([copy]);
  const save = vi.spyOn(projectApi, "saveRecoveryDraft").mockRejectedValue(Error("VERSION_CONFLICT"));
  const restore = vi.spyOn(projectApi, "createRecoveryCopy").mockResolvedValue("p");
  await start();
  fireEvent.click(screen.getByLabelText("恢复草稿").querySelector("button")!);
  act(() => { editor().commands.setContent("<p>修改后的 B</p>"); });
  fireEvent.click(screen.getByTitle("项目管理"));
  fireEvent.click(screen.getByText(/应用设置/));
  await act(async () => { fireEvent.click(screen.getByText("AI 功能")); await vi.dynamicImportSettled(); });
  const open = () => fireEvent.click(screen.getByText("查看上次冲突草稿"));
  const text = () => screen.getByLabelText<HTMLTextAreaElement>("冲突草稿").value;
  const keep = () => act(async () => { fireEvent.click(screen.getByText("保留草稿并读取最新版本")); });
  const saveCopy = () => act(async () => { fireEvent.click(screen.getByText("保存为草稿副本")); });
  open();
  await saveCopy();
  expect(text()).toContain("原始草稿 A");
  await keep();
  expect(save).toHaveBeenCalledTimes(2);
  expect(restore).not.toHaveBeenCalled();
  expect(text()).toContain("修改后的 B");
  await keep();
  expect(recoverable("p", [])[0].document.content).toContain("修改后的 B");
  open();
  expect(text()).toContain("修改后的 B");
  const list = screen.getByLabelText<HTMLSelectElement>("本机冲突草稿");
  expect(list.options).toHaveLength(2);
  fireEvent.change(list, { target: { value: "1" } });
  expect(text()).toContain("原始草稿 A");
  await saveCopy();
  expect(restore).toHaveBeenCalledExactlyOnceWith("deleted", expect.objectContaining({ content: original.content }), 1234);
  expect(recoverable("p", [])[0].document.content).toContain("修改后的 B");
  open();
  fireEvent.change(screen.getByLabelText("本机冲突草稿"), { target: { value: "1" } });
  fireEvent.click(screen.getByText("移除此记录"));
  fireEvent.click(screen.getByText("确认移除"));
  expect(text()).toContain("修改后的 B");
  expect(screen.queryByLabelText("本机冲突草稿")).toBeNull();
  expect(recoverable("p", [])[0].document.content).toContain("修改后的 B");
});

it.each([false, true])("completes a legacy setting in the promotion form and keeps it on retry (plain=%s)", async plain => {
  const copy = recoveryCopy("setting");
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿")]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([copy]);
  const publish = vi.spyOn(projectApi, "promoteRecoveryDraft").mockRejectedValueOnce(Error("写入失败"))
    .mockImplementation(async (_, __, ___, ____, profile) => ({
      ...manuscript("草稿正文"), id: "new", kind: "setting", title: profile!.title, setting: profile!.setting,
    }));
  await start();
  fireEvent.click(screen.getByLabelText("恢复草稿").querySelector("button")!);
  await act(async () => { fireEvent.click(screen.getByText("转为正式设定")); });
  expect(screen.getByPlaceholderText<HTMLInputElement>("例如 阿禾").value).toBe("草稿甲");
  fireEvent.change(screen.getByPlaceholderText("例如 阿禾"), { target: { value: "林照" } });
  fireEvent.change(screen.getByLabelText(/主类型 \*/), { target: { value: "character" } });
  const submit = () => act(async () => { fireEvent.click(screen.getByText("确认转正")); });
  await submit();
  expect(publish).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/简短介绍 \*/), { target: { value: "守灯人" } });
  if (plain) fireEvent.click(screen.getByLabelText("仅保留文字、格式和可用图片"));
  await submit();
  expect(screen.getByRole("alert").textContent).toContain("写入失败");
  expect(screen.getByLabelText<HTMLTextAreaElement>(/简短介绍 \*/).value).toBe("守灯人");
  await submit();
  expect(publish).toHaveBeenLastCalledWith("p", "draft", "v1", plain, {
    title: "林照", setting: expect.objectContaining({ base: "character", summary: "守灯人" }),
  });
  expect(!!screen.queryByLabelText("恢复草稿")).toBe(plain);
  expect(editor().getText()).toBe("草稿正文");
});

it.each(["local", "paste", "remote", "paste-url"])("uses a newly imported %s image as a draft cover immediately", async mode => {
  const copy = { ...recoveryCopy("setting", true), setting: { ...blankSetting(), summary: "守灯人" } };
  const asset = { id: "portrait", path: "/p/portrait.png" };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([copy]);
  const list = vi.spyOn(projectApi, "listImageAssets").mockResolvedValue([]);
  const local = vi.spyOn(projectApi, "importLocalImage").mockResolvedValue(asset);
  const bytes = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue(asset);
  const remote = vi.spyOn(projectApi, "importRemoteImage").mockResolvedValue(asset);
  vi.spyOn(projectApi, "saveRecoveryDraft").mockImplementation(async (_, d) => ({ ...d, revision: "v2" }));
  const publish = vi.spyOn(projectApi, "promoteRecoveryDraft").mockImplementation(async (_, __, ___, ____, profile) => ({
    ...manuscript("草稿正文", true), title: profile!.title, setting: profile!.setting,
  }));
  await start();
  const url = "https://example.org/portrait.png";
  fireEvent.click(screen.getByLabelText("恢复草稿").querySelector("button")!);
  if (mode === "paste" || mode === "paste-url") {
    const file = pngAttachment("A");
    await act(async () => { fireEvent.paste(editor().view.dom, { clipboardData: {
      files: mode === "paste" ? [file] : [],
      getData: (format: string) => format === "text/uri-list" ? url : "",
    } }); });
  } else {
    fireEvent.click(document.querySelector(".image-insert-trigger")!);
    if (mode === "local") {
      vi.mocked(openFileDialog).mockResolvedValue("肖像.png");
      await act(async () => { fireEvent.click(screen.getByText("选择本地图片")); });
    } else {
      fireEvent.click(screen.getByText("在线图片"));
      fireEvent.change(screen.getByPlaceholderText("https://example.com/image.png"), { target: { value: url } });
      await act(async () => { fireEvent.click(screen.getByText("插入在线图片")); });
    }
  }
  expect(JSON.stringify(editor().getJSON())).toContain('"assetId":"portrait"');
  await act(async () => { fireEvent.click(screen.getByText("转为正式设定")); });
  fireEvent.click(screen.getByText("从正文选取"));
  fireEvent.click(screen.getByLabelText("选择正文图片 1"));
  expect(screen.getByAltText("设定封面").getAttribute("src")).toBe(asset.path);
  await act(async () => { fireEvent.click(screen.getByText("确认转正")); });
  expect(publish).toHaveBeenCalledWith("p", "draft", "v2", true,
    expect.objectContaining({ setting: expect.objectContaining({ coverAssetId: "portrait" }) }));
  expect(list).toHaveBeenCalledTimes(1);
  expect(local).toHaveBeenCalledTimes(mode === "local" ? 1 : 0);
  expect(bytes).toHaveBeenCalledTimes(mode === "paste" ? 1 : 0);
  expect(remote).toHaveBeenCalledTimes(mode === "remote" || mode === "paste-url" ? 1 : 0);
});

function flaggedCopy(detached = false) {
  const copy = recoveryCopy("body", detached);
  copy.content = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "草稿正文" },
    { type: "flagToken", attrs: { targetId: "f", title: "钥匙", phase: "setup", tokenId: "mine" } },
  ] }] });
  return copy;
}

it("updates only same-project recovery copies on Flag rename, including edits queued during the rename", async () => {
  const flag: ProjectDocument = { ...manuscript("计划"), id: "f", title: "钥匙", kind: "flag" };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([flag]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([
    flaggedCopy(), { ...flaggedCopy(true), id: "detached" }, { ...flaggedCopy(), id: "idle" },
  ]);
  let finish!: () => void;
  vi.spyOn(projectApi, "saveDocument").mockImplementation((_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "flag2", renamedLinks: [] });
  }));
  const save = vi.spyOn(projectApi, "saveRecoveryDraft").mockImplementation(async (_, doc) => ({ ...doc, revision: "draft2" }));
  await start();
  fireEvent.change(document.querySelector(".document-title")!, { target: { value: "旧钥匙" } });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  const copies = screen.getByLabelText("恢复草稿").querySelectorAll("button");
  fireEvent.click(copies[0]);
  act(() => { editor().chain().setTextSelection(1).insertContent("续写").run(); });
  await act(async () => finish());
  expect(save.mock.calls[0][1].content).toContain("旧钥匙");
  expect(save.mock.calls[0][1].revision).toBe("v1");
  expect(editor().getText()).toContain("续写草稿正文");
  expect(editor().getHTML()).toContain("旧钥匙");
  fireEvent.click(copies[1]);
  expect(editor().getHTML()).not.toContain("旧钥匙");
  fireEvent.click(copies[2]);
  expect(editor().getHTML()).toContain("旧钥匙");
});

it.each([false, true])("merges a store-corrected Flag title into the copy without replacing newer typing (%s)", async later => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原文")]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([flaggedCopy()]);
  let finish!: () => void;
  const save = vi.spyOn(projectApi, "saveRecoveryDraft").mockImplementationOnce((_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "draft2", content: doc.content.replace("钥匙", "旧钥匙") });
  })).mockImplementation(async (_, doc) => doc);
  await start();
  fireEvent.click(screen.getByLabelText("恢复草稿").querySelector("button")!);
  act(() => { editor().chain().setTextSelection(1).insertContent("第一笔").run(); });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  if (later) act(() => { editor().chain().setTextSelection(1).insertContent("第二笔").run(); });
  await act(async () => finish());
  expect(editor().getHTML()).toContain("旧钥匙");
  expect(editor().getText()).toContain(later ? "第二笔第一笔草稿正文" : "第一笔草稿正文");
  if (later) {
    expect(save.mock.calls[1][1].revision).toBe("draft2");
    expect(save.mock.calls[1][1].content).toContain("旧钥匙");
  }
});

it("allows a formal note to take a recovery copy's name from the context menu", async () => {
  const note: ProjectDocument = { ...manuscript("补充"), kind: "note" };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([note]);
  vi.spyOn(projectApi, "listRecoveryDrafts").mockResolvedValue([recoveryCopy("body")]);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => doc);
  await start();
  fireEvent.contextMenu(document.querySelector('[data-document-id="shared"]')!);
  fireEvent.click(screen.getByText("重命名"));
  fireEvent.change(screen.getByPlaceholderText("文档标题"), { target: { value: "草稿甲" } });
  await act(async () => { fireEvent.click(document.querySelector(".delete-dialog-actions .primary-action")!); });
  expect(save).toHaveBeenCalledWith("p", expect.objectContaining({ id: "shared", title: "草稿甲" }));
  expect(screen.queryByText("同一文档类型下不能使用重复标题。")).toBeNull();
});

async function importBackup() {
  vi.mocked(openFileDialog).mockResolvedValue("backup.loreweave");
  fireEvent.click(screen.getByTitle("项目管理"));
  await act(async () => { fireEvent.click(screen.getByText(/导入项目备份/, { selector: "button" })); });
}

it("distinguishes a rejected archive from a project that was already imported", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("正文")]);
  vi.spyOn(projectApi, "importProject").mockRejectedValue(Error("文件损坏"));
  await start();
  await importBackup();
  expect(screen.getByRole("alert").textContent).toContain("导入备份失败 · Error: 文件损坏");
  expect(screen.queryByText(/无需重复导入/)).toBeNull();
});

it("distinguishes an edit made during import from a preflight failure", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("正文")]);
  let finish!: () => void;
  const restore = vi.spyOn(projectApi, "importProject").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ id: "copy", name: "备份副本" });
  }));
  const save = vi.spyOn(projectApi, "saveDocument").mockRejectedValue(Error("file locked"));
  await start();
  await importBackup();
  act(() => { editor().commands.setContent("<p>导入期间继续写</p>"); });
  await act(async () => finish());
  expect(save).toHaveBeenCalledTimes(1);
  expect(restore).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("无需重复导入");
  expect(editor().getText()).toBe("导入期间继续写");
  expect(recoverable("p", [])[0].document.content).toContain("导入期间继续写");
  fireEvent.click(document.querySelector(".project-select")!);
  expect(screen.getByText("备份副本")).toBeTruthy();
});

it("does not start importing if saving fails", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("原稿")]);
  vi.spyOn(projectApi, "saveDocument").mockRejectedValue(Error("disk full"));
  const restore = vi.spyOn(projectApi, "importProject");
  await start();
  act(() => { editor().commands.setContent("<p>未保存的正文</p>"); });
  await importBackup();
  expect(restore).not.toHaveBeenCalled();
  expect(screen.getAllByText(/尚未导入备份/).length).toBeGreaterThan(0);
  expect(editor().getText()).toBe("未保存的正文");
});

it("keeps a successfully imported project selectable when opening it fails", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([manuscript("当前正文")]).mockRejectedValueOnce(Error("busy"));
  const restore = vi.spyOn(projectApi, "importProject").mockResolvedValue({ id: "copy", name: "备份副本" });
  await start();
  await importBackup();
  expect(restore).toHaveBeenCalledTimes(1);
  expect(screen.getAllByText(/无需重复导入/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/导入备份失败/)).toBeNull();
  expect(editor().getText()).toBe("当前正文");
  fireEvent.click(document.querySelector(".project-select")!);
  expect(screen.getByText("备份副本")).toBeTruthy();
});

it("does not start a second import or follow a late import into a different project", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => [manuscript(id + "的正文")]);
  let finish!: () => void;
  const restore = vi.spyOn(projectApi, "importProject").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ id: "copy", name: "备份副本" });
  }));
  await start();
  await importBackup();
  await act(async () => { fireEvent.click(screen.getByText(/导入项目备份/, { selector: "button" })); });
  expect(restore).toHaveBeenCalledTimes(1);
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  await act(async () => finish());
  expect(editor().getText()).toBe("b的正文");
  fireEvent.click(document.querySelector(".project-select")!);
  expect(screen.getByText("备份副本")).toBeTruthy();
});

async function imagePickerTest() {
  // jsdom has no bitmap decoder. The Edge suite exercises actual PNG decoding.
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => {
    if (blob.size < 33) throw Error("truncated PNG");
    return { close: vi.fn() };
  }));
  const first = { ...manuscript(""), content: JSON.stringify({
    type: "doc", content: ["ABC", "XYZ"].map(text => ({ type: "paragraph", content: [{ type: "text", text }] })),
  }) };
  const second = { ...manuscript("第二篇正文"), id: "second", title: "第二章", sortOrder: 1 };
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([first, second]);
  vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => doc);
  const downloads: ((id: string) => void)[] = [];
  const remote = vi.spyOn(projectApi, "importRemoteImage").mockImplementation(() => new Promise(resolve => {
    downloads.push(id => resolve({ id, path: "/p/" + id + ".png" }));
  }));
  await start();
  editor().view.setProps({ handleScrollToSelection: () => true });
  act(() => { editor().commands.setTextSelection(4); });
  fireEvent.click(document.querySelector(".image-insert-trigger")!);
  const online = (name: string) => {
    fireEvent.click(screen.getByText("在线图片"));
    fireEvent.change(screen.getByPlaceholderText("https://example.com/image.png"), {
      target: { value: "https://example.org/" + name + ".png" },
    });
    fireEvent.click(screen.getByText("插入在线图片"));
  };
  const open = (id: string) => act(async () => { fireEvent.click(document.querySelector('[data-document-id="' + id + '"]')!); });
  const images = () => editor().getJSON().content!.filter(n => n.type === "image").map(n => n.attrs!.assetId);
  return { downloads, remote, online, open, images };
}

it.each(["forward", "reverse", "together"])("keeps both online images in the submitting chapter (%s)", async order => {
  const { online, downloads, images, open } = await imagePickerTest();
  online("A");
  online("B");
  expect(downloads).toHaveLength(2);
  if (order === "together") {
    await act(async () => { downloads[0]("A"); downloads[1]("B"); });
  } else {
    const reverse = order === "reverse";
    await act(async () => downloads[reverse ? 1 : 0](reverse ? "B" : "A"));
    expect.soft(images()).toEqual(reverse ? [] : ["A"]);
    await act(async () => downloads[reverse ? 0 : 1](reverse ? "A" : "B"));
  }
  expect.soft(images()).toEqual(["A", "B"]);
  await open("second");
  expect(editor().getText()).toBe("第二篇正文");
  expect(images()).toEqual([]);
});

it.each(["local", "remote"])("tracks the %s picker position through edits without taking the new caret", async source => {
  const { online, downloads, images } = await imagePickerTest();
  let finish!: () => void;
  if (source === "local") {
    vi.mocked(openFileDialog).mockImplementation(() => new Promise(resolve => { finish = () => resolve("A.png"); }));
    vi.spyOn(projectApi, "importLocalImage").mockResolvedValue({ id: "A", path: "/p/A.png" });
    fireEvent.click(screen.getByText("选择本地图片"));
  } else {
    online("A");
    finish = () => downloads[0]("A");
  }
  act(() => {
    editor().chain().insertContentAt(1, "NEW").setTextSelection(9).insertContent("!").run();
  });
  await act(async () => finish());
  expect(images()).toEqual(["A"]);
  expect(editor().state.doc.child(0).textContent).toBe("NEWABC");
  expect(editor().state.doc.child(1).attrs.assetId).toBe("A");
  expect(editor().state.selection.$from.parent.textContent).toBe("!XYZ");
  expect(editor().state.selection.$from.parentOffset).toBe(1);
});

it.each(["document", "preview"])("cancels a download after a %s round trip", async change => {
  const { online, downloads, open, images } = await imagePickerTest();
  online("A");
  if (change === "document") {
    await open("second");
    await open("shared");
  } else {
    fireEvent.click(screen.getByText("◉ 预览"));
    fireEvent.click(screen.getByText("✎ 编辑"));
  }
  await act(async () => downloads[0]("A"));
  expect(images()).toEqual([]);
  expect(editor().state.doc.textContent).toBe("ABCXYZ");
  expect(projectApi.saveDocument).not.toHaveBeenCalled();
});

function pasteIllustration(html: string, files: File[] = []) {
  return act(async () => {
    fireEvent.paste(editor().view.dom, { clipboardData: {
      files, getData: (format: string) => format === "text/html" ? html : "",
    } });
  });
}

const illustrated = (src: string) => '<p><strong>上篇</strong></p><img src="' + src +
  '" data-image-width="42" data-image-alignment="left" alt="雪景"><p>下篇</p>';

const clipboardPng = {
  A: readFileSync("src-tauri/icons/32x32.png"),
  B: readFileSync("src-tauri/icons/64x64.png"),
  C: readFileSync("src-tauri/icons/128x128.png"),
};
type PngId = keyof typeof clipboardPng;
const pngSource = (id: PngId) => "data:image/png;base64," + clipboardPng[id].toString("base64");
const inlinePhoto = pngSource("A");
function pngAttachment(id: PngId) {
  const bytes = new Uint8Array(clipboardPng[id]);
  // Clipboard tools commonly give every picture the same file name.
  return Object.assign(new File([bytes], "image.png", { type: "image/png" }), {
    arrayBuffer: vi.fn(async () => bytes.buffer),
  });
}

function trackImportedPngs() {
  return vi.spyOn(projectApi, "importImageBytes").mockImplementation(async (_, bytes) => {
    const data = Buffer.from(bytes);
    const id = Object.entries(clipboardPng).find(([, png]) => data.equals(png))?.[0] ?? "?";
    return { id, path: "/p/" + id + ".png" };
  });
}

const mixedBlobs = '<p>前</p><img src="https://example.org/a.png">' +
  [..."BCB"].map(id => '<img src="blob:https://example.org/' + id + '">').join("") + "<p>后</p>";

function readableBlobUrls(available: string) {
  const read = vi.fn(async (url: string) => {
    const id = url.split("/").pop() as PngId;
    return { ok: available.includes(id), blob: async () => pngAttachment(id) };
  });
  vi.stubGlobal("fetch", read);
  return read;
}

it.each([
  ["first unreadable", 0, "BC"], ["empty", 0, "BC"], ["truncated", 0, "BC"],
  ["last unreadable", 2, "BC"], ["middle unreadable", 1, "BC"],
  ["only B readable", 0, "B"], ["only C readable", 0, "C"],
] as const)("keeps Blob B and C in their own slots with a broken BCB attachment (%s)", async (mode, index, available) => {
  const { remote } = await imagePickerTest();
  const save = trackImportedPngs();
  const read = readableBlobUrls(available);
  const files = [pngAttachment("B"), pngAttachment("C"), pngAttachment("B")];
  const bad = files[index];
  if (mode === "empty" || mode === "truncated") {
    const bytes = new Uint8Array(clipboardPng.B.subarray(0, mode === "empty" ? 0 : 12));
    Object.defineProperty(bad, "size", { value: bytes.length });
    bad.arrayBuffer.mockResolvedValue(bytes.buffer);
  } else bad.arrayBuffer.mockRejectedValue(Error("clipboard released"));
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration(mixedBlobs, files);
  expect(editor().getJSON().content!.map(n => n.attrs?.assetId ?? n.attrs?.src ?? n.content?.[0].text)).toEqual([
    "前", "https://example.org/a.png", "B", "C", "B", "后",
  ]);
  expect(remote).not.toHaveBeenCalled();
  expect(read.mock.calls.every(([url]) => url.startsWith("blob:"))).toBe(true);
  expect(new Set(read.mock.calls.map(([url]) => url)).size).toBe(read.mock.calls.length);
  for (const file of files) expect(file.arrayBuffer.mock.calls.length).toBeLessThanOrEqual(1);
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/有图片无法导入/)).toBeNull();
});

it.each(["unreadable", "no decoder"])("reports ambiguous pictures when neither Blob URL works (%s)", async mode => {
  await imagePickerTest();
  const save = trackImportedPngs();
  readableBlobUrls("");
  const first = pngAttachment("B");
  if (mode === "no decoder") {
    vi.stubGlobal("createImageBitmap", undefined);
    const header = new Uint8Array(clipboardPng.B.subarray(0, 45));
    Object.defineProperty(first, "size", { value: header.length });
    first.arrayBuffer.mockResolvedValue(header.buffer);
  } else first.arrayBuffer.mockRejectedValue(Error("clipboard released"));
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration(mixedBlobs, [first, pngAttachment("C"), pngAttachment("B")]);
  expect(save).not.toHaveBeenCalled();
  expect(editor().state.doc.textContent).toBe("前〔图片未导入〕〔图片未导入〕〔图片未导入〕后");
  expect(screen.getByRole("alert").textContent).toContain("有图片无法导入");
});

it("uses the other two verified copies when a repeated Blob and both original URLs are unavailable", async () => {
  const { images } = await imagePickerTest();
  const save = trackImportedPngs();
  readableBlobUrls("");
  const first = pngAttachment("B");
  first.arrayBuffer.mockRejectedValue(Error("clipboard released"));
  const tag = (id: string) => '<img src="blob:https://example.org/' + id + '">';
  const html = '<p>前</p><img src="https://example.org/a.png"><img src="https://example.org/d.png">' +
    [..."BCBB"].map(tag).join("") + "<p>后</p>";
  await pasteIllustration(html, [first, pngAttachment("C"), pngAttachment("B"), pngAttachment("B")]);
  expect(images().slice(2)).toEqual(["B", "C", "B", "B"]);
  expect(save).toHaveBeenCalledTimes(2);
});

for (const kind of ["base64", "blob"]) {
  const embedded = (id: string) => kind === "blob" ? "blob:https://example.org/" + id : pngSource(id as PngId);
  it.each([
    ["ABB", "ABB"], ["ABB", "BB"], ["ABB", "AB"],
    ["ABBC", "ABC"], ["ABCB", "ABC"], ["ABBC", "BBC"], ["ABCB", "BCB"],
    ["BABC", "BAC"], ["BBCA", "BCA"], ["ABACB", "ABC"],
  ])("keeps HTTPS A and " + kind + " pictures in %s with attachments %s", async (order, attachments) => {
    const { remote } = await imagePickerTest();
    const save = trackImportedPngs();
    const url = "https://example.org/a.png";
    const tags = [...order].map(id => '<img src="' + (id === "A" ? url : embedded(id)) + '">');
    act(() => { editor().commands.selectAll(); });
    await pasteIllustration("<p>前</p>" + tags.join("") + "<p>后</p>", [...attachments].map(id => pngAttachment(id as PngId)));
    const images = editor().getJSON().content!.filter(n => n.type === "image");
    expect(images.map(n => n.attrs!.assetId ?? n.attrs!.src)).toEqual([...order].map(id => id === "A" ? url : id));
    expect(editor().state.doc.textContent).toBe("前后");
    expect(remote).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(new Set(order).size - 1);
  });

  it.each([["AB", "AB"], ["AAB", "AB"], ["AAB", "AAB"], ["ABB", "ABB"], ["ABAAB", "ABAAB"]])(
    "matches " + kind + " pictures %s to attachments %s before reusing an import", async (order, attachments) => {
      const { images } = await imagePickerTest();
      const save = trackImportedPngs();
      const tags = [...order].map((key, i) => '<img src="' + embedded(key) + '" data-image-width="' + (40 + i) + '">');
      const files = [...attachments].map(key => pngAttachment(key as PngId));
      act(() => { editor().commands.selectAll(); });
      await pasteIllustration("<p>前</p>" + tags.join("") + "<p>后</p>", files);
      expect(images()).toEqual([...order]);
      expect(save).toHaveBeenCalledTimes(2);
      expect(editor().getJSON().content!.filter(n => n.type === "image").map(n => n.attrs?.width)).toEqual(tags.map((_, i) => 40 + i));
      expect(editor().state.doc.textContent).toBe("前后");
      act(() => { editor().commands.undo(); });
      expect(editor().state.doc.textContent).toBe("ABCXYZ");
    },
  );
}

it.each([
  ["ABB", "ABB"], ["ABB", "AB"], ["ABB", "B"], ["ABB", "BB"],
  ["BBA", "BBA"], ["BBA", "BA"], ["BBA", "B"], ["BBA", "BB"],
])("matches mixed inline A and repeated Blob B in %s with attachments %s", async (order, attachments) => {
  const { images } = await imagePickerTest();
  const save = trackImportedPngs();
  const tags = [...order].map(id => '<img src="' + (id === "A" ? pngSource("A") : "blob:https://example.org/b") + '">');
  const files = [...attachments].map(id => pngAttachment(id === "A" ? "A" : "B"));
  await pasteIllustration("<p>图前</p>" + tags.join("") + "<p>图后</p>", files);
  expect(images()).toEqual([...order]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/有图片无法导入/)).toBeNull();
});

it.each(["unreadable", "unsupported", "oversize", "empty-read", "image-only", "truncated"])(
  "recovers the original embedded PNG when its attachment fails (%s)", async mode => {
    const { images } = await imagePickerTest();
    const save = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue({ id: "saved", path: "/p/saved.png" });
    const file = pngAttachment("B");
    if (mode === "unsupported") {
      Object.defineProperties(file, { name: { value: "image.bmp" }, type: { value: "image/bmp" } });
    } else if (mode === "truncated") {
      Object.defineProperty(file, "size", { value: 12 });
      file.arrayBuffer.mockResolvedValue(new Uint8Array(clipboardPng.A.subarray(0, 12)).buffer);
    } else if (mode === "oversize") Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
    else if (mode === "empty-read") file.arrayBuffer.mockResolvedValue(new ArrayBuffer(0));
    else file.arrayBuffer.mockRejectedValue(Error("clipboard released"));
    const src = pngSource("A");
    await pasteIllustration(mode === "image-only" ? '<img src="' + src + '">' : illustrated(src), [file]);
    expect(save).toHaveBeenCalledExactlyOnceWith("p", [...clipboardPng.A], "png");
    expect(images()).toEqual(["saved"]);
    expect(screen.queryByText(/有图片无法导入/)).toBeNull();
    if (mode === "oversize" || mode === "unsupported") expect(file.arrayBuffer).not.toHaveBeenCalled();
  },
);

it.each(["browser", "native", "disk"])("retries an alternative only after a decode failure (%s)", async mode => {
  const { images } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue({ id: "saved", path: "/p/saved.png" });
  if (mode === "browser") vi.mocked(createImageBitmap).mockRejectedValueOnce(Error("unable to decode"));
  else save.mockRejectedValueOnce(mode === "native" ? "IMAGE_DECODE_FAILED: bad pixels" : "disk full");
  await pasteIllustration(illustrated(pngSource("A")), [pngAttachment("B")]);
  const original = [...clipboardPng.A], attachment = [...clipboardPng.B];
  expect(save.mock.calls.map(call => call[1])).toEqual(
    mode === "browser" ? [original] : mode === "native" ? [attachment, original] : [attachment],
  );
  expect(images()).toEqual(mode === "disk" ? [] : ["saved"]);
});

it("cancels a mixed clipboard import when the editor session ends during byte comparison", async () => {
  const { open, images } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes");
  const first = pngAttachment("A");
  let resume!: () => void;
  first.arrayBuffer.mockImplementationOnce(() => new Promise(resolve => {
    resume = () => resolve(new Uint8Array(clipboardPng.A).buffer);
  }));
  const tag = '<img src="blob:https://example.org/b">';
  await pasteIllustration(illustrated(inlinePhoto) + tag + tag, [first, pngAttachment("B")]);
  expect(first.arrayBuffer).toHaveBeenCalledTimes(1);
  await open("second");
  await open("shared");
  await act(async () => resume());
  expect(save).not.toHaveBeenCalled();
  expect(images()).toEqual([]);
  expect(editor().state.doc.textContent).toBe("ABCXYZ");
});

it("retries only another file for the same source when the first repeated Blob cannot be read", async () => {
  const { images } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockImplementation(async (_, bytes) =>
    ({ id: Buffer.from(bytes).equals(clipboardPng.A) ? "A" : "B", path: "/p/photo.png" }));
  const first = pngAttachment("A");
  first.arrayBuffer.mockRejectedValue(Error("unreadable"));
  const tag = (id: string) => '<img src="blob:https://example.org/' + id + '">';
  await pasteIllustration("<p>前</p>" + tag("a") + tag("a") + tag("b"), [first, pngAttachment("A"), pngAttachment("B")]);
  expect(images()).toEqual(["A", "A", "B"]);
  expect(save.mock.calls.map(call => call[1])).toEqual([[...clipboardPng.A], [...clipboardPng.B]]);
});

it("rejects invalid inline data after a failed attachment without shifting the following file", async () => {
  const { images } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue({ id: "B", path: "/p/b.png" });
  const first = pngAttachment("A");
  first.arrayBuffer.mockRejectedValue(Error("unreadable"));
  const invalid = pngSource("A").replace("image/png", "image/bmp");
  await pasteIllustration(illustrated(invalid) + '<img src="blob:https://example.org/b">', [first, pngAttachment("B")]);
  expect(save).toHaveBeenCalledExactlyOnceWith("p", [...clipboardPng.B], "png");
  expect(images()).toEqual(["B"]);
  expect(editor().state.doc.textContent).toBe("ABC上篇〔图片未导入〕下篇XYZ");
});

it.each(["base64", "base64-file", "blob-file"])("imports %s in a rich paste without persisting a temporary URL", async kind => {
  const { remote } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue({ id: "own", path: "/p/own.png" });
  act(() => { editor().commands.selectAll(); });
  const src = kind === "blob-file" ? "blob:https://example.org/tmp" : inlinePhoto;
  await pasteIllustration(illustrated(src), kind === "base64" ? [] : [pngAttachment("B")]);
  expect(save).toHaveBeenCalledExactlyOnceWith("p", [...clipboardPng[kind === "base64" ? "A" : "B"]], "png");
  expect(remote).not.toHaveBeenCalled();
  expect(editor().getJSON().content).toMatchObject([
    { type: "paragraph", content: [{ text: "上篇", marks: [{ type: "bold" }] }] },
    { type: "image", attrs: { src: "/p/own.png", assetId: "own", width: 42, alignment: "left", alt: "雪景" } },
    { type: "paragraph", content: [{ text: "下篇" }] },
  ]);
  expect(JSON.stringify(editor().getJSON())).not.toContain(src);
  act(() => { editor().commands.undo(); });
  expect(editor().state.doc.textContent).toBe("ABCXYZ");
});

it("copies each original asset once across projects, even with matching destination IDs", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  const photo = { type: "image", attrs: { src: "asset://old", assetId: "same", width: 43, alignment: "right" } };
  const original = { ...manuscript("A"), content: JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "前文" }] }, photo, photo,
    { type: "paragraph", content: [{ type: "text", text: "后文" }] },
  ] }) };
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => id === "a" ? [original] : [manuscript("B")]);
  vi.spyOn(projectApi, "listImageAssets").mockImplementation(async id => [{ id: "same", path: "/" + id + "/same.png" }]);
  vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => doc);
  const copy = vi.spyOn(projectApi, "copyProjectImage").mockResolvedValue({ id: "new", path: "/b/new.png" });
  await start();
  const doc = editor().state.doc;
  const html = editor().view.serializeForClipboard(doc.slice(0, doc.content.size)).dom.innerHTML;
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration(html);
  expect(copy).not.toHaveBeenCalled();
  expect(editor().state.doc.eq(doc)).toBe(true);
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  expect(editor().getText()).toBe("B");
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration(html);
  expect(copy).toHaveBeenCalledExactlyOnceWith("b", "a", "same");
  const content = editor().getJSON().content!;
  expect(content.map(n => n.attrs?.assetId ?? n.content?.[0].text)).toEqual(["前文", "new", "new", "后文"]);
  expect(content[1].attrs).toMatchObject({ src: "/b/new.png", width: 43, alignment: "right" });
  expect(content[2].attrs).toEqual(content[1].attrs);
  expect(JSON.stringify(content)).not.toContain("/a/");
});

it.each(["asset://localhost/", "https://asset.localhost/"])("copies a legacy foreign asset under %s without forwarding its path", async origin => {
  const { images, remote } = await imagePickerTest();
  const copy = vi.spyOn(projectApi, "copyProjectImage").mockResolvedValue({ id: "here", path: "/p/here.png" });
  const src = origin + encodeURIComponent("C:\\工作区\\old-project\\assets\\old.png");
  await pasteIllustration(illustrated(src).replace("<img", '<img data-asset-id="old"'));
  expect(copy).toHaveBeenCalledExactlyOnceWith("p", "old-project", "old");
  expect(remote).not.toHaveBeenCalled();
  expect(images()).toEqual(["here"]);
});

it("keeps separate owners for identically numbered local images in one rich paste", async () => {
  const { images } = await imagePickerTest();
  const copy = vi.spyOn(projectApi, "copyProjectImage").mockImplementation(async (_, owner) =>
    ({ id: "from-" + owner, path: "/p/" + owner + ".png" }));
  const image = (id: string) => '<img src="asset://localhost/' + id + '/pic.png" data-asset-id="x" data-loreweave-project="' + id + '">';
  await pasteIllustration("<p>开头</p>" + image("p") + image("a") + image("b") + image("a"));
  expect(copy.mock.calls).toEqual([["p", "a", "x"], ["p", "b", "x"]]);
  expect(images()).toEqual(["x", "from-a", "from-b", "from-a"]);
});

it("uses a single file for a temporary source alongside a self-contained image", async () => {
  const { images } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockImplementation(async (_, bytes) =>
    ({ id: Buffer.from(bytes).equals(clipboardPng.A) ? "A" : "B", path: "/p/photo.png" }));
  await pasteIllustration(illustrated(inlinePhoto) + '<img src="blob:https://example.org/gone">', [pngAttachment("B")]);
  expect(save.mock.calls).toEqual([["p", [...clipboardPng.A], "png"], ["p", [...clipboardPng.B], "png"]]);
  expect(images()).toEqual(["A", "B"]);
});

it("preserves good text and images when one embedded source in a mixed paste fails", async () => {
  const { remote } = await imagePickerTest();
  const save = vi.spyOn(projectApi, "importImageBytes").mockResolvedValue({ id: "photo", path: "/p/photo.png" });
  const raw = '<img src="' + inlinePhoto + '">';
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration('<p>前</p>' + raw + '<img src="data:image/png;base64,!"><p>中</p>' +
    '<img src="https://example.org/online.png">' + raw + '<p>后</p>');
  expect(save).toHaveBeenCalledTimes(1);
  expect(remote).not.toHaveBeenCalled();
  expect(editor().getJSON().content!.map(n => n.attrs?.assetId ?? n.attrs?.src ?? n.content?.[0].text)).toEqual([
    "前", "photo", "〔图片未导入〕", "中", "https://example.org/online.png", "photo", "后",
  ]);
  expect(JSON.stringify(editor().getJSON())).not.toContain("base64");
  expect(screen.getByRole("alert").textContent).toContain("有图片无法导入");
});

it("keeps selected text if the only foreign asset has gone missing", async () => {
  const { images } = await imagePickerTest();
  const copy = vi.spyOn(projectApi, "copyProjectImage").mockRejectedValue(Error("missing"));
  act(() => { editor().commands.selectAll(); });
  await pasteIllustration('<img src="asset://localhost/a/assets/lost.jpg" data-asset-id="lost">');
  expect(copy).toHaveBeenCalledWith("p", "a", "lost");
  expect(images()).toEqual([]);
  expect(editor().state.doc.textContent).toBe("ABCXYZ");
});

it.each(["typing", "rewrite", "preview", "switch"])("protects a delayed rich clipboard insertion during %s", async mode => {
  const { open, images } = await imagePickerTest();
  let finish!: () => void;
  vi.spyOn(projectApi, "importImageBytes").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ id: "local", path: "/p/local.png" });
  }));
  act(() => { editor().commands.setTextSelection({ from: 2, to: 4 }); });
  await pasteIllustration(illustrated(inlinePhoto));
  expect(editor().state.doc.textContent).toBe("ABCXYZ");
  expect(projectApi.saveDocument).not.toHaveBeenCalled();
  if (mode === "switch") {
    await open("second");
    await open("shared");
  } else if (mode === "preview") {
    fireEvent.click(screen.getByText("◉ 预览"));
    fireEvent.click(screen.getByText("✎ 编辑"));
  } else if (mode === "rewrite") act(() => { editor().commands.insertContent("续写"); });
  else act(() => { editor().chain().insertContentAt(1, "先").setTextSelection(7).insertContent("续写").run(); });
  await act(async () => finish());
  expect(images()).toEqual(mode === "typing" ? ["local"] : []);
  if (mode === "typing") {
    expect(editor().state.doc.textContent).toBe("先A上篇下篇续写XYZ");
    expect(editor().state.selection.$from.parent.textContent).toBe("续写XYZ");
    act(() => { editor().commands.undo(); });
    expect(editor().state.doc.textContent).toBe("先ABC续写XYZ");
  } else {
    expect(editor().state.doc.textContent).toBe(mode === "rewrite" ? "A续写XYZ" : "ABCXYZ");
  }
});

it("downloads repeated image sources once per paste and inserts every occurrence", async () => {
  const { remote, images } = await imagePickerTest();
  remote.mockImplementation(async (_, url) => ({ id: new URL(url).pathname.slice(1), path: "/p/local.png" }));
  const html = ["A", "B", "A"].map(id => '<img src="https://example.org/' + id + '">').join("");
  await act(async () => {
    fireEvent.paste(editor().view.dom, { clipboardData: {
      files: [], getData: (format: string) => format === "text/html" ? html : "",
    } });
  });
  expect(images()).toEqual(["A", "B", "A"]);
  expect(remote).toHaveBeenCalledTimes(2);
  act(() => { editor().commands.undo(); });
  expect(images()).toEqual([]);
});

it("clears the pending paste message as soon as preview cancels the insertion", async () => {
  const { downloads, images } = await imagePickerTest();
  fireEvent.paste(editor().view.dom, { clipboardData: {
    files: [], getData: (format: string) => format === "text/uri-list" ? "https://example.org/x.png" : "",
  } });
  expect(screen.getByText("正在获取图片…")).toBeTruthy();
  fireEvent.click(screen.getByText("◉ 预览"));
  expect(screen.queryByText("正在获取图片…")).toBeNull();
  fireEvent.click(screen.getByText("✎ 编辑"));
  await act(async () => downloads[0]("late"));
  expect(images()).toEqual([]);
  expect(screen.queryByText("图片已导入")).toBeNull();
});

it.each(["success", "cancel", "failure"])("orders a paste and URL behind an open local picker (%s)", async result => {
  const { online, downloads, images } = await imagePickerTest();
  let close!: (path: string | null) => void;
  vi.mocked(openFileDialog).mockImplementation(() => new Promise(resolve => { close = resolve; }));
  vi.spyOn(projectApi, "importLocalImage").mockImplementation(async () => {
    if (result === "failure") throw Error("读取失败");
    return { id: "local", path: "/p/local.png" };
  });
  fireEvent.click(screen.getByText("选择本地图片"));
  fireEvent.paste(editor().view.dom, { clipboardData: {
    files: [], getData: (format: string) => format === "text/uri-list" ? "https://example.org/paste.png" : "",
  } });
  online("remote");
  await act(async () => { downloads[1]("remote"); downloads[0]("paste"); });
  expect(images()).toEqual([]);
  await act(async () => close(result === "cancel" ? null : "local.png"));
  const before = result === "success" ? ["local", "paste"] : ["paste"];
  expect(images()).toEqual([...before, "remote"]);
  act(() => { editor().commands.undo(); });
  expect(images()).toEqual(before);
});

it("keeps the newer form and queues an online address without downloading a copy", async () => {
  const { online, remote, downloads } = await imagePickerTest();
  online("first");
  const input = screen.getByPlaceholderText<HTMLInputElement>("https://example.com/image.png");
  const url = "https://example.org/second.png";
  fireEvent.change(input, { target: { value: url } });
  await act(async () => downloads[0]("first"));
  expect(screen.getByPlaceholderText<HTMLInputElement>("https://example.com/image.png").value).toBe(url);
  fireEvent.click(screen.getByLabelText("保存一份本地副本"));
  await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
  expect(remote).toHaveBeenCalledTimes(1);
  expect(editor().getJSON().content!.filter(n => n.type === "image").map(n => n.attrs)).toMatchObject([
    { assetId: "first" }, { assetId: null, src: url },
  ]);
});

it("still inserts a later download if an earlier one fails", async () => {
  const { online, remote, downloads, images } = await imagePickerTest();
  let fail!: () => void;
  remote.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(Error("网络中断")); }));
  online("A");
  online("B");
  await act(async () => downloads[0]("B"));
  expect(images()).toEqual([]);
  await act(async () => fail());
  expect(images()).toEqual(["B"]);
});

it("discards a late image insertion on switching to a cloned project", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => [manuscript(id + "的正文")]);
  vi.mocked(openFileDialog).mockResolvedValue("封面.png");
  let finish!: () => void;
  vi.spyOn(projectApi, "importLocalImage").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ id: "asset-a", path: "/a.png" });
  }));
  await start();
  fireEvent.click(document.querySelector(".image-insert-trigger")!);
  await act(async () => { fireEvent.click(screen.getByText("选择本地图片")); });
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  await act(async () => finish());
  expect(editor().getText()).toBe("b的正文");
  expect(JSON.stringify(editor().getJSON())).not.toContain("asset-a");
  expect(recoverable("b", [])).toEqual([]);
});

const editProfile = async () => {
  await act(async () => { fireEvent.click(document.querySelector(".lw-summary button")!); });
};

it("retains the committed position and version after a successful move", async () => {
  const original = manuscript("移动前");
  const read = vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([original])
    .mockRejectedValue(Error("refresh unavailable"));
  vi.spyOn(projectApi, "listDirectories").mockResolvedValue([{ id: "folder", kind: "body", title: "卷一", documentCount: 0, sortOrder: 0 }]);
  const move = vi.spyOn(projectApi, "moveDocument").mockResolvedValue([
    { id: "shared", directoryId: "folder", sortOrder: 0, previousRevision: "v1", revision: "after-move" },
  ]);
  await start();
  await dropOn('[data-directory-id="folder"]');
  expect(move).toHaveBeenCalledWith("p", "shared", "folder", "v1");
  expect(read).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".directory-node [data-document-id]")).toBeTruthy();
  act(() => { editor().commands.setContent("<p>移动之后</p>"); });
  expect(recoverable("p", [original])[0].document).toMatchObject({ directoryId: "folder", revision: "after-move" });
});

it("does not open a stale profile over an edit made while the document is loading", async () => {
  const original = manuscript("原稿", true);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([original]);
  let finish!: () => void;
  vi.spyOn(projectApi, "readDocument").mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ...manuscript("远端更新", true), revision: "remote" });
  }));
  await start();
  await editProfile();
  act(() => { editor().commands.setContent("<p>本地仍在编辑</p>"); });
  await act(async () => finish());
  expect(document.querySelector(".lw-profile-dialog")).toBeNull();
  expect(editor().getText()).toBe("本地仍在编辑");
  expect(recoverable("p", [original])[0].document.revision).toBe("v1");
});

function notifyMcp(ids: string[], projectId = "p") {
  const delta = { documentIds: ids, directories: false, types: false, drafts: false, timeline: false, workbench: false };
  window.dispatchEvent(new CustomEvent("loreweave-mcp-changed", { detail: { projectId, delta } }));
}

const tickRefresh = (ms = 650) => act(async () => vi.advanceTimersByTimeAsync(ms));

const workbench = (brief:string) => ({profile:{...initialProfile,brief},plans:[]});
async function openWriting() {
  await act(async()=>{fireEvent.click(screen.getByTitle("待处理包含所有需复核的批注"));});
  fireEvent.click(screen.getByText("创作资料",{exact:true}));
}
const writingPreview = () => (screen.queryByLabelText("创作资料复制预览") as HTMLTextAreaElement|null)?.value ?? "";
const includeBrief = () => fireEvent.click(screen.getByLabelText("附上项目创作说明"));
const refreshBrief = async () => {
  const delta={documentIds:[],directories:false,types:false,drafts:false,timeline:false,workbench:true};
  act(()=>{window.dispatchEvent(new CustomEvent("loreweave-mcp-changed",{detail:{projectId:"p",delta}}));});
  await tickRefresh();
};

it.each(["可补写结尾",""])("writing brief immediately uses the saved profile instead of the old %s",async old=>{
  const copied=vi.fn();
  vi.stubGlobal("navigator",{...navigator,clipboard:{writeText:copied}});
  const saved=workbench("结尾由作者写，禁止代写");
  readBench.mockResolvedValue(workbench(old));
  vi.spyOn(libraryApi,"load").mockResolvedValue({...workbench(old),revision:"1",entries:[]});
  vi.spyOn(libraryApi,"save").mockResolvedValue({...saved,revision:"2",entries:[]});
  await start();
  fireEvent.click(screen.getByTitle("项目管理"));
  await act(async()=>{fireEvent.click(screen.getByText(/项目设置/));});
  fireEvent.change(screen.getByLabelText(/创作说明（可选）/),{target:{value:saved.profile.brief}});
  let finish!:(r:ReturnType<typeof workbench>)=>void;
  readBench.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  await act(async()=>{fireEvent.click(screen.getByText("保存项目设置"));});
  expect(screen.getByText("已保存到本机")).toBeTruthy();
  fireEvent.click(document.querySelector('.memory-center [title="关闭"]')!);
  await openWriting();
  expect(screen.queryByText("可补写结尾")).toBeNull();
  includeBrief();
  expect(writingPreview()).toContain(saved.profile.brief);
  await act(async()=>{fireEvent.click(screen.getByText("复制创作资料"));});
  expect(copied).toHaveBeenCalledWith(writingPreview());
  await act(async()=>finish(saved));
  expect(writingPreview()).toContain(saved.profile.brief);
});
it("writing brief pauses stale copies during external reload, retries errors and ignores late responses",async()=>{
  const copied=vi.fn();
  vi.stubGlobal("navigator",{...navigator,clipboard:{writeText:copied}});
  readBench.mockResolvedValue(workbench("可补写结尾"));
  await start();
  await openWriting();
  includeBrief();
  expect(writingPreview()).toContain("可补写结尾");
  let old!:(r:ReturnType<typeof workbench>)=>void;
  readBench.mockReturnValueOnce(new Promise(resolve=>{old=resolve;}));
  await refreshBrief();
  expect(screen.queryByText("可补写结尾")).toBeNull();
  expect(writingPreview()).toBe("");
  const copy=screen.getByText("复制创作资料") as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  fireEvent.click(copy);
  expect(copied).not.toHaveBeenCalled();
  readBench.mockRejectedValueOnce(Error("offline"));
  await refreshBrief();
  expect(screen.getByRole("alert").textContent).toContain("创作说明");
  expect(copy.disabled).toBe(true);
  readBench.mockResolvedValue(workbench("结尾由我来写"));
  await act(async()=>{fireEvent.click(screen.getByText(/重新读取/));});
  await act(async()=>old(workbench("已过期的说明")));
  fireEvent.click(screen.getByText("清除旧选择"));
  includeBrief();
  expect(writingPreview()).toContain("结尾由我来写");
  expect(writingPreview()).not.toMatch(/可补写结尾|已过期/);
});

it("coalesces MCP notifications without rereading unaffected chapters or parallel requests", async () => {
  const list = vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("保留"), second]);
  const assets = vi.spyOn(projectApi, "listImageAssets");
  const dirs = vi.spyOn(projectApi, "listDirectories");
  let finish!: () => void;
  const changed = vi.spyOn(projectApi, "readChangedDocuments")
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }))
    .mockResolvedValue([{ ...manuscript("新内容"), id: "third", title: "第三章" }]);
  await start();
  const active = editor();
  const before = [assets.mock.calls.length, dirs.mock.calls.length];
  act(() => {
    notifyMcp(["shared"], "other");
    notifyMcp(["second"]);
    notifyMcp(["third", "second"]);
  });
  await tickRefresh(110);
  expect(changed).toHaveBeenCalledWith("p", ["second", "third"]);
  act(() => { notifyMcp(["fourth"]); });
  await tickRefresh(250);
  expect(changed).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await tickRefresh(110);
  expect(changed).toHaveBeenLastCalledWith("p", ["second", "third", "fourth"]);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[data-document-id="second"]')).toBeNull();
  expect(document.querySelector('[data-document-id="third"]')).toBeTruthy();
  expect(editor()).toBe(active);
  expect(editor().getText()).toBe("保留");
  expect(list).toHaveBeenCalledTimes(1);
  expect([assets.mock.calls.length, dirs.mock.calls.length]).toEqual(before);
});

it("falls back once to a complete workspace read when the incremental read fails", async () => {
  const list = vi.spyOn(projectApi, "listDocuments").mockResolvedValueOnce([manuscript("旧版")])
    .mockResolvedValue([{ ...manuscript("最新版"), revision: "v2" }]);
  const read = vi.spyOn(projectApi, "readChangedDocuments").mockRejectedValue(Error("read interrupted"));
  await start();
  act(() => notifyMcp(["shared"]));
  await tickRefresh(1500);
  expect(read).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(2);
  expect(editor().getText()).toBe("最新版");
});

it("discards queued and in-flight changes on switching to a project with matching document IDs", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async id => [manuscript(id + "的正文")]);
  let finish!: () => void;
  const read = vi.spyOn(projectApi, "readChangedDocuments").mockImplementationOnce(() =>
    new Promise(resolve => { finish = () => resolve([{ ...manuscript("前一项目的更新"), revision: "v2" }]); }));
  await start();
  act(() => notifyMcp(["shared"], "a"));
  await tickRefresh(110);
  act(() => notifyMcp(["other"], "a"));
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  await act(async () => finish());
  await tickRefresh();
  expect(editor().getText()).toBe("b的正文");
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["pending", "loading", "saving"])("resumes an MCP backfill after another chapter is edited (%s)", async mode => {
  const chapter = manuscript("林舟");
  const linked = JSON.parse(chapter.content);
  linked.content[0].content[0].marks = [{ type: "documentReference", attrs: { targetId: "late" } }];
  const rows = [{ ...chapter, content: JSON.stringify(linked), revision: "v2" },
    { ...manuscript("旅人", true), id: "late", title: "林舟" }];
  const list = vi.spyOn(projectApi, "listDocuments").mockResolvedValue([chapter, second]);
  const read = vi.spyOn(projectApi, "readChangedDocuments").mockResolvedValue(rows);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => ({ ...doc, revision: "local" }));
  await start();
  await act(async () => { fireEvent.click(document.querySelector('[data-document-id="second"]')!); });
  let finish!: () => void;
  if (mode === "loading") {
    read.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([chapter]); }));
    act(() => notifyMcp(["shared", "late"]));
    await tickRefresh(110);
  } else if (mode === "saving") {
    save.mockImplementationOnce((_, doc) => new Promise(resolve => { finish = () => resolve({ ...doc, revision: "local" }); }));
  }
  act(() => { editor().commands.setContent("<p>第二章刚写的新内容</p>"); });
  if (mode === "saving") await tickRefresh();
  if (mode !== "loading") {
    act(() => notifyMcp(["shared", "late"]));
    await tickRefresh(110);
    expect(read).not.toHaveBeenCalled();
  }
  if (mode !== "pending") await act(async () => finish());
  await tickRefresh(1000);
  expect(editor().getText()).toContain("刚写的新内容");
  expect(read).toHaveBeenCalledTimes(mode === "loading" ? 2 : 1);
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(document.querySelector('[data-document-id="shared"]')!); });
  expect(document.querySelector(".tiptap [data-document-reference]")?.textContent).toBe("林舟");
  act(() => { editor().chain().setTextSelection(3).insertContent("回来了").run(); });
  await tickRefresh();
  expect(save.mock.calls.at(-1)![1].revision).toBe("v2");
  expect(screen.queryByLabelText("冲突草稿")).toBeNull();
});

const linkPlan = {
  revision: "v2", allowed: { late: ["林舟"] },
  targets: [{ id: "late", title: "林舟", preview: "" }, { id: "other", title: "海港", preview: "" }],
};

it("reapplies only verified links to newer typing while resolving a stale body save", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("林舟")]);
  const save = vi.spyOn(projectApi, "saveDocument").mockRejectedValueOnce(Error("VERSION_CONFLICT"))
    .mockImplementation(async (_, doc) => ({ ...doc, revision: "v3" }));
  let finish!: () => void;
  const resolve = vi.spyOn(projectApi, "settingLinkRebase").mockImplementationOnce(
    () => new Promise(done => { finish = () => done(linkPlan); }));
  await start();
  act(() => { editor().commands.setContent("<p>林舟从海港出发</p>"); });
  await tickRefresh();
  expect(resolve).toHaveBeenCalledWith("p", "shared", "v1");
  act(() => { editor().commands.setContent("<p><strong>林舟</strong>从海港出发，继续写。</p>"); });
  await act(async () => finish());
  await tickRefresh();
  expect(save.mock.calls.map(([, doc]) => doc.revision)).toEqual(["v1", "v2", "v3"]);
  const latest = save.mock.calls[2][1].content;
  expect(latest).toContain("继续写");
  expect(latest).toContain('"bold"');
  expect(latest).toContain('"targetId":"late"');
  expect(latest).not.toContain('"targetId":"other"');
  expect(editor().getText()).toContain("继续写");
  expect(screen.queryByLabelText("冲突草稿")).toBeNull();
});

it.each([true, false])("keeps the local draft on a real conflict (verified first transition %s)", async verified => {
  const initial = manuscript("林舟");
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([initial]);
  const save = vi.spyOn(projectApi, "saveDocument").mockRejectedValue(Error("VERSION_CONFLICT"));
  const resolve = vi.spyOn(projectApi, "settingLinkRebase").mockResolvedValue(verified ? linkPlan : null);
  await start();
  act(() => { editor().commands.setContent("<p>林舟的本地草稿</p>"); });
  await tickRefresh(1500);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(verified ? 2 : 1);
  expect((screen.getByLabelText("冲突草稿") as HTMLTextAreaElement).value).toContain("本地草稿");
  expect(recoverable("p", [initial])[0].document.content).toContain("本地草稿");
});

it("shows new links and undoes just that batch without refetching a long manuscript", async () => {
  const person = manuscript("旅行者", true);
  const chapter = { ...manuscript("旅客"), id: "chapter" };
  const marked = (type: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "旅客", marks: [{ type, attrs: { targetId: person.id } }] },
  ] }] });
  const list = vi.spyOn(projectApi, "listDocuments").mockResolvedValue([person, chapter]);
  vi.spyOn(projectApi, "readDocument").mockResolvedValue(person);
  vi.spyOn(projectApi, "saveDocument").mockResolvedValue({
    ...person, revision: "v2", autoLinks: {
      settingId: person.id, title: person.title, batchId: "links", documentCount: 1, occurrences: 1,
      updates: [{ ...chapter, previousRevision: "v1", revision: "v2", content: marked("documentReference") }],
    },
  });
  const undo = vi.spyOn(projectApi, "undoSettingLinks").mockResolvedValue([
    { ...chapter, previousRevision: "v2", revision: "v3", content: marked("ignoreReference") },
  ]);
  await start();
  await editProfile();
  fireEvent.change(screen.getByLabelText(/^简短介绍/), { target: { value: "旅行者" } });
  await act(async () => { fireEvent.click(screen.getByText("保存设定")); });
  expect(screen.getByText(/1 篇正文.*旅客.*1 处/)).toBeTruthy();
  await act(async () => { fireEvent.click(document.querySelector('[data-document-id="chapter"]')!); });
  expect(document.querySelector(".tiptap [data-document-reference]")?.textContent).toBe("旅客");
  await act(async () => { fireEvent.click(screen.getByText("撤销本次关联")); });
  expect(undo).toHaveBeenCalledWith("p", "shared", "links");
  expect(screen.queryByText("撤销本次关联")).toBeNull();
  expect(document.querySelector(".tiptap [data-ignore-reference]")?.textContent).toBe("旅客");
  expect(list).toHaveBeenCalledTimes(1);
});

it("uses the complete saved setting with its matching body and revision for the next edit", async () => {
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("过时正文", true)]);
  const fresh = { ...manuscript("AI 补写的正文", true), revision: "v2" };
  vi.spyOn(projectApi, "readDocument").mockResolvedValue(fresh);
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementation(async (_, doc) => ({
    ...doc, revision: "v3", content: manuscript("AI 补写的正文，已保存").content,
  }));
  await start();
  await editProfile();
  fireEvent.change(screen.getByLabelText(/^简短介绍/), { target: { value: "修改后的简介" } });
  await act(async () => { fireEvent.click(screen.getByText("保存设定")); });
  expect(save.mock.calls[0][1]).toMatchObject({ revision: "v2", content: fresh.content });
  expect(editor().getText()).toBe("AI 补写的正文，已保存");
  act(() => { editor().chain().setTextSelection(editor().state.doc.content.size - 1).insertContent("继续写").run(); });
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(save.mock.calls[1][1]).toMatchObject({
    revision: "v3", content: expect.stringContaining("AI 补写的正文，已保存"), setting: { summary: "修改后的简介" },
  });
  expect(save.mock.calls[1][1].content).toContain("继续写");
});

it("keeps an edit made during profile save on its own base revision", async () => {
  const original = manuscript("旧内容", true);
  vi.spyOn(projectApi, "listDocuments").mockResolvedValue([original]);
  vi.spyOn(projectApi, "readDocument").mockResolvedValue(original);
  let finish!: () => void;
  vi.spyOn(projectApi, "saveDocument").mockImplementationOnce(async (_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "v2" });
  }));
  await start();
  await editProfile();
  fireEvent.change(screen.getByLabelText(/^简短介绍/), { target: { value: "新简介" } });
  await act(async () => { fireEvent.click(screen.getByText("保存设定")); });
  act(() => { editor().commands.setContent("<p>尚未保存的修改</p>"); });
  await act(async () => finish());
  expect(editor().getText()).toBe("尚未保存的修改");
  act(() => { editor().chain().setTextSelection(editor().state.doc.content.size - 1).insertContent("继续写").run(); });
  expect(recoverable("p", [original])[0].document).toMatchObject({
    revision: "v1", content: expect.stringContaining("尚未保存的修改"),
  });
});

it("ignores an older MCP refresh for the same project when it arrives last", async () => {
  const read = vi.spyOn(projectApi, "listDocuments").mockResolvedValue([manuscript("初稿")]);
  await start();
  let finish!: () => void;
  read.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve([manuscript("过时正文")]);
  })).mockResolvedValueOnce([{ ...manuscript("最新正文"), revision: "v3" }]);
  for (let i = 0; i < 2; i++) {
    await act(async () => { window.dispatchEvent(new CustomEvent("loreweave-mcp-changed", { detail: { projectId: "p" } })); });
  }
  expect(editor().getText()).toBe("最新正文");
  await act(async () => finish());
  expect(editor().getText()).toBe("最新正文");
});

it("rejects a slow setting read from another project with the same document ID and revision", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  const a = manuscript("项目甲正文", true);
  const b = manuscript("项目乙正文", true);
  a.setting!.coverAssetId = b.setting!.coverAssetId = "same-cover";
  vi.spyOn(projectApi, "listImageAssets").mockImplementation(async pid => [{ id: "same-cover", path: "/" + pid + ".png" }]);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async pid => [pid === "a" ? a : b]);
  let finish!: () => void;
  const read = vi.spyOn(projectApi, "readDocument").mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(a);
  })).mockResolvedValue(b);
  const save = vi.spyOn(projectApi, "saveDocument").mockResolvedValue(b);
  await start();
  await editProfile();
  expect(read).toHaveBeenCalledWith("a", "shared");
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  await act(async () => finish());
  expect(document.querySelector(".lw-profile-dialog")).toBeNull();
  expect(editor().getText()).toBe("项目乙正文");
  expect(document.querySelector(".lw-summary img")?.getAttribute("src")).toBe("/b.png");
  await editProfile();
  await act(async () => { fireEvent.click(screen.getByText("保存设定")); });
  expect(save).toHaveBeenCalledExactlyOnceWith("b", b, undefined);
});

it("never applies an old project's profile save to its clone", async () => {
  vi.spyOn(projectApi, "listProjects").mockResolvedValue([{ id: "a", name: "01 雪夜" }, { id: "b", name: "02 海港" }]);
  const a = manuscript("项目甲正文", true);
  const b = manuscript("项目乙正文", true);
  vi.spyOn(projectApi, "listDocuments").mockImplementation(async pid => [pid === "a" ? a : b]);
  vi.spyOn(projectApi, "readDocument").mockResolvedValue(a);
  let finish!: () => void;
  const save = vi.spyOn(projectApi, "saveDocument").mockImplementationOnce((_, doc) => new Promise(resolve => {
    finish = () => resolve({ ...doc, revision: "a2" });
  }));
  await start();
  await editProfile();
  fireEvent.change(screen.getByLabelText(/^简短介绍/), { target: { value: "只属于甲" } });
  await act(async () => { fireEvent.click(screen.getByText("保存设定")); });
  fireEvent.click(document.querySelector(".project-select")!);
  await act(async () => { fireEvent.click(screen.getByText("02 海港")); });
  expect(document.querySelector(".lw-profile-dialog")).toBeNull();
  await act(async () => finish());
  expect(save.mock.calls.map(([pid]) => pid)).toEqual(["a"]);
  expect(editor().getText()).toBe("项目乙正文");
  expect(document.querySelector(".lw-summary")?.textContent).not.toContain("只属于甲");
  act(() => { editor().commands.insertContent("继续写乙"); });
  expect(recoverable("b", [b])[0].document.revision).toBe("v1");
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
  const read = vi.spyOn(projectApi, "readDocument").mockImplementation(async (_, id) => docs.find(d => d.id === id) ?? null);
  vi.spyOn(projectApi, "listSettingTypeColors").mockResolvedValue({ 引航员: "green" });
  const save = vi.spyOn(projectApi, "saveDocument").mockResolvedValue(docs[0]);
  await start();
  const summary = document.querySelector(".lw-by-type summary")!;
  expect(summary.querySelector("strong")?.textContent).toBe("引航员");
  expect(summary.querySelector("small")?.textContent).toBe("2");
  const edit = document.querySelector<HTMLButtonElement>(".document-heading + .meta + .lw-summary button")!;
  expect(edit.dataset.typeColor).toBe("green");
  await act(async () => edit.click());
  expect(read).toHaveBeenCalledWith("p", docs[0].id);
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
