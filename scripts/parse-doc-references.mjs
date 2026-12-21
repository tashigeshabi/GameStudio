import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { parseFragment } from "parse5";

const indexPath =
  /^(?:(?:src|test|packages|scripts|config|\.github)\/[^\x00-\x1f`*]*\*?|CONTRIBUTING\.md|package\.json|\.env\.example)$/;

function headingText(node) {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  return node.children?.map(headingText).join("") ?? "";
}

// 在srcset中， URL 本身可能包含逗号（包括数据： URLs）。
function* srcsetUrls(value) {
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\t\n\f\r ,]/.test(value[i])) i++;
    const start = i;
    while (i < value.length && !/[\t\n\f\r ]/.test(value[i])) i++;
    const url = value.slice(start, i).replace(/,+$/, "");
    if (url) yield { url, offset: start };
    if (value[i - 1] === ",") continue;
    let parentheses = 0;
    while (i < value.length) {
      const char = value[i++];
      if (char === "(") parentheses++;
      if (char === ")" && parentheses) parentheses--;
      if (char === "," && !parentheses) break;
    }
  }
}

function readHtml(source, htmlNodes, anchors, references) {
  const ignored = [];
  if (!htmlNodes.length) return ignored;
  // 将 HTML 标记保存在同一片段中，因此 < code > 和 < pre> 可以跨过多个 Markdown 节点。将 Markdown 标记在它们之间划开，保留源位偏移。
  const parts = [];
  let end = 0;
  for (const { position } of htmlNodes) {
    parts.push(
      source.slice(end, position.start.offset).replace(/[^\r\n]/g, " "),
    );
    parts.push(source.slice(position.start.offset, position.end.offset));
    end = position.end.offset;
  }
  const fragment = parseFragment(parts.join(""), {
    sourceCodeLocationInfo: true,
  });

  function visit(node) {
    const location = node.sourceCodeLocation;
    if (
      ["pre", "code", "script", "style", "textarea", "template"].includes(
        node.tagName,
      )
    ) {
      if (location)
        ignored.push([
          location.startOffset,
          location.endTag?.endOffset ?? source.length,
        ]);
      return;
    }
    for (const { name, value } of node.attrs ?? []) {
      if (name === "id" || (node.tagName === "a" && name === "name"))
        anchors.add(value);
      if (!["href", "src", "poster", "srcset"].includes(name)) continue;
      const attr = location?.attrs?.[name];
      if (!attr) continue;
      const raw = source.slice(attr.startOffset, attr.endOffset);
      const prefix = /^[^\s=]+\s*=\s*(["']?)/.exec(raw);
      const rawValue =
        prefix && raw.slice(prefix[0].length, prefix[1] ? -1 : undefined);
      const urls =
        name === "srcset" ? srcsetUrls(value) : [{ url: value, offset: 0 }];
      for (const { url, offset } of urls) {
        const ref = { url, line: attr.startLine };
        if (rawValue === value) {
          ref.start = attr.startOffset + prefix[0].length + offset;
          ref.end = ref.start + url.length;
        }
        references.push(ref);
      }
    }
    node.childNodes?.forEach(visit);
  }
  visit(fragment);
  return ignored;
}

export function parseDocument(file, source, rootEntries) {
  const destinations = new WeakMap();
  // 抓取解析器的目的地符，以便在应用重命名时区分 URL 文本与相同的标签，标题，或嵌入的图像 URL。
  function captureDestination(token) {
    const angled = source[token.start.offset] === "<";
    destinations.set(this.stack.at(-1), {
      start: token.start.offset + Number(angled),
      end: token.end.offset - Number(angled),
      line: token.start.line,
    });
  }
  const tree = fromMarkdown(source, {
    extensions: [gfmFootnote()],
    mdastExtensions: [
      gfmFootnoteFromMarkdown(),
      {
        enter: {
          resourceDestination: captureDestination,
          definitionDestination: captureDestination,
        },
      },
    ],
  });
  const html = [];
  const nodes = [];
  function collect(node) {
    if (node.type === "html") html.push(node);
    else if (
      [
        "heading",
        "image",
        "imageReference",
        "definition",
        "link",
        "linkReference",
        "inlineCode",
      ].includes(node.type)
    )
      nodes.push(node);
    node.children?.forEach(collect);
  }
  collect(tree);
  const anchors = new Set();
  const references = [];
  const ignored = readHtml(source, html, anchors, references);
  const slugger = new GithubSlugger();
  const rendered = nodes.filter(
    ({ position }) =>
      !ignored.some(
        ([from, to]) =>
          position.start.offset >= from && position.start.offset < to,
      ),
  );
  const usedDefinitions = new Set(
    rendered
      .filter(
        (node) =>
          node.type === "imageReference" || node.type === "linkReference",
      )
      .map((node) => node.identifier),
  );
  for (const node of rendered) {
    const { start, end } = node.position;
    if (node.type === "heading") {
      anchors.add(slugger.slug(headingText(node).trim()));
    } else if (node.type === "inlineCode") {
      if (file !== "docs/README.md") continue;
      // 已知的源根仍然需要检查是否删除了他们的最后一个文件。
      const root = node.value.split("/", 1)[0];
      if (!indexPath.test(node.value) && !rootEntries.has(root)) continue;
      const ref = { url: node.value, line: start.line, indexPath: true };
      const raw = source.slice(start.offset, end.offset);
      const marker = raw.match(/^`+/)[0];
      if (raw === marker + node.value + marker) {
        ref.start = start.offset + marker.length;
        ref.end = ref.start + node.value.length;
      }
      references.push(ref);
    } else if (
      node.type === "link" ||
      node.type === "image" ||
      (node.type === "definition" && usedDefinitions.delete(node.identifier))
    ) {
      const target = destinations.get(node);
      const ref = { url: node.url, line: target?.line ?? start.line };
      if (target && source.slice(target.start, target.end) === node.url)
        Object.assign(ref, target);
      references.push(ref);
    }
  }
  references.sort(
    (a, b) => a.line - b.line || (a.start ?? Infinity) - (b.start ?? Infinity),
  );
  return { anchors, references };
}
