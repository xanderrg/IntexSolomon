-- Link optional project and business images to the shared S3 photo library.
BEGIN;

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS photo_id uuid
        REFERENCES public.photo_library (photo_id) ON DELETE SET NULL;

ALTER TABLE public.businesses
    ADD COLUMN IF NOT EXISTS photo_id uuid
        REFERENCES public.photo_library (photo_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS projects_photo_id_idx ON public.projects (photo_id);
CREATE INDEX IF NOT EXISTS businesses_photo_id_idx ON public.businesses (photo_id);

COMMIT;
