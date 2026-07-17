# 上游鉴真台（Upstream Lens）

一个开源的 OpenAI 兼容 API 供应商检测面板。填写上游接口地址与 Token 后，可在浏览器中检查基础调用、流式输出、结构化输出、工具调用、错误码、并发额度、模型映射与理论计费，并按需展开查看每项测试的输入和输出。

> 本项目会向所填上游发起真实请求并产生少量 Token 费用。它适合验收和抽查，不替代长期稳定性监控。

## 功能

- 自动读取 `/models` 模型列表，也支持手工添加模型
- 检查鉴权、基础对话、SSE 流式响应、JSON 输出与 Tool Call
- 区分 `insufficient_quota`、普通限流和服务端错误
- 统计成功率、P50/P95/P99 延迟与实际返回模型
- 按 Token 用量和单价估算人民币成本
- 测试输入/输出默认折叠，可点击展开
- 导出 JSON 和独立 HTML 报告，报告中不包含 API Token
- 可选站点访问密码、域名白名单和内网目标限制

## 快速开始

需要 Node.js 22.13 或更高版本。

```bash
npm ci
npm run dev
```

打开 `http://localhost:3000`。生产部署请参阅 [DEPLOYMENT.md](./DEPLOYMENT.md)。

## 配置

复制 `.env.example` 为 `.env`，按需修改：

| 变量 | 默认行为 | 用途 |
| --- | --- | --- |
| `APP_PASSWORD` | 空，不校验 | 给公开部署增加一层共享访问密码 |
| `ALLOWED_API_HOSTS` | 空，允许任意公网域名 | 逗号分隔的上游域名白名单 |
| `ALLOW_PRIVATE_TARGETS` | `false` | 是否允许访问 localhost 或内网 IP |
| `ALLOW_HTTP_TARGETS` | `false` | 是否允许非 HTTPS 上游 |

公开部署强烈建议设置一个长随机 `APP_PASSWORD`，并配置 `ALLOWED_API_HOSTS`。API Token 仅随当前请求发送到服务端内存，不写入数据库、本地存储或导出报告。

## 常用命令

```bash
npm run dev      # 本地开发
npm run lint     # 代码检查
npm test         # 构建并执行渲染/API 测试
npm run build    # 生成生产构建
npm start        # 启动普通生产服务
```

## 适用范围与限制

- 当前按 OpenAI Chat Completions 兼容格式检测，不保证适配每种私有协议。
- 计费结果是依据返回的 usage 和页面预设单价计算的理论值，应与供应商账单复核。
- 地址拦截属于基础防护；公网部署时仍应配置域名白名单、反向代理、HTTPS 和访问控制。
- 本工具不主动保存测试历史。如需审计，请导出报告并自行妥善保管。

## 参与贡献

欢迎提交 Issue 和 Pull Request。开始前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)，安全问题请按 [SECURITY.md](./SECURITY.md) 私下报告。

## 开源协议

[MIT License](./LICENSE)
