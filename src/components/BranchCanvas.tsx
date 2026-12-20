import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowDown,
  ArrowRight,
  Check,
  CircleDot,
  Diamond,
  Flag,
  GitBranch,
  GitMerge,
  Maximize,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import {
  kinds,
  layout,
  width,
  height,
  statuses,
  type BranchNode,
  type Story,
  type Point,
  type Run,
} from "../lib/branches";

export const symbols = {
  choice: GitBranch,
  condition: Diamond,
  event: CircleDot,
  ending: Flag,
  merge: GitMerge,
};
type View = Point & { zoom: number };
const initialView: View = { x: 0, y: 0, zoom: 1 };

// Zooming over empty space or narrowing a window can move every node offscreen.
// Preserve the pointer anchor unless we need to bring the nearest node back.
function keepVisible(view: View, positions: Map<string, Point>, stage: HTMLElement): View {
  const w = stage.clientWidth,
    h = stage.clientHeight;
  if (!w || !h) return view;
  const padX = Math.min(w / 2, (width * view.zoom) / 2, 48);
  const padY = Math.min(h / 2, (height * view.zoom) / 2, 32);
  let closest = Infinity,
    result = view;
  for (const pos of positions.values()) {
    const x = view.x + (pos.x + width / 2) * view.zoom;
    const y = view.y + (pos.y + height / 2) * view.zoom;
    const dx = Math.min(w - padX, Math.max(padX, x)) - x;
    const dy = Math.min(h - padY, Math.max(padY, y)) - y;
    if (!dx && !dy) return view;
    const distance = dx * dx + dy * dy;
    if (distance < closest) {
      closest = distance;
      result = { ...view, x: view.x + dx, y: view.y + dy };
    }
  }
  return result;
}
type Props = {
  audit?: import("../lib/audit").AuditLink;
  story: Story;
  group: string;
  selected?: string;
  run?: Run;
  preview: boolean;
  active: boolean;
  select: (n?: BranchNode) => void;
  add: (from?: BranchNode, point?: Point) => void;
  move: (n?: BranchNode, point?: Point) => void;
  title: (n: BranchNode) => string;
  jump?: { id: string };
};
export default function BranchCanvas({
  story,
  group,
  selected,
  run,
  preview,
  active,
  select,
  add,
  move,
  title,
  jump,
  audit,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [horizontal, rotate] = useState(false);
  const [camera, setCamera] = useState<View>(initialView);
  const manual = useRef(new Set<string>());
  const saved = useRef(new Map<string, View>());
  const key = group + ":" + horizontal;
  const [temp, drag] = useState<{ id: string; pos: Point }>();
  const pan = useRef<{ id?: string; start: Point; origin: Point; changed: boolean }>(undefined);
  const nodes = useMemo(() => story.nodes.filter((n) => n.groupId === group), [story.nodes, group]);
  const edges = useMemo(() => {
    const pairs = new Map<string, typeof story.links>();
    for (const edge of story.links) {
      const k = JSON.stringify([edge.from, edge.to]);
      const current = pairs.get(k) ?? [];
      current.push(edge);
      pairs.set(k, current);
    }
    return [...pairs.values()];
  }, [story.links]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const positions = useMemo(() => layout(nodes, story.links, horizontal), [nodes, story.links, horizontal]);
  const at = (id: string) => (temp?.id === id ? temp.pos : positions.get(id)!);
  const change = useCallback(
    (view: View) => {
      saved.current.set(key, view);
      setCamera(view);
    },
    [key],
  );
  function fit() {
    manual.current.delete(key);
    const el = root.current;
    if (!el || !nodes.length || !el.clientWidth || !el.clientHeight) return;
    const x = Array.from(positions.values(), (p) => p.x),
      y = Array.from(positions.values(), (p) => p.y);
    const left = Math.min(...x),
      top = Math.min(...y),
      w = Math.max(...x) - left + width,
      h = Math.max(...y) - top + height;
    const zoom = Math.max(0.22, Math.min(1, (el.clientWidth - 60) / w, (el.clientHeight - 92) / h));
    change({
      zoom,
      x: (el.clientWidth - w * zoom) / 2 - left * zoom,
      y: (el.clientHeight - h * zoom) / 2 - top * zoom - 18,
    });
  }
  useLayoutEffect(() => {
    if (!active) return;
    const prev = saved.current.get(key);
    if (prev && manual.current.has(key) && root.current && nodes.length) {
      change(keepVisible(prev, positions, root.current));
    } else {
      const request = requestAnimationFrame(fit);
      return () => cancelAnimationFrame(request);
    }
  }, [key, active, nodes.length === 0]);
  useLayoutEffect(() => {
    if (!active || !root.current || typeof ResizeObserver === "undefined") return;
    const el = root.current;
    let w = el.clientWidth,
      h = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth && el.clientHeight && (el.clientWidth !== w || el.clientHeight !== h)) {
        const prev = saved.current.get(key);
        if (prev && manual.current.has(key)) change(keepVisible(prev, positions, el));
        else fit();
      }
      w = el.clientWidth;
      h = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [key, active, positions]);
  const pinned = nodes.some((n) => n.x != null);
  const wasPinned = useRef(pinned);
  useLayoutEffect(() => {
    if (wasPinned.current && !pinned) fit();
    wasPinned.current = pinned;
  }, [pinned]);
  function reveal(id: string) {
    const el = root.current,
      pos = positions.get(id);
    if (!pos || !el) return;
    const v = saved.current.get(key) ?? camera;
    const x = v.x + pos.x * v.zoom,
      y = v.y + pos.y * v.zoom;
    if (
      x < 12 ||
      y < 12 ||
      x + width * v.zoom > el.clientWidth - 12 ||
      y + height * v.zoom > el.clientHeight - 12
    )
      change({
        ...v,
        x: el.clientWidth / 2 - (pos.x + width / 2) * v.zoom,
        y: el.clientHeight / 2 - (pos.y + height / 2) * v.zoom,
      });
  }
  useLayoutEffect(() => {
    if (jump && active) reveal(jump.id);
  }, [jump]);
  const scale = useCallback(
    (factor: number, x = root.current!.clientWidth / 2, y = root.current!.clientHeight / 2) => {
      const el = root.current;
      if (!el || !positions.size || pan.current) return;
      // Wheel events can arrive in a burst before React has painted the previous step.
      const current = saved.current.get(key) ?? initialView;
      const zoom = Math.max(0.16, Math.min(2, current.zoom * factor));
      if (zoom === current.zoom) return;
      manual.current.add(key);
      change(
        keepVisible(
          {
            zoom,
            x: x - ((x - current.x) * zoom) / current.zoom,
            y: y - ((y - current.y) * zoom) / current.zoom,
          },
          positions,
          el,
        ),
      );
    },
    [key, positions, change],
  );
  useLayoutEffect(() => {
    const el = root.current;
    if (!active || !el) return;
    const wheel = (e: WheelEvent) => {
      // React delegates wheel events passively. Cancel the WebView's own scroll/zoom here.
      e.preventDefault();
      if (!e.deltaY) return;
      const rect = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      const pixels = Math.max(-300, Math.min(300, e.deltaY * unit));
      scale(1.1 ** (-pixels / 100), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [active, scale]);
  function down(e: ReactPointerEvent, id?: string) {
    if (e.button !== 0 || (preview && id)) return;
    e.stopPropagation();
    pan.current = { id, start: { x: e.clientX, y: e.clientY }, origin: id ? at(id) : camera, changed: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moving(e: ReactPointerEvent) {
    const p = pan.current;
    if (!p) return;
    const dx = e.clientX - p.start.x,
      dy = e.clientY - p.start.y;
    if (!p.changed && Math.hypot(dx, dy) < 4) return;
    p.changed = true;
    manual.current.add(key);
    if (p.id) drag({ id: p.id, pos: { x: p.origin.x + dx / camera.zoom, y: p.origin.y + dy / camera.zoom } });
    else change({ ...camera, x: p.origin.x + dx, y: p.origin.y + dy });
  }
  function end() {
    if (temp)
      move(
        nodes.find((n) => n.id === temp.id),
        temp.pos,
      );
    drag(undefined);
    pan.current = undefined;
  }
  return (
    <div
      className="br-stage"
      ref={root}
      onPointerDown={(e) => down(e)}
      onPointerMove={moving}
      onPointerUp={end}
      onPointerCancel={() => {
        pan.current = undefined;
        drag(undefined);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (preview) return;
        const rect = root.current!.getBoundingClientRect();
        add(undefined, {
          x: (e.clientX - rect.left - camera.x) / camera.zoom - width / 2,
          y: (e.clientY - rect.top - camera.y) / camera.zoom - height / 2,
        });
      }}
    >
      <div
        className="br-plane"
        style={{ transform: "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.zoom + ")" }}
      >
        <svg className="br-lines" width="1" height="1">
          <defs>
            <marker
              id="br-arrow"
              orient="auto"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3"
              viewBox="0 0 7 6"
            >
              <path d="M0 0L6 3L0 6" fill="context-stroke" />
            </marker>
          </defs>
          {edges.map((matches, i) => {
            const l = matches[0];
            if (!positions.has(l.from) || !positions.has(l.to)) return null;
            const a = at(l.from),
              b = at(l.to);
            const x1 = a.x + (horizontal ? width : width / 2),
              y1 = a.y + (horizontal ? height / 2 : height);
            const x2 = b.x + (horizontal ? -5 : width / 2),
              y2 = b.y + (horizontal ? height / 2 : -5);
            const mx = (x1 + x2) / 2,
              my = (y1 + y2) / 2;
            const d = horizontal
              ? "M" + x1 + " " + y1 + "C" + mx + " " + y1 + " " + mx + " " + y2 + " " + x2 + " " + y2
              : "M" + x1 + " " + y1 + "C" + x1 + " " + my + " " + x2 + " " + my + " " + x2 + " " + y2;
            const label =
              matches.length > 1
                ? matches
                    .map((edge) => byId.get(l.from)?.options?.find((o) => o.id === edge.optionId)?.label)
                    .join(" / ")
                : l.optionId
                  ? byId.get(l.from)?.options?.find((o) => o.id === l.optionId)?.label
                  : "";
            const lit =
              run?.status[l.from] === "reached" &&
              run.status[l.to] === "reached" &&
              (!l.optionId || matches.some((v) => run.choices[l.from] === v.optionId));
            const w = Math.min(108, (label?.length ?? 0) * 13 + 18);
            return (
              <g key={i} className={lit ? "br-lit" : ""}>
                <path
                  d={d}
                  markerEnd="url(#br-arrow)"
                  fill="none"
                  strokeWidth={lit ? 2.6 : 1.6}
                  strokeDasharray={run && !lit ? "5 4" : undefined}
                />
                {label && (
                  <g transform={"translate(" + mx + "," + my + ")"}>
                    <rect x={-w / 2} y="-11" width={w} height="22" rx="6" />
                    <text y="4" textAnchor="middle">
                      <title>{label}</title>
                      {label.length > 7 ? label.slice(0, 6) + "…" : label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
        {nodes.map((n) => {
          const p = at(n.id),
            Icon = symbols[n.kind],
            status = run?.status[n.id];
          const opt = n.options?.find((o) => o.id === run?.choices[n.id]);
          return (
            <div
              key={n.id}
              className={"br-node br-" + n.kind}
              data-status={status}
              data-picked={selected === n.id}
              style={{ left: p.x, top: p.y, width, height }}
              onFocus={(e) => {
                if (e.target.matches(":focus-visible")) reveal(n.id);
              }}
              onContextMenu={(e) => {
                e.stopPropagation();
                if (!audit || !["event", "ending", "merge"].includes(n.kind)) return;
                e.preventDefault();
                select(n);
                audit({ mode: "issues", nodeId: n.id, focus: true });
              }}
            >
              <button
                type="button"
                className="br-pick"
                aria-pressed={selected === n.id}
                title={title(n)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  down(e, n.id);
                }}
                onClick={() => select(n)}
              >
                <span>
                  <Icon size={14} />
                  {kinds[n.kind]}
                  <small>
                    {status ? (
                      status === "reached" && opt ? (
                        <>
                          <Check size={12} />
                          {opt.label}
                        </>
                      ) : (
                        statuses[status]
                      )
                    ) : n.condition?.kind === "pending" ? (
                      "待确定"
                    ) : n.condition ? (
                      "有条件"
                    ) : n.options ? (
                      n.options.length + " 个选项"
                    ) : (
                      ""
                    )}
                  </small>
                </span>
                <strong>{title(n)}</strong>
              </button>
              {!preview && n.kind !== "ending" && (
                <button
                  className="br-plus"
                  aria-label={"在" + title(n) + "后添加节点"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => add(n)}
                >
                  <Plus size={15} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="br-tools" onPointerDown={(e) => e.stopPropagation()}>
        <button title="缩小" onClick={() => scale(1 / 1.2)}>
          <Minus size={14} />
        </button>
        <small>{Math.round(camera.zoom * 100)}%</small>
        <button title="放大" onClick={() => scale(1.2)}>
          <Plus size={14} />
        </button>
        <button title="适应画布" onClick={fit}>
          <Maximize size={14} />
        </button>
        <button title="切换横向或纵向" onClick={() => rotate(!horizontal)}>
          {horizontal ? <ArrowDown size={15} /> : <ArrowRight size={15} />}
        </button>
        {!preview && nodes.some((n) => n.x != null) && (
          <button title="恢复自动布局" onClick={() => move()}>
            <RotateCcw size={14} />
          </button>
        )}
      </div>
      {!nodes.length && (
        <div className="br-empty">
          <GitBranch size={34} />
          <b>从一个事件或选择开始</b>
          <small>可以先编排剧情，之后再关联原文。</small>
          {!preview && (
            <button
              className="memory-primary"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => add()}
            >
              <Plus size={15} />
              添加第一个节点
            </button>
          )}
        </div>
      )}
    </div>
  );
}
