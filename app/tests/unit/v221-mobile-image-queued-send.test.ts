/**
 * TASK-633: 모바일 사진+텍스트·사진 단독 예약 전송.
 * jsdom이 없어 훅 최소 런타임으로 컴포넌트를 실행하고 엘리먼트 트리의 props를 직접 부른다.
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Store {
  index: number;
  slots: unknown[];
}

const hooks = vi.hoisted(() => ({ store: null as null | { index: number; slots: unknown[] } }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const slot = (init: () => unknown) => {
    const store = hooks.store!;
    const i = store.index++;
    if (!(i in store.slots)) store.slots[i] = init();
    return i;
  };
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.store) return actual.useState(initial);
      const { slots } = hooks.store;
      const i = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      return [slots[i], (next: unknown) => {
        slots[i] = typeof next === 'function' ? (next as (v: unknown) => unknown)(slots[i]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      if (!hooks.store) return actual.useRef(initial);
      const i = slot(() => ({ current: initial }));
      return hooks.store.slots[i];
    },
    useMemo: (factory: () => unknown, deps: unknown[]) => (hooks.store ? factory() : actual.useMemo(factory, deps)),
    useCallback: (fn: () => unknown, deps: unknown[]) => (hooks.store ? fn : actual.useCallback(fn, deps)),
    useEffect: (run: () => void, deps?: unknown[]) => (hooks.store ? undefined : actual.useEffect(run, deps)),
    useDeferredValue: <T,>(v: T) => v,
  };
});

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(),
  watchHub: () => ({
    close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }),
}));

import type { ProjectSummary } from '../../contracts/ipc-channels';
import { createAppServices } from '../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import {
  MobileChatComposer,
  MobileQueuedMessageList,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileShell, type MobileShellProps } from '../../src/renderer/components/mobile/MobileShell';
import type { PreparedMobileImage } from '../../src/renderer/mobile/mobile-image-upload';
import { MobileAppRoot, type MobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';

const readApp = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

type Props = Record<string, any>;

function findElement(node: ReactNode, match: (element: ReactElement<Props>) => boolean): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, match);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!node || typeof node !== 'object') return undefined;
  const element = node as ReactElement<Props>;
  return match(element) ? element : findElement(element.props.children, match);
}

function render<P>(component: (props: P) => ReactNode, props: P, store: Store): ReactNode {
  hooks.store = store;
  store.index = 0;
  const tree = component(props);
  hooks.store = null;
  return tree;
}

const IMAGE: PreparedMobileImage = { mime: 'image/jpeg', dataBase64: 'AAAA', name: 'photo.jpg', byteLength: 3 };
const PATH_ATTACHMENT = { kind: 'file', path: 'C:/data/attachments/a.jpg', name: 'photo.jpg' } as const;

/** 예약 명령은 메인 PC에 열린 프로젝트만 받는다. 대상 프로젝트를 등록하고 경로를 돌려준다. */
async function seedProject(root: string, userDataDir: string): Promise<string> {
  const dirPath = join(root, 'project');
  await mkdir(join(dirPath, '_ai_hub'), { recursive: true });
  await mkdir(userDataDir, { recursive: true });
  await writeFile(join(userDataDir, 'projects.json'), JSON.stringify([{
    id: 'p-1', name: 'project', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', dept: '기획', cli: 'claude', model: 'demo', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
  }]));
  return dirPath;
}

afterEach(() => {
  hooks.store = null;
  vi.unstubAllGlobals();
});

describe('chat:queued-mutate 첨부 스키마', () => {
  const schema = INVOKE_SCHEMAS['chat:queued-mutate'];
  const base = { projectId: 'p-1', roleKey: 'role-0', action: 'add' as const };

  it('사진+텍스트와 사진 단독을 허용하고 잘못된 첨부는 거부한다', () => {
    expect(schema.safeParse({ ...base, text: '설명', attachments: [PATH_ATTACHMENT] }).success).toBe(true);
    expect(schema.safeParse({ ...base, text: '', attachments: [PATH_ATTACHMENT] }).success).toBe(true);
    expect(schema.safeParse({ ...base, attachments: Array(21).fill(PATH_ATTACHMENT) }).success).toBe(false);
    expect(schema.safeParse({ ...base, attachments: [{ ...PATH_ATTACHMENT, kind: 'image' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, attachments: [{ ...PATH_ATTACHMENT, extra: 1 }] }).success).toBe(false);
  });

  it('핸들러는 사진 단독을 전달하고 빈 텍스트+빈 첨부와 edit의 빈 텍스트를 거부한다', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'aistro-633-')));
    const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(join(root, 'home'));
    try {
      const dirPath = await seedProject(root, join(root, 'profile'));
      const push = vi.fn();
      const services = await createAppServices({
        userDataDir: join(root, 'profile'), resourcesPath: root, push,
        trashItem: async () => undefined,
        pickDirectory: async () => ({ canceled: true, dirPath: null }),
        openExternalUrl: async () => undefined, openPath: async () => '',
      });
      try {
        expect(await services.handlers.invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
        const mutate = services.handlers.invoke['chat:queued-mutate'];
        const attachments = [PATH_ATTACHMENT];
        for (const action of ['add', 'force-send'] as const) {
          const request = { ...base, action, text: '', attachments };
          expect(await mutate(request)).toEqual({ ok: true });
          expect(push).toHaveBeenLastCalledWith('chat:queued-command', request);
        }
        const rejected = { ok: false, error: 'TEXT_REQUIRED' };
        expect(await mutate({ ...base, text: ' ', attachments: [] })).toEqual(rejected);
        expect(await mutate({ ...base, action: 'edit', itemId: 'q', text: '', attachments })).toEqual(rejected);
      } finally {
        await services.dispose();
      }
    } finally {
      fakeHome.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('MobileChatComposer 사진 예약 제출', () => {
  const submit = async (draft: string, onQueueAdd: (...args: unknown[]) => Promise<void>) => {
    const onSubmit = vi.fn();
    const onDraftChange = vi.fn();
    const store: Store = { index: 0, slots: [] };
    const props = {
      draft, onDraftChange, onSubmit, onQueueAdd, disabled: false, queueable: true,
      placeholder: '입력', inputAriaLabel: '메시지',
    };
    const tree = () => render(MobileChatComposer, props, store);
    const fileInput = () => findElement(tree(), (el) => el.props.type === 'file')!;
    const thumbs = () => findElement(tree(), (el) => el.props.className === 'mobile-chat-attach-preview-list');
    const file = new File([new Uint8Array([1, 2, 3])], 'photo.jpg', { type: 'image/jpeg' });
    await fileInput().props.onChange({ target: { files: [file], value: '' } });
    expect(thumbs()).toBeDefined();
    await findElement(tree(), (el) => el.type === 'form')!.props.onSubmit({ preventDefault: () => undefined });
    return { onSubmit, onDraftChange, thumbs };
  };

  it.each([['설명'], ['']])('draft=%j: onQueueAdd(text, images)를 부르고 첨부를 비운다', async (draft) => {
    const onQueueAdd = vi.fn(async () => undefined);
    const { onSubmit, onDraftChange, thumbs } = await submit(draft, onQueueAdd);
    expect(onQueueAdd).toHaveBeenCalledWith(draft, [expect.objectContaining({ name: 'photo.jpg' })]);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onDraftChange).toHaveBeenCalledWith('');
    expect(thumbs()).toBeUndefined();
  });

  it('예약이 실패하면 텍스트와 첨부를 유지한다', async () => {
    const { onDraftChange, thumbs } = await submit('설명', vi.fn(async () => {
      throw new Error('예약 실패');
    }));
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(thumbs()).toBeDefined();
  });
});

describe('MobileQueuedMessageList 첨부 표기', () => {
  it('🖼️ N과 사진 단독 문구를 렌더한다', () => {
    const createdAt = '2026-12-27T00:00:00.000Z';
    const html = renderToStaticMarkup(createElement(MobileQueuedMessageList, {
      items: [
        { id: 'a', text: '설명 있음', createdAt, attachmentCount: 2 },
        { id: 'b', text: '', createdAt, attachmentCount: 1 },
        { id: 'c', text: '첨부 없음', createdAt, attachmentCount: 0 },
      ],
    }));
    expect(html).toContain('🖼️ 2 설명 있음');
    expect(html).toContain('🖼️ 사진 1장');
    expect(html).toContain('>첨부 없음<');
  });
});

describe('PC 수신과 모바일 배선', () => {
  const project: ProjectSummary = {
    id: 'proj-633', dirPath: 'C:/w', name: 'P', initials: 'P', kitVersion: 'v1', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, hasHub: true, hasGit: true,
    lastOpenedAt: '2026-12-27T00:00:00.000Z',
    roles: [{ rank: 'Head', dept: 'Head 지휘실', cli: 'claude', model: 'm', effort: 'medium' }],
  };

  function mount(sendReply: unknown = { accepted: true }) {
    const invoke = vi.fn(async (channel: string, _request?: unknown) => {
      if (channel === 'chat:stage-image') return { ok: true, path: PATH_ATTACHMENT.path, error: null };
      if (channel === 'chat:queued-mutate') return { ok: true };
      if (channel === 'chat:open') return { sessionId: 's-1', error: null };
      if (channel === 'chat:send') return sendReply;
      return { projects: [project], entries: [], byRole: {} };
    });
    const connection = {
      credentials: { deviceId: 'd', trustTier: 'standard', hostId: 'h', baseUrl: 'https://h' },
      bridge: {
        ipc: { invoke, on: () => () => undefined, send: vi.fn() },
        getConnectionState: () => ({ status: 'connected', endpoint: null, lastSeq: 0, reconnectAttempt: 0, lastError: null }),
        onConnectionStateChange: () => () => undefined,
      },
      pushRouter: { handleEvent: vi.fn(async () => undefined) },
      hostLabel: 'h',
      hostId: 'h',
    } as unknown as MobileRemoteConnection;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    const tree = render(MobileAppRoot, { initialConnection: connection, initialProjects: [project] }, { index: 0, slots: [] });
    const shell = findElement(tree, (el) => el.type === MobileShell)!.props as unknown as MobileShellProps;
    const composer = findElement(shell.chatSlot, (el) => el.type === MobileChatComposer)!.props;
    const calls = (channel: string) => invoke.mock.calls.filter(([name]) => name === channel).map(([, request]) => request);
    return { shell, composer, calls };
  }

  const queued = { projectId: 'proj-633', roleKey: 'role-0', action: 'add', attachments: [PATH_ATTACHMENT] };

  it.each([['설명'], ['']])('text=%j: 이미지를 스테이징한 뒤 attachments로 예약한다', async (text) => {
    const app = mount();
    await app.composer.onQueueAdd(text, [IMAGE]);
    expect(app.calls('chat:stage-image')).toHaveLength(1);
    expect(app.calls('chat:queued-mutate')).toEqual([{ ...queued, text }]);
    expect(INVOKE_SCHEMAS['chat:queued-mutate'].safeParse(app.calls('chat:queued-mutate')[0]).success).toBe(true);
  });

  it.each([['busy'], ['awaiting-approval']])('chat:send가 %s면 다시 스테이징하지 않고 예약한다', async (reason) => {
    const app = mount({ accepted: false, reason });
    await app.composer.onSubmit('', [IMAGE]);
    expect(app.calls('chat:stage-image')).toHaveLength(1);
    expect(app.calls('chat:queued-mutate')).toEqual([{ ...queued, text: '' }]);
  });

  it('useStudio는 add·force-send에 첨부를 넘긴다', () => {
    const source = readApp('src/renderer/data/useStudio.ts');
    expect(source).toContain("if (text !== undefined || attachments.length > 0) sendChat(roleKey, text ?? '', attachments);");
    expect(source).toContain("if (text !== undefined || attachments.length > 0) steerChat(roleKey, text ?? '', attachments);");
  });
});
