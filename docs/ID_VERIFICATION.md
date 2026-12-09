# Driver's-license verification agent (Gemini 4 Live + camera)

The **ID Verification Desk · Gemini 4 Live** agent checks a caller's physical driver's license on camera. It looks the license up in a registry table and checks it for signs of a fake.

## How it works

1. **Coaching on camera.** The agent coaches the caller on camera: front of the card flat, close and out of glare, then a slow tilt so it can look for the hologram.
2. **Reading the card.** Gemini reads the fields:
   - license number and issuing state;
   - name and date of birth;
   - issue and expiration dates;
   - the DD (document discriminator) code.

   Frames are sent at 1280 px with `mediaResolution: HIGH` (the agent's `video_quality: "high"`).
3. **Reporting.** Gemini calls `verify_drivers_license` with what it read, plus any visual red flags it saw, from a fixed list (`shared/id-verification.ts`).
4. **Deciding.** The database function `public.verify_drivers_license()` makes the decision. The model only reports what it saw.
5. **What comes back.** The function returns `verified`, `failed` or `retry`, plus a message the agent speaks. It never returns registry values or which field disagreed, so the agent cannot leak the correct data to someone guessing.

| Check | Result |
|---|---|
| License not in the registry, or name, date of birth, expiry or DD differ from it | retry once ("let me take one more careful look"), then failed if it happens again within 10 minutes (altered or fake card) |
| Registry status suspended, revoked, cancelled, reported lost or reported stolen | failed |
| Expired | failed ("appears to be expired") |
| Impossible or contradictory dates on the card | failed |
| Shown on a screen, printout or photocopy | failed ("physical card only") |
| Tampered photo, mismatched or misaligned fonts | failed |
| Glare, blur, partly hidden, no hologram seen, or no tilt yet | retry |
| 5 or more failed checks of the same license in 10 minutes | failed (anti-guessing lockout) |

Camera misreads such as O/0, I/1, B/8, S/5, Z/2 and G/6 still match. Spaces and dashes in license numbers are ignored.

The one re-read exists because a webcam can get a single character wrong even when Gemini is confident. Visual fake signs, registry status, expiry and impossible dates fail at once.

The camera preview is not mirrored for this agent (`video_quality: "high"`), so the card reads correctly on screen and in recordings.

### Greeting and other people on camera

The agent speaks first: `voice_provider_config.greet_on_connect` makes the app cue a warm greeting as soon as the call connects (only on a fresh connect, not after a resume). The voice is Sulafat ("warm").

Because proactive video is on, the agent keeps watching between turns. If a second person walks into the frame or speaks, it raises it with the caller ("I notice someone just joined you there. Is everything okay?"), asks the caller to have them step out of view, and waits for the caller to confirm before continuing. In live tests with generated webcam frames it reacted within about 10 seconds with the caller silent, and did not react while the caller was alone. It only verifies the person who started the call.

### Why this agent runs at MINIMAL thinking

Above MINIMAL, Gemini 4 Live tools are `NON_BLOCKING`: the model keeps talking while the check runs. In a live call that let it announce "verified" while the registry had returned "retry" (once before the result even arrived). At MINIMAL, `verify_drivers_license` is `BLOCKING`, so the model waits for the verdict. Live re-tests read every field correctly and spoke only the returned verdict. Keep `thinking_level` at `MINIMAL` for this agent.

The spoken verdict is still the model relaying the tool result. The record of truth is `va_id_verification_checks`.

### Clearing a lockout while testing

Five failed checks of one license within 10 minutes lock it, which can happen while you record takes. To clear it:

```sql
delete from public.va_id_verification_checks
where user_id = (select id from public.va_users where email = 'YOUR_LOGIN_EMAIL')
  and created_at > now() - interval '15 minutes';
```

## Add your own license

The registry only holds synthetic demo records, so a real card verifies only after you add it. In the Supabase SQL editor (Ashish_Retail project), run:

```sql
insert into public.va_dl_registry
  (user_id, issuing_state, license_number, first_name, last_name, date_of_birth, issue_date, expiration_date, document_discriminator)
values
  ((select id from public.va_users where email = 'YOUR_LOGIN_EMAIL'),
   'CA', 'YOUR_LICENSE_NUMBER', 'FIRST', 'LAST', 'YYYY-MM-DD', 'YYYY-MM-DD', 'YYYY-MM-DD', null);
```

- Enter names, numbers and dates exactly as printed.
- Leave `document_discriminator` null unless you need it. It is the smallest print on the card, and when set it must match too.
- Each user sees only their own rows (row-level security).

To demo a fake, try any of these:
- change one date in your row;
- show the card on your phone screen or as a printout;
- use a synthetic record that is expired (FL `R163-552-91-482-0`), reported stolen (WA `WDLHK7Q2P9LX`) or suspended (CA `B7712045`).

## Privacy

- No camera frames are stored.
- The audit table `va_id_verification_checks` keeps:
  - the outcome and reasons;
  - the visual flags;
  - the issuing state;
  - the license's last 4 characters only.
- The tool's arguments are redacted before they reach the on-screen tool feed, browser logs, `va_tool_executions` and evals. The license number is masked to its last 4, and names and dates show as `[redacted]`.
- The agent is told never to read the license number or date of birth aloud.

## What "detects a fake" covers, and what it does not

**It catches:**
- cards whose printed data disagrees with the issuing record;
- unknown, expired or flagged licenses;
- internally inconsistent cards;
- obvious presentation attacks: a card on a screen, a printout or a photocopy;
- visible tampering that Gemini can see on a webcam.

**It does not authenticate security features.** A 1 frame-per-second webcam view cannot verify holograms, UV ink, microprint or the PDF417 barcode. A high-quality counterfeit with correct registry data will pass. The registry is a stand-in table, not a live DMV or AAMVA DLDV connection.

Treat it as a demo of the workflow, not production identity proofing.
