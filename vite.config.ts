import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';

const require = createRequire(import.meta.url);
const pkgJson = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8')
);

function nativeBuilderMiddlewarePlugin(): Plugin {
  const attach = (middlewares: import('connect').Server) => {
    const nativeBuilder = require('./electron/nativeBuilder.cjs');
    const projectRoot = process.cwd();

    const readJsonBody = (req: import('http').IncomingMessage) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.from(c)));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'));
          } catch (e) {
            reject(e);
          }
        });
        req.on('error', reject);
      });

    middlewares.use('/api/native/check', async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const target = url.searchParams.get('target') === 'apk' ? 'apk' : 'exe';
        const result = await nativeBuilder.checkToolchain(target, projectRoot);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(result));
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });

    middlewares.use('/api/native/install', async (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end();
        return;
      }
      try {
        const body = await readJsonBody(req);
        const target = body.target === 'apk' ? 'apk' : 'exe';
        const logs: string[] = [];
        const result = await nativeBuilder.installMissingTools(target, projectRoot, (line: string) =>
          logs.push(line)
        );
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ...result, logs }));
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });

    middlewares.use('/api/native/build', async (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end();
        return;
      }
      try {
        const body = await readJsonBody(req);
        const target = body.target === 'apk' ? 'apk' : 'exe';
        const logs: string[] = [];
        const payload = {
          appMeta: body.appMeta,
          files: body.files,
          configScriptText: body.configScriptText,
          projectRoot,
          onLog: (line: string) => logs.push(line),
        };
        const result =
          target === 'exe'
            ? await nativeBuilder.buildExe(payload)
            : await nativeBuilder.buildApk(payload);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            ...result,
            logs,
            downloadUrl: `/api/native/download?file=${encodeURIComponent(result.fileName)}`,
          })
        );
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });

    middlewares.use('/api/native/download', (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const fileName = path.basename(url.searchParams.get('file') || '');
        const exportsDir = nativeBuilder.getExportsDir();
        const filePath = path.join(exportsDir, fileName);
        if (!fileName || !fs.existsSync(filePath)) {
          res.statusCode = 404;
          res.end('File not found');
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err));
      }
    });
  };

  return {
    name: 'tfc-native-builder-api',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), nativeBuilderMiddlewarePlugin()],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkgJson.version || '1.2.0'),
  },
  optimizeDeps: {
    exclude: ['esbuild-wasm'],
  },
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-icons': ['lucide-react'],
          'vendor-zip': ['jszip'],
          'vendor-esbuild': ['esbuild-wasm'],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
