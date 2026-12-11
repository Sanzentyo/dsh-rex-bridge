# dsh-rex-bridge

DeepSeek Harness tools that drive the [Rex](https://rex.app) CLI. The plugin registers five
host tools, so a DSH agent can inspect and operate Rex panes on this machine or on any host
`rex hosts` knows.

| Tool | Effect |
|---|---|
| `rex_hosts` | `rex hosts --json`: reachable hosts and their endpoints |
| `rex_sessions` | `rex [-S host] ls --json`: Rex sessions on a host |
| `rex_run` | `rex [-S host] run --wait --json -- <shell> -c <command>` then `rex capture`: run a command in a new pane and return its output |
| `rex_capture` | `rex [-S host] capture -b <block> --trim`: read a pane |
| `rex_send` | `rex [-S host] send` plus `send-key enter`: type into a pane |

The bridge shells out to the `rex` binary (`rexBinary` config overrides the name or path) and
never speaks the Rex socket protocol directly, so it follows the CLI the user already runs.

## Install

```sh
dsh plugin --profile web add https://github.com/Sanzentyo/dsh-rex-bridge
```

The bundle patch mounts `rex-bridge`. A profile that must not drive Rex disables the row by id:

```yaml
- id: rex-bridge
  disabled: true
```

## Notes

- `rex_run` uses `--wait`, so the tool call lasts as long as the command (default budget 120 s,
  `timeout_seconds` up to 3600). The pane keeps running if the wait times out.
- The command runs through a shell (`sh` by default, `pwsh` on Windows hosts). Pass `shell` when
  the host's default differs.
- The plugin needs only `@deepseek-ai/dsh-tools`, which the profile installs as a plain dependency.
