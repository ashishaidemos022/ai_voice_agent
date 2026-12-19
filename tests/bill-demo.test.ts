import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BILL_DEMO_ACCOUNT,
  BILL_DEMO_CATEGORIES,
  BILL_DEMO_CURRENT_LINES,
  BILL_DEMO_EXPECTED,
  BILL_DEMO_INSTRUCTIONS,
  BILL_DEMO_PERSONA,
  BILL_DEMO_PREVIOUS_LINES,
  BILL_DEMO_SECTIONS,
  BILL_DEMO_TOOLS,
  type BillDemoLine,
  redactBillDemoParams
} from '../shared/bill-demo.ts';

const cents = (lines: { amount: number }[]) => Math.round(lines.reduce((sum, line) => sum + line.amount * 100, 0));
const money = (amount: number) => `${amount < 0 ? '–' : ''}$${Math.abs(amount).toFixed(2)}`;
const html = readFileSync(new URL('../public/demos/harbor-mobile-bill.html', import.meta.url), 'utf8');
const original = readFileSync(new URL('../supabase/migrations/20261219120000_add_bill_explainer_demo.sql', import.meta.url), 'utf8');
const sql = readFileSync(new URL('../supabase/migrations/20261219160000_expand_bill_explainer_demo.sql', import.meta.url), 'utf8');
const line = (lineNo: number) => BILL_DEMO_CURRENT_LINES.find((l) => l.lineNo === lineNo)!;

test('statement lines add up to the printed totals', () => {
  assert.equal(cents(BILL_DEMO_PREVIOUS_LINES), BILL_DEMO_ACCOUNT.previousTotal * 100);
  assert.equal(cents(BILL_DEMO_CURRENT_LINES), Math.round(BILL_DEMO_ACCOUNT.totalDue * 100));
  const refunds = BILL_DEMO_EXPECTED.refundable.reduce((sum, r) => sum + r.amount * 100, 0);
  assert.equal(Math.round(BILL_DEMO_ACCOUNT.totalDue * 100 - refunds), Math.round(BILL_DEMO_ACCOUNT.totalAfterCorrections * 100));
});

test('page-1 categories and page-2 section subtotals add up', () => {
  const inCategory = (c: (typeof BILL_DEMO_CATEGORIES)[number]) => (l: BillDemoLine) =>
    ('sections' in c && (c.sections as readonly string[]).includes(l.section)) || ('codes' in c && (c.codes as readonly string[]).includes(l.code));
  let total = 0;
  for (const category of BILL_DEMO_CATEGORIES) {
    const sum = cents(BILL_DEMO_CURRENT_LINES.filter(inCategory(category)));
    assert.equal(sum, Math.round(category.amount * 100), category.label);
    assert.ok(html.includes(money(category.amount)), `bill shows ${category.label}`);
    total += sum;
  }
  assert.equal(total, Math.round(BILL_DEMO_ACCOUNT.totalDue * 100), 'every line is in exactly one category');
  for (const section of Object.keys(BILL_DEMO_SECTIONS)) {
    const subtotal = cents(BILL_DEMO_CURRENT_LINES.filter((l) => l.section === section)) / 100;
    assert.ok(html.includes(money(subtotal)), `bill shows the ${section} subtotal ${money(subtotal)}`);
  }
});

test('prorated charges match the days on the bill', () => {
  assert.equal(line(2).amount, Math.round(70 * 22 / 30 * 100) / 100, 'Line 2 at the additional-line price for 22 of 30 days');
  assert.equal(line(3).amount, -Math.round(15 * 19 / 30 * 100) / 100, 'loyalty discount for 19 of 30 days');
});

test('the three expected mistakes are what the database rules look for', () => {
  const [duplicate, thirdParty, lateFee] = BILL_DEMO_EXPECTED.refundable;
  const dup = line(duplicate.lineNo);
  assert.ok(BILL_DEMO_CURRENT_LINES.some((l) => l.code === dup.code && l.deviceId === dup.deviceId && l.lineNo < dup.lineNo), 'duplicate has an earlier line');
  assert.equal(dup.amount, duplicate.amount);
  assert.equal(line(thirdParty.lineNo).code, 'THIRD_PARTY');
  assert.equal(line(thirdParty.lineNo).amount, thirdParty.amount);
  assert.ok(sql.includes("9.99, '2026-11-21', 'not_confirmed'"), 'the third-party purchase is unconfirmed');
  assert.equal(line(lateFee.lineNo).code, 'LATE_FEE');
  // Legitimate look-alikes that must not be credited.
  assert.equal(BILL_DEMO_CURRENT_LINES.filter((l) => l.code === 'INTL_DAY').length, 2, 'two day passes on different dates');
  assert.ok(BILL_DEMO_CURRENT_LINES.filter((l) => l.code === 'INTL_DAY').every((l) => !l.deviceId), 'day passes are not device charges');
});

test('the printable bill and the seed migration carry the same numbers', () => {
  for (const l of BILL_DEMO_CURRENT_LINES) {
    assert.ok(html.includes(money(l.amount)), `bill shows ${money(l.amount)}`);
    assert.ok(html.includes(l.description.replace(/&/g, '&amp;')), `bill shows "${l.description}"`);
    assert.ok(sql.includes(`(v_curr, ${l.lineNo}, '${l.section}', '${l.code}', '${l.description}'`), `seed has line ${l.lineNo}`);
  }
  for (const l of BILL_DEMO_PREVIOUS_LINES) {
    assert.ok(sql.includes(`(v_prev, ${l.lineNo}, '${l.section}', '${l.code}', '${l.description}'`), `seed has previous line ${l.lineNo}`);
  }
  for (const heading of Object.values(BILL_DEMO_SECTIONS)) {
    assert.ok(html.includes(heading.replace(/&/g, '&amp;')), `bill has section "${heading}"`);
  }
  assert.ok(html.includes(BILL_DEMO_ACCOUNT.reference));
  assert.ok(html.includes(money(BILL_DEMO_ACCOUNT.totalDue)));
  assert.ok(html.includes(money(BILL_DEMO_ACCOUNT.previousTotal)));
  assert.ok(sql.includes(`'${BILL_DEMO_ACCOUNT.statementNumber}'`) && sql.includes(`${BILL_DEMO_ACCOUNT.totalDue.toFixed(2)})`));
  assert.ok(original.includes(`'${BILL_DEMO_ACCOUNT.reference}'`) && original.includes(`'${BILL_DEMO_ACCOUNT.serviceZip}'`));
});

test('the agent uses the shared instructions and persona, and its tools stay attached', () => {
  assert.ok(sql.includes(BILL_DEMO_INSTRUCTIONS), 'migration instructions match shared/bill-demo.ts');
  assert.ok(sql.includes(BILL_DEMO_PERSONA), 'migration persona matches shared/bill-demo.ts');
  assert.match(BILL_DEMO_INSTRUCTIONS, /Greet them warmly/);
  for (const tool of BILL_DEMO_TOOLS) {
    assert.ok(original.includes(`'${tool.name}', 'client'`), `${tool.name} is attached to the agent`);
  }
  const reasons = (BILL_DEMO_TOOLS[1].parameters.properties.reason.enum as readonly string[]);
  for (const reason of reasons) assert.ok(sql.includes(`reason = '${reason}'`), `database handles ${reason}`);
});

test('the recommended plan is cheaper for two lines', () => {
  const { betterPlan } = BILL_DEMO_EXPECTED;
  assert.equal(betterPlan.monthlyForTwoLines, 70 + 50);
  assert.equal(betterPlan.withAutopay, 70 + 50 - 5 * 2);
  assert.equal(betterPlan.currentForTwoLines, 95 + 70);
});

test('the ZIP is redacted from logged tool arguments', () => {
  assert.deepEqual(
    redactBillDemoParams({ account_reference: 'HM-48217', service_zip: '94107' }),
    { account_reference: 'HM-48217', service_zip: '[redacted]' }
  );
});
