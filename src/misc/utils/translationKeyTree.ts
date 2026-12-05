// tuf-search: #translationKeyTree #verifyTranslations

const BRANCH_MID = '├───';
const BRANCH_END = '└───';
const PIPE = '│   ';
const EMPTY = '    ';

export type TranslationTreeEntry = string | {path: string; value?: unknown};

export interface FormatTranslationKeyTreeOptions {
  includeValues?: boolean;
  separator?: string;
}

const sanitizeTreeValue = (value: unknown): string =>
  String(value).replace(/\s+/g, ' ').trim();

export function getTranslationLeafValue(obj: unknown, dottedPath: string): string {
  let current: unknown = obj;
  for (const part of dottedPath.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return '';
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (current === null || current === undefined || typeof current === 'object') {
    return '';
  }
  return String(current);
}

interface TreeNode {
  children: Map<string, TreeNode>;
  value?: unknown;
}

export function formatTranslationKeyTree(
  entries: TranslationTreeEntry[],
  options: FormatTranslationKeyTreeOptions = {},
): string[] {
  const includeValues = options.includeValues !== false;
  const separator = options.separator || '.';
  const root: TreeNode = {children: new Map()};

  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    const path = typeof entry === 'string' ? entry : entry?.path;
    if (!path) {
      return;
    }
    const value = typeof entry === 'string' ? undefined : entry?.value;
    const parts = String(path).split(separator).filter(Boolean);
    if (parts.length === 0) {
      return;
    }
    let node = root;
    parts.forEach((part, index) => {
      if (!node.children.has(part)) {
        node.children.set(part, {children: new Map()});
      }
      node = node.children.get(part) as TreeNode;
      if (index === parts.length - 1 && value !== null && value !== undefined) {
        node.value = value;
      }
    });
  });

  const lines: string[] = [];
  const walk = (node: TreeNode, prefix: string) => {
    const children = [...node.children.entries()];
    children.forEach(([name, child], index) => {
      const last = index === children.length - 1;
      const branch = last ? BRANCH_END : BRANCH_MID;
      const valueText =
        includeValues && child.value !== null && child.value !== undefined
          ? sanitizeTreeValue(child.value)
          : '';
      const label = valueText ? `${name} : ${valueText}` : name;
      lines.push(`${prefix}${branch}${label}`);
      walk(child, prefix + (last ? EMPTY : PIPE));
    });
  };

  walk(root, '');
  return lines;
}
