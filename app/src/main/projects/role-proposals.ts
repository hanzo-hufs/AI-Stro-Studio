import { stat } from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { z } from 'zod';
import type { IpcInvokeMap, ProjectRoleSpec, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { PROJECT_ROLE_SCHEMA, PROJECT_ROLES_SCHEMA } from '../ipc/schemas';
import { readPlanFile, stagePlanFile } from './plan-files';
import { summarize, type AfterRolesSaved, type createProjectService } from './registry';

const fileName = 'ROLE_PROPOSALS.json';
// 기존 테스트의 반영 대기(1초) 안에 들어오는 값. 변경이 없는 주기는 stat 1회뿐이다.
const DEFAULT_POLL_MS = 500;
const decoder = new TextDecoder('utf-8', { fatal: true });

// ── TASK-178(DEC-107 · A1~B1): 개편 제안 확장 필드(모두 선택 — 기존 필드만 있는 ROLE_PROPOSALS.json은 그대로 통과한다) ──────────
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const safeText = (max: number) => z.string().max(max).refine((value) => !CONTROL.test(value), '제어 문자는 허용하지 않습니다.');
const textList = z.array(safeText(500)).max(12);
const metricSchema = z.strictObject({ label: safeText(60), value: safeText(120), tone: z.enum(['neutral', 'warn', 'good']).optional() });
const KIND = z.enum(['create', 'split', 'add-same', 'merge', 'reassign']);

const proposalSchema = z.strictObject({
  proposalId: z.string().min(1).max(128).refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)),
  proposedBy: z.enum(['head', 'user']),
  reason: z.string().max(4_000),
  role: PROJECT_ROLE_SCHEMA,
  status: z.enum(['pending', 'accepted', 'rejected']),
  createdAt: z.iso.datetime({ offset: true }),
  kind: KIND.optional(),
  title: safeText(240).optional(),
  beforeRoles: z.array(PROJECT_ROLE_SCHEMA).max(30).optional(),
  afterRoles: z.array(PROJECT_ROLE_SCHEMA).max(30).optional(),
  metrics: z.array(metricSchema).max(12).optional(),
  effects: textList.optional(),
  tradeoffs: textList.optional(),
  irreversibleNote: safeText(1_000).optional(),
  feedback: safeText(1_000).optional(),
  mcpServerIds: z.array(safeText(80).refine((value) => /^[a-zA-Z0-9._-]+$/.test(value))).max(16).optional(),
});
const proposalArray = z.array(proposalSchema).max(100).refine((items) => new Set(items.map((item) => item.proposalId)).size === items.length);
const proposalDocument = z.union([proposalArray, z.strictObject({ proposals: proposalArray })]);

type Decision = IpcInvokeMap['project:role-proposal-decide'];

/** 개편 제안(`kind`가 있고 `create`가 아님)인가. 단건 신설(`create`·생략)은 예전 흐름 그대로다. */
export function isRestructureProposal(proposal: Pick<RoleProposalPayload, 'kind'>): boolean {
  return proposal.kind !== undefined && proposal.kind !== 'create';
}

/** 사용자 피드백을 제안 기록에 넣을 수 있게 정리한다: 제어 문자 제거·앞뒤 공백 제거·1,000자 제한. 비면 undefined. */
export function cleanFeedback(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  return cleaned === '' ? undefined : cleaned.slice(0, 1_000);
}

async function readDocument(root: string) {
  try {
    const file = await readPlanFile(root, fileName);
    if (file === null) return null;
    const parsed = proposalDocument.parse(JSON.parse(decoder.decode(file.bytes)));
    return { file, parsed, proposals: Array.isArray(parsed) ? parsed : parsed.proposals };
  } catch {
    return null;
  }
}

export async function readRoleProposals(root: string): Promise<readonly RoleProposalPayload[]> {
  return (await readDocument(root))?.proposals ?? [];
}

/** 변경 감지용 값. 확인할 수 없으면 undefined(그때는 그냥 읽는다). */
async function fileSignature(root: string): Promise<string | undefined> {
  try {
    const info = await stat(path.join(root, '_ai_hub', '00_plan', fileName));
    return `${info.mtimeMs}:${info.size}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : undefined;
  }
}

function pending(proposals:readonly RoleProposalPayload[]): readonly RoleProposalPayload[] {
  return proposals.filter((proposal) => proposal.status === 'pending');
}

interface RoleProposalDependencies {
  readonly projects: Pick<ReturnType<typeof createProjectService>, 'find' | 'updateRoles'>;
  readonly onError?: (scope: string, error: unknown, meta: Readonly<Record<string, string>>) => void;
  /**
   * TASK-178: 개편 제안을 수락해 역할을 바꾸기 직전 호출(직전 구성 스냅샷 기록용). 던지면 수락은 중단되고 아무것도 바뀌지 않는다.
   * `options.snapshotDone`이면(개편 엔진이 이미 기록함) 부르지 않는다.
   */
  readonly beforeRestructure?: (projectId: string, roles: readonly ProjectRoleSpec[], proposalId: string) => Promise<void>;
  /** 제안 파일 확인 주기(ms). 기본 0.5초. */
  readonly pollMs?: number;
}

/** 내부 호출 옵션(IPC 요청 모양에는 없다): 개편 엔진이 대상 역할을 직접 정해 넘기거나 이미 스냅샷을 남겼을 때. */
export interface DecideOptions {
  readonly rolesOverride?: readonly ProjectRoleSpec[];
  readonly snapshotDone?: boolean;
}

export function createRoleProposalService({ projects, onError, beforeRestructure, pollMs = DEFAULT_POLL_MS }: RoleProposalDependencies) {
  const decisions = new Map<string, Promise<Decision['response']>>();
  let decisionRevision = 0;

  function watch(projectId: string, root: string, onPending: (proposals: readonly RoleProposalPayload[]) => void): () => void {
    let closed = false;
    let reading = false;
    let previous: string | undefined;
    let signature: string | undefined;
    async function refresh(): Promise<void> {
      if (closed || reading || decisions.has(projectId)) return;
      reading = true;
      const revision = decisionRevision;
      try {
        const latest = await fileSignature(root);
        if (latest !== undefined && latest === signature) return;
        const document = await readDocument(root);
        if (closed || revision !== decisionRevision || decisions.has(projectId)) return;
        // 읽기·파싱에 실패한 파일은 기억하지 않아 다음 주기에 다시 읽는다(잠금 등 일시 실패).
        signature = document !== null || latest === 'absent' ? latest : undefined;
        const proposals = pending(document?.proposals ?? []);
        const current = JSON.stringify(proposals);
        if (previous === current) return;
        previous = current;
        onPending(proposals);
      } catch (error) {
        onError?.('project.roleProposals.watch', error, { projectId });
      } finally {
        reading = false;
      }
    }
    const timer = setInterval(() => void refresh(), pollMs);
    timer.unref();
    void refresh();
    return () => { closed = true; clearInterval(timer); };
  }

  function decide(request: Decision['request'], afterSave?: AfterRolesSaved, options: DecideOptions = {}): Promise<Decision['response']> {
    const { projectId, proposalId, decision } = request;
    decisionRevision++;
    const prior = decisions.get(projectId) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(async (): Promise<Decision['response']> => {
      const failure = (error: string, proposals: readonly RoleProposalPayload[] = []): Decision['response'] =>
        ({ ok: false, project: null, proposals: pending(proposals), error });
      try {
        const project = await projects.find(projectId);
        if (project === null) return failure('등록된 프로젝트를 찾을 수 없습니다.');
        if (decision !== 'accept' && decision !== 'reject') return failure('제안 처리 방식을 확인하세요.');
        const document = await readDocument(project.dirPath);
        const proposal = document?.proposals.find((item) => item.proposalId === proposalId && item.status === 'pending');
        if (document === null || proposal === undefined) return failure('보류 중인 부서 제안을 찾을 수 없습니다.', document?.proposals);

        const status = decision === 'accept' ? 'accepted' : 'rejected';
        const feedback = cleanFeedback(request.feedback);
        // 피드백이 오면 제안 기록에 안전하게(정리한 글로) 남긴다. 없으면 기존 기록을 건드리지 않는다.
        const proposals = document.proposals.map<RoleProposalPayload>((item) => item === proposal ? { ...item, status, ...(feedback === undefined ? {} : { feedback }) } : item);
        const updatedDocument = Array.isArray(document.parsed) ? proposals : { proposals };
        const stageDecision = () => stagePlanFile(project.dirPath, fileName, document.file, JSON.stringify(updatedDocument, null, 2) + '\n');
        if (decision === 'reject') {
          const staged = await stageDecision();
          try { await staged.publish(); }
          finally { await staged.dispose(); }
          return { ok: true, project: summarize(project), proposals: pending(proposals), error: null };
        }

        // 개편 제안(split·add-same·merge·reassign): 되돌릴 수 없으므로 불가역 확인이 없으면 거부한다(DEC-107 Q-25). 단건 신설은 예전과 같다.
        if (isRestructureProposal(proposal)) {
          if (request.irreversibleAck !== true) return failure('조직 개편은 되돌릴 수 없습니다. 불가역 확인(irreversibleAck)이 있어야 수락할 수 있습니다.', document.proposals);
          const target = PROJECT_ROLES_SCHEMA.safeParse(options.rolesOverride ?? proposal.afterRoles);
          if (!target.success) return failure('개편 후 역할 구성이 올바르지 않습니다(1~30개, Head 정확히 1명).', document.proposals);
          if (options.snapshotDone !== true) {
            try { await beforeRestructure?.(projectId, project.roles, proposalId); }
            catch (error) {
              onError?.('project.roleProposals.snapshot', error, { projectId });
              return failure('현재 역할 구성을 기록하지 못해 개편을 중단했습니다.', document.proposals);
            }
          }
          const applied = await projects.updateRoles(projectId, () => target.data, afterSave, stageDecision);
          if (!applied.ok) return failure(applied.error ?? '조직 개편을 적용하지 못했습니다.', await readRoleProposals(project.dirPath));
          return { ...applied, proposals: pending(proposals) };
        }

        const role = PROJECT_ROLE_SCHEMA.safeParse(request.overrideRole ?? proposal.role);
        if (!role.success || role.data.rank !== 'Body') return failure('부서 신설 제안은 Body 역할만 수락할 수 있습니다.', document.proposals);
        const updated = await projects.updateRoles(projectId, (roles) => [...roles, role.data], afterSave, stageDecision);
        if (!updated.ok) return failure(updated.error ?? '부서 제안을 수락하지 못했습니다.', await readRoleProposals(project.dirPath));
        return { ...updated, proposals: pending(proposals) };
      } catch (error) {
        onError?.('project.roleProposals.decide', error, { projectId });
        return failure('부서 제안을 처리하지 못했습니다.');
      }
    });
    decisions.set(projectId, next);
    void next.finally(() => { if (decisions.get(projectId) === next) decisions.delete(projectId); }).catch(() => undefined);
    return next;
  }

  return { watch, decide };
}
