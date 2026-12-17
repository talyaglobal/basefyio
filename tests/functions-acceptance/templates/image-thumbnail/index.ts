// Image processing: turns an uploaded JPEG into a thumbnail, and optionally stores it in a storage bucket.
// Deploy:   basefyio functions deploy image-thumbnail       (callers send a project key; use --auth user for signed-in users)
// Call:     POST the JPEG bytes as the body (content-type image/jpeg), query  ?width=512  (32 to 1024)
//           and optionally  &store=<bucket>/<path>.jpg  to save the thumbnail with the service key.
// A 4-megapixel photo needs about 100 MB of memory and more CPU time than the Free plan's 1 s per call: use a paid
// plan for large photos, or resize on the device first. Bodies are limited to 10 MB.
import jpeg from 'npm:jpeg-js@0.4.4';

function shrink(src: { width: number; height: number; data: Uint8Array }, width: number) {
  const w = Math.min(width, src.width);
  const h = Math.max(1, Math.round((w * src.height) / src.width));
  const out = new Uint8Array(w * h * 4);
  const fx = src.width / w;
  const fy = src.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Average the block of source pixels that lands on this pixel (a box filter): no jagged edges.
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
      let r = 0, g = 0, b = 0, n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * src.width + sx) * 4;
          r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    const url = new URL(req.url);
    const width = Number(url.searchParams.get('width') ?? 512);
    if (!Number.isInteger(width) || width < 32 || width > 1024) return Response.json({ error: 'width_out_of_range' }, { status: 400 });
    const input = new Uint8Array(await req.arrayBuffer());
    if (input[0] !== 0xff || input[1] !== 0xd8) return Response.json({ error: 'not_a_jpeg' }, { status: 415 });

    let image;
    try {
      image = jpeg.decode(input, { useTArray: true, maxMemoryUsageInMB: 200 });
    } catch {
      return Response.json({ error: 'unreadable_jpeg' }, { status: 422 });
    }
    const thumb = shrink(image, width);
    const bytes = jpeg.encode(thumb, 82).data;

    const store = url.searchParams.get('store');
    if (store) {
      if (!/^[a-z0-9][a-z0-9_-]{0,62}\/[\w./-]{1,500}$/.test(store) || store.includes('..')) return Response.json({ error: 'bad_store_path' }, { status: 400 });
      const key = env.BASEFYIO_SERVICE_ROLE_KEY;
      const res = await fetch(`${env.BASEFYIO_URL}/api/storage/v1/object/${store}`, {
        method: 'POST',
        headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'image/jpeg', 'x-upsert': 'true' },
        body: bytes,
      });
      if (!res.ok) return Response.json({ error: 'store_failed', status: res.status }, { status: 502 });
      return Response.json({ stored: store, width: thumb.width, height: thumb.height, bytes: bytes.length });
    }
    return new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'x-thumb-size': `${thumb.width}x${thumb.height}` } });
  },
};
