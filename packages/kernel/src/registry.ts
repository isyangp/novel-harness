import { Context, Service } from '@deepseek-ai/cordis';
import type { RegisteredPluginInfo } from '@novel-harness/contracts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    pluginRegistry: PluginRegistryService;
  }
}

export class PluginRegistryService extends Service {
  private readonly plugins = new Map<string, RegisteredPluginInfo>();

  constructor(ctx: Context) {
    super(ctx, 'pluginRegistry');
    this.seedExtensionSlots();
  }

  private seedExtensionSlots(): void {
    const slots: RegisteredPluginInfo[] = [
      {
        id: 'ext-literary-polish',
        name: '文学精修与推理核验插槽',
        version: 'slot-v3',
        category: 'extension',
        description: '默认休眠扩展位：未来拓展严肃文学、短篇精修或推理悬疑逻辑核验时按需挂载。',
        status: 'extension_slot',
      },
      {
        id: 'ext-illustrator',
        name: '章节插画 / 角色立绘插槽',
        version: 'slot-v1',
        category: 'extension',
        description: '预留扩展位：未来插入图像生成插件，可读取当前角色衣着、伤势与场景状态自动绘出高一致性插画。',
        status: 'extension_slot',
      },
      {
        id: 'ext-tts-narrator',
        name: '多角色有声剧配音插槽',
        version: 'slot-v1',
        category: 'extension',
        description: '预留扩展位：按演员沙箱台词与情绪标签分声线合成沉浸式广播剧。',
        status: 'extension_slot',
      },
      {
        id: 'ext-comic-storyboard',
        name: 'AI 漫剧分镜导出插槽',
        version: 'slot-v1',
        category: 'extension',
        description: '预留扩展位：将剧组导演节拍与演员动作直接导出为漫剧分镜脚本。',
        status: 'extension_slot',
      },
    ];
    for (const slot of slots) {
      this.plugins.set(slot.id, slot);
    }
  }

  register(info: RegisteredPluginInfo): () => void {
    this.plugins.set(info.id, info);
    return () => {
      this.plugins.delete(info.id);
    };
  }

  list(): RegisteredPluginInfo[] {
    const order = { kernel: 0, canon: 1, crew: 2, extension: 3 };
    return Array.from(this.plugins.values()).sort(
      (a, b) => order[a.category] - order[b.category] || a.id.localeCompare(b.id),
    );
  }

  get(id: string): RegisteredPluginInfo | undefined {
    return this.plugins.get(id);
  }
}
