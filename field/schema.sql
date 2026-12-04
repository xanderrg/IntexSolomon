-- Apply once to the project database before running the field app.
-- Isolate field authentication and versioned report tables from the shared public reporting schema.
CREATE SCHEMA IF NOT EXISTS field_app;

-- Staff access is explicitly granted to a Cognito user by immutable subject ID.
CREATE TABLE IF NOT EXISTS field_app.staff (
  subject text PRIMARY KEY,
  display_name text NOT NULL,
  field_access boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true
);

-- Define field_app.work and its initial keys and constraints.
CREATE TABLE IF NOT EXISTS field_app.work (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('project', 'business')),
  name text NOT NULL,
  pillar text NOT NULL CHECK (pillar IN ('Education', 'Basic Human Needs', 'Job Creation')),
  description text,
  active boolean NOT NULL DEFAULT true
);

-- Staffing roster. Field report permissions are independent of this table.
CREATE TABLE IF NOT EXISTS field_app.assignment (
  subject text REFERENCES field_app.staff,
  work_id bigint REFERENCES field_app.work,
  PRIMARY KEY (subject, work_id)
);

-- Store sessions in PostgreSQL so load-balanced instances share login state.
CREATE TABLE IF NOT EXISTS field_app.session (
  sid text PRIMARY KEY,
  data jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
-- Add the field_session_expiry index for the columns and conditions below.
CREATE INDEX IF NOT EXISTS field_session_expiry ON field_app.session (expires_at);

-- An entry has a stable device-generated ID. Every submission has its own revision ID.
CREATE TABLE IF NOT EXISTS field_app.record (
  id uuid PRIMARY KEY,
  work_id bigint NOT NULL REFERENCES field_app.work,
  created_by text NOT NULL REFERENCES field_app.staff,
  current_revision uuid
);
CREATE TABLE IF NOT EXISTS field_app.revision (
  id uuid PRIMARY KEY,
  record_id uuid NOT NULL REFERENCES field_app.record,
  base_revision uuid,
  recorded_by text NOT NULL REFERENCES field_app.staff,
  payload jsonb NOT NULL,
  expected_photos uuid[] NOT NULL,
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'pending', 'conflict', 'superseded', 'approved', 'rejected')),
  submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS field_revision_review ON field_app.revision (status, submitted_at);
CREATE TABLE IF NOT EXISTS field_app.photo (
  revision_id uuid NOT NULL REFERENCES field_app.revision,
  id uuid NOT NULL,
  jpeg bytea NOT NULL,
  PRIMARY KEY (revision_id, id)
);
