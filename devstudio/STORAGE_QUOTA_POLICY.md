# PALAPA DevStudio — Internal Storage Quota Policy

## Policy
The DevStudio private source vault is intended to use an internal capacity ceiling independent of Backblaze B2 billing caps:

- 6 GiB: warning threshold.
- 7.5 GiB: critical threshold.
- 8 GiB: hard admission ceiling for new uploads.

These are binary GiB values (1 GiB = 1,073,741,824 bytes). The hard ceiling applies to projected stored bytes: an upload may reach exactly 8 GiB but must be rejected if it would exceed 8 GiB. Existing objects are not deleted or modified by this policy.

## Implementation in this change
`worker/src/storage-quota-policy.js` provides pure, fail-closed classification and upload-admission functions. Invalid or unsafe byte counts are rejected. Unit tests cover threshold boundaries, exact-cap behavior, over-cap rejection, and invalid inputs.

## Activation boundary — NOT ACTIVE YET
This helper is not an upload endpoint and does not measure B2 usage. The current Worker reports the private source vault as `not_connected` and has no B2 upload route. Therefore this change does not yet block real uploads or display live usage.

Before activation, a separately reviewed change must:
1. Obtain authoritative current vault usage from B2 (or a trusted inventory maintained by the storage service).
2. Include the pending object's exact byte size in the admission calculation.
3. Serialize or otherwise make concurrent reservations atomic so parallel uploads cannot exceed the cap.
4. Reject uploads when usage cannot be measured, is stale, or the reservation cannot be safely committed.
5. Reconcile incomplete/multipart uploads and deletes without allowing an over-cap race.
6. Expose only coarse usage levels in the authenticated Security Center; never expose bucket names, object keys, credentials, or provider diagnostics.
7. Add integration tests against a mock storage adapter and run staging acceptance tests.

No B2 bucket, existing object, account cap, billing setting, Worker deployment, or production data is changed by this policy module.
