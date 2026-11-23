import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import {
  DEFAULT_PREFLIGHT_INTERVAL_MS,
  DEFAULT_PREFLIGHT_TIMEOUT_MS,
} from "../manifest/load-deck.js";
import type {
  LoadedDeckBundle,
  PreflightFailureKind,
  PreflightLogEntry,
  PreflightPhase,
  PreflightServiceDefinition,
  PreflightServiceStatus,
  PreflightStateSnapshot,
  PreflightStatus,
  SessionDefinition,
  SessionReadinessStatus,
} from "../stage/types.js";

export interface PreflightControllerOptions {
  skip?: boolean;
  timeoutMs?: number;
  intervalMs?: number;
  onUpdate?: (snapshot: PreflightStateSnapshot) => void;
}

export interface PreflightController {
  getSnapshot(): PreflightStateSnapshot;
  updateDeck(deck: LoadedDeckBundle): void;
  start(): Promise<PreflightStateSnapshot>;
  retry(): Promise<PreflightStateSnapshot>;
  skip(): Promise<PreflightStateSnapshot>;
  waitForCompletion(): Promise<PreflightStateSnapshot>;
  close(): Promise<void>;
}

interface ManagedServiceHandle {
  readonly definition: PreflightServiceDefinition;
  readonly child: ChildProcess;
  readonly pid: number | null;
  running: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  readonly closedPromise: Promise<void>;
}

function sendGroupSignal(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    if (process.platform !== "win32") {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return false;
    }
    // EPERM means process/group still exists
    return code === "EPERM";
  }
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitForProcessGroupExit(pid: number, maxWaitMs: number): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!sendGroupSignal(pid, 0)) {
      return true;
    }
    await sleepMs(15);
  }
  return !sendGroupSignal(pid, 0);
}

interface HttpProbeResult {
  healthy: boolean;
  statusCode: number | null;
  error: string | null;
}

function probeHttpEndpoint(rawUrl: string, timeoutMs: number): Promise<HttpProbeResult> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch (err) {
      resolve({
        healthy: false,
        statusCode: null,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const transport = parsed.protocol === "https:" ? https : http;
    let settled = false;
    const finish = (result: HttpProbeResult) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    const req = transport.request(
      parsed,
      {
        method: "GET",
        agent: false,
        timeout: Math.max(50, timeoutMs),
        headers: {
          "x-presentor-preflight": "1",
          connection: "close",
          accept: "text/html,application/xhtml+xml,application/json,*/*",
        },
      },
      (res) => {
        const code = res.statusCode ?? 0;
        res.resume();
        const healthy = code >= 200 && code < 400;
        finish({
          healthy,
          statusCode: code,
          error: healthy ? null : `HTTP ${code}`,
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });

    req.on("error", (err) => {
      finish({
        healthy: false,
        statusCode: null,
        error: err.message,
      });
    });

    req.end();
  });
}

function collectHttpSessions(deck: LoadedDeckBundle): SessionDefinition[] {
  return Object.values(deck.sessions).filter((session) =>
    /^https?:\/\//i.test(session.url.trim()),
  );
}

export function createPreflightController(
  initialDeck: LoadedDeckBundle,
  options: PreflightControllerOptions = {},
): PreflightController {
  let deck = initialDeck;
  let status: PreflightStatus = options.skip ? "skipped" : "running";
  let phase: PreflightPhase = options.skip ? "complete" : "idle";
  let logs: PreflightLogEntry[] = [];
  let error: string | null = null;
  let failureKind: PreflightFailureKind | null = null;
  let scriptExitCode: number | null = null;
  let managedServices: ManagedServiceHandle[] = [];
  let readinessStatuses: Record<string, SessionReadinessStatus> = {};
  let runCount = 0;

  let activeRunPromise: Promise<PreflightStateSnapshot> | null = null;
  let activeScriptChild: { child: ChildProcess; closedPromise: Promise<void> } | null = null;
  let wakeInterruptibleWait: (() => void) | null = null;
  let closed = false;
  let currentRunToken = 0;

  const onProcessExitCleanup = () => {
    if (activeScriptChild?.child.pid) {
      sendGroupSignal(activeScriptChild.child.pid, "SIGTERM");
    }
    for (const handle of managedServices) {
      if (handle.pid) {
        sendGroupSignal(handle.pid, "SIGTERM");
      }
    }
  };
  process.on("exit", onProcessExitCleanup);

  function toServiceStatuses(): PreflightServiceStatus[] {
    return managedServices.map((handle) => ({
      name: handle.definition.name,
      command: handle.definition.command,
      pid: handle.pid,
      running: handle.running,
      exitCode: handle.exitCode,
      signal: handle.signal,
    }));
  }

  function buildSnapshot(): PreflightStateSnapshot {
    const stdout = logs
      .filter((entry) => entry.stream === "stdout")
      .map((entry) => entry.text)
      .join("");
    const stderr = logs
      .filter((entry) => entry.stream === "stderr")
      .map((entry) => entry.text)
      .join("");
    const output = logs.map((entry) => entry.text).join("");

    const readinessCopy: Record<string, SessionReadinessStatus> = {};
    for (const [key, val] of Object.entries(readinessStatuses)) {
      readinessCopy[key] = { ...val };
    }

    return {
      status,
      phase,
      logs: logs.map((entry) => ({ ...entry })),
      stdout,
      stderr,
      output,
      error,
      failureKind,
      scriptExitCode,
      services: toServiceStatuses(),
      readiness: readinessCopy,
      runCount,
    };
  }

  function emitUpdate(): PreflightStateSnapshot {
    const snapshot = buildSnapshot();
    options.onUpdate?.(snapshot);
    return snapshot;
  }

  function appendLog(stream: "stdout" | "stderr" | "system", source: string, text: string): void {
    logs.push({
      stream,
      source,
      text,
      timestamp: Date.now(),
    });
    emitUpdate();
  }

  async function terminateProcessGroupAndChild(
    pid: number | null,
    child: ChildProcess,
    closedPromise: Promise<void>,
  ): Promise<void> {
    if (pid !== null && pid > 0) {
      sendGroupSignal(pid, "SIGTERM");
      const exitedGracefully = await waitForProcessGroupExit(pid, 500);
      if (!exitedGracefully) {
        sendGroupSignal(pid, "SIGKILL");
        await waitForProcessGroupExit(pid, 500);
      }
    }
    await Promise.race([closedPromise, sleepMs(200)]);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }

  async function terminateAllProcesses(): Promise<void> {
    const scriptRef = activeScriptChild;
    activeScriptChild = null;

    const servicesToStop = [...managedServices];
    for (const handle of servicesToStop) {
      handle.running = false;
    }

    await Promise.all([
      scriptRef
        ? terminateProcessGroupAndChild(
            scriptRef.child.pid ?? null,
            scriptRef.child,
            scriptRef.closedPromise,
          )
        : Promise.resolve(),
      ...servicesToStop.map((handle) =>
        terminateProcessGroupAndChild(handle.pid, handle.child, handle.closedPromise),
      ),
    ]);
  }

  async function executeOneShotScript(
    script: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    runToken: number,
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve, reject) => {
      const child = spawn(script, {
        shell: true,
        cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });

      let resolveClosed!: () => void;
      const closedPromise = new Promise<void>((res) => {
        resolveClosed = res;
      });
      activeScriptChild = { child, closedPromise };

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (runToken === currentRunToken) {
          appendLog("stdout", "script", chunk);
        }
      });

      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        if (runToken === currentRunToken) {
          appendLog("stderr", "script", chunk);
        }
      });

      child.on("error", (err) => {
        resolveClosed();
        if (activeScriptChild?.child === child) {
          activeScriptChild = null;
        }
        reject(err);
      });

      child.on("close", (code, signal) => {
        resolveClosed();
        if (activeScriptChild?.child === child) {
          activeScriptChild = null;
        }
        resolve({ code, signal });
      });
    });
  }

  function spawnManagedService(
    serviceDef: PreflightServiceDefinition,
    defaultCwd: string,
    baseEnv: NodeJS.ProcessEnv,
    runToken: number,
    onUnexpectedExit: (handle: ManagedServiceHandle) => void,
  ): ManagedServiceHandle {
    const cwd = serviceDef.cwd ? path.resolve(deck.directory, serviceDef.cwd) : defaultCwd;
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      ...(serviceDef.env ?? {}),
    };

    const child = spawn(serviceDef.command, {
      shell: true,
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let resolveClosed!: () => void;
    const closedPromise = new Promise<void>((res) => {
      resolveClosed = res;
    });

    const handle: ManagedServiceHandle = {
      definition: serviceDef,
      child,
      pid: child.pid ?? null,
      running: true,
      exitCode: null,
      signal: null,
      closedPromise,
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (!closed && runToken === currentRunToken) {
        appendLog("stdout", serviceDef.name, chunk);
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (!closed && runToken === currentRunToken) {
        appendLog("stderr", serviceDef.name, chunk);
      }
    });

    child.on("error", (err) => {
      handle.running = false;
      resolveClosed();
      if (!closed && runToken === currentRunToken) {
        appendLog("stderr", serviceDef.name, `${err.message}\n`);
        onUnexpectedExit(handle);
      }
    });

    child.on("close", (code, signal) => {
      const wasRunning = handle.running;
      handle.running = false;
      handle.exitCode = code;
      handle.signal = signal;
      resolveClosed();
      if (wasRunning && !closed && runToken === currentRunToken) {
        emitUpdate();
        onUnexpectedExit(handle);
      }
    });

    return handle;
  }

  async function runSequence(): Promise<PreflightStateSnapshot> {
    const runToken = ++currentRunToken;
    runCount += 1;
    status = "running";
    phase = "idle";
    logs = [];
    error = null;
    failureKind = null;
    scriptExitCode = null;
    managedServices = [];
    readinessStatuses = {};

    const httpSessions = collectHttpSessions(deck);
    for (const session of httpSessions) {
      readinessStatuses[session.name] = {
        sessionName: session.name,
        url: session.url,
        ready: false,
        statusCode: null,
        lastError: null,
        attempts: 0,
      };
    }
    emitUpdate();

    const preflightDef = deck.preflight;
    const timeoutMs =
      options.timeoutMs ?? preflightDef?.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
    const intervalMs =
      options.intervalMs ?? preflightDef?.intervalMs ?? DEFAULT_PREFLIGHT_INTERVAL_MS;
    const baseCwd = preflightDef?.cwd
      ? path.resolve(deck.directory, preflightDef.cwd)
      : deck.directory;
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(preflightDef?.env ?? {}),
    };

    // 1. Execute optional one-shot verification/setup script
    if (preflightDef?.script) {
      phase = "script";
      emitUpdate();

      let result: { code: number | null; signal: NodeJS.Signals | null };
      try {
        result = await executeOneShotScript(preflightDef.script, baseCwd, baseEnv, runToken);
      } catch (err) {
        if (closed || runToken !== currentRunToken) {
          return buildSnapshot();
        }
        const message = err instanceof Error ? err.message : String(err);
        status = "failed";
        failureKind = "script-exit";
        error = `Preflight script failed to launch: ${message}`;
        appendLog("system", "preflight", `${error}\n`);
        return buildSnapshot();
      }

      if (closed || runToken !== currentRunToken) {
        return buildSnapshot();
      }

      scriptExitCode = result.code;
      if (result.code !== 0 || result.signal !== null) {
        status = "failed";
        failureKind = "script-exit";
        const detail =
          result.signal !== null ? `signal ${result.signal}` : `exit code ${String(result.code)}`;
        error = `Preflight script "${preflightDef.script}" failed with ${detail}.`;
        appendLog("system", "preflight", `${error}\n`);
        return buildSnapshot();
      }
    }

    // 2. Spawn configured long-running background services in managed OS process groups
    const serviceDefs = preflightDef?.services ?? [];
    let crashedDuringStartup: ManagedServiceHandle | null = null;
    let notifyCrash: (() => void) | null = null;

    const servicesSpawnedAt = Date.now();
    if (serviceDefs.length > 0) {
      phase = "services";
      emitUpdate();

      for (const serviceDef of serviceDefs) {
        if (closed || runToken !== currentRunToken) {
          await terminateAllProcesses();
          return buildSnapshot();
        }
        const handle = spawnManagedService(
          serviceDef,
          baseCwd,
          baseEnv,
          runToken,
          (exitedHandle) => {
            if (!crashedDuringStartup && status === "running") {
              crashedDuringStartup = exitedHandle;
              notifyCrash?.();
            }
          },
        );
        managedServices.push(handle);
      }
      emitUpdate();
    }

    const waitInterruptible = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (crashedDuringStartup || closed || runToken !== currentRunToken) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          if (notifyCrash === wake) {
            notifyCrash = null;
          }
          if (wakeInterruptibleWait === wake) {
            wakeInterruptibleWait = null;
          }
          resolve();
        }, ms);
        const wake = () => {
          clearTimeout(timer);
          if (notifyCrash === wake) {
            notifyCrash = null;
          }
          if (wakeInterruptibleWait === wake) {
            wakeInterruptibleWait = null;
          }
          resolve();
        };
        notifyCrash = wake;
        wakeInterruptibleWait = wake;
      });

    // 3. Poll HTTP readiness on every declared Session URL within timeoutMs
    if (httpSessions.length > 0) {
      phase = "readiness";
      emitUpdate();

      const deadline = Date.now() + timeoutMs;
      while (Date.now() <= deadline) {
        if (closed || runToken !== currentRunToken || crashedDuringStartup) {
          break;
        }

        const pendingSessions = httpSessions.filter(
          (session) => !readinessStatuses[session.name]?.ready,
        );
        if (pendingSessions.length === 0) {
          break;
        }

        const remainingMs = Math.max(50, deadline - Date.now());
        const perProbeTimeout = Math.min(1000, remainingMs);

        await Promise.all(
          pendingSessions.map(async (session) => {
            const entry = readinessStatuses[session.name]!;
            const probe = await probeHttpEndpoint(session.url, perProbeTimeout);
            readinessStatuses[session.name] = {
              sessionName: session.name,
              url: session.url,
              ready: probe.healthy,
              statusCode: probe.statusCode,
              lastError: probe.error,
              attempts: entry.attempts + 1,
            };
          }),
        );
        emitUpdate();

        const allReady = httpSessions.every((session) => readinessStatuses[session.name]?.ready);
        if (allReady || crashedDuringStartup || Date.now() >= deadline) {
          break;
        }

        const sleepDuration = Math.min(intervalMs, Math.max(1, deadline - Date.now()));
        await waitInterruptible(sleepDuration);
      }
    }

    // Ensure background services stayed alive across a minimum startup settle window
    if (!crashedDuringStartup && serviceDefs.length > 0 && !closed && runToken === currentRunToken) {
      const minAliveWindowMs = Math.min(150, Math.max(25, Math.floor(timeoutMs * 0.5)));
      const elapsed = Date.now() - servicesSpawnedAt;
      if (elapsed < minAliveWindowMs) {
        await waitInterruptible(minAliveWindowMs - elapsed);
      }
    }

    if (closed || runToken !== currentRunToken) {
      await terminateAllProcesses();
      return buildSnapshot();
    }

    if (crashedDuringStartup) {
      const crashed: ManagedServiceHandle = crashedDuringStartup;
      await terminateAllProcesses();
      status = "failed";
      failureKind = "service-crash";
      const detail =
        crashed.signal !== null
          ? `signal ${crashed.signal}`
          : `exit code ${String(crashed.exitCode ?? 1)}`;
      error = `Managed service "${crashed.definition.name}" exited during Preflight (${detail}).`;
      appendLog("system", "preflight", `${error}\n`);
      return buildSnapshot();
    }

    const unreadySessions = httpSessions.filter(
      (session) => !readinessStatuses[session.name]?.ready,
    );
    if (unreadySessions.length > 0) {
      await terminateAllProcesses();
      status = "failed";
      failureKind = "readiness-timeout";
      const summary = unreadySessions
        .map((session) => {
          const st = readinessStatuses[session.name]!;
          return `${session.name} (${session.url}${st.lastError ? ` — ${st.lastError}` : ""})`;
        })
        .join(", ");
      error = `Session HTTP readiness timed out after ${timeoutMs}ms: ${summary}`;
      appendLog("system", "preflight", `${error}\n`);
      return buildSnapshot();
    }

    status = "passed";
    phase = "complete";
    return emitUpdate();
  }

  function launchTrackedRun(terminateFirst: boolean): Promise<PreflightStateSnapshot> {
    const runTask = (async () => {
      if (terminateFirst) {
        currentRunToken += 1;
        wakeInterruptibleWait?.();
        await terminateAllProcesses();
      }
      if (closed) {
        return buildSnapshot();
      }
      return runSequence();
    })();
    activeRunPromise = runTask.finally(() => {
      if (activeRunPromise === runTask) {
        activeRunPromise = null;
      }
    });
    return activeRunPromise;
  }

  return {
    getSnapshot: buildSnapshot,
    updateDeck(nextDeck: LoadedDeckBundle) {
      deck = nextDeck;
    },
    start() {
      if (options.skip) {
        status = "skipped";
        phase = "complete";
        return Promise.resolve(emitUpdate());
      }
      if (!activeRunPromise) {
        return launchTrackedRun(false);
      }
      return activeRunPromise;
    },
    retry() {
      if (closed) {
        return Promise.resolve(buildSnapshot());
      }
      return launchTrackedRun(true);
    },
    async skip() {
      if (closed) {
        return buildSnapshot();
      }
      currentRunToken += 1;
      status = "skipped";
      phase = "complete";
      error = null;
      failureKind = null;
      wakeInterruptibleWait?.();
      await terminateAllProcesses();
      return emitUpdate();
    },
    waitForCompletion() {
      if (activeRunPromise) {
        return activeRunPromise;
      }
      return Promise.resolve(buildSnapshot());
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      currentRunToken += 1;
      wakeInterruptibleWait?.();
      process.off("exit", onProcessExitCleanup);
      await terminateAllProcesses();
    },
  };
}
