import { z } from 'zod';
import contract from '../../../contracts/chain-policy.schema.json';

const gateIds = z.enum(contract.$defs.gateId.enum);
export type KnownGateId = `G-${string}`;
const schemaLocks = contract.properties.lockedGates.const;
const instructionLocks = ['G-05', 'G-06', 'G-09', 'G-10', 'G-18', 'G-19'] as const;
export const mandatoryGateIds: readonly string[] = Object.freeze([...new Set([...schemaLocks, ...instructionLocks])]);

const limit = (name: keyof typeof contract.properties.limits.properties) => {
  const { minimum, maximum } = contract.properties.limits.properties[name];
  return z.number().int().min(minimum).max(maximum);
};
const enabled = z.strictObject({ enabled: z.boolean() });
const schema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal('1.0.0'),
  enabled: z.boolean(),
  dryRun: z.boolean(),
  autoRules: z.strictObject({ 'A-1': enabled, 'A-2': enabled, 'A-3': enabled.extend({ action: z.literal('notify-only') }) }),
  limits: z.strictObject({
    cooldownSec: limit('cooldownSec'), maxHopsPerChain: limit('maxHopsPerChain'), maxAutoPerHour: limit('maxAutoPerHour'),
    pingPongRepeat: limit('pingPongRepeat'), idleOutputPauseSec: limit('idleOutputPauseSec'),
    queueCapPerBody: limit('queueCapPerBody'), unreviewedCap: limit('unreviewedCap'),
  }),
  modelSwitch: z.strictObject({ autoSwitch: z.boolean(), highCostRequiresApproval: z.literal(true) }),
  gates: z.array(z.strictObject({ id: gateIds, enabled: z.boolean(), patterns: z.array(z.string()).optional() })).length(gateIds.options.length),
  lockedGates: z.array(gateIds),
  audit: z.strictObject({ logPath: z.string(), includeConversationText: z.literal(false) }),
  emergencyStop: z.strictObject({ hotkey: z.string(), clearsQueue: z.literal(true), killsPty: z.literal(false) }),
}).superRefine((value, ctx) => {
  if (JSON.stringify(value.lockedGates) !== JSON.stringify(schemaLocks)) {
    ctx.addIssue({ code: 'custom', path: ['lockedGates'], message: 'C-04 잠금 목록을 변경할 수 없습니다.' });
  }
  if (new Set(value.gates.map((gate) => gate.id)).size !== gateIds.options.length) {
    ctx.addIssue({ code: 'custom', path: ['gates'], message: '게이트 ID는 각각 한 번만 등록해야 합니다.' });
  }
  for (const id of mandatoryGateIds) {
    if (!value.gates.some((gate) => gate.id === id && gate.enabled)) {
      ctx.addIssue({ code: 'custom', path: ['gates'], message: id + ' 게이트는 필수입니다.' });
    }
  }
});

export type ChainPolicy = z.infer<typeof schema>;
const updateSchema = z.strictObject({ dryRun: z.boolean().optional(), a2OptIn: z.boolean().optional() });

export function loadPolicy(input: unknown): ChainPolicy {
  return schema.parse(typeof input === 'string' ? JSON.parse(input) as unknown : input);
}

export function defaultPolicy(): ChainPolicy {
  return loadPolicy(contract.examples[0]);
}

export function updatePolicy(current: ChainPolicy, input: unknown): ChainPolicy {
  const patch = updateSchema.parse(input);
  return loadPolicy({ ...current, dryRun: patch.dryRun ?? current.dryRun, autoRules: {
    ...current.autoRules, 'A-2': { enabled: patch.a2OptIn ?? current.autoRules['A-2'].enabled },
  } });
}
