-- Remembering that a Bible study is being covered for someone else.
--
-- When someone adds a handed-over study to their own app, this records who it
-- is covered for and whether the student was added to their people only for
-- that. It is what lets "Hand back and remove from my app" work on any phone
-- they sign in on, and remove only what the handover put there.
--
-- A new column on an existing table: it keeps the table's row-level security
-- and grants, so nothing else is needed. Safe to re-run.

ALTER TABLE public.bible_studies
  ADD COLUMN IF NOT EXISTS covering JSONB;

COMMENT ON COLUMN public.bible_studies.covering IS
  'Set only on a study covered for someone else: owner_study_id, from, person, end, person_was_created.';
