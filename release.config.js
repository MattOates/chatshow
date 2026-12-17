// Merges to main are released by semantic-release when both are true:
// - the PR title (a Conventional Commit) calls for it: `feat:` is a minor version, `fix:` and `perf:` a patch, others nothing;
// - the change touches the package itself (`SHIPPED`). A `feat:` for the site, docs, tests or CI releases nothing.
// PRs are squashed, so the PR title is the commit's first line and its own commits are the description.
import { execFileSync } from 'node:child_process';
import { analyzeCommits } from '@semantic-release/commit-analyzer';
import { generateNotes } from '@semantic-release/release-notes-generator';

/** What people get from npm: the source, the themes, and the dependencies and exports in package.json. */
const SHIPPED = ['src', 'themes', 'package.json'];
const preset = 'conventionalcommits';

/** The same context with only the commits that change the package. */
const shipped = (context) => {
  const git = (hash) => execFileSync('git', ['show', '-m', '--first-parent', '--name-only', '--format=', hash, '--', ...SHIPPED], { cwd: context.cwd, encoding: 'utf8' });
  return { ...context, commits: context.commits.filter((c) => git(c.hash).trim()) };
};

export default {
  branches: ['main'],
  plugins: [
    [{
      // Until 1.0, a breaking change (`feat!:`) is a minor version. Delete `releaseRules` to let one release 1.0.0.
      analyzeCommits: (_, context) => analyzeCommits({ preset, releaseRules: [{ breaking: true, release: 'minor' }] }, shipped(context)),
      generateNotes: (_, context) => generateNotes({ preset }, shipped(context)),
    }],
    ['@semantic-release/npm', { tarballDir: '.release' }],
    ['@semantic-release/github', { assets: '.release/*.tgz', successCommentCondition: false, failCommentCondition: false, releasedLabels: false }],
  ],
};
