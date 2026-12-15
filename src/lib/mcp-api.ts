import { invoke } from "@tauri-apps/api/core";

export type McpSettings = { enabled: boolean; port: number; allowCreate: boolean; projects: Record<string, "read" | "suggest" | "write"> };
export type McpStatus = { settings: McpSettings; running: boolean; error: string | null; url: string; serverVersion: string; tools: string[] };
export type RecoveryRecord = { id: string; projectId: string; name: string; state: string; createdAt: number; bytes: number; documentCount: number };
export const mcpApi = {
  status: () => invoke<McpStatus>("mcp_status"),
  configure: (settings: McpSettings) => invoke<McpStatus>("mcp_configure", { settings }),
  config: (format: "codex" | "json" | "token") => invoke<string>("mcp_connection_config", { format }),
  resetToken: () => invoke<void>("mcp_reset_token"),
  ack: (requestId: string, busy: boolean, reason: string | null = null) => invoke<void>("mcp_editor_ack", { requestId, busy, reason }),
  history: () => invoke<{ items: RecoveryRecord[] }>("mcp_history"),
  restore: (operationId: string, asCopy: boolean) => invoke("mcp_restore", { operationId, asCopy }),
  clearHistory: () => invoke("mcp_clear_history"),
};
