/*
  verify_drivers_license(): one fresh look before failing on data.

  A webcam read can get one character wrong even when the model is confident. A registry
  mismatch or an unknown number now first returns "retry" (same neutral wording, so it
  reveals nothing); the same license failing on data again within 10 minutes is "failed".
  Visual fake signs, registry status, expiry and impossible dates still fail at once.
  Full definition; supersedes the body from 20261209180000 and the tweak in 20261209181500.
*/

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
  v_reread_used boolean;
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
    AND chk.outcome = 'failed'
    AND chk.created_at > now() - interval '10 minutes';

  -- Parse dates leniently; an unparseable date is a read problem, not a fake.
  BEGIN v_dob := date_of_birth::date; EXCEPTION WHEN others THEN v_dob := NULL; END;
  BEGIN v_exp := expiration_date::date; EXCEPTION WHEN others THEN v_exp := NULL; END;
  BEGIN v_iss := nullif(trim(coalesce(issue_date, '')), '')::date; EXCEPTION WHEN others THEN v_iss := NULL; END;

  IF v_recent >= 5 THEN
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

  -- A webcam can misread one character even when confident, so a registry mismatch or unknown
  -- number first earns one fresh look (same neutral wording); a repeat within 10 minutes fails.
  SELECT EXISTS (
    SELECT 1 FROM public.va_id_verification_checks chk
    WHERE chk.user_id = v_user
      AND chk.issuing_state = v_state
      AND chk.license_last4 = right(v_number, 4)
      AND 'reread_before_failing' = ANY (chk.reasons)
      AND chk.created_at > now() - interval '10 minutes'
  ) INTO v_reread_used;

  -- Decide. A failure beats a retry; anything left unexplained is not a pass.
  IF v_reasons && ARRAY['too_many_attempts', 'impossible_birth_date', 'inconsistent_dates', 'visual_signs_of_fake', 'expired',
                        'registry_status_suspended', 'registry_status_revoked', 'registry_status_cancelled',
                        'registry_status_reported_lost', 'registry_status_reported_stolen'] THEN
    v_outcome := 'failed';
  ELSIF v_reasons && ARRAY['unreadable_fields', 'low_read_confidence', 'needs_better_look'] THEN
    v_outcome := 'retry';
  ELSIF v_reasons && ARRAY['not_in_registry', 'last_name_mismatch', 'first_name_mismatch', 'birth_date_mismatch',
                           'expiration_mismatch', 'document_discriminator_mismatch'] THEN
    IF v_reread_used THEN
      v_outcome := 'failed';
    ELSE
      v_outcome := 'retry';
      v_reasons := array_append(v_reasons, 'reread_before_failing');
    END IF;
  ELSE
    v_outcome := 'verified';
  END IF;

  -- Caller-safe wording: never says which field failed or what the record holds.
  IF v_outcome = 'verified' THEN
    v_message := 'Thank you, your identity is verified. Your license matches the issuing record and is valid.';
    v_next := 'Confirm they are verified and ask if there is anything else you can help with.';
  ELSIF v_outcome = 'retry' THEN
    v_message := CASE
      WHEN 'reread_before_failing' = ANY (v_reasons)
        THEN 'Let me take one more careful look. Please hold the front of the card steady, flat, and close to the camera.'
      WHEN 'needs_better_look' = ANY (v_reasons) AND NOT coalesce(tilt_check_done, false)
        THEN 'Almost there. Please slowly tilt the card toward and away from the camera so I can see the hologram.'
      ELSE 'I could not read every detail clearly. Please hold the front of the card flat, a little closer, and out of the glare.'
    END;
    v_next := 'Coach the caller, re-read every field from the card character by character, then call verify_drivers_license again with the fresh reading.';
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
