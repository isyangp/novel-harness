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

  constructor(ctx: Context, store: CanonStore) {
    super(ctx, 'lookAhead');
    this.store = store;
  }

  private key(projectId: string, branchId: string): string {
    return `${projectId}:${branchId}`;
  }

  getStatus(projectId: string, branchId: string): LookAheadJobStatus {
    const existing = this.jobs.get(this.key(projectId, branchId));
    if (existing) return existing;
    return {
      projectId,
      branchId,
      targetChapterNumber: 0,
      revision: this.store.getBranchRevision(branchId),
      status: 'idle',
      updatedAt: new Date().toISOString(),
    };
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
    this.jobs.set(k, {
      projectId,
      branchId,
      targetChapterNumber: 0,
      revision: newRevision,
      status: 'invalidated',
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * Schedules background silent pre-production of Chapter N+1.
   * Guarded by branch revision to avoid race conditions when user issues Walkie-Talkie directives.
   */
  schedule(
    projectId: string,
    branchId: string,
    afterChapterId: string,
    targetChapterNumber: number,
    producer: PreproduceTaskFn,
  ): void {
    const revision = this.store.getBranchRevision(branchId);
    const k = this.key(projectId, branchId);

    // Already ready for this exact chapter + revision
    const cached = this.store.getPreproducedChapter(projectId, branchId, afterChapterId, revision);
    if (cached) {
      this.jobs.set(k, {
        projectId,
        branchId,
        targetChapterNumber,
        revision,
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
      targetChapterNumber,
      revision,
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

        // Verify revision didn't change while generating (race protection!)
        const currentRev = this.store.getBranchRevision(branchId);
        if (controller.signal.aborted || currentRev !== revision) {
          return;
        }

        chapter.isPreproduced = true;
        this.store.savePreproducedChapter(projectId, branchId, afterChapterId, revision, chapter);

        this.jobs.set(k, {
          projectId,
          branchId,
          targetChapterNumber,
          revision,
          status: 'ready',
          readyChapterId: chapter.id,
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        this.jobs.set(k, {
          projectId,
          branchId,
          targetChapterNumber,
          revision,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          updatedAt: new Date().toISOString(),
        });
      } finally {
        if (this.controllers.get(k) === controller) {
          this.controllers.delete(k);
        }
      }
    })();
  }

  /**
   * Claims a ready pre-produced chapter if revision & parent still match.
   */
  claimReadyChapter(
    projectId: string,
    branchId: string,
    afterChapterId: string,
  ): ChapterNode | null {
    const revision = this.store.getBranchRevision(branchId);
    const cached = this.store.getPreproducedChapter(projectId, branchId, afterChapterId, revision);
    if (!cached) return null;
    this.store.clearPreproducedChapters(branchId);
    this.jobs.set(this.key(projectId, branchId), {
      projectId,
      branchId,
      targetChapterNumber: cached.chapterNumber + 1,
      revision,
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
