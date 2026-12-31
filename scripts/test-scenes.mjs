// Real production UI with deterministic in-memory Tauri responses. Rust tests
// cover the corresponding block permutation and transaction separately.
import { chromium } from "playwright-core";
import { testReviewAndFlags, testLocalChecks, testCreativeChecks } from "./test-review-flags.mjs";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
const root = resolve("dist");
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const browser = await chromium.launch({
  channel: process.env.LOREWEAVE_BROWSER || "msedge", headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const photo = (name) => page.screenshot({ path: resolve(tmpdir(), "loreweave-scene-" + name + ".png") });
page.on("pageerror", (e) => errors.push(String(e)));
page.setDefaultTimeout(5500);
try {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const path = resolve(root, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)));
    return url.origin === "http://127.0.0.1" && path.startsWith(root + sep)
      ? route.fulfill({ path })
      : route.abort();
  });
  await page.addInitScript((appVersion) => {
    let profile = { projectType: "novel", autoAccept: [], customName: "", brief: "", modules: {} };
    const plans = [];
    const docs = ["01　抵达旅店", "02　夜里的敲门声", "守夜人", "石桥旅店"].map((title, i) => ({
      title,
      id: "d" + i,
      kind: i < 2 ? "body" : "setting",
      icon: i < 2 ? "file-text" : i === 2 ? "user" : "map-pin",
      iconColor: "#d7d4dc",
      directoryId: null,
      sortOrder: i,
      revision: "1",
      updatedAt: "2026-12-21",
      setting:
        i < 2
          ? undefined
          : { base: i === 2 ? "character" : "place", summary: "旅店的故事", aliases: [], attributes: [] },
      content: JSON.stringify({
        type: "doc",
        content: (i === 0
          ? ["雪落在旅店的窗檐上。", "旅客松开手，一把旧钥匙落在她掌心。", "她点了点头。"]
          : ["门外传来脚步声。"]
        ).map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
      }),
    }));
    // Mirror a profile after an MCP hoverAttributes patch. Unchecked values stay off the card.
    docs[2].setting.attributes = [
      { key: "所属", value: "石桥旅店", showOnHover: true },
      { key: "随身物", value: "旧钥匙", showOnHover: true },
      { key: "秘密", value: "钥匙有两把" },
    ];
    // The time chip enables inline-size containment on the editor. An implicit
    // grid column may then shrink to zero while the sidebar looks hidden.
    const second = JSON.parse(docs[1].content);
    second.content[0].content.unshift({
      type: "timeAnchor",
      attrs: {
        stamp: {
          id: "night",
          timelineId: "inn",
          mode: "free",
          value: "深夜",
          eventId: "knock",
          phase: "during",
        },
      },
    });
    docs[1].content = JSON.stringify(second);
    const shared = location.search === "?shared";
    const routeCheck = ["?routecheck", "?selection", "?image-scope"].includes(location.search);
    const routes = [
      ["friends", "同行", "both", "stay"], ["alone", "独行", "alone", "stay"],
      ["heard", "转述", "hear", "stay"], ["open", "未决定", "", "stay"], ["quick", "匆匆赶路", "both", "skip"],
    ].map(([id, name, go, talk]) => ({id, name, choices: go ? {go, talk} : {talk}}));
    if (routeCheck) {
      localStorage.clear();
      docs[0].title = "重逢";
      docs[2].title = "旅人";
      docs[3].title = "钥匙去向";
      docs[0].content = JSON.stringify({type:"doc", content:[
        {type:"paragraph", content:[
          {type:"storyCue", attrs:{id:"explore", kind:"choice", nodeId:"go"}},
          {type:"storyCue", attrs:{id:"next", kind:"choice", nodeId:"talk", jumps:{skip:{documentId:"d0", pointId:"end"}}}},
        ]},
        {type:"paragraph", content:[{type:"text", text:"还记得我们一起走进遗迹吗？",
          marks:[{type:"storyRoute", attrs:{storyScope:{kind:"event", id:"trip"}}}]}]},
        {type:"paragraph", content:[{type:"storyCue", attrs:{id:"end", kind:"point", label:"渡口"}},
          {type:"text", text:"前方就是渡口。"}]},
      ]});
    }
    if (location.search === "?selection") {
      const local = text => ({type:"paragraph",content:[{type:"hardBreak"},{type:"text",text,
        marks:[{type:"storyRoute",attrs:{routeId:"friends"}}]},{type:"hardBreak"}]});
      docs[0].content = JSON.stringify({type:"doc", attrs:{routeId:"quick"}, content:[
        {type:"paragraph"},
        {type:"blockquote",attrs:{sceneBoundary:{id:"stay",title:"留宿",view:"limited",pov:"d2",stage:"draft"}},
          content:[local("旅人点头。")]},
        {type:"paragraph"},{type:"paragraph"},
        {type:"bulletList",content:[{type:"listItem",content:[local("她留了下来。")]}]},
      ]});
    }
    if (location.search === "?image-scope") {
      docs[0].content = JSON.stringify({type:"doc",attrs:{routeId:"quick"},content:[
        {type:"paragraph"},{type:"image",attrs:{storyScope:{kind:"routes",ids:["friends"]},
          src:"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="}},{type:"paragraph"},
      ]});
    }
    const structure = location.search === "?structure";
    const recall = location.search === "?recall";
    const collaboration = { direct: true, directAnchors: true, world: { direct: true, initial: [], secrets: [], types: [], views: [], pending: [] } };
    if (recall) {
      localStorage.clear();
      second.content[0].attrs = {sceneBoundary:{id:"memoir",title:"口述",view:"limited",pov:"d2",stage:"draft",
        storyScope:{kind:"event",id:"find"}}};
      docs[1].content = JSON.stringify(second);
      delete docs[2].setting;
      docs.push({ ...docs[1], id: "keys", kind: "flag", title: "旧钥匙", content: JSON.stringify({
        type: "doc", content: [{ type: "flagPlan", attrs: {
          id: "try-lock", title: "试开旧锁", phase: "payoff", stage: true, eventId: "knock",
        } }],
      }) });
      collaboration.world.secrets.push({id:"letter",title:"信件下落",content:"信件的内容",settingIds:[],eventIds:["find"]});
    }
    let revision = 1, pairChanges;
    let letterDay = "1";
    let parcelDay = "5";
    if (location.search === "?order") {
      localStorage.clear();
      docs[0].content = JSON.stringify({ type: "doc", content: ["letter", "bell"].map((eventId, i) => ({
        type: "paragraph", content: [
          { type: "timeAnchor", attrs: { stamp: { id: eventId, eventId, name: "故事时间", timelineId: "main",
            mode: "day", value: i ? "3" : "1", phase: "after" } } },
          { type: "text", text: i ? "钟声传遍了长街。" : "她捡起了地上的信。" },
        ],
      })) });
    }
    if (recall) window.advanceRecall = () => { revision++; };
    let routeDay = "8";
    if (routeCheck) window.changeRoute = (id, go, day) => {
      const i = routes.findIndex(r => r.id === id);
      routes[i] = {...routes[i], choices:{...routes[i].choices, go}};
      if (day) routeDay = day;
      revision++;
      window.mcpChange({payload:{projectId:"p",delta:{documentIds:[],directories:false,
        types:false,drafts:false,timeline:true,workbench:false}}});
      return revision;
    };
    window.previews = 0;
    window.preferenceWrites = 0;
    localStorage.setItem("loreweave.theme-mode", "light");
    const releaseTheme = new URLSearchParams(location.search).get("release");
    if (releaseTheme) {
      localStorage.clear();
      localStorage.setItem("loreweave.theme-mode", releaseTheme);
    }
    if (structure) {
      localStorage.clear();
      localStorage.setItem("loreweave.theme-mode", "light");
      docs[0].content = JSON.stringify({ ...JSON.parse(docs[0].content), attrs: { routeId: "send" } });
    }
    if (shared) {
      // Start a fresh fixture without the first run's active document or autosave.
      localStorage.clear();
      localStorage.setItem("loreweave.theme-mode", "dark");
      const paragraph = (id, ids, value) => ({
        type: "paragraph",
        attrs: ids.length ? { sceneBoundary: {
          id, title: id, stage: "draft", storyScope: { kind: "routes", ids },
        } } : {},
        content: [
          ...(value ? [{ type: "timeAnchor", attrs: { stamp: { id, timelineId: "main", mode: "free", value } } }] : []),
          { type: "text", text: id + "时的片段。" },
        ],
      });
      docs[0].content = JSON.stringify({ type: "doc", content: [
        paragraph("通用", [], "23:58"),
        paragraph("寄信", ["send"], "23:59"),
        paragraph("留信", ["keep"], "23:56"),
        paragraph("继承", ["send", "keep"]),
        paragraph("汇合", ["keep", "send"], "00:12"),
      ] });
    }
    if (location.search === "?creative") {
      localStorage.clear();
      docs[2].setting.custom = "";
      docs[0].content = JSON.stringify({ type:"doc",content:[{
        type:"paragraph",attrs:{sceneBoundary:{id:"entrance",title:"来客",view:"limited",pov:"d2",stage:"draft"}},
        content:[{type:"text",text:"守夜人",marks:[{type:"documentReference",attrs:{targetId:"d2"}}]},
          {type:"text",text:"拿出钥匙。"}],
      }]});
    }
    if (location.search === "?local") {
      localStorage.clear();
      const old = { type:"text", text:"旧称", marks:[{ type:"manualLink", attrs:{ targetId:"retired" } }] };
      const port = { ...old, text:"旧港" };
      const line = text => ({ type:"paragraph", content:[{ type:"text", text }, old] });
      const acrossBreak = line("第二处");
      acrossBreak.content.splice(1, 1, { ...old, text:"旧" }, { type:"hardBreak", marks:old.marks }, { ...old, text:"称" });
      docs[0].content = JSON.stringify({ type:"doc", content:[line("第一处"), acrossBreak] });
      docs[1].content = JSON.stringify({ type:"doc", content:[{
        ...line("第三处"), attrs:{ sceneBoundary:{ id:"s", title:"门口", stage:"draft", view:"limited", pov:"d3" } },
      }, { type:"paragraph", content:[
        { type:"text", text:"晚安" }, { ...old, text:"　" }, { type:"text", text:"再见" },
      ] }, { type:"paragraph", content:[
        { type:"text", text:"残留" },
        { type:"hardBreak", marks:[{ type:"documentReference", attrs:{ targetId:"retired" } }] },
        { type:"text", text:"换行" },
      ] }, { type:"paragraph", content:[
        { type:"text", text:"傍晚，" }, port, { type:"text", text:"的钟响了。阿甲在" }, port,
        { type:"text", text:"遇见了他。两人暂时离开" }, port, { type:"text", text:"。" },
      ] }, { type:"horizontalRule" }] });
      docs.push({ ...docs[2], id:"d4", title:"向导", sortOrder:4 });
    }
    window.docs = docs;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value) => {
          window.copied = value;
        },
      },
    });
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      convertFileSrc: (x) => x,
      transformCallback: (cb) => cb,
      invoke: async (name, a) => {
        switch (name) {
          case "plugin:event|listen":
            if (a.event === "loreweave-mcp-changed") window.mcpChange = a.handler;
            return 1;
          case "undo_setting_links": {
            if (a.settingId !== "late" || a.batchId !== "batch" || a.projectId !== "p") throw Error("wrong batch");
            const body = JSON.parse(docs[0].content);
            body.content[1].content[0].marks = [{ type: "ignoreReference" }];
            Object.assign(docs[0], { revision: "3", content: JSON.stringify(body) });
            return [{ ...docs[0], previousRevision: "2" }];
          }
          case "plugin:app|version":
            return releaseTheme ? "2.0.0" : appVersion;
          case "can_install_update":
            return true;
          case "plugin:opener|open_url":
            window.openedUrl = a.url;
            return;
          case "consume_initial_welcome_state":
            return false;
          case "mcp_status":
            return { settings: { enabled: false, port: 39271, projects: {} }, running: false, url: "http://127.0.0.1:39271/mcp" };
          case "mcp_history":
            return {
              items: Array.from({ length: a.offset ? 1 : 20 }, (_, i) => ({
                id: String(i + a.offset), name: "propose_memory", state: "completed", projectId: "p",
                createdAt: 1767003000 - i - a.offset, bytes: 856004, documentCount: 66,
              })),
              projectIds: ["p"], actions: ["propose_memory"], offset: a.offset, total: 21, limit: 20,
              nextOffset: a.offset ? null : 20,
            };
          case "list_projects":
            return [{ id: "p", name: "雪夜旅店" }];
          case "read_changed_documents":
            if (window.failImpactDocuments) throw Error("增量暂不可用");
            return structuredClone(docs.filter(d => a.documentIds.includes(d.id)));
          case "list_documents":
            if (window.failImpactDocuments) throw Error("正文暂不可用");
            return structuredClone(docs);
          case "read_project_document":
            return structuredClone(docs.find(d => d.id === a.documentId));
          case "list_setting_types":
          case "list_setting_type_colors":
            return {};
          case "save_library":
            profile = a.action.profile;
            window.preferenceWrites++;
          case "project_library":
            return { profile, entries: [], revision: "1" };
          case "project_workbench":
            return structuredClone({ profile, plans });
          case "inspect_passage": {
            const q = a.request;
            if (!routeCheck || q.documentId !== "d0" || q.revision !== String(revision) || q.first !== 0 || q.last !== 0 ||
              q.draft.content[1].content[0].marks[0].attrs.storyScope.id !== "trip") throw Error("wrong selection");
            return {revision:String(revision), scope:{kind:"event",id:"trip"}, source:"local", rows: routes.map(({id, choices}) => {
              const status = !choices.go ? "unknown" : choices.go === "both" ? "reached" : "blocked";
              const jump = choices.talk === "skip" ? {nodeId:"talk", optionId:"skip", documentId:"d0", targetId:"d0",
                pointId:"end", pointLabel:q.draft.content[2].content[0].attrs.label} : null;
              return {routeId:id, status, jump, reading:jump ? "jump" : {unknown:"unknown", reached:"visible", blocked:"hidden"}[status],
                evidence:[{kind:"event",eventId:"trip",status}, {kind:"node",nodeId:"together",upstream:status!=="reached",status},
                  {kind:"choice",nodeId:"go",optionId:"both",active:true,actualId:choices.go,status}]};
            })};
          }
          case "preview_route":
            window.previews++;
            if (location.search === "?local" && a.request.routeId === "stay") {
              const board = await window.__TAURI_INTERNALS__.invoke("project_timeline");
              board.events[0].schedules[1].start = "8";
              return { board, run:{ choices:{}, status:{}, events:{}, order:[], unanswered:0, reasons:{} } };
            }
            if (routeCheck) {
              if (a.request.choices) window.routePreview = {...a.request, revision};
              const {routeId} = a.request;
              const choices = {...routes.find(r => r.id === routeId)?.choices, ...a.request.choices};
              const board = await window.__TAURI_INTERNALS__.invoke("project_timeline");
              const trip = board.events.find(e => e.id === "trip");
              const override = board.branches.overrides.find(o => o.routeId === routeId);
              if (override) trip.start = override.start;
              board.events.sort((a,b) => Number(a.start) - Number(b.start));
              const together = choices.go === "both" ? "reached" : "blocked";
              if (together === "blocked") board.events = board.events.filter(e => e !== trip);
              return {board, run:{choices, status:{go:"reached",talk:"reached",together},
                events:{trip:together}, order:["go","talk","together"], unanswered:0, reasons:{}}};
            }
            if (revision > 1) await new Promise(resolve => setTimeout(resolve, 90));
            return {
              board: await window.__TAURI_INTERNALS__.invoke("project_timeline"),
              run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
            };
          case "preview_event_times": {
            const board = await window.__TAURI_INTERNALS__.invoke("project_timeline");
            if (a.expectedRevision !== board.revision) throw Error("stale timeline");
            const letter = a.event.eventId === "letter" && a.event.schedules[0];
            if (letter) window.comparedTime = letter;
            return Object.fromEntries(board.events.map(e => {
              const row = e.id === a.event.eventId ? a.event : e;
              const { timelineId, start, end, duration } = row;
              const inherited = e.id === "letter" && letter && !letter.start && a.event.relations.length;
              const conflict = letter && letter.start === "4" && (e.id === "bell" || location.search === "?outline");
              return [e.id, { relations: row.relations, timeConflict: !!conflict,
                schedules: inherited ? e.schedules : row.schedules ?? [{ timelineId, start, end, duration }] }];
            }));
          }
          case "save_timeline":
            if (location.search === "?local" && a.action.type === "save") {
              const previous = await window.__TAURI_INTERNALS__.invoke("project_timeline");
              if (a.expectedRevision !== previous.revision || a.action.event.eventId !== "pair") throw Error("unexpected pair update");
              pairChanges = a.action.event.changes;
              revision++;
              return { ...await window.__TAURI_INTERNALS__.invoke("project_timeline"), selected:"pair" };
            }
            if (a.expectedRevision !== String(revision)) throw Error("stale preferences");
            if (location.search === "?order" && a.action.type === "save") {
              const { eventId, schedules } = a.action.event;
              if (eventId === "letter") letterDay = schedules[0].start;
              else if (eventId === "parcel") parcelDay = schedules[0].start;
              else throw Error("unexpected event");
              revision++;
              return { ...await window.__TAURI_INTERNALS__.invoke("project_timeline"), selected: eventId };
            }
            if (a.action.type === "world") collaboration.world.direct = a.action.direct;
            else collaboration[a.action.type] = a.action.enabled;
            revision++;
            window.preferenceWrites++;
            return window.__TAURI_INTERNALS__.invoke("project_timeline");
          case "inspect_story": {
            const q = a.request;
            const lanes = [
              { routeId:"stay",status:"alternative",matchedId:"step1",reason:"已经过替代剧情",
                checks:[{role:"alternative",status:"reached",rule:{kind:"event",eventId:"step1"},
                  reason:"已发生",time:{timelineId:"main",start:"8"}}] },
              { routeId:"leave",status:"missing",reason:"未经过关键事件，也没有匹配的替代或放弃记录" },
            ];
            return {revision:"1",items:[],incomplete:[],finished:[],lanes:q.inspection === "keyStory" &&
              q.eventId === "step0" && q.alternativeIds?.[0] === "step1" ? lanes.filter(l => !q.routeId || q.routeId === l.routeId) : []};
          }
          case "project_timeline":
            if (location.search === "?creative") {
              if (window.failCheckTimeline) throw Error("时间线暂不可用");
              if (window.delayImpact) {
                window.delayImpact = false;
                await new Promise(resolve => { window.resumeImpact = resolve; });
              }
              const events = ["取钥匙","借备用钥匙","拒绝取钥匙","到店"].map((title,i) => ({
                title,id:"step"+i,importance:"major",progress:"written",timelineId:"main",start:String(i+1),
                end:"",duration:"",tags:[],sources:[],relations:[],documentIds:[],memoryIds:[],
                people:i === 0 ? ["守夜人"] : [],participantIds:i === 0 ? ["d2"] : [],
              }));
              return {revision:"1",selected:"",events,views:[],pending:[],clocks:[{id:"main",name:"旅程",mode:"day"}],
                branches:{groups:[{id:"g",name:"旅店"}],links:[],overrides:[],
                  nodes:events.map(e=>({id:"node"+e.id,kind:"event",eventId:e.id,groupId:"g",title:e.title})),
                  routes:[{id:"stay",name:"留宿",choices:{}},{id:"leave",name:"继续赶路",choices:{}}]}};
            }
            if (location.search === "?local") {
              const base = { timelineId:"main", start:"1", end:"", duration:"", progress:"written",
                sources:[], tags:[], relations:[], memoryIds:[], documentIds:[] };
              return { revision:String(revision + (window.leftParty ? 3 : window.routeRemoved ? 2 : window.clockRemoved ? 1 : 0)),
                branches:window.routeRemoved ? undefined : { groups:[], links:[], nodes:[], overrides:[],
                  routes:[{ id:"stay", name:"留下", choices:{} }] },
                clocks:[{ id:"main", name:"故事时间", mode:"day" },
                  { id:"past", name:"旅途", mode:"day" },
                  ...(window.clockRemoved ? [] : [{ id:"spare", name:"备用", mode:"day" }])],
                selected:"", views:[], pending:[], direct:false, events:[
                  { ...base, id:"pair", title:"共同巡夜", people:["守夜人","向导"], participantIds:["d2",window.leftParty ? "" : "d4"],
                    schedules:[{ timelineId:"main", start:"1", end:"", duration:"" },
                      { timelineId:"past", start:"3", end:"", duration:"" }],
                    changes:pairChanges ?? [{ id:"ally", kind:"relation", subject:"d4", target:"d2", value:"信赖" }] },
                  { ...base, id:"mention", title:"读向导的档案", people:["守夜人"], participantIds:["d2"], documentIds:["d4"],
                    timelineId:"past", start:"9", changes:[{ id:"ally", kind:"relation", subject:"d4", target:"d2", value:"决裂" }] },
                  ...(window.conflictingMoment ? [
                    { ...base, id:"rain", title:"暴雨", start:"2", people:[], timeConflict:true },
                    { ...base, id:"shelter", title:"避雨", start:"5", people:[], timeConflict:true,
                      changes:[{ id:"state", kind:"attribute", subject:"d3", name:"状态", value:"避雨" }] },
                  ] : []),
                ] };
            }
            if (location.search === "?outline" || location.search === "?order") {
              const reverse = location.search === "?order";
              const slot = { timelineId: "main", start: "3", at: "09:30", end: "", duration: "" };
              const timed = day => ({ ...slot, revision: "v1", progress: "idea", people: [], tags: [], sources: [], documentIds: [], memoryIds: [],
                ...(reverse && Number(day) > 3 ? { timeConflict: true, timeConflictLines: ["main"] } : {}) });
              const base = timed(letterDay);
              return { clocks: [{ id: "main", name: "故事时间", mode: "day" }], revision: String(revision),
                selected: "", pending: [], views: [], direct: false, events: [
                  { ...base, id: "bell", title: "钟声响起", schedules: [slot],
                    relations: reverse ? [{ kind: "after", target: "letter" }] : [] },
                  { ...base, id: "letter", title: "捡到信", start: reverse ? letterDay : "3", revision: String(revision),
                    schedules: [reverse ? { ...slot, start: letterDay } : { ...slot, inheritedFrom: "bell" }],
                    relations: reverse ? [] : [{ kind: "same", target: "bell" }] },
                  ...(reverse ? [
                    { ...timed(parcelDay), id: "parcel", title: "寄出包裹", start: parcelDay,
                      schedules: [{ ...slot, start: parcelDay }], relations: [{ kind: "before", target: "arrival" }] },
                    { ...timed(parcelDay), id: "arrival", title: "包裹送达", schedules: [slot], relations: [] },
                  ] : []),
                ] };
            }
            if (recall) {
              window.recallLoaded = true;
              if (window.delayRecall) await new Promise(resolve => { window.resumeRecall = resolve; });
            }
            return {
              branches: routeCheck ? {
                groups: [{id:"g", name:"远行"}], routes:structuredClone(routes), links:[{from:"go",optionId:"both",to:"together"}],
                overrides:[{routeId:"friends",eventId:"trip",timelineId:"inn",start:routeDay}],
                nodes: [
                  {groupId:"g",id:"go",kind:"choice",title:"如何探索",options:[
                    {id:"both",label:"结伴"},{id:"alone",label:"独自前往"},{id:"hear",label:"听人转述"}]},
                  {groupId:"g",id:"together",kind:"event",eventId:"trip"},
                  {groupId:"g",id:"talk",kind:"choice",title:"是否叙旧",options:[
                    {id:"stay",label:"留下"},{id:"skip",label:"赶路"}]},
                ],
              } : structure ? {
                nodes: [{ id: "join", groupId: "inn", kind: "merge", title: "旅店会合" }],
                groups: [{ id: "inn", name: "旅店" }], links: [], overrides: [],
                routes: [{ id: "send", name: "寄信", choices: {} }],
              } : shared ? {
                nodes: [], groups: [], links: [], overrides: [],
                routes: ["send", "keep"].map(id => ({ id, name: id, choices: {} })),
              } : undefined,
              clocks: [
                { id: "main", name: "故事时间", mode: "free" },
                { id: "inn", name: "旅店时间", mode: routeCheck ? "day" : "free" },
              ],
              events: [
                ...(routeCheck ? [{
                  id:"notice", title:"告知去向", timelineId:"inn", start:"5", end:"", duration:"", progress:"written",
                  people:[], tags:[], relations:[], sources:[], documentIds:[], memoryIds:[],
                  changes:[{id:"key",kind:"knowledge",subject:"d2",target:"d3",value:"知情",phase:"after"}],
                }] : []),
                ...(recall && revision > 1 ? [{
                  id: "find", title: "捡到信件", timelineId: "inn", start: "傍晚", end:"", duration:"",
                  progress: "written", people: [], tags: [], relations: [], documentIds: [], memoryIds: [],
                  sources: [{role:"recall", documentId:"d1", sourceRevision:"1", excerpt:"门外传来脚步声。", state:"current", position:0}],
                }] : []),
                {
                  id: routeCheck ? "trip" : "knock",
                  ...(recall ? { changes: [{id:"k",kind:"knowledge",subject:"d2",target:"letter",value:"知情",phase:"during"}] } : {}),
                  timelineId: "inn",
                  title: routeCheck ? "共同进入遗迹" : "旅客敲门",
                  start: routeCheck ? "3" : "深夜",
                  end: "",
                  duration: "",
                  progress: "idea",
                  people: [],
                  tags: [],
                  relations: [],
                  sources: [],
                  documentIds: [],
                  memoryIds: [],
                },
              ],
              pending: [],
              views: [],
              ...structuredClone(collaboration),
              revision: String(revision),
              selected: "",
            };
          case "project_reviews":
            return { threads: [], checked: 0 };
          case "save_document_versioned": {
            const d = docs.find((x) => x.id === a.document.id);
            if (d.revision !== a.document.revision) throw Error("stale");
            Object.assign(d, a.document, { revision: String(+d.revision + 1) });
            return structuredClone(d);
          }
          case "save_scene_changes": {
            const { before, after } = a.plan || {};
            if (before)
              plans.splice(
                plans.findIndex((s) => s.id === before.id),
                1,
              );
            if (after) plans.push(after);
            const roots = Object.fromEntries(docs.map((d) => [d.id, JSON.parse(d.content)]));
            return structuredClone(
              a.changes.map((ch) => {
                const d = docs.find((x) => x.id === ch.id);
                if (d.revision !== ch.revision) throw Error("stale");
                const content = ch.blocks.map((b) => {
                  const block = b.source
                    ? structuredClone(roots[b.source].content[b.index])
                    : { type: "paragraph" };
                  block.attrs = { ...block.attrs, sceneBoundary: b.boundary };
                  return block;
                });
                return Object.assign(d, {
                  content: JSON.stringify({ ...roots[d.id], content }),
                  revision: String(+d.revision + 1),
                });
              }),
            );
          }
          default:
            return [];
        }
      },
    };
  }, version);
  await page.goto("http://127.0.0.1");
  const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
  const title = (t) => page.getByTitle(t, { exact: true });
  const paragraph = page.locator(".ProseMirror p");
  // Native selectionchange can arrive after the next keyboard command.
  // Let the editor observe the caret before extending the selection.
  async function endOfParagraph(target) {
    await target.click();
    await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror"));
    await page.keyboard.press("End");
    await page.waitForFunction(() => {
      const selection = document.activeElement?.editor?.state.selection;
      return selection?.empty && selection.$from.parentOffset === selection.$from.parent.content.size;
    });
  }
  async function checkInspectorAlignment() {
    await page.locator(".sc-panel .sc-add").waitFor();
    await page.locator(".story-panel .story-add").waitFor();
    const [scene, time] = await page.evaluate(() => [".sc-panel > .sc-row", ".story-panel > .story-row"].map(selector => {
      const row = document.querySelector(selector);
      return [row.querySelector("b").getBoundingClientRect().left, row.lastElementChild.getBoundingClientRect().right];
    }));
    assert.deepEqual(scene, time, "Scene and time headings and actions share the same edges");
  }
  async function checkSceneFocus() {
    const field = page.getByPlaceholder("可留空，按顺序编号");
    await field.waitFor();
    const visible = await field.evaluate(el => {
      const scroller = el.closest(".sc-fields");
      const left = scroller.getBoundingClientRect().left + scroller.clientLeft;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return el.matches(":focus-visible") && ring > 0 && rect.left - ring >= left &&
        rect.right + ring <= left + scroller.clientWidth && scroller.scrollWidth === scroller.clientWidth;
    });
    assert.ok(visible, "The focused scene field fits inside the scrollable area, including its outline");
  }
  await paragraph.nth(0).click();
  await checkInspectorAlignment();
  await button("标记场景").click();
  await checkSceneFocus();
  await photo("scene-focus");
  await page.getByPlaceholder("可留空，按顺序编号").fill("雪夜来客");
  await page.getByLabel("主要地点", { exact: true }).selectOption("d3");
  await page.getByRole("combobox", { name: "叙事视角" }).selectOption("limited");
  await page.getByLabel("限知人物", { exact: true }).selectOption("d2");
  await page.getByPlaceholder("这一场发生了什么？").fill("来客在门口停步，守夜人认出了钥匙。");
  await photo("form");
  await button("标记场景", page.locator(".sc-dialog")).click();
  await page.locator(".sc-header").waitFor();
  await paragraph.nth(2).click();
  await button("标记场景").click();
  await page.getByPlaceholder("可留空，按顺序编号").fill("留宿");
  await button("标记场景", page.locator(".sc-dialog")).click();
  await title("折叠场景").first().click();
  assert.equal(await page.locator(".sc-folded").count(), 2);
  await title("展开场景").click();
  const disclosure = page.locator(".sc-toggle").first();
  assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".sc-side").count(), 0);
  assert.equal(await disclosure.getAttribute("title"), "共 2 个场景");
  const firstRow = await disclosure.boundingBox();
  const secondRow = await page.locator('[data-document-id="d1"]').first().boundingBox();
  assert.ok(secondRow.y - firstRow.y < 40, "Scene count must not consume another line");
  await page.locator(".sidebar nav").screenshot({ path: resolve(tmpdir(), "loreweave-scene-directory.png") });
  await disclosure.click();
  assert.equal(await disclosure.getAttribute("aria-expanded"), "true");
  await button("雪夜来客", page.locator(".sc-side")).click();
  await page.locator(".sc-more").click();
  assert.equal(await button("本文事件 ›").isVisible(), false);
  await photo("editor");
  await button("请求本场视角审阅 ↗").click();
  await page.getByText("雪夜来客 · 第 1 至 2 段 · 守夜人的限知视角").waitFor();
  await button("复制审阅请求").click();
  const prompt = await page.evaluate(() => window.copied);
  assert.match(prompt, /第 1 至 2 个顶层内容块/);
  assert.match(prompt, /限知人物 ID d2/);
  assert.match(prompt, /不提交 completed/);
  await button("关闭审阅中心").click();
  await button("全文资料").click();
  await button("本文事件 ›").waitFor();
  await button("◉ 预览").click();
  await page.locator(".sc-header button:disabled").first().waitFor();
  await button("✎ 编辑").click();
  await title("编辑场景 · 雪夜来客").waitFor();
  await button("场景板").click();
  await button("新建计划").click();
  await page.getByPlaceholder("可留空，按顺序编号").fill("清晨的信");
  await button("保存计划").click();
  await title("安排位置 · 清晨的信").waitFor();
  await page.getByRole("button", { name: /全部场景/ }).click();
  await photo("board");
  const sceneCards = page.locator(".sc-tile").filter({ hasText: "写作中" });
  await sceneCards.nth(1).dragTo(sceneCards.first());
  await button("确认移动").click();
  await page.getByText("场景已移动。", { exact: false }).waitFor();
  assert.match(await sceneCards.first().innerText(), /留宿/);
  assert.equal(
    await page.evaluate(() => JSON.parse(window.docs[0].content).content[0].content[0].text),
    "她点了点头。",
  );
  await title("安排位置 · 留宿").click();
  await page.getByLabel("目标正文", { exact: true }).selectOption("d1");
  await button("确认移动").click();
  await page.getByText("场景已移动。", { exact: false }).waitFor();
  await page.locator(".sc-card-main").filter({ hasText: "留宿" }).click();
  await page.locator(".ProseMirror").getByText("她点了点头。").waitFor();
  assert.equal(await page.locator(".ProseMirror").getByText("雪落", { exact: false }).count(), 0);
  await button("场景板").click();
  await page
    .getByRole("button", { name: /待安排/ })
    .first()
    .click();
  await title("安排位置 · 清晨的信").click();
  await button("确认安排").click();
  await page.locator(".sc-card-main").filter({ hasText: "清晨的信" }).click();
  await page.locator(".sc-header").filter({ hasText: "清晨的信" }).waitFor();
  async function enterFocus() {
    const editor = page.locator(".workbench > .editor");
    await title("专注写作").click();
    assert.equal(await page.locator(".sidebar").isVisible(), false);
    assert.equal(await page.locator(".inspector").isVisible(), false);
    const box = await editor.boundingBox();
    assert.ok(
      box && box.x === 0 && box.width === page.viewportSize().width,
      "Focused editor must fill the viewport: " + JSON.stringify(box),
    );
    await title("退出专注写作 (Esc)").click({ trial: true });
    await page.locator(".ProseMirror").getByText("她点了点头。", { exact: true }).waitFor();
  }
  await page.locator(".story-chip").waitFor();
  await enterFocus();
  await photo("focus");
  await paragraph.last().click();
  await page.keyboard.insertText("天亮了。");
  await page.keyboard.press("Escape");
  await page.locator(".sidebar").waitFor();
  await page.locator(".inspector").waitFor();
  await page.locator(".ProseMirror").getByText("天亮了。").waitFor();
  await button("工作台设置").click();
  await page.locator(".lw-layout").getByText("剧情结构", { exact: true }).click();
  await photo("setup");
  await button("应用布局").click();
  await button("剧情结构").waitFor({ state: "hidden" });
  const toggleScenes = async () => {
    await button("工作台设置").click();
    await page.locator(".lw-layout").getByText("场景板", { exact: true }).click();
    await button("应用布局").click();
  };
  await toggleScenes();
  await button("场景板").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".sc-header,.sc-side,.sc-toggle,.sc-panel").count(), 0);
  await toggleScenes();
  await page.locator(".sc-header").filter({ hasText: "清晨的信" }).waitFor();
  await page.locator(".sc-side").first().waitFor();
  await page.setViewportSize({ width: 1000, height: 700 });
  await title("收起信息栏").click();
  await button("◉ 预览").click();
  await enterFocus();
  await title("退出专注写作 (Esc)").click();
  await page.locator(".sidebar").waitFor();
  assert.equal(await page.locator(".inspector").isVisible(), false);
  await title("显示信息栏").click();
  await button("✎ 编辑").click();
  await button("场景板").click();
  await page.locator(".sc-tile").first().waitFor();
  await photo("narrow");
  assert.ok(await page.locator(".sc-main").evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  await title("关闭场景板").click();
  // Move focus straight into the form while the setting name is still
  // pending auto-linking, without a prior blur or debounce wait.
  await endOfParagraph(paragraph.first());
  await page.keyboard.insertText("守夜人");
  for (let i = 1; i <= 3; i++) {
    await page.keyboard.press("Shift+ArrowLeft");
    await page.waitForFunction(n => window.getSelection()?.toString() === "守夜人".slice(-n), i);
  }
  await title("将选中段落设为场景").click();
  await checkSceneFocus();
  await page.getByPlaceholder("可留空，按顺序编号").fill("自动关联");
  await paragraph.first().locator('[data-document-reference][data-target-id="d2"]').waitFor();
  await button("标记场景", page.locator(".sc-dialog")).click();
  await title("编辑场景 · 自动关联").waitFor();
  await paragraph.first().locator('[data-document-reference][data-target-id="d2"]').hover();
  const keeper = page.getByRole("tooltip").filter({ hasText: "守夜人" });
  await keeper.getByText("旧钥匙", { exact: true }).waitFor();
  assert.deepEqual(await keeper.locator("dt").allTextContents(), ["所属", "随身物"]);
  assert.deepEqual(await keeper.locator("dd").allTextContents(), ["石桥旅店", "旧钥匙"]);
  assert.ok(!(await keeper.textContent()).includes("钥匙有两把"));
  await keeper.screenshot({ path: resolve(tmpdir(), "loreweave-scene-hover-attributes.png") });
  await paragraph.first().click();
  await page.keyboard.press("End");
  await button("关系中心").click();
  await page.getByLabel("关系时间线", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("关系时间线", { exact: true }).inputValue(), "inn");
  assert.equal(await page.getByLabel("查看时点", { exact: true }).inputValue(), "knock");
  assert.equal(await page.getByLabel("查看阶段", { exact: true }).inputValue(), "during");
  await button("关闭关系中心").click();
  await paragraph.first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  assert.ok(await title("选区跨越场景边界，请分段设置引用").isDisabled());
  await paragraph.first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await title("引用块").click();
  await page.locator(".ProseMirror blockquote [data-time-id=night]").first().waitFor();
  await page.locator(".sc-more").click();
  assert.match(await page.locator(".sc-context > strong").innerText(), /开场 · 深夜 · 旅客敲门 · 进行中/);
  await button("编辑开场时间").click();
  await page.getByText("编辑时间节点", { exact: true }).waitFor();
  await page.goto("http://127.0.0.1/?recall");
  // The timeline opens with a newer source than the body. Hold the body
  // refresh until we have observed the pending state following a single click.
  await page.waitForFunction(() => window.recallLoaded);
  await page.evaluate(() => window.advanceRecall());
  await button("时间线").click();
  await page.locator(".tl-card").filter({ hasText: "捡到信件" }).first().click();
  await page.evaluate(() => { window.delayRecall = true; });
  await button("核对这段").click();
  await page.getByText(/正在同步回忆来源/).waitFor();
  assert.equal(await page.getByText(/请重新关联原文/).count(), 0);
  await page.evaluate(() => { window.delayRecall = false; window.resumeRecall(); });
  await page.locator(".sc-pov").getByText(/尚未填写人物资料/).waitFor();
  await page.locator(".sc-pov").getByText(/所述事件 · 捡到信件/).waitFor();
  assert.equal(await page.getByText(/请重新关联原文/).count(), 0);
  assert.ok(await button("请求本场视角审阅 ↗").isDisabled());
  const original = await page.evaluate(() => window.docs[1].content);
  // Simulate an intervening edit to the same setting. A failed save must
  // leave the draft open, and cancelling must keep the chapter in place.
  await button("查看设定 ↗").click();
  await page.getByLabel(/主类型/).selectOption("character");
  const summary = page.getByPlaceholder("用一两句话介绍这项设定");
  await summary.fill("第一次填写");
  await page.evaluate(() => { window.docs[2].revision = "2"; });
  await button("保存设定").click();
  await page.locator(".lw-profile-dialog").getByText(/stale/).waitFor();
  assert.equal(await summary.inputValue(), "第一次填写");
  await button("×", page.locator(".lw-profile-dialog header")).click();
  await page.locator(".lw-profile-dialog").waitFor({ state: "detached" });
  await page.locator(".sc-pov").getByText(/所述事件 · 捡到信件/).waitFor();
  assert.equal(await page.evaluate(() => window.docs[2].setting), undefined);
  assert.equal(await page.evaluate(() => window.docs[1].content), original);
  await button("查看设定 ↗").click();
  await page.getByLabel(/主类型/).selectOption("character");
  await summary.fill("旅店的守夜人");
  await button("保存设定").click();
  await page.locator(".sc-pov").getByText("已知情", {exact:true}).waitFor();
  await page.locator(".sc-pov").getByText(/讲述时点 · 深夜 · 旅客敲门 · 进行中/).waitFor();
  assert.equal(await page.evaluate(() => window.previews), 0);
  await page.locator(".sc-pov").getByText(/依据 · 旅客敲门 · 进行中/).waitFor();
  assert.ok(await button("请求本场视角审阅 ↗").isEnabled());
  assert.equal(await page.evaluate(() => window.docs[1].content), original);
  assert.equal(await page.evaluate(() => window.docs[2].setting.base), "character");
  assert.equal(await page.evaluate(() => window.docs[2].revision), "3");
  console.log("Delayed revision, cross-chapter recall, legacy POV conflict, cancel, repair and knowledge evidence passed.");
  await photo("perspective");
  await button("准备创作资料 ↗").click();
  const writing = page.locator(".writing-context");
  assert.equal(await writing.getByLabel("创作视角人物").inputValue(), "d2");
  await writing.getByText(/人物已知与来源 · 1/).click();
  await writing.getByText(/信件的内容/).click();
  await writing.getByLabel("附上人物、路线与时点").check();
  const knowledge = await writing.getByLabel("创作资料复制预览").inputValue();
  assert.match(knowledge, /旅客敲门 · 进行中[\s\S]+信件的内容[\s\S]+知情来源 · 《旅客敲门》 · 进行中/);
  assert.doesNotMatch(knowledge, /信件下落|门外传来脚步声/);
  await button("关闭审阅中心").click();
  assert.equal(await page.evaluate(() => window.docs[1].content), original);
  await page.locator(".sc-pov").getByText(/依据 · 旅客敲门 · 进行中/).click();
  await button("编辑", page.locator(".tl-panel")).click();
  await page.locator(".tl-editor").getByLabel("开始", { exact: true }).fill("次日清晨");
  await page.getByRole("button", { name: /预览修改影响/ }).click();
  const impact = page.getByLabel("修改影响预览");
  await impact.getByRole("button", { name: "伏笔计划 1" }).click();
  await impact.getByText(/旧钥匙.*试开旧锁/).waitFor();
  await impact.getByText("阶段回收计划关联本事件").waitFor();
  assert.equal(await impact.getByText(/原文 · 02/).count(), 0);
  await impact.getByRole("button", { name: /全部/ }).click();
  await impact.getByText(/原文 · 02.*第 1 段/).click();
  await impact.getByText("门外传来脚步声。", { exact: true }).waitFor();
  await impact.getByText(/随本事件移动/).waitFor();
  await impact.getByText(/讲述时点跟随本事件.*次日清晨/).waitFor();
  assert.equal(await impact.locator("details").filter({hasText:"门外传来脚步声。"}).count(), 1);
  assert.ok(await impact.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const previousSize = page.viewportSize();
  await page.setViewportSize({ width: 1340, height: 1100 });
  await photo("impact");
  await page.setViewportSize(previousSize);
  const eventName = page.locator(".tl-editor").getByLabel("事件名称");
  await eventName.fill("旅客到达");
  await impact.getByText(/讲述时点跟随本事件.*次日清晨.*旅客到达/).waitFor();
  await impact.getByRole("button", { name: /收起修改影响/ }).click();
  await eventName.fill("客人抵达");
  await impact.getByRole("button", { name: /预览修改影响/ }).click();
  await impact.getByText(/原文 · 02.*第 1 段/).click();
  await impact.getByText(/讲述时点跟随本事件.*次日清晨.*客人抵达/).waitFor();
  assert.equal(await impact.getByText(/旅客敲门|旅客到达/).count(), 0);
  // Another client links a scene in an uncited chapter, without changing
  // the timeline revision or any existing source. Keep the in-flight draft.
  await page.evaluate(() => {
    const doc = window.docs[0];
    const body = JSON.parse(doc.content);
    body.content[0].attrs = { sceneBoundary: { id: "arrival", title: "到店", stage: "draft", events: ["knock"] } };
    Object.assign(doc, { revision: "2", content: JSON.stringify(body) });
    window.mcpChange({ payload: { projectId: "p", delta: { documentIds: [doc.id], directories: false,
      types: false, drafts: false, timeline: false, workbench: false } } });
  });
  await impact.getByText(/预览依据已更新/).waitFor();
  const saveEvent = button("保存事件", page.locator(".tl-editor"));
  assert.ok(await saveEvent.isDisabled());
  await impact.getByRole("button", { name: /重新比较/ }).click();
  await impact.getByText(/场景「到店」计划关联本事件/).waitFor();
  assert.ok(await saveEvent.isEnabled());
  assert.equal(await page.locator(".tl-editor").getByLabel("开始", { exact: true }).inputValue(), "次日清晨");
  const progress = page.locator(".tl-editor").getByLabel("创作进度");
  await progress.selectOption("discarded");
  assert.ok(await saveEvent.isDisabled());
  await impact.getByRole("button", { name: /重新比较/ }).click();
  await impact.getByText(/原文 · 02.*第 1 段/).click();
  await impact.getByText(/讲述时点.*废弃.*失效/).waitFor();
  assert.equal(await impact.getByText(/随本事件移动|讲述时点跟随本事件/).count(), 0);
  await progress.selectOption("idea");
  await page.locator(".tl-editor").getByLabel("移除时间安排 旅店时间").click();
  await impact.getByRole("button", { name: /重新比较/ }).click();
  await impact.getByText(/原文 · 02.*第 1 段/).click();
  await impact.getByText(/讲述时点.*移除.*不可用/).waitFor();
  assert.equal(await impact.getByText(/随本事件移动|讲述时点跟随本事件/).count(), 0);
  await button("取消", page.locator(".tl-editor")).click();
  assert.equal(await page.evaluate(() => window.docs[1].content), original);
  assert.equal(await page.evaluate(() => window.preferenceWrites), 0);
  console.log("Event edit impact, live rename, stale scene refresh, draft time, discard, removal and cancel without writes passed.");
  await page.goto("http://127.0.0.1/?outline");
  await button("时间线").click();
  const editLetter = async () => {
    await page.locator(".tl-card").filter({ hasText: "捡到信" }).first().click();
    await button("编辑", page.locator(".tl-panel")).click();
  };
  const editor = page.locator(".tl-editor");
  const day = editor.getByLabel("开始（第几天）");
  await editLetter();
  await editor.getByText(/随「钟声响起」同时发生/).waitFor();
  await editor.getByText(/父事件与先后关系/).click();
  await editor.getByLabel("移除关系").click();
  assert.equal(await day.inputValue(), "");
  assert.equal(await editor.getByLabel("时刻（可选）").inputValue(), "");
  assert.equal(await editor.locator(".pl-inherited").count(), 0);
  const placement = editor.getByLabel("同日位置");
  assert.deepEqual(await placement.evaluate(select => Array.from(select.options)
    .filter(o => o.value === "first" || o.value === "last").map(o => o.matches(":disabled"))), [true, true]);
  await placement.press("ArrowDown");
  assert.equal(await placement.inputValue(), "before");
  await button("取消", editor).click();
  await editLetter();
  await placement.selectOption("last");
  await editor.getByRole("button", { name: /预览修改影响/ }).click();
  await impact.getByText(/移至末尾.*随「钟声响起」/).waitFor();
  const compared = await page.evaluate(() => window.comparedTime);
  assert.deepEqual([compared.start, compared.at, compared.position], ["", "", "last"]);
  await button("取消", editor).click();
  await editLetter();
  await day.fill("4");
  await editor.getByRole("button", { name: /预览修改影响/ }).click();
  await impact.getByText("时间冲突", { exact: true }).waitFor();
  assert.ok(await saveEvent.isEnabled());
  assert.equal(await impact.getByText(/原文 ·/).count(), 0);
  await button("取消", editor).click();
  assert.equal(await page.evaluate(() => window.preferenceWrites), 0);
  console.log("Unlinking an inherited date and advisory conflict without prose anchors passed.");
  await page.goto("http://127.0.0.1/?order");
  const checkOrderAnchor = async (text, expected) => {
    await page.locator(".ProseMirror").getByText(text).click();
    await page.locator(".story-chip strong").filter({ hasText: expected }).waitFor();
  };
  await checkOrderAnchor("她捡起了地上的信。", "第 1 天");
  await button("时间线").click();
  await editLetter();
  await day.fill("4");
  await editor.getByRole("button", { name: /预览修改影响/ }).click();
  await impact.getByText("时间冲突", { exact: true }).waitFor();
  assert.ok(await saveEvent.isEnabled());
  await saveEvent.click();
  const conflictNotice = page.locator(".tl-detail .tl-alert").filter({ hasText: "时间冲突 · 故事时间" });
  await conflictNotice.waitFor();
  assert.equal(await page.locator(".tl-detail h2").innerText(), "捡到信");
  await page.locator(".tl-card").filter({ hasText: "钟声响起" }).first().click();
  await conflictNotice.waitFor();
  assert.equal(await page.locator(".tl-detail h2").innerText(), "钟声响起");
  await button("关闭时间线").click();
  await checkOrderAnchor("她捡起了地上的信。", "关联事件存在时间冲突");
  await checkOrderAnchor("钟声传遍了长街。", "关联事件存在时间冲突");
  await button("时间线").click();
  await button("事件库").click();
  await button("时间待核对 4").click();
  await editLetter();
  await day.fill("2");
  await impact.getByRole("button", { name: /预览修改影响/ }).click();
  await impact.getByRole("button", { name: /收起修改影响/ }).waitFor();
  assert.equal(await impact.getByText("时间冲突", { exact: true }).count(), 0);
  await saveEvent.click();
  await editor.waitFor({ state: "detached" });
  await page.locator(".tl-detail h2").filter({ hasText: "寄出包裹" }).waitFor();
  assert.equal(await button("时间待核对 2").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".pl-library-row").count(), 2);
  await button("编辑", page.locator(".tl-panel")).click();
  await day.fill("1");
  await saveEvent.click();
  await page.getByText("当前筛选范围内没有时间冲突").waitFor();
  assert.equal(await button("时间待核对 0").getAttribute("aria-pressed"), "true");
  await button("全部事件 4").click();
  await page.locator('.pl-library-row [data-event="letter"]').click();
  await page.locator(".tl-detail h2").filter({ hasText: "捡到信" }).waitFor();
  assert.equal(await conflictNotice.count(), 0);
  await button("关闭时间线").click();
  await checkOrderAnchor("她捡起了地上的信。", "第 2 天");
  await checkOrderAnchor("钟声传遍了长街。", "第 3 天");
  console.log("Inherited sorting, saved warnings, consecutive repairs in the filtered library and both body anchors passed.");
  // Home and End select a visual line. Keep the labelled quote on one line
  // after the preceding narrow-window checks, then restore the test viewport.
  const viewport = page.viewportSize();
  await page.setViewportSize({width:1440,height:900});
  await page.goto("http://127.0.0.1/?routecheck");
  // Wait for the board and its inline decoration before selecting the text.
  const quoteLine = paragraph.filter({ hasText: "还记得我们一起走进遗迹吗？" });
  await quoteLine.locator(".route-label").waitFor({state:"attached"});
  await page.evaluate(() => document.fonts.ready);
  const quote = quoteLine.locator("[data-story-route]");
  await endOfParagraph(quote);
  await page.keyboard.press("Shift+Home");
  await page.waitForFunction(() => window.getSelection()?.toString().trim() === "还记得我们一起走进遗迹吗？");
  await title("核对所选原文的剧情路线").click();
  const check = page.getByRole("dialog", {name:"路线核对"});
  await button("全部路线 5", check).waitFor();
  assert.equal(await check.locator("blockquote").innerText(), "还记得我们一起走进遗迹吗？");
  assert.deepEqual(await check.locator(".rc-row summary span:nth-child(3)").allTextContents(),
    ["可读到","未显示","未显示","待确定","跳过"]);
  await check.getByText("转述", {exact:true}).click();
  await check.getByText(/需要「结伴」，实际选择「听人转述」/).waitFor();
  const inspected = check.locator(".rc-row[open]");
  assert.equal(await inspected.locator(".rc-evidence").count(), 2);
  assert.ok(await button("查看节点", inspected).isVisible());
  assert.ok(await button("查看事件", inspected).isVisible());
  await check.screenshot({path:resolve(tmpdir(), "loreweave-route-check.png"), animations:"disabled"});
  await page.setViewportSize({width:530, height:690});
  assert.ok(await check.locator(".rc-main").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize(viewport);
  await button("跳过 1", check).click();
  await check.getByText("匆匆赶路").click();
  await check.locator(".rc-jump").filter({hasText:"跳至《重逢》中的「渡口」"}).waitFor();
  await button("待确定 1", check).click();
  assert.equal(await check.locator("summary b").innerText(), "未决定");
  await page.keyboard.press("Escape");
  await check.waitFor({state:"detached"});
  await quote.click();
  const scopeMenu = page.locator(".body-route");
  await page.keyboard.press("End");
  await scopeMenu.locator("summary").filter({hasText:"跟随 · 共同进入遗迹"}).waitFor();
  if (!(await scopeMenu.evaluate(el => el.open))) await scopeMenu.locator("summary").click();
  await button("路线核对", scopeMenu).click();
  await check.getByText("同行", {exact:true}).click();
  await button("查看事件", inspected).click();
  await page.locator(".tl-detail h2").filter({hasText:"共同进入遗迹"}).waitFor();
  await button("关闭时间线").click();
  await quote.click();
  if (!(await scopeMenu.evaluate(el => el.open))) await scopeMenu.locator("summary").click();
  await button("路线核对", scopeMenu).click();
  await check.getByText("同行", {exact:true}).click();
  await button("查看节点", inspected).click();
  const routeDialog = page.getByRole("dialog", {name:"剧情结构"});
  const routeChoice = routeDialog.getByLabel("切换路线", {exact:true});
  const learned = routeDialog.getByText(/旅人.*知情.*钥匙去向/);
  await learned.waitFor();
  assert.equal(await routeChoice.inputValue(), "friends");
  await routeDialog.getByText("本路线有独立时间", {exact:true}).waitFor();
  await routeDialog.getByText(/^8\s*· 0 处原文/).waitFor();
  await routeDialog.getByText("本路线有独立时间", {exact:true}).click();
  const dayField = routeDialog.getByLabel("开始", {exact:true});
  await dayField.fill("12");
  const unrelated = await page.evaluate(() => window.changeRoute("alone", "hear"));
  await page.waitForFunction(revision => window.routePreview?.revision === revision, unrelated);
  await learned.waitFor();
  assert.ok(await dayField.isVisible());
  assert.equal(await dayField.inputValue(), "12");
  await page.evaluate(() => window.changeRoute("friends", "both", "10"));
  await routeDialog.getByRole("alert").filter({hasText:"10"}).waitFor();
  assert.equal(await dayField.inputValue(), "12");
  assert.ok(await button("仅应用于此路线", routeDialog).isDisabled());
  await button("采用最新时间", routeDialog).click();
  assert.equal(await dayField.inputValue(), "10");
  await page.evaluate(() => window.changeRoute("friends", "alone"));
  await routeDialog.getByText(/^本路线无可用时间/).waitFor();
  assert.equal(await routeChoice.inputValue(), "friends");
  assert.equal(await page.evaluate(() => window.routePreview.choices.go), "alone");
  assert.equal(await learned.count(), 0);
  assert.equal(await routeDialog.getByText("本路线有独立时间", {exact:true}).count(), 0);
  await routeChoice.selectOption("quick");
  await routeDialog.getByText(/^3\s*· 0 处原文/).waitFor();
  assert.equal(await learned.count(), 0);
  await title("关闭剧情结构").click();
  await quote.click();
  if (!(await scopeMenu.evaluate(el => el.open))) await scopeMenu.locator("summary").click();
  await button("路线核对", scopeMenu).click();
  await check.getByText("转述", {exact:true}).click();
  await check.getByTitle("在剧情结构中查看「如何探索」").filter({visible:true}).click();
  await page.locator('.br-answer [aria-pressed="true"]').filter({hasText:"听人转述"}).waitFor();
  assert.equal(await page.getByLabel("切换路线", {exact:true}).inputValue(), "heard");
  await page.waitForFunction(() => window.routePreview?.routeId === "heard");
  assert.deepEqual(await page.evaluate(() => window.routePreview.choices), {go:"hear", talk:"stay"});
  await button("结伴", page.locator(".br-answer").filter({hasText:"如何探索"})).click();
  assert.equal(await page.getByLabel("切换路线", {exact:true}).inputValue(), "");
  await page.waitForFunction(() => !window.routePreview?.routeId && window.routePreview?.choices?.go === "both");
  const changed = await page.evaluate(() => window.changeRoute("heard", "alone"));
  await page.waitForFunction(revision => window.routePreview?.revision === revision, changed);
  assert.equal(await routeChoice.inputValue(), "");
  assert.deepEqual(await page.evaluate(() => window.routePreview.choices), {go:"both",talk:"stay"});
  await title("关闭剧情结构").click();
  await quote.waitFor();
  console.log("Passage inspection from the selection and sidebar, route evidence, jumps and branching preview passed.");
  await page.goto("http://127.0.0.1/?selection");
  const firstLine = paragraph.filter({hasText:"旅人点头。"});
  await firstLine.locator(".route-label").waitFor({state:"attached"});
  await firstLine.locator("[data-story-route]").click();
  await page.keyboard.press("Control+a");
  await page.waitForFunction(() => {
    const text = window.getSelection()?.toString();
    return text?.includes("旅人点头。") && text.includes("她留了下来。");
  });
  await scopeMenu.locator("summary").filter({hasText:"剧情路线 · 同行"}).waitFor();
  assert.equal(await scopeMenu.getByLabel("局部剧情路线").inputValue(), "friends");
  await button("本场资料").click();
  await page.locator(".sc-pov .sc-lane strong").filter({hasText:"同行"}).waitFor();
  assert.equal(await page.locator(".sc-pov").getByText(/选区含不同路线/).count(), 0);
  await page.goto("http://127.0.0.1/?image-scope");
  await page.locator(".ProseMirror .route-label").waitFor({state:"attached"});
  await paragraph.first().click();
  await page.keyboard.press("Control+a");
  await scopeMenu.locator("summary").filter({hasText:"剧情路线 · 同行"}).waitFor();
  if (!(await scopeMenu.evaluate(el => el.open))) await scopeMenu.locator("summary").click();
  await button("多条路线、事件与条件", scopeMenu).click();
  assert.ok(await page.getByRole("checkbox",{name:"同行"}).isChecked());
  assert.ok(await button("应用范围").isEnabled());
  console.log("Route time drafts and concurrent changes, temporary choices, Ctrl+A across soft breaks, quotes, blank lines, lists and image scopes passed.");
  await page.goto("http://127.0.0.1/?shared");
  await page.locator(".project-select").click();
  await page.getByPlaceholder("搜索项目").fill("雪");
  await title("项目管理").click();
  await page.locator(".project-management-menu").getByText("新建项目").click();
  assert.equal(await page.locator(".project-options, .project-management-menu").count(), 0);
  assert.ok(await page.getByPlaceholder("项目名称").evaluate(el => el === document.activeElement));
  await button("取消").click();
  await checkInspectorAlignment();
  for (const [name, expected] of [["继承", "时间因路线而异"], ["寄信", "23:59"], ["留信", "23:56"], ["汇合", "00:12"]]) {
    await page.locator(".ProseMirror").getByText(name + "时的片段。").click();
    await page.locator(".story-chip strong").filter({ hasText: expected }).waitFor();
    assert.equal(await page.locator(".story-line b").first().innerText(), expected);
    await page.getByText("本场资料", { exact: true }).click();
    assert.equal(await page.locator(".sc-context > strong").innerText(), "开场 · " + expected);
  }
  assert.match(await page.locator(".story-line .story-end").innerText(), /按各路线恢复/);
  await photo("shared");
  await checkInspectorAlignment();
  // A saved collaboration switch changes the board revision even though the
  // same two routes still share the 00:12 anchor. Observe intermediate frames.
  await page.evaluate(() => {
    const inspector = document.querySelector(".inspector");
    const read = () => [inspector.innerText, inspector.scrollTop, document.querySelector(".story-chip")?.textContent].join("|");
    const before = read();
    window.flashes = [];
    window.watchInspector = new MutationObserver(() => {
      if (read() !== before) window.flashes.push(read());
    });
    window.watchInspector.observe(inspector, { childList: true, subtree: true, characterData: true });
  });
  const previews = await page.evaluate(() => window.previews);
  const modal = page.locator("dialog[open]");
  await button("项目记忆").click();
  await button("项目设置", modal).click();
  for (const name of ["文档摘要", "关键事件", "待解决问题"]) await modal.getByLabel(name, { exact: true }).check();
  await button("保存项目设置", modal).click();
  await page.waitForFunction(() => window.preferenceWrites === 1);
  await modal.getByTitle("关闭", { exact: true }).click();
  await button("时间线").click();
  await title("管理时间线与 AI 设置").click();
  await modal.getByLabel(/直接插入正文时间节点/).uncheck();
  await page.waitForFunction(() => window.preferenceWrites === 2);
  await modal.getByLabel(/直接写入正式事件/).uncheck();
  await page.waitForFunction(() => window.preferenceWrites === 3);
  await button("关闭时间线").click();
  await button("关系中心").click();
  await button("管理", modal).click();
  await modal.getByLabel(/直接写入设定变化/).uncheck();
  await page.waitForFunction(() => window.preferenceWrites === 4);
  await button("关闭关系中心").click();
  await button("关闭关系中心").click();
  // The paused timeline must accept another change after editing relations.
  await button("时间线").click();
  await modal.getByLabel(/直接写入正式事件/).check();
  await page.waitForFunction(() => window.preferenceWrites === 5);
  await button("关闭时间线").click();
  const frames = await page.evaluate(() => {
    window.watchInspector.disconnect();
    return [...new Set(window.flashes)];
  });
  assert.deepEqual(frames, [], "Document information must remain stable while editing AI collaboration settings");
  assert.equal(await page.evaluate(() => window.previews), previews, "Settings changes do not invalidate chapter route previews");
  await button("编辑开场时间").click();
  await page.locator('dialog input[value="00:12"]').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1/?structure");
  await page.locator(".body-route summary").filter({ hasText: "寄信" }).waitFor();
  await button("剧情结构").click();
  const plus = button("在旅店会合后添加节点");
  // A clipped button still reports its full bounding box. Hit-test both halves
  // of the circle, then actually click beyond the node's right border.
  for (const zoom of ["100%", "120%", "83%"]) {
    if (zoom !== "100%") {
      await title("适应画布").click();
      await title(zoom === "120%" ? "放大" : "缩小").click();
    }
    await page.locator(".br-tools").getByText(zoom, { exact: true }).waitFor();
    await plus.waitFor();
    if (zoom === "100%") await photo("branch-add");
    const points = await plus.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return [0.15, 0.85].map(fraction => {
        const x = rect.left + rect.width * fraction, y = rect.top + rect.height / 2;
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
      });
    });
    assert.ok(points.every(p => p.hit), "Both sides of the add button must be clickable at " + zoom);
    await page.mouse.click(points[1].x, points[1].y);
    await page.locator(".br-submit").getByText("取消", { exact: true }).click();
  }
  await title("关闭剧情结构").click();
  await button("关系中心").click();
  const route = modal.getByLabel("按剧情路线查看");
  await modal.getByText(/正在查看路线状态/).waitFor();
  assert.equal(await route.inputValue(), "send");
  const addInitial = modal.getByRole("button", { name: /添加初始资料/ });
  assert.ok(await addInitial.isDisabled());
  await route.selectOption("");
  assert.ok(await addInitial.isEnabled());
  assert.equal(await modal.getByText(/切回全部路线|请选择「全部路线」/).count(), 0);
  await addInitial.click();
  await modal.getByText("添加初始资料", { exact: true }).waitFor();
  // Test the desktop UI against isolated data in both themes.
  for (const theme of ["light", "dark"]) {
    await page.goto("http://127.0.0.1/" + (theme === "dark" ? "?shared" : "?structure"));
    await title("更改文档图标").click();
    const picker = page.getByRole("dialog", { name: "选择图标" });
    assert.equal(await picker.getByRole("radio").count(), 16);
    assert.equal(await picker.locator(".lw-icon-grid button").count(), 224);
    await picker.screenshot({ path: resolve(tmpdir(), "loreweave-scene-picker-" + theme + ".png"), animations: "disabled" });
    await picker.getByRole("textbox").fill("王冠");
    await button("王冠", picker).click();
    await picker.getByLabel("金色", { exact: true }).check();
    await page.locator(".document-icon-trigger .lucide-crown").waitFor();
    await page.waitForFunction(() => window.docs[0].icon === "crown" && window.docs[0].iconColor === "#f2d56b");
    await button("恢复默认", picker).click();
    await page.locator(".document-icon-trigger .lucide-file-text").waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await button("时间线").click();
    await title("管理时间线与 AI 设置").click();
    await button("编辑时间线「故事时间」").click();
    const palette = page.getByRole("radiogroup", { name: "时间节点颜色" });
    await palette.getByLabel("金色", { exact: true }).check();
    const swatches = await palette.locator("label > span").evaluateAll(nodes =>
      nodes.map(n => getComputedStyle(n).backgroundColor));
    assert.equal(new Set(swatches).size, 9);
    assert.equal(swatches.includes("rgba(0, 0, 0, 0)"), false);
    await page.locator(".tl-clock-editor").screenshot({ path: resolve(tmpdir(), "loreweave-scene-swatches-" + theme + ".png") });
    await page.reload();
    await title("项目管理").click();
    await page.locator(".project-management-menu").getByText("应用设置").click();
    await button("AI 功能").click();
    const history = page.getByRole("region", { name: "恢复记录列表" });
    await history.scrollIntoViewIfNeeded();
    assert.ok(await history.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= 400));
    await page.locator(".settings-panel").evaluate(el => el.scrollTop = el.scrollHeight);
    await history.locator("..").screenshot({ path: resolve(tmpdir(), "loreweave-scene-history-" + theme + ".png") });
    await history.hover();
    await page.mouse.wheel(0, 420);
    await page.waitForFunction(() => document.querySelector(".mcp-history-list").scrollTop > 0);
    await button("下一页").click();
    await page.getByText("共 21 条 · 第 2 / 2 页").waitFor();
    assert.equal(await history.locator(".mcp-record").count(), 1);
    assert.equal(await history.evaluate(el => el.scrollTop), 0);
    await button("上一页").click();
    await page.getByText("共 21 条 · 第 1 / 2 页").waitFor();
    assert.equal(await history.evaluate(el => el.scrollTop), 0);
  }
  await testLocalChecks(page);
  await testCreativeChecks(page, photo);
  await testReviewAndFlags(page);
  // A remote backfill while reading an old chapter should refresh its marks
  // and let the author undo only that batch from the visible notification.
  await page.goto("http://127.0.0.1/?structure");
  await paragraph.last().waitFor();
  await page.waitForFunction(() => typeof window.mcpChange === "function");
  await page.evaluate(() => {
    const docs = window.docs;
    docs.push({ ...docs[2], id: "late", title: "旅客" });
    const body = JSON.parse(docs[0].content);
    const text = body.content[1].content[0].text;
    body.content[1].content = [
      { type: "text", text: text.slice(0, 2), marks: [{ type: "documentReference", attrs: { targetId: "late" } }] },
      { type: "text", text: text.slice(2) },
    ];
    Object.assign(docs[0], { revision: "2", content: JSON.stringify(body) });
    const notify = documentIds => ({ projectId: "p", delta: { documentIds, directories: false, types: false, drafts: false, timeline: false, workbench: false } });
    window.mcpChange({ payload: notify([docs[0].id]) });
    window.mcpChange({ payload: { ...notify(["late"]), autoLinks: {
      batchId: "batch", settingId: "late", title: "旅客", documentCount: 1, occurrences: 1,
    } } });
  });
  await page.locator('.tiptap [data-document-reference][data-target-id="late"]').waitFor();
  const notice = page.locator(".setting-link-notice");
  assert.match(await notice.innerText(), /1 篇正文.*旅客.*1 处/);
  await button("撤销本次关联", notice).click({ trial: true });
  await page.screenshot({ path: resolve(tmpdir(), "loreweave-scene-setting-links.png"), animations: "disabled" });
  await button("撤销本次关联", notice).click();
  await notice.waitFor({ state: "detached" });
  assert.equal(await page.locator(".tiptap [data-ignore-reference]").innerText(), "旅客");
  assert.equal(await paragraph.nth(1).innerText(), "旅客松开手，一把旧钥匙落在她掌心。");
  // No Enter, blur or focus change between typing and inspecting the reference.
  await page.goto("http://127.0.0.1/?structure");
  await paragraph.last().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("守夜人");
  assert.equal(await paragraph.last().locator('[data-document-reference]').count(), 0);
  await page.keyboard.insertText("敲了门。");
  await paragraph.last().locator('[data-document-reference][data-target-id="d2"]').waitFor();
  assert.ok(await paragraph.last().evaluate(p => p.closest(".ProseMirror") === document.activeElement));
  // Render the real release Markdown in the update dialog without contacting GitHub.
  await page.route("https://api.github.com/repos/husterhyx/Loreweave/releases/latest", route => route.fulfill({
    json: {
      tag_name: "v2.0.1", name: "Loreweave v2.0.1", published_at: "2026-12-22T00:00:00Z",
      html_url: "https://github.com/husterhyx/Loreweave/releases/tag/v2.0.1",
      body: readFileSync("docs/releases/2.0.1.md", "utf8"), assets: [{ name: "latest.json" }],
    },
  }));
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize(theme === "light" ? { width: 1440, height: 900 } : { width: 900, height: 600 });
    const url = "http://127.0.0.1/?release=" + theme;
    await page.goto(url);
    const dialog = page.getByRole("dialog", { name: "发现新版本 2.0.1" });
    const notes = dialog.getByRole("region", { name: "更新说明" });
    await notes.getByRole("heading", { name: "以后如何升级" }).waitFor();
    assert.ok(await notes.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    assert.ok(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
    await dialog.screenshot({ path: resolve(tmpdir(), "loreweave-scene-update-" + theme + ".png") });
    await notes.getByRole("link", { name: "帮助项目备份" }).click();
    assert.match(await page.evaluate(() => window.openedUrl), /Loreweave-help-2\.0\.1\.loreweave$/);
    assert.equal(page.url(), url);
    await notes.locator("li").last().scrollIntoViewIfNeeded();
    assert.ok(await notes.evaluate(el => el.scrollTop > 0));
    assert.ok(await dialog.getByRole("button", { name: "下载并验证" }).isEnabled());
    await dialog.getByRole("button", { name: "稍后再说" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.locator(".ProseMirror").getByText("雪落在旅店的窗檐上。").click();
    await page.getByRole("button", { name: /审阅中心/ }).first().click();
    const panel = page.getByRole("dialog", { name: "审阅中心" });
    await button("创作资料", panel).click();
    assert.ok(await button("复制创作资料", panel).isDisabled());
    await panel.getByLabel("本次创作要求").fill("给三条建议。");
    await panel.getByLabel("创作视角人物").selectOption("d2");
    await panel.getByLabel("创作故事时点").selectOption(JSON.stringify(["knock","inn"]));
    await panel.getByLabel("附上正文摘录").check();
    await panel.getByLabel("附上人物、路线与时点").check();
    await panel.getByText("参考设定与事件", { exact: true }).click();
    await panel.getByLabel("参考设定", { exact: true }).selectOption("d2");
    await panel.getByText("设定 · 守夜人", { exact: true }).click();
    const output = panel.getByLabel("创作资料复制预览");
    assert.match(await output.inputValue(), /旅客敲门[\s\S]+雪落在旅店/);
    await panel.getByLabel("这段留给我写，不附原文").check();
    await panel.getByLabel(/作者预留说明/).fill("开门后的第一句话由我写。");
    const preview = await output.inputValue();
    assert.doesNotMatch(preview, /雪落在旅店|旅店的故事|旧钥匙|钥匙有两把/);
    assert.match(preview, /开门后的第一句话由我写。[\s\S]+不要代写[\s\S]+设定 · 守夜人/);
    const reviewBounds = await panel.boundingBox();
    const header = panel.locator(":scope > header");
    for (const name of ["批注与建议", /^本地检查/, "路线检查", "综合对照", "请求 AI 审阅", "创作资料"]) {
      const view = button(name, header);
      await view.click();
      assert.equal(await view.getAttribute("aria-pressed"), "true");
      assert.deepEqual(await panel.boundingBox(), reviewBounds, "Review dialog moved or resized on " + name);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        "Review content must scroll inside its panel on " + name);
    }
    assert.equal(await output.inputValue(), preview);
    await button("复制创作资料", panel).click();
    assert.equal(await page.evaluate(() => window.copied), preview);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await panel.screenshot({ path: resolve(tmpdir(), "loreweave-scene-writing-" + theme + ".png") });
    await button("关闭审阅中心", panel).click();
    await page.getByRole("button", { name: /审阅中心/ }).first().click();
    await button("创作资料", panel).click();
    assert.ok(await button("复制创作资料", panel).isDisabled());
    assert.equal(await panel.getByLabel("本次创作要求").inputValue(), "");
    await button("关闭审阅中心", panel).click();
  }
  console.log("Writing context passed in both themes, including exact clipboard text and author reservations.");
  assert.deepEqual(errors, []);
  console.log(
    "Scene UI passed: create, fold, jump, inspector, POV request, preview, plan, drag, transfer, place, focus, hide and restore, narrow viewport, auto-link on punctuation and blur, MCP backfill and undo, selected hover attributes, relation event and phase, cross-scene quote guard, quoted and shared opening anchors, divergent inheritance, project popup handoff, stable AI settings, branch add buttons and read-only relation routes, compact chapter rows, icon autosave, two-theme palettes, paged recovery, memory review handoff, per-marker payoff stages, inline plan counts, exact Flag jumps and two-theme release notes.",
  );
} catch (e) {
  await photo("error");
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
