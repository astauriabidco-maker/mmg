import { initializeAutoInstall } from './services/autoInstall'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './styles/eplus.css'
import './components/ui/primitives.css'
import './styles/brand-palette.css'
import './styles/office-palette.css'
import { registerServiceWorker } from './registerServiceWorker'
import { initializeAtelierInstall } from './services/atelierInstall'

initializeAtelierInstall()
initializeAutoInstall()

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
)

registerServiceWorker()
