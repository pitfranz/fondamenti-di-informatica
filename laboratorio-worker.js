let python;
let clang;
let wasi;

const encoder = new TextEncoder();
const outputLimit = 20000;

function capture() {
  const decoder = new TextDecoder();
  let output = "";
  return {
    write(bytes) {
      output += decoder.decode(bytes, {stream: true});
      if (output.length > outputLimit) throw new Error("Limite dell’output superato.");
      return bytes.length;
    },
    text() { return output + decoder.decode(); },
  };
}

async function prepare(language) {
  if (language === "python") {
    if (!python) {
      importScripts("https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js");
      python = await loadPyodide();
    }
  } else if (!clang) {
    [clang, wasi] = await Promise.all([
      import("https://cdn.jsdelivr.net/npm/browsercc@0.1.1/dist/index.js"),
      import("https://cdn.jsdelivr.net/npm/@bjorn3/browser_wasi_shim@0.4.2/+esm"),
    ]);
  }
}

async function runC(module, input) {
  const stdout = capture();
  const stderr = capture();
  const fds = [
    new wasi.OpenFile(new wasi.File(encoder.encode(input + "\n"))),
    new wasi.ConsoleStdout(stdout.write),
    new wasi.ConsoleStdout(stderr.write),
  ];
  const process = new wasi.WASI(["main"], [], fds);
  const instance = await WebAssembly.instantiate(module, {wasi_snapshot_preview1: process.wasiImport});
  const exit = process.start(instance);
  if (exit) throw new Error(stderr.text() || "Il programma è terminato con codice " + exit + ".");
  return stdout.text();
}

function runPython(code, input) {
  const stdout = capture();
  const stderr = capture();
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  let next = 0;
  python.setStdin({stdin: () => lines[next++]});
  python.setStdout({write: stdout.write});
  python.setStderr({write: stderr.write});
  const globals = python.runPython("dict(__name__='__main__')");
  try {
    python.runPython(code, {globals});
  } finally {
    globals.destroy();
  }
  return stdout.text();
}

self.onmessage = async ({data: {language, code, inputs}}) => {
  try {
    await prepare(language);
    let module;
    if (language === "c") {
      const result = await clang.compile({source: code, fileName: "main.c", flags: ["--driver-mode=gcc", "-std=c17", "-Wall", "-Wextra"]});
      if (!result.module) throw new Error(result.compileOutput || "Compilazione non riuscita.");
      module = result.module;
    }
    for (const [index, input] of inputs.entries()) {
      try {
        const output = language === "c" ? await runC(module, input) : runPython(code, input);
        self.postMessage({index, output});
      } catch (error) {
        self.postMessage({index, error: String(error.message || error).slice(0, 4000)});
      }
    }
    self.postMessage({done: true});
  } catch (error) {
    self.postMessage({fatal: String(error.message || error).slice(0, 4000)});
  }
};
