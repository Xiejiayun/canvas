import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { NativeArtifactPort } from "./native-artifact-api";
import { createNativeThumbnailStore, NativeThumbnailQueue, type NativeThumbnailScope } from "./native-thumbnail-cache";
import { SharedThumbnailStoreContext, ThumbnailContext } from "./native-thumbnail-context";

/** Shares a single IndexedDB connection across all thumbnail queues inside a tree (e.g. Home grid). */
export function SharedNativeThumbnailStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => createNativeThumbnailStore());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) store.dispose(); });
    };
  }, [store]);
  return <SharedThumbnailStoreContext.Provider value={store}>{children}</SharedThumbnailStoreContext.Provider>;
}

export function NativeArtifactThumbnails(props: { scope: NativeThumbnailScope | undefined; port: NativeArtifactPort | undefined; enabled: boolean; children: ReactNode }) {
  return props.scope === undefined || props.port === undefined ? props.children : <ThumbnailSession key={JSON.stringify(props.scope)} scope={props.scope} port={props.port} enabled={props.enabled}>{props.children}</ThumbnailSession>;
}
function ThumbnailSession({ scope, port, enabled, children }: { scope: NativeThumbnailScope; port: NativeArtifactPort; enabled: boolean; children: ReactNode }) {
  const sharedStore = useContext(SharedThumbnailStoreContext);
  const [queue] = useState(() => sharedStore === undefined
    ? new NativeThumbnailQueue(scope, port)
    : new NativeThumbnailQueue(scope, port, sharedStore, undefined, { ownsStore: false }));
  useEffect(() => { queue.setEnabled(enabled); }, [enabled, queue]);
  useEffect(() => queue.retain(), [queue]);
  return <ThumbnailContext.Provider value={queue}>{children}</ThumbnailContext.Provider>;
}
