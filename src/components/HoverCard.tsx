import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function HoverCard({
  x,
  y,
  right,
  children,
  className = "",
}: {
  x: number;
  y: number;
  right?: number;
  children: ReactNode;
  className?: string;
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
  }, [children, x, y, right]);
  return createPortal(
    <div className={"lw-hover-card " + className} ref={ref} role="tooltip">
      {children}
    </div>,
    document.body,
  );
}
