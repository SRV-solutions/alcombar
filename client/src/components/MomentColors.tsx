import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Ban, Check } from 'lucide-react';
import { MOMENT_COLORS, momentColorInfo } from '@shared';
import './moment-colors.css';

/** Variables CSS para pintar algo con un color de la paleta (la clase `mc` las usa). */
export function momentStyle(key: string | null | undefined): CSSProperties | undefined {
  const c = momentColorInfo(key);
  return c ? ({ ['--mc-fill' as string]: c.fill, ['--mc-strong' as string]: c.strong } as CSSProperties) : undefined;
}

/** La paleta entera: un botón por color y «Sin color». */
export function ColorSwatches({ value, onChange, label = 'Color' }: { value: string | null; onChange: (key: string | null) => void; label?: string }) {
  return (
    <div className="mc-swatches" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={!value} className={`mc-swatch none${!value ? ' on' : ''}`} onClick={() => onChange(null)} title="Sin color" aria-label="Sin color">
        <Ban aria-hidden />
      </button>
      {MOMENT_COLORS.map((c) => (
        <button
          key={c.key}
          type="button"
          role="radio"
          aria-checked={value === c.key}
          className={`mc-swatch${value === c.key ? ' on' : ''}`}
          style={momentStyle(c.key)}
          onClick={() => onChange(c.key)}
          title={c.label}
          aria-label={c.label}
        >
          {value === c.key ? <Check aria-hidden /> : null}
        </button>
      ))}
    </div>
  );
}

/** Un puntito con el color elegido: al tocarlo se abre la paleta (para las tablas, donde no entra entera). */
export function ColorDot({ value, onChange, disabled, label = 'Color' }: { value: string | null; onChange: (key: string | null) => void; disabled?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const info = momentColorInfo(value);
  return (
    <div className="mc-dot-wrap" ref={ref}>
      <button
        type="button"
        className={`mc-dot${info ? '' : ' empty'}`}
        style={momentStyle(value)}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-label={`${label}: ${info?.label ?? 'sin color'}`}
        aria-expanded={open}
        title={info?.label ?? 'Sin color'}
      />
      {open ? (
        <div className="mc-pop">
          <ColorSwatches
            value={value}
            label={label}
            onChange={(k) => {
              onChange(k);
              setOpen(false);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
