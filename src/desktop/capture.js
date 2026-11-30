const moduleSelect=document.querySelector('#module'),text=document.querySelector('#text'),status=document.querySelector('#status'),save=document.querySelector('#save');
async function request(path,options) {
  const response=await fetch(path,options),body=await response.json();
  if(!response.ok)throw Error(body.error);return body;
}
let noteId=crypto.randomUUID();
try {
  const {modules}=await request('/api/modules');
  for(const m of modules){const option=document.createElement('option');option.value=m.id;option.textContent=m.name;moduleSelect.append(option);}
  if(!modules.length){save.disabled=true;status.textContent='请从托盘打开主窗创建模块，草稿保留在这里。';}
}catch(error){status.textContent=error.message;save.disabled=true;}
save.addEventListener('click',async()=>{
  if(!text.value.trim())return;save.disabled=true;
  try {
    const path='/api/modules/'+encodeURIComponent(moduleSelect.value)+'/notes',notes=await request(path);
    await request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:notes.version,id:noteId,anchor:null,quote:'',judgment:text.value})});
    text.value='';noteId=crypto.randomUUID();status.textContent='已记入本模块。';window.close();
  }catch(error){status.textContent=error.message;}finally{save.disabled=false;}
});
