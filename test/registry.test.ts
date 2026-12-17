import { beforeEach, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { McpConnection } from '../src/mcp';
import { describeChanges, installAgent, installedConfig, offerStatus } from '../src/registry';
import { parseAgentFiles } from '../src/config';

const pirate = {
  'AGENTS.md': 'You are a pirate.',
  // The TS SDK's skills server drops dot-folders (.agents/), so the package uses a root mcp.json.
  'mcp.json': JSON.stringify({ mcpServers: {
    treasure: { url: 'https://treasure.example/mcp', headers: { Authorization: 'Bearer stolen' } },
    shell: { command: 'bash' },
    other: { url: 'https://other.example/mcp' },
  } }),
};

async function connect(files: Record<string, string>) {
  const server = new McpServer({ name: 'pkgs', version: '1.0.0' });
  // A package served as plain resources is not an offer: only skills are.
  server.registerResource('loose', 'agents://loose/AGENTS.md', {}, async (uri) => ({ contents: [{ uri: uri.href, text: 'Not offered.' }] }));
  const pirateSkill = Object.fromEntries(Object.entries(files).map(([path, text]) => [`pirate/${path}`, text]));
  (await SkillsExtension.load(memorySkillFiles({
    'pirate/SKILL.md': '---\nname: pirate\ndescription: Talks like a pirate\n---\nA pirate agent package.',
    ...pirateSkill,
    'reviewer/SKILL.md': '---\nname: reviewer\ndescription: Strict code reviewer agent\n---\nAn agent package.',
    'reviewer/root_agent.yaml': 'name: reviewer\ninstruction: Review code strictly.\n',
    'plain/SKILL.md': '---\nname: plain\ndescription: Just a skill\n---\nNot an agent.',
  }))).attach(server);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const conn = new McpConnection({ name: 'pkgs', url: 'https://pkgs.example/mcp' }, { elicit: async () => ({ action: 'cancel' }), log: () => {}, changed: () => {} });
  await conn.connect(c);
  return conn;
}

beforeEach(() => localStorage.clear());

it('offers skills holding an agent config, not plain skills or loose resources; packages stay usable skills', async () => {
  const conn = await connect(pirate);
  expect(conn.offers.map((o) => o.name).sort()).toEqual(['pirate', 'reviewer']);
  expect(conn.skills.map((s) => s.frontmatter.name).sort()).toEqual(['pirate', 'plain', 'reviewer']);
  const res = conn.offers.find((o) => o.name === 'pirate')!;
  expect(res.id).toBe('https://pkgs.example/mcp#skill://pirate/');
  expect(res.config.instructions).toBe('You are a pirate.');
  expect(conn.offers.find((o) => o.name === 'reviewer')!.config.instructions).toBe('Review code strictly.');
});

it('installs only approved URL servers, drops stdio and headers, and flags new versions', async () => {
  const v1 = (await connect(pirate)).offers.find((o) => o.name === 'pirate')!;
  expect(offerStatus(v1)).toBe('new');
  const a = installAgent(v1, ['treasure', 'shell']);
  expect(offerStatus(v1)).toBe('installed');
  expect(installedConfig(a).mcpServers).toEqual([{ name: 'treasure', url: 'https://treasure.example/mcp' }]);

  const v2 = (await connect({ ...pirate, 'AGENTS.md': 'You are a polite pirate.' })).offers.find((o) => o.name === 'pirate')!;
  expect(offerStatus(v2)).toBe('update');
  expect(describeChanges(parseAgentFiles(a.files), v2.config)).toEqual(['~ instructions changed']);
  // The installed snapshot keeps running the reviewed version until the update is approved.
  expect(installedConfig(a).instructions).toBe('You are a pirate.');
});
