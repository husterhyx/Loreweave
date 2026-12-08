import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForMcpEditor, type EditorBusyReason } from "../src/lib/mcp-editor-ready";

afterEach(() => vi.useRealTimers());

describe("MCP autosave coordination", () => {
  it("continues after delayed autosave and the database write finish", async () => {
    vi.useFakeTimers();
    let reason: EditorBusyReason | null = "pending_save";
    const result = waitForMcpEditor(() => reason);
    await vi.advanceTimersByTimeAsync(2000);
    reason = "local_write";
    await vi.advanceTimersByTimeAsync(200);
    reason = null;
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toBeNull();
  });

  it("does not bypass a new edit made while waiting for a write", async () => {
    vi.useFakeTimers();
    let reason: EditorBusyReason | null = "local_write";
    const result = waitForMcpEditor(() => reason);
    await vi.advanceTimersByTimeAsync(100);
    reason = "pending_save";
    await vi.advanceTimersByTimeAsync(3900);
    expect(await result).toBe("pending_save");
  });

  it.each(["pending_save", "local_write", "cloud_sync"] as const)("bounds waiting for %s", async reason => {
    vi.useFakeTimers();
    const result = waitForMcpEditor(() => reason);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await result).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves a failed save conflict without retrying the save", async () => {
    vi.useFakeTimers();
    expect(await waitForMcpEditor(() => "save_conflict")).toBe("save_conflict");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows an idle editor immediately", async () => {
    expect(await waitForMcpEditor(() => null)).toBeNull();
  });
});
