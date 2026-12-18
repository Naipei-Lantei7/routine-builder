import { generateVAPIDKeys } from 'web-push-neo'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/env'
import { pushSender } from '../src/push/send'

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url')

// What a browser's PushManager.subscribe() hands back.
async function browserSubscription() {
  const { publicKey } = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair
  return {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-device',
    keys: {
      p256dh: b64url((await crypto.subtle.exportKey('raw', publicKey)) as ArrayBuffer),
      auth: b64url(crypto.getRandomValues(new Uint8Array(16))),
    },
  }
}

const payload = { title: 'Stretch in 5 min', body: 'Morning · 07:15', tag: 't', url: '/#x' }

async function sender(status: number) {
  // The same key format scripts/setup-vapid.mjs stores.
  const keys = await generateVAPIDKeys()
  const fetchMock = vi.fn(async () => new Response(null, { status }))
  vi.stubGlobal('fetch', fetchMock)
  const send = pushSender({
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
  } as Env)!
  return { send, fetchMock, keys }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pushSender', () => {
  it('is off without VAPID keys', () => {
    expect(pushSender({} as Env)).toBeNull()
  })

  it('sends an encrypted (aes128gcm), VAPID-signed request to the subscription endpoint', async () => {
    const { send, fetchMock, keys } = await sender(201)

    const result = await send(await browserSubscription(), payload, { ttlSeconds: 1200 })

    expect(result).toEqual({ status: 201 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string | URL | Request, RequestInit]
    expect(String(url instanceof Request ? url.url : url)).toBe(
      'https://fcm.googleapis.com/fcm/send/test-device',
    )
    const headers = new Headers(init.headers)
    // RFC 8291 encoding, which every browser must support (Safari included).
    expect(headers.get('content-encoding')).toBe('aes128gcm')
    expect(headers.get('ttl')).toBe('1200')
    expect(headers.get('urgency')).toBe('high')
    // VAPID: a signed token plus the public key the browser subscribed with.
    const authorization = headers.get('authorization') ?? ''
    expect(authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+,\s*k=/)
    expect(authorization).toContain(`k=${keys.publicKey}`)
    // Encrypted: the text must not appear in the body.
    const body = new Uint8Array(await new Response(init.body).arrayBuffer())
    expect(new TextDecoder().decode(body)).not.toContain('Stretch')
  })

  it('reports a subscription the push service no longer knows', async () => {
    const { send } = await sender(410)
    expect(await send(await browserSubscription(), payload, { ttlSeconds: 60 })).toEqual({
      status: 410,
    })
  })
})
