import { describe, expect, it } from "vitest";
import {
  compareVersions,
  documentCharacterCount,
  documentOutline,
  documentPreviewPayload,
  documentSearchText,
  searchSnippet,
} from "../src/lib/content-utils";

const documentContent = JSON.stringify({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "第一章" }] },
    { type: "paragraph", content: [{ type: "text", text: "  林默走进城门。 " }, { type: "flagToken", attrs: { title: "伏笔：旧钥匙" } }] },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "不会进入大纲" }] },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "  空间  " }] },
  ],
});

describe("content utilities", () => {
  it("extracts searchable text including Flag titles", () => {
    expect(documentSearchText(documentContent)).toBe("第一章 林默走进城门。 伏笔：旧钥匙 不会进入大纲 空间");
    expect(documentSearchText("普通\n文本")).toBe("普通 文本");
  });

  it("only includes level 1 and 2 headings in the outline", () => {
    expect(documentOutline(documentContent)).toEqual([
      { index: 0, level: 1, title: "第一章" },
      { index: 1, level: 2, title: "空间" },
    ]);
    expect(documentOutline("not json")).toEqual([]);
  });

  it("builds a bounded preview and preserves image segments", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "abcdef" }] },
        { type: "image", attrs: { src: "asset://cover.png" } },
        { type: "paragraph", content: [{ type: "text", text: "后续内容" }] },
      ],
    });
    expect(documentPreviewPayload(content, 4)).toEqual({
      text: "abcd…",
      parts: [
        { type: "text", value: "abcd…" },
        { type: "image", value: "asset://cover.png" },
      ],
    });
    expect(documentPreviewPayload("plain\ntext", 20).text).toBe("plain\ntext");
  });

  it("counts non-whitespace characters and creates snippets at boundaries", () => {
    expect(documentCharacterCount(documentContent)).toBe(18);
    expect(documentCharacterCount("  a\n b ")).toBe(2);
    expect(searchSnippet("0123456789", 2, 3)).toBe("0123456789");
    expect(searchSnippet("a".repeat(100), 40, 4)).toMatch(/^…/);
    expect(searchSnippet("a".repeat(100), 10, 4)).toMatch(/…$/);
  });

  it("compares release versions after removing a v prefix", () => {
    expect(compareVersions("v1.2.0", "1.1.9")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0", "v1.2.0")).toBe(0);
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
  });
});
