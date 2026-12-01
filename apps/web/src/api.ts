import type {
  ArchivedVolumeRecord,
  ChapterNode,
  CharacterSecretDiary,
  CrewPreset,
  CrewRole,
  CuratedPickItem,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  HarnessRuntimeConfig,
  HookCard,
  LocalRuntimeDetectionStatus,
  LookAheadJobStatus,
  PresentationMode,
  ProjectDetailResponse,
  RegisteredPluginInfo,
  RuntimeConfigPatch,
  StoryBranch,
  StoryProject,
  StoryWorkspaceSnapshot,
  WorkspacePatch,
} from '@novel-harness/contracts';

export interface CatalogResponse {
  hooks: HookCard[];
  presets: CrewPreset[];
  roleLabels: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }>;
  plugins: RegisteredPluginInfo[];
  runtimeConfig: HarnessRuntimeConfig;
  curatedPicks?: CuratedPickItem[];
}

export interface BatchExportFile {
  projectId: string;
  filename: string;
  content: string;
  chapterCount: number;
}

export interface ProviderTestResponse {
  ok: boolean;
  providerId: string;
  type: string;
  latencyMs: number;
  message: string;
}

export interface WorkspaceResponse {
  branchId: string;
  revision: number;
  workspace: StoryWorkspaceSnapshot;
}

export class WorkspaceConflictError extends Error {
  constructor(message: string, public readonly latest: WorkspaceResponse) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  } & Partial<WorkspaceResponse> & T;
  if (!res.ok) {
    if (res.status === 409 && data.code === 'REVISION_CONFLICT' &&
        data.branchId && data.revision !== undefined && data.workspace) {
      throw new WorkspaceConflictError(data.error ?? '手记版本冲突', {
        branchId: data.branchId,
        revision: data.revision,
        workspace: data.workspace,
      });
    }
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  getCatalog: () => request<CatalogResponse>('/api/catalog'),
  listProjects: (mode: PresentationMode = 'reader') =>
    request<{ projects: StoryProject[] }>(`/api/projects?mode=${mode}`),
  getProject: (id: string, mode: PresentationMode = 'reader') =>
    request<ProjectDetailResponse>(`/api/projects/${id}?mode=${mode}`),
  deleteProject: (id: string) =>
    request<{ deleted: boolean; curatedPicks?: CuratedPickItem[] }>(`/api/projects/${id}`, {
      method: 'DELETE',
    }),

  batchDeleteProjects: (projectIds: string[]) =>
    request<{ deletedIds: string[]; curatedPicks: CuratedPickItem[] }>(
      '/api/projects/batch-delete',
      {
        method: 'POST',
        body: JSON.stringify({ projectIds }),
      },
    ),

  batchExportProjects: (projectIds: string[]) =>
    request<{ files: BatchExportFile[] }>('/api/projects/batch-export', {
      method: 'POST',
      body: JSON.stringify({ projectIds }),
    }),

  getExportTxtUrl: (projectId: string, branchId?: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/export.txt${
      branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''
    }`,

  // Curated Picks ("今日拾遗")
  getCuratedPicks: () => request<{ picks: CuratedPickItem[] }>('/api/curated'),

  addCuratedProjects: (projectIds: string[]) =>
    request<{ picks: CuratedPickItem[] }>('/api/curated', {
      method: 'POST',
      body: JSON.stringify({ projectIds }),
    }),

  removeCuratedPick: (pickIdOrProjectId: string) =>
    request<{ picks: CuratedPickItem[] }>(
      `/api/curated/${encodeURIComponent(pickIdOrProjectId)}`,
      { method: 'DELETE' },
    ),

  // v3.0 Frontstage Empathy Intake (supports formal multi-round /start -> /turn -> /commit)
  startIntake: (
    query: string,
    options?: {
      userExcerpt?: string;
      flowMode?: 'formal' | 'legacy';
      maxRounds?: number;
    },
  ) =>
    request<{ session: EmpathyIntakeSession }>('/api/intake/start', {
      method: 'POST',
      body: JSON.stringify({ query, ...options }),
    }),

  advanceIntake: (
    payload: {
      sessionId: string;
      choice?: EmpathyIntakeChoice;
      choices?: EmpathyIntakeChoice[];
      userExcerpt?: string;
    },
    signal?: AbortSignal,
  ) =>
    request<{ session: EmpathyIntakeSession }>('/api/intake/turn', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  commitIntake: (
    payload: {
      sessionId?: string;
      queryFallback?: string;
      userExcerpt?: string;
      choices?: EmpathyIntakeChoice[];
      skipAll?: boolean;
    },
    signal?: AbortSignal,
  ) =>
    request<{ project: StoryProject; detail: ProjectDetailResponse }>('/api/intake/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  // v3.0 True SSE Streaming Chapter Generation
  async streamNextChapter(
    projectId: string,
    params: {
      branchId?: string;
      mode?: PresentationMode;
      signal?: AbortSignal;
      onToken: (chunk: string) => void;
      onDone: (payload: { chapter: ChapterNode; detail: ProjectDetailResponse }) => void;
    },
  ): Promise<void> {
    const mode = params.mode ?? 'reader';
    const res = await fetch(`/api/projects/${projectId}/chapters/stream?mode=${mode}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ branchId: params.branchId, mode }),
      signal: params.signal,
    });

    if (!res.ok || !res.body) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `流式生成失败 (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';
    let doneReceived = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        let eventName = currentEvent;
        let dataLine = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;

        const parsed = JSON.parse(dataLine) as Record<string, unknown>;
        if (eventName === 'token' && typeof parsed.chunk === 'string') {
          params.onToken(parsed.chunk);
        } else if (eventName === 'done') {
          doneReceived = true;
          params.onDone(parsed as { chapter: ChapterNode; detail: ProjectDetailResponse });
        } else if (eventName === 'error') {
          throw new Error(typeof parsed.error === 'string' ? parsed.error : '生成中断');
        }
        currentEvent = 'message';
      }
    }

    if (!doneReceived && !params.signal?.aborted) {
      throw new Error('章节流提前结束，请重试');
    }
  },

  // v3.0 Reader Light-Note Gravity Queue
  submitReaderNote: (
    projectId: string,
    payload: { branchId?: string; note: string; selectedExcerpt?: string },
    mode: PresentationMode = 'reader',
  ) =>
    request<{ ok: boolean; detail: ProjectDetailResponse }>(
      `/api/projects/${projectId}/notes?mode=${mode}`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getLookAhead: (projectId: string) =>
    request<{ lookAhead: LookAheadJobStatus }>(`/api/projects/${projectId}/lookahead`),

  forkUniverse: (
    projectId: string,
    payload: {
      fromChapterId: string;
      branchName?: string;
      hypothesis: string;
      autoProduceFirstChapter?: boolean;
    },
    mode: PresentationMode = 'reader',
  ) =>
    request<{ branch: StoryBranch; detail: ProjectDetailResponse }>(
      `/api/projects/${projectId}/fork?mode=${mode}`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  switchBranch: (projectId: string, branchId: string, mode: PresentationMode = 'reader') =>
    request<ProjectDetailResponse>(
      `/api/projects/${projectId}/branches/${branchId}/switch?mode=${mode}`,
      { method: 'POST' },
    ),

  // Root Mode Only APIs
  getWorkspace: (projectId: string, branchId?: string) =>
    request<WorkspaceResponse>(
      `/api/projects/${projectId}/workspace${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
    ),

  updateWorkspace: (
    projectId: string,
    payload: {
      branchId?: string;
      baseRevision?: number;
      patch: WorkspacePatch;
      deletedCodexIds?: string[];
      deletedSummaryChapters?: number[];
    },
  ) =>
    request<WorkspaceResponse>(
      `/api/projects/${projectId}/workspace`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  restoreWorkspaceArchive: (
    projectId: string,
    payload: { branchId?: string; archiveId?: string; baseRevision?: number },
  ) =>
    request<WorkspaceResponse & { restoredVolume: ArchivedVolumeRecord | null }>(
      `/api/projects/${projectId}/workspace/restore-archive`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  generateActorWhisper: (projectId: string, chapterId: string) =>
    request<{ diaries: CharacterSecretDiary[]; fromCache: boolean }>(
      `/api/projects/${projectId}/chapters/${chapterId}/actor-whisper`,
      { method: 'POST' },
    ),

  retryChapterScribe: (projectId: string, chapterId: string) =>
    request<{
      chapter: ChapterNode;
      workspace: StoryWorkspaceSnapshot;
      revision: number;
      mode: 'head_full' | 'historical_backfill';
    }>(`/api/projects/${projectId}/chapters/${chapterId}/retry-scribe`, {
      method: 'POST',
    }),

  updateRuntimeConfig: (config: RuntimeConfigPatch) =>
    request<{ runtimeConfig: HarnessRuntimeConfig }>('/api/runtime/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  switchProvider: (providerId: string, model?: string) =>
    request<{ runtimeConfig: HarnessRuntimeConfig }>('/api/runtime/switch-provider', {
      method: 'POST',
      body: JSON.stringify({ providerId, model }),
    }),

  testProvider: (providerId: string) =>
    request<ProviderTestResponse>('/api/runtime/test-provider', {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),

  detectLocalRuntimes: (providerId?: string) =>
    request<{ runtimes: LocalRuntimeDetectionStatus[] }>(
      `/api/runtime/local-runtimes${providerId ? `?providerId=${encodeURIComponent(providerId)}` : ''}`,
    ),
};
