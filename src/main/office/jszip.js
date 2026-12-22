// JSZip（node_modules の UMD）を ES モジュールとして渡す（convert.html の import map が "jszip" をここへ向ける。
// docx-preview・@jvmr/pptx-to-html が import JSZip from 'jszip' で使う）
import '../../../node_modules/jszip/dist/jszip.min.js';

export default globalThis.JSZip;
