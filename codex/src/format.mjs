// Words and marks every view shares, and the two text views: the terminal's status line and
// the Markdown panel. The app's panel (ui/panel.html) draws the same snapshot itself.
import { isLive } from './desk.mjs'

const FAILED = ['failure', 'timed_out', 'startup_failure']
const NEUTRAL = { action_required: 'waiting for approval', neutral: 'neutral', stale: 'stale', skipped: 'skipped', cancelled: 'cancelled' }
export const short = repo => repo.split('/')[1] ?? repo

export function clock(t) {
  const s = Math.max(0, Math.round(t / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function mark(status, conclusion) {
  if (status !== 'completed') return status === 'in_progress' ? '●' : '○'
  if (conclusion === 'success') return '✓'
  if (conclusion === 'cancelled') return '■'
  if (conclusion === 'action_required') return '!'
  if (NEUTRAL[conclusion]) return '–'
  return '✗'
}
const steps = r => {
  const all = r.jobs.flatMap(j => j.steps)
  return { done: all.filter(s => s.status === 'completed').length, total: all.length }
}
const failedStep = r => r.jobs.flatMap(j => j.steps).find(s => FAILED.includes(s.conclusion))
/** One short sentence on a run: where it is, or how it ended. */
export function runWords(r, now) {
  if (isLive(r)) {
    if (r.status !== 'in_progress') return r.status === 'waiting' ? 'waiting for approval' : 'queued'
    const cur = r.jobs.flatMap(j => j.steps).find(s => s.status === 'in_progress')
    const { done, total } = steps(r)
    return `${total ? `${done}/${total} ` : ''}${cur ? `${cur.name} ` : ''}${clock(now - r.startedAt)}`
  }
  const took = clock(r.endedAt - r.startedAt)
  if (r.conclusion === 'success') return `done in ${took}`
  if (NEUTRAL[r.conclusion]) return NEUTRAL[r.conclusion]
  const s = failedStep(r)
  return `failed${s ? ` at "${s.name}"` : ''} after ${took}`
}

// --- The terminal's status line: a small tree of rows (see Codex's create-statusline skill) ---

const HOLD_MS = 60_000
const txt = (s, props) => (props ? { type: 'text', props, children: [s] } : { type: 'text', children: [s] })
const row = children => ({ type: 'row', props: { gap: 2 }, children })
const cut = (s, n) => {
  const chars = Array.from(s)
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s
}
const dim = { color: 'status-metadata' }

function runItem(r, now) {
  const bad = !isLive(r) && FAILED.includes(r.conclusion)
  const color = isLive(r) ? 'blue' : bad ? 'red' : r.conclusion === 'success' ? 'green' : undefined
  const label = `${mark(r.status, r.conclusion)} ${cut(r.name, 24)}`
  const name = color ? txt(label, { color }) : txt(label)
  return [r.url.startsWith('https://') ? { type: 'link', props: { href: r.url }, children: [name] } : name, txt(cut(runWords(r, now), 48))]
}

/** At most three rows: up to two of runs, one of the clone. */
export function statusLine(snap, cwd = '') {
  const { now } = snap
  const rows = []
  const runs = snap.repos.flatMap(b => b.runs.map(r => ({ b, r })))
  const live = runs.filter(x => isLive(x.r))
  const failed = runs.filter(x => !isLive(x.r) && FAILED.includes(x.r.conclusion) && !runs.some(y => y.r.repo === x.r.repo && y.r.name === x.r.name && y.r.branch === x.r.branch && y.r.startedAt > x.r.startedAt))
  const done = runs.filter(x => !isLive(x.r) && !failed.includes(x) && now - x.r.endedAt < HOLD_MS)
  const top = [...live, ...failed, ...done]
  const many = snap.repos.length > 1
  for (const { b, r } of top.slice(0, 2)) {
    const items = [txt('GitHub', { weight: 'bold' }), ...(many ? [txt(short(b.repo))] : []), ...runItem(r, now)]
    if (r === top[1]?.r && top.length > 2) items.push(txt(`+${top.length - 2} more`, dim))
    rows.push(row(items))
  }
  const waiting = snap.repos.find(b => b.waiting)
  if (!top.length && waiting) rows.push(row([txt('GitHub', { weight: 'bold' }), txt(`○ ${short(waiting.repo)}: waiting for a run`, { color: 'blue' })]))
  if (!rows.length && snap.problem) rows.push(row([txt('GitHub', { weight: 'bold' }), txt(cut(snap.problem, 90), { color: 'yellow' })]))
  // The clone of this folder, else the one used last.
  const inside = d => d && cwd && (cwd === d || cwd.replace(/\\/g, '/').startsWith(`${d.replace(/\\/g, '/')}/`))
  const local = snap.repos.find(b => b.local && inside(b.local.dir)) ?? snap.repos.find(b => b.local)
  const items = []
  if (local) {
    const l = local.local
    items.push(txt(`${short(local.repo)} ${l.branch}`, { color: 'status-branch' }))
    if (l.ahead || l.behind) items.push(txt([l.ahead ? `↑${l.ahead}` : '', l.behind ? `↓${l.behind}` : ''].filter(Boolean).join(' ')))
    if (l.total) items.push(txt(`${plural(l.total, 'file')} changed`))
    if (l.unpushed.length) items.push(txt(`${plural(l.unpushed.length, 'commit')} not pushed`))
  }
  for (const b of snap.repos) {
    for (const p of b.pulls.filter(x => x.state === 'open' || x.state === 'draft').slice(0, 2)) {
      const m = { ok: ' ✓', fail: ' ✗', running: ' ●', approval: ' !' }[p.checks] ?? ''
      const t = txt(`PR #${p.number}${m}`, p.checks === 'fail' ? { color: 'red' } : undefined)
      if (items.length < 8) items.push(p.url.startsWith('https://') ? { type: 'link', props: { href: p.url }, children: [t] } : t)
    }
  }
  if (items.length) rows.push(row(items))
  if (!rows.length) return row([txt('GitHub', { weight: 'bold' }), txt('nothing yet in this chat', dim)])
  return rows.length === 1 ? rows[0] : { type: 'col', props: { gap: 0 }, children: rows }
}

// --- The panel as Markdown, for the terminal's sidebar ---

// Names come from GitHub and may hold anything: no markup of theirs gets through.
const esc = s => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/[\\`*_{}[\]<>#|~!]/g, '\\$&')
// The sidebar prints a link's address after its text, so addresses get a line of their own.
const address = (url, out) => {
  if (/^https:\/\/github\.com\/[^\s()<>]*$/.test(url)) out.push(`<${url}>`, '')
}
const SIGN = { added: 'A', removed: 'D', renamed: 'R', untracked: '?', conflict: 'U' }
const size = f => (f.additions || f.deletions ? ` +${f.additions} −${f.deletions}` : '')
function files(list, total, cap, out, pad = '') {
  for (const f of list.slice(0, cap)) out.push(`${pad}- ${SIGN[f.status] ?? 'M'} ${esc(f.name)}${size(f)}`)
  if (total > cap) out.push(`${pad}- ${total - cap} more`)
}
const bar = ({ done, total }) => {
  const n = total ? Math.round((done / total) * 20) : 0
  return `${'█'.repeat(n)}${'░'.repeat(20 - n)}`
}
const ago = (now, at) => {
  const m = Math.floor((now - at) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : plural(Math.floor(m / 1440), 'day') + ' ago'
}

/** The whole panel. */
export function markdown(snap) {
  const { now } = snap
  const out = ['# GitHub', '']
  if (snap.problem) out.push(`> ${esc(snap.problem)}`, '')
  if (!snap.repos.length) out.push('Nothing yet. Pushes, workflow runs and pull requests of this chat show here.', '')
  for (const b of snap.repos) {
    out.push(`## ${esc(b.repo)}`, '')
    if (b.problem) out.push(`> ${esc(b.problem)}`, '')
    if (b.waiting && !b.runs.some(isLive)) out.push('○ Waiting for a run…', '')
    if (b.runs.length) {
      out.push('### Actions', '')
      b.runs.forEach((r, i) => {
        out.push(`**${mark(r.status, r.conclusion)} ${esc(r.name)}** ${esc(runWords(r, now))}`, '')
        out.push(`${esc(r.event)} · ${esc(r.branch)} · ${esc(r.sha)}`, '')
        address(r.url, out)
        const n = steps(r)
        if (isLive(r) && n.total) out.push(`\`${bar(n)}\` ${n.done}/${n.total}`, '')
        // Steps of the newest run, of live ones and of failed ones.
        if (i > 0 && !isLive(r) && !FAILED.includes(r.conclusion)) return
        let left = 40
        for (const j of r.jobs) {
          if (left <= 0) break
          if (r.jobs.length > 1) out.push(`- ${mark(j.status, j.conclusion)} **${esc(j.name)}**`)
          const pad = r.jobs.length > 1 ? '  ' : ''
          for (const s of j.steps.slice(0, left)) {
            const t = s.startedAt ? ` ${clock((s.endedAt || now) - s.startedAt)}` : ''
            out.push(`${pad}- ${mark(s.status, s.conclusion)} ${esc(s.name)}${t}`)
          }
          left -= j.steps.length + 1
        }
        if (left < 0) out.push(`- ${-left} more on GitHub`)
        out.push('')
      })
    }
    if (b.pulls.length || b.pullsDenied) {
      out.push('### Pull requests', '')
      if (b.pullsDenied) out.push('The token cannot read them: it needs Pull requests (read).', '')
      for (const p of b.pulls) {
        const files_ = p.files >= 0 ? ` · ${plural(p.files, 'file')}` : ''
        out.push(`**#${p.number} ${esc(p.title)}** ${p.state}`, '', `${esc(p.head)} → ${esc(p.base)}${files_}`, '')
        address(p.url, out)
        for (const c of p.checkList.slice(0, 6)) out.push(`- ${mark(c.status, c.conclusion)} ${esc(c.name)}`)
        if (p.checkList.length) out.push('')
      }
    }
    if (b.commits.length || b.commitsDenied) {
      out.push('### Commits', '')
      if (b.commitsDenied) out.push('The token cannot read them: it needs Contents (read).', '')
      b.commits.slice(0, 5).forEach((c, i) => {
        out.push(`**${esc(c.sha)}** ${esc(c.title)}`, '', `${esc(c.branch)} · ${esc(c.author)} · ${ago(now, c.at)}${c.files >= 0 ? ` · ${plural(c.files, 'file')} +${c.additions} −${c.deletions}` : ''}`, '')
        if (i === 0 && c.fileList.length) {
          files(c.fileList, c.files, 5, out)
          out.push('')
        }
      })
    }
    if (b.local) {
      const l = b.local
      out.push('### Local', '')
      const where = !l.upstream ? 'not on GitHub yet' : l.ahead || l.behind ? [l.ahead ? `${l.ahead} ahead` : '', l.behind ? `${l.behind} behind` : ''].filter(Boolean).join(', ') : 'up to date with GitHub'
      out.push(`${esc(l.branch)} · ${where}`, '')
      if (l.total) {
        files(l.files, l.total, 10, out)
        out.push('')
      } else out.push('No changed files.', '')
      if (l.unpushed.length) {
        out.push('Not pushed:', '')
        for (const c of l.unpushed.slice(0, 5)) out.push(`- ${esc(c.sha)} ${esc(c.title)}`)
        if (l.unpushed.length > 5) out.push(`- ${l.unpushed.length - 5} more`)
        out.push('')
      }
    }
  }
  return `${out.join('\n').trim()}\n`
}

// Names from GitHub go to the model as short quoted data, never as lines of their own.
const quoted = s => JSON.stringify(cut(String(s).replace(/[^\p{L}\p{N} ._\-/#()]/gu, ' ').replace(/\s+/g, ' ').trim(), 40))
const states = { ok: 'checks passed', fail: 'checks failed', running: 'checks running', approval: 'checks wait for approval' }
/** The answer of show_github for the model: what is there now, in a few lines. */
export function summary(snap) {
  if (!snap.repos.length) return 'Nothing on GitHub in this chat yet.'
  return snap.repos
    .map(b => {
      const parts = []
      if (b.problem) parts.push(b.problem)
      if (b.waiting) parts.push('waiting for a run')
      for (const r of b.runs.slice(0, 3)) {
        const { done, total } = steps(r)
        parts.push(`run ${quoted(r.name)} on ${quoted(r.branch)}: ${isLive(r) ? `running, ${done} of ${total} steps` : String(r.conclusion).replace(/\W/g, ' ').slice(0, 30)}`)
      }
      for (const p of b.pulls.slice(0, 3)) parts.push(`PR #${p.number} ${p.state}${states[p.checks] ? `, ${states[p.checks]}` : ''}`)
      if (b.local) parts.push(`local clone on ${quoted(b.local.branch)}: ${b.local.total} changed, ${b.local.unpushed.length} not pushed`)
      return `${b.repo}: ${parts.join('; ') || 'followed'}`
    })
    .join('\n')
}
