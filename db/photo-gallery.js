// Looks up photo library metadata, builds gallery entries, and returns browser-compatible image URLs or converted JPEGs.


const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const convertHeic = require('heic-convert');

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
const MAX_HEIC_BYTES = 50 * 1024 * 1024;

function isHeicKey(key) {
    return typeof key === 'string' && /\.(heic|heif)$/i.test(key);
}

// Use the key extension to decide what MIME type the image response needs.
function photoContentType(key) {
    if (typeof key !== 'string') return null;
    const dotIndex = key.lastIndexOf('.');
    return dotIndex >= 0 ? PHOTO_CONTENT_TYPES[key.slice(dotIndex).toLowerCase()] || null : null;
}

function photoFileType(key) {
    if (typeof key !== 'string') return 'unknown';
    const match = key.match(/\.([^.\/]+)$/);
    return match ? match[1].toUpperCase() : 'unknown';
}

function isSelectablePhotoKey(key) {
    return Boolean(photoContentType(key) || isHeicKey(key));
}

function localHeicJpegUrl(photoId, bucket) {
    return `/media/photos/${encodeURIComponent(photoId)}.jpg?${new URLSearchParams({ bucket })}`;
}

// Generate a temporary read URL for one S3 object.
function signPhotoUrl(bucket, key, responseContentType, expiresIn = 300) {
    return getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentType: responseContentType }),
        { expiresIn }
    );
}

// Resolve a library ID to an image URL the browser can display.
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

// Load an image that needs conversion and produce the JPEG response used by the site.
async function getPhotoJpeg(db, photoId, bucket) {
    if (!bucket || !photoId) return null;
    const photo = await db('photo_library')
        .where('photo_id', photoId)
        .first('s3_file_key');
    const key = photo?.s3_file_key;
    if (!key || !isHeicKey(key)) return null;

    const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of response.Body) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_HEIC_BYTES) {
            response.Body.destroy?.();
            const error = new Error('HEIC image exceeds the conversion size limit');
            error.statusCode = 413;
            throw error;
        }
        chunks.push(chunk);
    }

    const inputBuffer = Buffer.concat(chunks, totalBytes);
    try {
        return await convertHeic({ buffer: inputBuffer, format: 'JPEG', quality: 0.88 });
    } catch (cause) {
        const error = new Error('HEIC image could not be decoded');
        error.statusCode = 422;
        error.cause = cause;
        throw error;
    }
}

// Shape eligible library rows into picker items with filenames, folders, and previews.
async function getPhotoGallery(db, { bucket: bucketOverride } = {}) {
    const bucket = bucketOverride || process.env.PHOTOS_S3_BUCKET;

    if (!bucket) {
        throw new Error('PHOTOS_S3_BUCKET is not configured');
    }

    const photos = await db('photo_library')
        .select('photo_id', 's3_file_key', 'alt_text')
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
            const heicPhoto = isHeicKey(key);

            const selectable = Boolean(contentType || heicPhoto);

            if (!contentType && !heicPhoto) {
                return {
                    photoId: photo.photo_id,
                    fileName: key.split('/').pop(),
                    fileType: photoFileType(key),
                    folderPath,
                    altText: photo.alt_text || '',
                    previewUrl: null,
                    selectable
                };
            }

            const previewUrl = heicPhoto
                ? localHeicJpegUrl(photo.photo_id, bucket)
                : await signPhotoUrl(bucket, key, contentType, 3600);

            return {
                photoId: photo.photo_id,
                fileName: key.split('/').pop(),
                fileType: photoFileType(key),
                folderPath,
                altText: photo.alt_text || '',
                previewUrl,
                selectable
            };
        })
    );

    return gallery;
}

module.exports = { getPhotoGallery, getPhotoUrl, getPhotoJpeg, isSelectablePhotoKey, photoFileType };
