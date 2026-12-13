function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInline(str: string): string {
  if (!str) return '';
  let s = str;

  // Bold & Italic
  s = s.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*(.*?)\*/g, '<em>$1</em>');
  s = s.replace(/_([^_]+)_/g, '<em>$1</em>');

  // Inline code
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');

  // 1. Markdown links [label](url)
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s)]*)?)\)/g,
    (_match, label: string, url: string) => {
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  );

  // 2. Email addresses
  s = s.replace(/(^|[\s(>])([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi, (_m, prefix: string, email: string) => {
    let cleanEmail = email;
    let trailing = '';
    while (/[.,!?:;)]$/.test(cleanEmail)) {
      trailing = cleanEmail.slice(-1) + trailing;
      cleanEmail = cleanEmail.slice(0, -1);
    }
    return `${prefix}<a href="mailto:${cleanEmail}">${cleanEmail}</a>${trailing}`;
  });

  // 3. Explicit URLs
  s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<>"'()]+)/gi, (_m, prefix: string, url: string) => {
    let cleanUrl = url;
    let trailing = '';
    while (/[.,!?:;)]$/.test(cleanUrl)) {
      trailing = cleanUrl.slice(-1) + trailing;
      cleanUrl = cleanUrl.slice(0, -1);
    }
    return `${prefix}<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>${trailing}`;
  });

  // 4. Bare domains without protocol
  s = s.replace(
    /(^|[\s(>])((?:www\.|[a-zA-Z0-9-]+\.)(?:id|co\.id|my\.id|com|org|net|app|io|biz|dev|me)(?:\/[^\s<>"'()]*)?)/gi,
    (_m, prefix: string, url: string) => {
      let cleanUrl = url;
      let trailing = '';
      while (/[.,!?:;)]$/.test(cleanUrl)) {
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      return `${prefix}<a href="https://${cleanUrl}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>${trailing}`;
    },
  );

  return s;
}

function processListItemText(rawItem: string): string {
  let textToFormat = (rawItem || '').trim();
  const colonIdx = textToFormat.indexOf(':');
  if (colonIdx > 0 && colonIdx < 50 && !textToFormat.startsWith('**') && !textToFormat.startsWith('<strong')) {
    const potentialTitle = textToFormat.substring(0, colonIdx).trim();
    if (!potentialTitle.toLowerCase().includes('http') && !potentialTitle.toLowerCase().includes('//') && !potentialTitle.includes('.')) {
      textToFormat = `**${potentialTitle}:**${textToFormat.substring(colonIdx + 1)}`;
    }
  }
  return formatInline(textToFormat);
}

/**
 * Format markdown, numbered/bulleted lists with badges, and line breaks
 * matching the SeraPOS OLINe widget style.
 */
export function formatOlinMessage(rawText: string): string {
  if (!rawText) return '';

  let text = escapeHtml(rawText);

  // Code blocks (```lang ... ```)
  text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_match, _lang: string, code: string) => {
    return `<pre><code>${code.trim()}</code></pre>`;
  });

  // Headers (#, ##, ###)
  text = text.replace(/^### (.*$)/gim, '<h4>$1</h4>');
  text = text.replace(/^## (.*$)/gim, '<h3>$1</h3>');
  text = text.replace(/^# (.*$)/gim, '<h2>$1</h2>');

  const lines = text.split('\n');
  const htmlLines: string[] = [];
  let listCounter = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed === '') {
      htmlLines.push('<div class="olin-spacer"></div>');
      continue;
    }

    // Ordered List (1. item, 2) item, (1) item)
    const olMatch = trimmed.match(/^(?:(?:\((\d+)\))|(?:(\d+)[.)]))\s+(.*)$/);
    if (olMatch) {
      listCounter++;
      const itemContent = processListItemText(olMatch[3]);
      htmlLines.push(
        `<div class="olin-list-row"><span class="olin-num-badge">${listCounter}</span><div class="olin-list-text">${itemContent}</div></div>`,
      );
      continue;
    }

    // Unordered List (- item, * item, • item)
    const ulMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (ulMatch) {
      listCounter = 0;
      const itemContent = processListItemText(ulMatch[1]);
      htmlLines.push(
        `<div class="olin-list-row"><span class="olin-bullet-badge"></span><div class="olin-list-text">${itemContent}</div></div>`,
      );
      continue;
    }

    // Regular paragraph line (preserve already-rendered block tags)
    listCounter = 0;
    if (trimmed.startsWith('<h2') || trimmed.startsWith('<h3') || trimmed.startsWith('<h4') || trimmed.startsWith('<pre>')) {
      htmlLines.push(trimmed);
    } else {
      htmlLines.push(`<p>${formatInline(line)}</p>`);
    }
  }

  return `<div class="olin-markdown-content">${htmlLines.join('')}</div>`;
}
