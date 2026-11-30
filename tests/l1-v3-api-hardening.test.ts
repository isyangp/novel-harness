import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ProviderEndpointConfig,
  StoryProject,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import {
  invokeOpenAICompat,
  invokeOpenAICompatStream,
  NovelHarnessKernel,
  PrefixCacheTracker,
  ProviderRequestError,
  redactSecrets,
  resolveChatCompletionsUrl,
  type ModelInvocationRequest,
  type ProviderRuntimeOptions,
} from '@novel-harness/kernel';

interface MockHttpServer {
  url: string;
  requests: Array<{
    method: string;
    path: string;
    headers: http.IncomingHttpHeaders;
    body: Record<string, unknown>;
  }>;
  close: () => Promise<void>;
}

const activeServers: MockHttpServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close().catch(() => {});
  }
});

async function startMockServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedBody: Record<string, unknown>,
    attemptIndex: number,
    scheduleTimer: (fn: () => void, ms: number) => NodeJS.Timeout,
  ) => void | Promise<void>,
): Promise<MockHttpServer> {
  const requests: MockHttpServer['requests'] = [];
  const activeTimers = new Set<NodeJS.Timeout>();

  const clearTrackedTimer = (t: NodeJS.Timeout) => {
    clearTimeout(t);
    activeTimers.delete(t);
  };

  const server = http.createServer(async (req, res) => {
    const reqTimers = new Set<NodeJS.Timeout>();
    const scheduleTimer = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        reqTimers.delete(t);
        activeTimers.delete(t);
        fn();
      }, ms);
      reqTimers.add(t);
      activeTimers.add(t);
      return t;
    };

    req.on('close', () => {
      for (const t of reqTimers) {
        clearTrackedTimer(t);
      }
      reqTimers.clear();
    });

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    let parsedBody: Record<string, unknown> = {};
    if (raw) {
      try {
        parsedBody = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        parsedBody = {};
      }
    }

    const attemptIndex = requests.length;
    requests.push({
      method: req.method || 'GET',
      path: req.url || '/',
      headers: req.headers,
      body: parsedBody,
    });

    await handler(req, res, parsedBody, attemptIndex, scheduleTimer);
  });

  server.keepAliveTimeout = 50;

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  const handle: MockHttpServer = {
    url: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const t of activeTimers) {
          clearTimeout(t);
        }
        activeTimers.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
  activeServers.push(handle);
  return handle;
}

function makeProvider(baseUrl: string, apiKey = 'sk-mock-secret-123456'): ProviderEndpointConfig {
  return {
    id: 'openai_compat',
    name: 'Local Mock OpenAI Compat',
    type: 'openai_compat',
    baseUrl,
    apiKey,
    defaultModel: 'gpt-mock-chat',
    enabled: true,
  };
}

function makeReq(overrides: Partial<ModelInvocationRequest> = {}): ModelInvocationRequest {
  return {
    pluginId: 'test.hardening',
    role: 'prose_renderer',
    stablePrefixPrompt: '这是一段足够长且跨章稳定的测试前缀，用于验证前缀缓存追踪与参数构建。',
    dynamicUserPrompt: '请继续推进测试剧情。',
    temperature: 0.7,
    enablePrefixCache: true,
    maxTokens: 1024,
    ...overrides,
  };
}

const FAST_OPTS: ProviderRuntimeOptions = {
  requestTimeoutMs: 400,
  streamFirstTokenTimeoutMs: 350,
  streamIdleTimeoutMs: 200,
  maxTransientRetries: 2,
  baseBackoffMs: 15,
  maxBackoffMs: 60,
};

describe('L1 v3.0 API 加固测试（本地真实 HTTP/SSE 边界，零外网调用）', () => {
  it('1. 御三家（OpenAI / DeepSeek / Gemini）及代理兼容地址规范化与防重复拼接', () => {
    expect(resolveChatCompletionsUrl('https://api.openai.com', 'OpenAI')).toEqual({
      url: 'https://api.openai.com/v1/chat/completions',
      isLocal: false,
    });
    expect(resolveChatCompletionsUrl('https://api.openai.com/v1/', 'OpenAI')).toEqual({
      url: 'https://api.openai.com/v1/chat/completions',
      isLocal: false,
    });
    expect(
      resolveChatCompletionsUrl('https://api.openai.com/v1/chat/completions/', 'OpenAI'),
    ).toEqual({
      url: 'https://api.openai.com/v1/chat/completions',
      isLocal: false,
    });

    expect(resolveChatCompletionsUrl('https://api.deepseek.com', 'DeepSeek')).toEqual({
      url: 'https://api.deepseek.com/v1/chat/completions',
      isLocal: false,
    });
    expect(resolveChatCompletionsUrl('https://api.deepseek.com/beta', 'DeepSeek')).toEqual({
      url: 'https://api.deepseek.com/beta/chat/completions',
      isLocal: false,
    });

    expect(
      resolveChatCompletionsUrl('https://generativelanguage.googleapis.com', 'Gemini'),
    ).toEqual({
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      isLocal: false,
    });
    expect(
      resolveChatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta', 'Gemini'),
    ).toEqual({
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      isLocal: false,
    });
    expect(
      resolveChatCompletionsUrl(
        'https://generativelanguage.googleapis.com/v1beta/openai/',
        'Gemini',
      ),
    ).toEqual({
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      isLocal: false,
    });

    expect(resolveChatCompletionsUrl('http://127.0.0.1:11434/v1', 'Ollama')).toEqual({
      url: 'http://127.0.0.1:11434/v1/chat/completions',
      isLocal: true,
    });

    expect(() => resolveChatCompletionsUrl('ftp://example.com/v1', 'BadProto')).toThrow(
      ProviderRequestError,
    );
  });

  it('2. 模型参数自动适配、400/422 降级与 DeepSeek/OpenAI/Gemini 缓存字段解析', async () => {
    // 2a. 非流式 400 自动适配：max_completion_tokens -> omit temperature -> omit response_format
    const srv = await startMockServer((_req, res, body) => {
      if (body.max_tokens !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unsupported parameter: max_tokens, use max_completion_tokens' } }));
        return;
      }
      if (body.temperature !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unsupported value: temperature' } }));
        return;
      }
      if (body.response_format !== undefined) {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format json_object is not supported' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 18,
            prompt_tokens_details: { cached_tokens: 96 },
          },
        }),
      );
    });

    const tracker = new PrefixCacheTracker();
    const res = await invokeOpenAICompat(
      makeProvider(srv.url),
      'custom-reasoning-model',
      makeReq({ jsonMode: true, maxTokens: 512 }),
      tracker,
      FAST_OPTS,
    );

    expect(srv.requests).toHaveLength(4);
    expect(srv.requests[3]!.body.max_completion_tokens).toBe(512);
    expect(srv.requests[3]!.body.temperature).toBeUndefined();
    expect(srv.requests[3]!.body.response_format).toBeUndefined();
    expect(res.text).toBe('{"ok":true}');
    expect(res.telemetry.actualCacheHitTokens).toBe(96);
    expect(res.telemetry.prefixCacheHitEst).toBe(true);

    // 2b. gpt-5/o3 默认直接走 max_completion_tokens & o3 默认省略 temperature，流式降级 stream_options
    const streamSrv = await startMockServer((_req, res, body) => {
      if (body.stream_options !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown field: stream_options' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        [
          'data: {"choices":[{"delta":{"content":"落墨"}}]}',
          'data: {"choices":[{"delta":{"content":"成章"},"finish_reason":"stop"}],"usage":{"prompt_tokens":200,"completion_tokens":40,"prompt_cache_hit_tokens":150}}',
          'data: [DONE]',
          '',
        ].join('\n'),
      );
    });

    const streamRes = await invokeOpenAICompatStream(
      makeProvider(streamSrv.url),
      'o3-mini',
      makeReq({ maxTokens: 1024 }),
      tracker,
      undefined,
      FAST_OPTS,
    );

    expect(streamSrv.requests).toHaveLength(2);
    expect(streamSrv.requests[0]!.body.max_completion_tokens).toBe(6000);
    expect(streamSrv.requests[0]!.body.temperature).toBeUndefined();
    expect(streamSrv.requests[1]!.body.stream_options).toBeUndefined();
    expect(streamRes.text).toBe('落墨成章');
    expect(streamRes.telemetry.actualCacheHitTokens).toBe(150);
  });

  it('3. SSE 分片跨块 / 无换行尾部 flush / Gemini STOP / 流内报错 / 提前截断 / length / safety 拦截', async () => {
    // 3a. 跨 chunk UTF-8 分片 + 最后一帧无换行结尾 + Gemini STOP 无 [DONE]
    const chunkedSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const part1 = Buffer.from('data: {"choices":[{"delta":{"content":"山雨"}}]}\r\n\r\n', 'utf8');
      const utf8Split = Buffer.from('data: {"choices":[{"delta":{"content":"欲来"}}]}\n', 'utf8');
      const mid = Math.floor(utf8Split.length / 2);
      res.write(part1);
      res.write(utf8Split.subarray(0, mid));
      setTimeout(() => {
        res.write(utf8Split.subarray(mid));
        // 结尾故意不带 \n 且不发 [DONE]，仅发 finish_reason: STOP 与 usage
        res.end(
          'data: {"choices":[{"delta":{"content":"风满楼"},"finish_reason":"STOP"}],"usage":{"prompt_tokens":80,"completion_tokens":20,"cached_tokens":64}}',
        );
      }, 15);
    });

    const tokens: string[] = [];
    const tracker = new PrefixCacheTracker();
    const okRes = await invokeOpenAICompatStream(
      makeProvider(chunkedSrv.url),
      'gemini-2.5-pro',
      makeReq(),
      tracker,
      { onToken: (c) => tokens.push(c) },
      FAST_OPTS,
    );
    expect(tokens.join('')).toBe('山雨欲来风满楼');
    expect(okRes.text).toBe('山雨欲来风满楼');
    expect(okRes.telemetry.actualCacheHitTokens).toBe(64);

    // 3b. SSE 流内带 JSON error
    const sseErrSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('event: error\ndata: {"error":{"message":"upstream gateway error","code":"overloaded"}}\n\n');
    });
    await expect(
      invokeOpenAICompatStream(makeProvider(sseErrSrv.url), 'deepseek-chat', makeReq(), tracker, undefined, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'upstream_error' });

    // 3c. 首包前无 [DONE] 且无 finish_reason 直接 EOF -> stream_truncated；若非首包前应报且有重试控制
    const truncSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"半截话"}}]}\n');
    });
    await expect(
      invokeOpenAICompatStream(makeProvider(truncSrv.url), 'deepseek-chat', makeReq(), tracker, undefined, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'stream_truncated' });
    // 首包已发出，绝不能重放重试！
    expect(truncSrv.requests).toHaveLength(1);

    // 3d. finish_reason = length / MAX_TOKENS -> truncated_length
    const lenSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"截断"},"finish_reason":"MAX_TOKENS"}]}\ndata: [DONE]\n');
    });
    await expect(
      invokeOpenAICompatStream(makeProvider(lenSrv.url), 'gemini-2.5-pro', makeReq(), tracker, undefined, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'truncated_length' });

    // 3e. finish_reason = content_filter / SAFETY -> content_filter
    const safeSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{},"finish_reason":"SAFETY"}]}\n');
    });
    await expect(
      invokeOpenAICompatStream(makeProvider(safeSrv.url), 'gemini-2.5-pro', makeReq(), tracker, undefined, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'content_filter' });
  });

  it('4. 超时与 AbortSignal 取消（请求中取消 + 退避睡眠中取消）', async () => {
    const tracker = new PrefixCacheTracker();

    // 4a. 非流式请求超时
    const slowSrv = await startMockServer((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end('{"choices":[{"message":{"content":"too late"}}]}');
        }
      }, 300);
    });
    await expect(
      invokeOpenAICompat(
        makeProvider(slowSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        { ...FAST_OPTS, requestTimeoutMs: 60, maxTransientRetries: 0 },
      ),
    ).rejects.toMatchObject({ category: 'timeout' });

    // 4b. 流式首包超时
    const slowStreamSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': keepalive\n\n');
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 400);
    });
    await expect(
      invokeOpenAICompatStream(
        makeProvider(slowStreamSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        undefined,
        { ...FAST_OPTS, streamFirstTokenTimeoutMs: 60, maxTransientRetries: 0 },
      ),
    ).rejects.toMatchObject({ category: 'timeout' });

    // 4c. 退避睡眠期间 AbortSignal 取消 -> 立即终止，不发第 2 次请求
    const backoffAbortCtrl = new AbortController();
    const rateLimitSrv = await startMockServer((_req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limited' } }));
      setTimeout(() => backoffAbortCtrl.abort(), 20);
    });

    await expect(
      invokeOpenAICompat(
        makeProvider(rateLimitSrv.url),
        'deepseek-chat',
        makeReq({ signal: backoffAbortCtrl.signal }),
        tracker,
        { ...FAST_OPTS, baseBackoffMs: 400, maxBackoffMs: 500, maxTransientRetries: 2 },
      ),
    ).rejects.toMatchObject({ category: 'aborted' });
    expect(rateLimitSrv.requests).toHaveLength(1);
  });

  it('5. 有限退避重试：429/503 有限重试后成功，超限停止，401 绝不重试', async () => {
    const tracker = new PrefixCacheTracker();

    // 5a. 前两次返回 429 (Retry-After) 与 503，第 3 次成功
    const transientSrv = await startMockServer((_req, res, _body, idx) => {
      if (idx === 0) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0.02' });
        res.end(JSON.stringify({ error: { message: 'too many requests' } }));
        return;
      }
      if (idx === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'service unavailable' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '重试成功' } }] }));
    });

    const ok = await invokeOpenAICompat(
      makeProvider(transientSrv.url),
      'deepseek-chat',
      makeReq(),
      tracker,
      FAST_OPTS,
    );
    expect(ok.text).toBe('重试成功');
    expect(transientSrv.requests).toHaveLength(3);

    // 5b. 持续 503，到达 maxTransientRetries=2（共 3 次请求）后停止
    const always503 = await startMockServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'down' } }));
    });
    await expect(
      invokeOpenAICompat(makeProvider(always503.url), 'deepseek-chat', makeReq(), tracker, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'server', status: 503 });
    expect(always503.requests).toHaveLength(3);

    // 5c. 401 鉴权错误仅发 1 次，绝不重试
    const authFailSrv = await startMockServer((_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid key' } }));
    });
    await expect(
      invokeOpenAICompat(makeProvider(authFailSrv.url), 'deepseek-chat', makeReq(), tracker, FAST_OPTS),
    ).rejects.toMatchObject({ category: 'auth', status: 401 });
    expect(authFailSrv.requests).toHaveLength(1);
  });

  it('6. 流开头后绝不重放：首 token 发出后遇断流/报错/超时均仅请求 1 次且不重复推送首包', async () => {
    const tracker = new PrefixCacheTracker();

    // 6a. 首 token 后 SSE 报 error
    const midErrSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n');
      setTimeout(() => {
        res.end('data: {"error":{"message":"mid-stream failure"}}\n\n');
      }, 10);
    });

    const tokensA: string[] = [];
    await expect(
      invokeOpenAICompatStream(
        makeProvider(midErrSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        { onToken: (c) => tokensA.push(c) },
        FAST_OPTS,
      ),
    ).rejects.toMatchObject({ category: 'upstream_error' });
    expect(midErrSrv.requests).toHaveLength(1);
    expect(tokensA).toEqual(['第一段']);

    // 6b. 首 token 后中途空闲超时
    const midIdleSrv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"首句"}}]}\n\n');
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 250);
    });

    const tokensB: string[] = [];
    await expect(
      invokeOpenAICompatStream(
        makeProvider(midIdleSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        { onToken: (c) => tokensB.push(c) },
        { ...FAST_OPTS, streamFirstTokenTimeoutMs: 300, streamIdleTimeoutMs: 60 },
      ),
    ).rejects.toMatchObject({ category: 'timeout' });
    expect(midIdleSrv.requests).toHaveLength(1);
    expect(tokensB).toEqual(['首句']);
  });

  it('7. 禁止静默代写：缺失/禁用 provider 或真实接口 500 均明确抛错，绝不静默落回 standin 假正文', async () => {
    const err500Srv = await startMockServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'internal failure' } }));
    });

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.setProviderRuntimeOptions({ ...FAST_OPTS, maxTransientRetries: 0 });

    try {
      // 7a. 切换到本地 mock（配置故意返回 500），经 DirectStreamWriterService 走真实写作链
      kernel.router.updateConfig({
        providers: [
          {
            id: 'openai_compat',
            name: 'Mock500',
            type: 'openai_compat',
            baseUrl: err500Srv.url,
            apiKey: 'sk-test-no-silent-fallback',
            defaultModel: 'mock-model',
            enabled: true,
          },
        ],
      });
      kernel.router.applyGlobalProvider('openai_compat', 'mock-model');

      const dummyProject: StoryProject = {
        id: 'proj_no_fallback',
        title: '测试书名',
        logline: '测试简介',
        harnessVersion: 3,
        customization: {
          worldStage: '东方玄幻',
          relationshipTension: '',
          sweetAngstRatio: '',
          mode: 'original_remix',
          presetId: 'xuanhuan_passion',
          tweaks: [],
        },
        activeBranchId: 'br_1',
        activePresetId: 'xuanhuan_passion',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const dummyWs: StoryWorkspaceSnapshot = {
        version: 3,
        soulMd: '东方玄幻长篇，不走替身。',
        codex: [],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      };

      await expect(
        kernel.ctx.directStreamWriter.writeChapterStream({
          project: dummyProject,
          workspace: dummyWs,
          nextChapterNumber: 1,
          recentProseTail: '',
        }),
      ).rejects.toThrow(/HTTP 500|上游服务瞬时异常/);

      // 7b. 角色路由指向不存在的 providerId 时，getRouteForRole 禁止静默落回 standin
      const brokenRoutes = kernel.router.getConfig().roleRoutes;
      brokenRoutes.prose_renderer = {
        ...brokenRoutes.prose_renderer,
        providerId: 'non_existent_provider',
      };
      kernel.router.updateConfig({ roleRoutes: brokenRoutes });
      expect(() => kernel.router.getRouteForRole('prose_renderer')).toThrow(
        /禁止静默降级为替身模板/,
      );

      // 7c. 角色路由指向已禁用的 provider 时，同样禁止静默落回 standin
      kernel.router.updateConfig({
        providers: [
          {
            id: 'openai_compat',
            name: 'DisabledProvider',
            type: 'openai_compat',
            baseUrl: err500Srv.url,
            apiKey: 'sk-test-disabled',
            defaultModel: 'mock-model',
            enabled: false,
          },
        ],
        roleRoutes: {
          ...brokenRoutes,
          prose_renderer: {
            ...brokenRoutes.prose_renderer,
            providerId: 'openai_compat',
          },
        },
      });
      expect(() => kernel.router.getRouteForRole('prose_renderer')).toThrow(/已被禁用.*禁止静默降级/);
    } finally {
      await kernel.stop();
    }
  });

  it('8. 错误提示、测试连接与配置脱敏绝不泄露任何 API 凭据', async () => {
    const longSecret = 'sk-proj-UltraSecretTestKey99887766';
    const shortSecret = 's12345';
    const geminiKey = 'AIzaSyFakeTestCredential987654321';

    expect(
      redactSecrets(
        `Authorization: Bearer ${longSecret}; url=https://example.com?key=${geminiKey}; raw=${shortSecret}`,
        [longSecret, shortSecret, geminiKey],
      ),
    ).not.toMatch(new RegExp(`${longSecret}|${shortSecret}|${geminiKey}`));

    const echoSecretSrv = await startMockServer((_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: `Invalid key Bearer ${longSecret} and ?key=${geminiKey} and ${shortSecret}`,
          },
        }),
      );
    });

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.setProviderRuntimeOptions({ ...FAST_OPTS, maxTransientRetries: 0 });

    try {
      kernel.router.updateConfig({
        providers: [
          {
            id: 'openai_compat',
            name: 'EchoSecretMock',
            type: 'openai_compat',
            baseUrl: `${echoSecretSrv.url}?key=${geminiKey}`,
            apiKey: longSecret,
            defaultModel: 'mock-model',
            enabled: true,
          },
          {
            id: 'deepseek',
            name: 'ShortSecretMock',
            type: 'openai_compat',
            baseUrl: echoSecretSrv.url,
            apiKey: shortSecret,
            defaultModel: 'deepseek-chat',
            enabled: true,
          },
        ],
      });

      const sanitized = kernel.router.getSanitizedConfig();
      const sanitizedJson = JSON.stringify(sanitized);
      expect(sanitizedJson).not.toContain(longSecret);
      expect(sanitizedJson).not.toContain(shortSecret);
      expect(sanitized.providers.find((p) => p.id === 'deepseek')?.apiKey).toBe('••••••••');

      const probeLong = await kernel.router.testProviderConnection('openai_compat');
      expect(probeLong.ok).toBe(false);
      expect(probeLong.message).not.toContain(longSecret);
      expect(probeLong.message).not.toContain(geminiKey);
      expect(probeLong.message).toContain('[REDACTED]');

      const probeShort = await kernel.router.testProviderConnection('deepseek');
      expect(probeShort.ok).toBe(false);
      expect(probeShort.message).not.toContain(shortSecret);
      expect(probeShort.message).toContain('[REDACTED]');
    } finally {
      await kernel.stop();
    }
  });

  it('9. 防挂起专项：SSE 报 error 后保持长连接不关闭、TCP 骤断与 HTML 非 JSON 网关错均快速失败且绝不重放', async () => {
    const tracker = new PrefixCacheTracker();

    // 9a. SSE 响应中途发 data: {"error": ...} 但服务端故意不调用 res.end() 保持长连接 -> 必须在远小于超时时间内断开并返回
    const hangingSseErrSrv = await startMockServer((_req, res, _body, _idx, scheduleTimer) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"起头"}}]}\n\n');
      scheduleTimer(() => {
        if (!res.writableEnded) {
          res.write('data: {"error":{"message":"stream aborted mid-flight"}}\n\n');
        }
      }, 15);
      // 故意延迟极长时间才关闭连接，验证客户端不会被 await reader.cancel() 挂住
      scheduleTimer(() => {
        if (!res.writableEnded) res.end();
      }, 10_000);
    });

    const t0 = Date.now();
    await expect(
      invokeOpenAICompatStream(
        makeProvider(hangingSseErrSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        undefined,
        { ...FAST_OPTS, streamFirstTokenTimeoutMs: 5000, streamIdleTimeoutMs: 5000 },
      ),
    ).rejects.toMatchObject({ category: 'upstream_error' });
    expect(Date.now() - t0).toBeLessThan(600);
    expect(hangingSseErrSrv.requests).toHaveLength(1);

    // 9b. TCP 套接字骤断：首包前骤断触发重试并在第 2 次成功；首包后骤断绝不重放且快速 reject
    const preTokenDropSrv = await startMockServer((req, res, _body, idx) => {
      if (idx === 0) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"恢复成功"},"finish_reason":"stop"}]}\ndata: [DONE]\n');
    });
    const recovered = await invokeOpenAICompatStream(
      makeProvider(preTokenDropSrv.url),
      'deepseek-chat',
      makeReq(),
      tracker,
      undefined,
      FAST_OPTS,
    );
    expect(recovered.text).toBe('恢复成功');
    expect(preTokenDropSrv.requests).toHaveLength(2);

    const postTokenDropSrv = await startMockServer((req, res, _body, _idx, scheduleTimer) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"已出首字"}}]}\n\n');
      scheduleTimer(() => {
        req.socket.destroy();
      }, 15);
    });
    const postTokens: string[] = [];
    await expect(
      invokeOpenAICompatStream(
        makeProvider(postTokenDropSrv.url),
        'deepseek-chat',
        makeReq(),
        tracker,
        { onToken: (c) => postTokens.push(c) },
        FAST_OPTS,
      ),
    ).rejects.toThrow();
    expect(postTokens).toEqual(['已出首字']);
    expect(postTokenDropSrv.requests).toHaveLength(1);

    // 9c. HTTP 200 返回 HTML 网关错误页（非 JSON）-> 报 upstream_error 且不挂起/不重试
    const html200Srv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>502 Bad Gateway sk-proj-HtmlLeakTest123456</body></html>');
    });
    await expect(
      invokeOpenAICompat(
        makeProvider(html200Srv.url, 'sk-proj-HtmlLeakTest123456'),
        'deepseek-chat',
        makeReq(),
        tracker,
        FAST_OPTS,
      ),
    ).rejects.toMatchObject({ category: 'upstream_error' });
    expect(html200Srv.requests).toHaveLength(1);
  });
});
