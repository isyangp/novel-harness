import { Context } from '@deepseek-ai/cordis';
import { CanonStore } from '@novel-harness/canon';
import { getActiveRecentProseMode } from './config.js';
import { LookAheadQueueService } from './lookahead.js';
import { PluginRegistryService } from './registry.js';
import { ModelRouterService } from './router.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    canon: CanonStore;
  }
}

export interface KernelBootOptions {
  dbPath: string;
}

/**
 * Novel Harness Kernel built directly on DeepSeek Harness's `@deepseek-ai/cordis`
 * "everything-is-a-plugin" microkernel.
 */
export class NovelHarnessKernel {
  public readonly ctx: Context;
  public readonly canon: CanonStore;
  public readonly registry: PluginRegistryService;
  public readonly router: ModelRouterService;
  public readonly lookAhead: LookAheadQueueService;

  constructor(options: KernelBootOptions) {
    this.ctx = new Context();
    this.canon = new CanonStore(options.dbPath);
    this.ctx.reflect.provide('canon', this.canon);

    // Mount core Cordis services
    this.registry = new PluginRegistryService(this.ctx);
    this.router = new ModelRouterService(this.ctx, this.canon);
    this.lookAhead = new LookAheadQueueService(this.ctx, this.canon);
    this.lookAhead.setFingerprintResolver(() =>
      this.router.getLookAheadGenerationFingerprint({ recentProseMode: getActiveRecentProseMode() }),
    );

    this.registry.register({
      id: 'kernel-cordis-core',
      name: 'DeepSeek Harness Cordis 微内核',
      version: '4.1.0',
      category: 'kernel',
      description: '基于 @deepseek-ai/cordis 的插件生命周期容器、依赖注入与可逆副作用运行时。',
      status: 'active',
      cordisService: 'ctx',
    });
    this.registry.register({
      id: 'kernel-model-router',
      name: '多模型分级热路由器 & Prefix-Cache',
      version: '1.0.0',
      category: 'kernel',
      description: '按岗位热插拔模型后端（走位替身 / OpenAI 兼容 / 本机订阅引擎 Antigravity · Codex · dsh），优化前缀缓存。',
      status: 'active',
      cordisService: 'modelRouter',
    });
    this.registry.register({
      id: 'kernel-lookahead',
      name: '无感预拍缓冲队列',
      version: '1.0.0',
      category: 'kernel',
      description: '静默预拍第 N+1 章并受版本号守卫，改戏指令下达即自动作废旧预拍。',
      status: 'active',
      cordisService: 'lookAhead',
    });
    this.registry.register({
      id: 'canon-state-engine',
      name: '确定性世界状态机 & 平行宇宙分叉引擎',
      version: '1.0.0',
      category: 'canon',
      description: 'SQLite 事件溯源账本、物理代码级角色信息隔离视图、Git 式 DAG 平行宇宙倒带分叉。',
      status: 'active',
      cordisService: 'canon',
    });
  }

  async start(): Promise<void> {
    // Cordis v4 Context is immediately active upon construction; plugins mount via ctx.plugin()
  }

  async stop(): Promise<void> {
    this.lookAhead.disposeAll();
    await this.ctx.fiber.dispose();
    this.canon.close();
  }
}
