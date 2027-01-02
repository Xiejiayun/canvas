import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ImagePlus, LoaderCircle, Plus, X } from "lucide-react";

import { generationImageBytes, generationImageFile, prepareGenerationImage, type GenerationImageAttachment } from "./generation-image-attachments";
import { WorkflowApiError } from "./workflow-api";
import "./generation-images.css";

export interface GenerationImageAttachmentsProps {
  images: GenerationImageAttachment[];
  onChange(images: GenerationImageAttachment[]): void;
  onBusyChange?(busy: boolean): void;
  upload?(file: File): Promise<{ revisionId: string }>;
  disabled?: boolean;
  pasteTargetRef?: RefObject<HTMLTextAreaElement | null>;
  compact?: boolean;
  locale?: "en" | "zh";
}

export function GenerationImageAttachments(props: GenerationImageAttachmentsProps) {
  // The upload function is bound to its Project. A new destination gets a new
  // instance so the old request cannot update that destination's composer.
  const scope = useMemo(() => ({ upload: props.upload, key: crypto.randomUUID() }), [props.upload]);
  return <ScopedImageAttachments key={scope.key} {...props} upload={scope.upload} />;
}

const SOURCE_FILES = new Map<string, { file: File; byRole: Partial<Record<GenerationImageAttachment["role"], GenerationImageAttachment>> }>();

function trackAttachmentSource(file: File, attachment: GenerationImageAttachment, existingByRole?: Partial<Record<GenerationImageAttachment["role"], GenerationImageAttachment>>): void {
  const byRole: Partial<Record<GenerationImageAttachment["role"], GenerationImageAttachment>> = {
    ...existingByRole,
    [attachment.role]: attachment,
  };
  const entry = { file, byRole };
  for (const cached of Object.values(byRole)) {
    if (cached !== undefined) SOURCE_FILES.set(cached.revisionId, entry);
  }
}

function ScopedImageAttachments({ images, onChange, onBusyChange, upload, disabled = false, pasteTargetRef, compact = false, locale = "en" }: GenerationImageAttachmentsProps) {
  const zh = locale === "zh";
  const input = useRef<HTMLInputElement>(null), mounted = useRef(true), sequence = useRef(0);
  const pending = useRef<{ id: number; reportBusy?: (busy: boolean) => void; resume?: () => void } | undefined>(undefined);
  const disabledRef = useRef(disabled);
  useLayoutEffect(() => { disabledRef.current = disabled; }, [disabled]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>(), [role, setRole] = useState<GenerationImageAttachment["role"]>("reference");
  useLayoutEffect(() => {
    mounted.current = true;
    const active = pending.current;
    if (active) {
      active.reportBusy?.(true);
      active.resume?.();
      active.resume = undefined;
    }
    return () => {
      mounted.current = false;
      pending.current?.reportBusy?.(false);
    };
  }, []);
  // Activity disconnects effects while access is checked. Only this keyed
  // instance can reconnect. Don't advance a batch, commit a receipt or report
  // a failure to the parent until that happens.
  const inScope = useCallback(async <T,>(step: Promise<T>) => {
    try { return await step; }
    finally {
      const active = pending.current;
      if (active && !mounted.current) {
        await new Promise<void>(resolve => { active.resume = resolve; });
      }
    }
  }, []);
  useEffect(() => {
    const activeIds = new Set(images.map((item) => item.revisionId));
    for (const [revisionId, entry] of SOURCE_FILES) {
      const anyRetained = Object.values(entry.byRole).some((item) => item !== undefined && activeIds.has(item.revisionId));
      if (!anyRetained && SOURCE_FILES.size > 32) SOURCE_FILES.delete(revisionId);
    }
  }, [images]);
  const prepare = useCallback(async (file: File, purpose: GenerationImageAttachment["role"], current: () => boolean, retained: readonly GenerationImageAttachment[], existingByRole?: Partial<Record<GenerationImageAttachment["role"], GenerationImageAttachment>>) => {
    const image = await inScope(prepareGenerationImage(file, purpose));
    if (!current()) return undefined;
    if (retained.reduce((total, item) => total + generationImageBytes(item), generationImageBytes(image)) > 6 * 1024 * 1024) throw new Error(zh
      ? "图片总大小不能超过 6 MiB。请移除一些已添加的图片，或缩小这张图片后再添加。"
      : "Attached images must total at most 6 MiB. Remove an existing image or reduce this image's size before adding it again.");
    if (upload !== undefined) {
      if (disabledRef.current) throw new Error(zh ? "目前无法上传图片，请在恢复编辑后重新添加。" : "Image upload is unavailable. Attach the image again when editing is available.");
      image.revisionId = (await inScope(upload(generationImageFile(image)))).revisionId;
    }
    if (!current()) return undefined;
    trackAttachmentSource(file, image, existingByRole);
    return image;
  }, [inScope, upload, zh]);
  const add = useCallback(async (files: File[]) => {
    if (disabled || pending.current || files.length === 0) return;
    if (images.length + files.length > 4) { setError(zh ? "最多添加 4 张图片。" : "Attach at most four images."); return; }
    const id = ++sequence.current;
    pending.current = { id, reportBusy: onBusyChange }; setBusy(true); onBusyChange?.(true); setError(undefined);
    const current = () => mounted.current && pending.current?.id === id;
    let activeFile: File | undefined;
    try {
      const next = [...images];
      for (const file of files) {
        activeFile = file;
        const image = await prepare(file, role, current, next);
        if (image === undefined) return;
        next.push(image);
        // Commit each confirmed attachment so a later failure cannot hide it.
        if (current()) onChange([...next]);
      }
    } catch (failure) {
      if (current()) {
        const detail = imageFailureMessage(failure, zh);
        setError(files.length < 2 || activeFile === undefined ? detail : zh
          ? `未完成添加“${activeFile.name}”。已添加的图片已保留，请重新添加未完成的图片。 ${detail}`
          : `Could not attach “${activeFile.name}”. Attached images were kept; add any remaining images again. ${detail}`);
      }
    }
    finally { if (current()) { const active = pending.current; pending.current = undefined; setBusy(false); active?.reportBusy?.(false); } }
  }, [disabled, images, onBusyChange, onChange, prepare, role, zh]);
  useEffect(() => {
    const target = pasteTargetRef?.current;
    if (target == null) return;
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
      if (files.length > 0) { event.preventDefault(); void add(files); }
    };
    target.addEventListener("paste", paste);
    return () => target.removeEventListener("paste", paste);
  }, [add, pasteTargetRef]);
  const changeRole = async (image: GenerationImageAttachment, purpose: GenerationImageAttachment["role"]) => {
    if (pending.current || image.role === purpose) return;
    const retainedOthers = images.filter(item => item !== image);
    const tracked = SOURCE_FILES.get(image.revisionId);
    const cachedVariant = tracked?.byRole[purpose];
    if (cachedVariant !== undefined) {
      if (retainedOthers.reduce((total, item) => total + generationImageBytes(item), generationImageBytes(cachedVariant)) > 6 * 1024 * 1024) {
        setError(zh
          ? "图片总大小不能超过 6 MiB。请移除一些已添加的图片，或缩小这张图片后再添加。"
          : "Attached images must total at most 6 MiB. Remove an existing image or reduce this image's size before adding it again.");
        return;
      }
      setError(undefined);
      onChange(images.map(item => item === image ? { ...cachedVariant, role: purpose } : item));
      return;
    }
    const sourceFile = tracked?.file;
    const canReusePrepared = sourceFile === undefined
      ? (purpose !== "asset" || generationImageBytes(image) <= 250 * 1024)
      : (sourceFile.type !== "image/png" && generationImageBytes(image) <= 250 * 1024)
        || (sourceFile.type === "image/png" && sourceFile.size <= 250 * 1024 && image.mediaType === "image/png");
    if (canReusePrepared) {
      const updated = { ...image, role: purpose };
      if (sourceFile !== undefined) trackAttachmentSource(sourceFile, updated, tracked?.byRole);
      onChange(images.map(item => item === image ? updated : item));
      return;
    }
    const id = ++sequence.current;
    pending.current = { id, reportBusy: onBusyChange }; setBusy(true); onBusyChange?.(true); setError(undefined);
    const current = () => mounted.current && pending.current?.id === id;
    try {
      const prepared = await prepare(sourceFile ?? generationImageFile(image), purpose, current, retainedOthers, tracked?.byRole);
      if (prepared !== undefined && current()) onChange(images.map(item => item === image ? prepared : item));
    }
    catch (failure) { if (current()) setError(imageFailureMessage(failure, zh)); }
    finally { if (current()) { const active = pending.current; pending.current = undefined; setBusy(false); active?.reportBusy?.(false); } }
  };
  return <div className={`generation-image-attachments${compact ? " generation-image-attachments-compact" : ""}`}>
    <div className="generation-image-actions"><input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={disabled || busy} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void add(files); }} />
      <button type="button" aria-label={busy ? "Preparing image" : "Attach image"} title={zh ? "添加参考图或截图，也支持粘贴图片" : "Upload a design reference or screenshot"} disabled={disabled || busy || images.length >= 4} onClick={() => input.current?.click()}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : compact ? <Plus size={19} /> : <ImagePlus size={15} />}<span>{busy ? zh ? "准备图片…" : "Preparing image…" : zh ? "添加图片" : "Attach image"}</span></button>
      <select className={compact ? "generation-image-compact-role" : undefined} aria-label="Purpose of attached images" title={zh ? "选择新添加图片的用途" : "Purpose for newly attached images"} value={role} disabled={disabled || busy} onChange={event => setRole(event.target.value as GenerationImageAttachment["role"])}><option value="reference">{compact ? (zh ? "参考" : "Ref") : (zh ? "设计参考" : "Design reference")}</option><option value="asset">{compact ? (zh ? "素材" : "Asset") : (zh ? "用作素材" : "Use in App")}</option></select>
      {compact ? images.length === 0 ? null : <small>{images.length}/4</small> : <small>{images.length}/4 · paste images into the prompt</small>}</div>
    {images.length === 0 ? null : <ul className="generation-image-list">{images.map(image => <li key={image.revisionId}><img src={`data:${image.mediaType};base64,${image.base64}`} alt={image.name} width={64} height={64} /><div><strong>{image.name}</strong><select aria-label={`Image purpose: ${image.name}`} disabled={disabled || busy} value={image.role} onChange={event => void changeRole(image, event.target.value as GenerationImageAttachment["role"])}><option value="reference">{zh ? "设计参考" : "Design reference"}</option><option value="asset">{zh ? "用作素材" : "Use in App"}</option></select></div><button type="button" aria-label={`Remove image ${image.name}`} disabled={disabled || busy} onClick={() => onChange(images.filter(item => item !== image))}><X size={14} /></button></li>)}</ul>}
    {error === undefined ? null : <p className="generation-image-error" role="alert">{error}</p>}
  </div>;
}

function imageFailureMessage(failure: unknown, zh: boolean): string {
  if (failure instanceof WorkflowApiError && failure.code === "image_upload_unconfirmed") {
    const recovery = zh
      ? "图片上传尚未确认，已自动重试一次。请检查网络后重新添加图片。"
      : "Image upload is still unconfirmed after one retry. Check your connection and attach the image again.";
    return `${recovery} (${failure.message})`;
  }
  return failure instanceof Error ? failure.message : zh ? "图片处理失败，请重新添加。" : "Image preparation failed. Please attach it again.";
}
