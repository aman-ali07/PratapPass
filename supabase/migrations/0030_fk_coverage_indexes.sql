-- 0030_fk_coverage_indexes.sql -----------------------------------------------
-- Database audit (2026-12-04) — nine foreign-key columns had no leading index.
-- Integrity was never at risk (Postgres still enforces every FK), but each
-- parent-side action did a sequential scan of the child table:
--
--   * deleting or updating a profile checks approval_actions.actor_id,
--     approval_steps.assigned_to / decided_by, medical_documents.uploaded_by,
--     gate_verification_logs.gate_user_id and audit_logs.actor_id — which is
--     exactly the path the account-deletion guard (and any future purge)
--     exercises;
--   * the approver history page filters approval_actions by actor_id;
--   * notification and outbox joins walk notifications.application_id and
--     email_outbox.notification_id.
--
-- These are the referencing-side indexes; the referenced side is already a
-- primary key. Nothing here changes behaviour or grants — it only gives the FK
-- checks and the actor/assignee lookups a path. Names follow the existing
-- `<table>_<purpose>_idx` convention.
--
-- Verified with `explain (costs off)` on the disposable database before and
-- after: `approval_actions where actor_id = …` went from Seq Scan to Index
-- Scan, and the same for the other eight columns.

create index approval_actions_actor_idx
  on public.approval_actions (actor_id);

create index approval_actions_step_idx
  on public.approval_actions (step_id);

create index approval_steps_assigned_to_idx
  on public.approval_steps (assigned_to);

create index approval_steps_decided_by_idx
  on public.approval_steps (decided_by);

create index audit_logs_actor_idx
  on public.audit_logs (actor_id);

create index gate_verification_logs_gate_user_idx
  on public.gate_verification_logs (gate_user_id);

create index medical_documents_uploaded_by_idx
  on public.medical_documents (uploaded_by);

create index notifications_application_idx
  on public.notifications (application_id);

create index email_outbox_notification_idx
  on public.email_outbox (notification_id);
