import assert from "node:assert/strict";
import test from "node:test";

import { nextWorkflowScheduleOccurrence } from "../src/workflow-schedule-recurrence.js";

test("calculates daily and weekly wall-clock occurrences", () => {
  assert.equal(nextWorkflowScheduleOccurrence(
    { kind: "daily", timeOfDay: "09:30", timeZone: "Asia/Shanghai" },
    "2026-08-02T00:00:00.000Z",
  ), "2026-08-02T01:30:00.000Z");
  assert.equal(nextWorkflowScheduleOccurrence(
    { kind: "weekly", daysOfWeek: [1, 5], timeOfDay: "09:00", timeZone: "UTC" },
    "2026-08-02T12:00:00.000Z",
  ), "2026-08-03T09:00:00.000Z");
});

test("skips nonexistent DST minutes and does not duplicate a fallback wall-clock occurrence", () => {
  assert.equal(nextWorkflowScheduleOccurrence(
    { kind: "daily", timeOfDay: "02:30", timeZone: "America/New_York" },
    "2026-03-08T05:00:00.000Z",
  ), "2026-03-09T06:30:00.000Z");
  assert.equal(nextWorkflowScheduleOccurrence(
    { kind: "daily", timeOfDay: "01:30", timeZone: "America/New_York" },
    "2026-11-01T05:31:00.000Z",
    "2026-11-01T05:30:00.000Z",
  ), "2026-11-02T06:30:00.000Z");
});

test("coalesces custom interval downtime from the actual trigger time", () => {
  assert.equal(nextWorkflowScheduleOccurrence(
    { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T00:00:00.000Z" },
    "2026-08-02T05:42:00.000Z",
    "2026-08-02T01:00:00.000Z",
  ), "2026-08-02T06:00:00.000Z");
});
