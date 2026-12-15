// Only check the shape here. GitHub verifies credentials and repository permissions.
const personalToken = /(github_pat_|ghp_)[A-Za-z0-9_]{20,}/u;

export function containsGitHubToken(value: string) {
  return personalToken.test(value);
}

export function githubTokenKind(value: string) {
  const match = personalToken.exec(value);
  if (!match || match[0] !== value || value.length > 256) return undefined;
  return match[1] === 'ghp_' ? 'classic' : 'fine-grained';
}
