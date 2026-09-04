import type { CloudBaseDatabase } from "../platform";

export interface CloudBaseRpcClient {
  rpc(
    functionName: string,
    parameters: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message?: string } | null }>;
}

export function createCloudBaseDatabase(
  rdb: CloudBaseRpcClient,
  rpcSecret: string,
): CloudBaseDatabase {
  return {
    kind: "cloudbase",
    async call<T>(operation: string, payload: Record<string, unknown> = {}): Promise<T> {
      const { data, error } = await rdb.rpc("homework_operation", {
        p_operation: operation,
        p_payload: payload,
        p_secret: rpcSecret,
      });
      if (error) {
        throw new Error(
          `CloudBase database operation failed: ${error.message ?? "unknown database error"}`,
        );
      }
      return data as T;
    },
  };
}
