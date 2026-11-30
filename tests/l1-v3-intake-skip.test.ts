import { describe, expect, it } from 'vitest';
import type { EmpathyIntakeChoice } from '@novel-harness/contracts';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';
import { createNovelHarnessServer } from '../apps/server/src/index.js';
import {
  buildSkipAllChoices,
  buildStepChoice,
} from '../apps/web/src/components/EmpathyIntakeView.tsx';

function installMockIntakeInvoker(kernel: NovelHarnessKernel): string[] {
  const capturedCommitPrompts: string[] = [];

  kernel.router.updateConfig({
    lookAheadEnabled: false,
    activeProfile: 'webnovel-flow',
    pipelineVersion: 'v3',
  });
  kernel.router.applyGlobalProvider('agent_bridge', 'intake-skip-local-mock');

  kernel.router.setCustomInvoker(async (req) => {
    if (req.pluginId === 'crew.empathy-intake.start') {
      return {
        text: JSON.stringify({
          steps: [
            {
              stepIndex: 1,
              gentleQuestion: '合上书很久以后，哪一幕最容易在夜里忽然浮出来？',
              allowSkipLabel: '随缘，直接翻开第一页',
              options: [
                {
                  id: 'opt_1a',
                  excerpt: '“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”',
                  caption: '星海压顶时，没想过退后半步',
                },
                {
                  id: 'opt_1b',
                  excerpt: '被踩进泥里的废脉少年，忍到所有人都以为他认命了，才在一夕之间把天掀翻。',
                },
              ],
            },
            {
              stepIndex: 2,
              gentleQuestion: '如果今晚翻开一本新故事，你更希望第一口尝到哪种空气？',
              allowSkipLabel: '随缘，直接翻开第一页',
              options: [
                {
                  id: 'opt_2a',
                  excerpt: '快意直白、大开大合，该护短时绝不憋屈，该清算时痛痛快快。',
                },
                {
                  id: 'opt_2b',
                  excerpt: '先留一段热乎气和嘴硬斗嘴的日常，再把宿命的浪头一点点压过来。',
                },
              ],
            },
          ],
        }),
      };
    }

    if (req.pluginId === 'crew.empathy-intake.commit') {
      capturedCommitPrompts.push(req.dynamicUserPrompt);
      return {
        text: JSON.stringify({
          bookTitle: '霜夜执剑行',
          epigraph: '风雪压顶的时候，总有人先把那盏快灭的灯护在怀里。',
          worldStage: '东方玄幻',
          soulMd:
            '这是一部通俗利落、情感浓度极高的东方玄幻长篇。开局于边城药铺的残脉少年林砚与寄宿铜玦的红衣残魂昭离，先留热乎日常与护短底色，再逐步掀起宿命风浪，保留独立原创惊喜。',
          initialCodex: [
            {
              category: 'character',
              title: '林砚',
              aliases: ['阿砚'],
              summary: '边城药铺残脉少年，嘴硬护短。',
              alwaysActive: true,
            },
          ],
        }),
      };
    }

    throw new Error(`Unexpected pluginId in local intake mock: ${req.pluginId}`);
  });

  return capturedCommitPrompts;
}

describe('v3.0 共情采风「随缘，直接翻开第一页」skipAll 回归测试', () => {
  describe('1. prior + 空当前：前一题已确认，当前题未选未填直接点跳过', () => {
    it('前端保留第 1 题已确认选择，不追加第 2 题空项，并真实送达建书模型 commit prompt', async () => {
      const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
      await kernel.ctx.plugin(storyCrewBundlePlugin);
      await kernel.start();
      const commitPrompts = installMockIntakeInvoker(kernel);

      try {
        const started = await kernel.ctx.empathyIntake.startIntake('逆天邪神 火星引力');
        // 模拟第 1 题点「继续」确认，第 2 题未选未填直接点「随缘，直接翻开第一页」
        const step1Choice = buildStepChoice(1, 'opt_1a', '  想要护短又宿命的拉扯  ');
        const skipChoices = buildSkipAllChoices([step1Choice], 2, undefined, '   ');

        expect(skipChoices).toEqual([
          {
            stepIndex: 1,
            optionId: 'opt_1a',
            freeWhisper: '想要护短又宿命的拉扯',
            skipped: false,
          },
        ]);

        const res = await kernel.ctx.empathyIntake.commitIntake({
          sessionId: started.session.id,
          choices: skipChoices,
          skipAll: true,
        });

        expect(res.session?.selectedChoices).toEqual(skipChoices);
        expect(commitPrompts).toHaveLength(1);
        const prompt = commitPrompts[0]!;
        expect(prompt).toContain('合上书很久以后，哪一幕最容易在夜里忽然浮出来？');
        expect(prompt).toContain('“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”');
        expect(prompt).toContain('并附言：「想要护短又宿命的拉扯」');
        expect(prompt).not.toContain('（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）');
        // 保持 v3 基线同口径，不附加额外的一刀切审美新指令
        expect(prompt).not.toContain('严格尊重上述');
      } finally {
        await kernel.stop();
      }
    });

    it('前一题仅填附言（未选卡片）、当前题空直接跳过 -> 附言保留且格式与基线一致', async () => {
      const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
      await kernel.ctx.plugin(storyCrewBundlePlugin);
      await kernel.start();
      const commitPrompts = installMockIntakeInvoker(kernel);

      try {
        const started = await kernel.ctx.empathyIntake.startIntake('逆天邪神 火星引力');
        const step1Choice = buildStepChoice(1, undefined, '  别上来就开虐，先铺一点日常  ');
        const skipChoices = buildSkipAllChoices([step1Choice], 2, undefined, '');

        const res = await kernel.ctx.empathyIntake.commitIntake({
          sessionId: started.session.id,
          choices: skipChoices,
          skipAll: true,
        });

        expect(res.session?.selectedChoices).toEqual([
          {
            stepIndex: 1,
            optionId: undefined,
            freeWhisper: '别上来就开虐，先铺一点日常',
            skipped: false,
          },
        ]);
        expect(commitPrompts).toHaveLength(1);
        expect(commitPrompts[0]).toContain('并附言：「别上来就开虐，先铺一点日常」');
      } finally {
        await kernel.stop();
      }
    });
  });

  describe('2. prior + 当前有输入：前序已确认 + 当前题有选项或附言直接点跳过', () => {
    it('同时保留前序已确认答案与当前题未点「继续」的选项/附言，完整送达建书模型', async () => {
      const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
      await kernel.ctx.plugin(storyCrewBundlePlugin);
      await kernel.start();
      const commitPrompts = installMockIntakeInvoker(kernel);

      try {
        const started = await kernel.ctx.empathyIntake.startIntake('逆天邪神 火星引力');
        const step1Choice = buildStepChoice(1, 'opt_1a', '第一题附言');
        const skipChoices = buildSkipAllChoices(
          [step1Choice],
          2,
          'opt_2b',
          '  第二题补充日常节奏  ',
        );

        expect(skipChoices).toEqual([
          {
            stepIndex: 1,
            optionId: 'opt_1a',
            freeWhisper: '第一题附言',
            skipped: false,
          },
          {
            stepIndex: 2,
            optionId: 'opt_2b',
            freeWhisper: '第二题补充日常节奏',
            skipped: false,
          },
        ]);

        const res = await kernel.ctx.empathyIntake.commitIntake({
          sessionId: started.session.id,
          choices: skipChoices,
          skipAll: true,
        });

        expect(res.session?.selectedChoices).toEqual(skipChoices);
        expect(commitPrompts).toHaveLength(1);
        const prompt = commitPrompts[0]!;
        expect(prompt).toContain('“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”');
        expect(prompt).toContain('并附言：「第一题附言」');
        expect(prompt).toContain('先留一段热乎气和嘴硬斗嘴的日常，再把宿命的浪头一点点压过来。');
        expect(prompt).toContain('并附言：「第二题补充日常节奏」');
        expect(prompt).not.toContain('（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）');
      } finally {
        await kernel.stop();
      }
    });

    it('第 1 题即已选片段但未点「继续」直接按跳过 -> 停止追问并保留第 1 题选项送达建书模型', async () => {
      const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
      await kernel.ctx.plugin(storyCrewBundlePlugin);
      await kernel.start();
      const commitPrompts = installMockIntakeInvoker(kernel);

      try {
        const started = await kernel.ctx.empathyIntake.startIntake('逆天邪神 火星引力');
        const skipChoices = buildSkipAllChoices([], 1, 'opt_1b', '');

        expect(skipChoices).toEqual([
          {
            stepIndex: 1,
            optionId: 'opt_1b',
            freeWhisper: undefined,
            skipped: false,
          },
        ]);

        await kernel.ctx.empathyIntake.commitIntake({
          sessionId: started.session.id,
          choices: skipChoices,
          skipAll: true,
        });

        expect(commitPrompts).toHaveLength(1);
        expect(commitPrompts[0]).toContain(
          '被踩进泥里的废脉少年，忍到所有人都以为他认命了，才在一夕之间把天掀翻。',
        );
      } finally {
        await kernel.stop();
      }
    });
  });

  describe('3. 完全空：真正无答案时保持原随缘路径', () => {
    it('无前序且当前未选未填（或传 undefined / [] / skipped 项）-> 均命中原始空路径文案', async () => {
      const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
      await kernel.ctx.plugin(storyCrewBundlePlugin);
      await kernel.start();
      const commitPrompts = installMockIntakeInvoker(kernel);

      try {
        const uiEmpty = buildSkipAllChoices([], 1, undefined, '   ');
        expect(uiEmpty).toEqual([]);

        const rawCases: Array<EmpathyIntakeChoice[] | undefined> = [
          uiEmpty,
          undefined,
          [{ stepIndex: 1, skipped: true }],
          [{ stepIndex: 1, optionId: undefined, freeWhisper: '   ', skipped: false }],
        ];

        for (const rawChoices of rawCases) {
          const started = await kernel.ctx.empathyIntake.startIntake('逆天邪神 火星引力');
          const res = await kernel.ctx.empathyIntake.commitIntake({
            sessionId: started.session.id,
            choices: rawChoices,
            skipAll: true,
          });
          expect(res.session?.selectedChoices).toEqual([]);
        }

        expect(commitPrompts).toHaveLength(4);
        for (const prompt of commitPrompts) {
          expect(prompt).toContain(
            '（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）',
          );
        }
      } finally {
        await kernel.stop();
      }
    });
  });

  describe('4. 服务端 API 旧字段兼容性回归（本地模拟，不调外部 API）', () => {
    it('POST /api/intake/commit 保持 sessionId/queryFallback/choices/skipAll 旧字段并正确透传至建书模型', async () => {
      const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
      const commitPrompts = installMockIntakeInvoker(handle.kernel);

      try {
        const start1 = await handle.dispatch('POST', '/api/intake/start', {
          query: '逆天邪神 火星引力',
        });
        expect(start1.status).toBe(200);

        const commitKeep = await handle.dispatch('POST', '/api/intake/commit', {
          sessionId: start1.data.session.id,
          queryFallback: '逆天邪神 火星引力',
          choices: [
            {
              stepIndex: 1,
              optionId: 'opt_1a',
              freeWhisper: '希望师徒并肩破局',
              skipped: false,
            },
          ],
          skipAll: true,
        });
        expect(commitKeep.status).toBe(201);
        expect(commitKeep.data.project.harnessVersion).toBe(3);

        const start2 = await handle.dispatch('POST', '/api/intake/start', {
          query: '逆天邪神 火星引力',
        });
        const commitEmpty = await handle.dispatch('POST', '/api/intake/commit', {
          sessionId: start2.data.session.id,
          queryFallback: '逆天邪神 火星引力',
          choices: [],
          skipAll: true,
        });
        expect(commitEmpty.status).toBe(201);

        expect(commitPrompts).toHaveLength(2);
        expect(commitPrompts[0]).toContain(
          '“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”',
        );
        expect(commitPrompts[0]).toContain('并附言：「希望师徒并肩破局」');
        expect(commitPrompts[1]).toContain(
          '（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）',
        );
      } finally {
        await handle.close();
      }
    });
  });
});
