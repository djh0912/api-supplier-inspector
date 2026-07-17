import { NextRequest, NextResponse } from "next/server";

export const runtime = "edge";

type Pricing = {
  input: number;
  output: number;
  cacheRead?: number;
  currency?: string;
};

type TestInput = {
  baseUrl?: unknown;
  apiKey?: unknown;
  model?: unknown;
  requestCount?: unknown;
  concurrency?: unknown;
  maxTokens?: unknown;
  pricing?: Partial<Pricing>;
};

type ApiResult = {
  ok: boolean;
  status: number;
  durationMs: number;
  firstByteMs?: number;
  eventCount?: number;
  returnedModel?: string;
  content?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  toolCalls?: unknown[];
  rawPreview?: string;
  errorType?: string;
  errorCode?: string;
  errorMessage?: string;
};

type Check = {
  id: string;
  name: string;
  passed: boolean;
  level: "pass" | "warn" | "fail";
  status: number | string;
  latencyMs: number;
  detail: string;
  input?: string;
  output?: string;
};

const safeBaseUrl = (value: string) => value.trim().replace(/\/+$/, "");

function isPrivateHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe8") ||
    host.startsWith("fe9") ||
    host.startsWith("fea") ||
    host.startsWith("feb")
  ) return true;

  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return (
    parts[0] === 0 ||
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function validateTarget(baseUrl: string) {
  const parsed = new URL(baseUrl);
  const allowHttp = process.env.ALLOW_HTTP_TARGETS === "true";
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new Error("仅允许 HTTPS 接口；如确需 HTTP，请由部署者设置 ALLOW_HTTP_TARGETS=true");
  }
  if (isPrivateHostname(parsed.hostname) && process.env.ALLOW_PRIVATE_TARGETS !== "true") {
    throw new Error("默认禁止访问本机或内网地址；如确有需要，请由部署者显式开启");
  }
  const allowedHosts = (process.env.ALLOWED_API_HOSTS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (allowedHosts.length && !allowedHosts.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
    throw new Error("该接口域名不在部署者配置的允许列表中");
  }
}

function percentile(values: number[], p: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function parsePayload(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const part = item as Record<string, unknown>;
          return normalizeContent(part.text ?? part.content ?? part.output_text ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    const item = value as Record<string, unknown>;
    return normalizeContent(item.text ?? item.content ?? item.output_text ?? JSON.stringify(value));
  }
  return value == null ? "" : String(value);
}

function errorFields(payload: unknown, fallback: string) {
  const source = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const error = source.error && typeof source.error === "object"
    ? source.error as Record<string, unknown>
    : source;
  return {
    errorType: String(error.type ?? ""),
    errorCode: String(error.code ?? ""),
    errorMessage: String(error.message ?? fallback ?? "Unknown API error").slice(0, 800),
  };
}

async function timedFetch(
  url: string,
  apiKey: string,
  init: RequestInit,
  stream = false,
): Promise<ApiResult> {
  const started = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: stream ? "text/event-stream" : "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "UpstreamLens/1.0",
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
    });

    if (stream && response.ok && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      let firstByteMs = 0;
      while (text.length < 2_000_000) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!firstByteMs) firstByteMs = Math.round(performance.now() - started);
        text += decoder.decode(value, { stream: true });
      }
      const durationMs = Math.round(performance.now() - started);
      const eventCount = text
        .split(/\r?\n/)
        .filter((line) => line.trimStart().startsWith("data:"))
        .length;
      let returnedModel: string | undefined;
      let usage: ApiResult["usage"];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trimStart().startsWith("data:")) continue;
        const raw = line.slice(line.indexOf("data:") + 5).trim();
        if (!raw || raw === "[DONE]") continue;
        const event = parsePayload(raw);
        if (event?.model) returnedModel = String(event.model);
        if (event?.usage) usage = event.usage;
      }
      return {
        ok: eventCount > 0,
        status: response.status,
        durationMs,
        firstByteMs,
        eventCount,
        returnedModel,
        usage,
        content: text.slice(0, 1000),
        rawPreview: text.slice(0, 6000),
      };
    }

    const text = await response.text();
    const durationMs = Math.round(performance.now() - started);
    const payload = parsePayload(text);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        durationMs,
        rawPreview: text.slice(0, 6000),
        ...errorFields(payload, text),
      };
    }
    const message = payload?.choices?.[0]?.message;
    return {
      ok: true,
      status: response.status,
      durationMs,
      returnedModel: payload?.model ? String(payload.model) : undefined,
      content: normalizeContent(message?.content),
      usage: payload?.usage,
      toolCalls: message?.tool_calls,
      rawPreview: text.slice(0, 6000),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      durationMs: Math.round(performance.now() - started),
      errorType: error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network_error",
      errorCode: "",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function chatBody(model: string, prompt: string, maxTokens: number, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    model,
    messages: [{ role: "user", content: prompt }],
    temperature: 0,
    max_tokens: maxTokens,
    ...extra,
  });
}

function runChat(
  baseUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number,
  extra: Record<string, unknown> = {},
) {
  return timedFetch(`${baseUrl}/chat/completions`, apiKey, {
    method: "POST",
    body: chatBody(model, prompt, maxTokens, extra),
  });
}

function errorClass(result: ApiResult) {
  const joined = `${result.errorType} ${result.errorCode} ${result.errorMessage}`.toLowerCase();
  if (joined.includes("insufficient_quota")) return "额度不足";
  if (joined.includes("rate_limit") || result.status === 429) return "频率/并发限制";
  if (result.status === 401) return "Token无效";
  if (result.status === 403) return "权限不足";
  if (result.status >= 500) return "上游服务错误";
  if (result.status === 0) return "网络或超时";
  return "请求失败";
}

function usageFrom(results: ApiResult[]) {
  return results.reduce(
    (sum, item) => {
      const prompt = Number(item.usage?.prompt_tokens ?? 0);
      const output = Number(item.usage?.completion_tokens ?? 0);
      const cached = Number(item.usage?.prompt_tokens_details?.cached_tokens ?? 0);
      sum.prompt += prompt;
      sum.output += output;
      sum.cached += cached;
      return sum;
    },
    { prompt: 0, output: 0, cached: 0 },
  );
}

async function discoverModels(baseUrl: string, apiKey: string) {
  const result = await timedFetch(`${baseUrl}/models`, apiKey, { method: "GET" });
  if (!result.ok) return { result, models: [] as string[] };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: controller.signal,
    });
    const payload = await response.json();
    const models = Array.isArray(payload?.data)
      ? payload.data.map((item: unknown) => {
          const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
          return String(record.id ?? "");
        }).filter(Boolean)
      : [];
    return { result, models };
  } catch {
    return { result, models: [] as string[] };
  } finally {
    clearTimeout(timeout);
  }
}

async function testModel(input: TestInput) {
  const baseUrl = safeBaseUrl(String(input.baseUrl ?? ""));
  const apiKey = String(input.apiKey ?? "");
  const model = String(input.model ?? "");
  const requestCount = Math.min(300, Math.max(1, Number(input.requestCount ?? 20)));
  const concurrency = Math.min(50, Math.max(1, Number(input.concurrency ?? 5)));
  const maxTokens = Math.min(512, Math.max(4, Number(input.maxTokens ?? 32)));
  const pricing: Pricing = {
    input: Math.max(0, Number(input.pricing?.input ?? 0)),
    output: Math.max(0, Number(input.pricing?.output ?? 0)),
    cacheRead: Math.max(0, Number(input.pricing?.cacheRead ?? input.pricing?.input ?? 0)),
    currency: String(input.pricing?.currency ?? "CNY"),
  };
  const runId = crypto.randomUUID();
  const checks: Check[] = [];
  const billable: ApiResult[] = [];
  const allResults: ApiResult[] = [];

  const basicPrompt = `检测编号 ${runId}。只回复 TEST_OK`;
  const basic = await runChat(baseUrl, apiKey, model, basicPrompt, maxTokens);
  billable.push(basic);
  allResults.push(basic);
  const exactReply = Boolean(basic.content?.includes("TEST_OK"));
  const basicPassed = basic.ok;
  checks.push({
    id: "basic",
    name: "基础调用",
    passed: Boolean(basicPassed),
    level: basicPassed ? "pass" : "fail",
    status: basic.status,
    latencyMs: basic.durationMs,
    detail: basicPassed
      ? `调用成功，返回模型：${basic.returnedModel || "未提供"}${exactReply ? "，固定回复符合预期" : "；回复未严格匹配TEST_OK，但不影响连通性判定"}`
      : `${errorClass(basic)}：${basic.errorCode || basic.errorMessage || "上游未返回成功响应"}`,
    input: basicPrompt,
    output: basic.rawPreview || basic.content || basic.errorMessage || "上游未返回正文",
  });

  const streamPrompt = "从1数到10，用逗号分隔。";
  const stream = await timedFetch(
    `${baseUrl}/chat/completions`,
    apiKey,
    {
      method: "POST",
      body: chatBody(model, streamPrompt, 64, { stream: true }),
    },
    true,
  );
  billable.push(stream);
  allResults.push(stream);
  checks.push({
    id: "stream",
    name: "流式响应",
    passed: stream.ok,
    level: stream.ok ? "pass" : "warn",
    status: stream.status,
    latencyMs: stream.durationMs,
    detail: stream.ok
      ? `首字 ${stream.firstByteMs} ms，SSE事件 ${stream.eventCount}`
      : `${errorClass(stream)}：${stream.errorMessage || "未检测到SSE事件"}`,
    input: streamPrompt,
    output: stream.rawPreview || stream.content || stream.errorMessage || "上游未返回流式内容",
  });

  const jsonPrompt = '只返回JSON：{"status":"ok","score":100}';
  const jsonResult = await runChat(baseUrl, apiKey, model, jsonPrompt, 64, {
    response_format: { type: "json_object" },
  });
  billable.push(jsonResult);
  allResults.push(jsonResult);
  let validJson = false;
  try {
    JSON.parse(jsonResult.content || "");
    validJson = true;
  } catch {}
  checks.push({
    id: "json",
    name: "JSON结构化输出",
    passed: jsonResult.ok && validJson,
    level: jsonResult.ok && validJson ? "pass" : "warn",
    status: jsonResult.status,
    latencyMs: jsonResult.durationMs,
    detail: jsonResult.ok && validJson ? "返回了可解析JSON" : jsonResult.errorMessage || "未返回有效JSON",
    input: jsonPrompt,
    output: jsonResult.rawPreview || jsonResult.content || jsonResult.errorMessage || "上游未返回正文",
  });

  const toolPrompt = "请查询北京当前天气，必须调用工具。";
  const toolResult = await runChat(baseUrl, apiKey, model, toolPrompt, 64, {
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "查询城市天气",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ],
    tool_choice: "required",
  });
  billable.push(toolResult);
  allResults.push(toolResult);
  const toolPassed = toolResult.ok && Array.isArray(toolResult.toolCalls) && toolResult.toolCalls.length > 0;
  checks.push({
    id: "tools",
    name: "工具调用",
    passed: Boolean(toolPassed),
    level: toolPassed ? "pass" : "warn",
    status: toolResult.status,
    latencyMs: toolResult.durationMs,
    detail: toolPassed ? `返回 ${toolResult.toolCalls?.length} 个工具调用` : toolResult.errorMessage || "没有返回tool_calls",
    input: toolPrompt,
    output: toolResult.rawPreview || JSON.stringify(toolResult.toolCalls ?? [], null, 2) || toolResult.errorMessage || "上游未返回工具调用",
  });

  const invalidPrompt = "该请求应失败";
  const invalidModel = `invalid-model-${runId}`;
  const invalid = await runChat(baseUrl, apiKey, invalidModel, invalidPrompt, 8);
  allResults.push(invalid);
  const invalidPassed = !invalid.ok && invalid.status >= 400 && invalid.status < 500;
  checks.push({
    id: "invalid",
    name: "错误码规范",
    passed: invalidPassed,
    level: invalidPassed ? "pass" : "warn",
    status: invalid.status,
    latencyMs: invalid.durationMs,
    detail: invalidPassed ? "无效模型被正确拒绝" : "无效模型未返回规范的4xx错误",
    input: `模型：${invalidModel}\n内容：${invalidPrompt}`,
    output: invalid.rawPreview || invalid.errorMessage || "上游未返回错误正文",
  });

  const loadResults: ApiResult[] = new Array(requestCount);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, requestCount) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= requestCount) return;
      loadResults[index] = await runChat(
        baseUrl,
        apiKey,
        model,
        `并发检测 ${runId} #${index + 1}，只回复OK`,
        Math.min(maxTokens, 16),
      );
    }
  });
  await Promise.all(workers);
  billable.push(...loadResults);
  allResults.push(...loadResults);

  const successes = loadResults.filter((item) => item.ok);
  const failures = loadResults.filter((item) => !item.ok);
  const successRate = Number(((successes.length / requestCount) * 100).toFixed(2));
  const latencies = successes.map((item) => item.durationMs);
  const insufficientQuota = failures.filter((item) =>
    `${item.errorType} ${item.errorCode} ${item.errorMessage}`.toLowerCase().includes("insufficient_quota"),
  ).length;
  const rateLimited = failures.filter((item) => item.status === 429 && !`${item.errorCode}`.includes("insufficient_quota")).length;
  const serverErrors = failures.filter((item) => item.status >= 500).length;
  const loadPassed = successRate >= 99 && insufficientQuota === 0;
  checks.push({
    id: "load",
    name: "并发与额度",
    passed: loadPassed,
    level: insufficientQuota > 0 ? "fail" : loadPassed ? "pass" : "warn",
    status: failures.length ? `${failures.length}次失败` : 200,
    latencyMs: percentile(latencies, 95),
    detail: `成功率 ${successRate}% · 额度不足 ${insufficientQuota} · 普通限流 ${rateLimited} · 5xx ${serverErrors}`,
    input: `共 ${requestCount} 次请求，并发 ${concurrency}，每次要求只回复 OK`,
    output: JSON.stringify(
      loadResults.slice(0, 5).map((item, index) => ({
        sample: index + 1,
        status: item.status,
        latencyMs: item.durationMs,
        returnedModel: item.returnedModel,
        content: item.content,
        errorType: item.errorType,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
      })),
      null,
      2,
    ),
  });

  const returnedModels = Array.from(
    new Set(allResults.map((item) => item.returnedModel).filter((item): item is string => Boolean(item))),
  );
  const modelConsistent = returnedModels.length <= 1;
  checks.push({
    id: "mapping",
    name: "模型映射一致性",
    passed: modelConsistent,
    level: modelConsistent ? "pass" : "fail",
    status: "—",
    latencyMs: 0,
    detail: returnedModels.length ? `实际返回：${returnedModels.join("、")}` : "上游没有提供返回模型字段",
    input: `请求模型：${model}`,
    output: returnedModels.length ? `检测到的返回模型：${returnedModels.join("、")}` : "响应中没有model字段",
  });

  const usage = usageFrom(billable.filter((item) => item.ok));
  const normalPrompt = Math.max(0, usage.prompt - usage.cached);
  const estimatedCost =
    (normalPrompt * pricing.input +
      usage.cached * Number(pricing.cacheRead ?? pricing.input) +
      usage.output * pricing.output) /
    1_000_000;
  const hardFailure = checks.some((item) => item.level === "fail");
  const warningCount = checks.filter((item) => item.level === "warn").length;
  const score = Math.max(0, Math.round(100 - checks.filter((item) => item.level === "fail").length * 22 - warningCount * 7));

  return {
    runId,
    testedAt: new Date().toISOString(),
    baseUrl,
    model,
    verdict: hardFailure ? "不通过" : warningCount ? "有限通过" : "通过",
    score,
    checks,
    metrics: {
      requestCount,
      concurrency,
      successRate,
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
      insufficientQuota,
      rateLimited,
      serverErrors,
      returnedModels,
      promptTokens: usage.prompt,
      cachedTokens: usage.cached,
      outputTokens: usage.output,
      estimatedCost: Number(estimatedCost.toFixed(6)),
      currency: pricing.currency,
    },
    failures: failures.slice(0, 20).map((item) => ({
      status: item.status,
      category: errorClass(item),
      type: item.errorType,
      code: item.errorCode,
      message: item.errorMessage,
      latencyMs: item.durationMs,
    })),
  };
}

export async function POST(request: NextRequest) {
  try {
    const appPassword = process.env.APP_PASSWORD?.trim();
    if (appPassword && request.headers.get("x-app-password") !== appPassword) {
      return NextResponse.json({ error: "站点访问密码错误" }, { status: 401 });
    }
    const input = await request.json();
    const baseUrl = safeBaseUrl(String(input.baseUrl ?? ""));
    const apiKey = String(input.apiKey ?? "");
    if (!baseUrl || !apiKey) {
      return NextResponse.json({ error: "请填写接口地址和Token" }, { status: 400 });
    }
    try {
      validateTarget(baseUrl);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "接口地址格式不正确" },
        { status: 400 },
      );
    }

    if (input.action === "discover") {
      const discovered = await discoverModels(baseUrl, apiKey);
      return NextResponse.json({
        models: discovered.models,
        status: discovered.result.status,
        ok: discovered.result.ok,
        error: discovered.result.errorMessage,
      });
    }

    if (!String(input.model ?? "").trim()) {
      return NextResponse.json({ error: "请选择至少一个模型" }, { status: 400 });
    }
    return NextResponse.json(await testModel(input));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "检测过程中发生未知错误" },
      { status: 500 },
    );
  }
}
