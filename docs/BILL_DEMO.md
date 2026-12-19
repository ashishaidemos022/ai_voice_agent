# "Why is my bill so high?" — GPT-Live 1.2 + GPT-6.3 Astra video demo

The caller holds up a printed phone bill on camera. The agent reads it, finds the two mistakes, credits them and suggests a cheaper plan.

- **Agent:** **Bill Help Desk · GPT-Live 1.2 + Astra**, seeded for every workspace user.
- **Models:** GPT-Live 1.2 handles the conversation (voice `gleam`, `speech_eagerness: low`, so it doesn't talk over someone holding up paper). GPT-6.3 Astra is the delegated backend.
- **Data:** the carrier (Harbor Mobile) and the customer are fictional, and all data is synthetic.

## The bill

Print `public/demos/harbor-mobile-bill.html`, or open `/demos/harbor-mobile-bill.html` in the running app and click **Print bill**.

| | |
|---|---|
| Account | **HM-48217** (Jordan Ellis), service ZIP **94107** |
| Last month | $100.00 |
| This month | **$154.69**, up $54.69 |

| Line | Charge | Amount | Correct? |
|---|---|---|---|
| 2 | Loyalty discount ended Nov 30, prorated 19/30 | –$9.50 (was –$15.00) | Correct; next month it is $0 |
| 3 / 4 | Router rental RT-5521, **twice** | $12.99 + $12.99 | **Line 4 is a duplicate**, credit $12.99 |
| 5 | Late payment fee | $10.00 | **Mistake**: the payment was made at 11:52 PM Pacific on the due date (Dec 2) and posted Dec 3. Credit $10.00 |
| 6 / 7 | Mexico day passes, Nov 28 and 29 | $24.00 | Correct (the customer traveled) |
| 8 | Taxes | $9.21 (was $7.01) | Correct; it rises with the charges |

- **After both credits:** $131.70.
- **Better plan:** the customer averages 9.4 GB of data and 0.4 GB of hotspot, so Unlimited Essentials at $70, or $65 with AutoPay, fits. That is $30 a month less than Unlimited Plus with no promotion.

## How it decides

| Tool | Database function | What it does |
|---|---|---|
| `review_bill` | `bill_demo_review` | Checks the account number and ZIP, then returns both statements, payment timestamps, promotions, devices, usage, the plan catalog and the billing policy. **No findings are precomputed**: Astra works them out. |
| `issue_bill_credit` | `bill_demo_issue_credit` | **The database decides** whether a line qualifies and sets the amount. A duplicate must repeat an earlier line for the same device in the same period. A late fee qualifies only if the payment was initiated by the due date in Pacific time. One credit per line; repeat requests return `already_credited`. |
| `schedule_plan_change` | `bill_demo_schedule_plan_change` | Records the plan change, and AutoPay if chosen, for the next cycle. |

Credits and plan changes are stored per user. Before each run, clear them, or the agent answers "already credited". In the Supabase SQL editor, which has no signed-in user, run:

```sql
delete from public.va_bill_demo_credits;
delete from public.va_bill_demo_plan_changes;
```

This clears it for every user. From a signed-in app session, `supabase.rpc('bill_demo_reset')` clears only your own.

## How video reaches the models

- GPT-Live 1.2 watches the camera directly.
- On each delegation, GPT-Live 1.2 sends up to **8 sampled camera frames** to the Responses backend, per OpenAI's delegation guide. So Astra can look at the bill too. The frames count as input tokens and add latency.
- The docs don't say whether screen-share frames are forwarded, so use the **camera with paper** rather than a screen share.

## Demo script (about 90 seconds)

1. Start a call with the agent and turn the camera on. Say: *"Hi, my phone bill jumped this month."* Video alone doesn't prompt a reply; the caller has to speak.
2. Hold the top half of the bill close and flat when asked, and **keep it in view while you say the ZIP**, because the frames Astra sees are sampled when GPT-Live hands off. The agent reads back **HM-48217** and **$154.69** and asks for the ZIP. Say *"94107."*
3. Wait through "one moment" while Astra reviews the bill. The agent explains the changes, biggest first, and calls out the duplicate router charge and the late fee.
4. It credits both, and the tool feed shows `issue_bill_credit` twice. The new balance is **$131.70**.
5. Point at line 6 and ask *"What's this one?"* The agent says it is the Mexico day pass from Nov 28.
6. It suggests Unlimited Essentials with AutoPay at $65. Say *"Yes, do it."* The agent replies: *"…starts on January 12 at $65.00 a month."*

**Tips:** use bright, even light and no glare on the paper. Hold the bill still for a second when asked. If the agent misreads a digit, the read-back step catches it.
