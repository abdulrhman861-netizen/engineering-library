'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 50);
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = process.env.SUPABASE_BUCKET || 'library-files';
const PRINT_AGENT_TOKEN = process.env.PRINT_AGENT_TOKEN || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || '';
const WHATSAPP_VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || '';
const META_APP_SECRET = process.env.META_APP_SECRET || '';
const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || 'v27.0';
const APP_BASE_URL = String(process.env.RENDER_EXTERNAL_URL || process.env.APP_BASE_URL || '').replace(/\/$/,'');
const TELEGRAM_WEBHOOK_SECRET = TELEGRAM_BOT_TOKEN ? crypto.createHash('sha256').update(TELEGRAM_BOT_TOKEN).digest('hex') : '';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const localUploads = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(localUploads, { recursive: true });

const MIME_BY_EXTENSION={
  '.pdf':'application/pdf','.doc':'application/msword',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt':'application/vnd.ms-powerpoint',
  '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp',
  '.heic':'image/heic','.heif':'image/heif','.webm':'audio/webm','.m4a':'audio/mp4',
  '.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav'
};
function normalizedFileMime(file={}){
  const ext=path.extname(String(file.originalname||'')).toLowerCase();
  const supplied=String(file.mimetype||'').toLowerCase().split(';')[0].trim();
  return (!supplied||supplied==='application/octet-stream'||supplied==='binary/octet-stream')?(MIME_BY_EXTENSION[ext]||'application/octet-stream'):supplied;
}
function normalizeUploadName(file={}){
  let name=String(file.originalname||'file').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g,'').trim();
  // Safari/iOS multipart names may arrive as UTF-8 bytes decoded as latin1.
  if(/[ÃƒÃ˜Ã™]/.test(name)){try{const decoded=Buffer.from(name,'latin1').toString('utf8');if(!decoded.includes('\uFFFD'))name=decoded;}catch{}}
  file.originalname=name.slice(0,240)||`file-${Date.now()}`;
  return file;
}

const pool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } }) : null;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    normalizeUploadName(file);
    const allowedMime = ['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/wav'];
    const allowedExt = ['.pdf','.jpg','.jpeg','.png','.webp','.heic','.heif','.doc','.docx','.ppt','.pptx','.webm','.m4a','.mp3','.ogg','.wav'];
    file.mimetype=normalizedFileMime(file);
    const ok = allowedMime.includes(file.mimetype) || allowedExt.includes(path.extname(file.originalname||'').toLowerCase());
    cb(ok ? null : new Error('Ù†ÙˆØ¹ Ø§Ù„Ù…Ù„Ù ØºÙŠØ± Ù…Ø¯Ø¹ÙˆÙ…. Ø§Ø³ØªØ®Ø¯Ù… PDF Ø£Ùˆ Word Ø£Ùˆ ØµÙˆØ±Ø© Ø£Ùˆ ØªØ³Ø¬ÙŠÙ„Ø§Ù‹ ØµÙˆØªÙŠØ§Ù‹'), ok);
  }
});

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({
  limit: '2mb',
  verify:(req,_res,buffer)=>{ req.rawBody=Buffer.from(buffer); }
}));
app.use(express.urlencoded({ extended: true }));
// V7 design shell is injected into every HTML page so the visual system stays
// consistent even on older utility and preview screens.
app.use((req,res,next)=>{
  if(req.method!=='GET')return next();
  const pathname=decodeURIComponent(String(req.path||'/'));
  if(pathname!=='/'&&!pathname.endsWith('.html'))return next();
  const relative=pathname==='/'?'index.html':pathname.replace(/^\/+/, '');
  const publicRoot=path.join(__dirname,'public');
  const htmlPath=path.resolve(publicRoot,relative);
  if(!htmlPath.startsWith(publicRoot+path.sep)||!fs.existsSync(htmlPath))return next();
  try{
    let html=fs.readFileSync(htmlPath,'utf8');
    if(!html.includes('/v7-theme.css'))html=html.replace(/<\/head>/i,'<link rel="stylesheet" href="/v7-theme.css">\n</head>');
    if(!html.includes('/v7-shell.js'))html=html.replace(/<\/body>/i,'<script src="/v7-shell.js"></script>\n</body>');
    res.type('html').set('Cache-Control','no-cache').send(html);
  }catch{return next();}
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

function configured(res) {
  if (!pool) { res.status(503).json({ success:false, error:'ÙŠÙ„Ø²Ù… Ø±Ø¨Ø· Ø§Ù„Ù…Ø´Ø±ÙˆØ¹ Ø¨Ù€ Supabase Ø£ÙˆÙ„Ø§Ù‹. Ø±Ø§Ø¬Ø¹ Ù…Ù„Ù SETUP_AR.md' }); return false; }
  return true;
}
function sign(user) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET ØºÙŠØ± Ù…Ø¶Ø¨ÙˆØ·');
  return jwt.sign({ userId:user.user_id, role:user.role, name:user.full_name }, JWT_SECRET, { expiresIn:'12h' });
}
async function auth(req,res,next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i,'');
    const decoded = jwt.verify(token, JWT_SECRET);
    if(!pool)return res.status(503).json({success:false,error:'Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ø¨ÙŠØ§Ù†Ø§Øª ØºÙŠØ± Ù…ØªØµÙ„Ø©'});
    const active=await pool.query('select user_id,full_name,role from users where user_id=$1 and is_active=true',[decoded.userId]);
    if(!active.rowCount)return res.status(401).json({success:false,error:'Ø§Ù„Ø­Ø³Ø§Ø¨ Ù…Ø¹Ø·Ù‘Ù„ Ø£Ùˆ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});
    req.user={...decoded,userId:active.rows[0].user_id,name:active.rows[0].full_name,role:active.rows[0].role};
    next();
  } catch { res.status(401).json({ success:false, error:'ÙŠØ¬Ø¨ ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ø¯Ø®ÙˆÙ„' }); }
}
function admin(req,res,next) {
  if (req.user?.role !== 'ADMIN') return res.status(403).json({ success:false,error:'Ù‡Ø°Ù‡ Ø§Ù„Ø¹Ù…Ù„ÙŠØ© Ù„Ù„Ù…Ø¯ÙŠØ± ÙÙ‚Ø·' });
  next();
}
function accounting(req,res,next) {
  if (!['ADMIN','ACCOUNTANT'].includes(req.user?.role)) return res.status(403).json({success:false,error:'Ù‡Ø°Ù‡ Ø§Ù„Ø¹Ù…Ù„ÙŠØ© Ù„Ù„Ù…Ø¯ÙŠØ± Ø£Ùˆ Ø§Ù„Ù…Ø­Ø§Ø³Ø¨ ÙÙ‚Ø·'});
  next();
}
function teacherOnly(req,res,next) {
  if (req.user?.role !== 'TEACHER') return res.status(403).json({success:false,error:'Ù‡Ø°Ù‡ Ø§Ù„Ø¹Ù…Ù„ÙŠØ© Ù„Ù„ØªØ¯Ø±ÙŠØ³ÙŠÙŠÙ† ÙÙ‚Ø·'});
  next();
}
function printAgentAuth(req,res,next) {
  const supplied = String(req.headers['x-print-agent-token'] || '');
  if (!PRINT_AGENT_TOKEN || supplied.length !== PRINT_AGENT_TOKEN.length || !crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(PRINT_AGENT_TOKEN))) {
    return res.status(401).json({success:false,error:'ÙˆÙƒÙŠÙ„ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© ØºÙŠØ± Ù…ØµØ±Ø­ Ù„Ù‡'});
  }
  next();
}
function safeName(name) {
  const ext = path.extname(name).toLowerCase();
  return `${Date.now()}-${crypto.randomUUID()}${ext}`;
}
function estimatePageCount(file) {
  const mime=String(file?.mimetype||'').toLowerCase(),ext=path.extname(file?.originalname||'').toLowerCase();
  if(mime.startsWith('image/')||['.jpg','.jpeg','.png','.webp','.heic','.heif'].includes(ext))return 1;
  if(mime==='application/pdf'||ext==='.pdf'){
    try{
      const raw=file.buffer.toString('latin1');
      const matches=raw.match(/\/Type\s*\/Page\b/g);
      return Math.max(1,matches?.length||1);
    }catch{return null;}
  }
  return null;
}
// Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 10: HP PageWide Color Flow E58650 (Ø­Ø¨Ø± Ø³Ø§Ø¦Ù„).
// Ù…ØªØ§Ø­Ø© Ù„Ù„Ø§Ø®ØªÙŠØ§Ø± Ø§Ù„ÙŠØ¯ÙˆÙŠØŒ ÙˆÙ„Ø§ ØªØ¯Ø®Ù„ Ø§Ù„ØªÙˆØ²ÙŠØ¹ Ø§Ù„ØªÙ„Ù‚Ø§Ø¦ÙŠ Ø­ØªÙ‰ ØªÙ†ØªÙ‡ÙŠ ÙØªØ±Ø© Ø§Ù„Ø§Ø®ØªØ¨Ø§Ø±.
const ACTIVE_PRINTERS={BW:[1,2,3,9],COLOR:[8,5,10]};
const AUTO_PRINTERS={BW:[1,2,3,9],COLOR:[8,5]};
function normalizePrintSettings(body={}){
  return {
    copies:Math.min(100,Math.max(1,Number(body.copies||1))),
    colorMode:body.colorMode==='COLOR'?'COLOR':'BW',
    paperSize:body.paperSize==='A3'?'A3':'A4',
    duplexMode:['DUPLEX_LONG','DUPLEX_SHORT'].includes(body.duplexMode)?body.duplexMode:'SIMPLEX'
  };
}
async function leastBusyPrinter(client,colorMode){
  const candidates=AUTO_PRINTERS[colorMode]||AUTO_PRINTERS.BW;
  const r=await client.query(`select p printer_number,count(f.file_id)::integer load from unnest($1::int[]) p left join student_print_files f on f.printer_number=p and f.direct_print_status in ('QUEUED','CLAIMED') group by p order by load,p limit 1`,[candidates]);
  return Number(r.rows[0]?.printer_number||candidates[0]);
}
function storageHeaders(contentType) {
  const headers = { apikey:SERVICE_KEY };
  if (SERVICE_KEY?.startsWith('eyJ')) headers.authorization = `Bearer ${SERVICE_KEY}`;
  if (contentType) headers['content-type'] = contentType;
  return headers;
}
async function storeFile(file, folder) {
  if(!file?.buffer?.length)throw new Error('Ø§Ù„Ù…Ù„Ù ÙØ§Ø±Øº Ø£Ùˆ Ù„Ù… ÙŠÙƒØªÙ…Ù„ ØªÙ†Ø²ÙŠÙ„Ù‡ Ù…Ù† iCloud. Ù†Ø²Ù‘Ù„Ù‡ Ø¥Ù„Ù‰ ØªØ·Ø¨ÙŠÙ‚ Ø§Ù„Ù…Ù„ÙØ§Øª Ø«Ù… Ø£Ø¹Ø¯ Ø§Ø®ØªÙŠØ§Ø±Ù‡');
  file.mimetype=normalizedFileMime(file);
  const key = `${folder}/${safeName(file.originalname)}`;
  if (SUPABASE_URL && SERVICE_KEY) {
    let response;
    try{response=await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(key)}`, {
      method:'POST', headers:{ ...storageHeaders(file.mimetype), 'x-upsert':'false' }, body:file.buffer
    });}catch(e){throw new Error(`ÙØ´Ù„ ØªØ®Ø²ÙŠÙ† Ø§Ù„Ù…Ù„Ù: ØªØ¹Ø°Ø± Ø§Ù„Ø§ØªØµØ§Ù„ Ø¨Ù…Ø®Ø²Ù† Ø§Ù„Ù…Ù„ÙØ§Øª (${e.message})`);}
    if (!response.ok) throw new Error(`ÙØ´Ù„ ØªØ®Ø²ÙŠÙ† Ø§Ù„Ù…Ù„Ù: ${await response.text()}`);
    return { storagePath:key, url:`${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${encodeURI(key)}` };
  }
  const filename = safeName(file.originalname);
  fs.writeFileSync(path.join(localUploads, filename), file.buffer);
  return { storagePath:null, url:`/uploads/${filename}` };
}
async function removeStored(storagePath, url) {
  if (storagePath && SUPABASE_URL && SERVICE_KEY) {
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(storagePath)}`, { method:'DELETE', headers:storageHeaders() });
  } else if (url?.startsWith('/uploads/')) {
    const file = path.join(localUploads, path.basename(url));
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

async function telegramApi(method,payload={}){
  if(!TELEGRAM_BOT_TOKEN)throw new Error('Telegram bot is not configured');
  const response=await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  const data=await response.json();
  if(!data.ok)throw new Error(`Telegram ${method} failed: ${data.description||response.status}`);
  return data.result;
}
function tgSend(chatId,text,reply_markup){return telegramApi('sendMessage',{chat_id:chatId,text,...(reply_markup?{reply_markup}:{})});}
function tgButtons(rows){return {inline_keyboard:rows};}
async function tgSession(chatId){const r=await pool.query('select * from telegram_sessions where chat_id=$1',[chatId]);return r.rows[0]||null;}
async function tgSaveSession(chatId,user,state,data={}){await pool.query(`insert into telegram_sessions(chat_id,telegram_user_id,username,state,data,updated_at) values($1,$2,$3,$4,$5,now()) on conflict(chat_id) do update set telegram_user_id=excluded.telegram_user_id,username=excluded.username,state=excluded.state,data=excluded.data,updated_at=now()`,[chatId,user?.id||null,user?.username||null,state,JSON.stringify(data)]);}
function tgPrice(pageCount,copies,colorMode,paperSize,duplexMode){const pages=Math.max(1,Number(pageCount||1))*Math.max(1,Number(copies||1));if(paperSize==='A3')return pages*500;if(colorMode==='COLOR'&&duplexMode!=='SIMPLEX')return Math.ceil(pages/2)*250;if(colorMode==='COLOR')return pages*150;return pages*50;}
function tgFiles(d){return Array.isArray(d.files)?d.files:[];}
function tgSummary(d){const files=tgFiles(d),color=d.colorMode==='COLOR'?'Ù…Ù„ÙˆÙ†':'Ø£Ø³ÙˆØ¯ ÙˆØ£Ø¨ÙŠØ¶',pages=files.reduce((n,x)=>n+Math.max(1,Number(x.pageCount||1)),0);return `Ø§Ù„Ù…Ø¬Ù…ÙˆØ¹Ø©: ${files.length} Ù…Ù„Ù/ØµÙˆØ±Ø©\nØ¥Ø¬Ù…Ø§Ù„ÙŠ Ø§Ù„ØµÙØ­Ø§Øª Ø§Ù„ØªÙ‚Ø¯ÙŠØ±ÙŠ: ${pages}\nØ§Ù„Ø·Ø¨Ø§Ø¹Ø©: ${color}\nØ§Ù„Ø³Ø¹Ø± Ø§Ù„ØªÙ‚Ø¯ÙŠØ±ÙŠ: ${Number(d.price||0).toLocaleString('ar-IQ')} Ø¯ÙŠÙ†Ø§Ø±\n\n${files.map((x,i)=>`${i+1}. ${x.originalName}`).join('\n')}`}
async function tgRemoveFiles(d){for(const x of tgFiles(d)){try{await removeStored(x.storagePath,x.url);}catch{}}}
async function tgDownloadFile(fileId,originalName,mimeType,fileSize){
  if(Number(fileSize||0)>20*1024*1024)return {tooLarge:true};
  const meta=await telegramApi('getFile',{file_id:fileId});
  const response=await fetch(`https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${meta.file_path}`);
  if(!response.ok)throw new Error('ØªØ¹Ø°Ø± ØªÙ†Ø²ÙŠÙ„ Ù…Ù„Ù Telegram');
  const buffer=Buffer.from(await response.arrayBuffer());
  if(buffer.length>20*1024*1024)return {tooLarge:true};
  const ext=path.extname(originalName||meta.file_path||'')||'.jpg';
  const file={originalname:originalName||`telegram-${Date.now()}${ext}`,mimetype:mimeType||response.headers.get('content-type')||'application/octet-stream',buffer};
  const allowed=['.pdf','.doc','.docx','.ppt','.pptx','.jpg','.jpeg','.png','.webp','.heic','.heif'];
  if(!allowed.includes(path.extname(file.originalname).toLowerCase()))throw new Error('Ù†ÙˆØ¹ Ø§Ù„Ù…Ù„Ù ØºÙŠØ± Ù…Ø¯Ø¹ÙˆÙ…');
  const stored=await storeFile(file,'telegram-print-orders');
  return {file,stored,pageCount:estimatePageCount(file)||1};
}
async function intakeTelegramFile(message,doc,photo){
  const chatId=message.chat.id,user=message.from;
  if(!user?.id||!Number.isSafeInteger(message.message_id)||message.message_id<1)return;
  const requestKey=`telegram:${chatId}:${message.message_id}`;
  const exists=await pool.query('select file_id from student_print_files where telegram_request_key=$1 limit 1',[requestKey]);
  if(exists.rowCount)return;
  const filename=doc?.file_name||(doc?undefined:`telegram-photo-${message.message_id}.jpg`);
  if(doc&&(!filename||!/\.(pdf|docx?|pptx?|jpe?g|png|webp|hei[cf])$/i.test(filename))){
    return tgSend(chatId,'هذا النوع غير مدعوم. أرسل ملف PDF أو Word أو PowerPoint (.ppt أو .pptx) أو صورة.');
  }
  const result=await tgDownloadFile(doc?.file_id||photo.file_id,filename,MIME_BY_EXTENSION[path.extname(filename).toLowerCase()],doc?.file_size??photo?.file_size);
  if(result.tooLarge)return tgSend(chatId,`${printUploadHelp(20,true)}`);
  const {file,stored,pageCount}=result;
  const caption=String(message.caption||'').trim().slice(0,500);
  const name=[user.first_name,user.last_name].filter(Boolean).join(' ').trim()||user.username||'طالب تيليجرام';
  let inserted;
  try{
    inserted=await pool.query(`insert into student_print_files(
      original_name,file_path,storage_path,print_type,copies,color_mode,paper_size,duplex_mode,
      student_name,notes,page_count,telegram_chat_id,telegram_user_id,estimated_price_iqd,
      payment_status,telegram_request_key,source_type
    ) values($1,$2,$3,'DOCUMENT',1,'BW','A4','SIMPLEX',$4,$5,$6,$7,$8,$9,'UNPAID',$10,'TELEGRAM')
    on conflict(telegram_request_key) where telegram_request_key is not null do nothing returning file_id`,[
      file.originalname,stored.url,stored.storagePath,name.slice(0,150),
      caption?`وارد من تيليجرام — ${caption}`:'وارد من تيليجرام',pageCount,chatId,user.id,
      tgPrice(pageCount,1,'BW','A4','SIMPLEX'),requestKey
    ]);
  }catch(e){
    await removeStored(stored.storagePath,stored.url).catch(()=>{});
    throw e;
  }
  if(!inserted.rowCount){await removeStored(stored.storagePath,stored.url);return;}
  await tgSend(chatId,`تم تسجيل ملفك في طلبات الطباعة برقم #${inserted.rows[0].file_id}. لم يُرسل إلى الطابعة بعد.`)
    .catch(()=>console.warn('Telegram print receipt could not be sent'));
}
async function handleTelegramMessage(message){
  if(message.chat?.type!=='private')return;
  const directDoc=message.document,directPhoto=message.photo?.at(-1);
  if(directDoc?.file_id||directPhoto?.file_id)return intakeTelegramFile(message,directDoc,directPhoto);
  const chatId=message.chat.id,user=message.from,text=String(message.text||'').trim();
  if(/^\/(start|print)(?:@\w+)?(?:\s|$)/.test(text))return tgSend(chatId,'أهلًا بك في مكتبة الهندسة. أرسل صورة أو ملف PDF أو Word مباشرة، واكتب ملاحظات الطباعة في وصف الملف. تقدر تتابع طلباتك بالأمر /status.');
  if(text==='/price')return tgSend(chatId,'Ø§Ù„Ø£Ø³Ø¹Ø§Ø±:\nA4 Ø£Ø³ÙˆØ¯ ÙˆØ£Ø¨ÙŠØ¶: 50 Ø¯ÙŠÙ†Ø§Ø± Ù„Ù„ØµÙØ­Ø©\nA4 Ù…Ù„ÙˆÙ†: 150 Ø¯ÙŠÙ†Ø§Ø± Ù„Ù„ØµÙØ­Ø©\nA4 Ù…Ù„ÙˆÙ† ÙˆØ¬Ù‡ÙŠÙ†: 250 Ø¯ÙŠÙ†Ø§Ø± Ù„Ù„ÙˆØ±Ù‚Ø©\nA3: 500 Ø¯ÙŠÙ†Ø§Ø± Ù„Ù„ØµÙØ­Ø©\nØ§Ù„Ø­Ø¯ Ø§Ù„Ø£Ø¹Ù„Ù‰: 100 ØµÙØ­Ø© Ù…Ø·Ø¨ÙˆØ¹Ø©.');
  if(text==='/cancel'){const s=await tgSession(chatId);if(s)await tgRemoveFiles(s.data||{});await tgSaveSession(chatId,user,'AWAITING_CONTACT',{});return tgSend(chatId,'ØªÙ… Ø¥Ù„ØºØ§Ø¡ Ø§Ù„Ø·Ù„Ø¨ Ø§Ù„Ø­Ø§Ù„ÙŠ. Ø£Ø±Ø³Ù„ /print Ù„Ø¨Ø¯Ø¡ Ø·Ù„Ø¨ Ø¬Ø¯ÙŠØ¯.');}
  if(text==='/status'){const r=await pool.query('select file_id,status,original_name,estimated_price_iqd,created_at from student_print_files where telegram_chat_id=$1 order by created_at desc limit 5',[chatId]);return tgSend(chatId,r.rowCount?r.rows.map(x=>`#${x.file_id} â€” ${x.original_name} â€” ${x.status} â€” ${x.estimated_price_iqd} Ø¯.Ø¹`).join('\n'):'Ù„Ø§ ØªÙˆØ¬Ø¯ Ø·Ù„Ø¨Ø§Øª Ø³Ø§Ø¨Ù‚Ø©.');}
  let s=await tgSession(chatId);if(!s){await tgSaveSession(chatId,user,'AWAITING_CONTACT',{});return tgSend(chatId,'Ø§Ø¶ØºØ· Start Ø£Ùˆ Ø£Ø±Ø³Ù„ /print Ù„Ø¨Ø¯Ø¡ Ø·Ù„Ø¨ Ø·Ø¨Ø§Ø¹Ø©.');}
  const d=s.data||{};
  if(['AWAITING_CONTACT','AWAITING_NAME','AWAITING_PHONE'].includes(s.state)&&text){
    if(/^\+?\d[\d\s-]{6,18}$/.test(text))d.phone=text.slice(0,30);else d.studentName=text.slice(0,150);
    await tgSaveSession(chatId,user,'AWAITING_FILE',d);
    return tgSend(chatId,'Ø£Ø±Ø³Ù„ Ø§Ù„Ø¢Ù† Ù…Ù„Ù PDF Ø£Ùˆ Word Ø£Ùˆ ØµÙˆØ±Ø© Ù„Ù„Ø·Ø¨Ø§Ø¹Ø©.\nÙ„Ù„Ù…Ù„ÙØ§Øª Ø§Ù„Ø£ÙƒØ¨Ø± Ù…Ù† 20MB Ø§Ø³ØªØ®Ø¯Ù… Ø±Ø§Ø¨Ø· Ø§Ù„Ø±ÙØ¹:\n'+`${APP_BASE_URL}/upload.html`);
  }
  if(s.state==='AWAITING_COPIES'&&text){const copies=Math.min(100,Math.max(1,Number(text)));if(!Number.isInteger(copies))return tgSend(chatId,'Ø§ÙƒØªØ¨ Ø¹Ø¯Ø¯ Ø§Ù„Ù†Ø³Ø® Ø±Ù‚Ù…Ø§Ù‹ ØµØ­ÙŠØ­Ø§Ù‹.');if(Number(d.pageCount||1)*copies>100)return tgSend(chatId,'Ø¥Ø¬Ù…Ø§Ù„ÙŠ Ø§Ù„ØµÙØ­Ø§Øª ÙŠØªØ¬Ø§ÙˆØ² 100. Ù‚Ù„Ù„ Ø¹Ø¯Ø¯ Ø§Ù„Ù†Ø³Ø®.');d.copies=copies;d.price=tgPrice(d.pageCount,copies,d.colorMode,d.paperSize,d.duplexMode);await tgSaveSession(chatId,user,'AWAITING_CONFIRM',d);return tgSend(chatId,tgSummary(d),tgButtons([[{text:'âœ… ØªØ£ÙƒÙŠØ¯ Ø§Ù„Ø·Ù„Ø¨',callback_data:'confirm:yes'},{text:'âŒ Ø¥Ù„ØºØ§Ø¡',callback_data:'confirm:no'}]]));}
  return tgSend(chatId,'Ø£ÙƒÙ…Ù„ Ø§Ù„Ø®Ø·ÙˆØ© Ø§Ù„Ù…Ø·Ù„ÙˆØ¨Ø© Ø£Ùˆ Ø£Ø±Ø³Ù„ /cancel Ø«Ù… /print Ù„Ù„Ø¨Ø¯Ø¡ Ù…Ù† Ø¬Ø¯ÙŠØ¯.');
}
async function handleTelegramCallback(q){
  const chatId=q.message.chat.id,user=q.from,s=await tgSession(chatId);await telegramApi('answerCallbackQuery',{callback_query_id:q.id});if(!s)return tgSend(chatId,'Ø§Ù†ØªÙ‡Øª Ø§Ù„Ø¬Ù„Ø³Ø©. Ø£Ø±Ø³Ù„ /print Ù„Ù„Ø¨Ø¯Ø¡ Ù…Ù† Ø¬Ø¯ÙŠØ¯.');const d=s.data||{},[kind,value]=String(q.data||'').split(':');
  if(kind==='files'&&value==='clear'){await tgRemoveFiles(d);d.files=[];await tgSaveSession(chatId,user,'AWAITING_FILE',d);return tgSend(chatId,'ØªÙ… Ù…Ø³Ø­ Ø§Ù„Ù…Ø¬Ù…ÙˆØ¹Ø©. Ø£Ø±Ø³Ù„ Ø§Ù„ØµÙˆØ± Ø£Ùˆ Ø§Ù„Ù…Ù„ÙØ§Øª Ø§Ù„Ø¬Ø¯ÙŠØ¯Ø©.');}
  if(kind==='files'&&value==='done'&&s.state==='AWAITING_FILE'){if(!tgFiles(d).length)return tgSend(chatId,'Ø£Ø±Ø³Ù„ Ù…Ù„ÙØ§Ù‹ ÙˆØ§Ø­Ø¯Ø§Ù‹ Ø¹Ù„Ù‰ Ø§Ù„Ø£Ù‚Ù„ Ø£ÙˆÙ„Ø§Ù‹.');await tgSaveSession(chatId,user,'AWAITING_COLOR',d);return tgSend(chatId,'Ø§Ø®ØªØ± Ù†ÙˆØ¹ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ù„Ù„Ù…Ø¬Ù…ÙˆØ¹Ø© ÙƒÙ„Ù‡Ø§:',tgButtons([[{text:'âš« Ø£Ø³ÙˆØ¯ ÙˆØ£Ø¨ÙŠØ¶',callback_data:'color:BW'},{text:'ðŸŒˆ Ù…Ù„ÙˆÙ†',callback_data:'color:COLOR'}]]));}
  if(kind==='color'&&s.state==='AWAITING_COLOR'){d.colorMode=value==='COLOR'?'COLOR':'BW';d.copies=1;d.paperSize='A4';d.duplexMode='SIMPLEX';const pages=tgFiles(d).reduce((n,x)=>n+Math.max(1,Number(x.pageCount||1)),0);d.price=tgPrice(pages,1,d.colorMode,'A4','SIMPLEX');await tgSaveSession(chatId,user,'AWAITING_CONFIRM',d);return tgSend(chatId,tgSummary(d),tgButtons([[{text:'âœ… ØªØ£ÙƒÙŠØ¯ Ø§Ù„Ù…Ø¬Ù…ÙˆØ¹Ø©',callback_data:'confirm:yes'},{text:'âŒ Ø¥Ù„ØºØ§Ø¡',callback_data:'confirm:no'}]]));}
  if(kind==='paper'&&s.state==='AWAITING_PAPER'){d.paperSize=value==='A3'?'A3':'A4';await tgSaveSession(chatId,user,'AWAITING_DUPLEX',d);return tgSend(chatId,'Ø§Ø®ØªØ± Ø·Ø±ÙŠÙ‚Ø© Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©:',tgButtons([[{text:'ÙˆØ¬Ù‡ ÙˆØ§Ø­Ø¯',callback_data:'duplex:SIMPLEX'},{text:'ÙˆØ¬Ù‡ÙŠÙ†',callback_data:'duplex:DUPLEX_LONG'}]]));}
  if(kind==='duplex'&&s.state==='AWAITING_DUPLEX'){d.duplexMode=value==='DUPLEX_LONG'?'DUPLEX_LONG':'SIMPLEX';await tgSaveSession(chatId,user,'AWAITING_COPIES',d);return tgSend(chatId,'Ø§ÙƒØªØ¨ Ø¹Ø¯Ø¯ Ø§Ù„Ù†Ø³Ø® Ø§Ù„Ù…Ø·Ù„ÙˆØ¨Ø©. Ø§Ù„Ø­Ø¯ Ø§Ù„Ø£Ø¹Ù„Ù‰ Ù„Ø¥Ø¬Ù…Ø§Ù„ÙŠ Ø§Ù„ØµÙØ­Ø§Øª 100.');}
  if(kind==='confirm'&&s.state==='AWAITING_CONFIRM'){
    if(value!=='yes'){await tgRemoveFiles(d);await tgSaveSession(chatId,user,'AWAITING_CONTACT',{});return tgSend(chatId,'ØªÙ… Ø¥Ù„ØºØ§Ø¡ Ø§Ù„Ø·Ù„Ø¨. Ø£Ø±Ø³Ù„ /print Ù„Ø¨Ø¯Ø¡ Ø·Ù„Ø¨ Ø¬Ø¯ÙŠØ¯.');}
    const files=tgFiles(d);if(!files.length)return tgSend(chatId,'Ø§Ù„Ù…Ø¬Ù…ÙˆØ¹Ø© ÙØ§Ø±ØºØ©. Ø£Ø±Ø³Ù„ /print Ù„Ù„Ø¨Ø¯Ø¡ Ù…Ù† Ø¬Ø¯ÙŠØ¯.');const batchId=crypto.randomUUID(),client=await pool.connect(),ids=[];try{await client.query('begin');for(let i=0;i<files.length;i++){const f=files[i],r=await client.query(`insert into student_print_files(original_name,file_path,storage_path,print_type,copies,color_mode,paper_size,duplex_mode,student_name,phone,notes,page_count,telegram_chat_id,telegram_user_id,estimated_price_iqd,payment_status,telegram_request_key,source_type,batch_id,batch_position,batch_size) values($1,$2,$3,'DOCUMENT',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'UNPAID',$15,'TELEGRAM',$16,$17,$18) on conflict(telegram_request_key) where telegram_request_key is not null do update set telegram_request_key=excluded.telegram_request_key returning file_id`,[f.originalName,f.url,f.storagePath,d.copies,d.colorMode,d.paperSize,d.duplexMode,d.studentName,d.phone,`Ù…Ø¬Ù…ÙˆØ¹Ø© Telegram â€” ${files.length} Ù…Ù„ÙØ§Øª`,f.pageCount,chatId,user.id,Math.ceil(Number(d.price||0)/files.length),`${d.requestKey||chatId}-${i+1}`,batchId,i+1,files.length]);ids.push(r.rows[0].file_id);}await client.query('commit');}catch(e){await client.query('rollback');throw e;}finally{client.release();}await tgSaveSession(chatId,user,'COMPLETED',{});return tgSend(chatId,`âœ… ØªÙ… ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ù…Ø¬Ù…ÙˆØ¹Ø© ÙƒØ§Ù…Ù„Ø© (${ids.length} Ù…Ù„ÙØ§Øª)\nØ£Ø±Ù‚Ø§Ù… Ø§Ù„Ø·Ù„Ø¨Ø§Øª: ${ids.map(x=>'#'+x).join('ØŒ ')}\nØ§Ù„Ø³Ø¹Ø± Ø§Ù„ØªÙ‚Ø¯ÙŠØ±ÙŠ Ù„Ù„Ù…Ø¬Ù…ÙˆØ¹Ø©: ${Number(d.price).toLocaleString('ar-IQ')} Ø¯ÙŠÙ†Ø§Ø±\nÙŠÙ…ÙƒÙ†Ùƒ Ù…ØªØ§Ø¨Ø¹Ø© Ø§Ù„Ø­Ø§Ù„Ø© Ø¨ÙˆØ§Ø³Ø·Ø© /status`);
  }
}
app.post('/api/telegram/webhook',async(req,res)=>{
  if(!TELEGRAM_BOT_TOKEN||!pool)return res.sendStatus(503);
  const supplied=Buffer.from(String(req.headers['x-telegram-bot-api-secret-token']||''));
  const expected=Buffer.from(TELEGRAM_WEBHOOK_SECRET);
  if(supplied.length!==expected.length||!crypto.timingSafeEqual(supplied,expected))return res.sendStatus(401);
  const message=req.body?.message;
  if(message?.chat?.type==='private'&&(message.document?.file_id||message.photo?.at(-1)?.file_id)){
    try{await handleTelegramMessage(message);return res.sendStatus(200);}
    catch{console.error('Telegram print intake failed');return res.sendStatus(503);}
  }
  res.sendStatus(200);
  Promise.resolve(req.body.callback_query?handleTelegramCallback(req.body.callback_query):req.body.message?handleTelegramMessage(req.body.message):null).catch(e=>console.error('Telegram update failed:',e.message));
});
app.get('/api/telegram/status',(_req,res)=>res.json({success:true,configured:Boolean(TELEGRAM_BOT_TOKEN),username:'EngineeringLibraryPrintBot'}));

function whatsappConfigured(){
  return Boolean(WHATSAPP_ACCESS_TOKEN&&WHATSAPP_VERIFY_TOKEN&&META_APP_SECRET);
}
function whatsappSignatureValid(req){
  const supplied=String(req.headers['x-hub-signature-256']||'');
  if(!META_APP_SECRET||!req.rawBody?.length||!supplied.startsWith('sha256='))return false;
  const expected=`sha256=${crypto.createHmac('sha256',META_APP_SECRET).update(req.rawBody).digest('hex')}`;
  return supplied.length===expected.length&&crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected));
}
async function whatsappGraph(pathname,options={}){
  if(!WHATSAPP_ACCESS_TOKEN)throw new Error('WhatsApp access token is not configured');
  const response=await fetch(`https://graph.facebook.com/${WHATSAPP_API_VERSION}/${pathname}`,{
    ...options,
    headers:{authorization:`Bearer ${WHATSAPP_ACCESS_TOKEN}`,...(options.headers||{})}
  });
  if(!response.ok)throw new Error(`WhatsApp API failed (${response.status}): ${await response.text()}`);
  const type=String(response.headers.get('content-type')||'');
  return type.includes('application/json')?response.json():response;
}
async function whatsappSendText(phoneNumberId,to,body){
  if(!phoneNumberId||!to||!body)return;
  await whatsappGraph(`${phoneNumberId}/messages`,{
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to,type:'text',text:{preview_url:false,body}})
  });
}
function validWhatsAppStudentName(value=''){
  const name=String(value).replace(/^\s*(?:اسمي|الاسم)\s*[:：-]?\s*/i,'').replace(/\s+/g,' ').trim();
  if(name.length<5||name.length>150||!/[\p{L}]/u.test(name)||/^\+?\d+$/.test(name))return '';
  return name;
}
async function whatsappStudent(phone){
  const result=await pool.query('select student_name from whatsapp_students where phone=$1 limit 1',[phone]);
  return result.rows[0]?.student_name||'';
}
async function saveWhatsAppStudent(phone,studentName,profileName=''){
  await pool.query(`insert into whatsapp_students(phone,student_name,profile_name,updated_at)
    values($1,$2,$3,now())
    on conflict(phone) do update set student_name=excluded.student_name,
      profile_name=excluded.profile_name,updated_at=now()`,[phone,studentName,profileName]);
  await pool.query(`update student_print_files set student_name=$1
    where phone=$2 and source_type='WHATSAPP'`,[studentName,phone]);
}
function printUploadHelp(limit,allowPortal=false){
  const portal=allowPortal&&APP_BASE_URL&&MAX_UPLOAD_MB>limit?` إذا كان ضمن حد رفع الموقع، جرّب ${APP_BASE_URL}/upload.html.`:'';
  return `حجم الملف يتجاوز حد الاستقبال (${limit} ميغابايت).${portal} صغّر الملف أو قسّم العرض إلى أجزاء PDF.`;
}
function extensionForMime(mime=''){
  const map={
    'application/pdf':'.pdf','application/msword':'.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'.docx',
    'application/vnd.ms-powerpoint':'.ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx',
    'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp',
    'image/heic':'.heic','image/heif':'.heif'
  };
  return map[String(mime).toLowerCase().split(';')[0]]||'';
}
async function whatsappDownloadMedia(message){
  const kind=message.type,media=message[kind]||{},mediaId=String(media.id||'');
  if(!['image','document'].includes(kind)||!mediaId)throw new Error('Unsupported WhatsApp message type');
  const meta=await whatsappGraph(mediaId);
  const declaredSize=Number(meta.file_size||0);
  if(declaredSize>MAX_UPLOAD_MB*1024*1024)throw Object.assign(new Error('WhatsApp file exceeds configured limit'),{reply:printUploadHelp(MAX_UPLOAD_MB)});
  const response=await fetch(meta.url,{headers:{authorization:`Bearer ${WHATSAPP_ACCESS_TOKEN}`}});
  if(!response.ok)throw new Error(`WhatsApp media download failed (${response.status})`);
  const buffer=Buffer.from(await response.arrayBuffer());
  if(buffer.length>MAX_UPLOAD_MB*1024*1024)throw Object.assign(new Error('WhatsApp file exceeds configured limit'),{reply:printUploadHelp(MAX_UPLOAD_MB)});
  if(!buffer.length)throw new Error('WhatsApp file is empty');
  const mime=String(meta.mime_type||media.mime_type||response.headers.get('content-type')||'application/octet-stream').split(';')[0];
  let originalName=kind==='document'?String(media.filename||'').trim():'';
  const inferredExt=extensionForMime(mime)||extensionForMime(media.mime_type);
  if(!originalName)originalName=`whatsapp-${message.id||Date.now()}${inferredExt||(kind==='image'?'.jpg':'')}`;
  else if(!path.extname(originalName)&&inferredExt)originalName+=inferredExt;
  const ext=path.extname(originalName).toLowerCase();
  const allowed=['.pdf','.doc','.docx','.ppt','.pptx','.jpg','.jpeg','.png','.webp','.heic','.heif'];
  if(!allowed.includes(ext))throw Object.assign(new Error('نوع ملف واتساب غير مدعوم'),{reply:'هذا النوع غير مدعوم. أرسل PDF أو Word أو PowerPoint (.ppt أو .pptx) أو صورة.'});
  return normalizeUploadName({originalname:originalName,mimetype:mime,buffer});
}
async function handleWhatsAppMessage(message,contact,phoneNumberId){
  if(!message?.id||!message?.from)return;
  const sender=String(message.from),phone=`+${sender}`;
  const profileName=String(contact?.profile?.name||'').trim().slice(0,150);
  const registeredName=await whatsappStudent(phone);
  if(message.type==='text'){
    const name=validWhatsAppStudentName(message.text?.body||'');
    if(name)await saveWhatsAppStudent(phone,name,profileName);
    return;
  }
  if(!['image','document'].includes(message.type))return;
  const requestKey=`whatsapp:${message.id}`;
  const exists=await pool.query('select file_id from student_print_files where telegram_request_key=$1 limit 1',[requestKey]);
  if(exists.rowCount)return;
  const file=await whatsappDownloadMedia(message);
  const stored=await storeFile(file,'whatsapp-print-orders');
  const pages=estimatePageCount(file)||1;
  const caption=String(message[message.type]?.caption||'').trim().slice(0,500);
  try{
    const inserted=await pool.query(`insert into student_print_files(
      original_name,file_path,storage_path,print_type,copies,color_mode,student_name,phone,notes,page_count,
      estimated_price_iqd,payment_status,telegram_request_key,source_type
    ) values($1,$2,$3,'DOCUMENT',1,'BW',$4,$5,$6,$7,$8,'UNPAID',$9,'WHATSAPP')
    on conflict(telegram_request_key) where telegram_request_key is not null do nothing returning file_id`,[
      file.originalname,stored.url,stored.storagePath,registeredName||profileName||`WhatsApp ${sender}`,phone,
      caption?`وارد من واتساب — ${caption}`:'وارد من واتساب',pages,tgPrice(pages,1,'BW','A4','SIMPLEX'),requestKey
    ]);
    if(!inserted.rowCount){await removeStored(stored.storagePath,stored.url);return;}
  }catch(e){
    await removeStored(stored.storagePath,stored.url).catch(()=>{});
    throw e;
  }
}
async function handleWhatsAppWebhook(body){
  if(body?.object!=='whatsapp_business_account'||!pool)return;
  for(const entry of body.entry||[]){
    for(const change of entry.changes||[]){
      const value=change.value||{},phoneNumberId=value.metadata?.phone_number_id;
      const contacts=new Map((value.contacts||[]).map(x=>[String(x.wa_id||''),x]));
      for(const message of value.messages||[]){
        try{await handleWhatsAppMessage(message,contacts.get(String(message.from))||value.contacts?.[0],phoneNumberId);}
        catch(e){
          console.error('WhatsApp message failed:',message?.id,e.message);
          try{await whatsappSendText(phoneNumberId,String(message?.from||''),e.reply||'تعذر استلام الملف حاليًا. يرجى المحاولة مرة أخرى أو استخدام صفحة رفع الملفات في تطبيق المكتبة.');}catch{}
        }
      }
    }
  }
}
app.get('/api/whatsapp/webhook',(req,res)=>{
  if(!WHATSAPP_VERIFY_TOKEN)return res.sendStatus(503);
  const mode=String(req.query['hub.mode']||''),token=String(req.query['hub.verify_token']||''),challenge=String(req.query['hub.challenge']||'');
  if(mode==='subscribe'&&token.length===WHATSAPP_VERIFY_TOKEN.length&&crypto.timingSafeEqual(Buffer.from(token),Buffer.from(WHATSAPP_VERIFY_TOKEN)))return res.status(200).send(challenge);
  res.sendStatus(403);
});
app.post('/api/whatsapp/webhook',(req,res)=>{
  console.log('WhatsApp webhook received:', {
    object:req.body?.object||'unknown',
    entries:Array.isArray(req.body?.entry)?req.body.entry.length:0,
    hasSignature:Boolean(req.headers['x-hub-signature-256'])
  });

  if(!whatsappConfigured()){
    console.error('WhatsApp webhook rejected: configuration incomplete');
    return res.sendStatus(503);
  }

  if(!whatsappSignatureValid(req)){
    console.error('WhatsApp webhook rejected: invalid Meta signature');
    return res.sendStatus(401);
  }

  console.log('WhatsApp webhook signature accepted');
  res.sendStatus(200);
  Promise.resolve(handleWhatsAppWebhook(req.body))
    .catch(e=>console.error('WhatsApp webhook failed:',e.message));
});
app.get('/api/whatsapp/status',(_req,res)=>res.json({success:true,configured:whatsappConfigured(),webhook:`${APP_BASE_URL}/api/whatsapp/webhook`}));

app.get('/api/health', async (_req,res) => {
  if (!pool) return res.json({ success:true, database:false, mode:'setup-required' });
  try { await pool.query('select 1'); res.json({success:true,database:true,storage:Boolean(SUPABASE_URL && SERVICE_KEY)}); }
  catch(e){ res.status(503).json({success:false,database:false,error:e.message}); }
});
app.get('/api/get-qr-url', (req,res) => res.json({success:true,url:`${req.protocol}://${req.get('host')}/students.html`}));

app.post('/api/admin/verify-pin', async (req,res) => {
  if (!configured(res)) return;
  if (!process.env.ADMIN_SETUP_PIN || req.body.pin !== process.env.ADMIN_SETUP_PIN) return res.status(401).json({success:false,error:'Ø±Ù…Ø² Ø§Ù„Ù…Ø¯ÙŠØ± ØºÙŠØ± ØµØ­ÙŠØ­'});
  let result = await pool.query("select * from users where role='ADMIN' and is_active=true order by user_id limit 1");
  if (!result.rowCount) {
    const hash = await bcrypt.hash(crypto.randomBytes(18).toString('hex'),10);
    result = await pool.query("insert into users(full_name,username,password_hash,role) values('Ù…Ø¯ÙŠØ± Ø§Ù„Ù†Ø¸Ø§Ù…','admin-initial',$1,'ADMIN') returning *",[hash]);
  }
  res.json({success:true,token:sign(result.rows[0]),name:result.rows[0].full_name,role:'ADMIN'});
});

app.post('/api/auth/login', async (req,res) => {
  if (!configured(res)) return;
  const { username,password } = req.body;
  const result = await pool.query('select * from users where username=$1 and is_active=true',[String(username||'').trim()]);
  if (!result.rowCount || !(await bcrypt.compare(String(password||''),result.rows[0].password_hash))) return res.status(401).json({success:false,error:'Ø§Ø³Ù… Ø§Ù„Ù…Ø³ØªØ®Ø¯Ù… Ø£Ùˆ ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});
  const user=result.rows[0];
  res.json({success:true,token:sign(user),name:user.full_name,role:user.role,userId:user.user_id,attendanceId:null,message:'ØªÙ… Ø¯Ø®ÙˆÙ„ Ø§Ù„Ø­Ø³Ø§Ø¨. Ø³Ø¬Ù‘Ù„ Ø­Ø¶ÙˆØ± Ø§Ù„Ø¯ÙˆØ§Ù… Ù…Ù† Ø¯Ø§Ø®Ù„ ÙØ±Ø¹ Ø§Ù„Ù…ÙƒØªØ¨Ø©.'});
});
app.get('/api/admin/session',auth,admin,(req,res)=>res.json({success:true,role:req.user.role,name:req.user.name}));
app.post('/api/auth/logout',auth,async(_req,res)=>res.json({success:true,message:'ØªÙ… ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ø®Ø±ÙˆØ¬ Ù…Ù† Ø§Ù„Ø­Ø³Ø§Ø¨ ÙÙ‚Ø·. Ø§Ù„Ø­Ø¶ÙˆØ± ÙˆØ§Ù„Ø§Ù†ØµØ±Ø§Ù Ù…Ø³ØªÙ‚Ù„Ø§Ù†.'}));

app.post('/api/admin/create-employee', auth, admin, async (req,res) => {
  const { phone,password,fullName,role='STAFF',departmentCode=null }=req.body;
  if (!phone || !password || !fullName) return res.status(400).json({success:false,error:'Ø¬Ù…ÙŠØ¹ Ø§Ù„Ø­Ù‚ÙˆÙ„ Ù…Ø·Ù„ÙˆØ¨Ø©'});
  if(String(password).length<6)return res.status(400).json({success:false,error:'ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± ÙŠØ¬Ø¨ Ø£Ù„Ø§ ØªÙ‚Ù„ Ø¹Ù† 6 Ø£Ø­Ø±Ù'});
  const hash=await bcrypt.hash(password,10);
  const safeRole=['STAFF','TYPIST','ACCOUNTANT','ADMIN','TEACHER'].includes(role)?role:'STAFF';
  if(safeRole==='TEACHER'&&!departmentCode)return res.status(400).json({success:false,error:'Ø§Ø®ØªØ± Ù‚Ø³Ù… Ø§Ù„ØªØ¯Ø±ÙŠØ³ÙŠ'});
  try { const r=await pool.query('insert into users(full_name,username,password_hash,role,department_code) values($1,$2,$3,$4,$5) returning user_id,full_name,username,role,department_code',[fullName,phone,hash,safeRole,safeRole==='TEACHER'?departmentCode:null]); res.json({success:true,user:r.rows[0]}); }
  catch(e){ res.status(400).json({success:false,error:e.code==='23505'?'Ø§Ø³Ù… Ø§Ù„Ù…Ø³ØªØ®Ø¯Ù… Ù…ÙˆØ¬ÙˆØ¯ Ù…Ø³Ø¨Ù‚Ø§Ù‹':e.message}); }
});
app.get('/api/admin/employees',auth,admin,async(_req,res)=>{const r=await pool.query("select u.user_id,u.full_name,u.username,u.role,u.department_code,d.name department_name,u.is_active,u.hourly_rate,u.overtime_hourly_rate,u.created_at from users u left join departments d on d.code=u.department_code order by u.created_at desc");res.json({success:true,employees:r.rows});});
app.patch('/api/admin/employees/:id/password',auth,admin,async(req,res)=>{const password=String(req.body.password||'');if(password.length<6)return res.status(400).json({success:false,error:'ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± ÙŠØ¬Ø¨ Ø£Ù„Ø§ ØªÙ‚Ù„ Ø¹Ù† 6 Ø£Ø­Ø±Ù'});const hash=await bcrypt.hash(password,10);const r=await pool.query('update users set password_hash=$1 where user_id=$2 returning user_id,full_name',[hash,req.params.id]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…ÙˆØ¸Ù ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});res.json({success:true,employee:r.rows[0]});});
app.patch('/api/admin/employees/:id/rates',auth,admin,async(req,res)=>{const normal=Number(req.body.hourlyRate),overtime=Number(req.body.overtimeHourlyRate);if(!Number.isFinite(normal)||normal<0||!Number.isFinite(overtime)||overtime<0)return res.status(400).json({success:false,error:'Ø£Ø³Ø¹Ø§Ø± Ø§Ù„Ø³Ø§Ø¹Ø§Øª ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});const r=await pool.query('update users set hourly_rate=$1,overtime_hourly_rate=$2 where user_id=$3 returning user_id,full_name,hourly_rate,overtime_hourly_rate',[normal,overtime,req.params.id]);res.json({success:Boolean(r.rowCount),employee:r.rows[0]});});
app.patch('/api/admin/employees/:id/status',auth,admin,async(req,res)=>{const id=Number(req.params.id),isActive=Boolean(req.body.isActive);if(id===Number(req.user.userId))return res.status(400).json({success:false,error:'Ù„Ø§ ÙŠÙ…ÙƒÙ†Ùƒ ØªØ¹Ø·ÙŠÙ„ Ø­Ø³Ø§Ø¨ Ø§Ù„Ù…Ø¯ÙŠØ± Ø§Ù„Ø°ÙŠ ØªØ³ØªØ®Ø¯Ù…Ù‡ Ø§Ù„Ø¢Ù†'});const r=await pool.query("update users set is_active=$1 where user_id=$2 and role<>'ADMIN' returning user_id,full_name,is_active",[isActive,id]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…ÙˆØ¸Ù ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯ Ø£Ùˆ Ø§Ù„Ø­Ø³Ø§Ø¨ Ø­Ø³Ø§Ø¨ Ù…Ø¯ÙŠØ±'});res.json({success:true,employee:r.rows[0]});});
app.post('/api/auth/change-password',auth,async(req,res)=>{const current=String(req.body.currentPassword||''),next=String(req.body.newPassword||'');if(next.length<6)return res.status(400).json({success:false,error:'ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± Ø§Ù„Ø¬Ø¯ÙŠØ¯Ø© ÙŠØ¬Ø¨ Ø£Ù„Ø§ ØªÙ‚Ù„ Ø¹Ù† 6 Ø£Ø­Ø±Ù'});if(current===next)return res.status(400).json({success:false,error:'Ø§Ø®ØªØ± ÙƒÙ„Ù…Ø© Ù…Ø±ÙˆØ± Ø¬Ø¯ÙŠØ¯Ø© Ù…Ø®ØªÙ„ÙØ©'});const r=await pool.query('select password_hash from users where user_id=$1 and is_active=true',[req.user.userId]);if(!r.rowCount||!(await bcrypt.compare(current,r.rows[0].password_hash)))return res.status(401).json({success:false,error:'ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± Ø§Ù„Ø­Ø§Ù„ÙŠØ© ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});const hash=await bcrypt.hash(next,10);await pool.query('update users set password_hash=$1 where user_id=$2',[hash,req.user.userId]);res.json({success:true,message:'ØªÙ… ØªØºÙŠÙŠØ± ÙƒÙ„Ù…Ø© Ø§Ù„Ù…Ø±ÙˆØ± Ø¨Ù†Ø¬Ø§Ø­'});});
app.post('/api/admin/set-location',auth,admin,async(req,res)=>{ await pool.query("insert into settings(setting_key,setting_value) values('library_location',$1::jsonb) on conflict(setting_key) do update set setting_value=excluded.setting_value,updated_at=now()",[JSON.stringify({lat:req.body.lat,lng:req.body.lng,radiusMeters:req.body.radiusMeters||50})]);res.json({success:true}); });
app.post('/api/admin/upload-template',auth,admin,upload.fields([{name:'univLogo',maxCount:1},{name:'collegeLogo',maxCount:1},{name:'background',maxCount:1}]),async(req,res)=>{ const out={}; for(const [field,items] of Object.entries(req.files||{})){out[field]=await storeFile(items[0],'templates');} res.json({success:true,univUrl:out.univLogo?.url,collegeUrl:out.collegeLogo?.url,backgroundUrl:out.background?.url}); });

app.get('/api/departments', async (_req,res) => { if(!configured(res))return; const r=await pool.query('select * from departments where is_active=true order by sort_order,name'); res.json(r.rows); });
app.post('/api/admin/departments',auth,admin,async(req,res)=>{ const {code,name,icon,sortOrder}=req.body; const r=await pool.query('insert into departments(code,name,icon,sort_order) values($1,$2,$3,$4) returning *',[code,name,icon||'fa-graduation-cap',Number(sortOrder||0)]); res.json({success:true,department:r.rows[0]}); });
app.post('/api/admin/departments/:code/image',auth,admin,upload.single('image'),async(req,res)=>{if(!req.file||!String(req.file.mimetype).startsWith('image/'))return res.status(400).json({success:false,error:'Ø§Ø®ØªØ± ØµÙˆØ±Ø© ØµØ§Ù„Ø­Ø©'});const old=await pool.query('select image_url from departments where code=$1',[req.params.code]);if(!old.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù‚Ø³Ù… ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});const stored=await storeFile(req.file,'department-images');const r=await pool.query('update departments set image_url=$1 where code=$2 returning code,name,image_url',[stored.url,req.params.code]);res.json({success:true,department:r.rows[0]});});
app.delete('/api/admin/departments/:code',auth,admin,async(req,res)=>{const client=await pool.connect();try{await client.query('begin');const found=await client.query('select code,name from departments where code=$1 for update',[req.params.code]);if(!found.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ø§Ù„Ù‚Ø³Ù… ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});}const used=await client.query('select (select count(*) from study_materials where department_code=$1)+(select count(*) from users where department_code=$1) uses',[req.params.code]);const archived=Number(used.rows[0].uses)>0;if(archived)await client.query('update departments set is_active=false where code=$1',[req.params.code]);else await client.query('delete from departments where code=$1',[req.params.code]);await client.query('commit');res.json({success:true,department:found.rows[0],archived,message:archived?'ØªÙ… Ø¥Ø®ÙØ§Ø¡ Ø§Ù„Ù‚Ø³Ù… Ù…Ø¹ Ø§Ù„Ø§Ø­ØªÙØ§Ø¸ Ø¨Ù…Ù„ÙØ§ØªÙ‡ Ø§Ù„Ø³Ø§Ø¨Ù‚Ø©':'ØªÙ… Ø­Ø°Ù Ø§Ù„Ù‚Ø³Ù… Ù†Ù‡Ø§Ø¦ÙŠØ§Ù‹'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.get('/api/stages',async(_req,res)=>{ if(!configured(res))return; const r=await pool.query('select * from stages where is_active=true order by sort_order'); res.json(r.rows); });
app.post('/api/admin/stages',auth,admin,async(req,res)=>{ const {code,name,sortOrder}=req.body; const r=await pool.query('insert into stages(code,name,sort_order) values($1,$2,$3) returning *',[code,name,Number(sortOrder||0)]); res.json({success:true,stage:r.rows[0]}); });
app.delete('/api/admin/stages/:code',auth,admin,async(req,res)=>{const client=await pool.connect();try{await client.query('begin');const found=await client.query('select code,name from stages where code=$1 for update',[req.params.code]);if(!found.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ø±Ø­Ù„Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});}const used=await client.query('select count(*) uses from study_materials where stage_code=$1',[req.params.code]);const archived=Number(used.rows[0].uses)>0;if(archived)await client.query('update stages set is_active=false where code=$1',[req.params.code]);else await client.query('delete from stages where code=$1',[req.params.code]);await client.query('commit');res.json({success:true,stage:found.rows[0],archived,message:archived?'ØªÙ… Ø¥Ø®ÙØ§Ø¡ Ø§Ù„Ù…Ø±Ø­Ù„Ø© Ù…Ø¹ Ø§Ù„Ø§Ø­ØªÙØ§Ø¸ Ø¨Ø§Ù„Ù…Ù„Ø§Ø²Ù… Ø§Ù„Ø³Ø§Ø¨Ù‚Ø©':'ØªÙ… Ø­Ø°Ù Ø§Ù„Ù…Ø±Ø­Ù„Ø© Ù†Ù‡Ø§Ø¦ÙŠØ§Ù‹'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});

app.post('/api/materials/upload',auth,upload.single('file'),async(req,res)=>{
  if(!req.file)return res.status(400).json({success:false,message:'ÙŠØ±Ø¬Ù‰ Ø§Ø®ØªÙŠØ§Ø± PDF Ø£Ùˆ Word Ø£Ùˆ ØµÙˆØ±Ø©'});
  if(String(req.file.mimetype).startsWith('audio/'))return res.status(400).json({success:false,message:'Ø§Ù„ØªØ³Ø¬ÙŠÙ„Ø§Øª Ø§Ù„ØµÙˆØªÙŠØ© Ù…Ø®ØµØµØ© Ù„Ù„Ø¯Ø±Ø¯Ø´Ø© ÙÙ‚Ø·'});
  let {title,doctorName,department,stage}=req.body;
  if(req.user.role==='TEACHER'){
    const teacher=await pool.query('select full_name,department_code from users where user_id=$1',[req.user.userId]);
    if(!teacher.rowCount||!teacher.rows[0].department_code)return res.status(403).json({success:false,message:'Ù„Ù… ÙŠØ­Ø¯Ø¯ Ø§Ù„Ù…Ø¯ÙŠØ± Ù‚Ø³Ù… Ø­Ø³Ø§Ø¨ Ø§Ù„ØªØ¯Ø±ÙŠØ³ÙŠ'});
    department=teacher.rows[0].department_code;
    doctorName=teacher.rows[0].full_name;
  }
  if(!department||!stage)return res.status(400).json({success:false,message:'Ø§Ù„Ù‚Ø³Ù… ÙˆØ§Ù„Ù…Ø±Ø­Ù„Ø© Ù…Ø·Ù„ÙˆØ¨Ø§Ù†'});
  const stored=await storeFile(req.file,'materials'),pageCount=estimatePageCount(req.file);
  const client=await pool.connect();
  try {await client.query('begin');await client.query('select pg_advisory_xact_lock(hashtext($1))',[`${department}:${stage}`]);const n=await client.query('select coalesce(max(material_number),0)+1 n from study_materials where department_code=$1 and stage_code=$2',[department,stage]);const r=await client.query('insert into study_materials(department_code,stage_code,subject_name,title,doctor_name,file_path,storage_path,uploaded_by,material_number,mime_type,file_size_bytes,page_count) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *',[department,stage,title||req.file.originalname,title||req.file.originalname,doctorName||'',stored.url,stored.storagePath,req.user.userId,n.rows[0].n,req.file.mimetype,req.file.size||req.file.buffer?.length||0,pageCount]);await client.query('commit');res.json({success:true,message:'ØªÙ… Ø±ÙØ¹ Ø§Ù„Ù…Ù„Ø²Ù…Ø© Ø¨Ù†Ø¬Ø§Ø­',material:r.rows[0]}); }
  catch(e){await client.query('rollback');await removeStored(stored.storagePath,stored.url);throw e;}finally{client.release();}
});
app.get('/api/materials/department/:deptId',async(req,res)=>{if(!configured(res))return;const values=[req.params.deptId];let sql='select material_id,material_number,department_code,stage_code,subject_name,title,doctor_name,file_path,mime_type,page_count,created_at from study_materials where department_code=$1';if(req.query.stage){values.push(req.query.stage);sql+=` and stage_code=$${values.length}`;}if(req.query.q){values.push(`%${String(req.query.q).trim()}%`);sql+=` and (title ilike $${values.length} or doctor_name ilike $${values.length} or subject_name ilike $${values.length})`;}sql+=req.query.sort==='oldest'?' order by created_at asc':' order by created_at desc';const r=await pool.query(sql,values);res.json(r.rows);});
app.get('/api/materials/recent',async(_req,res)=>{const r=await pool.query(`select m.material_id,m.material_number,m.title,m.doctor_name,m.department_code,m.stage_code,m.created_at,coalesce(d.name,m.department_code) department_name,coalesce(s.name,m.stage_code) stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code where m.created_at>=now()-interval '24 hours' order by m.created_at desc limit 30`);res.json({success:true,materials:r.rows});});
app.get('/api/materials/:id/preview-content',async(req,res)=>{const r=await pool.query('select file_path,mime_type from study_materials where material_id=$1',[req.params.id]);if(!r.rowCount)return res.sendStatus(404);const x=r.rows[0];try{const upstream=await fetch(x.file_path);if(!upstream.ok)return res.status(502).send('ØªØ¹Ø°Ø± Ø¬Ù„Ø¨ Ù…Ù„Ù Ø§Ù„Ù…Ø¹Ø§ÙŠÙ†Ø©');res.set('Content-Type',x.mime_type||upstream.headers.get('content-type')||'application/octet-stream');res.set('Cache-Control','public, max-age=3600');res.send(Buffer.from(await upstream.arrayBuffer()));}catch{return res.status(502).send('ØªØ¹Ø°Ø± Ø¬Ù„Ø¨ Ù…Ù„Ù Ø§Ù„Ù…Ø¹Ø§ÙŠÙ†Ø©')}});
app.patch('/api/materials/:id',auth,async(req,res)=>{const old=await pool.query('select * from study_materials where material_id=$1',[req.params.id]);if(!old.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const x=old.rows[0];if(req.user.role==='TEACHER'&&Number(x.uploaded_by)!==Number(req.user.userId))return res.status(403).json({success:false,error:'ÙŠÙ…ÙƒÙ†Ùƒ ØªØ¹Ø¯ÙŠÙ„ Ø£Ø³Ù…Ø§Ø¡ Ø§Ù„Ù…Ù„Ø§Ø²Ù… Ø§Ù„ØªÙŠ Ø±ÙØ¹ØªÙ‡Ø§ ÙÙ‚Ø·'});const teacher=req.user.role==='TEACHER',department=teacher?x.department_code:String(req.body.department||x.department_code),stage=teacher?x.stage_code:String(req.body.stage||x.stage_code),changed=department!==x.department_code||stage!==x.stage_code;const client=await pool.connect();try{await client.query('begin');let number=x.material_number;if(changed){await client.query('select pg_advisory_xact_lock(hashtext($1))',[`${department}:${stage}`]);const n=await client.query('select coalesce(max(material_number),0)+1 n from study_materials where department_code=$1 and stage_code=$2',[department,stage]);number=n.rows[0].n;}const r=await client.query('update study_materials set title=$1,subject_name=$1,doctor_name=$2,department_code=$3,stage_code=$4,material_number=$5,updated_by=$6,updated_at=now() where material_id=$7 returning *',[String(req.body.title||x.title).trim(),teacher?x.doctor_name:String(req.body.doctorName??x.doctor_name).trim(),department,stage,number,req.user.userId,req.params.id]);await client.query("insert into material_audit(material_id,action,old_values,new_values,changed_by) values($1,'UPDATE',$2,$3,$4)",[req.params.id,x,r.rows[0],req.user.userId]);await client.query('commit');res.json({success:true,material:r.rows[0]});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.get('/api/admin/materials',auth,admin,async(req,res)=>{
  if(!configured(res))return;
  const r=await pool.query(`
    select m.material_id,m.material_number,m.title,m.doctor_name,m.department_code,m.stage_code,m.created_at,m.file_path,m.mime_type,m.file_size_bytes,
           coalesce(d.name,m.department_code) department_name,
           coalesce(s.name,m.stage_code) stage_name
    from study_materials m
    left join departments d on d.code=m.department_code
    left join stages s on s.code=m.stage_code
    order by m.created_at desc
  `);
  const used=r.rows.reduce((sum,x)=>sum+Number(x.file_size_bytes||0),0),quota=Math.max(1,Number(process.env.STORAGE_QUOTA_MB||1024))*1024*1024;
  res.json({success:true,materials:r.rows,storage:{usedBytes:used,quotaBytes:quota,materialCount:r.rowCount}});
});
app.get('/api/admin/materials/:id',auth,admin,async(req,res)=>{const r=await pool.query(`select m.*,coalesce(d.name,m.department_code) department_name,coalesce(s.name,m.stage_code) stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code where m.material_id=$1`,[req.params.id]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});res.json({success:true,material:r.rows[0]});});
app.get('/api/staff/materials',auth,async(_req,res)=>{const r=await pool.query(`select m.material_id,m.material_number,m.title,m.doctor_name,m.department_code,m.stage_code,m.created_at,m.file_path,m.mime_type,m.file_size_bytes,m.page_count,coalesce(d.name,m.department_code) department_name,coalesce(s.name,m.stage_code) stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code order by m.created_at desc`);const used=r.rows.reduce((sum,x)=>sum+Number(x.file_size_bytes||0),0),quota=Math.max(1,Number(process.env.STORAGE_QUOTA_MB||1024))*1024*1024;res.json({success:true,materials:r.rows,storage:{usedBytes:used,quotaBytes:quota,materialCount:r.rowCount}})});
app.get('/api/staff/materials/:id',auth,async(req,res)=>{const r=await pool.query(`select m.*,coalesce(d.name,m.department_code) department_name,coalesce(s.name,m.stage_code) stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code where m.material_id=$1`,[req.params.id]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});res.json({success:true,material:r.rows[0]})});
app.delete('/api/materials/:id',auth,admin,async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({success:false,error:'Ø±Ù‚Ù… Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± ØµØ­ÙŠØ­'});
  const r=await pool.query('delete from study_materials where material_id=$1 returning title,storage_path,file_path',[id]);
  if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});
  await removeStored(r.rows[0].storage_path,r.rows[0].file_path);
  res.json({success:true,message:'ØªÙ… Ø­Ø°Ù Ø§Ù„Ù…Ù„Ø²Ù…Ø© ÙˆÙ…Ù„ÙÙ‡Ø§ Ù†Ù‡Ø§Ø¦ÙŠØ§Ù‹',title:r.rows[0].title});
});
app.post('/api/materials/print',async(req,res)=>{
  if(!configured(res))return;
  const materialId=Number(req.body.materialId);
  if(!Number.isInteger(materialId)||materialId<1)return res.status(400).json({success:false,error:'Ø±Ù‚Ù… Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± ØµØ­ÙŠØ­'});
  const material=await pool.query('select title,doctor_name,file_path,page_count from study_materials where material_id=$1',[materialId]);
  if(!material.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù„Ø²Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});
  const item=material.rows[0];
  const order=await pool.query(
    "insert into student_print_files(original_name,file_path,storage_path,copies,color_mode,student_name,phone,notes,page_count,source_type,source_material_id,doctor_name) values($1,$2,null,$3,$4,$5,$6,'Ø·Ù„Ø¨ Ø·Ø¨Ø§Ø¹Ø© Ù…Ù„Ø²Ù…Ø© Ù…Ù† Ø§Ù„Ù…ÙƒØªØ¨Ø© Ø§Ù„Ø±Ù‚Ù…ÙŠØ©',$7,'MATERIAL_STUDENT',$8,$9) returning file_id",
    [item.title,item.file_path,Math.max(1,Number(req.body.copies||1)),req.body.colorMode==='COLOR'?'COLOR':'BW',String(req.body.studentName||'').trim(),String(req.body.phone||'').trim(),item.page_count,materialId,item.doctor_name||'']
  );
  await pool.query("insert into print_job_events(file_id,action,details) values($1,'MATERIAL_REQUESTED',$2)",[order.rows[0].file_id,JSON.stringify({materialId,printCover:true,title:item.title,doctorName:item.doctor_name||'',pageCount:item.page_count||null})]);
  res.json({success:true,message:'ØªÙ… Ø¥Ø±Ø³Ø§Ù„ Ø·Ù„Ø¨ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø¥Ù„Ù‰ Ù…ÙˆØ¸ÙÙŠ Ø§Ù„Ù…ÙƒØªØ¨Ø©',orderId:order.rows[0].file_id});
});

app.post('/api/materials/batch-direct-print',auth,queueMaterialPrint);
app.post('/api/materials/:id/direct-print',auth,queueMaterialPrint);
async function queueMaterialPrint(req,res){
  const batch=req.params.id===undefined;
  if(batch&&!['ADMIN','STAFF','ACCOUNTANT'].includes(req.user.role))return res.status(403).json({success:false,error:'الطباعة الجماعية متاحة للكادر فقط.'});
  const input=batch?req.body.ids:[Number(req.params.id)];
  if(!Array.isArray(input)||!input.length||input.length>30||input.some(id=>!Number.isInteger(id)||id<1||id>2147483647))return res.status(400).json({success:false,error:'اختر من ملزمة واحدة إلى ٣٠ ملزمة صالحة.'});
  const ids=[...new Set(input)],settings=normalizePrintSettings(req.body),client=await pool.connect();
  try{
    await client.query('begin');
    const material=await client.query('select material_id,title,doctor_name,file_path,page_count from study_materials where material_id=any($1::int[]) order by material_id for share',[ids]);
    const byId=new Map(material.rows.map(m=>[Number(m.material_id),m]));
    if(ids.some(id=>!byId.get(id)?.file_path)){await client.query('rollback');return res.status(404).json({success:false,error:'ملزمة محددة أو ملفها غير موجود. لم يتم إرسال أي ملزمة.'});}
    let printerNumber=Number(req.body.printerNumber);
    if(req.body.distribution==='AUTO'||!printerNumber)printerNumber=await leastBusyPrinter(client,settings.colorMode);
    const allowed=ACTIVE_PRINTERS[settings.colorMode]||[];
    if(!allowed.includes(printerNumber)){await client.query('rollback');return res.status(400).json({success:false,error:settings.colorMode==='COLOR'?'Ù„Ù„Ø·Ø¨Ø§Ø¹Ø© Ø§Ù„Ù…Ù„ÙˆÙ†Ø© Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 8 Ø£Ùˆ 5 Ø£Ùˆ 10':'Ù„Ù„Ø£Ø³ÙˆØ¯ ÙˆØ§Ù„Ø£Ø¨ÙŠØ¶ Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 1 Ø£Ùˆ 2 Ø£Ùˆ 3 Ø£Ùˆ 9'});}
    const orderIds=[];
    for(const materialId of ids){
    const m=byId.get(materialId);
    const order=await client.query(`insert into student_print_files(original_name,file_path,storage_path,print_type,copies,color_mode,paper_size,duplex_mode,status,direct_print_status,printer_number,queued_by,queued_at,notes,page_count,source_type,source_material_id,doctor_name) values($1,$2,null,'DOCUMENT',$3,$4,$5,$6,'QUEUED','QUEUED',$7,$8,now(),'Ø·Ø¨Ø§Ø¹Ø© Ù…Ø¨Ø§Ø´Ø±Ø© Ù…Ù† Ø¥Ø¯Ø§Ø±Ø© Ø§Ù„Ù…Ù„Ø§Ø²Ù…',$9,'MATERIAL_STAFF',$10,$11) returning file_id`,[m.title,m.file_path,settings.copies,settings.colorMode,settings.paperSize,settings.duplexMode,printerNumber,req.user.userId,m.page_count,materialId,m.doctor_name||'']);
    await client.query("insert into print_job_events(file_id,action,to_printer,details,performed_by) values($1,'MATERIAL_DIRECT_QUEUED',$2,$3,$4)",[order.rows[0].file_id,printerNumber,JSON.stringify({...settings,materialId,printCover:req.body.printCover!==false,title:m.title,doctorName:m.doctor_name||'',pageCount:m.page_count||null}),req.user.userId]);
    orderIds.push(order.rows[0].file_id);
    }
    await client.query('commit');
    res.json({success:true,orderId:orderIds[0],orderIds,printerNumber,message:batch?`أُضيفت ${orderIds.length} ملزمة إلى طابور الطابعة رقم ${printerNumber}.`:`أُضيفت الملزمة إلى طابور الطابعة رقم ${printerNumber}.`});
  }catch(e){await client.query('rollback');throw e;}finally{client.release();}
}

// Ø¨ÙˆØ§Ø¨Ø© Ø§Ù„ØªØ¯Ø±ÙŠØ³ÙŠÙŠÙ† V6.4
app.get('/api/teacher/me',auth,teacherOnly,async(req,res)=>{const r=await pool.query(`select u.user_id,u.full_name,u.username,u.department_code,d.name department_name from users u left join departments d on d.code=u.department_code where u.user_id=$1`,[req.user.userId]);res.json({success:true,teacher:r.rows[0]});});
app.get('/api/teacher/materials',auth,teacherOnly,async(req,res)=>{const r=await pool.query(`select m.material_id,m.material_number,m.title,m.doctor_name,m.department_code,m.stage_code,m.file_path,m.page_count,m.created_at,d.name department_name,s.name stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code where m.uploaded_by=$1 order by m.created_at desc`,[req.user.userId]);res.json({success:true,materials:r.rows});});
app.post('/api/teacher/print',auth,teacherOnly,upload.single('file'),async(req,res)=>{
  if(!req.file)return res.status(400).json({success:false,error:'Ø§Ø®ØªØ± Ù…Ù„ÙØ§Ù‹ Ù„Ù„Ø·Ø¨Ø§Ø¹Ø©'});
  if(String(req.file.mimetype).startsWith('audio/'))return res.status(400).json({success:false,error:'Ù†ÙˆØ¹ Ø§Ù„Ù…Ù„Ù ØºÙŠØ± ØµØ§Ù„Ø­ Ù„Ù„Ø·Ø¨Ø§Ø¹Ø©'});
  const stored=await storeFile(req.file,'teacher-print'),settings=normalizePrintSettings(req.body),direct=String(req.body.directPrint)==='true';
  let printerNumber=null,directStatus='MANUAL';
  if(direct){printerNumber=Number(req.body.printerNumber);if(req.body.distribution==='AUTO'||!printerNumber)printerNumber=await leastBusyPrinter(pool,settings.colorMode);if(!(ACTIVE_PRINTERS[settings.colorMode]||[]).includes(printerNumber)){await removeStored(stored.storagePath,stored.url);return res.status(400).json({success:false,error:settings.colorMode==='COLOR'?'Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© Ø§Ù„Ù…Ù„ÙˆÙ†Ø© 8 Ø£Ùˆ 5 Ø£Ùˆ 10':'Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 1 Ø£Ùˆ 2 Ø£Ùˆ 3 Ø£Ùˆ 9'});}directStatus='QUEUED';}
  const r=await pool.query(`insert into student_print_files(original_name,file_path,storage_path,copies,color_mode,paper_size,duplex_mode,student_name,phone,notes,page_count,source_type,status,direct_print_status,printer_number,queued_by,queued_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'QUEUED',$13,$14,$15,case when $13='QUEUED' then now() else null end) returning file_id`,[req.file.originalname,stored.url,stored.storagePath,settings.copies,settings.colorMode,settings.paperSize,settings.duplexMode,req.user.name,'',String(req.body.notes||'Ø·Ù„Ø¨ Ø·Ø¨Ø§Ø¹Ø© Ù…Ù† Ø¨ÙˆØ§Ø¨Ø© Ø§Ù„ØªØ¯Ø±ÙŠØ³ÙŠÙŠÙ†'),estimatePageCount(req.file),direct?'TEACHER_DIRECT':'TEACHER_REQUEST',directStatus,printerNumber,req.user.userId]);
  res.json({success:true,fileId:r.rows[0].file_id,printerNumber,message:direct?`ØªÙ… Ø§Ù„Ø¥Ø±Ø³Ø§Ù„ Ù…Ø¨Ø§Ø´Ø±Ø© Ø¥Ù„Ù‰ Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© Ø±Ù‚Ù… ${printerNumber}`:'ØªÙ… Ø¥Ø±Ø³Ø§Ù„ Ø§Ù„Ù…Ù„Ù Ø¥Ù„Ù‰ ÙƒØ§Ø¯Ø± Ø§Ù„Ù…ÙƒØªØ¨Ø©'});
});
app.get('/api/teacher/chat',auth,teacherOnly,async(req,res)=>{let c=await pool.query(`select conversation_id,status from chat_conversations where participant_type='TEACHER' and participant_user_id=$1 and archived_at is null order by created_at desc limit 1`,[req.user.userId]);if(!c.rowCount)c=await pool.query(`insert into chat_conversations(student_name,phone,participant_type,participant_user_id) values($1,'','TEACHER',$2) returning conversation_id,status`,[req.user.name,req.user.userId]);const id=c.rows[0].conversation_id,m=await pool.query(`select m.message_id,m.sender_type,coalesce(u.full_name,case when m.sender_type='STUDENT' then $2 else 'ÙƒØ§Ø¯Ø± Ø§Ù„Ù…ÙƒØªØ¨Ø©' end) sender_name,m.message_text,m.attachment_name,m.attachment_path,m.attachment_type,m.created_at from chat_messages m left join users u on u.user_id=m.sender_user_id where m.conversation_id=$1 order by m.created_at`,[id,req.user.name]);res.json({success:true,conversation:c.rows[0],messages:m.rows});});
app.post('/api/teacher/chat',auth,teacherOnly,upload.single('attachment'),async(req,res)=>{const text=String(req.body.message||'').trim();if(!text&&!req.file)return res.status(400).json({success:false,error:'Ø§ÙƒØªØ¨ Ø±Ø³Ø§Ù„Ø© Ø£Ùˆ Ø£Ø±ÙÙ‚ Ù…Ù„ÙØ§Ù‹'});let c=await pool.query(`select conversation_id from chat_conversations where participant_type='TEACHER' and participant_user_id=$1 and archived_at is null order by created_at desc limit 1`,[req.user.userId]);if(!c.rowCount)c=await pool.query(`insert into chat_conversations(student_name,phone,participant_type,participant_user_id) values($1,'','TEACHER',$2) returning conversation_id`,[req.user.name,req.user.userId]);const stored=req.file?await storeFile(req.file,'teacher-chat'):null;await pool.query(`insert into chat_messages(conversation_id,sender_type,sender_user_id,message_text,attachment_name,attachment_path,attachment_storage_path,attachment_type) values($1,'STUDENT',$2,$3,$4,$5,$6,$7)`,[c.rows[0].conversation_id,req.user.userId,text,req.file?.originalname||null,stored?.url||null,stored?.storagePath||null,req.file?.mimetype||null]);await pool.query("update chat_conversations set status='OPEN',updated_at=now() where conversation_id=$1",[c.rows[0].conversation_id]);res.json({success:true});});

app.post('/upload-student-file',upload.array('files',20),async(req,res)=>{
  if(!configured(res))return;
  const files=req.files||[];
  if(!files.length)return res.status(400).json({success:false,message:'ÙŠØ±Ø¬Ù‰ Ø§Ø®ØªÙŠØ§Ø± Ù…Ù„Ù ÙˆØ§Ø­Ø¯ Ø¹Ù„Ù‰ Ø§Ù„Ø£Ù‚Ù„'});
  const printType=['ID_CARD','ID_PASSPORT'].includes(req.body.printType)?req.body.printType:'DOCUMENT';
  if(printType==='ID_CARD'&&(files.length!==2||files.some(f=>!f.mimetype.startsWith('image/'))))return res.status(400).json({success:false,message:'Ø·Ø¨Ø§Ø¹Ø© Ø§Ù„Ù‡ÙˆÙŠØ© ØªØ­ØªØ§Ø¬ ØµÙˆØ±ØªÙŠÙ† ÙÙ‚Ø·: Ø§Ù„ÙˆØ¬Ù‡ ÙˆØ§Ù„Ø¸Ù‡Ø±'});
  if(printType==='ID_PASSPORT'&&(files.length!==3||files.some(f=>!f.mimetype.startsWith('image/'))))return res.status(400).json({success:false,message:'Ù‡Ø°Ø§ Ø§Ù„ØªÙ†Ø³ÙŠÙ‚ ÙŠØ­ØªØ§Ø¬ 3 ØµÙˆØ±: ÙˆØ¬Ù‡ Ø§Ù„Ù‡ÙˆÙŠØ©ØŒ Ø¸Ù‡Ø± Ø§Ù„Ù‡ÙˆÙŠØ©ØŒ ÙˆØ§Ù„Ø¬ÙˆØ§Ø²'});
  let sourceType='STUDENT_UPLOAD';
  if(req.body.sourceType==='QUICK_PRINT'){
    try{const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),decoded=jwt.verify(token,JWT_SECRET),active=await pool.query('select 1 from users where user_id=$1 and is_active=true',[decoded.userId]);if(active.rowCount)sourceType='QUICK_PRINT';}catch{}
  }
  const common=[Math.max(1,Number(req.body.copies||1)),req.body.colorMode==='COLOR'?'COLOR':'BW',String(req.body.studentName||'').trim(),String(req.body.phone||'').trim(),String(req.body.studentNumber||'').trim(),String(req.body.notes||'').trim(),sourceType];
  const created=[],batchId=files.length>1?crypto.randomUUID():null;
  if(printType==='ID_CARD'||printType==='ID_PASSPORT'){
    const front=await storeFile(files[0],'print-orders');
    const back=await storeFile(files[1],'print-orders');
    const passport=files[2]?await storeFile(files[2],'print-orders'):null;
    try{
      const r=await pool.query("insert into student_print_files(original_name,file_path,storage_path,second_file_path,second_storage_path,third_file_path,third_storage_path,print_type,copies,color_mode,student_name,phone,student_number,notes,source_type,page_count) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1) returning file_id",[passport?'Ù‡ÙˆÙŠØ© ÙˆØ¬ÙˆØ§Ø² - Ù…Ù†Ø³Ù‚Ø©':'Ù‡ÙˆÙŠØ© - Ø§Ù„ÙˆØ¬Ù‡ ÙˆØ§Ù„Ø¸Ù‡Ø±',front.url,front.storagePath,back.url,back.storagePath,passport?.url||null,passport?.storagePath||null,printType,...common]);
      created.push(r.rows[0].file_id);
    }catch(e){await removeStored(front.storagePath,front.url);await removeStored(back.storagePath,back.url);if(passport)await removeStored(passport.storagePath,passport.url);throw e;}
  }else{
    for(let i=0;i<files.length;i++){
      const file=files[i];
      const stored=await storeFile(file,'print-orders');
      try{const r=await pool.query("insert into student_print_files(original_name,file_path,storage_path,print_type,copies,color_mode,student_name,phone,student_number,notes,source_type,page_count,batch_id,batch_position,batch_size) values($1,$2,$3,'DOCUMENT',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning file_id",[file.originalname,stored.url,stored.storagePath,...common,estimatePageCount(file),batchId,batchId?i+1:null,batchId?files.length:null]);created.push(r.rows[0].file_id);}
      catch(e){await removeStored(stored.storagePath,stored.url);throw e;}
    }
  }
  res.json({success:true,message:`ØªÙ… Ø¥Ø±Ø³Ø§Ù„ ${created.length} Ø·Ù„Ø¨ Ù„Ù„Ø·Ø¨Ø§Ø¹Ø©`,orderIds:created});
});
app.get('/api/student-files',auth,async(req,res)=>{
  const group=String(req.query.source||'student');
  const staffSources=['MATERIAL_STAFF','QUICK_PRINT'];
  const where=group==='staff'?`and f.source_type=any($1::text[])`:`and not(f.source_type=any($1::text[]))`;
  const r=await pool.query(`select f.file_id as id,f.original_name as "originalName",f.file_path as url,f.second_file_path as "secondUrl",f.third_file_path as "thirdUrl",f.print_type as "printType",f.copies,f.color_mode,f.page_count as "pageCount",f.paper_size as "paperSize",f.duplex_mode as "duplexMode",f.status,f.student_name,f.phone,f.student_number,f.source_type as "sourceType",f.source_material_id as "sourceMaterialId",f.doctor_name as "doctorName",f.notes,f.created_at as time,f.direct_print_status as "directPrintStatus",f.printer_number as "printerNumber",f.print_error as "printError",f.telegram_chat_id as "telegramChatId",f.estimated_price_iqd as "estimatedPriceIqd",f.payment_status as "paymentStatus",f.batch_id as "batchId",f.batch_position as "batchPosition",f.batch_size as "batchSize",q.full_name as "queuedByName",c.full_name as "completedByName",x.full_name as "cancelledByName" from student_print_files f left join users q on q.user_id=f.queued_by left join users c on c.user_id=f.completed_by left join users x on x.user_id=f.cancelled_by where f.status<>'CANCELLED' and f.archived_at is null ${where} order by f.created_at desc limit 1000`,[staffSources]);
  res.json(r.rows);
});
app.post('/api/student-files/group-whatsapp-images',auth,async(req,res)=>{
  const ids=[...new Set(Array.isArray(req.body.ids)?req.body.ids:[])];
  if(ids.length<2||ids.length>100||!ids.every(id=>Number.isSafeInteger(id)&&id>0)){
    return res.status(400).json({success:false,error:'حدد صورتين إلى 100 صورة.'});
  }
  const batchId=crypto.randomUUID();
  const result=await pool.query(`with locked as materialized (
    select file_id,phone,created_at from student_print_files
    where file_id=any($1::bigint[]) and source_type='WHATSAPP'
      and phone is not null and phone<>'' and status='QUEUED' and direct_print_status='MANUAL'
      and archived_at is null and batch_id is null
      and original_name ~* '[.](jpe?g|png|webp|heic|heif)$'
    order by file_id for update
  ), ordered as (
    select file_id,row_number() over(order by created_at,file_id)::int as position from locked
    where (select count(*) from locked)=cardinality($1::bigint[])
      and (select count(distinct phone) from locked)=1
  )
  update student_print_files f set batch_id=$2,batch_position=o.position,batch_size=cardinality($1::bigint[])
  from ordered o where f.file_id=o.file_id returning f.file_id`,[ids,batchId]);
  if(!result.rowCount)return res.status(409).json({success:false,error:'اختر صور واتساب من رقم واحد، غير مجمّعة ولم تُرسل للطباعة.'});
  res.json({success:true,batchId,count:result.rowCount});
});
app.get('/api/student-files/:id',auth,async(req,res)=>{const r=await pool.query('select file_id as id,original_name as "originalName",file_path as url,second_file_path as "secondUrl",print_type as "printType",copies,color_mode,student_name,phone,notes from student_print_files where file_id=$1',[req.params.id]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ø·Ù„Ø¨ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});res.json(r.rows[0]);});
app.patch('/api/student-files/:id/status',auth,async(req,res)=>{ const status=['QUEUED','PRINTING','COMPLETED','CANCELLED'].includes(req.body.status)?req.body.status:'QUEUED'; await pool.query("update student_print_files set status=$1,completed_by=case when $1='COMPLETED' then $2 else completed_by end,completed_at=case when $1='COMPLETED' then now() else completed_at end where file_id=$3",[status,req.user.userId,req.params.id]); res.json({success:true}); });
app.post('/api/student-files/:id/direct-print',auth,async(req,res)=>{
  const client=await pool.connect();try{await client.query('begin');const item=await client.query('select * from student_print_files where file_id=$1 for update',[req.params.id]);if(!item.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ù…Ù„Ù Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});}const settings=normalizePrintSettings({...item.rows[0],...req.body,colorMode:req.body.colorMode||item.rows[0].color_mode,copies:req.body.copies||item.rows[0].copies,paperSize:req.body.paperSize||item.rows[0].paper_size,duplexMode:req.body.duplexMode||item.rows[0].duplex_mode});let printerNumber=Number(req.body.printerNumber);if(req.body.distribution==='AUTO'||!printerNumber)printerNumber=await leastBusyPrinter(client,settings.colorMode);const allowed=ACTIVE_PRINTERS[settings.colorMode];if(!allowed.includes(printerNumber)){await client.query('rollback');return res.status(400).json({success:false,error:settings.colorMode==='COLOR'?'Ø§Ù„Ø·Ù„Ø¨ Ù…Ù„ÙˆÙ†Ø› Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 8 Ø£Ùˆ 5 Ø£Ùˆ 10':'Ø§Ù„Ø·Ù„Ø¨ Ø£Ø³ÙˆØ¯ ÙˆØ£Ø¨ÙŠØ¶Ø› Ø§Ø®ØªØ± Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© 1 Ø£Ùˆ 2 Ø£Ùˆ 3 Ø£Ùˆ 9'});}const r=await client.query(`update student_print_files set direct_print_status='QUEUED',printer_number=$1,copies=$2,color_mode=$3,paper_size=$4,duplex_mode=$5,print_error=null,queued_at=now(),claimed_at=null,agent_id=null,status='QUEUED',queued_by=$6 where file_id=$7 and direct_print_status not in ('CLAIMED','COMPLETED') and status<>'CANCELLED' returning file_id,color_mode,printer_number`,[printerNumber,settings.copies,settings.colorMode,settings.paperSize,settings.duplexMode,req.user.userId,req.params.id]);if(!r.rowCount){await client.query('rollback');return res.status(409).json({success:false,error:'Ø§Ù„Ø·Ù„Ø¨ Ø¨Ø¯Ø£ Ø£Ùˆ Ø§ÙƒØªÙ…Ù„ ÙˆÙ„Ø§ ÙŠÙ…ÙƒÙ† Ø¥Ø±Ø³Ø§Ù„Ù‡ Ù…Ø±Ø© Ø«Ø§Ù†ÙŠØ©'});}await client.query("insert into print_job_events(file_id,action,to_printer,details,performed_by) values($1,'QUEUED',$2,$3,$4)",[req.params.id,printerNumber,JSON.stringify(settings),req.user.userId]);await client.query('commit');res.json({success:true,message:`Ø£ÙØ±Ø³Ù„ Ø§Ù„Ø·Ù„Ø¨ Ø¥Ù„Ù‰ Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© Ø±Ù‚Ù… ${printerNumber}`,job:r.rows[0]});}catch(e){await client.query('rollback');throw e;}finally{client.release();}
});
app.post('/api/student-files/batch-direct-print',auth,async(req,res)=>{const ids=[...new Set((Array.isArray(req.body.ids)?req.body.ids:[]).map(Number).filter(Number.isInteger))].slice(0,100);if(!ids.length)return res.status(400).json({success:false,error:'Ø­Ø¯Ø¯ Ù…Ù„ÙØ§Ù‹ ÙˆØ§Ø­Ø¯Ø§Ù‹ Ø¹Ù„Ù‰ Ø§Ù„Ø£Ù‚Ù„'});const client=await pool.connect(),queued=[],failed=[];try{await client.query('begin');for(const id of ids){const q=await client.query('select * from student_print_files where file_id=$1 for update',[id]);if(!q.rowCount||['CLAIMED','COMPLETED'].includes(q.rows[0].direct_print_status)){failed.push(id);continue;}const settings=normalizePrintSettings({...q.rows[0],...req.body,colorMode:req.body.overrideColor?req.body.colorMode:q.rows[0].color_mode});let printer=Number(req.body.printerNumber);if(req.body.distribution!=='SINGLE'||!(ACTIVE_PRINTERS[settings.colorMode]||[]).includes(printer))printer=await leastBusyPrinter(client,settings.colorMode);await client.query(`update student_print_files set direct_print_status='QUEUED',status='QUEUED',printer_number=$1,copies=$2,color_mode=$3,paper_size=$4,duplex_mode=$5,queued_by=$6,queued_at=now(),claimed_at=null,agent_id=null,print_error=null where file_id=$7`,[printer,settings.copies,settings.colorMode,settings.paperSize,settings.duplexMode,req.user.userId,id]);await client.query("insert into print_job_events(file_id,action,to_printer,details,performed_by) values($1,'BATCH_QUEUED',$2,$3,$4)",[id,printer,JSON.stringify(settings),req.user.userId]);queued.push({id,printer});}await client.query('commit');res.json({success:true,queued,failed,message:`ØªÙ… Ø¥Ø±Ø³Ø§Ù„ ${queued.length} Ù…Ù„Ù Ù„Ù„Ø·Ø¨Ø§Ø¹Ø©${failed.length?` ÙˆØªØ¹Ø°Ø± ${failed.length}`:''}`});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.patch('/api/student-files/:id/reassign',auth,async(req,res)=>{const to=Number(req.body.printerNumber),client=await pool.connect();try{await client.query('begin');const q=await client.query("select printer_number,color_mode from student_print_files where file_id=$1 and direct_print_status in ('QUEUED','FAILED') for update",[req.params.id]);if(!q.rowCount){await client.query('rollback');return res.status(409).json({success:false,error:'Ù„Ø§ ÙŠÙ…ÙƒÙ† ØªØ­ÙˆÙŠÙ„ Ø·Ù„Ø¨ Ø¨Ø¯Ø£ Ø·Ø¨Ø§Ø¹ØªÙ‡ Ø£Ùˆ Ø§ÙƒØªÙ…Ù„'});}if(!(ACTIVE_PRINTERS[q.rows[0].color_mode]||[]).includes(to)){await client.query('rollback');return res.status(400).json({success:false,error:'Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© Ø§Ù„Ø¨Ø¯ÙŠÙ„Ø© Ù„Ø§ ØªØ·Ø§Ø¨Ù‚ Ù†ÙˆØ¹ Ø§Ù„Ù„ÙˆÙ†'});}await client.query("update student_print_files set printer_number=$1,direct_print_status='QUEUED',print_error=null,queued_at=now() where file_id=$2",[to,req.params.id]);await client.query("insert into print_job_events(file_id,action,from_printer,to_printer,performed_by) values($1,'REASSIGNED',$2,$3,$4)",[req.params.id,q.rows[0].printer_number,to,req.user.userId]);await client.query('commit');res.json({success:true,message:`ØªÙ… ØªØ­ÙˆÙŠÙ„ Ø§Ù„Ø·Ù„Ø¨ Ø¥Ù„Ù‰ Ø§Ù„Ø·Ø§Ø¨Ø¹Ø© ${to}`});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.post('/api/student-files/:id/cancel-direct',auth,async(req,res)=>{
  const r=await pool.query("update student_print_files set direct_print_status='CANCELLED',print_error='Ø£Ù„ØºØ§Ù‡ Ø§Ù„Ù…ÙˆØ¸Ù',cancelled_by=$2,cancelled_at=now() where file_id=$1 and direct_print_status in ('QUEUED','FAILED') returning file_id,printer_number",[req.params.id,req.user.userId]);
  if(!r.rowCount)return res.status(409).json({success:false,error:'ØªØ¹Ø°Ø± Ø§Ù„Ø¥Ù„ØºØ§Ø¡Ø› Ø±Ø¨Ù…Ø§ Ø¨Ø¯Ø£Øª Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø¨Ø§Ù„ÙØ¹Ù„'});
  await pool.query("insert into print_job_events(file_id,action,from_printer,performed_by) values($1,'CANCELLED',$2,$3)",[req.params.id,r.rows[0].printer_number,req.user.userId]);
  res.json({success:true,message:'ØªÙ… Ø¥Ù„ØºØ§Ø¡ Ø£Ù…Ø± Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø§Ù„Ù…Ø¨Ø§Ø´Ø±Ø©'});
});
app.post('/api/student-files/:id/release-claimed',auth,admin,async(req,res)=>{
  const r=await pool.query("update student_print_files set direct_print_status='FAILED',status='QUEUED',print_error='ØªÙ… ØªØ­Ø±ÙŠØ± Ø£Ù…Ø± Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø§Ù„Ø¹Ø§Ù„Ù‚ Ø¨ÙˆØ§Ø³Ø·Ø© Ø§Ù„Ù…Ø¯ÙŠØ±',claimed_at=null,agent_id=null where file_id=$1 and direct_print_status='CLAIMED' returning file_id,printer_number",[req.params.id]);
  if(!r.rowCount)return res.status(409).json({success:false,error:'Ø§Ù„Ø·Ù„Ø¨ ØºÙŠØ± Ø¹Ø§Ù„Ù‚ Ø¨Ø­Ø§Ù„Ø© Ù‚ÙŠØ¯ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©'});
  await pool.query("insert into print_job_events(file_id,action,from_printer,details,performed_by) values($1,'FORCE_RELEASED',$2,$3,$4)",[req.params.id,r.rows[0].printer_number,JSON.stringify({reason:'ADMIN_FORCE_RELEASE'}),req.user.userId]);
  res.json({success:true,message:'ØªÙ… ØªØ­Ø±ÙŠØ± Ø£Ù…Ø± Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø§Ù„Ø¹Ø§Ù„Ù‚ ÙˆÙŠÙ…ÙƒÙ† Ø§Ù„Ø¢Ù† Ø¥Ø¹Ø§Ø¯Ø© Ø¥Ø±Ø³Ø§Ù„Ù‡ Ø£Ùˆ Ø­Ø°ÙÙ‡'});
});
app.get('/api/student-files/:id/events',auth,async(req,res)=>{const r=await pool.query(`select e.*,u.full_name performed_by_name from print_job_events e left join users u on u.user_id=e.performed_by where e.file_id=$1 order by e.created_at`,[req.params.id]);res.json({success:true,events:r.rows});});
app.post('/api/student-files/bulk-delete',auth,async(req,res)=>{
  const removeAll=Boolean(req.body.all);
  if(removeAll&&req.user.role!=='ADMIN')return res.status(403).json({success:false,error:'Ø­Ø°Ù Ø¬Ù…ÙŠØ¹ Ø§Ù„Ù…Ù„ÙØ§Øª Ù…ØªØ§Ø­ Ù„Ù„Ù…Ø¯ÙŠØ± ÙÙ‚Ø·'});
  const sourceGroup=req.body.source==='staff'?'staff':'student',staffSources=['MATERIAL_STAFF','QUICK_PRINT'];
  const ids=[...new Set((Array.isArray(req.body.ids)?req.body.ids:[]).map(Number).filter(Number.isInteger))].slice(0,500);
  if(!removeAll&&!ids.length)return res.status(400).json({success:false,error:'Ø­Ø¯Ø¯ Ù…Ù„ÙØ§Ù‹ ÙˆØ§Ø­Ø¯Ø§Ù‹ Ø¹Ù„Ù‰ Ø§Ù„Ø£Ù‚Ù„'});
  const client=await pool.connect();let rows=[];
  try{
    await client.query('begin');
    const result=removeAll
      ?await client.query(`delete from student_print_files where archived_at is null and direct_print_status<>'CLAIMED' and ${sourceGroup==='staff'?'source_type=any($1::text[])':'not(source_type=any($1::text[]))'} returning file_id,source_task_attachment_id,storage_path,file_path,second_storage_path,second_file_path,third_storage_path,third_file_path`,[staffSources])
      :await client.query("delete from student_print_files where file_id=any($1::bigint[]) and direct_print_status<>'CLAIMED' returning file_id,source_task_attachment_id,storage_path,file_path,second_storage_path,second_file_path,third_storage_path,third_file_path",[ids]);
    rows=result.rows;
    await client.query('commit');
  }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  for(const x of rows){if(!x.source_task_attachment_id){await removeStored(x.storage_path,x.file_path);await removeStored(x.second_storage_path,x.second_file_path);await removeStored(x.third_storage_path,x.third_file_path);}}
  const skipped=removeAll?0:Math.max(0,ids.length-rows.length);
  res.json({success:true,deleted:rows.length,skipped,message:`ØªÙ… Ø­Ø°Ù ${rows.length} Ù…Ù„Ù${skipped?`ØŒ ÙˆØªØ¹Ø°Ø± Ø­Ø°Ù ${skipped} Ù„Ø£Ù†Ù‡ Ù‚ÙŠØ¯ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø£Ùˆ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯`:''}`});
});
app.delete('/api/student-files/:id',auth,async(req,res)=>{ const r=await pool.query("delete from student_print_files where file_id=$1 and direct_print_status<>'CLAIMED' returning source_task_attachment_id,storage_path,file_path,second_storage_path,second_file_path,third_storage_path,third_file_path",[req.params.id]); if(!r.rowCount)return res.status(409).json({success:false,error:'Ù„Ø§ ÙŠÙ…ÙƒÙ† Ø­Ø°Ù Ù…Ù„Ù Ù‚ÙŠØ¯ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©'});if(!r.rows[0].source_task_attachment_id){await removeStored(r.rows[0].storage_path,r.rows[0].file_path);await removeStored(r.rows[0].second_storage_path,r.rows[0].second_file_path);await removeStored(r.rows[0].third_storage_path,r.rows[0].third_file_path);}res.json({success:true}); });
app.post('/api/student-files/:id/promote-to-material',auth,async(req,res)=>{
  const {title,doctorName,department,stage}=req.body;
  if(!title||!department||!stage)return res.status(400).json({success:false,error:'Ø§Ø³Ù… Ø§Ù„Ù…Ù„Ø²Ù…Ø© ÙˆØ§Ù„Ù‚Ø³Ù… ÙˆØ§Ù„Ù…Ø±Ø­Ù„Ø© Ù…Ø·Ù„ÙˆØ¨Ø©'});
  const source=await pool.query('select original_name,file_path,print_type from student_print_files where file_id=$1',[req.params.id]);
  if(!source.rowCount)return res.status(404).json({success:false,error:'Ù…Ù„Ù Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});
  if(source.rows[0].print_type==='ID_CARD')return res.status(400).json({success:false,error:'Ù„Ø§ ÙŠÙ…ÙƒÙ† ØªØ­ÙˆÙŠÙ„ Ø·Ù„Ø¨ Ù‡ÙˆÙŠØ© Ø¥Ù„Ù‰ Ù…Ù„Ø²Ù…Ø©'});
  const response=await fetch(source.rows[0].file_path);
  if(!response.ok)return res.status(502).json({success:false,error:'ØªØ¹Ø°Ø± Ù‚Ø±Ø§Ø¡Ø© Ø§Ù„Ù…Ù„Ù Ø§Ù„Ø£ØµÙ„ÙŠ'});
  const buffer=Buffer.from(await response.arrayBuffer());
  if(buffer.length>MAX_UPLOAD_MB*1024*1024)return res.status(400).json({success:false,error:`Ø­Ø¬Ù… Ø§Ù„Ù…Ù„Ù ÙŠØªØ¬Ø§ÙˆØ² ${MAX_UPLOAD_MB}MB`});
  const stored=await storeFile({originalname:source.rows[0].original_name,mimetype:response.headers.get('content-type')||'application/octet-stream',buffer},'materials');
  const pageCount=estimatePageCount({originalname:source.rows[0].original_name,mimetype:response.headers.get('content-type')||'',buffer});
  try{const r=await pool.query('insert into study_materials(department_code,stage_code,subject_name,title,doctor_name,file_path,storage_path,uploaded_by,page_count) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning material_id',[department,stage,title,title,doctorName||'',stored.url,stored.storagePath,req.user.userId,pageCount]);res.json({success:true,message:'ØªÙ…Øª Ø¥Ø¶Ø§ÙØ© Ø§Ù„Ù…Ù„Ù Ø¥Ù„Ù‰ Ø§Ù„Ù…Ù„Ø§Ø²Ù…',materialId:r.rows[0].material_id});}
  catch(e){await removeStored(stored.storagePath,stored.url);throw e;}
});

app.get('/api/tasks',auth,async(_req,res)=>{ const r=await pool.query("select t.*,coalesce(u.full_name,'ÙƒØ§Ø¯Ø± Ø§Ù„Ù…ÙƒØªØ¨Ø©') assigned_to_name,cu.full_name completed_by_name from tasks t left join users u on u.user_id=t.assigned_to left join users cu on cu.user_id=t.completed_by where t.archived_at is null order by t.created_at desc"); res.json(r.rows); });
app.post('/api/tasks/create',auth,admin,async(req,res)=>{ const {taskType,title,description,assignedTo,expectedCompletionAt}=req.body; let userId=null; if(assignedTo){const u=await pool.query('select user_id from users where username=$1 or full_name=$1 limit 1',[assignedTo]);userId=u.rows[0]?.user_id||null;} const r=await pool.query('insert into tasks(task_type,title,description,assigned_to,expected_completion_at) values($1,$2,$3,$4,$5) returning *',[taskType||'Ø¹Ø§Ù…',title,description||'',userId,expectedCompletionAt||null]); res.json({success:true,task:r.rows[0]}); });
app.post('/api/tasks/complete',auth,async(req,res)=>{ await pool.query("update tasks set status='COMPLETED',completed_by=$1,completed_at=now() where task_id=$2",[req.user.userId,req.body.taskId]); res.json({success:true}); });

// Ù†Ø¸Ø§Ù… Ø§Ù„Ù…Ù‡Ø§Ù… Ø§Ù„ØªØ´ØºÙŠÙ„ÙŠ: Ø§Ù„Ø¥Ù†Ø´Ø§Ø¡ Ù„Ù„Ø¬Ù…ÙŠØ¹ØŒ Ø§Ù„Ø§Ø³ØªÙ„Ø§Ù… Ù„Ù…ÙˆØ¸Ù ÙˆØ§Ø­Ø¯ØŒ ÙˆØ§Ù„Ø¥Ù†Ø¬Ø§Ø² Ù„Ù…Ù† Ø§Ø³ØªÙ„Ù… ÙÙ‚Ø·.
app.get('/api/work-tasks',auth,async(req,res)=>{
  const r=await pool.query(`select t.*,creator.full_name created_by_name,assignee.full_name assigned_to_name,
    extract(epoch from(now()-t.created_at))/3600 age_hours,
    greatest(0,coalesce(t.amount_total,0)-coalesce(t.amount_paid,0)) balance,
    (t.assigned_to=$1) is_mine,
    coalesce((select json_agg(json_build_object('id',a.attachment_id,'name',a.original_name,'url',a.file_path) order by a.created_at,a.attachment_id) from task_attachments a where a.task_id=t.task_id),'[]'::json) attachments
    from tasks t left join users creator on creator.user_id=t.created_by left join users assignee on assignee.user_id=t.assigned_to
    where t.status in ('PENDING','IN_PROGRESS') and t.archived_at is null
    order by case when t.status='IN_PROGRESS' and t.assigned_to=$1 then 0 when t.status='PENDING' then 1 else 2 end,
             t.created_at asc`,[req.user.userId]);
  res.json({success:true,tasks:r.rows,userId:req.user.userId});
});
app.post('/api/work-tasks/batch',auth,upload.fields([{name:'attachments',maxCount:10},{name:'attachment',maxCount:1}]),async(req,res)=>{
  const customerName=String(req.body.customerName||'').trim(),customerPhone=String(req.body.customerPhone||'').trim();
  const rawTypes=req.body.types??req.body['types[]'];
  const types=(Array.isArray(rawTypes)?rawTypes:[rawTypes]).filter(Boolean).map(x=>String(x).trim()).slice(0,12);
  const allowed=['Ø·Ø¨Ø§Ø¹Ø©','ØªÙ†Ø¶ÙŠØ¯','Ø§Ø³ØªÙ†Ø³Ø§Ø®','ØªØ¬Ù„ÙŠØ¯','ØªÙˆØ²ÙŠØ¹','ØªØµÙ…ÙŠÙ…','Ø£Ø®Ø±Ù‰'];
  if(!customerName||!customerPhone||!types.length)return res.status(400).json({success:false,error:'Ø§Ø³Ù… Ø§Ù„Ø·Ø§Ù„Ø¨ ÙˆØ±Ù‚Ù… Ø§Ù„Ù‡Ø§ØªÙ ÙˆÙ†ÙˆØ¹ Ù…Ù‡Ù…Ø© ÙˆØ§Ø­Ø¯ Ø¹Ù„Ù‰ Ø§Ù„Ø£Ù‚Ù„ Ù…Ø·Ù„ÙˆØ¨Ø©'});
  if(types.some(x=>!allowed.includes(x)))return res.status(400).json({success:false,error:'Ù†ÙˆØ¹ Ù…Ù‡Ù…Ø© ØºÙŠØ± ØµØ­ÙŠØ­'});
  const total=Math.max(0,Number(req.body.amountTotal||0)),paid=Math.max(0,Number(req.body.amountPaid||0));
  if(paid>total)return res.status(400).json({success:false,error:'Ø§Ù„Ù…Ø¨Ù„Øº Ø§Ù„Ù…Ø¯ÙÙˆØ¹ Ù„Ø§ ÙŠÙ…ÙƒÙ† Ø£Ù† ÙŠØªØ¬Ø§ÙˆØ² Ø§Ù„Ù…Ø¨Ù„Øº Ø§Ù„ÙƒÙ„ÙŠ'});
  const perTotal=total/types.length,perPaid=paid/types.length,created=[];
  const files=[...(req.files?.attachments||[]),...(req.files?.attachment||[])].slice(0,10),attachments=[];
  for(const file of files)attachments.push({file,stored:await storeFile(file,'task-attachments')});
  const client=await pool.connect();
  try{await client.query('begin');for(const type of types){const first=attachments[0];const r=await client.query(`insert into tasks(task_type,title,description,created_by,customer_name,customer_phone,notes,amount_total,amount_paid,expected_completion_at,attachment_name,attachment_path,attachment_storage_path)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning task_id`,[type,`${type} - ${customerName}`,String(req.body.description||'').trim(),req.user.userId,customerName,customerPhone,String(req.body.notes||'').trim(),perTotal,perPaid,req.body.dueAt||null,first?.file.originalname||null,first?.stored.url||null,first?.stored.storagePath||null]);const taskId=r.rows[0].task_id;created.push(taskId);for(const a of attachments)await client.query('insert into task_attachments(task_id,original_name,file_path,storage_path,mime_type) values($1,$2,$3,$4,$5)',[taskId,a.file.originalname,a.stored.url,a.stored.storagePath,a.file.mimetype||null]);}await client.query('commit');res.json({success:true,taskIds:created,attachmentCount:attachments.length,message:`ØªÙ…Øª Ø¥Ø¶Ø§ÙØ© ${created.length} Ù…Ù‡Ø§Ù… Ù…Ø¹ ${attachments.length} Ù…Ø±ÙÙ‚Ø§Øª`});}
  catch(e){await client.query('rollback');for(const a of attachments)await removeStored(a.stored.storagePath,a.stored.url);throw e;}finally{client.release();}
});
app.patch('/api/work-tasks/:id/claim',auth,async(req,res)=>{
  const r=await pool.query("update tasks set assigned_to=$1,status='IN_PROGRESS',claimed_at=now(),updated_at=now() where task_id=$2 and status='PENDING' and assigned_to is null returning task_id",[req.user.userId,req.params.id]);
  if(!r.rowCount)return res.status(409).json({success:false,error:'Ø§Ù„Ù…Ù‡Ù…Ø© Ø§Ø³ØªÙ„Ù…Ù‡Ø§ Ù…ÙˆØ¸Ù Ø¢Ø®Ø± Ø£Ùˆ Ù„Ù… ØªØ¹Ø¯ Ù…ØªØ§Ø­Ø©'});
  res.json({success:true});
});
app.patch('/api/work-tasks/:id/complete',auth,async(req,res)=>{
  const r=await pool.query("update tasks set status='COMPLETED',completed_by=$1,completed_at=now(),updated_at=now() where task_id=$2 and status='IN_PROGRESS' and assigned_to=$1 returning task_id",[req.user.userId,req.params.id]);
  if(!r.rowCount)return res.status(403).json({success:false,error:'Ù„Ø§ ÙŠØ³ØªØ·ÙŠØ¹ Ø¥ÙƒÙ…Ø§Ù„ Ø§Ù„Ù…Ù‡Ù…Ø© Ø¥Ù„Ø§ Ø§Ù„Ù…ÙˆØ¸Ù Ø§Ù„Ø°ÙŠ Ø§Ø³ØªÙ„Ù…Ù‡Ø§'});
  res.json({success:true});
});
app.patch('/api/work-tasks/:id/payment',auth,async(req,res)=>{
  const paid=Math.max(0,Number(req.body.amountPaid||0));
  const r=await pool.query("update tasks set amount_paid=least(amount_total,$1),notes=case when $2='' then notes else concat_ws(E'\\n',notes,$2) end,updated_at=now() where task_id=$3 and (assigned_to=$4 or $5='ADMIN') returning amount_total,amount_paid",[paid,String(req.body.note||'').trim(),req.params.id,req.user.userId,req.user.role]);
  if(!r.rowCount)return res.status(403).json({success:false,error:'Ù„Ø§ ØªÙ…Ù„Ùƒ ØµÙ„Ø§Ø­ÙŠØ© ØªØ¹Ø¯ÙŠÙ„ Ù‡Ø°Ù‡ Ø§Ù„Ù…Ù‡Ù…Ø©'});res.json({success:true,task:r.rows[0]});
});
app.post('/api/work-tasks/:id/to-print',auth,async(req,res)=>{const t=await pool.query('select * from tasks where task_id=$1',[req.params.id]);if(!t.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù‡Ù…Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const x=t.rows[0],a=await pool.query('select * from task_attachments where task_id=$1 order by created_at,attachment_id',[x.task_id]);let items=a.rows;if(!items.length&&x.attachment_path)items=[{attachment_id:null,original_name:x.attachment_name,file_path:x.attachment_path,storage_path:x.attachment_storage_path}];if(!items.length)return res.status(400).json({success:false,error:'Ù„Ø§ ØªÙˆØ¬Ø¯ Ù…Ù„ÙØ§Øª Ù…Ø±ÙÙ‚Ø© Ø¨Ù‡Ø°Ù‡ Ø§Ù„Ù…Ù‡Ù…Ø©'});const settings=normalizePrintSettings(req.body),created=[];for(const item of items){try{const r=await pool.query(`insert into student_print_files(original_name,file_path,storage_path,copies,color_mode,paper_size,duplex_mode,student_name,phone,notes,source_task_id,source_task_attachment_id,queued_by,source_type) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'TASK') returning file_id`,[item.original_name||x.title,item.file_path,item.storage_path,settings.copies,settings.colorMode,settings.paperSize,settings.duplexMode,x.customer_name||'',x.customer_phone||'',`ØªØ­ÙˆÙŠÙ„ Ù…Ù† Ø§Ù„Ù…Ù‡Ù…Ø© Ø±Ù‚Ù… ${x.task_id}`,x.task_id,item.attachment_id,req.user.userId]);created.push(r.rows[0].file_id);}catch(e){if(e.code!=='23505')throw e;}}if(!created.length)return res.status(409).json({success:false,error:'ØªÙ… ØªØ­ÙˆÙŠÙ„ Ø¬Ù…ÙŠØ¹ Ù…Ø±ÙÙ‚Ø§Øª Ù‡Ø°Ù‡ Ø§Ù„Ù…Ù‡Ù…Ø© Ù…Ø³Ø¨Ù‚Ø§Ù‹'});res.json({success:true,fileIds:created,count:created.length,message:`ØªÙ… ØªØ­ÙˆÙŠÙ„ ${created.length} Ù…Ù„Ù Ø¥Ù„Ù‰ Ø·Ø§Ø¨ÙˆØ± Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©`});});
app.get('/api/admin/work-tasks',auth,admin,async(req,res)=>{
  const limit=Math.min(1000,Math.max(1,Number(req.query.limit||500)));
  const r=await pool.query(`select t.*,creator.full_name created_by_name,assignee.full_name assigned_to_name,finisher.full_name completed_by_name,
    greatest(0,coalesce(t.amount_total,0)-coalesce(t.amount_paid,0)) balance
    from tasks t left join users creator on creator.user_id=t.created_by left join users assignee on assignee.user_id=t.assigned_to left join users finisher on finisher.user_id=t.completed_by where t.archived_at is null
    order by case when t.status='PENDING' then 0 when t.status='IN_PROGRESS' then 1 else 2 end,t.created_at desc limit $1`,[limit]);res.json({success:true,tasks:r.rows});
});
app.get('/api/admin/debts',auth,admin,async(_req,res)=>{
  const r=await pool.query(`select coalesce(customer_name,'ØºÙŠØ± Ù…Ø­Ø¯Ø¯') customer_name,coalesce(customer_phone,'-') customer_phone,
    sum(greatest(0,coalesce(amount_total,0)-coalesce(amount_paid,0))) balance,count(*) task_count,max(created_at) last_task
    from tasks where coalesce(amount_total,0)>coalesce(amount_paid,0) and status<>'CANCELLED'
    group by customer_name,customer_phone order by balance desc,last_task desc`);res.json({success:true,debts:r.rows});
});
app.post('/api/admin/debts/payment',auth,admin,async(req,res)=>{const name=String(req.body.customerName||'').trim(),phone=String(req.body.customerPhone||'').trim(),clearAll=Boolean(req.body.clearAll),requested=Number(req.body.amount||0);if(!name||!phone||(!clearAll&&(!Number.isFinite(requested)||requested<=0)))return res.status(400).json({success:false,error:'Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„ØªØ³Ø¯ÙŠØ¯ ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});const client=await pool.connect();try{await client.query('begin');const debts=await client.query(`select task_id,amount_total,amount_paid,greatest(0,coalesce(amount_total,0)-coalesce(amount_paid,0)) balance from tasks where coalesce(customer_name,'')=$1 and coalesce(customer_phone,'')=$2 and coalesce(amount_total,0)>coalesce(amount_paid,0) and status<>'CANCELLED' order by created_at,task_id for update`,[name,phone]);const total=debts.rows.reduce((s,x)=>s+Number(x.balance),0);if(total<=0){await client.query('rollback');return res.status(400).json({success:false,error:'Ù„Ø§ ÙŠÙˆØ¬Ø¯ Ù…Ø¨Ù„Øº Ù…ØªØ¨Ù‚Ù Ø¹Ù„Ù‰ Ù‡Ø°Ø§ Ø§Ù„Ø·Ø§Ù„Ø¨'});}let remaining=clearAll?total:Math.min(requested,total),paid=remaining;for(const d of debts.rows){if(remaining<=0)break;const part=Math.min(remaining,Number(d.balance));await client.query('update tasks set amount_paid=coalesce(amount_paid,0)+$1,updated_at=now() where task_id=$2',[part,d.task_id]);remaining-=part;}await client.query('insert into debt_payments(customer_name,customer_phone,amount,payment_kind,notes,created_by) values($1,$2,$3,$4,$5,$6)',[name,phone,paid,clearAll||paid===total?'FULL':'PARTIAL',String(req.body.notes||'').trim(),req.user.userId]);await client.query('commit');res.json({success:true,paidAmount:paid,remainingBalance:Math.max(0,total-paid),message:total-paid<=0?'ØªÙ… ØªØµÙÙŠØ± Ø§Ù„Ø­Ø³Ø§Ø¨':'ØªÙ… ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ø¯ÙØ¹Ø© ÙˆØªØ­Ø¯ÙŠØ« Ø§Ù„Ø±ØµÙŠØ¯'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.get('/api/admin/debt-payments',auth,admin,async(_req,res)=>{const r=await pool.query('select p.*,u.full_name created_by_name from debt_payments p left join users u on u.user_id=p.created_by order by p.created_at desc limit 500');res.json({success:true,payments:r.rows});});

function dateRange(req){
  const today=new Date().toISOString().slice(0,10);
  return {from:/^\d{4}-\d{2}-\d{2}$/.test(req.query.from||'')?req.query.from:today,to:/^\d{4}-\d{2}-\d{2}$/.test(req.query.to||'')?req.query.to:today};
}
app.post('/api/accounting/entries',auth,accounting,async(req,res)=>{
  const type=['INCOME','EXPENSE'].includes(req.body.entryType)?req.body.entryType:null;
  const category=['SALES','SALARY','RENT','ELECTRICITY','POS_COMMISSION','SUPPLIES','PARTNER_SHARE','OTHER'].includes(req.body.category)?req.body.category:null;
  const method=['CASH','GREEN_CARD','BLACK_CARD','BANK'].includes(req.body.paymentMethod)?req.body.paymentMethod:'CASH';
  const amount=Number(req.body.amount);
  if(!type||!category||!Number.isFinite(amount)||amount<0)return res.status(400).json({success:false,error:'Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„Ø­Ø±ÙƒØ© Ø§Ù„Ù…Ø§Ù„ÙŠØ© ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});
  const r=await pool.query('insert into financial_entries(entry_date,entry_type,category,description,amount,payment_method,created_by,spent_by,entry_source) values(coalesce($1,current_date),$2,$3,$4,$5,$6,$7,$8,$9) returning *',[req.body.entryDate||null,type,category,String(req.body.description||'').trim(),amount,method,req.user.userId,String(req.body.spentBy||'').trim()||null,'MANUAL']);
  res.json({success:true,entry:r.rows[0]});
});
const DAILY_INCOME_DESCRIPTION='جرد الوارد اليومي';
function displayFinancialDescription(entry){
  if(entry.entry_source==='DAILY_CLOSING'&&entry.entry_type==='INCOME'&&entry.category==='SALES'
    &&entry.description==='Ø¬Ø±Ø¯ Ø§Ù„ÙˆØ§Ø±Ø¯ Ø§Ù„ÙŠÙˆÙ…ÙŠ')return DAILY_INCOME_DESCRIPTION;
  return displayPartnerShareDescription(entry);
}
function displayPartnerShareDescription(entry){
  const prefix='ØªØ³Ø¯ÙŠØ¯ Ø­ØµØ© Ø§Ù„Ø´Ø±ÙŠÙƒ: ';
  if(entry.category!=='PARTNER_SHARE'||!entry.description?.startsWith(prefix))return entry.description;
  const original=entry.description.slice(prefix.length);
  const settlement=original.replace(/ â€” ØªØ³ÙˆÙŠØ© (\d{4}-\d{2}-\d{2}) Ø¥Ù„Ù‰ (\d{4}-\d{2}-\d{2})(?: â€” )?/,(_match,from,to)=>` — تسوية ${from} إلى ${to}${_match.endsWith(' â€” ')?' — ':''}`);
  return 'تسديد حصة الشريك: '+(settlement===original?original.replace(' â€” ',' — '):settlement);
}
app.get('/api/accounting/entries',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const r=await pool.query(`select f.*,u.full_name created_by_name from financial_entries f left join users u on u.user_id=f.created_by where entry_date between $1 and $2 and f.deleted_at is null order by entry_date desc,created_at desc limit 1000`,[from,to]);res.json({success:true,entries:r.rows.map(entry=>({...entry,description:displayFinancialDescription(entry)})),from,to});});
app.patch('/api/accounting/entries/:id',auth,admin,async(req,res)=>{const type=['INCOME','EXPENSE'].includes(req.body.entryType)?req.body.entryType:null,category=['SALES','SALARY','RENT','ELECTRICITY','POS_COMMISSION','SUPPLIES','OTHER'].includes(req.body.category)?req.body.category:null,method=['CASH','GREEN_CARD','BLACK_CARD','BANK'].includes(req.body.paymentMethod)?req.body.paymentMethod:'CASH',amount=Number(req.body.amount),date=/^\d{4}-\d{2}-\d{2}$/.test(req.body.entryDate||'')?req.body.entryDate:null;if(!type||!category||!date||!Number.isFinite(amount)||amount<0)return res.status(400).json({success:false,error:'Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„Ø­Ø±ÙƒØ© Ø§Ù„Ù…Ø§Ù„ÙŠØ© ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});const client=await pool.connect();try{await client.query('begin');const old=await client.query('select * from financial_entries where entry_id=$1 and deleted_at is null for update',[req.params.id]);if(!old.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ø§Ù„Ù‚ÙŠØ¯ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯ Ø£Ùˆ Ù…Ø­Ø°ÙˆÙ'});}const updated=await client.query('update financial_entries set entry_date=$1,entry_type=$2,category=$3,description=$4,amount=$5,payment_method=$6,spent_by=$7,updated_at=now(),updated_by=$8 where entry_id=$9 returning *',[date,type,category,String(req.body.description||'').trim(),amount,method,String(req.body.spentBy||'').trim()||null,req.user.userId,req.params.id]);await client.query("insert into financial_entry_audit(entry_id,action,old_values,new_values,changed_by) values($1,'UPDATE',$2,$3,$4)",[req.params.id,old.rows[0],updated.rows[0],req.user.userId]);await client.query('commit');res.json({success:true,entry:updated.rows[0]});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.delete('/api/accounting/entries/:id',auth,admin,async(req,res)=>{const client=await pool.connect();try{await client.query('begin');const old=await client.query('select * from financial_entries where entry_id=$1 and deleted_at is null for update',[req.params.id]);if(!old.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ø§Ù„Ù‚ÙŠØ¯ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯ Ø£Ùˆ Ù…Ø­Ø°ÙˆÙ'});}await client.query('update financial_entries set deleted_at=now(),deleted_by=$1 where entry_id=$2',[req.user.userId,req.params.id]);await client.query("insert into financial_entry_audit(entry_id,action,old_values,changed_by) values($1,'DELETE',$2,$3)",[req.params.id,old.rows[0],req.user.userId]);await client.query('commit');res.json({success:true,message:'ØªÙ… Ø­Ø°Ù Ø§Ù„Ù‚ÙŠØ¯ Ù…Ø¹ Ø­ÙØ¸Ù‡ ÙÙŠ Ø³Ø¬Ù„ Ø§Ù„ØªØ¯Ù‚ÙŠÙ‚'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.post('/api/staff/daily-closing',auth,async(req,res)=>{
  const reportDate=/^\d{4}-\d{2}-\d{2}$/.test(req.body.reportDate||'')?req.body.reportDate:null;
  const income=Number(req.body.incomeAmount||0),expense=Number(req.body.expenseAmount||0);
  const category=['SALARY','RENT','ELECTRICITY','POS_COMMISSION','SUPPLIES','OTHER'].includes(req.body.expenseCategory)?req.body.expenseCategory:'OTHER';
  const description=String(req.body.description||'').trim(),spentBy=String(req.body.spentBy||'').trim();
  if(!reportDate||!Number.isFinite(income)||income<0||!Number.isFinite(expense)||expense<0||(!income&&!expense))return res.status(400).json({success:false,error:'Ø­Ø¯Ø¯ Ø§Ù„ØªØ§Ø±ÙŠØ® ÙˆØ£Ø¯Ø®Ù„ Ù…Ø¨Ù„Øº ÙˆØ§Ø±Ø¯ Ø£Ùˆ Ù…ØµØ±ÙˆÙ ØµØ­ÙŠØ­'});
  if(expense>0&&(!spentBy||!description))return res.status(400).json({success:false,error:'Ø¹Ù†Ø¯ ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ù…ØµØ±ÙˆÙ ÙŠØ¬Ø¨ Ø°ÙƒØ± Ù…Ù† ØµØ±Ù ÙˆÙ†ÙˆØ¹/ØªÙØ§ØµÙŠÙ„ Ø§Ù„ØµØ±Ù'});
  const client=await pool.connect();
  try{
    await client.query('begin');
    const entries=[];
    if(income>0){const r=await client.query("insert into financial_entries(entry_date,entry_type,category,description,amount,payment_method,created_by,entry_source) values($1,'INCOME','SALES',$2,$3,'CASH',$4,'DAILY_CLOSING') returning *",[reportDate,description||DAILY_INCOME_DESCRIPTION,income,req.user.userId]);entries.push(r.rows[0]);}
    if(expense>0){const r=await client.query("insert into financial_entries(entry_date,entry_type,category,description,amount,payment_method,created_by,spent_by,entry_source) values($1,'EXPENSE',$2,$3,$4,'CASH',$5,$6,'DAILY_CLOSING') returning *",[reportDate,category,description,expense,req.user.userId,spentBy]);entries.push(r.rows[0]);}
    await client.query('commit');
    res.json({success:true,entries,message:'تم تسجيل الجرد اليومي بنجاح'});
  }catch(e){await client.query('rollback');throw e;}finally{client.release();}
});
app.get('/api/accounting/trends',auth,accounting,async(req,res)=>{
  const {from,to}=dateRange(req),group=['day','week','month','year'].includes(req.query.group)?req.query.group:'day';
  const trunc={day:'day',week:'week',month:'month',year:'year'}[group];
  const r=await pool.query(`select date_trunc('${trunc}',entry_date)::date period,
    coalesce(sum(amount) filter(where entry_type='INCOME'),0) income,
    coalesce(sum(amount) filter(where entry_type='EXPENSE'),0) expenses
    from financial_entries where entry_date between $1 and $2 and deleted_at is null group by 1 order by 1`,[from,to]);
  res.json({success:true,from,to,group,points:r.rows.map(x=>({period:x.period,income:Number(x.income),expenses:Number(x.expenses),profit:Number(x.income)-Number(x.expenses)}))});
});
app.post('/api/accounting/pos',auth,accounting,async(req,res)=>{
  const card=['GREEN_CARD','BLACK_CARD'].includes(req.body.cardType)?req.body.cardType:null,direction=req.body.direction==='OUT'?'OUT':'IN';
  const transfer=Number(req.body.transferAmount),commission=Number(req.body.commission||0);
  if(!card||!Number.isFinite(transfer)||transfer<0||!Number.isFinite(commission)||commission<0)return res.status(400).json({success:false,error:'Ø¨ÙŠØ§Ù†Ø§Øª Ø­Ø±ÙƒØ© POS ØºÙŠØ± ØµØ­ÙŠØ­Ø©'});
  const r=await pool.query('insert into pos_transactions(transaction_date,card_type,direction,transfer_amount,commission,notes,created_by) values(coalesce($1,current_date),$2,$3,$4,$5,$6,$7) returning *',[req.body.transactionDate||null,card,direction,transfer,commission,String(req.body.notes||'').trim(),req.user.userId]);res.json({success:true,transaction:r.rows[0]});
});
app.get('/api/accounting/pos',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const r=await pool.query(`select p.*,u.full_name created_by_name from pos_transactions p left join users u on u.user_id=p.created_by where transaction_date between $1 and $2 order by transaction_date desc,created_at desc limit 1000`,[from,to]);res.json({success:true,transactions:r.rows,from,to});});
app.get('/api/accounting/summary',auth,accounting,async(req,res)=>{
  const {from,to}=dateRange(req);
  const [f,p,partners]=await Promise.all([
    pool.query(`select coalesce(sum(amount) filter(where entry_type='INCOME'),0) income,coalesce(sum(amount) filter(where entry_type='EXPENSE'),0) expenses,
      coalesce(sum(amount) filter(where entry_type='EXPENSE' and category<>'PARTNER_SHARE'),0) operating_expenses,
      coalesce(sum(amount) filter(where entry_type='EXPENSE' and category='PARTNER_SHARE'),0) partner_distributions,
      coalesce(sum(case when payment_method='CASH' then case when entry_type='INCOME' then amount else -amount end else 0 end),0) cash_net,
      coalesce(sum(case when payment_method='GREEN_CARD' then case when entry_type='INCOME' then amount else -amount end else 0 end),0) green_net,
      coalesce(sum(case when payment_method='BLACK_CARD' then case when entry_type='INCOME' then amount else -amount end else 0 end),0) black_net
      from financial_entries where entry_date between $1 and $2 and deleted_at is null`,[from,to]),
    pool.query(`select coalesce(sum(commission),0) commissions,
      coalesce(sum(case when card_type='GREEN_CARD' then case when direction='IN' then transfer_amount else -transfer_amount end else 0 end),0) green_transfers,
      coalesce(sum(case when card_type='BLACK_CARD' then case when direction='IN' then transfer_amount else -transfer_amount end else 0 end),0) black_transfers
      from pos_transactions where transaction_date between $1 and $2`,[from,to]),
    pool.query(`select p.partner_id,p.partner_name,p.share_percent,coalesce(sum(pp.amount) filter(where coalesce(pp.settlement_from,pp.payment_date)>=$1 and coalesce(pp.settlement_to,pp.payment_date)<=$2),0) amount_paid,count(pp.payment_id) filter(where coalesce(pp.settlement_from,pp.payment_date)>=$1 and coalesce(pp.settlement_to,pp.payment_date)<=$2)::integer payment_count from partners p left join partner_payments pp using(partner_id) where p.is_active=true group by p.partner_id order by p.partner_id`,[from,to])
  ]);
  const a=f.rows[0],b=p.rows[0],distributableProfit=Number(a.income)-Number(a.operating_expenses)+Number(b.commissions),netProfit=Number(a.income)-Number(a.expenses)+Number(b.commissions);
  res.json({success:true,from,to,income:Number(a.income),expenses:Number(a.expenses),operatingExpenses:Number(a.operating_expenses),partnerDistributions:Number(a.partner_distributions),posCommissions:Number(b.commissions),distributableProfit,netProfit,cash:Number(a.cash_net),greenCard:Number(a.green_net)+Number(b.green_transfers),blackCard:Number(a.black_net)+Number(b.black_transfers),partners:partners.rows.map(x=>{const share=Math.max(0,distributableProfit)*Number(x.share_percent)/100,paid=Number(x.amount_paid||0);return {...x,profitShare:share,amountPaid:paid,remaining:share-paid,paymentCount:Number(x.payment_count||0)};})});
});
app.get('/api/accounting/partners',auth,accounting,async(_req,res)=>{const r=await pool.query('select * from partners where is_active=true order by partner_id');res.json({success:true,partners:r.rows});});
app.post('/api/accounting/partners',auth,admin,async(req,res)=>{const name=String(req.body.partnerName||'').trim(),share=Number(req.body.sharePercent);if(!name||!Number.isFinite(share)||share<=0||share>100)return res.status(400).json({success:false,error:'Ø§Ø³Ù… Ø§Ù„Ø´Ø±ÙŠÙƒ ÙˆØ§Ù„Ù†Ø³Ø¨Ø© Ø§Ù„ØµØ­ÙŠØ­Ø© Ù…Ø·Ù„ÙˆØ¨Ø§Ù†'});const total=await pool.query('select coalesce(sum(share_percent),0) total from partners where is_active=true');if(Number(total.rows[0].total)+share>100)return res.status(400).json({success:false,error:'Ù…Ø¬Ù…ÙˆØ¹ Ù†Ø³Ø¨ Ø§Ù„Ø´Ø±ÙƒØ§Ø¡ Ù„Ø§ ÙŠÙ…ÙƒÙ† Ø£Ù† ÙŠØªØ¬Ø§ÙˆØ² 100%'});const r=await pool.query('insert into partners(partner_name,share_percent) values($1,$2) returning *',[name,share]);res.json({success:true,partner:r.rows[0]});});
app.post('/api/accounting/partners/:id/settle',auth,accounting,async(req,res)=>{const amount=Number(req.body.amount),method=['CASH','GREEN_CARD','BLACK_CARD','BANK'].includes(req.body.paymentMethod)?req.body.paymentMethod:'CASH',paymentDate=/^\d{4}-\d{2}-\d{2}$/.test(req.body.paymentDate||'')?req.body.paymentDate:null,settlementFrom=/^\d{4}-\d{2}-\d{2}$/.test(req.body.settlementFrom||'')?req.body.settlementFrom:null,settlementTo=/^\d{4}-\d{2}-\d{2}$/.test(req.body.settlementTo||'')?req.body.settlementTo:null,notes=String(req.body.notes||'').trim();if(!Number.isFinite(amount)||amount<=0)return res.status(400).json({success:false,error:'أدخل مبلغ تسديد صحيح'});if(!settlementFrom||!settlementTo||settlementFrom>settlementTo)return res.status(400).json({success:false,error:'حدد أسبوع التسوية بصورة صحيحة'});const client=await pool.connect();try{await client.query('begin');const partner=await client.query('select partner_id,partner_name from partners where partner_id=$1 and is_active=true for update',[req.params.id]);if(!partner.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'الشريك غير موجود أو غير فعال'});}const name=partner.rows[0].partner_name,payment=await client.query('insert into partner_payments(partner_id,payment_date,amount,payment_method,notes,created_by,settlement_from,settlement_to) values($1,coalesce($2,current_date),$3,$4,$5,$6,$7,$8) returning *',[req.params.id,paymentDate,amount,method,notes,req.user.userId,settlementFrom,settlementTo]);const entry=await client.query("insert into financial_entries(entry_date,entry_type,category,description,amount,payment_method,created_by,spent_by,entry_source,partner_payment_id) values(coalesce($1,current_date),'EXPENSE','PARTNER_SHARE',$2,$3,$4,$5,$6,'PARTNER_PAYMENT',$7) returning *",[paymentDate,`تسديد حصة الشريك: ${name} — تسوية ${settlementFrom} إلى ${settlementTo}${notes?` — ${notes}`:''}`,amount,method,req.user.userId,name,payment.rows[0].payment_id]);await client.query('update partner_payments set financial_entry_id=$1 where payment_id=$2',[entry.rows[0].entry_id,payment.rows[0].payment_id]);await client.query('commit');res.json({success:true,payment:payment.rows[0],entry:entry.rows[0],message:'تم تسجيل التسديد كمصروف حصة شريك، وتحديث رصيده للأسبوع المحدد'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.post('/api/accounting/partners/:id/payments',auth,accounting,async(req,res)=>{const amount=Number(req.body.amount),method=['CASH','GREEN_CARD','BLACK_CARD','BANK'].includes(req.body.paymentMethod)?req.body.paymentMethod:'CASH',paymentDate=/^\d{4}-\d{2}-\d{2}$/.test(req.body.paymentDate||'')?req.body.paymentDate:null,notes=String(req.body.notes||'').trim();if(!Number.isFinite(amount)||amount<=0)return res.status(400).json({success:false,error:'أدخل مبلغ تسديد صحيح'});const client=await pool.connect();try{await client.query('begin');const partner=await client.query('select partner_id,partner_name from partners where partner_id=$1 and is_active=true for update',[req.params.id]);if(!partner.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'الشريك غير موجود أو غير فعال'});}const name=partner.rows[0].partner_name,payment=await client.query('insert into partner_payments(partner_id,payment_date,amount,payment_method,notes,created_by) values($1,coalesce($2,current_date),$3,$4,$5,$6) returning *',[req.params.id,paymentDate,amount,method,notes,req.user.userId]);const entry=await client.query("insert into financial_entries(entry_date,entry_type,category,description,amount,payment_method,created_by,spent_by,entry_source,partner_payment_id) values(coalesce($1,current_date),'EXPENSE','PARTNER_SHARE',$2,$3,$4,$5,$6,'PARTNER_PAYMENT',$7) returning *",[paymentDate,`تسديد حصة الشريك: ${name}${notes?` — ${notes}`:''}`,amount,method,req.user.userId,name,payment.rows[0].payment_id]);await client.query('update partner_payments set financial_entry_id=$1 where payment_id=$2',[entry.rows[0].entry_id,payment.rows[0].payment_id]);await client.query('commit');res.json({success:true,payment:payment.rows[0],entry:entry.rows[0],message:'تم تسجيل التسديد كمصروف حصة شريك وخصمه من الجرد'});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.get('/api/accounting/partner-payments',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const r=await pool.query(`select pp.*,p.partner_name,u.full_name created_by_name from partner_payments pp join partners p using(partner_id) left join users u on u.user_id=pp.created_by where pp.payment_date between $1 and $2 order by payment_date desc,pp.created_at desc limit 1000`,[from,to]);res.json({success:true,payments:r.rows,from,to});});
app.get('/api/accounting/partner-report-v2',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const [base,partners,pos]=await Promise.all([pool.query(`select coalesce(sum(amount) filter(where entry_type='INCOME'),0) income,coalesce(sum(amount) filter(where entry_type='EXPENSE' and category<>'PARTNER_SHARE'),0) operating_expenses from financial_entries where entry_date between $1 and $2 and deleted_at is null`,[from,to]),pool.query(`select p.partner_id,p.partner_name,p.share_percent,coalesce(sum(pp.amount) filter(where coalesce(pp.settlement_from,pp.payment_date)>=$1 and coalesce(pp.settlement_to,pp.payment_date)<=$2),0) amount_paid,count(pp.payment_id) filter(where coalesce(pp.settlement_from,pp.payment_date)>=$1 and coalesce(pp.settlement_to,pp.payment_date)<=$2)::integer payment_count from partners p left join partner_payments pp using(partner_id) where p.is_active=true group by p.partner_id order by p.partner_id`,[from,to]),pool.query('select coalesce(sum(commission),0) commissions from pos_transactions where transaction_date between $1 and $2',[from,to])]);const income=Number(base.rows[0].income),operatingExpenses=Number(base.rows[0].operating_expenses),commissions=Number(pos.rows[0].commissions),distributableProfit=income-operatingExpenses+commissions;res.json({success:true,from,to,income,operatingExpenses,commissions,distributableProfit,partners:partners.rows.map(x=>{const accruedShare=Math.max(0,distributableProfit)*Number(x.share_percent)/100,paidAmount=Number(x.amount_paid||0);return {...x,accruedShare,paidAmount,remaining:accruedShare-paidAmount,paymentCount:Number(x.payment_count||0)};})});});
app.get('/api/accounting/partner-report',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const [base,partners]=await Promise.all([pool.query(`select coalesce(sum(amount) filter(where entry_type='INCOME'),0) income,coalesce(sum(amount) filter(where entry_type='EXPENSE' and category<>'PARTNER_SHARE'),0) operating_expenses from financial_entries where entry_date between $1 and $2 and deleted_at is null`,[from,to]),pool.query(`select p.partner_id,p.partner_name,p.share_percent,coalesce(sum(pp.amount) filter(where pp.payment_date between $1 and $2),0) amount_paid,count(pp.payment_id) filter(where pp.payment_date between $1 and $2)::integer payment_count from partners p left join partner_payments pp using(partner_id) where p.is_active=true group by p.partner_id order by p.partner_id`,[from,to])]);const pos=await pool.query('select coalesce(sum(commission),0) commissions from pos_transactions where transaction_date between $1 and $2',[from,to]),income=Number(base.rows[0].income),operatingExpenses=Number(base.rows[0].operating_expenses),commissions=Number(pos.rows[0].commissions),distributableProfit=income-operatingExpenses+commissions;res.json({success:true,from,to,income,operatingExpenses,commissions,distributableProfit,partners:partners.rows.map(x=>{const accruedShare=Math.max(0,distributableProfit)*Number(x.share_percent)/100,paidAmount=Number(x.amount_paid||0);return {...x,accruedShare,paidAmount,remaining:accruedShare-paidAmount,paymentCount:Number(x.payment_count||0)};})});});
app.post('/api/accounting/pos-closing',auth,accounting,async(req,res)=>{const vals=['cashAmount','greenCardAmount','blackCardAmount'].map(k=>Math.max(0,Number(req.body[k]||0)));const r=await pool.query(`insert into pos_daily_closings(closing_date,cash_amount,green_card_amount,black_card_amount,notes,created_by) values(coalesce($1,current_date),$2,$3,$4,$5,$6) on conflict(closing_date) do update set cash_amount=excluded.cash_amount,green_card_amount=excluded.green_card_amount,black_card_amount=excluded.black_card_amount,notes=excluded.notes,created_by=excluded.created_by,updated_at=now() returning *`,[req.body.closingDate||null,...vals,String(req.body.notes||'').trim(),req.user.userId]);res.json({success:true,closing:r.rows[0]});});
app.get('/api/accounting/pos-closing',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req);const r=await pool.query('select * from pos_daily_closings where closing_date between $1 and $2 order by closing_date desc',[from,to]);res.json({success:true,closings:r.rows});});

app.get('/api/notifications/public',async(_req,res)=>{const r=await pool.query("select notification_id,message,audience,created_at from notifications where is_active=true and audience in ('ALL','STUDENTS') and starts_at<=now() and (ends_at is null or ends_at>now()) order by created_at desc limit 10");res.json({success:true,notifications:r.rows});});
app.get('/api/notifications/staff',auth,async(_req,res)=>{const r=await pool.query("select notification_id,message,audience,created_at from notifications where is_active=true and audience in ('ALL','STAFF') and starts_at<=now() and (ends_at is null or ends_at>now()) order by created_at desc limit 20");res.json({success:true,notifications:r.rows});});
app.get('/api/admin/notifications',auth,admin,async(_req,res)=>{const r=await pool.query('select notification_id,message,audience,is_active,created_at from notifications order by created_at desc limit 100');res.json({success:true,notifications:r.rows});});
app.post('/api/admin/notifications',auth,admin,async(req,res)=>{const audience=['ALL','STUDENTS','STAFF'].includes(req.body.audience)?req.body.audience:'ALL',message=String(req.body.message||'').trim();if(!message)return res.status(400).json({success:false,error:'Ù†Øµ Ø§Ù„Ø¥Ø´Ø¹Ø§Ø± Ù…Ø·Ù„ÙˆØ¨'});const r=await pool.query('insert into notifications(audience,message,ends_at,created_by) values($1,$2,$3,$4) returning *',[audience,message,req.body.endsAt||null,req.user.userId]);res.json({success:true,notification:r.rows[0]});});
app.delete('/api/admin/notifications/:id',auth,admin,async(req,res)=>{await pool.query('update notifications set is_active=false where notification_id=$1',[req.params.id]);res.json({success:true});});
app.get('/api/advertisements',async(req,res)=>{const target=['HOME','STUDENTS'].includes(req.query.target)?req.query.target:'HOME';const r=await pool.query("select advertisement_id,title,image_path,target,starts_at,ends_at from advertisements where is_active=true and target in ('ALL',$1) and starts_at<=now() and (ends_at is null or ends_at>now()) order by created_at desc",[target]);res.json({success:true,advertisements:r.rows});});
app.get('/api/staff/advertisements',auth,async(_req,res)=>{const r=await pool.query('select * from advertisements order by created_at desc limit 200');res.json({success:true,advertisements:r.rows});});
app.post('/api/staff/advertisements',auth,upload.single('image'),async(req,res)=>{if(!req.file||!String(req.file.mimetype).startsWith('image/'))return res.status(400).json({success:false,error:'Ø§Ø®ØªØ± ØµÙˆØ±Ø© Ø¥Ø¹Ù„Ø§Ù†'});const stored=await storeFile(req.file,'advertisements');try{const target=['ALL','HOME','STUDENTS'].includes(req.body.target)?req.body.target:'ALL',r=await pool.query('insert into advertisements(title,image_path,storage_path,target,starts_at,ends_at,created_by) values($1,$2,$3,$4,coalesce($5,now()),$6,$7) returning *',[String(req.body.title||req.file.originalname).trim(),stored.url,stored.storagePath,target,req.body.startsAt||null,req.body.endsAt||null,req.user.userId]);res.json({success:true,advertisement:r.rows[0]});}catch(e){await removeStored(stored.storagePath,stored.url);throw e;}});
app.delete('/api/staff/advertisements/:id',auth,async(req,res)=>{const r=await pool.query('update advertisements set is_active=false where advertisement_id=$1 returning advertisement_id',[req.params.id]);res.json({success:Boolean(r.rowCount)});});
app.post('/api/admin/employee-adjustments',auth,admin,async(req,res)=>{const userId=Number(req.body.userId),type=req.body.type==='DEDUCTION'?'DEDUCTION':'BONUS',amount=Number(req.body.amount),reason=String(req.body.reason||'').trim();if(!userId||!Number.isFinite(amount)||amount<=0||!reason)return res.status(400).json({success:false,error:'Ø§Ù„Ù…ÙˆØ¸Ù ÙˆØ§Ù„Ù…Ø¨Ù„Øº ÙˆØ§Ù„Ø³Ø¨Ø¨ Ù…Ø·Ù„ÙˆØ¨Ø©'});const client=await pool.connect();try{await client.query('begin');const r=await client.query('insert into employee_adjustments(user_id,adjustment_type,amount,reason,effective_date,created_by) values($1,$2,$3,$4,coalesce($5,current_date),$6) returning *',[userId,type,amount,reason,req.body.effectiveDate||null,req.user.userId]);await client.query('insert into user_notifications(user_id,title,message,notification_type,reference_type,reference_id) values($1,$2,$3,$4,$5,$6)',[userId,type==='BONUS'?'Ù…ÙƒØ§ÙØ£Ø© Ù…Ø§Ù„ÙŠØ©':'Ø®ØµÙ… Ù…Ø§Ù„ÙŠ',`${reason} â€” ${amount.toLocaleString('ar-IQ')} Ø¯.Ø¹`,type,'ADJUSTMENT',r.rows[0].adjustment_id]);await client.query('commit');res.json({success:true,adjustment:r.rows[0]});}catch(e){await client.query('rollback');throw e;}finally{client.release();}});
app.get('/api/admin/employee-adjustments',auth,admin,async(req,res)=>{const {from,to}=dateRange(req),r=await pool.query('select a.*,u.full_name employee_name,c.full_name created_by_name from employee_adjustments a join users u on u.user_id=a.user_id left join users c on c.user_id=a.created_by where a.effective_date between $1 and $2 order by a.effective_date desc,a.created_at desc',[from,to]);res.json({success:true,adjustments:r.rows});});
app.patch('/api/admin/employee-adjustments/:id/cancel',auth,admin,async(req,res)=>{const r=await pool.query("update employee_adjustments set status='CANCELLED' where adjustment_id=$1 returning adjustment_id",[req.params.id]);res.json({success:Boolean(r.rowCount)});});
app.get('/api/staff/my-finance',auth,async(req,res)=>{const {from,to}=dateRange(req),[p,a,n]=await Promise.all([payrollReport(from,to),pool.query("select * from employee_adjustments where user_id=$1 and effective_date between $2 and $3 order by effective_date desc",[req.user.userId,from,to]),pool.query('select * from user_notifications where user_id=$1 order by created_at desc limit 50',[req.user.userId])]);res.json({success:true,payroll:p.rows.find(x=>Number(x.user_id)===Number(req.user.userId))||null,adjustments:a.rows,notifications:n.rows});});
app.patch('/api/staff/notifications/:id/read',auth,async(req,res)=>{await pool.query('update user_notifications set is_read=true where notification_id=$1 and user_id=$2',[req.params.id,req.user.userId]);res.json({success:true});});
app.post('/api/admin/operational-reset/:kind',auth,admin,async(req,res)=>{const kind=req.params.kind;let result;if(kind==='chats')result=await pool.query('update chat_conversations set archived_at=now(),status=\'CLOSED\' where archived_at is null');else if(kind==='notifications')result=await pool.query('update notifications set is_active=false where is_active=true');else if(kind==='print-files')result=await pool.query("update student_print_files set archived_at=now() where archived_at is null and status in ('COMPLETED','CANCELLED')");else if(kind==='tasks')result=await pool.query("update tasks set archived_at=now(),updated_at=now() where archived_at is null and status in ('COMPLETED','CANCELLED')");else return res.status(400).json({success:false,error:'Ù†ÙˆØ¹ Ø§Ù„ØªØµÙÙŠØ± ØºÙŠØ± ØµØ­ÙŠØ­'});res.json({success:true,count:result.rowCount,message:'ØªÙ…Øª Ø£Ø±Ø´ÙØ© Ø§Ù„Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„ØªØ´ØºÙŠÙ„ÙŠØ© Ø¨Ù†Ø¬Ø§Ø­ØŒ ÙˆÙ„Ù… ØªØªØ£Ø«Ø± Ø§Ù„Ø­Ø³Ø§Ø¨Ø§Øª Ø§Ù„Ù…Ø§Ù„ÙŠØ©'});});

app.post('/api/chat/start',async(req,res)=>{const name=String(req.body.studentName||'').trim(),phone=String(req.body.phone||'').trim();if(!name||!phone)return res.status(400).json({success:false,error:'Ø§Ù„Ø§Ø³Ù… ÙˆØ±Ù‚Ù… Ø§Ù„Ù‡Ø§ØªÙ Ù…Ø·Ù„ÙˆØ¨Ø§Ù†'});const r=await pool.query('insert into chat_conversations(student_name,phone) values($1,$2) returning conversation_id,public_token',[name,phone]);res.json({success:true,...r.rows[0]});});
app.get('/api/chat/:token/messages',async(req,res)=>{const c=await pool.query('select conversation_id,student_name,phone,status,closed_at from chat_conversations where public_token=$1 and archived_at is null',[req.params.token]);if(!c.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const m=await pool.query("select m.message_id,m.sender_type,coalesce(u.full_name,case when m.sender_type='STUDENT' then 'Ø§Ù„Ø·Ø§Ù„Ø¨' else 'ÙƒØ§Ø¯Ø± Ø§Ù„Ù…ÙƒØªØ¨Ø©' end) sender_name,m.message_text,m.attachment_name,m.attachment_path,m.attachment_type,m.created_at from chat_messages m left join users u on u.user_id=m.sender_user_id where m.conversation_id=$1 order by m.created_at",[c.rows[0].conversation_id]);await pool.query('update chat_conversations set student_last_read_at=now() where conversation_id=$1',[c.rows[0].conversation_id]);res.json({success:true,conversation:c.rows[0],messages:m.rows});});
app.post('/api/chat/:token/messages',upload.single('attachment'),async(req,res)=>{const c=await pool.query("select conversation_id from chat_conversations where public_token=$1 and status<>'CLOSED' and archived_at is null",[req.params.token]);if(!c.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© Ù…ØºÙ„Ù‚Ø© Ø£Ùˆ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const text=String(req.body.message||'').trim();if(!text&&!req.file)return res.status(400).json({success:false,error:'Ø§ÙƒØªØ¨ Ø±Ø³Ø§Ù„Ø© Ø£Ùˆ Ø£Ø±ÙÙ‚ Ù…Ù„ÙØ§Ù‹'});const stored=req.file?await storeFile(req.file,'chat-files'):null;const r=await pool.query("insert into chat_messages(conversation_id,sender_type,message_text,attachment_name,attachment_path,attachment_storage_path,attachment_type) values($1,'STUDENT',$2,$3,$4,$5,$6) returning message_id",[c.rows[0].conversation_id,text,req.file?.originalname||null,stored?.url||null,stored?.storagePath||null,req.file?.mimetype||null]);await pool.query("update chat_conversations set status=case when claimed_by is null then 'OPEN' else 'CLAIMED' end,updated_at=now() where conversation_id=$1",[c.rows[0].conversation_id]);res.json({success:true,messageId:r.rows[0].message_id});});
app.get('/api/staff/chats',auth,async(_req,res)=>{const r=await pool.query(`select c.*,owner.full_name claimed_by_name,count(m.message_id) message_count,max(m.created_at) last_message,count(m.message_id) filter(where m.sender_type='STUDENT' and m.created_at>coalesce(c.staff_last_read_at,'epoch')) unread_count from chat_conversations c left join chat_messages m using(conversation_id) left join users owner on owner.user_id=c.claimed_by where c.archived_at is null group by c.conversation_id,owner.full_name order by case c.status when 'OPEN' then 0 when 'CLAIMED' then 1 when 'WAITING_STUDENT' then 2 else 3 end,coalesce(max(m.created_at),c.created_at) desc`);res.json({success:true,conversations:r.rows});});
app.get('/api/staff/chats/:id/messages',auth,async(req,res)=>{const m=await pool.query("select m.message_id,m.sender_type,coalesce(u.full_name,case when m.sender_type='STUDENT' then 'Ø§Ù„Ø·Ø§Ù„Ø¨' else 'ÙƒØ§Ø¯Ø± Ø§Ù„Ù…ÙƒØªØ¨Ø©' end) sender_name,m.message_text,m.attachment_name,m.attachment_path,m.attachment_type,m.created_at from chat_messages m left join users u on u.user_id=m.sender_user_id where m.conversation_id=$1 order by m.created_at",[req.params.id]);await pool.query('update chat_conversations set staff_last_read_at=now() where conversation_id=$1',[req.params.id]);res.json({success:true,messages:m.rows});});
app.patch('/api/staff/chats/:id/claim',auth,async(req,res)=>{const r=await pool.query("update chat_conversations set claimed_by=$1,claimed_at=coalesce(claimed_at,now()),status='CLAIMED',updated_at=now() where conversation_id=$2 and status<>'CLOSED' and (claimed_by is null or claimed_by=$1) returning conversation_id",[req.user.userId,req.params.id]);if(!r.rowCount)return res.status(409).json({success:false,error:'Ø§Ø³ØªÙ„Ù… Ù‡Ø°Ù‡ Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© Ù…ÙˆØ¸Ù Ø¢Ø®Ø±'});await pool.query("insert into chat_events(conversation_id,action,performed_by) values($1,'CLAIMED',$2)",[req.params.id,req.user.userId]);res.json({success:true});});
app.post('/api/staff/chats/:id/messages',auth,upload.single('attachment'),async(req,res)=>{const text=String(req.body.message||'').trim();if(!text&&!req.file)return res.status(400).json({success:false,error:'Ø§ÙƒØªØ¨ Ø±Ø³Ø§Ù„Ø© Ø£Ùˆ Ø£Ø±ÙÙ‚ Ù…Ù„ÙØ§Ù‹'});const claim=await pool.query("update chat_conversations set claimed_by=coalesce(claimed_by,$1),claimed_at=coalesce(claimed_at,now()),status='WAITING_STUDENT',updated_at=now() where conversation_id=$2 and status<>'CLOSED' and (claimed_by is null or claimed_by=$1 or $3='ADMIN') returning conversation_id",[req.user.userId,req.params.id,req.user.role]);if(!claim.rowCount)return res.status(409).json({success:false,error:'Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© Ù…Ø³ØªÙ„Ù…Ø© Ù…Ù† Ù…ÙˆØ¸Ù Ø¢Ø®Ø± Ø£Ùˆ Ù…ØºÙ„Ù‚Ø©'});const stored=req.file?await storeFile(req.file,'chat-files'):null;await pool.query("insert into chat_messages(conversation_id,sender_type,sender_user_id,message_text,attachment_name,attachment_path,attachment_storage_path,attachment_type) values($1,'STAFF',$2,$3,$4,$5,$6,$7)",[req.params.id,req.user.userId,text,req.file?.originalname||null,stored?.url||null,stored?.storagePath||null,req.file?.mimetype||null]);res.json({success:true});});
app.post('/api/staff/chats/:id/to-task',auth,async(req,res)=>{const c=await pool.query('select student_name,phone from chat_conversations where conversation_id=$1',[req.params.id]);if(!c.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const m=await pool.query('select message_text,attachment_name,attachment_path,attachment_storage_path from chat_messages where conversation_id=$1 order by (attachment_path is not null) desc,created_at desc limit 1',[req.params.id]);const x=m.rows[0]||{},r=await pool.query(`insert into tasks(task_type,title,description,created_by,customer_name,customer_phone,notes,attachment_name,attachment_path,attachment_storage_path) values('Ø·Ø¨Ø§Ø¹Ø©',$1,$2,$3,$4,$5,$6,$7,$8,$9) returning task_id`,[`Ø·Ù„Ø¨ Ù…Ù† Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© - ${c.rows[0].student_name}`,x.message_text||'',req.user.userId,c.rows[0].student_name,c.rows[0].phone,'ØªÙ… Ø§Ù„ØªØ­ÙˆÙŠÙ„ Ù…Ù† Ù…Ø­Ø§Ø¯Ø«Ø© Ø§Ù„Ø·Ø§Ù„Ø¨',x.attachment_name||null,x.attachment_path||null,x.attachment_storage_path||null]);res.json({success:true,taskId:r.rows[0].task_id});});
app.post('/api/staff/chats/:id/to-print',auth,async(req,res)=>{const c=await pool.query('select student_name,phone from chat_conversations where conversation_id=$1',[req.params.id]);if(!c.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});const m=await pool.query('select message_text,attachment_name,attachment_path,attachment_storage_path from chat_messages where conversation_id=$1 and attachment_path is not null order by created_at desc limit 1',[req.params.id]);if(!m.rowCount)return res.status(400).json({success:false,error:'Ù„Ø§ ÙŠÙˆØ¬Ø¯ Ù…Ù„Ù Ù…Ø±ÙÙ‚ ÙÙŠ Ù‡Ø°Ù‡ Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø©'});const x=m.rows[0],r=await pool.query(`insert into student_print_files(original_name,file_path,storage_path,copies,color_mode,student_name,phone,notes,source_type) values($1,$2,$3,1,'BW',$4,$5,$6,'CHAT') returning file_id`,[x.attachment_name||'Ù…Ù„Ù Ù…Ø­Ø§Ø¯Ø«Ø©',x.attachment_path,x.attachment_storage_path,c.rows[0].student_name,c.rows[0].phone,x.message_text||'ØªÙ… Ø§Ù„ØªØ­ÙˆÙŠÙ„ Ù…Ù† Ø§Ù„Ù…Ø­Ø§Ø¯Ø«Ø©']);res.json({success:true,fileId:r.rows[0].file_id});});
app.patch('/api/staff/chats/:id/close',auth,async(req,res)=>{await pool.query("update chat_conversations set status='CLOSED',closed_by=$1,closed_at=now(),updated_at=now() where conversation_id=$2",[req.user.userId,req.params.id]);await pool.query("insert into chat_events(conversation_id,action,performed_by) values($1,'CLOSED',$2)",[req.params.id,req.user.userId]);res.json({success:true});});

app.post('/api/discussions/create',auth,async(req,res)=>{
  const {studentName,gender,degreeType,thesisTitle,discussionDate,locationHall,specialization,supervisorName,scientificAssistantName,deanName,committee=[]}=req.body;
  const required=degreeType==='MASTER'?4:6;
  if(committee.length!==required)return res.status(400).json({success:false,error:`Ø¹Ø¯Ø¯ Ø£Ø¹Ø¶Ø§Ø¡ Ø§Ù„Ù„Ø¬Ù†Ø© Ø§Ù„Ù…Ø·Ù„ÙˆØ¨ ${required}`});
  const client=await pool.connect();
  try{await client.query('begin'); const d=await client.query('insert into discussions(student_name,gender,degree_type,thesis_title,discussion_date,location_hall,specialization,supervisor_name,scientific_assistant_name,dean_name,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning discussion_id',[studentName,gender==='FEMALE'?'FEMALE':'MALE',degreeType==='MASTER'?'MASTER':'DOCTORATE',thesisTitle,discussionDate,locationHall,specialization||'',supervisorName||'',scientificAssistantName||'',deanName||'',req.user.userId]); for(let i=0;i<committee.length;i++){const m=committee[i];await client.query('insert into discussion_committee(discussion_id,member_name,academic_title,workplace,role_in_committee,member_order) values($1,$2,$3,$4,$5,$6)',[d.rows[0].discussion_id,m.memberName,m.academicTitle||'',m.workplace||'',m.role||'MEMBER',i+1]);} await client.query('commit');res.json({success:true,discussionId:d.rows[0].discussion_id,documentsUrl:`/discussion-documents.html?id=${d.rows[0].discussion_id}`});}catch(e){await client.query('rollback');throw e;}finally{client.release();}
});
app.get('/api/discussions/:id/documents',auth,async(req,res)=>{const [d,c]=await Promise.all([pool.query('select * from discussions where discussion_id=$1',[req.params.id]),pool.query('select * from discussion_committee where discussion_id=$1 order by member_order',[req.params.id])]);if(!d.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„Ù…Ù†Ø§Ù‚Ø´Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯Ø©'});res.json({success:true,discussion:d.rows[0],committee:c.rows});});

function attendanceLocation(body){const lat=Number(body.latitude),lng=Number(body.longitude),accuracy=Number(body.accuracy);if(!Number.isFinite(lat)||!Number.isFinite(lng)||lat < -90||lat > 90||lng < -180||lng > 180)return null;return {lat,lng,accuracy:Number.isFinite(accuracy)?Math.max(0,accuracy):null};}
function distanceMeters(a,b){const rad=x=>x*Math.PI/180,R=6371000,dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng),x=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;return 2*R*Math.asin(Math.sqrt(x));}
function attendanceQrToken(branchId){const slot=Math.floor(Date.now()/30000),payload=`${Number(branchId)}.${slot}`,signature=crypto.createHmac('sha256',JWT_SECRET).update(payload).digest('base64url');return `${payload}.${signature}`;}
function verifyAttendanceQr(token){const parts=String(token||'').split('.');if(parts.length!==3)return null;const branchId=Number(parts[0]),slot=Number(parts[1]);if(!Number.isInteger(branchId)||!Number.isInteger(slot)||Math.abs(Math.floor(Date.now()/30000)-slot)>1)return null;const payload=`${branchId}.${slot}`,expected=crypto.createHmac('sha256',JWT_SECRET).update(payload).digest('base64url'),given=Buffer.from(parts[2]),wanted=Buffer.from(expected);if(given.length!==wanted.length||!crypto.timingSafeEqual(given,wanted))return null;return branchId;}
async function verifiedAttendance(req,res){const loc=attendanceLocation(req.body);if(!loc){res.status(400).json({success:false,error:'ØªØ¹Ø°Ø± ØªØ­Ø¯ÙŠØ¯ Ø§Ù„Ù…ÙˆÙ‚Ø¹. ÙØ¹Ù‘Ù„ GPS ÙˆØ§Ø³Ù…Ø­ Ù„Ù„Ù…ØªØµÙØ­ Ø¨Ø§Ù„ÙˆØµÙˆÙ„ Ø¥Ù„Ù‰ Ù…ÙˆÙ‚Ø¹Ùƒ.'});return null;}const branchId=verifyAttendanceQr(req.body.attendanceToken);if(!branchId){res.status(400).json({success:false,error:'Ø±Ù…Ø² Ø­Ø¶ÙˆØ± Ø§Ù„Ù…ÙƒØªØ¨Ø© ØºÙŠØ± ØµØ§Ù„Ø­ Ø£Ùˆ Ø§Ù†ØªÙ‡Øª Ù…Ø¯ØªÙ‡. Ø§Ù…Ø³Ø­ Ø§Ù„Ø±Ù…Ø² Ø§Ù„Ù…ØªØºÙŠØ± Ù…Ø±Ø© Ø£Ø®Ø±Ù‰.'});return null;}const q=await pool.query('select * from library_branches where branch_id=$1 and is_active=true',[branchId]);if(!q.rowCount||q.rows[0].latitude==null||q.rows[0].longitude==null){res.status(400).json({success:false,error:'Ù…ÙˆÙ‚Ø¹ Ù‡Ø°Ø§ Ø§Ù„ÙØ±Ø¹ ØºÙŠØ± Ù…Ø«Ø¨Øª Ù…Ù† Ø§Ù„Ù…Ø¯ÙŠØ± Ø¨Ø¹Ø¯.'});return null;}const branch=q.rows[0],distance=distanceMeters(loc,{lat:Number(branch.latitude),lng:Number(branch.longitude)});if(loc.accuracy!=null&&loc.accuracy>Number(branch.max_accuracy_meters)){res.status(400).json({success:false,error:`Ø¯Ù‚Ø© Ø§Ù„Ù…ÙˆÙ‚Ø¹ Ø¶Ø¹ÙŠÙØ© (${Math.round(loc.accuracy)}Ù…). Ø§Ù‚ØªØ±Ø¨ Ù…Ù† Ø§Ù„Ù†Ø§ÙØ°Ø© ÙˆØ£Ø¹Ø¯ Ø§Ù„Ù…Ø­Ø§ÙˆÙ„Ø©.`});return null;}if(distance>Number(branch.radius_meters)){res.status(403).json({success:false,error:`Ø£Ù†Øª Ø®Ø§Ø±Ø¬ Ù†Ø·Ø§Ù‚ ${branch.branch_name}. Ø§Ù„Ù…Ø³Ø§ÙØ© Ø§Ù„Ø­Ø§Ù„ÙŠØ© Ù†Ø­Ùˆ ${Math.round(distance)} Ù…ØªØ±.`});return null;}return {loc,branch,distance};}
app.get('/api/attendance/branches',auth,async(_req,res)=>{const r=await pool.query('select branch_id,branch_name,radius_meters from library_branches where is_active=true order by branch_id');res.json({success:true,branches:r.rows});});
app.get('/api/attendance/kiosk-token',auth,async(req,res)=>{const branchId=Number(req.query.branchId),r=await pool.query('select branch_id,branch_name from library_branches where branch_id=$1 and is_active=true',[branchId]);if(!r.rowCount)return res.status(404).json({success:false,error:'Ø§Ù„ÙØ±Ø¹ ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});res.json({success:true,branch:r.rows[0],token:attendanceQrToken(branchId),expiresInSeconds:30});});
app.get('/api/attendance/status',auth,async(req,res)=>{const r=await pool.query('select a.attendance_id,a.check_in,b.branch_name from attendance a left join library_branches b using(branch_id) where a.user_id=$1 and a.check_out is null order by a.check_in desc limit 1',[req.user.userId]);res.json({success:true,open:r.rows[0]||null});});
app.post('/api/attendance/check-in',auth,async(req,res)=>{const v=await verifiedAttendance(req,res);if(!v)return;const r=await pool.query("insert into attendance(user_id,branch_id,check_in_lat,check_in_lng,check_in_accuracy,check_in_distance_meters,verification_method) select $1,$2,$3,$4,$5,$6,'QR_GEOFENCE' where not exists(select 1 from attendance where user_id=$1 and check_out is null) returning *",[req.user.userId,v.branch.branch_id,v.loc.lat,v.loc.lng,v.loc.accuracy,v.distance]);res.json({success:true,data:r.rows[0]||null,message:r.rowCount?`ØªÙ… Ø¨Ø¯Ø¡ Ø§Ù„Ø¯ÙˆØ§Ù… ÙÙŠ ${v.branch.branch_name}`:'Ù„Ø¯ÙŠÙƒ Ø¯ÙˆØ§Ù… Ù…ÙØªÙˆØ­ Ù…Ø³Ø¨Ù‚Ø§Ù‹'});});
app.post('/api/attendance/check-out',auth,async(req,res)=>{const v=await verifiedAttendance(req,res);if(!v)return;const r=await pool.query(`with open_shift as (select attendance_id,check_in,now() out_at,date_trunc('day',check_in at time zone 'Asia/Baghdad') local_day from attendance where user_id=$1 and check_out is null and branch_id=$2 order by check_in desc limit 1 for update),calc as (select *,greatest(0,extract(epoch from (least(out_at,(local_day+interval '16 hours') at time zone 'Asia/Baghdad')-greatest(check_in,(local_day+interval '8 hours') at time zone 'Asia/Baghdad')))/3600) regular,extract(epoch from(out_at-check_in))/3600 total from open_shift) update attendance a set check_out=c.out_at,regular_hours=round(c.regular::numeric,2),overtime_hours=round(greatest(0,c.total-c.regular)::numeric,2),check_out_lat=$3,check_out_lng=$4,check_out_accuracy=$5,check_out_distance_meters=$6 from calc c where a.attendance_id=c.attendance_id returning a.*`,[req.user.userId,v.branch.branch_id,v.loc.lat,v.loc.lng,v.loc.accuracy,v.distance]);res.json({success:Boolean(r.rowCount),data:r.rows[0]||null,message:r.rowCount?`ØªÙ… Ø¥Ù†Ù‡Ø§Ø¡ Ø§Ù„Ø¯ÙˆØ§Ù… ÙÙŠ ${v.branch.branch_name}`:'Ù„Ø§ ÙŠÙˆØ¬Ø¯ Ø¯ÙˆØ§Ù… Ù…ÙØªÙˆØ­ ÙÙŠ Ù‡Ø°Ø§ Ø§Ù„ÙØ±Ø¹'});});
app.post('/api/attendance/check',auth,(_req,res)=>res.status(410).json({success:false,error:'Ø§Ø³ØªØ®Ø¯Ù… Ù†Ø¸Ø§Ù… Ø§Ù„Ù…ÙˆÙ‚Ø¹ ÙˆØ±Ù…Ø² Ø§Ù„ÙØ±Ø¹ Ø§Ù„Ù…ØªØºÙŠØ± Ù„ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ø¯ÙˆØ§Ù….'}));
app.get('/api/admin/branches',auth,admin,async(_req,res)=>{const r=await pool.query('select * from library_branches order by branch_id');res.json({success:true,branches:r.rows});});
app.post('/api/admin/branches',auth,admin,async(req,res)=>{const name=String(req.body.branchName||'').trim(),lat=Number(req.body.latitude),lng=Number(req.body.longitude),radius=Math.max(20,Math.min(1000,Number(req.body.radiusMeters||70)));if(!name||!Number.isFinite(lat)||!Number.isFinite(lng))return res.status(400).json({success:false,error:'Ø§Ø³Ù… Ø§Ù„ÙØ±Ø¹ ÙˆØ§Ù„Ù…ÙˆÙ‚Ø¹ Ù…Ø·Ù„ÙˆØ¨Ø§Ù†'});const r=await pool.query(`insert into library_branches(branch_name,latitude,longitude,radius_meters) values($1,$2,$3,$4) on conflict(branch_name) do update set latitude=excluded.latitude,longitude=excluded.longitude,radius_meters=excluded.radius_meters,is_active=true,updated_at=now() returning *`,[name,lat,lng,radius]);res.json({success:true,branch:r.rows[0]});});
async function payrollReport(from,to){return pool.query(`with hours as (select user_id,coalesce(sum(regular_hours),0) regular_hours,coalesce(sum(overtime_hours),0) overtime_hours from attendance where check_out is not null and (check_in at time zone 'Asia/Baghdad')::date between $1 and $2 group by user_id),adjustments as (select user_id,coalesce(sum(amount) filter(where adjustment_type='BONUS'),0) bonuses,coalesce(sum(amount) filter(where adjustment_type='DEDUCTION'),0) deductions from employee_adjustments where status='ACTIVE' and effective_date between $1 and $2 group by user_id) select u.user_id,u.full_name,u.username,u.hourly_rate,u.overtime_hourly_rate,coalesce(h.regular_hours,0) regular_hours,coalesce(h.overtime_hours,0) overtime_hours,round((coalesce(h.regular_hours,0)*u.hourly_rate)::numeric,2) regular_pay,round((coalesce(h.overtime_hours,0)*u.overtime_hourly_rate)::numeric,2) overtime_pay,coalesce(x.bonuses,0) bonuses,coalesce(x.deductions,0) deductions,round((coalesce(h.regular_hours,0)*u.hourly_rate+coalesce(h.overtime_hours,0)*u.overtime_hourly_rate+coalesce(x.bonuses,0)-coalesce(x.deductions,0))::numeric,2) total_pay from users u left join hours h using(user_id) left join adjustments x using(user_id) where u.is_active=true and u.role<>'ADMIN' order by u.full_name`,[from,to]);}
app.get('/api/admin/attendance-reports',auth,admin,async(req,res)=>{const {from,to}=dateRange(req),[logs,summary]=await Promise.all([pool.query(`select a.*,u.full_name employee_name,b.branch_name from attendance a join users u using(user_id) left join library_branches b using(branch_id) where (a.check_in at time zone 'Asia/Baghdad')::date between $1 and $2 order by check_in desc limit 1000`,[from,to]),payrollReport(from,to)]);res.json({success:true,from,to,logs:logs.rows,summary:summary.rows});});
app.get('/api/accounting/payroll',auth,accounting,async(req,res)=>{const {from,to}=dateRange(req),r=await payrollReport(from,to);res.json({success:true,from,to,employees:r.rows,total:r.rows.reduce((s,x)=>s+Number(x.total_pay||0),0)});});
app.get('/api/admin/productivity',auth,admin,async(req,res)=>{const {from,to}=dateRange(req),r=await pool.query(`select u.user_id,u.full_name,count(t.task_id) completed_tasks,coalesce(sum(t.amount_total),0) work_value,coalesce(sum(t.amount_paid),0) collected,coalesce(avg(extract(epoch from(t.completed_at-t.claimed_at))/3600) filter(where t.claimed_at is not null),0) avg_completion_hours from users u left join tasks t on t.completed_by=u.user_id and t.status='COMPLETED' and (t.completed_at at time zone 'Asia/Baghdad')::date between $1 and $2 where u.role<>'ADMIN' group by u.user_id order by completed_tasks desc,u.full_name`,[from,to]);res.json({success:true,from,to,employees:r.rows});});

app.get('/api/print-agent/next',printAgentAuth,async(req,res)=>{
  const agentId=String(req.query.agentId||'library-main').slice(0,100),client=await pool.connect();
  try{
    await client.query('begin');
    // If the agent/computer stopped after claiming a job, return it safely to
    // FAILED instead of leaving an undeletable PRINTING card forever.
    await client.query("update student_print_files set direct_print_status='FAILED',status='QUEUED',print_error='Ø§Ù†ØªÙ‡Øª Ù…Ù‡Ù„Ø© ÙˆÙƒÙŠÙ„ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© â€” ÙŠÙ…ÙƒÙ† Ø¥Ø¹Ø§Ø¯Ø© Ø§Ù„Ø¥Ø±Ø³Ø§Ù„',claimed_at=null,agent_id=null where direct_print_status='CLAIMED' and claimed_at<now()-interval '10 minutes'");
    const r=await client.query(`select f.file_id,f.original_name,f.file_path,f.second_file_path,f.third_file_path,f.print_type,f.copies,f.color_mode,f.paper_size,f.duplex_mode,f.printer_number,f.notes,f.page_count,cover.details cover_details
      from student_print_files f
      left join lateral(select e.details from print_job_events e where e.file_id=f.file_id and e.action in ('MATERIAL_DIRECT_QUEUED','MATERIAL_REQUESTED') order by e.created_at desc limit 1) cover on true
      where f.direct_print_status='QUEUED' and f.status<>'CANCELLED'
      order by f.queued_at nulls last,f.created_at for update of f skip locked limit 1`);
    if(!r.rowCount){await client.query('commit');return res.status(204).end();}
    const job=r.rows[0];
    await client.query("update student_print_files set direct_print_status='CLAIMED',status='PRINTING',claimed_at=now(),agent_id=$1 where file_id=$2",[agentId,job.file_id]);
    await client.query('commit');
    const cover=job.cover_details&&job.cover_details.printCover!==false?{enabled:true,title:job.cover_details.title||job.original_name,doctorName:job.cover_details.doctorName||'',pageCount:job.cover_details.pageCount||job.page_count||null}:null;
    res.json({success:true,job:{id:job.file_id,materialId:Number(job.cover_details?.materialId||0),originalName:job.original_name,url:job.file_path,secondUrl:job.second_file_path,thirdUrl:job.third_file_path,printType:job.print_type,copies:job.copies,colorMode:job.color_mode,paperSize:job.paper_size,duplexMode:job.duplex_mode,printerNumber:job.printer_number,notes:job.notes,cover}});
  }catch(e){await client.query('rollback');throw e;}finally{client.release();}
});
app.get('/api/print-agent/materials-catalog',printAgentAuth,async(_req,res)=>{
  const r=await pool.query(`select m.material_id,m.material_number,m.title,m.file_path,m.mime_type,m.file_size_bytes,m.department_code,m.stage_code,m.updated_at,m.created_at,coalesce(d.name,m.department_code) department_name,coalesce(s.name,m.stage_code) stage_name from study_materials m left join departments d on d.code=m.department_code left join stages s on s.code=m.stage_code order by m.material_id`);
  res.json({success:true,materials:r.rows.map(x=>({materialId:x.material_id,materialNumber:x.material_number,title:x.title,url:x.file_path,mimeType:x.mime_type,fileSize:Number(x.file_size_bytes||0),departmentCode:x.department_code,departmentName:x.department_name,stageCode:x.stage_code,stageName:x.stage_name,updatedAt:x.updated_at||x.created_at}))});
});
app.post('/api/print-agent/jobs/:id/result',printAgentAuth,async(req,res)=>{
  const ok=Boolean(req.body.success),agentId=String(req.body.agentId||'library-main').slice(0,100),error=String(req.body.error||'').slice(0,1000),pageCount=Math.max(0,Number(req.body.pageCount||0)),materialId=Math.max(0,Number(req.body.materialId||0)),actualPages=Math.max(0,Number(req.body.actualPages||0)),estimatedSheets=Math.max(0,Number(req.body.estimatedSheets||0)),coverPages=Math.max(0,Number(req.body.coverPages||0)),auditMethod=String(req.body.auditMethod||'AGENT_CONFIRMED').slice(0,40);
  const client=await pool.connect();try{await client.query('begin');const current=await client.query('select * from student_print_files where file_id=$1 for update',[req.params.id]);if(!current.rowCount){await client.query('rollback');return res.status(404).json({success:false,error:'Ø·Ù„Ø¨ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© ØºÙŠØ± Ù…ÙˆØ¬ÙˆØ¯'});}if(current.rows[0].direct_print_status!=='CLAIMED'){await client.query('rollback');return res.status(409).json({success:false,error:'Ø§Ù„Ø·Ù„Ø¨ Ù„Ù… ÙŠØ¹Ø¯ Ù…Ø­Ø¬ÙˆØ²Ø§Ù‹ Ù„Ù‡Ø°Ø§ Ø§Ù„ÙˆÙƒÙŠÙ„'});}const job=current.rows[0];if(!ok){await client.query("update student_print_files set direct_print_status='FAILED',status='QUEUED',print_error=$1,agent_id=$2,claimed_at=null where file_id=$3",[error||'ÙØ´Ù„Øª Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©',agentId,req.params.id]);await client.query("insert into print_job_events(file_id,action,details,agent_id) values($1,'FAILED',$2,$3)",[req.params.id,JSON.stringify({error:error||'ÙØ´Ù„Øª Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©'}),agentId]);await client.query('commit');return res.json({success:true});}const pages=Math.max(1,pageCount||Number(job.page_count||1)),copies=Math.max(1,Number(job.copies||1)),expected=(pages*copies)+coverPages,confirmed=Math.max(1,actualPages||expected),sheets=Math.max(1,estimatedSheets||confirmed);await client.query("update student_print_files set direct_print_status='COMPLETED',status='COMPLETED',completed_at=now(),print_error=null,agent_id=$1,page_count=$2 where file_id=$3",[agentId,pages,req.params.id]);if(materialId>0)await client.query('update study_materials set page_count=$1 where material_id=$2',[pages,materialId]);await client.query(`insert into print_history(file_id,printer_number,color_mode,page_count,copies,total_pages,agent_id,expected_pages,actual_pages,estimated_sheets,cover_pages,audit_method) values($1,$2,$3,$4,$5,$6,$7,$8,$6,$9,$10,$11)`,[req.params.id,job.printer_number,job.color_mode,pages,copies,confirmed,agentId,expected,sheets,coverPages,auditMethod]);await client.query("insert into print_job_events(file_id,action,details,agent_id) values($1,'COMPLETED',$2,$3)",[req.params.id,JSON.stringify({actualPages:confirmed,expectedPages:expected,estimatedSheets:sheets,coverPages,auditMethod}),agentId]);await client.query('commit');res.json({success:true,actualPages:confirmed,expectedPages:expected,estimatedSheets:sheets});}catch(e){await client.query('rollback');throw e;}finally{client.release();}
});
app.get('/api/admin/print-stats',auth,admin,async(req,res)=>{
  const {from,to}=dateRange(req);
  const columns=await pool.query(`select column_name from information_schema.columns where table_schema='public' and table_name='print_history'`);
  const has=new Set(columns.rows.map(x=>x.column_name));
  if(!has.size)return res.json({success:true,from,to,days:[],printers:[],dailyPrinters:[],totals:{jobs:0,pages:0,documents:0,expected:0,sheets:0,covers:0,color:0,bw:0},note:'Ù„Ù… ÙŠØ¨Ø¯Ø£ Ø¬Ø±Ø¯ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø© Ø¨Ø¹Ø¯'});
  const expr=(name,fallback='0')=>has.has(name)?`coalesce(${name},0)`:fallback;
  const total=expr('actual_pages',expr('total_pages',"coalesce(page_count,1)*coalesce(copies,1)"));
  const covers=expr('cover_pages');
  const expected=expr('expected_pages',total);
  const sheets=expr('estimated_sheets',total);
  const colorMode=has.has('color_mode')?'color_mode':"'BW'";
  const printer=has.has('printer_number')?'printer_number::text':"'ØºÙŠØ± Ù…Ø­Ø¯Ø¯'";
  const where=`where (printed_at at time zone 'Asia/Baghdad')::date between $1 and $2`;
  const fields=`count(*)::integer jobs,coalesce(sum(${expected}),0)::bigint expected_pages,coalesce(sum(${total}),0)::bigint total_pages,coalesce(sum(greatest((${total})-(${covers}),0)),0)::bigint document_pages,coalesce(sum(${sheets}),0)::bigint estimated_sheets,coalesce(sum(${covers}),0)::bigint cover_pages,coalesce(sum(case when ${colorMode}='COLOR' then ${total} else 0 end),0)::bigint color_pages,coalesce(sum(case when ${colorMode}<>'COLOR' then ${total} else 0 end),0)::bigint bw_pages`;
  const [daily,printers,dailyPrinters]=await Promise.all([
    pool.query(`select (printed_at at time zone 'Asia/Baghdad')::date day,${fields} from print_history ${where} group by 1 order by 1`,[from,to]),
    pool.query(`select ${printer} printer_number,${fields} from print_history ${where} group by 1 order by 1`,[from,to]),
    pool.query(`select (printed_at at time zone 'Asia/Baghdad')::date day,${printer} printer_number,${fields} from print_history ${where} group by 1,2 order by 1 desc,2`,[from,to])
  ]);
  const totals=daily.rows.reduce((a,x)=>({jobs:a.jobs+Number(x.jobs||0),pages:a.pages+Number(x.total_pages||0),documents:a.documents+Number(x.document_pages||0),expected:a.expected+Number(x.expected_pages||0),sheets:a.sheets+Number(x.estimated_sheets||0),covers:a.covers+Number(x.cover_pages||0),color:a.color+Number(x.color_pages||0),bw:a.bw+Number(x.bw_pages||0)}),{jobs:0,pages:0,documents:0,expected:0,sheets:0,covers:0,color:0,bw:0});
  res.json({success:true,from,to,days:daily.rows,printers:printers.rows,dailyPrinters:dailyPrinters.rows,totals,note:'Ø§Ù„Ø£Ø±Ù‚Ø§Ù… Ù„Ù„Ø·Ù„Ø¨Ø§Øª Ø§Ù„Ù…ÙƒØªÙ…Ù„Ø© Ø¹Ø¨Ø± Ø§Ù„ØªØ·Ø¨ÙŠÙ‚ØŒ Ù…Ø¹ ØªÙˆØ§ÙÙ‚ ØªÙ„Ù‚Ø§Ø¦ÙŠ Ù…Ø¹ Ù‚ÙˆØ§Ø¹Ø¯ Ø§Ù„Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„Ù‚Ø¯ÙŠÙ…Ø© ÙˆØ§Ù„Ø¬Ø¯ÙŠØ¯Ø©'});
});
app.get('/api/print-agent/health',printAgentAuth,(_req,res)=>res.json({success:true,server:true,time:new Date().toISOString()}));

app.use((err,_req,res,_next)=>{ const requestId=crypto.randomUUID().slice(0,8);console.error(`[${requestId}]`,err); if(err instanceof multer.MulterError)return res.status(400).json({success:false,error:`Ø­Ø¬Ù… Ø§Ù„Ù…Ù„Ù ÙŠØªØ¬Ø§ÙˆØ² ${MAX_UPLOAD_MB}MB`,requestId}); const message=String(err.message||'');if(message.startsWith('Ù†ÙˆØ¹ Ø§Ù„Ù…Ù„Ù ØºÙŠØ± Ù…Ø¯Ø¹ÙˆÙ…')||message.startsWith('Ø§Ù„Ù…Ù„Ù ÙØ§Ø±Øº'))return res.status(400).json({success:false,error:message,requestId}); if(message.startsWith('ÙØ´Ù„ ØªØ®Ø²ÙŠÙ† Ø§Ù„Ù…Ù„Ù'))return res.status(502).json({success:false,error:'ØªØ¹Ø°Ø± ØªØ®Ø²ÙŠÙ† Ø§Ù„Ù…Ù„Ù. Ø£Ø¹Ø¯ ØªÙ†Ø²ÙŠÙ„Ù‡ Ù…Ù† iCloud Ø£Ùˆ ØªØ·Ø¨ÙŠÙ‚ Ø§Ù„Ù…Ù„ÙØ§Øª Ø«Ù… Ø­Ø§ÙˆÙ„ Ù…Ø¬Ø¯Ø¯Ø§Ù‹',requestId}); res.status(500).json({success:false,error:`Ø­Ø¯Ø« Ø®Ø·Ø£ ÙÙŠ Ø§Ù„Ø®Ø§Ø¯Ù… â€” Ø±Ù…Ø² Ø§Ù„Ù…ØªØ§Ø¨Ø¹Ø© ${requestId}`,detail:process.env.NODE_ENV==='development'?message:undefined,requestId}); });
app.listen(PORT,'0.0.0.0',async()=>{
  console.log(`Engineering Library: http://localhost:${PORT}`);
  if (IS_PRODUCTION) console.log('Online production mode enabled');
  if(pool){
    try{
      await pool.query(`create table if not exists whatsapp_students(
        phone text primary key,
        student_name text not null,
        profile_name text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`);
      console.log('WhatsApp student registry ready');
    }catch(e){console.error('WhatsApp student registry setup failed:',e.message);}
  }
  if(TELEGRAM_BOT_TOKEN&&APP_BASE_URL){
    try{await telegramApi('setWebhook',{url:`${APP_BASE_URL}/api/telegram/webhook`,secret_token:TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query'],drop_pending_updates:false});console.log('Telegram webhook enabled');}
    catch(e){console.error('Telegram webhook setup failed:',e.message);}
  }
});


