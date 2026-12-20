import { describe, expect, it } from 'vitest';
import { isSensitiveProjectDir } from '../../../src/main/ipc/project-guard';

// 보안 리뷰 H1: 렌더러가 임의 경로로 project:create를 보내 세션 cwd·프리뷰 루트를 민감 폴더로 넓히지 못하게 한다.
const env = {
  homeDir: 'C:\\Users\\u',
  userDataDir: 'C:\\Users\\u\\AppData\\Roaming\\ai-stro-app',
  systemRoot: 'C:\\Windows',
  programFiles: ['C:\\Program Files', 'C:\\Program Files (x86)'],
  programData: 'C:\\ProgramData',
};

describe('프로젝트 폴더 민감 경로 거부', () => {
  it('홈 폴더 자체·사용자 루트·드라이브 루트는 프로젝트가 될 수 없다', () => {
    for (const dir of ['C:\\Users\\u', 'c:\\users\\U\\', 'C:\\Users', 'C:\\', 'D:\\']) {
      expect(isSensitiveProjectDir(dir, env), dir).toBe(true);
    }
  });

  it('Windows · Program Files · ProgramData · AppData · 앱 userData 아래는 거부한다', () => {
    for (const dir of [
      'C:\\Windows\\System32',
      'C:\\Program Files\\x',
      'C:\\Program Files (x86)\\y',
      'C:\\ProgramData\\z',
      'C:\\Users\\u\\AppData\\Local\\proj',
      'C:\\Users\\u\\AppData\\Roaming\\ai-stro-app',
    ]) {
      expect(isSensitiveProjectDir(dir, env), dir).toBe(true);
    }
  });

  it('일반 작업 폴더는 허용한다', () => {
    for (const dir of ['C:\\Dev\\NEW_PROJECT', 'C:\\Users\\u\\Projects\\app', 'D:\\work\\x', 'C:\\Users\\u\\OneDrive\\Desktop\\AI']) {
      expect(isSensitiveProjectDir(dir, env), dir).toBe(false);
    }
  });

  it('형식이 이상한 값은 거부한다', () => {
    expect(isSensitiveProjectDir('', env)).toBe(true);
    expect(isSensitiveProjectDir('relative\\dir', env)).toBe(true);
    expect(isSensitiveProjectDir('\\\\server\\share\\p', env)).toBe(true);
  });
});
