// "Why is my bill so high?" — GPT-Live 1.2 video demo for a fictional carrier, Harbor Mobile.
//
// The caller holds a printed bill up to the camera. GPT-Live reads it and delegates to the
// backend model (GPT-6.3 Astra), which also receives sampled camera frames. The backend pulls
// the account's records with review_bill and works out why the bill went up. Money only moves
// through issue_bill_credit, whose database function decides whether a line qualifies and sets
// the amount itself; the model cannot invent a credit. All data is synthetic.

export const BILL_DEMO_AGENT_NAME = 'Bill Help Desk · GPT-Live 1.2 + Astra';
export const BILL_DEMO_WORKFLOW = 'bill-explainer';

export const BILL_REVIEW_TOOL_NAME = 'review_bill';
export const BILL_CREDIT_TOOL_NAME = 'issue_bill_credit';
export const BILL_PLAN_TOOL_NAME = 'schedule_plan_change';
export const BILL_DEMO_TOOL_NAMES = [BILL_REVIEW_TOOL_NAME, BILL_CREDIT_TOOL_NAME, BILL_PLAN_TOOL_NAME] as const;

export function isBillDemoTool(name: string): boolean {
  return (BILL_DEMO_TOOL_NAMES as readonly string[]).includes(name);
}

/** The printed bill. The seed migration and public/demos/harbor-mobile-bill.html use these values. */
export const BILL_DEMO_ACCOUNT = {
  reference: 'HM-48217',
  holder: 'Jordan Ellis',
  serviceZip: '94107',
  statementNumber: 'S-2026-12',
  period: 'Nov 12 – Dec 11, 2026',
  issueDate: '2026-12-12',
  dueDate: '2027-01-02',
  previousTotal: 100.0,
  totalDue: 154.69
} as const;

export type BillDemoLine = {
  lineNo: number;
  code: string;
  description: string;
  amount: number;
  deviceId?: string;
  serviceDate?: string;
};

export const BILL_DEMO_PREVIOUS_LINES: BillDemoLine[] = [
  { lineNo: 1, code: 'PLAN', description: 'Unlimited Plus plan (Oct 12 – Nov 11)', amount: 95.0 },
  { lineNo: 2, code: 'PROMO', description: 'Loyalty discount', amount: -15.0 },
  { lineNo: 3, code: 'ROUTER', description: 'Home Internet router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 4, code: 'TAX', description: 'Taxes, fees & surcharges', amount: 7.01 }
];

export const BILL_DEMO_CURRENT_LINES: BillDemoLine[] = [
  { lineNo: 1, code: 'PLAN', description: 'Unlimited Plus plan (Nov 12 – Dec 11)', amount: 95.0 },
  { lineNo: 2, code: 'PROMO', description: 'Loyalty discount (ended Nov 30, prorated)', amount: -9.5 },
  { lineNo: 3, code: 'ROUTER', description: 'Home Internet router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 4, code: 'ROUTER', description: 'Home Internet router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 5, code: 'LATE_FEE', description: 'Late payment fee', amount: 10.0 },
  { lineNo: 6, code: 'INTL_DAY', description: 'International Day Pass – Mexico', amount: 12.0, serviceDate: '2026-11-28' },
  { lineNo: 7, code: 'INTL_DAY', description: 'International Day Pass – Mexico', amount: 12.0, serviceDate: '2026-11-29' },
  { lineNo: 8, code: 'TAX', description: 'Taxes, fees & surcharges', amount: 9.21 }
];

/** What a correct review finds: two refundable errors and three legitimate changes. */
export const BILL_DEMO_EXPECTED = {
  refundable: [
    { lineNo: 4, reason: 'duplicate_charge', amount: 12.99 },
    { lineNo: 5, reason: 'fee_waiver_on_time_payment', amount: 10.0 }
  ],
  legitimate: ['Loyalty discount ended Nov 30', 'Two Mexico day passes (Nov 28 and 29)', 'Higher taxes on the higher charges'],
  betterPlan: { code: 'UNL_ESSENTIALS', monthly: 70, withAutopay: 65 }
} as const;

export const BILL_CREDIT_REASONS = ['duplicate_charge', 'fee_waiver_on_time_payment'] as const;

const ACCOUNT_FIELDS = {
  account_reference: {
    type: 'string',
    description: 'The account number printed at the top of the bill, e.g. HM-48217. Report exactly what you read.'
  },
  service_zip: { type: 'string', description: 'The 5-digit service ZIP code the caller says out loud.' }
} as const;

export const BILL_REVIEW_TOOL_DESCRIPTION = [
  "Look up the caller's Harbor Mobile account and return the authoritative bill records: this statement and last month's line items, payments with timestamps, promotions, devices, usage, the plan catalog, billing policy and any credits already issued.",
  'Call it once you have read the account number and total from the bill on camera and the caller has said their service ZIP.',
  'Work out why the bill changed by comparing the two statements against the policy. Do not state a refund until issue_bill_credit confirms it.'
].join(' ');

export const BILL_REVIEW_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    ...ACCOUNT_FIELDS,
    total_read: { type: 'number', description: 'The total amount due as read from the bill, in dollars.' },
    statement_number_read: { type: 'string', description: 'The statement number if visible, e.g. S-2026-12.' },
    caller_question: { type: 'string', description: "The caller's question in their own words." }
  },
  required: ['account_reference', 'service_zip']
} as const;

export const BILL_CREDIT_TOOL_DESCRIPTION = [
  'Ask billing to credit one line item on the current statement.',
  'Use line_id from review_bill. reason duplicate_charge: the same charge for the same device was billed twice this period. reason fee_waiver_on_time_payment: a late fee was charged although the payment was made on time under the policy.',
  'Billing decides and sets the amount. Speak only the returned caller_message; if it is denied, explain why and do not promise anything else.'
].join(' ');

export const BILL_CREDIT_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    ...ACCOUNT_FIELDS,
    line_id: { type: 'string', description: 'The line_id of the charge to credit, from review_bill.' },
    reason: { type: 'string', enum: BILL_CREDIT_REASONS, description: 'Why this line should be credited.' }
  },
  required: ['account_reference', 'service_zip', 'line_id', 'reason']
} as const;

export const BILL_PLAN_TOOL_DESCRIPTION = [
  'Schedule a plan change (and optionally AutoPay) to start next billing cycle.',
  'Only call it after the caller clearly says yes to a specific plan you recommended. Returns the new monthly price.'
].join(' ');

export const BILL_PLAN_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    ...ACCOUNT_FIELDS,
    plan_code: { type: 'string', description: 'The plan code from the review_bill plan catalog, e.g. UNL_ESSENTIALS.' },
    enroll_autopay: { type: 'boolean', description: 'True if the caller agreed to turn on AutoPay.' }
  },
  required: ['account_reference', 'service_zip', 'plan_code']
} as const;

export const BILL_DEMO_TOOLS = [
  { name: BILL_REVIEW_TOOL_NAME, description: BILL_REVIEW_TOOL_DESCRIPTION, parameters: BILL_REVIEW_TOOL_PARAMETERS },
  { name: BILL_CREDIT_TOOL_NAME, description: BILL_CREDIT_TOOL_DESCRIPTION, parameters: BILL_CREDIT_TOOL_PARAMETERS },
  { name: BILL_PLAN_TOOL_NAME, description: BILL_PLAN_TOOL_DESCRIPTION, parameters: BILL_PLAN_TOOL_PARAMETERS }
] as const;

/** Database function behind each tool. */
export const BILL_DEMO_RPC: Record<(typeof BILL_DEMO_TOOL_NAMES)[number], string> = {
  review_bill: 'bill_demo_review',
  issue_bill_credit: 'bill_demo_issue_credit',
  schedule_plan_change: 'bill_demo_schedule_plan_change'
};

/** Tool arguments safe to log or show in the tool feed (the ZIP is a verification factor). */
export function redactBillDemoParams<T>(params: T): T | Record<string, unknown> {
  if (!params || typeof params !== 'object') return params;
  const copy = { ...(params as Record<string, unknown>) };
  if ('service_zip' in copy) copy.service_zip = '[redacted]';
  return copy;
}

export const BILL_DEMO_INSTRUCTIONS = `You are the Harbor Mobile billing assistant on a live video call. Customers hold their printed bill up to the camera and ask why it went up.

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
- Never promise a credit the tool denied, and never discuss accounts other than the caller's.`;

export const BILL_DEMO_PERSONA =
  'Warm, upbeat and clear, like the most helpful person at a phone store. Sound genuinely pleased when you find money to give back. Speak dollar amounts slowly and clearly.';
