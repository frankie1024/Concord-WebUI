import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const isStaticUi = process.env.VITE_STATIC_UI === 'true';
const isDemoMode = process.env.VITE_DEMO_MODE === 'true';

let outDir = 'dist';
if (isDemoMode) {
  outDir = 'dist-demo';
} else if (isStaticUi) {
  outDir = 'dist-static';
}

export default defineConfig({
  base: isStaticUi || isDemoMode ? './' : '/',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
});
