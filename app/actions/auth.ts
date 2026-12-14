'use server'

import { createHash, timingSafeEqual } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  createSessionToken,
  verifySessionToken,
} from '@/lib/session'

// Simple in-memory brute-force protection for the login form
const MAX_FAILS = 5
const WINDOW_MS = 5 * 60 * 1000
const failures = new Map<string, number[]>()

function recentFailures(ip: string): number[] {
  const now = Date.now()
  const recent = (failures.get(ip) ?? []).filter((t) => now - t < WINDOW_MS)
  failures.set(ip, recent)
  return recent
}

function passwordMatches(given: string, expected: string): boolean {
  // Hash first so lengths match and the comparison is constant-time
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

/** Next sets x-forwarded-proto for direct requests; a TLS reverse proxy sets it to https. */
function isHttps(headerStore: Headers): boolean {
  const proto = headerStore.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (proto) return proto === 'https'
  return headerStore.get('origin')?.startsWith('https://') ?? false
}

export async function login(prevState: { error: string } | null, formData: FormData) {
  const password = formData.get('password')
  const expectedPassword = process.env.APP_PASSWORD
  const headerStore = await headers()
  const ip = headerStore.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local'

  const recent = recentFailures(ip)
  if (recent.length >= MAX_FAILS) {
    return { error: 'Too many attempts. Try again in a few minutes.' }
  }
  // Count the attempt before checking so parallel requests can't bypass the limit
  recent.push(Date.now())

  if (!expectedPassword || typeof password !== 'string' || !passwordMatches(password, expectedPassword)) {
    return { error: 'Invalid password.' }
  }
  failures.delete(ip)

  const cookieStore = await cookies()
  cookieStore.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    // Browsers silently drop Secure cookies on plain http (e.g. http://192.168.x.x), which made
    // every request after login bounce back to /login. Only mark it Secure when served over https.
    secure: isHttps(headerStore) && process.env.INSECURE_COOKIES !== 'true',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  })

  redirect('/')
}

export async function logout() {
  const cookieStore = await cookies()
  cookieStore.delete(SESSION_COOKIE)
  redirect('/login')
}

export async function getSession(): Promise<{ authenticated: boolean }> {
  const cookieStore = await cookies()
  return { authenticated: await verifySessionToken(cookieStore.get(SESSION_COOKIE)?.value) }
}
