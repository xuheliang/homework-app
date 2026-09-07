# 邹邹作业栏微信学生端

这是原生微信小程序学生端。老师仍在网页端管理班级、导入名单、发布作业和批注；小程序与网页共享 CloudBase 中的学生账号、作业、提交、提醒和密码。

## 本地导入

1. 在项目根目录启动本地 API：

   ```bash
   npm install
   npm run db:migrate:local
   npx wrangler dev --port 8790 --var ADMIN_PASSWORD:你的本地测试密码
   ```

2. 打开微信开发者工具，选择“导入项目”，项目目录选择仓库根目录（包含 `project.config.json` 的目录）。
3. 本地联调可继续使用仓库中的 `touristappid`。需要体验版或真机调试时，在开发者工具中换成小程序真实 AppID；工具生成的 `project.private.config.json` 不要提交到 Git。
4. 在“详情 → 本地设置”中，仅本地联调时勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”。
5. 确认 [`config.js`](./config.js) 的 `apiBaseUrl` 为 `http://localhost:8790`，编译后使用老师预先创建的学生姓名和密码登录。

如果开发者工具无法访问 `localhost`，把电脑局域网地址写入 `apiBaseUrl`，并确保手机与电脑在同一网络；这仍只适合本地调试。

## 正式环境配置

正式体验或发布前：

1. 先完成 CloudBase 后端部署和数据库迁移，确认网页 API 可以通过已备案的 HTTPS 自定义域名访问。
2. 把 [`config.js`](./config.js) 中的 `apiBaseUrl` 改为该 HTTPS 地址，不保留末尾 `/`。
3. 在微信公众平台“开发管理 → 开发设置 → 服务器域名”中配置：
   - `request` 合法域名：CloudBase API 自定义域名；
   - `uploadFile` 合法域名：当前实现通过 `request` 发送二进制表单，通常无需单独新增；
   - `downloadFile` 合法域名：CloudBase 私有存储临时链接实际使用的 HTTPS 域名。
4. 不要把管理员密码、学生密码、Bearer 令牌或 CloudBase 密钥写入小程序源码。小程序只在微信本地存储中保存当前学生会话令牌。

微信正式上架还需要完成小程序备案、主体认证、服务类目、隐私保护指引，并用体验成员进行真机验收后提交版本审核。当前代码不会自动上传体验版，也不会自动发布。

## 验收清单

- 姓名账号登录；错误密码不泄露学生名单信息。
- 待完成、已提交、已逾期三类作业及下拉刷新。
- 最多 12 张图片，单张失败可重试，删除后顺序正确。
- 必答/选答简答题、字数限制、首次提交和整份重新提交。
- 已提交缩略图、按需打开原图、总批注和逐题批注。
- 新作业、临近截止、逾期和批注更新提醒；点击后写入已读回执。
- 自愿修改 6～8 位密码，管理员重置后旧会话失效，退出登录后令牌清除。
- 断网重试、草稿过期、老师撤回作业时均有明确提示且不破坏上一版提交。

## 自动化检查

```bash
npm run test:miniprogram
npm run test:all
npm run check
npm run check:cloudbase
```
