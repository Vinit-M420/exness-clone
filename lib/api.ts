// Small client for the REST API: base URL, bearer token, JSON, timeouts and
// session expiry handled in one place instead of in every component.

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? ""

const TOKEN_KEY = "token"

export function getToken(): string | null {
  if (typeof window === "undefined") return null
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearSession() {
  if (typeof window === "undefined") return
  localStorage.removeItem(TOKEN_KEY)
}

// True only if the token is a JWT whose `exp` has passed. Anything we can't
// decode is left for the server to judge.
export function isTokenExpired(token: string) {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))
    return typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()
  } catch {
    return false
  }
}

// Send the user to log in again, remembering why
export function redirectToLogin(reason: "expired" | "signed-out" = "expired") {
  clearSession()
  if (typeof window !== "undefined" && window.location.pathname !== "/login") {
    window.location.assign(reason === "expired" ? "/login?expired=1" : "/login")
  }
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown> = {}) {
    super(message)
  }
}

type ApiOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE"
  body?: unknown
  headers?: Record<string, string>
  // Attach the bearer token and treat 401 as "session over" (default true)
  auth?: boolean
  timeoutMs?: number
}

/**
 * fetch + JSON for the API. Resolves with the parsed body on 2xx; throws
 * ApiError (with the server's `message`) otherwise, or on network failure
 * / timeout (status 0).
 */
export async function apiFetch<T = Record<string, unknown>>(path: string, opts: ApiOptions = {}): Promise<T> {
  const { method = "GET", body, headers = {}, auth = true, timeoutMs = 15_000 } = opts

  const finalHeaders: Record<string, string> = { ...headers }
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json"
  if (auth) {
    const token = getToken()
    if (token) finalHeaders.Authorization = `Bearer ${token}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (err) {
    const timedOut = (err as Error)?.name === "AbortError"
    throw new ApiError(timedOut ? "The server took too long to respond" : "Can't reach the server - check your connection", 0)
  } finally {
    clearTimeout(timer)
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>

  if (res.status === 401 && auth) {
    redirectToLogin("expired")
    throw new ApiError("Your session has expired - please log in again", 401, data)
  }
  if (!res.ok) {
    const message = typeof data.message === "string" ? data.message : `Request failed (${res.status})`
    throw new ApiError(message, res.status, data)
  }
  return data as T
}

export function errorMessage(err: unknown, fallback = "Something went wrong") {
  return err instanceof Error && err.message ? err.message : fallback
}
