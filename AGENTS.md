# AGENTS.md — anniversary-reminder（承心同行）

自托管员工入职周年提醒服务：从 LDAP 只读同步员工/部门/入职日期；员工经 OIDC 登录后订阅员工或部门，在周年日前通过 SMTP 收到摘要邮件。公开仓库，MIT。

## 结构

- `src/server.js`：HTTP 服务与路由；`src/config.js`：环境变量配置
- `src/ldap.js`（ldapts，只读）、`src/auth.js`（openid-client，PKCE/state/nonce/CSRF）、`src/db.js`（better-sqlite3）
- `src/anniversary.js`：周年计算与提醒规则；`src/notifier.js`：nodemailer；`src/util.js`
- `public/`：原生前端；`test/`：`node:test` 测试

## 常用命令

```bash
cp .env.example .env
npm ci
npm test
npm start
docker compose up -d --build
```

Node 20–26，CommonJS，无构建步骤。

## 约定

- 测试使用 Node 内置 `node:test`（串行运行），不要引入 Jest/Vitest；改动周年计算、LDAP 映射、工具函数时补对应测试。
- 提醒规则：提前 30/14/7/1 天或当天；同日多人合并为一封；周末可提前到周五。改动规则要覆盖闰年 2 月 29 日等边界。
- 邮件发给**设置提醒的用户**，而不是被提醒员工；用户只能看到和维护自己的订阅。
- 管理员功能必须服务端校验 `ADMIN_UIDS`。

## 安全

- LDAP 只读，不得引入写入操作。
- 未完成真实 SMTP 配置前保持 `NOTIFY_DRY_RUN=true`，避免误发。
- `DEV_USER_UID` 仅用于本地开发，不得在生产启用。
- `.env`、SQLite 数据库文件不得提交。
