export type AutomationStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_operator'
  | 'completed'
  | 'error';

export type ScreeningSectionKey =
  | 'personal_history'
  | 'hypertension'
  | 'diabetes'
  | 'oral'
  | 'breast'
  | 'cervical'
  | 'copd';

export type ScreeningStage =
  | 'Idle'
  | 'NCD Members List'
  | 'Personal History'
  | 'Hypertension'
  | 'Diabetes'
  | 'Oral'
  | 'Breast'
  | 'Cervical'
  | 'COPD'
  | 'All Requested Screenings Completed'
  | 'Stopped';

export type YesNo = 'Yes' | 'No';

export interface MedicalHistoryDefaults {
  hypertension: YesNo;
  diabetes: YesNo;
  heartDiseases: YesNo;
  stroke: YesNo;
  kidneyFailure: YesNo;
  nonHealingWound: YesNo;
  copd: YesNo;
  asthma: YesNo;
  oralCancer: YesNo;
}

export interface CervicalQuestionsDefaults {
  excessiveBleedingPeriods: YesNo;
  bleedingBetweenPeriods: YesNo;
  bleedingAfterMenopause: YesNo;
  bleedingAfterIntercourse: YesNo;
  foulSmellingDischarge: YesNo;
  trainedVisualExam: YesNo;
  excessiveDischarge: YesNo;
}

export interface ScreeningSettings {
  healthInfrastructure: string;
  dyspnoeaSeverity: string;
  oralMouthIssue: YesNo;
  copdCough: YesNo;
  medicalHistory: MedicalHistoryDefaults;
  cervicalQuestions: CervicalQuestionsDefaults;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  stage: string;
  patientId: string | null;
  message: string;
}

export interface CompletedPatientRecord {
  patientId: string;
  completedAt: string;
  stagesVerified: number;
  sections: string[];
  healthInfrastructure: string;
}

export interface ErrorReportEntry {
  id: string;
  timestamp: string;
  code: string;
  stage: string;
  patientId: string | null;
  message: string;
  detail: string;
}

export type ExamineAvailability = 'enabled' | 'disabled' | 'missing' | 'no_perform_screening';

export interface SimulatedPatientRow {
  patientId: string;
  patientName: string;
  ageGender: string;
  village: string;
  examineState: ExamineAvailability;
  availableSections: ScreeningSectionKey[];
  existingHealthInfrastructure?: string;
  existingHeight?: string;
  existingWeight?: string;
  existingSystolic?: string;
  existingDiastolic?: string;
  existingHeartRate?: string;
  existingRandomGlucose?: string;
  existingOralMouthIssue?: YesNo;
  existingCopdCough?: YesNo;
  existingDyspnoea?: string;
  existingMedicalHistory?: Partial<MedicalHistoryDefaults>;
  existingCervicalQuestions?: Partial<CervicalQuestionsDefaults>;
}

export type OperatorGateKind =
  | 'personal_history_verify'
  | 'hypertension_input'
  | 'confirm_action_modal'
  | 'diabetes_input'
  | 'oral_verify'
  | 'breast_verify'
  | 'cervical_verify'
  | 'copd_verify'
  | 'info_patient_modal';

export interface OperatorGateState {
  kind: OperatorGateKind;
  patientId: string;
  stage: ScreeningStage;
  title: string;
  instructions: string;
  modalMessage?: string;
}

export const SECTION_KEY_TO_STAGE: Record<ScreeningSectionKey, ScreeningStage> = {
  personal_history: 'Personal History',
  hypertension: 'Hypertension',
  diabetes: 'Diabetes',
  oral: 'Oral',
  breast: 'Breast',
  cervical: 'Cervical',
  copd: 'COPD',
};

export const MEDICAL_HISTORY_LIST: { key: keyof MedicalHistoryDefaults; label: string }[] = [
  { key: 'hypertension', label: 'Ever Diagnosed for Hypertension' },
  { key: 'diabetes', label: 'Ever Diagnosed for Diabetes' },
  { key: 'heartDiseases', label: 'Ever Diagnosed for Heart Diseases' },
  { key: 'stroke', label: 'Ever Diagnosed for Stroke' },
  { key: 'kidneyFailure', label: 'Ever Diagnosed for Kidney Failure' },
  { key: 'nonHealingWound', label: 'Ever Diagnosed for Non-Healing Wound' },
  { key: 'copd', label: 'Ever Diagnosed for COPD' },
  { key: 'asthma', label: 'Ever Diagnosed for Asthma' },
  { key: 'oralCancer', label: 'Ever Diagnosed for Oral Cancer' },
];

export const CERVICAL_QUESTIONS_LIST: { key: keyof CervicalQuestionsDefaults; label: string }[] = [
  { key: 'excessiveBleedingPeriods', label: 'Excessive Bleeding during periods?' },
  { key: 'bleedingBetweenPeriods', label: 'Bleeding between the periods?' },
  { key: 'bleedingAfterMenopause', label: 'Bleeding after menopause?' },
  { key: 'bleedingAfterIntercourse', label: 'Bleeding after intercourse?' },
  { key: 'foulSmellingDischarge', label: 'Foul smelling vaginal discharge?' },
  { key: 'trainedVisualExam', label: 'Trained For Visual Examination?' },
  { key: 'excessiveDischarge', label: 'Excessive Discharge' },
];

export const DYSPNOEA_OPTIONS = [
  'Dyspnoea only with strenuous exercise',
  'Dyspnoea when hurrying or walking up a slight hill',
  'Walks slower than people of the same age because of dyspnoea',
  'Stops for breath after walking about 100 metres',
  'Too breathless to leave the house or breathless when dressing',
];

export const DEFAULT_SCREENING_SETTINGS: ScreeningSettings = {
  healthInfrastructure: 'PETHIYA',
  dyspnoeaSeverity: 'Dyspnoea only with strenuous exercise',
  oralMouthIssue: 'No',
  copdCough: 'No',
  medicalHistory: {
    hypertension: 'No',
    diabetes: 'No',
    heartDiseases: 'No',
    stroke: 'No',
    kidneyFailure: 'No',
    nonHealingWound: 'No',
    copd: 'No',
    asthma: 'No',
    oralCancer: 'No',
  },
  cervicalQuestions: {
    excessiveBleedingPeriods: 'No',
    bleedingBetweenPeriods: 'No',
    bleedingAfterMenopause: 'No',
    bleedingAfterIntercourse: 'No',
    foulSmellingDischarge: 'No',
    trainedVisualExam: 'No',
    excessiveDischarge: 'No',
  },
};

export const SAMPLE_PORTAL_PATIENTS: SimulatedPatientRow[] = [
  {
    patientId: '258511268',
    patientName: 'Sunita Devi',
    ageGender: '42 / F',
    village: 'Pethiya East',
    examineState: 'enabled',
    availableSections: ['personal_history', 'hypertension', 'diabetes', 'oral', 'breast', 'cervical', 'copd'],
    existingHealthInfrastructure: 'PETHIYA',
    existingHeight: '158',
    existingWeight: '57',
  },
  {
    patientId: '258511274',
    patientName: 'Ramesh Verma',
    ageGender: '61 / M',
    village: 'Pethiya East',
    examineState: 'disabled',
    availableSections: ['personal_history', 'hypertension', 'diabetes', 'oral', 'copd'],
  },
  {
    patientId: '258511281',
    patientName: 'Mahesh Yadav',
    ageGender: '51 / M',
    village: 'Pethiya West',
    examineState: 'enabled',
    availableSections: ['personal_history', 'hypertension', 'diabetes', 'oral', 'copd'],
    existingMedicalHistory: { hypertension: 'Yes' },
  },
  {
    patientId: '258511289',
    patientName: 'Kavita Pal',
    ageGender: '29 / F',
    village: 'Pethiya North',
    examineState: 'missing',
    availableSections: ['personal_history', 'oral', 'breast', 'cervical', 'copd'],
  },
  {
    patientId: '258511295',
    patientName: 'Geeta Sharma',
    ageGender: '36 / F',
    village: 'Pethiya North',
    examineState: 'enabled',
    // Portal skips Hypertension & Diabetes (already completed) -> Personal History -> Oral -> Breast -> Cervical -> COPD
    availableSections: ['personal_history', 'oral', 'breast', 'cervical', 'copd'],
    existingHeight: '162',
    existingWeight: '61',
    existingOralMouthIssue: 'No',
  },
  {
    patientId: '258511304',
    patientName: 'Suresh Kumar',
    ageGender: '55 / M',
    village: 'Pethiya Central',
    examineState: 'no_perform_screening',
    availableSections: ['personal_history', 'hypertension', 'copd'],
  },
  {
    patientId: '258511312',
    patientName: 'Dinesh Singh',
    ageGender: '48 / M',
    village: 'Pethiya Central',
    examineState: 'disabled',
    availableSections: ['personal_history', 'hypertension', 'diabetes', 'copd'],
  },
  {
    patientId: '258511326',
    patientName: 'Rekha Tiwari',
    ageGender: '59 / F',
    village: 'Pethiya South',
    examineState: 'enabled',
    // Portal skips Breast & Cervical -> Personal History -> Hypertension -> Diabetes -> COPD
    availableSections: ['personal_history', 'hypertension', 'diabetes', 'copd'],
    existingHeight: '154',
    existingWeight: '54',
  },
  {
    patientId: '258511340',
    patientName: 'Ajay Chauhan',
    ageGender: '45 / M',
    village: 'Pethiya East',
    examineState: 'enabled',
    // Dynamic skip: Personal History -> Diabetes -> COPD
    availableSections: ['personal_history', 'diabetes', 'copd'],
  },
];
