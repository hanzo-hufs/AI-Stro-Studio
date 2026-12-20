/**
 * TASK-352(REQ-1 · REQ-2 · REQ-3): RawTerminal(@xterm) React.lazy 지연 로드 및 settings.ts full-access 힌트 정합 검증.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SESSION_PERMISSION_MODE_OPTIONS } from '../../../src/renderer/logic/settings';

const stageSrc = readFileSync(
  resolve(__dirname, '../../../src/renderer/components/session/SessionStage.tsx'),
  'utf8',
);

describe('TASK-352: RawTerminal 지연 로드 & full-access 힌트 정합', () => {
  it('SessionStage.tsx는 RawTerminal 정적 import 없이 React.lazy + Suspense로 지연 로드한다', () => {
    expect(stageSrc).not.toMatch(/^import\s+\{[^}]*RawTerminal[^}]*\}\s+from\s+['"]\.\/RawTerminal['"]/m);
    expect(stageSrc).toContain(
      "const RawTerminal = lazy(() => import('./RawTerminal').then((m) => ({ default: m.RawTerminal })));",
    );
    expect(stageSrc).toContain('<Suspense fallback={<div className="lazy-loading small muted">터미널 불러오는 중…</div>}>');
    expect(stageSrc).toContain('<RawTerminal');
    expect(stageSrc).not.toMatch(/\bstyle=/);
  });

  it('settings.ts의 full-access 권한 힌트가 DEC-497 문구와 일치한다', () => {
    const fullAccess = SESSION_PERMISSION_MODE_OPTIONS.find((opt) => opt.id === 'full-access');
    expect(fullAccess).toBeDefined();
    expect(fullAccess?.hint).toBe('E-STOP·사용자 클릭 경계만 유지. 자리비움 중에도 자동 허용');
  });
});
