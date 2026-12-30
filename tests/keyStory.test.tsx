// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import AuditPanel from "../src/components/AuditPanel";
import { blank, type Board } from "../src/lib/timeline";
import { emptyStory } from "../src/lib/branches";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const events = ["验物","补验","放弃","接案","开庭"].map((title,i) =>
  ({ ...blank("main"), id:"e"+i, start:String(i+1), title }));
const board: Board = {
  revision:"1", selected:"", views:[], pending:[], direct:false,
  clocks:[{id:"main",name:"日期",mode:"day"}],
  events, branches:{
    ...emptyStory,
    nodes:events.map(e => ({id:"n"+e.id,kind:"event",groupId:"g",title:e.title,eventId:e.id})),
    routes:[{id:"a",name:"早班",choices:{path:"one"}},{id:"b",name:"晚班",choices:{path:"two"}}],
  },
};
const issues = { revision:"1", finished:[], incomplete:[], items:[], lanes:[] };
const result = {revision:"1",lanes:[
  {routeId:"a",status:"alternative",matchedId:"e1",reason:"按约补验",checks:[
    {role:"alternative",rule:{kind:"event",eventId:"e1"},status:"reached",time:{timelineId:"main",start:"8"},reason:"已发生"},
  ]},
  {routeId:"b",status:"missing",reason:"只有转述"},
]};
function show(pid:string,b: Board = board) {
  const preview = vi.fn(), compare = vi.fn();
  const view = (data:Board) => <AuditPanel projectId={pid} board={data} target={{mode:"issues"}} docs={[]}
    ready={()=>true} save={vi.fn()} locate={vi.fn()} preview={preview} switchTo={compare} />;
  const ui = render(view(b));
  return { refresh:(data:Board) => ui.rerender(view(data)), preview, compare };
}
const select = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}});
const open = async () => fireEvent.click(await screen.findByRole("button",{name:"关键剧情"}));

it("checks explicit alternatives, refusal and scope without modifying events and preserves route identity", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue(result);
  const { preview } = show("routes");
  await open();
  expect(invoke).toHaveBeenCalledTimes(1);
  select("关键事件","e0");
  select("替代剧情","e1");
  select("明确放弃","e2");
  select("仅核对经过以下事件的路线","e3");
  await screen.findByText("按约补验");
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"routes",request:{
    inspection:"keyStory",eventId:"e0",alternativeIds:["e1"],waiverId:"e2",appliesId:"e3",
  }});
  expect(screen.getByText(/已发生 · 日期 · 第 8 天/)).toBeTruthy();
  fireEvent.click(screen.getAllByText("预演此路线 ↗")[0]);
  expect(preview).toHaveBeenCalledWith({routeId:"a",choices:{path:"one"},nodeId:"ne1"});
  fireEvent.click(screen.getByLabelText("只看缺口和待核对"));
  expect(screen.queryByText("按约补验")).toBeNull();
  expect(screen.getByText("只有转述")).toBeTruthy();
  select("检查路线","b");
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("inspect_story",expect.objectContaining({
    request:expect.objectContaining({routeId:"b"}),
  })));
  expect(vi.mocked(invoke).mock.calls.every(([method]) => method === "inspect_story")).toBe(true);
});

it("restores a check without inventing zero issue counts or silently widening a deleted route", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue(result);
  show("resume");
  await open();
  select("关键事件","e0");
  select("检查路线","a");
  await screen.findByText("按约补验");
  cleanup();
  vi.mocked(invoke).mockClear();
  const updated = structuredClone(board);
  updated.branches!.routes.shift();
  show("resume", updated);
  expect(screen.getByRole("alert").textContent).toContain("所选路线已失效");
  expect(screen.queryByText("待核对 0")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  select("检查路线","b");
  await screen.findByText("只有转述");
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"resume",request:{
    inspection:"keyStory",routeId:"b",eventId:"e0",alternativeIds:[],
  }});
});

it("refuses stale reports, ignores late results and requires a new choice after removal", async () => {
  let release!: (value:typeof result) => void;
  vi.mocked(invoke).mockResolvedValueOnce(issues)
    .mockReturnValueOnce(new Promise(resolve => {release = resolve;}))
    .mockResolvedValueOnce({...result,revision:"2"}).mockResolvedValueOnce(result);
  const { refresh } = show("stale");
  await open();
  select("关键事件","e0");
  select("关键事件","e1");
  await screen.findByText(/剧情资料已更新/);
  await act(async () => release(result));
  expect(screen.queryByText("只有转述")).toBeNull();
  fireEvent.click(screen.getByLabelText("重新检查"));
  await screen.findByText("只有转述");
  refresh({...board,revision:"3",events:events.filter(e => e.id !== "e1")});
  expect(screen.getByRole("alert").textContent).toContain("已失效");
  expect(screen.queryByText("只有转述")).toBeNull();
});

it("uses stored before rules, keeps uncertain and exempt routes distinct, and links to comparison", async () => {
  const data = structuredClone(board);
  data.events[4].requirement = {kind:"any",items:[{kind:"event",eventId:"e0"},{kind:"event",eventId:"e1"}]};
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue({
    revision:"1",lanes:[{routeId:"a",status:"unknown",reason:"有选择未回答"},{routeId:"b",status:"skipped",reason:"未经过开庭"}],
  });
  const {compare}=show("before",data);
  await open();
  await screen.findByText("有选择未回答");
  expect(screen.getByText("未经过开庭")).toBeTruthy();
  expect(screen.getByText(/发生前需满足/).textContent).toContain("任一满足");
  expect(screen.queryByText("有缺口")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"before",request:{
    inspection:"keyStory",phase:"before",eventId:"e4",
  }});
  fireEvent.click(screen.getAllByText("综合对照")[0]);
  expect(compare).toHaveBeenCalledWith({mode:"compare",eventId:"e4",focus:true});
});

it("uses an explicit choice as a waiver and opens the reached node on the named route", async () => {
  const data = structuredClone(board);
  data.branches!.nodes.push({id:"decide",groupId:"g",title:"邀约",kind:"choice",options:[
    {id:"accept",label:"接受"},{id:"no",label:"明确拒绝"},
  ]});
  data.branches!.routes[0].choices = {decide:"no"};
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue({
    revision:"1",lanes:[{routeId:"a",status:"waived",matchedNodeId:"decide",reason:"已有明确放弃记录",
      checks:[{role:"waived",rule:{kind:"choice",nodeId:"decide",optionId:"no"},actualId:"no",status:"reached"}]}],
  });
  const {preview} = show("choice",data);
  await open();
  select("关键事件","e0");
  select("明确放弃",JSON.stringify(["decide","no"]));
  await screen.findByText(/实际选择 明确拒绝/);
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"choice",request:{
    inspection:"keyStory",eventId:"e0",alternativeIds:[],waiverChoice:{nodeId:"decide",optionId:"no"},
  }});
  fireEvent.click(screen.getByText("预演此路线 ↗"));
  expect(preview).toHaveBeenCalledWith({routeId:"a",choices:{decide:"no"},nodeId:"decide"});
});

it("previews the reached checkpoint and never guesses between duplicate event nodes", async () => {
  const data = structuredClone(board);
  data.events[4].requirement = {kind:"event",eventId:"e0"};
  data.branches!.nodes.push({...data.branches!.nodes[4],id:"east"});
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue({
    revision:"1",lanes:[
      {routeId:"a",status:"met",reason:"东门可达",matchedNodeId:"east"},
      {routeId:"b",status:"unknown",reason:"入口未定"},
    ],
  });
  const {preview} = show("stations",data);
  await open();
  await screen.findByText("东门可达");
  const buttons = screen.getAllByText("预演此路线 ↗");
  fireEvent.click(buttons[0]);
  expect(preview).toHaveBeenLastCalledWith({routeId:"a",choices:{path:"one"},nodeId:"east"});
  fireEvent.click(buttons[1]);
  expect(preview).toHaveBeenLastCalledWith({routeId:"b",choices:{path:"two"},nodeId:undefined});
});

it("disambiguates repeated waiver labels in selectors and evidence without changing the selected ids", async () => {
  const data = structuredClone(board);
  data.branches!.groups = [{id:"g",name:"西站"},{id:"east",name:"东站"}];
  for (const id of ["g","east"]) data.branches!.nodes.push({
    id,groupId:id,title:"还要继续吗",kind:"choice",options:[{id:"no",label:"放弃"},{id:"yes",label:"坚持"}],
  });
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue({
    revision:"1",lanes:[{routeId:"a",status:"waived",reason:"明确拒绝",
      checks:[{role:"waived",rule:{kind:"choice",nodeId:"east",optionId:"no"},status:"reached"}]}],
  });
  show("same-title",data);
  await open();
  select("关键事件","e0");
  const label = screen.getByLabelText("明确放弃").textContent;
  expect(label).toContain("西站 · 还要继续吗 → 放弃");
  expect(label).toContain("东站 · 还要继续吗 → 放弃");
  select("明确放弃",JSON.stringify(["east","no"]));
  await screen.findByText(/明确放弃 · 东站 · 还要继续吗 → 放弃/);
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"same-title",request:{
    inspection:"keyStory",eventId:"e0",alternativeIds:[],waiverChoice:{nodeId:"east",optionId:"no"},
  }});
});

it("does not replace an ending check with a different checkpoint when the last route goes away", async () => {
  const data = structuredClone(board);
  data.events[4].requirement = {kind:"event",eventId:"e3"};
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue(result);
  const { refresh } = show("last-route",data);
  await open();
  fireEvent.click(screen.getByText("各路线结尾"));
  select("关键事件","e0");
  await screen.findByText("按约补验");
  const none = structuredClone(data);
  none.branches!.routes = [];
  vi.mocked(invoke).mockClear();
  refresh(none);
  expect(screen.getByRole("alert").textContent).toContain("暂无命名路线");
  expect(screen.getByLabelText<HTMLSelectElement>("关键事件").value).toBe("e0");
  expect(screen.queryByText("按约补验")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  refresh(data);
  await screen.findByText("按约补验");
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"last-route",request:{
    inspection:"keyStory",eventId:"e0",alternativeIds:[],
  }});
  refresh(none);
  await act(async () => {fireEvent.click(screen.getByText("发生前的要求"));});
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"last-route",request:{
    inspection:"keyStory",eventId:"e4",phase:"before",
  }});
});

it("remembers the gaps filter when returning from another check or a route preview, by project", async () => {
  vi.mocked(invoke).mockImplementation(async (_,args:any) => args.request.inspection === "keyStory" ? result : issues);
  const { preview } = show("gaps");
  await open();
  select("关键事件","e0");
  await screen.findByText("按约补验");
  const filter = () => screen.getByLabelText<HTMLInputElement>("只看缺口和待核对");
  fireEvent.click(filter());
  fireEvent.click(screen.getByText("结尾与伏笔"));
  await open();
  await screen.findByText("只有转述");
  expect(filter().checked).toBe(true);
  expect(screen.queryByText("按约补验")).toBeNull();
  fireEvent.click(screen.getByText("预演此路线 ↗"));
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({routeId:"b"}));
  cleanup();
  show("gaps");
  await screen.findByText("只有转述");
  expect(filter().checked).toBe(true);
  expect(screen.queryByText("按约补验")).toBeNull();
  cleanup();
  show("unrelated");
  await open();
  select("关键事件","e0");
  await screen.findByText("按约补验");
  expect(filter().checked).toBe(false);
});

it("keeps missing waiver choices distinct from missing events and can clear or replace the answer", async () => {
  const data = structuredClone(board);
  data.branches!.nodes.push({id:"invitation",groupId:"g",title:"邀请",kind:"choice",options:[
    {id:"no",label:"放弃"},{id:"cancel",label:"撤回"},{id:"yes",label:"同意"},
  ]});
  vi.mocked(invoke).mockResolvedValueOnce(issues).mockResolvedValue(result);
  const { refresh } = show("lost-answer",data);
  await open();
  select("关键事件","e0");
  select("明确放弃",JSON.stringify(["invitation","no"]));
  await screen.findByText("只有转述");
  const changed = structuredClone(data);
  changed.branches!.nodes.at(-1)!.options!.shift();
  vi.mocked(invoke).mockClear();
  refresh(changed);
  expect(screen.getByRole("alert").textContent).toContain("「明确放弃」的剧情选项已失效");
  expect(screen.queryByText("只有转述")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  select("明确放弃",JSON.stringify(["invitation","cancel"]));
  await screen.findByText("只有转述");
  expect(screen.queryByRole("alert")).toBeNull();
  refresh(board);
  expect(screen.getByRole("alert").textContent).toContain("「明确放弃」的剧情选项已失效");
  select("明确放弃","");
  await screen.findByText("只有转述");
  expect(invoke).toHaveBeenLastCalledWith("inspect_story",{projectId:"lost-answer",request:{
    inspection:"keyStory",eventId:"e0",alternativeIds:[],
  }});
});

it("does not add checks to a linear manuscript without requirements", async () => {
  vi.mocked(invoke).mockResolvedValue(issues);
  show("linear",{...board,branches:undefined});
  await screen.findByText("结尾与伏笔");
  expect(screen.queryByText("关键剧情")).toBeNull();
});
