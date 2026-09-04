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

  it("normalizes the CloudBase function proxy's empty-object representation of SQL null", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    const database = createCloudBaseDatabase({ rpc }, "server-only-secret");

    await expect(database.call("submission_image_by_id", { imageId: 999 })).resolves.toBeNull();
  });

  it.each([
    [null, null],
    ["DELETED", "DELETED"],
    [[{ id: 1 }], [{ id: 1 }]],
    [{ id: 1 }, { id: 1 }],
  ])("unwraps the RPC result envelope for %j", async (value, expected) => {
    const rpc = vi.fn().mockResolvedValue({
      data: { __homework_rpc_result: value },
      error: null,
    });
    const database = createCloudBaseDatabase({ rpc }, "server-only-secret");

    await expect(database.call("test_operation")).resolves.toEqual(expected);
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
