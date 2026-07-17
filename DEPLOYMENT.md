# 部署指南

## Docker Compose（推荐）

```bash
cp .env.example .env
# 编辑 .env，至少修改 APP_PASSWORD
docker compose up -d --build
```

服务默认监听 `3000` 端口。升级时执行：

```bash
git pull
docker compose up -d --build
```

## Docker

```bash
docker build -t upstream-lens .
docker run -d --name upstream-lens \
  -p 3000:3000 \
  -e APP_PASSWORD='替换为长随机密码' \
  -e ALLOWED_API_HOSTS='api.example.com' \
  --restart unless-stopped \
  upstream-lens
```

## 直接运行

```bash
npm ci
npm run build
APP_PASSWORD='替换为长随机密码' npm start
```

## Nginx 反向代理示例

先把域名解析到服务器，并将以下示例中的域名换成你自己的域名：

```nginx
server {
    listen 443 ssl http2;
    server_name inspector.example.com;

    # 在此配置你的证书
    ssl_certificate /etc/letsencrypt/live/inspector.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/inspector.example.com/privkey.pem;

    client_max_body_size 1m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 180s;
    }
}
```

公网部署时请使用 HTTPS，并限制只有可信人员能够访问。若只检测固定供应商，务必设置 `ALLOWED_API_HOSTS`。

## 健康检查

```bash
curl -I http://127.0.0.1:3000/
```

收到 `200` 即表示网页服务正常。API 检测会产生真实费用，不建议把完整检测请求当作高频健康检查。
