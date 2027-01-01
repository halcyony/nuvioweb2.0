(function installNuvioBootGuard(window, document) {
  "use strict";

  if (window.NuvioBootGuard) return;

  // This file was boot-guard.js until January 2027. An old worker answers that
  // name from its saved files; it has never heard of this one, so a phone stuck
  // on mixed-up files gets it from the server, and with it the way out below.

  // Functions that older TV browsers (Chromium 68 to 85) do not have and the app
  // uses. This file runs before the app, which is why they are filled in here.
  if (typeof window.globalThis === "undefined") window.globalThis = window;
  function addMissing(target, name, value) {
    if (target && !target[name]) {
      Object.defineProperty(target, name, { configurable: true, writable: true, value: value });
    }
  }
  addMissing(Object, "fromEntries", function fromEntries(entries) {
    var result = {};
    Array.from(entries).forEach(function (entry) { result[entry[0]] = entry[1]; });
    return result;
  });
  addMissing(Array.prototype, "flat", function flat(depth) {
    var levels = depth === undefined ? 1 : depth;
    return this.reduce(function (all, item) {
      return all.concat(Array.isArray(item) && levels > 0 ? item.flat(levels - 1) : [item]);
    }, []);
  });
  addMissing(Array.prototype, "flatMap", function flatMap(callback, thisArg) {
    return this.map(callback, thisArg).flat(1);
  });
  addMissing(String.prototype, "replaceAll", function replaceAll(search, replacement) {
    if (search instanceof RegExp) return this.replace(search, replacement);
    var pattern = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return this.replace(new RegExp(pattern, "g"), replacement);
  });
  addMissing(window.Promise, "allSettled", function allSettled(promises) {
    return Promise.all(Array.from(promises, function (promise) {
      return Promise.resolve(promise).then(
        function (value) { return { status: "fulfilled", value: value }; },
        function (reason) { return { status: "rejected", reason: reason }; }
      );
    }));
  });
  [window.Element, window.DocumentFragment].forEach(function (type) {
    addMissing(type && type.prototype, "replaceChildren", function replaceChildren() {
      while (this.firstChild) this.removeChild(this.firstChild);
      if (arguments.length) this.append.apply(this, arguments);
    });
  });

  var OVERLAY_ID = "nuvio-boot-error";
  var active = true;
  var lastStage = "Loading startup files";

  // Once the saved files of two versions are mixed, loading the page again gives
  // the same mixture. So a start that failed moves on to the new worker if one is
  // waiting, and otherwise throws the saved app files away, but only after the
  // server has answered: without a connection they are all there is. Sign-in,
  // settings and progress are kept elsewhere and stay.
  var RELOAD_KEY = "nuvioBootReloadedAt";
  var recovering = false;

  function wait(milliseconds) {
    return new Promise(function (resolve) { window.setTimeout(resolve, milliseconds); });
  }

  function dropSavedApp(registration) {
    return window.fetch("version.txt?boot=" + Date.now(), { cache: "no-store" }).then(function (response) {
      if (!response.ok) return null;
      return Promise.all([
        registration ? registration.unregister() : null,
        window.caches ? window.caches.keys().then(function (keys) {
          return Promise.all(keys
            .filter(function (key) { return key.indexOf("nuvio-app-shell-") === 0; })
            .map(function (key) { return window.caches.delete(key); }));
        }) : null
      ]);
    });
  }

  function useWaitingWorker(registration) {
    var workers = navigator.serviceWorker;
    return new Promise(function (resolve) {
      workers.addEventListener("controllerchange", resolve);
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
    });
  }

  function recover() {
    if (recovering) return;
    recovering = true;
    var workers = navigator.serviceWorker;
    var work = Promise.resolve(workers ? workers.getRegistration() : null).then(function (registration) {
      return registration && registration.waiting ? useWaitingWorker(registration) : dropSavedApp(registration);
    }).catch(function () {});
    // Whatever hangs, the page is loaded again.
    Promise.race([work, wait(6000)]).then(function () { window.location.reload(); });
  }

  // By itself once a minute at most, and only where that can be noted down, so
  // it cannot go round in circles. After that the person presses Retry.
  function recoverOnce() {
    try {
      var last = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0);
      if (Date.now() - last < 60000) return false;
      window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {
      return false;
    }
    wait(800).then(recover);
    return true;
  }

  // Which file it was. The page only hears that "the app" failed, which is also
  // what it hears when one of its many parts is missing.
  function findMissing(source, show) {
    var worker = navigator.serviceWorker && navigator.serviceWorker.controller ? "yes" : "no";
    function ask(url) {
      return window.fetch(url).then(
        function (response) { return response.ok ? response : Promise.reject(new Error("HTTP " + response.status)); }
      );
    }
    function failed(url) {
      return function (error) { return url.split("/").pop() + " (" + ((error && error.message) || "no answer") + ")"; };
    }
    ask(source).then(function (response) { return response.text(); }).then(function (code) {
      var parts = (code.match(/["']\.\/chunks\/[^"']+\.js["']/g) || []).map(function (part) { return part.slice(3, -1); });
      return Promise.all(parts.map(function (part) {
        return ask(part).then(function () { return ""; }, failed(part));
      })).then(function (results) {
        var missing = results.filter(Boolean);
        return missing.length ? "missing " + missing.slice(0, 3).join(", ") + (missing.length > 3 ? " and " + (missing.length - 3) + " more" : "") : "all " + parts.length + " parts answer now";
      });
    }, failed(source)).then(function (result) {
      show("Saved files in use: " + worker + "\nCheck: " + result);
    }).catch(function () {});
  }

  function text(value) {
    return value === undefined || value === null || value === "" ? "Unavailable" : String(value);
  }

  function removeOverlay() {
    var overlay = document.getElementById(OVERLAY_ID);
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }

  function showError(message, details, code) {
    if (!active || !document.body) return;
    removeOverlay();

    var overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute("role", "alert");
    overlay.style.cssText =
      "position:fixed;z-index:2147483647;inset:0;box-sizing:border-box;background:#0d0d0d;" +
      "color:#f5f5f5;font-family:Arial,sans-serif;display:flex;align-items:center;" +
      "justify-content:center;padding:32px;";

    var card = document.createElement("div");
    card.style.cssText = "width:100%;max-width:760px;text-align:center;";
    var title = document.createElement("div");
    title.style.cssText = "font-size:clamp(28px,5vw,44px);line-height:1.15;font-weight:700;margin-bottom:22px;";
    title.textContent = "Nuvio could not start";
    var description = document.createElement("div");
    description.style.cssText = "font-size:18px;line-height:1.45;color:#c9c9c9;margin:0 auto 24px;";
    description.textContent = text(message);
    var diagnostic = document.createElement("div");
    diagnostic.style.cssText =
      "box-sizing:border-box;text-align:left;white-space:pre-wrap;word-break:break-word;" +
      "font-family:monospace;font-size:14px;line-height:1.45;color:#ddd;background:#181818;" +
      "border:1px solid #343434;border-radius:14px;padding:18px;margin:0 auto 24px;";
    diagnostic.textContent = "Code: " + text(code || "BOOT-ERROR") + "\nStage: " + text(lastStage) + "\nDetails: " + text(details);
    var retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.style.cssText = "min-width:140px;padding:12px 24px;border:0;border-radius:10px;background:#fff;color:#111;font-size:16px;font-weight:700;";
    retry.onclick = function retryBoot() {
      retry.textContent = "Trying again…";
      recover();
    };

    card.appendChild(title);
    card.appendChild(description);
    card.appendChild(diagnostic);
    card.appendChild(retry);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    try { retry.focus(); } catch {}
    if (code === "BOOT-ASSET" && window.fetch) {
      findMissing(details, function (found) { diagnostic.textContent += "\n" + found; });
    }
  }

  function formatRuntimeError(message, source, line, column, error) {
    var parts = [];
    var errorText = error && (error.stack || error.message);
    if (errorText) parts.push(String(errorText));
    else if (message) parts.push(String(message));
    if (source) parts.push(String(source) + ":" + Number(line || 0) + ":" + Number(column || 0));
    return parts.join("\n");
  }

  window.NuvioBootGuard = {
    stage: function stage(name) { if (active && name) lastStage = String(name); },
    fail: function fail(message, details, code) { showError(message, details, code); },
    scriptFailed: function scriptFailed(source) { if (active && recoverOnce()) return; showError("A required startup file could not be loaded.", text(source), "BOOT-ASSET"); },
    ready: function ready() { active = false; removeOverlay(); },
    loadScript: function loadScript(source) {
      var script = document.createElement("script");
      script.async = false;
      script.defer = false;
      script.src = source;
      script.onerror = function handleStartupScriptError() { window.NuvioBootGuard.scriptFailed(source); };
      window.NuvioBootGuard.stage("Loading " + source);
      document.body.appendChild(script);
    },
    isActive: function isActive() { return active; }
  };

  var previousOnError = window.onerror;
  window.onerror = function onBootError(message, source, line, column, error) {
    if (active) showError("Something went wrong while the application was starting.", formatRuntimeError(message, source, line, column, error), "BOOT-RUNTIME");
    return typeof previousOnError === "function" ? previousOnError.apply(window, arguments) : false;
  };

  // The CSP allows no inline script, so the startup checks that used to sit in
  // index.html (a `nomodule` script and an `onerror` attribute) live here.
  // A <script> that fails to load fires `error` on itself without bubbling;
  // capture on window still sees it.
  window.addEventListener("error", function onStartupAssetError(event) {
    var target = event && event.target;
    if (!active || !target || target === window || target.tagName !== "SCRIPT") return;
    if (!target.hasAttribute("data-boot-required")) return;
    window.NuvioBootGuard.scriptFailed(target.src);
  }, true);

  // Same test a `nomodule` script made: browsers without ES modules never run
  // the app bundle, so say so instead of showing a blank page.
  var scriptProto = window.HTMLScriptElement && window.HTMLScriptElement.prototype;
  if (!scriptProto || !("noModule" in scriptProto)) {
    var reportOldBrowser = function reportOldBrowser() {
      window.NuvioBootGuard.fail(
        "This browser is too old for Nuvio. Use Chrome or Edge 100+, or Safari 15+.",
        navigator.userAgent,
        "BOOT-BROWSER"
      );
    };
    if (document.body) reportOldBrowser();
    else document.addEventListener("DOMContentLoaded", reportOldBrowser);
  }

  // Unhandled promise rejections are not fatal here. Plenty of them during boot
  // are a sync or network call failing offline, which the app recovers from;
  // a blank "could not start" screen for those hid a working app. Startup
  // files that fail to load still fail through scriptFailed/loadScript.
})(window, document);
