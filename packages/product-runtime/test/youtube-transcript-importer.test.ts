import assert from "node:assert/strict";
import { test } from "node:test";

import { canonicalYouTubeVideo, DirectYouTubeTranscriptImporter, YouTubeTranscriptImportError } from "../src/youtube-transcript-importer.js";
import type { PublicTextFetcher } from "../src/research-url-importer.js";

test("YouTube importer normalizes video identity and selects a requested transcript", async () => {
  const calls: string[] = [];
  const fetcher: PublicTextFetcher = {
    async fetchText(url) {
      calls.push(url);
      if (calls.length === 1) return {
        requestedUrl: url, resolvedUrl: url, mediaType: "text/html", bytes: new Uint8Array(),
        text: `<title>Launch Guide - YouTube</title><script>{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=en","languageCode":"en"},{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=zh","languageCode":"zh","kind":"asr"}]}</script>`,
      };
      return {
        requestedUrl: url, resolvedUrl: url, mediaType: "application/json", bytes: new Uint8Array(),
        text: JSON.stringify({ events: [{ tStartMs: 1_000, segs: [{ utf8: "耐久" }, { utf8: " 恢复" }] }, { tStartMs: 65_000, segs: [{ utf8: "跨重启" }] }] }),
      };
    },
  };
  const result = await new DirectYouTubeTranscriptImporter(fetcher).importTranscript("https://youtu.be/abcdefghijk?t=3", "zh");
  assert.equal(result.videoUrl, "https://www.youtube.com/watch?v=abcdefghijk");
  assert.equal(result.language, "zh");
  assert.equal(result.transcriptKind, "automatic");
  assert.equal(new TextDecoder().decode(result.bytes), "[00:00:01] 耐久 恢复\n[00:01:05] 跨重启");
  assert.match(calls[1]!, /fmt=json3/u);
});

test("YouTube importer rejects non-video URLs, unavailable tracks, and untrusted transcript URLs", async () => {
  assert.throws(() => canonicalYouTubeVideo("https://example.com/watch?v=abcdefghijk"), YouTubeTranscriptImportError);
  const unavailable: PublicTextFetcher = { async fetchText(url) { return { requestedUrl: url, resolvedUrl: url, mediaType: "text/html", bytes: new Uint8Array(), text: "<html></html>" }; } };
  await assert.rejects(new DirectYouTubeTranscriptImporter(unavailable).importTranscript("https://www.youtube.com/watch?v=abcdefghijk"), (error: unknown) => error instanceof YouTubeTranscriptImportError && error.code === "transcript_unavailable");
  const untrusted: PublicTextFetcher = { async fetchText(url) { return { requestedUrl: url, resolvedUrl: url, mediaType: "text/html", bytes: new Uint8Array(), text: `{"captionTracks":[{"baseUrl":"https://evil.example/api/timedtext","languageCode":"en"}]}` }; } };
  await assert.rejects(new DirectYouTubeTranscriptImporter(untrusted).importTranscript("https://www.youtube.com/watch?v=abcdefghijk"), (error: unknown) => error instanceof YouTubeTranscriptImportError && error.code === "invalid_transcript");
});
