# 学生密保问题与自助重置密码设计

## 背景

学生改密后如果忘记密码，此前只能找老师重置。为学生提供基于密保问题的自助找回能力，覆盖网页端与小程序端。

## 目标

- 固定两道密保问题：`1 = 爸爸的名字`，`2 = 妈妈的名字`，学生选择一道作答。
- 学生修改密码时设置密保：从未设置过则必填；已设置则默认保留，可选择更换题目并重填答案。
- 登录页提供"忘记密码"入口：输入姓名 → 展示密保问题 → 答案校验通过 → 密码重置为 `1234`，并撤销该学生的全部会话。
- 答案校验与密码一致使用 PBKDF2-HMAC-SHA256（600,000 次迭代加盐）。
- 管理员账号不参与密保流程；老师重置密码（回到 `1234`）保留密保设置不变。

## 非目标

- 不允许自定义密保问题或设置多道密保。
- 不做防爆破限流：答案空间有限且老师可随时重置，与现有各接口的限流策略保持一致。
- 不提供"忘记密保答案"的自助找回，仍走老师重置。

## 数据模型

- D1：`students` 增加 `security_question INTEGER CHECK (IN (1,2))` 与 `security_answer_hash TEXT`（`migrations/0006_security_questions.sql`）。
- CloudBase PostgreSQL：同样增加两列，并加配对约束 `CHECK ((security_question IS NULL) = (security_answer_hash IS NULL))`；SQLite 的 `ADD COLUMN` 不支持跨列 CHECK，该不变式在 D1 侧由写入路径保证。
- 密题为空表示从未设置；题目与答案摘要总是同时写入、同时保留。

## 接口

- `PATCH /api/me/password`：请求体新增可选 `securityQuestion: { questionId, answer }`。学生没有密保时必须提供（`请先设置密保问题和答案`）；已设置时不传表示保留，传入表示更换。答案归一化（去首尾空格、压缩连续空格、转小写）后以 PBKDF2 摘要落库，写入与密码修改、撤销其他会话在同一原子操作内完成。
- `POST /api/password-reset/question`：请求 `{ name }`，返回 `{ hasSecurityQuestion: true, question: { id, label } }` 或统一的 `{ hasSecurityQuestion: false }`。姓名无效返回 `姓名格式无效`；未知姓名、管理员、未设置密保一律返回相同响应，不泄露账号是否存在。
- `POST /api/password-reset/confirm`：请求 `{ name, answer }`。答案先做与查询接口相同的归一化；格式非法与答案错误统一返回 `密保答案不正确`；无法确认密保时返回 `未设置密保问题，请联系老师重置`。重置成功返回 204。

## 云函数 RPC

`cloudbase/migrations/20260908000000_security_questions.sql` 扩展 `homework_password_operation`：

- `student_credentials_by_login` / `student_credentials_by_id` 返回值补充密保两列。
- `change_student_password` 通过 `COALESCE` 可选写入密保，比较一律使用 `IS NOT DISTINCT FROM`。
- 新增 `student_security_question_by_login`（仅返回已设置密保的学生）与 `reset_student_password_by_answer`（以答案摘要作为 compare-and-set 依据，成功后清空密码摘要并删除全部会话）。

重置验证的两步走（读取摘要 → JS 内 PBKDF2 校验 → 写回）存在并发窗口，通过 `reset_student_password_by_answer` 以验证时的摘要值作为 CAS 条件封闭：学生在校验期间更换密保会使旧验证失效，重置被拒绝。

## 前端

- 网页端：`#password-form` 增加密保选择与答案输入（未设置必填、已设置可选）；登录页新增"忘记密码"按钮与两步式 `#password-reset-dialog`。
- 小程序端：`profile` 页密保区复用 picker；新增 `pages/reset-password` 页面，两步流程（姓名 → 密题 → 答案 → 成功提示），成功后停留展示结果页，由用户点"返回登录"。

## 安全与边界

- 恒定时间比较、答案摘要不出现在日志或响应中。
- 查询与确认接口对"账号不存在 / 未设置密保 / 管理员"返回统一的封闭响应。
- 答案归一化忽略大小写与首尾空格，长度 1 至 20 个字符（按 Unicode 码点计）。
