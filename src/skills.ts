import type { AgentConfig } from './config.js';
import { errorResult, type HostTool } from './loop.js';
import type { McpConnection } from './mcp.js';

/** Servers may send text files (e.g. JSON) as blobs; decode them when they are valid UTF-8. */
export function fileText(f: { text?: string; bytes: Uint8Array }): string | undefined {
  if (f.text !== undefined) return f.text;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(f.bytes); } catch { return undefined; }
}

/** A skill from a local agent folder or an MCP server (Skills extension, SEP-2640). */
export interface SkillEntry {
  name: string;
  description: string;
  /** 'local' or the MCP server name. */
  source: string;
  /** Binds user approval to exact content: the manifest digest for MCP skills. */
  approvalKey: string;
  files?: string[];
  read(path?: string): Promise<string>;
}

export function collectSkills(agent: AgentConfig, conns: McpConnection[]): SkillEntry[] {
  const local: SkillEntry[] = agent.skills.map((s) => ({
    name: s.name, description: s.description, source: 'local', approvalKey: `local:${s.name}`, files: Object.keys(s.files),
    read: async (path = 'SKILL.md') => s.files[path] ?? Promise.reject(new Error(`No file ${path} in skill ${s.name}`)),
  }));
  const remote = conns.flatMap((c) => c.skills.map<SkillEntry>((sk) => ({
    name: String(sk.frontmatter.name), description: String(sk.frontmatter.description), source: c.name,
    approvalKey: `${c.name}:${sk.uri}:${Array.isArray(sk.resources) ? sk.resources.map((r) => r.digest).join(',') : 'dynamic'}`,
    files: Array.isArray(sk.resources) ? sk.resources.map((r) => r.uri) : undefined,
    // SkillsClient verifies each file's SHA-256 digest and size against the manifest and throws on mismatch.
    read: async (path) => {
      const f = await c.skillsClient!.read(sk, path);
      return fileText(f) ?? `[binary file ${f.uri}, ${f.bytes.length} bytes]`;
    },
  })));
  return [...local, ...remote];
}

/** Progressive disclosure: only names and descriptions go in the system prompt. */
export function skillsPrompt(skills: SkillEntry[]): string {
  if (!skills.length) return '';
  const list = skills.map((s) => `- ${s.name}${s.source !== 'local' ? ` (from ${s.source})` : ''}: ${s.description}`).join('\n');
  return `\n\n## Skills\nThese skills hold instructions for specific tasks. When one is relevant, call load_skill to read it before acting, and read_skill_file for files it references. Skill scripts cannot run here.\n${list}`;
}

/** `load_skill` and `read_skill_file`. Each skill needs the user's approval once per content version. */
export function skillTools(skills: SkillEntry[], approve: (s: SkillEntry) => Promise<boolean>, approved = new Set<string>()): HostTool[] {
  if (!skills.length) return [];
  const find = async (name: unknown) => {
    const s = skills.find((x) => x.name === name);
    if (!s) throw new Error(`No skill named ${name}. Available: ${skills.map((x) => x.name).join(', ')}`);
    if (!approved.has(s.approvalKey)) {
      if (!(await approve(s))) throw new Error('The user declined loading this skill.');
      approved.add(s.approvalKey);
    }
    return s;
  };
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
  const names = skills.map((s) => s.name);
  return [
    {
      name: 'load_skill', description: 'Read a skill\'s SKILL.md instructions.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', enum: names } }, required: ['name'] },
      run: async ({ name }) => {
        try {
          const s = await find(name);
          const files = s.files?.filter((f) => !/SKILL\.md$/i.test(f));
          return text(`${await s.read()}${files?.length ? `\n\nFiles: ${files.join(', ')}` : ''}`);
        } catch (e) { return errorResult(String((e as Error).message)); }
      },
    },
    {
      name: 'read_skill_file', description: 'Read another file from a skill, by the path or URI listed by load_skill.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', enum: names }, path: { type: 'string' } }, required: ['name', 'path'] },
      run: async ({ name, path }) => {
        try { return text(await (await find(name)).read(String(path))); } catch (e) { return errorResult(String((e as Error).message)); }
      },
    },
  ];
}
