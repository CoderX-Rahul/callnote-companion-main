BEGIN;

INSERT INTO public.call_reports (
  id, organization_id, mr_profile_id, updated_by, original_note, original_voice_transcript, status
) VALUES (
  '60000000-0000-4000-8000-000000000026',
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '1d528779-5df6-47e2-a12c-8799da249ff7',
  'Discussed fictional brand and confirmed PTR.',
  'Discussed fictional brand and PTR.',
  'draft'
);

DO $$
DECLARE
  report_id constant uuid := '60000000-0000-4000-8000-000000000026';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.call_reports WHERE id = report_id
    AND original_note = 'Discussed fictional brand and confirmed PTR.'
    AND original_voice_transcript = 'Discussed fictional brand and PTR.'
  ) THEN
    RAISE EXCEPTION 'Voice source and verified note must persist separately';
  END IF;

  IF has_column_privilege('anon', 'public.call_reports', 'original_voice_transcript', 'SELECT')
    OR has_column_privilege('authenticated', 'public.call_reports', 'original_voice_transcript', 'SELECT') THEN
    RAISE EXCEPTION 'A browser role can read the raw transcript directly';
  END IF;

  BEGIN
    UPDATE public.call_reports SET original_voice_transcript = NULL WHERE id = report_id;
    RAISE EXCEPTION 'Changed original voice transcript';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Original voice transcription is immutable' THEN RAISE; END IF;
  END;
END;
$$;

ROLLBACK;
