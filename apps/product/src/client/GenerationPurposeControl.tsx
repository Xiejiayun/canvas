import "./generation-purpose.css";

export type GenerationPurposeChoice = "auto" | "design" | "prototype";

export function GenerationPurposeControl({ value, onChange, disabled = false, savedPurpose, compact = false, locale = "en" }: {
  value: GenerationPurposeChoice;
  onChange(value: GenerationPurposeChoice): void;
  disabled?: boolean;
  savedPurpose?: "design" | "prototype";
  compact?: boolean;
  locale?: "en" | "zh";
}) {
  const description = value === "design" ? "Page-by-page visual designs" : value === "prototype" ? "A working interactive prototype"
    : savedPurpose === undefined ? "New Apps default to interactive prototypes" : `Keep this App as ${savedPurpose === "design" ? "Design" : "Prototype"}`;
  const localizedDescription = locale === "zh" ? value === "design" ? "逐页探索视觉设计与布局" : value === "prototype" ? "可以点击和切换的交互原型"
    : savedPurpose === undefined ? "新 App 默认生成交互原型" : `保持当前${savedPurpose === "design" ? "视觉设计稿" : "交互原型"}` : description;
  return <label className={`generation-purpose${compact ? " generation-purpose-compact" : ""}`} title={localizedDescription}>
    <span>{locale === "zh" ? "输出" : "App output"}</span>
    <select aria-label="App output" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as GenerationPurposeChoice)}>
      <option value="auto">{locale === "zh" ? "自动选择" : "Auto"}</option><option value="design">{locale === "zh" ? "视觉设计稿" : "Design"}</option><option value="prototype">{locale === "zh" ? "交互原型" : "Prototype"}</option>
    </select>
    {compact ? null : <small>{localizedDescription}</small>}
  </label>;
}
