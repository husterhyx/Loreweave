// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getVersion } from "@tauri-apps/api/app";
import App from "../src/app/App";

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
  fireEvent.click(screen.getByText("人物对照"));
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  expect(launch.textContent).toBe("时间线");
  await act(async () => {
    fireEvent.click(launch);
  });
  expect(screen.getByText("人物对照").getAttribute("aria-pressed")).toBe("true");
});
