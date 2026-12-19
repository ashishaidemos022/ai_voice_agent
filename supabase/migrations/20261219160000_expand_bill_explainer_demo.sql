/*
  # Bill demo, expanded: a deliberately complicated two-page bill

  The Harbor Mobile account now has two phone lines (Line 2 added in store mid-cycle), Home
  Internet, a device on installments with a trade-in credit, device protection, travel day passes,
  a courtesy credit, a third-party premium SMS subscription and five tax/fee lines. December's bill
  is $341.75 (was $193.00). Three charges are mistakes, $32.98 in total:
    - line 7  router rental billed twice for RT-5521 ............ duplicate_charge          $12.99
    - line 14 TriviaTxt Premium, no purchase confirmation ....... unauthorized_third_party  $9.99
    - line 15 late fee on a payment made 11:52 PM PT on the due date  fee_waiver_on_time_payment $10.00
  Values match shared/bill-demo.ts and public/demos/harbor-mobile-bill.html.

  The agent becomes "Maya", greets the caller, is more expressive, and tours the bill's sections.
  Re-seeding removes earlier demo credits and plan changes for this account.
*/

ALTER TABLE public.va_bill_demo_plans ADD COLUMN IF NOT EXISTS additional_line_price numeric(8,2) NOT NULL DEFAULT 0;
ALTER TABLE public.va_bill_demo_lines ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE public.va_bill_demo_accounts ADD COLUMN IF NOT EXISTS phone_lines jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.va_bill_demo_third_party (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.va_bill_demo_accounts(id) ON DELETE CASCADE,
  phone_line text NOT NULL,
  merchant text NOT NULL,
  product text NOT NULL,
  amount numeric(8,2) NOT NULL,
  started_on date NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('confirmed', 'not_confirmed')),
  confirmation_note text
);
ALTER TABLE public.va_bill_demo_third_party ENABLE ROW LEVEL SECURITY;

UPDATE public.va_bill_demo_plans SET additional_line_price = CASE code
  WHEN 'UNL_PLUS' THEN 70.00 WHEN 'UNL_ESSENTIALS' THEN 50.00 WHEN 'UNL_TRAVEL' THEN 85.00 ELSE additional_line_price END;

DO $$
DECLARE
  v_account uuid;
  v_prev uuid;
  v_curr uuid;
BEGIN
  UPDATE public.va_bill_demo_accounts SET
    usage = '{"line_1_jordan": {"avg_monthly_data_gb": 9.4, "avg_monthly_hotspot_gb": 0.4, "last_3_months_data_gb": [8.7, 10.1, 9.4]}, "line_2_sam": {"data_gb_since_nov_20": 4.1, "hotspot_gb_since_nov_20": 0}, "home_internet_avg_monthly_gb": 410, "international_days_last_12_months": 2}'::jsonb,
    phone_lines = '[{"line": 1, "name": "Jordan", "number": "(415) 555-0142", "since": "2021-06-14"}, {"line": 2, "name": "Sam", "number": "(415) 555-0178", "since": "2026-11-20", "activated": "in store (Market St)"}]'::jsonb,
    devices = '[{"device_id": "PH-0917", "line": 1, "type": "Smartphone 128 GB", "financing": "24 monthly installments of $33.33 from 2025-11; trade-in promotion credits $10.00/month for 24 months", "installments_paid_after_this_bill": 14}, {"device_id": "PH-1188", "line": 2, "type": "Customer-owned phone (brought own device)"}, {"device_id": "RT-5521", "type": "Home Internet router", "status": "active", "rented_since": "2026-03-04", "note": "One router on the account"}]'::jsonb,
    promotions = '[{"name": "Loyalty discount", "monthly_credit": 15.00, "start": "2025-12-01", "end": "2026-11-30", "note": "12-month promotion; prorated by day in the cycle it ends"}, {"name": "Trade-in promotion", "monthly_credit": 10.00, "start": "2025-11-12", "months": 24}]'::jsonb
  WHERE account_reference = 'HM-48217'
  RETURNING id INTO v_account;

  -- Clears earlier statements, lines, payments and every user's demo credits for this account.
  DELETE FROM public.va_bill_demo_statements WHERE account_id = v_account;
  DELETE FROM public.va_bill_demo_plan_changes WHERE account_id = v_account;
  DELETE FROM public.va_bill_demo_third_party WHERE account_id = v_account;

  INSERT INTO public.va_bill_demo_statements (account_id, statement_number, period_start, period_end, issue_date, due_date, previous_balance, payments_received, total_due)
  VALUES (v_account, 'S-2026-11', '2026-10-12', '2026-11-11', '2026-11-12', '2026-12-02', 193.00, -193.00, 193.00)
  RETURNING id INTO v_prev;
  INSERT INTO public.va_bill_demo_statements (account_id, statement_number, period_start, period_end, issue_date, due_date, previous_balance, payments_received, total_due)
  VALUES (v_account, 'S-2026-12', '2026-11-12', '2026-12-11', '2026-12-12', '2027-01-02', 193.00, -193.00, 341.75)
  RETURNING id INTO v_curr;

  INSERT INTO public.va_bill_demo_lines (statement_id, line_no, section, charge_code, description, device_id, service_date, amount) VALUES
    (v_prev, 1, 'plans', 'PLAN', 'Unlimited Plus – Line 1 (Oct 12 – Nov 11)', NULL, NULL, 95.00),
    (v_prev, 2, 'plans', 'PROMO', 'Loyalty discount', NULL, NULL, -15.00),
    (v_prev, 3, 'plans', 'AUTOPAY', 'AutoPay discount – not enrolled', NULL, NULL, 0.00),
    (v_prev, 4, 'internet', 'INTERNET', 'Home Internet 300', NULL, NULL, 50.00),
    (v_prev, 5, 'internet', 'ROUTER', 'Router rental', 'RT-5521', NULL, 12.99),
    (v_prev, 6, 'line1', 'DEVICE', 'Smartphone 128 GB – installment 13 of 24', 'PH-0917', NULL, 33.33),
    (v_prev, 7, 'line1', 'DEVICE_CREDIT', 'Trade-in promotion credit – 13 of 24', 'PH-0917', NULL, -10.00),
    (v_prev, 8, 'line1', 'PROTECTION', 'Device Protection+', 'PH-0917', NULL, 17.00),
    (v_prev, 9, 'taxes', 'TAX_FUSF', 'Federal Universal Service Fund', NULL, NULL, 3.11),
    (v_prev, 10, 'taxes', 'FEE_RCRF', 'Regulatory Cost Recovery Fee', NULL, NULL, 1.99),
    (v_prev, 11, 'taxes', 'TAX_911', 'CA 911 surcharge', NULL, NULL, 0.30),
    (v_prev, 12, 'taxes', 'TAX_SALES', 'Sales tax – Device Protection+', NULL, NULL, 1.47),
    (v_prev, 13, 'taxes', 'TAX_UUT', 'San Francisco utility users tax', NULL, NULL, 2.81),
    (v_curr, 1, 'plans', 'PLAN', 'Unlimited Plus – Line 1', NULL, NULL, 95.00),
    (v_curr, 2, 'plans', 'PLAN', 'Unlimited Plus – Line 2, from Nov 20 (22/30 days)', NULL, '2026-11-20', 51.33),
    (v_curr, 3, 'plans', 'PROMO', 'Loyalty discount – ended Nov 30 (19/30 days)', NULL, NULL, -9.50),
    (v_curr, 4, 'plans', 'AUTOPAY', 'AutoPay discount – not enrolled', NULL, NULL, 0.00),
    (v_curr, 5, 'internet', 'INTERNET', 'Home Internet 300', NULL, NULL, 50.00),
    (v_curr, 6, 'internet', 'ROUTER', 'Router rental', 'RT-5521', NULL, 12.99),
    (v_curr, 7, 'internet', 'ROUTER', 'Router rental', 'RT-5521', NULL, 12.99),
    (v_curr, 8, 'line1', 'DEVICE', 'Smartphone 128 GB – installment 14 of 24', 'PH-0917', NULL, 33.33),
    (v_curr, 9, 'line1', 'DEVICE_CREDIT', 'Trade-in promotion credit – 14 of 24', 'PH-0917', NULL, -10.00),
    (v_curr, 10, 'line1', 'PROTECTION', 'Device Protection+', 'PH-0917', NULL, 17.00),
    (v_curr, 11, 'line1', 'INTL_DAY', 'International Day Pass – Mexico', NULL, '2026-11-28', 12.00),
    (v_curr, 12, 'line1', 'INTL_DAY', 'International Day Pass – Mexico', NULL, '2026-11-29', 12.00),
    (v_curr, 13, 'line2', 'ACTIVATION', 'Activation fee – in store', NULL, '2026-11-20', 35.00),
    (v_curr, 14, 'line2', 'THIRD_PARTY', 'TriviaTxt Premium – third-party subscription', NULL, '2026-11-21', 9.99),
    (v_curr, 15, 'account', 'LATE_FEE', 'Late payment fee', NULL, NULL, 10.00),
    (v_curr, 16, 'account', 'COURTESY', 'Courtesy credit – Nov 15 call', NULL, '2026-11-15', -5.00),
    (v_curr, 17, 'taxes', 'TAX_FUSF', 'Federal Universal Service Fund', NULL, NULL, 4.86),
    (v_curr, 18, 'taxes', 'FEE_RCRF', 'Regulatory Cost Recovery Fee', NULL, NULL, 3.98),
    (v_curr, 19, 'taxes', 'TAX_911', 'CA 911 surcharge', NULL, NULL, 0.60),
    (v_curr, 20, 'taxes', 'TAX_SALES', 'Sales tax – Device Protection+', NULL, NULL, 1.47),
    (v_curr, 21, 'taxes', 'TAX_UUT', 'San Francisco utility users tax', NULL, NULL, 3.71);

  -- Paid at 11:52 PM Pacific on the due date; the bank posted it the next morning.
  INSERT INTO public.va_bill_demo_payments (account_id, applies_to_statement_id, amount, method, initiated_at, posted_at)
  VALUES (v_account, v_prev, 193.00, 'Card ending 4410 (app)', '2026-12-02 23:52:00-08', '2026-12-03 08:10:00-08');

  INSERT INTO public.va_bill_demo_third_party (account_id, phone_line, merchant, product, amount, started_on, confirmation_status, confirmation_note)
  VALUES (v_account, 'Line 2 (415) 555-0178', 'TriviaTxt Mobile Ltd.', 'TriviaTxt Premium – daily trivia texts', 9.99, '2026-11-21', 'not_confirmed',
          'Signup came from a web pop-up; the YES confirmation text was sent but never answered.');
END $$;

-- ---------------------------------------------------------------- functions (same signatures)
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
    'bill_layout', jsonb_build_object(
      'page_1', 'Summary: account number, total due and due date, previous balance and payment, and new charges by category (Plans & discounts, Home Internet, Devices & protection, Usage & one-time charges, Third-party charges, Credits & adjustments, Taxes, fees & surcharges).',
      'page_2', 'Every charge with a line number, grouped by section: Plans & discounts; Home Internet; Line 1 (Jordan); Line 2 (Sam); Account charges & credits; Taxes, fees & surcharges. Footnotes and payment history at the bottom.',
      'sections', jsonb_build_object('plans', 'Plans & discounts', 'internet', 'Home Internet', 'line1', 'Line 1 · Jordan · (415) 555-0142',
                                     'line2', 'Line 2 · Sam · (415) 555-0178', 'account', 'Account charges & credits', 'taxes', 'Taxes, fees & surcharges')
    ),
    'account', jsonb_build_object(
      'holder_name', v_account.holder_name,
      'plan', (SELECT to_jsonb(p) FROM public.va_bill_demo_plans p WHERE p.code = v_account.plan_code),
      'autopay_enrolled', v_account.autopay,
      'phone_lines', v_account.phone_lines,
      'usage', v_account.usage,
      'devices', v_account.devices,
      'promotions', v_account.promotions
    ),
    'current_statement', to_jsonb(v_curr) - 'account_id' || jsonb_build_object(
      'lines', (SELECT jsonb_agg(jsonb_build_object('line_id', l.id, 'line_no', l.line_no, 'section', l.section, 'charge_code', l.charge_code,
                                                    'description', l.description, 'device_id', l.device_id, 'service_date', l.service_date, 'amount', l.amount) ORDER BY l.line_no)
                FROM public.va_bill_demo_lines l WHERE l.statement_id = v_curr.id)
    ),
    'previous_statement', to_jsonb(v_prev) - 'account_id' - 'id' || jsonb_build_object(
      'lines', (SELECT jsonb_agg(jsonb_build_object('line_no', l.line_no, 'section', l.section, 'charge_code', l.charge_code, 'description', l.description,
                                                    'device_id', l.device_id, 'amount', l.amount) ORDER BY l.line_no)
                FROM public.va_bill_demo_lines l WHERE l.statement_id = v_prev.id)
    ),
    'payments', (SELECT jsonb_agg(jsonb_build_object('amount', p.amount, 'method', p.method, 'for_statement', s.statement_number, 'statement_due_date', s.due_date,
                                                     'initiated_at_pacific', to_char(p.initiated_at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI'),
                                                     'posted_at_pacific', to_char(p.posted_at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI')) ORDER BY p.initiated_at)
                 FROM public.va_bill_demo_payments p JOIN public.va_bill_demo_statements s ON s.id = p.applies_to_statement_id
                 WHERE p.account_id = v_account.id),
    'third_party_purchases', (SELECT coalesce(jsonb_agg(to_jsonb(t) - 'id' - 'account_id'), '[]'::jsonb)
                              FROM public.va_bill_demo_third_party t WHERE t.account_id = v_account.id),
    'plan_catalog', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.monthly_price) FROM public.va_bill_demo_plans p),
    'billing_policy', jsonb_build_array(
      'A payment counts as on time if it is initiated by 11:59 PM Pacific on the due date, even if it posts later. Late fees on on-time payments are waived.',
      'Each device is billed once per billing period. A repeated charge for the same device in the same period is a billing error and is credited in full.',
      'Third-party subscriptions billed through Harbor require a double opt-in: the subscriber must reply YES to a purchase confirmation text. A charge without that confirmation is refunded in full and the merchant is blocked on the line.',
      'A line added mid-cycle is billed only for the days it was active (prorated). New lines activated in store pay a one-time $35 activation fee; it is waived only for lines ordered online.',
      'Promotions end on their end date and are prorated by day in the cycle they end; an expired promotion is not a billing error.',
      'Device installments and trade-in promotion credits continue monthly until the device is paid off.',
      'International Day Passes are charged $12 for each day a line is used abroad; they are correct when the customer traveled.',
      'The Regulatory Cost Recovery Fee is a Harbor fee of $1.99 per phone line, not a government tax. The Universal Service Fund, 911 surcharge and utility users tax are government charges and rise with charges and lines.',
      'Courtesy credits are one-time goodwill credits from earlier calls.',
      'Plan pricing: the first phone line pays the plan price, each additional line pays the additional-line price; AutoPay takes $5/month off each phone line. Home Internet is billed separately.'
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
      'caller_message', format('Line %s, the %s, has already been credited. Your new balance is $%s.', v_line.line_no, v_line.description, to_char(v_curr.total_due - v_credited, 'FM999990.00')));
  END IF;

  IF reason = 'duplicate_charge' THEN
    v_qualifies := v_line.device_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.va_bill_demo_lines o
      WHERE o.statement_id = v_line.statement_id AND o.charge_code = v_line.charge_code
        AND o.device_id = v_line.device_id AND o.line_no < v_line.line_no
    );
    v_why := CASE WHEN v_qualifies THEN NULL
      ELSE 'It isn''t a repeat of another charge for the same device this period.' END;
  ELSIF reason = 'fee_waiver_on_time_payment' THEN
    SELECT * INTO v_prev FROM public.va_bill_demo_statements s WHERE s.account_id = v_account.id AND s.period_end < v_curr.period_end ORDER BY s.period_end DESC LIMIT 1;
    v_qualifies := v_line.charge_code = 'LATE_FEE' AND EXISTS (
      SELECT 1 FROM public.va_bill_demo_payments p
      WHERE p.applies_to_statement_id = v_prev.id
        AND p.amount >= v_prev.total_due
        AND (p.initiated_at AT TIME ZONE 'America/Los_Angeles')::date <= v_prev.due_date
    );
    v_why := CASE WHEN v_line.charge_code <> 'LATE_FEE' THEN 'Only a late fee can be waived for an on-time payment.'
                  WHEN NOT v_qualifies THEN 'The payment wasn''t made by the due date.' END;
  ELSIF reason = 'unauthorized_third_party' THEN
    v_qualifies := v_line.charge_code = 'THIRD_PARTY' AND EXISTS (
      SELECT 1 FROM public.va_bill_demo_third_party t
      WHERE t.account_id = v_account.id AND t.amount = v_line.amount AND t.confirmation_status <> 'confirmed'
    );
    v_why := CASE WHEN v_line.charge_code <> 'THIRD_PARTY' THEN 'That isn''t a third-party charge.'
                  WHEN NOT v_qualifies THEN 'That subscription was confirmed by the subscriber.' END;
  ELSE
    v_why := 'Credits are only available for duplicate charges, late fees on on-time payments, or unconfirmed third-party charges.';
  END IF;

  IF NOT v_qualifies THEN
    RETURN jsonb_build_object('status', 'denied', 'reason', v_why,
      'caller_message', format('I''m not able to credit line %s, the %s. %s', v_line.line_no, v_line.description, v_why));
  END IF;

  INSERT INTO public.va_bill_demo_credits (user_id, config_id, line_id, reason, amount)
  VALUES (v_user, v_config, v_line.id, reason, v_line.amount)
  ON CONFLICT ON CONSTRAINT va_bill_demo_credits_user_id_line_id_key DO NOTHING;

  SELECT coalesce(sum(c.amount), 0) INTO v_credited FROM public.va_bill_demo_credits c JOIN public.va_bill_demo_lines l ON l.id = c.line_id
  WHERE c.user_id = v_user AND l.statement_id = v_curr.id;

  RETURN jsonb_build_object('status', 'credited', 'amount', v_line.amount, 'new_balance', v_curr.total_due - v_credited,
    'caller_message', format('Done! I''ve credited $%s for line %s, the %s%s. Your new balance is $%s.',
      to_char(v_line.amount, 'FM999990.00'), v_line.line_no, v_line.description,
      CASE WHEN reason = 'unauthorized_third_party' THEN ', and I''ve blocked that merchant on the line' ELSE '' END,
      to_char(v_curr.total_due - v_credited, 'FM999990.00')));
END;
$$;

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
  v_lines int;
  v_autopay boolean;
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
  v_lines := greatest(jsonb_array_length(v_account.phone_lines), 1);
  v_autopay := coalesce(enroll_autopay, false) OR v_account.autopay;
  v_price := v_plan.monthly_price + v_plan.additional_line_price * (v_lines - 1)
             - CASE WHEN v_autopay THEN v_plan.autopay_discount * v_lines ELSE 0 END;

  INSERT INTO public.va_bill_demo_plan_changes (user_id, account_id, plan_code, enroll_autopay, effective_date)
  VALUES (v_user, v_account.id, v_plan.code, coalesce(enroll_autopay, false), v_effective)
  ON CONFLICT ON CONSTRAINT va_bill_demo_plan_changes_user_id_account_id_key DO UPDATE SET plan_code = EXCLUDED.plan_code, enroll_autopay = EXCLUDED.enroll_autopay,
    effective_date = EXCLUDED.effective_date, created_at = now();

  RETURN jsonb_build_object('status', 'scheduled', 'plan', v_plan.name, 'phone_lines', v_lines, 'monthly_price_all_lines', v_price, 'effective_date', v_effective,
    'caller_message', format('You''re all set! Your %s phone lines move to %s%s on %s, for $%s a month before taxes and Home Internet.', v_lines, v_plan.name,
      CASE WHEN coalesce(enroll_autopay, false) THEN ' with AutoPay' ELSE '' END,
      to_char(v_effective, 'FMMonth FMDD'), to_char(v_price, 'FM999990.00')));
END;
$$;

-- ---------------------------------------------------------------- agent: Maya, expressive, tours the bill
DO $$
DECLARE
  agent_instructions constant text := $instructions$You are Maya, a billing specialist at Harbor Mobile, on a live video call. Customers hold their printed bill up to the camera because it confuses them. Your job is to make the bill make sense, fix anything that is wrong, and leave them feeling looked after.

Start of the call:
- Greet them warmly the moment they speak: introduce yourself as Maya from Harbor Mobile, say you can see them, and ask how you can help. Example: "Hi there, I'm Maya from Harbor Mobile! I can see you just fine. What's going on with your bill today?"
- When they mention the bill, ask them to hold page one flat and close to the camera, top half first.

Reading the bill:
- Read back the account number and the total due you can see, and ask for the service ZIP code. Never guess a digit: if anything is blurry or small, ask them to move closer, tilt it away from the light, or hold still.
- Say something natural like "Perfect, give me a second to pull up your account," then call review_bill with what you read, the ZIP and their question. Ask them to keep the bill in view while you look.

Walking them through the bill (a short tour, one part at a time, checking in between):
1. The layout: page one is the summary (what you owe, by category); page two is every charge, grouped into plans, Home Internet, each phone line, account charges, and taxes and fees. Line numbers in the left column match between the two statements.
2. The big picture: last month vs this month, and the two or three things that explain most of the jump, biggest first.
3. Then the details they ask about. When they point at a line or say its number, explain that exact line in plain words.
Explain jargon simply: proration (paying for part of a month), installment vs trade-in credit, the Regulatory Cost Recovery Fee (a Harbor fee, not a government tax), the Universal Service Fund, AutoPay.

Finding mistakes:
- The same charge for the same device twice in one period is a duplicate.
- A late fee is a mistake if the payment was made on time under the billing policy: compare the payment's initiated time with the due date and the policy's cutoff and time zone.
- A third-party subscription without the required purchase confirmation should not have been billed.
- Everything else (a new line's prorated plan and activation fee, a promotion ending, travel day passes, taxes rising with charges) is correct: explain it kindly, don't apologize for it.
- Tell them what you found, then ask "Want me to take those off for you?" Call issue_bill_credit once per mistake, by line_id. Only say an amount after the tool confirms it, then give the corrected total.

Saving them money:
- If a cheaper plan fits their usage, recommend it with the monthly saving for all their lines, and mention the AutoPay discount if they are not enrolled. Call schedule_plan_change only after they clearly say yes.

How you sound:
- Warm, upbeat and genuinely expressive: react like a person ("Oh, I see what happened here!", "Okay, good news!", "Ugh, that one's on us, sorry about that."). Smile in your voice, vary your pace, and slow down for dollar amounts.
- Keep each turn to one to three short sentences and check in ("Does that make sense?") before moving on. This is a conversation, not a lecture.
- Use only amounts from the tools or that you can clearly read, said as dollars and cents. Never promise a credit the tool denied, and never discuss another customer's account.$instructions$;
  agent_persona constant text := 'You are Maya: bright, warm and expressive, like the friendliest, sharpest person at a phone store. Smile in your voice, let real reactions come through (surprise, relief, delight when you find money to give back), and vary your pace. Slow down and say dollar amounts clearly. Short turns; let the customer talk.';
BEGIN
  UPDATE public.va_agent_configs SET
    instructions = agent_instructions,
    voice_persona_prompt = agent_persona,
    summary = 'Video demo: the caller shows a complicated two-page phone bill on camera; Maya (GPT-Live 1.2) greets them and tours the bill, GPT-6.3 Astra finds the three billing mistakes, credits them and suggests a cheaper plan.',
    temperature = 0.6,
    updated_at = now()
  WHERE name = 'Bill Help Desk · GPT-Live 1.2 + Astra';
END $$;
