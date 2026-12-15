// M7 template: image processing. Makes a 4-megapixel JPEG, decodes it, scales it to 512 px wide and re-encodes it
// with a pure-JS library (npm:jpeg-js). Output goes back in the response; storing it in a bucket is one more fetch
// with the service key (not exercised here). Reports timings so the memory and CPU limits can be judged.
import jpeg from 'npm:jpeg-js@0.4.4';
export default {
  fetch() {
    const W = 2000, H = 2000; // 4 MP
    const t0 = performance.now();
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; data[i] = x & 255; data[i + 1] = y & 255; data[i + 2] = (x + y) & 255; data[i + 3] = 255; }
    const big = jpeg.encode({ data, width: W, height: H }, 80).data;
    const t1 = performance.now();
    const dec = jpeg.decode(big, { useTArray: true });
    const tw = 512, th = Math.round((512 * dec.height) / dec.width);
    const out = new Uint8Array(tw * th * 4);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const si = (Math.floor((y * dec.height) / th) * dec.width + Math.floor((x * dec.width) / tw)) * 4; const di = (y * tw + x) * 4; out[di] = dec.data[si]; out[di + 1] = dec.data[si + 1]; out[di + 2] = dec.data[si + 2]; out[di + 3] = 255; }
    const thumb = jpeg.encode({ data: out, width: tw, height: th }, 80).data;
    const t2 = performance.now();
    return Response.json({ source: { w: W, h: H, bytes: big.length }, thumb: { w: tw, h: th, bytes: thumb.length }, encodeMs: Math.round(t1 - t0), resizeMs: Math.round(t2 - t1), rssMb: Math.round(Deno.memoryUsage().rss / 1048576) });
  },
};
