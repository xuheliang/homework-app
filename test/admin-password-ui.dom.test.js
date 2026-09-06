import { Window } from "happy-dom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import indexSource from "../public/index.html?raw";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function waitFor(check, message = "condition") {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${message}`);
}

describe("teacher password reset control", () => {
  const originalGlobals = new Map();
  const confirmations = [];
  let window;
  let resetRequest;
  let resetCalls = 0;
  let resetBody;

  beforeAll(async () => {
    window = new Window({ url: "https://homework.test/" });
    window.document.write(indexSource);
    for (const name of ["window", "document", "File", "Blob", "FormData", "URL", "confirm", "fetch"]) {
      originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: window },
      document: { configurable: true, value: window.document },
      File: { configurable: true, value: window.File },
      Blob: { configurable: true, value: window.Blob },
      FormData: { configurable: true, value: window.FormData },
      URL: { configurable: true, value: window.URL },
      confirm: {
        configurable: true,
        value: (message) => { confirmations.push(message); return true; },
      },
      fetch: {
        configurable: true,
        value: async (path, options = {}) => {
          if (path === "/api/me") return json({ user: { role: "admin", name: "zouzou" } });
          if (path === "/api/admin/students") {
            return json({ students: [{ id: 7, loginName: "lisi", displayName: "李四", createdAt: 1 }] });
          }
          if (path === "/api/admin/classes") return json({ classes: [], unassignedCount: 1 });
          if (path === "/api/assignments") return json({ assignments: [] });
          if (path === "/api/admin/students/7/reset-password" && options.method === "POST") {
            resetCalls += 1;
            resetBody = JSON.parse(options.body);
            return resetRequest.promise;
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      },
    });
    await import("../public/app.js?admin-password-ui");
    await waitFor(() => window.document.querySelector(".reset-student-password"), "reset button");
  });

  afterAll(() => {
    window.close();
    for (const [name, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  it("confirms and performs only one reset request", async () => {
    resetRequest = deferred();
    const button = window.document.querySelector(".reset-student-password");
    button.click();
    button.click();
    await waitFor(() => resetCalls === 1, "reset request");

    expect(confirmations.at(-1)).toContain("1234");
    expect(resetCalls).toBe(1);
    expect(resetBody).toEqual({ confirm: "RESET_STUDENT_PASSWORD" });
    expect(button.disabled).toBe(true);

    resetRequest.resolve(new Response(null, { status: 204 }));
    await waitFor(() => window.document.querySelector("#toast").textContent.includes("密码已重置"), "reset completion");
    expect(window.document.querySelector(".reset-student-password").disabled).toBe(false);
    expect(window.document.querySelector("#toast").textContent).toContain("密码已重置为 1234");
  });
});
