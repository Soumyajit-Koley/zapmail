const ALLOWED_TAGS = new Set([
  'P',
  'BR',
  'STRONG',
  'B',
  'EM',
  'I',
  'U',
  'S',
  'DEL',
  'MARK',
  'H1',
  'H2',
  'H3',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'CODE',
  'PRE',
  'SPAN',
  'DIV',
  'A',
]);

const ALLOWED_TEXT_ALIGN = new Set(['left', 'center', 'right', 'justify']);
const ALLOWED_CLASSES = new Set(['zm-callout', 'zm-signature']);

function sanitizeStyleAttribute(rawStyle: string): string {
  const declarations = rawStyle
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

  const safeDeclarations: string[] = [];

  for (const declaration of declarations) {
    const colonIndex = declaration.indexOf(':');
    if (colonIndex === -1) continue;

    const property = declaration.slice(0, colonIndex).trim().toLowerCase();
    const value = declaration.slice(colonIndex + 1).trim().toLowerCase();

    if (property === 'text-align' && ALLOWED_TEXT_ALIGN.has(value)) {
      safeDeclarations.push(`text-align: ${value}`);
    } else if (
      property === 'margin-left' &&
      /^[0-9]{1,3}(px|rem|em)$/.test(value)
    ) {
      safeDeclarations.push(`margin-left: ${value}`);
    }
  }

  return safeDeclarations.join('; ');
}

function sanitizeNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const element = node as Element;
  const tagName = element.tagName.toUpperCase();

  if (
    tagName === 'SCRIPT' ||
    tagName === 'STYLE' ||
    tagName === 'IFRAME' ||
    tagName === 'OBJECT' ||
    tagName === 'EMBED' ||
    tagName === 'LINK' ||
    tagName === 'META'
  ) {
    return null;
  }

  if (!ALLOWED_TAGS.has(tagName)) {
    const fragment = targetDoc.createDocumentFragment();
    for (const child of Array.from(element.childNodes)) {
      const cleanChild = sanitizeNode(child, targetDoc);
      if (cleanChild) {
        fragment.appendChild(cleanChild);
      }
    }
    return fragment;
  }

  const cleanElement = targetDoc.createElement(tagName.toLowerCase());

  const styleAttr = element.getAttribute('style');
  if (styleAttr) {
    const cleanStyle = sanitizeStyleAttribute(styleAttr);
    if (cleanStyle) {
      cleanElement.setAttribute('style', cleanStyle);
    }
  }

  const classAttr = element.getAttribute('class');
  if (classAttr) {
    const safeClasses = classAttr
      .split(/\s+/)
      .map((cls) => cls.trim())
      .filter((cls) => ALLOWED_CLASSES.has(cls));
    if (safeClasses.length > 0) {
      cleanElement.setAttribute('class', safeClasses.join(' '));
    }
  }

  if (tagName === 'A') {
    const href = element.getAttribute('href')?.trim() ?? '';
    if (
      href.startsWith('https://') ||
      href.startsWith('http://') ||
      href.startsWith('mailto:')
    ) {
      cleanElement.setAttribute('href', href);
      cleanElement.setAttribute('rel', 'noopener noreferrer');
      cleanElement.setAttribute('target', '_blank');
    }
  }

  for (const child of Array.from(element.childNodes)) {
    const cleanChild = sanitizeNode(child, targetDoc);
    if (cleanChild) {
      cleanElement.appendChild(cleanChild);
    }
  }

  return cleanElement;
}

export function sanitizeHtml(dirtyHtml: string): string {
  if (!dirtyHtml.trim()) {
    return '';
  }

  if (typeof DOMParser === 'undefined') {
    return dirtyHtml.replace(/<[^>]*>/g, '');
  }

  const parser = new DOMParser();
  const parsed = parser.parseFromString(dirtyHtml, 'text/html');
  const outputDoc = document.implementation.createHTMLDocument('');

  for (const child of Array.from(parsed.body.childNodes)) {
    const cleanChild = sanitizeNode(child, outputDoc);
    if (cleanChild) {
      outputDoc.body.appendChild(cleanChild);
    }
  }

  return outputDoc.body.innerHTML;
}
