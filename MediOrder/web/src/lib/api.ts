// Talks to the Worker. Every call is same-origin JSON; the session is an httpOnly cookie.

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

let onSignedOut: (() => void) | null = null;
export function whenSignedOut(f: () => void) {
  onSignedOut = f;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(navigator.onLine ? 'Could not reach the server. Try again.' : 'No internet. Check your connection.', 0);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401 && onSignedOut) onSignedOut();
    throw new ApiError(data?.error || `Something went wrong (${res.status}). Try again.`, res.status);
  }
  return data as T;
}

export const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const put = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: 'PUT', body });
export const del = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: 'DELETE', body });

/** Reads a picked file as a data: URL; photos are shrunk to at most 1600 px so they stay under the 1.5 MB limit. */
export async function fileToDataUrl(file: File, maxSide = 1600): Promise<string> {
  if (file.type === 'application/pdf') {
    if (file.size > 1_500_000) throw new Error('PDF is too big (1.5 MB at most)');
    return await new Promise((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result));
      r.onerror = () => bad(new Error('Could not read the file'));
      r.readAsDataURL(file);
    });
  }
  if (!file.type.startsWith('image/')) throw new Error('Pick a photo or a PDF');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error('Could not read the photo'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    let q = 0.82;
    let out = canvas.toDataURL('image/jpeg', q);
    while (out.length > 1_900_000 && q > 0.4) {
      q -= 0.15;
      out = canvas.toDataURL('image/jpeg', q);
    }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Opens the phone's file / camera picker. */
export function pickFile(accept: string, capture = false): Promise<File | null> {
  return new Promise((ok) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (capture) input.setAttribute('capture', 'environment');
    input.onchange = () => ok(input.files?.[0] ?? null);
    input.click();
  });
}
