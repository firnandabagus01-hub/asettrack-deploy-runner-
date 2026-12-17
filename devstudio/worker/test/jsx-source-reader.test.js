import test from "node:test";
import assert from "node:assert/strict";
import { analyzeJsxSource } from "../src/jsx-source-reader.js";

test("indexes JSX components, imports, exports, hooks, and tags", () => {
  const source = `import React, { useState } from "react";
import Panel from "./Panel.jsx";
export function Dashboard() {
  const [open, setOpen] = useState(false);
  return <main><Panel /><button /></main>;
}`;
  const result = analyzeJsxSource(source, { filePath: "src/Dashboard.jsx" });
  assert.equal(result.language, "jsx");
  assert.ok(result.componentDeclarations.includes("Dashboard"));
  assert.ok(result.imports.includes("react"));
  assert.ok(result.imports.includes("./Panel.jsx"));
  assert.ok(result.exports.includes("Dashboard"));
  assert.ok(result.hooks.includes("useState"));
  assert.ok(result.jsxTags.includes("main"));
  assert.ok(result.jsxTags.includes("Panel"));
  assert.ok(result.selfClosingTagOccurrences >= 1);
});

test("recognizes TSX and rejects non-JSX paths", () => {
  assert.equal(analyzeJsxSource("export default () => <div />", { filePath: "src/App.tsx" }).language, "tsx");
  assert.throws(() => analyzeJsxSource("<div />", { filePath: "src/App.js" }), /extension_rejected/);
});

test("enforces the bounded source size", () => {
  assert.throws(() => analyzeJsxSource("x".repeat(256 * 1024 + 1), { filePath: "App.jsx" }), /too_large/);
});
