<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { customFonts } from '@docx-editor.dev/core/editor';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { DocxEditor, useFonts } from '@docx-editor.dev/vue';
import zhCN from '@docx-editor.dev/i18n/zh-CN';
import '@docx-editor.dev/vue/styles.css';
import './styles.css';
import scFontUrl from '../assets/NotoSansSC-Regular.otf?url';

const editorRef = ref(null);
const bytes = ref(null);
const filename = ref('未命名.docx');
const status = ref('loading');
const error = ref('');
const dirty = ref(false);
const saving = ref(false);
const toastText = ref('');
const fontNote = ref('');
let toastTimer = null;
let unsubscribeCommand = null;
// 每次编辑递增；保存完成后只有版本未变才能把文档标记为干净。
let editRevision = 0;

// 与 @docx-editor.dev/fonts-cjk 2.46.0 的 CJK_SUBSTITUTED_FAMILIES 同口径；该包只随附
// 日文字形的 Noto Sans CJK JP，这里改用随包的简体字形 Noto Sans SC（OFL-1.1），
// 并补上中文版 Word 可能写进 rFonts 的本地化字体名。
const SC_FALLBACK_FAMILY = 'Noto Sans SC';
const CJK_FALLBACK_FAMILIES = [
  'MS Gothic', 'MS PGothic', 'MS UI Gothic', 'MS Mincho', 'MS PMincho', 'Meiryo', 'Yu Gothic', 'Yu Mincho',
  'SimSun', 'NSimSun', 'SimHei', 'FangSong', 'KaiTi', 'DengXian', 'Microsoft YaHei', 'Microsoft JhengHei',
  'MingLiU', 'PMingLiU', 'Batang', 'Gulim', 'Dotum', 'Malgun Gothic',
  '宋体', '新宋体', '黑体', '仿宋', '楷体', '等线', '微软雅黑', '微软正黑体', '细明体', '新细明体',
];
const fonts = useFonts(
  customFonts({
    sources: [{ url: scFontUrl, family: SC_FALLBACK_FAMILY, weight: 400, style: 'normal' }],
    substitute: Object.fromEntries(CJK_FALLBACK_FAMILIES.map((family) => [family, { family: SC_FALLBACK_FAMILY, match: 'similar' }])),
  }),
  packagedFonts(),
);

function showToast(text) {
  toastText.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastText.value = ''; }, 3200);
}

function setWindowTitle() {
  document.title = `${dirty.value ? '● ' : ''}${filename.value} · Word 编辑 · 墨页`;
}

function markDirty() {
  if (status.value !== 'ready') return;
  editRevision += 1;
  if (!dirty.value) {
    dirty.value = true;
    setWindowTitle();
    window.docxEditor?.setDirty(true, editRevision);
  } else if (saving.value) {
    // 保存进行中仍可继续输入：把新版本号同步给主进程，避免保存完成时误清脏状态。
    window.docxEditor?.setDirty(true, editRevision);
  }
}

function onReady() {
  status.value = 'ready';
  editorRef.value?.focus?.();
}

function onFontError(event) {
  const detail = event?.family || event?.message || '';
  fontNote.value = detail ? `部分字体未加载：${detail}` : '部分字体未加载，已使用替代字体显示。';
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value || []);
}

async function saveDocx(saveAs = false) {
  if (saving.value || !status.value || status.value === 'loading') return;
  if (!window.docxEditor) { showToast('编辑桥不可用：此页面只能在墨页桌面版内打开。'); return; }
  const revisionAtSave = editRevision;
  saving.value = true;
  try {
    const buffer = await editorRef.value?.save?.();
    if (!buffer) throw new Error('没有可保存的内容');
    const data = toBytes(buffer);
    const result = saveAs ? await window.docxEditor.saveAs(data, revisionAtSave) : await window.docxEditor.save(data, revisionAtSave);
    if (result?.error) throw new Error(result.error);
    if (result?.canceled) { showToast('已取消保存'); return; }
    if (result?.saved) {
      if (result.filename) filename.value = result.filename;
      const newerEdits = editRevision !== revisionAtSave || result.dirty === true;
      if (newerEdits) {
        dirty.value = true;
        window.docxEditor.setDirty(true, editRevision);
        setWindowTitle();
        showToast(`已保存 ${filename.value}，但保存期间有新修改尚未保存`);
      } else {
        dirty.value = false;
        window.docxEditor.setDirty(false, editRevision);
        setWindowTitle();
        showToast(`已保存 ${filename.value}`);
      }
    }
  } catch (err) {
    window.docxEditor?.saveFailed?.();
    showToast(err?.message || '保存失败');
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  if (!window.docxEditor) {
    error.value = '此页面只能在墨页桌面版内打开。';
    status.value = 'error';
    return;
  }
  unsubscribeCommand = window.docxEditor.onCommand((action) => {
    if (action === 'save') void saveDocx(false);
    else if (action === 'saveAs') void saveDocx(true);
  });
  try {
    const result = await window.docxEditor.document();
    if (!result || result.error) throw new Error(result?.error || '没有已打开的 Word 文档');
    filename.value = result.filename || '未命名.docx';
    bytes.value = toBytes(result.bytes);
    if (!bytes.value.length) throw new Error('没有已打开的 Word 文档');
    setWindowTitle();
  } catch (err) {
    error.value = err?.message || '无法读取 Word 文档';
    status.value = 'error';
  }
});

onBeforeUnmount(() => {
  clearTimeout(toastTimer);
  if (typeof unsubscribeCommand === 'function') unsubscribeCommand();
});
</script>

<template>
  <main class="docx-shell">
    <header class="docx-bar">
      <div class="docx-brand">
        <span class="docx-title">墨页</span>
        <span class="docx-file" :title="filename">{{ filename }}</span>
        <span v-if="dirty" class="docx-dirty">未保存</span>
      </div>
      <div class="docx-actions">
        <span v-if="fontNote" class="docx-note" :title="fontNote">{{ fontNote }}</span>
        <button type="button" data-testid="save" :disabled="status !== 'ready' || saving" @click="saveDocx(false)">
          {{ saving ? '保存中…' : '保存' }}
        </button>
        <button type="button" data-testid="save-as" :disabled="status !== 'ready' || saving" @click="saveDocx(true)">另存为…</button>
      </div>
    </header>
    <p v-if="error" class="docx-error" role="alert">{{ error }}</p>
    <section v-else class="docx-host" data-testid="editor-host">
      <div v-if="status === 'loading' && !bytes" class="docx-loading">正在加载 Word 文档…</div>
      <DocxEditor
        v-if="bytes"
        ref="editorRef"
        :document="bytes"
        :fonts="fonts"
        :i18n="zhCN"
        :menu="false"
        chrome
        mode="edit"
        locale="zh-CN"
        color-mode="light"
        :title="filename"
        @ready="onReady"
        @change="markDirty"
        @save="saveDocx(false)"
        @font-error="onFontError"
      />
    </section>
    <div v-if="toastText" class="docx-toast" role="status" aria-live="polite">{{ toastText }}</div>
  </main>
</template>
