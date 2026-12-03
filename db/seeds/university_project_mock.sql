-- DEMO ONLY: seed one unpublished university-project opportunity.
-- Run db/migrations/20261203_university_project_fields.sql first.
-- This inserts an opportunity only; it does not create a student proposal.

BEGIN;

DO $$
DECLARE
    v_title text := 'DEMO ONLY - Offline WASH Station Monitoring Toolkit';
    v_pillar text := 'Basic human needs';
    v_description text := $project$
SR&C is seeking a student team to design and demonstrate an offline-first workflow for recording WASH station completion and maintenance information. The workflow should support field use without internet access and explain how records could sync after a connection returns.

Possible deliverables: a prototype or workflow demonstration, a short data dictionary, an offline/sync test plan, and a one-page field worker guide. Suggested timeline: 8-10 weeks after SR&C approval. Useful disciplines include information systems, software design, public health, and user research. Use fictional or SR&C-approved sample data only; do not collect personal or sensitive community data without approval.
$project$;
    v_project_id bigint;
    v_columns_found integer;
BEGIN
    IF to_regclass('public.university_projects') IS NULL THEN
        RAISE EXCEPTION 'Table public.university_projects does not exist';
    END IF;

    SELECT count(*)
    INTO v_columns_found
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'university_projects'
      AND column_name = ANY (ARRAY[
          'univ_project_id', 'univ_project_title', 'univ_project_pillar',
          'univ_project_desc', 'univ_is_published'
      ]);

    IF v_columns_found <> 5 THEN
        RAISE EXCEPTION 'Run the university project fields migration first';
    END IF;

    IF pg_get_serial_sequence('public.university_projects', 'univ_project_id') IS NULL THEN
        RAISE EXCEPTION 'univ_project_id is not backed by an identity or sequence';
    END IF;

    -- Keep repeated runs from inserting duplicate demo rows.
    PERFORM pg_advisory_xact_lock(hashtext('srca:demo:offline-wash-university-project'));

    IF EXISTS (
        SELECT 1
        FROM public.university_projects
        WHERE univ_project_title = v_title
    ) THEN
        RAISE NOTICE 'The demo university project already exists; no row was added.';
    ELSE
        INSERT INTO public.university_projects (
            univ_project_title,
            univ_project_pillar,
            univ_project_desc,
            univ_is_published
        )
        VALUES (v_title, v_pillar, v_description, false)
        RETURNING univ_project_id INTO v_project_id;

        RAISE NOTICE 'Added demo university project with ID % (unpublished).', v_project_id;
    END IF;
END $$;

COMMIT;
