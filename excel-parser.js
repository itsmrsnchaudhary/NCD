/* ============================================================================
 * NAND NCD Automation — Sequential Local Excel Parser
 * Uses bundled SheetJS (window.XLSX) completely locally inside the browser.
 * Never uploads patient records to any external server.
 *
 * Sequential Patient Format (NO Patient ID or Patient Name required):
 * - Required columns:
 *   Patient No. | Height | Weight | Systolic BP | Diastolic BP | Heart Rate | Random Blood Sugar
 * - Exact 1-based Excel row numbering (header row = 1, first data row = 2)
 * - Exact 1-based Sequential Patient Number (seqIndex = 1, 2, 3, ...)
 * - Basic numeric format validation only (no predefined min/max ranges); exact Excel values preserved
 * - Zero random generation and zero cross-patient fallback
 * ============================================================================ */

(function (globalScope) {
  const REQUIRED_COLUMNS = [
    {
      key: "patientNo",
      canonical: "Patient No.",
      aliases: [
        "patient no.",
        "patient no",
        "patient number",
        "patient_no",
        "patientno",
        "patient",
        "sr no",
        "sr no.",
        "s.no",
        "s no",
        "sl no",
        "sl no.",
        "serial no",
        "serial no.",
        "no",
        "no."
      ]
    },
    {
      key: "height",
      canonical: "Height",
      aliases: ["height", "height (cm)", "height (in cms)", "height cm", "height_cm"],
      numeric: true,
      unit: "cm"
    },
    {
      key: "weight",
      canonical: "Weight",
      aliases: ["weight", "weight (kg)", "weight (in kgs)", "weight kg", "weight_kg"],
      numeric: true,
      unit: "kg"
    },
    {
      key: "systolic",
      canonical: "Systolic BP",
      aliases: ["systolic bp", "systolic", "systolic bp (mmhg)", "systolic_bp", "sbp"],
      numeric: true,
      unit: "mmHg"
    },
    {
      key: "diastolic",
      canonical: "Diastolic BP",
      aliases: ["diastolic bp", "diastolic", "diastolic bp (mmhg)", "diastolic_bp", "dbp"],
      numeric: true,
      unit: "mmHg"
    },
    {
      key: "heartRate",
      canonical: "Heart Rate",
      aliases: ["heart rate", "heart rate (bpm)", "heartrate", "heart_rate", "hr", "pulse", "pulse rate"],
      numeric: true,
      unit: "BPM"
    },
    {
      key: "randomGlucose",
      canonical: "Random Blood Sugar",
      aliases: [
        "random blood sugar",
        "random blood glucose",
        "random glucose",
        "random",
        "rbs",
        "random_blood_sugar",
        "blood sugar"
      ],
      numeric: true,
      unit: "mg/dL"
    }
  ];

  function normalizeHeader(h) {
    return String(h ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\s+/g, " ")
      .replace(/\*/g, "")
      .trim()
      .toLowerCase();
  }

  function cleanCell(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") {
      return Number.isFinite(v) ? String(v) : "";
    }
    return String(v)
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
  }

  function parsePatientNumber(rawLabel, fallbackSeq) {
    const cleaned = cleanCell(rawLabel);
    if (!cleaned) {
      return { seqNum: null, label: `Patient ${fallbackSeq}`, valid: false };
    }
    // Accept "Patient 1", "Patient-1", "P1", "1", etc.
    const m = cleaned.match(/(\d+)/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 1) {
        const displayLabel = /^\d+$/.test(cleaned) ? `Patient ${n}` : cleaned;
        return { seqNum: n, label: displayLabel, valid: true };
      }
    }
    return { seqNum: fallbackSeq, label: cleaned, valid: true };
  }

  function validateNumericCell(rawStr, colDef, rowNumber) {
    const trimmed = cleanCell(rawStr);
    if (!trimmed) {
      return {
        ok: false,
        num: null,
        raw: "",
        error: {
          rowNumber,
          field: colDef.canonical,
          key: colDef.key,
          value: "",
          reason: `Row ${rowNumber} · ${colDef.canonical} is blank`
        }
      };
    }
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      return {
        ok: false,
        num: null,
        raw: trimmed,
        error: {
          rowNumber,
          field: colDef.canonical,
          key: colDef.key,
          value: trimmed,
          reason: `Row ${rowNumber} · ${colDef.canonical} ("${trimmed}") is not a valid positive number`
        }
      };
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) {
      return {
        ok: false,
        num: null,
        raw: trimmed,
        error: {
          rowNumber,
          field: colDef.canonical,
          key: colDef.key,
          value: trimmed,
          reason: `Row ${rowNumber} · ${colDef.canonical} ("${trimmed}") must be greater than 0`
        }
      };
    }
    return { ok: true, num, raw: trimmed, error: null };
  }

  function parseWorkbookBuffer(arrayBuffer, fileName) {
    const XLSX = globalScope.XLSX;
    if (!XLSX) {
      throw new Error("SheetJS (XLSX) library is not loaded.");
    }

    const workbook = XLSX.read(arrayBuffer, { type: "array", raw: true });
    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      throw new Error("The uploaded Excel/CSV file contains no worksheets.");
    }

    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false });

    if (!Array.isArray(matrix) || matrix.length === 0) {
      throw new Error("The uploaded Excel/CSV file is empty.");
    }

    // Locate header row (first row within top 10 containing Patient No. or Height + Weight)
    let headerRowIdx = -1;
    for (let r = 0; r < Math.min(matrix.length, 10); r++) {
      const rowCells = Array.isArray(matrix[r]) ? matrix[r].map(normalizeHeader) : [];
      const hasPatientNo = rowCells.some((c) => REQUIRED_COLUMNS[0].aliases.includes(c));
      const hasHeight = rowCells.some((c) => REQUIRED_COLUMNS[1].aliases.includes(c));
      const hasWeight = rowCells.some((c) => REQUIRED_COLUMNS[2].aliases.includes(c));
      if (hasPatientNo || (hasHeight && hasWeight)) {
        headerRowIdx = r;
        break;
      }
    }
    if (headerRowIdx === -1) {
      headerRowIdx = 0;
    }

    const headerCells = (matrix[headerRowIdx] || []).map(normalizeHeader);
    const colIndexMap = {};
    const missingColumns = [];

    for (const col of REQUIRED_COLUMNS) {
      let foundIdx = -1;
      for (let i = 0; i < headerCells.length; i++) {
        if (col.aliases.includes(headerCells[i])) {
          foundIdx = i;
          break;
        }
      }
      if (foundIdx === -1) {
        missingColumns.push(col.canonical);
      } else {
        colIndexMap[col.key] = foundIdx;
      }
    }

    if (missingColumns.length > 0) {
      throw new Error(
        `Missing required Excel column(s): ${missingColumns.join(", ")}. Required columns: Patient No., Height, Weight, Systolic BP, Diastolic BP, Heart Rate, Random Blood Sugar.`
      );
    }

    const rows = [];
    const bySeq = {};
    const duplicateNumbers = [];
    const seenLabels = new Map();
    let validCount = 0;
    let invalidCount = 0;
    let seqCounter = 0;

    for (let r = headerRowIdx + 1; r < matrix.length; r++) {
      const cells = Array.isArray(matrix[r]) ? matrix[r] : [];
      const isCompletelyBlank = cells.every((c) => cleanCell(c) === "");
      if (isCompletelyBlank) continue;

      seqCounter += 1;
      const rowNumber = r + 1; // 1-based Excel row number
      const rawPatientNo = cleanCell(cells[colIndexMap.patientNo]);
      const parsedNo = parsePatientNumber(rawPatientNo, seqCounter);
      const patientLabel = parsedNo.label;
      const fieldErrors = [];

      if (!rawPatientNo) {
        fieldErrors.push({
          rowNumber,
          field: "Patient No.",
          key: "patientNo",
          value: "",
          reason: `Row ${rowNumber} · Patient No. is blank`
        });
      }

      const normLabelKey = patientLabel.toLowerCase();
      if (rawPatientNo && seenLabels.has(normLabelKey)) {
        const firstRow = seenLabels.get(normLabelKey);
        duplicateNumbers.push({ patientLabel, firstRow, duplicateRow: rowNumber });
        fieldErrors.push({
          rowNumber,
          field: "Patient No.",
          key: "patientNo",
          value: rawPatientNo,
          reason: `Row ${rowNumber} · Duplicate Patient No. "${rawPatientNo}" (already defined at Row ${firstRow})`
        });
      } else if (rawPatientNo) {
        seenLabels.set(normLabelKey, rowNumber);
      }

      const numericCols = REQUIRED_COLUMNS.filter((c) => c.numeric);
      const parsedFields = {};
      const rawFields = {};
      const fieldStatus = {};

      for (const col of numericCols) {
        const rawVal = cells[colIndexMap[col.key]];
        const check = validateNumericCell(rawVal, col, rowNumber);
        rawFields[col.key] = check.raw;
        parsedFields[col.key] = check.ok ? check.num : null;
        fieldStatus[col.key] = {
          ok: check.ok,
          raw: check.raw,
          num: check.num,
          error: check.error ? check.error.reason : null
        };
        if (!check.ok && check.error) {
          fieldErrors.push(check.error);
        }
      }

      const isValid = fieldErrors.length === 0;
      if (isValid) validCount++;
      else invalidCount++;

      const record = {
        seqIndex: seqCounter, // 1-based sequential screening slot (1 = Patient 1, 2 = Patient 2, ...)
        rowNumber,
        patientNo: rawPatientNo,
        patientLabel,
        height: parsedFields.height,
        weight: parsedFields.weight,
        systolic: parsedFields.systolic,
        diastolic: parsedFields.diastolic,
        heartRate: parsedFields.heartRate,
        randomGlucose: parsedFields.randomGlucose,
        raw: rawFields,
        fieldStatus,
        valid: isValid,
        fieldErrors
      };

      rows.push(record);
      bySeq[String(seqCounter)] = record;
    }

    if (rows.length === 0) {
      throw new Error("The uploaded Excel/CSV file contains header columns but zero patient rows.");
    }

    return {
      mode: "sequential",
      fileName: String(fileName || "uploaded.xlsx"),
      sheetName,
      uploadedAt: new Date().toISOString(),
      totalRows: rows.length,
      validCount,
      invalidCount,
      duplicateNumbers,
      missingColumns: [],
      rows,
      bySeq
    };
  }

  function generateTemplateWorkbookBytes(rowCount = 5) {
    const XLSX = globalScope.XLSX;
    if (!XLSX) throw new Error("SheetJS (XLSX) library is not loaded.");
    const sheetData = [
      [
        "Patient No.",
        "Height",
        "Weight",
        "Systolic BP",
        "Diastolic BP",
        "Heart Rate",
        "Random Blood Sugar"
      ]
    ];
    for (let i = 1; i <= Math.max(1, rowCount); i++) {
      sheetData.push([`Patient ${i}`, "", "", "", "", "", ""]);
    }
    const ws = XLSX.utils.aoa_to_sheet(sheetData);
    ws["!cols"] = [
      { wch: 14 },
      { wch: 10 },
      { wch: 10 },
      { wch: 13 },
      { wch: 13 },
      { wch: 12 },
      { wch: 20 }
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "NCD_Patients");
    return XLSX.write(wb, { bookType: "xlsx", type: "array" });
  }

  const api = {
    REQUIRED_COLUMNS,
    parseWorkbookBuffer,
    validateNumericCell,
    generateTemplateWorkbookBytes
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  globalScope.NandExcelParser = api;
})(typeof window !== "undefined" ? window : globalThis);
