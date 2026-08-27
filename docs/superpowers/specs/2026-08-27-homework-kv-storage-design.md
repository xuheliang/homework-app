# 作业截图从 R2 切换到 Workers KV 设计

## 背景与决策

Cloudflare 账户在首次启用 R2 时要求绑定付款方式。为了在不绑定付款方式的前提下完成部署，截图存储从私有 R2 存储桶切换为 Workers KV 命名空间。D1、Worker API、登录模型和前端保持不变。

选择 KV 的理由：

- Workers 免费计划包含 KV；免费额度为 1 GB 存储、每天 1000 次写入和 100000 次读取，满足不足 100 人的小班使用。
- KV 单值上限为 25 MiB，高于系统现有的单张截图 8 MiB 限制。
- 当前实现每次提交都会生成随机新对象键，不会覆盖同一 KV 键，规避同键写入频率限制，也减少旧缓存影响。

不选择的方案：

- 继续使用 R2：需要用户不希望提供的付款方式。
- 把图片二进制写入 D1：会放大数据库、备份和查询压力，并不适合 8 MiB 截图。

## 组件与绑定

- `SUBMISSIONS` 的 Worker 绑定类型从 `R2Bucket` 改为 `KVNamespace`。
- `wrangler.jsonc` 删除 `r2_buckets`，新增 `kv_namespaces`，绑定名仍为 `SUBMISSIONS`，避免影响业务层命名。
- D1 的 `submissions.object_key` 继续保存随机 KV 键；表结构不变，不新增迁移。
- KV 值只保存图片二进制。图片类型和大小继续由 D1 的 `content_type`、`file_size` 字段记录。

## 数据流

### 首次提交和重新提交

1. Worker 完成学生、作业目标、图片类型和 8 MiB 大小验证。
2. 生成新的随机 KV 键，并把图片 `ArrayBuffer` 写入 KV。
3. 更新 D1 最新提交记录，使 `object_key` 指向新 KV 键。
4. 如果 D1 更新失败，删除刚写入的 KV 键。
5. 如果是重新提交，D1 更新成功后删除旧 KV 键。

因为每次使用新键，重新提交不会读取同键的旧缓存。KV 在其他地区仍可能对首次出现的新键存在短暂传播延迟；图片接口在暂时读取不到时返回 404，用户稍后刷新即可。

### 私有读取

1. 图片仍通过 `GET /api/submissions/:id/image` 访问，不公开 KV URL。
2. Worker 先从 D1 读取提交所有者，再验证当前会话是管理员或该学生。
3. 通过 KV `get(key, "arrayBuffer")` 读取图片，并使用 D1 中的内容类型和大小返回。
4. 响应继续设置 `Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`。

### 删除

KV 不支持一次调用删除多个键。删除单个学生或清空名单时，对查询到的键执行受控的 `Promise.all` 单键删除，然后删除 D1 学生记录。当前最多 100 名学生，数量在安全范围内。

## 测试策略

- Miniflare 测试绑定从 R2 改为 KV。
- 保留现有上传、重新提交、迟交、权限读取、旧对象删除和学生清理测试。
- 新增一个存储契约测试，明确 `SUBMISSIONS` 使用 KV 的 `get(key, "arrayBuffer")` 语义，确保配置未意外回退到 R2。
- 运行 TypeScript 检查和全部 Worker 集成测试。

## 部署与回滚

1. 使用 Wrangler 创建 KV 命名空间并将真实命名空间 ID 写入 `wrangler.jsonc`。
2. 设置 `ADMIN_PASSWORD` Worker Secret。
3. 部署 Worker，并用公网 HTTPS 地址完成管理员登录、学生登录、截图提交与私有读取验证。

当前没有生产 R2 数据，因此不需要数据迁移。如果以后决定启用 R2，可恢复 R2 绑定并把存储适配代码切回 R2；D1 表结构和 API 无需变化。
