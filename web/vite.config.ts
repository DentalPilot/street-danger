import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react' // keep if you installed it; or remove this line + plugin() if not

export default defineConfig({
  plugins: [react()],              // remove this line if you don't have the plugin
  server: {
    host: '0.0.0.0',               // <-- bind to all interfaces
    port: 5173
  },
  preview: {
    host: '0.0.0.0',
    port: 4173
  }
})
