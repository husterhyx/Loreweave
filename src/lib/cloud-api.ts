import { invoke } from "@tauri-apps/api/core";
export type CloudConfig = { address: string; enabled: boolean };
export type CloudStatus = { settings: CloudConfig; running: boolean; pending: number; lastSuccess: number | null; error: string | null; epochChanged: boolean };
export type CloudHistory = { id: string; savedAt: number; entity: { kind: string; deleted: boolean; projectId: string; payload: { title?: string; name?: string; content?: string } } };
export const cloudApi = {
  status: () => invoke<CloudStatus>("cloud_status"),
  configure: (config: CloudConfig, token?: string) => invoke<CloudStatus>("cloud_configure", { config, token: token || null }),
  test: (config: CloudConfig, token?: string) => invoke<{ serverVersion: string }>("cloud_test", { config, token: token || null }),
  sync: () => invoke<CloudStatus>("cloud_sync_now"),
  history: () => invoke<CloudHistory[]>("cloud_history"),
  restore: (id: string) => invoke<void>("cloud_restore", { id }),
  reconcile: (mode: "cloud" | "merge") => invoke<void>("cloud_reconcile", { mode }),
};
