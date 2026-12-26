import { describe, expect, it } from "vitest";
import { buildMeetingNote, buildMeetingVisit } from "@/lib/offline/meeting";
import { applyOps, createOp } from "@/lib/offline/outbox";
import type { Person } from "@/lib/types";

const person = { id: "p1", name: "Mary", general_location: "Near the pharmacy", interest_level: "moderate" } as Person;
const ids = { conversationId: "c1", userId: "u1" };
const note = (m: Partial<{ notes: string; nextDate: string; nextTime: string }> = {}) =>
  buildMeetingNote(person, { notes: "", nextDate: "", nextTime: "", ...m }, ids, "2026-12-27", "2026-12-27T09:00:00.000Z");

describe("noting the meeting when someone is added", () => {
  it("records nothing when there is nothing to record", () => {
    expect(note()).toBeNull();
    expect(note({ notes: "   ", nextTime: "Morning" })).toBeNull();
  });

  it("keeps what was talked about, against the new person, dated today", () => {
    expect(note({ notes: " Hope. Why do we die? " })).toMatchObject({
      id: "c1",
      user_id: "u1",
      person_id: "p1",
      conversation_date: "2026-12-27",
      main_topic: "Hope. Why do we die?",
      general_location: "Near the pharmacy",
      interest_level: "moderate",
      promised_follow_up_date: null,
      source: "manual",
    });
  });

  it("keeps the next meeting even with no note, and a time only with a date", () => {
    expect(note({ nextDate: "2027-01-02", nextTime: "Morning" })).toMatchObject({
      main_topic: null,
      promised_follow_up_date: "2027-01-02",
      promised_follow_up_time: "Morning",
    });
  });

  it("puts a visit on the calendar only when a date was chosen", () => {
    expect(buildMeetingVisit(person, { notes: "Hope", nextDate: "", nextTime: "" }, note({ notes: "Hope" }))).toBeNull();
    const meeting = { notes: "Hope", nextDate: "2027-01-02", nextTime: "3:00 PM" };
    expect(buildMeetingVisit(person, meeting, note(meeting))).toMatchObject({
      person_id: "p1",
      conversation_id: "c1",
      scheduled_date: "2027-01-02",
      scheduled_time: "3:00 PM",
      status: "planned",
      last_topic: "Hope",
    });
  });

  it("can wait on the phone and still show in the list", () => {
    const row = note({ notes: "Hope" })!;
    const shown = applyOps(
      [] as { id: string }[],
      [createOp({ table: "conversations", kind: "insert", rowId: "c1", payload: { id: "c1" }, row: row as never })],
      "conversations"
    );
    expect(shown).toHaveLength(1);
  });
});
