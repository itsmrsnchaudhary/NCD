/* ============================================================================
 * NAND NCD Automation — Dynamic Multi-Section Engine
 * Target Members Page: https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncd/members
 * Target Screening Tab: https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncdmember/<id>?selectedTab=true&screenCode=CHO_SCREENING
 *
 * Fixes & Core Guarantees:
 * 1. Sends CONTENT_READY handshake on load so newly opened screening tabs start
 *    reliably with zero timing race condition.
 * 2. Detects Examine popups dynamically (above OR below the clicked Examine button)
 *    using DOM proximity + menu/popover containers without fixed coordinates.
 * 3. Dynamically detects ONLY the visible, active, incomplete section from the
 *    7 possible sections (Personal History, Hypertension, Diabetes, Oral, Breast,
 *    Cervical, COPD), excluding navigation tabs from form label queries.
 * 4. Separately handles native <select> (with async option loading waits) and
 *    custom searchable dropdowns (ng-select, select2, chosen, ui-select, mat-select,
 *    p-dropdown, Bootstrap) — always preserving pre-filled values.
 * 5. Never marks a section or patient complete on Save & Continue timeout or
 *    unverified click — throws SAVE_TIMEOUT or requests explicit operator confirmation
 *    if portal completion status is ambiguous.
 * 6. Never generates random clinical readings and never auto-approves clinical dialogs.
 * ============================================================================ */

(() => {
  if (window.__NAND_EKAVACH_LOADED__) return;
  window.__NAND_EKAVACH_LOADED__ = true;
  window.__NAND_EKAVACH_VERSION__ = "1.8.5";

  const MEMBERS_URL = "https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncd/members";
  const MEMBERS_PATH_REGEX = /\/techo\/ncd\/members\b/i;
  const SCREENING_PATH_REGEX = /\/techo\/ncdmember\/([^/?#]+)/i;

  const MEDICAL_HISTORY_FIELDS = [
    { key: "hypertension", label: "Hypertension", patterns: ["Ever Diagnosed for Hypertension", "Diagnosed for Hypertension", "History of Hypertension"] },
    { key: "diabetes", label: "Diabetes", patterns: ["Ever Diagnosed for Diabetes", "Diagnosed for Diabetes", "History of Diabetes"] },
    { key: "heartDiseases", label: "Heart Diseases", patterns: ["Ever Diagnosed for Heart Diseases", "Diagnosed for Heart Disease", "Heart Diseases", "Heart Disease"] },
    { key: "stroke", label: "Stroke", patterns: ["Ever Diagnosed for Stroke", "Diagnosed for Stroke", "History of Stroke"] },
    { key: "kidneyFailure", label: "Kidney Failure", patterns: ["Ever Diagnosed for Kidney Failure", "Diagnosed for Kidney Failure", "Kidney Failure"] },
    { key: "nonHealingWound", label: "Non-Healing Wound", patterns: ["Ever Diagnosed for Non-Healing Wound", "Non-Healing Wound", "Non Healing Wound"] },
    { key: "copd", label: "COPD", patterns: ["Ever Diagnosed for COPD", "Diagnosed for COPD", "History of COPD"] },
    { key: "asthma", label: "Asthma", patterns: ["Ever Diagnosed for Asthma", "Diagnosed for Asthma", "History of Asthma"] },
    { key: "oralCancer", label: "Oral Cancer", patterns: ["Ever Diagnosed for Oral Cancer", "Diagnosed for Oral Cancer", "Oral Cancer"] }
  ];

  const CERVICAL_FIELDS = [
    { key: "excessiveBleedingPeriods", label: "Excessive Bleeding during periods?", patterns: ["Excessive Bleeding during periods?", "Excessive Bleeding during periods"] },
    { key: "bleedingBetweenPeriods", label: "Bleeding between the periods?", patterns: ["Bleeding between the periods?", "Bleeding between the periods", "Bleeding between periods"] },
    { key: "bleedingAfterMenopause", label: "Bleeding after menopause?", patterns: ["Bleeding after menopause?", "Bleeding after menopause"] },
    { key: "bleedingAfterIntercourse", label: "Bleeding after intercourse?", patterns: ["Bleeding after intercourse?", "Bleeding after intercourse"] },
    { key: "foulSmellingDischarge", label: "Foul smelling vaginal discharge?", patterns: ["Foul smelling vaginal discharge?", "Foul smelling vaginal discharge"] },
    { key: "trainedVisualExam", label: "Trained For Visual Examination?", patterns: ["Trained For Visual Examination?", "Trained For Visual Examination"] },
    { key: "excessiveDischarge", label: "Excessive Discharge", patterns: ["Excessive Discharge"] }
  ];

  const ALL_SCREENING_SECTIONS = [
    "personal_history",
    "hypertension",
    "diabetes",
    "oral",
    "breast",
    "cervical",
    "copd"
  ];

  const SECTION_DISPLAY_NAMES = {
    personal_history: "Personal History",
    hypertension: "Hypertension",
    diabetes: "Diabetes",
    oral: "Oral",
    breast: "Breast",
    cervical: "Cervical",
    copd: "COPD"
  };

  const DEFAULT_APPROVED_CONFIRMATION_PATTERNS = [
    "are you sure you want to save",
    "are you sure you want to submit",
    "are you sure you want to continue",
    "are you sure you want to proceed",
    "are you sure want to submit",
    "are you sure want to save",
    "are you sure want to continue",
    "do you want to save",
    "do you want to submit",
    "do you want to continue",
    "do you want to proceed",
    "confirm to save",
    "confirm to submit",
    "confirm to continue",
    "confirm submission",
    "submit screening",
    "save and continue",
    "save & continue",
    "once submitted",
    "cannot be edited after",
    "verify entered details",
    "are you sure you want to confirm"
  ];

  const BLOCKED_CONFIRMATION_REGEX =
    /\b(delete|remove|discard|cancel screening|logout|log out|sign out|exit without|mismatch|wrong patient|contradict|duplicate|already screened|refer|referral|referred|suspect|suspected|positive|cancer|malignan|biopsy|emergency|critical|high risk|pregnant|pregnancy|died|death|deceased|re-?open|overwrite existing)\b/i;

  let isLoopActive = false;
  let isFormSaveInProgress = false;
  let timerExpiredPendingPause = false;
  let timerExpiredPauseInfo = null;
  let abortController = null;
  let pendingResolver = null;
  let pendingTaskId = null;
  let activeSubmissionLock = null;
  let activeConfirmationLock = null;
  let pendingNativeConfirmResult = null;
  const processedConfirmDialogs = new WeakSet();
  const processedSectionsByPatient = new Map(); // patientId -> Set<sectionKey>
  const sectionTrackersByPatient = new Map(); // patientId -> { savedVerified, skippedDisabledCompleted, pending, failed, notApplicable, applicable, sectionStatuses, disabledReasons, lastObservedHardDisabled, tabsDetected, lastUpdatedAt }
  const resolvedInfraByPatient = new Map(); // patientId -> string
  const resolvedPatientMeta = new Map(); // patientId -> { ekavachId, patientName, rowNumber, seqIndex, patientLabel }
  const hydratedPatientSummaries = new Map(); // patientId -> { patientName, ekavachId, gender, isPlaceholder }
  const activeCheckpointByPatient = new Map(); // patientId -> { patientId, ekavachId, patientName, seqIndex, patientLabel, excelRowNumber, sectionKey, sectionLabel, field, action, updatedAt }
  let pendingResumeCheckpoint = null;
  let activeSkipOnceAction = null;
  let lastDispatchedStatusKey = "";
  let lastDispatchedStatusAt = 0;

  const MAX_PATIENT_CACHE_ENTRIES = 25;

  function pruneMapCache(map, keepKey = null) {
    if (!map || map.size <= MAX_PATIENT_CACHE_ENTRIES) return;
    const keepStr = keepKey ? String(keepKey) : "";
    for (const key of map.keys()) {
      if (map.size <= MAX_PATIENT_CACHE_ENTRIES) break;
      if (keepStr && String(key) === keepStr) continue;
      map.delete(key);
    }
  }

  function prunePatientCaches(keepPatientId = null) {
    pruneMapCache(processedSectionsByPatient, keepPatientId);
    pruneMapCache(sectionTrackersByPatient, keepPatientId);
    pruneMapCache(resolvedInfraByPatient, keepPatientId);
    pruneMapCache(resolvedPatientMeta, keepPatientId);
    pruneMapCache(hydratedPatientSummaries, keepPatientId);
    pruneMapCache(activeCheckpointByPatient, keepPatientId);
  }

  function recordLiveCheckpoint(patientId, patch = {}) {
    const pid = String(patientId || (isScreeningPage() ? extractPatientIdFromUrl() : "") || "").trim();
    if (!pid) return null;
    const prev = activeCheckpointByPatient.get(pid) || {};
    const meta = resolvedPatientMeta.get(pid) || {};
    const next = {
      ...prev,
      patientId: pid,
      ekavachId: patch.ekavachId !== undefined ? patch.ekavachId : (prev.ekavachId || meta.ekavachId || ""),
      patientName: patch.patientName !== undefined ? patch.patientName : (prev.patientName || meta.patientName || ""),
      seqIndex: Number(patch.seqIndex || prev.seqIndex || meta.seqIndex) || 0,
      patientLabel: patch.patientLabel || prev.patientLabel || meta.patientLabel || "",
      excelRowNumber: patch.excelRowNumber !== undefined ? patch.excelRowNumber : (prev.excelRowNumber ?? meta.rowNumber ?? null),
      sectionKey: patch.sectionKey !== undefined ? patch.sectionKey : (prev.sectionKey || null),
      sectionLabel: patch.sectionLabel !== undefined ? patch.sectionLabel : (prev.sectionLabel || ""),
      field: patch.field !== undefined ? patch.field : (prev.field || ""),
      action: patch.action !== undefined ? patch.action : (prev.action || ""),
      updatedAt: Date.now()
    };
    activeCheckpointByPatient.set(pid, next);
    prunePatientCaches(pid);
    return next;
  }

  const pendingMainWorldBridgeRequests = new Map();

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== "nand-ekavach-bridge") return;
      if (data.type === "NATIVE_CONFIRM_RESULT") {
        pendingNativeConfirmResult = {
          token: String(data.token || ""),
          approved: Boolean(data.approved),
          message: normalizeText(data.message || ""),
          matchedPattern: String(data.matchedPattern || ""),
          reason: String(data.reason || ""),
          receivedAt: Date.now()
        };
      } else if (data.type === "NAND_NG_RESULT" && data.reqId) {
        const entry = pendingMainWorldBridgeRequests.get(data.reqId);
        if (entry) {
          pendingMainWorldBridgeRequests.delete(data.reqId);
          clearTimeout(entry.timer);
          entry.resolve({ available: true, ...data });
        }
      }
    });
  }

  function lookupAuthorizedPatientRecord(patientRecords, patientId, ekavachId) {
    if (!patientRecords || typeof patientRecords !== "object") return null;
    const keys = [patientId, ekavachId]
      .map((k) => String(k || "").trim().toUpperCase())
      .filter(Boolean);
    for (const k of keys) {
      if (patientRecords[k] && typeof patientRecords[k] === "object") {
        return patientRecords[k];
      }
    }
    return null;
  }

  // Strictly sequential Excel row lookup by Patient Number (seqIndex = 1, 2, 3...)
  // NEVER matches by Patient ID or Patient Name!
  function getSequentialExcelRow(excelData, seqIndex) {
    if (!excelData || !Array.isArray(excelData.rows) || excelData.rows.length === 0) return null;
    const idx = Number(seqIndex);
    if (!Number.isFinite(idx) || idx < 1) return null;
    const validRows = excelData.rows.filter((r) => r && r.valid !== false);
    if (validRows.length > 0) {
      return validRows[idx - 1] || null;
    }
    if (excelData.bySeq && excelData.bySeq[String(idx)]) {
      return excelData.bySeq[String(idx)];
    }
    return excelData.rows[idx - 1] || null;
  }

  function valuesDifferNumerically(portalStr, excelStr) {
    const pTrim = String(portalStr ?? "").trim();
    const eTrim = String(excelStr ?? "").trim();
    if (!pTrim || !eTrim) return false;
    const pNum = Number(pTrim);
    const eNum = Number(eTrim);
    if (Number.isFinite(pNum) && Number.isFinite(eNum)) {
      return Math.abs(pNum - eNum) > 0.001;
    }
    return pTrim.toLowerCase() !== eTrim.toLowerCase();
  }

  function validateExcelValueForField(excelRow, fieldKey, fieldLabel) {
    const rowNumber = excelRow?.rowNumber || "?";
    const rawVal =
      excelRow?.raw && Object.prototype.hasOwnProperty.call(excelRow.raw, fieldKey)
        ? excelRow.raw[fieldKey]
        : excelRow?.[fieldKey] ?? "";
    const trimmed = String(rawVal ?? "").trim();

    if (!trimmed) {
      return {
        ok: false,
        value: "",
        reason: `Row ${rowNumber} · ${fieldLabel} is blank in uploaded Excel`
      };
    }
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      return {
        ok: false,
        value: trimmed,
        reason: `Row ${rowNumber} · ${fieldLabel} ("${trimmed}") is not a valid positive number`
      };
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) {
      return {
        ok: false,
        value: trimmed,
        reason: `Row ${rowNumber} · ${fieldLabel} ("${trimmed}") must be greater than 0`
      };
    }
    // No preset min/max cutoffs — use exact actual measurement from uploaded Excel
    return { ok: true, value: trimmed, num };
  }

  async function resolveNumericField({
    existingPortalValue,
    excelRow,
    authorizedRecord,
    fieldKey,
    fieldLabel,
    section,
    patientId,
    ekavachId,
    patientName,
    seqIndex,
    patientLabel
  }) {
    const existing = String(existingPortalValue ?? "").trim();
    if (existing) {
      // Existing Value Protection: preserve existing portal value and log discrepancy if Excel differs
      if (excelRow) {
        const rawExcel = String(
          excelRow?.raw && Object.prototype.hasOwnProperty.call(excelRow.raw, fieldKey)
            ? excelRow.raw[fieldKey]
            : excelRow?.[fieldKey] ?? ""
        ).trim();
        if (rawExcel && valuesDifferNumerically(existing, rawExcel)) {
          await sendBg({
            type: "CONTENT_PORTAL_DISCREPANCY",
            seqIndex: seqIndex ?? excelRow.seqIndex ?? null,
            patientLabel: patientLabel || excelRow.patientLabel || "",
            patientId,
            ekavachId,
            patientName,
            rowNumber: excelRow.rowNumber,
            section,
            field: fieldLabel,
            portalValue: existing,
            excelValue: rawExcel
          }).catch(() => {});
        }
      }
      return { status: "preserved", value: existing };
    }

    if (excelRow) {
      const check = validateExcelValueForField(excelRow, fieldKey, fieldLabel);
      if (!check.ok) {
        return {
          status: "invalid",
          rowNumber: excelRow.rowNumber,
          seqIndex: excelRow.seqIndex,
          patientLabel: excelRow.patientLabel,
          field: fieldLabel,
          value: check.value,
          reason: check.reason
        };
      }
      return { status: "fill", value: check.value, source: "excel", rowNumber: excelRow.rowNumber };
    }

    const authVal = String(authorizedRecord?.[fieldKey] ?? "").trim();
    if (authVal) {
      return { status: "fill", value: authVal, source: "authorized" };
    }

    return { status: "missing", value: "" };
  }

  async function reportSectionSaved(sectionName, patientId, ekavachId, detail = "Saved", sectionKey = null, sectionTracker = null) {
    const meta = resolvedPatientMeta.get(patientId) || {};
    try {
      await sendBg({
        type: "CONTENT_SECTION_SAVED",
        section: sectionName,
        sectionKey: sectionKey || null,
        sectionTracker: sectionTracker || null,
        patientId,
        ekavachId: ekavachId || meta.ekavachId || "",
        patientLabel: meta.patientLabel || "",
        detail
      });
    } catch (_) {}
  }

  async function reportSectionTrackerUpdate(patientId, sectionTracker) {
    if (!patientId || !sectionTracker) return;
    try {
      await sendBg({
        type: "CONTENT_SECTION_TRACKER_UPDATE",
        patientId,
        sectionTracker
      });
    } catch (_) {}
  }

  function getApprovedConfirmationPatterns(settings) {
    if (Array.isArray(settings?.approvedConfirmationPatterns) && settings.approvedConfirmationPatterns.length > 0) {
      return settings.approvedConfirmationPatterns
        .map((p) => normalizeText(p))
        .filter((p) => p.length >= 4);
    }
    return DEFAULT_APPROVED_CONFIRMATION_PATTERNS;
  }

  async function reportConfirmationEvent(entry) {
    try {
      await sendBg({
        type: "CONTENT_CONFIRMATION_EVENT",
        entry: {
          ...entry,
          timestamp: entry?.timestamp || new Date().toISOString()
        }
      });
    } catch (_) {}
  }

  function armNativeConfirmBridge(token, sectionKey, stageName, settings, patientLabel) {
    if (typeof window === "undefined" || typeof window.postMessage !== "function") return;
    try {
      const origin = window.location?.origin && window.location.origin !== "null" ? window.location.origin : "*";
      window.postMessage(
        {
          source: "nand-ekavach-content",
          type: "ARM_NATIVE_CONFIRM",
          token,
          section: stageName || sectionKey,
          patientLabel: patientLabel || "",
          approvedPatterns: getApprovedConfirmationPatterns(settings),
          expiresAt: Date.now() + Math.max(8000, Number(settings?.timings?.saveTimeoutMs) || 12000)
        },
        origin
      );
    } catch (_) {}
  }

  function disarmNativeConfirmBridge(token) {
    if (typeof window === "undefined" || typeof window.postMessage !== "function") return;
    try {
      const origin = window.location?.origin && window.location.origin !== "null" ? window.location.origin : "*";
      window.postMessage(
        {
          source: "nand-ekavach-content",
          type: "DISARM_NATIVE_CONFIRM",
          token: token || ""
        },
        origin
      );
    } catch (_) {}
  }

  function callMainWorldBridge(type, el, payload = {}, timeoutMs = 450) {
    if (
      !el ||
      !el.isConnected ||
      typeof window === "undefined" ||
      typeof window.postMessage !== "function"
    ) {
      return Promise.resolve({ available: false, ok: false });
    }
    const reqId = `ng_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const probeId = `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const prevProbe = el.getAttribute?.("data-nand-probe") || null;
    try {
      el.setAttribute("data-nand-probe", probeId);
    } catch (_) {
      return Promise.resolve({ available: false, ok: false });
    }

    return new Promise((resolve) => {
      const cleanup = () => {
        try {
          if (prevProbe !== null) el.setAttribute("data-nand-probe", prevProbe);
          else el.removeAttribute("data-nand-probe");
        } catch (_) {}
      };
      const timer = setTimeout(() => {
        pendingMainWorldBridgeRequests.delete(reqId);
        cleanup();
        resolve({ available: false, ok: false, timedOut: true });
      }, Math.max(120, Number(timeoutMs) || 450));

      pendingMainWorldBridgeRequests.set(reqId, {
        timer,
        resolve: (res) => {
          cleanup();
          resolve(res);
        }
      });

      try {
        const origin = window.location?.origin && window.location.origin !== "null" ? window.location.origin : "*";
        window.postMessage(
          {
            source: "nand-ekavach-content",
            type,
            reqId,
            probeId,
            ...payload
          },
          origin
        );
      } catch (_) {
        clearTimeout(timer);
        pendingMainWorldBridgeRequests.delete(reqId);
        cleanup();
        resolve({ available: false, ok: false });
      }
    });
  }

  async function requestMainWorldNgInspect(el) {
    if (!el || !el.isConnected) return { available: false, ok: false, inspection: null };
    return await callMainWorldBridge("NAND_NG_INSPECT", el, {}, 350);
  }

  async function requestMainWorldNgSelect(el, desiredText, exactOnly = false) {
    if (!el || !el.isConnected) return { available: false, ok: false };
    return await callMainWorldBridge(
      "NAND_NG_SELECT_OPTION",
      el,
      { desiredText: String(desiredText || ""), exactOnly: Boolean(exactOnly) },
      650
    );
  }

  /* --------------------------------------------------------------------------
   * Messaging & Status Helpers
   * -------------------------------------------------------------------------- */
  const TRANSIENT_BG_ERROR_REGEX =
    /message port closed|could not establish connection|receiving end does not exist|back\/forward cache/i;

  function sendBgOnce(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "Runtime messaging error";
            const err = new Error(errMsg);
            err.isRuntimeError = true;
            reject(err);
            return;
          }
          if (!response || !response.ok) {
            const err = new Error(response?.error || "Background request failed");
            err.isLogicalError = true;
            reject(err);
            return;
          }
          resolve(response);
        });
      } catch (err) {
        err.isRuntimeError = true;
        reject(err);
      }
    });
  }

  async function sendBg(msg) {
    const retryDelays = [150, 400];
    let lastErr = null;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        return await sendBgOnce(msg);
      } catch (err) {
        lastErr = err;
        const msgText = String(err?.message || "");
        if (
          err?.isLogicalError ||
          /extension context invalidated/i.test(msgText) ||
          !TRANSIENT_BG_ERROR_REGEX.test(msgText) ||
          attempt >= retryDelays.length
        ) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
      }
    }
    throw lastErr || new Error("Background request failed");
  }

  function logEvent(stage, message, level = "info", patientId = null) {
    // Non-blocking fire-and-forget log dispatch so informational logging never stalls DOM automation
    try {
      sendBg({ type: "CONTENT_LOG", entry: { stage, message, level, patientId } }).catch(() => {});
    } catch (_) {}
    return Promise.resolve();
  }

  function buildPauseContext(code, stage, message, overrides = {}) {
    const onScreening = isScreeningPage();
    const urlPid = onScreening ? extractPatientIdFromUrl() : null;
    const pid = String(overrides.patientId ?? urlPid ?? "").trim();
    const meta = pid ? resolvedPatientMeta.get(pid) || null : null;
    const liveCp = pid ? activeCheckpointByPatient.get(pid) || null : null;
    const detectedSec = onScreening ? detectActiveScreeningSection() : "unknown";
    const sectionKey =
      overrides.sectionKey !== undefined
        ? overrides.sectionKey
        : detectedSec !== "unknown"
        ? detectedSec
        : liveCp?.sectionKey || null;
    const trackerObj = pid && sectionTrackersByPatient.has(pid) ? serializeSectionTracker(sectionTrackersByPatient.get(pid)) : null;
    const completedSections =
      pid && processedSectionsByPatient.has(pid)
        ? Array.from(processedSectionsByPatient.get(pid))
        : Array.isArray(overrides.completedSections)
        ? [...overrides.completedSections]
        : Array.isArray(trackerObj?.savedVerified)
        ? [...trackerObj.savedVerified]
        : [];
    const resolvedField = String(
      overrides.field ??
        overrides.pauseDetails?.field ??
        liveCp?.field ??
        ""
    ).trim();
    const skippedDisabledSections = Array.isArray(overrides.skippedDisabledSections)
      ? [...overrides.skippedDisabledSections]
      : Array.isArray(trackerObj?.skippedDisabledCompleted)
      ? [...trackerObj.skippedDisabledCompleted]
      : [];
    const prePauseDisabledTabs = Array.isArray(overrides.prePauseDisabledTabs)
      ? [...overrides.prePauseDisabledTabs]
      : Array.isArray(overrides.diagnostics?.prePauseDisabledTabs)
      ? [...overrides.diagnostics.prePauseDisabledTabs]
      : [];
    const resolvedSectionLabel = String(
      overrides.sectionLabel ??
        (stage && stage !== "Workflow" ? stage : null) ??
        (sectionKey ? SECTION_DISPLAY_NAMES[sectionKey] : null) ??
        liveCp?.sectionLabel ??
        stage ??
        ""
    ).trim();
    const resolvedPendingAction = String(overrides.pendingAction ?? liveCp?.action ?? message ?? "");
    return {
      tabUrl: window.location.href,
      isScreeningTab: onScreening,
      patientId: pid,
      ekavachId: String(overrides.ekavachId ?? meta?.ekavachId ?? liveCp?.ekavachId ?? "").trim(),
      patientName: String(overrides.patientName ?? meta?.patientName ?? liveCp?.patientName ?? "").trim(),
      seqIndex: Number(overrides.seqIndex ?? meta?.seqIndex ?? liveCp?.seqIndex) || 0,
      patientLabel: String(overrides.patientLabel ?? meta?.patientLabel ?? liveCp?.patientLabel ?? "").trim(),
      excelRowNumber: overrides.excelRowNumber ?? meta?.rowNumber ?? liveCp?.excelRowNumber ?? null,
      sectionKey,
      sectionLabel: resolvedSectionLabel,
      field: resolvedField,
      sectionTracker: trackerObj,
      completedSections,
      skippedDisabledSections,
      prePauseDisabledTabs,
      failedOperation: {
        code: String(code || "AUTOMATION_PAUSED"),
        sectionKey,
        sectionLabel: resolvedSectionLabel,
        field: resolvedField,
        reason: String(overrides.pauseDetails?.reason || message || ""),
        pendingAction: resolvedPendingAction,
        timestamp: new Date().toISOString()
      },
      errorCode: String(code || "AUTOMATION_PAUSED"),
      errorMessage: String(message || ""),
      pauseDetails: overrides.pauseDetails || null,
      pendingAction: resolvedPendingAction
    };
  }

  async function reportError(code, stage, message, detail = "", patientId = null, diagnostics = null, pauseDetails = null) {
    stopLoopLocally();
    const resolvedDetails = pauseDetails || null;
    const pauseContext = buildPauseContext(code, resolvedDetails?.section || stage, message, {
      patientId: patientId && !/^Patient\s+\d+$/i.test(String(patientId)) ? patientId : undefined,
      patientLabel: patientId && /^Patient\s+\d+$/i.test(String(patientId)) ? String(patientId) : undefined,
      field: resolvedDetails?.field,
      pauseDetails: resolvedDetails,
      diagnostics,
      prePauseDisabledTabs: diagnostics?.prePauseDisabledTabs || resolvedDetails?.prePauseDisabledTabs || []
    });
    try {
      await sendBg({
        type: "CONTENT_ERROR",
        pauseOnError: true,
        pauseContext,
        pauseDetails: resolvedDetails,
        entry: { code, stage: resolvedDetails?.section || stage, message, detail, patientId, diagnostics, pauseDetails: resolvedDetails }
      });
    } catch (_) {}
    renderDockError(code, resolvedDetails?.section || stage, message, diagnostics, pauseContext);
  }

  async function updateStatus(patch, { critical = false } = {}) {
    if (!patch || typeof patch !== "object") return null;
    if (isScreeningPage()) {
      const urlPid = extractPatientIdFromUrl();
      if (urlPid && (patch.currentField || patch.currentAction || patch.currentStage)) {
        const mappedStageKey = patch.currentStage ? mapTextToSectionKey(patch.currentStage) : null;
        recordLiveCheckpoint(urlPid, {
          ...(mappedStageKey ? { sectionKey: mappedStageKey, sectionLabel: SECTION_DISPLAY_NAMES[mappedStageKey] || patch.currentStage } : {}),
          ...(patch.currentField ? { field: patch.currentField } : {}),
          ...(patch.currentAction ? { action: patch.currentAction } : {})
        });
      }
    }
    const isCritical =
      critical ||
      Object.prototype.hasOwnProperty.call(patch, "status") ||
      Object.prototype.hasOwnProperty.call(patch, "pendingOperatorTask") ||
      Object.prototype.hasOwnProperty.call(patch, "completedCount");

    if (!isCritical) {
      const now = Date.now();
      const key = JSON.stringify(patch);
      if (key === lastDispatchedStatusKey && now - lastDispatchedStatusAt < 600) {
        return null;
      }
      lastDispatchedStatusKey = key;
      lastDispatchedStatusAt = now;
      // Fire-and-forget transient progress updates so background storage writes never block form entry
      sendBg({ type: "CONTENT_STATUS", ...patch }).catch(() => {});
      return null;
    }

    try {
      lastDispatchedStatusKey = "";
      lastDispatchedStatusAt = Date.now();
      const res = await sendBg({ type: "CONTENT_STATUS", ...patch });
      return res.state;
    } catch (_) {
      return null;
    }
  }

  function stopLoopLocally() {
    isLoopActive = false;
    isFormSaveInProgress = false;
    activeSubmissionLock = null;
    activeConfirmationLock = null;
    activeSkipOnceAction = null;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    if (pendingResolver) {
      pendingResolver({ decision: "cancel", payload: {} });
      pendingResolver = null;
      pendingTaskId = null;
    }
  }

  function checkAborted() {
    if (!isLoopActive || abortController?.signal?.aborted) {
      const err = new Error("ABORTED");
      err.isAbort = true;
      throw err;
    }
  }

  function sleep(ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(), ms);
      if (abortController?.signal) {
        const onAbort = () => {
          clearTimeout(timer);
          const err = new Error("ABORTED");
          err.isAbort = true;
          reject(err);
        };
        if (abortController.signal.aborted) onAbort();
        else abortController.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  /* --------------------------------------------------------------------------
   * Portal Route, Patient Identity & Safety Health Checks
   * -------------------------------------------------------------------------- */
  function isMembersListPage(url = window.location.href) {
    return MEMBERS_PATH_REGEX.test(url);
  }

  function extractPatientIdFromUrl(url = window.location.href) {
    const match = String(url || "").match(SCREENING_PATH_REGEX);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function isScreeningPage(url = window.location.href) {
    return Boolean(extractPatientIdFromUrl(url));
  }

  function isInsideExtensionDock(el) {
    if (!el) return false;
    return Boolean(el.closest && el.closest("#nand-ekavach-operator-dock"));
  }

  function isInsideNavChrome(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest("nav, .nav-tabs, .nav-pills, [role='tablist'], thead, #nand-ekavach-operator-dock"));
  }

  function extractScreeningPatientSummary() {
    let patientName = "";
    let ekavachId = "";
    let gender = "";
    let isPlaceholder = false;

    const bodyText = document.body?.innerText || "";
    const summaryMatch = bodyText.match(/Patient Summary[\s\S]{0,360}/i);
    const summaryBlock = summaryMatch ? summaryMatch[0] : "";

    if (/years\s*\|\s*trans\b/i.test(summaryBlock) || /\b0\s+years\s*\|\s*trans\b/i.test(bodyText)) {
      isPlaceholder = true;
    }

    const ekMatch = (summaryBlock || bodyText).match(/\(([A-Z]\d{6,14}[A-Z0-9]?)\)/);
    if (ekMatch) {
      ekavachId = ekMatch[1].trim().toUpperCase();
    } else {
      const bareEk = (summaryBlock || bodyText.slice(0, 600)).match(/\b([A-Z]\d{7,14}[A-Z]?)\b/);
      if (bareEk) ekavachId = bareEk[1].trim().toUpperCase();
    }

    const genderMatch =
      summaryBlock.match(/\b\d+\s*years?\s*\|\s*(Male|Female|Trans|Other)\b/i) ||
      (summaryBlock || bodyText.slice(0, 600)).match(/\bGender\s*:\s*(Male|Female|Trans|Other)\b/i);
    if (genderMatch) {
      gender = genderMatch[1];
      if (gender.toLowerCase() !== "trans") {
        isPlaceholder = false;
      }
    }

    // Look for real patient name in Patient Summary card or member header (supports Devanagari / Unicode & Latin)
    const candidates = document.querySelectorAll(
      ".member-name, .patient-name, .member-details strong, .member-details h4, .member-details h5, .member-info strong, .member-info span, .card-header h4, .card-header h5, .card-body h4, .card-body h5, .card-body strong, .page-title"
    );
    for (const el of candidates) {
      if (!isVisible(el) || isInsideExtensionDock(el) || isInsideNavChrome(el)) continue;
      let txt = normalizeText(el.innerText);
      if (!txt) continue;
      // Strip trailing "(A345643774N)" if name and Ekavach ID share one heading
      txt = txt.replace(/\([A-Z]\d{6,14}[A-Z0-9]?\)/g, "").trim();
      if (
        txt.length >= 2 &&
        txt.length <= 65 &&
        /[\p{L}]/u.test(txt) &&
        !/^(0|patient summary|screening|cho screening|personal history|personal examination|hypertension|diabetes|oral|breast|cervical|copd|members|health infrastructure|medical history|family history|general details|save & continue|back)$/i.test(
          txt
        ) &&
        !/\byears?\s*\|/i.test(txt)
      ) {
        patientName = txt;
        break;
      }
    }

    return { patientName, ekavachId, gender, isPlaceholder };
  }

  function extractScreeningPatientName() {
    return extractScreeningPatientSummary().patientName;
  }

  async function waitForPatientSummaryReady(timeoutMs = 10000, patientId = null) {
    // Fast-path: reuse cached hydrated summary for the same patient across sections 2..7
    if (patientId && hydratedPatientSummaries.has(patientId)) {
      const cached = hydratedPatientSummaries.get(patientId);
      if (cached && !cached.isPlaceholder) {
        return cached;
      }
    }

    const inspectHydrated = () => {
      if (hasActiveSpinner()) return null;
      const summary = extractScreeningPatientSummary();
      if (!summary.isPlaceholder && (Boolean(summary.ekavachId) || Boolean(summary.gender))) {
        return summary;
      }
      const healthSelect = readCurrentDropdownValue(["Health Infrastructure"]);
      const infraSelectEl = healthSelect.nativeSelect || healthSelect.backingSelect;
      const hasRealInfraOptions = Boolean(
        infraSelectEl &&
          Array.from(infraSelectEl.options || []).some(
            (o) => o.value && !isPlaceholderSelection(o.textContent)
          )
      );
      if (!summary.isPlaceholder && hasRealInfraOptions) {
        return summary;
      }
      return null;
    };

    const immediate = inspectHydrated();
    if (immediate) {
      // If tabs are already rendered, reuse immediate summary without a duplicate DOM scan; otherwise brief 25ms Angular digest settle
      const tabsInfo = inspectPortalScreeningSections();
      let finalSummary = immediate;
      if (!tabsInfo.tabsDetected) {
        await sleep(25);
        finalSummary = extractScreeningPatientSummary();
      }
      if (patientId && !finalSummary.isPlaceholder) hydratedPatientSummaries.set(patientId, finalSummary);
      return finalSummary;
    }

    const waited = await waitForCondition(inspectHydrated, timeoutMs, "patient summary hydration").catch(() => null);
    if (waited) {
      const tabsInfo = inspectPortalScreeningSections();
      let finalSummary = waited;
      if (!tabsInfo.tabsDetected) {
        await sleep(30);
        finalSummary = extractScreeningPatientSummary();
      }
      if (patientId && !finalSummary.isPlaceholder) hydratedPatientSummaries.set(patientId, finalSummary);
      return finalSummary;
    }
    return extractScreeningPatientSummary();
  }

  function checkPortalHealth() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw Object.assign(new Error("Network offline detected. Check internet connectivity before resuming."), {
        code: "NETWORK_OFFLINE"
      });
    }
    const href = window.location.href.toLowerCase();
    const onKnownPortalRoute = isMembersListPage(href) || isScreeningPage(href);

    if (
      href.includes("/login") ||
      href.includes("/signin") ||
      (!onKnownPortalRoute && document.querySelector("input[type='password']"))
    ) {
      throw Object.assign(
        new Error("Portal session expired or login screen detected. Please log in manually and resume."),
        { code: "SESSION_EXPIRED" }
      );
    }

    // Only pay for full-body text scan if a visible modal/alert or unknown route suggests session expiry
    if (!onKnownPortalRoute || hasVisiblePortalDialog()) {
      const bodyText = (document.body?.textContent || "").toLowerCase();
      if (
        bodyText.includes("session expired") ||
        bodyText.includes("session has expired") ||
        bodyText.includes("please login again")
      ) {
        throw Object.assign(
          new Error("Portal session expired or login screen detected. Please log in manually and resume."),
          { code: "SESSION_EXPIRED" }
        );
      }
    }

    const captcha = document.querySelector("[class*='captcha' i], iframe[src*='recaptcha' i]");
    if (captcha && isVisible(captcha)) {
      throw Object.assign(
        new Error("Security verification / CAPTCHA detected. Automation paused for manual operator action."),
        { code: "SECURITY_CHALLENGE" }
      );
    }

    const errToast = findVisibleErrorAlert();
    if (errToast) {
      throw Object.assign(new Error(`Portal reported an error: ${errToast}`), {
        code: "PORTAL_ERROR_ALERT"
      });
    }
  }

  const ERROR_ALERT_SELECTOR =
    ".toast-error, .alert-danger, [role='alert'].error, .swal2-icon-error, .p-toast-message-error";
  const VALIDATION_MESSAGE_SELECTOR =
    ".invalid-feedback, .ng-invalid-feedback, [ng-message], [ng-messages] .ng-active, .has-error .help-block, .text-danger, .error-message, .error-text, .help-block.error, .mat-error, .p-error, .validation-message, [role='alert'].text-danger";

  function findVisibleErrorAlert() {
    const els = document.querySelectorAll(ERROR_ALERT_SELECTOR);
    for (const el of els) {
      const quickText = normalizeText(el.textContent);
      if (!quickText || !/error|failed|unable|500|401|403|unauthorized|invalid|required|mandatory/i.test(quickText)) {
        continue;
      }
      if (isVisible(el) && !isInsideExtensionDock(el)) {
        const text = normalizeText(el.innerText || quickText);
        if (text && /error|failed|unable|500|401|403|unauthorized|invalid|required|mandatory/i.test(text)) {
          return text.slice(0, 220);
        }
      }
    }
    return null;
  }

  function findVisibleValidationMessage(scopeRoot = document) {
    const root = scopeRoot && typeof scopeRoot.querySelectorAll === "function" ? scopeRoot : document;
    let els = [];
    try {
      els = root.querySelectorAll(VALIDATION_MESSAGE_SELECTOR);
    } catch (_) {
      return null;
    }
    for (const el of els) {
      const quickText = normalizeText(el.textContent);
      if (!quickText || quickText.length <= 2 || quickText.length >= 200 || /^\*$/.test(quickText)) {
        continue;
      }
      if (isVisible(el) && !isInsideExtensionDock(el)) {
        const t = normalizeText(el.innerText || quickText);
        if (t && t.length > 2 && t.length < 200 && !/^\*$/.test(t)) {
          return t;
        }
      }
    }
    return null;
  }

  /* --------------------------------------------------------------------------
   * Robust DOM Discovery, Event Dispatch & Angular Form Utilities
   * -------------------------------------------------------------------------- */
  function normalizeText(str) {
    return String(str || "")
      .replace(/\s+/g, " ")
      .replace(/\*/g, "")
      .trim();
  }

  function isTabPaneHidden(pane) {
    if (!pane) return false;
    if (pane.hidden || pane.getAttribute("aria-hidden") === "true" || pane.classList.contains("ng-hide")) {
      return true;
    }
    const style = window.getComputedStyle(pane);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return true;
    }
    if (!pane.classList.contains("active") && !pane.classList.contains("show")) {
      const rect = pane.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        return true;
      }
    }
    return false;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;

    // Fast-path geometry check BEFORE expensive ancestor getComputedStyle walks
    const rect = el.getBoundingClientRect();
    let hasBox = rect.width > 0 && rect.height > 0;
    if (!hasBox) {
      if (typeof el.getClientRects === "function" && el.getClientRects().length > 0) {
        for (const r of el.getClientRects()) {
          if (r.width > 0 && r.height > 0) {
            hasBox = true;
            break;
          }
        }
      }
      if (!hasBox) {
        const selfStyle = window.getComputedStyle(el);
        if (selfStyle.display === "contents" && el.firstElementChild) {
          const childRect = el.firstElementChild.getBoundingClientRect();
          hasBox = childRect.width > 0 && childRect.height > 0;
        }
      }
      if (!hasBox) return false;
    }

    if (el.closest && el.closest("[hidden], [aria-hidden='true'], .ng-hide")) return false;

    const closestTabPane = el.closest ? el.closest(".tab-pane") : null;
    if (closestTabPane && isTabPaneHidden(closestTabPane)) return false;

    // Native Blink C++ visibility check avoids walking up to 35 ancestors with getComputedStyle() in JS
    if (typeof el.checkVisibility === "function") {
      try {
        return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      } catch (_) {}
    }

    // Fallback ancestor walk for environments without Element.prototype.checkVisibility
    let curr = el;
    let depth = 0;
    while (curr && curr !== document.body && curr !== document.documentElement && depth < 35) {
      if (curr.hidden || curr.getAttribute?.("aria-hidden") === "true" || curr.classList?.contains("ng-hide")) {
        return false;
      }
      if (curr.classList?.contains("tab-pane") && isTabPaneHidden(curr)) {
        return false;
      }
      const currStyle = window.getComputedStyle(curr);
      if (currStyle.display === "none" || currStyle.visibility === "hidden" || parseFloat(currStyle.opacity) === 0) {
        return false;
      }
      curr = curr.parentElement;
      depth++;
    }

    return true;
  }

  function getElementDisabledReason(el) {
    if (!el || !el.isConnected) return "element disconnected";
    if (el.disabled || el.hasAttribute("disabled")) return "disabled attribute";
    if (el.getAttribute("aria-disabled") === "true") return 'aria-disabled="true"';
    const cls = (el.className || "").toString();
    if (/\b(disabled|btn-disabled|is-disabled|mat-button-disabled|mat-mdc-button-disabled|p-disabled)\b/i.test(cls)) {
      return "disabled CSS class";
    }
    const disabledFieldset = el.closest && el.closest("fieldset[disabled], [aria-disabled='true']");
    if (disabledFieldset && disabledFieldset !== document.body) {
      return "inside disabled container";
    }
    const style = window.getComputedStyle(el);
    if (style.pointerEvents === "none") return "pointer-events: none";
    return "";
  }

  function isEnabled(el) {
    return getElementDisabledReason(el) === "";
  }

  function triggerRealisticClick(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    } catch (_) {
      try {
        el.scrollIntoView({ block: "center" });
      } catch (_) {}
    }
    try {
      if (typeof el.focus === "function") el.focus({ preventScroll: true });
    } catch (_) {}
    try {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    } catch (_) {}
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    try {
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
    } catch (_) {}
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    el.click();
  }

  function hasVisiblePortalDialog() {
    const dialogs = document.querySelectorAll(
      ".modal.show, .modal.in, .modal[style*='display: block'], .modal[style*='display:block'], [uib-modal-window], [role='dialog'], [role='alertdialog'], .swal2-popup, .swal-modal, .sweet-alert, .mat-dialog-container, mat-dialog-container, .mdc-dialog--open, ngb-modal-window, .p-dialog, .ui-dialog, .bootbox"
    );
    for (const dlg of dialogs) {
      if (isVisible(dlg) && !isInsideExtensionDock(dlg)) return true;
    }
    return false;
  }

  const OVERLAY_SPINNER_SELECTOR =
    ".ngx-spinner-overlay, .loading-overlay, .block-ui-wrapper.active, .p-blockui, .page-loader, .global-loader";
  const INLINE_SPINNER_SELECTOR =
    ".spinner-border, .fa-spinner, .loader, .p-progress-spinner";

  function hasBlockingOverlaySpinner() {
    for (const node of document.querySelectorAll(OVERLAY_SPINNER_SELECTOR)) {
      if (isVisible(node) && !isInsideExtensionDock(node)) return true;
    }
    // Check CDK backdrop existence first so hasVisiblePortalDialog() is never called unnecessarily
    const cdkBackdrops = document.querySelectorAll(".cdk-overlay-backdrop.cdk-overlay-dark-backdrop");
    if (cdkBackdrops.length > 0 && !hasVisiblePortalDialog()) {
      for (const node of cdkBackdrops) {
        if (!isVisible(node) || isInsideExtensionDock(node)) continue;
        const paneHasSpinner = Boolean(
          document.querySelector(".cdk-overlay-pane .mat-spinner, .cdk-overlay-pane .mat-progress-spinner, .cdk-overlay-pane .spinner-border, .cdk-overlay-pane .loader")
        );
        if (paneHasSpinner) return true;
      }
    }
    for (const busy of document.querySelectorAll("[aria-busy='true']")) {
      if (!isVisible(busy) || isInsideExtensionDock(busy)) continue;
      if (busy.closest && busy.closest("header, .navbar, .topbar, .sidebar, .sidenav, aside")) continue;
      return true;
    }
    return false;
  }

  function hasActiveSpinner() {
    if (hasBlockingOverlaySpinner()) return true;
    for (const node of document.querySelectorAll(INLINE_SPINNER_SELECTOR)) {
      if (!isVisible(node) || isInsideExtensionDock(node)) continue;
      // Ignore decorative/chrome icons and numeric inputs
      if (node.tagName === "INPUT" || node.tagName === "SELECT") continue;
      if (node.closest && node.closest("header, .navbar, .topbar, .sidebar, .side-nav, .sidenav, aside, nav.navbar")) {
        continue;
      }
      return true;
    }
    return false;
  }

  async function waitForLoadingClear(timeoutMs = 15000) {
    checkAborted();
    if (!hasActiveSpinner()) return;
    await waitForCondition(() => (!hasActiveSpinner() ? true : null), timeoutMs, "loading spinner clear").catch(() => null);
  }

  function waitForCondition(predicateFn, timeoutMs = 15000, description = "DOM element") {
    return new Promise((resolve, reject) => {
      try {
        checkAborted();
        const immediate = predicateFn();
        if (immediate) return resolve(immediate);
      } catch (err) {
        return reject(err);
      }

      let settled = false;
      let observer = null;
      let pollId = null;
      let timeoutId = null;
      let mutationThrottleId = null;
      const signal = abortController?.signal || null;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const err = new Error("ABORTED");
        err.isAbort = true;
        reject(err);
      };

      const cleanup = () => {
        if (observer) {
          try {
            observer.disconnect();
          } catch (_) {}
          observer = null;
        }
        if (pollId) clearInterval(pollId);
        if (timeoutId) clearTimeout(timeoutId);
        if (mutationThrottleId) clearTimeout(mutationThrottleId);
        if (signal) {
          try {
            signal.removeEventListener("abort", onAbort);
          } catch (_) {}
        }
      };

      const check = () => {
        if (settled) return;
        try {
          checkAborted();
          const result = predicateFn();
          if (result) {
            settled = true;
            cleanup();
            resolve(result);
          }
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
        }
      };

      // Coalesce rapid Angular DOM mutation bursts (~8ms) for near-instant condition detection without CPU churn
      const scheduleCheck = () => {
        if (settled || mutationThrottleId) return;
        mutationThrottleId = setTimeout(() => {
          mutationThrottleId = null;
          check();
        }, 8);
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        observer = new MutationObserver(scheduleCheck);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style", "disabled", "aria-disabled", "aria-selected", "aria-expanded", "aria-busy", "hidden"]
        });
      } catch (_) {}

      pollId = setInterval(check, observer ? 100 : 20);
      timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            Object.assign(new Error(`Timed out waiting for ${description} after ${Math.round(timeoutMs / 1000)}s.`), {
              code: "ELEMENT_TIMEOUT"
            })
          );
        }
      }, timeoutMs);
    });
  }

  function isInsideHeaderOrSidebarForm(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest(
        "header, nav.navbar, header nav, aside nav, .sidebar nav, .sidenav nav, nav[role='navigation'], nav.main-nav, nav.top-nav, .navbar, .topbar, .sidebar, .side-nav, .sidenav, aside, #nand-ekavach-operator-dock"
      )
    );
  }

  function containerHasSectionAnchors(container, sectionKey) {
    if (!container || !sectionKey) return false;
    const cfg = SECTION_CONFIGS[sectionKey];
    if (!cfg) return false;
    if (cfg.anchorInputLabels?.length) {
      for (const patterns of cfg.anchorInputLabels) {
        if (findTextInputByLabel(patterns, container)) return true;
      }
    }
    if (cfg.anchorRadioLabels?.length) {
      for (const patterns of cfg.anchorRadioLabels) {
        if (findRadioGroupByLabel(patterns, container)) return true;
      }
    }
    return false;
  }

  function getActiveFormRoot(sectionKey = null) {
    const candidateSet = new Set();

    // 1. Collect all visible tab panels (including AngularJS uib-tab / ng-show panes without .active/.show)
    const paneSelectors = [
      ".tab-pane.active.show",
      ".tab-pane.active",
      ".tab-pane.show",
      ".tab-pane:not(.ng-hide)",
      ".mat-tab-body-active",
      ".p-tabview-panel:not([hidden])",
      "[role='tabpanel']:not([hidden])"
    ];
    for (const sel of paneSelectors) {
      try {
        for (const pane of document.querySelectorAll(sel)) {
          if (isVisible(pane) && !isInsideExtensionDock(pane) && !isInsideHeaderOrSidebarForm(pane)) {
            candidateSet.add(pane);
          }
        }
      } catch (_) {}
    }

    // 2. Include section-specific containers if sectionKey is known
    if (sectionKey && SECTION_CONFIGS[sectionKey]?.containerSelectors?.length) {
      for (const sel of SECTION_CONFIGS[sectionKey].containerSelectors) {
        try {
          for (const node of document.querySelectorAll(sel)) {
            if (isVisible(node) && !isInsideExtensionDock(node) && !isInsideHeaderOrSidebarForm(node)) {
              candidateSet.add(node);
            }
          }
        } catch (_) {}
      }
    }

    // Score candidate panes/containers so Patient Summary cards never beat the real active screening form pane!
    if (candidateSet.size > 0) {
      let bestPane = null;
      let bestScore = -1;
      for (const pane of candidateSet) {
        let score = 0;
        if (sectionKey && containerHasSectionAnchors(pane, sectionKey)) {
          score += 1200;
        }
        const visibleControls = Array.from(pane.querySelectorAll("input, select, textarea")).filter(
          (c) => c.type !== "hidden" && isVisible(c)
        ).length;
        const hasVisibleForm = Boolean(
          pane.tagName === "FORM" || Array.from(pane.querySelectorAll("form")).some((f) => isVisible(f))
        );
        if (hasVisibleForm) score += 250;
        score += Math.min(visibleControls, 40) * 20;
        if (pane.classList?.contains("active") || pane.classList?.contains("show")) score += 80;
        if (visibleControls === 0 && !hasVisibleForm && pane.querySelectorAll("button, .btn, [ng-click]").length === 0) {
          score -= 300;
        }
        if (score > bestScore) {
          bestScore = score;
          bestPane = pane;
        }
      }
      if (bestPane && bestScore > 0) {
        return bestPane;
      }
    }

    // 3. Pick the primary visible screening <form> (preferring one holding sectionKey's anchors, else richest form)
    const forms = Array.from(document.querySelectorAll("form")).filter(
      (f) => isVisible(f) && !isInsideExtensionDock(f) && !isInsideHeaderOrSidebarForm(f)
    );
    if (forms.length === 1) {
      return forms[0];
    }
    if (forms.length > 1) {
      let bestForm = forms[0];
      let bestWeight = -1;
      for (const f of forms) {
        let weight = 0;
        if (sectionKey && containerHasSectionAnchors(f, sectionKey)) weight += 5000;
        const inputsCount = f.querySelectorAll("input, select, textarea").length;
        const rect = f.getBoundingClientRect();
        weight += inputsCount * 100 + Math.min(rect.height, 2000);
        if (weight > bestWeight) {
          bestWeight = weight;
          bestForm = f;
        }
      }
      return bestForm;
    }

    // 4. Main content workspace fallback
    const mainArea = document.querySelector("main, .main-content, .content-wrapper, .page-content");
    if (mainArea && isVisible(mainArea) && !isInsideExtensionDock(mainArea)) {
      return mainArea;
    }
    return document;
  }

  function normalizeSkipFieldName(raw) {
    return normalizeText(raw)
      .toLowerCase()
      .replace(/[*?:()[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function shouldSkipFieldOnce(sectionKeyOrLabel, fieldCandidates = []) {
    if (!activeSkipOnceAction || activeSkipOnceAction.consumed) return false;
    const currentPid = isScreeningPage() ? extractPatientIdFromUrl() : "";
    if (
      activeSkipOnceAction.patientId &&
      currentPid &&
      String(activeSkipOnceAction.patientId).trim().toUpperCase() !== String(currentPid).trim().toUpperCase()
    ) {
      return false;
    }
    const targetSec = String(activeSkipOnceAction.sectionKey || "").trim().toLowerCase();
    const curSecRaw = String(sectionKeyOrLabel || detectActiveScreeningSection() || "").trim();
    const curSecKey = String(mapTextToSectionKey(curSecRaw) || curSecRaw).trim().toLowerCase();
    if (targetSec && curSecKey && curSecKey !== "unknown" && targetSec !== curSecKey) {
      return false;
    }
    const targetField = activeSkipOnceAction.fieldNorm || normalizeSkipFieldName(activeSkipOnceAction.field);
    if (!targetField) return false;
    const candidates = (Array.isArray(fieldCandidates) ? fieldCandidates : [fieldCandidates])
      .map((c) => normalizeSkipFieldName(c))
      .filter(Boolean);
    const matched = candidates.some(
      (c) =>
        c === targetField ||
        (c.length >= 4 && targetField.length >= 4 && (c.includes(targetField) || targetField.includes(c)))
    );
    if (!matched) return false;
    activeSkipOnceAction.consumed = true;
    return true;
  }

  async function setAngularInputValue(inputEl, rawValue, options = {}) {
    if (activeSkipOnceAction && !activeSkipOnceAction.consumed) {
      const urlPid = isScreeningPage() ? extractPatientIdFromUrl() : "";
      const liveCp = urlPid ? activeCheckpointByPatient.get(urlPid) : null;
      const skipCandidates = [
        options.fieldLabel,
        liveCp?.field,
        inputEl?.getAttribute?.("aria-label"),
        inputEl?.getAttribute?.("placeholder"),
        inputEl?.name
      ];
      if (shouldSkipFieldOnce(options.section || liveCp?.sectionKey, skipCandidates)) {
        await logEvent(
          options.section || activeSkipOnceAction.sectionLabel || "Screening",
          `Operator SKIP applied: skipped only "${activeSkipOnceAction.field}" and continuing with the next valid action in the same section.`,
          "warn",
          urlPid || null
        );
        return true;
      }
    }
    const valStr = String(rawValue);
    const maxAttempts = Math.max(1, Math.min(5, Number(options.maxAttempts) || 5));
    const retryDelays = [100, 220, 400, 650];
    let lastVerified = "";

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      checkAborted();
      if (attempt > 1) {
        await updateStatus({ connectionMessage: `Retry Attempt ${attempt} of ${maxAttempts}...` });
        await waitForLoadingClear(8000);
        await sleep(retryDelays[Math.min(attempt - 2, retryDelays.length - 1)]);
      }

      const targetEl = typeof options.refindEl === "function" ? options.refindEl() || inputEl : inputEl;
      if (!targetEl || !targetEl.isConnected) {
        if (attempt < maxAttempts) continue;
        throw Object.assign(new Error(`Input field disappeared before value "${valStr}" could be verified.`), {
          code: "MISSING_FIELD",
          pauseDetails: options.fieldLabel
            ? {
                section: options.section || SECTION_DISPLAY_NAMES[detectActiveScreeningSection()] || "Screening",
                field: options.fieldLabel,
                requiredValue: valStr,
                reason: `Field became unavailable after ${maxAttempts} attempts.`
              }
            : null
        });
      }

      try {
        const rect = targetEl.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > (window.innerHeight || 900)) {
          targetEl.scrollIntoView({ behavior: "auto", block: "nearest" });
        }
      } catch (_) {}
      targetEl.focus();

      const proto =
        targetEl.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(targetEl, valStr);
      else targetEl.value = valStr;

      targetEl.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
      targetEl.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
      targetEl.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Tab" }));
      targetEl.dispatchEvent(new Event("blur", { bubbles: true }));

      await sleep(attempt === 1 ? 10 : 60);
      if (hasActiveSpinner()) {
        await waitForLoadingClear(8000);
      }
      const verified = String(targetEl.value || "").trim();
      lastVerified = verified;
      if (verified === valStr.trim()) {
        if (attempt > 1) {
          await updateStatus({ connectionMessage: "Automation Running..." });
        }
        return true;
      }
    }

    throw Object.assign(
      new Error(`Entered value "${valStr}" did not persist in input field after ${maxAttempts} attempts (read back "${lastVerified}").`),
      {
        code: "VALUE_VERIFY_FAILED",
        pauseDetails: options.fieldLabel
          ? {
              section: options.section || SECTION_DISPLAY_NAMES[detectActiveScreeningSection()] || "Screening",
              field: options.fieldLabel,
              requiredValue: valStr,
              reason: `Entered value could not be verified after ${maxAttempts} attempts.`
            }
          : null
      }
    );
  }

  function findClickableByText(textPatterns, root = document) {
    const patterns = Array.isArray(textPatterns) ? textPatterns : [textPatterns];
    const candidates = root.querySelectorAll(
      "button, a, [role='button'], [role='menuitem'], input[type='button'], input[type='submit'], li.dropdown-item, .dropdown-item, .popover button, .popover a, .popover li, .dropdown-menu li, .dropdown-menu a, .dropdown-menu button"
    );
    for (const pat of patterns) {
      const target = normalizeText(pat).toLowerCase();
      let exactEl = null;
      let partialEl = null;
      for (const el of candidates) {
        if (!isVisible(el) || isInsideExtensionDock(el)) continue;
        const txt = normalizeText(el.innerText || el.value || el.getAttribute("aria-label")).toLowerCase();
        if (txt === target) {
          exactEl = el;
          break;
        }
        if (!partialEl && txt.includes(target)) {
          partialEl = el;
        }
      }
      if (exactEl || partialEl) return exactEl || partialEl;
    }
    return null;
  }

  const DROPDOWN_CONTROL_SELECTOR =
    "select, ng-select, .ng-select, .select2-container, .select2-selection, .chosen-container, .chosen-single, .ui-select-container, .ui-select-toggle, mat-select, .mat-select, .mat-mdc-select, p-dropdown, .p-dropdown, .bootstrap-select, [role='combobox'], [aria-haspopup='listbox'], .dropdown-toggle, button.form-control";

  function isInsidePortalModal(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest(
        ".modal, [uib-modal-window], [role='dialog'], [role='alertdialog'], .swal2-popup, .swal-modal, .sweet-alert, .mat-dialog-container, mat-dialog-container, .mdc-dialog, ngb-modal-window, .p-dialog, .ui-dialog, .bootbox"
      )
    );
  }

  function resolveFieldContainerForControl(lbl, requireControlType) {
    const tightContainer =
      lbl.closest(".form-group, .mb-3, .field-wrapper, tr, .row, fieldset") ||
      lbl.closest("[class*='col-'], .col") ||
      lbl.parentElement;

    if (requireControlType !== "dropdown") {
      return (
        lbl.closest(".form-group, .mb-3, .field-wrapper, tr, .row, .col-md-6, .col-md-4, .col-sm-6, fieldset") ||
        lbl.parentElement
      );
    }

    // For dropdowns, check the tightest label-owned container first so multi-column rows
    // (e.g., Health Infrastructure Type in col-md-3 + Health Infrastructure in col-md-3)
    // never leak up to `.row` and grab the wrong sibling <select>.
    const candidates = [];
    if (lbl.parentElement) candidates.push(lbl.parentElement);
    // Horizontal form layout: <label class="col-md-4">...</label><div class="col-md-8"><select>...</select></div>
    if (lbl.nextElementSibling) {
      if (
        lbl.nextElementSibling.matches?.(DROPDOWN_CONTROL_SELECTOR) ||
        lbl.nextElementSibling.querySelector?.(DROPDOWN_CONTROL_SELECTOR)
      ) {
        candidates.push(lbl.nextElementSibling);
      }
    }
    const colBox = lbl.closest("[class*='col-'], .col, td");
    if (colBox && !candidates.includes(colBox)) candidates.push(colBox);
    if (tightContainer && !candidates.includes(tightContainer)) candidates.push(tightContainer);
    const outerRow = tightContainer?.closest?.(".form-group, .row, tr, fieldset");
    if (outerRow && !candidates.includes(outerRow)) candidates.push(outerRow);

    for (const c of candidates) {
      if (c && (c.matches?.(DROPDOWN_CONTROL_SELECTOR) || c.querySelector?.(DROPDOWN_CONTROL_SELECTOR))) {
        return c;
      }
    }
    return tightContainer;
  }

  function isExcludedInfraTypeLabel(labelTextLower, patternLower) {
    // Prevent "Health Infrastructure" / "Health Facility" / "Facility" from binding to
    // "Health Infrastructure Type" / "Facility Type" / "Type of Health Infrastructure"
    if (/\b(type|category|level)\b/.test(patternLower)) return false;
    if (/\b(health\s*infra|facility)\b/.test(patternLower)) {
      if (/\b(type|category|level)\b/.test(labelTextLower)) return true;
    }
    return false;
  }

  function findFieldContainerByLabel(labelPatterns, root = null, { requireControlType = null } = {}) {
    const searchRoot = root || getActiveFormRoot();
    const patterns = (Array.isArray(labelPatterns) ? labelPatterns : [labelPatterns]).map((p) =>
      normalizeText(p).toLowerCase()
    );

    const labels = searchRoot.querySelectorAll(
      "label, .control-label, .form-label, th, td, span, p, div.col-form-label, legend"
    );
    let bestMatch = null;

    for (const pat of patterns) {
      for (const lbl of labels) {
        if (!isVisible(lbl) || isInsideNavChrome(lbl) || isInsidePortalModal(lbl)) continue;
        // Skip option text inside dropdown menus/selects so option labels don't masquerade as field labels
        if (lbl.closest && lbl.closest("select, option, .ng-dropdown-panel, .select2-results, .chosen-drop, .ui-select-choices, .dropdown-menu, .mat-select-panel, .mat-mdc-select-panel, .p-dropdown-panel")) {
          continue;
        }
        const txt = normalizeText(lbl.textContent).toLowerCase();
        if (!txt || txt.length > 160) continue;
        const cleanedTxt = txt.replace(/\s*\*\s*$/g, "").replace(/\s*:\s*$/g, "").trim();
        if (isExcludedInfraTypeLabel(cleanedTxt, pat)) continue;
        if (cleanedTxt === pat || txt === pat || cleanedTxt.includes(pat) || txt.includes(pat)) {
          const container = resolveFieldContainerForControl(lbl, requireControlType);
          const forId = lbl.getAttribute("for");
          let direct = null;
          if (forId) {
            const escapedForId = forId.replace(/["\\]/g, "\\$&");
            try {
              direct =
                (container && container.querySelector(`[id="${escapedForId}"]`)) ||
                (searchRoot && searchRoot !== document ? searchRoot.querySelector(`[id="${escapedForId}"]`) : null) ||
                document.getElementById(forId);
            } catch (_) {
              direct = document.getElementById(forId);
            }
            // Never resolve a label's `for` attribute to a hidden duplicate ID in a DIFFERENT tab/form!
            if (direct && searchRoot && searchRoot !== document && !searchRoot.contains(direct)) {
              direct = null;
            }
          }

          if (requireControlType === "radio") {
            const hasRadio =
              (container && container.querySelector("input[type='radio']")) ||
              (container?.parentElement && container.parentElement.querySelector("input[type='radio']"));
            if (!hasRadio) continue;
          } else if (requireControlType === "input") {
            const hasInput =
              (direct && (direct.tagName === "INPUT" || direct.tagName === "TEXTAREA")) ||
              (container &&
                container.querySelector(
                  "input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='submit']):not([type='button']), textarea"
                ));
            if (!hasInput) continue;
          } else if (requireControlType === "dropdown") {
            const hasDirectSelect = Boolean(direct && (direct.tagName === "SELECT" || direct.matches?.(DROPDOWN_CONTROL_SELECTOR)));
            const hasContainerDropdown = Boolean(
              container && (container.matches?.(DROPDOWN_CONTROL_SELECTOR) || container.querySelector?.(DROPDOWN_CONTROL_SELECTOR))
            );
            const hasSiblingDropdown = Boolean(
              lbl.nextElementSibling &&
                (lbl.nextElementSibling.matches?.(DROPDOWN_CONTROL_SELECTOR) ||
                  lbl.nextElementSibling.querySelector?.(DROPDOWN_CONTROL_SELECTOR))
            );
            if (!hasDirectSelect && !hasContainerDropdown && !hasSiblingDropdown) continue;
          }

          const exactBonus = cleanedTxt === pat ? 0 : 1000;
          const score = exactBonus + cleanedTxt.length;
          if (!bestMatch || score < bestMatch.score) {
            bestMatch = { labelEl: lbl, len: cleanedTxt.length, score, container, direct };
          }
        }
      }
      if (bestMatch) break;
    }

    if (!bestMatch) return null;

    const lbl = bestMatch.labelEl;
    const direct = bestMatch.direct;
    if (direct) {
      if (isVisible(direct) || (requireControlType === "dropdown" && direct.tagName === "SELECT")) {
        return { labelEl: lbl, control: direct, container: bestMatch.container };
      }
    }

    return { labelEl: lbl, control: null, container: bestMatch.container };
  }

  function isConflictingDiabetesGlucoseInput(inp, patterns) {
    const searchingRandom = patterns.some((p) => p.includes("random") || p === "rbs" || p.startsWith("rbs "));
    if (!searchingRandom) return false;
    const meta = `${inp.placeholder || ""} ${inp.getAttribute("aria-label") || ""} ${inp.name || ""} ${inp.id || ""}`.toLowerCase();
    if (/\b(fasting|fbs|post[\s_-]?prandial|ppbs|pp2bs|hba1c|hb1ac)\b/i.test(meta) && !/\b(random|rbs)\b/i.test(meta)) {
      return true;
    }
    return false;
  }

  function findTextInputByLabel(labelPatterns, root = null) {
    const searchRoot = root || getActiveFormRoot();
    const patterns = (Array.isArray(labelPatterns) ? labelPatterns : [labelPatterns]).map((p) =>
      normalizeText(p).toLowerCase()
    );
    const found = findFieldContainerByLabel(labelPatterns, searchRoot, { requireControlType: "input" });
    if (
      found?.control &&
      (found.control.tagName === "INPUT" || found.control.tagName === "TEXTAREA") &&
      !isConflictingDiabetesGlucoseInput(found.control, patterns)
    ) {
      return found.control;
    }
    if (found?.labelEl) {
      const nextSib = found.labelEl.nextElementSibling;
      if (nextSib) {
        const directSib =
          nextSib.matches?.("input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='submit']):not([type='button']), textarea")
            ? nextSib
            : nextSib.querySelector?.("input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='submit']):not([type='button']), textarea");
        if (directSib && isVisible(directSib) && !isInsideExtensionDock(directSib) && !isConflictingDiabetesGlucoseInput(directSib, patterns)) {
          return directSib;
        }
      }
    }
    if (found?.container) {
      const inputs = found.container.querySelectorAll(
        "input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='submit']):not([type='button']), textarea"
      );
      for (const inp of inputs) {
        if (isVisible(inp) && !isInsideExtensionDock(inp) && !isConflictingDiabetesGlucoseInput(inp, patterns)) {
          return inp;
        }
      }
    }
    const allInputs = searchRoot.querySelectorAll(
      "input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='submit']):not([type='button'])"
    );
    for (const inp of allInputs) {
      if (!isVisible(inp) || isInsideExtensionDock(inp)) continue;
      if (isConflictingDiabetesGlucoseInput(inp, patterns)) continue;
      const meta = `${inp.placeholder || ""} ${inp.getAttribute("aria-label") || ""} ${inp.name || ""} ${inp.id || ""}`.toLowerCase();
      if (patterns.some((p) => meta.includes(p))) return inp;
    }
    return null;
  }

  function findRadioGroupByLabel(labelPatterns, root = null) {
    const searchRoot = root || getActiveFormRoot();
    const found = findFieldContainerByLabel(labelPatterns, searchRoot, { requireControlType: "radio" });
    if (!found?.container) return null;

    let scope = found.container;
    let radios = Array.from(scope.querySelectorAll("input[type='radio']")).filter(
      (r) => !isInsideExtensionDock(r) && (isVisible(r) || isVisible(r.parentElement))
    );
    if (radios.length === 0 && scope.parentElement) {
      scope = scope.parentElement;
      radios = Array.from(scope.querySelectorAll("input[type='radio']")).filter(
        (r) => !isInsideExtensionDock(r) && (isVisible(r) || isVisible(r.parentElement))
      );
    }
    if (radios.length === 0) return null;

    // If container holds multiple distinct radio groups (different `name` attributes), pick the closest group to labelEl
    const groupedByName = new Map();
    for (const r of radios) {
      const k = r.name || "__unnamed__";
      if (!groupedByName.has(k)) groupedByName.set(k, []);
      groupedByName.get(k).push(r);
    }
    if (groupedByName.size > 1) {
      const lblRect = found.labelEl.getBoundingClientRect();
      let bestName = null;
      let bestDist = Infinity;
      for (const [name, list] of groupedByName.entries()) {
        const rRect = (list[0].parentElement || list[0]).getBoundingClientRect();
        const dist = Math.abs(rRect.top - lblRect.top) * 2 + Math.abs(rRect.left - lblRect.left);
        if (dist < bestDist) {
          bestDist = dist;
          bestName = name;
        }
      }
      radios = groupedByName.get(bestName) || radios;
    }

    const options = radios.map((radio) => {
      let labelText = "";
      if (radio.id) {
        const assoc = document.querySelector(`label[for="${CSS.escape(radio.id)}"]`);
        if (assoc) labelText = normalizeText(assoc.textContent);
      }
      if (!labelText) {
        const parentLbl = radio.closest("label");
        if (parentLbl) labelText = normalizeText(parentLbl.textContent);
      }
      if (!labelText && radio.nextSibling) {
        labelText = normalizeText(radio.nextSibling.textContent);
      }
      if (!labelText) labelText = normalizeText(radio.value);
      return { radio, labelText };
    });

    const checked = options.find((o) => o.radio.checked);
    return {
      container: scope,
      options,
      currentValue: checked ? checked.labelText : null
    };
  }

  async function setRadioAnswer(radioGroup, desiredAnswer, options = {}) {
    if (activeSkipOnceAction && !activeSkipOnceAction.consumed) {
      const urlPid = isScreeningPage() ? extractPatientIdFromUrl() : "";
      const liveCp = urlPid ? activeCheckpointByPatient.get(urlPid) : null;
      const skipCandidates = [options.fieldLabel, liveCp?.field, radioGroup?.labelText];
      if (shouldSkipFieldOnce(options.section || liveCp?.sectionKey, skipCandidates)) {
        await logEvent(
          options.section || activeSkipOnceAction.sectionLabel || "Screening",
          `Operator SKIP applied: skipped only "${activeSkipOnceAction.field}" and continuing with the next valid action in the same section.`,
          "warn",
          urlPid || null
        );
        return true;
      }
    }
    const target = normalizeText(desiredAnswer).toLowerCase();
    const maxAttempts = Math.max(1, Math.min(5, Number(options.maxAttempts) || 5));
    const retryDelays = [90, 200, 380, 600];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      checkAborted();
      if (attempt > 1) {
        await updateStatus({ connectionMessage: `Retry Attempt ${attempt} of ${maxAttempts}...` });
        await waitForLoadingClear(8000);
        await sleep(retryDelays[Math.min(attempt - 2, retryDelays.length - 1)]);
      }

      const activeGroup = typeof options.refindGroup === "function" ? options.refindGroup() || radioGroup : radioGroup;
      const match = (activeGroup?.options || []).find((o) => {
        const lbl = normalizeText(o.labelText).toLowerCase();
        const val = normalizeText(o.radio.value).toLowerCase();
        return (
          lbl === target ||
          val === target ||
          (target === "no" && (val === "false" || val === "0" || val === "n")) ||
          (target === "yes" && (val === "true" || val === "1" || val === "y"))
        );
      });
      if (!match) {
        if (attempt < maxAttempts) continue;
        throw Object.assign(new Error(`Radio option "${desiredAnswer}" not found in group.`), {
          code: "RADIO_OPTION_MISSING"
        });
      }

      if (match.radio.checked) {
        return true;
      }

      triggerRealisticClick(match.radio);
      if (!match.radio.checked) {
        match.radio.checked = true;
      }
      match.radio.dispatchEvent(new Event("input", { bubbles: true }));
      match.radio.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(attempt === 1 ? 10 : 50);
      if (hasActiveSpinner()) {
        await waitForLoadingClear(8000);
      }
      if (match.radio.checked) {
        if (attempt > 1) {
          await updateStatus({ connectionMessage: "Automation Running..." });
        }
        return true;
      }
    }

    throw Object.assign(
      new Error(`Radio option "${desiredAnswer}" failed verification after ${maxAttempts} attempts.`),
      {
        code: "VALUE_VERIFY_FAILED",
        pauseDetails: options.fieldLabel
          ? {
              section: options.section || SECTION_DISPLAY_NAMES[detectActiveScreeningSection()] || "Screening",
              field: options.fieldLabel,
              requiredValue: desiredAnswer,
              reason: `Selection could not be verified after ${maxAttempts} attempts.`
            }
          : null
      }
    );
  }

  /* --------------------------------------------------------------------------
   * Separate Handling for Native <select> vs Custom Searchable Dropdowns
   * - Always preserves existing valid non-placeholder values
   * - Up to 5 verified retry attempts with progressive 1–3s delays
   * - Multi-stage post-close & post-rerender persistence verification
   * -------------------------------------------------------------------------- */
  function cleanDropdownValueText(rawText) {
    return normalizeText(
      String(rawText || "")
        .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, " ")
        .replace(/[\u00D7\u2715\u2716\u25BC\u25BE\u25B2\u25B4]/g, " ")
        .replace(/^\s*x\s+(?=[A-Za-z])/i, "")
    );
  }

  function normalizeComparableOptionText(text) {
    return cleanDropdownValueText(text)
      .toLowerCase()
      .replace(/\bdyspnea\b/g, "dyspnoea")
      .replace(/[.:;\s]+$/g, "")
      .trim();
  }

  function isPlaceholderSelection(text) {
    const norm = cleanDropdownValueText(text).toLowerCase();
    if (!norm) return true;
    return (
      /^(select|--\s*select|choose|please\s+select|none|-+)$/i.test(norm) ||
      /^(select|choose|please\s+select)\s+/i.test(norm) ||
      /^--/.test(norm)
    );
  }

  function isDropdownValueMatch(actualText, desiredText, exactOnly = false) {
    const actualNorm = normalizeComparableOptionText(actualText);
    const targetNorm = normalizeComparableOptionText(desiredText);
    if (!actualNorm || !targetNorm || isPlaceholderSelection(actualNorm)) return false;
    if (actualNorm === targetNorm) return true;

    // Allow unambiguous numeric/grade prefix before the exact required phrase (e.g. "0 - Dyspnoea only with strenuous exercise" or "Grade 0: Dyspnoea only with strenuous exercise")
    const strippedActual = actualNorm.replace(/^(?:grade\s*)?\d+\s*[:.\-–—)]\s*/i, "").trim();
    const strippedTarget = targetNorm.replace(/^(?:grade\s*)?\d+\s*[:.\-–—)]\s*/i, "").trim();
    if (strippedActual && strippedActual === strippedTarget) return true;

    if (!exactOnly && (actualNorm.includes(targetNorm) || targetNorm.includes(actualNorm))) {
      return true;
    }
    return false;
  }

  function isVisuallyHiddenBackingSelect(selectEl) {
    if (!selectEl) return true;
    if (!isVisible(selectEl)) return true;
    const cls = String(selectEl.className || "").toLowerCase();
    if (
      cls.includes("select2-hidden-accessible") ||
      cls.includes("bs-select-hidden") ||
      cls.includes("sr-only") ||
      cls.includes("visually-hidden")
    ) {
      return true;
    }
    try {
      const rect = selectEl.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) return true;
      const st = window.getComputedStyle(selectEl);
      if (st.clip === "rect(0px, 0px, 0px, 0px)" || st.clipPath === "inset(50%)") return true;
    } catch (_) {}
    return false;
  }

  function readNativeSelectRawSelection(nativeSelect) {
    if (!nativeSelect) {
      return {
        rawText: "",
        rawValue: "",
        selectedIndex: -1,
        isUnsetAngularValue: true,
        isPlaceholder: true,
        hasNgInvalidRequired: false,
        ngInvalidClasses: [],
        optionsCount: 0
      };
    }
    const options = Array.from(nativeSelect.options || []);
    const selOpt =
      (nativeSelect.selectedIndex >= 0 ? options[nativeSelect.selectedIndex] : null) ||
      options.find((o) => o.selected) ||
      null;
    const rawText = selOpt ? cleanDropdownValueText(selOpt.textContent) : "";
    const rawValue = String(nativeSelect.value || "").trim();
    const isUnsetAngularValue =
      !rawValue ||
      rawValue === "?" ||
      rawValue.startsWith("? ") ||
      /^\?\s*undefined/i.test(rawValue) ||
      rawValue === "undefined" ||
      rawValue === "null";
    const isPlaceholder = !rawText || isPlaceholderSelection(rawText);
    const ngInvalidClasses = extractNgInvalidClasses(nativeSelect);
    const hasNgInvalidRequired = Boolean(
      nativeSelect.classList?.contains("ng-invalid-required") || nativeSelect.classList?.contains("ng-invalid")
    );
    const nonPlaceholderOptionsCount = options.filter((o) => {
      const txt = cleanDropdownValueText(o.textContent);
      return Boolean(txt && !isPlaceholderSelection(txt));
    }).length;
    return {
      rawText,
      rawValue,
      selectedIndex: typeof nativeSelect.selectedIndex === "number" ? nativeSelect.selectedIndex : -1,
      isUnsetAngularValue,
      isPlaceholder,
      hasNgInvalidRequired,
      ngInvalidClasses,
      optionsCount: nonPlaceholderOptionsCount
    };
  }

  function readNativeSelectSelectedText(nativeSelect) {
    if (!nativeSelect) return "";
    const raw = readNativeSelectRawSelection(nativeSelect);
    if (raw.isPlaceholder || raw.isUnsetAngularValue) return "";
    if (nativeSelect.classList?.contains("ng-invalid-required")) return "";
    return raw.rawText;
  }

  function detectDropdownWidgetType(nativeSelect, customTrigger) {
    if (customTrigger) {
      const cls = String(customTrigger.className || "").toLowerCase();
      const tag = String(customTrigger.tagName || "").toLowerCase();
      if (cls.includes("chosen-")) return "chosen";
      if (cls.includes("select2")) return "select2";
      if (tag === "ng-select" || cls.includes("ng-select")) return "ng-select";
      if (cls.includes("ui-select")) return "ui-select";
      if (tag === "mat-select" || cls.includes("mat-select") || cls.includes("mat-mdc-select")) return "mat-select";
      if (tag === "p-dropdown" || cls.includes("p-dropdown")) return "p-dropdown";
      if (cls.includes("bootstrap-select") || cls.includes("dropdown-toggle")) return "bootstrap-select";
      return "custom-combobox";
    }
    if (nativeSelect) return "native-select";
    return "unknown";
  }

  function readCustomTriggerSelectedText(customTrigger) {
    if (!customTrigger) return "";
    const chipSelectors = [
      ".ng-value-label",
      ".ng-value",
      ".select2-selection__rendered",
      ".chosen-single > span",
      ".chosen-single span",
      ".ui-select-match-text",
      ".ui-select-match .ui-select-toggle > span:not(.caret)",
      ".mat-select-value-text",
      ".mat-mdc-select-value-text",
      ".mat-mdc-select-min-line",
      ".p-dropdown-label",
      ".filter-option-inner-inner",
      ".filter-option",
      ".selected-item",
      ".dropdown-label"
    ];
    for (const sel of chipSelectors) {
      const chip = customTrigger.querySelector(sel);
      if (chip) {
        // Prefer full title attribute if visible text is truncated with ellipsis
        const rawDisplayed = cleanDropdownValueText(chip.textContent || chip.innerText);
        const rawTitle = cleanDropdownValueText(chip.getAttribute?.("title"));
        const txt = rawDisplayed && !rawDisplayed.endsWith("...") ? rawDisplayed : rawTitle || rawDisplayed;
        if (txt && !isPlaceholderSelection(txt)) return txt;
      }
    }

    // Readonly or combobox input displaying selected value when closed
    const triggerInput = customTrigger.matches?.("input")
      ? customTrigger
      : customTrigger.querySelector?.("input[readonly], input[role='combobox'], .ng-input input");
    if (triggerInput && !isCustomDropdownMenuOpen(customTrigger)) {
      const inpVal = cleanDropdownValueText(triggerInput.value);
      if (inpVal && !isPlaceholderSelection(inpVal)) return inpVal;
    }

    const titleAttr = cleanDropdownValueText(customTrigger.getAttribute?.("title"));
    if (titleAttr && !isPlaceholderSelection(titleAttr)) return titleAttr;

    // Fallback: direct text excluding open dropdown option lists
    const cloneOrText = customTrigger.innerText || customTrigger.textContent || "";
    const firstLine = cleanDropdownValueText(String(cloneOrText).split(/\r?\n/)[0] || "");
    if (firstLine && !isPlaceholderSelection(firstLine)) return firstLine;

    return "";
  }

  function hasDropdownNgInvalidRequired(nativeSelect, backingSelect, customTrigger, scope = null) {
    const targets = [nativeSelect, backingSelect, customTrigger].filter(Boolean);
    for (const el of targets) {
      if (el.classList?.contains("ng-invalid-required") || el.classList?.contains("ng-invalid")) {
        return true;
      }
      if (el.querySelector && el.querySelector(".ng-invalid-required")) {
        return true;
      }
    }
    if (scope && scope.querySelector) {
      const invalidModel = scope.querySelector("select.ng-invalid-required, ng-select.ng-invalid-required, .ui-select-container.ng-invalid-required, [ng-model].ng-invalid-required");
      if (invalidModel && (!targets.length || targets.some((t) => t === invalidModel || t.contains?.(invalidModel) || invalidModel.contains?.(t)))) {
        return true;
      }
    }
    return false;
  }

  const CUSTOM_DROPDOWN_TRIGGER_SELECTOR =
    "ng-select, .ng-select, .select2-container, .select2-selection, .chosen-container, .chosen-single, .ui-select-container, .ui-select-toggle, mat-select, .mat-select, .mat-mdc-select, p-dropdown, .p-dropdown, .bootstrap-select, [role='combobox'], [aria-haspopup='listbox'], .dropdown-toggle, button.form-control";

  function resolveLinkedCustomTriggerForSelect(nativeSelect, scope = null) {
    if (!nativeSelect) return null;
    // Chosen / Select2 / Bootstrap-select typically insert their wrapper right after the hidden <select>
    const nextSib = nativeSelect.nextElementSibling;
    if (nextSib && (nextSib.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) || nextSib.querySelector?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR))) {
      const candidate = nextSib.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR)
        ? nextSib
        : nextSib.querySelector(CUSTOM_DROPDOWN_TRIGGER_SELECTOR);
      if (candidate && isVisible(candidate)) return candidate;
    }
    const parent = nativeSelect.parentElement;
    if (parent) {
      if (parent.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) && isVisible(parent)) return parent;
      const inParent = parent.querySelector(CUSTOM_DROPDOWN_TRIGGER_SELECTOR);
      if (inParent && isVisible(inParent)) return inParent;
    }
    if (scope && scope.querySelector) {
      const inScope = scope.querySelector(CUSTOM_DROPDOWN_TRIGGER_SELECTOR);
      if (inScope && isVisible(inScope)) return inScope;
    }
    return null;
  }

  function resolveLinkedBackingSelectForTrigger(customTrigger, scope = null) {
    if (!customTrigger) return null;
    const inside = customTrigger.querySelector?.("select");
    if (inside) return inside;
    const prevSib = customTrigger.previousElementSibling;
    if (prevSib && prevSib.tagName === "SELECT") return prevSib;
    const parent = customTrigger.parentElement;
    if (parent) {
      const selectsInParent = Array.from(parent.querySelectorAll("select"));
      if (selectsInParent.length === 1) return selectsInParent[0];
    }
    if (scope && scope.querySelectorAll) {
      const selectsInScope = Array.from(scope.querySelectorAll("select"));
      if (selectsInScope.length === 1) return selectsInScope[0];
    }
    return null;
  }

  function readCurrentDropdownValue(labelPatterns, scopeRoot = null, { directElement = null, strictScope = false } = {}) {
    let found = null;
    let scope = null;
    let nativeSelect = null;
    let customTrigger = null;

    if (directElement && directElement.isConnected) {
      const container =
        directElement.closest?.(".form-group, .mb-3, .field-wrapper, [class*='col-'], .col, td, tr, fieldset") ||
        directElement.parentElement ||
        scopeRoot ||
        document;
      scope = container;
      const labelEl =
        container.querySelector?.("label, .control-label, .form-label, .col-form-label, legend") ||
        directElement;
      found = { labelEl, control: directElement, container };
      if (directElement.tagName === "SELECT") {
        nativeSelect = directElement;
        customTrigger = resolveLinkedCustomTriggerForSelect(nativeSelect, container);
      } else {
        customTrigger = directElement.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR)
          ? directElement
          : directElement.querySelector?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) || directElement;
        nativeSelect = resolveLinkedBackingSelectForTrigger(customTrigger, container);
      }
    } else {
      const hasExplicitScope = Boolean(scopeRoot && scopeRoot !== document);
      found =
        (hasExplicitScope ? findFieldContainerByLabel(labelPatterns, scopeRoot, { requireControlType: "dropdown" }) : null) ||
        (hasExplicitScope && strictScope ? null : findFieldContainerByLabel(labelPatterns, scopeRoot, { requireControlType: "dropdown" })) ||
        (hasExplicitScope && strictScope ? null : findFieldContainerByLabel(labelPatterns, scopeRoot));
      if (!found) {
        return {
          found: null,
          nativeSelect: null,
          backingSelect: null,
          customTrigger: null,
          currentValue: "",
          uiValue: "",
          backingValue: "",
          rawBackingText: "",
          rawBackingValue: "",
          widgetType: "unknown",
          hasNgInvalidRequired: false,
          ngInvalidClasses: []
        };
      }
      scope = found.container || found.labelEl.parentElement;

      nativeSelect =
        (found.control && found.control.tagName === "SELECT" ? found.control : null) ||
        (scope && scope.tagName === "SELECT" ? scope : null) ||
        scope?.querySelector?.("select") ||
        null;

      customTrigger =
        (found.control && found.control.tagName !== "SELECT" && found.control.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) ? found.control : null) ||
        (scope && scope.matches?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) ? scope : null) ||
        scope?.querySelector?.(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) ||
        null;

      // If nativeSelect was linked via `for` and replaced by an adjacent Select2/Chosen/Bootstrap widget outside `scope`
      if (!customTrigger && nativeSelect) {
        customTrigger = resolveLinkedCustomTriggerForSelect(nativeSelect, scope);
      }
      if (!nativeSelect && customTrigger) {
        nativeSelect = resolveLinkedBackingSelectForTrigger(customTrigger, scope);
      }
    }

    const nativeIsActuallyVisible = Boolean(nativeSelect && !isVisuallyHiddenBackingSelect(nativeSelect));
    const customIsVisible = Boolean(customTrigger && isVisible(customTrigger));
    const ngInvalidReq = hasDropdownNgInvalidRequired(
      nativeIsActuallyVisible ? nativeSelect : null,
      nativeSelect || null,
      customIsVisible ? customTrigger : null,
      scope
    );
    const rawBacking = readNativeSelectRawSelection(nativeSelect);
    const ngInvalidClasses = Array.from(
      new Set([
        ...rawBacking.ngInvalidClasses,
        ...(customIsVisible ? extractNgInvalidClasses(customTrigger) : [])
      ])
    );
    const widgetType = detectDropdownWidgetType(
      nativeIsActuallyVisible ? nativeSelect : null,
      customIsVisible ? customTrigger : null
    );

    // Prefer visible custom widget when Select2/Chosen/Bootstrap hides or 1px-clips the backing <select>
    if (customIsVisible && !nativeIsActuallyVisible) {
      const uiVal = readCustomTriggerSelectedText(customTrigger);
      const backingVal = nativeSelect ? readNativeSelectSelectedText(nativeSelect) : "";
      const currentValue =
        uiVal && !uiVal.endsWith("...") ? uiVal : backingVal || uiVal || "";
      return {
        found,
        nativeSelect: null,
        backingSelect: nativeSelect || null,
        customTrigger,
        currentValue,
        uiValue: uiVal,
        backingValue: backingVal,
        rawBackingText: rawBacking.rawText,
        rawBackingValue: rawBacking.rawValue,
        widgetType,
        hasNgInvalidRequired: ngInvalidReq,
        ngInvalidClasses
      };
    }

    if (nativeIsActuallyVisible) {
      const valTxt = readNativeSelectSelectedText(nativeSelect);
      return {
        found,
        nativeSelect,
        backingSelect: nativeSelect,
        customTrigger: customIsVisible ? customTrigger : null,
        currentValue: valTxt,
        uiValue: valTxt,
        backingValue: valTxt,
        rawBackingText: rawBacking.rawText,
        rawBackingValue: rawBacking.rawValue,
        widgetType,
        hasNgInvalidRequired: ngInvalidReq,
        ngInvalidClasses
      };
    }

    // Fallback: hidden native select with custom sibling wrapper not matched above
    if (nativeSelect) {
      const valTxt = readNativeSelectSelectedText(nativeSelect);
      return {
        found,
        nativeSelect: null,
        backingSelect: nativeSelect,
        customTrigger: null,
        currentValue: valTxt,
        uiValue: "",
        backingValue: valTxt,
        rawBackingText: rawBacking.rawText,
        rawBackingValue: rawBacking.rawValue,
        widgetType: "native-select-hidden",
        hasNgInvalidRequired: ngInvalidReq,
        ngInvalidClasses
      };
    }

    return {
      found,
      nativeSelect: null,
      backingSelect: null,
      customTrigger: null,
      currentValue: "",
      uiValue: "",
      backingValue: "",
      rawBackingText: "",
      rawBackingValue: "",
      widgetType,
      hasNgInvalidRequired: ngInvalidReq,
      ngInvalidClasses
    };
  }

  function isCustomDropdownMenuOpen(customTrigger) {
    if (!customTrigger) return false;
    if (
      customTrigger.classList?.contains("ng-select-opened") ||
      customTrigger.classList?.contains("open") ||
      customTrigger.classList?.contains("show") ||
      customTrigger.classList?.contains("select2-container--open") ||
      customTrigger.classList?.contains("chosen-with-drop") ||
      customTrigger.getAttribute?.("aria-expanded") === "true"
    ) {
      return true;
    }
    const openMenus = document.querySelectorAll(
      ".ng-dropdown-panel, .select2-container--open .select2-results, .chosen-with-drop .chosen-drop, .ui-select-choices, .ui-select-choices-content, .dropdown-menu.show, .open > .dropdown-menu, .dropdown-menu[style*='display: block'], .dropdown-menu[style*='display:block'], .mat-select-panel, .mat-mdc-select-panel, .cdk-overlay-pane [role='listbox'], .p-dropdown-panel"
    );
    for (const m of openMenus) {
      if (isVisible(m) && !isInsideExtensionDock(m)) return true;
    }
    return false;
  }

  function closeCustomDropdownMenuIfOpen(customTrigger) {
    if (!isCustomDropdownMenuOpen(customTrigger)) return;
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    } catch (_) {}
    try {
      const focusable =
        customTrigger.querySelector?.("input, button, a, [tabindex]") || customTrigger;
      focusable?.blur?.();
    } catch (_) {}
  }

  function setDropdownSearchText(searchInput, text) {
    if (!searchInput || !searchInput.isConnected) return;
    try {
      searchInput.focus();
    } catch (_) {}
    const proto = window.HTMLInputElement?.prototype;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
    if (setter) setter.call(searchInput, String(text));
    else searchInput.value = String(text);
    // Dispatch input/keyup WITHOUT blur so searchable dropdown stays open while options filter
    searchInput.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    searchInput.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "a" }));
  }

  function clickDropdownOptionElement(optionEl) {
    if (!optionEl || !optionEl.isConnected) return;
    try {
      optionEl.scrollIntoView({ behavior: "instant", block: "nearest" });
    } catch (_) {}
    const isChosenItem = Boolean(optionEl.classList?.contains("active-result") || optionEl.closest?.(".chosen-results"));
    const isSelect2Item = Boolean(optionEl.classList?.contains("select2-results__option") || optionEl.closest?.(".select2-results"));
    const clickTarget =
      isChosenItem || isSelect2Item
        ? optionEl
        : optionEl.querySelector?.("a, span.ng-option-label, .ui-select-choices-row-inner, .mdc-list-item__primary-text, span") || optionEl;
    const rect = (clickTarget.getBoundingClientRect ? clickTarget.getBoundingClientRect() : null) || {
      left: 0,
      top: 0,
      width: 10,
      height: 10
    };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const common = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };

    try {
      if (typeof PointerEvent === "function") {
        clickTarget.dispatchEvent(new PointerEvent("pointerdown", common));
      }
      clickTarget.dispatchEvent(new MouseEvent("mousedown", common));
      if (typeof PointerEvent === "function") {
        clickTarget.dispatchEvent(new PointerEvent("pointerup", { ...common, buttons: 0 }));
      }
      clickTarget.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
    } catch (_) {}

    // Chosen/Select2 often select & close immediately on mouseup; avoid redundant click if already closed/detached
    if (clickTarget.isConnected && isVisible(clickTarget)) {
      try {
        clickTarget.click();
      } catch (_) {
        try {
          if (optionEl.isConnected && isVisible(optionEl)) optionEl.click();
        } catch (__) {}
      }
    }
  }

  function findVisibleDropdownOptions(customTrigger = null) {
    const filterValidOption = (opt) =>
      Boolean(
        opt &&
          opt.isConnected &&
          isVisible(opt) &&
          !isInsideExtensionDock(opt) &&
          !isInsidePortalModal(opt) &&
          opt.getAttribute?.("aria-disabled") !== "true" &&
          !opt.classList?.contains("disabled") &&
          !opt.classList?.contains("disabled-result") &&
          !opt.classList?.contains("no-results")
      );

    // 1. Prefer open option list owned directly by `customTrigger` (Chosen, ui-select, Bootstrap-select, inline ng-select)
    if (customTrigger && customTrigger.isConnected) {
      const ownedLocal = Array.from(
        customTrigger.querySelectorAll(
          ".chosen-drop .chosen-results li.active-result, .chosen-drop .chosen-results li, .ui-select-choices .ui-select-choices-row, .ng-dropdown-panel .ng-option, .dropdown-menu.show .dropdown-item, .dropdown-menu.show li a, .open > .dropdown-menu li a, .open > .dropdown-menu li, [role='listbox'] [role='option']"
        )
      ).filter(filterValidOption);
      if (ownedLocal.length > 0) return ownedLocal;

      // Check aria-controls / aria-owns linked listbox panel
      const ariaCtrlId =
        customTrigger.getAttribute?.("aria-controls") ||
        customTrigger.getAttribute?.("aria-owns") ||
        customTrigger.querySelector?.("[aria-controls], [aria-owns]")?.getAttribute?.("aria-controls") ||
        customTrigger.querySelector?.("[aria-owns]")?.getAttribute?.("aria-owns") ||
        "";
      if (ariaCtrlId) {
        const panel = document.getElementById(ariaCtrlId);
        if (panel && isVisible(panel)) {
          const linkedOpts = Array.from(
            panel.querySelectorAll("[role='option'], .ng-option, .select2-results__option, .p-dropdown-item, li, a")
          ).filter(filterValidOption);
          if (linkedOpts.length > 0) return linkedOpts;
        }
      }
    }

    // 2. Fallback to genuinely open portal-level dropdown overlays (Select2, Angular Material CDK, ng-select appendTo="body", PrimeNG, open Chosen/Bootstrap)
    return Array.from(
      document.querySelectorAll(
        ".ng-dropdown-panel .ng-option, .select2-container--open .select2-results__option, .select2-dropdown .select2-results__option, .chosen-with-drop .chosen-drop .chosen-results li.active-result, .chosen-with-drop .chosen-drop .chosen-results li, .ui-select-choices .ui-select-choices-row, .dropdown-menu.show .dropdown-item, .dropdown-menu.show li a, .open > .dropdown-menu li a, .open > .dropdown-menu li, .dropdown-menu[style*='display: block'] .dropdown-item, .dropdown-menu[style*='display: block'] li a, .dropdown-menu[style*='display:block'] .dropdown-item, .dropdown-menu[style*='display:block'] li a, .mat-select-panel mat-option, .mat-mdc-select-panel mat-option, .cdk-overlay-pane [role='option'], .p-dropdown-panel .p-dropdown-item, [role='listbox'] [role='option']"
      )
    ).filter(filterValidOption);
  }

  function applyNativeSelectOptionInteraction(sel, opt) {
    if (!sel || !sel.isConnected || !opt) return false;
    const options = Array.from(sel.options || []);
    const optIndex = options.indexOf(opt);
    try {
      sel.focus();
    } catch (_) {}
    try {
      sel.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    } catch (_) {}

    opt.selected = true;
    if (optIndex >= 0) {
      sel.selectedIndex = optIndex;
    }
    // Only invoke native value setter when value differs, preventing index jump on duplicate values
    if (sel.value !== opt.value) {
      const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement?.prototype || {}, "value")?.set;
      if (selectSetter) {
        selectSetter.call(sel, opt.value);
      } else {
        sel.value = opt.value;
      }
    }
    sel.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
    sel.dispatchEvent(new Event("blur", { bubbles: true }));
    return true;
  }

  function findOptionInNativeSelect(sel, desiredText, exactOnly = false) {
    if (!sel || !sel.isConnected) return null;
    const options = Array.from(sel.options || []);
    const exactMatch = options.find((opt) => {
      if (opt.disabled) return false;
      const txt = cleanDropdownValueText(opt.textContent);
      return txt && !isPlaceholderSelection(txt) && isDropdownValueMatch(txt, desiredText, true);
    });
    if (exactMatch) return exactMatch;
    if (!exactOnly) {
      const partial = options.find((opt) => {
        if (opt.disabled) return false;
        const txt = cleanDropdownValueText(opt.textContent);
        return txt && !isPlaceholderSelection(txt) && isDropdownValueMatch(txt, desiredText, false);
      });
      if (partial) return partial;
    }
    return null;
  }

  async function verifyDropdownSelectionPersistence({
    labelPatterns,
    desiredText,
    exactOnly = false,
    customTrigger = null,
    stabilityWaitMs = 35,
    settleTimeoutMs = 1200,
    autoDismissInfoModal = false,
    sectionName = "",
    settings = null,
    patientId = null,
    scopeRoot = null,
    requireValidNgState = false,
    directElement = null,
    strictScope = false
  }) {
    const readLive = () => {
      const connectedDirect = directElement && directElement.isConnected ? directElement : null;
      return readCurrentDropdownValue(labelPatterns, scopeRoot, {
        directElement: connectedDirect,
        strictScope
      });
    };

    const isBackingSynced = (live) => {
      if (!live.backingSelect) return true;
      // When an underlying <select> exists (native or Chosen/Select2/Bootstrap-select backing element)
      // and requireValidNgState is active, ensure the backing <select> also holds a valid non-placeholder option!
      if (requireValidNgState) {
        if (live.hasNgInvalidRequired) return false;
        if (!live.backingValue || !isDropdownValueMatch(live.backingValue, desiredText, exactOnly)) {
          return false;
        }
      } else if (live.backingValue && !isDropdownValueMatch(live.backingValue, desiredText, exactOnly)) {
        return false;
      }
      return true;
    };

    // If selecting the option immediately popped up "Information for Patient" (e.g. COPD Dyspnoea),
    // automatically close that informational popup cleanly so it never blocks verification or mimics a failure!
    if (autoDismissInfoModal) {
      const immediateInfo = detectInformationForPatientModal(settings?.selectors?.infoPatientTitle || "Information for Patient");
      if (immediateInfo) {
        await dismissAllInfoPatientModalsIfPresent(sectionName || "COPD", settings, patientId, { preSave: true });
      }
    }

    // 1. Wait for dropdown menu to close (or settle) after clicking option
    if (customTrigger && isCustomDropdownMenuOpen(customTrigger)) {
      await waitForCondition(
        () => (!isCustomDropdownMenuOpen(customTrigger) ? true : null),
        Math.min(1000, settleTimeoutMs),
        "dropdown close after option click"
      ).catch(() => null);
    }

    // 2. Wait for any portal update / spinner triggered by selection
    if (hasActiveSpinner()) {
      await waitForLoadingClear(Math.max(4000, settleTimeoutMs));
    }

    // Check again in case "Information for Patient" appeared asynchronously after spinner/re-render
    if (autoDismissInfoModal) {
      const asyncInfo = detectInformationForPatientModal(settings?.selectors?.infoPatientTitle || "Information for Patient");
      if (asyncInfo) {
        await dismissAllInfoPatientModalsIfPresent(sectionName || "COPD", settings, patientId, { preSave: true });
      }
    }

    // 3. Wait via MutationObserver for selected value (and Angular validation clearance when requested) to render into live DOM
    const firstVerified = await waitForCondition(() => {
      if (autoDismissInfoModal && detectInformationForPatientModal(settings?.selectors?.infoPatientTitle || "Information for Patient")) {
        return { infoModalOpened: true };
      }
      if (hasActiveSpinner()) return null;
      const live = readLive();
      if (requireValidNgState && live.hasNgInvalidRequired) return null;
      if (!isBackingSynced(live)) return null;
      if (live.currentValue && isDropdownValueMatch(live.currentValue, desiredText, exactOnly)) {
        return live;
      }
      if (live.backingValue && isDropdownValueMatch(live.backingValue, desiredText, exactOnly)) {
        return { ...live, currentValue: live.backingValue };
      }
      return null;
    }, settleTimeoutMs, `verified value "${desiredText}"`).catch(() => null);

    if (firstVerified && firstVerified.infoModalOpened) {
      await dismissAllInfoPatientModalsIfPresent(sectionName || "COPD", settings, patientId, { preSave: true });
    }

    const postInfoCheck = firstVerified && !firstVerified.infoModalOpened
      ? firstVerified
      : await waitForCondition(() => {
          if (hasActiveSpinner()) return null;
          const live = readLive();
          if (requireValidNgState && live.hasNgInvalidRequired) return null;
          if (!isBackingSynced(live)) return null;
          if (live.currentValue && isDropdownValueMatch(live.currentValue, desiredText, exactOnly)) {
            return live;
          }
          if (live.backingValue && isDropdownValueMatch(live.backingValue, desiredText, exactOnly)) {
            return { ...live, currentValue: live.backingValue };
          }
          return null;
        }, Math.max(1400, settleTimeoutMs), `verified value "${desiredText}" after modal check`).catch(() => null);

    if (!postInfoCheck) {
      const latest = readLive();
      let reason = "Selection did not update in dropdown.";
      if (requireValidNgState && latest.hasNgInvalidRequired) {
        const ngClsText = latest.ngInvalidClasses?.length ? latest.ngInvalidClasses.join(", ") : "ng-invalid-required";
        if (
          (latest.uiValue && isDropdownValueMatch(latest.uiValue, desiredText, exactOnly)) ||
          (latest.rawBackingText && isDropdownValueMatch(latest.rawBackingText, desiredText, exactOnly))
        ) {
          reason = `"${desiredText}" appeared selected (${latest.widgetType}), but Angular validation (${ngClsText}) did not clear.`;
        } else {
          reason = `Angular validation (${ngClsText}) did not clear after selecting "${desiredText}".`;
        }
      } else if (latest.backingSelect && latest.uiValue && !latest.backingValue) {
        reason = `Dropdown UI displayed "${latest.uiValue}", but backing <select> remained unselected (value="${latest.rawBackingValue || ""}").`;
      }
      return {
        verified: false,
        value: latest.currentValue || latest.rawBackingText || "",
        reason
      };
    }

    // 4. Ensure dropdown is closed if still lingering open
    if (customTrigger && isCustomDropdownMenuOpen(customTrigger)) {
      closeCustomDropdownMenuIfOpen(customTrigger);
      await sleep(10);
    }

    // 5. Re-render persistence check: stability window, dismiss any newly-opened info modal, ensure spinners clear, and re-verify live DOM
    if (stabilityWaitMs > 0) {
      await sleep(stabilityWaitMs);
    }
    if (autoDismissInfoModal) {
      const delayedInfo = detectInformationForPatientModal(settings?.selectors?.infoPatientTitle || "Information for Patient");
      if (delayedInfo) {
        await dismissAllInfoPatientModalsIfPresent(sectionName || "COPD", settings, patientId, { preSave: true });
      }
    }
    if (hasActiveSpinner()) {
      await waitForLoadingClear(6000);
    }
    const postRerender = readLive();
    if (requireValidNgState && postRerender.hasNgInvalidRequired) {
      const ngClsText = postRerender.ngInvalidClasses?.length ? postRerender.ngInvalidClasses.join(", ") : "ng-invalid-required";
      return {
        verified: false,
        value: postRerender.currentValue || postRerender.rawBackingText || "",
        reason: `Angular validation (${ngClsText}) persisted after selecting "${desiredText}" and re-render check.`
      };
    }
    if (!isBackingSynced(postRerender)) {
      return {
        verified: false,
        value: postRerender.backingValue || "",
        reason: postRerender.backingValue
          ? `Underlying select value reverted to "${postRerender.backingValue}".`
          : `Underlying Angular <select> remained unselected after selecting "${desiredText}".`
      };
    }

    // 6. MAIN-world AngularJS ngModelController verification (when bridge is available & required validation active)
    if (requireValidNgState && postRerender.backingSelect && postRerender.backingSelect.isConnected) {
      const mwCheck = await requestMainWorldNgInspect(postRerender.backingSelect, 1200);
      if (mwCheck && mwCheck.available && mwCheck.inspection) {
        const ng = mwCheck.inspection;
        if (ng.hasNgModel && (ng.ngModelInvalid || ng.ngModelRequiredError)) {
          const ngErrKeys = Array.isArray(ng.ngModelErrors) && ng.ngModelErrors.length ? ng.ngModelErrors.join(", ") : "required";
          return {
            verified: false,
            value: postRerender.currentValue || postRerender.rawBackingText || "",
            reason: `Angular ngModel remained invalid ($error: ${ngErrKeys}) after selecting "${desiredText}".`
          };
        }
        if (Array.isArray(ng.ngInvalidClasses) && ng.ngInvalidClasses.length > 0) {
          return {
            verified: false,
            value: postRerender.currentValue || postRerender.rawBackingText || "",
            reason: `Angular validation (${ng.ngInvalidClasses.join(", ")}) persisted in page scope after selecting "${desiredText}".`
          };
        }
      }
    }

    const verifiedVal =
      (postRerender.currentValue && isDropdownValueMatch(postRerender.currentValue, desiredText, exactOnly)
        ? postRerender.currentValue
        : "") ||
      (postRerender.backingValue && isDropdownValueMatch(postRerender.backingValue, desiredText, exactOnly)
        ? postRerender.backingValue
        : "");

    if (verifiedVal) {
      return { verified: true, value: verifiedVal };
    }

    return {
      verified: false,
      value: postRerender.currentValue || "",
      reason: "Dropdown value reverted or cleared after portal re-render."
    };
  }

  async function attemptNativeDropdownSelect(
    nativeSelect,
    labelPatterns,
    labelText,
    desiredText,
    exactOnly,
    timeoutMs,
    {
      autoDismissInfoModal = false,
      sectionName = "",
      settings = null,
      patientId = null,
      scopeRoot = null,
      requireValidNgState = false,
      directElement = null,
      strictScope = false
    } = {}
  ) {
    // Wait for delayed async options to populate native <select> via MutationObserver
    const optionWaitMs = Math.min(2500, timeoutMs);
    const picked = await waitForCondition(() => {
      if (hasActiveSpinner()) return null;
      const connectedDirect = directElement && directElement.isConnected ? directElement : null;
      const live = readCurrentDropdownValue(labelPatterns, scopeRoot, {
        directElement: connectedDirect,
        strictScope
      });
      const sel =
        (live.nativeSelect && live.nativeSelect.isConnected ? live.nativeSelect : null) ||
        (live.backingSelect && live.backingSelect.isConnected ? live.backingSelect : null) ||
        (nativeSelect && nativeSelect.isConnected ? nativeSelect : null);
      if (!sel || !sel.isConnected) return null;
      if (sel.disabled || sel.getAttribute?.("aria-disabled") === "true") return null;
      const opt = findOptionInNativeSelect(sel, desiredText, exactOnly);
      return opt ? { sel, opt } : null;
    }, optionWaitMs, `native select option "${desiredText}" in "${labelText}"`).catch(() => null);

    if (!picked) {
      return {
        ok: false,
        code: "EXACT_OPTION_UNAVAILABLE",
        reason: `Dropdown option "${desiredText}" was not available in "${labelText}".`
      };
    }

    const { sel, opt } = picked;
    try {
      const rect = sel.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > (window.innerHeight || 900)) {
        sel.scrollIntoView({ behavior: "auto", block: "nearest" });
      }
    } catch (_) {}

    // Primary path: genuine MAIN-world AngularJS / jQuery / Chosen / native selection so Angular's real
    // ngModelController.$setViewValue + $scope.$apply() commits the option and clears ng-invalid-required naturally.
    let usedMainWorldSelect = false;
    const mwSelect = await requestMainWorldNgSelect(sel, desiredText, { exactOnly, timeoutMs: 2000 });
    if (mwSelect && mwSelect.available) {
      if (!mwSelect.ok && (mwSelect.code === "EXACT_OPTION_UNAVAILABLE" || mwSelect.code === "FIELD_DISABLED")) {
        return {
          ok: false,
          code: mwSelect.code,
          reason: mwSelect.reason || `Dropdown option "${desiredText}" could not be selected in "${labelText}".`
        };
      }
      usedMainWorldSelect = Boolean(mwSelect.ok);
    }

    if (!usedMainWorldSelect) {
      applyNativeSelectOptionInteraction(sel, opt);
    }

    const verification = await verifyDropdownSelectionPersistence({
      labelPatterns,
      desiredText,
      exactOnly,
      customTrigger: null,
      stabilityWaitMs: 35,
      settleTimeoutMs: 1200,
      autoDismissInfoModal,
      sectionName,
      settings,
      patientId,
      scopeRoot,
      requireValidNgState,
      directElement: sel.isConnected ? sel : directElement,
      strictScope
    });

    if (!verification.verified) {
      return {
        ok: false,
        code: "VALUE_VERIFY_FAILED",
        reason: verification.reason || `Selected option "${desiredText}" did not persist in "${labelText}".`
      };
    }

    return { ok: true, value: verification.value };
  }

  async function attemptCustomDropdownSelect(
    customTrigger,
    labelPatterns,
    labelText,
    desiredText,
    exactOnly,
    timeoutMs,
    attemptIndex = 1,
    {
      autoDismissInfoModal = false,
      sectionName = "",
      settings = null,
      patientId = null,
      scopeRoot = null,
      requireValidNgState = false,
      directElement = null,
      strictScope = false,
      backingSelect = null
    } = {}
  ) {
    if (!customTrigger || !customTrigger.isConnected) {
      return {
        ok: false,
        code: "MISSING_FIELD",
        reason: `Custom dropdown "${labelText}" detached before selection.`
      };
    }
    if (
      customTrigger.disabled ||
      customTrigger.getAttribute?.("aria-disabled") === "true" ||
      customTrigger.classList?.contains("chosen-disabled") ||
      customTrigger.classList?.contains("select2-container--disabled") ||
      customTrigger.classList?.contains("ng-select-disabled")
    ) {
      return {
        ok: false,
        code: "FIELD_DISABLED",
        reason: `Custom dropdown "${labelText}" is currently disabled.`
      };
    }

    try {
      const rect = customTrigger.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > (window.innerHeight || 900)) {
        customTrigger.scrollIntoView({ behavior: "auto", block: "nearest" });
      }
    } catch (_) {}

    const isChosenWidget =
      customTrigger.classList?.contains("chosen-container") ||
      Boolean(customTrigger.querySelector?.(".chosen-single"));

    // Ensure trigger opens the dropdown (do not toggle shut if already open)
    if (!isCustomDropdownMenuOpen(customTrigger)) {
      const clickTarget =
        customTrigger.querySelector(
          ".chosen-single, .ng-select-container, .ng-arrow-wrapper, .select2-selection, .ui-select-toggle, .mat-select-trigger, .mat-mdc-select-trigger, .p-dropdown-trigger, .dropdown-toggle, button"
        ) || customTrigger;
      if (isChosenWidget) {
        // jQuery Chosen opens on mousedown on .chosen-single; sending a trailing click can toggle it closed.
        try {
          clickTarget.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, view: window })
          );
        } catch (_) {}
        await sleep(20);
        if (!isCustomDropdownMenuOpen(customTrigger)) {
          triggerRealisticClick(clickTarget);
        }
      } else if (attemptIndex % 2 === 0 && typeof clickTarget.click === "function") {
        try {
          clickTarget.focus?.();
        } catch (_) {}
        clickTarget.click();
      } else {
        triggerRealisticClick(clickTarget);
      }
    }

    const findMatchingVisibleOption = () => {
      const optionNodes = findVisibleDropdownOptions(customTrigger);
      let exactEl = null;
      let partialEl = null;
      for (const opt of optionNodes) {
        const txt = cleanDropdownValueText(opt.textContent || opt.innerText);
        if (!txt || isPlaceholderSelection(txt)) continue;
        if (isDropdownValueMatch(txt, desiredText, true)) {
          exactEl = opt;
          break;
        }
        if (!exactOnly && !partialEl && isDropdownValueMatch(txt, desiredText, false)) {
          partialEl = opt;
        }
      }
      return exactEl || partialEl;
    };

    const hasBackingWithDesired = Boolean(
      backingSelect &&
        backingSelect.isConnected &&
        findOptionInNativeSelect(backingSelect, desiredText, exactOnly)
    );

    // Wait via MutationObserver for dropdown options to render immediately (fast-path to MAIN-world widget if backing <select> already holds the exact option)
    let matchedOption = await waitForCondition(
      findMatchingVisibleOption,
      hasBackingWithDesired ? Math.min(450, timeoutMs) : Math.min(1200, timeoutMs),
      `visible option "${desiredText}" in "${labelText}"`
    ).catch(() => null);

    // If not yet visible and no backing <select> fast-path is ready, type into searchable input WITHOUT blurring it
    if (!matchedOption && !hasBackingWithDesired) {
      const searchInput =
        customTrigger.querySelector("input[type='text'], input[role='combobox'], .ng-input input, .chosen-search input, input:not([type='hidden'])") ||
        document.querySelector(".ng-dropdown-panel input, .select2-container--open .select2-search__field, .select2-search__field, .chosen-with-drop .chosen-search input, .p-dropdown-filter, .bs-searchbox input");
      if (searchInput && isVisible(searchInput)) {
        setDropdownSearchText(searchInput, desiredText);
        await sleep(25);
      }

      matchedOption = await waitForCondition(
        findMatchingVisibleOption,
        Math.max(1200, Math.min(3500, timeoutMs)),
        `dropdown option "${desiredText}" in "${labelText}"`
      ).catch(() => null);
    }

    let handledViaMainWorldWidget = false;
    if (!matchedOption) {
      // If a hidden backing <select> exists (Chosen / Select2 / Bootstrap-select) and contains the exact enabled
      // option, allow the MAIN-world bridge to open Chosen/Select2 via jQuery and select the real option cleanly.
      const connectedBacking =
        backingSelect && backingSelect.isConnected
          ? backingSelect
          : readCurrentDropdownValue(labelPatterns, scopeRoot, {
              directElement: directElement && directElement.isConnected ? directElement : null,
              strictScope
            }).backingSelect;
      const backingHasOpt =
        connectedBacking &&
        connectedBacking.isConnected &&
        Boolean(findOptionInNativeSelect(connectedBacking, desiredText, exactOnly));
      if (backingHasOpt) {
        const mwWidgetRes = await requestMainWorldNgSelect(connectedBacking, desiredText, {
          exactOnly,
          timeoutMs: 2000
        });
        if (mwWidgetRes && mwWidgetRes.available && mwWidgetRes.ok) {
          handledViaMainWorldWidget = true;
        }
      }
      if (!handledViaMainWorldWidget) {
        closeCustomDropdownMenuIfOpen(customTrigger);
        return {
          ok: false,
          code: "EXACT_OPTION_UNAVAILABLE",
          reason: `Option "${desiredText}" was not found in "${labelText}".`
        };
      }
    }

    if (!handledViaMainWorldWidget && matchedOption) {
      clickDropdownOptionElement(matchedOption);
      // Give widget/Angular a concise beat to settle after the genuine UI option click
      await sleep(20);
    }

    // Authentic MAIN-world AngularJS / jQuery backing-<select> synchronization:
    // On AngularJS 1.x + Chosen/Select2/Bootstrap-select, an isolated-world option click can update the visible
    // widget label without firing page-world jQuery change handlers or Angular's ngModelController.$setViewValue().
    // Never alter ng-invalid classes directly — instead, inspect real DOM + MAIN-world ngModel and, if still
    // unselected or invalid, execute genuine MAIN-world selection + $setViewValue + $scope.$apply().
    const liveAfterClick = readCurrentDropdownValue(labelPatterns, scopeRoot, {
      directElement: directElement && directElement.isConnected ? directElement : null,
      strictScope
    });
    const linkedBacking =
      (liveAfterClick.backingSelect && liveAfterClick.backingSelect.isConnected ? liveAfterClick.backingSelect : null) ||
      (backingSelect && backingSelect.isConnected ? backingSelect : null);
    if (linkedBacking && requireValidNgState) {
      let needsMainWorldSync = Boolean(
        liveAfterClick.hasNgInvalidRequired ||
          !liveAfterClick.backingValue ||
          !isDropdownValueMatch(liveAfterClick.backingValue, desiredText, exactOnly)
      );
      if (!needsMainWorldSync) {
        const mwPostClick = await requestMainWorldNgInspect(linkedBacking, 800);
        if (
          mwPostClick &&
          mwPostClick.available &&
          mwPostClick.inspection?.hasNgModel &&
          (mwPostClick.inspection.ngModelInvalid || mwPostClick.inspection.ngModelRequiredError)
        ) {
          needsMainWorldSync = true;
        }
      }
      if (needsMainWorldSync) {
        const mwSyncRes = await requestMainWorldNgSelect(linkedBacking, desiredText, {
          exactOnly,
          timeoutMs: 2000
        });
        if (!mwSyncRes || !mwSyncRes.available || !mwSyncRes.ok) {
          const backingOpt = findOptionInNativeSelect(linkedBacking, desiredText, exactOnly);
          if (backingOpt) {
            applyNativeSelectOptionInteraction(linkedBacking, backingOpt);
          }
        }
      }
    }

    const verification = await verifyDropdownSelectionPersistence({
      labelPatterns,
      desiredText,
      exactOnly,
      customTrigger,
      stabilityWaitMs: 40,
      settleTimeoutMs: 1200,
      autoDismissInfoModal,
      sectionName,
      settings,
      patientId,
      scopeRoot,
      requireValidNgState,
      directElement: directElement && directElement.isConnected ? directElement : null,
      strictScope
    });

    if (!verification.verified) {
      closeCustomDropdownMenuIfOpen(customTrigger);
      return {
        ok: false,
        code: "VALUE_VERIFY_FAILED",
        reason: verification.reason || `Dropdown selection "${desiredText}" did not persist in "${labelText}".`
      };
    }

    return { ok: true, value: verification.value };
  }

  async function selectDropdownByLabel(
    labelPatterns,
    desiredText,
    {
      exactOnly = false,
      preserveIfFilled = true,
      timeoutMs = 15000,
      maxAttempts = 5,
      autoDismissInfoModal = false,
      settings = null,
      patientId = null,
      section = "",
      fieldLabel = "",
      scopeRoot = null,
      requireValidNgState = false,
      directElement = null,
      strictScope = false
    } = {}
  ) {
    const resolvedFieldName = fieldLabel || (Array.isArray(labelPatterns) ? labelPatterns[0] : String(labelPatterns || "Dropdown"));
    const resolvedSection = section || SECTION_DISPLAY_NAMES[detectActiveScreeningSection()] || "Screening";
    if (activeSkipOnceAction && !activeSkipOnceAction.consumed) {
      const urlPid = patientId || (isScreeningPage() ? extractPatientIdFromUrl() : "");
      const liveCp = urlPid ? activeCheckpointByPatient.get(urlPid) : null;
      const skipCandidates = [
        resolvedFieldName,
        ...(Array.isArray(labelPatterns) ? labelPatterns : [labelPatterns]),
        liveCp?.field
      ];
      if (shouldSkipFieldOnce(resolvedSection, skipCandidates)) {
        await logEvent(
          resolvedSection,
          `Operator SKIP applied: skipped only "${activeSkipOnceAction.field}" and continuing with the next valid action in the same section.`,
          "warn",
          urlPid || null
        );
        return { selected: false, skippedByOperator: true, value: "", attempts: 0 };
      }
    }
    const boundedAttempts = Math.max(1, Math.min(5, Number(maxAttempts) || 5));
    const retryBackoffMs = [120, 250, 450, 750];

    const readLiveScoped = () =>
      readCurrentDropdownValue(labelPatterns, scopeRoot, {
        directElement: directElement && directElement.isConnected ? directElement : null,
        strictScope
      });

    if (autoDismissInfoModal) {
      await dismissAllInfoPatientModalsIfPresent(resolvedSection, settings, patientId, { preSave: true });
    }

    // Fast-path: check immediately before creating observers when dropdown is already ready
    if (hasActiveSpinner()) {
      await waitForLoadingClear(Math.max(10000, timeoutMs));
    }
    let initialFound = readLiveScoped();
    if (!initialFound.found || (!initialFound.nativeSelect && !initialFound.customTrigger)) {
      initialFound = await waitForCondition(() => {
        if (hasActiveSpinner()) return null;
        const insp = readLiveScoped();
        return insp.found && (insp.nativeSelect || insp.customTrigger) ? insp : null;
      }, Math.max(8000, timeoutMs), `dropdown "${resolvedFieldName}"`).catch(() => null);
    }

    if (!initialFound) {
      throw Object.assign(new Error(`Could not locate dropdown labeled "${resolvedFieldName}".`), {
        code: "MISSING_FIELD",
        pauseDetails: {
          section: resolvedSection,
          field: resolvedFieldName,
          requiredValue: desiredText,
          reason: `Dropdown "${resolvedFieldName}" did not finish loading in time.`
        }
      });
    }

    const labelDisplay = initialFound.found
      ? normalizeText(initialFound.found.labelEl.textContent) || resolvedFieldName
      : resolvedFieldName;

    const isInspectionValidForFastPath = (insp) => {
      if (!insp || !insp.currentValue || isPlaceholderSelection(insp.currentValue)) return false;
      if (requireValidNgState && insp.hasNgInvalidRequired) return false;
      if (requireValidNgState && insp.backingSelect && (!insp.backingValue || isPlaceholderSelection(insp.backingValue))) {
        return false;
      }
      if (preserveIfFilled) return true;
      return isDropdownValueMatch(insp.currentValue, desiredText, exactOnly);
    };

    // Fast-path: if desired value (or another valid pre-filled value when preserveIfFilled=true) is already selected
    // AND Angular validation is not marking it ng-invalid-required, preserve it without unnecessary re-selection!
    if (isInspectionValidForFastPath(initialFound)) {
      if (!hasActiveSpinner()) {
        return { value: initialFound.currentValue, preserved: true, attempts: 0 };
      }
      await waitForLoadingClear(8000);
      const recheck = readLiveScoped();
      if (isInspectionValidForFastPath(recheck)) {
        return { value: recheck.currentValue, preserved: true, attempts: 0 };
      }
    }

    let lastFailureReason = `Dropdown selection could not be verified after ${boundedAttempts} attempts.`;
    let lastFailureCode = "DROPDOWN_PERSISTENCE_FAILED";

    for (let attempt = 1; attempt <= boundedAttempts; attempt++) {
      checkAborted();

      if (autoDismissInfoModal) {
        await dismissAllInfoPatientModalsIfPresent(resolvedSection, settings, patientId, { preSave: true });
      }

      if (attempt === 1) {
        await updateStatus({
          currentField: resolvedFieldName,
          connectionMessage: `Selecting ${desiredText}...`,
          currentAction: `Selecting "${desiredText}" in ${resolvedFieldName}`
        });
      } else {
        await updateStatus({
          currentField: resolvedFieldName,
          connectionMessage: `Retry Attempt ${attempt} of ${boundedAttempts}...`,
          currentAction: `Retrying "${desiredText}" in ${resolvedFieldName} (Attempt ${attempt} of ${boundedAttempts})`
        });
        const baseDelay = retryBackoffMs[Math.min(attempt - 2, retryBackoffMs.length - 1)];
        const extraLoadingDelay = hasActiveSpinner() ? 250 : 0;
        await sleep(baseDelay + extraLoadingDelay);
        await waitForLoadingClear(Math.max(10000, timeoutMs));
        if (autoDismissInfoModal) {
          await dismissAllInfoPatientModalsIfPresent(resolvedSection, settings, patientId, { preSave: true });
        }
      }

      // Fresh DOM re-query before every attempt (handles Angular re-renders & stale references!)
      const liveInspection =
        attempt === 1 && !hasActiveSpinner() && (initialFound.nativeSelect?.isConnected || initialFound.customTrigger?.isConnected)
          ? initialFound
          : await waitForCondition(() => {
              if (hasActiveSpinner()) return null;
              const insp = readLiveScoped();
              return insp.found && (insp.nativeSelect || insp.customTrigger) ? insp : null;
            }, Math.min(8000, Math.max(3000, timeoutMs)), `live dropdown "${labelDisplay}"`).catch(() => null);

      if (!liveInspection) {
        lastFailureCode = "MISSING_FIELD";
        lastFailureReason = `Dropdown "${resolvedFieldName}" was not ready during attempt ${attempt} of ${boundedAttempts}.`;
        continue;
      }

      // Check if previous attempt's async update just landed while we waited
      if (
        attempt > 1 &&
        (!requireValidNgState || !liveInspection.hasNgInvalidRequired) &&
        (!requireValidNgState || !liveInspection.backingSelect || isDropdownValueMatch(liveInspection.backingValue, desiredText, exactOnly)) &&
        isDropdownValueMatch(liveInspection.currentValue, desiredText, exactOnly)
      ) {
        const lateCheck = await verifyDropdownSelectionPersistence({
          labelPatterns,
          desiredText,
          exactOnly,
          customTrigger: liveInspection.customTrigger,
          stabilityWaitMs: 35,
          settleTimeoutMs: 1000,
          autoDismissInfoModal,
          sectionName: resolvedSection,
          settings,
          patientId,
          scopeRoot,
          requireValidNgState,
          directElement: directElement && directElement.isConnected ? directElement : null,
          strictScope
        });
        if (lateCheck.verified) {
          await updateStatus({ connectionMessage: "Automation Running..." });
          return { value: lateCheck.value, preserved: false, attempts: attempt };
        }
      }

      let attemptRes;
      if (liveInspection.nativeSelect) {
        attemptRes = await attemptNativeDropdownSelect(
          liveInspection.nativeSelect,
          labelPatterns,
          labelDisplay,
          desiredText,
          exactOnly,
          Math.min(8000, Math.max(3000, timeoutMs)),
          {
            autoDismissInfoModal,
            sectionName: resolvedSection,
            settings,
            patientId,
            scopeRoot,
            requireValidNgState,
            directElement: liveInspection.nativeSelect,
            strictScope
          }
        );
      } else if (liveInspection.customTrigger) {
        attemptRes = await attemptCustomDropdownSelect(
          liveInspection.customTrigger,
          labelPatterns,
          labelDisplay,
          desiredText,
          exactOnly,
          Math.min(8000, Math.max(3000, timeoutMs)),
          attempt,
          {
            autoDismissInfoModal,
            sectionName: resolvedSection,
            settings,
            patientId,
            scopeRoot,
            requireValidNgState,
            directElement: directElement && directElement.isConnected ? directElement : null,
            strictScope,
            backingSelect: liveInspection.backingSelect || null
          }
        );
      } else {
        attemptRes = { ok: false, code: "MISSING_FIELD", reason: `Dropdown control not found inside "${labelDisplay}".` };
      }

      if (attemptRes && attemptRes.ok) {
        if (attempt > 1) {
          await updateStatus({ connectionMessage: "Automation Running..." });
        }
        return { value: attemptRes.value, preserved: false, attempts: attempt };
      }

      lastFailureCode = attemptRes?.code || "DROPDOWN_PERSISTENCE_FAILED";
      lastFailureReason = attemptRes?.reason || lastFailureReason;
      await logEvent(
        resolvedSection,
        `${resolvedFieldName}: Attempt ${attempt} of ${boundedAttempts} for "${desiredText}" did not verify (${lastFailureReason}).`,
        "warn"
      );
    }

    const finalReason =
      lastFailureCode === "EXACT_OPTION_UNAVAILABLE" && lastFailureReason
        ? `${lastFailureReason} (Checked across ${boundedAttempts} attempts.)`
        : lastFailureReason
        ? `${lastFailureReason} (Failed after ${boundedAttempts} attempts.)`
        : `Dropdown selection could not be verified after ${boundedAttempts} attempts.`;
    throw Object.assign(new Error(finalReason), {
      code: lastFailureCode === "EXACT_OPTION_UNAVAILABLE" ? "EXACT_OPTION_UNAVAILABLE" : "DROPDOWN_PERSISTENCE_FAILED",
      pauseDetails: {
        section: resolvedSection,
        field: resolvedFieldName,
        requiredValue: desiredText,
        reason: finalReason,
        attempts: boundedAttempts
      }
    });
  }

  const GLOBAL_HEALTH_INFRASTRUCTURE = "PETHIYA";
  const HEALTH_INFRA_LABELS = ["Health Infrastructure", "Health Facility", "Facility"];

  function inspectSectionHealthInfrastructureControl(
    sectionKey = null,
    scopeRoot = null,
    preferredElement = null,
    desiredInfra = GLOBAL_HEALTH_INFRASTRUCTURE
  ) {
    const activeSectionRoot = sectionKey ? getActiveFormRoot(sectionKey) : null;
    const resolvedRoot = scopeRoot || activeSectionRoot || document;
    const useStrictScope = Boolean(resolvedRoot && resolvedRoot !== document);

    let insp = null;
    if (preferredElement && preferredElement.isConnected) {
      insp = readCurrentDropdownValue(HEALTH_INFRA_LABELS, resolvedRoot, {
        directElement: preferredElement,
        strictScope: useStrictScope
      });
    }
    if (!insp || (!insp.nativeSelect && !insp.customTrigger && !insp.backingSelect)) {
      insp = readCurrentDropdownValue(HEALTH_INFRA_LABELS, resolvedRoot, { strictScope: useStrictScope });
    }
    if (
      (!insp || (!insp.nativeSelect && !insp.customTrigger && !insp.backingSelect)) &&
      activeSectionRoot &&
      activeSectionRoot !== resolvedRoot
    ) {
      insp = readCurrentDropdownValue(HEALTH_INFRA_LABELS, activeSectionRoot, { strictScope: true });
    }
    if (!insp || (!insp.nativeSelect && !insp.customTrigger && !insp.backingSelect)) {
      const fallbackEl =
        findDiabetesHealthInfraControlFallback(resolvedRoot) ||
        (activeSectionRoot && activeSectionRoot !== resolvedRoot
          ? findDiabetesHealthInfraControlFallback(activeSectionRoot)
          : null);
      if (fallbackEl) {
        insp = readCurrentDropdownValue(HEALTH_INFRA_LABELS, resolvedRoot, {
          directElement: fallbackEl,
          strictScope: useStrictScope
        });
      }
    }

    const control = insp?.nativeSelect || insp?.customTrigger || insp?.backingSelect || null;
    const backingSelect = insp?.backingSelect || null;
    const rawBacking = readNativeSelectRawSelection(backingSelect);
    const displayedText = insp?.uiValue || insp?.currentValue || "";
    const currentValue = insp?.currentValue || "";
    const ngInvalidClasses = Array.from(
      new Set([
        ...(insp?.ngInvalidClasses || []),
        ...(control ? extractNgInvalidClasses(control) : []),
        ...(backingSelect ? extractNgInvalidClasses(backingSelect) : [])
      ])
    );
    const hasNgInvalidRequired = Boolean(insp?.hasNgInvalidRequired || ngInvalidClasses.length > 0);
    const hasDesiredOption = backingSelect
      ? Boolean(findOptionInNativeSelect(backingSelect, desiredInfra, true))
      : false;
    const isDesiredSelected = Boolean(
      (currentValue && isDropdownValueMatch(currentValue, desiredInfra, true)) &&
        (!backingSelect || (insp?.backingValue && isDropdownValueMatch(insp.backingValue, desiredInfra, true)))
    );
    const backingIsValid = !backingSelect
      ? true
      : Boolean(!rawBacking.isUnsetAngularValue && !rawBacking.isPlaceholder && !rawBacking.hasNgInvalidRequired);
    const isAngularRecognizedValid = Boolean(
      control &&
        !hasNgInvalidRequired &&
        currentValue &&
        !isPlaceholderSelection(currentValue) &&
        backingIsValid
    );
    const elementDescriptor = describeDropdownElement(backingSelect || control);
    const widgetType = insp?.widgetType || "unknown";
    const diagnosticSummary = `${elementDescriptor} | widget=${widgetType} | ui="${displayedText || "(empty)"}" | backingText="${rawBacking.rawText || "(empty)"}" | backingVal="${rawBacking.rawValue || ""}" | options=${rawBacking.optionsCount} | ngInvalid=[${ngInvalidClasses.join(",") || "none"}]`;

    return {
      found: Boolean(control),
      control,
      nativeSelect: insp?.nativeSelect || null,
      backingSelect,
      customTrigger: insp?.customTrigger || null,
      widgetType,
      elementDescriptor,
      displayedText,
      currentValue,
      backingValue: insp?.backingValue || "",
      rawBackingText: rawBacking.rawText,
      rawBackingValue: rawBacking.rawValue,
      availableOptionsCount: rawBacking.optionsCount,
      hasDesiredOption,
      ngInvalidClasses,
      hasNgInvalidRequired,
      isDesiredSelected,
      isAngularRecognizedValid,
      diagnosticSummary
    };
  }

  async function ensureHealthInfrastructure(
    settings,
    stage,
    patientId,
    scopeRoot = null,
    sectionKey = null,
    { preferredElement = null } = {}
  ) {
    // Global Health Infrastructure rule: always select the exact existing option "PETHIYA"
    // across every patient and every applicable screening section (never select a different facility).
    const desiredInfra = GLOBAL_HEALTH_INFRASTRUCTURE;
    const resolvedScope = scopeRoot || (sectionKey ? getActiveFormRoot(sectionKey) : null);
    await updateStatus({
      currentField: "Health Infrastructure",
      currentAction: `Verifying Health Infrastructure (${desiredInfra}) on ${stage}`
    });

    if (hasActiveSpinner()) {
      await waitForLoadingClear(Math.max(10000, settings?.timings?.elementTimeoutMs || 15000));
    }

    // Step 1: Inspect live DOM + MAIN-world AngularJS ngModelController state first
    const initialInsp = inspectSectionHealthInfrastructureControl(sectionKey, resolvedScope, preferredElement, desiredInfra);
    let initialMwValid = true;
    const initialMwTarget = initialInsp.backingSelect || initialInsp.control;
    if (initialInsp.isAngularRecognizedValid && initialInsp.isDesiredSelected && initialMwTarget && initialMwTarget.isConnected) {
      const mwInit = await requestMainWorldNgInspect(initialMwTarget, 800);
      if (mwInit && mwInit.available && mwInit.inspection) {
        if (
          (mwInit.inspection.hasNgModel &&
            (mwInit.inspection.ngModelInvalid || mwInit.inspection.ngModelRequiredError)) ||
          (Array.isArray(mwInit.inspection.ngInvalidClasses) && mwInit.inspection.ngInvalidClasses.length > 0)
        ) {
          initialMwValid = false;
        }
      }
    }

    // Step 2: Fast-path — preserve with ZERO clicks ONLY when exact "PETHIYA" is already selected
    // AND both DOM and MAIN-world AngularJS ngModel confirm valid required-field state.
    if (initialInsp.isAngularRecognizedValid && initialInsp.isDesiredSelected && initialMwValid) {
      resolvedInfraByPatient.set(patientId, initialInsp.currentValue);
      await logEvent(
        stage,
        `Verified Health Infrastructure already set to "${initialInsp.currentValue}" (${initialInsp.widgetType}; Angular valid).`,
        "info",
        patientId
      );
      return { value: initialInsp.currentValue, preserved: true, attempts: 0, inspection: initialInsp };
    }

    if (initialInsp.found) {
      await logEvent(
        stage,
        `${stage} Health Infrastructure requires "${desiredInfra}" selection (${initialInsp.diagnosticSummary}${!initialMwValid ? " | ngModelInvalid=true" : ""}).`,
        "info",
        patientId
      );
    }

    const effectiveScope =
      initialInsp.control && resolvedScope && resolvedScope !== document && !resolvedScope.contains(initialInsp.control)
        ? initialInsp.control.closest?.("form") || (sectionKey ? getActiveFormRoot(sectionKey) : resolvedScope)
        : resolvedScope;

    const res = await selectDropdownByLabel(HEALTH_INFRA_LABELS, desiredInfra, {
      exactOnly: true,
      preserveIfFilled: false,
      maxAttempts: 5,
      autoDismissInfoModal: true,
      settings,
      patientId,
      section: stage,
      fieldLabel: "Health Infrastructure",
      scopeRoot: effectiveScope,
      requireValidNgState: true,
      directElement: initialInsp.control?.isConnected
        ? initialInsp.control
        : preferredElement?.isConnected
        ? preferredElement
        : null,
      strictScope: Boolean(effectiveScope && effectiveScope !== document),
      timeoutMs: Math.max(15000, settings?.timings?.elementTimeoutMs || 15000)
    });

    // Step 3: Post-selection live DOM + MAIN-world AngularJS ngModel confirmation
    let postInsp = inspectSectionHealthInfrastructureControl(sectionKey, effectiveScope, null, desiredInfra);
    let postMwInvalidReason = "";
    const postMwTarget = postInsp.backingSelect || postInsp.control;
    if (postMwTarget && postMwTarget.isConnected) {
      let mwPost = await requestMainWorldNgInspect(postMwTarget, 900);
      if (
        mwPost &&
        mwPost.available &&
        mwPost.inspection?.hasNgModel &&
        (mwPost.inspection.ngModelInvalid || mwPost.inspection.ngModelRequiredError) &&
        postInsp.backingSelect?.isConnected
      ) {
        await requestMainWorldNgSelect(postInsp.backingSelect, desiredInfra, { exactOnly: true, timeoutMs: 2000 });
        await sleep(30);
        postInsp = inspectSectionHealthInfrastructureControl(sectionKey, effectiveScope, null, desiredInfra);
        mwPost = await requestMainWorldNgInspect(postInsp.backingSelect || postMwTarget, 900);
      }
      if (
        mwPost &&
        mwPost.available &&
        mwPost.inspection?.hasNgModel &&
        (mwPost.inspection.ngModelInvalid || mwPost.inspection.ngModelRequiredError)
      ) {
        postMwInvalidReason = `MAIN-world ngModel invalid ($error: ${(mwPost.inspection.ngModelErrors || ["required"]).join(", ")})`;
      }
    }

    if (!postInsp.isAngularRecognizedValid || !postInsp.isDesiredSelected || postMwInvalidReason) {
      const diagReason = `Health Infrastructure selection "${res.value || desiredInfra}" did not persist as exact "${desiredInfra}" with valid Angular state (${postInsp.diagnosticSummary}${postMwInvalidReason ? ` | ${postMwInvalidReason}` : ""}).`;
      throw Object.assign(new Error(diagReason), {
        code: "DROPDOWN_PERSISTENCE_FAILED",
        pauseDetails: {
          section: stage,
          field: "Health Infrastructure",
          requiredValue: desiredInfra,
          reason: diagReason,
          attempts: res.attempts || 5
        }
      });
    }

    const finalValue = postInsp.currentValue || res.value;
    resolvedInfraByPatient.set(patientId, finalValue);
    await logEvent(
      stage,
      `Selected & verified ${stage} Health Infrastructure: "${finalValue}" (attempt ${res.attempts || 1} of 5; ${postInsp.widgetType}; Angular ngModel & validation valid).`,
      "success",
      patientId
    );
    return { ...res, value: finalValue, inspection: postInsp };
  }

  /* --------------------------------------------------------------------------
   * Dynamic Section Detection across all 7 Possible Sections (§4)
   * -------------------------------------------------------------------------- */
  function mapTextToSectionKey(rawText) {
    const txt = normalizeText(rawText).toLowerCase();
    if (!txt) return null;
    if (txt.includes("personal history") || txt.includes("personal examination")) return "personal_history";
    if (txt.includes("hypertension")) return "hypertension";
    if (txt.includes("diabetes")) return "diabetes";
    if (/\boral\b/.test(txt) || txt.includes("oral cancer screening") || txt.includes("oral examination")) return "oral";
    if (/\bbreast\b/.test(txt)) return "breast";
    if (/\bcervical\b/.test(txt)) return "cervical";
    if (/\bcopd\b/.test(txt) || txt.includes("dyspnoea")) return "copd";
    return null;
  }

  const PORTAL_SECTION_TAB_SELECTOR =
    ".nav-tabs .nav-link, .nav-pills .nav-link, [role='tab'], .mat-tab-label, .mat-mdc-tab, .mat-step-header, .mdc-tab, .p-tabview-nav-link, li.uib-tab > a, li.uib-tab, .nav-tabs > li > a, .nav-pills > li > a, ul.nav li a, .wizard-step, .stepper-item, .step, [data-toggle='tab'], [data-bs-toggle='tab'], button.nav-link";

  const TAB_DISABLED_CLASS_REGEX =
    /\b(disabled|btn-disabled|is-disabled|nav-link-disabled|step-disabled|tab-disabled|mat-tab-disabled|mat-button-disabled|mat-mdc-button-disabled|p-disabled|ui-state-disabled|cursor-not-allowed)\b/i;

  const TAB_COMPLETED_CLASS_REGEX =
    /\b(completed|complete|done|checked|finished|submitted|saved|screened|passed|is-complete|is-completed|step-complete|step-completed|step-done|tab-complete|tab-completed|nav-link-completed)\b/i;

  const TAB_CHECK_ICON_CLASS_REGEX =
    /\b(fa-check|fa-check-circle|fa-check-circle-o|fa-check-square|fa-check-square-o|bi-check|bi-check-circle|bi-check2|glyphicon-ok|icon-check|check-icon|checkmark|mdi-check|ti-check)\b/i;

  function detectTabPortalCompleted(clickable, container) {
    const targets = [clickable];
    if (container && container !== clickable && container.isConnected) {
      targets.push(container);
    }
    for (const el of targets) {
      if (!el || !el.isConnected) continue;
      const cls = String(el.className || "");
      if (TAB_COMPLETED_CLASS_REGEX.test(cls)) {
        return { isPortalCompleted: true, completedReason: "completed CSS class on portal tab" };
      }
      const dataCompleted = String(el.getAttribute?.("data-completed") || el.getAttribute?.("data-complete") || "")
        .trim()
        .toLowerCase();
      if (dataCompleted === "true" || dataCompleted === "1" || dataCompleted === "yes") {
        return { isPortalCompleted: true, completedReason: "data-completed attribute on portal tab" };
      }
      const dataStatus = String(el.getAttribute?.("data-status") || el.getAttribute?.("data-state") || "")
        .trim()
        .toLowerCase();
      if (["completed", "complete", "done", "saved", "submitted", "screened"].includes(dataStatus)) {
        return { isPortalCompleted: true, completedReason: `data-status="${dataStatus}" on portal tab` };
      }
      const ariaTitle = `${String(el.getAttribute?.("aria-label") || "")} ${String(el.getAttribute?.("title") || "")}`.toLowerCase();
      if (/\b(completed|already screened|already saved|already submitted)\b/.test(ariaTitle)) {
        return { isPortalCompleted: true, completedReason: "completed aria-label/title on portal tab" };
      }
      if (/[✓✔☑]/.test(String(el.textContent || ""))) {
        return { isPortalCompleted: true, completedReason: "checkmark symbol on portal tab" };
      }
      const iconNodes = el.querySelectorAll?.("i, span, svg, mat-icon") || [];
      for (const icon of iconNodes) {
        if (!isVisible(icon)) continue;
        const iconCls = String(icon.className?.baseVal ?? icon.className ?? "");
        if (TAB_CHECK_ICON_CLASS_REGEX.test(iconCls)) {
          return { isPortalCompleted: true, completedReason: "completed check icon on portal tab" };
        }
        if (icon.tagName === "MAT-ICON") {
          const iconTxt = normalizeText(icon.textContent).toLowerCase();
          if (["check", "check_circle", "check_circle_outline", "done", "done_all", "task_alt"].includes(iconTxt)) {
            return { isPortalCompleted: true, completedReason: "completed mat-icon on portal tab" };
          }
        }
      }
    }
    return { isPortalCompleted: false, completedReason: "" };
  }

  function inspectSectionTabState(clickable, container) {
    if (!clickable || !clickable.isConnected || !isVisible(clickable)) {
      return {
        isAvailable: false,
        isHardDisabled: true,
        hasDisabledClassOnly: false,
        isLoadingState: false,
        isDisabled: true,
        isPortalCompleted: false,
        completedReason: "",
        disabledReason: "tab not visible or disconnected"
      };
    }

    const targets = [clickable];
    if (container && container !== clickable && container.isConnected) {
      targets.push(container);
    }

    // Detect temporary portal/tab loading state (never mistake temporary loading for permanent disable)
    const tablistParent = clickable.closest?.("[role='tablist'], .nav-tabs, .nav-pills, .mat-tab-header, .p-tabview-nav");
    const isLoadingState = Boolean(
      document.readyState !== "complete" ||
        hasActiveSpinner() ||
        hasBlockingOverlaySpinner() ||
        targets.some(
          (t) =>
            String(t.getAttribute?.("aria-busy") || "").toLowerCase() === "true" ||
            /\b(loading|is-loading|busy|ng-pending)\b/i.test(String(t.className || ""))
        ) ||
        (tablistParent &&
          (String(tablistParent.getAttribute?.("aria-busy") || "").toLowerCase() === "true" ||
            /\b(loading|is-loading|busy)\b/i.test(String(tablistParent.className || ""))))
    );

    const completionInfo = detectTabPortalCompleted(clickable, container);

    const hardReasons = [];
    let hasDisabledClass = false;
    let hasNonInteractiveCue = false;

    for (const el of targets) {
      if (el.disabled === true) {
        hardReasons.push("disabled property");
      }
      try {
        if (typeof el.matches === "function" && el.matches(":disabled")) {
          hardReasons.push(":disabled state");
        }
      } catch (_) {}
      if (el.hasAttribute?.("disabled") && String(el.getAttribute("disabled") || "").trim().toLowerCase() !== "false") {
        hardReasons.push("disabled attribute");
      }
      if (String(el.getAttribute?.("aria-disabled") || "").trim().toLowerCase() === "true") {
        hardReasons.push('aria-disabled="true"');
      }
      if (el.hasAttribute?.("inert")) {
        hardReasons.push("inert attribute");
      }
      if (String(el.getAttribute?.("data-disabled") || "").trim().toLowerCase() === "true") {
        hardReasons.push('data-disabled="true"');
      }
      if (
        String(el.getAttribute?.("ng-disabled") || el.getAttribute?.("data-ng-disabled") || "")
          .trim()
          .toLowerCase() === "true"
      ) {
        hardReasons.push('ng-disabled="true"');
      }

      const cls = String(el.className || "");
      if (TAB_DISABLED_CLASS_REGEX.test(cls)) {
        hasDisabledClass = true;
      }

      const style = window.getComputedStyle(el);
      if (style.pointerEvents === "none") {
        hardReasons.push("pointer-events: none");
        hasNonInteractiveCue = true;
      }
      if (style.cursor === "not-allowed") {
        hardReasons.push("cursor: not-allowed");
        hasNonInteractiveCue = true;
      }
      const tabIndexVal = String(el.getAttribute?.("tabindex") || "").trim();
      const opacity = parseFloat(style.opacity);
      if (hasDisabledClass && (tabIndexVal === "-1" || (Number.isFinite(opacity) && opacity <= 0.68))) {
        hasNonInteractiveCue = true;
      }
    }

    const disabledFieldset = clickable.closest?.("fieldset[disabled], [aria-disabled='true'], [inert]");
    if (disabledFieldset && disabledFieldset !== document.body && disabledFieldset !== document.documentElement) {
      hardReasons.push("inside disabled container");
    }

    // Deduplicate hard reasons
    const uniqueHardReasons = Array.from(new Set(hardReasons));
    const isHardDisabled = uniqueHardReasons.length > 0 || (hasDisabledClass && hasNonInteractiveCue);
    // CRITICAL: A CSS class named "disabled" alone (with no HTML disabled attribute, aria-disabled,
    // pointer-events: none, cursor: not-allowed, or tabindex="-1"/faded opacity) must NOT automatically
    // trigger a failure — mark as soft/css-only so we can safely test normal UI click once if needed.
    const hasDisabledClassOnly = hasDisabledClass && !isHardDisabled;

    let disabledReason = "";
    if (uniqueHardReasons.length > 0) {
      disabledReason = hasDisabledClass
        ? `disabled CSS class + ${uniqueHardReasons.join(", ")}`
        : uniqueHardReasons.join(", ");
    } else if (hasDisabledClass && hasNonInteractiveCue) {
      disabledReason = "disabled CSS class (non-interactive tab)";
    } else if (hasDisabledClassOnly) {
      disabledReason = "disabled CSS class only";
    }

    return {
      isAvailable: !isHardDisabled,
      isHardDisabled,
      hasDisabledClassOnly,
      isLoadingState,
      isDisabled: isHardDisabled,
      isPortalCompleted: completionInfo.isPortalCompleted,
      completedReason: completionInfo.completedReason,
      disabledReason
    };
  }

  function inspectPortalScreeningSections() {
    const tabByKey = new Map();
    const orderedKeys = [];
    const nodes = document.querySelectorAll(PORTAL_SECTION_TAB_SELECTOR);

    for (const node of nodes) {
      if (!isVisible(node) || isInsideExtensionDock(node) || isInsidePortalModal(node)) continue;
      // Ignore table headers or form buttons inside form bodies
      if (node.closest && node.closest("form .form-group, table, tbody")) continue;
      const rawTxt = normalizeText(node.textContent);
      if (!rawTxt || rawTxt.length > 80) continue;
      const key = mapTextToSectionKey(rawTxt);
      if (!key) continue;

      const clickable =
        node.tagName === "LI"
          ? node.querySelector("a, button, [role='tab']") || node
          : node;
      const liParent = node.tagName === "LI" ? node : node.closest?.("li");
      const tabState = inspectSectionTabState(clickable, liParent || node);
      const cls = `${String(node.className || "")} ${String(clickable.className || "")} ${String(liParent?.className || "")}`.toLowerCase();
      const isActive = Boolean(
        /\b(active|current|selected|mat-tab-label-active|mdc-tab--active|p-tabview-selected)\b/.test(cls) ||
          clickable.getAttribute?.("aria-selected") === "true" ||
          node.getAttribute?.("aria-selected") === "true" ||
          clickable.getAttribute?.("aria-current") === "step" ||
          clickable.getAttribute?.("aria-current") === "page"
      );

      // Prefer an inner <a>/<button> entry over an outer <li> wrapper for the same section key
      const prev = tabByKey.get(key);
      if (!prev) {
        orderedKeys.push(key);
        tabByKey.set(key, {
          key,
          element: clickable,
          container: liParent || node,
          isActive,
          isDisabled: tabState.isDisabled,
          isHardDisabled: tabState.isHardDisabled,
          hasDisabledClassOnly: tabState.hasDisabledClassOnly,
          isLoadingState: tabState.isLoadingState,
          isPortalCompleted: tabState.isPortalCompleted,
          completedReason: tabState.completedReason,
          disabledReason: tabState.disabledReason,
          text: rawTxt
        });
      } else if (prev.element.tagName === "LI" && clickable.tagName !== "LI") {
        tabByKey.set(key, {
          key,
          element: clickable,
          container: liParent || node,
          isActive: prev.isActive || isActive,
          isDisabled: tabState.isDisabled,
          isHardDisabled: tabState.isHardDisabled,
          hasDisabledClassOnly: tabState.hasDisabledClassOnly,
          isLoadingState: prev.isLoadingState || tabState.isLoadingState,
          isPortalCompleted: prev.isPortalCompleted || tabState.isPortalCompleted,
          completedReason: tabState.completedReason || prev.completedReason,
          disabledReason: tabState.disabledReason,
          text: rawTxt
        });
      }
    }

    const tabs = orderedKeys.map((k) => tabByKey.get(k));
    const activeTab = tabs.find((t) => t.isActive) || null;
    const summary = typeof extractScreeningPatientSummary === "function" ? extractScreeningPatientSummary() : null;
    const detectedGender = String(summary?.gender || "").trim().toLowerCase();

    return {
      tabs,
      tabByKey,
      tabKeys: orderedKeys,
      tabsDetected: orderedKeys.length >= 2,
      activeTabKey: activeTab ? activeTab.key : "unknown",
      detectedGender
    };
  }

  function isCurrentSectionAlreadyCompletedOnPortal(sectionKey, inspection = null) {
    if (!sectionKey || sectionKey === "unknown") return { completed: false, reason: "" };
    const insp = inspection || inspectPortalScreeningSections();
    const tabInfo = insp.tabByKey.get(sectionKey);
    if (tabInfo?.isPortalCompleted && !tabInfo.isLoadingState) {
      return {
        completed: true,
        reason: tabInfo.completedReason || "portal tab indicates section is already completed"
      };
    }

    // Check if the active form is completely read-only/submitted with no editable controls and no enabled Save button
    const root = getActiveFormRoot(sectionKey);
    if (root && root !== document && !hasActiveSpinner()) {
      const controls = Array.from(root.querySelectorAll("input:not([type='hidden']), select, textarea")).filter(
        (el) => isVisible(el) && !isInsideExtensionDock(el)
      );
      if (controls.length >= 2) {
        const editableControls = controls.filter(
          (el) => !el.disabled && !el.readOnly && el.getAttribute("aria-readonly") !== "true"
        );
        if (editableControls.length === 0) {
          const saveEval = typeof evaluateSaveButtonCandidates === "function"
            ? evaluateSaveButtonCandidates(sectionKey, {}, [])
            : null;
          if (!saveEval || !saveEval.bestEnabled) {
            return {
              completed: true,
              reason: "all section form fields are read-only/disabled with no active Save & Continue button"
            };
          }
        }
      }
    }

    return { completed: false, reason: "" };
  }

  function getAvailableTabKeys() {
    return inspectPortalScreeningSections()
      .tabs.filter((t) => !t.isDisabled)
      .map((t) => t.key);
  }

  function buildSectionStatusMap(tracker) {
    const statuses = {};
    const saved = tracker.savedVerified || [];
    const skippedDisabled = tracker.skippedDisabledCompleted || [];
    const notApplicable = tracker.notApplicable || [];
    const failed = tracker.failed || [];
    for (const k of ALL_SCREENING_SECTIONS) {
      if (saved.includes(k)) {
        statuses[k] = "Completed";
      } else if (skippedDisabled.includes(k)) {
        statuses[k] = "Skipped – Completed";
      } else if (notApplicable.includes(k)) {
        statuses[k] = "Not Required";
      } else if (failed.includes(k)) {
        statuses[k] = "Failed";
      } else {
        statuses[k] = "Pending";
      }
    }
    return statuses;
  }

  function serializeSectionTracker(tracker) {
    return {
      patientId: tracker.patientId,
      savedVerified: [...tracker.savedVerified],
      skippedDisabledCompleted: [...(tracker.skippedDisabledCompleted || [])],
      pending: [...tracker.pending],
      failed: [...tracker.failed],
      notApplicable: [...tracker.notApplicable],
      applicable: [...tracker.applicable],
      sectionStatuses: buildSectionStatusMap(tracker),
      disabledReasons: { ...(tracker.disabledReasons || {}) },
      lastObservedHardDisabled: [...(tracker.lastObservedHardDisabled || [])],
      tabsDetected: Boolean(tracker.tabsDetected),
      lastUpdatedAt: tracker.lastUpdatedAt
    };
  }

  function getOrInitSectionTracker(patientId, persistedSaved = [], persistedTracker = null) {
    let tracker = sectionTrackersByPatient.get(patientId);
    if (!tracker) {
      const savedSet = new Set([
        ...(Array.isArray(persistedSaved) ? persistedSaved : []),
        ...(Array.isArray(persistedTracker?.savedVerified) ? persistedTracker.savedVerified : [])
      ].filter((k) => ALL_SCREENING_SECTIONS.includes(k)));
      const skippedDisabledSet = new Set(
        (Array.isArray(persistedTracker?.skippedDisabledCompleted) ? persistedTracker.skippedDisabledCompleted : [])
          .filter((k) => ALL_SCREENING_SECTIONS.includes(k) && !savedSet.has(k))
      );
      const failedSet = new Set(
        (Array.isArray(persistedTracker?.failed) ? persistedTracker.failed : [])
          .filter((k) => ALL_SCREENING_SECTIONS.includes(k) && !savedSet.has(k) && !skippedDisabledSet.has(k))
      );
      const disabledReasons =
        persistedTracker?.disabledReasons && typeof persistedTracker.disabledReasons === "object"
          ? { ...persistedTracker.disabledReasons }
          : {};
      for (const k of savedSet) delete disabledReasons[k];

      tracker = {
        patientId,
        savedVerified: Array.from(savedSet),
        skippedDisabledCompleted: Array.from(skippedDisabledSet),
        pending: [],
        failed: Array.from(failedSet),
        notApplicable: Array.isArray(persistedTracker?.notApplicable) ? [...persistedTracker.notApplicable] : [],
        applicable: Array.isArray(persistedTracker?.applicable) ? [...persistedTracker.applicable] : [],
        disabledReasons,
        lastObservedHardDisabled: Array.isArray(persistedTracker?.lastObservedHardDisabled)
          ? [...persistedTracker.lastObservedHardDisabled]
          : [],
        sectionStatuses: {},
        tabsDetected: Boolean(persistedTracker?.tabsDetected),
        lastUpdatedAt: Date.now()
      };
      tracker.sectionStatuses = buildSectionStatusMap(tracker);
      sectionTrackersByPatient.set(patientId, tracker);
    } else if (Array.isArray(persistedSaved) && persistedSaved.length > 0) {
      for (const k of persistedSaved) {
        if (ALL_SCREENING_SECTIONS.includes(k) && !tracker.savedVerified.includes(k)) {
          tracker.savedVerified.push(k);
        }
      }
      tracker.skippedDisabledCompleted = (tracker.skippedDisabledCompleted || []).filter(
        (k) => !tracker.savedVerified.includes(k)
      );
      tracker.failed = tracker.failed.filter(
        (k) => !tracker.savedVerified.includes(k) && !tracker.skippedDisabledCompleted.includes(k)
      );
      for (const k of tracker.savedVerified) {
        if (tracker.disabledReasons) delete tracker.disabledReasons[k];
      }
      tracker.sectionStatuses = buildSectionStatusMap(tracker);
    }

    if (!processedSectionsByPatient.has(patientId)) {
      processedSectionsByPatient.set(
        patientId,
        new Set([...tracker.savedVerified, ...(tracker.skippedDisabledCompleted || [])])
      );
    } else {
      const proc = processedSectionsByPatient.get(patientId);
      for (const k of tracker.savedVerified) proc.add(k);
      for (const k of tracker.skippedDisabledCompleted || []) proc.add(k);
    }
    return tracker;
  }

  function refreshPatientSectionTracker(
    patientId,
    {
      activeSection = "unknown",
      markSavedSection = null,
      markFailedSection = null,
      clearFailedSection = null,
      markSkippedDisabledSection = null,
      reconcileEarlierAsCompleted = false,
      reconcileFromSection = null
    } = {}
  ) {
    const tracker = getOrInitSectionTracker(patientId);
    const inspection = inspectPortalScreeningSections();
    if (!tracker.skippedDisabledCompleted) tracker.skippedDisabledCompleted = [];
    if (!tracker.disabledReasons) tracker.disabledReasons = {};
    if (!tracker.lastObservedHardDisabled) tracker.lastObservedHardDisabled = [];
    if (!tracker.portalPreCompleted) tracker.portalPreCompleted = [];

    const markCompletedInternal = (secKey, isPortalPreCompleted = false) => {
      if (!secKey || !ALL_SCREENING_SECTIONS.includes(secKey)) return;
      if (!tracker.savedVerified.includes(secKey)) {
        tracker.savedVerified.push(secKey);
      }
      if (isPortalPreCompleted && !tracker.portalPreCompleted.includes(secKey)) {
        tracker.portalPreCompleted.push(secKey);
      }
      tracker.skippedDisabledCompleted = tracker.skippedDisabledCompleted.filter((k) => k !== secKey);
      tracker.failed = tracker.failed.filter((k) => k !== secKey);
      delete tracker.disabledReasons[secKey];
      const proc = processedSectionsByPatient.get(patientId) || new Set();
      proc.add(secKey);
      processedSectionsByPatient.set(patientId, proc);
    };

    const markSkippedDisabledInternal = (disKey, disReason = "genuinely disabled by portal") => {
      if (!disKey || !ALL_SCREENING_SECTIONS.includes(disKey) || tracker.savedVerified.includes(disKey)) return;
      if (!tracker.skippedDisabledCompleted.includes(disKey)) {
        tracker.skippedDisabledCompleted.push(disKey);
      }
      tracker.failed = tracker.failed.filter((k) => k !== disKey);
      if (disReason) tracker.disabledReasons[disKey] = disReason;
      const proc = processedSectionsByPatient.get(patientId) || new Set();
      proc.add(disKey);
      processedSectionsByPatient.set(patientId, proc);
    };

    // Successfully saved -> "Completed"
    if (markSavedSection && ALL_SCREENING_SECTIONS.includes(markSavedSection)) {
      markCompletedInternal(markSavedSection, false);
    }

    if (clearFailedSection) {
      tracker.failed = tracker.failed.filter((k) => k !== clearFailedSection);
    }

    // Actual processing or saving failure -> "Failed" (never mark a disabled-skipped section as Failed)
    if (
      markFailedSection &&
      ALL_SCREENING_SECTIONS.includes(markFailedSection) &&
      !tracker.savedVerified.includes(markFailedSection) &&
      !tracker.skippedDisabledCompleted.includes(markFailedSection)
    ) {
      if (!tracker.failed.includes(markFailedSection)) {
        tracker.failed.push(markFailedSection);
      }
    }

    // Genuinely disabled by portal -> "Skipped – Completed" (treated as completed; never Pending or Failed)
    if (markSkippedDisabledSection) {
      const disKey =
        typeof markSkippedDisabledSection === "string"
          ? markSkippedDisabledSection
          : markSkippedDisabledSection.key;
      const disReason =
        typeof markSkippedDisabledSection === "object"
          ? markSkippedDisabledSection.reason
          : "genuinely disabled by portal";
      markSkippedDisabledInternal(disKey, disReason);
    }

    // Automatically recognize any portal tab explicitly marked completed (check icon / completed class / data-completed)
    // without overwriting existing patient data or repeating Save & Continue.
    if (inspection.tabsDetected) {
      for (const tab of inspection.tabs) {
        if (tab.isPortalCompleted && !tab.isLoadingState && !tracker.savedVerified.includes(tab.key)) {
          markCompletedInternal(tab.key, true);
        }
      }
    }

    // Dynamic portal-state reconciliation:
    // When the portal opens directly on a later section (e.g. COPD) or automatically shifts forward
    // from an earlier section (e.g. Personal History -> COPD) before Save & Continue, treat the portal's
    // actual active section as source of truth:
    // - Earlier disabled tabs -> "Skipped – Completed"
    // - Earlier already-screened/skipped tabs -> "Completed" (do NOT repeat earlier sections or overwrite data)
    if (reconcileEarlierAsCompleted && activeSection && ALL_SCREENING_SECTIONS.includes(activeSection)) {
      if (inspection.tabsDetected) {
        const activeIdx = inspection.tabKeys.indexOf(activeSection);
        if (activeIdx > 0) {
          for (let i = 0; i < activeIdx; i++) {
            const earlierKey = inspection.tabKeys[i];
            const earlierTab = inspection.tabByKey.get(earlierKey);
            if (!earlierKey || tracker.savedVerified.includes(earlierKey) || tracker.skippedDisabledCompleted.includes(earlierKey)) {
              continue;
            }
            if (earlierTab?.isHardDisabled && !earlierTab.isLoadingState) {
              markSkippedDisabledInternal(
                earlierKey,
                earlierTab.disabledReason || "genuinely disabled earlier section on portal"
              );
            } else if (!tracker.failed.includes(earlierKey) || earlierTab?.isPortalCompleted) {
              markCompletedInternal(earlierKey, true);
            }
          }
        }
      } else if (reconcileFromSection && ALL_SCREENING_SECTIONS.includes(reconcileFromSection)) {
        const fromIdx = ALL_SCREENING_SECTIONS.indexOf(reconcileFromSection);
        const toIdx = ALL_SCREENING_SECTIONS.indexOf(activeSection);
        if (toIdx > fromIdx && fromIdx >= 0) {
          for (let i = fromIdx; i < toIdx; i++) {
            const earlierKey = ALL_SCREENING_SECTIONS[i];
            if (
              !tracker.notApplicable.includes(earlierKey) &&
              !tracker.savedVerified.includes(earlierKey) &&
              !tracker.skippedDisabledCompleted.includes(earlierKey) &&
              !tracker.failed.includes(earlierKey)
            ) {
              markCompletedInternal(earlierKey, true);
            }
          }
        }
      }
    }

    // If the portal itself opened a previously skipped-disabled section, clear its skipped flag so it can be filled & saved
    if (
      activeSection &&
      ALL_SCREENING_SECTIONS.includes(activeSection) &&
      !tracker.savedVerified.includes(activeSection) &&
      tracker.skippedDisabledCompleted.includes(activeSection)
    ) {
      tracker.skippedDisabledCompleted = tracker.skippedDisabledCompleted.filter((k) => k !== activeSection);
      delete tracker.disabledReasons[activeSection];
      const proc = processedSectionsByPatient.get(patientId);
      if (proc) proc.delete(activeSection);
    }

    const isResolved = (k) =>
      tracker.savedVerified.includes(k) || tracker.skippedDisabledCompleted.includes(k);

    if (inspection.tabsDetected) {
      tracker.tabsDetected = true;
      tracker.lastObservedHardDisabled = inspection.tabs
        .filter((t) => t.isHardDisabled && !t.isLoadingState)
        .map((t) => t.key);
      // Preserve portal tab order while also keeping any already-resolved or active section
      const applicableOrdered = [...inspection.tabKeys];
      for (const s of [...tracker.savedVerified, ...tracker.skippedDisabledCompleted, activeSection]) {
        if (ALL_SCREENING_SECTIONS.includes(s) && !applicableOrdered.includes(s)) {
          applicableOrdered.push(s);
        }
      }
      tracker.applicable = applicableOrdered;
      tracker.notApplicable = ALL_SCREENING_SECTIONS.filter((k) => !applicableOrdered.includes(k));
      // Pending excludes BOTH savedVerified ("Completed") AND skippedDisabledCompleted ("Skipped – Completed")
      tracker.pending = applicableOrdered.filter((k) => !isResolved(k));
      tracker.skippedDisabledCompleted = tracker.skippedDisabledCompleted.filter(
        (k) => applicableOrdered.includes(k) && !tracker.savedVerified.includes(k)
      );
    } else {
      // Tab bar not currently visible (e.g., linear wizard or still hydrating):
      const knownApplicable = new Set(tracker.applicable);
      for (const s of [...tracker.savedVerified, ...tracker.skippedDisabledCompleted, activeSection]) {
        if (ALL_SCREENING_SECTIONS.includes(s)) knownApplicable.add(s);
      }
      const isMale = inspection.detectedGender === "male" || inspection.detectedGender === "m";
      const notApplicable = isMale ? ["breast", "cervical"] : [];
      tracker.notApplicable = notApplicable;
      const minimumExpected = ALL_SCREENING_SECTIONS.filter((k) => !notApplicable.includes(k));
      for (const k of minimumExpected) {
        if (!knownApplicable.has(k) && ["personal_history", "hypertension", "diabetes", "oral", "copd"].includes(k)) {
          knownApplicable.add(k);
        }
      }
      tracker.applicable = ALL_SCREENING_SECTIONS.filter((k) => knownApplicable.has(k));
      tracker.pending = tracker.applicable.filter((k) => !isResolved(k));
      tracker.skippedDisabledCompleted = tracker.skippedDisabledCompleted.filter(
        (k) => tracker.applicable.includes(k) && !tracker.savedVerified.includes(k)
      );
    }

    tracker.sectionStatuses = buildSectionStatusMap(tracker);
    tracker.lastUpdatedAt = Date.now();
    return { tracker, inspection };
  }

  function evaluatePatientCompletionStatus(patientId, { activeSection = "unknown", transition = null, onMembersList = false } = {}) {
    const tracker = getOrInitSectionTracker(patientId);
    const saved = tracker.savedVerified || [];
    const skippedDisabled = tracker.skippedDisabledCompleted || [];
    const pending = tracker.pending || [];
    const failed = tracker.failed || [];

    if (failed.length > 0) {
      return {
        canComplete: false,
        reason: `Failed required section(s) remain: ${failed.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.`
      };
    }

    // Never mark Completed while ANY non-disabled applicable section is still pending!
    if (pending.length > 0) {
      return {
        canComplete: false,
        reason: `Remaining required section(s) still pending: ${pending.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.`
      };
    }

    // Never mark Completed if zero sections were resolved (saved or skipped-disabled)
    if (saved.length === 0 && skippedDisabled.length === 0) {
      return {
        canComplete: false,
        reason: "No screening sections have been saved and verified yet."
      };
    }

    const skippedSummary =
      skippedDisabled.length > 0
        ? ` (Skipped – Completed: ${skippedDisabled.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")})`
        : "";

    // Portal redirected back to NCD Members list AND all applicable sections are Completed or Skipped – Completed
    if (onMembersList || transition?.type === "returned_to_list") {
      return {
        canComplete: true,
        reason: `Portal redirected to NCD Members list after completing all applicable sections${skippedSummary}.`
      };
    }

    // If portal tabs were detected and EVERY applicable section is Completed or Skipped – Completed (0 pending, 0 failed)
    if (tracker.tabsDetected && tracker.applicable.length > 0) {
      return {
        canComplete: true,
        reason: `All ${tracker.applicable.length} applicable screening sections completed${skippedSummary}.`
      };
    }

    // Fallback when no tab bar exists: allow completion after saving the final COPD section with zero pending sections
    if (activeSection === "copd") {
      return {
        canComplete: true,
        reason: `Final COPD section saved and verified with no remaining pending sections${skippedSummary}.`
      };
    }

    return {
      canComplete: false,
      reason: "Waiting for portal confirmation that no further required sections remain."
    };
  }

  async function probeAndOpenSectionTab(targetKey, patientLabel, settings) {
    const targetName = SECTION_DISPLAY_NAMES[targetKey] || targetKey;
    checkAborted();
    await waitForLoadingClear(Math.max(8000, settings?.timings?.elementTimeoutMs || 10000));

    // Already on target section?
    if (detectActiveScreeningSection() === targetKey) {
      return { opened: true, disabled: false, reason: "" };
    }

    let liveInspect = inspectPortalScreeningSections();
    let tabInfo = liveInspect.tabByKey.get(targetKey);

    // Brief dynamic wait if tab isn't rendered yet (e.g. tab bar still hydrating)
    if (!tabInfo || !tabInfo.element) {
      const waitBudget = liveInspect.tabsDetected ? 400 : 1200;
      const foundTab = await waitForCondition(() => {
        if (hasActiveSpinner()) return null;
        const fresh = inspectPortalScreeningSections();
        const found = fresh.tabByKey.get(targetKey);
        return found && found.element ? found : null;
      }, waitBudget, `tab render for ${targetName}`).catch(() => null);
      tabInfo = foundTab;
    }

    if (!tabInfo || !tabInfo.element) {
      return {
        opened: false,
        disabled: true,
        alreadyCompleted: false,
        reason: `section "${targetName}" tab is not available on the portal`
      };
    }

    // If the portal already marks this tab as completed, never re-open, overwrite, or repeat Save & Continue
    if (tabInfo.isPortalCompleted && !tabInfo.isLoadingState) {
      return {
        opened: false,
        disabled: false,
        alreadyCompleted: true,
        reason: tabInfo.completedReason || "portal indicates section is already completed"
      };
    }

    // Distinguish temporary loading states from genuinely disabled tabs:
    // Wait briefly (via MutationObserver) and recheck before concluding it is genuinely disabled.
    if (tabInfo.isHardDisabled || tabInfo.isLoadingState) {
      if (tabInfo.isLoadingState || hasActiveSpinner()) {
        await waitForLoadingClear(Math.max(6000, settings?.timings?.elementTimeoutMs || 8000));
      }
      const recheckWaitMs = tabInfo.isLoadingState || hasActiveSpinner() ? 2200 : 450;
      const enabledTab = await waitForCondition(() => {
        if (hasActiveSpinner()) return null;
        const fresh = inspectPortalScreeningSections().tabByKey.get(targetKey);
        if (!fresh || !fresh.element) return null;
        return !fresh.isHardDisabled && !fresh.isLoadingState ? fresh : null;
      }, recheckWaitMs, `temporary disabled recheck for ${targetName}`).catch(() => null);

      if (enabledTab) {
        tabInfo = enabledTab;
        if (tabInfo.isPortalCompleted && !tabInfo.isLoadingState) {
          return {
            opened: false,
            disabled: false,
            alreadyCompleted: true,
            reason: tabInfo.completedReason || "portal indicates section is already completed"
          };
        }
      } else {
        const finalTab = inspectPortalScreeningSections().tabByKey.get(targetKey) || tabInfo;
        if (finalTab.isPortalCompleted && !finalTab.isLoadingState) {
          return {
            opened: false,
            disabled: false,
            alreadyCompleted: true,
            reason: finalTab.completedReason || "portal indicates section is already completed"
          };
        }
        // Genuinely disabled: DO NOT click, DO NOT force-enable, DO NOT remove CSS classes!
        return {
          opened: false,
          disabled: true,
          alreadyCompleted: false,
          reason: finalTab.disabledReason || "tab genuinely disabled"
        };
      }
    }

    // Tab is either fully enabled OR has ONLY a CSS class named "disabled" (no HTML disabled attr,
    // no aria-disabled="true", no pointer-events: none, no cursor: not-allowed).
    // If css-only, test a single normal portal click (never repeatedly attempt to open a disabled tab).
    const maxClickAttempts = tabInfo.hasDisabledClassOnly ? 1 : 2;
    for (let attempt = 1; attempt <= maxClickAttempts; attempt++) {
      checkAborted();
      const freshTab = inspectPortalScreeningSections().tabByKey.get(targetKey);
      if (!freshTab || !freshTab.element || freshTab.isHardDisabled) {
        return {
          opened: false,
          disabled: true,
          alreadyCompleted: false,
          reason: freshTab?.disabledReason || "tab became disabled before click"
        };
      }
      if (freshTab.isPortalCompleted && !freshTab.isLoadingState) {
        return {
          opened: false,
          disabled: false,
          alreadyCompleted: true,
          reason: freshTab.completedReason || "portal indicates section is already completed"
        };
      }

      await updateStatus({
        currentStage: targetName,
        currentField: "Section Tab",
        currentAction: `Opening pending section ${targetName} for ${patientLabel}`
      });

      if (attempt === 1) {
        triggerRealisticClick(freshTab.element);
      } else {
        try {
          freshTab.element.click();
        } catch (_) {
          triggerRealisticClick(freshTab.element);
        }
      }

      const switchWaitMs = freshTab.hasDisabledClassOnly
        ? 500
        : Math.min(4000, settings?.timings?.elementTimeoutMs || 4000);
      const switched = await waitForCondition(
        () => {
          if (hasActiveSpinner()) return null;
          return detectActiveScreeningSection() === targetKey ? true : null;
        },
        switchWaitMs,
        `navigation to section ${targetName}`
      ).catch(() => null);

      if (switched) {
        await waitForLoadingClear(Math.max(8000, settings?.timings?.elementTimeoutMs || 10000));
        return { opened: true, disabled: false, alreadyCompleted: false, reason: "" };
      }

      if (freshTab.hasDisabledClassOnly) {
        // Portal ignored normal click on a tab with disabled CSS class -> genuinely disabled in portal state!
        return {
          opened: false,
          disabled: true,
          alreadyCompleted: false,
          reason: "disabled CSS class (portal did not permit opening tab)"
        };
      }

      // Check whether the tab is actually disabled after click attempt
      const postClickTab = inspectPortalScreeningSections().tabByKey.get(targetKey);
      if (postClickTab?.isHardDisabled) {
        return {
          opened: false,
          disabled: true,
          alreadyCompleted: false,
          reason: postClickTab.disabledReason || "tab disabled by portal"
        };
      }
      if (attempt < maxClickAttempts) {
        await sleep(140);
      }
    }

    return {
      opened: false,
      disabled: false,
      alreadyCompleted: false,
      reason: `Portal did not switch to pending section "${targetName}" after normal click.`
    };
  }

  async function navigateToNextPendingSection(patientId, patientLabel, settings) {
    let liveActive = detectActiveScreeningSection();
    let { tracker } = refreshPatientSectionTracker(patientId, {
      activeSection: liveActive
    });

    // Dynamic portal-state rule: if the portal is ALREADY on an incomplete pending section, follow it directly!
    if (
      liveActive &&
      liveActive !== "unknown" &&
      tracker.pending.includes(liveActive) &&
      !tracker.savedVerified.includes(liveActive) &&
      !tracker.skippedDisabledCompleted.includes(liveActive)
    ) {
      return { navigated: true, allSectionsCompleted: false, targetKey: liveActive };
    }

    // Prioritize failed sections on Resume, then remaining pending sections in portal order
    // (excludes both savedVerified "Completed" and skippedDisabledCompleted "Skipped – Completed")
    const orderedCandidates = [
      ...tracker.failed.filter(
        (k) => !tracker.savedVerified.includes(k) && !tracker.skippedDisabledCompleted.includes(k)
      ),
      ...tracker.pending.filter(
        (k) =>
          !tracker.failed.includes(k) &&
          !tracker.savedVerified.includes(k) &&
          !tracker.skippedDisabledCompleted.includes(k)
      )
    ];

    if (orderedCandidates.length === 0) {
      return {
        navigated: false,
        allSectionsCompleted: tracker.pending.length === 0 && tracker.failed.length === 0,
        targetKey: null,
        reason: "No pending sections found."
      };
    }

    let lastNonDisabledError = null;

    for (const targetKey of orderedCandidates) {
      checkAborted();
      const targetName = SECTION_DISPLAY_NAMES[targetKey] || targetKey;
      const probe = await probeAndOpenSectionTab(targetKey, patientLabel, settings);

      if (probe.alreadyCompleted) {
        const updated = refreshPatientSectionTracker(patientId, {
          activeSection: detectActiveScreeningSection(),
          markSavedSection: targetKey,
          clearFailedSection: targetKey
        });
        tracker = updated.tracker;
        await reportSectionTrackerUpdate(patientId, serializeSectionTracker(tracker));
        await logEvent(
          "Section Already Completed",
          `${patientLabel}: Section "${targetName}" is already marked completed on the portal (${probe.reason}). Recorded as Completed without overwriting data.`,
          "info",
          patientLabel
        );
        continue;
      }

      if (probe.opened) {
        const postOpen = refreshPatientSectionTracker(patientId, { activeSection: targetKey });
        await reportSectionTrackerUpdate(patientId, serializeSectionTracker(postOpen.tracker));
        await logEvent(
          "Section Detection",
          `${patientLabel}: Continuing to next available section → ${targetName}.`,
          "info",
          patientLabel
        );
        return { navigated: true, allSectionsCompleted: false, targetKey };
      }

      if (probe.disabled) {
        // Genuinely disabled by portal -> record immediately as "Skipped – Completed" and continue!
        // Never pause, never repeatedly click, never display as Pending or Failed!
        const updated = refreshPatientSectionTracker(patientId, {
          activeSection: detectActiveScreeningSection(),
          markSkippedDisabledSection: { key: targetKey, reason: probe.reason }
        });
        tracker = updated.tracker;
        await reportSectionTrackerUpdate(patientId, serializeSectionTracker(tracker));
        await logEvent(
          "Section Skipped – Completed",
          `${patientLabel}: Section "${targetName}" is genuinely disabled by the portal (${probe.reason}). Recorded as Skipped – Completed and continuing with next available section.`,
          "info",
          patientLabel
        );
        continue;
      }

      lastNonDisabledError = { targetKey, reason: probe.reason };
    }

    tracker = refreshPatientSectionTracker(patientId, {
      activeSection: detectActiveScreeningSection()
    }).tracker;

    if (!lastNonDisabledError && tracker.pending.length === 0 && tracker.failed.length === 0) {
      return {
        navigated: false,
        allSectionsCompleted: true,
        targetKey: null,
        reason: "All applicable sections are Completed or Skipped – Completed."
      };
    }

    if (lastNonDisabledError) {
      return {
        navigated: false,
        allSectionsCompleted: false,
        targetKey: lastNonDisabledError.targetKey,
        reason: lastNonDisabledError.reason
      };
    }

    return {
      navigated: false,
      allSectionsCompleted: false,
      targetKey: tracker.pending[0] || null,
      reason: "Unable to navigate to remaining pending section."
    };
  }

  const DIABETES_RANDOM_LABELS = [
    "Random Blood Sugar (mg/dL)",
    "Random Blood Sugar",
    "Random Blood Glucose (mg/dL)",
    "Random Blood Glucose",
    "Random (mg/dL)",
    "RBS (mg/dL)",
    "Blood Sugar (Random)",
    "Blood Glucose (Random)",
    "Random",
    "RBS"
  ];

  function detectExplicitActiveTabSection() {
    // 1. Broad multi-framework active tab / stepper / pill / nav selectors (never rely on a single class)
    const activeTabs = document.querySelectorAll(
      ".nav-tabs .nav-link.active, .nav-pills .nav-link.active, [role='tab'][aria-selected='true'], [role='tab'].active, [role='tab'].selected, [role='tab'].is-active, .mat-tab-label-active, .mat-mdc-tab-active, .mat-step-header[aria-selected='true'], .mdc-tab--active, .p-tabview-selected, li.uib-tab.active > a, li.uib-tab.active, .nav-tabs > li.active > a, .nav-tabs > li.active, .nav-pills > li.active > a, .nav-pills > li.active, li.active > a, li.current > a, .nav-item.active, .active-tab, .tab-active, .selected-tab, .current-tab, .step.active, .step.current, .step-active, .wizard-step.active, .wizard-step.current, .stepper-item.active, .stepper-item.current, [aria-current='step'], [aria-current='page'], [data-active='true'], [data-selected='true'], .nav-link[aria-expanded='true']"
    );
    for (const tab of activeTabs) {
      if (!isVisible(tab) || isInsideExtensionDock(tab) || isInsidePortalModal(tab)) continue;
      if (tab.closest && tab.closest("form .form-group, table, tbody")) continue;
      const key = mapTextToSectionKey(tab.textContent);
      if (key) return key;
    }

    // 2. Active visible tab-pane linked via aria-labelledby / id / href / data-target to a section tab
    const activePanes = document.querySelectorAll(
      ".tab-pane.active, .tab-pane.show, .mat-tab-body-active, .p-tabview-panel:not([hidden]), [role='tabpanel']:not([hidden])"
    );
    for (const pane of activePanes) {
      if (!isVisible(pane) || isInsideExtensionDock(pane) || isInsidePortalModal(pane)) continue;
      const labelledBy = String(pane.getAttribute?.("aria-labelledby") || "").trim();
      if (labelledBy) {
        const labelEl = document.getElementById(labelledBy);
        if (labelEl) {
          const k = mapTextToSectionKey(labelEl.textContent);
          if (k) return k;
        }
      }
      const paneId = String(pane.id || "").trim();
      if (paneId) {
        const idKey = mapTextToSectionKey(paneId.replace(/[-_]+/g, " "));
        if (idKey) return idKey;
        try {
          const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(paneId) : paneId.replace(/"/g, '\\"');
          const linkedTab = document.querySelector(
            `[href="#${escapedId}"], [data-target="#${escapedId}"], [data-bs-target="#${escapedId}"], [aria-controls="${escapedId}"]`
          );
          if (linkedTab && !isInsideExtensionDock(linkedTab)) {
            const lk = mapTextToSectionKey(linkedTab.textContent);
            if (lk) return lk;
          }
        } catch (_) {}
      }
      const dataSec = String(pane.getAttribute?.("data-section") || pane.getAttribute?.("data-tab") || "").trim();
      if (dataSec) {
        const dk = mapTextToSectionKey(dataSec.replace(/[-_]+/g, " "));
        if (dk) return dk;
      }
    }

    // 3. Fallback to inspectPortalScreeningSections activeTabKey
    try {
      const insp = inspectPortalScreeningSections();
      if (insp?.activeTabKey && insp.activeTabKey !== "unknown") {
        return insp.activeTabKey;
      }
    } catch (_) {}

    return "unknown";
  }

  function isEditableInput(el) {
    return Boolean(el && !el.disabled && !el.readOnly && el.getAttribute("aria-readonly") !== "true");
  }

  function detectSectionByVisibleFormFields(scopeRoot) {
    const scope = scopeRoot || document;

    // Unique radio / dropdown / checkbox anchors across all 7 sections
    const coughRadio = findRadioGroupByLabel(
      ["Do you now have cough?", "Do you now have cough", "Cough for more than", "Shortness of breath"],
      scope
    );
    if (coughRadio) return "copd";

    const dyspnoeaCheck = readCurrentDropdownValue(["Severity of Dyspnoea", "Dyspnoea"], scope);
    if (dyspnoeaCheck?.found) return "copd";

    const cervicalRadio = findRadioGroupByLabel(
      [
        "Excessive Bleeding during periods?",
        "Excessive Bleeding during periods",
        "Foul smelling vaginal discharge?",
        "Foul smelling vaginal discharge",
        "Bleeding after intercourse",
        "Post-menopausal bleeding",
        "Visual Inspection with Acetic Acid"
      ],
      scope
    );
    if (cervicalRadio) return "cervical";

    const breastRadio = findRadioGroupByLabel(
      [
        "Lump in breast",
        "Blood stained discharge from nipple",
        "Change in shape and size of breast",
        "Nipple retraction",
        "Skin dimpling",
        "Swelling in armpit",
        "Breast Examination",
        "Any lump in breast"
      ],
      scope
    );
    if (breastRadio) return "breast";

    const oralRadio = findRadioGroupByLabel(
      [
        "Any issues in mouth?",
        "Any issues in mouth",
        "Difficulty in opening mouth",
        "Ulcer / growth in mouth",
        "White or red patch in mouth"
      ],
      scope
    );
    if (oralRadio) return "oral";

    const rbsInput = findTextInputByLabel(DIABETES_RANDOM_LABELS, scope);
    const fbsInput = findTextInputByLabel(["Fasting Blood Sugar", "Fasting Blood Glucose", "Fasting (mg/dL)", "FBS"], scope);
    const sysInput = findTextInputByLabel(["Systolic BP (mmHg)", "Systolic BP", "Systolic"], scope);
    const diaInput = findTextInputByLabel(["Diastolic BP (mmHg)", "Diastolic BP", "Diastolic"], scope);
    const hrInput = findTextInputByLabel(["Heart Rate (BPM)", "Heart Rate", "Pulse"], scope);
    const heightInput = findTextInputByLabel(["Height (in cms)", "Height (cm)", "Height"], scope);
    const weightInput = findTextInputByLabel(["Weight (in Kgs)", "Weight (kg)", "Weight"], scope);

    // Prefer editable anchor fields over read-only/disabled summary fields
    if ((isEditableInput(rbsInput) || isEditableInput(fbsInput)) && !isEditableInput(sysInput)) return "diabetes";
    if ((isEditableInput(sysInput) || isEditableInput(diaInput) || isEditableInput(hrInput)) && !isEditableInput(rbsInput)) {
      return "hypertension";
    }
    if ((isEditableInput(heightInput) || isEditableInput(weightInput)) && !isEditableInput(rbsInput) && !isEditableInput(sysInput)) {
      return "personal_history";
    }

    // Check Personal History medical history radio group if Height/Weight haven't rendered yet
    const medHistRadio = findRadioGroupByLabel(
      ["Ever Diagnosed for Hypertension", "Ever Diagnosed for Diabetes", "Ever Diagnosed for Heart Diseases"],
      scope
    );
    if (medHistRadio) return "personal_history";

    return {
      section: null,
      fallback: sysInput || diaInput ? "hypertension" : rbsInput || fbsInput ? "diabetes" : heightInput || weightInput ? "personal_history" : null
    };
  }

  function detectSectionByVisibleHeadings(scopeRoot) {
    const scope = scopeRoot || document;
    const headingSelector =
      "h1, h2, h3, h4, h5, h6, .card-title, .card-header, .section-title, .panel-title, .panel-heading, .form-title, .page-title, .sub-header, .accordion-button:not(.collapsed), legend, [class*='section-header' i], [class*='form-header' i]";
    const headings = scope.querySelectorAll(headingSelector);
    for (const h of headings) {
      if (!isVisible(h) || isInsideExtensionDock(h) || isInsidePortalModal(h) || isInsideNavChrome(h)) continue;
      // Ignore top patient summary headers that list multiple words unrelated to the active section
      const txt = normalizeText(h.textContent);
      if (!txt || txt.length > 90) continue;
      const key = mapTextToSectionKey(txt);
      if (key) return key;
    }
    return null;
  }

  function detectSectionByVisibleContainers() {
    if (typeof SECTION_CONFIGS !== "object" || !SECTION_CONFIGS) return null;
    for (const key of ALL_SCREENING_SECTIONS) {
      const cfg = SECTION_CONFIGS[key];
      if (!cfg?.containerSelectors?.length) continue;
      for (const sel of cfg.containerSelectors) {
        try {
          const nodes = document.querySelectorAll(sel);
          for (const node of nodes) {
            if (!isVisible(node) || isInsideExtensionDock(node) || isInsidePortalModal(node) || isInsideNavChrome(node)) {
              continue;
            }
            const hasFormContent = Boolean(
              node.tagName === "FORM" ||
                node.querySelector("input:not([type='hidden']), select, textarea, button, .btn, [role='radiogroup']")
            );
            if (hasFormContent) return key;
          }
        } catch (_) {}
      }
    }
    return null;
  }

  function detectSectionByUrlHint() {
    try {
      const u = new URL(window.location.href);
      const candidates = [
        u.searchParams.get("section"),
        u.searchParams.get("tab"),
        u.searchParams.get("activeTab"),
        u.searchParams.get("sectionCode"),
        (u.hash || "").replace(/^#\/?/, "")
      ].filter(Boolean);
      for (const raw of candidates) {
        const key = mapTextToSectionKey(String(raw).replace(/[-_]+/g, " "));
        if (key) return key;
      }
    } catch (_) {}
    return null;
  }

  function detectActiveScreeningSection() {
    // 1. Inspect explicit active tab / wizard step / linked active tab-pane indicators first
    const explicitTab = detectExplicitActiveTabSection();
    if (explicitTab !== "unknown") return explicitTab;

    // 2. Inspect unique visible EDITABLE form fields inside the active pane/form first
    const root = getActiveFormRoot();
    const rootFieldRes = detectSectionByVisibleFormFields(root);
    if (typeof rootFieldRes === "string") return rootFieldRes;

    // 3. Heading check inside active form root (disambiguates shared forms & Breast section)
    const rootHeading = detectSectionByVisibleHeadings(root);
    if (rootHeading) return rootHeading;

    // 4. Secondary document-wide pass if getActiveFormRoot() selected a sub-container or summary card
    let docFieldRes = rootFieldRes;
    if (root !== document) {
      docFieldRes = detectSectionByVisibleFormFields(document);
      if (typeof docFieldRes === "string") return docFieldRes;
      const docHeading = detectSectionByVisibleHeadings(document);
      if (docHeading) return docHeading;
    }

    // 5. Visible section component / named container check (Angular custom components, formGroupName, data-section)
    const containerMatch = detectSectionByVisibleContainers();
    if (containerMatch) return containerMatch;

    // 6. Visible-input fallback (including read-only/already-submitted forms so they are recognized as Completed)
    if (rootFieldRes?.fallback) return rootFieldRes.fallback;
    if (docFieldRes?.fallback) return docFieldRes.fallback;

    // 7. URL query/hash hint if portal exposes section state in route
    const urlHint = detectSectionByUrlHint();
    if (urlHint) return urlHint;

    return "unknown";
  }

  async function detectAndRecoverActiveScreeningSection(patientId, patientLabel, settings, resumeCheckpoint = null) {
    // Fast-path: return in 0ms if active section is already detectable and no spinner is blocking
    const immediate = detectActiveScreeningSection();
    if (immediate !== "unknown" && !hasActiveSpinner()) {
      return { section: immediate, recoveredBy: "immediate" };
    }

    // Ensure document readiness before retrying (never reload the page)
    if (document.readyState !== "complete") {
      await waitForDocumentDomReady(6000);
    }

    const baseTimeout = Math.max(8000, Math.min(20000, Number(settings?.timings?.elementTimeoutMs) || 12000));
    const maxAttempts = 3;
    const perAttemptBudget = Math.max(4000, Math.floor(baseTimeout / maxAttempts));

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      checkAborted();

      // Dismiss any blocking "Information for Patient" modal that might be hiding or delaying section activation
      try {
        await dismissAllInfoPatientModalsIfPresent("Section Detection", settings, patientLabel, { preSave: true });
      } catch (_) {}

      await waitForLoadingClear(Math.min(8000, settings?.timings?.saveTimeoutMs || 10000));

      if (isMembersListPage()) {
        return { section: "__members__", recoveredBy: "portal_returned_to_list" };
      }

      const detectedNow = detectActiveScreeningSection();
      if (detectedNow !== "unknown") {
        return { section: detectedNow, recoveredBy: attempt === 1 ? "after_load_clear" : `retry_${attempt}` };
      }

      await updateStatus({
        connectionMessage: attempt === 1 ? "Waiting for Screening Section..." : `Retrying Section Detection (${attempt}/${maxAttempts})...`,
        currentAction: `Waiting for active CHO Screening section for ${patientLabel} (attempt ${attempt}/${maxAttempts})`
      });

      const waited = await waitForCondition(
        () => {
          if (isMembersListPage()) return "__members__";
          if (hasBlockingOverlaySpinner()) return null;
          const sec = detectActiveScreeningSection();
          return sec !== "unknown" ? sec : null;
        },
        perAttemptBudget,
        `active CHO Screening section (attempt ${attempt}/${maxAttempts})`
      ).catch(() => null);

      if (waited === "__members__") {
        return { section: "__members__", recoveredBy: "portal_returned_to_list" };
      }
      if (waited && waited !== "unknown") {
        return { section: waited, recoveredBy: `observer_attempt_${attempt}` };
      }
    }

    // Recovery Phase (Requirement 3): Active section is still not marked active, so inspect visible portal tabs
    // and compare against saved patient progress + resume checkpoint to recover from the exact incomplete step!
    const liveInspection = inspectPortalScreeningSections();
    if (liveInspection.tabsDetected) {
      const { tracker } = refreshPatientSectionTracker(patientId, { activeSection: "unknown" });

      // Build ordered recovery candidates:
      // 1) Exact paused checkpoint section (if still incomplete & not disabled)
      // 2) Previously failed section(s)
      // 3) Remaining pending sections in portal order
      const candidateSet = new Set();
      const cpKey = resumeCheckpoint?.sectionKey;
      if (
        cpKey &&
        ALL_SCREENING_SECTIONS.includes(cpKey) &&
        !tracker.savedVerified.includes(cpKey) &&
        !tracker.skippedDisabledCompleted.includes(cpKey)
      ) {
        candidateSet.add(cpKey);
      }
      for (const fk of tracker.failed) {
        if (!tracker.savedVerified.includes(fk) && !tracker.skippedDisabledCompleted.includes(fk)) {
          candidateSet.add(fk);
        }
      }
      for (const pk of tracker.pending) {
        if (!tracker.savedVerified.includes(pk) && !tracker.skippedDisabledCompleted.includes(pk)) {
          candidateSet.add(pk);
        }
      }

      for (const targetKey of candidateSet) {
        checkAborted();
        const probe = await probeAndOpenSectionTab(targetKey, patientLabel, settings);
        if (probe.opened) {
          await logEvent(
            "Section Recovery",
            `${patientLabel}: Recovered active screening section → ${SECTION_DISPLAY_NAMES[targetKey] || targetKey} from portal state & saved progress.`,
            "info",
            patientLabel
          );
          return { section: targetKey, recoveredBy: "checkpoint_tab_recovery" };
        }
        if (probe.alreadyCompleted) {
          refreshPatientSectionTracker(patientId, { activeSection: "unknown", markSavedSection: targetKey, clearFailedSection: targetKey });
        } else if (probe.disabled) {
          refreshPatientSectionTracker(patientId, {
            activeSection: "unknown",
            markSkippedDisabledSection: { key: targetKey, reason: probe.reason }
          });
        }
      }

      const postRecovery = refreshPatientSectionTracker(patientId, { activeSection: detectActiveScreeningSection() });
      if (postRecovery.tracker.pending.length === 0 && postRecovery.tracker.failed.length === 0) {
        return { section: "__all_completed__", recoveredBy: "all_tabs_resolved" };
      }
    }

    return { section: "unknown", recoveredBy: "none" };
  }

  const PORTAL_MODAL_SELECTOR =
    ".modal.show, .modal.in, .modal[style*='display: block'], .modal[style*='display:block'], [uib-modal-window], [role='dialog'], [role='alertdialog'], .swal2-popup, .swal-modal, .sweet-alert, .mat-dialog-container, mat-dialog-container, .mdc-dialog--open, .cdk-overlay-pane, ngb-modal-window, .p-dialog, .ui-dialog, .bootbox";

  function detectVisibleModal(titlePattern) {
    const target = normalizeText(titlePattern).toLowerCase();
    const modals = document.querySelectorAll(PORTAL_MODAL_SELECTOR);
    for (const modal of modals) {
      if (!isVisible(modal) || isInsideExtensionDock(modal)) continue;
      const fullText = normalizeText(modal.innerText || modal.textContent);
      if (fullText.toLowerCase().includes(target)) {
        const parts = extractModalParts(modal, titlePattern);
        return {
          element: modal,
          title: parts.title || titlePattern,
          message: parts.bodyText || fullText,
          bodyText: parts.bodyText,
          fullText
        };
      }
    }
    return null;
  }

  function extractModalHeadingText(modal) {
    if (!modal) return "";
    const headerSelectors = [
      ".modal-title",
      ".modal-header h1",
      ".modal-header h2",
      ".modal-header h3",
      ".modal-header h4",
      ".modal-header h5",
      ".modal-header h6",
      ".swal2-title",
      ".swal-title",
      ".mat-dialog-title",
      ".mdc-dialog__title",
      ".p-dialog-title",
      ".ui-dialog-title",
      ".dialog-title",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      ".modal-header"
    ];
    for (const sel of headerSelectors) {
      const el = modal.querySelector?.(sel);
      if (!el || !isVisible(el)) continue;
      const cleaned = normalizeText(
        String(el.innerText || el.textContent || "").replace(/[\u00D7\u2715\u2716]/g, " ")
      );
      if (cleaned) return cleaned;
    }
    return "";
  }

  function hasDecisionDialogButtons(modalEl) {
    if (!modalEl) return false;
    let hasPositiveDecision = false;
    let hasNegativeDecision = false;
    for (const el of queryScopedModalControls(modalEl)) {
      if (isInsideExtensionDock(el) || !isVisible(el)) continue;
      const txt = normalizeText(el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || "").toLowerCase();
      if (/^(yes|confirm|proceed|continue|submit|save|refer|approve)$/i.test(txt)) {
        hasPositiveDecision = true;
      }
      if (/^(no|cancel|decline|reject|abort)$/i.test(txt) || el.matches?.(".swal2-cancel, .swal2-deny")) {
        hasNegativeDecision = true;
      }
    }
    return hasPositiveDecision && hasNegativeDecision;
  }

  function isInformationForPatientModalElement(modal, expectedTitle = "Information for Patient") {
    if (!modal || !isVisible(modal) || isInsideExtensionDock(modal)) return false;
    const expectedNorm = normalizeText(expectedTitle || "Information for Patient").toLowerCase();
    const heading = extractModalHeadingText(modal).toLowerCase();

    // STRICT HEADING VERIFICATION: Heading must specifically be "Information for Patient"
    if (!heading || !heading.includes(expectedNorm)) return false;

    // SAFETY: Never match confirmation, error, referral, or clinical decision dialogs
    if (/\b(confirm|confirmation|warning|error|alert|delete|referral|clinical decision)\b/i.test(heading)) {
      return false;
    }
    if (hasDecisionDialogButtons(modal)) {
      return false;
    }

    return true;
  }

  function detectInformationForPatientModal(titlePattern = "Information for Patient") {
    const expected = normalizeText(titlePattern || "Information for Patient");
    const expectedLower = expected.toLowerCase();

    // 1. Standard modal/dialog containers
    const candidates = Array.from(document.querySelectorAll(PORTAL_MODAL_SELECTOR));
    for (const modal of candidates) {
      if (!isInformationForPatientModalElement(modal, expected)) continue;
      const parts = extractModalParts(modal, expected);
      return {
        element: modal,
        title: extractModalHeadingText(modal) || parts.title || expected,
        message: parts.bodyText || parts.fullText,
        bodyText: parts.bodyText,
        fullText: parts.fullText
      };
    }

    // 2. Fallback: custom overlay div whose visible heading specifically equals/contains "Information for Patient"
    const headings = document.querySelectorAll("h1, h2, h3, h4, h5, h6, .modal-title, .dialog-title");
    for (const h of headings) {
      // Pre-filter on textContent (zero reflow) before calling isVisible() / innerText
      const quickTxt = String(h.textContent || "").toLowerCase();
      if (!quickTxt.includes(expectedLower)) continue;
      if (!isVisible(h) || isInsideExtensionDock(h)) continue;
      const txt = normalizeText(String(h.innerText || h.textContent || "").replace(/[\u00D7\u2715\u2716]/g, " ")).toLowerCase();
      if (!txt || !txt.includes(expectedLower)) continue;
      const modal =
        h.closest(".modal, [uib-modal-window], [role='dialog'], [role='alertdialog'], .modal-content, .modal-dialog, .mat-dialog-container, mat-dialog-container, .cdk-overlay-pane, .p-dialog, .ui-dialog, .popup, .dialog, .card") ||
        h.parentElement?.parentElement;
      if (!modal || modal === document.body || modal === document.documentElement) continue;
      if (!isInformationForPatientModalElement(modal, expected)) continue;
      const parts = extractModalParts(modal, expected);
      return {
        element: modal,
        title: extractModalHeadingText(modal) || parts.title || expected,
        message: parts.bodyText || parts.fullText,
        bodyText: parts.bodyText,
        fullText: parts.fullText
      };
    }

    return null;
  }

  function findInfoPatientDismissButton(modalEl) {
    if (!modalEl) return null;
    const controls = new Set(queryScopedModalControls(modalEl));
    for (const extra of modalEl.querySelectorAll(
      "button.close, .btn-close, [data-dismiss='modal'], [data-bs-dismiss='modal'], [aria-label*='close' i], [title*='close' i], .modal-footer button, .modal-footer a, .modal-header button"
    )) {
      controls.add(extra);
    }

    const forbidden = /\b(yes|no|confirm|save|submit|delete|cancel|refer|proceed|reject)\b/i;
    const scored = [];

    for (const el of controls) {
      if (isInsideExtensionDock(el) || !isVisible(el) || !isEnabled(el)) continue;
      const rawText = normalizeText(el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || "");
      const lowerText = rawText.toLowerCase();
      const aria = normalizeText(el.getAttribute?.("aria-label") || "").toLowerCase();
      const title = normalizeText(el.getAttribute?.("title") || "").toLowerCase();
      const cls = String(el.className || "").toLowerCase();
      const dismissAttr = el.getAttribute?.("data-dismiss") || el.getAttribute?.("data-bs-dismiss") || "";

      if (lowerText && forbidden.test(lowerText) && !/^(close|ok|okay|got it|done|dismiss)$/i.test(lowerText)) {
        continue;
      }

      let score = 0;
      if (/^(close|ok|okay|got it|done|dismiss|i understand|understand|acknowledge)$/i.test(lowerText)) {
        score = 100;
        if (lowerText === "close") score = 105;
        else if (lowerText === "ok" || lowerText === "okay" || lowerText === "got it") score = 102;
      } else if (/\b(close|got it|dismiss|understand|acknowledge)\b/i.test(lowerText)) {
        score = 88;
      } else if (dismissAttr.toLowerCase() === "modal") {
        score = 80;
      } else if (aria.includes("close") || title.includes("close") || aria.includes("dismiss")) {
        score = 76;
      } else if (
        cls.includes("btn-close") ||
        /\bclose\b/.test(cls) ||
        /^[\u00D7\u2715\u2716x]$/.test(lowerText)
      ) {
        score = 72;
      }

      if (score > 0) {
        if (el.closest?.(".modal-footer, .mat-dialog-actions, .p-dialog-footer, .swal2-actions")) {
          score += 6;
        }
        scored.push({ el, score, label: rawText || aria || title || "Close" });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.length > 0 ? scored[0] : null;
  }

  function hasBlockingInfoModalBackdrop() {
    if (hasVisiblePortalDialog()) return false;
    const backdrops = document.querySelectorAll(".modal-backdrop.show, .modal-backdrop.in, div.modal-backdrop");
    for (const bd of backdrops) {
      if (isVisible(bd) && !isInsideExtensionDock(bd)) return true;
    }
    return false;
  }

  function extractModalParts(modal, fallbackTitle = "") {
    const headerEl = modal.querySelector(
      ".modal-title, .modal-header h1, .modal-header h2, .modal-header h3, .modal-header h4, .modal-header h5, .swal2-title, .mat-dialog-title, .p-dialog-title, .ui-dialog-title"
    );
    const title = normalizeText(headerEl ? headerEl.innerText || headerEl.textContent : fallbackTitle);
    const bodyEl = modal.querySelector(
      ".modal-body, .swal2-html-container, .swal2-content, .mat-dialog-content, .p-dialog-content, .ui-dialog-content"
    );
    let bodyText = "";
    if (bodyEl) {
      bodyText = normalizeText(bodyEl.innerText || bodyEl.textContent);
    } else {
      const paragraphs = Array.from(modal.querySelectorAll("p, .confirm-message, .dialog-message, .message"))
        .filter((el) => isVisible(el) && !el.closest("button, a, .modal-footer, .swal2-actions, .mat-dialog-actions, .p-dialog-footer"))
        .map((el) => normalizeText(el.innerText || el.textContent))
        .filter(Boolean);
      bodyText = normalizeText(paragraphs.join(" "));
    }
    const fullText = normalizeText(modal.innerText || modal.textContent);
    if (!bodyText && fullText) {
      // Strip the header title so generic titles like "CONFIRM ACTION" cannot masquerade as body text
      let stripped = fullText;
      if (title) {
        stripped = stripped.replace(new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "").trim();
      }
      // Strip isolated trailing Yes / No / Cancel / OK button labels
      stripped = normalizeText(
        stripped.replace(/\b(yes|no|cancel|close|ok|okay|confirm|proceed)\b(\s+\b(yes|no|cancel|close|ok|okay|confirm|proceed)\b)*$/i, "")
      );
      bodyText = stripped;
    }
    return { title, bodyText, fullText };
  }

  function queryScopedModalControls(modalEl) {
    const selector =
      'button, input[type="button"], input[type="submit"], a.btn, a[role="button"], a[ng-click], [role="button"], [ng-click], .btn, .swal2-confirm, .mat-button, .mat-raised-button, .p-button';
    const results = [];
    const seen = new Set();
    const visitRoot = (root, scanShadow = false) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      for (const el of root.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
      if (scanShadow) {
        for (const host of root.querySelectorAll("*")) {
          if (host.shadowRoot) visitRoot(host.shadowRoot, true);
        }
      }
    };
    visitRoot(modalEl, false);
    if (results.length === 0) {
      visitRoot(modalEl, true);
    }
    return results;
  }

  function findConfirmationYesButton(modalEl) {
    if (!modalEl) return null;
    const negativeRegex = /^(no|cancel|close|dismiss|back|decline|reject|abort|stay|edit|skip|×|x)$/i;
    const candidates = [];

    for (const el of queryScopedModalControls(modalEl)) {
      if (isInsideExtensionDock(el) || !isVisible(el) || !isEnabled(el)) continue;
      if (el.matches(".swal2-cancel, .swal2-deny, .btn-close, .close")) continue;

      const rawText = normalizeText(
        el.tagName === "INPUT" ? el.value || el.getAttribute("aria-label") || "" : el.innerText || el.textContent || ""
      );
      const aria = normalizeText(el.getAttribute("aria-label") || "");
      const title = normalizeText(el.getAttribute("title") || "");
      const ngClick = normalizeText(el.getAttribute("ng-click") || el.getAttribute("data-ng-click") || "");
      const cls = String(el.className || "").toLowerCase();

      const lowerText = rawText.toLowerCase();
      if (lowerText && negativeRegex.test(lowerText)) continue;
      if (/\b(cancel|dismiss|close|reject|decline|abort|no)\b/i.test(lowerText) && !/\byes\b/i.test(lowerText)) continue;
      if (el.hasAttribute("data-dismiss") || el.hasAttribute("data-bs-dismiss")) {
        if (!/\b(yes|confirm|proceed)\b/i.test(lowerText)) continue;
      }

      let score = 0;
      if (lowerText === "yes") {
        score = 100;
      } else if (/^yes[\s,!\-]/i.test(lowerText) && /(save|continue|submit|proceed|confirm|ok)/i.test(lowerText)) {
        score = 94;
      } else if (/^yes\b/i.test(lowerText)) {
        score = 88;
      } else if (/^(confirm|confirm\s*&\s*continue|confirm\s+and\s+continue|confirm\s*&\s*save|confirm\s+and\s+save)$/i.test(lowerText)) {
        score = 82;
      } else if (/^(proceed|ok|okay)$/i.test(lowerText)) {
        score = 74;
      } else if (/^(yes|confirm)/i.test(aria) || /^(yes|confirm)/i.test(title)) {
        score = 70;
      } else if (cls.includes("swal2-confirm") || /\b(confirm|yes|ok|submit)\s*\(/i.test(ngClick)) {
        score = 66;
      }

      if (score > 0) {
        if (cls.includes("btn-primary") || cls.includes("btn-success") || cls.includes("swal2-confirm")) {
          score += 3;
        }
        candidates.push({ el, score, label: rawText || aria || title || "Yes" });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.length > 0 ? candidates[0].el : null;
  }

  function hasConfirmationNegativeButton(modalEl) {
    if (!modalEl) return false;
    for (const el of queryScopedModalControls(modalEl)) {
      if (isInsideExtensionDock(el) || !isVisible(el)) continue;
      const txt = normalizeText(
        el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || ""
      ).toLowerCase();
      if (/^(no|cancel|dismiss|close|decline|back)$/i.test(txt) || el.matches(".swal2-cancel, .swal2-deny")) {
        return true;
      }
    }
    return false;
  }

  function detectActiveConfirmationDialog(settings) {
    const confirmTitle = normalizeText(settings?.selectors?.confirmActionTitle || "CONFIRM ACTION");
    const infoTitle = normalizeText(settings?.selectors?.infoPatientTitle || "Information for Patient").toLowerCase();

    // 1. Primary check: configured CONFIRM ACTION title
    const byTitle = detectVisibleModal(confirmTitle);
    if (byTitle) return byTitle;

    // 2. Fallback check: any visible modal/dialog (excluding Information for Patient & extension dock)
    //    that asks for confirmation and exposes an enabled Yes/Confirm button
    const modals = document.querySelectorAll(PORTAL_MODAL_SELECTOR);
    for (const modal of modals) {
      if (!isVisible(modal) || isInsideExtensionDock(modal)) continue;
      if (isInformationForPatientModalElement(modal, settings?.selectors?.infoPatientTitle || "Information for Patient")) {
        continue;
      }
      const fullText = normalizeText(modal.innerText || modal.textContent);
      if (!fullText) continue;
      const lowerFull = fullText.toLowerCase();
      if (infoTitle && lowerFull.includes(infoTitle)) continue;

      const yesBtn = findConfirmationYesButton(modal);
      if (!yesBtn) continue;

      const hasNoBtn = hasConfirmationNegativeButton(modal);
      const hasConfirmLanguage = /\b(confirm|are you sure|do you want to|proceed|submit|save)\b/i.test(lowerFull);
      if (hasNoBtn || hasConfirmLanguage) {
        const parts = extractModalParts(modal, "Confirmation");
        return {
          element: modal,
          title: parts.title || "Confirmation",
          message: parts.bodyText || fullText,
          bodyText: parts.bodyText,
          fullText
        };
      }
    }
    return null;
  }

  function evaluateAutoConfirmationPolicy({ dialog, currentSectionKey, stageName, settings, patientId, submitContext = {} }) {
    const excelRow = submitContext.excelRow || null;
    const excelVerificationStatus = submitContext.excelVerificationStatus
      || (excelRow
        ? `Verified (Excel Row #${excelRow.rowNumber}${submitContext.preservedExisting ? "; existing portal values preserved" : ""})`
        : "Verified (Configured / Portal-preserved)");

    if (settings?.autoConfirmPortalDialogs === false) {
      return {
        approved: false,
        reason: "Automatic Portal Confirmation (Auto-YES) is disabled in Settings.",
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    if (!isScreeningPage()) {
      return {
        approved: false,
        reason: "Confirmation appeared outside an active eKavach screening page.",
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    if (!patientId || !currentSectionKey || !SECTION_DISPLAY_NAMES[currentSectionKey]) {
      return {
        approved: false,
        reason: "Current patient or screening section could not be verified.",
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    if (submitContext.fieldsVerified === false) {
      return {
        approved: false,
        reason: "Required screening fields did not complete Excel/pre-submit verification.",
        matchedPattern: "",
        excelVerificationStatus: "Unverified"
      };
    }

    const fieldCheck = verifySectionFieldsBeforeSubmit(currentSectionKey, submitContext.anchorElements || []);
    if (!fieldCheck.ok) {
      return {
        approved: false,
        reason: `Pre-confirmation field check failed: ${fieldCheck.reason}`,
        matchedPattern: "",
        excelVerificationStatus: "Field check failed"
      };
    }

    const activeValidationErr = findVisibleValidationMessage();
    if (activeValidationErr) {
      return {
        approved: false,
        reason: `Portal validation error is visible: ${activeValidationErr}`,
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    const activePortalErr = findVisibleErrorAlert();
    if (activePortalErr) {
      return {
        approved: false,
        reason: `Portal error alert is visible: ${activePortalErr}`,
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    const bodyToCheck = normalizeText(dialog?.bodyText || dialog?.message || "");
    const titleLower = normalizeText(dialog?.title || "").toLowerCase();
    const effectiveBody =
      bodyToCheck && bodyToCheck.toLowerCase() !== titleLower
        ? bodyToCheck
        : "";

    if (!effectiveBody) {
      return {
        approved: false,
        reason: "Confirmation dialog body text is empty or ambiguous; requires operator review.",
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    const inspectText = normalizeText(`${dialog?.title || ""} ${effectiveBody}`);
    if (BLOCKED_CONFIRMATION_REGEX.test(inspectText)) {
      return {
        approved: false,
        reason: "Confirmation dialog contains unexpected clinical decision, referral, mismatch, or destructive wording.",
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    const lowerBody = effectiveBody.toLowerCase();
    const patterns = getApprovedConfirmationPatterns(settings);
    const matchedPattern = patterns.find((p) => {
      const needle = normalizeText(p).toLowerCase();
      return needle.length >= 4 && lowerBody.includes(needle);
    });

    if (!matchedPattern) {
      return {
        approved: false,
        reason: `Confirmation text on ${stageName} did not match any approved routine screening confirmation phrase.`,
        matchedPattern: "",
        excelVerificationStatus
      };
    }

    return {
      approved: true,
      reason: `Verified Excel/portal state and matched approved phrase "${matchedPattern}"`,
      matchedPattern,
      excelVerificationStatus
    };
  }

  function findVisibleSuccessToast() {
    const nodes = document.querySelectorAll(
      ".toast-success, .alert-success, .p-toast-message-success, .swal2-icon-success, .ngx-toastr, .toast-message, .toast"
    );
    for (const node of nodes) {
      if (isVisible(node) && !isInsideExtensionDock(node)) {
        const txt = normalizeText(node.innerText);
        if (
          node.matches(".toast-success, .alert-success, .p-toast-message-success, .swal2-icon-success") ||
          /added successfully|saved successfully|details saved|successfully/i.test(txt)
        ) {
          return txt || "Saved successfully";
        }
      }
    }
    return null;
  }

  /* --------------------------------------------------------------------------
   * Section-Specific Configurations & Dynamic Readiness for All 7 Sections
   * -------------------------------------------------------------------------- */
  const SECTION_CONFIGS = {
    personal_history: {
      displayName: "Personal History",
      anchorInputLabels: [["Height (in cms)", "Height (cm)", "Height"], ["Weight (in Kgs)", "Weight (kg)", "Weight"]],
      anchorRadioLabels: [],
      containerSelectors: [
        "[id*='personal' i]",
        "[class*='personal-history' i]",
        "[class*='personal-exam' i]",
        "[data-section*='personal' i]",
        "app-personal-history",
        "app-ncd-personal-history"
      ]
    },
    hypertension: {
      displayName: "Hypertension",
      anchorInputLabels: [
        ["Systolic BP (mmHg)", "Systolic BP", "Systolic"],
        ["Diastolic BP (mmHg)", "Diastolic BP", "Diastolic"],
        ["Heart Rate (BPM)", "Heart Rate", "Pulse"]
      ],
      anchorRadioLabels: [],
      containerSelectors: [
        "[id*='hypertension' i]",
        "[class*='hypertension' i]",
        "[formgroupname*='hypertension' i]",
        "[data-section*='hypertension' i]",
        "app-hypertension",
        "app-ncd-hypertension",
        "app-hypertension-screening"
      ]
    },
    diabetes: {
      displayName: "Diabetes",
      anchorInputLabels: [DIABETES_RANDOM_LABELS],
      anchorRadioLabels: [],
      containerSelectors: [
        "[id*='diabetes' i]",
        "[class*='diabetes' i]",
        "[formgroupname*='diabetes' i]",
        "[data-section*='diabetes' i]",
        "app-diabetes",
        "app-ncd-diabetes",
        "app-diabetes-screening"
      ]
    },
    oral: {
      displayName: "Oral",
      anchorInputLabels: [],
      anchorRadioLabels: [["Any issues in mouth?", "Any issues in mouth", "issues in mouth"]],
      containerSelectors: [
        "[id*='oral' i]",
        "[class*='oral' i]",
        "[data-section*='oral' i]",
        "app-oral",
        "app-ncd-oral"
      ]
    },
    breast: {
      displayName: "Breast",
      anchorInputLabels: [],
      anchorRadioLabels: [],
      containerSelectors: [
        "[id*='breast' i]",
        "[class*='breast' i]",
        "[data-section*='breast' i]",
        "app-breast",
        "app-ncd-breast"
      ]
    },
    cervical: {
      displayName: "Cervical",
      anchorInputLabels: [],
      anchorRadioLabels: [
        ["Excessive Bleeding during periods?", "Excessive Bleeding during periods"],
        ["Foul smelling vaginal discharge?", "Foul smelling vaginal discharge"]
      ],
      containerSelectors: [
        "[id*='cervical' i]",
        "[class*='cervical' i]",
        "[data-section*='cervical' i]",
        "app-cervical",
        "app-ncd-cervical"
      ]
    },
    copd: {
      displayName: "COPD",
      anchorInputLabels: [],
      anchorRadioLabels: [
        ["Do you now have cough ?", "Do you now have cough?", "Do you now have cough", "Do you have cough?", "Do you have cough"]
      ],
      containerSelectors: [
        "[id*='copd' i]",
        "[class*='copd' i]",
        "[data-section*='copd' i]",
        "app-copd",
        "app-ncd-copd"
      ]
    }
  };

  async function waitForSectionFieldsReady(sectionKey, settings) {
    const cfg = SECTION_CONFIGS[sectionKey];
    const stageName = SECTION_DISPLAY_NAMES[sectionKey] || sectionKey;
    const timeoutMs = Math.max(22000, Math.min(35000, settings?.timings?.elementTimeoutMs || 25000));

    const hasExpectedAnchors = () => {
      if (hasActiveSpinner()) return false;
      if (!cfg) return true;
      const root = getActiveFormRoot(sectionKey);
      if (cfg.anchorInputLabels.length > 0) {
        const allInputsPresent = cfg.anchorInputLabels.every((patterns) => Boolean(findTextInputByLabel(patterns, root)));
        if (allInputsPresent) return true;
        if (root !== document) {
          return cfg.anchorInputLabels.every((patterns) => Boolean(findTextInputByLabel(patterns, document)));
        }
        return false;
      }
      if (cfg.anchorRadioLabels.length > 0) {
        const radioReady = cfg.anchorRadioLabels.some(
          (patterns) => Boolean(findRadioGroupByLabel(patterns, root) || findRadioGroupByLabel(patterns, document))
        );
        if (radioReady) return true;
        if (sectionKey === "copd") {
          return Boolean(
            readCurrentDropdownValue(["Severity of Dyspnoea", "Severity of Dyspnea", "Grade of Dyspnoea", "Dyspnoea", "Dyspnea"], root).found
          );
        }
        return false;
      }
      return Boolean(readCurrentDropdownValue(["Health Infrastructure", "Health Facility", "Facility"]).found);
    };

    const checkPortalShiftedSection = () => {
      const explicitTab = detectExplicitActiveTabSection();
      if (explicitTab !== "unknown" && explicitTab !== sectionKey) {
        return explicitTab;
      }
      return null;
    };

    // If portal already switched to another section (e.g. Personal History -> COPD), exit cleanly to follow it!
    const preShift = checkPortalShiftedSection();
    if (preShift) {
      throw Object.assign(
        new Error(`Portal active section is now ${SECTION_DISPLAY_NAMES[preShift] || preShift} (shifted from ${stageName}).`),
        { isSectionChange: true, fromSection: sectionKey, toSection: preShift }
      );
    }

    // Fast-path: return in 0ms when fields are already mounted and no spinner is active
    if (hasExpectedAnchors()) {
      return;
    }

    await updateStatus({ connectionMessage: "Waiting for Patient Data..." });
    await waitForLoadingClear(timeoutMs);
    const postLoadShift = checkPortalShiftedSection();
    if (postLoadShift) {
      throw Object.assign(
        new Error(`Portal active section is now ${SECTION_DISPLAY_NAMES[postLoadShift] || postLoadShift} (shifted from ${stageName}).`),
        { isSectionChange: true, fromSection: sectionKey, toSection: postLoadShift }
      );
    }
    if (cfg && !hasExpectedAnchors()) {
      const waitOutcome = await waitForCondition(
        () => {
          const shifted = checkPortalShiftedSection();
          if (shifted) return { __sectionChangedTo: shifted };
          return hasExpectedAnchors() ? { __ready: true } : null;
        },
        timeoutMs,
        `${stageName} form fields`
      ).catch(() => null);
      if (waitOutcome?.__sectionChangedTo) {
        throw Object.assign(
          new Error(`Portal active section is now ${SECTION_DISPLAY_NAMES[waitOutcome.__sectionChangedTo] || waitOutcome.__sectionChangedTo} (shifted from ${stageName}).`),
          { isSectionChange: true, fromSection: sectionKey, toSection: waitOutcome.__sectionChangedTo }
        );
      }
    }
    await updateStatus({ connectionMessage: "Automation Running..." });
  }

  /* --------------------------------------------------------------------------
   * Reusable Multi-Section "Save & Continue" Button Detection & Diagnostics
   * Works across Personal History, Hypertension, Diabetes, Oral, Breast, Cervical, COPD
   * -------------------------------------------------------------------------- */
  const CLICKABLE_SAVE_SELECTOR = [
    "button",
    "input[type='submit']",
    "input[type='button']",
    "a.btn",
    "a[role='button']",
    "a[ng-click]",
    "a[data-ng-click]",
    "[role='button']",
    "[ng-click]",
    "[data-ng-click]",
    "[data-action*='save' i]",
    ".btn",
    ".mat-raised-button",
    ".mat-flat-button",
    ".mat-stroked-button",
    ".mat-button",
    ".mdc-button",
    ".p-button",
    "span.btn",
    "div.btn",
    "[type='submit']"
  ].join(", ");

  const FOOTER_CONTAINER_SELECTOR = [
    ".card-footer",
    ".form-footer",
    ".footer-actions",
    ".action-footer",
    ".action-bar",
    ".action-buttons",
    ".button-bar",
    ".btn-toolbar",
    ".btn-group",
    ".wizard-footer",
    ".wizard-nav",
    ".step-footer",
    ".step-actions",
    ".step-nav",
    ".form-nav",
    ".sticky-footer",
    ".fixed-bottom",
    ".page-footer",
    ".bottom-bar",
    ".submit-bar",
    "footer",
    "nav.wizard-nav",
    "nav.step-actions",
    "[class*='footer' i]",
    "[class*='action' i]",
    "[class*='submit' i]"
  ].join(", ");

  const NEGATIVE_BUTTON_REGEX =
    /^(cancel|back|previous|prev|close|dismiss|reset|clear|delete|remove|logout|log out|sign out|print|export|download|examine|search|filter|view|edit|add|add new|create|no|ok|discard|skip|pause|stop|refresh)$/i;

  function normalizeButtonLabel(raw) {
    return String(raw || "")
      .replace(/&amp;/gi, "&")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[>»›→←✓✔✕✖*•|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function canonicalAndVariant(norm) {
    return norm.replace(/\s*&\s*/g, " and ").replace(/\s+/g, " ").trim();
  }

  function extractButtonSignals(el) {
    const rawInnerText = (() => {
      try {
        return el.innerText || "";
      } catch (_) {
        return "";
      }
    })();
    const rawTextContent = el.textContent || "";
    const rawValue = typeof el.value === "string" ? el.value : "";
    const ariaLabel = el.getAttribute("aria-label") || "";
    const title =
      el.getAttribute("title") ||
      el.getAttribute("data-original-title") ||
      el.getAttribute("data-bs-title") ||
      el.getAttribute("data-tooltip") ||
      "";
    const name = el.getAttribute("name") || "";
    const id = el.id || "";
    const type = (el.getAttribute("type") || "").toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    const formAttr = el.getAttribute("form") || "";
    const ngClick = el.getAttribute("ng-click") || el.getAttribute("data-ng-click") || "";
    const dataAction = el.getAttribute("data-action") || el.getAttribute("data-testid") || "";
    const className = (typeof el.className === "string" ? el.className : el.getAttribute("class") || "").trim();

    const primaryText = normalizeText(rawInnerText) || normalizeText(rawTextContent) || normalizeText(rawValue);
    const labelCandidates = [
      primaryText,
      normalizeText(rawTextContent),
      normalizeText(rawValue),
      normalizeText(ariaLabel),
      normalizeText(title)
    ]
      .map(normalizeButtonLabel)
      .filter(Boolean);

    const uniqueLabels = Array.from(new Set(labelCandidates));
    return {
      displayText: primaryText || normalizeText(ariaLabel) || normalizeText(title) || "(no text)",
      uniqueLabels,
      ariaLabel: normalizeText(ariaLabel),
      title: normalizeText(title),
      name,
      id,
      type,
      role,
      formAttr,
      ngClick,
      dataAction,
      className,
      tag: (el.tagName || "").toLowerCase()
    };
  }

  function describeContainer(el) {
    if (!el || el === document || el === document.body) return "document.body";
    const tag = (el.tagName || "").toLowerCase();
    const idPart = el.id ? `#${el.id}` : "";
    const clsRaw = typeof el.className === "string" ? el.className.trim() : "";
    const clsPart = clsRaw
      ? "." +
        clsRaw
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 3)
          .join(".")
      : "";
    return `${tag}${idPart}${clsPart}`;
  }

  function isElementInsideExcludedChrome(el, activeAnchors = []) {
    if (!el || !el.closest) return true;
    if (isInsideExtensionDock(el)) return true;
    if (
      el.closest(
        "header, nav.navbar, header nav, aside nav, .sidebar nav, .sidenav nav, nav[role='navigation'], nav.main-nav, nav.top-nav, .navbar, .topbar, .sidebar, .side-nav, .sidenav, aside, [role='tablist'], .nav-tabs, .nav-pills, thead"
      )
    ) {
      return true;
    }
    const tabPane = el.closest(".tab-pane");
    if (tabPane && isTabPaneHidden(tabPane)) {
      return true;
    }
    if (el.closest("[hidden], [aria-hidden='true'], .ng-hide")) return true;
    // Exclude buttons inside unrelated visible modals / dialogs (those are handled by detectVisibleModal),
    // UNLESS the current screening section's own form anchors live inside that dialog/drawer.
    const dialog = el.closest(".modal.show, .modal.in, [role='dialog'], .swal2-popup, .mat-dialog-container, ngb-modal-window, .p-dialog");
    if (dialog) {
      const hostsActiveForm = (activeAnchors || []).some((a) => a && a.isConnected && dialog.contains(a));
      if (!hostsActiveForm) return true;
    }
    return false;
  }

  function collectClickableCandidates(root) {
    const found = new Set();
    if (!root || typeof root.querySelectorAll !== "function") return [];

    const scanRoot = (node, scanShadow = false) => {
      try {
        const list = node.querySelectorAll(CLICKABLE_SAVE_SELECTOR);
        for (const el of list) {
          if (isInsideExtensionDock(el)) continue;
          const tag = (el.tagName || "").toLowerCase();
          // Skip broad non-button wrappers (e.g., <div ng-click="..."> wrapping entire cards or inner buttons)
          if (tag !== "button" && tag !== "input" && tag !== "a") {
            if (el.querySelector && el.querySelector("button, input[type='submit'], form")) continue;
            if ((el.textContent || "").length > 180) continue;
          }
          found.add(el);
        }
      } catch (_) {}

      // Traverse accessible same-origin iframes directly without scanning every DOM node
      try {
        for (const frame of node.querySelectorAll("iframe")) {
          try {
            const doc = frame.contentDocument;
            if (doc && doc.body) scanRoot(doc.body, scanShadow);
          } catch (_) {}
        }
      } catch (_) {}

      // Only run full Shadow DOM '*' scan as fallback if standard DOM + iframes found zero clickable candidates
      if (scanShadow) {
        try {
          for (const host of node.querySelectorAll("*")) {
            if (host.id === "nand-ekavach-operator-dock") continue;
            if (host.shadowRoot) {
              scanRoot(host.shadowRoot, true);
            }
          }
        } catch (_) {}
      }
    };

    scanRoot(root, false);
    if (found.size === 0) {
      scanRoot(root, true);
    }
    return Array.from(found);
  }

  function getLiveSectionAnchors(sectionKey, anchorElements = []) {
    const connected = (anchorElements || []).filter((a) => a && a.isConnected);
    if (connected.length > 0) return connected;
    const cfg = SECTION_CONFIGS[sectionKey];
    if (!cfg) return [];
    const root = getActiveFormRoot(sectionKey);
    const reacquired = [];
    for (const patterns of cfg.anchorInputLabels || []) {
      const inp = findTextInputByLabel(patterns, root) || findTextInputByLabel(patterns, document);
      if (inp && inp.isConnected) reacquired.push(inp);
    }
    for (const patterns of cfg.anchorRadioLabels || []) {
      const grp = findRadioGroupByLabel(patterns, root) || findRadioGroupByLabel(patterns, document);
      if (grp?.container && grp.container.isConnected) reacquired.push(grp.container);
    }
    return reacquired;
  }

  function belongsToDifferentSection(el, currentSectionKey, anchorElements = []) {
    if (!el || !el.closest) return false;
    const validAnchors = getLiveSectionAnchors(currentSectionKey, anchorElements);
    const closestForm = el.closest("form");
    if (closestForm) {
      // NEVER reject a form that holds the current section's live anchors or visible fields (handles shared wrapper <form>)
      if (validAnchors.some((a) => closestForm.contains(a))) return false;
      if (containerHasSectionAnchors(closestForm, currentSectionKey)) return false;

      // Check form attributes / headings to see if it explicitly belongs to a DIFFERENT section
      const formMeta = `${closestForm.id || ""} ${closestForm.getAttribute("name") || ""} ${closestForm.getAttribute("formgroupname") || ""} ${typeof closestForm.className === "string" ? closestForm.className : ""}`;
      const formSec = mapTextToSectionKey(formMeta);
      if (formSec && formSec !== currentSectionKey) return true;
      // If form contains ONLY another section's unique inputs (e.g., Height/Weight while on Diabetes)
      if (currentSectionKey !== "personal_history" && findTextInputByLabel(["Height (in cms)", "Weight (in Kgs)"], closestForm)) {
        return true;
      }
      if (currentSectionKey !== "hypertension" && findTextInputByLabel(["Systolic BP", "Diastolic BP"], closestForm)) {
        return true;
      }
      if (currentSectionKey !== "diabetes" && findTextInputByLabel(DIABETES_RANDOM_LABELS, closestForm)) {
        return true;
      }
      if (currentSectionKey !== "copd" && findRadioGroupByLabel(["Do you now have cough?"], closestForm)) {
        return true;
      }
      if (currentSectionKey !== "oral" && findRadioGroupByLabel(["Any issues in mouth?"], closestForm)) {
        return true;
      }
    }

    const sectionWrapper = el.closest("[data-section], .tab-pane, section");
    if (
      sectionWrapper &&
      !validAnchors.some((a) => sectionWrapper.contains(a)) &&
      !containerHasSectionAnchors(sectionWrapper, currentSectionKey)
    ) {
      const wrapAttr = `${sectionWrapper.id || ""} ${sectionWrapper.getAttribute("data-section") || ""} ${sectionWrapper.getAttribute("aria-label") || ""}`;
      const wrapSec = mapTextToSectionKey(wrapAttr);
      if (wrapSec && wrapSec !== currentSectionKey) return true;
    }

    return false;
  }

  function resolveSectionSearchScopes(sectionKey, anchorElements = []) {
    const validAnchors = getLiveSectionAnchors(sectionKey, anchorElements);
    let anchorForm = null;
    let sectionContainer = null;

    // 1. Anchor directly to the form & card/pane holding the fields we actually processed
    for (const a of validAnchors) {
      if (!anchorForm) {
        const f = a.closest && a.closest("form");
        if (f && isVisible(f) && !isInsideHeaderOrSidebarForm(f)) anchorForm = f;
      }
      if (!sectionContainer) {
        const c =
          a.closest &&
          a.closest(
            ".tab-pane, .mat-tab-body-active, .p-tabview-panel, [role='tabpanel'], .card, .panel, .section-card, .wizard-step, form"
          );
        if (c && isVisible(c) && !isInsideHeaderOrSidebarForm(c)) sectionContainer = c;
      }
    }

    if (!sectionContainer) {
      const activeRoot = getActiveFormRoot(sectionKey);
      sectionContainer = activeRoot !== document ? activeRoot : null;
    }
    if (!anchorForm && sectionContainer) {
      if (sectionContainer.tagName === "FORM") {
        anchorForm = sectionContainer;
      } else {
        const innerForm = sectionContainer.querySelector("form");
        if (innerForm && isVisible(innerForm) && !isInsideHeaderOrSidebarForm(innerForm)) {
          anchorForm = innerForm;
        }
      }
    }

    // 2. Collect related footer / action / navigation containers (inside OR sibling up to 3 ancestor levels!)
    const relatedFooters = new Set();
    const addFootersWithin = (container) => {
      if (!container || typeof container.querySelectorAll !== "function") return;
      try {
        for (const f of container.querySelectorAll(FOOTER_CONTAINER_SELECTOR)) {
          if (isVisible(f) && !isElementInsideExcludedChrome(f, validAnchors)) relatedFooters.add(f);
        }
      } catch (_) {}
    };

    const sibClickableSel = "button, input[type='submit'], input[type='button'], .btn, a[ng-click], a[data-ng-click], [ng-click], [data-ng-click]";
    const collectSiblingFooters = (node, maxSibHops = 3) => {
      if (!node) return;
      let sib = node.nextElementSibling;
      let hops = 0;
      while (sib && hops < maxSibHops) {
        if (isVisible(sib) && !isElementInsideExcludedChrome(sib, validAnchors)) {
          if (sib.matches && sib.matches(FOOTER_CONTAINER_SELECTOR)) {
            relatedFooters.add(sib);
          } else if (sib.querySelector && sib.querySelector(sibClickableSel)) {
            relatedFooters.add(sib);
          }
        }
        sib = sib.nextElementSibling;
        hops++;
      }
    };

    const isOuterPageShell = (el) =>
      !el ||
      el === document.body ||
      el === document.documentElement ||
      (el.matches && el.matches("main, .main-content, .content-wrapper, .page-content"));

    if (anchorForm) {
      addFootersWithin(anchorForm);
      if (anchorForm.parentElement && !isOuterPageShell(anchorForm.parentElement)) {
        addFootersWithin(anchorForm.parentElement);
      }
      collectSiblingFooters(anchorForm, 3);
    }
    if (sectionContainer) {
      addFootersWithin(sectionContainer);
      collectSiblingFooters(sectionContainer, 3);
      // Walk up to 3 enclosing card/wizard ancestors (e.g., .tab-pane -> .tab-content -> .card-body -> .card + sibling .card-footer/.button-row)
      let anc = sectionContainer.parentElement;
      let depth = 0;
      while (anc && depth < 3 && !isOuterPageShell(anc)) {
        addFootersWithin(anc);
        collectSiblingFooters(anc, 2);
        anc = anc.parentElement;
        depth++;
      }
    }

    // Also include sticky/fixed page-level screening footers
    for (const sticky of document.querySelectorAll(".sticky-footer, .fixed-bottom, .wizard-footer, .wizard-nav, .form-footer, .action-footer, .card-footer")) {
      if (isVisible(sticky) && !isElementInsideExcludedChrome(sticky, validAnchors)) {
        relatedFooters.add(sticky);
      }
    }

    // 3. External buttons linked via HTML form="<anchorForm.id>"
    const formLinkedButtons = [];
    if (anchorForm && anchorForm.id) {
      try {
        const linked = document.querySelectorAll(`button[form="${CSS.escape(anchorForm.id)}"], input[form="${CSS.escape(anchorForm.id)}"]`);
        for (const b of linked) {
          if (!isInsideExtensionDock(b)) formLinkedButtons.push(b);
        }
      } catch (_) {}
    }

    // 4. Main workspace scope
    const workspaceScope =
      document.querySelector("main, .main-content, .content-wrapper, .page-content") || document.body || document;

    // Anchor bottom Y coordinate for natural footer proximity scoring
    let anchorBottomY = 0;
    for (const a of validAnchors) {
      try {
        const r = a.getBoundingClientRect();
        if (r.bottom > anchorBottomY) anchorBottomY = r.bottom;
      } catch (_) {}
    }

    return {
      anchorForm,
      sectionContainer,
      relatedFooters: Array.from(relatedFooters),
      formLinkedButtons,
      workspaceScope,
      anchorBottomY
    };
  }

  function matchSaveButtonTier(signals, settings) {
    const configuredNorm = normalizeButtonLabel(settings?.selectors?.saveContinueText || "Save & Continue");
    const configuredCanon = canonicalAndVariant(configuredNorm);

    const tier1Exact = new Set(
      [
        configuredNorm,
        configuredCanon,
        "save & continue",
        "save and continue",
        "save & next",
        "save and next",
        "save continue",
        "save next",
        "save & proceed",
        "save and proceed",
        "submit & continue",
        "submit and continue",
        "submit & next",
        "submit and next"
      ].filter(Boolean)
    );

    const tier2Contains = [
      configuredNorm,
      configuredCanon,
      "save & continue",
      "save and continue",
      "save & next",
      "save and next",
      "save continue",
      "save next",
      "save & proceed",
      "save and proceed",
      "submit & continue",
      "submit and continue",
      "submit & next",
      "submit and next"
    ].filter(Boolean);

    const tier3ExactOrContains = [
      "save & submit",
      "save and submit",
      "save & finish",
      "save and finish",
      "save details",
      "save screening",
      "save examination",
      "save record",
      "next & save",
      "next and save",
      "continue & save",
      "continue and save"
    ];

    const tier4ScopedExact = new Set(["save", "submit", "continue", "next", "proceed", "finish"]);

    for (const lbl of signals.uniqueLabels) {
      if (NEGATIVE_BUTTON_REGEX.test(lbl)) {
        return { tier: 0, matchedText: "" };
      }
    }

    for (const lbl of signals.uniqueLabels) {
      const canon = canonicalAndVariant(lbl);
      if (tier1Exact.has(lbl) || tier1Exact.has(canon)) {
        return { tier: 1, matchedText: lbl };
      }
    }

    for (const lbl of signals.uniqueLabels) {
      const canon = canonicalAndVariant(lbl);
      if (tier2Contains.some((p) => lbl.includes(p) || canon.includes(p))) {
        return { tier: 2, matchedText: lbl };
      }
    }

    for (const lbl of signals.uniqueLabels) {
      const canon = canonicalAndVariant(lbl);
      if (tier3ExactOrContains.some((p) => lbl === p || canon === p || lbl.includes(p) || canon.includes(p))) {
        return { tier: 3, matchedText: lbl };
      }
    }

    // Check id/name/ng-click/data-action attributes for explicit saveAndContinue / saveSection markers
    const attrCombo = `${signals.id} ${signals.name} ${signals.ngClick || ""} ${signals.dataAction || ""}`.toLowerCase();
    const hasNegativeAttr = /\b(cancel|back|prev|previous|reset|clear|delete|remove|close|dismiss|skip)\b/i.test(attrCombo);
    if (!hasNegativeAttr) {
      if (
        /save[_-]?(and|&)?[_-]?(continue|next|proceed)|btn[_-]?save[_-]?continue|save(and|&)?(continue|next|diabetes|hypertension|personalhistory|oral|breast|cervical|copd|screening)\b/i.test(
          attrCombo
        )
      ) {
        return { tier: 2, matchedText: (signals.displayText && signals.displayText !== "(no text)") ? signals.displayText : attrCombo.trim() };
      }
    }

    for (const lbl of signals.uniqueLabels) {
      if (tier4ScopedExact.has(lbl)) {
        return { tier: 4, matchedText: lbl };
      }
    }

    if (!hasNegativeAttr && signals.ngClick && /\b(save|submit)\s*\(/i.test(signals.ngClick)) {
      return { tier: 4, matchedText: signals.ngClick.trim() };
    }

    return { tier: 0, matchedText: "" };
  }

  function evaluateSaveButtonCandidates(sectionKey, settings, anchorElements = []) {
    const validAnchors = getLiveSectionAnchors(sectionKey, anchorElements);
    const scopes = resolveSectionSearchScopes(sectionKey, validAnchors);
    const candidateMap = new Map();

    const addCandidate = (el, scopeName, scopeBonus) => {
      if (!el || !el.isConnected) return;
      if (isElementInsideExcludedChrome(el, validAnchors)) return;
      if (belongsToDifferentSection(el, sectionKey, validAnchors)) return;
      const prev = candidateMap.get(el);
      if (!prev || scopeBonus > prev.scopeBonus) {
        candidateMap.set(el, { el, scopeName, scopeBonus });
      }
    };

    if (scopes.anchorForm) {
      for (const el of collectClickableCandidates(scopes.anchorForm)) {
        addCandidate(el, "anchorForm", 260);
      }
    }
    for (const el of scopes.formLinkedButtons) {
      addCandidate(el, "formLinked", 250);
    }
    for (const footer of scopes.relatedFooters) {
      for (const el of collectClickableCandidates(footer)) {
        addCandidate(el, "relatedFooter", 210);
      }
    }
    if (scopes.sectionContainer) {
      for (const el of collectClickableCandidates(scopes.sectionContainer)) {
        addCandidate(el, "sectionContainer", 160);
      }
    }
    for (const el of collectClickableCandidates(scopes.workspaceScope)) {
      addCandidate(el, "workspace", 50);
    }
    // Final document-wide sweep (in case Angular portal/CDK footer mounts directly on document.body)
    if (scopes.workspaceScope !== document && scopes.workspaceScope !== document.body) {
      for (const el of collectClickableCandidates(document.body || document)) {
        addCandidate(el, "documentBody", 30);
      }
    }

    const enabledMatches = [];
    const disabledMatches = [];
    const hiddenMatches = [];

    for (const { el, scopeName, scopeBonus } of candidateMap.values()) {
      const signals = extractButtonSignals(el);
      const match = matchSaveButtonTier(signals, settings);
      if (match.tier === 0) continue;

      const isScopedToSection =
        scopeName === "anchorForm" ||
        scopeName === "formLinked" ||
        scopeName === "relatedFooter" ||
        scopeName === "sectionContainer";

      // Tier 4 generic labels ("Save", "Next", "Submit", "Continue") are ONLY allowed inside verified section scopes!
      if (match.tier === 4 && !isScopedToSection) {
        continue;
      }

      let score = scopeBonus;
      if (match.tier === 1) score += 1000;
      else if (match.tier === 2) score += 850;
      else if (match.tier === 3) score += 650;
      else if (match.tier === 4) score += 420;

      if (signals.type === "submit") score += 90;
      if (/\b(btn-primary|btn-success|btn-info|mat-primary|p-button-primary|bg-primary)\b/i.test(signals.className)) {
        score += 60;
      }
      if (signals.tag === "button" || (signals.tag === "input" && signals.type === "submit")) {
        score += 25;
      }

      const visible = isVisible(el);
      const disabledReason = getElementDisabledReason(el);
      const enabled = disabledReason === "";

      if (visible && scopes.anchorBottomY > 0) {
        try {
          const rect = el.getBoundingClientRect();
          if (rect.top >= scopes.anchorBottomY - 30) score += 45;
        } catch (_) {}
      }

      const item = {
        el,
        score,
        tier: match.tier,
        matchedText: match.matchedText,
        scopeName,
        visible,
        enabled,
        disabledReason,
        signals
      };

      if (visible && enabled) enabledMatches.push(item);
      else if (visible && !enabled) disabledMatches.push(item);
      else hiddenMatches.push(item);
    }

    const byScoreDesc = (a, b) => b.score - a.score;
    enabledMatches.sort(byScoreDesc);
    disabledMatches.sort(byScoreDesc);
    hiddenMatches.sort(byScoreDesc);

    return {
      scopes,
      bestEnabled: enabledMatches[0] || null,
      bestDisabled: disabledMatches[0] || null,
      bestHidden: hiddenMatches[0] || null,
      enabledCount: enabledMatches.length,
      disabledCount: disabledMatches.length,
      hiddenCount: hiddenMatches.length
    };
  }

  function collectSaveButtonDiagnostics(sectionKey, settings, anchorElements = [], meta = {}) {
    const stageName = SECTION_DISPLAY_NAMES[sectionKey] || sectionKey;
    const pid = extractPatientIdFromUrl();
    const pMeta = pid ? resolvedPatientMeta.get(pid) : null;
    const scopes = resolveSectionSearchScopes(sectionKey, anchorElements);
    const allCandidates = collectClickableCandidates(document.body || document);
    const visibleButtons = [];

    const validAnchors = getLiveSectionAnchors(sectionKey, anchorElements);
    for (const el of allCandidates) {
      if (!isVisible(el) || isInsideExtensionDock(el)) continue;
      const signals = extractButtonSignals(el);
      const disabledReason = getElementDisabledReason(el);
      const match = matchSaveButtonTier(signals, settings);
      const inForm = Boolean(scopes.anchorForm && scopes.anchorForm.contains(el));
      const inFooter = scopes.relatedFooters.some((f) => f.contains(el));
      const inSection = Boolean(scopes.sectionContainer && scopes.sectionContainer.contains(el));
      const containerEl =
        el.closest("form, .card-footer, .form-footer, .tab-pane, .card, footer, nav, header") || el.parentElement;

      visibleButtons.push({
        text: signals.displayText.slice(0, 80),
        tag: signals.tag,
        type: signals.type || "",
        id: signals.id || "",
        name: signals.name || "",
        ngClick: (signals.ngClick || "").slice(0, 80),
        ariaLabel: signals.ariaLabel || "",
        title: signals.title || "",
        className: signals.className.slice(0, 90),
        enabled: disabledReason === "",
        disabledReason: disabledReason || "",
        inActiveForm: inForm,
        inRelatedFooter: inFooter,
        inSectionContainer: inSection,
        excludedChrome: isElementInsideExcludedChrome(el, validAnchors),
        matchedTier: match.tier,
        container: describeContainer(containerEl)
      });
      if (visibleButtons.length >= 40) break;
    }

    const activeFormInfo = {
      anchorForm: scopes.anchorForm ? describeContainer(scopes.anchorForm) : "none",
      sectionContainer: scopes.sectionContainer ? describeContainer(scopes.sectionContainer) : "none",
      relatedFooters: scopes.relatedFooters.slice(0, 6).map(describeContainer),
      visibleInputsInForm: scopes.anchorForm
        ? Array.from(scopes.anchorForm.querySelectorAll("input, select, textarea")).filter(isVisible).length
        : 0,
      detectedActiveSection: SECTION_DISPLAY_NAMES[detectActiveScreeningSection()] || detectActiveScreeningSection()
    };

    const patientNumber = pMeta?.patientLabel || pMeta?.ekavachId || pid || "";
    const report = {
      timestamp: new Date().toISOString(),
      patientNumber,
      patientLabel: pMeta?.patientLabel || "",
      patientId: pid || "",
      ekavachId: pMeta?.ekavachId || "",
      sectionKey,
      sectionName: stageName,
      detectedActiveSection: activeFormInfo.detectedActiveSection,
      url: window.location.href,
      pageUrl: window.location.href,
      retryCount: meta.retryCount ?? 0,
      failureReason: meta.failureReason || "Unknown button detection failure",
      activeForm: activeFormInfo.anchorForm,
      footerContainers: activeFormInfo.relatedFooters,
      activeFormInfo,
      matchedDisabledButton: meta.bestDisabled
        ? {
            text: meta.bestDisabled.signals.displayText,
            disabledReason: meta.bestDisabled.disabledReason,
            scope: meta.bestDisabled.scopeName,
            container: describeContainer(meta.bestDisabled.el.parentElement)
          }
        : null,
      matchedHiddenButton: meta.bestHidden
        ? {
            text: meta.bestHidden.signals.displayText,
            scope: meta.bestHidden.scopeName,
            container: describeContainer(meta.bestHidden.el.parentElement)
          }
        : null,
      visibleButtons,
      availableVisibleButtons: visibleButtons
    };

    // Detailed DevTools Console Diagnostics
    try {
      console.groupCollapsed(
        `[NAND NCD Automation Diagnostics] ${stageName} Save & Continue failure (${report.patientLabel || pid || "Patient"}) — Retries: ${report.retryCount}`
      );
      console.error("Failure Reason:", report.failureReason);
      console.info("Section / URL:", {
        patientLabel: report.patientLabel,
        sectionName: report.sectionName,
        detectedActiveSection: activeFormInfo.detectedActiveSection,
        pageUrl: report.pageUrl,
        retryCount: report.retryCount
      });
      console.info("Active Form & Footer Containers:", activeFormInfo);
      if (report.matchedDisabledButton) console.warn("Matched Disabled Button:", report.matchedDisabledButton);
      if (report.matchedHiddenButton) console.warn("Matched Hidden Button:", report.matchedHiddenButton);
      if (visibleButtons.length > 0 && typeof console.table === "function") {
        console.table(
          visibleButtons.map((b) => ({
            text: b.text,
            tag: b.tag,
            type: b.type,
            enabled: b.enabled,
            disabledReason: b.disabledReason,
            inForm: b.inActiveForm,
            inFooter: b.inRelatedFooter,
            tier: b.matchedTier,
            container: b.container
          }))
        );
      } else {
        console.warn("Visible Buttons Found:", visibleButtons);
      }
      console.groupEnd();
    } catch (_) {}

    return report;
  }

  async function waitForSectionSaveButton(sectionKey, settings, anchorElements = []) {
    const stageName = SECTION_DISPLAY_NAMES[sectionKey] || sectionKey;
    const MAX_RETRIES = 5;
    const totalBudgetMs = Math.max(15000, Math.min(25000, settings?.timings?.elementTimeoutMs || 20000));
    const perRetryWaitMs = Math.max(2000, Math.floor(totalBudgetMs / MAX_RETRIES));

    let retryCount = 0;
    let lastEval = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      checkAborted();
      retryCount = attempt;

      await waitForLoadingClear(Math.min(5000, settings?.timings?.saveTimeoutMs || 10000));

      // Verify whether the portal's active section changed (e.g. auto-navigated from Personal History to COPD).
      // Treat the portal's actual active section as source of truth: NEVER click Save on the wrong section and NEVER pause!
      const explicitTabSection = detectExplicitActiveTabSection();
      const liveSection = detectActiveScreeningSection();
      const hasVisibleAnchors = getLiveSectionAnchors(sectionKey, anchorElements).some((a) => isVisible(a));
      const explicitMismatch = explicitTabSection !== "unknown" && explicitTabSection !== sectionKey;
      const fallbackMismatch = !hasVisibleAnchors && liveSection !== "unknown" && liveSection !== sectionKey;
      if (explicitMismatch || fallbackMismatch) {
        const shiftedTo = explicitMismatch ? explicitTabSection : liveSection;
        return {
          ok: false,
          code: "ACTIVE_SECTION_CHANGED",
          fromSection: sectionKey,
          toSection: shiftedTo,
          message: `Portal active section changed from ${stageName} to ${SECTION_DISPLAY_NAMES[shiftedTo] || shiftedTo} before Save & Continue.`
        };
      }

      // Observe DOM dynamically via MutationObserver for a visible & enabled Save & Continue button
      // (exit immediately if the portal switches active sections while waiting)
      const found = await waitForCondition(
        () => {
          if (hasBlockingOverlaySpinner()) return null;
          const liveTabNow = detectExplicitActiveTabSection();
          if (liveTabNow !== "unknown" && liveTabNow !== sectionKey) {
            return { __sectionChangedTo: liveTabNow };
          }
          const ev = evaluateSaveButtonCandidates(sectionKey, settings, anchorElements);
          lastEval = ev;
          if (ev.bestEnabled && ev.bestEnabled.el.isConnected) {
            return ev.bestEnabled;
          }
          return null;
        },
        perRetryWaitMs,
        `visible & enabled Save & Continue button on ${stageName} (attempt ${attempt}/${MAX_RETRIES})`
      ).catch(() => null);

      if (found?.__sectionChangedTo) {
        return {
          ok: false,
          code: "ACTIVE_SECTION_CHANGED",
          fromSection: sectionKey,
          toSection: found.__sectionChangedTo,
          message: `Portal active section changed from ${stageName} to ${SECTION_DISPLAY_NAMES[found.__sectionChangedTo] || found.__sectionChangedTo} while locating Save & Continue.`
        };
      }

      if (found && found.el && found.el.isConnected && isVisible(found.el) && isEnabled(found.el)) {
        return {
          ok: true,
          button: found.el,
          matchInfo: found,
          retryCount
        };
      }

      // Recovery between bounded retries: scroll form/section bottom into view (triggers lazy/sticky footers)
      if (attempt < MAX_RETRIES) {
        const scopes = resolveSectionSearchScopes(sectionKey, anchorElements);
        const scrollTarget = scopes.relatedFooters[0] || scopes.anchorForm || scopes.sectionContainer;
        if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
          try {
            scrollTarget.scrollIntoView({ behavior: "instant", block: "end" });
          } catch (_) {}
        }
        // Trigger blur on last anchor input in case Angular form validity updates on blur
        const lastAnchor = anchorElements.filter((a) => a && a.isConnected).slice(-1)[0];
        if (lastAnchor) {
          try {
            lastAnchor.dispatchEvent(new Event("blur", { bubbles: true }));
          } catch (_) {}
        }
      }
    }

    // Final evaluation snapshot after all retries
    lastEval = evaluateSaveButtonCandidates(sectionKey, settings, anchorElements);

    if (lastEval.bestDisabled) {
      const btnTxt = lastEval.bestDisabled.signals.displayText;
      const reason = `Found "${btnTxt}" button on ${stageName} (scope: ${lastEval.bestDisabled.scopeName}), but it remained disabled (${lastEval.bestDisabled.disabledReason}) after ${retryCount} retries. Mandatory portal fields may be incomplete or invalid.`;
      const diagnostics = collectSaveButtonDiagnostics(sectionKey, settings, anchorElements, {
        retryCount,
        failureReason: reason,
        bestDisabled: lastEval.bestDisabled,
        bestHidden: lastEval.bestHidden
      });
      return {
        ok: false,
        code: "SAVE_BUTTON_DISABLED",
        message: reason,
        diagnostics
      };
    }

    if (lastEval.bestHidden) {
      const btnTxt = lastEval.bestHidden.signals.displayText;
      const reason = `Found "${btnTxt}" button in DOM on ${stageName} (scope: ${lastEval.bestHidden.scopeName}), but it remained hidden/not visible after ${retryCount} retries.`;
      const diagnostics = collectSaveButtonDiagnostics(sectionKey, settings, anchorElements, {
        retryCount,
        failureReason: reason,
        bestHidden: lastEval.bestHidden
      });
      return {
        ok: false,
        code: "MISSING_SAVE_BUTTON",
        message: reason,
        diagnostics
      };
    }

    const visibleSummary = collectSaveButtonDiagnostics(sectionKey, settings, anchorElements, {
      retryCount,
      failureReason: `No visible Save & Continue button (Save & Continue / Save and Continue / Save & Next / section Save) was detected on ${stageName} after ${retryCount} dynamic retries.`
    });
    const visibleLabelsPreview = (visibleSummary.availableVisibleButtons || [])
      .filter((b) => !b.excludedChrome)
      .slice(0, 5)
      .map((b) => `"${b.text}"${b.enabled ? "" : " [disabled]"}`)
      .join(", ");

    const message = visibleLabelsPreview
      ? `No Save & Continue button matched on ${stageName} after ${retryCount} retries. Visible page buttons: ${visibleLabelsPreview}.`
      : `No visible Save & Continue button was found on ${stageName} after ${retryCount} retries (0 visible form/footer buttons detected).`;

    return {
      ok: false,
      code: "MISSING_SAVE_BUTTON",
      message,
      diagnostics: visibleSummary
    };
  }

  function extractControlDisplayLabel(el, formEl = null) {
    if (!el) return "Required Field";
    const id = el.getAttribute("id") || "";
    if (id) {
      const escapedId = id.replace(/["\\]/g, "\\$&");
      const rootForLabel = formEl || document;
      try {
        const directLabel = rootForLabel.querySelector(`label[for="${escapedId}"]`) || document.querySelector(`label[for="${escapedId}"]`);
        if (directLabel) {
          const t = normalizeText(directLabel.innerText);
          if (t && t.length >= 2 && t.length <= 120) return t;
        }
      } catch (_) {}
    }

    const fieldGroup = el.closest(".form-group, .form-field, .input-group, .question-row, .row, tr, td, fieldset");
    if (fieldGroup) {
      const lbls = fieldGroup.querySelectorAll("label, legend, .control-label, .col-form-label, .field-label, th");
      for (const lbl of lbls) {
        if (lbl.contains(el) && /^(radio|checkbox)$/i.test(String(el.type || ""))) continue;
        const t = normalizeText(lbl.innerText);
        if (t && t.length >= 2 && t.length <= 120 && !/^(yes|no|select|choose|n\/a|na)$/i.test(t)) {
          return t;
        }
      }
      if (fieldGroup.tagName === "TR") {
        const firstCell = fieldGroup.querySelector("td, th");
        if (firstCell && !firstCell.contains(el)) {
          const t = normalizeText(firstCell.innerText);
          if (t && t.length >= 2 && t.length <= 120) return t;
        }
      }
    }

    const attrFallback = normalizeText(
      el.getAttribute("aria-label") ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.getAttribute("name") ||
        el.getAttribute("ng-model") ||
        el.getAttribute("formcontrolname") ||
        id
    );
    if (attrFallback) {
      const cleaned = attrFallback.split(".").pop().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
      if (cleaned) return cleaned;
    }
    return el.tagName ? `${el.tagName.toLowerCase()} field` : "Required Field";
  }

  function isElementMarkedRequired(el) {
    if (!el) return false;
    if (el.required === true) return true;
    if (el.hasAttribute("required")) return true;
    const ngReq = String(el.getAttribute("ng-required") || "").trim().toLowerCase();
    if (ngReq && ngReq !== "false" && ngReq !== "0") return true;
    if (el.getAttribute("aria-required") === "true") return true;
    if (el.classList && el.classList.contains("ng-invalid-required")) return true;
    return false;
  }

  function extractNgInvalidClasses(el) {
    if (!el || !el.classList) return [];
    const classes = [];
    for (const cls of Array.from(el.classList)) {
      if (/^ng-invalid(?:-.+)?$/i.test(cls)) {
        classes.push(cls);
      }
    }
    return classes;
  }

  function inspectActiveFormValidationState(sectionKey, anchorElements = []) {
    const scopes = resolveSectionSearchScopes(sectionKey, anchorElements);
    let formEl = scopes.anchorForm || null;

    if (!formEl && sectionKey === "personal_history") {
      const phForms = Array.from(
        document.querySelectorAll("form#personalHistoryForm, form[name='personalHistoryForm'], form[id*='personalHistory' i]")
      ).filter((f) => isVisible(f) && !isInsideExtensionDock(f));
      if (phForms.length > 0) formEl = phForms[0];
    }

    if (!formEl) {
      const activeRoot = getActiveFormRoot(sectionKey);
      if (activeRoot && activeRoot !== document) {
        if (activeRoot.tagName === "FORM") {
          formEl = activeRoot;
        } else {
          const innerForm = Array.from(activeRoot.querySelectorAll("form")).find((f) => isVisible(f) && !isInsideExtensionDock(f));
          formEl = innerForm || activeRoot;
        }
      }
    }

    const formInvalidClasses = formEl ? extractNgInvalidClasses(formEl) : [];
    const isFormNgInvalid = Boolean(formEl && formEl.classList && formEl.classList.contains("ng-invalid"));
    const isFormNgInvalidRequired = Boolean(formEl && formEl.classList && formEl.classList.contains("ng-invalid-required"));
    const isFormSubmitted = Boolean(formEl && formEl.classList && formEl.classList.contains("ng-submitted"));
    const formDescriptor = formEl ? describeContainer(formEl) : "none";

    const invalidFields = [];
    const seenRadioGroups = new Set();
    const seenControls = new Set();

    const pushInvalidField = (entry) => {
      if (!entry) return;
      const key = `${(entry.label || "").toLowerCase()}|${entry.controlName || ""}|${entry.type || ""}`;
      if (seenControls.has(key)) return;
      seenControls.add(key);
      invalidFields.push(entry);
    };

    const scanScope = formEl || document;
    const rawControls = Array.from(
      scanScope.querySelectorAll(
        "input:not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset']), select, textarea, ng-select, .ui-select-container, [ng-model], [formcontrolname]"
      )
    ).filter((el) => !isInsideExtensionDock(el));

    const inspectControlList = (controls, requireVisible) => {
      for (const el of controls) {
        if (el === formEl) continue;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
        const tag = String(el.tagName || "").toUpperCase();
        let visible = isVisible(el);
        if (!visible && tag === "SELECT") {
          const widgetHost = el.closest(".form-group, .form-field, .input-group, .col, [class*='col-']") || el.parentElement;
          const visibleCompanion =
            (el.nextElementSibling &&
              el.nextElementSibling.matches?.(".chosen-container, .select2-container, .bootstrap-select") &&
              isVisible(el.nextElementSibling)) ||
            Boolean(
              widgetHost &&
                widgetHost.querySelector?.(".chosen-container, .select2-container, .bootstrap-select") &&
                isVisible(widgetHost.querySelector(".chosen-container, .select2-container, .bootstrap-select"))
            );
          if (visibleCompanion) visible = true;
        }
        if (requireVisible && !visible) continue;

        const inputType = tag === "INPUT" ? String(el.type || "text").toLowerCase() : tag.toLowerCase();

        if (inputType === "radio") {
          const rName = String(el.getAttribute("name") || "").trim();
          const groupContainer = el.closest(".form-group, .question-row, .row, tr, fieldset") || el.parentElement;
          const groupKey = rName ? `name:${rName}` : groupContainer ? `dom:${extractControlDisplayLabel(el, formEl)}` : `el:${invalidFields.length}`;
          if (seenRadioGroups.has(groupKey)) continue;
          seenRadioGroups.add(groupKey);

          let groupRadios = [];
          if (rName) {
            const escName = rName.replace(/["\\]/g, "\\$&");
            groupRadios = Array.from(scanScope.querySelectorAll(`input[type="radio"][name="${escName}"]`)).filter(
              (r) => !r.disabled && (!requireVisible || isVisible(r))
            );
          } else if (groupContainer) {
            groupRadios = Array.from(groupContainer.querySelectorAll('input[type="radio"]')).filter(
              (r) => !r.disabled && (!requireVisible || isVisible(r))
            );
          } else {
            groupRadios = [el];
          }

          const anyChecked = groupRadios.some((r) => r.checked);
          const anyRequired = groupRadios.some((r) => isElementMarkedRequired(r));
          const ngInvalidCls = Array.from(new Set(groupRadios.flatMap((r) => extractNgInvalidClasses(r))));
          const hasNgInvalid = ngInvalidCls.length > 0;

          if ((anyRequired && !anyChecked) || (hasNgInvalid && !anyChecked) || ngInvalidCls.includes("ng-invalid-required")) {
            const reasons = [];
            if (!anyChecked && (anyRequired || ngInvalidCls.includes("ng-invalid-required"))) {
              reasons.push("required option not selected");
            }
            if (ngInvalidCls.length) reasons.push(ngInvalidCls.join(", "));
            const inlineMsg = groupContainer ? findVisibleValidationMessage(groupContainer) : null;
            if (inlineMsg) reasons.push(inlineMsg);
            pushInvalidField({
              label: extractControlDisplayLabel(groupRadios[0] || el, formEl),
              type: "radio",
              controlName: rName || el.getAttribute("ng-model") || "",
              ngModel: el.getAttribute("ng-model") || "",
              rawValue: "",
              reasons,
              validationMessage: inlineMsg || "",
              element: groupRadios[0] || el,
              visible
            });
          }
          continue;
        }

        const ngInvalidCls = extractNgInvalidClasses(el);
        const isRequired = isElementMarkedRequired(el);
        const validity = el.validity || null;
        const reasons = [];

        if (tag === "SELECT") {
          const rawVal = String(el.value || "").trim();
          const selectedOpt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
          const selectedTxt = normalizeText(selectedOpt?.textContent || "").toLowerCase();
          const isPlaceholder =
            !rawVal ||
            rawVal === "?" ||
            /^\?\s*undefined/i.test(rawVal) ||
            /^(?:select|--\s*select\s*--|choose|--\s*choose\s*--|please select)$/i.test(selectedTxt);
          if ((isRequired && isPlaceholder) || ngInvalidCls.includes("ng-invalid-required")) {
            reasons.push("required dropdown option not selected");
          }
          if (ngInvalidCls.length) reasons.push(ngInvalidCls.join(", "));
        } else if (tag === "INPUT" || tag === "TEXTAREA") {
          const rawVal = String(el.value || "").trim();
          if (inputType === "checkbox") {
            if ((isRequired && !el.checked) || ngInvalidCls.includes("ng-invalid-required")) {
              reasons.push("required checkbox not checked");
            }
          } else {
            if ((isRequired && !rawVal) || ngInvalidCls.includes("ng-invalid-required") || validity?.valueMissing) {
              reasons.push("required field is empty");
            }
            if (ngInvalidCls.includes("ng-invalid-min") || validity?.rangeUnderflow) {
              reasons.push(`below minimum allowed value${el.min ? ` (min ${el.min})` : ""}`);
            }
            if (ngInvalidCls.includes("ng-invalid-max") || validity?.rangeOverflow) {
              reasons.push(`above maximum allowed value${el.max ? ` (max ${el.max})` : ""}`);
            }
            if (ngInvalidCls.includes("ng-invalid-pattern") || validity?.patternMismatch) {
              reasons.push("value does not match required format");
            }
            if (ngInvalidCls.includes("ng-invalid-number") || ngInvalidCls.includes("ng-invalid-parse") || validity?.badInput) {
              reasons.push("invalid numeric value");
            }
          }
          if (ngInvalidCls.length && reasons.length === 0) {
            reasons.push(ngInvalidCls.join(", "));
          }
        } else {
          // Custom control (ng-select, ui-select, directive with ng-model)
          if (ngInvalidCls.length > 0) {
            reasons.push(ngInvalidCls.includes("ng-invalid-required") ? "required selection missing" : ngInvalidCls.join(", "));
          }
        }

        if (reasons.length > 0) {
          const groupContainer = el.closest(".form-group, .form-field, .row, tr, td");
          const inlineMsg = groupContainer ? findVisibleValidationMessage(groupContainer) : null;
          if (inlineMsg && !reasons.includes(inlineMsg)) reasons.push(inlineMsg);
          pushInvalidField({
            label: extractControlDisplayLabel(el, formEl),
            type: inputType,
            controlName: el.getAttribute("name") || el.getAttribute("id") || el.getAttribute("ng-model") || "",
            ngModel: el.getAttribute("ng-model") || "",
            rawValue: tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" ? String(el.value || "").trim() : "",
            reasons,
            validationMessage: inlineMsg || "",
            element: el,
            visible
          });
        }
      }
    };

    // First scan visible controls
    inspectControlList(rawControls, true);

    // If the Angular <form> itself is marked ng-invalid but no visible control matched (e.g., hidden/offscreen ng-model),
    // inspect all controls inside the form so the exact Angular invalid control is surfaced!
    if (isFormNgInvalid && invalidFields.length === 0 && formEl) {
      const hiddenInvalid = Array.from(
        formEl.querySelectorAll(".ng-invalid, .ng-invalid-required, [required]:invalid")
      ).filter((el) => el !== formEl && !isInsideExtensionDock(el));
      inspectControlList(hiddenInvalid, false);
    }

    const visibleValidationMessage = findVisibleValidationMessage(formEl || document);
    const hasErrors = Boolean(isFormNgInvalid || invalidFields.length > 0 || visibleValidationMessage);
    const primaryField = invalidFields[0]?.label || "";

    let summary = "";
    if (invalidFields.length > 0) {
      const detailList = invalidFields
        .slice(0, 4)
        .map((f) => `${f.label} (${f.reasons.slice(0, 2).join("; ")})`)
        .join("; ");
      summary = `Invalid or missing required field(s): ${detailList}`;
    } else if (visibleValidationMessage) {
      summary = `Portal validation error: ${visibleValidationMessage}`;
    } else if (isFormNgInvalid) {
      summary = `Active form (${formDescriptor}) failed Angular validation (${formInvalidClasses.join(", ") || "ng-invalid"}).`;
    }

    return {
      formEl,
      formDescriptor,
      isFormNgInvalid,
      isFormNgInvalidRequired,
      isFormSubmitted,
      formInvalidClasses,
      invalidFields,
      visibleValidationMessage,
      hasErrors,
      primaryField,
      summary
    };
  }

  function verifySectionFieldsBeforeSubmit(sectionKey, anchorElements = []) {
    const validAnchors = anchorElements.filter((a) => a && a.isConnected);
    if (sectionKey === "hypertension") {
      const root = getActiveFormRoot("hypertension");
      const sys = validAnchors[0] || findTextInputByLabel(["Systolic BP (mmHg)", "Systolic BP", "Systolic"], root);
      const dia = validAnchors[1] || findTextInputByLabel(["Diastolic BP (mmHg)", "Diastolic BP", "Diastolic"], root);
      const hr = validAnchors[2] || findTextInputByLabel(["Heart Rate (BPM)", "Heart Rate", "Pulse"], root);
      const missing = [];
      if (!sys || !String(sys.value || "").trim()) missing.push("Systolic BP");
      if (!dia || !String(dia.value || "").trim()) missing.push("Diastolic BP");
      if (!hr || !String(hr.value || "").trim()) missing.push("Heart Rate");
      if (missing.length > 0) {
        return { ok: false, reason: `Required Hypertension field(s) are empty before Save & Continue: ${missing.join(", ")}.` };
      }
    } else if (sectionKey === "personal_history") {
      const root = getActiveFormRoot("personal_history");
      const h = validAnchors[0] || findTextInputByLabel(["Height (in cms)", "Height (cm)", "Height"], root);
      const w = validAnchors[1] || findTextInputByLabel(["Weight (in Kgs)", "Weight (kg)", "Weight"], root);
      const missing = [];
      if (!h || !String(h.value || "").trim()) missing.push("Height");
      if (!w || !String(w.value || "").trim()) missing.push("Weight");
      if (missing.length > 0) {
        return { ok: false, reason: `Required Personal History field(s) are empty before Save & Continue: ${missing.join(", ")}.` };
      }
    } else if (sectionKey === "diabetes") {
      const root = getActiveFormRoot("diabetes");
      const rbs =
        validAnchors[0] ||
        findTextInputByLabel(DIABETES_RANDOM_LABELS, root) ||
        findTextInputByLabel(DIABETES_RANDOM_LABELS, document);
      if (!rbs || !String(rbs.value || "").trim()) {
        return { ok: false, reason: "Required Random Blood Sugar field is empty before Save & Continue." };
      }
    }
    return { ok: true };
  }

  /* --------------------------------------------------------------------------
   * Robust Save & Continue Handling (Reusable Across All 7 Screening Sections)
   * - Pre-click verification (active section, workflow scope, Angular form validity, fields valid)
   * - Single-submit lock (prevents duplicate clicks) + stale-element recovery
   * - MutationObserver real save confirmation & transition detection (including unlocked next-section tab)
   * - Never marks saved on timeout; re-verifies portal state before reporting timeout!
   * -------------------------------------------------------------------------- */
  async function clickSaveAndInspectTransition(currentSectionKey, settings, patientId, anchorElements = [], submitContext = {}) {
    const stageName = SECTION_DISPLAY_NAMES[currentSectionKey] || currentSectionKey;
    const patientMeta = resolvedPatientMeta.get(patientId) || {};
    const patientNumber =
      patientMeta.patientLabel ||
      (patientMeta.seqIndex ? `Patient ${patientMeta.seqIndex}` : "") ||
      patientMeta.ekavachId ||
      patientId;
    const ekavachId = patientMeta.ekavachId || "";
    const excelRow = submitContext.excelRow || null;
    const defaultExcelStatus =
      submitContext.excelVerificationStatus ||
      (excelRow
        ? `Verified (Excel Row #${excelRow.rowNumber}${submitContext.preservedExisting ? "; portal values preserved" : ""})`
        : "Verified (Configured / Portal-preserved)");

    // Step 0: Check whether the portal already switched active sections (e.g. Personal History -> COPD)
    // OR already marked this section completed before touching Save & Continue (prevents duplicate submission!).
    const initialExplicitSection = detectExplicitActiveTabSection();
    const initialLiveSection = detectActiveScreeningSection();
    const initialAnchorsVisible = getLiveSectionAnchors(currentSectionKey, anchorElements).some((a) => isVisible(a));
    if (
      (initialExplicitSection !== "unknown" && initialExplicitSection !== currentSectionKey) ||
      (!initialAnchorsVisible && initialLiveSection !== "unknown" && initialLiveSection !== currentSectionKey)
    ) {
      const targetSec =
        initialExplicitSection !== "unknown" && initialExplicitSection !== currentSectionKey
          ? initialExplicitSection
          : initialLiveSection;
      return {
        type: "active_section_changed",
        fromSection: currentSectionKey,
        toSection: targetSec,
        text: `Portal active section changed from ${stageName} to ${SECTION_DISPLAY_NAMES[targetSec] || targetSec}`
      };
    }

    const alreadyCompletedPreSave = isCurrentSectionAlreadyCompletedOnPortal(currentSectionKey);
    if (alreadyCompletedPreSave.completed) {
      return {
        type: "already_completed",
        text: `Already completed on portal (${alreadyCompletedPreSave.reason})`
      };
    }

    // Dismiss any blocking informational "Information for Patient" popup before touching Save & Continue
    const preSaveInfoModal = detectInformationForPatientModal(
      settings?.selectors?.infoPatientTitle || "Information for Patient"
    );
    if (preSaveInfoModal) {
      await handleInfoPatientModal(preSaveInfoModal, stageName, settings, patientId, { preSave: true });
    }

    recordLiveCheckpoint(patientId, {
      sectionKey: currentSectionKey,
      sectionLabel: stageName,
      field: "Save & Continue",
      action: `Saving ${stageName} for ${patientNumber}`
    });

    // Step 1: Verify required fields are filled before searching/clicking Save & Continue
    const fieldCheck = verifySectionFieldsBeforeSubmit(currentSectionKey, anchorElements);
    if (!fieldCheck.ok) {
      throw Object.assign(new Error(fieldCheck.reason), {
        code: "MANDATORY_FIELD_REQUIRED",
        pauseDetails: {
          patient: patientNumber,
          section: stageName,
          field: "Required Field",
          requiredValue: "",
          reason: fieldCheck.reason
        }
      });
    }

    // Step 2: Inspect actual Angular / HTML5 form validation state BEFORE clicking Save & Continue.
    // On eKavach, Save & Continue can remain ENABLED even when form#personalHistoryForm has ng-invalid-required.
    // Never click Save & Continue on an invalid form and never wait 25-30s for a blocked submission!
    const preSubmitValidation = inspectActiveFormValidationState(currentSectionKey, anchorElements);
    if (preSubmitValidation.hasErrors) {
      const exactField = preSubmitValidation.primaryField || "Required Form Field";
      const validationReason = `${preSubmitValidation.summary} (Active form: ${preSubmitValidation.formDescriptor}${preSubmitValidation.formInvalidClasses.length ? ` [${preSubmitValidation.formInvalidClasses.join(", ")}]` : ""}). Save & Continue was NOT clicked to prevent a blocked submission. Complete/verify the highlighted field on the portal and click RESUME.`;
      recordLiveCheckpoint(patientId, {
        sectionKey: currentSectionKey,
        sectionLabel: stageName,
        field: exactField,
        action: `Validation required on ${stageName} (${exactField})`
      });
      const valDiag = collectSaveButtonDiagnostics(currentSectionKey, settings, anchorElements, {
        retryCount: 0,
        failureReason: validationReason
      });
      valDiag.formValidation = {
        formDescriptor: preSubmitValidation.formDescriptor,
        formInvalidClasses: preSubmitValidation.formInvalidClasses,
        visibleValidationMessage: preSubmitValidation.visibleValidationMessage,
        invalidFields: preSubmitValidation.invalidFields.map((f) => ({
          label: f.label,
          type: f.type,
          controlName: f.controlName,
          reasons: f.reasons
        }))
      };
      throw Object.assign(new Error(`${stageName} validation failed before Save & Continue: ${preSubmitValidation.summary}`), {
        code: "MANDATORY_FIELD_REQUIRED",
        diagnostics: valDiag,
        pauseDetails: {
          patient: patientNumber,
          section: stageName,
          field: exactField,
          requiredValue: "",
          reason: validationReason
        }
      });
    }

    // Step 3: Dynamically detect the verified Save & Continue button with MutationObserver + bounded retries
    await updateStatus({
      currentAction: `Locating Save & Continue button on ${stageName}`
    });

    let detection = await waitForSectionSaveButton(currentSectionKey, settings, anchorElements);
    if (!detection.ok) {
      if (detection.code === "ACTIVE_SECTION_CHANGED") {
        return {
          type: "active_section_changed",
          fromSection: currentSectionKey,
          toSection: detection.toSection || detectActiveScreeningSection(),
          text: detection.message
        };
      }
      throw Object.assign(new Error(detection.message), {
        code: detection.code || "MISSING_SAVE_BUTTON",
        diagnostics: detection.diagnostics || null
      });
    }

    let btn = detection.button;
    let matchInfo = detection.matchInfo;

    // Step 4: Stale-element recovery & final pre-click verification
    if (!btn.isConnected || !isVisible(btn) || !isEnabled(btn)) {
      const reDetect = await waitForSectionSaveButton(currentSectionKey, settings, anchorElements);
      if (!reDetect.ok) {
        if (reDetect.code === "ACTIVE_SECTION_CHANGED") {
          return {
            type: "active_section_changed",
            fromSection: currentSectionKey,
            toSection: reDetect.toSection || detectActiveScreeningSection(),
            text: reDetect.message
          };
        }
        throw Object.assign(new Error(reDetect.message), {
          code: reDetect.code || "MISSING_SAVE_BUTTON",
          diagnostics: reDetect.diagnostics || null
        });
      }
      btn = reDetect.button;
      matchInfo = reDetect.matchInfo;
    }

    const explicitBeforeClick = detectExplicitActiveTabSection();
    const sectionBeforeClick = detectActiveScreeningSection();
    const anchorsStillVisible = getLiveSectionAnchors(currentSectionKey, anchorElements).some((a) => isVisible(a));
    if (
      (explicitBeforeClick !== "unknown" && explicitBeforeClick !== currentSectionKey) ||
      (!anchorsStillVisible && sectionBeforeClick !== "unknown" && sectionBeforeClick !== currentSectionKey)
    ) {
      const targetSec = explicitBeforeClick !== "unknown" && explicitBeforeClick !== currentSectionKey ? explicitBeforeClick : sectionBeforeClick;
      return {
        type: "active_section_changed",
        fromSection: currentSectionKey,
        toSection: targetSec,
        text: `Portal active section changed from ${stageName} to ${SECTION_DISPLAY_NAMES[targetSec] || targetSec} right before Save & Continue`
      };
    }

    // Step 5: Single-submit lock (prevents duplicate submission)
    const submitSignature = `${patientId}:${currentSectionKey}`;
    if (activeSubmissionLock === submitSignature) {
      await logEvent(stageName, "Duplicate Save & Continue click blocked by submission lock.", "warn", patientId);
      throw Object.assign(new Error(`Duplicate submit prevented on ${stageName}.`), { code: "DUPLICATE_SUBMIT_BLOCKED" });
    }
    activeSubmissionLock = submitSignature;

    const nativeConfirmToken = `nc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nativeBridgeArmed = settings?.autoConfirmPortalDialogs !== false && submitContext.fieldsVerified !== false;
    let nativeConfirmId = null;

    // Capture pre-click portal state so we can reliably detect ALL save confirmation signals
    // (including previously disabled next tabs like Hypertension unlocking!) and avoid duplicate submits
    const preClickInspection = inspectPortalScreeningSections();
    const preClickDisabledTabs = new Set(
      preClickInspection.tabs
        .filter((t) => t.key !== currentSectionKey && (t.isHardDisabled || t.isLoadingState))
        .map((t) => t.key)
    );
    const preClickCurrentTab = preClickInspection.tabByKey.get(currentSectionKey);
    const preClickTabCompleted = Boolean(preClickCurrentTab?.isPortalCompleted);

    try {
      isFormSaveInProgress = true;
      const preClickToast = findVisibleSuccessToast() || "";
      const btnTextLabel = matchInfo?.signals?.displayText || "Save & Continue";

      if (nativeBridgeArmed) {
        pendingNativeConfirmResult = null;
        armNativeConfirmBridge(nativeConfirmToken, currentSectionKey, stageName, settings, patientNumber);
      }

      await updateStatus({
        currentAction: `Clicking "${btnTextLabel}" on ${stageName} and waiting for portal save confirmation`
      });

      const clickedAt = Date.now();
      let observedSuccessToastDuringSave = "";
      triggerRealisticClick(btn);
      await logEvent(
        stageName,
        `Clicked "${btnTextLabel}" (scope: ${matchInfo?.scopeName || "section"}, tier: ${matchInfo?.tier || 1}, retries: ${detection.retryCount}). Waiting for real save response...`,
        "info",
        patientId
      );

      // Brief observation window for portal spinner/API request/native confirm postMessage to register,
      // while capturing any transient success toast that appears and fades before the spinner clears.
      await sleep(15);
      const loadingWaitTimeout = Math.max(30000, Number(settings?.timings?.saveTimeoutMs) || 30000);
      if (hasActiveSpinner()) {
        await waitForCondition(() => {
          const midToast = findVisibleSuccessToast();
          if (midToast && midToast !== preClickToast) {
            observedSuccessToastDuringSave = midToast;
          }
          return !hasActiveSpinner() ? true : null;
        }, loadingWaitTimeout, "loading spinner clear").catch(() => null);
      }
      const postSpinnerToast = findVisibleSuccessToast();
      if (postSpinnerToast && postSpinnerToast !== preClickToast) {
        observedSuccessToastDuringSave = postSpinnerToast;
      }

      // Check if native window.confirm() was intercepted by MAIN-world bridge during click
      if (nativeBridgeArmed && pendingNativeConfirmResult && pendingNativeConfirmResult.token === nativeConfirmToken) {
        const nativeRes = pendingNativeConfirmResult;
        pendingNativeConfirmResult = null;
        nativeConfirmId = `conf_native_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        if (nativeRes.approved) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: nativeRes.message,
            excelVerificationStatus: defaultExcelStatus,
            status: "Verified",
            portalResponse: "Native confirm auto-approved; awaiting portal save response",
            autoApproved: true,
            dialogType: "native",
            matchedPattern: nativeRes.matchedPattern
          });
          await logEvent(
            stageName,
            `Auto-approved native confirmation dialog: "${nativeRes.message}" (matched "${nativeRes.matchedPattern}"). Waiting for portal response...`,
            "info",
            patientId
          );
        } else {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: nativeRes.message,
            excelVerificationStatus: defaultExcelStatus,
            status: "Pending",
            portalResponse: `Native dialog passed to operator: ${nativeRes.reason}`,
            autoApproved: false,
            dialogType: "native"
          });
          await logEvent(
            stageName,
            `Unapproved native confirmation dialog ("${nativeRes.message}") was not auto-accepted: ${nativeRes.reason}`,
            "warn",
            patientId
          );
          nativeConfirmId = null;
        }
      }

      const detectPostClickSaveSuccess = () => {
        if (isMembersListPage()) return { type: "returned_to_list" };

        const nextSection = detectActiveScreeningSection();
        if (nextSection !== "unknown" && nextSection !== currentSectionKey) {
          return { type: "section_changed", nextSection };
        }

        const okToast = findVisibleSuccessToast();
        if (okToast && okToast !== preClickToast) {
          observedSuccessToastDuringSave = okToast;
          return { type: "success_toast", text: okToast };
        }
        if (observedSuccessToastDuringSave && !hasActiveSpinner() && !findVisibleErrorAlert()) {
          return { type: "success_toast", text: observedSuccessToastDuringSave };
        }

        if (!hasActiveSpinner()) {
          const liveInsp = inspectPortalScreeningSections();
          const liveCurTab = liveInsp.tabByKey.get(currentSectionKey);
          if (!preClickTabCompleted && liveCurTab?.isPortalCompleted && !liveCurTab.isLoadingState) {
            return {
              type: "saved_state_indicated",
              text: `${stageName} tab marked completed by portal (${liveCurTab.completedReason || "completed state"})`
            };
          }

          const completedNow = isCurrentSectionAlreadyCompletedOnPortal(currentSectionKey, liveInsp);
          if (completedNow.completed) {
            return {
              type: "saved_state_indicated",
              text: `${stageName} form transitioned to saved/completed state (${completedNow.reason})`
            };
          }

          // Detect when a previously disabled next-section tab (e.g. Hypertension after Personal History)
          // becomes ENABLED after clicking Save & Continue, with no portal errors or invalid form state
          if (preClickDisabledTabs.size > 0) {
            const unlockedTab = liveInsp.tabs.find(
              (t) => preClickDisabledTabs.has(t.key) && !t.isHardDisabled && !t.isLoadingState
            );
            if (unlockedTab) {
              const liveFormVal = inspectActiveFormValidationState(currentSectionKey, anchorElements);
              if (!liveFormVal.hasErrors && !findVisibleErrorAlert()) {
                return {
                  type: "next_tab_unlocked",
                  unlockedSection: unlockedTab.key,
                  text: `Portal unlocked next section tab (${SECTION_DISPLAY_NAMES[unlockedTab.key] || unlockedTab.key}) after saving ${stageName}`
                };
              }
            }
          }
        }

        return null;
      };

      const inspectOutcome = () => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          return { type: "network_error", message: "Network offline detected while saving." };
        }

        const confirmModal = detectActiveConfirmationDialog(settings);
        if (confirmModal) return { type: "confirm_modal", modal: confirmModal };

        const infoModal = detectInformationForPatientModal(settings.selectors.infoPatientTitle || "Information for Patient");
        if (infoModal) return { type: "info_modal", modal: infoModal };

        const validationMsg = findVisibleValidationMessage();
        if (validationMsg) return { type: "validation_error", message: validationMsg };

        const errToast = findVisibleErrorAlert();
        if (errToast) return { type: "portal_error", message: errToast };

        const saveSuccess = detectPostClickSaveSuccess();
        if (saveSuccess) return saveSuccess;

        // Fast-fail if Angular immediately blocked submission client-side (ng-submitted + ng-invalid)
        if (Date.now() - clickedAt >= 150 && !hasActiveSpinner()) {
          const postClickVal = inspectActiveFormValidationState(currentSectionKey, anchorElements);
          if (postClickVal.hasErrors && (postClickVal.isFormSubmitted || postClickVal.visibleValidationMessage || postClickVal.invalidFields.length > 0)) {
            return {
              type: "validation_error",
              message: postClickVal.summary,
              field: postClickVal.primaryField || "Form Validation",
              validation: postClickVal
            };
          }
        }

        return null;
      };

      const describePortalOutcome = (res) => {
        if (!res) return "No portal response";
        if (res.type === "section_changed") {
          return `Transitioned to ${SECTION_DISPLAY_NAMES[res.nextSection] || res.nextSection}`;
        }
        if (res.type === "next_tab_unlocked") {
          return res.text || `Unlocked next section (${SECTION_DISPLAY_NAMES[res.unlockedSection] || res.unlockedSection})`;
        }
        if (res.type === "saved_state_indicated") {
          return res.text || `${stageName} saved and marked completed`;
        }
        if (res.type === "success_toast") {
          return `Saved: ${res.text || "Success notification received"}`;
        }
        if (res.type === "info_modal" || res.type === "info_closed_completed") {
          return "Portal info notice received and closed";
        }
        if (res.type === "returned_to_list") {
          return "Screening completed; returned to Members list";
        }
        return res.message || res.type;
      };

      const waitAfterYesClick = async (clickedModalEl) => {
        const afterYesTimeoutMs = Math.max(30000, Number(settings?.timings?.saveTimeoutMs) || 30000);
        // Wait briefly for the confirmation modal itself to close/hide first
        await waitForCondition(
          () => !clickedModalEl || !clickedModalEl.isConnected || !isVisible(clickedModalEl),
          Math.min(4000, afterYesTimeoutMs),
          `confirmation dialog closure on ${stageName}`
        ).catch(() => null);

        await sleep(15);
        await waitForLoadingClear(afterYesTimeoutMs);

        let afterRes = await waitForCondition(() => {
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            return { type: "network_error", message: "Network offline detected after clicking Yes." };
          }

          const infoModal = detectInformationForPatientModal(settings.selectors.infoPatientTitle || "Information for Patient");
          if (infoModal) return { type: "info_modal", modal: infoModal };

          const valErr = findVisibleValidationMessage();
          if (valErr) return { type: "validation_error", message: valErr };

          const errToast = findVisibleErrorAlert();
          if (errToast) return { type: "portal_error", message: errToast };

          // Detect if a brand-new, distinct confirmation dialog appeared after Yes
          const secondConfirm = detectActiveConfirmationDialog(settings);
          if (secondConfirm && secondConfirm.element !== clickedModalEl && !processedConfirmDialogs.has(secondConfirm.element)) {
            return { type: "unexpected_second_confirm", modal: secondConfirm };
          }

          const saveSuccess = detectPostClickSaveSuccess();
          if (saveSuccess) return saveSuccess;

          return null;
        }, afterYesTimeoutMs, `portal response after confirmation Yes on ${stageName}`).catch(() => null);

        if (!afterRes && hasActiveSpinner()) {
          await waitForLoadingClear(15000);
          afterRes = detectPostClickSaveSuccess();
        }
        if (!afterRes) {
          afterRes = detectPostClickSaveSuccess();
        }
        return afterRes;
      };

      const effectiveSaveTimeoutMs = Math.max(30000, Number(settings?.timings?.saveTimeoutMs) || 30000);
      let outcome = await waitForCondition(
        inspectOutcome,
        effectiveSaveTimeoutMs,
        `verified save or section transition after ${stageName}`
      ).catch(() => null);

      // If the portal is still actively loading/saving at timeout, extend wait cleanly before giving up
      if (!outcome && hasActiveSpinner()) {
        await updateStatus({
          currentAction: `Portal is still processing ${stageName} save; waiting for completion...`
        });
        await waitForLoadingClear(15000);
        outcome = inspectOutcome();
      }

      // Post-timeout re-verification to prevent duplicate submission if the portal already saved!
      if (!outcome) {
        const finalSaveCheck = detectPostClickSaveSuccess();
        if (finalSaveCheck) {
          await logEvent(
            stageName,
            `Verified ${stageName} save on final portal state inspection (${describePortalOutcome(finalSaveCheck)}). Continuing without duplicate submit.`,
            "success",
            patientId
          );
          outcome = finalSaveCheck;
        }
      }

      // CRITICAL: Never treat a click alone or timeout as proof of saving, and never blindly re-click!
      if (!outcome) {
        const postTimeoutValidation = inspectActiveFormValidationState(currentSectionKey, anchorElements);
        if (postTimeoutValidation.hasErrors) {
          const exactField = postTimeoutValidation.primaryField || "Required Form Field";
          const valReason = `${postTimeoutValidation.summary} (Active form: ${postTimeoutValidation.formDescriptor}${postTimeoutValidation.formInvalidClasses.length ? ` [${postTimeoutValidation.formInvalidClasses.join(", ")}]` : ""}).`;
          if (nativeConfirmId) {
            await reportConfirmationEvent({
              confirmationId: nativeConfirmId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              excelVerificationStatus: defaultExcelStatus,
              status: "Failed",
              portalResponse: `Validation error: ${valReason}`
            });
          }
          const valDiag = collectSaveButtonDiagnostics(currentSectionKey, settings, anchorElements, {
            retryCount: detection.retryCount,
            failureReason: valReason
          });
          valDiag.formValidation = {
            formDescriptor: postTimeoutValidation.formDescriptor,
            formInvalidClasses: postTimeoutValidation.formInvalidClasses,
            invalidFields: postTimeoutValidation.invalidFields.map((f) => ({
              label: f.label,
              type: f.type,
              controlName: f.controlName,
              reasons: f.reasons
            }))
          };
          throw Object.assign(new Error(`Portal validation blocked saving "${stageName}": ${postTimeoutValidation.summary}`), {
            code: "MANDATORY_FIELD_REQUIRED",
            diagnostics: valDiag,
            pauseDetails: {
              patient: patientNumber,
              section: stageName,
              field: exactField,
              requiredValue: "",
              reason: valReason
            }
          });
        }

        if (nativeConfirmId) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            excelVerificationStatus: defaultExcelStatus,
            status: "Failed",
            portalResponse: `Timeout waiting for portal save confirmation after native Yes (${Math.round(effectiveSaveTimeoutMs / 1000)}s)`
          });
        }
        const prePauseDisabledList = Array.from(preClickDisabledTabs);
        const timeoutDiag = collectSaveButtonDiagnostics(currentSectionKey, settings, anchorElements, {
          retryCount: detection.retryCount,
          failureReason: `Clicked "${btnTextLabel}" on ${stageName}, but portal did not confirm save or transition within ${Math.round(effectiveSaveTimeoutMs / 1000)}s.`
        });
        timeoutDiag.prePauseDisabledTabs = prePauseDisabledList;
        timeoutDiag.formValidation = {
          formDescriptor: postTimeoutValidation.formDescriptor,
          formInvalidClasses: postTimeoutValidation.formInvalidClasses,
          hasErrors: postTimeoutValidation.hasErrors
        };
        throw Object.assign(
          new Error(`Portal did not confirm saving "${stageName}" within ${Math.round(effectiveSaveTimeoutMs / 1000)}s after clicking "${btnTextLabel}". Automation paused safely without duplicate submission — verify portal status and click RESUME.`),
          {
            code: "SAVE_TIMEOUT",
            prePauseDisabledTabs: prePauseDisabledList,
            diagnostics: timeoutDiag,
            pauseDetails: {
              patient: patientNumber,
              section: stageName,
              field: "Save & Continue",
              requiredValue: "",
              prePauseDisabledTabs: prePauseDisabledList,
              reason: `Portal save confirmation was not detected within ${Math.round(effectiveSaveTimeoutMs / 1000)} seconds. Verify whether the section saved to avoid duplicate submission, then click RESUME.`
            }
          }
        );
      }

      if (outcome.type === "network_error") {
        if (nativeConfirmId) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            excelVerificationStatus: defaultExcelStatus,
            status: "Failed",
            portalResponse: outcome.message
          });
        }
        throw Object.assign(new Error(`Network error while saving ${stageName}: ${outcome.message}`), {
          code: "NETWORK_OFFLINE"
        });
      }

      // Handle HTML / Angular / Bootstrap / SweetAlert Confirmation Dialog
      if (outcome.type === "confirm_modal") {
        const modalEl = outcome.modal.element;
        const confirmMessage = outcome.modal.message || outcome.modal.fullText || outcome.modal.title || "Portal confirmation";
        const confirmationId = `conf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const confirmSig = `${patientId}:${currentSectionKey}:${normalizeText(confirmMessage).toLowerCase().slice(0, 120)}`;

        const policy = evaluateAutoConfirmationPolicy({
          dialog: outcome.modal,
          currentSectionKey,
          stageName,
          settings,
          patientId,
          submitContext: { ...submitContext, anchorElements }
        });

        await reportConfirmationEvent({
          confirmationId,
          patientNumber,
          patientId,
          ekavachId,
          section: stageName,
          message: confirmMessage,
          excelVerificationStatus: policy.excelVerificationStatus,
          status: "Pending",
          portalResponse: "Confirmation dialog detected; verifying submission policy",
          autoApproved: false,
          dialogType: "html"
        });

        // Duplicate confirmation guard: never click Yes twice for the same dialog
        if (processedConfirmDialogs.has(modalEl) || activeConfirmationLock === confirmSig) {
          await logEvent(
            stageName,
            `Duplicate confirmation click prevented on ${stageName} for "${confirmMessage.slice(0, 120)}". Waiting for portal response...`,
            "warn",
            patientId
          );
          const dupAfter = await waitAfterYesClick(modalEl);
          if (!dupAfter || dupAfter.type === "validation_error" || dupAfter.type === "portal_error" || dupAfter.type === "network_error") {
            const errMsg = dupAfter?.message || `Portal did not complete after duplicate-guarded confirmation on ${stageName}.`;
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: errMsg
            });
            throw Object.assign(new Error(errMsg), { code: dupAfter?.type === "validation_error" ? "MANDATORY_FIELD_REQUIRED" : "SAVE_TIMEOUT" });
          }
          if (dupAfter.type === "info_modal") {
            const infoRes = await handleInfoPatientModal(dupAfter.modal, stageName, settings, patientId);
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Approved",
              portalResponse: describePortalOutcome(infoRes),
              autoApproved: true
            });
            return infoRes;
          }
          await reportConfirmationEvent({
            confirmationId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: confirmMessage,
            excelVerificationStatus: policy.excelVerificationStatus,
            status: "Approved",
            portalResponse: describePortalOutcome(dupAfter),
            autoApproved: true
          });
          return dupAfter;
        }

        // AUTO-YES PATH: All verification & approved-phrase checks passed
        if (policy.approved) {
          await reportConfirmationEvent({
            confirmationId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: confirmMessage,
            excelVerificationStatus: policy.excelVerificationStatus,
            status: "Verified",
            portalResponse: `Matched approved phrase "${policy.matchedPattern}"; locating dialog Yes button`,
            autoApproved: true,
            matchedPattern: policy.matchedPattern,
            dialogType: "html"
          });

          const yesBtn = findConfirmationYesButton(modalEl);
          if (!yesBtn || !isEnabled(yesBtn)) {
            const missErr = `Could not find an enabled "Yes" button inside active confirmation dialog on ${stageName}.`;
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: missErr,
              autoApproved: false,
              dialogType: "html"
            });
            throw Object.assign(new Error(missErr), { code: "MISSING_MODAL_BUTTON" });
          }

          processedConfirmDialogs.add(modalEl);
          activeConfirmationLock = confirmSig;

          try {
            await updateStatus({
              currentField: "Portal Confirmation",
              currentAction: `Auto-clicking "Yes" on verified ${stageName} confirmation and waiting for portal response`
            });

            triggerRealisticClick(yesBtn);
            await logEvent(
              stageName,
              `Auto-YES approved on ${stageName} (${patientNumber}; ${policy.excelVerificationStatus}). Message: "${confirmMessage.slice(0, 180)}". Clicked "Yes" once; waiting for portal response...`,
              "info",
              patientId
            );

            const afterConfirm = await waitAfterYesClick(modalEl);

            if (!afterConfirm) {
              const timeoutMsg = `Portal did not respond within ${Math.round(settings.timings.saveTimeoutMs / 1000)}s after clicking "Yes" on ${stageName}. Automation paused safely.`;
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Failed",
                portalResponse: timeoutMsg,
                autoApproved: true,
                matchedPattern: policy.matchedPattern,
                dialogType: "html"
              });
              throw Object.assign(new Error(timeoutMsg), { code: "SAVE_TIMEOUT" });
            }

            if (afterConfirm.type === "network_error") {
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Failed",
                portalResponse: afterConfirm.message,
                autoApproved: true,
                dialogType: "html"
              });
              throw Object.assign(new Error(`Network error after confirmation on ${stageName}: ${afterConfirm.message}`), {
                code: "NETWORK_OFFLINE"
              });
            }

            if (afterConfirm.type === "validation_error") {
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Failed",
                portalResponse: `Validation error: ${afterConfirm.message}`,
                autoApproved: true,
                dialogType: "html"
              });
              throw Object.assign(new Error(`Validation error on ${stageName}: ${afterConfirm.message}`), {
                code: "MANDATORY_FIELD_REQUIRED"
              });
            }

            if (afterConfirm.type === "portal_error") {
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Failed",
                portalResponse: `Portal error: ${afterConfirm.message}`,
                autoApproved: true,
                dialogType: "html"
              });
              throw Object.assign(new Error(`Portal error on ${stageName}: ${afterConfirm.message}`), {
                code: "PORTAL_ERROR_ALERT"
              });
            }

            if (afterConfirm.type === "unexpected_second_confirm") {
              const secondMsg = `Portal displayed a second confirmation dialog after Yes ("${(afterConfirm.modal?.message || "").slice(0, 140)}"). Paused safely for operator review.`;
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Failed",
                portalResponse: secondMsg,
                autoApproved: false,
                dialogType: "html"
              });
              throw Object.assign(new Error(secondMsg), { code: "UNEXPECTED_CONFIRM_DIALOG" });
            }

            if (afterConfirm.type === "info_modal") {
              const infoRes = await handleInfoPatientModal(afterConfirm.modal, stageName, settings, patientId);
              const respText = describePortalOutcome(infoRes);
              await reportConfirmationEvent({
                confirmationId,
                patientNumber,
                patientId,
                ekavachId,
                section: stageName,
                message: confirmMessage,
                excelVerificationStatus: policy.excelVerificationStatus,
                status: "Approved",
                portalResponse: respText,
                autoApproved: true,
                matchedPattern: policy.matchedPattern,
                dialogType: "html"
              });
              return infoRes;
            }

            if (afterConfirm.type === "section_changed") {
              await waitForLoadingClear(settings.timings.elementTimeoutMs);
            }

            const respText = describePortalOutcome(afterConfirm);
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Approved",
              portalResponse: respText,
              autoApproved: true,
              matchedPattern: policy.matchedPattern,
              dialogType: "html"
            });
            await logEvent(
              stageName,
              `Portal confirmation completed (${patientNumber} — ${stageName}): ${respText}.`,
              "success",
              patientId
            );
            return afterConfirm;
          } finally {
            if (activeConfirmationLock === confirmSig) activeConfirmationLock = null;
          }
        }

        // SAFE MANUAL FALLBACK PATH: Unexpected, ambiguous, clinical-decision, destructive, or Auto-YES disabled
        await reportConfirmationEvent({
          confirmationId,
          patientNumber,
          patientId,
          ekavachId,
          section: stageName,
          message: confirmMessage,
          excelVerificationStatus: policy.excelVerificationStatus,
          status: "Pending",
          portalResponse: `Paused for operator review: ${policy.reason}`,
          autoApproved: false,
          dialogType: "html"
        });
        await logEvent(
          stageName,
          `Confirmation dialog paused for operator review: "${confirmMessage}" (Reason: ${policy.reason})`,
          "warn",
          patientId
        );

        const approval = await requestOperatorTask({
          kind: "confirm_action_modal",
          stage: stageName,
          patientId,
          title: "Portal Confirmation Required (Operator Review)",
          instructions: `${policy.reason} Read the complete portal confirmation prompt carefully and approve explicitly before clicking Yes.`,
          data: { modalTitle: outcome.modal.title, modalMessage: confirmMessage }
        });

        if (approval.decision === "approve") {
          const yesBtn = findConfirmationYesButton(modalEl) || findClickableByText(["Yes", "Confirm", "Proceed"], modalEl);
          if (!yesBtn || !isEnabled(yesBtn)) {
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: 'Could not find an enabled "Yes" button inside confirmation popup.'
            });
            throw Object.assign(new Error('Could not find an enabled "Yes" button inside CONFIRM ACTION popup.'), {
              code: "MISSING_MODAL_BUTTON"
            });
          }
          processedConfirmDialogs.add(modalEl);
          triggerRealisticClick(yesBtn);
          await logEvent(stageName, 'Operator approved confirmation popup. Clicked "Yes".', "success", patientId);

          const afterConfirm = await waitAfterYesClick(modalEl);

          if (!afterConfirm) {
            const timeoutMsg = `Portal did not respond after clicking "Yes" on CONFIRM ACTION (${stageName}). Automation paused safely.`;
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: timeoutMsg
            });
            throw Object.assign(new Error(timeoutMsg), { code: "SAVE_TIMEOUT" });
          }
          if (afterConfirm.type === "validation_error") {
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: `Validation error: ${afterConfirm.message}`
            });
            throw Object.assign(new Error(`Validation error on ${stageName}: ${afterConfirm.message}`), {
              code: "MANDATORY_FIELD_REQUIRED"
            });
          }
          if (afterConfirm.type === "portal_error") {
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Failed",
              portalResponse: `Portal error: ${afterConfirm.message}`
            });
            throw Object.assign(new Error(`Portal error on ${stageName}: ${afterConfirm.message}`), {
              code: "PORTAL_ERROR_ALERT"
            });
          }
          if (afterConfirm.type === "info_modal") {
            const infoRes = await handleInfoPatientModal(afterConfirm.modal, stageName, settings, patientId);
            await reportConfirmationEvent({
              confirmationId,
              patientNumber,
              patientId,
              ekavachId,
              section: stageName,
              message: confirmMessage,
              excelVerificationStatus: policy.excelVerificationStatus,
              status: "Approved",
              portalResponse: describePortalOutcome(infoRes),
              autoApproved: false
            });
            return infoRes;
          }
          if (afterConfirm.type === "section_changed") {
            await waitForLoadingClear(settings.timings.elementTimeoutMs);
          }
          await reportConfirmationEvent({
            confirmationId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: confirmMessage,
            excelVerificationStatus: policy.excelVerificationStatus,
            status: "Approved",
            portalResponse: describePortalOutcome(afterConfirm),
            autoApproved: false
          });
          return afterConfirm;
        } else {
          await reportConfirmationEvent({
            confirmationId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            message: confirmMessage,
            excelVerificationStatus: policy.excelVerificationStatus,
            status: "Failed",
            portalResponse: "Cancelled by operator"
          });
          const err = new Error("ABORTED");
          err.isAbort = true;
          throw err;
        }
      }

      if (outcome.type === "info_modal") {
        const infoRes = await handleInfoPatientModal(outcome.modal, stageName, settings, patientId);
        if (nativeConfirmId) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            excelVerificationStatus: defaultExcelStatus,
            status: "Approved",
            portalResponse: describePortalOutcome(infoRes),
            autoApproved: true,
            dialogType: "native"
          });
        }
        return infoRes;
      }

      if (outcome.type === "validation_error") {
        if (nativeConfirmId) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            excelVerificationStatus: defaultExcelStatus,
            status: "Failed",
            portalResponse: `Validation error: ${outcome.message}`,
            dialogType: "native"
          });
        }
        const valField = outcome.field || "Form Validation";
        throw Object.assign(
          new Error(`Portal validation error on ${stageName}: ${outcome.message}`),
          {
            code: "MANDATORY_FIELD_REQUIRED",
            pauseDetails: {
              patient: patientNumber,
              section: stageName,
              field: valField,
              requiredValue: "",
              reason: `Portal validation error on ${stageName}: ${outcome.message}`
            }
          }
        );
      }

      if (outcome.type === "portal_error") {
        if (nativeConfirmId) {
          await reportConfirmationEvent({
            confirmationId: nativeConfirmId,
            patientNumber,
            patientId,
            ekavachId,
            section: stageName,
            excelVerificationStatus: defaultExcelStatus,
            status: "Failed",
            portalResponse: `Portal error: ${outcome.message}`,
            dialogType: "native"
          });
        }
        throw Object.assign(new Error(`Portal error on ${stageName}: ${outcome.message}`), {
          code: "PORTAL_ERROR_ALERT"
        });
      }

      if (outcome.type === "section_changed") {
        await waitForLoadingClear(settings.timings.elementTimeoutMs);
      }

      if (nativeConfirmId) {
        await reportConfirmationEvent({
          confirmationId: nativeConfirmId,
          patientNumber,
          patientId,
          ekavachId,
          section: stageName,
          excelVerificationStatus: defaultExcelStatus,
          status: "Approved",
          portalResponse: describePortalOutcome(outcome),
          autoApproved: true,
          dialogType: "native"
        });
      }

      return outcome;
    } finally {
      isFormSaveInProgress = false;
      if (nativeBridgeArmed) disarmNativeConfirmBridge(nativeConfirmToken);
      activeSubmissionLock = null;
    }
  }

  async function handleInfoPatientModal(modal, stageName, settings, patientId, { preSave = false } = {}) {
    const infoTitle = settings?.selectors?.infoPatientTitle || "Information for Patient";
    const noticePreview = modal?.message ? ` "${modal.message.slice(0, 180)}"` : "";

    // Always automatically dismiss the verified informational "Information for Patient" popup without pausing automation
    await logEvent(
      stageName,
      `Detected informational "Information for Patient" popup (${preSave ? "after selection" : "after Save & Continue"}).${noticePreview} Closing automatically.`,
      "info",
      patientId
    );
    await updateStatus({
      currentField: "Information for Patient",
      connectionMessage: "Closing Information for Patient Popup...",
      currentAction: 'Automatically closing "Information for Patient" popup and continuing workflow'
    });

    let closed = false;
    let lastModalEl = modal?.element || null;

    for (let dismissAttempt = 1; dismissAttempt <= 3; dismissAttempt++) {
      checkAborted();
      const liveModal =
        (lastModalEl && isInformationForPatientModalElement(lastModalEl, infoTitle)
          ? { element: lastModalEl }
          : detectInformationForPatientModal(infoTitle)) || null;

      if (!liveModal) {
        closed = true;
        break;
      }

      lastModalEl = liveModal.element;
      const btnMatch = findInfoPatientDismissButton(liveModal.element);
      if (!btnMatch || !btnMatch.el) {
        await sleep(120);
        continue;
      }

      if (dismissAttempt === 1) {
        triggerRealisticClick(btnMatch.el);
      } else {
        try {
          btnMatch.el.focus?.();
        } catch (_) {}
        try {
          btnMatch.el.click();
        } catch (_) {
          triggerRealisticClick(btnMatch.el);
        }
      }

      // Wait until THIS popup instance is completely closed and removed/hidden (don't stall if a brand-new second popup immediately replaces it)
      const disappeared = await waitForCondition(() => {
        const thisInstanceOpen = Boolean(lastModalEl && lastModalEl.isConnected && isVisible(lastModalEl));
        if (thisInstanceOpen) return null;
        const activeReplacement = detectInformationForPatientModal(infoTitle);
        if (activeReplacement && activeReplacement.element !== lastModalEl) {
          return true;
        }
        if (activeReplacement) return null;
        if (hasBlockingInfoModalBackdrop()) return null;
        return true;
      }, 3500, "Information for Patient popup closure").catch(() => null);

      if (disappeared) {
        closed = true;
        await logEvent(
          stageName,
          `Closed "Information for Patient" popup via "${btnMatch.label}" button.`,
          "success",
          patientId
        );
        break;
      }
      await sleep(100);
    }

    if (!closed) {
      throw Object.assign(
        new Error('Could not find or activate an enabled Close/OK button inside "Information for Patient" popup.'),
        {
          code: "MISSING_MODAL_BUTTON",
          pauseDetails: {
            section: stageName,
            field: "Information for Patient",
            requiredValue: "Close popup",
            reason: "Information for Patient popup could not be dismissed automatically."
          }
        }
      );
    }

    await waitForLoadingClear(Math.max(6000, settings?.timings?.elementTimeoutMs || 10000));
    await updateStatus({ connectionMessage: "Automation Running..." });
    return { type: preSave ? "info_closed_pre_save" : "info_closed_completed" };
  }

  async function dismissAllInfoPatientModalsIfPresent(stageName, settings, patientId, { preSave = true, maxCount = 4 } = {}) {
    const infoTitle = settings?.selectors?.infoPatientTitle || "Information for Patient";
    let dismissedCount = 0;

    for (let i = 0; i < maxCount; i++) {
      checkAborted();
      const modal = detectInformationForPatientModal(infoTitle);
      if (!modal) break;
      await handleInfoPatientModal(modal, stageName, settings, patientId, { preSave });
      dismissedCount++;
      // Brief check to catch any consecutive/duplicate Information for Patient popup
      await sleep(25);
    }
    return dismissedCount;
  }

  /* --------------------------------------------------------------------------
   * Operator Verification Gate (Synced with Popup + Shadow DOM On-Page Dock)
   * -------------------------------------------------------------------------- */
  async function requestOperatorTask(task) {
    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    pendingTaskId = taskId;
    const enrichedTask = { ...task, taskId, createdAt: Date.now() };

    await updateStatus({
      status: "awaiting_operator",
      currentStage: task.stage,
      currentAction: `Awaiting operator verification: ${task.title}`,
      currentPatientId: task.patientId || null,
      pendingOperatorTask: enrichedTask
    });

    await logEvent(task.stage, `Paused for operator verification: ${task.title}`, "warn", task.patientId);
    renderOperatorDockTask(enrichedTask);

    return new Promise((resolve, reject) => {
      pendingResolver = (res) => {
        pendingResolver = null;
        pendingTaskId = null;
        clearDockTask();
        if (res.decision === "cancel") {
          const err = new Error("ABORTED");
          err.isAbort = true;
          reject(err);
          return;
        }
        resolve(res);
      };
    });
  }

  /* --------------------------------------------------------------------------
   * Phase A: NCD Members List Page — Robust Examine & Perform Screening Engine
   * - Detects Examine controls individually per row (Angular/Bootstrap/custom)
   * - Accurately distinguishes ACTIVE/ENABLED vs DISABLED/INACTIVE buttons
   *   without false negatives on tabindex="-1" or neutral button themes
   * - Automatically skips ONLY disabled/inactive portal rows (never consumes Excel row)
   * - Detects Perform Screening popups appearing ABOVE or BELOW Examine with
   *   MutationObserver + bounded retries; never skips an active patient on failure
   * -------------------------------------------------------------------------- */
  function queryRowControls(row) {
    const selector =
      "button, a, [role='button'], input[type='button'], input[type='submit'], [ng-click], [data-ng-click], .btn, span.btn, .dropdown-toggle, [uib-dropdown-toggle], [ngbdropdowntoggle], [bsdropdowntoggle], [data-toggle='dropdown'], [data-bs-toggle='dropdown'], [data-toggle='popover'], [data-bs-toggle='popover']";
    const out = [];
    const seen = new Set();
    const visit = (root, scanShadow = false) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      for (const el of root.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
      if (scanShadow) {
        for (const host of root.querySelectorAll("*")) {
          if (host.shadowRoot) visit(host.shadowRoot, true);
        }
      }
    };
    visit(row, false);
    if (out.length === 0) {
      visit(row, true);
    }
    return out;
  }

  function findExamineControlInRow(row, settings) {
    if (!row) return null;
    const configured = normalizeText(settings?.selectors?.examineButtonText || "Examine").toLowerCase();
    const patterns = Array.from(new Set([configured, "examine"].filter(Boolean)));
    const candidates = [];

    for (const el of queryRowControls(row)) {
      if (!isVisible(el) || isInsideExtensionDock(el)) continue;

      const textVal = normalizeText(
        el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || ""
      ).toLowerCase();
      const aria = normalizeText(el.getAttribute("aria-label") || "").toLowerCase();
      const title = normalizeText(
        el.getAttribute("title") ||
          el.getAttribute("data-original-title") ||
          el.getAttribute("data-bs-original-title") ||
          el.getAttribute("data-tooltip") ||
          ""
      ).toLowerCase();
      const ngClick = normalizeText(
        el.getAttribute("ng-click") || el.getAttribute("data-ng-click") || ""
      ).toLowerCase();

      let score = 0;
      if (patterns.some((pat) => textVal === pat)) {
        score = 100;
      } else if (patterns.some((pat) => textVal.includes(pat))) {
        score = 92;
      } else if (patterns.some((pat) => aria === pat || title === pat)) {
        score = 86;
      } else if (patterns.some((pat) => aria.includes(pat) || title.includes(pat))) {
        score = 80;
      } else if (/\bexamine\b/.test(ngClick)) {
        score = 72;
      }

      if (score > 0) {
        if (el.tagName === "BUTTON" || el.tagName === "A" || el.getAttribute("role") === "button") {
          score += 5;
        }
        // Prefer the interactive wrapper over an inner span/icon
        const parentInteractive = el.parentElement?.closest?.("button, a, [role='button'], [ng-click], [data-ng-click]");
        if (parentInteractive && row.contains(parentInteractive) && parentInteractive !== el) {
          score -= 10;
        }
        candidates.push({ el, score });
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0].el;
  }

  function getExamineDisabledReason(btn) {
    if (!btn) return "Examine button not found";
    if (!btn.isConnected) return "Examine button detached from DOM";
    if (!isVisible(btn)) return "Examine button is hidden";

    // 1. Explicit HTML disabled / inert properties and attributes (covers <fieldset disabled> via :disabled)
    if (btn.disabled === true) return "disabled property is true";
    try {
      if (typeof btn.matches === "function" && btn.matches(":disabled")) {
        return ":disabled pseudo-class matched";
      }
    } catch (_) {}
    if (btn.hasAttribute("disabled")) {
      const attrVal = String(btn.getAttribute("disabled") || "").trim().toLowerCase();
      if (attrVal !== "false") return "disabled attribute present";
    }
    if (btn.hasAttribute("inert")) return "inert attribute present";
    if (String(btn.getAttribute("aria-disabled") || "").trim().toLowerCase() === "true") {
      return 'aria-disabled="true"';
    }
    if (String(btn.getAttribute("data-disabled") || "").trim().toLowerCase() === "true") {
      return 'data-disabled="true"';
    }
    if (
      String(btn.getAttribute("ng-disabled") || btn.getAttribute("data-ng-disabled") || "")
        .trim()
        .toLowerCase() === "true"
    ) {
      return 'ng-disabled="true"';
    }

    // 2. Explicit disabled/inactive CSS classes on button, wrapper, or ancestor
    const cls = String(btn.className || "").toLowerCase();
    if (
      /\b(disabled|btn-disabled|disabled-btn|is-disabled|inactive|not-clickable|readonly|mat-button-disabled|mat-mdc-button-disabled|p-disabled|ui-state-disabled|cursor-not-allowed)\b/.test(
        cls
      )
    ) {
      return "disabled CSS class";
    }

    const disabledAncestor = btn.closest?.(
      "[disabled]:not([disabled='false']), [aria-disabled='true'], [inert], .disabled, .btn-disabled, .disabled-btn, .is-disabled, .p-disabled, .inactive"
    );
    if (disabledAncestor && disabledAncestor !== document.body && disabledAncestor !== document.documentElement) {
      return "disabled ancestor element";
    }

    // If matched element is a wrapper around a disabled inner control
    if (btn.tagName !== "BUTTON" && typeof btn.querySelector === "function") {
      const innerDisabled = btn.querySelector(
        "button:disabled, [disabled]:not([disabled='false']), [aria-disabled='true']"
      );
      if (innerDisabled) return "contains disabled inner control";
    }

    // 3. Computed CSS interaction / faded-disabled state (catches Bootstrap .btn:disabled opacity 0.65 without affecting active opacity 1.0 buttons)
    const style = window.getComputedStyle(btn);
    if (style.pointerEvents === "none") return "pointer-events: none";
    if (style.cursor === "not-allowed") return "cursor: not-allowed";
    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0.68) return `faded disabled opacity (${opacity})`;

    // 4. Non-interactive placeholder anchor with no click/dropdown bindings and non-clickable cursor/tabindex
    if (btn.tagName === "A") {
      const href = String(btn.getAttribute("href") || "").trim().toLowerCase();
      const isNoopHref = !href || href === "#" || href.startsWith("javascript:void");
      const hasInteractiveBinding = Boolean(
        btn.getAttribute("ng-click") ||
          btn.getAttribute("data-ng-click") ||
          btn.getAttribute("onclick") ||
          btn.getAttribute("data-toggle") ||
          btn.getAttribute("data-bs-toggle") ||
          btn.hasAttribute("uib-dropdown-toggle") ||
          btn.hasAttribute("ngbdropdowntoggle") ||
          btn.hasAttribute("bsdropdowntoggle") ||
          btn.getAttribute("aria-haspopup")
      );
      const tabIdx = String(btn.getAttribute("tabindex") || "").trim();
      if (isNoopHref && !hasInteractiveBinding && (tabIdx === "-1" || style.cursor === "default")) {
        return "inactive non-clickable link";
      }
    }

    return "";
  }

  function isExamineButtonClickable(btn) {
    return getExamineDisabledReason(btn) === "";
  }

  function isMenuOptionClickable(el) {
    if (!el || !el.isConnected || !isVisible(el)) return false;
    if (el.disabled === true) return false;
    if (el.hasAttribute("disabled") && String(el.getAttribute("disabled") || "").trim().toLowerCase() !== "false") {
      return false;
    }
    if (String(el.getAttribute("aria-disabled") || "").trim().toLowerCase() === "true") return false;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(disabled|is-disabled|mat-menu-item-disabled|p-disabled|dropdown-item-disabled)\b/.test(cls)) {
      return false;
    }
    const disabledAncestor = el.closest?.("[disabled]:not([disabled='false']), [aria-disabled='true'], li.disabled, .dropdown-item.disabled");
    if (disabledAncestor && disabledAncestor !== document.body && disabledAncestor !== document.documentElement) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.pointerEvents === "none" || style.cursor === "not-allowed") return false;
    return true;
  }

  function isExamineButtonTemporarilyLoading(el) {
    if (!el || el.nodeType !== 1) return false;
    if (String(el.getAttribute?.("aria-busy") || "").trim().toLowerCase() === "true") return true;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(loading|is-loading|btn-loading|in-progress|fetching|pending-load)\b/.test(cls)) return true;
    if (
      el.querySelector?.(
        ".spinner-border, .spinner-grow, .fa-spinner, .fa-spin, .mat-spinner, .mat-progress-spinner, [role='progressbar'], [aria-busy='true']"
      )
    ) {
      return true;
    }
    const txt = normalizeText(el.textContent).toLowerCase();
    if (/\b(loading|please wait|fetching)\b/.test(txt)) return true;
    return false;
  }

  function isExamineButtonExplicitlyDisabled(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled === true) return true;
    if (el.hasAttribute?.("disabled") && String(el.getAttribute("disabled") || "").trim().toLowerCase() !== "false") {
      return true;
    }
    if (String(el.getAttribute?.("aria-disabled") || "").trim().toLowerCase() === "true") return true;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(disabled|btn-disabled|is-disabled|mat-button-disabled|mat-menu-item-disabled|p-disabled|dropdown-item-disabled)\b/.test(cls)) {
      return true;
    }
    const disabledAncestor = el.closest?.("[disabled]:not([disabled='false']), [aria-disabled='true'], li.disabled, .dropdown-item.disabled");
    if (disabledAncestor && disabledAncestor !== document.body && disabledAncestor !== document.documentElement) {
      return true;
    }
    return false;
  }

  async function inspectRowExamineWithWait(
    row,
    settings,
    waitMs = 1200,
    tableHasOtherExamineButtons = false,
    confirmDisabled = true
  ) {
    // Wait for active portal loading/spinners to clear before deciding whether Examine is genuinely disabled
    if (hasActiveSpinner()) {
      await waitForLoadingClear(Math.min(Math.max(1200, waitMs), settings?.timings?.elementTimeoutMs || 5000));
    }

    const checkNow = () => {
      if (!row || !row.isConnected) return null;
      const btn = findExamineControlInRow(row, settings);
      if (!btn) return null;
      const isLoadingState = isExamineButtonTemporarilyLoading(btn);
      const disabledReason = isLoadingState
        ? "Examine button is temporarily loading"
        : getExamineDisabledReason(btn);
      const explicitDisabled = !isLoadingState && isExamineButtonExplicitlyDisabled(btn);
      return {
        found: true,
        button: btn,
        active: !isLoadingState && disabledReason === "",
        disabledReason,
        isLoadingState,
        explicitDisabled,
        confirmedDisabled: false
      };
    };

    const finalizeDisabledCheck = async (initialResult) => {
      if (!initialResult) return null;
      if (initialResult.active) {
        return { ...initialResult, confirmedDisabled: false };
      }
      if (!confirmDisabled) {
        return {
          ...initialResult,
          confirmedDisabled: Boolean(!initialResult.isLoadingState && !hasActiveSpinner() && initialResult.explicitDisabled)
        };
      }
      // Fast-path: Examine button is explicitly disabled on an already-hydrated table with no loading indicator
      if (
        initialResult.explicitDisabled &&
        !initialResult.isLoadingState &&
        tableHasOtherExamineButtons &&
        !hasActiveSpinner()
      ) {
        return { ...initialResult, confirmedDisabled: true };
      }
      // Wait cleanly if button or portal is temporarily loading/rendering
      if (initialResult.isLoadingState || hasActiveSpinner()) {
        const loadBudget = Math.min(Math.max(1200, waitMs), settings?.timings?.elementTimeoutMs || 3500);
        await waitForCondition(
          () => {
            if (hasActiveSpinner()) return null;
            const cur = checkNow();
            if (!cur) return null;
            if (cur.active || !cur.isLoadingState) return cur;
            return null;
          },
          loadBudget,
          "Examine button loading completion"
        ).catch(() => null);
        const afterLoad = checkNow();
        if (!afterLoad) {
          return {
            found: false,
            button: null,
            active: false,
            confirmedDisabled: false,
            disabledReason: "Examine button not rendered after loading"
          };
        }
        if (afterLoad.active) return { ...afterLoad, confirmedDisabled: false };
        const stillLoading = afterLoad.isLoadingState || hasActiveSpinner();
        return { ...afterLoad, confirmedDisabled: !stillLoading };
      }
      // Brief condition-based stability recheck for non-explicit/CSS-disabled states (returns immediately if it becomes active)
      const becameActive = await waitForCondition(
        () => {
          const cur = checkNow();
          return cur && cur.active ? cur : null;
        },
        60,
        "Examine button stability confirmation"
      ).catch(() => null);
      if (becameActive) {
        return { ...becameActive, confirmedDisabled: false };
      }
      const confirmed = checkNow() || initialResult;
      return {
        ...confirmed,
        confirmedDisabled: Boolean(!confirmed.active && !confirmed.isLoadingState && !hasActiveSpinner())
      };
    };

    const immediate = checkNow();
    if (immediate) {
      return await finalizeDisabledCheck(immediate);
    }

    // Wait briefly in case Angular/table row action cell is still rendering dynamically;
    // keep wait concise if other rows on the same table already rendered their Examine controls.
    const effectiveWait = tableHasOtherExamineButtons ? Math.min(120, waitMs) : waitMs;
    const waited = await waitForCondition(
      () => checkNow(),
      Math.min(effectiveWait, settings?.timings?.elementTimeoutMs || effectiveWait),
      "row Examine button render"
    ).catch(() => null);

    if (waited) {
      return await finalizeDisabledCheck(waited);
    }
    return {
      found: false,
      button: null,
      active: false,
      confirmedDisabled: false,
      disabledReason: "Examine button not rendered in row"
    };
  }

  function getVisibleExamineMenuOverlays() {
    const popupSelectors = [
      ".dropdown-menu.show",
      ".dropdown.open > .dropdown-menu",
      ".open > .dropdown-menu",
      ".show > .dropdown-menu",
      ".dropdown-menu",
      "[uib-dropdown-menu]",
      ".popover",
      ".popover-body",
      ".popover-content",
      ".ngb-popover-window",
      "[role='menu']",
      "ul[role='menu']",
      ".cdk-overlay-pane",
      ".mat-menu-panel",
      ".mat-mdc-menu-panel",
      ".p-menu",
      ".p-tieredmenu",
      ".p-overlaypanel",
      ".ui-menu",
      ".tippy-box",
      ".tooltip.show",
      ".action-menu",
      ".context-menu",
      ".menu-panel"
    ];
    const overlays = [];
    const seen = new Set();
    for (const sel of popupSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el) || !isVisible(el) || isInsideExtensionDock(el)) continue;
        seen.add(el);
        overlays.push(el);
      }
    }
    // Also check aria-controls / aria-describedby targets of any expanded button
    for (const expanded of document.querySelectorAll("[aria-expanded='true']")) {
      if (isInsideExtensionDock(expanded)) continue;
      for (const attr of ["aria-controls", "aria-describedby", "aria-owns"]) {
        const refId = expanded.getAttribute(attr);
        if (refId) {
          const target = document.getElementById(refId);
          if (target && !seen.has(target) && isVisible(target) && !isInsideExtensionDock(target)) {
            seen.add(target);
            overlays.push(target);
          }
        }
      }
      const nextSib = expanded.nextElementSibling;
      if (nextSib && !seen.has(nextSib) && isVisible(nextSib) && !isInsideExtensionDock(nextSib)) {
        seen.add(nextSib);
        overlays.push(nextSib);
      }
    }
    return overlays;
  }

  function scorePerformScreeningLabel(el, targetPatterns) {
    const rawText = normalizeText(
      el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || ""
    );
    const aria = normalizeText(el.getAttribute("aria-label") || "");
    const title = normalizeText(
      el.getAttribute("title") || el.getAttribute("data-original-title") || ""
    );
    const ngClick = normalizeText(
      el.getAttribute("ng-click") || el.getAttribute("data-ng-click") || ""
    ).toLowerCase();
    const href = String(el.getAttribute("href") || "").toLowerCase();

    const lower = rawText.toLowerCase();
    const lowerAria = aria.toLowerCase();
    const lowerTitle = title.toLowerCase();

    // Ignore overly huge wrapper containers that hold an entire menu or table
    if (lower.length > 140) return 0;

    for (const pat of targetPatterns) {
      if (lower === pat) return 100;
      if (lowerAria === pat || lowerTitle === pat) return 96;
    }
    for (const pat of targetPatterns) {
      if (lower.includes(pat)) return 90;
      if (lowerAria.includes(pat) || lowerTitle.includes(pat)) return 85;
    }
    if (/\bperform\s+screening\b/i.test(lower) || /\bcho\s+screening\b/i.test(lower)) return 92;
    if (/\b(perform|start|conduct|do)\b.*\bscreen/i.test(lower)) return 84;
    if (href.includes("ncdmember") && href.includes("cho_screening")) return 82;
    if (/(performscreen|choscreen|openscreen|startscreen)/i.test(ngClick)) return 76;
    return 0;
  }

  // Dynamically locate "Perform Screening" inside popup/dropdown appearing ABOVE or BELOW Examine button
  function findPerformScreeningOptionNearButton(examineBtn, settings, row = null) {
    const configured = normalizeText(settings?.selectors?.performScreeningText || "Perform Screening").toLowerCase();
    const targetPatterns = Array.from(
      new Set([configured, "perform screening", "perform cho screening", "cho screening"].filter(Boolean))
    );
    const anchorRect = examineBtn.getBoundingClientRect();
    const anchorCx = anchorRect.left + anchorRect.width / 2;
    const anchorCy = anchorRect.top + anchorRect.height / 2;

    const candidates = [];
    const seen = new Set();

    const considerElement = (item, inPopup, inRowScope) => {
      if (!item || seen.has(item) || item === examineBtn) return;
      seen.add(item);
      if (!isVisible(item) || isInsideExtensionDock(item)) return;
      if (!isMenuOptionClickable(item)) return;

      const labelScore = scorePerformScreeningLabel(item, targetPatterns);
      if (labelScore <= 0) return;

      // Prefer the exact interactive menu item (avoid clicking an outer container OR a passive inner <span> when an interactive <a>/<button>/[role='menuitem'] wraps it)
      const interactiveSel = "a, button, [role='menuitem'], [role='option'], [role='button'], [ng-click], [data-ng-click], .dropdown-item";
      const nestedMatch = Array.from(item.querySelectorAll(interactiveSel))
        .find((child) => child !== item && isVisible(child) && isMenuOptionClickable(child) && scorePerformScreeningLabel(child, targetPatterns) > 0);
      let targetEl = nestedMatch || item;
      if (!targetEl.matches?.(interactiveSel)) {
        const interactiveAncestor = targetEl.closest?.(interactiveSel);
        if (
          interactiveAncestor &&
          interactiveAncestor !== examineBtn &&
          isVisible(interactiveAncestor) &&
          isMenuOptionClickable(interactiveAncestor) &&
          scorePerformScreeningLabel(interactiveAncestor, targetPatterns) > 0
        ) {
          targetEl = interactiveAncestor;
        }
      }
      if (targetEl === examineBtn) return;

      const r = targetEl.getBoundingClientRect();
      const dx = r.left + r.width / 2 - anchorCx;
      const dy = r.top + r.height / 2 - anchorCy;
      const dist = Math.hypot(dx, dy);
      const position = dy < 0 ? "above" : "below";

      // Reject candidates absurdly far from Examine when outside an explicit popup (e.g. another row far away)
      if (!inPopup && !inRowScope && dist > 650) return;

      candidates.push({
        el: targetEl,
        labelScore,
        dist,
        inPopup,
        inRowScope,
        position
      });
    };

    const itemSelector =
      "a, button, li, [role='menuitem'], [role='option'], [role='button'], [ng-click], [data-ng-click], .dropdown-item, .list-group-item, .menu-item, span, div";

    // 1. Search inside visible popup/dropdown/popover overlays first (covers both ABOVE and BELOW)
    const overlays = getVisibleExamineMenuOverlays();
    for (const overlay of overlays) {
      considerElement(overlay, true, Boolean(row && row.contains(overlay)));
      for (const item of overlay.querySelectorAll(itemSelector)) {
        considerElement(item, true, Boolean(row && row.contains(item)));
      }
    }

    // 2. Search within the Examine button's parent cell / row container (for inline Bootstrap/Angular dropdowns)
    const localContainer =
      examineBtn.closest?.("td, .dropdown, .btn-group, .dropup, .action-cell") ||
      examineBtn.parentElement ||
      row;
    if (localContainer) {
      for (const item of localContainer.querySelectorAll(itemSelector)) {
        considerElement(item, false, true);
      }
    }

    // 3. Global fallback for dynamically portal-mounted menus (e.g. body-appended popovers/CDK overlays)
    if (candidates.length === 0) {
      const globalItems = document.querySelectorAll(
        "a, button, [role='menuitem'], [role='button'], [ng-click], [data-ng-click], li, .dropdown-item, .popover a, .popover button, .popover li"
      );
      for (const item of globalItems) {
        considerElement(item, false, false);
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (a.inPopup !== b.inPopup) return a.inPopup ? -1 : 1;
      if (a.inRowScope !== b.inRowScope) return a.inRowScope ? -1 : 1;
      if (Math.abs(a.labelScore - b.labelScore) >= 6) return b.labelScore - a.labelScore;
      return a.dist - b.dist;
    });
    return candidates[0].el;
  }

  function scoreFillCbacLabel(el) {
    const rawText = normalizeText(
      el.tagName === "INPUT" ? el.value || "" : el.innerText || el.textContent || ""
    );
    const aria = normalizeText(el.getAttribute("aria-label") || "");
    const title = normalizeText(
      el.getAttribute("title") || el.getAttribute("data-original-title") || ""
    );
    const lower = rawText.toLowerCase();
    const lowerAria = aria.toLowerCase();
    const lowerTitle = title.toLowerCase();

    // Ignore large wrapper containers or Perform Screening items
    if (lower.length > 120) return 0;
    if (/\bperform\s+screening\b/i.test(lower) || /\bcho\s+screening\b/i.test(lower)) return 0;

    if (lower === "fill cbac") return 100;
    if (lowerAria === "fill cbac" || lowerTitle === "fill cbac") return 96;
    if (/\bfill\s+cbac\b/i.test(lower)) return 92;
    if (/\bfill\s+cbac\b/i.test(lowerAria) || /\bfill\s+cbac\b/i.test(lowerTitle)) return 88;
    return 0;
  }

  // Detect "Fill CBAC" inside the nearby popup/menu that appears after clicking Examine
  function findFillCbacOptionNearButton(examineBtn, row = null) {
    const anchorRect = examineBtn.getBoundingClientRect();
    const anchorCx = anchorRect.left + anchorRect.width / 2;
    const anchorCy = anchorRect.top + anchorRect.height / 2;

    const candidates = [];
    const seen = new Set();

    const considerElement = (item, inPopup, inRowScope) => {
      if (!item || seen.has(item) || item === examineBtn) return;
      seen.add(item);
      if (!isVisible(item) || isInsideExtensionDock(item)) return;

      const labelScore = scoreFillCbacLabel(item);
      if (labelScore <= 0) return;

      const r = item.getBoundingClientRect();
      const dx = r.left + r.width / 2 - anchorCx;
      const dy = r.top + r.height / 2 - anchorCy;
      const dist = Math.hypot(dx, dy);

      if (!inRowScope && dist > 450) return;

      candidates.push({ el: item, labelScore, dist, inPopup, inRowScope });
    };

    const itemSelector =
      "a, button, li, [role='menuitem'], [role='option'], [role='button'], [ng-click], [data-ng-click], .dropdown-item, .list-group-item, .menu-item, span, div";

    const overlays = getVisibleExamineMenuOverlays();
    for (const overlay of overlays) {
      considerElement(overlay, true, Boolean(row && row.contains(overlay)));
      for (const item of overlay.querySelectorAll(itemSelector)) {
        considerElement(item, true, Boolean(row && row.contains(item)));
      }
    }

    const localContainer =
      examineBtn.closest?.("td, .dropdown, .btn-group, .dropup, .action-cell") ||
      examineBtn.parentElement ||
      row;
    if (localContainer) {
      for (const item of localContainer.querySelectorAll(itemSelector)) {
        considerElement(item, false, true);
      }
    }

    if (candidates.length === 0) {
      const globalItems = document.querySelectorAll(
        "a, button, [role='menuitem'], [role='option'], [role='button'], [ng-click], [data-ng-click], li, .dropdown-item, .popover a, .popover button, .popover li"
      );
      for (const item of globalItems) {
        considerElement(item, false, false);
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (a.inPopup !== b.inPopup) return a.inPopup ? -1 : 1;
      if (a.inRowScope !== b.inRowScope) return a.inRowScope ? -1 : 1;
      if (Math.abs(a.labelScore - b.labelScore) >= 6) return b.labelScore - a.labelScore;
      return a.dist - b.dist;
    });
    return candidates[0].el;
  }

  function collectExaminePopupDiagnostics(examineBtn, row, cursor, displayPortal, attempts, reason) {
    const overlays = getVisibleExamineMenuOverlays();
    const visibleMenuItems = [];
    for (const ov of overlays) {
      for (const el of ov.querySelectorAll("a, button, li, [role='menuitem'], [ng-click], .dropdown-item")) {
        if (!isVisible(el) || isInsideExtensionDock(el)) continue;
        const txt = normalizeText(el.innerText || el.textContent || el.getAttribute("aria-label") || "");
        if (txt && txt.length <= 120) {
          visibleMenuItems.push({
            text: txt,
            tag: el.tagName.toLowerCase(),
            enabled: isMenuOptionClickable(el),
            disabledReason: isMenuOptionClickable(el) ? "" : "disabled"
          });
        }
      }
    }
    return {
      portalRowNumber: cursor + 1,
      portalPatient: displayPortal,
      sectionName: "NCD Members List",
      detectedActiveSection: "members_list",
      retryCount: attempts,
      failureReason: reason,
      activeForm: row ? `tr#${row.id || cursor + 1}` : "none",
      footerContainers: overlays.slice(0, 4).map((o) => `${o.tagName.toLowerCase()}.${String(o.className || "").trim().replace(/\s+/g, ".")}`),
      examineButton: examineBtn
        ? {
            tag: examineBtn.tagName.toLowerCase(),
            text: normalizeText(examineBtn.innerText || examineBtn.textContent || examineBtn.value || ""),
            className: String(examineBtn.className || ""),
            disabled: Boolean(examineBtn.disabled),
            ariaDisabled: examineBtn.getAttribute("aria-disabled"),
            ariaExpanded: examineBtn.getAttribute("aria-expanded")
          }
        : null,
      visibleButtons: visibleMenuItems.slice(0, 15),
      url: window.location.href
    };
  }

  async function openExamineAndFindPerformScreening(initialExamineBtn, row, settings, cursor, displayPortal) {
    const MAX_ATTEMPTS = 5;
    const retryDelays = [100, 200, 350, 550];
    const perAttemptWaitMs = Math.min(2000, Math.max(1000, Math.floor((settings?.timings?.elementTimeoutMs || 10000) / 4)));
    let currentBtn = initialExamineBtn;
    let lastReason = 'Could not detect "Perform Screening" option in Examine popup.';

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      checkAborted();
      if (attempt > 1) {
        await updateStatus({ connectionMessage: `Retry Attempt ${attempt} of ${MAX_ATTEMPTS}...` });
        await waitForLoadingClear(8000);
        await sleep(retryDelays[Math.min(attempt - 2, retryDelays.length - 1)]);
      }

      // Recheck Examine control from live row on each attempt (handles Angular re-renders)
      if (!currentBtn || !currentBtn.isConnected || !isExamineButtonClickable(currentBtn)) {
        const refreshed = await inspectRowExamineWithWait(row, settings, 1000);
        if (!refreshed.found || !refreshed.active) {
          lastReason = `Examine button became unavailable on retry #${attempt}: ${refreshed.disabledReason || "not found"}`;
          continue;
        }
        currentBtn = refreshed.button;
      }

      // If Perform Screening is already open near this button, grab it immediately without double-toggling the menu shut!
      const alreadyOpen = findPerformScreeningOptionNearButton(currentBtn, settings, row);
      if (alreadyOpen) {
        return { ok: true, performBtn: alreadyOpen, examineBtn: currentBtn, attempts: attempt };
      }

      // Close any stale open overlay from another row before clicking Examine
      if (getVisibleExamineMenuOverlays().length > 0 && attempt === 1) {
        closeOpenExamineMenu();
        await sleep(20);
      }

      // Ensure the Examine button is in viewport only if needed so popup renders cleanly above or below
      try {
        const bRect = currentBtn.getBoundingClientRect();
        if (bRect.top < 40 || bRect.bottom > (window.innerHeight || 900) - 40) {
          currentBtn.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
        }
      } catch (_) {}

      // On even attempts try direct .click() as fallback to avoid double-toggle on Bootstrap/Angular dropdowns
      if (attempt % 2 === 0) {
        try {
          currentBtn.focus?.({ preventScroll: true });
        } catch (_) {}
        currentBtn.click();
      } else {
        triggerRealisticClick(currentBtn);
      }

      const menuOption = await waitForCondition(
        () => {
          const fillCbacEl = findFillCbacOptionNearButton(currentBtn, row);
          if (fillCbacEl) {
            return { kind: "fill_cbac", el: fillCbacEl };
          }
          const performEl = findPerformScreeningOptionNearButton(currentBtn, settings, row);
          if (performEl) {
            return { kind: "perform_screening", el: performEl };
          }
          return null;
        },
        perAttemptWaitMs,
        `"Perform Screening" or "Fill CBAC" option in Examine popup (attempt ${attempt}/${MAX_ATTEMPTS})`
      ).catch(() => null);

      if (menuOption && menuOption.kind === "fill_cbac") {
        if (attempt > 1) {
          await updateStatus({ connectionMessage: "Automation Running..." });
        }
        return {
          ok: false,
          skippedFillCbac: true,
          fillCbacText: normalizeText(menuOption.el.innerText || menuOption.el.textContent || "Fill CBAC"),
          examineBtn: currentBtn,
          attempts: attempt,
          reason: '"Fill CBAC" option appeared after clicking Examine.'
        };
      }

      if (menuOption && menuOption.kind === "perform_screening") {
        if (attempt > 1) {
          await updateStatus({ connectionMessage: "Automation Running..." });
        }
        return { ok: true, performBtn: menuOption.el, examineBtn: currentBtn, attempts: attempt };
      }

      lastReason = `Active Examine button on Portal Row #${cursor + 1} (${displayPortal}) was clicked (${attempt}/${MAX_ATTEMPTS}), but "Perform Screening" popup/option was not detected.`;
      await sleep(25);
    }

    const diagnostics = collectExaminePopupDiagnostics(currentBtn, row, cursor, displayPortal, MAX_ATTEMPTS, lastReason);
    return { ok: false, reason: lastReason, diagnostics };
  }

  function isDataPatientRow(tr) {
    if (!isVisible(tr) || isInsideExtensionDock(tr)) return false;
    if (tr.closest("thead")) return false;
    const cells = tr.querySelectorAll("td");
    if (cells.length === 0) return false;
    const rowText = normalizeText(tr.textContent).toLowerCase();
    if (!rowText || rowText === "no data available" || rowText.includes("no records found")) return false;
    return true;
  }

  function getTableHeaderColumnMap(row) {
    const table = row?.closest ? row.closest("table") : null;
    const map = { nameIdx: -1, ekavachIdx: -1, serialIdx: -1, actionIdx: -1 };
    if (!table) return map;
    const ths = Array.from(table.querySelectorAll("thead th"));
    ths.forEach((th, idx) => {
      const txt = normalizeText(th.textContent).toLowerCase();
      if (map.nameIdx === -1 && (txt.includes("patient name") || txt === "name" || txt.includes("member name"))) {
        map.nameIdx = idx;
      }
      if (map.ekavachIdx === -1 && (txt.includes("ekavach") || txt.includes("member id") || txt.includes("unique health"))) {
        map.ekavachIdx = idx;
      }
      if (
        map.serialIdx === -1 &&
        (txt === "#" || txt === "sr" || txt === "sr." || txt.startsWith("sr ") || txt.startsWith("sr.") || txt.startsWith("s.no") || txt.startsWith("sl"))
      ) {
        map.serialIdx = idx;
      }
      if (map.actionIdx === -1 && (txt === "action" || txt === "actions" || txt === "examine")) {
        map.actionIdx = idx;
      }
    });
    return map;
  }

  function buildStableRowFingerprint(row, colMap = null) {
    const tds = Array.from(row.querySelectorAll("td"));
    const parts = [];
    for (let idx = 0; idx < tds.length; idx++) {
      const td = tds[idx];
      if (colMap && (idx === colMap.serialIdx || idx === colMap.actionIdx)) {
        continue;
      }
      const txt = normalizeText(td.textContent);
      if (!txt) continue;
      // Exclude leading positional serial numbers (e.g. "1", "12.") that shift across refreshes/pagination
      if (idx === 0 && /^\d{1,5}\.?$/.test(txt)) {
        continue;
      }
      if (td.querySelector("button, a, [role='button']")) {
        const cloneTxt = txt.toLowerCase();
        if (
          cloneTxt === "examine" ||
          cloneTxt.includes("perform screening") ||
          cloneTxt.includes("fill cbac") ||
          cloneTxt === "action"
        ) {
          continue;
        }
      }
      parts.push(txt);
    }
    const joined = parts.join("|").toLowerCase().replace(/\s+/g, " ").trim();
    if (!joined) return "";
    let hash = 2166136261;
    for (let i = 0; i < joined.length; i++) {
      hash ^= joined.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const slug = joined
      .replace(/[^a-z0-9\p{L}]+/gu, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 24);
    return `SIG_${slug || "PAT"}_${hash.toString(36).toUpperCase()}`;
  }

  function extractRowPatientIdentity(row, rowIndex, cachedColMap = null) {
    const colMap = cachedColMap || getTableHeaderColumnMap(row);
    const tdNodes = Array.from(row.querySelectorAll("td"));
    const cells = tdNodes.map((td) => normalizeText(td.textContent));

    let ekavachId = "";
    if (colMap.ekavachIdx >= 0 && cells[colMap.ekavachIdx]) {
      const m = cells[colMap.ekavachIdx].match(/\b([A-Z]\d{6,14}[A-Z0-9]?|[A-Z]{1,5}\d{5,14}|\d{6,14})\b/i);
      if (m) ekavachId = m[1].toUpperCase();
    }
    if (!ekavachId) {
      for (const txt of cells) {
        const m = txt.match(/\b([A-Z]\d{7,14}[A-Z]?)\b/);
        if (m) {
          ekavachId = m[1].toUpperCase();
          break;
        }
      }
    }

    let patientId = null;
    for (const attr of ["data-member-id", "data-patient-id", "data-id", "id"]) {
      const val = row.getAttribute(attr);
      if (val && val.trim()) {
        const trimmed = val.trim();
        // Ignore purely positional DOM row IDs (e.g. "row-1", "tr_5", "3") that change on scroll/refresh
        if (attr === "id" && (/^(row|tr|item|idx|index|member[-_]?row|patient[-_]?row)[-_]?\d+$/i.test(trimmed) || /^\d{1,4}$/.test(trimmed))) {
          continue;
        }
        patientId = trimmed;
        break;
      }
    }
    if (!patientId) {
      const links = row.querySelectorAll("a[href*='ncdmember']");
      for (const a of links) {
        const extracted = extractPatientIdFromUrl(a.href);
        if (extracted) {
          patientId = extracted;
          break;
        }
      }
    }
    if (!patientId && ekavachId) {
      patientId = ekavachId;
    }
    if (!patientId) {
      for (const txt of cells) {
        const idMatch = txt.match(/\b([A-Z]{1,5}\d{5,14}[A-Z]?|\d{6,14})\b/);
        if (idMatch) {
          patientId = idMatch[1];
          break;
        }
      }
    }
    const fingerprint = buildStableRowFingerprint(row, colMap);
    if (!patientId) {
      patientId = fingerprint || `ROW_${rowIndex + 1}`;
    }

    let patientName = "";
    if (colMap.nameIdx >= 0 && cells[colMap.nameIdx]) {
      const candidate = cells[colMap.nameIdx].replace(/\([A-Z]\d{6,14}[A-Z0-9]?\)/g, "").trim();
      if (candidate && /[\p{L}]/u.test(candidate)) {
        patientName = candidate;
      }
    }
    if (!patientName) {
      for (const txt of cells) {
        if (
          txt &&
          txt !== patientId &&
          txt !== ekavachId &&
          txt.length >= 2 &&
          txt.length <= 55 &&
          /[\p{L}]/u.test(txt) &&
          !/^\d+$/.test(txt) &&
          !/^[A-Z]\d{6,14}[A-Z0-9]?$/i.test(txt) &&
          !/examine|male|female|pending|completed|screen|yes|no|na|n\/a/i.test(txt)
        ) {
          patientName = txt;
          break;
        }
      }
    }
    const stableKey = String(ekavachId || patientId || fingerprint || `ROW_${rowIndex + 1}`).toUpperCase();
    return { patientId, ekavachId, patientName, stableKey, fingerprint };
  }

  function getLiveMemberRows(settings) {
    const rowSel = String(settings?.selectors?.membersTableRow || "table tbody tr").trim() || "table tbody tr";
    return Array.from(document.querySelectorAll(rowSel)).filter(isDataPatientRow);
  }

  function isElementVerticallyScrollable(el) {
    if (!el || el === document || el === window) return false;
    const scrollH = Number(el.scrollHeight) || 0;
    const clientH = Number(el.clientHeight) || 0;
    if (scrollH <= clientH + 6) return false;
    let style = null;
    try {
      style = window.getComputedStyle(el);
    } catch (_) {}
    const overflowY = String(style?.overflowY || style?.overflow || "").toLowerCase();
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return true;
    if (
      el.matches &&
      el.matches(
        "[infinite-scroll], [infiniteScroll], [ngx-infinite-scroll], .infinite-scroll, .table-responsive, .cst-table, .table-container, .table-wrapper, .card-body, .content-wrapper, main"
      )
    ) {
      return true;
    }
    return false;
  }

  function findMembersScrollContainers(rows = []) {
    const containers = [];
    const seen = new Set();
    const addContainer = (el) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      containers.push(el);
    };

    const anchor =
      (Array.isArray(rows) && rows[0]) ||
      document.querySelector("table tbody tr, .table tbody tr, table, [infinite-scroll], [ngx-infinite-scroll]");

    let cur = anchor ? anchor.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isElementVerticallyScrollable(cur)) {
        addContainer(cur);
      }
      cur = cur.parentElement;
    }

    // Also include explicit infinite-scroll hosts or table wrappers in case scroll listener sits on a wrapper
    const explicitHosts = document.querySelectorAll(
      "[infinite-scroll], [infiniteScroll], [ngx-infinite-scroll], .infinite-scroll, .table-responsive, .cst-table, .table-container, .card-body, main"
    );
    for (const host of explicitHosts) {
      if (!isInsideExtensionDock(host) && isVisible(host) && isElementVerticallyScrollable(host)) {
        addContainer(host);
      }
    }

    const docEl = document.scrollingElement || document.documentElement || document.body;
    if (docEl) addContainer(docEl);
    return containers;
  }

  function findLoadMoreButton() {
    const candidates = document.querySelectorAll(
      "button, a.btn, a[role='button'], [role='button'], input[type='button']"
    );
    for (const el of candidates) {
      if (!isVisible(el) || isInsideExtensionDock(el)) continue;
      if (el.closest("tr, .dropdown-menu, .popover, [role='menu']")) continue;
      if (!isEnabled(el) || el.closest(".disabled")) continue;
      const txt = normalizeText(el.innerText || el.value || el.getAttribute("aria-label") || "").toLowerCase();
      if (
        /^(load|show|view|fetch)\s+(more|next)(\s+(patients|members|records|rows))?$/.test(txt) ||
        txt === "more patients" ||
        txt === "load more..."
      ) {
        return el;
      }
    }
    return null;
  }

  function hasMembersLoadingIndicator(containers = []) {
    if (hasBlockingOverlaySpinner()) return true;
    const spinnerSelectors =
      ".spinner-border, .spinner-grow, .fa-spinner, .fa-spin, .loading, .loader, [role='progressbar'], ngx-spinner, .ngx-spinner";
    const scopes = containers.length > 0 ? containers : [document];
    for (const scope of scopes) {
      if (!scope || !scope.querySelectorAll) continue;
      const spinners = scope.querySelectorAll(spinnerSelectors);
      for (const sp of spinners) {
        if (isVisible(sp) && !isInsideExtensionDock(sp)) return true;
      }
    }
    return false;
  }

  function extractRowStableKeys(rows) {
    const keys = [];
    for (let i = 0; i < rows.length; i++) {
      const ident = extractRowPatientIdentity(rows[i], i);
      if (ident.stableKey) keys.push(ident.stableKey);
    }
    return keys;
  }

  function dispatchScrollSignals(container) {
    try {
      container.dispatchEvent(new Event("scroll", { bubbles: true }));
    } catch (_) {}
    try {
      if (typeof WheelEvent === "function") {
        container.dispatchEvent(new WheelEvent("wheel", { deltaY: 600, bubbles: true, cancelable: true }));
      }
    } catch (_) {}
    try {
      window.dispatchEvent(new Event("scroll", { bubbles: false }));
    } catch (_) {}
    try {
      document.dispatchEvent(new Event("scroll", { bubbles: true }));
    } catch (_) {}
  }

  async function waitForNewMembersRows({
    settings,
    previousCount,
    existingKeysSet,
    containers = [],
    baseTimeoutMs = 2800
  }) {
    const observeTarget =
      document.querySelector("table tbody, .table tbody") ||
      containers[0] ||
      document.body;

    const inspectNew = () => {
      const liveRows = getLiveMemberRows(settings);
      const liveKeys = extractRowStableKeys(liveRows);
      let newKeysCount = 0;
      for (const k of liveKeys) {
        if (!existingKeysSet.has(k)) newKeysCount++;
      }
      const addedCount = Math.max(0, liveRows.length - previousCount);
      if (addedCount > 0 || newKeysCount > 0) {
        return { loaded: true, rows: liveRows, addedCount, newKeysCount };
      }
      return null;
    };

    const immediate = inspectNew();
    if (immediate) return immediate;

    return new Promise((resolve) => {
      let settled = false;
      const startTime = Date.now();
      let deadline = startTime + Math.max(1200, baseTimeoutMs);
      const hardCap = startTime + Math.max(baseTimeoutMs + 5000, 8000);
      let observer = null;
      let timer = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (observer) {
          try {
            observer.disconnect();
          } catch (_) {}
        }
        if (timer) clearInterval(timer);
        resolve(result);
      };

      const check = () => {
        if (abortController && abortController.signal.aborted) {
          finish({ loaded: false, rows: getLiveMemberRows(settings), addedCount: 0, newKeysCount: 0 });
          return;
        }
        const hit = inspectNew();
        if (hit) {
          finish(hit);
          return;
        }
        const now = Date.now();
        if (hasMembersLoadingIndicator(containers) && deadline < hardCap) {
          deadline = Math.min(hardCap, now + 1800);
        }
        if (now >= deadline) {
          finish({ loaded: false, rows: getLiveMemberRows(settings), addedCount: 0, newKeysCount: 0 });
        }
      };

      let mutationThrottleId = null;
      const scheduleCheck = () => {
        if (settled || mutationThrottleId) return;
        mutationThrottleId = setTimeout(() => {
          mutationThrottleId = null;
          check();
        }, 10);
      };

      try {
        if (typeof MutationObserver === "function" && observeTarget) {
          observer = new MutationObserver(scheduleCheck);
          observer.observe(observeTarget, { childList: true, subtree: true });
        }
      } catch (_) {}

      timer = setInterval(check, observer ? 100 : 20);
    });
  }

  async function hydrateNewRowsExamineButtons(settings, previousCount) {
    await waitForLoadingClear(Math.min(5000, settings.timings.elementTimeoutMs || 5000));
    await waitForCondition(() => {
      const liveRows = getLiveMemberRows(settings);
      if (liveRows.length <= previousCount) return true;
      const newSlice = liveRows.slice(previousCount);
      return newSlice.some((r) => Boolean(findExamineControlInRow(r, settings))) ? true : null;
    }, 1800, "newly loaded Examine buttons").catch(() => null);
  }

  async function loadMoreMembersRows(settings, existingKeysSet, currentRows, patientLabel) {
    const previousCount = currentRows.length;
    const containers = findMembersScrollContainers(currentRows);

    const scrollCfg = settings?.infiniteScroll || {};
    const loadMoreButtonEnabled = scrollCfg.loadMoreButtonEnabled !== false;
    const infiniteScrollEnabled = scrollCfg.enabled !== false;

    // 1. If the portal renders an explicit visible, enabled "Load More" button, click it first
    const loadMoreBtn = loadMoreButtonEnabled ? findLoadMoreButton() : null;
    if (loadMoreBtn) {
      await updateStatus({
        currentAction: `Clicking "Load More" to load additional patients for ${patientLabel} (currently loaded: ${previousCount})`
      });
      try {
        loadMoreBtn.scrollIntoView({ behavior: "auto", block: "center" });
      } catch (_) {}
      triggerRealisticClick(loadMoreBtn);
      const btnResult = await waitForNewMembersRows({
        settings,
        previousCount,
        existingKeysSet,
        containers,
        baseTimeoutMs: 3200
      });
      if (btnResult.loaded) {
        await hydrateNewRowsExamineButtons(settings, previousCount);
        return {
          loaded: true,
          method: "load_more_button",
          rows: getLiveMemberRows(settings),
          addedCount: btnResult.addedCount,
          newKeysCount: btnResult.newKeysCount
        };
      }
    }

    // 2. Infinite Scroll across detected internal scrollable table containers + window/document
    const MAX_SCROLL_ATTEMPTS = infiniteScrollEnabled
      ? Math.max(1, Math.min(10, Number(scrollCfg.maxScrollAttempts) || 3))
      : 0;
    for (let attempt = 1; attempt <= MAX_SCROLL_ATTEMPTS; attempt++) {
      checkAborted();
      const liveRowsNow = getLiveMemberRows(settings);
      const activeContainers = findMembersScrollContainers(liveRowsNow);
      const lastRow = liveRowsNow[liveRowsNow.length - 1] || null;

      await updateStatus({
        currentAction: `Scrolling down to load more patients (attempt ${attempt}/${MAX_SCROLL_ATTEMPTS}, loaded: ${liveRowsNow.length})...`
      });

      // On retry attempts, nudge slightly upward first so scroll-threshold listeners re-fire cleanly
      if (attempt > 1) {
        for (const c of activeContainers) {
          try {
            const curTop = Number(c.scrollTop) || 0;
            if (curTop > 120) {
              c.scrollTop = Math.max(0, curTop - 160);
              dispatchScrollSignals(c);
            }
          } catch (_) {}
        }
        await sleep(20);
      }

      // Gradual scroll down in steps on each scrollable container + lastRow.scrollIntoView
      for (const c of activeContainers) {
        try {
          const maxTop = Math.max(0, (Number(c.scrollHeight) || 0) - (Number(c.clientHeight) || 0));
          const curTop = Number(c.scrollTop) || 0;
          const midTop = curTop + Math.max(240, Math.round((maxTop - curTop) * 0.65));
          c.scrollTop = Math.min(maxTop, midTop);
          dispatchScrollSignals(c);
        } catch (_) {}
      }
      await sleep(20);

      if (lastRow) {
        try {
          lastRow.scrollIntoView({ behavior: "auto", block: "end" });
        } catch (_) {}
      }

      for (const c of activeContainers) {
        try {
          c.scrollTop = Number(c.scrollHeight) || 0;
          dispatchScrollSignals(c);
        } catch (_) {}
      }
      try {
        const docHeight = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0
        );
        if (typeof window.scrollTo === "function") {
          window.scrollTo(0, docHeight);
        }
        window.dispatchEvent(new Event("scroll"));
      } catch (_) {}

      const scrollResult = await waitForNewMembersRows({
        settings,
        previousCount,
        existingKeysSet,
        containers: activeContainers,
        baseTimeoutMs: attempt === 1 ? 2600 : 3200
      });

      if (scrollResult.loaded) {
        await hydrateNewRowsExamineButtons(settings, previousCount);
        const refreshedRows = getLiveMemberRows(settings);
        return {
          loaded: true,
          method: "infinite_scroll",
          rows: refreshedRows,
          addedCount: Math.max(scrollResult.addedCount, refreshedRows.length - previousCount),
          newKeysCount: scrollResult.newKeysCount
        };
      }

      // Also re-check if a Load More button appeared after scrolling to the bottom
      const revealedLoadMore = findLoadMoreButton();
      if (revealedLoadMore) {
        triggerRealisticClick(revealedLoadMore);
        const revealedResult = await waitForNewMembersRows({
          settings,
          previousCount,
          existingKeysSet,
          containers: activeContainers,
          baseTimeoutMs: 3000
        });
        if (revealedResult.loaded) {
          await hydrateNewRowsExamineButtons(settings, previousCount);
          return {
            loaded: true,
            method: "load_more_button",
            rows: getLiveMemberRows(settings),
            addedCount: revealedResult.addedCount,
            newKeysCount: revealedResult.newKeysCount
          };
        }
      }
    }

    // 3. Last-resort fallback: traditional pagination Next button if present and enabled
    const nextPageBtn = findEnabledNextPageButton();
    if (nextPageBtn) {
      const previousSignature = currentRows
        .slice(0, 3)
        .map((r) => normalizeText(r.innerText))
        .join("|");
      await updateStatus({
        portalCursorIndex: 0,
        currentAction: `Advancing to next page of NCD Members for ${patientLabel}`
      });
      await logEvent("Pagination", `Advancing to next page of NCD Members to locate ${patientLabel}...`, "info", patientLabel);
      triggerRealisticClick(nextPageBtn);
      await sleep(30);
      await waitForLoadingClear(settings.timings.elementTimeoutMs);
      const paged = await waitForCondition(() => {
        const nextRows = getLiveMemberRows(settings);
        if (nextRows.length === 0) return false;
        const sigChanged =
          nextRows
            .slice(0, 3)
            .map((r) => normalizeText(r.innerText))
            .join("|") !== previousSignature;
        const hasNewKey = extractRowStableKeys(nextRows).some((k) => !existingKeysSet.has(k));
        return sigChanged || hasNewKey ? nextRows : false;
      }, settings.timings.elementTimeoutMs, "next page of NCD Members").catch(() => null);
      if (paged && paged.length > 0) {
        return {
          loaded: true,
          method: "pagination_next",
          rows: paged,
          addedCount: paged.length,
          newKeysCount: paged.length
        };
      }
    }

    return {
      loaded: false,
      method: "end_of_list",
      rows: getLiveMemberRows(settings),
      addedCount: 0,
      newKeysCount: 0
    };
  }

  function findEnabledNextPageButton() {
    const selectors = [
      "li.page-item:not(.disabled) a[aria-label*='Next' i]",
      "li.pagination-next:not(.disabled) a",
      "button[aria-label*='Next' i]:not(:disabled)",
      ".pagination a[rel='next']",
      ".mat-paginator-navigation-next:not(:disabled)",
      ".p-paginator-next:not(:disabled)"
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && isVisible(el) && isEnabled(el) && !el.closest(".disabled")) return el;
    }
    const candidates = document.querySelectorAll(
      ".pagination a, .pagination button, nav[aria-label*='page' i] button, nav[aria-label*='page' i] a"
    );
    for (const el of candidates) {
      if (!isVisible(el) || !isEnabled(el) || el.closest(".disabled")) continue;
      const txt = normalizeText(el.innerText).toLowerCase();
      if (txt === "next" || txt === "›" || txt === "»" || txt === ">") return el;
    }
    return null;
  }

  function closeOpenExamineMenu() {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    if (document.body) document.body.click();
  }

  function scanMembersListForPreview(selector = "table tbody tr, .table tbody tr, [role='row']", examineText = "Examine") {
    if (!isMembersListPage()) {
      return [];
    }
    const pseudoSettings = { selectors: { examineButtonText: examineText } };
    const rows = Array.from(document.querySelectorAll(selector)).filter(isDataPatientRow);
    return rows.map((row, idx) => {
      const { patientId, ekavachId, patientName } = extractRowPatientIdentity(row, idx);
      const examineBtn = findExamineControlInRow(row, pseudoSettings);
      const examineAvailable = Boolean(examineBtn);
      const disabledReason = examineBtn ? getExamineDisabledReason(examineBtn) : "Examine button not found";
      const examineEnabled = examineAvailable && disabledReason === "";
      const statusLabel = !examineAvailable
        ? "No Examine Button (Auto-Skip)"
        : examineEnabled
        ? "Active Examine (Eligible)"
        : `Examine Disabled (${disabledReason} — Auto-Skip)`;
      return {
        portalRowIndex: idx,
        portalOrder: idx + 1,
        patientId,
        ekavachId,
        patientName,
        examineAvailable,
        examineEnabled,
        disabledReason,
        statusLabel
      };
    });
  }

  async function runMembersListPhase(
    settings,
    state,
    completedIds,
    skippedIds = [],
    needsAttentionIds = [],
    failedIds = [],
    excelData = null,
    disabledSkippedIds = []
  ) {
    closeOpenExamineMenu();
    await waitForLoadingClear(settings.timings.elementTimeoutMs);
    checkPortalHealth();

    const targetTotal = Number(state.targetCount) || 0;
    const disabledPendingPatients = (needsAttentionIds || []).filter((n) => n?.category === "disabled_sections").length;
    if (
      state.completedCount >= targetTotal ||
      (targetTotal > 0 && Number(state.currentSeqIndex) > targetTotal)
    ) {
      await updateStatus({
        status: "completed",
        currentStage:
          disabledPendingPatients > 0
            ? "Batch Finished — Pending Disabled Sections"
            : "Batch Completed — Ready for Review",
        currentField: "",
        currentExcelRow: null,
        currentAction:
          disabledPendingPatients > 0
            ? `Batch finished: ${state.completedCount}/${targetTotal} fully completed, ${disabledPendingPatients} patient(s) have genuinely disabled section(s) pending.`
            : `Completed ${state.completedCount}/${targetTotal} requested sequential screenings`
      });
      stopLoopLocally();
      return;
    }

    const seqIndex = Math.max(1, Number(state.currentSeqIndex) || completedIds.length + disabledPendingPatients + 1);
    const hasExcel = Boolean(excelData && Number(excelData.totalRows) > 0);
    const excelRow = hasExcel ? getSequentialExcelRow(excelData, seqIndex) : null;
    const patientLabel = excelRow?.patientLabel || state.currentPatientLabel || `Patient ${seqIndex}`;

    if (hasExcel && !excelRow) {
      const msg = `No Excel data row exists for ${patientLabel} (Sequential Position #${seqIndex}). Uploaded Excel "${excelData.fileName}" has ${excelData.totalRows} row(s). Automation paused to prevent misaligned data entry.`;
      const pauseContext = buildPauseContext("MAPPING_ROW_MISSING", "Sequential Mapping", msg, {
        seqIndex,
        patientLabel
      });
      await sendBg({ type: "CONTENT_MAPPING_PAUSED", reason: msg, pauseContext });
      renderDockError("MAPPING_ROW_MISSING", "Sequential Mapping", msg, null, pauseContext);
      stopLoopLocally();
      return;
    }

    await updateStatus({
      currentStage: "NCD Members List",
      currentSeqIndex: seqIndex,
      currentPatientLabel: patientLabel,
      currentExcelRow: excelRow?.rowNumber ?? null,
      currentField: "",
      currentAction: `Preparing sequential slot ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""} on NCD Members list`,
      currentPatientId: null,
      currentEkavachId: null,
      currentPatientName: ""
    });

    const completedSet = new Set();
    for (const c of completedIds) {
      if (c?.patientId) completedSet.add(String(c.patientId).toUpperCase());
      if (c?.portalPatientId) completedSet.add(String(c.portalPatientId).toUpperCase());
      if (c?.stableKey) completedSet.add(String(c.stableKey).toUpperCase());
      if (c?.ekavachId) completedSet.add(String(c.ekavachId).toUpperCase());
    }
    const skippedSet = new Set();
    const disabledSkippedSet = new Set();
    const cbacSkippedSet = new Set();
    const operatorSkippedSet = new Set();
    const addSkipIdentityToSet = (targetSet, entry) => {
      if (!entry) return;
      const p = entry.patientId ? String(entry.patientId).toUpperCase() : "";
      const pp = entry.portalPatientId ? String(entry.portalPatientId).toUpperCase() : "";
      const st = entry.stableKey ? String(entry.stableKey).toUpperCase() : "";
      const ek = entry.ekavachId ? String(entry.ekavachId).toUpperCase() : "";
      const fp = entry.fingerprint ? String(entry.fingerprint).toUpperCase() : "";
      if (p) targetSet.add(p);
      if (pp) targetSet.add(pp);
      if (st) targetSet.add(st);
      if (ek) targetSet.add(ek);
      if (fp) targetSet.add(fp);
    };
    for (const d of disabledSkippedIds || []) {
      addSkipIdentityToSet(disabledSkippedSet, d);
      addSkipIdentityToSet(skippedSet, d);
    }
    for (const s of skippedIds || []) {
      addSkipIdentityToSet(skippedSet, s);
      if (s?.category === "fill_cbac" || /\bfill\s*cbac\b/i.test(String(s?.reason || ""))) {
        addSkipIdentityToSet(cbacSkippedSet, s);
      } else if (s?.category === "disabled_examine") {
        addSkipIdentityToSet(disabledSkippedSet, s);
      } else if (s?.category === "operator_next") {
        addSkipIdentityToSet(operatorSkippedSet, s);
      }
    }
    const needsAttentionSet = new Set();
    for (const n of needsAttentionIds) {
      if (n?.patientId) needsAttentionSet.add(String(n.patientId).toUpperCase());
      if (n?.portalPatientId) needsAttentionSet.add(String(n.portalPatientId).toUpperCase());
      if (n?.stableKey) needsAttentionSet.add(String(n.stableKey).toUpperCase());
      if (n?.ekavachId) needsAttentionSet.add(String(n.ekavachId).toUpperCase());
    }
    const failedSet = new Set();
    for (const f of failedIds) {
      if (f?.patientId) failedSet.add(String(f.patientId).toUpperCase());
      if (f?.ekavachId) failedSet.add(String(f.ekavachId).toUpperCase());
    }
    let newlyDisabledInPhase = 0;

    // Wait cleanly for slow-loading patient rows & Examine controls via MutationObserver (0ms fast-path if already rendered!)
    const initialLoadBudgetMs = Math.max(25000, Number(settings?.timings?.elementTimeoutMs) || 25000);
    const immediateRows = !hasActiveSpinner() ? getLiveMemberRows(settings) : [];
    const immediateHasExamine = immediateRows.length > 0 && immediateRows.some((r) => Boolean(findExamineControlInRow(r, settings)));
    if (!immediateHasExamine) {
      await updateStatus({ connectionMessage: "Waiting for Patient Data..." });
      await waitForCondition(() => {
        if (hasActiveSpinner()) return null;
        const found = getLiveMemberRows(settings);
        return found.length > 0 ? found : null;
      }, initialLoadBudgetMs, "NCD Members patient table rows");

      await waitForCondition(() => {
        const liveRows = getLiveMemberRows(settings);
        return liveRows.some((r) => Boolean(findExamineControlInRow(r, settings))) ? true : null;
      }, Math.min(6000, initialLoadBudgetMs), "NCD Members Examine buttons render").catch(() => null);
      await waitForLoadingClear(initialLoadBudgetMs);
      await updateStatus({ connectionMessage: "Automation Running..." });
    }

    const seenStableKeys = new Set();
    let scrollLoadsPerformed = 0;
    const MAX_SCROLL_LOADS_PER_PATIENT = Math.max(
      1,
      Math.min(100, Number(settings?.infiniteScroll?.maxScrollLoadsPerPatient) || 40)
    );
    const examineRecheckMs = Math.max(
      300,
      Math.min(5000, Number(settings?.patientDetection?.examineRecheckMs) || 1200)
    );
    const autoSkipDisabledExamine = settings?.patientDetection?.autoSkipDisabledExamine !== false;

    while (true) {
      checkAborted();
      if (!(await checkTimerAccessBeforeStep("NCD Members List"))) return;
      const rows = getLiveMemberRows(settings);
      if (rows.length === 0) {
        break;
      }

      // Scan currently loaded portal rows for accurate Dashboard metrics (Currently Loaded, Total Detected, Active/Disabled)
      let activeExamineCount = 0;
      let disabledExamineCount = 0;
      let remainingEligibleOnPage = 0;
      const batchEligibleIds = [];
      const batchDetectedIds = [];

      const tableColMap = getTableHeaderColumnMap(rows[0]);
      const rowScanCache = new Array(rows.length);

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const ident = extractRowPatientIdentity(r, i, tableColMap);
        const idK = String(ident.patientId).toUpperCase();
        const ekK = String(ident.ekavachId || "").toUpperCase();
        const stK = String(ident.stableKey || idK).toUpperCase();
        const fpK = String(ident.fingerprint || "").toUpperCase();
        seenStableKeys.add(stK);
        batchDetectedIds.push(stK);

        const exBtn = findExamineControlInRow(r, settings);
        const isActive = Boolean(exBtn && !isExamineButtonTemporarilyLoading(exBtn) && isExamineButtonClickable(exBtn));
        rowScanCache[i] = { ident, exBtn, isActive };
        if (isActive) {
          activeExamineCount++;
          batchEligibleIds.push(ident.patientId);
          if (
            !completedSet.has(idK) &&
            !completedSet.has(stK) &&
            !(ekK && completedSet.has(ekK)) &&
            !cbacSkippedSet.has(idK) &&
            !cbacSkippedSet.has(stK) &&
            !(ekK && cbacSkippedSet.has(ekK)) &&
            !(fpK && cbacSkippedSet.has(fpK)) &&
            !operatorSkippedSet.has(idK) &&
            !operatorSkippedSet.has(stK) &&
            !(ekK && operatorSkippedSet.has(ekK)) &&
            !(fpK && operatorSkippedSet.has(fpK)) &&
            !needsAttentionSet.has(idK) &&
            !(ekK && needsAttentionSet.has(ekK)) &&
            !failedSet.has(idK) &&
            !(ekK && failedSet.has(ekK))
          ) {
            remainingEligibleOnPage++;
          }
        } else if (exBtn && !isExamineButtonTemporarilyLoading(exBtn)) {
          disabledExamineCount++;
        }
      }

      const pendingMetricFlushes = [];
      // Report live scan metrics non-blocking (serialized in background.js metricsWriteQueue)
      pendingMetricFlushes.push(
        sendBg({
          type: "CONTENT_SCAN_METRICS",
          skippedPatients: [],
          eligiblePatientIds: batchEligibleIds,
          detectedPatientIds: batchDetectedIds,
          currentlyLoadedCount: rows.length,
          portalSummary: {
            totalPortalRows: rows.length,
            activeExamineCount,
            disabledExamineCount,
            remainingEligibleCount: remainingEligibleOnPage
          }
        }).catch(() => {})
      );

      const tableHasExamineControls = activeExamineCount + disabledExamineCount > 0;

      // Scan all currently loaded rows sequentially (never resetting Excel seqIndex, never duplicating completed rows)
      let cursor = 0;
      let skippedInPass = 0;
      let lastSkipStatusAt = 0;
      while (cursor < rows.length) {
        checkAborted();
        if (timerExpiredPendingPause) {
          await Promise.allSettled(pendingMetricFlushes.splice(0));
          await handleSafeTimerExpiryPause("NCD Members List", timerExpiredPauseInfo);
          return;
        }
        const row = rows[cursor];
        const portalRowNum = cursor + 1;
        const cachedRow = rowScanCache[cursor];

        const { patientId, ekavachId, patientName, stableKey, fingerprint } = cachedRow
          ? cachedRow.ident
          : extractRowPatientIdentity(row, cursor, tableColMap);
        const idKey = String(patientId).toUpperCase();
        const ekKey = String(ekavachId || "").toUpperCase();
        const stKey = String(stableKey || idKey).toUpperCase();
        const fpKey = String(fingerprint || "").toUpperCase();
        const displayPortal = patientName || ekavachId || patientId || `Portal Row #${portalRowNum}`;

        // Already completed earlier in this batch → skip immediately without scrolling back to top
        if (
          completedSet.has(idKey) ||
          completedSet.has(stKey) ||
          (ekKey && completedSet.has(ekKey))
        ) {
          cursor += 1;
          continue;
        }

        // Already skipped for Fill CBAC earlier in this automation run → skip immediately without re-clicking Examine or consuming an Excel record
        if (
          cbacSkippedSet.has(idKey) ||
          cbacSkippedSet.has(stKey) ||
          (ekKey && cbacSkippedSet.has(ekKey)) ||
          (fpKey && cbacSkippedSet.has(fpKey))
        ) {
          cursor += 1;
          continue;
        }

        // Already skipped by operator via NEXT button in this run → prevent duplicate processing without consuming Excel records
        if (
          operatorSkippedSet.has(idKey) ||
          operatorSkippedSet.has(stKey) ||
          (ekKey && operatorSkippedSet.has(ekKey)) ||
          (fpKey && operatorSkippedSet.has(fpKey))
        ) {
          cursor += 1;
          continue;
        }

        // Fast-path synchronous re-verification for rows already confirmed skipped in this session:
        // reuses the just-scanned Examine control from this pass without duplicate row DOM scans!
        const alreadyVerifiedDisabled =
          disabledSkippedSet.has(idKey) ||
          disabledSkippedSet.has(stKey) ||
          Boolean(ekKey && disabledSkippedSet.has(ekKey)) ||
          Boolean(fpKey && disabledSkippedSet.has(fpKey));
        const alreadyVerifiedSkipped =
          alreadyVerifiedDisabled ||
          skippedSet.has(idKey) ||
          skippedSet.has(stKey) ||
          Boolean(ekKey && skippedSet.has(ekKey)) ||
          Boolean(fpKey && skippedSet.has(fpKey));
        let examineInspection = null;
        if (alreadyVerifiedSkipped && !hasActiveSpinner()) {
          const quickBtn = cachedRow ? cachedRow.exBtn : findExamineControlInRow(row, settings);
          if (!quickBtn || !quickBtn.isConnected) {
            examineInspection = {
              found: false,
              button: null,
              active: false,
              confirmedDisabled: false,
              disabledReason: "Examine button not present"
            };
          } else {
            const quickLoading = isExamineButtonTemporarilyLoading(quickBtn);
            const quickReason = quickLoading ? "Examine button is temporarily loading" : getExamineDisabledReason(quickBtn);
            examineInspection = {
              found: true,
              button: quickBtn,
              active: !quickLoading && quickReason === "",
              confirmedDisabled: !quickLoading && quickReason !== "",
              disabledReason: quickReason
            };
          }
        }
        if (!examineInspection) {
          examineInspection = await inspectRowExamineWithWait(
            row,
            settings,
            examineRecheckMs,
            tableHasExamineControls,
            !alreadyVerifiedSkipped
          );
        }

        // AUTOMATIC SKIP RULE:
        // Count under "Disabled Patients Skipped" ONLY when Examine button is rendered AND confirmed genuinely disabled.
        // Never count missing/unrendered, temporarily loading, Fill CBAC, needs_attention, or failed rows as disabled.
        // NEVER consume or increment Excel Patient Number (seqIndex)!
        let autoSkipReason = "";
        let autoSkipCategory = "";
        if (needsAttentionSet.has(idKey) || needsAttentionSet.has(stKey) || (ekKey && needsAttentionSet.has(ekKey))) {
          autoSkipReason = "Previously processed with pending disabled/attention sections in this session";
          autoSkipCategory = "needs_attention";
        } else if (failedSet.has(idKey) || (ekKey && failedSet.has(ekKey))) {
          autoSkipReason = "Previously failed in this session";
          autoSkipCategory = "failed";
        } else if (!examineInspection.found) {
          autoSkipReason = "Examine button not present (already screened or not rendered)";
          autoSkipCategory = "missing_examine";
        } else if (!examineInspection.active) {
          if (!examineInspection.confirmedDisabled) {
            autoSkipReason = "Examine button temporarily loading/unconfirmed";
            autoSkipCategory = "transient_examine";
          } else {
            if (!autoSkipDisabledExamine) {
              await Promise.allSettled(pendingMetricFlushes.splice(0));
              const disabledPauseMsg = `Portal Row #${portalRowNum} (${displayPortal}) has a disabled Examine button (${examineInspection.disabledReason || "not clickable"}) and Auto-Skip Disabled Patients is turned off in Automation Settings.`;
              const pauseContext = buildPauseContext("EXAMINE_DISABLED_PAUSE", "NCD Members List", disabledPauseMsg, {
                patientId,
                ekavachId,
                patientName,
                seqIndex,
                patientLabel
              });
              await sendBg({ type: "CONTENT_MAPPING_PAUSED", reason: disabledPauseMsg, pauseContext });
              renderDockError("EXAMINE_DISABLED_PAUSE", "NCD Members List", disabledPauseMsg, null, pauseContext);
              stopLoopLocally();
              return;
            }
            autoSkipReason = `Examine button is disabled/inactive (${examineInspection.disabledReason || "not clickable"})`;
            autoSkipCategory = "disabled_examine";
          }
        }

        if (autoSkipReason) {
          let isNewlyRecorded = false;
          if (autoSkipCategory === "disabled_examine") {
            const isNewlyDisabled =
              !disabledSkippedSet.has(idKey) &&
              !disabledSkippedSet.has(stKey) &&
              !(ekKey && disabledSkippedSet.has(ekKey)) &&
              !(fpKey && disabledSkippedSet.has(fpKey));
            if (isNewlyDisabled) {
              isNewlyRecorded = true;
              newlyDisabledInPhase += 1;
              disabledSkippedSet.add(idKey);
              disabledSkippedSet.add(stKey);
              if (ekKey) disabledSkippedSet.add(ekKey);
              if (fpKey) disabledSkippedSet.add(fpKey);
              skippedSet.add(idKey);
              skippedSet.add(stKey);
              if (ekKey) skippedSet.add(ekKey);
              if (fpKey) skippedSet.add(fpKey);
              pendingMetricFlushes.push(
                sendBg({
                  type: "CONTENT_SCAN_METRICS",
                  skippedPatients: [
                    {
                      patientId,
                      stableKey: stKey,
                      ekavachId: ekavachId || "",
                      fingerprint: fpKey,
                      category: "disabled_examine",
                      reason: `Portal Row #${portalRowNum} (${displayPortal}): ${autoSkipReason}`
                    }
                  ],
                  eligiblePatientIds: [],
                  detectedPatientIds: [stKey],
                  currentlyLoadedCount: rows.length
                }).catch(() => {})
              );
              await logEvent(
                "Sequential Mapping",
                `Skipped Portal Row #${portalRowNum} (${displayPortal}) automatically — ${autoSkipReason}. Keeping ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""} for the next active Examine button.`,
                "info",
                patientLabel
              );
            }
          } else if (autoSkipCategory !== "transient_examine") {
            const isNewlySkipped =
              !skippedSet.has(idKey) &&
              !skippedSet.has(stKey) &&
              !(ekKey && skippedSet.has(ekKey)) &&
              !(fpKey && skippedSet.has(fpKey));
            if (isNewlySkipped) {
              isNewlyRecorded = true;
              skippedSet.add(idKey);
              skippedSet.add(stKey);
              if (ekKey) skippedSet.add(ekKey);
              if (fpKey) skippedSet.add(fpKey);
              pendingMetricFlushes.push(
                sendBg({
                  type: "CONTENT_SCAN_METRICS",
                  skippedPatients: [
                    {
                      patientId,
                      stableKey: stKey,
                      ekavachId: ekavachId || "",
                      fingerprint: fpKey,
                      category: autoSkipCategory,
                      reason: `Portal Row #${portalRowNum} (${displayPortal}): ${autoSkipReason}`
                    }
                  ],
                  eligiblePatientIds: [],
                  detectedPatientIds: [stKey],
                  currentlyLoadedCount: rows.length
                }).catch(() => {})
              );
              await logEvent(
                "Sequential Mapping",
                `Skipped Portal Row #${portalRowNum} (${displayPortal}) automatically — ${autoSkipReason}. Keeping ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""} for the next active Examine button.`,
                "info",
                patientLabel
              );
            }
          }

          cursor += 1;
          skippedInPass += 1;
          const nowMs = Date.now();
          if (isNewlyRecorded || skippedInPass % 10 === 0 || nowMs - lastSkipStatusAt >= 400) {
            lastSkipStatusAt = nowMs;
            await updateStatus({
              portalCursorIndex: cursor,
              currentPortalRowNumber: cursor + 1,
              currentAction: `Auto-skipped inactive Portal Row #${portalRowNum} (${displayPortal}) — keeping ${patientLabel} for next active patient`
            });
          }
          continue;
        }

        // Check subscription/timer access right before initiating a new patient screening
        if (!(await checkTimerAccessBeforeStep("NCD Members List"))) return;

        // ACTIVE & ENABLED EXAMINE BUTTON: scroll row cleanly into view without disturbing loaded rows
        try {
          row.scrollIntoView({ behavior: "auto", block: "nearest" });
        } catch (_) {}

        const examineBtn = examineInspection.button;

        await updateStatus({
          currentSeqIndex: seqIndex,
          currentPatientLabel: patientLabel,
          currentExcelRow: excelRow?.rowNumber ?? null,
          currentPortalRowNumber: portalRowNum,
          currentPatientId: patientId,
          currentEkavachId: ekavachId || null,
          currentPatientName: patientName,
          currentStage: "NCD Members List",
          currentAction: `Clicking active Examine for ${patientLabel} → Portal Row #${portalRowNum} (${displayPortal})`
        });
        await logEvent(
          "Sequential Mapping",
          `Active Examine detected on Portal Row #${portalRowNum} (${displayPortal}). Opening menu for ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""}...`,
          "info",
          patientLabel
        );

        const performResult = await openExamineAndFindPerformScreening(
          examineBtn,
          row,
          settings,
          cursor,
          displayPortal
        );

        // FILL CBAC SKIP RULE:
        // If "Fill CBAC" appears after clicking Examine, do NOT click it, close only the temporary popup/menu,
        // skip this patient without consuming an Excel record, prevent repeated Examine clicks in this run,
        // and continue immediately to the next eligible screening patient.
        if (performResult.skippedFillCbac) {
          closeOpenExamineMenu();
          await sleep(30);
          cbacSkippedSet.add(idKey);
          cbacSkippedSet.add(stKey);
          if (ekKey) cbacSkippedSet.add(ekKey);
          if (fpKey) cbacSkippedSet.add(fpKey);
          skippedSet.add(idKey);
          skippedSet.add(stKey);
          if (ekKey) skippedSet.add(ekKey);
          if (fpKey) skippedSet.add(fpKey);

          await sendBg({
            type: "CONTENT_SCAN_METRICS",
            skippedPatients: [
              {
                patientId,
                stableKey: stKey,
                ekavachId: ekavachId || "",
                fingerprint: fpKey,
                category: "fill_cbac",
                reason: `Portal Row #${portalRowNum} (${displayPortal}): Skipped — "Fill CBAC" appeared after clicking Examine`
              }
            ],
            eligiblePatientIds: [],
            detectedPatientIds: [stKey],
            currentlyLoadedCount: rows.length
          }).catch(() => {});

          await logEvent(
            "Sequential Mapping",
            `Skipped Portal Row #${portalRowNum} (${displayPortal}) — "Fill CBAC" appeared after clicking Examine. Keeping ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""} for the next eligible patient.`,
            "info",
            patientLabel
          );

          cursor += 1;
          await updateStatus({
            portalCursorIndex: cursor,
            currentPortalRowNumber: cursor + 1,
            currentPatientId: null,
            currentEkavachId: null,
            currentPatientName: "",
            currentAction: `Skipped Portal Row #${portalRowNum} (${displayPortal}) — Fill CBAC appeared; keeping ${patientLabel} for next eligible patient`
          });
          continue;
        }

        // GENUINE DETECTION FAILURE ON ACTIVE PATIENT:
        // Do NOT skip this active patient and do NOT advance Excel Patient Number! Pause safely with diagnostics.
        if (!performResult.ok) {
          await Promise.allSettled(pendingMetricFlushes.splice(0));
          closeOpenExamineMenu();
          await sleep(200);
          await logEvent(
            "NCD Members List",
            `Paused safely on active Portal Row #${portalRowNum} (${displayPortal}) for ${patientLabel}: ${performResult.reason}`,
            "error",
            patientLabel
          );
          await reportError(
            "PERFORM_SCREENING_NOT_FOUND",
            "NCD Members List",
            `Portal Row #${portalRowNum} (${displayPortal}) has an active Examine button, but "Perform Screening" could not be detected after ${performResult.diagnostics?.retryCount || 3} attempts. Automation paused safely without skipping ${patientLabel}.`,
            performResult.reason,
            patientLabel,
            performResult.diagnostics
          );
          return;
        }

        const performBtn = performResult.performBtn;

        // Flush any queued disabled-patient metric writes BEFORE opening screening tab so counts are 100% persisted
        if (pendingMetricFlushes.length > 0) {
          await Promise.allSettled(pendingMetricFlushes.splice(0));
        }

        // Lock sequential slot in chrome.storage.local BEFORE opening screening tab so order never shifts on tab switch!
        await sendBg({
          type: "LOCK_SEQUENTIAL_SLOT",
          seqIndex,
          patientLabel,
          excelRowNumber: excelRow?.rowNumber ?? null,
          assignedPortalPatientId: patientId,
          assignedStableKey: stKey,
          assignedEkavachId: ekavachId || "",
          assignedPortalName: patientName,
          portalRowIndex: cursor
        });

        await sendBg({
          type: "CONTENT_SCAN_METRICS",
          skippedPatients: [],
          eligiblePatientIds: [patientId],
          detectedPatientIds: [stKey],
          currentlyLoadedCount: rows.length
        }).catch(() => {});

        const expectTabRes = await sendBg({
          type: "EXPECT_NEW_SCREENING_TAB",
          patientId,
          ekavachId: ekavachId || "",
          patientName
        });

        if (expectTabRes && expectTabRes.reuseExistingTab) {
          closeOpenExamineMenu();
          await logEvent(
            "Tab Manager",
            `Prevented duplicate screening tab for ${patientLabel} — switched to already-open CHO Screening tab #${expectTabRes.existingScreeningTabId || "?"}.`,
            "info",
            patientLabel
          );
          stopLoopLocally();
          return;
        }

        await logEvent(
          "Sequential Mapping",
          `Detected "Perform Screening" on Portal Row #${portalRowNum} (${displayPortal}) in ${performResult.attempts} attempt(s). Opening screening tab for ${patientLabel}...`,
          "success",
          patientLabel
        );

        triggerRealisticClick(performBtn);

        // Smart condition-based grace check (returns immediately if new tab focuses or same-tab navigates to screening)
        await waitForCondition(
          () => (isScreeningPage() || document.hidden ? true : null),
          350,
          "screening tab open or same-tab navigation"
        ).catch(() => null);
        if (isScreeningPage()) {
          await sendBg({ type: "CANCEL_NEW_TAB_WAIT" }).catch(() => {});
          return;
        }

        stopLoopLocally();
        return;
      }

      // Flush queued metrics before scrolling/loading more rows or finishing
      if (pendingMetricFlushes.length > 0) {
        await Promise.allSettled(pendingMetricFlushes.splice(0));
      }

      // All currently loaded rows have been processed (completed or disabled/skipped).
      // Automatically trigger Infinite Scroll / Load More to fetch the next batch of patients!
      if (scrollLoadsPerformed >= MAX_SCROLL_LOADS_PER_PATIENT) {
        break;
      }

      const loadResult = await loadMoreMembersRows(settings, seenStableKeys, rows, patientLabel);
      if (loadResult.loaded) {
        scrollLoadsPerformed += 1;
        const delta = Math.max(loadResult.addedCount || 0, loadResult.newKeysCount || 0);
        await logEvent(
          "Infinite Scroll",
          `Loaded +${delta} more patient row(s) via ${loadResult.method.replace(/_/g, " ")} (currently loaded: ${loadResult.rows.length}). Continuing search for ${patientLabel}...`,
          "info",
          patientLabel
        );
        continue;
      }

      // No more patients could be loaded after infinite scroll + Load More + pagination checks
      break;
    }

    const finalRows = getLiveMemberRows(settings);
    const totalDetected = Math.max(seenStableKeys.size, finalRows.length, Number(state.totalDetectedCount) || 0);
    const remainingCount = Math.max(0, Number(state.targetCount || 0) - Number(state.completedCount || 0));
    const disabledTotal = Math.max(
      (disabledSkippedIds || []).length + newlyDisabledInPhase,
      Number(state.disabledSkippedCount ?? state.skippedCount ?? 0)
    );
    const endMsg = `No more patients available on the NCD Members page. Uploaded target: ${state.targetCount}, Successfully screened: ${state.completedCount}, Pending: ${remainingCount}, Disabled patients skipped: ${disabledTotal}, Total patients detected: ${totalDetected}.`;
    const endPauseContext = buildPauseContext("END_OF_MEMBERS_LIST", "NCD Members List", endMsg, {
      seqIndex,
      patientLabel
    });
    await sendBg({ type: "CONTENT_MAPPING_PAUSED", reason: endMsg, pauseContext: endPauseContext });
    renderDockError("END_OF_MEMBERS_LIST", "NCD Members List", endMsg, null, endPauseContext);
    stopLoopLocally();
  }

  /* --------------------------------------------------------------------------
   * Phase B: 7 Dynamic Screening Section Handlers (All Preserve Pre-Filled Data!)
   * -------------------------------------------------------------------------- */

  // 1. PERSONAL HISTORY (Auto-Save & Continue using Excel / existing portal values; preserves all existing data)
  async function handlePersonalHistorySection(settings, patientId, authorizedRecord, excelRow, ekavachId = "", patientName = "") {
    const stage = "Personal History";
    const autoMode = settings.autoSaveContinue !== false;
    await waitForSectionFieldsReady("personal_history", settings);
    const sectionRoot = getActiveFormRoot("personal_history");
    await ensureHealthInfrastructure(settings, stage, patientId, sectionRoot, "personal_history");
    const historyAudit = [];
    for (const item of MEDICAL_HISTORY_FIELDS) {
      const group = findRadioGroupByLabel(item.patterns, sectionRoot) || findRadioGroupByLabel(item.patterns);
      if (!group) continue;
      const existing = group.currentValue;
      historyAudit.push({
        key: item.key,
        label: item.label,
        existingAnswer: existing,
        proposedAnswer: existing || settings.medicalHistory[item.key] || "No",
        preserved: Boolean(existing),
        group
      });
    }

    const heightInput =
      findTextInputByLabel(["Height (in cms)", "Height (cm)", "Height"], sectionRoot) ||
      findTextInputByLabel(["Height (in cms)", "Height (cm)", "Height"]);
    const weightInput =
      findTextInputByLabel(["Weight (in Kgs)", "Weight (kg)", "Weight"], sectionRoot) ||
      findTextInputByLabel(["Weight (in Kgs)", "Weight (kg)", "Weight"]);
    if (!heightInput || !weightInput) {
      throw Object.assign(new Error("Could not locate Height (in cms) or Weight (in Kgs) inputs under Personal Examination."), {
        code: "MISSING_FIELD"
      });
    }

    const existingHeight = normalizeText(heightInput.value);
    const existingWeight = normalizeText(weightInput.value);

    const heightRes = await resolveNumericField({
      existingPortalValue: existingHeight,
      excelRow,
      authorizedRecord,
      fieldKey: "height",
      fieldLabel: "Height",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (heightRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...heightRes };
    }

    const weightRes = await resolveNumericField({
      existingPortalValue: existingWeight,
      excelRow,
      authorizedRecord,
      fieldKey: "weight",
      fieldLabel: "Weight",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (weightRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...weightRes };
    }

    const resolvedHeight = heightRes.value;
    const resolvedWeight = weightRes.value;

    let finalHistory = {};
    let finalHeight = resolvedHeight;
    let finalWeight = resolvedWeight;

    if (!autoMode || !resolvedHeight || !resolvedWeight) {
      const missingFields = [];
      if (!resolvedHeight) missingFields.push("Height (cm)");
      if (!resolvedWeight) missingFields.push("Weight (kg)");

      const opResult = await requestOperatorTask({
        kind: "personal_history_verify",
        stage,
        patientId: ekavachId || patientId,
        title: missingFields.length
          ? `Actual Measurements Required (${missingFields.join(" & ")})`
          : "Verify Personal History & Measurements",
        instructions:
          "Existing filled values are preserved. Enter actual measured Height/Weight only (never randomly generated), or mark Needs Attention to continue the batch.",
        data: {
          historyAudit,
          existingHeight: resolvedHeight,
          existingWeight: resolvedWeight,
          heightPreserved: Boolean(existingHeight),
          weightPreserved: Boolean(existingWeight),
          allowNeedsAttention: true
        }
      });

      if (opResult.decision === "needs_attention") {
        return {
          type: "needs_attention",
          stage,
          missingFields,
          reason: `Missing required actual measurement(s): ${missingFields.join(", ") || "Personal History"}`
        };
      }

      finalHistory = opResult.payload.medicalHistory || {};
      finalHeight = existingHeight || String(opResult.payload.height || "").trim();
      finalWeight = existingWeight || String(opResult.payload.weight || "").trim();
    }

    await updateStatus({
      currentField: "Personal History Questions",
      currentAction: "Applying Personal History defaults (preserving existing)"
    });
    for (const item of historyAudit) {
      if (item.preserved) continue;
      const cachedGroup = item.group && item.group.container?.isConnected ? item.group : null;
      const group = cachedGroup || findRadioGroupByLabel(MEDICAL_HISTORY_FIELDS.find((f) => f.key === item.key).patterns, sectionRoot) || findRadioGroupByLabel(MEDICAL_HISTORY_FIELDS.find((f) => f.key === item.key).patterns);
      const val = finalHistory[item.key] || item.proposedAnswer;
      if (group && !group.currentValue) {
        await setRadioAnswer(group, val);
      }
    }

    if (!existingHeight) {
      if (!Number.isFinite(parseFloat(finalHeight))) {
        throw Object.assign(new Error("Actual measured Height (cm) is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Height (in cms)",
        currentAction: `Filling Height (${finalHeight} cm)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(heightInput, finalHeight);
    }
    if (!existingWeight) {
      if (!Number.isFinite(parseFloat(finalWeight))) {
        throw Object.assign(new Error("Actual measured Weight (kg) is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Weight (in Kgs)",
        currentAction: `Filling Weight (${finalWeight} kg)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(weightInput, finalWeight);
    }

    // Pre-submit Angular validation check & authorized-only re-sync (never invents answers or bypasses validation)
    await sleep(15);
    const phFormScope = heightInput.closest?.("form") || sectionRoot;
    const phInfraPre = inspectSectionHealthInfrastructureControl("personal_history", phFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
    if (!phInfraPre.isAngularRecognizedValid || !phInfraPre.isDesiredSelected) {
      await ensureHealthInfrastructure(settings, stage, patientId, phFormScope, "personal_history", {
        preferredElement: phInfraPre.control || null
      });
    }
    const phValidation = inspectActiveFormValidationState("personal_history", [heightInput, weightInput]);
    if (phValidation.hasErrors) {
      let resyncedAuthorized = false;
      const invalidLabelsCombined = phValidation.invalidFields
        .map((f) => `${f.label} ${f.controlName} ${f.ngModel}`.toLowerCase())
        .join(" | ");

      if (/health\s*infra|facility|subcenter|hwc|phc|chc|infra/i.test(invalidLabelsCombined)) {
        await ensureHealthInfrastructure(settings, stage, patientId, phFormScope, "personal_history");
        resyncedAuthorized = true;
      }

      if (!existingHeight && /height/i.test(invalidLabelsCombined) && Number.isFinite(parseFloat(finalHeight))) {
        await setAngularInputValue(heightInput, finalHeight);
        resyncedAuthorized = true;
      }

      if (!existingWeight && /weight/i.test(invalidLabelsCombined) && Number.isFinite(parseFloat(finalWeight))) {
        await setAngularInputValue(weightInput, finalWeight);
        resyncedAuthorized = true;
      }

      // Re-check any configured Medical History radio questions that Angular left unchecked/invalid
      for (const item of MEDICAL_HISTORY_FIELDS) {
        const group = findRadioGroupByLabel(item.patterns, sectionRoot) || findRadioGroupByLabel(item.patterns);
        if (group && !group.currentValue) {
          const desired = finalHistory[item.key] || settings.medicalHistory?.[item.key] || "No";
          await setRadioAnswer(group, desired);
          resyncedAuthorized = true;
        }
      }

      if (resyncedAuthorized) {
        await waitForCondition(
          () => !inspectActiveFormValidationState("personal_history", [heightInput, weightInput]).hasErrors,
          1200,
          "Personal History Angular form validity update"
        ).catch(() => null);
      }
    }

    await logEvent(
      stage,
      `Personal History populated (pre-filled preserved${excelRow ? `; Excel Row #${excelRow.rowNumber}` : authorizedRecord?.height || authorizedRecord?.weight ? "; authorized record" : ""}).`,
      "info",
      ekavachId || patientId
    );
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    return await clickSaveAndInspectTransition("personal_history", settings, patientId, [heightInput, weightInput], {
      excelRow,
      fieldsVerified: true,
      preservedExisting: Boolean(existingHeight || existingWeight)
    });
  }

  // 2. HYPERTENSION (Exact actual Excel values without preset min/max blocks; preserve pre-filled; CONFIRM ACTION always operator-approved)
  async function handleHypertensionSection(settings, patientId, authorizedRecord, excelRow, ekavachId = "", patientName = "") {
    const stage = "Hypertension";
    const autoMode = settings.autoSaveContinue !== false;
    await waitForSectionFieldsReady("hypertension", settings);
    const sectionRoot = getActiveFormRoot("hypertension");
    await ensureHealthInfrastructure(settings, stage, patientId, sectionRoot, "hypertension");
    const sysInput =
      findTextInputByLabel(["Systolic BP (mmHg)", "Systolic BP", "Systolic"], sectionRoot) ||
      findTextInputByLabel(["Systolic BP (mmHg)", "Systolic BP", "Systolic"]);
    const diaInput =
      findTextInputByLabel(["Diastolic BP (mmHg)", "Diastolic BP", "Diastolic"], sectionRoot) ||
      findTextInputByLabel(["Diastolic BP (mmHg)", "Diastolic BP", "Diastolic"]);
    const hrInput =
      findTextInputByLabel(["Heart Rate (BPM)", "Heart Rate", "Pulse"], sectionRoot) ||
      findTextInputByLabel(["Heart Rate (BPM)", "Heart Rate", "Pulse"]);

    if (!sysInput || !diaInput || !hrInput) {
      throw Object.assign(new Error("Could not locate Systolic BP, Diastolic BP, or Heart Rate inputs on Hypertension section."), {
        code: "MISSING_FIELD"
      });
    }

    const existingSystolic = normalizeText(sysInput.value);
    const existingDiastolic = normalizeText(diaInput.value);
    const existingHeartRate = normalizeText(hrInput.value);

    const sysRes = await resolveNumericField({
      existingPortalValue: existingSystolic,
      excelRow,
      authorizedRecord,
      fieldKey: "systolic",
      fieldLabel: "Systolic BP",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (sysRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...sysRes };
    }

    const diaRes = await resolveNumericField({
      existingPortalValue: existingDiastolic,
      excelRow,
      authorizedRecord,
      fieldKey: "diastolic",
      fieldLabel: "Diastolic BP",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (diaRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...diaRes };
    }

    const hrRes = await resolveNumericField({
      existingPortalValue: existingHeartRate,
      excelRow,
      authorizedRecord,
      fieldKey: "heartRate",
      fieldLabel: "Heart Rate",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (hrRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...hrRes };
    }

    let finalSys = sysRes.value;
    let finalDia = diaRes.value;
    let finalHr = hrRes.value;

    if (!autoMode || !finalSys || !finalDia || !finalHr) {
      const missingFields = [];
      if (!finalSys) missingFields.push("Systolic BP");
      if (!finalDia) missingFields.push("Diastolic BP");
      if (!finalHr) missingFields.push("Heart Rate");

      const opResult = await requestOperatorTask({
        kind: "hypertension_input",
        stage,
        patientId: ekavachId || patientId,
        title: missingFields.length
          ? `Actual BP / HR Required (${missingFields.join(", ")})`
          : "Verify Blood Pressure & Heart Rate",
        instructions:
          "Existing filled readings are preserved. Enter actual measured readings only (never random), or mark Needs Attention to continue the batch.",
        data: {
          existingSystolic: finalSys,
          existingDiastolic: finalDia,
          existingHeartRate: finalHr,
          systolicPreserved: Boolean(existingSystolic),
          diastolicPreserved: Boolean(existingDiastolic),
          heartRatePreserved: Boolean(existingHeartRate),
          allowNeedsAttention: true
        }
      });

      if (opResult.decision === "needs_attention") {
        return {
          type: "needs_attention",
          stage,
          missingFields,
          reason: `Missing required actual clinical reading(s): ${missingFields.join(", ") || "Hypertension"}`
        };
      }

      finalSys = existingSystolic || String(opResult.payload.systolic || "").trim();
      finalDia = existingDiastolic || String(opResult.payload.diastolic || "").trim();
      finalHr = existingHeartRate || String(opResult.payload.heartRate || "").trim();
    }

    if (!existingSystolic) {
      if (!Number.isFinite(parseFloat(finalSys))) {
        throw Object.assign(new Error("Actual measured Systolic BP is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Systolic BP (mmHg)",
        currentAction: `Filling Systolic BP (${finalSys} mmHg)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(sysInput, finalSys);
    }
    if (!existingDiastolic) {
      if (!Number.isFinite(parseFloat(finalDia))) {
        throw Object.assign(new Error("Actual measured Diastolic BP is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Diastolic BP (mmHg)",
        currentAction: `Filling Diastolic BP (${finalDia} mmHg)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(diaInput, finalDia);
    }
    if (!existingHeartRate) {
      if (!Number.isFinite(parseFloat(finalHr))) {
        throw Object.assign(new Error("Actual measured Heart Rate is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Heart Rate (BPM)",
        currentAction: `Filling Heart Rate (${finalHr} BPM)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(hrInput, finalHr);
    }

    // Pre-submit Hypertension Health Infrastructure validation re-sync (global PETHIYA rule)
    await sleep(15);
    const htnFormScope = sysInput.closest?.("form") || getActiveFormRoot("hypertension");
    const htnInfraPre = inspectSectionHealthInfrastructureControl("hypertension", htnFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
    const htnValCheck = inspectActiveFormValidationState("hypertension", [sysInput, diaInput, hrInput]);
    if (
      !htnInfraPre.isAngularRecognizedValid ||
      !htnInfraPre.isDesiredSelected ||
      htnValCheck.invalidFields.some((f) => /health\s*infra|facility|subcenter|hwc|phc|chc|infra/i.test(`${f.label} ${f.controlName} ${f.ngModel}`))
    ) {
      await ensureHealthInfrastructure(settings, stage, patientId, htnFormScope, "hypertension", {
        preferredElement: htnInfraPre.control || null
      });
      await waitForCondition(() => {
        const fresh = inspectSectionHealthInfrastructureControl("hypertension", htnFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
        return Boolean(fresh.isAngularRecognizedValid && fresh.isDesiredSelected);
      }, 1000, "Hypertension Health Infrastructure Angular validation clearance").catch(() => null);
    }

    await logEvent(
      stage,
      `Hypertension readings verified and entered${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""}.`,
      "info",
      ekavachId || patientId
    );
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    return await clickSaveAndInspectTransition("hypertension", settings, patientId, [sysInput, diaInput, hrInput], {
      excelRow,
      fieldsVerified: true,
      preservedExisting: Boolean(existingSystolic || existingDiastolic || existingHeartRate)
    });
  }

  const DIABETES_HEALTH_INFRA_LABELS = ["Health Infrastructure", "Health Facility", "Facility"];

  function isDiabetesHealthInfraDescriptor(rawMeta) {
    const meta = String(rawMeta || "").toLowerCase();
    if (!meta) return false;
    if (/(?:health\s*)?infra(?:structure)?\s*type|facility\s*type|type\s*of\s*(?:health\s*)?infra|infratype|facilitytype/i.test(meta)) {
      return false;
    }
    return /health\s*infra|healthinfra|infra_?id|infraid|health\s*facility|facility|subcenter|hwc|phc|chc/i.test(meta);
  }

  function describeDropdownElement(el) {
    if (!el) return "none";
    const tag = String(el.tagName || "el").toLowerCase();
    const id = el.getAttribute?.("id") ? `#${el.getAttribute("id")}` : "";
    const name = el.getAttribute?.("name") ? `[name="${el.getAttribute("name")}"]` : "";
    const ngModel = el.getAttribute?.("ng-model") ? `[ng-model="${el.getAttribute("ng-model")}"]` : "";
    const fcn = el.getAttribute?.("formcontrolname") ? `[formcontrolname="${el.getAttribute("formcontrolname")}"]` : "";
    return `${tag}${id}${name}${ngModel}${fcn}`;
  }

  function findDiabetesHealthInfraControlFallback(scopeRoot) {
    if (!scopeRoot || !scopeRoot.querySelectorAll) return null;
    const candidates = Array.from(
      scopeRoot.querySelectorAll(
        "select, ng-select, .ng-select, .select2-container, .chosen-container, .ui-select-container, mat-select, .mat-select, .mat-mdc-select, p-dropdown, .p-dropdown, .bootstrap-select"
      )
    ).filter((el) => !isInsideExtensionDock(el) && !isInsidePortalModal(el));

    let bestEl = null;
    let bestScore = -1;
    for (const el of candidates) {
      const label = extractControlDisplayLabel(el, scopeRoot);
      const meta = `${label} ${el.getAttribute?.("id") || ""} ${el.getAttribute?.("name") || ""} ${el.getAttribute?.("ng-model") || ""} ${el.getAttribute?.("formcontrolname") || ""} ${el.getAttribute?.("aria-label") || ""}`;
      if (!isDiabetesHealthInfraDescriptor(meta)) continue;

      let score = 10;
      if (el.tagName === "SELECT") score += 4;
      if (el.classList?.contains("ng-invalid-required")) score += 8;
      if (el.classList?.contains("ng-invalid")) score += 4;
      if (/^health\s*infrastructure\b/i.test(label.trim())) score += 10;
      if (isVisible(el)) score += 3;
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    return bestEl;
  }

  function inspectDiabetesHealthInfrastructureControl(
    scopeRoot = null,
    preferredElement = null,
    desiredInfra = GLOBAL_HEALTH_INFRASTRUCTURE
  ) {
    return inspectSectionHealthInfrastructureControl("diabetes", scopeRoot, preferredElement, desiredInfra);
  }

  // Dedicated Diabetes Health Infrastructure verification & authorized exact PETHIYA selection
  async function ensureDiabetesHealthInfrastructure(
    settings,
    stage,
    patientId,
    scopeRoot = null,
    { preferredElement = null } = {}
  ) {
    return await ensureHealthInfrastructure(settings, stage, patientId, scopeRoot, "diabetes", {
      preferredElement
    });
  }

  // 3. DIABETES (ONLY Random field considered; Fasting, Post-Prandial, HbA1C, Status untouched)
  async function handleDiabetesSection(settings, patientId, authorizedRecord, excelRow, ekavachId = "", patientName = "") {
    const stage = "Diabetes";
    const autoMode = settings.autoSaveContinue !== false;
    const desiredInfra = GLOBAL_HEALTH_INFRASTRUCTURE;
    await waitForSectionFieldsReady("diabetes", settings);

    const sectionRoot = getActiveFormRoot("diabetes");
    const randomInput =
      findTextInputByLabel(DIABETES_RANDOM_LABELS, sectionRoot) ||
      findTextInputByLabel(DIABETES_RANDOM_LABELS, document);
    if (!randomInput) {
      throw Object.assign(new Error('Could not locate "Random" Blood Sugar input on Diabetes section.'), {
        code: "MISSING_FIELD"
      });
    }

    const diabetesFormScope = randomInput.closest?.("form") || sectionRoot;
    const initialValCheck = inspectActiveFormValidationState("diabetes", [randomInput]);
    const initialInvalidInfra = initialValCheck.invalidFields.find((f) =>
      isDiabetesHealthInfraDescriptor(`${f.label} ${f.controlName} ${f.ngModel}`)
    );

    await ensureDiabetesHealthInfrastructure(settings, stage, patientId, diabetesFormScope, {
      preferredElement: initialInvalidInfra?.element || null
    });

    const existingRandom = normalizeText(randomInput.value);
    const rbsRes = await resolveNumericField({
      existingPortalValue: existingRandom,
      excelRow,
      authorizedRecord,
      fieldKey: "randomGlucose",
      fieldLabel: "Random Blood Sugar",
      section: stage,
      patientId,
      ekavachId,
      patientName
    });
    if (rbsRes.status === "invalid") {
      return { type: "invalid_excel_data", stage, ...rbsRes };
    }

    let finalRandom = rbsRes.value;

    if (!autoMode || !finalRandom) {
      const missingFields = !finalRandom ? ["Random Blood Glucose"] : [];
      const opResult = await requestOperatorTask({
        kind: "diabetes_input",
        stage,
        patientId: ekavachId || patientId,
        title: missingFields.length ? "Actual Random Blood Glucose Required" : "Verify Random Blood Glucose",
        instructions:
          "Only Random Blood Glucose is considered. Fasting, Post-Prandial, HbA1c, and Status remain untouched. Enter actual reading or mark Needs Attention to continue batch.",
        data: {
          existingRandom: finalRandom,
          randomPreserved: Boolean(existingRandom),
          allowNeedsAttention: true
        }
      });

      if (opResult.decision === "needs_attention") {
        return {
          type: "needs_attention",
          stage,
          missingFields,
          reason: "Missing required actual Random Blood Glucose reading"
        };
      }
      finalRandom = existingRandom || String(opResult.payload.randomGlucose || "").trim();
    }

    if (!existingRandom) {
      if (!Number.isFinite(parseFloat(finalRandom))) {
        throw Object.assign(new Error("Actual measured Random Blood Glucose is required."), { code: "INVALID_MEASUREMENT" });
      }
      await updateStatus({
        currentField: "Random Blood Sugar",
        currentAction: `Filling Random Blood Sugar (${finalRandom} mg/dL)${excelRow ? ` from Excel Row #${excelRow.rowNumber}` : ""}`
      });
      await setAngularInputValue(randomInput, finalRandom);
    }

    // Strict Diabetes Pre-Submit Validation Gate + Bounded Post-Click Auto-Recovery:
    // Re-acquire live DOM references (handles Angular re-render after Random Blood Sugar entry),
    // verify BOTH DOM and MAIN-world AngularJS ngModel state for Health Infrastructure BEFORE Save & Continue,
    // and if clicking Save & Continue triggers delayed Angular ng-submitted validation on Health Infrastructure,
    // automatically re-select PETHIYA and retry Save & Continue cleanly without forcing manual RESUME.
    const MAX_DIABETES_SUBMIT_RECOVERIES = 3;
    for (let submitAttempt = 1; submitAttempt <= MAX_DIABETES_SUBMIT_RECOVERIES; submitAttempt++) {
      checkAborted();
      await sleep(15);
      if (hasActiveSpinner()) {
        await waitForLoadingClear(8000);
      }

      const liveRandomInput =
        (randomInput && randomInput.isConnected ? randomInput : null) ||
        findTextInputByLabel(DIABETES_RANDOM_LABELS, getActiveFormRoot("diabetes")) ||
        findTextInputByLabel(DIABETES_RANDOM_LABELS, document);
      const preSubmitAnchors = liveRandomInput ? [liveRandomInput] : [];
      const preSubmitDiabetesForm = liveRandomInput?.closest?.("form") || getActiveFormRoot("diabetes");

      let diabetesValCheck = inspectActiveFormValidationState("diabetes", preSubmitAnchors);
      let invalidInfraEntry = diabetesValCheck.invalidFields.find((f) =>
        isDiabetesHealthInfraDescriptor(`${f.label} ${f.controlName} ${f.ngModel}`)
      );
      let infraPreCheck = inspectDiabetesHealthInfrastructureControl(
        preSubmitDiabetesForm,
        invalidInfraEntry?.element || null,
        desiredInfra
      );
      let infraMwInvalid = false;
      const preMwTarget = infraPreCheck.backingSelect || infraPreCheck.control;
      if (preMwTarget && preMwTarget.isConnected) {
        const mwPre = await requestMainWorldNgInspect(preMwTarget, 800);
        if (
          mwPre &&
          mwPre.available &&
          mwPre.inspection?.hasNgModel &&
          (mwPre.inspection.ngModelInvalid || mwPre.inspection.ngModelRequiredError)
        ) {
          infraMwInvalid = true;
        }
      }

      if (!infraPreCheck.isAngularRecognizedValid || !infraPreCheck.isDesiredSelected || Boolean(invalidInfraEntry) || infraMwInvalid) {
        await logEvent(
          stage,
          `Pre-submit Diabetes Health Infrastructure re-verification triggered (pass ${submitAttempt}/${MAX_DIABETES_SUBMIT_RECOVERIES}; ${infraPreCheck.diagnosticSummary}${infraMwInvalid ? " | ngModelInvalid=true" : ""}).`,
          "warn",
          ekavachId || patientId
        );
        await ensureDiabetesHealthInfrastructure(settings, stage, patientId, preSubmitDiabetesForm, {
          preferredElement: invalidInfraEntry?.element || infraPreCheck.control || null
        });
        await waitForCondition(() => {
          if (hasActiveSpinner()) return null;
          const freshInsp = inspectDiabetesHealthInfrastructureControl(
            preSubmitDiabetesForm,
            invalidInfraEntry?.element?.isConnected ? invalidInfraEntry.element : null,
            desiredInfra
          );
          const freshVal = inspectActiveFormValidationState("diabetes", preSubmitAnchors);
          const stillFlagged = freshVal.invalidFields.some((f) =>
            isDiabetesHealthInfraDescriptor(`${f.label} ${f.controlName} ${f.ngModel}`)
          );
          return freshInsp.isAngularRecognizedValid && freshInsp.isDesiredSelected && !stillFlagged ? freshInsp : null;
        }, 1200, "Diabetes Health Infrastructure Angular validation clearance").catch(() => null);

        diabetesValCheck = inspectActiveFormValidationState("diabetes", preSubmitAnchors);
        invalidInfraEntry = diabetesValCheck.invalidFields.find((f) =>
          isDiabetesHealthInfraDescriptor(`${f.label} ${f.controlName} ${f.ngModel}`)
        );
        infraPreCheck = inspectDiabetesHealthInfrastructureControl(
          preSubmitDiabetesForm,
          invalidInfraEntry?.element || null,
          desiredInfra
        );
        infraMwInvalid = false;
        const postMwTarget = infraPreCheck.backingSelect || infraPreCheck.control;
        if (postMwTarget && postMwTarget.isConnected) {
          const mwPost = await requestMainWorldNgInspect(postMwTarget, 800);
          if (
            mwPost &&
            mwPost.available &&
            mwPost.inspection?.hasNgModel &&
            (mwPost.inspection.ngModelInvalid || mwPost.inspection.ngModelRequiredError)
          ) {
            infraMwInvalid = true;
          }
        }
      }

      // Never click Save & Continue if Diabetes Health Infrastructure is STILL invalid or not PETHIYA in Angular!
      if (!infraPreCheck.isAngularRecognizedValid || !infraPreCheck.isDesiredSelected || Boolean(invalidInfraEntry) || infraMwInvalid) {
        if (submitAttempt < MAX_DIABETES_SUBMIT_RECOVERIES) {
          await sleep(140 * submitAttempt);
          continue;
        }
        const exactReason = invalidInfraEntry
          ? `Portal validation error – Health Infrastructure (${invalidInfraEntry.reasons.join("; ")}) [${infraPreCheck.diagnosticSummary}]`
          : `Portal validation error – Health Infrastructure did not register exact "${desiredInfra}" as valid in Angular [${infraPreCheck.diagnosticSummary}${infraMwInvalid ? " | ngModelInvalid=true" : ""}]`;
        throw Object.assign(new Error(exactReason), {
          code: "MANDATORY_FIELD_REQUIRED",
          pauseDetails: {
            section: stage,
            field: "Health Infrastructure",
            requiredValue: desiredInfra,
            reason: exactReason,
            attempts: 5
          }
        });
      }

      // Check any other required invalid field on the Diabetes form before submitting
      if (diabetesValCheck.invalidFields.length > 0) {
        const firstInvalid = diabetesValCheck.invalidFields[0];
        const otherReason = `Portal validation error – ${diabetesValCheck.summary}`;
        throw Object.assign(new Error(otherReason), {
          code: "MANDATORY_FIELD_REQUIRED",
          pauseDetails: {
            section: stage,
            field: firstInvalid?.label || "Diabetes Form",
            reason: otherReason
          }
        });
      }

      await logEvent(
        stage,
        `Diabetes Random Blood Sugar & Health Infrastructure ("${infraPreCheck.currentValue}") verified valid${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""} (Fasting/PP/HbA1C/Status untouched).`,
        "info",
        ekavachId || patientId
      );
      const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
      if (preSaveDelay > 0) await sleep(preSaveDelay);

      try {
        return await clickSaveAndInspectTransition("diabetes", settings, patientId, preSubmitAnchors, {
          excelRow,
          fieldsVerified: true,
          preservedExisting: Boolean(existingRandom)
        });
      } catch (saveErr) {
        if (saveErr?.isAbort) throw saveErr;
        const errField = String(saveErr?.pauseDetails?.field || "");
        const errText = `${errField} ${saveErr?.message || ""} ${saveErr?.pauseDetails?.reason || ""}`;
        const isInfraValidationError =
          saveErr?.code === "MANDATORY_FIELD_REQUIRED" &&
          (isDiabetesHealthInfraDescriptor(errText) || /health\s*infra/i.test(errText));

        if (isInfraValidationError && submitAttempt < MAX_DIABETES_SUBMIT_RECOVERIES) {
          // Verify Diabetes did not already transition/save before attempting automatic recovery
          if (isMembersListPage()) {
            return { type: "returned_to_members", text: "Portal navigated to Members list after Diabetes save" };
          }
          const activeNow = detectActiveScreeningSection();
          if (activeNow !== "unknown" && activeNow !== "diabetes") {
            return {
              type: "section_changed",
              nextSection: activeNow,
              text: `Portal transitioned from Diabetes to ${SECTION_DISPLAY_NAMES[activeNow] || activeNow}`
            };
          }
          await logEvent(
            stage,
            `Diabetes post-click validation flagged Health Infrastructure (attempt ${submitAttempt}/${MAX_DIABETES_SUBMIT_RECOVERIES}). Automatically re-selecting "${desiredInfra}" and retrying without pausing...`,
            "warn",
            ekavachId || patientId
          );
          await sleep(120 * submitAttempt);
          continue;
        }
        throw saveErr;
      }
    }
  }

  // 4. ORAL (Auto-Save & Continue with configured default; preserves existing answer)
  async function handleOralSection(settings, patientId) {
    const stage = "Oral";
    const autoMode = settings.autoSaveContinue !== false;
    await waitForSectionFieldsReady("oral", settings);
    const sectionRoot = getActiveFormRoot("oral");
    await ensureHealthInfrastructure(settings, stage, patientId, sectionRoot, "oral");
    const mouthGroup =
      findRadioGroupByLabel(["Any issues in mouth?", "Any issues in mouth", "issues in mouth"], sectionRoot) ||
      findRadioGroupByLabel(["Any issues in mouth?", "Any issues in mouth", "issues in mouth"]);
    if (!mouthGroup) {
      throw Object.assign(new Error('Could not locate "Any issues in mouth?" radio group on Oral section.'), {
        code: "MISSING_FIELD"
      });
    }

    const existing = mouthGroup.currentValue;
    let chosenAnswer = existing || settings.oralMouthIssue || "No";

    if (!autoMode) {
      const opResult = await requestOperatorTask({
        kind: "oral_verify",
        stage,
        patientId,
        title: "Verify Oral Examination",
        instructions:
          'Select "No" only if the patient’s oral examination confirms no mouth issue. Any pre-filled answer is preserved unchanged.',
        data: {
          existingAnswer: existing,
          proposedAnswer: chosenAnswer,
          preserved: Boolean(existing)
        }
      });
      chosenAnswer = opResult.payload.oralMouthIssue || chosenAnswer;
    }

    await updateStatus({
      currentField: "Any issues in mouth?",
      currentAction: "Applying Oral section & clicking Save & Continue"
    });
    if (!existing) {
      await setRadioAnswer(mouthGroup, chosenAnswer);
    }

    await sleep(15);
    const oralFormScope = mouthGroup.container?.closest?.("form") || getActiveFormRoot("oral");
    const oralInfraPre = inspectSectionHealthInfrastructureControl("oral", oralFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
    if (!oralInfraPre.isAngularRecognizedValid || !oralInfraPre.isDesiredSelected) {
      await ensureHealthInfrastructure(settings, stage, patientId, oralFormScope, "oral", {
        preferredElement: oralInfraPre.control || null
      });
    }

    await logEvent(
      stage,
      existing ? `Preserved existing Oral answer ("${existing}").` : `Set "Any issues in mouth?" to "${chosenAnswer}".`,
      "info",
      patientId
    );
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    return await clickSaveAndInspectTransition("oral", settings, patientId, [mouthGroup.container], {
      fieldsVerified: true,
      preservedExisting: Boolean(existing),
      excelVerificationStatus: "Verified (Oral default / portal-preserved)"
    });
  }

  // 5. BREAST (Female only — Health Infrastructure ONLY; leave all other fields untouched!)
  async function handleBreastSection(settings, patientId) {
    const stage = "Breast";
    const autoMode = settings.autoSaveContinue !== false;
    await waitForSectionFieldsReady("breast", settings);
    const sectionRoot = getActiveFormRoot("breast");
    const infraRes = await ensureHealthInfrastructure(settings, stage, patientId, sectionRoot, "breast");
    const infraInspection = readCurrentDropdownValue(["Health Infrastructure", "Health Facility", "Facility"], sectionRoot);
    const breastAnchors = infraInspection?.found?.container ? [infraInspection.found.container] : [];

    if (!autoMode) {
      await requestOperatorTask({
        kind: "breast_verify",
        stage,
        patientId,
        title: "Breast Section — Verify Before Save & Continue",
        instructions:
          "Health Infrastructure has been verified. All other Breast section fields are left completely untouched. Confirm to attempt Save & Continue.",
        data: {
          healthInfrastructure: infraRes.value
        }
      });
    }

    await updateStatus({ currentAction: "Submitting Breast section (Health Infrastructure only)" });
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    try {
      return await clickSaveAndInspectTransition("breast", settings, patientId, breastAnchors, {
        fieldsVerified: true,
        preservedExisting: true,
        excelVerificationStatus: "Verified (Health Infrastructure only)"
      });
    } catch (err) {
      if (err?.code === "SAVE_BUTTON_DISABLED" || err?.code === "MANDATORY_FIELD_REQUIRED") {
        await logEvent(stage, `Breast section requires mandatory portal clinical input (${err.message}).`, "warn", patientId);
        return {
          type: "needs_attention",
          stage,
          missingFields: ["Breast Examination"],
          reason: err.message
        };
      }
      throw err;
    }
  }

  // 6. CERVICAL (Female only — 7 predefined defaults, Auto-Save & Continue, preserves existing!)
  async function handleCervicalSection(settings, patientId) {
    const stage = "Cervical";
    const autoMode = settings.autoSaveContinue !== false;
    await waitForSectionFieldsReady("cervical", settings);
    const sectionRoot = getActiveFormRoot("cervical");
    await ensureHealthInfrastructure(settings, stage, patientId, sectionRoot, "cervical");
    const cervicalAudit = [];
    const cervicalAnchors = [];
    for (const item of CERVICAL_FIELDS) {
      const group = findRadioGroupByLabel(item.patterns, sectionRoot) || findRadioGroupByLabel(item.patterns);
      if (!group) continue;
      if (group.container && cervicalAnchors.length < 2) {
        cervicalAnchors.push(group.container);
      }
      const existing = group.currentValue;
      cervicalAudit.push({
        key: item.key,
        label: item.label,
        existingAnswer: existing,
        proposedAnswer: existing || settings.cervicalQuestions?.[item.key] || "No",
        preserved: Boolean(existing),
        group
      });
    }

    if (cervicalAudit.length === 0) {
      throw Object.assign(
        new Error("Could not detect any of the 7 Cervical screening radio questions on this page."),
        { code: "MISSING_FIELD" }
      );
    }

    let verifiedAnswers = {};
    if (!autoMode) {
      const opResult = await requestOperatorTask({
        kind: "cervical_verify",
        stage,
        patientId,
        title: "Verify Cervical Screening Questions",
        instructions:
          'Verify each Cervical screening question with the patient or healthcare worker before selecting "No". Existing answers are preserved unchanged.',
        data: { cervicalAudit }
      });
      verifiedAnswers = opResult.payload.cervicalQuestions || {};
    }

    await updateStatus({
      currentField: "Cervical Screening Questions",
      currentAction: "Applying Cervical screening defaults & saving"
    });
    for (const item of cervicalAudit) {
      if (item.preserved) continue;
      const cachedGroup = item.group && item.group.container?.isConnected ? item.group : null;
      const fieldDef = CERVICAL_FIELDS.find((f) => f.key === item.key);
      const group = cachedGroup || findRadioGroupByLabel(fieldDef.patterns, sectionRoot) || findRadioGroupByLabel(fieldDef.patterns);
      const val = verifiedAnswers[item.key] || item.proposedAnswer;
      if (group && !group.currentValue) {
        await setRadioAnswer(group, val);
      }
    }

    await sleep(15);
    const cervicalFormScope = cervicalAnchors[0]?.closest?.("form") || getActiveFormRoot("cervical");
    const cervicalInfraPre = inspectSectionHealthInfrastructureControl("cervical", cervicalFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
    if (!cervicalInfraPre.isAngularRecognizedValid || !cervicalInfraPre.isDesiredSelected) {
      await ensureHealthInfrastructure(settings, stage, patientId, cervicalFormScope, "cervical", {
        preferredElement: cervicalInfraPre.control || null
      });
    }

    await logEvent(stage, `Cervical questions applied (${cervicalAudit.length} detected; pre-filled preserved).`, "info", patientId);
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    return await clickSaveAndInspectTransition("cervical", settings, patientId, cervicalAnchors, {
      fieldsVerified: true,
      preservedExisting: cervicalAudit.some((i) => i.preserved),
      excelVerificationStatus: "Verified (Cervical defaults / portal-preserved)"
    });
  }

  const COPD_COUGH_LABELS = [
    "Do you now have cough ?",
    "Do you now have cough?",
    "Do you now have cough",
    "Do you have cough?",
    "Do you have cough"
  ];

  const COPD_DYSPNOEA_LABELS = [
    "Severity of Dyspnoea",
    "Severity of Dyspnea",
    "Grade of Dyspnoea",
    "Dyspnoea",
    "Dyspnea"
  ];

  // Dedicated COPD Health Infrastructure verification & authorized exact PETHIYA selection scoped to active COPD form
  async function ensureCopdHealthInfrastructure(settings, stage, patientId, scopeRoot = null) {
    return await ensureHealthInfrastructure(settings, stage, patientId, scopeRoot, "copd");
  }

  // 7. COPD (Complete Workflow: Auto-Close Lingering Info Popup -> Scoped Health Infra -> Cough -> Exact Dyspnoea -> Auto-Close Information for Patient Modal -> Validation Check -> Save & Continue)
  async function handleCopdSection(settings, patientId) {
    const stage = "COPD";
    const autoMode = settings.autoSaveContinue !== false;
    const infoTitle = settings?.selectors?.infoPatientTitle || "Information for Patient";
    const desiredDyspnoea =
      String(settings?.dyspnoeaSeverity || "Dyspnoea only with strenuous exercise").trim() ||
      "Dyspnoea only with strenuous exercise";

    // Dismiss any lingering "Information for Patient" popup before inspecting/interacting with COPD fields
    await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
    await waitForSectionFieldsReady("copd", settings);

    const sectionRoot = getActiveFormRoot("copd");
    const coughGroup =
      findRadioGroupByLabel(COPD_COUGH_LABELS, sectionRoot) ||
      findRadioGroupByLabel(COPD_COUGH_LABELS);
    const initialDyspnoeaInspection =
      readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, sectionRoot) ||
      readCurrentDropdownValue(COPD_DYSPNOEA_LABELS);

    if (!coughGroup && !initialDyspnoeaInspection?.found) {
      throw Object.assign(new Error('Could not locate COPD screening controls ("Do you now have cough?" / "Severity of Dyspnoea") on COPD section.'), {
        code: "MISSING_FIELD",
        pauseDetails: {
          section: stage,
          field: "COPD Section Form",
          reason: 'Could not locate "Do you now have cough?" or "Severity of Dyspnoea" on the active COPD form.'
        }
      });
    }

    const copdFormScope =
      coughGroup?.container?.closest?.("form") ||
      initialDyspnoeaInspection?.found?.container?.closest?.("form") ||
      sectionRoot;

    // 1. Verify & select COPD Health Infrastructure strictly inside the active COPD form (preserves existing valid value)
    await ensureCopdHealthInfrastructure(settings, stage, patientId, copdFormScope);

    // 2. Inspect existing Cough & Dyspnoea values (preserving valid pre-filled selections)
    const liveCoughGroup =
      (coughGroup && coughGroup.container?.isConnected ? coughGroup : null) ||
      findRadioGroupByLabel(COPD_COUGH_LABELS, copdFormScope) ||
      findRadioGroupByLabel(COPD_COUGH_LABELS);
    if (!liveCoughGroup) {
      throw Object.assign(new Error('Could not locate "Do you now have cough?" radio group on COPD section.'), {
        code: "MISSING_FIELD",
        pauseDetails: {
          section: stage,
          field: "Do you now have cough?",
          reason: 'Could not locate "Do you now have cough?" radio group on COPD section.'
        }
      });
    }

    const existingCough = liveCoughGroup.currentValue;
    const preDyspnoeaInsp = readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, copdFormScope);
    const existingDyspnoea =
      preDyspnoeaInsp.currentValue &&
      !isPlaceholderSelection(preDyspnoeaInsp.currentValue) &&
      !preDyspnoeaInsp.hasNgInvalidRequired
        ? preDyspnoeaInsp.currentValue
        : "";
    let chosenCough = existingCough || settings.copdCough || "No";

    if (!autoMode) {
      const opResult = await requestOperatorTask({
        kind: "copd_verify",
        stage,
        patientId,
        title: "Verify COPD & Dyspnoea Assessment",
        instructions:
          "Confirm cough status and Dyspnoea severity based on actual patient assessment. Existing pre-filled selections are preserved unchanged.",
        data: {
          existingCough,
          proposedCough: chosenCough,
          existingDyspnoea,
          dyspnoeaSeverity: existingDyspnoea || desiredDyspnoea
        }
      });
      chosenCough = opResult.payload.copdCough || chosenCough;
    }

    // 3. Apply "Do you now have cough?" (preserving existing checked answer)
    await updateStatus({
      currentField: "Do you now have cough?",
      currentAction: "Applying COPD cough & exact Dyspnoea severity"
    });
    if (!existingCough) {
      await setRadioAnswer(liveCoughGroup, chosenCough);
      await sleep(15);
      await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
    } else {
      await logEvent(stage, `Preserved existing COPD cough answer: "${existingCough}".`, "info", patientId);
    }

    // 4. Re-inspect & select exact "Severity of Dyspnoea" option after cough selection (handles dynamic rendering & Angular ng-invalid-required)
    const selectAndVerifyCopdDyspnoea = async () => {
      await updateStatus({
        currentField: "Severity of Dyspnoea",
        currentAction: `Selecting "${desiredDyspnoea}"`
      });
      await selectDropdownByLabel(COPD_DYSPNOEA_LABELS, desiredDyspnoea, {
        exactOnly: true,
        preserveIfFilled: true,
        maxAttempts: 5,
        autoDismissInfoModal: true,
        settings,
        patientId,
        section: stage,
        fieldLabel: "Severity of Dyspnoea",
        scopeRoot: copdFormScope,
        requireValidNgState: true,
        timeoutMs: Math.max(15000, settings.timings.elementTimeoutMs || 15000)
      });

      // CRITICAL FLOW: Selecting "Dyspnoea only with strenuous exercise" may open "Information for Patient".
      // Wait briefly via MutationObserver (280ms) in case a delayed popup renders after dropdown verification!
      const preSaveInfoModal = await waitForCondition(
        () => detectInformationForPatientModal(infoTitle),
        280,
        "Information for Patient modal after Dyspnoea selection"
      ).catch(() => null);

      if (preSaveInfoModal) {
        await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
      }

      // Verify underlying COPD form is accessible again and Severity of Dyspnoea remains confirmed & valid
      if (preSaveInfoModal || hasBlockingInfoModalBackdrop()) {
        await waitForCondition(
          () => {
            if (detectInformationForPatientModal(infoTitle) || hasBlockingInfoModalBackdrop()) return null;
            const live = readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, copdFormScope);
            return live.currentValue &&
              !live.hasNgInvalidRequired &&
              isDropdownValueMatch(live.currentValue, desiredDyspnoea, true)
              ? live
              : null;
          },
          3000,
          "COPD form accessibility and Dyspnoea value after closing Information for Patient"
        ).catch(() => null);
      }
    };

    const postCoughDyspnoeaInsp = readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, copdFormScope);
    const validExistingDyspnoea =
      postCoughDyspnoeaInsp.currentValue &&
      !isPlaceholderSelection(postCoughDyspnoeaInsp.currentValue) &&
      !postCoughDyspnoeaInsp.hasNgInvalidRequired
        ? postCoughDyspnoeaInsp.currentValue
        : "";

    if (!validExistingDyspnoea) {
      await selectAndVerifyCopdDyspnoea();
    } else {
      await logEvent(stage, `Preserved existing Severity of Dyspnoea: "${validExistingDyspnoea}".`, "info", patientId);
      // Even when preserved (e.g., on Resume), close any open Information for Patient popup before Save & Continue
      await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
    }

    // 5. Pre-submit COPD validation check & authorized-only re-sync (never invents answers or bypasses validation)
    await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
    await sleep(15);
    const finalDyspnoeaInsp = readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, copdFormScope);
    const copdAnchors = [
      liveCoughGroup.container,
      finalDyspnoeaInsp?.found?.container || finalDyspnoeaInsp?.nativeSelect || finalDyspnoeaInsp?.customTrigger
    ].filter((el) => el && el.isConnected);

    const copdInfraCheck = inspectSectionHealthInfrastructureControl("copd", copdFormScope, null, GLOBAL_HEALTH_INFRASTRUCTURE);
    const copdValCheck = inspectActiveFormValidationState("copd", copdAnchors);
    let resyncedCopd = false;

    const infraNeedsSync =
      !copdInfraCheck.isAngularRecognizedValid ||
      !copdInfraCheck.isDesiredSelected ||
      copdValCheck.invalidFields.some((f) =>
        /health\s*infra|facility|subcenter|hwc|phc|chc|infra/i.test(`${f.label} ${f.controlName} ${f.ngModel}`)
      );
    if (infraNeedsSync) {
      await ensureCopdHealthInfrastructure(settings, stage, patientId, copdFormScope);
      resyncedCopd = true;
    }

    const refreshedCough = findRadioGroupByLabel(COPD_COUGH_LABELS, copdFormScope) || findRadioGroupByLabel(COPD_COUGH_LABELS);
    const coughNeedsSync =
      (refreshedCough && !refreshedCough.currentValue) ||
      copdValCheck.invalidFields.some((f) => /cough/i.test(`${f.label} ${f.controlName} ${f.ngModel}`));
    if (coughNeedsSync && refreshedCough && !refreshedCough.currentValue) {
      await setRadioAnswer(refreshedCough, chosenCough);
      await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
      resyncedCopd = true;
    }

    const refreshedDyspnoea = readCurrentDropdownValue(COPD_DYSPNOEA_LABELS, copdFormScope);
    const dyspnoeaNeedsSync =
      refreshedDyspnoea.hasNgInvalidRequired ||
      !refreshedDyspnoea.currentValue ||
      isPlaceholderSelection(refreshedDyspnoea.currentValue) ||
      copdValCheck.invalidFields.some((f) => /dyspnoea|dyspnea/i.test(`${f.label} ${f.controlName} ${f.ngModel}`));
    if (dyspnoeaNeedsSync) {
      await selectAndVerifyCopdDyspnoea();
      resyncedCopd = true;
    }

    if (resyncedCopd) {
      await waitForCondition(
        () => !inspectActiveFormValidationState("copd", copdAnchors).hasErrors,
        1500,
        "COPD Angular form validation clearance"
      ).catch(() => null);
    }

    await dismissAllInfoPatientModalsIfPresent(stage, settings, patientId, { preSave: true });
    await logEvent(stage, "COPD fields verified. Clicking Save & Continue...", "info", patientId);
    const preSaveDelay = Math.min(15, Math.max(0, Number(settings.timings.stepDelayMs) || 0));
    if (preSaveDelay > 0) await sleep(preSaveDelay);
    return await clickSaveAndInspectTransition("copd", settings, patientId, copdAnchors, {
      fieldsVerified: true,
      preservedExisting: Boolean(existingCough || validExistingDyspnoea),
      excelVerificationStatus: "Verified (COPD & Dyspnoea / portal-preserved)"
    });
  }

  /* --------------------------------------------------------------------------
   * Main Dynamic Orchestration Loop (Handles ANY subset / order of 7 sections)
   * -------------------------------------------------------------------------- */
  async function runAutomationLoop() {
    if (isLoopActive) return;
    isLoopActive = true;
    abortController = new AbortController();

    const autoRecoveryCounts = new Map();
    const MAX_AUTO_RECOVERIES_PER_STEP = 3;

    try {
      while (isLoopActive) {
        try {
        checkAborted();
        const {
          settings,
          state,
          completedIds,
          skippedIds,
          disabledSkippedIds = [],
          needsAttentionIds = [],
          failedIds = [],
          patientRecords = {},
          excelData = null,
          unmatchedIds = [],
          invalidIds = []
        } = await sendBg({ type: "GET_ALL_DATA" });

        if (state.status !== "running") {
          stopLoopLocally();
          return;
        }
        const loopTarget = Number(state.targetCount) || 0;
        const loopDisabledPending = (needsAttentionIds || []).filter((n) => n?.category === "disabled_sections").length;
        if (
          state.completedCount >= loopTarget ||
          (loopTarget > 0 && Number(state.currentSeqIndex) > loopTarget)
        ) {
          await updateStatus({
            status: "completed",
            currentStage:
              loopDisabledPending > 0
                ? "Batch Finished — Pending Disabled Sections"
                : "Batch Completed — Ready for Review",
            currentField: "",
            currentExcelRow: null,
            currentAction:
              loopDisabledPending > 0
                ? `Batch finished: ${state.completedCount}/${loopTarget} fully completed, ${loopDisabledPending} patient(s) have genuinely disabled section(s) pending.`
                : `Batch complete: ${state.completedCount}/${loopTarget} screened. Review completed IDs on portal.`
          });
          stopLoopLocally();
          return;
        }

        // Safe boundary check for day-based timer expiry / developer disable
        if (!(await checkTimerAccessBeforeStep(state.currentStage || "Automation"))) {
          return;
        }

        checkPortalHealth();

        if (isMembersListPage()) {
          await runMembersListPhase(
            settings,
            state,
            completedIds,
            skippedIds,
            needsAttentionIds,
            failedIds,
            excelData,
            disabledSkippedIds
          );
        } else if (isScreeningPage()) {
          const patientId = extractPatientIdFromUrl();
          await waitForLoadingClear(settings.timings.elementTimeoutMs);

          // Wait for Patient Summary card hydration once per patient (0ms cached fast-path for sections 2..7!)
          const summary = await waitForPatientSummaryReady(Math.min(10000, settings.timings.elementTimeoutMs), patientId);
          const ekavachId = summary.ekavachId || state.currentEkavachId || "";
          const detectedName = summary.patientName || state.currentPatientName || "";

          const completedSet = new Set();
          for (const c of completedIds) {
            if (c?.patientId) completedSet.add(String(c.patientId).toUpperCase());
            if (c?.ekavachId) completedSet.add(String(c.ekavachId).toUpperCase());
          }

          if (
            completedSet.has(String(patientId).toUpperCase()) ||
            (ekavachId && completedSet.has(ekavachId.toUpperCase()))
          ) {
            await logEvent("Duplicate Protection", `Patient ${ekavachId || patientId} is already completed. Returning to NCD Members tab.`, "warn", ekavachId || patientId);
            await sendBg({
              type: "RETURN_TO_MEMBERS_TAB",
              closeScreeningTab: true,
              completedVerified: true,
              reason: "already_completed",
              patientId,
              ekavachId,
              shouldContinue: true,
              refreshList: false
            });
            stopLoopLocally();
            return;
          }

          // Restore exact resume checkpoint if RESUME was triggered for this patient
          const rawResumeCp = pendingResumeCheckpoint || state.activeResumeCheckpoint || null;
          const resumeCheckpoint =
            rawResumeCp &&
            (!rawResumeCp.patientId ||
              String(rawResumeCp.patientId).toUpperCase() === String(patientId).toUpperCase())
              ? rawResumeCp
              : null;

          // SEQUENTIAL SLOT VERIFICATION & STRICT EXCEL ROW MAPPING (NO Patient ID / Name matching!)
          const slot = state.activeSequentialSlot || resumeCheckpoint?.activeSequentialSlot || null;
          const seqIndex = Math.max(
            1,
            Number(slot?.seqIndex || resumeCheckpoint?.seqIndex || state.currentSeqIndex || completedIds.length + 1)
          );

          // Anti-misalignment guard: if slot was locked from Members List with a real portal ID/Ekavach ID,
          // ensure the opened screening tab belongs to that exact locked patient!
          if (slot) {
            const lockedEk = String(slot.assignedEkavachId || "").trim().toUpperCase();
            const lockedPid = String(slot.assignedPortalPatientId || "").trim().toUpperCase();
            const pageEk = String(ekavachId || "").trim().toUpperCase();
            const pagePid = String(patientId || "").trim().toUpperCase();
            const ekMismatch = Boolean(lockedEk && pageEk && lockedEk !== pageEk);
            const pidMismatch = Boolean(
              lockedPid && !lockedPid.startsWith("ROW_") && !lockedEk && pagePid && lockedPid !== pagePid
            );
            if (ekMismatch || pidMismatch) {
              const mismatchMsg = `Opened screening tab (${pageEk || pagePid}) does not match the locked portal patient (${lockedEk || lockedPid}) for ${slot.patientLabel || `Patient ${seqIndex}`}. Automation paused to prevent entering data into the wrong patient.`;
              const pauseContext = buildPauseContext("MAPPING_MISMATCH", "Sequential Mapping Guard", mismatchMsg, {
                patientId,
                ekavachId,
                patientName: detectedName,
                seqIndex,
                patientLabel: slot.patientLabel || `Patient ${seqIndex}`
              });
              await sendBg({ type: "CONTENT_MAPPING_PAUSED", reason: mismatchMsg, pauseContext });
              renderDockError("MAPPING_MISMATCH", "Sequential Mapping Guard", mismatchMsg, null, pauseContext);
              stopLoopLocally();
              return;
            }
          }

          const hasExcelDataset = Boolean(excelData && Number(excelData.totalRows) > 0);
          let excelRow = null;
          if (hasExcelDataset) {
            excelRow = getSequentialExcelRow(excelData, seqIndex);
            if (!excelRow) {
              const missingMsg = `Excel row for Patient ${seqIndex} was not found in "${excelData.fileName}" (${excelData.totalRows} row(s)). Numeric fields were NOT filled and screening was paused.`;
              const pauseContext = buildPauseContext("MAPPING_ROW_MISSING", "Sequential Mapping", missingMsg, {
                patientId,
                ekavachId,
                patientName: detectedName,
                seqIndex,
                patientLabel: `Patient ${seqIndex}`
              });
              await sendBg({ type: "CONTENT_MAPPING_PAUSED", reason: missingMsg, pauseContext });
              renderDockError("MAPPING_ROW_MISSING", "Sequential Mapping", missingMsg, null, pauseContext);
              stopLoopLocally();
              return;
            }
          }

          const patientLabel =
            excelRow?.patientLabel ||
            slot?.patientLabel ||
            resumeCheckpoint?.patientLabel ||
            state.currentPatientLabel ||
            `Patient ${seqIndex}`;

          resolvedPatientMeta.set(patientId, {
            ekavachId,
            patientName: detectedName,
            rowNumber: excelRow?.rowNumber ?? resumeCheckpoint?.excelRowNumber ?? null,
            seqIndex,
            patientLabel
          });

          // Restore all persisted section progress + resume checkpoint tracker BEFORE detecting active section
          // so RESUME never loses completed progress or restarts from Personal History!
          const persistedSections = Array.from(
            new Set([
              ...(state.completedSectionsByPatient && Array.isArray(state.completedSectionsByPatient[patientId])
                ? state.completedSectionsByPatient[patientId]
                : []),
              ...(Array.isArray(resumeCheckpoint?.completedSections) ? resumeCheckpoint.completedSections : [])
            ])
          );
          const persistedTracker =
            (state.sectionTrackersByPatient && typeof state.sectionTrackersByPatient === "object"
              ? state.sectionTrackersByPatient[patientId] || null
              : null) ||
            resumeCheckpoint?.sectionTracker ||
            null;

          const isFirstEncounter = !sectionTrackersByPatient.has(patientId);
          getOrInitSectionTracker(patientId, persistedSections, persistedTracker);

          // On initial patient load (or resume), wait for loading spinners to clear and let Angular settle onto
          // the patient's actual active section (e.g. COPD if earlier sections were already screened).
          if (isFirstEncounter) {
            await waitForLoadingClear(Math.min(8000, settings.timings.elementTimeoutMs || 10000));
            await sleep(30);
          }

          const detectionRes = await detectAndRecoverActiveScreeningSection(
            patientId,
            patientLabel,
            settings,
            resumeCheckpoint
          );
          let activeSection = detectionRes.section;

          if (activeSection === "__members__") {
            const memTrack = refreshPatientSectionTracker(patientId, { activeSection: "unknown" });
            const memEval = evaluatePatientCompletionStatus(patientId, { onMembersList: true });
            if (memEval.canComplete) {
              await finalizePatientScreening(patientId, memTrack.tracker);
              return;
            }
            continue;
          }

          if (activeSection === "__all_completed__") {
            const doneTrack = refreshPatientSectionTracker(patientId, { activeSection: "unknown" });
            await finalizePatientScreening(patientId, doneTrack.tracker);
            return;
          }

          if (activeSection === "unknown") {
            const cpSecLabel = resumeCheckpoint?.sectionLabel || "CHO Screening";
            const cpField = resumeCheckpoint?.field || "Section Form";
            throw Object.assign(
              new Error("Unable to detect an active screening section on this CHO Screening page after waiting for portal rendering."),
              {
                code: "LAYOUT_CHANGED",
                failedSectionKey: resumeCheckpoint?.sectionKey || "unknown",
                pauseDetails: {
                  patient: patientLabel,
                  section: cpSecLabel,
                  field: cpField,
                  reason: "Unable to detect an active screening section on this CHO Screening page after automatic retries."
                }
              }
            );
          }

          // Consume active resume checkpoint (both in-memory and SW-persisted activeResumeCheckpoint!)
          // once we have matched the patient & detected live state so RESUME works identically even after SW restart/page reload.
          const hasActiveResumeCp = Boolean(resumeCheckpoint);
          if (resumeCheckpoint?.skipOnceAction && !resumeCheckpoint.skipOnceAction.consumed) {
            activeSkipOnceAction = {
              ...resumeCheckpoint.skipOnceAction,
              fieldNorm: normalizeSkipFieldName(resumeCheckpoint.skipOnceAction.field)
            };
          } else {
            activeSkipOnceAction = null;
          }
          if (pendingResumeCheckpoint && resumeCheckpoint) {
            pendingResumeCheckpoint = null;
          }
          if (hasActiveResumeCp) {
            sendBg({ type: "CLEAR_RESUME_CHECKPOINT" }).catch(() => {});
          }

          // Reconcile earlier sections if portal opened directly on a later section (or already moved forward
          // past the paused checkpoint section because the previous save succeeded right before pause!)
          const shouldReconcileEarlier = Boolean(
            isFirstEncounter ||
              (hasActiveResumeCp &&
                resumeCheckpoint?.sectionKey &&
                resumeCheckpoint.sectionKey !== activeSection)
          );
          const { tracker, inspection } = refreshPatientSectionTracker(patientId, {
            activeSection,
            reconcileEarlierAsCompleted: shouldReconcileEarlier,
            reconcileFromSection:
              hasActiveResumeCp && resumeCheckpoint?.sectionKey && resumeCheckpoint.sectionKey !== activeSection
                ? resumeCheckpoint.sectionKey
                : null
          });
          const availableTabs = inspection.tabKeys;

          if (hasActiveResumeCp && resumeCheckpoint) {
            await logEvent(
              "Resume Checkpoint",
              `${patientLabel}: Resumed from checkpoint${resumeCheckpoint.sectionLabel ? ` (${resumeCheckpoint.sectionLabel}${resumeCheckpoint.field ? ` · ${resumeCheckpoint.field}` : ""})` : ""}. Live portal section: ${SECTION_DISPLAY_NAMES[activeSection] || activeSection}.${tracker.savedVerified.length ? ` Preserved completed: ${tracker.savedVerified.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.` : ""}`,
              "info",
              patientLabel
            );
          } else if (isFirstEncounter) {
            await reportSectionTrackerUpdate(patientId, serializeSectionTracker(tracker));
            await logEvent(
              "Section Detection",
              `${patientLabel}${excelRow ? ` [Excel Row #${excelRow.rowNumber}]` : ""} mapped to portal patient ${ekavachId || patientId}${detectedName ? ` (${detectedName})` : ""}. Active portal section: ${SECTION_DISPLAY_NAMES[activeSection] || activeSection}. Applicable sections: ${tracker.applicable.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.${tracker.notApplicable.length ? ` Not applicable: ${tracker.notApplicable.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.` : ""}${tracker.savedVerified.length ? ` Already completed: ${tracker.savedVerified.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.` : ""}${tracker.skippedDisabledCompleted.length ? ` Skipped – Completed (disabled): ${tracker.skippedDisabledCompleted.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.` : ""}`,
              "info",
              patientLabel
            );
          }

          // Record live checkpoint at section entry so any subsequent pause restores this exact patient/section/row
          recordLiveCheckpoint(patientId, {
            ekavachId,
            patientName: detectedName,
            seqIndex,
            patientLabel,
            excelRowNumber: excelRow?.rowNumber ?? null,
            sectionKey: activeSection,
            sectionLabel: SECTION_DISPLAY_NAMES[activeSection] || activeSection,
            field: hasActiveResumeCp && resumeCheckpoint?.sectionKey === activeSection ? (resumeCheckpoint.field || "") : "",
            action: `Processing ${SECTION_DISPLAY_NAMES[activeSection] || activeSection} for ${patientLabel}`
          });

          const processedSet = processedSectionsByPatient.get(patientId);

          // If the portal already marks the currently active section as completed (completed tab icon/class
          // or completely read-only form with no active Save button), do NOT overwrite data or repeat Save & Continue!
          if (!processedSet.has(activeSection)) {
            const alreadyDonePortal = isCurrentSectionAlreadyCompletedOnPortal(activeSection, inspection);
            if (alreadyDonePortal.completed) {
              const marked = refreshPatientSectionTracker(patientId, {
                activeSection,
                markSavedSection: activeSection,
                clearFailedSection: activeSection
              });
              await reportSectionTrackerUpdate(patientId, serializeSectionTracker(marked.tracker));
              await logEvent(
                "Section Already Completed",
                `${patientLabel}: ${SECTION_DISPLAY_NAMES[activeSection] || activeSection} is already completed on the portal (${alreadyDonePortal.reason}). Recorded as Completed without overwriting data.`,
                "info",
                patientLabel
              );
              continue;
            }

            // On RESUME after a previous SAVE_TIMEOUT, compare actual live portal state against the pre-pause
            // disabled next-section tabs: if a previously disabled next tab (e.g. Hypertension) is now ENABLED
            // and the current form has no validation errors, the prior Save & Continue succeeded on the server —
            // do NOT submit the same section a second time!
            if (
              hasActiveResumeCp &&
              resumeCheckpoint &&
              resumeCheckpoint.sectionKey === activeSection &&
              resumeCheckpoint.errorCode === "SAVE_TIMEOUT" &&
              Array.isArray(resumeCheckpoint.prePauseDisabledTabs) &&
              resumeCheckpoint.prePauseDisabledTabs.length > 0
            ) {
              const unlockedAfterPause = inspection.tabs.find(
                (t) => resumeCheckpoint.prePauseDisabledTabs.includes(t.key) && !t.isHardDisabled && !t.isLoadingState
              );
              if (unlockedAfterPause && !findVisibleErrorAlert() && !inspectActiveFormValidationState(activeSection).hasErrors) {
                const markedUnlocked = refreshPatientSectionTracker(patientId, {
                  activeSection,
                  markSavedSection: activeSection,
                  clearFailedSection: activeSection
                });
                await reportSectionTrackerUpdate(patientId, serializeSectionTracker(markedUnlocked.tracker));
                await logEvent(
                  "Resume Checkpoint",
                  `${patientLabel}: On RESUME, previously disabled "${SECTION_DISPLAY_NAMES[unlockedAfterPause.key] || unlockedAfterPause.key}" tab is now enabled — confirming ${SECTION_DISPLAY_NAMES[activeSection] || activeSection} already saved. Skipping duplicate submit and continuing.`,
                  "success",
                  patientLabel
                );
                continue;
              }
            }
          }

          // If the currently visible section was ALREADY saved & verified (e.g., portal stayed on Hypertension
          // after saving, or user clicked RESUME while sitting on an already-saved tab):
          // NEVER mark the patient as Completed while other applicable required sections remain pending!
          if (processedSet.has(activeSection)) {
            // Give Angular/eKavach a brief grace window in case it is still auto-advancing to the next section
            const autoSwitched = await waitForCondition(() => {
              if (isMembersListPage()) return "__members__";
              const sec = detectActiveScreeningSection();
              return sec !== "unknown" && sec !== activeSection ? sec : null;
            }, 600, "automatic transition past already-saved section").catch(() => null);

            if (autoSwitched && autoSwitched !== "__members__") {
              await logEvent(
                "Section Detection",
                `${patientLabel}: Portal transitioned from verified ${SECTION_DISPLAY_NAMES[activeSection]} → ${SECTION_DISPLAY_NAMES[autoSwitched] || autoSwitched}.`,
                "info",
                patientLabel
              );
              continue;
            }

            const nowOnMembersCheck = isMembersListPage();
            let refreshed = refreshPatientSectionTracker(patientId, {
              activeSection: nowOnMembersCheck ? "unknown" : detectActiveScreeningSection()
            });

            // If portal redirected to Members list while remaining pending sections were already observed genuinely disabled, record them as Skipped – Completed
            if (nowOnMembersCheck && refreshed.tracker.pending.length > 0) {
              const observedDisabled = refreshed.tracker.lastObservedHardDisabled || [];
              const allRemainingWereDisabled = refreshed.tracker.pending.every((k) => observedDisabled.includes(k));
              if (allRemainingWereDisabled) {
                for (const disKey of [...refreshed.tracker.pending]) {
                  refreshed = refreshPatientSectionTracker(patientId, {
                    activeSection: "unknown",
                    markSkippedDisabledSection: {
                      key: disKey,
                      reason: "genuinely disabled on portal tab bar"
                    }
                  });
                }
              }
            }

            const completionCheck = evaluatePatientCompletionStatus(patientId, {
              activeSection,
              onMembersList: nowOnMembersCheck
            });

            if (completionCheck.canComplete) {
              await finalizePatientScreening(patientId, refreshed.tracker);
              return;
            }

            // Remaining required section(s) are still pending or failed -> continue automatically (skipping disabled as Skipped – Completed)!
            if (refreshed.tracker.pending.length > 0 || refreshed.tracker.failed.length > 0) {
              const navRes = await navigateToNextPendingSection(patientId, patientLabel, settings);
              if (navRes.navigated) {
                continue;
              }
              if (navRes.allSectionsCompleted) {
                const latestT = getOrInitSectionTracker(patientId);
                await finalizePatientScreening(patientId, latestT);
                return;
              }
              const latestT = getOrInitSectionTracker(patientId);
              const pendingName = SECTION_DISPLAY_NAMES[navRes.targetKey] || navRes.targetKey || "Next Required Section";
              const savedNames = latestT.savedVerified.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ");
              const pendingNames = latestT.pending.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ");
              throw Object.assign(
                new Error(
                  `${navRes.reason} Saved: ${savedNames || "None"}. Still pending: ${pendingNames || pendingName}.`
                ),
                {
                  code: "PENDING_SECTION_UNREACHABLE",
                  failedSectionKey: navRes.targetKey,
                  pauseDetails: {
                    patient: patientLabel,
                    section: pendingName,
                    field: "Section Tab Navigation",
                    reason: `${navRes.reason} Still pending: ${pendingNames || pendingName}.`
                  }
                }
              );
            }

            // Portal stayed on an already-saved section and no completion confirmation was detected -> pause cleanly
            throw Object.assign(
              new Error(completionCheck.reason || `Portal remained on already-saved section "${SECTION_DISPLAY_NAMES[activeSection]}".`),
              {
                code: "PENDING_SECTION_VERIFICATION_REQUIRED",
                pauseDetails: {
                  patient: patientLabel,
                  section: SECTION_DISPLAY_NAMES[activeSection] || activeSection,
                  field: "Next Required Section",
                  reason: completionCheck.reason || "Remaining required screening sections could not be confirmed complete."
                }
              }
            );
          }

          const displayStage = SECTION_DISPLAY_NAMES[activeSection] || activeSection;
          const authorizedRecord = lookupAuthorizedPatientRecord(patientRecords, patientId, ekavachId);

          await updateStatus({
            currentSeqIndex: seqIndex,
            currentPatientLabel: patientLabel,
            currentPatientId: patientId,
            currentEkavachId: ekavachId || null,
            currentPatientName: detectedName,
            currentStage: displayStage,
            currentField: "",
            currentExcelRow: excelRow?.rowNumber ?? null,
            currentAction: `Processing ${displayStage} for ${patientLabel}${excelRow ? ` (Excel Row #${excelRow.rowNumber})` : ""}`
          });

          if (!(await checkTimerAccessBeforeStep(displayStage))) {
            return;
          }

          let transition = null;
          try {
            if (activeSection === "personal_history") {
              transition = await handlePersonalHistorySection(settings, patientId, authorizedRecord, excelRow, ekavachId, detectedName);
            } else if (activeSection === "hypertension") {
              transition = await handleHypertensionSection(settings, patientId, authorizedRecord, excelRow, ekavachId, detectedName);
            } else if (activeSection === "diabetes") {
              transition = await handleDiabetesSection(settings, patientId, authorizedRecord, excelRow, ekavachId, detectedName);
            } else if (activeSection === "oral") {
              transition = await handleOralSection(settings, patientId);
            } else if (activeSection === "breast") {
              transition = await handleBreastSection(settings, patientId);
            } else if (activeSection === "cervical") {
              transition = await handleCervicalSection(settings, patientId);
            } else if (activeSection === "copd") {
              transition = await handleCopdSection(settings, patientId);
            }
          } catch (secErr) {
            if (secErr?.isAbort) throw secErr;
            // If the portal dynamically switched active sections mid-section (e.g., Personal History -> COPD
            // after Angular finished hydrating patient history), follow the portal's actual active section
            // cleanly instead of pausing with an error!
            if (secErr?.isSectionChange) {
              transition = {
                type: "active_section_changed",
                fromSection: secErr.fromSection || activeSection,
                toSection: secErr.toSection || detectActiveScreeningSection(),
                text: secErr.message
              };
            } else if (!isMembersListPage()) {
              const liveAfterErr = detectExplicitActiveTabSection();
              const resolvedAfterErr = liveAfterErr !== "unknown" ? liveAfterErr : detectActiveScreeningSection();
              const shiftRecoverableCodes = new Set([
                "MISSING_FIELD",
                "MISSING_SAVE_BUTTON",
                "SECTION_MISMATCH",
                "ACTIVE_SECTION_CHANGED",
                "MANDATORY_FIELD_REQUIRED",
                "DROPDOWN_NOT_VERIFIED"
              ]);
              if (
                resolvedAfterErr !== "unknown" &&
                resolvedAfterErr !== activeSection &&
                shiftRecoverableCodes.has(secErr?.code || "")
              ) {
                transition = {
                  type: "active_section_changed",
                  fromSection: activeSection,
                  toSection: resolvedAfterErr,
                  text: `Portal active section changed from ${displayStage} to ${SECTION_DISPLAY_NAMES[resolvedAfterErr] || resolvedAfterErr}`
                };
              } else {
                throw secErr;
              }
            } else {
              throw secErr;
            }
          } finally {
            activeSkipOnceAction = null;
          }

          // Dynamic Portal-State Redirect:
          // The portal's active section changed (e.g., Personal History -> COPD) before Save & Continue.
          // Do NOT pause, do NOT click Save on the wrong section, do NOT mark as failed — reconcile earlier
          // completed/disabled sections and immediately process the portal's actual active section!
          if (transition?.type === "active_section_changed") {
            const shiftedTo =
              transition.toSection && transition.toSection !== "unknown"
                ? transition.toSection
                : detectActiveScreeningSection();
            const shiftKey = `${patientId}:${activeSection}->${shiftedTo}`;
            const prevShiftCount = Number(tracker._consecutiveSectionShifts || 0);
            const nextShiftCount = prevShiftCount + 1;
            if (nextShiftCount > 8) {
              throw Object.assign(
                new Error(
                  `Portal repeatedly switched active sections (${displayStage} → ${SECTION_DISPLAY_NAMES[shiftedTo] || shiftedTo}) ${nextShiftCount} times without stabilizing.`
                ),
                {
                  code: "SECTION_SHIFT_LOOP",
                  failedSectionKey: shiftedTo !== "unknown" ? shiftedTo : activeSection
                }
              );
            }

            const reconciled = refreshPatientSectionTracker(patientId, {
              activeSection: shiftedTo,
              clearFailedSection: activeSection,
              reconcileEarlierAsCompleted: true,
              reconcileFromSection: activeSection
            });
            reconciled.tracker._consecutiveSectionShifts = nextShiftCount;
            reconciled.tracker._lastSectionShiftKey = shiftKey;
            await reportSectionTrackerUpdate(patientId, serializeSectionTracker(reconciled.tracker));
            await logEvent(
              "Section Detection",
              `${patientLabel}: Portal active section is now ${SECTION_DISPLAY_NAMES[shiftedTo] || shiftedTo} (moved from ${displayStage}). Following portal state directly without pausing.${reconciled.tracker.skippedDisabledCompleted.length ? ` Skipped – Completed: ${reconciled.tracker.skippedDisabledCompleted.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.` : ""}`,
              "info",
              patientLabel
            );
            await sleep(25);
            continue;
          }

          // Strict Excel Validation Gate: pause & report exact Row # and Field Name WITHOUT advancing seqIndex!
          if (transition?.type === "invalid_excel_data") {
            const invalidStage = `${patientLabel} · ${transition.stage || displayStage} · Row #${transition.rowNumber || "?"}`;
            const invalidMsg = `${transition.reason}. Incomplete screening was NOT submitted and Patient order was NOT advanced.`;
            const failUpdate = refreshPatientSectionTracker(patientId, { activeSection, markFailedSection: activeSection });
            await reportSectionTrackerUpdate(patientId, serializeSectionTracker(failUpdate.tracker));
            const pauseContext = buildPauseContext("INVALID_EXCEL_DATA", transition.stage || displayStage, invalidMsg, {
              patientId,
              ekavachId,
              patientName: detectedName,
              seqIndex,
              patientLabel,
              excelRowNumber: transition.rowNumber,
              sectionKey: activeSection,
              sectionLabel: transition.stage || displayStage
            });
            const invalidPauseDetails = {
              patient: patientLabel,
              section: transition.stage || displayStage,
              field: transition.field || "Excel Value",
              reason: invalidMsg
            };
            await sendBg({
              type: "CONTENT_PATIENT_INVALID_DATA",
              seqIndex,
              patientLabel,
              patientId,
              ekavachId,
              patientName: detectedName,
              rowNumber: transition.rowNumber,
              field: transition.field,
              value: transition.value,
              stage: transition.stage || displayStage,
              reason: transition.reason,
              pauseContext
            });
            renderDockError(
              "INVALID_EXCEL_DATA",
              invalidStage,
              invalidMsg,
              null,
              pauseContext,
              invalidPauseDetails
            );
            stopLoopLocally();
            return;
          }

          // Clean batch pause/continuation if patient is missing required actual clinical measurements (no Excel mode)
          if (transition?.type === "needs_attention") {
            await sendBg({
              type: "CONTENT_PATIENT_NEEDS_ATTENTION",
              patientId,
              ekavachId,
              patientName: detectedName,
              stage: transition.stage || displayStage,
              missingFields: transition.missingFields || [],
              sectionsSaved: Array.from(processedSet).map((k) => SECTION_DISPLAY_NAMES[k] || k),
              reason: transition.reason || "Missing required clinical measurement",
              continueBatch: !hasExcelDataset
            });
            processedSectionsByPatient.delete(patientId);
            sectionTrackersByPatient.delete(patientId);
            resolvedInfraByPatient.delete(patientId);
            resolvedPatientMeta.delete(patientId);
            hydratedPatientSummaries.delete(patientId);
            stopLoopLocally();
            if (!hasExcelDataset) {
              await sendBg({
                type: "RETURN_TO_MEMBERS_TAB",
                closeScreeningTab: true,
                reason: "needs_attention_handoff",
                patientId,
                ekavachId,
                shouldContinue: true,
                refreshList: false
              });
            }
            return;
          }

          // Only reached if clickSaveAndInspectTransition verified an actual save/transition (never on timeout!)
          autoRecoveryCounts.clear();
          const postSaveTrack = refreshPatientSectionTracker(patientId, {
            activeSection,
            markSavedSection: activeSection,
            clearFailedSection: activeSection
          });
          postSaveTrack.tracker._consecutiveSectionShifts = 0;
          await reportSectionSaved(
            displayStage,
            patientId,
            ekavachId,
            transition?.text || transition?.type || "Saved",
            activeSection,
            serializeSectionTracker(postSaveTrack.tracker)
          );
          await logEvent(
            displayStage,
            `${patientLabel} — ${displayStage} section save verified (${transition?.text || transition?.type || "saved"}). Saved: ${postSaveTrack.tracker.savedVerified.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}${postSaveTrack.tracker.pending.length ? ` | Remaining pending: ${postSaveTrack.tracker.pending.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}` : " | All applicable sections saved"}.`,
            "success",
            patientLabel
          );

          // Wait briefly for the portal's own automatic transition ONLY if sections remain pending and portal did not already switch
          if (!isMembersListPage() && transition?.type !== "section_changed") {
            if (postSaveTrack.tracker.pending.length > 0) {
              const transitionWaitMs = activeSection === "copd" ? 550 : 450;
              await waitForCondition(() => {
                if (isMembersListPage()) return "__members__";
                if (hasActiveSpinner()) return null;
                const sec = detectActiveScreeningSection();
                return sec !== "unknown" && sec !== activeSection ? sec : null;
              }, transitionWaitMs, `portal transition after ${displayStage}`).catch(() => null);
            } else if (hasActiveSpinner()) {
              await waitForLoadingClear(4000);
            }
          }

          const nowOnMembers = isMembersListPage();
          const nowSection = nowOnMembers ? "unknown" : detectActiveScreeningSection();
          const portalAdvancedToNewSection = Boolean(!nowOnMembers && nowSection !== "unknown" && nowSection !== activeSection);
          let finalTrack = refreshPatientSectionTracker(patientId, {
            activeSection: nowSection,
            reconcileEarlierAsCompleted: portalAdvancedToNewSection,
            reconcileFromSection: portalAdvancedToNewSection ? activeSection : null
          });

          // If portal redirected back to Members list after saving the final available section while any remaining
          // section was genuinely disabled on the portal tab bar, mark those as Skipped – Completed
          if (nowOnMembers && finalTrack.tracker.pending.length > 0) {
            const observedDisabled = finalTrack.tracker.lastObservedHardDisabled || [];
            if (finalTrack.tracker.pending.every((k) => observedDisabled.includes(k))) {
              for (const disKey of [...finalTrack.tracker.pending]) {
                finalTrack = refreshPatientSectionTracker(patientId, {
                  activeSection: "unknown",
                  markSkippedDisabledSection: {
                    key: disKey,
                    reason: "genuinely disabled on portal tab bar"
                  }
                });
              }
            }
          }

          await reportSectionTrackerUpdate(patientId, serializeSectionTracker(finalTrack.tracker));

          const completionStatus = evaluatePatientCompletionStatus(patientId, {
            activeSection,
            transition,
            onMembersList: nowOnMembers
          });

          if (completionStatus.canComplete) {
            await finalizePatientScreening(patientId, finalTrack.tracker);
            if (timerExpiredPendingPause) {
              await handleSafeTimerExpiryPause(displayStage, timerExpiredPauseInfo);
            }
            return;
          }

          // If timer expired while the previous form save was completing, pause cleanly NOW after save is verified
          if (timerExpiredPendingPause) {
            await handleSafeTimerExpiryPause(displayStage, timerExpiredPauseInfo);
            return;
          }

          if (nowSection !== "unknown" && nowSection !== activeSection) {
            await logEvent(
              "Section Detection",
              `${patientLabel}: Portal transitioned ${displayStage} → ${SECTION_DISPLAY_NAMES[nowSection]}.`,
              "info",
              patientLabel
            );
          } else if (!nowOnMembers && finalTrack.tracker.pending.length > 0) {
            // Portal stayed on the just-saved section even though other sections are pending ->
            // open the next available section (automatically recording genuinely disabled tabs as Skipped – Completed)!
            const navRes = await navigateToNextPendingSection(patientId, patientLabel, settings);
            if (navRes.allSectionsCompleted) {
              const latestT = getOrInitSectionTracker(patientId);
              await finalizePatientScreening(patientId, latestT);
              return;
            }
            if (!navRes.navigated) {
              const latestT = getOrInitSectionTracker(patientId);
              const pendingName = SECTION_DISPLAY_NAMES[navRes.targetKey] || navRes.targetKey || "Next Required Section";
              const pendingNames = latestT.pending.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ");
              throw Object.assign(
                new Error(`${navRes.reason} Remaining pending sections: ${pendingNames}.`),
                {
                  code: "PENDING_SECTION_UNREACHABLE",
                  failedSectionKey: navRes.targetKey,
                  pauseDetails: {
                    patient: patientLabel,
                    section: pendingName,
                    field: "Section Tab Navigation",
                    reason: `${navRes.reason} Remaining pending: ${pendingNames}.`
                  }
                }
              );
            }
          }
        } else {
          // Give Angular SPA a brief grace period in case a route transition is still settling
          const settledRoute = await waitForCondition(
            () => (isMembersListPage() || isScreeningPage() ? true : null),
            2500,
            "eKavach route transition"
          ).catch(() => null);
          if (settledRoute) {
            continue;
          }
          throw Object.assign(
            new Error(`Current page is neither NCD Members nor CHO Screening. Open ${MEMBERS_URL} and resume.`),
            { code: "UNEXPECTED_URL" }
          );
        }

        await sleep(10);
        } catch (iterErr) {
          if (iterErr?.isAbort || !isLoopActive) throw iterErr;

          const iterCode = iterErr?.code || "AUTOMATION_ERROR";
          const NON_RECOVERABLE_CODES = new Set([
            "SESSION_EXPIRED",
            "UNAUTHORIZED_PORTAL_URL",
            "PORTAL_LOGOUT",
            "INVALID_EXCEL_DATA",
            "MAPPING_MISMATCH",
            "MAPPING_ROW_MISSING",
            "INVALID_MEASUREMENT",
            "EXACT_OPTION_UNAVAILABLE",
            "TIMER_EXPIRED",
            "SECTION_SHIFT_LOOP",
            "OPERATOR_CANCELLED",
            "MISSING_EXCEL_DATA"
          ]);
          if (NON_RECOVERABLE_CODES.has(iterCode)) {
            throw iterErr;
          }

          const curPid = extractPatientIdFromUrl();
          const curMeta = curPid ? resolvedPatientMeta.get(curPid) : null;
          const curPatientLabel = curMeta?.patientLabel || curMeta?.ekavachId || curPid || "Current Patient";
          const curSecKey =
            (iterErr?.failedSectionKey && iterErr.failedSectionKey !== "unknown" ? iterErr.failedSectionKey : null) ||
            detectActiveScreeningSection() ||
            "unknown";
          const curSecDisplay = SECTION_DISPLAY_NAMES[curSecKey] || iterErr?.pauseDetails?.section || "Workflow";

          // 1. Safe automatic recovery for NETWORK_OFFLINE: wait up to 20s for connectivity to return
          if (iterCode === "NETWORK_OFFLINE") {
            await updateStatus({
              currentAction: `Network interrupted — waiting automatically for connection to restore (${curPatientLabel})...`
            });
            await logEvent(curSecDisplay, `Network offline detected on ${curPatientLabel}. Waiting up to 20s for auto-reconnect...`, "warn", curPatientLabel);
            const backOnline = await waitForCondition(
              () => (navigator.onLine ? true : null),
              20000,
              "network reconnection"
            ).catch(() => null);
            if (backOnline && isLoopActive) {
              await sleep(600);
              await logEvent(curSecDisplay, `Network restored. Automatically continuing ${curPatientLabel} from ${curSecDisplay}.`, "info", curPatientLabel);
              continue;
            }
            throw iterErr;
          }

          // 2. Safe automatic recovery for SAVE_TIMEOUT: NEVER blindly double-submit!
          // First observe up to 12s to verify whether the slow portal save actually completed asynchronously.
          if (iterCode === "SAVE_TIMEOUT") {
            await updateStatus({
              currentAction: `Verifying delayed ${curSecDisplay} save confirmation for ${curPatientLabel}...`
            });
            await logEvent(
              curSecDisplay,
              `Save confirmation on ${curSecDisplay} was slow. Checking portal state for delayed confirmation before pausing (no duplicate submit)...`,
              "warn",
              curPatientLabel
            );
            const delayedConfirm = await waitForCondition(() => {
              if (isMembersListPage()) return { kind: "returned_to_members" };
              const liveSec = detectActiveScreeningSection();
              if (curSecKey !== "unknown" && liveSec !== "unknown" && liveSec !== curSecKey) {
                return { kind: "section_changed", nextSection: liveSec };
              }
              if (curSecKey !== "unknown") {
                const tabSnap = readPortalSectionTabsSnapshot();
                const tabInfo = tabSnap.byKey.get(curSecKey);
                if (tabInfo && tabInfo.completed) {
                  return { kind: "tab_completed" };
                }
              }
              const toast = detectPortalToast();
              if (toast && toast.type === "success") {
                return { kind: "success_toast", text: toast.text };
              }
              return null;
            }, 12000, `delayed save confirmation for ${curSecDisplay}`).catch(() => null);

            if (delayedConfirm && curPid && curSecKey !== "unknown") {
              autoRecoveryCounts.clear();
              const recoveredTrack = refreshPatientSectionTracker(curPid, {
                activeSection: detectActiveScreeningSection(),
                markSavedSection: curSecKey,
                clearFailedSection: curSecKey
              });
              await reportSectionSaved(
                curSecDisplay,
                curPid,
                curMeta?.ekavachId || "",
                `Delayed save verified (${delayedConfirm.kind})`,
                curSecKey,
                serializeSectionTracker(recoveredTrack.tracker)
              );
              await logEvent(
                curSecDisplay,
                `${curPatientLabel} — delayed ${curSecDisplay} save confirmed (${delayedConfirm.kind}). Continuing automatically without duplicate submit.`,
                "success",
                curPatientLabel
              );
              const postDelayedComplete = evaluatePatientCompletionStatus(curPid, {
                activeSection: curSecKey,
                transition: { type: delayedConfirm.kind },
                onMembersList: isMembersListPage()
              });
              if (postDelayedComplete.canComplete) {
                await finalizePatientScreening(curPid, recoveredTrack.tracker);
                return;
              }
              await sleep(30);
              continue;
            }
            // If portal explicitly rejected the form with a recoverable Health Infrastructure error (definitely NOT saved),
            // allow bounded recovery; otherwise pause safely so we NEVER double-submit an uncertain save!
            const postTimeoutVal =
              curSecKey !== "unknown" ? inspectActiveFormValidationState(curSecKey, []) : { invalidFields: [] };
            const onlyInfraInvalid =
              postTimeoutVal.invalidFields.length > 0 &&
              postTimeoutVal.invalidFields.every((f) =>
                isDiabetesHealthInfraDescriptor(`${f.label} ${f.controlName} ${f.ngModel}`)
              );
            if (!onlyInfraInvalid) {
              throw iterErr;
            }
          }

          // 3. Bounded automatic self-healing for transient SPA / DOM / dropdown / tab-transition hiccups
          const errMsgAndField = `${iterErr?.pauseDetails?.field || ""} ${iterErr?.message || ""} ${iterErr?.pauseDetails?.reason || ""}`;
          const isRecoverableInfraValidation =
            iterCode === "MANDATORY_FIELD_REQUIRED" &&
            (isDiabetesHealthInfraDescriptor(errMsgAndField) || /health\s*infra/i.test(errMsgAndField));

          const TRANSIENT_RECOVERABLE_CODES = new Set([
            "MISSING_FIELD",
            "ELEMENT_TIMEOUT",
            "MISSING_SAVE_BUTTON",
            "SAVE_BUTTON_DISABLED",
            "DROPDOWN_PERSISTENCE_FAILED",
            "DROPDOWN_NOT_VERIFIED",
            "PENDING_SECTION_UNREACHABLE",
            "PENDING_SECTION_VERIFICATION_REQUIRED",
            "DUPLICATE_SUBMIT_BLOCKED",
            "UNEXPECTED_URL",
            "ACTIVE_SECTION_CHANGED",
            "SECTION_MISMATCH",
            "CONTENT_SCRIPT_UNREACHABLE"
          ]);

          const canAutoRecover =
            TRANSIENT_RECOVERABLE_CODES.has(iterCode) ||
            isRecoverableInfraValidation ||
            iterCode === "SAVE_TIMEOUT";

          if (!canAutoRecover) {
            throw iterErr;
          }

          const recoveryKey = `${curPid || "members"}:${curSecKey}:${iterCode}`;
          const prevAttempts = Number(autoRecoveryCounts.get(recoveryKey) || 0);
          const nextAttempt = prevAttempts + 1;
          const maxAllowed = iterCode === "SAVE_TIMEOUT" ? 2 : MAX_AUTO_RECOVERIES_PER_STEP;

          if (nextAttempt > maxAllowed) {
            throw iterErr;
          }

          autoRecoveryCounts.set(recoveryKey, nextAttempt);
          const backoffMs = Math.min(1400, 350 * nextAttempt);

          await updateStatus({
            currentAction: `Auto-recovering ${curSecDisplay} for ${curPatientLabel} (attempt ${nextAttempt}/${maxAllowed})...`
          });
          await logEvent(
            curSecDisplay,
            `Transient issue [${iterCode}] on ${curPatientLabel} (${curSecDisplay}): ${iterErr.message || String(iterErr)}. Auto-recovering from exact checkpoint (attempt ${nextAttempt}/${maxAllowed})...`,
            "warn",
            curPatientLabel
          );

          // Wait for any active spinner & clear any stray informational popup before retrying from exact portal state
          if (hasActiveSpinner()) {
            await waitForLoadingClear(8000).catch(() => {});
          }
          try {
            const strayInfo = detectInformationForPatientModal("Information for Patient");
            if (strayInfo) {
              await dismissAllInfoPatientModalsIfPresent(curSecDisplay, { selectors: {} }, curPid, { preSave: true });
            }
          } catch (_) {}

          await sleep(backoffMs);
          continue;
        }
      }
    } catch (err) {
      if (err?.isAbort) return;
      const code = err?.code || "AUTOMATION_ERROR";
      const curSec = detectActiveScreeningSection();
      const pid = extractPatientIdFromUrl();
      const meta = pid ? resolvedPatientMeta.get(pid) : null;
      const liveCp = pid ? activeCheckpointByPatient.get(pid) : null;
      const patientLabel =
        meta?.patientLabel ||
        liveCp?.patientLabel ||
        (meta?.seqIndex ? `Patient ${meta.seqIndex}` : "") ||
        meta?.ekavachId ||
        pid ||
        "";
      const failSecKey =
        (err?.failedSectionKey && err.failedSectionKey !== "unknown" ? err.failedSectionKey : null) ||
        (curSec !== "unknown" ? curSec : null) ||
        liveCp?.sectionKey ||
        "unknown";
      const sectionName =
        err?.pauseDetails?.section ||
        SECTION_DISPLAY_NAMES[failSecKey] ||
        liveCp?.sectionLabel ||
        "Workflow";
      if (pid && failSecKey && failSecKey !== "unknown") {
        const failedUpdate = refreshPatientSectionTracker(pid, { activeSection: curSec, markFailedSection: failSecKey });
        await reportSectionTrackerUpdate(pid, serializeSectionTracker(failedUpdate.tracker));
      }
      const enrichedPauseDetails = {
        patient: err?.pauseDetails?.patient || patientLabel || "Current Patient",
        section: sectionName,
        field: err?.pauseDetails?.field || liveCp?.field || (code.includes("SAVE") ? "Save & Continue" : "Section Form"),
        requiredValue: err?.pauseDetails?.requiredValue || "",
        prePauseDisabledTabs: err?.prePauseDisabledTabs || err?.pauseDetails?.prePauseDisabledTabs || err?.diagnostics?.prePauseDisabledTabs || [],
        reason: err?.pauseDetails?.reason || err.message || String(err)
      };
      // Do NOT permanently blacklist patients on recoverable pause errors that are meant to be resolved via RESUME
      const recoverablePauseCodes = new Set([
        "SAVE_TIMEOUT",
        "ELEMENT_TIMEOUT",
        "NETWORK_OFFLINE",
        "CONTENT_SCRIPT_UNREACHABLE",
        "MANDATORY_FIELD_REQUIRED",
        "DROPDOWN_NOT_VERIFIED",
        "DROPDOWN_PERSISTENCE_FAILED",
        "EXACT_OPTION_UNAVAILABLE",
        "PENDING_SECTION_UNREACHABLE",
        "PENDING_SECTION_VERIFICATION_REQUIRED",
        "MISSING_SAVE_BUTTON",
        "SAVE_BUTTON_DISABLED",
        "LAYOUT_CHANGED",
        "ACTIVE_SECTION_CHANGED",
        "DUPLICATE_SUBMIT_BLOCKED"
      ]);
      if (pid && !recoverablePauseCodes.has(code)) {
        await sendBg({
          type: "CONTENT_PATIENT_FAILED",
          patientId: pid,
          ekavachId: meta?.ekavachId || "",
          patientName: meta?.patientName || "",
          stage: sectionName,
          code,
          message: err.message || String(err)
        }).catch(() => {});
      }
      await reportError(
        code,
        sectionName,
        err.message || String(err),
        window.location.href,
        patientLabel || pid,
        err?.diagnostics || null,
        enrichedPauseDetails
      );
    } finally {
      isLoopActive = false;
    }
  }

  async function finalizePatientScreening(patientId, trackerOrSections) {
    checkPortalHealth();

    // Safety rule: NEVER finalize or close a screening tab while a save is still in progress!
    if (isFormSaveInProgress) {
      await waitForCondition(() => (!isFormSaveInProgress ? true : null), 5000, "pending save completion").catch(
        () => null
      );
      if (isFormSaveInProgress) {
        throw Object.assign(
          new Error("Cannot finalize or close screening tab while a section save is still pending."),
          { code: "SAVE_PENDING" }
        );
      }
    }

    // Safety rule: NEVER finalize or close if an active portal error alert indicates a failed save!
    const blockingErrorAlert = findVisibleErrorAlert();
    if (blockingErrorAlert) {
      throw Object.assign(
        new Error(`Portal reported an error before completion verification: ${blockingErrorAlert}`),
        { code: "PORTAL_SAVE_FAILED" }
      );
    }

    const meta = resolvedPatientMeta.get(patientId) || {};
    const tracker =
      trackerOrSections && !Array.isArray(trackerOrSections)
        ? trackerOrSections
        : sectionTrackersByPatient.get(patientId) || null;
    const savedKeys = Array.isArray(trackerOrSections)
      ? trackerOrSections
      : Array.isArray(tracker?.savedVerified)
      ? tracker.savedVerified
      : [];
    const skippedDisabledKeys = Array.isArray(tracker?.skippedDisabledCompleted)
      ? tracker.skippedDisabledCompleted
      : [];

    // Safety rule: NEVER mark completed or close tab while any required section is pending or failed,
    // or if zero sections were actually verified/completed!
    if (tracker) {
      if (Array.isArray(tracker.failed) && tracker.failed.length > 0) {
        throw Object.assign(
          new Error(
            `Cannot complete patient while failed section(s) remain: ${tracker.failed.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.`
          ),
          { code: "INCOMPLETE_SCREENING" }
        );
      }
      if (Array.isArray(tracker.pending) && tracker.pending.length > 0) {
        throw Object.assign(
          new Error(
            `Cannot complete patient while pending section(s) remain: ${tracker.pending.map((k) => SECTION_DISPLAY_NAMES[k] || k).join(", ")}.`
          ),
          { code: "INCOMPLETE_SCREENING" }
        );
      }
    }
    if (savedKeys.length === 0 && skippedDisabledKeys.length === 0) {
      throw Object.assign(
        new Error("Cannot mark patient completed or close screening tab before verifying at least one screening section."),
        { code: "INCOMPLETE_SCREENING" }
      );
    }

    const rawStatuses = tracker ? buildSectionStatusMap(tracker) : {};
    const sectionStatuses = {};
    for (const [k, v] of Object.entries(rawStatuses)) {
      sectionStatuses[SECTION_DISPLAY_NAMES[k] || k] = v;
    }

    // Store completed patient checkpoint FIRST — NEVER close the screening tab before checkpoint persistence succeeds!
    const completionRes = await sendBg({
      type: "CONTENT_PATIENT_COMPLETED",
      seqIndex: meta.seqIndex ?? null,
      patientLabel: meta.patientLabel || "",
      patientId,
      ekavachId: meta.ekavachId || "",
      patientName: meta.patientName || "",
      rowNumber: meta.rowNumber ?? null,
      healthInfrastructure: resolvedInfraByPatient.get(patientId) || undefined,
      sectionsProcessed: savedKeys.map((k) => SECTION_DISPLAY_NAMES[k] || k),
      skippedDisabledSections: skippedDisabledKeys.map((k) => SECTION_DISPLAY_NAMES[k] || k),
      sectionStatuses
    });

    if (!completionRes || completionRes.completedStored === false) {
      throw Object.assign(
        new Error("Failed to persist completed patient checkpoint before closing screening tab."),
        { code: "CHECKPOINT_PERSIST_FAILED" }
      );
    }

    processedSectionsByPatient.delete(patientId);
    sectionTrackersByPatient.delete(patientId);
    resolvedInfraByPatient.delete(patientId);
    resolvedPatientMeta.delete(patientId);
    hydratedPatientSummaries.delete(patientId);
    activeCheckpointByPatient.delete(patientId);

    stopLoopLocally();

    const returnRes = await sendBg({
      type: "RETURN_TO_MEMBERS_TAB",
      closeScreeningTab: true,
      completedVerified: true,
      reason: "completed",
      patientId,
      ekavachId: meta.ekavachId || "",
      finishedAll: Boolean(completionRes.finishedAll),
      shouldContinue: !completionRes.finishedAll,
      refreshList: false
    }).catch(() => null);

    if (completionRes.finishedAll && (!returnRes || !returnRes.closedScreeningTab)) {
      renderDockCompleted(completionRes.state);
    }
  }

  /* --------------------------------------------------------------------------
   * Shadow DOM On-Page Operator Verification Dock (Dark Navy + Cyan + White)
   * -------------------------------------------------------------------------- */
  let dockHost = null;
  let dockRoot = null;

  function ensureDock() {
    if (dockHost && dockHost.isConnected) return dockRoot;
    dockHost = document.createElement("div");
    dockHost.id = "nand-ekavach-operator-dock";
    dockHost.style.cssText = "position:fixed;bottom:18px;right:18px;z-index:2147483647;font-family:system-ui,-apple-system,sans-serif;";
    dockRoot = dockHost.attachShadow({ mode: "open" });
    document.body.appendChild(dockHost);
    return dockRoot;
  }

  function clearDockTask() {
    if (dockHost && dockHost.isConnected) {
      dockHost.remove();
      dockHost = null;
      dockRoot = null;
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  const DOCK_STYLES = `
    <style>
      .card {
        width: 390px;
        max-height: 84vh;
        overflow-y: auto;
        background: #0B1324;
        color: #F1F5F9;
        border: 1px solid #1E3A5F;
        border-radius: 12px;
        box-shadow: 0 20px 50px rgba(2, 6, 23, 0.75);
        padding: 16px;
        box-sizing: border-box;
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        border-bottom: 1px solid #1B2B45;
        padding-bottom: 10px;
        margin-bottom: 12px;
      }
      .brand { font-size: 13px; font-weight: 700; color: #22D3EE; }
      .meta { font-size: 11px; color: #94A3B8; font-family: ui-monospace, monospace; }
      .title { font-size: 14px; font-weight: 700; color: #FFFFFF; margin: 0 0 6px; }
      .desc { font-size: 12px; color: #CBD5E1; line-height: 1.45; margin: 0 0 12px; }
      .field { margin-bottom: 10px; }
      .field label { display: flex; justify-content: space-between; font-size: 12px; color: #E2E8F0; margin-bottom: 4px; font-weight: 500; }
      .range { color: #38BDF8; font-size: 11px; font-family: ui-monospace, monospace; }
      .field input, .field select {
        width: 100%;
        box-sizing: border-box;
        background: #070E1A;
        color: #FFFFFF;
        border: 1px solid #284166;
        border-radius: 6px;
        padding: 8px 10px;
        font-size: 13px;
        font-family: ui-monospace, monospace;
      }
      .field input:disabled, .field select:disabled { opacity: 0.65; cursor: not-allowed; }
      .field input:focus { outline: none; border-color: #06B6D4; }
      .warn-box {
        background: rgba(217, 119, 6, 0.14);
        border: 1px solid rgba(217, 119, 6, 0.45);
        color: #FDE68A;
        padding: 10px;
        border-radius: 8px;
        font-size: 12px;
        line-height: 1.45;
        margin-bottom: 12px;
      }
      .err-box {
        background: rgba(220, 38, 38, 0.14);
        border: 1px solid rgba(220, 38, 38, 0.45);
        color: #FECACA;
        padding: 10px;
        border-radius: 8px;
        font-size: 12px;
        line-height: 1.45;
        margin-bottom: 12px;
      }
      .qa-grid {
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 6px 10px;
        align-items: center;
        background: #070E1A;
        border: 1px solid #1B2B45;
        border-radius: 8px;
        padding: 10px;
        margin-bottom: 12px;
        max-height: 200px;
        overflow-y: auto;
      }
      .qa-lbl { font-size: 12px; color: #E2E8F0; }
      .qa-sel {
        background: #111D35;
        color: #F8FAFC;
        border: 1px solid #284166;
        border-radius: 5px;
        padding: 3px 6px;
        font-size: 11px;
      }
      .bmi-line { font-size: 12px; color: #22D3EE; font-family: ui-monospace, monospace; margin: 4px 0 10px; }
      .actions { display: flex; gap: 8px; margin-top: 12px; }
      .actions-paused {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
        margin-top: 12px;
      }
      .actions-paused .btn {
        padding: 9px 6px;
        font-size: 11.5px;
        text-align: center;
        white-space: nowrap;
      }
      .btn {
        flex: 1;
        border: none;
        border-radius: 7px;
        padding: 9px 12px;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.02em;
        cursor: pointer;
        transition: background 0.15s ease, opacity 0.15s ease;
      }
      .btn:disabled { opacity: 0.6; cursor: not-allowed; }
      .btn-primary { background: #06B6D4; color: #04101E; }
      .btn-primary:hover:not(:disabled) { background: #22D3EE; }
      .btn-ghost { background: #16233B; color: #CBD5E1; border: 1px solid #284166; }
      .btn-ghost:hover:not(:disabled) { background: #1E2F4F; }
      .btn-warn { background: rgba(217, 119, 6, 0.22); color: #FDE68A; border: 1px solid rgba(217, 119, 6, 0.5); }
      .btn-warn:hover:not(:disabled) { background: rgba(217, 119, 6, 0.34); }
      .btn-next { background: rgba(56, 189, 248, 0.16); color: #7DD3FC; border: 1px solid rgba(56, 189, 248, 0.45); }
      .btn-next:hover:not(:disabled) { background: rgba(56, 189, 248, 0.28); }
      .pause-context {
        font-size: 11.5px;
        color: #94A3B8;
        margin: 0 0 10px;
        line-height: 1.4;
      }
      .pause-context strong { color: #E2E8F0; font-weight: 600; }
      .resume-warn { display: none; margin-top: 8px; margin-bottom: 0; }
      .diag-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .diag-copy-btn {
        background: #13223A;
        color: #38BDF8;
        border: 1px solid #233D63;
        border-radius: 5px;
        padding: 2px 7px;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .diag-copy-btn:hover { background: #1B3153; }
      .diag-box {
        background: #070E1A;
        border: 1px solid #1E3251;
        border-radius: 8px;
        padding: 9px 10px;
        margin-bottom: 10px;
        font-size: 11px;
        color: #CBD5E1;
      }
      .diag-title {
        font-size: 11px;
        font-weight: 700;
        color: #38BDF8;
        margin-bottom: 6px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .diag-kv {
        display: grid;
        grid-template-columns: 96px 1fr;
        gap: 3px 6px;
        margin-bottom: 6px;
        font-family: ui-monospace, monospace;
        font-size: 10.5px;
      }
      .diag-k { color: #94A3B8; }
      .diag-v { color: #F1F5F9; word-break: break-word; }
      .diag-btns {
        max-height: 120px;
        overflow-y: auto;
        border-top: 1px solid #162845;
        padding-top: 6px;
        font-family: ui-monospace, monospace;
        font-size: 10px;
      }
      .diag-btn-row {
        padding: 3px 0;
        border-bottom: 1px solid #111F38;
        color: #CBD5E1;
      }
      .diag-btn-row:last-child { border-bottom: none; }
      .diag-en { color: #34D399; }
      .diag-dis { color: #F87171; }
    </style>
  `;

  let lastDockPauseContext = null;

  function validateBeforeDockResume(pauseContext) {
    try {
      checkPortalHealth();
    } catch (err) {
      return {
        ok: false,
        warning: err?.message || "eKavach portal session is unavailable. Log in or refresh the portal before resuming."
      };
    }

    const currentUrl = String(window.location.href || "");
    const onScreening = isScreeningPage(currentUrl);
    const onMembers = isMembersListPage(currentUrl);

    if (!onScreening && !onMembers) {
      return {
        ok: false,
        warning:
          "Portal page navigated away from NCD Members / CHO Screening. Return to the paused screening page before clicking RESUME."
      };
    }

    if (pauseContext?.isScreeningTab && pauseContext?.patientId) {
      if (onScreening) {
        const currentPid = extractPatientIdFromUrl(currentUrl);
        if (currentPid && String(currentPid).toUpperCase() !== String(pauseContext.patientId).toUpperCase()) {
          return {
            ok: false,
            warning: `Portal changed to a different patient (${currentPid}) than the paused patient (${pauseContext.patientLabel || pauseContext.patientId}). Return to the paused patient before resuming to prevent wrong-patient data entry.`
          };
        }
        const activeSec = detectActiveScreeningSection();
        if (activeSec === "unknown" && !hasActiveSpinner() && document.readyState === "complete") {
          // Allow RESUME_AUTOMATION to wait cleanly for dynamic section hydration rather than hard-blocking
        }
      }
    }

    return { ok: true, warning: "" };
  }

  function isPausedFieldMandatoryAndEmpty(fieldName, sectionKey) {
    const normTarget = normalizeSkipFieldName(fieldName);
    if (!normTarget || typeof document === "undefined") return { mandatory: false, empty: false };
    const scope = (sectionKey && getActiveSectionFormRoot?.(sectionKey)) || document;

    const isControlMarkedMandatory = (el, labelText = "") => {
      if (!el) return false;
      if (el.required === true) return true;
      if (el.hasAttribute?.("required")) return true;
      if (String(el.getAttribute?.("aria-required") || "").toLowerCase() === "true") return true;
      if (el.hasAttribute?.("ng-required") && String(el.getAttribute("ng-required") || "").trim().toLowerCase() !== "false") {
        return true;
      }
      const cls = String(el.className || "").toLowerCase();
      if (/\bng-invalid-required\b/.test(cls)) return true;
      if (/\*/.test(String(labelText || ""))) return true;
      const group = el.closest?.(".form-group, .form-field, .row, .col, td, li");
      if (group) {
        const lbl = group.querySelector?.("label, .control-label, .form-label");
        if (lbl && (/\*/.test(String(lbl.textContent || "")) || lbl.querySelector?.(".required, .text-danger, sup"))) {
          return true;
        }
      }
      return false;
    };

    try {
      const ddInsp = readCurrentDropdownValue([fieldName], scope, { strictScope: scope !== document });
      if (ddInsp && ddInsp.found) {
        const ctrl = ddInsp.backingSelect || ddInsp.nativeSelect || ddInsp.customTrigger;
        const lblTxt = normalizeText(ddInsp.found.labelEl?.textContent || "");
        const mandatory = Boolean(
          ddInsp.hasNgInvalidRequired || isControlMarkedMandatory(ctrl, lblTxt) || isControlMarkedMandatory(ddInsp.customTrigger, lblTxt)
        );
        const empty = Boolean(
          ddInsp.hasNgInvalidRequired || !ddInsp.currentValue || isPlaceholderSelection(ddInsp.currentValue)
        );
        return { mandatory, empty };
      }
    } catch (_) {}

    try {
      const labels = Array.from(scope.querySelectorAll("label, .control-label, .form-label")).filter((l) =>
        isVisible(l) && !isInsideExtensionDock(l)
      );
      for (const lbl of labels) {
        const lblText = normalizeText(lbl.textContent);
        const normLbl = normalizeSkipFieldName(lblText);
        if (!normLbl || !(normLbl === normTarget || normLbl.includes(normTarget) || normTarget.includes(normLbl))) {
          continue;
        }
        const forId = lbl.getAttribute("for");
        const container = lbl.closest(".form-group, .form-field, .row, .col, td") || lbl.parentElement;
        const ctrl = (forId ? document.getElementById(forId) : null) || container?.querySelector?.("input, select, textarea");
        if (!ctrl) continue;
        const mandatory = isControlMarkedMandatory(ctrl, lblText);
        if (ctrl.type === "radio") {
          const radios = container ? Array.from(container.querySelectorAll("input[type='radio']")) : [ctrl];
          const anyChecked = radios.some((r) => r.checked);
          return { mandatory, empty: !anyChecked };
        }
        const val = normalizeText(ctrl.value || "");
        const empty = !val || (ctrl.tagName === "SELECT" && isPlaceholderSelection(val));
        return { mandatory, empty };
      }
    } catch (_) {}

    return { mandatory: false, empty: false };
  }

  function canSafelySkipPausedAction(pauseContext) {
    const baseCheck = validateBeforeDockResume(pauseContext);
    if (!baseCheck.ok) {
      return { ok: false, warning: baseCheck.warning };
    }

    const code = String(pauseContext?.errorCode || pauseContext?.failedOperation?.code || "").trim().toUpperCase();
    const field = String(
      pauseContext?.field || pauseContext?.pauseDetails?.field || pauseContext?.failedOperation?.field || ""
    ).trim();
    const sectionKey = String(
      pauseContext?.sectionKey ||
        pauseContext?.failedOperation?.sectionKey ||
        (isScreeningPage() ? detectActiveScreeningSection() : "") ||
        ""
    ).trim();
    const sectionLabel = String(
      pauseContext?.sectionLabel ||
        pauseContext?.pauseDetails?.section ||
        (sectionKey ? SECTION_DISPLAY_NAMES[sectionKey] : "") ||
        "Current Section"
    ).trim();

    if (!isScreeningPage()) {
      return {
        ok: false,
        warning:
          "No screening section field is paused on this page. Click NEXT to move to the next eligible patient, or RESUME to retry."
      };
    }

    const nonSkippableCodes = new Set([
      "SAVE_TIMEOUT",
      "MISSING_SAVE_BUTTON",
      "MANDATORY_FIELD_REQUIRED",
      "PORTAL_ERROR",
      "NETWORK_ERROR",
      "MISSING_MODAL_BUTTON",
      "UNEXPECTED_CONFIRM_DIALOG",
      "DUPLICATE_SUBMIT_BLOCKED",
      "SECTION_SHIFT_LOOP",
      "LAYOUT_CHANGED",
      "UNKNOWN_SECTION",
      "MAPPING_MISMATCH",
      "MAPPING_ROW_MISSING",
      "END_OF_MEMBERS_LIST",
      "EXAMINE_DISABLED_PAUSE",
      "PERFORM_SCREENING_NOT_FOUND",
      "INVALID_EXCEL_DATA"
    ]);
    if (nonSkippableCodes.has(code)) {
      return {
        ok: false,
        warning:
          "This paused step cannot be safely skipped because mandatory portal validation, Excel integrity, or Save & Continue confirmation cannot be bypassed. Resolve the issue and click RESUME, or click NEXT to move to the next eligible patient."
      };
    }

    if (!field || /^section\s*tab$/i.test(field) || /^section\s*form$/i.test(field)) {
      return {
        ok: false,
        warning:
          "No specific failed field or action is paused to skip safely. Click RESUME to retry, or click NEXT to move to the next eligible patient."
      };
    }

    const mandatoryStatus = isPausedFieldMandatoryAndEmpty(field, sectionKey);
    if (mandatoryStatus.mandatory && mandatoryStatus.empty) {
      return {
        ok: false,
        warning: `Cannot safely skip mandatory field "${field}" while it is empty or invalid. Fill/select it on the portal and click RESUME, or click NEXT to move to the next eligible patient.`
      };
    }

    return {
      ok: true,
      warning: "",
      skipAction: {
        patientId: String(pauseContext?.patientId || extractPatientIdFromUrl() || "").trim(),
        sectionKey,
        sectionLabel,
        field,
        code
      }
    };
  }

  function validateBeforeDockNext(pauseContext) {
    try {
      checkPortalHealth();
    } catch (err) {
      return {
        ok: false,
        warning: err?.message || "eKavach portal session is unavailable. Log in or refresh the portal before continuing."
      };
    }
    const currentUrl = String(window.location.href || "");
    if (!isScreeningPage(currentUrl) && !isMembersListPage(currentUrl)) {
      return {
        ok: false,
        warning: "Portal page is neither NCD Members nor CHO Screening. Open eKavach before clicking NEXT."
      };
    }
    const code = String(pauseContext?.errorCode || pauseContext?.failedOperation?.code || "").trim().toUpperCase();
    if (code === "END_OF_MEMBERS_LIST") {
      return {
        ok: false,
        warning: "No more eligible patients are available on the NCD Members page."
      };
    }
    if (code === "MAPPING_ROW_MISSING") {
      return {
        ok: false,
        warning: "No Excel data row is available for the next patient. Upload a valid Excel file before continuing."
      };
    }
    return { ok: true, warning: "" };
  }

  function renderDockError(code, stage, message, diagnostics = null, pauseContext = null) {
    const root = ensureDock();
    const resolvedPauseContext = pauseContext || buildPauseContext(code, stage, message);
    lastDockPauseContext = resolvedPauseContext;
    const pauseDetails = resolvedPauseContext?.pauseDetails || null;

    let diagHtml = "";
    if (diagnostics && typeof diagnostics === "object") {
      const visBtns = Array.isArray(diagnostics.visibleButtons) ? diagnostics.visibleButtons : [];
      const btnRowsHtml = visBtns.length
        ? visBtns
            .slice(0, 14)
            .map((b) => {
              const label = b.text || b.ariaLabel || b.title || b.value || b.id || "<unlabeled>";
              const statusCls = b.enabled ? "diag-en" : "diag-dis";
              const statusTxt = b.enabled ? "ENABLED" : `DISABLED (${b.disabledReason || "disabled"})`;
              const attrs = [
                b.tag ? `<${b.tag}>` : "",
                b.type ? `type=${b.type}` : "",
                b.id ? `#${b.id}` : "",
                b.container ? `@${b.container}` : ""
              ]
                .filter(Boolean)
                .join(" ");
              return `<div class="diag-btn-row"><span class="${statusCls}">[${escapeHtml(statusTxt)}]</span> "${escapeHtml(label)}" <span style="color:#94A3B8">${escapeHtml(attrs)}</span></div>`;
            })
            .join("")
        : '<div class="diag-btn-row" style="color:#94A3B8">No visible buttons detected in workspace/footer.</div>';

      diagHtml = `
        <div class="diag-box">
          <div class="diag-head">
            <div class="diag-title" style="margin-bottom:0">DOM Diagnostics (${visBtns.length} visible button${visBtns.length === 1 ? "" : "s"})</div>
            <button type="button" class="diag-copy-btn" id="nand-copy-diag">Copy</button>
          </div>
          <div class="diag-kv">
            <span class="diag-k">Patient:</span><span class="diag-v">${escapeHtml(diagnostics.patientNumber || diagnostics.patientId || "--")}</span>
            <span class="diag-k">Section:</span><span class="diag-v">${escapeHtml(diagnostics.sectionName || stage)} (detected: ${escapeHtml(diagnostics.detectedActiveSection || "--")})</span>
            <span class="diag-k">Retries:</span><span class="diag-v">${escapeHtml(String(diagnostics.retryCount ?? 0))}</span>
            <span class="diag-k">Active Form:</span><span class="diag-v">${escapeHtml(diagnostics.activeForm || "none")}</span>
            <span class="diag-k">Footers:</span><span class="diag-v">${escapeHtml((diagnostics.footerContainers || []).slice(0, 3).join(", ") || "none")}</span>
            <span class="diag-k">Reason:</span><span class="diag-v">${escapeHtml(diagnostics.failureReason || message)}</span>
          </div>
          <div class="diag-btns">${btnRowsHtml}</div>
        </div>
      `;
    }

    const structuredDetailsHtml = pauseDetails
      ? `
        <div class="err-box" style="display:flex;flex-direction:column;gap:4px;">
          ${pauseDetails.patient || resolvedPauseContext.patientLabel ? `<div><strong>Patient:</strong> ${escapeHtml(pauseDetails.patient || resolvedPauseContext.patientLabel)}</div>` : ""}
          <div><strong>Section:</strong> ${escapeHtml(pauseDetails.section || stage || "Screening")}</div>
          ${pauseDetails.field ? `<div><strong>Field:</strong> ${escapeHtml(pauseDetails.field)}</div>` : ""}
          ${pauseDetails.requiredValue ? `<div><strong>Required Value:</strong> ${escapeHtml(pauseDetails.requiredValue)}</div>` : ""}
          <div><strong>Reason:</strong> ${escapeHtml(pauseDetails.reason || message)}</div>
        </div>
      `
      : `<div class="err-box"><strong>${escapeHtml(stage)}:</strong> ${escapeHtml(message)}</div>`;

    const contextParts = [
      resolvedPauseContext.patientLabel || "",
      pauseDetails?.section || resolvedPauseContext.sectionLabel || stage || ""
    ].filter(Boolean);
    const pauseContextHtml = contextParts.length
      ? `<p class="pause-context">Paused at: <strong>${escapeHtml(contextParts.join(" · "))}</strong>. Choose <strong>RESUME</strong> to retry this step, <strong>SKIP</strong> to skip only this failed field, <strong>NEXT</strong> for the next patient, or <strong>DISMISS</strong>.</p>`
      : "";

    root.innerHTML = `${DOCK_STYLES}
      <div class="card">
        <div class="hdr">
          <span class="brand">NAND NCD Automation</span>
          <span class="meta">PAUSED</span>
        </div>
        <h4 class="title">Automation Paused – Action Needed</h4>
        ${pauseContextHtml}
        ${structuredDetailsHtml}
        ${diagHtml}
        <div class="warn-box resume-warn" id="nand-resume-warning" role="alert"></div>
        <div class="actions-paused">
          <button type="button" class="btn btn-primary" id="nand-resume">RESUME</button>
          <button type="button" class="btn btn-next" id="nand-next">NEXT</button>
          <button type="button" class="btn btn-ghost" id="nand-dismiss">DISMISS</button>
        </div>
      </div>`;

    const resumeBtn = root.getElementById("nand-resume");
    const nextBtn = root.getElementById("nand-next");
    const dismissBtn = root.getElementById("nand-dismiss");
    const warnEl = root.getElementById("nand-resume-warning");

    const setActionBusy = (busy, activeBtn = null, busyLabel = "") => {
      for (const b of [resumeBtn, nextBtn]) {
        if (!b) continue;
        b.disabled = busy;
      }
      if (busy && activeBtn && busyLabel) {
        activeBtn.textContent = busyLabel;
      } else {
        if (resumeBtn) resumeBtn.textContent = "RESUME";
        if (nextBtn) nextBtn.textContent = "NEXT";
      }
    };

    const showInlineWarn = (txt) => {
      if (!warnEl) return;
      warnEl.textContent = txt;
      warnEl.style.display = "block";
    };

    const clearInlineWarn = () => {
      if (!warnEl) return;
      warnEl.style.display = "none";
      warnEl.textContent = "";
    };

    // DISMISS: closes ONLY the pause notification while keeping automation paused and preserving all state/progress
    dismissBtn?.addEventListener("click", () => {
      clearDockTask();
    });

    // RESUME: verifies portal state, closes popup, and continues from the exact paused point without reloading
    resumeBtn?.addEventListener("click", async () => {
      if (!resumeBtn || resumeBtn.disabled) return;
      clearInlineWarn();

      const preCheck = validateBeforeDockResume(lastDockPauseContext);
      if (!preCheck.ok) {
        showInlineWarn(preCheck.warning);
        return;
      }

      setActionBusy(true, resumeBtn, "Resuming...");
      try {
        const currentSec = isScreeningPage() ? detectActiveScreeningSection() : "unknown";
        await sendBg({
          type: "RESUME_AUTOMATION",
          fromDock: true,
          currentUrl: window.location.href,
          currentSectionKey: currentSec !== "unknown" ? currentSec : null
        });
        clearDockTask();
      } catch (err) {
        setActionBusy(false);
        showInlineWarn(
          err?.message || "Unable to resume automation safely. Check the portal page and try again."
        );
      }
    });

    // NEXT: stops processing the current patient (preserving saved sections & Excel mapping) and moves to the next eligible patient
    nextBtn?.addEventListener("click", async () => {
      if (!nextBtn || nextBtn.disabled) return;
      clearInlineWarn();

      const nextCheck = validateBeforeDockNext(lastDockPauseContext);
      if (!nextCheck.ok) {
        showInlineWarn(nextCheck.warning);
        return;
      }

      setActionBusy(true, nextBtn, "Moving...");
      try {
        stopLoopLocally();
        await sendBg({
          type: "NEXT_PATIENT_FROM_PAUSE",
          fromDock: true,
          currentUrl: window.location.href,
          patientId: lastDockPauseContext?.patientId || (isScreeningPage() ? extractPatientIdFromUrl() : ""),
          ekavachId: lastDockPauseContext?.ekavachId || "",
          patientName: lastDockPauseContext?.patientName || "",
          stableKey: lastDockPauseContext?.ekavachId || lastDockPauseContext?.patientId || ""
        });
        clearDockTask();
      } catch (err) {
        setActionBusy(false);
        showInlineWarn(
          err?.message || "Unable to move to the next eligible patient. Check the NCD Members tab and try again."
        );
      }
    });

    if (diagnostics) {
      root.getElementById("nand-copy-diag")?.addEventListener("click", async () => {
        const copyBtn = root.getElementById("nand-copy-diag");
        try {
          await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));
          if (copyBtn) copyBtn.textContent = "Copied!";
        } catch {
          if (copyBtn) copyBtn.textContent = "Console";
        }
      });
    }
  }

  function renderDockCompleted(state) {
    const root = ensureDock();
    const totalUploaded = Number(state.excelValidRecords) || Number(state.targetCount) || Number(state.completedCount) || 0;
    const screened = Number(state.completedCount) || 0;
    const skipped = Number(state.skippedCount) || 0;
    const pending = Math.max(0, (Number(state.targetCount) || totalUploaded) - screened);
    root.innerHTML = `${DOCK_STYLES}
      <div class="card">
        <div class="hdr">
          <span class="brand">NAND NCD Automation</span>
          <span class="meta">COMPLETED</span>
        </div>
        <h4 class="title">Screening Completed Successfully</h4>
        <p class="desc">Uploaded Records: <strong>${totalUploaded}</strong> · Successfully Screened: <strong>${screened}</strong> · Disabled Patients Skipped: <strong>${skipped}</strong> · Pending: <strong>${pending}</strong> · Status: <strong>Ready for Report Review</strong>.</p>
        <div class="actions">
          <button class="btn btn-primary" id="nand-dismiss">Close Notice</button>
        </div>
      </div>`;
    root.getElementById("nand-dismiss")?.addEventListener("click", clearDockTask);
  }

  function renderDockExpired(title, message) {
    const root = ensureDock();
    const safeTitle = title || "Automation Access Expired";
    const safeMsg = message || "Please Contact Developer to Renew Access.";
    root.innerHTML = `${DOCK_STYLES}
      <div class="card">
        <div class="hdr">
          <span class="brand">NAND NCD Automation</span>
          <span class="meta">EXPIRED</span>
        </div>
        <h4 class="title">${escapeHtml(safeTitle)}</h4>
        <div class="err-box">${escapeHtml(safeMsg)}</div>
        <p class="desc">Your uploaded Excel records and completed screening progress have been safely preserved.</p>
        <div class="actions">
          <button type="button" class="btn btn-primary" id="nand-dismiss">Dismiss</button>
        </div>
      </div>`;
    root.getElementById("nand-dismiss")?.addEventListener("click", clearDockTask);
  }

  async function handleSafeTimerExpiryPause(sectionLabel = "", info = null) {
    const title = info?.title || "Automation Access Expired";
    const message = info?.message || "Please Contact Developer to Renew Access.";
    try {
      await sendBg({
        type: "CONTENT_TIMER_EXPIRED_PAUSE",
        sectionLabel: sectionLabel || ""
      });
    } catch (_) {}
    renderDockExpired(title, message);
    stopLoopLocally();
  }

  async function checkTimerAccessBeforeStep(sectionLabel = "") {
    if (timerExpiredPendingPause) {
      await handleSafeTimerExpiryPause(sectionLabel, timerExpiredPauseInfo);
      return false;
    }
    try {
      const access = await sendBg({ type: "CHECK_ACCESS_STATUS" });
      if (access && access.allowed === false) {
        timerExpiredPendingPause = true;
        timerExpiredPauseInfo = {
          title: access.title || "Automation Access Expired",
          message: access.message || "Please Contact Developer to Renew Access.",
          reason: access.reason || ""
        };
        await handleSafeTimerExpiryPause(sectionLabel, timerExpiredPauseInfo);
        return false;
      }
    } catch (_) {}
    return true;
  }

  function renderOperatorDockTask(task) {
    const root = ensureDock();
    let bodyHtml = "";

    if (task.kind === "personal_history_verify") {
      const { historyAudit, existingHeight, existingWeight, heightPreserved, weightPreserved } = task.data;
      const rowsHtml = historyAudit
        .map(
          (h) => `
          <span class="qa-lbl">${escapeHtml(h.label)}${h.preserved ? " (preserved)" : ""}</span>
          <select class="qa-sel" data-hkey="${escapeHtml(h.key)}" ${h.preserved ? "disabled" : ""}>
            <option value="No" ${h.proposedAnswer === "No" ? "selected" : ""}>No</option>
            <option value="Yes" ${h.proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
          </select>`
        )
        .join("");

      bodyHtml = `
        <div class="qa-grid">${rowsHtml}</div>
        <div class="field">
          <label>Height (cm)${heightPreserved ? " · Preserved" : ""}</label>
          <input type="number" step="0.1" id="dock-height" value="${escapeHtml(existingHeight)}" ${heightPreserved ? "disabled" : ""} placeholder="Enter actual measured cm" />
        </div>
        <div class="field">
          <label>Weight (kg)${weightPreserved ? " · Preserved" : ""}</label>
          <input type="number" step="0.1" id="dock-weight" value="${escapeHtml(existingWeight)}" ${weightPreserved ? "disabled" : ""} placeholder="Enter actual measured kg" />
        </div>
        <div class="bmi-line" id="dock-bmi">BMI: --</div>
      `;
    } else if (task.kind === "hypertension_input") {
      const {
        existingSystolic,
        existingDiastolic,
        existingHeartRate,
        systolicPreserved,
        diastolicPreserved,
        heartRatePreserved
      } = task.data;
      bodyHtml = `
        <div class="field">
          <label>Systolic BP (mmHg)${systolicPreserved ? " · Preserved" : ""}</label>
          <input type="number" id="dock-sys" value="${escapeHtml(existingSystolic)}" ${systolicPreserved ? "disabled" : ""} placeholder="Actual Systolic BP" />
        </div>
        <div class="field">
          <label>Diastolic BP (mmHg)${diastolicPreserved ? " · Preserved" : ""}</label>
          <input type="number" id="dock-dia" value="${escapeHtml(existingDiastolic)}" ${diastolicPreserved ? "disabled" : ""} placeholder="Actual Diastolic BP" />
        </div>
        <div class="field">
          <label>Heart Rate (BPM)${heartRatePreserved ? " · Preserved" : ""}</label>
          <input type="number" id="dock-hr" value="${escapeHtml(existingHeartRate)}" ${heartRatePreserved ? "disabled" : ""} placeholder="Actual Heart Rate" />
        </div>
      `;
    } else if (task.kind === "diabetes_input") {
      const { existingRandom, randomPreserved } = task.data;
      bodyHtml = `
        <div class="field">
          <label>Random Blood Glucose (mg/dL)${randomPreserved ? " · Preserved" : ""}</label>
          <input type="number" id="dock-rbs" value="${escapeHtml(existingRandom)}" ${randomPreserved ? "disabled" : ""} placeholder="Actual Random Glucose" />
        </div>
      `;
    } else if (task.kind === "oral_verify") {
      const { proposedAnswer, preserved } = task.data;
      bodyHtml = `
        <div class="field">
          <label>Any issues in mouth?${preserved ? " · Preserved" : ""}</label>
          <select id="dock-oral" ${preserved ? "disabled" : ""}>
            <option value="No" ${proposedAnswer === "No" ? "selected" : ""}>No</option>
            <option value="Yes" ${proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
          </select>
        </div>
      `;
    } else if (task.kind === "breast_verify") {
      bodyHtml = `
        <div class="warn-box">Health Infrastructure verified (${escapeHtml(task.data.healthInfrastructure)}). All other Breast section fields remain untouched.</div>
      `;
    } else if (task.kind === "cervical_verify") {
      const rowsHtml = task.data.cervicalAudit
        .map(
          (c) => `
          <span class="qa-lbl">${escapeHtml(c.label)}${c.preserved ? " (preserved)" : ""}</span>
          <select class="qa-sel" data-ckey="${escapeHtml(c.key)}" ${c.preserved ? "disabled" : ""}>
            <option value="No" ${c.proposedAnswer === "No" ? "selected" : ""}>No</option>
            <option value="Yes" ${c.proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
          </select>`
        )
        .join("");
      bodyHtml = `<div class="qa-grid">${rowsHtml}</div>`;
    } else if (task.kind === "copd_verify") {
      const { existingCough, proposedCough, existingDyspnoea, dyspnoeaSeverity } = task.data;
      bodyHtml = `
        <div class="field">
          <label>Do you now have cough?${existingCough ? " · Preserved" : ""}</label>
          <select id="dock-cough" ${existingCough ? "disabled" : ""}>
            <option value="No" ${proposedCough === "No" ? "selected" : ""}>No</option>
            <option value="Yes" ${proposedCough === "Yes" ? "selected" : ""}>Yes</option>
          </select>
        </div>
        <div class="warn-box">Severity of Dyspnoea${existingDyspnoea ? " (preserved)" : ""}: <strong>${escapeHtml(dyspnoeaSeverity)}</strong></div>
      `;
    } else if (task.kind === "completion_verify") {
      const secs = (task.data.sectionsProcessed || []).join(", ");
      bodyHtml = `<div class="warn-box">Verified sections saved: <strong>${escapeHtml(secs)}</strong>. Confirm completion only if the portal shows no remaining required sections.</div>`;
    } else if (task.kind === "confirm_action_modal" || task.kind === "info_patient_modal") {
      bodyHtml = `<div class="warn-box">${escapeHtml(task.data.modalMessage)}</div>`;
    }

    const approveLabel =
      task.kind === "confirm_action_modal"
        ? 'Approve & Click "Yes"'
        : task.kind === "info_patient_modal"
        ? 'Acknowledge & Click "Close"'
        : task.kind === "completion_verify"
        ? "Confirm Completed & Next"
        : "Verify & Save Continue";

    const showNeedsAttention = Boolean(task.data?.allowNeedsAttention);

    root.innerHTML = `${DOCK_STYLES}
      <div class="card">
        <div class="hdr">
          <span class="brand">NAND NCD Automation · ${escapeHtml(task.stage)}</span>
          <span class="meta">${escapeHtml(task.patientId || "--")}</span>
        </div>
        <h4 class="title">${escapeHtml(task.title)}</h4>
        <p class="desc">${escapeHtml(task.instructions)}</p>
        ${bodyHtml}
        <div class="actions">
          <button class="btn btn-ghost" id="dock-pause">Pause</button>
          ${showNeedsAttention ? '<button class="btn btn-warn" id="dock-needs-attention">Needs Attention &amp; Next</button>' : ""}
          <button class="btn btn-primary" id="dock-approve">${approveLabel}</button>
        </div>
      </div>`;

    if (task.kind === "personal_history_verify") {
      const hEl = root.getElementById("dock-height");
      const wEl = root.getElementById("dock-weight");
      const bmiEl = root.getElementById("dock-bmi");
      const updateBmi = () => {
        const h = parseFloat(hEl.value);
        const w = parseFloat(wEl.value);
        if (Number.isFinite(h) && Number.isFinite(w) && h > 0) {
          bmiEl.textContent = `Calculated BMI: ${(w / Math.pow(h / 100, 2)).toFixed(1)} kg/m²`;
        } else {
          bmiEl.textContent = "Calculated BMI: --";
        }
      };
      hEl.addEventListener("input", updateBmi);
      wEl.addEventListener("input", updateBmi);
      updateBmi();
    }

    root.getElementById("dock-pause")?.addEventListener("click", () => {
      sendBg({ type: "OPERATOR_RESOLVE_TASK", taskId: task.taskId, decision: "cancel" }).catch(() => {});
    });

    root.getElementById("dock-needs-attention")?.addEventListener("click", () => {
      sendBg({ type: "OPERATOR_RESOLVE_TASK", taskId: task.taskId, decision: "needs_attention" }).catch(() => {});
    });

    root.getElementById("dock-approve")?.addEventListener("click", () => {
      const payload = {};
      if (task.kind === "personal_history_verify") {
        const mh = {};
        root.querySelectorAll("[data-hkey]").forEach((sel) => {
          mh[sel.getAttribute("data-hkey")] = sel.value;
        });
        const hVal = root.getElementById("dock-height").value.trim();
        const wVal = root.getElementById("dock-weight").value.trim();
        if (!hVal || !wVal) {
          const warnEl = root.getElementById("dock-val-warn");
          warnEl.style.display = "block";
          warnEl.textContent = "Please enter actual measured Height and Weight before proceeding.";
          return;
        }
        payload.medicalHistory = mh;
        payload.height = hVal;
        payload.weight = wVal;
      } else if (task.kind === "hypertension_input") {
        const s = root.getElementById("dock-sys").value.trim();
        const d = root.getElementById("dock-dia").value.trim();
        const hr = root.getElementById("dock-hr").value.trim();
        if (!s || !d || !hr) {
          const warnEl = root.getElementById("dock-val-warn");
          warnEl.style.display = "block";
          warnEl.textContent = "Please enter actual Systolic BP, Diastolic BP, and Heart Rate.";
          return;
        }
        payload.systolic = s;
        payload.diastolic = d;
        payload.heartRate = hr;
      } else if (task.kind === "diabetes_input") {
        const rbs = root.getElementById("dock-rbs").value.trim();
        if (!rbs) {
          const warnEl = root.getElementById("dock-val-warn");
          warnEl.style.display = "block";
          warnEl.textContent = "Please enter actual measured Random Blood Glucose.";
          return;
        }
        payload.randomGlucose = rbs;
      } else if (task.kind === "oral_verify") {
        payload.oralMouthIssue = root.getElementById("dock-oral").value;
      } else if (task.kind === "cervical_verify") {
        const cq = {};
        root.querySelectorAll("[data-ckey]").forEach((sel) => {
          cq[sel.getAttribute("data-ckey")] = sel.value;
        });
        payload.cervicalQuestions = cq;
      } else if (task.kind === "copd_verify") {
        payload.copdCough = root.getElementById("dock-cough").value;
      }

      sendBg({
        type: "OPERATOR_RESOLVE_TASK",
        taskId: task.taskId,
        decision: "approve",
        payload
      }).catch(() => {});
    });
  }

  /* --------------------------------------------------------------------------
   * Automatic Page-Load Readiness Engine & SPA Navigation Observer (v3.0.3)
   * -------------------------------------------------------------------------- */
  function isLoginOrSessionExpiredScreen() {
    const href = String(window.location.href || "").toLowerCase();
    const bodyText = String(document.body?.innerText || "").toLowerCase();
    if (
      href.includes("/login") ||
      href.includes("/signin") ||
      bodyText.includes("session expired") ||
      bodyText.includes("session has expired") ||
      bodyText.includes("please login again")
    ) {
      return true;
    }
    const pwdInput = document.querySelector("input[type='password']");
    if (pwdInput && isVisible(pwdInput) && !isMembersListPage() && !isScreeningPage()) {
      return true;
    }
    return false;
  }

  function hasVisibleCaptchaChallenge() {
    const captcha = document.querySelector("[class*='captcha' i], iframe[src*='recaptcha' i]");
    return Boolean(captcha && isVisible(captcha));
  }

  function getCurrentPageType() {
    if (isLoginOrSessionExpiredScreen()) return "login";
    if (isMembersListPage()) return "members";
    if (isScreeningPage()) return "screening";
    return "other";
  }

  function hasExplicitEmptyMembersMessage() {
    const bodyText = String(document.body?.innerText || "");
    return /\b(no records? found|no data available|no members? found|no patients? found|0 records?)\b/i.test(bodyText);
  }

  function buildReadinessPseudoSettings(settingsOverride = null) {
    return {
      selectors: {
        membersTableRow: settingsOverride?.selectors?.membersTableRow || "table tbody tr, .table tbody tr, [role='row']",
        examineButtonText: settingsOverride?.selectors?.examineButtonText || "Examine"
      }
    };
  }

  function inspectPortalReadinessSnapshot(settingsOverride = null) {
    const url = window.location.href;
    const readyState = document.readyState;
    const loginRequired = isLoginOrSessionExpiredScreen();
    const hasCaptcha = hasVisibleCaptchaChallenge();
    const pageType = loginRequired ? "login" : isMembersListPage(url) ? "members" : isScreeningPage(url) ? "screening" : "other";
    const isLoading = hasActiveSpinner();
    const pseudoSettings = buildReadinessPseudoSettings(settingsOverride);

    if (pageType === "members") {
      const rows = getLiveMemberRows(pseudoSettings);
      let examineCount = 0;
      let activeExamineCount = 0;
      for (const r of rows) {
        const btn = findExamineControlInRow(r, pseudoSettings);
        if (btn) {
          examineCount++;
          if (isExamineButtonClickable(btn)) activeExamineCount++;
        }
      }
      return {
        url,
        readyState,
        pageType,
        isLoading,
        loginRequired,
        hasCaptcha,
        rowCount: rows.length,
        examineCount,
        activeExamineCount,
        hasExplicitEmpty: rows.length === 0 && hasExplicitEmptyMembersMessage()
      };
    }

    if (pageType === "screening") {
      const summary = extractScreeningPatientSummary();
      const activeSection = detectActiveScreeningSection();
      return {
        url,
        readyState,
        pageType,
        isLoading,
        loginRequired,
        hasCaptcha,
        patientId: extractPatientIdFromUrl(url),
        summaryHydrated: !summary.isPlaceholder && Boolean(summary.ekavachId || summary.gender || summary.patientName),
        activeSection,
        sectionReady: activeSection !== "unknown"
      };
    }

    return {
      url,
      readyState,
      pageType,
      isLoading,
      loginRequired,
      hasCaptcha
    };
  }

  function waitForDocumentDomReady(maxWaitMs = 8000) {
    return new Promise((resolve) => {
      if (document.readyState === "complete") {
        resolve("complete");
        return;
      }
      let settled = false;
      let timer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        document.removeEventListener("DOMContentLoaded", onDomReady);
        window.removeEventListener("load", onLoad);
        resolve(document.readyState);
      };
      const onLoad = () => done();
      const onDomReady = () => {
        // After DOMContentLoaded, allow up to 2.5s for full load before proceeding to app readiness checks
        if (timer) clearTimeout(timer);
        timer = setTimeout(done, Math.min(2500, maxWaitMs));
      };
      document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
      window.addEventListener("load", onLoad, { once: true });
      timer = setTimeout(done, Math.max(1500, maxWaitMs));
    });
  }

  async function waitForPortalPageReady(options = {}) {
    const timeoutMs = Math.max(4000, Math.min(45000, Number(options.timeoutMs) || 35000));
    const startTime = Date.now();
    const deadline = startTime + timeoutMs;

    let cachedSettings = null;
    try {
      const res = await sendBg({ type: "GET_ALL_DATA" });
      if (res && res.settings) cachedSettings = res.settings;
    } catch (_) {}

    if (document.readyState !== "complete") {
      updateStatus({ connectionMessage: "Waiting for eKavach Page..." }).catch(() => {});
      await waitForDocumentDomReady(Math.min(15000, Math.max(2500, deadline - Date.now() - 4000)));
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer = null;
      let pollTimer = null;
      let firstRowsSeenAt = 0;
      let firstEmptySeenAt = 0;
      let otherPageStartAt = 0;
      let lastEmittedStatus = "";

      const emitWaitStage = (msg) => {
        if (!msg || msg === lastEmittedStatus) return;
        lastEmittedStatus = msg;
        updateStatus({ connectionMessage: msg }).catch(() => {});
      };

      let readyThrottleId = null;

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (observer) {
          try {
            observer.disconnect();
          } catch (_) {}
          observer = null;
        }
        if (pollTimer) clearInterval(pollTimer);
        if (readyThrottleId) clearTimeout(readyThrottleId);
        resolve({ ok: true, ...payload });
      };

      const evaluate = () => {
        if (settled) return;
        const now = Date.now();
        const snap = inspectPortalReadinessSnapshot(cachedSettings);

        if (snap.loginRequired) {
          finish({
            ready: false,
            reason: "LOGIN_REQUIRED",
            pageType: "login",
            url: snap.url,
            message: "eKavach login screen detected. Please log into eKavach manually and click Retry."
          });
          return;
        }

        if (snap.hasCaptcha) {
          finish({
            ready: false,
            reason: "SECURITY_CHALLENGE",
            pageType: snap.pageType,
            url: snap.url,
            message: "Security verification / CAPTCHA detected on eKavach. Complete it manually and click Retry."
          });
          return;
        }

        if (snap.pageType === "members") {
          otherPageStartAt = 0;
          emitWaitStage(snap.isLoading ? "Waiting for eKavach Page..." : "Waiting for Patient Data...");
          if (snap.rowCount > 0) {
            if (!firstRowsSeenAt) firstRowsSeenAt = now;
            const examineHydrated = snap.examineCount > 0 || now - firstRowsSeenAt >= 1800;
            if (!snap.isLoading && examineHydrated) {
              finish({
                ready: true,
                pageType: "members",
                url: snap.url,
                rowCount: snap.rowCount,
                examineCount: snap.examineCount,
                activeExamineCount: snap.activeExamineCount
              });
              return;
            }
          } else if (snap.hasExplicitEmpty && !snap.isLoading) {
            if (!firstEmptySeenAt) firstEmptySeenAt = now;
            if (now - firstEmptySeenAt >= 2000) {
              finish({
                ready: false,
                reason: "EMPTY_PATIENT_LIST",
                pageType: "members",
                url: snap.url,
                rowCount: 0,
                message:
                  "No patient rows are currently shown on the eKavach NCD Members page. Load or select the patient list and click Retry."
              });
              return;
            }
          }
        } else if (snap.pageType === "screening") {
          otherPageStartAt = 0;
          emitWaitStage(snap.isLoading ? "Waiting for eKavach Page..." : "Waiting for Patient Data...");
          if (!snap.isLoading && snap.sectionReady) {
            emitWaitStage("Screening Page Loaded...");
            finish({
              ready: true,
              pageType: "screening",
              url: snap.url,
              patientId: snap.patientId,
              activeSection: snap.activeSection
            });
            return;
          }
        } else {
          emitWaitStage("Waiting for eKavach Page...");
          // Allow slow Angular SPA redirects a generous bounded window before reporting wrong page
          if (!otherPageStartAt) otherPageStartAt = now;
          if (!snap.isLoading && now - otherPageStartAt >= 5000) {
            finish({
              ready: false,
              reason: "WRONG_PORTAL_PAGE",
              pageType: "other",
              url: snap.url,
              message:
                "Open the eKavach NCD Members page (or a patient's CHO Screening page) and click Retry."
            });
            return;
          }
        }

        if (now >= deadline) {
          if (snap.pageType === "members") {
            if (snap.rowCount > 0) {
              finish({
                ready: true,
                pageType: "members",
                url: snap.url,
                rowCount: snap.rowCount,
                examineCount: snap.examineCount,
                activeExamineCount: snap.activeExamineCount
              });
              return;
            }
            finish({
              ready: false,
              reason: "PATIENT_LIST_TIMEOUT",
              pageType: "members",
              url: snap.url,
              message:
                "Timed out waiting for the eKavach NCD Members patient list and Examine buttons to finish loading. Wait for the table to load and click Retry."
            });
            return;
          }
          if (snap.pageType === "screening") {
            if (snap.sectionReady) {
              emitWaitStage("Screening Page Loaded...");
              finish({
                ready: true,
                pageType: "screening",
                url: snap.url,
                patientId: snap.patientId,
                activeSection: snap.activeSection
              });
              return;
            }
            finish({
              ready: false,
              reason: "SCREENING_PAGE_TIMEOUT",
              pageType: "screening",
              url: snap.url,
              message:
                "Timed out waiting for the CHO Screening section form to finish rendering. Wait for the form to load and click Retry."
            });
            return;
          }
          finish({
            ready: false,
            reason: "PORTAL_LOAD_TIMEOUT",
            pageType: snap.pageType,
            url: snap.url,
            message:
              "eKavach portal did not finish loading in time. Wait for the NCD Members or Screening page to load and click Retry."
          });
        }
      };

      const scheduleEvaluate = () => {
        if (settled || readyThrottleId) return;
        readyThrottleId = setTimeout(() => {
          readyThrottleId = null;
          evaluate();
        }, 10);
      };

      try {
        if (typeof MutationObserver === "function" && document.documentElement) {
          observer = new MutationObserver(scheduleEvaluate);
          observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "style", "disabled", "aria-busy", "hidden"]
          });
        }
      } catch (_) {}

      pollTimer = setInterval(evaluate, observer ? 100 : 20);
      evaluate();
    });
  }

  let lastObservedHref = window.location.href;
  function notifyRouteChangeIfNeeded() {
    const currentHref = window.location.href;
    if (currentHref === lastObservedHref) return;
    lastObservedHref = currentHref;
    sendBg({
      type: "CONTENT_ROUTE_CHANGED",
      url: currentHref,
      pageType: getCurrentPageType()
    })
      .then((res) => {
        if (res && res.shouldRun && !isLoopActive) {
          runAutomationLoop();
        }
      })
      .catch(() => {});
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("popstate", notifyRouteChangeIfNeeded);
    window.addEventListener("hashchange", notifyRouteChangeIfNeeded);
    setInterval(notifyRouteChangeIfNeeded, 250);
  }

  /* --------------------------------------------------------------------------
   * Incoming Messages from Background Service Worker
   * -------------------------------------------------------------------------- */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === "PING") {
      const pageType = getCurrentPageType();
      const isLoading = hasActiveSpinner();
      const membersReady =
        pageType === "members" && !isLoading
          ? getLiveMemberRows({ selectors: { membersTableRow: "table tbody tr, .table tbody tr, [role='row']" } })
              .length > 0
          : false;
      const screeningReady =
        pageType === "screening" && !isLoading
          ? detectActiveScreeningSection() !== "unknown"
          : false;
      sendResponse({
        ok: true,
        attached: true,
        version: window.__NAND_EKAVACH_VERSION__ || "1.8.5",
        url: window.location.href,
        readyState: document.readyState,
        pageType,
        membersReady,
        screeningReady,
        isLoading,
        isLoopActive
      });
      return false;
    }

    if (msg.type === "WAIT_FOR_PAGE_READY") {
      waitForPortalPageReady(msg)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            ready: false,
            error: err?.message || "Failed while waiting for eKavach page readiness."
          })
        );
      return true;
    }

    if (msg.type === "SCAN_MEMBERS_PREVIEW") {
      (async () => {
        try {
          let patients = scanMembersListForPreview(msg.rowSelector, msg.examineText);
          if (patients.length === 0 && isMembersListPage()) {
            await waitForPortalPageReady({ timeoutMs: 6000 });
            patients = scanMembersListForPreview(msg.rowSelector, msg.examineText);
          }
          sendResponse({ ok: true, patients });
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || "Failed to scan NCD Members list" });
        }
      })();
      return true;
    }

    if (msg.type === "START_OR_RESUME" || msg.type === "RUN_TICK") {
      timerExpiredPendingPause = false;
      timerExpiredPauseInfo = null;
      if (msg.resumedFromPause && msg.resumeSnapshot) {
        pendingResumeCheckpoint = { ...msg.resumeSnapshot };
      }
      clearDockTask();
      runAutomationLoop();
      sendResponse({ ok: true, started: true });
      return false;
    }

    if (msg.type === "TIMER_EXPIRED_SOFT_PAUSE") {
      timerExpiredPendingPause = true;
      timerExpiredPauseInfo = {
        title: msg.title || "Automation Access Expired",
        message: msg.message || "Please Contact Developer to Renew Access.",
        reason: msg.reason || ""
      };
      if (!isFormSaveInProgress) {
        handleSafeTimerExpiryPause("", timerExpiredPauseInfo).catch(() => {});
      }
      sendResponse({ ok: true, deferredForActiveSave: isFormSaveInProgress });
      return false;
    }

    if (msg.type === "PAUSE_SIGNAL" || msg.type === "STOP_SIGNAL") {
      stopLoopLocally();
      clearDockTask();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "OPERATOR_RESPONSE") {
      if (pendingResolver && (!msg.taskId || msg.taskId === pendingTaskId)) {
        pendingResolver({
          decision: msg.decision || "approve",
          payload: msg.payload || {}
        });
      }
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  // Handshake immediately upon injection so background logs content script readiness
  // and starts the workflow automatically on newly opened CHO Screening tabs!
  sendBg({ type: "CONTENT_READY", url: window.location.href })
    .then((res) => {
      if (res && res.shouldRun) {
        runAutomationLoop();
      }
    })
    .catch(() => {});
})();
