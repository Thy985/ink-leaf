'use strict';
const {_electron: electron} = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { Document: DocxDocument, Packer: DocxPacker, Paragraph: DocxParagraph, TextRun: DocxTextRun } = require('docx');
const ROOT=path.resolve(__dirname,'..');
const OUT=path.join(ROOT,'test-results');
const cases=[];
const ok=(s)=>{cases.push(s);console.log('PASS',s);};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFile(p,ms=10000){const t0=Date.now();while(Date.now()-t0<ms){try{const s=await fs.stat(p);if(s.size>0)return s;}catch{}await delay(150);}throw new Error('file not written: '+p);}
function crc32(buf){let t=crc32.t;if(!t){t=crc32.t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c;}}let c=-1;for(let i=0;i<buf.length;i++)c=t[(c^buf[i])&0xff]^(c>>>8);return(c^-1)>>>0;}
function pngChunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type,'latin1'),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(body));return Buffer.concat([len,body,crc]);}
// A random-noise PNG that DEFLATE cannot shrink, so embedded-image size assertions stay meaningful.
function noisePng(width,height){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;const raw=[];const row=Buffer.alloc(1+width*3);for(let y=0;y<height;y++){for(let x=0;x<width*3;x++)row[1+x]=(Math.random()*256)|0;raw.push(Buffer.from(row));}return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),pngChunk('IHDR',ihdr),pngChunk('IDAT',zlib.deflateSync(Buffer.concat(raw))),pngChunk('IEND',Buffer.alloc(0))]);}
(async()=>{
 await fs.mkdir(OUT,{recursive:true});
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'inkstone-e2e-'));
 const user=path.join(temp,'userdata');
 const fixtures=path.join(temp,'files');await fs.mkdir(fixtures);
// Stub GitHub Releases endpoint + 安装包下载，让更新链路完全跑在本机。
const setupBytes=Buffer.from(`MZ${'inkstone-e2e-setup'.repeat(128)}`);
const setupDigest='sha256:'+crypto.createHash('sha256').update(setupBytes).digest('hex');
const setupName='Inkstone-99.0.0-Windows-x64-Setup.exe';
const releaseServer=http.createServer((req,res)=>{
 if(req.url==='/download/setup.exe'){res.writeHead(200,{'content-type':'application/octet-stream','content-length':String(setupBytes.length)});res.end(setupBytes);return;}
 const releases={'/v99':{tag_name:'v99.0.0',html_url:'https://example.com/ink-leaf/releases/tag/v99.0.0',assets:[{name:setupName,browser_download_url:`${releaseBase}/download/setup.exe`,size:setupBytes.length,digest:setupDigest}]},'/same':{tag_name:`v${require('../package.json').version}`,html_url:'https://example.com/ink-leaf/releases/tag/v0.9.0'},'/missing':{tag_name:'v99.0.0',html_url:'https://example.com/ink-leaf/releases/tag/v99.0.0',assets:[]}};
 res.writeHead(req.url==='/error'?500:200,{'content-type':'application/json'});
 res.end(JSON.stringify(releases[req.url]||{}));
});
 const releaseBase=await new Promise(r=>releaseServer.listen(0,'127.0.0.1',()=>r(`http://127.0.0.1:${releaseServer.address().port}`)));
 let app,page; const errors=[];
 async function clickImageAction(selector,n=0){const button=page.locator(selector).nth(n);await button.waitFor({state:'visible'});await button.evaluate((el)=>el.click());}
 async function launch(){
 // 独立 Chromium 目录：单实例锁按它计算，本机装了墨页时测试进程才不会被直接顶掉。
 app=await electron.launch({args:['--no-sandbox',ROOT,`--user-data-dir=${path.join(temp,'chromium')}`],env:{...process.env,INKSTONE_USER_DATA:user},timeout:30000});
  page=await app.firstWindow(); page.on('pageerror',e=>errors.push(String(e)));
  await page.waitForFunction(()=>Boolean(window.desktop && window.inkstone));
  await page.waitForTimeout(350);
  await app.evaluate(({dialog,shell})=>{
   globalThis.__testDialogs={open:[],save:[],message:[],messageLog:[],external:[]};
   dialog.showOpenDialog=async()=>globalThis.__testDialogs.open.shift()||{canceled:true,filePaths:[]};
   dialog.showSaveDialog=async()=>globalThis.__testDialogs.save.shift()||{canceled:true};
   dialog.showMessageBox=async(...args)=>{globalThis.__testDialogs.messageLog.push(args);return{response:globalThis.__testDialogs.message.shift()??2};};
   shell.openExternal=async(url)=>{globalThis.__testDialogs.external.push(url);};
  });
 }
 async function queue(kind,result){await app.evaluate((_,{kind,result})=>globalThis.__testDialogs[kind].push(result),{kind,result});}
 async function cmd(action){await app.evaluate(({BrowserWindow},action)=>BrowserWindow.getAllWindows()[0].webContents.send('desktop:command',action),action);await delay(150);}
 async function md(){return page.evaluate(()=>window.inkstone.getMarkdown());}
 async function edit(value){if(await page.locator('#source').isHidden())await page.locator('#source-toggle').click();await page.locator('#source').fill(value);await delay(50);}
 async function open(p,discard=true){await queue('open',{canceled:false,filePaths:[p]});if(discard && await page.locator('#dirty').textContent())await queue('message',1);await cmd('open');}
 async function saveAs(p){await queue('save',{canceled:false,filePath:p});await cmd('saveAs');}
 async function assertMD(s){await page.waitForFunction(s=>window.inkstone.getMarkdown()===s,s);assert.equal(await md(),s);}
 async function setAIMode(tab){if(!(await page.locator('#ai-mode-menu').isVisible()))await page.locator('#ai-mode-btn').click();await page.locator(`#ai-mode-menu .ai-tab[data-tab="${tab}"]`).click();await delay(100);}
 async function pasteImages(specs){await page.evaluate((specs)=>{const dt=new DataTransfer();for(const s of specs){let arr;if(s.b64){const bin=atob(s.b64);arr=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);}else arr=new Uint8Array(s.zeros);dt.items.add(new File([arr],'shot.png',{type:'image/png'}));}const ev=new ClipboardEvent('paste',{bubbles:true,cancelable:true});Object.defineProperty(ev,'clipboardData',{value:dt});document.getElementById('editor').dispatchEvent(ev);},specs);}
 try{
  await launch();
  assert((await md()).includes(`Windows v${require('../package.json').version}`));
  assert.equal(await page.evaluate(()=>typeof require),'undefined');
  assert.equal(await page.evaluate(()=>typeof process),'undefined');
  const prefs=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
  assert.equal(prefs.sandbox,true);assert.equal(prefs.contextIsolation,true);assert.equal(prefs.nodeIntegration,false);
  ok('离线启动与隔离沙箱，渲染层无 Node 权限');
  assert.equal(await page.locator('.block-preview table').count(),1);assert.equal(await page.locator('.katex').count(),2);
  ok('v0.5 表格与本地公式资源完整加载');
  await app.evaluate(({Menu})=>{
   const entries=Menu.getApplicationMenu().items.flatMap(i=>i.submenu?.items||[]);
   for(const accelerator of ['CommandOrControl+N','CommandOrControl+O','CommandOrControl+S','CommandOrControl+Shift+S','CommandOrControl+K'])if(!entries.some(i=>i.accelerator===accelerator))throw Error('Missing accelerator '+accelerator);
  });ok('Windows 原生菜单与文件/格式快捷键注册');
  // 2026-12-22 样式系统：原生「视图 → 液态玻璃」开关与液态玻璃挂载/拆除生命周期。
  const clickGlassMenu=()=>app.evaluate(({Menu})=>{
   const view=Menu.getApplicationMenu().items.find(i=>i.label==='视图');
   const glass=view?.submenu?.items.find(i=>i.label==='液态玻璃');
   if(!glass)throw Error('视图菜单缺少「液态玻璃」');
   glass.click();
  });
  const glassState=()=>page.evaluate(()=>{
   const filters=[...document.querySelectorAll('.lg-defs filter')].map(f=>'url(#'+f.id+')');
   const refs=[...document.querySelectorAll('*')].map(el=>el.style.getPropertyValue('--lg-filter')).filter(Boolean);
   return {
    skin:document.documentElement.dataset.skin||'',
    ambient:document.querySelectorAll('.lg-ambient').length,
    defs:document.querySelectorAll('.lg-defs').length,
    filters:filters.length,
    refs:refs.length,
    danglingRefs:refs.filter(ref=>!filters.includes(ref)).length,
    stored:(()=>{try{return localStorage.getItem('inkstone.style');}catch{return null;}})(),
   };
  });
  // 全新用户数据目录：桌面端默认启用液态玻璃，环境光与 defs 各一份，多数布局面拿到 --lg-filter。
  let glass=await glassState();
  assert.equal(glass.skin,'liquid-glass');
  assert.equal(glass.ambient,1,'环境光层应恰好一份');
  assert.equal(glass.defs,1,'defs 容器应恰好一份');
  assert.ok(glass.filters>=8,'应已为布局面挂上位移滤镜: '+JSON.stringify(glass));
  assert.equal(glass.danglingRefs,0,'--lg-filter 必须引用现存 filter');
  assert.equal(glass.stored,'liquid-glass','默认样式已落盘到 inkstone.style');
  // 隐藏存在的「⋯」菜单在展开（有尺寸）后由 ResizeObserver 补挂滤镜。
  await page.locator('#more-toggle').click();await delay(400);
  const menuFilter=await page.evaluate(()=>document.getElementById('more-menu').style.getPropertyValue('--lg-filter'));
  assert.ok(/^url\(#lg-refract-\d+\)$/.test(menuFilter),'展开菜单应补挂 --lg-filter: '+menuFilter);
  await page.keyboard.press('Escape');await delay(100);
  // 原生菜单关闭：拆干净，不留环境光、defs、滤镜引用与 data-skin，并回退到上一个非玻璃样式。
  await clickGlassMenu();await delay(350);
  glass=await glassState();
  assert.equal(glass.skin,'');assert.equal(glass.ambient,0);assert.equal(glass.defs,0);assert.equal(glass.filters,0);assert.equal(glass.refs,0);
  assert.equal(glass.stored,'default');
  await clickGlassMenu();await delay(350);
  glass=await glassState();
  assert.equal(glass.skin,'liquid-glass');assert.equal(glass.ambient,1);assert.equal(glass.defs,1);assert.equal(glass.danglingRefs,0);
  // 菜单切到磨砂玻璃再切回液态玻璃：先拆玻璃再写皮肤，重新挂载不带旧残留。
  await page.locator('#more-toggle').click();await delay(100);
  await page.locator('#style-toggle').click();await delay(80);
  await page.locator('#style-list [data-style="frost"]').click();await delay(300);
  glass=await glassState();
  assert.equal(glass.skin,'frost');assert.equal(glass.ambient,0);assert.equal(glass.defs,0);assert.equal(glass.refs,0);assert.equal(glass.stored,'frost');
  await page.locator('#more-toggle').click();await delay(100);
  await page.locator('#style-toggle').click();await delay(80);
  await page.locator('#style-list [data-style="liquid-glass"]').click();await delay(350);
  glass=await glassState();
  assert.equal(glass.skin,'liquid-glass');assert.equal(glass.ambient,1);assert.equal(glass.defs,1);assert.equal(glass.danglingRefs,0);
  // 快速连切 6 次（开→关→…→开）：observer/RO/定时器不能留下重复节点或悬挂滤镜。
  // Windows 慢机一次 mount 生成滤镜位图可能超过固定 400ms，IPC 队列里会剩最后一两次切换；
  // 观察 data-skin 的真实变更，等到第 3 次 frost 后又回到 liquid-glass 再断言，避免截到中间态。
  await page.evaluate(()=>{
    window.__glassSkinChanges=[];
    window.__glassObserver?.disconnect();
    const el=document.documentElement;
    window.__glassObserver=new MutationObserver(()=>window.__glassSkinChanges.push(el.dataset.skin||''));
    window.__glassObserver.observe(el,{attributes:true,attributeFilter:['data-skin']});
  });
  for(let i=0;i<6;i++){await clickGlassMenu();await delay(25);}
  for(let i=0;i<200;i++){
    const rapid=await page.evaluate(()=>({changes:window.__glassSkinChanges||[],skin:document.documentElement.dataset.skin||''}));
    if(rapid.changes.filter(s=>s==='frost').length>=3 && rapid.skin==='liquid-glass') break;
    await delay(50);
  }
  await page.evaluate(()=>window.__glassObserver?.disconnect());
  glass=await glassState();
  assert.equal(glass.skin,'liquid-glass');assert.equal(glass.ambient,1);assert.equal(glass.defs,1);assert.equal(glass.danglingRefs,0);
  assert.equal(glass.stored,'liquid-glass');
  await clickGlassMenu();await delay(350);
  glass=await glassState();
  assert.equal(glass.skin,'frost');assert.equal(glass.ambient,0);assert.equal(glass.defs,0);assert.equal(glass.refs,0);
  assert.equal(glass.stored,'frost');
  await clickGlassMenu();await delay(350);
  glass=await glassState();
  assert.equal(glass.skin,'liquid-glass');
  ok('液态玻璃生命周期：原生菜单/样式菜单切换、运行时浮层补挂、快速连切无残留');
  // v0.10: 帮助菜单检查更新 → 应用内对话框就地下载安装包，不再跳浏览器。
  const clickUpdates=()=>app.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('check-updates').click());
  const updateDialog=()=>page.evaluate(()=>({open:document.getElementById('update-dialog').open,title:document.getElementById('update-title').textContent,message:document.getElementById('update-message').textContent,value:document.getElementById('update-confirm').value,text:document.getElementById('update-confirm').textContent,progressHidden:document.getElementById('update-progress').hidden,revealHidden:document.getElementById('update-reveal').hidden}));
  const closeUpdate=()=>page.locator('#update-dialog').evaluate(d=>d.close());
  // 检查更新是异步的：固定等 400ms 在冷启动的 Windows CI 上不够（标题还停在「检查更新」就断言，
  // PR #63 的首个 CI 运行就这样红过一次）。等到对话框打开且标题离开「检查中」态，上限 10s。
  const updateSettled=async()=>{for(let i=0;i<200;i++){const d=await updateDialog();if(d.open&&d.title!=='检查更新')return d;await delay(50);}return updateDialog();};
  await app.evaluate((_,base)=>{process.env.INKSTONE_UPDATE_API=base+'/v99';},releaseBase);
  await clickUpdates();await updateSettled();
  const newer=await updateDialog();
  assert.equal(newer.open,true);assert.equal(newer.title,'发现新版本');assert(newer.message.includes('99.0.0'),newer.message);
  // 下载 / 校验链路只在 win32 成立：desktop/update.cjs 的 selectAsset() 只认 Windows 安装包
  // （Release 资产必须以 -Setup.exe 结尾），非 win32 一律返回 null，确认按钮停在 ok。
  // 这里按平台分支而不是放宽断言：win32 的覆盖一个字都不能少，非 win32 如实记 SKIP。
  if(process.platform==='win32'){
   assert.equal(newer.value,'download');assert.equal(newer.text,'下载并安装');assert.equal(newer.revealHidden,true);
   await page.locator('#update-confirm').click();
   // 点击「下载并安装」后对话框必须保持打开：method="dialog" 的提交按钮会顺带关闭对话框，
   // 一旦关闭，下载进度与「立即安装」就再也看不到（用户表现为“点了没反应”）。
   assert.equal((await updateDialog()).open,true);
   await page.waitForFunction(()=>document.getElementById('update-confirm').value==='install');
   const downloaded=await updateDialog();
   assert.equal(downloaded.open,true);assert.equal(downloaded.progressHidden,true);assert.equal(downloaded.text,'立即安装');assert.equal(downloaded.revealHidden,false);
   const setupPath=path.join(os.tmpdir(),'inkstone-update',setupName);
   assert.equal((await waitFile(setupPath,10000)).size,setupBytes.length);
   assert.equal(crypto.createHash('sha256').update(await fs.readFile(setupPath)).digest('hex'),setupDigest.slice(7));
   assert.deepEqual(await app.evaluate(()=>globalThis.__testDialogs.external),[]);
   await closeUpdate();
  }else{
   // 非 win32：只能验证「没有适用资产时如实告知并停在 ok」，不假装下载过。
   assert.equal(newer.value,'ok');assert(newer.message.includes('没有适用于当前平台'),newer.message);
   console.log('SKIP 应用内更新下载与 sha256 校验（非 win32：selectAsset() 不认非 Windows 资产）');
   await closeUpdate();
  }
  await app.evaluate((_,base)=>{process.env.INKSTONE_UPDATE_API=base+'/same';},releaseBase);
  await clickUpdates();await updateSettled();
  assert((await updateDialog()).message.includes('已是最新版本'));
  await closeUpdate();
  await app.evaluate((_,base)=>{process.env.INKSTONE_UPDATE_API=base+'/missing';},releaseBase);
  await clickUpdates();await updateSettled();
  const missing=await updateDialog();assert.equal(missing.title,'发现新版本');assert(missing.message.includes('没有适用于当前平台'),missing.message);assert.equal(missing.value,'ok');
  await closeUpdate();
  await app.evaluate((_,base)=>{process.env.INKSTONE_UPDATE_API=base+'/error';},releaseBase);
  await clickUpdates();await updateSettled();
  assert.equal((await updateDialog()).title,'检查更新失败');
  await closeUpdate();
  await fs.rm(path.join(os.tmpdir(),'inkstone-update'),{recursive:true,force:true});
  ok(process.platform==='win32'?'帮助菜单检查更新：就地下载安装包，不跳转浏览器':'帮助菜单检查更新：对话框与平台判定正确（下载链路 SKIP，非 win32）');
  const first=path.join(fixtures,'原稿.md');await fs.writeFile(first,'\ufeff# 本地文档\r\n正文\r\n');
  await open(first);await assertMD('# 本地文档\n正文\n');ok('原生打开对话框与中文文件名读取');
  await edit('# 修改后\n本地内容\n');await page.keyboard.press('Control+s');await delay(250);
  assert.equal(await fs.readFile(first,'utf8'),'\ufeff# 修改后\r\n本地内容\r\n');assert.equal(await page.locator('#dirty').textContent(),'');ok('Ctrl+S 同路径覆盖，保留 BOM / CRLF');
  const copy=path.join(fixtures,'另存为.md');await saveAs(copy);assert.equal(await fs.readFile(copy,'utf8'),'\ufeff# 修改后\r\n本地内容\r\n');ok('另存为创建新文件并切换保存目标');
  await edit('# 保留编辑');await cmd('saveAs');assert.equal(await md(),'# 保留编辑');assert.equal(await page.locator('#dirty').textContent(),'•');ok('取消另存为不清除未保存状态');
  await fs.writeFile(copy,'外部修改');await queue('message',2);await cmd('save');assert.equal(await fs.readFile(copy,'utf8'),'外部修改');ok('外部修改冲突选择取消，不覆盖磁盘内容');
  await queue('message',0);await cmd('save');assert((await fs.readFile(copy,'utf8')).includes('# 保留编辑'));ok('冲突明确选择覆盖后才写入');
  await edit('不能丢失的文字');await queue('message',2);await cmd('new');await assertMD('不能丢失的文字');ok('新建的未保存提醒可取消');
  const invalid=path.join(fixtures,'invalid.md');await fs.writeFile(invalid,Buffer.from([0xff,0xfe,0x31]));await open(invalid,false);await assertMD('不能丢失的文字');const invalidToast=await page.locator('#toast').textContent();assert(invalidToast.includes('UTF-8'),invalidToast);assert(!invalidToast.includes('Error invoking remote method'),invalidToast);assert(!invalidToast.includes('Error:'),invalidToast);ok('非法 UTF-8 打开失败保留当前内容且 toast 不泄露 Electron 英文前缀');
  await queue('message',1);await cmd('new');await assertMD('');ok('明确不保存后才新建空白文档');
  const clean=path.join(fixtures,'新建保存.md');await edit('# 新文件');await queue('save',{canceled:false,filePath:clean});await cmd('save');assert.equal(await fs.readFile(clean,'utf8'),'# 新文件');ok('未命名文档第一次保存弹系统保存框');
  const complex='# 墨页 · 只管落笔\n\n| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| **粗体** | a\\|b | $x^2$ |\n\n---\n\n- 父项\n  - [x] 子项\n\n$$\nE=mc^2\n$$\n\n<details>\n<summary>展开</summary>\n<p><mark>高亮</mark></p>\n</details>\n\n```js\nconst desktop = true;\n```\n\n段落里的出处[^1] 与 [文档][docs]\n\n[^1]: 来源一\n[docs]: https://example.com/docs\n';
  await edit(complex);await page.locator('#source-toggle').click();await page.locator('#status').click();
  assert.equal(await page.locator('.block-preview table').count(),1);assert.equal(await page.locator('.block-preview hr').count(),1);assert.equal(await page.locator('.katex').count(),2);assert.equal(await md(),complex);
  assert((await page.locator('.block-preview pre code .hljs-keyword').count()) >= 1);
  assert.equal(await page.locator('#editor sup.fn-ref a[href="#ink-fn-1"]').count(),1);
  assert.equal(await page.locator('#editor .footnote-def').count(),1);
  assert.equal(await page.locator('#editor .paragraph a[href="https://example.com/docs"]').count(),1);ok('复杂 Markdown 桌面实时预览与原文无损');
  // v0.6: local images resolve through the desktop bridge against the saved document's folder.
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=','base64');
  await fs.writeFile(path.join(fixtures,'猫.png'),png);
  await fs.writeFile(path.join(fixtures,'外部.png'),png);
  await fs.mkdir(path.join(fixtures,'子'));await fs.writeFile(path.join(fixtures,'子','深入.png'),png);
  const imageDoc='# 图集\n\n正文 $E=mc^2$。\n\n![猫](猫.png)\n\n![越界](../外部.png)\n\n![不存在](ghost.png)\n\n![子目录](子/深入.png)\n';
  await edit(imageDoc);await page.locator('#source-toggle').click();await page.locator('#status').click();
  await page.waitForSelector('#editor .ink-image-ready img');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#editor .ink-image-ready').count(),2);
  assert.equal(await page.evaluate(()=>document.querySelector('#editor .ink-image-ready img').naturalWidth),1);
  assert.equal(await page.locator('#editor .ink-image[data-ink-state="error"]').count(),2);
  assert((await page.locator('#editor .ink-image-error .ink-image-note').first().textContent()).includes('文档目录内'));
  assert((await page.locator('#editor .ink-image-error .ink-image-note').nth(1).textContent()).includes('找不到'));
  await assertMD(imageDoc);ok('本地图片经桥接读取，越界与缺失被拒绝');
  // 导出用例依赖当前文档仍是「图集」；必须排在换目录用例之前。
  const exported=path.join(fixtures,'导出.html');
  await queue('save',{canceled:false,filePath:exported});
  await cmd('exportHtml');
  await page.waitForTimeout(400);
  const html=await fs.readFile(exported,'utf8');
  assert(html.startsWith('<!doctype html>'));
  assert(html.includes('<title>图集</title>'));
  assert(html.includes('<math'), 'formulas export as MathML');
  assert(html.includes('data:image/png;base64,'),'cached local images embed as data URLs');
  assert(html.includes('ink-export-missing'),'unresolved images stay visible placeholders');
  ok('菜单导出 HTML 生成离线单文件');
  // #20: saving the same relative image reference into another directory must
  // clear the document-directory cache and reload the image through Electron.
  const dirA=path.join(temp,'图片目录A');const dirB=path.join(temp,'图片目录B');await fs.mkdir(dirA);await fs.mkdir(dirB);
  const imageDocPath=path.join(dirA,'换目录.md');await fs.writeFile(imageDocPath,'# 换目录\n\n![同名](同名.png)\n');
  await fs.writeFile(path.join(dirA,'同名.png'),noisePng(1,1));await fs.writeFile(path.join(dirB,'同名.png'),noisePng(2,2));
  await open(imageDocPath);await page.waitForSelector('#editor .ink-image-ready img');assert.equal(await page.evaluate(()=>document.querySelector('#editor .ink-image-ready img').naturalWidth),1);
  const imageDocB=path.join(dirB,'换目录.md');await saveAs(imageDocB);await page.waitForSelector('#editor .ink-image-ready img');await page.waitForFunction(()=>document.querySelector('#editor .ink-image-ready img')?.naturalWidth===2);assert.equal(await page.evaluate(()=>document.querySelector('#editor .ink-image-ready img').naturalWidth),2);ok('另存为到新目录后同名相对图片经 Electron 桥接重新读取，未命中旧缓存');
  // Unclosed dollar display math remains a math block through EOF, matching the editor model.
  await edit('$$\nx^2\n');
  const openMathExport=path.join(fixtures,'未闭合公式.html');
  await queue('save',{canceled:false,filePath:openMathExport});
  await cmd('exportHtml');
  await page.waitForTimeout(400);
  const openMathHtml=await fs.readFile(openMathExport,'utf8');
  assert(openMathHtml.includes('<math'),'unclosed $$ math must export as MathML through EOF');
  ok('未闭合 $$ display math 导出为 MathML，延伸至文档末尾');
  // 未闭合公式会把后续粘贴的内容吞进数学块；先还原成带图文档再测粘贴。
  await edit('# 换目录\n\n![同名](同名.png)\n');
  await page.locator('#source-toggle').click();
  await page.locator('#status').click();
  // v0.7 / M4：图片是普通段落内的行内原子；点击图片本体把光标落到原子边界，再粘贴截图。
  await page.waitForSelector('#editor .ink-image-ready img');
  await page.locator('#editor .ink-image-ready img').first().click();
  await page.evaluate((bytes) => {
    const bin = atob(bytes);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const file = new File([arr], 'shot.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: dt });
    document.getElementById('editor').dispatchEvent(ev);
  }, png.toString('base64'));
  await delay(400);
  const inserted = (await fs.readdir(dirB)).find((n) => /^粘贴图片-\d{8}-\d{6}(-\d+)?\.png$/.test(n));
  assert(inserted, 'clipboard image written beside the document');
  assert.equal((await fs.readFile(path.join(dirB, inserted))).subarray(1, 4).toString('latin1'), 'PNG');
  assert((await md()).includes(`![粘贴图片](${inserted})`), 'markdown gains a relative image reference');
  // M4：粘贴后直接保持 WYSIWYG 渲染，无需再点击标题退出源码态。
  await page.waitForSelector('#editor .ink-image-ready img');
  ok('截图粘贴落盘到文档目录并显示');
  // v0.7: exporting PDF reuses the offline HTML pipeline and writes real PDF bytes.
  const exportedPdf = path.join(fixtures, '导出.pdf');
  await queue('save', {canceled:false, filePath: exportedPdf});
  await cmd('exportPdf');
  await waitFile(exportedPdf).catch(async (error) => {
    throw new Error(error.message + ' | toast: ' + await page.locator('#toast').textContent());
  });
  const pdfBytes = await fs.readFile(exportedPdf);
  assert.equal(pdfBytes.subarray(0, 5).toString('latin1'), '%PDF-');
  ok('菜单导出 PDF 生成公式内嵌的离线 PDF');
  // Word (.docx) 导出：复用离线 HTML 管线，产物是合法 ZIP（.docx），失败不谎报。
  const exportedDocx = path.join(fixtures, '导出.docx');
  await queue('save', {canceled:false, filePath: exportedDocx});
  await cmd('exportDocx');
  await waitFile(exportedDocx).catch(async (error) => {
    throw new Error(error.message + ' | toast: ' + await page.locator('#toast').textContent());
  });
  const docxBytes = await fs.readFile(exportedDocx);
  assert.equal(docxBytes.subarray(0, 4).toString('latin1'), 'PK\x03\x04');
  assert(docxBytes.length > 100, 'docx 产物非空');
  ok('菜单导出 Word 生成合法 .docx');
  // Word (.docx) 导入：先用 docx 库造一个最小夹具，导入后在同目录生成 .md 并经既有打开路径进入编辑器。
  const fixtureDocx = path.join(fixtures, '导入样例.docx');
  const fixtureBuffer = await DocxPacker.toBuffer(new DocxDocument({ sections: [{ children: [
    new DocxParagraph({ children: [new DocxTextRun('导入样例标题')] }),
    new DocxParagraph({ children: [new DocxTextRun('第二段正文')] }),
  ] }] }));
  await fs.writeFile(fixtureDocx, fixtureBuffer);
  if (await page.locator('#dirty').textContent()) await queue('message', 1); // 不保存当前草稿
  await queue('open', {canceled:false, filePaths:[fixtureDocx]});
  await cmd('importDocx');
  const importedMd = path.join(fixtures, '导入样例.md');
  await waitFile(importedMd);
  const importedText = await fs.readFile(importedMd, 'utf8');
  assert(importedText.includes('导入样例标题'), '导入 .md 含原标题');
  await page.waitForFunction(() => window.inkstone.getMarkdown().includes('导入样例标题'));
  ok('菜单导入 Word：生成 .md 并在编辑器打开');
  // F4: 重名碰撞不覆盖——预置 <stem>.md 与 <stem>-导入.md（哨兵文本），再导入一次，
  // 产物必须落到 <stem>-导入-2.md；既有两个文件字节不得被改写；返回值 importedPath 指向新文件。
  const collisionStem = '碰撞';
  const collisionMd1 = path.join(fixtures, `${collisionStem}.md`);
  const collisionMd2 = path.join(fixtures, `${collisionStem}-导入.md`);
  const collisionMd3 = path.join(fixtures, `${collisionStem}-导入-2.md`);
  await fs.writeFile(collisionMd1, '原始文档哨兵 AAA', 'utf8');
  await fs.writeFile(collisionMd2, '第一次导入哨兵 BBB', 'utf8');
  const sentinelA = await fs.readFile(collisionMd1);
  const sentinelB = await fs.readFile(collisionMd2);
  const collisionDocx = path.join(fixtures, `${collisionStem}.docx`);
  const collisionBuffer = await DocxPacker.toBuffer(new DocxDocument({ sections: [{ children: [
    new DocxParagraph({ children: [new DocxTextRun('碰撞样例正文')] }),
  ] }] }));
  await fs.writeFile(collisionDocx, collisionBuffer);
  if (await page.locator('#dirty').textContent()) await queue('message', 1); // 不保存当前草稿
  await queue('open', {canceled:false, filePaths:[collisionDocx]});
  const collisionResult = await page.evaluate(() => window.desktop.importDocx());
  assert.equal(collisionResult.imported, true, '碰撞导入返回 imported 标记');
  assert.equal(path.basename(collisionResult.importedPath), `${collisionStem}-导入-2.md`, '产物落到 -导入-2.md');
  await waitFile(collisionMd3);
  const collisionText = await fs.readFile(collisionMd3, 'utf8');
  assert(collisionText.includes('碰撞样例正文'), '新 .md 含夹具正文');
  assert((await fs.readFile(collisionMd1)).equals(sentinelA), '既有 <stem>.md 字节未被改写');
  assert((await fs.readFile(collisionMd2)).equals(sentinelB), '既有 <stem>-导入.md 字节未被改写');
  ok('重名导入递增到 -导入-2.md，既有 .md 内容字节未覆盖');
  // 导入会切换当前文档目录；恢复到后续多图粘贴用例所依赖的 dirB 文档。
  await open(imageDocB);
  // 脏确认取消分支：当前文档有未保存改动，在「未保存修改」对话框选取消，
  // .md 已落盘但不得在编辑器打开；返回 canceled 且带 importedPath。
  await edit('# 取消分支未保存内容');
  await page.waitForFunction(() => document.getElementById('dirty').textContent === '•');
  const cancelDocx = path.join(fixtures, '取消样例.docx');
  const cancelBuffer = await DocxPacker.toBuffer(new DocxDocument({ sections: [{ children: [
    new DocxParagraph({ children: [new DocxTextRun('取消分支正文')] }),
  ] }] }));
  await fs.writeFile(cancelDocx, cancelBuffer);
  const cancelMd = path.join(fixtures, '取消样例.md');
  await queue('open', {canceled:false, filePaths:[cancelDocx]});
  await queue('message', 2); // 取消：保留当前未保存草稿，不打开新文档
  const cancelResult = await page.evaluate(() => window.desktop.importDocx());
  assert.equal(cancelResult.canceled, true, '取消确认应返回 canceled');
  assert.equal(path.basename(cancelResult.importedPath), '取消样例.md', '取消分支仍记录已生成的 .md 路径');
  await waitFile(cancelMd);
  const stillOpen = await md();
  assert(stillOpen.includes('取消分支未保存内容'), '取消后编辑器仍是原未保存文档');
  assert(!stillOpen.includes('取消分支正文'), '取消后未导入 docx 正文');
  ok('脏确认取消：.md 已生成但未打开，编辑器保留原草稿');
  // v0.8: a multi-image paste writes every file and inserts them as one undoable step.
  await edit('# 多图\n\n段落\n');await page.locator('#source-toggle').click();await page.locator('#editor > *').first().click();
  await pasteImages([{b64:png.toString('base64')},{b64:png.toString('base64')}]);
  await page.waitForFunction(()=>(window.inkstone.getMarkdown().match(/!\[粘贴图片\]\(粘贴图片-\d{8}-\d{6}(-\d+)?\.png\)/g)||[]).length===2);
  const shots=(await fs.readdir(dirB)).filter((n)=>/^粘贴图片-\d{8}-\d{6}(-\d+)?\.png$/.test(n));
  assert.equal(shots.length,3,'two more images written beside the document');
  await page.locator('#status').click();
  await page.waitForSelector('#editor .ink-image-ready img');
  assert.equal(await page.locator('#editor .ink-image-ready img').count(),2);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(()=>!window.inkstone.getMarkdown().includes('![粘贴图片]('));
  ok('多图一次粘贴全部落盘并整体撤销');
  // v0.8: paste failure paths keep the document intact and explain themselves.
  await queue('message',1);await cmd('new');await page.locator('#editor > *').first().click();
  await pasteImages([{b64:png.toString('base64')}]);
  await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('请先保存文档'));
  await assertMD('');
  ok('未保存文档时粘贴图片被拦截并提示');
  await open(first);await page.locator('#editor > *').first().click();
  await pasteImages([{zeros:5*1024*1024+1}]);
  await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('图片超过 5 MB'));
  await assertMD('# 修改后\n本地内容\n');
  await pasteImages([{b64:Buffer.from([1,2,3,4]).toString('base64')}]);
  await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('图片内容与类型不一致'));
  await assertMD('# 修改后\n本地内容\n');
  ok('超大与伪装图片粘贴给出明确拒绝文案');
  // v0.8: IME composition suppresses image paste and recovers cleanly (A1, desktop side).
  await edit('# 组合\n\n段落\n');await page.locator('#source-toggle').click();
  await page.evaluate(()=>{
    const editor=document.getElementById('editor');
    const el=[...editor.children].find((c)=>c.textContent.includes('段落'));
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let last=null,n;while((n=walker.nextNode()))last=n;
    editor.focus();
    const r=document.createRange();r.selectNodeContents(last);r.collapse(false);
    const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
  });
  await page.evaluate(()=>document.getElementById('editor').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  await pasteImages([{b64:png.toString('base64')}]);
  await delay(400);
  assert.equal((await fs.readdir(dirB)).filter((n)=>/^粘贴图片-/.test(n)).length,3,'paste during composition writes nothing');
  await assertMD('# 组合\n\n段落\n');
  await page.evaluate(()=>document.getElementById('editor').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  await delay(50);
  await page.keyboard.insertText('中文输入测试');
  await page.locator('#status').click();
  await assertMD('# 组合\n\n段落中文输入测试\n');
  ok('组合输入中粘贴被忽略，结束后中文正常落文');
  // v0.8: exports embed local images even when the editor never loaded them (C1) —
  // the image failed at open time, the file is added afterwards, and the export
  // reads it through the bridge without touching the editor's failed cards.
  const missingDoc='# 缺图\n\n![后补](后补.png)\n\n![幽灵](ghost.png)\n';
  const missingPath=path.join(fixtures,'缺图.md');await fs.writeFile(missingPath,missingDoc);
  await open(missingPath);
  await page.waitForSelector('#editor .ink-image[data-ink-state="error"]');
  assert.equal(await page.locator('#editor .ink-image[data-ink-state="error"]').count(),2);
  await fs.writeFile(path.join(fixtures,'后补.png'),noisePng(400,400));
  const missingHtmlPath=path.join(fixtures,'缺图导出.html');
  await queue('save',{canceled:false,filePath:missingHtmlPath});
  await cmd('exportHtml');
  await waitFile(missingHtmlPath);
  const missingHtml=await fs.readFile(missingHtmlPath,'utf8');
  assert(/data:image\/png;base64,[A-Za-z0-9+/=]{400000}/.test(missingHtml),'repaired local image embeds automatically at full size');
  assert(missingHtml.includes('ink-export-missing')&&missingHtml.includes('ghost.png'),'still-missing images keep a named placeholder');
  assert.equal(await page.locator('#editor .ink-image[data-ink-state="error"]').count(),2,'export does not touch editor card states');
  const missingPdfPath=path.join(fixtures,'缺图导出.pdf');
  await queue('save',{canceled:false,filePath:missingPdfPath});
  await cmd('exportPdf');
  await waitFile(missingPdfPath);
  const missingPdf=await fs.readFile(missingPdfPath);
  assert.equal(missingPdf.subarray(0,5).toString('latin1'),'%PDF-');
  assert(missingPdf.length>100000,'PDF carries the embedded image, far above a text-only baseline');
  ok('导出自动内嵌未加载的本地图片，编辑器状态不受影响');
  // v0.8: a long document (C3) exports to a multi-page PDF kept under test-results for
  // manual pagination review; the status line shows progress (C2) and the toast (C4)
  // carries the full output path.
  const longQuote='> '+'这是一段很长的引用文字，用来检查引用块在分页时不会被拦腰截断。'.repeat(30)+'\n';
  let longTable='| 列一 | 列二 | 列三 |\n| :--- | :---: | ---: |\n';
  for(let i=1;i<=60;i++)longTable+=`| 行 ${i} | 数据 ${(i*7)%100} | ${i%3===0?'**加粗**':'普通'} |\n`;
  let longCode='```js\n';
  for(let i=1;i<=300;i++)longCode+=`const step${i} = { index: ${i}, note: '第 ${i} 步的说明' };\n`;
  longCode+='```\n';
  const longDoc=`# 长文档排版样例\n\n${longQuote}\n${longTable}\n${longCode}\n结尾段落，确认文档完整收束。\n`;
  const longPath=path.join(fixtures,'长文.md');await fs.writeFile(longPath,longDoc);
  await open(longPath);
  await fs.mkdir(path.join(OUT,'desktop'),{recursive:true});
  const longPdfPath=path.join(OUT,'desktop','long-doc.pdf');
  await queue('save',{canceled:false,filePath:longPdfPath});
  await cmd('exportPdf');
  assert((await page.locator('#status').textContent()).includes('正在导出'),'status shows progress while printing');
  await waitFile(longPdfPath,60000);
  const longPdf=await fs.readFile(longPdfPath);
  assert.equal(longPdf.subarray(0,5).toString('latin1'),'%PDF-');
  assert(longPdf.length>50000,'long document yields a substantial multi-page PDF');
  await page.waitForFunction(()=>{const t=document.getElementById('toast').textContent;return t.includes('.pdf')&&(t.includes('\\')||t.includes('/'));});
  ok('长文档导出多页 PDF，导出中显示进度，完成后提示完整路径');
  // v0.16: 「导出 PDF 设置…」对话框（纸张 / 方向 / 页眉 / 页码 / 书签）与内置只读预览。
  // 文件名用 ASCII，页眉标题因此是 ASCII，断言不依赖 CJK 字形能否被抽取；标题正文仍用中文，
  // 顺带覆盖「PDF 文本里「一」被抽成康熙部首」的归一化路径。
  const {pathToFileURL}=require('node:url');
  const pdfjs=await import(pathToFileURL(path.join(ROOT,'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const readPdf=async(bytes)=>{const task=pdfjs.getDocument({data:new Uint8Array(bytes),verbosity:0});const doc=await task.promise;return {doc,task};};
  const outlineDoc='# 书签样例\n\n正文一\n\n## 第二节\n\n正文二\n\n# 第二个一级标题\n\n正文三\n';
  const outlineMd=path.join(fixtures,'outline-sample.md');await fs.writeFile(outlineMd,outlineDoc);
  await open(outlineMd);
  const outlinePdfPath=path.join(fixtures,'outline-sample.pdf');
  await queue('save',{canceled:false,filePath:outlinePdfPath});
  await cmd('exportPdfSettings');
  await page.waitForSelector('#pdf-export-dialog[open]');
  await page.locator('#pdf-paper').selectOption('Letter');
  await page.locator('#pdf-orientation').selectOption('landscape');
  await page.locator('#pdf-header').check();
  await page.locator('#pdf-page-numbers').check();
  await page.locator('#pdf-outline').check();
  await page.locator('#pdf-export-confirm').click();
  await waitFile(outlinePdfPath,60000);
  const outlinedBytes=await fs.readFile(outlinePdfPath);
  assert.equal(outlinedBytes.subarray(0,5).toString('latin1'),'%PDF-');
  const {doc:outlinedDoc,task:outlinedTask}=await readPdf(outlinedBytes);
  const outlineItems=await outlinedDoc.getOutline();
  assert.deepEqual((outlineItems||[]).map(item=>item.title),['书签样例','第二个一级标题'],'书签按一级标题排列');
  assert.deepEqual((outlineItems?.[0]?.items||[]).map(item=>item.title),['第二节'],'二级标题挂在所属一级标题下');
  const firstPage=await outlinedDoc.getPage(1);
  const firstViewport=firstPage.getViewport({scale:1});
  assert.ok(firstViewport.width>firstViewport.height,'横向导出的页面宽大于高');
  assert.ok(Math.abs(firstViewport.width-792)<2,'Letter 横向宽度约 792 pt，实际 '+firstViewport.width);
  const firstPageText=(await firstPage.getTextContent()).items.map(item=>item.str).join('');
  assert.match(firstPageText,/1\s*\/\s*\d+/,'页脚含页码：'+firstPageText);
  assert.ok(firstPageText.includes('outline-sample'),'页眉含文档标题：'+firstPageText);
  await outlinedTask.destroy();
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('inkstone.pdf.export.v1'))),{paper:'Letter',orientation:'landscape',margin:'normal',header:true,pageNumbers:true,outline:true,avoidBreaks:true});
  // 「导出 PDF」本身行为不变：不弹对话框，直接沿用上次设置。
  const reusedPdfPath=path.join(fixtures,'outline-reuse.pdf');
  await queue('save',{canceled:false,filePath:reusedPdfPath});
  await cmd('exportPdf');
  await waitFile(reusedPdfPath,60000);
  assert.equal(await page.locator('#pdf-export-dialog[open]').count(),0,'直接导出不弹设置对话框');
  const {doc:reusedDoc,task:reusedTask}=await readPdf(await fs.readFile(reusedPdfPath));
  assert.ok(await reusedDoc.getOutline(),'沿用上次设置时书签照样生成');
  assert.ok((await reusedDoc.getPage(1)).getViewport({scale:1}).width>(await reusedDoc.getPage(1)).getViewport({scale:1}).height,'沿用上次设置的横向纸张');
  await reusedTask.destroy();
  ok('导出 PDF 设置：横向 Letter、页眉标题、页脚页码与书签大纲可读回；直接导出沿用上次设置');
  // 内置 PDF 预览：独立窗口、只读、只服务白名单资源。
  const viewerState=async()=>app.evaluate(async({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-pdf://'));if(!w)return null;return JSON.parse(await w.webContents.executeJavaScript('window.inkstonePdf?JSON.stringify(window.inkstonePdf.state()):"null"'));});
  const viewerRun=(code)=>app.evaluate(async({BrowserWindow},code)=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-pdf://'));if(!w)return null;return w.webContents.executeJavaScript(code);},code);
  await queue('open',{canceled:false,filePaths:[outlinePdfPath]});
  await cmd('previewPdf');
  let preview=null;
  for(let i=0;i<160&&!(preview&&preview.renderedPages>0&&preview.textSpans>0);i++){await delay(250);preview=await viewerState().catch(()=>null);}
  assert.ok(preview,'预览窗口应已打开并完成渲染：'+JSON.stringify(preview));
  assert.equal(preview.error,'');
  assert.equal(preview.pageCount,1);
  assert.equal(preview.filename,'outline-sample.pdf');
  assert.ok(preview.renderedPages>=1,'至少渲染出当前页');
  assert.ok(preview.textSpans>0,'文字层存在，可选中复制');
  const zoomBefore=preview.zoom;
  await viewerRun("document.getElementById('zoom-in').click()");
  const zoomDeadline=Date.now()+5000;
  let zoomed=await viewerState().catch(()=>null);
  while(Date.now()<zoomDeadline&&zoomed&&zoomed.zoom<=zoomBefore){await delay(100);zoomed=await viewerState().catch(()=>null);}
  assert.ok(zoomed&&zoomed.zoom>zoomBefore,'放大后缩放比例增加');
  assert.equal(await viewerRun("fetch('inkstone-pdf://viewer/app.js').then(r=>r.status)"),404,'非白名单资源不可取');
  assert.equal(await viewerRun("fetch('inkstone-pdf://viewer/vendor/pdf/%2e%2e/%2e%2e/desktop/main.cjs').then(r=>r.status)"),404,'越界路径不可取');
  assert.ok(await viewerRun("window.pdfViewer.document().then(d=>d.bytes.length)")>1000,'预览窗口能取到当前文档字节');
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-pdf://'));if(w)w.destroy();});
  const closeDeadline=Date.now()+5000;
  while(Date.now()<closeDeadline&&await viewerState().catch(()=>null))await delay(100);
  assert.equal(await viewerState().catch(()=>null),null,'预览窗口已关闭');
  assert.equal(await md(),outlineDoc,'预览不改动当前文档');
  ok('内置 PDF 预览：独立窗口渲染、文字层、缩放与协议白名单');
  // 内置图片查看器：独立窗口、只读、同目录翻页，协议只服务四件套白名单。
  const imageState=async()=>app.evaluate(async({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-image://'));if(!w)return null;return JSON.parse(await w.webContents.executeJavaScript('window.inkstoneImageViewer?JSON.stringify(window.inkstoneImageViewer.state()):"null"'));});
  const imageRun=(code)=>app.evaluate(async({BrowserWindow},code)=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-image://'));if(!w)return null;return w.webContents.executeJavaScript(code);},code);
  // 协议白名单从主进程侧探测：查看器页面的 CSP 故意把 connect-src 收到 'none'，页面里 fetch 不出去。
  const protocolStatus=async(target)=>app.evaluate(async({net},target)=>{try{const response=await net.fetch(target);return response.status;}catch(error){return 'error:'+String(error);}},target);
  const gallery=path.join(fixtures,'图集');await fs.mkdir(gallery,{recursive:true});
  await fs.writeFile(path.join(gallery,'b.png'),noisePng(300,200));
  await fs.writeFile(path.join(gallery,'a.png'),noisePng(120,240));
  await fs.writeFile(path.join(gallery,'note.txt'),'not an image');
  await queue('open',{canceled:false,filePaths:[path.join(gallery,'b.png')]});
  await cmd('previewImage');
  let image=null;
  for(let i=0;i<160&&!(image&&!image.loading&&image.naturalWidth>0);i++){await delay(250);image=await imageState().catch(()=>null);}
  assert.ok(image,'图片查看器窗口应已打开并完成加载：'+JSON.stringify(image));
  assert.equal(image.error,'');
  assert.equal(image.count,2,'同目录只有两张图片，txt 不进列表');
  assert.equal(image.index,1,'选中的是 b.png（自然序排在第二）');
  assert.equal(image.label,'b.png');
  assert.equal(image.naturalWidth,300);
  assert.equal(image.mode,'fit');
  // 缩放、旋转、翻转走真实按钮。
  const imageScaleBefore=image.scale;
  await imageRun("document.querySelector('[data-action=\"zoom-in\"]').click()");
  const imageZoomDeadline=Date.now()+5000;
  let zoomedImage=await imageState().catch(()=>null);
  while(Date.now()<imageZoomDeadline&&zoomedImage&&zoomedImage.scale<=imageScaleBefore){await delay(100);zoomedImage=await imageState().catch(()=>null);}
  assert.ok(zoomedImage&&zoomedImage.scale>imageScaleBefore,'放大后缩放比例增加');
  await imageRun("document.querySelector('[data-action=\"rotate-right\"]').click()");
  assert.equal((await imageState()).rotation,90);
  await imageRun("document.querySelector('[data-action=\"flip-h\"]').click()");
  assert.equal((await imageState()).flipX,true);
  // 同目录翻页：换图重置变换，越界序号如实报错。
  await imageRun("document.querySelector('[data-action=\"prev\"]').click()");
  let switched=null;
  for(let i=0;i<80&&!(switched&&switched.index===0&&!switched.loading&&switched.naturalWidth>0);i++){await delay(150);switched=await imageState().catch(()=>null);}
  assert.ok(switched,'应换到上一张：'+JSON.stringify(switched));
  assert.equal(switched.label,'a.png');
  assert.equal(switched.naturalWidth,120);
  assert.equal(switched.rotation,0);
  assert.equal(switched.flipX,false);
  assert.deepEqual(JSON.parse(await imageRun("window.imageViewer.list().then(r=>JSON.stringify(r))")),{names:['a.png','b.png'],index:0,truncated:false});
  assert.ok(await imageRun("window.imageViewer.document().then(d=>d.bytes.length)")>100,'查看器能取到当前图片字节');
  assert.match(await imageRun("window.imageViewer.open(9).then(r=>r.error||'')"),/图片序号超出范围/);
  // 协议只服务四件套：白名单外的资源与越界路径一律 404。
  assert.equal(await protocolStatus('inkstone-image://viewer/image-viewer.js'),200);
  assert.equal(await protocolStatus('inkstone-image://viewer/app.js'),404,'非白名单资源不可取');
  assert.equal(await protocolStatus('inkstone-image://viewer/index.html'),404,'主应用页面不可取');
  assert.equal(await protocolStatus('inkstone-image://viewer/%2e%2e/desktop/main.cjs'),404,'越界路径不可取');
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().startsWith('inkstone-image://'));if(w)w.destroy();});
  const imageCloseDeadline=Date.now()+5000;
  while(Date.now()<imageCloseDeadline&&await imageState().catch(()=>null))await delay(100);
  assert.equal(await imageState().catch(()=>null),null,'查看器窗口已关闭');
  assert.equal(await md(),outlineDoc,'查看图片不改动当前文档');
  ok('内置图片查看器：独立窗口、缩放旋转翻转、同目录翻页与协议白名单');
  // 文档内图片编辑（仅桌面）：菜单插入本地图片 → 替换（保留 alt、旧文件不删）→ 灯箱旋转另存 PNG → 删除并撤销。
  const editDoc=path.join(fixtures,'图片编辑.md');
  const pickSrc=path.join(fixtures,'选图.png');
  const replaceSrc=path.join(fixtures,'替换来源.png');
  await fs.writeFile(pickSrc,noisePng(120,60));
  await fs.writeFile(replaceSrc,noisePng(80,40));
  await edit('# 图片编辑\n\n正文\n');
  await saveAs(editDoc);
  if(await page.locator('#source').isVisible())await page.locator('#source-toggle').click();
  await page.locator('#status').click();await delay(120);
  await page.locator('#editor > *').last().click();
  await page.keyboard.press('Control+End');
  await queue('open',{canceled:false,filePaths:[pickSrc]});
  await cmd('insertImage');
  let insertedMd='';
  for(let i=0;i<40;i++){insertedMd=await md();if(/!\[选图\]\(图片-\d{8}-\d{6}\.png\)/.test(insertedMd))break;await delay(150);}
  const insertedMatch=/!\[选图\]\((图片-\d{8}-\d{6}\.png)\)/.exec(insertedMd);
  assert.ok(insertedMatch,'菜单插入图片应写入相对路径引用：'+insertedMd);
  const insertedFile=path.join(fixtures,insertedMatch[1]);
  assert.deepEqual(await fs.readFile(insertedFile),await fs.readFile(pickSrc),'图片字节应复制到文档目录');
  // 插入后光标停在图片原文里，富块处于原文态；点回标题块让图片预览显形（真实交互的离开块）。
  await page.locator('#editor > *').first().click();await page.keyboard.press('Home');await delay(120);
  await page.waitForSelector('#editor .ink-image-ready img');
  assert.equal(await page.locator('#editor .ink-image-replace').count(),1);
  assert.equal(await page.locator('#editor .ink-image-remove').count(),1);
  await queue('open',{canceled:false,filePaths:[replaceSrc]});
  await clickImageAction('#editor .ink-image-replace',0);
  let replacedMd='';
  for(let i=0;i<40;i++){replacedMd=await md();if(/!\[选图\]\(替换图片-\d{8}-\d{6}\.png\)/.test(replacedMd))break;await delay(150);}
  const replacedMatch=/!\[选图\]\((替换图片-\d{8}-\d{6}\.png)\)/.exec(replacedMd);
  assert.ok(replacedMatch,'替换保留 alt 并指向新文件：'+replacedMd);
  assert.ok((await fs.stat(insertedFile)).isFile(),'替换不删除旧文件');
  assert.ok((await fs.stat(path.join(fixtures,replacedMatch[1]))).isFile(),'新文件落在文档目录');
  await page.locator('#editor > *').first().click();await page.keyboard.press('Home');await delay(120);
  await page.waitForSelector('#editor .ink-image-ready img');
  await clickImageAction('#editor .ink-image-zoom',0);
  await page.waitForSelector('.ink-image-viewer:not([hidden])');
  const saveAction=page.locator('.ink-image-viewer .iv-host-action[data-action="saveTransform"]');
  assert.equal(await saveAction.count(),1,'桌面灯箱应有另存为动作');
  assert.equal(await saveAction.isDisabled(),true,'未变换时另存为禁用');
  await page.keyboard.press('r');
  await delay(120);
  assert.equal(await saveAction.isDisabled(),false,'旋转后另存为可用');
  const savedTransform=path.join(fixtures,'另存变换.png');
  await queue('save',{canceled:false,filePath:savedTransform});
  await saveAction.click();
  await waitFile(savedTransform);
  const pngBytes=await fs.readFile(savedTransform);
  assert.equal(pngBytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(pngBytes.readUInt32BE(16),40,'旋转 90° 后宽高互换（宽=40）');
  assert.equal(pngBytes.readUInt32BE(20),80,'旋转 90° 后宽高互换（高=80）');
  assert.equal(await md(),replacedMd,'另存为不改动文档引用');
  await page.keyboard.press('Escape');
  await delay(120);
  await clickImageAction('#editor .ink-image-remove',0);
  await delay(200);
  assert.ok(!(await md()).includes('替换图片-'),'删除移除图片引用');
  assert.ok((await fs.stat(path.join(fixtures,replacedMatch[1]))).isFile(),'删除引用不删磁盘文件');
  await cmd('undo');
  await delay(200);
  assert.equal(await md(),replacedMd,'删除可一步撤销');
  ok('图片编辑：菜单插入本地图、替换保留原文件、灯箱旋转另存 PNG、删除与撤销');
  await edit('<div onclick="window.BAD=1"><script>window.BAD=1</script><iframe src="https://bad.invalid"></iframe><a href="javascript:alert(1)">bad</a><p>safe</p></div>');await page.locator('#source-toggle').click();await page.locator('#status').click();
  assert.equal(await page.evaluate(()=>Boolean(window.BAD)),false);assert.equal(await page.locator('.block-preview script,.block-preview iframe,.block-preview [onclick]').count(),0);ok('HTML 脚本、事件、嵌入与危险链接过滤');
  await edit('alpha alpha');await cmd('find');await page.locator('#find-input').fill('alpha');assert.equal(await page.locator('#find-count').textContent(),'1 / 2');await page.locator('#replace-input').fill('beta');await page.locator('#replace-all').click();await assertMD('beta beta');await page.locator('#find-close').click();await cmd('undo');await assertMD('alpha alpha');await cmd('redo');await assertMD('beta beta');ok('原生菜单查找替换、撤销与重做');
  await cmd('source');assert(await page.locator('#source').isHidden());await cmd('source');assert(await page.locator('#source').isVisible());await cmd('theme');assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await cmd('theme');await cmd('focus');assert(await page.locator('body').evaluate(e=>e.classList.contains('focus-mode')));await page.keyboard.press('Escape');ok('源文、主题、专注模式与 Esc');
  const recoveryText='# 崩溃恢复\n尚未写入文件的内容';await edit(recoveryText);await delay(700);
  const rec=JSON.parse(await fs.readFile(path.join(user,'recovery.json'),'utf8'));assert.equal(rec.text,recoveryText);ok('未保存文档自动写入本地恢复草稿');
  const proc=app.process();// Windows kill() only terminates the main process; lingering GPU/utility children keep the single-instance lock and block the relaunch, so kill the whole tree.
  if(process.platform==='win32')require('node:child_process').execFileSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore'});else proc.kill('SIGKILL');await delay(800);await launch();await assertMD(recoveryText);ok('模拟崩溃后恢复未保存文字');
  // v0.9.x: folder import — read-only scan with tree, excluded reasons, doc management
  // and session memory. Everything flows through the desktop:perform allowlist.
  const folderRoot=path.join(temp,'笔记库');await fs.mkdir(path.join(folderRoot,'子目录'),{recursive:true});
  await fs.writeFile(path.join(folderRoot,'笔记一.md'),'# 笔记一\n\n正文一\n');
  await fs.writeFile(path.join(folderRoot,'子目录','笔记二.md'),'# 笔记二\n');
  await fs.writeFile(path.join(folderRoot,'图片.png'),png);
  await fs.writeFile(path.join(folderRoot,'坏编码.md'),Buffer.from([0xc0,0xff]));
  await fs.writeFile(path.join(folderRoot,'超大.md'),Buffer.alloc(10*1024*1024+1));
  await fs.mkdir(path.join(folderRoot,'.git'));await fs.writeFile(path.join(folderRoot,'.git','隐藏.md'),'# 忽略\n');
  await queue('open',{canceled:false,filePaths:[folderRoot]});await cmd('folderAdd');
  await page.waitForSelector('#folder-tree .folder-doc');
  assert.equal(await page.locator('#folder-tree .folder-doc').count(),2);
  assert((await page.locator('#folder-tree').textContent()).includes('子目录'));
  const excludedText=await page.locator('#folder-excluded-list').textContent();
  assert(excludedText.includes('图片.png')&&excludedText.includes('不支持的文件类型'),excludedText);
  assert(excludedText.includes('超大.md')&&excludedText.includes('10 MB'),excludedText);
  assert(excludedText.includes('坏编码.md')&&excludedText.includes('UTF-8'),excludedText);
  assert(!excludedText.includes('隐藏.md'),'.git 目录被跳过');
  ok('文件夹导入：树形呈现、.git 跳过与未纳入原因汇总');
  if(await page.locator('#dirty').textContent())await queue('message',1);
  await page.locator('#folder-tree .doc-name',{hasText:'笔记一.md'}).click();
  await assertMD('# 笔记一\n\n正文一\n');ok('文件夹树点击打开文档');
  await page.locator('#folder-new').click();await page.locator('#folder-name-input').fill('新建文档');
  await page.locator('#folder-name-dialog button[value="confirm"]').click();
  await page.waitForFunction(()=>window.inkstone.getMarkdown()==='');
  assert.equal(await fs.readFile(path.join(folderRoot,'新建文档.md'),'utf8'),'');ok('文件夹内新建文档并自动打开');
  await page.locator('.folder-doc:has(.doc-name.active) .doc-rename').click();
  await page.locator('#folder-name-input').fill('改名文档');
  await page.locator('#folder-name-dialog button[value="confirm"]').click();
  await delay(400);
  assert.equal(await fs.readFile(path.join(folderRoot,'改名文档.md'),'utf8'),'');
  await assert.rejects(fs.access(path.join(folderRoot,'新建文档.md')));
  await edit('# 改名后内容');await page.keyboard.press('Control+s');await delay(300);
  assert.equal(await fs.readFile(path.join(folderRoot,'改名文档.md'),'utf8'),'# 改名后内容');ok('重命名跟随打开文档，保存写入新路径');
  const proc2=app.process();
  if(process.platform==='win32')require('node:child_process').execFileSync('taskkill',['/PID',String(proc2.pid),'/T','/F'],{stdio:'ignore'});else proc2.kill('SIGKILL');
  await delay(800);await launch();
  await assertMD('# 改名后内容');
  await page.waitForFunction(()=>document.querySelectorAll('#folder-tree .folder-doc').length>=3);
  assert.equal(await page.locator('#folder-chips .chip-name.active').textContent(),'笔记库');
  await page.locator('#panel-folders').click();
  await page.locator('#folder-filter').fill('笔记二');await delay(100);
  assert.equal(await page.locator('#folder-tree .folder-doc').count(),1);
  await page.locator('#folder-filter').fill('');ok('会话恢复：上次文档与文件夹视图自动还原，支持按名过滤');
  // AI 入口回归：面板、设置对话框与文件夹页签曾因 .app 挂载点缺失而整体失效。
  assert.equal(await page.locator('#ai-panel').count(),1,'AI 面板已挂载');
  assert.equal(await page.locator('#ai-settings-dialog').count(),1,'AI 服务设置对话框已挂载');
  assert.equal(await page.locator('#search-panel').count(),1,'搜索面板已挂载');
  assert.ok(await page.locator('#folder-panel').isVisible(),'文件夹页签绑定未被初始化异常中断');
  await cmd('aiPanel');assert.ok(await page.locator('#ai-panel').isVisible(),'AI 菜单可打开面板');
  await page.locator('#ai-panel .ai-panel-close').click();assert.ok(!(await page.locator('#ai-panel').isVisible()),'AI 面板可关闭');
  await cmd('aiSettings');assert.ok(await page.locator('#ai-settings-dialog').isVisible(),'AI 服务设置可打开');
  await page.locator('#ai-settings-dialog button[type="submit"]').click();
  await page.locator('#ai-settings-dialog').waitFor({state:'hidden',timeout:2000});
  assert.ok(!(await page.locator('#ai-settings-dialog').isVisible()),'AI 服务设置可关闭');
  await cmd('aiPanel');await cmd('aiPanel');assert.ok(!(await page.locator('#ai-panel').isVisible()),'AI 面板可再次切换');
  // 文档分析结果过期标记：内容变化后提示，并支持一键重新分析。
  await cmd('aiPanel');
  // 让位由 body[data-agent]/[data-dock] 决定（条目 17A）。条目 20 起停靠按「视口 − 面板宽 − 侧栏宽 ≥ 598」判定，
  // 侧栏展开（242px）时等价于视口 ≥ 1180；默认窗口 width:1200 是外框宽，内容区随平台边框与 DPI 浮动
  // （windows CI 上会掉到 1180 以下落到 floating）。这里显式钉死内容区 1200×820，断言才与平台无关。
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1200,820));await delay(300);
  const innerWidth=await page.evaluate(()=>window.innerWidth);
  assert.ok(innerWidth>=1180,`内容区宽 ${innerWidth} 未达到侧栏展开时的停靠阈值 1180`);
  assert.equal(await page.evaluate(()=>document.body.dataset.agent),'right','面板打开到右侧');
  assert.equal(await page.evaluate(()=>document.body.dataset.dock),'docked','默认窗宽下为 docked');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).paddingRight),'340px','面板打开时为内容区让位');
  const aiPanelBox = await page.locator('#ai-panel').boundingBox();
  const mainBox = await page.locator('.main').boundingBox();
  assert.ok(mainBox.x + mainBox.width <= aiPanelBox.x + 1,'编辑区不被 AI 面板覆盖');
  await setAIMode('analysis');
  await page.locator('#ai-analyze-btn').click();
  await page.waitForSelector('#ai-analysis-content .ai-stat');
  assert.ok(!(await page.locator('#ai-analysis-stale').isVisible()),'分析完成后不显示过期提示');
  if (await page.locator('#source').isVisible()) {
    await page.locator('#source').fill(`${await md()}\n\n新增一段用于触发过期标记`);
  } else {
    await page.locator('#editor').click();
    await page.keyboard.type('新增一段用于触发过期标记');
  }
  await delay(200);
  assert.ok(await page.locator('#ai-panel').isVisible(),'编辑时 AI 面板保持打开');
  assert.ok(await page.locator('#ai-analysis-stale').isVisible(),'内容修改后提示分析结果过期');
  assert.ok(await page.locator('#ai-panel .ai-tab[data-tab="analysis"]').evaluate((el)=>el.classList.contains('is-stale')),'分析页签显示过期标记');
  await page.locator('#ai-analysis-refresh').click();
  await page.waitForSelector('#ai-analysis-content .ai-stat');
  assert.ok(!(await page.locator('#ai-analysis-stale').isVisible()),'重新分析后清除过期提示');
  await page.locator('#ai-panel .ai-panel-close').click();
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).paddingRight),'0px','关闭面板后恢复布局');
  ok('文档修改后分析结果标记过期并支持重新分析');
  // v0.15 · 760×520 窄窗契约（issue #65 批次 4；对应网页契约 view_form N1/N4/N6）。
  // 只新增窄窗几何与文案断言；既有启动期样本锁定（上方 table=1 / katex=2）本轮保持不动。
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(760,520));await delay(300);
  await cmd('aiPanel');await delay(300);
  const narrow=await page.evaluate(()=>({
    vw:window.innerWidth,scrollW:document.documentElement.scrollWidth,dock:document.body.dataset.dock,
    activeLabel:document.querySelector('.agent-switch [aria-pressed="true"]')?.textContent?.trim()??null,
    returnDoc:Boolean(document.querySelector('.agent-return-doc')&&!document.querySelector('.agent-return-doc').hidden),
    leftLabel:document.querySelector('.agent-switch [data-agent-value="left"]')?.textContent?.trim()??null,
  }));
  assert.ok(narrow.scrollW<=narrow.vw,`760 宽出现横向滚动（scrollW=${narrow.scrollW}，vw=${narrow.vw}）`);
  ok('760 窄窗：正文无横向滚动');
  if(narrow.dock==='drawer')assert.equal(narrow.activeLabel,'抽屉','抽屉态活动控件不应标「并排」');
  ok('760 抽屉态：活动控件文案与 dock 一致');
  if(narrow.dock==='drawer')assert.ok(narrow.returnDoc,'抽屉态缺「返回文档」入口');
  ok('760 抽屉态：返回文档入口可见');
  assert.equal(narrow.leftLabel,'靠左','left 位文案应为「靠左」');
  ok('760 窄窗：靠左位文案为「靠左」');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1200,820));await delay(200);
  await page.locator('#ai-panel .ai-panel-close').click().catch(()=>{});
  await page.locator('#panel-outline').click();ok('AI 面板、服务设置与文件夹页签均可正常使用');
  // R1（条目 17B）真实 Provider 走查：仅 .env 三键齐全时运行（CI 没有 .env → 显式 SKIP）。
  // 凭据只经真实 IPC saveProvider 写进 e2e 自己的临时 INKSTONE_USER_DATA，不回写用户的
  // ai-provider.json；Key 不进日志、不进断言。断言只看结构，不看模型措辞。
  const envText=await fs.readFile(path.join(ROOT,'.env'),'utf8').catch(()=>null);
  const envVars={};for(const line of (envText||'').split(/\r?\n/)){if(!line.trim()||line.trim().startsWith('#'))continue;const m=/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);if(m)envVars[m[1]]=m[2].replace(/^['"]|['"]$/g,'');}
  const envAI=envVars.INKSTONE_AI_BASE_URL&&envVars.INKSTONE_AI_MODEL&&envVars.INKSTONE_AI_API_KEY?{name:'e2e (.env)',baseUrl:envVars.INKSTONE_AI_BASE_URL,model:envVars.INKSTONE_AI_MODEL,apiKey:envVars.INKSTONE_AI_API_KEY}:null;
  if(!envAI){console.log('SKIP R1 真实 Provider 走查：.env 缺少 INKSTONE_AI_BASE_URL / INKSTONE_AI_MODEL / INKSTONE_AI_API_KEY');console.log('SKIP R2 任务运行时走查：前置 R1 未执行（.env 缺键）');}
  else{
   // 经真实 UI 路径配置：设置对话框 → IPC saveProvider → 渲染层 aiProviderConfigured 刷新。
   // （直接调 saveProvider IPC 不会刷新渲染层状态，选区工具栏仍会提示"配置 AI 服务后可用"。）
   await cmd('aiSettings');
   await page.locator('#ai-provider-name').fill(envAI.name);await page.locator('#ai-provider-url').fill(envAI.baseUrl);
   await page.locator('#ai-provider-model').fill(envAI.model);await page.locator('#ai-provider-key').fill(envAI.apiKey);
   // 「保存」是 type=button 的 #ai-provider-save；表单里唯一的 submit 是「关闭」。
   await page.locator('#ai-provider-save').click();
   let providerConfigured='';
   for(let i=0;i<40;i++){providerConfigured=await page.evaluate(()=>document.getElementById('ai-provider-status').textContent);if(/已保存|当前服务/.test(providerConfigured))break;await delay(250);}
   const providerToast=await page.locator('#toast').textContent();
   assert.ok(/已保存|当前服务/.test(providerConfigured),'provider 状态回填：'+providerConfigured+' / toast: '+providerToast.replace(/sk-[A-Za-z0-9_-]+/g,'sk-***'));
   await page.locator('#ai-settings-dialog button[type="submit"]').click();
   await page.waitForSelector('#ai-settings-dialog',{state:'hidden'});
   const r1Doc='# R1 提案走查\n\n这一段文字写得比较啰嗦冗长，需要让模型帮忙改写一下。\n\n第二段保持原样，用来对照偏移。\n';
   await edit(r1Doc);
   if(await page.locator('#source').isVisible())await page.locator('#source-toggle').click();
   await page.evaluate(()=>{const w=document.createTreeWalker(document.getElementById('editor'),NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){const i=n.data.indexOf('这一段文字');if(i>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,n.data.length);const s=getSelection();s.removeAllRanges();s.addRange(r);return;}}throw Error('R1: 未找到选中文本');});
   await delay(200);
   await cmd('aiRewrite');
   // 等卡片（真实网络往返，上限 60s）。Provider 不可达是环境问题：打印 SKIP 并给出原因，不静默算过。
   // 只有主进程已映射的 Provider 传输文案（desktop/ai/provider.mjs mapSdkError / ai.cjs providerErrorMessage）
   // 才算 unreachable；渲染层兜底 toast（「AI 操作失败」等）是代码缺陷，必须等到超时 FAIL，不能伪装成环境问题。
   const UNREACHABLE=/无法连接|超时|已取消|API Key|无权访问|服务地址|请求过于频繁|暂不可用|暂时不可用|HTTP \d{3}|解析失败|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|certificate|TLS/i;
   let r1='pending';const t0=Date.now();let r1Escalated=false;
   try{
   while(Date.now()-t0<60000){
    const toastShown=await page.locator('#toast').evaluate(e=>e.classList.contains('show'));
    const toast=toastShown?await page.locator('#toast').textContent():'';
    if(toastShown&&UNREACHABLE.test(toast)){console.log('SKIP R1 provider unreachable: '+toast.replace(/sk-[A-Za-z0-9_-]+/g,'sk-***'));r1='unreachable';break;}
    if(await page.locator('.ai-proposal-card[data-proposal]').count()){r1='ok';break;}
    // 阶段 L2 起改写结果先落行内候选卡，要经「在面板中查看」才升级成提案卡；这里点一次就继续等面板。
    if(!r1Escalated&&await page.locator('.inline-suggestion [data-inline="panel"]').count()){
     r1Escalated=true;
     await page.locator('.inline-suggestion [data-inline="panel"]').click();
     await delay(200);
     continue;
    }
    await delay(300);
   }
   if(r1==='pending')throw Error('R1: 60s 内未出现提案卡');
   // R2 嵌在 R1 成功路径里：前置不满足时也要在日志里留一行，避免「44/44」被误读成 R2 跑过。
   if(r1!=='ok')console.log('SKIP R2 任务运行时走查：前置 R1 未通过（'+r1+'）');
   if(r1==='ok'){
    const before=await md();
    const snap=await page.evaluate(()=>({cards:[...document.querySelectorAll('.ai-proposal-card[data-proposal]')].map(c=>({id:c.dataset.id,status:c.dataset.status,checked:c.querySelector('.ai-select').checked,suggested:c.querySelector('.ai-proposal-suggested').textContent,original:c.querySelector('.ai-proposal-original').textContent})),markers:document.querySelectorAll('#proposal-layer .proposal-marker').length,blocks:document.querySelectorAll('#editor .block[data-proposal]').length,bar:document.getElementById('ai-confirm-count').textContent}));
    assert.equal(snap.cards.length,1);assert.equal(snap.cards[0].status,'pending');assert.equal(snap.cards[0].checked,false);
    assert.equal(snap.markers,1,'正文侧一个变更标记');assert.equal(snap.blocks,1,'正文侧一个块被标记');assert.equal(snap.bar,'已选 0/1');
    assert.ok(snap.cards[0].suggested.trim().length>0&&!snap.cards[0].suggested.includes('sk-'),'模型返回了建议文本');
    await page.locator('#proposal-layer .proposal-marker input').click();await delay(150);
    assert.equal(await page.locator('#ai-confirm-count').textContent(),'已选 1/1','正文复选框与面板同源');
    await page.locator('#ai-apply-selected').click();await delay(300);
    assert.equal(await md(),before.replace(snap.cards[0].original,snap.cards[0].suggested),'应用所选后文本 = 原选区替换为建议文本');
    await page.locator('#editor').click({position:{x:5,y:5}});await page.keyboard.press('Control+z');await delay(200);
    assert.equal(await md(),before,'一次撤销整体回退');
    ok('R1 真实 Provider：选区→改写→两处提案→勾选→应用→撤销（.env）');
    // R2 任务运行时（17C）：真实 Provider。start → 事件流 → done（建议卡或整段文本）；再 start 后中断 → cancelled。
    // 不断言一定有 step-start：小模型可能不调工具直接作答（计划文档「风险」一节）。
    await setAIMode('task');
    const r2State=()=>page.evaluate(()=>{const run=[...document.querySelectorAll('#ai-task-messages .ai-task-run')].at(-1);return run?{state:run.dataset.state,status:run.querySelector('#ai-task-status').textContent,text:run.querySelector('#ai-task-text').textContent,trace:run.querySelectorAll('#ai-task-trace > li').length,cards:[...document.querySelectorAll('#ai-panel .ai-proposal-card[data-proposal] .ai-proposal-action')].map((n)=>n.textContent)}:null;});
    await page.locator('#ai-task-goal').fill('把第一段改得更简洁，针对第一段给出一条修改建议');
    await page.locator('#ai-task-start').click();await delay(300);
    assert.equal(await page.locator('#ai-task-start').textContent(),'中断','任务进行中按钮为「中断」');
    let r2=null;const t2=Date.now();
    while(Date.now()-t2<120000){r2=await r2State();if(r2&&r2.state!=='running')break;await delay(500);}
    assert.ok(r2,'R2: 运行块存在');
    if(r2.state==='error'&&UNREACHABLE.test(r2.text||'')){console.log('SKIP R2 provider unreachable: '+String(r2.text).replace(/sk-[A-Za-z0-9_-]+/g,'sk-***'));}
    else{
     assert.equal(r2.state,'done','R2: 任务完成（state='+r2.state+'，'+r2.text+'）');
     assert.ok(/^完成 · \d+ 步 · 用时 \d+ 秒/.test(r2.status),'R2: 状态摘要含步数与用时：'+r2.status);
     assert.ok(r2.cards.includes('任务建议 1')||/另存为/.test(r2.text),'R2: 成果是提案卡或整段文本');
     assert.equal(await md(),before,'R2: 任务不写文档');
     // 中断段：启动后若在中断前就已结束（Provider 报错 / 秒回），只对已映射的 Provider 文案 SKIP，其余照常 FAIL 并带出面板文案。
     const startThenCancel=async(goal)=>{await page.locator('#ai-task-goal').fill(goal);await page.locator('#ai-task-start').click();await delay(400);
       const s=await r2State();if(s.state!=='running')return s;
       await page.locator('#ai-task-start').click();await delay(300);return r2State();};
     const r2c=await startThenCancel('再跑一个用来测试中断');
     if(r2c.state==='error'&&UNREACHABLE.test(r2c.text||'')){console.log('SKIP R2 provider unreachable（中断段）: '+String(r2c.text).replace(/sk-[A-Za-z0-9_-]+/g,'sk-***'));}
     else{
     assert.equal(r2c.state,'cancelled','R2: 中断后标记已中断（state='+r2c.state+'，'+r2c.text+'）');assert.ok(/^已中断 · 保留 \d+ 步/.test(r2c.status),r2c.status);
     await delay(2500);assert.equal((await r2State()).state,'cancelled','R2: 迟到的事件不覆盖已中断状态');
     // 中断后主进程释放了单任务名额：下一个 start 不被拒绝。
     await page.locator('#ai-task-goal').fill('第三个任务只用来验证名额已释放');await page.locator('#ai-task-start').click();await delay(300);
     assert.equal(await page.locator('#toast').evaluate(e=>e.classList.contains('show')?e.textContent:''),'','R2: 中断后可再次启动任务');
     assert.equal(await page.locator('#ai-task-start').textContent(),'中断','R2: 第三个任务确实进入运行态（名额已释放）');
     await page.locator('#ai-task-start').click();await delay(300);assert.equal((await r2State()).state,'cancelled');
     ok('R2 任务运行时：start→事件流→done（成果为提案/文本）；中断保留并释放名额（.env）');
     // R3（条目 22）：历史落盘 → 关应用 → 重启 → 记录还在。
     // 复用 R2 留下的真实记录，不额外调模型；验证的是 tasks.json 的写盘与重启读取，不是「测试名通过」。
     await delay(1500);
     const saved=await page.evaluate(()=>window.desktop.ai.taskList());
     assert.ok(saved&&saved.ok,'R3: 重启前历史可读');
     const savedTask=(saved.tasks||[]).find(t=>t.status==='done');
     assert.ok(savedTask,'R3: 应有 R2 留下的已完成任务');
     await app.close();
     await delay(600);
     await launch();
     const restored=await page.evaluate(()=>window.desktop.ai.taskList());
     assert.ok(restored&&restored.ok,'R3: 重启后历史可读');
     const found=(restored.tasks||[]).find(t=>t.id===savedTask.id);
     assert.ok(found,'R3: 重启后原记录仍在');
     assert.equal(found.status,'done','R3: 已完成任务不被误判为崩溃残留');
     assert.equal(found.title,savedTask.title,'R3: 标题原样恢复');
     await cmd('aiPanel');
     await setAIMode('task');
     await page.locator('#ai-history-btn').click();
     await page.waitForFunction(id=>Boolean(document.querySelector(`#ai-task-history [data-task-id="${id}"]`)),savedTask.id,{timeout:10000});
     ok('R3 任务历史：落盘 → 关闭应用 → 重启 → 记录与标题仍在校');
     }
    }
   }
   }finally{
    // 无论断言是否通过都清掉临时实例里的凭据；外层 finally 再删整个临时目录。
    await page.locator('#ai-panel .ai-panel-close').click().catch(()=>{});
    await page.evaluate(()=>window.desktop.ai.clearProvider()).catch(()=>{});
   }
  }
  await edit('关闭前先改一笔，让关闭确认弹窗出现');
  await queue('message',2);await cmd('close');assert.equal(await page.locator('#source-toggle').count(),1);ok('关闭窗口选择取消可继续编辑');
  await edit(complex);if(await page.locator('#source').isVisible())await page.locator('#source-toggle').click();await page.locator('#status').click();await page.waitForTimeout(2600);await page.screenshot({path:path.join(OUT,'墨页-Windows桌面预览.png')});
  await queue('message',1);await cmd('close');await delay(500);await assert.rejects(fs.access(path.join(user,'recovery.json')));ok('关闭明确不保存后不再复活丢弃草稿');
  assert.deepEqual(errors,[]);ok('Electron 渲染无脚本异常');
  const result={passed:cases.length,cases,errors,platform:process.platform,note:'Electron Linux runtime integration test; Windows x64 artifacts are cross-built. Native Windows IME and installer smoke tests remain.'};
  await fs.writeFile(path.join(OUT,'desktop-e2e.json'),JSON.stringify(result,null,2));console.log('ALL PASS',cases.length);
 }catch(error){
  await fs.writeFile(path.join(OUT,'desktop-e2e-failure.txt'),String(error.stack));
  if(page&&!page.isClosed()){
    await page.screenshot({path:path.join(OUT,'failure.png')});
    // 树高亮失败最常见的原因是路径形式不一致（realpath 前缀 / 大小写 / junction）。
    // 把“当前文件路径”和“活动文件夹根”的原始值一起落盘，避免只能靠截图猜。
    try{
      const diag=await page.evaluate(()=>({
        path:typeof window.inkstone.getPath==='function'?window.inkstone.getPath():null,
        folderRoot:typeof window.inkstone.getFolderRoot==='function'?window.inkstone.getFolderRoot():null,
        docs:[...document.querySelectorAll('#folder-tree .folder-doc .doc-name')].map((n)=>({text:n.textContent,active:n.classList.contains('active')})),
        chips:[...document.querySelectorAll('#folder-chips .chip-name')].map((n)=>({text:n.textContent,active:n.classList.contains('active')})),
        status:document.querySelector('#status')?.textContent||''
      }));
      await fs.writeFile(path.join(OUT,'desktop-e2e-diag.json'),JSON.stringify(diag,null,2));
    }catch{}
  }
  throw error;
 }
 finally{if(app){try{const proc=app.process();if(process.platform==='win32')require('node:child_process').execFileSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore'});else proc.kill('SIGKILL');}catch{}}releaseServer.close();
  // 临时 userData 里有 R1 写入的 ai-provider.json（含测试 Key）：成功失败都删，不让凭据残留在 tmp。
  try{await fs.rm(temp,{recursive:true,force:true});}catch{}
 }
})().catch(e=>{console.error(e);process.exit(1);});
