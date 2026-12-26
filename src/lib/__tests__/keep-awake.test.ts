import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCHEDULER_PATH, classifyRoute } from "@/lib/route-access";

const config = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons?: { path: string; schedule: string }[];
};

describe("the daily call that backs up the reminder job and keeps the database in use", () => {
  it("calls the scheduler address, which opens without a sign-in", () => {
    expect(config.crons?.map((c) => c.path)).toContain(SCHEDULER_PATH);
    expect(classifyRoute(SCHEDULER_PATH)).toBe("scheduler");
  });

  it("runs no more than once a day (the free Vercel plan refuses to deploy otherwise)", () => {
    for (const cron of config.crons ?? []) {
      const [minute, hour] = cron.schedule.split(" ");
      expect(minute).toMatch(/^\d+$/);
      expect(hour).toMatch(/^\d+$/);
    }
  });
});
