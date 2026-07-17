# 安全说明

## 报告漏洞

请不要在公开 Issue 中粘贴 API Token、完整响应或可被利用的漏洞细节。发现安全问题时，请通过 GitHub 仓库所有者主页提供的私密联系方式报告，并附上复现条件、影响范围和建议修复方式。

## 部署者责任

- 设置长随机 `APP_PASSWORD`，并在反向代理层启用 HTTPS 和访问控制。
- 使用 `ALLOWED_API_HOSTS` 限定可检测的供应商域名。
- 除非只在隔离环境中使用，否则不要开启 `ALLOW_PRIVATE_TARGETS` 或 `ALLOW_HTTP_TARGETS`。
- 不要把真实 Token 写入源码、`.env.example`、Issue、日志或截图。
- 定期更新依赖和基础镜像。

本项目不会主动保存 API Token，但 Token 会经过部署该网站的服务器。因此只应使用自己信任的部署实例。
