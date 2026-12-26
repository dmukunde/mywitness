"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useRef } from "react";
import { ConversationForm } from "@/components/ConversationForm";
import { PageHeader } from "@/components/ui";
import { useApp } from "@/lib/app-context";
import {
  applyPersonDecision,
  useSamePersonPrompt,
} from "@/hooks/useSamePersonPrompt";
import { EMPTY_CONVERSATION_FORM, type ConversationFormData } from "@/lib/types";
import { todayISO } from "@/lib/utils";

function NewConversationInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { people, saveConversation } = useApp();
  const submissionId = useRef<string | null>(null);
  const { ask, dialog } = useSamePersonPrompt();
  const personId = searchParams.get("personId") || "";
  const person = people.find((p) => p.id === personId);

  const initial: Partial<ConversationFormData> = {
    ...EMPTY_CONVERSATION_FORM,
    person_id: personId,
    person_name: person?.name || "",
    conversation_date: todayISO(),
    general_location: person?.general_location || "",
    location_lat: person?.location_lat ?? null,
    location_lng: person?.location_lng ?? null,
    source: "manual",
    session_id: "",
  };

  const onSubmit = async (typed: ConversationFormData) => {
    let form = typed;
    // A new name: is this someone already in the list? Link to them rather
    // than creating a second contact.
    if (!form.person_id && form.person_name.trim()) {
      const next = applyPersonDecision(form, await ask(form.person_name));
      if (!next) return false;
      form = next;
    }
    // One id per form: saving again after a failure updates the same
    // conversation rather than inserting a duplicate.
    submissionId.current ??= crypto.randomUUID();
    await saveConversation({ ...form, client_id: submissionId.current });
    const visit = form.schedule_return_visit && form.promised_follow_up_date.trim();
    router.replace(visit ? "/today?saved=1&visit=1" : "/today?saved=1");
  };

  return (
    <div className="animate-fade-up">
      <PageHeader
        title="Write Notes"
        subtitle="Type conversation notes manually"
      />
      <ConversationForm
        initial={initial}
        people={people}
        onSubmit={onSubmit}
        onCancel={() => router.back()}
      />
      {dialog}
    </div>
  );
}

export default function NewConversationPage() {
  return (
    <Suspense fallback={<p className="text-sm text-stone-500">Loading…</p>}>
      <NewConversationInner />
    </Suspense>
  );
}
