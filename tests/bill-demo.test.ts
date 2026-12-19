import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BILL_DEMO_ACCOUNT,
  BILL_DEMO_CURRENT_LINES,
  BILL_DEMO_EXPECTED,
  BILL_DEMO_INSTRUCTIONS,
  BILL_DEMO_PERSONA,
  BILL_DEMO_PREVIOUS_LINES,
  BILL_DEMO_TOOLS,
  redactBillDemoParams
} from '../shared/bill-demo.ts';

const cents = (lines: { amount: number }[]) => Math.round(lines.reduce((sum, line) => sum + line.amount * 100, 0));
const money = (amount: number) => `${amount < 0 ? '–' : ''}$${Math.abs(amount).toFixed(2)}`;
const html = readFileSync(new URL('../public/demos/harbor-mobile-bill.html', import.meta.url), 'utf8');
const sql = readFileSync(new URL('../supabase/migrations/20261219120000_add_bill_explainer_demo.sql', import.meta.url), 'utf8');

test('statement lines add up to the printed totals', () => {
  assert.equal(cents(BILL_DEMO_PREVIOUS_LINES), BILL_DEMO_ACCOUNT.previousTotal * 100);
  assert.equal(cents(BILL_DEMO_CURRENT_LINES), Math.round(BILL_DEMO_ACCOUNT.totalDue * 100));
});

test('the prorated promotion matches 19 of 30 days', () => {
  const promo = BILL_DEMO_CURRENT_LINES.find((line) => line.code === 'PROMO')!;
  assert.equal(promo.amount, -Math.round((15 * 19 / 30) * 100) / 100);
});

test('the expected mistakes are a duplicate router line and the late fee', () => {
  const [duplicate, lateFee] = BILL_DEMO_EXPECTED.refundable;
  const dupLine = BILL_DEMO_CURRENT_LINES.find((line) => line.lineNo === duplicate.lineNo)!;
  const original = BILL_DEMO_CURRENT_LINES.find((line) =>
    line.code === dupLine.code && line.deviceId === dupLine.deviceId && line.lineNo < dupLine.lineNo);
  assert.ok(original, 'duplicate has an earlier line for the same device');
  assert.equal(dupLine.amount, duplicate.amount);
  assert.equal(BILL_DEMO_CURRENT_LINES.find((line) => line.lineNo === lateFee.lineNo)!.code, 'LATE_FEE');
});

test('the printable bill and the seed migration carry the same numbers', () => {
  for (const line of BILL_DEMO_CURRENT_LINES) {
    assert.ok(html.includes(money(line.amount)), `bill shows ${money(line.amount)}`);
    assert.ok(sql.includes(`(v_curr, ${line.lineNo}, '${line.code}', '${line.description}'`), `seed has line ${line.lineNo}`);
  }
  for (const line of BILL_DEMO_PREVIOUS_LINES) {
    assert.ok(sql.includes(`(v_prev, ${line.lineNo}, '${line.code}', '${line.description}'`), `seed has previous line ${line.lineNo}`);
  }
  assert.ok(html.includes(BILL_DEMO_ACCOUNT.reference));
  assert.ok(html.includes(money(BILL_DEMO_ACCOUNT.totalDue)));
  assert.ok(sql.includes(`'${BILL_DEMO_ACCOUNT.reference}'`) && sql.includes(`'${BILL_DEMO_ACCOUNT.serviceZip}'`));
});

test('the seeded agent uses the shared instructions and persona', () => {
  assert.ok(sql.includes(BILL_DEMO_INSTRUCTIONS), 'migration instructions match shared/bill-demo.ts');
  assert.ok(sql.includes(BILL_DEMO_PERSONA), 'migration persona matches shared/bill-demo.ts');
  for (const tool of BILL_DEMO_TOOLS) {
    assert.ok(sql.includes(`'${tool.name}', 'client'`), `${tool.name} is attached to the agent`);
  }
});

test('the ZIP is redacted from logged tool arguments', () => {
  assert.deepEqual(
    redactBillDemoParams({ account_reference: 'HM-48217', service_zip: '94107' }),
    { account_reference: 'HM-48217', service_zip: '[redacted]' }
  );
});
