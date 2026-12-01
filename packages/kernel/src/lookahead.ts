import { Context, Service } from '@deepseek-ai/cordis';
import type { CanonStore } from '@novel-harness/canon';
import type { ChapterNode, LookAheadJobStatus } from '@novel-harness/contracts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    lookAhead: LookAheadQueueService;
  }
}

export type PreproduceTaskFn = (params: {
  projectId: string;
  branchId: string;
  signal: AbortSignal;
}) => Promise<ChapterNode>;

export class LookAheadQueueService extends Service {
  private readonly jobs = new Map<string, LookAheadJobStatus>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly store: CanonStore;
  private fingerprintResolver?: () => string;

  constructor(ctx: Context, store: CanonStore) {
    super(ctx, 'lookAhead');
    this.store = store;
  }

  setFingerprintResolver(resolve: () => string): void {
    this.fingerprintResolver = resolve;
  }

  private matchesFingerprint(fingerprint?: string): boolean {
    return !this.fingerprintResolver || fingerprint === this.fingerprintResolver();
  }

  private key(projectId: string, branchId: string): string {
    return `${projectId}:${branchId}`;
  }

  private getBranchHeadState(branchId: string): {
    headChapterId: string | null;
    headChapterNumber: number;
    expectedNextChapterNumber: number;
    revision: number;
  } {
    const branch = this.store.getBranch(branchId);
    const headChapterId = branch?.headChapterId ?? null;
    const headChapter = headChapterId ? this.store.getChapter(headChapterId) : null;
    const headChapterNumber = headChapter?.chapterNumber ?? 0;
    return {
      headChapterId,
      headChapterNumber,
      expectedNextChapterNumber: headChapterNumber + 1,
      revision: this.store.getBranchRevision(branchId),
    };
  }

  private buildIdleStatus(
    projectId: string,
    branchId: string,
    head: ReturnType<LookAheadQueueService['getBranchHeadState']>,
  ): LookAheadJobStatus {
    return {
      projectId,
      branchId,
      afterChapterId: head.headChapterId ?? undefined,
      targetChapterNumber: head.headChapterId ? head.expectedNextChapterNumber : 0,
      revision: head.revision,
      status: 'idle',
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Returns LookAhead status strictly grounded in the branch's ACTUAL current head chapter & revision.
   * NEVER reports `ready` (or stale `producing`/`error`) for a superseded parent chapter!
   */
  getStatus(projectId: string, branchId: string): LookAheadJobStatus {
    const head = this.getBranchHeadState(branchId);
    const existing = this.jobs.get(this.key(projectId, branchId));
    if (!existing) {
      return this.buildIdleStatus(projectId, branchId, head);
    }

    if (existing.status === 'invalidated') {
      return existing.revision === head.revision
        ? existing
        : this.buildIdleStatus(projectId, branchId, head);
    }

    if (existing.status === 'idle') {
      return {
        ...existing,
        afterChapterId: head.headChapterId ?? undefined,
        targetChapterNumber: head.headChapterId ? head.expectedNextChapterNumber : 0,
        revision: head.revision,
      };
    }

    const matchesCurrentHead =
      Boolean(head.headChapterId) &&
      existing.afterChapterId === head.headChapterId &&
      existing.targetChapterNumber === head.expectedNextChapterNumber &&
      existing.revision === head.revision;

    if (!matchesCurrentHead || !this.matchesFingerprint(existing.generationFingerprint)) {
      return this.buildIdleStatus(projectId, branchId, head);
    }

    if (existing.status === 'ready') {
      const cached = this.store.getPreproducedChapter(
        projectId,
        branchId,
        head.headChapterId!,
        head.revision,
      );
      if (!cached || cached.chapterNumber !== head.expectedNextChapterNumber ||
          !this.matchesFingerprint(cached.generationFingerprint)) {
        return this.buildIdleStatus(projectId, branchId, head);
      }
    }

    return existing;
  }

  /**
   * Called on foreground cache miss / rejection when foreground takes over chapter production.
   * Aborts any slow in-flight background job, clears stale preproduced rows, and resets status to idle
   * so an older parent chapter job can never overwrite `preproduced_chapters` or show ghost-ready.
   */
  cancelForForegroundTakeover(projectId: string, branchId: string): void {
    const k = this.key(projectId, branchId);
    const controller = this.controllers.get(k);
    if (controller) {
      controller.abort();
      this.controllers.delete(k);
    }
    this.store.clearPreproducedChapters(branchId);
    const head = this.getBranchHeadState(branchId);
    this.jobs.set(k, this.buildIdleStatus(projectId, branchId, head));
  }

  /**
   * Aborts any in-flight background production for this branch and discards stale cache.
   */
  invalidate(projectId: string, branchId: string, newRevision: number): void {
    const k = this.key(projectId, branchId);
    const controller = this.controllers.get(k);
    if (controller) {
      controller.abort();
      this.controllers.delete(k);
    }
    this.store.clearPreproducedChapters(branchId);
    const head = this.getBranchHeadState(branchId);
    this.jobs.set(k, {
      projectId,
      branchId,
      afterChapterId: head.headChapterId ?? undefined,
      targetChapterNumber: 0,
      revision: newRevision,
      status: 'invalidated',
      updatedAt: new Date().toISOString(),
    });
  }

  cancelProject(projectId: string): void {
    for (const [key, job] of this.jobs) {
      if (job.projectId !== projectId) continue;
      this.controllers.get(key)?.abort();
      this.controllers.delete(key);
      this.jobs.delete(key);
    }
  }

  invalidateAll(): void {
    this.disposeAll();
    this.store.clearAllPreproducedChapters();
    this.jobs.clear();
  }

  /**
   * Schedules background silent pre-production of Chapter N+1.
   * Guarded by BOTH branch revision AND actual branch `headChapterId` so superseded parent jobs
   * can never write stale chapters into `preproduced_chapters` or surface ghost-ready status.
   */
  schedule(
    projectId: string,
    branchId: string,
    afterChapterId: string,
    targetChapterNumber: number,
    producer: PreproduceTaskFn,
  ): void {
    const head = this.getBranchHeadState(branchId);
    if (
      head.headChapterId !== afterChapterId ||
      targetChapterNumber !== head.expectedNextChapterNumber
    ) {
      return;
    }

    const revision = head.revision;
    const generationFingerprint = this.fingerprintResolver?.();
    const k = this.key(projectId, branchId);

    // Already ready for this exact current parent chapter + revision
    const cached = this.store.getPreproducedChapter(projectId, branchId, afterChapterId, revision);
    if (cached && cached.chapterNumber === targetChapterNumber &&
        this.matchesFingerprint(cached.generationFingerprint)) {
      this.jobs.set(k, {
        projectId,
        branchId,
        afterChapterId,
        targetChapterNumber,
        revision,
        generationFingerprint,
        status: 'ready',
        readyChapterId: cached.id,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    // Cancel prior stale task on same branch
    this.controllers.get(k)?.abort();
    const controller = new AbortController();
    this.controllers.set(k, controller);

    this.jobs.set(k, {
      projectId,
      branchId,
      afterChapterId,
      targetChapterNumber,
      revision,
      generationFingerprint,
      status: 'producing',
      updatedAt: new Date().toISOString(),
    });

    void (async () => {
      try {
        const chapter = await producer({
          projectId,
          branchId,
          signal: controller.signal,
        });

        // Verify abort, controller ownership, branch revision, AND actual headChapterId didn't move past `afterChapterId`!
        const liveHead = this.getBranchHeadState(branchId);
        if (
          controller.signal.aborted ||
          this.controllers.get(k) !== controller ||
          liveHead.revision !== revision ||
          liveHead.headChapterId !== afterChapterId ||
          !this.matchesFingerprint(generationFingerprint) ||
          chapter.chapterNumber !== liveHead.expectedNextChapterNumber
        ) {
          return;
        }

        chapter.isPreproduced = true;
        if (generationFingerprint !== undefined) chapter.generationFingerprint = generationFingerprint;
        this.store.savePreproducedChapter(projectId, branchId, afterChapterId, revision, chapter);

        this.jobs.set(k, {
          projectId,
          branchId,
          afterChapterId,
          targetChapterNumber,
          revision,
          generationFingerprint,
          status: 'ready',
          readyChapterId: chapter.id,
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        const liveHead = this.getBranchHeadState(branchId);
        if (
          controller.signal.aborted ||
          this.controllers.get(k) !== controller ||
          liveHead.revision !== revision ||
          liveHead.headChapterId !== afterChapterId ||
          !this.matchesFingerprint(generationFingerprint)
        ) {
          return;
        }
        this.jobs.set(k, {
          projectId,
          branchId,
          afterChapterId,
          targetChapterNumber,
          revision,
          generationFingerprint,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          updatedAt: new Date().toISOString(),
        });
      } finally {
        if (this.controllers.get(k) === controller) {
          this.controllers.delete(k);
          if (this.jobs.get(k)?.status === 'producing') this.jobs.delete(k);
        }
      }
    })();
  }

  /**
   * Claims a ready pre-produced chapter ONLY if current branch head, target chapter number, and revision still match.
   */
  claimReadyChapter(
    projectId: string,
    branchId: string,
    afterChapterId: string,
  ): ChapterNode | null {
    const head = this.getBranchHeadState(branchId);
    if (head.headChapterId !== afterChapterId) {
      return null;
    }
    const cached = this.store.getPreproducedChapter(projectId, branchId, afterChapterId, head.revision);
    if (!cached || cached.chapterNumber !== head.expectedNextChapterNumber ||
        !this.matchesFingerprint(cached.generationFingerprint)) {
      return null;
    }
    this.store.clearPreproducedChapters(branchId);
    this.jobs.set(this.key(projectId, branchId), {
      projectId,
      branchId,
      afterChapterId: cached.id,
      targetChapterNumber: cached.chapterNumber + 1,
      revision: head.revision,
      status: 'idle',
      updatedAt: new Date().toISOString(),
    });
    return cached;
  }

  disposeAll(): void {
    for (const ctrl of this.controllers.values()) {
      ctrl.abort();
    }
    this.controllers.clear();
  }
}
