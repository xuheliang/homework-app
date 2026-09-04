import { flushImageDeletionQueue } from "../index";
import { createCloudBaseEnvironment } from "./runtime";

export async function main(_event: unknown, context?: unknown): Promise<{ ok: true }> {
  await flushImageDeletionQueue(createCloudBaseEnvironment(context) as Env);
  return { ok: true };
}
