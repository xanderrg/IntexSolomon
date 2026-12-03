-- Add logo assets to the photo library. Re-running this script skips keys
-- already present in public.photo_library.
-- photo_id is omitted; the database supplies it.

BEGIN;

WITH requested_files (s3_file_key) AS (
    VALUES
        ('solomon-logo-images/logo/logo-illustrator/SR&C Logo.ai'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-1.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-2.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-3.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-4.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-5.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-6.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-7.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-8.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-9.pdf'),
        ('solomon-logo-images/logo/logo-pdf/SR&C Logo-part-10.pdf'),
        ('solomon-logo-images/logo/logo-png/1.png'),
        ('solomon-logo-images/logo/logo-png/2.png'),
        ('solomon-logo-images/logo/logo-png/3.png'),
        ('solomon-logo-images/logo/logo-png/4.png'),
        ('solomon-logo-images/logo/logo-png/5.png'),
        ('solomon-logo-images/logo/logo-png/6.png'),
        ('solomon-logo-images/logo/logo-png/7.png'),
        ('solomon-logo-images/logo/logo-png/8.png'),
        ('solomon-logo-images/logo/logo-png/9.png'),
        ('solomon-logo-images/logo/logo-png/10.png'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 1.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 2.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 3.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 4.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 5.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 6.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 7.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 8.svg'),
        ('solomon-logo-images/logo/logo-svg/SR&C Logo 9.svg')
)
INSERT INTO public.photo_library (s3_file_key)
SELECT requested_files.s3_file_key
FROM requested_files
WHERE NOT EXISTS (
    SELECT 1
    FROM public.photo_library AS existing
    WHERE existing.s3_file_key = requested_files.s3_file_key
)
RETURNING photo_id, s3_file_key;

COMMIT;
