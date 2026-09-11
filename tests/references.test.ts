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
      content: [{ type: "paragraph", content: [
        textNode("已手动链接", [{ type: "manualLink", attrs: { targetId: "body-1" } }]),
        textNode("设定", [{ type: "documentReference", attrs: { targetId: "setting-1" } }]),
        textNode("再次设定", [{ type: "documentReference", attrs: { targetId: "setting-1" } }]),
      ] }],
    });
    const transformed = addDocumentReferences(JSON.parse(content), [{ id: "body-1", title: "已手动链接", preview: "" }, { id: "setting-2", title: "设定", preview: "" }]);
    expect(transformed.content?.[0].content?.[0]).toEqual(textNode("已手动链接", [{ type: "manualLink", attrs: { targetId: "body-1" } }]));
    expect(extractReferenceIds(content)).toEqual(["setting-1"]);
    expect(countReferenceOccurrences(content, "setting-1")).toBe(2);
    expect(extractManualDocumentLinkIds(content)).toEqual(["body-1"]);
    expect(countManualDocumentLinkOccurrences(content, "body-1")).toBe(1);
  });

  it("removes only references for the deleted target", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [
        textNode("甲", [{ type: "documentReference", attrs: { targetId: "a" } }]),
        textNode("乙", [{ type: "documentReference", attrs: { targetId: "b" } }]),
        textNode("丙", [{ type: "manualLink", attrs: { targetId: "a" } }]),
      ] }],
    });
    expect(extractReferenceIds(removeDocumentReferences(content, "a"))).toEqual(["b"]);
    expect(extractManualDocumentLinkIds(removeManualDocumentLinks(content, "a"))).toEqual([]);
  });
});
