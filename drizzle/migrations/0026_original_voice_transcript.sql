ALTER TABLE public.call_reports
  ADD COLUMN original_voice_transcript text,
  ADD CONSTRAINT call_reports_voice_transcript_length
    CHECK (char_length(original_voice_transcript) BETWEEN 1 AND 5000);

CREATE FUNCTION public.guard_original_voice_transcript() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.original_voice_transcript IS DISTINCT FROM OLD.original_voice_transcript THEN
    RAISE EXCEPTION 'Original voice transcription is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_original_voice_transcript
  BEFORE UPDATE OF original_voice_transcript ON public.call_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_original_voice_transcript();

REVOKE ALL ON FUNCTION public.guard_original_voice_transcript() FROM PUBLIC, anon, authenticated;
