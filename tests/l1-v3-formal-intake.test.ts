import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  EmpathyPromptStep,
  ProjectDetailResponse,
  ReferenceBundle,
  StoryProject,
} from '@novel-harness/contracts';
import { createNovelHarnessServer } from '../apps/server/src/index.js';
import { IntakeFlowController } from '../apps/web/src/intakeFlowController.ts';
import {
  buildRichSkipAllChoices,
  buildRichStepChoice,
  collectDisplayReferenceSources,
  formatQuestionKindInstruction,
  moveRankedOption,
  resolveSubmittedUserExcerpt,
  toggleMultiOption,
  toggleRankOption,
} from '../apps/web/src/components/EmpathyIntakeView.tsx';

describe('v3 正式开书动态采风端到端测试（多题型 / 合并独立题 / 歧义追问 / 模型收束 / 随时跳过 / ReferenceBundle.items）', () => {
  it('1. 前端纯逻辑：多选上限、排序调整、合并独立题组装与随时跳过保留已确认+当页', () => {
    // Multi-select respects maxSelections cap & toggle-off
    let multi = toggleMultiOption([], 'm1', 2);
    multi = toggleMultiOption(multi, 'm2', 2);
    multi = toggleMultiOption(multi, 'm3', 2); // capped at 2
    expect(multi).toEqual(['m1', 'm2']);
    multi = toggleMultiOption(multi, 'm1', 2);
    expect(multi).toEqual(['m2']);

    // Ranking toggle & move up/down
    let rank = toggleRankOption([], 'r2');
    rank = toggleRankOption(rank, 'r1');
    rank = toggleRankOption(rank, 'r3');
    expect(rank).toEqual(['r2', 'r1', 'r3']);
    rank = moveRankedOption(rank, 'r3', 'up');
    expect(rank).toEqual(['r2', 'r3', 'r1']);
    rank = moveRankedOption(rank, 'r2', 'down');
    expect(rank).toEqual(['r3', 'r2', 'r1']);

    // Merged screen (single + multi + rank + text)
    const step2: EmpathyPromptStep = {
      stepIndex: 2,
      gentleQuestion: '本轮组合题',
      options: [],
      allowSkipLabel: '随缘，直接翻开第一页',
      questionKind: 'group',
      questions: [
        {
          id: 'q_s',
          kind: 'single',
          prompt: '单选方向',
          allowCustomNote: true,
          options: [
            { id: 's1', excerpt: '方向一' },
            { id: 's2', excerpt: '方向二' },
          ],
        },
        {
          id: 'q_m',
          kind: 'multi',
          prompt: '多选要素',
          maxSelections: 2,
          options: [
            { id: 'm1', excerpt: '要素A' },
            { id: 'm2', excerpt: '要素B' },
          ],
        },
        {
          id: 'q_r',
          kind: 'rank',
          prompt: '排序优先级',
          options: [
            { id: 'r1', excerpt: '优先1' },
            { id: 'r2', excerpt: '优先2' },
          ],
        },
        {
          id: 'q_t',
          kind: 'text',
          prompt: '明确底线',
          options: [],
        },
      ],
    };

    const built = buildRichStepChoice(step2, {
      q_s: { selectedOptionId: 's2', freeWhisper: '偏暗流' },
      q_m: { selectedOptionIds: ['m1', 'm2'] },
      q_r: { rankedOptionIds: ['r2', 'r1'] },
      q_t: { textValue: '  主角别降智  ' },
    });
    expect(built.skipped).toBe(false);
    expect(built.answers).toHaveLength(4);
    expect(built.answers?.[0]).toMatchObject({
      questionId: 'q_s',
      kind: 'single',
      selectedOptionId: 's2',
      freeWhisper: '偏暗流',
    });
    expect(built.answers?.[1]).toMatchObject({
      questionId: 'q_m',
      kind: 'multi',
      selectedOptionIds: ['m1', 'm2'],
    });
    expect(built.answers?.[2]).toMatchObject({
      questionId: 'q_r',
      kind: 'rank',
      rankedOptionIds: ['r2', 'r1'],
    });
    expect(built.answers?.[3]).toMatchObject({
      questionId: 'q_t',
      kind: 'text',
      textValue: '主角别降智',
    });

    // Skip anytime preserves Round 1 confirmed + Round 2 partial current page
    const prior = [
      {
        stepIndex: 1,
        answers: [{ questionId: 'q_1', kind: 'single' as const, selectedOptionId: 'opt_1a' }],
        skipped: false,
      },
    ];
    const skipMerged = buildRichSkipAllChoices(prior, step2, {
      q_r: { rankedOptionIds: ['r2'] },
      q_t: { textValue: '留足意外惊喜' },
    });
    expect(skipMerged).toHaveLength(2);
    expect(skipMerged[0]!.stepIndex).toBe(1);
    expect(skipMerged[1]!.answers).toHaveLength(2);

    // Reference source extraction treats ReferenceBundle.items as authoritative
    const bundle: ReferenceBundle = {
      items: [
        {
          kind: 'user_excerpt',
          title: '读者自带参考原文',
          text: '傍晚的菜市场热气腾腾，风吹过巷口。',
          source: 'user_provided:direct_input',
        },
        {
          kind: 'public_domain_excerpt',
          title: '《水浒传》第十回·林教头风雪山神庙',
          text: '只说林冲就床上放了包裹被卧……',
          source: 'public_domain:水浒传/第十回 | ref=https://zh.wikisource.org/wiki/test',
        },
      ],
    };
    const sources = collectDisplayReferenceSources({
      id: 'intake_test',
      sourceQuery: '水浒风雪',
      referenceBundle: bundle,
      steps: [],
      selectedChoices: [],
      createdAt: new Date().toISOString(),
    });
    expect(sources).toHaveLength(2);
    expect(sources[0]!.label).toBe('用户自贴参考原文');
    expect(sources[1]!.label).toBe('公版原文选段');
    expect(sources[1]!.sourceUrl).toBe('https://zh.wikisource.org/wiki/test');
  });

  it('2. 离线引擎端到端（/start -> /turn -> /commit）：歧义诚实追问、按历史动态分支、模型收束，产出 creativeBrief 与 referenceBundle', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false });

    try {
      // Step 1: Ambiguous author-only seed -> honest disambiguation + merged screen
      const startRes = await handle.dispatch('POST', '/api/intake/start', {
        query: '愤怒的香蕉',
      });
      expect(startRes.status).toBe(200);
      const s1 = startRes.data.session;
      expect(s1.flowMode).toBe('formal');
      expect(s1.hasAmbiguity).toBe(true);
      expect(s1.ambiguityNote).toContain('隐杀');
      expect(s1.ambiguityNote).toContain('赘婿');
      expect(s1.steps).toHaveLength(1);
      expect(s1.steps[0].questions).toHaveLength(2);
      expect(s1.steps[0].questions[0].isDisambiguation).toBe(true);
      expect(s1.steps[0].questions[0].kind).toBe('single');
      expect(s1.steps[0].questions[1].kind).toBe('multi');
      expect(Array.isArray(s1.referenceBundle.items)).toBe(true);

      // Step 2: Pick 历史权谋 (赘婿脉) + multi -> Round 2 dynamically branches to 权谋 rank + text
      const turn1Res = await handle.dispatch('POST', '/api/intake/turn', {
        sessionId: s1.id,
        choice: {
          stepIndex: 1,
          skipped: false,
          answers: [
            {
              questionId: 'q_1_disamb',
              kind: 'single',
              selectedOptionId: 'opt_disamb_zhuixu',
            },
            {
              questionId: 'q_1_focus',
              kind: 'multi',
              selectedOptionIds: ['opt_focus_scheme', 'opt_focus_pressure'],
            },
          ],
        },
      });
      expect(turn1Res.status).toBe(200);
      const s2 = turn1Res.data.session;
      expect(s2.readyToCommit).toBe(false);
      expect(s2.steps).toHaveLength(2);
      expect(s2.steps[1].questions[0].kind).toBe('rank');
      expect(s2.steps[1].questions[1].kind).toBe('text');
      expect(s2.steps[1].questions[0].prompt).toContain('历史权谋');

      // Step 3: Submit Round 2 rank + text + self-pasted userExcerpt -> model converges!
      const turn2Res = await handle.dispatch('POST', '/api/intake/turn', {
        sessionId: s1.id,
        userExcerpt: '风雪压在瓦檐上，他把账簿合起，没急着掀桌，只把算盘拨回去两颗珠子。',
        choice: {
          stepIndex: 2,
          skipped: false,
          answers: [
            {
              questionId: 'q_2_rank',
              kind: 'rank',
              rankedOptionIds: ['opt_z_wit', 'opt_z_cast', 'opt_z_storm'],
            },
            {
              questionId: 'q_2_text',
              kind: 'text',
              textValue: '不要降智反派，主角谋略要有现实代价',
            },
          ],
        },
      });
      expect(turn2Res.status).toBe(200);
      const s3 = turn2Res.data.session;
      expect(s3.readyToCommit).toBe(true);
      expect(s3.stopReason.length).toBeGreaterThan(4);
      expect(s3.referenceBundle.items.some((i: any) => i.kind === 'user_excerpt')).toBe(true);
      expect(s3.referenceSources.some((src: any) => src.sourceType === 'user_supplied')).toBe(true);

      // Step 4: Commit -> workspace carries creativeBrief + referenceBundle; reader boundary stays clean
      const commitRes = await handle.dispatch('POST', '/api/intake/commit', {
        sessionId: s1.id,
        choices: s3.selectedChoices,
        skipAll: false,
      });
      expect(commitRes.status).toBe(201);
      expect(commitRes.data.project.title).toBe('临安算局');
      expect(commitRes.data.project.prelude?.referenceSources?.length).toBeGreaterThanOrEqual(1);
      // Reader DTO strips workspace cleanly
      expect(commitRes.data.detail.activeSnapshot.workspace).toBeUndefined();

      // Root workspace contains full creativeBrief & referenceBundle.items
      const wsRes = await handle.dispatch(
        'GET',
        `/api/projects/${commitRes.data.project.id}/workspace`,
      );
      expect(wsRes.status).toBe(200);
      const ws = wsRes.data.workspace;
      expect(typeof ws.creativeBrief).toBe('string');
      expect(ws.creativeBrief).toContain('不要降智反派，主角谋略要有现实代价');
      expect(ws.creativeBrief).toContain('可发挥余地与反预期空间');
      expect(ws.creativeBrief).toContain('优先级排序');
      expect(ws.referenceBundle.items.some((i: any) => i.kind === 'user_excerpt')).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('3. 随时跳过保留全量（含前轮 + 当页多题型 + 自贴片段）且接入公版 ReferenceBundle.items 来源', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false });

    try {
      // Seed hits verified public-domain excerpt (`水浒传` / `林冲`) + userExcerpt
      const startRes = await handle.dispatch('POST', '/api/intake/start', {
        query: '水浒传 风雪山神庙 江湖复仇',
        userExcerpt: '朔风卷着雪粒砸在破庙门板上，他把花枪靠在神案边，温了半壶冷酒。',
      });
      expect(startRes.status).toBe(200);
      const session = startRes.data.session;
      const kinds = session.referenceBundle.items.map((i: any) => i.kind);
      expect(kinds).toContain('user_excerpt');
      expect(kinds).toContain('public_domain_excerpt');
      expect(session.referenceSources.some((s: any) => s.sourceType === 'public_domain')).toBe(true);

      // Skip directly on Round 1 while carrying partial current-page rank + text!
      const commitRes = await handle.dispatch('POST', '/api/intake/commit', {
        sessionId: session.id,
        skipAll: true,
        choices: [
          {
            stepIndex: 1,
            skipped: false,
            answers: [
              {
                questionId: session.steps[0].questions[0].id,
                kind: 'rank',
                rankedOptionIds: [session.steps[0].questions[0].options[1].id],
              },
              {
                questionId: session.steps[0].questions[1].id,
                kind: 'text',
                textValue: '开篇风雪肃杀但不要拖沓',
              },
            ],
          },
        ],
      });
      expect(commitRes.status).toBe(201);
      const wsRes = await handle.dispatch(
        'GET',
        `/api/projects/${commitRes.data.project.id}/workspace`,
      );
      expect(wsRes.data.workspace.creativeBrief).toContain('开篇风雪肃杀但不要拖沓');
      expect(wsRes.data.workspace.referenceBundle.items.map((i: any) => i.kind)).toContain(
        'public_domain_excerpt',
      );
    } finally {
      await handle.close();
    }
  });

  it('4. 真实模型协议（agent_bridge）：验证 start/turn/commit 透传 ReferenceBundle.items、历史回答、模型收束与预算上限', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false, pipelineVersion: 'v3' });
    handle.kernel.router.applyGlobalProvider('agent_bridge', 'formal-intake-mock');

    const capturedPrompts: Record<string, string[]> = {
      start: [],
      turn: [],
      commit: [],
    };

    handle.kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        capturedPrompts.start.push(req.dynamicUserPrompt);
        return {
          text: JSON.stringify({
            readyToCommit: false,
            hasAmbiguity: true,
            ambiguityNote: '未核实作品名，先确认题材方向。',
            recognitionNote: '未核实作品名，先确认题材方向。',
            step: {
              stepIndex: 1,
              allowSkipLabel: '随缘，直接翻开第一页',
              questions: [
                {
                  id: 'q1_disamb',
                  kind: 'single',
                  prompt: '你更偏向哪种世界舞台？',
                  targetDimension: '题材消歧',
                  isDisambiguation: true,
                  options: [
                    { id: 'w1', label: '古典江湖', excerpt: '风雪客栈与恩怨清算' },
                    { id: 'w2', label: '都市暗流', excerpt: '烟火街巷与旧债逼近' },
                  ],
                },
                {
                  id: 'q1_multi',
                  kind: 'multi',
                  prompt: '前五章最看重哪两项？',
                  targetDimension: '开篇兑现',
                  maxSelections: 2,
                  options: [
                    { id: 'f1', label: '快节奏破局', excerpt: '不憋屈、早见正反馈' },
                    { id: 'f2', label: '活人对手戏', excerpt: '对话机锋与真实脾气' },
                    { id: 'f3', label: '草蛇灰线', excerpt: '伏笔与格局逐层展开' },
                  ],
                },
              ],
            },
          }),
        };
      }

      if (req.pluginId === 'crew.empathy-intake.turn') {
        capturedPrompts.turn.push(req.dynamicUserPrompt);
        return {
          text: JSON.stringify({
            readyToCommit: true,
            stopReason: '题材与开篇重点已经明确，保留剩余发挥空间即可开书。',
          }),
        };
      }

      if (req.pluginId === 'crew.empathy-intake.commit') {
        capturedPrompts.commit.push(req.dynamicUserPrompt);
        return {
          text: JSON.stringify({
            bookTitle: '雪夜旧栈',
            epigraph: '风雪封门那一夜，旧账比炭火先烧起来。',
            worldStage: '古典江湖',
            soulMd:
              '这是一部节奏利落、人物鲜活的古典江湖原创长篇。故事从大雪封路的驿道旧栈起手，失意镖师沈长川与来历不明的算账女掌柜周明微因一桩灭门旧账被迫同行，语域自然通俗而有余韵，保留反预期惊喜。',
            creativeBrief:
              '【明确要求】采用古典江湖舞台，拒绝降智反派。\n【核心偏好】兼顾快节奏破局与活人对手戏。\n【可发挥余地】允许自然生长新配角、新势力与超出预期的反转。',
            initialCodex: [
              {
                category: 'character',
                title: '沈长川',
                aliases: ['沈镖头'],
                summary: '曾走北线的落魄镖师，嘴冷心热。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }

      throw new Error(`Unexpected pluginId: ${req.pluginId}`);
    });

    try {
      const startRes = await handle.dispatch('POST', '/api/intake/start', {
        query: '《未知寒栈》',
        userExcerpt: '雪下得很紧，破栈门闩响了两声，没人先开口。',
        maxRounds: 3,
      });
      expect(startRes.status).toBe(200);
      expect(capturedPrompts.start).toHaveLength(1);
      expect(capturedPrompts.start[0]).toContain('user_excerpt');
      expect(capturedPrompts.start[0]).toContain('破栈门闩响了两声');

      const turnRes = await handle.dispatch('POST', '/api/intake/turn', {
        sessionId: startRes.data.session.id,
        choice: {
          stepIndex: 1,
          skipped: false,
          answers: [
            { questionId: 'q1_disamb', kind: 'single', selectedOptionId: 'w1' },
            { questionId: 'q1_multi', kind: 'multi', selectedOptionIds: ['f1', 'f2'] },
          ],
        },
      });
      expect(turnRes.status).toBe(200);
      expect(turnRes.data.session.readyToCommit).toBe(true);
      expect(capturedPrompts.turn).toHaveLength(1);
      expect(capturedPrompts.turn[0]).toContain('古典江湖');
      expect(capturedPrompts.turn[0]).toContain('快节奏破局');

      const commitRes = await handle.dispatch('POST', '/api/intake/commit', {
        sessionId: startRes.data.session.id,
        choices: turnRes.data.session.selectedChoices,
        skipAll: false,
      });
      expect(commitRes.status).toBe(201);
      expect(capturedPrompts.commit).toHaveLength(1);
      expect(capturedPrompts.commit[0]).toContain('user_excerpt');
      expect(capturedPrompts.commit[0]).toContain('古典江湖');

      const wsRes = await handle.dispatch(
        'GET',
        `/api/projects/${commitRes.data.project.id}/workspace`,
      );
      expect(wsRes.data.workspace.creativeBrief).toContain('【可发挥余地】');
      expect(wsRes.data.workspace.referenceBundle.items[0].kind).toBe('user_excerpt');
    } finally {
      await handle.close();
    }
  });

  it('5. 追问在途立即随时开书：中止旧追问、携带刚提交与当页答案直接建书，旧追问晚到不覆盖扉页也不重复 commit', async () => {
    const initialSession: EmpathyIntakeSession = {
      id: 'intake_race_1',
      sourceQuery: '烟火气与隐秘旧债',
      flowMode: 'formal',
      maxRounds: 4,
      roundCount: 1,
      readyToCommit: false,
      steps: [
        {
          stepIndex: 1,
          gentleQuestion: '第一轮问题',
          options: [{ id: 'o1', excerpt: '慢热烟火' }],
          allowSkipLabel: '随缘，直接翻开第一页',
          questionKind: 'single',
          questions: [
            {
              id: 'q1',
              kind: 'single',
              prompt: '第一轮问题',
              options: [{ id: 'o1', excerpt: '慢热烟火' }],
            },
          ],
        },
      ],
      selectedChoices: [],
      createdAt: new Date().toISOString(),
    };

    const fakeProject = {
      id: 'proj_race_1',
      title: '雪夜旧栈',
      epigraph: '炭火还没凉，旧账先敲了门。',
    } as StoryProject;
    const fakeDetail = {
      project: fakeProject,
      branches: [],
      chapters: [],
      activeSnapshot: {} as ProjectDetailResponse['activeSnapshot'],
      presentationMode: 'reader',
    } as ProjectDetailResponse;

    let resolveLateTurn!: (val: { session: EmpathyIntakeSession }) => void;
    let observedTurnSignal: AbortSignal | undefined;
    const commitCalls: Array<{
      choices?: EmpathyIntakeChoice[];
      skipAll?: boolean;
      userExcerpt?: string;
    }> = [];
    const sessionEvents: Array<EmpathyIntakeSession | null> = [];
    const preludeEvents: Array<ProjectDetailResponse | null> = [];
    const advancingEvents: boolean[] = [];
    const committingEvents: boolean[] = [];
    const notifications: string[] = [];
    let committedSuccessCount = 0;

    const controller = new IntakeFlowController({
      advanceIntake: (_payload, signal) => {
        observedTurnSignal = signal;
        return new Promise<{ session: EmpathyIntakeSession }>((resolve) => {
          resolveLateTurn = resolve;
        });
      },
      commitIntake: async (payload) => {
        commitCalls.push({
          choices: payload.choices,
          skipAll: payload.skipAll,
          userExcerpt: payload.userExcerpt,
        });
        return { project: fakeProject, detail: fakeDetail };
      },
      onSessionChange: (s) => sessionEvents.push(s),
      onPreludeDetail: (d) => preludeEvents.push(d),
      onAdvancingChange: (v) => advancingEvents.push(v),
      onCommittingChange: (v) => committingEvents.push(v),
      onCommittedSuccess: () => {
        committedSuccessCount += 1;
      },
      onNotify: (m) => notifications.push(m),
    });

    controller.beginSession(initialSession);
    sessionEvents.length = 0;
    preludeEvents.length = 0;

    const submittedChoice: EmpathyIntakeChoice = {
      stepIndex: 1,
      optionId: 'o1',
      answers: [{ questionId: 'q1', kind: 'single', selectedOptionId: 'o1' }],
      skipped: false,
    };

    // Start slow follow-up turn (does NOT resolve yet)
    const turnPromise = controller.advanceTurn({
      choice: submittedChoice,
      choices: [submittedChoice],
      userExcerpt: '风吹过菜市场，灯笼摇了两下。',
    });

    expect(controller.isAdvancing()).toBe(true);
    expect(observedTurnSignal?.aborted).toBe(false);

    // While follow-up turn is still in flight, user immediately clicks "随时开书"
    const skipChoices = buildRichSkipAllChoices(
      [],
      initialSession.steps[0],
      { q1: { selectedOptionId: 'o1', freeWhisper: '别降智' } },
      '',
      [submittedChoice],
    );
    const detail = await controller.commit({
      choices: skipChoices,
      skipAll: true,
      userExcerpt: '风吹过菜市场，灯笼摇了两下。',
    });

    // Turn must be aborted immediately, advancing cleared, commit succeeded with full answers
    expect(observedTurnSignal?.aborted).toBe(true);
    expect(controller.isAdvancing()).toBe(false);
    expect(controller.isCommitting()).toBe(false);
    expect(detail?.project.title).toBe('雪夜旧栈');
    expect(commitCalls).toHaveLength(1);
    expect(commitCalls[0]!.skipAll).toBe(true);
    expect(commitCalls[0]!.userExcerpt).toBe('风吹过菜市场，灯笼摇了两下。');
    expect(commitCalls[0]!.choices?.[0]?.answers?.[0]).toMatchObject({
      selectedOptionId: 'o1',
      freeWhisper: '别降智',
    });
    expect(preludeEvents).toEqual([fakeDetail]);
    expect(committedSuccessCount).toBe(1);

    // Now the stale in-flight /turn response finally resolves LATE with readyToCommit=true!
    resolveLateTurn({
      session: {
        ...initialSession,
        roundCount: 2,
        readyToCommit: true,
        stopReason: '迟到的模型收束',
        selectedChoices: [submittedChoice],
      },
    });
    const lateTurnResult = await turnPromise;

    // Must be completely ignored: no session overwrite, no prelude overwrite, NO duplicate commit!
    expect(lateTurnResult).toBeNull();
    expect(sessionEvents).toHaveLength(0);
    expect(preludeEvents).toEqual([fakeDetail]);
    expect(commitCalls).toHaveLength(1);
    expect(notifications).toHaveLength(0);
    expect(advancingEvents).toEqual([true, false]);
    expect(committingEvents).toEqual([true, false]);
  });

  it('6. 追问在途跳过建书失败可完整恢复：保留会话与答案、忽略旧追问迟到返回、重试开书成功', async () => {
    const initialSession: EmpathyIntakeSession = {
      id: 'intake_recover_1',
      sourceQuery: '寒江孤舟',
      flowMode: 'formal',
      maxRounds: 4,
      roundCount: 1,
      readyToCommit: false,
      steps: [
        {
          stepIndex: 1,
          gentleQuestion: '第一问',
          options: [{ id: 'a', excerpt: '孤舟冷月' }],
          allowSkipLabel: '随缘，直接翻开第一页',
        },
      ],
      selectedChoices: [],
      createdAt: new Date().toISOString(),
    };

    const fakeProject = { id: 'proj_rec_1', title: '寒江渡' } as StoryProject;
    const fakeDetail = {
      project: fakeProject,
      branches: [],
      chapters: [],
      activeSnapshot: {} as ProjectDetailResponse['activeSnapshot'],
      presentationMode: 'reader',
    } as ProjectDetailResponse;

    let resolveStaleTurn!: (val: { session: EmpathyIntakeSession }) => void;
    let commitAttempt = 0;
    const notifications: string[] = [];
    const sessionUpdates: Array<EmpathyIntakeSession | null> = [];
    const preludeUpdates: Array<ProjectDetailResponse | null> = [];

    const controller = new IntakeFlowController({
      advanceIntake: () =>
        new Promise<{ session: EmpathyIntakeSession }>((resolve) => {
          resolveStaleTurn = resolve;
        }),
      commitIntake: async () => {
        commitAttempt += 1;
        if (commitAttempt === 1) {
          throw new Error('模型网关暂时超时');
        }
        return { project: fakeProject, detail: fakeDetail };
      },
      onSessionChange: (s) => sessionUpdates.push(s),
      onPreludeDetail: (d) => preludeUpdates.push(d),
      onAdvancingChange: () => {},
      onCommittingChange: () => {},
      onNotify: (m) => notifications.push(m),
    });

    controller.beginSession(initialSession);
    sessionUpdates.length = 0;
    preludeUpdates.length = 0;

    const c1: EmpathyIntakeChoice = { stepIndex: 1, optionId: 'a', skipped: false };
    const staleTurnPromise = controller.advanceTurn({ choice: c1, choices: [c1] });
    expect(controller.isAdvancing()).toBe(true);

    // First skip-commit fails due to transient error
    const firstCommit = await controller.commit({ choices: [c1], skipAll: true });
    expect(firstCommit).toBeNull();
    expect(controller.isAdvancing()).toBe(false);
    expect(controller.isCommitting()).toBe(false);
    expect(controller.getSession()?.id).toBe('intake_recover_1');
    expect(preludeUpdates).toHaveLength(0);
    expect(notifications[0]).toContain('模型网关暂时超时');

    // Stale aborted turn resolves late with a brand new step -> MUST still be ignored!
    resolveStaleTurn({
      session: {
        ...initialSession,
        roundCount: 2,
        steps: [
          ...initialSession.steps,
          {
            stepIndex: 2,
            gentleQuestion: '不应出现的迟到第二问',
            options: [{ id: 'b', excerpt: '迟到选项' }],
            allowSkipLabel: '随缘',
          },
        ],
      },
    });
    expect(await staleTurnPromise).toBeNull();
    expect(sessionUpdates).toHaveLength(0);
    expect(controller.getSession()?.steps).toHaveLength(1);

    // User retries commit cleanly -> succeeds!
    const retryCommit = await controller.commit({ choices: [c1], skipAll: true });
    expect(retryCommit?.project.title).toBe('寒江渡');
    expect(commitAttempt).toBe(2);
    expect(preludeUpdates).toEqual([fakeDetail]);
  });

  it('7. 追问失败可恢复 + reset 取消在途请求不串台', async () => {
    const initialSession: EmpathyIntakeSession = {
      id: 'intake_fail_turn',
      sourceQuery: '旧巷茶馆',
      flowMode: 'formal',
      steps: [],
      selectedChoices: [],
      createdAt: new Date().toISOString(),
    };

    const fakeDetail = {
      project: { id: 'proj_ok', title: '茶烟未散' } as StoryProject,
      branches: [],
      chapters: [],
      activeSnapshot: {} as ProjectDetailResponse['activeSnapshot'],
      presentationMode: 'reader',
    } as ProjectDetailResponse;

    let resolveSecondTurn!: (v: { session: EmpathyIntakeSession }) => void;
    let turnCount = 0;
    const notifications: string[] = [];
    const sessionEvents: Array<EmpathyIntakeSession | null> = [];

    const controller = new IntakeFlowController({
      advanceIntake: async () => {
        turnCount += 1;
        if (turnCount === 1) {
          throw new Error('追问上游限流');
        }
        return new Promise((resolve) => {
          resolveSecondTurn = resolve;
        });
      },
      commitIntake: async () => ({ project: fakeDetail.project, detail: fakeDetail }),
      onSessionChange: (s) => sessionEvents.push(s),
      onPreludeDetail: () => {},
      onAdvancingChange: () => {},
      onCommittingChange: () => {},
      onNotify: (m) => notifications.push(m),
    });

    controller.beginSession(initialSession);
    const c1: EmpathyIntakeChoice = { stepIndex: 1, optionId: 'x', skipped: false };

    // Turn #1 fails -> advancing resets, session intact, error notified
    const failedTurn = await controller.advanceTurn({ choice: c1, choices: [c1] });
    expect(failedTurn).toBeNull();
    expect(controller.isAdvancing()).toBe(false);
    expect(controller.getSession()?.id).toBe('intake_fail_turn');
    expect(notifications[0]).toContain('追问上游限流');

    // Start Turn #2, then user cancels back to lobby (reset)
    const cancelledTurnPromise = controller.advanceTurn({ choice: c1, choices: [c1] });
    expect(controller.isAdvancing()).toBe(true);
    sessionEvents.length = 0;
    controller.reset();
    expect(controller.isAdvancing()).toBe(false);
    expect(controller.getSession()).toBeNull();

    resolveSecondTurn({ session: { ...initialSession, readyToCommit: true } });
    expect(await cancelledTurnPromise).toBeNull();
    // Only the reset(null) event fired; stale late turn did not resurrect session
    expect(sessionEvents).toEqual([null]);
  });

  it('8. 前台题型操作说明完整且收起 01/02 装饰编号与轮次上限等内部细节', () => {
    expect(formatQuestionKindInstruction('single', 3)).toContain('择一项');
    expect(formatQuestionKindInstruction('multi', 4, 2, 1)).toBe('最多可选 2 项（已选 1 项）');
    expect(formatQuestionKindInstruction('rank', 3)).toContain('↑ ↓');
    expect(formatQuestionKindInstruction('text', 0)).toContain('留空');

    // Verify inFlightSubmittedChoices merges prior + just-submitted + current-page without losing or duplicating
    const step2: EmpathyPromptStep = {
      stepIndex: 2,
      gentleQuestion: '第二问',
      options: [{ id: 's2', excerpt: '快节奏' }],
      allowSkipLabel: '随缘',
    };
    const merged = buildRichSkipAllChoices(
      [{ stepIndex: 1, optionId: 's1', skipped: false }],
      step2,
      {},
      '',
      [
        { stepIndex: 1, optionId: 's1', skipped: false },
        { stepIndex: 2, optionId: 's2', skipped: false },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(merged.map((c) => c.stepIndex)).toEqual([1, 2]);
    expect(merged[1]!.optionId).toBe('s2');

    // Verify frontstage TSX no longer renders decorative 01/02 index or round-ceiling meta,
    // and skip handler/button only gate on `committing` (not `advancing`)
    const viewSrc = readFileSync(
      resolve(process.cwd(), 'apps/web/src/components/EmpathyIntakeView.tsx'),
      'utf8',
    );
    expect(viewSrc).not.toContain('intake-q-index');
    expect(viewSrc).not.toContain('上限 ${maxRounds} 轮');
    expect(viewSrc).not.toContain('const busy = advancing || committing');
    expect(viewSrc).toContain('disabled={committing}');
  });

  it('9. 清空已附参考原文：显式空字符串移除旧段，undefined 保持继承', async () => {
    const oldExcerpt = '风雪压在瓦檐上，他把账簿合起，只拨回两颗算盘珠。';

    // Pure helper contract
    expect(resolveSubmittedUserExcerpt('', undefined)).toBeUndefined();
    expect(resolveSubmittedUserExcerpt('   ', undefined)).toBeUndefined();
    expect(resolveSubmittedUserExcerpt(oldExcerpt, oldExcerpt)).toBeUndefined();
    expect(resolveSubmittedUserExcerpt('', oldExcerpt)).toBe('');
    expect(resolveSubmittedUserExcerpt('   ', oldExcerpt)).toBe('');
    expect(resolveSubmittedUserExcerpt('  新参考片段  ', oldExcerpt)).toBe('新参考片段');

    // End-to-end through IntakeFlowController -> server /api/intake/commit
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false });

    try {
      // Case A: user clears previously attached excerpt -> "" forwarded -> server removes user_excerpt
      const startClear = await handle.dispatch('POST', '/api/intake/start', {
        query: '寒夜旧账',
        userExcerpt: oldExcerpt,
      });
      expect(startClear.status).toBe(200);
      const sessionA: EmpathyIntakeSession = startClear.data.session;
      expect(sessionA.userExcerpt).toBe(oldExcerpt);
      expect(sessionA.referenceBundle?.items.some((i) => i.kind === 'user_excerpt')).toBe(true);

      const forwardedA: Array<string | undefined> = [];
      const controllerA = new IntakeFlowController({
        advanceIntake: async (payload) => {
          const r = await handle.dispatch('POST', '/api/intake/turn', payload);
          return r.data;
        },
        commitIntake: async (payload) => {
          forwardedA.push(payload.userExcerpt);
          const r = await handle.dispatch('POST', '/api/intake/commit', payload);
          return r.data;
        },
        onSessionChange: () => {},
        onPreludeDetail: () => {},
        onAdvancingChange: () => {},
        onCommittingChange: () => {},
        onNotify: () => {},
      });
      controllerA.beginSession(sessionA);

      const clearedParam = resolveSubmittedUserExcerpt('', sessionA.userExcerpt);
      expect(clearedParam).toBe('');
      const detailA = await controllerA.commit({
        choices: [],
        skipAll: true,
        userExcerpt: clearedParam,
      });
      expect(forwardedA).toEqual(['']);
      expect(detailA).not.toBeNull();

      const wsA = await handle.dispatch(
        'GET',
        `/api/projects/${detailA!.project.id}/workspace`,
      );
      expect(
        wsA.data.workspace.referenceBundle.items.some((i: any) => i.kind === 'user_excerpt'),
      ).toBe(false);

      // Case B: user leaves previously attached excerpt untouched -> undefined forwarded -> server inherits it
      const startInherit = await handle.dispatch('POST', '/api/intake/start', {
        query: '寒夜旧账',
        userExcerpt: oldExcerpt,
      });
      const sessionB: EmpathyIntakeSession = startInherit.data.session;

      const forwardedB: Array<string | undefined> = [];
      const controllerB = new IntakeFlowController({
        advanceIntake: async (payload) => {
          const r = await handle.dispatch('POST', '/api/intake/turn', payload);
          return r.data;
        },
        commitIntake: async (payload) => {
          forwardedB.push(payload.userExcerpt);
          const r = await handle.dispatch('POST', '/api/intake/commit', payload);
          return r.data;
        },
        onSessionChange: () => {},
        onPreludeDetail: () => {},
        onAdvancingChange: () => {},
        onCommittingChange: () => {},
        onNotify: () => {},
      });
      controllerB.beginSession(sessionB);

      const inheritParam = resolveSubmittedUserExcerpt(oldExcerpt, sessionB.userExcerpt);
      expect(inheritParam).toBeUndefined();
      const detailB = await controllerB.commit({
        choices: [],
        skipAll: true,
        userExcerpt: inheritParam,
      });
      expect(forwardedB).toEqual([undefined]);
      expect(detailB).not.toBeNull();

      const wsB = await handle.dispatch(
        'GET',
        `/api/projects/${detailB!.project.id}/workspace`,
      );
      expect(
        wsB.data.workspace.referenceBundle.items.some((i: any) => i.kind === 'user_excerpt'),
      ).toBe(true);
    } finally {
      await handle.close();
    }
  });
});
