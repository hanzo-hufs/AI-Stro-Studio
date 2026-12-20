/**
 * 앱 진입 흐름.
 * - IPC 연결(Phase 4C 배선): setup:diagnose → (미충족) 첫 실행 설정 → project:list → (없음) 5단계 마법사 → 4-Zone 지휘실.
 * - IPC 미연결(단독 실행·스모크): 합성 데모 프로젝트로 지휘실을 바로 띄운다(데모 배너 표시).
 */

import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { ProjectSummary, SetupDiagnoseResult } from '../../contracts/ipc-channels';
import { TitleBar } from './components/shell/TitleBar';

const Studio = lazy(() => import('./components/shell/Studio').then((m) => ({ default: m.Studio })));
const FirstRunSetup = lazy(() => import('./components/setup/FirstRunSetup').then((m) => ({ default: m.FirstRunSetup })));
const ProjectWizard = lazy(() => import('./components/wizard/ProjectWizard').then((m) => ({ default: m.ProjectWizard })));
const APP_LAZY_FALLBACK = <div className="lazy-loading small muted">화면 불러오는 중…</div>;
import { errorText, getIpc } from './data/bridge';
import { DEMO_DIAGNOSE, DEMO_PROJECTS } from './data/demo';
import { useGlobal } from './data/useGlobal';
import { resolveAppLanguage } from './logic/i18n';
import { THEME_NAMES, type ThemeName } from './logic/tokens';
import './styles/work-tree.css';

type Phase = 'boot' | 'setup' | 'wizard' | 'studio' | 'error';

const THEME_KEY = 'aistro.theme';

function initialTheme(): ThemeName {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved && (THEME_NAMES as readonly string[]).includes(saved)) return saved as ThemeName;
  } catch {
    // 저장소 접근 불가 시 기본 테마
  }
  return 'nocturne';
}

export function App() {
  const ipc = getIpc();
  const global = useGlobal();
  const [theme, setTheme] = useState<ThemeName>(initialTheme);
  const [phase, setPhase] = useState<Phase>(ipc ? 'boot' : 'studio');
  const [diagnose, setDiagnose] = useState<SetupDiagnoseResult | null>(ipc ? null : DEMO_DIAGNOSE);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>(ipc ? [] : DEMO_PROJECTS);
  const [activeId, setActiveId] = useState<string | null>(ipc ? null : (DEMO_PROJECTS[0]?.id ?? null));
  const [overlay, setOverlay] = useState<'none' | 'setup' | 'wizard'>('none');
  const [pendingSetup, setPendingSetup] = useState<{ readonly projectId: string; readonly topic: string } | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    if (!ipc) return;
    setTheme((current) => current === global.settings.theme ? current : global.settings.theme);
  }, [ipc, global.settings.theme]);

  // 레이아웃 효과로 먼저 적용: 자식(터미널)의 일반 효과가 새 테마 CSS 변수를 읽도록.
  useLayoutEffect(() => {
    const root = document.documentElement;
    for (const t of THEME_NAMES) root.classList.toggle(`theme-${t}`, t === theme);
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // 무시
    }
  }, [theme]);

  const loadProjects = useCallback(async () => {
    if (!ipc) return;
    const list = await ipc.invoke('project:list', {});
    setProjects(list.projects);
    const first = list.projects[0];
    if (first) {
      setActiveId(first.id);
      setPhase('studio');
    } else {
      setPhase('wizard');
    }
  }, [ipc]);

  // IPC 부팅 흐름
  useEffect(() => {
    if (!ipc) return;
    let alive = true;
    (async () => {
      try {
        const r = await ipc.invoke('setup:diagnose', {});
        if (!alive) return;
        setDiagnose(r);
        if (!r.readyForFreeStart) setPhase('setup');
        else await loadProjects();
      } catch (e) {
        if (!alive) return;
        setBootError(errorText(e));
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [ipc, loadProjects]);

  const onCreated = (p: ProjectSummary, topic = '') => {
    setProjects((prev) => [p, ...prev.filter((x) => x.id !== p.id)]);
    setActiveId(p.id);
    setOverlay('none');
    setPendingSetup({ projectId: p.id, topic });
    setPhase('studio');
    void global.refreshSettings?.();
  };

  const onDiagnosed = useCallback((r: SetupDiagnoseResult) => setDiagnose(r), []);

  // 마법사 2단계 4사 자동 감지(DEC-47): 감지 결과 · 전역 폴백 요금제 · [요금제 다시 감지 ↻](quota:probe force).
  const wizardQuotaProps = {
    quota: global.quota,
    fallbackPlans: global.settings.fallbackPlans,
    planOverrides: global.settings.planOverrides,
    quotaBusy: global.probing,
    onRefreshQuota: async () => {
      if (!(await global.probe(true))) throw new Error('요금제·한도 감지 호출이 실패했습니다.');
    },
  };

  const onProjectUpdated = useCallback((p: ProjectSummary) => setProjects((prev) => prev.map((x) => (x.id === p.id ? p : x))), []);

  const titleBarProjectName = projects.find((project) => project.id === activeId)?.name ?? '새 프로젝트';
  const lang = resolveAppLanguage(global.settings.language);
  const onSelectProject = (id: string) => {
    setActiveId(id);
    global.refreshBgStatus();
  };

  const onProjectDeleted = useCallback(
    (projectId: string) => {
      const rest = projects.filter((p) => p.id !== projectId);
      setProjects(rest);
      if (pendingSetup?.projectId === projectId) setPendingSetup(null);
      if (activeId === projectId) {
        const next = rest[0]?.id ?? null;
        setActiveId(next);
        if (next === null) setPhase('wizard');
      }
    },
    [projects, activeId, pendingSetup],
  );

  if (phase === 'boot') {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} />
        <div className="app-content"><div className="fullscreen">
          <div className="empty">환경 진단 중…</div>
        </div></div>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} />
        <div className="app-content"><div className="fullscreen">
          <div className="panel">
            <div className="panel-body">
              <div className="alert alert-err" role="alert">
                <span className="alert-badge">오류</span>
                <span>앱 초기화에 실패했습니다: {bootError}</span>
              </div>
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                다시 시도
              </button>
            </div>
          </div>
        </div></div>
      </div>
    );
  }

  if (phase === 'setup') {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} />
        <div className="app-content"><Suspense fallback={APP_LAZY_FALLBACK}><FirstRunSetup initial={diagnose} onDiagnosed={onDiagnosed} onEnter={() => void loadProjects().catch((e: unknown) => (setBootError(errorText(e)), setPhase('error')))} /></Suspense></div>
      </div>
    );
  }

  if (phase === 'wizard' || activeId === null) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} />
        <div className="app-content"><Suspense fallback={APP_LAZY_FALLBACK}><ProjectWizard {...wizardQuotaProps} onCancel={projects.length > 0 && activeId !== null ? () => setPhase('studio') : undefined} onCreated={onCreated} /></Suspense></div>
      </div>
    );
  }

  return (
    <>
      <div className="app-shell">
        <TitleBar
          projectName={titleBarProjectName}
          lang={lang}
          bgStatusMap={global.bgStatusMap}
          projects={projects}
          activeId={activeId}
          onSelectProject={onSelectProject}
        />
        <div className="app-content">
          <Suspense fallback={APP_LAZY_FALLBACK}>
          <Studio
            projects={projects}
            activeId={activeId}
            theme={theme}
            diagnose={diagnose}
            global={global}
            onProjectUpdated={onProjectUpdated}
            onProjectDeleted={onProjectDeleted}
            onTheme={setTheme}
            onSelectProject={onSelectProject}
            onCreateProject={() => setOverlay('wizard')}
            onOpenSetup={() => setOverlay('setup')}
            inert={overlay !== 'none'}
            pendingSetup={pendingSetup}
            onFinishPendingSetup={() => setPendingSetup(null)}
          />
          </Suspense>
        </div>
      </div>
      <Suspense fallback={null}>
        {overlay === 'wizard' && <ProjectWizard {...wizardQuotaProps} onCancel={() => setOverlay('none')} onCreated={onCreated} />}
        {overlay === 'setup' && <FirstRunSetup initial={diagnose} onDiagnosed={onDiagnosed} onEnter={() => setOverlay('none')} onCancel={() => setOverlay('none')} />}
      </Suspense>
    </>
  );
}
