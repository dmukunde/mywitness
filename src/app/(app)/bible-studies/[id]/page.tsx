"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRouteParams } from "@/hooks/useRouteParams";
import { useMemo, useState } from "react";
import { useApp } from "@/lib/app-context";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  PageHeader,
  Sheet,
  TimeField,
} from "@/components/ui";
import {
  ScriptureBadgeList,
  StatusBadge,
  TopicBadge,
} from "@/components/badges";
import { ContactButtons } from "@/components/ContactButtons";
import { HandOverSheet } from "@/components/HandOverSheet";
import { HandoverReplyForm } from "@/components/HandoverReplyForm";
import {
  clearCovering,
  clearHandedOver,
  getCovering,
  getHandedOver,
} from "@/lib/handover-store";
import { describeHandBack, readCovering, shouldRemovePerson } from "@/lib/handover";
import { PersonPhotoGallery } from "@/components/PersonPhotoGallery";
import {
  statusAfterScheduling,
  studyProgressLabel,
  studyProgressPercent,
} from "@/lib/bible-study";
import { formatDisplayDate, parseScriptures } from "@/lib/utils";
import { formatDbError } from "@/lib/db-errors";
import { nextActivityForStudy } from "@/lib/schedule";

export default function BibleStudyProfilePage() {
  const params = useRouteParams();
  const router = useRouter();
  const {
    bibleStudies,
    studySessions,
    activities,
    people,
    updateBibleStudyStatus,
    saveBibleStudy,
    archiveBibleStudy,
    displayName,
    removeCoveredStudy,
  } = useApp();

  const study = bibleStudies.find((s) => s.id === params.id);
  const person = study
    ? study.person || people.find((p) => p.id === study.person_id)
    : null;

  const sessions = useMemo(
    () =>
      studySessions
        .filter((s) => s.bible_study_id === params.id)
        .sort((a, b) => b.session_date.localeCompare(a.session_date)),
    [studySessions, params.id]
  );

  const [scheduling, setScheduling] = useState(false);
  const [nextDate, setNextDate] = useState("");
  const [nextTime, setNextTime] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [handingOver, setHandingOver] = useState(false);
  const [sendingUpdate, setSendingUpdate] = useState(false);
  const [handingBack, setHandingBack] = useState(false);
  const [handBackError, setHandBackError] = useState<string | null>(null);
  // Bumped to show a change to what this phone remembers about handovers.
  const [, setHandoverNote] = useState(0);

  if (!study) {
    return (
      <EmptyState
        title="Bible study not found"
        action={
          <Link href="/bible-studies">
            <Button className="bg-amber-700 hover:bg-amber-800">Back</Button>
          </Link>
        }
      />
    );
  }

  const handedOver = getHandedOver(study.id);
  // Recorded on the study itself; the phone's own note covers older ones.
  const remembered = getCovering(study.id);
  const covering =
    readCovering(study.covering) ??
    (remembered && {
      owner_study_id: remembered.ownerStudyId,
      from: remembered.from,
      person: remembered.person,
      end: remembered.end,
      person_was_created: remembered.personWasCreated === true,
    });
  const removePerson = covering ? shouldRemovePerson(study, covering, bibleStudies) : false;

  const handBack = async () => {
    setHandingBack(false);
    setSendingUpdate(false);
    setHandBackError(null);
    try {
      await removeCoveredStudy(study.id, removePerson);
      clearCovering(study.id);
      router.replace("/bible-studies?deleted=1");
    } catch (e) {
      setHandBackError(
        e instanceof Error && e.message ? e.message : "Could not remove it. Please try again."
      );
    }
  };

  const pct = studyProgressPercent(study);
  // The study's appointment as the rest of the app sees it (Calendar, Home):
  // only an active study has one.
  const nextActivity = nextActivityForStudy(activities, study.id);
  const overdue = activities.some(
    (a) =>
      a.event_type === "bible_study" &&
      a.bible_study_id === study.id &&
      a.state === "overdue"
  );
  const statusKind =
    study.status === "active"
      ? "study_active"
      : study.status === "paused"
        ? "study_paused"
        : "study_completed";

  const saveNext = async () => {
    if (!nextDate) return;
    try {
      await saveBibleStudy(
        {
          person_id: study.person_id,
          publication: study.publication,
          starting_lesson: study.starting_lesson || "",
          current_lesson: study.current_lesson || "",
          current_lesson_number: study.current_lesson_number,
          total_lessons: study.total_lessons,
          study_frequency: study.study_frequency,
          preferred_day: study.preferred_day || "",
          preferred_time: study.preferred_time || "",
          first_study_date: study.first_study_date || "",
          next_study_date: nextDate,
          next_study_time: nextTime,
          general_location: study.general_location || "",
          location_lat: person?.location_lat ?? null,
          location_lng: person?.location_lng ?? null,
          // Scheduling the next study means it is going on — reopen a paused
          // or finished study so the appointment shows on Calendar and Home.
          status: statusAfterScheduling(study.status, nextDate),
          preparation_notes: study.preparation_notes || "",
          private_notes: study.private_notes || "",
          source_return_visit_id: study.source_return_visit_id || "",
        },
        study.id
      );
      setScheduling(false);
    } catch (err) {
      window.alert(
        formatDbError("schedule next study", err, "Could not schedule the next study.")
      );
    }
  };

  const confirmDelete = async () => {
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await archiveBibleStudy(study.id);
      router.replace("/bible-studies?deleted=1");
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Could not delete this Bible study."
      );
      setDeleteBusy(false);
      setDeleting(false);
    }
  };

  return (
    <div className="animate-fade-up space-y-5">
      <PageHeader
        title={person?.name || "Bible Study"}
        subtitle={study.publication}
        accent="gold"
        action={
          <div className="flex flex-col items-end gap-1.5">
            <StatusBadge kind={statusKind} />
            {overdue && <StatusBadge kind="overdue" />}
          </div>
        }
      />

      <Card className="space-y-3 ring-amber-100">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-amber-950">
            {studyProgressLabel(study)}
          </p>
          <p className="text-sm font-semibold text-amber-900">{pct}% complete</p>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-amber-100">
          <div
            className="h-full rounded-full bg-amber-500 transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
      </Card>

      <Card className="space-y-2 text-sm ring-amber-50">
        <Row label="Current lesson" value={study.current_lesson} />
        {nextActivity ? (
          <Link
            href={`/calendar?date=${nextActivity.scheduled_date}`}
            className="flex justify-between gap-3"
          >
            <span className="text-stone-500">Next study</span>
            <span className="text-right text-amber-800 underline decoration-amber-200 underline-offset-2">
              {formatDisplayDate(nextActivity.scheduled_date)}
              {nextActivity.scheduled_time
                ? ` · ${nextActivity.scheduled_time}`
                : ""}
            </span>
          </Link>
        ) : (
          <Row
            label="Next study"
            value={
              study.status === "active"
                ? null
                : study.status === "paused"
                  ? "Paused — schedule one to resume"
                  : "Finished — schedule one to reopen"
            }
          />
        )}
        <Row
          label="Last study"
          value={
            study.last_study_date
              ? formatDisplayDate(study.last_study_date)
              : null
          }
        />
        <Row label="Location" value={study.general_location} />
        <Row label="Preparation" value={study.preparation_notes} />
        {study.private_notes && (
          <Row label="Private notes" value={study.private_notes} />
        )}
      </Card>

      {person?.phone_number && (
        <ContactButtons phoneNumber={person.phone_number} personName={person.name} />
      )}

      {handedOver && (
        <Card className="space-y-2 bg-amber-50 ring-amber-200">
          <p className="text-sm text-amber-950">
            Handed over{handedOver.to ? ` to ${handedOver.to}` : ""} from{" "}
            {formatDisplayDate(handedOver.start)} to {formatDisplayDate(handedOver.end)}.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              clearHandedOver(study.id);
              setHandoverNote((n) => n + 1);
            }}
          >
            I&apos;m back, remove this note
          </Button>
        </Card>
      )}

      {covering && (
        <Card className="space-y-2 bg-emerald-50 ring-emerald-200">
          <p className="text-sm text-emerald-950">
            You are covering this study for {covering.from} until {formatDisplayDate(covering.end)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setSendingUpdate(true)}>
              Send an update to {covering.from}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-rose-700"
              onClick={() => setHandingBack(true)}
            >
              Hand back and remove from my app
            </Button>
          </div>
          {handBackError && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{handBackError}</p>
          )}
        </Card>
      )}

      {person && <PersonPhotoGallery personId={person.id} readOnly />}

      <div className="space-y-2">
        <Link href={`/bible-studies/${study.id}/record`} className="block">
          <Button className="w-full bg-amber-700 hover:bg-amber-800">
            Voice note for this study
          </Button>
        </Link>
        <Link href={`/bible-studies/${study.id}/session`} className="block">
          <Button variant="secondary" className="w-full">
            Write study notes
          </Button>
        </Link>
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => {
            setNextDate(study.next_study_date || "");
            setNextTime(study.next_study_time || "");
            setScheduling(true);
          }}
        >
          {overdue ? "Reschedule study" : "Schedule next study"}
        </Button>
        {person && study.status !== "completed" && !covering && (
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => setHandingOver(true)}
          >
            Hand over this study
          </Button>
        )}
        {study.status === "active" && (
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => void updateBibleStudyStatus(study.id, "paused")}
          >
            Pause study
          </Button>
        )}
        {study.status === "paused" && (
          <Button
            variant="ghost"
            className="w-full text-amber-800"
            onClick={() => void updateBibleStudyStatus(study.id, "active")}
          >
            Resume study
          </Button>
        )}
        {study.status !== "completed" && (
          <Button
            variant="ghost"
            className="w-full text-emerald-800"
            onClick={() => setFinishing(true)}
          >
            Mark study as finished
          </Button>
        )}
        {person && (
          <Link href={`/people/${person.id}`} className="block">
            <Button variant="ghost" className="w-full">
              Open person profile
            </Button>
          </Link>
        )}
        <Button
          variant="ghost"
          className="w-full text-rose-700"
          onClick={() => setDeleting(true)}
        >
          Delete Bible Study
        </Button>
        {deleteError && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {deleteError}
          </p>
        )}
      </div>

      {scheduling && (
        <Card className="space-y-3 ring-amber-100">
          <Input
            label="Next study date"
            type="date"
            value={nextDate}
            onChange={(e) => setNextDate(e.target.value)}
          />
          <TimeField label="Time" value={nextTime} onChange={setNextTime} />
          <Button
            className="w-full bg-amber-700 hover:bg-amber-800"
            onClick={() => void saveNext()}
          >
            Save schedule
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => setScheduling(false)}
          >
            Cancel
          </Button>
        </Card>
      )}

      {person && (
        <HandOverSheet
          key={study.id}
          study={study}
          person={person}
          open={handingOver}
          onClose={() => {
            setHandingOver(false);
            setHandoverNote((n) => n + 1);
          }}
        />
      )}

      {covering && (
        <Sheet
          open={sendingUpdate}
          title={`Update for ${covering.from}`}
          subtitle={`Bible study with ${covering.person}`}
          onClose={() => setSendingUpdate(false)}
        >
          <HandoverReplyForm
            studyId={covering.owner_study_id}
            personName={covering.person}
            sendTo={covering.from}
            initial={{
              by: displayName,
              lessonNumber: study.current_lesson_number,
              status: study.status,
              nextDate: study.next_study_date,
              nextTime: study.next_study_time,
            }}
            afterSend={
              <Button
                variant="ghost"
                size="sm"
                className="text-rose-700"
                onClick={() => {
                  setSendingUpdate(false);
                  setHandingBack(true);
                }}
              >
                Sent it? Remove this study from my app
              </Button>
            }
          />
        </Sheet>
      )}

      {covering && (
        <ConfirmDialog
          open={handingBack}
          title={`Hand back to ${covering.from}?`}
          message={describeHandBack(covering, removePerson)}
          confirmLabel="Remove for good"
          danger
          onConfirm={() => void handBack()}
          onCancel={() => setHandingBack(false)}
        />
      )}

      <ConfirmDialog
        open={finishing}
        title="Mark this study as finished?"
        message="This ends the whole study and removes its upcoming appointment from your calendar. Your session history stays. You can reopen it any time by scheduling a next study. To skip just one session, use Schedule next study instead."
        confirmLabel="Mark as finished"
        onConfirm={() => {
          setFinishing(false);
          void updateBibleStudyStatus(study.id, "completed");
        }}
        onCancel={() => setFinishing(false)}
      />

      <ConfirmDialog
        open={deleting}
        title={`Delete this Bible study${person?.name ? ` with ${person.name}` : ""}?`}
        message={
          sessions.length > 0
            ? `This hides it from your active list. It won't delete ${person?.name || "the person"}'s profile, and all ${sessions.length} study session record${sessions.length === 1 ? "" : "s"} and notes stay in your history — you just won't see it in active studies anymore.`
            : `This hides it from your active list. It won't delete ${person?.name || "the person"}'s profile or any of their conversation history.`
        }
        confirmLabel={deleteBusy ? "Deleting…" : "Delete Bible Study"}
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(false)}
      />

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-amber-900/70">
          Study session timeline
        </h2>
        {sessions.length === 0 ? (
          <EmptyState title="No sessions recorded yet" />
        ) : (
          <div className="space-y-3">
            {sessions.map((s) => (
              <Card key={s.id} className="ring-amber-50">
                <p className="text-xs font-medium text-stone-500">
                  {formatDisplayDate(s.session_date)}
                </p>
                {(s.start_lesson || s.end_lesson) && (
                  <p className="mt-2 text-sm font-medium text-amber-950">
                    {[s.start_lesson, s.end_lesson].filter(Boolean).join(" → ")}
                  </p>
                )}
                {s.topics_discussed && (
                  <div className="mt-2">
                    <TopicBadge topic={s.topics_discussed} />
                  </div>
                )}
                {s.summary && (
                  <p className="mt-2 text-sm text-stone-700">{s.summary}</p>
                )}
                {s.scriptures_discussed && (
                  <ScriptureBadgeList
                    className="mt-2"
                    references={parseScriptures(s.scriptures_discussed)}
                  />
                )}
                {s.questions_raised && (
                  <p className="mt-2 text-xs text-stone-500">
                    Questions: {s.questions_raised}
                  </p>
                )}
                {s.homework && (
                  <p className="mt-1 text-xs text-stone-500">
                    Homework: {s.homework}
                  </p>
                )}
                {s.next_lesson && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-stone-500">Next:</span>
                    <TopicBadge topic={s.next_lesson} tone="amber" />
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      <Button variant="ghost" className="w-full" onClick={() => router.back()}>
        Back
      </Button>
    </div>
  );
}

function Row({
  label,
  value,
}: {
  label: string;
  value?: string | null;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-stone-500">{label}</span>
      <span className="max-w-[60%] text-right text-stone-800">
        {value || "—"}
      </span>
    </div>
  );
}
