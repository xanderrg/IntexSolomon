-- DEMO ONLY seed data for the Our Impact metrics and map.
-- This script does not run automatically. Review the notes before executing.
--
-- WASH: adds only enough published WASH Station projects to bring the total
-- published WASH project count to 105. Coordinates were sampled on land from
-- public/fieldapp/solomon-coastline.geojson. Locations are synthetic and do
-- not represent real facilities or communities.
--
-- School registrations: adds one approved demo field report for the remainder
-- needed to bring the current Solomon Islands calendar-year total to 977.
-- The school section creates a clearly labeled, non-login DEMO employee row
-- (no Cognito identity and no field access) if one does not already exist. That
-- row is recorded as both reporter and reviewer so no real field worker is
-- credited.
--
-- Re-running is safe: WASH seeding checks the live count, and the school
-- report is added only when the live total is below 977.

BEGIN;

WITH
wash_type AS (
    SELECT pt.project_type_id, pt.pillar_id
    FROM public.project_type AS pt
    WHERE lower(trim(pt.project_type_name)) = 'wash station'
),
published_count AS (
    SELECT count(*)::integer AS total
    FROM public.projects AS p
    JOIN public.project_type AS pt ON pt.project_type_id = p.project_type_id
    WHERE p.is_published IS TRUE
      AND lower(trim(pt.project_type_name)) = 'wash station'
),
locations (slot, longitude, latitude) AS (
    VALUES
        (1, 155.00000::numeric, -6.00000::numeric),
        (2, 166.97500, -11.70000),
        (3, 159.77500, -11.27500),
        (4, 159.70000, -5.42500),
        (5, 162.92500, -8.37500),
        (6, 157.67500, -8.37500),
        (7, 162.45000, -10.90000),
        (8, 160.02500, -8.90000),
        (9, 167.10000, -9.80000),
        (10, 156.70000, -6.77500),
        (11, 161.50000, -9.57500),
        (12, 165.75000, -10.67500),
        (13, 159.02500, -7.85000),
        (14, 155.52500, -7.37500),
        (15, 160.62500, -7.87500),
        (16, 156.55000, -7.97500),
        (17, 160.45000, -9.87500),
        (18, 154.60000, -5.02500),
        (19, 157.55000, -7.35000),
        (20, 161.50000, -10.57500),
        (21, 159.05000, -9.10000),
        (22, 161.00000, -8.75000),
        (23, 160.57500, -11.80000),
        (24, 155.82500, -6.45000),
        (25, 159.67500, -9.62500),
        (26, 158.32500, -7.47500),
        (27, 159.70000, -8.22500),
        (28, 158.30000, -8.77500),
        (29, 166.45000, -11.25000),
        (30, 166.25000, -10.22500),
        (31, 157.17500, -7.92500),
        (32, 155.22500, -6.60000),
        (33, 161.92500, -10.12500),
        (34, 156.05000, -7.00000),
        (35, 159.30000, -5.02500),
        (36, 157.00000, -7.27500),
        (37, 161.05000, -9.27500),
        (38, 160.60000, -8.40000),
        (39, 160.17500, -9.42500),
        (40, 154.77500, -5.52500),
        (41, 157.20000, -8.57500),
        (42, 162.02500, -10.62500),
        (43, 160.12500, -11.62500),
        (44, 155.45000, -6.15000),
        (45, 155.60000, -6.85000),
        (46, 161.27500, -10.20000),
        (47, 157.62500, -8.80000),
        (48, 161.97500, -9.70000),
        (49, 160.87500, -9.82500),
        (50, 159.27500, -8.20000),
        (51, 158.62500, -7.75000),
        (52, 156.60000, -7.57500),
        (53, 160.05000, -9.80000),
        (54, 157.55000, -8.00000),
        (55, 159.70000, -9.25000),
        (56, 159.92500, -8.52500),
        (57, 158.00000, -8.55000),
        (58, 160.37500, -9.12500),
        (59, 157.05000, -6.92500),
        (60, 156.90000, -8.15000),
        (61, 159.35000, -5.42500),
        (62, 157.97500, -7.45000),
        (63, 160.57500, -9.55000),
        (64, 155.10000, -5.65000),
        (65, 157.30000, -8.25000),
        (66, 160.80000, -9.02500),
        (67, 156.52500, -8.30000),
        (68, 156.40000, -6.65000),
        (69, 160.67500, -8.72500),
        (70, 166.07500, -10.70000),
        (71, 161.77500, -10.42500),
        (72, 155.52500, -6.52500),
        (73, 159.57500, -8.50000),
        (74, 154.75000, -5.82500),
        (75, 155.17500, -6.27500),
        (76, 159.35000, -9.12500),
        (77, 155.92500, -6.72500),
        (78, 155.27500, -5.90000),
        (79, 155.77500, -7.10000),
        (80, 161.20000, -9.02500),
        (81, 161.75000, -10.72500),
        (82, 156.77500, -7.05000),
        (83, 157.27500, -7.20000),
        (84, 154.57500, -5.32500),
        (85, 160.87500, -8.50000),
        (86, 165.72500, -10.40000),
        (87, 159.90000, -9.45000),
        (88, 161.35000, -9.35000),
        (89, 161.52500, -10.30000),
        (90, 156.77500, -7.77500),
        (91, 160.30000, -9.65000),
        (92, 162.17500, -10.82500),
        (93, 159.50000, -8.07500),
        (94, 155.65000, -6.27500),
        (95, 157.40000, -8.72500),
        (96, 160.35000, -11.70000),
        (97, 159.07500, -8.07500),
        (98, 157.75000, -7.50000),
        (99, 158.80000, -7.90000),
        (100, 157.40000, -8.45000),
        (101, 155.40000, -6.75000),
        (102, 159.27500, -7.97500),
        (103, 159.47500, -8.30000),
        (104, 159.82500, -9.80000),
        (105, 157.80000, -8.65000)
),
needed AS (
    SELECT greatest(105 - total, 0) AS count_to_add FROM published_count
),
to_insert AS (
    SELECT locations.*
    FROM locations
    CROSS JOIN needed
    CROSS JOIN published_count
    WHERE locations.slot > published_count.total
      AND locations.slot <= 105
      AND needed.count_to_add > 0
      AND NOT EXISTS (
          SELECT 1 FROM public.projects AS existing
          WHERE existing.project_name =
              'DEMO ONLY - WASH Station ' || lpad(locations.slot::text, 3, '0')
      )
    ORDER BY locations.slot
),
inserted AS (
    INSERT INTO public.projects (
        project_name,
        project_description,
        pillar_id,
        project_type_id,
        gps_location,
        is_published,
        date_created
    )
    SELECT
        'DEMO ONLY - WASH Station ' || lpad(location.slot::text, 3, '0'),
        'DEMO ONLY. Synthetic map location sampled on Solomon Islands land for website demonstration; not a real facility.',
        wash_type.pillar_id,
        wash_type.project_type_id,
        point(location.longitude::double precision, location.latitude::double precision),
        TRUE,
        (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal')::date
    FROM to_insert AS location
    CROSS JOIN wash_type
    RETURNING project_id
)
SELECT count(*) AS demo_wash_projects_added FROM inserted;

COMMIT;

SELECT count(*) AS published_wash_station_total
FROM public.projects AS p
JOIN public.project_type AS pt ON pt.project_type_id = p.project_type_id
WHERE p.is_published IS TRUE
  AND lower(trim(pt.project_type_name)) = 'wash station';

-- -------------------------------------------------------------------------
-- School-registration seed: creates/uses the demo employee and report.
-- This creates a non-login demo employee row if absent, then uses its generated
-- employee_id. It does not create a Cognito user or enable field access.
-- -------------------------------------------------------------------------
DO $demo_school$
DECLARE
    demo_employee_id bigint;
    school_project_id bigint;
    school_type_id bigint;
    school_pillar_id bigint;
    chosen_metric_id bigint;
    chosen_metric_name text;
    existing_total numeric;
    amount_to_add numeric;
    report_id uuid := 'fd000000-0000-4000-8000-000000000001';
    report_date date := (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal')::date;
BEGIN
    SELECT pt.project_type_id, pt.pillar_id
      INTO school_type_id, school_pillar_id
    FROM public.project_type AS pt
    WHERE lower(trim(pt.project_type_name)) = 'school fee support'
    LIMIT 1;

    IF school_type_id IS NULL THEN
        RAISE EXCEPTION 'Project type "School Fee Support" was not found.';
    END IF;

    SELECT mt.metric_id, mt.metric_type_name
      INTO chosen_metric_id, chosen_metric_name
    FROM public.project_metrics AS pm
    JOIN public.metric_type AS mt ON mt.metric_id = pm.metric_id
    WHERE pm.project_type_id = school_type_id
      AND lower(trim(mt.metric_type_name)) IN ('people impacted', 'school registrations', 'people served')
    ORDER BY CASE lower(trim(mt.metric_type_name))
        WHEN 'people impacted' THEN 1
        WHEN 'school registrations' THEN 2
        WHEN 'people served' THEN 3
        ELSE 4
    END
    LIMIT 1;

    SELECT COALESCE(SUM(COALESCE(
        frm.numeric_value,
        CASE
            WHEN lower(trim(chosen_metric_name)) = 'people served'
                THEN fr.people_served::numeric
            ELSE fr.school_registrations::numeric
        END
    )), 0)
      INTO existing_total
    FROM public.field_record AS fr
    JOIN public.projects AS p ON p.project_id = fr.project_id AND p.is_published IS TRUE
    JOIN public.project_type AS pt ON pt.project_type_id = p.project_type_id
    LEFT JOIN public.field_record_metric AS frm
      ON frm.field_record_id = fr.field_record_id
     AND frm.metric_id = chosen_metric_id
    WHERE lower(trim(pt.project_type_name)) = 'school fee support'
      AND lower(trim(fr.review_status)) = 'approved'
      AND fr.entry_date >= make_date(
          extract(year FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal'))::integer, 1, 1
      )
      AND fr.entry_date < make_date(
          extract(year FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal'))::integer + 1, 1, 1
      );

    amount_to_add := greatest(977 - existing_total, 0);
    IF amount_to_add = 0 THEN
        RAISE NOTICE 'Current approved school registration total is %, already at or above 977; nothing added.', existing_total;
        RETURN;
    END IF;

    INSERT INTO public.employees (
        emp_username,
        emp_email,
        emp_password,
        emp_first_name,
        emp_last_name,
        admin_role,
        account_status,
        emp_note,
        cognito_sub,
        field_access,
        field_active,
        field_display_name
    )
    VALUES (
        'demo-impact-seed',
        'demo-impact-seed@example.invalid',
        NULL,
        'DEMO',
        'Impact Seed',
        'Viewer',
        'approved',
        'DEMO ONLY system identity for synthetic impact seed records; not a real employee.',
        NULL,
        FALSE,
        FALSE,
        'DEMO ONLY - Impact Seed'
    )
    ON CONFLICT DO NOTHING;

    SELECT employee_id INTO demo_employee_id
    FROM public.employees
    WHERE lower(emp_username) = 'demo-impact-seed'
    LIMIT 1;

    IF demo_employee_id IS NULL THEN
        RAISE EXCEPTION 'Could not create or find the dedicated demo seed employee.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE employee_id = demo_employee_id) THEN
        RAISE EXCEPTION 'Demo employee ID % does not exist in public.employees.', demo_employee_id;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.projects
        WHERE project_name = 'DEMO ONLY - School Fee Support Registrations'
    ) THEN
        INSERT INTO public.projects (
            project_name,
            project_description,
            pillar_id,
            project_type_id,
            gps_location,
            is_published,
            date_created
        )
        VALUES (
            'DEMO ONLY - School Fee Support Registrations',
            'DEMO ONLY. Synthetic school-registration total for website demonstration; not a real project.',
            school_pillar_id,
            school_type_id,
            point(159.775, -11.275),
            TRUE,
            report_date
        );
    END IF;

    SELECT p.project_id INTO school_project_id
    FROM public.projects AS p
    WHERE p.project_name = 'DEMO ONLY - School Fee Support Registrations'
    ORDER BY p.project_id
    LIMIT 1;

    IF school_project_id IS NULL THEN
        RAISE EXCEPTION 'Could not create or find the demo school project.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.field_record WHERE field_record_id = report_id) THEN
        RAISE EXCEPTION 'The fixed demo report UUID already exists. Review before re-running this section.';
    END IF;

    INSERT INTO public.field_record (
        field_record_id,
        project_id,
        recorded_by,
        reviewed_by,
        reviewed_at,
        entry_date,
        field_note,
        school_registrations,
        people_served,
        gps_location,
        review_status
    )
    VALUES (
        report_id,
        school_project_id,
        demo_employee_id,
        demo_employee_id,
        CURRENT_TIMESTAMP,
        report_date,
        'DEMO ONLY. Synthetic report created only to preview the impact metric.',
        amount_to_add::integer,
        amount_to_add::integer,
        point(159.775, -11.275),
        'approved'
    );

    IF chosen_metric_id IS NOT NULL THEN
        INSERT INTO public.field_record_metric (field_record_id, metric_id, numeric_value)
        VALUES (report_id, chosen_metric_id, amount_to_add)
        ON CONFLICT (field_record_id, metric_id) DO UPDATE
        SET numeric_value = EXCLUDED.numeric_value;
    END IF;

    RAISE NOTICE 'Added % DEMO ONLY school registrations. Previous approved total: %; target: 977.',
        amount_to_add, existing_total;
END
$demo_school$;

WITH school_type AS (
    SELECT project_type_id
    FROM public.project_type
    WHERE lower(trim(project_type_name)) = 'school fee support'
), selected_metric AS (
    SELECT mt.metric_id, mt.metric_type_name
    FROM school_type AS st
    JOIN public.project_metrics AS pm ON pm.project_type_id = st.project_type_id
    JOIN public.metric_type AS mt ON mt.metric_id = pm.metric_id
    WHERE lower(trim(mt.metric_type_name)) IN ('people impacted', 'school registrations', 'people served')
    ORDER BY CASE lower(trim(mt.metric_type_name))
        WHEN 'people impacted' THEN 1
        WHEN 'school registrations' THEN 2
        ELSE 3
    END
    LIMIT 1
)
SELECT COALESCE(SUM(COALESCE(
    frm.numeric_value,
    CASE WHEN lower(trim(sm.metric_type_name)) = 'people served'
         THEN fr.people_served::numeric ELSE fr.school_registrations::numeric END
)), 0) AS current_calendar_year_school_registration_total
FROM public.field_record AS fr
JOIN public.projects AS p ON p.project_id = fr.project_id AND p.is_published IS TRUE
JOIN public.project_type AS pt ON pt.project_type_id = p.project_type_id
LEFT JOIN selected_metric AS sm ON TRUE
LEFT JOIN public.field_record_metric AS frm
  ON frm.field_record_id = fr.field_record_id AND frm.metric_id = sm.metric_id
WHERE lower(trim(pt.project_type_name)) = 'school fee support'
  AND lower(trim(fr.review_status)) = 'approved'
  AND fr.entry_date >= make_date(
      extract(year FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal'))::integer, 1, 1
  )
  AND fr.entry_date < make_date(
      extract(year FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Guadalcanal'))::integer + 1, 1, 1
  );
