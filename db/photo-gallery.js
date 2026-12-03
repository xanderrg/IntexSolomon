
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

async function getPhotoUrl(db, photoId, { allowSvg = false } = {}) {
    const bucket = process.env.PHOTOS_S3_BUCKET;
    if (!bucket || !photoId) return null;

    const photo = await db('photo_library')
        .where('photo_id', photoId)
        .first('s3_file_key');

    const key = photo?.s3_file_key;
    if (allowSvg && key && /\.svg$/i.test(key)) {
        return signPhotoUrl(bucket, key, 'image/svg+xml');
    }
    return key && /\.(jpg|jpeg|png|webp|gif)$/i.test(key)
        ? signPhotoUrl(bucket, key)
        : null;
}

async function getPhotoGallery(db) {
    const bucket = process.env.PHOTOS_S3_BUCKET;

    if (!bucket) {
        throw new Error('PHOTOS_S3_BUCKET is not configured');
    }

    const photos = await db('photo_library')
        .select('photo_id', 's3_file_key')
        .orderBy('s3_file_key')
        .limit(50);

    const gallery = await Promise.all(
        photos.map(async (photo) => {
            const key = photo.s3_file_key;

            // Browsers may not display HEIC images.
            const browserCompatible =
                /\.(jpg|jpeg|png|webp|gif)$/i.test(key);

            if (!browserCompatible) {
                return {
                    photoId: photo.photo_id,
                    fileName: key.split('/').pop(),
                    previewUrl: null
                };
            }

            const previewUrl = await signPhotoUrl(bucket, key);

            return {
                photoId: photo.photo_id,
                fileName: key.split('/').pop(),
                previewUrl
            };
        })
    );

    return gallery;
}

module.exports = { getPhotoGallery, getPhotoUrl };
