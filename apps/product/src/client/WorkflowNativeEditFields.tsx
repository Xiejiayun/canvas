import type { NativeEditWorkflowBlock } from "@societas/workflow-graph/client";
import type { WorkflowNativeTarget } from "./workflow-native-targets";

const targetKey = (target: Pick<WorkflowNativeTarget, "boardId" | "placementId" | "revisionId">) => JSON.stringify([target.boardId, target.placementId, target.revisionId]);

export function WorkflowNativeEditFields({ block, targets, disabled, onChange }: {
  block: NativeEditWorkflowBlock;
  targets: readonly WorkflowNativeTarget[];
  disabled: boolean;
  onChange(block: NativeEditWorkflowBlock): void;
}) {
  const config = block.config;
  const selected = targets.find(target => targetKey(target) === targetKey(config) && target.artifactId === config.artifactId);
  const current = targets.find(target => target.boardId === config.boardId && target.placementId === config.placementId && target.artifactId === config.artifactId);
  const choose = (target: WorkflowNativeTarget | undefined) => onChange({ ...block, config: {
    ...config, boardId: target?.boardId ?? "", placementId: target?.placementId ?? "", artifactId: target?.artifactId ?? "", revisionId: target?.revisionId ?? "",
    scope: "document", pageId: "", objectIds: [],
  } });
  return <>
    <label>Saved Poster or Scene<select aria-label="Saved Poster or Scene" disabled={disabled} value={config.revisionId === "" ? "" : targetKey(config)} onChange={event => choose(targets.find(target => targetKey(target) === event.target.value))}>
      <option value="">Choose a saved version</option>
      {selected === undefined && config.revisionId !== "" ? <option value={targetKey(config)}>Saved target · {config.revisionId.slice(-12)}</option> : null}
      {targets.map(target => <option key={targetKey(target)} value={targetKey(target)} disabled={!target.editable}>{target.title} · {target.kind === "poster" ? "Poster" : "Scene"} v{target.version}{target.editable ? "" : " · fork or unlock to edit"}</option>)}
    </select></label>
    <small>Each run uses the selected saved version. Save editor changes before selecting it. Historical versions must be forked first.</small>
    {config.revisionId === "" ? null : <p className="workflow-native-version">Fixed version: <code>{config.revisionId}</code></p>}
    {current !== undefined && current.revisionId !== config.revisionId ? <div className="workflow-native-status" role="status"><p>This placement has a newer saved version. The configured base is unchanged.</p><button type="button" disabled={disabled || !current.editable} onClick={() => choose(current)}>Use current saved version</button></div> : null}
    {config.revisionId !== "" && current === undefined ? <p role="status">Open the target canvas to inspect this saved selection. The server checks its availability before editing.</p> : null}
    <label>Edit instructions<textarea aria-label="Native edit instructions" disabled={disabled} rows={5} maxLength={20_000} value={config.intent} placeholder="Describe the changes to this Poster or Scene" onChange={event => onChange({ ...block, config: { ...config, intent: event.target.value } })} /></label>
    <label>Edit scope<select aria-label="Native edit scope" disabled={disabled || selected === undefined || !selected.editable} value={config.scope} onChange={event => {
      const scope = event.target.value as NativeEditWorkflowBlock["config"]["scope"];
      onChange({ ...block, config: { ...config, scope, pageId: scope === "page" ? selected?.pages[0]?.id ?? "" : "", objectIds: scope === "selection" ? selected?.objects.filter(item => !item.locked).slice(0, 1).map(item => item.id) ?? [] : [] } });
    }}><option value="document">Entire document</option><option value="page" disabled={selected?.kind !== "poster" || !selected.pages.length}>One Poster page</option><option value="selection" disabled={!selected?.objects.some(item => !item.locked)}>Selected objects</option></select></label>
    {config.scope === "page" ? <label>Poster page<select disabled={disabled || selected === undefined} value={config.pageId} onChange={event => onChange({ ...block, config: { ...config, pageId: event.target.value } })}>
      {!selected?.pages.some(page => page.id === config.pageId) ? <option value={config.pageId}>{config.pageId || "Choose a page"}</option> : null}
      {selected?.pages.map(page => <option key={page.id} value={page.id}>{page.name}</option>)}
    </select></label> : null}
    {config.scope === "selection" ? <fieldset className="workflow-native-selection"><legend>Objects that may change</legend>
      {config.objectIds.filter(id => !selected?.objects.some(item => item.id === id)).map(id => <p key={id}>Saved object: {id}</p>)}
      {selected?.objects.map(item => <label key={item.id}><input type="checkbox" disabled={disabled || item.locked} checked={config.objectIds.includes(item.id)} onChange={event => onChange({ ...block, config: { ...config, objectIds: event.target.checked ? [...config.objectIds, item.id] : config.objectIds.filter(id => id !== item.id) } })} /><span>{item.name || item.id}{item.locked ? " · locked" : ""}</span></label>)}
    </fieldset> : null}
  </>;
}
