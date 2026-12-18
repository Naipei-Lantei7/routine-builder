// Generates a Web Push (VAPID) key pair and stores it where the Worker reads it.
//
//   node scripts/setup-vapid.mjs --dev   writes both keys to .dev.vars (local dev)
//   node scripts/setup-vapid.mjs         stores both as Cloudflare secrets (production)
//
// Run it once per environment. A new key pair invalidates every existing push
// subscription, so devices must turn reminders on again afterwards.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateVAPIDKeys } from 'web-push-neo'

// The same library that signs pushes generates the keys, so the formats match.
const { publicKey, privateKey } = await generateVAPIDKeys()
const apiDir = join(import.meta.dirname, '..')

if (process.argv.includes('--dev')) {
  const file = join(apiDir, '.dev.vars')
  const kept = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^VAPID_(PUBLIC|PRIVATE)_KEY=/.test(line))
        .join('\n')
        .trimEnd()
    : ''
  writeFileSync(
    file,
    `${kept}\nVAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}\n`.trimStart(),
  )
  console.log('Wrote VAPID keys to .dev.vars')
} else {
  for (const [name, value] of [
    ['VAPID_PUBLIC_KEY', publicKey],
    ['VAPID_PRIVATE_KEY', privateKey],
  ]) {
    const result = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'put', name], {
      input: value,
      stdio: ['pipe', 'inherit', 'inherit'],
      cwd: apiDir,
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
  console.log('Stored VAPID keys as Worker secrets.')
}
