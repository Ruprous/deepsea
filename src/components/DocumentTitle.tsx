import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { titleFor } from '../utils/seo'

/** ページ遷移のたびにタブの題名を合わせる */
export default function DocumentTitle() {
  const { pathname } = useLocation()

  useEffect(() => {
    document.title = titleFor(pathname)
  }, [pathname])

  return null
}
