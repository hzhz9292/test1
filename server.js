require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');
const session = require('express-session');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');
const webpush = require('web-push');
const { v4: uuidv4 } = require('uuid');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'app.json');
const VAPID_PATH = path.join(DATA_DIR, 'vapid.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

function now(){ return Date.now(); }
function defaultDB(){ return { users:[], chats:[], chatMembers:[], messages:[], messageDeletions:[], pushSubscriptions:[], calls:[] }; }
function readDB(){ try { return { ...defaultDB(), ...JSON.parse(fs.readFileSync(DB_PATH,'utf8')) }; } catch { return defaultDB(); } }
let db = readDB();
let saveTimer = null;
function saveDB(){ clearTimeout(saveTimer); saveTimer=setTimeout(()=>fs.writeFileSync(DB_PATH, JSON.stringify(db,null,2)), 30); }
function flushDB(){ fs.writeFileSync(DB_PATH, JSON.stringify(db,null,2)); }

function hashPassword(p){ return bcrypt.hashSync(String(p), 10); }
function checkPassword(p,h){ return bcrypt.compareSync(String(p), h); }
function normalizeUsername(v){ return String(v||'').trim().replace(/^@/,'').slice(0,24); }
function isValidUsername(v){ return /^[a-zA-Z0-9_]{3,24}$/.test(v); }
function userById(id){ return db.users.find(u=>u.id===id); }
function userByUsername(username){ return db.users.find(u=>u.username.toLowerCase()===String(username).toLowerCase()); }
function publicUser(u){ return u && { id:u.id, username:u.username, displayName:u.displayName, lastSeenAt:u.lastSeenAt, isAdmin:!!u.isAdmin, online:onlineUsers.has(u.id) }; }
function initDefaultUsers(){ if(db.users.length) return; const t=now(); db.users.push({id:uuidv4(),username:process.env.ADMIN_USERNAME||'Buddha',displayName:process.env.ADMIN_USERNAME||'Buddha',passwordHash:hashPassword(process.env.ADMIN_PASSWORD||'61'),createdAt:t,lastSeenAt:t,isAdmin:true}); db.users.push({id:uuidv4(),username:'user2',displayName:'user2',passwordHash:hashPassword('123456'),createdAt:t,lastSeenAt:t,isAdmin:false}); flushDB(); }
initDefaultUsers();

function ensureVapid(){ let keys={publicKey:process.env.VAPID_PUBLIC_KEY,privateKey:process.env.VAPID_PRIVATE_KEY}; if(!keys.publicKey||!keys.privateKey){ try{keys=JSON.parse(fs.readFileSync(VAPID_PATH,'utf8'));}catch{keys=webpush.generateVAPIDKeys();fs.writeFileSync(VAPID_PATH,JSON.stringify(keys,null,2));} } webpush.setVapidDetails(process.env.VAPID_SUBJECT||'mailto:admin@example.com',keys.publicKey,keys.privateKey); return keys; }
const vapid = ensureVapid();

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors:{origin:true, credentials:true} });
app.set('trust proxy',1);
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:'1mb'}));
app.use(express.static(path.join(__dirname,'public'),{extensions:['html']}));
const sessionMiddleware = session({ secret:process.env.SESSION_SECRET||'dev-secret-change-me', resave:false, saveUninitialized:false, cookie:{ httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV==='production', maxAge:1000*60*60*24*30 } });
app.use(sessionMiddleware); io.engine.use(sessionMiddleware);
function requireAuth(req,res,next){ if(!req.session.userId) return res.status(401).json({error:'auth_required'}); next(); }
function getMe(req){ return userById(req.session.userId); }

const onlineUsers = new Map();
function addOnline(uid,sid){ if(!onlineUsers.has(uid)) onlineUsers.set(uid,new Set()); onlineUsers.get(uid).add(sid); }
function removeOnline(uid,sid){ const s=onlineUsers.get(uid); if(!s)return; s.delete(sid); if(!s.size) onlineUsers.delete(uid); }
function emitToUser(uid,event,payload){ const s=onlineUsers.get(uid); if(!s)return false; for(const sid of s) io.to(sid).emit(event,payload); return true; }
async function pushToUser(uid,title,body,data={}){ for(const row of db.pushSubscriptions.filter(x=>x.userId===uid)){ try{ await webpush.sendNotification(JSON.parse(row.subscriptionJson), JSON.stringify({title,body,data})); }catch(e){ if(e.statusCode===404||e.statusCode===410) db.pushSubscriptions=db.pushSubscriptions.filter(x=>x.id!==row.id); } } saveDB(); }

function getOrCreateDirectChat(a,b){ if(a===b) throw new Error('self_chat_forbidden'); const existing=db.chatMembers.find(m=>m.userId===a && db.chatMembers.some(n=>n.chatId===m.chatId&&n.userId===b) && db.chats.some(c=>c.id===m.chatId&&c.type==='direct'&&!c.deletedForAll)); if(existing){ db.chatMembers.forEach(m=>{ if(m.chatId===existing.chatId && (m.userId===a||m.userId===b)) m.hiddenAt=null; }); saveDB(); return existing.chatId; } const id=uuidv4(), t=now(); db.chats.push({id,type:'direct',createdAt:t,deletedForAll:false}); db.chatMembers.push({chatId:id,userId:a,peerId:b,hiddenAt:null,clearedAt:0,lastReadAt:t}); db.chatMembers.push({chatId:id,userId:b,peerId:a,hiddenAt:null,clearedAt:0,lastReadAt:t}); saveDB(); return id; }
function member(chatId,userId){ return db.chatMembers.find(m=>m.chatId===chatId&&m.userId===userId); }
function visibleMessages(chatId,userId,limit=80){ const mem=member(chatId,userId); if(!mem) throw new Error('not_member'); const deleted=new Set(db.messageDeletions.filter(d=>d.userId===userId).map(d=>d.messageId)); return db.messages.filter(m=>m.chatId===chatId && m.createdAt>(mem.clearedAt||0) && !m.deletedForAll && !deleted.has(m.id)).sort((a,b)=>a.createdAt-b.createdAt).slice(-limit).map(m=>{ const u=userById(m.senderId); return { id:m.id, chatId:m.chatId, senderId:m.senderId, senderUsername:u?.username, senderDisplayName:u?.displayName, body:m.body, createdAt:m.createdAt, mine:m.senderId===userId }; }); }
function chatSummary(chatId,userId){ const chat=db.chats.find(c=>c.id===chatId&&!c.deletedForAll); const mem=member(chatId,userId); if(!chat||!mem||mem.hiddenAt) return null; const peer=userById(mem.peerId); const msgs=visibleMessages(chatId,userId,999999); const last=msgs[msgs.length-1]; const unread=msgs.filter(m=>m.createdAt>(mem.lastReadAt||0)&&m.senderId!==userId).length; return { id:chatId,type:chat.type,peer:publicUser(peer),lastMessage:last?{body:last.body,createdAt:last.createdAt,senderId:last.senderId}:null,unread,updatedAt:last?last.createdAt:chat.createdAt }; }
function userChatIds(uid){ return db.chatMembers.filter(m=>m.userId===uid).map(m=>m.chatId); }
function notifyChatUpdate(chatId){ db.chatMembers.filter(m=>m.chatId===chatId).forEach(m=>emitToUser(m.userId,'chat:updated',chatSummary(chatId,m.userId)||{id:chatId,deleted:true})); }

app.get('/api/health',(req,res)=>res.json({ok:true,time:now()}));
app.get('/api/config',(req,res)=>res.json({appName:process.env.PUBLIC_APP_NAME||'Buddha Chat',vapidPublicKey:vapid.publicKey}));
app.get('/api/rtc-config',(req,res)=>{ const iceServers=[{urls:'stun:stun.l.google.com:19302'}]; if(process.env.TURN_URL&&process.env.TURN_USERNAME&&process.env.TURN_CREDENTIAL) iceServers.push({urls:process.env.TURN_URL,username:process.env.TURN_USERNAME,credential:process.env.TURN_CREDENTIAL}); res.json({iceServers}); });
app.get('/api/me',(req,res)=>res.json({user:publicUser(getMe(req))||null}));
app.post('/api/auth/register',(req,res)=>{ const username=normalizeUsername(req.body.username), password=String(req.body.password||''), invite=String(req.body.inviteCode||'').trim(); if(invite!==(process.env.INVITE_CODE||'FAMILY2026')) return res.status(403).json({error:'bad_invite_code'}); if(!isValidUsername(username)) return res.status(400).json({error:'bad_username'}); if(password.length<4) return res.status(400).json({error:'short_password'}); if(userByUsername(username)) return res.status(409).json({error:'username_taken'}); const id=uuidv4(), t=now(); db.users.push({id,username,displayName:username,passwordHash:hashPassword(password),createdAt:t,lastSeenAt:t,isAdmin:false}); saveDB(); req.session.userId=id; res.json({user:publicUser(userById(id))}); });
app.post('/api/auth/login',(req,res)=>{ const u=userByUsername(normalizeUsername(req.body.username)); if(!u||!checkPassword(req.body.password||'',u.passwordHash)) return res.status(401).json({error:'bad_credentials'}); u.lastSeenAt=now(); saveDB(); req.session.userId=u.id; res.json({user:publicUser(u)}); });
app.post('/api/auth/logout',requireAuth,(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/users/search',requireAuth,(req,res)=>{ const q=normalizeUsername(req.query.q||'').toLowerCase(); if(!q) return res.json({users:[]}); res.json({users:db.users.filter(u=>u.id!==req.session.userId&&u.username.toLowerCase().includes(q)).slice(0,20).map(publicUser)}); });
app.post('/api/chats/direct',requireAuth,(req,res)=>{ const peer=userById(String(req.body.userId||'')); if(!peer) return res.status(404).json({error:'user_not_found'}); try{ const id=getOrCreateDirectChat(req.session.userId,peer.id); notifyChatUpdate(id); res.json({chat:chatSummary(id,req.session.userId)}); }catch(e){res.status(400).json({error:e.message});} });
app.get('/api/chats',requireAuth,(req,res)=>res.json({chats:userChatIds(req.session.userId).map(id=>chatSummary(id,req.session.userId)).filter(Boolean).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))}));
app.get('/api/chats/:chatId/messages',requireAuth,(req,res)=>{ try{ const msgs=visibleMessages(req.params.chatId,req.session.userId,Number(req.query.limit||80)); const mem=member(req.params.chatId,req.session.userId); mem.lastReadAt=now(); saveDB(); notifyChatUpdate(req.params.chatId); res.json({messages:msgs}); }catch(e){res.status(403).json({error:e.message});} });
app.post('/api/chats/:chatId/messages',requireAuth,async(req,res)=>{ const chatId=req.params.chatId, body=String(req.body.body||'').trim().slice(0,4000); if(!member(chatId,req.session.userId)) return res.status(403).json({error:'not_member'}); if(!body) return res.status(400).json({error:'empty_message'}); const id=uuidv4(), t=now(); db.chatMembers.forEach(m=>{ if(m.chatId===chatId) m.hiddenAt=null; if(m.chatId===chatId&&m.userId===req.session.userId)m.lastReadAt=t; }); db.messages.push({id,chatId,senderId:req.session.userId,body,createdAt:t,deletedForAll:false}); saveDB(); const from=userById(req.session.userId); for(const m of db.chatMembers.filter(x=>x.chatId===chatId)){ const payload={id,chatId,senderId:req.session.userId,senderUsername:from.username,senderDisplayName:from.displayName,body,createdAt:t,mine:m.userId===req.session.userId}; emitToUser(m.userId,'message:new',payload); emitToUser(m.userId,'chat:updated',chatSummary(chatId,m.userId)); if(m.userId!==req.session.userId) pushToUser(m.userId,from.username,body,{type:'message',chatId,url:`/?chatId=${chatId}`}); } res.json({message:{id,chatId,senderId:req.session.userId,senderUsername:from.username,senderDisplayName:from.displayName,body,createdAt:t,mine:true}}); });
app.post('/api/messages/:id/delete',requireAuth,(req,res)=>{ const mode=req.body.mode==='all'?'all':'me'; const msg=db.messages.find(m=>m.id===req.params.id); if(!msg) return res.status(404).json({error:'not_found'}); if(!member(msg.chatId,req.session.userId)) return res.status(403).json({error:'not_member'}); if(mode==='all'){ if(msg.senderId!==req.session.userId)return res.status(403).json({error:'only_sender_can_delete_for_all'}); msg.deletedForAll=true; } else if(!db.messageDeletions.some(d=>d.messageId===msg.id&&d.userId===req.session.userId)) db.messageDeletions.push({messageId:msg.id,userId:req.session.userId}); saveDB(); db.chatMembers.filter(m=>m.chatId===msg.chatId).forEach(m=>emitToUser(m.userId,'message:deleted',{messageId:msg.id,chatId:msg.chatId,mode,byUserId:req.session.userId})); notifyChatUpdate(msg.chatId); res.json({ok:true}); });
app.post('/api/chats/:chatId/delete',requireAuth,(req,res)=>{ const mode=req.body.mode||'me', mem=member(req.params.chatId,req.session.userId); if(!mem)return res.status(403).json({error:'not_member'}); if(mode==='clear') mem.clearedAt=now(); else if(mode==='all'){ const c=db.chats.find(c=>c.id===req.params.chatId); if(c)c.deletedForAll=true; } else mem.hiddenAt=now(); saveDB(); db.chatMembers.filter(m=>m.chatId===req.params.chatId).forEach(m=>emitToUser(m.userId,'chat:deleted',{chatId:req.params.chatId,mode,byUserId:req.session.userId})); notifyChatUpdate(req.params.chatId); res.json({ok:true}); });
app.post('/api/push/subscribe',requireAuth,(req,res)=>{ const sub=req.body.subscription; if(!sub||!sub.endpoint)return res.status(400).json({error:'bad_subscription'}); db.pushSubscriptions=db.pushSubscriptions.filter(x=>x.endpoint!==sub.endpoint); db.pushSubscriptions.push({id:uuidv4(),userId:req.session.userId,endpoint:sub.endpoint,subscriptionJson:JSON.stringify(sub),createdAt:now()}); saveDB(); res.json({ok:true}); });
app.post('/api/calls/start',requireAuth,async(req,res)=>{ const mem=member(String(req.body.chatId||''),req.session.userId); if(!mem||!mem.peerId)return res.status(403).json({error:'not_direct_chat'}); const callId=uuidv4(), t=now(); db.calls.push({id:callId,fromUserId:req.session.userId,toUserId:mem.peerId,chatId:mem.chatId,status:'ringing',createdAt:t,expiresAt:t+90000,endedAt:null}); saveDB(); const from=userById(req.session.userId); const payload={id:callId,chatId:mem.chatId,from:publicUser(from),toUserId:mem.peerId,createdAt:t,expiresAt:t+90000}; emitToUser(mem.peerId,'call:incoming',payload); await pushToUser(mem.peerId,'Входящий звонок',`${from.username} звонит`,{type:'call',callId,chatId:mem.chatId,url:`/?callId=${callId}&chatId=${mem.chatId}`}); emitToUser(req.session.userId,'call:outgoing',payload); res.json({call:payload}); });
app.get('/api/calls/pending',requireAuth,(req,res)=>{ const t=now(); db.calls.forEach(c=>{if(c.status==='ringing'&&c.expiresAt<t){c.status='missed';c.endedAt=t;}}); saveDB(); res.json({calls:db.calls.filter(c=>c.toUserId===req.session.userId&&c.status==='ringing'&&c.expiresAt>t).sort((a,b)=>b.createdAt-a.createdAt).map(c=>({id:c.id,chatId:c.chatId,from:publicUser(userById(c.fromUserId)),createdAt:c.createdAt,expiresAt:c.expiresAt}))}); });
app.post('/api/calls/:id/action',requireAuth,(req,res)=>{ const call=db.calls.find(c=>c.id===req.params.id); if(!call)return res.status(404).json({error:'not_found'}); if(![call.fromUserId,call.toUserId].includes(req.session.userId)) return res.status(403).json({error:'not_participant'}); const action=req.body.action; if(action==='accept'){ if(req.session.userId!==call.toUserId||call.status!=='ringing')return res.status(400).json({error:'cannot_accept'}); call.status='active'; } else if(action==='reject'){ call.status='rejected'; call.endedAt=now(); } else if(action==='end'){ call.status='ended'; call.endedAt=now(); } else return res.status(400).json({error:'bad_action'}); saveDB(); const ev=action==='accept'?'call:accepted':action==='reject'?'call:rejected':'call:ended'; emitToUser(call.fromUserId,ev,{callId:call.id,chatId:call.chatId,byUserId:req.session.userId}); emitToUser(call.toUserId,ev,{callId:call.id,chatId:call.chatId,byUserId:req.session.userId}); res.json({ok:true}); });

io.on('connection',socket=>{ const sess=socket.request.session; if(!sess?.userId){ socket.emit('auth:required'); return socket.disconnect(true); } const uid=sess.userId; addOnline(uid,socket.id); const u=userById(uid); if(u){u.lastSeenAt=now();saveDB();} socket.emit('socket:ready',{userId:uid}); io.emit('user:presence',{userId:uid,online:true,lastSeenAt:now()}); function other(call){ return uid===call.fromUserId?call.toUserId:call.fromUserId; } ['offer','answer','ice'].forEach(type=>socket.on(`webrtc:${type}`,p=>{ const c=db.calls.find(x=>x.id===p.callId); if(c&&[c.fromUserId,c.toUserId].includes(uid)) emitToUser(other(c),`webrtc:${type}`,{...p,fromUserId:uid}); })); socket.on('disconnect',()=>{ removeOnline(uid,socket.id); const u=userById(uid); if(u){u.lastSeenAt=now();saveDB();} if(!onlineUsers.has(uid)) io.emit('user:presence',{userId:uid,online:false,lastSeenAt:now()}); }); });

server.listen(PORT,()=>console.log(`Buddha Chat v3 running on http://localhost:${PORT}`));
