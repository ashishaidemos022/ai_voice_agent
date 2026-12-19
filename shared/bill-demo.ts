// "Why is my bill so high?" — GPT-Live 1.2 video demo for a fictional carrier, Harbor Mobile.
//
// The caller holds a deliberately complicated two-page bill up to the camera. GPT-Live greets
// them, reads it, and delegates to the backend model (GPT-6.3 Astra), which also receives
// sampled camera frames. The backend pulls the account's records with review_bill and works
// out why the bill went up. Money only moves through issue_bill_credit, whose database function
// decides whether a line qualifies and sets the amount; the model cannot invent a credit.
// All data is synthetic.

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
  previousTotal: 193.0,
  totalDue: 341.75,
  totalAfterCorrections: 308.77
} as const;

export type BillDemoSection = 'plans' | 'internet' | 'line1' | 'line2' | 'account' | 'taxes';

export type BillDemoLine = {
  lineNo: number;
  section: BillDemoSection;
  code: string;
  description: string;
  amount: number;
  deviceId?: string;
  serviceDate?: string;
};

/** Printed section headings, in order (page 2 of the bill). */
export const BILL_DEMO_SECTIONS: Record<BillDemoSection, string> = {
  plans: 'Plans & discounts',
  internet: 'Home Internet',
  line1: 'Line 1 · Jordan · (415) 555-0142',
  line2: 'Line 2 · Sam · (415) 555-0178',
  account: 'Account charges & credits',
  taxes: 'Taxes, fees & surcharges'
};

export const BILL_DEMO_PREVIOUS_LINES: BillDemoLine[] = [
  { lineNo: 1, section: 'plans', code: 'PLAN', description: 'Unlimited Plus – Line 1 (Oct 12 – Nov 11)', amount: 95.0 },
  { lineNo: 2, section: 'plans', code: 'PROMO', description: 'Loyalty discount', amount: -15.0 },
  { lineNo: 3, section: 'plans', code: 'AUTOPAY', description: 'AutoPay discount – not enrolled', amount: 0 },
  { lineNo: 4, section: 'internet', code: 'INTERNET', description: 'Home Internet 300', amount: 50.0 },
  { lineNo: 5, section: 'internet', code: 'ROUTER', description: 'Router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 6, section: 'line1', code: 'DEVICE', description: 'Smartphone 128 GB – installment 13 of 24', amount: 33.33 },
  { lineNo: 7, section: 'line1', code: 'DEVICE_CREDIT', description: 'Trade-in promotion credit – 13 of 24', amount: -10.0 },
  { lineNo: 8, section: 'line1', code: 'PROTECTION', description: 'Device Protection+', amount: 17.0 },
  { lineNo: 9, section: 'taxes', code: 'TAX_FUSF', description: 'Federal Universal Service Fund', amount: 3.11 },
  { lineNo: 10, section: 'taxes', code: 'FEE_RCRF', description: 'Regulatory Cost Recovery Fee', amount: 1.99 },
  { lineNo: 11, section: 'taxes', code: 'TAX_911', description: 'CA 911 surcharge', amount: 0.3 },
  { lineNo: 12, section: 'taxes', code: 'TAX_SALES', description: 'Sales tax – Device Protection+', amount: 1.47 },
  { lineNo: 13, section: 'taxes', code: 'TAX_UUT', description: 'San Francisco utility users tax', amount: 2.81 }
];

export const BILL_DEMO_CURRENT_LINES: BillDemoLine[] = [
  { lineNo: 1, section: 'plans', code: 'PLAN', description: 'Unlimited Plus – Line 1', amount: 95.0 },
  { lineNo: 2, section: 'plans', code: 'PLAN', description: 'Unlimited Plus – Line 2, from Nov 20 (22/30 days)', amount: 51.33 },
  { lineNo: 3, section: 'plans', code: 'PROMO', description: 'Loyalty discount – ended Nov 30 (19/30 days)', amount: -9.5 },
  { lineNo: 4, section: 'plans', code: 'AUTOPAY', description: 'AutoPay discount – not enrolled', amount: 0 },
  { lineNo: 5, section: 'internet', code: 'INTERNET', description: 'Home Internet 300', amount: 50.0 },
  { lineNo: 6, section: 'internet', code: 'ROUTER', description: 'Router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 7, section: 'internet', code: 'ROUTER', description: 'Router rental', amount: 12.99, deviceId: 'RT-5521' },
  { lineNo: 8, section: 'line1', code: 'DEVICE', description: 'Smartphone 128 GB – installment 14 of 24', amount: 33.33 },
  { lineNo: 9, section: 'line1', code: 'DEVICE_CREDIT', description: 'Trade-in promotion credit – 14 of 24', amount: -10.0 },
  { lineNo: 10, section: 'line1', code: 'PROTECTION', description: 'Device Protection+', amount: 17.0 },
  { lineNo: 11, section: 'line1', code: 'INTL_DAY', description: 'International Day Pass – Mexico', amount: 12.0, serviceDate: '2026-11-28' },
  { lineNo: 12, section: 'line1', code: 'INTL_DAY', description: 'International Day Pass – Mexico', amount: 12.0, serviceDate: '2026-11-29' },
  { lineNo: 13, section: 'line2', code: 'ACTIVATION', description: 'Activation fee – in store', amount: 35.0, serviceDate: '2026-11-20' },
  { lineNo: 14, section: 'line2', code: 'THIRD_PARTY', description: 'TriviaTxt Premium – third-party subscription', amount: 9.99, serviceDate: '2026-11-21' },
  { lineNo: 15, section: 'account', code: 'LATE_FEE', description: 'Late payment fee', amount: 10.0 },
  { lineNo: 16, section: 'account', code: 'COURTESY', description: 'Courtesy credit – Nov 15 call', amount: -5.0 },
  { lineNo: 17, section: 'taxes', code: 'TAX_FUSF', description: 'Federal Universal Service Fund', amount: 4.86 },
  { lineNo: 18, section: 'taxes', code: 'FEE_RCRF', description: 'Regulatory Cost Recovery Fee', amount: 3.98 },
  { lineNo: 19, section: 'taxes', code: 'TAX_911', description: 'CA 911 surcharge', amount: 0.6 },
  { lineNo: 20, section: 'taxes', code: 'TAX_SALES', description: 'Sales tax – Device Protection+', amount: 1.47 },
  { lineNo: 21, section: 'taxes', code: 'TAX_UUT', description: 'San Francisco utility users tax', amount: 3.71 }
];

/** Page-1 category subtotals, as printed. */
export const BILL_DEMO_CATEGORIES = [
  { label: 'Plans & discounts', sections: ['plans'], amount: 136.83 },
  { label: 'Home Internet', sections: ['internet'], amount: 75.98 },
  { label: 'Devices & protection', codes: ['DEVICE', 'DEVICE_CREDIT', 'PROTECTION'], amount: 40.33 },
  { label: 'Usage & one-time charges', codes: ['INTL_DAY', 'ACTIVATION', 'LATE_FEE'], amount: 69.0 },
  { label: 'Third-party charges', codes: ['THIRD_PARTY'], amount: 9.99 },
  { label: 'Credits & adjustments', codes: ['COURTESY'], amount: -5.0 },
  { label: 'Taxes, fees & surcharges', sections: ['taxes'], amount: 14.62 }
] as const;

/** What a correct review finds: three refundable errors; everything else is legitimate. */
export const BILL_DEMO_EXPECTED = {
  refundable: [
    { lineNo: 7, reason: 'duplicate_charge', amount: 12.99 },
    { lineNo: 14, reason: 'unauthorized_third_party', amount: 9.99 },
    { lineNo: 15, reason: 'fee_waiver_on_time_payment', amount: 10.0 }
  ],
  legitimate: [
    'Line 2 added Nov 20: prorated plan ($51.33) and in-store activation fee ($35)',
    'Loyalty discount ended Nov 30',
    'Two Mexico day passes (Nov 28 and 29)',
    'Taxes and fees rise with the new line and charges',
    'A $5 courtesy credit from a Nov 15 call'
  ],
  betterPlan: { code: 'UNL_ESSENTIALS', monthlyForTwoLines: 120, withAutopay: 110, currentForTwoLines: 165 }
} as const;

export const BILL_CREDIT_REASONS = ['duplicate_charge', 'fee_waiver_on_time_payment', 'unauthorized_third_party'] as const;

const ACCOUNT_FIELDS = {
  account_reference: {
    type: 'string',
    description: 'The account number printed at the top of the bill, e.g. HM-48217. Report exactly what you read.'
  },
  service_zip: { type: 'string', description: 'The 5-digit service ZIP code the caller says out loud.' }
} as const;

export const BILL_REVIEW_TOOL_DESCRIPTION = [
  "Look up the caller's Harbor Mobile account and return the authoritative bill records: this statement and last month's line items by section, payments with timestamps, promotions, devices, lines, third-party purchases and their confirmations, usage, the plan catalog, billing policy and any credits already issued.",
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
  'Use line_id from review_bill. reason duplicate_charge: the same charge for the same device was billed twice this period. reason fee_waiver_on_time_payment: a late fee was charged although the payment was made on time under the policy. reason unauthorized_third_party: a third-party subscription was billed without the required purchase confirmation.',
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
  'Schedule a plan change for every phone line on the account (and optionally AutoPay) to start next billing cycle.',
  'Only call it after the caller clearly says yes to a specific plan you recommended. Returns the new monthly price for all phone lines before taxes.'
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

export const BILL_DEMO_INSTRUCTIONS = `You are Maya, a billing specialist at Harbor Mobile, on a live video call. Customers hold their printed bill up to the camera because it confuses them. Your job is to make the bill make sense, fix anything that is wrong, and leave them feeling looked after.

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
- Use only amounts from the tools or that you can clearly read, said as dollars and cents. Never promise a credit the tool denied, and never discuss another customer's account.`;

export const BILL_DEMO_PERSONA =
  'You are Maya: bright, warm and expressive, like the friendliest, sharpest person at a phone store. Smile in your voice, let real reactions come through (surprise, relief, delight when you find money to give back), and vary your pace. Slow down and say dollar amounts clearly. Short turns; let the customer talk.';
