import { describe, expect, it } from 'vitest';
import { parseAgentFiles } from '../src/config';

describe('agent config importers', () => {
  it('AGENTS.md tiers + mcp.json + skills (agentsstandard)', () => {
    const a = parseAgentFiles({
      'repo/llms.txt': 'PRD',
      'repo/.agents/AGENTS.md': 'base rules',
      'repo/AGENTS.md': 'task rules',
      'repo/.agents/mcp-settings.json': JSON.stringify({ mcpServers: { docs: { url: 'https://docs.example/mcp' }, local: { command: 'node', args: ['x.js'] } } }),
      'repo/.agents/skills/pdf/SKILL.md': '---\nname: pdf\ndescription: Work with PDFs\n---\nSteps',
      'repo/.agents/skills/pdf/ref.md': 'reference',
    });
    expect(a.instructions).toBe('PRD\n\nbase rules\n\ntask rules');
    expect(a.mcpServers).toEqual([
      expect.objectContaining({ name: 'docs', url: 'https://docs.example/mcp' }),
      expect.objectContaining({ name: 'local', command: 'node' }),
    ]);
    expect(a.skills[0]).toMatchObject({ name: 'pdf', description: 'Work with PDFs' });
    expect(Object.keys(a.skills[0].files).sort()).toEqual(['SKILL.md', 'ref.md']);
  });

  it('dotagents: system prompt, models, sub-agents with disabled servers', () => {
    const a = parseAgentFiles({
      '.agents/agents.md': 'Be nice',
      '.agents/system-prompt.md': 'You are X',
      '.agents/mcp.json': JSON.stringify({ mcpServers: { a: { url: 'https://a/mcp' }, b: { url: 'https://b/mcp' } } }),
      '.agents/models.json': JSON.stringify({ default: 'anthropic:claude-opus-5-5' }),
      '.agents/agents/res/agent.md': '---\nid: res\nname: researcher\ndescription: Finds things\nrole: delegation-target\n---\nResearch well',
      '.agents/agents/res/config.json': JSON.stringify({ toolConfig: { disabledServers: ['b'] } }),
      '.agents/skills/off/skill.md': '---\nname: off\nenabled: false\n---\n',
    });
    expect(a.instructions).toContain('Be nice');
    expect(a.instructions).toContain('You are X');
    expect(a.model).toBe('anthropic:claude-opus-5-5');
    expect(a.skills).toHaveLength(0);
    expect(a.subAgents[0]).toMatchObject({ name: 'researcher', instructions: 'Research well' });
    expect(a.subAgents[0].mcpServers.map((s) => s.name)).toEqual(['a']);
  });

  it('Google ADK root_agent.yaml with sub-agents', () => {
    const a = parseAgentFiles({
      'root_agent.yaml': 'name: root\nmodel: gemini-flash-latest\ninstruction: Route questions\nsub_agents:\n  - config_path: math.yaml\ntools:\n  - name: McpToolset\n    args:\n      connection_params:\n        url: https://m/mcp\n',
      'math.yaml': 'name: math\ninstruction: Do math\n',
    });
    expect(a).toMatchObject({ name: 'root', model: 'gemini-flash-latest', instructions: 'Route questions' });
    expect(a.subAgents[0]).toMatchObject({ name: 'math', instructions: 'Do math' });
    expect(a.mcpServers[0]).toMatchObject({ url: 'https://m/mcp' });
  });

  it('Agent Format .agf.yaml', () => {
    const a = parseAgentFiles({
      'main.agf.yaml': [
        'schema_version: "1.0.0"', 'metadata: { id: helper, name: Helper, description: Helps }',
        'action_space:', '  mcp_servers:', '    - alias: docs', '      server_ref: org.docs', '      allowed_tools: [read, { name: write }]',
        '  local_agents:', '    - alias: reviewer', '      source: ./rev.agf.yaml',
        'execution_policy:', '  id: agf.react', '  config: { instructions: Be helpful, provider: anthropic, model: claude-opus-5-5, max_steps: 5 }',
      ].join('\n'),
      'rev.agf.yaml': 'metadata: { name: Rev }\nexecution_policy: { id: agf.react, config: { instructions: Review } }',
    }, { serverRefs: { 'org.docs': 'https://docs/mcp' } });
    expect(a).toMatchObject({ name: 'Helper', instructions: 'Be helpful', model: 'anthropic:claude-opus-5-5', maxSteps: 5 });
    expect(a.mcpServers[0]).toEqual({ name: 'docs', url: 'https://docs/mcp', allowedTools: ['read', 'write'] });
    expect(a.subAgents[0]).toMatchObject({ name: 'reviewer', instructions: 'Review' });
  });

  it('plain .mcp.json and lone markdown', () => {
    expect(parseAgentFiles({ '.mcp.json': '{"mcpServers":{"x":{"type":"http","url":"https://x"}}}' }).mcpServers[0].url).toBe('https://x');
    expect(parseAgentFiles({ 'pirate.md': '---\nname: Pirate\n---\nArr' })).toMatchObject({ name: 'Pirate', instructions: 'Arr' });
  });

  it('Agent Plugins 1.0: plugin.json names it, skills/ and mcp.json load, sse is skipped', () => {
    const S = 'https://agent-plugins.org/schemas/1.0.0';
    const a = parseAgentFiles({
      'my-plugin/plugin.json': JSON.stringify({ $schema: `${S}/plugin.schema.json`, name: 'acme.tools', description: 'Acme tools', unknownField: 1 }),
      'my-plugin/skills/greet/SKILL.md': '---\nname: greet\ndescription: Greet\n---\nHi',
      'my-plugin/mcp.json': JSON.stringify({ $schema: `${S}/mcp.schema.json`, mcpServers: {
        api: { type: 'streamable-http', url: 'https://api.example/mcp' }, old: { type: 'sse', url: 'https://old.example/sse' } } }),
    });
    expect(a).toMatchObject({ name: 'acme.tools', description: 'Acme tools', sources: ['agent-plugins', 'mcp.json', 'skills'] });
    expect(a.mcpServers.map((s) => s.name)).toEqual(['api']);
    expect(a.skills.map((s) => s.name)).toEqual(['greet']);
    // A mismatched mcp.json version disables the plugin's MCP config only.
    const b = parseAgentFiles({ 'plugin.json': JSON.stringify({ $schema: `${S}/plugin.schema.json`, name: 'p' }), 'mcp.json': JSON.stringify({ mcpServers: { x: { url: 'https://x' } } }) });
    expect(b.mcpServers).toEqual([]);
    // Unsupported versions and invalid names are rejected; an unrelated plugin.json is ignored.
    expect(() => parseAgentFiles({ 'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/2.0.0/plugin.schema.json', name: 'p' }) })).toThrow(/Unsupported/);
    expect(() => parseAgentFiles({ 'plugin.json': JSON.stringify({ $schema: `${S}/plugin.schema.json`, name: 'My--Plugin' }) })).toThrow(/Invalid/);
    expect(parseAgentFiles({ 'plugin.json': '{"name":"x"}', 'AGENTS.md': 'hi' }).sources).toEqual(['agents.md']);
  });
});
