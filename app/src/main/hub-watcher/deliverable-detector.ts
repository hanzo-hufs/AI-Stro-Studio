import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { HubEvent } from '../../../contracts/hub-events';
import { isAllowedLocalhostUrl, previewKindFromPath } from '../../../contracts/preview-viewer';
import type { ParsedReport } from './report-parser';
import { inside, workspaceFile, workspaceRelativePath } from './workspace-path';

type DeliverableEvent = Extract<HubEvent, { type: 'deliverable.detected' }>;

const MAX_REPORT_FOLDER_FILES = 24;

/** 드라이브 절대 경로는 실제 위치가 워크스페이스 안일 때만 상대 경로로 바꾼다. 그 외는 기존 상대 경로 규칙 그대로. */
async function toWorkspaceRelative(root: string, candidate: string): Promise<string | null> {
  if (!/^[a-z]:[\\/]/i.test(candidate)) return workspaceRelativePath(candidate);
  if (!workspaceRelativePath(candidate.slice(3))) return null; // `..`·제어 문자·대체 스트림 거부
  try {
    const base = await realpath(root);
    const resolved = await realpath(candidate);
    return inside(base, resolved) ? workspaceRelativePath(path.relative(base, resolved)) : null;
  } catch {
    return null;
  }
}

/** `_ai_hub/<ai>/reports/<taskId>/` 직계의 프리뷰 지원 파일. 폴더·파일 심볼릭링크는 제외한다. */
async function reportFolderFiles(root: string, { ai, taskId }: ParsedReport['event']): Promise<string[]> {
  const folder = `_ai_hub/${ai}/reports/${taskId}`;
  const absolute = path.join(root, folder);
  try {
    if (!(await lstat(absolute)).isDirectory()) return [];
    return (await readdir(absolute, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && previewKindFromPath(entry.name))
      .map((entry) => `${folder}/${entry.name}`)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .slice(0, MAX_REPORT_FOLDER_FILES);
  } catch {
    return []; // 하위 폴더가 없는 보고서가 일반적이다.
  }
}

export async function detectDeliverables(root: string, report: ParsedReport, now = Date.now): Promise<DeliverableEvent[]> {
  if (report.event.state !== 'COMPLETE' && report.hasExactCompleteMarker !== true) return [];
  const detectedAt = new Date(now()).toISOString();
  const sourceTaskId = report.event.taskId;
  const events: DeliverableEvent[] = [];
  const seenFiles = new Set<string>();
  const candidates = [...(report.section3Paths ?? report.event.declaredPaths ?? []), ...await reportFolderFiles(root, report.event)];
  for (const candidate of candidates) {
    const relative = await toWorkspaceRelative(root, candidate);
    const kind = relative && previewKindFromPath(relative);
    if (!relative || !kind) continue;
    try {
      const file = await workspaceFile(root, relative);
      if (seenFiles.has(file.resolved)) continue;
      seenFiles.add(file.resolved);
      events.push({ type: 'deliverable.detected', kind, path: file.name, sizeBytes: file.sizeBytes,
        sourceTaskId, origin: 'report-section3', detectedAt });
    } catch {
      // 파일이 없거나 경계 검증에 실패하면 프리뷰 후보로 내보내지 않는다.
    }
  }
  const seenUrls = new Set<string>();
  for (const line of report.section5) {
    for (const url of line.match(/https?:\/\/[^\s<>"'`)]+/gi) ?? []) {
      if (!isAllowedLocalhostUrl(url)) continue;
      try {
        const parsed = new URL(url);
        if (parsed.username || parsed.password || parsed.port === '0' || seenUrls.has(parsed.href)) continue;
        seenUrls.add(parsed.href);
        events.push({ type: 'deliverable.detected', kind: 'web', path: url, sizeBytes: 0,
          sourceTaskId, origin: 'localhost-url', detectedAt });
      } catch {
        // 잘못된 포트 등 URL 파서가 거부한 경우.
      }
    }
  }
  return events;
}
