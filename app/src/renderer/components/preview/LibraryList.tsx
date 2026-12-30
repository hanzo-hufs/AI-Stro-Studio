/**
 * TASK-086: 라이브러리 목록 화면. 날짜(최신순) → 부서로 묶어 보이고, 항목을 고르면 미리보기로 들어간다.
 * 분류 계산은 logic/library.ts(순수 함수)가 맡고 여기서는 그리기만 한다.
 */

import { useMemo, useState } from 'react';
import type { PreviewEntry } from '../../../../contracts/ipc-channels';
import type { PreviewSource } from '../../../../contracts/preview-viewer';
import { buildLibrary, shortenFolder } from '../../logic/library';
import type { DispatchRole } from '../../logic/dispatch';
import type { AiKey } from '../../logic/wizard';
import { collectPreviewFormatOptions, filterPreviewsByFormat, resolveActivePreviewFormat, type PreviewFormatFilterValue } from '../../logic/preview-filter';
import { previewKindLabel, sourceKind } from '../../preview/registry';

interface Props {
  readonly entries: readonly PreviewEntry[];
  readonly newPreviewPaths: ReadonlySet<string>;
  readonly roles: readonly DispatchRole[];
  readonly taskAi: Readonly<Record<string, AiKey>>;
  readonly onOpen: (source: PreviewSource) => void;
  /** 테스트용: 기준 시각·시간대·초기 필터를 고정한다. */
  readonly now?: number;
  readonly utcOffsetMinutes?: number;
  readonly initialDept?: string | null;
  readonly initialFormat?: PreviewFormatFilterValue;
}

/** 화면 밖 카드는 배치·그리기를 건너뛴다. JSX `style=` 없이 DOM으로 넣고(DEC-33), 초점 테두리가 잘리지 않게 여유를 둔다. */
function skipOffscreen(el: HTMLLIElement | null): void {
  el?.style.setProperty('content-visibility', 'auto');
  el?.style.setProperty('contain-intrinsic-size', 'auto 48px');
  el?.style.setProperty('overflow-clip-margin', '4px');
}

export function LibraryList({ entries, newPreviewPaths, roles, taskAi, onOpen, now, utcOffsetMinutes, initialDept = null, initialFormat = 'all' }: Props) {
  const [dept, setDept] = useState<string | null>(initialDept);
  const [format, setFormat] = useState<PreviewFormatFilterValue>(initialFormat);
  const formatOptions = useMemo(() => collectPreviewFormatOptions(entries), [entries]);
  const activeFormat = resolveActivePreviewFormat(entries, format);
  const filteredEntries = useMemo(() => filterPreviewsByFormat(entries, activeFormat), [entries, activeFormat]);
  const view = useMemo(
    () => buildLibrary(filteredEntries, { now: now ?? Date.now(), utcOffsetMinutes: utcOffsetMinutes ?? -new Date().getTimezoneOffset(), roles, taskAi, newPaths: newPreviewPaths }, dept),
    [filteredEntries, now, utcOffsetMinutes, roles, taskAi, newPreviewPaths, dept],
  );
  const activeDept = dept !== null && view.departments.some((d) => d.key === dept) ? dept : '';

  if (entries.length === 0) {
    return (
      <div className="library-list" aria-label="산출물 목록">
        <div className="slot muted">아직 산출물이 없습니다. 작업이 끝나 산출물이 생기면 여기에 날짜·부서별로 모입니다.</div>
      </div>
    );
  }

  return (
    <div className="library-list" aria-label="산출물 목록">
      <div className="library-filter">
        <label htmlFor="library-dept-filter" className="small secondary">
          부서
        </label>
        <select id="library-dept-filter" className="select" aria-label="부서 필터" value={activeDept} onChange={(e) => setDept(e.target.value === '' ? null : e.target.value)}>
          <option value="">전체 ({view.total})</option>
          {view.departments.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label} ({d.count})
            </option>
          ))}
        </select>
        <label htmlFor="library-format-filter" className="small secondary">
          서식
        </label>
        <select id="library-format-filter" className="select" aria-label="파일 서식 필터" value={activeFormat} onChange={(e) => setFormat(e.target.value as PreviewFormatFilterValue)}>
          <option value="all">전체 ({entries.length})</option>
          {formatOptions.map((o) => (
            <option key={o.kind} value={o.kind}>
              {o.label} ({o.count})
            </option>
          ))}
        </select>
      </div>
      {view.total === 0 && <div className="slot muted">선택한 조건에 맞는 산출물이 없습니다.</div>}
      <div className="library-scroll">
        {view.days.map((day) => (
          <section key={day.key} className="library-day-group" aria-label={day.label}>
            <h3 className="library-day">{day.label}</h3>
            {day.departments.map((group) => (
              <div key={group.key} className="library-dept-group">
                <h4 className="library-dept">
                  {group.label} <span className="muted">· {group.items.length}</span>
                </h4>
                <ul className="library-items">
                  {group.items.map((item) => (
                    <li key={item.id} ref={skipOffscreen}>
                      <button type="button" className="library-item" title={item.fullPath} onClick={() => onOpen(item.source)}>
                        <span className="library-item-main">
                          <strong className="library-name">{item.fileName}</strong>
                          {item.folder !== '' && <span className="library-folder small secondary">{shortenFolder(item.folder)}</span>}
                        </span>
                        <span className="library-item-meta small">
                          <span className="pill tone-accent" data-kind={sourceKind(item.source)}>{previewKindLabel(sourceKind(item.source))}</span>
                          {item.taskId && <span className="secondary">{item.taskId}</span>}
                          {item.time !== '' && <span className="secondary">{item.time}</span>}
                          {item.isNew && <span className="pill tone-done">새 시안</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
