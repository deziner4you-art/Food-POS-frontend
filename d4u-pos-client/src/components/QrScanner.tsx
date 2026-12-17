import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { X } from 'lucide-react';

interface Props {
  onResult: (text: string) => void;
  onClose: () => void;
}

/**
 * Camera QR scanner for coupon redemption. Decodes frames with jsQR (works in
 * every browser, no BarcodeDetector needed). If the camera is unavailable or
 * denied the cashier is told to type the code or use a USB scanner -- those
 * behave like a keyboard and work in the coupon text box directly.
 */
export default function QrScanner({ onResult, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let done = false;

    const tick = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (done || !video || !canvas) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (hit?.data) {
            done = true;
            onResult(hit.data);
            return;
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser cannot open the camera (needs HTTPS). Type the code or use a barcode scanner instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (done) { stream.getTracks().forEach(t => t.stop()); return; }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
          raf = requestAnimationFrame(tick);
        }
      } catch {
        setError('Camera access was blocked or no camera was found. Type the code or use a barcode scanner instead.');
      }
    })();

    return () => {
      done = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach(t => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10050, background: 'rgba(2,6,23,0.96)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 420, background: '#0f172a', border: '1px solid #1e293b', borderRadius: 12, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <span style={{ color: 'white', fontWeight: 700 }}>Scan coupon QR code</span>
          <X size={20} style={{ cursor: 'pointer', color: '#94a3b8' }} onClick={onClose} />
        </div>
        {error ? (
          <p style={{ color: '#fca5a5', fontSize: '0.9rem', margin: '12px 0' }}>{error}</p>
        ) : (
          <div style={{ position: 'relative' }}>
            <video ref={videoRef} playsInline muted style={{ width: '100%', borderRadius: 8, background: '#000' }} />
            <div style={{ position: 'absolute', inset: '15%', border: '3px solid #4edea3', borderRadius: 12, pointerEvents: 'none' }} />
          </div>
        )}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
        <button onClick={onClose} style={{ marginTop: 12, width: '100%', padding: 12, background: '#1e293b', border: '1px solid #334155', borderRadius: 8, color: 'white', fontWeight: 700, cursor: 'pointer' }}>
          {error ? 'Close' : 'Cancel — type the code instead'}
        </button>
      </div>
    </div>
  );
}
