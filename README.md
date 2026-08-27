# 小小作业夹

面向 100 人以内班级的轻量作业提交网站。管理员 `zouzou` 可以维护学生名单、向指定学生布置一句话作业、设置完成时间，并查看已交截图和未交名单；学生使用名单中的姓名登录，上传一张作业截图，也可以覆盖后重新提交。到期后不会关闭提交入口，而是标记为迟交。

## 技术结构

- Cloudflare Worker：同源 API 与权限检查
- Workers Static Assets：HTML、CSS、JavaScript 手机端页面
- D1：学生、作业、指定关系、会话、最新提交记录
- Workers KV：私有保存作业截图，只能通过已登录的 Worker 接口读取

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm run db:migrate:local
npx wrangler dev --var ADMIN_PASSWORD:你的本地测试密码
```

打开终端输出的本地地址。管理员使用 `zouzou` 和本地测试密码登录；学生必须先由管理员加入名单。

检查代码：

```bash
npm run check
npm test -- --run
```

## 首次部署

```bash
npx wrangler login
npx wrangler d1 create homework-app-db
npx wrangler kv namespace create SUBMISSIONS
```

将 D1 命令返回的真实 `database_id` 写入 `wrangler.jsonc`，再执行：

```bash
npm run db:migrate:remote
npx wrangler secret put ADMIN_PASSWORD
npm run deploy
```

`ADMIN_PASSWORD` 必须通过 Secret 交互输入，不要写入代码、`.dev.vars`、Git 提交或聊天截图。部署成功后，Wrangler 会输出一个 `https://...workers.dev` 地址，电脑和手机浏览器都访问同一个地址。

## 日常使用

1. 管理员登录后，在“学生名单”中批量粘贴姓名；每行一个，也支持逗号分隔。
2. 在“作业管理”中填写内容、完成时间并选择指定学生。
3. 学生用名单中的姓名登录，选择截图后提交；重新上传会覆盖旧图并增加提交次数。
4. 管理员点击“查看提交”，核对未交、按时提交和迟交学生。

## 安全与限制

- 管理员登录需要 Cloudflare Secret 中的密码，会话 Cookie 为 `HttpOnly`、`Secure`、`SameSite=Lax`，有效期 7 天。
- 学生是“姓名即账号”的低门槛模式：知道另一个学生姓名的人也能以其身份登录。若用于成绩、敏感资料或更大范围，应增加学生密码或学校统一身份认证。
- 每项作业只保留每位学生最新的一张图片；允许 JPG、PNG、WebP、GIF，最大 8 MiB。
- 删除学生或清空名单会同步删除其提交记录与 KV 图片，操作不可恢复。
- Workers 免费计划的 KV 包含 1 GB 存储、每天 1000 次写入和 100000 次读取；系统单图限制为 8 MiB，低于 KV 的 25 MiB 单值上限。
- KV 是最终一致存储，新截图跨地区传播时可能短暂读取不到；遇到提示时稍后刷新即可。每次重新提交使用随机新键，不会读到同键旧版本。
- 所有时间在数据库中以 UTC 毫秒保存，页面按 `Asia/Shanghai` 显示。

## 备份和维护

重要活动前后建议从 Cloudflare Dashboard 导出 D1 数据，并按需要备份 Workers KV。新增数据库结构时，在 `migrations/` 中创建新迁移并先在本地测试，再执行远程迁移。修改管理员密码可重新运行：

```bash
npx wrangler secret put ADMIN_PASSWORD
```
