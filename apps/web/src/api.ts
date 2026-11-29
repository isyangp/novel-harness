import type {
  BookDnaCard,
  ChapterNode,
  CharacterState,
  CrewPreset,
  CrewRole,
  DirectorDirective,
  HarnessRuntimeConfig,
  HookCard,
  LookAheadJobStatus,
  PilotBatch,
  ProjectDetailResponse,
  RegisteredPluginInfo,
  StepTelemetry,
  StoryBranch,
  StoryCustomization,
  StoryProject,
} from '@novel-harness/contracts';

export interface CatalogResponse {
  hooks: HookCard[];
  presets: CrewPreset[];
  roleLabels: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }>;
  plugins: RegisteredPluginInfo[];
  runtimeConfig: HarnessRuntimeConfig;
}

export interface ProviderTestResponse {
  ok: boolean;
  providerId: string;
  type: string;
  latencyMs: number;
  message: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  getCatalog: () => request<CatalogResponse>('/api/catalog'),
  listProjects: () => request<{ projects: StoryProject[] }>('/api/projects'),
  getProject: (id: string) => request<ProjectDetailResponse>(`/api/projects/${id}`),
  deleteProject: (id: string) =>
    request<{ deleted: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  decodeDna: (query: string) =>
    request<{ dnaCard: BookDnaCard; telemetry: StepTelemetry }>('/api/dna/decode', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  createFromHook: (payload: {
    hookId: string;
    customization?: Partial<StoryCustomization>;
    title?: string;
  }) =>
    request<ProjectDetailResponse>('/api/projects/from-hook', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createFromDna: (payload: {
    dnaCard: BookDnaCard;
    customization?: Partial<StoryCustomization>;
    title?: string;
  }) =>
    request<ProjectDetailResponse>('/api/projects/from-dna', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reshootPilots: (projectId: string, feedback?: string) =>
    request<{ batch: PilotBatch; detail: ProjectDetailResponse }>(
      `/api/projects/${projectId}/pilots`,
      {
        method: 'POST',
        body: JSON.stringify({ feedback }),
      },
    ),

  selectPilot: (projectId: string, pilotId: string) =>
    request<ProjectDetailResponse>(`/api/projects/${projectId}/pilots/${pilotId}/select`, {
      method: 'POST',
    }),

  nextChapter: (projectId: string, branchId?: string) =>
    request<{ chapter: ChapterNode; detail: ProjectDetailResponse }>(
      `/api/projects/${projectId}/chapters/next`,
      {
        method: 'POST',
        body: JSON.stringify({ branchId }),
      },
    ),

  getLookAhead: (projectId: string) =>
    request<{ lookAhead: LookAheadJobStatus }>(`/api/projects/${projectId}/lookahead`),

  sendDirective: (
    projectId: string,
    payload: {
      branchId?: string;
      kind: DirectorDirective['kind'];
      label?: string;
      instruction: string;
      selectedExcerpt?: string;
      retakeCurrentChapter?: boolean;
    },
  ) =>
    request<{ detail: ProjectDetailResponse; retakenChapter?: ChapterNode }>(
      `/api/projects/${projectId}/directives`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  forkUniverse: (
    projectId: string,
    payload: {
      fromChapterId: string;
      branchName?: string;
      hypothesis: string;
      autoProduceFirstChapter?: boolean;
    },
  ) =>
    request<{ branch: StoryBranch; detail: ProjectDetailResponse }>(
      `/api/projects/${projectId}/fork`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  switchBranch: (projectId: string, branchId: string) =>
    request<ProjectDetailResponse>(
      `/api/projects/${projectId}/branches/${branchId}/switch`,
      { method: 'POST' },
    ),

  pinFutureBeat: (projectId: string, instruction: string, targetWithinChapters = 4) =>
    request<ProjectDetailResponse>(`/api/projects/${projectId}/future-beats`, {
      method: 'POST',
      body: JSON.stringify({ instruction, targetWithinChapters }),
    }),

  patchCharacter: (projectId: string, charId: string, patch: Partial<CharacterState>) =>
    request<ProjectDetailResponse>(`/api/projects/${projectId}/characters/${charId}`, {
      method: 'PATCH',
      body: JSON.stringify({ patch }),
    }),

  switchPreset: (projectId: string, presetId: string) =>
    request<ProjectDetailResponse>(`/api/projects/${projectId}/preset`, {
      method: 'POST',
      body: JSON.stringify({ presetId }),
    }),

  updateRuntimeConfig: (config: Partial<HarnessRuntimeConfig>) =>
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
};
