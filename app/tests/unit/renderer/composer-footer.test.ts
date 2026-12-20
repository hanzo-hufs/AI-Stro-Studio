/**
 * DEC-45 REQ-4: Head 모델 전환을 무대 상단 띠에서 작성창 하단 좌측 슬롯으로 옮긴다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer } from '../../../src/renderer/components/session/Composer';

const src = (p: string) => readFileSync(resolve(__dirname, '../../../src/renderer', p), 'utf8');

const render = (footerLeft?: string) =>
  renderToStaticMarkup(createElement(Composer, { target: '기획', disabled: false, onSend: () => true, footerLeft: footerLeft ? createElement('span', null, footerLeft) : undefined }));

describe('REQ-4 작성창 하단 좌측 슬롯', () => {
  it('footerLeft를 입력칸 아래에 그린다', () => {
    const html = render('MODEL-SWITCH');
    expect(html).toContain('composer-foot');
    expect(html.indexOf('MODEL-SWITCH')).toBeGreaterThan(html.indexOf('</textarea>'));
  });

  it('footerLeft가 없으면(Body) 하단 줄을 만들지 않는다', () => {
    expect(render()).not.toContain('composer-foot');
  });

  it('상단 stage-subbar는 사라지고, Head만 작성창 슬롯에 ModelSwitcher를 넣는다', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).not.toContain('stage-subbar');
    expect(src('styles/office.css')).not.toContain('.stage-subbar');
    expect(stage).toMatch(/footerLeft=\{\s*role\.rank === 'Head'/);
    expect(stage.match(/<ModelSwitcher/g)).toHaveLength(1);
  });

  it('IME 보호와 빈 입력창 무스크롤 규칙은 그대로다', () => {
    expect(src('components/session/Composer.tsx')).toContain('createImeGuard');
    expect(src('styles/layout.css')).toMatch(/\.composer-bar \.textarea::placeholder\s*\{[^}]*white-space:\s*nowrap/);
  });
});
