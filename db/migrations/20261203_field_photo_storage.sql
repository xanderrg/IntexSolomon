-- Apply before deploying field photo sync to S3.
BEGIN;

-- Connect field photo revisions to photo library metadata while retaining support for older inline JPEGs.
ALTER TABLE field_app.photo
    ALTER COLUMN jpeg DROP NOT NULL,
    ADD COLUMN photo_library_id uuid UNIQUE REFERENCES public.photo_library (photo_id),
    ADD COLUMN sha256 text,
    ADD CONSTRAINT field_photo_storage_check CHECK (
        (jpeg IS NOT NULL AND photo_library_id IS NULL AND sha256 IS NULL)
        OR (jpeg IS NULL AND photo_library_id IS NOT NULL AND sha256 IS NOT NULL
            AND sha256 ~ '^[0-9a-f]{64}$')
    );

COMMIT;
