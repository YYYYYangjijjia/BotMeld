import { watchVisuals } from './visuals.ts';
import { takeVolcIam } from './volc-iam.ts';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { listenForPairing, managementInvite } from './ssh-pairing.ts';
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { codeOf, Fault, safeId } from './common.ts';
import { createCodexProvider } from './native/codex.ts';
import { createClaudeProvider } from './native/claude.ts';
import { createAntigravityProvider } from './native/agy.ts';
import { jobNodes, jobProfiles } from './work/job-runner.ts';
import { monitorTargets } from './monitors/probes.ts';
import { deferredCodex } from './codex/host.ts';
import { modelDefaults } from './work/model-defaults.ts';
import { nativeLimits } from './harness.ts';
import { Runtime, workspaceKey } from './runtime.ts';
import { Store } from './store.ts';
import { listen } from './http.ts';
import { serverFolders } from './project-files.ts';

function stateFile(cwd: string) {
  const dir = process.env.BOTMELD_STATE_DIR ?? join(homedir(), '.local', 'state', 'botmeld');
  if (!isAbsolute(dir)) throw new Fault('absolute_state_dir_required');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & 0o077)
    throw new Fault('private_state_dir_required');
  const local = relative(cwd, realpathSync(dir));
  if (local !== '..' && !local.startsWith('../')) throw new Fault('state_inside_workspace');
  const file = join(dir, 'server.sqlite');
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (
    existing &&
    (!existing.isFile() || existing.nlink !== 1 || existing.uid !== info.uid || existing.mode & 0o077)
  )
    throw new Fault('private_database_required');
  return file;
}

function memoryPressure() {
  const available = readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)\s+kB$/m);
  return !!available && Number(available[1]) < 256 * 1024;
}

async function main() {
  if (process.platform !== 'linux') throw new Fault('linux_host_required');
  process.umask(0o077);
  const desktop = process.argv.includes('--desktop');
  if (desktop && (!process.stdin.isTTY || !process.stdout.isTTY))
    throw new Fault('interactive_terminal_required');
  const initial = join(homedir(), '.local', 'share', 'botmeld', 'workspace');
  if (desktop && process.env.BOTMELD_WORKDIR === undefined)
    mkdirSync(initial, { recursive: true, mode: 0o700 });
  const dir = process.env.BOTMELD_WORKDIR ?? (desktop ? initial : undefined);
  if (!dir || !isAbsolute(dir) || !statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new Fault('absolute_workdir_required');
  const token = process.env.BOTMELD_TOKEN ?? (desktop ? randomBytes(32).toString('base64url') : '');
  delete process.env.BOTMELD_TOKEN;
  const speechKey = process.env.BOTMELD_DOUBAO_API_KEY;
  delete process.env.BOTMELD_DOUBAO_API_KEY;
  const speechProject = process.env.BOTMELD_VOLC_SPEECH_PROJECT?.trim() || 'default';
  delete process.env.BOTMELD_VOLC_SPEECH_PROJECT;
  let billing;
  try {
    billing = takeVolcIam(process.env);
  } catch (error) {
    console.error('Shared Volcengine IAM unavailable', codeOf(error));
  }
  const cwd = realpathSync(dir);
  const approval = process.env.BOTMELD_APPROVAL_POLICY ?? 'never';
  if (approval !== 'never' && approval !== 'untrusted' && approval !== 'on-request')
    throw new Fault('invalid_approval_policy');
  const socket = process.env.BOTMELD_MANAGED_CODEX_SOCKET;
  const member = process.env.BOTMELD_MANAGED_CODEX_MEMBER;
  const sharedWrite = process.env.BOTMELD_MANAGED_CODEX_WRITE;
  if (
    (sharedWrite && (!socket || !['0', '1'].includes(sharedWrite))) ||
    !!socket !== !!member ||
    (socket && !isAbsolute(socket))
  )
    throw new Fault('invalid_shared_host');
  const file = stateFile(cwd);
  const fileRoots = process.env.BOTMELD_FILE_ROOTS ?? '';
  const writeRoots = process.env.BOTMELD_FILE_WRITE_ROOTS;
  delete process.env.BOTMELD_FILE_WRITE_ROOTS;
  delete process.env.BOTMELD_FILE_ROOTS;
  const options = {
    attachmentMiB: Number(process.env.BOTMELD_ATTACHMENT_MIB ?? 128),
    attachmentCount: Number(process.env.BOTMELD_ATTACHMENT_COUNT ?? 16),
    extensions: {
      billing,
      root:dirname(file),env:process.env,
      mcp:{stdio:process.env.BOTMELD_MCP_STDIO ? JSON.parse(process.env.BOTMELD_MCP_STDIO) : undefined},
      oauth:process.env.BOTMELD_MCP_OAUTH ? JSON.parse(process.env.BOTMELD_MCP_OAUTH) : undefined,
      trusted:process.env.BOTMELD_MCP_TRUSTED ? JSON.parse(process.env.BOTMELD_MCP_TRUSTED) : undefined,
    },
    chatEngines: {
      root: join(dirname(file), 'chat-engines'),
      antigravityWorkspaceResume: process.env.BOTMELD_ANTIGRAVITY_WORKSPACE_RESUME === '1',
    },
    sharedCodex: socket
      ? { socket, memberId: safeId(member), workspaceWrite: sharedWrite === '1' }
      : undefined,
    launch: deferredCodex(cwd, process.env.BOTMELD_NATIVE_SUBAGENTS === '1'),
    harness: nativeLimits(process.env),
    modelDefaults: modelDefaults(process.env),
    dreamDefaults: {
      model: process.env.BOTMELD_DREAM_MODEL || 'gpt-6-luna',
      effort: process.env.BOTMELD_DREAM_EFFORT || 'medium',
      resetOnce: process.env.BOTMELD_DREAM_RESET_ONCE === '1',
      crossEngine: process.env.BOTMELD_DREAM_CROSS_ENGINE === '1',
    },
    projectCommandReviewer: process.env.BOTMELD_PROJECT_COMMAND_REVIEW === 'owner',
    fixedApproval: process.env.BOTMELD_APPROVAL_POLICY === undefined ? undefined : approval as 'never' | 'untrusted' | 'on-request',
    nativeProviders: [
      createCodexProvider(process.env.BOTMELD_CODEX_CONTROL_SOCKET),
      createClaudeProvider(),
      createAntigravityProvider(),
    ],
    autoRegister: true,
    jobs: {profiles:jobProfiles(process.env.BOTMELD_JOBS_FILE,cwd),nodes:jobNodes(process.env.BOTMELD_JOB_NODES_FILE,cwd)},
    monitorTargets: monitorTargets(process.env.BOTMELD_MONITORS_FILE, cwd),
    approvalTtlMs: 24 * 60 * 60 * 1000,
    pressure: memoryPressure,
    idleCompact: process.env.BOTMELD_IDLE_COMPACT !== '0',
    workerRotation: process.env.BOTMELD_WORKER_ROTATION !== '0',
    historyChars: Number(process.env.BOTMELD_HISTORY_CHARS ?? 3600),
    maxHosts: Number(process.env.BOTMELD_MAX_HOSTS ?? 4),
    session: {
      ...(approval === 'never' ? {} : { approvalPolicy: approval as 'untrusted' | 'on-request' }),
      instructions:
        'You are a managed BotMeld assistant. Ask the user with botmeld_ask when a decision is required. Use managed work_job for long project runs. Keep native shell commands in the foreground; never detach them yourself.',
    },
  };
  const store = new Store(
    file,
    workspaceKey(options),
    Date.now,
    () => workspaceKey({ ...options, harness: undefined }),
  );
  const stopVisuals=watchVisuals(store);
  let stopPairing: (() => void) | undefined;
  try {
    const folders = serverFolders(fileRoots, [cwd, dirname(file)], writeRoots, store.db);
    const runtime = new Runtime(store, options);
    if (process.env.BOTMELD_SSH_PAIRING_URL) {
      stopPairing = await listenForPairing(
        runtime.devices,
        dirname(file),
        process.env.BOTMELD_SSH_PAIRING_URL,
      );
    }
    const server = await listen(runtime, {
      token,
      folders,
      publicOrigin: process.env.BOTMELD_SSH_PAIRING_URL,
      speech: { directory: dirname(file), apiKey: speechKey, billing, speechProject },
      port: Number(process.env.BOTMELD_PORT ?? (desktop ? 47380 : 0)),
    });
    console.log('BotMeld Server listening on loopback, port', server.port);
    await new Promise<void>((resolve) => {
      if (desktop) {
        const terminal = createInterface({ input: process.stdin, output: process.stdout });
        const issue = () => {
          try {
            const invite = managementInvite(runtime.devices);
            process.stdout.write('管理设备配对码（3 分钟内一次有效，仅粘贴到自己的客户端）\n');
            process.stdout.write(invite + '\n');
          } catch (e) {
            console.error('暂时无法签发配对码', codeOf(e));
          }
        };
        console.log('工作目录', cwd);
        console.log('按回车重新签发配对码，按 Ctrl+C 关闭服务。');
        console.log('升级准备 prepare-upgrade · 检查 upgrade-status · 解除 cancel-upgrade');
        terminal.on('line',line=>{
          const cmd=line.trim();
          if(!cmd)return issue();
          if(['prepare-upgrade','cancel-upgrade','upgrade-status'].includes(cmd))
            console.log(JSON.stringify(runtime.maintenance(cmd==='upgrade-status'?undefined:cmd==='prepare-upgrade')));
        });
        terminal.once('SIGINT', () => terminal.close());
        terminal.once('close', resolve);
        issue();
      }
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
    await server.close();
  } finally {
    stopVisuals();
    stopPairing?.();
    store.close();
  }
}

main().catch((e: unknown) => {
  console.error('BotMeld Server stopped', codeOf(e));
  process.exitCode = 1;
});
