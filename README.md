# 小小作业夹

面向小班级的轻量作业提交系统。管理员 `zouzou` 可以维护班级和学生名单、向指定班级或学生布置图片作业及简答题、设置完成时间，并查看已交截图、答案和未交名单；学生使用名单中的姓名登录并提交作业。到期后不会关闭提交入口，而是标记为迟交。

## 技术结构

- Cloudflare 版本：Worker + Static Assets + D1 + 私有 KV，作为现有可回退版本
- 腾讯云版本：CloudBase 普通云函数 + HTTP 网关 + 静态托管 + PostgreSQL + 私有 PG 云存储
- 微信小程序：原生学生端 + 管理员端，复用 CloudBase API、账号、作业、提交、批注和提醒
- 各端复用同一套权限检查和业务数据；教师可在网页端或小程序端任选其一管理

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm run db:migrate:local
npx wrangler dev --var ADMIN_PASSWORD:你的本地测试密码
```

打开终端输出的本地地址。管理员使用 `zouzou` 和本地测试密码登录；学生必须先由管理员加入名单，初始密码为 `1234`。

检查代码：

```bash
npm run check
npm run test:all
```

腾讯云部署前还可运行 `npm run check:cloudbase`，生成两个云函数的部署文件。

## 微信小程序（学生端 + 管理员端）

小程序源码位于 [`miniprogram/`](./miniprogram)。登录后按角色分流：

- **学生**：姓名密码登录、作业列表、作业附件（图片点开查看、PDF 下载保存）、最多 12 张图片逐张上传、简答题、补交/重新提交、老师批注（图片批注、逐题批注与总评）、站内提醒、自愿改密和退出登录。提交页先传照片再答简答题，总评固定显示在最下方。
- **管理员**（`zouzou`）：任务清单（当前/归档、撤销/恢复/归档/永久删除、改截止）、布置作业（班级/学生目标 + 简答题 + 图片/PDF 附件，最多 9 个、总量 40 MiB）、提交情况（可点全部/已交/未交筛选）与批阅（图片批注、逐题批注、总评，提交含照片时才出现图片批注）、班级与学生管理（改名/移动/重置密码/移除）、Excel 名单导入（从微信聊天记录选文件）、修改密码（新旧密码 + 二次确认，改后其他设备登录失效）、按月数据清理与清空全部学生。能力与网页端对齐，双端并存。

本地导入、真实 AppID、API 地址、合法域名和发布前准备见 [`miniprogram/README.md`](./miniprogram/README.md)。本仓库默认使用 `touristappid` 和 `http://localhost:8790`，只用于微信开发者工具本地联调，不能直接发布。

## 腾讯云 CloudBase 部署

当前声明式配置指向 `homeapp-d4gmpaq7289e0c8a8`（上海）。第一次部署前，把 `.env.cloudbase.example` 中的管理员密码配置复制到不会提交 Git 的 `.env.local`，然后执行：

```bash
npm run check
npm run check:cloudbase
npx -y -p @cloudbase/cli@latest tcb validate
npx -y -p @cloudbase/cli@latest tcb deploy --dry-run
npx -y -p @cloudbase/cli@latest tcb deploy --yes
```

部署顺序由 CloudBase 处理：PostgreSQL 迁移、API 和定时清理函数、静态页面、HTTP 网关。`/api` 会完整透传给函数，其他路径由静态托管提供页面。完整应用的测试地址是环境的 `*.ap-shanghai.app.tcloudbase.com` HTTP 访问服务域名；部署输出中的 `*.tcloudbaseapp.com` 是纯静态托管域名，不能单独承载本项目的 `/api`。正式使用时应绑定已备案的自定义域名。

`npm run test:all` 是提交前的完整验证命令，会依次运行 Cloudflare Worker/Vitest 测试和 happy-dom 浏览器交互回归测试。`npm test` 保留为本地监听模式；`npm test -- --run` 只运行 Cloudflare 测试，并按设计排除专用 DOM 测试，不能替代完整验证。

## 首次部署

```bash
npx wrangler login
npx wrangler d1 create homework-app-db
npx wrangler kv namespace create SUBMISSIONS
```

将 D1 命令返回的真实 `database_id` 写入 `wrangler.jsonc` 的 `d1_databases[0].database_id`，并将 KV 命令返回的真实命名空间 ID 写入 `kv_namespaces[0].id`，再执行：

```bash
npm run db:migrate:remote
npx wrangler secret put ADMIN_PASSWORD
npm run deploy
```

`ADMIN_PASSWORD` 必须通过 Secret 交互输入，不要写入代码、`.dev.vars`、Git 提交或聊天截图。部署成功后，Wrangler 会输出一个 `https://...workers.dev` 地址，电脑和手机浏览器都访问同一个地址。

D1 和 KV 的绑定 ID 都是环境专属的。为另一个账号、测试环境或新部署创建资源后，必须使用该环境新返回的 ID；不要复用仓库中已检入的生产绑定 ID。

## 日常使用

1. 管理员登录后，在“学生名单”中批量粘贴姓名；每行一个，也支持逗号分隔。
2. 在“作业管理”中填写内容、完成时间并选择指定学生。
3. 学生用名单中的姓名和密码登录，选择图片并填写老师设置的简答题后提交；每次可选择 1–12 张图片。
4. 管理员点击“查看提交”，核对未交、按时提交和迟交学生。
5. 学生可自愿修改密码；忘记密码时，管理员可在学生名单中将其重置为 `1234`。

## 多图提交和任务状态

- 学生每次提交可选择 1–12 张图片。小程序逐张压缩和上传，并为每张图片生成较小的预览图；单张失败可以单独重试。
- 重新提交会整体替换该次提交的图片组，提交版本号只增加 1 次，不会按图片数量增加。
- 已发布的作业对学生可见；撤回的作业对学生隐藏且可以恢复；归档的作业保留在教师历史记录中。
- 只有归档作业可以被永久删除；业务记录会立即删除，相关图片键会写入持久队列。Cloudflare 版本每 15 分钟、CloudBase 版本每周执行兜底清理，业务请求也会顺带清理一小批。
- 旧接口 `/api/submissions/:submissionId/image` 仍返回该提交的第一张图片；新接口为 `/api/submission-images/:imageId`。

## 安全与限制

- 管理员初始密码由部署环境变量提供；管理员在小程序「我的」页改密后以数据库中的 PBKDF2 哈希为准（环境变量仅作首次登录口令），其他设备会话随即失效。会话 Cookie 为 `HttpOnly`、`Secure`、`SameSite=Lax`，有效期 7 天。
- 新增及历史学生的初始密码均为 `1234`。学生可将其改为 6–8 个可见 ASCII 字符；修改后的密码使用随机盐 PBKDF2-HMAC-SHA256 记录保存，不保存明文。
- 学生修改密码后当前会话继续有效，其他会话立即失效；管理员重置密码后该学生的全部会话失效，但不会删除作业或提交记录。
- 默认密码便于小班快速启用，但仍建议学生首次登录后自行修改。若用于成绩、敏感资料或更大范围，应接入学校统一身份认证并增加登录限频。
- 允许 JPG、PNG、WebP、GIF。建议将每张图片控制在约 1 MiB；客户端会尝试压缩较大的手机照片。
- 图片存储是私有的：仅该学生本人或教师可经 Worker 获取，KV 不提供可公开访问的图片 URL。
- 删除学生或清空名单会立即删除提交记录；相关 KV 图片键会进入持久清理队列并每 15 分钟重试，直至成功，操作不可恢复。
- Workers KV 免费计划总存储为 1 GiB。长期保留大量历史图片时，应迁移到 R2 或付费对象存储，而不是依赖免费 KV 配额。
- KV 是最终一致存储，新图片跨地区传播时可能短暂读取不到；遇到提示时稍后刷新即可。每次重新提交使用随机新键，不会读到同键旧版本。
- 所有时间在数据库中以 UTC 毫秒保存，页面按 `Asia/Shanghai` 显示。

## 备份和维护

重要活动前后建议从 Cloudflare Dashboard 导出 D1 数据，并按需要备份 Workers KV。新增数据库结构时，在 `migrations/` 中创建新迁移并先在本地测试，再执行远程迁移和部署：

```bash
npx wrangler d1 migrations apply homework-app-db --remote
npm run deploy
```

管理员忘记密码时，清空数据库中的 `admin_credentials` 行即可恢复为环境变量口令，然后重新设置：

```bash
npx wrangler secret put ADMIN_PASSWORD
```
