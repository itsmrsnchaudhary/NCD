/* NAND NCD Automation — Protected Options Page Controller (v1.8.5)
 * Always starts LOCKED on page load (zero URL/hash bypass).
 * Enforces fresh offline Developer Master Password verification for both Developer Settings and Automation Settings. */

const MH_ITEMS = [
  ["hypertension", "Hypertension"],
  ["diabetes", "Diabetes"],
  ["heartDiseases", "Heart Diseases"],
  ["stroke", "Stroke"],
  ["kidneyFailure", "Kidney Failure"],
  ["nonHealingWound", "Non-Healing Wound"],
  ["copd", "COPD"],
  ["asthma", "Asthma"],
  ["oralCancer", "Oral Cancer"]
];

const CERVICAL_ITEMS = [
  ["excessiveBleedingPeriods", "Excessive Bleeding during periods?"],
  ["bleedingBetweenPeriods", "Bleeding between the periods?"],
  ["bleedingAfterMenopause", "Bleeding after menopause?"],
  ["bleedingAfterIntercourse", "Bleeding after intercourse?"],
  ["foulSmellingDischarge", "Foul smelling vaginal discharge?"],
  ["trainedVisualExam", "Trained For Visual Examination?"],
  ["excessiveDischarge", "Excessive Discharge"]
];

// Ephemeral in-memory session state (NEVER persisted to storage!)
let activeScope = "developer"; // "developer" | "automation"
let unlockedToken = null;
let unlockedScope = null;
let latestData = null;

const TRANSIENT_BG_ERROR_REGEX =
  /message port closed|could not establish connection|receiving end does not exist|back\/forward cache/i;

function sendBgOnce(msg) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          const err = new Error(chrome.runtime.lastError.message || "Runtime messaging error");
          err.isRuntimeError = true;
          return reject(err);
        }
        if (!res || !res.ok) {
          const err = new Error(res?.error || "Operation failed");
          err.isLogicalError = true;
          return reject(err);
        }
        resolve(res);
      });
    } catch (err) {
      err.isRuntimeError = true;
      reject(err);
    }
  });
}

async function sendBg(msg) {
  const retryDelays = [150, 350];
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
  throw lastErr || new Error("Operation failed");
}

function notify(message, isError = false) {
  const el = document.getElementById("status-banner");
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("error", isError);
  el.style.display = "block";
  clearTimeout(notify._t);
  notify._t = setTimeout(() => {
    el.style.display = "none";
  }, 4200);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDateTime(ts) {
  if (!ts) return "--";
  try {
    return new Date(ts).toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "--";
  }
}

function clearOptPasswordInputs() {
  ["opt-setup-pw1", "opt-setup-pw2", "opt-verify-pw", "opt-chg-current", "opt-chg-new1", "opt-chg-new2"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
}

function setLockError(msg) {
  const el = document.getElementById("opt-lock-error");
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.classList.remove("hidden");
  } else {
    el.textContent = "";
    el.classList.add("hidden");
  }
}

async function lockCurrentSession(silent = false) {
  const tok = unlockedToken;
  unlockedToken = null;
  unlockedScope = null;
  clearOptPasswordInputs();
  renderLockState();
  if (tok) {
    try {
      await sendBg({ type: "DEV_LOCK_SESSION", devToken: tok });
    } catch (_) {}
  }
  if (!silent) {
    notify("Protected settings locked.");
  }
}

function renderLockState() {
  const isUnlockedForActive = Boolean(unlockedToken && unlockedScope === activeScope);
  const auth = latestData?.authStatus || { isPasswordConfigured: false, lockedOut: false, lockoutRemainingSec: 0 };
  const isConfigured = Boolean(auth.isPasswordConfigured);

  document.querySelectorAll(".sec-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.optScope === activeScope);
  });

  document.getElementById("btn-opt-lock-now")?.classList.toggle("hidden", !isUnlockedForActive);
  document.getElementById("opt-lock-screen")?.classList.toggle("hidden", isUnlockedForActive);
  document.getElementById("opt-section-developer")?.classList.toggle("hidden", !(isUnlockedForActive && activeScope === "developer"));
  document.getElementById("opt-section-automation")?.classList.toggle("hidden", !(isUnlockedForActive && activeScope === "automation"));

  if (!isUnlockedForActive) {
    const badge = document.getElementById("opt-lock-badge");
    const title = document.getElementById("opt-lock-title");
    const desc = document.getElementById("opt-lock-desc");
    const setupForm = document.getElementById("opt-setup-form");
    const verifyForm = document.getElementById("opt-verify-form");
    const verifyBtn = document.getElementById("btn-opt-verify-pw");

    if (badge) {
      badge.textContent =
        activeScope === "developer"
          ? "Protected Section A — Developer Settings"
          : "Protected Section B — Automation Settings";
    }
    if (title) {
      title.textContent = isConfigured
        ? "Developer Master Password Required"
        : "First-Time Offline Developer Password Setup";
    }
    if (desc) {
      desc.textContent = isConfigured
        ? activeScope === "developer"
          ? "Enter the Developer Master Password to unlock Developer Settings, Day-Based Automation Timer controls, and Global Automation access."
          : "Enter the Developer Master Password to unlock Automation Settings, Patient Detection, Infinite Scrolling, Excel Mapping, and Screening configuration."
        : "Create your offline Developer Master Password (minimum 8 characters). Stored locally as a salted PBKDF2-SHA-256 hash — never in plaintext.";
    }
    if (setupForm) setupForm.classList.toggle("hidden", isConfigured);
    if (verifyForm) verifyForm.classList.toggle("hidden", !isConfigured);

    if (auth.lockedOut && isConfigured) {
      const mins = Math.ceil((auth.lockoutRemainingSec || 60) / 60);
      setLockError(`Too many incorrect attempts. Locked for ~${mins} minute(s).`);
      if (verifyBtn) verifyBtn.disabled = true;
    } else if (verifyBtn) {
      verifyBtn.disabled = false;
    }
  }
}

function renderDeveloperTimerPanel(timerStatus, settings) {
  const stEl = document.getElementById("opt-timer-status");
  const remEl = document.getElementById("opt-timer-remaining");
  const actEl = document.getElementById("opt-timer-activated");
  const expEl = document.getElementById("opt-timer-expiry");
  const toggleBtn = document.getElementById("btn-opt-toggle-timer");

  if (stEl) {
    if (!timerStatus?.enabled) {
      stEl.textContent = "Disabled (Unlimited)";
      stEl.style.color = "#FBBF24";
    } else if (timerStatus.active) {
      stEl.textContent = `Active (${timerStatus.durationDays} Day Plan)`;
      stEl.style.color = "#34D399";
    } else if (timerStatus.notActivated) {
      stEl.textContent = "Not Activated";
      stEl.style.color = "#FBBF24";
    } else {
      stEl.textContent = "Expired";
      stEl.style.color = "#F87171";
    }
  }
  if (remEl) {
    remEl.textContent = timerStatus?.enabled ? timerStatus.remainingText || "--" : "Unlimited";
  }
  if (actEl) {
    actEl.textContent = timerStatus?.activatedAt ? formatDateTime(timerStatus.activatedAt) : "--";
  }
  if (expEl) {
    expEl.textContent = timerStatus?.expiresAt ? formatDateTime(timerStatus.expiresAt) : "--";
  }
  if (toggleBtn) {
    toggleBtn.textContent = timerStatus?.enabled ? "Disable Timer Protection" : "Enable Timer Protection";
  }

  const autoEnabledEl = document.getElementById("opt-auto-enabled");
  if (autoEnabledEl) autoEnabledEl.value = settings?.automationEnabled === false ? "false" : "true";
  const debugModeEl = document.getElementById("opt-debug-mode");
  if (debugModeEl) debugModeEl.value = settings?.developerDebugMode === true ? "true" : "false";
}

function renderPatientRecords(patientRecords = {}) {
  const tbody = document.getElementById("rec-table-body");
  if (!tbody) return;
  const rows = Object.values(patientRecords || {});
  if (rows.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="8" style="text-align:center;color:#64748B;font-family:inherit;">No authorized patient records preloaded yet.</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.id)}</td>
        <td>${escapeHtml(r.height || "--")}</td>
        <td>${escapeHtml(r.weight || "--")}</td>
        <td>${escapeHtml(r.systolic || "--")}</td>
        <td>${escapeHtml(r.diastolic || "--")}</td>
        <td>${escapeHtml(r.heartRate || "--")}</td>
        <td>${escapeHtml(r.randomGlucose || "--")}</td>
        <td><button type="button" class="rec-del" data-del-rec="${escapeHtml(r.id)}">Remove</button></td>
      </tr>`
    )
    .join("");
  tbody.querySelectorAll("[data-del-rec]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!unlockedToken || unlockedScope !== "automation") return notify("Unlock Automation Settings first.", true);
      try {
        const res = await sendBg({
          type: "DELETE_PATIENT_RECORD",
          devToken: unlockedToken,
          id: btn.getAttribute("data-del-rec")
        });
        renderPatientRecords(res.patientRecords);
        notify("Removed patient record.");
      } catch (err) {
        notify(err.message, true);
      }
    });
  });
}

function renderExcelDataset(excelData, completedIds = [], invalidIds = [], discrepancies = [], previewPortalPatients = []) {
  const fnEl = document.getElementById("opt-excel-filename");
  const tbody = document.getElementById("opt-excel-preview-body");
  const discWrap = document.getElementById("opt-disc-wrap");
  const discBody = document.getElementById("opt-disc-body");
  const mapWrap = document.getElementById("opt-mapping-wrap");
  const mapBody = document.getElementById("opt-mapping-body");

  const hasExcel = Boolean(excelData && Array.isArray(excelData.rows) && excelData.rows.length > 0);
  if (fnEl) {
    fnEl.textContent = hasExcel ? `${excelData.fileName} (${excelData.sheetName || "Sheet1"})` : "No file loaded";
  }
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setText("opt-ex-total", hasExcel ? excelData.totalRows : 0);
  setText("opt-ex-valid", hasExcel ? excelData.validCount : 0);
  setText("opt-ex-invalid", hasExcel ? excelData.invalidCount : 0);
  setText("opt-ex-completed", completedIds.length);
  setText("opt-ex-runtime-invalid", invalidIds.length);
  setText("opt-ex-disc", discrepancies.length);

  if (tbody) {
    if (!hasExcel) {
      tbody.innerHTML =
        '<tr><td colspan="9" style="text-align:center;color:#64748B;font-family:inherit;">No Excel file uploaded yet.</td></tr>';
    } else {
      tbody.innerHTML = excelData.rows
        .slice(0, 500)
        .map((r) => {
          const statusCell = r.valid
            ? '<span class="badge-ok">Valid</span>'
            : `<span class="badge-err">Invalid</span><div class="err-sub">${escapeHtml(
                (r.fieldErrors || []).map((e) => e.reason).join(" | ")
              )}</div>`;
          return `
            <tr>
              <td>${r.rowNumber}</td>
              <td>${escapeHtml(r.patientLabel || `Patient ${r.seqIndex}`)}</td>
              <td>${escapeHtml(r.raw?.height || "--")}</td>
              <td>${escapeHtml(r.raw?.weight || "--")}</td>
              <td>${escapeHtml(r.raw?.systolic || "--")}</td>
              <td>${escapeHtml(r.raw?.diastolic || "--")}</td>
              <td>${escapeHtml(r.raw?.heartRate || "--")}</td>
              <td>${escapeHtml(r.raw?.randomGlucose || "--")}</td>
              <td>${statusCell}</td>
            </tr>`;
        })
        .join("");
    }
  }

  if (mapWrap && mapBody) {
    const showMap = hasExcel && Array.isArray(previewPortalPatients) && previewPortalPatients.length > 0;
    mapWrap.style.display = showMap ? "block" : "none";
    if (showMap) {
      const rows = [];
      let seqSlot = 0;
      for (let i = 0; i < Math.min(previewPortalPatients.length, 200); i++) {
        const pt = previewPortalPatients[i];
        const portalOrder = pt?.portalOrder || i + 1;
        if (pt && pt.examineEnabled) {
          const ex = excelData.rows[seqSlot] || null;
          seqSlot += 1;
          rows.push(`
            <tr>
              <td>Row #${portalOrder}</td>
              <td>${escapeHtml(ex?.patientLabel || `Patient ${seqSlot} (no Excel row)`)}</td>
              <td>${ex ? `Row #${escapeHtml(ex.rowNumber)}` : "--"}</td>
              <td style="font-family:inherit;">${escapeHtml(pt.patientName || pt.ekavachId || pt.patientId || "--")}</td>
              <td><span class="badge-ok">Active Examine → Mapped</span></td>
            </tr>`);
        } else {
          rows.push(`
            <tr>
              <td>Row #${portalOrder}</td>
              <td style="color:#FBBF24;">— (Excel row preserved)</td>
              <td>--</td>
              <td style="font-family:inherit;">${pt ? escapeHtml(pt.patientName || pt.ekavachId || pt.patientId || "--") : "--"}</td>
              <td><span style="color:#FBBF24;font-weight:700;">${escapeHtml(pt?.statusLabel || "Disabled — Auto-Skip Portal Row")}</span></td>
            </tr>`);
        }
      }
      mapBody.innerHTML = rows.join("");
    }
  }

  if (discWrap && discBody) {
    discWrap.style.display = discrepancies.length > 0 ? "block" : "none";
    discBody.innerHTML = discrepancies
      .map(
        (d) => `
        <tr>
          <td>${escapeHtml(d.patientLabel || d.ekavachId || d.patientId)}</td>
          <td>Row #${escapeHtml(d.rowNumber || "?")}</td>
          <td style="font-family:inherit;">${escapeHtml(d.section)} · ${escapeHtml(d.field)}</td>
          <td style="color:#34D399;">${escapeHtml(d.portalValue)}</td>
          <td style="color:#FBBF24;">${escapeHtml(d.excelValue)}</td>
        </tr>`
      )
      .join("");
  }
}

function populateAutomationSettings(data) {
  const {
    settings,
    state = {},
    patientRecords,
    excelData = null,
    completedIds = [],
    invalidIds = [],
    discrepancies = []
  } = data;

  const pd = settings.patientDetection || {};
  const is = settings.infiniteScroll || {};
  const em = settings.excelMapping || {};

  document.getElementById("opt-auto-examine").value = pd.autoExamineDetection === false ? "false" : "true";
  document.getElementById("opt-skip-disabled").value = pd.autoSkipDisabledExamine === false ? "false" : "true";
  document.getElementById("opt-examine-recheck").value = pd.examineRecheckMs || 1200;

  document.getElementById("opt-scroll-enabled").value = is.enabled === false ? "false" : "true";
  document.getElementById("opt-load-more-btn").value = is.loadMoreButtonEnabled === false ? "false" : "true";
  document.getElementById("opt-scroll-attempts").value = is.maxScrollAttempts || 3;
  document.getElementById("opt-scroll-max-loads").value = is.maxScrollLoadsPerPatient || 40;

  document.getElementById("opt-seq-mapping").value = em.sequentialMappingEnabled === false ? "false" : "true";
  document.getElementById("opt-preserve-portal").value = em.preserveExistingPortalValues === false ? "false" : "true";

  renderExcelDataset(excelData, completedIds, invalidIds, discrepancies, state.previewPortalPatients || []);

  document.getElementById("opt-auto-save").value = settings.autoSaveContinue === false ? "false" : "true";
  document.getElementById("opt-auto-confirm").value = settings.autoConfirmPortalDialogs === false ? "false" : "true";
  const patternsEl = document.getElementById("opt-approved-confirmations");
  if (patternsEl) {
    patternsEl.value = (Array.isArray(settings.approvedConfirmationPatterns) ? settings.approvedConfirmationPatterns : []).join("\n");
  }
  document.getElementById("opt-infra").value = settings.healthInfrastructure || "PETHIYA";
  document.getElementById("opt-dyspnoea").value = settings.dyspnoeaSeverity || "";
  document.getElementById("opt-oral").value = settings.oralMouthIssue || "No";
  document.getElementById("opt-cough").value = settings.copdCough || "No";

  document.getElementById("opt-sel-rows").value = settings.selectors?.membersTableRow || "";
  document.getElementById("opt-step-delay").value = settings.timings?.stepDelayMs || 500;
  document.getElementById("opt-el-timeout").value = settings.timings?.elementTimeoutMs || 15000;
  document.getElementById("opt-save-timeout").value = settings.timings?.saveTimeoutMs || 20000;

  const list = document.getElementById("opt-mh-list");
  list.innerHTML = MH_ITEMS.map(
    ([key, label]) => `
    <div class="mh-item">
      <span>${escapeHtml(label)}</span>
      <select data-opt-mh="${key}">
        <option value="No" ${(settings.medicalHistory?.[key] || "No") === "No" ? "selected" : ""}>No</option>
        <option value="Yes" ${settings.medicalHistory?.[key] === "Yes" ? "selected" : ""}>Yes</option>
      </select>
    </div>`
  ).join("");

  const cervicalDefaults = settings.cervicalQuestions || {};
  const cervicalList = document.getElementById("opt-cervical-list");
  cervicalList.innerHTML = CERVICAL_ITEMS.map(
    ([key, label]) => `
    <div class="mh-item">
      <span>${escapeHtml(label)}</span>
      <select data-opt-cervical="${key}">
        <option value="No" ${(cervicalDefaults[key] || "No") === "No" ? "selected" : ""}>No</option>
        <option value="Yes" ${cervicalDefaults[key] === "Yes" ? "selected" : ""}>Yes</option>
      </select>
    </div>`
  ).join("");

  renderPatientRecords(patientRecords || {});
}

async function loadOptionsData() {
  latestData = await sendBg({ type: "GET_ALL_DATA" });
  renderLockState();
  if (unlockedToken && unlockedScope === "developer") {
    renderDeveloperTimerPanel(latestData.timerStatus, latestData.settings);
  }
  if (unlockedToken && unlockedScope === "automation") {
    populateAutomationSettings(latestData);
  }
}

/* Section Switcher (Requires fresh password verification on switching protected sections) */
document.querySelectorAll(".sec-tab").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const nextScope = btn.dataset.optScope || "developer";
    if (nextScope === activeScope) return;
    activeScope = nextScope;
    setLockError("");
    if (unlockedToken && unlockedScope !== nextScope) {
      await lockCurrentSession(true);
    }
    renderLockState();
  });
});

document.getElementById("btn-opt-lock-now")?.addEventListener("click", () => lockCurrentSession(false));

/* First-time Setup & Verification Handlers */
async function submitOptSetup() {
  const pw1 = document.getElementById("opt-setup-pw1")?.value || "";
  const pw2 = document.getElementById("opt-setup-pw2")?.value || "";
  setLockError("");
  if (pw1.length < 8) return setLockError("Developer Master Password must be at least 8 characters.");
  if (pw1 !== pw2) return setLockError("Passwords do not match.");
  try {
    const res = await sendBg({
      type: "DEV_SETUP_PASSWORD",
      password: pw1,
      confirmPassword: pw2,
      scope: activeScope
    });
    unlockedToken = res.devToken;
    unlockedScope = activeScope;
    clearOptPasswordInputs();
    notify("Offline Developer Master Password created and unlocked.");
    await loadOptionsData();
  } catch (err) {
    setLockError(err.message || "Failed to configure Developer Master Password.");
  }
}

async function submitOptVerify() {
  const pw = document.getElementById("opt-verify-pw")?.value || "";
  setLockError("");
  if (!pw) return setLockError("Enter the Developer Master Password.");
  try {
    const res = await sendBg({
      type: "DEV_VERIFY_PASSWORD",
      password: pw,
      scope: activeScope
    });
    unlockedToken = res.devToken;
    unlockedScope = activeScope;
    clearOptPasswordInputs();
    notify(activeScope === "developer" ? "Section A — Developer Settings unlocked." : "Section B — Automation Settings unlocked.");
    await loadOptionsData();
  } catch (err) {
    setLockError(err.message || "Incorrect Developer Master Password.");
    await loadOptionsData();
  }
}

document.getElementById("btn-opt-setup-pw")?.addEventListener("click", submitOptSetup);
document.getElementById("btn-opt-verify-pw")?.addEventListener("click", submitOptVerify);
document.getElementById("opt-verify-pw")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitOptVerify();
});

/* Section A — Developer Settings Controls */
document.getElementById("opt-timer-preset")?.addEventListener("change", (e) => {
  document.getElementById("opt-custom-days-wrap")?.classList.toggle("hidden", e.target.value !== "custom");
});

document.getElementById("btn-opt-activate-timer")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  const preset = document.getElementById("opt-timer-preset")?.value || "30";
  const rawDays = preset === "custom" ? document.getElementById("opt-timer-custom-days")?.value : preset;
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return notify("Enter a valid positive whole number of days (1 to 3650).", true);
  }
  try {
    await sendBg({ type: "DEV_ACTIVATE_TIMER", devToken: unlockedToken, days });
    notify(`Activated day-based automation timer for ${days} day${days === 1 ? "" : "s"}.`);
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-extend-timer")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  const addDays = Number(document.getElementById("opt-timer-extend-days")?.value);
  if (!Number.isInteger(addDays) || addDays < 1 || addDays > 3650) {
    return notify("Enter a valid whole number of days to extend (1 to 3650).", true);
  }
  try {
    await sendBg({ type: "DEV_EXTEND_TIMER", devToken: unlockedToken, addDays });
    notify(`Extended automation timer by +${addDays} day${addDays === 1 ? "" : "s"}.`);
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-toggle-timer")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  const currentlyEnabled = latestData?.timerStatus?.enabled !== false;
  try {
    await sendBg({ type: "DEV_SET_TIMER_ENABLED", devToken: unlockedToken, enabled: !currentlyEnabled });
    notify(!currentlyEnabled ? "Day-based timer protection enabled." : "Day-based timer protection disabled.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-reset-timer")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  try {
    await sendBg({ type: "DEV_RESET_TIMER", devToken: unlockedToken });
    notify("Timer reset to Not Activated.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-apply-enabled")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  try {
    const enabled = document.getElementById("opt-auto-enabled")?.value !== "false";
    await sendBg({ type: "DEV_SET_AUTOMATION_ENABLED", devToken: unlockedToken, enabled });
    notify(enabled ? "Automation globally enabled." : "Automation globally disabled.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-save-debug")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  try {
    const debugMode = document.getElementById("opt-debug-mode")?.value === "true";
    await sendBg({ type: "UPDATE_SETTINGS", devToken: unlockedToken, settings: { developerDebugMode: debugMode } });
    notify(debugMode ? "Developer Debug Mode enabled." : "Developer Debug Mode disabled.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-change-pw")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "developer") return notify("Unlock Developer Settings first.", true);
  const currentPassword = document.getElementById("opt-chg-current")?.value || "";
  const newPassword = document.getElementById("opt-chg-new1")?.value || "";
  const confirmPassword = document.getElementById("opt-chg-new2")?.value || "";
  if (!currentPassword || newPassword.length < 8 || newPassword !== confirmPassword) {
    return notify("Verify current password and ensure new password is ≥ 8 chars and matches confirmation.", true);
  }
  try {
    const res = await sendBg({
      type: "DEV_CHANGE_PASSWORD",
      devToken: unlockedToken,
      currentPassword,
      newPassword,
      confirmPassword
    });
    unlockedToken = res.devToken;
    clearOptPasswordInputs();
    notify("Developer Master Password updated securely.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-export-errors")?.addEventListener("click", async () => {
  try {
    const { errors } = await sendBg({ type: "GET_ALL_DATA" });
    const blob = new Blob([JSON.stringify(errors, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nand-ncd-automation-errors-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    notify(err.message || "Failed to export error logs.", true);
  }
});

/* Section B — Automation Settings Controls */
document.getElementById("btn-opt-save")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "automation") return notify("Unlock Automation Settings first.", true);
  try {
    const medicalHistory = {};
    document.querySelectorAll("[data-opt-mh]").forEach((sel) => {
      medicalHistory[sel.getAttribute("data-opt-mh")] = sel.value;
    });

    const cervicalQuestions = {};
    document.querySelectorAll("[data-opt-cervical]").forEach((sel) => {
      cervicalQuestions[sel.getAttribute("data-opt-cervical")] = sel.value;
    });

    const patternsRaw = document.getElementById("opt-approved-confirmations")?.value || "";
    const approvedConfirmationPatterns = patternsRaw
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter((line) => line.length >= 4);

    await sendBg({
      type: "UPDATE_SETTINGS",
      devToken: unlockedToken,
      settings: {
        patientDetection: {
          autoExamineDetection: document.getElementById("opt-auto-examine")?.value !== "false",
          autoSkipDisabledExamine: document.getElementById("opt-skip-disabled")?.value !== "false",
          examineRecheckMs: Math.max(300, Math.min(5000, parseInt(document.getElementById("opt-examine-recheck")?.value, 10) || 1200))
        },
        infiniteScroll: {
          enabled: document.getElementById("opt-scroll-enabled")?.value !== "false",
          loadMoreButtonEnabled: document.getElementById("opt-load-more-btn")?.value !== "false",
          maxScrollAttempts: Math.max(1, Math.min(10, parseInt(document.getElementById("opt-scroll-attempts")?.value, 10) || 3)),
          maxScrollLoadsPerPatient: Math.max(1, Math.min(100, parseInt(document.getElementById("opt-scroll-max-loads")?.value, 10) || 40))
        },
        excelMapping: {
          sequentialMappingEnabled: document.getElementById("opt-seq-mapping")?.value !== "false",
          preserveExistingPortalValues: document.getElementById("opt-preserve-portal")?.value !== "false"
        },
        autoSaveContinue: document.getElementById("opt-auto-save")?.value !== "false",
        autoConfirmPortalDialogs: document.getElementById("opt-auto-confirm")?.value !== "false",
        approvedConfirmationPatterns: approvedConfirmationPatterns.length > 0 ? approvedConfirmationPatterns : undefined,
        healthInfrastructure: document.getElementById("opt-infra").value.trim() || "PETHIYA",
        dyspnoeaSeverity: document.getElementById("opt-dyspnoea").value.trim(),
        oralMouthIssue: document.getElementById("opt-oral").value,
        copdCough: document.getElementById("opt-cough").value,
        medicalHistory,
        cervicalQuestions,
        timings: {
          stepDelayMs: Math.max(150, parseInt(document.getElementById("opt-step-delay").value, 10) || 500),
          elementTimeoutMs: Math.max(3000, parseInt(document.getElementById("opt-el-timeout").value, 10) || 15000),
          saveTimeoutMs: Math.max(3000, parseInt(document.getElementById("opt-save-timeout").value, 10) || 20000)
        },
        selectors: {
          membersTableRow: document.getElementById("opt-sel-rows").value.trim() || "table tbody tr, .table tbody tr, [role='row']"
        }
      }
    });
    notify("All protected Automation Settings saved.");
    await loadOptionsData();
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-rec-add")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "automation") return notify("Unlock Automation Settings first.", true);
  try {
    const id = document.getElementById("rec-id").value.trim();
    if (!id) throw new Error("Enter a Patient ID or Ekavach ID.");
    const res = await sendBg({
      type: "UPSERT_PATIENT_RECORD",
      devToken: unlockedToken,
      record: {
        id,
        height: document.getElementById("rec-h").value.trim(),
        weight: document.getElementById("rec-w").value.trim(),
        systolic: document.getElementById("rec-sys").value.trim(),
        diastolic: document.getElementById("rec-dia").value.trim(),
        heartRate: document.getElementById("rec-hr").value.trim(),
        randomGlucose: document.getElementById("rec-rbs").value.trim()
      }
    });
    ["rec-id", "rec-h", "rec-w", "rec-sys", "rec-dia", "rec-hr", "rec-rbs"].forEach((fid) => {
      document.getElementById(fid).value = "";
    });
    renderPatientRecords(res.patientRecords);
    notify(`Saved authorized record for ${id.toUpperCase()}.`);
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-rec-clear")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "automation") return notify("Unlock Automation Settings first.", true);
  try {
    const res = await sendBg({ type: "CLEAR_PATIENT_RECORDS", devToken: unlockedToken });
    renderPatientRecords(res.patientRecords);
    notify("Cleared all authorized patient records.");
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-reset")?.addEventListener("click", async () => {
  if (!unlockedToken || unlockedScope !== "automation") return notify("Unlock Automation Settings first.", true);
  try {
    await sendBg({ type: "RESET_SETTINGS", devToken: unlockedToken });
    await loadOptionsData();
    notify("Restored default automation settings.");
  } catch (err) {
    notify(err.message || "Failed to reset settings.", true);
  }
});

const optExcelInput = document.getElementById("opt-excel-file");
document.getElementById("btn-opt-upload-excel")?.addEventListener("click", () => {
  if (optExcelInput) {
    optExcelInput.value = "";
    optExcelInput.click();
  }
});

optExcelInput?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    if (!window.NandExcelParser) throw new Error("Local Excel parser failed to load.");
    const buffer = await file.arrayBuffer();
    const dataset = window.NandExcelParser.parseWorkbookBuffer(buffer, file.name);
    await sendBg({ type: "SAVE_EXCEL_DATASET", dataset });
    await loadOptionsData();
    notify(`Loaded ${dataset.totalRows} patient row(s) from "${dataset.fileName}".`);
  } catch (err) {
    notify(err.message || "Failed to parse Excel file.", true);
  }
});

document.getElementById("btn-opt-clear-excel")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_EXCEL_DATASET" });
    await loadOptionsData();
    notify("Cleared uploaded Excel dataset.");
  } catch (err) {
    notify(err.message, true);
  }
});

document.getElementById("btn-opt-scan-portal")?.addEventListener("click", async () => {
  try {
    const res = await sendBg({ type: "SCAN_MEMBERS_PREVIEW" });
    await loadOptionsData();
    notify(`Scanned ${res.patients?.length || 0} portal patient row(s).`);
  } catch (err) {
    notify(err.message || "Open the eKavach NCD Members page in Chrome first.", true);
  }
});

document.getElementById("btn-opt-template")?.addEventListener("click", () => {
  try {
    const bytes = window.NandExcelParser.generateTemplateWorkbookBytes();
    const blob = new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nand-ncd-automation-template.xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    notify("Downloaded Excel template (.xlsx).");
  } catch (err) {
    notify(err.message || "Failed to generate Excel template.", true);
  }
});

// Always revoke session token when options tab closes
window.addEventListener("unload", () => {
  if (unlockedToken) {
    try {
      chrome.runtime.sendMessage({ type: "DEV_LOCK_SESSION", devToken: unlockedToken });
    } catch (_) {}
    unlockedToken = null;
    unlockedScope = null;
  }
});

const optManifestVer = chrome?.runtime?.getManifest?.()?.version;
const optVerEl = document.getElementById("opt-ext-version");
if (optManifestVer && optVerEl) {
  optVerEl.textContent = `v${optManifestVer}`;
}

loadOptionsData().catch((err) => {
  notify(err.message || "Failed to initialize protected settings.", true);
});
