import seo from '../data/seo.json'
import { allLab, allWorks } from './works'

/** パスに対応するタブの題名。scripts/prerender.mjs が各 HTML に入れる <title> と同じ決め方 */
export function titleFor(pathname: string): string {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const fixed = (seo.pages as Record<string, { title: string }>)[path]
  if (fixed) return fixed.title

  const m = path.match(/^\/(work|lab)\/([^/]+)$/)
  if (m) {
    let id = m[2]
    try { id = decodeURIComponent(id) } catch { /* そのまま探す */ }
    const entry = (m[1] === 'work' ? allWorks : allLab).find(e => e.id === id)
    if (entry) return `${entry.title}${seo.titleSuffix}`
  }
  return seo.site
}
