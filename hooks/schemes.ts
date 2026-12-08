import type { SchemeName } from '../types'

export type Scheme = {
  label: string
  bg: string
  card: string
  border: string
  accent: string
  text: string
  dim: string
  good: string
  warn: string
  bad: string
  cost: string
  anthropic: string
  openrouter: string
  opencode: string
  other: string
}

// Each scheme keeps red for failure, amber for "needs you" and green for done.
// Text is at least 7:1 on bg and dim at least 4.5:1.
export const SCHEMES: Record<SchemeName, Scheme> = {
  neon: {
    label: 'Neon', bg: '#0a0e1c', card: '#10163a', border: '#34437a', accent: '#35e0ff',
    text: '#dbe4ff', dim: '#8a98c4', good: '#4ee38f', warn: '#ffb84d', bad: '#ff5d73',
    cost: '#ffd166', anthropic: '#ff9a6b', openrouter: '#a99cff', opencode: '#4ee38f', other: '#9fb4ff',
  },
  amber: {
    label: 'Amber CRT', bg: '#120c04', card: '#1c1408', border: '#5a3f12', accent: '#ffb000',
    text: '#ffd88a', dim: '#c49a4e', good: '#c8e06a', warn: '#ff8c1a', bad: '#ff5a3c',
    cost: '#ffe08a', anthropic: '#ffb27a', openrouter: '#f0c674', opencode: '#c8e06a', other: '#e8c48a',
  },
  matrix: {
    label: 'Matrix', bg: '#020a04', card: '#06140a', border: '#165a2a', accent: '#39ff7a',
    text: '#c8ffd8', dim: '#6fbf88', good: '#39ff7a', warn: '#e6ff4d', bad: '#ff4d6a',
    cost: '#e6ff4d', anthropic: '#9dffb8', openrouter: '#4dffd2', opencode: '#b8ff4d', other: '#8fdca8',
  },
  frost: {
    label: 'Frost', bg: '#1e2430', card: '#262e3c', border: '#3f4b60', accent: '#88c0d0',
    text: '#eceff4', dim: '#aab4c6', good: '#a3d48c', warn: '#ebcb8b', bad: '#f08a8f',
    cost: '#ebcb8b', anthropic: '#e0a782', openrouter: '#c2a5d8', opencode: '#a3d48c', other: '#9ab8e0',
  },
  paper: {
    label: 'Paper (light)', bg: '#f6f1e6', card: '#fffbf2', border: '#cbbf9f', accent: '#1d5f8a',
    text: '#22201b', dim: '#5f574a', good: '#2f6f2a', warn: '#8a5a00', bad: '#a3261c',
    cost: '#7a4f00', anthropic: '#a64a1c', openrouter: '#5a3e94', opencode: '#2f6f2a', other: '#2f4f7a',
  },
  contrast: {
    label: 'High contrast', bg: '#000000', card: '#000000', border: '#ffffff', accent: '#00ffff',
    text: '#ffffff', dim: '#d0d0d0', good: '#00ff66', warn: '#ffd000', bad: '#ff4040',
    cost: '#ffff00', anthropic: '#ffa060', openrouter: '#d0a0ff', opencode: '#00ff66', other: '#80c0ff',
  },
}

export const SCHEME_NAMES = Object.keys(SCHEMES) as SchemeName[]

export function isSchemeName(value: unknown): value is SchemeName {
  return typeof value === 'string' && value in SCHEMES
}
