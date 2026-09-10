import { MAX_IMAGES } from "./classroom-domain";
import { ApiError } from "./http";

export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;

export function draftExpiresAt(createdAt: number): number {
  return createdAt + DRAFT_LIFETIME_MS;
}

function parseOpaqueIdentifier(value: unknown, message: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{20,80}$/.test(value)) {
    throw new ApiError(400, message);
  }
  return value;
}

export function parseDraftId(value: unknown): string {
  return parseOpaqueIdentifier(value, "草稿编号无效");
}

export function parseIdempotencyKey(value: unknown, label: string): string {
  return parseOpaqueIdentifier(value, `${label}无效`);
}

export function validateDraftImagePositions(value: number[]): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_IMAGES) {
    throw new ApiError(400, "草稿图片无效");
  }
  const positions = new Set<number>();
  for (const position of value) {
    if (!Number.isInteger(position) || position < 0 || position > MAX_IMAGES - 1 || positions.has(position)) {
      throw new ApiError(400, "草稿图片无效");
    }
    positions.add(position);
  }
  return [...positions].sort((first, second) => first - second);
}
