-- Read-only inventory for the live Aurora PostgreSQL database.

-- 1. List application tables across schemas.
SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('information_schema', 'pg_catalog')
ORDER BY table_schema, table_name;

-- 2. Show the CMS and photo columns, including photo_id generation/defaults.
SELECT
    table_schema,
    table_name,
    ordinal_position,
    column_name,
    data_type,
    is_nullable,
    column_default,
    is_identity,
    identity_generation
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('pages', 'page_revision', 'page_content', 'page_section', 'photo_library')
ORDER BY table_name, ordinal_position;
