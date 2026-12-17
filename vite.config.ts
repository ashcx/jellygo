import { defineConfig, type Plugin } from 'vite';

// Strip unused PixiJS environment auto-loaders (events/accessibility/dom/webworker)
// and non-WebGL renderers so the production build ships zero dead renderer chunks
// and performs zero dynamic import waterfalls before WebGL initialization.
function pixiWebglOnly(): Plugin {
  const STUBS: Record<string, string> = {
    '/pixi.js/lib/environment-browser/browserExt.mjs':
      'export const browserExt = { extension: { type: "environment", name: "browser", priority: -1 }, test: () => false, load: async () => {} };',
    '/pixi.js/lib/environment-webworker/webworkerExt.mjs':
      'export const webworkerExt = { extension: { type: "environment", name: "webworker", priority: 0 }, test: () => false, load: async () => {} };',
    '/pixi.js/lib/spritesheet/init.mjs': 'export {};',
    '/pixi.js/lib/rendering/renderers/gpu/WebGPURenderer.mjs': 'export class WebGPURenderer {}',
    '/pixi.js/lib/rendering/renderers/canvas/CanvasRenderer.mjs': 'export class CanvasRenderer {}',
  };
  const suffixes = Object.keys(STUBS);
  return {
    name: 'pixi-webgl-only',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !importer.includes('pixi.js')) return null;
      const cleanSource = source.split('?')[0];
      for (const suffix of suffixes) {
        const tail = suffix.slice(suffix.lastIndexOf('/'));
        if (cleanSource.endsWith(tail)) {
          const base = importer.replace(/\\/g, '/').replace(/\/[^/]+$/, '');
          if (cleanSource === `./${tail.slice(1)}` || cleanSource.startsWith('.')) {
            // Let Vite resolve normally? Instead check full path containment:
            const parts = [...base.split('/'), ...cleanSource.split('/')];
            const stack: string[] = [];
            for (const p of parts) {
              if (!p || p === '.') continue;
              if (p === '..') stack.pop();
              else stack.push(p);
            }
            const joined = '/' + stack.join('/');
            if (joined.endsWith(suffix)) {
              return `\0stub:${suffix}`;
            }
          }
        }
      }
      return null;
    },
    load(id) {
      if (id.startsWith('\0stub:')) {
        return STUBS[id.slice('\0stub:'.length)] ?? null;
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [pixiWebglOnly()],
  server: {
    host: true,
    port: 5173,
  },
});
