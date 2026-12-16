import { invoke } from '@tauri-apps/api/core'
import { fetch } from '@tauri-apps/plugin-http'
import { useMcpStore } from '@/stores/mcp'
import type { MCPServerConfig } from './types'

type OAuth = NonNullable<MCPServerConfig['oauth']>
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function exchange(server: MCPServerConfig, options: OAuth, fields: Record<string, string>) {
  if (!server.url?.startsWith('https://') || new URL(options.tokenUrl).protocol !== 'https:') throw new Error('OAuth requires HTTPS')
  const response = await fetch(options.tokenUrl, {
    method: 'POST', maxRedirections: 0, signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: options.clientId, resource: server.url, ...fields }).toString(),
  })
  if (!response.ok) throw new Error('OAuth HTTP ' + response.status)
  const token: { access_token?: string; expires_in?: number; refresh_token?: string } = await response.json()
  if (!token.access_token) throw new Error('OAuth access token missing')
  const current = useMcpStore.getState().servers.find(s => s.id === server.id)
  if (!current || current.url !== server.url) throw new Error('MCP configuration changed')
  if (fields.grant_type === 'refresh_token' && current.oauth?.refreshToken !== options.refreshToken) {
    throw new Error('OAuth credentials changed')
  }
  const headers = new Headers(current.headers)
  headers.set('Authorization', 'Bearer ' + token.access_token)
  const update = {
    headers: Object.fromEntries(headers.entries()),
    oauth: { ...options, refreshToken: token.refresh_token ?? options.refreshToken,
      expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : undefined },
  }
  await useMcpStore.getState().updateServer(server.id, update)
  return { ...current, ...update }
}

export async function authorize(server: MCPServerConfig, options: OAuth) {
  const url = new URL(options.authorizationUrl)
  if (url.protocol !== 'https:' || !options.clientId || !server.url?.startsWith('https://')) throw new Error('OAuth requires HTTPS and a client ID')
  const verifier = encode(crypto.getRandomValues(new Uint8Array(48)))
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  url.search = new URLSearchParams({ response_type: 'code', client_id: options.clientId, resource: server.url,
    scope: options.scope ?? '', code_challenge: challenge, code_challenge_method: 'S256' }).toString()
  const [code, redirect] = await invoke<[string, string]>('mcp_authorize', {
    endpoint: url.href, state: encode(crypto.getRandomValues(new Uint8Array(32))),
  })
  return exchange(server, options, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier })
}

export async function refreshAuthorization(server: MCPServerConfig) {
  if (!server.oauth?.refreshToken) throw new Error('HTTP 401')
  return exchange(server, server.oauth, { grant_type: 'refresh_token', refresh_token: server.oauth.refreshToken })
}
