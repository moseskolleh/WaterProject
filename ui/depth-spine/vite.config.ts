import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Two builds from one source:
//
//   build         the Streamlit custom component - separate assets, served
//                 from disk by the Streamlit server, interactive. It is
//                 written straight into the Python package so a built wheel
//                 carries it; a component that only exists in this checkout
//                 is a component every `pip install` user is missing.
//   build:inline  one self-contained page with everything inlined, for an
//                 iframe in the WebAssembly demo, where there is no server
//                 to serve a component from.
export default defineConfig(({ mode }) => {
  const inline = mode === 'inline';
  return {
    plugins: [react(), ...(inline ? [viteSingleFile()] : [])],
    // Relative asset URLs so the component build works wherever Streamlit
    // mounts it.
    base: './',
    // The fonts and the rock symbols live in the Python package's data
    // folder, outside this project, so the dev server has to be allowed to
    // read them.
    server: {
      fs: { allow: ['.', '../../src/groundwater/data'] },
    },
    build: {
      outDir: inline
        ? 'dist-inline'
        : '../../src/groundwater/depth_spine/frontend',
      assetsDir: 'assets',
      emptyOutDir: true,
      ...(inline
        ? {
            rollupOptions: { input: 'inline.html' },
            assetsInlineLimit: 100_000_000,
            cssCodeSplit: false,
          }
        : {}),
    },
  };
});
