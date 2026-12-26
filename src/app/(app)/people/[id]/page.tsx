"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRouteParams } from "@/hooks/useRouteParams";
import { useMemo, useState, useRef } from "react";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { MapPin } from "lucide-react";
import { useApp } from "@/lib/app-context";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  LocationField,
  PageHeader,
  Select,
  Sheet,
  Textarea,
  TimeField,
  type LocationCoords,
} from "@/components/ui";
import { AreaField } from "@/components/AreaField";
import { MinistryDayPicker } from "@/components/MinistryDayPicker";
import { daysOf, describeDays, sameDays, type MinistryDay } from "@/lib/ministry-days";
import { MergeContactsSheet } from "@/components/MergeContactsSheet";
import { AddReminderSheet } from "@/components/AddReminderSheet";
import { ReminderList } from "@/components/ReminderList";
import { sortOpen } from "@/lib/reminders";
import { ContactButtons } from "@/components/ContactButtons";
import { PersonPhotoGallery } from "@/components/PersonPhotoGallery";
import { InterestBadge, INTEREST_LEVEL_ORDER } from "@/components/InterestBadge";
import {
  ScriptureBadgeList,
  StatusBadge,
  TopicBadge,
} from "@/components/badges";
import { formatDisplayDate } from "@/lib/utils";
import { INTEREST_LABELS, type InterestLevel } from "@/lib/types";
import { formatDbError } from "@/lib/db-errors";
import { nextActivityForPerson } from "@/lib/schedule";

export default function PersonProfilePage() {
  const params = useRouteParams();
  const router = useRouter();
  const {
    people,
    conversations,
    activities,
    bibleStudies,
    returnVisits,
    personalReminders,
    areas,
    archivePerson,
    savePerson,
    createReturnVisit,
    findOrCreateArea,
  } = useApp();
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [addingReminder, setAddingReminder] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [scheduleTopic, setScheduleTopic] = useState("");
  const [scheduleNotes, setScheduleNotes] = useState("");
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const guard = useSingleFlight();
  // One id per open dialog: confirming twice schedules one visit, not two.
  const scheduleId = useRef<string | null>(null);

  const person = people.find((p) => p.id === params.id);

  const timeline = useMemo(
    () =>
      conversations
        .filter((c) => c.person_id === params.id)
        .sort((a, b) => b.conversation_date.localeCompare(a.conversation_date)),
    [conversations, params.id]
  );

  const nextVisit = nextActivityForPerson(activities, params.id);

  // Everything scheduled or held with this person, in one place. A visit that
  // was replaced by a newer one (or cancelled) isn't history worth showing.
  const personVisits = returnVisits
    .filter(
      (rv) =>
        rv.person_id === params.id &&
        rv.status !== "cancelled" &&
        rv.status !== "rescheduled"
    )
    .sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date));
  const personStudies = bibleStudies.filter((s) => s.person_id === params.id);
  // Reminders about this person (their own thing — not visits or studies).
  const personReminders = sortOpen(
    personalReminders.filter((r) => r.person_id === params.id)
  );

  const [form, setForm] = useState({
    name: "",
    general_location: "",
    preferred_contact_time: "",
    first_met_date: "",
    interest_level: "" as InterestLevel | "",
    current_discussion_theme: "",
    key_questions: "",
    private_notes: "",
    phone_number: "",
  });
  const [coords, setCoords] = useState<LocationCoords | null>(null);
  const [areaName, setAreaName] = useState("");
  const [days, setDays] = useState<MinistryDay[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  if (!person) {
    return (
      <EmptyState
        title="Person not found"
        action={
          <Link href="/people">
            <Button>Back to People</Button>
          </Link>
        }
      />
    );
  }

  const startEdit = () => {
    setForm({
      name: person.name,
      general_location: person.general_location || "",
      preferred_contact_time: person.preferred_contact_time || "",
      first_met_date: person.first_met_date || "",
      interest_level: person.interest_level || "",
      current_discussion_theme: person.current_discussion_theme || "",
      key_questions: person.key_questions || "",
      private_notes: person.private_notes || "",
      phone_number: person.phone_number || "",
    });
    setCoords(
      person.location_lat != null && person.location_lng != null
        ? { lat: person.location_lat, lng: person.location_lng }
        : null
    );
    setAreaName(person.area?.name || "");
    setDays(daysOf(person));
    setEditError(null);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!form.name.trim()) {
      setEditError("Name is required.");
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      const areaId = await findOrCreateArea(areaName);
      await savePerson({
        id: person.id,
        name: form.name,
        general_location: form.general_location || null,
        location_lat: coords?.lat ?? null,
        location_lng: coords?.lng ?? null,
        area_id: areaId,
        // Only sent when changed, so editing someone still works on a database
        // that has not had migration 019 yet.
        ...(sameDays(days, person.ministry_days ?? []) ? {} : { ministry_days: days }),
        phone_number: form.phone_number || null,
        preferred_contact_time: form.preferred_contact_time || null,
        first_met_date: form.first_met_date || null,
        interest_level: form.interest_level || "unknown",
        current_discussion_theme: form.current_discussion_theme || null,
        key_questions: form.key_questions || null,
        private_notes: form.private_notes || null,
      });
      setEditing(false);
    } catch (err) {
      setEditError(formatDbError("save person", err, "Could not save changes."));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleArchive = async () => {
    await archivePerson(person.id);
    router.replace("/people");
  };

  const doSchedule = async () => {
    if (!scheduleDate) {
      setScheduleError("Choose a date.");
      return;
    }
    setScheduleError(null);
    scheduleId.current ??= crypto.randomUUID();
    const visit = {
      person_id: person.id,
      // The conversation this visit follows up on (history), not a source
      // of the new visit's topic.
      conversation_id: timeline[0]?.id || null,
      scheduled_date: scheduleDate,
      scheduled_time: scheduleTime || null,
      status: "planned" as const,
      last_topic: timeline[0]?.main_topic || person.current_discussion_theme,
      question_to_answer: person.key_questions,
      // "Next topic" belongs to this new scheduled visit: whatever the user
      // enters here, never the previous conversation's stale one.
      next_planned_topic: scheduleTopic.trim() || null,
      general_location: person.general_location,
      // Preparation for THIS visit, kept on the visit itself.
      preparation_notes: scheduleNotes.trim() || null,
      completed_at: null,
    };
    try {
      await createReturnVisit(visit, { clientId: scheduleId.current });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("DUPLICATE_EVENT:")) {
        // Same person, same date and time is the same visit, not a second one.
        setScheduleError(msg.replace("DUPLICATE_EVENT: ", ""));
        return;
      }
      setScheduleError(
        formatDbError("schedule visit", err, "Could not schedule this visit.")
      );
      return;
    }
    scheduleId.current = null;
    setScheduling(false);
    setScheduleDate("");
    setScheduleTime("");
    setScheduleTopic("");
    setScheduleNotes("");
  };
  const handleSchedule = () => guard(doSchedule);

  if (editing) {
    return (
      <div className="space-y-4 animate-fade-up">
        <PageHeader title="Edit Person" />
        <Input
          label="Name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <LocationField
          value={form.general_location}
          onChange={(value) => setForm({ ...form, general_location: value })}
          coords={coords}
          onCoordsChange={setCoords}
        />
        <AreaField value={areaName} onChange={setAreaName} areas={areas} />
        <MinistryDayPicker value={days} onChange={setDays} />
        <Input
          label="Phone number"
          type="tel"
          value={form.phone_number}
          onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
          placeholder="0772 123456"
          hint="Used for the Call and WhatsApp buttons on this person's profile. It is not added to your phone's contacts."
        />
        <Input
          label="Preferred contact time"
          value={form.preferred_contact_time}
          onChange={(e) =>
            setForm({ ...form, preferred_contact_time: e.target.value })
          }
        />
        <Input
          label="First met date"
          type="date"
          value={form.first_met_date}
          onChange={(e) => setForm({ ...form, first_met_date: e.target.value })}
        />
        <Select
          label="Interest level"
          value={form.interest_level}
          onChange={(e) =>
            setForm({
              ...form,
              interest_level: e.target.value as InterestLevel | "",
            })
          }
        >
          <option value="">Not set</option>
          {INTEREST_LEVEL_ORDER.map((k) => (
            <option key={k} value={k}>
              {INTEREST_LABELS[k]}
            </option>
          ))}
        </Select>
        <Input
          label="Current discussion theme"
          value={form.current_discussion_theme}
          onChange={(e) =>
            setForm({ ...form, current_discussion_theme: e.target.value })
          }
        />
        <Textarea
          label="Key questions"
          value={form.key_questions}
          onChange={(e) => setForm({ ...form, key_questions: e.target.value })}
        />
        <Textarea
          label="Private notes"
          value={form.private_notes}
          onChange={(e) => setForm({ ...form, private_notes: e.target.value })}
        />
        {editError && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {editError}
          </p>
        )}
        <Button className="w-full" disabled={savingEdit} onClick={() => void saveEdit()}>
          {savingEdit ? "Saving…" : "Save changes"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          disabled={savingEdit}
          onClick={() => setEditing(false)}
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-fade-up">
      <PageHeader
        title={person.name}
        subtitle={person.general_location || "No location set"}
        action={<InterestBadge level={person.interest_level} showUnknown />}
      />

      {person.location_lat != null && person.location_lng != null && (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${person.location_lat},${person.location_lng}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-emerald-600 bg-white px-4 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-50"
        >
          <MapPin className="h-4 w-4" aria-hidden="true" />
          Reopen pinned location in Maps
        </a>
      )}

      {person.is_demo && <StatusBadge kind="demo" label="Demo data" />}

      <Card className="space-y-2 text-sm">
        {person.area ? (
          <Link
            href={`/areas/${person.area.id}`}
            className="flex justify-between gap-3"
          >
            <span className="text-stone-500">Area</span>
            <span className="text-right text-emerald-800 underline decoration-emerald-200 underline-offset-2">
              {person.area.name}
            </span>
          </Link>
        ) : (
          <Row label="Area" value={null} />
        )}
        <Row
          label="Ministry days"
          value={daysOf(person).length ? describeDays(daysOf(person)) : null}
        />
        <Row label="Preferred time" value={person.preferred_contact_time} />
        <Row
          label="First met"
          value={
            person.first_met_date
              ? formatDisplayDate(person.first_met_date)
              : null
          }
        />
        <div className="flex items-start justify-between gap-3">
          <span className="text-stone-500">Discussion theme</span>
          {person.current_discussion_theme ? (
            <TopicBadge topic={person.current_discussion_theme} />
          ) : (
            <span className="text-stone-400">—</span>
          )}
        </div>
        <Row label="Key questions" value={person.key_questions} />
        {nextVisit ? (
          <Link
            href={
              nextVisit.event_type === "bible_study"
                ? `/bible-studies/${nextVisit.bible_study_id}`
                : `/return-visits/${nextVisit.return_visit_id}`
            }
            className="flex justify-between gap-3"
          >
            <span className="text-stone-400">
              {nextVisit.event_type === "bible_study" ? "Next Bible study" : "Next visit"}
            </span>
            <span
              className={
                nextVisit.state === "overdue"
                  ? "text-right text-rose-700 underline decoration-rose-200 underline-offset-2"
                  : "text-right text-emerald-800 underline decoration-emerald-200 underline-offset-2"
              }
            >
              {nextVisit.state === "overdue" ? "Overdue · " : ""}
              {formatDisplayDate(nextVisit.scheduled_date)}
              {nextVisit.scheduled_time ? ` · ${nextVisit.scheduled_time}` : ""}
            </span>
          </Link>
        ) : (
          <Row label="Next visit" value={null} />
        )}
        {nextVisit?.topic_or_lesson && (
          <div className="flex items-start justify-between gap-3">
            <span className="text-stone-400">
              {nextVisit.event_type === "bible_study" ? "Lesson" : "Next topic"}
            </span>
            <TopicBadge topic={nextVisit.topic_or_lesson} tone="amber" />
          </div>
        )}
        {nextVisit?.preparation_notes && (
          <Row label="Preparation" value={nextVisit.preparation_notes} />
        )}
        {person.private_notes && (
          <div className="pt-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-stone-400">
              Private notes
            </p>
            <p className="mt-1 text-stone-700">{person.private_notes}</p>
          </div>
        )}
      </Card>

      <ContactButtons phoneNumber={person.phone_number} personName={person.name} />

      <PersonPhotoGallery personId={person.id} />

      <div className="grid grid-cols-2 gap-2">
        <Link href={`/conversations/record?personId=${person.id}`}>
          <Button variant="record" className="w-full" size="sm">
            Voice note
          </Button>
        </Link>
        <Link href={`/conversations/new?personId=${person.id}`}>
          <Button variant="secondary" className="w-full" size="sm">
            Written note
          </Button>
        </Link>
        <Button
          variant="secondary"
          className="w-full"
          size="sm"
          onClick={() => {
            scheduleId.current = null;
            setScheduleError(null);
            setScheduling(true);
          }}
        >
          Schedule visit
        </Button>
        <Button variant="secondary" className="w-full" size="sm" onClick={startEdit}>
          Edit
        </Button>
      </div>
      {bibleStudies.some((s) => s.person_id === person.id) ? (
        <Link
          href={`/bible-studies/${
            bibleStudies.find((s) => s.person_id === person.id)!.id
          }`}
        >
          <Button className="w-full bg-amber-700 hover:bg-amber-800" size="sm">
            Open Bible Study
          </Button>
        </Link>
      ) : (
        <Link href={`/bible-studies/new?personId=${person.id}`}>
          <Button className="w-full bg-amber-700 hover:bg-amber-800" size="sm">
            Start Bible Study
          </Button>
        </Link>
      )}
      <Button
        variant="secondary"
        className="w-full"
        onClick={() => setAddingReminder(true)}
      >
        Add reminder
      </Button>
      <section>
        {personReminders.length > 0 && (
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">
            Reminders
          </h2>
        )}
        <ReminderList reminders={personReminders} showPerson={false} />
      </section>
      <Button
        variant="ghost"
        className="w-full"
        onClick={() => setMerging(true)}
      >
        Merge with another contact
      </Button>
      <Button
        variant="ghost"
        className="w-full text-rose-700"
        onClick={() => setArchiving(true)}
      >
        Archive Person
      </Button>

      {(personVisits.length > 0 || personStudies.length > 0) && (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">
            Visits &amp; Bible studies
          </h2>
          <div className="space-y-2">
            {personStudies.map((s) => (
              <Link key={s.id} href={`/bible-studies/${s.id}`} className="block">
                <Card className="ring-amber-100">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-stone-900">{s.publication}</p>
                      <p className="mt-0.5 text-sm text-stone-500">
                        {s.current_lesson || "Bible study"}
                      </p>
                    </div>
                    <StatusBadge
                      kind={
                        s.status === "active"
                          ? "study_active"
                          : s.status === "paused"
                            ? "study_paused"
                            : "study_completed"
                      }
                    />
                  </div>
                </Card>
              </Link>
            ))}
            {personVisits.map((rv) => {
              const state =
                rv.status === "completed"
                  ? "completed"
                  : (activities.find((a) => a.return_visit_id === rv.id)?.state ??
                    "upcoming");
              return (
                <Link key={rv.id} href={`/return-visits/${rv.id}`} className="block">
                  <Card>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-stone-900">
                          {formatDisplayDate(rv.scheduled_date)}
                          {rv.scheduled_time ? ` · ${rv.scheduled_time}` : ""}
                        </p>
                        {rv.next_planned_topic && (
                          <p className="mt-0.5 truncate text-sm text-stone-500">
                            {rv.next_planned_topic}
                          </p>
                        )}
                      </div>
                      <StatusBadge
                        kind={
                          state === "overdue"
                            ? "overdue"
                            : state === "completed"
                              ? "completed"
                              : "return_visit"
                        }
                      />
                    </div>
                  </Card>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">
          Conversation timeline
        </h2>
        {timeline.length === 0 ? (
          <EmptyState title="No conversations yet" />
        ) : (
          <div className="space-y-3">
            {timeline.map((c) => (
              <Card key={c.id}>
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-medium text-stone-500">
                    {formatDisplayDate(c.conversation_date)}
                    {c.approximate_time ? ` · ${c.approximate_time}` : ""}
                  </p>
                  <InterestBadge level={person.interest_level} />
                </div>
                {c.main_topic ? (
                  <div className="mt-2">
                    <TopicBadge topic={c.main_topic} />
                  </div>
                ) : null}
                {c.summary && (
                  <p className="mt-2 text-sm leading-relaxed text-stone-700">
                    {c.summary}
                  </p>
                )}
                {(c.scriptures?.length || 0) > 0 && (
                  <ScriptureBadgeList
                    className="mt-2"
                    references={c.scriptures!.map((s) => s.scripture_reference)}
                  />
                )}
                {c.questions_asked && (
                  <p className="mt-2 text-xs text-stone-500">
                    Questions: {c.questions_asked}
                  </p>
                )}
                {c.publications_shared && (
                  <p className="mt-1 text-xs text-stone-500">
                    Shared: {c.publications_shared}
                  </p>
                )}
                {c.action_required && (
                  <p className="mt-2 text-xs font-medium text-stone-600">
                    To do: {c.action_required}
                  </p>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      {addingReminder && (
        <AddReminderSheet
          personId={person.id}
          onClose={() => setAddingReminder(false)}
        />
      )}

      {merging && (
        <MergeContactsSheet
          keepId={person.id}
          allowSwap={false}
          onClose={() => setMerging(false)}
        />
      )}

      <ConfirmDialog
        open={archiving}
        title="Archive this person?"
        message="They will be hidden from your list. You can bring them back any time from 'Show archived' on the People page, or delete them for good from there."
        confirmLabel="Archive"
        danger
        onConfirm={handleArchive}
        onCancel={() => setArchiving(false)}
      />

      <Sheet
        open={scheduling}
        title="Schedule return visit"
        subtitle={`Visit with ${person.name}`}
        onClose={() => setScheduling(false)}
      >
        <Input
          label="Date"
          type="date"
          value={scheduleDate}
          onChange={(e) => setScheduleDate(e.target.value)}
        />
        <TimeField
          label="Time"
          value={scheduleTime}
          onChange={setScheduleTime}
        />
        <Input
          label="Next topic (optional)"
          value={scheduleTopic}
          onChange={(e) => setScheduleTopic(e.target.value)}
          placeholder="What do you plan to discuss?"
        />
        <Textarea
          label="Preparation notes (optional)"
          value={scheduleNotes}
          onChange={(e) => setScheduleNotes(e.target.value)}
          placeholder="Anything to bring or get ready"
        />
        {scheduleError && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {scheduleError}
          </p>
        )}
        <Button className="w-full" onClick={handleSchedule}>
          Schedule
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={() => setScheduling(false)}
        >
          Cancel
        </Button>
      </Sheet>
    </div>
  );
}

function Row({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-stone-400">{label}</span>
      <span className="text-right text-stone-800">{value || "—"}</span>
    </div>
  );
}
