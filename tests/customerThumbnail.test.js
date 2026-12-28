// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import handler from '../api/customer-thumbnail.js';

const storage = 'https://firebasestorage.googleapis.com/v0/b/crm-web-app-97b91.firebasestorage.app/o/';
const auth = 'Bearer test-user';
const request = async (body, authorization = auth, method = 'POST') => {
  const headers = {};
  const res = {
    setHeader(key, value) { headers[key] = value; },
    end(bytes) { this.bytes = bytes; },
  };
  await handler({ method, body, headers: { authorization, 'content-type': 'application/json' } }, res);
  return { status: res.statusCode, bytes: res.bytes, headers };
};

describe('customer thumbnails', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requires a signed-in POST and accepts only a document ID', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect((await request({ id: 'c1' }, auth, 'GET')).status).toBe(405);
    expect((await request({ id: 'c1' }, '')).status).toBe(401);
    for (const id of ['../other', 'https://example.org/', '', ['c1']]) {
      expect((await request({ id })).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads as the current user and sends only a private, small WebP without metadata', async () => {
    const original = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#213' } })
      .withMetadata().jpeg().toBuffer();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(original, { headers: { 'content-type': 'image/jpeg' } })));
    const { status, bytes, headers } = await request({ id: 'c1' });
    expect(fetch).toHaveBeenCalledWith(storage + 'customers%2Fc1%2Fcustomer-photo?alt=media', expect.objectContaining({
      headers: { Authorization: 'Firebase test-user' }, redirect: 'error',
    }));
    expect(status).toBe(200);
    expect(headers['Cache-Control']).toContain('no-store');
    expect(headers['Content-Type']).toBe('image/webp');
    const info = await sharp(bytes).metadata();
    expect(info).toMatchObject({ format: 'webp', width: 384, height: 288 });
    expect(info.exif).toBeUndefined();
    expect(bytes.length).toBeLessThan(original.length);
  });

  it('looks up a legacy filename through Firestore rules and drops its download token', async () => {
    const original = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#333' } }).png().toBuffer();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
      fields: { imageUrl: { stringValue: storage + 'customers%2Fold.jpg?alt=media&token=private' } },
    })).mockResolvedValueOnce(new Response(original, { headers: { 'content-type': 'image/png' } })));
    const response = await request({ id: 'c1', legacy: true });
    expect(response.status).toBe(200);
    expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/firestore.googleapis.com\/v1\/projects\/crm-web-app-97b91\/databases\/\(default\)\/documents\/customers\/c1\?/);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(auth);
    expect(fetch.mock.calls[1][0]).toBe(storage + 'customers%2Fold.jpg?alt=media');
  });

  it('propagates denied access without returning upstream content', async () => {
    for (const legacy of [true, false]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private', { status: 403 })));
      const result = await request({ id: 'c1', legacy });
      expect(result.status).toBe(403);
      expect(result.bytes).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects unrelated legacy objects and oversized images', async () => {
    for (const url of ['https://example.org/file', storage + 'customers%2Fother%2Fcustomer-photo', storage + 'places%2Fphoto.jpg']) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ fields: { imageUrl: { stringValue: url } } })));
      expect((await request({ id: 'c1', legacy: true })).status).toBe(404);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('test', { headers: {
      'content-type': 'image/jpeg', 'content-length': '40000000',
    } })));
    expect((await request({ id: 'c1' })).status).toBe(413);
  });
});
