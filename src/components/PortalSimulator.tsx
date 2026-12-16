import React from 'react';
import {
  ChevronDown,
  AlertTriangle,
  Info,
  CheckCircle2,
  ShieldAlert,
  Globe,
  Lock,
} from 'lucide-react';
import {
  CERVICAL_QUESTIONS_LIST,
  DYSPNOEA_OPTIONS,
  MEDICAL_HISTORY_LIST,
  SECTION_KEY_TO_STAGE,
  type CervicalQuestionsDefaults,
  type MedicalHistoryDefaults,
  type ScreeningSectionKey,
  type ScreeningSettings,
  type ScreeningStage,
  type SimulatedPatientRow,
  type YesNo,
} from '../types/screening';

export interface PortalFormDraft {
  healthInfrastructure: string;
  healthInfraPreserved: boolean;
  medicalHistory: MedicalHistoryDefaults;
  preservedMedicalKeys: (keyof MedicalHistoryDefaults)[];
  height: string;
  heightPreserved: boolean;
  weight: string;
  weightPreserved: boolean;
  systolic: string;
  systolicPreserved: boolean;
  diastolic: string;
  diastolicPreserved: boolean;
  heartRate: string;
  heartRatePreserved: boolean;
  randomGlucose: string;
  randomGlucosePreserved: boolean;
  oralMouthIssue: YesNo;
  oralPreserved: boolean;
  cervicalQuestions: CervicalQuestionsDefaults;
  preservedCervicalKeys: (keyof CervicalQuestionsDefaults)[];
  copdCough: YesNo;
  copdCoughPreserved: boolean;
  dyspnoeaSeverity: string;
  dyspnoeaPreserved: boolean;
}

interface PortalSimulatorProps {
  stage: ScreeningStage;
  patients: SimulatedPatientRow[];
  completedIds: string[];
  skippedIds: string[];
  activePatientId: string | null;
  activePatientName: string;
  activeAvailableSections: ScreeningSectionKey[];
  processedSections: ScreeningSectionKey[];
  screeningTabOpen: boolean;
  activeChromeTab: 'members' | 'screening';
  openExamineRowId: string | null;
  formDraft: PortalFormDraft;
  settings: ScreeningSettings;
  showConfirmModal: boolean;
  showInfoModal: boolean;
  onSelectChromeTab: (tab: 'members' | 'screening') => void;
  onManualExamineToggle: (patientId: string) => void;
  onManualPerformScreening: (patientId: string) => void;
  onUpdateDraft: (patch: Partial<PortalFormDraft>) => void;
  onUpdateMedicalHistory: (key: keyof MedicalHistoryDefaults, value: YesNo) => void;
  onUpdateCervicalQuestion: (key: keyof CervicalQuestionsDefaults, value: YesNo) => void;
  onTriggerSafetyTest: (kind: 'missing_field' | 'session_expired' | 'dyspnoea_missing') => void;
}

export const PortalSimulator: React.FC<PortalSimulatorProps> = ({
  stage,
  patients,
  completedIds,
  skippedIds,
  activePatientId,
  activePatientName,
  activeAvailableSections,
  processedSections,
  screeningTabOpen,
  activeChromeTab,
  openExamineRowId,
  formDraft,
  settings,
  showConfirmModal,
  showInfoModal,
  onSelectChromeTab,
  onManualExamineToggle,
  onManualPerformScreening,
  onUpdateDraft,
  onUpdateMedicalHistory,
  onUpdateCervicalQuestion,
  onTriggerSafetyTest,
}) => {
  const isScreeningStage =
    stage === 'Personal History' ||
    stage === 'Hypertension' ||
    stage === 'Diabetes' ||
    stage === 'Oral' ||
    stage === 'Breast' ||
    stage === 'Cervical' ||
    stage === 'COPD';

  const showingScreeningTab = screeningTabOpen && activeChromeTab === 'screening' && isScreeningStage;

  const currentUrl =
    showingScreeningTab && activePatientId
      ? `https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncdmember/${activePatientId}?selectedTab=true&screenCode=CHO_SCREENING`
      : 'https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncd/members';

  const hNum = parseFloat(formDraft.height);
  const wNum = parseFloat(formDraft.weight);
  const calculatedBmi =
    Number.isFinite(hNum) && Number.isFinite(wNum) && hNum > 0
      ? (wNum / Math.pow(hNum / 100, 2)).toFixed(1)
      : '--';

  return (
    <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl overflow-hidden flex flex-col">
      {/* Simulated Multi-Tab Chrome Strip */}
      <div className="bg-[#060D1A] border-b border-[#1A2C4A] px-3 pt-2 flex items-end gap-1.5">
        <button
          type="button"
          onClick={() => onSelectChromeTab('members')}
          className={`px-3.5 py-2 rounded-t-lg text-xs font-medium border-t border-x transition-colors whitespace-nowrap ${
            !showingScreeningTab
              ? 'bg-[#091223] border-[#1A2C4A] text-white'
              : 'bg-[#070E1A] border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Tab 1 · NCD Members (Kept Open)
        </button>

        {screeningTabOpen && activePatientId && (
          <button
            type="button"
            onClick={() => onSelectChromeTab('screening')}
            className={`px-3.5 py-2 rounded-t-lg text-xs font-medium border-t border-x transition-colors whitespace-nowrap ${
              showingScreeningTab
                ? 'bg-[#091223] border-cyan-500/50 text-cyan-300'
                : 'bg-[#070E1A] border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Tab 2 · CHO Screening — {activePatientId}
          </button>
        )}
      </div>

      {/* Simulated Browser URL & Safety Controls */}
      <div className="bg-[#091223] border-b border-[#1A2C4A] px-4 py-2.5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <Globe className="w-4 h-4 text-cyan-400 shrink-0" />
          <div className="text-xs font-mono text-slate-300 truncate bg-[#060C18] border border-[#1A2C4A] rounded-md px-3 py-1.5 flex-1">
            {currentUrl}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onTriggerSafetyTest('session_expired')}
            className="text-xs text-slate-400 hover:text-amber-300 px-2.5 py-1.5 rounded-md border border-[#1E3251] hover:border-amber-500/40 transition-colors whitespace-nowrap shrink-0"
            title="Simulate portal session expiry to verify auto-pause safety"
          >
            Test Session Timeout
          </button>
          <button
            type="button"
            onClick={() => onTriggerSafetyTest('dyspnoea_missing')}
            className="text-xs text-slate-400 hover:text-rose-300 px-2.5 py-1.5 rounded-md border border-[#1E3251] hover:border-rose-500/40 transition-colors whitespace-nowrap shrink-0"
            title="Simulate missing exact dropdown option to verify safety halt"
          >
            Test Missing Option
          </button>
        </div>
      </div>

      {/* Portal Viewport */}
      <div className="relative p-5 bg-[#0A1324] min-h-[540px] flex-1">
        {/* Portal Sub-header */}
        <div className="flex items-center justify-between border-b border-[#1A2C4A] pb-3 mb-4 gap-4">
          <div className="min-w-0">
            <div className="text-xs text-cyan-400 font-medium">
              UP NHM eKavach Portal Sandbox · Multi-Tab Dynamic 7-Section Workflow
            </div>
            <h3 className="text-base font-semibold text-white mt-0.5 truncate">
              {showingScreeningTab
                ? `CHO Screening · ${activePatientId}${activePatientName ? ` — ${activePatientName}` : ''}`
                : 'NCD Members Directory'}
            </h3>
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
            Facility: {formDraft.healthInfrastructure || settings.healthInfrastructure}
          </div>
        </div>

        {/* PHASE A: NCD MEMBERS LIST */}
        {!showingScreeningTab && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#1A2C4A] text-xs text-slate-400">
                  <th className="py-2.5 px-3 font-medium">Patient ID</th>
                  <th className="py-2.5 px-3 font-medium">Name</th>
                  <th className="py-2.5 px-3 font-medium">Age / Sex</th>
                  <th className="py-2.5 px-3 font-medium">Dynamic Sections</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#15243E] text-sm">
                {patients.map((p) => {
                  const isDone = completedIds.includes(p.patientId);
                  const isSkipped = skippedIds.includes(p.patientId);
                  const isTarget = activePatientId === p.patientId;
                  const menuOpen = openExamineRowId === p.patientId;
                  const isButtonDisabled = isDone || p.examineState === 'disabled';
                  const isMissingButton = p.examineState === 'missing';
                  const hasPerformOption = p.examineState === 'enabled';

                  return (
                    <tr
                      key={p.patientId}
                      className={`transition-colors ${
                        isTarget
                          ? 'bg-cyan-950/30'
                          : isSkipped
                          ? 'bg-[#08101E]/60'
                          : 'hover:bg-[#0F1D36]'
                      }`}
                    >
                      <td className="py-2.5 px-3 font-mono text-xs text-cyan-300 tabular-nums whitespace-nowrap">
                        {p.patientId}
                      </td>
                      <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                        {p.patientName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 font-mono text-xs tabular-nums whitespace-nowrap">
                        {p.ageGender}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 text-xs">
                        {p.availableSections.length} sections ({p.availableSections.map((k) => SECTION_KEY_TO_STAGE[k]).join(', ')})
                      </td>
                      <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                        {isDone ? (
                          <span className="text-emerald-400 inline-flex items-center gap-1.5 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Screened &amp; Verified
                          </span>
                        ) : isSkipped ? (
                          <span className="text-amber-400 font-medium">Auto-Skipped</span>
                        ) : isTarget ? (
                          <span className="text-cyan-300 font-medium">Active in Tab 2</span>
                        ) : p.examineState === 'disabled' ? (
                          <span className="text-slate-500">Examine Disabled (Grey)</span>
                        ) : p.examineState === 'missing' ? (
                          <span className="text-slate-500">No Examine Action</span>
                        ) : p.examineState === 'no_perform_screening' ? (
                          <span className="text-slate-400">No Perform Screening</span>
                        ) : (
                          <span className="text-sky-300">Eligible</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right relative">
                        {isMissingButton ? (
                          <span className="text-xs text-slate-600 font-mono">—</span>
                        ) : (
                          <div className="inline-block relative">
                            <button
                              type="button"
                              disabled={isButtonDisabled}
                              onClick={() => onManualExamineToggle(p.patientId)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                                isButtonDisabled
                                  ? 'bg-slate-700/40 text-slate-500 border border-slate-700/60 cursor-not-allowed'
                                  : 'bg-sky-500/20 text-sky-300 border border-sky-400/50 hover:bg-sky-500/30'
                              }`}
                            >
                              Examine
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>

                            {menuOpen && !isButtonDisabled && (
                              <div className="absolute right-0 mt-1.5 w-48 bg-[#0E1C34] border border-cyan-500/50 rounded-lg shadow-xl z-20 py-1 text-left">
                                {hasPerformOption ? (
                                  <button
                                    type="button"
                                    onClick={() => onManualPerformScreening(p.patientId)}
                                    className="w-full text-left px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500/20 hover:text-cyan-200 transition-colors"
                                  >
                                    Perform Screening
                                  </button>
                                ) : (
                                  <div className="px-3 py-1.5 text-[11px] text-amber-300">
                                    Perform Screening Unavailable
                                  </div>
                                )}
                                <div className="px-3 py-1.5 text-[11px] text-slate-500">
                                  View Previous Records
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* PHASE B: DYNAMIC SCREENING TABS (ONLY AVAILABLE SECTIONS FOR CURRENT PATIENT) */}
        {showingScreeningTab && (
          <div>
            {/* Dynamic Tab Strip */}
            <div className="flex flex-wrap border-b border-[#1A2C4A] mb-5 gap-1">
              {activeAvailableSections.map((secKey, idx) => {
                const tabStage = SECTION_KEY_TO_STAGE[secKey];
                const active = stage === tabStage;
                const done = processedSections.includes(secKey);
                return (
                  <div
                    key={secKey}
                    className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                      active
                        ? 'border-cyan-400 text-cyan-300 bg-[#0E1D36]'
                        : done
                        ? 'border-emerald-500/60 text-emerald-400'
                        : 'border-transparent text-slate-500'
                    }`}
                  >
                    {idx + 1}. {tabStage}
                  </div>
                );
              })}
            </div>

            {/* Common Health Infrastructure Row (Preserved if already filled) */}
            <div className="mb-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1.5">
                  <span>Health Infrastructure</span>
                  {formDraft.healthInfraPreserved && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-400">
                      <Lock className="w-3 h-3" /> Pre-filled · Preserved
                    </span>
                  )}
                </label>
                <select
                  value={formDraft.healthInfrastructure}
                  disabled={formDraft.healthInfraPreserved}
                  onChange={(e) => onUpdateDraft({ healthInfrastructure: e.target.value })}
                  className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65 disabled:cursor-not-allowed"
                >
                  <option value={settings.healthInfrastructure}>{settings.healthInfrastructure}</option>
                  <option value="PETHIYA">PETHIYA</option>
                  <option value="CHC MAIN">CHC MAIN</option>
                  <option value="PHC NORTH">PHC NORTH</option>
                </select>
              </div>
              <div className="flex items-end">
                <div className="text-xs text-slate-400 pb-2">
                  Available sections detected:{' '}
                  <span className="font-mono text-cyan-300">{activeAvailableSections.length}</span>
                  {' · '}
                  <span className="text-slate-400">Skipped sections never treated as errors</span>
                </div>
              </div>
            </div>

            {/* SECTION 1: PERSONAL HISTORY */}
            {stage === 'Personal History' && (
              <div className="space-y-5">
                <div>
                  <h4 className="text-xs font-semibold text-cyan-300 mb-2.5">
                    Medical History (Verify Against Patient Record · Pre-Filled Answers Preserved)
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {MEDICAL_HISTORY_LIST.map((item) => {
                      const val = formDraft.medicalHistory[item.key];
                      const preserved = formDraft.preservedMedicalKeys.includes(item.key);
                      return (
                        <div
                          key={item.key}
                          className="bg-[#070E1A] border border-[#1A2C4A] rounded-lg p-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs text-slate-200 truncate" title={item.label}>
                              {item.label.replace('Ever Diagnosed for ', '')}
                            </div>
                            {preserved && (
                              <div className="text-[11px] text-amber-400">Preserved</div>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-xs">
                            <label className="inline-flex items-center gap-1 cursor-pointer text-slate-300">
                              <input
                                type="radio"
                                name={`mh-${item.key}`}
                                checked={val === 'Yes'}
                                disabled={preserved}
                                onChange={() => onUpdateMedicalHistory(item.key, 'Yes')}
                                className="accent-cyan-400"
                              />
                              Yes
                            </label>
                            <label className="inline-flex items-center gap-1 cursor-pointer text-slate-300">
                              <input
                                type="radio"
                                name={`mh-${item.key}`}
                                checked={val === 'No'}
                                disabled={preserved}
                                onChange={() => onUpdateMedicalHistory(item.key, 'No')}
                                className="accent-cyan-400"
                              />
                              No
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-cyan-300 mb-2.5">
                    Personal Examination (Actual Measured Values Only)
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">
                        Height (cm){formDraft.heightPreserved ? ' · Preserved' : ''}
                      </label>
                      <input
                        type="number"
                        value={formDraft.height}
                        disabled={formDraft.heightPreserved}
                        onChange={(e) => onUpdateDraft({ height: e.target.value })}
                        placeholder="Actual measured cm"
                        className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65 disabled:cursor-not-allowed"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">
                        Weight (kg){formDraft.weightPreserved ? ' · Preserved' : ''}
                      </label>
                      <input
                        type="number"
                        value={formDraft.weight}
                        disabled={formDraft.weightPreserved}
                        onChange={(e) => onUpdateDraft({ weight: e.target.value })}
                        placeholder="Actual measured kg"
                        className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65 disabled:cursor-not-allowed"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">Auto-Calculated BMI</label>
                      <div className="w-full bg-[#0D1A30] border border-[#1A2C4A] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-cyan-300">
                        {calculatedBmi} {calculatedBmi !== '--' ? 'kg/m²' : ''}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 2: HYPERTENSION */}
            {stage === 'Hypertension' && (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold text-cyan-300">
                  Hypertension Examination (Measured Clinical Readings Required)
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Systolic BP (mmHg)
                    </label>
                    <input
                      type="number"
                      value={formDraft.systolic}
                      disabled={formDraft.systolicPreserved}
                      onChange={(e) => onUpdateDraft({ systolic: e.target.value })}
                      placeholder="Actual Systolic"
                      className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Diastolic BP (mmHg)
                    </label>
                    <input
                      type="number"
                      value={formDraft.diastolic}
                      disabled={formDraft.diastolicPreserved}
                      onChange={(e) => onUpdateDraft({ diastolic: e.target.value })}
                      placeholder="Actual Diastolic"
                      className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Heart Rate (BPM)
                    </label>
                    <input
                      type="number"
                      value={formDraft.heartRate}
                      disabled={formDraft.heartRatePreserved}
                      onChange={(e) => onUpdateDraft({ heartRate: e.target.value })}
                      placeholder="Actual BPM"
                      className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-400">
                  Clicking Save &amp; Continue triggers CONFIRM ACTION. The extension pauses for explicit operator approval before clicking Yes.
                </p>
              </div>
            )}

            {/* SECTION 3: DIABETES */}
            {stage === 'Diabetes' && (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold text-cyan-300">
                  Diabetes Examination (Only Random Field Populated — Fasting, PP, HbA1C &amp; Status Untouched)
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Fasting (Untouched)</label>
                    <input
                      type="text"
                      disabled
                      value=""
                      placeholder="Left blank"
                      className="w-full bg-[#070E1A]/50 border border-[#162540] rounded-lg px-3 py-2 text-sm text-slate-500 cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Post Prandial (Untouched)</label>
                    <input
                      type="text"
                      disabled
                      value=""
                      placeholder="Left blank"
                      className="w-full bg-[#070E1A]/50 border border-[#162540] rounded-lg px-3 py-2 text-sm text-slate-500 cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-cyan-300 font-medium mb-1">
                      Random (mg/dL)
                    </label>
                    <input
                      type="number"
                      value={formDraft.randomGlucose}
                      disabled={formDraft.randomGlucosePreserved}
                      onChange={(e) => onUpdateDraft({ randomGlucose: e.target.value })}
                      placeholder="Actual Random Glucose"
                      className="w-full bg-[#070E1A] border border-cyan-500/50 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">HbA1C (%) (Untouched)</label>
                    <input
                      type="text"
                      disabled
                      value=""
                      placeholder="Left blank"
                      className="w-full bg-[#070E1A]/50 border border-[#162540] rounded-lg px-3 py-2 text-sm text-slate-500 cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Status</label>
                    <div className="bg-[#0D1A30] border border-[#162540] rounded-lg px-3 py-2 text-xs text-slate-400">
                      Portal auto-evaluated upon save
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 4: ORAL */}
            {stage === 'Oral' && (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold text-cyan-300">
                  Oral Examination (Operator Verified Oral Exam Required)
                </h4>
                <div className="bg-[#070E1A] border border-[#1A2C4A] rounded-lg p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-white">Any issues in mouth?</div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {formDraft.oralPreserved
                        ? 'Existing answer preserved unchanged from portal.'
                        : `Default: ${settings.oralMouthIssue} (applied only after operator confirms oral exam)`}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-sm">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="oral-mouth"
                        checked={formDraft.oralMouthIssue === 'Yes'}
                        disabled={formDraft.oralPreserved}
                        onChange={() => onUpdateDraft({ oralMouthIssue: 'Yes' })}
                        className="accent-cyan-400"
                      />
                      Yes
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="oral-mouth"
                        checked={formDraft.oralMouthIssue === 'No'}
                        disabled={formDraft.oralPreserved}
                        onChange={() => onUpdateDraft({ oralMouthIssue: 'No' })}
                        className="accent-cyan-400"
                      />
                      No
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 5: BREAST (FEMALE ONLY — HEALTH INFRASTRUCTURE ONLY) */}
            {stage === 'Breast' && (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold text-cyan-300">
                  Breast Examination (Female Patient · Health Infrastructure Only)
                </h4>
                <div className="bg-[#070E1A] border border-cyan-500/30 rounded-lg p-4 text-xs text-slate-300 space-y-2">
                  <div className="font-semibold text-white">
                    Policy Enforced: Only Health Infrastructure is populated if blank.
                  </div>
                  <p className="text-slate-400 leading-relaxed">
                    All other Breast examination questions remain untouched. Save &amp; Continue is clicked only after operator confirmation that no mandatory clinical exam fields are required.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 opacity-60">
                  <div className="bg-[#070E1A] border border-[#162540] rounded-lg p-3 text-xs text-slate-400">
                    Breast Examination Findings — Left Untouched
                  </div>
                  <div className="bg-[#070E1A] border border-[#162540] rounded-lg p-3 text-xs text-slate-400">
                    Referral / Notes — Left Untouched
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 6: CERVICAL (FEMALE ONLY — 7 QUESTIONS) */}
            {stage === 'Cervical' && (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold text-cyan-300">
                  Cervical Examination (Female Patient · 7 Verified Questions · Pre-Filled Preserved)
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {CERVICAL_QUESTIONS_LIST.map((item) => {
                    const val = formDraft.cervicalQuestions[item.key];
                    const preserved = formDraft.preservedCervicalKeys.includes(item.key);
                    return (
                      <div
                        key={item.key}
                        className="bg-[#070E1A] border border-[#1A2C4A] rounded-lg p-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs text-slate-200">{item.label}</div>
                          {preserved && <div className="text-[11px] text-amber-400">Preserved</div>}
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 text-xs">
                          <label className="inline-flex items-center gap-1 cursor-pointer text-slate-300">
                            <input
                              type="radio"
                              name={`cerv-${item.key}`}
                              checked={val === 'Yes'}
                              disabled={preserved}
                              onChange={() => onUpdateCervicalQuestion(item.key, 'Yes')}
                              className="accent-cyan-400"
                            />
                            Yes
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer text-slate-300">
                            <input
                              type="radio"
                              name={`cerv-${item.key}`}
                              checked={val === 'No'}
                              disabled={preserved}
                              onChange={() => onUpdateCervicalQuestion(item.key, 'No')}
                              className="accent-cyan-400"
                            />
                            No
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SECTION 7: COPD */}
            {stage === 'COPD' && (
              <div className="space-y-5">
                <div className="bg-[#070E1A] border border-[#1A2C4A] rounded-lg p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-white">Do you now have cough?</div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {formDraft.copdCoughPreserved
                        ? 'Existing answer preserved unchanged.'
                        : `Configured default: ${settings.copdCough} (must be verified for this patient before saving)`}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-sm">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="copd-cough"
                        checked={formDraft.copdCough === 'Yes'}
                        disabled={formDraft.copdCoughPreserved}
                        onChange={() => onUpdateDraft({ copdCough: 'Yes' })}
                        className="accent-cyan-400"
                      />
                      Yes
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="copd-cough"
                        checked={formDraft.copdCough === 'No'}
                        disabled={formDraft.copdCoughPreserved}
                        onChange={() => onUpdateDraft({ copdCough: 'No' })}
                        className="accent-cyan-400"
                      />
                      No
                    </label>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-cyan-300 mb-1.5">
                    Dyspnoea Assessment — Severity of Dyspnoea (Exact Match Enforced)
                  </label>
                  <select
                    value={formDraft.dyspnoeaSeverity}
                    disabled={formDraft.dyspnoeaPreserved}
                    onChange={(e) => onUpdateDraft({ dyspnoeaSeverity: e.target.value })}
                    className="w-full bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                  >
                    {DYSPNOEA_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Portal CONFIRM ACTION Modal Overlay */}
        {showConfirmModal && showingScreeningTab && (
          <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-[2px] flex items-center justify-center p-6 z-30">
            <div className="w-full max-w-md bg-[#0E1B33] border border-amber-500/50 rounded-xl p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-amber-300 font-semibold text-sm mb-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                CONFIRM ACTION
              </div>
              <p className="text-sm text-slate-200 leading-relaxed mb-4">
                It is recommended that blood pressure is checked at least 3 times. Are you sure you want to proceed?
              </p>
              <div className="text-xs text-cyan-300 bg-cyan-950/40 border border-cyan-500/30 rounded-lg p-2.5 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                Extension paused — waiting for your approval in the Operator Verification Gate.
              </div>
            </div>
          </div>
        )}

        {/* Portal Information for Patient Modal Overlay */}
        {showInfoModal && showingScreeningTab && (
          <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-[2px] flex items-center justify-center p-6 z-30">
            <div className="w-full max-w-md bg-[#0E1B33] border border-cyan-500/50 rounded-xl p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-cyan-300 font-semibold text-sm mb-2">
                <Info className="w-4 h-4 shrink-0" />
                Information for Patient
              </div>
              <p className="text-sm text-slate-200 leading-relaxed mb-4">
                CHO Screening records for Patient {activePatientId} have been recorded under {formDraft.healthInfrastructure || settings.healthInfrastructure}. Counsel the patient on regular NCD follow-up, balanced diet, physical activity, and avoiding tobacco or alcohol.
              </p>
              <div className="text-xs text-cyan-300 bg-cyan-950/40 border border-cyan-500/30 rounded-lg p-2.5 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                Review this notice and click Acknowledge &amp; Close in the Operator Verification Gate.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
