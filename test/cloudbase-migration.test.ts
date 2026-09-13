import { describe, expect, it } from "vitest";
import sql from "../cloudbase/migrations/20260904000000_homework_schema.sql?raw";
import securitySql from "../cloudbase/migrations/20260904001000_secure_rpc_gateway.sql?raw";
import envelopeSql from "../cloudbase/migrations/20260904002000_rpc_result_envelope.sql?raw";
import passwordSql from "../cloudbase/migrations/20260905000000_student_passwords.sql?raw";
import classroomSql from "../cloudbase/migrations/20260906000000_classroom_workflows.sql?raw";
import draftSql from "../cloudbase/migrations/20260907000000_submission_drafts.sql?raw";
import securityQuestionsSql from "../cloudbase/migrations/20260908000000_security_questions.sql?raw";
import imageFeedbackSql from "../cloudbase/migrations/20260910000000_image_feedback.sql?raw";
import adminCredentialsSql from "../cloudbase/migrations/20260911000000_admin_credentials.sql?raw";
import widenPositionSql from "../cloudbase/migrations/20260912000000_widen_image_position.sql?raw";
import attachmentsSql from "../cloudbase/migrations/20260913000000_assignment_attachments.sql?raw";
import assignmentRetargetSql from "../cloudbase/migrations/20260915000000_assignment_retarget.sql?raw";
import publishedAssignmentEditSql from "../cloudbase/migrations/20260916000000_published_assignment_edit.sql?raw";
import publishedAssignmentDispatcherFixSql from "../cloudbase/migrations/20260917000000_fix_published_edit_dispatcher.sql?raw";

describe("CloudBase PostgreSQL migration", () => {
  it("creates the complete homework schema", () => {
    for (const table of [
      "students",
      "assignments",
      "assignment_targets",
      "submissions",
      "sessions",
      "submission_images",
      "image_deletion_queue",
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE(?: IF NOT EXISTS)? ${table}\\b`, "i"));
    }
    expect(sql).toContain("ON DELETE CASCADE");
    expect(sql).toContain("idx_image_deletion_queue_queued");
  });

  it("creates a private image-only bucket", () => {
    expect(sql).toContain("INSERT INTO storage.buckets");
    expect(sql).toContain("'homework-submissions'");
    expect(sql).toMatch(/false\s*,\s*8\s*\*\s*1024\s*\*\s*1024/i);
    for (const mime of ["image/jpeg", "image/png", "image/webp", "image/gif"]) {
      expect(sql).toContain(`'${mime}'`);
    }
  });

  it("exposes only a fixed invoker-secured RPC operation whitelist", () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION homework_operation\s*\(/i);
    expect(sql).toMatch(/SECURITY INVOKER/i);
    expect(sql).toMatch(/CASE p_operation/i);
    for (const operation of [
      "find_active_student", "create_session", "get_session", "delete_session",
      "list_students", "insert_students", "delete_student", "clear_students",
      "queued_image_keys", "discard_referenced_queued_image_keys",
      "queue_image_deletion_keys", "mark_image_deletes_succeeded",
      "mark_image_deletes_failed", "create_assignment", "list_admin_assignments",
      "list_student_assignments", "assignment_status", "update_assignment",
      "transition_assignment", "delete_archived_assignment", "target_assignment",
      "existing_submission", "save_submission_with_images", "submission_by_id",
      "submission_image_by_id",
    ]) {
      expect(sql).toContain(`WHEN '${operation}'`);
    }
    expect(sql).toMatch(/ELSE\s+RAISE EXCEPTION/i);
    expect(sql).toMatch(/REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated/i);
  });
});

describe("CloudBase RPC security gateway", () => {
  it("guards the definer wrapper with a server-only secret", () => {
    expect(securitySql).toContain("CREATE TABLE homework_runtime_config");
    expect(securitySql).toMatch(/homework_operation\s*\(\s*p_operation TEXT,\s*p_payload JSONB,\s*p_secret TEXT/is);
    expect(securitySql).toContain("SECURITY DEFINER");
    expect(securitySql).toContain("INVALID_RPC_SECRET");
    expect(securitySql).toMatch(/RETURN public\.homework_operation\(p_operation, p_payload\)/i);
    expect(securitySql).toMatch(/GRANT EXECUTE ON FUNCTION homework_operation\(TEXT, JSONB, TEXT\) TO PUBLIC/i);
  });

  it("wraps every RPC result so CloudBase preserves nulls and scalar strings", () => {
    expect(envelopeSql).toMatch(/jsonb_build_object\s*\(\s*'__homework_rpc_result'/i);
    expect(envelopeSql).toMatch(/public\.homework_operation\(p_operation, p_payload\)/i);
    expect(envelopeSql).toContain("SECURITY DEFINER");
  });
});

describe("CloudBase student password migration", () => {
  it("adds nullable credentials and routes only explicit password operations", () => {
    expect(passwordSql).toMatch(/ALTER TABLE students\s+ADD COLUMN IF NOT EXISTS password_hash TEXT/i);
    expect(passwordSql).toMatch(/CREATE OR REPLACE FUNCTION homework_password_operation/i);
    for (const operation of [
      "student_credentials_by_login",
      "student_credentials_by_id",
      "change_student_password",
      "reset_student_password",
    ]) {
      expect(passwordSql).toContain(`WHEN '${operation}'`);
    }
    expect(passwordSql).toMatch(/p_operation IN\s*\([\s\S]*'change_student_password'[\s\S]*\)/i);
    expect(passwordSql).toMatch(/'__homework_rpc_result'/i);
    expect(passwordSql).toMatch(/REVOKE ALL ON FUNCTION homework_password_operation\(TEXT, JSONB\)/i);
  });
});

describe("CloudBase classroom workflows migration", () => {
  it("creates the classroom workflow schema and twelve-image metadata", () => {
    for (const table of [
      "classes",
      "assignment_questions",
      "submission_answers",
      "submission_feedback",
      "submission_answer_feedback",
      "student_reminder_reads",
      "student_import_previews",
    ]) {
      expect(classroomSql).toMatch(new RegExp(`CREATE TABLE ${table}\\b`, "i"));
    }
    expect(classroomSql).toMatch(/ADD COLUMN IF NOT EXISTS class_id BIGINT/i);
    expect(classroomSql).toMatch(/position BETWEEN 0 AND 11/i);
    expect(classroomSql).toContain("thumbnail_key");
    expect(classroomSql).toContain("thumbnail_size");
    expect(classroomSql).toContain("preview_monthly_cleanup");
    expect(classroomSql).toContain("delete_monthly_assignments");
  });

  it("routes class persistence and snapshot publishing through the secured RPC", () => {
    expect(classroomSql).toMatch(/CREATE OR REPLACE FUNCTION homework_classroom_operation/i);
    for (const operation of [
      "list_classes",
      "create_class",
      "rename_class",
      "delete_class",
      "move_student_to_class",
      "search_students",
      "resolve_assignment_targets",
      "create_assignment",
      "assignment_status",
      "save_student_import_preview",
      "student_import_preview",
      "consume_student_import_preview",
      "delete_expired_student_import_previews",
    ]) {
      expect(classroomSql).toContain(`'${operation}'`);
    }
    expect(classroomSql).toMatch(/class_id_at_publish[\s\S]*s\.class_id/i);
    expect(classroomSql).toMatch(/CREATE OR REPLACE FUNCTION homework_assignment_json/i);
    expect(classroomSql).toMatch(/jsonb_array_elements\(COALESCE\(p_payload->'questions'/i);
    expect(classroomSql).toMatch(/jsonb_array_length\(p_payload->'images'\) NOT BETWEEN 1 AND 12/i);
    expect(classroomSql).toMatch(/INSERT INTO submission_answers/i);
    expect(classroomSql).toMatch(/'answers', COALESCE/i);
    expect(classroomSql).toContain("'save_submission_feedback'");
    expect(classroomSql).toMatch(/'isStale'[\s\S]*s\.version/i);
    for (const operation of ["list_reminder_inputs", "list_reminder_reads", "mark_reminder_read"]) {
      expect(classroomSql).toContain(`'${operation}'`);
    }
    expect(classroomSql).toContain("homework_classroom_operation(p_operation, p_payload)");
    expect(classroomSql).toContain("'__homework_rpc_result'");
  });
});

describe("CloudBase security questions migration", () => {
  it("adds the security question columns with a pairing constraint", () => {
    expect(securityQuestionsSql).toMatch(
      /ADD COLUMN IF NOT EXISTS security_question INTEGER\s+CHECK\s*\(security_question IN \(1, 2\)\)/i,
    );
    expect(securityQuestionsSql).toContain("ADD COLUMN IF NOT EXISTS security_answer_hash TEXT");
    expect(securityQuestionsSql)
      .toContain("CHECK ((security_question IS NULL) = (security_answer_hash IS NULL))");
  });

  it("extends the password operations and whitelists the reset-by-answer flow", () => {
    expect(securityQuestionsSql).toMatch(/CREATE OR REPLACE FUNCTION homework_password_operation/i);
    for (const operation of [
      "student_credentials_by_login",
      "student_credentials_by_id",
      "change_student_password",
      "reset_student_password",
      "student_security_question_by_login",
      "reset_student_password_by_answer",
    ]) {
      expect(securityQuestionsSql).toContain(`WHEN '${operation}'`);
    }
    expect(securityQuestionsSql)
      .toMatch(/password_hash IS NOT DISTINCT FROM \(p_payload->>'expectedHash'\)/);
    expect(securityQuestionsSql)
      .toMatch(/security_answer_hash IS NOT DISTINCT FROM \(p_payload->>'expectedAnswerHash'\)/);
    expect(securityQuestionsSql)
      .toMatch(/COALESCE\(\s*\(p_payload->>'securityQuestionId'\)::INTEGER/i);
    expect(securityQuestionsSql)
      .toMatch(/p_operation IN\s*\([\s\S]*'reset_student_password_by_answer'[\s\S]*\)/i);
    expect(securityQuestionsSql).toMatch(/'__homework_rpc_result'/i);
    expect(securityQuestionsSql).toMatch(/REVOKE ALL ON FUNCTION homework_password_operation\(TEXT, JSONB\)/i);
  });
});

describe("CloudBase submission draft migration", () => {
  it("creates durable, expiring, idempotent submission drafts", () => {
    expect(draftSql).toMatch(/CREATE TABLE submission_drafts\b/i);
    expect(draftSql).toMatch(/CREATE TABLE submission_draft_images\b/i);
    expect(draftSql).toMatch(/WHERE status = 'active'/i);
    expect(draftSql).toContain("completion_key");
    expect(draftSql).toContain("upload_key");
    expect(draftSql).toContain("expires_at");
    expect(draftSql).toContain("ON DELETE CASCADE");
  });

  it("routes every draft lifecycle operation through the secured RPC", () => {
    expect(draftSql).toMatch(/CREATE OR REPLACE FUNCTION homework_submission_draft_operation/i);
    for (const operation of [
      "create_or_resume_submission_draft",
      "submission_draft_by_id",
      "add_submission_draft_image",
      "remove_submission_draft_image",
      "abandon_submission_draft",
      "complete_submission_draft",
      "expire_submission_drafts",
    ]) {
      expect(draftSql).toContain(`'${operation}'`);
    }
    expect(draftSql).toMatch(/FOR UPDATE/i);
    expect(draftSql).toMatch(/ON CONFLICT \(draft_id, upload_key\)/i);
    expect(draftSql).toContain("homework_submission_draft_operation(p_operation, p_payload)");
    expect(draftSql).toContain("'__homework_rpc_result'");
    expect(draftSql).toMatch(/REVOKE ALL ON FUNCTION homework_submission_draft_operation\(TEXT, JSONB\)/i);
  });
});

describe("CloudBase image feedback migration", () => {
  it("creates the photo comment table with the reminder index", () => {
    expect(imageFeedbackSql).toMatch(
      /CREATE TABLE submission_image_feedback\s*\(\s*submission_id BIGINT PRIMARY KEY REFERENCES submissions\(id\) ON DELETE CASCADE/i,
    );
    expect(imageFeedbackSql).toMatch(
      /char_length\(comment\) BETWEEN 1 AND 2000/i,
    );
    expect(imageFeedbackSql).toContain("idx_image_feedback_updated");
  });

  it("extends feedback reads, saves, and reminder inputs with the image comment", () => {
    expect(imageFeedbackSql).toMatch(/CREATE OR REPLACE FUNCTION homework_submission_json/i);
    expect(imageFeedbackSql).toContain("'imageComment', COALESCE((");
    expect(imageFeedbackSql).toMatch(
      /OR EXISTS \(SELECT 1 FROM submission_image_feedback f WHERE f\.submission_id = s\.id\)/i,
    );
    expect(imageFeedbackSql).toMatch(
      /SELECT f\.reviewed_version FROM submission_image_feedback f\s+WHERE f\.submission_id = s\.id\)/i,
    );
    expect(imageFeedbackSql).toMatch(
      /SELECT max\(f\.updated_at\) FROM submission_image_feedback f\s+WHERE f\.submission_id = s\.id\), 0\)/i,
    );
    expect(imageFeedbackSql).toMatch(/CREATE OR REPLACE FUNCTION homework_classroom_operation/i);
    expect(imageFeedbackSql).toContain("DELETE FROM submission_image_feedback WHERE submission_id = v_submission_id");
    expect(imageFeedbackSql).toContain("btrim(p_payload->>'imageComment')");
    expect(imageFeedbackSql).toMatch(
      /UNION ALL\s+SELECT f\.updated_at, f\.reviewed_version\s+FROM submission_image_feedback f WHERE f\.submission_id = s\.id/i,
    );
    expect(imageFeedbackSql).toMatch(/REVOKE ALL ON FUNCTION homework_classroom_operation\(TEXT, JSONB\)/i);
  });
});

describe("CloudBase widen image position migration", () => {
  it("widens submission and draft image positions to 0-199", () => {
    for (const table of ["submission_images", "submission_draft_images"]) {
      expect(widenPositionSql).toMatch(
        new RegExp(`ALTER TABLE ${table}\\s+DROP CONSTRAINT IF EXISTS ${table}_position_check`, "i"),
      );
      expect(widenPositionSql).toMatch(
        new RegExp(`ADD CONSTRAINT ${table}_position_check CHECK \\(position BETWEEN 0 AND 199\\)`, "i"),
      );
    }
  });
});

describe("CloudBase admin credentials migration", () => {
  it("creates the singleton admin credential table", () => {
    expect(adminCredentialsSql).toMatch(
      /CREATE TABLE admin_credentials\s*\(\s*id SMALLINT PRIMARY KEY CHECK \(id = 1\)/i,
    );
    expect(adminCredentialsSql).toMatch(/REVOKE ALL ON admin_credentials FROM PUBLIC/i);
  });

  it("adds admin password operations to the password function and dispatcher", () => {
    expect(adminCredentialsSql).toMatch(/CREATE OR REPLACE FUNCTION homework_password_operation/i);
    expect(adminCredentialsSql).toContain("WHEN 'admin_password_hash' THEN");
    expect(adminCredentialsSql).toContain("WHEN 'change_admin_password' THEN");
    expect(adminCredentialsSql).toContain("ON CONFLICT (id) DO NOTHING");
    expect(adminCredentialsSql).toContain("WHERE role = 'admin'");
    expect(adminCredentialsSql).toMatch(/CREATE OR REPLACE FUNCTION homework_operation/i);
    expect(adminCredentialsSql).toContain("'admin_password_hash',");
    expect(adminCredentialsSql).toContain("'change_admin_password'");
    // 学生操作保留在口令函数中，课务操作仍走 classroom 分支。
    expect(adminCredentialsSql).toContain("WHEN 'change_student_password' THEN");
    expect(adminCredentialsSql).toContain("homework_classroom_operation(p_operation, p_payload)");
    expect(adminCredentialsSql).toMatch(/GRANT EXECUTE ON FUNCTION homework_password_operation\(TEXT, JSONB\) TO service_role/i);
  });
});

describe("CloudBase assignment attachments migration", () => {
  it("creates the attachment table with grants and indexes", () => {
    expect(attachmentsSql).toMatch(
      /CREATE TABLE assignment_attachments\s*\(\s*id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY/i,
    );
    expect(attachmentsSql).toContain("assignment_id BIGINT REFERENCES assignments(id) ON DELETE CASCADE");
    expect(attachmentsSql).toContain("upload_key TEXT NOT NULL UNIQUE");
    expect(attachmentsSql).toContain("'application/pdf'");
    expect(attachmentsSql).toMatch(/REVOKE ALL ON assignment_attachments FROM PUBLIC/i);
    expect(attachmentsSql).toMatch(/CREATE INDEX idx_attachments_expiry/i);
  });

  it("adds the attachment branch function and dispatcher entries", () => {
    expect(attachmentsSql).toMatch(/CREATE OR REPLACE FUNCTION homework_attachment_operation/i);
    const ops = [
      "stage_attachment",
      "discard_attachment",
      "sweep_expired_attachments",
      "attachment_for_session",
      "assignment_attachment_list",
    ];
    const dispatcherList = attachmentsSql.match(
      /ELSIF p_operation IN \(([\s\S]*?)\)\s*THEN\s*v_result := public\.homework_attachment_operation/,
    );
    expect(dispatcherList).not.toBeNull();
    for (const op of ops) {
      expect(attachmentsSql).toContain(`WHEN '${op}' THEN`);
      expect(dispatcherList![1]).toContain(`'${op}'`);
    }
    expect(attachmentsSql).toContain("homework_attachment_operation(p_operation, p_payload)");
    expect(attachmentsSql).toMatch(
      /GRANT EXECUTE ON FUNCTION homework_attachment_operation\(TEXT, JSONB\) TO service_role/i,
    );
  });

  it("claims attachments atomically inside create_assignment", () => {
    expect(attachmentsSql).toContain("RAISE EXCEPTION 'INVALID_ATTACHMENTS'");
    expect(attachmentsSql).toContain("RAISE EXCEPTION 'ATTACHMENTS_TOO_LARGE'");
    expect(attachmentsSql).toContain("att.assignment_id IS NULL");
    expect(attachmentsSql).toContain("att.expires_at > v_now");
  });

  it("exposes attachment metadata in the assignment json", () => {
    expect(attachmentsSql).toMatch(/CREATE OR REPLACE FUNCTION homework_assignment_json/i);
    expect(attachmentsSql).toContain("'attachments', COALESCE((");
  });

  it("includes attachments in monthly cleanup and archived delete queue", () => {
    expect(attachmentsSql).toContain("'attachments', (SELECT count(*) FROM assignment_attachments att");
    // 月度清理与归档删除都要把附件对象键入队
    const queueUnions = attachmentsSql.match(
      /UNION\s*\n\s*SELECT att\.object_key/g,
    );
    expect(queueUnions?.length).toBe(2);
  });
});

describe("CloudBase assignment retarget migration", () => {
  it("adds an RPC for appending active students to existing non-archived assignments", () => {
    expect(assignmentRetargetSql).toMatch(
      /CREATE OR REPLACE FUNCTION homework_assignment_target_operation/i,
    );
    expect(assignmentRetargetSql).toContain("WHEN 'add_assignment_targets' THEN");
    expect(assignmentRetargetSql).toContain("ON CONFLICT (assignment_id, student_id) DO NOTHING");
    expect(assignmentRetargetSql).toContain("v_status = 'archived'");
    expect(assignmentRetargetSql).toContain("s.active");
  });

  it("routes the append-target operation through the secured dispatcher", () => {
    expect(assignmentRetargetSql).toMatch(/CREATE OR REPLACE FUNCTION homework_operation/i);
    expect(assignmentRetargetSql).toContain("'add_assignment_targets'");
    expect(assignmentRetargetSql).toContain(
      "homework_assignment_target_operation(p_operation, p_payload)",
    );
    expect(assignmentRetargetSql).toContain("'__homework_rpc_result'");
  });
});

describe("CloudBase published assignment edit migration", () => {
  it("routes update_assignment through the published edit function", () => {
    expect(publishedAssignmentEditSql).toMatch(
      /CREATE OR REPLACE FUNCTION homework_assignment_edit_operation/i,
    );
    expect(publishedAssignmentEditSql).toContain("WHEN 'update_assignment' THEN");
    expect(publishedAssignmentEditSql).toContain("v_status <> 'published'");
    expect(publishedAssignmentEditSql).toContain(
      "homework_assignment_edit_operation(p_operation, p_payload)",
    );
    expect(publishedAssignmentEditSql).toMatch(
      /GRANT EXECUTE ON FUNCTION homework_assignment_edit_operation\(TEXT, JSONB\) TO service_role/i,
    );
    expect(publishedAssignmentEditSql).toContain("SELECT rpc_secret INTO v_expected_secret");
    expect(publishedAssignmentEditSql).toContain("'list_classes'");
  });

  it("edits only existing questions and updates attachments transactionally", () => {
    expect(publishedAssignmentEditSql).toContain("RAISE EXCEPTION 'INVALID_QUESTIONS'");
    expect(publishedAssignmentEditSql).toMatch(/count\(DISTINCT \(entry->>'id'\)::BIGINT\)/i);
    expect(publishedAssignmentEditSql).toMatch(/UPDATE assignment_questions q\s+SET prompt = btrim/i);
    expect(publishedAssignmentEditSql).toContain("INSERT INTO image_deletion_queue");
    expect(publishedAssignmentEditSql).toContain("jsonb_array_elements_text(p_payload->'keepAttachmentIds')");
    expect(publishedAssignmentEditSql).toContain("att.assignment_id IS NULL");
    expect(publishedAssignmentEditSql).toContain("att.expires_at > v_now");
    expect(publishedAssignmentEditSql).toContain("v_total_count > 9");
    expect(publishedAssignmentEditSql).toContain("v_total_bytes > 41943040");
  });
});

describe("CloudBase published assignment edit dispatcher hotfix", () => {
  it("restores the secured dispatcher runtime config lookup and operation routes", () => {
    expect(publishedAssignmentDispatcherFixSql).toMatch(
      /DROP FUNCTION IF EXISTS homework_operation\(TEXT, JSONB, TEXT\)/i,
    );
    expect(publishedAssignmentDispatcherFixSql).toMatch(/CREATE OR REPLACE FUNCTION homework_operation/i);
    expect(publishedAssignmentDispatcherFixSql).toContain("SELECT rpc_secret INTO v_expected_secret");
    expect(publishedAssignmentDispatcherFixSql).toContain("WHERE id = 1");
    expect(publishedAssignmentDispatcherFixSql).toContain("'update_assignment'");
    expect(publishedAssignmentDispatcherFixSql).toContain("'list_classes'");
    expect(publishedAssignmentDispatcherFixSql).toContain("'get_brand_landing'");
    expect(publishedAssignmentDispatcherFixSql).not.toContain("SELECT value INTO v_expected_secret");
  });
});
