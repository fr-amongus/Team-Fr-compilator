import * as esbuild from 'esbuild-wasm';
import type {
  AppSourceType,
  CompileAnalysisResult,
  LoadedInputBundle,
  StoredFileEntry,
} from '../../types/app';
import { getMimeType } from './mimeTypes';
import { normalizePath } from './inputLoader';
import {
  buildRuntimeConfigScript,
  injectConfigScriptTag,
} from './runtimeConfigBuilder';

let esbuildInitPromise: Promise<void> | null = null;

async function ensureEsbuild(): Promise<void> {
  if (!esbuildInitPromise) {
    const wasmURL = new URL('./esbuild.wasm', window.location.href).href;
    esbuildInitPromise = esbuild.initialize({
      wasmURL,
      worker: false,
    });
  }
  return esbuildInitPromise;
}

function uint8ToString(bytes: ArrayBuffer): string {
  return new TextDecoder('utf-8').decode(bytes);
}

export function stringToArrayBuffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function resolvePosixPath(baseDir: string, rel: string): string {
  const cleanRel = rel.split('?')[0].split('#')[0];
  if (cleanRel.startsWith('/')) {
    return normalizePath(cleanRel);
  }
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const part of cleanRel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

interface PackageJsonShape {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

function parsePackageJson(fileMap: Map<string, ArrayBuffer>): PackageJsonShape | null {
  const buf = fileMap.get('package.json');
  if (!buf) return null;
  try {
    return JSON.parse(uint8ToString(buf)) as PackageJsonShape;
  } catch {
    return null;
  }
}

const BUILTIN_ENV_KEYS = new Set(['NODE_ENV', 'DEV', 'PROD', 'MODE', 'SSR', 'BASE_URL']);

function parseDotEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim().replace(/^export\s+/, '');
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && /^[A-Z0-9_]+$/i.test(key)) {
      out[key] = val;
    }
  }
  return out;
}

function scanProjectEnvAndApiUsage(fileMap: Map<string, ArrayBuffer>): {
  detectedEnvKeys: string[];
  prefilledEnvVars: Record<string, string>;
  usesApiRoutes: boolean;
} {
  const keys = new Set<string>();
  const prefilled: Record<string, string> = {};
  let usesApiRoutes = false;

  // 1. Read .env / .env.local / .env.example if included
  for (const envName of ['.env.example', '.env.local', '.env']) {
    const buf = fileMap.get(envName);
    if (!buf) continue;
    const parsed = parseDotEnvText(uint8ToString(buf));
    for (const [k, v] of Object.entries(parsed)) {
      keys.add(k);
      if (v && envName !== '.env.example') {
        prefilled[k] = v;
      }
    }
  }

  // 2. Scan code files for import.meta.env.KEY, process.env.KEY, and /api/ calls
  const importMetaRegex = /\bimport\.meta\.env\.([A-Z0-9_]+)/g;
  const processEnvRegex = /\bprocess\.env\.([A-Z0-9_]+)/g;
  const apiRouteRegex = /["'`]\/api\/[a-zA-Z0-9_/-]*/;

  for (const [path, buf] of fileMap.entries()) {
    if (!/\.(ts|tsx|js|jsx|mjs|cjs|html)$/i.test(path)) continue;
    const text = uint8ToString(buf);

    let m: RegExpExecArray | null;
    while ((m = importMetaRegex.exec(text)) !== null) {
      if (!BUILTIN_ENV_KEYS.has(m[1])) keys.add(m[1]);
    }
    while ((m = processEnvRegex.exec(text)) !== null) {
      if (!BUILTIN_ENV_KEYS.has(m[1])) keys.add(m[1]);
    }

    if (!usesApiRoutes && apiRouteRegex.test(text)) {
      usesApiRoutes = true;
    }
  }

  return {
    detectedEnvKeys: Array.from(keys).sort(),
    prefilledEnvVars: prefilled,
    usesApiRoutes,
  };
}

function extractHtmlTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return undefined;
  const cleaned = match[1].replace(/\s+/g, ' ').trim();
  if (
    !cleaned ||
    cleaned.toLowerCase() === 'vite + react + ts' ||
    cleaned.toLowerCase() === 'document'
  ) {
    return undefined;
  }
  return cleaned;
}

function extractFaviconDataUrl(
  html: string,
  htmlDir: string,
  fileMap: Map<string, ArrayBuffer>
): string | undefined {
  const iconRegex = /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>/i;
  const altRegex = /<link[^>]+href=["']([^"']+)["'][^>]*rel=["'][^"']*icon[^"']*["'][^>]*>/i;
  const match = html.match(iconRegex) || html.match(altRegex);
  const candidates = [
    match?.[1],
    'favicon.png',
    'favicon.svg',
    'favicon.ico',
    'icon.png',
    'public/favicon.png',
    'public/favicon.svg',
  ].filter(Boolean) as string[];

  for (const href of candidates) {
    if (href.startsWith('data:image/')) return href;
    if (href.startsWith('http://') || href.startsWith('https://')) continue;
    const resolved = resolvePosixPath(htmlDir, href.replace(/^\//, ''));
    const direct = fileMap.get(resolved) || fileMap.get(`public/${resolved}`);
    if (direct && direct.byteLength > 0 && direct.byteLength < 512 * 1024) {
      const mime = getMimeType(resolved);
      if (mime.startsWith('image/')) {
        return arrayBufferToDataUrl(direct, mime);
      }
    }
  }
  return undefined;
}

function normalizeHtmlRootPaths(html: string): string {
  return html
    .replace(/\b(src|href)=["']\/(?!\/)([^"']+)["']/gi, '$1="./$2"')
    .replace(/\b(src|href)=["']\.\/([^"']+)["']/gi, '$1="./$2"');
}

const DIAGNOSTIC_BRIDGE_SCRIPT = `<script data-tfc-bridge>
(function(){
  var capturedErrors = [];
  function showOnScreenFallback() {
    if (!capturedErrors.length) return;
    var root = document.getElementById('root') || document.body;
    if (!root) return;
    var hasVisibleContent = root.children && root.children.length > 0 && (root.innerText || '').trim().length > 0;
    if (hasVisibleContent || document.getElementById('tfc-fatal-overlay')) return;
    var box = document.createElement('div');
    box.id = 'tfc-fatal-overlay';
    box.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#090d16;color:#f8fafc;font-family:system-ui,sans-serif;padding:24px;overflow:auto;';
    box.innerHTML = '<div style="max-width:640px;margin:40px auto;background:#111827;border:1px solid #ef4444;border-radius:16px;padding:24px;">'
      + '<h2 style="margin:0 0 8px;color:#fca5a5;font-size:18px;">Erreur d\\u2019ex\\u00e9cution d\\u00e9tect\\u00e9e</h2>'
      + '<p style="margin:0 0 14px;color:#cbd5e1;font-size:13px;">Team Fr Compilator a emp\\u00each\\u00e9 une page blanche en affichant les erreurs :</p>'
      + '<pre style="background:#030712;color:#fecaca;padding:12px;border-radius:10px;font-size:12px;white-space:pre-wrap;">'
      + capturedErrors.map(function(e){ return e.replace(/</g,'&lt;'); }).join('\\n\\n')
      + '</pre></div>';
    document.body && document.body.appendChild(box);
  }
  function send(level, message, stack) {
    var msgStr = String(message || '');
    capturedErrors.push(msgStr + (stack ? '\\n' + String(stack) : ''));
    try {
      window.parent && window.parent.postMessage({
        source: 'tfc-app-runtime',
        level: level,
        message: msgStr,
        stack: stack ? String(stack) : ''
      }, '*');
    } catch (_) {}
    setTimeout(showOnScreenFallback, 1200);
  }
  window.addEventListener('error', function(e) {
    var msg = e.message || 'Erreur script';
    if (e.target && e.target.tagName) {
      msg = 'Ressource introuvable (' + e.target.tagName + '): ' + (e.target.src || e.target.href || '');
    }
    send('error', msg, e.error && e.error.stack ? e.error.stack : '');
  }, true);
  window.addEventListener('unhandledrejection', function(e) {
    var reason = e.reason;
    send('error', 'Promise rejetée: ' + (reason && reason.message ? reason.message : String(reason)), reason && reason.stack ? reason.stack : '');
  });
  var origErr = console.error;
  console.error = function() {
    try {
      var parts = Array.prototype.slice.call(arguments).map(function(a) {
        return a instanceof Error ? a.message : (typeof a === 'object' ? JSON.stringify(a) : String(a));
      });
      send('error', parts.join(' '), '');
    } catch (_) {}
    return origErr.apply(console, arguments);
  };
})();
</script>`;

function injectDiagnosticBridge(html: string): string {
  let out = html;
  if (!out.includes('data-tfc-bridge')) {
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head[^>]*>/i, (m) => `${m}\n${DIAGNOSTIC_BRIDGE_SCRIPT}`);
    } else {
      out = `${DIAGNOSTIC_BRIDGE_SCRIPT}\n${out}`;
    }
  }
  return injectConfigScriptTag(out);
}

interface DetectedScriptEntry {
  rawTag: string;
  rawSrc: string;
  resolvedPath: string;
}

function findEntryScriptInHtml(
  html: string,
  htmlDir: string,
  fileMap: Map<string, ArrayBuffer>
): DetectedScriptEntry | null {
  const scriptTagRegex = /<script\b([^>]*)>[\s\S]*?<\/script>/gi;
  let m: RegExpExecArray | null;

  while ((m = scriptTagRegex.exec(html)) !== null) {
    const attrs = m[1];
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    if (!srcMatch) continue;
    const rawSrc = srcMatch[1];
    if (rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) continue;

    const cleanSrc = rawSrc.split('?')[0].split('#')[0];
    if (!/\.(tsx|ts|jsx|js|mjs)$/i.test(cleanSrc)) continue;

    const isModule = /\btype=["']module["']/i.test(attrs);
    const isTsOrJsx = /\.(tsx|ts|jsx)$/i.test(cleanSrc);
    if (!isModule && !isTsOrJsx) continue;

    const candidates = [
      htmlDir ? resolvePosixPath(htmlDir, cleanSrc.replace(/^\/+/, '')) : '',
      normalizePath(cleanSrc),
      resolvePosixPath(htmlDir, cleanSrc),
    ].filter(Boolean);

    const existing = candidates.find((c) => fileMap.has(c));
    if (existing) {
      return {
        rawTag: m[0],
        rawSrc,
        resolvedPath: existing,
      };
    }
  }
  return null;
}

const RESOLVE_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json', '.css'];

function resolveVirtualFile(
  candidateBase: string,
  fileMap: Map<string, ArrayBuffer>
): string | null {
  const clean = normalizePath(candidateBase);
  for (const ext of RESOLVE_EXTS) {
    if (fileMap.has(clean + ext)) return clean + ext;
  }
  for (const ext of ['.tsx', '.ts', '.jsx', '.js']) {
    const idxPath = clean ? `${clean}/index${ext}` : `index${ext}`;
    if (fileMap.has(idxPath)) return idxPath;
  }
  return null;
}

function cleanSemver(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.replace(/^[\^~>=< ]+/, '').trim();
  if (!cleaned || cleaned.includes('workspace') || cleaned === '*' || cleaned === 'latest') {
    return fallback;
  }
  const match = cleaned.match(/^\d+\.\d+\.\d+/);
  return match ? match[0] : fallback;
}

function buildImportMap(
  externalPackages: Set<string>,
  allDeps: Record<string, string>
): Record<string, string> {
  const imports: Record<string, string> = {};
  const reactVer = cleanSemver(allDeps['react'], '18.3.1');
  const reactDomVer = cleanSemver(allDeps['react-dom'], reactVer);
  const hasReact =
    externalPackages.has('react') ||
    externalPackages.has('react/jsx-runtime') ||
    externalPackages.has('react/jsx-dev-runtime') ||
    externalPackages.has('react-dom') ||
    externalPackages.has('react-dom/client');

  for (const pkg of externalPackages) {
    if (pkg.startsWith('http://') || pkg.startsWith('https://')) continue;
    const parts = pkg.split('/');
    const basePkg = pkg.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    const subpath = pkg.startsWith('@')
      ? parts.slice(2).join('/')
      : parts.slice(1).join('/');

    let rawVer = allDeps[basePkg];
    if (basePkg === 'react') rawVer = reactVer;
    if (basePkg === 'react-dom') rawVer = reactDomVer;

    const cleanVer = cleanSemver(rawVer, '');
    const verSuffix = cleanVer ? `@${cleanVer}` : '';
    const sub = subpath ? `/${subpath}` : '';

    const needsReactPin =
      hasReact && basePkg !== 'react' && basePkg !== 'react-dom';
    const query = needsReactPin ? `?deps=react@${reactVer},react-dom@${reactDomVer}` : '';

    imports[pkg] = `https://esm.sh/${basePkg}${verSuffix}${sub}${query}`;
  }

  if (hasReact) {
    imports['react'] ??= `https://esm.sh/react@${reactVer}`;
    imports['react/jsx-runtime'] ??= `https://esm.sh/react@${reactVer}/jsx-runtime`;
    imports['react/jsx-dev-runtime'] ??= `https://esm.sh/react@${reactVer}/jsx-dev-runtime`;
    imports['react-dom'] ??= `https://esm.sh/react-dom@${reactDomVer}`;
    imports['react-dom/client'] ??= `https://esm.sh/react-dom@${reactDomVer}/client`;
  }

  // Add trailing-slash prefix mappings for deep subpath imports inside external packages
  for (const pkg of externalPackages) {
    if (pkg.startsWith('http://') || pkg.startsWith('https://')) continue;
    const parts = pkg.split('/');
    const basePkg = pkg.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    let rawVer = allDeps[basePkg];
    if (basePkg === 'react') rawVer = reactVer;
    if (basePkg === 'react-dom') rawVer = reactDomVer;
    const cleanVer = cleanSemver(rawVer, '');
    const verSuffix = cleanVer ? `@${cleanVer}` : '';
    const prefixKey = `${basePkg}/`;
    if (!imports[prefixKey]) {
      imports[prefixKey] = `https://esm.sh/${basePkg}${verSuffix}/`;
    }
  }

  return imports;
}

async function compileFrontendWithEsbuild(
  entryPath: string,
  htmlDir: string,
  fileMap: Map<string, ArrayBuffer>,
  envKeys: string[]
): Promise<{
  jsCode: string;
  cssCode: string;
  externalPackages: Set<string>;
  externalCssUrls: string[];
}> {
  await ensureEsbuild();

  const externalPackages = new Set<string>();
  const externalCssUrls: string[] = [];
  const collectedCss: string[] = [];

  const virtualPlugin: esbuild.Plugin = {
    name: 'tfc-virtual-fs',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') {
          const resolved = resolveVirtualFile(args.path, fileMap);
          return resolved
            ? { path: resolved, namespace: 'tfc-mem' }
            : { errors: [{ text: `Point d'entrée introuvable : ${args.path}` }] };
        }

        if (
          args.path.startsWith('http://') ||
          args.path.startsWith('https://') ||
          args.path.startsWith('data:')
        ) {
          return { path: args.path, external: true };
        }

        const [cleanArgPath, queryPart] = args.path.split('?');
        const assetQuery = queryPart ? `?${queryPart}` : '';

        if (cleanArgPath.startsWith('@/') || cleanArgPath.startsWith('~/')) {
          const sub = cleanArgPath.slice(2);
          const fromAlias =
            (htmlDir ? resolveVirtualFile(`${htmlDir}/src/${sub}`, fileMap) : null) ||
            resolveVirtualFile(`src/${sub}`, fileMap) ||
            resolveVirtualFile(`client/src/${sub}`, fileMap) ||
            resolveVirtualFile(sub, fileMap);
          if (fromAlias) {
            return { path: fromAlias + assetQuery, namespace: 'tfc-mem' };
          }
        }

        if (cleanArgPath.startsWith('@shared/')) {
          const sub = cleanArgPath.slice('@shared/'.length);
          const fromShared =
            resolveVirtualFile(`shared/${sub}`, fileMap) ||
            resolveVirtualFile(sub, fileMap);
          if (fromShared) {
            return { path: fromShared + assetQuery, namespace: 'tfc-mem' };
          }
        }

        if (
          cleanArgPath.startsWith('./') ||
          cleanArgPath.startsWith('../') ||
          cleanArgPath.startsWith('/')
        ) {
          const baseDir = dirname(args.importer.split('?')[0]);
          const candidate = cleanArgPath.startsWith('/')
            ? (htmlDir
                ? resolvePosixPath(htmlDir, cleanArgPath.replace(/^\/+/, ''))
                : normalizePath(cleanArgPath))
            : resolvePosixPath(baseDir, cleanArgPath);

          const resolved =
            resolveVirtualFile(candidate, fileMap) ||
            resolveVirtualFile(normalizePath(cleanArgPath), fileMap) ||
            resolveVirtualFile(`src/${candidate}`, fileMap);

          if (resolved) {
            return { path: resolved + assetQuery, namespace: 'tfc-mem' };
          }
          return {
            errors: [{ text: `Module local introuvable : "${args.path}" depuis "${args.importer}"` }],
          };
        }

        if (/\.css(\?.*)?$/i.test(args.path)) {
          externalCssUrls.push(`https://esm.sh/${args.path}`);
          return { path: args.path, namespace: 'tfc-noop-css' };
        }

        externalPackages.add(args.path);
        return { path: args.path, external: true };
      });

      build.onLoad({ filter: /.*/, namespace: 'tfc-noop-css' }, () => ({
        contents: '',
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'tfc-mem' }, (args) => {
        const [realPath, queryPart] = args.path.split('?');
        const buffer = fileMap.get(realPath);
        if (!buffer) {
          return { errors: [{ text: `Fichier absent en mémoire : ${realPath}` }] };
        }

        if (queryPart === 'raw') {
          return {
            contents: `export default ${JSON.stringify(uint8ToString(buffer))};`,
            loader: 'js',
          };
        }

        if (queryPart === 'url' || queryPart === 'inline') {
          const dataUrl = arrayBufferToDataUrl(buffer, getMimeType(realPath));
          return {
            contents: `export default ${JSON.stringify(dataUrl)};`,
            loader: 'js',
          };
        }

        const ext = realPath.split('.').pop()?.toLowerCase() ?? '';
        if (ext === 'css') {
          const cssText = uint8ToString(buffer);
          collectedCss.push(`/* ${realPath} */\n${cssText}`);
          return { contents: '', loader: 'js' };
        }

        if (
          ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'woff', 'woff2', 'ttf'].includes(ext)
        ) {
          const dataUrl = arrayBufferToDataUrl(buffer, getMimeType(realPath));
          return {
            contents: `export default ${JSON.stringify(dataUrl)};`,
            loader: 'js',
          };
        }

        if (ext === 'json') {
          return { contents: uint8ToString(buffer), loader: 'json' };
        }

        const loaderMap: Record<string, esbuild.Loader> = {
          ts: 'ts',
          tsx: 'tsx',
          jsx: 'jsx',
          js: 'jsx',
          mjs: 'js',
        };

        return {
          contents: uint8ToString(buffer),
          loader: loaderMap[ext] ?? 'js',
        };
      });
    },
  };

  // Dynamic runtime lookups using valid esbuild entity names so updating Secrets works immediately
  const dynamicEnvDefines: Record<string, string> = {
    'import.meta.env': 'window.__TFC_META_ENV__',
  };
  for (const key of envKeys) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) continue;
    dynamicEnvDefines[`import.meta.env.${key}`] = `window.__TFC_META_ENV__.${key}`;
    dynamicEnvDefines[`process.env.${key}`] = `window.__TFC_ENV__.${key}`;
  }

  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
      global: 'window',
      'import.meta.env.PROD': 'true',
      'import.meta.env.DEV': 'false',
      'import.meta.env.MODE': '"production"',
      ...dynamicEnvDefines,
    },
    plugins: [virtualPlugin],
  });

  const jsFile =
    result.outputFiles.find((f) => f.path.endsWith('.js')) ?? result.outputFiles[0];

  return {
    jsCode: jsFile ? jsFile.text : '',
    cssCode: collectedCss.join('\n\n'),
    externalPackages,
    externalCssUrls,
  };
}

function appendConfigFile(
  outputFiles: StoredFileEntry[],
  apiBaseUrl?: string,
  envVars?: Record<string, string>
): void {
  const configText = buildRuntimeConfigScript({ apiBaseUrl, envVars });
  const configBuf = stringToArrayBuffer(configText);
  const existingIdx = outputFiles.findIndex((f) => f.path === 'tfc-config.js');
  const entry: StoredFileEntry = {
    path: 'tfc-config.js',
    mimeType: 'application/javascript; charset=utf-8',
    size: configBuf.byteLength,
    content: configBuf,
  };
  if (existingIdx >= 0) {
    outputFiles[existingIdx] = entry;
  } else {
    outputFiles.push(entry);
  }
}

export async function analyzeAndCompileBundle(
  bundle: LoadedInputBundle,
  options?: { apiBaseUrl?: string; envVars?: Record<string, string> }
): Promise<CompileAnalysisResult> {
  if (bundle.files.length === 0) {
    return {
      ok: false,
      suggestedName: bundle.originName,
      sourceType: 'static',
      entryPoint: 'index.html',
      files: [],
      compilerNotes: [],
      warnings: [],
      fatalError: 'Aucun fichier exploitable trouvé dans ce dossier ou cette archive.',
      detectedEnvKeys: [],
      prefilledEnvVars: {},
      usesApiRoutes: false,
    };
  }

  const fileMap = new Map<string, ArrayBuffer>();
  await Promise.all(
    bundle.files.map(async (raw) => {
      const buf = await raw.readArrayBuffer();
      fileMap.set(normalizePath(raw.path), buf);
    })
  );

  const allPaths = Array.from(fileMap.keys());
  const isReplit =
    fileMap.has('.replit') ||
    fileMap.has('replit.nix') ||
    bundle.inputKind === 'zip';

  const pkg = parsePackageJson(fileMap);
  const allDeps: Record<string, string> = {
    ...(pkg?.dependencies ?? {}),
    ...(pkg?.devDependencies ?? {}),
  };

  const { detectedEnvKeys, prefilledEnvVars, usesApiRoutes } =
    scanProjectEnvAndApiUsage(fileMap);

  const mergedEnvVars: Record<string, string> = {
    ...prefilledEnvVars,
    ...(options?.envVars ?? {}),
  };

  const hasPythonBackend =
    fileMap.has('main.py') ||
    fileMap.has('app.py') ||
    fileMap.has('requirements.txt') ||
    fileMap.has('pyproject.toml');
  const hasNodeServer =
    Boolean(allDeps['express'] || allDeps['fastify'] || allDeps['koa'] || allDeps['nest']) ||
    allPaths.some((p) => /^server\/(index|server)\.(js|mjs|ts|tsx)$/i.test(p)) ||
    fileMap.has('server.js') ||
    fileMap.has('server.ts');

  const compilerNotes: string[] = [];
  const warnings: string[] = [];

  if (fileMap.has('.replit') || fileMap.has('replit.nix')) {
    compilerNotes.push('Configuration Replit (.replit / replit.nix) détectée.');
  }

  if (detectedEnvKeys.length > 0) {
    compilerNotes.push(
      `${detectedEnvKeys.length} variable(s) Secrets/.env détectée(s) : ${detectedEnvKeys.slice(0, 4).join(', ')}${detectedEnvKeys.length > 4 ? '…' : ''}.`
    );
  }

  // 1. Check pre-built output first (dist/public/index.html, dist/index.html, build/index.html, out/index.html)
  const prebuiltRoots = ['dist/public', 'dist', 'build', 'out'];
  for (const root of prebuiltRoots) {
    const candidate = `${root}/index.html`;
    if (fileMap.has(candidate)) {
      const html = uint8ToString(fileMap.get(candidate)!);
      const uncompiledScript = findEntryScriptInHtml(html, root, fileMap);
      if (!uncompiledScript || !/\.(tsx|ts|jsx)$/i.test(uncompiledScript.resolvedPath)) {
        if ((hasPythonBackend || hasNodeServer || usesApiRoutes) && !options?.apiBaseUrl) {
          warnings.push(
            'Ce projet appelle un backend ou des API (/api/*). Renseignez « URL du serveur Backend / Proxy » ci-dessous (ex. votre URL Replit publiée) pour garder la météo, les infos ou la connexion.'
          );
        }
        const prefix = `${root}/`;
        const outputFiles: StoredFileEntry[] = [];
        for (const [p, buf] of fileMap.entries()) {
          if (!p.startsWith(prefix)) continue;
          const rel = p.slice(prefix.length);
          const content =
            rel === 'index.html'
              ? stringToArrayBuffer(
                  injectDiagnosticBridge(normalizeHtmlRootPaths(uint8ToString(buf)))
                )
              : buf;
          outputFiles.push({
            path: rel,
            mimeType: getMimeType(rel),
            size: content.byteLength,
            content,
          });
        }

        appendConfigFile(outputFiles, options?.apiBaseUrl, mergedEnvVars);
        compilerNotes.push(`Build prêt à l'emploi détecté dans "${root}/".`);
        return {
          ok: true,
          suggestedName: extractHtmlTitle(html) || pkg?.name || bundle.originName,
          suggestedIconDataUrl: extractFaviconDataUrl(html, root, fileMap),
          sourceType: isReplit ? 'replit-static' : 'web-pack',
          entryPoint: 'index.html',
          files: outputFiles,
          compilerNotes,
          warnings,
          dependencies: pkg?.dependencies,
          detectedEnvKeys,
          prefilledEnvVars: mergedEnvVars,
          usesApiRoutes: usesApiRoutes || hasPythonBackend || hasNodeServer,
        };
      }
    }
  }

  // 2. Locate HTML entry point
  const htmlCandidates = [
    'index.html',
    'public/index.html',
    'client/index.html',
    'app/index.html',
    ...allPaths.filter((p) => p.toLowerCase().endsWith('/index.html')),
  ];
  const entryHtmlPath = htmlCandidates.find((p) => fileMap.has(p));

  const fallbackSrcEntry = [
    'src/main.tsx',
    'src/main.jsx',
    'src/main.ts',
    'src/index.tsx',
    'src/index.jsx',
    'src/App.tsx',
    'src/App.jsx',
    'client/src/main.tsx',
    'client/src/main.jsx',
    'client/src/main.ts',
  ].find((p) => fileMap.has(p));

  if (!entryHtmlPath && !fallbackSrcEntry) {
    const reason = hasPythonBackend
      ? 'Ce projet Replit est un serveur Python (main.py / Flask / FastAPI) sans page web cliente (index.html). Utilisez « Connecter un site HTTPS » pour encapsuler votre app Replit publiée.'
      : hasNodeServer
        ? 'Ce projet est un serveur Node.js backend sans interface web statique (index.html).'
        : 'Aucun fichier index.html ni point d’entrée React/Vite (src/main.tsx) trouvé dans ce dossier ou ZIP.';

    return {
      ok: false,
      suggestedName: pkg?.name || bundle.originName,
      sourceType: 'static',
      entryPoint: 'index.html',
      files: [],
      compilerNotes,
      warnings,
      fatalError: reason,
      detectedEnvKeys,
      prefilledEnvVars: mergedEnvVars,
      usesApiRoutes,
    };
  }

  const htmlDir = entryHtmlPath ? dirname(entryHtmlPath) : '';
  const rawHtml = entryHtmlPath
    ? uint8ToString(fileMap.get(entryHtmlPath)!)
    : `<!doctype html><html lang="fr"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>${pkg?.name || bundle.originName}</title></head><body><div id="root"></div></body></html>`;

  const detectedScript = findEntryScriptInHtml(rawHtml, htmlDir, fileMap);
  const scriptEntry =
    detectedScript?.resolvedPath ||
    (rawHtml.includes('id="root"') || rawHtml.includes("id='root'") ? fallbackSrcEntry ?? null : null);

  // 3. Compile TypeScript / JSX / Vite projects via esbuild-wasm
  const needsCompile =
    Boolean(scriptEntry) &&
    (/\.(tsx|ts|jsx)$/i.test(scriptEntry!) ||
      Boolean(
        allDeps['vite'] ||
          allDeps['react'] ||
          fileMap.has('vite.config.ts') ||
          fileMap.has('vite.config.js')
      ));

  if (needsCompile && scriptEntry && fileMap.has(scriptEntry)) {
    try {
      compilerNotes.push(`Compilation Replit/Vite détectée (${scriptEntry}) via esbuild…`);
      const allEnvKeys = Array.from(
        new Set([...detectedEnvKeys, ...Object.keys(mergedEnvVars)])
      );
      const compiled = await compileFrontendWithEsbuild(
        scriptEntry,
        htmlDir,
        fileMap,
        allEnvKeys
      );

      const usesTailwind =
        compiled.cssCode.includes('@import "tailwindcss"') ||
        compiled.cssCode.includes("@import 'tailwindcss'") ||
        compiled.cssCode.includes('@tailwind ') ||
        Boolean(allDeps['tailwindcss']) ||
        allPaths.some((p) => p.includes('tailwind.config'));

      let finalCss = compiled.cssCode;
      if (usesTailwind) {
        finalCss = finalCss
          .replace(/@import\s+["']tailwindcss["'];?/g, '')
          .replace(/@tailwind\s+(base|components|utilities);?/g, '');
      }

      const importMap = buildImportMap(compiled.externalPackages, allDeps);
      const hasExternals = Object.keys(importMap).length > 0;

      if (hasExternals) {
        warnings.push(
          `Dépendances npm externes (${Array.from(compiled.externalPackages).slice(0, 5).join(', ')}${compiled.externalPackages.size > 5 ? '…' : ''}) chargées via importmap esm.sh.`
        );
      }

      if ((hasPythonBackend || hasNodeServer || usesApiRoutes) && !options?.apiBaseUrl) {
        warnings.push(
          'Routes /api/* ou backend détectés : renseignez l’URL de votre serveur Replit dans « Secrets & API » pour activer météo, infos et comptes.'
        );
      }

      const htmlWithoutEntry = detectedScript
        ? rawHtml.replace(detectedScript.rawTag, '')
        : rawHtml.replace(
            /<script\b[^>]*src=["'][^"']*\.(tsx|ts|jsx)[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
            ''
          );
      let outHtml = normalizeHtmlRootPaths(htmlWithoutEntry);

      const headStartInjections: string[] = [];
      if (hasExternals) {
        headStartInjections.push(
          `<script type="importmap">${JSON.stringify({ imports: importMap })}</script>`
        );
      }

      const headEndInjections: string[] = [];
      if (usesTailwind) {
        headEndInjections.push(
          `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>`
        );
      }
      for (const cssUrl of compiled.externalCssUrls) {
        headEndInjections.push(`<link rel="stylesheet" href="${cssUrl}" />`);
      }
      if (finalCss.trim().length > 0) {
        if (usesTailwind && /@(apply|theme|layer)\b/.test(finalCss)) {
          headEndInjections.push(
            `<style type="text/tailwindcss">\n${finalCss.replace(/<\/style>/gi, '<\\/style>')}\n</style>`
          );
        } else {
          headEndInjections.push(`<link rel="stylesheet" href="./tfc-bundle.css" />`);
        }
      }

      // Inject importmap at the VERY TOP of <head> so no module script precedes it
      if (headStartInjections.length > 0) {
        if (/<head[^>]*>/i.test(outHtml)) {
          outHtml = outHtml.replace(
            /<head[^>]*>/i,
            (m) => `${m}\n${headStartInjections.join('\n')}`
          );
        } else {
          outHtml = `${headStartInjections.join('\n')}\n${outHtml}`;
        }
      }

      if (headEndInjections.length > 0) {
        if (outHtml.includes('</head>')) {
          outHtml = outHtml.replace('</head>', `${headEndInjections.join('\n')}\n</head>`);
        } else {
          outHtml = `${outHtml}\n${headEndInjections.join('\n')}`;
        }
      }

      outHtml = injectDiagnosticBridge(outHtml);

      const bodyTag = `<script type="module" src="./tfc-bundle.js"></script>`;
      if (outHtml.includes('</body>')) {
        outHtml = outHtml.replace('</body>', `${bodyTag}\n</body>`);
      } else {
        outHtml = `${outHtml}\n${bodyTag}`;
      }

      const outputFiles: StoredFileEntry[] = [];
      const jsBuf = stringToArrayBuffer(compiled.jsCode);
      outputFiles.push({
        path: 'tfc-bundle.js',
        mimeType: 'application/javascript; charset=utf-8',
        size: jsBuf.byteLength,
        content: jsBuf,
      });

      if (finalCss.trim().length > 0) {
        const cssBuf = stringToArrayBuffer(finalCss);
        outputFiles.push({
          path: 'tfc-bundle.css',
          mimeType: 'text/css; charset=utf-8',
          size: cssBuf.byteLength,
          content: cssBuf,
        });
      }

      const htmlBuf = stringToArrayBuffer(outHtml);
      outputFiles.push({
        path: 'index.html',
        mimeType: 'text/html; charset=utf-8',
        size: htmlBuf.byteLength,
        content: htmlBuf,
      });

      const publicPrefixes = ['public/', htmlDir ? `${htmlDir}/public/` : ''].filter(Boolean);
      const htmlDirPrefix = htmlDir ? `${htmlDir}/` : '';
      for (const [p, buf] of fileMap.entries()) {
        const matchingPub = publicPrefixes.find((pref) => p.startsWith(pref) && p !== `${pref}index.html`);
        if (matchingPub) {
          const rel = p.slice(matchingPub.length);
          outputFiles.push({
            path: rel,
            mimeType: getMimeType(rel),
            size: buf.byteLength,
            content: buf,
          });
        } else if (
          !p.endsWith('.ts') &&
          !p.endsWith('.tsx') &&
          !p.endsWith('.jsx') &&
          p !== entryHtmlPath &&
          ((!p.startsWith('src/') && !p.startsWith('client/src/')) || p.endsWith('.css'))
        ) {
          const rel = htmlDirPrefix && p.startsWith(htmlDirPrefix) ? p.slice(htmlDirPrefix.length) : p;
          const processedBuf =
            rel.endsWith('.css') && usesTailwind
              ? stringToArrayBuffer(
                  uint8ToString(buf)
                    .replace(/@import\s+["']tailwindcss["'];?/g, '')
                    .replace(/@tailwind\s+(base|components|utilities);?/g, '')
                    .replace(/@apply\s+[^;]+;/g, '')
                )
              : buf;
          outputFiles.push({
            path: rel,
            mimeType: getMimeType(rel),
            size: processedBuf.byteLength,
            content: processedBuf,
          });
        }
      }

      appendConfigFile(outputFiles, options?.apiBaseUrl, mergedEnvVars);

      compilerNotes.push(
        `Bundle généré avec succès (${(jsBuf.byteLength / 1024).toFixed(1)} Ko JS).`
      );

      return {
        ok: true,
        suggestedName: extractHtmlTitle(rawHtml) || pkg?.name || bundle.originName,
        suggestedIconDataUrl: extractFaviconDataUrl(rawHtml, htmlDir, fileMap),
        sourceType: 'replit-compiled',
        entryPoint: 'index.html',
        files: outputFiles,
        compilerNotes,
        warnings,
        dependencies: pkg?.dependencies,
        detectedEnvKeys: allEnvKeys,
        prefilledEnvVars: mergedEnvVars,
        usesApiRoutes: usesApiRoutes || hasPythonBackend || hasNodeServer,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        suggestedName: extractHtmlTitle(rawHtml) || pkg?.name || bundle.originName,
        sourceType: 'replit-compiled',
        entryPoint: 'index.html',
        files: [],
        compilerNotes,
        warnings,
        fatalError: `Échec de la compilation Replit/TypeScript : ${msg}`,
        detectedEnvKeys,
        prefilledEnvVars: mergedEnvVars,
        usesApiRoutes,
      };
    }
  }

  // 4. Pure static / HTML+JS+CSS web pack
  const rootPrefix = htmlDir ? `${htmlDir}/` : '';
  const outputFiles: StoredFileEntry[] = [];

  for (const [p, buf] of fileMap.entries()) {
    let rel = p;
    if (rootPrefix && p.startsWith(rootPrefix)) {
      rel = p.slice(rootPrefix.length);
    }
    const content =
      p === entryHtmlPath
        ? stringToArrayBuffer(
            injectDiagnosticBridge(normalizeHtmlRootPaths(uint8ToString(buf)))
          )
        : buf;
    outputFiles.push({
      path: p === entryHtmlPath ? 'index.html' : rel,
      mimeType: getMimeType(rel),
      size: content.byteLength,
      content,
    });
  }

  if ((hasPythonBackend || hasNodeServer || usesApiRoutes) && !options?.apiBaseUrl) {
    warnings.push(
      'Backend ou routes /api/* détectés : configurez « URL du serveur Backend / Proxy » pour activer les services en ligne.'
    );
  }

  appendConfigFile(outputFiles, options?.apiBaseUrl, mergedEnvVars);

  const sourceType: AppSourceType = isReplit ? 'replit-static' : 'static';
  compilerNotes.push(
    isReplit
      ? 'Projet web Replit statique prêt (HTML/CSS/JS).'
      : 'Pack web statique détecté et normalisé.'
  );

  return {
    ok: true,
    suggestedName: extractHtmlTitle(rawHtml) || pkg?.name || bundle.originName,
    suggestedIconDataUrl: extractFaviconDataUrl(rawHtml, htmlDir, fileMap),
    sourceType,
    entryPoint: 'index.html',
    files: outputFiles,
    compilerNotes,
    warnings,
    dependencies: pkg?.dependencies,
    detectedEnvKeys,
    prefilledEnvVars: mergedEnvVars,
    usesApiRoutes: usesApiRoutes || hasPythonBackend || hasNodeServer,
  };
}
