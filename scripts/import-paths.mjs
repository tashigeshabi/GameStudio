import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = process.cwd();
const paths = JSON.parse(fs.readFileSync("tsconfig.json", "utf8")).compilerOptions.paths;
const aliases = Object.entries(paths).map(([key, [dir]]) => [
  key.slice(0, -1), path.resolve(root, dir.slice(0, -1)),
]);

function aliasFor(file, specifier) {
  if (/^@(shared|desktop|daemon)\//.test(specifier)) return "@/" + specifier.slice(1);
  if (!specifier.startsWith("../")) return specifier;
  const target = path.resolve(path.dirname(file), specifier);
  for (const [prefix, dir] of aliases) {
    if (target.startsWith(dir + path.sep)) return prefix + path.relative(dir, target).split(path.sep).join("/");
  }
  return specifier;
}

function isModulePath(node, parent, grandparent = parent?.parent) {
  return ts.isStringLiteralLike(node) && parent && (
    parent.moduleSpecifier === node ||
    (ts.isExternalModuleReference(parent) && parent.expression === node) ||
    (ts.isCallExpression(parent) && parent.arguments[0] === node &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
       (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))) ||
    (ts.isLiteralTypeNode(parent) && grandparent && ts.isImportTypeNode(grandparent))
  );
}

// 只改模块路径，保留注释、模板字符串、换行及其他格式。
function checkImports(write) {
  let count = 0;
  for (const file of ts.sys.readDirectory("src", [".ts", ".tsx", ".cts", ".mts"])) {
    const source = fs.readFileSync(file, "utf8");
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const edits = [];
    function visit(node) {
      if (isModulePath(node, node.parent)) {
        const next = aliasFor(file, node.text);
        if (next !== node.text) {
          edits.push([node.getStart(tree) + 1, node.end - 1, next]);
          if (!write) console.error(file + ": " + node.text + " -> " + next);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    if (!edits.length) continue;
    count += edits.length;
    if (write) {
      let result = source;
      for (const [start, end, next] of edits.reverse()) result = result.slice(0, start) + next + result.slice(end);
      fs.writeFileSync(file, result);
    }
  }
  console.log("Import paths " + (write ? "updated" : "requiring aliases") + ": " + count);
  if (!write && count) process.exitCode = 1;
}

// 宿主代码由 Node.js 直接加载。生成 JS 和声明时将别名还原为相对路径。
function relativeImports(context) {
  return (file) => {
    function visit(node, parent, grandparent) {
      if (isModulePath(node, parent, grandparent)) {
        for (const [prefix, dir] of aliases) {
          if (!node.text.startsWith(prefix)) continue;
          const target = path.join(dir, node.text.slice(prefix.length));
          const relative = path.relative(path.dirname(file.fileName), target).split(path.sep).join("/");
          return context.factory.createStringLiteral(relative.startsWith("../") ? relative : "./" + relative);
        }
      }
      return ts.visitEachChild(node, child => visit(child, node, parent), context);
    }
    return visit(file);
  };
}

function buildHost() {
  const config = ts.getParsedCommandLineOfConfigFile("tsconfig.build.json", {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) { throw Error(String(error.messageText)); },
  });
  const program = ts.createProgram(config.fileNames, config.options);
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
  if (!diagnostics.length) {
    const result = program.emit(undefined, undefined, undefined, false, {
      before: [relativeImports], afterDeclarations: [relativeImports],
    });
    diagnostics.push(...result.diagnostics);
    if (result.emitSkipped) process.exitCode = 1;
  }
  if (diagnostics.length) {
    console.error(ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => "\n",
    }));
    process.exitCode = 1;
  }
}

if (process.argv.includes("--build")) buildHost();
else checkImports(process.argv.includes("--write"));
