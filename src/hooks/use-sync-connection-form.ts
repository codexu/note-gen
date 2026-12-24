'use client'

import { useEffect, useRef, useState } from 'react'
import { Store } from '@tauri-apps/plugin-store'
import useSyncStore from '@/stores/sync'
import useSettingStore from '@/stores/setting'
import { testS3Connection } from '@/lib/sync/s3'
import { testWebDAVConnection } from '@/lib/sync/webdav'
import type { S3Config, WebDAVConfig } from '@/types/sync'

function fingerprint(config: S3Config | WebDAVConfig | undefined) {
  return config && JSON.stringify(config, Object.keys(config).sort())
}

function complete(config: S3Config | WebDAVConfig) {
  return 'url' in config ? config.url && config.username && config.password
    : config.accessKeyId && config.secretAccessKey && config.region && config.bucket
}

function probe(config: S3Config | WebDAVConfig) {
  return 'url' in config ? testWebDAVConnection(config) : testS3Connection(config)
}

export function useSyncConnectionForm<T extends S3Config | WebDAVConfig>(
  platform: 's3' | 'webdav', defaults: T,
) {
  const [config, setConfig] = useState(defaults)
  const [isConnecting, setConnecting] = useState(false)
  const [failed, setFailed] = useState(false)
  const [owner] = useState(() => Symbol(platform))
  const draft = useSyncStore(state => state.connectionDrafts[platform] === owner)
  const version = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const canProbe = useRef(true)
  const baseline = useRef<string | undefined>(undefined)
  const loaded = useRef(false)
  const writes = useRef(Promise.resolve())
  const key = platform + 'SyncConfig'

  useEffect(() => {
    const request = ++version.current
    void Store.load('store.json').then(store => store.get<T>(key)).then(saved => {
      if (request !== version.current) return
      baseline.current = fingerprint(saved)
      loaded.current = true
      if (saved) setConfig(saved)
    }).catch(() => {
      if (request === version.current) setFailed(true)
    })
    return () => {
      version.current++
      clearTimeout(timer.current)
      useSyncStore.setState(state => state.connectionDrafts[platform] !== owner ? state
        : { connectionDrafts: { ...state.connectionDrafts, [platform]: undefined } })
    }
  }, [key, owner, platform])

  function schedule(next: T, manual: boolean) {
    clearTimeout(timer.current)
    const revision = ++version.current
    useSyncStore.setState(state => ({ connectionDrafts: { ...state.connectionDrafts, [platform]: owner } }))
    const current = () => revision === version.current && useSyncStore.getState().connectionDrafts[platform] === owner
    // Never send a saved secret to a newly typed endpoint. Editing the active
    // connection also requires an explicit test before replacing its settings.
    const automatic = canProbe.current && loaded.current && useSettingStore.getState().primaryBackupMethod !== platform
    setFailed(false)
    setConnecting(Boolean(manual || (automatic && complete(next))))
    if (!manual && (!automatic || !complete(next))) return
    const checkAndSave = async () => {
      if (!current()) return
      const store = await Store.load('store.json')
      const saved = fingerprint(await store.get<T>(key))
      if (!current()) return
      if (loaded.current && saved !== baseline.current) throw new Error('Connection changed')
      if (!await probe(next)) throw new Error('Connection unavailable')
      if (!current()) return
      if (fingerprint(await store.get<T>(key)) !== saved) throw new Error('Connection changed')
      if (!current() || (!manual && useSettingStore.getState().primaryBackupMethod === platform)) return
      if (fingerprint(next) !== saved) {
        await store.set(key, next)
        baseline.current = fingerprint(next)
      }
      await store.save()
      if (!current()) return
      loaded.current = true
      baseline.current = fingerprint(next)
      canProbe.current = true
      const state = useSyncStore.getState()
      if (platform === 'webdav') state.setWebDAVConnected(true)
      else state.setS3Connected(true)
      useSyncStore.setState(state => ({ connectionDrafts: { ...state.connectionDrafts, [platform]: undefined } }))
    }
    timer.current = setTimeout(() => {
      writes.current = writes.current.then(checkAndSave).catch(() => {
        if (current()) setFailed(true)
      }).finally(() => { if (revision === version.current) setConnecting(false) })
    }, manual ? 0 : 650)
  }

  function handleConfigChange(field: keyof T, value: string) {
    const next = { ...config, [field]: value }
    setConfig(next)
    if (field === 'url' || field === 'endpoint') {
      canProbe.current = !('url' in config ? config.password : config.secretAccessKey)
    }
    // A partially edited credential may still contain the old password.
    if ((field === 'password' || field === 'secretAccessKey') && !value) canProbe.current = true
    schedule(next, false)
  }

  return { config, handleConfigChange, isConnecting, draft, failed, testConnection: () => schedule(config, true) }
}
