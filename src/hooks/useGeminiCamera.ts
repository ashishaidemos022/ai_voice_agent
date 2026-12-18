import { useCallback, useEffect, useState } from 'react';
import { GeminiLiveAdapter, type GeminiCameraState } from '../lib/voice-adapters/gemini-live-adapter';
import { RealtimeAPIClient } from '../lib/realtime-client';

export interface GeminiCameraControls {
  state: GeminiCameraState;
  toggle: () => void;
  flip: () => void;
  /** Present when the model can also watch a shared screen (GPT-Live 1.2). */
  toggleScreen?: () => void;
}

/** A voice session that can stream the caller's camera to the model. */
type CameraAdapter = Pick<GeminiLiveAdapter, 'getCameraState' | 'subscribeCamera' | 'setCameraEnabled' | 'switchCamera'> & {
  setScreenShareEnabled?: (enabled: boolean) => Promise<void>;
};

function cameraAdapterOf(current: unknown): CameraAdapter | null {
  if (current instanceof GeminiLiveAdapter) return current;
  if (current instanceof RealtimeAPIClient && current.supportsVideo()) return current;
  return null;
}

/**
 * Follows the camera of the active call when its model can see: Gemini Live, or GPT-Live 1.2
 * (camera and screen share). Returns null otherwise, so callers render the camera tile only where
 * the model can actually see.
 */
export function useGeminiCamera(getAdapter: () => unknown, isConnected: boolean): GeminiCameraControls | null {
  const [adapter, setAdapter] = useState<CameraAdapter | null>(null);
  const [state, setState] = useState<GeminiCameraState | null>(null);

  useEffect(() => {
    setAdapter(isConnected ? cameraAdapterOf(getAdapter()) : null);
  }, [getAdapter, isConnected]);

  useEffect(() => {
    if (!adapter) {
      setState(null);
      return;
    }
    return adapter.subscribeCamera(setState);
  }, [adapter]);

  const isOn = (source: 'camera' | 'screen') => {
    const current = adapter?.getCameraState();
    if (!current || (current.status !== 'live' && current.status !== 'starting')) return false;
    return (current.source ?? 'camera') === source;
  };

  const toggle = useCallback(() => {
    if (!adapter) return;
    void adapter.setCameraEnabled(!isOn('camera'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter]);

  const toggleScreen = useCallback(() => {
    if (!adapter?.setScreenShareEnabled) return;
    void adapter.setScreenShareEnabled(!isOn('screen'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter]);

  const flip = useCallback(() => {
    if (adapter) void adapter.switchCamera();
  }, [adapter]);

  if (!adapter || !state) return null;
  return {
    state,
    toggle,
    flip,
    ...(adapter.setScreenShareEnabled && state.canScreenShare ? { toggleScreen } : {})
  };
}
