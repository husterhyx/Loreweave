import { useId, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { typePalette, type TypeColor } from "../lib/settings";
import "../styles/palette.css";

type Swatch = { value: string; label: string; light?: string };

export function ColorPalette({ label, value, colors, onChange }: {
  label: string; value: string; colors: Swatch[]; onChange: (color: string) => void;
}) {
  const group = useId();
  const active = colors.find(c => c.value === value);
  return <div role="radiogroup" aria-label={label} className="lw-palette">
    <div className="lw-palette-heading">
      <span>{label}</span>
      <span aria-live="polite">{active?.label ?? "自定义"}</span>
    </div>
    <div className="lw-swatches">
      {colors.map(c => (
        <label key={c.value} title={c.label} data-type-color={c.light ? undefined : c.value}
          style={c.light ? { "--swatch-night": c.value, "--swatch-day": c.light } as CSSProperties : undefined}>
          <input name={group} type="radio" checked={value === c.value} value={c.value}
            aria-label={c.label} onChange={() => onChange(c.value)} />
          <span>{value === c.value && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
        </label>
      ))}
    </div>
  </div>;
}

const types = Object.entries(typePalette).map(([value, label]) => ({ value, label }));
export default function TypePalette({ label, value, onChange }: {
  label: string; value: string; onChange: (value: TypeColor) => void;
}) {
  return <ColorPalette label={label} value={value} colors={types} onChange={v => onChange(v as TypeColor)} />;
}
