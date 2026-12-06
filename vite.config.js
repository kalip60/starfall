import { defineConfig } from 'vite';

// Relative base so the build works from any sub-path (GitHub Pages serves it at /<repo>/).
export default defineConfig({ base: './' });
