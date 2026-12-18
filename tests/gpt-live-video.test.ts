import test from 'node:test';
import assert from 'node:assert/strict';
import { GPTLiveVideoController } from '../src/lib/gpt-live-video.ts';

function fakeTrack(label: string) {
  return { label, stopped: false, contentHint: '', onended: null as null | (() => void), stop() { this.stopped = true; } };
}

type FakeTrack = ReturnType<typeof fakeTrack>;

function setup(options: { denyCamera?: boolean; cancelScreen?: boolean } = {}) {
  const attached: Array<string | null> = [];
  const notes: string[] = [];
  const sender = { async replaceTrack(track: FakeTrack | null) { attached.push(track?.label ?? null); } };
  const pc = { addTransceiver: () => ({ sender }) } as unknown as RTCPeerConnection;
  const denied = (name: string) => Object.assign(new Error(name), { name });
  const stream = (track: FakeTrack) => ({ getVideoTracks: () => [track], getTracks: () => [track] });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia() { if (options.denyCamera) throw denied('NotAllowedError'); return stream(fakeTrack('camera')); },
        async getDisplayMedia() { if (options.cancelScreen) throw denied('NotAllowedError'); return stream(fakeTrack('screen')); },
        async enumerateDevices() { return [{ kind: 'videoinput' }]; }
      }
    }
  });
  const video = new GPTLiveVideoController((text) => notes.push(text));
  video.attach(pc);
  return { video, attached, notes };
}

test('camera and screen share take turns on one sender and tell the model', async () => {
  const { video, attached, notes } = setup();
  await video.setCameraEnabled(true);
  assert.equal(video.getState().status, 'live');
  assert.equal(video.getState().source, 'camera');
  await video.setScreenShareEnabled(true);
  assert.equal(video.getState().source, 'screen');
  await video.setScreenShareEnabled(false);
  assert.equal(video.getState().status, 'off');
  assert.deepEqual(attached, ['camera', 'screen', null]);
  assert.equal(notes.length, 3);
  assert.match(notes[2], /stopped sharing their screen/);
});

test('a failed switch keeps showing the source the model still sees', async () => {
  const { video, attached } = setup({ denyCamera: true });
  await video.setScreenShareEnabled(true);
  await video.setCameraEnabled(true);
  assert.equal(video.getState().status, 'live');
  assert.equal(video.getState().source, 'screen');
  assert.deepEqual(attached, ['screen']);
});

test('a cancelled screen picker with nothing live leaves video off, not in error', async () => {
  const { video } = setup({ cancelScreen: true });
  await video.setScreenShareEnabled(true);
  assert.equal(video.getState().status, 'off');
  assert.equal(video.getState().error, null);
});

test('detach stops capture when the call ends', async () => {
  const { video } = setup();
  await video.setCameraEnabled(true);
  video.detach();
  assert.equal(video.getState().status, 'off');
  assert.equal(video.getState().stream, null);
});
