// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import {
  SaveQueue,
  SaveFailures,
  conflictKey,
  conflictRecords,
  removeConflictRecord,
  clearDraft,
  rebaseRecoveryDraft,
  recoverable,
  linkPreview,
  serializeEditor,
  otherDocuments,
  manualTargetFor,
  searchIndex,
} from "../src/lib/workspace";
import type { ProjectDocument } from "../src/lib/project-api";
import { ProjectHealth, Recovery } from "../src/components/ProjectSafety";
import { invoke } from "@tauri-apps/api/core";
import { Schema } from "@tiptap/pm/model";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: async () => "test.loreweave",
}));

const doc = (
  id: string,
  content: string,
  revision = "v1",
): ProjectDocument => ({
  id,
  content,
  revision,
  title: "雪夜",
  kind: "body",
  icon: "",
  iconColor: "",
  directoryId: null,
  sortOrder: 0,
  updatedAt: "2026-12-01",
});
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the setting list and lazy previews stable when browsing chapters", () => {
  const settings = otherDocuments("setting");
  const docs = [
    doc("1", "正文"),
    doc("2", "尾声"),
    { ...doc("s", "旅客"), kind: "setting" as const },
  ];
  const first = settings(docs, "1");
  expect(settings(docs, "2")).toBe(first);
  expect(settings(docs, "s")).toEqual([]);
  const link = manualTargetFor(50);
  expect(link(docs[0])).toBe(link(docs[0]));
  expect(link({ ...docs[0], content: "改稿" }).preview).toBe("改稿");
});

it("serializes only changed blocks without changing the ProseMirror wire format", () => {
  const schema = new Schema({
    nodes: {
      doc: { attrs: { routeId: { default: null } }, content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
    },
    marks: { bold: {} },
  });
  const paragraph = (text: string) =>
    schema.node("paragraph", {}, [schema.text(text, [schema.mark("bold")])]);
  const paragraphs = Array.from({ length: 32 }, (_, i) =>
    paragraph('灯"🌙' + i),
  );
  const first = schema.node("doc", { routeId: "雪夜" }, paragraphs);
  expect(serializeEditor(first)).toBe(JSON.stringify(first.toJSON()));
  const unchanged = vi.spyOn(paragraphs[16], "toJSON");
  const edited = schema.node("doc", { routeId: "旅店" }, [
    paragraph("新章"),
    ...paragraphs.slice(1),
  ]);
  const result = serializeEditor(edited);
  expect(unchanged).not.toHaveBeenCalled();
  expect(result).toBe(JSON.stringify(edited.toJSON()));
});

it("reuses the picker list only while the other documents are unchanged", () => {
  const pick = otherDocuments(),
    a = doc("a", "正文"),
    b = doc("b", "引用");
  const first = pick([a, b], "a");
  expect(pick([{ ...a, content: "新正文" }, b], "a")).toBe(first);
  expect(pick([a, { ...b }], "a")).not.toBe(first);
  expect(pick([a, b], "b")).toEqual([a]);
});

it("does not erase a later draft written in the same millisecond", () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const q = new SaveQueue();
  q.enqueue("a", doc("1", "第一稿"));
  const first = q.current!;
  q.enqueue("a", doc("1", "第二稿"));
  clearDraft(first);
  expect(recoverable("a", [])[0].document.content).toBe("第二稿");
});

it("coalesces within a chapter but retains all chapters and projects on immediate navigation", async () => {
  const q = new SaveQueue();
  q.enqueue("a", doc("1", "旧"));
  q.enqueue("a", doc("1", "新"));
  q.enqueue("a", doc("2", "刚写"));
  q.enqueue("b", doc("1", "另一项目"));
  const seen: string[] = [];
  await q.flush(async (pid, d) => {
    seen.push(pid + d.content);
    return d;
  });
  expect(seen).toEqual(["a新", "a刚写", "b另一项目"]);
  expect(q.busy).toBe(false);
  expect(localStorage.length).toBe(0);
});

it("serializes overlapping flushes and transfers only the successful revision", async () => {
  const q = new SaveQueue();
  q.enqueue("a", doc("1", "一"));
  const writes: string[] = [];
  const save = vi.fn(async (_: string, d: ProjectDocument) => {
    writes.push(d.content + d.revision);
    if (d.content === "一") {
      q.enqueue("a", doc("1", "二"));
      q.enqueue("a", doc("1", "三"));
    }
    return { ...d, revision: "v2" };
  });
  const a = q.flush(save),
    b = q.flush(save);
  expect(a).toBe(b);
  await a;
  expect(writes).toEqual(["一v1", "三v2"]);
  expect(localStorage.length).toBe(0);
});

it("a failed old write cannot displace the latest recovery copy", async () => {
  const q = new SaveQueue();
  q.enqueue("a", doc("1", "一"));
  await expect(
    q.flush(async () => {
      q.enqueue("a", doc("1", "二"));
      throw Error("VERSION_CONFLICT");
    }),
  ).rejects.toThrow();
  expect(q.current?.document.content).toBe("二");
  const [one] = recoverable("a", [doc("1", "一")]);
  expect(one.document.content).toBe("二");
  expect(recoverable("b", [])).toEqual([]);
  clearDraft(one);
  expect(recoverable("a", [])).toEqual([]);
});

it("drains independent documents and retries only failures, once per flush", async () => {
  const q = new SaveQueue();
  q.enqueue("p", { ...doc("1", "A"), title: "门口" });
  q.enqueue("p", doc("2", "B"));
  q.enqueue("p", { ...doc("3", "C"), title: "楼上" });
  q.enqueue("other", doc("1", "D"));
  const seen: string[] = [];
  const save = async (_: string, d: ProjectDocument) => {
    seen.push(d.content);
    if (d.content === "A") throw Error("VERSION_CONFLICT");
    if (d.content === "C") throw Error("disk full");
    return d;
  };
  const result = q.flush(save);
  await expect(result).rejects.toBeInstanceOf(SaveFailures);
  await expect(result).rejects.toThrow(
    /门口.*VERSION_CONFLICT.*楼上.*disk full/,
  );
  expect(seen).toEqual(["A", "B", "C", "D"]);
  expect(q.busy).toBe(true);
  expect(
    recoverable("p", [])
      .map((d) => d.document.content)
      .sort(),
  ).toEqual(["A", "C"]);
  expect(recoverable("other", [])).toEqual([]);
  await expect(q.flush(save)).rejects.toThrow();
  expect(seen).toEqual(["A", "B", "C", "D", "A", "C"]);
  await q.flush(async (_, d) => d);
  expect(q.busy).toBe(false);
  expect(localStorage.length).toBe(0);
});

it("retains an unprotected conflict until the exact draft can be read back", async () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "短稿"));
  const older = q.current!;
  localStorage.setItem(conflictKey, JSON.stringify(older));
  const writes = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  expect(q.enqueue("p", doc("1", "最新长稿"))).toBe(false);
  const latest = q.current!;
  await expect(
    q.flush(async () => {
      throw Error("VERSION_CONFLICT");
    }),
  ).rejects.toThrow();
  expect(q.protectConflict(latest)).toBe("memory");
  expect(q.keepConflict(latest)).toBe(false);
  expect(q.current).toBe(latest);
  writes.mockImplementation(() => {});
  expect(q.keepConflict(latest)).toBe(false);
  expect(q.current).toBe(latest);
  writes.mockRestore();
  expect(q.keepConflict(older)).toBe(false);
  expect(q.keepConflict(latest)).toBe(true);
  expect(q.busy).toBe(false);
  expect(JSON.parse(localStorage.getItem(conflictKey)!)).toEqual(latest);
  expect(recoverable("p", [])).toEqual([latest]);
});

it("rechecks storage at confirmation and can use an exact per-document copy", () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "冲突草稿"));
  const latest = q.current!;
  expect(q.protectConflict(latest)).toBe("conflict");
  localStorage.removeItem(conflictKey);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("full");
  });
  expect(q.protectConflict(latest)).toBe("document");
  clearDraft(latest);
  expect(q.keepConflict(latest)).toBe(false);
  expect(q.current).toBe(latest);
});

it("retains distinct snapshots across retries, even for the same ID and timestamp", () => {
  const q = new SaveQueue();
  const snapshot = (text: string) => ({ projectId: "p", document: doc("1", text), at: 12 });
  const a = snapshot("原稿");
  const b = snapshot("改稿");
  const c = snapshot("新稿");
  expect(q.protectConflict(a)).toBe("conflict");
  const selected = conflictRecords()[0];
  for (const d of [b, a, b, a, c, c]) expect(q.protectConflict(d)).toBe("conflict");
  expect(conflictRecords().map(r => r.draft)).toEqual([c, a, b]);
  removeConflictRecord(selected);
  expect(conflictRecords().map(r => r.draft)).toEqual([c, b]);
  expect(JSON.parse(localStorage.getItem(conflictKey)!)).toEqual(c);
});

it("refuses to evict the original when archiving fails and still protects the per-document copy", () => {
  const q = new SaveQueue();
  const original = { projectId: "deleted", document: doc("1", "原稿") };
  localStorage.setItem(conflictKey, JSON.stringify(original));
  q.enqueue("p", doc("2", "副本改稿"));
  const b = q.current!;
  const write = Storage.prototype.setItem;
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, value) {
    if (k !== conflictKey) return;
    write.call(this, k, value);
  });
  expect(q.protectConflict(b)).toBe("document");
  expect(conflictRecords().map(r => r.draft)).toEqual([original]);
  expect(recoverable("p", [])).toEqual([b]);
  blocked.mockRestore();
  expect(q.keepConflict(b)).toBe(true);
  expect(conflictRecords().map(r => r.draft)).toEqual([b, original]);
});

it("releases the temporary archive if writing the new shortcut exhausts storage", () => {
  const q = new SaveQueue();
  const original = { projectId: "deleted", document: doc("1", "原稿") };
  localStorage.setItem(conflictKey, JSON.stringify(original));
  q.enqueue("p", doc("2", "修改中的副本"));
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, value) {
    if (k === conflictKey) throw new DOMException("quota", "QuotaExceededError");
    write.call(this, k, value);
  });
  const b = q.current!;
  expect(q.protectConflict(b)).toBe("document");
  expect(q.keepConflict(b)).toBe(true);
  expect(localStorage.length).toBe(2);
  expect(conflictRecords().map(r => r.draft)).toEqual([original]);
  expect(recoverable("p", [])).toEqual([b]);
});

it("can keep two conflicts independently even when the last-conflict shortcut changes", () => {
  const q = new SaveQueue();
  const writes = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw Error("full");
    });
  q.enqueue("p", doc("1", "第一章"));
  q.enqueue("p", doc("2", "第二章"));
  writes.mockRestore();
  const a = q.current!,
    b = q.latest("p", "2")!;
  expect(q.keepConflict(a)).toBe(true);
  expect(q.current).toBe(b);
  expect(q.keepConflict(b)).toBe(true);
  expect(JSON.parse(localStorage.getItem(conflictKey)!)).toEqual(b);
  expect(
    recoverable("p", [])
      .map((d) => d.document.id)
      .sort(),
  ).toEqual(["1", "2"]);
});

it("keeps the newer edit of a failed document and drains edits arriving during the same flush", async () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "旧"));
  const seen: string[] = [];
  await expect(
    q.flush(async (_, d) => {
      seen.push(d.content);
      if (d.id === "1") {
        q.enqueue("p", doc("1", "新"));
        q.enqueue("p", doc("2", "另一章"));
        throw Error("VERSION_CONFLICT");
      }
      return d;
    }),
  ).rejects.toThrow("VERSION_CONFLICT");
  expect(seen).toEqual(["旧", "另一章"]);
  expect(q.current?.document.content).toBe("新");
  expect(recoverable("p", [])).toEqual([q.current]);
});

it("removes only a superseded copy owned by the committed write after quota failure", async () => {
  vi.spyOn(Date, "now").mockReturnValue(42);
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "短稿"));
  q.enqueue("p", doc("2", "同名原稿"));
  const writes = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw Error("full");
    });
  expect(q.enqueue("p", doc("1", "超额的长稿"))).toBe(false);
  expect(q.enqueue("p", doc("2", "另一篇长稿"))).toBe(false);
  writes.mockRestore();
  const newer = new SaveQueue();
  newer.enqueue("p", doc("2", "另一窗口的未存内容"));
  const saved: ProjectDocument[] = [];
  await q.flush(async (_, d) => {
    saved.push(d);
    return d;
  });
  expect(saved.map((d) => d.content)).toEqual(["超额的长稿", "另一篇长稿"]);
  expect(recoverable("p", saved)).toEqual([newer.current]);
});

it("keeps the previous recovery copy until the rebased draft is saved when storage is full", () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "新增内容"));
  const draft = recoverable("p", [])[0];
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  const next = rebaseRecoveryDraft(draft, d => ({ ...d, revision: "v2" }));
  expect(next.document.revision).toBe("v2");
  expect(recoverable("p", [])).toEqual([draft]);
  clearDraft(next);
  expect(recoverable("p", [])).toEqual([]);
});

it("does not replace or clear a newer stored draft during a Flag rename", () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "原来的草稿"));
  const draft = recoverable("p", [])[0];
  q.enqueue("p", doc("1", "稍后的草稿"));
  const next = rebaseRecoveryDraft(draft, d => ({ ...d, revision: "v2" }));
  clearDraft(next);
  expect(recoverable("p", [])).toEqual([q.current]);
});

it("does not release an edit queued while a conflict copy is being saved", () => {
  const q = new SaveQueue();
  q.enqueue("p", doc("1", "副本"));
  const older = q.current!;
  q.enqueue("p", doc("1", "较新内容"));
  expect(q.markSaved(older)).toBe(false);
  expect(q.current?.document.content).toBe("较新内容");
  expect(recoverable("p", [])).toEqual([q.current]);
});

it("filters already persisted drafts and retains in-memory edits on storage exhaustion", async () => {
  const q = new SaveQueue();
  q.enqueue("a", doc("1", "已保存"));
  expect(recoverable("a", [doc("1", "已保存", "v2")])).toEqual([]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("full");
  });
  expect(q.enqueue("a", doc("1", "未保存"))).toBe(false);
  await expect(
    q.flush(async () => {
      throw Error("disk full");
    }),
  ).rejects.toThrow("disk full");
  expect(q.current?.document.content).toBe("未保存");
  await q.flush(async (_, d) => d);
  expect(q.busy).toBe(false);
});

it("isolates text and previews by document identity and invalidates edited content", () => {
  const a = doc("1", "Moon"),
    b = doc("1", "Sun");
  expect(searchIndex(a)).toBe(searchIndex(a));
  expect(searchIndex(a).lower).toBe("moon");
  expect(searchIndex(b).lower).toBe("sun");
  expect(linkPreview(a, 60).text).toBe("Moon");
  a.content = "New";
  expect(linkPreview(a, 60).text).toBe("New");
  expect(searchIndex(a).text).toBe("New");
});

it("allows side by side recovery and forces a copy if the stored revision changed", () => {
  const copy = vi.fn(),
    restore = vi.fn();
  render(
    <Recovery
      draft={{ projectId: "p", document: doc("1", "原稿草稿"), at: 1 }}
      current={doc("1", "外部改稿", "v2")}
      copy={copy}
      restore={restore}
      discard={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText("对照正文"));
  expect(screen.getByText("外部改稿")).toBeTruthy();
  fireEvent.click(screen.getByText("另存草稿…"));
  expect(copy).toHaveBeenCalledOnce();
  expect(restore).not.toHaveBeenCalled();
});

it("only rebuilds live project indexes and never imports a verified backup", async () => {
  const report = {
    documents: 3,
    images: 0,
    references: 2,
    issues: [],
    total: 0,
    indexDiff: 0,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, backup: "夜航" });
  const rebuild = vi.fn();
  render(<ProjectHealth pid="p" retention={4} onRebuild={rebuild} />);
  fireEvent.click(await screen.findByText("重建引用索引"));
  expect(await screen.findByText(/已重建/)).toBeTruthy();
  expect(rebuild).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("核对备份文件"));
  await screen.findByText(/夜航/);
  expect(screen.queryByText("重建引用索引")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.map(([c]) => c)).toEqual([
    "project_health",
    "project_health",
    "verify_backup",
  ]);
});
