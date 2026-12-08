import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { NativePrototype } from "./model";
import { EMPTY_NATIVE_THUMBNAIL, NativeThumbnailQueue, type NativeThumbnailStore } from "./native-thumbnail-cache";

export const ThumbnailContext = createContext<NativeThumbnailQueue | undefined>(undefined);
export const SharedThumbnailStoreContext = createContext<NativeThumbnailStore | undefined>(undefined);

interface SharedVisibilityObserver {
  observer: IntersectionObserver;
  callbacks: Map<Element, () => void>;
}

let sharedObserver: SharedVisibilityObserver | undefined;

function observeThumbnailVisibility(target: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  if (sharedObserver === undefined) {
    const callbacks = new Map<Element, () => void>();
    const observer = new IntersectionObserver((entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        if (!entry.isIntersecting) continue;
        const callback = callbacks.get(entry.target);
        if (callback !== undefined) {
          callbacks.delete(entry.target);
          observer.unobserve(entry.target);
          callback();
        }
      }
    }, { rootMargin: "160px" });
    sharedObserver = { observer, callbacks };
  }
  const active = sharedObserver;
  active.callbacks.set(target, onVisible);
  active.observer.observe(target);
  return () => {
    if (active.callbacks.delete(target)) {
      active.observer.unobserve(target);
    }
  };
}

export function useNativeThumbnail<El extends HTMLElement = HTMLDivElement>(prototype: NativePrototype | undefined) {
  const queue = useContext(ThumbnailContext), element = useRef<El>(null);
  const key = prototype === undefined ? undefined : queue?.key(prototype);
  const subscribe = useCallback((listener: () => void) => queue?.subscribe(listener, key) ?? (() => {}), [key, queue]);
  const snapshot = useCallback(() => key === undefined || queue === undefined ? EMPTY_NATIVE_THUMBNAIL : queue.get(key), [key, queue]);
  const state = useSyncExternalStore(subscribe, snapshot, () => EMPTY_NATIVE_THUMBNAIL);
  useEffect(() => {
    if (queue === undefined || prototype === undefined || element.current === null) return;
    if (key !== undefined && queue.get(key).status !== "idle") return;
    return observeThumbnailVisibility(element.current, () => queue.request(prototype));
  }, [key, queue, prototype]);
  const retry = useCallback(() => { if (prototype !== undefined) queue?.retry(prototype); }, [prototype, queue]);
  const rejectImage = useCallback(() => { if (prototype !== undefined) queue?.rejectImage(prototype); }, [prototype, queue]);
  return { element, state, retry, rejectImage };
}
