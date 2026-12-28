import { Buffer } from 'node:buffer';
import sharp from 'sharp';

const project = 'crm-web-app-97b91';
const bucket = project + '.firebasestorage.app';
const media = 'https://firebasestorage.googleapis.com/v0/b/' + bucket + '/o/';
const customers = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/customers/';
const maxBytes = 10_000_000;

// Only use the object name. Never fetch a URL or forward a download token from a document.
function legacyObject(value, managed) {
  if (typeof value !== 'string') return null;
  const prefixes = [media, 'gs://' + bucket + '/', 'https://storage.googleapis.com/' + bucket + '/'];
  const prefix = prefixes.find((item) => value.startsWith(item));
  if (!prefix) return null;
  try {
    const path = decodeURIComponent(value.slice(prefix.length).split(/[?#]/)[0]);
    return path === managed || /^customers\/[^/\\\p{Cc}]+$/u.test(path) ? path : null;
  } catch {
    return null;
  }
}

function upstreamError(response) {
  if (response.body) response.body.cancel().catch(() => {});
  return [401, 403, 404].includes(response.status) ? response.status : 502;
}

async function thumbnail({ id, legacy }, authorization) {
  const options = { signal: AbortSignal.timeout(8000), redirect: 'error' };
  const managed = 'customers/' + id + '/customer-photo';
  let path = managed;
  // Old filenames have no customer ID. Resolve them under this user's Firestore rules.
  if (legacy) {
    const mask = '?mask.fieldPaths=imageStoragePath&mask.fieldPaths=imageUrl';
    const doc = await fetch(customers + id + mask, { ...options, headers: { Authorization: authorization } });
    if (!doc.ok) return upstreamError(doc);
    const { fields } = await doc.json();
    if (!fields?.imageStoragePath?.stringValue) {
      path = legacyObject(fields?.imageUrl?.stringValue, managed);
      if (!path) return 404;
    }
  }

  // Storage evaluates the caller's approval and branch. No service account or public link.
  const response = await fetch(media + encodeURIComponent(path) + '?alt=media', {
    ...options, headers: { Authorization: 'Firebase ' + authorization.slice(7) },
  });
  if (!response.ok) return upstreamError(response);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return 413;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) return 413;
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks, size);
  const jpeg = input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff;
  const png = input[0] === 0x89 && input.toString('ascii', 1, 4) === 'PNG';
  const webp = input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP';
  if (!jpeg && !png && !webp) return 415;
  return sharp(input, { limitInputPixels: 50_000_000 }).autoOrient()
    .resize(384, 288, { fit: 'cover', withoutEnlargement: true })
    .webp({ quality: 74, effort: 3 }).toBuffer();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  res.setHeader('Vary', 'Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const finish = (status, data) => {
    res.statusCode = status;
    res.end(data);
  };
  if (req.method !== 'POST') return finish(405);
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !/^Bearer [a-zA-Z0-9._-]+$/.test(auth)) return finish(401);
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return finish(415);
  let body;
  try { body = req.body; } catch { return finish(400); }
  if (typeof body?.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.id)
    || (body.legacy !== undefined && typeof body.legacy !== 'boolean')) return finish(400);
  try {
    const result = await thumbnail(body, auth);
    if (typeof result === 'number') return finish(result);
    res.setHeader('Content-Type', 'image/webp');
    return finish(200, result);
  } catch {
    return finish(502);
  }
}
