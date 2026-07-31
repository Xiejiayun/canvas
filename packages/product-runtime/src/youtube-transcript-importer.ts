import { SafeHttpResearchUrlImporter, type PublicTextFetcher } from "./research-url-importer.js";

export type YouTubeTranscriptImportErrorCode = "invalid_url" | "transcript_unavailable" | "invalid_transcript";

export class YouTubeTranscriptImportError extends Error {
  constructor(readonly code: YouTubeTranscriptImportErrorCode, message: string) {
    super(message);
    this.name = "YouTubeTranscriptImportError";
  }
}

export interface YouTubeTranscriptImport {
  videoId: string;
  videoUrl: string;
  title: string;
  language: string;
  transcriptKind: "manual" | "automatic";
  bytes: Uint8Array;
  searchText: string;
}

export interface YouTubeTranscriptImporter {
  importTranscript(url: string, preferredLanguage?: string): Promise<YouTubeTranscriptImport>;
}

interface CaptionTrack {
  baseUrl?: unknown;
  languageCode?: unknown;
  kind?: unknown;
}

function fail(code: YouTubeTranscriptImportErrorCode, message: string): never {
  throw new YouTubeTranscriptImportError(code, message);
}

export function canonicalYouTubeVideo(value: string): { videoId: string; videoUrl: string } {
  let url: URL;
  try { url = new URL(value); } catch { return fail("invalid_url", "YouTube URL is invalid"); }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") fail("invalid_url", "YouTube URL must use standard HTTPS without credentials");
  const hostname = url.hostname.toLowerCase();
  let videoId: string | undefined;
  if (hostname === "youtu.be") videoId = url.pathname.split("/").filter(Boolean)[0];
  else if (hostname === "youtube.com" || hostname === "www.youtube.com" || hostname === "m.youtube.com") {
    if (url.pathname === "/watch") videoId = url.searchParams.get("v") ?? undefined;
    else if (/^\/(shorts|embed|live)\//u.test(url.pathname)) videoId = url.pathname.split("/")[2];
  }
  if (videoId === undefined || !/^[A-Za-z0-9_-]{11}$/u.test(videoId)) fail("invalid_url", "YouTube URL must identify one video");
  return { videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}` };
}

function jsonArrayAfter(source: string, marker: string): unknown[] {
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) return fail("transcript_unavailable", "YouTube video exposes no caption tracks");
  const start = source.indexOf("[", markerIndex + marker.length);
  if (start < 0) return fail("invalid_transcript", "YouTube caption metadata is malformed");
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") quoted = false;
      continue;
    }
    if (character === "\"") quoted = true;
    else if (character === "[") depth += 1;
    else if (character === "]" && --depth === 0) {
      try {
        const parsed = JSON.parse(source.slice(start, index + 1)) as unknown;
        return Array.isArray(parsed) ? parsed : fail("invalid_transcript", "YouTube caption tracks are malformed");
      } catch {
        return fail("invalid_transcript", "YouTube caption tracks are malformed");
      }
    }
  }
  return fail("invalid_transcript", "YouTube caption metadata is incomplete");
}

function titleFromWatchPage(html: string, videoId: string): string {
  const raw = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1]
    ?.replace(/&amp;/giu, "&").replace(/&#39;/gu, "'").replace(/&quot;/giu, "\"")
    .replace(/\s+-\s+YouTube\s*$/iu, "").replace(/\s+/gu, " ").trim();
  return (raw || `YouTube ${videoId}`).slice(0, 120);
}

function transcriptFromJson3(text: string): { bytes: Uint8Array; searchText: string } {
  let payload: unknown;
  try { payload = JSON.parse(text) as unknown; } catch { return fail("invalid_transcript", "YouTube transcript JSON is malformed"); }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) fail("invalid_transcript", "YouTube transcript JSON is malformed");
  const events = (payload as Record<string, unknown>)["events"];
  if (!Array.isArray(events)) fail("invalid_transcript", "YouTube transcript contains no events");
  const timed: string[] = [];
  const searchable: string[] = [];
  for (const event of events) {
    if (typeof event !== "object" || event === null || Array.isArray(event)) continue;
    const row = event as Record<string, unknown>;
    if (!Array.isArray(row["segs"])) continue;
    const line = row["segs"].map((segment) => typeof segment === "object" && segment !== null && !Array.isArray(segment) ? String((segment as Record<string, unknown>)["utf8"] ?? "") : "").join("").replace(/[\u200b-\u200d\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
    if (line.length === 0) continue;
    const milliseconds = typeof row["tStartMs"] === "number" ? row["tStartMs"] : Number(row["tStartMs"] ?? 0);
    const totalSeconds = Number.isFinite(milliseconds) && milliseconds >= 0 ? Math.floor(milliseconds / 1_000) : 0;
    const hours = Math.floor(totalSeconds / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    const seconds = totalSeconds % 60;
    timed.push(`[${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}] ${line}`);
    searchable.push(line);
  }
  if (timed.length === 0) fail("transcript_unavailable", "YouTube transcript contains no text");
  const transcript = timed.join("\n");
  const bytes = new TextEncoder().encode(transcript);
  if (bytes.byteLength > 5 * 1_024 * 1_024) fail("invalid_transcript", "YouTube transcript exceeds 5 MiB");
  return { bytes, searchText: searchable.join("\n") };
}

export class DirectYouTubeTranscriptImporter implements YouTubeTranscriptImporter {
  constructor(private readonly fetcher: PublicTextFetcher = new SafeHttpResearchUrlImporter()) {}

  async importTranscript(value: string, preferredLanguage?: string): Promise<YouTubeTranscriptImport> {
    const video = canonicalYouTubeVideo(value);
    if (preferredLanguage !== undefined && !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(preferredLanguage)) fail("invalid_url", "YouTube transcript language is invalid");
    const watch = await this.fetcher.fetchText(video.videoUrl, ["text/html", "application/xhtml+xml"]);
    const tracks = jsonArrayAfter(watch.text, "\"captionTracks\":").filter((track): track is CaptionTrack => typeof track === "object" && track !== null && !Array.isArray(track));
    const valid = tracks.filter((track) => typeof track.baseUrl === "string" && typeof track.languageCode === "string");
    const selected = (preferredLanguage === undefined ? undefined : valid.find((track) => track.languageCode === preferredLanguage))
      ?? valid.find((track) => track.languageCode === "en" && track.kind !== "asr")
      ?? valid.find((track) => track.kind !== "asr")
      ?? valid[0];
    if (selected === undefined) fail("transcript_unavailable", "YouTube video has no usable transcript track");
    const trackUrl = new URL(selected.baseUrl as string);
    if (trackUrl.protocol !== "https:" || !(trackUrl.hostname === "youtube.com" || trackUrl.hostname.endsWith(".youtube.com")) || trackUrl.pathname !== "/api/timedtext") {
      fail("invalid_transcript", "YouTube transcript track URL is not trusted");
    }
    trackUrl.searchParams.set("fmt", "json3");
    const transcriptResponse = await this.fetcher.fetchText(trackUrl.toString(), ["application/json", "text/plain"]);
    const transcript = transcriptFromJson3(transcriptResponse.text);
    return {
      ...video,
      title: titleFromWatchPage(watch.text, video.videoId),
      language: selected.languageCode as string,
      transcriptKind: selected.kind === "asr" ? "automatic" : "manual",
      ...transcript,
    };
  }
}
