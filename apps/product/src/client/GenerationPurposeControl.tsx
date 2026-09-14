import "./generation-purpose.css";

export type GenerationPurposeChoice = "auto" | "design" | "prototype";

export function GenerationPurposeControl({ value, onChange, disabled = false, savedPurpose }: {
  value: GenerationPurposeChoice;
  onChange(value: GenerationPurposeChoice): void;
  disabled?: boolean;
  savedPurpose?: "design" | "prototype";
}) {
  const description = value === "design" ? "Page-by-page visual designs" : value === "prototype" ? "A working interactive prototype"
    : savedPurpose === undefined ? "Automatically choose from your request" : `Keep this App as ${savedPurpose === "design" ? "Design" : "Prototype"}`;
  return <label className="generation-purpose" title={description}>
    <span>App output</span>
    <select aria-label="App output" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as GenerationPurposeChoice)}>
      <option value="auto">Auto</option><option value="design">Design</option><option value="prototype">Prototype</option>
    </select>
    <small>{description}</small>
  </label>;
}
