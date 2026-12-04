
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const s3 = new S3Client({
    region: process.env.AWS_REGION ||
            process.env.AWS_DEFAULT_REGION ||
            'ap-southeast-2'
});

const PHOTO_CONTENT_TYPES = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.apng': 'image/apng',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml'
};

function photoContentType(key) {
    const dotIndex = key.lastIndexOf('.');
    return dotIndex >= 0 ? PHOTO_CONTENT_TYPES[key.slice(dotIndex).toLowerCase()] || null : null;
}

function signPhotoUrl(bucket, key, responseContentType, expiresIn = 300) {
    return getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentType: responseContentType }),
        { expiresIn }
    );
}

async function getPhotoUrl(db, photoId, { allowSvg = false, bucket: bucketOverride } = {}) {
    const bucket = bucketOverride || process.env.PHOTOS_S3_BUCKET;
    if (!bucket || !photoId) return null;

    const photo = await db('photo_library')
        .where('photo_id', photoId)
        .first('s3_file_key');

    const key = photo?.s3_file_key;
    if (!key || key.startsWith('field-photos/') || key.includes('/field-photos/')) return null;
    const contentType = photoContentType(key);
    if (contentType && (contentType !== 'image/svg+xml' || allowSvg)) {
        return signPhotoUrl(bucket, key, contentType);
    }
    // HEIC and HEIF are signed for environments that can display them. Some browsers,
    // including many desktop Chrome installations, still need a JPEG copy.
    if (/\.(heic|heif)$/i.test(key)) {
        return signPhotoUrl(bucket, key, /\.heif$/i.test(key) ? 'image/heif' : 'image/heic');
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
            const separator = key.lastIndexOf('/');
            const folderPath = separator >= 0 ? key.slice(0, separator) : '';
            const contentType = photoContentType(key);

            // Browsers may not display HEIC images, so keep them selectable
            // by filename without promising an in-browser thumbnail.
            const selectable = Boolean(contentType) || /\.(heic|heif)$/i.test(key);

            if (!contentType) {
                return {
                    photoId: photo.photo_id,
                    fileName: key.split('/').pop(),
                    folderPath,
                    previewUrl: null,
                    selectable
                };
            }

            const previewUrl = await signPhotoUrl(bucket, key, contentType, 3600);

            return {
                photoId: photo.photo_id,
                fileName: key.split('/').pop(),
                folderPath,
                previewUrl,
                selectable
            };
        })
    );

    return gallery;
}

module.exports = { getPhotoGallery, getPhotoUrl };
