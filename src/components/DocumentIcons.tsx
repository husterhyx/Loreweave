import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, Search, X } from "lucide-react";
import catalog from "../lib/icon-catalog.json";
import { glyphs } from "../lib/icon-glyphs";
import type { DocumentKind, ProjectDocument } from "../lib/project-api";
import { ColorPalette } from "./ColorPalette";
import "../styles/document-icons.css";

const byId = new Map(catalog.icons.map(i => [i.id, i]));
const groups = Array.from(new Set(catalog.icons.map(i => i.group)));
const common = ["file-text", "notebook-pen", "scroll-text", "flag", "user", "users", "map-pin", "package",
  "lightbulb", "book-open", "star", "heart", "key", "crown", "sword", "shield", "castle", "map",
  "compass", "gem", "sparkles", "clock", "git-branch", "clapperboard"];
const recentKey = "loreweave.recent-icons";
const colors = new Map(catalog.colors.map(c => [c.value, c]));

function recentIcons(): string[] {
  try {
    const recent = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(recent) ? recent.filter(id => byId.has(id)).slice(0,24) : [];
  } catch { return []; }
}

export function DocumentIcon({ icon, kind, color, size = 15 }: {
  icon: string; kind: DocumentKind; color?: string; size?: number;
}) {
  const Icon = glyphs[byId.has(icon) ? icon : catalog.defaults[kind]] ?? glyphs["file-text"];
  const value = color?.toLowerCase() || catalog.colors[0].value;
  const swatch = colors.get(value);
  return <Icon className="document-icon" size={size} strokeWidth={1.7}
    style={{ "--icon-night": value, "--icon-day": swatch?.light ?? value } as CSSProperties} />;
}

export function DocumentIconPicker({ doc, change, close, anchor }: {
  doc: ProjectDocument; change: (patch: Partial<Pick<ProjectDocument, "icon" | "iconColor">>) => void;
  close: () => void; anchor: HTMLButtonElement;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("全部");
  const [recent, setRecent] = useState(recentIcons);
  const [hovered, hover] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const selected = byId.get(doc.icon || catalog.defaults[doc.kind]);
  const fields = query.trim().toLowerCase().split(/\s+/);
  const rows = group === "最近" || group === "常用"
    ? (group === "最近" ? recent : common).map(id => byId.get(id)!)
    : catalog.icons.filter(i => group === "全部" || i.group === group);
  const matches = rows.filter(i => fields.every(term =>
    [i.label, i.id, i.keywords, i.group].some(v => v.includes(term))));
  const reset = doc.kind === "setting" && doc.setting
    ? catalog.defaults[doc.setting.base] ?? catalog.defaults.setting
    : catalog.defaults[doc.kind];
  useLayoutEffect(() => {
    const box = panel.current!;
    function position() {
      const r = anchor.getBoundingClientRect();
      box.style.left = Math.max(10, Math.min(r.left, innerWidth - box.offsetWidth - 12)) + "px";
      box.style.top = Math.max(10, Math.min(r.bottom + 8, innerHeight - box.offsetHeight - 12)) + "px";
    }
    position();
    window.addEventListener("resize",position);
    window.addEventListener("scroll",position,true);
    return () => {
      window.removeEventListener("resize",position);
      window.removeEventListener("scroll",position,true);
    };
  }, [anchor, group, query]);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!panel.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [anchor,close]);
  useEffect(() => {
    if (grid.current) grid.current.scrollTop = 0;
    hover(undefined);
  }, [group,query]);
  function pick(id: string) {
    const next = [id,...recent.filter(i => i !== id)].slice(0,24);
    setRecent(next);
    try { localStorage.setItem(recentKey,JSON.stringify(next)); } catch { /* storage is optional */ }
    change({ icon: id });
  }
  const preview = (hovered && byId.get(hovered)) || selected;
  return createPortal(<div ref={panel} className="lw-icon-picker" role="dialog" aria-label="选择图标"
    onKeyDown={e => {
      if (e.key === "Escape") { e.stopPropagation(); close(); anchor.focus(); }
    }}>
    <header><b>选择图标</b>
      <button type="button" onClick={() => change({icon:reset,iconColor:catalog.colors[0].value})}>
        <RotateCcw size={13}/>恢复默认</button>
      <button type="button" aria-label="关闭图标库" onClick={() => { close(); anchor.focus(); }}><X size={17}/></button>
    </header>
    <div className="lw-icon-search"><Search size={15}/>
      <input autoFocus aria-label="搜索图标" placeholder="搜索图标、关键词或英文名称" value={query}
        onChange={e => { setQuery(e.target.value); setGroup("全部"); }} />
      {query && <button aria-label="清空搜索" onClick={() => setQuery("")}><X size={14}/></button>}
    </div>
    <div className="lw-icon-groups">
      {["全部","常用","最近"].map(g => <button key={g} aria-pressed={group === g}
        onClick={() => {setGroup(g);setQuery("");}}>{g}</button>)}
      <select aria-label="图标分类" value={groups.includes(group) ? group : ""}
        onChange={e => { setGroup(e.target.value || "全部"); setQuery(""); }}>
        <option value="">按分类浏览</option>{groups.map(g => <option key={g}>{g}</option>)}
      </select>
    </div>
    <div className="lw-icon-grid" ref={grid} onMouseLeave={() => hover(undefined)}>
      {matches.map(({id,label}) => {
        const Icon = glyphs[id];
        return <button key={id} title={label} aria-label={label} aria-pressed={selected?.id === id}
          onMouseEnter={() => hover(id)} onFocus={() => hover(id)} onBlur={() => hover(undefined)}
          onClick={() => pick(id)}><Icon size={19} strokeWidth={1.7}/></button>;
      })}
      {!matches.length && <p>{group === "最近" ? "选过的图标会出现在这里" : "未找到图标，换个关键词试试"}</p>}
    </div>
    <div className="lw-icon-caption">
      <DocumentIcon icon={preview?.id ?? doc.icon} kind={doc.kind} color={doc.iconColor} size={17}/>
      {preview?.label ?? "原图标"}<small>{matches.length} 个图标</small>
    </div>
    <ColorPalette label="图标颜色" value={doc.iconColor?.toLowerCase() || catalog.colors[0].value}
      colors={catalog.colors} onChange={iconColor => change({ iconColor })} />
  </div>, document.body);
}
