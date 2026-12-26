import type { ConversationFormData } from "@/lib/types";

/**
 * Most conversations are short, so the notes form asks for very little. What
 * was talked about and any questions the person asked share one box.
 */
export function joinTopicAndQuestions(topic: string, questions: string): string {
  const t = topic.trim();
  const q = questions.trim();
  if (!q) return t;
  if (!t) return q;
  if (t.toLowerCase().includes(q.toLowerCase())) return t;
  return `${t.replace(/[.;,]+$/, "")}. ${q}`;
}

/**
 * A voice note can still fill in fields the form no longer shows. The questions
 * join the topic; the rest are cleared, so nothing is kept without being seen.
 * (Notes saved earlier keep everything they had.)
 */
export function simplifyNotes(form: ConversationFormData): ConversationFormData {
  return {
    ...form,
    main_topic: joinTopicAndQuestions(form.main_topic, form.questions_asked),
    questions_asked: "",
    how_met: "",
    scriptures: "",
    concerns_circumstances: "",
    publications_shared: "",
    action_required: "",
    next_visit_preparation: "",
    additional_notes: "",
  };
}
