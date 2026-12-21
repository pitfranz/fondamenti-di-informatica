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
    button.onclick = () => show(position);
    buttons.push(button);
    grid.append(button);
  }
  section.append(grid);
  groups.append(section);
}

function setBusy(busy) {
  controls.forEach(button => { button.disabled = busy; });
  $("stop").disabled = !busy;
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
  if (data.fatal) {
    stop("Avvio o compilazione non riusciti.");
    output.textContent = data.fatal;
    return;
  }
  if (data.done) {
    clearTimeout(timer);
    const {mode, passed, tests} = active;
    if (mode === "check" && passed === tests.length) {
      solved.add(selection);
      save(storagePrefix + "solved", [...solved]);
      updateGrid();
    }
    status.textContent = mode === "run" ? "Esecuzione completata."
      : mode === "step" ? "Caso di prova completato."
      : `${passed} / ${tests.length} casi superati.`;
    active = undefined;
    setBusy(false);
    return;
  }
  const {mode, tests} = active;
  const [input, expected] = tests[data.index];
  const actual = data.output ?? "";
  if (mode === "run") {
    output.textContent = data.error || actual || "Nessun output.";
    return;
  }
  const ok = !data.error && normalize(actual) === normalize(expected);
  if (ok) active.passed++;
  const position = mode === "step" ? nextCase : data.index + 1;
  output.textContent += `Caso ${position} · ${ok ? "superato" : "da correggere"}\nInput: ${input}\nAtteso: ${expected}\nOttenuto: ${data.error || actual.trim() || "(vuoto)"}\n\n`;
}

function execute(mode) {
  if (active) return;
  if (!worker) {
    worker = new Worker("laboratorio-worker.js?v=3");
    worker.onmessage = receive;
    worker.onerror = () => stop("Errore nel motore di esecuzione. Riprova.");
  }
  const cases = exercises[selection].cases;
  let tests = cases;
  if (mode === "run") tests = [[stdin.value]];
  if (mode === "step") {
    tests = [cases[nextCase]];
    nextCase = (nextCase + 1) % cases.length;
    if (!nextCase) nextCase = cases.length;
  }
  active = {mode, tests, passed: 0};
  output.textContent = "";
  status.textContent = "Esecuzione in corso. Il primo avvio carica il motore.";
  setBusy(true);
  timer = setTimeout(() => stop("Tempo massimo superato. Controlla eventuali cicli infiniti e riprova."), 120000);
  worker.postMessage({language, code: editor.value, inputs: tests.map(([input]) => input)});
}

editor.addEventListener("input", () => save(storagePrefix + selection, editor.value));
$("run").onclick = () => execute("run");
$("check").onclick = () => execute("check");
$("step").onclick = () => {
  if (nextCase === exercises[selection].cases.length) nextCase = 0;
  execute("step");
};
$("stop").onclick = () => stop("Esecuzione interrotta.");
$("reset").onclick = () => {
  editor.value = starter;
  save(storagePrefix + selection, starter);
  editor.focus();
};
show(0);
