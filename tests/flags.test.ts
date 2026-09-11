import { describe, expect, it } from "vitest";
import {
  extractFlagReferenceContexts,
  extractFlagReferences,
  removeFlagReferences,
  removeFlagSetupAndPayoffs,
  renameFlagTokenTitles,
} from "../src/components/FlagReference";

const flag = (targetId: string, phase: "setup" | "payoff", tokenId: string, title = "旧钥匙") => ({
  type: "flagToken",
  attrs: { targetId, phase, tokenId, title },
});

describe("Flag references", () => {
  const content = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "门边出现 " }, flag("flag-1", "setup", "setup-1"), { type: "text", text: "。" }] },
      { type: "paragraph", content: [{ type: "text", text: "多年后 " }, flag("flag-1", "payoff", "payoff-1"), { type: "text", text: " 被打开。" }] },
      { type: "paragraph", content: [{ type: "text", text: "旧版 " , marks: [{ type: "flagReference", attrs: { targetId: "legacy" } }] }] },
    ],
  });

  it("extracts setup, payoff, legacy references and paragraph context", () => {
    expect(extractFlagReferences(content)).toEqual([
      { targetId: "flag-1", phase: "setup", tokenId: "setup-1" },
      { targetId: "flag-1", phase: "payoff", tokenId: "payoff-1" },
      { targetId: "legacy", phase: "setup", tokenId: null },
    ]);
    expect(extractFlagReferenceContexts(content, 20).map(({ targetId, phase, tokenId, context }) => ({ targetId, phase, tokenId, context }))).toEqual([
      { targetId: "flag-1", phase: "setup", tokenId: "setup-1", context: "门边出现 ⚑。" },
      { targetId: "flag-1", phase: "payoff", tokenId: "payoff-1", context: "多年后 ⚑ 被打开。" },
    ]);
  });

  it("renames a Flag and removes all of its references", () => {
    const renamed = renameFlagTokenTitles(content, "flag-1", "新钥匙");
    expect(JSON.parse(renamed).content[0].content[1].attrs.title).toBe("新钥匙");
    const removed = removeFlagReferences(content, "flag-1");
    expect(extractFlagReferences(removed)).toEqual([{ targetId: "legacy", phase: "setup", tokenId: null }]);
  });

  it("removes a selected setup and all payoffs without removing other Flags", () => {
    const removed = removeFlagSetupAndPayoffs(content, "flag-1", "setup-1", false, true);
    expect(extractFlagReferences(removed)).toEqual([{ targetId: "legacy", phase: "setup", tokenId: null }]);
  });
});
