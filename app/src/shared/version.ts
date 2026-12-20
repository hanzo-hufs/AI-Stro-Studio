export function formatDisplayVersion(version: string, channel?: 'beta' | 'release'): string {
  const baseVersion = version.split(/[-+]/, 1)[0];
  const isBeta = channel === 'beta' || /^[^-+]+-beta(?:[.+]|$)/.test(version);
  return isBeta ? `Beta ${baseVersion}` : `v${baseVersion}`;
}
