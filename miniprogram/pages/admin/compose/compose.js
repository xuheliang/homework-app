const { ensureAdminSession } = require("../../../utils/admin-guard");
const { answerLength } = require("../../../utils/forms");
const {
  resolveAssignmentTargets,
  resolvedStudentCount,
  validateQuestionDrafts,
} = require("../../../utils/admin-assignments");
const { pickerToIso, tomorrowEveningBeijing } = require("../../../utils/admin-datetime");

const JSON_HEADER = { "content-type": "application/json" };

Page({
  data: {
    content: "",
    dueDate: "",
    dueTime: "",
    classes: [],
    selectedClassIds: [],
    groups: [],
    students: [],
    questions: [],
    targetCount: 0,
    submitting: false,
    loading: true,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (!this.loaded) {
      this.loaded = true;
      this.load();
    }
  },

  async load() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      const [classResult, studentResult] = await Promise.all([
        api.request({ path: "/api/admin/classes" }),
        api.request({ path: "/api/admin/students" }),
      ]);
      const classes = classResult.classes || [];
      const students = (studentResult.students || []).map((student) => ({
        ...student,
        checked: false,
      }));
      const evening = tomorrowEveningBeijing();
      this.setData({
        classes: this.decorateClasses(classes, []),
        students,
        dueDate: evening.date,
        dueTime: evening.time,
        loading: false,
      });
      this.rebuildGroups();
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  decorateClasses(classes, selectedClassIds) {
    return classes.map((item) => ({ ...item, selected: selectedClassIds.includes(item.id) }));
  },

  rebuildGroups() {
    const { students, classes, selectedClassIds, content } = this.data;
    const byClass = new Map();
    const unassigned = [];
    for (const student of students) {
      const entry = { ...student };
      if (student.classId === null || student.classId === undefined) {
        unassigned.push(entry);
      } else {
        const list = byClass.get(student.classId) || [];
        list.push(entry);
        byClass.set(student.classId, list);
      }
    }
    const toGroup = (item) => {
      const list = byClass.get(item.id) || [];
      return { key: String(item.id), label: `${item.name} · ${list.length} 人`, students: list };
    };
    // 选中的班级排到最前，避免老师在长名单里往下翻找。
    const selected = classes.filter((item) => selectedClassIds.includes(item.id));
    const rest = classes.filter((item) => !selectedClassIds.includes(item.id));
    const groups = [
      ...selected.map(toGroup),
      ...(unassigned.length ? [{ key: "unassigned", label: `未分组 · ${unassigned.length} 人`, students: unassigned }] : []),
      ...rest.map(toGroup),
    ];
    this.setData({
      groups,
      selectedClassIds,
      // 内容输入不受分组重建影响，显式保留。
      content,
    });
    this.recount();
  },

  recount() {
    const { students, selectedClassIds } = this.data;
    const checkedIds = students.filter((student) => student.checked).map((student) => student.id);
    this.setData({
      targetCount: resolvedStudentCount(students, selectedClassIds, checkedIds),
    });
  },

  onContentInput(event) {
    this.setData({ content: event.detail.value, error: "" });
  },

  onDueDate(event) {
    this.setData({ dueDate: event.detail.value });
  },

  onDueTime(event) {
    this.setData({ dueTime: event.detail.value });
  },

  toggleClass(event) {
    const classId = Number(event.currentTarget.dataset.id);
    const selected = this.data.selectedClassIds;
    const nowSelected = !selected.includes(classId);
    const selectedClassIds = nowSelected
      ? [...selected, classId]
      : selected.filter((item) => item !== classId);
    this.setData({
      selectedClassIds,
      // WXML 不支持在绑定里调用 indexOf，选中态必须预计算到数据上。
      classes: this.decorateClasses(this.data.classes, selectedClassIds),
      // 与网页端一致：点选班级自动勾选全班学生，取消班级则整班取消勾选；
      // 否则未勾选的班级成员会被解析为 exclude，导致按班布置发给零个学生。
      students: this.data.students.map((student) => (
        student.classId === classId ? { ...student, checked: nowSelected } : student
      )),
    });
    this.rebuildGroups();
  },

  toggleStudent(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    this.setData({
      students: this.data.students.map((student) => (
        student.id === studentId ? { ...student, checked: !student.checked } : student
      )),
    });
    this.rebuildGroups();
  },

  toggleAllStudents() {
    const allChecked = this.data.students.every((student) => student.checked);
    this.setData({
      students: this.data.students.map((student) => ({ ...student, checked: !allChecked })),
    });
    this.rebuildGroups();
  },

  addQuestion() {
    if (this.data.questions.length >= 20) {
      this.setData({ error: "简答题不能超过 20 道" });
      return;
    }
    this.setData({
      questions: [...this.data.questions, { prompt: "", required: true, maxChars: 200 }],
      error: "",
    });
  },

  removeQuestion(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ questions: this.data.questions.filter((_, position) => position !== index) });
  },

  onQuestionInput(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, prompt: event.detail.value } : question
      )),
      error: "",
    });
  },

  onMaxCharsInput(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, maxChars: event.detail.value } : question
      )),
      error: "",
    });
  },

  onRequiredChange(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, required: event.detail.value } : question
      )),
    });
  },

  async submit() {
    if (this.data.submitting) return;
    const content = this.data.content.trim();
    if (answerLength(content) < 1 || answerLength(content) > 500) {
      this.setData({ error: "作业内容需为 1–500 个字符" });
      return;
    }
    if (!this.data.dueDate || !this.data.dueTime) {
      this.setData({ error: "请选择完成时间" });
      return;
    }
    const questions = this.data.questions.map((question) => ({
      prompt: question.prompt,
      required: Boolean(question.required),
      maxChars: Number(question.maxChars),
    }));
    const validation = validateQuestionDrafts(questions);
    if (!validation.valid) {
      this.setData({ error: validation.message });
      return;
    }
    const { students, selectedClassIds } = this.data;
    const checkedIds = students.filter((student) => student.checked).map((student) => student.id);
    if (!selectedClassIds.length && !checkedIds.length) {
      this.setData({ error: "请至少选择一个班级或一名学生" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ submitting: true, error: "" });
    try {
      await api.request({
        path: "/api/admin/assignments",
        method: "POST",
        data: {
          content,
          dueAt: pickerToIso(this.data.dueDate, this.data.dueTime),
          questions,
          ...resolveAssignmentTargets(students, selectedClassIds, checkedIds),
        },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "success", title: "作业已发布" });
      setTimeout(() => wx.navigateBack(), 700);
    } catch (error) {
      this.setData({ submitting: false, error: error.message });
    }
  },
});
