const TABS = {
  home: "/pages/admin/home/home",
  students: "/pages/admin/students/students",
  profile: "/pages/admin/profile/profile",
};

Component({
  properties: { active: String },
  methods: {
    go(event) {
      const key = event.currentTarget.dataset.key;
      const url = TABS[key];
      // redirectTo 保持管理端页面组不入栈，当前页被直接替换。
      if (url && key !== this.data.active) wx.redirectTo({ url });
    },
  },
});
