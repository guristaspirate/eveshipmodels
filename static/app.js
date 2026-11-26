import {ShipViewer} from './viewer.js';

const $=selector=>document.querySelector(selector);
const state={catalog:null,selected:587,detail:null,search:'',group:'',readyOnly:false,favoritesOnly:false,visible:50,tab:'details',loading:false,viewToken:0};
let viewer=null,toastTimer,pollTimer,refreshInFlight=false;
const storage={read(){try{return new Set(JSON.parse(localStorage.getItem('eve-hangar-favorites')??'[]').filter(Number.isInteger));}catch{return new Set();}},write(value){try{localStorage.setItem('eve-hangar-favorites',JSON.stringify([...value]));}catch{}}};
const favorites=storage.read();
function element(tag,attrs={},...children){const node=document.createElement(tag);for(const [key,value]of Object.entries(attrs)){if(key==='class')node.className=value;else if(key==='text')node.textContent=value;else if(key==='onclick')node.addEventListener('click',value);else node.setAttribute(key,value);}for(const child of children.flat())if(child!==null&&child!==undefined)node.append(child instanceof Node?child:document.createTextNode(String(child)));return node;}
function iconStar(){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z');svg.append(path);return svg;}
const number=value=>Number(value).toLocaleString('en-GB');
const bytes=value=>value>=1024*1024?`${(value/1024/1024).toFixed(1)} MB`:`${Math.round(value/1024)} KB`;
const imageUrl=(id,size=128)=>`https://images.evetech.net/types/${id}/render?size=${size}`;
function notify(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{$('#toast').hidden=true;},6000);}
async function api(path,options={}){const response=await fetch(path,{...options,headers:{...options.headers,...(options.method?{'Content-Type':'application/json'}:{})},signal:options.signal??AbortSignal.timeout(12000)});const result=await response.json();if(!response.ok)throw new Error(result.error??'Request failed');return result;}
function filteredShips(){if(!state.catalog)return[];const term=state.search.trim().toLowerCase();return state.catalog.ships.filter(ship=>(!term||ship.name.toLowerCase().includes(term)||String(ship.typeId).includes(term)||ship.group.toLowerCase().includes(term))&&(!state.group||String(ship.groupId)===state.group)&&(!state.readyOnly||ship.status==='ready')&&(!state.favoritesOnly||favorites.has(ship.typeId))).sort((a,b)=>(b.status==='ready')-(a.status==='ready')||a.name.localeCompare(b.name));}
function toggleFavorite(id){favorites.has(id)?favorites.delete(id):favorites.add(id);storage.write(favorites);renderList();updateFavorite();}
function updateFavorite(){$('#favorite-count').textContent=favorites.size;$('#selected-favorite').classList.toggle('favorited',favorites.has(state.selected));$('#selected-favorite').setAttribute('aria-pressed',String(favorites.has(state.selected)));$('#selected-favorite').setAttribute('aria-label',favorites.has(state.selected)?'Remove selected ship from favorites':'Favorite selected ship');}
function renderList(){
 const ships=filteredShips(),list=$('#ship-list');list.replaceChildren();list.setAttribute('aria-busy','false');$('#results-count').textContent=`${number(ships.length)} ships`;$('#load-more').hidden=ships.length<=state.visible;
 if(!ships.length){list.append(element('div',{class:'empty-list'},state.favoritesOnly?'No favorites match your filters. Use a ship’s star to save it.':'No ships match these filters. Try a different name or hull class.'));return;}
 const fragment=document.createDocumentFragment();
 for(const ship of ships.slice(0,state.visible)){
  const img=element('img',{class:'ship-thumb',src:imageUrl(ship.typeId),alt:'',loading:'lazy',decoding:'async'});img.addEventListener('error',()=>{img.hidden=true;},{once:true});
  const name=element('strong',{},ship.name);if(ship.status==='ready')name.append(element('em',{},'GLB'));else if(ship.published===false)name.append(element('em',{},'LEGACY'));
  const job=ship.job?.status==='running'?'Preparing…':ship.job?.status==='queued'?'Queued':ship.preparation?.status==='unsupported'?'Adapter required':ship.preparation?.status==='unavailable'?'No model reference':ship.group;
  const select=element('button',{class:'ship-select','aria-label':`${ship.name}, ${ship.group}${ship.status==='ready'?', model ready':''}`,onclick:()=>selectShip(ship.typeId)},img,element('span',{class:'ship-copy'},name,element('small',{},job)));
  if(ship.typeId===state.selected)select.setAttribute('aria-current','true');
  const favorite=element('button',{class:`icon-button ${favorites.has(ship.typeId)?'favorited':''}`,'aria-label':`${favorites.has(ship.typeId)?'Unfavorite':'Favorite'} ${ship.name}`,'aria-pressed':String(favorites.has(ship.typeId)),onclick:()=>toggleFavorite(ship.typeId)},iconStar());
  fragment.append(element('div',{class:`ship-row ${ship.typeId===state.selected?'selected':''}`},select,favorite));
 }
 list.append(fragment);updateFavorite();
}
function information(title,rows){const dl=element('dl');for(const [name,value]of rows)dl.append(element('div',{class:'info-row'},element('dt',{},name),element('dd',{},value)));return element('section',{class:'info-section'},element('h3',{},title),dl);}
function setAction(label,disabled=false){$('#main-action span').textContent=label;$('#main-action').disabled=disabled;}
function renderInspector(){
 const ship=state.detail,model=ship?.model,job=ship?.job;if(!ship)return;
 const details=$('#panel-details');details.replaceChildren(information('SHIP IDENTITY',[['Ship',ship.name],['Hull class',ship.group],['Type ID',ship.typeId],['Publication',ship.published===false?'Unpublished / legacy':ship.published===true?'Published':'Not checked'],['Graphics ID',model?.graphicId??ship.graphicId??'No reference']]));
 if(model){
  details.append(information('MODEL',[['Format','glTF 2.0 · binary'],['Geometry',`${number(model.triangles)} triangles`],['Materials',model.materials],['Textures',`${model.images} embedded images`],['File size',bytes(model.bytes)]]));
  details.append(element('section',{class:'info-section'},element('h3',{},'VALIDATION'),element('div',{class:'validation-card'},element('div',{class:'status-ready'},'Structurally validated'),element('p',{},`Khronos glTF Validator · ${model.validation.errors} errors · ${model.validation.warnings} warnings`))));
  const caveats=element('details',{},element('summary',{},'View conversion notes'),element('ul',{},model.warnings.map(w=>element('li',{},w))));
  details.append(element('div',{class:'warning-card'},element('strong',{},'PBR material adaptation'),element('p',{},'Authentic geometry and texture data. Materials are adapted for a static glTF preview; in-game lighting and effects differ.'),caveats));
 }else{
  details.append(element('div',{class:'empty-card'},element('strong',{},['unsupported','unavailable'].includes(ship.preparation?.status)?'Conversion availability':job?.status==='failed'?'Preparation failed':job?.status==='running'||job?.status==='queued'?'Model preparation in progress':'Ready when you are'),ship.preparation?.status==='unsupported'||ship.preparation?.status==='unavailable'?ship.preparation.reason:job?.status==='failed'?job.message:'Prepare this ship to decode its original EVE geometry and textures. Supported models are validated before becoming downloadable.'));
 }
 const texturePanel=$('#panel-textures');texturePanel.replaceChildren();
 if(!model)texturePanel.append(element('div',{class:'empty-card'},'Prepare the model to inspect and download its texture maps.'));
 else{
  texturePanel.append(element('p',{class:'texture-note'},'Select a map to download its PNG. Original decoded channels and derived glTF material maps are kept separate.'));
  const addGroup=(title,maps)=>{const grid=element('div',{class:'texture-grid'});for(const item of maps){const url=`/api/ships/${ship.typeId}/files/${item.file}`;grid.append(element('a',{class:'texture-card',href:url,download:item.name,title:`Download ${item.name}`},element('img',{src:url,alt:item.name,loading:'lazy'}),element('span',{},item.name)));}texturePanel.append(element('section',{class:'texture-group'},element('h3',{},title),grid));};
  addGroup('ORIGINAL TEXTURE CHANNELS',model.textureSources.map(t=>({name:t.name.replace(/\.dds$/i,''),file:t.file})));
  addGroup('DERIVED GLTF MATERIAL MAPS',model.materialMaps.flatMap(m=>Object.entries(m).filter(([key])=>key!=='name').map(([key,file])=>({name:`${m.name.replace('area_','')} · ${key}`,file}))));
 }
 const source=$('#panel-source');source.replaceChildren(element('p',{class:'texture-note'},'EVE models, textures and artwork are the intellectual property of Fenris Creations (formerly CCP Games) and/or its licensors. The app’s MIT license does not cover these assets. Local extraction or conversion grants no additional usage or redistribution rights.'));
 if(model)source.append(information('PROVENANCE',[['Client build',model.clientBuild],['Geometry','Authentic EVE GR2'],['Conversion','Native macOS'],['Storage','This machine']]),element('h3',{class:'eyebrow'},'SOF DNA'),element('p',{class:'source-code'},model.dna),element('h3',{class:'eyebrow'},'GLB SHA-256'),element('p',{class:'source-code'},model.sha256),element('p',{class:'texture-note'},'Raw source coordinates are preserved. Physical scale, animation, attachment effects and exact game appearance still require verification.'));
 else source.append(element('div',{class:'empty-card'},'The catalogue identity comes from CCP ESI. Detailed asset provenance is recorded when a model is prepared.'));
}
function renderSelection(){
 const ship=state.detail;if(!ship)return;const model=ship.model,job=ship.job,busy=['running','queued'].includes(job?.status),blocked=!model&&['unsupported','unavailable'].includes(ship.preparation?.status);
 $('#ship-name').textContent=ship.name;$('#selected-breadcrumb').textContent=ship.name.toUpperCase();$('#ship-class').textContent=model?`${model.dna.split(':')[2].toUpperCase()} / ${ship.group.toUpperCase()}`:ship.group.toUpperCase();
 $('#ship-subtitle').textContent=model?(ship.published===false?'Legacy type · original geometry · adapted materials.':'Original geometry. Source-derived materials.'):`Ship type ${ship.typeId} · original EVE reference image`;
 $('#preview-kind').textContent=model?'3D MODEL':'REFERENCE IMAGE';$('#fidelity-label').textContent=model?'Source-derived static PBR preview':'Reference image courtesy of Fenris Creations · 3D model not prepared';
 for(const [id,value]of [['vertices',model?.vertices],['triangles',model?.triangles],['materials',model?.materials]])$(`#metric-${id}`).textContent=value===undefined?'—':number(value);
 $('#metric-size').textContent=model?bytes(model.bytes):'—';
 setAction(model?'Download GLB':blocked?(ship.preparation.status==='unsupported'?'Adapter required':'Model unavailable'):busy?(job.status==='queued'?'Queued for preparation':'Preparing model…'):'Prepare model',busy||blocked);
 $('#stage-prepare').hidden=Boolean(model)||blocked;$('#stage-prepare').disabled=busy;$('#stage-prepare').textContent=busy?'Preparing…':'Prepare 3D model';
 const reference=$('#reference-image');reference.hidden=Boolean(model&&viewer);if(!model||!viewer){reference.src=imageUrl(ship.typeId,512);reference.alt=`Official EVE reference render of ${ship.name}`;}
 $('#model-message').hidden=Boolean(model&&viewer);$('#model-message-text').textContent=model&&!viewer?'3D rendering is unavailable in this browser. Your model is still ready to download.':blocked?ship.preparation.reason:busy?job.message:job?.status==='failed'?job.message:'This is an official reference image. Prepare the authentic model to explore it in 3D.';
 for(const id of ['orbit-toggle','wireframe-toggle','reset-view'])$(`#${id}`).disabled=!model||!viewer;
 renderInspector();updateFavorite();
}
async function selectShip(id,force=false){
 if(id===state.selected&&state.detail&&!force)return;state.selected=id;const token=++state.viewToken;state.detail=null;viewer?.clear();$('#model-loader').hidden=false;$('#model-loading-text').textContent='Loading ship…';$('#model-progress').removeAttribute('value');$('#reference-image').hidden=true;$('#model-message').hidden=true;setAction('Loading…',true);renderList();
 try{
  const detail=await api(`/api/ships/${id}`);if(token!==state.viewToken)return;state.detail=detail;history.replaceState(null,'',`#ship-${id}`);renderSelection();
  if(detail.model&&viewer){$('#model-loading-text').textContent='Loading textured model…';const loaded=await viewer.load(`/api/ships/${id}/model`,progress=>{if(token!==state.viewToken)return;if(progress!==null)$('#model-progress').value=progress;$('#model-loading-text').textContent=progress===100?'Preparing 3D view…':`Loading model${progress===null?'':` · ${progress}%`}`;});if(loaded&&token===state.viewToken){$('#wireframe-toggle').setAttribute('aria-pressed','false');$('#orbit-toggle').setAttribute('aria-pressed','false');window.hangarPreview={ready:true,typeId:id};}}
  else if(detail.model&&!viewer){$('#reference-image').src=imageUrl(id,512);$('#reference-image').alt=`Official EVE reference render of ${detail.name}`;$('#reference-image').hidden=false;$('#model-message-text').textContent='3D rendering is unavailable in this browser. Your model is still ready to download.';$('#stage-prepare').hidden=true;$('#model-message').hidden=false;}
 }catch(error){if(error.name==='AbortError'||token!==state.viewToken)return;notify(error.message);$('#model-message-text').textContent=error.message;$('#model-message').hidden=false;if(state.detail?.model){$('#stage-prepare').hidden=true;setAction('Download GLB');}}
 finally{if(token===state.viewToken)$('#model-loader').hidden=true;}
}
async function prepare(){if(!state.detail||state.detail.model)return;try{await api(`/api/ships/${state.selected}/prepare`,{method:'POST',body:'{}'});notify(`${state.detail.name} added to the preparation queue`);await refresh();}catch(error){notify(error.message);}}
async function refresh(){
 if(refreshInFlight)return;refreshInFlight=true;
 try{
  const catalog=await api('/api/catalog');const oldModel=state.detail?.model,selected=catalog.ships.find(s=>s.typeId===state.selected);state.catalog=catalog;
  $('#connection').textContent='LOCAL LIBRARY';$('#catalog-count').textContent=catalog.ships.length;$('#ready-badge').textContent=catalog.readyCount;for(const button of document.querySelectorAll('[data-bundle-download]'))button.disabled=catalog.readyCount===0;$('#library-summary').textContent=`${catalog.readyCount} ready · ${catalog.ships.length} catalogued`;
  if($('#group-filter').options.length===1){for(const group of [...catalog.groups].sort((a,b)=>a.name.localeCompare(b.name)))$('#group-filter').append(element('option',{value:group.id},group.name));}
  renderList();renderQueue();
  if(state.detail&&selected){state.detail.job=selected.job;if(!oldModel&&selected.status==='ready'){await selectShip(state.selected,true);notify(`${selected.name} is ready to view and download`);}else renderSelection();}
 }catch(error){$('#connection').textContent='CONNECTION LOST';if(!state.catalog){$('#ship-list').replaceChildren(element('div',{class:'empty-list'},'The local catalogue could not be loaded. Start the app server, then refresh.'));notify(error.message);}}
 finally{refreshInFlight=false;clearTimeout(pollTimer);pollTimer=setTimeout(refresh,state.catalog?.queue.length?2000:10000);}
}
function renderQueue(){
 const queue=state.catalog?.queue??[];$('#queue-count').textContent=queue.length;$('#queue-toggle').hidden=queue.length===0;
 const list=$('#queue-list');list.replaceChildren();if(!queue.length)list.append(element('div',{class:'empty-card'},'No ships are being prepared. Choose a ship and select Prepare model.'));
 for(const job of queue){const ship=state.catalog.ships.find(s=>s.typeId===job.typeId);list.append(element('div',{class:'job-card'},element('div',{},element('strong',{},ship?.name??job.typeId),element('p',{},job.message)),element('button',{class:'button button-secondary',onclick:async()=>{try{await api(`/api/jobs/${job.id}/cancel`,{method:'POST',body:'{}'});await refresh();}catch(error){notify(error.message);}}},'Cancel')));}
}
function setTab(name){state.tab=name;for(const tab of ['details','textures','source']){$(`#tab-${tab}`).setAttribute('aria-selected',String(tab===name));$(`#tab-${tab}`).tabIndex=tab===name?0:-1;$(`#panel-${tab}`).hidden=tab!==name;}}
$('#search').addEventListener('input',event=>{state.search=event.target.value;state.visible=50;renderList();});$('#group-filter').addEventListener('change',event=>{state.group=event.target.value;state.visible=50;renderList();});$('#ready-filter').addEventListener('change',event=>{state.readyOnly=event.target.checked;state.visible=50;renderList();});$('#load-more').onclick=()=>{state.visible+=50;renderList();};$('#refresh').onclick=()=>refresh();
$('#nav-library').onclick=()=>{state.favoritesOnly=false;$('#nav-library').classList.add('nav-active');$('#nav-favorites').classList.remove('nav-active');renderList();};$('#nav-favorites').onclick=()=>{state.favoritesOnly=true;$('#nav-favorites').classList.add('nav-active');$('#nav-library').classList.remove('nav-active');renderList();};$('#selected-favorite').onclick=()=>toggleFavorite(state.selected);
$('#main-action').onclick=()=>state.detail?.model?window.location.assign(`/api/ships/${state.selected}/model?download=1`):prepare();$('#stage-prepare').onclick=()=>prepare();for(const button of document.querySelectorAll('[data-bundle-download]'))button.onclick=()=>window.location.assign('/api/library.zip');$('#queue-toggle').onclick=()=>{$('#queue-dialog').showModal();renderQueue();};$('#close-queue').onclick=()=>$('#queue-dialog').close();
for(const name of ['details','textures','source']){$(`#tab-${name}`).onclick=()=>setTab(name);$(`#tab-${name}`).addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key))return;const names=['details','textures','source'],index=names.indexOf(name),next=names[(index+(event.key==='ArrowRight'?1:2))%3];event.preventDefault();setTab(next);$(`#tab-${next}`).focus();});}
$('#reset-view').onclick=()=>viewer?.reset();$('#wireframe-toggle').onclick=()=>{const enabled=$('#wireframe-toggle').getAttribute('aria-pressed')!=='true';$('#wireframe-toggle').setAttribute('aria-pressed',String(enabled));viewer?.setWireframe(enabled);};$('#orbit-toggle').onclick=()=>{const enabled=$('#orbit-toggle').getAttribute('aria-pressed')!=='true';$('#orbit-toggle').setAttribute('aria-pressed',String(enabled));viewer?.setRotate(enabled);};
window.addEventListener('keydown',event=>{if(event.key==='/'&&!['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)){event.preventDefault();$('#search').focus();}if(event.key==='Escape'&&document.activeElement===$('#search')){$('#search').value='';state.search='';renderList();}});
$('#reference-image').addEventListener('error',()=>{$('#reference-image').hidden=true;});
window.addEventListener('pagehide',()=>{clearTimeout(pollTimer);viewer?.dispose();});
try{viewer=new ShipViewer($('#viewport'));}catch(error){notify('3D rendering could not start. Catalogue browsing and downloads remain available.');}
await refresh();const initial=Number(location.hash.match(/^#ship-(\d+)$/)?.[1]);if(initial&&state.catalog?.ships.some(s=>s.typeId===initial))state.selected=initial;await selectShip(state.selected,true);
