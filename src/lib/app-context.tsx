"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { User } from "@supabase/supabase-js";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  isDemoMode,
  loadDemoData,
  resetDemoData,
  saveDemoData,
  setDemoMode as persistDemoMode,
} from "@/lib/demo-store";
import type { DemoData } from "@/lib/demo-data";
import type {
  Area,
  BibleStudy,
  BibleStudyFormData,
  BibleStudySession,
  BibleStudySessionFormData,
  Conversation,
  ConversationFormData,
  MinistrySession,
  Person,
  PersonPhoto,
  Profile,
  Reminder,
  ReturnVisit,
  ScheduledMinistryEvent,
  StudyNote,
  StudyNoteFormData,
  ToolkitEntry,
  ToolkitFormData,
  UserSettings,
} from "@/lib/types";
import { toolkitPayload } from "@/lib/toolkit";
import {
  completionPatch,
  isOpen,
  type PersonalReminder,
  type ReminderRepeat,
} from "@/lib/reminders";
import { emptyToNull, minutesBetween, parseScriptures, sanitizeDisplayName, todayISO } from "@/lib/utils";
import { mergePeopleInData, unmergePeopleInData } from "@/lib/person-merge";
import { openStore, type KeyValueStore } from "@/lib/offline/store";
import { Outbox, applyOps, createOp, type OutboxOp } from "@/lib/offline/outbox";
import {
  SNAPSHOT_VERSION,
  clearUserData,
  loadLastUser,
  loadSnapshot,
  removeOtherUsersData,
  saveSnapshot,
  type Snapshot,
} from "@/lib/offline/snapshot";
import {
  CLASH_MESSAGE,
  DUPLICATE_PERSON_MESSAGE,
  isNetworkError,
  withTimeout,
} from "@/lib/offline/errors";
import { buildPersonInsert, buildPersonUpdate, withDetails } from "@/lib/offline/person-changes";
import { removePersonFromDemoData } from "@/lib/person-delete";
import type { StudyCovering } from "@/lib/handover";
import {
  buildCancel,
  buildVisitCreate,
  buildVisitUpdate,
  withEventPerson,
  withVisitDetails,
  type EventChange,
} from "@/lib/offline/visit-changes";
import {
  dismissRemindersForVisits,
  saveBibleStudyDemo,
  saveBibleStudyRemote,
  saveStudySessionDemo,
  saveStudySessionRemote,
  setReturnVisitStatusDemo,
  setReturnVisitStatusRemote,
  syncReturnVisitEventDemo,
  upsertReturnVisitEventSupabase,
} from "@/lib/ministry-api";
import { findDuplicateMinistryEvent } from "@/lib/ministry-scheduling";
import type { MinistryDay } from "@/lib/ministry-days";
import {
  buildActivities,
  findPlannedVisitInSlot,
  returnVisitsToComplete,
  returnVisitsToSupersede,
  type ScheduledActivity,
} from "@/lib/schedule";
import { addMinutes, format, parseISO } from "date-fns";

const DISPLAY_NAME_KEY = "mywitness-display-name";

interface AppContextValue {
  user: User | null;
  loading: boolean;
  demoMode: boolean;
  displayName: string;
  settings: UserSettings | null;
  people: Person[];
  conversations: Conversation[];
  returnVisits: ReturnVisit[];
  sessions: MinistrySession[];
  reminders: Reminder[];
  bibleStudies: BibleStudy[];
  studySessions: BibleStudySession[];
  ministryEvents: ScheduledMinistryEvent[];
  /**
   * Every scheduled return visit / Bible study with its derived lifecycle
   * state (upcoming, due, overdue, completed). The one place screens should
   * read "what's scheduled" from — see lib/schedule.ts.
   */
  activities: ScheduledActivity[];
  areas: Area[];
  personPhotos: PersonPhoto[];
  studyNotes: StudyNote[];
  /** My Teaching Toolkit — the user's private FAQs, scriptures and starters. */
  toolkitEntries: ToolkitEntry[];
  /** The one open (end_time null) ministry session for this user, if any. */
  activeMinistrySession: MinistrySession | null;
  /**
   * How what is on screen was loaded:
   *  - "loading": first load in progress
   *  - "ready": confirmed with the server just now
   *  - "stale": the server could not be reached; showing the copy kept on this phone
   *  - "error": nothing could be loaded and there is no copy on this phone
   */
  loadState: "loading" | "ready" | "stale" | "error";
  /** When the records on screen were last confirmed with the server (ISO time), if known. */
  lastSyncedAt: string | null;
  /** Whether the server could be reached the last time we tried. */
  online: boolean;
  /** Changes made on this phone that have not been sent yet. */
  pendingChanges: number;
  /** Changes the server refused, waiting for the person to retry or discard. */
  failedChanges: OutboxOp[];
  /** True when waiting changes cannot be sent until the person signs in again. */
  needsSignIn: boolean;
  /** Tries to reach the server now: reloads the records and sends waiting changes. */
  syncNow: () => Promise<void>;
  retryFailedChanges: () => Promise<void>;
  discardFailedChanges: () => Promise<void>;
  refresh: () => Promise<void>;
  enableDemoMode: () => void;
  disableDemoMode: () => void;
  resetDemo: () => void;
  updateDisplayName: (name: string) => Promise<void>;
  updateEmail: (email: string) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  /** Upsert a day's ministry time — manual entry only, no live timer. */
  saveDailyMinistryTime: (input: {
    date?: string;
    hours: number;
    minutes: number;
    notes?: string;
  }) => Promise<MinistrySession>;
  updateSession: (
    id: string,
    patch: Partial<MinistrySession>
  ) => Promise<void>;
  /** Deletes a single saved ministry-time entry (timer or manual). */
  deleteMinistrySession: (id: string) => Promise<void>;
  /** Starts a live timer session; throws if one is already running. */
  startMinistryTimer: () => Promise<MinistrySession>;
  /** Ends the active timer, applying an optionally edited final duration. */
  endMinistryTimer: (input: {
    durationMinutesOverride?: number;
    notes?: string;
  }) => Promise<void>;
  /** Deletes the active timer session entirely — for an accidental start. */
  discardMinistryTimer: () => Promise<void>;
  findOrCreateArea: (name: string) => Promise<string | null>;
  saveArea: (id: string, patch: Partial<Area>) => Promise<Area>;
  /** Create (no id) or update (existingId) a Study Notebook entry. */
  saveStudyNote: (
    form: StudyNoteFormData,
    existingId?: string
  ) => Promise<StudyNote>;
  /** Soft-delete: hides the note from the notebook but never destroys it. */
  archiveStudyNote: (id: string) => Promise<void>;
  /**
   * Create (no existingId) or update a Toolkit entry. `clientId` makes a
   * create safe to repeat: saving the same form twice returns the one entry.
   */
  saveToolkitEntry: (
    form: ToolkitFormData,
    existingId?: string,
    opts?: { clientId?: string }
  ) => Promise<ToolkitEntry>;
  toggleToolkitFavorite: (id: string) => Promise<void>;
  /** Stamps "recently used" when an entry is opened. Never throws. */
  markToolkitEntryUsed: (id: string) => Promise<void>;
  /** Permanently deletes an entry (callers confirm first). */
  deleteToolkitEntry: (id: string) => Promise<void>;
  addPersonPhoto: (
    personId: string,
    photoPath: string,
    caption?: string | null
  ) => Promise<PersonPhoto>;
  updatePersonPhotoCaption: (
    photoId: string,
    caption: string | null
  ) => Promise<void>;
  deletePersonPhoto: (photoId: string) => Promise<void>;
  reorderPersonPhotos: (
    personId: string,
    orderedIds: string[]
  ) => Promise<void>;
  saveConversation: (
    form: ConversationFormData
  ) => Promise<{ person: Person; conversation: Conversation; returnVisit?: ReturnVisit }>;
  /**
   * Create (no id) or update (id) a person. Pass `clientId` when creating so
   * the same user action is idempotent: a retry or double tap returns the
   * person already created instead of inserting a second one.
   */
  savePerson: (
    person: Partial<Person> & { name: string },
    opts?: { clientId?: string; confirmedDistinct?: boolean }
  ) => Promise<Person>;
  archivePerson: (id: string) => Promise<void>;
  /**
   * Sets the days of the week the user usually visits this person. Updates the
   * screen at once, so quick taps feel instant; throws if it could not be saved.
   */
  setMinistryDays: (personId: string, days: MinistryDay[]) => Promise<void>;
  /** Contacts that were archived (hidden, never deleted) and can be restored. */
  archivedPeople: Person[];
  restorePerson: (id: string) => Promise<void>;
  /** Permanently deletes an ARCHIVED person and everything recorded about them. Needs internet. */
  deletePersonPermanently: (id: string) => Promise<void>;
  /** Records on a study that it is being covered for someone else. */
  markStudyCovering: (studyId: string, covering: StudyCovering) => Promise<void>;
  /**
   * Hands a covered study back: deletes it for good, and the student too when
   * the handover is what added them. Needs internet.
   */
  removeCoveredStudy: (studyId: string, removePerson: boolean) => Promise<void>;
  /** Moves everything from `mergeId` onto `keepId`; returns the merge record (for undo). */
  mergePeople: (keepId: string, mergeId: string) => Promise<string>;
  undoMerge: (logId: string) => Promise<void>;
  /**
   * Personal reminders ("remind me to ..."): their own thing, separate from
   * return visits and Bible studies, about a contact or about nothing in particular.
   */
  personalReminders: PersonalReminder[];
  addPersonalReminder: (
    input: {
      text: string;
      due_at: string;
      person_id?: string | null;
      repeat?: ReminderRepeat;
    },
    opts?: { clientId?: string }
  ) => Promise<PersonalReminder>;
  /** Change a reminder: its words, time, repeat, or done/dismissed state (also how Undo works). */
  updatePersonalReminder: (
    id: string,
    patch: Partial<PersonalReminder>
  ) => Promise<void>;
  /**
   * Mark a reminder done (a repeating one moves on to its next time).
   * Resolves to the patch that puts it back, for Undo.
   */
  finishPersonalReminder: (id: string) => Promise<Partial<PersonalReminder>>;
  updateReturnVisit: (
    id: string,
    patch: Partial<ReturnVisit>
  ) => Promise<void>;
  createReturnVisit: (
    visit: Omit<ReturnVisit, "id" | "user_id" | "created_at" | "updated_at" | "is_demo">,
    /** `person` is for someone saved a moment ago, who may not be in the list yet. */
    opts?: { allowDuplicate?: boolean; clientId?: string; person?: Person }
  ) => Promise<ReturnVisit>;
  /** Saves a short conversation note. Works with no signal. */
  addConversationNote: (note: Conversation) => Promise<void>;
  saveBibleStudy: (
    form: BibleStudyFormData,
    existingId?: string,
    opts?: { allowDuplicate?: boolean; clientId?: string }
  ) => Promise<BibleStudy>;
  saveStudySession: (
    form: BibleStudySessionFormData
  ) => Promise<{ session: BibleStudySession; study: BibleStudy }>;
  updateBibleStudyStatus: (
    id: string,
    status: BibleStudy["status"]
  ) => Promise<void>;
  /** Soft-delete: hides the study and cancels its future scheduled event, but keeps all session history. */
  archiveBibleStudy: (id: string) => Promise<void>;
  /** Soft-delete: marks the return visit cancelled and cancels its scheduled event. */
  deleteReturnVisit: (id: string) => Promise<void>;
  findDuplicateEvent: (candidate: {
    person_id: string;
    event_type: ScheduledMinistryEvent["event_type"];
    scheduled_date: string;
    scheduled_time?: string | null;
  }) => ScheduledMinistryEvent | undefined;
  dismissReminder: (id: string) => Promise<void>;
  updateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  signOut: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const defaultSettings = (userId: string): UserSettings => ({
  id: "local-settings",
  user_id: userId,
  keep_audio_after_transcription: false,
  browser_notifications_enabled: true,
  reminder_minutes_before: 60,
  demo_mode_enabled: true,
  service_year_start_month: 9,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
});

/** How long to wait for the server before treating the signal as gone. */
const AUTH_CHECK_TIMEOUT_MS = 8_000;
const LOAD_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 20_000;
/** How often to try again while changes are waiting or the server could not be reached. */
const RETRY_EVERY_MS = 30_000;

/** Sends one waiting change to the server. Throws if it could not be sent. */
async function sendOutboxOp(op: OutboxOp): Promise<void> {
  const table = createClient().from(op.table);
  const result =
    op.kind === "insert"
      ? await withTimeout(table.insert(op.payload ?? {}), SEND_TIMEOUT_MS)
      : op.kind === "update"
        ? await withTimeout(table.update(op.payload ?? {}).eq("id", op.rowId), SEND_TIMEOUT_MS)
        : await withTimeout(table.delete().eq("id", op.rowId), SEND_TIMEOUT_MS);
  const { error, status } = result;
  if (error) {
    // A clash on an insert can mean an earlier attempt got through before the
    // signal dropped (our own record is already there: fine), or a clash with a
    // DIFFERENT record (for example another visit for the same person at the
    // same date and time): that one is a refusal.
    if (op.kind === "insert" && error.code === "23505") {
      const there = await withTimeout(
        createClient().from(op.table).select("id").eq("id", op.rowId).maybeSingle(),
        SEND_TIMEOUT_MS
      );
      if (there.error) {
        throw Object.assign(new Error(there.error.message), {
          code: there.error.code,
          details: there.error.details,
          hint: there.error.hint,
          status: there.status,
        });
      }
      if (there.data) return;
    }
    throw Object.assign(new Error(error.message), {
      code: error.code,
      details: error.details,
      hint: error.hint,
      status,
    });
  }

  // A person's interest level is also kept on each of their conversations (so
  // list screens agree). Do the same here, once the person's own change is in.
  // Safe to repeat if the signal drops between the two steps.
  if (op.table === "people" && op.kind === "update" && typeof op.payload?.interest_level === "string") {
    const mirrored = await withTimeout(
      createClient()
        .from("conversations")
        .update({ interest_level: op.payload.interest_level })
        .eq("person_id", op.rowId),
      SEND_TIMEOUT_MS
    );
    if (mirrored.error) {
      throw Object.assign(new Error(mirrored.error.message), {
        code: mirrored.error.code,
        details: mirrored.error.details,
        hint: mirrored.error.hint,
        status: mirrored.status,
      });
    }
  }

  // A reminder about a visit that is no longer planned is obsolete. (Best
  // effort: this never fails the change itself.)
  if (
    op.table === "return_visits" &&
    op.kind === "update" &&
    typeof op.payload?.status === "string" &&
    op.payload.status !== "planned"
  ) {
    await dismissRemindersForVisits([op.rowId]);
  }
}

/** The change to a visit's calendar entry, as a waiting change that depends on the visit. */
function eventOp(change: EventChange, visitId: string): OutboxOp {
  return createOp({
    table: "scheduled_ministry_events",
    kind: change.kind,
    rowId: change.id,
    payload: change.payload,
    ...(change.kind === "insert"
      ? { row: change.row as unknown as Record<string, unknown> }
      : {}),
    dependsOn: visitId,
  });
}

/** A stand-in for the signed-in person when only their saved copy is available (no signal). */
function offlineUser(id: string, email: string | null): User {
  return {
    id,
    email: email ?? undefined,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "",
  } as User;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [demoMode, setDemoModeState] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [returnVisits, setReturnVisits] = useState<ReturnVisit[]>([]);
  const [sessions, setSessions] = useState<MinistrySession[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [bibleStudies, setBibleStudies] = useState<BibleStudy[]>([]);
  const [studySessions, setStudySessions] = useState<BibleStudySession[]>([]);
  const [ministryEvents, setMinistryEvents] = useState<ScheduledMinistryEvent[]>(
    []
  );
  const [areas, setAreas] = useState<Area[]>([]);
  const [personPhotos, setPersonPhotos] = useState<PersonPhoto[]>([]);
  const [studyNotes, setStudyNotes] = useState<StudyNote[]>([]);
  const [toolkitEntries, setToolkitEntries] = useState<ToolkitEntry[]>([]);
  const [archivedPeople, setArchivedPeople] = useState<Person[]>([]);
  const [personalReminders, setPersonalReminders] = useState<PersonalReminder[]>([]);
  const [scripturesMap, setScripturesMap] = useState<
    Record<string, { id: string; scripture_reference: string }[]>
  >({});
  const [loadState, setLoadState] = useState<"loading" | "ready" | "stale" | "error">(
    "loading"
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [pendingChanges, setPendingChanges] = useState(0);
  const [failedChanges, setFailedChanges] = useState<OutboxOp[]>([]);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  // The neighbourhoods as they are right now, for work that starts one right
  // before the next (a new area, then the person in it) before the screen has
  // re-drawn with the new list.
  const areasRef = useRef<Area[]>([]);
  useEffect(() => {
    areasRef.current = areas;
  }, [areas]);
  const storeRef = useRef<KeyValueStore | null>(null);
  const outboxRef = useRef<Outbox | null>(null);
  const reconnectingRef = useRef(false);
  // The newest values, for background timers that must not act on stale ones.
  const latest = useRef({ user: null as User | null, loadState: "loading" as string, pending: 0, online: true });
  useEffect(() => {
    latest.current = { user, loadState, pending: pendingChanges, online };
  }, [user, loadState, pendingChanges, online]);

  const applyDemo = useCallback((data: DemoData) => {
    const areaById = new Map((data.areas || []).map((a) => [a.id, a]));
    setPeople(
      data.people
        .filter((p) => !p.archived_at)
        .map((p) => ({
          ...p,
          area: p.area_id ? areaById.get(p.area_id) ?? null : null,
          photos: (data.personPhotos || [])
            .filter((ph) => ph.person_id === p.id)
            .sort((a, b) => a.sort_order - b.sort_order),
        }))
    );
    setArchivedPeople(
      data.people.filter((p) => p.archived_at && !p.merged_into_id)
    );
    setPersonalReminders(
      (data.personalReminders || []).filter((r) => !r.dismissed_at)
    );
    setAreas(data.areas || []);
    setPersonPhotos(data.personPhotos || []);
    const convs = data.conversations.map((c) => ({
      ...c,
      scriptures: data.scriptures
        .filter((s) => s.conversation_id === c.id)
        .map((s) => ({
          id: s.id,
          conversation_id: s.conversation_id,
          user_id: s.user_id,
          scripture_reference: s.scripture_reference,
          created_at: s.created_at,
        })),
      person: data.people.find((p) => p.id === c.person_id) ?? null,
    }));
    setConversations(convs);
    setReturnVisits(
      data.returnVisits.map((rv) => ({
        ...rv,
        person: data.people.find((p) => p.id === rv.person_id) ?? null,
        conversation:
          data.conversations.find((c) => c.id === rv.conversation_id) ?? null,
      }))
    );
    setSessions(data.sessions);
    setReminders(data.reminders.filter((r) => !r.dismissed_at));
    setBibleStudies(
      (data.bibleStudies || [])
        .filter((s) => !s.archived_at)
        .map((s) => ({
          ...s,
          person: data.people.find((p) => p.id === s.person_id) ?? null,
        }))
    );
    setStudySessions(data.studySessions || []);
    setStudyNotes((data.studyNotes || []).filter((n) => !n.archived_at));
    setToolkitEntries(data.toolkitEntries || []);
    setMinistryEvents(
      (data.ministryEvents || []).map((e) => ({
        ...e,
        person: data.people.find((p) => p.id === e.person_id) ?? null,
      }))
    );
    setScripturesMap(
      data.scriptures.reduce<Record<string, { id: string; scripture_reference: string }[]>>(
        (acc, s) => {
          acc[s.conversation_id] = acc[s.conversation_id] || [];
          acc[s.conversation_id].push({
            id: s.id,
            scripture_reference: s.scripture_reference,
          });
          return acc;
        },
        {}
      )
    );
  }, []);

  const refreshFromSupabase = useCallback(
    async (uid: string, email?: string | null) => {
      const supabase = createClient();
      const [
        profileRes,
        peopleRes,
        convRes,
        rvRes,
        sessionsRes,
        remindersRes,
        settingsRes,
        scripturesRes,
        studiesRes,
        studySessionsRes,
        eventsRes,
        areasRes,
        photosRes,
        studyNotesRes,
        toolkitRes,
        archivedRes,
        personalRemindersRes,
      ] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", uid).maybeSingle(),
        supabase
          .from("people")
          .select("*")
          .eq("user_id", uid)
          .is("archived_at", null)
          .order("updated_at", { ascending: false }),
        supabase
          .from("conversations")
          .select("*, person:people(*)")
          .eq("user_id", uid)
          .order("conversation_date", { ascending: false }),
        supabase
          .from("return_visits")
          .select("*, person:people(*), conversation:conversations(*)")
          .eq("user_id", uid)
          .order("scheduled_date", { ascending: true }),
        supabase
          .from("ministry_sessions")
          .select("*")
          .eq("user_id", uid)
          .order("start_time", { ascending: false }),
        supabase
          .from("reminders")
          .select("*")
          .eq("user_id", uid)
          .is("dismissed_at", null)
          .order("due_at", { ascending: true }),
        supabase
          .from("user_settings")
          .select("*")
          .eq("user_id", uid)
          .maybeSingle(),
        supabase.from("conversation_scriptures").select("*").eq("user_id", uid),
        supabase
          .from("bible_studies")
          .select("*, person:people(*)")
          .eq("user_id", uid)
          .is("archived_at", null)
          .order("updated_at", { ascending: false }),
        supabase
          .from("bible_study_sessions")
          .select("*")
          .eq("user_id", uid)
          .order("session_date", { ascending: false }),
        supabase
          .from("scheduled_ministry_events")
          .select("*, person:people(*)")
          .eq("user_id", uid)
          .order("scheduled_date", { ascending: true }),
        supabase
          .from("areas")
          .select("*")
          .eq("user_id", uid)
          .order("name", { ascending: true }),
        supabase
          .from("person_photos")
          .select("*")
          .eq("user_id", uid)
          .order("sort_order", { ascending: true }),
        supabase
          .from("study_notes")
          .select("*")
          .eq("user_id", uid)
          .is("archived_at", null)
          .order("note_date", { ascending: false }),
        supabase
          .from("toolkit_entries")
          .select("*")
          .eq("user_id", uid)
          .order("title", { ascending: true }),
        supabase
          .from("people")
          .select("*")
          .eq("user_id", uid)
          .not("archived_at", "is", null)
          .order("archived_at", { ascending: false }),
        // Open reminders, plus ones finished in the last 60 days (for history).
        supabase
          .from("personal_reminders")
          .select("*")
          .eq("user_id", uid)
          .is("dismissed_at", null)
          .or(
            `done_at.is.null,done_at.gte.${new Date(
              Date.now() - 60 * 86_400_000
            ).toISOString()}`
          )
          .order("due_at", { ascending: true }),
      ]);

      const firstError =
        profileRes.error ||
        peopleRes.error ||
        convRes.error ||
        rvRes.error ||
        sessionsRes.error ||
        remindersRes.error ||
        settingsRes.error ||
        scripturesRes.error;

      if (firstError) {
        console.error("Supabase load error:", firstError);
        throw new Error(
          firstError.message.includes("schema cache") ||
            firstError.message.includes("does not exist")
            ? "Database tables not found. Run supabase/migrations/001_initial_schema.sql in the Supabase SQL Editor."
            : firstError.message
        );
      }

      const bibleTablesMissing =
        studiesRes.error?.message?.includes("does not exist") ||
        studySessionsRes.error?.message?.includes("does not exist") ||
        eventsRes.error?.message?.includes("does not exist") ||
        studiesRes.error?.code === "42P01" ||
        studySessionsRes.error?.code === "42P01" ||
        eventsRes.error?.code === "42P01";

      if (
        (studiesRes.error || studySessionsRes.error || eventsRes.error) &&
        !bibleTablesMissing
      ) {
        console.error("Bible Studies load error:", {
          studiesRes: studiesRes.error,
          studySessionsRes: studySessionsRes.error,
          eventsRes: eventsRes.error,
        });
      }

      const areaPhotoTablesMissing =
        areasRes.error?.message?.includes("does not exist") ||
        photosRes.error?.message?.includes("does not exist") ||
        areasRes.error?.code === "42P01" ||
        photosRes.error?.code === "42P01";

      if ((areasRes.error || photosRes.error) && !areaPhotoTablesMissing) {
        console.error("Areas/Photos load error:", {
          areasRes: areasRes.error,
          photosRes: photosRes.error,
        });
      }

      const studyNotesTableMissing =
        studyNotesRes.error?.message?.includes("does not exist") ||
        studyNotesRes.error?.code === "42P01";
      if (studyNotesRes.error && !studyNotesTableMissing) {
        console.error("Study Notebook load error:", studyNotesRes.error);
      }

      // The Toolkit table appears with migration 014; until then the rest of
      // the app must carry on, with an empty Toolkit.
      const toolkitTableMissing =
        toolkitRes.error?.message?.includes("does not exist") ||
        toolkitRes.error?.message?.includes("schema cache") ||
        toolkitRes.error?.code === "42P01";
      if (toolkitRes.error && !toolkitTableMissing) {
        console.error("Teaching Toolkit load error:", toolkitRes.error);
      }

      const scriptureByConv =
        scripturesRes.data?.reduce<
          Record<string, { id: string; scripture_reference: string }[]>
        >((acc, s) => {
          acc[s.conversation_id] = acc[s.conversation_id] || [];
          acc[s.conversation_id].push({
            id: s.id,
            scripture_reference: s.scripture_reference,
          });
          return acc;
        }, {}) ?? {};

      const areasList = areaPhotoTablesMissing
        ? []
        : (areasRes.data as Area[]) || [];
      const photosList = areaPhotoTablesMissing
        ? []
        : (photosRes.data as PersonPhoto[]) || [];
      // People and neighbourhoods added or changed on this phone that the
      // server has not received yet stay visible on top of what it returned.
      const waiting = outboxRef.current?.all() ?? [];
      const areasShown = applyOps(areasList, waiting, "areas");
      const areaById = new Map(areasShown.map((a) => [a.id, a]));
      const peopleShown = applyOps((peopleRes.data as Person[]) || [], waiting, "people");
      setPeople(
        peopleShown.map((p) => ({
          ...p,
          area: p.area_id ? areaById.get(p.area_id) ?? null : null,
          photos: photosList.filter((ph) => ph.person_id === p.id),
        }))
      );
      setAreas(areasShown);
      setPersonPhotos(photosList);
      const profile = profileRes.data as Profile | null;
      const nameFromProfile = sanitizeDisplayName(
        profile?.display_name,
        email
      );
      setDisplayName(nameFromProfile);
      if (typeof window !== "undefined") {
        if (nameFromProfile) {
          localStorage.setItem(DISPLAY_NAME_KEY, nameFromProfile);
        } else {
          localStorage.removeItem(DISPLAY_NAME_KEY);
        }
      }
      setConversations(
        applyOps((convRes.data as Conversation[]) || [], waiting, "conversations").map((c) => ({
          ...c,
          person: c.person ?? peopleShown.find((p) => p.id === c.person_id) ?? null,
          scriptures: (scriptureByConv[c.id] || []).map((s) => ({
            id: s.id,
            conversation_id: c.id,
            user_id: uid,
            scripture_reference: s.scripture_reference,
            created_at: "",
          })),
        }))
      );
      // Visits and calendar entries scheduled or changed on this phone that the
      // server has not received yet stay visible on top of what it returned.
      setReturnVisits(
        applyOps((rvRes.data as ReturnVisit[]) || [], waiting, "return_visits").map((v) =>
          withVisitDetails(v, peopleShown, (convRes.data as Conversation[]) || [])
        )
      );
      // Time entries made on this phone that the server has not received yet
      // stay visible on top of what the server returned.
      setSessions(
        applyOps(
          (sessionsRes.data as MinistrySession[]) || [],
          outboxRef.current?.all() ?? [],
          "ministry_sessions"
        )
      );
      setReminders((remindersRes.data as Reminder[]) || []);
      setBibleStudies(
        bibleTablesMissing ? [] : (studiesRes.data as BibleStudy[]) || []
      );
      setStudySessions(
        bibleTablesMissing
          ? []
          : (studySessionsRes.data as BibleStudySession[]) || []
      );
      setMinistryEvents(
        bibleTablesMissing
          ? []
          : applyOps(
              (eventsRes.data as ScheduledMinistryEvent[]) || [],
              waiting,
              "scheduled_ministry_events"
            ).map((e) => withEventPerson(e, peopleShown))
      );
      setSettings((settingsRes.data as UserSettings) || defaultSettings(uid));
      setScripturesMap(scriptureByConv);
      setStudyNotes(
        studyNotesTableMissing ? [] : (studyNotesRes.data as StudyNote[]) || []
      );
      // Archived contacts, for the "Archived" list (a contact that was merged
      // into another is restored by undoing the merge, not from here).
      setArchivedPeople(
        archivedRes.error
          ? []
          : ((archivedRes.data as Person[]) || []).filter((p) => !p.merged_into_id)
      );
      // Reminders appear with migration 016; until then the app carries on.
      setPersonalReminders(
        personalRemindersRes.error
          ? []
          : ((personalRemindersRes.data as PersonalReminder[]) || [])
      );
      setToolkitEntries(
        toolkitTableMissing || toolkitRes.error
          ? []
          : ((toolkitRes.data as ToolkitEntry[]) || []).map((e) => ({
              ...e,
              scripture_refs: e.scripture_refs ?? [],
              follow_up_questions: e.follow_up_questions ?? [],
            }))
      );

      // Keep a copy on this phone so the app can open with no signal. It is
      // the server's rows as they are now (waiting changes are laid on top
      // when it is opened, not stored in it).
      const savedAt = new Date().toISOString();
      const store = storeRef.current;
      if (store) {
        const withoutJoins = (rows: unknown[] | null | undefined, joins: string[]) =>
          (rows ?? []).map((row) => {
            const copy = { ...(row as Record<string, unknown>) };
            for (const j of joins) delete copy[j];
            return copy;
          });
        const snapshot = {
          version: SNAPSHOT_VERSION,
          userId: uid,
          email: email ?? null,
          displayName: nameFromProfile,
          settings: (settingsRes.data as UserSettings) || defaultSettings(uid),
          savedAt,
          data: {
            people: [
              ...withoutJoins(peopleRes.data, ["area", "photos"]),
              ...(archivedRes.error ? [] : withoutJoins(archivedRes.data, [])),
            ],
            conversations: withoutJoins(convRes.data, ["person"]),
            scriptures: scripturesRes.data ?? [],
            returnVisits: withoutJoins(rvRes.data, ["person", "conversation"]),
            sessions: sessionsRes.data ?? [],
            reminders: remindersRes.data ?? [],
            bibleStudies: bibleTablesMissing ? [] : withoutJoins(studiesRes.data, ["person"]),
            studySessions: bibleTablesMissing ? [] : studySessionsRes.data ?? [],
            ministryEvents: bibleTablesMissing ? [] : withoutJoins(eventsRes.data, ["person"]),
            areas: areasList,
            personPhotos: photosList,
            studyNotes: studyNotesTableMissing ? [] : studyNotesRes.data ?? [],
            toolkitEntries:
              toolkitTableMissing || toolkitRes.error ? [] : toolkitRes.data ?? [],
            personMerges: [],
            personalReminders: personalRemindersRes.error
              ? []
              : personalRemindersRes.data ?? [],
          },
        } as unknown as Snapshot;
        void saveSnapshot(store, snapshot).catch(() => undefined);
      }
      setLastSyncedAt(savedAt);
      setOnline(true);
      setLoadState("ready");
    },
    []
  );

  const refresh = useCallback(async () => {
    if (demoMode || isDemoMode()) {
      applyDemo(loadDemoData());
      setSettings(defaultSettings("demo-user"));
      return;
    }
    if (!user || !isSupabaseConfigured()) return;
    // A failed re-fetch after a save that already succeeded must not be
    // reported as "could not save" — the user would retry and create a
    // duplicate. Log it; the next refresh catches the screen up.
    try {
      await refreshFromSupabase(user.id, user.email);
    } catch (err) {
      console.error("[MyWitness refresh after save]", err);
    }
  }, [applyDemo, demoMode, refreshFromSupabase, user]);

  /** Sends the changes waiting on this phone. Does nothing if there are none. */
  const syncOutbox = useCallback(async () => {
    const outbox = outboxRef.current;
    if (!outbox || outbox.pendingCount === 0) return null;
    const result = await outbox.flush(sendOutboxOp);
    if (result.stoppedBy === "network") setOnline(false);
    else if (result.sent > 0) setOnline(true);
    setNeedsSignIn(result.stoppedBy === "auth");
    if (result.sent > 0 && result.stoppedBy === null) {
      setLastSyncedAt(new Date().toISOString());
    }
    return result;
  }, []);

  /** Puts a saved copy on screen, with any waiting changes laid on top. */
  const hydrateFromSnapshot = useCallback(
    (snapshot: Snapshot) => {
      const ops = outboxRef.current?.all() ?? [];
      applyDemo({
        ...snapshot.data,
        sessions: applyOps(snapshot.data.sessions, ops, "ministry_sessions"),
        people: applyOps(snapshot.data.people, ops, "people"),
        areas: applyOps(snapshot.data.areas, ops, "areas"),
        conversations: applyOps(snapshot.data.conversations, ops, "conversations"),
        returnVisits: applyOps(snapshot.data.returnVisits, ops, "return_visits"),
        ministryEvents: applyOps(
          snapshot.data.ministryEvents,
          ops,
          "scheduled_ministry_events"
        ),
      });
      setSettings(snapshot.settings ?? defaultSettings(snapshot.userId));
      setDisplayName(snapshot.displayName);
      setLastSyncedAt(snapshot.savedAt);
    },
    [applyDemo]
  );

  /**
   * Opens what this phone has stored for the person: their waiting changes and
   * their saved copy of the records (shown straight away if there is one).
   */
  const openLocalData = useCallback(
    async (uid: string): Promise<Snapshot | null> => {
      const store = storeRef.current;
      if (!store) return null;
      const outbox = new Outbox(store, uid);
      await outbox.load();
      const show = () => {
        setPendingChanges(outbox.pendingCount);
        setFailedChanges(outbox.failed());
      };
      outbox.subscribe(show);
      outboxRef.current = outbox;
      show();
      // Someone else's old copy shouldn't linger (unless it has unsent work).
      void removeOtherUsersData(store, uid).catch(() => undefined);
      const snapshot = await loadSnapshot(store, uid);
      if (snapshot) hydrateFromSnapshot(snapshot);
      return snapshot;
    },
    [hydrateFromSnapshot]
  );

  /**
   * Brings in the latest from the server: sends waiting changes first, so the
   * server's answer already includes them, then reloads. If the server can't be
   * reached, whatever is on screen stays (a saved copy) and we say so.
   */
  const loadLatest = useCallback(
    async (uid: string, email: string | null | undefined, haveCopy: boolean) => {
      try {
        await syncOutbox();
        await withTimeout(refreshFromSupabase(uid, email), LOAD_TIMEOUT_MS);
      } catch (err) {
        if (isNetworkError(err)) setOnline(false);
        else console.error("[MyWitness load]", err);
        setLoadState(haveCopy ? "stale" : "error");
      }
    },
    [refreshFromSupabase, syncOutbox]
  );

  /** Tries to reach the server again (no signal earlier, or changes waiting). */
  const reconnect = useCallback(
    async (force = false) => {
      if (reconnectingRef.current || demoMode) return;
      const now = latest.current;
      if (!now.user) return;
      if (!force && now.loadState === "ready" && now.pending === 0 && now.online) return;
      reconnectingRef.current = true;
      try {
        const supabase = createClient();
        let authUser: User | null = null;
        let authError: unknown = null;
        try {
          const res = await withTimeout(supabase.auth.getUser(), AUTH_CHECK_TIMEOUT_MS);
          authUser = res.data.user;
          authError = res.error;
        } catch (err) {
          authError = err;
        }
        if (!authUser) {
          if (authError && isNetworkError(authError)) {
            setOnline(false);
            return;
          }
          // The server no longer accepts this sign-in. Keep everything that
          // is waiting; it is sent once the person signs in again.
          if (latest.current.pending > 0 || latest.current.loadState !== "ready") {
            setNeedsSignIn(true);
          } else {
            setUser(null);
          }
          return;
        }
        if (authUser.id !== now.user.id) {
          // A different person is signed in on this phone now.
          window.location.reload();
          return;
        }
        setUser(authUser);
        setOnline(true);
        setNeedsSignIn(false);
        if (latest.current.loadState === "ready") {
          await syncOutbox();
        } else {
          await loadLatest(authUser.id, authUser.email, latest.current.loadState === "stale");
        }
      } finally {
        reconnectingRef.current = false;
      }
    },
    [demoMode, loadLatest, syncOutbox]
  );

  const syncNow = useCallback(async () => {
    await reconnect(true);
  }, [reconnect]);

  const retryFailedChanges = useCallback(async () => {
    await outboxRef.current?.retryFailed();
    await syncOutbox();
  }, [syncOutbox]);

  const discardFailedChanges = useCallback(async () => {
    await outboxRef.current?.discardFailed();
    await refresh();
  }, [refresh]);

  useEffect(() => {
    let mounted = true;

    async function enterDemoMode() {
      if (!mounted) return;
      setDemoModeState(true);
      setUser({
        id: "demo-user",
        email: "demo@mywitness.app",
        aud: "authenticated",
        app_metadata: {},
        user_metadata: { display_name: "Doreen" },
        created_at: new Date().toISOString(),
      } as User);
      setDisplayName("Doreen");
      applyDemo(loadDemoData());
      setSettings(defaultSettings("demo-user"));
      setLoadState("ready");
      setLoading(false);
    }

    async function init() {
      if (!isSupabaseConfigured()) {
        // No real backend to check — demo mode (if set) is all we can offer.
        if (isDemoMode()) {
          await enterDemoMode();
        } else {
          setLoadState("ready");
          setLoading(false);
        }
        return;
      }

      const supabase = createClient();
      const store = await openStore();
      storeRef.current = store;

      // Who is signed in? Don't wait forever: on a weak signal this can hang.
      let authUser: User | null = null;
      let authError: { name?: string; message?: string } | null = null;
      try {
        const res = await withTimeout(supabase.auth.getUser(), AUTH_CHECK_TIMEOUT_MS);
        authUser = res.data.user;
        authError = res.error;
      } catch (err) {
        authError = err as { name?: string; message?: string };
      }
      if (!mounted) return;

      // A real signed-in session always takes precedence over a stale
      // "Try with demo data" flag left over from before this sign-in —
      // otherwise a user who demoed the app and then created/signed into a
      // real account would keep seeing fictional demo data indefinitely.
      if (authUser) {
        if (isDemoMode()) persistDemoMode(false);
        setDemoModeState(false);

        const savedName =
          typeof window !== "undefined"
            ? localStorage.getItem(DISPLAY_NAME_KEY) || ""
            : "";
        setUser(authUser);
        const safeSaved = sanitizeDisplayName(savedName, authUser.email);
        if (safeSaved) setDisplayName(safeSaved);

        // If this phone already holds a copy, show it at once while the
        // latest loads; otherwise wait for the first load.
        const snapshot = await openLocalData(authUser.id);
        if (!mounted) return;
        if (snapshot) setLoading(false);
        await loadLatest(authUser.id, authUser.email, snapshot !== null);
        if (!mounted) return;
        setLoading(false);

        const {
          data: { subscription },
        } = supabase.auth.onAuthStateChange(async (event, session) => {
          setUser(session?.user ?? null);
          if (
            session?.user &&
            (event === "SIGNED_IN" ||
              event === "TOKEN_REFRESHED" ||
              event === "INITIAL_SESSION")
          ) {
            try {
              await refreshFromSupabase(session.user.id, session.user.email);
            } catch (err) {
              console.error(err);
            }
          }
          if (event === "SIGNED_OUT") {
            setPeople([]);
            setConversations([]);
            setReturnVisits([]);
            setSessions([]);
            setReminders([]);
            setBibleStudies([]);
            setStudySessions([]);
            setMinistryEvents([]);
            setAreas([]);
            setPersonPhotos([]);
            setSettings(null);
            setDisplayName("");
            if (typeof window !== "undefined") {
              localStorage.removeItem(DISPLAY_NAME_KEY);
            }
          }
        });

        return () => subscription.unsubscribe();
      }

      // No real session. `getUser()` reports an expected
      // AuthSessionMissingError for every anonymous visit — that's normal,
      // not a bug, so only surface genuinely unexpected auth errors.
      if (
        authError &&
        authError.name !== "AuthSessionMissingError" &&
        !isNetworkError(authError)
      ) {
        console.error(authError);
      }

      if (isDemoMode()) {
        await enterDemoMode();
        return;
      }

      // The signal is gone (or too weak to tell). That is not the same as being
      // signed out: open the copy kept on this phone, if there is one, and keep
      // trying to reach the server in the background.
      if (authError && isNetworkError(authError)) {
        const last = await loadLastUser(store);
        const snapshot = last ? await openLocalData(last.userId) : null;
        if (!mounted) return;
        setOnline(false);
        if (last && snapshot) {
          setUser(offlineUser(last.userId, last.email));
          setLoadState("stale");
        } else {
          // Nothing saved on this phone yet: the very first open needs signal.
          setUser(null);
          setLoadState("ready");
        }
        setLoading(false);
        return;
      }

      setUser(null);
      setLoadState("ready");
      setLoading(false);
    }

    const cleanup = init();
    return () => {
      mounted = false;
      cleanup.then((unsub) => unsub?.());
    };
  }, [applyDemo, loadLatest, openLocalData, refreshFromSupabase]);

  // Keep trying to reach the server while the signal is gone or changes are
  // waiting: when the phone says it is back online, when the app is reopened,
  // and every half minute while the app is on screen.
  const signedInId = user?.id ?? null;
  useEffect(() => {
    if (demoMode || !signedInId) return;
    const tryNow = () => void reconnect();
    const goOffline = () => setOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") tryNow();
    };
    window.addEventListener("online", tryNow);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") tryNow();
    }, RETRY_EVERY_MS);
    return () => {
      window.removeEventListener("online", tryNow);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [demoMode, reconnect, signedInId]);

  const enableDemoMode = useCallback(() => {
    persistDemoMode(true);
    setDemoModeState(true);
    setUser({
      id: "demo-user",
      email: "demo@mywitness.app",
      aud: "authenticated",
      app_metadata: {},
      user_metadata: { display_name: "Doreen" },
      created_at: new Date().toISOString(),
    } as User);
    setDisplayName("Doreen");
    applyDemo(loadDemoData());
    setSettings(defaultSettings("demo-user"));
  }, [applyDemo]);

  const disableDemoMode = useCallback(() => {
    persistDemoMode(false);
    setDemoModeState(false);
    setUser(null);
    setDisplayName("");
    setPeople([]);
    setConversations([]);
    setReturnVisits([]);
    setSessions([]);
    setReminders([]);
    setBibleStudies([]);
    setStudySessions([]);
    setMinistryEvents([]);
    setAreas([]);
    setPersonPhotos([]);
  }, []);

  const resetDemo = useCallback(() => {
    applyDemo(resetDemoData());
  }, [applyDemo]);

  const updateDisplayName = useCallback(
    async (name: string) => {
      const trimmed = sanitizeDisplayName(name, user?.email);
      if (!name.trim()) {
        throw new Error("Please enter a display name.");
      }
      if (!trimmed) {
        throw new Error(
          "Please choose a name that is not your email address."
        );
      }
      setDisplayName(trimmed);
      if (typeof window !== "undefined") {
        localStorage.setItem(DISPLAY_NAME_KEY, trimmed);
      }

      if (demoMode) return;

      if (!user || !isSupabaseConfigured()) return;

      const supabase = createClient();
      await supabase.auth.updateUser({
        data: { display_name: trimmed },
      });
      const { error } = await supabase.from("profiles").upsert({
        id: user.id,
        display_name: trimmed,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
    },
    [demoMode, user]
  );

  const updateEmail = useCallback(
    async (email: string) => {
      const trimmed = email.trim();
      if (!trimmed) throw new Error("Please enter an email address.");
      if (demoMode) {
        throw new Error("Email cannot be changed in demo mode.");
      }
      if (!user || !isSupabaseConfigured()) {
        throw new Error("Please sign in again.");
      }
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ email: trimmed });
      if (error) throw error;
    },
    [demoMode, user]
  );

  const updatePassword = useCallback(
    async (password: string) => {
      if (!password || password.length < 6) {
        throw new Error("Password must be at least 6 characters.");
      }
      if (demoMode) {
        throw new Error("Password cannot be changed in demo mode.");
      }
      if (!user || !isSupabaseConfigured()) {
        throw new Error("Please sign in again.");
      }
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    },
    [demoMode, user]
  );

  /**
   * Adds a new manual ministry-time entry (its own row) for a date. Does NOT
   * merge into an existing same-day row — each Start/End timer and each
   * manual save is its own session; Today/Activity/Calendar sum same-day
   * rows for a total rather than relying on one blended row per day. This
   * also removes the previous overwrite bug, where adding manual time on a
   * day that already had a timer session silently replaced its duration
   * instead of adding to it.
   */
  /** True when changes can be saved on this phone to be sent later (it can keep them across restarts). */
  const canQueueChanges = useCallback(
    () => Boolean(outboxRef.current && storeRef.current?.persistent),
    []
  );

  /**
   * Saves a time-entry change on this phone first, then sends it. With signal
   * it goes at once; without, it waits and is sent when signal returns. If the
   * server refuses it outright, the change is taken back and the reason shown.
   */
  /**
   * Saves changes that belong together on this phone first (so they survive the
   * app closing), shows them on screen, then sends them in order. If the server
   * refuses any of them outright, the whole group is taken back and the reason
   * is shown. With no signal they simply wait.
   */
  const queueChanges = useCallback(
    async (
      ops: OutboxOp[],
      showNow: () => void,
      toError: (reason: string) => Error = (reason) => new Error(reason),
      options: { refreshAfter?: boolean } = {}
    ) => {
      const outbox = outboxRef.current;
      if (!outbox) throw new Error("Could not save on this phone.");
      await outbox.enqueueAll(ops);
      showNow();
      const result = await syncOutbox();
      const ids = new Set(ops.map((o) => o.id));
      const refused = outbox.failed().find((f) => ids.has(f.id));
      if (refused) {
        for (const o of ops) await outbox.discardOp(o.id);
        await refresh();
        throw toError(refused.error ?? "That could not be saved.");
      }
      if (result && result.sent > 0 && options.refreshAfter !== false) await refresh();
    },
    [refresh, syncOutbox]
  );

  const queueSessionChange = useCallback(
    (op: OutboxOp) =>
      queueChanges([op], () =>
        setSessions((prev) => applyOps(prev, [op], "ministry_sessions"))
      ),
    [queueChanges]
  );

  const saveDailyMinistryTime = useCallback(
    async (input: {
      date?: string;
      hours: number;
      minutes: number;
      notes?: string;
    }) => {
      if (!demoMode && !user) {
        throw new Error("Please sign in to save ministry time.");
      }

      const date = input.date || todayISO();
      const now = new Date().toISOString();
      const duration = Math.max(0, input.hours * 60 + input.minutes);
      if (duration <= 0) {
        throw new Error("Enter at least a few minutes of ministry time.");
      }

      // Anchor times so duration is End − Start (schema requires start_time).
      const startIso = new Date(`${date}T09:00:00`).toISOString();
      const endIso = addMinutes(parseISO(startIso), duration).toISOString();
      const notes = input.notes?.trim() || null;

      if (demoMode) {
        const data = loadDemoData();
        const row: MinistrySession = {
          id: crypto.randomUUID(),
          user_id: "demo-user",
          start_time: startIso,
          end_time: endIso,
          duration_minutes: duration,
          session_date: date,
          ministry_type: null,
          companion: null,
          area: null,
          personal_reflection: notes,
          source: "manual",
          is_demo: true,
          created_at: now,
          updated_at: now,
        };
        data.sessions = [row, ...data.sessions];
        saveDemoData(data);
        applyDemo(data);
        return row;
      }

      if (canQueueChanges()) {
        const row: MinistrySession = {
          id: crypto.randomUUID(),
          user_id: user!.id,
          start_time: startIso,
          end_time: endIso,
          duration_minutes: duration,
          session_date: date,
          ministry_type: null,
          companion: null,
          area: null,
          personal_reflection: notes,
          source: "manual",
          is_demo: false,
          created_at: now,
          updated_at: now,
        };
        await queueSessionChange(
          createOp({
            table: "ministry_sessions",
            kind: "insert",
            rowId: row.id,
            payload: {
              id: row.id,
              user_id: row.user_id,
              start_time: startIso,
              end_time: endIso,
              duration_minutes: duration,
              session_date: date,
              personal_reflection: notes,
              source: "manual",
            },
            row: row as unknown as Record<string, unknown>,
          })
        );
        return row;
      }

      const supabase = createClient();
      const { data, error } = await supabase
        .from("ministry_sessions")
        .insert({
          user_id: user!.id,
          start_time: startIso,
          end_time: endIso,
          duration_minutes: duration,
          session_date: date,
          personal_reflection: notes,
          source: "manual",
        })
        .select()
        .single();
      if (error) throw error;
      await refresh();
      return data as MinistrySession;
    },
    [applyDemo, canQueueChanges, demoMode, queueSessionChange, refresh, user]
  );

  const deleteMinistrySession = useCallback(
    async (id: string) => {
      if (demoMode) {
        const data = loadDemoData();
        data.sessions = data.sessions.filter((s) => s.id !== id);
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      if (canQueueChanges()) {
        await queueSessionChange(
          createOp({ table: "ministry_sessions", kind: "delete", rowId: id })
        );
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from("ministry_sessions")
        .delete()
        .eq("id", id);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, canQueueChanges, demoMode, queueSessionChange, refresh]
  );

  const updateSession = useCallback(
    async (id: string, patch: Partial<MinistrySession>) => {
      const now = new Date().toISOString();

      const applyDuration = (
        current: Pick<MinistrySession, "start_time" | "end_time"> | null,
        nextPatch: Partial<MinistrySession>
      ): Partial<MinistrySession> => {
        const start = nextPatch.start_time ?? current?.start_time;
        const end =
          nextPatch.end_time !== undefined
            ? nextPatch.end_time
            : current?.end_time ?? null;
        const out: Partial<MinistrySession> = { ...nextPatch, updated_at: now };
        if (start) {
          out.session_date = format(parseISO(start), "yyyy-MM-dd");
        }
        // An explicit duration (e.g. a timer's user-edited final duration,
        // which may be less than raw wall-clock time because of a pause)
        // always wins over the auto-computed one.
        if (nextPatch.duration_minutes === undefined) {
          if (start && end) {
            out.duration_minutes = minutesBetween(start, end);
          } else if (nextPatch.end_time === null) {
            out.duration_minutes = null;
          }
        }
        return out;
      };

      if (demoMode) {
        const data = loadDemoData();
        data.sessions = data.sessions.map((s) => {
          if (s.id !== id) return s;
          return { ...s, ...applyDuration(s, patch) };
        });
        saveDemoData(data);
        applyDemo(data);
        return;
      }

      const supabase = createClient();
      const current = sessions.find((s) => s.id === id) || null;
      // Prefer patch times so callers can update right after creating a session
      // before React state has refreshed.
      const payload = applyDuration(current, patch);
      if (!payload.start_time && !current?.start_time) {
        throw new Error("Ministry session not found.");
      }
      if (canQueueChanges()) {
        await queueSessionChange(
          createOp({
            table: "ministry_sessions",
            kind: "update",
            rowId: id,
            payload: payload as Record<string, unknown>,
          })
        );
        return;
      }
      const { error } = await supabase
        .from("ministry_sessions")
        .update(payload)
        .eq("id", id);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, canQueueChanges, demoMode, queueSessionChange, refresh, sessions]
  );

  const activeMinistrySession = useMemo(
    () => sessions.find((s) => s.end_time == null) || null,
    [sessions]
  );

  const startMinistryTimer = useCallback(async () => {
    if (activeMinistrySession) {
      throw new Error("A ministry timer is already running.");
    }
    const now = new Date().toISOString();
    if (demoMode) {
      const data = loadDemoData();
      const row: MinistrySession = {
        id: crypto.randomUUID(),
        user_id: "demo-user",
        start_time: now,
        end_time: null,
        duration_minutes: null,
        session_date: todayISO(),
        ministry_type: null,
        companion: null,
        area: null,
        personal_reflection: null,
        source: "timer",
        is_demo: true,
        created_at: now,
        updated_at: now,
      };
      data.sessions = [row, ...data.sessions];
      saveDemoData(data);
      applyDemo(data);
      return row;
    }
    if (!user) throw new Error("Please sign in to start a timer.");
    if (canQueueChanges()) {
      const row: MinistrySession = {
        id: crypto.randomUUID(),
        user_id: user.id,
        start_time: now,
        end_time: null,
        duration_minutes: null,
        session_date: todayISO(),
        ministry_type: null,
        companion: null,
        area: null,
        personal_reflection: null,
        source: "timer",
        is_demo: false,
        created_at: now,
        updated_at: now,
      };
      await queueSessionChange(
        createOp({
          table: "ministry_sessions",
          kind: "insert",
          rowId: row.id,
          payload: {
            id: row.id,
            user_id: user.id,
            start_time: now,
            end_time: null,
            duration_minutes: null,
            session_date: row.session_date,
            source: "timer",
          },
          row: row as unknown as Record<string, unknown>,
        })
      );
      return row;
    }
    const supabase = createClient();
    const { data, error } = await supabase
      .from("ministry_sessions")
      .insert({
        user_id: user.id,
        start_time: now,
        end_time: null,
        duration_minutes: null,
        session_date: todayISO(),
        source: "timer",
      })
      .select()
      .single();
    if (error) throw error;
    await refresh();
    return data as MinistrySession;
  }, [
    activeMinistrySession,
    applyDemo,
    canQueueChanges,
    demoMode,
    queueSessionChange,
    refresh,
    user,
  ]);

  /**
   * Ends the active timer by updating its own row only — it no longer
   * searches for and merges into a different same-day session. Each timer
   * run and each manual entry stays its own row; totals are summed at
   * display time (see lib/ministry-time.ts), which is what actually
   * prevents double-counting without risking the previous bug where ending
   * a timer (or saving manual time) could silently overwrite a different
   * session's duration.
   */
  const endMinistryTimer = useCallback(
    async (input: { durationMinutesOverride?: number; notes?: string }) => {
      if (!activeMinistrySession) {
        throw new Error("No ministry timer is running.");
      }
      const now = new Date().toISOString();
      const rawMinutes = minutesBetween(activeMinistrySession.start_time, now);
      const timerDuration = Math.max(
        0,
        input.durationMinutesOverride ?? rawMinutes
      );

      if (demoMode) {
        const data = loadDemoData();
        data.sessions = data.sessions.map((s) =>
          s.id === activeMinistrySession.id
            ? {
                ...s,
                end_time: now,
                duration_minutes: timerDuration,
                personal_reflection: input.notes || s.personal_reflection,
                updated_at: now,
              }
            : s
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }

      if (canQueueChanges()) {
        await queueSessionChange(
          createOp({
            table: "ministry_sessions",
            kind: "update",
            rowId: activeMinistrySession.id,
            payload: {
              end_time: now,
              duration_minutes: timerDuration,
              personal_reflection:
                input.notes || activeMinistrySession.personal_reflection,
              updated_at: now,
            },
          })
        );
        return;
      }

      const supabase = createClient();
      const { error: updateError } = await supabase
        .from("ministry_sessions")
        .update({
          end_time: now,
          duration_minutes: timerDuration,
          personal_reflection:
            input.notes || activeMinistrySession.personal_reflection,
          updated_at: now,
        })
        .eq("id", activeMinistrySession.id);
      if (updateError) throw updateError;
      await refresh();
    },
    [activeMinistrySession, applyDemo, canQueueChanges, demoMode, queueSessionChange, refresh]
  );

  const discardMinistryTimer = useCallback(async () => {
    if (!activeMinistrySession) return;
    const id = activeMinistrySession.id;
    if (demoMode) {
      const data = loadDemoData();
      data.sessions = data.sessions.filter((s) => s.id !== id);
      saveDemoData(data);
      applyDemo(data);
      return;
    }
    if (canQueueChanges()) {
      await queueSessionChange(
        createOp({ table: "ministry_sessions", kind: "delete", rowId: id })
      );
      return;
    }
    const supabase = createClient();
    const { error } = await supabase
      .from("ministry_sessions")
      .delete()
      .eq("id", id);
    if (error) throw error;
    await refresh();
  }, [
    activeMinistrySession,
    applyDemo,
    canQueueChanges,
    demoMode,
    queueSessionChange,
    refresh,
  ]);

  const savePerson = useCallback(
    async (
      person: Partial<Person> & { name: string },
      opts?: { clientId?: string; confirmedDistinct?: boolean }
    ) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        const already =
          !person.id && opts?.clientId
            ? data.people.find((p) => p.id === opts.clientId)
            : undefined;
        if (already) return already;
        if (person.id) {
          data.people = data.people.map((p) =>
            p.id === person.id ? { ...p, ...person, updated_at: now } : p
          );
          // Keep denormalized conversation interest in sync with person (source of truth).
          if (person.interest_level != null) {
            data.conversations = data.conversations.map((c) =>
              c.person_id === person.id
                ? { ...c, interest_level: person.interest_level! }
                : c
            );
          }
          saveDemoData(data);
          applyDemo(data);
          return data.people.find((p) => p.id === person.id)!;
        }
        const created: Person = {
          id: opts?.clientId || crypto.randomUUID(),
          user_id: "demo-user",
          name: person.name,
          general_location: person.general_location ?? null,
          location_lat: person.location_lat ?? null,
          location_lng: person.location_lng ?? null,
          area_id: person.area_id ?? null,
          ministry_days: person.ministry_days ?? [],
          phone_number: person.phone_number ?? null,
          preferred_contact_time: person.preferred_contact_time ?? null,
          first_met_date: person.first_met_date ?? todayISO(),
          interest_level: person.interest_level ?? "unknown",
          current_discussion_theme: person.current_discussion_theme ?? null,
          key_questions: person.key_questions ?? null,
          private_notes: person.private_notes ?? null,
          is_demo: true,
          archived_at: null,
          distinct_confirmed: Boolean(opts?.confirmedDistinct),
          created_at: now,
          updated_at: now,
        };
        data.people = [created, ...data.people];
        saveDemoData(data);
        applyDemo(data);
        return created;
      }

      if (canQueueChanges()) {
        if (!user) throw new Error("Please sign in to save a person.");
        const nowIso = new Date().toISOString();
        // The same message the screen already knows how to offer a choice for.
        const errorFor = (reason: string) =>
          reason === DUPLICATE_PERSON_MESSAGE
            ? new Error(`POSSIBLE_DUPLICATE_PERSON: ${reason}`)
            : new Error(reason);

        if (person.id) {
          const personId = person.id;
          const changes = buildPersonUpdate(person, nowIso);
          let shown: Person | undefined;
          await queueChanges(
            [createOp({ table: "people", kind: "update", rowId: personId, payload: changes })],
            () => {
              setPeople((prev) =>
                prev.map((p) => {
                  if (p.id !== personId) return p;
                  shown = withDetails(
                    { ...p, ...(changes as Partial<Person>) },
                    areasRef.current,
                    personPhotos
                  );
                  return shown;
                })
              );
              // Their conversations carry a copy of the interest level.
              if (typeof changes.interest_level === "string") {
                const level = changes.interest_level as Person["interest_level"];
                setConversations((prev) =>
                  prev.map((c) =>
                    c.person_id === personId ? { ...c, interest_level: level as never } : c
                  )
                );
              }
            },
            errorFor
          );
          return shown ?? (people.find((p) => p.id === personId) as Person);
        }

        const { payload, row } = buildPersonInsert(person, {
          id: opts?.clientId ?? crypto.randomUUID(),
          userId: user.id,
          now: nowIso,
          today: todayISO(),
          confirmedDistinct: opts?.confirmedDistinct,
        });
        const shownRow = withDetails(row, areasRef.current, personPhotos);
        await queueChanges(
          [
            createOp({
              table: "people",
              kind: "insert",
              rowId: row.id,
              payload,
              row: row as unknown as Record<string, unknown>,
            }),
          ],
          () =>
            setPeople((prev) =>
              prev.some((p) => p.id === row.id) ? prev : [shownRow, ...prev]
            ),
          errorFor
        );
        return shownRow;
      }

      const supabase = createClient();
      if (person.id) {
        const { data, error } = await supabase
          .from("people")
          .update(person)
          .eq("id", person.id)
          .select()
          .single();
        if (error) throw error;
        const updated = data as Person;
        setPeople((prev) =>
          prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p))
        );
        // Mirror person interest onto conversations so list UIs stay consistent.
        if (updated.interest_level != null) {
          await supabase
            .from("conversations")
            .update({ interest_level: updated.interest_level })
            .eq("person_id", updated.id);
          setConversations((prev) =>
            prev.map((c) =>
              c.person_id === updated.id
                ? { ...c, interest_level: updated.interest_level }
                : c
            )
          );
        }
        await refresh();
        return updated;
      }
      const { data, error } = await supabase
        .from("people")
        .insert({
          ...(opts?.clientId ? { id: opts.clientId } : {}),
          user_id: user!.id,
          name: person.name,
          general_location: person.general_location ?? null,
          location_lat: person.location_lat ?? null,
          location_lng: person.location_lng ?? null,
          area_id: person.area_id ?? null,
          // Only sent when chosen, so adding a person still works on a
          // database that has not had migration 019 yet.
          ...(person.ministry_days?.length ? { ministry_days: person.ministry_days } : {}),
          phone_number: person.phone_number ?? null,
          preferred_contact_time: person.preferred_contact_time ?? null,
          first_met_date: person.first_met_date ?? todayISO(),
          interest_level: person.interest_level || "unknown",
          current_discussion_theme: person.current_discussion_theme ?? null,
          key_questions: person.key_questions ?? null,
          private_notes: person.private_notes ?? null,
          // The user said "this is a different person" for a name that exists.
          ...(opts?.confirmedDistinct ? { distinct_confirmed: true } : {}),
        })
        .select()
        .single();
      if (error) {
        // The database refuses an unconfirmed same-name contact (migration 015).
        if (error.message?.includes("possible_duplicate_person")) {
          throw new Error(
            "POSSIBLE_DUPLICATE_PERSON: You already have someone with this name."
          );
        }
        // Same user action seen twice (retry / double tap): the person from
        // the first attempt is the one — return it rather than failing.
        if (error.code === "23505" && opts?.clientId) {
          const { data: existing } = await supabase
            .from("people")
            .select("*")
            .eq("id", opts.clientId)
            .maybeSingle();
          if (existing) return existing as Person;
        }
        throw error;
      }
      const createdPerson = data as Person;
      // Show it immediately, so a slow or failed refresh can't make a saved
      // person look missing (and tempt a second save).
      setPeople((prev) =>
        prev.some((p) => p.id === createdPerson.id) ? prev : [createdPerson, ...prev]
      );
      await refresh();
      return createdPerson;
    },
    [
      applyDemo,
      canQueueChanges,
      demoMode,
      people,
      personPhotos,
      queueChanges,
      refresh,
      user,
    ]
  );

  const archivePerson = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        data.people = data.people.map((p) =>
          p.id === id ? { ...p, archived_at: now, updated_at: now } : p
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from("people")
        .update({ archived_at: now })
        .eq("id", id);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  // Sorting people into days is a run of quick taps, so the screen updates at
  // once and the latest choice is sent one request at a time per person: quick
  // taps can't arrive out of order and leave an older choice saved.
  const daysSaves = useRef(
    new Map<string, { sending: boolean; next: MinistryDay[] | null }>()
  );
  const setMinistryDays = useCallback(
    async (personId: string, days: MinistryDay[]) => {
      setPeople((prev) =>
        prev.map((p) => (p.id === personId ? { ...p, ministry_days: days } : p))
      );
      if (demoMode) {
        const data = loadDemoData();
        data.people = data.people.map((p) =>
          p.id === personId
            ? { ...p, ministry_days: days, updated_at: new Date().toISOString() }
            : p
        );
        saveDemoData(data);
        return;
      }
      if (canQueueChanges()) {
        // Already shown above; saved on the phone, then sent in order.
        await queueChanges(
          [
            createOp({
              table: "people",
              kind: "update",
              rowId: personId,
              payload: { ministry_days: days },
            }),
          ],
          () => undefined,
          undefined,
          { refreshAfter: false }
        );
        return;
      }
      const slot = daysSaves.current.get(personId) ?? { sending: false, next: null };
      daysSaves.current.set(personId, slot);
      slot.next = days;
      if (slot.sending) return;
      slot.sending = true;
      const supabase = createClient();
      try {
        while (slot.next) {
          const send = slot.next;
          slot.next = null;
          const { error } = await supabase
            .from("people")
            .update({ ministry_days: send })
            .eq("id", personId);
          if (error) throw error;
        }
      } catch (err) {
        slot.next = null;
        await refresh(); // show what is really saved
        throw err;
      } finally {
        slot.sending = false;
      }
    },
    [canQueueChanges, demoMode, queueChanges, refresh]
  );

  const addPersonalReminder = useCallback(
    async (
      input: {
        text: string;
        due_at: string;
        person_id?: string | null;
        repeat?: ReminderRepeat;
      },
      opts?: { clientId?: string }
    ) => {
      const text = input.text.trim();
      if (!text) throw new Error("Write what you want to be reminded about.");
      if (Number.isNaN(Date.parse(input.due_at))) {
        throw new Error("Choose a date and time.");
      }
      const row = {
        person_id: input.person_id || null,
        text,
        due_at: new Date(input.due_at).toISOString(),
        repeat: input.repeat ?? "none",
      };
      const duplicate = new Error(
        "DUPLICATE_REMINDER: You already have this reminder for that time."
      );
      const now = new Date().toISOString();

      if (demoMode) {
        const data = loadDemoData();
        const list = data.personalReminders || [];
        const repeat = opts?.clientId
          ? list.find((r) => r.id === opts.clientId)
          : undefined;
        if (repeat) return repeat;
        if (
          list.some(
            (r) =>
              isOpen(r) &&
              (r.person_id ?? "") === (row.person_id ?? "") &&
              r.text.trim().toLowerCase() === text.toLowerCase() &&
              Date.parse(r.due_at) === Date.parse(row.due_at)
          )
        ) {
          throw duplicate;
        }
        const created: PersonalReminder = {
          id: opts?.clientId || crypto.randomUUID(),
          user_id: "demo-user",
          ...row,
          notified_at: null,
          done_at: null,
          dismissed_at: null,
          last_done_at: null,
          created_at: now,
          updated_at: now,
        };
        data.personalReminders = [created, ...list];
        saveDemoData(data);
        applyDemo(data);
        return created;
      }

      const supabase = createClient();
      const { data, error } = await supabase
        .from("personal_reminders")
        .insert({
          ...(opts?.clientId ? { id: opts.clientId } : {}),
          ...row,
          user_id: user!.id,
        })
        .select()
        .single();
      let created: PersonalReminder;
      if (error) {
        if (error.code !== "23505") throw error;
        // The same save seen twice returns that reminder; an identical one
        // that already exists is reported as such.
        const { data: existing } = opts?.clientId
          ? await supabase
              .from("personal_reminders")
              .select("*")
              .eq("id", opts.clientId)
              .maybeSingle()
          : { data: null };
        if (!existing) throw duplicate;
        created = existing as PersonalReminder;
      } else {
        created = data as PersonalReminder;
      }
      setPersonalReminders((prev) =>
        prev.some((r) => r.id === created.id) ? prev : [created, ...prev]
      );
      return created;
    },
    [applyDemo, demoMode, user]
  );

  const updatePersonalReminder = useCallback(
    async (id: string, patch: Partial<PersonalReminder>) => {
      const before = personalReminders.find((r) => r.id === id);
      // Moving it to a new time re-arms its notification (the database does
      // the same; this keeps what is on screen in step).
      const local: Partial<PersonalReminder> = {
        ...patch,
        ...(patch.due_at && patch.due_at !== before?.due_at ? { notified_at: null } : {}),
      };
      const apply = (r: PersonalReminder) => ({ ...r, ...local });
      // Show it straight away; put it back if the save fails.
      setPersonalReminders((prev) => prev.map((r) => (r.id === id ? apply(r) : r)));
      try {
        if (demoMode) {
          const data = loadDemoData();
          data.personalReminders = (data.personalReminders || []).map((r) =>
            r.id === id ? { ...apply(r), updated_at: new Date().toISOString() } : r
          );
          saveDemoData(data);
          return;
        }
        const { error } = await createClient()
          .from("personal_reminders")
          .update(patch)
          .eq("id", id);
        if (error) {
          if (error.code === "23505") {
            throw new Error(
              "DUPLICATE_REMINDER: You already have this reminder for that time."
            );
          }
          throw error;
        }
      } catch (err) {
        if (before) {
          setPersonalReminders((prev) => prev.map((r) => (r.id === id ? before : r)));
        }
        throw err;
      }
    },
    [demoMode, personalReminders]
  );

  const finishPersonalReminder = useCallback(
    async (id: string) => {
      const r = personalReminders.find((x) => x.id === id);
      if (!r) return {};
      const undo: Partial<PersonalReminder> = {
        done_at: r.done_at,
        due_at: r.due_at,
        last_done_at: r.last_done_at,
      };
      await updatePersonalReminder(id, completionPatch(r));
      return undo;
    },
    [personalReminders, updatePersonalReminder]
  );

  const restorePerson = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        data.people = data.people.map((p) =>
          p.id === id ? { ...p, archived_at: null, updated_at: now } : p
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const { error } = await createClient()
        .from("people")
        .update({ archived_at: null })
        .eq("id", id);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const deletePersonPermanently = useCallback(
    async (id: string) => {
      if (demoMode) {
        const data = loadDemoData();
        removePersonFromDemoData(data, id);
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      // Changes waiting to be sent could still mention this person.
      if ((outboxRef.current?.all().length ?? 0) > 0) {
        throw new Error(
          "You have changes waiting to be sent. Wait until they have been sent (when you have signal), then delete."
        );
      }
      const supabase = createClient();
      const { data, error } = await supabase.rpc("delete_person_permanently", {
        p_person: id,
      });
      if (error) {
        if (isNetworkError(error)) {
          throw new Error("Deleting someone needs internet. Please try again when you have signal.");
        }
        throw error;
      }
      // The records are gone; now delete their photo and audio files too.
      const files = (data ?? {}) as { photo_paths?: string[]; audio_paths?: string[] };
      for (const [bucket, paths] of [
        ["person-photos", files.photo_paths],
        ["conversation-audio", files.audio_paths],
      ] as const) {
        if (!paths?.length) continue;
        const { error: removeError } = await supabase.storage.from(bucket).remove(paths);
        if (removeError) console.warn(`Could not remove ${bucket} files:`, removeError.message);
      }
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const markStudyCovering = useCallback(
    async (studyId: string, covering: StudyCovering) => {
      if (demoMode) {
        const data = loadDemoData();
        data.bibleStudies = data.bibleStudies.map((s) =>
          s.id === studyId ? { ...s, covering } : s
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const { error } = await createClient()
        .from("bible_studies")
        .update({ covering })
        .eq("id", studyId);
      // Without migration 022 the phone's own note still works.
      if (error) console.warn("Could not record the covering on the study:", error.message);
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const removeCoveredStudy = useCallback(
    async (studyId: string, removePerson: boolean) => {
      const study = bibleStudies.find((s) => s.id === studyId);
      if (!study) return;
      const audio = studySessions
        .filter((s) => s.bible_study_id === studyId && s.audio_path)
        .map((s) => s.audio_path as string);

      if (demoMode) {
        const data = loadDemoData();
        if (removePerson) {
          removePersonFromDemoData(data, study.person_id);
        } else {
          data.bibleStudies = data.bibleStudies.filter((s) => s.id !== studyId);
          data.studySessions = data.studySessions.filter((s) => s.bible_study_id !== studyId);
          data.ministryEvents = data.ministryEvents.filter((e) => e.bible_study_id !== studyId);
        }
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      if ((outboxRef.current?.all().length ?? 0) > 0) {
        throw new Error(
          "You have changes waiting to be sent. Wait until they have been sent (when you have signal), then try again."
        );
      }
      const supabase = createClient();
      try {
        if (removePerson) {
          // Deleting for good is only allowed for an archived person.
          await archivePerson(study.person_id);
          await deletePersonPermanently(study.person_id);
        } else {
          // Sessions and the calendar entry go with the study.
          const { error } = await supabase.from("bible_studies").delete().eq("id", studyId);
          if (error) throw error;
          await refresh();
        }
      } catch (e) {
        if (isNetworkError(e)) {
          throw new Error("Handing back needs internet. Please try again when you have signal.");
        }
        throw e;
      }
      if (audio.length) {
        const { error } = await supabase.storage.from("conversation-audio").remove(audio);
        if (error) console.warn("Could not remove study voice files:", error.message);
      }
    },
    [
      applyDemo,
      archivePerson,
      bibleStudies,
      deletePersonPermanently,
      demoMode,
      refresh,
      studySessions,
    ]
  );

  const mergePeople = useCallback(
    async (keepId: string, mergeId: string) => {
      if (demoMode) {
        const data = loadDemoData();
        const logId = mergePeopleInData(data, keepId, mergeId);
        saveDemoData(data);
        applyDemo(data);
        return logId;
      }
      // One all-or-nothing step in the database (migration 015).
      const { data, error } = await createClient().rpc("merge_people", {
        p_keep: keepId,
        p_merge: mergeId,
      });
      if (error) throw error;
      await refresh();
      return data as string;
    },
    [applyDemo, demoMode, refresh]
  );

  const undoMerge = useCallback(
    async (logId: string) => {
      if (demoMode) {
        const data = loadDemoData();
        unmergePeopleInData(data, logId);
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const { error } = await createClient().rpc("unmerge_people", {
        p_log: logId,
      });
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const findOrCreateArea = useCallback(
    async (rawName: string): Promise<string | null> => {
      const name = rawName.trim();
      if (!name) return null;
      // Case/whitespace-insensitive match so "kiwatule" and "Kiwatule " resolve
      // to the same area rather than creating a near-duplicate.
      const existing = areas.find(
        (a) => a.name.trim().toLowerCase() === name.toLowerCase()
      );
      if (existing) return existing.id;

      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        const created: Area = {
          id: crypto.randomUUID(),
          user_id: "demo-user",
          name,
          landmark_notes: null,
          map_link: null,
          location_lat: null,
          location_lng: null,
          created_at: now,
          updated_at: now,
        };
        data.areas = [...(data.areas || []), created];
        saveDemoData(data);
        applyDemo(data);
        return created.id;
      }

      if (!user) throw new Error("Please sign in to create an area.");
      if (canQueueChanges()) {
        const row: Area = {
          id: crypto.randomUUID(),
          user_id: user.id,
          name,
          landmark_notes: null,
          map_link: null,
          location_lat: null,
          location_lng: null,
          created_at: now,
          updated_at: now,
        };
        await queueChanges(
          [
            createOp({
              table: "areas",
              kind: "insert",
              rowId: row.id,
              payload: { id: row.id, user_id: user.id, name },
              row: row as unknown as Record<string, unknown>,
            }),
          ],
          () => {
            areasRef.current = [...areasRef.current, row];
            setAreas((prev) =>
              [...prev, row].sort((a, b) => a.name.localeCompare(b.name))
            );
          }
        );
        return row.id;
      }
      const supabase = createClient();
      const { data, error } = await supabase
        .from("areas")
        .insert({ user_id: user.id, name })
        .select()
        .single();
      if (error) throw error;
      await refresh();
      return (data as Area).id;
    },
    [applyDemo, areas, canQueueChanges, demoMode, queueChanges, refresh, user]
  );

  const saveArea = useCallback(
    async (id: string, patch: Partial<Area>) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        data.areas = (data.areas || []).map((a) =>
          a.id === id ? { ...a, ...patch, updated_at: now } : a
        );
        saveDemoData(data);
        applyDemo(data);
        return data.areas.find((a) => a.id === id)!;
      }
      const supabase = createClient();
      const { data, error } = await supabase
        .from("areas")
        .update(patch)
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      await refresh();
      return data as Area;
    },
    [applyDemo, demoMode, refresh]
  );

  const saveStudyNote = useCallback(
    async (form: StudyNoteFormData, existingId?: string) => {
      const now = new Date().toISOString();
      const payload = {
        note_type: form.note_type,
        title: form.title.trim(),
        session_label: emptyToNull(form.session_label.trim()),
        note_date: form.note_date || todayISO(),
        scripture_refs: emptyToNull(form.scripture_refs.trim()),
        references_text: emptyToNull(form.references_text.trim()),
        body: emptyToNull(form.body.trim()),
        is_comment: form.is_comment,
      };

      if (demoMode) {
        const data = loadDemoData();
        if (existingId) {
          data.studyNotes = (data.studyNotes || []).map((n) =>
            n.id === existingId ? { ...n, ...payload, updated_at: now } : n
          );
          saveDemoData(data);
          applyDemo(data);
          return data.studyNotes.find((n) => n.id === existingId)!;
        }
        const created: StudyNote = {
          id: crypto.randomUUID(),
          user_id: "demo-user",
          archived_at: null,
          created_at: now,
          updated_at: now,
          ...payload,
        };
        data.studyNotes = [created, ...(data.studyNotes || [])];
        saveDemoData(data);
        applyDemo(data);
        return created;
      }

      const supabase = createClient();
      if (existingId) {
        const { data, error } = await supabase
          .from("study_notes")
          .update(payload)
          .eq("id", existingId)
          .select()
          .single();
        if (error) throw error;
        await refresh();
        return data as StudyNote;
      }
      const { data, error } = await supabase
        .from("study_notes")
        .insert({ ...payload, user_id: user!.id })
        .select()
        .single();
      if (error) throw error;
      await refresh();
      return data as StudyNote;
    },
    [applyDemo, demoMode, refresh, user]
  );

  const archiveStudyNote = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        data.studyNotes = (data.studyNotes || []).map((n) =>
          n.id === id ? { ...n, archived_at: now, updated_at: now } : n
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from("study_notes")
        .update({ archived_at: now })
        .eq("id", id);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const saveToolkitEntry = useCallback(
    async (
      form: ToolkitFormData,
      existingId?: string,
      opts?: { clientId?: string }
    ) => {
      const payload = toolkitPayload(form);
      if (!payload.title) throw new Error("Enter a title.");
      const now = new Date().toISOString();

      if (demoMode) {
        const data = loadDemoData();
        const list = data.toolkitEntries || [];
        if (existingId) {
          data.toolkitEntries = list.map((e) =>
            e.id === existingId ? { ...e, ...payload, updated_at: now } : e
          );
          saveDemoData(data);
          applyDemo(data);
          return data.toolkitEntries.find((e) => e.id === existingId)!;
        }
        const repeat = opts?.clientId
          ? list.find((e) => e.id === opts.clientId)
          : undefined;
        if (repeat) return repeat;
        const created: ToolkitEntry = {
          id: opts?.clientId || crypto.randomUUID(),
          user_id: "demo-user",
          last_used_at: null,
          created_at: now,
          updated_at: now,
          ...payload,
        };
        data.toolkitEntries = [created, ...list];
        saveDemoData(data);
        applyDemo(data);
        return created;
      }

      const supabase = createClient();
      if (existingId) {
        const { data, error } = await supabase
          .from("toolkit_entries")
          .update(payload)
          .eq("id", existingId)
          .select()
          .single();
        if (error) throw error;
        const updated = data as ToolkitEntry;
        setToolkitEntries((prev) =>
          prev.map((e) => (e.id === updated.id ? updated : e))
        );
        return updated;
      }
      const { data, error } = await supabase
        .from("toolkit_entries")
        .insert({
          ...(opts?.clientId ? { id: opts.clientId } : {}),
          ...payload,
          user_id: user!.id,
        })
        .select()
        .single();
      let created: ToolkitEntry;
      if (error) {
        // The same save seen twice (a double tap, a retry): that entry exists.
        if (error.code !== "23505" || !opts?.clientId) throw error;
        const { data: existing } = await supabase
          .from("toolkit_entries")
          .select("*")
          .eq("id", opts.clientId)
          .maybeSingle();
        if (!existing) throw error;
        created = existing as ToolkitEntry;
      } else {
        created = data as ToolkitEntry;
      }
      setToolkitEntries((prev) =>
        prev.some((e) => e.id === created.id) ? prev : [created, ...prev]
      );
      return created;
    },
    [applyDemo, demoMode, user]
  );

  const patchToolkitEntry = useCallback(
    async (id: string, patch: Partial<ToolkitEntry>) => {
      if (demoMode) {
        const data = loadDemoData();
        data.toolkitEntries = (data.toolkitEntries || []).map((e) =>
          e.id === id ? { ...e, ...patch } : e
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const { error } = await createClient()
        .from("toolkit_entries")
        .update(patch)
        .eq("id", id);
      if (error) throw error;
    },
    [applyDemo, demoMode]
  );

  const toggleToolkitFavorite = useCallback(
    async (id: string) => {
      const entry = toolkitEntries.find((e) => e.id === id);
      if (!entry) return;
      const next = !entry.is_favorite;
      // Show the star straight away; put it back if the save fails.
      setToolkitEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, is_favorite: next } : e))
      );
      try {
        await patchToolkitEntry(id, { is_favorite: next });
      } catch (err) {
        setToolkitEntries((prev) =>
          prev.map((e) =>
            e.id === id ? { ...e, is_favorite: entry.is_favorite } : e
          )
        );
        throw err;
      }
    },
    [patchToolkitEntry, toolkitEntries]
  );

  const markToolkitEntryUsed = useCallback(
    async (id: string) => {
      const entry = toolkitEntries.find((e) => e.id === id);
      if (!entry) return;
      // Opening an entry twice in a row is one use, not two writes.
      if (
        entry.last_used_at &&
        Date.now() - Date.parse(entry.last_used_at) < 60_000
      ) {
        return;
      }
      const stamp = new Date().toISOString();
      setToolkitEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, last_used_at: stamp } : e))
      );
      try {
        await patchToolkitEntry(id, { last_used_at: stamp });
      } catch (err) {
        // "Recently used" is a convenience — never get in the way of reading.
        console.warn("Could not record toolkit use:", err);
      }
    },
    [patchToolkitEntry, toolkitEntries]
  );

  const deleteToolkitEntry = useCallback(
    async (id: string) => {
      if (demoMode) {
        const data = loadDemoData();
        data.toolkitEntries = (data.toolkitEntries || []).filter(
          (e) => e.id !== id
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const { error } = await createClient()
        .from("toolkit_entries")
        .delete()
        .eq("id", id);
      if (error) throw error;
      setToolkitEntries((prev) => prev.filter((e) => e.id !== id));
    },
    [applyDemo, demoMode]
  );

  const addPersonPhoto = useCallback(
    async (personId: string, photoPath: string, caption?: string | null) => {
      const now = new Date().toISOString();
      const nextOrder =
        Math.max(
          -1,
          ...personPhotos
            .filter((p) => p.person_id === personId)
            .map((p) => p.sort_order)
        ) + 1;
      if (demoMode) {
        const data = loadDemoData();
        const created: PersonPhoto = {
          id: crypto.randomUUID(),
          user_id: "demo-user",
          person_id: personId,
          photo_path: photoPath,
          caption: caption || null,
          sort_order: nextOrder,
          created_at: now,
        };
        data.personPhotos = [...(data.personPhotos || []), created];
        saveDemoData(data);
        applyDemo(data);
        return created;
      }
      if (!user) throw new Error("Please sign in to add a photo.");
      const supabase = createClient();
      const { data, error } = await supabase
        .from("person_photos")
        .insert({
          user_id: user.id,
          person_id: personId,
          photo_path: photoPath,
          caption: caption || null,
          sort_order: nextOrder,
        })
        .select()
        .single();
      if (error) throw error;
      await refresh();
      return data as PersonPhoto;
    },
    [applyDemo, demoMode, personPhotos, refresh, user]
  );

  const updatePersonPhotoCaption = useCallback(
    async (photoId: string, caption: string | null) => {
      if (demoMode) {
        const data = loadDemoData();
        data.personPhotos = (data.personPhotos || []).map((p) =>
          p.id === photoId ? { ...p, caption } : p
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from("person_photos")
        .update({ caption })
        .eq("id", photoId);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const deletePersonPhoto = useCallback(
    async (photoId: string) => {
      const photo = personPhotos.find((p) => p.id === photoId);
      if (demoMode) {
        const data = loadDemoData();
        data.personPhotos = (data.personPhotos || []).filter(
          (p) => p.id !== photoId
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      if (photo && !photo.photo_path.startsWith("data:")) {
        await supabase.storage.from("person-photos").remove([photo.photo_path]);
      }
      const { error } = await supabase
        .from("person_photos")
        .delete()
        .eq("id", photoId);
      if (error) throw error;
      await refresh();
    },
    [applyDemo, demoMode, personPhotos, refresh]
  );

  const reorderPersonPhotos = useCallback(
    async (personId: string, orderedIds: string[]) => {
      if (demoMode) {
        const data = loadDemoData();
        data.personPhotos = (data.personPhotos || []).map((p) => {
          if (p.person_id !== personId) return p;
          const idx = orderedIds.indexOf(p.id);
          return idx === -1 ? p : { ...p, sort_order: idx };
        });
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      await Promise.all(
        orderedIds.map((id, idx) =>
          supabase.from("person_photos").update({ sort_order: idx }).eq("id", id)
        )
      );
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const findDuplicateEvent = useCallback(
    (candidate: {
      person_id: string;
      event_type: ScheduledMinistryEvent["event_type"];
      scheduled_date: string;
      scheduled_time?: string | null;
    }) => findDuplicateMinistryEvent(ministryEvents, candidate),
    [ministryEvents]
  );

  const createReturnVisit = useCallback(
    async (
      visit: Omit<
        ReturnVisit,
        "id" | "user_id" | "created_at" | "updated_at" | "is_demo"
      >,
      opts?: { allowDuplicate?: boolean; clientId?: string; person?: Person }
    ) => {
      if (demoMode && opts?.clientId) {
        const repeat = loadDemoData().returnVisits.find((r) => r.id === opts.clientId);
        if (repeat) return repeat;
      }
      if (!opts?.allowDuplicate) {
        const dup = findDuplicateMinistryEvent(ministryEvents, {
          person_id: visit.person_id,
          event_type: "return_visit",
          scheduled_date: visit.scheduled_date,
          scheduled_time: visit.scheduled_time,
        });
        if (dup) {
          throw new Error(
            "DUPLICATE_EVENT: A return visit is already scheduled for this person at the same date and time."
          );
        }
      }
      const now = new Date().toISOString();
      // Scheduling the next visit replaces an older one that was missed —
      // otherwise the person keeps showing the old overdue date. Future
      // visits are left alone (they may be intentional), and the replaced
      // visit stays in history as "rescheduled".
      const today = todayISO();
      const supersedeIds =
        visit.status === "planned" && visit.scheduled_date >= today
          ? returnVisitsToSupersede(returnVisits, visit.person_id, today).map(
              (rv) => rv.id
            )
          : [];
      if (demoMode) {
        const data = loadDemoData();
        const created: ReturnVisit = {
          ...visit,
          id: opts?.clientId || crypto.randomUUID(),
          user_id: "demo-user",
          is_demo: true,
          created_at: now,
          updated_at: now,
        };
        if (supersedeIds.length) {
          setReturnVisitStatusDemo(data, supersedeIds, "rescheduled");
        }
        data.returnVisits = [created, ...data.returnVisits];
        syncReturnVisitEventDemo(data, created);
        saveDemoData(data);
        applyDemo(data);
        return created;
      }
      if (canQueueChanges()) {
        const visitId = opts?.clientId ?? crypto.randomUUID();
        // The same save seen twice (a double tap): it is already on its way.
        const already = returnVisits.find((r) => r.id === visitId);
        if (already) return already;

        const built = buildVisitCreate(
          visit,
          { visitId, eventId: crypto.randomUUID(), userId: user!.id },
          now
        );
        const ops: OutboxOp[] = [
          createOp({
            table: "return_visits",
            kind: "insert",
            rowId: visitId,
            payload: built.visit.payload,
            row: built.visit.row as unknown as Record<string, unknown>,
          }),
          createOp({
            table: "scheduled_ministry_events",
            kind: "insert",
            rowId: built.event.row.id,
            payload: built.event.payload,
            row: built.event.row as unknown as Record<string, unknown>,
            dependsOn: visitId,
          }),
        ];
        // An older missed visit is replaced by this one, and so is its calendar entry.
        for (const oldId of supersedeIds) {
          const old = returnVisits.find((r) => r.id === oldId);
          if (!old) continue;
          const replaced = buildVisitUpdate(
            old,
            { status: "rescheduled" },
            ministryEvents.find((e) => e.return_visit_id === oldId),
            { newEventId: crypto.randomUUID(), userId: user!.id },
            now
          );
          ops.push(
            createOp({
              table: "return_visits",
              kind: "update",
              rowId: oldId,
              payload: replaced.visitPayload,
            }),
            eventOp(replaced.event, oldId)
          );
        }

        const known =
          opts?.person && !people.some((p) => p.id === opts.person!.id)
            ? [...people, opts.person]
            : people;
        const shown = withVisitDetails(built.visit.row, known, conversations);
        const replacedIds = new Set(supersedeIds);
        await queueChanges(
          ops,
          () => {
            setReturnVisits((prev) => [
              shown,
              ...prev.map((rv) =>
                replacedIds.has(rv.id) ? { ...rv, status: "rescheduled" as const } : rv
              ),
            ]);
            setMinistryEvents((prev) => [
              withEventPerson(built.event.row, known),
              ...prev.map((e) =>
                e.return_visit_id && replacedIds.has(e.return_visit_id)
                  ? { ...e, status: "rescheduled" as const }
                  : e
              ),
            ]);
            if (replacedIds.size) {
              setReminders((prev) =>
                prev.filter((r) => !r.return_visit_id || !replacedIds.has(r.return_visit_id))
              );
            }
          },
          (reason) =>
            reason === CLASH_MESSAGE
              ? new Error(
                  "DUPLICATE_EVENT: A return visit is already scheduled for this person at the same date and time."
                )
              : new Error(reason)
        );
        return shown;
      }

      const supabase = createClient();
      const { data, error } = await supabase
        .from("return_visits")
        .insert({
          ...(opts?.clientId ? { id: opts.clientId } : {}),
          ...visit,
          user_id: user!.id,
        })
        .select()
        .single();
      let created: ReturnVisit;
      let inserted = true;
      if (error) {
        // The same user action seen twice (retry / double tap), or the slot
        // is already taken: hand back the visit that exists instead of
        // creating a second identical one.
        if (error.code !== "23505") throw error;
        const byId = opts?.clientId
          ? (
              await supabase
                .from("return_visits")
                .select("*")
                .eq("id", opts.clientId)
                .maybeSingle()
            ).data
          : null;
        const { data: sameDay } = await supabase
          .from("return_visits")
          .select("*")
          .eq("person_id", visit.person_id)
          .eq("status", "planned")
          .eq("scheduled_date", visit.scheduled_date);
        const existing =
          (byId as ReturnVisit | null) ??
          findPlannedVisitInSlot(
            (sameDay ?? []) as ReturnVisit[],
            visit.person_id,
            visit.scheduled_date,
            visit.scheduled_time
          );
        if (!existing) throw error;
        created = existing;
        inserted = false;
      } else {
        created = data as ReturnVisit;
      }
      if (inserted) {
        await setReturnVisitStatusRemote(user!.id, supersedeIds, "rescheduled");
      }
      try {
        await upsertReturnVisitEventSupabase(user!.id, created);
      } catch (e) {
        console.warn("Calendar sync skipped (run migration 005?):", e);
      }
      setReturnVisits((prev) =>
        prev.some((r) => r.id === created.id) ? prev : [created, ...prev]
      );
      await refresh();
      return created;
    },
    [
      applyDemo,
      canQueueChanges,
      conversations,
      demoMode,
      ministryEvents,
      people,
      queueChanges,
      refresh,
      returnVisits,
      user,
    ]
  );

  const addConversationNote = useCallback(
    async (note: Conversation) => {
      if (demoMode) {
        const data = loadDemoData();
        if (!data.conversations.some((c) => c.id === note.id)) {
          data.conversations = [note, ...data.conversations];
        }
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      // The same save seen twice (a double tap): it is already on its way.
      if (conversations.some((c) => c.id === note.id)) return;
      // Only the table's own columns are sent.
      const { person: _person, scriptures: _scriptures, ...row } = note;
      void _person;
      void _scriptures;
      const { is_demo: _demo, created_at: _created, updated_at: _updated, ...payload } = row;
      void _demo;
      void _created;
      void _updated;
      if (canQueueChanges()) {
        await queueChanges(
          [
            createOp({
              table: "conversations",
              kind: "insert",
              rowId: note.id,
              payload: { ...payload, user_id: user!.id },
              row: row as unknown as Record<string, unknown>,
            }),
          ],
          () => setConversations((prev) => [note, ...prev])
        );
        return;
      }
      const { error } = await createClient()
        .from("conversations")
        .insert({ ...payload, user_id: user!.id });
      if (error && error.code !== "23505") throw error;
      await refresh();
    },
    [applyDemo, canQueueChanges, conversations, demoMode, queueChanges, refresh, user]
  );

  const updateReturnVisit = useCallback(
    async (id: string, patch: Partial<ReturnVisit>) => {
      if (demoMode) {
        const data = loadDemoData();
        data.returnVisits = data.returnVisits.map((rv) =>
          rv.id === id
            ? { ...rv, ...patch, updated_at: new Date().toISOString() }
            : rv
        );
        const updated = data.returnVisits.find((rv) => rv.id === id);
        if (updated) syncReturnVisitEventDemo(data, updated);
        if (patch.status && patch.status !== "planned") {
          data.reminders = data.reminders.map((r) =>
            r.return_visit_id === id && !r.dismissed_at
              ? { ...r, dismissed_at: new Date().toISOString() }
              : r
          );
        }
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      if (canQueueChanges()) {
        const existing = returnVisits.find((rv) => rv.id === id);
        if (!existing) throw new Error("This visit could not be found.");
        const update = buildVisitUpdate(
          existing,
          patch,
          ministryEvents.find((e) => e.return_visit_id === id),
          { newEventId: crypto.randomUUID(), userId: user!.id },
          new Date().toISOString()
        );
        const change = update.event;
        await queueChanges(
          [
            createOp({
              table: "return_visits",
              kind: "update",
              rowId: id,
              payload: update.visitPayload,
            }),
            eventOp(change, id),
          ],
          () => {
            setReturnVisits((prev) =>
              prev.map((rv) =>
                rv.id === id ? { ...rv, ...(update.visitPayload as Partial<ReturnVisit>) } : rv
              )
            );
            setMinistryEvents((prev) =>
              change.kind === "update"
                ? prev.map((e) =>
                    e.id === change.id
                      ? { ...e, ...(change.payload as Partial<ScheduledMinistryEvent>) }
                      : e
                  )
                : [withEventPerson(change.row, people), ...prev]
            );
            // No longer planned: any reminder about it is obsolete.
            if (patch.status && patch.status !== "planned") {
              setReminders((prev) => prev.filter((r) => r.return_visit_id !== id));
            }
          }
        );
        return;
      }
      const supabase = createClient();
      // Show it everywhere at once (Home, Calendar, People) rather than after
      // the next full reload; put it back if the save fails.
      const before = returnVisits.find((rv) => rv.id === id);
      setReturnVisits((prev) =>
        prev.map((rv) => (rv.id === id ? { ...rv, ...patch } : rv))
      );
      try {
        const { data, error } = await supabase
          .from("return_visits")
          .update(patch)
          .eq("id", id)
          .select()
          .single();
        if (error) throw error;
        try {
          await upsertReturnVisitEventSupabase(user!.id, data as ReturnVisit);
        } catch (e) {
          console.warn("Calendar sync skipped (run migration 005?):", e);
        }
        // No longer planned: any reminder about it is obsolete.
        if (patch.status && patch.status !== "planned") {
          await dismissRemindersForVisits([id]);
        }
      } catch (err) {
        if (before) {
          setReturnVisits((prev) => prev.map((rv) => (rv.id === id ? before : rv)));
        }
        throw err;
      }
      await refresh();
    },
    [
      applyDemo,
      canQueueChanges,
      demoMode,
      ministryEvents,
      people,
      queueChanges,
      refresh,
      returnVisits,
      user,
    ]
  );

  const saveBibleStudy = useCallback(
    async (
      form: BibleStudyFormData,
      existingId?: string,
      opts?: { allowDuplicate?: boolean; clientId?: string }
    ) => {
      if (!form.person_id) throw new Error("Select a person for this study.");
      if (!form.publication.trim()) {
        throw new Error("Enter the study publication or material.");
      }
      if (form.next_study_date && !opts?.allowDuplicate) {
        const dup = findDuplicateMinistryEvent(ministryEvents, {
          person_id: form.person_id,
          event_type: "bible_study",
          scheduled_date: form.next_study_date,
          scheduled_time: form.next_study_time,
        });
        if (dup && dup.bible_study_id !== existingId) {
          throw new Error(
            "DUPLICATE_EVENT: A Bible study is already scheduled for this person at the same date and time."
          );
        }
      }
      if (demoMode) {
        const study = saveBibleStudyDemo(form, existingId, opts?.clientId);
        const data = loadDemoData();
        if (!existingId) {
          // Becoming a Bible student means the person has been followed up:
          // visits that were due or overdue for them are resolved.
          const ids = returnVisitsToComplete(
            data.returnVisits,
            study.person_id,
            todayISO()
          ).map((rv) => rv.id);
          if (ids.length) setReturnVisitStatusDemo(data, ids, "completed");
          saveDemoData(data);
        }
        applyDemo(data);
        return study;
      }
      const study = await saveBibleStudyRemote(
        form,
        user!.id,
        existingId,
        opts?.clientId
      );
      if (!existingId) {
        try {
          await setReturnVisitStatusRemote(
            user!.id,
            returnVisitsToComplete(
              returnVisits,
              study.person_id,
              todayISO()
            ).map((rv) => rv.id),
            "completed"
          );
        } catch (e) {
          // The study is saved; the schedule view also treats the visit as
          // followed up, so this is a tidy-up, never a failure.
          console.warn("Could not resolve earlier visits:", e);
        }
      }
      await refresh();
      return study;
    },
    [applyDemo, demoMode, ministryEvents, refresh, returnVisits, user]
  );

  const saveStudySession = useCallback(
    async (form: BibleStudySessionFormData) => {
      if (demoMode) {
        const result = saveStudySessionDemo(form);
        const data = loadDemoData();
        const ids = returnVisitsToComplete(
          data.returnVisits,
          result.study.person_id,
          result.session.session_date
        ).map((rv) => rv.id);
        if (ids.length) {
          setReturnVisitStatusDemo(data, ids, "completed");
          saveDemoData(data);
        }
        applyDemo(data);
        return result;
      }
      const result = await saveStudySessionRemote(form, user!.id);
      try {
        await setReturnVisitStatusRemote(
          user!.id,
          returnVisitsToComplete(
            returnVisits,
            result.study.person_id,
            result.session.session_date
          ).map((rv) => rv.id),
          "completed"
        );
      } catch (e) {
        console.warn("Could not resolve earlier visits:", e);
      }
      await refresh();
      return result;
    },
    [applyDemo, demoMode, refresh, returnVisits, user]
  );

  const updateBibleStudyStatus = useCallback(
    async (id: string, status: BibleStudy["status"]) => {
      if (demoMode) {
        const data = loadDemoData();
        const study = data.bibleStudies.find((s) => s.id === id);
        if (!study) return;
        const updated = {
          ...study,
          status,
          updated_at: new Date().toISOString(),
        };
        data.bibleStudies = data.bibleStudies.map((s) =>
          s.id === id ? updated : s
        );
        const { syncBibleStudyEventDemo } = await import("@/lib/ministry-api");
        syncBibleStudyEventDemo(data, updated);
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      const { data, error } = await supabase
        .from("bible_studies")
        .update({ status })
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      const { upsertBibleStudyEventSupabase } = await import(
        "@/lib/ministry-api"
      );
      try {
        await upsertBibleStudyEventSupabase(user!.id, data as BibleStudy);
      } catch (e) {
        console.warn("Calendar sync skipped (run migration 005?):", e);
      }
      await refresh();
    },
    [applyDemo, demoMode, refresh, user]
  );

  const archiveBibleStudy = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        const study = data.bibleStudies.find((s) => s.id === id);
        if (!study) return;
        data.bibleStudies = data.bibleStudies.map((s) =>
          s.id === id ? { ...s, archived_at: now, updated_at: now } : s
        );
        data.ministryEvents = data.ministryEvents.map((e) =>
          e.bible_study_id === id && e.status === "planned"
            ? { ...e, status: "cancelled" as const, updated_at: now }
            : e
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from("bible_studies")
        .update({ archived_at: now })
        .eq("id", id);
      if (error) throw error;
      try {
        await supabase
          .from("scheduled_ministry_events")
          .update({ status: "cancelled" })
          .eq("bible_study_id", id)
          .eq("status", "planned");
      } catch (e) {
        console.warn("Calendar event cleanup skipped:", e);
      }
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const deleteReturnVisit = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        const visit = data.returnVisits.find((rv) => rv.id === id);
        if (!visit) return;
        data.returnVisits = data.returnVisits.map((rv) =>
          rv.id === id ? { ...rv, status: "cancelled" as const, updated_at: now } : rv
        );
        data.ministryEvents = data.ministryEvents.map((e) =>
          e.return_visit_id === id && e.status === "planned"
            ? { ...e, status: "cancelled" as const, updated_at: now }
            : e
        );
        data.reminders = data.reminders.map((r) =>
          r.return_visit_id === id && !r.dismissed_at
            ? { ...r, dismissed_at: now }
            : r
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      if (canQueueChanges()) {
        const existing = returnVisits.find((rv) => rv.id === id);
        if (!existing) return;
        const cancel = buildCancel(
          ministryEvents.find((e) => e.return_visit_id === id),
          now
        );
        const entry = cancel.event;
        await queueChanges(
          [
            createOp({
              table: "return_visits",
              kind: "update",
              rowId: id,
              payload: cancel.visitPayload,
            }),
            ...(entry
              ? [
                  createOp({
                    table: "scheduled_ministry_events",
                    kind: "update",
                    rowId: entry.id,
                    payload: entry.payload,
                    dependsOn: id,
                  }),
                ]
              : []),
          ],
          () => {
            setReturnVisits((prev) =>
              prev.map((rv) => (rv.id === id ? { ...rv, status: "cancelled" as const } : rv))
            );
            if (entry) {
              setMinistryEvents((prev) =>
                prev.map((e) =>
                  e.id === entry.id ? { ...e, status: "cancelled" as const } : e
                )
              );
            }
            setReminders((prev) => prev.filter((r) => r.return_visit_id !== id));
          }
        );
        return;
      }
      const supabase = createClient();
      const before = returnVisits.find((rv) => rv.id === id);
      setReturnVisits((prev) =>
        prev.map((rv) => (rv.id === id ? { ...rv, status: "cancelled" } : rv))
      );
      const { error } = await supabase
        .from("return_visits")
        .update({ status: "cancelled" })
        .eq("id", id);
      if (error) {
        if (before) {
          setReturnVisits((prev) => prev.map((rv) => (rv.id === id ? before : rv)));
        }
        throw error;
      }
      await dismissRemindersForVisits([id]);
      try {
        await supabase
          .from("scheduled_ministry_events")
          .update({ status: "cancelled" })
          .eq("return_visit_id", id)
          .eq("status", "planned");
      } catch (e) {
        console.warn("Calendar event cleanup skipped:", e);
      }
      await refresh();
    },
    [
      applyDemo,
      canQueueChanges,
      demoMode,
      ministryEvents,
      queueChanges,
      refresh,
      returnVisits,
    ]
  );

  const saveConversation = useCallback(
    async (form: ConversationFormData) => {
      let person: Person;
      if (form.person_id) {
        // Recording a conversation updates what it actually captured — an
        // empty field must not blank what the person's profile already holds.
        const personPatch: Partial<Person> & { id: string; name: string } = {
          id: form.person_id,
          name: form.person_name || "Unknown",
        };
        // Keys are left OUT (not set to undefined) when empty, so neither the
        // database update nor the demo store's object merge can blank them.
        if (form.general_location) personPatch.general_location = form.general_location;
        if (form.main_topic) personPatch.current_discussion_theme = form.main_topic;
        if (form.questions_asked) personPatch.key_questions = form.questions_asked;
        if (form.interest_level) {
          personPatch.interest_level = form.interest_level;
        }
        // Only touch the pin when this form actually captured one —
        // never overwrite an existing pin with a blank one.
        if (form.location_lat != null || form.location_lng != null) {
          personPatch.location_lat = form.location_lat;
          personPatch.location_lng = form.location_lng;
        }
        person = await savePerson(personPatch);
      } else {
        // Ids are unique per table, so this form's one id can also name the
        // new person: saving the same form again returns that person.
        person = await savePerson(
          {
            name: form.person_name || "Unknown",
            general_location: form.general_location || null,
            location_lat: form.location_lat,
            location_lng: form.location_lng,
            first_met_date: form.conversation_date || todayISO(),
            interest_level: form.interest_level || "unknown",
            current_discussion_theme: form.main_topic || null,
            key_questions: form.questions_asked || null,
            preferred_contact_time: form.promised_follow_up_time || null,
          },
          {
            clientId: form.client_id,
            confirmedDistinct: form.person_confirmed_distinct,
          }
        );
      }

      // Person profile is the single source of truth.
      const interestForConversation = person.interest_level;

      const now = new Date().toISOString();
      const scriptureList = parseScriptures(form.scriptures);

      if (demoMode) {
        const data = loadDemoData();
        const alreadySaved = form.client_id
          ? data.conversations.find((c) => c.id === form.client_id)
          : undefined;
        const built: Conversation = {
          id: form.client_id || crypto.randomUUID(),
          user_id: "demo-user",
          person_id: person.id,
          session_id: form.session_id || null,
          conversation_date: form.conversation_date || todayISO(),
          approximate_time: form.approximate_time || null,
          general_location: form.general_location || null,
          how_met: form.how_met || null,
          main_topic: form.main_topic || null,
          questions_asked: form.questions_asked || null,
          concerns_circumstances: form.concerns_circumstances || null,
          publications_shared: form.publications_shared || null,
          interest_level: interestForConversation,
          promised_follow_up_date: form.promised_follow_up_date || null,
          promised_follow_up_time: form.promised_follow_up_time || null,
          next_topic: form.next_topic || null,
          action_required: form.action_required || null,
          additional_notes: form.additional_notes || null,
          summary: form.summary || null,
          next_visit_preparation: form.next_visit_preparation || null,
          source: form.source,
          audio_path: form.audio_path || null,
          keep_audio: form.keep_audio,
          transcript: form.transcript || null,
          is_demo: true,
          created_at: now,
          updated_at: now,
        };
        const conversation = alreadySaved ?? built;
        if (!alreadySaved) {
          data.conversations = [conversation, ...data.conversations];
          for (const ref of scriptureList) {
            data.scriptures.push({
              id: crypto.randomUUID(),
              conversation_id: conversation.id,
              user_id: "demo-user",
              scripture_reference: ref,
              created_at: now,
            });
          }
        }

        // A visit already scheduled for that same person/date/time is the
        // one this form is planning — update it rather than duplicate it.
        const sameVisit =
          form.schedule_return_visit && form.promised_follow_up_date
            ? findPlannedVisitInSlot(
                data.returnVisits,
                person.id,
                form.promised_follow_up_date,
                form.promised_follow_up_time || null
              )
            : undefined;

        // Visiting someone resolves the return visits that were due or
        // overdue for them — before scheduling the next one.
        const resolveIds = returnVisitsToComplete(
          data.returnVisits,
          person.id,
          conversation.conversation_date,
          sameVisit ? [sameVisit.id] : []
        ).map((rv) => rv.id);
        if (resolveIds.length) {
          setReturnVisitStatusDemo(data, resolveIds, "completed");
        }

        let returnVisit: ReturnVisit | undefined;
        if (sameVisit) {
          returnVisit = {
            ...sameVisit,
            conversation_id: conversation.id,
            last_topic: form.main_topic || sameVisit.last_topic,
            question_to_answer: form.questions_asked || sameVisit.question_to_answer,
            next_planned_topic: form.next_topic || sameVisit.next_planned_topic,
            general_location: form.general_location || sameVisit.general_location,
            preparation_notes:
              form.next_visit_preparation || sameVisit.preparation_notes,
            updated_at: now,
          };
          data.returnVisits = data.returnVisits.map((rv) =>
            rv.id === sameVisit.id ? returnVisit! : rv
          );
          syncReturnVisitEventDemo(data, returnVisit);
        } else if (form.schedule_return_visit && form.promised_follow_up_date) {
          returnVisit = {
            id: crypto.randomUUID(),
            user_id: "demo-user",
            person_id: person.id,
            conversation_id: conversation.id,
            scheduled_date: form.promised_follow_up_date,
            scheduled_time: form.promised_follow_up_time || null,
            status: "planned",
            last_topic: form.main_topic || null,
            question_to_answer: form.questions_asked || null,
            next_planned_topic: form.next_topic || null,
            general_location: form.general_location || null,
            preparation_notes: form.next_visit_preparation || null,
            completed_at: null,
            is_demo: true,
            created_at: now,
            updated_at: now,
          };
          data.returnVisits = [returnVisit, ...data.returnVisits];
          syncReturnVisitEventDemo(data, returnVisit);
        }

        // Update person record in demo store
        data.people = data.people.map((p) =>
          p.id === person.id
            ? {
                ...p,
                name: person.name,
                general_location: person.general_location,
                interest_level: person.interest_level,
                current_discussion_theme: person.current_discussion_theme,
                key_questions: person.key_questions,
                preferred_contact_time: person.preferred_contact_time,
                updated_at: now,
              }
            : p
        );

        saveDemoData(data);
        applyDemo(data);
        return { person, conversation, returnVisit };
      }

      const supabase = createClient();
      const sessionId = emptyToNull(form.session_id);

      // Saving the same form again (a retry after a failure, or a double
      // tap) must update the one conversation, not insert a second.
      let conversation: Conversation | null = null;
      if (form.client_id) {
        const { data: found } = await supabase
          .from("conversations")
          .select("*")
          .eq("id", form.client_id)
          .maybeSingle();
        conversation = (found as Conversation | null) ?? null;
      }
      const alreadySaved = conversation !== null;
      if (!conversation) {
        const { data: inserted, error } = await supabase
        .from("conversations")
        .insert({
          ...(form.client_id ? { id: form.client_id } : {}),
          user_id: user!.id,
          person_id: person.id,
          session_id: sessionId,
          conversation_date: form.conversation_date || todayISO(),
          approximate_time: emptyToNull(form.approximate_time),
          general_location: emptyToNull(form.general_location),
          how_met: emptyToNull(form.how_met),
          main_topic: emptyToNull(form.main_topic),
          questions_asked: emptyToNull(form.questions_asked),
          concerns_circumstances: emptyToNull(form.concerns_circumstances),
          publications_shared: emptyToNull(form.publications_shared),
          interest_level: interestForConversation,
          promised_follow_up_date: emptyToNull(form.promised_follow_up_date),
          promised_follow_up_time: emptyToNull(form.promised_follow_up_time),
          next_topic: emptyToNull(form.next_topic),
          action_required: emptyToNull(form.action_required),
          additional_notes: emptyToNull(form.additional_notes),
          summary: emptyToNull(form.summary),
          next_visit_preparation: emptyToNull(form.next_visit_preparation),
          source: form.source,
          audio_path: emptyToNull(form.audio_path),
          keep_audio: form.keep_audio,
          transcript: emptyToNull(form.transcript),
        })
        .select()
        .single();
        if (error) throw error;
        conversation = inserted as Conversation;
      }

      if (scriptureList.length && !alreadySaved) {
        const { error: scriptureError } = await supabase
          .from("conversation_scriptures")
          .insert(
            scriptureList.map((ref) => ({
              conversation_id: conversation.id,
              user_id: user!.id,
              scripture_reference: ref,
            }))
          );
        if (scriptureError) throw scriptureError;
      }

      // A visit already scheduled for that same person/date/time is the one
      // this form is planning (scheduled earlier from the profile or
      // Calendar, or by a previous attempt of this same save) — update it
      // instead of failing after the conversation is already saved.
      let sameVisit: ReturnVisit | undefined;
      if (form.schedule_return_visit && form.promised_follow_up_date) {
        const { data: planned } = await supabase
          .from("return_visits")
          .select("*")
          .eq("person_id", person.id)
          .eq("status", "planned")
          .eq("scheduled_date", form.promised_follow_up_date);
        sameVisit = findPlannedVisitInSlot(
          (planned ?? []) as ReturnVisit[],
          person.id,
          form.promised_follow_up_date,
          emptyToNull(form.promised_follow_up_time)
        );
      }

      // Visiting someone resolves the return visits that were due or overdue
      // for them — before scheduling the next one.
      await setReturnVisitStatusRemote(
        user!.id,
        returnVisitsToComplete(
          returnVisits,
          person.id,
          conversation.conversation_date,
          sameVisit ? [sameVisit.id] : []
        ).map((rv) => rv.id),
        "completed"
      );

      // The next visit's date AND topic come from this form, stored on the
      // scheduled visit itself — that record is what People, Calendar and
      // Home all read.
      let returnVisit: ReturnVisit | undefined;
      if (sameVisit) {
        const patch = {
          conversation_id: conversation.id,
          last_topic: emptyToNull(form.main_topic) ?? sameVisit.last_topic,
          question_to_answer:
            emptyToNull(form.questions_asked) ?? sameVisit.question_to_answer,
          next_planned_topic:
            emptyToNull(form.next_topic) ?? sameVisit.next_planned_topic,
          general_location:
            emptyToNull(form.general_location) ?? sameVisit.general_location,
          preparation_notes:
            emptyToNull(form.next_visit_preparation) ?? sameVisit.preparation_notes,
        };
        await updateReturnVisit(sameVisit.id, patch);
        returnVisit = { ...sameVisit, ...patch };
      } else if (form.schedule_return_visit && form.promised_follow_up_date) {
        returnVisit = await createReturnVisit(
          {
            person_id: person.id,
            conversation_id: conversation.id,
            scheduled_date: form.promised_follow_up_date,
            scheduled_time: emptyToNull(form.promised_follow_up_time),
            status: "planned",
            last_topic: emptyToNull(form.main_topic),
            question_to_answer: emptyToNull(form.questions_asked),
            next_planned_topic: emptyToNull(form.next_topic),
            general_location: emptyToNull(form.general_location),
            preparation_notes: emptyToNull(form.next_visit_preparation),
            completed_at: null,
          },
          // Same-slot duplicates were handled above; a different time on
          // the same day is a genuinely separate appointment.
          { allowDuplicate: true, clientId: form.client_id }
        );
      }

      // Delete audio unless kept
      if (form.audio_path && !form.keep_audio) {
        await supabase.storage.from("conversation-audio").remove([form.audio_path]);
        await supabase
          .from("conversations")
          .update({ audio_path: null })
          .eq("id", conversation.id);
      }

      await refresh();
      return {
        person,
        conversation: conversation as Conversation,
        returnVisit,
      };
    },
    [
      applyDemo,
      createReturnVisit,
      demoMode,
      refresh,
      returnVisits,
      savePerson,
      updateReturnVisit,
      user,
    ]
  );

  const dismissReminder = useCallback(
    async (id: string) => {
      const now = new Date().toISOString();
      if (demoMode) {
        const data = loadDemoData();
        data.reminders = data.reminders.map((r) =>
          r.id === id ? { ...r, dismissed_at: now } : r
        );
        saveDemoData(data);
        applyDemo(data);
        return;
      }
      const supabase = createClient();
      await supabase
        .from("reminders")
        .update({ dismissed_at: now })
        .eq("id", id);
      await refresh();
    },
    [applyDemo, demoMode, refresh]
  );

  const updateSettings = useCallback(
    async (patch: Partial<UserSettings>) => {
      if (demoMode) {
        setSettings((prev) =>
          prev ? { ...prev, ...patch, updated_at: new Date().toISOString() } : prev
        );
        return;
      }
      const supabase = createClient();
      const { data, error } = await supabase
        .from("user_settings")
        .update(patch)
        .eq("user_id", user!.id)
        .select()
        .single();
      if (error) throw error;
      setSettings(data as UserSettings);
    },
    [demoMode, user]
  );

  const signOut = useCallback(async () => {
    if (demoMode) {
      disableDemoMode();
      return;
    }
    const supabase = createClient();
    // Take this person's records off the phone, and the page copies kept for
    // opening with no signal. (The screen warns first if changes are unsent.)
    const uid = latest.current.user?.id;
    const store = storeRef.current;
    if (uid && store) await clearUserData(store, uid).catch(() => undefined);
    outboxRef.current = null;
    setPendingChanges(0);
    setFailedChanges([]);
    setLastSyncedAt(null);
    setNeedsSignIn(false);
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.controller?.postMessage({ type: "clear-private-caches" });
    }
    try {
      await supabase.auth.signOut();
    } catch {
      // No signal: the local sign-out below still ends this phone's session.
    }
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    setUser(null);
  }, [demoMode, disableDemoMode]);

  const today = todayISO();
  // An archived (or merged-away) contact's appointments must not linger on
  // Home or Calendar. They are only hidden: restore the contact and they return.
  const activities = useMemo(() => {
    const active = new Set(people.map((p) => p.id));
    const mine = <T extends { person_id: string | null }>(rows: T[]) =>
      rows.filter((r) => !r.person_id || active.has(r.person_id));
    return buildActivities({
      events: mine(ministryEvents),
      returnVisits: mine(returnVisits),
      bibleStudies: mine(bibleStudies),
      conversations,
      studySessions,
      today,
    });
  }, [
    people,
    ministryEvents,
    returnVisits,
    bibleStudies,
    conversations,
    studySessions,
    today,
  ]);

  const value: AppContextValue = {
    user,
    loading,
    demoMode,
    displayName,
    settings,
    people,
    conversations: conversations.map((c) => ({
      ...c,
      scriptures: (scripturesMap[c.id] || []).map((s) => ({
        id: s.id,
        conversation_id: c.id,
        user_id: user?.id || "demo-user",
        scripture_reference: s.scripture_reference,
        created_at: "",
      })),
    })),
    returnVisits,
    sessions,
    reminders,
    bibleStudies,
    studySessions,
    ministryEvents,
    activities,
    areas,
    personPhotos,
    studyNotes,
    toolkitEntries,
    activeMinistrySession,
    loadState,
    lastSyncedAt,
    online,
    pendingChanges,
    failedChanges,
    needsSignIn,
    syncNow,
    retryFailedChanges,
    discardFailedChanges,
    refresh,
    enableDemoMode,
    disableDemoMode,
    resetDemo,
    updateDisplayName,
    updateEmail,
    updatePassword,
    saveDailyMinistryTime,
    updateSession,
    deleteMinistrySession,
    startMinistryTimer,
    endMinistryTimer,
    discardMinistryTimer,
    findOrCreateArea,
    saveArea,
    saveStudyNote,
    archiveStudyNote,
    saveToolkitEntry,
    toggleToolkitFavorite,
    markToolkitEntryUsed,
    deleteToolkitEntry,
    archivedPeople,
    restorePerson,
    deletePersonPermanently,
    markStudyCovering,
    removeCoveredStudy,
    mergePeople,
    undoMerge,
    personalReminders,
    addPersonalReminder,
    updatePersonalReminder,
    finishPersonalReminder,
    addPersonPhoto,
    updatePersonPhotoCaption,
    deletePersonPhoto,
    reorderPersonPhotos,
    saveConversation,
    savePerson,
    archivePerson,
    setMinistryDays,
    updateReturnVisit,
    createReturnVisit,
    addConversationNote,
    saveBibleStudy,
    saveStudySession,
    updateBibleStudyStatus,
    archiveBibleStudy,
    deleteReturnVisit,
    findDuplicateEvent,
    dismissReminder,
    updateSettings,
    signOut,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
