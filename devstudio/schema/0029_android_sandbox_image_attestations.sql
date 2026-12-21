-- Immutable attestation that the exact Android offline sandbox image passed
-- the source-free synthetic validation workflow on the trusted main branch.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS android_sandbox_image_attestations (
  attestation_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  image_ref TEXT NOT NULL CHECK (image_ref='ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea'),
  image_digest TEXT NOT NULL CHECK (image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea'),
  platform TEXT NOT NULL CHECK (platform='linux/amd64'),
  jdk_major INTEGER NOT NULL CHECK (jdk_major=21),
  android_platform INTEGER NOT NULL CHECK (android_platform=36),
  build_tools_version TEXT NOT NULL CHECK (build_tools_version='36.0.0'),
  repository_id TEXT NOT NULL CHECK (repository_id='1488826638'),
  owner_id TEXT NOT NULL CHECK (owner_id='352497178'),
  workflow_sha TEXT NOT NULL CHECK (length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'),
  workflow_ref TEXT NOT NULL CHECK (workflow_ref='refs/heads/main'),
  environment TEXT NOT NULL CHECK (environment='staging'),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  status TEXT NOT NULL CHECK (status='verified'),
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(image_digest,run_id,run_attempt)
);

CREATE TRIGGER IF NOT EXISTS android_sandbox_image_attestation_project_guard
BEFORE INSERT ON android_sandbox_image_attestations
WHEN NOT EXISTS (
  SELECT 1 FROM projects p
  WHERE p.project_id=NEW.project_id AND p.slug='asettrack-android' AND p.status='active'
)
BEGIN SELECT RAISE(ABORT,'Android sandbox image attestation requires active Android project'); END;

CREATE INDEX IF NOT EXISTS idx_android_sandbox_image_attestations_verified
  ON android_sandbox_image_attestations(image_digest,status,verified_at);

CREATE TRIGGER IF NOT EXISTS android_sandbox_image_attestation_immutable_update
BEFORE UPDATE ON android_sandbox_image_attestations
BEGIN SELECT RAISE(ABORT,'Android sandbox image attestation is immutable'); END;

CREATE TRIGGER IF NOT EXISTS android_sandbox_image_attestation_immutable_delete
BEFORE DELETE ON android_sandbox_image_attestations
BEGIN SELECT RAISE(ABORT,'Android sandbox image attestation is retained'); END;

CREATE TRIGGER IF NOT EXISTS android_sandbox_image_attestation_audit
AFTER INSERT ON android_sandbox_image_attestations
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-sandbox-image-verified:'||NEW.attestation_id,
    'github-actions:'||NEW.repository_id||':'||NEW.run_id||':'||NEW.run_attempt,
    'build.android_sandbox_image.verified',
    'android_sandbox_image_attestation',NEW.attestation_id,NEW.project_id,
    json_object('image_ref',NEW.image_ref,'image_digest',NEW.image_digest,
      'platform',NEW.platform,'jdk_major',NEW.jdk_major,
      'android_platform',NEW.android_platform,'build_tools_version',NEW.build_tools_version,
      'workflow_sha',NEW.workflow_sha,'run_id',NEW.run_id,'run_attempt',NEW.run_attempt,
      'verified_at',NEW.verified_at)
  );
END;
