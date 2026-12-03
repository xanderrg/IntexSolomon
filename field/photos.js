const { createHash } = require('node:crypto');
const query = require('./query');
const monitoredTransaction = require('./monitoredTransaction');

let client;
function storage() {
  const bucket = process.env.FIELD_PHOTOS_S3_BUCKET;
  if (!bucket) throw new Error('FIELD_PHOTOS_S3_BUCKET is not configured');
  const sdk = require('@aws-sdk/client-s3');
  client ||= new sdk.S3Client({
    region: process.env.FIELD_PHOTOS_S3_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION,
  });
  return { client, bucket, sdk };
}

async function putPhoto(key, bytes, digest) {
  const { client, bucket, sdk } = storage();
  const abortSignal = AbortSignal.timeout(12_000);
  try {
    await client.send(new sdk.PutObjectCommand({
      Bucket: bucket, Key: key, Body: bytes, ContentType: 'image/jpeg',
      Metadata: { sha256: digest }, IfNoneMatch: '*',
    }), { abortSignal });
    return true;
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 412) throw error;
    // A previous upload may have reached S3 before its database transaction failed.
    const object = await client.send(new sdk.HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
    return object.Metadata?.sha256 === digest;
  }
}

async function savePhoto(db, { revision, photo, bytes, subject }) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  return monitoredTransaction(db, async trx => {
    const { rows } = await query(trx, `
      SELECT status FROM field_app.revision
      WHERE id = $1 AND $2 = ANY(expected_photos) AND recorded_by = $3
      FOR UPDATE
    `, [revision, photo, subject]);
    if (!rows.length) return false;

    const photos = () => trx.withSchema('field_app').table('photo');
    const identity = { revision_id: revision, id: photo };
    const saved = await photos().where(identity).first('jpeg', 'sha256');
    if (saved) return saved.sha256 === digest || Boolean(saved.jpeg?.equals(bytes));
    if (rows[0].status !== 'uploading') return false;

    const key = `field-photos/${revision}/${photo}.jpg`;
    if (!await putPhoto(key, bytes, digest)) return false;
    const [libraryPhoto] = await trx.withSchema('public').table('photo_library')
      .insert({ s3_file_key: key }).returning('photo_id');
    await photos().insert({ ...identity, sha256: digest, photo_library_id: libraryPhoto.photo_id });
    return true;
  }, 'save_field_photo');
}

async function readPhoto(row) {
  if (row.jpeg) return row.jpeg;
  const { client, bucket, sdk } = storage();
  const object = await client.send(new sdk.GetObjectCommand({
    Bucket: bucket, Key: row.s3_file_key,
  }), { abortSignal: AbortSignal.timeout(12_000) });
  return Buffer.from(await object.Body.transformToByteArray());
}

module.exports = { savePhoto, readPhoto };
