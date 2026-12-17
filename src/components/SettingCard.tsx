import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { History, X } from "lucide-react";
import type { SettingCardData } from "../lib/settings";
import type { SettingHistory } from "../lib/storyTime";
import { dateLabel } from "../lib/timeline";

export function CoverImage({ src, className }: { src?: string; className: string }) {
  const [failed, setFailed] = useState("");
  if (!src || src === failed) return null;
  return <img className={className} src={src} alt="设定封面" onError={() => setFailed(src)} />;
}

export default function SettingCard({
  card,
  history,
  x,
  y,
  right,
}: {
  card: SettingCardData;
  history?: SettingHistory;
  x: number;
  y: number;
  right?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const position = () => {
      const { width, height } = el.getBoundingClientRect();
      const maxX = window.innerWidth - width - 12;
      const maxY = window.innerHeight - height - 12;
      // On a sidebar prefer the outer edge of the row. In the editor keep the pointer clear.
      const left = (right ?? x) + 14 <= maxX ? (right ?? x) + 14 : x - width - 14;
      const top = right !== undefined ? y : y + 16 <= maxY ? y + 16 : y - height - 12;
      el.style.left = Math.max(12, Math.min(maxX, left)) + "px";
      el.style.top = Math.max(12, Math.min(maxY, top)) + "px";
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [card, history, x, y, right]);
  return createPortal(
    <div className="lw-hover-card" ref={ref} role="tooltip">
      <div className="lw-card-heading">
        <CoverImage src={card.cover} className="lw-cover-image" />
        <div>
          <div className="lw-card-title">
            <strong>{card.name}</strong>
            <span data-type-color={card.color}>{card.type}</span>
          </div>
          {card.aliases && <div className="lw-card-aliases">别名　{card.aliases}</div>}
        </div>
      </div>
      {history && (
        <div className="story-history">
          <b>{history.when}</b>
          {!!history.state?.facts.length && (
            <>
              <small>此时关系与状态 · {history.state.facts.length}</small>
              {history.state.facts.slice(0, 3).map((s, i) => (
                <div key={i} className="rw-card">
                  {s}
                </div>
              ))}
              {!history.total && <small>Alt + 单击正文关联词查看全部</small>}
            </>
          )}
          {history.state?.uncertain && <small>部分关系时间待核对</small>}
          {history.total > 0 ? (
            <>
              <small>此前经历 · 共 {history.total} 条</small>
              {history.recent.map((e) => (
                <div key={e.id} className="story-recent">
                  <span>{e.time}</span>
                  <span>{e.title}</span>
                </div>
              ))}
              <div className="story-history-hint">
                <kbd>Alt</kbd> + 单击正文关联词，查看全部此前经历
              </div>
            </>
          ) : (
            <small>暂无可确认的此前经历</small>
          )}
          {!!history.conflicts && <small>部分经历的时间依据不一致，已暂时隐藏。</small>}
          <small>通用资料</small>
        </div>
      )}
      <p>{card.summary}</p>
      {card.attributes.length > 0 && (
        <dl>
          {card.attributes
            .filter((a) => !history?.state?.attributes.includes(a.key))
            .map((a) => (
              <div key={a.key}>
                <dt>{a.key}</dt>
                <dd>{a.value}</dd>
              </div>
            ))}
        </dl>
      )}
    </div>,
    document.body,
  );
}

export function SettingHistoryDialog({
  name,
  history,
  close,
}: {
  name: string;
  history: SettingHistory;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [ascending, setAscending] = useState(false);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [ascending, query]);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    closeButton.current?.focus();
    return () => dialog.close();
  }, []);
  const term = query.trim().toLowerCase().replace(/\s+/g, "");
  const groups = history.groups
    .map((group) => ({
      ...group,
      events: term
        ? group.events.filter((event) =>
            [
              event.title,
              group.clock?.name,
              dateLabel(event, group.clock),
              event.place,
              ...event.people,
            ].some((s) => s?.toLowerCase().replace(/\s+/g, "").includes(term)),
          )
        : group.events,
    }))
    .filter((group) => group.events.length);
  return (
    <dialog
      ref={ref}
      className="story-form story-experiences"
      aria-label={name + "的此前经历"}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <History size={18} />
        <strong>{name}的此前经历</strong>
        <span>共 {history.total} 条</span>
        {history.groups.some((group) => group.events.length > 1) && (
          <div className="story-tabs" role="group" aria-label="经历排序">
            <button
              type="button"
              title="最早的经历在前"
              aria-pressed={ascending}
              onClick={() => setAscending(true)}
            >
              正序
            </button>
            <button
              type="button"
              title="最近的经历在前"
              aria-pressed={!ascending}
              onClick={() => setAscending(false)}
            >
              倒序
            </button>
          </div>
        )}
        <button ref={closeButton} type="button" aria-label="关闭此前经历" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {history.total > 10 && (
        <input
          type="search"
          aria-label="搜索此前经历"
          placeholder="搜索事件、时间、人物或地点"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="story-experience-list" ref={list}>
        {!!history.state?.facts.length && (
          <section className="rw-card-state">
            <b>此时关系与状态</b>
            {history.state.facts
              .filter((s) => s.toLowerCase().includes(term))
              .map((s, i) => (
                <p key={i}>{s}</p>
              ))}
          </section>
        )}
        {groups.map(({ id, clock, when, events }) => (
          <section key={id} data-type-color={clock?.color ?? "violet"}>
            <h3>{when}</h3>
            <ol>
              {(ascending ? [...events].reverse() : events).map((event) => (
                <li key={event.id}>
                  <span>{dateLabel(event, clock)}</span>
                  <div>
                    <b>{event.title}</b>
                    {(event.people.length > 0 || event.place) && (
                      <small>{[event.people.join("、"), event.place].filter(Boolean).join(" · ")}</small>
                    )}
                    {event.description && <p>{event.description}</p>}
                    {event.outcome && <p>结果 · {event.outcome}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ))}
        {!groups.length && (
          <p>{term ? "没有匹配的此前经历。" : history.when + " · 暂无可确认的此前经历。"}</p>
        )}
      </div>
    </dialog>
  );
}
