/**
 * QR scanner for the Setup Codes panel.
 *
 * Three ways to read a code, tried in this order:
 *
 * 1. The Home Assistant companion app's own scanner, when the app offers one
 *    (`hasBarCodeScanner` on the external bus). Same scanner Home Assistant
 *    uses when you add a Matter device from the app.
 * 2. The live camera in the browser (`getUserMedia`). Needs HTTPS (or
 *    localhost); browsers block the camera on plain-HTTP pages.
 * 3. A photo or screenshot of the code, picked or taken with the file
 *    picker. Works everywhere, also over plain HTTP.
 *
 * Frames and photos are decoded with the browser's BarcodeDetector when it
 * supports QR codes, otherwise with jsQR (loaded on demand). Nothing leaves
 * the browser.
 *
 * API: window.SetupCodesScanner.scan({ host, hass, title, description,
 * validate, loadDecoder }) resolves with the scanned text, or null when the
 * user cancels. `validate(text)` returns an error message to keep scanning, or
 * a falsy value to accept the code.
 */
(function (global) {
  "use strict";

  const MAX_FRAME_EDGE = 960;
  const MAX_PHOTO_EDGE = 2000;
  const STYLE_ID = "setup-codes-scanner-style";

  let detectorPromise;

  /** BarcodeDetector limited to QR codes, or null when unsupported. */
  function nativeDetector() {
    if (!detectorPromise) {
      detectorPromise = (async () => {
        const Detector = global.BarcodeDetector;
        if (typeof Detector !== "function") {
          return null;
        }
        try {
          const formats = await Detector.getSupportedFormats();
          if (!formats.includes("qr_code")) {
            return null;
          }
          return new Detector({ formats: ["qr_code"] });
        } catch (_err) {
          return null;
        }
      })();
    }
    return detectorPromise;
  }

  function scaledSize(width, height, maxEdge) {
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  }

  /**
   * Decode QR codes from a video/image/bitmap source. Returns every text
   * found (BarcodeDetector can see several at once; jsQR returns one).
   */
  async function decodeSource(source, width, height, maxEdge, loadDecoder, canvas) {
    const detector = await nativeDetector();
    if (detector) {
      try {
        const codes = await detector.detect(source);
        return codes.map((code) => code.rawValue).filter(Boolean);
      } catch (_err) {
        /* fall through to jsQR */
      }
    }
    const jsQR = await loadDecoder();
    const size = scaledSize(width, height, maxEdge);
    const target = canvas || document.createElement("canvas");
    target.width = size.width;
    target.height = size.height;
    const ctx = target.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, size.width, size.height);
    const image = ctx.getImageData(0, 0, size.width, size.height);
    const found = jsQR(image.data, size.width, size.height, {
      inversionAttempts: "attemptBoth",
    });
    return found && found.data ? [found.data] : [];
  }

  async function decodeFile(file, loadDecoder) {
    let source;
    let width;
    let height;
    if (typeof global.createImageBitmap === "function") {
      source = await global.createImageBitmap(file);
      width = source.width;
      height = source.height;
    } else {
      const url = URL.createObjectURL(file);
      try {
        source = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error("Could not read the image"));
          img.src = url;
        });
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      width = source.naturalWidth;
      height = source.naturalHeight;
    }
    try {
      // A sticker photographed from a distance is small in a large photo, so
      // try full detail first and a smaller copy second (jsQR copes better
      // with a code that is not huge in pixels).
      for (const edge of [MAX_PHOTO_EDGE, 1000]) {
        const texts = await decodeSource(source, width, height, edge, loadDecoder);
        if (texts.length) {
          return texts;
        }
      }
      return [];
    } finally {
      if (source && typeof source.close === "function") {
        source.close();
      }
    }
  }

  function injectStyles(host) {
    const root = host.getRootNode ? host.getRootNode() : document;
    const scope = root && root.querySelector ? root : document;
    if (scope.querySelector(`#${STYLE_ID}`)) {
      return;
    }
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .setup-codes-scanner-overlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        z-index: 1001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .setup-codes-scanner {
        background: var(--card-background-color, var(--primary-background-color));
        color: var(--primary-text-color);
        border-radius: var(--ha-card-border-radius, 12px);
        box-shadow: var(--ha-card-box-shadow, 0 8px 32px rgba(0,0,0,.3));
        width: 100%;
        max-width: 460px;
        max-height: calc(100vh - 32px);
        overflow-y: auto;
        padding: 20px 24px 16px;
        box-sizing: border-box;
      }
      .setup-codes-scanner h2 {
        margin: 0 0 8px;
        font-size: var(--ha-font-size-xl, 1.25rem);
        font-weight: var(--ha-font-weight-medium, 500);
      }
      .setup-codes-scanner p {
        margin: 0 0 12px;
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color);
      }
      .setup-codes-scanner-view {
        position: relative;
        background: #000;
        border-radius: 12px;
        overflow: hidden;
        aspect-ratio: 1 / 1;
        margin: 0 0 12px;
      }
      .setup-codes-scanner-view[hidden] {
        display: none;
      }
      .setup-codes-scanner-view video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .setup-codes-scanner-view::after {
        content: "";
        position: absolute;
        inset: 18%;
        border: 3px solid rgba(255, 255, 255, 0.85);
        border-radius: 16px;
        box-shadow: 0 0 0 999px rgba(0, 0, 0, 0.25);
        pointer-events: none;
      }
      .setup-codes-scanner-status {
        min-height: 1.2em;
        margin: 0 0 12px;
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color);
      }
      .setup-codes-scanner-status.error {
        color: var(--error-color, #db4437);
      }
      .setup-codes-scanner-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }
      .setup-codes-scanner-actions select {
        font: inherit;
        color: var(--primary-text-color);
        background: var(--input-fill-color, var(--card-background-color));
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        padding: 6px 8px;
        margin-right: auto;
        max-width: 100%;
      }
      .setup-codes-scanner-actions select[hidden] {
        display: none;
      }
      .setup-codes-scanner-actions button {
        font: inherit;
        border: none;
        border-radius: 8px;
        padding: 8px 14px;
        cursor: pointer;
        background: var(--secondary-background-color, var(--divider-color));
        color: var(--primary-text-color);
      }
      .setup-codes-scanner-actions button.primary {
        background: var(--primary-color);
        color: var(--text-primary-color, #fff);
      }
    `;
    if (scope === document) {
      document.head.append(style);
    } else {
      scope.append(style);
    }
  }

  /** Companion app scanner. Resolves with text, null (cancel) or "fallback". */
  function scanWithApp(external, options) {
    return new Promise((resolve) => {
      const originalReceive = external.receiveMessage;
      let finished = false;

      const finish = (result, closeScanner) => {
        if (finished) {
          return;
        }
        finished = true;
        external.receiveMessage = originalReceive;
        if (closeScanner) {
          external.fireMessage({ type: "bar_code/close" });
        }
        resolve(result);
      };

      // The frontend routes scan results to its own internal listeners only,
      // so watch the bus here and still pass every message on unchanged
      // (Home Assistant acknowledges it to the app as usual).
      external.receiveMessage = function (msg) {
        try {
          if (msg && msg.type === "command" && msg.command === "bar_code/scan_result") {
            const payload = msg.payload || {};
            if (payload.format && payload.format !== "qr_code") {
              external.fireMessage({
                type: "bar_code/notify",
                payload: { message: "That is not a QR code. Scan the QR code." },
              });
            } else {
              const text = String(payload.rawValue || "").trim();
              const problem = options.validate ? options.validate(text) : null;
              if (problem) {
                external.fireMessage({
                  type: "bar_code/notify",
                  payload: { message: problem },
                });
              } else {
                finish(text, true);
              }
            }
          } else if (msg && msg.type === "command" && msg.command === "bar_code/aborted") {
            const reason = msg.payload && msg.payload.reason;
            finish(reason === "alternative_options" ? "fallback" : null, false);
          }
        } catch (_err) {
          /* never break the app bus */
        }
        return originalReceive.call(this, msg);
      };

      external.fireMessage({
        type: "bar_code/scan",
        payload: {
          title: options.title,
          description: options.description,
          alternative_option_label: "Use a photo or the browser camera",
        },
      });
    });
  }

  /** In-page scanner: live camera when allowed, photo picker always. */
  function scanInPage(options) {
    const host = options.host;
    injectStyles(host);
    return new Promise((resolve) => {
      let stream = null;
      let running = false;
      let closed = false;
      let busy = false;
      let lastProblem = "";
      const canvas = document.createElement("canvas");

      const overlay = document.createElement("div");
      overlay.className = "setup-codes-scanner-overlay";
      const box = document.createElement("div");
      box.className = "setup-codes-scanner";
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");

      const title = document.createElement("h2");
      title.textContent = options.title;
      const hint = document.createElement("p");
      hint.textContent = options.description;

      const view = document.createElement("div");
      view.className = "setup-codes-scanner-view";
      view.hidden = true;
      const video = document.createElement("video");
      video.setAttribute("playsinline", "");
      video.muted = true;
      video.autoplay = true;
      view.append(video);

      const status = document.createElement("div");
      status.className = "setup-codes-scanner-status";
      status.setAttribute("aria-live", "polite");

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "image/*";
      fileInput.hidden = true;

      const actions = document.createElement("div");
      actions.className = "setup-codes-scanner-actions";
      const cameraSelect = document.createElement("select");
      cameraSelect.hidden = true;
      cameraSelect.setAttribute("aria-label", "Camera");
      const photo = document.createElement("button");
      photo.type = "button";
      photo.textContent = "Photo / image";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "primary";
      cancel.textContent = "Cancel";
      actions.append(cameraSelect, photo, cancel);

      box.append(title, hint, view, status, fileInput, actions);
      overlay.append(box);
      host.append(overlay);

      const setStatus = (text, isError) => {
        status.textContent = text || "";
        status.classList.toggle("error", Boolean(isError));
      };

      const stopCamera = () => {
        running = false;
        if (stream) {
          stream.getTracks().forEach((track) => track.stop());
          stream = null;
        }
        video.srcObject = null;
      };

      const done = (result) => {
        if (closed) {
          return;
        }
        closed = true;
        stopCamera();
        document.removeEventListener("keydown", onKey, true);
        overlay.remove();
        resolve(result);
      };

      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          done(null);
        }
      };
      document.addEventListener("keydown", onKey, true);

      // Returns true when one of the texts was accepted.
      const consider = (texts, fromPhoto) => {
        for (const raw of texts) {
          const text = String(raw || "").trim();
          const problem = options.validate ? options.validate(text) : null;
          if (!problem) {
            done(text);
            return true;
          }
          if (problem !== lastProblem || fromPhoto) {
            lastProblem = problem;
            setStatus(problem, true);
          }
        }
        return false;
      };

      const tick = async () => {
        if (!running || closed) {
          return;
        }
        if (!busy && video.readyState >= 2 && video.videoWidth) {
          busy = true;
          try {
            const texts = await decodeSource(
              video,
              video.videoWidth,
              video.videoHeight,
              MAX_FRAME_EDGE,
              options.loadDecoder,
              canvas
            );
            if (consider(texts, false)) {
              return;
            }
          } catch (_err) {
            /* keep scanning */
          } finally {
            busy = false;
          }
        }
        // ~6 decodes a second is plenty and keeps phones cool.
        setTimeout(() => requestAnimationFrame(tick), 150);
      };

      const startCamera = async (deviceId) => {
        stopCamera();
        const constraints = {
          audio: false,
          video: deviceId
            ? { deviceId: { exact: deviceId } }
            : {
                facingMode: { ideal: "environment" },
                width: { ideal: 1280 },
                height: { ideal: 1280 },
              },
        };
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          view.hidden = true;
          const name = err && err.name;
          if (name === "NotAllowedError" || name === "SecurityError") {
            setStatus(
              "Camera access was blocked. Allow the camera for Home Assistant, or use a photo of the code.",
              true
            );
          } else if (name === "NotFoundError" || name === "OverconstrainedError") {
            setStatus("No camera found. Use a photo of the code instead.", true);
          } else {
            setStatus("Could not start the camera. Use a photo of the code instead.", true);
          }
          return;
        }
        if (closed) {
          stopCamera();
          return;
        }
        video.srcObject = stream;
        view.hidden = false;
        try {
          await video.play();
        } catch (_err) {
          /* autoplay rules; the muted inline video normally plays */
        }
        setStatus("Point the camera at the QR code.");
        running = true;
        void tick();
        void listCameras(stream);
      };

      const listCameras = async (activeStream) => {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const cams = devices.filter((d) => d.kind === "videoinput");
          if (cams.length < 2 || closed) {
            return;
          }
          const activeId =
            activeStream &&
            activeStream.getVideoTracks()[0] &&
            activeStream.getVideoTracks()[0].getSettings().deviceId;
          cameraSelect.textContent = "";
          cams.forEach((cam, index) => {
            const option = document.createElement("option");
            option.value = cam.deviceId;
            option.textContent = cam.label || `Camera ${index + 1}`;
            cameraSelect.append(option);
          });
          if (activeId) {
            cameraSelect.value = activeId;
          }
          cameraSelect.hidden = false;
        } catch (_err) {
          /* the picker is optional */
        }
      };

      cameraSelect.addEventListener("change", () => {
        lastProblem = "";
        void startCamera(cameraSelect.value);
      });

      photo.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = "";
        if (!file) {
          return;
        }
        const wasRunning = running;
        running = false;
        setStatus("Reading the image…");
        try {
          const texts = await decodeFile(file, options.loadDecoder);
          if (!texts.length) {
            setStatus(
              "No QR code found in that image. Try a sharper, closer photo with the whole code in view.",
              true
            );
          } else if (consider(texts, true)) {
            return;
          }
        } catch (_err) {
          setStatus("Could not read that image.", true);
        }
        if (wasRunning && stream && !closed) {
          running = true;
          void tick();
        }
      });

      cancel.addEventListener("click", () => done(null));
      overlay.addEventListener("click", (ev) => {
        if (ev.target === overlay) {
          done(null);
        }
      });

      const canUseCamera =
        global.isSecureContext &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === "function";
      if (canUseCamera) {
        setStatus("Starting the camera…");
        void startCamera();
      } else {
        setStatus(
          global.isSecureContext
            ? "This browser has no camera access. Take or choose a photo of the code."
            : "The live camera needs Home Assistant over HTTPS. Take or choose a photo of the code instead."
        );
      }
      cancel.focus();
    });
  }

  async function scan(options) {
    const external =
      options.hass && options.hass.auth && options.hass.auth.external;
    if (
      external &&
      external.config &&
      external.config.hasBarCodeScanner &&
      typeof external.receiveMessage === "function" &&
      typeof external.fireMessage === "function"
    ) {
      const result = await scanWithApp(external, options);
      if (result !== "fallback") {
        return result;
      }
    }
    return scanInPage(options);
  }

  global.SetupCodesScanner = { scan, decodeFile };
})(window);
