import { Context, Service } from '@deepseek-ai/cordis';
import { buildCharacterPrivateView, detectSecretLeaks } from '@novel-harness/canon';
import type {
  ActorRehearsalTurn,
  CharacterPrivateView,
  CharacterSecretDiary,
  CrewPreset,
  StepTelemetry,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import type { ChapterBeatPlan } from './director.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    actorSandbox: ActorSandboxService;
  }
}

export interface RehearsalPackage {
  turns: ActorRehearsalTurn[];
  secretDiaries: CharacterSecretDiary[];
  telemetrySteps: StepTelemetry[];
  leakWarnings: string[];
}

function buildStandInActorTurn(
  view: CharacterPrivateView,
  beat: ChapterBeatPlan,
  priorTurns: ActorRehearsalTurn[],
  chapterNumber: number,
): { turn: ActorRehearsalTurn; diary: CharacterSecretDiary } {
  const self = view.selfState;
  const item = self.heldItems[0] || '随身旧物';
  const mySecret = view.knownSecrets[0];
  const counterpart = view.otherCharactersPublic[0];
  const prevSpeaker = priorTurns[priorTurns.length - 1];

  let publicAction: string;
  let spokenDialogue: string;
  let subtext: string;
  let hiddenThought: string;
  let diaryMood: string;
  let diaryEntry: string;

  if (self.role === 'protagonist') {
    publicAction = `指节在桌沿停了半息，顺手把「${item}」往袖口里收了收，迎上${counterpart?.name || '众人'}的目光。`;
    spokenDialogue = prevSpeaker
      ? `“${prevSpeaker.actorName}话说得挺体面，可人都在${beat.sceneLocation}了，藏着的那半句不如一块儿讲明白。”`
      : `“既然地方约在${beat.sceneLocation}，东西我也带到了，有话直说吧。”`;
    subtext = `把对话拉回地面，不陪对方绕弯子，顺便试出${counterpart?.name || '对方'}到底知道几分真话。`;
    hiddenThought = `按我眼下的打算——${self.privateAgenda}——绝不能被牵着鼻子走。${mySecret ? `只要「${mySecret.title}」还没露底，主动权就还在我这边。` : ''}`;
    diaryMood = '清醒克制 · 守住底线';
    diaryEntry = `第${chapterNumber}章片场暗记：在${beat.sceneLocation}说话时，我留意到${counterpart?.name || '对方'}停顿了半息。${self.privateAgenda}——手里还攥着「${item}」，这一关无论如何都得扛过去。`;
  } else if (self.role === 'love_interest' || self.role === 'wildcard') {
    publicAction = `垂眼理了理${self.outfit.split('，')[0]}，不着痕迹地往旁边挪了半步，挡开正面的锋芒。`;
    spokenDialogue = prevSpeaker
      ? `“${prevSpeaker.actorName}别把话说太满。今晚的事没表面那么简单。”`
      : `“真要摊牌就别拿旁人当幌子，有筹码现在拿出来。”`;
    subtext = `嘴上冷着降温，实则在暗中递眼色提醒。`;
    hiddenThought = `现在不能当众露口风，更不能让人看出我在做「${self.privateAgenda}」。${mySecret ? `关于「${mySecret.title}」的事还不到说破的时候。` : ''}`;
    diaryMood = '嘴硬心软 · 暗中记挂';
    const rawCore = (mySecret ? mySecret.content : self.privateAgenda).replace(/[。！？]+$/g, '');
    diaryEntry = `第${chapterNumber}章片场暗记：话出口的时候自己袖口里的手都在发紧。外人只当我不近人情，可${rawCore}。只盼熬过这一劫，还有机会好好说句人话。`;
  } else {
    publicAction = `慢悠悠摩挲着手里的${item}，面上仍稳着气度，视线却已经扫过门廊外的人手。`;
    spokenDialogue = prevSpeaker
      ? `“嘴硬没用。在${beat.sceneLocation}讲道理之前，先看看自己兜里有多少分量。”`
      : `“既然人都到了，旧事今天就一并清了，省得以后麻烦。”`;
    subtext = `用实力与阶层压迫试探对方底气，绝不承认心里闪过一丝忌惮。`;
    hiddenThought = `绝不能让对方坏了我的盘算：${self.privateAgenda}。${mySecret ? `「${mySecret.title}」绝不能走漏风声。` : ''}`;
    diaryMood = '表面从容 · 杀机暗生';
    diaryEntry = `第${chapterNumber}章片场暗记：刚才那一瞬间竟然让他抢了先手，实在失算。${self.privateAgenda}，筹谋这么久，断不能在阴沟里翻船。`;
  }

  return {
    turn: {
      actorId: self.id,
      actorName: self.name,
      publicAction,
      spokenDialogue,
      subtext,
      hiddenThought,
      isolationAudit: view.isolationAudit,
    },
    diary: {
      actorId: self.id,
      actorName: self.name,
      role: self.role,
      title: `${self.name}的未说出口`,
      mood: diaryMood,
      entry: diaryEntry,
      secretReferenced: mySecret?.title,
    },
  };
}

export class ActorSandboxService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'actorSandbox');
  }

  /**
   * On-demand isolated per-actor rehearsal turns (Step 1.5).
   * Strictly calls `buildCharacterPrivateView(snapshot, actorId)` so actors NEVER see
   * unauthorized secrets or others' `privateAgenda`, producing raw dramatic irony sparks
   * with living voice samples for `MasterDrafter`.
   */
  async rehearseScene(params: {
    snapshot: WorldSnapshot;
    beat: ChapterBeatPlan;
    preset: CrewPreset;
    nextChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<RehearsalPackage> {
    const { snapshot, beat, preset, nextChapterNumber, signal } = params;
    const turns: ActorRehearsalTurn[] = [];
    const secretDiaries: CharacterSecretDiary[] = [];
    const telemetrySteps: StepTelemetry[] = [];
    const leakWarnings: string[] = [];

    for (const actorId of beat.focalActorIds) {
      // PHYSICAL CODE-LEVEL ISOLATION: never pass full WorldSnapshot to actor!
      const privateView = buildCharacterPrivateView(snapshot, actorId);
      const soul = privateView.selfState.soulProfile;
      const fallback = buildStandInActorTurn(privateView, beat, turns, nextChapterNumber);

      const stablePrefixPrompt = `你正在 StoryCrew × Novel Harness「演员信息隔离排练室」中扮演活生生的角色【${privateView.actorName}】。
硬性表演规则：
1. 你只能根据【你亲眼所见】与【你已知的秘密】来反应，绝不可上帝视角猜出你不知道的秘密！
2. 说活人话！严禁端着架子演古装话剧或念排比台词。
   · 品格与底线：${soul?.virtueAndCode || privateView.selfState.archetype}
   · 性格底色与反差：${soul?.temperamentAndFlaw || privateView.speechStyle}
   · 说话禁忌：${soul?.speechTaboos?.join('；') || '绝不说 AI 套话与书面假台词'}
   · 你的原声标本：${soul?.voiceSamples?.join(' / ') || privateView.speechStyle}
3. 台词规则：${preset.dialogueRule}。
严格输出合法 JSON：{ "publicAction": "具体克制的外在动作", "spokenDialogue": "真正从你嘴里说出口的活人台词", "subtext": "藏在话背后的真实意图", "hiddenThought": "此刻只有你自己知道的真实心念", "diaryTitle": "角色隐藏心声标题", "diaryMood": "2~6字心境", "diaryEntry": "80~140字未写入正文的角色私密心声" }`;

      const priorPublicLines = turns
        .map((t) => `${t.actorName}（动作：${t.publicAction}）：${t.spokenDialogue}`)
        .join('\n');

      const dynamicUserPrompt = `场景：${beat.sceneLocation}（${beat.timelineLabel}）
你的状态：穿着「${privateView.selfState.outfit}」，持有「${privateView.selfState.heldItems.join('、') || '无'}」，伤势「${privateView.selfState.injuries.join('、') || '无'}」，心境「${privateView.selfState.emotionalState}」
你的私密目标（他人未知）：${privateView.selfState.privateAgenda}
你已知的秘密：${privateView.knownSecrets.map((s) => `${s.title}（${s.content}）`).join('；') || '暂无'}
场上可见的其他人公开信息：
${privateView.otherCharactersPublic.map((o) => `- ${o.name}（${o.aliveStatus}，穿：${o.outfit}，公开表现：${o.emotionalState}）`).join('\n')}
本场交锋焦点：${beat.stickyNote?.rehearsalFocus || beat.dramaticObjective}
场上刚才已发生的公开互动：
${priorPublicLines || '（你是本场第一个开口或行动的人）'}
请完全入戏，输出严格 JSON。`;

      const res = await invokeStructuredJson<{ turn: ActorRehearsalTurn; diary: CharacterSecretDiary }>({
        router: this.ctx.modelRouter,
        pluginId: `crew.actor-sandbox.${actorId}`,
        role: 'actor_sandbox',
        stablePrefixPrompt,
        dynamicUserPrompt,
        schemaHint:
          '{ "publicAction": string, "spokenDialogue": string, "subtext": string, "hiddenThought": string, "diaryTitle": string, "diaryMood": string, "diaryEntry": string }',
        maxTokens: 750,
        signal,
        standInOutputHint: 320,
        standInFallback: () => fallback,
        validate: (parsed) => {
          if (typeof parsed.spokenDialogue !== 'string' || parsed.spokenDialogue.trim().length < 2) {
            return { ok: false, reason: '缺少有效的 spokenDialogue' };
          }
          if (typeof parsed.publicAction !== 'string' || parsed.publicAction.trim().length < 2) {
            return { ok: false, reason: '缺少有效的 publicAction' };
          }
          return {
            ok: true,
            value: {
              turn: {
                actorId: privateView.actorId,
                actorName: privateView.actorName,
                publicAction: parsed.publicAction.trim(),
                spokenDialogue: parsed.spokenDialogue.trim(),
                subtext:
                  typeof parsed.subtext === 'string' && parsed.subtext.trim()
                    ? parsed.subtext.trim()
                    : '试探对方反应',
                hiddenThought:
                  typeof parsed.hiddenThought === 'string' && parsed.hiddenThought.trim()
                    ? parsed.hiddenThought.trim()
                    : privateView.selfState.privateAgenda,
                isolationAudit: privateView.isolationAudit,
              },
              diary: {
                actorId: privateView.actorId,
                actorName: privateView.actorName,
                role: privateView.role,
                title:
                  typeof parsed.diaryTitle === 'string' && parsed.diaryTitle.trim()
                    ? parsed.diaryTitle.trim()
                    : `${privateView.actorName}的未说出口`,
                mood:
                  typeof parsed.diaryMood === 'string' && parsed.diaryMood.trim()
                    ? parsed.diaryMood.trim()
                    : '暗流未歇',
                entry:
                  typeof parsed.diaryEntry === 'string' && parsed.diaryEntry.trim().length >= 20
                    ? parsed.diaryEntry.trim()
                    : `${privateView.actorName}把真正想说的话咽回了喉咙里。`,
                secretReferenced: privateView.knownSecrets[0]?.title,
              },
            },
          };
        },
      });

      telemetrySteps.push(...res.telemetrySteps);
      const { turn: finalTurn, diary: finalDiary } = res.data;

      // Deterministic isolation leak audit
      const combinedActorOutput = `${finalTurn.spokenDialogue} ${finalTurn.hiddenThought} ${finalDiary.entry}`;
      const leaked = detectSecretLeaks(combinedActorOutput, privateView, snapshot);
      if (leaked.length > 0) {
        leakWarnings.push(`演员「${privateView.actorName}」排演疑似提及未授权秘密：${leaked.join('、')}`);
      }

      turns.push(finalTurn);
      secretDiaries.push(finalDiary);
    }

    return {
      turns,
      secretDiaries,
      telemetrySteps,
      leakWarnings,
    };
  }

  /**
   * Post-chapter isolated backstage feature (Step 4 sidecar):
   * When a chapter skipped full pre-rehearsal (e.g. smooth `build_up` or direct `payoff`),
   * generates 1~2 heartfelt, physically isolated "未说出口的心声" for key non-POV characters
   * reacting authentically to the finalized chapter prose!
   */
  async generateSecretDiaries(params: {
    snapshot: WorldSnapshot;
    chapterContent: string;
    chapterNumber: number;
    povCharacterId: string;
    targetActorIds: string[];
    signal?: AbortSignal;
  }): Promise<{
    secretDiaries: CharacterSecretDiary[];
    telemetrySteps: StepTelemetry[];
    leakWarnings: string[];
  }> {
    const { snapshot, chapterContent, chapterNumber, povCharacterId, targetActorIds, signal } = params;
    const secretDiaries: CharacterSecretDiary[] = [];
    const telemetrySteps: StepTelemetry[] = [];
    const leakWarnings: string[] = [];

    // Prioritize 1~2 non-POV focal characters so readers see what the OTHER side hid!
    const nonPovIds = targetActorIds.filter((id) => id !== povCharacterId).slice(0, 2);
    const chosenIds = nonPovIds.length > 0 ? nonPovIds : targetActorIds.slice(0, 1);

    for (const actorId of chosenIds) {
      const privateView = buildCharacterPrivateView(snapshot, actorId);
      const soul = privateView.selfState.soulProfile;

      const standInDiary: CharacterSecretDiary = {
        actorId: privateView.actorId,
        actorName: privateView.actorName,
        role: privateView.role,
        title: `${privateView.actorName}的未说出口`,
        mood: '心事藏锋',
        entry: `第${chapterNumber}章落幕后，${privateView.actorName}独自静了一会儿。有些话刚才没能说出口，只能先压回心里。`,
        secretReferenced: privateView.knownSecrets[0]?.title,
      };

      const stablePrefixPrompt = `你是 StoryCrew 剧组「片场隐藏心声」的独立角色扮演者，此刻你就是【${privateView.actorName}】。
你刚刚演完第 ${chapterNumber} 章的戏，现在镜头关了、旁人都不在，请你写一段 90~160 字的【未说出口的真实内心独白 / 角色暗记】。
铁律：
1. 只能基于你亲眼所见、你已知的秘密与你自己的脾气说话，严禁上帝视角偷窥别人心里想什么！
2. 必须贴合你的原声口吻（${soul?.voiceSamples?.join(' / ') || privateView.speechStyle}），禁止 AI 鸡汤总结。
3. 严格输出合法 JSON：{ "title": "6~14字标题", "mood": "2~6字心境", "entry": "90~160字角色第一人称未说出口的心声" }`;

      const dynamicUserPrompt = `你的身份与私密目标：${privateView.selfState.archetype} / ${privateView.selfState.privateAgenda}
你的品格与反差：${soul?.virtueAndCode || ''}；${soul?.temperamentAndFlaw || ''}
你已知的秘密：${privateView.knownSecrets.map((s) => `${s.title}（${s.content}）`).join('；') || '暂无'}
刚才已经公开发生的本章正文（仅从中截取你身处现场所能感知到的言行）：
${chapterContent.slice(-1800)}

请以【${privateView.actorName}】第一人称写出镜头之外没说出口的那段心里话 JSON。`;

      const res = await invokeStructuredJson<CharacterSecretDiary>({
        router: this.ctx.modelRouter,
        pluginId: `crew.actor-diary.${actorId}`,
        role: 'actor_sandbox',
        stablePrefixPrompt,
        dynamicUserPrompt,
        schemaHint: '{ "title": string, "mood": string, "entry": "90~160字第一人称心声" }',
        maxTokens: 450,
        signal,
        standInOutputHint: 180,
        standInFallback: () => standInDiary,
        validate: (parsed) => {
          if (typeof parsed.entry !== 'string' || parsed.entry.trim().length < 25) {
            return { ok: false, reason: 'diary entry 缺失或过短' };
          }
          return {
            ok: true,
            value: {
              actorId: privateView.actorId,
              actorName: privateView.actorName,
              role: privateView.role,
              title:
                typeof parsed.title === 'string' && parsed.title.trim()
                  ? parsed.title.trim()
                  : `${privateView.actorName}的未说出口`,
              mood:
                typeof parsed.mood === 'string' && parsed.mood.trim()
                  ? parsed.mood.trim()
                  : '心事未平',
              entry: parsed.entry.trim(),
              secretReferenced: privateView.knownSecrets[0]?.title,
            },
          };
        },
      });

      telemetrySteps.push(...res.telemetrySteps);
      const leaked = detectSecretLeaks(res.data.entry, privateView, snapshot);
      if (leaked.length > 0) {
        leakWarnings.push(`角色花絮「${privateView.actorName}」疑似提及未授权秘密：${leaked.join('、')}`);
      }
      secretDiaries.push(res.data);
    }

    return { secretDiaries, telemetrySteps, leakWarnings };
  }
}

export const actorSandboxPlugin = {
  name: 'crew-actor-sandbox',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new ActorSandboxService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-actor-sandbox',
      name: '按需隔离排练与角色心声插件',
      version: '2.0.0',
      category: 'crew',
      role: 'actor_sandbox',
      description: '仅在强信息差对峙场次按需触发隔离排练，并在章末基于物理隔离视图产出非视角角色未说出口的心声花絮。',
      status: 'active',
      cordisService: 'actorSandbox',
    });
    ctx.effect(() => dispose);
  },
};
