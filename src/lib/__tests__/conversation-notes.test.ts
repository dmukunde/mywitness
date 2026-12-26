import { describe, expect, it } from "vitest";
import { joinTopicAndQuestions, simplifyNotes } from "@/lib/conversation-notes";
import { EMPTY_CONVERSATION_FORM } from "@/lib/types";

const form = (o: Partial<typeof EMPTY_CONVERSATION_FORM> = {}) => ({ ...EMPTY_CONVERSATION_FORM, ...o });

describe("one box for the topic and the questions", () => {
  it("keeps whichever one was written", () => {
    expect(joinTopicAndQuestions("Hope", "")).toBe("Hope");
    expect(joinTopicAndQuestions("  ", "Why do we die?")).toBe("Why do we die?");
    expect(joinTopicAndQuestions("", "")).toBe("");
  });

  it("joins the two without doubling punctuation or repeating itself", () => {
    expect(joinTopicAndQuestions("Hope.", "Why do we die?")).toBe("Hope. Why do we die?");
    expect(joinTopicAndQuestions("Hope. Why do we die?", "Why do we die?")).toBe("Hope. Why do we die?");
  });
});

describe("the notes form keeps only what it asks for", () => {
  const filled = form({
    person_name: "Mary",
    conversation_date: "2026-12-26",
    general_location: "Near the pharmacy",
    main_topic: "Hope",
    questions_asked: "Why do we die?",
    how_met: "At the market",
    scriptures: "John 3:16",
    concerns_circumstances: "Busy",
    publications_shared: "A video",
    action_required: "Print",
    next_visit_preparation: "Read ahead",
    additional_notes: "Friendly",
    next_topic: "God's Kingdom",
    interest_level: "moderate",
    promised_follow_up_date: "2027-01-02",
  });

  it("folds the questions into the topic and drops the removed fields", () => {
    expect(simplifyNotes(filled)).toMatchObject({
      main_topic: "Hope. Why do we die?",
      questions_asked: "",
      how_met: "",
      scriptures: "",
      concerns_circumstances: "",
      publications_shared: "",
      action_required: "",
      next_visit_preparation: "",
      additional_notes: "",
    });
  });

  it("keeps everything that is still asked for", () => {
    expect(simplifyNotes(filled)).toMatchObject({
      person_name: "Mary",
      conversation_date: "2026-12-26",
      general_location: "Near the pharmacy",
      next_topic: "God's Kingdom",
      interest_level: "moderate",
      promised_follow_up_date: "2027-01-02",
    });
  });

  it("gives the same result if it runs twice", () => {
    expect(simplifyNotes(simplifyNotes(filled))).toEqual(simplifyNotes(filled));
  });
});
