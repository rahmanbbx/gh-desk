import { expect, test } from 'bun:test'
import { request, run } from '../src/system.js'

test('programs the plugin starts get no token', async () => {
  process.env.GITHUB_TOKEN = 'secret-1'
  process.env.GH_TOKEN = 'secret-2'
  try {
    const { stdout } = await run([process.execPath, '-e', 'console.log(JSON.stringify(process.env))'], 5000)
    expect(stdout).not.toContain('secret-')
  } finally {
    delete process.env.GITHUB_TOKEN
    delete process.env.GH_TOKEN
  }
})

test('a failed program is an exit code, a missing one an error', async () => {
  expect((await run([process.execPath, '-e', 'process.exit(3)'], 5000)).exitCode).toBe(3)
  await expect(run(['no-such-program-here'], 5000)).rejects.toThrow()
})

test('the token goes to api.github.com only', async () => {
  for (const url of ['https://api.github.com.example.com/x', 'https://api.github.com@example.com/', 'http://api.github.com/x']) {
    await expect(request(url, {})).rejects.toThrow('api.github.com only')
  }
})
