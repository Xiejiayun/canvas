import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";

export type PendingGenerationInteraction = { interaction: GenerationInteraction } & (
  | { placeholderId: string; taskId?: never }
  | { taskId: string; placeholderId?: never }
);

export function GenerationInteractionCard({ interaction, onRespond }: {
  interaction: GenerationInteraction;
  onRespond(response: GenerationInteractionResponse): Promise<void>;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [interaction.id]);
  const [choice, setChoice] = useState("");
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(() => interaction.expiresAt !== undefined && Date.now() >= Date.parse(interaction.expiresAt));
  useEffect(() => {
    if (interaction.expiresAt === undefined) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(interaction.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [interaction.expiresAt]);
  const send = async (response: GenerationInteractionResponse) => {
    if (sending || expired) return;
    setSending(true);
    setError("");
    try { await onRespond(response); }
    catch (error) { setError(error instanceof Error ? error.message : "The response could not be sent."); setSending(false); }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const freeform = answer.trim();
    if (freeform || choice) void send({ kind: "answer", answer: freeform || choice, wasFreeform: Boolean(freeform) });
  };
  return <section ref={card} className="generation-interaction" aria-label={interaction.kind === "question" ? "Question from Canvas" : "Tool permission request"}>
    <strong>{interaction.kind === "question" ? "Your input is needed" : "Permission requested"}</strong>
    {interaction.kind === "question" ? <form onSubmit={submit}>
      <p id={`question-${interaction.id}`}>{interaction.question}</p>
      <fieldset disabled={sending || expired} aria-labelledby={`question-${interaction.id}`}>
        {interaction.choices?.map((value) => <label className="generation-choice" key={value}><input type="radio" name={interaction.id} value={value} checked={choice === value && !answer} onChange={() => { setChoice(value); setAnswer(""); }} />{value}</label>)}
        {interaction.allowFreeform === false ? null : <label className="generation-answer">{interaction.choices === undefined ? "Your answer" : "Or write an answer"}<textarea aria-label="Your answer" maxLength={8_000} value={answer} onChange={(event) => { setAnswer(event.target.value); setChoice(""); }} rows={3} /></label>}
      </fieldset>
      <button className="generation-interaction-primary" type="submit" disabled={sending || expired || (!answer.trim() && !choice)}>{sending ? "Sending…" : "Send answer"}</button>
    </form> : <>
      <p>{interaction.description}</p>
      <small>{interaction.toolName}</small>
      {interaction.details === undefined ? null : <details><summary>Review operation</summary><pre>{interaction.details}</pre></details>}
      <div className="generation-permission-actions"><button className="generation-interaction-primary" type="button" disabled={sending || expired} onClick={() => void send({ kind: "permission", approved: true })}>Approve once</button><button type="button" disabled={sending || expired} onClick={() => void send({ kind: "permission", approved: false })}>Reject</button></div>
    </>}
    <small>{expired ? "This request has expired." : interaction.expiresAt === undefined ? "Waiting for your response." : <>Waiting until <time dateTime={interaction.expiresAt}>{new Date(interaction.expiresAt).toLocaleTimeString()}</time></>}</small>
    {error ? <p role="alert">{error}</p> : null}
    <button className="generation-interaction-cancel" type="button" disabled={sending || expired} onClick={() => void send({ kind: "cancel" })}>Cancel generation</button>
  </section>;
}
