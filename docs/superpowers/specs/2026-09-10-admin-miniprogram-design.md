# 微信小程序管理员端设计

## 1. 背景

学生端小程序上线后，教师仍只能在电脑网页端管理。为了让老师在手机上完成日常教学操作（发布作业、查看提交、批阅、维护名单），本次在小程序内新增管理员端，与网页端功能对齐、双端并存。后端不做任何数据库结构变更。

## 2. 目标

- 管理员 `zouzou` 可在小程序登录，会话走与学生相同的 Bearer 令牌机制。
- 任务清单：当前 / 归档范围、状态流转（撤销 / 恢复 / 归档 / 取消归档）、归档作业永久删除、行内修改截止时间。
- 布置作业：内容 + 北京时间明天 20:00 默认截止；班级与学生目标解析与网页端一致（include / exclude）；最多 20 道简答题。
- 提交情况与批阅：「全部 / 已交 / 未交」统计数字点按即筛选、缩略图九宫格、原图预览、逐题批注与总评、乐观版本并发。
- 班级与学生：班级 CRUD、学生目录筛选搜索、移动班级、重置密码、移除、手动批量添加。
- Excel 名单导入：从微信聊天记录选文件上传，服务端解析，页内展示预览与错误明细。
- 数据清理：按已过去的北京时间月份预览 + 打字确认删除；清空全部学生两次确认。

## 3. 非目标

- 不改变网页端任何行为（Cookie 登录、同源校验、页面结构均保持原样）。
- 不引入小程序 npm 依赖、框架或分包；继续原生 WXML/WXSS/CommonJS。
- 不做微信身份（OpenID / 手机号）登录，管理员仍是姓名 + 密码。
- 不在小程序内提供导入错误明细 CSV 下载（页内展示替代）。
- 不使用 custom tabBar；学生端三个原生 tab 保持不变。

## 4. 技术方案

### 4.1 后端（仅 `src/index.ts`，无迁移）

- **登录分支**：删除 `zouzou` 的小程序 403 拦截；管理员小程序登录与学生同形，返回 `{ user, sessionToken }`，网页端继续只回 Cookie。
- **管理写操作来源校验**：16 个 `/api/admin/*` 写处理器由 `requireSameOrigin` 换成 `requireMutationSource`（`src/http.ts`）。语义：请求带有效 Bearer 令牌即放行，否则退回同源校验。安全性论证：
  - 小程序令牌只存在微信本地存储，浏览器攻击者无法获得，跨站请求伪造无从发起；
  - 浏览器管理员走 Cookie，仍被同源校验拦截；
  - Cookie 与 Bearer 同时出现时 `getSession` 直接 401，不存在混合会话旁路。
- 管理 GET 接口（classes / students / status / cleanup-preview / assignments / image-links）原本就不校验来源，Bearer 可直接使用。

### 4.2 导航与守卫

- 管理员端为独立页面组 `pages/admin/*`，共享底部导航组件 `components/admin-nav`（任务 / 班级 / 我的），切换用 `wx.redirectTo`，管理页面组不入页面栈。
- `utils/admin-guard.js` 提供两个入口守卫：`ensureAdminSession`（无令牌回登录页，非管理员回学生首页）、`ensureStudentSession`（管理员误入学生页时送回管理首页）。
- 冷启动入口是学生首页 `pages/assignments/assignments`，其 `onShow` 检测管理员会话后分流到管理首页；登录页 `onLoad` / 提交成功后同样按角色分流。

### 4.3 复用与抽取

- 目标解析、题目草稿校验、北京时间日期工具（picker → ISO、默认明天 20:00、过去月份列表、确认文案）、字节与名单预览格式化，分别落在 `utils/admin-assignments.js`、`utils/admin-datetime.js`、`utils/admin-format.js`，均为纯函数并有单测。
- 图片查看复用学生端手法：`image-links` 拿签名 URL，`/api/` 代理路径经 `downloadImage` 物化到本地缓存，`wx.previewImage` 预览原图。
- Excel 上传复用 `utils/images.js` 的 `buildMultipart`（文件条目 `{name, filename, contentType, data}` 与图片同构），裸 `wx.request` 发送二进制表单 + Bearer。

### 4.4 关键交互约定

- 所有 JSON POST/PATCH 显式带 `content-type: application/json`；带 body 的 DELETE 用 `data: JSON.stringify(body)`（wx.request 对 DELETE 的对象序列化未定义，字符串行为确定）。
- 破坏性操作分级：普通确认（`wx.showModal`）→ 移除学生、删除班级、撤销/归档、重置密码；两次连续确认 → 永久删除归档作业、清空全部学生；打字确认（输入「删除 YYYY-MM」）→ 按月清理。
- 批阅保存带 `expectedVersion`；409（学生已重新提交）时提示并自动重新加载，取新版本号。
- 导入预览绑定创建它的会话令牌摘要、15 分钟有效、一次性消费；页面显示倒计时，404 时重置并提示重新预览。

## 5. 测试

- 后端（workers 池）：`test/miniprogram-auth-api.test.ts` 反转管理员登录断言并补充 CSRF 场景；`test/miniprogram-admin-api.test.ts` 全程无 Origin 头跑完整管理员 Bearer 旅程（班级、学生、导入、布置、批阅、状态流转、清理、登出）。
- 小程序：`test/miniprogram-admin-utils.miniprogram.test.js` 覆盖守卫与四个工具模块；`test/miniprogram-admin-pages.miniprogram.test.js` 用 registerPage 手柄覆盖全部管理页面与角色守卫。

## 6. 发布

后端无迁移：Cloudflare `npm run deploy`、CloudBase `tcb deploy` 直接发函数。小程序以 1.2.0 提审，版本描述注明新增管理员端。管理员密码继续由环境变量维护（两端一致），不进入代码库。
