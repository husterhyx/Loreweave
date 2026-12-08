export type EditorBusyReason = "pending_save" | "local_write" | "cloud_sync" | "save_conflict";

// Observe the existing autosave flow; never force-save a draft or discard it.
export async function waitForMcpEditor(
  readReason: () => EditorBusyReason | null,
  timeoutMs = 4000,
): Promise<EditorBusyReason | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reason = readReason();
    if (!reason || reason === "save_conflict" || Date.now() >= deadline) return reason;
    await new Promise(resolve => setTimeout(resolve, Math.min(50, deadline - Date.now())));
  }
}
