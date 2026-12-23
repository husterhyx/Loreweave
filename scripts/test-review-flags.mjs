import assert from "node:assert/strict";

// Extend the isolated Tauri fixture only on this page. Keep a stale result in
// flight while replacing one summary, then resolve a second in another client.
export async function testReviewAndFlags(page) {
  await page.addInitScript(() => {
    if (!["?review", "?flags"].includes(location.search)) return;
    localStorage.clear();
    const install = (tauri) => {
      const invoke = tauri.invoke;
      if (location.search === "?flags") {
        const plans = [
          { id: "a", phase: "setup", title: "柜台的钥匙" },
          { id: "b", phase: "setup", title: "门锁" },
          { id: "first", phase: "payoff", title: "试开门锁", setupIds: ["a", "b"] },
          { id: "last", phase: "payoff", title: "钥匙转动", setupIds: ["a", "b"], stage: true },
        ];
        const title = "旧钥匙";
        const docs = window.docs;
        docs.push({ ...docs[1], id: "flag", title, kind: "flag", icon: "flag",
          content: JSON.stringify({type:"doc",content:plans.map(attrs => ({type:"flagPlan",attrs}))}) });
        const content = JSON.parse(docs[0].content);
        plans.forEach(({id,phase,setupIds}, i) => {
          const attrs = { targetId: "flag", title, phase, tokenId: "token" + i, planId: id, setupIds,
            stage: id === "first", stageExplicit: id === "last" };
          content.content[Math.max(0, i - 1)].content.push({ type: "flagToken", attrs });
        });
        const filler = () => Array.from({ length: 28 }, (_, n) => ({
          type: "paragraph", content: [{ type: "text", text: "旅店里的客人 · " + n }],
        }));
        const [opening, attempt, ending] = content.content;
        content.content = [opening, ...filler(), attempt, ...filler(), ending, ...filler()];
        docs[0].content = JSON.stringify(content);
        const items = plans.map(({ id, phase, setupIds }, i) => ({
          key: id, phase, documentId: "d0", tokenId: "token" + i, setupIds,
          ...(i < 2 ? { status: "resolved" } : { stage: i === 2 }),
        }));
        tauri.invoke = (name, args) => name === "flag_report"
          ? Promise.resolve({ reports: { flag: { items, status: "resolved", pending: 0, resolved: 2, deferred: 0 } } })
          : invoke(name, args);
        return;
      }
      const memory = (id, documentId) => ({
        id, documentId, revision: "v1", text: "摘要" + id, kind: "summary", status: "confirmed",
        sourceState: "stale", tags: [], updatedAt: 10, author: "mcp",
      });
      const entries = [memory("A", "d0"), memory("B", "d1")];
      const stale = () => entries.filter(m => m.status === "confirmed" && m.sourceState === "stale");
      window.finishElsewhere = () => { entries[1].sourceState = "current"; };
      tauri.invoke = async (name, args) => {
        if (name === "stale_memories") {
          const snapshot = structuredClone(stale());
          if (entries.length > 2 && snapshot.length && !window.releaseStaleCheck) {
            await new Promise(resolve => { window.releaseStaleCheck = resolve; });
          }
          return snapshot;
        }
        if (name === "save_library") {
          if (args.action.draft.replaces !== "A") throw Error("wrong memory");
          entries[0].status = "superseded";
          entries.push({ ...memory("C", "d0"), sourceState: "current" });
        }
        if (name === "save_library" || name === "project_library") {
          return { ...await invoke("project_library"), entries: structuredClone(entries) };
        }
        return invoke(name, args);
      };
    };
    if (window.__TAURI_INTERNALS__) install(window.__TAURI_INTERNALS__);
    else Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      set(value) {
        Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, writable: true, value });
        install(value);
      },
    });
  });
  await page.goto("http://127.0.0.1/?review");
  const check = page.locator(".review-check-launch");
  const modal = page.locator("dialog[open]");
  const review = page.getByRole("button", { name: "复核记忆", exact: true });
  await check.filter({ hasText: "本地检查 2" }).click();
  await review.first().click();
  await page.getByText("复核并保存新版本").waitFor();
  await page.getByText("保存并确认", { exact: true }).click();
  await page.getByRole("dialog", { name: "复核记忆" }).waitFor({ state: "hidden" });
  assert.equal(await review.count(), 1, "Clear the replaced version before the next background check");
  await review.click();
  await page.getByText("复核并保存新版本").waitFor();
  assert.equal(await modal.count(), 1);
  await page.getByRole("button", { name: "返回本地检查" }).click();
  await review.click();
  await page.getByText("复核并保存新版本").waitFor();
  await modal.getByTitle("关闭", { exact: true }).click();
  await review.click();
  await page.getByText("复核并保存新版本").waitFor();
  await page.keyboard.press("Escape");
  await review.waitFor();
  await page.waitForFunction(() => typeof window.releaseStaleCheck === "function");
  await page.evaluate(() => window.finishElsewhere());
  await review.click();
  await page.getByText("暂无本地检查提示").waitFor();
  await page.evaluate(async () => {
    window.releaseStaleCheck();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await review.count(), 0, "A delayed background check must not revive the reviewed memory");
  assert.equal(await modal.count(), 1);
  await page.getByLabel("关闭审阅中心").click();
  assert.equal(await modal.count(), 0);
  await check.filter({ hasText: "本地检查 0" }).click();
  await page.keyboard.press("Escape");
  await page.locator(".ProseMirror p").first().click();
  assert.equal(await modal.count(), 0);

  await page.goto("http://127.0.0.1/?flags");
  const hits = page.locator(".fp-hit");
  await hits.nth(3).waitFor();
  assert.match(await hits.nth(2).innerText(), /阶段回收/);
  assert.match(await hits.nth(3).innerText(), /最终回收/);
  await hits.nth(2).getByLabel("修改正文标记").click();
  assert.equal(await modal.getByLabel("回收程度").inputValue(), "stage");
  assert.equal(await modal.locator('input[type="checkbox"]:checked').count(), 2);
  await modal.getByText("保存对应").click();
  await hits.nth(2).getByLabel("打开伏笔文档").click();
  const card = page.locator('[data-flag-plan="first"]');
  await card.waitFor();
  assert.equal(await page.locator(".fp-count").innerText(), "4 项计划（铺垫 2 · 回收 2）");
  assert.equal(await page.getByRole("group", { name: "伏笔设计" }).getByRole("button").count(), 2);
  assert.equal(await page.locator(".fp-planned, .fp-summary").count(), 0);
  await page.locator(".meta .fp-route-count").filter({ hasText: "已回收 2 · 待交代 0 · 留白 0" }).waitFor();
  const setup = page.locator('[data-flag-plan="a"]');
  assert.match(await setup.innerText(), /已出现 1 次/);
  assert.match(await card.innerText(), /回应 柜台的钥匙、门锁/);
  await setup.click();
  await modal.getByText("预设留白").click();
  await modal.getByText("确认留白").click();
  await modal.getByText("管理留白").waitFor();
  await modal.getByText("取消").click();
  assert.doesNotMatch(await setup.innerText(), /留白/);
  assert.equal(await card.getAttribute("data-payoff-usage"), "正文中阶段回收 1 次");
  await card.click();
  await modal.getByText(/正文中阶段回收 1 次/).waitFor();
  assert.equal(await modal.getByLabel("默认回收程度").inputValue(), "final");
  await modal.getByLabel("关闭", { exact: true }).click();
  await page.locator('[data-document-id="d0"]').click();
  await hits.nth(3).getByLabel("修改正文标记").click();
  const stage = modal.getByLabel("回收程度");
  assert.equal(await stage.inputValue(), "final");
  await stage.selectOption("inherit");
  await modal.getByText("保存对应").click();
  assert.match(await hits.nth(3).innerText(), /阶段回收/);
  await page.waitForFunction(() => {
    const rows = JSON.parse(window.docs[0].content).content.flatMap(p => p.content.filter(n => n.type === "flagToken"));
    return rows.length === 4 && rows[2].attrs.planId === "first" && rows[2].attrs.setupIds.length === 2 &&
      rows[2].attrs.stage === true && rows[3].attrs.planId === "last" && !rows[3].attrs.stageExplicit;
  });
  await hits.nth(3).getByLabel("修改正文标记").click();
  assert.equal(await stage.inputValue(), "inherit");
  await stage.selectOption("final");
  await modal.getByText("保存对应").click();
  assert.match(await hits.nth(3).innerText(), /最终回收/);
  await page.waitForFunction(() => {
    const attrs = JSON.parse(window.docs[0].content).content.flatMap(p => p.content)
      .find(n => n.attrs?.tokenId === "token3").attrs;
    return attrs.planId === "last" && attrs.stage === false && attrs.stageExplicit === true;
  });

  // Reopening a chapter must not restore its old scroll position over the requested marker.
  for (const i of [3, 2, 0]) {
    await hits.first().getByLabel("打开伏笔文档").click();
    const source = page.locator(".fp-source > button").nth(i);
    await source.click();
    const token = page.locator('[data-flag-token-id="token' + i + '"]');
    await token.waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const offset = await token.evaluate(el => {
      const rect = el.getBoundingClientRect(), wrap = el.closest(".page-wrap").getBoundingClientRect();
      return (rect.top + rect.height / 2 - wrap.top) / wrap.height;
    });
    assert.ok(i ? Math.abs(offset - 0.5) < 0.08 : offset > 0 && offset < 1, "Flag " + i + " at " + offset);
    assert.equal(await token.evaluate(el => el.classList.contains("is-flag-target")), true);
  }
}
