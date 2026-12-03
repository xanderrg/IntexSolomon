-- Optional demo rows. The corresponding page rows must already exist.
INSERT INTO reports (page_id, category, report_title, report_year, "report", is_published)
SELECT p.page_id, demo.category, demo.report_title, demo.report_year, demo.object_key, true
FROM (VALUES
    ('annual', 'reports/annual', 'Annual Reports', 'DEMO ONLY - Annual report sample', 2025,
        'annual-reports-sr&c/annual-2025.pdf'),
    ('financial', 'reports/financial', 'Financial Reports', 'DEMO ONLY - Financial report sample', 2025,
        'financial-reports-sr&c/financial-2025.pdf'),
    ('governance', 'reports/governance', 'Governance Reports', 'DEMO ONLY - Governance report sample', 2025,
        'governance-reports-sr&c/governance-2025.pdf')
) AS demo(category, page_path, page_title, report_title, report_year, object_key)
JOIN pages p ON lower(trim(p.page_name)) IN (lower(demo.page_path), lower(demo.page_title))
WHERE NOT EXISTS (
    SELECT 1 FROM reports existing
    WHERE existing.page_id = p.page_id
      AND existing.category = demo.category
      AND existing.report_title = demo.report_title
);
