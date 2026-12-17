// The content conversions on their own: MCP blocks ⇄ attachments ⇄ AI SDK message parts.
import { describe, expect, it } from 'vitest';
import { dropBig, fromBlock, readAttachment, resultAttachments, toPart, userContent, withoutReasoning } from '../src/content';

describe('content', () => {
  it('maps MCP blocks to attachments and attachments to model parts', () => {
    const blocks: any[] = [
      { type: 'text', text: 'hi' },
      { type: 'image', data: 'iV', mimeType: 'image/png' },
      { type: 'resource', resource: { uri: 'file:///a.md', text: '# A' } },
      { type: 'resource', resource: { uri: 'file:///b.pdf', mimeType: 'application/pdf', blob: 'JV' } },
      { type: 'resource_link', uri: 'file:///c', name: 'c' },
    ];
    expect(blocks.flatMap(fromBlock).map(toPart)).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'image', image: 'iV', mediaType: 'image/png' },
      { type: 'text', text: '<file name="file:///a.md">\n# A\n</file>' },
      { type: 'file', data: 'JV', mediaType: 'application/pdf', filename: 'file:///b.pdf' },
      { type: 'text', text: '[resource file:///c "c"]' },
    ]);
  });

  it('builds user content without an empty text part', () => {
    expect(userContent('  ', [{ name: '', mediaType: 'text/plain', text: 'x' }])).toEqual([{ type: 'text', text: 'x' }]);
  });

  it('falls back to structured content for a tool result with no content', () => {
    expect(resultAttachments({ content: [], structuredContent: { n: 1 } })).toEqual([{ name: '', mediaType: 'application/json', text: '{"n":1}' }]);
  });

  it('reads text files as text and refuses unsupported or oversized files', async () => {
    expect(await readAttachment(new File(['a,b'], 'x.csv'))).toEqual({ name: 'x.csv', mediaType: 'text/plain', text: 'a,b' });
    await expect(readAttachment(new File(['x'], 'a.zip', { type: 'application/zip' }))).rejects.toThrow("Can't attach a.zip");
    const big = new File(['x'], 'b.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 25 * 1048576 });
    await expect(readAttachment(big)).rejects.toThrow('over the 20 MB limit');
  });

  it('strips reasoning, dropping assistant messages left empty', () => {
    const m: any[] = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'r' }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'r' }, { type: 'text', text: 'a' }] },
    ];
    expect(withoutReasoning(m)).toEqual([{ role: 'user', content: 'q' }, { role: 'assistant', content: [{ type: 'text', text: 'a' }] }]);
  });

  it('replaces big binaries when saving, keeping small ones', () => {
    const big = 'A'.repeat(250_000);
    const saved = JSON.parse(JSON.stringify([{ type: 'image', image: big, mediaType: 'image/png' }, { type: 'image', image: 'iV', mediaType: 'image/png' },
      { name: 'f.pdf', mediaType: 'application/pdf', data: big }], dropBig));
    expect(saved).toEqual([{ type: 'text', text: '[image/png not kept after reload]' }, { type: 'image', image: 'iV', mediaType: 'image/png' },
      { name: 'f.pdf', mediaType: 'application/pdf' }]);
  });
});
