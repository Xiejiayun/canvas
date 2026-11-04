import { useEffect } from "react";
import { ImageOff, LoaderCircle } from "lucide-react";
import type { NativePrototype } from "./model";
import type { HomeNativeThumbnailSource } from "./native-home-preview";
import { NativeArtifactThumbnails } from "./NativeArtifactThumbnails";
import { useNativeThumbnail } from "./native-thumbnail-context";

export type NativePreviewRetryListener = (sessionId: string, retry: (() => void) | undefined) => void;
interface Props { sessionId: string; prototype: NativePrototype; source: HomeNativeThumbnailSource; locale: "en" | "zh"; onRetryAvailable?: NativePreviewRetryListener }

export function NativeCanvasThumbnail(props: Props) {
  return <NativeArtifactThumbnails scope={props.source.scope} port={props.source.port} enabled><NativeCover {...props} /></NativeArtifactThumbnails>;
}
function NativeCover({ sessionId, prototype, locale, onRetryAvailable }: Props) {
  const { element, state, retry, rejectImage } = useNativeThumbnail<HTMLSpanElement>(prototype);
  const failed = state.status === "error";
  useEffect(() => {
    onRetryAvailable?.(sessionId, failed ? retry : undefined);
    return () => onRetryAvailable?.(sessionId, undefined);
  }, [failed, onRetryAvailable, retry, sessionId]);
  return <span ref={element} className="recent-card-native-cover">
    {state.url === undefined ? <span className={`recent-card-preview-status recent-card-preview-status-${failed ? "unavailable" : "loading"}`}>
      {failed ? <ImageOff size={24} /> : <LoaderCircle size={24} />}<span>{locale === "zh" ? failed ? "预览暂不可用" : "正在生成作品预览…" : failed ? "Preview unavailable" : "Preparing saved preview…"}</span>
    </span> : <img src={state.url} alt="" draggable={false} data-revision-id={prototype.artifactRevisionId} onError={rejectImage} />}
    {state.url !== undefined && state.cacheWarning ? <small className="recent-card-preview-note">{locale === "zh" ? "下次打开将重新生成预览" : "Preview will be recreated next time"}</small> : null}
  </span>;
}
