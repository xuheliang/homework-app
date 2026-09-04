import { flushImageDeletionQueue } from "../index";
import { createCloudBaseEnvironment } from "./runtime";

export async function main(): Promise<{ ok: true }> {
  await flushImageDeletionQueue(createCloudBaseEnvironment() as Env);
  return { ok: true };
}
