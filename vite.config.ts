import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { designTokensPlugin } from '@gamut-all/core/vite';

export default defineConfig({
  plugins: [
    react(),
    designTokensPlugin({
      input: './tokens.json',
      outputDir: './src/generated',
      emitTypes: true,
      emitCSS: true,
    }),
  ],
});
