import { invoke } from "./project-api";
import type { Projection, Option } from "./branches";

export type Decision = { nodeId: string; optionId: string };
export type Progress = {
  page: string;
  scroll: number;
  trail: Decision[];
  startId?: string;
  seed?: string;
};
export type Page = { id: string; title: string; content: string; text: string; prior: boolean };
export type ReadingResult = Projection & {
  reading: {
    pages: Page[];
    prompt?: { documentId: string; nodeId: string; title: string; options: Option[] };
    problem?: { documentId: string; message: string };
    warnings: string[];
    matches: string[];
    trail: Decision[];
  };
};
export const progressKey = (projectId: string) => "loreweave.trial.1." + projectId;
export function resume(projectId: string): Progress | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(progressKey(projectId)) || "null");
    if (
      value &&
      typeof value.page === "string" &&
      Number.isFinite(value.scroll) &&
      value.scroll >= 0 &&
      (!value.startId || typeof value.startId === "string") &&
      (!value.seed || typeof value.seed === "string") &&
      Array.isArray(value.trail) &&
      value.trail.every((d: Decision) => d && typeof d.nodeId === "string" && typeof d.optionId === "string")
    )
      return value;
  } catch {
    /* Discard malformed local progress. */
  }
}
export function saveProgress(projectId: string, progress: Progress) {
  try {
    localStorage.setItem(progressKey(projectId), JSON.stringify(progress));
    return true;
  } catch {
    return false;
  }
}
export function readRoute(projectId: string, routeId: string, trial?: Progress) {
  const request = trial
    ? { reading: { mode: "trial", startId: trial.startId }, trail: trial.trail, seed: trial.seed }
    : { reading: { mode: "preview" }, routeId: routeId || undefined };
  return invoke<ReadingResult>("preview_route", { projectId, request });
}

export function positionAfterRead(result: ReadingResult, requested: Progress, rewind: boolean) {
  const { pages, prompt, problem, trail } = result.reading;
  const visible = pages.filter((p) => !p.prior);
  const reset = trail.length < requested.trail.length;
  const current = visible.find((p) => p.id === requested.page);
  const tail = visible.at(-1);
  const page = rewind || reset ? tail?.id : (current?.id ?? visible[0]?.id);
  const scroll = current?.id === page && !reset && !rewind ? requested.scroll : 0;
  return { page: page ?? prompt?.documentId ?? problem?.documentId ?? "", scroll, reset };
}
