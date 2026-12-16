import JSZip from 'jszip';
import manifestRaw from '../../manifest.json?raw';
import backgroundRaw from '../../background.js?raw';
import nativeDialogBridgeRaw from '../../native-dialog-bridge.js?raw';
import contentRaw from '../../content.js?raw';
import excelParserRaw from '../../excel-parser.js?raw';
import xlsxLibRaw from '../../libs/xlsx.full.min.js?raw';
import popupHtmlRaw from '../../popup.html?raw';
import popupCssRaw from '../../popup.css?raw';
import popupJsRaw from '../../popup.js?raw';
import optionsHtmlRaw from '../../options.html?raw';
import optionsJsRaw from '../../options.js?raw';
import { EXTENSION_ICONS_BASE64 } from './extensionIcons';
import type { ScreeningSettings } from '../types/screening';

export const BUNDLED_ICON_NAMES = ['icon16.png', 'icon48.png', 'icon128.png'] as const;
export const EXTENSION_VERSION: string = (JSON.parse(manifestRaw).version as string) || '1.8.5';
export const EXTENSION_ZIP_FILENAME = `NAND_NCD_Automation_v${EXTENSION_VERSION}.zip`;

export interface ExtensionFileEntry {
  path: string;
  language: string;
  role: string;
  content: string;
}

export const EXTENSION_SOURCE_FILES: ExtensionFileEntry[] = [
  {
    path: 'manifest.json',
    language: 'json',
    role: 'Manifest V3 configuration in root directory with storage, activeTab, tabs, and scripting permissions',
    content: manifestRaw,
  },
  {
    path: 'background.js',
    language: 'javascript',
    role: 'Multi-tab service worker using Chrome Tabs API to attach to new CHO Screening tabs while keeping NCD Members open',
    content: backgroundRaw,
  },
  {
    path: 'native-dialog-bridge.js',
    language: 'javascript',
    role: 'MV3 MAIN-world bridge for safe, single-use Auto-YES handling of verified native window.confirm() portal dialogs',
    content: nativeDialogBridgeRaw,
  },
  {
    path: 'content.js',
    language: 'javascript',
    role: 'Dynamic 7-section DOM engine with sequential Patient No. Excel mapping, Auto-YES confirmation engine, existing-value protection, and Shadow DOM dock',
    content: contentRaw,
  },
  {
    path: 'excel-parser.js',
    language: 'javascript',
    role: 'Local browser SheetJS sequential Excel (.xlsx / .xls / .csv) parser for Patient 1..N rows with 1-based validation and template export',
    content: excelParserRaw,
  },
  {
    path: 'libs/xlsx.full.min.js',
    language: 'javascript',
    role: 'Bundled MV3-CSP-compliant SheetJS library for 100% local offline Excel parsing (zero external uploads)',
    content: xlsxLibRaw,
  },
  {
    path: 'popup.html',
    language: 'html',
    role: 'Dark Navy + Cyan extension dashboard popup showing patient, section, tab, and operator gate',
    content: popupHtmlRaw,
  },
  {
    path: 'popup.css',
    language: 'css',
    role: 'Dark Navy + Cyan + White styling for the extension popup',
    content: popupCssRaw,
  },
  {
    path: 'popup.js',
    language: 'javascript',
    role: 'Popup UI controller for automation controls, all 7 section gates, Oral/Cervical defaults, and audit logs',
    content: popupJsRaw,
  },
  {
    path: 'options.html',
    language: 'html',
    role: 'Full-page extension configuration for facility, Oral, Cervical, COPD, Excel manager, and error export',
    content: optionsHtmlRaw,
  },
  {
    path: 'options.js',
    language: 'javascript',
    role: 'Options page controller with selector & timing configuration',
    content: optionsJsRaw,
  },
];

export interface ManifestCheckResult {
  valid: boolean;
  manifestVersion: number;
  version: string;
  name: string;
  permissions: string[];
  hostPermissions: string[];
  fileCount: number;
  checks: { label: string; passed: boolean; detail: string }[];
}

export function validateExtensionPackage(): ManifestCheckResult {
  const parsed = JSON.parse(manifestRaw);
  const filePaths = new Set([
    ...EXTENSION_SOURCE_FILES.map((f) => f.path),
    ...BUNDLED_ICON_NAMES.map((k) => `icons/${k}`),
  ]);

  const referencedFiles = [
    parsed.background?.service_worker,
    parsed.action?.default_popup,
    parsed.options_page,
    ...(parsed.content_scripts || []).flatMap((c: { js?: string[] }) => c.js || []),
    ...Object.values(parsed.icons || {}),
    ...Object.values(parsed.action?.default_icon || {}),
  ].filter(Boolean) as string[];

  const uniqueReferenced = Array.from(new Set(referencedFiles));
  const allReferencedExist = uniqueReferenced.every((f) => filePaths.has(f));
  const noNestedManifest =
    EXTENSION_SOURCE_FILES.filter((f) => f.path.endsWith('manifest.json')).length === 1 &&
    filePaths.has('manifest.json');
  const exactPermissions =
    JSON.stringify(parsed.permissions) === JSON.stringify(['storage', 'activeTab', 'tabs', 'scripting']);

  return {
    valid: parsed.manifest_version === 3 && allReferencedExist && noNestedManifest && exactPermissions,
    manifestVersion: parsed.manifest_version,
    version: parsed.version || EXTENSION_VERSION,
    name: parsed.name,
    permissions: parsed.permissions || [],
    hostPermissions: parsed.host_permissions || [],
    fileCount: filePaths.size,
    checks: [
      {
        label: 'Manifest V3 Root Placement',
        passed: parsed.manifest_version === 3 && noNestedManifest,
        detail: 'manifest.json sits directly at the package root with zero nested manifests.',
      },
      {
        label: 'All Referenced Files Verified',
        passed: allReferencedExist,
        detail: `Verified ${uniqueReferenced.length} declared scripts, HTML pages, and icons (16, 48, 128px).`,
      },
      {
        label: 'Scoped Host Permission',
        passed: (parsed.host_permissions || []).includes('https://ekavach.nhm.up.gov.in/*'),
        detail: 'Restricted strictly to https://ekavach.nhm.up.gov.in/*.',
      },
      {
        label: 'Required MV3 Permissions',
        passed: exactPermissions,
        detail: 'Configured strictly with storage, activeTab, tabs, and scripting permissions.',
      },
    ],
  };
}

function patchDefaultSettingsInBackground(rawBackground: string, customSettings?: ScreeningSettings): string {
  if (!customSettings) return rawBackground;
  const replacementBlock = `const DEFAULT_SETTINGS = ${JSON.stringify(
    {
      automationEnabled: true,
      autoSaveContinue: true,
      autoConfirmPortalDialogs: true,
      developerDebugMode: false,
      patientDetection: {
        autoExamineDetection: true,
        autoSkipDisabledExamine: true,
        examineRecheckMs: 1200,
      },
      infiniteScroll: {
        enabled: true,
        loadMoreButtonEnabled: true,
        maxScrollAttempts: 3,
        maxScrollLoadsPerPatient: 40,
      },
      excelMapping: {
        sequentialMappingEnabled: true,
        preserveExistingPortalValues: true,
      },
      approvedConfirmationPatterns: [
        'are you sure you want to save',
        'are you sure you want to submit',
        'are you sure you want to continue',
        'are you sure you want to proceed',
        'are you sure want to submit',
        'are you sure want to save',
        'are you sure want to continue',
        'do you want to save',
        'do you want to submit',
        'do you want to continue',
        'do you want to proceed',
        'confirm to save',
        'confirm to submit',
        'confirm to continue',
        'confirm submission',
        'submit screening',
        'save and continue',
        'save & continue',
        'once submitted',
        'cannot be edited after',
        'verify entered details',
        'are you sure you want to confirm',
      ],
      healthInfrastructure: customSettings.healthInfrastructure,
      dyspnoeaSeverity: customSettings.dyspnoeaSeverity,
      oralMouthIssue: customSettings.oralMouthIssue,
      copdCough: customSettings.copdCough,
      medicalHistory: customSettings.medicalHistory,
      cervicalQuestions: customSettings.cervicalQuestions,
      timings: {
        stepDelayMs: 100,
        elementTimeoutMs: 15000,
        saveTimeoutMs: 20000,
      },
      selectors: {
        membersTableRow: "table tbody tr, .table tbody tr, [role='row']",
        examineButtonText: 'Examine',
        performScreeningText: 'Perform Screening',
        saveContinueText: 'Save & Continue',
        confirmActionTitle: 'CONFIRM ACTION',
        infoPatientTitle: 'Information for Patient',
      },
    },
    null,
    2
  )};`;

  return rawBackground.replace(/const DEFAULT_SETTINGS = \{[\s\S]*?\n\};/, replacementBlock);
}

export const STATIC_EXTENSION_ZIP_URL = `/${EXTENSION_ZIP_FILENAME}?v=${EXTENSION_VERSION}`;

export async function downloadExtensionZip(customSettings?: ScreeningSettings): Promise<void> {
  const parsedManifest = JSON.parse(manifestRaw);
  const liveVersion = String(parsedManifest.version || '').trim();
  if (!liveVersion || liveVersion !== EXTENSION_VERSION) {
    throw new Error(`Extension manifest version mismatch (expected ${EXTENSION_VERSION}, got ${liveVersion || 'empty'}).`);
  }

  const zip = new JSZip();

  for (const file of EXTENSION_SOURCE_FILES) {
    const content =
      file.path === 'background.js'
        ? patchDefaultSettingsInBackground(file.content, customSettings)
        : file.content;
    zip.file(file.path, content, { binary: false });
  }

  for (const iconName of BUNDLED_ICON_NAMES) {
    const b64 = EXTENSION_ICONS_BASE64[iconName];
    if (b64) {
      zip.file(`icons/${iconName}`, b64, { base64: true });
    }
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    mimeType: 'application/zip',
  });

  // Verify the generated ZIP's internal manifest.json version against the live project version before downloading
  const verifiedZip = await JSZip.loadAsync(blob);
  const zippedManifestEntry = verifiedZip.file('manifest.json');
  if (!zippedManifestEntry) {
    throw new Error('Generated extension ZIP is missing root manifest.json.');
  }
  const zippedManifest = JSON.parse(await zippedManifestEntry.async('string'));
  if (zippedManifest.manifest_version !== 3 || String(zippedManifest.version || '').trim() !== liveVersion) {
    throw new Error(
      `Generated extension ZIP manifest verification failed (expected MV3 v${liveVersion}, got MV${zippedManifest.manifest_version} v${zippedManifest.version || 'empty'}).`
    );
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `NAND_NCD_Automation_v${liveVersion}.zip`;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
