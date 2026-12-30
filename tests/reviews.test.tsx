// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { reviewPlugin } from "../src/components/reviewMarks";
import ReviewCenter, { ReviewCounts } from "../src/components/ReviewCenter";
import { LocalCheckBar, localQueue } from "../src/components/LocalChecks";
import { checkProgress, stillNeedsCheck, type CheckVisit } from "../src/lib/localChecks";
import {
  checkLocal,
  compareDraft,
  plainText,
  reviewApi,
  type Review,
  type useReviews,
} from "../src/lib/reviews";
import type { ProjectDocument } from "../src/lib/project-api";
import type { Memory } from "../src/lib/memory";

const doc = {
  id: "a",
  title: "夜读",
  revision: "v1",
  content: "阿棠读信，掌柜进门。",
  kind: "body",
} as ProjectDocument;
const thread: Review = {
  id: "r",
  revision: "r1",
  documentId: "a",
  sourceRevision: "v1",
  excerpt: "读信",
  text: "她不识字？",
  author: "ai",
  createdAt: 100,
  status: "pending",
  kind: "疑似冲突",
  replacement: "看信",
  stale: false,
  located: true,
  replies: [],
};
const saved = vi.fn(),
  copy = vi.fn(),
  memory = vi.fn(),
  reviewMemory = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  vi.spyOn(reviewApi, "save").mockResolvedValue({ threads: [thread], checked: 0 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function show(
  selection?: string,
  t = thread,
  extra: Review[] = [],
  enabled = true,
  issues: ReturnType<typeof checkLocal> = [],
  local = false,
  scene?: { documents: ProjectDocument[]; id: string },
) {
  const model = {
    board: { threads: [t, ...extra], checked: 0 },
    enabled,
    marks: true,
    issues,
    error: "",
    setEnabled: vi.fn(),
    setMarks: vi.fn(),
    update: vi.fn(),
    reload: vi.fn(),
  } as ReturnType<typeof useReviews>;
  render(
    <ReviewCenter
      documents={scene?.documents ?? [doc]}
      sceneId={scene?.id}
      activeId="a"
      projectId="p"
      model={model}
      selection={selection}
      ready={() => true}
      onSaved={saved}
      onClose={vi.fn()}
      locate={vi.fn()}
      memory={memory}
      reviewMemory={reviewMemory}
      local={local}
    />,
  );
  return model;
}
it("keeps an untyped legacy POV out of the copied scene review without broadening the scope", () => {
  const manuscript = { ...doc, content: JSON.stringify({ type: "doc", content: [
    { type: "paragraph", attrs: { sceneBoundary: { id: "s", title: "回忆", view: "limited", pov: "p" } } },
  ] }) };
  const person = { ...doc, id: "p", title: "证人", kind: "setting" as const, setting: undefined };
  show(undefined, thread, [], true, [], false, { documents: [manuscript, person], id: "s" });
  expect(screen.getByText(/尚未填写人物资料/)).toBeTruthy();
  const button = screen.getByText("复制审阅请求") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(copy).not.toHaveBeenCalled();
});
it("matches sidebar and pending filter counts and keeps local checks separate", () => {
  const model = show(undefined, thread, [
    { ...thread, id: "s", text: "需复核", status: "resolved", stale: true },
    { ...thread, id: "a", text: "已采用", status: "accepted", stale: true },
  ]);
  const open = vi.fn();
  const local = vi.fn();
  render(<ReviewCounts model={model} onOpen={open} onLocal={local} />);
  fireEvent.click(screen.getByRole("button", { name: "审阅中心 3" }));
  expect(open).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "待处理 3" })).toBeTruthy();
  expect(screen.getByText("待复核 2")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("处理状态"), { target: { value: "pending" } });
  expect(screen.getByText("需复核")).toBeTruthy();
  expect(screen.getByText("已采用")).toBeTruthy();
  const buttons = screen.getAllByRole("button", { name: "本地检查 0" });
  fireEvent.click(buttons[1]);
  expect(local).toHaveBeenCalled();
  fireEvent.click(buttons[0]);
  expect(screen.getByText("暂无本地检查提示")).toBeTruthy();
  expect(screen.queryByText("需复核")).toBeNull();
  fireEvent.click(screen.getByText("批注与建议"));
  fireEvent.click(screen.getByText("待复核 2"));
  expect(document.querySelectorAll(".review-row")).toHaveLength(2);
});
it("distinguishes disabled checks from zero results", () => {
  show(undefined, thread, [], false);
  fireEvent.click(screen.getByRole("button", { name: "本地检查已关闭" }));
  expect(screen.getByText("自动检查已关闭")).toBeTruthy();
});
it("creates an offline selection todo with a saved source version", async () => {
  show("读信");
  fireEvent.change(screen.getByLabelText("批注类型"), { target: { value: "待办" } });
  fireEvent.change(screen.getByLabelText("内容"), { target: { value: "核对时间" } });
  fireEvent.click(screen.getByText("保存批注"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(reviewApi.save).toHaveBeenCalledWith("p", {
    type: "add",
    kind: "待办",
    documentId: "a",
    excerpt: "读信",
    sourceRevision: "v1",
    text: "核对时间",
  });
  expect(copy).not.toHaveBeenCalled();
});
it("only copies a scoped MCP request on explicit action", async () => {
  show("读信");
  fireEvent.click(screen.getByText("请求 AI 审阅"));
  expect(copy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("复制审阅请求"));
  await screen.findByText(/已复制/);
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('"excerpt":"读信"'));
  expect(reviewApi.save).not.toHaveBeenCalled();
});
it("keeps the edited suggestion after a conflict and passes both versions", async () => {
  show();
  vi.mocked(reviewApi.save).mockRejectedValueOnce(new Error("VERSION_CONFLICT"));
  const input = screen.getByLabelText(/建议稿/) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "翻看书信" } });
  fireEvent.click(screen.getByText("接受修改"));
  await screen.findByRole("alert");
  expect(input.value).toBe("翻看书信");
  expect(reviewApi.save).toHaveBeenCalledWith("p", {
    type: "apply",
    documentRevision: "v1",
    reviewId: "r",
    expectedRevision: "r1",
    replacement: "翻看书信",
  });
  expect(saved).not.toHaveBeenCalled();
});
it("keeps a discussion separate from memory until the author requests a draft", async () => {
  show(undefined, { ...thread, replies: [{ author: "author", text: "伏笔", at: 10 }] });
  fireEvent.click(screen.getByText("转为记忆草稿"));
  expect(memory).toHaveBeenCalledWith("伏笔");
  fireEvent.change(screen.getByLabelText("回复内容"), { target: { value: "她其实识字" } });
  fireEvent.click(screen.getByText("保存回复"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(reviewApi.save).toHaveBeenCalledWith("p", {
    type: "reply",
    reviewId: "r",
    expectedRevision: "r1",
    text: "她其实识字",
  });
});
it("shows stale evidence but blocks acceptance", () => {
  show(undefined, { ...thread, stale: true });
  expect((screen.getByText("接受修改") as HTMLButtonElement).disabled).toBe(true);
});
it("skips overlapping proposals in whole-document preview", () => {
  const view = compareDraft(doc.content, [
    thread,
    { ...thread, id: "b", excerpt: "阿棠读" },
    { ...thread, id: "c", excerpt: "进门", replacement: "离开" },
  ]);
  expect(view.conflicts.size).toBe(2);
  expect(view.parts.map((p) => p.after).join("")).toBe("阿棠读信，掌柜离开。");
  expect(view.parts.map((p) => p.before).join("")).toBe(doc.content);
});
it("checks references, flag phases and stale memory, then clears repaired items", () => {
  const content = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "路过", marks: [{ type: "manualLink", attrs: { targetId: "missing" } }] },
          { type: "flagToken", attrs: { targetId: "f", phase: "setup", title: "钥匙" } },
        ],
      },
    ],
  });
  const docs = [
    { ...doc, content },
    { ...doc, id: "f", kind: "flag" as const },
  ];
  const cache = new Map();
  expect(plainText(content)).toBe("路过钥匙");
  expect(
    checkLocal(docs, [{ status: "confirmed", sourceState: "stale", text: "核实" } as Memory], cache),
  ).toHaveLength(3);
  expect(
    checkLocal([...docs, { ...doc, id: "missing", content: content.replace("setup", "payoff") }], [], cache),
  ).toHaveLength(0);
});
const chapter = (id: string, content: object[]) => ({
  ...doc, id, title: "第" + id + "章", content: JSON.stringify({ type: "doc", content }),
});
const linked = (targetId: string, text = "旧称") => ({
  type: "text", text, marks: [{ type: "documentReference", attrs: { targetId } }],
});
const broken = (id: string) => chapter(id, [{ type: "paragraph", content: [linked("old")] }]);
it("keeps all occurrences of a missing ID together and splits same labels, link types and atoms", () => {
  const docs = Array.from({ length: 10 }, (_, i) => broken(String(i)));
  const cache = new Map();
  const groups = checkLocal(docs, [], cache);
  expect(groups).toHaveLength(1);
  expect(localQueue(groups, "all")).toHaveLength(10);
  const [other] = checkLocal([chapter("multi", [
    { type: "paragraph", content: [
      linked("old", "旧"), { ...linked("old", "称"), marks: [...linked("old").marks, { type: "bold" }] },
      { type: "text", text: "，又见" }, linked("old"), linked("another"),
    ] },
    { type: "paragraph", content: [
      linked("old"), { type: "text", text: "旧称", marks: [{ type: "manualLink", attrs: { targetId: "old" } }] },
      ...["a","b"].map(tokenId => ({ type: "flagToken", attrs: { targetId: "old", title: "旧称", tokenId } })),
    ] },
  ])], [], cache);
  expect(other).toMatchObject({ category: "reference", targetId: "old" });
  expect(localQueue([other], "reference").map(s => s.location.excerpt)).toHaveLength(6);
  expect(localQueue([other], "all")[0].location.excerpt).toContain("「旧称」，又见");
  expect(checkLocal([broken("a"), chapter("b", [{ type: "paragraph", content: [linked("other")] }])], [], cache)).toHaveLength(2);
  expect(checkLocal([...docs, { ...doc, id: "old" }], [], cache)).toHaveLength(0);
  expect(localQueue(checkLocal(docs, [], cache), "reference")).toHaveLength(10);
});
it("merges only consecutive soft breaks carrying the same reference", () => {
  const br = (id: string) => ({ type: "hardBreak", marks: linked(id).marks });
  const docs = [chapter("line", [
    { type: "paragraph", content: [
      linked("old", "甲"), br("old"), br("old"), linked("old", "乙"),
      { type: "hardBreak" }, linked("old", "丙"), br("another"), linked("old", "丁"),
    ] },
    { type: "paragraph", content: [br("old"), linked("old", "戊")] },
  ])];
  const steps = localQueue(checkLocal(docs, []), "reference");
  expect(steps.map(({ location }) => "ref" in location && location.ref.label))
    .toEqual(["甲↵↵乙", "丙", "丁", "↵戊", "↵"]);
});
const pov = (id: string, who?: string, view = "limited") => ({
  type: "paragraph", attrs: { sceneBoundary: { id, view, title: "场景" + id, stage: "draft", pov: who } },
});
it("checks only assigned limited POVs, re-evaluating changed profiles even with cached chapters", () => {
  const legacy = { ...doc, kind: "setting" as const, id: "p" };
  const scene = chapter("a", [pov("1", "p"), pov("2", "p"), pov("3"), pov("4", "absent", "all")]);
  const cache = new Map();
  const check = (people: ProjectDocument[]) => checkLocal([scene, ...people], [], cache);
  expect(check([])[0].text).toContain("已失效");
  expect(check([legacy, { ...legacy, id: "unused" }])).toHaveLength(1);
  expect(check([legacy])[0].text).toContain("尚未填写");
  expect(localQueue(check([legacy]), "pov").map(s => s.location.excerpt)).toEqual(["场景1", "场景2"]);
  const setting = (base: "group" | "character" | "place") =>
    ({ ...legacy, setting: { base, aliases: [], attributes: [] } }) as ProjectDocument;
  expect(check([setting("group")])[0].text).toContain("群体");
  expect(check([setting("place")])[0].text).toContain("地点");
  expect(check([setting("character")])).toEqual([]);
  expect(check([legacy])).toHaveLength(1);
  expect(checkLocal([{ ...scene, kind: "note" }, legacy], [])).toEqual([]);
});
it("advances after one repair, reopens the selected category and catches undo", () => {
  const docs = [...Array.from({ length: 10 }, (_, i) => broken(String(i))), chapter("s", [pov("1","gone")])];
  const issues = checkLocal(docs, []);
  const first = localQueue(issues, "reference")[0];
  const session: CheckVisit = { projectId: "p", step: first, filter: "reference" };
  const visit = vi.fn(), back = vi.fn();
  const bar = (result: typeof issues) => <LocalCheckBar session={session} issues={result}
    documents={docs} visit={visit} back={back} close={vi.fn()} checking={false} error="" />;
  const ui = render(bar(issues));
  expect(screen.getByText(/1\/10 · 第0章/)).toBeTruthy();
  const fixed = checkLocal(docs.slice(1), []);
  ui.rerender(bar(fixed));
  expect(screen.getByText(/1\/9 · 第1章/)).toBeTruthy();
  fireEvent.click(screen.getByText("定位下一处"));
  expect(visit).toHaveBeenCalledWith(expect.objectContaining({ location: expect.objectContaining({ documentId: "1" }) }), "reference");
  ui.rerender(bar(checkLocal(docs.slice(10), [])));
  expect(screen.getByText("当前类别已无待核对位置")).toBeTruthy();
  expect(screen.queryByText("定位下一处")).toBeNull();
  ui.rerender(bar(issues));
  expect(screen.getByText(/1\/10 · 第0章/)).toBeTruthy();
  fireEvent.click(screen.getByText("‹ 返回检查"));
  expect(back).toHaveBeenCalled();
  ui.unmount();
  render(<ReviewCenter documents={docs} activeId="0" projectId="p" local localSession={session} visitLocal={visit}
    model={{ enabled:true, issues:fixed, board:{ threads:[], checked:0 } } as ReturnType<typeof useReviews>}
    ready={() => true} onSaved={saved} onClose={vi.fn()} locate={vi.fn()} memory={memory} reviewMemory={reviewMemory}/>);
  expect(screen.getByRole("button", { name: /失效引用/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("9 篇 · 9 处")).toBeTruthy();
  expect(screen.getAllByText("定位引用")).toHaveLength(9);
  expect(screen.getByText("第1章").closest("button")?.getAttribute("aria-current")).toBe("true");
});
it("moves to the next group after fixing a setting used in several scenes without skipping a group", () => {
  const root = chapter("a", [pov("1", "p"), pov("2", "p"), pov("3", "q"), pov("4", "r")]);
  const old = localQueue(checkLocal([root], []), "pov");
  const fixed = { ...doc, id: "p", kind:"setting", setting:{ base:"character", aliases:[], attributes:[] } } as ProjectDocument;
  expect(stillNeedsCheck(old[1], [root])).toBe(true);
  expect(stillNeedsCheck(old[1], [root, fixed])).toBe(false);
  expect(stillNeedsCheck(old[1], [{...root, content:root.content + " "}])).toBe(false);
  const next = checkProgress(localQueue(checkLocal([root, fixed], []), "pov"), old[1]);
  expect(next.current.group.targetId).toBe("q");
  expect(next.next.group.targetId).toBe("q");
});
it("retains or advances individual occurrences, including two places in the same document", () => {
  const group = (n: number) => localQueue(checkLocal([chapter("a",
    Array.from({length:n}, () => ({type:"paragraph",content:[linked("old")]}))), broken("b")], []), "reference");
  const [a, b] = group(2);
  expect(checkProgress(group(2), a).next.ordinal).toBe(1);
  expect(checkProgress(group(1), a).next.location.documentId).toBe("a");
  expect(checkProgress(group(1), b).next.location.documentId).toBe("b");
  const last = group(1)[1];
  expect(checkProgress(group(1), last).next.location.documentId).toBe("a");
});
it.each([
  { repaired: [1], next: "结盟" }, { repaired: [1,2], next: "归来" },
  { repaired: [0,1], next: "结盟" }, { repaired: [0,1,2], next: "归来" },
  { repaired: [0], next: "结盟" }, { repaired: [1,2,3], next: "再会" },
])("prefers the surviving successor after repairing $repaired together", ({ repaired, next }) => {
  const queue = (fixed: number[]) => localQueue(checkLocal([chapter("a",
    ["初见","同行","结盟","归来"].map((text, i) => ({
      type:"paragraph", content:[fixed.includes(i) ? { type:"text", text } : linked("old", text)],
    }))), chapter("b", [{ type:"paragraph", content:[linked("old","再会")] }])], []), "reference");
  const progress = checkProgress(queue(repaired), queue([])[1]);
  expect(progress.next.location.excerpt).toContain(next);
  expect(progress.kept).toBe(!repaired.includes(1));
});
it.each([false, true])("keeps the first untouched same-name link after a run of repairs (delete text: %s)", removeText => {
  const queue = (start: number, end: number) => {
    const content: object[] = [];
    let text = "";
    for (let i = 0; i < 5; i++) {
      text += "。";
      if (i >= start && i <= end) {
        if (!removeText) text += "旧港";
      } else {
        content.push({ type:"text", text }, linked("old", "旧港"));
        text = "";
      }
    }
    return localQueue(checkLocal([chapter("a", [{ type:"paragraph", content }])], []), "reference");
  };
  const original = queue(-1,-1);
  for (let start = 0; start < 4; start++) {
    for (let end = start; end < 4; end++) {
      const remaining = queue(start,end);
      for (const current of original.slice(start, end + 1)) {
        const progress = checkProgress(remaining, current);
        expect(progress.kept).toBe(false);
        expect(progress.next).toBe(remaining[start]);
      }
    }
  }
});
it("uses surviving paths to disambiguate identical links and starts the next chapter at its first remaining link", () => {
  const queue = (fixed: number) => localQueue(checkLocal(["a", "b"].map(id => chapter(id,
    Array.from({ length: 4 }, (_, i) => ({ type:"paragraph", content:[
      id === "a" && i < fixed ? { type:"text", text:"旧称" } : linked("old"),
    ] })))), []), "reference");
  const second = queue(0)[1];
  expect(checkProgress(queue(2), second).next.location).toMatchObject({ documentId:"a", ref:{ path:[2,0] } });
  expect(checkProgress(queue(4), second).next.location).toMatchObject({ documentId:"b", ref:{ path:[0,0] } });
});
it("decorates a unique text range without changing serialized content", () => {
  const editor = new Editor({ extensions: [StarterKit], content: "<p>阿棠读信</p>" });
  const before = editor.getJSON();
  editor.registerPlugin(reviewPlugin([thread], vi.fn()));
  expect(editor.view.dom.querySelector(".review-mark")?.textContent).toBe("读信");
  expect(editor.getJSON()).toEqual(before);
  editor.destroy();
});

it("counts and acknowledges approved, resolved and ignored stale reviews without undoing edits", async () => {
  show(undefined, { ...thread, status: "accepted", applied: "看信", stale: true, sourceChanged: true }, [
    { ...thread, id: "second", text: "新的线索", stale: true, status: "resolved" },
    { ...thread, id: "third", text: "保持伏笔", stale: true, status: "ignored" },
  ]);
  expect(screen.getByText("待处理 3")).toBeTruthy();
  expect(screen.getByText("待复核 3")).toBeTruthy();
  for (const [index, id] of ["r", "second", "third"].entries()) {
    fireEvent.click(document.querySelectorAll(".review-row")[index]);
    fireEvent.click(screen.getByText("确认复核"));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(index + 1));
    expect(reviewApi.save).toHaveBeenLastCalledWith("p", {
      type: "recheck",
      reviewId: id,
      expectedRevision: "r1",
      reviewed: true,
      documentRevision: "v1",
      evidenceRevision: null,
    });
  }
});
it("opens the exact stale memory, distinguishes missing sources and filters local checks", () => {
  const docs = [doc, { ...doc, kind: "flag" as const, id: "f" }];
  const issues = checkLocal(docs, [
    { id: "1", documentId: "a", status: "confirmed", sourceState: "stale", kind: "summary", text: "简介" },
    { id: "2", documentId: "x", status: "confirmed", sourceState: "missing", kind: "question", text: "简介" },
  ]);
  show(undefined, thread, [], true, issues, true);
  expect(screen.getByText("检查结果 · 3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /记忆待复核/ }));
  expect(screen.queryByText(/尚无/)).toBeNull();
  expect(screen.getByText(/来源已删除/)).toBeTruthy();
  fireEvent.click(screen.getAllByText("复核记忆")[1]);
  expect(reviewMemory).toHaveBeenCalledWith("2");
  expect(memory).not.toHaveBeenCalled();
});
it("lets a stale pending item be resolved in one step", async () => {
  show(undefined, { ...thread, stale: true });
  fireEvent.click(screen.getByText("标为已解决"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(reviewApi.save).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ type: "status", reviewed: true, status: "resolved", documentRevision: "v1" }),
  );
});

it("suppresses a global missing payoff only when every visible setup has an all-route leave", () => {
  const flag = {...doc,kind:"flag" as const,id:"flag",content:JSON.stringify({
    type:"doc",content:[{type:"flagPlan",attrs:{id:"lines",phase:"setup",leaves:[{routeId:"*"}]}}]
  })};
  const body = {...doc,kind:"body" as const,id:"chapter",content:JSON.stringify({
    type:"doc",content:[{type:"paragraph",content:[
      {type:"flagToken",attrs:{targetId:"flag",tokenId:"a",planId:"lines",phase:"setup"}}
    ]}]
  })};
  expect(checkLocal([flag,body],[])).toHaveLength(0);
  const another = {...body,id:"another",content:body.content.replace("lines","other")};
  expect(checkLocal([flag,body,another],[])).toHaveLength(1);
});
