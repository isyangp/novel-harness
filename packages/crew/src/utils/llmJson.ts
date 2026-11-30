import type { CrewRole, StepTelemetry } from '@novel-harness/contracts';
import type { ModelRouterService } from '@novel-harness/kernel';

export class StructuredOutputError extends Error {
  readonly pluginId: string;
  readonly role: CrewRole;
  readonly attempts: number;
  readonly lastRawText: string;

  constructor(params: {
    pluginId: string;
    role: CrewRole;
    attempts: number;
    reason: string;
    lastRawText: string;
  }) {
    super(
      `[${params.pluginId}/${params.role}] 真实模型结构化输出校验失败（已重试 ${params.attempts} 次，禁止静默降级假模板）：${params.reason}`,
    );
    this.name = 'StructuredOutputError';
    this.pluginId = params.pluginId;
    this.role = params.role;
    this.attempts = params.attempts;
    this.lastRawText = params.lastRawText;
  }
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function isLengthTruncationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybeCat = (err as { category?: unknown }).category;
  if (typeof maybeCat === 'string' && maybeCat.toLowerCase() === 'truncated_length') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /finish_reason\s*=\s*(?:length|max_tokens)|truncated_length|输出长度上限/i.test(msg);
}

/**
 * Invokes the ModelRouter expecting structured JSON output.
 * - In `standin` mode (`usedStandIn === true`): returns `standInFallback` cleanly.
 * - In real API / `agent_bridge` mode (`usedStandIn === false`): strictly parses & validates JSON,
 *   runs up to `maxRepairRetries` targeted repair retries, and throws `StructuredOutputError`
 *   if validation still fails. NEVER silently masks real model failures with fake standin templates.
 * - Optional `lengthTruncationRetry` (for structured cold-path calls ONLY): performs at most ONE
 *   bounded retry with increased `retryMaxTokens` and an optional compact prompt when a thinking/reasoning
 *   model hits `finish_reason=length` (`truncated_length`) or returns mid-JSON truncated text.
 */
export async function invokeStructuredJson<T>(params: {
  router: ModelRouterService;
  pluginId: string;
  role: CrewRole;
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
  schemaHint: string;
  maxTokens?: number;
  temperature?: number;
  enablePrefixCache?: boolean;
  signal?: AbortSignal;
  standInOutputHint?: number;
  standInFallback: () => T;
  validate: (parsed: Record<string, unknown>) => { ok: true; value: T } | { ok: false; reason: string };
  maxRepairRetries?: number;
  lengthTruncationRetry?: {
    retryMaxTokens: number;
    buildCompactPrompt?: (originalPrompt: string) => string;
  };
}): Promise<{ data: T; usedStandIn: boolean; telemetrySteps: StepTelemetry[] }> {
  const maxRepairRetries = params.maxRepairRetries ?? 2;
  const telemetrySteps: StepTelemetry[] = [];
  let lastRawText = '';
  let lastReason = '未返回有效 JSON 对象';
  let currentMaxTokens = params.maxTokens;
  let currentBasePrompt = params.dynamicUserPrompt;
  let lengthRetryUsed = false;

  for (let attempt = 0; attempt <= maxRepairRetries; attempt++) {
    const promptForAttempt =
      attempt === 0
        ? currentBasePrompt
        : `${currentBasePrompt}

【结构化格式修复重试 · 第 ${attempt} 次】
你上一次的返回未能通过严格 JSON 校验，原因：${lastReason}
请严格只输出一个合法 JSON 对象（不要任何 Markdown 代码块围栏或额外说明），必须满足以下字段要求：
${params.schemaHint}`;

    let res;
    try {
      res = await params.router.invoke({
        pluginId:
          attempt === 0
            ? lengthRetryUsed
              ? `${params.pluginId}.length_retry`
              : params.pluginId
            : `${params.pluginId}.repair_${attempt}`,
        role: params.role,
        stablePrefixPrompt: params.stablePrefixPrompt,
        dynamicUserPrompt: promptForAttempt,
        jsonMode: true,
        maxTokens: currentMaxTokens,
        temperature: attempt === 0 ? params.temperature : Math.min(params.temperature ?? 0.3, 0.25),
        enablePrefixCache: params.enablePrefixCache,
        signal: params.signal,
        standInOutputHint: params.standInOutputHint,
      });
    } catch (err) {
      if (
        !params.signal?.aborted &&
        params.lengthTruncationRetry &&
        !lengthRetryUsed &&
        isLengthTruncationError(err)
      ) {
        lengthRetryUsed = true;
        currentMaxTokens = Math.max(
          currentMaxTokens ?? 0,
          params.lengthTruncationRetry.retryMaxTokens,
        );
        if (params.lengthTruncationRetry.buildCompactPrompt) {
          currentBasePrompt = params.lengthTruncationRetry.buildCompactPrompt(
            params.dynamicUserPrompt,
          );
        }
        // Single bounded truncation retry (replay the structured cold-path JSON call once with higher budget)
        attempt -= 1;
        continue;
      }
      throw err;
    }

    telemetrySteps.push(res.telemetry);

    if (res.usedStandIn) {
      return {
        data: params.standInFallback(),
        usedStandIn: true,
        telemetrySteps,
      };
    }

    lastRawText = res.text;
    const parsed = extractJsonObject(res.text);
    if (!parsed) {
      const looksTruncatedJson = res.text.trim().startsWith('{') && !res.text.trim().endsWith('}');
      if (looksTruncatedJson && params.lengthTruncationRetry && !lengthRetryUsed) {
        lengthRetryUsed = true;
        currentMaxTokens = Math.max(
          currentMaxTokens ?? 0,
          params.lengthTruncationRetry.retryMaxTokens,
        );
        if (params.lengthTruncationRetry.buildCompactPrompt) {
          currentBasePrompt = params.lengthTruncationRetry.buildCompactPrompt(
            params.dynamicUserPrompt,
          );
        }
        lastReason = '返回 JSON 疑似因输出长度截断未闭合，已提升输出预算并切换紧凑格式';
      } else {
        lastReason = '返回内容无法解析为合法 JSON 对象';
      }
      continue;
    }

    const check = params.validate(parsed);
    if (check.ok) {
      return {
        data: check.value,
        usedStandIn: false,
        telemetrySteps,
      };
    }

    lastReason = check.reason;
  }

  throw new StructuredOutputError({
    pluginId: params.pluginId,
    role: params.role,
    attempts: maxRepairRetries + 1 + (lengthRetryUsed ? 1 : 0),
    reason: lastReason,
    lastRawText: lastRawText.slice(0, 400),
  });
}

/**
 * Extracts clean title & natural prose body from non-JSON literary chapter output.
 * Supports `# 第X章 标题`, `第X章 标题`, or fallback chapter title.
 */
export function parseChapterMarkdown(
  rawText: string,
  chapterNumber: number,
  fallbackTitle: string,
): { title: string; content: string } {
  const cleaned = rawText
    .replace(/^```(?:markdown|md|txt|text)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  const lines = cleaned.split('\n');
  let title = fallbackTitle.startsWith(`第${chapterNumber}章`)
    ? fallbackTitle
    : `第${chapterNumber}章 ${fallbackTitle}`;
  let bodyStartIdx = 0;

  for (let i = 0; i < Math.min(lines.length, 4); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const candidate = headingMatch[1].trim();
      title = candidate.startsWith(`第${chapterNumber}章`)
        ? candidate
        : `第${chapterNumber}章 ${candidate.replace(/^第[\d一二三四五六七八九十百千]+章\s*/, '')}`;
      bodyStartIdx = i + 1;
      break;
    }
    if (/^第[\d一二三四五六七八九十百千]+章[\s：:·]+.{1,36}$/.test(trimmed)) {
      title = trimmed.replace(/[：:]/, ' ').trim();
      bodyStartIdx = i + 1;
      break;
    }
    break;
  }

  const content = lines
    .slice(bodyStartIdx)
    .join('\n')
    .replace(/^\s*\n+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { title, content };
}
