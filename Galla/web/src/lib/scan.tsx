// Barcode scanning with the phone camera. Chrome on Android has a built-in reader; other browsers (iPhone Safari)
// load a small reader (zxing) from this site the first time. A USB / Bluetooth scanner gun needs none of this:
// it types the code into the search box and presses Enter.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Sheet } from './ui';

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code'];

async function makeDetector(): Promise<Detector> {
  const Native = (window as any).BarcodeDetector;
  if (Native) {
    try {
      const supported: string[] = await Native.getSupportedFormats();
      const formats = FORMATS.filter((f) => supported.includes(f));
      if (formats.length) return new Native({ formats });
    } catch {
      /* fall through to the bundled reader */
    }
  }
  const [{ BarcodeDetector, setZXingModuleOverrides }, wasm] = await Promise.all([
    import('barcode-detector/ponyfill'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  setZXingModuleOverrides({ locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasm.default : prefix + path) });
  return new BarcodeDetector({ formats: FORMATS as any }) as unknown as Detector;
}

export function Scanner({ onCode, onClose, keepOpen = false }: { onCode: (code: string) => void; onClose: () => void; keepOpen?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [last, setLast] = useState('');
  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    let lastCode = '';
    let lastAt = 0;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        if (stop) return;
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const det = await makeDetector();
        const tick = async () => {
          if (stop) return;
          try {
            if (v.readyState >= 2) {
              const found = await det.detect(v);
              const code = found[0]?.rawValue?.trim();
              if (code && (code !== lastCode || Date.now() - lastAt > 2500)) {
                lastCode = code;
                lastAt = Date.now();
                navigator.vibrate?.(60);
                setLast(code);
                onCode(code);
                if (!keepOpen) {
                  onClose();
                  return;
                }
              }
            }
          } catch {
            /* a frame that could not be read */
          }
          setTimeout(tick, 180);
        };
        void tick();
      } catch (e) {
        const name = (e as Error).name;
        setError(name === 'NotAllowedError' ? 'Camera permission is off. Allow the camera for this app in the phone settings.' : 'Could not open the camera: ' + (e as Error).message);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <Sheet title="Scan barcode" onClose={onClose}>
      <div class="stack">
        {error ? <div class="error">{error}</div> : (
          <div class="scanbox">
            <video ref={video} playsInline muted />
            <div class="scanline" />
          </div>
        )}
        <p class="small muted center">{last ? `Added: ${last}` : 'Hold the barcode inside the box.'}</p>
        {keepOpen ? <button class="btn block" onClick={onClose}>Done</button> : null}
      </div>
    </Sheet>
  );
}
