import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildPresetCustomProfile,
  CUSTOM_PERMISSION_CATEGORIES,
  getCategoryCheckState,
  LOCKED_SAFETY_INVARIANTS,
  normalizeCustomPermissionName,
  toggleCategoryGrants,
  toggleSubtopicGrant,
  type CustomPermissionCategory,
  type CustomPermissionPreset,
  type CustomPermissionProfile,
} from '../../logic/custom-permission-ui';
import { useDialog } from './useDialog';

const PRESETS = [
  ['ask', '확인 모드 기준'],
  ['proactive', '능동 모드 기준'],
  ['full-access', '전체 권한 기준'],
] as const satisfies readonly (readonly [CustomPermissionPreset, string])[];

export interface CustomPermissionModalProps {
  readonly profile?: CustomPermissionProfile | null;
  readonly onCancel: () => void;
  readonly onSave: (profile: CustomPermissionProfile) => void;
}

export function CustomPermissionModal({ profile, onCancel, onSave }: CustomPermissionModalProps) {
  const [draft, setDraft] = useState(() => profile ?? buildPresetCustomProfile('ask'));
  const [expanded, setExpanded] = useState<readonly CustomPermissionCategory[]>([CUSTOM_PERMISSION_CATEGORIES[0].id]);
  const panelRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    function keepFocusInside(event: FocusEvent) {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target)) {
        nameRef.current?.focus();
      }
    }
    document.addEventListener('focusin', keepFocusInside);
    return () => document.removeEventListener('focusin', keepFocusInside);
  }, []);
  useDialog(panelRef, onCancel);
  useEffect(() => { nameRef.current?.focus(); }, []);

  function trapTab(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled');
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (active === (event.shiftKey ? first : last) || active === panelRef.current) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  return (
    <div className="custom-permission-overlay">
      <form
        className="custom-permission-modal"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={trapTab}
        onSubmit={event => {
          event.preventDefault();
          onSave({ ...draft, name: normalizeCustomPermissionName(draft.name) });
        }}
      >
        <h2 id={`${id}-title`}>사용자지정 권한 설정</h2>
        <label className="custom-permission-name">
          권한 이름
          <input
            ref={nameRef}
            value={draft.name}
            onChange={event => setDraft({ ...draft, name: event.currentTarget.value })}
          />
        </label>
        <div className="custom-permission-presets" role="group" aria-label="권한 프리셋">
          {PRESETS.map(([preset, label]) => (
            <button key={preset} type="button" onClick={() => {
              setDraft(current => ({ ...current, grants: buildPresetCustomProfile(preset).grants }));
            }}>
              {label}
            </button>
          ))}
        </div>
        <div className="custom-permission-categories" role="group" aria-label="자동 허용 범주">
          {CUSTOM_PERMISSION_CATEGORIES.map(category => {
            const state = getCategoryCheckState(category.id, draft.grants);
            const isExpanded = expanded.includes(category.id);
            const itemsId = `${id}-${category.id}`;
            return (
              <div className="custom-permission-category" key={category.id}>
                <div className="custom-permission-category-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={state === 'checked'}
                      aria-checked={state === 'indeterminate' ? 'mixed' : state === 'checked'}
                      ref={input => { if (input) input.indeterminate = state === 'indeterminate'; }}
                      onChange={() => setDraft(current => ({
                        ...current, grants: toggleCategoryGrants(category.id, current.grants),
                      }))}
                    />
                    {category.label}
                  </label>
                  <button
                    type="button"
                    aria-label={`${category.label} ${isExpanded ? '접기' : '펼치기'}`}
                    aria-expanded={isExpanded}
                    aria-controls={itemsId}
                    onClick={() => setExpanded(current => isExpanded
                      ? current.filter(categoryId => categoryId !== category.id)
                      : [...current, category.id])}
                  >
                    {isExpanded ? '▴' : '▾'}
                  </button>
                </div>
                <div className="custom-permission-items" id={itemsId} hidden={!isExpanded}>
                  {isExpanded && category.items.map(item => (
                    <label key={item.id}>
                      <input
                        type="checkbox"
                        checked={draft.grants[item.id] === true}
                        onChange={() => setDraft(current => ({
                          ...current, grants: toggleSubtopicGrant(item.id, current.grants),
                        }))}
                      />
                      {item.label}
                      {'risk' in item && (
                        <span className={`custom-permission-badge custom-permission-risk-${item.risk}`}>
                          {item.risk === 'high' ? '고위험' : '주의'}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <fieldset className="custom-permission-safety">
          <legend>항상 잠금 안전선</legend>
          {LOCKED_SAFETY_INVARIANTS.map(item => (
            <label key={item.id}>
              <input type="checkbox" checked disabled />
              <span aria-hidden="true">🔒</span>
              {item.label}
            </label>
          ))}
        </fieldset>
        <div className="custom-permission-actions">
          <button type="button" onClick={onCancel}>취소</button>
          <button className="custom-permission-save" type="submit">저장 후 적용</button>
        </div>
      </form>
    </div>
  );
}
