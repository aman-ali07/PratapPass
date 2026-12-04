-- Manual rollback for 0030_fk_coverage_indexes.sql. NOT a migration; never
-- applied by `supabase db push`/`db reset`. Safe: indexes hold no data.
drop index if exists public.approval_actions_actor_idx;
drop index if exists public.approval_actions_step_idx;
drop index if exists public.approval_steps_assigned_to_idx;
drop index if exists public.approval_steps_decided_by_idx;
drop index if exists public.audit_logs_actor_idx;
drop index if exists public.gate_verification_logs_gate_user_idx;
drop index if exists public.medical_documents_uploaded_by_idx;
drop index if exists public.notifications_application_idx;
drop index if exists public.email_outbox_notification_idx;
