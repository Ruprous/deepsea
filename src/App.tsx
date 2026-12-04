import { BrowserRouter } from 'react-router-dom'
import AppRoutes from './AppRoutes'
import ScrollReset from './components/ScrollReset'
import PageWipe from './components/PageWipe'
import DocumentTitle from './components/DocumentTitle'

function App() {
  return (
    <BrowserRouter>
      <ScrollReset />
      <DocumentTitle />
      <PageWipe />
      <AppRoutes />
    </BrowserRouter>
  )
}

export default App
