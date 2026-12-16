import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Link2, Search } from "lucide-react";
import type { ProjectDocument } from "../lib/project-api";
import { settingTypes, typeLabel } from "../lib/settings";
import "../styles/searchSelect.css";

export type Choice = {
  id: string;
  label: string;
  detail?: string;
  aliases?: string[];
};

export function documentChoice(doc: ProjectDocument): Choice {
  return {
    id: doc.id,
    label: doc.title,
    detail:
      doc.kind === "setting"
        ? doc.setting?.custom
          ? doc.setting.custom + " · " + settingTypes[doc.setting.base]
          : typeLabel(doc)
        : { body: "正文", note: "补充说明", flag: "Flag" }[doc.kind],
    aliases: doc.setting?.aliases.map((a) => a.name),
  };
}

type Props = {
  label: string;
  value: string;
  options: Choice[];
  change: (id: string) => void;
  empty?: string;
  missing?: string;
  placeholder?: string;
  prefer?: string;
  linked?: boolean;
  disabled?: boolean;
  id?: string;
};

const describe = (item: Choice) => [item.label, item.detail].filter(Boolean).join(" · ");
const batch = 40;
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, "");

function matchingOptions(options: Choice[], query: string, prefer?: string) {
  const term = normalize(query);
  const hint = term || normalize(prefer ?? "");
  if (!hint) return options;
  const matches: Choice[] = [];
  const others: Choice[] = [];
  for (const item of options) {
    const alias = item.aliases?.find((a) => normalize(a).includes(hint));
    if (normalize(item.label).includes(hint) || alias) {
      matches.push(
        alias ? { ...item, detail: [item.detail, "别名 " + alias].filter(Boolean).join(" · ") } : item,
      );
    } else if (!term || (item.detail && normalize(item.detail).includes(term))) others.push(item);
  }
  return matches.concat(others);
}

// A search placeholder keeps the picker available even in small projects.
export default function SearchSelect(props: Props) {
  const { id, label, value, options, change, empty, missing = "原选项已不可用", disabled } = props;
  const selected = options.find((item) => item.id === value);
  if (options.length <= 10 && !props.placeholder)
    return (
      <select
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
      >
        {empty && <option value="">{empty}</option>}
        {value && !selected && <option value={value}>{missing}</option>}
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {describe(item)}
          </option>
        ))}
      </select>
    );
  return <Picker {...props} selected={selected} />;
}

function Picker({
  id,
  label,
  value,
  selected,
  options,
  change,
  empty,
  missing = "原选项已不可用",
  placeholder,
  prefer,
  disabled,
  linked,
}: Props & { selected?: Choice }) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  // The typed query is temporary. Only an explicit choice changes the stored ID.
  const [query, setQuery] = useState<string | null>(null);
  const [cursor, setCursor] = useState(-1);
  const [limit, setLimit] = useState(batch);
  const open = query !== null && !disabled;
  const display = selected
    ? linked
      ? selected.label
      : describe(selected)
    : value
      ? missing
      : placeholder
        ? ""
        : empty;
  const results = useMemo(() => {
    if (query === null) return [];
    const items = matchingOptions(options, query, prefer);
    if (query.trim()) return items;
    const initial = selected ? [selected, ...items.filter((item) => item.id !== selected.id)] : items;
    return empty ? [{ id: "", label: empty }, ...initial] : initial;
  }, [options, query, prefer, selected, empty]);
  function search(text: string) {
    setQuery(text);
    setCursor(text.trim() ? 0 : -1);
    setLimit(batch);
    if (menu.current) menu.current.scrollTop = 0;
  }
  function choose(item: Choice) {
    setQuery(null);
    if (item.id !== value) change(item.id);
  }

  // The field may be at the bottom of a scrolling dialog. Keep the list visible on either side.
  useLayoutEffect(() => {
    if (!open) return;
    const node = menu.current!;
    function position(event?: Event) {
      if (event?.target === node) return;
      const r = input.current!.getBoundingClientRect();
      const width = Math.min(innerWidth - 24, Math.max(r.width, 300));
      const below = innerHeight - r.bottom;
      const above = below < 260 && r.top > below;
      Object.assign(node.style, {
        width: width + "px",
        left: Math.max(12, Math.min(r.right - width, innerWidth - width - 12)) + "px",
        top: above ? "auto" : r.bottom + 5 + "px",
        bottom: above ? innerHeight - r.top + 5 + "px" : "auto",
        maxHeight: Math.min(260, (above ? r.top : below) - 16) + "px",
      });
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open && cursor >= 0) menu.current?.children[cursor]?.scrollIntoView?.({ block: "nearest" });
  }, [open, cursor]);

  return (
    <span className="lw-picker">
      {linked && selected && !open && <Link2 size={14} className="lw-picker-link" />}
      {placeholder && !linked && !disabled && (!value || open) && (
        <Search size={14} className="lw-picker-search" />
      )}
      <input
        ref={input}
        id={id}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && results[cursor] ? listId + "-" + cursor : undefined}
        autoComplete="off"
        disabled={disabled}
        title={selected ? describe(selected) : display}
        placeholder={placeholder ?? "输入关键词搜索"}
        value={query ?? display ?? ""}
        onClick={() => {
          if (!open) search("");
        }}
        onFocus={(e) => e.target.select()}
        onChange={(e) => search(e.target.value)}
        onBlur={() => setQuery(null)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setQuery(null);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (!open) search("");
            else if (results[cursor]) choose(results[cursor]);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return search("");
            const next = Math.min(results.length - 1, Math.max(0, cursor + (e.key === "ArrowDown" ? 1 : -1)));
            setCursor(next);
            if (next >= limit) setLimit(limit + batch);
          }
        }}
      />
      <ChevronDown size={14} className="lw-picker-arrow" />
      {open && (
        <span
          className="lw-picker-list"
          ref={menu}
          id={listId}
          role="listbox"
          aria-label={label + "选项"}
          onMouseDown={(e) => e.preventDefault()}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (limit < results.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 48)
              setLimit(limit + batch);
          }}
        >
          {results.slice(0, limit).map((item, i) => (
            <span
              key={item.id}
              role="option"
              id={listId + "-" + i}
              aria-selected={item.id === value}
              data-active={i === cursor}
              onClick={(e) => {
                e.preventDefault();
                choose(item);
              }}
            >
              <span>
                {item.label}
                {item.detail && <em>{item.detail}</em>}
              </span>
              {item.id === value && <Check size={14} />}
            </span>
          ))}
          {!results.length && <span role="status">没有匹配项</span>}
        </span>
      )}
    </span>
  );
}
