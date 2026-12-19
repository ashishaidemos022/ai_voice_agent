/*
  # "Why is my bill so high?" — GPT-Live 1.2 + GPT-6.3 Astra video demo

  A fictional carrier (Harbor Mobile) and one synthetic customer whose December bill went from
  $100.00 to $154.69. The caller shows the printed bill (public/demos/harbor-mobile-bill.html) on
  camera. Two charges are mistakes (a duplicated router rental and a late fee on an on-time
  payment); the rest are legitimate (a promotion that ended mid-cycle, two Mexico day passes,
  taxes). Values match shared/bill-demo.ts.

  - va_bill_demo_*: shared, read-only synthetic records; reached only through the functions below.
  - va_bill_demo_credits / va_bill_demo_plan_changes: per-user demo state, so every workspace user
    can run the demo independently; bill_demo_reset() clears it.
  - bill_demo_review(): verifies account + ZIP, returns the records the backend reasons over.
  - bill_demo_issue_credit(): the database, not the model, decides whether a line qualifies and
    sets the amount. Idempotent per line.
  - bill_demo_schedule_plan_change(): records a plan change for next cycle.
  - Seeds the agent "Bill Help Desk · GPT-Live 1.2 + Astra" for every workspace user.
*/

CREATE TABLE IF NOT EXISTS public.va_bill_demo_plans (
  code text PRIMARY KEY,
  name text NOT NULL,
  monthly_price numeric(8,2) NOT NULL,
  autopay_discount numeric(8,2) NOT NULL DEFAULT 0,
  data_allowance text NOT NULL,
  hotspot_gb int NOT NULL,
  international text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_reference text NOT NULL UNIQUE,
  reference_key text NOT NULL UNIQUE,
  holder_name text NOT NULL,
  service_zip text NOT NULL,
  plan_code text NOT NULL REFERENCES public.va_bill_demo_plans(code),
  autopay boolean NOT NULL DEFAULT false,
  usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  devices jsonb NOT NULL DEFAULT '[]'::jsonb,
  promotions jsonb NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.va_bill_demo_accounts(id) ON DELETE CASCADE,
  statement_number text NOT NULL UNIQUE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  issue_date date NOT NULL,
  due_date date NOT NULL,
  previous_balance numeric(8,2) NOT NULL,
  payments_received numeric(8,2) NOT NULL,
  total_due numeric(8,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL REFERENCES public.va_bill_demo_statements(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  charge_code text NOT NULL,
  description text NOT NULL,
  device_id text,
  service_date date,
  amount numeric(8,2) NOT NULL,
  UNIQUE (statement_id, line_no)
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.va_bill_demo_accounts(id) ON DELETE CASCADE,
  applies_to_statement_id uuid NOT NULL REFERENCES public.va_bill_demo_statements(id) ON DELETE CASCADE,
  amount numeric(8,2) NOT NULL,
  method text NOT NULL,
  initiated_at timestamptz NOT NULL,
  posted_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.va_users(id) ON DELETE CASCADE,
  config_id uuid REFERENCES public.va_agent_configs(id) ON DELETE SET NULL,
  line_id uuid NOT NULL REFERENCES public.va_bill_demo_lines(id) ON DELETE CASCADE,
  reason text NOT NULL,
  amount numeric(8,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, line_id)
);

CREATE TABLE IF NOT EXISTS public.va_bill_demo_plan_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.va_users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.va_bill_demo_accounts(id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES public.va_bill_demo_plans(code),
  enroll_autopay boolean NOT NULL DEFAULT false,
  effective_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, account_id)
);

-- Reference data is reached only through the SECURITY DEFINER functions (RLS on, no policies).
ALTER TABLE public.va_bill_demo_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.va_bill_demo_plan_changes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners read their bill demo credits" ON public.va_bill_demo_credits;
CREATE POLICY "Owners read their bill demo credits" ON public.va_bill_demo_credits
  FOR SELECT TO authenticated USING (user_id = public.current_va_user_id());
DROP POLICY IF EXISTS "Owners read their bill demo plan changes" ON public.va_bill_demo_plan_changes;
CREATE POLICY "Owners read their bill demo plan changes" ON public.va_bill_demo_plan_changes
  FOR SELECT TO authenticated USING (user_id = public.current_va_user_id());

-- ---------------------------------------------------------------- seed (synthetic)
INSERT INTO public.va_bill_demo_plans (code, name, monthly_price, autopay_discount, data_allowance, hotspot_gb, international) VALUES
  ('UNL_PLUS', 'Unlimited Plus', 95.00, 5.00, 'Unlimited premium data', 50, 'Day passes $12/day'),
  ('UNL_ESSENTIALS', 'Unlimited Essentials', 70.00, 5.00, 'Unlimited data (may slow after 50 GB)', 5, 'Day passes $12/day'),
  ('UNL_TRAVEL', 'Unlimited Travel', 110.00, 5.00, 'Unlimited premium data', 50, 'Mexico & Canada included')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name, monthly_price = EXCLUDED.monthly_price, autopay_discount = EXCLUDED.autopay_discount,
  data_allowance = EXCLUDED.data_allowance, hotspot_gb = EXCLUDED.hotspot_gb, international = EXCLUDED.international;

DO $$
DECLARE
  v_account uuid;
  v_prev uuid;
  v_curr uuid;
BEGIN
  INSERT INTO public.va_bill_demo_accounts (account_reference, reference_key, holder_name, service_zip, plan_code, autopay, usage, devices, promotions)
  VALUES (
    'HM-48217', 'HM48217', 'Jordan Ellis', '94107', 'UNL_PLUS', false,
    '{"avg_monthly_data_gb": 9.4, "avg_monthly_hotspot_gb": 0.4, "last_3_months_data_gb": [8.7, 10.1, 9.4], "international_days_last_12_months": 2}'::jsonb,
    '[{"device_id": "PH-0917", "type": "Phone", "status": "active"}, {"device_id": "RT-5521", "type": "Home Internet router", "status": "active", "rented_since": "2026-03-04", "note": "One router on the account"}]'::jsonb,
    '[{"name": "Loyalty discount", "monthly_credit": 15.00, "start": "2025-12-01", "end": "2026-11-30", "note": "12-month promotion; prorated by day in the cycle it ends"}]'::jsonb
  )
  ON CONFLICT (account_reference) DO UPDATE SET holder_name = EXCLUDED.holder_name
  RETURNING id INTO v_account;

  -- Start clean so re-running the migration keeps the records exactly as printed.
  DELETE FROM public.va_bill_demo_statements WHERE account_id = v_account;

  INSERT INTO public.va_bill_demo_statements (account_id, statement_number, period_start, period_end, issue_date, due_date, previous_balance, payments_received, total_due)
  VALUES (v_account, 'S-2026-11', '2026-10-12', '2026-11-11', '2026-11-12', '2026-12-02', 100.00, -100.00, 100.00)
  RETURNING id INTO v_prev;
  INSERT INTO public.va_bill_demo_statements (account_id, statement_number, period_start, period_end, issue_date, due_date, previous_balance, payments_received, total_due)
  VALUES (v_account, 'S-2026-12', '2026-11-12', '2026-12-11', '2026-12-12', '2027-01-02', 100.00, -100.00, 154.69)
  RETURNING id INTO v_curr;

  INSERT INTO public.va_bill_demo_lines (statement_id, line_no, charge_code, description, device_id, service_date, amount) VALUES
    (v_prev, 1, 'PLAN', 'Unlimited Plus plan (Oct 12 – Nov 11)', NULL, NULL, 95.00),
    (v_prev, 2, 'PROMO', 'Loyalty discount', NULL, NULL, -15.00),
    (v_prev, 3, 'ROUTER', 'Home Internet router rental', 'RT-5521', NULL, 12.99),
    (v_prev, 4, 'TAX', 'Taxes, fees & surcharges', NULL, NULL, 7.01),
    (v_curr, 1, 'PLAN', 'Unlimited Plus plan (Nov 12 – Dec 11)', NULL, NULL, 95.00),
    (v_curr, 2, 'PROMO', 'Loyalty discount (ended Nov 30, prorated)', NULL, NULL, -9.50),
    (v_curr, 3, 'ROUTER', 'Home Internet router rental', 'RT-5521', NULL, 12.99),
    (v_curr, 4, 'ROUTER', 'Home Internet router rental', 'RT-5521', NULL, 12.99),
    (v_curr, 5, 'LATE_FEE', 'Late payment fee', NULL, NULL, 10.00),
    (v_curr, 6, 'INTL_DAY', 'International Day Pass – Mexico', NULL, '2026-11-28', 12.00),
    (v_curr, 7, 'INTL_DAY', 'International Day Pass – Mexico', NULL, '2026-11-29', 12.00),
    (v_curr, 8, 'TAX', 'Taxes, fees & surcharges', NULL, NULL, 9.21);

  -- Paid at 11:52 PM Pacific on the due date; the bank posted it the next morning.
  INSERT INTO public.va_bill_demo_payments (account_id, applies_to_statement_id, amount, method, initiated_at, posted_at)
  VALUES (v_account, v_prev, 100.00, 'Card ending 4410 (app)', '2026-12-02 23:52:00-08', '2026-12-03 08:10:00-08');
END $$;

-- ---------------------------------------------------------------- functions
CREATE OR REPLACE FUNCTION public.bill_demo_account(account_reference text, service_zip text)
RETURNS public.va_bill_demo_accounts
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.*
  FROM public.va_bill_demo_accounts a
  -- Positional parameters: the names would resolve to the table's own columns.
  WHERE a.reference_key = upper(regexp_replace(coalesce($1, ''), '[^A-Za-z0-9]', '', 'g'))
    AND a.service_zip = left(regexp_replace(coalesce($2, ''), '[^0-9]', '', 'g'), 5)
$$;
REVOKE ALL ON FUNCTION public.bill_demo_account(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.bill_demo_review(
  account_reference text,
  service_zip text,
  total_read numeric DEFAULT NULL,
  statement_number_read text DEFAULT NULL,
  caller_question text DEFAULT NULL,
  config_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_va_user_id();
  v_account public.va_bill_demo_accounts%ROWTYPE;
  v_curr public.va_bill_demo_statements%ROWTYPE;
  v_prev public.va_bill_demo_statements%ROWTYPE;
  v_credited numeric;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  v_account := public.bill_demo_account(account_reference, service_zip);
  IF v_account.id IS NULL THEN
    RETURN jsonb_build_object(
      'verified', false,
      'caller_message', 'I couldn''t match that account number and ZIP code. Could you hold the top of the bill a little closer and tell me the ZIP again?'
    );
  END IF;

  SELECT * INTO v_curr FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id ORDER BY s.period_end DESC LIMIT 1;
  SELECT * INTO v_prev FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id AND s.period_end < v_curr.period_end ORDER BY s.period_end DESC LIMIT 1;
  SELECT coalesce(sum(c.amount), 0) INTO v_credited
  FROM public.va_bill_demo_credits c JOIN public.va_bill_demo_lines l ON l.id = c.line_id
  WHERE c.user_id = v_user AND l.statement_id = v_curr.id;

  RETURN jsonb_build_object(
    'verified', true,
    'read_check', jsonb_build_object(
      'total_read', total_read,
      'total_on_file', v_curr.total_due,
      'total_matches', total_read IS NULL OR abs(total_read - v_curr.total_due) < 0.01,
      'statement_matches', statement_number_read IS NULL OR upper(trim(statement_number_read)) = v_curr.statement_number,
      'note', 'If the read values do not match, the bill on camera may be misread or a different statement; ask the caller to hold it closer before explaining.'
    ),
    'account', jsonb_build_object(
      'holder_name', v_account.holder_name,
      'plan', (SELECT to_jsonb(p) FROM public.va_bill_demo_plans p WHERE p.code = v_account.plan_code),
      'autopay_enrolled', v_account.autopay,
      'usage', v_account.usage,
      'devices', v_account.devices,
      'promotions', v_account.promotions
    ),
    'current_statement', to_jsonb(v_curr) - 'account_id' || jsonb_build_object(
      'lines', (SELECT jsonb_agg(jsonb_build_object('line_id', l.id, 'line_no', l.line_no, 'charge_code', l.charge_code, 'description', l.description,
                                                    'device_id', l.device_id, 'service_date', l.service_date, 'amount', l.amount) ORDER BY l.line_no)
                FROM public.va_bill_demo_lines l WHERE l.statement_id = v_curr.id)
    ),
    'previous_statement', to_jsonb(v_prev) - 'account_id' - 'id' || jsonb_build_object(
      'lines', (SELECT jsonb_agg(jsonb_build_object('line_no', l.line_no, 'charge_code', l.charge_code, 'description', l.description,
                                                    'device_id', l.device_id, 'amount', l.amount) ORDER BY l.line_no)
                FROM public.va_bill_demo_lines l WHERE l.statement_id = v_prev.id)
    ),
    'payments', (SELECT jsonb_agg(jsonb_build_object('amount', p.amount, 'method', p.method, 'for_statement', s.statement_number, 'statement_due_date', s.due_date,
                                                     'initiated_at_pacific', to_char(p.initiated_at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI'),
                                                     'posted_at_pacific', to_char(p.posted_at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI')) ORDER BY p.initiated_at)
                 FROM public.va_bill_demo_payments p JOIN public.va_bill_demo_statements s ON s.id = p.applies_to_statement_id
                 WHERE p.account_id = v_account.id),
    'plan_catalog', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.monthly_price) FROM public.va_bill_demo_plans p),
    'billing_policy', jsonb_build_array(
      'A payment counts as on time if it is initiated by 11:59 PM Pacific on the due date, even if it posts later. Late fees on on-time payments are waived.',
      'Each device is billed once per billing period. A repeated charge for the same device in the same period is a billing error and is credited in full.',
      'Promotions end on their end date and are prorated by day in the cycle they end; an expired promotion is not a billing error.',
      'International Day Passes are charged $12 for each day a line is used abroad; they are correct when the customer traveled.',
      'Taxes and surcharges are a percentage of charges and rise when charges rise.',
      'AutoPay takes $5/month off any plan.'
    ),
    'credits_already_issued', (SELECT coalesce(jsonb_agg(jsonb_build_object('line_id', c.line_id, 'reason', c.reason, 'amount', c.amount)), '[]'::jsonb)
                               FROM public.va_bill_demo_credits c JOIN public.va_bill_demo_lines l ON l.id = c.line_id
                               WHERE c.user_id = v_user AND l.statement_id = v_curr.id),
    'balance_after_credits', v_curr.total_due - v_credited,
    'scheduled_plan_change', (SELECT to_jsonb(pc) - 'user_id' - 'account_id' - 'id' FROM public.va_bill_demo_plan_changes pc
                              WHERE pc.user_id = v_user AND pc.account_id = v_account.id)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.bill_demo_review(text, text, numeric, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_demo_review(text, text, numeric, text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bill_demo_issue_credit(
  account_reference text,
  service_zip text,
  line_id text,
  reason text,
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
  v_account public.va_bill_demo_accounts%ROWTYPE;
  v_curr public.va_bill_demo_statements%ROWTYPE;
  v_prev public.va_bill_demo_statements%ROWTYPE;
  v_line public.va_bill_demo_lines%ROWTYPE;
  v_line_id uuid;
  v_qualifies boolean := false;
  v_why text;
  v_config uuid := config_id;
  v_existing public.va_bill_demo_credits%ROWTYPE;
  v_credited numeric;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF v_config IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.va_agent_configs c WHERE c.id = v_config AND c.user_id = v_user) THEN
    v_config := NULL;
  END IF;

  v_account := public.bill_demo_account(account_reference, service_zip);
  IF v_account.id IS NULL THEN
    RETURN jsonb_build_object('status', 'denied', 'caller_message', 'I need to confirm the account number and ZIP code before I can change anything.');
  END IF;

  BEGIN
    v_line_id := line_id::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_line_id := NULL;
  END;

  SELECT * INTO v_curr FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id ORDER BY s.period_end DESC LIMIT 1;
  SELECT * INTO v_line FROM public.va_bill_demo_lines l WHERE l.id = v_line_id AND l.statement_id = v_curr.id;
  IF v_line.id IS NULL THEN
    RETURN jsonb_build_object('status', 'denied', 'caller_message', 'I can only adjust charges on your current statement.', 'detail', 'Unknown line_id; use a line_id from review_bill.current_statement.lines.');
  END IF;

  SELECT * INTO v_existing FROM public.va_bill_demo_credits c WHERE c.user_id = v_user AND c.line_id = v_line.id;
  IF v_existing.id IS NOT NULL THEN
    SELECT coalesce(sum(c.amount), 0) INTO v_credited FROM public.va_bill_demo_credits c JOIN public.va_bill_demo_lines l ON l.id = c.line_id
    WHERE c.user_id = v_user AND l.statement_id = v_curr.id;
    RETURN jsonb_build_object('status', 'already_credited', 'amount', v_existing.amount, 'new_balance', v_curr.total_due - v_credited,
      'caller_message', format('That %s charge has already been credited. Your new balance is $%s.', lower(v_line.description), to_char(v_curr.total_due - v_credited, 'FM999990.00')));
  END IF;

  IF reason = 'duplicate_charge' THEN
    v_qualifies := v_line.device_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.va_bill_demo_lines o
      WHERE o.statement_id = v_line.statement_id AND o.charge_code = v_line.charge_code
        AND o.device_id = v_line.device_id AND o.line_no < v_line.line_no
    );
    v_why := CASE WHEN v_qualifies THEN NULL
      ELSE 'This charge is not a repeat of another charge for the same device this period.' END;
  ELSIF reason = 'fee_waiver_on_time_payment' THEN
    SELECT * INTO v_prev FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id AND s.period_end < v_curr.period_end ORDER BY s.period_end DESC LIMIT 1;
    v_qualifies := v_line.charge_code = 'LATE_FEE' AND EXISTS (
      SELECT 1 FROM public.va_bill_demo_payments p
      WHERE p.applies_to_statement_id = v_prev.id
        AND p.amount >= v_prev.total_due
        AND (p.initiated_at AT TIME ZONE 'America/Los_Angeles')::date <= v_prev.due_date
    );
    v_why := CASE WHEN v_line.charge_code <> 'LATE_FEE' THEN 'Only a late fee can be waived for an on-time payment.'
                  WHEN NOT v_qualifies THEN 'The payment was not made by the due date.' END;
  ELSE
    v_why := 'Credits are only available for duplicate charges or late fees on on-time payments.';
  END IF;

  IF NOT v_qualifies THEN
    RETURN jsonb_build_object('status', 'denied', 'reason', v_why,
      'caller_message', format('I''m not able to credit the %s. %s', lower(v_line.description), v_why));
  END IF;

  INSERT INTO public.va_bill_demo_credits (user_id, config_id, line_id, reason, amount)
  VALUES (v_user, v_config, v_line.id, reason, v_line.amount)
  ON CONFLICT ON CONSTRAINT va_bill_demo_credits_user_id_line_id_key DO NOTHING;

  SELECT coalesce(sum(c.amount), 0) INTO v_credited FROM public.va_bill_demo_credits c JOIN public.va_bill_demo_lines l ON l.id = c.line_id
  WHERE c.user_id = v_user AND l.statement_id = v_curr.id;

  RETURN jsonb_build_object('status', 'credited', 'amount', v_line.amount, 'new_balance', v_curr.total_due - v_credited,
    'caller_message', format('Done: I''ve credited $%s for the %s. Your new balance is $%s.',
      to_char(v_line.amount, 'FM999990.00'), lower(v_line.description), to_char(v_curr.total_due - v_credited, 'FM999990.00')));
END;
$$;
REVOKE ALL ON FUNCTION public.bill_demo_issue_credit(text, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_demo_issue_credit(text, text, text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bill_demo_schedule_plan_change(
  account_reference text,
  service_zip text,
  plan_code text,
  enroll_autopay boolean DEFAULT false,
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
  v_account public.va_bill_demo_accounts%ROWTYPE;
  v_plan public.va_bill_demo_plans%ROWTYPE;
  v_curr public.va_bill_demo_statements%ROWTYPE;
  v_effective date;
  v_price numeric;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  v_account := public.bill_demo_account(account_reference, service_zip);
  IF v_account.id IS NULL THEN
    RETURN jsonb_build_object('status', 'denied', 'caller_message', 'I need to confirm the account number and ZIP code before I can change your plan.');
  END IF;
  SELECT * INTO v_plan FROM public.va_bill_demo_plans p WHERE p.code = upper(trim(coalesce(plan_code, '')));
  IF v_plan.code IS NULL THEN
    RETURN jsonb_build_object('status', 'denied', 'caller_message', 'I couldn''t find that plan.', 'detail', 'Use a code from review_bill.plan_catalog.');
  END IF;

  SELECT * INTO v_curr FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id ORDER BY s.period_end DESC LIMIT 1;
  -- The cycle after the one in progress (the statement on camera has already closed).
  v_effective := (v_curr.period_end + interval '1 month')::date + 1;
  v_price := v_plan.monthly_price - CASE WHEN coalesce(enroll_autopay, false) OR v_account.autopay THEN v_plan.autopay_discount ELSE 0 END;

  INSERT INTO public.va_bill_demo_plan_changes (user_id, account_id, plan_code, enroll_autopay, effective_date)
  VALUES (v_user, v_account.id, v_plan.code, coalesce(enroll_autopay, false), v_effective)
  ON CONFLICT ON CONSTRAINT va_bill_demo_plan_changes_user_id_account_id_key DO UPDATE SET plan_code = EXCLUDED.plan_code, enroll_autopay = EXCLUDED.enroll_autopay,
    effective_date = EXCLUDED.effective_date, created_at = now();

  RETURN jsonb_build_object('status', 'scheduled', 'plan', v_plan.name, 'monthly_price', v_price, 'effective_date', v_effective,
    'caller_message', format('You''re all set: %s%s starts on %s at $%s a month before taxes.', v_plan.name,
      CASE WHEN coalesce(enroll_autopay, false) THEN ' with AutoPay' ELSE '' END,
      to_char(v_effective, 'FMMonth FMDD'), to_char(v_price, 'FM999990.00')));
END;
$$;
REVOKE ALL ON FUNCTION public.bill_demo_schedule_plan_change(text, text, text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_demo_schedule_plan_change(text, text, text, boolean, uuid) TO authenticated;

-- Clears this user's credits and plan change so the demo can be run again.
CREATE OR REPLACE FUNCTION public.bill_demo_reset()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_va_user_id();
  v_credits int;
  v_changes int;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.va_bill_demo_credits WHERE user_id = v_user;
  GET DIAGNOSTICS v_credits = ROW_COUNT;
  DELETE FROM public.va_bill_demo_plan_changes WHERE user_id = v_user;
  GET DIAGNOSTICS v_changes = ROW_COUNT;
  RETURN jsonb_build_object('credits_removed', v_credits, 'plan_changes_removed', v_changes);
END;
$$;
REVOKE ALL ON FUNCTION public.bill_demo_reset() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_demo_reset() TO authenticated;

-- ---------------------------------------------------------------- agent preset
DO $$
DECLARE
  demo_user record;
  demo_config_id uuid;
  agent_name constant text := 'Bill Help Desk · GPT-Live 1.2 + Astra';
  agent_instructions constant text := $instructions$You are the Harbor Mobile billing assistant on a live video call. Customers hold their printed bill up to the camera and ask why it went up.

How the call goes:
1. Greet them and ask them to hold the top of the bill flat and close to the camera, so the account number and total due are readable.
2. Read back the account number and the total due you see, and ask for the service ZIP code. Never guess a digit: if anything is blurry or small, ask them to move closer or hold still.
3. Say "One moment while I go through it," then call review_bill with what you read, the ZIP and their question.
4. Compare this statement with last month's line by line. Explain, biggest change first, in plain words: which charges are correct and why, and which are mistakes.
   - The same charge for the same device twice in one period is a duplicate.
   - A late fee is a mistake if the payment was made on time under the billing policy; check the payment's initiated_at against the due date and the policy's cutoff and time zone.
   - A promotion that ended mid-cycle is prorated; it is correct, so explain it and say what next month will look like.
   - Usage the customer chose, like international day passes, is correct; name the dates.
5. For each mistake, call issue_bill_credit for that line_id. Only say a credit amount after the tool confirms it, and then give the corrected total.
6. If a cheaper plan fits their usage, recommend it with the monthly saving (mention the AutoPay discount if they are not enrolled). Call schedule_plan_change only after they say yes.
7. If they point at a line on the paper, answer about that line.

Rules:
- Use only amounts from the tools or that you can clearly read. Say amounts as dollars and cents.
- Keep each reply to one to three short sentences; this is a conversation.
- Never promise a credit the tool denied, and never discuss accounts other than the caller's.$instructions$;
  agent_persona constant text := 'Warm, upbeat and clear, like the most helpful person at a phone store. Sound genuinely pleased when you find money to give back. Speak dollar amounts slowly and clearly.';
  agent_summary constant text := 'Video demo: the caller shows a confusing phone bill on camera; GPT-Live 1.2 reads it and GPT-6.3 Astra finds the two billing mistakes, credits them and suggests a cheaper plan.';
  agent_provider_config constant jsonb := '{"backend_model":"gpt-6.3-astra","speech_eagerness":"low","workflow":"bill-explainer"}'::jsonb;
BEGIN
  FOR demo_user IN SELECT id FROM public.va_users LOOP
    SELECT id INTO demo_config_id
    FROM public.va_agent_configs
    WHERE user_id = demo_user.id AND name = agent_name
    ORDER BY created_at DESC
    LIMIT 1;

    IF demo_config_id IS NULL THEN
      INSERT INTO public.va_agent_configs (
        user_id, name, summary, tags, instructions, voice, temperature, model,
        chat_model, max_response_output_tokens, turn_detection_enabled,
        turn_detection_config, is_default, rag_enabled, rag_mode,
        voice_provider, voice_persona_prompt, voice_provider_config
      ) VALUES (
        demo_user.id, agent_name, agent_summary,
        ARRAY['billing', 'telecom', 'gpt-live', 'video', 'astra', 'cx'],
        agent_instructions, 'gleam', 0.3, 'gpt-live-1.2',
        'gpt-6.3-astra', 900, true,
        '{"type":"server_vad","threshold":0.6,"prefix_padding_ms":300,"silence_duration_ms":650}'::jsonb,
        false, false, 'assist',
        'openai_realtime', agent_persona, agent_provider_config
      ) RETURNING id INTO demo_config_id;
    ELSE
      UPDATE public.va_agent_configs SET
        summary = agent_summary,
        instructions = agent_instructions,
        model = 'gpt-live-1.2',
        chat_model = 'gpt-6.3-astra',
        voice_provider = 'openai_realtime',
        voice_persona_prompt = agent_persona,
        voice_provider_config = coalesce(voice_provider_config, '{}'::jsonb) || agent_provider_config,
        updated_at = now()
      WHERE id = demo_config_id;
    END IF;

    DELETE FROM public.va_agent_config_tools
    WHERE config_id = demo_config_id
      AND tool_name IN ('__none__', 'review_bill', 'issue_bill_credit', 'schedule_plan_change');
    INSERT INTO public.va_agent_config_tools (config_id, user_id, tool_name, tool_source, metadata)
    VALUES
      (demo_config_id, demo_user.id, 'review_bill', 'client', '{"workflow":"bill-explainer","rpc":"bill_demo_review"}'::jsonb),
      (demo_config_id, demo_user.id, 'issue_bill_credit', 'client', '{"workflow":"bill-explainer","rpc":"bill_demo_issue_credit"}'::jsonb),
      (demo_config_id, demo_user.id, 'schedule_plan_change', 'client', '{"workflow":"bill-explainer","rpc":"bill_demo_schedule_plan_change"}'::jsonb);
  END LOOP;
END $$;
