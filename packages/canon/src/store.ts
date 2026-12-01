import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CanonEvent,
  CanonEventType,
  ChapterNode,
  CharacterState,
  CuratedPickItem,
  DirectorDirective,
  FutureBeat,
  HarnessRuntimeConfig,
  PendingReaderNote,
  StoryBranch,
  StoryProject,
  StoryWorkspaceSnapshot,
  WorldSnapshot,
} from '@novel-harness/contracts';

interface BranchOverlay {
  pendingDirectives: DirectorDirective[];
  futureBeats: FutureBeat[];
  characterPatches: Record<string, Partial<CharacterState>>;
  workspaceOverride?: StoryWorkspaceSnapshot;
}

interface PreproducedRow {
  chapter_id: string;
  project_id: string;
  branch_id: string;
  after_chapter_id: string;
  revision: number;
  data_json: string;
  created_at: string;
}

export class CanonStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS branches (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        parent_branch_id TEXT,
        fork_from_chapter_id TEXT,
        fork_from_chapter_number INTEGER NOT NULL DEFAULT 0,
        fork_hypothesis TEXT,
        head_chapter_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        base_snapshot_json TEXT NOT NULL,
        pending_overlay_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS chapters (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        parent_chapter_id TEXT,
        chapter_number INTEGER NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chapters_branch ON chapters(project_id, branch_id, chapter_number);

      CREATE TABLE IF NOT EXISTS preproduced_chapters (
        chapter_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        after_chapter_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_preproduced_lookup
        ON preproduced_chapters(project_id, branch_id, after_chapter_id, revision);

      CREATE TABLE IF NOT EXISTS canon_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        chapter_number INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_project ON canon_events(project_id, created_at);

      CREATE TABLE IF NOT EXISTS runtime_config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---------- Runtime Config ----------

  getRuntimeConfig(): HarnessRuntimeConfig | null {
    const row = this.db
      .prepare('SELECT value_json FROM runtime_config WHERE key = ?')
      .get('harness_runtime_config') as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as HarnessRuntimeConfig) : null;
  }

  saveRuntimeConfig(config: HarnessRuntimeConfig): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runtime_config (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run('harness_runtime_config', JSON.stringify(config), now);
  }

  // ---------- Curated Picks ("今日拾遗" Persistence, Zero-DDL) ----------

  getCuratedPicks(): CuratedPickItem[] | null {
    const row = this.db
      .prepare('SELECT value_json FROM runtime_config WHERE key = ?')
      .get('study_curated_picks') as { value_json: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value_json);
      return Array.isArray(parsed) ? (parsed as CuratedPickItem[]) : null;
    } catch {
      return null;
    }
  }

  saveCuratedPicks(picks: CuratedPickItem[]): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runtime_config (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run('study_curated_picks', JSON.stringify(picks), now);
  }

  // ---------- Projects ----------

  createProject(
    project: StoryProject,
    initialBranch: StoryBranch,
    initialSnapshot: WorldSnapshot,
  ): void {
    const now = new Date().toISOString();
    const emptyOverlay = {
      pendingDirectives: [] as DirectorDirective[],
      futureBeats: [] as FutureBeat[],
      characterPatches: {} as Record<string, Partial<CharacterState>>,
    };

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'INSERT INTO projects (id, data_json, created_at, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(project.id, JSON.stringify(project), project.createdAt || now, project.updatedAt || now);

      this.db
        .prepare(
          `INSERT INTO branches (
             id, project_id, name, parent_branch_id, fork_from_chapter_id,
             fork_from_chapter_number, fork_hypothesis, head_chapter_id,
             revision, base_snapshot_json, pending_overlay_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          initialBranch.id,
          project.id,
          initialBranch.name,
          initialBranch.parentBranchId,
          initialBranch.forkFromChapterId,
          initialBranch.forkFromChapterNumber,
          initialBranch.forkHypothesis ?? null,
          initialBranch.headChapterId,
          1,
          JSON.stringify(initialSnapshot),
          JSON.stringify(emptyOverlay),
          initialBranch.createdAt || now,
        );

      this.appendEventInternal(project.id, initialBranch.id, 0, 'PROJECT_CREATED', {
        title: project.title,
        presetId: project.activePresetId,
        worldStage: project.customization.worldStage,
      });

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  updateProject(project: StoryProject): void {
    project.updatedAt = new Date().toISOString();
    this.db
      .prepare('UPDATE projects SET data_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(project), project.updatedAt, project.id);
  }

  deleteProject(projectId: string): void {
    this.db.prepare('DELETE FROM preproduced_chapters WHERE project_id = ?').run(projectId);
    this.db.prepare('DELETE FROM canon_events WHERE project_id = ?').run(projectId);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    const curated = this.getCuratedPicks();
    if (curated && curated.some((item) => item.projectId === projectId)) {
      this.saveCuratedPicks(curated.filter((item) => item.projectId !== projectId));
    }
  }

  /**
   * Read-only extraction of the actual model name recorded in generated chapters
   * (prioritizing `prose_renderer` / `screenwriter`). Never guesses from global config.
   */
  getProjectRealCreatorModel(projectId: string, activeBranchId?: string): string | undefined {
    const extractFromChapters = (chapters: ChapterNode[]): string | undefined => {
      for (let i = chapters.length - 1; i >= 0; i -= 1) {
        const steps = chapters[i]?.telemetry?.steps ?? [];
        const writerStep =
          steps.find((s) => s.role === 'prose_renderer' && s.model?.trim()) ??
          steps.find((s) => s.role === 'screenwriter' && s.model?.trim()) ??
          steps.find((s) => s.model?.trim());
        if (writerStep?.model?.trim()) {
          return writerStep.model.trim();
        }
      }
      return undefined;
    };

    if (activeBranchId) {
      const lineage = this.getChapterLineage(activeBranchId);
      const fromLineage = extractFromChapters(lineage);
      if (fromLineage) return fromLineage;
    }

    const rows = this.db
      .prepare(
        'SELECT data_json FROM chapters WHERE project_id = ? ORDER BY chapter_number DESC, created_at DESC LIMIT 8',
      )
      .all(projectId) as Array<{ data_json: string }>;
    if (rows.length === 0) return undefined;
    const chapters = rows.map((r) => JSON.parse(r.data_json) as ChapterNode).reverse();
    return extractFromChapters(chapters);
  }

  getProjectChapterCount(projectId: string, activeBranchId?: string): number {
    if (activeBranchId) {
      return this.getChapterLineage(activeBranchId).length;
    }
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM chapters WHERE project_id = ?')
      .get(projectId) as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  listProjects(): StoryProject[] {
    const rows = this.db
      .prepare('SELECT data_json FROM projects ORDER BY updated_at DESC')
      .all() as Array<{ data_json: string }>;
    return rows.map((r) => JSON.parse(r.data_json) as StoryProject);
  }

  getProject(projectId: string): StoryProject | null {
    const row = this.db
      .prepare('SELECT data_json FROM projects WHERE id = ?')
      .get(projectId) as { data_json: string } | undefined;
    return row ? (JSON.parse(row.data_json) as StoryProject) : null;
  }

  // ---------- Branches & Parallel Universe Forking ----------

  private rowToBranch(row: Record<string, unknown>): StoryBranch {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      name: String(row.name),
      parentBranchId: row.parent_branch_id ? String(row.parent_branch_id) : null,
      forkFromChapterId: row.fork_from_chapter_id ? String(row.fork_from_chapter_id) : null,
      forkFromChapterNumber: Number(row.fork_from_chapter_number),
      forkHypothesis: row.fork_hypothesis ? String(row.fork_hypothesis) : undefined,
      headChapterId: row.head_chapter_id ? String(row.head_chapter_id) : null,
      createdAt: String(row.created_at),
    };
  }

  getBranches(projectId: string): StoryBranch[] {
    const rows = this.db
      .prepare('SELECT * FROM branches WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToBranch(r));
  }

  getBranch(branchId: string): StoryBranch | null {
    const row = this.db
      .prepare('SELECT * FROM branches WHERE id = ?')
      .get(branchId) as Record<string, unknown> | undefined;
    return row ? this.rowToBranch(row) : null;
  }

  getBranchRevision(branchId: string): number {
    const row = this.db
      .prepare('SELECT revision FROM branches WHERE id = ?')
      .get(branchId) as { revision: number } | undefined;
    return row ? row.revision : 1;
  }

  bumpBranchRevision(branchId: string): number {
    const nextRev = this.getBranchRevision(branchId) + 1;
    this.db.prepare('UPDATE branches SET revision = ? WHERE id = ?').run(nextRev, branchId);
    this.db.prepare('DELETE FROM preproduced_chapters WHERE branch_id = ?').run(branchId);
    return nextRev;
  }

  /**
   * Git-like DAG lineage: walks parentChapterId back to Chapter 1.
   * Forked branches seamlessly inherit ancestor chapters up to forkFromChapterId
   * without duplicating or mutating parent branch chapters.
   */
  getChapterLineage(branchId: string): ChapterNode[] {
    const branch = this.getBranch(branchId);
    if (!branch) return [];

    const startId = branch.headChapterId ?? branch.forkFromChapterId;
    if (!startId) return [];

    const lineage: ChapterNode[] = [];
    const visited = new Set<string>();
    let cursorId: string | null = startId;

    while (cursorId && !visited.has(cursorId)) {
      visited.add(cursorId);
      const chapter = this.getChapter(cursorId);
      if (!chapter) break;
      lineage.push(chapter);
      cursorId = chapter.parentChapterId;
    }

    return lineage.reverse();
  }

  getChapter(chapterId: string): ChapterNode | null {
    const row = this.db
      .prepare('SELECT data_json FROM chapters WHERE id = ?')
      .get(chapterId) as { data_json: string } | undefined;
    return row ? (JSON.parse(row.data_json) as ChapterNode) : null;
  }

  /**
   * Returns the authoritative active WorldSnapshot for a branch, including
   * any pending director directives, pinned future beats, or showrunner manual patches
   * applied since the last canonized chapter.
   */
  getActiveSnapshot(projectId: string, branchId: string): WorldSnapshot {
    const row = this.db
      .prepare(
        'SELECT head_chapter_id, fork_from_chapter_id, base_snapshot_json, pending_overlay_json FROM branches WHERE id = ? AND project_id = ?',
      )
      .get(branchId, projectId) as
      | {
          head_chapter_id: string | null;
          fork_from_chapter_id: string | null;
          base_snapshot_json: string;
          pending_overlay_json: string;
        }
      | undefined;

    if (!row) {
      throw new Error(`Branch "${branchId}" not found for project "${projectId}"`);
    }

    let snapshot: WorldSnapshot;
    if (row.head_chapter_id) {
      const latestChapter = this.getChapter(row.head_chapter_id);
      snapshot = latestChapter
        ? structuredClone(latestChapter.worldSnapshot)
        : (JSON.parse(row.base_snapshot_json) as WorldSnapshot);
    } else {
      snapshot = JSON.parse(row.base_snapshot_json) as WorldSnapshot;
    }

    snapshot.branchId = branchId;

    const overlay = JSON.parse(row.pending_overlay_json) as Partial<BranchOverlay>;

    if (overlay.workspaceOverride) {
      snapshot.workspace = structuredClone(overlay.workspaceOverride);
    }

    if (overlay.pendingDirectives?.length) {
      const existingIds = new Set(snapshot.pendingDirectives.map((d) => d.id));
      for (const dir of overlay.pendingDirectives) {
        if (!existingIds.has(dir.id)) {
          snapshot.pendingDirectives.push(dir);
        }
      }
    }

    if (overlay.futureBeats?.length) {
      const existingIds = new Set(snapshot.futureBeats.map((b) => b.id));
      for (const beat of overlay.futureBeats) {
        if (!existingIds.has(beat.id)) {
          snapshot.futureBeats.push(beat);
        }
      }
    }

    if (overlay.characterPatches) {
      for (const [charId, patch] of Object.entries(overlay.characterPatches)) {
        const target = snapshot.characters.find((c) => c.id === charId);
        if (target) {
          Object.assign(target, patch);
        }
      }
    }

    return snapshot;
  }

  private getBranchOverlay(branchId: string): BranchOverlay {
    const row = this.db
      .prepare('SELECT pending_overlay_json FROM branches WHERE id = ?')
      .get(branchId) as { pending_overlay_json: string } | undefined;
    if (!row) {
      return { pendingDirectives: [], futureBeats: [], characterPatches: {} };
    }
    return JSON.parse(row.pending_overlay_json) as BranchOverlay;
  }

  private saveBranchOverlay(branchId: string, overlay: BranchOverlay): void {
    this.db
      .prepare('UPDATE branches SET pending_overlay_json = ? WHERE id = ?')
      .run(JSON.stringify(overlay), branchId);
  }

  /**
   * Atomically updates an existing chapter row (used by v3 async cold-path scribe persistence
   * and Root on-demand actor-whisper caching without mutating ancestor chapters or other branches).
   */
  updateChapter(chapter: ChapterNode): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE chapters SET data_json = ? WHERE id = ?')
        .run(JSON.stringify(chapter), chapter.id);
      if (this.getBranch(chapter.branchId)?.headChapterId === chapter.id) {
        this.bumpBranchRevision(chapter.branchId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  appendChapter(chapter: ChapterNode): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO chapters (
             id, project_id, branch_id, parent_chapter_id, chapter_number, data_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          chapter.id,
          chapter.projectId,
          chapter.branchId,
          chapter.parentChapterId,
          chapter.chapterNumber,
          JSON.stringify(chapter),
          chapter.createdAt,
        );

      // Update head pointer and clear consumed pending overlay
      this.db
        .prepare('UPDATE branches SET head_chapter_id = ? WHERE id = ?')
        .run(chapter.id, chapter.branchId);

      const overlay = this.getBranchOverlay(chapter.branchId);
      const remainingIds = new Set(chapter.worldSnapshot.pendingDirectives.map((d) => d.id));
      overlay.pendingDirectives = overlay.pendingDirectives.filter((d) => remainingIds.has(d.id));
      overlay.characterPatches = {};
      delete overlay.workspaceOverride;
      // Keep future beats now baked into chapter.worldSnapshot so remove duplicates from overlay
      const bakedBeatIds = new Set(chapter.worldSnapshot.futureBeats.map((b) => b.id));
      overlay.futureBeats = overlay.futureBeats.filter((b) => !bakedBeatIds.has(b.id));
      this.saveBranchOverlay(chapter.branchId, overlay);
      this.bumpBranchRevision(chapter.branchId);

      this.appendEventInternal(
        chapter.projectId,
        chapter.branchId,
        chapter.chapterNumber,
        'CHAPTER_CANONIZED',
        {
          chapterId: chapter.id,
          title: chapter.title,
          wordCount: chapter.wordCount,
          isPreproduced: chapter.isPreproduced,
          ngRetries: chapter.telemetry.ngRetries,
        },
      );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Re-shoots (replaces) the current head chapter of a branch with a newly generated take
   * while preserving event-sourcing history via CHAPTER_RETAKEN event.
   */
  replaceHeadChapter(branchId: string, oldChapterId: string, newChapter: ChapterNode): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO chapters (
             id, project_id, branch_id, parent_chapter_id, chapter_number, data_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          newChapter.id,
          newChapter.projectId,
          newChapter.branchId,
          newChapter.parentChapterId,
          newChapter.chapterNumber,
          JSON.stringify(newChapter),
          newChapter.createdAt,
        );

      this.db
        .prepare('UPDATE branches SET head_chapter_id = ? WHERE id = ?')
        .run(newChapter.id, branchId);

      const overlay = this.getBranchOverlay(branchId);
      overlay.pendingDirectives = [];
      overlay.characterPatches = {};
      this.saveBranchOverlay(branchId, overlay);
      this.bumpBranchRevision(branchId);

      this.appendEventInternal(
        newChapter.projectId,
        branchId,
        newChapter.chapterNumber,
        'CHAPTER_RETAKEN',
        {
          replacedChapterId: oldChapterId,
          newChapterId: newChapter.id,
          title: newChapter.title,
        },
      );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Exact Parallel Universe Fork:
   * Captures the immutable WorldSnapshot from `fromChapterId` with zero mutation
   * of the parent branch.
   */
  forkBranch(params: {
    projectId: string;
    parentBranchId: string;
    fromChapterId: string;
    name: string;
    hypothesis: string;
  }): StoryBranch {
    const sourceChapter = this.getChapter(params.fromChapterId);
    if (!sourceChapter || sourceChapter.projectId !== params.projectId) {
      throw new Error(`Fork source chapter "${params.fromChapterId}" not found`);
    }

    const now = new Date().toISOString();
    const newBranchId = `br_${crypto.randomUUID().slice(0, 8)}`;
    const clonedSnapshot = structuredClone(sourceChapter.worldSnapshot);
    clonedSnapshot.branchId = newBranchId;
    // Clear parent branch's transient pending directives; inject the fork hypothesis as first directive
    const forkDirective: DirectorDirective = {
      id: `dir_${crypto.randomUUID().slice(0, 8)}`,
      kind: 'free_note',
      label: '平行宇宙分叉指令',
      instruction: `【平行宇宙倒带分叉】从第${sourceChapter.chapterNumber}章结尾改写命运走向：${params.hypothesis}`,
      createdAt: now,
    };
    clonedSnapshot.pendingDirectives = [];

    // v3.0: If the forked chapter carries a StoryWorkspaceSnapshot, gently prime the forked branch's
    // whisperMd and pendingReaderNotes without mutating a single byte on the parent branch!
    if (clonedSnapshot.workspace) {
      clonedSnapshot.workspace.pendingReaderNotes = [
        {
          id: `note_fork_${crypto.randomUUID().slice(0, 8)}`,
          note: `平行分支起点（自第${sourceChapter.chapterNumber}章后改写走向）：${params.hypothesis}`,
          createdAtChapter: sourceChapter.chapterNumber,
          status: 'active',
        },
      ];
      clonedSnapshot.workspace.whisperMd = `从第${sourceChapter.chapterNumber}章之后走向一条全新分支：${params.hypothesis}。请自然顺着上章结尾衔接，不生硬解释，让人物与局势按新因果展开。`;
    }

    const overlay: BranchOverlay = {
      pendingDirectives: [forkDirective],
      futureBeats: [] as FutureBeat[],
      characterPatches: {} as Record<string, Partial<CharacterState>>,
    };

    const branch: StoryBranch = {
      id: newBranchId,
      projectId: params.projectId,
      name: params.name.trim() || `平行线 · ${params.hypothesis.slice(0, 12)}`,
      parentBranchId: params.parentBranchId,
      forkFromChapterId: sourceChapter.id,
      forkFromChapterNumber: sourceChapter.chapterNumber,
      forkHypothesis: params.hypothesis,
      headChapterId: null,
      createdAt: now,
    };

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO branches (
             id, project_id, name, parent_branch_id, fork_from_chapter_id,
             fork_from_chapter_number, fork_hypothesis, head_chapter_id,
             revision, base_snapshot_json, pending_overlay_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          branch.id,
          branch.projectId,
          branch.name,
          branch.parentBranchId,
          branch.forkFromChapterId,
          branch.forkFromChapterNumber,
          branch.forkHypothesis ?? null,
          null,
          1,
          JSON.stringify(clonedSnapshot),
          JSON.stringify(overlay),
          branch.createdAt,
        );

      this.appendEventInternal(
        params.projectId,
        branch.id,
        sourceChapter.chapterNumber,
        'BRANCH_FORKED',
        {
          parentBranchId: params.parentBranchId,
          forkFromChapterId: sourceChapter.id,
          forkFromChapterNumber: sourceChapter.chapterNumber,
          hypothesis: params.hypothesis,
        },
      );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return branch;
  }

  // ---------- Showrunner Directives, Future Beats & Manual Patches ----------

  addDirectorDirective(
    projectId: string,
    branchId: string,
    directive: DirectorDirective,
  ): number {
    const overlay = this.getBranchOverlay(branchId);
    overlay.pendingDirectives.push(directive);
    this.saveBranchOverlay(branchId, overlay);
    const rev = this.bumpBranchRevision(branchId);
    const snapshot = this.getActiveSnapshot(projectId, branchId);
    this.appendEventInternal(projectId, branchId, snapshot.chapterNumber, 'DIRECTOR_NOTE_ADDED', {
      directiveId: directive.id,
      kind: directive.kind,
      label: directive.label,
      instruction: directive.instruction,
    });
    return rev;
  }

  pinFutureBeat(projectId: string, branchId: string, beat: FutureBeat): number {
    const overlay = this.getBranchOverlay(branchId);
    overlay.futureBeats.push(beat);
    this.saveBranchOverlay(branchId, overlay);
    const rev = this.bumpBranchRevision(branchId);
    this.appendEventInternal(projectId, branchId, beat.pinnedAtChapter, 'FUTURE_BEAT_PINNED', {
      beatId: beat.id,
      instruction: beat.instruction,
      targetWithinChapters: beat.targetWithinChapters,
    });
    return rev;
  }

  patchCharacterState(
    projectId: string,
    branchId: string,
    characterId: string,
    patch: Partial<CharacterState>,
  ): WorldSnapshot {
    const overlay = this.getBranchOverlay(branchId);
    overlay.characterPatches[characterId] = {
      ...(overlay.characterPatches[characterId] ?? {}),
      ...patch,
    };
    this.saveBranchOverlay(branchId, overlay);
    this.bumpBranchRevision(branchId);
    const snapshot = this.getActiveSnapshot(projectId, branchId);
    this.appendEventInternal(projectId, branchId, snapshot.chapterNumber, 'MANUAL_STATE_PATCH', {
      characterId,
      patch,
    });
    return snapshot;
  }

  /**
   * v3.0 Branch-isolated workspace edit (Root Author's Notebook or AdaptiveDispatcher update).
   * Bumps branch revision & invalidates stale LookAhead without ever mutating parent branches.
   */
  saveWorkspaceOverride(
    projectId: string,
    branchId: string,
    workspace: StoryWorkspaceSnapshot,
    reason = 'manual_edit',
  ): { revision: number; snapshot: WorldSnapshot } {
    const overlay = this.getBranchOverlay(branchId);
    overlay.workspaceOverride = structuredClone(workspace);
    this.saveBranchOverlay(branchId, overlay);
    const revision = this.bumpBranchRevision(branchId);
    const snapshot = this.getActiveSnapshot(projectId, branchId);
    this.appendEventInternal(projectId, branchId, snapshot.chapterNumber, 'WORKSPACE_UPDATED', {
      reason,
      codexCount: workspace.codex.length,
      recentSummariesCount: workspace.recentSummaries.length,
      hasWhisper: workspace.whisperMd.trim().length > 0,
    });
    return { revision, snapshot };
  }

  saveWorkspaceOverrideGuarded(
    projectId: string,
    branchId: string,
    expectedBaseRevision: number | undefined,
    workspace: StoryWorkspaceSnapshot,
    reason = 'manual_edit',
  ): { ok: true; revision: number } | {
    ok: false;
    currentRevision: number;
    currentWorkspace: StoryWorkspaceSnapshot | undefined;
  } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const currentRevision = this.getBranchRevision(branchId);
      if (expectedBaseRevision !== undefined && expectedBaseRevision !== currentRevision) {
        const currentWorkspace = this.getActiveSnapshot(projectId, branchId).workspace;
        this.db.exec('ROLLBACK');
        return { ok: false, currentRevision, currentWorkspace };
      }
      const { revision } = this.saveWorkspaceOverride(projectId, branchId, workspace, reason);
      this.db.exec('COMMIT');
      return { ok: true, revision };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * v3.0 Reader light-note gravity queue: adds a gentle note to the branch workspace
   * without mutating any other branch, bumps revision, and invalidates stale LookAhead.
   */
  addReaderNote(
    projectId: string,
    branchId: string,
    note: PendingReaderNote,
  ): { revision: number; workspace: StoryWorkspaceSnapshot } {
    const snapshot = this.getActiveSnapshot(projectId, branchId);
    const ws: StoryWorkspaceSnapshot = snapshot.workspace
      ? structuredClone(snapshot.workspace)
      : {
          version: 3,
          soulMd: snapshot.recentSummary || '',
          codex: [],
          volumeMilestonesMd: '',
          recentSummaries: [],
          whisperMd: '',
          pendingReaderNotes: [],
        };
    ws.pendingReaderNotes.push(note);
    const overlay = this.getBranchOverlay(branchId);
    overlay.workspaceOverride = ws;
    this.saveBranchOverlay(branchId, overlay);
    const revision = this.bumpBranchRevision(branchId);
    this.appendEventInternal(projectId, branchId, snapshot.chapterNumber, 'READER_NOTE_ADDED', {
      noteId: note.id,
      note: note.note,
      selectedExcerpt: note.selectedExcerpt,
    });
    return { revision, workspace: ws };
  }

  // ---------- Look-Ahead Pre-Production Buffer ----------

  savePreproducedChapter(
    projectId: string,
    branchId: string,
    afterChapterId: string,
    revision: number,
    chapter: ChapterNode,
  ): void {
    this.db
      .prepare('DELETE FROM preproduced_chapters WHERE branch_id = ?')
      .run(branchId);

    this.db
      .prepare(
        `INSERT INTO preproduced_chapters (
           chapter_id, project_id, branch_id, after_chapter_id, revision, data_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        chapter.id,
        projectId,
        branchId,
        afterChapterId,
        revision,
        JSON.stringify(chapter),
        chapter.createdAt,
      );
  }

  getPreproducedChapter(
    projectId: string,
    branchId: string,
    afterChapterId: string,
    revision: number,
  ): ChapterNode | null {
    const row = this.db
      .prepare(
        `SELECT * FROM preproduced_chapters
         WHERE project_id = ? AND branch_id = ? AND after_chapter_id = ? AND revision = ?
         LIMIT 1`,
      )
      .get(projectId, branchId, afterChapterId, revision) as PreproducedRow | undefined;
    return row ? (JSON.parse(row.data_json) as ChapterNode) : null;
  }

  clearPreproducedChapters(branchId: string): void {
    this.db.prepare('DELETE FROM preproduced_chapters WHERE branch_id = ?').run(branchId);
  }

  clearAllPreproducedChapters(): void {
    this.db.exec('DELETE FROM preproduced_chapters');
  }

  // ---------- Events ----------

  appendEvent(
    projectId: string,
    branchId: string,
    chapterNumber: number,
    type: CanonEventType,
    payload: Record<string, unknown>,
  ): CanonEvent {
    return this.appendEventInternal(projectId, branchId, chapterNumber, type, payload);
  }

  private appendEventInternal(
    projectId: string,
    branchId: string,
    chapterNumber: number,
    type: CanonEventType,
    payload: Record<string, unknown>,
  ): CanonEvent {
    const evt: CanonEvent = {
      id: `evt_${crypto.randomUUID().slice(0, 10)}`,
      projectId,
      branchId,
      chapterNumber,
      type,
      payload,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO canon_events (id, project_id, branch_id, chapter_number, type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        evt.id,
        evt.projectId,
        evt.branchId,
        evt.chapterNumber,
        evt.type,
        JSON.stringify(evt.payload),
        evt.createdAt,
      );
    return evt;
  }

  getRecentEvents(projectId: string, limit = 30): CanonEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM canon_events WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      branchId: String(r.branch_id),
      chapterNumber: Number(r.chapter_number),
      type: String(r.type) as CanonEventType,
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }
}
