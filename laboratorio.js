const language = document.documentElement.dataset.language;
const isC = language === "c";
const $ = id => document.getElementById(id);
const exerciseGroups = JSON.parse($("exercise-data").textContent);
const exercises = exerciseGroups.flatMap(group => group.exercises);
const groups = $("groups");
const editor = $("editor");
const stdin = $("stdin");
const output = $("output");
const status = $("status");
const controls = [$("run"), $("step"), $("check"), $("reset")];
const storagePrefix = "fondamenti-lab-" + language + "-";
const selectionKey = storagePrefix + "selection";
let selection = 0;
let nextCase = 0;
let worker;
let active;
let timer;

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch {}
}

function reflectTheme() {
  const theme = read("guida-tema", "dark");
  document.documentElement.dataset.theme = theme;
  $("theme").setAttribute("aria-pressed", String(theme === "light"));
}

reflectTheme();
$("theme").onclick = () => {
  save("guida-tema", document.documentElement.dataset.theme === "light" ? "dark" : "light");
  reflectTheme();
};

const solved = new Set(read(storagePrefix + "solved", []));
const buttons = [];
const starter = isC
  ? '#include <stdio.h>\n\nint main(void) {\n    /* Scrivi qui il tuo programma. */\n    return 0;\n}\n'
  : '# Scrivi qui il tuo programma.\n';

function updateGrid() {
  buttons.forEach((button, index) => {
    const done = solved.has(index);
    button.classList.toggle("solved", done);
    button.setAttribute("aria-current", index === selection ? "true" : "false");
    button.setAttribute("aria-label", `Esercizio ${index + 1} · ${exercises[index].title}${done ? ", risolto" : ""}`);
  });
  $("progress").textContent = `${solved.size} / ${exercises.length} risolti`;
}

function show(index) {
  if (active) stop("Esecuzione interrotta.");
  selection = index;
  save(selectionKey, selection);
  nextCase = 0;
  const exercise = exercises[index];
  $("exercise-title").textContent = `${index + 1}. ${exercise.title}`;
  $("task").textContent = exercise.task;
  $("hint").textContent = exercise.hint;
  $("example").textContent = `Input\n${exercise.cases[0][0]}\n\nOutput\n${exercise.cases[0][1]}`;
  editor.value = read(storagePrefix + index, starter);
  stdin.value = exercise.cases[0][0];
  output.textContent = "";
  status.textContent = "";
  updateGrid();
}

let index = 0;
for (const group of exerciseGroups) {
  const section = document.createElement("section");
  const heading = document.createElement("h2");
  heading.textContent = group.title;
  section.append(heading);
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const exercise of group.exercises) {
    const position = index++;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = position + 1;
    button.title = exercise.title;
    button.onclick = () => {
      show(position);
      const title = $("exercise-title");
      if (title.getBoundingClientRect().top > window.innerHeight) title.scrollIntoView({block: "start"});
    };
    buttons.push(button);
    grid.append(button);
  }
  section.append(grid);
  groups.append(section);
}

function setBusy(busy) {
  controls.forEach(button => { button.disabled = busy; });
  $("stop").disabled = !busy;
  editor.readOnly = busy;
  stdin.readOnly = busy;
}

function stop(message) {
  clearTimeout(timer);
  worker?.terminate();
  worker = undefined;
  active = undefined;
  setBusy(false);
  status.textContent = message;
}

function normalize(text) {
  return text.trim().replace(/\s+/gu, " ");
}

function receive({data}) {
  if (!active) return;
  if (data.phase) {
    status.textContent = data.phase;
    return;
  }
  if (data.fatal) {
    if (data.preparing) {
      stop("Impossibile caricare il motore. Controlla la connessione e riprova.");
    } else {
      clearTimeout(timer);
      active = undefined;
      setBusy(false);
      status.textContent = "Compilazione non riuscita.";
    }
    output.textContent = data.fatal;
    return;
  }
  if (data.done) {
    clearTimeout(timer);
    const {mode, passed, tests, hadError, stepIndex} = active;
    if (mode === "check" && passed === tests.length) {
      solved.add(selection);
      save(storagePrefix + "solved", [...solved]);
      updateGrid();
    }
    if (mode === "check") {
      status.textContent = `${passed} / ${tests.length} casi superati.`;
    } else if (hadError) {
      status.textContent = "Il programma si è fermato con un errore.";
    } else if (mode === "step") {
      nextCase = (stepIndex + 1) % exercises[selection].cases.length;
      status.textContent = passed ? "Caso di prova superato." : "Risultato diverso da quello atteso.";
    } else {
      status.textContent = "Esecuzione completata.";
    }
    active = undefined;
    setBusy(false);
    return;
  }
  const {mode, tests} = active;
  const [input, expected] = tests[data.index];
  const actual = data.output ?? "";
  const diagnostic = data.diagnostic?.trim();
  if (data.error) active.hadError = true;
  if (mode === "run") {
    output.textContent = [actual.trimEnd(), data.error || diagnostic].filter(Boolean).join("\n\n") || "Nessun output.";
    return;
  }
  const ok = !data.error && normalize(actual) === normalize(expected);
  if (ok) active.passed++;
  const position = (mode === "step" ? active.stepIndex : data.index) + 1;
  output.textContent += `Caso ${position} · ${ok ? "superato" : "da correggere"}\nInput: ${input || "(vuoto)"}\nAtteso: ${expected || "(vuoto)"}\nOttenuto: ${actual.trim() || "(vuoto)"}\n`;
  if (data.error || diagnostic) output.textContent += `${data.error || diagnostic}\n`;
  output.textContent += "\n";
}

function execute(mode) {
  if (active) return;
  if (!worker) {
    worker = new Worker("laboratorio-worker.js?v=5");
    worker.onmessage = receive;
    worker.onerror = () => stop("Errore nel motore di esecuzione. Riprova.");
  }
  const cases = exercises[selection].cases;
  let tests = cases;
  if (mode === "run") tests = [[stdin.value]];
  if (mode === "step") tests = [cases[nextCase]];
  active = {mode, tests, passed: 0, hadError: false, stepIndex: nextCase};
  output.textContent = "";
  status.textContent = "Esecuzione in corso. Il primo avvio carica il motore.";
  setBusy(true);
  timer = setTimeout(() => stop("Tempo massimo superato. Controlla eventuali cicli infiniti e riprova."), 120000);
  worker.postMessage({language, code: editor.value, inputs: tests.map(([input]) => input)});
}

editor.addEventListener("input", () => {
  nextCase = 0;
  save(storagePrefix + selection, editor.value);
});
let releaseTab = false;
editor.addEventListener("blur", () => { releaseTab = false; });
editor.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    releaseTab = true;
    return;
  }
  const canLeave = releaseTab;
  releaseTab = false;
  if (event.key !== "Tab" || canLeave || editor.readOnly || event.ctrlKey || event.altKey || event.metaKey) return;
  event.preventDefault();

  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const text = editor.value;
  const indent = "    ";
  if (!event.shiftKey && start === end) {
    editor.setRangeText(indent, start, end, "end");
  } else {
    const firstLine = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const selectedEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
    const nextBreak = text.indexOf("\n", selectedEnd);
    const lastLine = nextBreak === -1 ? text.length : nextBreak;
    const lines = text.slice(firstLine, lastLine).split("\n");
    const replacement = lines.map(line => event.shiftKey ? line.replace(/^(?:\t| {1,4})/, "") : indent + line);
    editor.setRangeText(replacement.join("\n"), firstLine, lastLine, "select");
    if (start === end) {
      const removed = lines[0].length - replacement[0].length;
      const caret = Math.max(firstLine, start - removed);
      editor.setSelectionRange(caret, caret);
    }
  }
  editor.dispatchEvent(new Event("input", {bubbles: true}));
});
$("run").onclick = () => execute("run");
$("check").onclick = () => execute("check");
$("step").onclick = () => execute("step");
$("stop").onclick = () => stop("Esecuzione interrotta.");
$("reset").onclick = () => {
  editor.value = starter;
  nextCase = 0;
  output.textContent = "";
  status.textContent = "";
  save(storagePrefix + selection, starter);
  editor.focus();
};
const previous = read(selectionKey, 0);
show(Number.isInteger(previous) && exercises[previous] ? previous : 0);
