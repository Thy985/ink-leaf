/** Dependency-free Markdown block model used by Inkstone. */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;

function setextLevel(line) {
  const match = SETEXT_RE.exec(line);
  return match ? (match[1][0] === '=' ? 1 : 2) : 0;
}
const INDENTED_CODE_RE = /^(?: {4}|\t)/;

function isIndentedCodeStart(lines, index) {
  return INDENTED_CODE_RE.test(lines[index]) && (index === 0 || /^\s*$/.test(lines[index - 1]));
}
const HEADING_RE = /^( {0,3})(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
// Up to 3 spaces is CommonMark's top-level allowance; nested items may use any indentation.
const LIST_RE = /^([ \t]*)(?:(\d+)([.)])|([-+*]))[ \t]+(.*)$/;
const QUOTE_RE = /^( {0,3})(>[ \t]?)(.*)$/;
const HR_RE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const TABLE_SEPARATOR_RE = /^(?:\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*|\s*\|\s*:?-+:?\s*\|\s*)$/;
const HTML_OPEN_RE = /^ {0,3}<([A-Za-z][\w:-]*)(?:\s[^>]*)?>/;
// Cross-block definitions are top-level only: ` {0,3}` indent cap keeps list and
// indented-code continuations out of the definition namespace.
const FOOTNOTE_DEF_RE = /^ {0,3}\[\^([^\]\s]{1,64})\]:[ \t]*(.*)$/;
const LINK_DEF_RE = /^ {0,3}\[([^^\]\s][^\]\s]{0,63})\]:[ \t]*(\S+)(?:[ \t]+"([^"]*)")?$/;
const HTML_BLOCK_TAGS = new Set(['address','article','aside','blockquote','details','dialog','dd','div','dl','dt','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','header','hr','li','main','nav','ol','p','pre','section','summary','table','tbody','td','tfoot','th','thead','tr','ul','script','style','template']);
const HTML_VOID_TAGS = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);

export function escape(text) { return String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;'); }

// Image markdown never becomes a live <img> here. Both render paths emit this inert
// placeholder; only the app's resolution layer may create an <img> after classifying the
// source (data URL, user-confirmed https, or a desktop bridge read inside the document
// directory). Values ship as escaped data attributes, so nothing loads by itself.
export function imagePlaceholder(src, alt = '', title = '') {
  const attrs = ` data-ink-src="${escape(src)}" data-ink-alt="${escape(String(alt ?? ''))}"${title ? ` data-ink-title="${escape(title)}"` : ''}`;
  return `<span class="ink-image" contenteditable="false" data-ink-state="pending"${attrs}><span class="ink-image-inner"><span class="ink-image-icon" aria-hidden="true"></span><span class="ink-image-label">${escape(String(alt ?? '') || '图片')}</span></span></span>`;
}

const normalizeImageRef = (label) => String(label ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// Markdown 图片语法扫描：为文档内「替换 / 删除图片」给出块内源码区间，顺序与渲染出的
// .ink-image 占位一致。只做定位，不改渲染；跳过代码段与转义；引用式图片仅在 hasRef(label)
// 为真时计入（与 markdown-it 解析结果对齐）。匹配到的区间若与占位数不一致，调用方必须放弃。
export function scanImageRanges(raw, hasRef = () => false) {
  const text = String(raw ?? '');
  const length = text.length;
  const out = [];
  const hasReference = (label) => { try { return Boolean(hasRef?.(normalizeImageRef(label))); } catch { return false; } };
  const findBracketClose = (open) => {
    let depth = 0;
    for (let j = open; j < length; j++) {
      const ch = text[j];
      if (ch === '\\') { j++; continue; }
      if (ch === '`') {
        let run = 1;
        while (text[j + run] === '`') run++;
        const marker = '`'.repeat(run);
        const close = text.indexOf(marker, j + run);
        if (close >= 0) { j = close + run - 1; continue; }
        j += run - 1; continue;
      }
      if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) return j; }
    }
    return -1;
  };
  const skipHtml = (at) => {
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      return close >= 0 ? close + 3 : at + 4;
    }
    const tag = /^(?:<\/?[A-Za-z][\w:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>|<!\[CDATA\[[\s\S]*?\]\]>|<![A-Za-z][^>]*>|<\?[\s\S]*?\?>|<[A-Za-z][\w+.-]*:[^\s<>]*>)/.exec(text.slice(at));
    return tag ? at + tag[0].length : -1;
  };
  const findParenClose = (open) => {
    let depth = 1;
    let quote = null;
    let angle = false;
    let leading = true;
    for (let j = open + 1; j < length; j++) {
      const ch = text[j];
      if (ch === '\\') { j++; continue; }
      if (quote) { if (ch === quote) quote = null; continue; }
      if (angle) { if (ch === '>') angle = false; continue; }
      if (leading && !/\s/.test(ch)) { leading = false; if (ch === '<') { angle = true; continue; } }
      if ((ch === '"' || ch === "'") && j > open + 1 && /\s/.test(text[j - 1])) { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) return j; }
    }
    return -1;
  };
  let i = 0;
  while (i < length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run++;
      const marker = '`'.repeat(run);
      const close = text.indexOf(marker, i + run);
      if (close >= 0) { i = close + run; continue; }
      i += run; continue;
    }
    if (ch === '<') {
      const end = skipHtml(i);
      if (end > i) { i = end; continue; }
    }
    if (ch === '!' && text[i + 1] === '[') {
      const altClose = findBracketClose(i + 1);
      if (altClose < 0) { i += 2; continue; }
      const alt = text.slice(i + 2, altClose);
      let end = -1;
      const next = text[altClose + 1];
      if (next === '(') {
        const close = findParenClose(altClose + 1);
        if (close >= 0) end = close + 1;
      } else if (next === '[') {
        let refClose = -1;
        for (let j = altClose + 2; j < length; j++) {
          if (text[j] === '\\') { j++; continue; }
          if (text[j] === '\n' || text[j] === '[') break;
          if (text[j] === ']') { refClose = j; break; }
        }
        if (refClose >= 0) {
          const label = text.slice(altClose + 2, refClose) || alt;
          if (hasReference(label)) end = refClose + 1;
        }
      } else if (hasReference(alt)) {
        end = altClose + 1;
      }
      if (end > i) {
        out.push({ start: i, end, raw: text.slice(i, end), alt });
        i = end; continue;
      }
      i += 2; continue;
    }
    i++;
  }
  return out;
}

function tableLine(line) { return line.includes('|') && line.trim().length > 0; }
function classifyList(first) {
  const m = LIST_RE.exec(first); if (!m) return null;
  const indent = m[1].replaceAll('\t', '    ').length;
  return { type:'list', ordered:Boolean(m[2]), prefix:m[2] || m[4], marker:m[2] ? `${m[2]}${m[3]}` : m[4], indent, depth:Math.floor(indent / 2) };
}
function classifyHtml(first) {
  const m = /^ {0,3}<([A-Za-z][\w:-]*)(?:\s[^>]*)?\/?>/.exec(first); if (!m || !HTML_BLOCK_TAGS.has(m[1].toLowerCase())) return null;
  return { type:'html', tag:m[1].toLowerCase(), safe:false };
}
export function classify(raw) {
  const value=String(raw ?? ''), first=value.split('\n',1)[0];
  if (value==='' || /^\s*$/.test(value)) return {type:'blank'};
  if (value.split('\n').length >= 2 && tableLine(first) && TABLE_SEPARATOR_RE.test(value.split('\n')[1])) {
    return {type:'table',header:first,separator:value.split('\n')[1]};
  }
  const fence=FENCE_RE.exec(first); if (fence) return {type:'code',prefix:fence[1],fence:fence[1][0],fenceLength:fence[1].length,info:fence[2].trim()||undefined};
  if (/^ {0,3}(?:\$\$|\\\[)/.test(first)) return {type:'math',delimiter:first.match(/^ {0,3}(\$\$|\\\[)/)[1]};
  const footnote=FOOTNOTE_DEF_RE.exec(first); if (footnote) return {type:'footnoteDef',label:footnote[1],body:footnote[2]};
  const linkDef=LINK_DEF_RE.exec(first); if (linkDef) return {type:'linkDef',label:linkDef[1],url:linkDef[2],title:linkDef[3]};
  if (HR_RE.test(first)) return {type:'hr'};
  const heading=HEADING_RE.exec(first); if (heading) return {type:'heading',level:heading[2].length,prefix:heading[2]};
  const list=classifyList(first); if (list) return list;
  const quote=QUOTE_RE.exec(first); if (quote) return {type:'quote',prefix:quote[2].trimEnd()};
  const html=classifyHtml(first); if (html) return html;
  return {type:'paragraph'};
}
function isFenceClose(line, open) { const m=/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line); return Boolean(m && m[1][0]===open[0] && m[1].length>=open.length); }
function isMathClose(line, opening) { return opening==='$$' ? /^ {0,3}\$\$\s*$/.test(line) : /^ {0,3}\\\]\s*$/.test(line); }
function hasInlineMathClose(line, opening) { const start=line.search(opening==='$$' ? /\$\$/ : /\\\[/); const close=opening==='$$' ? line.indexOf('$$',start+2) : line.indexOf('\\]',start+2); return start>=0 && close>=0 && /^\s*$/.test(line.slice(close+2)); }
function isDefinitionLine(line) { return FOOTNOTE_DEF_RE.test(line) || LINK_DEF_RE.test(line); }
// Like CommonMark, a definition never interrupts a paragraph — and, in this flat model, never
// escapes a list item either. Every other block is already closed, so a definition after a
// heading, rule, quote, table, fence, HTML or another definition starts its own block.
function bracketMathHasClose(lines, index) {
  for (let n = index; n < lines.length; n++) {
    if (n > index && /^\s*$/.test(lines[n])) return false;
    if (n === index && hasInlineMathClose(lines[n], '\\[')) return true;
    if (n > index && /^ {0,3}\\\]\s*$/.test(lines[n])) return true;
  }
  return false;
}
function isSpecialLine(line, lines, index, inOpenBlock = false) { return Boolean(FENCE_RE.test(line)||/^ {0,3}\$\$/.test(line)||(/^ {0,3}\\\[/.test(line)&&bracketMathHasClose(lines,index))||(!inOpenBlock&&isDefinitionLine(line))||HR_RE.test(line)||HEADING_RE.test(line)||LIST_RE.test(line)||QUOTE_RE.test(line)||classifyHtml(line)||(lines && index+1<lines.length && tableLine(line) && TABLE_SEPARATOR_RE.test(lines[index+1]))); }
function nextId(used,serial) { let id; do id=`block-${serial.value++}`; while(used.has(id)); used.add(id); return id; }

export function parseBlocks(text, previous=[]) {
  const source=String(text??'').replaceAll('\r\n','\n').replaceAll('\r','\n'), lines=source.split('\n'), parsed=[]; let i=0;
  while(i<lines.length) {
    const line=lines[i]; if (/^\s*$/.test(line)) { parsed.push({type:'blank',raw:line}); i++; continue; }
    if (isIndentedCodeStart(lines, i)) {
      const start = i;
      let end = i;
      while (end < lines.length && (/^\s*$/.test(lines[end]) || INDENTED_CODE_RE.test(lines[end]))) end++;
      let rawEnd = end;
      while (rawEnd > start && /^\s*$/.test(lines[rawEnd - 1])) rawEnd--;
      parsed.push({ type: 'code', style: 'indented', raw: lines.slice(start, rawEnd).join('\n') });
      i = rawEnd;
      continue;
    }
    const opening=FENCE_RE.exec(line); if(opening){const start=i++; while(i<lines.length&&!isFenceClose(lines[i],opening[1]))i++; if(i<lines.length)i++; parsed.push({...classify(lines[start]),raw:lines.slice(start,i).join('\n')}); continue;}
    const mathOpen=/^ {0,3}(\$\$|\\\[)/.exec(line); if(mathOpen && (mathOpen[1] === '$$' || bracketMathHasClose(lines, i))){const start=i++, delim=mathOpen[1]; if(!hasInlineMathClose(line,delim)){ while(i<lines.length&&!isMathClose(lines[i],delim))i++; if(i<lines.length)i++; } parsed.push({...classify(lines[start]),raw:lines.slice(start,i).join('\n')}); continue;}
    if(classifyHtml(line)){ const start=i++, htmlInfo=classifyHtml(line), tag=htmlInfo.tag; const close=new RegExp(`</${tag}\\s*>`,'i'); const selfClosing=/\/\s*>\s*$/.test(line)||HTML_VOID_TAGS.has(tag); if(!selfClosing&&!close.test(line)){ while(i<lines.length&&!close.test(lines[i])&&(tag==='script'||tag==='style'||!/^\s*$/.test(lines[i])))i++; if(i<lines.length&&close.test(lines[i]))i++; } parsed.push({...htmlInfo,raw:lines.slice(start,i).join('\n')}); continue; }
    if (tableLine(line) && i+1<lines.length && TABLE_SEPARATOR_RE.test(lines[i+1])) { const start=i; i+=2; while(i<lines.length&&tableLine(lines[i]))i++; const raw=lines.slice(start,i).join('\n'); parsed.push({...classify(raw),raw}); continue; }
    if (isSpecialLine(line,lines,i)) { const list=classifyList(line); if(list){ const start=i++; while(i<lines.length&&!/^\s*$/.test(lines[i])&&!isSpecialLine(lines[i],lines,i,true))i++; parsed.push({...list,raw:lines.slice(start,i).join('\n')}); } else { parsed.push({...classify(line),raw:line}); i++; } continue; }
    const start = i;
    let end = i;
    while (end < lines.length && !/^\s*$/.test(lines[end]) && !isSpecialLine(lines[end], lines, end, true)) {
      if (end > start && setextLevel(lines[end])) break;
      end++;
    }
    if (end < lines.length && end > start && setextLevel(lines[end])) {
      parsed.push({ type: 'heading', level: setextLevel(lines[end]), style: 'setext', raw: lines.slice(start, end + 1).join('\n') });
      i = end + 1;
      continue;
    }
    parsed.push({ type: 'paragraph', raw: lines.slice(start, end).join('\n') });
    i = end;
  }
  const old=Array.isArray(previous)?previous:[], used=new Set(), serial={value:1}, previousIds=new Set(old.map(x=>x?.id).filter(Boolean)), matches=Array(parsed.length);
  parsed.forEach((b,n)=>{const x=old[n];if(x?.id&&x.raw===b.raw&&!used.has(x.id)){matches[n]=x.id;used.add(x.id);}});
  parsed.forEach((b,n)=>{if(matches[n])return;const x=old.find(y=>y?.id&&y.raw===b.raw&&!used.has(y.id));if(x){matches[n]=x.id;used.add(x.id);}});
  const reserved=new Set([...previousIds,...used]);
  return parsed.map((b,n)=>{let id=matches[n], x=old[n];if(!id&&x?.id&&!used.has(x.id)){id=x.id;used.add(id);reserved.add(id);}if(!id)id=nextId(reserved,serial);return {id,...b};});
}
export function serialize(blocks){return (Array.isArray(blocks)?blocks:[]).map(b=>String(b?.raw??'')).join('\n');}

// ---------------------------------------------------------------------------
// GFM 表格结构化视图（WYSIWYG 表格内核）
// ---------------------------------------------------------------------------
// 表格源文仍是唯一事实来源，但编辑定位必须建立在结构化行列上，不能再对整篇扫裸 `|`。
// parseTable 的 start/end 是去掉首尾空白后的格内容在整块 raw 里的源区间；所有行按
// 表头列数规整，和 markdown-it 的渲染列数保持一致。解析失败返回 null，调用方必须回退
// 到只读/源码路径，绝不猜测结构。

function splitTableLine(line, lineOffset = 0) {
  const delimiters = [];
  let backslashes = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') { backslashes++; continue; }
    if (ch === '|' && backslashes % 2 === 0) delimiters.push(i);
    backslashes = 0;
  }
  let start = 0;
  if (delimiters.length && /^\s*$/.test(line.slice(0, delimiters[0]))) start = delimiters.shift() + 1;
  let limit = line.length;
  if (delimiters.length && /^\s*$/.test(line.slice(delimiters[delimiters.length - 1] + 1))) limit = delimiters.pop();
  const cells = [];
  let cursor = start;
  for (const delimiter of [...delimiters, limit]) {
    let first = cursor;
    while (first < delimiter && /\s/.test(line[first])) first++;
    let last = delimiter;
    while (last > first && /\s/.test(line[last - 1])) last--;
    // 空格的视觉插入点取格内居中，而不是紧贴右管道：否则在 `|  |` 里键入会变成 `|Y|`
    // 或 `|  Y|`，把规范表的空格吃坏。补齐出来的超短行格仍由 padRow 放在行尾。
    const emptyAt = first >= last ? cursor + Math.floor((delimiter - cursor) / 2) : first;
    cells.push({
      text: line.slice(first, last),
      start: lineOffset + emptyAt,
      end: lineOffset + (first >= last ? emptyAt : last),
    });
    cursor = delimiter + 1;
  }
  return cells;
}

function tableAlignOf(cell) {
  const value = String(cell ?? '').trim();
  const left = value.startsWith(':');
  const right = value.endsWith(':');
  if (left && right) return 'center';
  if (left) return 'left';
  if (right) return 'right';
  return '';
}

function tableAlignCell(align) {
  if (align === 'center') return ':---:';
  if (align === 'left') return ':---';
  if (align === 'right') return '---:';
  return '---';
}

function splitTableSourceLines(source) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch !== '\n' && ch !== '\r') continue;
    lines.push({ text: source.slice(start, i), offset: start });
    if (ch === '\r' && source[i + 1] === '\n') i += 1;
    start = i + 1;
  }
  if (start < source.length) lines.push({ text: source.slice(start), offset: start });
  return lines;
}

export function parseTable(raw) {
  const source = String(raw ?? '');
  const lines = splitTableSourceLines(source);
  if (lines.length < 2) return null;
  if (!tableLine(lines[0].text) || !TABLE_SEPARATOR_RE.test(lines[1].text)) return null;
  const header = splitTableLine(lines[0].text, lines[0].offset);
  if (!header.length) return null;
  const columns = header.length;
  const alignCells = splitTableLine(lines[1].text, lines[1].offset);
  // markdown-it 要求分隔行列数与表头一致，否则整表不成立；口径不一致时返回 null 交给回退。
  if (alignCells.length !== columns) return null;
  const aligns = alignCells.map((cell) => tableAlignOf(cell.text));
  const padRow = (cells, line, lineOffset) => {
    const out = cells.slice(0, columns);
    while (out.length < columns) out.push({ text: '', start: lineOffset + line.length, end: lineOffset + line.length, missing: true });
    return out;
  };
  const rows = [header];
  for (let i = 2; i < lines.length; i++) {
    // 空白行 / 非表格行终止表格（与 markdown-it 一致），尾随换行不产生幻影数据行。
    if (!tableLine(lines[i].text)) break;
    const line = lines[i];
    rows.push(padRow(splitTableLine(line.text, line.offset), line.text, line.offset));
  }
  return { aligns, rows };
}

export function serializeTable(table) {
  if (!table || !Array.isArray(table.rows) || !table.rows.length) return '';
  const first = table.rows[0];
  if (!Array.isArray(first) || !first.length) return '';
  const columns = first.length;
  const cellText = (cell) => String(typeof cell === 'object' && cell !== null ? cell.text ?? '' : cell ?? '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ');
  const line = (cells) => {
    const out = [];
    for (let i = 0; i < columns; i++) out.push(cellText(Array.isArray(cells) ? cells[i] ?? '' : ''));
    return `| ${out.join(' | ')} |`;
  };
  const aligns = Array.isArray(table.aligns) ? table.aligns : [];
  const separator = `| ${Array.from({ length: columns }, (_, i) => tableAlignCell(aligns[i])).join(' | ')} |`;
  return [line(first), separator, ...table.rows.slice(1).map(line)].join('\n');
}

// 在单元格里键入/粘贴的文本必须先变成合法格内容：换行没有位置可去，只能是空格；
// 未转义的 `|` 会被解析成新增列，必须写成 `\|`。已有转义的 `\|` 保持原样。
export function escapeTableCellText(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ');
  let out = '';
  for (const ch of source) {
    if (ch === '|') {
      let backslashes = 0;
      for (let i = out.length - 1; i >= 0 && out[i] === '\\'; i--) backslashes++;
      if (backslashes % 2 === 0) out += '\\';
    }
    out += ch;
  }
  return out;
}

export function updateTableCell(raw, row, col, text) {
  const table = parseTable(raw);
  if (!table) return null;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= table.rows.length || col < 0 || col >= table.rows[0].length) return null;
  const rows = table.rows.map((cells) => cells.map((cell) => cell.text));
  rows[row][col] = escapeTableCellText(text);
  return serializeTable({ aligns: table.aligns, rows });
}

// 在 afterRow 之后插入一个等列空行；afterRow 为 -1 或 0（表头）都表示插在表头后的
// 第一条数据行位置。返回值带新行索引，调用方据此定位光标；失败返回 null。
// M5 就地编辑用的块内正文切分：保留原围栏/定界符与换行布局，只把正文交给编辑宿主，
// 写回时按 prefix + body + suffix 原样拼回，避免语言串、`$$`/`\[` 定界符被重新格式化。
export function codeParts(raw) {
  const text = String(raw ?? '');
  const open = text.match(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/);
  if (!open) return { prefix: '', body: text, suffix: '', start: 0, end: text.length, fenced: false };
  const prefixLength = open[0].length;
  if (!open[0].endsWith('\n')) return { prefix: text, body: '', suffix: '', start: text.length, end: text.length, fenced: true };
  const fenceChar = open[1][0];
  const rest = text.slice(prefixLength);
  const closeRe = new RegExp(`(?:^|\\n)( {0,3}${fenceChar === '`' ? '`' : '~'}{${open[1].length},}[ \\t]*)$`);
  const close = rest.match(closeRe);
  const body = close ? rest.slice(0, close.index) : rest;
  const suffix = close ? rest.slice(close.index) : '';
  return {
    prefix: text.slice(0, prefixLength),
    body,
    suffix,
    start: prefixLength,
    end: prefixLength + body.length,
    fenced: true,
  };
}

export function mathParts(raw) {
  const text = String(raw ?? '');
  // 与 parseBlocks 的 mathOpen / isMathClose 同口径：开头允许 0–3 个缩进空格，单行闭定界符后
  // 允许空白，多行开/闭定界符行允许尾随空白与（闭行）0–3 个缩进。prefix + body + suffix
  // 必须逐字还原 raw，编辑只改 body，不能把定界符或空白并进 TeX 正文。
  const split = (open, close) => {
    const lead = /^ {0,3}/.exec(text)?.[0] || '';
    const openAt = lead.length;
    if (!text.startsWith(open, openAt) || text.length < openAt + open.length + close.length) return null;
    const endTrim = text.replace(/[ \t]+$/, '').length;
    if (endTrim < openAt + open.length + close.length || !text.startsWith(close, endTrim - close.length)) return null;
    const openEnd = openAt + open.length;
    let prefix = lead + open;
    let start = openEnd;
    const openingLine = /^[ \t]*\n/.exec(text.slice(openEnd));
    if (openingLine) { prefix = text.slice(0, openEnd + openingLine[0].length); start = prefix.length; }
    const closeStart = endTrim - close.length;
    let end = closeStart;
    let suffix = text.slice(closeStart);
    const lineStart = text.lastIndexOf('\n', closeStart - 1) + 1;
    const ownLine = /^[ \t]*$/.test(text.slice(lineStart, closeStart));
    if (ownLine && lineStart >= start) {
      if (lineStart === start) {
        // 空正文：开头换行已归 prefix，闭行缩进必须留在 suffix，不能塞进 body。
        end = start;
        suffix = text.slice(start);
      } else {
        end = lineStart - 1;
        suffix = text.slice(end);
      }
    } else if (end > start && text[end - 1] === '\n') {
      suffix = `\n${suffix}`;
      end -= 1;
    }
    if (end < start) return null;
    return { prefix, body: text.slice(start, end), suffix, start, end };
  };
  const dd = split('$$', '$$');
  if (dd) return dd;
  const bracket = split('\\[', '\\]');
  if (bracket) return bracket;
  return { prefix: '', body: text, suffix: '', start: 0, end: text.length };
}

export function insertTableRow(raw, afterRow) {
  const table = parseTable(raw);
  if (!table) return null;
  if (!Number.isInteger(afterRow) || afterRow < -1 || afterRow >= table.rows.length) return null;
  const rows = table.rows.map((cells) => cells.map((cell) => cell.text));
  const at = afterRow < 0 ? 1 : afterRow + 1;
  rows.splice(at, 0, Array(table.rows[0].length).fill(''));
  return { raw: serializeTable({ aligns: table.aligns, rows }), row: at };
}

// 删除数据行；表头是 GFM 表格的必要结构，不可删除。删光数据行时保留表头 + 分隔行，
// 仍是一张合法表。返回落点行（优先同索引的下一行，已越界则上一行，空表落到表头）。
export function deleteTableRow(raw, row) {
  const table = parseTable(raw);
  if (!table || !Number.isInteger(row) || row <= 0 || row >= table.rows.length) return null;
  const rows = table.rows.map((cells) => cells.map((cell) => cell.text));
  rows.splice(row, 1);
  return { raw: serializeTable({ aligns: table.aligns, rows }), row: Math.min(row, rows.length - 1) };
}

// 在 afterCol 后插入一列；afterCol === -1 表示插到最左列。表头、所有数据行与分隔行同步
// 补齐，新列采用默认对齐（---），空单元格。返回新列索引。
export function insertTableColumn(raw, afterCol, align = '') {
  const table = parseTable(raw);
  if (!table) return null;
  const columns = table.rows[0].length;
  if (!Number.isInteger(afterCol) || afterCol < -1 || afterCol >= columns) return null;
  if (!['', 'left', 'center', 'right'].includes(align)) return null;
  const at = afterCol + 1;
  const rows = table.rows.map((cells) => {
    const out = cells.map((cell) => cell.text);
    out.splice(at, 0, '');
    return out;
  });
  const aligns = [...table.aligns];
  aligns.splice(at, 0, align);
  return { raw: serializeTable({ aligns, rows }), col: at };
}

// 至少保留一列；删列时所有行与对齐定义一起删除。返回落点列（优先右侧补位，越界则左移）。
export function deleteTableColumn(raw, col) {
  const table = parseTable(raw);
  if (!table) return null;
  const columns = table.rows[0].length;
  if (!Number.isInteger(col) || col < 0 || col >= columns || columns <= 1) return null;
  const rows = table.rows.map((cells) => {
    const out = cells.map((cell) => cell.text);
    out.splice(col, 1);
    return out;
  });
  const aligns = [...table.aligns];
  aligns.splice(col, 1);
  return { raw: serializeTable({ aligns, rows }), col: Math.min(col, columns - 2) };
}

export function setTableColumnAlign(raw, col, align) {
  const table = parseTable(raw);
  if (!table) return null;
  if (!Number.isInteger(col) || col < 0 || col >= table.rows[0].length) return null;
  if (!['', 'left', 'center', 'right'].includes(align)) return null;
  const rows = table.rows.map((cells) => cells.map((cell) => cell.text));
  const aligns = [...table.aligns];
  aligns[col] = align;
  return serializeTable({ aligns, rows });
}

// 默认 → 左 → 中 → 右 → 默认。direction 允许反向循环，供工具栏/键盘扩展。
export function cycleTableAlign(raw, col, direction = 1) {
  const table = parseTable(raw);
  if (!table) return null;
  if (!Number.isInteger(col) || col < 0 || col >= table.rows[0].length) return null;
  const order = ['', 'left', 'center', 'right'];
  const current = Math.max(0, order.indexOf(table.aligns[col] ?? ''));
  const step = direction < 0 ? -1 : 1;
  const align = order[(current + step + order.length) % order.length];
  const next = setTableColumnAlign(raw, col, align);
  return next === null ? null : { raw: next, align };
}

const FOOTNOTE_REF_RE = /(?<!\\)\[\^([^\]\s]{1,64})\]/g;
function normalizeLabel(label){return String(label??'').trim().toLowerCase();}
// A reference may consume a footnote number only where a render path can turn it into an anchor,
// so each strip mirrors a swallowing rule of the two renderers: code, math, raw HTML, autolink and
// link destinations. Over-stripping hides a live reference; under-stripping advertises one that
// never appears and leaves a definition pointing at an invisible marker.
function stripInlineDollarMath(text) {
  let result = '', pos = 0;
  while (pos < text.length) {
    if (text[pos] !== '$' || text[pos + 1] === '$' || !text[pos + 1] || /\s/.test(text[pos + 1])) {
      result += text[pos++];
      continue;
    }
    let openingSlashes = 0;
    for (let j = pos - 1; j >= 0 && text[j] === '\\'; j--) openingSlashes++;
    if (openingSlashes % 2) { result += text[pos++]; continue; }
    let end = pos + 1;
    while ((end = text.indexOf('$', end)) >= 0) {
      let closingSlashes = 0;
      for (let j = end - 1; j >= 0 && text[j] === '\\'; j--) closingSlashes++;
      if (closingSlashes % 2 === 0) break;
      end++;
    }
    if (end < 0 || end === pos + 1 || text.slice(pos + 1, end).includes('\n') ||
        /\s/.test(text[end - 1]) || /\d/.test(text[end + 1] || '')) {
      result += text[pos++];
      continue;
    }
    pos = end + 1;
  }
  return result;
}
function scannableText(block){
  if(block.type==='linkDef'||block.type==='code'||block.type==='math'||block.type==='html'||block.type==='blank')return '';
  // A definition's own `[^label]:` marker is not a reference, but its body may hold one.
  const raw=String(block.raw??'');
  const text=block.type==='footnoteDef'?raw.replace(/^ {0,3}\[\^[^\]\s]{1,64}\]:[ \t]*/,''):raw;
  const scannable = text
    .replace(/(`+)[\s\S]*?\1/g,'')
    .replace(/\$\$[\s\S]*?\$\$/g,'')
    .replace(/\\\[[^\s][\s\S]*?\\\]/g,'')
    .replace(/\\\([^\s][\s\S]*?\\\)/g,'')
    .replace(/(?:https?:\/\/|mailto:)[^\s]*/gi,'')
    .replace(/\]\([^)\s]*\)/g,']')
    // M4：成对行内 HTML 是整体原子，内部文字不参与 Markdown 解析；脚注/双链扫描必须同样
    // 忽略其内容，否则会给渲染器根本不会生成锚点的 `[^label]` 编号，留下孤立回链。
    .replace(/<([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>\n]*)?>[\s\S]*?<\/\1\s*>/g,'')
    .replace(/<[!/A-Za-z/][^<>\n]*>/g,'');
  return stripInlineDollarMath(scannable);
}

// ---------------------------------------------------------------------------
// Wikilinks（[[标题]]）
// ---------------------------------------------------------------------------
// 双向链接是墨页「知识组织」的基础语法。解析放在这里而不是 desktop/ai/，
// 是因为它是文档语法的一部分：渲染、反向链接、Agent 工具必须看同一个结果，
// 另写一份解析器迟早会与渲染不一致（AGENTS.md 单一事实来源）。
//
// 只认 [[标题]] 与 [[标题|显示文字]]：
// - 空标题、含换行的、超过 200 字符的不算链接（多半是误写而非真实引用）；
// - 代码块/行内代码/公式/URL 里的 [[...]] 不算（它们只是字符串内容）。
// [[标题]] 与 [[标题|显示文字]] 都认。| 之后是显示文字，不参与目标匹配。
//
// 用**单趟**正则同时匹配两种形式，且两段的字符类都排除 |：
// 早先分两个正则再 replace 抹除的做法有两个后果（复审 F3）——
// ① 别名段没排除 |，长度上限可被「|...」撑破，病态输入会触发平方级回溯；
// ② replace 会改变字符串长度，raw 与原文偏移不再可靠。
const WIKILINK_RE=/\[\[([^\[\]\n|]{1,200})(?:\|([^\[\]\n|]{0,200}))?\]\]/g;

function normalizeWikiTarget(title){
  // 链接目标是标题而不是路径：统一去首尾空白、压掉内部连续空白，
  // 并与文件名比对时忽略扩展名与大小写（见 caller）。
  return String(title||'').trim().replace(/\s+/g,' ');
}

// 从纯文本里取所有 wikilink。传入的 text 应当已经过 scannableText 处理，
// 否则代码块里的 [[...]] 会被误计入。
export function extractWikilinks(text){
  const out=[];
  const source=String(text||'');
  const seen=new Set();
  for(const match of source.matchAll(WIKILINK_RE)){
    const target=normalizeWikiTarget(match[1]);
    if(!target)continue;
    const alias=match[2]?String(match[2]).trim():'';
    // 同一目标只保留一条：反向链接关心「谁指向了它」，重复引用不改变关系。
    // 但同目标的**不同别名**要分开保留，否则用户看不到另一种叫法（复审 F10）。
    const key=`${target.toLowerCase()}\u0000${alias}`;
    if(seen.has(key))continue;
    seen.add(key);
    out.push({target, alias, raw:match[0]});
  }
  return out;
}

// 从文档块里取 wikilink：逐块用 scannableText 去掉代码/公式/URL 后再匹配。
export function documentWikilinks(blocks){
  const list=Array.isArray(blocks)?blocks:[];
  const all=[];
  for(const block of list){
    const text=scannableText(block);
    if(!text||!text.includes('[['))continue;
    for(const link of extractWikilinks(text)){
      all.push({...link, blockId:block.id??null});
    }
  }
  return all;
}

export function buildDocContext(blocks){
  const list=Array.isArray(blocks)?blocks:[], footnotes=new Map(), links=new Map(), order=[], duplicateFootnotes=new Set(), duplicateLinks=new Set();
  for(const block of list){
    if(block.type==='footnoteDef'){
      const key=normalizeLabel(block.label);
      if(footnotes.has(key)){duplicateFootnotes.add(key);continue;}
      footnotes.set(key,{label:block.label,body:block.body,blockId:block.id,number:0,refBlockId:null});
    } else if(block.type==='linkDef'){
      const key=normalizeLabel(block.label);
      if(links.has(key)){duplicateLinks.add(key);continue;}
      links.set(key,{label:block.label,url:block.url,title:block.title,blockId:block.id});
    }
  }
  for(const block of list){
    const text=scannableText(block); if(!text.includes('[^'))continue;
    for(const match of text.matchAll(FOOTNOTE_REF_RE)){
      const entry=footnotes.get(normalizeLabel(match[1]));
      // A definition that points at itself would flash its own block, so it stays literal.
      if(!entry||entry.refBlockId||(block.type==='footnoteDef'&&entry.blockId===block.id))continue;
      entry.refBlockId=block.id; entry.number=order.length+1; order.push(normalizeLabel(match[1]));
    }
  }
  const defNumbers = new Map(), byNumber = new Map();
  for (const entry of footnotes.values()) {
    if (!entry.number) continue;
    defNumbers.set(entry.blockId, entry.number);
    byNumber.set(entry.number, { defBlockId: entry.blockId, refBlockId: entry.refBlockId });
  }
  return {footnotes,links,order,duplicateFootnotes,duplicateLinks,defNumbers,byNumber};
}
// 行内标记的装饰壳（阶段 2）：contenteditable=false 使标记字符不属于可编辑流——
// 光标进不去、复制带不出、退格啃不掉半个。data-at/data-end 记录标记在**本次
// renderInline 入参字符串**里的源区间：偏移映射由渲染期记录，不事后从 DOM 反推
// （反推正是 B1「退格吞标记」的根因）。kind 供交互层区分开/闭标记。
function syntax(marker, kind, at = 0, end = at + marker.length) {
  return `<span class="syntax-mark" data-mark="${kind}" data-at="${at}" data-end="${end}" contenteditable="false" aria-hidden="true">${escape(marker)}</span>`;
}
function isSafeLinkTarget(url){return /^(?:https?:|mailto:)/i.test(url)||/^#[^\s]*$/.test(url);}

function trimUrlTail(url) {
  let value = url;
  while (/[.,;:!?。，；：！？]$/u.test(value)) value = value.slice(0, -1);
  while (value.endsWith(')')) {
    const opens = (value.match(/\(/g) || []).length;
    const closes = (value.match(/\)/g) || []).length;
    if (closes <= opens) break;
    value = value.slice(0, -1);
  }
  return value;
}

function startsUrl(text, pos) {
  const first = text[pos];
  if (first !== 'h' && first !== 'H' && first !== 'm' && first !== 'M') return false;
  if (pos > 0 && /[A-Za-z0-9_@]/.test(text[pos - 1])) return false;
  return /^(?:https?:\/\/|mailto:)/i.test(text.slice(pos));
}

export function renderInline(raw, doc = null, inlineAtom = null){
  const input=String(raw??'');
  const atom=(rawText,kind,at,extra={})=>`<span class="syntax-mark inline-atom" data-mark="${kind}" data-at="${at}" data-end="${at+rawText.length}" data-raw="${escape(rawText)}" contenteditable="false">${inlineAtom(kind,rawText,extra)}</span>`;
  const render=(text,base,allowCode=true,allowLinks=true)=>{let out='',pos=0;
    while(pos<text.length){
      if (allowLinks && startsUrl(text, pos)) {
        const match = text.slice(pos).match(/^(?:https?:\/\/|mailto:)[^\s<>"'`，。；：！？、（）【】「」『』《》〈〉“”‘’]+/i);
        if (match) {
          const href = trimUrlTail(match[0]);
          if (href) {
            out += `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(href)}</a>`;
            pos += href.length;
            continue;
          }
        }
      }
      if (allowLinks && text[pos] === '<') {
        const rest = text.slice(pos);
        const uri = rest.match(/^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/);
        const email = uri ? null : rest.match(/^<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/);
        if (uri && isSafeLinkTarget(uri[1])) {
          const rawLink = uri[0], href = uri[1];
          out += syntax('<', 'autolink-open', base + pos)
            + `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(href)}</a>`
            + syntax('>', 'autolink-close', base + pos + rawLink.length - 1, base + pos + rawLink.length);
          pos += rawLink.length;
          continue;
        }
        if (email) {
          const rawLink = email[0], address = email[1];
          out += syntax('<', 'autolink-open', base + pos)
            + `<a href="mailto:${escape(address)}" target="_blank" rel="noopener noreferrer">${escape(address)}</a>`
            + syntax('>', 'autolink-close', base + pos + rawLink.length - 1, base + pos + rawLink.length);
          pos += rawLink.length;
          continue;
        }
      }
      if (inlineAtom && text[pos] === '$') {
        let openingSlashes = 0;
        for (let j = pos - 1; j >= 0 && text[j] === '\\'; j -= 1) openingSlashes += 1;
        if (openingSlashes % 2 === 0 && text[pos + 1] !== '$' && text[pos + 1] && !/\s/.test(text[pos + 1])) {
          let end = pos + 1;
          while ((end = text.indexOf('$', end)) >= 0) {
            let slashes = 0;
            for (let j = end - 1; j >= 0 && text[j] === '\\'; j--) slashes += 1;
            if (slashes % 2 === 0) break;
            end += 1;
          }
          if (end > pos + 1 && !text.slice(pos + 1, end).includes('\n') && !/\s/.test(text[end - 1]) && !/\d/.test(text[end + 1] || '')) {
            const rawMath = text.slice(pos, end + 1);
            out += atom(rawMath, 'math', base + pos, { source: text.slice(pos + 1, end) });
            pos = end + 1;
            continue;
          }
        }
      }
      if (inlineAtom && text.startsWith('\\(', pos)) {
        let end = pos + 2;
        while ((end = text.indexOf('\\)', end)) >= 0) {
          let slashes = 0;
          for (let j = end - 1; j >= 0 && text[j] === '\\'; j--) slashes += 1;
          if (slashes % 2 === 0) break;
          end += 2;
        }
        if (end > pos + 2 && !text.slice(pos + 2, end).includes('\n')) {
          const rawMath = text.slice(pos, end + 2);
          out += atom(rawMath, 'math', base + pos, { source: text.slice(pos + 2, end) });
          pos = end + 2;
          continue;
        }
      }
      if (inlineAtom && text[pos] === '!' && text[pos + 1] === '[') {
        // 复用 scanImageRanges 的括号/代码段扫描，alt 里的 `](`（例如 `a \`x](y)\` b`）
        // 不会被误当成图片地址起点；引用式与快捷引用式与 markdown-it 保持同一口径。
        const found = scanImageRanges(text.slice(pos), (label) => Boolean(doc?.links?.get(normalizeLabel(label))))[0];
        if (found && found.start === 0) {
          const rawImage = found.raw;
          const after = rawImage.slice(3 + found.alt.length);
          if (after.startsWith('(') && after.endsWith(')')) {
            const inner = after.slice(1, -1).trim();
            const dest = inner.match(/^(\S*)(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?$/);
            if (dest) {
              out += atom(rawImage, 'image', base + pos, { src: dest[1].replace(/^<|>$/g, ''), alt: found.alt, title: dest[2] ?? dest[3] ?? dest[4] ?? '' });
              pos += rawImage.length;
              continue;
            }
          } else {
            const label = after.startsWith('[') ? after.slice(1, -1) : found.alt;
            const entry = doc?.links?.get(normalizeLabel(label));
            if (entry) {
              out += atom(rawImage, 'image', base + pos, { src: entry.url, alt: found.alt, title: entry.title || '' });
              pos += rawImage.length;
              continue;
            }
          }
        }
      }
      if (inlineAtom && text.startsWith('<!--', pos)) {
        const comment = text.slice(pos).match(/^<!--[\s\S]*?-->/);
        if (comment) {
          out += syntax(comment[0], 'html-comment', base + pos);
          pos += comment[0].length;
          continue;
        }
      }
      if (inlineAtom && text[pos] === '<') {
        const pairedTag = text.slice(pos).match(/^<([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>\n]*)?>[\s\S]*?<\/\1\s*>/);
        const voidTag = !pairedTag && text.slice(pos).match(/^<(?:[a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>\n]*)?\/?>/);
        const closeTag = !pairedTag && !voidTag && text.slice(pos).match(/^<\/[a-zA-Z][a-zA-Z0-9-]*\s*>/);
        const rawTag = pairedTag?.[0] || voidTag?.[0] || closeTag?.[0];
        if (rawTag && !rawTag.includes('\n')) {
          out += atom(rawTag, 'html', base + pos);
          pos += rawTag.length;
          continue;
        }
      }
      if (inlineAtom && text[pos] === '&') {
        const entity = text.slice(pos).match(/^&(?:#\d+|#x[\da-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/);
        if (entity) {
          out += atom(entity[0], 'entity', base + pos);
          pos += entity[0].length;
          continue;
        }
      }
      if(inlineAtom && text[pos]==='\\' && pos+1<text.length && /[\\`*_[\]~<>()[\]{}#+.!|$_-]/.test(text[pos+1])) { const rawEscape=text.slice(pos,pos+2); out+=atom(rawEscape,'escape',base+pos,{visible:text[pos+1]}); pos+=2; continue; }
      if(text[pos]==='\\' && pos+1<text.length && /[\\`*_[\]~<>()[\]{}#+.!|$_-]/.test(text[pos+1])) { out+=syntax('\\','escape',base+pos)+escape(text[pos+1]); pos+=2; continue; }
      if (doc && text[pos] === '[' && text[pos + 1] === '^') {
        const ref = text.slice(pos).match(/^\[\^([^\]\s]{1,64})\]/);
        const entry = ref ? doc.footnotes.get(normalizeLabel(ref[1])) : null;
        if (entry && entry.number) {
          // The number is not in the Markdown source, so it ships as CSS-generated content: an
          // empty anchor keeps DOM text byte-equal to raw, which the caret mapping depends on.
          out += syntax(ref[0],'fn-ref',base+pos) + `<sup class="fn-ref"><a href="#ink-fn-${entry.number}" data-fn="${entry.number}" aria-label="脚注 ${entry.number}"></a></sup>`;
          pos += ref[0].length;
          continue;
        }
      }
      if (doc && text[pos] === '[') {
        const ref = text.slice(pos).match(/^\[([^\]\n]+)\]\[([^\]\s]{1,64})\]/);
        const entry = ref ? doc.links.get(normalizeLabel(ref[2])) : null;
        if (entry) {
          const labelHtml = render(ref[1], base + pos + 1, allowCode, false);
          const title = entry.title ? ` title="${escape(entry.title)}"` : '';
          out += syntax('[','link-ref-open',base+pos) + (isSafeLinkTarget(entry.url) ? `<a href="${escape(entry.url)}"${title} target="_blank" rel="noopener noreferrer">${labelHtml}</a>` : labelHtml) + syntax(`][${ref[2]}]`,'link-ref-close',base+pos+1+ref[1].length);
          pos += ref[0].length;
          continue;
        }
      }
      if(allowCode&&text[pos]==='`'){let n=1;while(text[pos+n]==='`')n++;const marker='`'.repeat(n), end=text.indexOf(marker,pos+n);if(end!==-1){let content=text.slice(pos+n,end), padded=content.startsWith(' ')&&content.endsWith(' ')&&content.trim();if(padded)content=content.slice(1,-1);out+=syntax(marker,'code',base+pos)+(padded?' ':'')+`<code>${escape(content)}</code>`+(padded?' ':'')+syntax(marker,'code',base+end);pos=end+n;continue;}}
      const link=text.slice(pos).match(/^\[([^\]\n]+)\]\(([^)\s]+)\)/);if(link){const[,label,url]=link, labelHtml=render(label,base+pos+1,allowCode,false), suffix=`](${url})`;out+=syntax('[','link-open',base+pos)+(isSafeLinkTarget(url)?`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`:labelHtml)+syntax(suffix,'link-close',base+pos+1+label.length);pos+=link[0].length;continue;}
      const strong=text.slice(pos).match(/^(\*\*|__)(?=\S)([\s\S]+?)\1/);if(strong){const closeAt=base+pos+strong[1].length+strong[2].length;out+=syntax(strong[1],'strong',base+pos)+`<strong>${render(strong[2],base+pos+strong[1].length,false,allowLinks)}</strong>`+syntax(strong[1],'strong',closeAt);pos+=strong[0].length;continue;}
      const emphasis=text.slice(pos).match(/^(\*|_)(?=\S)([\s\S]+?)\1/);if(emphasis){const closeAt=base+pos+emphasis[1].length+emphasis[2].length;out+=syntax(emphasis[1],'emphasis',base+pos)+`<em>${render(emphasis[2],base+pos+emphasis[1].length,false,allowLinks)}</em>`+syntax(emphasis[1],'emphasis',closeAt);pos+=emphasis[0].length;continue;}
      const strike=text.slice(pos).match(/^~~(?=\S)([\s\S]+?)~~/);if(strike){const closeAt=base+pos+2+strike[1].length;out+=syntax('~~','strike',base+pos)+`<del>${render(strike[1],base+pos+2,false,allowLinks)}</del>`+syntax('~~','strike',closeAt);pos+=strike[0].length;continue;}
      let end=pos+1;while(end<text.length&&! '`*_~[\\'.includes(text[end])&&!(inlineAtom&&'$!<&'.includes(text[end]))&&!(allowLinks&&startsUrl(text,end)))end++;out+=escape(text.slice(pos,end));pos=end;
    } return out;}; return render(input,0);
}
