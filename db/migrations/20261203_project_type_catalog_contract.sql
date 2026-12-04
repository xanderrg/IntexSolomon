-- Phase 2: run only after the updated application is deployed and no running
-- version reads or writes field_record.project_type_id.
-- This drops only the superseded report-to-type relationship.

BEGIN;

DO $preflight$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.field_record AS report
        LEFT JOIN public.projects AS project ON project.project_id = report.project_id
        LEFT JOIN public.businesses AS business ON business.business_id = report.business_id
        WHERE (report.project_id IS NULL) = (report.business_id IS NULL)
           OR (report.project_id IS NOT NULL AND
               (project.project_type_id IS NULL OR report.project_type_id IS DISTINCT FROM project.project_type_id))
           OR (report.business_id IS NOT NULL AND
               (business.project_type_id IS NULL OR report.project_type_id IS DISTINCT FROM business.project_type_id))
    ) THEN
        RAISE EXCEPTION 'Field reports do not resolve to their linked instance type; reconcile them before cleanup';
    END IF;
END
$preflight$;

-- Adjust the existing public.field_record schema for this migration.
ALTER TABLE public.field_record DROP COLUMN IF EXISTS project_type_id;

COMMIT;
