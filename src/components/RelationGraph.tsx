import { useId, useRef, useState, useLayoutEffect } from "react";
import { Maximize, Minus, Plus, RotateCcw } from "lucide-react";
import type { Change, Layout } from "../lib/relations";
import type { ProjectDocument } from "../lib/project-api";
import { typeLabel } from "../lib/settings";
export type Edge = { f: Change; delta?: string };
type Props = {
  edges: Edge[];
  docs: ProjectDocument[];
  focus: string;
  selected: string;
  choose: (id: string) => void;
  center: (id: string) => void;
  positions: Layout;
  place: (layout: Layout) => void;
};
const cut = (s: string, n: number) =>
  Array.from(s).length > n
    ? Array.from(s)
        .slice(0, n - 1)
        .join("") + "…"
    : s;
const colors: Record<string, string> = {
  character: "#6884be",
  group: "#3f967e",
  place: "#bc7b3f",
  item: "#b36683",
  concept: "#9a78ba",
};
export default function RelationGraph({
  edges,
  docs,
  focus,
  selected,
  choose,
  center,
  positions,
  place,
}: Props) {
  const [zoom, scale] = useState(1),
    [pan, shift] = useState({ x: 0, y: 0 });
  const host = useRef<SVGSVGElement>(null),
    drag = useRef<{ id: string; x: number; y: number; ox: number; oy: number; moving: boolean } | undefined>(
      undefined,
    );
  const marker = useId().replace(/[^a-zA-Z0-9]/g, "");
  const dense=edges.length>120;
  const simple=dense && zoom<0.65;
  // Respect SVG letterboxing for wide and tall windows.
  const [aspect,resize]=useState(760/484);
  useLayoutEffect(()=>{
    if(!dense || !host.current || typeof ResizeObserver==="undefined")return;
    const observer=new ResizeObserver(([{contentRect:r}])=>{if(r.width&&r.height)resize(r.width/r.height)});
    observer.observe(host.current);
    return ()=>observer.disconnect();
  },[dense]);
  const halfW=Math.max(380,242*aspect), halfH=Math.max(242,380/aspect);
  const outside=(a:{x:number;y:number},b=a,pad=100)=>dense && (
    Math.min(a.x,b.x)*zoom+pan.x>halfW+pad*zoom || Math.max(a.x,b.x)*zoom+pan.x< -halfW-pad*zoom ||
    Math.min(a.y,b.y)*zoom+pan.y>halfH+pad*zoom || Math.max(a.y,b.y)*zoom+pan.y< -halfH-pad*zoom);
  const doc = new Map(docs.map((d) => [d.id, d]));
  const visible = [...new Set(edges.flatMap(({ f }) => [f.subject, f.target!]).filter(Boolean))];
  if (focus && !visible.includes(focus)) visible.unshift(focus);
  // Retain a node's slot when time browsing adds/removes edges.
  const order = useRef<{ focus: string; ids: string[] }>({ focus, ids: [] });
  if (order.current.focus !== focus) order.current = { focus, ids: [] };
  const previous = new Set(order.current.ids);
  for (const id of visible) if (!previous.has(id)) order.current.ids.push(id);
  const root = focus || order.current.ids[0];
  const rest = order.current.ids.filter((i) => i !== root);
  const coords: Layout = { [root]: { x: 0, y: 0 } };
  let first = 0,
    ring = 1;
  while (first < rest.length) {
    const count = Math.min(rest.length - first, ring * 7);
    for (let i = 0; i < count; i++) {
      const angle = (i * 2 * Math.PI) / count + (count % 2 ? 0 : 0.35);
      coords[rest[first + i]] = { x: Math.cos(angle) * 238 * ring, y: Math.sin(angle) * 162 * ring };
    }
    first += count;
    ring++;
  }
  // Give a two-person graph room for labels, with the pair centered.
  const small = order.current.ids.length === 2 && edges.length <= 5;
  if (small) {
    coords[root] = { x: -152, y: 0 };
    coords[rest[0]] = { x: 152, y: 0 };
  }
  for (const id of visible) if (Object.hasOwn(positions, id)) coords[id] = positions[id];
  const pair = new Map<string, Edge[]>();
  for (const edge of edges) {
    const k = JSON.stringify([edge.f.subject, edge.f.target].sort());
    const xs = pair.get(k) || [];
    xs.push(edge);
    pair.set(k, xs);
  }
  function begin(e: React.PointerEvent, id = "") {
    const p = coords[id] || pan;
    drag.current = { id, x: e.clientX, y: e.clientY, ox: p.x, oy: p.y, moving: false };
    host.current?.setPointerCapture?.(e.pointerId);
    e.stopPropagation();
  }
  function fit() {
    const xs = visible.map((id) => coords[id].x),
      ys = visible.map((id) => coords[id].y);
    const x = Math.min(...xs),
      y = Math.min(...ys),
      width = Math.max(...xs) - x,
      height = Math.max(...ys) - y;
    const z = Math.min(1.2, (small ? 510 : 710) / (width + 178), (small ? 240 : 450) / (height + 90));
    scale(z);
    shift({ x: -(x + width / 2) * z, y: -(y + height / 2) * z });
  }
  function changeZoom(k: number) {
    const z = Math.max(0.1, Math.min(3, zoom * k));
    scale(z);
    shift({ x: (pan.x * z) / zoom, y: (pan.y * z) / zoom });
  }
  if (!visible.length)
    return <div className="rw-empty">这个时点没有符合筛选的关系。可以添加初始关系，或选择较晚的事件。</div>;
  return (
    <div className="rw-canvas">
      <div className="rw-tools">
        <button title="缩小" onClick={() => changeZoom(0.85)}>
          <Minus size={15} />
        </button>
        <small>{Math.round(zoom * 100)}%</small>
        <button title="放大" onClick={() => changeZoom(1.18)}>
          <Plus size={15} />
        </button>
        <button title="适应画布" onClick={fit}>
          <Maximize size={15} />
        </button>
        <button
          title="重排节点"
          onClick={() => {
            place({});
            shift({ x: 0, y: 0 });
            scale(1);
          }}
        >
          <RotateCcw size={15} />
        </button>
      </div>
      <svg
        ref={host}
        role="group"
        aria-label="动态关系图"
        viewBox={small ? "-280 -136 560 272" : "-380 -242 760 484"}
        onPointerDown={(e) => begin(e)}
        onPointerCancel={() => (drag.current = undefined)}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = undefined;
          if (d && !d.moving) {
            if (d.id) center(d.id);
            else choose("");
          }
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x,
            dy = e.clientY - d.y;
          if (!d.moving && Math.abs(dx) + Math.abs(dy) < 4) return;
          d.moving = true;
          const ratio = (host.current?.getScreenCTM?.()?.a || 1) * (d.id ? zoom : 1);
          const point = { x: d.ox + dx / ratio, y: d.oy + dy / ratio };
          if (d.id) place({ ...positions, [d.id]: point });
          else shift(point);
        }}
      >
        <defs>
          <marker
            id={marker}
            markerWidth="7"
            markerHeight="7"
            refX="6"
            refY="3"
            orient="auto-start-reverse"
            viewBox="0 0 6 6"
          >
            <path fill="var(--mc-muted)" d="M0 0 6 3 0 6z" />
          </marker>
        </defs>
        <g transform={"translate(" + pan.x + " " + pan.y + ") scale(" + zoom + ")"}>
          {[...pair.values()].flatMap((group) =>
            group.map(({ f, delta }, i) => {
              const a = coords[f.subject],
                b = coords[f.target!];
              if (!a || !b) return null;
              if(selected!==f.id && outside(a,b,120+group.length*125)) return null;
              const dx = b.x - a.x,
                dy = b.y - a.y;
              // A pair has one set of lanes in canvas coordinates. Reversing
              // the arrow must not reflect an edge onto another lane.
              const horizontal = Math.abs(dx) >= Math.abs(dy);
              const lane = i - (group.length - 1) / 2;
              const midX = (a.x + b.x) / 2,
                midY = (a.y + b.y) / 2;
              const cx = midX + (horizontal ? 0 : lane * 122);
              const cy = midY + (horizontal ? lane * 36 : 0);
              const port = (p: { x: number; y: number }, sign: number) => {
                const distance = Math.min(0.45, 1 / Math.max(Math.abs(dx) / 63, Math.abs(dy) / 28));
                if (group.length === 1)
                  return { x: p.x + sign * dx * distance, y: p.y + sign * dy * distance };
                const t = (2 * lane) / (group.length - 1);
                return horizontal
                  ? { x: p.x + sign * Math.sign(dx) * Math.min(63, Math.abs(dx) * 0.45), y: p.y + t * 16 }
                  : { x: p.x + t * 44, y: p.y + sign * Math.sign(dy) * Math.min(28, Math.abs(dy) * 0.45) };
              };
              const start = port(a, 1),
                end = port(b, -1);
              const controlX = 2 * cx - (start.x + end.x) / 2,
                controlY = 2 * cy - (start.y + end.y) / 2;
              const line = ["M", start.x, start.y, "Q", controlX, controlY, end.x, end.y].join(" ");
              const conflict = delta === "待核对";
              const caption = conflict
                ? "待核对"
                : f.value + (f.reverse && f.reverse !== f.value ? " / " + f.reverse : "");
              const half = Math.min(56, 14 + Math.ceil(Array.from(caption).length * 5.4));
              return (
                <g
                  key={f.id}
                  className="rw-edge"
                  data-delta={delta}
                  data-active={selected === f.id}
                  aria-pressed={selected === f.id}
                  role="button"
                  tabIndex={0}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => choose(f.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      choose(f.id);
                    }
                  }}
                >
                  <title>{caption}</title>
                  <path
                    fill="none"
                    d={line}
                    markerEnd={conflict || f.reverse === f.value ? undefined : "url(#" + marker + ")"}
                    markerStart={
                      !conflict && f.reverse && f.reverse !== f.value ? "url(#" + marker + ")" : undefined
                    }
                  />
                  {(!simple || selected===f.id) && <><rect x={cx - half} y={cy - 12} width={half * 2} height="24" rx="8" />
                  <text x={cx} y={cy + 4}>
                    {cut(caption, 8)}
                  </text></>}
                </g>
              );
            }),
          )}
          {visible.map((id) => {
            const item = doc.get(id),
              p = coords[id];
            if(outside(p) && id!==focus) return null;
            return (
              <g
                key={id}
                className="rw-node"
                data-focus={id === focus}
                transform={"translate(" + p.x + " " + p.y + ")"}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter") center(id);
                }}
                onPointerDown={(e) => begin(e, id)}
              >
                <title>{item?.title || "设定已删除"}</title>
                <rect x="-61" y="-26" width="122" height="52" rx="12" />
                <text y="-3">{cut(item?.title || "已删除", 8)}</text>
                {!simple && <text y="15" className="rw-type">
                  {item ? typeLabel(item) : "待核对"}
                </text>}
                <circle cx="-57" cy="-19" r="5" fill={colors[item?.setting?.base || ""] || "#9781bb"} />
              </g>
            );
          })}
        </g>
      </svg>
      <small className="rw-legend">点节点聚焦 · 拖动固定位置 · 点连线查看详情</small>
    </div>
  );
}
