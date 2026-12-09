# Gemini 4 Live and Gemini 4 Live Translate

Google announced both models on Dec 2, 2026 ([blog post](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/)). They run on the Gemini Live API (`v1beta`) and are built into the app in two places:

| Feature | Model | Where |
| --- | --- | --- |
| Voice agent provider | `gemini-4-live` | Settings → Voice provider → **Gemini 4 Live (direct)** |
| Conversation translation | `gemini-4-live-translate` | **Live Translation** → engine **Gemini 4 Live Translate** (default) |

One Google AI (Gemini) API key powers both. It is stored as provider `google` in `va_provider_keys` and saved from the Gemini section of the agent settings.

## Gemini 4 Live voice agents

Gemini 4 Live is a native-audio model. One session hears the caller, reasons, calls tools and speaks. There is no separate speech-to-text or text-to-speech stage.

Settings (in `va_agent_configs.voice_provider_config` unless noted):

| Setting | Field | Sent as |
| --- | --- | --- |
| Voice | `voice` column | `generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName` |
| Thinking level | `thinking_level` (`MINIMAL`, `LOW`, `MEDIUM` or `HIGH`) | `generationConfig.thinkingConfig.thinkingLevel` |
| Speech accent | `speech_language` (e.g. `en-IN`) | `generationConfig.speechConfig.languageCode` |
| Proactive video | `proactive_video` | `setup.proactivity { proactiveAudio: true, proactiveVideo: true }` |
| Turn detection | `turn_detection_*` columns | `realtimeInputConfig.automaticActivityDetection` |

### Voices

The picker loads the full preset catalogue (2,000+ voices) from `GET /v1beta/voices?type=prebuilt` through the edge function. If that call fails, it falls back to the 30 core voices.

### Tools

The agent's selected MCP, webhook and client tools become `functionDeclarations`, using `parametersJsonSchema`.
- At **minimal** thinking, tools are `BLOCKING`.
- Above minimal, tools are `NON_BLOCKING`, as Gemini 4 Live requires. Results go back without `scheduling`: Gemini 4 Live rejects that field ("Function response scheduling is not supported for this model", confirmed against the live API), and decides itself when to speak an async result.
- A turn ends on `serverContent.interactionStatus: IDLE`, not on `turnComplete`, because a turn can complete while asynchronous tool work is still running.

### Barge-in

`serverContent.interrupted` flushes playback, and the rest of that turn's audio is dropped.

### Mid-session context and workspace RAG

- RAG context and other system notes are sent as `contextUpdate.systemInstruction`, combined with the agent's own instructions. They are never sent as a spoken user turn.
- Agents in `guardrail` RAG mode get the same knowledge-base refusal sentence as the OpenAI path.
- Workspace RAG and policy routing cancel the native answer while the user's transcript is being published.
  - The adapter opens the model turn first, so that cancel mutes this turn.
  - After the knowledge arrives, `requestResponse` sends a one-line text nudge, and Gemini answers with the new context.
  - The cancelled turn's opening audio is dropped locally, because the Live API has no cancel message.

### Long sessions

- Sliding-window context compression is always on. It lifts the 15-minute audio cap and the 2-minute audio+video cap.
- On `goAway`, or on an unexpected drop, the adapter mints a new single-use token. It reconnects with the latest `sessionResumptionUpdate.newHandle`, and the conversation continues without the UI noticing.
- After more than 3 resumptions within 60 s, the adapter ends the call with an error instead of looping.

### Proactive video

### Camera view during a call

- During any Gemini Live call, the call screen shows a camera tile with a **Camera on/off** button next to **Mute**. Video works for every Gemini agent.
- The **Proactive video** setting only decides two things:
  - whether the camera opens on its own when the call starts;
  - whether Gemini may comment on what it sees without being asked.
- While the camera is on, it is sampled at 1 frame per second (640 px JPEG) and sent as `realtimeInput.video`. This raises cost.
- The tile shows:
  - a mirrored self-view;
  - a "Gemini sees this" dot that pulses on every frame sent, and a frame counter;
  - a ring and a chip showing whether Gemini is listening, thinking or speaking;
  - Gemini's live caption while it speaks;
  - flip (front/back) and stop buttons.
- Muting the mic does not stop the camera.
- An explicit camera-off holds until you turn it back on, and survives an automatic reconnect.
- A denied permission or a missing camera shows on the tile with a **Try again** button.

### Verified against the live API (2026-12-09)

- Ephemeral tokens on v1beta; constrained WebSocket accepted.
- Gemini 4 Live: audio reply in about 0.4–0.55 s, tool call and answer with the result (`interactionStatus` IN_PROGRESS → IDLE), `contextUpdate` switching the reply language.
- Gemini 4 Live Translate: English → Spanish audio with source and translated captions.

### Pricing

- Conversation receipts and the usage dashboard price Gemini calls from `usageMetadata`. The rates live in `GEMINI_LIVE_PRICING` in `shared/gemini-live.ts`.
- Paid-tier rates per 1M tokens, checked 2026-12-07:

  | Token type | Input | Output |
  |---|---|---|
  | Audio | $3.00 | $12.00 |
  | Text | $0.75 | $4.50 |
  | Image (camera) | $1.00 | — |

  - Thinking tokens are billed at the text output rate.
- Each `usageMetadata` message covers one model turn and splits tokens by modality (`promptTokensDetails` / `responseTokensDetails`).
  - Tokens the breakdown leaves out, such as the system instruction, are priced as text.
  - `thoughtsTokenCount` is priced as text output.
- Usage arrives in the same message as `turnComplete` and `interactionStatus: IDLE`, so the parser emits it first and it is counted on the right turn.
- Live Translate is priced separately: about $3.50 in and $21.00 out per 1M tokens. The Live Translation page does not show a cost yet.

### Known gaps

- **Turn-latency metrics:** the Gemini Developer API does not send server VAD edges (`voiceActivity` is Vertex-only), so "user stopped speaking" is taken from the first model output. Receipts and benchmarks therefore understate Gemini's response latency. When the server does send `voiceActivity`, the adapter uses it.
- **Cost:** see *Pricing* below.

### Not yet supported

- **Voice embeds:** `voice-ephemeral-key` rejects a Gemini preset with a clear error.
- **Shared-memory routed voice:** Gemini manages its own conversation, like ElevenLabs Agents and PersonaPlex.

## Gemini 4 Live Translate

- The Live Translation page runs one translate stream per direction, as it does with ElevenLabs. Each stream has its own `translationConfig.targetLanguageCode`, which is the listener's language.
- The **source language is auto-detected**, so each person picks only the language they want to hear. The language list is the model's 70+ documented targets, including variants such as `zh-Hans`, `zh-Hant`, `pt-BR` and `pt-PT`.
- Captions come from the transcriptions:
  - `inputTranscription` is the live source caption.
  - `outputTranscription` is the live translation caption.
  - Both become final captions on `turnComplete`, and also when the speaker hands over the floor (`audioStreamEnd`).
- Audio goes in as 16 kHz PCM16 in 100 ms chunks. Translated speech comes back at 24 kHz.
- **Repeat speech already in the target language** maps to `echoTargetLanguage`.
- Gemini preserves each speaker's voice. The voice you pick is the preset it uses otherwise.
- Translate does not support tools, thinking, text input or custom (`voice_…`) voices. The broker never sends them.

## Architecture

```
Browser ──POST functions/v1/gemini-live (Supabase JWT)──▶ edge fn `gemini-live`
        │   agent_token: agent must belong to the caller and use gemini_live
        │   translate_token: target language validated against the documented list
        │   voices: prebuilt catalogue
        │                      └─ POST v1beta/auth_tokens (x-goog-api-key, server-side only)
        ◀── { token: auth_tokens/…, ws_url, setup } ──
Browser ══ wss …/BidiGenerateContentConstrained?access_token=… ══▶ Gemini Live API
```

There is no proxy hop. The user's key never leaves the edge function. Each token:
- opens **one** session (`uses: 1`) and must be used within 2 minutes;
- locks every field the server built (`fieldMask`): model, voice, thinking, instructions, transcription, proactivity, translation target. A leaked token can only open the session the server approved.

The browser adds only `tools` and `sessionResumption` on top of that setup.

| File | Role |
| --- | --- |
| `shared/gemini-live.ts` | Models, voices, languages, setup builders, token body, field mask, message parsing and builders |
| `supabase/functions/gemini-live/index.ts` | Token broker and voice catalogue |
| `src/lib/gemini-live-client.ts` | Calls the broker |
| `src/lib/voice-adapters/gemini-live-adapter.ts` | `VoiceAdapter` for Gemini 4 Live (AudioManager capture and playback at 24 kHz) |
| `src/lib/gemini-translation-client.ts` | `GeminiTranslationStream`, same surface as the ElevenLabs `TranslationStream` |
| `supabase/migrations/20261209120000_add_gemini_live_voice_provider.sql` | Adds the `google` key provider and the `gemini_live` voice provider, and updates the key-ownership trigger |

## Deploy

1. Apply the migration (`supabase db push`, or run the SQL file).
2. Deploy the broker. It checks the user JWT itself, like `elevenlabs-translation`:
   ```sh
   supabase functions deploy gemini-live --no-verify-jwt
   supabase functions deploy voice-ephemeral-key   # Gemini embed guard
   ```
3. Deploy the web app. Pushing `main` does this.

No new secrets are needed. Each user's Google AI key is read from `va_provider_keys`.

Optional function env vars:

| Variable | Default |
| --- | --- |
| `GEMINI_API_BASE_URL` | `https://generativelanguage.googleapis.com` |
| `GEMINI_LIVE_API_VERSION` | `v1beta` (the docs list ephemeral tokens under v1beta; the SDK still warns v1alpha, so this switch is kept) |
| `GEMINI_WS_BASE_URL` | the API base URL with a `wss` scheme |

## Verify

- `npm run test:gemini-live` covers:
  - setup, token and field-mask building, matching what `@google/genai` serializes;
  - message parsing;
  - the adapter against a scripted Live API: transcripts, asynchronous tools, `interactionStatus`, barge-in, `goAway` resumption and a rejected setup;
  - the translate stream: chunking, live and final captions, floor handover and fatal close.
- `GEMINI_API_KEY=… npm run smoke:gemini-live -- --voice Kore --target hi` runs the real path end to end:
  1. Mints locked tokens.
  2. Has Gemini 4 Live speak a sentence.
  3. Feeds that speech into Gemini 4 Live Translate.
  4. Prints which transcription field carried the source and which carried the translation.
  5. Runs a `LOW` thinking session that makes a real tool call, sends a `toolResponse` and a `contextUpdate`, and prints `usageMetadata` over two turns, so you can see whether counts are per turn or cumulative.

  If `auth_tokens` returns 404 on v1beta, the script retries on v1alpha and says so. In that case, set `GEMINI_LIVE_API_VERSION=v1alpha` on the function.
