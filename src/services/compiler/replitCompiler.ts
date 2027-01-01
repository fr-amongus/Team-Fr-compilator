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
    const wasmURL = new URL('./esbuild.wasm', document.baseURI || window.location.href).href;
    esbuildInitPromise = esbuild
      .initialize({
        wasmURL,
        worker: false,
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Cannot call "initialize" more than once')) {
          return;
        }
        esbuildInitPromise = null;
        throw err;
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

interface TsPathAliasRule {
  prefix: string;
  suffix: string;
  exact: boolean;
  targets: string[];
}

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseTsConfigPaths(fileMap: Map<string, ArrayBuffer>): {
  rules: TsPathAliasRule[];
  detectedKeys: string[];
} {
  const candidates = [
    'tsconfig.json',
    'tsconfig.app.json',
    'client/tsconfig.json',
    'tsconfig.base.json',
  ];
  const rules: TsPathAliasRule[] = [];
  const detectedKeys = new Set<string>();

  for (const cfgPath of candidates) {
    const buf = fileMap.get(cfgPath);
    if (!buf) continue;
    try {
      const cleaned = stripJsonCommentsAndTrailingCommas(uint8ToString(buf));
      const parsed = JSON.parse(cleaned) as {
        compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
      };
      const opts = parsed?.compilerOptions;
      if (!opts?.paths) continue;

      const cfgDir = dirname(cfgPath);
      const baseDir = opts.baseUrl
        ? resolvePosixPath(cfgDir, opts.baseUrl)
        : cfgDir;

      for (const [pattern, targets] of Object.entries(opts.paths)) {
        if (!Array.isArray(targets) || targets.length === 0) continue;
        detectedKeys.add(pattern);
        const starIdx = pattern.indexOf('*');
        const resolvedTargets = targets.map((t) =>
          resolvePosixPath(baseDir, t.replace(/^\.\//, ''))
        );
        if (starIdx === -1) {
          rules.push({
            prefix: pattern,
            suffix: '',
            exact: true,
            targets: resolvedTargets,
          });
        } else {
          rules.push({
            prefix: pattern.slice(0, starIdx),
            suffix: pattern.slice(starIdx + 1),
            exact: false,
            targets: resolvedTargets,
          });
        }
      }
    } catch {
      // Ignore malformed tsconfig.json
    }
  }

  rules.sort((a, b) => b.prefix.length - a.prefix.length);
  return { rules, detectedKeys: Array.from(detectedKeys) };
}

function resolveTsAliasPath(
  specifier: string,
  rules: TsPathAliasRule[],
  fileMap: Map<string, ArrayBuffer>
): string | null {
  for (const rule of rules) {
    if (rule.exact) {
      if (specifier !== rule.prefix) continue;
      for (const target of rule.targets) {
        const hit = resolveVirtualFile(target, fileMap);
        if (hit) return hit;
      }
    } else if (
      specifier.startsWith(rule.prefix) &&
      specifier.endsWith(rule.suffix)
    ) {
      const wildcard = specifier.slice(
        rule.prefix.length,
        specifier.length - rule.suffix.length
      );
      for (const target of rule.targets) {
        const starPos = target.indexOf('*');
        const substituted =
          starPos === -1
            ? target
            : target.slice(0, starPos) + wildcard + target.slice(starPos + 1);
        const hit = resolveVirtualFile(substituted, fileMap);
        if (hit) return hit;
      }
    }
  }
  return null;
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
  function send(level, message, stack, extra) {
    var msgStr = String(message || '');
    var isNet = extra && extra.kind === 'network';
    if (!isNet && capturedErrors.length < 50) {
      capturedErrors.push(msgStr + (stack ? '\\n' + String(stack) : ''));
    }
    try {
      window.parent && window.parent.postMessage(Object.assign({
        source: 'tfc-app-runtime',
        level: level,
        message: msgStr,
        stack: stack ? String(stack) : ''
      }, extra || {}), '*');
    } catch (_) {}
    if (!isNet) {
      setTimeout(showOnScreenFallback, 1200);
    }
  }
  function sanitizeNetUrl(raw) {
    try {
      var u = new URL(String(raw || ''), window.location.href);
      return u.origin === window.location.origin ? (u.pathname + u.search) : u.href;
    } catch (_) {
      return String(raw || '');
    }
  }
  if (typeof window.fetch === 'function') {
    var origNetFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      var start = Date.now();
      var method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
      var rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
      var reqUrl = sanitizeNetUrl(rawUrl);
      return origNetFetch(input, init).then(function(res) {
        if (!res.ok) {
          var dur = Date.now() - start;
          var level = res.status >= 500 || res.status === 0 ? 'error' : 'warn';
          try {
            res.clone().text().then(function(txt) {
              var snippet = (txt || '').replace(/\\s+/g, ' ').slice(0, 180);
              send(level, 'HTTP ' + res.status + ' ' + String(method).toUpperCase() + ' ' + reqUrl, snippet, {
                kind: 'network',
                method: String(method).toUpperCase(),
                url: reqUrl,
                status: res.status,
                statusText: res.statusText || '',
                durationMs: dur
              });
            }).catch(function() {
              send(level, 'HTTP ' + res.status + ' ' + String(method).toUpperCase() + ' ' + reqUrl, '', {
                kind: 'network',
                method: String(method).toUpperCase(),
                url: reqUrl,
                status: res.status,
                statusText: res.statusText || '',
                durationMs: dur
              });
            });
          } catch (_) {}
        }
        return res;
      }, function(err) {
        var dur = Date.now() - start;
        send('error', 'NETWORK FAIL ' + String(method).toUpperCase() + ' ' + reqUrl + ' (' + (err && err.message ? err.message : 'Erreur réseau') + ')', '', {
          kind: 'network',
          method: String(method).toUpperCase(),
          url: reqUrl,
          status: 0,
          statusText: 'Network Error',
          durationMs: dur
        });
        throw err;
      });
    };
  }
  if (typeof window.XMLHttpRequest === 'function') {
    var origXhrOpen = window.XMLHttpRequest.prototype.open;
    var origXhrSend = window.XMLHttpRequest.prototype.send;
    window.XMLHttpRequest.prototype.open = function(method, url) {
      this.__tfcMethod = String(method || 'GET').toUpperCase();
      this.__tfcUrl = sanitizeNetUrl(url);
      return origXhrOpen.apply(this, arguments);
    };
    window.XMLHttpRequest.prototype.send = function() {
      var xhr = this;
      var started = Date.now();
      xhr.addEventListener('loadend', function() {
        var st = xhr.status || 0;
        if (st >= 400 || st === 0) {
          var dur = Date.now() - started;
          var level = st >= 500 || st === 0 ? 'error' : 'warn';
          var snippet = typeof xhr.responseText === 'string' ? xhr.responseText.replace(/\\s+/g, ' ').slice(0, 180) : '';
          send(level, 'HTTP ' + st + ' ' + (xhr.__tfcMethod || 'GET') + ' ' + (xhr.__tfcUrl || ''), snippet, {
            kind: 'network',
            method: xhr.__tfcMethod || 'GET',
            url: xhr.__tfcUrl || '',
            status: st,
            statusText: xhr.statusText || '',
            durationMs: dur
          });
        }
      });
      return origXhrSend.apply(this, arguments);
    };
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

function adjustRelativeConfigPath(html: string, relHtmlPath: string): string {
  const depth = normalizePath(relHtmlPath).split('/').length - 1;
  if (depth <= 0) return html;
  const prefix = '../'.repeat(depth);
  return html.replace(/src=["']\.\/tfc-config\.js["']/gi, `src="${prefix}tfc-config.js"`);
}

function injectDiagnosticBridge(html: string, relHtmlPath = 'index.html'): string {
  let out = html;
  if (!out.includes('data-tfc-bridge')) {
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head[^>]*>/i, (m) => `${m}\n${DIAGNOSTIC_BRIDGE_SCRIPT}`);
    } else {
      out = `${DIAGNOSTIC_BRIDGE_SCRIPT}\n${out}`;
    }
  }
  out = injectConfigScriptTag(out);
  return adjustRelativeConfigPath(out, relHtmlPath);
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

function resolveCssText(
  cssText: string,
  cssPath: string,
  htmlDir: string,
  fileMap: Map<string, ArrayBuffer>,
  externalCssUrls: string[],
  visited = new Set<string>()
): string {
  if (visited.has(cssPath)) return '';
  visited.add(cssPath);
  const cssDir = dirname(cssPath);

  const inlinedImports = cssText.replace(
    /@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])\s*([^;]*);/gi,
    (full, urlTarget: string | undefined, strTarget: string | undefined, media: string) => {
      const target = (urlTarget || strTarget || '').trim();
      if (!target) return full;
      if (target.startsWith('http://') || target.startsWith('https://')) {
        externalCssUrls.push(target);
        return '';
      }
      if (!target.startsWith('.') && !target.startsWith('/')) {
        if (target === 'tailwindcss' || target.startsWith('tailwindcss/')) return full;
        externalCssUrls.push(`https://esm.sh/${target}`);
        return '';
      }
      const candidate = target.startsWith('/')
        ? htmlDir
          ? resolvePosixPath(htmlDir, target.replace(/^\/+/, ''))
          : normalizePath(target)
        : resolvePosixPath(cssDir, target);
      const importedBuf = fileMap.get(candidate) || fileMap.get(normalizePath(target));
      if (!importedBuf) return '';
      const resolvedChild = resolveCssText(
        uint8ToString(importedBuf),
        candidate,
        htmlDir,
        fileMap,
        externalCssUrls,
        visited
      );
      const cleanMedia = (media || '').trim();
      return cleanMedia ? `@media ${cleanMedia} {\n${resolvedChild}\n}` : resolvedChild;
    }
  );

  return inlinedImports.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (full, rawRef: string) => {
    const ref = rawRef.trim();
    if (
      !ref ||
      ref.startsWith('data:') ||
      ref.startsWith('http://') ||
      ref.startsWith('https://') ||
      ref.startsWith('#')
    ) {
      return full;
    }
    const cleanRef = ref.split('?')[0].split('#')[0];
    const candidate = cleanRef.startsWith('/')
      ? htmlDir
        ? resolvePosixPath(htmlDir, cleanRef.replace(/^\/+/, ''))
        : normalizePath(cleanRef)
      : resolvePosixPath(cssDir, cleanRef);
    const assetBuf = fileMap.get(candidate) || fileMap.get(normalizePath(cleanRef));
    if (!assetBuf || assetBuf.byteLength > 2 * 1024 * 1024) {
      return full;
    }
    const dataUrl = arrayBufferToDataUrl(assetBuf, getMimeType(candidate));
    return `url("${dataUrl}")`;
  });
}

function hasValidPrebuiltScripts(
  html: string,
  root: string,
  fileMap: Map<string, ArrayBuffer>
): boolean {
  const scriptSrcMatches = Array.from(html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi));
  const localSrcs = scriptSrcMatches
    .map((m) => m[1].split('?')[0].split('#')[0])
    .filter((src) => src && !src.startsWith('http://') && !src.startsWith('https://') && !src.startsWith('data:'));

  if (localSrcs.length === 0) {
    return /<script\b[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html);
  }

  return localSrcs.some((src) => {
    const rel = src.replace(/^\/+/, '').replace(/^\.\//, '');
    return fileMap.has(`${root}/${rel}`) || fileMap.has(normalizePath(src));
  });
}

async function compileFrontendWithEsbuild(
  entryPath: string,
  htmlDir: string,
  fileMap: Map<string, ArrayBuffer>,
  envKeys: string[],
  tsAliases: TsPathAliasRule[] = []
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

        if (tsAliases.length > 0) {
          const fromTsConfig = resolveTsAliasPath(cleanArgPath, tsAliases, fileMap);
          if (fromTsConfig) {
            return { path: fromTsConfig + assetQuery, namespace: 'tfc-mem' };
          }
        }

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
          const cssText = resolveCssText(
            uint8ToString(buffer),
            realPath,
            htmlDir,
            fileMap,
            externalCssUrls
          );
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

function pushUniqueFile(list: StoredFileEntry[], entry: StoredFileEntry): void {
  const norm = normalizePath(entry.path);
  const idx = list.findIndex((item) => normalizePath(item.path) === norm);
  if (idx >= 0) {
    list[idx] = { ...entry, path: norm };
  } else {
    list.push({ ...entry, path: norm });
  }
}

function assembleCompiledHtml(params: {
  sourceHtml: string;
  relHtmlPath: string;
  detectedScript: DetectedScriptEntry | null;
  bundleJsRelPath: string;
  bundleCssRelPath: string | null;
  finalCss: string;
  usesTailwind: boolean;
  importMap: Record<string, string>;
  externalCssUrls: string[];
}): string {
  const depth = normalizePath(params.relHtmlPath).split('/').length - 1;
  const relPrefix = depth > 0 ? '../'.repeat(depth) : './';
  const htmlWithoutEntry = params.detectedScript
    ? params.sourceHtml.replace(params.detectedScript.rawTag, '')
    : params.sourceHtml.replace(
        /<script\b[^>]*src=["'][^"']*\.(tsx|ts|jsx)[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
        ''
      );
  let outHtml = normalizeHtmlRootPaths(htmlWithoutEntry);

  const headStartInjections: string[] = [];
  if (Object.keys(params.importMap).length > 0) {
    headStartInjections.push(
      `<script type="importmap">${JSON.stringify({ imports: params.importMap })}</script>`
    );
  }

  const headEndInjections: string[] = [];
  if (params.usesTailwind) {
    headEndInjections.push(
      `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>`
    );
  }
  for (const cssUrl of params.externalCssUrls) {
    headEndInjections.push(`<link rel="stylesheet" href="${cssUrl}" />`);
  }
  if (params.finalCss.trim().length > 0) {
    if (params.usesTailwind && /@(apply|theme|layer)\b/.test(params.finalCss)) {
      headEndInjections.push(
        `<style type="text/tailwindcss">\n${params.finalCss.replace(/<\/style>/gi, '<\\/style>')}\n</style>`
      );
    } else if (params.bundleCssRelPath) {
      headEndInjections.push(`<link rel="stylesheet" href="${relPrefix}${params.bundleCssRelPath}" />`);
    }
  }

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

  outHtml = injectDiagnosticBridge(outHtml, params.relHtmlPath);

  const bodyTag = `<script type="module" src="${relPrefix}${params.bundleJsRelPath}"></script>`;
  if (outHtml.includes('</body>')) {
    outHtml = outHtml.replace('</body>', `${bodyTag}\n</body>`);
  } else {
    outHtml = `${outHtml}\n${bodyTag}`;
  }
  return outHtml;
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
  const tsConfig = parseTsConfigPaths(fileMap);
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

  if (tsConfig.detectedKeys.length > 0) {
    compilerNotes.push(
      `Alias tsconfig.json détectés : ${tsConfig.detectedKeys.slice(0, 4).join(', ')}${tsConfig.detectedKeys.length > 4 ? '…' : ''}.`
    );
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
      const validPrebuilt =
        (!uncompiledScript || !/\.(tsx|ts|jsx)$/i.test(uncompiledScript.resolvedPath)) &&
        hasValidPrebuiltScripts(html, root, fileMap);
      if (validPrebuilt) {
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
          const content = rel.toLowerCase().endsWith('.html')
            ? stringToArrayBuffer(
                injectDiagnosticBridge(normalizeHtmlRootPaths(uint8ToString(buf)), rel)
              )
            : buf;
          pushUniqueFile(outputFiles, {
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
        allEnvKeys,
        tsConfig.rules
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

      const hasMainCss = finalCss.trim().length > 0;
      const outHtml = assembleCompiledHtml({
        sourceHtml: rawHtml,
        relHtmlPath: 'index.html',
        detectedScript,
        bundleJsRelPath: 'tfc-bundle.js',
        bundleCssRelPath: hasMainCss ? 'tfc-bundle.css' : null,
        finalCss,
        usesTailwind,
        importMap,
        externalCssUrls: compiled.externalCssUrls,
      });

      const outputFiles: StoredFileEntry[] = [];
      const jsBuf = stringToArrayBuffer(compiled.jsCode);
      pushUniqueFile(outputFiles, {
        path: 'tfc-bundle.js',
        mimeType: 'application/javascript; charset=utf-8',
        size: jsBuf.byteLength,
        content: jsBuf,
      });

      if (hasMainCss) {
        const cssBuf = stringToArrayBuffer(finalCss);
        pushUniqueFile(outputFiles, {
          path: 'tfc-bundle.css',
          mimeType: 'text/css; charset=utf-8',
          size: cssBuf.byteLength,
          content: cssBuf,
        });
      }

      const htmlBuf = stringToArrayBuffer(outHtml);
      pushUniqueFile(outputFiles, {
        path: 'index.html',
        mimeType: 'text/html; charset=utf-8',
        size: htmlBuf.byteLength,
        content: htmlBuf,
      });

      const publicPrefixes = ['public/', htmlDir ? `${htmlDir}/public/` : ''].filter(Boolean);
      const htmlDirPrefix = htmlDir ? `${htmlDir}/` : '';
      let extraHtmlCount = 0;

      for (const [p, buf] of fileMap.entries()) {
        const matchingPub = publicPrefixes.find((pref) => p.startsWith(pref) && p !== `${pref}index.html`);
        if (matchingPub) {
          const rel = p.slice(matchingPub.length);
          const content = rel.toLowerCase().endsWith('.html')
            ? stringToArrayBuffer(
                injectDiagnosticBridge(normalizeHtmlRootPaths(uint8ToString(buf)), rel)
              )
            : buf;
          if (rel.toLowerCase().endsWith('.html')) extraHtmlCount++;
          pushUniqueFile(outputFiles, {
            path: rel,
            mimeType: getMimeType(rel),
            size: content.byteLength,
            content,
          });
        } else if (
          !p.endsWith('.ts') &&
          !p.endsWith('.tsx') &&
          !p.endsWith('.jsx') &&
          p !== entryHtmlPath &&
          !prebuiltRoots.some((root) => p.startsWith(`${root}/`)) &&
          ((!p.startsWith('src/') && !p.startsWith('client/src/')) || p.endsWith('.css'))
        ) {
          const rel = htmlDirPrefix && p.startsWith(htmlDirPrefix) ? p.slice(htmlDirPrefix.length) : p;
          if (rel.toLowerCase().endsWith('.html')) {
            extraHtmlCount++;
            const subHtmlDir = dirname(p);
            const subHtmlText = uint8ToString(buf);
            const subScript = findEntryScriptInHtml(subHtmlText, subHtmlDir, fileMap);
            if (subScript && fileMap.has(subScript.resolvedPath)) {
              const subCompiled = await compileFrontendWithEsbuild(
                subScript.resolvedPath,
                subHtmlDir,
                fileMap,
                allEnvKeys,
                tsConfig.rules
              );
              const subTailwind =
                usesTailwind ||
                subCompiled.cssCode.includes('@import "tailwindcss"') ||
                subCompiled.cssCode.includes('@tailwind ');
              const subFinalCss = subTailwind
                ? subCompiled.cssCode
                    .replace(/@import\s+["']tailwindcss["'];?/g, '')
                    .replace(/@tailwind\s+(base|components|utilities);?/g, '')
                : subCompiled.cssCode;
              const pageSlug = rel.replace(/\.html$/i, '').replace(/[^a-z0-9]+/gi, '-');
              const subJsName = `tfc-page-${pageSlug}.js`;
              const subCssName = subFinalCss.trim() ? `tfc-page-${pageSlug}.css` : null;
              const subImportMap = buildImportMap(subCompiled.externalPackages, allDeps);
              const assembledSub = assembleCompiledHtml({
                sourceHtml: subHtmlText,
                relHtmlPath: rel,
                detectedScript: subScript,
                bundleJsRelPath: subJsName,
                bundleCssRelPath: subCssName,
                finalCss: subFinalCss,
                usesTailwind: subTailwind,
                importMap: subImportMap,
                externalCssUrls: subCompiled.externalCssUrls,
              });
              const subJsBuf = stringToArrayBuffer(subCompiled.jsCode);
              pushUniqueFile(outputFiles, {
                path: subJsName,
                mimeType: 'application/javascript; charset=utf-8',
                size: subJsBuf.byteLength,
                content: subJsBuf,
              });
              if (subCssName) {
                const subCssBuf = stringToArrayBuffer(subFinalCss);
                pushUniqueFile(outputFiles, {
                  path: subCssName,
                  mimeType: 'text/css; charset=utf-8',
                  size: subCssBuf.byteLength,
                  content: subCssBuf,
                });
              }
              const subHtmlBuf = stringToArrayBuffer(assembledSub);
              pushUniqueFile(outputFiles, {
                path: rel,
                mimeType: 'text/html; charset=utf-8',
                size: subHtmlBuf.byteLength,
                content: subHtmlBuf,
              });
            } else {
              const staticSubBuf = stringToArrayBuffer(
                injectDiagnosticBridge(normalizeHtmlRootPaths(subHtmlText), rel)
              );
              pushUniqueFile(outputFiles, {
                path: rel,
                mimeType: 'text/html; charset=utf-8',
                size: staticSubBuf.byteLength,
                content: staticSubBuf,
              });
            }
            continue;
          }

          const processedBuf =
            rel.endsWith('.css') && usesTailwind
              ? stringToArrayBuffer(
                  uint8ToString(buf)
                    .replace(/@import\s+["']tailwindcss["'];?/g, '')
                    .replace(/@tailwind\s+(base|components|utilities);?/g, '')
                    .replace(/@apply\s+[^;]+;/g, '')
                )
              : buf;
          pushUniqueFile(outputFiles, {
            path: rel,
            mimeType: getMimeType(rel),
            size: processedBuf.byteLength,
            content: processedBuf,
          });
        }
      }

      if (extraHtmlCount > 0) {
        compilerNotes.push(
          `${extraHtmlCount} page(s) HTML supplémentaire(s) préparée(s) (mode multi-pages).`
        );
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
    const outPath = p === entryHtmlPath ? 'index.html' : rel;
    const isHtml = outPath.toLowerCase().endsWith('.html');
    const content = isHtml
      ? stringToArrayBuffer(
          injectDiagnosticBridge(normalizeHtmlRootPaths(uint8ToString(buf)), outPath)
        )
      : buf;
    pushUniqueFile(outputFiles, {
      path: outPath,
      mimeType: getMimeType(outPath),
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
