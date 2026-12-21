// Real production UI with deterministic in-memory Tauri responses. Rust tests
// cover the corresponding block permutation and transaction separately.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
const root = resolve("dist");
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const browser = await chromium.launch({ channel: process.env.LOREWEAVE_BROWSER || "msedge", headless: true });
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
      icon: "",
      iconColor: "",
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
    const structure = location.search === "?structure";
    const collaboration = { direct: true, directAnchors: true, world: { direct: true, initial: [], secrets: [], types: [], views: [], pending: [] } };
    let revision = 1;
    window.previews = 0;
    window.preferenceWrites = 0;
    localStorage.setItem("loreweave.theme-mode", "light");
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
            return 1;
          case "plugin:app|version":
            return appVersion;
          case "consume_initial_welcome_state":
            return false;
          case "list_projects":
            return [{ id: "p", name: "雪夜旅店" }];
          case "list_documents":
            return structuredClone(docs);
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
          case "preview_route":
            window.previews++;
            if (revision > 1) await new Promise(resolve => setTimeout(resolve, 90));
            return {
              board: await window.__TAURI_INTERNALS__.invoke("project_timeline"),
              run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
            };
          case "save_timeline":
            if (a.expectedRevision !== String(revision)) throw Error("stale preferences");
            if (a.action.type === "world") collaboration.world.direct = a.action.direct;
            else collaboration[a.action.type] = a.action.enabled;
            revision++;
            window.preferenceWrites++;
            return window.__TAURI_INTERNALS__.invoke("project_timeline");
          case "project_timeline":
            return {
              branches: structure ? {
                nodes: [{ id: "join", groupId: "inn", kind: "merge", title: "旅店会合" }],
                groups: [{ id: "inn", name: "旅店" }], links: [], overrides: [],
                routes: [{ id: "send", name: "寄信", choices: {} }],
              } : shared ? {
                nodes: [], groups: [], links: [], overrides: [],
                routes: ["send", "keep"].map(id => ({ id, name: id, choices: {} })),
              } : undefined,
              clocks: [
                { id: "main", name: "故事时间", mode: "free" },
                { id: "inn", name: "旅店时间", mode: "free" },
              ],
              events: [
                {
                  id: "knock",
                  timelineId: "inn",
                  title: "旅客敲门",
                  start: "深夜",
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
  await page.locator(".sc-side button").first().click();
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
  assert.equal(await page.locator(".sc-header,.sc-side,.sc-panel").count(), 0);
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
  await paragraph.first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("守夜人");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
  await title("将选中段落设为场景").click();
  await checkSceneFocus();
  await page.getByPlaceholder("可留空，按顺序编号").fill("自动关联");
  await paragraph.first().locator('[data-document-reference][data-target-id="d2"]').waitFor();
  await button("标记场景", page.locator(".sc-dialog")).click();
  await title("编辑场景 · 自动关联").waitFor();
  await paragraph.first().locator('[data-document-reference][data-target-id="d2"]').waitFor();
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
  assert.match(await page.locator(".sc-context strong").innerText(), /开场 · 深夜 · 旅客敲门 · 进行中/);
  await button("编辑开场时间").click();
  await page.getByText("编辑时间节点", { exact: true }).waitFor();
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
    assert.equal(await page.locator(".sc-context strong").innerText(), "开场 · " + expected);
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
  assert.deepEqual(errors, []);
  console.log(
    "Scene UI passed: create, fold, jump, inspector, POV request, preview, plan, drag, transfer, place, focus, hide and restore, narrow viewport, auto-link on blur, relation event and phase, cross-scene quote guard, quoted and shared opening anchors, divergent inheritance, project popup handoff, stable AI settings, branch add buttons and read-only relation routes.",
  );
} catch (e) {
  await photo("error");
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
