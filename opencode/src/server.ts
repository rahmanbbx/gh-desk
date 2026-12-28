import { Plugin } from '@opencode/plugin'
import { WATCH } from './tracker.js'

// The panel lives in the terminal (tui.tsx) and hears of this call there, like of any other.
export default Plugin.define({
  id: 'gh-desk',
  setup: async context => {
    await context.tool.transform(tools =>
      tools.add({
        name: WATCH,
        description:
          'Show GitHub Actions runs of a repository live in the GitHub panel beside the chat. Pushes are noticed by themselves ' +
          '(git push, a script that pushes, GitHub MCP writes). Call it right after you start a workflow some other way: ' +
          'a workflow_dispatch or re-run from a script, curl or the web.',
        input: {
          type: 'object',
          properties: { repo: { type: 'string', description: 'owner/name, e.g. octocat/hello-world' } },
          required: ['repo'],
          additionalProperties: false,
        },
        execute: async (input: any) => ({
          content: [{ type: 'text', text: `Asked the GitHub panel to follow ${String(input?.repo ?? '')}. It shows the runs if this chat is open in a terminal.` }],
        }),
      } as any),
    )
  },
})
