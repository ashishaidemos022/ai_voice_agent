import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Eye, Loader2, MonitorUp, MonitorX, Sparkles, SwitchCamera, Video, VideoOff } from 'lucide-react';
import type { AgentState } from '../../lib/realtime-client';
import type { GeminiCameraControls } from '../../hooks/useGeminiCamera';

interface GeminiCameraStageProps {
  camera: GeminiCameraControls;
  agentState: AgentState;
  /** What Gemini is saying right now, shown as a caption over the video. */
  caption?: string;
  /** Fill the parent's height instead of keeping a 16:9 box. */
  fill?: boolean;
}

const ringByState: Partial<Record<AgentState, string>> = {
  speaking: 'ring-cyan-300/70 shadow-[0_0_40px_-8px_rgba(34,211,238,0.6)]',
  thinking: 'ring-violet-300/60 shadow-[0_0_40px_-10px_rgba(167,139,250,0.55)]',
  listening: 'ring-emerald-300/50'
};

const stateChip = (name: string): Partial<Record<AgentState, { label: string; tone: string }>> => ({
  speaking: { label: `${name} is speaking`, tone: 'bg-cyan-400/15 text-cyan-100 border-cyan-300/30' },
  thinking: { label: `${name} is thinking`, tone: 'bg-violet-400/15 text-violet-100 border-violet-300/30' },
  listening: { label: 'Listening', tone: 'bg-emerald-400/15 text-emerald-100 border-emerald-300/30' }
});

/** Keeps the last ~2 lines of a running caption so it never covers the picture. */
function tailCaption(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(-max);
  const space = cut.indexOf(' ');
  return `…${space > 0 ? cut.slice(space + 1) : cut}`;
}

export function GeminiCameraStage({ camera, agentState, caption, fill = false }: GeminiCameraStageProps) {
  const { state, toggle, flip, toggleScreen } = camera;
  const name = state.provider === 'gpt-live' ? 'GPT-Live' : 'Gemini';
  const sharingScreen = state.source === 'screen';
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== state.stream) video.srcObject = state.stream;
    if (state.stream) void video.play().catch(() => undefined);
  }, [state.stream]);

  const live = state.status === 'live' && Boolean(state.stream);
  // A selfie view is mirrored, except for document agents, where the card text must read correctly.
  const mirrored = !sharingScreen && state.facingMode === 'user' && !state.documentMode;
  const chip = stateChip(name)[agentState];
  const captionText = caption ? tailCaption(caption) : '';

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border border-white/10 bg-black ring-2 ring-transparent transition-all duration-300 ${fill ? 'h-full' : ''} ${live ? ringByState[agentState] ?? '' : ''}`}
      aria-label={`${sharingScreen ? 'Screen' : 'Camera view'} shared with ${name}`}
    >
      <div className={`relative w-full ${fill ? 'h-full' : 'aspect-video max-h-[420px]'}`}>
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          className={`absolute inset-0 h-full w-full ${sharingScreen ? 'object-contain' : 'object-cover'} transition-opacity duration-300 ${live ? 'opacity-100' : 'opacity-0'} ${mirrored ? '-scale-x-100' : ''}`}
        />

        {!live && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_50%_40%,rgba(34,211,238,0.10),transparent_60%)] px-6 text-center">
            {state.status === 'starting' ? (
              <>
                <Loader2 className="h-7 w-7 animate-spin text-cyan-200" />
                <p className="text-sm text-white/70">{sharingScreen ? 'Choose a screen or window…' : 'Opening camera…'}</p>
              </>
            ) : (
              <>
                <div className="flex h-12 w-12 items-center justify-center rounded-full border border-white/10 bg-white/5">
                  <VideoOff className="h-5 w-5 text-white/60" />
                </div>
                <div>
                  <p className="text-sm font-medium text-white">
                    {state.status === 'error' ? 'Camera unavailable' : 'Camera is off'}
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-white/50">
                    {state.status === 'error'
                      ? state.error
                      : state.proactive
                        ? `${name} can only hear you. Turn the camera on and it can see, and comment on, what is in view.`
                        : toggleScreen
                          ? `${name} can only hear you. Turn the camera on or share your screen to show it something.`
                          : `${name} can only hear you. Turn the camera on to show it something.`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggle}
                  className="mt-1 inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-lg transition hover:bg-cyan-400"
                >
                  <Video className="h-4 w-4" />
                  {state.status === 'error' ? 'Try again' : 'Turn on camera'}
                </button>
                {toggleScreen && (
                  <button
                    type="button"
                    onClick={toggleScreen}
                    className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                  >
                    <MonitorUp className="h-4 w-4" />
                    Share screen
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {live && (
          <>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/60 to-transparent" />
            <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur">
                <span className="relative flex h-2 w-2">
                  {/* Re-keyed on every frame so the dot pulses each time Gemini receives one (GPT-Live streams a WebRTC track, so its dot stays still). */}
                  <motion.span
                    key={state.framesSent}
                    initial={{ scale: 1, opacity: 0.9 }}
                    animate={{ scale: 2.6, opacity: 0 }}
                    transition={{ duration: 0.8 }}
                    className="absolute inline-flex h-full w-full rounded-full bg-rose-400"
                  />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500" />
                </span>
                <Eye className="h-3.5 w-3.5" />
                {name} sees this
              </span>
              {state.provider === 'gpt-live' ? (
                <span className="rounded-full border border-white/10 bg-black/40 px-2 py-1 text-[10px] text-white/70 backdrop-blur">
                  {sharingScreen ? 'Screen share' : 'Camera'} · WebRTC video
                </span>
              ) : (
                <span className="rounded-full border border-white/10 bg-black/40 px-2 py-1 text-[10px] tabular-nums text-white/70 backdrop-blur">
                  1 fps · {state.framesSent.toLocaleString()} {state.framesSent === 1 ? 'frame' : 'frames'}
                </span>
              )}
              {state.proactive && (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-amber-300/30 bg-amber-400/15 px-2 py-1 text-[10px] font-medium text-amber-100 backdrop-blur"
                  title="Gemini may speak up about what it sees without being asked"
                >
                  <Sparkles className="h-3 w-3" />
                  Proactive
                </span>
              )}
            </div>

            {chip && (
              <span className={`absolute right-3 top-3 rounded-full border px-2.5 py-1 text-[10px] font-medium backdrop-blur ${chip.tone}`}>
                {chip.label}
              </span>
            )}

            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/75 to-transparent" />
            <AnimatePresence>
              {captionText && agentState === 'speaking' && (
                // Centred with inset-x-0 + mx-auto, not a translate: the y animation sets an inline
                // transform that would cancel -translate-x-1/2 and push the caption off the edge.
                <motion.p
                  key="caption"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-x-0 bottom-14 mx-auto w-[min(90%,640px)] whitespace-normal break-words rounded-lg bg-black/55 px-3 py-1.5 text-center text-sm leading-snug text-white backdrop-blur"
                  aria-live="polite"
                >
                  {captionText}
                </motion.p>
              )}
            </AnimatePresence>
          </>
        )}

        {(live || state.status === 'starting') && (
          <div className="absolute bottom-3 right-3 flex items-center gap-2">
            {state.canSwitch && !sharingScreen && (
              <button
                type="button"
                onClick={flip}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur transition hover:bg-black/70"
                aria-label="Switch camera"
                title="Switch camera"
              >
                <SwitchCamera className="h-4 w-4" />
              </button>
            )}
            {toggleScreen && !sharingScreen && (
              <button
                type="button"
                onClick={toggleScreen}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur transition hover:bg-black/70"
                aria-label="Share screen instead"
                title="Share screen instead"
              >
                <MonitorUp className="h-4 w-4" />
              </button>
            )}
            {toggleScreen && sharingScreen && (
              <button
                type="button"
                onClick={toggle}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur transition hover:bg-black/70"
                aria-label="Use camera instead"
                title="Use camera instead"
              >
                <Video className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={sharingScreen && toggleScreen ? toggleScreen : toggle}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 text-xs font-semibold text-white backdrop-blur transition hover:bg-rose-500/80"
              aria-label={sharingScreen ? 'Stop sharing screen' : 'Turn camera off'}
            >
              {sharingScreen ? <MonitorX className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
              {sharingScreen ? 'Stop sharing' : 'Stop camera'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
