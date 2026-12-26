import { describe, expect, it } from "vitest";
import {
  describeHandBack,
  readCovering,
  shouldRemovePerson,
  type StudyCovering,
} from "@/lib/handover";

const OWNER_STUDY = "11111111-2222-4333-8444-555555555555";
const covering = (o: Partial<StudyCovering> = {}): StudyCovering => ({
  owner_study_id: OWNER_STUDY,
  from: "Doreen",
  person: "Mary",
  end: "2027-01-10",
  person_was_created: true,
  ...o,
});
const mine = { id: "s1", person_id: "p1" };

describe("reading what a covered study remembers", () => {
  it("reads it back", () => {
    expect(readCovering(covering())).toEqual(covering());
  });

  it("is nothing for an ordinary study or a damaged record", () => {
    for (const value of [null, undefined, "", 7, {}, { from: "x" }, covering({ owner_study_id: "nope" }), covering({ end: "soon" })]) {
      expect(readCovering(value)).toBeNull();
    }
  });

  it("only counts the person as added by the handover when it clearly says so", () => {
    for (const value of [undefined, false, "true", 1]) {
      expect(readCovering({ ...covering(), person_was_created: value })?.person_was_created).toBe(false);
    }
  });
});

describe("what handing back deletes", () => {
  it("deletes the student too when the handover is what added them", () => {
    expect(shouldRemovePerson(mine, covering(), [mine])).toBe(true);
  });

  it("keeps someone who was already in their people", () => {
    expect(shouldRemovePerson(mine, covering({ person_was_created: false }), [mine])).toBe(false);
  });

  it("keeps someone they also have another study with", () => {
    expect(shouldRemovePerson(mine, covering(), [mine, { id: "s2", person_id: "p1" }])).toBe(false);
  });

  it("is not affected by studies with other people", () => {
    expect(shouldRemovePerson(mine, covering(), [mine, { id: "s2", person_id: "p2" }])).toBe(true);
  });
});

describe("the warning before it happens", () => {
  it("says the person goes, that it cannot be undone, and to send the update first", () => {
    const text = describeHandBack(covering(), true);
    expect(text).toContain("Mary and everything recorded about them");
    expect(text).toMatch(/cannot be undone/);
    expect(text).toContain("sent your update to Doreen first");
  });

  it("says the person stays when only the study goes", () => {
    const text = describeHandBack(covering({ person_was_created: false }), false);
    expect(text).toContain("only the study you covered");
    expect(text).toContain("Mary stays in your people");
    expect(text).toMatch(/cannot be undone/);
  });
});
