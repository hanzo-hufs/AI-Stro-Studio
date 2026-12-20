import type { HubEvent } from '../../../contracts/hub-events';
import { isAllowedLocalhostUrl, previewKindFromPath } from '../../../contracts/preview-viewer';
import type { ParsedReport } from './report-parser';
import { workspaceFile, workspaceRelativePath } from './workspace-path';

type DeliverableEvent = Extract<HubEvent, { type: 'deliverable.detected' }>;

export async function detectDeliverables(root: string, report: ParsedReport, now = Date.now): Promise<DeliverableEvent[]> {
  if (report.event.state !== 'COMPLETE') return [];
  const detectedAt = new Date(now()).toISOString();
  const sourceTaskId = report.event.taskId;
  const events: DeliverableEvent[] = [];
  const seenFiles = new Set<string>();
  for (const candidate of report.event.declaredPaths ?? []) {
    const relative = workspaceRelativePath(candidate);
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
