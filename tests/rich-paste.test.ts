import { readFileSync } from "node:fs";
import { Fragment, Schema, Slice } from "@tiptap/pm/model";
import { afterEach, expect, it, vi } from "vitest";
import { importEmbeddedImage, prepareRichPaste } from "../src/lib/richPaste";

const schema = new Schema({
  nodes: {
    doc: { content: "image*" },
    image: { attrs: { src: {} } },
    text: {},
  },
});
const pngs = ["32x32", "64x64", "128x128", "Square30x30Logo"].map(name =>
  readFileSync("src-tauri/icons/" + name + ".png"));
const keys = "ABCD";
const urls = [
  "https://example.org/a.png", "blob:https://example.org/B", "blob:https://example.org/C",
  "data:image/png;base64," + pngs[3].toString("base64"),
];
const slots = urls.map((src, index) => ({
  node: schema.node("image", { src }),
  file: new File([pngs[index]], "image.png", { type: "image/png" }),
}));
const broken = Object.assign(new File([pngs[0]], "image.png", { type: "image/png" }), {
  arrayBuffer: async () => { throw Error("clipboard released"); },
});

function* orders(prefix = ""): Generator<string> {
  if (/[BC]/.test(prefix)) yield prefix;
  if (prefix.length < 5) for (const key of keys) yield* orders(prefix + key);
}

afterEach(() => { vi.unstubAllGlobals(); });

// Exercise only collisions: an attachment count that fits multiple clipboard
// layouts. Test one unreadable slot at a time, including ordinary URL files.
it.each(["BC", "B", "C", ""])("never swaps pictures with one unreadable file and readable Blobs [%s]", async available => {
  vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
  vi.stubGlobal("fetch", async (url: string) => {
    const index = urls.indexOf(url);
    return { ok: available.includes(keys[index]), blob: async () => slots[index].file };
  });
  let cases = 0;
  for (const order of orders()) {
    const slice = new Slice(Fragment.fromArray([...order].map(key => slots[keys.indexOf(key)].node)), 0, 0);
    const layouts = new Set<string>();
    for (const list of [order, order.replaceAll("A", ""), order.replace(/[AD]/g, "")]) {
      layouts.add(list);
      layouts.add([...new Set(list)].join(""));
    }
    for (const layout of layouts) {
      if (![...layouts].some(other => other !== layout && other.length === layout.length)) continue;
      for (let bad = 0; bad < layout.length; bad++) {
        const files = [...layout].map((key, i) => i === bad ? broken : slots[keys.indexOf(key)].file);
        const prepare = prepareRichPaste(slice, { files } as unknown as DataTransfer, "p")!;
        await prepare(async requests => {
          for (const request of requests) {
            if (request.kind !== "embedded") throw Error("unexpected project asset");
            const expected = urls.indexOf(request.src);
            const actual = await importEmbeddedImage(request, async data => data.bytes).catch(() => null);
            if (actual ? !pngs[expected].equals(actual) : expected === 3 || available.includes(keys[expected])) {
              throw Error(`正文 ${order} 附件 ${layout} 第 ${bad + 1} 张失效，${keys[expected]} ${actual ? "错图" : "缺失"}`);
            }
          }
          return null;
        });
        cases++;
      }
    }
  }
  expect(cases).toBe(5296);
}, 30_000);
