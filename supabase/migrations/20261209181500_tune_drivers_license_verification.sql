/*
  Tune verify_drivers_license():
  - G/6 joins the camera-confusable characters (a misread G must not fail a real card).
  - The guessing throttle counts only FAILED checks of the same license in 10 minutes (5 or
    more locks it), so retries and repeat passes, e.g. several demo takes, never lock a user out.
*/

CREATE OR REPLACE FUNCTION public.dl_confusable_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT translate(upper(regexp_replace(coalesce(value, ''), '[^A-Za-z0-9]', '', 'g')), 'OQILBSZG', '00118526')
$$;

DO $$
DECLARE
  def text := pg_get_functiondef('public.verify_drivers_license(text, text, text, text, text, text, text, text, text, boolean, text[], uuid)'::regprocedure);
  old_fragment text := $f$AND chk.created_at > now() - interval '10 minutes';$f$;
  new_fragment text := $f$AND chk.outcome = 'failed'
    AND chk.created_at > now() - interval '10 minutes';$f$;
BEGIN
  IF position(old_fragment IN def) = 0 THEN
    RAISE EXCEPTION 'verify_drivers_license throttle clause not found';
  END IF;
  def := replace(def, old_fragment, new_fragment);
  def := replace(def, 'IF v_recent >= 6 THEN', 'IF v_recent >= 5 THEN');
  EXECUTE def;
END $$;
