export interface ModelPillInfo {
  readonly fromSession: boolean;
  readonly model: string;
  readonly effort: string | null;
  readonly highCost: boolean;
}

export function modelPillText(info: ModelPillInfo): string {
  const source = info.fromSession ? '세션이 알린 모델' : '조직도 기본 모델';
  const applied = info.fromSession ? '적용' : '기본';
  const effort = info.effort ? ` + ${info.effort}` : '';
  const detail = `${applied} · ${info.model}${effort}`;
  return `${source}\n${detail}${info.highCost ? '\n고비용 모델 경고' : ''}`;
}
