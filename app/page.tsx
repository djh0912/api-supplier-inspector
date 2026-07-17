"use client";

import { useMemo, useRef, useState } from "react";

type Pricing = { input: number; output: number; cacheRead: number; currency: string; note: string };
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
type Report = {
  runId: string;
  testedAt: string;
  baseUrl: string;
  model: string;
  verdict: string;
  score: number;
  checks: Check[];
  metrics: {
    requestCount: number;
    concurrency: number;
    successRate: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    insufficientQuota: number;
    rateLimited: number;
    serverErrors: number;
    returnedModels: string[];
    promptTokens: number;
    cachedTokens: number;
    outputTokens: number;
    estimatedCost: number;
    currency: string;
  };
  failures: Array<Record<string, unknown>>;
};

const DEFAULT_MODELS = [
  "deepseek/deepseek-v4-flash",
  "deepseek/deepseek-v4-pro",
  "MiniMax/MiniMax-M2.7",
  "qwen3.7-max",
  "qwen3.7-plus",
  "zhipu/glm-5.2",
];

const PRICE_PRESETS: Array<{ match: string; price: Pricing }> = [
  { match: "deepseek-v4-flash", price: { input: 1, output: 2, cacheRead: 0.02, currency: "CNY", note: "DeepSeek国内官方价" } },
  { match: "deepseek-v4-pro", price: { input: 3, output: 6, cacheRead: 0.025, currency: "CNY", note: "DeepSeek国内官方价" } },
  { match: "minimax-m2.7", price: { input: 2.1, output: 8.4, cacheRead: 0.42, currency: "CNY", note: "MiniMax国内官方价" } },
  { match: "qwen3.7-max", price: { input: 6, output: 18, cacheRead: 6, currency: "CNY", note: "百炼当前限时价" } },
  { match: "qwen3.7-plus", price: { input: 1.6, output: 6.4, cacheRead: 1.6, currency: "CNY", note: "百炼≤256K限时价" } },
  { match: "glm-5.2", price: { input: 8, output: 28, cacheRead: 2, currency: "CNY", note: "智谱国内官方价" } },
];

function pricingFor(model: string): Pricing {
  const lower = model.toLowerCase();
  return PRICE_PRESETS.find((item) => lower.includes(item.match))?.price ?? {
    input: 0,
    output: 0,
    cacheRead: 0,
    currency: "CNY",
    note: "未匹配价格，请核对报告成本",
  };
}

function formatCost(value: number) {
  if (!Number.isFinite(value)) return "—";
  return value < 0.01 ? `¥${value.toFixed(6)}` : `¥${value.toFixed(4)}`;
}

function download(name: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export default function Home() {
  const [sitePassword, setSitePassword] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState(DEFAULT_MODELS);
  const [selected, setSelected] = useState<string[]>([DEFAULT_MODELS[0]]);
  const [manualModel, setManualModel] = useState("");
  const [requestCount, setRequestCount] = useState(20);
  const [concurrency, setConcurrency] = useState(5);
  const [maxTokens, setMaxTokens] = useState(32);
  const [reports, setReports] = useState<Report[]>([]);
  const [running, setRunning] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [actualCharge, setActualCharge] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const totalEstimated = useMemo(
    () => reports.reduce((sum, report) => sum + Number(report.metrics.estimatedCost || 0), 0),
    [reports],
  );
  const chargeDeviation = useMemo(() => {
    const actual = Number(actualCharge);
    if (!actualCharge || !totalEstimated) return null;
    return ((actual - totalEstimated) / totalEstimated) * 100;
  }, [actualCharge, totalEstimated]);

  const summary = useMemo(() => {
    if (!reports.length) return { verdict: "待检测", score: 0, success: 0, quota: 0 };
    const fail = reports.some((item) => item.verdict === "不通过");
    const warn = reports.some((item) => item.verdict === "有限通过");
    return {
      verdict: fail ? "不通过" : warn ? "有限通过" : "通过",
      score: Math.round(reports.reduce((sum, item) => sum + item.score, 0) / reports.length),
      success: Number((reports.reduce((sum, item) => sum + item.metrics.successRate, 0) / reports.length).toFixed(2)),
      quota: reports.reduce((sum, item) => sum + item.metrics.insufficientQuota, 0),
    };
  }, [reports]);

  function addManualModel() {
    const next = manualModel.trim();
    if (!next) return;
    setModels((current) => (current.includes(next) ? current : [next, ...current]));
    setSelected((current) => (current.includes(next) ? current : [...current, next]));
    setManualModel("");
  }

  async function discover() {
    if (!baseUrl.trim() || !apiKey.trim()) {
      setMessage("请先填写接口地址和Token。Token不会写入报告或浏览器存储。 ");
      return;
    }
    setDiscovering(true);
    setMessage("正在读取上游模型列表…");
    try {
      const response = await fetch("/api/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-App-Password": sitePassword,
        },
        body: JSON.stringify({ action: "discover", baseUrl, apiKey }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || `上游返回 ${data.status}`);
      if (!data.models?.length) throw new Error("接口可访问，但没有返回模型列表");
      setModels(data.models);
      setSelected([data.models[0]]);
      setMessage(`已读取 ${data.models.length} 个模型，请勾选需要检测的型号。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "模型列表读取失败");
    } finally {
      setDiscovering(false);
    }
  }

  async function runTests() {
    if (!baseUrl.trim() || !apiKey.trim() || !selected.length) {
      setMessage("请填写接口地址、Token，并至少选择一个模型。 ");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setReports([]);
    setProgress(0);
    setMessage("正在开始检测。测试会产生少量真实Token费用。 ");
    const nextReports: Report[] = [];
    try {
      for (let index = 0; index < selected.length; index++) {
        const model = selected[index];
        setMessage(`正在检测 ${model}（${index + 1}/${selected.length}）…`);
        const price = pricingFor(model);
        const response = await fetch("/api/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-App-Password": sitePassword,
          },
          signal: controller.signal,
          body: JSON.stringify({
            action: "test",
            baseUrl,
            apiKey,
            model,
            requestCount,
            concurrency,
            maxTokens,
            pricing: price,
          }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `${model} 检测失败`);
        nextReports.push(data);
        setReports([...nextReports]);
        setProgress(Math.round(((index + 1) / selected.length) * 100));
      }
      setMessage("检测完成。请重点查看额度不足、模型映射和计费核对。 ");
    } catch (error) {
      if ((error as Error)?.name === "AbortError") setMessage("检测已停止，已保留完成部分的结果。 ");
      else setMessage(error instanceof Error ? error.message : "检测过程中出现错误");
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }

  function exportJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      summary,
      billing: {
        estimatedCny: totalEstimated,
        supplierChargeCny: actualCharge ? Number(actualCharge) : null,
        deviationPercent: chargeDeviation,
      },
      reports,
      security: "API Token intentionally excluded",
    };
    download(`供应商检测报告_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
  }

  function exportHtml() {
    const rows = reports
      .flatMap((report) =>
        report.checks.map(
          (check) => `<tr><td>${escapeHtml(report.model)}</td><td>${escapeHtml(check.name)}</td><td>${check.level === "pass" ? "通过" : check.level === "warn" ? "提示" : "失败"}</td><td>${escapeHtml(check.status)}</td><td>${check.latencyMs} ms</td><td>${escapeHtml(check.detail)}</td><td><details><summary>查看</summary><b>输入</b><pre>${escapeHtml(check.input || "未记录")}</pre><b>输出</b><pre>${escapeHtml(check.output || "未记录")}</pre></details></td></tr>`,
        ),
      )
      .join("");
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>API供应商检测报告</title><style>body{font-family:system-ui;margin:40px;color:#17212b}h1{margin-bottom:4px}.meta{background:#f2f5f4;padding:16px;border-radius:10px;line-height:1.8}table{width:100%;border-collapse:collapse;margin-top:22px;font-size:14px}th,td{border:1px solid #d7dfdc;padding:9px;text-align:left;vertical-align:top}th{background:#e8efec}summary{cursor:pointer;color:#0f765e;font-weight:700}pre{max-width:520px;max-height:240px;overflow:auto;white-space:pre-wrap;background:#f4f6f2;padding:10px;border-radius:6px;font-size:12px}</style></head><body><h1>API供应商检测报告</h1><p>生成时间：${new Date().toLocaleString()}</p><div class="meta">综合结论：<b>${summary.verdict}</b>　评分：${summary.score}　平均成功率：${summary.success}%　额度不足：${summary.quota}次<br>理论成本：${formatCost(totalEstimated)}　供应商实际扣费：${actualCharge ? `¥${Number(actualCharge).toFixed(4)}` : "未填写"}　计费偏差：${chargeDeviation === null ? "未计算" : `${chargeDeviation.toFixed(2)}%`}</div><table><thead><tr><th>模型</th><th>检测项</th><th>结果</th><th>状态码</th><th>延迟</th><th>说明</th><th>输入/输出</th></tr></thead><tbody>${rows}</tbody></table><p>安全说明：API Token未写入本报告。</p></body></html>`;
    download(`供应商检测报告_${Date.now()}.html`, html, "text/html;charset=utf-8");
  }

  return (
    <main>
      <header className="topbar">
        <div className="brand"><span className="brand-mark">UL</span><span>上游鉴真台</span></div>
        <div className="privacy"><span className="pulse" />本机检测 · Token不落盘</div>
      </header>

      <section className="hero">
        <div>
          <p className="eyebrow">API SUPPLIER INSPECTION</p>
          <h1>把“能调用”拆成<br /><em>可验证的指标。</em></h1>
          <p className="hero-copy">一次运行完成额度、并发、计费、能力与模型映射检测。长期稳定性留给持续监控，这里只做快速验真。</p>
        </div>
        <div className={`verdict-card verdict-${summary.verdict}`}>
          <span>综合结论</span>
          <strong>{summary.verdict}</strong>
          <div className="score-row"><b>{summary.score || "—"}</b><small>/ 100</small></div>
          <div className="mini-stats"><span>成功率 <b>{reports.length ? `${summary.success}%` : "—"}</b></span><span>额度不足 <b>{reports.length ? summary.quota : "—"}</b></span></div>
        </div>
      </section>

      <section className="workspace">
        <div className="panel config-panel">
          <div className="section-head"><div><span>01</span><h2>连接上游</h2></div><p>支持 OpenAI 兼容接口</p></div>
          <label>站点访问密码 <small>服务器未配置时可留空</small>
            <input type="password" value={sitePassword} onChange={(event) => setSitePassword(event.target.value)} placeholder="部署者设置的 APP_PASSWORD" autoComplete="current-password" />
          </label>
          <label>接口地址 <small>填写到 /v1</small>
            <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" autoComplete="url" />
          </label>
          <label>API Token <small>仅在当前检测中使用</small>
            <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-••••••••••••" autoComplete="off" />
          </label>
          <button className="secondary-btn" onClick={discover} disabled={discovering || running}>{discovering ? "正在读取…" : "自动读取模型列表"}</button>

          <div className="model-title"><span>检测模型</span><small>已选择 {selected.length}</small></div>
          <div className="model-list">
            {models.map((model) => (
              <label className={`model-option ${selected.includes(model) ? "selected" : ""}`} key={model}>
                <input type="checkbox" checked={selected.includes(model)} onChange={() => setSelected((current) => current.includes(model) ? current.filter((item) => item !== model) : [...current, model])} />
                <span>{model}</span><i>{pricingFor(model).note}</i>
              </label>
            ))}
          </div>
          <div className="manual-row"><input value={manualModel} onChange={(event) => setManualModel(event.target.value)} onKeyDown={(event) => event.key === "Enter" && addManualModel()} placeholder="手动添加模型ID" /><button onClick={addManualModel}>添加</button></div>
        </div>

        <div className="panel scope-panel">
          <div className="section-head"><div><span>02</span><h2>检测强度</h2></div><p>不包含长期稳定性</p></div>
          <div className="range-grid">
            <label>并发请求数<input type="number" min="1" max="50" value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value))} /><small>建议首次使用 5</small></label>
            <label>每模型请求数<input type="number" min="1" max="300" value={requestCount} onChange={(event) => setRequestCount(Number(event.target.value))} /><small>建议 20～100</small></label>
            <label>单请求最大输出<input type="number" min="4" max="512" value={maxTokens} onChange={(event) => setMaxTokens(Number(event.target.value))} /><small>越高费用越多</small></label>
          </div>
          <div className="test-matrix">
            {["基础调用与鉴权", "流式输出与首字", "JSON结构化输出", "Tool Call能力", "错误码规范", "并发与额度错误", "模型映射一致性", "Token用量与理论成本"].map((item) => <span key={item}><b>✓</b>{item}</span>)}
          </div>
          <div className="cost-warning"><b>费用提示</b><p>检测会发出真实请求。按当前设置，单个模型至少产生 {requestCount + 4} 次调用；建议先小规模运行。</p></div>
          <div className="action-row">
            <button className="primary-btn" onClick={runTests} disabled={running}>{running ? `检测中 ${progress}%` : "开始自动检测"}</button>
            {running && <button className="stop-btn" onClick={() => abortRef.current?.abort()}>停止</button>}
          </div>
          {running && <div className="progress"><i style={{ width: `${progress}%` }} /></div>}
          {message && <p className="message">{message}</p>}
        </div>
      </section>

      {reports.length > 0 && (
        <section className="results">
          <div className="results-head"><div><p className="eyebrow">RESULTS</p><h2>检测结果</h2></div><div className="export-actions"><button onClick={exportJson}>导出 JSON</button><button onClick={exportHtml}>导出 HTML 报告</button></div></div>
          <div className="metric-strip">
            <article><span>综合评分</span><strong>{summary.score}</strong><small>/ 100</small></article>
            <article><span>平均成功率</span><strong>{summary.success}%</strong></article>
            <article><span>额度不足</span><strong className={summary.quota ? "danger" : ""}>{summary.quota}</strong><small>次</small></article>
            <article><span>测试理论成本</span><strong>{formatCost(totalEstimated)}</strong></article>
          </div>

          <div className="billing-panel">
            <div><h3>计费核对</h3><p>在供应商后台查看本次实际扣费，填写后自动计算偏差。</p></div>
            <label>供应商实际扣费（元）<input type="number" step="0.000001" value={actualCharge} onChange={(event) => setActualCharge(event.target.value)} placeholder="0.000000" /></label>
            <div className="deviation"><span>计费偏差</span><strong className={chargeDeviation !== null && Math.abs(chargeDeviation) > 2 ? "danger" : ""}>{chargeDeviation === null ? "—" : `${chargeDeviation.toFixed(2)}%`}</strong><small>建议不超过 ±2%</small></div>
          </div>

          {reports.map((report) => (
            <article className="report-card" key={report.runId}>
              <div className="report-title"><div><span className={`status-dot status-${report.verdict}`} /> <h3>{report.model}</h3></div><div><b>{report.verdict}</b><span>{report.score}分</span></div></div>
              <div className="report-metrics">
                <span>成功率 <b>{report.metrics.successRate}%</b></span>
                <span>P50 <b>{report.metrics.p50Ms}ms</b></span>
                <span>P95 <b>{report.metrics.p95Ms}ms</b></span>
                <span>P99 <b>{report.metrics.p99Ms}ms</b></span>
                <span>输入 <b>{report.metrics.promptTokens}</b></span>
                <span>输出 <b>{report.metrics.outputTokens}</b></span>
                <span>理论成本 <b>{formatCost(report.metrics.estimatedCost)}</b></span>
              </div>
              <div className="check-table">
                <div className="check-row table-head"><span>检测项</span><span>结论</span><span>状态</span><span>延迟</span><span>说明</span><span>内容</span></div>
                {report.checks.map((check) => (
                  <div className="check-row" key={check.id}>
                    <span>{check.name}</span>
                    <span><i className={`badge badge-${check.level}`}>{check.level === "pass" ? "通过" : check.level === "warn" ? "提示" : "失败"}</i></span>
                    <span>{check.status}</span>
                    <span>{check.latencyMs ? `${check.latencyMs} ms` : "—"}</span>
                    <span>{check.detail}</span>
                    <span className="io-cell">
                      <details>
                        <summary>查看输入/输出</summary>
                        <div className="io-drawer"><b>输入</b><pre>{check.input || "未记录"}</pre><b>输出</b><pre>{check.output || "未记录"}</pre></div>
                      </details>
                    </span>
                  </div>
                ))}
              </div>
            </article>
          ))}
        </section>
      )}

      <footer><span>上游鉴真台</span><p>检测结果只代表本次运行。正式接入前仍需签订额度、限流、赔付与数据处理条款。</p></footer>
    </main>
  );
}
