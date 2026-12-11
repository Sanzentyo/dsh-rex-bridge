/** Rex interop tools: host inventory, session listing, command panes, and pane I/O. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { defineTool } from '@deepseek-ai/dsh-tools'

const execFileAsync = promisify(execFile)

/** Stable plugin name. */
export const name = 'rex-bridge'
/** Tools registry only: the bridge shells out to the Rex CLI. */
export const inject = ['tools']

/** One string result rendered as text. */
const textOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

/**
 * Register the Rex tools on the calling scope.
 * @param ctx - host plugin context providing the tools registry.
 * @param config - optional `rexBinary` and `timeoutSeconds` overrides.
 */
export function apply(ctx, config = {}) {
  const binary = typeof config.rexBinary === 'string' && config.rexBinary.length > 0 ? config.rexBinary : 'rex'
  const defaultTimeout = (Number.isFinite(config.timeoutSeconds) ? config.timeoutSeconds : 120) * 1000

  const hostArgs = host => (typeof host === 'string' && host.length > 0 ? ['-S', host] : [])

  const rex = async (args, signal, timeout = defaultTimeout, allowNonZero = false) => {
    try {
      const { stdout, stderr } = await execFileAsync(binary, args, {
        timeout,
        signal,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      })
      return { ok: true, stdout, stderr }
    } catch (error) {
      const code = typeof error.code === 'number' ? error.code : undefined
      if (allowNonZero && code !== undefined) {
        return {
          ok: true,
          stdout: typeof error.stdout === 'string' ? error.stdout : '',
          stderr: typeof error.stderr === 'string' ? error.stderr : '',
          exit: code,
        }
      }
      return {
        ok: false,
        code,
        killed: error.killed === true,
        stdout: typeof error.stdout === 'string' ? error.stdout : '',
        stderr: typeof error.stderr === 'string' ? error.stderr : '',
        message: error.message,
      }
    }
  }

  const failure = result => {
    if (result.ok) return undefined
    return [
      `rex failed${result.code === undefined ? '' : ` (exit ${String(result.code)})`}${result.killed ? ' after the timeout' : ''}`,
      result.message,
      result.stderr.trim(),
      result.stdout.trim(),
    ].filter(part => part.length > 0).join('\n')
  }

  const blockOf = stdout => {
    try {
      const parsed = JSON.parse(stdout)
      const ids = parsed?.block_ids
      if (Array.isArray(ids) && typeof ids[0] === 'string') return ids[0]
    } catch {}
    const match = /"block_ids"\s*:\s*\[\s*"([^"]+)"/u.exec(stdout)
    return match?.[1]
  }

  const format = result => (result.ok ? result.stdout.trim() : failure(result))

  ctx.tools.register(defineTool({
    name: 'rex_hosts',
    environment: 'independent',
    description: 'List the Rex hosts this machine can reach: label, endpoints, and how the host is stored.',
    parameters: {},
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async (_args, exec) => format(await rex(['hosts', '--json'], exec.signal, 30000)),
  }))

  ctx.tools.register(defineTool({
    name: 'rex_sessions',
    environment: 'independent',
    description: 'List Rex sessions on a host as JSON. Omit the host for the Rex server on this machine.',
    parameters: {
      host: { type: 'string', description: 'Host label from rex_hosts; omit for the local server.' },
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => format(await rex([...hostArgs(args.host), 'ls', '--json'], exec.signal, 30000)),
  }))

  ctx.tools.register(defineTool({
    name: 'rex_run',
    environment: 'independent',
    description: 'Run a command line in a new Rex pane on a host, wait for it to finish, and return the pane output. The command runs through the chosen shell, so shell syntax is allowed.',
    parameters: {
      command: { type: 'string', required: true, description: 'Command line to run inside the new pane.' },
      host: { type: 'string', description: 'Host label from rex_hosts; omit for the local server.' },
      shell: { type: 'string', description: 'Shell that receives the command (sh, bash, zsh, pwsh). Defaults to sh.' },
      label: { type: 'string', description: 'Pane label shown in the Rex app.' },
      timeout_seconds: { type: 'integer', description: 'Wait budget for the command, from 1 to 3600. Defaults to 120.' },
    },
    output: textOutput,
    timeoutMs: 3700000,
    execute: async (args, exec) => {
      const shell = typeof args.shell === 'string' && args.shell.length > 0 ? args.shell : 'sh'
      const isPowerShell = /(^|[/\\])(pwsh|powershell)(\.exe)?$/iu.test(shell)
      const shellArgv = isPowerShell ? ['-Command', args.command] : ['-c', args.command]
      const waitSeconds = Number.isInteger(args.timeout_seconds) ? Math.min(Math.max(args.timeout_seconds, 1), 3600) : 120
      const argv = [...hostArgs(args.host), 'run', '--json', '--wait']
      if (typeof args.label === 'string' && args.label.length > 0) argv.push('--label', args.label)
      argv.push('--', shell, ...shellArgv)
      const result = await rex(argv, exec.signal, waitSeconds * 1000 + 30000)
      const block = blockOf(result.stdout ?? '')
      if (result.ok && block === undefined) return format(result)
      const header = result.ok
        ? ''
        : `command exited ${String(result.exit ?? result.code)}${result.killed ? ' (wait timed out)' : ''}\n`
      if (block === undefined) return `${header}${format(result)}`
      const captured = await rex([...hostArgs(args.host), 'capture', '-b', block, '--trim'], exec.signal, 60000)
      return `${header}block ${block}\n${format(captured)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'rex_capture',
    environment: 'independent',
    description: 'Read the screen and scrollback of one Rex pane as plain text.',
    parameters: {
      block: { type: 'string', required: true, description: 'Pane (block) ID, such as block:01a2… .' },
      host: { type: 'string', description: 'Host label from rex_hosts; omit for the local server.' },
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => format(await rex([...hostArgs(args.host), 'capture', '-b', args.block, '--trim'], exec.signal, 60000)),
  }))

  ctx.tools.register(defineTool({
    name: 'rex_send',
    environment: 'independent',
    description: 'Type text into a Rex pane and, unless disabled, press Enter afterward.',
    parameters: {
      block: { type: 'string', required: true, description: 'Pane (block) ID, such as block:01a2… .' },
      text: { type: 'string', required: true, description: 'Text to type exactly as given.' },
      enter: { type: 'boolean', description: 'Press Enter after the text. Defaults to true.' },
      host: { type: 'string', description: 'Host label from rex_hosts; omit for the local server.' },
    },
    output: textOutput,
    execute: async (args, exec) => {
      const prefix = hostArgs(args.host)
      const sent = await rex([...prefix, 'send', '-b', args.block, args.text], exec.signal, 30000)
      if (!sent.ok) return format(sent)
      if (args.enter === false) return 'sent'
      const entered = await rex([...prefix, 'send-key', '-b', args.block, 'enter'], exec.signal, 30000)
      return entered.ok ? 'sent + enter' : format(entered)
    },
  }))
}
