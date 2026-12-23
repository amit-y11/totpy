// Reads QR codes from the device camera. Frames are decoded locally and never stored.

import { findAccountLink } from './qr.ts';

const SCAN_INTERVAL_MS = 150;

/**
 * Whether the camera can be used without asking. Chrome does not show its camera prompt in
 * toolbar popups, so the first request has to come from a tab.
 */
export async function cameraAllowed(): Promise<boolean> {
  const { state } = await navigator.permissions.query({ name: 'camera' });
  return state === 'granted';
}

async function openCamera(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        // The rear camera on tablets and convertibles; ignored where there is only one.
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') {
      throw new Error(
        'Camera access is blocked. Allow it for Totpy from the icon in the address bar, and for Chrome in your system’s privacy settings.',
      );
    }
    if (name === 'NotFoundError') throw new Error('No camera found');
    if (name === 'NotReadableError') {
      throw new Error('The camera could not be started. Another app may be using it.');
    }
    throw err;
  }
}

/**
 * Shows the camera in `video` until a 2FA QR code comes into view, and returns its link.
 * The camera is turned off when this settles or `signal` aborts.
 */
export async function readCameraQr(video: HTMLVideoElement, signal: AbortSignal): Promise<string> {
  const stream = await openCamera();
  const [track] = stream.getVideoTracks();
  const stop = () => track?.stop();
  signal.addEventListener('abort', stop);
  try {
    signal.throwIfAborted();
    // Webcams face the user, who expects a mirror. Only the preview is flipped.
    video.classList.toggle('mirrored', track?.getSettings().facingMode !== 'environment');
    video.srcObject = stream;
    await video.play();
    for (;;) {
      const frame = await createImageBitmap(video);
      const link = await findAccountLink(frame).finally(() => frame.close());
      signal.throwIfAborted();
      if (link) return link;
      if (track?.readyState !== 'live') throw new Error('The camera was disconnected');
      await new Promise((resolve) => setTimeout(resolve, SCAN_INTERVAL_MS));
    }
  } finally {
    stop();
    signal.removeEventListener('abort', stop);
    if (video.srcObject === stream) video.srcObject = null;
  }
}
