// Local, deterministic fixtures. Neither the application nor user projects are opened.
import { createServer } from "vite";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
});
try {
  const load = (name) => server.ssrLoadModule("/src/lib/" + name + ".ts");
  const { blank, cleanFilter, timelineRows } = await load("timeline");
  const { snapshot, projectState, emptyWorld } = await load("relations");
  const { searchIndex } = await load("workspace");
  const { markers } = await load("flagPlans");
  const profiles = {
    normal: [200000, 100, 100, 200, 300, 100, 1],
    novel: [3000000, 1000, 1000, 3000, 5000, 2000, 5],
    game: [2000000, 3000, 2000, 10000, 20000, 5000, 50],
    stress: [10000000, 10000, 10000, 50000, 100000, 20000, 200],
  };
  const names =
    process.argv.length > 2 ? process.argv.slice(2) : Object.keys(profiles);
  for (const name of names) {
    assert.ok(
      Object.hasOwn(profiles, name),
      "Use normal, novel, game or stress",
    );
    const [chars, count, people, total, changes, flags, routes] =
      profiles[name];
    const cast = Array.from({ length: people }, (_, i) => ({
      id: "p" + i,
      title: "旅客" + i,
      kind: "setting",
      content: "",
    }));
    const paths = Array.from({ length: routes }, (_, i) => ({
      id: "r" + i,
      name: "路线" + i,
      choices: { guest: "choice" + i },
    }));
    const docs = Array.from({ length: count }, (_, i) => {
      const len = Math.floor(chars / count) + Number(i < chars % count);
      const paragraphs = Array.from(
        { length: Math.ceil(len / 100) },
        (_, p) => ({
          type: "paragraph",
          content: [
            {
              type: "text",
              text: (i + "号房间。" + "旅店窗外又下起了大雪".repeat(10)).slice(
                0,
                Math.min(100, len - 100 * p),
              ),
            },
          ],
        }),
      );
      for (let k = i; k < flags; k += count)
        paragraphs[0].content.push({
          type: "flagToken",
          attrs: {
            tokenId: "t" + k,
            targetId: "flag",
            phase: k % 2 ? "payoff" : "setup",
          },
        });
      return {
        id: "d" + i,
        title: "章节" + i,
        kind: "body",
        content: JSON.stringify({
          type: "doc",
          attrs: { routeId: paths[i % routes].id },
          content: paragraphs,
        }),
      };
    });
    const events = Array.from({ length: total }, (_, i) => {
      const event = {
        ...blank("main"),
        id: "e" + i,
        title: "抵达" + i,
        start: String(i + 1),
        rank: i + 1,
        changes: [],
        documentIds: [docs[i % count].id],
      };
      for (let k = i; k < changes; k += total) {
        const j = (i + Math.floor(k / total)) % people;
        event.changes.push({
          kind: "relation",
          subject: "p" + j,
          target: "p" + ((j + 1) % people),
          value: "同行" + k,
          id: "f" + j,
          phase: "after",
        });
      }
      return event;
    });
    const board = {
      revision: name,
      events,
      clocks: [{ id: "main", name: "故事时间", mode: "day" }],
      world: emptyWorld,
      plots: [],
      branches: { routes: paths },
    };
    const report = {};
    function measure(label, fn, runs = 20) {
      const times = [];
      for (let i = 0; i < runs; i++) {
        const start = performance.now();
        fn(i);
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      report[label] = {
        runs,
        p50: +times[Math.ceil(runs * 0.5) - 1].toFixed(2),
        p95: +times[Math.ceil(runs * 0.95) - 1].toFixed(2),
      };
    }
    measure("search_index", () => docs.forEach(searchIndex), 1);
    measure("search", (i) =>
      assert.equal(
        docs.filter((d) => searchIndex(d).lower.includes("七号门" + i)).length,
        0,
      ),
    );
    measure("markers", () => assert.equal(markers(docs).length, flags), 1);
    measure("timeline", () =>
      assert.equal(
        timelineRows(
          events,
          cleanFilter,
          "story",
          cast,
          new Set(),
          undefined,
          board,
        ).length,
        total,
      ),
    );
    const point = (i) => [
      { timelineId: "main", eventId: events[total - i - 1].id, phase: "after" },
    ];
    measure("state_index", () => snapshot(board, point(0)), 1);
    measure("adjacent", (i) =>
      assert.equal(snapshot(board, point(i)).rows.length, people),
    );
    const cold = projectState(board, point(3)),
      warm = snapshot(board, point(3));
    assert.deepEqual(
      warm.rows.map((r) => [r.fact.id, r.fact.value]),
      cold.rows.map((r) => [r.fact.id, r.fact.value]),
    );
    console.log(
      name,
      { chars, count, people, events: total, changes, flags, routes },
      "ms",
    );
    console.table(report);
  }
} finally {
  await server.close();
}
