/* ============================================================================
 * NAND NCD Automation — MAIN World Bridge (Native Dialog + Angular/Widget Sync)
 *
 * Runs in Chrome MV3 MAIN world on authorized eKavach portal pages:
 * 1. Safely intercepts native window.confirm() ONLY when explicitly armed by
 *    content.js for a verified, in-flight Excel-mapped submission matching an
 *    approved confirmation phrase (existing behavior preserved 100%).
 * 2. Provides read-only MAIN-world AngularJS / jQuery / Chosen / Select2 form
 *    control inspection (NAND_NG_INSPECT) and genuine UI + Angular-supported
 *    selection & change-detection sync (NAND_NG_SELECT_OPTION) strictly for
 *    existing enabled dropdown options.
 *
 * Strict Safety Rules:
 * - Never manually removes ng-invalid / ng-invalid-required CSS classes.
 * - Never force-enables or clicks disabled controls or disabled options.
 * - Never invents values; only selects an existing enabled portal option.
 * - Only accepts same-window messages from "nand-ekavach-content".
 * ============================================================================ */

(function () {
  /* --------------------------------------------------------------------------
   * Part 1: Safe Native window.confirm() Bridge (Installed Once)
   * -------------------------------------------------------------------------- */
  if (!window.__NAND_NATIVE_DIALOG_BRIDGE_INSTALLED__) {
    window.__NAND_NATIVE_DIALOG_BRIDGE_INSTALLED__ = true;

    const origConfirm = typeof window.confirm === "function" ? window.confirm.bind(window) : null;
    if (origConfirm) {
      const BLOCKED_NATIVE_REGEX =
        /\b(delete|remove|discard|cancel screening|logout|log out|sign out|exit without|mismatch|wrong patient|contradict|duplicate|already screened|refer|referral|referred|suspect|suspected|positive|cancer|malignan|biopsy|emergency|critical|high risk|pregnant|pregnancy|died|death|deceased|re-?open|overwrite existing)\b/i;

      let armedContext = null;

      function normalizeMsg(raw) {
        return String(raw || "")
          .replace(/\s+/g, " ")
          .trim();
      }

      function matchesApprovedPolicy(message, ctx) {
        const clean = normalizeMsg(message);
        if (!clean) return { ok: false, reason: "Empty native confirm message" };
        if (BLOCKED_NATIVE_REGEX.test(clean)) {
          return { ok: false, reason: "Native confirm contains clinical/destructive/ambiguous term" };
        }
        const lower = clean.toLowerCase();
        const patterns = Array.isArray(ctx?.approvedPatterns) ? ctx.approvedPatterns : [];
        const matched = patterns.find((p) => {
          const needle = normalizeMsg(p).toLowerCase();
          return needle.length >= 4 && lower.includes(needle);
        });
        if (!matched) {
          return { ok: false, reason: "Native confirm message did not match any approved routine confirmation pattern" };
        }
        return { ok: true, matchedPattern: matched };
      }

      window.addEventListener("message", (event) => {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== "nand-ekavach-content") return;

        if (data.type === "ARM_NATIVE_CONFIRM") {
          armedContext = {
            token: String(data.token || ""),
            expiresAt: Number(data.expiresAt) || Date.now() + 10000,
            section: String(data.section || ""),
            patientLabel: String(data.patientLabel || ""),
            approvedPatterns: Array.isArray(data.approvedPatterns) ? data.approvedPatterns : [],
            consumed: false
          };
        } else if (data.type === "DISARM_NATIVE_CONFIRM") {
          if (!data.token || (armedContext && armedContext.token === data.token)) {
            armedContext = null;
          }
        }
      });

      window.confirm = function (message) {
        const now = Date.now();
        const ctx = armedContext;
        if (ctx && !ctx.consumed && now <= ctx.expiresAt) {
          const cleanMessage = normalizeMsg(message);
          const verdict = matchesApprovedPolicy(cleanMessage, ctx);
          ctx.consumed = true;
          armedContext = null;

          if (verdict.ok) {
            try {
              window.postMessage(
                {
                  source: "nand-ekavach-bridge",
                  type: "NATIVE_CONFIRM_RESULT",
                  token: ctx.token,
                  approved: true,
                  message: cleanMessage,
                  matchedPattern: verdict.matchedPattern,
                  reason: `Auto-approved native confirm matching "${verdict.matchedPattern}"`
                },
                window.location.origin
              );
            } catch (_) {}
            return true;
          }

          try {
            window.postMessage(
              {
                source: "nand-ekavach-bridge",
                type: "NATIVE_CONFIRM_RESULT",
                token: ctx.token,
                approved: false,
                message: cleanMessage,
                reason: verdict.reason
              },
              window.location.origin
            );
          } catch (_) {}
        }

        return origConfirm(message);
      };
    }
  }

  /* --------------------------------------------------------------------------
   * Part 2: MAIN-World AngularJS / jQuery / Chosen / Select2 Bridge (v1.8.5)
   * -------------------------------------------------------------------------- */
  const ANGULAR_BRIDGE_VERSION = "1.8.5";
  if (window.__NAND_ANGULAR_BRIDGE_VERSION__ === ANGULAR_BRIDGE_VERSION) return;
  window.__NAND_ANGULAR_BRIDGE_VERSION__ = ANGULAR_BRIDGE_VERSION;

  function normText(raw) {
    return String(raw || "")
      .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isPlaceholder(txt) {
    const clean = normText(txt).toLowerCase();
    if (!clean) return true;
    return /^(?:select|select\s+one|select\s+option|please\s+select|--\s*select\s*--|choose|--\s*choose\s*--|none|--)$/.test(clean);
  }

  function optionTextMatches(actualText, desiredText, exactOnly) {
    const a = normText(actualText).toLowerCase();
    const d = normText(desiredText).toLowerCase();
    if (!a || !d) return false;
    if (a === d) return true;
    if (exactOnly) return false;
    return a.includes(d) || d.includes(a);
  }

  function safeSummarizeVal(val) {
    if (val === undefined) return "";
    if (val === null) return "";
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      return String(val);
    }
    if (typeof val === "object") {
      return String(val.name || val.label || val.title || val.value || val.id || "[object]");
    }
    return String(val);
  }

  function getJQuery() {
    if (typeof window.jQuery === "function") return window.jQuery;
    if (typeof window.$ === "function" && window.$.fn) return window.$;
    return null;
  }

  function getNgControllers(el) {
    if (!el || !window.angular || typeof window.angular.element !== "function") {
      return { hasAngularJS: false, $el: null, ngModel: null, ngForm: null, $scope: null };
    }
    try {
      const $el = window.angular.element(el);
      const ngModel = typeof $el.controller === "function" ? $el.controller("ngModel") : null;
      const ngForm = typeof $el.controller === "function" ? $el.controller("form") : null;
      const $scope =
        (typeof $el.scope === "function" ? $el.scope() : null) ||
        (typeof $el.isolateScope === "function" ? $el.isolateScope() : null) ||
        null;
      return { hasAngularJS: true, $el, ngModel, ngForm, $scope };
    } catch (_) {
      return { hasAngularJS: true, $el: null, ngModel: null, ngForm: null, $scope: null };
    }
  }

  function getNgInvalidClassList(el) {
    if (!el || !el.classList) return [];
    return Array.from(el.classList).filter((c) => /^ng-invalid(?:-.+)?$/i.test(c));
  }

  function readElementInspection(el) {
    if (!el || !el.isConnected) {
      return { found: false };
    }
    const $jq = getJQuery();
    const ng = getNgControllers(el);
    const ngModel = ng.ngModel;
    const ngForm = ng.ngForm;
    const isSelect = String(el.tagName || "").toUpperCase() === "SELECT";
    const options = isSelect
      ? Array.from(el.options || []).map((o, idx) => ({
          index: idx,
          value: String(o.value ?? ""),
          text: normText(o.textContent),
          disabled: Boolean(o.disabled),
          selected: Boolean(o.selected)
        }))
      : [];
    const selOpt = isSelect
      ? (el.selectedIndex >= 0 ? options[el.selectedIndex] : null) || options.find((o) => o.selected) || null
      : null;

    let hasChosen = false;
    let hasSelect2 = false;
    if ($jq) {
      try {
        hasChosen = Boolean($jq(el).data("chosen"));
        hasSelect2 = Boolean($jq(el).data("select2") || $jq(el).hasClass("select2-hidden-accessible"));
      } catch (_) {}
    }

    const ngModelErrors =
      ngModel && ngModel.$error
        ? Object.keys(ngModel.$error).filter((k) => Boolean(ngModel.$error[k]))
        : [];
    const ngInvalidClasses = getNgInvalidClassList(el);

    return {
      found: true,
      tagName: String(el.tagName || "").toUpperCase(),
      id: el.getAttribute?.("id") || "",
      name: el.getAttribute?.("name") || "",
      ngModelAttr: el.getAttribute?.("ng-model") || "",
      formControlName: el.getAttribute?.("formcontrolname") || "",
      disabled: Boolean(el.disabled || el.getAttribute?.("aria-disabled") === "true"),
      hasAngularJS: ng.hasAngularJS,
      hasJQuery: Boolean($jq),
      hasChosen,
      hasSelect2,
      hasNgModel: Boolean(ngModel),
      ngModelValid: ngModel ? Boolean(ngModel.$valid) : null,
      ngModelInvalid: ngModel ? Boolean(ngModel.$invalid) : null,
      ngModelRequiredError: ngModel ? Boolean(ngModel.$error?.required) : null,
      ngModelErrors,
      ngModelDirty: ngModel ? Boolean(ngModel.$dirty) : null,
      ngModelTouched: ngModel ? Boolean(ngModel.$touched) : null,
      ngModelViewValue: ngModel ? safeSummarizeVal(ngModel.$viewValue) : "",
      ngModelModelValue: ngModel ? safeSummarizeVal(ngModel.$modelValue) : "",
      ngFormName: ngForm ? String(ngForm.$name || "") : "",
      ngFormInvalid: ngForm ? Boolean(ngForm.$invalid) : null,
      selectedIndex: isSelect ? el.selectedIndex : -1,
      selectedValue: isSelect ? String(el.value ?? "") : "",
      selectedText: selOpt ? selOpt.text : "",
      optionsCount: options.filter((o) => o.text && !isPlaceholder(o.text) && !o.disabled).length,
      ngInvalidClasses
    };
  }

  function findBestEnabledOption(selectEl, desiredText, exactOnly) {
    const opts = Array.from(selectEl.options || []);
    let partialMatch = null;
    for (let i = 0; i < opts.length; i++) {
      const o = opts[i];
      if (o.disabled) continue;
      const txt = normText(o.textContent);
      if (!txt || isPlaceholder(txt)) continue;
      if (optionTextMatches(txt, desiredText, true)) {
        return { opt: o, index: i, text: txt, exact: true };
      }
      if (!exactOnly && !partialMatch && optionTextMatches(txt, desiredText, false)) {
        partialMatch = { opt: o, index: i, text: txt, exact: false };
      }
    }
    return partialMatch;
  }

  function runSafeAngularApply($scope, fn) {
    try {
      if ($scope && typeof $scope.$apply === "function") {
        const phase = $scope.$$phase || $scope.$root?.$$phase;
        if (phase === "$apply" || phase === "$digest") {
          if (typeof $scope.$evalAsync === "function") {
            $scope.$evalAsync(fn);
          } else {
            fn();
          }
        } else {
          $scope.$apply(fn);
        }
        return true;
      }
    } catch (_) {}
    try {
      fn();
    } catch (_) {}
    return false;
  }

  function isElementVisibleQuick(el) {
    if (!el || !el.isConnected) return false;
    try {
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (_) {
      return false;
    }
  }

  function performGenuineMainWorldSelect(el, desiredText, exactOnly, done) {
    if (!el || !el.isConnected) {
      done({ ok: false, code: "MISSING_FIELD", reason: "Target element is disconnected in MAIN world." });
      return;
    }

    const isSelect = String(el.tagName || "").toUpperCase() === "SELECT";
    if (!isSelect) {
      done({
        ok: false,
        code: "NOT_NATIVE_SELECT",
        reason: "Target element is not a <select>; use custom dropdown UI flow.",
        inspection: readElementInspection(el)
      });
      return;
    }

    if (el.disabled || el.getAttribute?.("aria-disabled") === "true") {
      done({
        ok: false,
        code: "FIELD_DISABLED",
        reason: "Health Infrastructure <select> is disabled on the portal.",
        inspection: readElementInspection(el)
      });
      return;
    }

    const match = findBestEnabledOption(el, desiredText, exactOnly);
    if (!match) {
      done({
        ok: false,
        code: "EXACT_OPTION_UNAVAILABLE",
        reason: `Option "${desiredText}" is not present as an enabled option in <select>.`,
        inspection: readElementInspection(el)
      });
      return;
    }

    const $jq = getJQuery();
    const ng = getNgControllers(el);
    const chosenInstance = $jq ? $jq(el).data("chosen") : null;
    const select2Instance = $jq ? $jq(el).data("select2") : null;

    // 1. If jQuery Chosen wraps this <select>, perform genuine Chosen UI open -> option mouseup first!
    if (chosenInstance && $jq) {
      try {
        const containerEl =
          (chosenInstance.container && chosenInstance.container[0]) ||
          (el.nextElementSibling && el.nextElementSibling.classList?.contains("chosen-container")
            ? el.nextElementSibling
            : null);
        if (containerEl && !containerEl.classList?.contains("chosen-disabled")) {
          if (!containerEl.classList.contains("chosen-with-drop")) {
            try {
              $jq(el).trigger("chosen:open");
            } catch (_) {}
            if (!containerEl.classList.contains("chosen-with-drop")) {
              const single = containerEl.querySelector(".chosen-single");
              if (single) {
                single.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
              }
            }
          }
          const resultItems = Array.from(containerEl.querySelectorAll(".chosen-results li.active-result"));
          const exactItem =
            resultItems.find((li) => optionTextMatches(li.textContent, desiredText, true)) ||
            (!exactOnly ? resultItems.find((li) => optionTextMatches(li.textContent, desiredText, false)) : null);
          if (exactItem) {
            exactItem.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
          }
        }
      } catch (_) {}
    }

    // 2. Ensure the exact existing enabled <option> is selected on the <select> and dispatch authentic change events
    try {
      if (isElementVisibleQuick(el)) {
        el.focus();
      }
    } catch (_) {}

    match.opt.selected = true;
    el.selectedIndex = match.index;
    if (el.value !== match.opt.value) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement?.prototype || {}, "value")?.set;
      if (setter) setter.call(el, match.opt.value);
      else el.value = match.opt.value;
    }

    // Standard DOM events (Angular 2+ / native listeners)
    try {
      el.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
    } catch (_) {}

    // jQuery / Select2 / Chosen change propagation (authentic library API — never touches ng-invalid classes!)
    if ($jq) {
      try {
        if (select2Instance) {
          $jq(el).val(match.opt.value).trigger("change");
          try {
            if (typeof $jq(el).select2 === "function") $jq(el).select2("close");
          } catch (_) {}
        } else {
          $jq(el).trigger("change");
        }
        if (chosenInstance) {
          $jq(el).trigger("chosen:updated");
          $jq(el).trigger("chosen:close");
        }
      } catch (_) {}
    }

    // AngularJS 1.x genuine selectDirective change handler & official ngModelController.$setViewValue sync
    if (ng.hasAngularJS && ng.$el) {
      try {
        ng.$el.triggerHandler("input");
        ng.$el.triggerHandler("change");
      } catch (_) {}

      const ngModel = ng.ngModel;
      if (ngModel) {
        const needsModelCommit =
          Boolean(ngModel.$invalid) ||
          Boolean(ngModel.$error?.required) ||
          safeSummarizeVal(ngModel.$viewValue) === "" ||
          String(ngModel.$viewValue ?? "") !== String(match.opt.value);

        if (needsModelCommit) {
          runSafeAngularApply(ng.$scope, () => {
            // Official AngularJS FormControl view-to-model pipeline (runs all real $parsers, $validators & ng-change)
            if (typeof ngModel.$setViewValue === "function") {
              ngModel.$setViewValue(match.opt.value, "change");
            }
            if (typeof ngModel.$commitViewValue === "function") {
              ngModel.$commitViewValue();
            }
            if (typeof ngModel.$validate === "function") {
              ngModel.$validate();
            }
            if (typeof ngModel.$setTouched === "function") {
              ngModel.$setTouched();
            }
            if (typeof ngModel.$render === "function") {
              ngModel.$render();
            }
          });
        }
      }

      try {
        ng.$el.triggerHandler("blur");
      } catch (_) {}
    }

    try {
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } catch (_) {}

    if (chosenInstance && $jq) {
      try {
        $jq(el).trigger("chosen:updated");
      } catch (_) {}
    }

    // Allow AngularJS $evalAsync / digest cycle a concise beat to complete before reading final validation state
    setTimeout(() => {
      const post = readElementInspection(el);
      const modelValid = post.hasNgModel
        ? Boolean(post.ngModelValid && !post.ngModelInvalid && !post.ngModelRequiredError)
        : true;
      const domValid = post.ngInvalidClasses.length === 0;
      const selectedMatches = optionTextMatches(post.selectedText, desiredText, exactOnly);
      done({
        ok: Boolean(post.found && selectedMatches && modelValid && domValid),
        selectedText: post.selectedText,
        selectedValue: post.selectedValue,
        inspection: post,
        reason: !selectedMatches
          ? `Selected text "${post.selectedText}" did not match "${desiredText}".`
          : !modelValid
          ? `Angular ngModel remains invalid (${post.ngModelErrors.join(", ") || "invalid"}) after selecting "${post.selectedText}".`
          : !domValid
          ? `DOM validation classes (${post.ngInvalidClasses.join(", ")}) did not clear after selecting "${post.selectedText}".`
          : ""
      });
    }, 16);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "nand-ekavach-content") return;

    if (data.type === "NAND_NG_INSPECT" && data.reqId && data.probeId) {
      const safeProbe = String(data.probeId).replace(/[^a-zA-Z0-9_-]/g, "");
      const el = safeProbe ? document.querySelector(`[data-nand-probe="${safeProbe}"]`) : null;
      const inspection = readElementInspection(el);
      try {
        window.postMessage(
          {
            source: "nand-ekavach-bridge",
            type: "NAND_NG_RESULT",
            reqId: data.reqId,
            ok: Boolean(inspection.found),
            inspection
          },
          window.location.origin
        );
      } catch (_) {}
      return;
    }

    if (data.type === "NAND_NG_SELECT_OPTION" && data.reqId && data.probeId) {
      const safeProbe = String(data.probeId).replace(/[^a-zA-Z0-9_-]/g, "");
      const el = safeProbe ? document.querySelector(`[data-nand-probe="${safeProbe}"]`) : null;
      performGenuineMainWorldSelect(el, String(data.desiredText || ""), Boolean(data.exactOnly), (result) => {
        try {
          window.postMessage(
            {
              source: "nand-ekavach-bridge",
              type: "NAND_NG_RESULT",
              reqId: data.reqId,
              ...result
            },
            window.location.origin
          );
        } catch (_) {}
      });
    }
  });
})();
