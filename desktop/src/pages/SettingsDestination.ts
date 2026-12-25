import { createContext, useContext } from 'react'

export type SettingsDestination = {
  platform?: 'wechat' | 'wecom' | 'feishu' | 'dingtalk' | 'telegram' | 'slack' | 'qq' | 'whatsapp'
  fold?: 'pairing' | 'folders' | 'install' | 'host' | 'capabilities' | 'chrome'
}

export const SettingsDestinationContext = createContext<SettingsDestination>({})

export function useSettingsDestination() {
  return useContext(SettingsDestinationContext)
}
