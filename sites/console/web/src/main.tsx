import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ConsoleUpdateNotice } from './ConsoleUpdateNotice'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <ConsoleUpdateNotice />
  </StrictMode>,
)
