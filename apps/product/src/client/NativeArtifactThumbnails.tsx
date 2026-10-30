import { useEffect, useState, type ReactNode } from "react";
import type { NativeArtifactPort } from "./native-artifact-api";
import { NativeThumbnailQueue, type NativeThumbnailScope } from "./native-thumbnail-cache";
import { ThumbnailContext } from "./native-thumbnail-context";

export function NativeArtifactThumbnails(props: { scope: NativeThumbnailScope | undefined; port: NativeArtifactPort | undefined; enabled: boolean; children: ReactNode }) {
  return props.scope === undefined || props.port === undefined ? props.children : <ThumbnailSession key={JSON.stringify(props.scope)} scope={props.scope} port={props.port} enabled={props.enabled}>{props.children}</ThumbnailSession>;
}
function ThumbnailSession({ scope, port, enabled, children }: { scope: NativeThumbnailScope; port: NativeArtifactPort; enabled: boolean; children: ReactNode }) {
  const [queue] = useState(() => new NativeThumbnailQueue(scope, port));
  useEffect(() => { queue.setEnabled(enabled); }, [enabled, queue]);
  useEffect(() => queue.retain(), [queue]);
  return <ThumbnailContext.Provider value={queue}>{children}</ThumbnailContext.Provider>;
}
