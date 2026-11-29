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

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(cleaned.slice(s, e + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function buildStandInActorTurn(
  view: CharacterPrivateView,
  beat: ChapterBeatPlan,
  priorTurns: ActorRehearsalTurn[],
  chapterNumber: number,
): { turn: ActorRehearsalTurn; diary: CharacterSecretDiary } {
  const self = view.selfState;
  const item = self.heldItems[0] || '随身信物';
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
    publicAction = `指节轻叩桌面，把「${item}」往灯影里推了半寸，神色平稳地迎上${counterpart?.name || '众人'}的视线。`;
    spokenDialogue = prevSpeaker
      ? `“${prevSpeaker.actorName}话说得滴水不漏，可既然来了${beat.sceneLocation}，不如把藏在话尾巴后面的那句也一并讲完？”`
      : `“诸位既然把戏台搭在了${beat.sceneLocation}，我自然得带着${item}准时赴约。”`;
    subtext = `主动把节奏抢回自己手里，试探${counterpart?.name || '对方'}究竟知道多少底细。`;
    hiddenThought = `按我眼下的目标——${self.privateAgenda}——今晚绝不能被对方牵着鼻子走。${mySecret ? `只要「${mySecret.title}」还没被他们摸透，真正的后手就还在我掌心。` : ''}`;
    diaryMood = '清醒克制 · 暗藏锋芒';
    diaryEntry = `第${chapterNumber}章片场暗记：在${beat.sceneLocation}对峙时，我其实比表面上更在意${counterpart?.name || '对方'}刚才那一瞬的停顿。${self.privateAgenda}——这条路已经没有退路了，但我手里握着「${item}」，这一局，该轮到他们慌了。`;
  } else if (self.role === 'love_interest') {
    publicAction = `垂眸理了理${self.outfit.split('，')[0]}，在无人察觉的角度微微侧身，替场面留出一线缓冲余地。`;
    spokenDialogue = prevSpeaker
      ? `“${prevSpeaker.actorName}言重了。今晚的风这么急，有些话现在说透，未必对谁都有好处。”`
      : `“我来这里不是为了看你们互相试探的——若真有筹码，现在就摊开在明面上。”`;
    subtext = `嘴上像在劝阻降温，实则在借话递信号，提醒局势比表面更危险。`;
    hiddenThought = `我不能当众袒露真心，更不能让人察觉我在执行「${self.privateAgenda}」。${mySecret ? `关于「${mySecret.title}」的真相还不能现在捅破，否则只会把对方推到明枪暗箭正中央。` : ''}`;
    diaryMood = '口是心非 · 心弦紧绷';
    const rawCore = (mySecret ? mySecret.content : self.privateAgenda).replace(/[。！？]+$/g, '');
    diaryEntry = `第${chapterNumber}章片场暗记：说出那句冷淡的话时，我自己在袖口里捏紧了指尖。旁人只当我置身事外，可${rawCore}。但愿再撑过这一关，我还能亲口把欠下的解释说清。`;
  } else {
    publicAction = `慢条斯理地摩挲着手里的${item}，面上仍挂着从容笑意，目光却悄然扫过退路与暗哨方位。`;
    spokenDialogue = prevSpeaker
      ? `“好一张利嘴。只可惜，在${beat.sceneLocation}讲道理之前，得先看看手里握着几分实权。”`
      : `“既然人都到齐了，今晚就把旧事一次了断，省得日后再起波澜。”`;
    subtext = `用高位压迫试探对方虚实，绝不承认自己已经感到一丝不安。`;
    hiddenThought = `绝不能让对方打乱我的算盘：${self.privateAgenda}。${mySecret ? `「${mySecret.title}」绝不能在此刻走漏半点风声，必要时立刻启动备用棋子灭口！` : ''}`;
    diaryMood = '表面从容 · 杀意渐起';
    diaryEntry = `第${chapterNumber}章片场暗记：刚才那一刻我竟然被逼退了半步——真是荒唐。${self.privateAgenda}，筹谋了这么久，绝不能栽在今天。我倒要看看，下一次交锋时，对方还能不能笑得这么稳。`;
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
   * Executes isolated per-actor rehearsal turns.
   * Each actor ONLY receives their physically filtered `CharacterPrivateView`,
   * guaranteeing genuine dramatic irony and zero omniscient leaks.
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

      const fallback = buildStandInActorTurn(privateView, beat, turns, nextChapterNumber);

      const stablePrefixPrompt = `你正在 StoryCrew「演员信息隔离排练室」中独立扮演角色【${privateView.actorName}】。
硬性表演规则：
1. 你只能根据【你亲眼所见】与【你已知的秘密】来表演，绝不可上帝视角猜测你不知道的事情！
2. 说话风格：${privateView.speechStyle}。台词规则：${preset.dialogueRule}。
3. 禁止使用 AI 套话（嘴角勾起一抹、不由自主、空气仿佛凝固等）。
严格输出 JSON：{ "publicAction": "外在动作", "spokenDialogue": "说出口的台词", "subtext": "潜台词", "hiddenThought": "此刻真实内心OS", "diaryTitle": "角色隐藏日记标题", "diaryMood": "2~6字心境", "diaryEntry": "80~140字未写入正文的角色私密内心日记" }`;

      const priorPublicLines = turns
        .map((t) => `${t.actorName}（动作：${t.publicAction}）：${t.spokenDialogue}`)
        .join('\n');

      const dynamicUserPrompt = `场景：${beat.sceneLocation}（${beat.timelineLabel}）
你的当前状态：穿着「${privateView.selfState.outfit}」，持有「${privateView.selfState.heldItems.join('、') || '无'}」，伤势「${privateView.selfState.injuries.join('、') || '无'}」，心境「${privateView.selfState.emotionalState}」
你的私密目标（他人未知）：${privateView.selfState.privateAgenda}
你已知的秘密：${privateView.knownSecrets.map((s) => `${s.title}（${s.content}）`).join('；') || '暂无'}
场上可见的其他人公开信息：
${privateView.otherCharactersPublic.map((o) => `- ${o.name}（${o.aliveStatus}，穿：${o.outfit}，公开表现：${o.emotionalState}）`).join('\n')}
导演给本场的公共情境：${beat.dramaticObjective}
场上刚才已经发生的公开互动：
${priorPublicLines || '（你是本场第一个开口或行动的人）'}
请完全入戏，输出你的表演与私密日记 JSON。`;

      const res = await this.ctx.modelRouter.invoke({
        pluginId: `crew.actor-sandbox.${actorId}`,
        role: 'actor_sandbox',
        stablePrefixPrompt,
        dynamicUserPrompt,
        jsonMode: true,
        maxTokens: 700,
        signal,
        standInOutputHint: 320,
      });

      telemetrySteps.push(res.telemetry);

      let finalTurn = fallback.turn;
      let finalDiary = fallback.diary;

      if (!res.usedStandIn && res.text) {
        const parsed = parseJsonSafe(res.text);
        if (parsed && typeof parsed.spokenDialogue === 'string') {
          finalTurn = {
            actorId: privateView.actorId,
            actorName: privateView.actorName,
            publicAction:
              typeof parsed.publicAction === 'string' ? parsed.publicAction : fallback.turn.publicAction,
            spokenDialogue: parsed.spokenDialogue,
            subtext: typeof parsed.subtext === 'string' ? parsed.subtext : fallback.turn.subtext,
            hiddenThought:
              typeof parsed.hiddenThought === 'string' ? parsed.hiddenThought : fallback.turn.hiddenThought,
            isolationAudit: privateView.isolationAudit,
          };
          finalDiary = {
            actorId: privateView.actorId,
            actorName: privateView.actorName,
            role: privateView.role,
            title: typeof parsed.diaryTitle === 'string' ? parsed.diaryTitle : fallback.diary.title,
            mood: typeof parsed.diaryMood === 'string' ? parsed.diaryMood : fallback.diary.mood,
            entry: typeof parsed.diaryEntry === 'string' ? parsed.diaryEntry : fallback.diary.entry,
            secretReferenced: privateView.knownSecrets[0]?.title,
          };
        }
      }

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
}

export const actorSandboxPlugin = {
  name: 'crew-actor-sandbox',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new ActorSandboxService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-actor-sandbox',
      name: '演员信息隔离排练室插件',
      version: '1.0.0',
      category: 'crew',
      role: 'actor_sandbox',
      description: '基于物理代码级信息隔离视图分角色排演潜台词对戏，并产出“片场花絮 / 角色隐藏内心日记”。',
      status: 'active',
      cordisService: 'actorSandbox',
    });
    ctx.effect(() => dispose);
  },
};
