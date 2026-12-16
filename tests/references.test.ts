import { describe, expect, it } from "vitest";
import {
  addDocumentReferences,
  countReferenceOccurrences,
  extractReferenceIds,
  removeDocumentReferences,
} from "../src/components/DocumentReference";
import {
  countManualDocumentLinkOccurrences,
  extractManualDocumentLinkIds,
  removeManualDocumentLinks,
} from "../src/components/ManualLink";

const textNode = (text: string, marks?: unknown[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });

describe("document references and manual links", () => {
  it("links the longest matching setting title first", () => {
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: [textNode("月影与月一起出现")] }],
    };
    const result = addDocumentReferences(content, [
      { id: "short", title: "月", preview: "" },
      { id: "long", title: "月影", preview: "" },
    ]);
    expect(result.content?.[0].content).toEqual([
      textNode("月影", [{ type: "documentReference", attrs: { targetId: "long" } }]),
      textNode("与", undefined),
      textNode("月", [{ type: "documentReference", attrs: { targetId: "short" } }]),
      textNode("一起出现", undefined),
    ]);
  });

  it("does not overwrite manual links and extracts unique reference ids", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            textNode("已手动链接", [{ type: "manualLink", attrs: { targetId: "body-1" } }]),
            textNode("设定", [{ type: "documentReference", attrs: { targetId: "setting-1" } }]),
            textNode("再次设定", [{ type: "documentReference", attrs: { targetId: "setting-1" } }]),
          ],
        },
      ],
    });
    const transformed = addDocumentReferences(JSON.parse(content), [
      { id: "body-1", title: "已手动链接", preview: "" },
      { id: "setting-2", title: "设定", preview: "" },
    ]);
    expect(transformed.content?.[0].content?.[0]).toEqual(
      textNode("已手动链接", [{ type: "manualLink", attrs: { targetId: "body-1" } }]),
    );
    expect(extractReferenceIds(content)).toEqual(["setting-1"]);
    expect(countReferenceOccurrences(content, "setting-1")).toBe(2);
    expect(extractManualDocumentLinkIds(content)).toEqual(["body-1"]);
    expect(countManualDocumentLinkOccurrences(content, "body-1")).toBe(1);
  });

  it("removes only references for the deleted target", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            textNode("甲", [{ type: "documentReference", attrs: { targetId: "a" } }]),
            textNode("乙", [{ type: "documentReference", attrs: { targetId: "b" } }]),
            textNode("丙", [{ type: "manualLink", attrs: { targetId: "a" } }]),
          ],
        },
      ],
    });
    expect(extractReferenceIds(removeDocumentReferences(content, "a"))).toEqual(["b"]);
    expect(extractManualDocumentLinkIds(removeManualDocumentLinks(content, "a"))).toEqual([]);
  });
});

describe("setting aliases", () => {
  const doc = {
    type: "doc",
    content: [{ type: "paragraph", content: [textNode("小禾、父亲、阿禾先生和阿禾")] }],
  };
  const a = {
    id: "a",
    title: "阿禾",
    preview: "",
    aliases: [
      { name: "小禾", auto: true },
      { name: "父亲", auto: false },
    ],
  };
  const b = { id: "b", title: "阿禾先生", preview: "" };
  it("only links opted-in aliases, with longest match and stable backlinks", () => {
    const result = addDocumentReferences(doc, [a, b]);
    expect(result.content?.[0].content?.map((n) => [n.text, n.marks?.[0].attrs?.targetId])).toEqual([
      ["小禾", "a"],
      ["、父亲、", undefined],
      ["阿禾先生", "b"],
      ["和", undefined],
      ["阿禾", "a"],
    ]);
    expect(countReferenceOccurrences(JSON.stringify(result), "a")).toBe(2);
    expect(addDocumentReferences(result, [{ ...a, title: "新名", aliases: [] }])).toEqual(result);
  });
  it("never assigns ambiguous names by target order", () => {
    const c = {
      ...b,
      aliases: [
        { name: "小禾", auto: true },
        { name: "父亲", auto: true },
      ],
    };
    for (const names of [
      [a, c],
      [c, a],
    ]) {
      expect(addDocumentReferences(doc, names).content?.[0].content?.[0]).toEqual(
        textNode("小禾、父亲、", undefined),
      );
    }
  });
  it("keeps a dismissed occurrence unlinked after serialization and another scan", () => {
    const skipped = textNode("小禾", [{ type: "ignoreReference" }, { type: "bold" }]);
    const changed = addDocumentReferences({ type: "paragraph", content: [skipped, textNode("小禾")] }, [a]);
    expect(addDocumentReferences(JSON.parse(JSON.stringify(changed)), [a]).content?.[0]).toEqual(skipped);
    expect(countReferenceOccurrences(JSON.stringify(changed), "a")).toBe(1);
  });
});
