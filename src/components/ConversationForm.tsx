"use client";

import { useRef, useState } from "react";
import {
  Button,
  Input,
  LocationField,
  Select,
  Textarea,
  type LocationCoords,
} from "@/components/ui";
import { InterestBadge, INTEREST_LEVEL_ORDER } from "@/components/InterestBadge";
import {
  EMPTY_CONVERSATION_FORM,
  INTEREST_LABELS,
  type ConversationFormData,
  type InterestLevel,
  type Person,
} from "@/lib/types";
import { joinTopicAndQuestions, simplifyNotes } from "@/lib/conversation-notes";

interface ConversationFormProps {
  initial?: Partial<ConversationFormData>;
  people?: Person[];
  uncertainFields?: string[];
  submitLabel?: string;
  /** Resolve `false` to stay on the form (e.g. the user went back to edit the name). */
  onSubmit: (
    form: ConversationFormData,
    schedule: boolean
  ) => Promise<void | false>;
  onCancel: () => void;
}

export function ConversationForm({
  initial,
  people = [],
  uncertainFields = [],
  submitLabel = "Save",
  onSubmit,
  onCancel,
}: ConversationFormProps) {
  const [form, setForm] = useState<ConversationFormData>(() => {
    const start = { ...EMPTY_CONVERSATION_FORM, ...initial };
    // One box holds both, so a voice note's questions show in it too.
    return {
      ...start,
      main_topic: joinTopicAndQuestions(start.main_topic, start.questions_asked),
      questions_asked: "",
    };
  });
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const update = <K extends keyof ConversationFormData>(
    key: K,
    value: ConversationFormData[K]
  ) => setForm((prev) => ({ ...prev, [key]: value }));

  const hint = (field: string) =>
    uncertainFields.includes(field) ? "Please confirm." : undefined;

  const handleSave = async (schedule: boolean) => {
    if (!form.person_name.trim() && !form.person_id) {
      setError("Please enter a name or select a person.");
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      // Always schedule when a follow-up date exists (core ministry workflow)
      const shouldSchedule =
        schedule || Boolean(form.promised_follow_up_date.trim());
      const result = await onSubmit(
        {
          ...simplifyNotes(form),
          person_name:
            form.person_name ||
            people.find((p) => p.id === form.person_id)?.name ||
            "",
          schedule_return_visit: shouldSchedule,
        },
        shouldSchedule
      );
      if (result === false) {
        setSaving(false);
        inFlight.current = false;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
      setSaving(false);
      inFlight.current = false;
    }
  };

  return (
    <div className="space-y-4">
      {form.transcript && (
        <details className="rounded-2xl bg-stone-50 p-3 text-sm text-stone-600">
          <summary className="cursor-pointer font-medium text-stone-700">
            View transcript
          </summary>
          <p className="mt-2 whitespace-pre-wrap">{form.transcript}</p>
        </details>
      )}

      {form.summary && (
        <div className="rounded-2xl bg-stone-50 p-4 ring-1 ring-stone-200/80">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Summary
          </p>
          <Textarea
            className="mt-2 bg-white"
            value={form.summary}
            onChange={(e) => update("summary", e.target.value)}
            hint={hint("summary")}
          />
        </div>
      )}

      <Select
        label="Existing person (optional)"
        value={form.person_id}
        onChange={(e) => {
          const id = e.target.value;
          const person = people.find((p) => p.id === id);
          setForm((prev) => ({
            ...prev,
            person_id: id,
            person_name: person?.name || prev.person_name,
            // Person profile is the source of truth for interest.
            interest_level: person?.interest_level || prev.interest_level || "",
          }));
        }}
      >
        <option value="">New person</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>

      <Input
        label="Person's name"
        value={form.person_name}
        onChange={(e) => update("person_name", e.target.value)}
        hint={hint("person_name")}
        required
      />

      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Date"
          type="date"
          value={form.conversation_date}
          onChange={(e) => update("conversation_date", e.target.value)}
          hint={hint("conversation_date")}
        />
        <Input
          label="Approximate time"
          value={form.approximate_time}
          onChange={(e) => update("approximate_time", e.target.value)}
          placeholder="Afternoon"
          hint={hint("approximate_time")}
        />
      </div>

      <LocationField
        label="General location"
        value={form.general_location}
        onChange={(value) => update("general_location", value)}
        placeholder="Near the pharmacy"
        hint={hint("general_location")}
        coords={
          form.location_lat != null && form.location_lng != null
            ? { lat: form.location_lat, lng: form.location_lng }
            : null
        }
        onCoordsChange={(next: LocationCoords | null) => {
          update("location_lat", next?.lat ?? null);
          update("location_lng", next?.lng ?? null);
        }}
      />

      <Textarea
        label="What you talked about, and any questions"
        value={form.main_topic}
        onChange={(e) => update("main_topic", e.target.value)}
        hint={hint("main_topic") || hint("questions_asked")}
      />

      <Select
        label="Interest level"
        value={form.interest_level}
        onChange={(e) =>
          update("interest_level", e.target.value as InterestLevel | "")
        }
      >
        <option value="">Not set</option>
        {INTEREST_LEVEL_ORDER.map((key) => (
          <option key={key} value={key}>
            {INTEREST_LABELS[key]}
          </option>
        ))}
      </Select>
      {form.interest_level ? (
        <div className="-mt-2">
          <InterestBadge level={form.interest_level} />
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Follow-up date"
          type="date"
          value={form.promised_follow_up_date}
          onChange={(e) => update("promised_follow_up_date", e.target.value)}
          hint={hint("promised_follow_up_date")}
        />
        <Input
          label="Follow-up time"
          value={form.promised_follow_up_time}
          onChange={(e) => update("promised_follow_up_time", e.target.value)}
          placeholder="Afternoon"
          hint={hint("promised_follow_up_time")}
        />
      </div>

      <Input
        label="Next topic to discuss"
        value={form.next_topic}
        onChange={(e) => update("next_topic", e.target.value)}
        hint={hint("next_topic")}
      />

      {form.source === "voice" && (
        <label className="flex items-center gap-3 rounded-xl bg-stone-50 px-3 py-3 text-sm text-stone-700">
          <input
            type="checkbox"
            checked={form.keep_audio}
            onChange={(e) => update("keep_audio", e.target.checked)}
            className="h-4 w-4 rounded border-stone-300 text-emerald-700"
          />
          Keep audio recording after transcription
        </label>
      )}

      {error && (
        <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </p>
      )}

      <div className="space-y-2 pt-2">
        <Button
          className="w-full"
          disabled={saving}
          onClick={() => handleSave(Boolean(form.promised_follow_up_date.trim()))}
        >
          {saving
            ? "Saving…"
            : form.promised_follow_up_date
              ? "Save & schedule return visit"
              : submitLabel}
        </Button>
        {form.promised_follow_up_date && (
          <Button
            variant="secondary"
            className="w-full"
            disabled={saving}
            onClick={() => handleSave(false)}
          >
            Save without scheduling
          </Button>
        )}
        <Button variant="ghost" className="w-full" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
