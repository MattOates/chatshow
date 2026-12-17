// Every merge to main is released by semantic-release: PR titles (Conventional Commits) pick the version and make
// the release notes. `feat:` is a minor version, `fix:` and `perf:` a patch; other types release nothing.
// PRs are squashed, so the PR title is the commit's first line and its own commits are the description.
const preset = 'conventionalcommits';

export default {
  branches: ['main'],
  plugins: [
    // Until 1.0, a breaking change (`feat!:`) is a minor version. Delete `releaseRules` to let one release 1.0.0.
    ['@semantic-release/commit-analyzer', { preset, releaseRules: [{ breaking: true, release: 'minor' }] }],
    ['@semantic-release/release-notes-generator', { preset }],
    ['@semantic-release/npm', { tarballDir: '.release' }],
    ['@semantic-release/github', { assets: '.release/*.tgz', successCommentCondition: false, failCommentCondition: false, releasedLabels: false }],
  ],
};
