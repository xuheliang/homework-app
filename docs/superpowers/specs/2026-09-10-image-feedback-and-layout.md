# 图片批注与提交页布局重排（网页端 + 小程序端）

日期：2026-09-10
状态：已实现（本地验证通过，待部署）

## 背景

用户提出三点双端同步优化：

1. 学生提交页的照片上传入口在简答题之后，应移到简答题之前；
2. 老师只能写「总评」和「逐题批注」，缺少针对整组照片的「图片批注」；
3. 学生查看批注时总评位置靠上，应固定在页面最下方。

样式补充要求：照片相关的区块（题目图片、已提交图片、批注）要有白色背景聚合卡片，与简答题卡片一致，视觉上能一眼分组。

## 反馈模型（三表）

在原有两张反馈表之上新增第三张：

| 表 | 粒度 | 说明 |
|---|---|---|
| `submission_feedback` | 1 行 / 提交 | 总评 |
| `submission_answer_feedback` | 1 行 / 题 | 逐题批注 |
| `submission_image_feedback`（新） | 1 行 / 提交 | 图片批注，`submission_id` 主键 |

- 「无批注」沿用行缺失表示；`comment` CHECK 1–2000 字符（D1 `length()` / PG `char_length()`）。
- `reviewed_version` 版本快照 + `isStale` 派生逻辑不变：任一表有行即 `feedback` 非空；`reviewedVersion`/`updatedAt` 取三表综合。
- 保存仍是全量替换（先 DELETE 后条件 INSERT）+ 版本乐观锁：提交不含 `imageComment` 时图片批注被清空。
- `feedback_updated` 提醒由 `listReminderInputs` 对三表 UNION 的最大 `updated_at` 派生——纯图片批注也触发提醒。

迁移：D1 `migrations/0007_image_feedback.sql`；CloudBase `cloudbase/migrations/20260910000000_image_feedback.sql`（PG 建表 + `CREATE OR REPLACE` 重定义 `homework_submission_json` 与 `homework_classroom_operation`，`save_submission_feedback` 分支与 `list_reminder_inputs` 三表 UNION 同步更新；顶层 `homework_operation` 派发器无新操作名，不需重定义）。

API：`PUT /api/admin/submissions/:id/feedback` 接受可选 `imageComment`（非 string → 400「图片批注格式无效」；trim 后 > 2000 字符 → 400）。读路径经 `SubmissionFeedbackView.imageComment`（无则 `""`）透传。

## 网页端（public/）

学生卡（`.assignment-main`）自上而下：

1. **已提交内容面板**（`.form-panel.submitted-panel`）：照片 gallery + 图片批注（非空时 `.photo-feedback`）；
2. **表单**（`form.upload-zone.submission-form`）：
   - 选图面板（`.form-panel.upload-panel`）：label + file input + 进度 + 预览网格，**上移到简答题之前**，不再带提交按钮；
   - 简答题（`.question-answer-section.form-panel`）：每题 textarea 下追加 `.question-feedback`（老师逐题批注，非空时）；
   - 提交按钮独立 `.submit-row`；
3. **老师总评**（`.student-feedback`）置卡片最底部，只保留标题（stale 时「针对上一次提交」）+ 总评。

`.form-panel`（虚线墨色边框 + 纸色底）承担「白色卡片内的分区聚合」，照片 / 简答题 / 提交各自成组。

教师批阅弹窗（`renderStatusAnswers`）：提交含照片时表单顶部渲染 `name="imageComment"` textarea（预填 `feedback?.imageComment`，maxlength 2000，无 `data-question-id`，避免被逐题收集器误收）；`saveTeacherFeedback` PUT body 携带 `imageComment`。

## 小程序端（miniprogram/）

学生 `pages/assignment-detail/`：

```
作业要求卡（不变）
已提交内容卡（card：标题+第 N 版 + 缩略图 + 图片批注行）
上传作业图片卡（card：标题+计数+说明+网格；上移，提交按钮移出）
简答题题目卡（.question card + 逐题批注，不变）
提交按钮（独立）
老师总评卡（card，暖色底，页面最底部）
```

`load()` 增加 `hasFeedback` / `feedbackStale` / `imageComment` / `overallComment` 展示字段；提交逻辑零改动。

管理员 `pages/admin/review/`：缩略图九宫格之后、`wx:if="{{images.length}}"` 的图片批注 textarea（≤2000 校验「批注不能超过 2000 个字符」），PUT body `{ expectedVersion, overallComment, imageComment, questionComments }`。

## 兼容性

- 纯新增表，无数据回填；`imageComment` 对旧客户端是未知字段（老后端忽略、老前端不显示），先后端后前端部署无兼容风险。
- 老师端图片批注输入仅在提交含照片时渲染；学生端图片批注行仅在非空时渲染。

## 测试

- `test/feedback-api.test.ts`：完整批注读写、纯图片批注（`submission_feedback` 0 行 / 图片表 1 行）、全空白清空三表、2001 字符与非 string → 400。
- `test/reminder-api.test.ts`：纯图片批注产生 `feedback_updated`。
- `test/migration.test.ts` / `test/cloudbase-migration.test.ts`：新表 + 函数重定义断言。
- `test/miniprogram-admin-api.test.ts`：PUT 携带 imageComment 且响应回读。
- `test/assignment-ui.test.js`：源码顺序断言（submittedPanel < form < upload-panel < questions < submit-row < feedback）+ 教师弹窗收集断言。
- `test/student-feedback-layout.dom.test.js`（新）：happy-dom 三条布局断言（面板顺序、图片/逐题批注位置、底部总评分区）。
- `test/miniprogram-pages.miniprogram.test.js`：detail `load()` 映射（imageComment / overallComment / 逐题）。
- `test/miniprogram-admin-pages.miniprogram.test.js`：review 回填 + PUT payload 含 imageComment。
- `/tmp/admin_e2e.py` 本地 e2e 扩展：批阅带 imageComment、学生端 `/api/assignments` 读回、重交后批注替换、feedback_updated 提醒。
