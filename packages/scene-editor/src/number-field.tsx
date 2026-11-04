import { useEffect, useState } from 'react';

export function Numeric({ label, value, onCommit, min, max, step = 0.1, disabled = false }: { label: string; value: number; onCommit(value: number): void; min?: number; max?: number; step?: number; disabled?: boolean }) {
  const [text, setText] = useState(String(Number(value.toFixed(5))));
  useEffect(() => setText(String(Number(value.toFixed(5)))), [value]);
  const commit = () => {
    // Display rounding must not turn a focus/blur into a geometry edit.
    if (text === String(Number(value.toFixed(5)))) return;
    // Only an accepted value prop confirms a commit. A caller may report a
    // rejected edit without changing it, so do not leave that draft displayed.
    setText(String(Number(value.toFixed(5))));
    const number = Number(text);
    if (text.trim() && Number.isFinite(number) && (min === undefined || number >= min) && (max === undefined || number <= max)) { if (number !== value) onCommit(number); }
  };
  return <label className="number-field"><span>{label}</span><input aria-label={label} type="number" step={step} min={min} max={max} value={text} disabled={disabled} onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (!event.nativeEvent.isComposing && event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}
