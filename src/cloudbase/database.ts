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
      if (
        data !== null
        && typeof data === "object"
        && !Array.isArray(data)
        && Object.prototype.hasOwnProperty.call(data, "__homework_rpc_result")
      ) {
        return (data as { __homework_rpc_result: T }).__homework_rpc_result;
      }
      // CloudBase's Event-function HTTP proxy serializes a SQL JSON null as
      // an empty object. No homework RPC returns a legitimate empty object,
      // so restore the database null before repository-level not-found checks.
      if (
        data !== null
        && typeof data === "object"
        && !Array.isArray(data)
        && Object.keys(data).length === 0
      ) {
        return null as T;
      }
      return data as T;
    },
  };
}
