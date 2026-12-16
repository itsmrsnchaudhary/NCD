import React, { useState } from 'react';
import { RotateCcw, Save, CheckCircle2 } from 'lucide-react';
import {
  CERVICAL_QUESTIONS_LIST,
  DEFAULT_SCREENING_SETTINGS,
  DYSPNOEA_OPTIONS,
  MEDICAL_HISTORY_LIST,
  type ScreeningSettings,
  type YesNo,
} from '../types/screening';

interface SettingsPanelProps {
  settings: ScreeningSettings;
  onSave: (next: ScreeningSettings) => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ settings, onSave }) => {
  const [draft, setDraft] = useState<ScreeningSettings>(settings);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const handleSave = () => {
    onSave(draft);
    setSavedNotice('Settings saved locally and synced with the ZIP packager defaults.');
    setTimeout(() => setSavedNotice(null), 3500);
  };

  const handleRestoreDefaults = () => {
    setDraft(DEFAULT_SCREENING_SETTINGS);
    onSave(DEFAULT_SCREENING_SETTINGS);
    setSavedNotice('Restored default screening settings (Facility: PETHIYA).');
    setTimeout(() => setSavedNotice(null), 3500);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white">Screening Settings</h2>
          <p className="text-sm text-slate-400 mt-1">
            Configure facility, Oral, Cervical (female only), COPD, and Personal History presets directly. Uploaded Excel numeric measurements are entered verbatim with no predefined min/max ranges, and any pre-filled portal value is always preserved unchanged.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleRestoreDefaults}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#0D192E] border border-[#1E3251] hover:border-cyan-500/50 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restore Defaults
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-[#04101E] bg-cyan-400 hover:bg-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            Save Settings
          </button>
        </div>
      </div>

      {savedNotice && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-emerald-950/50 border border-emerald-500/40 text-emerald-200 text-sm">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {savedNotice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-cyan-300">Facility, Oral &amp; COPD Defaults</h3>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Health Infrastructure (Filled Only When Blank)
            </label>
            <input
              type="text"
              value={draft.healthInfrastructure}
              onChange={(e) => setDraft({ ...draft, healthInfrastructure: e.target.value })}
              className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Severity of Dyspnoea (Exact Portal Option Match)
            </label>
            <select
              value={draft.dyspnoeaSeverity}
              onChange={(e) => setDraft({ ...draft, dyspnoeaSeverity: e.target.value })}
              className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-400"
            >
              {DYSPNOEA_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-400 mt-1.5">
              If this exact option is absent on the portal, the extension pauses and reports an error rather than selecting a fallback.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Oral — Any issues in mouth?
              </label>
              <select
                value={draft.oralMouthIssue}
                onChange={(e) => setDraft({ ...draft, oralMouthIssue: e.target.value as YesNo })}
                className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-400"
              >
                <option value="No">No</option>
                <option value="Yes">Yes</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                COPD — Do you now have cough?
              </label>
              <select
                value={draft.copdCough}
                onChange={(e) => setDraft({ ...draft, copdCough: e.target.value as YesNo })}
                className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-400"
              >
                <option value="No">No</option>
                <option value="Yes">Yes</option>
              </select>
            </div>
          </div>

          <div className="pt-2 border-t border-[#162642]">
            <div className="text-xs font-semibold text-slate-200 mb-1">Breast Section Policy (Female Only)</div>
            <p className="text-xs text-slate-400">
              When the Breast section is present for a female patient, only Health Infrastructure is populated if blank. All clinical breast examination fields remain untouched.
            </p>
          </div>
        </div>

        <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5">
          <h3 className="text-sm font-semibold text-cyan-300 mb-1">
            Personal History Answers (9 Conditions)
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Applied only when blank after operator verification. Existing portal answers are always preserved.
          </p>
          <div className="divide-y divide-[#162642]">
            {MEDICAL_HISTORY_LIST.map((item) => (
              <div key={item.key} className="py-2 flex items-center justify-between gap-4">
                <span className="text-sm text-slate-200">{item.label}</span>
                <select
                  value={draft.medicalHistory[item.key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      medicalHistory: {
                        ...draft.medicalHistory,
                        [item.key]: e.target.value as YesNo,
                      },
                    })
                  }
                  className="bg-[#070E1A] border border-[#243B61] rounded-md px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-cyan-400"
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-2 bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5">
          <h3 className="text-sm font-semibold text-cyan-300 mb-1">
            Cervical Screening Defaults (Female Patients Only · 7 Questions)
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Processed only when the Cervical tab exists for the patient. Each answer requires operator verification and preserves any pre-filled portal response.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {CERVICAL_QUESTIONS_LIST.map((item) => (
              <div
                key={item.key}
                className="bg-[#070E1A] border border-[#1A2C4A] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-4"
              >
                <span className="text-sm text-slate-200">{item.label}</span>
                <select
                  value={draft.cervicalQuestions[item.key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      cervicalQuestions: {
                        ...draft.cervicalQuestions,
                        [item.key]: e.target.value as YesNo,
                      },
                    })
                  }
                  className="bg-[#0E1B32] border border-[#243B61] rounded-md px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-cyan-400 shrink-0"
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
