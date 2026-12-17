const MAX_ENTRIES = 5000;
const MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 100;
const FORBIDDEN_DIRS = new Set([
  ".git", ".wrangler", "_backups", "backups", "backup",
  "node_modules", ".gradle", "build", "dist", "coverage"
]);
const SECRET_FILES = new Set([
  "local.properties", ".npmrc", "credentials.json",
  "keystore.properties", "service-account.json", "firebase-adminsdk.json"
]);
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const reject = reason => ({ ok: false, reason: "archive_" + reason });

function sensitiveOrGeneratedName(name) {
  for (const part of name.split("/")) {
    const value = part.toLowerCase();
    if (FORBIDDEN_DIRS.has(value))
      return { component: part.slice(0, 120), category: "generated_or_dependency_directory" };
    if (value.startsWith(".env") || SECRET_FILES.has(value))
      return { component: part.slice(0, 120), category: "secret_or_machine_local_configuration" };
    if (/\.(?:bak|backup|old|orig)$/i.test(value))
      return { component: part.slice(0, 120), category: "backup_or_temporary_file" };
  }
  return null;
}

function safeName(raw) {
  if (!raw || raw.includes("\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw) ||
      /[\u0000-\u001f\u007f]/.test(raw) || raw.includes(":")) return false;
  const directory = raw.endsWith("/");
  const parts = (directory ? raw.slice(0, -1) : raw).split("/");
  if (!parts.length || parts.some(part => !part || part === "." || part === "..")) return false;
  return true;
}

/**
 * Inspect ZIP metadata without extracting or decompressing attacker-controlled data.
 * ZIP64, multi-disk, encrypted, symlink, unsupported compression and ambiguous paths
 * are rejected. The staging extractor must repeat these checks while streaming output.
 */
export function inspectSourceZip(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22)
    return reject("structure_invalid");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= min; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE &&
        offset + 22 + view.getUint16(offset + 20, true) === bytes.byteLength) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return reject("end_record_missing");

  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const diskEntries = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries)
    return reject("multi_disk_unsupported");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff)
    return reject("zip64_unsupported");
  if (totalEntries < 1 || totalEntries > MAX_ENTRIES)
    return reject("entry_count_out_of_range");
  if (centralOffset + centralSize !== eocd || centralOffset > eocd)
    return reject("central_directory_bounds_invalid");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const names = new Set();
  const entryNames = [];
  const ranges = [];
  let cursor = centralOffset;
  let totalUncompressed = 0;
  const excludedCandidates = [];
  let excludedCandidateCount = 0;

  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE)
      return reject("central_directory_invalid");
    const madeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const startDisk = view.getUint16(cursor + 34, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > eocd || nameLength < 1) return reject("central_record_bounds_invalid");
    if (startDisk !== 0 || compressed === 0xffffffff || uncompressed === 0xffffffff ||
        localOffset === 0xffffffff) return reject("zip64_or_multidisk_entry_unsupported");
    if ((flags & 0x0001) || (flags & 0x0040)) return reject("encrypted_entry");
    if (method !== 0 && method !== 8) return reject("compression_method_unsupported");

    let name;
    try { name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)); }
    catch { return reject("filename_encoding_invalid"); }
    if (!safeName(name)) return reject("unsafe_path");
    entryNames.push(name);
    const finding = sensitiveOrGeneratedName(name);
    if (finding) {
      excludedCandidateCount++;
      if (excludedCandidates.length < 100) excludedCandidates.push(Object.freeze({
        path: name.slice(0, 512),
        component: finding.component,
        category: finding.category
      }));
    }
    const key = name.normalize("NFC").toLocaleLowerCase("en-US");
    if (names.has(key)) return reject("duplicate_path");
    names.add(key);

    // Unix-origin archives encode the file type in the upper 16 bits.
    if ((madeBy >>> 8) === 3) {
      const unixMode = (externalAttributes >>> 16) & 0xffff;
      if ((unixMode & 0xf000) === 0xa000) return reject("symlink_entry");
    }

    if (uncompressed > MAX_ENTRY_BYTES) return reject("entry_size_limit");
    totalUncompressed += uncompressed;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) return reject("expanded_size_limit");
    if (uncompressed > 0 && (compressed === 0 ||
        uncompressed / compressed > MAX_COMPRESSION_RATIO))
      return reject("compression_ratio_limit");
    if (compressed === 0 && uncompressed !== 0) return reject("invalid_compressed_size");

    if (localOffset + 30 > centralOffset || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE)
      return reject("local_header_invalid");
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressed;
    if (localFlags !== flags || localMethod !== method ||
        dataStart > centralOffset || dataEnd > centralOffset)
      return reject("local_central_mismatch");
    let localName;
    try { localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength)); }
    catch { return reject("local_filename_encoding_invalid"); }
    if (localName !== name) return reject("local_central_name_mismatch");
    ranges.push([localOffset, dataEnd]);
    cursor = recordEnd;
  }

  if (cursor !== centralOffset + centralSize) return reject("central_directory_size_mismatch");
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i][0] < ranges[i - 1][1]) return reject("overlapping_entries");
  }
  if (excludedCandidateCount > 0) return {
    ...reject("sensitive_or_generated_content"),
    rejectedComponent: excludedCandidates[0].component,
    excludedCandidates: Object.freeze(excludedCandidates),
    excludedCandidateCount,
    excludedCandidatesTruncated: excludedCandidateCount > excludedCandidates.length
  };
  return { ok: true, value: Object.freeze({
    entryCount: totalEntries, uncompressedBytes: totalUncompressed,
    entries: Object.freeze(entryNames)
  }) };
}
