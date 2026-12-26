import { describe, expect, it } from "vitest";
import {
  findSameStudies,
  handoverAsReply,
  replyToSessionForm,
  studyIsUpToDate,
  type Handover,
} from "@/lib/handover";
import type { BibleStudy, Person } from "@/lib/types";

const person = (id: string, name: string) =>
  ({ id, name, archived_at: null, updated_at: "2026-01-01" }) as Person;

const study = (id: string, person_id: string, o: Partial<BibleStudy> = {}) =>
  ({
    id,
    person_id,
    publication: "Enjoy Life Forever!",
    current_lesson: "Lesson 13",
    current_lesson_number: 13,
    status: "active",
    next_study_date: "2027-01-02",
    ...o,
  }) as BibleStudy;

const handover = (o: Partial<Handover["study"]> = {}): Handover => ({
  v: 1,
  kind: "handover",
  studyId: "11111111-2222-4333-8444-555555555555",
  from: "Ruth",
  to: null,
  start: "2026-12-20",
  end: "2027-01-10",
  person: { name: "Ronald", phone: null, place: null },
  study: {
    publication: "Enjoy Life Forever!",
    lessonNumber: 16,
    lesson: "Lesson 16",
    totalLessons: 60,
    frequency: "weekly",
    preferredDay: null,
    preferredTime: null,
    nextDate: "2027-01-09",
    nextTime: null,
    lastDate: null,
    status: "active",
    prep: null,
    ...o,
  },
});

const about = { studyId: "nope", name: "Ronald", publication: "Enjoy Life Forever!" };

describe("asking whether what came in is a study already here", () => {
  it("finds the study of someone with that name, however it is capitalised", () => {
    const found = findSameStudies({ ...about, name: "ronald " }, [person("p1", "Ronald")], [study("s1", "p1")]);
    expect(found.map((f) => f.study.id)).toEqual(["s1"]);
  });

  it("goes straight to the study when it is the very same one", () => {
    const found = findSameStudies(
      { ...about, studyId: "s2", name: "Someone else" },
      [person("p1", "Ronald"), person("p2", "Peter")],
      [study("s1", "p1"), study("s2", "p2")]
    );
    expect(found.map((f) => f.study.id)).toEqual(["s2"]);
  });

  it("puts a study still going, with the same publication, first", () => {
    const found = findSameStudies(about, [person("p1", "Ronald")], [
      study("done", "p1", { status: "completed" }),
      study("other", "p1", { publication: "Another brochure" }),
      study("live", "p1"),
    ]);
    expect(found.map((f) => f.study.id)).toEqual(["live", "other", "done"]);
  });

  it("finds nothing when there is no such person, or they have no study", () => {
    expect(findSameStudies(about, [person("p1", "Peter")], [study("s1", "p1")])).toEqual([]);
    expect(findSameStudies(about, [person("p1", "Ronald")], [])).toEqual([]);
    expect(findSameStudies({ ...about, name: null }, [person("p1", "Ronald")], [study("s1", "p1")])).toEqual([]);
  });
});

describe("updating the study that is already here", () => {
  it("moves it to the handed-over lesson and next date, noting who it came from", () => {
    const mine = study("s1", "p1");
    const form = replyToSessionForm(handoverAsReply(handover(), mine.id, "2027-01-03"), mine);
    expect(form).toMatchObject({
      bible_study_id: "s1",
      session_date: "2027-01-03",
      end_lesson: "Lesson 16",
      next_lesson: "Lesson 16",
      next_scheduled_date: "2027-01-09",
    });
    expect(form.summary).toContain("Update from Ruth");
  });

  it("knows when there is nothing to update", () => {
    expect(studyIsUpToDate(study("s1", "p1"), handover())).toBe(false);
    const same = study("s1", "p1", { current_lesson_number: 16, next_study_date: "2027-01-09" });
    expect(studyIsUpToDate(same, handover())).toBe(true);
    expect(studyIsUpToDate(same, handover({ status: "paused" }))).toBe(false);
    expect(studyIsUpToDate(same, handover({ nextDate: null }))).toBe(true);
  });
});
