import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addSubmissionDraftImage,
  completeSubmissionDraft,
  createAssignmentRecord,
  createOrResumeSubmissionDraft,
  expireSubmissionDrafts,
  insertStudents,
  listStudents,
  queuedImageKeys,
  removeSubmissionDraftImage,
  submissionDraftById,
} from "../src/repository";

const now = 1_800_000_000_000;

async function setup() {
  await insertStudents(env.DB, [{
    loginName: "zhangsan",
    displayName: "zhangsan",
  }], now);
  const student = (await listStudents(env.DB)).find((entry) => entry.loginName === "zhangsan")!;
  const assignment = await createAssignmentRecord(
    env.DB,
    "完成练习",
    now + 60_000,
    [student.id],
    [{ prompt: "写出方法", required: true, maxChars: 80 }],
  );
  return { student, assignment };
}

function draftId(suffix = "A") {
  return `draft_${suffix}_${"x".repeat(24)}`;
}

function key(suffix = "A") {
  return `key_${suffix}_${"y".repeat(24)}`;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM image_deletion_queue"),
    env.DB.prepare("DELETE FROM submission_drafts"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
});

describe("submission draft repository", () => {
  it("creates one active draft and resumes it for the same student assignment", async () => {
    const { student, assignment } = await setup();
    const first = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId(), studentId: student.id, assignmentId: assignment.id,
      createdAt: now, expiresAt: now + 86_400_000,
    });
    const resumed = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId("B"), studentId: student.id, assignmentId: assignment.id,
      createdAt: now + 1, expiresAt: now + 86_400_001,
    });

    expect(resumed.id).toBe(first.id);
    expect(resumed.images).toEqual([]);
  });

  it("adds images idempotently and isolates draft ownership", async () => {
    const { student, assignment } = await setup();
    await insertStudents(env.DB, [{ loginName: "lisi", displayName: "lisi" }], now);
    const other = (await listStudents(env.DB)).find((entry) => entry.loginName === "lisi")!;
    const draft = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId(), studentId: student.id, assignmentId: assignment.id,
      createdAt: now, expiresAt: now + 86_400_000,
    });
    const input = {
      draftId: draft.id,
      studentId: student.id,
      uploadKey: key(),
      position: 0,
      objectKey: "drafts/original.png",
      contentType: "image/png",
      fileSize: 100,
      thumbnailObjectKey: "drafts/thumb.jpg",
      thumbnailSize: 20,
      createdAt: now,
    };

    const first = await addSubmissionDraftImage(env.DB, input);
    const repeated = await addSubmissionDraftImage(env.DB, input);

    expect(repeated).toEqual(first);
    expect((await submissionDraftById(env.DB, draft.id, student.id))?.images).toHaveLength(1);
    expect(await submissionDraftById(env.DB, draft.id, other.id)).toBeNull();
  });

  it("removes a draft image and returns both private object keys", async () => {
    const { student, assignment } = await setup();
    const draft = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId(), studentId: student.id, assignmentId: assignment.id,
      createdAt: now, expiresAt: now + 86_400_000,
    });
    const image = await addSubmissionDraftImage(env.DB, {
      draftId: draft.id, studentId: student.id, uploadKey: key(), position: 0,
      objectKey: "drafts/original.png", contentType: "image/png", fileSize: 100,
      thumbnailObjectKey: "drafts/thumb.jpg", thumbnailSize: 20, createdAt: now,
    });

    await expect(removeSubmissionDraftImage(env.DB, {
      draftId: draft.id, studentId: student.id, imageId: image.id, removedAt: now + 1,
    })).resolves.toEqual(["drafts/original.png", "drafts/thumb.jpg"]);
    expect((await submissionDraftById(env.DB, draft.id, student.id))?.images).toEqual([]);
  });

  it("atomically completes a draft and makes completion retries idempotent", async () => {
    const { student, assignment } = await setup();
    const questionId = assignment.questions[0].id;
    const draft = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId(), studentId: student.id, assignmentId: assignment.id,
      createdAt: now, expiresAt: now + 86_400_000,
    });
    await addSubmissionDraftImage(env.DB, {
      draftId: draft.id, studentId: student.id, uploadKey: key(), position: 0,
      objectKey: "drafts/original.png", contentType: "image/png", fileSize: 100,
      thumbnailObjectKey: "drafts/thumb.jpg", thumbnailSize: 20, createdAt: now,
    });
    const input = {
      draftId: draft.id,
      studentId: student.id,
      completionKey: key("complete"),
      answers: [{ questionId, answer: "列式计算" }],
      submittedAt: now + 2,
    };

    const first = await completeSubmissionDraft(env.DB, input);
    const retried = await completeSubmissionDraft(env.DB, input);

    expect(first.version).toBe(1);
    expect(retried.id).toBe(first.id);
    expect(retried.version).toBe(1);
    expect(retried.images).toMatchObject([{ objectKey: "drafts/original.png", position: 0 }]);
    expect(retried.answers).toEqual([{ questionId, answer: "列式计算", updatedAt: now + 2 }]);
  });

  it("expires active drafts and queues both image variants", async () => {
    const { student, assignment } = await setup();
    const draft = await createOrResumeSubmissionDraft(env.DB, {
      id: draftId(), studentId: student.id, assignmentId: assignment.id,
      createdAt: now, expiresAt: now + 10,
    });
    await addSubmissionDraftImage(env.DB, {
      draftId: draft.id, studentId: student.id, uploadKey: key(), position: 0,
      objectKey: "drafts/expired.png", contentType: "image/png", fileSize: 100,
      thumbnailObjectKey: "drafts/expired-thumb.jpg", thumbnailSize: 20, createdAt: now,
    });

    await expect(expireSubmissionDrafts(env.DB, now + 11, 10)).resolves.toEqual([
      "drafts/expired.png",
      "drafts/expired-thumb.jpg",
    ]);
    expect(await queuedImageKeys(env.DB)).toEqual([
      "drafts/expired-thumb.jpg",
      "drafts/expired.png",
    ]);
    expect(await submissionDraftById(env.DB, draft.id, student.id)).toBeNull();
  });
});
