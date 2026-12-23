// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import MemoryCenter, { type LibraryRequest } from "../src/components/MemoryCenter";
import { initialProfile, newProjectProfile, libraryApi, type Library, type Memory } from "../src/lib/memory";
import type { ProjectDocument } from "../src/lib/project-api";

const current: Memory = {
  id:"m", status:"confirmed", kind:"summary", text:"第一天的故事", tags:["早晨"], documentId:"d",
  sourceState:"current", excerpt:"赶早面", replaces:null, revision:"m1", author:"author", updatedAt:100,
};
const source = vi.fn();
const doc = { id:"d", title:"早餐", revision:"d1",content:"赶早面" } as ProjectDocument;
let data: Library;
beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  data = { profile:initialProfile, revision:"v1", entries:[{...current}] };
  vi.spyOn(libraryApi,"load").mockImplementation(async () => data);
  vi.spyOn(libraryApi,"save").mockImplementation(async () => data);
});
afterEach(() => {cleanup();vi.restoreAllMocks();});
function show(request:LibraryRequest) {
  render(<MemoryCenter request={request} projectId="p" projectName="旅店" documents={[doc]} activeId="d"
    onClose={vi.fn()} onSource={source} onSaved={vi.fn()}/>);
}

it("refreshes the calling review when a source was already confirmed elsewhere", async () => {
  const reconcile = vi.fn();
  render(<MemoryCenter request={{ tab: "all", reviewMemoryId: "m" }} projectId="p" projectName="旅店"
    documents={[doc]} activeId="d" onClose={vi.fn()} onSource={source} onSaved={vi.fn()}
    onAlreadyReviewed={reconcile} />);
  await waitFor(() => expect(reconcile).toHaveBeenCalledWith(data.entries));
  expect(libraryApi.save).not.toHaveBeenCalled();
});
it("checks all three auxiliary types on new projects and lets authors opt out", async () => {
  data.profile = newProjectProfile;
  show({ tab: "profile" });
  const options = await screen.findAllByRole("checkbox") as HTMLInputElement[];
  expect(options.map(el => el.checked)).toEqual([true, true, true]);
  fireEvent.click(screen.getByLabelText("关键事件"));
  fireEvent.click(screen.getByText("保存项目设置"));
  await waitFor(() => expect(libraryApi.save).toHaveBeenCalledWith("p", "v1", {
    type: "profile", profile: { ...newProjectProfile, autoAccept: ["summary", "question"] },
  }));
  expect(newProjectProfile.autoAccept).toEqual(["summary", "event", "question"]);
});
it("persists custom types and only exposes auxiliary auto-accept options", async () => {
  show({tab:"profile"});
  fireEvent.change(await screen.findByLabelText("项目类型"),{target:{value:"custom"}});
  const save = screen.getByText("保存项目设置") as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("类型名称"), {target:{value:"广播剧"}});
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  fireEvent.click(screen.getByLabelText("文档摘要"));
  fireEvent.click(save);
  await waitFor(()=>expect(libraryApi.save).toHaveBeenCalledWith("p","v1",{ type:"profile", profile:{
    ...initialProfile, projectType:"custom",customName:"广播剧",autoAccept:["summary"],
  }}));
});
it("keeps the selected excerpt and the version seen by the author",async()=>{
  show({tab:"current",selection:"赶早面"});
  fireEvent.click(await screen.findByText("保存并确认"));
  await waitFor(()=>expect(libraryApi.save).toHaveBeenCalledWith("p","v1",expect.objectContaining({
    type:"add", draft:expect.objectContaining({excerpt:"赶早面",text:"赶早面",documentId:"d",sourceRevision:"d1"}),
  })));
});
it("only clears an excerpt when a different source document is selected", async () => {
  const documents = [doc, ...Array.from({length: 60}, (_, i) =>
    ({...doc, kind:"body" as const, id:"chapter"+i, title:"章节"+i, revision:"r"+i}))];
  render(<MemoryCenter request={{tab:"current",selection:"赶早面"}} projectId="p" projectName="旅店"
    documents={documents} activeId="d" onClose={vi.fn()} onSource={source} onSaved={vi.fn()}/>);
  const field = await screen.findByLabelText("来源");
  fireEvent.change(field,{target:{value:"章节59"}});
  fireEvent.keyDown(field,{key:"Escape"});
  expect(screen.getByText("移除摘录")).toBeTruthy();
  fireEvent.change(field,{target:{value:"章节59"}});
  fireEvent.click(screen.getByText("章节59"));
  expect(screen.queryByText("移除摘录")).toBeNull();
  fireEvent.click(screen.getByText("保存并确认"));
  await waitFor(()=>expect(libraryApi.save).toHaveBeenCalledWith("p","v1",expect.objectContaining({
    draft:expect.objectContaining({documentId:"chapter59",sourceRevision:"r59",excerpt:null}),
  })));
});
it("reviews an outdated source without targeting the old excerpt",async()=>{
  data.entries[0].sourceState="stale";
  data.entries[0].status="candidate";
  show({tab:"pending"});
  expect((await screen.findByText("确认") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("早餐"));
  expect(source).toHaveBeenCalledWith("d",undefined);
});
it("replaces the current summary by revision and retains a draft on conflict",async()=>{
  vi.mocked(libraryApi.save).mockRejectedValue("VERSION_CONFLICT");
  show({tab:"current"});
  fireEvent.click(await screen.findByText("写摘要"));
  fireEvent.change(screen.getByLabelText("内容"),{target:{value:"新的摘要"}});
  fireEvent.click(screen.getByText("保存并确认"));
  expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
  expect(screen.getByDisplayValue("新的摘要")).toBeTruthy();
  expect(libraryApi.save).toHaveBeenCalledWith("p","v1",expect.objectContaining({
    draft:expect.objectContaining({kind:"summary",replaces:"m",replacesRevision:"m1"}),
  }));
});

it("copies a versioned summary request without including body text or submitting data",async()=>{
  const writeText=vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator,"clipboard",{value:{writeText},configurable:true});
  show({tab:"batch"});
  fireEvent.click(await screen.findByRole("checkbox",{name:/早餐/}));
  fireEvent.click(screen.getByText(/复制请求（1/));
  await screen.findByText(/请求已复制/);
  const prompt=writeText.mock.calls[0][0];
  expect(prompt).toContain('"replacesRevision":"m1"');
  expect(prompt).not.toContain("第一天的故事");
  expect(libraryApi.save).not.toHaveBeenCalled();
  Reflect.deleteProperty(navigator,"clipboard");
});

it("opens a stale memory by ID and preserves the still valid excerpt and version",async()=>{
  data.entries.push({...current,kind:"question",id:"selected",sourceState:"stale",revision:"s1"});
  show({tab:"all",reviewMemoryId:"selected"});
  expect(await screen.findByText("复核并保存新版本")).toBeTruthy();
  expect(screen.getByText(/对照当前原文/)).toBeTruthy();
  fireEvent.click(screen.getByText("保存并确认"));
  await waitFor(()=>expect(libraryApi.save).toHaveBeenCalledWith("p","v1",expect.objectContaining({
    draft:expect.objectContaining({replaces:"selected",replacesRevision:"s1",sourceRevision:"d1",excerpt:"赶早面"})
  })));
});

it("reviews the source of a linked event in place",async()=>{
  data.entries=[{...current,kind:"event",sourceState:"stale",event:{eventId:"e",title:"开门"}}];
  show({tab:"all",reviewMemoryId:"m"});
  fireEvent.click(await screen.findByText("确认来源仍适用"));
  await waitFor(()=>expect(libraryApi.save).toHaveBeenCalledWith("p","v1",{type:"confirmSource",id:"m",sourceRevision:"d1"}));
});
it("does not authorize a missing or changed quote on a linked memory",async()=>{
  data.entries=[{...current,kind:"event",sourceState:"stale",excerpt:"过期原文",event:{eventId:"e",title:"开门"}}];
  show({tab:"all",reviewMemoryId:"m"});
  await screen.findByText(/无法直接确认来源/);
  expect(screen.queryByText("确认来源仍适用")).toBeNull();
  expect(libraryApi.save).not.toHaveBeenCalled();
});
