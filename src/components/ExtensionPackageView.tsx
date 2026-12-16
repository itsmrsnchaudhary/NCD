import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Check,
  ShieldCheck,
} from 'lucide-react';
import {
  EXTENSION_SOURCE_FILES,
  EXTENSION_ZIP_FILENAME,
  STATIC_EXTENSION_ZIP_URL,
  downloadExtensionZip,
  validateExtensionPackage,
} from '../data/extensionBundle';
import { EXTENSION_ICONS_BASE64 } from '../data/extensionIcons';
import type { ScreeningSettings } from '../types/screening';

interface ExtensionPackageViewProps {
  settings: ScreeningSettings;
}

export const ExtensionPackageView: React.FC<ExtensionPackageViewProps> = ({ settings }) => {
  const [selectedPath, setSelectedPath] = useState<string>('manifest.json');
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const validation = useMemo(() => validateExtensionPackage(), []);
  const selectedFile =
    EXTENSION_SOURCE_FILES.find((f) => f.path === selectedPath) || EXTENSION_SOURCE_FILES[0];

  const handleCopy = async () => {
    await navigator.clipboard.writeText(selectedFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadExtensionZip(settings);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white">Chrome Extension Package &amp; Source Code</h2>
          <p className="text-sm text-slate-400 mt-1">
            Inspect every Manifest V3 source file, verify package integrity, and download the ZIP archive ready for Chrome Load Unpacked.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <a
            href={STATIC_EXTENSION_ZIP_URL}
            download={EXTENSION_ZIP_FILENAME}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold text-slate-200 bg-[#0D192E] border border-[#243B61] hover:border-cyan-400 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            Direct ZIP File
          </a>
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-bold text-[#04101E] bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            {downloading ? 'Building ZIP Package...' : 'Download With My Settings'}
          </button>
        </div>
      </div>

      {/* Manifest Validation Summary */}
      <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Manifest V3 Load-Unpacked Integrity Check
          </div>
          <div className="text-xs font-mono text-slate-400 tabular-nums">
            v{validation.version} · {validation.fileCount} package files · Manifest v{validation.manifestVersion} ·{' '}
            <span className="text-emerald-400">{validation.valid ? 'Verified Ready' : 'Check Failed'}</span>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {validation.checks.map((c) => (
            <div key={c.label} className="bg-[#070E1A] border border-[#162642] rounded-lg p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400 mb-1">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                {c.label}
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">{c.detail}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Source File Browser */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-300 mb-3 px-2">
              <FolderOpen className="w-4 h-4 text-cyan-400" />
              NAND_NCD_Automation/
            </div>
            <div className="space-y-1">
              {EXTENSION_SOURCE_FILES.map((file) => {
                const active = file.path === selectedFile.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left px-3 py-2 rounded-lg text-xs font-mono transition-colors flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                        : 'text-slate-300 hover:bg-[#122038] border border-transparent'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      {file.path}
                    </span>
                    <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                      {(file.content.length / 1024).toFixed(1)} KB
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Generated PNG Icons Preview */}
          <div className="mt-5 pt-4 border-t border-[#1A2C4A]">
            <div className="text-xs font-semibold text-slate-300 mb-2.5 px-1">
              icons/ (Bundled PNG Assets)
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(['icon16.png', 'icon48.png', 'icon128.png'] as const).map((name) => (
                <div
                  key={name}
                  className="bg-[#070E1A] border border-[#162642] rounded-lg p-2 flex flex-col items-center gap-1.5"
                >
                  <img
                    src={`data:image/png;base64,${EXTENSION_ICONS_BASE64[name]}`}
                    alt={name}
                    className="w-8 h-8 object-contain"
                  />
                  <span className="text-[10px] font-mono text-slate-400">{name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-8 bg-[#0C1629] border border-[#1A2C4A] rounded-xl overflow-hidden flex flex-col">
          <div className="bg-[#091223] border-b border-[#1A2C4A] px-4 py-3 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm font-mono font-semibold text-cyan-300">{selectedFile.path}</div>
              <div className="text-xs text-slate-400 truncate">{selectedFile.role}</div>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold text-slate-200 bg-[#122038] border border-[#243B61] hover:border-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Code'}
            </button>
          </div>
          <pre className="p-4 text-xs font-mono text-slate-200 overflow-auto max-h-[480px] leading-relaxed bg-[#060C18]">
            <code>{selectedFile.content}</code>
          </pre>
        </div>
      </div>

      {/* Installation & Testing Instructions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5">
          <h3 className="text-sm font-semibold text-cyan-300 mb-3">
            01. Chrome Developer Mode Installation Guide
          </h3>
          <ol className="space-y-2.5 text-sm text-slate-300 list-decimal list-inside">
            <li>
              Click <strong className="text-white">Download Extension ZIP</strong> above and save{' '}
              <code className="text-xs text-cyan-300">{EXTENSION_ZIP_FILENAME}</code>.
            </li>
            <li>
              Extract the ZIP into a dedicated folder (confirm{' '}
              <code className="text-xs text-cyan-300">manifest.json</code> sits directly inside that folder with no nested subfolder).
            </li>
            <li>
              Open Google Chrome and go to <code className="text-xs text-cyan-300">chrome://extensions</code>.
            </li>
            <li>
              Switch on <strong className="text-white">Developer mode</strong> in the top-right corner.
            </li>
            <li>
              Click <strong className="text-white">Load unpacked</strong> and select the extracted folder containing{' '}
              <code className="text-xs text-cyan-300">manifest.json</code>.
            </li>
            <li>
              Pin <strong className="text-white">NAND NCD Automation</strong> to your Chrome toolbar.
            </li>
          </ol>
        </div>

        <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5">
          <h3 className="text-sm font-semibold text-cyan-300 mb-3">
            02. Portal Verification &amp; Testing Protocol
          </h3>
          <ol className="space-y-2.5 text-sm text-slate-300 list-decimal list-inside">
            <li>
              Log into the official portal manually at{' '}
              <code className="text-xs text-cyan-300 break-all">
                https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncd/members
              </code>
              .
            </li>
            <li>
              Open the extension popup, verify connection status shows{' '}
              <strong className="text-emerald-400">Connected to eKavach Portal</strong>, and set patient count to{' '}
              <strong className="text-white">1</strong> for your first verification pass.
            </li>
            <li>
              Confirm <strong className="text-white">Personal History</strong> preserves existing values and prompts for actual measured Height/Weight.
            </li>
            <li>
              Enter actual measured BP and Heart Rate on <strong className="text-white">Hypertension</strong>, then explicitly approve the{' '}
              <code className="text-xs text-amber-300">CONFIRM ACTION</code> popup.
            </li>
            <li>
              Enter only the measured <strong className="text-white">Random</strong> blood glucose value on{' '}
              <strong className="text-white">Diabetes</strong>, verify <strong className="text-white">COPD</strong> cough &amp; exact Dyspnoea match, and acknowledge{' '}
              <code className="text-xs text-cyan-300">Information for Patient</code> before clicking Close.
            </li>
          </ol>
        </div>
      </div>
    </div>
  );
};
