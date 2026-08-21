# 承心同行

一个可自托管的员工入职周年提醒服务。系统从 LDAP 只读同步员工、部门和入职日期；员工通过 OIDC 登录后，可以关注指定员工或部门，并在周年日前收到邮件摘要。

## 功能

- 从 LDAP 定时同步在职员工、部门层级、邮箱和入职日期
- 按员工或部门订阅，部门订阅可包含下级部门
- 支持提前 30、14、7、1 天或当天提醒
- 同一天的多个周年合并为一封摘要邮件
- 周末提醒可提前到周五，也可按自然日发送
- OIDC 登录，支持 PKCE、state、nonce、签名会话和 CSRF 校验
- 管理员可同步目录、查看发送记录，并限制允许登录的员工
- SQLite 持久化配置、订阅、目录快照和发送日志
- SMTP 演示模式，未完成真实邮件配置前不会误发

## 工作方式

```text
浏览器 ── OIDC ──> 周年提醒服务 ──只读──> LDAP
                        │
                        ├──────────> SQLite
                        │
                        └── SMTP ──> 提醒人的邮箱
```

邮件发送给设置提醒的用户，而不是被提醒的员工。每个用户只能看到和维护自己的订阅范围。

## 运行要求

- Node.js 20–26
- 可访问的 LDAP/LDAPS 目录
- 生产环境使用的 OIDC 提供方
- 可选的 SMTP 服务；未配置时应保持演示模式

## 快速开始

```bash
git clone git@github.com:coobin/anniversary-reminder.git
cd anniversary-reminder
cp .env.example .env
npm ci
npm test
npm start
```

默认监听 `http://localhost:8092`，健康检查地址为：

```bash
curl http://localhost:8092/api/health
```

首次启动后，服务会自动尝试同步 LDAP。开发环境可以设置：

```dotenv
OIDC_ENABLED=false
DEV_USER_UID=demo-user
```

`DEV_USER_UID` 必须对应已经同步到本地目录快照的在职员工。生产环境不要关闭 OIDC。

## Docker Compose

```bash
cp .env.example .env
# 编辑 .env，填写 LDAP、OIDC 和 SMTP 配置
docker compose up -d --build
docker compose logs -f anniversary-reminder
```

SQLite 数据保存在宿主机的 `./data` 目录。升级或迁移前应备份 `.env` 和 `data/`。

## 配置

所有运行配置都通过环境变量提供。真实 `.env` 不应提交到 Git。

### 基础配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8092` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `TZ` | `Asia/Shanghai` | 目录同步、周年计算和发送时区 |
| `DB_PATH` | `data/anniversary.db` | SQLite 文件路径 |

### LDAP

| 变量 | 说明 |
| --- | --- |
| `LDAP_URI` | LDAP 或 LDAPS 地址 |
| `LDAP_BASE_DN` | 目录根 DN |
| `LDAP_BIND_DN` | 建议使用只读服务账号 |
| `LDAP_BIND_PASSWORD` | LDAP 服务账号密码 |
| `LDAP_PEOPLE_OU` | 员工 OU，默认 `ou=people` |
| `LDAP_GROUPS_OU` | 部门组 OU，默认 `ou=groups` |
| `LDAP_EMPLOYEE_FILTER` | 在职员工筛选条件 |
| `LDAP_SYNC_INTERVAL_MS` | 同步间隔，默认 1 小时 |
| `LDAP_TIMEOUT_MS` | 连接与查询超时 |
| `LDAP_TLS_REJECT_UNAUTHORIZED` | 是否校验 LDAPS 证书 |

### OIDC

| 变量 | 说明 |
| --- | --- |
| `OIDC_ENABLED` | 生产环境应为 `true` |
| `OIDC_ISSUER` | OIDC issuer 地址 |
| `OIDC_CLIENT_ID` | 客户端 ID |
| `OIDC_CLIENT_SECRET` | 客户端密钥 |
| `OIDC_CALLBACK_URLS` | 逗号分隔的回调地址白名单 |
| `OIDC_SCOPES` | 默认 `openid profile email groups` |
| `OIDC_LOGOUT_URL` | 退出后跳转地址 |
| `SESSION_SECRET` | 会话签名密钥，生产环境必须使用高强度随机值 |
| `SESSION_MAX_AGE_SECONDS` | 登录会话有效期 |
| `ADMIN_UIDS` | 逗号分隔的管理员 LDAP UID |

OIDC 提供方必须同时登记完全一致的回调地址，例如：

```text
https://anniversary.example.com/auth/callback
```

反向代理应传递原始 `Host`、`X-Forwarded-Host` 和 `X-Forwarded-Proto`。应用应只部署在受信任的反向代理后。

### SMTP 与提醒

| 变量 | 说明 |
| --- | --- |
| `SMTP_HOST` | SMTP 服务器 |
| `SMTP_PORT` | SMTP 端口，默认 `465` |
| `SMTP_SECURE` | 是否直接使用 TLS |
| `SMTP_USER` | SMTP 用户名 |
| `SMTP_PASSWORD` | SMTP 密码 |
| `SMTP_FROM` | 发件人名称和地址 |
| `NOTIFY_DRY_RUN` | `true` 时只记录、不发送真实邮件 |
| `REMINDER_HOUR` | 调度检查使用的默认小时 |
| `REMINDER_MINUTE` | 调度检查使用的默认分钟 |

正式启用邮件前，建议保持 `NOTIFY_DRY_RUN=true`。完成 SMTP 连接验证后再切换为 `false`，并从页面发送一封测试邮件确认发件人策略和投递情况。

## LDAP 数据约定

员工查询至少需要以下属性：

- `uid`
- `employeeNumber`
- `displayName` 或 `cn`
- `mail`
- `employeeType`
- `departmentNumber`
- `description`
- `manager`

部门使用 `posixGroup`，读取 `cn`、`memberUid` 和 `description`。推荐在 `description` 中保存稳定标识：

```text
departmentId=dept-001
parentDepartmentId=dept-root
```

员工入职日期也保存在 `description` 中：

```text
entryDate:2020-02-29
```

服务使用稳定部门 ID 作为订阅主键，避免部门改名或 DN 调整后丢失订阅关系。同步结果为空时，服务会拒绝覆盖已有目录快照。

## 管理员

管理员身份来自两种方式：

- UID 出现在 `ADMIN_UIDS`
- OIDC `groups` claim 中包含 `anniversary-admin`

管理员可以在首页底部管理目录同步和登录范围。登录范围默认为所有在职员工；切换为仅指定人员后，管理员仍保留访问权限，避免误锁。

## 测试

```bash
npm test
```

测试覆盖周年日期、闰年、周末顺延、LDAP 映射和日期格式化。

## 项目结构

```text
public/              浏览器端页面、样式和交互
src/auth.js          OIDC 与会话
src/ldap.js          LDAP 同步和字段映射
src/anniversary.js   周年日期与提醒计算
src/notifier.js      SMTP 摘要邮件
src/db.js            SQLite 数据层
src/server.js        HTTP 接口和调度器
test/                Node.js 测试
```

## 安全建议

- 不要提交 `.env`、数据库、目录导出、日志、证书或备份文件
- LDAP 使用最小权限只读账号
- 生产环境启用 OIDC，并使用足够强的 `SESSION_SECRET`
- 只在受信任的反向代理后暴露服务
- 为 LDAPS 保持证书校验，除非是在明确隔离的测试环境
- 公共仓库只保留 `.env.example` 中的示例值

## 许可证

本项目采用 [MIT License](LICENSE) 开源。
