// Uploads field JPEGs to pillar-specific S3 keys, registers their photo IDs, and reads the stored image for authorized callers.

const { createHash } = require('node:crypto');
const query = require('./query');
const monitoredTransaction = require('./monitoredTransaction');

const websiteBucket = 'solomon-website-photos-842422316576-ap-southeast-2-an';
const folders = new Map([
  ['job creation', 'Businesses'],
  ['basic human needs', 'Basic Human Needs'],
  ['education', 'Education'],
]);
const clients = new Map();

// Choose the bucket and regional client from the stored key, including the legacy upload path.
function storage(key) {
  const legacy = key.startsWith('field-photos/');
  const bucket = legacy ? process.env.FIELD_PHOTOS_S3_BUCKET || websiteBucket : websiteBucket;
  const region = legacy
    ? process.env.FIELD_PHOTOS_S3_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2'
    : 'ap-southeast-2';
  const sdk = require('@aws-sdk/client-s3');
  if (!clients.has(region)) clients.set(region, new sdk.S3Client({ region }));
  return { client: clients.get(region), bucket, sdk };
}

// Read the pillar from the report's linked project or business, never from the phone.
async function photoKey(trx, revision, photo) {
  const { rows } = await query(trx, `
    SELECT COALESCE(pi.pillar_name, w.pillar) AS pillar
    FROM field_app.revision v
    JOIN field_app.work w ON w.id::text = v.payload->>'workId'
    LEFT JOIN public.projects p ON p.project_id = w.project_id
    LEFT JOIN public.businesses b ON b.business_id = w.business_id
    LEFT JOIN public.pillars pi ON pi.pillar_id = COALESCE(p.pillar_id, b.pillar_id)
    WHERE v.id = $1
  `, [revision]);
  const folder = folders.get(rows[0]?.pillar?.trim().toLowerCase());
  if (!folder) throw new Error('Assign a pillar to the project or business before uploading photos.');
  return `${folder}/field-photos/${revision}/${photo}.jpg`;
}

// Use a conditional write and compare the stored checksum when retrying an upload.
async function putPhoto(key, bytes, digest) {
  const { client, bucket, sdk } = storage(key);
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

// Confirm that the revision expects this photo and link the uploaded object to the library in the database.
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

    const key = await photoKey(trx, revision, photo);
    if (!await putPhoto(key, bytes, digest)) return false;
    const [libraryPhoto] = await trx.withSchema('public').table('photo_library')
      .insert({ s3_file_key: key, alt_text: 'user submitted image' }).returning('photo_id');
    await photos().insert({ ...identity, sha256: digest, photo_library_id: libraryPhoto.photo_id });
    return true;
  }, 'save_field_photo');
}

// Register a newly uploaded image on the revision created by an admin edit.
async function saveAdminPhoto(trx, { revision, photo, bytes }) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const key = await photoKey(trx, revision, photo);
  if (!await putPhoto(key, bytes, digest)) throw new Error('Photo upload could not be confirmed.');
  const [libraryPhoto] = await trx.withSchema('public').table('photo_library')
    .insert({ s3_file_key: key, alt_text: 'user submitted image' }).returning('photo_id');
  await trx.withSchema('field_app').table('photo').insert({
    revision_id: revision, id: photo, jpeg: null, sha256: digest, photo_library_id: libraryPhoto.photo_id,
  });
  return photo;
}

// Carry a retained image into a new revision without sending its bytes to S3 again.
async function clonePhotoToRevision(trx, { fromRevision, toRevision, photo }) {
  const { rows } = await query(trx, `SELECT p.id, p.jpeg, p.sha256, p.photo_library_id, library.s3_file_key, library.alt_text
    FROM field_app.photo p LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
    WHERE p.revision_id = $1 AND p.id = $2 FOR SHARE OF p`, [fromRevision, photo]);
  const existing = rows[0];
  if (!existing) throw new Error('The report photo is no longer available.');
  let photoLibraryId = null;
  if (existing.photo_library_id != null) {
    if (!existing.s3_file_key) throw new Error('The report photo is missing its storage key.');
    const [libraryPhoto] = await trx.withSchema('public').table('photo_library')
      .insert({ s3_file_key: existing.s3_file_key, alt_text: existing.alt_text || 'user submitted image' }).returning('photo_id');
    photoLibraryId = libraryPhoto.photo_id;
  }
  await trx.withSchema('field_app').table('photo').insert({
    revision_id: toRevision, id: existing.id, jpeg: existing.jpeg,
    sha256: existing.sha256, photo_library_id: photoLibraryId,
  });
  return existing.id;
}

// Read a legacy inline JPEG or fetch the registered object from S3.
async function readPhoto(row) {
  if (row.jpeg) return row.jpeg;
  const { client, bucket, sdk } = storage(row.s3_file_key);
  const object = await client.send(new sdk.GetObjectCommand({
    Bucket: bucket, Key: row.s3_file_key,
  }), { abortSignal: AbortSignal.timeout(12_000) });
  return Buffer.from(await object.Body.transformToByteArray());
}

module.exports = { savePhoto, saveAdminPhoto, clonePhotoToRevision, readPhoto };
