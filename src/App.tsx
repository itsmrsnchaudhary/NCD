import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  ClipboardList,
  Download,
  FileCode2,
  LayoutDashboard,
  Pause,
  Play,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import {
  CERVICAL_QUESTIONS_LIST,
  DEFAULT_SCREENING_SETTINGS,
  DYSPNOEA_OPTIONS,
  SAMPLE_PORTAL_PATIENTS,
  SECTION_KEY_TO_STAGE,
  type ActivityLogEntry,
  type AutomationStatus,
  type CervicalQuestionsDefaults,
  type CompletedPatientRecord,
  type ErrorReportEntry,
  type MedicalHistoryDefaults,
  type OperatorGateState,
  type ScreeningSectionKey,
  type ScreeningSettings,
  type ScreeningStage,
} from './types/screening';
import { PortalSimulator, type PortalFormDraft } from './components/PortalSimulator';
import { SettingsPanel } from './components/SettingsPanel';
import { ExtensionPackageView } from './components/ExtensionPackageView';
import { EXTENSION_ZIP_FILENAME, downloadExtensionZip } from './data/extensionBundle';

type NavSection =
  | 'dashboard'
  | 'settings'
  | 'logs'
  | 'completed'
  | 'errors'
  | 'extension';

const STORAGE_KEY_SETTINGS = 'nand_ekavach_settings_v2';

function loadSavedSettings(): ScreeningSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return DEFAULT_SCREENING_SETTINGS;
    const parsed = JSON.parse(raw);
    const { ranges: _legacyRanges, ...cleanParsed } = parsed || {};
    return {
      ...DEFAULT_SCREENING_SETTINGS,
      ...cleanParsed,
      medicalHistory: {
        ...DEFAULT_SCREENING_SETTINGS.medicalHistory,
        ...(cleanParsed.medicalHistory || {}),
      },
      cervicalQuestions: {
        ...DEFAULT_SCREENING_SETTINGS.cervicalQuestions,
        ...(cleanParsed.cervicalQuestions || {}),
      },
    };
  } catch {
    return DEFAULT_SCREENING_SETTINGS;
  }
}

function createEmptyDraft(settings: ScreeningSettings): PortalFormDraft {
  return {
    healthInfrastructure: settings.healthInfrastructure,
    healthInfraPreserved: false,
    medicalHistory: { ...settings.medicalHistory },
    preservedMedicalKeys: [],
    height: '',
    heightPreserved: false,
    weight: '',
    weightPreserved: false,
    systolic: '',
    systolicPreserved: false,
    diastolic: '',
    diastolicPreserved: false,
    heartRate: '',
    heartRatePreserved: false,
    randomGlucose: '',
    randomGlucosePreserved: false,
    oralMouthIssue: settings.oralMouthIssue,
    oralPreserved: false,
    cervicalQuestions: { ...settings.cervicalQuestions },
    preservedCervicalKeys: [],
    copdCough: settings.copdCough,
    copdCoughPreserved: false,
    dyspnoeaSeverity: settings.dyspnoeaSeverity,
    dyspnoeaPreserved: false,
  };
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function App() {
  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [settings, setSettings] = useState<ScreeningSettings>(() => loadSavedSettings());
  const [downloadingZip, setDownloadingZip] = useState(false);

  // Automation state
  const [status, setStatus] = useState<AutomationStatus>('idle');
  const [targetCount, setTargetCount] = useState<number>(3);
  const [currentPatientId, setCurrentPatientId] = useState<string | null>(null);
  const [currentPatientName, setCurrentPatientName] = useState<string>('');
  const [currentStage, setCurrentStage] = useState<ScreeningStage>('Idle');
  const [currentAction, setCurrentAction] = useState<string>('Ready on NCD Members list');
  const [lastSuccessfulSave, setLastSuccessfulSave] = useState<string>('--');
  const [activeAvailableSections, setActiveAvailableSections] = useState<ScreeningSectionKey[]>([]);
  const [processedSections, setProcessedSections] = useState<ScreeningSectionKey[]>([]);
  const [screeningTabOpen, setScreeningTabOpen] = useState<boolean>(false);
  const [activeChromeTab, setActiveChromeTab] = useState<'members' | 'screening'>('members');
  const [openExamineRowId, setOpenExamineRowId] = useState<string | null>(null);
  const [operatorGate, setOperatorGate] = useState<OperatorGateState | null>(null);
  const [gateValidationError, setGateValidationError] = useState<string | null>(null);

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [formDraft, setFormDraft] = useState<PortalFormDraft>(() =>
    createEmptyDraft(loadSavedSettings())
  );

  // Operational records (no PHI persisted)
  const [completedPatients, setCompletedPatients] = useState<CompletedPatientRecord[]>([]);
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [eligibleFoundIds, setEligibleFoundIds] = useState<string[]>([]);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([
    {
      id: 'init-1',
      timestamp: new Date().toISOString(),
      level: 'info',
      stage: 'System',
      patientId: null,
      message:
        'NAND NCD Automation ready. Offline Developer Password protection, Day-Based Automation Timer, infinite-scroll patient screening, and multi-tab dynamic section workflow enabled.',
    },
  ]);
  const [errors, setErrors] = useState<ErrorReportEntry[]>([]);

  // Filters
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'info' | 'success' | 'warn' | 'error'>('all');
  const [completedSearch, setCompletedSearch] = useState('');

  const timersRef = useRef<number[]>([]);
  const clearAllTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => {
    return () => clearAllTimers();
  }, []);

  const scheduleStep = (fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
  };

  const addLog = (
    stage: string,
    message: string,
    level: ActivityLogEntry['level'] = 'info',
    patientId: string | null = null
  ) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        level,
        stage,
        patientId,
        message,
      },
      ...prev.slice(0, 199),
    ]);
  };

  const addError = (
    code: string,
    stage: string,
    message: string,
    detail: string,
    patientId: string | null = null
  ) => {
    setErrors((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        code,
        stage,
        patientId,
        message,
        detail,
      },
      ...prev,
    ]);
    addLog(stage, `[${code}] ${message}`, 'error', patientId);
  };

  const completedIdList = useMemo(
    () => completedPatients.map((c) => c.patientId),
    [completedPatients]
  );

  const completedCount = completedPatients.length;
  const skippedCount = skippedIds.length;
  const eligibleFoundCount = eligibleFoundIds.length;
  const remainingCount = Math.max(0, targetCount - completedCount);
  const progressPercent =
    targetCount > 0 ? Math.min(100, Math.round((completedCount / targetCount) * 100)) : 0;

  const currentTabLabel =
    screeningTabOpen && activeChromeTab === 'screening' && currentPatientId
      ? `Tab 2 · CHO Screening (${currentPatientId})`
      : 'Tab 1 · NCD Members';

  const handleSaveSettings = (next: ScreeningSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(next));
    } catch {
      // Ignore quota issues
    }
    addLog(
      'Settings',
      `Configuration updated (Facility: ${next.healthInfrastructure}).`,
      'info'
    );
  };

  const handleDownloadZip = async () => {
    setDownloadingZip(true);
    try {
      await downloadExtensionZip(settings);
      addLog(
        'Extension Package',
        `Downloaded ${EXTENSION_ZIP_FILENAME} (Manifest V3 root package ready for Chrome Load unpacked).`,
        'success'
      );
    } finally {
      setDownloadingZip(false);
    }
  };

  /* --------------------------------------------------------------------------
   * Dynamic Multi-Section Gate Builder (mirrors content.js 7-section engine)
   * -------------------------------------------------------------------------- */
  const activateSectionGate = (
    sectionKey: ScreeningSectionKey,
    patientId: string,
    patientInfra: string
  ) => {
    const stageName = SECTION_KEY_TO_STAGE[sectionKey];

    if (sectionKey === 'copd' && !DYSPNOEA_OPTIONS.includes(settings.dyspnoeaSeverity)) {
      setStatus('error');
      addError(
        'EXACT_OPTION_UNAVAILABLE',
        'COPD',
        `Exact Dyspnoea option "${settings.dyspnoeaSeverity}" unavailable.`,
        'Automation halted safely without selecting a fallback option.',
        patientId
      );
      return;
    }

    setCurrentStage(stageName);
    setCurrentAction(`Awaiting operator verification on ${stageName} (${patientId})`);
    setActiveChromeTab('screening');
    setStatus('awaiting_operator');

    if (sectionKey === 'personal_history') {
      setOperatorGate({
        kind: 'personal_history_verify',
        patientId,
        stage: stageName,
        title: 'Verify Personal History & Measured Height / Weight',
        instructions:
          'Verify the 9 Medical History questions and enter actual measured Height and Weight. Pre-filled fields are preserved automatically.',
      });
    } else if (sectionKey === 'hypertension') {
      setOperatorGate({
        kind: 'hypertension_input',
        patientId,
        stage: stageName,
        title: 'Enter Verified Blood Pressure & Heart Rate',
        instructions:
          'Enter actual measured Systolic BP, Diastolic BP, and Heart Rate. Pre-filled values are preserved and no random readings are generated.',
      });
    } else if (sectionKey === 'diabetes') {
      setOperatorGate({
        kind: 'diabetes_input',
        patientId,
        stage: stageName,
        title: 'Enter Verified Random Blood Glucose',
        instructions:
          'Enter ONLY the patient’s actual measured Random Blood Glucose (mg/dL). Fasting, Post Prandial, HbA1C, and Status remain untouched.',
      });
    } else if (sectionKey === 'oral') {
      setOperatorGate({
        kind: 'oral_verify',
        patientId,
        stage: stageName,
        title: 'Verify Oral Examination',
        instructions:
          'Confirm "Any issues in mouth?" based on actual oral examination. Existing portal answers are preserved unchanged.',
      });
    } else if (sectionKey === 'breast') {
      setOperatorGate({
        kind: 'breast_verify',
        patientId,
        stage: stageName,
        title: 'Verify Breast Section (Health Infrastructure Only)',
        instructions: `Health Infrastructure is verified (${patientInfra}). All other Breast fields remain untouched. Confirm Save & Continue is permitted without mandatory clinical input.`,
      });
    } else if (sectionKey === 'cervical') {
      setOperatorGate({
        kind: 'cervical_verify',
        patientId,
        stage: stageName,
        title: 'Verify Cervical Screening (7 Questions)',
        instructions:
          'Confirm all 7 Cervical questions for this female patient. Pre-filled portal answers are preserved unchanged.',
      });
    } else if (sectionKey === 'copd') {
      setOperatorGate({
        kind: 'copd_verify',
        patientId,
        stage: stageName,
        title: 'Verify COPD Cough & Exact Dyspnoea Selection',
        instructions:
          'Confirm cough status and exact Dyspnoea severity selection before clicking Save & Continue.',
      });
    }
  };

  const advanceToNextAvailableSection = (
    justCompletedSection: ScreeningSectionKey,
    patientId: string,
    sectionsList: ScreeningSectionKey[],
    alreadyDone: ScreeningSectionKey[],
    patientInfra: string
  ) => {
    const nextProcessed = Array.from(new Set([...alreadyDone, justCompletedSection]));
    setProcessedSections(nextProcessed);
    setLastSuccessfulSave(
      `${SECTION_KEY_TO_STAGE[justCompletedSection]} · ${patientId} (${formatTime(new Date().toISOString())})`
    );

    const currentIndex = sectionsList.indexOf(justCompletedSection);
    const nextSection = currentIndex >= 0 ? sectionsList[currentIndex + 1] : undefined;

    if (!nextSection) {
      // Completed all available sections for this patient -> show Information for Patient modal if COPD was last or finalize directly
      if (justCompletedSection === 'copd') {
        setShowInfoModal(true);
        setStatus('awaiting_operator');
        setOperatorGate({
          kind: 'info_patient_modal',
          patientId,
          stage: 'COPD',
          title: 'Information for Patient — Review & Close',
          instructions:
            'Review the portal patient guidance notice, then click Acknowledge & Close to verify completion and return to Tab 1 (NCD Members).',
          modalMessage: `CHO Screening records for Patient ${patientId} have been recorded under ${patientInfra}. Counsel the patient on regular NCD follow-up.`,
        });
      } else {
        finalizePatientScreening(patientId, nextProcessed, patientInfra);
      }
      return;
    }

    const fromLabel = SECTION_KEY_TO_STAGE[justCompletedSection];
    const toLabel = SECTION_KEY_TO_STAGE[nextSection];
    addLog(
      'Dynamic Navigation',
      `Portal transitioned directly: ${fromLabel} → ${toLabel} (skipping unavailable/completed sections automatically).`,
      'info',
      patientId
    );

    setOperatorGate(null);
    setStatus('running');
    scheduleStep(() => {
      activateSectionGate(nextSection, patientId, patientInfra);
    }, 450);
  };

  const finalizePatientScreening = (
    finishedId: string,
    verifiedSections: ScreeningSectionKey[],
    patientInfra: string
  ) => {
    const sectionNames = verifiedSections.map((k) => SECTION_KEY_TO_STAGE[k]);
    const newRecord: CompletedPatientRecord = {
      patientId: finishedId,
      completedAt: new Date().toISOString(),
      stagesVerified: sectionNames.length,
      sections: sectionNames,
      healthInfrastructure: patientInfra,
    };
    const nextCompleted = [newRecord, ...completedPatients];
    const nextCompletedIds = nextCompleted.map((c) => c.patientId);
    setCompletedPatients(nextCompleted);

    addLog(
      'Verification',
      `Patient ${finishedId} verified saved (${sectionNames.length} sections: ${sectionNames.join(', ')}). Closing Tab 2 and returning to Tab 1 (NCD Members).`,
      'success',
      finishedId
    );

    setShowInfoModal(false);
    setOperatorGate(null);
    setScreeningTabOpen(false);
    setActiveChromeTab('members');
    setStatus('running');
    setCurrentStage('NCD Members List');
    setCurrentAction(`Closed Tab 2 for ${finishedId}; scanning Tab 1 for next eligible patient...`);

    scheduleStep(() => {
      launchNextEligiblePatient(nextCompletedIds, skippedIds, targetCount);
    }, 600);
  };

  const openPatientScreening = (patientId: string) => {
    const patient = SAMPLE_PORTAL_PATIENTS.find((p) => p.patientId === patientId);
    if (!patient) return;

    if (completedIdList.includes(patientId)) {
      addLog(
        'Duplicate Protection',
        `Skipped already completed Patient ID ${patientId}.`,
        'warn',
        patientId
      );
      return;
    }

    const mergedHistory: MedicalHistoryDefaults = { ...settings.medicalHistory };
    const preservedMedicalKeys: (keyof MedicalHistoryDefaults)[] = [];
    if (patient.existingMedicalHistory) {
      for (const [k, v] of Object.entries(patient.existingMedicalHistory)) {
        const key = k as keyof MedicalHistoryDefaults;
        if (v) {
          mergedHistory[key] = v;
          preservedMedicalKeys.push(key);
        }
      }
    }

    const mergedCervical: CervicalQuestionsDefaults = { ...settings.cervicalQuestions };
    const preservedCervicalKeys: (keyof CervicalQuestionsDefaults)[] = [];
    if (patient.existingCervicalQuestions) {
      for (const [k, v] of Object.entries(patient.existingCervicalQuestions)) {
        const key = k as keyof CervicalQuestionsDefaults;
        if (v) {
          mergedCervical[key] = v;
          preservedCervicalKeys.push(key);
        }
      }
    }

    const resolvedInfra = patient.existingHealthInfrastructure || settings.healthInfrastructure;
    const firstSection = patient.availableSections[0] || 'personal_history';

    setOpenExamineRowId(null);
    setCurrentPatientId(patientId);
    setCurrentPatientName(patient.patientName);
    setActiveAvailableSections(patient.availableSections);
    setProcessedSections([]);
    setScreeningTabOpen(true);
    setActiveChromeTab('screening');
    setShowConfirmModal(false);
    setShowInfoModal(false);
    setGateValidationError(null);

    setFormDraft({
      healthInfrastructure: resolvedInfra,
      healthInfraPreserved: Boolean(patient.existingHealthInfrastructure),
      medicalHistory: mergedHistory,
      preservedMedicalKeys,
      height: patient.existingHeight || '',
      heightPreserved: Boolean(patient.existingHeight),
      weight: patient.existingWeight || '',
      weightPreserved: Boolean(patient.existingWeight),
      systolic: patient.existingSystolic || '',
      systolicPreserved: Boolean(patient.existingSystolic),
      diastolic: patient.existingDiastolic || '',
      diastolicPreserved: Boolean(patient.existingDiastolic),
      heartRate: patient.existingHeartRate || '',
      heartRatePreserved: Boolean(patient.existingHeartRate),
      randomGlucose: patient.existingRandomGlucose || '',
      randomGlucosePreserved: Boolean(patient.existingRandomGlucose),
      oralMouthIssue: patient.existingOralMouthIssue || settings.oralMouthIssue,
      oralPreserved: Boolean(patient.existingOralMouthIssue),
      cervicalQuestions: mergedCervical,
      preservedCervicalKeys,
      copdCough: patient.existingCopdCough || settings.copdCough,
      copdCoughPreserved: Boolean(patient.existingCopdCough),
      dyspnoeaSeverity: patient.existingDyspnoea || settings.dyspnoeaSeverity,
      dyspnoeaPreserved: Boolean(patient.existingDyspnoea),
    });

    addLog(
      'Tab Manager',
      `Opened Tab 2 (CHO Screening) for ${patientId} (${patient.patientName}) while keeping Tab 1 (NCD Members) open. Detected ${patient.availableSections.length} sections: ${patient.availableSections.map((k) => SECTION_KEY_TO_STAGE[k]).join(', ')}.`,
      'info',
      patientId
    );
    if (patient.existingHealthInfrastructure) {
      addLog(
        'Health Infrastructure',
        `Preserved pre-filled Health Infrastructure "${patient.existingHealthInfrastructure}" unchanged.`,
        'info',
        patientId
      );
    }

    activateSectionGate(firstSection, patientId, resolvedInfra);
  };

  const launchNextEligiblePatient = (
    alreadyCompletedIds: string[],
    alreadySkippedIds: string[],
    requestedLimit: number
  ) => {
    if (alreadyCompletedIds.length >= requestedLimit) {
      setStatus('completed');
      setCurrentStage('All Requested Screenings Completed');
      setCurrentAction(`Completed ${alreadyCompletedIds.length}/${requestedLimit} requested patients.`);
      setCurrentPatientId(null);
      setCurrentPatientName('');
      setScreeningTabOpen(false);
      setActiveChromeTab('members');
      setOperatorGate(null);
      addLog(
        'Automation',
        `Completed requested target (${alreadyCompletedIds.length}/${requestedLimit} successfully screened). Automation stopped cleanly.`,
        'success'
      );
      return;
    }

    const nextSkippedSet = new Set(alreadySkippedIds);
    const nextEligibleSet = new Set(eligibleFoundIds);
    let candidate = null as (typeof SAMPLE_PORTAL_PATIENTS)[number] | null;

    for (const row of SAMPLE_PORTAL_PATIENTS) {
      if (alreadyCompletedIds.includes(row.patientId)) continue;

      if (row.examineState === 'disabled') {
        if (!nextSkippedSet.has(row.patientId)) {
          nextSkippedSet.add(row.patientId);
          addLog(
            'NCD Members List',
            `Skipped ${row.patientId} (${row.patientName}) — Examine button is disabled (grey).`,
            'warn',
            row.patientId
          );
        }
        continue;
      }

      if (row.examineState === 'missing') {
        if (!nextSkippedSet.has(row.patientId)) {
          nextSkippedSet.add(row.patientId);
          addLog(
            'NCD Members List',
            `Skipped ${row.patientId} (${row.patientName}) — No Examine button available.`,
            'warn',
            row.patientId
          );
        }
        continue;
      }

      if (nextSkippedSet.has(row.patientId)) continue;

      if (row.examineState === 'enabled') {
        nextEligibleSet.add(row.patientId);
      }

      if (!candidate) {
        candidate = row;
      }
    }

    const updatedSkippedList = Array.from(nextSkippedSet);
    const updatedEligibleList = Array.from(nextEligibleSet).filter((id) => !nextSkippedSet.has(id));
    setSkippedIds(updatedSkippedList);
    setEligibleFoundIds(updatedEligibleList);

    if (!candidate) {
      setStatus('paused');
      setCurrentStage('NCD Members List');
      setCurrentPatientId(null);
      setCurrentPatientName('');
      setOperatorGate(null);
      addLog(
        'NCD Members List',
        `No further eligible patients with enabled Examine buttons on this page (${alreadyCompletedIds.length}/${requestedLimit} screened, ${updatedSkippedList.length} skipped).`,
        'warn'
      );
      return;
    }

    const target = candidate;
    setStatus('running');
    setCurrentStage('NCD Members List');
    setCurrentAction(`Clicking enabled Examine button for ${target.patientId} (${target.patientName})...`);
    setCurrentPatientId(target.patientId);
    setCurrentPatientName(target.patientName);
    setActiveChromeTab('members');
    setOperatorGate(null);
    addLog(
      'NCD Members List',
      `Eligible patient ${target.patientId} (${target.patientName}). Clicking enabled "Examine" button...`,
      'info',
      target.patientId
    );

    scheduleStep(() => {
      setOpenExamineRowId(target.patientId);

      if (target.examineState === 'no_perform_screening') {
        scheduleStep(() => {
          setOpenExamineRowId(null);
          const withSkipped = Array.from(new Set([...updatedSkippedList, target.patientId]));
          setSkippedIds(withSkipped);
          addLog(
            'NCD Members List',
            `Skipped ${target.patientId} (${target.patientName}) — "Perform Screening" not available in popup menu.`,
            'warn',
            target.patientId
          );
          launchNextEligiblePatient(alreadyCompletedIds, withSkipped, requestedLimit);
        }, 550);
        return;
      }

      addLog(
        'NCD Members List',
        'Examine popup detected. Clicking "Perform Screening" to open CHO Screening in Tab 2...',
        'info',
        target.patientId
      );
      scheduleStep(() => {
        openPatientScreening(target.patientId);
      }, 600);
    }, 500);
  };

  const handleStartAutomation = () => {
    clearAllTimers();
    if (!Number.isFinite(targetCount) || targetCount < 1) {
      addError(
        'INVALID_COUNT',
        'Automation',
        'Patient count must be a positive integer.',
        'Enter 1 or more patients before starting.'
      );
      return;
    }
    setGateValidationError(null);
    addLog(
      'Automation',
      `Started multi-tab screening run for ${targetCount} eligible patient(s).`,
      'info'
    );
    launchNextEligiblePatient(completedIdList, skippedIds, targetCount);
  };

  const handlePauseAutomation = () => {
    clearAllTimers();
    setStatus('paused');
    setCurrentAction('Paused by operator');
    addLog(currentStage, 'Automation paused by operator.', 'warn', currentPatientId);
  };

  const handleResumeAutomation = () => {
    setGateValidationError(null);
    if (operatorGate) {
      setStatus('awaiting_operator');
      setCurrentAction(`Resumed operator verification on ${currentStage}`);
      addLog(currentStage, 'Automation resumed at operator verification gate.', 'info', currentPatientId);
    } else {
      setCurrentAction('Resumed — scanning NCD Members list...');
      addLog(currentStage, 'Automation resumed by operator.', 'info', currentPatientId);
      launchNextEligiblePatient(completedIdList, skippedIds, targetCount);
    }
  };

  const handleStopAutomation = () => {
    clearAllTimers();
    setStatus('idle');
    setCurrentStage('Stopped');
    setCurrentAction('Stopped by operator');
    setOpenExamineRowId(null);
    setOperatorGate(null);
    setShowConfirmModal(false);
    setShowInfoModal(false);
    setGateValidationError(null);
    addLog('Automation', 'Automation stopped immediately by operator.', 'warn', currentPatientId);
  };

  const handleResetProgress = () => {
    clearAllTimers();
    setStatus('idle');
    setCurrentStage('Idle');
    setCurrentAction('Ready on NCD Members list');
    setLastSuccessfulSave('--');
    setCurrentPatientId(null);
    setCurrentPatientName('');
    setActiveAvailableSections([]);
    setProcessedSections([]);
    setScreeningTabOpen(false);
    setActiveChromeTab('members');
    setOpenExamineRowId(null);
    setOperatorGate(null);
    setShowConfirmModal(false);
    setShowInfoModal(false);
    setGateValidationError(null);
    setCompletedPatients([]);
    setSkippedIds([]);
    setEligibleFoundIds([]);
    setFormDraft(createEmptyDraft(settings));
    addLog('Automation', 'Progress counters, completed IDs, and skipped Patient IDs reset.', 'info');
  };

  const handleApproveOperatorGate = () => {
    if (!operatorGate || !currentPatientId) return;
    setGateValidationError(null);
    const activeInfra = formDraft.healthInfrastructure || settings.healthInfrastructure;

    if (operatorGate.kind === 'personal_history_verify') {
      const h = parseFloat(formDraft.height);
      const w = parseFloat(formDraft.weight);
      if (!Number.isFinite(h) || !Number.isFinite(w)) {
        setGateValidationError(
          'Actual measured Height (cm) and Weight (kg) are required before saving Personal History.'
        );
        return;
      }
      addLog(
        'Personal History',
        `Personal History verified (Height ${h} cm, Weight ${w} kg, BMI ${(w / Math.pow(h / 100, 2)).toFixed(1)}). Clicked Save & Continue.`,
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'personal_history',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'hypertension_input') {
      const sys = parseFloat(formDraft.systolic);
      const dia = parseFloat(formDraft.diastolic);
      const hr = parseFloat(formDraft.heartRate);
      if (!Number.isFinite(sys) || !Number.isFinite(dia) || !Number.isFinite(hr)) {
        setGateValidationError(
          'Actual measured Systolic BP, Diastolic BP, and Heart Rate are required.'
        );
        return;
      }
      addLog(
        'Hypertension',
        `Verified BP readings (${sys}/${dia} mmHg, ${hr} BPM). Clicked Save & Continue — CONFIRM ACTION dialog detected.`,
        'info',
        currentPatientId
      );
      setShowConfirmModal(true);
      setStatus('awaiting_operator');
      setOperatorGate({
        kind: 'confirm_action_modal',
        patientId: currentPatientId,
        stage: 'Hypertension',
        title: 'CONFIRM ACTION — Operator Approval Required',
        instructions:
          'Portal clinical confirmation detected. Review the warning message and explicitly approve before clicking Yes.',
        modalMessage:
          'It is recommended that blood pressure is checked at least 3 times. Are you sure you want to proceed?',
      });
      return;
    }

    if (operatorGate.kind === 'confirm_action_modal') {
      setShowConfirmModal(false);
      addLog(
        'Hypertension',
        'CONFIRM ACTION approved by operator. Clicked "Yes" and saved Hypertension.',
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'hypertension',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'diabetes_input') {
      const rbs = parseFloat(formDraft.randomGlucose);
      if (!Number.isFinite(rbs)) {
        setGateValidationError('Actual measured Random Blood Glucose (mg/dL) is required.');
        return;
      }
      addLog(
        'Diabetes',
        `Diabetes saved (Random: ${rbs} mg/dL; Fasting/PP/HbA1C/Status untouched).`,
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'diabetes',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'oral_verify') {
      addLog(
        'Oral',
        `Oral screening saved (Any issues in mouth: ${formDraft.oralMouthIssue}).`,
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'oral',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'breast_verify') {
      addLog(
        'Breast',
        `Breast section saved (Health Infrastructure: ${activeInfra}; all other clinical fields untouched).`,
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'breast',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'cervical_verify') {
      addLog(
        'Cervical',
        'Cervical screening verified across all 7 questions and saved.',
        'success',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'cervical',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'copd_verify') {
      addLog(
        'COPD',
        `COPD verified (Cough: ${formDraft.copdCough}, Dyspnoea: "${formDraft.dyspnoeaSeverity}"). Detected Information for Patient popup.`,
        'info',
        currentPatientId
      );
      advanceToNextAvailableSection(
        'copd',
        currentPatientId,
        activeAvailableSections,
        processedSections,
        activeInfra
      );
      return;
    }

    if (operatorGate.kind === 'info_patient_modal') {
      finalizePatientScreening(currentPatientId, processedSections, activeInfra);
    }
  };

  const handleTriggerSafetyTest = (
    kind: 'missing_field' | 'session_expired' | 'dyspnoea_missing'
  ) => {
    clearAllTimers();
    setStatus('error');
    setCurrentAction(
      kind === 'session_expired'
        ? 'Paused safely — portal session expired'
        : kind === 'dyspnoea_missing'
          ? 'Paused safely — exact Dyspnoea option unavailable'
          : 'Paused safely — expected field not detected'
    );
    setOperatorGate(null);
    setShowConfirmModal(false);
    setShowInfoModal(false);

    if (kind === 'session_expired') {
      addError(
        'SESSION_EXPIRED',
        currentStage,
        'Portal session expired or login redirect detected. Automation paused safely.',
        'Log into eKavach manually; the extension never bypasses portal authentication.',
        currentPatientId
      );
    } else if (kind === 'dyspnoea_missing') {
      addError(
        'EXACT_OPTION_UNAVAILABLE',
        'COPD',
        `Exact dropdown option "${settings.dyspnoeaSeverity}" could not be found.`,
        'Automation paused rather than selecting a different Dyspnoea severity option.',
        currentPatientId
      );
    } else {
      addError(
        'MISSING_FIELD',
        currentStage,
        'Expected clinical input field could not be identified by DOM label.',
        'Check portal layout or update configurable selectors in Options.',
        currentPatientId
      );
    }
  };

  const filteredLogs = useMemo(
    () => (logLevelFilter === 'all' ? logs : logs.filter((l) => l.level === logLevelFilter)),
    [logs, logLevelFilter]
  );

  const filteredCompleted = useMemo(
    () =>
      completedSearch.trim()
        ? completedPatients.filter((c) =>
            c.patientId.toLowerCase().includes(completedSearch.trim().toLowerCase())
          )
        : completedPatients,
    [completedPatients, completedSearch]
  );

  const navItems: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'settings', label: 'Screening Settings', icon: Settings },
    { id: 'logs', label: 'Activity Logs', icon: ClipboardList, count: logs.length },
    { id: 'completed', label: 'Completed Patients', icon: CheckCircle2, count: completedPatients.length },
    { id: 'errors', label: 'Error Reports', icon: AlertOctagon, count: errors.length },
    { id: 'extension', label: 'Extension Source & ZIP', icon: FileCode2 },
  ];

  const statusMeta = {
    idle: { label: 'Idle', color: 'text-slate-300' },
    running: { label: 'Running', color: 'text-cyan-300' },
    paused: { label: 'Paused', color: 'text-amber-300' },
    awaiting_operator: { label: 'Awaiting Operator Verification', color: 'text-amber-300' },
    completed: { label: 'Completed', color: 'text-emerald-400' },
    error: { label: 'Paused — Safety Alert', color: 'text-rose-400' },
  }[status];

  const isRunningOrWaiting = status === 'running' || status === 'awaiting_operator';

  const currentBreadcrumb = navItems.find((n) => n.id === activeNav)?.label || 'Dashboard';

  return (
    <div className="min-h-screen bg-[#070E1A] text-slate-100 flex">
      {/* Left Sidebar Navigation (256px) */}
      <aside className="w-64 shrink-0 bg-[#0A1324] border-r border-[#1A2C4A] flex flex-col justify-between">
        <div>
          <div className="h-16 px-5 border-b border-[#1A2C4A] flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-[#0F2442] border border-cyan-500/40 text-cyan-400 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold text-white tracking-tight whitespace-nowrap truncate">
              NAND NCD Automation
            </span>
          </div>

          <nav className="p-3 space-y-1" aria-label="Extension Workspace Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-300'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-[#0F1D36]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && (
                    <span className="text-xs font-mono tabular-nums text-slate-400">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-[#1A2C4A] text-xs text-slate-400 space-y-1.5">
          <div className="font-medium text-slate-200">UP NHM eKavach Portal</div>
          <div className="font-mono text-[11px] text-slate-400 truncate">
            ekavach.nhm.up.gov.in
          </div>
          <div className="text-[11px] text-emerald-400">
            Manifest V3 · Multi-Tab · 7 Sections
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on Left, Single Primary CTA on Right */}
        <header className="h-16 px-6 bg-[#0A1324] border-b border-[#1A2C4A] flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-400 whitespace-nowrap">NAND NCD Automation</span>
            <span className="text-slate-600" aria-hidden="true">/</span>
            <span className="text-white font-semibold truncate">{currentBreadcrumb}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleDownloadZip}
              disabled={downloadingZip}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold text-[#04101E] bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              {downloadingZip ? 'Packaging ZIP...' : 'Download Extension ZIP'}
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-6 overflow-y-auto max-w-[1440px] w-full mx-auto">
          {/* SECTION 1: DASHBOARD & LIVE WORKFLOW */}
          {activeNav === 'dashboard' && (
            <div className="space-y-5">
              {/* Top 6-Counter KPI Strip */}
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Requested</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-white mt-1">
                    {targetCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Screening target</div>
                </div>
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Completed</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-cyan-300 mt-1">
                    {completedCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Verified saved</div>
                </div>
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Skipped</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-amber-300 mt-1">
                    {skippedCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Disabled / missing</div>
                </div>
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Remaining</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-white mt-1">
                    {remainingCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">To complete</div>
                </div>
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Eligible Found</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-emerald-400 mt-1">
                    {eligibleFoundCount}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Examine enabled</div>
                </div>
                <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                  <div className="text-xs text-slate-400">Progress</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-cyan-300 mt-1">
                    {progressPercent}%
                  </div>
                  <div className={`text-[11px] mt-0.5 font-medium truncate ${statusMeta.color}`}>
                    {statusMeta.label}
                  </div>
                </div>
              </div>

              {/* Live Session Metadata Strip: Patient ID & Name · Section · Chrome Tab · Last Save · Action */}
              <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl px-5 py-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">Current Patient ID &amp; Name</div>
                  <div className="text-sm font-semibold text-white font-mono truncate mt-0.5">
                    {currentPatientId
                      ? `${currentPatientId}${currentPatientName ? ` · ${currentPatientName}` : ''}`
                      : '--'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">Current Screening Section</div>
                  <div className="text-sm font-semibold text-cyan-300 truncate mt-0.5">
                    {currentStage}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">Current Chrome Tab</div>
                  <div className="text-sm font-semibold text-slate-200 font-mono truncate mt-0.5">
                    {currentTabLabel}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">Last Successful Save</div>
                  <div className="text-sm font-semibold text-emerald-400 truncate mt-0.5" title={lastSuccessfulSave}>
                    {lastSuccessfulSave}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">Current Action / Status</div>
                  <div className={`text-sm font-semibold truncate mt-0.5 ${statusMeta.color}`} title={currentAction}>
                    {currentAction}
                  </div>
                </div>
              </div>

              {errors.length > 0 && status === 'error' && (
                <div className="bg-rose-950/35 border border-rose-500/45 rounded-xl px-4 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-rose-300 font-mono">
                      Last Error · {errors[0].code} ({errors[0].stage})
                    </div>
                    <div className="text-xs text-rose-100 mt-0.5 truncate">{errors[0].message}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveNav('errors')}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-200 bg-rose-900/40 border border-rose-500/40 hover:bg-rose-900/60 whitespace-nowrap shrink-0"
                  >
                    View Error Logs
                  </button>
                </div>
              )}

              {/* 2-Column Interactive Workspace: Extension Control Panel + Live Multi-Tab Portal Sandbox */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                {/* Left Column: Extension Dashboard Controls & Operator Verification Gate */}
                <div className="xl:col-span-4 space-y-5">
                  <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-5 space-y-5">
                    <div>
                      <div className="flex items-center justify-between text-xs mb-2">
                        <span className="font-semibold text-white">Screening Progress</span>
                        <span className="font-mono tabular-nums text-cyan-300">
                          {completedCount} / {targetCount} ({progressPercent}%)
                        </span>
                      </div>
                      <div className="h-2 bg-[#162744] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-cyan-500 to-sky-400 transition-all duration-300"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    </div>

                    {/* Patient Count Input */}
                    <div className="pt-4 border-t border-[#1A2C4A]">
                      <label
                        htmlFor="dashboard-patient-count"
                        className="block text-xs font-medium text-slate-300 mb-2"
                      >
                        How many patients do you want to screen?
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="dashboard-patient-count"
                          type="number"
                          min={1}
                          max={500}
                          value={targetCount}
                          onChange={(e) => setTargetCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                          className="w-24 bg-[#070E1A] border border-[#243B61] rounded-lg px-3 py-2 text-sm font-bold font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400"
                        />
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {[3, 10, 25, 50].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setTargetCount(preset)}
                              className={`px-2.5 py-2 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                                targetCount === preset
                                  ? 'bg-cyan-500/15 border-cyan-400 text-cyan-300'
                                  : 'bg-[#070E1A] border-[#1E3251] text-slate-400 hover:text-white'
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Automation Controls */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        disabled={isRunningOrWaiting}
                        onClick={handleStartAutomation}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-bold text-[#04101E] bg-cyan-400 hover:bg-cyan-300 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                      >
                        <Play className="w-4 h-4" />
                        START AUTOMATION
                      </button>

                      <div className="grid grid-cols-4 gap-2">
                        <button
                          type="button"
                          disabled={!isRunningOrWaiting}
                          onClick={handlePauseAutomation}
                          className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs font-semibold text-slate-200 bg-[#14233F] border border-[#243B61] hover:bg-[#1B2F52] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          PAUSE
                        </button>
                        <button
                          type="button"
                          disabled={status !== 'paused' && status !== 'error'}
                          onClick={handleResumeAutomation}
                          className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs font-semibold text-slate-200 bg-[#14233F] border border-[#243B61] hover:bg-[#1B2F52] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5" />
                          RESUME
                        </button>
                        <button
                          type="button"
                          disabled={status === 'idle'}
                          onClick={handleStopAutomation}
                          className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs font-semibold text-rose-300 bg-rose-950/40 border border-rose-500/40 hover:bg-rose-950/70 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          <Square className="w-3.5 h-3.5" />
                          STOP
                        </button>
                        <button
                          type="button"
                          onClick={handleResetProgress}
                          className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#070E1A] border border-[#1E3251] hover:border-slate-500 whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          RESET
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Operator Verification & Clinical Input Gate (Supports All 7 Sections) */}
                  {operatorGate && (
                    <div className="bg-[#0F1E38] border border-cyan-500/60 rounded-xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-cyan-300">
                            Operator Verification Gate · {operatorGate.stage} · {operatorGate.patientId}
                          </div>
                          <h3 className="text-sm font-bold text-white mt-0.5">
                            {operatorGate.title}
                          </h3>
                        </div>
                        <ShieldAlert className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                      </div>

                      <p className="text-xs text-slate-300 leading-relaxed">
                        {operatorGate.instructions}
                      </p>

                      {operatorGate.kind === 'personal_history_verify' && (
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Height (cm)
                              {formDraft.heightPreserved ? ' · Preserved' : ''}
                            </label>
                            <input
                              type="number"
                              value={formDraft.height}
                              disabled={formDraft.heightPreserved}
                              onChange={(e) =>
                                setFormDraft((prev) => ({ ...prev, height: e.target.value }))
                              }
                              placeholder="e.g. 164"
                              className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Weight (kg)
                              {formDraft.weightPreserved ? ' · Preserved' : ''}
                            </label>
                            <input
                              type="number"
                              value={formDraft.weight}
                              disabled={formDraft.weightPreserved}
                              onChange={(e) =>
                                setFormDraft((prev) => ({ ...prev, weight: e.target.value }))
                              }
                              placeholder="e.g. 62"
                              className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                            />
                          </div>
                        </div>
                      )}

                      {operatorGate.kind === 'hypertension_input' && (
                        <div className="grid grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Systolic (mmHg)
                            </label>
                            <input
                              type="number"
                              value={formDraft.systolic}
                              disabled={formDraft.systolicPreserved}
                              onChange={(e) =>
                                setFormDraft((prev) => ({ ...prev, systolic: e.target.value }))
                              }
                              placeholder="122"
                              className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Diastolic (mmHg)
                            </label>
                            <input
                              type="number"
                              value={formDraft.diastolic}
                              disabled={formDraft.diastolicPreserved}
                              onChange={(e) =>
                                setFormDraft((prev) => ({ ...prev, diastolic: e.target.value }))
                              }
                              placeholder="80"
                              className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Heart Rate (BPM)
                            </label>
                            <input
                              type="number"
                              value={formDraft.heartRate}
                              disabled={formDraft.heartRatePreserved}
                              onChange={(e) =>
                                setFormDraft((prev) => ({ ...prev, heartRate: e.target.value }))
                              }
                              placeholder="72"
                              className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                            />
                          </div>
                        </div>
                      )}

                      {operatorGate.kind === 'diabetes_input' && (
                        <div>
                          <label className="block text-[11px] text-slate-300 mb-1">
                            Actual Random Blood Glucose (mg/dL)
                          </label>
                          <input
                            type="number"
                            value={formDraft.randomGlucose}
                            disabled={formDraft.randomGlucosePreserved}
                            onChange={(e) =>
                              setFormDraft((prev) => ({ ...prev, randomGlucose: e.target.value }))
                            }
                            placeholder="e.g. 104"
                            className="w-full bg-[#070E1A] border border-[#28426B] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400 disabled:opacity-65"
                          />
                        </div>
                      )}

                      {operatorGate.kind === 'oral_verify' && (
                        <div className="bg-[#070E1A] border border-[#1E3251] rounded-lg p-3 flex items-center justify-between text-xs">
                          <span className="text-slate-300">
                            Any issues in mouth?{formDraft.oralPreserved ? ' (Preserved)' : ''}
                          </span>
                          <span className="font-semibold text-cyan-300">{formDraft.oralMouthIssue}</span>
                        </div>
                      )}

                      {operatorGate.kind === 'breast_verify' && (
                        <div className="bg-cyan-950/35 border border-cyan-500/35 rounded-lg p-3 text-xs text-cyan-200 leading-relaxed">
                          Health Infrastructure verified ({formDraft.healthInfrastructure}). All other Breast section fields left untouched.
                        </div>
                      )}

                      {operatorGate.kind === 'cervical_verify' && (
                        <div className="bg-[#070E1A] border border-[#1E3251] rounded-lg p-3 space-y-1.5 max-h-40 overflow-y-auto text-xs">
                          {CERVICAL_QUESTIONS_LIST.map((q) => (
                            <div key={q.key} className="flex justify-between gap-2">
                              <span className="text-slate-400 truncate">{q.label}</span>
                              <span className="font-semibold text-white shrink-0">
                                {formDraft.cervicalQuestions[q.key]}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {operatorGate.kind === 'copd_verify' && (
                        <div className="space-y-2 text-xs bg-[#070E1A] border border-[#1E3251] rounded-lg p-3">
                          <div className="flex justify-between">
                            <span className="text-slate-400">Do you now have cough?</span>
                            <span className="font-semibold text-white">{formDraft.copdCough}</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-slate-400 shrink-0">Severity of Dyspnoea</span>
                            <span className="font-semibold text-cyan-300 text-right">
                              {formDraft.dyspnoeaSeverity}
                            </span>
                          </div>
                        </div>
                      )}

                      {operatorGate.modalMessage && (
                        <div className="bg-amber-950/40 border border-amber-500/40 rounded-lg p-3 text-xs text-amber-200 leading-relaxed">
                          {operatorGate.modalMessage}
                        </div>
                      )}

                      {gateValidationError && (
                        <div className="bg-rose-950/50 border border-rose-500/50 rounded-lg p-3 text-xs text-rose-200">
                          {gateValidationError}
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handlePauseAutomation}
                          className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#0A1324] border border-[#243B61] hover:text-white whitespace-nowrap"
                        >
                          Hold
                        </button>
                        <button
                          type="button"
                          onClick={handleApproveOperatorGate}
                          className="flex-1 px-4 py-2 rounded-lg text-xs font-bold text-[#04101E] bg-cyan-400 hover:bg-cyan-300 transition-colors whitespace-nowrap"
                        >
                          {operatorGate.kind === 'confirm_action_modal'
                            ? 'Approve & Click "Yes"'
                            : operatorGate.kind === 'info_patient_modal'
                            ? 'Acknowledge & Click "Close"'
                            : 'Verify & Save Continue'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Recent Activity Snapshot */}
                  <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-xs font-semibold text-slate-200">Recent Activity</h3>
                      <button
                        type="button"
                        onClick={() => setActiveNav('logs')}
                        className="text-xs text-cyan-400 hover:text-cyan-300"
                      >
                        View all
                      </button>
                    </div>
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {logs.slice(0, 6).map((l) => (
                        <div
                          key={l.id}
                          className="text-xs border-b border-[#14233C] pb-2 last:border-b-0 last:pb-0"
                        >
                          <div className="flex items-center justify-between text-[11px] text-slate-400">
                            <span
                              className={
                                l.level === 'success'
                                  ? 'text-emerald-400'
                                  : l.level === 'error'
                                  ? 'text-rose-400'
                                  : l.level === 'warn'
                                  ? 'text-amber-300'
                                  : 'text-cyan-300'
                              }
                            >
                              {l.stage}
                              {l.patientId ? ` · ${l.patientId}` : ''}
                            </span>
                            <span className="font-mono tabular-nums">{formatTime(l.timestamp)}</span>
                          </div>
                          <div className="text-slate-200 mt-0.5">{l.message}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right Column: Live Interactive Multi-Tab eKavach Portal Simulator */}
                <div className="xl:col-span-8">
                  <PortalSimulator
                    stage={currentStage}
                    patients={SAMPLE_PORTAL_PATIENTS}
                    completedIds={completedIdList}
                    skippedIds={skippedIds}
                    activePatientId={currentPatientId}
                    activePatientName={currentPatientName}
                    activeAvailableSections={activeAvailableSections}
                    processedSections={processedSections}
                    screeningTabOpen={screeningTabOpen}
                    activeChromeTab={activeChromeTab}
                    openExamineRowId={openExamineRowId}
                    formDraft={formDraft}
                    settings={settings}
                    showConfirmModal={showConfirmModal}
                    showInfoModal={showInfoModal}
                    onSelectChromeTab={(tab) => setActiveChromeTab(tab)}
                    onManualExamineToggle={(pid) =>
                      setOpenExamineRowId((prev) => (prev === pid ? null : pid))
                    }
                    onManualPerformScreening={(pid) => openPatientScreening(pid)}
                    onUpdateDraft={(patch) => setFormDraft((prev) => ({ ...prev, ...patch }))}
                    onUpdateMedicalHistory={(key, val) =>
                      setFormDraft((prev) => ({
                        ...prev,
                        medicalHistory: { ...prev.medicalHistory, [key]: val },
                      }))
                    }
                    onUpdateCervicalQuestion={(key, val) =>
                      setFormDraft((prev) => ({
                        ...prev,
                        cervicalQuestions: { ...prev.cervicalQuestions, [key]: val },
                      }))
                    }
                    onTriggerSafetyTest={handleTriggerSafetyTest}
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTION 2: SCREENING SETTINGS */}
          {activeNav === 'settings' && (
            <SettingsPanel settings={settings} onSave={handleSaveSettings} />
          )}

          {/* SECTION 4: ACTIVITY LOGS */}
          {activeNav === 'logs' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-white">Activity Logs</h2>
                  <p className="text-sm text-slate-400 mt-1">
                    Chronological workflow audit trail across multi-tab navigation, dynamic section detection, operator gates, and verified saves.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1 p-1 bg-[#0C1629] border border-[#1A2C4A] rounded-lg">
                    {(['all', 'info', 'success', 'warn', 'error'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setLogLevelFilter(lvl)}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                          logLevelFilter === lvl
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#0C1629] border border-[#1A2C4A] hover:border-rose-500/50 hover:text-rose-300 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear Logs
                  </button>
                </div>
              </div>

              <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl overflow-hidden">
                {filteredLogs.length === 0 ? (
                  <div className="p-12 text-center text-sm text-slate-400">
                    No activity events match this filter. Start an operator-verified screening run on the Dashboard to record events.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#1A2C4A] bg-[#091223] text-xs text-slate-400">
                        <th className="py-3 px-4 font-medium">Time</th>
                        <th className="py-3 px-4 font-medium">Level</th>
                        <th className="py-3 px-4 font-medium">Stage</th>
                        <th className="py-3 px-4 font-medium">Patient ID</th>
                        <th className="py-3 px-4 font-medium">Event Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#15243E] text-sm">
                      {filteredLogs.map((entry) => (
                        <tr key={entry.id} className="hover:bg-[#0F1D36]">
                          <td className="py-2.5 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatTime(entry.timestamp)}
                          </td>
                          <td className="py-2.5 px-4 text-xs font-semibold capitalize whitespace-nowrap">
                            <span
                              className={
                                entry.level === 'success'
                                  ? 'text-emerald-400'
                                  : entry.level === 'error'
                                  ? 'text-rose-400'
                                  : entry.level === 'warn'
                                  ? 'text-amber-300'
                                  : 'text-cyan-300'
                              }
                            >
                              {entry.level}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-200 whitespace-nowrap">
                            {entry.stage}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                            {entry.patientId || '--'}
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-300">{entry.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* SECTION 5: COMPLETED PATIENTS (ID TRACKER) */}
          {activeNav === 'completed' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-white">Completed Patients Tracker</h2>
                  <p className="text-sm text-slate-400 mt-1">
                    Tracks verified Patient IDs and dynamically completed sections for duplicate protection. Sensitive clinical readings are never persisted.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={completedSearch}
                      onChange={(e) => setCompletedSearch(e.target.value)}
                      placeholder="Filter by Patient ID..."
                      className="bg-[#0C1629] border border-[#1A2C4A] rounded-lg pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setCompletedPatients([])}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#0C1629] border border-[#1A2C4A] hover:border-rose-500/50 hover:text-rose-300 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Reset Completed IDs
                  </button>
                </div>
              </div>

              <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl overflow-hidden">
                {filteredCompleted.length === 0 ? (
                  <div className="p-12 text-center space-y-3">
                    <p className="text-sm text-slate-400">
                      No completed patients recorded yet. A Patient ID is added only after all available screening sections for that patient are verified saved.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveNav('dashboard')}
                      className="px-4 py-2 rounded-lg text-xs font-bold text-[#04101E] bg-cyan-400 hover:bg-cyan-300"
                    >
                      Open Dashboard Workflow
                    </button>
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#1A2C4A] bg-[#091223] text-xs text-slate-400">
                        <th className="py-3 px-4 font-medium">Patient ID</th>
                        <th className="py-3 px-4 font-medium">Health Infrastructure</th>
                        <th className="py-3 px-4 font-medium">Sections Verified</th>
                        <th className="py-3 px-4 font-medium">Completed At</th>
                        <th className="py-3 px-4 font-medium text-right">Duplicate Protection</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#15243E] text-sm">
                      {filteredCompleted.map((rec) => (
                        <tr key={rec.patientId} className="hover:bg-[#0F1D36]">
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-cyan-300 tabular-nums whitespace-nowrap">
                            {rec.patientId}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-200 whitespace-nowrap">
                            {rec.healthInfrastructure}
                          </td>
                          <td className="py-3 px-4 text-xs text-emerald-400">
                            {rec.stagesVerified} verified · {rec.sections.join(', ')}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatTime(rec.completedAt)}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-300 text-right whitespace-nowrap">
                            Auto-skip active
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* SECTION 6: ERROR REPORTS */}
          {activeNav === 'errors' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-white">Error Reports &amp; Safety Monitors</h2>
                  <p className="text-sm text-slate-400 mt-1">
                    Any missing DOM field, exact Dyspnoea mismatch, network failure, or session expiry automatically pauses automation and logs a report here.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleTriggerSafetyTest('missing_field')}
                    className="px-3 py-2 rounded-lg text-xs font-semibold text-amber-300 bg-[#0C1629] border border-amber-500/40 hover:bg-amber-950/40 whitespace-nowrap"
                  >
                    Simulate Missing Field Alert
                  </button>
                  <button
                    type="button"
                    onClick={() => setErrors([])}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-300 bg-[#0C1629] border border-[#1A2C4A] hover:border-rose-500/50 hover:text-rose-300 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear Reports
                  </button>
                </div>
              </div>

              <div className="bg-[#0C1629] border border-[#1A2C4A] rounded-xl overflow-hidden">
                {errors.length === 0 ? (
                  <div className="p-12 text-center text-sm text-slate-400">
                    Zero error reports recorded. All clinical validation and portal safety monitors are nominal.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#1A2C4A] bg-[#091223] text-xs text-slate-400">
                        <th className="py-3 px-4 font-medium">Time</th>
                        <th className="py-3 px-4 font-medium">Code</th>
                        <th className="py-3 px-4 font-medium">Stage</th>
                        <th className="py-3 px-4 font-medium">Patient ID</th>
                        <th className="py-3 px-4 font-medium">Diagnostic Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#15243E] text-sm">
                      {errors.map((err) => (
                        <tr key={err.id} className="hover:bg-[#0F1D36]">
                          <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatTime(err.timestamp)}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-rose-400 whitespace-nowrap">
                            {err.code}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-200 whitespace-nowrap">
                            {err.stage}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                            {err.patientId || '--'}
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <div className="text-slate-200">{err.message}</div>
                            {err.detail && <div className="text-slate-400 mt-0.5">{err.detail}</div>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* SECTION 7: EXTENSION SOURCE & ZIP PACKAGE */}
          {activeNav === 'extension' && <ExtensionPackageView settings={settings} />}
        </main>
      </div>
    </div>
  );
}
