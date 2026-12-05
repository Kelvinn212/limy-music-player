import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { IconifyIcon, IconifyJSON } from '@iconify/react';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleApiRequest } from './server/musicApi';

const require = createRequire(import.meta.url);

function limyIconifySubsetPlugin(): Plugin {
  const virtualId = 'virtual:limy-iconify-subset';
  const resolvedId = '\0' + virtualId;
  const packs: Record<string, IconifyJSON> = {
    solar: require('@iconify-json/solar/icons.json'),
    mingcute: require('@iconify-json/mingcute/icons.json'),
  };
  let sourceDir: string;
  let includedNames = '';
  const sourceFile = /\.[jt]sx?$/;

  function scanIcons(watch?: (file: string) => void) {
    const names = new Set<string>();
    for (const relative of readdirSync(sourceDir, { recursive: true, encoding: 'utf8' })) {
      if (!sourceFile.test(relative)) continue;
      const path = join(sourceDir, relative);
      watch?.(path);
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(/(['"`])((?:solar|mingcute):[a-z0-9-]+)\1/g)) {
        names.add(match[2]);
      }
    }
    return [...names].sort();
  }

  return {
    name: 'limy-iconify-subset',
    configResolved(config) {
      sourceDir = join(config.root, 'src');
    },
    resolveId(id) {
      if (id === virtualId) return resolvedId;
    },
    load(id) {
      if (id !== resolvedId) return;
      const names = scanIcons((file) => this.addWatchFile(file));
      includedNames = names.join(',');
      const subset: Record<string, IconifyIcon> = {};
      for (const fullName of names) {
        const [prefix, name] = fullName.split(':');
        const pack = packs[prefix];
        const icon = pack.icons[name];
        if (!icon) this.error(`Unknown bundled icon: ${fullName}`);
        subset[fullName] = { width: pack.width ?? 16, height: pack.height ?? 16, ...icon };
      }
      return `export const ICONIFY_SUBSET = ${JSON.stringify(subset)};`;
    },
    hotUpdate({ file, modules }) {
      if (!file.startsWith(sourceDir + sep) || !sourceFile.test(file)) return;
      const bundle = this.environment.moduleGraph.getModuleById(resolvedId);
      if (bundle && !modules.includes(bundle) && scanIcons().join(',') !== includedNames) {
        return [...modules, bundle];
      }
    },
  };
}

function limyApiPlugin(): Plugin {
  const middleware = async (req: any, res: any, next: () => void) => {
    const rawUrl = req.url || '';
    if (!rawUrl.startsWith('/api/')) {
      return next();
    }
    const parsed = new URL(rawUrl, 'http://localhost');
    const response = await handleApiRequest(
      parsed.pathname,
      parsed.searchParams,
      req.headers
    );
    res.statusCode = response.status;
    for (const [k, v] of Object.entries(response.headers)) {
      res.setHeader(k, v);
    }
    res.end(response.body);
  };

  return {
    name: 'limy-native-audio-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [react(), limyIconifySubsetPlugin(), limyApiPlugin()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@iconify') || id.includes('limy-iconify-subset')) {
            return 'vendor-icons';
          }
          if (id.includes('node_modules/signalsmith-stretch')) return 'vendor-dsp';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
});
