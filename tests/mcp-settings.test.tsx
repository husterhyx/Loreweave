// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import McpSettings from "../src/components/McpSettings";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), clipboard: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
beforeEach(() => {
  mocks.invoke.mockReset(); mocks.clipboard.mockReset(); mocks.clipboard.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: mocks.clipboard } });
  mocks.invoke.mockImplementation(async (command: string, args?: { format?: string }) => {
    if (command === "mcp_status") return { settings: { enabled: false, port: 39271, allowCreate: false, projects: {} }, running: false, error: null, url: "http://127.0.0.1:39271/mcp" };
    if (command === "mcp_history") return { items: [] };
    if (command === "mcp_connection_config") return args?.format === "codex" ? '[mcp_servers.loreweave]\nurl = "http://127.0.0.1:39271/mcp"\nhttp_headers = { Authorization = "Bearer test-only" }' : '{"mcpServers":{"loreweave":{"type":"http","url":"http://127.0.0.1:39271/mcp","headers":{"Authorization":"Bearer test-only"}}}}';
  });
});
describe("MCP connection settings", () => {
  it.each([true, false])("keeps connection buttons stable while changing service enabled to %s", async enabled => {
    const status = (running: boolean) => ({
      settings: { enabled: running, port: 39271, allowCreate: false, projects: {} },
      running, error: null, url: "http://127.0.0.1:39271/mcp",
    });
    mocks.invoke.mockResolvedValueOnce(status(!enabled));
    render(<McpSettings projects={[]} beforeRestore={async () => {}} onChanged={async () => {}} />);
    const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: /启用 MCP 服务/ });
    const buttons = ["复制 Codex 配置", "复制 MCP JSON 配置", "显示 Token", "重置 Token"]
      .map(name => screen.getByRole<HTMLButtonElement>("button", { name }));
    let finish!: () => void;
    mocks.invoke.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(status(enabled));
    }));
    fireEvent.click(toggle);
    expect(toggle.disabled).toBe(true);
    for (const button of buttons) expect(button.disabled).toBe(false);
    finish();
    await screen.findByText(enabled ? "运行中" : "已停止");
    expect(toggle.checked).toBe(enabled);
    expect(toggle.disabled).toBe(false);
    expect(mocks.invoke.mock.calls.map(([name]) => name)).toEqual(["mcp_status", "mcp_history", "mcp_configure"]);
  });
  it("unlocks the service switch after a failed start", async () => {
    render(<McpSettings projects={[]} beforeRestore={async () => {}} onChanged={async () => {}} />);
    const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: /启用 MCP 服务/ });
    mocks.invoke.mockRejectedValueOnce(new Error("端口被占用"));
    fireEvent.click(toggle);
    await screen.findByText(/端口被占用/);
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(false);
  });
  it("reports the backend's tool list separately from connection status", async () => {
    mocks.invoke.mockResolvedValueOnce({
      settings: { enabled: false, port: 39271, allowCreate: false, projects: {} },
      running: false, error: null, url: "http://127.0.0.1:39271/mcp",
      serverVersion: "1.4.0", tools: ["get_context", "list_memories", "propose_memory"],
    });
    render(<McpSettings projects={[]} beforeRestore={async () => {}} onChanged={async () => {}} />);
    fireEvent.click(await screen.findByText("Loreweave 1.4.0 · 本机已注册 3 个工具"));
    expect(screen.getByText("已停止")).toBeTruthy();
    expect(screen.getByText("get_context")).toBeTruthy();
    expect(screen.getByText("list_memories")).toBeTruthy();
    expect(screen.getByText("propose_memory")).toBeTruthy();
  });
  it("copies complete Codex and JSON configurations returned by the backend", async () => {
    render(<McpSettings projects={[]} beforeRestore={async () => {}} onChanged={async () => {}} />);
    fireEvent.click(await screen.findByText("复制 Codex 配置"));
    await waitFor(() => expect(mocks.clipboard).toHaveBeenCalledWith(expect.stringContaining("[mcp_servers.loreweave]")));
    await screen.findByText("已复制 Codex TOML 配置");
    fireEvent.click(screen.getByText("复制 MCP JSON 配置"));
    await waitFor(() => expect(mocks.clipboard).toHaveBeenCalledWith(expect.stringContaining('"mcpServers"')));
    const json = JSON.parse(mocks.clipboard.mock.calls[1][0]);
    expect(json.mcpServers.loreweave.headers.Authorization).toBe("Bearer test-only");
  });
  it("keeps the configuration selectable if clipboard access fails", async () => {
    mocks.clipboard.mockRejectedValue(new Error("Clipboard denied"));
    render(<McpSettings projects={[]} beforeRestore={async () => {}} onChanged={async () => {}} />);
    fireEvent.click(await screen.findByText("复制 Codex 配置"));
    expect(await screen.findByText("Error: Clipboard denied")).toBeTruthy();
    expect((screen.getByLabelText("MCP 连接配置") as HTMLTextAreaElement).value).toContain("Bearer test-only");
  });
});

afterEach(cleanup);
