import type {
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  ProjectDetailResponse,
  StoryProject,
} from '@novel-harness/contracts';

export interface IntakeFlowCallbacks {
  advanceIntake: (
    payload: {
      sessionId: string;
      choice?: EmpathyIntakeChoice;
      choices?: EmpathyIntakeChoice[];
      userExcerpt?: string;
    },
    signal?: AbortSignal,
  ) => Promise<{ session: EmpathyIntakeSession }>;
  commitIntake: (
    payload: {
      sessionId?: string;
      queryFallback?: string;
      userExcerpt?: string;
      choices?: EmpathyIntakeChoice[];
      skipAll?: boolean;
    },
    signal?: AbortSignal,
  ) => Promise<{ project: StoryProject; detail: ProjectDetailResponse }>;
  onSessionChange: (session: EmpathyIntakeSession | null) => void;
  onPreludeDetail: (detail: ProjectDetailResponse | null) => void;
  onAdvancingChange: (advancing: boolean) => void;
  onCommittingChange: (committing: boolean) => void;
  onCommittedSuccess?: () => void;
  onNotify: (msg: string) => void;
}

/**
 * Concurrency-safe coordinator for formal multi-round intake:
 * - Allows immediate "skip & open book" even while `/api/intake/turn` is still in flight.
 * - Cancels & invalidates in-flight turn requests whenever user skips, cancels, or commits,
 *   guaranteeing stale turn responses can NEVER overwrite the prelude or trigger duplicate commits.
 * - Preserves session & answers cleanly on turn or commit failure so the user can retry immediately.
 */
export class IntakeFlowController {
  private session: EmpathyIntakeSession | null = null;
  private preludeDetail: ProjectDetailResponse | null = null;
  private opEpoch = 0;
  private activeTurnAbort: AbortController | null = null;
  private activeCommitAbort: AbortController | null = null;
  private advancing = false;
  private committing = false;
  private committedSessionId: string | null = null;

  constructor(private readonly cb: IntakeFlowCallbacks) {}

  getSession(): EmpathyIntakeSession | null {
    return this.session;
  }

  isAdvancing(): boolean {
    return this.advancing;
  }

  isCommitting(): boolean {
    return this.committing;
  }

  private cancelInFlightTurn(): void {
    if (this.activeTurnAbort) {
      this.activeTurnAbort.abort();
      this.activeTurnAbort = null;
    }
    if (this.advancing) {
      this.advancing = false;
      this.cb.onAdvancingChange(false);
    }
  }

  private cancelInFlightCommit(): void {
    if (this.activeCommitAbort) {
      this.activeCommitAbort.abort();
      this.activeCommitAbort = null;
    }
    if (this.committing) {
      this.committing = false;
      this.cb.onCommittingChange(false);
    }
  }

  /**
   * Starts tracking a freshly returned intake session from `/api/intake/start`.
   */
  beginSession(session: EmpathyIntakeSession): void {
    this.opEpoch += 1;
    this.cancelInFlightTurn();
    this.cancelInFlightCommit();
    this.session = session;
    this.preludeDetail = null;
    this.committedSessionId = null;
    this.cb.onSessionChange(session);
    this.cb.onPreludeDetail(null);
  }

  /**
   * Cancels the entire intake flow (e.g., returning to lobby or entering Chapter 1).
   */
  reset(): void {
    this.opEpoch += 1;
    this.cancelInFlightTurn();
    this.cancelInFlightCommit();
    this.session = null;
    this.preludeDetail = null;
    this.committedSessionId = null;
    this.cb.onSessionChange(null);
    this.cb.onPreludeDetail(null);
  }

  /**
   * Submits the current round to `/api/intake/turn`.
   * If user clicks "skip & open book" while this call is awaiting the LLM,
   * this turn is immediately aborted & superseded by `opEpoch` so its late resolution
   * can never overwrite the prelude or fire a second commit.
   */
  async advanceTurn(payload: {
    choice: EmpathyIntakeChoice;
    choices: EmpathyIntakeChoice[];
    userExcerpt?: string;
  }): Promise<EmpathyIntakeSession | null> {
    if (!this.session || this.advancing || this.committing) return null;
    if (this.committedSessionId === this.session.id || this.preludeDetail !== null) {
      return null;
    }

    const targetSession = this.session;
    this.opEpoch += 1;
    const myEpoch = this.opEpoch;

    const controller = new AbortController();
    this.activeTurnAbort = controller;
    this.advancing = true;
    this.cb.onAdvancingChange(true);

    let nextSession: EmpathyIntakeSession | null = null;
    const normalizedExcerpt =
      payload.userExcerpt !== undefined ? payload.userExcerpt.trim() : undefined;
    try {
      const res = await this.cb.advanceIntake(
        {
          sessionId: targetSession.id,
          choice: payload.choice,
          choices: payload.choices,
          userExcerpt: normalizedExcerpt,
        },
        controller.signal,
      );

      // Guard against stale response after user skipped, committed, cancelled, or restarted
      if (
        this.opEpoch !== myEpoch ||
        controller.signal.aborted ||
        this.committing ||
        this.preludeDetail !== null ||
        this.committedSessionId === targetSession.id ||
        this.session?.id !== targetSession.id
      ) {
        return null;
      }

      nextSession = res.session;
      this.session = res.session;
      this.cb.onSessionChange(res.session);
    } catch (err) {
      if (this.opEpoch !== myEpoch || controller.signal.aborted) {
        return null;
      }
      this.cb.onNotify(
        err instanceof Error ? `${err.message}，可直接开书或重试` : '生成追问失败，可直接开书或重试',
      );
      return null;
    } finally {
      if (this.activeTurnAbort === controller) {
        this.activeTurnAbort = null;
      }
      if (this.opEpoch === myEpoch && this.advancing) {
        this.advancing = false;
        this.cb.onAdvancingChange(false);
      }
    }

    if (
      nextSession?.readyToCommit &&
      this.opEpoch === myEpoch &&
      this.committedSessionId !== nextSession.id &&
      this.preludeDetail === null
    ) {
      const mergedChoices =
        nextSession.selectedChoices.length > 0 ? nextSession.selectedChoices : payload.choices;
      await this.commit({
        choices: mergedChoices,
        skipAll: false,
        userExcerpt: normalizedExcerpt,
      });
    }

    return nextSession;
  }

  /**
   * Immediately commits the intake session to create the book prelude.
   * Allowed even while `advanceTurn` is in flight: aborts & supersedes the pending turn
   * first so the user never waits behind a slow follow-up LLM call.
   * On failure, preserves `this.session` and clears `committing` so the user can retry cleanly.
   */
  async commit(params: {
    choices: EmpathyIntakeChoice[];
    skipAll: boolean;
    userExcerpt?: string;
  }): Promise<ProjectDetailResponse | null> {
    if (!this.session || this.committing) return null;
    if (this.committedSessionId === this.session.id || this.preludeDetail !== null) {
      return this.preludeDetail;
    }

    const targetSession = this.session;

    // Supersede & abort any in-flight follow-up turn immediately!
    this.opEpoch += 1;
    const myEpoch = this.opEpoch;
    this.cancelInFlightTurn();

    const controller = new AbortController();
    this.activeCommitAbort = controller;
    this.committing = true;
    this.cb.onCommittingChange(true);

    try {
      // Preserve explicit empty string `""` as removal; keep `undefined` as inherit.
      const effectiveExcerpt =
        params.userExcerpt !== undefined ? params.userExcerpt.trim() : undefined;

      const res = await this.cb.commitIntake(
        {
          sessionId: targetSession.id,
          queryFallback: targetSession.sourceQuery,
          userExcerpt: effectiveExcerpt,
          choices: params.choices,
          skipAll: params.skipAll,
        },
        controller.signal,
      );

      if (
        this.opEpoch !== myEpoch ||
        controller.signal.aborted ||
        this.session?.id !== targetSession.id
      ) {
        return null;
      }

      this.committedSessionId = targetSession.id;
      this.preludeDetail = res.detail;
      this.cb.onPreludeDetail(res.detail);
      this.cb.onCommittedSuccess?.();
      return res.detail;
    } catch (err) {
      if (this.opEpoch !== myEpoch || controller.signal.aborted) {
        return null;
      }
      // Recoverable failure: session & answers stay intact, user can immediately retry!
      this.cb.onNotify(
        err instanceof Error ? `扉页建书失败：${err.message}` : '扉页建书失败，请重试',
      );
      return null;
    } finally {
      if (this.activeCommitAbort === controller) {
        this.activeCommitAbort = null;
      }
      if (this.opEpoch === myEpoch && this.committing) {
        this.committing = false;
        this.cb.onCommittingChange(false);
      }
    }
  }
}
