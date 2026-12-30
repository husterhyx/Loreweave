import assert from "node:assert/strict";

export async function testCreativeChecks(page, photo) {
  await page.goto("http://127.0.0.1/?creative");
  const button = name => page.getByRole("button", {name, exact:true});
  const impact = page.getByLabel("设定修改影响");
  const holdTimeline = () => page.evaluate(() => { window.delayImpact = true; });
  async function checkLoading(button) {
    await impact.getByText(/正在核对事件/).waitFor();
    assert.ok(await button.isDisabled());
    await page.evaluate(() => { window.resumeImpact(); delete window.resumeImpact; });
    await impact.getByText("事件与候选 · 1").waitFor();
    assert.ok(await button.isEnabled());
  }
  await page.locator(".sidebar .document-item").filter({hasText:"守夜人"}).first().click();
  await page.locator(".lw-summary button").filter({hasText:"编辑资料"}).click();
  await holdTimeline();
  await page.getByLabel(/^主类型/).selectOption("place");
  await checkLoading(button("保存设定"));
  await impact.getByText("事件与候选 · 1").click();
  await impact.getByText("取钥匙").waitFor();
  await impact.getByText("相关场景 · 1").click();
  await impact.getByText(/抵达旅店 · 来客/).waitFor();
  await impact.getByText(/1 处引用将保留关联/).waitFor();
  await photo("setting-impact");
  await page.getByLabel(/^主类型/).selectOption("character");
  assert.equal(await impact.count(), 0);
  await page.locator(".lw-profile-dialog").getByRole("button",{name:"×",exact:true}).click();
  await holdTimeline();
  await page.locator(".document-actions button").click();
  await checkLoading(page.locator(".delete-dialog-actions .danger-action"));
  await impact.getByText(/1 处引用将解除关联/).waitFor();
  await impact.getByText("引用文档 · 1").click();
  await impact.getByText(/设定关联 · .*守夜人/).waitFor();
  await photo("setting-delete");
  await page.evaluate(() => {
    const doc = window.docs[0];
    const body = JSON.parse(doc.content);
    body.content.push({type:"paragraph",content:[
      {type:"text",text:"再次遇见守夜人",marks:[{type:"manualLink",attrs:{targetId:"d2"}}]},
    ]});
    Object.assign(doc,{revision:"2",content:JSON.stringify(body)});
    window.failImpactDocuments = true;
    window.mcpChange({payload:{projectId:"p",delta:{documentIds:[doc.id],directories:false,
      types:false,drafts:false,timeline:false,workbench:false}}});
  });
  await impact.getByText(/正文刷新失败/).waitFor();
  assert.ok(await page.locator(".delete-dialog-actions .danger-action").isDisabled());
  assert.equal(await impact.getByText(/1 处引用将解除关联/).count(), 0);
  await page.evaluate(() => {window.failImpactDocuments = false;});
  await impact.getByRole("button",{name:"重新核对"}).click();
  await impact.getByText(/2 处引用将解除关联/).waitFor();
  await impact.getByText("事件与候选 · 1").waitFor();
  assert.ok(await page.locator(".delete-dialog-actions .danger-action").isEnabled());
  await button("取消").click();
  assert.equal(await page.evaluate(() => window.docs[2].setting.base), "character");
  await page.locator(".review-check-launch").click();
  await button("路线检查").click();
  await button("关键剧情").click();
  await page.getByLabel("关键事件", {exact:true}).selectOption("step0");
  await page.getByLabel("替代剧情", {exact:true}).selectOption("step1");
  await page.getByText("核对依据 · 1").click();
  await page.getByText(/已发生 · 旅程 · 第 8 天/).waitFor();
  await page.getByText("有缺口 1").waitFor();
  await photo("key-story");
  await page.getByLabel("只看缺口和待核对").check();
  assert.equal(await page.locator(".au-story article").count(),1);
  await button("结尾与伏笔").click();
  await button("关键剧情").click();
  await page.locator(".au-story article").first().waitFor();
  assert.ok(await page.getByLabel("只看缺口和待核对").isChecked());
  await page.evaluate(() => {
    window.failCheckTimeline = true;
    window.mcpChange({payload:{projectId:"p",timelineOnly:true}});
  });
  await page.locator(".au-story").getByText(/时间线刷新失败/).waitFor();
  assert.equal(await page.locator(".au-story article").count(),0);
  await page.evaluate(() => {window.failCheckTimeline = false;});
  await page.getByLabel("重新检查",{exact:true}).click();
  await page.locator(".au-story article").first().waitFor();
  assert.ok(await page.getByLabel("只看缺口和待核对").isChecked());
  assert.equal(await page.locator(".au-story article").count(),1);
  await page.getByLabel("检查路线").selectOption("stay");
  await page.getByText("当前筛选下没有缺口或待核对的路线。").waitFor();
  await page.getByLabel("关闭审阅中心").click();
  console.log("Delayed setting previews, failed document and timeline refreshes, retries, alternatives, route timing and retained filters passed.");
}

export async function testLocalChecks(page) {
  await page.goto("http://127.0.0.1/?local");
  const button = name => page.getByRole("button", { name, exact: true });
  const timeline = page.locator("dialog.timeline");
  const history = page.getByRole("dialog", { name:"关系中心" });
  await button("时间线").click();
  await button("筛选").click();
  await page.getByLabel("全部参与者").selectOption("id:d2");
  await page.getByLabel("共同参与者").selectOption("id:d4");
  await page.locator(".tl-scroll").getByText("共同巡夜").first().waitFor();
  assert.equal(await page.locator(".tl-scroll").getByText("读向导的档案").count(), 0);
  await timeline.locator('[data-event="pair"][data-line="main"] .tl-card').click();
  const changes = timeline.locator(".tl-panel .rw-changes");
  assert.match(await changes.innerText(), /信赖/);
  await button("两人关系变化 ↗").click();
  await page.getByText("截至当前时点 · 1 条").waitFor();
  await history.getByLabel("关系时间线").selectOption("past");
  await history.getByText("截至当前时点 · 2 条").waitFor();
  await history.getByLabel("关系时间线").selectOption("main");
  await history.getByText("截至当前时点 · 1 条").waitFor();
  await button("修改本次变化").click();
  await history.getByLabel("关系称谓").fill("疏远");
  await button("保存").click();
  await history.locator(".rw-block > strong").filter({ hasText:"疏远" }).waitFor();
  await button("关闭关系中心").click();
  await button("两人关系变化 ↗").waitFor();
  assert.match(await changes.innerText(), /疏远/);
  assert.equal(await timeline.getByText(/请刷新查看/).count(), 0);
  assert.equal(await page.getByLabel("全部参与者").inputValue(), "id:d2");
  assert.equal(await page.getByLabel("共同参与者").inputValue(), "id:d4");
  await page.evaluate(() => { window.conflictingMoment = true; });
  await button("两人关系变化 ↗").click();
  await history.getByText(/当前查看时点存在时间冲突/).waitFor();
  assert.equal(await history.getByText(/此时还没有符合条件|截至当前时点 · 0 条/).count(), 0);
  await history.getByLabel("查看时点").selectOption("pair");
  await history.getByText("截至当前时点 · 1 条").waitFor();
  await button("关闭关系中心").click();
  await page.evaluate(() => { window.conflictingMoment = false; });
  await timeline.getByLabel("全部时间线").selectOption("spare");
  await page.evaluate(() => { window.clockRemoved = true; });
  await button("两人关系变化 ↗").click();
  await history.getByRole("alert").filter({ hasText:"时间线已失效" }).waitFor();
  assert.equal(await history.getByLabel("关系时间线").inputValue(), "");
  assert.equal(await history.getByText(/截至当前时点/).count(), 0);
  assert.ok(await button("记录变化").isDisabled());
  await history.getByLabel("关系时间线").selectOption("main");
  await history.getByText("截至当前时点 · 1 条").waitFor();
  await button("关闭关系中心").click();
  await timeline.getByLabel("全部时间线").selectOption("");
  await timeline.getByTitle("刷新", { exact:true }).click();
  await timeline.locator('option[value="spare"]').waitFor({ state:"detached" });
  await button("参与者对照").click();
  await page.getByRole("table", { name:"旅途 · 参与者对照" }).getByText("共同巡夜").click();
  await button("两人关系变化 ↗").click();
  await page.getByText("截至当前时点 · 2 条").waitFor();
  assert.equal(await page.getByLabel("关系时间线").inputValue(), "past");
  await button("关闭关系中心").click();
  await timeline.getByLabel("按剧情路线查看").selectOption("stay");
  await timeline.getByText(/仅显示本路线/).waitFor();
  await page.getByRole("table", { name:"旅途 · 参与者对照" }).getByRole("button", { name:"向导参与《共同巡夜》" }).click();
  for (const link of ["共同巡夜 ↗", "查看事件 ↗"]) {
    await button("两人关系变化 ↗").click();
    await history.getByText("截至当前时点 · 2 条").waitFor();
    await history.getByLabel("查看时点").selectOption("pair");
    await history.locator(".rw-heading").getByText(/第 8 天/).waitFor();
    await button(link).click();
    await timeline.locator(".tl-detail .pl-positions").getByText("第 8 天").waitFor();
    assert.equal(await timeline.getByLabel("按剧情路线查看").inputValue(), "stay");
    assert.equal(await timeline.getByLabel("全部时间线").inputValue(), "past");
    assert.equal(await timeline.getByLabel("共同参与者").inputValue(), "id:d4");
    assert.equal(await button("参与者对照").getAttribute("aria-pressed"), "true");
    assert.equal(await timeline.locator(".tl-scroll").getByText("读向导的档案").count(), 0);
  }
  await button("编辑").click();
  await timeline.getByText(/已切回全部路线，正在编辑共享事件/).waitFor();
  assert.equal(await timeline.getByLabel("按剧情路线查看").inputValue(), "");
  await button("取消").click();
  await timeline.getByLabel("按剧情路线查看").selectOption("stay");
  await timeline.getByText(/仅显示本路线/).waitFor();
  await page.evaluate(() => { window.routeRemoved = true; });
  await button("两人关系变化 ↗").click();
  await history.getByRole("alert").filter({ hasText:"路线已失效" }).waitFor();
  assert.equal(await history.getByText(/截至当前时点/).count(), 0);
  assert.ok(await button("记录变化").isDisabled());
  await history.getByLabel("按剧情路线查看").selectOption("");
  await history.getByText("截至当前时点 · 2 条").waitFor();
  assert.ok(await button("记录变化").isEnabled());
  await button("关闭关系中心").click();
  await timeline.getByLabel("按剧情路线查看").selectOption("");
  await page.getByRole("table", { name:"旅途 · 参与者对照" }).getByText("共同巡夜").click();
  await page.getByText("事件详情", { exact:true }).waitFor();
  await page.evaluate(() => { window.leftParty = true; });
  await timeline.getByTitle("刷新", { exact:true }).click();
  await page.getByText("当前范围内未找到两人共同参与的事件").waitFor();
  assert.equal(await page.locator(".tl-detail").count(), 0);
  await button("关闭时间线").click();
  await page.locator(".review-check-launch").filter({ hasText: "本地检查 2" }).click();
  const category = page.getByRole("button", { name: /失效引用/ });
  await category.click();
  await page.getByText("2 篇 · 8 处").waitFor();
  await button("展开位置").click();
  await page.getByText("定位引用").nth(1).click();
  const selected = () => page.evaluate(() => {
    const { selection, doc } = document.querySelector(".ProseMirror").editor.state;
    return [selection.$from.parent.textContent, doc.textBetween(selection.from, selection.to, "", "↵")];
  });
  await page.locator(".local-check-bar").waitFor();
  assert.deepEqual(await selected(), ["第二处旧称", "旧↵称"]);
  await page.getByTitle("添加链接", { exact:true }).click();
  await button("移除链接").click();
  await button("定位下一处").waitFor();
  await page.keyboard.press("Control+z");
  await page.locator(".local-check-bar").filter({ hasText:"2/8" }).waitFor();
  await page.keyboard.press("Control+y");
  await button("定位下一处").click();
  await page.getByText("第三处").waitFor();
  assert.deepEqual(await selected(), ["第三处旧称", "旧称"]);
  await button("‹ 返回检查").click();
  await page.getByText("2 篇 · 7 处").waitFor();
  assert.equal(await category.getAttribute("aria-pressed"), "true");
  assert.match(await page.locator(".local-places [aria-current]").innerText(), /第三处/);
  await page.getByText("定位引用").nth(2).click();
  await page.getByTitle("添加链接", { exact:true }).waitFor();
  assert.deepEqual(await selected(), ["晚安　再见", "　"]);
  await page.getByTitle("添加链接", { exact:true }).click();
  await button("移除链接").click();
  await button("定位下一处").click();
  assert.equal(await page.locator(".tiptap").getByText("晚安　再见").count(), 1);
  await page.getByTitle("关联设定或修改此次关联", { exact:true }).waitFor();
  assert.deepEqual(await selected(), ["残留换行", "↵"]);
  await page.getByTitle("关联设定或修改此次关联", { exact:true }).click();
  await button("解除此次关联").click();
  await button("定位下一处").waitFor();
  assert.equal(await page.locator(".tiptap [data-document-reference] br").count(), 0);
  await button("定位下一处").click();
  await page.getByTitle("添加链接", { exact:true }).click();
  await button("移除链接").click();
  await button("定位下一处").click();
  await page.locator(".local-check-bar").filter({ hasText:"3/4" }).waitFor();
  assert.equal((await selected())[1], "旧港");
  assert.equal(await page.evaluate(() => {
    const { $from } = document.querySelector(".ProseMirror").editor.state.selection;
    return $from.parent.textBetween(0, $from.parentOffset);
  }), "傍晚，旧港的钟响了。阿甲在");
  await button("‹ 返回检查").click();
  await page.getByText("2 篇 · 4 处").waitFor();
  await page.getByRole("button", { name: /视角待核对/ }).click();
  await button("展开位置").click();
  await page.getByText("定位场景").click();
  await page.getByTitle("编辑场景资料").first().waitFor();
  await button("‹ 返回检查").click();
  await button("查看设定").click();
  await page.locator(".lw-summary").getByText(/地点/).waitFor();
  await button("结束连续核对").click();
  assert.equal(await page.locator(".local-check-bar").count(), 0);
  console.log("Pair history, saved changes, conflicting moments, deleted routes, repeated and soft-break links, cross-chapter progress and POV checks passed.");
}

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
