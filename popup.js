/* NAND NCD Automation — Popup Controller (v1.8.5)
 * Automatic Content-Script Attachment, Live Connection Status & Compact Activation Details */

const MEMBERS_URL = "https://ekavach.nhm.up.gov.in/imtecho-ui/techo/ncd/members";

const MH_LABELS = [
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

const CERVICAL_LABELS = [
  ["excessiveBleedingPeriods", "Excessive Bleeding during periods?"],
  ["bleedingBetweenPeriods", "Bleeding between the periods?"],
  ["bleedingAfterMenopause", "Bleeding after menopause?"],
  ["bleedingAfterIntercourse", "Bleeding after intercourse?"],
  ["foulSmellingDischarge", "Foul smelling vaginal discharge?"],
  ["trainedVisualExam", "Trained For Visual Examination?"],
  ["excessiveDischarge", "Excessive Discharge"]
];

let currentData = null;
let currentPreviewFilter = "all";
let currentPreviewMode = "excel";
let activePanelName = "dashboard"; // "dashboard" | "protected" | "records"
let activeProtectedSubView = "developer"; // "developer" | "automation"
let isConnectingAction = false;
let localConnectingText = "";
let refreshDebounceTimer = null;
let refreshInFlight = false;
let refreshQueued = false;

// Ephemeral in-memory Developer session token (NEVER persisted to storage!)
let activeDevToken = null;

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
          const err = new Error(res?.error || "Request failed");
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
  throw lastErr || new Error("Request failed");
}

function scheduleRefresh() {
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
  refreshDebounceTimer = setTimeout(async () => {
    refreshDebounceTimer = null;
    refreshInFlight = true;
    try {
      await refresh();
    } catch (_) {
    } finally {
      refreshInFlight = false;
      if (refreshQueued) {
        refreshQueued = false;
        scheduleRefresh();
      }
    }
  }, 150);
}

function showToast(text, isError = false) {
  const el = document.getElementById("banner-toast");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("error", isError);
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 4200);
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function formatShortDate(ts) {
  if (!ts) return "--";
  try {
    return new Date(ts).toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric"
    });
  } catch {
    return "--";
  }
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

function formatStatusLabel(status, accessStatus, activeConnMsg = "") {
  if (accessStatus && accessStatus.allowed === false) {
    return accessStatus.reason === "AUTOMATION_DISABLED" ? "Disabled" : "Expired";
  }
  if (
    activeConnMsg &&
    status !== "running" &&
    status !== "awaiting_operator" &&
    /connecting|waiting|detecting|attaching|verifying|patient list|starting/i.test(activeConnMsg)
  ) {
    return "Connecting";
  }
  const map = {
    idle: "Ready",
    running: "Running",
    paused: "Paused",
    awaiting_operator: "Running",
    completed: "Completed",
    error: "Paused"
  };
  return map[status] || "Ready";
}

function getStatusPillClass(status, accessStatus, activeConnMsg = "") {
  if (accessStatus && accessStatus.allowed === false) return "status-expired";
  if (
    activeConnMsg &&
    status !== "running" &&
    status !== "awaiting_operator" &&
    /connecting|waiting|detecting|attaching|verifying|patient list|starting/i.test(activeConnMsg)
  ) {
    return "status-running";
  }
  if (status === "running" || status === "awaiting_operator") return "status-running";
  if (status === "paused" || status === "error") return "status-paused";
  if (status === "completed") return "status-completed";
  return "status-ready";
}

function sanitizeUserErrorMessage(rawMessage) {
  const cleaned = String(rawMessage || "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\s*\(Tab\s*#?\d+\)/gi, "")
    .trim();
  return cleaned || "Automation paused. Please check the eKavach page and try again.";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function csvCell(val) {
  const s = String(val ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function clearPasswordInputs() {
  [
    "protected-setup-pw1",
    "protected-setup-pw2",
    "protected-verify-pw",
    "dev-chg-current",
    "dev-chg-new1",
    "dev-chg-new2"
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
}

function setProtectedGateError(message) {
  const errEl = document.getElementById("protected-gate-error");
  if (!errEl) return;
  if (message) {
    errEl.textContent = message;
    errEl.classList.remove("hidden");
  } else {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
}

async function lockActiveProtectedSession(silent = false) {
  const tokenToRevoke = activeDevToken;
  activeDevToken = null;
  clearPasswordInputs();
  renderProtectedPanelState();
  if (tokenToRevoke) {
    try {
      await sendBg({ type: "DEV_LOCK_SESSION", devToken: tokenToRevoke });
    } catch (_) {}
  }
  if (!silent) {
    showToast("Protected settings locked.");
  }
}

function setProtectedSubView(viewName) {
  activeProtectedSubView = viewName === "automation" ? "automation" : "developer";
  document.querySelectorAll(".protected-view-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.protectedView === activeProtectedSubView);
  });
  document.getElementById("dev-unlocked-content")?.classList.toggle("hidden", activeProtectedSubView !== "developer");
  document.getElementById("auto-unlocked-content")?.classList.toggle("hidden", activeProtectedSubView !== "automation");
}

function renderProtectedPanelState() {
  const auth = currentData?.authStatus || { isPasswordConfigured: true, lockedOut: false, lockoutRemainingSec: 0 };
  const isConfigured = Boolean(auth.isPasswordConfigured);
  const isUnlocked = Boolean(activeDevToken);

  const gateEl = document.getElementById("protected-lock-gate");
  const unlockedShell = document.getElementById("protected-unlocked-shell");
  const setupForm = document.getElementById("protected-setup-form");
  const verifyForm = document.getElementById("protected-verify-form");
  const titleEl = document.getElementById("protected-gate-title");
  const descEl = document.getElementById("protected-gate-desc");
  const verifyBtn = document.getElementById("btn-protected-verify-submit");

  if (gateEl) gateEl.classList.toggle("hidden", isUnlocked);
  if (unlockedShell) unlockedShell.classList.toggle("hidden", !isUnlocked);

  if (!isUnlocked) {
    if (setupForm) setupForm.classList.toggle("hidden", isConfigured);
    if (verifyForm) verifyForm.classList.toggle("hidden", !isConfigured);
    if (titleEl) {
      titleEl.textContent = isConfigured
        ? "Developer Master Password Required"
        : "First-Time Offline Developer Password Setup";
    }
    if (descEl) {
      descEl.textContent = isConfigured
        ? "Enter the Developer Master Password to open Developer Settings or Automation Settings."
        : "Create your offline Developer Master Password (minimum 8 characters).";
    }
    const isLockedOut = Boolean(auth.lockedOut || auth.isLockedOut);
    if (isLockedOut && isConfigured) {
      const mins = Math.ceil((auth.lockoutRemainingSec || Math.ceil((auth.lockoutRemainingMs || 60000) / 1000)) / 60);
      setProtectedGateError(`Too many incorrect attempts. Locked for ~${mins} minute(s).`);
      if (verifyBtn) verifyBtn.disabled = true;
    } else if (verifyBtn) {
      verifyBtn.disabled = false;
    }
  } else {
    setProtectedSubView(activeProtectedSubView);
  }
}

function switchPanel(panelName) {
  const prevPanel = activePanelName;
  activePanelName = panelName;

  // Leaving Protected Settings locks the session so re-clicking the lock icon ALWAYS requires password verification
  if (prevPanel === "protected" && panelName !== "protected" && activeDevToken) {
    lockActiveProtectedSession(true);
  }

  document.querySelectorAll(".tab").forEach((t) => {
    const isActive = t.dataset.tab === panelName;
    t.classList.toggle("active", isActive);
    t.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  document.getElementById("btn-open-protected")?.classList.toggle("lock-active", panelName === "protected");

  document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
  document.getElementById(`panel-${panelName}`)?.classList.add("active");

  if (panelName === "protected") {
    setProtectedGateError("");
    renderProtectedPanelState();
    setTimeout(() => {
      if (!activeDevToken) {
        document.getElementById("protected-verify-pw")?.focus();
      }
    }, 30);
  }
}

function renderExcelPreviewTable() {
  const ds = currentData?.excelData;
  const tbody = document.getElementById("preview-table-body");
  const metaEl = document.getElementById("preview-meta");
  if (!tbody || !metaEl) return;

  if (!ds || !Array.isArray(ds.rows) || ds.rows.length === 0) {
    metaEl.textContent = "No Excel file uploaded";
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No Excel rows loaded.</td></tr>';
    return;
  }

  metaEl.textContent = `${ds.fileName} · ${ds.totalRows} patient rows (${ds.validCount} valid, ${ds.invalidCount} invalid)`;

  const filtered = ds.rows.filter((r) => {
    if (currentPreviewFilter === "valid") return r.valid;
    if (currentPreviewFilter === "invalid") return !r.valid;
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No rows match this filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .slice(0, 300)
    .map((r) => {
      const hw = `${r.raw?.height || "--"}/${r.raw?.weight || "--"}`;
      const bphr = `${r.raw?.systolic || "--"}/${r.raw?.diastolic || "--"} (${r.raw?.heartRate || "--"})`;
      const rbs = r.raw?.randomGlucose || "--";
      const statusHtml = r.valid
        ? '<span class="lvl-success">Valid</span>'
        : `<span class="lvl-error">Invalid</span><div class="preview-err-detail">${escapeHtml(
            (r.fieldErrors || []).map((e) => e.reason).join(" | ")
          )}</div>`;
      return `
        <tr>
          <td class="mono">${r.rowNumber}</td>
          <td class="mono">${escapeHtml(r.patientLabel || `Patient ${r.seqIndex}`)}</td>
          <td class="mono">${escapeHtml(hw)}</td>
          <td class="mono">${escapeHtml(bphr)}</td>
          <td class="mono">${escapeHtml(rbs)}</td>
          <td>${statusHtml}</td>
        </tr>`;
    })
    .join("");
}

function renderSequentialMappingPreview() {
  const ds = currentData?.excelData;
  const portalRows = currentData?.state?.previewPortalPatients || [];
  const scannedAt = currentData?.state?.previewScannedAt;
  const tbody = document.getElementById("mapping-table-body");
  const infoEl = document.getElementById("mapping-scan-info");
  if (!tbody) return;

  const validRows = Array.isArray(ds?.rows) ? ds.rows.filter((r) => r && r.valid !== false) : [];
  const selectedCount = Math.max(
    0,
    validRows.length || Number(ds?.validCount) || Number(currentData?.state?.targetCount) || 0
  );

  if (infoEl) {
    const activeCnt = portalRows.filter((p) => p && p.examineEnabled).length;
    const disabledCnt = Math.max(0, portalRows.length - activeCnt);
    infoEl.textContent = scannedAt
      ? `Scanned ${portalRows.length} portal row(s) (${activeCnt} active Examine, ${disabledCnt} disabled auto-skip) at ${formatTime(scannedAt)}`
      : `Showing ${selectedCount} sequential slot(s) — click Refresh to scan open eKavach Members page`;
  }

  const rowsHtml = [];
  if (portalRows.length > 0) {
    let seqSlot = 1;
    for (let idx = 0; idx < portalRows.length; idx++) {
      const portal = portalRows[idx];
      const portalOrder = portal.portalOrder || idx + 1;
      const portalText = `#${portalOrder} ${portal.patientName || portal.ekavachId || portal.patientId || "--"}`;

      if (portal.examineEnabled) {
        const assignedSeq = seqSlot;
        const ex = validRows[assignedSeq - 1] || ds?.bySeq?.[String(assignedSeq)] || ds?.rows?.[assignedSeq - 1] || null;
        seqSlot += 1;
        const withinTarget = assignedSeq <= selectedCount;
        const exText = withinTarget
          ? ex
            ? `${ex.patientLabel} (Row #${ex.rowNumber})${ex.valid ? "" : " · INVALID"}`
            : `Missing Excel Row #${assignedSeq + 1}`
          : `Beyond uploaded batch (${selectedCount})`;
        const exClass = !withinTarget ? "lvl-info" : !ex || !ex.valid ? "lvl-error" : "lvl-success";
        const statusBadge = withinTarget
          ? '<span class="lvl-success">Active Examine → Mapped</span>'
          : '<span class="lvl-info">Active Examine (After Batch)</span>';

        rowsHtml.push(`
          <tr>
            <td class="mono">Row #${portalOrder}</td>
            <td class="${exClass}">${escapeHtml(exText)}</td>
            <td>${escapeHtml(portalText)}</td>
            <td>${statusBadge}</td>
          </tr>
        `);
      } else {
        const skipReason = portal.statusLabel || "Disabled Examine — Auto-Skip Portal Row";
        rowsHtml.push(`
          <tr>
            <td class="mono">Row #${portalOrder}</td>
            <td class="lvl-warn">— (Excel row preserved)</td>
            <td>${escapeHtml(portalText)}</td>
            <td><span class="lvl-warn">${escapeHtml(skipReason)}</span></td>
          </tr>
        `);
      }
    }
  } else {
    for (let i = 1; i <= selectedCount; i++) {
      const ex = ds?.bySeq?.[String(i)] || ds?.rows?.[i - 1] || null;
      const exText = ex
        ? `${ex.patientLabel} (Row #${ex.rowNumber})${ex.valid ? "" : " · INVALID"}`
        : `Missing Excel Row #${i + 1}`;
      const exClass = !ex || !ex.valid ? "lvl-error" : "lvl-success";

      rowsHtml.push(`
        <tr>
          <td class="mono">#${i}</td>
          <td class="${exClass}">${escapeHtml(exText)}</td>
          <td>Not scanned yet</td>
          <td><span class="lvl-info">Pending Scan</span></td>
        </tr>
      `);
    }
  }

  tbody.innerHTML =
    rowsHtml.join("") || '<tr><td colspan="4" class="empty-state">Upload an Excel file to preview mapping.</td></tr>';
}

function switchPreviewMode(mode) {
  currentPreviewMode = mode;
  document.querySelectorAll(".preview-mode-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.previewMode === mode);
  });
  document.getElementById("preview-excel-controls")?.classList.toggle("hidden", mode !== "excel");
  document.getElementById("preview-excel-wrap")?.classList.toggle("hidden", mode !== "excel");
  document.getElementById("preview-mapping-controls")?.classList.toggle("hidden", mode !== "mapping");
  document.getElementById("preview-mapping-wrap")?.classList.toggle("hidden", mode !== "mapping");
  if (mode === "excel") {
    renderExcelPreviewTable();
  } else {
    renderSequentialMappingPreview();
  }
}

function renderTimerAndAccessUi(timerStatus, accessStatus, settings) {
  // Compact Activation Details Strip in Top Navigation Bar
  const stripEl = document.getElementById("compact-activation-bar");
  const dotEl = document.getElementById("compact-act-dot");
  const statusEl = document.getElementById("compact-act-status");
  const daysEl = document.getElementById("compact-act-days");
  const expiryEl = document.getElementById("compact-act-expiry");

  const expiredBanner = document.getElementById("expired-access-banner");
  const expiredTitle = document.getElementById("expired-banner-title");
  const expiredMsg = document.getElementById("expired-banner-msg");

  const isBlocked = Boolean(accessStatus && accessStatus.allowed === false);

  if (stripEl) {
    stripEl.classList.toggle("is-expired", isBlocked);
  }

  if (dotEl && statusEl && daysEl && expiryEl) {
    if (accessStatus?.reason === "AUTOMATION_DISABLED") {
      dotEl.className = "act-dot dot-expired";
      statusEl.textContent = "Disabled";
      statusEl.className = "act-status text-rose";
      daysEl.textContent = "Locked";
      daysEl.className = "act-days text-rose";
      expiryEl.textContent = "Expires: --";
    } else if (!timerStatus?.enabled) {
      dotEl.className = "act-dot dot-active";
      statusEl.textContent = "Active";
      statusEl.className = "act-status text-emerald";
      daysEl.textContent = "Unlimited";
      daysEl.className = "act-days";
      expiryEl.textContent = "Expires: --";
    } else if (timerStatus.active) {
      const d = Number(timerStatus.remainingDaysCeil) || 0;
      dotEl.className = "act-dot dot-active";
      statusEl.textContent = "Active";
      statusEl.className = "act-status text-emerald";
      daysEl.textContent = `${d} Day${d === 1 ? "" : "s"} Left`;
      daysEl.className = "act-days";
      expiryEl.textContent = `Expires: ${formatShortDate(timerStatus.expiresAt)}`;
    } else if (timerStatus.notActivated) {
      dotEl.className = "act-dot dot-expired";
      statusEl.textContent = "Expired";
      statusEl.className = "act-status text-rose";
      daysEl.textContent = "0 Days Left";
      daysEl.className = "act-days text-rose";
      expiryEl.textContent = "Expires: --";
    } else {
      dotEl.className = "act-dot dot-expired";
      statusEl.textContent = "Expired";
      statusEl.className = "act-status text-rose";
      daysEl.textContent = "0 Days Left";
      daysEl.className = "act-days text-rose";
      expiryEl.textContent = `Expires: ${formatShortDate(timerStatus.expiresAt)}`;
    }
  }

  if (expiredBanner) {
    expiredBanner.classList.toggle("hidden", !isBlocked);
    if (isBlocked) {
      if (expiredTitle) expiredTitle.textContent = accessStatus.title || "Automation Access Expired";
      if (expiredMsg) expiredMsg.textContent = accessStatus.message || "Please Contact Developer to Renew Access.";
    }
  }

  // Developer Timer Controls Readout (Inside Protected Developer Settings)
  const devStatusEl = document.getElementById("dev-timer-status");
  const devRemEl = document.getElementById("dev-timer-remaining");
  const devActEl = document.getElementById("dev-timer-activated");
  const devExpEl = document.getElementById("dev-timer-expiry");
  const toggleBtn = document.getElementById("btn-dev-toggle-timer-enabled");

  if (devStatusEl) {
    if (!timerStatus?.enabled) {
      devStatusEl.textContent = "Timer Disabled";
      devStatusEl.className = "text-amber";
    } else if (timerStatus.active) {
      devStatusEl.textContent = `Active (${timerStatus.durationDays}d plan)`;
      devStatusEl.className = "text-emerald";
    } else if (timerStatus.notActivated) {
      devStatusEl.textContent = "Not Activated";
      devStatusEl.className = "text-amber";
    } else {
      devStatusEl.textContent = "Expired";
      devStatusEl.className = "text-rose";
    }
  }
  if (devRemEl) {
    devRemEl.textContent = timerStatus?.enabled ? timerStatus.remainingText || "--" : "Unlimited";
  }
  if (devActEl) {
    devActEl.textContent = timerStatus?.activatedAt ? formatDateTime(timerStatus.activatedAt) : "--";
  }
  if (devExpEl) {
    devExpEl.textContent = timerStatus?.expiresAt ? formatDateTime(timerStatus.expiresAt) : "--";
  }
  if (toggleBtn) {
    toggleBtn.textContent = timerStatus?.enabled ? "Disable Timer" : "Enable Timer";
  }

  setFieldIfNotFocused("dev-auto-enabled", settings?.automationEnabled === false ? "false" : "true");
  setFieldIfNotFocused("set-debug-mode", settings?.developerDebugMode === true ? "true" : "false");
}

function renderAll(data) {
  currentData = data;
  const {
    settings,
    state,
    logs,
    errors,
    confirmationLogs = [],
    completedIds = [],
    needsAttentionIds = [],
    failedIds = [],
    excelData = null,
    unmatchedIds = [],
    invalidIds = [],
    discrepancies = [],
    timerStatus = null,
    accessStatus = { allowed: true }
  } = data;

  const debugMode = Boolean(settings?.developerDebugMode);

  // Toggle optional Debug Logs tab cleanly
  const recordsTabBtn = document.getElementById("tab-records-btn");
  if (recordsTabBtn) {
    recordsTabBtn.classList.toggle("hidden", !debugMode);
    if (!debugMode && activePanelName === "records") {
      switchPanel("dashboard");
    }
  }

  // Connection line & live automatic status message
  const activeConnMsg = String(state.connectionMessage || localConnectingText || "").trim();
  const connEl = document.getElementById("connection-status");
  if (connEl) {
    if (activeConnMsg && (isConnectingAction || state.status === "running" || state.status === "awaiting_operator" || Boolean(state.connectionMessage))) {
      connEl.textContent = activeConnMsg;
      connEl.className = "conn-line connected";
    } else if (state.portalConnected) {
      connEl.textContent = "Connected to eKavach";
      connEl.className = "conn-line connected";
    } else {
      connEl.textContent = "Open eKavach Portal";
      connEl.className = "conn-line disconnected";
    }
  }

  // Compact Activation Details & Protected Settings State
  renderTimerAndAccessUi(timerStatus, accessStatus, settings);
  renderProtectedPanelState();

  // 1. Excel Upload Status
  const hasExcel = Boolean(excelData && Array.isArray(excelData.rows) && excelData.rows.length > 0);
  const validExcelRowsCount = hasExcel
    ? excelData.rows.filter((r) => r && r.valid !== false).length || Number(excelData.validCount) || 0
    : 0;
  const excelFileEl = document.getElementById("excel-file-name");
  if (excelFileEl) {
    excelFileEl.textContent = hasExcel
      ? `Uploaded: ${excelData.fileName} (${validExcelRowsCount} valid patient${validExcelRowsCount === 1 ? "" : "s"})`
      : "No Excel file uploaded";
    excelFileEl.title = excelFileEl.textContent;
  }

  const previewBtn = document.getElementById("btn-preview-excel");
  const clearExcelBtn = document.getElementById("btn-clear-excel");
  if (previewBtn) previewBtn.disabled = !hasExcel;
  if (clearExcelBtn) clearExcelBtn.classList.toggle("hidden", !hasExcel);

  // 2. Essential Dashboard Metrics & Automation Status (internal Excel & loaded counts remain tracked for engine accuracy)
  const target = hasExcel ? validExcelRowsCount : Math.max(0, Number(state.targetCount) || 0);
  const completed = Math.max(0, Number(state.completedCount) || 0);
  const disabledSkipped = Math.max(0, Number(state.disabledSkippedCount ?? state.skippedCount) || 0);
  const fillCbacSkipped = Math.max(0, Number(state.fillCbacSkippedCount) || 0);
  const loaded = Math.max(0, Number(state.currentlyLoadedCount ?? state.portalTotalRows) || 0);
  const detected = Math.max(loaded, Number(state.totalDetectedCount) || 0);
  const pending = Math.max(0, target - completed);
  const pct = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : 0;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt("stat-target", target);
  setTxt("stat-completed", completed);
  setTxt("stat-skipped", disabledSkipped);
  setTxt("stat-detected", detected);
  setTxt("stat-pending", pending);
  setTxt("stat-fill-cbac-skipped", fillCbacSkipped);
  const fillEl = document.getElementById("progress-fill");
  if (fillEl) fillEl.style.width = `${pct}%`;

  const statusEl = document.getElementById("stat-status");
  if (statusEl) {
    statusEl.textContent = formatStatusLabel(state.status, accessStatus, activeConnMsg);
    statusEl.className = `status-pill ${getStatusPillClass(state.status, accessStatus, activeConnMsg)}`;
  }

  // Live automatic connection / loading / running status strip
  const liveStrip = document.getElementById("live-status-strip");
  const liveText = document.getElementById("live-status-text");
  if (liveStrip && liveText) {
    const stripMessage =
      activeConnMsg ||
      (state.status === "running" || state.status === "awaiting_operator" ? "Automation Running..." : "");
    const showStrip = Boolean(stripMessage && accessStatus?.allowed !== false);
    liveStrip.classList.toggle("hidden", !showStrip);
    if (showStrip) {
      liveText.textContent = stripMessage;
    }
  }

  // 3. Simple Completion Summary Card
  const reviewCard = document.getElementById("batch-review-card");
  if (reviewCard) {
    const showCompletion = state.status === "completed";
    reviewCard.classList.toggle("hidden", !showCompletion);
    if (showCompletion) {
      const headSpan = reviewCard.querySelector(".batch-review-head > span");
      if (headSpan) headSpan.textContent = "Screening Completed Successfully";
      const statusStrong = reviewCard.querySelector(".completion-summary-rows .completion-row:last-child strong");
      if (statusStrong) {
        statusStrong.textContent = "Ready for Report Review";
        statusStrong.className = "text-emerald";
      }
      setTxt("comp-total", target);
      setTxt("comp-completed", completed);
      setTxt("comp-skipped", disabledSkipped);
      setTxt("comp-pending", pending);
    }
  }

  // 4. Clean Error Alert (suppressed if already shown in Expired Access banner)
  const errBox = document.getElementById("dashboard-last-error");
  if (errBox) {
    let errCode = "";
    let errMsg = "";
    if (typeof state.lastError === "string" && state.lastError.trim()) {
      const m = state.lastError.trim().match(/^\[([^\]]+)\]\s*(.+)$/);
      errCode = m ? m[1] : "ERROR";
      errMsg = m ? m[2] : state.lastError.trim();
    } else if (state.lastError && typeof state.lastError === "object" && state.lastError.message) {
      errCode = state.lastError.code || "ERROR";
      errMsg = state.lastError.message;
    } else if (state.status === "error" && errors[0] && errors[0].message) {
      errCode = errors[0].code || "ERROR";
      errMsg = errors[0].message;
    }

    const isTimerErrorAlreadyBannered =
      accessStatus?.allowed === false && (errCode === "TIMER_EXPIRED" || errCode === "AUTOMATION_ACCESS_EXPIRED" || /Access Expired|Renew Access/i.test(errMsg));

    const activeDiag = debugMode
      ? state.lastErrorDiagnostics || (state.status === "error" ? errors[0]?.diagnostics : null) || null
      : null;
    const codeEl = document.getElementById("last-error-code");
    const diagEl = document.getElementById("last-error-diag");
    const copyDiagBtn = document.getElementById("btn-copy-error-diag");

    if (errMsg && !isTimerErrorAlreadyBannered && (state.status === "error" || state.status === "paused")) {
      errBox.classList.remove("hidden");
      if (codeEl) {
        codeEl.textContent = errCode;
        codeEl.classList.toggle("hidden", !debugMode || !errCode);
      }
      const pauseDetails = state.lastPauseDetails || state.pausedSnapshot?.pauseDetails || null;
      const errMsgEl = document.getElementById("last-error-msg");
      if (errMsgEl) {
        if (pauseDetails && (pauseDetails.patient || pauseDetails.section || pauseDetails.field || pauseDetails.reason)) {
          const lines = [];
          if (pauseDetails.patient) lines.push(`Patient: ${pauseDetails.patient}`);
          if (pauseDetails.section) lines.push(`Section: ${pauseDetails.section}`);
          if (pauseDetails.field) lines.push(`Field: ${pauseDetails.field}`);
          if (pauseDetails.requiredValue) lines.push(`Required Value: ${pauseDetails.requiredValue}`);
          lines.push(`Reason: ${pauseDetails.reason || sanitizeUserErrorMessage(errMsg)}`);
          errMsgEl.textContent = lines.join(" | ");
        } else {
          errMsgEl.textContent = debugMode ? errMsg : sanitizeUserErrorMessage(errMsg);
        }
      }

      if (diagEl && copyDiagBtn) {
        if (debugMode && activeDiag && typeof activeDiag === "object") {
          const visBtns = Array.isArray(activeDiag.visibleButtons) ? activeDiag.visibleButtons : [];
          const btnLines = visBtns.length
            ? visBtns
                .slice(0, 12)
                .map((b) => {
                  const lbl = b.text || b.ariaLabel || b.title || b.value || b.id || "<unlabeled>";
                  const st = b.enabled ? "EN" : `DIS:${b.disabledReason || "disabled"}`;
                  const cls = b.enabled ? "lvl-success" : "lvl-error";
                  const meta = [b.tag ? `<${b.tag}>` : "", b.type ? `type=${b.type}` : "", b.container ? `@${b.container}` : ""]
                    .filter(Boolean)
                    .join(" ");
                  return `<div class="err-diag-btn-row"><span class="${cls}">[${escapeHtml(st)}]</span> "${escapeHtml(lbl)}" <span class="err-diag-k">${escapeHtml(meta)}</span></div>`;
                })
                .join("")
            : '<div class="err-diag-btn-row err-diag-k">No visible buttons detected in workspace/footer.</div>';

          diagEl.innerHTML = `
            <div class="err-diag-meta">
              <span class="err-diag-k">Patient:</span><span class="err-diag-v">${escapeHtml(activeDiag.patientNumber || activeDiag.patientId || "--")}</span>
              <span class="err-diag-k">Section:</span><span class="err-diag-v">${escapeHtml(activeDiag.sectionName || "--")}</span>
              <span class="err-diag-k">Retries:</span><span class="err-diag-v">${escapeHtml(String(activeDiag.retryCount ?? 0))} · Visible Buttons: ${visBtns.length}</span>
            </div>
            <div class="err-diag-btns">${btnLines}</div>
          `;
          diagEl.classList.remove("hidden");
          copyDiagBtn.classList.remove("hidden");
        } else {
          diagEl.innerHTML = "";
          diagEl.classList.add("hidden");
          copyDiagBtn.classList.add("hidden");
        }
      }
    } else {
      errBox.classList.add("hidden");
      if (codeEl) codeEl.classList.add("hidden");
      if (diagEl) {
        diagEl.innerHTML = "";
        diagEl.classList.add("hidden");
      }
      if (copyDiagBtn) copyDiagBtn.classList.add("hidden");
    }
    const retryBtn = document.getElementById("btn-retry-connection");
    if (retryBtn) {
      retryBtn.classList.toggle("hidden", Boolean(accessStatus?.allowed === false));
      retryBtn.disabled = isConnectingAction;
      const hasPausedState = Boolean(state.pausedSnapshot || state.lastPauseDetails);
      retryBtn.textContent = isConnectingAction ? "Connecting..." : hasPausedState ? "RESUME" : "Retry";
    }
  }

  // Button states (block Start & Resume when timer expired, disabled, or connecting)
  const isBlocked = Boolean(accessStatus && accessStatus.allowed === false);
  const isRunning = state.status === "running" || state.status === "awaiting_operator";
  document.getElementById("btn-start").disabled = isBlocked || isRunning || isConnectingAction || target < 1;
  document.getElementById("btn-pause").disabled = !isRunning;
  document.getElementById("btn-resume").disabled =
    isBlocked || isConnectingAction || (state.status !== "paused" && state.status !== "error");
  document.getElementById("btn-stop").disabled = state.status === "idle" && !isConnectingAction;

  renderOperatorGate(state.pendingOperatorTask);
  renderSettingsFields(settings);
  if (debugMode) {
    renderRecords(logs, confirmationLogs, completedIds, needsAttentionIds, failedIds, unmatchedIds, invalidIds, discrepancies, errors);
  }

  if (!document.getElementById("excel-preview-modal")?.classList.contains("hidden")) {
    if (currentPreviewMode === "mapping") {
      renderSequentialMappingPreview();
    } else {
      renderExcelPreviewTable();
    }
  }
}

function renderOperatorGate(task) {
  const gate = document.getElementById("operator-gate");
  if (!gate) return;
  if (!task) {
    gate.classList.add("hidden");
    return;
  }

  gate.classList.remove("hidden");
  document.getElementById("gate-title").textContent = task.title;
  document.getElementById("gate-patient").textContent = task.patientId ? String(task.patientId) : "";
  document.getElementById("gate-instructions").textContent = task.instructions;

  const body = document.getElementById("gate-body");
  const approveBtn = document.getElementById("btn-gate-approve");
  const attnBtn = document.getElementById("btn-gate-needs-attention");
  if (attnBtn) {
    attnBtn.classList.toggle("hidden", !task.data?.allowNeedsAttention);
  }

  if (task.kind === "personal_history_verify") {
    approveBtn.textContent = "Verify & Save Continue";
    const { historyAudit = [], existingHeight, existingWeight, heightPreserved, weightPreserved } = task.data;
    const qaHtml = historyAudit
      .map(
        (h) => `
        <span>${escapeHtml(h.label)}${h.preserved ? " (preserved)" : ""}</span>
        <select data-pop-mh="${escapeHtml(h.key)}" ${h.preserved ? "disabled" : ""}>
          <option value="No" ${h.proposedAnswer === "No" ? "selected" : ""}>No</option>
          <option value="Yes" ${h.proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
        </select>`
      )
      .join("");
    body.innerHTML = `
      <div class="gate-qa-grid">${qaHtml}</div>
      <div class="gate-field">
        <label>Height (cm)${heightPreserved ? " · Preserved" : ""}</label>
        <input type="number" step="0.1" id="pop-height" value="${escapeHtml(existingHeight)}" ${heightPreserved ? "disabled" : ""} placeholder="Actual measured cm" />
      </div>
      <div class="gate-field">
        <label>Weight (kg)${weightPreserved ? " · Preserved" : ""}</label>
        <input type="number" step="0.1" id="pop-weight" value="${escapeHtml(existingWeight)}" ${weightPreserved ? "disabled" : ""} placeholder="Actual measured kg" />
      </div>
    `;
  } else if (task.kind === "hypertension_input") {
    approveBtn.textContent = "Verify & Save Continue";
    const {
      existingSystolic,
      existingDiastolic,
      existingHeartRate,
      systolicPreserved,
      diastolicPreserved,
      heartRatePreserved
    } = task.data;
    const sysLocked = systolicPreserved !== undefined ? systolicPreserved : Boolean(existingSystolic);
    const diaLocked = diastolicPreserved !== undefined ? diastolicPreserved : Boolean(existingDiastolic);
    const hrLocked = heartRatePreserved !== undefined ? heartRatePreserved : Boolean(existingHeartRate);
    body.innerHTML = `
      <div class="gate-field">
        <label>Systolic BP (mmHg)${sysLocked ? " · Preserved" : ""}</label>
        <input type="number" id="pop-sys" value="${escapeHtml(existingSystolic)}" ${sysLocked ? "disabled" : ""} placeholder="Actual Systolic BP" />
      </div>
      <div class="gate-field">
        <label>Diastolic BP (mmHg)${diaLocked ? " · Preserved" : ""}</label>
        <input type="number" id="pop-dia" value="${escapeHtml(existingDiastolic)}" ${diaLocked ? "disabled" : ""} placeholder="Actual Diastolic BP" />
      </div>
      <div class="gate-field">
        <label>Heart Rate (BPM)${hrLocked ? " · Preserved" : ""}</label>
        <input type="number" id="pop-hr" value="${escapeHtml(existingHeartRate)}" ${hrLocked ? "disabled" : ""} placeholder="Actual Heart Rate" />
      </div>
    `;
  } else if (task.kind === "diabetes_input") {
    approveBtn.textContent = "Verify & Save Continue";
    const { existingRandom, randomPreserved } = task.data;
    body.innerHTML = `
      <div class="gate-field">
        <label>Random Blood Glucose (mg/dL)${randomPreserved ? " · Preserved" : ""}</label>
        <input type="number" id="pop-rbs" value="${escapeHtml(existingRandom)}" ${randomPreserved ? "disabled" : ""} placeholder="Actual Random Glucose" />
      </div>
    `;
  } else if (task.kind === "oral_verify") {
    approveBtn.textContent = "Verify & Save Continue";
    const { proposedAnswer, preserved } = task.data;
    body.innerHTML = `
      <div class="gate-field">
        <label>Any issues in mouth?${preserved ? " · Preserved" : ""}</label>
        <select id="pop-oral" ${preserved ? "disabled" : ""}>
          <option value="No" ${proposedAnswer === "No" ? "selected" : ""}>No</option>
          <option value="Yes" ${proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
        </select>
      </div>
    `;
  } else if (task.kind === "breast_verify") {
    approveBtn.textContent = "Verify & Save Continue";
    body.innerHTML = `
      <div class="gate-msg">Health Infrastructure verified (${escapeHtml(task.data.healthInfrastructure)}). All other Breast fields remain untouched.</div>
    `;
  } else if (task.kind === "cervical_verify") {
    approveBtn.textContent = "Verify & Save Continue";
    const rows = (task.data.cervicalAudit || [])
      .map(
        (c) => `
        <span>${escapeHtml(c.label)}${c.preserved ? " (preserved)" : ""}</span>
        <select data-pop-cervical="${escapeHtml(c.key)}" ${c.preserved ? "disabled" : ""}>
          <option value="No" ${c.proposedAnswer === "No" ? "selected" : ""}>No</option>
          <option value="Yes" ${c.proposedAnswer === "Yes" ? "selected" : ""}>Yes</option>
        </select>`
      )
      .join("");
    body.innerHTML = `<div class="gate-qa-grid">${rows}</div>`;
  } else if (task.kind === "copd_verify") {
    approveBtn.textContent = "Verify & Save Continue";
    const { existingCough, proposedCough, existingDyspnoea, dyspnoeaSeverity } = task.data;
    body.innerHTML = `
      <div class="gate-field">
        <label>Do you now have cough?${existingCough ? " · Preserved" : ""}</label>
        <select id="pop-cough" ${existingCough ? "disabled" : ""}>
          <option value="No" ${proposedCough === "No" ? "selected" : ""}>No</option>
          <option value="Yes" ${proposedCough === "Yes" ? "selected" : ""}>Yes</option>
        </select>
      </div>
      <div class="gate-msg">Dyspnoea${existingDyspnoea ? " (preserved)" : ""}: <strong>${escapeHtml(dyspnoeaSeverity)}</strong></div>
    `;
  } else if (task.kind === "confirm_action_modal") {
    approveBtn.textContent = 'Approve & Click "Yes"';
    body.innerHTML = `<div class="gate-msg">${escapeHtml(task.data.modalMessage)}</div>`;
  } else if (task.kind === "info_patient_modal") {
    approveBtn.textContent = 'Acknowledge & Click "Close"';
    body.innerHTML = `<div class="gate-msg">${escapeHtml(task.data.modalMessage)}</div>`;
  } else if (task.kind === "completion_verify") {
    approveBtn.textContent = "Confirm Completed & Next";
    const list = task.data?.sectionsProcessed || task.data?.verifiedSections;
    const done = Array.isArray(list) && list.length > 0 ? list.join(", ") : "All processed sections";
    body.innerHTML = `<div class="gate-msg">Processed sections: <strong>${escapeHtml(done)}</strong>. Verify the portal saved this patient before moving to the next patient.</div>`;
  }
}

function setFieldIfNotFocused(id, value) {
  const el = document.getElementById(id);
  if (el && document.activeElement !== el) {
    el.value = value;
  }
}

function renderSettingsFields(settings) {
  const sig = JSON.stringify(settings);
  if (renderSettingsFields._sig === sig) {
    return;
  }
  renderSettingsFields._sig = sig;

  const pd = settings.patientDetection || {};
  const is = settings.infiniteScroll || {};
  const em = settings.excelMapping || {};

  setFieldIfNotFocused("set-auto-examine", pd.autoExamineDetection === false ? "false" : "true");
  setFieldIfNotFocused("set-skip-disabled", pd.autoSkipDisabledExamine === false ? "false" : "true");
  setFieldIfNotFocused("set-examine-recheck", String(pd.examineRecheckMs || 1200));

  setFieldIfNotFocused("set-scroll-enabled", is.enabled === false ? "false" : "true");
  setFieldIfNotFocused("set-load-more-btn", is.loadMoreButtonEnabled === false ? "false" : "true");
  setFieldIfNotFocused("set-scroll-attempts", String(is.maxScrollAttempts || 3));
  setFieldIfNotFocused("set-scroll-max-loads", String(is.maxScrollLoadsPerPatient || 40));

  setFieldIfNotFocused("set-seq-mapping", em.sequentialMappingEnabled === false ? "false" : "true");
  setFieldIfNotFocused("set-preserve-portal", em.preserveExistingPortalValues === false ? "false" : "true");

  setFieldIfNotFocused("set-auto-save", settings.autoSaveContinue === false ? "false" : "true");
  setFieldIfNotFocused("set-auto-confirm", settings.autoConfirmPortalDialogs === false ? "false" : "true");
  setFieldIfNotFocused("set-debug-mode", settings.developerDebugMode === true ? "true" : "false");
  setFieldIfNotFocused("set-infra", settings.healthInfrastructure || "PETHIYA");
  setFieldIfNotFocused("set-dyspnoea", settings.dyspnoeaSeverity || "");
  setFieldIfNotFocused("set-oral", settings.oralMouthIssue || "No");
  setFieldIfNotFocused("set-cough", settings.copdCough || "No");

  const mhContainer = document.getElementById("mh-settings-grid");
  if (mhContainer && !mhContainer.contains(document.activeElement)) {
    mhContainer.innerHTML = MH_LABELS.map(
      ([key, label]) => `
      <span>Ever Diagnosed: ${escapeHtml(label)}</span>
      <select data-mh-setting="${key}">
        <option value="No" ${(settings.medicalHistory?.[key] || "No") === "No" ? "selected" : ""}>No</option>
        <option value="Yes" ${settings.medicalHistory?.[key] === "Yes" ? "selected" : ""}>Yes</option>
      </select>`
    ).join("");
  }

  const cervicalContainer = document.getElementById("cervical-settings-grid");
  const cervicalDefaults = settings.cervicalQuestions || {};
  if (cervicalContainer && !cervicalContainer.contains(document.activeElement)) {
    cervicalContainer.innerHTML = CERVICAL_LABELS.map(
      ([key, label]) => `
      <span>${escapeHtml(label)}</span>
      <select data-cervical-setting="${key}">
        <option value="No" ${(cervicalDefaults[key] || "No") === "No" ? "selected" : ""}>No</option>
        <option value="Yes" ${cervicalDefaults[key] === "Yes" ? "selected" : ""}>Yes</option>
      </select>`
    ).join("");
  }
}

function renderRecords(
  logs,
  confirmationLogs,
  completedIds,
  needsAttentionIds,
  failedIds,
  unmatchedIds,
  invalidIds,
  discrepancies,
  errors
) {
  const confTabCount = document.getElementById("count-confirmations-tab");
  if (confTabCount) confTabCount.textContent = String((confirmationLogs || []).length);
  const compTab = document.getElementById("count-completed-tab");
  if (compTab) compTab.textContent = String(completedIds.length);
  const totalIssues =
    unmatchedIds.length + invalidIds.length + discrepancies.length + needsAttentionIds.length + failedIds.length;
  const attnTabCount = document.getElementById("count-attention-tab");
  if (attnTabCount) attnTabCount.textContent = String(totalIssues);
  const errTab = document.getElementById("count-errors-tab");
  if (errTab) errTab.textContent = String(errors.length);

  const logsBox = document.getElementById("logs-list");
  if (logsBox) {
    logsBox.innerHTML =
      logs.length === 0
        ? '<div class="empty-state">No activity logs yet. Upload an Excel file and start screening.</div>'
        : logs
            .map(
              (l) => `
        <div class="list-row">
          <div class="list-row-top">
            <span class="lvl-${escapeHtml(l.level)}">${escapeHtml(l.stage)}${l.patientId ? ` · ${escapeHtml(l.patientId)}` : ""}</span>
            <span class="mono">${formatTime(l.timestamp)}</span>
          </div>
          <div class="list-row-msg">${escapeHtml(l.message)}</div>
        </div>`
            )
            .join("");
  }

  const confBox = document.getElementById("confirmations-list");
  if (confBox) {
    const confList = Array.isArray(confirmationLogs) ? confirmationLogs : [];
    confBox.innerHTML =
      confList.length === 0
        ? '<div class="empty-state">No portal confirmation dialogs logged yet.</div>'
        : confList
            .map((c) => {
              const lvl =
                c.status === "Approved"
                  ? "success"
                  : c.status === "Verified"
                  ? "info"
                  : c.status === "Failed"
                  ? "error"
                  : "warn";
              const modeTag = c.autoApproved ? "Auto-YES" : "Manual";
              return `
        <div class="list-row">
          <div class="list-row-top">
            <strong class="mono lvl-${lvl}">[${escapeHtml(c.status || "Pending")}] ${escapeHtml(c.patientNumber || "--")} · ${escapeHtml(c.section || "Screening")}</strong>
            <span class="mono">${formatTime(c.timestamp)}</span>
          </div>
          <div class="list-row-msg">${escapeHtml(c.message || "--")}</div>
          <div class="list-row-diag">${escapeHtml(modeTag)} (${escapeHtml(c.dialogType || "html")}) · ${escapeHtml(c.excelVerificationStatus || "Verified")} · Response: ${escapeHtml(c.portalResponse || "--")}</div>
        </div>`;
            })
            .join("");
  }

  const compBox = document.getElementById("completed-list");
  if (compBox) {
    compBox.innerHTML =
      completedIds.length === 0
        ? '<div class="empty-state">No completed patients recorded yet.</div>'
        : completedIds
            .map((c) => {
              const savedParts = Array.isArray(c.sections) ? c.sections : [];
              const skippedParts = Array.isArray(c.skippedDisabledSections)
                ? c.skippedDisabledSections.map((s) => `${s} (Skipped – Completed)`)
                : [];
              const allParts = [...savedParts, ...skippedParts];
              const secSummary =
                allParts.length > 0
                  ? allParts.join(", ")
                  : `${c.stagesVerified || 1} section(s) completed`;
              const seqLabel = c.patientLabel || (c.seqIndex ? `Patient ${c.seqIndex}` : "");
              const portalTag = c.patientName || c.ekavachId || c.patientId;
              const idLabel = seqLabel ? `${seqLabel} → ${portalTag}` : portalTag;
              const rowTag = c.rowNumber ? ` · Row #${c.rowNumber}` : "";
              return `
        <div class="list-row">
          <div class="list-row-top">
            <strong class="mono lvl-success">${escapeHtml(idLabel)}${escapeHtml(rowTag)}</strong>
            <span class="mono">${formatTime(c.completedAt)}</span>
          </div>
          <div class="list-row-msg">${escapeHtml(secSummary)} · ${escapeHtml(c.healthInfrastructure || "PETHIYA")}</div>
        </div>`;
            })
            .join("");
  }

  const attnBox = document.getElementById("attention-list");
  if (attnBox) {
    const combined = [
      ...invalidIds.map((inv) => ({
        tag: `INVALID ROW #${inv.rowNumber || "?"}`,
        lvl: "error",
        id: inv.patientLabel || inv.ekavachId || inv.patientId,
        name: inv.patientName || "",
        stage: `${inv.stage || "Validation"} · ${inv.field || "Field"}`,
        msg: inv.reason || `Invalid value "${inv.value}"`,
        ts: inv.timestamp
      })),
      ...discrepancies.map((d) => ({
        tag: "DISCREPANCY (PRESERVED)",
        lvl: "info",
        id: d.patientLabel || d.ekavachId || d.patientId,
        name: d.patientName || "",
        stage: `${d.section || "Screening"} · ${d.field} (Row #${d.rowNumber || "?"})`,
        msg: `Portal="${d.portalValue}" kept unchanged vs Excel="${d.excelValue}"`,
        ts: d.timestamp
      })),
      ...needsAttentionIds.map((n) => {
        if (n?.category === "disabled_sections") {
          const pLabel = n.patientLabel || (n.seqIndex ? `Patient ${n.seqIndex}` : n.ekavachId || n.patientId);
          const rowPart = n.rowNumber ? ` · Row #${n.rowNumber}` : "";
          const disabledList = Array.isArray(n.genuinelyDisabledSections) && n.genuinelyDisabledSections.length
            ? n.genuinelyDisabledSections.join(", ")
            : Array.isArray(n.pendingSections) && n.pendingSections.length
            ? n.pendingSections.join(", ")
            : "Disabled Section";
          const savedList = Array.isArray(n.sectionsSaved) && n.sectionsSaved.length
            ? n.sectionsSaved.join(", ")
            : "None";
          return {
            tag: `DISABLED SECTION(S) PENDING${rowPart}`,
            lvl: "warn",
            id: pLabel,
            name: n.patientName || n.ekavachId || "",
            stage: `Pending Disabled: ${disabledList}`,
            msg: `Saved & verified: ${savedList}. Patient NOT marked completed.`,
            ts: n.timestamp
          };
        }
        return {
          tag: "NEEDS ATTENTION",
          lvl: "warn",
          id: n.patientLabel || n.ekavachId || n.patientId,
          name: n.patientName || "",
          stage: n.stage || "Screening",
          msg: n.reason || "Missing required clinical measurements",
          ts: n.timestamp
        };
      }),
      ...failedIds.map((f) => ({
        tag: `FAILED (${f.code || "ERR"})`,
        lvl: "error",
        id: f.ekavachId || f.patientId,
        name: f.patientName || "",
        stage: f.stage || "Workflow",
        msg: f.message || "Screening failed",
        ts: f.timestamp
      }))
    ];
    attnBox.innerHTML =
      combined.length === 0
        ? '<div class="empty-state">No issues or discrepancies recorded.</div>'
        : combined
            .map(
              (item) => `
        <div class="list-row">
          <div class="list-row-top">
            <strong class="mono lvl-${item.lvl}">${escapeHtml(item.tag)} · ${escapeHtml(item.id)}${item.name ? ` (${escapeHtml(item.name)})` : ""}</strong>
            <span class="mono">${formatTime(item.ts)}</span>
          </div>
          <div class="list-row-msg">${escapeHtml(item.stage)}: ${escapeHtml(item.msg)}</div>
        </div>`
            )
            .join("");
  }

  const errBox = document.getElementById("errors-list");
  if (errBox) {
    errBox.innerHTML =
      errors.length === 0
        ? '<div class="empty-state">No error reports.</div>'
        : errors
            .map((e) => {
              const d = e.diagnostics;
              let diagSummary = "";
              if (d && typeof d === "object") {
                const visCount = Array.isArray(d.visibleButtons) ? d.visibleButtons.length : 0;
                const btnPreview = (d.visibleButtons || [])
                  .slice(0, 4)
                  .map((b) => `"${b.text || b.ariaLabel || b.id || "?"}"(${b.enabled ? "en" : "dis"})`)
                  .join(", ");
                diagSummary = `<div class="list-row-diag">Retries: ${escapeHtml(String(d.retryCount ?? 0))} · Form: ${escapeHtml(d.activeForm || "none")} · Buttons (${visCount}): ${escapeHtml(btnPreview || "none")}</div>`;
              }
              return `
        <div class="list-row">
          <div class="list-row-top">
            <strong class="lvl-error">${escapeHtml(e.code)} · ${escapeHtml(e.stage)}</strong>
            <span class="mono">${formatTime(e.timestamp)}</span>
          </div>
          <div class="list-row-msg">${escapeHtml(e.message)}</div>
          ${diagSummary}
        </div>`;
            })
            .join("");
  }
}

async function refresh() {
  try {
    const data = await sendBg({ type: "GET_ALL_DATA" });
    renderAll(data);
  } catch (err) {
    showToast(err.message, true);
  }
}

/* ============================================================================
 * Top-Right Lock Icon & Protected Password Gate Handlers
 * ============================================================================ */
document.getElementById("btn-open-protected")?.addEventListener("click", () => {
  if (activePanelName === "protected") {
    switchPanel("dashboard");
  } else {
    activeProtectedSubView = "developer";
    switchPanel("protected");
  }
});

document.getElementById("btn-protected-back")?.addEventListener("click", () => switchPanel("dashboard"));
document.getElementById("btn-protected-dashboard")?.addEventListener("click", () => switchPanel("dashboard"));
document.getElementById("btn-lock-protected")?.addEventListener("click", () => lockActiveProtectedSession(false));

document.querySelectorAll(".protected-view-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!activeDevToken) return;
    setProtectedSubView(btn.dataset.protectedView || "developer");
  });
});

async function handleProtectedSetup() {
  const pw1 = document.getElementById("protected-setup-pw1")?.value || "";
  const pw2 = document.getElementById("protected-setup-pw2")?.value || "";
  setProtectedGateError("");
  if (pw1.length < 8) {
    setProtectedGateError("Developer Master Password must be at least 8 characters long.");
    return;
  }
  if (pw1 !== pw2) {
    setProtectedGateError("Passwords do not match. Please re-enter carefully.");
    return;
  }
  try {
    const res = await sendBg({
      type: "DEV_SETUP_PASSWORD",
      password: pw1,
      confirmPassword: pw2,
      scope: "developer"
    });
    activeDevToken = res.devToken;
    clearPasswordInputs();
    showToast("Offline Developer Master Password configured and unlocked.");
    await refresh();
  } catch (err) {
    setProtectedGateError(err.message || "Failed to set Developer Master Password.");
  }
}

async function handleProtectedVerify() {
  const pw = document.getElementById("protected-verify-pw")?.value || "";
  setProtectedGateError("");
  if (!pw) {
    setProtectedGateError("Please enter the Developer Master Password.");
    return;
  }
  try {
    const res = await sendBg({
      type: "DEV_VERIFY_PASSWORD",
      password: pw,
      scope: "developer"
    });
    activeDevToken = res.devToken;
    clearPasswordInputs();
    showToast("Protected settings unlocked.");
    await refresh();
  } catch (err) {
    setProtectedGateError(err.message || "Incorrect Developer Master Password.");
    await refresh();
  }
}

document.getElementById("btn-protected-setup-submit")?.addEventListener("click", handleProtectedSetup);
document.getElementById("btn-protected-verify-submit")?.addEventListener("click", handleProtectedVerify);
document.getElementById("protected-verify-pw")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleProtectedVerify();
});

/* ============================================================================
 * Developer Settings Controls (Day-Based Timer, Global Access, Password Change)
 * ============================================================================ */
document.getElementById("dev-timer-preset-days")?.addEventListener("change", (e) => {
  const isCustom = e.target.value === "custom";
  document.getElementById("dev-custom-days-wrap")?.classList.toggle("hidden", !isCustom);
});

document.getElementById("btn-dev-apply-enabled")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  try {
    const enabled = document.getElementById("dev-auto-enabled")?.value !== "false";
    await sendBg({ type: "DEV_SET_AUTOMATION_ENABLED", devToken: activeDevToken, enabled });
    showToast(enabled ? "Automation globally enabled." : "Automation globally disabled.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-activate-timer")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  const presetVal = document.getElementById("dev-timer-preset-days")?.value || "30";
  const rawDays = presetVal === "custom" ? document.getElementById("dev-timer-custom-days")?.value : presetVal;
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return showToast("Enter a valid whole number of days (1 to 3650).", true);
  }
  try {
    await sendBg({ type: "DEV_ACTIVATE_TIMER", devToken: activeDevToken, days });
    showToast(`Timer activated for ${days} day${days === 1 ? "" : "s"}.`);
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-extend-timer")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  const addDays = Number(document.getElementById("dev-timer-extend-days")?.value);
  if (!Number.isInteger(addDays) || addDays < 1 || addDays > 3650) {
    return showToast("Enter a valid whole number of days to extend (1 to 3650).", true);
  }
  try {
    await sendBg({ type: "DEV_EXTEND_TIMER", devToken: activeDevToken, addDays });
    showToast(`Extended automation timer by +${addDays} day${addDays === 1 ? "" : "s"}.`);
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-toggle-timer-enabled")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  const currentlyEnabled = currentData?.timerStatus?.enabled !== false;
  try {
    await sendBg({ type: "DEV_SET_TIMER_ENABLED", devToken: activeDevToken, enabled: !currentlyEnabled });
    showToast(!currentlyEnabled ? "Day-based timer protection enabled." : "Day-based timer protection disabled.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-reset-timer")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  try {
    await sendBg({ type: "DEV_RESET_TIMER", devToken: activeDevToken });
    showToast("Automation timer reset to Not Activated.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-change-pw")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  const currentPassword = document.getElementById("dev-chg-current")?.value || "";
  const newPassword = document.getElementById("dev-chg-new1")?.value || "";
  const confirmPassword = document.getElementById("dev-chg-new2")?.value || "";
  if (!currentPassword || newPassword.length < 8 || newPassword !== confirmPassword) {
    return showToast("Check current password and ensure new password is ≥ 8 chars and matches confirmation.", true);
  }
  try {
    const res = await sendBg({
      type: "DEV_CHANGE_PASSWORD",
      devToken: activeDevToken,
      currentPassword,
      newPassword,
      confirmPassword
    });
    activeDevToken = res.devToken;
    clearPasswordInputs();
    showToast("Developer Master Password updated securely.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-save-debug")?.addEventListener("click", async () => {
  if (!activeDevToken) return showToast("Unlock Protected Settings first.", true);
  try {
    const debugMode = document.getElementById("set-debug-mode")?.value === "true";
    await sendBg({
      type: "UPDATE_SETTINGS",
      devToken: activeDevToken,
      settings: { developerDebugMode: debugMode }
    });
    showToast(debugMode ? "Developer Debug Mode enabled." : "Developer Debug Mode disabled.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-dev-open-options")?.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById("btn-dev-export-errors")?.addEventListener("click", () => {
  const payload = {
    extension: "NAND NCD Automation",
    exportedAt: new Date().toISOString(),
    errors: currentData?.errors || [],
    logs: currentData?.logs || []
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `nand-ncd-automation-logs-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  showToast("Exported error & activity log (JSON).");
});

/* ============================================================================
 * Excel Upload, Preview & Template Handlers (Dashboard)
 * ============================================================================ */
const excelFileInput = document.getElementById("input-excel-file");
document.getElementById("btn-upload-excel")?.addEventListener("click", () => {
  if (excelFileInput) {
    excelFileInput.value = "";
    excelFileInput.click();
  }
});

excelFileInput?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    if (!window.NandExcelParser) {
      throw new Error("Local Excel parser failed to load.");
    }
    const buffer = await file.arrayBuffer();
    const dataset = window.NandExcelParser.parseWorkbookBuffer(buffer, file.name);
    await sendBg({ type: "SAVE_EXCEL_DATASET", dataset });
    showToast(
      `Loaded ${dataset.totalRows} row(s) from "${dataset.fileName}" (${dataset.validCount} valid, ${dataset.invalidCount} invalid).`
    );
    await refresh();
  } catch (err) {
    showToast(err.message || "Failed to parse Excel file.", true);
  }
});

document.getElementById("btn-preview-excel")?.addEventListener("click", () => {
  currentPreviewFilter = "all";
  document.querySelectorAll(".preview-filter").forEach((b) => {
    b.classList.toggle("active", b.dataset.filter === "all");
  });
  switchPreviewMode("excel");
  document.getElementById("excel-preview-modal")?.classList.remove("hidden");
});

document.getElementById("btn-close-preview")?.addEventListener("click", () => {
  document.getElementById("excel-preview-modal")?.classList.add("hidden");
});

document.querySelectorAll(".preview-mode-tab").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const mode = btn.dataset.previewMode || "excel";
    switchPreviewMode(mode);
    if (mode === "mapping" && !(currentData?.state?.previewPortalPatients || []).length) {
      try {
        await sendBg({ type: "SCAN_MEMBERS_PREVIEW" });
        await refresh();
      } catch (_) {}
    }
  });
});

document.getElementById("btn-refresh-mapping")?.addEventListener("click", async () => {
  try {
    const res = await sendBg({ type: "SCAN_MEMBERS_PREVIEW" });
    showToast(`Scanned ${res.patients?.length || 0} eKavach Members row(s).`);
    await refresh();
  } catch (err) {
    showToast(err.message || "Open eKavach NCD Members page to scan order.", true);
  }
});

document.querySelectorAll(".preview-filter").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentPreviewFilter = btn.dataset.filter || "all";
    document.querySelectorAll(".preview-filter").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderExcelPreviewTable();
  });
});

document.getElementById("btn-clear-excel")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_EXCEL_DATASET" });
    showToast("Cleared uploaded Excel dataset.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-download-template")?.addEventListener("click", () => {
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
    showToast("Downloaded Excel template (.xlsx).");
  } catch (err) {
    showToast(err.message || "Failed to create template.", true);
  }
});

/* Top Tab Switching (Dashboard & optional Debug Logs) */
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchPanel(btn.dataset.tab));
});

document.querySelectorAll(".subtab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".subtab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".subpanel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`subpanel-${btn.dataset.subtab}`)?.classList.add("active");
  });
});

/* Primary Automation Controls (with automatic connection, injection & readiness feedback) */
async function triggerStartOrResume(mode) {
  if (isConnectingAction) return;
  isConnectingAction = true;
  localConnectingText = "Waiting for eKavach Page...";
  if (currentData) {
    renderAll(currentData);
  }
  try {
    if (mode === "resume") {
      await sendBg({ type: "RESUME_AUTOMATION" });
      showToast("Automation resumed.");
    } else {
      const res = await sendBg({ type: "START_AUTOMATION" });
      showToast(`Started automation for ${res.state?.targetCount || 0} uploaded Excel patient(s).`);
    }
  } catch (err) {
    showToast(err.message, true);
  } finally {
    isConnectingAction = false;
    localConnectingText = "";
    await refresh();
  }
}

document.getElementById("btn-start").addEventListener("click", () => {
  triggerStartOrResume("start");
});

document.getElementById("btn-pause").addEventListener("click", async () => {
  try {
    await sendBg({ type: "PAUSE_AUTOMATION" });
    showToast("Automation paused.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-resume").addEventListener("click", () => {
  triggerStartOrResume("resume");
});

document.getElementById("btn-retry-connection")?.addEventListener("click", () => {
  const st = currentData?.state;
  const shouldResume = Boolean(
    st &&
      (st.lastStartMode === "resume" ||
        st.pausedSnapshot ||
        st.activeSequentialSlot ||
        (Number(st.completedCount) || 0) > 0)
  );
  triggerStartOrResume(shouldResume ? "resume" : "start");
});

document.getElementById("btn-stop").addEventListener("click", async () => {
  try {
    await sendBg({ type: "STOP_AUTOMATION" });
    showToast("Automation stopped immediately.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-reset").addEventListener("click", async () => {
  try {
    await sendBg({ type: "RESET_PROGRESS" });
    showToast("Batch progress reset (uploaded Excel preserved).");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-open-portal").addEventListener("click", () => {
  chrome.tabs.create({ url: MEMBERS_URL });
});

document.getElementById("btn-copy-error-diag")?.addEventListener("click", async () => {
  const diag =
    currentData?.state?.lastErrorDiagnostics ||
    (currentData?.state?.status === "error" ? currentData?.errors?.[0]?.diagnostics : null);
  if (!diag) return showToast("No error diagnostics available to copy.", true);
  try {
    await navigator.clipboard.writeText(JSON.stringify(diag, null, 2));
    showToast("Copied structured DOM diagnostics JSON.");
  } catch {
    showToast("Unable to access clipboard.", true);
  }
});

document.getElementById("btn-copy-completed")?.addEventListener("click", async () => {
  const list = (currentData?.completedIds || [])
    .map((c) => {
      const pLabel = c.patientLabel || (c.seqIndex ? `Patient ${c.seqIndex}` : "");
      const id = c.ekavachId || c.patientId;
      const saved = Array.isArray(c.sections) ? c.sections : [];
      const skippedDisabled = Array.isArray(c.skippedDisabledSections)
        ? c.skippedDisabledSections.map((s) => `${s} (Skipped – Completed)`)
        : [];
      const secs = [...saved, ...skippedDisabled].join(", ");
      return `${pLabel}\tRow ${c.rowNumber || "--"}\t${id}\t${c.patientName || ""}\t${secs}`;
    })
    .join("\n");
  if (!list) return showToast("No completed patients to copy.", true);
  try {
    await navigator.clipboard.writeText(list);
    showToast("Copied sequential patient-wise completion report.");
  } catch {
    showToast("Unable to access clipboard.", true);
  }
});

document.getElementById("btn-export-report")?.addEventListener("click", () => {
  const rows = currentData?.completedIds || [];
  if (rows.length === 0) return showToast("No completed patients to export.", true);
  const header = [
    "Patient No.",
    "Excel Row",
    "Portal Patient ID",
    "Ekavach ID",
    "Portal Patient Name",
    "Sections Saved",
    "Skipped – Completed (Disabled)",
    "Health Infrastructure",
    "Completed At"
  ];
  const csvLines = [
    header.map(csvCell).join(","),
    ...rows.map((c) =>
      [
        c.patientLabel || (c.seqIndex ? `Patient ${c.seqIndex}` : ""),
        c.rowNumber || "",
        c.patientId || "",
        c.ekavachId || "",
        c.patientName || "",
        Array.isArray(c.sections) ? c.sections.join(" | ") : "",
        Array.isArray(c.skippedDisabledSections) ? c.skippedDisabledSections.join(" | ") : "",
        c.healthInfrastructure || "PETHIYA",
        c.completedAt || ""
      ]
        .map(csvCell)
        .join(",")
    )
  ];
  const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `nand-ncd-automation-report-${Date.now()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  showToast("Exported sequential completion report (CSV).");
});

/* Operator Gate Resolution from Popup */
document.getElementById("btn-gate-pause").addEventListener("click", async () => {
  const task = currentData?.state?.pendingOperatorTask;
  if (!task) return;
  try {
    await sendBg({ type: "OPERATOR_RESOLVE_TASK", taskId: task.taskId, decision: "cancel" });
    showToast("Held for operator review.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-gate-needs-attention")?.addEventListener("click", async () => {
  const task = currentData?.state?.pendingOperatorTask;
  if (!task) return;
  try {
    await sendBg({ type: "OPERATOR_RESOLVE_TASK", taskId: task.taskId, decision: "needs_attention" });
    showToast("Marked Needs Attention — moving to next patient.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-gate-approve").addEventListener("click", async () => {
  const task = currentData?.state?.pendingOperatorTask;
  if (!task) return;

  const payload = {};

  if (task.kind === "personal_history_verify") {
    const h = document.getElementById("pop-height")?.value?.trim();
    const w = document.getElementById("pop-weight")?.value?.trim();
    if (!h || !w) return showToast("Enter actual measured Height and Weight.", true);
    payload.height = h;
    payload.weight = w;
    const mh = {};
    document.querySelectorAll("[data-pop-mh]").forEach((sel) => {
      mh[sel.getAttribute("data-pop-mh")] = sel.value;
    });
    payload.medicalHistory = mh;
  } else if (task.kind === "hypertension_input") {
    const s = document.getElementById("pop-sys")?.value?.trim();
    const d = document.getElementById("pop-dia")?.value?.trim();
    const hr = document.getElementById("pop-hr")?.value?.trim();
    if (!s || !d || !hr) return showToast("Enter actual Systolic BP, Diastolic BP, and Heart Rate.", true);
    payload.systolic = s;
    payload.diastolic = d;
    payload.heartRate = hr;
  } else if (task.kind === "diabetes_input") {
    const rbs = document.getElementById("pop-rbs")?.value?.trim();
    if (!rbs) return showToast("Enter actual measured Random Blood Glucose.", true);
    payload.randomGlucose = rbs;
  } else if (task.kind === "oral_verify") {
    payload.oralMouthIssue = document.getElementById("pop-oral")?.value || "No";
  } else if (task.kind === "cervical_verify") {
    const cq = {};
    document.querySelectorAll("[data-pop-cervical]").forEach((sel) => {
      cq[sel.getAttribute("data-pop-cervical")] = sel.value;
    });
    payload.cervicalQuestions = cq;
  } else if (task.kind === "copd_verify") {
    payload.copdCough = document.getElementById("pop-cough")?.value || "No";
  }

  try {
    await sendBg({ type: "OPERATOR_RESOLVE_TASK", taskId: task.taskId, decision: "approve", payload });
    showToast("Operator verification sent.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

/* Save Protected Automation Settings (Requires Verified devToken) */
document.getElementById("btn-save-settings").addEventListener("click", async () => {
  if (!activeDevToken) {
    return showToast("Unlock Protected Settings with Developer Master Password first.", true);
  }
  const medicalHistory = {};
  document.querySelectorAll("[data-mh-setting]").forEach((sel) => {
    medicalHistory[sel.getAttribute("data-mh-setting")] = sel.value;
  });

  const cervicalQuestions = {};
  document.querySelectorAll("[data-cervical-setting]").forEach((sel) => {
    cervicalQuestions[sel.getAttribute("data-cervical-setting")] = sel.value;
  });

  try {
    await sendBg({
      type: "UPDATE_SETTINGS",
      devToken: activeDevToken,
      settings: {
        patientDetection: {
          autoExamineDetection: document.getElementById("set-auto-examine")?.value !== "false",
          autoSkipDisabledExamine: document.getElementById("set-skip-disabled")?.value !== "false",
          examineRecheckMs: Math.max(300, Math.min(5000, Number(document.getElementById("set-examine-recheck")?.value) || 1200))
        },
        infiniteScroll: {
          enabled: document.getElementById("set-scroll-enabled")?.value !== "false",
          loadMoreButtonEnabled: document.getElementById("set-load-more-btn")?.value !== "false",
          maxScrollAttempts: Math.max(1, Math.min(10, Number(document.getElementById("set-scroll-attempts")?.value) || 3)),
          maxScrollLoadsPerPatient: Math.max(1, Math.min(100, Number(document.getElementById("set-scroll-max-loads")?.value) || 40))
        },
        excelMapping: {
          sequentialMappingEnabled: document.getElementById("set-seq-mapping")?.value !== "false",
          preserveExistingPortalValues: document.getElementById("set-preserve-portal")?.value !== "false"
        },
        autoSaveContinue: document.getElementById("set-auto-save")?.value !== "false",
        autoConfirmPortalDialogs: document.getElementById("set-auto-confirm")?.value !== "false",
        healthInfrastructure: document.getElementById("set-infra").value.trim() || "PETHIYA",
        dyspnoeaSeverity: document.getElementById("set-dyspnoea").value.trim(),
        oralMouthIssue: document.getElementById("set-oral").value,
        copdCough: document.getElementById("set-cough").value,
        medicalHistory,
        cervicalQuestions
      }
    });
    showToast("Protected Automation Settings saved.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btn-reset-defaults").addEventListener("click", async () => {
  if (!activeDevToken) {
    return showToast("Unlock Protected Settings with Developer Master Password first.", true);
  }
  try {
    await sendBg({ type: "RESET_SETTINGS", devToken: activeDevToken });
    renderSettingsFields._sig = "";
    showToast("Default automation settings restored.");
    await refresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

/* Clear Record Buttons */
document.getElementById("btn-clear-logs")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_LOGS" });
    await refresh();
  } catch (err) {
    showToast(err?.message || "Failed to clear logs.", true);
  }
});
document.getElementById("btn-clear-confirmations")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_CONFIRMATION_LOGS" });
    await refresh();
  } catch (err) {
    showToast(err?.message || "Failed to clear confirmation logs.", true);
  }
});
document.getElementById("btn-clear-completed")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_COMPLETED" });
    await refresh();
  } catch (err) {
    showToast(err?.message || "Failed to clear completed list.", true);
  }
});
document.getElementById("btn-clear-attention")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_EXCEL_ISSUES" });
    await refresh();
  } catch (err) {
    showToast(err?.message || "Failed to clear attention list.", true);
  }
});
document.getElementById("btn-clear-errors")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_ERRORS" });
    await refresh();
  } catch (err) {
    showToast(err?.message || "Failed to clear error logs.", true);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "STATE_UPDATED") {
    scheduleRefresh();
  }
});

// Immediately revoke ephemeral developer token when popup closes so next open always requires verification
window.addEventListener("unload", () => {
  if (activeDevToken) {
    try {
      chrome.runtime.sendMessage({ type: "DEV_LOCK_SESSION", devToken: activeDevToken });
    } catch (_) {}
    activeDevToken = null;
  }
});

try {
  const manifestVer = chrome?.runtime?.getManifest?.()?.version;
  const verEl = document.getElementById("ext-version");
  const aboutVerEl = document.getElementById("about-ext-version");
  if (verEl && manifestVer) verEl.textContent = `v${manifestVer}`;
  if (aboutVerEl && manifestVer) aboutVerEl.textContent = `v${manifestVer}`;
} catch (_) {}

refresh();
