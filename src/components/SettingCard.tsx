import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SettingCardData } from "../lib/settings";

export function CoverImage({ src, className }: { src?: string; className: string }) {
  const [failed, setFailed] = useState("");
  if (!src || src === failed) return null;
  return <img className={className} src={src} alt="设定封面" onError={() => setFailed(src)} />;
}

export default function SettingCard({
  card,
  x,
  y,
  right,
}: {
  card: SettingCardData;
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
  }, [card, x, y, right]);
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
      <p>{card.summary}</p>
      {card.attributes.length > 0 && (
        <dl>
          {card.attributes.map((a) => (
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
