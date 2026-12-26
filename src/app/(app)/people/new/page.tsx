"use client";

import { useState, useRef } from "react";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { useSamePersonPrompt } from "@/hooks/useSamePersonPrompt";
import { useRouter } from "next/navigation";
import { useApp } from "@/lib/app-context";
import {
  Button,
  Input,
  LocationField,
  PageHeader,
  Select,
  Textarea,
  TimeField,
  type LocationCoords,
} from "@/components/ui";
import { AreaField } from "@/components/AreaField";
import { MinistryDayPicker } from "@/components/MinistryDayPicker";
import { daysOf, type MinistryDay } from "@/lib/ministry-days";
import { INTEREST_LEVEL_ORDER } from "@/components/InterestBadge";
import { INTEREST_LABELS, type InterestLevel, type Person } from "@/lib/types";
import { buildMeetingNote, buildMeetingVisit } from "@/lib/offline/meeting";
import { todayISO } from "@/lib/utils";
import { formatDbError } from "@/lib/db-errors";

export default function NewPersonPage() {
  const { savePerson, areas, findOrCreateArea, addConversationNote, createReturnVisit, user } =
    useApp();
  const guard = useSingleFlight();
  const { ask, dialog } = useSamePersonPrompt();
  // One id per form: saving again (retry or double tap) returns this same
  // person instead of creating another.
  const personId = useRef<string | null>(null);
  const conversationId = useRef<string | null>(null);
  const visitId = useRef<string | null>(null);
  const router = useRouter();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [coords, setCoords] = useState<LocationCoords | null>(null);
  const [areaName, setAreaName] = useState("");
  const [days, setDays] = useState<MinistryDay[]>([]);
  const [phone, setPhone] = useState("");
  const [interest, setInterest] = useState<InterestLevel | "">("");
  const [notes, setNotes] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [nextTime, setNextTime] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What was talked about and when to meet next, saved against this person.
  const recordMeeting = async (person: Person) => {
    const meeting = { notes, nextDate, nextTime };
    conversationId.current ??= crypto.randomUUID();
    const note = buildMeetingNote(
      person,
      meeting,
      { conversationId: conversationId.current, userId: user?.id ?? "demo-user" },
      todayISO(),
      new Date().toISOString()
    );
    if (note) await addConversationNote(note);
    const visit = buildMeetingVisit(person, meeting, note);
    if (!visit) return;
    visitId.current ??= crypto.randomUUID();
    try {
      await createReturnVisit(visit, { clientId: visitId.current, person });
    } catch (e) {
      // Already scheduled for that date and time: nothing more to add.
      if (!(e instanceof Error && e.message.startsWith("DUPLICATE_EVENT:"))) throw e;
    }
  };

  const doSave = async () => {
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    // Before creating anyone: is this a person who is already in the list?
    const decision = await ask(name.trim());
    if (decision.kind === "cancel") return;
    setSaving(true);
    try {
      const areaId = await findOrCreateArea(areaName);
      if (decision.kind === "existing") {
        // Same person: go to their profile instead of making a second one,
        // adding only details they don't have yet (never overwriting any).
        const existing = decision.person;
        const fill: Partial<typeof existing> = {};
        if (!existing.phone_number && phone) fill.phone_number = phone;
        if (!existing.general_location && location) fill.general_location = location;
        // The typed place and the pin are separate: keep each if they have none.
        if (coords && existing.location_lat == null && existing.location_lng == null) {
          fill.location_lat = coords.lat;
          fill.location_lng = coords.lng;
        }
        if (!existing.area_id && areaId) fill.area_id = areaId;
        if (days.length && daysOf(existing).length === 0) fill.ministry_days = days;
        if (notes.trim()) fill.current_discussion_theme = notes.trim();
        if (Object.keys(fill).length) {
          await savePerson({ id: existing.id, name: existing.name, ...fill });
        }
        await recordMeeting({ ...existing, ...fill });
        router.replace(`/people/${existing.id}`);
        return;
      }
      personId.current ??= crypto.randomUUID();
      const person = await savePerson(
        {
        name: name.trim(),
        general_location: location || null,
        location_lat: coords?.lat ?? null,
        location_lng: coords?.lng ?? null,
        area_id: areaId,
        ministry_days: days,
        phone_number: phone || null,
        // Met today; the date and other details can be added later with Edit.
        first_met_date: todayISO(),
        interest_level: interest || "unknown",
        current_discussion_theme: notes.trim() || null,
        },
        {
          clientId: personId.current,
          confirmedDistinct: decision.kind === "different",
        }
      );
      await recordMeeting(person);
      router.replace(`/people/${person.id}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message.startsWith("POSSIBLE_DUPLICATE_PERSON")
          ? "You already have someone with this name. Check People first, or save again and choose \"different person\"."
          : formatDbError("save person", err, "Could not save person.")
      );
      setSaving(false);
    }
  };

  const handleSave = () => guard(doSave);

  return (
    <div className="animate-fade-up space-y-4">
      <PageHeader title="Add Person" subtitle="Create a private profile" />
      <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
      <LocationField
        value={location}
        onChange={setLocation}
        coords={coords}
        onCoordsChange={setCoords}
        placeholder="Near the pharmacy"
      />
      <AreaField value={areaName} onChange={setAreaName} areas={areas} />
      <MinistryDayPicker value={days} onChange={setDays} />
      <Input
        label="Phone number"
        type="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="0772 123456"
        hint="Used for the Call and WhatsApp buttons on this person's profile. It is not added to your phone's contacts."
      />
      <Textarea
        label="What you talked about, and any questions"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <Input
        label="Next visit (optional)"
        type="date"
        value={nextDate}
        onChange={(e) => setNextDate(e.target.value)}
      />
      {nextDate && <TimeField label="Time (optional)" value={nextTime} onChange={setNextTime} />}
      <Select
        label="Interest level"
        value={interest}
        onChange={(e) => setInterest(e.target.value as InterestLevel | "")}
      >
        <option value="">Not set</option>
        {INTEREST_LEVEL_ORDER.map((k) => (
          <option key={k} value={k}>
            {INTEREST_LABELS[k]}
          </option>
        ))}
      </Select>
      {error && (
        <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </p>
      )}
      <Button className="w-full" disabled={saving} onClick={handleSave}>
        {saving ? "Saving…" : "Save Person"}
      </Button>
      <Button variant="ghost" className="w-full" onClick={() => router.back()}>
        Cancel
      </Button>
      {dialog}
    </div>
  );
}
