/**
 * TASK-542 (DEC-581): AI가 곧 실행할 클릭·입력을 화면 위/아래 HUD 카드로 알린다.
 * DEC-33 때문에 좌표 위치에 직접 그리지 않고 좌표를 글자로 표시한다. main/ import가 없다.
 */
import { useEffect, useReducer } from 'react';

export type ComputerUseOverlayAction = 'desktop_click' | 'desktop_scroll' | 'desktop_type' | 'desktop_key';

export interface ComputerUseOverlayEvent {
  readonly id: string;
  readonly action: ComputerUseOverlayAction;
  readonly x?: number;
  readonly y?: number;
  readonly label: string;
  readonly ttlMs: number;
  /** 이벤트 생성 시각(epoch ms). */
  readonly at: number;
}

export interface ComputerUseOverlayProps {
  /** 오래된 순서의 최근 이벤트. */
  readonly events: readonly ComputerUseOverlayEvent[];
  readonly placement?: 'top' | 'bottom';
}

const MAX_VISIBLE = 4;
/** 타이머가 만료 시각보다 조금 일찍 깨어나도 만료로 처리되게 하는 여유. */
const EXPIRY_MARGIN_MS = 20;

/** 만료되지 않은 최신 이벤트 최대 4건을 최신순으로 돌려준다. */
export function visibleOverlayEvents(events: readonly ComputerUseOverlayEvent[], nowMs: number): readonly ComputerUseOverlayEvent[] {
  return events.filter((event) => event.at + event.ttlMs > nowMs).slice(-MAX_VISIBLE).reverse();
}

/** 단위(픽셀·정규화)를 추측하지 않고 받은 좌표를 그대로 글자로 만든다. */
export function overlayPositionText({ x, y }: Pick<ComputerUseOverlayEvent, 'x' | 'y'>): string | null {
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return `위치 (${round(x)}, ${round(y)})`;
}

/** 입력 원문은 비밀번호일 수 있으므로 글자 수 형식이 아니면 화면에 내보내지 않는다. */
export function overlayEventLabel({ action, label }: Pick<ComputerUseOverlayEvent, 'action' | 'label'>): string {
  if (action === 'desktop_type' && !/^텍스트 입력 \(\d+자\)$/.test(label)) return '텍스트 입력';
  return label;
}

export function ComputerUseOverlay({ events, placement = 'top' }: ComputerUseOverlayProps) {
  const [tick, refresh] = useReducer((count: number) => count + 1, 0);
  const now = Date.now();
  const visible = visibleOverlayEvents(events, now);
  const nextExpiry = visible.length > 0 ? Math.min(...visible.map((event) => event.at + event.ttlMs)) : null;

  useEffect(() => {
    if (nextExpiry === null) return undefined;
    const timer = setTimeout(refresh, Math.max(0, nextExpiry - Date.now()) + EXPIRY_MARGIN_MS);
    return () => clearTimeout(timer);
  }, [nextExpiry, tick]);

  if (visible.length === 0) return null;
  return (
    <aside className="v21-skydive-hud" data-placement={placement} role="status" aria-label="AI 조작 예정 안내">
      <ul className="v21-skydive-hud-list">
        {visible.map((event) => {
          const position = overlayPositionText(event);
          return (
            <li key={event.id} className="v21-skydive-hud-card">
              <strong>{overlayEventLabel(event)}</strong>
              {position !== null ? <span className="v21-skydive-hud-pos">{position}</span> : null}
            </li>
          );
        })}
      </ul>
      <p className="v21-skydive-hud-hint">마우스를 움직이거나 E-STOP을 누르면 즉시 중단됩니다.</p>
    </aside>
  );
}
