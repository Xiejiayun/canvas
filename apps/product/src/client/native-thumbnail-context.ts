import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { NativePrototype } from "./model";
import { EMPTY_NATIVE_THUMBNAIL, NativeThumbnailQueue } from "./native-thumbnail-cache";

export const ThumbnailContext = createContext<NativeThumbnailQueue | undefined>(undefined);
export function useNativeThumbnail<Element extends HTMLElement = HTMLDivElement>(prototype: NativePrototype | undefined) {
  const queue = useContext(ThumbnailContext), element = useRef<Element>(null);
  const key = prototype === undefined ? undefined : queue?.key(prototype);
  const subscribe = useCallback((listener: () => void) => queue?.subscribe(listener) ?? (() => {}), [queue]);
  const snapshot = useCallback(() => key === undefined || queue === undefined ? EMPTY_NATIVE_THUMBNAIL : queue.get(key), [key, queue]);
  const state = useSyncExternalStore(subscribe, snapshot, () => EMPTY_NATIVE_THUMBNAIL);
  useEffect(() => {
    if (queue === undefined || prototype === undefined || element.current === null) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { queue.request(prototype); observer.disconnect(); } }, { rootMargin: "160px" });
    observer.observe(element.current); return () => observer.disconnect();
  }, [queue, prototype]);
  const retry = useCallback(() => { if (prototype !== undefined) queue?.retry(prototype); }, [prototype, queue]);
  const rejectImage = useCallback(() => { if (prototype !== undefined) queue?.rejectImage(prototype); }, [prototype, queue]);
  return { element, state, retry, rejectImage };
}
