import { useCallback, useEffect, useState } from 'react';
import { GeminiLiveAdapter, type GeminiCameraState } from '../lib/voice-adapters/gemini-live-adapter';

export interface GeminiCameraControls {
  state: GeminiCameraState;
  toggle: () => void;
  flip: () => void;
}

/**
 * Follows the camera of the active Gemini Live call. Returns null when the current call is not
 * Gemini, so callers can render the camera tile only where Gemini can actually see.
 */
export function useGeminiCamera(getAdapter: () => unknown, isConnected: boolean): GeminiCameraControls | null {
  const [adapter, setAdapter] = useState<GeminiLiveAdapter | null>(null);
  const [state, setState] = useState<GeminiCameraState | null>(null);

  useEffect(() => {
    const current = getAdapter();
    setAdapter(isConnected && current instanceof GeminiLiveAdapter ? current : null);
  }, [getAdapter, isConnected]);

  useEffect(() => {
    if (!adapter) {
      setState(null);
      return;
    }
    return adapter.subscribeCamera(setState);
  }, [adapter]);

  const toggle = useCallback(() => {
    if (!adapter) return;
    const on = adapter.getCameraState().status === 'live' || adapter.getCameraState().status === 'starting';
    void adapter.setCameraEnabled(!on);
  }, [adapter]);

  const flip = useCallback(() => {
    if (adapter) void adapter.switchCamera();
  }, [adapter]);

  if (!adapter || !state) return null;
  return { state, toggle, flip };
}
