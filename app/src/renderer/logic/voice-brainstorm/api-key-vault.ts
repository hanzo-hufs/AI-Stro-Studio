/**
 * TASK-620 REQ-3(DEC-500 · DEC-629): 사용자 개인 Gemini API 키 보관소.
 * - Android `SecureVault`(AndroidKeyStore)가 있으면 암호화 저장한다.
 * - 없으면 메모리에만 둔다. localStorage/sessionStorage에는 어떤 경우에도 쓰지 않는다.
 * - 네이티브 오류 객체는 키 원문을 담을 수 있으므로 밖으로 넘기지 않고 고정 문구로 바꾼다.
 */
import type { SecureVaultPluginLike } from '../../remote/secure-credential-store';

export const GEMINI_LIVE_API_KEY_VAULT_KEY = 'gemini_live_api_key_v1';

const key = GEMINI_LIVE_API_KEY_VAULT_KEY;

/** 설정 화면과 음성 세션이 각각 보관소를 만들어도 같은 값을 보도록 모듈 수준에 둔다. */
let memoryKey: string | null = null;

/** 화면 표시용. 마지막 4글자만 남기고, 짧은 키는 전부 가린다. */
export function maskApiKey(apiKey: string | null | undefined): string {
  const value = apiKey?.trim() ?? '';
  if (value === '') return '';
  return value.length <= 8 ? '••••' : `••••${value.slice(-4)}`;
}

export function createApiKeyVault(options: { plugin?: SecureVaultPluginLike | null } = {}) {
  const getPlugin = () => options.plugin === undefined
    ? (globalThis as { Capacitor?: { Plugins?: { SecureVault?: SecureVaultPluginLike } } }).Capacitor?.Plugins?.SecureVault
    : options.plugin;

  return {
    /** `false`면 앱을 닫을 때 키가 사라진다. */
    isPersistent: (): boolean => getPlugin() != null,
    async save(apiKey: string): Promise<'secure' | 'memory'> {
      const value = apiKey.trim();
      if (value === '') throw new Error('API 키가 비어 있습니다.');
      const plugin = getPlugin();
      if (!plugin) {
        memoryKey = value;
        return 'memory';
      }
      try {
        await plugin.save({ key, value });
      } catch {
        throw new Error('API 키를 보안 저장소에 저장하지 못했습니다.');
      }
      memoryKey = null;
      return 'secure';
    },
    async load(): Promise<string | null> {
      const plugin = getPlugin();
      if (!plugin) return memoryKey;
      try {
        const { value } = await plugin.load({ key });
        return typeof value === 'string' && value !== '' ? value : null;
      } catch {
        return null;
      }
    },
    async clear(): Promise<void> {
      memoryKey = null;
      try {
        await getPlugin()?.clear({ key });
      } catch {
        throw new Error('API 키를 보안 저장소에서 삭제하지 못했습니다.');
      }
    },
  };
}
