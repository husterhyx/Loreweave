// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import SettingForm from "../src/components/SettingForm";
import SettingImpact from "../src/components/SettingImpact";
import { settingDocuments, settingEvents } from "../src/lib/settingImpact";
import { blankSetting } from "../src/lib/settings";
import type { ProjectDocument } from "../src/lib/project-api";
import { blank, timelineApi, type Board } from "../src/lib/timeline";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const setting = (id: string, title = "旅人") => ({
  id, title, kind: "setting", content:"", setting:{ ...blankSetting(), base:"character", summary:"一位客人" },
}) as ProjectDocument;
const body = (id: string, blocks: object[]) => ({
  id, title:id, kind:"body", content:JSON.stringify({ type:"doc", content:blocks }),
}) as ProjectDocument;
const scene = (id: string, pov: string, view = "limited") => ({
  type:"paragraph", attrs:{sceneBoundary:{ id, title:id, stage:"draft", view, pov }},
});
const a = setting("a"), b = setting("b"), place = { ...setting("place","码头"), content:"" };
const marks = [{ type:"manualLink", attrs:{targetId:"a"} }];
const docs = [a, b, place, body("第一章", [
  scene("问路", "a"), scene("独白", "b"), scene("尾声", "a", "all"),
  { type:"paragraph", content:[
    { type:"text", text:"旅", marks }, { type:"hardBreak", marks },
    { type:"text", text:"人", marks:[...marks, { type:"bold" }] },
    { type:"text", text:"与旅人同行。" },
    { type:"text", text:"旅人", marks:[{type:"documentReference", attrs:{targetId:"a"}}] },
  ] },
]), body("第二章", [scene("过河", "a"), scene("停留","a"), scene("无人物","")])];
const event = { ...blank("main"), id:"x", title:"同车", participantIds:["a","b"], placeId:"place",
  documentIds:["a"], changes:[{id:"f",subject:"b",target:"a",kind:"relation" as const,value:"朋友"}] };
const board: Board = {
  revision:"v1", selected:"", direct:false, clocks:[], views:[],
  events:[event, { ...blank("main"), title:"另一人", people:["旅人"], participantIds:["b"] }],
  pending:[{ id:"proposal", base:"", event:{ ...blank("main"), title:"夜行", participantIds:["a"] } }],
};

it("previews type changes in the existing form, keeping source data and cancelling with the original type", async () => {
  const save = vi.fn();
  const initial = JSON.stringify(docs);
  vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  render(<SettingForm projectId="p" docs={docs} doc={a} title={a.title} onTitle={vi.fn()} save={save} maxLength={50} />);
  const select = await screen.findByLabelText(/^主类型/);
  fireEvent.change(select, {target:{value:"place"}});
  await screen.findByText("事件与候选 · 2");
  expect(screen.getByText("参与者、关联文档、关系变化")).toBeTruthy();
  expect(screen.getByText("候选 · 夜行")).toBeTruthy();
  expect(screen.getByText("3 个限知场景需核对视角。")).toBeTruthy();
  expect(screen.getByText("第二章 · 过河")).toBeTruthy();
  expect(screen.getByText("第一章 · 2 处")).toBeTruthy();
  expect(screen.getByText(/文档链接 · .*旅↵人/)).toBeTruthy();
  expect(screen.queryByText(/第一章 · (独白|尾声)/)).toBeNull();
  expect(screen.queryByText("另一人")).toBeNull();
  fireEvent.change(select, {target:{value:"character"}});
  expect(screen.queryByLabelText("设定修改影响")).toBeNull();
  expect(JSON.stringify(docs)).toBe(initial);
  expect(save).not.toHaveBeenCalled();
});

it("guards type changes on form submit and allows continuing after a failed read", async () => {
  let finish!: (data:Board) => void;
  const save = vi.fn();
  vi.spyOn(timelineApi,"load").mockReturnValueOnce(new Promise(resolve => {finish=resolve;}))
    .mockRejectedValueOnce(Error("offline"));
  render(<SettingForm projectId="wait" docs={[a]} doc={a} title={a.title} onTitle={vi.fn()} save={save} maxLength={50} />);
  fireEvent.change(screen.getByLabelText(/^主类型/),{target:{value:"place"}});
  const submit = screen.getByText<HTMLButtonElement>("保存设定");
  expect(submit.disabled).toBe(true);
  fireEvent.submit(submit.form!);
  expect(save).not.toHaveBeenCalled();
  await act(async () => finish(board));
  expect(submit.disabled).toBe(false);
  await act(async () => {fireEvent.click(screen.getByText("重新核对"));});
  expect(screen.getByRole("status").textContent).toContain("清单不完整时继续保存");
  expect(submit.disabled).toBe(false);
  await act(async () => {fireEvent.click(submit);});
  expect(save).toHaveBeenCalledOnce();
});

it.each(["literal","value","target","scene","both"])("checks imported JSON with %s escapes", mode => {
  let content = docs[3].content;
  if (mode === "value") content = content.replaceAll('"targetId":"a"', '"targetId":"\\u0061"');
  if (mode === "target" || mode === "both") content = content.replaceAll("targetId","ta\\u0072getId");
  if (mode === "scene" || mode === "both") content = content.replaceAll("sceneBoundary","\\u0073ceneBoundary");
  expect(JSON.parse(content)).toEqual(JSON.parse(docs[3].content));
  const impact = settingDocuments([a,b,{...docs[3],content}],new Set(["a"]));
  expect(impact.count).toBe(2);
  expect(impact.invalid).toBe(1);
  expect(impact.scenes[0].title).toContain("问路");
});

it("unions directory targets, omits deleted sources and includes places, cast and linked facts", () => {
  const ids = new Set(["a","place"]);
  const linked = { ...place, content:docs[3].content };
  const kept = { ...setting("note"), kind:"note" as const, content:docs[3].content };
  const cast = body("第三章", [{type:"paragraph", attrs:{
    sceneBoundary:{id:"s",title:"登岸",stage:"draft",place:"place",cast:["a","b"]},
  }}]);
  const impact = settingDocuments([...docs.filter(d => d.id !== "place"),linked,kept,cast], ids);
  expect(impact.references.map(r => r.title)).toEqual(["第一章 · 2 处","旅人 · 2 处"]);
  expect(impact.scenes.at(-1)?.reasons).toEqual(["场景地点 · 码头","计划出场 · 旅人"]);
  expect(impact.invalid).toBe(3);
  expect(settingEvents(board,ids,docs)).toHaveLength(2);
  const facts = { ...board, pending:[], events:[{...blank("main"),changes:event.changes}] };
  expect(settingEvents(facts,ids,docs)[0].reasons).toEqual(["旅人 · 关系变化"]);
  expect(settingEvents({ ...facts, events:[{ ...blank("main"),changes:[
    {id:"knowledge",subject:"b",target:"a",kind:"knowledge",value:"知情"},
  ] }] },ids,docs)).toEqual([]);
  expect(settingDocuments(docs, new Set(["a"]), "character").invalid).toBe(0);
});

it("distinguishes plans and initial records from removable text links and excludes secret contents", async () => {
  const flag = { ...setting("flag","港口的来信"), kind:"flag" as const,
    content: JSON.stringify({type:"doc",content:[
      {type:"flagPlan",attrs:{id:"setup",title:"寄信",phase:"setup",settingId:"a"}},
      {type:"flagPlan",attrs:{id:"other",title:"收信",phase:"payoff",settingId:"b"}},
    ]}) };
  vi.spyOn(timelineApi,"load").mockResolvedValue({
    ...board, events:[],pending:[],
    world:{initial:event.changes,types:[],views:[],direct:false,
      pending:[{id:"note",items:[{id:"kind",kind:"attribute",subject:"a",name:"身份",value:"保密值"}]}],
      secrets:[{id:"sec",title:"旧址",settingIds:["a"],eventIds:[],content:"原始秘密正文"}]},
  });
  render(<SettingImpact projectId="project" docs={[a,b,flag]} ids={["a"]}/>);
  await screen.findByText("关系中心 · 3");
  expect(screen.getByText("初始关系")).toBeTruthy();
  expect(screen.getByText("候选属性")).toBeTruthy();
  expect(screen.getByText("秘密 · 旧址")).toBeTruthy();
  expect(screen.getByText("伏笔计划 · 1")).toBeTruthy();
  expect(screen.getByText("铺垫 · 寄信")).toBeTruthy();
  expect(screen.queryByText(/收信|未找到直接关联|原始秘密正文|保密值|解除关联/)).toBeNull();
});

it("keeps the deletion preview usable when a timeline read fails and ignores obsolete replies", async () => {
  let release!: (b: Board) => void;
  vi.spyOn(timelineApi,"load").mockRejectedValueOnce(Error("busy"))
    .mockReturnValueOnce(new Promise(resolve => {release = resolve;}))
    .mockResolvedValueOnce({...board,pending:[],events:[{...event,title:"重新约定"}]});
  render(<SettingImpact projectId="p" docs={docs} ids={["a"]}/>);
  await screen.findByText(/暂时无法核对时间线关联/);
  expect(screen.getByRole("status").textContent).toContain("2 处引用将解除关联");
  fireEvent.click(screen.getByText("重新核对"));
  act(() => { window.dispatchEvent(new CustomEvent("loreweave-timeline-changed",{detail:"p"})); });
  await screen.findByText("重新约定");
  await act(async () => release(board));
  expect(screen.queryByText("同车")).toBeNull();
  expect(screen.getByText("重新约定")).toBeTruthy();
});
