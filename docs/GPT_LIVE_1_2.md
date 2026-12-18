# GPT-Live 1.2 (live video)

OpenAI released GPT-Live 1.2 on Dec 18, 2026. It adds live video (camera or screen share), `speech_eagerness`, and more voices. In the app it is a model option of the OpenAI voice provider: Settings → OpenAI voice model → **GPT-Live 1.2 · full duplex + live video**. Agents saved with `gpt-live-1` stay on GPT-Live 1, and nothing about them changes.

## Session (`shared/gpt-live.ts`, `realtime-session` edge function)

- `model` comes from the agent (`gpt-live-1.2` or `gpt-live-1`).
- `speech_eagerness` (`low`, `medium` or `high`) comes from `va_agent_configs.voice_provider_config.speech_eagerness`. It is sent only for 1.2, and only when set; OpenAI's default is `medium`. It is fixed for the length of a session, so a change applies to the next call.
- Voices: 1.2 agents can use the 38-voice table plus `marin`. `gpt-live-1` agents keep the original 12, because the docs don't say whether the new voices work on 1.
- 1.2 sessions get a short video guideline added to their instructions.

## Video (`src/lib/gpt-live-video.ts`)

- Video is a WebRTC track, not image frames. For 1.2 agents the offer gets one `sendonly` video transceiver, with H.264 put first via `setCodecPreferences`.
- After `session.started`, the camera (`getUserMedia`) or the screen (`getDisplayMedia`) is attached with `sender.replaceTrack(track)`. Turning it off calls `replaceTrack(null)`. The camera and the screen share use the same sender, so only one can be on at a time. The mic track is never touched.
- When sharing starts or stops, the model is told with `session.instructions.append`. Note that only mic speech wakes the session; video alone does not prompt a reply.
- The camera tile (`GeminiCameraStage`) and the call bar show Camera and Share screen controls for 1.2 calls.

## Pricing

- $0.05 per minute of active audio.
- $0.07 per minute while video is shared.
- $0.02 per minute on standby.

Voice receipts bill audio minutes only; video time is not tracked yet.
