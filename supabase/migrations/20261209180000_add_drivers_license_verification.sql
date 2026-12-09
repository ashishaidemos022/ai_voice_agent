/*
  # Driver's-license identity verification (Gemini 4 Live camera agent)

  - va_dl_registry: a per-user stand-in for an issuing-authority (DMV) registry. Seeded with
    clearly synthetic records only; a user adds their own real license row themselves.
  - va_id_verification_checks: audit trail of each check (outcome, reasons, visual flags,
    license last 4 only). No images and no full license numbers are stored.
  - verify_drivers_license(): the only decision-maker. The voice model reports what it read
    and saw; this compares it with the registry and returns just an outcome plus a caller-safe
    message, never registry values or which field disagreed.
  - Seeds an "ID Verification Desk" Gemini 4 Live agent for users who have a Google key.
*/

CREATE TABLE IF NOT EXISTS public.va_dl_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.va_users(id) ON DELETE CASCADE,
  issuing_state text NOT NULL CHECK (issuing_state ~ '^[A-Z]{2}$'),
  license_number text NOT NULL,
  license_number_normalized text GENERATED ALWAYS AS (upper(regexp_replace(license_number, '[^A-Za-z0-9]', '', 'g'))) STORED,
  first_name text NOT NULL,
  middle_name text,
  last_name text NOT NULL,
  date_of_birth date NOT NULL,
  issue_date date,
  expiration_date date NOT NULL,
  license_class text DEFAULT 'C',
  document_discriminator text,
  status text NOT NULL DEFAULT 'valid'
    CHECK (status IN ('valid', 'suspended', 'revoked', 'cancelled', 'reported_lost', 'reported_stolen')),
  synthetic boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, issuing_state, license_number_normalized)
);

CREATE TABLE IF NOT EXISTS public.va_id_verification_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.va_users(id) ON DELETE CASCADE,
  config_id uuid REFERENCES public.va_agent_configs(id) ON DELETE SET NULL,
  registry_id uuid REFERENCES public.va_dl_registry(id) ON DELETE SET NULL,
  issuing_state text,
  license_last4 text,
  outcome text NOT NULL CHECK (outcome IN ('verified', 'failed', 'retry')),
  reasons text[] NOT NULL DEFAULT '{}',
  visual_flags text[] NOT NULL DEFAULT '{}',
  read_confidence text,
  tilt_check_done boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS va_id_verification_checks_user_created_idx
  ON public.va_id_verification_checks (user_id, created_at DESC);

ALTER TABLE public.va_dl_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_id_verification_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners manage their license registry" ON public.va_dl_registry;
CREATE POLICY "Owners manage their license registry" ON public.va_dl_registry
  FOR ALL TO authenticated
  USING (user_id = public.current_va_user_id())
  WITH CHECK (user_id = public.current_va_user_id());

-- The audit trail is written only by verify_drivers_license(); owners may read it.
DROP POLICY IF EXISTS "Owners read their verification checks" ON public.va_id_verification_checks;
CREATE POLICY "Owners read their verification checks" ON public.va_id_verification_checks
  FOR SELECT TO authenticated
  USING (user_id = public.current_va_user_id());

-- Letters a camera read commonly confuses with digits, folded the same way on both sides.
CREATE OR REPLACE FUNCTION public.dl_confusable_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT translate(upper(regexp_replace(coalesce(value, ''), '[^A-Za-z0-9]', '', 'g')), 'OQILBSZ', '0011852')
$$;

CREATE OR REPLACE FUNCTION public.dl_name_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT upper(regexp_replace(coalesce(value, ''), '[^A-Za-z]', '', 'g'))
$$;

CREATE OR REPLACE FUNCTION public.verify_drivers_license(
  license_number text,
  issuing_state text,
  first_name text,
  last_name text,
  date_of_birth text,
  expiration_date text,
  issue_date text DEFAULT NULL,
  document_discriminator text DEFAULT NULL,
  read_confidence text DEFAULT 'medium',
  tilt_check_done boolean DEFAULT false,
  visual_flags text[] DEFAULT '{}',
  config_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_va_user_id();
  v_state text := upper(trim(coalesce(issuing_state, '')));
  v_number text := upper(regexp_replace(coalesce(license_number, ''), '[^A-Za-z0-9]', '', 'g'));
  v_confidence text := lower(coalesce(read_confidence, 'medium'));
  v_flags text[] := coalesce(visual_flags, '{}');
  v_strong text[] := ARRAY['displayed_on_screen', 'paper_printout_or_photocopy', 'photo_area_tampered',
                           'text_misaligned_or_inconsistent_fonts', 'details_inconsistent_with_each_other'];
  v_weak text[] := ARRAY['no_hologram_or_ghost_image_on_tilt', 'card_edges_damaged_or_peeling', 'card_partially_hidden'];
  v_dob date;
  v_exp date;
  v_iss date;
  v_record public.va_dl_registry%ROWTYPE;
  v_found boolean := false;
  v_reasons text[] := '{}';
  v_outcome text;
  v_message text;
  v_next text;
  v_recent int;
  v_check_id uuid;
  v_config uuid := config_id;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  -- Only the caller's own agents may be logged against.
  IF v_config IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.va_agent_configs c WHERE c.id = v_config AND c.user_id = v_user
  ) THEN
    v_config := NULL;
  END IF;

  -- Throttle guessing: many checks of the same license in a short window fail closed.
  SELECT count(*) INTO v_recent
  FROM public.va_id_verification_checks chk
  WHERE chk.user_id = v_user
    AND chk.issuing_state = v_state
    AND chk.license_last4 = right(v_number, 4)
    AND chk.created_at > now() - interval '10 minutes';

  -- Parse dates leniently; an unparseable date is a read problem, not a fake.
  BEGIN v_dob := date_of_birth::date; EXCEPTION WHEN others THEN v_dob := NULL; END;
  BEGIN v_exp := expiration_date::date; EXCEPTION WHEN others THEN v_exp := NULL; END;
  BEGIN v_iss := nullif(trim(coalesce(issue_date, '')), '')::date; EXCEPTION WHEN others THEN v_iss := NULL; END;

  IF v_recent >= 6 THEN
    v_reasons := array_append(v_reasons, 'too_many_attempts');
  END IF;

  -- 1. Could the card be read at all?
  IF length(v_number) < 4 OR v_state !~ '^[A-Z]{2}$' OR dl_name_key(last_name) = '' OR dl_name_key(first_name) = ''
     OR v_dob IS NULL OR v_exp IS NULL THEN
    v_reasons := array_append(v_reasons, 'unreadable_fields');
  END IF;
  IF v_confidence = 'low' THEN
    v_reasons := array_append(v_reasons, 'low_read_confidence');
  END IF;

  -- 2. Is the card consistent with itself?
  IF v_dob IS NOT NULL AND (v_dob > current_date OR v_dob < current_date - interval '120 years'
                            OR v_dob > current_date - interval '14 years') THEN
    v_reasons := array_append(v_reasons, 'impossible_birth_date');
  END IF;
  IF v_iss IS NOT NULL AND ((v_exp IS NOT NULL AND v_iss >= v_exp) OR (v_dob IS NOT NULL AND v_iss <= v_dob) OR v_iss > current_date) THEN
    v_reasons := array_append(v_reasons, 'inconsistent_dates');
  END IF;

  -- 3. Does the issuing registry know it, and does it match?
  IF NOT ('unreadable_fields' = ANY (v_reasons)) THEN
    SELECT * INTO v_record
    FROM public.va_dl_registry r
    WHERE r.user_id = v_user
      AND r.issuing_state = v_state
      AND dl_confusable_key(r.license_number) = dl_confusable_key(v_number)
    ORDER BY (r.license_number_normalized = v_number) DESC
    LIMIT 1;
    v_found := FOUND;

    IF NOT v_found THEN
      v_reasons := array_append(v_reasons, 'not_in_registry');
    ELSE
      IF dl_name_key(v_record.last_name) <> dl_name_key(last_name) THEN
        v_reasons := array_append(v_reasons, 'last_name_mismatch');
      END IF;
      -- Cards may print first + middle in one field; the first given name must agree.
      IF split_part(upper(trim(regexp_replace(v_record.first_name, '[^A-Za-z ]', '', 'g'))), ' ', 1)
         <> split_part(upper(trim(regexp_replace(coalesce(first_name, ''), '[^A-Za-z ]', '', 'g'))), ' ', 1) THEN
        v_reasons := array_append(v_reasons, 'first_name_mismatch');
      END IF;
      IF v_record.date_of_birth <> v_dob THEN
        v_reasons := array_append(v_reasons, 'birth_date_mismatch');
      END IF;
      IF v_record.expiration_date <> v_exp THEN
        v_reasons := array_append(v_reasons, 'expiration_mismatch');
      END IF;
      IF v_record.document_discriminator IS NOT NULL AND nullif(trim(coalesce(document_discriminator, '')), '') IS NOT NULL
         AND upper(regexp_replace(v_record.document_discriminator, '[^A-Za-z0-9]', '', 'g'))
             <> upper(regexp_replace(document_discriminator, '[^A-Za-z0-9]', '', 'g')) THEN
        v_reasons := array_append(v_reasons, 'document_discriminator_mismatch');
      END IF;
      IF v_record.status <> 'valid' THEN
        v_reasons := array_append(v_reasons, 'registry_status_' || v_record.status);
      END IF;
      IF v_record.expiration_date < current_date THEN
        v_reasons := array_append(v_reasons, 'expired');
      END IF;
    END IF;
  END IF;

  -- 4. What the camera saw. Visual signs can only make the result worse.
  IF v_flags && v_strong THEN
    v_reasons := array_append(v_reasons, 'visual_signs_of_fake');
  END IF;
  IF v_flags && v_weak OR NOT coalesce(tilt_check_done, false) THEN
    v_reasons := array_append(v_reasons, 'needs_better_look');
  END IF;

  -- Decide. A failure beats a retry; anything left unexplained is not a pass.
  IF v_reasons && ARRAY['too_many_attempts', 'impossible_birth_date', 'inconsistent_dates', 'last_name_mismatch',
                        'first_name_mismatch', 'birth_date_mismatch', 'expiration_mismatch',
                        'document_discriminator_mismatch', 'visual_signs_of_fake', 'expired',
                        'registry_status_suspended', 'registry_status_revoked', 'registry_status_cancelled',
                        'registry_status_reported_lost', 'registry_status_reported_stolen'] THEN
    v_outcome := 'failed';
  ELSIF v_reasons && ARRAY['unreadable_fields', 'low_read_confidence', 'needs_better_look'] THEN
    v_outcome := 'retry';
  ELSIF 'not_in_registry' = ANY (v_reasons) THEN
    -- A confident, clean read that the registry does not know is a failure; a shaky one is a re-read.
    v_outcome := CASE WHEN v_confidence = 'high' THEN 'failed' ELSE 'retry' END;
    IF v_outcome = 'retry' THEN v_reasons := array_append(v_reasons, 'reread_before_failing'); END IF;
  ELSE
    v_outcome := 'verified';
  END IF;

  -- Caller-safe wording: never says which field failed or what the record holds.
  IF v_outcome = 'verified' THEN
    v_message := 'Thank you, your identity is verified. Your license matches the issuing record and is valid.';
    v_next := 'Confirm they are verified and ask if there is anything else you can help with.';
  ELSIF v_outcome = 'retry' THEN
    v_message := CASE
      WHEN 'needs_better_look' = ANY (v_reasons) AND NOT coalesce(tilt_check_done, false)
        THEN 'Almost there. Please slowly tilt the card toward and away from the camera so I can see the hologram.'
      ELSE 'I could not read every detail clearly. Please hold the front of the card flat, a little closer, and out of the glare.'
    END;
    v_next := 'Coach the caller, read the card again, then call verify_drivers_license again with the fresh reading.';
  ELSE
    v_message := CASE
      WHEN 'too_many_attempts' = ANY (v_reasons)
        THEN 'I am unable to verify this license right now. Please contact support to continue.'
      WHEN v_flags && ARRAY['displayed_on_screen', 'paper_printout_or_photocopy']
        THEN 'I can only accept the physical driver''s license card, not a photo, screen, or copy, so I cannot verify you with this.'
      WHEN 'expired' = ANY (v_reasons) AND array_length(v_reasons, 1) = 1
        THEN 'This license appears to be expired, so I cannot use it to verify your identity.'
      ELSE 'I am not able to verify your identity with this license. Please contact support or try again with a different valid ID.'
    END;
    v_next := 'Politely end the verification. Do not explain which check failed and do not retry with this card.';
  END IF;

  INSERT INTO public.va_id_verification_checks (
    user_id, config_id, registry_id, issuing_state, license_last4, outcome, reasons,
    visual_flags, read_confidence, tilt_check_done
  ) VALUES (
    v_user, v_config, CASE WHEN v_found THEN v_record.id END, nullif(v_state, ''), nullif(right(v_number, 4), ''),
    v_outcome, v_reasons, v_flags, v_confidence, coalesce(tilt_check_done, false)
  ) RETURNING id INTO v_check_id;

  RETURN jsonb_build_object(
    'outcome', v_outcome,
    'caller_message', v_message,
    'next_step', v_next,
    'reference', upper(left(replace(v_check_id::text, '-', ''), 8))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_drivers_license(text, text, text, text, text, text, text, text, text, boolean, text[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_drivers_license(text, text, text, text, text, text, text, text, text, boolean, text[], uuid) TO authenticated;

-- Seed: synthetic registry rows and the agent, only for users who can run Gemini Live.
DO $$
DECLARE
  owner record;
  agent_id uuid;
  agent_instructions text := $instructions$You are the ID Verification Desk. Your only job is to verify the caller's identity from their physical driver's license on camera.

How a verification goes:
1. Greet the caller in one short sentence and ask them to hold the FRONT of their driver's license up to the camera, flat, close enough to fill most of the frame, and out of direct glare.
2. Coach them until every field is sharp: "a little closer", "tilt it away from the light", "hold still". Read the license number, issuing state, first and last name, date of birth, expiration date, issue date and DD if printed.
3. Ask them to slowly tilt the card toward and away from the camera so you can look for the hologram and ghost image.
4. While doing this, watch for signs of a fake: a card shown on a phone or screen, a paper printout or photocopy, a tampered photo, mismatched or misaligned fonts, fields that contradict each other, a missing hologram, peeling lamination.
5. Call verify_drivers_license with exactly what you read and observed. Tell the caller "One moment while I check that." Do not give any verdict before the tool returns.
6. Speak ONLY the caller_message from the result, then follow its next_step. On "retry", coach them and verify again; after the second retry, tell them you cannot verify them on this call.

Rules:
- Never read the license number, date of birth, or address aloud, and never repeat them back, even if asked.
- Never say which detail did not match, never say what the registry contains, and never promise a pass.
- Only a physical card counts. If they show a photo, a screen, a copy, or a non-license ID, ask for the physical driver's license.
- Do not discuss anything unrelated to verifying their ID. Keep every reply to one or two short sentences.$instructions$;
BEGIN
  FOR owner IN
    SELECT DISTINCT ON (k.user_id) k.user_id, k.id AS key_id
    FROM public.va_provider_keys k
    WHERE k.provider = 'google'
    ORDER BY k.user_id, k.created_at DESC
  LOOP
    INSERT INTO public.va_dl_registry (user_id, issuing_state, license_number, first_name, middle_name, last_name,
                                       date_of_birth, issue_date, expiration_date, document_discriminator, status, synthetic, notes)
    VALUES
      (owner.user_id, 'CA', 'D4829156', 'MARISOL', 'ANN', 'RIVERA', '1991-07-22', '2021-03-14', '2029-03-14', '20210314ZX93', 'valid', true, 'Synthetic demo record: valid'),
      (owner.user_id, 'TX', '41927735', 'JAMES', NULL, 'OKAFOR', '1985-11-02', '2019-06-30', '2027-06-30', NULL, 'valid', true, 'Synthetic demo record: valid'),
      (owner.user_id, 'NY', '512 448 903', 'PRIYA', NULL, 'NAIR', '1994-02-17', '2020-09-01', '2028-09-01', NULL, 'valid', true, 'Synthetic demo record: valid'),
      (owner.user_id, 'FL', 'R163-552-91-482-0', 'DANIEL', NULL, 'REYES', '1979-05-09', '2015-05-09', '2023-05-09', NULL, 'valid', true, 'Synthetic demo record: expired'),
      (owner.user_id, 'WA', 'WDLHK7Q2P9LX', 'ELENA', NULL, 'KOWALSKI', '1988-12-03', '2022-12-03', '2030-12-03', NULL, 'reported_stolen', true, 'Synthetic demo record: reported stolen'),
      (owner.user_id, 'CA', 'B7712045', 'MARCUS', NULL, 'LEE', '1990-04-25', '2023-04-25', '2028-04-25', NULL, 'suspended', true, 'Synthetic demo record: suspended')
    ON CONFLICT (user_id, issuing_state, license_number_normalized) DO NOTHING;

    SELECT id INTO agent_id
    FROM public.va_agent_configs
    WHERE user_id = owner.user_id AND name = 'ID Verification Desk · Gemini 4 Live'
    ORDER BY created_at DESC
    LIMIT 1;

    IF agent_id IS NULL THEN
      INSERT INTO public.va_agent_configs (
        user_id, name, summary, tags, instructions, voice, temperature, model, max_response_output_tokens,
        turn_detection_enabled, turn_detection_config, is_default, rag_enabled, rag_mode,
        voice_provider, voice_provider_key_id, voice_persona_prompt, voice_provider_config
      ) VALUES (
        owner.user_id,
        'ID Verification Desk · Gemini 4 Live',
        'Verifies a caller''s physical driver''s license on camera against the license registry and checks it for signs of a fake.',
        ARRAY['identity', 'kyc', 'gemini', 'video', 'drivers-license'],
        agent_instructions,
        'Kore',
        0.2,
        'gemini-4-live',
        700,
        true,
        '{"type":"server_vad","threshold":0.5,"prefix_padding_ms":300,"silence_duration_ms":600}'::jsonb,
        false,
        false,
        'assist',
        'gemini_live',
        owner.key_id,
        'Calm, professional and brief, like a bank verification officer.',
        '{"thinking_level":"LOW","proactive_video":true,"video_quality":"high","workflow":"drivers-license-verification"}'::jsonb
      ) RETURNING id INTO agent_id;
    END IF;

    DELETE FROM public.va_agent_config_tools
    WHERE config_id = agent_id AND tool_name IN ('__none__', 'verify_drivers_license');
    INSERT INTO public.va_agent_config_tools (config_id, user_id, tool_name, tool_source, metadata)
    VALUES (agent_id, owner.user_id, 'verify_drivers_license', 'client',
            '{"workflow":"drivers-license-verification","source":"va_dl_registry"}'::jsonb);
  END LOOP;
END $$;
