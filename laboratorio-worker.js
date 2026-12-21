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

const clangBase = "https://cdn.jsdelivr.net/npm/browsercc@0.1.1/dist/";
let sysroot;
let invocation;
let compiledSource;
let compiledModule;

async function cInvocation() {
  let diagnostics = "";
  const driver = await clang.Clang({
    thisProgram: "clang",
    printErr: line => { diagnostics += line + "\n"; },
  });
  driver.FS.writeFile("main.c", "");
  driver.FS.mkdirTree("/lib/wasm32-wasi");
  driver.FS.writeFile("/lib/wasm32-wasi/crt1-command.o", new Uint8Array());
  const exit = driver.callMain(["-x", "c", "-std=c17", "-Wall", "-Wextra", "main.c", "-###"]);
  function command(marker) {
    const line = diagnostics.split("\n").find(item => item.includes(marker));
    const args = [...(line || "").matchAll(/"([^"]*)"/g)].map(match => match[1]).slice(1);
    if (!args.includes("-o")) throw new Error(diagnostics || "Comando del compilatore non disponibile.");
    return {args, output: args[args.indexOf("-o") + 1]};
  }
  if (exit) throw new Error(diagnostics);
  return {compile: command('"-cc1"'), link: command("wasm-ld")};
}

async function compileC(source) {
  if (compiledSource === source && compiledModule) return compiledModule;
  let diagnostics = "";
  const printErr = line => { diagnostics += line + "\n"; };
  sysroot ??= fetch(clangBase + "sysroot.tar").then(response => {
    if (!response.ok) throw new Error("Impossibile scaricare le librerie del compilatore.");
    return response.arrayBuffer();
  });
  invocation ??= cInvocation();
  const [files, commands, compiler, linker] = await Promise.all([
    sysroot, invocation,
    clang.Clang({thisProgram: "clang", printErr}),
    clang.LLD({thisProgram: "wasm-ld", printErr}),
  ]);
  clang.setUpSysroot(compiler, files);
  compiler.FS.writeFile("main.c", source);
  if (compiler.callMain([...commands.compile.args])) throw new Error(diagnostics || "Compilazione non riuscita.");
  clang.setUpSysroot(linker, files);
  linker.FS.writeFile(commands.compile.output, compiler.FS.readFile(commands.compile.output));
  if (linker.callMain([...commands.link.args])) throw new Error(diagnostics || "Collegamento non riuscito.");
  const module = await WebAssembly.compile(linker.FS.readFile(commands.link.output));
  compiledSource = source;
  compiledModule = module;
  return module;
}

function terminalInput(input) {
  const normalized = input.replace(/\r\n?/g, "\n");
  return normalized && !normalized.endsWith("\n") ? normalized + "\n" : normalized;
}

async function runC(module, input) {
  const stdout = capture();
  const stderr = capture();
  const fds = [
    new wasi.OpenFile(new wasi.File(encoder.encode(terminalInput(input)))),
    new wasi.ConsoleStdout(stdout.write),
    new wasi.ConsoleStdout(stderr.write),
  ];
  const process = new wasi.WASI(["main"], [], fds);
  const instance = await WebAssembly.instantiate(module, {wasi_snapshot_preview1: process.wasiImport});
  const exit = process.start(instance);
  if (exit) throw new Error(stderr.text() || "Il programma è terminato con codice " + exit + ".");
  return {output: stdout.text(), diagnostic: stderr.text()};
}

function runPython(code, input) {
  const stdout = capture();
  const stderr = capture();
  const lines = terminalInput(input).split("\n");
  lines.pop();
  let next = 0;
  python.setStdin({stdin: () => lines[next++]});
  python.setStdout({write: stdout.write});
  python.setStderr({write: stderr.write});
  const globals = python.runPython("dict(__name__='__main__')");
  try {
    const result = python.runPython(code, {globals});
    result?.destroy?.();
  } finally {
    globals.destroy();
  }
  return {output: stdout.text(), diagnostic: stderr.text()};
}

self.onmessage = async ({data: {language, code, inputs}}) => {
  let preparing = true;
  try {
    await prepare(language);
    preparing = false;
    self.postMessage({phase: language === "c" ? "Compilazione C in corso…" : "Esecuzione Python in corso…"});
    const module = language === "c" ? await compileC(code) : undefined;
    self.postMessage({phase: "Esecuzione in corso…"});
    for (const [index, input] of inputs.entries()) {
      try {
        const result = language === "c" ? await runC(module, input) : runPython(code, input);
        self.postMessage({index, ...result});
      } catch (error) {
        self.postMessage({index, error: String(error.message || error).slice(0, 4000)});
      }
    }
    self.postMessage({done: true});
  } catch (error) {
    self.postMessage({fatal: String(error.message || error).slice(0, 4000), preparing});
  }
};
