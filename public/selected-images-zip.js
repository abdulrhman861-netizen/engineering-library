'use strict';

const zipCrcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function makeSelectedImagesZip(files){
  const encoder=new TextEncoder(),body=[],directory=[];
  let offset=0,directorySize=0;
  for(const {name,bytes} of files){
    const filename=encoder.encode(name);
    let crc=0xffffffff;
    for(const byte of bytes)crc=(crc>>>8)^zipCrcTable[(crc^byte)&255];
    crc=(crc^0xffffffff)>>>0;
    const local=new Uint8Array(30),central=new Uint8Array(46);
    const l=new DataView(local.buffer),c=new DataView(central.buffer);
    l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);
    l.setUint16(6,0x800,true);l.setUint16(12,33,true);l.setUint32(14,crc,true);
    l.setUint32(18,bytes.length,true);l.setUint32(22,bytes.length,true);l.setUint16(26,filename.length,true);
    c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);
    c.setUint16(8,0x800,true);c.setUint16(14,33,true);c.setUint32(16,crc,true);
    c.setUint32(20,bytes.length,true);c.setUint32(24,bytes.length,true);c.setUint16(28,filename.length,true);
    c.setUint32(42,offset,true);
    body.push(local,filename,bytes);directory.push(central,filename);
    offset+=local.length+filename.length+bytes.length;
    directorySize+=central.length+filename.length;
  }
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);
  end.setUint32(12,directorySize,true);end.setUint32(16,offset,true);
  return new Blob([...body,...directory,end.buffer],{type:'application/zip'});
}

function initSelectedImagesDownload(counter,chosen,getRows){
  const button=document.createElement('button'),status=document.createElement('span');
  button.className='batch blue';button.type='button';button.textContent='تحميل الصور المحددة (ZIP)';
  status.setAttribute('role','status');status.hidden=true;
  counter.after(button,status);
  const imageExt=/\.(jpe?g|png|webp|gif|bmp|hei[cf])$/i;
  button.onclick=async()=>{
    const ids=chosen(),rows=new Map(getRows().map(f=>[Number(f.id),f])),images=[];
    const report=text=>{status.hidden=false;status.textContent=text;};
    if(!ids.length)return report('حدّد الصور أولاً.');
    for(const id of ids){
      const row=rows.get(id);
      if(!row?.url)return report('إحدى الطلبات المحددة غير متاحة. حدّث القائمة.');
      const urls=[row.url,row.secondUrl,row.thirdUrl].filter(Boolean);
      for(const [index,value] of urls.entries()){
        let url;
        try{url=new URL(value,location.origin);}catch{return report('رابط إحدى الصور غير صالح.');}
        const match=url.pathname.match(imageExt)||(index===0&&String(row.originalName||'').match(imageExt));
        if(!match||!['https:','http:'].includes(url.protocol))return report('حدّد طلبات الصور فقط، بدون PDF أو Word.');
        const ext=match[1].toLowerCase();
        const base=String(row.originalName||'').replace(imageExt,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').slice(0,80).trim();
        images.push({url,name:`طلب-${id}-${index+1}${base?'-'+base:''}.${ext}`});
      }
    }
    if(images.length>100)return report('الحد 100 صورة بالدفعة. قسّم التحديد إلى دفعات.');
    button.disabled=true;
    try{
      const files=[],limit=250*1024*1024;
      let total=0;
      for(const image of images){
        report(`جاري تجهيز الصورة ${files.length+1} من ${images.length}…`);
        const response=await fetch(image.url,{signal:AbortSignal.timeout(45000)});
        if(!response.ok||!response.body)throw new Error('تعذر تنزيل إحدى الصور.');
        const reader=response.body.getReader(),chunks=[];
        let length=0;
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          length+=value.length;total+=value.length;
          if(total>limit){await reader.cancel();throw new Error('حجم الدفعة يتجاوز 250 ميغابايت. قسّم الصور إلى دفعات.');}
          chunks.push(value);
        }
        if(!length)throw new Error('إحدى الصور فارغة.');
        const bytes=new Uint8Array(length);
        let offset=0;
        for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
        files.push({name:image.name,bytes});
      }
      const url=URL.createObjectURL(makeSelectedImagesZip(files)),link=document.createElement('a');
      link.href=url;link.download='library-images-'+new Date().toISOString().slice(0,10)+'.zip';
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      report(`تم إرسال ${files.length} صورة للتنزيل في ملف ZIP واحد.`);
    }catch(error){
      report((error.message||'تعذر تجهيز الملف.')+' لم يُنزّل أرشيف ناقص.');
    }finally{button.disabled=false;}
  };
}
