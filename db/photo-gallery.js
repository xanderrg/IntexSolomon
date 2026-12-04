
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const s3 = new S3Client({
    region: process.env.AWS_REGION ||
            process.env.AWS_DEFAULT_REGION ||
            'ap-southeast-2'
});

function signPhotoUrl(bucket, key, responseContentType) {
    return getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentType: responseContentType }),
        { expiresIn: 300 }
    );
}

async function getPhotoUrl(db, photoId, { allowSvg = false, bucket: bucketOverride } = {}) {
    const bucket = bucketOverride || process.env.PHOTOS_S3_BUCKET;
    if (!bucket || !photoId) return null;

    const photo = await db('photo_library')
        .where('photo_id', photoId)
        .first('s3_file_key');

    const key = photo?.s3_file_key;
    if (key?.startsWith('field-photos/') || key?.includes('/field-photos/')) return null;
    if (allowSvg && key && /\.svg$/i.test(key)) {
        return signPhotoUrl(bucket, key, 'image/svg+xml');
    }
    if (!key) return null;
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(key)) {
        return signPhotoUrl(bucket, key);
    }
    // HEIC is signed for environments that can display it. Some browsers,
    // including many desktop Chrome installations, still need a JPEG copy.
    if (/\.heic$/i.test(key)) {
        return signPhotoUrl(bucket, key, 'image/heic');
    }
    return null;
}

async function getPhotoGallery(db, { bucket: bucketOverride } = {}) {
    const bucket = bucketOverride || process.env.PHOTOS_S3_BUCKET;

    if (!bucket) {
        throw new Error('PHOTOS_S3_BUCKET is not configured');
    }

    const photos = await db('photo_library')
        .select('photo_id', 's3_file_key')
        .whereNot('s3_file_key', 'like', 'field-photos/%')
        .whereNot('s3_file_key', 'like', '%/field-photos/%')
        .orderBy('s3_file_key')
        .limit(200);

    const gallery = await Promise.all(
        photos.map(async (photo) => {
            const key = photo.s3_file_key;

            // Browsers may not display HEIC images, so keep them selectable
            // by filename without promising an in-browser thumbnail.
            const browserCompatible =
                /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(key);
            const selectable = browserCompatible || /\.heic$/i.test(key);

            if (!browserCompatible) {
                return {
                    photoId: photo.photo_id,
                    fileName: key.split('/').pop(),
                    previewUrl: null,
                    selectable
                };
            }

            const previewUrl = /\.svg$/i.test(key)
                ? await signPhotoUrl(bucket, key, 'image/svg+xml')
                : await signPhotoUrl(bucket, key);

            return {
                photoId: photo.photo_id,
                fileName: key.split('/').pop(),
                previewUrl,
                selectable
            };
        })
    );

    return gallery;
}

module.exports = { getPhotoGallery, getPhotoUrl };
