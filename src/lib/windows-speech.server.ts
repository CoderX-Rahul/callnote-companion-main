import { spawn } from "node:child_process";
import { resolve } from "node:path";

export function recognizeWindowsSpeech(pcm: Uint8Array, sampleRate: number) {
  return new Promise<string>((complete, reject) => {
    const executable = resolve(
      process.env["SystemRoot"] ?? "C:/Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const script = resolve(process.cwd(), "scripts/local-db/transcribe-windows.ps1");
    const child = spawn(
      executable,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        "-SampleRate",
        String(sampleRate),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Local speech recognition timed out."));
    }, 12_000);
    let text = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      text = (text + chunk).slice(0, 5000);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error("Local speech recognition failed."));
      else complete(text.trim().replace(/\s+/g, " "));
    });
    child.stdin.on("error", () => {
      // The child exit status determines whether recognition succeeded.
    });
    child.stdin.end(pcm);
  });
}
