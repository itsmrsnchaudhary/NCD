import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const EXTENSION_REQUIRED_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'native-dialog-bridge.js',
  'excel-parser.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'options.html',
  'options.js',
  'libs/xlsx.full.min.js',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Permanent Automatic Version Increment Rule (MAJOR.MINOR.PATCH):
 * - Rule A: Patch < 9 -> increment patch by 1 (e.g. 1.8.4 -> 1.8.5).
 * - Rule B: Patch == 9 and minor != 9 -> reset patch to 0 and increment minor (e.g. 1.8.9 -> 1.9.0, 1.10.9 -> 1.11.0).
 * - Rule C: Patch == 9 and minor == 9 -> reset minor & patch to 0 and increment major (e.g. 1.9.9 -> 2.0.0, 2.9.9 -> 3.0.0).
 */
export function incrementAutomationVersion(currentVersion) {
  const match = String(currentVersion || '').trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid MAJOR.MINOR.PATCH version: ${currentVersion}`);
  }
  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);
  if (patch < 9) {
    patch += 1;
  } else if (minor === 9) {
    major += 1;
    minor = 0;
    patch = 0;
  } else {
    minor += 1;
    patch = 0;
  }
  return `${major}.${minor}.${patch}`;
}

/**
 * Permanent ZIP version management rule:
 * - Always reads the live version directly from root manifest.json.
 * - Always generates a fresh ZIP from the latest updated extension source files.
 * - Always removes any stale/older NAND_NCD_Automation*.zip archives in public/.
 * - Reopens and verifies the generated ZIP's internal manifest.json version and
 *   byte-for-byte file integrity before returning.
 */
export async function buildAndVerifyExtensionZip(rootDir = ROOT_DIR) {
  const manifestPath = path.join(rootDir, 'manifest.json');
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestRaw);

  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  const version = String(manifest.version || '').trim();
  if (!version) {
    throw new Error('manifest.json is missing a valid version string.');
  }

  const zipFilename = `NAND_NCD_Automation_v${version}.zip`;
  const publicDir = path.join(rootDir, 'public');
  fs.mkdirSync(publicDir, { recursive: true });

  const zip = new JSZip();
  const sourceHashes = new Map();

  for (const relPath of EXTENSION_REQUIRED_FILES) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Required extension file missing: ${relPath}`);
    }
    const buf = fs.readFileSync(absPath);
    sourceHashes.set(relPath, sha256(buf));
    zip.file(relPath, buf, { binary: true });
  }

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  if (zipBuffer.subarray(0, 4).toString('hex') !== '504b0304') {
    throw new Error('Generated extension archive does not have valid ZIP header bytes.');
  }

  const outPath = path.join(publicDir, zipFilename);
  const tmpPath = `${outPath}.tmp`;
  fs.writeFileSync(tmpPath, zipBuffer);
  fs.renameSync(tmpPath, outPath);

  // Remove any stale/older extension ZIPs so outdated builds are never served
  for (const entry of fs.readdirSync(publicDir)) {
    if (/^NAND_NCD_Automation.*\.zip$/i.test(entry) && entry !== zipFilename) {
      fs.unlinkSync(path.join(publicDir, entry));
    }
  }

  // Reopen & verify generated ZIP contents and internal manifest.json version
  const verifyZip = await JSZip.loadAsync(fs.readFileSync(outPath));
  const actualEntries = Object.values(verifyZip.files)
    .filter((f) => !f.dir)
    .map((f) => f.name)
    .sort();
  const expectedEntries = [...EXTENSION_REQUIRED_FILES].sort();

  if (JSON.stringify(actualEntries) !== JSON.stringify(expectedEntries)) {
    throw new Error(
      `ZIP file list mismatch. Expected ${expectedEntries.length} files, found ${actualEntries.length}.`
    );
  }

  const zippedManifestEntry = verifyZip.file('manifest.json');
  if (!zippedManifestEntry) {
    throw new Error('Verified ZIP is missing root manifest.json.');
  }
  const zippedManifest = JSON.parse(await zippedManifestEntry.async('string'));
  if (zippedManifest.manifest_version !== 3 || zippedManifest.version !== version) {
    throw new Error(
      `ZIP internal manifest mismatch: expected MV3 v${version}, got MV${zippedManifest.manifest_version} v${zippedManifest.version}`
    );
  }

  for (const relPath of EXTENSION_REQUIRED_FILES) {
    const entry = verifyZip.file(relPath);
    const extractedBuf = await entry.async('nodebuffer');
    if (sha256(extractedBuf) !== sourceHashes.get(relPath)) {
      throw new Error(`ZIP integrity hash mismatch for ${relPath}`);
    }
  }

  return {
    version,
    zipFilename,
    outPath,
    bytes: zipBuffer.length,
    fileCount: actualEntries.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  buildAndVerifyExtensionZip()
    .then((res) => {
      console.log(
        `EXTENSION_ZIP_VERIFIED file=${res.zipFilename} version=${res.version} files=${res.fileCount} bytes=${res.bytes}`
      );
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
