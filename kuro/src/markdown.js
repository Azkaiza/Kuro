// Markdown mínimo para el texto que envían los servidores de lenguaje y para la
// vista previa. Se construyen nodos con textContent: nunca innerHTML.

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|\[([^\]\n]*)\]\(([^)\s]+)\)/g;

export function parseInline(text) {
  const spans = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) spans.push({ type: 'text', text: text.slice(last, match.index) });
    const [all, code, bold, italic, label, href] = match;
    if (code) spans.push({ type: 'code', text: code.slice(1, -1) });
    else if (bold) spans.push({ type: 'bold', text: bold.slice(2, -2) });
    else if (italic) spans.push({ type: 'italic', text: italic.slice(1, -1) });
    else if (/^https?:\/\//i.test(href)) spans.push({ type: 'link', text: label || href, href });
    else spans.push({ type: 'text', text: label || all });
    last = match.index + all.length;
  }
  if (last < text.length) spans.push({ type: 'text', text: text.slice(last) });
  return spans;
}

export function parseMarkdown(source) {
  const blocks = [];
  let code = null;
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'p', spans: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };
  for (const line of String(source).replaceAll('\r', '').split('\n')) {
    if (code) {
      if (/^\s*```/.test(line)) {
        blocks.push({ type: 'code', lang: code.lang, text: code.lines.join('\n') });
        code = null;
      } else code.lines.push(line);
      continue;
    }
    const fence = line.match(/^\s*```\s*([\w+-]*)/);
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    const item = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
    if (fence) {
      flush();
      code = { lang: fence[1], lines: [] };
    } else if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1].length, spans: parseInline(heading[2]) });
    } else if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
    } else if (item) {
      flush();
      blocks.push({ type: 'item', spans: parseInline(item[1]) });
    } else if (!line.trim()) flush();
    else paragraph.push(line.trim());
  }
  if (code) blocks.push({ type: 'code', lang: code.lang, text: code.lines.join('\n') });
  flush();
  return blocks;
}

/** `onLink` decide qué hacer con un enlace: la ventana nunca navega fuera. */
export function renderMarkdown(source, onLink) {
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const inline = (spans) =>
    spans.map((span) => {
      if (span.type === 'text') return document.createTextNode(span.text);
      if (span.type === 'code') return make('code', 'md-code', span.text);
      if (span.type === 'bold') return make('strong', '', span.text);
      if (span.type === 'italic') return make('em', '', span.text);
      const link = make('button', 'md-link', span.text);
      link.type = 'button';
      link.title = span.href;
      link.addEventListener('click', () => onLink?.(span.href));
      return link;
    });
  const root = make('div', 'md');
  for (const block of parseMarkdown(source)) {
    if (block.type === 'code') root.append(make('pre', 'md-pre', block.text));
    else if (block.type === 'rule') root.append(make('hr', 'md-rule'));
    else {
      const tag = block.type === 'heading' ? `h${block.level}` : block.type === 'item' ? 'li' : 'p';
      const node = make(tag, `md-${block.type}`);
      node.append(...inline(block.spans));
      root.append(node);
    }
  }
  return root;
}
