/** Browser source kept as a string so TypeScript transforms cannot add unavailable helpers. */
export const RENDERER_PERFORMANCE_PROBE_SCRIPT = `
  window.__canvasPerfLongTasks = [];
  window.__canvasPerfLongTaskObserverSupported = false;
  try {
    window.__canvasPerfLongTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__canvasPerfLongTasks.push({ startTimeMs: entry.startTime, durationMs: entry.duration });
      }
    });
    window.__canvasPerfLongTaskObserver.observe({ entryTypes: ['longtask'] });
    window.__canvasPerfLongTaskObserverSupported = true;
  } catch {}
  window.__canvasPerfStart = (marker, feedback) => {
    const target = feedback.objectId === undefined
      ? document.querySelector(feedback.selector)
      : [...document.querySelectorAll('[data-render-object]')].find((element) => element.getAttribute('data-render-object') === feedback.objectId);
    if (!target) throw new Error('Performance feedback target was not found');
    const readFeedback = () => {
      if (feedback.kind === 'selection') return target.classList.contains('selected');
      if (feedback.kind === 'transform') return target.getAttribute('style') ?? '';
      return target instanceof HTMLElement
        ? target.style.left + '|' + target.style.top + '|' + target.style.transform
        : (target.getAttribute('transform') ?? '');
    };
    const sample = {
      marker,
      startedAt: performance.now(),
      readFeedback,
      eventTimes: [],
      frameTimestampsMs: [],
      initialFeedback: readFeedback(),
      inputAt: undefined,
      feedbackAt: undefined,
      feedbackChanged: false,
      feedbackFramePending: false,
      active: true,
    };
    const checkFeedback = () => {
      if (sample.inputAt !== undefined && readFeedback() !== sample.initialFeedback) sample.feedbackChanged = true;
    };
    const mutationObserver = new MutationObserver(checkFeedback);
    mutationObserver.observe(target, { attributes: true, attributeFilter: ['class', 'style', 'transform'], subtree: true });
    const onInput = (event) => {
      if (event.type !== feedback.eventType) return;
      sample.eventTimes.push({ type: event.type, timeStamp: event.timeStamp });
      if (sample.inputAt === undefined) {
        sample.inputAt = event.timeStamp;
        performance.mark(marker + ':input', { startTime: event.timeStamp });
      }
    };
    addEventListener(feedback.eventType, onInput, true);
    sample.cleanup = () => {
      removeEventListener(feedback.eventType, onInput, true);
      mutationObserver.disconnect();
    };
    const frame = (time) => {
      if (!sample.active) return;
      sample.frameTimestampsMs.push(time);
      checkFeedback();
      if (sample.feedbackChanged && sample.feedbackAt === undefined) {
        if (sample.feedbackFramePending) {
          sample.feedbackAt = time;
          performance.mark(marker + ':feedback', { startTime: time });
          sample.resolveFeedback?.();
        } else {
          sample.feedbackFramePending = true;
        }
      }
      sample.frameRequest = requestAnimationFrame(frame);
    };
    sample.frameRequest = requestAnimationFrame(frame);
    window.__canvasPerfSample = sample;
    return true;
  };
  window.__canvasPerfStop = async (timeoutMs = 5000) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 5000) throw new Error('Feedback collection timeout must be from 0 to 5000 milliseconds');
    const sample = window.__canvasPerfSample;
    if (sample.feedbackAt === undefined) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        sample.resolveFeedback = () => { clearTimeout(timer); resolve(); };
      });
      sample.resolveFeedback = undefined;
    }
    sample.active = false;
    cancelAnimationFrame(sample.frameRequest);
    sample.cleanup();
    const endedAt = performance.now();
    const frameIntervalsMs = sample.frameTimestampsMs.slice(1).map((time, index) => time - sample.frameTimestampsMs[index]);
    if (window.__canvasPerfLongTaskObserver) {
      for (const entry of window.__canvasPerfLongTaskObserver.takeRecords()) {
        window.__canvasPerfLongTasks.push({ startTimeMs: entry.startTime, durationMs: entry.duration });
      }
    }
    return {
      marker: sample.marker,
      startedAt: sample.startedAt,
      endedAt,
      eventTimes: sample.eventTimes,
      frameTimestampsMs: sample.frameTimestampsMs,
      frameIntervalsMs,
      inputAt: sample.inputAt,
      feedbackAt: sample.feedbackAt,
      feedbackVerified: sample.inputAt !== undefined && sample.feedbackAt !== undefined,
      feedbackChanged: sample.feedbackChanged,
      initialFeedback: sample.initialFeedback,
      finalFeedback: sample.readFeedback(),
      longTasks: window.__canvasPerfLongTasks.filter((entry) => entry.startTimeMs < endedAt && entry.startTimeMs + entry.durationMs > sample.startedAt),
      longTaskObserverSupported: window.__canvasPerfLongTaskObserverSupported,
    };
  };
  true;
`;
