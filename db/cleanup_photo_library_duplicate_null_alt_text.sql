-- Preview and optionally remove photo_library rows with no alt text when
-- another row has the same filename (the gallery displays only the filename).
-- This keeps one row per filename, preferring a row with alt_text and then the
-- lowest photo_id. Run the preview first; deletion is intentionally commented.

WITH ranked_photos AS (
    SELECT
        photo_id,
        s3_file_key,
        alt_text,
        regexp_replace(s3_file_key, '^.*/', '') AS file_name,
        row_number() OVER (
            PARTITION BY regexp_replace(s3_file_key, '^.*/', '')
            ORDER BY (alt_text IS NOT NULL) DESC, photo_id
        ) AS duplicate_rank,
        count(*) OVER (
            PARTITION BY regexp_replace(s3_file_key, '^.*/', '')
        ) AS same_name_count
    FROM public.photo_library
)
SELECT photo_id, s3_file_key, file_name, alt_text, duplicate_rank, same_name_count
FROM ranked_photos
WHERE same_name_count > 1
  AND duplicate_rank > 1
  AND alt_text IS NULL
ORDER BY file_name, photo_id;

-- After reviewing the preview results, uncomment and run this deletion.
-- It does not use CASCADE; PostgreSQL will reject any deletion that is still
-- referenced by a foreign key, preserving those rows for manual resolution.
/*
WITH ranked_photos AS (
    SELECT
        photo_id,
        alt_text,
        row_number() OVER (
            PARTITION BY regexp_replace(s3_file_key, '^.*/', '')
            ORDER BY (alt_text IS NOT NULL) DESC, photo_id
        ) AS duplicate_rank,
        count(*) OVER (
            PARTITION BY regexp_replace(s3_file_key, '^.*/', '')
        ) AS same_name_count
    FROM public.photo_library
), duplicates_to_remove AS (
    SELECT photo_id
    FROM ranked_photos
    WHERE same_name_count > 1
      AND duplicate_rank > 1
      AND alt_text IS NULL
)
-- Remove only the public.photo_library rows selected by this statement.
DELETE FROM public.photo_library AS photo
USING duplicates_to_remove
WHERE photo.photo_id = duplicates_to_remove.photo_id
RETURNING photo.photo_id, photo.s3_file_key;
*/
