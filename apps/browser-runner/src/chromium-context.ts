import type { Browser, BrowserContext, Page } from "playwright";

const PAGE_ATTACHMENT_GRACE_MS = 1_000;

/** One isolated page per request. The renderer owns the shared browser. */
export async function withChromiumPage<T>(
  getBrowser: () => Promise<Browser>,
  viewport: { width: number; height: number },
  signal: AbortSignal | undefined,
  configure: (context: BrowserContext) => Promise<void>,
  run: (page: Page, context: BrowserContext, browser: Browser) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  let context: BrowserContext | undefined;
  let opening = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const cancelled = signal && new Promise<never>((_, reject) => {
    cancel = () => {
      // Closing mid-attachment can strand Playwright's newPage() and its context.
      // Let an opening page settle, but never wait indefinitely for a stuck one.
      if (opening) timer = setTimeout(() => reject(signal.reason), PAGE_ATTACHMENT_GRACE_MS);
      else reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
  const untilCancelled = <R>(work: Promise<R>) => cancelled ? Promise.race([work, cancelled]) : work;
  try {
    const browser = await untilCancelled(getBrowser());
    signal?.throwIfAborted();
    // Keep ownership of the resulting context even if aborted during allocation.
    context = await browser.newContext({
      viewport, deviceScaleFactor: 1, colorScheme: "light", reducedMotion: "reduce",
      acceptDownloads: false, serviceWorkers: "block", permissions: [],
    });
    signal?.throwIfAborted();
    await untilCancelled(configure(context));
    signal?.throwIfAborted();
    opening = true;
    const page = await untilCancelled(context.newPage());
    opening = false;
    signal?.throwIfAborted();
    return await untilCancelled(run(page, context, browser));
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
    await context?.close();
  }
}
