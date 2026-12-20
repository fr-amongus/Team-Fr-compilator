import type { StoredFileEntry } from '../../types/app';
import { normalizePath } from './inputLoader';

function bufferToText(buf: ArrayBuffer): string {
  return new TextDecoder('utf-8').decode(buf);
}

function bufferToDataUrl(buf: ArrayBuffer, mime: string): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Fallback self-contained HTML builder used only when neither Electron local server
 * nor Service Worker virtual runtime is active.
 */
export function buildFallbackHtmlDocument(
  files: StoredFileEntry[],
  entryPoint = 'index.html'
): string {
  const map = new Map<string, StoredFileEntry>();
  for (const f of files) {
    map.set(normalizePath(f.path), f);
  }

  const entry = map.get(normalizePath(entryPoint)) || map.get('index.html');
  if (!entry) {
    return '<html><body style="background:#090d16;color:#fff;padding:24px;font-family:sans-serif">index.html introuvable</body></html>';
  }

  let html = bufferToText(entry.content);

  // Inline local stylesheets (supporting href before or after rel)
  html = html.replace(
    /<link\b([^>]*)>/gi,
    (full, attrs: string) => {
      if (!/\brel=["']stylesheet["']/i.test(attrs)) return full;
      const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
      if (!hrefMatch) return full;
      const href = hrefMatch[1];
      if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('data:')) {
        return full;
      }
      const clean = normalizePath(href.replace(/^\.\//, ''));
      const cssFile = map.get(clean);
      if (!cssFile) return full;
      return `<style>\n${bufferToText(cssFile.content)}\n</style>`;
    }
  );

  // Inline local scripts
  html = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (full, before: string, src: string, after: string) => {
      if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('data:')) {
        return full;
      }
      const clean = normalizePath(src.replace(/^\.\//, ''));
      const jsFile = map.get(clean);
      if (!jsFile) return full;
      const attrs = `${before} ${after}`.trim();
      const jsText = bufferToText(jsFile.content).replace(/<\/script>/gi, '<\\/script>');
      return `<script ${attrs}>\n${jsText}\n</script>`;
    }
  );

  // Inline local images
  html = html.replace(
    /<img\b([^>]*)src=["']([^"']+)["']([^>]*)>/gi,
    (full, before: string, src: string, after: string) => {
      if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('data:')) {
        return full;
      }
      const clean = normalizePath(src.replace(/^\.\//, ''));
      const imgFile = map.get(clean);
      if (!imgFile) return full;
      const dataUrl = bufferToDataUrl(imgFile.content, imgFile.mimeType);
      return `<img ${before} src="${dataUrl}" ${after}>`;
    }
  );

  return html;
}
