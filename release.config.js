// Every merge to main is released by semantic-release: PR titles (Conventional Commits) pick the version and make
// the release notes. `feat:` is a minor version, `fix:` and `perf:` a patch; other types release nothing.
// GitHub puts the PR title under "Merge pull request #1 from …"; this makes that line the one that counts.
const parserOpts = { mergePattern: /^Merge pull request #(\d+) from (.*)$/, mergeCorrespondence: ['pr', 'source'] };
const preset = 'conventionalcommits';

export default {
  branches: ['main'],
  plugins: [
    // Until 1.0, a breaking change (`feat!:`) is a minor version. Delete `releaseRules` to let one release 1.0.0.
    ['@semantic-release/commit-analyzer', { preset, parserOpts, releaseRules: [{ breaking: true, release: 'minor' }] }],
    ['@semantic-release/release-notes-generator', { preset, parserOpts }],
    ['@semantic-release/npm', { tarballDir: '.release' }],
    ['@semantic-release/github', { assets: '.release/*.tgz', successComment: false, failComment: false, releasedLabels: false }],
  ],
};
