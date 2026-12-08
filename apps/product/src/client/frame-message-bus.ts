type FrameMessageListener = (event: MessageEvent) => void;

const listenersByChannel = new Map<string, Set<FrameMessageListener>>();
let attached = false;

function handleWindowMessage(event: MessageEvent): void {
  const data = event.data as { channel?: unknown } | null | undefined;
  const channel = typeof data?.channel === "string" ? data.channel : undefined;
  if (channel === undefined) return;
  const bucket = listenersByChannel.get(channel);
  if (bucket === undefined) return;
  for (const listener of [...bucket]) {
    listener(event);
  }
}

export function subscribeFrameChannel(channel: string, listener: FrameMessageListener): () => void {
  let bucket = listenersByChannel.get(channel);
  if (bucket === undefined) {
    bucket = new Set();
    listenersByChannel.set(channel, bucket);
  }
  bucket.add(listener);
  if (!attached && typeof window !== "undefined") {
    attached = true;
    window.addEventListener("message", handleWindowMessage);
  }
  return () => {
    bucket!.delete(listener);
    if (bucket!.size === 0) {
      listenersByChannel.delete(channel);
    }
    if (listenersByChannel.size === 0 && attached && typeof window !== "undefined") {
      attached = false;
      window.removeEventListener("message", handleWindowMessage);
    }
  };
}
