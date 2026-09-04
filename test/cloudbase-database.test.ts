import { describe, expect, it, vi } from "vitest";
import { createCloudBaseDatabase } from "../src/cloudbase/database";

describe("CloudBase database adapter", () => {
  it("dispatches a whitelisted operation through the PostgreSQL RPC", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ id: 1 }], error: null });
    const database = createCloudBaseDatabase({ rpc }, "server-only-secret");

    await expect(database.call("list_students")).resolves.toEqual([{ id: 1 }]);
    expect(rpc).toHaveBeenCalledWith("homework_operation", {
      p_operation: "list_students",
      p_payload: {},
      p_secret: "server-only-secret",
    });
  });

  it("forwards payloads without changing their values", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { deleted: true }, error: null });
    const database = createCloudBaseDatabase({ rpc }, "server-only-secret");

    await database.call("delete_student", { studentId: 42 });

    expect(rpc).toHaveBeenCalledWith("homework_operation", {
      p_operation: "delete_student",
      p_payload: { studentId: 42 },
      p_secret: "server-only-secret",
    });
  });

  it("normalizes SDK errors", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "database unavailable" },
    });
    const database = createCloudBaseDatabase({ rpc }, "server-only-secret");

    await expect(database.call("list_students")).rejects.toThrow(
      "CloudBase database operation failed: database unavailable",
    );
  });
});
