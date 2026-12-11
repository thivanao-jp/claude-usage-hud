import { describe, expect, it } from 'vitest'
import { join } from 'path'
import { homedir } from 'os'
import { cliLaunch, CliNotFoundError } from './cliCommand'

describe('shared CLI launch', () => {
  it('prepends Homebrew and extra user bins on macOS without a shell', () => {
    const launch = cliLaunch({
      name: 'gh',
      args: ['auth', 'token'],
      overrideEnv: 'GH_BIN',
      platform: 'darwin',
      env: { PATH: '/usr/bin', GH_BIN: '' },
      extraPath: [join(homedir(), '.local', 'bin')],
    })
    expect(launch.command).toBe('gh')
    expect(launch.args).toEqual(['auth', 'token'])
    expect(launch.env.PATH?.split(':').slice(0, 3)).toEqual([
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ])
  })

  it('runs a Windows npm shim through cmd without putting the path in the command text', () => {
    const shim = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\agy.cmd'
    const launch = cliLaunch({
      name: 'agy',
      args: ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'],
      platform: 'win32',
      env: { PATH: 'C:\\Users\\Jane Doe\\AppData\\Roaming\\npm', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      isFile: path => path === shim,
      shimEnvKey: 'CLAUDE_USAGE_HUD_AGY_CMD',
      extraEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    })
    expect(launch.command).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(launch.windowsVerbatimArguments).toBe(true)
    expect(launch.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(launch.env.CLAUDE_USAGE_HUD_AGY_CMD).toBe(shim)
    expect(launch.args.join(' ')).not.toContain(shim)
    expect(launch.args[4]).toContain('%CLAUDE_USAGE_HUD_AGY_CMD%')
    expect(launch.args[4]).not.toContain('--disable-slash-commands')
  })

  it('finds gh.exe under an extra Program Files directory', () => {
    const binary = 'C:\\Program Files\\GitHub CLI\\gh.exe'
    const launch = cliLaunch({
      name: 'gh',
      args: ['auth', 'token'],
      platform: 'win32',
      env: { PATH: 'C:\\Windows' },
      extraPath: ['C:\\Program Files\\GitHub CLI'],
      isFile: path => path === binary,
    })
    expect(launch.command).toBe(binary)
    expect(launch.args).toEqual(['auth', 'token'])
  })

  it('does not search the working directory', () => {
    expect(() => cliLaunch({
      name: 'agy',
      args: ['--version'],
      platform: 'win32',
      env: { PATH: ';.;relative' },
      isFile: () => true,
    })).toThrow(CliNotFoundError)
  })
})
