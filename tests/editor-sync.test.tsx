// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import RichEditor from "../src/components/RichEditor";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
afterEach(cleanup);
const content = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
it("applies incoming cloud content to the open document without generating a local edit", async () => {
  const onChange = vi.fn();
  const props: ComponentProps<typeof RichEditor> = {
    documentId: "document", content: content("旧内容"), preview: false, spacing: "standard", textScale: "standard", font: "default",
    referenceTargets: [], linkTargets: [], flagPreviewTargets: [], flagInsertRequest: null, onFlagInserted: vi.fn(), imageInsertRequest: null,
    onImageInserted: vi.fn(), onImageFiles: async () => [], onImageUrls: async () => [], flagFocusRequest: null, onFlagFocused: vi.fn(),
    searchFocusRequest: null, onSearchFocused: vi.fn(), outlineFocusRequest: null, onOutlineFocused: vi.fn(), onOutlineActive: vi.fn(),
    onRemoveFlagSetupAndPayoffs: () => null, onNavigate: vi.fn(), onChange,
  };
  const view = render(<RichEditor {...props} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("旧内容"));
  view.rerender(<RichEditor {...props} content={content("云端新内容")} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容"));
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(<RichEditor {...props} content={JSON.stringify({ content: [{ content: [{ text: "云端新内容", type: "text" }], type: "paragraph" }], type: "doc" })} />);
  expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容");
  expect(onChange).not.toHaveBeenCalled();
});
