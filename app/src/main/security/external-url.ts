export const ALLOWED_EXTERNAL_HTTPS_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'docs.github.com',
  'accounts.google.com',
  'drive.google.com',
  'aistudio.google.com',
  'console.cloud.google.com',
  'ai.google.dev',
  'developer.android.com',
  'console.anthropic.com',
  'claude.ai',
  'docs.anthropic.com',
  'platform.openai.com',
  'auth.openai.com',
  'chatgpt.com',
  'developers.openai.com',
  'dash.cloudflare.com',
  'developers.cloudflare.com',
  'discord.com',
  'discord.gg',
  'platform.deepseek.com',
  'console.x.ai',
  'docs.x.ai',
]);

export function isAllowedExternalBrowserUrl(rawUrl: string): boolean {
  if (/[\s\p{Cc}\\]/u.test(rawUrl)) return false;
  const authority = /^https:\/\/([^/?#]+)/i.exec(rawUrl)?.[1];
  if (!authority || authority.includes('@')) return false;

  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:'
      && url.username === ''
      && url.password === ''
      && url.port === ''
      && ALLOWED_EXTERNAL_HTTPS_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}
