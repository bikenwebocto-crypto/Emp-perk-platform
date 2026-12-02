import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as merchant from '@/emails/templates/merchant'
import * as company from '@/emails/templates/company'
import * as internal from '@/emails/templates/internal'

// Templates intentionally not wired to a trigger yet. Shrink this list; never grow it silently.
const KNOWN_UNTRIGGERED = new Set(['m14StillHidden', 'm23AccountClosed', 'm27BranchLive', 'm28BranchOfferNeedsChange'])

function walk(dir: string, out: string[] = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(p) && !p.includes(join('src', 'emails', 'templates'))) out.push(p)
  }
  return out
}

const src = walk(join(__dirname, '..', '..', '..', 'src')).map((p) => readFileSync(p, 'utf8')).join('\n')
const names = [...Object.keys(merchant), ...Object.keys(company), ...Object.keys(internal)]
  .filter((n) => /^(m|c|i)\d\d|^companyCancellation/i.test(n))

describe('every email template has a production trigger', () => {
  it.each(names)('%s is referenced outside the template files', (name) => {
    const used = src.includes(name)
    if (KNOWN_UNTRIGGERED.has(name)) expect(used, `${name} is now used: remove from KNOWN_UNTRIGGERED`).toBe(false)
    else expect(used, `${name} has no trigger call site`).toBe(true)
  })
})
