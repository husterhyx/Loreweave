// Production UI + synthetic IPC, no access to the desktop app or network.
import { chromium } from "playwright-core";
import { resolve, sep } from "node:path";
import assert from "node:assert/strict";
const root = resolve("dist");
const channel = process.env.LOREWEAVE_BROWSER || "msedge";
const browser = await chromium.launch({ channel, headless: true });
try {
  for (const [name, n, people, len] of [
    ["novel", 1000, 1000, 30],
    ["game", 3000, 2000, 7],
  ]) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const origin = "http://127.0.0.1";
    await p.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const file = resolve(
        root,
        url.pathname === "/"
          ? "index.html"
          : decodeURIComponent(url.pathname.slice(1)),
      );
      if (url.origin !== origin || !file.startsWith(root + sep))
        return route.abort();
      await route.fulfill({ path: file });
    });
    await p.addInitScript(
      ({ n, people, len }) => {
        const text = "雪夜里有一个灯塔。".repeat(12).slice(0, 100);
        const docs = Array.from({ length: n + people }, (_, i) => ({
          id: "d" + i,
          title: i < n ? "第" + (i + 1) + "章" : "人物" + i,
          kind: i < n ? "body" : "setting",
          content: JSON.stringify({
            type: "doc",
            content: Array.from({ length: i < n ? len : 1 }, () => ({
              type: "paragraph",
              content: [{ type: "text", text }],
            })),
          }),
          icon: "",
          iconColor: "",
          directoryId: null,
          sortOrder: i,
          revision: "1",
          updatedAt: "2026-12-19",
        }));
        window.stored = [];
        window.events = {};
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
        window.__TAURI_INTERNALS__ = {
          metadata: {
            currentWindow: { label: "main" },
            currentWebview: { label: "main" },
          },
          convertFileSrc: (x) => x,
          transformCallback: (cb) => cb,
          invoke: async (name, a) => {
            if (name === "plugin:event|listen") {
              events[a.event] = a.handler;
              return 1;
            }
            if (name === "plugin:window|destroy") {
              window.closedCleanly = true;
              return;
            }
            if (name === "list_projects")
              return [{ id: "demo", name: "雪夜旅店" }];
            if (name === "list_documents") {
              window.opened = performance.now();
              return structuredClone(docs);
            }
            if (name === "read_project_document") {
              const doc = docs.find((d) => d.id === a.documentId);
              if (doc?.kind === "setting" && doc.revision === "1") {
                // Simulate an external change the sidebar has not received yet.
                doc.revision = "2";
                doc.content = JSON.stringify({
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "外部补写的正文" }],
                    },
                  ],
                });
                doc.setting = {
                  base: "character",
                  custom: "",
                  aliases: [],
                  attributes: [],
                  summary: "旧简介",
                };
              }
              return structuredClone(doc);
            }
            if (name === "consume_initial_welcome_state") return false;
            if (name === "project_reviews") return { threads: [], checked: 0 };
            if (name === "project_timeline")
              return {
                clocks: [{ id: "main", name: "故事时间", mode: "free" }],
                events: [],
                pending: [],
                views: [],
                direct: false,
                revision: "1",
                selected: "",
              };
            if (name === "list_setting_type_colors" || name === "list_setting_types") return {};
            if (name === "import_remote_image") {
              await new Promise(resolve => window.imageLoads.push(resolve));
              return { id: new URL(a.url).pathname.slice(1), path: document.createElement("canvas").toDataURL() };
            }
            if (name === "copy_project_image") {
              window.copiedAsset = a;
              return { id: "own", path: document.createElement("canvas").toDataURL() };
            }
            if (name === "import_image_bytes") {
              window.imageByteLengths?.push(a.bytes.length);
              if (window.imageLoads) await new Promise(resolve => { window.imageLoads.push(resolve); });
              return { id: "portrait", path: "data:image/png;base64," + btoa(String.fromCharCode(...a.bytes)) };
            }
            if (name === "save_recovery_draft") {
              const index = stored.findIndex(d => d.id === a.document.id);
              if (index < 0 || stored[index].revision !== a.document.revision) throw Error("VERSION_CONFLICT");
              stored[index] = { ...a.document, revision: String(Number(a.document.revision) + 1) };
              return structuredClone(stored[index]);
            }
            if (name === "plugin:app|version") return "1.14.0";
            if (name === "list_recovery_drafts") return structuredClone(stored.filter(d => d.id === "copy"));
            if (name === "create_recovery_copy") {
              if (window.failCopy) throw Error("副本写入失败");
              const copy = { ...a.document, id: "copy", kind: "note", recovery: { kind: a.document.kind, detached: false } };
              stored.push(copy);
              return a.projectId;
            }
            if (name === "promote_recovery_draft") {
              window.promoted = a;
              const { recovery, ...doc } = stored.find(d => d.id === a.documentId);
              return { ...doc, id: "published", kind: recovery.kind, ...a.profile };
            }
            if (name === "reorder_documents") {
              const byId = new Map(docs.map(d => [d.id, d]));
              await new Promise(resolve => { window.finishSort = resolve; });
              const changes = [];
              a.documentIds.forEach((id, sortOrder) => {
                const doc = byId.get(id);
                if (a.expectedRevisions[id] !== doc.revision) throw Error("VERSION_CONFLICT");
                if (doc.sortOrder === sortOrder) return;
                const revision = String(Number(doc.revision) + 1);
                changes.push({ id, previousRevision: doc.revision, revision, directoryId: null, sortOrder });
                Object.assign(doc, { sortOrder, revision });
              });
              return changes;
            }
            if (name === "save_document_versioned") {
              if (window.conflictSave) throw Error("VERSION_CONFLICT");
              if (window.failSave) throw Error("测试写入失败");
              await new Promise((resolve) => setTimeout(resolve, 40));
              stored.push(a.document);
              const saved = {
                ...a.document,
                revision: String(Number(a.document.revision) + 1),
              };
              docs[docs.findIndex((d) => d.id === saved.id)] = saved;
              return structuredClone(saved);
            }
            if (name === "project_health")
              return {
                documents: docs.length,
                images: 0,
                references: 0,
                issues: [],
                total: 0,
                indexDiff: 0,
              };
            return [];
          },
        };
      },
      { n, people, len },
    );
    await p.goto(origin);
    const ed = p.locator(".ProseMirror[contenteditable=true]").first();
    await ed.waitFor();
    const openMs = await p.evaluate(() =>
      Math.round(performance.now() - window.opened),
    );
    await ed.locator("p").first().click();
    await p.waitForTimeout(180);
    const { times, switches } = await p.evaluate(async () => {
      const sleep = () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      let times = [],
        switches = [];
      const el = document.querySelector(".ProseMirror[contenteditable=true]");
      el.focus();
      for (let k = 0; k < 20; k++) {
        const s = performance.now();
        const applied = document.execCommand("insertText", false, "月");
        const count = () => el.textContent.match(/月/g)?.length || 0;
        const wrote = count();
        await sleep();
        if (!applied || count() !== k + 1)
          throw Error(
            JSON.stringify({
              applied,
              wrote,
              after: count(),
              k,
              focused: el === document.activeElement,
            }),
          );
        times.push(Math.round(performance.now() - s));
      }
      for (let k = 1; k <= 12; k++) {
        const s = performance.now();
        document.querySelector('[data-document-id="d' + (k % 4) + '"]').click();
        await sleep();
        switches.push(Math.round(performance.now() - s));
      }
      return { times, switches };
    });
    const p95 = (xs) =>
      xs.sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1];
    console.log(name, {
      openMs,
      inputP95: p95(times),
      revisitP95: p95(switches.slice(3)),
      switchP95: p95(switches),
    });
    await p.waitForFunction(() =>
      stored.some(
        (d) => d.id === "d0" && d.content.match(/月/g)?.length === 20,
      ),
    );
    assert.equal(
      await p.evaluate(() =>
        stored.some((d) => d.id !== "d0" && d.content.includes("月")),
      ),
      false,
    );
    if (name === "novel") {
      await p.evaluate(() => {
        window.failSave = true;
      });
      await ed.locator("p").first().click();
      await p.keyboard.insertText("排序前的正文");
      const first = p.locator('[data-document-id="d0"]');
      await first.hover();
      await first
        .locator(".drag-handle")
        .dragTo(p.locator('[data-document-id="d1"]'));
      await p.locator(".save-state").filter({ hasText: "排序失败" }).waitFor();
      assert.match(await ed.innerText(), /排序前的正文/);
      await p.evaluate(() => {
        window.failSave = false;
      });
      await ed.locator("p").last().click();
      await p.keyboard.insertText("排序后接着写");
      await p.waitForFunction(() =>
        stored.some(
          (d) =>
            d.id === "d0" &&
            d.content.includes("排序前的正文") &&
            d.content.includes("排序后接着写"),
        ),
      );
      console.log("已验证拖动排序保存失败后继续输入，前后两次修改均已保存");

      const beforeSort = await p.evaluate(() => stored.at(-1).revision);
      await first.hover();
      await first.locator(".drag-handle").dragTo(p.locator('[data-document-id="d1"]'));
      await p.waitForFunction(() => !!window.finishSort);
      await ed.locator("p").last().click();
      await p.keyboard.insertText("排序时继续输入");
      // Hold the response past the default automatic save delay.
      await p.waitForTimeout(750);
      assert.equal(await p.evaluate(() => stored.some(d => d.content.includes("排序时继续输入"))), false);
      await p.evaluate(() => window.finishSort());
      await p.waitForFunction(() => stored.at(-1).content.includes("排序时继续输入"));
      const afterSort = await p.evaluate(() => stored.at(-1));
      assert.equal(afterSort.id, "d0");
      assert.equal(afterSort.sortOrder, 1);
      assert.equal(Number(afterSort.revision), Number(beforeSort) + 2);
      console.log("已验证排序等待期间连续输入，自动保存使用排序后的版本");

      const profileId = "d" + n;
      await p.locator('[data-document-id="' + profileId + '"]').click();
      await p.locator(".lw-summary button").click();
      await p.getByLabel(/^简短介绍/).fill("改后的简介");
      await p.getByRole("button", { name: "保存设定" }).click();
      await p.locator(".lw-profile-dialog").waitFor({ state: "hidden" });
      assert.equal(await ed.innerText(), "外部补写的正文");
      await ed.locator("p").first().click();
      await p.keyboard.press("End");
      await p.keyboard.insertText("接着写");
      await p.waitForFunction(
        (id) =>
          stored.some(
            (d) =>
              d.id === id &&
              d.revision === "3" &&
              d.setting.summary === "改后的简介" &&
              d.content.includes("外部补写的正文接着写"),
          ),
        profileId,
      );
      console.log("已验证保存设定资料后续写使用同一版本的最新正文");
    }
    const last = p.locator('[data-document-id="d' + (n - 1) + '"]');
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await p.locator('[data-document-id="d' + (n - 1) + '"].active').waitFor();
    await p.getByTitle("项目管理").click();
    await p.getByText("项目健康检查").first().click();
    await p.getByText("未发现存储问题").waitFor();
    console.log("已核对写入内容、切章和项目健康检查");
    await p.reload();
    await ed.waitFor();
    await ed.locator("p").first().click();
    await p.keyboard.insertText("未保存的雪夜");
    await p.waitForFunction(() =>
      Object.keys(localStorage).some((k) =>
        k.startsWith("loreweave-draft-v1:"),
      ),
    );
    await p.reload();
    await p.getByText("对照正文").click();
    await p
      .locator(".lw-safety")
      .getByRole("button", { name: "恢复草稿", exact: true })
      .click();
    await p.waitForFunction(() =>
      stored.some((d) => d.content.includes("未保存的雪夜")),
    );
    console.log("已验证重载后恢复草稿");
    if (name === "novel") {
      await ed.waitFor();
      await ed.locator("p").first().click();
      const fillStorage = () =>
        p.evaluate(() => {
          // Fill only this temporary browser context, leaving less than 1 KiB.
          let step = 65536;
          for (let i = 0; step >= 1024 && i < 500; i++) {
            try {
              localStorage.setItem("quota-" + i, "x".repeat(step));
            } catch (error) {
              if (error.name !== "QuotaExceededError") throw error;
              step /= 2;
            }
          }
          if (step >= 1024)
            throw Error("Could not simulate storage exhaustion");
          return window.opened;
        });
      const opened = await fillStorage();
      await p.evaluate(() => {
        window.conflictSave = true;
      });
      await p.keyboard.insertText("不能丢的草稿");
      const warning = p
        .getByRole("alert")
        .filter({ hasText: "仅保留在当前窗口" });
      await warning.waitFor();
      const retry = p.getByRole("button", { name: "重试暂存并读取最新版本" });
      await retry.click();
      await p
        .getByText("本机暂存失败，已保留当前窗口中的修改", { exact: true })
        .waitFor();
      assert.equal(await p.evaluate(() => window.opened), opened);
      assert.match(await p.getByLabel("冲突草稿").inputValue(), /不能丢的草稿/);
      await p.evaluate(async () => {
        const event = "tauri://close-requested";
        await window.events[event]({ event, id: 3 });
        if (window.closedCleanly) throw Error("Window closed on conflict");
        for (const k of Object.keys(localStorage))
          if (k.startsWith("quota-")) localStorage.removeItem(k);
      });
      await retry.click();
      await warning.waitFor({ state: "hidden" });
      await p.waitForFunction((opened) => window.opened > opened, opened);
      await p.waitForFunction(() => {
        const text = document.querySelector(
          ".ProseMirror[contenteditable=true]",
        )?.textContent;
        return text?.includes("未保存的雪夜") && !text.includes("不能丢的草稿");
      });
      await p.reload();
      await p.getByText("对照正文").click();
      await p
        .locator(".lw-safety")
        .getByText(/不能丢的草稿/)
        .first()
        .waitFor();
      // Reload recreates the original fixture with a different revision.
      // An in-place restore must be unavailable, but a copy is safe.
      await p.getByRole("button", { name: "另存草稿…" }).click();
      await p.evaluate(() => { window.failCopy = true; });
      await p.getByRole("button", { name: "保存为草稿副本" }).click();
      await p.getByRole("alert").filter({ hasText: "保存草稿副本失败" }).waitFor();
      assert.equal(await p.evaluate(() => stored.length), 0);
      assert.match(await p.getByLabel("冲突草稿").inputValue(), /不能丢的草稿/);
      await p.evaluate(() => { window.failCopy = false; });
      await p.getByRole("button", { name: "保存为草稿副本" }).click();
      await p.waitForFunction(() =>
        stored.some(
          (d) => d.id === "copy" && d.content.includes("不能丢的草稿"),
        ),
      );
      await p.getByLabel("冲突草稿").waitFor({ state: "hidden" });
      assert.equal(await p.evaluate(() => stored.length), 1);
      const drafts = p.getByLabel("恢复草稿", { exact: true });
      await drafts.locator("button").click();
      const banner = p.locator(".lw-recovery-banner");
      await banner.getByText("转为正式正文").waitFor();
      assert.match(await ed.innerText(), /不能丢的草稿/);
      assert.equal(await p.locator('[data-document-id="copy"]').count(), 0);
      await p.getByText("◉ 预览", { exact: true }).click();
      assert.match(await p.locator(".rich-editor.is-preview .ProseMirror").innerText(), /不能丢的草稿/);
      assert.equal(await p.getByLabel("正文连续阅读").count(), 0);
      await p.getByText("✎ 编辑", { exact: true }).click();
      await banner.getByText("转为正式正文").click();
      await p.getByText("继续核对").click();
      await p.locator('[data-document-id="d0"]').click();
      await p.locator('[data-document-id="d0"].active').waitFor();
      assert.equal(
        await p.evaluate(() => stored.some((d) => d.id !== "copy")),
        false,
      );
      console.log(
        "已验证实际暂存空间耗尽、版本冲突、阻止重载和关窗、释放空间后另存副本",
      );

      // Older setting copies have a rich-text body and no structured profile.
      await p.evaluate(() => {
        stored[0].recovery.kind = "setting";
        stored[0].title = "旧版设定草稿";
        const event = "loreweave-mcp-changed";
        window.events[event]({ event, payload: { projectId: "demo" } });
      });
      await drafts.getByText("旧版设定草稿").click();
      await banner.getByText("转为正式设定").click();
      const form = p.locator(".lw-setting-form");
      await form.getByPlaceholder("例如 阿禾").fill("林照");
      await form.getByLabel(/主类型/).selectOption("character");
      await form.getByLabel(/简短介绍/).fill("守灯人");
      await form.getByLabel("仅保留文字、格式和可用图片").check();
      await form.getByRole("button", { name: "确认转正" }).click();
      await form.waitFor({ state: "hidden" });
      const promoted = await p.evaluate(() => window.promoted);
      assert.equal(promoted.documentId, "copy");
      assert.equal(promoted.plain, true);
      assert.equal(promoted.profile.title, "林照");
      assert.equal(promoted.profile.setting.base, "character");
      assert.equal(promoted.profile.setting.summary, "守灯人");
      assert.match(await ed.innerText(), /不能丢的草稿/);
      assert.equal(await drafts.locator("button").count(), 1);
      await p.locator('[data-document-id="d0"]').click();
      await p.locator('[data-document-id="d0"].active').waitFor();
      console.log("已验证旧版设定补齐资料后转正，并保留完整草稿");

      // After cross-project recovery the original type may be missing. Paste
      // a PNG and use it immediately without a reload or a second import.
      await p.evaluate(() => {
        const draft = stored.find(d => d.id === "copy");
        draft.recovery.detached = true;
        draft.title = "跨项目引航员";
        draft.setting = { base: "character", custom: "引航员", summary: "守灯人", attributes: [], aliases: [] };
        const event = "loreweave-mcp-changed";
        window.events[event]({ event, payload: { projectId: "demo" } });
      });
      await drafts.getByText("跨项目引航员").click();
      await ed.locator("p").first().click();
      await ed.evaluate(async root => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        canvas.getContext("2d").fillRect(0, 0, 32, 32);
        const png = await new Promise(resolve => canvas.toBlob(resolve));
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([png], "肖像.png", { type: "image/png" }));
        root.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      });
      await ed.locator("img").first().waitFor();
      await banner.getByText("转为正式设定").click();
      await form.getByRole("option", { name: /引航员 · 人物.*转正时创建/ }).waitFor({ state: "attached" });
      assert.equal(await form.getByLabel(/主类型/).inputValue(), "custom:引航员");
      await form.getByText("从正文选取").click();
      await form.getByLabel("选择正文图片 1").click();
      await form.getByAltText("设定封面").waitFor();
      await form.getByRole("button", { name: "确认转正" }).click();
      await form.waitFor({ state: "hidden" });
      const profile = await p.evaluate(() => window.promoted.profile.setting);
      assert.equal(profile.custom, "引航员");
      assert.equal(profile.base, "character");
      assert.equal(profile.coverAssetId, "portrait");
      await p.locator('[data-document-id="d0"]').click();
      await p.locator('[data-document-id="d0"].active').waitFor();
      console.log("已验证跨项目转正时的自定义类型和新粘贴图片选作封面");
      await ed.locator("p").first().click();
      await p.keyboard.insertText("较短草稿");
      await p.waitForFunction(() =>
        Object.keys(localStorage).some(
          (k) =>
            k.startsWith("loreweave-draft-v1:") &&
            localStorage[k].includes("较短草稿"),
        ),
      );
      await fillStorage();
      await p.keyboard.insertText("长稿".repeat(1024));
      await p.waitForFunction(() =>
        stored.some((d) => d.content.includes("长稿".repeat(1024))),
      );
      await p.evaluate(() => {
        if (
          stored.some(
            (d) =>
              d.content.includes("较短草稿") && !d.content.includes("长稿"),
          )
        )
          throw Error("Short draft was already saved");
        if (
          Object.keys(localStorage).some((k) =>
            k.startsWith("loreweave-draft-v1:"),
          )
        )
          throw Error("Obsolete draft left after saving the longer version");
        for (const k of Object.keys(localStorage))
          if (k.startsWith("quota-")) localStorage.removeItem(k);
      });
      await p.reload();
      await ed.waitFor();
      assert.equal(await p.getByText("发现尚未保存的修改").count(), 0);
      console.log("已验证超额长稿保存后重开不再提示恢复短稿");

      // Hold imports independently while the real editor handles key events.
      async function pasteImages({ html = "<p>ABCXYZ</p>", selection = { from: 4, to: 7 }, files = ["A.png"] } = {}) {
        await ed.evaluate(async (root, opts) => {
          window.imageLoads = [];
          root.focus();
          if (opts.html) {
            root.editor.commands.setContent(opts.html);
            root.editor.commands.setTextSelection(opts.selection);
          }
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 4;
          const blob = await new Promise(resolve => canvas.toBlob(resolve));
          for (const filename of opts.files) {
            const clipboardData = new DataTransfer();
            clipboardData.items.add(new File([blob], filename, { type: "image/png" }));
            root.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
          }
        }, { html, selection, files });
        await p.waitForFunction(count => window.imageLoads.length === count, files.length);
      }
      const finishImage = (index = 0) => p.evaluate(async i => {
        window.imageLoads[i]();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, index);
      const imageNames = () => ed.locator("img").evaluateAll(images => images.map(image => image.title));
      for (const scenario of ["prefix", "rewrite", "preview"]) {
        await pasteImages();
        if (scenario === "preview") {
          await p.getByRole("button", { name: "◉ 预览", exact: true }).click();
          await ed.waitFor({ state: "hidden" });
        } else {
          if (scenario === "prefix") await ed.evaluate(root => root.editor.commands.setTextSelection(1));
          await p.keyboard.insertText("NEW");
        }
        await finishImage();
        if (scenario === "preview") await p.getByRole("button", { name: "✎ 编辑", exact: true }).click();
        assert.equal(await ed.evaluate(root => root.editor.state.doc.textContent),
          { prefix: "NEWABC", rewrite: "ABCNEW", preview: "ABCXYZ" }[scenario]);
        assert.equal(await ed.locator("img").count(), Number(scenario === "prefix"));
      }
      console.log("已验证图片加载期间在开头续写、改写选区和切换预览");
      await pasteImages({ html: "<p>ABCXYZ</p><p></p>" });
      await ed.evaluate(root => root.editor.commands.setTextSelection(9));
      await p.keyboard.insertText("人物1000");
      await p.keyboard.press("Enter");
      const reference = ed.locator('[data-document-reference][data-target-id="d1000"]');
      await reference.waitFor();
      await finishImage();
      assert.deepEqual(await imageNames(), ["A.png"]);
      assert.equal(await reference.textContent(), "人物1000");
      for (const order of [[0, 1], [1, 0]]) {
        await pasteImages({ selection: 4, files: ["A.png", "B.png"] });
        await p.keyboard.insertText("NEW");
        await finishImage(order[0]);
        assert.deepEqual(await imageNames(), order[0] === 0 ? ["A.png"] : []);
        await finishImage(order[1]);
        assert.deepEqual(await imageNames(), ["A.png", "B.png"]);
        await p.keyboard.press("Control+z");
        assert.deepEqual(await imageNames(), ["A.png"]);
        await p.keyboard.press("Control+z");
        assert.deepEqual(await imageNames(), []);
        assert.equal(await ed.textContent(), "ABCNEWXYZ");
      }
      for (const [html, selection] of [["<p></p>", 1], ["<p>ABCXYZ</p>", 7]]) {
        await pasteImages({ html, selection });
        await finishImage();
        await pasteImages({ html: null, files: ["B.png"] });
        await finishImage();
        assert.deepEqual(await imageNames(), ["A.png", "B.png"]);
      }
      console.log("已验证回车关联人物、两种加载顺序、逐次撤销和文末连续粘贴");

      const assets = () => ed.evaluate(root => root.editor.getJSON().content
        .filter(n => n.type === "image").map(n => n.attrs.assetId));
      const submitUrls = async names => {
        await ed.evaluate(root => {
          window.imageLoads = [];
          root.editor.commands.setContent("<p>ABC</p><p>XYZ</p>");
          root.editor.commands.setTextSelection(4);
        });
        await p.locator(".image-insert-trigger").click();
        const picker = p.locator(".image-insert-picker");
        await picker.getByText("在线图片", { exact: true }).click();
        for (const file of names) {
          await picker.getByRole("textbox").fill("https://example.org/" + file);
          await picker.getByText("插入在线图片").click();
        }
        await p.waitForFunction(n => window.imageLoads.length === n, names.length);
      };
      for (const order of [[0, 1], [1, 0]]) {
        await submitUrls(["A.png", "B.png"]);
        await ed.locator("p").nth(1).click();
        await p.keyboard.press("End");
        await p.keyboard.insertText("NEW");
        await finishImage(order[0]);
        assert.deepEqual(await assets(), order[0] === 0 ? ["A.png"] : []);
        await finishImage(order[1]);
        assert.deepEqual(await assets(), ["A.png", "B.png"]);
        await p.keyboard.insertText("!");
        assert.deepEqual(await ed.evaluate(root => root.editor.getJSON().content.map(
          n => n.type === "image" ? n.attrs.assetId : n.content[0].text,
        )), ["ABC", "A.png", "B.png", "XYZNEW!"]);
        await p.locator('[data-document-id="d1"]').click();
        assert.deepEqual(await assets(), []);
        await p.locator('[data-document-id="d0"]').click();
      }
      await submitUrls(["late.png"]);
      await p.getByText("◉ 预览", { exact: true }).click();
      await p.getByText("✎ 编辑", { exact: true }).click();
      await finishImage();
      assert.deepEqual(await assets(), []);
      console.log("已验证在线图片按提交顺序插入，保留续写光标，切章或预览后不补插");

      for (const fraction of [0.25, 0.75]) {
        await ed.evaluate(async (root, fraction) => {
          window.imageLoads = [];
          const canvas = document.createElement("canvas");
          root.editor.commands.setContent({ type: "doc", content: [
            { type: "image", attrs: { src: canvas.toDataURL(), title: "原图" } }, { type: "paragraph" },
          ] });
          const image = root.querySelector("img");
          await image.decode();
          image.scrollIntoView({ block: "center" });
          const rect = image.getBoundingClientRect();
          const dataTransfer = new DataTransfer();
          const blob = await new Promise(resolve => canvas.toBlob(resolve));
          dataTransfer.items.add(new File([blob], "new.png", { type: "image/png" }));
          image.dispatchEvent(new DragEvent("drop", {
            bubbles: true, cancelable: true, dataTransfer,
            clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height * fraction,
          }));
        }, fraction);
        await p.waitForFunction(() => window.imageLoads.length === 1);
        await finishImage();
        assert.deepEqual(await imageNames(), fraction < 0.5 ? ["new.png", "原图"] : ["原图", "new.png"]);
      }
      console.log("已验证拖到文档首图上半部和下半部的顺序");

      const pasted = await ed.evaluate(root => {
        window.imageLoads = [];
        root.focus();
        const { editor } = root;
        const photo = (src, assetId) => ({ type: "image", attrs: { src, assetId, width: 43, alignment: "right" } });
        const online = photo("https://example.org/cover.png", null);
        editor.commands.setContent({ type: "doc", content: [
          { type: "paragraph", content: [{ type: "text", text: "起", marks: [{ type: "bold" }] }] },
          online, photo("https://asset.localhost/book/cover.png", "local"), online,
          { type: "paragraph", content: [{ type: "text", text: "落" }] },
        ] });
        editor.commands.selectAll();
        const original = editor.state.doc.content;
        const clipboardData = new DataTransfer();
        const transfer = type => root.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
        transfer("copy");
        editor.commands.setContent("<p></p>");
        transfer("paste");
        const preserved = original.eq(editor.state.doc.content);
        editor.commands.setContent("<p></p>");
        clipboardData.clearData();
        clipboardData.setData("text/uri-list", "https://example.org/story?cover=a.png");
        transfer("paste");
        return { preserved, text: editor.state.doc.textContent, imports: window.imageLoads.length };
      });
      assert.deepEqual(pasted, { preserved: true, text: "https://example.org/story?cover=a.png", imports: 0 });
      console.log("已验证图文复制粘贴、重复图片、素材编号、图片排版与普通链接");

      await ed.evaluate(async root => {
        window.imageLoads = null;
        root.focus();
        root.editor.commands.setContent("<p>原稿</p>");
        root.editor.commands.selectAll();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 4;
        const png = await new Promise(resolve => canvas.toBlob(resolve));
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/html", '<p><strong>起</strong></p><img src="' + canvas.toDataURL() +
          '"><img src="blob:https://example.org/gone"><img src="https://asset.localhost/source/assets/foreign.png" ' +
          'data-loreweave-project="source" data-asset-id="foreign" data-image-width="51"><p>落</p>');
        clipboardData.items.add(new File([png], "copy.png", { type: "image/png" }));
        root.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      });
      await ed.locator("img").nth(2).waitFor();
      assert.deepEqual(await assets(), ["portrait", "portrait", "own"]);
      assert.deepEqual(await p.evaluate(() => window.copiedAsset), {
        projectId: "demo", sourceProjectId: "source", assetId: "foreign",
      });
      assert.equal(await ed.evaluate(root => root.editor.getJSON().content[3].attrs.width), 51);
      assert.equal(await ed.locator("strong").textContent(), "起");
      assert.equal(await ed.textContent(), "起落");
      await p.keyboard.press("Control+z");
      assert.equal(await ed.textContent(), "原稿");
      console.log("已验证内嵌图片、带附件的 Blob 和跨项目图片混合粘贴与整批撤销");

      const blobUrl = await ed.evaluate(async root => {
        const canvas = document.createElement("canvas");
        const png = await new Promise(resolve => canvas.toBlob(resolve));
        const url = URL.createObjectURL(png);
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/html", '<p>图前<img src="' + url + '">图后</p>');
        root.editor.commands.selectAll();
        root.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
        return url;
      });
      await ed.locator("img").first().waitFor();
      await ed.evaluate(async (root, url) => {
        URL.revokeObjectURL(url);
        await root.querySelector("img").decode();
      }, blobUrl);
      assert.deepEqual(await ed.evaluate(root => root.editor.getJSON().content.map(
        n => n.attrs?.assetId ?? n.content?.[0]?.text,
      )), ["图前", "portrait", "图后"]);
      console.log("已验证无附件的可读 Blob 在撤销临时网址后仍可显示，段内图文顺序正确");

      const onlineUrl = "https://example.org/inline.png";
      const widthsByKey = { A: 3, B: 7, C: 11 };
      const pngs = await p.evaluate(widths => Object.fromEntries(Object.entries(widths).map(([key, width]) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = 4;
        return [key, canvas.toDataURL()];
      })), widthsByKey);
      await p.route(onlineUrl, route => route.fulfill({
        contentType: "image/png", body: Buffer.from(pngs.A.split(",")[1], "base64"),
      }));
      for (const [kind, order, attachments] of [
        ["base64", "AAB", ["AAB", "AB"]], ["blob", "AAB", ["AAB", "AB"]],
        ["mixed", "ABB", ["ABB", "AB", "B", "BB"]], ["mixed", "BBA", ["BBA", "BA", "B", "BB"]],
        ["online", "ABB", ["ABB", "BB", "AB"]], ["online", "ABBC", ["ABC", "BBC"]],
        ["online", "ABCB", ["ABC", "BCB"]], ["online-blob", "ABCB", ["ABC", "BCB"]],
        ["online-live-blob", "ABCB", ["BCB", "XCB", "YCB", "ZCB", "BCX", "BCY", "BXB", "BYB"]],
        ["base64", "A", ["X", "Y"]], ["blob", "AA", ["XA", "YA"]],
      ]) {
        const online = kind.startsWith("online");
        for (const files of attachments) {
          const temporaryUrls = await ed.evaluate((root, { kind, order, files, pngs, online, onlineUrl }) => {
            window.imageByteLengths = [];
            const clipboardData = new DataTransfer();
            const pictures = {};
            for (const [key, png] of Object.entries(pngs)) {
              const bytes = Uint8Array.from(atob(png.split(",")[1]), c => c.charCodeAt(0));
              const inline = kind === "base64" || kind === "online" || (kind === "mixed" && key === "A");
              pictures[key] = {
                src: online && key === "A" ? onlineUrl : inline ? png : "blob:https://example.org/" + key,
                blob: new Blob([bytes], { type: "image/png" }),
              };
            }
            const temporary = [];
            if (kind === "online-live-blob") {
              for (const key of ["B", "C"]) {
                pictures[key].src = URL.createObjectURL(pictures[key].blob);
                temporary.push(pictures[key].src);
              }
            }
            const tags = [...order].map(key => '<img src="' + pictures[key].src + '">').join("");
            clipboardData.setData("text/html", "<p>起</p>" + tags + "<p>落</p>");
            for (const key of files) {
              // X is truncated, Y has a header and end chunk but no pixels, Z is empty.
              const png = pictures.B.blob;
              const blob = key === "Z" ? new Blob() : key === "X" ? png.slice(0, 12)
                : key === "Y" ? new Blob([png.slice(0, 33), png.slice(-12)]) : pictures[key].blob;
              clipboardData.items.add(new File([blob], "image.png", { type: "image/png" }));
            }
            root.editor.commands.setContent("<p>原稿</p>");
            root.editor.commands.selectAll();
            root.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
            return temporary;
          }, { kind, order, files, pngs, online, onlineUrl });
          await ed.locator("img").nth(order.length - 1).waitFor();
          if (temporaryUrls.length) await p.evaluate(urls => urls.forEach(url => URL.revokeObjectURL(url)), temporaryUrls);
          if (online) assert.equal(await ed.locator("img").first().getAttribute("src"), onlineUrl);
          const widths = await ed.locator("img").evaluateAll(images => Promise.all(images.map(async image => {
            await image.decode();
            return image.naturalWidth;
          })));
          assert.deepEqual(widths, [...order].map(key => widthsByKey[key]), kind + " " + order + " with " + files);
          const lengths = await p.evaluate(() => window.imageByteLengths);
          assert.equal(lengths.length, new Set(order).size - Number(online));
          assert.ok(lengths.every(size => size > 45), "truncated PNG reached the import command");
          assert.equal(await ed.textContent(), "起落");
          await p.keyboard.press("Control+z");
          assert.equal(await ed.textContent(), "原稿");
        }
      }
      console.log("已验证 HTTPS、Base64 和 Blob 混排，首、中、尾附件损坏时回退及每个位置的实际解码宽度");

      const input = await p.context().newCDPSession(p);
      try {
        await pasteImages({ html: "<p>ABC</p><p>XYZ</p>", selection: 4, files: ["A.png", "B.png"] });
        await ed.evaluate(root => root.editor.commands.setTextSelection(6));
        await input.send("Input.imeSetComposition", { text: "xueye", selectionStart: 5, selectionEnd: 5 });
        assert.equal(await ed.evaluate(root => root.editor.view.composing), true);
        await finishImage(1);
        await finishImage(0);
        assert.deepEqual(await imageNames(), []);
        await input.send("Input.insertText", { text: "雪夜" });
        await ed.locator("img").nth(1).waitFor();
        assert.deepEqual(await imageNames(), ["A.png", "B.png"]);
        assert.equal(await ed.textContent(), "ABC雪夜XYZ");
        await p.keyboard.press("Control+z");
        assert.deepEqual(await imageNames(), ["A.png"]);
        await p.keyboard.insertText("!");
        assert.equal(await ed.textContent(), "ABC雪夜!XYZ");
      } finally {
        await input.detach();
      }
      console.log("已验证 Edge 中文合成输入期间等待图片、选字后插入、撤销和续写");
    }
    await ed.waitFor();
    await ed.locator("p").first().click();
    await p.keyboard.insertText("关窗保存");
    await p.evaluate(async () => {
      const event = "tauri://close-requested";
      window.failSave = true;
      await window.events[event]({ event, id: 2 });
      if (window.closedCleanly) throw Error("Window closed on failed save");
      window.failSave = false;
      await window.events[event]({ event, id: 2 });
      if (!window.closedCleanly || !stored.at(-1).content.includes("关窗保存"))
        throw Error("Pending write not flushed");
      if (
        Object.keys(localStorage).some((k) =>
          k.startsWith("loreweave-draft-v1:"),
        )
      )
        throw Error("Recovery copy left after save");
    });
    assert.deepEqual(errors, []);
    console.log("已验证关窗失败拦截与重试");
    await p.close();
  }
} finally {
  await browser.close();
}
