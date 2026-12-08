import { useEffect, useState } from "react";
import type { Prototype } from "./model";

type ActivityPrototype = Pick<Prototype, "status" | "generationActivity" | "generationTools" | "generationStartedAt" | "generationUpdatedAt">;
const outputCount = new Intl.NumberFormat("en-US");

function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Activity reports received events; elapsed time never advances completion. */
export function GenerationActivity({ prototype }: { prototype: ActivityPrototype }) {
  const [now, setNow] = useState(() => Date.now());
  const working = prototype.status === "generating";
  useEffect(() => {
    if (!working) return;
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || (typeof document !== "undefined" && document.hidden)) return;
      timer = window.setInterval(() => setNow(Date.now()), 1_000);
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setNow(Date.now());
        start();
      }
    };
    start();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [working]);
  if (!working) return null;

  const activity = prototype.generationActivity;
  const lastUpdate = prototype.generationUpdatedAt ?? prototype.generationStartedAt ?? now;
  const quiet = now - lastUpdate >= 30_000;
  const tool = prototype.generationTools?.findLast((item) => item.status === "active");
  const label = quiet ? "Waiting for the next update"
    : activity?.state === "responding" ? "Receiving output"
    : tool !== undefined ? tool.label : "Working on the current task";
  return <div className={`generation-activity${quiet ? " quiet" : ""}`} aria-live="off">
    <span className="generation-activity-label" role="status"><span className="generation-activity-dot" aria-hidden="true" />{label}</span>
    {prototype.generationStartedAt === undefined ? null : <span className="generation-elapsed">{duration(now - prototype.generationStartedAt)} elapsed</span>}
    {activity?.outputCharacters ? <span className="generation-activity-detail">{outputCount.format(activity.outputCharacters)} characters received</span> : null}
    {quiet ? <span className="generation-activity-quiet">No new activity for {duration(now - lastUpdate)}. Waiting for the next update.</span> : null}
  </div>;
}
