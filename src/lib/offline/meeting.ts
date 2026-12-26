import type { Conversation, Person, ReturnVisit } from "@/lib/types";
import type { VisitInput } from "@/lib/offline/visit-changes";

/**
 * What is recorded about the meeting itself when someone is added: a short note
 * of what was talked about, and when to meet them next. Kept apart from the
 * screen so the rules can be tested.
 */
export interface MeetingInput {
  notes: string;
  nextDate: string;
  nextTime: string;
}

/** The conversation note to save, or nothing when there is nothing to note. */
export function buildMeetingNote(
  person: Person,
  meeting: MeetingInput,
  ids: { conversationId: string; userId: string },
  today: string,
  now: string
): Conversation | null {
  const notes = meeting.notes.trim();
  const nextDate = meeting.nextDate.trim();
  if (!notes && !nextDate) return null;
  return {
    id: ids.conversationId,
    user_id: ids.userId,
    person_id: person.id,
    session_id: null,
    conversation_date: today,
    approximate_time: null,
    general_location: person.general_location ?? null,
    how_met: null,
    main_topic: notes || null,
    questions_asked: null,
    concerns_circumstances: null,
    publications_shared: null,
    interest_level: person.interest_level ?? null,
    promised_follow_up_date: nextDate || null,
    promised_follow_up_time: nextDate ? meeting.nextTime.trim() || null : null,
    next_topic: null,
    action_required: null,
    additional_notes: null,
    summary: null,
    next_visit_preparation: null,
    source: "manual",
    audio_path: null,
    keep_audio: false,
    transcript: null,
    is_demo: false,
    created_at: now,
    updated_at: now,
  };
}

/** The visit to put on the calendar, or nothing when no date was chosen. */
export function buildMeetingVisit(
  person: Person,
  meeting: MeetingInput,
  conversation: Conversation | null
): VisitInput | null {
  const nextDate = meeting.nextDate.trim();
  if (!nextDate) return null;
  return {
    person_id: person.id,
    conversation_id: conversation?.id ?? null,
    scheduled_date: nextDate,
    scheduled_time: meeting.nextTime.trim() || null,
    status: "planned" as ReturnVisit["status"],
    last_topic: meeting.notes.trim() || null,
    question_to_answer: null,
    next_planned_topic: null,
    general_location: person.general_location ?? null,
    preparation_notes: null,
    completed_at: null,
  };
}
