<script setup>
import { onMounted, ref } from 'vue';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { cjkFonts } from '@docx-editor.dev/fonts-cjk/browser';
import { DocxEditor, useFonts } from '@docx-editor.dev/vue';
import '@docx-editor.dev/vue/styles.css';

const editorRef = ref(null);
const bytes = ref(null);
const status = ref('loading');
const error = ref('');
const fonts = useFonts(packagedFonts(), cjkFonts({ loading: 'wait' }));

onMounted(async () => {
  try {
    const res = await fetch('./sample.docx');
    if (!res.ok) throw new Error(`sample.docx HTTP ${res.status}`);
    bytes.value = new Uint8Array(await res.arrayBuffer());
    status.value = 'ready';
  } catch (e) {
    error.value = String(e?.stack || e);
    status.value = 'error';
  }
  window.__docxSpike = {
    async save() {
      const buf = await editorRef.value.save();
      if (!buf) return null;
      return Array.from(new Uint8Array(buf));
    },
    async load(array) {
      editorRef.value.load(new Uint8Array(array));
    },
    editor() { return editorRef.value?.getEditor?.() ?? null; },
    snapshot() { return editorRef.value?.snapshot?.() ?? null; },
    status() { return status.value; },
    error() { return error.value; },
  };
});
</script>

<template>
  <main class="spike-shell">
    <header class="spike-bar">
      <strong>ink-leaf DOCX spike</strong>
      <span data-testid="status">{{ status }}</span>
    </header>
    <p v-if="error" class="spike-error">{{ error }}</p>
    <div v-if="bytes" class="editor-host" data-testid="editor-host">
      <DocxEditor ref="editorRef" :document="bytes" :fonts="fonts" mode="edit" :chrome="true" />
    </div>
  </main>
</template>

<style>
html, body, #app { margin: 0; height: 100%; }
body { background: #ecebe7; }
.spike-shell { height: 100%; display: flex; flex-direction: column; }
.spike-bar { height: 36px; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; background: #fff; border-bottom: 1px solid #ddd; font: 13px system-ui; }
.spike-error { color: #b00020; padding: 8px 12px; white-space: pre-wrap; font: 12px monospace; }
.editor-host { flex: 1; min-height: 0; }
</style>
