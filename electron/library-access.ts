import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

export interface LibraryRoot {
  path: string
  realPath: string
}

function isWithin(root: string, candidate: string) {
  const relative = path.relative(root, candidate)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function absolutePath(value: unknown) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) return null
  if (process.platform === 'win32') {
    const normalized = value.replace(/\//g, '\\')
    // Accept drive and UNC paths. Device paths and alternate data streams are outside the library model.
    if (!/^(?:[a-z]:\\|\\\\[^\\.?][^\\]*\\[^\\]+)/i.test(normalized) || normalized.slice(2).includes(':')) return null
  }
  return path.resolve(value)
}

export async function createLibraryRoot(value: unknown): Promise<LibraryRoot | null> {
  const selectedPath = absolutePath(value)
  if (!selectedPath) return null
  try {
    const realPath = await realpath(selectedPath)
    return (await stat(realPath)).isDirectory() ? { path: selectedPath, realPath } : null
  } catch {
    return null
  }
}

export async function resolveLibraryEntry(root: LibraryRoot, value: unknown, type: 'directory' | 'file') {
  const requestedPath = absolutePath(value)
  if (!requestedPath || !isWithin(root.path, requestedPath)) return null

  try {
    const realPath = await realpath(requestedPath)
    const rootPrefix = root.realPath.endsWith(path.sep) ? root.realPath : `${root.realPath}${path.sep}`
    if (realPath !== root.realPath && !realPath.startsWith(rootPrefix)) return null
    const entry = await stat(realPath)
    const isExpectedType = type === 'directory' ? entry.isDirectory() : entry.isFile()
    return isExpectedType ? { path: requestedPath, realPath } : null
  } catch {
    return null
  }
}
