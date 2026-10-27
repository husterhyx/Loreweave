// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CloudSettings from "../src/components/CloudSettings";
import { cloudApi, type CloudStatus } from "../src/lib/cloud-api";

vi.mock("../src/lib/cloud-api", () => ({ cloudApi: { status: vi.fn(), configure: vi.fn(), test: vi.fn(), history: vi.fn(), restore: vi.fn(), reconcile: vi.fn() } }));
let state: CloudStatus;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  state = { settings: { address: "", enabled: false }, running: false, pending: 0, lastSuccess: null, error: null, epochChanged: false };
  vi.mocked(cloudApi.status).mockImplementation(async () => state);
  vi.mocked(cloudApi.configure).mockImplementation(async settings => { state = { ...state, settings }; return state; });
});
afterEach(cleanup);

describe("cloud settings", () => {
  it("defaults off and stores credentials through the backend without localStorage", async () => {
    render(<CloudSettings synchronize={vi.fn()} />);
    const toggle = await screen.findByLabelText("启用自动同步全部项目");
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText("服务器地址"), { target: { value: "https://sync.example.com" } });
    fireEvent.change(screen.getByLabelText("连接 Token"), { target: { value: "test-only-secret-abcdefghijklmnopqrstuvwxyz" } });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText("保存配置"));
    await waitFor(() => expect(cloudApi.configure).toHaveBeenCalledWith({ address: "https://sync.example.com", enabled: true }, "test-only-secret-abcdefghijklmnopqrstuvwxyz"));
    await waitFor(() => expect((screen.getByLabelText("连接 Token") as HTMLInputElement).value).toBe(""));
    expect(localStorage.length).toBe(0);
  });
  it("shows connection errors without silently enabling synchronization", async () => {
    vi.mocked(cloudApi.test).mockRejectedValue(new Error("版本不兼容"));
    render(<CloudSettings synchronize={vi.fn()} />);
    await screen.findByLabelText("服务器地址");
    fireEvent.click(screen.getByText("测试连接"));
    await screen.findByText("Error: 版本不兼容");
    expect(cloudApi.configure).not.toHaveBeenCalled();
  });
  it("restores the explicitly selected history version then synchronizes", async () => {
    state.settings = { address: "https://sync.example.com", enabled: true };
    const item = { id: "history-id", savedAt: Date.now(), entity: { kind: "document", deleted: false, projectId: "p", payload: { title: "旧章节", content: "旧内容" } } };
    vi.mocked(cloudApi.history).mockResolvedValue([item]);
    vi.mocked(cloudApi.restore).mockResolvedValue(undefined);
    const sync = vi.fn().mockResolvedValue(undefined);
    render(<CloudSettings synchronize={sync} />);
    await waitFor(() => expect((screen.getByText("恢复记录") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("恢复记录"));
    fireEvent.click(await screen.findByText(/旧章节 · 旧版本/));
    expect(screen.getByText("旧内容")).toBeTruthy();
    fireEvent.click(screen.getByText("恢复此版本"));
    await waitFor(() => expect(cloudApi.restore).toHaveBeenCalledWith("history-id"));
    await waitFor(() => expect(sync).toHaveBeenCalledOnce());
  });
  it("offers explicit reconciliation after a server restore", async () => {
    state.epochChanged = true;
    vi.mocked(cloudApi.reconcile).mockResolvedValue(undefined);
    const sync = vi.fn().mockResolvedValue(undefined);
    render(<CloudSettings synchronize={sync} />);
    fireEvent.click(await screen.findByText("重新合并本地"));
    await waitFor(() => expect(cloudApi.reconcile).toHaveBeenCalledWith("merge"));
    await waitFor(() => expect(sync).toHaveBeenCalledOnce());
  });
});
