# 作业附件（2026-09-11）

教师布置作业时可附加图片和 PDF；学生端图片点击查看、PDF 下载保存（小程序 `wx.openDocument`，网页 `<a download>`）。

## 设计

- **暂存上传 + 发布认领**：`POST /api/admin/attachment-uploads`（multipart，uploadKey 幂等）写入 `assignment_attachments`（assignment_id NULL、24h 过期）；发布时 `attachmentUploadKeys` 在 create_assignment 同一事务内认领，数量/总量（≤9 个、≤40 MiB）不符即整体回滚。24h 未认领由定时任务清扫行 + 对象。
- **资源点控制**：不生成缩略图（文件列表 UI）；元数据随作业列表下发、下载链接按需走 `GET /api/assignments/:id/attachment-links`（COS 签名直链，≤50/批，失败回退鉴权代理 `/api/attachments/:id`）；小程序端图片/PDF 下载均本地缓存（imgcache_/filecache_）。
- **权限**：代理与链接端点要求管理员或该作业 targets 学生；暂存附件仅管理员可读。
- **清理**：月度清理统计含附件数与字节；归档删除/月度删除把附件对象键入 image_deletion_queue。

## 迁移

- D1：`migrations/0010_assignment_attachments.sql`
- CloudBase：`cloudbase/migrations/20260913000000_assignment_attachments.sql`（新 `homework_attachment_operation` 分支函数 5 op + dispatcher IN-list + `homework_assignment_json` 增 attachments + `create_assignment` 认领 + 清理分支）

## 注意事项

- 小程序 `wx.downloadFile`/`wx.request` 下载走同一 API 域名；若 PDF 打开失败，检查 mp.weixin.qq.com 的 downloadFile 合法域名配置。
- 已发布作业不可追加附件（与现有「发布即不可改」一致）。
