import { describe, expect, it } from "vitest";
import appSource from "../public/app.js?raw";

describe("login form handling", () => {
  it("keeps the submitted form before awaiting the login request", () => {
    const handler = appSource.match(
      /\$\("#login-form"\)\.addEventListener\("submit", async \(event\) => \{[\s\S]*?\n\}\);/,
    )?.[0];

    expect(handler).toBeDefined();
    expect(handler).toContain("const loginForm = event.currentTarget;");
    expect(handler!.indexOf("const loginForm = event.currentTarget;")).toBeLessThan(
      handler!.indexOf("await api"),
    );
    expect(handler).toContain("loginForm.reset();");
    expect(handler).not.toContain("event.currentTarget.reset();");
  });
});

describe("submission form handling", () => {
  it("posts repeated images fields for selected screenshots", () => {
    expect(appSource).toContain('name="images"');
    expect(appSource).toContain("multiple");
    expect(appSource).toContain('data.append("images", file);');
  });
});
