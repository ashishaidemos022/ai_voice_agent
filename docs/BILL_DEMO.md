# "Why is my bill so high?" — GPT-Live 1.2 + GPT-6.3 Astra video demo

The caller holds a deliberately complicated two-page phone bill up to the camera. **Maya**, the agent, greets them, reads the bill, gives a tour of what each part means, finds the three mistakes, credits them and suggests a cheaper plan.

- **Agent:** **Bill Help Desk · GPT-Live 1.2 + Astra**, seeded for every workspace user. Maya is warm and expressive, keeps her turns short and checks in as she goes.
- **Models:** GPT-Live 1.2 handles the conversation (voice `gleam`, `speech_eagerness: low`, so it doesn't talk over someone holding up paper). GPT-6.3 Astra is the delegated backend.
- **Data:** the carrier (Harbor Mobile) and the customer are fictional, and all data is synthetic.

## The bill

Print `public/demos/harbor-mobile-bill.html` (two Letter pages), or open `/demos/harbor-mobile-bill.html` in the running app and click **Print bill**. `harbor-mobile-bill.pdf` sits next to it.

- **Page 1, summary:** total due, account summary, new charges in 7 categories with a bar, a "Messages for you" block in fine print with footnote marks, a usage table, payment history and a remittance stub.
- **Page 2, detail of charges:** 21 numbered lines in 6 sections (plans, Home Internet, Line 1 Jordan, Line 2 Sam, account charges, taxes and fees), each section with its subtotal, followed by footnotes.

| | |
|---|---|
| Account | **HM-48217** (Jordan Ellis), service ZIP **94107** |
| Last month | $193.00 (one line plus Home Internet) |
| This month | **$341.75**, up $148.75 |
| After the 3 credits | **$308.77** |

**What changed (all correct unless marked):**

| Line | Charge | Amount | Verdict |
|---|---|---|---|
| 2 | Line 2 (Sam) added Nov 20, prorated 22/30 of $70 | $51.33 | Correct; biggest driver |
| 13 | Activation fee, in store | $35.00 | Correct; waived only for online orders |
| 11 / 12 | Mexico day passes, Nov 28 and 29 | $24.00 | Correct (Jordan traveled) |
| 3 | Loyalty discount ended Nov 30, 19/30 | –$9.50 (was –$15.00) | Correct; $0 from next month |
| 6 / **7** | Router rental RT-5521, **twice** | $12.99 + $12.99 | **Line 7 is a duplicate**: credit $12.99 |
| **14** | TriviaTxt Premium (third party, Line 2) | $9.99 | **Mistake**: no double opt-in, the YES text was never answered. Credit $9.99 and block the merchant |
| **15** | Late payment fee | $10.00 | **Mistake**: paid 11:52 PM Pacific on the due date (Dec 2), posted Dec 3. Credit $10.00 |
| 16 | Courtesy credit from a Nov 15 call | –$5.00 | Correct |
| 17–21 | Taxes and fees | $14.62 (was $9.68) | Correct; the Regulatory Cost Recovery Fee is a Harbor fee of $1.99 per line, not a tax |

**Better plan:** two lines on Unlimited Plus cost $165 ($95 + $70). Their usage (9.4 GB and about 4 GB, little hotspot) fits Unlimited Essentials: $120 ($70 + $50), or **$110 with AutoPay** ($5 off per line). That is $55 a month less.

## How it decides

| Tool | Database function | What it does |
|---|---|---|
| `review_bill` | `bill_demo_review` | Checks the account number and ZIP, then returns the bill layout, both statements by section, payment timestamps, third-party purchases and their confirmation, promotions, devices, lines, usage, the plan catalog and the billing policy. **No findings are precomputed**: Astra works them out. |
| `issue_bill_credit` | `bill_demo_issue_credit` | **The database decides** whether a line qualifies and sets the amount. `duplicate_charge`: repeats an earlier line for the same device in the same period. `fee_waiver_on_time_payment`: a late fee where the payment was initiated by the due date in Pacific time. `unauthorized_third_party`: a third-party line with no confirmed purchase. One credit per line; repeat requests return `already_credited`. |
| `schedule_plan_change` | `bill_demo_schedule_plan_change` | Records the plan change for every phone line, and AutoPay if chosen, starting Jan 12. Prices it as first line + additional lines − AutoPay per line. |

The legitimate look-alikes are traps: the two day passes look like a duplicate but aren't device charges, and the activation fee looks like junk but is policy. The database refuses both.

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

## Demo script (about 3 minutes)

1. Start a call and turn the camera on. Say *"Hi!"* Video alone doesn't prompt a reply; you have to speak. Maya greets you: *"Hi there, I'm Maya from Harbor Mobile! I can see you just fine…"*
2. *"My phone bill nearly doubled and I can't make sense of it."* She asks you to hold page one flat and close.
3. Hold the top half of page 1 up. She reads back **HM-48217** and **$341.75** and asks for the ZIP. **Keep the bill in view** while you say *"94107"*, because the frames Astra sees are sampled when GPT-Live hands off.
4. Wait through "give me a second" while Astra reviews it. Maya tours the bill: page one is the summary by category, page two is every charge by section. Then the big picture: Sam's new line (prorated plan plus activation), the Mexico day passes and the loyalty discount ending explain most of the jump.
5. She flags the three mistakes (the duplicate router, the TriviaTxt subscription, the late fee) and asks *"Want me to take those off for you?"* Say yes. The tool feed shows `issue_bill_credit` three times, and the new balance is **$308.77**.
6. Hold up page 2, point at a line and ask *"What's line 18?"* She explains the Regulatory Cost Recovery Fee is a Harbor fee, not a tax. Try *"Can you take off the activation fee too?"* and she explains kindly why not.
7. She suggests Unlimited Essentials with AutoPay at **$110** for both lines. Say *"Yes, do it."* *"…Your 2 phone lines move to Unlimited Essentials with AutoPay on January 12, for $110.00 a month…"*

**Tips:** use bright, even light and no glare on the paper. Hold each page still for a second when asked. If the agent misreads a digit, the read-back step catches it.
