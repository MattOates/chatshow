import { expect, it } from 'vitest';
import { bindFiles, fileParams, upload } from '../src/files';

it('refuses unsafe upload targets and enforces accept/maxSize', async () => {
  const bytes = new Map([['f', new Uint8Array([1, 2])]]);
  const ok = async () => new Response(null, { status: 200 });
  await expect(upload([{ fileId: 'f', url: 'http://evil.example/x' }], bytes, undefined, ok)).rejects.toThrow(/non-https/);
  await expect(upload([{ fileId: 'f', url: 'https://up.example/x', headers: { Cookie: 'a' } }], bytes, undefined, ok)).rejects.toThrow(/forbidden/);
  await expect(upload([{ fileId: 'f', url: 'https://up.example/x' }], bytes, undefined, async () => new Response(null, { status: 403 }))).rejects.toThrow(/403/);
  await expect(upload([{ fileId: 'f', url: 'http://127.0.0.1:9/x' }], bytes, undefined, ok)).resolves.toBeUndefined();

  const params = fileParams({ properties: { img: { type: 'object', 'x-mcp-file': { accept: ['image/*'], maxSize: 3 } }, many: { type: 'array', items: { 'x-mcp-file': {} } } } });
  expect(params.map((p) => [p.name, p.many])).toEqual([['img', false], ['many', true]]);
  const txt = { name: 'a.txt', mediaType: 'text/plain', text: 'hi' };
  const png = { name: 'b.png', mediaType: 'image/png', data: btoa('abcd') };
  await expect(bindFiles({ img: 'a.txt' }, params, [txt, png])).rejects.toThrow(/takes image/);
  await expect(bindFiles({ img: 'b.png' }, params, [txt, png])).rejects.toThrow(/at most 3/);
  const r = await bindFiles({ many: ['a.txt', 'b.png'] }, params, [txt, png], 0);
  expect((r.args.many as any[]).map((f) => [f.name, f.size, f.data])).toEqual([['a.txt', 2, undefined], ['b.png', 4, undefined]]);

  // Big files: no call-stack blowup from spreading bytes, and the attachment's base64 is reused as-is.
  const big = { name: 'big.bin', mediaType: 'application/octet-stream', data: btoa('x'.repeat(2_000_000)) };
  const r2 = await bindFiles({ img: 'big.bin' }, [{ name: 'img', many: false }], [big], 10_000_000);
  expect((r2.args.img as any).size).toBe(2_000_000);
  expect((r2.args.img as any).data).toBe(big.data);
  const bigText = await bindFiles({ img: 't' }, [{ name: 'img', many: false }], [{ name: 't', mediaType: 'text/plain', text: 'y'.repeat(1_000_000) }], 10_000_000);
  expect((bigText.args.img as any).data).toHaveLength(Math.ceil(1_000_000 / 3) * 4);
});
