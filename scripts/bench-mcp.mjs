import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { getEncoding } from "js-tiktoken";

// Reuse the isolated integration fixture and the actual service serializers.
const test = "project_store::tests::project_document_reference_image_and_backup_flow_round_trips";
const result = spawnSync("cargo", [
  "test", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--lib", test,
  "--", "--exact", "--nocapture",
], {
  cwd: new URL("../", import.meta.url),
  env: { ...process.env, LOREWEAVE_MCP_BENCH: "1" },
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
  windowsHide: true,
});
if (result.error) throw result.error;
const prefix = "MCP_SAMPLE=";
const lines = result.stdout.split(/\r?\n/);
const reports = lines.filter(line => line.startsWith(prefix));
if (result.status !== 0 || reports.length !== 1) {
  console.error(lines.filter(line => !/^MCP_[A-Z_]+=/.test(line)).join("\n"));
  throw new Error("MCP 示例测试失败或未返回唯一的基准样本");
}

const samples = JSON.parse(reports[0].slice(prefix.length));
const encoding = getEncoding("o200k_base");
const rows = Object.entries(samples).map(([name, responses]) => {
  let bytes = 0, tokens = 0;
  for (const response of responses) {
    // Each response is a separate message. Do not count the benchmark wrapper.
    const text = JSON.stringify(response);
    bytes += Buffer.byteLength(text);
    tokens += encoding.encode(text, [], []).length;
  }
  return { name, responses: responses.length, bytes, tokens };
});
console.log("内置示例 · o200k_base · tools 为工具定义数组，单独计量");
console.table(rows);

// The same three passage changes as in docs/mcp.md. Count argument JSON
// only. Each separate write needs fresh revision and operation identifiers.
const passages = [
  { blockIndex: 0, choice: "guest" },
  { quote: "请进。", scope: { kind: "node", id: "guest", optionId: "accept" } },
  { quote: "请下山。", scope: { kind: "node", id: "guest", optionId: "decline" } },
];
function passageCost(ops, i = 0) {
  const expectedRevision = createHash("sha256").update("revision" + i).digest("hex");
  const args = {
    projectId: "2bdb531f-912d-4fc3-af54-43cdb13b107c",
    documentId: "b9dd8a70-0250-476a-8dc2-25c73f0319cf",
    operationId: "b6f8069d-fbe5-4161-937a-a4e274b326d" + i,
    expectedRevision,
    passages: ops,
  };
  return encoding.encode(JSON.stringify(args), [], []).length;
}
const combined = passageCost(passages);
const separate = passages.reduce((sum, op, i) => sum + passageCost([op], i), 0);
console.log("同篇选择和两句分支 · 仅 edit_document 请求参数 · o200k_base", { combined, separate });

const timing = lines.find(line => line.startsWith("MCP_TIMING="));
if (!timing) throw new Error("未返回千篇文档性能样本");
console.log("1,000 篇合成文档 · 预热后 20 次 · 微秒");
console.table(JSON.parse(timing.slice("MCP_TIMING=".length)));
const workflow = JSON.parse(lines.find(line => line.startsWith("MCP_WORKFLOW=")).slice("MCP_WORKFLOW=".length));
const cost = field => workflow.reduce((n, call) => n + encoding.encode(JSON.stringify(call[field]), [], []).length, 0);
const scopes = workflow.map(({name, input: { knownDigest, ...scope }}) => JSON.stringify([name,scope]));
console.log("千篇审阅 → 读取一篇 → 复查 → 修改后复查两次（仅参数和返回值）", {
  calls: workflow.length, requestTokens: cost("input"), responseTokens: cost("output"),
  repeats: scopes.length - new Set(scopes).size,
  unchanged: workflow.filter(call => call.output.unchanged).length,
  localMs: +(workflow.reduce((n, call) => n + call.us, 0) / 1000).toFixed(2),
});
const budgets = {compact:875, text:2636, semantic:3954, read_documents:3954};
for (const [name, limit] of Object.entries(budgets)) {
  const sample = rows.find(row => row.name === name);
  if (!sample || sample.tokens > limit) throw new Error(name + " 超出目标或缺少数据");
}

const contexts = lines.filter(line => line.startsWith("MCP_CONTEXT="));
if (contexts.length !== 2) throw new Error("缺少项目记忆测试样本");
for (const [index, line] of contexts.entries()) {
  const outputs = JSON.parse(line.slice("MCP_CONTEXT=".length));
  console.log(index ? "千篇文档与千条记忆" : "示例项目与合成记忆");
  console.table(Object.entries(outputs).map(([budget, output]) => {
    const raw = JSON.stringify(output);
    const tokens = encoding.encode(raw, [], []).length;
    if (tokens > Number(budget) || Buffer.byteLength(raw) > 32768) throw new Error("上下文样本超过预算");
    return { budget, tokens, estimate: output.estimatedTokens, omitted: output.omitted, question: !!output.openQuestions };
  }));
}
const reviews = lines.filter(line => line.startsWith("MCP_REVIEW="));
if (reviews.length !== 2) throw new Error("缺少审阅测试样本");
for (const line of reviews) {
  const {samples, delta} = JSON.parse(line.slice("MCP_REVIEW=".length));
  const count = value => encoding.encode(JSON.stringify(value), [], []).length;
  console.log("审阅范围 · 单处修改需复核", delta.total, "篇，返回", count(delta), "Token");
  console.table(Object.entries(samples).map(([budget,{first,repeat,us}]) => {
    if (!repeat.unchanged || !first.documents.length || count(first)>Number(budget)) throw new Error("审阅预算或重复查询异常");
    return {budget, tokens:count(first), docs:first.documents.length, total:first.total, omitted:first.omittedDetails, repeat:count(repeat), us};
  }));
}

const timelines = lines.filter(line => line.startsWith("MCP_EVENTS="));
if (timelines.length !== 2) throw new Error("缺少时间线样本");
for (const line of timelines) {
  const {count,saveUs,reports} = JSON.parse(line.slice("MCP_EVENTS=".length));
  console.log(count+" 个事件，首次存储 "+saveUs+" 微秒");
  console.table(Object.entries(reports).map(([budget,r])=>{
    const n = x => encoding.encode(JSON.stringify(x), [], []).length;
    if(!r.repeat.unchanged || r.changed.unchanged || n(r.first)>Number(budget) || n(r.changed)>Number(budget)) throw new Error("时间线预算或摘要校验失败");
    return {budget,first:n(r.first),repeat:n(r.repeat),changed:n(r.changed),items:r.first.items.length,omitted:r.first.omittedDetails,queryUs:r.queryUs,updateUs:r.updateUs};
  }));
}
