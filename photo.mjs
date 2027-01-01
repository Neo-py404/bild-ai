import { SUBJECTS } from "./photo-settings.mjs";

const form = document.querySelector("#photo-form");
const generate = document.querySelector("#photo-generate");
const cancel = document.querySelector("#photo-cancel");
const canvas = document.querySelector("#photo-image");
const status = document.querySelector("#photo-status");
const error = document.querySelector("#photo-error");
const progressPanel = document.querySelector("#photo-progress");
const progress = document.querySelector("#generation-progress");
const percent = document.querySelector("#generation-percent");

function updateProgress(value) {
  progress.value = Math.max(progress.value, Math.min(100, value));
  percent.textContent = `${Math.round(progress.value)} %`;
}
let worker;
let engine;
let workerSource;
const live = document.querySelector("#photo-live");
const code = document.querySelector("#process-code");
const codeBlock = document.querySelector("#process-code-block");
const codePhase = document.querySelector("#process-code-phase");
const sourceLink = document.querySelector("#process-source-link");

function clearLive() {
  live.hidden = true;
  canvas.hidden = true;
  document.querySelector("#photo-empty").hidden = false;
}

function showCode(source, phase, label) {
  const begin = `// phase: ${phase}\n`;
  const start = source.indexOf(begin);
  if (start === -1) return;
  const excerpt = source.slice(start + begin.length).split("// end phase")[0].trimEnd();
  const lines = excerpt.split("\n");
  const indentation = lines[0].match(/^ */)[0].length;
  code.textContent = lines.map(line => line.slice(indentation)).join("\n");
  codeBlock.hidden = false;
  codePhase.textContent = label;
}
const processDescription = document.querySelector("#process-description");
const references = document.querySelector("#process-references");
const referenceImage = document.querySelector("#reference-grid");
const referenceCaption = document.querySelector("#reference-caption");
const referenceCredit = document.querySelector("#reference-credit");
let reference;
let referenceIndex = 0;
let referenceTimer;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function showReferenceFrame() {
  referenceImage.style.left = `${-100 * (referenceIndex % 6)}%`;
  referenceImage.style.top = `${-100 * Math.floor(referenceIndex / 6)}%`;
}

function showReferences() {
  clearInterval(referenceTimer);
  references.hidden = !reference;
  if (references.hidden) return;
  const subject = reference;
  const asset = `${subject}-specialist`;
  const name = SUBJECTS[subject].name;
  referenceImage.alt = `Referenzfoto zum Motiv ${name}`;
  const imageUrl = new URL(`./references/${asset}.webp`, import.meta.url).href;
  if (referenceImage.src !== imageUrl) referenceImage.src = imageUrl;
  referenceCaption.textContent = `Beispielfotos zum Motiv ${name}`;
  referenceCredit.href = "https://github.com/clovaai/stargan-v2#animal-faces-hq-dataset-afhq";
  showReferenceFrame();
  if (!reducedMotion.matches) {
    referenceTimer = setInterval(() => {
      referenceIndex = (referenceIndex + 1) % 12;
      showReferenceFrame();
    }, 260);
  }
}

async function revealPortrait(pixels, active) {
  const full = document.createElement("canvas");
  full.width = full.height = 120;
  full.getContext("2d").putImageData(new ImageData(pixels, 120, 120), 0, 0);
  const blocks = [6, 10, 16, 24, 40, 64, 96, 120];
  const coarse = document.createElement("canvas");
  const view = live.getContext("2d");
  view.imageSmoothingEnabled = false;
  canvas.hidden = true;
  live.hidden = false;
  document.querySelector("#photo-empty").hidden = true;

  function displayStage(label) {
    live.setAttribute("aria-label", label);
    status.textContent = label;
    codePhase.textContent = label;
  }

  const gridSize = blocks[0];
  const tileSize = 120 / gridSize;
  const lastDiagonal = 2 * (gridSize - 1);
  coarse.width = coarse.height = gridSize;
  coarse.getContext("2d").drawImage(full, 0, 0, gridSize, gridSize);
  view.clearRect(0, 0, 120, 120);

  for (let diagonal = 0; diagonal <= lastDiagonal; diagonal++) {
    if (!active()) return false;
    view.save();
    view.beginPath();
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const distance = (gridSize - 1 - x) + (gridSize - 1 - y);
        if (distance === diagonal) view.rect(x * tileSize, y * tileSize, tileSize, tileSize);
      }
    }
    view.clip();
    view.drawImage(coarse, 0, 0, 120, 120);
    view.restore();
    updateProgress(66 + 16 * (diagonal + 1) / (lastDiagonal + 1));
    displayStage(`Bildaufbau · ${diagonal + 1} / ${lastDiagonal + 1} · ${gridSize} × ${gridSize}`);
    await new Promise(resolve => setTimeout(resolve, diagonal === lastDiagonal ? 600 : 140));
  }

  for (const [index, resolution] of blocks.slice(1).entries()) {
    if (!active()) return false;
    coarse.width = coarse.height = resolution;
    coarse.getContext("2d").drawImage(full, 0, 0, resolution, resolution);
    view.drawImage(coarse, 0, 0, 120, 120);
    updateProgress(82 + 17 * (index + 1) / (blocks.length - 1));
    displayStage(`Bild wird schärfer · ${resolution} × ${resolution}`);
    await new Promise(resolve => setTimeout(resolve, 260));
  }
  return active();
}

function setBusy(busy) {
  if (!busy) {
    reference = undefined;
    showReferences();
  }
  generate.disabled = busy || !supported();
  document.querySelector("#photo-settings").disabled = busy;
  cancel.hidden = !busy;
}
function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}
function resetWorker() {
  worker?.terminate();
  worker = undefined;
  engine = undefined;
}
function supported() {
  return location.protocol !== "file:" && typeof Worker === "function" && typeof WebAssembly === "object";
}
if (!supported()) {
  generate.disabled = true;
  showError("Öffne das Fotostudio über einen Webserver in einem aktuellen Browser mit WebAssembly.");
}

cancel.addEventListener("click", () => {
  resetWorker();
  setBusy(false);
  clearLive();
  progressPanel.hidden = true;
  status.textContent = "Berechnung abgebrochen.";
});

const subjectInput = document.querySelector("#photo-subject");
const trace = document.querySelector("#photo-trace");
const sourceUrl = new URL("./photo.worker.mjs?v=portraits-1", import.meta.url);
let qualityRetries = 0;

function checkPortrait(pixels) {
  const size = 120;
  const count = size * size;
  const previousRow = new Float32Array(size);
  let sum = 0;
  let squares = 0;
  let differences = 0;
  let left = 0;
  for (let index = 0; index < count; index++) {
    const offset = index * 4;
    const light = 0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2];
    const x = index % size;
    sum += light;
    squares += light * light;
    if (x > 0) differences += Math.abs(light - left);
    if (index >= size) differences += Math.abs(light - previousRow[x]);
    previousRow[x] = light;
    left = light;
  }

  const brightness = sum / count;
  const contrast = Math.sqrt(Math.max(0, squares / count - brightness ** 2));
  const detail = differences / (2 * size * (size - 1));
  if (brightness < 76 || brightness > 180) {
    throw new RangeError(`Bild zu ${brightness < 76 ? "dunkel" : "hell"}. Helligkeit ${brightness.toFixed(1)}, erwartet 76 bis 180.`);
  }
  if (contrast < 36) {
    throw new RangeError(`Kontrast zu gering. Standardabweichung ${contrast.toFixed(1)}, Minimum 36.`);
  }
  if (detail < 6.5) {
    throw new RangeError(`Zu wenig Details. Mittlere Pixeldifferenz ${detail.toFixed(2)}, Minimum 6.5.`);
  }
}

function clearDiagnostics() {
  trace.hidden = true;
  trace.textContent = "";
  showError("");
  codeBlock.hidden = true;
  codeBlock.classList.remove("diagnostic");
  codePhase.textContent = "";
  generate.textContent = "Bild erzeugen";
}

function reportFailure(failure, source, qualityIssue = false) {
  if (qualityIssue) qualityRetries++;
  else resetWorker();
  setBusy(false);
  clearLive();
  progressPanel.hidden = true;
  status.textContent = qualityIssue ? "Porträtprüfung fehlgeschlagen." : "Berechnung fehlgeschlagen.";
  showError(failure.message);
  trace.textContent = failure.stack || failure.message;
  trace.hidden = false;
  processDescription.textContent = qualityIssue && qualityRetries >= 2
    ? "Beim nächsten Versuch wird auch ein Porträt mit schwächerer Qualität angezeigt."
    : "Versuche es erneut. Jeder Versuch verwendet einen neuen Seed.";
  codePhase.textContent = qualityIssue ? "Fehler bei der Bildprüfung" : "Fehler bei der Berechnung";
  code.textContent = [trace.textContent, source].filter(Boolean).join("\n\n");
  codeBlock.classList.add("diagnostic");
  codeBlock.hidden = false;
  codeBlock.scrollTop = 0;
  generate.textContent = "Erneut versuchen";
}

subjectInput.addEventListener("change", () => {
  qualityRetries = 0;
  if (!trace.hidden) {
    clearDiagnostics();
    status.textContent = "";
    processDescription.textContent = "";
    sourceLink.hidden = true;
  }
});

form.addEventListener("submit", function generatePortrait(event) {
  event.preventDefault();
  if (generate.disabled) return;
  const subject = subjectInput.value;
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  progress.value = 0;
  updateProgress(0);
  progressPanel.hidden = false;
  clearDiagnostics();
  reference = subject;
  referenceIndex = 0;
  showReferences();
  clearLive();
  document.querySelector("#photo-details").textContent = "PNG · 120 × 120 px";
  codePhase.textContent = "Berechnung wird vorbereitet …";
  processDescription.textContent = "Die aktuelle Qualitätsstufe des Porträts.";
  setBusy(true);
  status.textContent = "Fotomodell wird vorbereitet …";
  sourceLink.href = sourceUrl;
  sourceLink.hidden = false;
  try {
    if (engine !== subject) {
      resetWorker();
      worker = new Worker(sourceUrl, { type: "module" });
      engine = subject;
    }
    const currentWorker = worker;
    const active = () => worker === currentWorker && worker.onmessage === onMessage;
    let source = "";
    let phase;

    async function onMessage({ data }) {
      if (!active()) return;
      if (data.error) {
        reportFailure({ message: data.error, stack: data.stack }, data.source || source);
        return;
      }
      if (Number.isFinite(data.progress)) updateProgress(data.progress);
      if (data.phase) {
        phase = data.phase;
        showCode(source, phase, data.status);
      }
      if (data.status) {
        status.textContent = data.status;
        return;
      }

      phase = undefined;
      try {
        if (!(data.pixels instanceof Uint8ClampedArray) || data.pixels.length !== 120 * 120 * 4) {
          throw new TypeError("Das Modell hat kein vollständiges RGBA-Porträt geliefert.");
        }
        let warning = "";
        try {
          checkPortrait(data.pixels);
        } catch (failure) {
          if (!(failure instanceof RangeError)) throw failure;
          if (qualityRetries < 2) {
            reportFailure(failure, [checkPortrait, onMessage].join("\n\n"), true);
            return;
          }
          warning = failure.message;
        }

        updateProgress(66);
        code.textContent = revealPortrait.toString();
        codeBlock.hidden = false;
        if (!await revealPortrait(data.pixels, active)) return;
        canvas.getContext("2d").putImageData(new ImageData(data.pixels, 120, 120), 0, 0);
        live.hidden = true;
        canvas.hidden = false;
        const label = SUBJECTS[subject].name;
        canvas.setAttribute("aria-label", `Generiertes Bild · ${label}`);
        document.querySelector("#photo-details").textContent = `${label} · PNG · 120 × 120`;
        const backend = data.backend === "webgpu" ? "WebGPU" : "WebAssembly";
        codePhase.textContent = "Abgeschlossen · letzter Berechnungsschritt";
        updateProgress(100);
        status.textContent = `Bild fertig · ${backend} · Modellschritt ${data.step}`;
        processDescription.textContent = warning;
        qualityRetries = 0;
        setBusy(false);
      } catch (failure) {
        if (active()) reportFailure(failure, [onMessage, revealPortrait].join("\n\n"));
      }
    }

    worker.onmessage = onMessage;
    worker.onerror = event => {
      if (!active()) return;
      const message = event.message || "Die lokale Browser-Laufzeit konnte nicht gestartet werden.";
      const location = event.filename ? `\n${event.filename}:${event.lineno}:${event.colno}` : "";
      reportFailure({ message, stack: event.error?.stack || message + location }, source);
    };
    workerSource ??= fetch(sourceUrl).then(response => {
      if (!response.ok) throw new Error("Worker source unavailable");
      return response.text();
    }).catch(() => {
      workerSource = undefined;
      return "";
    });
    workerSource.then(text => {
      if (!active() || !generate.disabled) return;
      source = text.replaceAll("\r\n", "\n");
      if (phase) showCode(source, phase, status.textContent);
    });
    worker.postMessage({ seed, subject, engine: subject });
  } catch (failure) {
    reportFailure(failure, generatePortrait.toString());
  }
});
