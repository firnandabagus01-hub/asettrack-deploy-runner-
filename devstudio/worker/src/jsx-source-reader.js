const MAX_SOURCE_BYTES = 256 * 1024;
const IDENTIFIER = /^[A-Za-z_$][\\w$]*$/;

function unique(values, limit = 100) {
  return [...new Set(values)].filter(value => typeof value === "string").slice(0, limit);
}

/**
 * Bounded, read-only structural index for JSX/TSX source.
 * This is deliberately not a compiler: it never evaluates code or resolves modules.
 */
export function analyzeJsxSource(content, { filePath = "" } = {}) {
  if (typeof content !== "string") throw new TypeError("jsx_reader_content_invalid");
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes > MAX_SOURCE_BYTES) throw new Error("jsx_reader_source_too_large");
  if (!/\\.(?:jsx|tsx)$/i.test(filePath)) throw new Error("jsx_reader_extension_rejected");

  const imports = [];
  const importPattern = /\\bimport\\s+(?:[\\s\\S]*?\\s+from\\s+)?["']([^"'\\n]+)["']/g;
  for (const match of content.matchAll(importPattern)) imports.push(match[1]);

  const declarations = [];
  const declarationPatterns = [
    /\\bfunction\\s+([A-Z][A-Za-z0-9_$]*)\\s*\\(/g,
    /\\bclass\\s+([A-Z][A-Za-z0-9_$]*)\\b/g,
    /\\bconst\\s+([A-Z][A-Za-z0-9_$]*)\\s*=\\s*(?:memo\\s*\\(|forwardRef\\s*\\(|(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][\\w$]*\\s*=>))/g
  ];
  for (const pattern of declarationPatterns) {
    for (const match of content.matchAll(pattern)) declarations.push(match[1]);
  }

  const tags = [];
  const tagPattern = /<\\s*(\\/?)([A-Za-z][A-Za-z0-9_$.-]*)(?=[\\s/>])/g;
  for (const match of content.matchAll(tagPattern)) tags.push((match[1] ? "/" : "") + match[2]);

  const hooks = [];
  const hookPattern = /\\b(use[A-Z][A-Za-z0-9_$]*)\\s*\\(/g;
  for (const match of content.matchAll(hookPattern)) hooks.push(match[1]);

  const exports = [];
  const exportPattern = /\\bexport\\s+(?:default\\s+)?(?:function|class|const|let|var)\\s+([A-Za-z_$][\\w$]*)/g;
  for (const match of content.matchAll(exportPattern)) exports.push(match[1]);
  if (/\\bexport\\s+default\\s+(?!function\\b|class\\b)/.test(content)) exports.push("default");

  const lineCount = content.length ? content.split(/\\r\\n|\\r|\\n/).length : 0;
  const openingTags = tags.filter(tag => !tag.startsWith("/"));
  const closingTags = tags.filter(tag => tag.startsWith("/")).map(tag => tag.slice(1));

  return Object.freeze({
    language: /\\.tsx$/i.test(filePath) ? "tsx" : "jsx",
    bytes,
    lineCount,
    componentDeclarations: unique(declarations),
    imports: unique(imports),
    exports: unique(exports),
    hooks: unique(hooks),
    jsxTags: unique(tags.map(tag => tag.replace(/^\\//, ""))),
    tagOccurrences: tags.length,
    openingTagOccurrences: openingTags.length,
    closingTagOccurrences: closingTags.length,
    selfClosingTagOccurrences: (content.match(/<\\s*[A-Za-z][A-Za-z0-9_$.-]*\\b[^<>]*\\/>/g) || []).length,
    note: "structural_index_only_not_a_full_parser"
  });
}
