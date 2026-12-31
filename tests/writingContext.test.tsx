// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import WritingContext from "../src/components/WritingContext";
import * as branches from "../src/lib/branches";
import type { ProjectDocument } from "../src/lib/project-api";
import { emptyWorld, type Change } from "../src/lib/relations";
import { blank, type Board } from "../src/lib/timeline";
import { writingText, type WritingSeed } from "../src/lib/writingContext";

const person = {
  id:"p", title:"见习水手", kind:"setting", revision:"1",
  setting:{base:"character",custom:"",summary:"简介里藏着结局",aliases:[{name:"不能带出的别名",auto:true}],
    attributes:[{key:"随身物",value:"木哨"},{key:"本名",value:"隐藏姓名"}]},
  content:"不能带出的设定全文",
} as ProjectDocument;
const text = (text:string):JSONContent => ({type:"text",text});
const anchor = (eventId:string) => ({type:"timeAnchor",attrs:{stamp:{
  id:"time-"+eventId, eventId, timelineId:"t", name:"海历",mode:"day",phase:"after",
}}});
const para = (content:JSONContent[]) => ({type:"paragraph",content});
const scene = {sceneBoundary:{ id:"s",title:"暴露谜底的场名",stage:"draft",view:"limited",pov:"p" }};
const chapter = (content:JSONContent[]) => ({
  id:"doc-id",title:"不能带出的章节名",kind:"body",revision:"1",
  content:JSON.stringify({type:"doc", content}),
}) as ProjectDocument;
const doc=chapter([{...para([anchor("port"),text("风向变了。")]),attrs:scene}]);
const learn:Change={id:"learn",kind:"knowledge",subject:"p",target:"answer",value:"知情",note:"仅作者可读"};
const event = (id:string, title:string, day:number, changes:Change[]=[]) => ({
  ...blank("t"),id,title,start:String(day),changes,description:"未勾选的事件说明",outcome:"不能带出的结果",
});
const first=event("signal","听到钟声",1,[learn]);
const port=event("port","靠岸",3);
const board:Board={
  clocks:[{id:"t",name:"海历",mode:"day"}],revision:"1",views:[],direct:false,selected:"",pending:[],
  events:[first,port,event("late","未来事件",5,[{...learn,id:"later",target:"future"}])],
  world:{...emptyWorld,secrets:["answer","future"].map((id,i)=>({
    id,title:"秘密标题"+i,content:i?"未来谜底":"信号是三声",eventIds:[],settingIds:[],
  }))},
};
let editor:Editor;
const writeText=vi.fn();
afterEach(()=>{
  cleanup();editor?.destroy();vi.restoreAllMocks();vi.unstubAllGlobals();writeText.mockReset();
});
type Input={ base?:Board; body?:ProjectDocument; seed?:WritingSeed; before?:ProjectDocument[]; range?:[number,number] };
function show({base=board,body=doc,seed,before=[],range}:Input={}){
  editor=new Editor({extensions:readingExtensions(),content:JSON.parse(body.content)});
  editor.commands.setTextSelection(range?{from:range[0],to:range[1]}:3);
  vi.stubGlobal("navigator",{...navigator,clipboard:{writeText}});
  const refresh=vi.fn(),ready=vi.fn(()=>true),current=vi.fn(()=>true);
  const view=(b:Board, status:"loading"|"ready"|"failed"|"workspaceFailed"="ready", who=person) =>
    <WritingContext projectId="private-project" active={body} documents={[body,who]}
      source={{story:{board:b,editor,timelineCurrent:current},bodies:[...before,body],brief:"私有项目说明"}}
      seed={seed} status={status} refresh={refresh} ready={ready}/>;
  const ui=render(view(base));
  return {update:(...args:Parameters<typeof view>)=>ui.rerender(view(...args)),refresh,ready,current};
}
const tick=(name:string)=>fireEvent.click(screen.getByLabelText(name));
const change=(name:string|RegExp,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}});
const pick=(label:string)=>fireEvent.click(screen.getByText(label));
const output=()=> (screen.queryByLabelText("创作资料复制预览") as HTMLTextAreaElement|null)?.value??"";
const copy=()=>screen.getByRole("button",{name:"复制创作资料"}) as HTMLButtonElement;
const known=()=>screen.getByText(/人物已知与来源/).textContent;
const chooseTime=(id:string)=>change("创作故事时点",JSON.stringify([id,"t"]));

it("starts empty and copies the exact preview, with only individually approved fields and no implicit metadata",async()=>{
  show();
  expect(copy().disabled).toBe(true);
  expect(output()).toBe("");
  expect(known()).toContain("1");
  change("本次创作要求","帮我核对称呼");
  expect(output()).not.toMatch(/见习水手|靠岸|信号|风向|木哨|说明/);
  tick("附上人物、路线与时点");
  tick("附上正文摘录");
  fireEvent.click(screen.getByText(/信号是三声/));
  change("参考设定","p");
  pick("见习水手 · 随身物 · 木哨");
  change("参考事件","signal");
  pick("事件 · 听到钟声");
  const preview=output();
  for(const s of ["帮我核对称呼","见习水手","第 3 天","风向变了。","信号是三声","知情来源 · 《听到钟声》","木哨","事件 · 听到钟声"])
    expect(preview).toContain(s);
  expect(preview).not.toMatch(/未来|谜底|章节名|标题|本名|项目说明|事件说明|不能带出|仅作者|简介|private-project|doc-id|learn/);
  fireEvent.click(copy());
  await screen.findByText(/已复制到剪贴板/);
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith(preview);
  tick("附上项目创作说明");
  expect(output()).toContain("私有项目说明");
  pick("清空勾选");
  expect(output()).not.toMatch(/风向|私有项目|信号/);
  expect(output()).toContain("帮我核对称呼");
});

it("keeps a reserved excerpt out of the preview and clipboard without altering the draft or restoring consent",async()=>{
  show();
  const initial=editor.getJSON();
  tick("附上正文摘录");
  tick("这段留给我写，不附原文");
  change(/作者预留说明/,"重逢第一句");
  expect(output()).toContain("重逢第一句");
  expect(output()).toContain("不要代写");
  expect(output()).not.toContain("风向");
  fireEvent.click(copy());
  await screen.findByText(/已复制到剪贴板/);
  expect(writeText.mock.calls[0][0]).toBe(output());
  expect(editor.getJSON()).toEqual(initial);
  tick("这段留给我写，不附原文");
  expect(output()).not.toContain("风向");
  expect(writingText([{id:"excerpt",kind:"excerpt",text:"原稿"}],"","",true)).not.toContain("【正文摘录】");
});

it("uses the exact selection, including formatting and soft breaks, without attachment or link metadata",()=>{
  const link={type:"manualLink",attrs:{targetId:"private-link-id"}};
  const body=chapter([para([text("甲乙"),{type:"hardBreak"},{...text("丙丁"),marks:[link]}])]);
  show({body,range:[2,5]});
  tick("附上正文摘录");
  expect(output()).toContain("乙\n丙");
  expect(output()).not.toMatch(/甲|丁|private-link-id/);
});
it("rejects a mixed-time selection even if its endpoints use the same route",()=>{
  show({body:chapter([para([text("甲"),anchor("signal"),text("乙")])]),range:[1,4]});
  expect(screen.getByText(/选区跨过时间锚点/)).toBeTruthy();
  expect(screen.queryByLabelText("附上正文摘录")).toBeNull();
});
it("tracks a cross-chapter time, with unlinked initial knowledge and no unselected headings",()=>{
  const b={...board,world:{...board.world!,initial:[learn]},events:[port]};
  show({base:b,body:chapter([{...para([text("前章之后")]),attrs:scene}]),before:[{...doc,id:"previous"}]});
  expect(known()).toContain("1");
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("初始资料");
  expect(output()).not.toMatch(/前章|章节名|秘密标题/);
});
it("never turns a character's participation into knowledge and drops approval on phase and person changes",()=>{
  show({seed:{viewer:"p",route:"",moment:{eventId:"signal",line:"t",phase:"before"}}});
  expect(known()).toContain("0");
  change("创作时点阶段","after");
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("信号是三声");
  change("创作时点阶段","during");
  expect(output()).toBe("");
  expect(known()).toContain("0");
  chooseTime("port");
  fireEvent.click(screen.getByText(/信号是三声/));
  change("创作视角人物","");
  expect(known()).toContain("0");
  expect(copy().disabled).toBe(true);
});
it.each([
  {title:"clue",changes:[{...learn,value:"线索"}]},
  {title:"ended",changes:[{...learn,value:"",ended:true}]},
  {title:"other",changes:[{...learn,subject:"somebody-else"}]},
  {title:"none",changes:[]},
  {title:"ambiguous",changes:[learn,{...learn,id:"other"}]},
  {title:"inconsistent",changes:[{...learn,previous:"线索"}]},
])("excludes $title evidence, along with future and unselected titles",({changes})=>{
  show({base:{...board, events:[{...first,changes,participantIds:["p"]},port]}});
  expect(known()).toContain("0");
  expect(screen.queryByText(/信号是三声|未来谜底|秘密标题/)).toBeNull();
});

const routes = [{id:"early", name:"提前靠岸", choices:{}}, {id:"late", name:"延迟靠岸", choices:{}}];
const branched = {...board,branches:{...branches.emptyStory,routes}};
function projection(b:Board):branches.Projection{
  return {board:b,run:{status:{},events:{},choices:{},unanswered:0,reasons:{},order:[]}};
}

it("projects the chosen route's own schedule and discards all approvals when switching routes",async()=>{
  // Same decisions, but only the later visit happens after the signal.
  const signal={...first,start:"5"};
  const early={...branched,events:[port,signal]};
  const late={...branched,events:[signal,{...port,start:"8"}]};
  const project=vi.spyOn(branches,"previewRoute").mockImplementation(async(_,id)=>projection(id==="late"?late:early));
  show({base:early,seed:{viewer:"p",route:"late"}});
  await screen.findByText(/信号是三声/);
  expect(project).toHaveBeenCalledWith("private-project","late");
  tick("附上人物、路线与时点");
  tick("附上正文摘录");
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toMatch(/延迟靠岸[\s\S]+第 8 天/);
  expect(output()).toContain("信号是三声");
  change("创作剧情路线","early");
  expect(output()).toBe("");
  await waitFor(()=>expect(screen.queryByText(/正在核对路线/)).toBeNull());
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
  tick("附上人物、路线与时点");
  expect(output()).toMatch(/提前靠岸[\s\S]+第 3 天/);
  expect(output()).not.toMatch(/延迟|风向|信号/);
});
it("does not fall back to shared knowledge when a named route is deleted or a late reply arrives",async()=>{
  let resolve!:(b:branches.Projection)=>void;
  vi.spyOn(branches,"previewRoute")
    .mockReturnValueOnce(new Promise(r=>{resolve=r}))
    .mockResolvedValueOnce(projection({...branched,events:[port]}));
  const {update}=show({base:branched,seed:{viewer:"p",route:"early"}});
  change("创作剧情路线","late");
  await waitFor(()=>expect(screen.queryByText(/正在核对路线/)).toBeNull());
  await act(async()=>resolve(projection(branched)));
  expect(known()).toContain("0");
  tick("附上正文摘录");
  update({...board,revision:"2"});
  expect(copy().disabled).toBe(true);
  pick("清除旧选择");
  expect(screen.getByText(/所选剧情路线已失效/)).toBeTruthy();
  expect(known()).toContain("0");
  expect(screen.queryByLabelText("附上正文摘录")).toBeNull();
  expect(output()).toBe("");
});
it("never includes a stale projected board or knowledge conditional on an undecided event",async()=>{
  vi.spyOn(branches,"previewRoute")
    .mockResolvedValueOnce(projection({...branched,revision:"surprise"}))
    .mockResolvedValueOnce(projection({...branched,uncertainEvents:["signal"]}));
  show({base:branched,seed:{viewer:"p",route:"early"}});
  await screen.findByText(/资料已变化/);
  expect(known()).toContain("0");
  expect(copy().disabled).toBe(true);
  change("创作剧情路线","late");
  await waitFor(()=>expect(screen.queryByRole("alert")).toBeNull());
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
});

it("does not list an overlapping event as finished merely because it has a before link",()=>{
  const investigation={...first,end:"5",relations:[{kind:"before" as const,target:"port"}]};
  const longVisit={...port,end:"7"};
  show({base:{...board,events:[investigation,longVisit]},seed:{
    viewer:"p",route:"",moment:{eventId:"port",line:"t",phase:"during"}}});
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
  change("创作时点阶段","after");
  expect(known()).toContain("1");
  expect(screen.getByLabelText("参考事件").textContent).toContain("听到钟声");
});

it.each(["time","route"])("does not assign the first point's knowledge to a selection spanning another %s",kind=>{
  const end = kind==="time"?[anchor("late"),text("远")]:
    [{...text("远"),marks:[{type:"storyRoute",attrs:{routeId:"other"}}]}];
  const body=chapter([{...para([anchor("port"),text("近"),...end]),attrs:scene}]);
  show({body,range:[2,kind==="time"?5:4]});
  expect(screen.getByText(kind==="time"?/选区跨过时间/:/选区含不同路线/)).toBeTruthy();
  expect(known()).toContain("0");
  expect(screen.queryByLabelText("附上正文摘录")).toBeNull();
});
it("preserves the cursor's own time while withholding a whole paragraph spanning two times",()=>{
  const body=chapter([{...para([anchor("port"),text("靠岸以后"),anchor("late"),text("日落")]),attrs:scene}]);
  show({body});
  expect(known()).toContain("1");
  expect(screen.queryByLabelText("附上正文摘录")).toBeNull();
  expect(screen.queryByText(/未来谜底/)).toBeNull();
});
it("withholds knowledge and past events if the chosen time has a conflict",()=>{
  show({base:{...board,events:[first,{...port,timeConflict:true}]}});
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
  chooseTime("signal");
  expect(known()).toContain("1");
});

it.each(["loading","failed","workspaceFailed"] as const)("suspends preview and copy for %s and requires reapproval on a new version",status=>{
  const {update,refresh}=show();
  change("本次创作要求","写三句");
  change(/作者预留说明/,"开场");
  fireEvent.click(screen.getByText(/信号是三声/));
  update(board,status);
  expect(output()).toBe("");
  expect(screen.queryByText(/信号是三声/)).toBeNull();
  fireEvent.click(copy());
  expect(writeText).not.toHaveBeenCalled();
  if(status!=="loading"){
    pick("重新读取");
    expect(refresh).toHaveBeenCalledOnce();
  }
  update({...board,revision:"2",events:[port]});
  expect(output()).toBe("");
  pick("清除旧选择");
  expect(output()).toContain("开场");
  expect(output()).toContain("写三句");
  expect(output()).not.toContain("信号是三声");
});
it("never swaps a checked setting field for a newer one",()=>{
  const {update}=show();
  change("参考设定","p");
  pick("见习水手 · 随身物 · 木哨");
  const changed={...person,revision:"2",setting:{...person.setting!,attributes:[{key:"随身物",value:"新内容"}]}};
  update(board,"ready",changed);
  expect(copy().disabled).toBe(true);
  expect(output()).toBe("");
  pick("清除旧选择");
  change("参考设定","p");
  pick("见习水手 · 随身物 · 新内容");
  expect(output()).toContain("新内容");
});
it("rechecks live document and loading state immediately before writing",()=>{
  const {current,ready}=show();
  tick("附上正文摘录");
  current.mockReturnValue(false);
  fireEvent.click(copy());
  current.mockReturnValue(true);
  ready.mockReturnValue(false);
  fireEvent.click(copy());
  ready.mockReturnValue(true);
  act(()=>{editor.commands.insertContent("新文字");});
  expect(copy().disabled).toBe(true);
  fireEvent.click(copy());
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.getByText(/正文已变化/)).toBeTruthy();
});
it("keeps the plain-text preview available for manual copying when the clipboard fails",async()=>{
  show();
  writeText.mockRejectedValueOnce(new Error("blocked"));
  change("本次创作要求","提建议");
  fireEvent.click(copy());
  await screen.findByText(/手动复制/);
  expect(output()).toContain("提建议");
  expect(copy().disabled).toBe(false);
});

it("can share common prose before saving a route, without assuming any of its character state",()=>{
  const base={...board,branches:{...branches.emptyStory,nodes:[branches.newNode("g","merge")]}};
  show({base});
  expect(known()).toContain("0");
  expect(screen.queryByLabelText("附上人物、路线与时点")).toBeNull();
  tick("附上正文摘录");
  expect(output()).toContain("风向变了。");
  expect(output()).not.toMatch(/信号|靠岸|见习水手/);
});

it("never implies that a newer preview was copied when clipboard completion is delayed",async()=>{
  show();
  let done!:()=>void;
  writeText.mockReturnValueOnce(new Promise<void>(resolve=>{done=resolve}));
  tick("附上正文摘录");
  const original=output();
  fireEvent.click(copy());
  tick("这段留给我写，不附原文");
  await act(async()=>done());
  expect(writeText).toHaveBeenCalledWith(original);
  expect(output()).not.toContain("风向变了。");
  expect(screen.queryByText(/已复制到剪贴板/)).toBeNull();
  expect(copy().disabled).toBe(false);
});

it.each(["before","during","after"] as const)("holds back post-investigation knowledge at a day 3 anchor (%s)",phase=>{
  const investigation={...first,end:"5"};
  show({base:{...board,events:[investigation,port,event("later","返航",7)]},
    seed:{viewer:"p",route:"",moment:{eventId:"port",line:"t",phase}}});
  expect(known()).toContain("0");
  expect(screen.queryByText(/信号是三声/)).toBeNull();
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
  chooseTime("signal");
  expect(known()).toContain("1");
  change("创作时点阶段","during");
  expect(known()).toContain("0");
  chooseTime("later");
  expect(known()).toContain("1");
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("信号是三声");
});
it("keeps interval cutoffs on long timelines, including after looking farther ahead first",()=>{
  const events=[{...first,end:"5"},port,...Array.from({length:130},(_,i)=>event("post"+i,"离港"+i,7+i))];
  show({base:{...board,events},seed:{viewer:"p",route:"",moment:{eventId:"post129",line:"t",phase:"after"}}});
  expect(known()).toContain("1");
  change("创作故事时点","靠岸");
  fireEvent.keyDown(screen.getByLabelText("创作故事时点"),{key:"Enter"});
  expect((screen.getByLabelText("创作故事时点") as HTMLInputElement).value).toContain("靠岸");
  expect(known()).toContain("0");
});
it("uses the calendar end instead of ordering, without hiding earlier phases or disclosing the end date too early",()=>{
  const base={...board,clocks:[{...board.clocks[0],mode:"date" as const}],events:[
    {...first,start:"2026-01-29",end:"2026-02-03",changes:[learn,{...learn,id:"already",target:"future",phase:"during" as const}]},
    {...port,start:"2026-02-03",at:"23:00"},{...event("safe","回家",4),start:"2026-02-04"}]};
  show({base,seed:{viewer:"p",route:"",moment:{eventId:"port",line:"t",phase:"after"}}});
  expect(screen.getByText(/未来谜底/)).toBeTruthy();
  expect(screen.queryByText(/信号是三声/)).toBeNull();
  chooseTime("safe");
  expect(known()).toContain("2");
});
it.each([1,2])("uses the local route of the paragraph through %i trailing soft breaks",async count=>{
  const breaks=Array.from({length:count},()=>({type:"hardBreak"}));
  const only={...text("只在提前路线发生的重逢"),marks:[{type:"storyRoute",attrs:{routeId:"early"}}]};
  const body=chapter([para([only,...breaks])]);
  body.content=JSON.stringify({...JSON.parse(body.content),attrs:{routeId:"late"}});
  const at=only.text!.length+count+1;
  const project=vi.spyOn(branches,"previewRoute").mockResolvedValue(projection(branched));
  show({base:branched,body,range:[at,at],seed:{viewer:"p",route:"late"}});
  await waitFor(()=>expect(screen.queryByRole("alert")).toBeNull());
  expect(project).toHaveBeenCalledWith("private-project","early");
  expect(project).not.toHaveBeenCalledWith("private-project","late");
  tick("附上正文摘录");
  tick("附上人物、路线与时点");
  expect(output()).toContain("只在提前路线发生的重逢");
  expect(output()).toContain("路线 · 提前靠岸");
  expect(output()).not.toContain("延迟靠岸");
});

const forgotten:Change={...learn,value:"",ended:true,previous:"知情",phase:"after"};
const initialKnowledge={...board.world!,initial:[learn]};
it.each(["day","date"] as const)("preserves morning knowledge changes after a same-day dinner on %s", async mode => {
  const start = mode === "day" ? "3" : "2026-12-03";
  const morning = {...first, start, at:"09:00", changes:[forgotten]};
  const dinner = {...port, title:"晚宴", start, end:start, at:"18:00"};
  const night = {...event("night","夜巡",3,[learn]), start, at:"21:00"};
  const base:Board = {...board, world:initialKnowledge, clocks:[{...board.clocks[0],mode}],
    events:[morning,dinner,night]};
  const {update}=show({base,seed:{viewer:"p",route:"",moment:{eventId:"port",line:"t",phase:"before"}}});
  for (const stage of ["before","during","after"]) {
    change("创作时点阶段",stage);
    expect(known()).toContain("0");
    expect(screen.queryByText(/信号是三声/)).toBeNull();
    expect(screen.getByLabelText("参考事件").textContent).toContain("听到钟声");
    expect(screen.getByLabelText("参考事件").textContent).not.toContain("夜巡");
  }
  tick("附上人物、路线与时点");
  fireEvent.click(copy());
  await screen.findByText(/已复制到剪贴板/);
  expect(writeText.mock.calls[0][0]).not.toMatch(/信号是三声|夜巡/);
  update({...base,revision:"v2",world:board.world,events:[
    {...morning,changes:[learn]}, dinner, {...night,changes:[forgotten]},
  ]});
  expect(known()).toContain("1");
});

it("inherits a same-day end across chapters and respects explicit order without inventing a time",()=>{
  const morning = {...first, start:"3", changes:[forgotten]};
  const dinner = {...port,end:"3",relations:[{kind:"after" as const,target:first.id}]};
  const base={...board,world:initialKnowledge,events:[morning,dinner]};
  show({base,before:[{...doc,id:"previous"}],body:chapter([{...para([text("下一章")]),attrs:scene}])});
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).toContain("听到钟声");
  expect(screen.queryByText(/信号是三声/)).toBeNull();
});

it("identifies repeated event titles in evidence, checked references, descriptions and clipboard",async()=>{
  const a={...first,title:"巡逻",description:"查看城门"};
  const b={...port,title:"巡逻",description:"查看城门"};
  show({base:{...board,events:[a,b]}});
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("知情来源 · 《巡逻》 · 海历 · 第 1 天 · 发生后");
  for(const [id,day] of [[a.id,1],[b.id,3]] as const) {
    change("参考事件",id);
    pick("事件 · 巡逻 · 海历 · 第 "+day+" 天");
    fireEvent.click(screen.getByText(new RegExp("巡逻 · 海历 · 第 "+day+" 天 · 事件说明")));
  }
  change("参考事件","");
  for(const day of [1,3]){
    expect(output()).toContain("事件 · 巡逻 · 海历 · 第 "+day+" 天");
    expect(output()).toContain("巡逻 · 海历 · 第 "+day+" 天 · 事件说明\n查看城门");
  }
  pick("事件 · 巡逻 · 海历 · 第 1 天");
  expect(output()).not.toContain("事件 · 巡逻 · 海历 · 第 1 天");
  expect(output()).toContain("事件 · 巡逻 · 海历 · 第 3 天");
  fireEvent.click(copy());
  await screen.findByText(/已复制到剪贴板/);
  expect(writeText).toHaveBeenCalledWith(output());
  expect(output()).not.toMatch(/signal|port|未勾选|不能带出/);
});
it("uses a consistent local number for same-title, same-time events without exposing another clock or IDs",()=>{
  const other = {timelineId:"other",start:"47",end:"",duration:""};
  const both = {timelineId:"t",start:"1",end:"",duration:"",at:"09:00"};
  const a = {...first,title:"巡逻",id:"internal-east",changes:[],schedules:[other,both]};
  const b = {...first,title:"巡逻",id:"internal-west",schedules:[both]};
  const base:Board = {...board,events:[a,b,port],clocks:[...board.clocks,{id:"other",name:"远方",mode:"day"}]};
  show({base});
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("《巡逻》 · 海历 · 第 1 天 · 09:00 · 同名第 2 项 · 发生后");
  const list=screen.getByLabelText("参考事件");
  for (const [n,item] of [a,b].entries()) {
    change("参考事件",item.id);
    const label="巡逻 · 海历 · 第 1 天 · 09:00 · 同名第 "+(n+1)+" 项";
    expect(list.textContent).toContain(label);
    pick("事件 · "+label);
    expect(output()).toContain("事件 · "+label);
  }
  expect(output()).not.toMatch(/远方|47|internal-|未勾选/);
});

it.each(["free","custom"] as const)("excludes revoked knowledge at a later symbolic interval anchor on %s",mode=>{
  const voyage={...first,start:"离港日",end:"归港日",changes:[forgotten]};
  const home={...port,start:"次年返乡",relations:[{kind:"after" as const,target:first.id}]};
  const base={...board,world:initialKnowledge,clocks:[{...board.clocks[0],mode}],events:[voyage,home]};
  show({base,seed:{viewer:"p",route:"",moment:{eventId:port.id,line:"t",phase:"after"}}});
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).toContain("听到钟声");
  expect(screen.queryByText(/信号是三声/)).toBeNull();
});
it("flags unknown symbolic interval order without showing either the old secret or its title",()=>{
  const base:Board={...board,world:initialKnowledge,clocks:[{...board.clocks[0],mode:"free"}],
    events:[{...first,start:"首航",end:"归港",changes:[forgotten]},{...port,start:"靠岸"}]};
  show({base,seed:{viewer:"p",route:"",moment:{eventId:port.id,line:"t",phase:"after"}}});
  expect(known()).toContain("0");
  expect(screen.getByText(/部分知情依据待核对/)).toBeTruthy();
  expect(screen.getByLabelText("参考事件").textContent).not.toContain("听到钟声");
  expect(screen.queryByText(/信号是三声|秘密标题/)).toBeNull();
  expect(output()).toBe("");
});
it.each([0,130])("includes a nested interval ending before the enclosing event on a timeline with %i extra rows",extra=>{
  const events=[{...event("trip","长途航行",1),end:"10"},{...event("research","海上调查",3,[forgotten]),end:"5"},
    ...Array.from({length:extra},(_,i)=>event("extra"+i,"后来"+i,11+i))];
  show({base:{...board,world:initialKnowledge,events},seed:{viewer:"p",route:"",moment:{eventId:"trip",line:"t",phase:"after"}}});
  expect(known()).toContain("0");
  expect(screen.getByLabelText("参考事件").textContent).toContain("海上调查");
  expect(screen.queryByText(/信号是三声/)).toBeNull();
});
it("resolves a grant during a trip before the same secret is revoked at its end",()=>{
  const voyage={...event("trip","长途航行",1,[forgotten]),end:"10"};
  const events=[voyage,{...port,changes:[learn]},event("home","返乡",11)];
  show({base:{...board,events}});
  expect(known()).toContain("1");
  fireEvent.click(screen.getByText(/信号是三声/));
  expect(output()).toContain("信号是三声");
  for(const id of ["trip","home"]){
    chooseTime(id);
    expect(known()).toContain("0");
    expect(screen.queryByText(/信号是三声/)).toBeNull();
    expect(output()).toBe("");
  }
});
it.each(["day","date"] as const)("matches direct dates and event anchors for all phases of a %s interval",mode=>{
  const [start,mid,end]=mode==="date"?["2026-01-30","2026-02-01","2026-02-08"]:["1","3","10"];
  const stamp={...anchor("port").attrs.stamp,mode,eventId:"",value:mid};
  const body=chapter([{...para([{type:"timeAnchor",attrs:{stamp}},text("当日")]),attrs:scene}]);
  const base={...board,world:initialKnowledge,clocks:[{...board.clocks[0],mode}]};
  const withPhase=(phase:"before"|"during"|"after")=>({...base,revision:phase,events:[
    {...first,start,end,changes:[{...forgotten,phase}]},{...port,start:mid}]});
  const {update}=show({base:withPhase("before"),body});
  for(const phase of ["before","during","after"] as const){
    update(withPhase(phase));
    change("创作故事时点","");
    expect(known()).toContain(phase==="after"?"1":"0");
    chooseTime("port");
    expect(known()).toContain(phase==="after"?"1":"0");
  }
});
it.each([1,2])("uses the first marker after %i leading soft breaks instead of the previous paragraph's day",async n=>{
  const intro=para([anchor("home"),text("记者在港口。")]);
  const at=intro.content[1].text!.length+4;
  const body=chapter([intro,{...para([...Array.from({length:n},()=>({type:"hardBreak"})),anchor("port"),text("旅人走向码头。")]),attrs:scene}]);
  const events=[port,{...first,start:"5"},event("home","归港",7)];
  show({base:{...board,events},body,range:[at,at]});
  expect(editor.state.doc.nodeAt(at)?.type.name).toBe("hardBreak");
  expect(known()).toContain("0");
  tick("附上人物、路线与时点");
  tick("附上正文摘录");
  expect(output()).toContain("第 3 天");
  expect(output()).toContain("旅人走向码头。");
  expect(output()).not.toMatch(/第 7 天|信号是三声|记者/);
  fireEvent.click(copy());
  await screen.findByText(/已复制到剪贴板/);
  expect(writeText).toHaveBeenCalledWith(output());
});
