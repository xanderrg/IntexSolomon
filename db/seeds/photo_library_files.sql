-- Add the supplied S3 object keys to the photo library.
-- photo_id is omitted because the database is expected to generate it.
-- Leading B/L/D labels and list bullets have been removed from the keys.

BEGIN;

WITH requested_files (s3_file_key) AS (
    VALUES
        ('att.Ljwb4zSTZG9|TpHHUqe4dT180R'),
        ('yU1WRVUFcnx-LotY8.JPG'),
        ('att.UiJVnUxLEF1zL5r02HqUHISaym'),
        ('gTZj9rLZjY2UYJNfM.JPG'),
        ('att.wLoJms-'),
        ('eQR1XUAz_jufJBEx9vQPhBPklcABp'),
        ('A8gPAac.JPG'),
        ('Education - 2.JPG'),
        ('Field Officers.JPG'),
        ('Home Construction.JPG'),
        ('Home Repair - Before.JPG'),
        ('IMG_3522.JPG'),
        ('IMG_8931.HEIC'),
        ('IMG_8950.HEIC'),
        ('IMG_8953.HEIC'),
        ('IMG_8955.HEIC'),
        ('IMG_8956.HEIC'),
        ('IMG_8957.HEIC'),
        ('IMG_8962.HEIC'),
        ('New Bathroom.HEIC'),
        ('Small business classes.JPG'),
        ('WASH Station.JPG')
)
-- Populate public.photo_library using the rows or query defined below.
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
