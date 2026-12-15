require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const session = require('express-session');
const Database = require('better-sqlite3');

const app = express();
const db = new Database(process.env.DB_FILE || path.join(__dirname, 'data.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'viewer', status TEXT NOT NULL DEFAULT 'pending',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, approved_at TEXT
);
CREATE TABLE IF NOT EXISTS approval_tokens (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS quick_portal_access (
 user_id INTEGER PRIMARY KEY, granted_by INTEGER NOT NULL, granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
 FOREIGN KEY(granted_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS temporary_access_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL, expires_at INTEGER NOT NULL, redeemed_at INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by INTEGER NOT NULL,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
`);

const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'ashishkochhar@hotmail.com').trim().toLowerCase();
const OWNER_NAME = process.env.OWNER_NAME || 'Ashish Kochhar';
const SESSION_SECRET = process.env.SESSION_SECRET;
const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.OPENAI_API_KEY;
const ANALYSIS_MODEL = process.env.OPENAI_ANALYSIS_MODEL || 'gpt-6.3-astra';
const QUICK_ANSWER_MODEL = process.env.OPENAI_QUICK_MODEL || 'gpt-6.3-astra';
const quickAnswerHits = new Map();
const ROLES = ['viewer', 'editor', 'enhanced_editor', 'full_access'];
const ROLE_LABELS = { viewer: 'Viewer', editor: 'Editor', enhanced_editor: 'Enhanced Editor', full_access: 'Full Access' };

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error('Set SESSION_SECRET to a random value of at least 32 characters in .env');
  process.exit(1);
}
if (!process.env.OWNER_PASSWORD || process.env.OWNER_PASSWORD.length < 12) {
  console.error('Set OWNER_PASSWORD (at least 12 characters) in .env to bootstrap the owner account.');
  process.exit(1);
}

const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(OWNER_EMAIL);
if (!owner) {
  const hash = bcrypt.hashSync(process.env.OWNER_PASSWORD, 12);
  db.prepare('INSERT INTO users(name,email,password_hash,role,status,approved_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)')
    .run(OWNER_NAME, OWNER_EMAIL, hash, 'owner', 'approved');
} else {
  db.prepare("UPDATE users SET role='owner', status='approved' WHERE email=?").run(OWNER_EMAIL);
}

let mailer = null;
if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.MAIL_FROM) {
  mailer = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}
async function sendMail(to, subject, html) {
  if (!mailer) throw new Error('Email is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM in .env.');
  await mailer.sendMail({ from: process.env.MAIL_FROM, to, subject, html });
}
function escapeHtml(s='') { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

app.set('trust proxy', 1);
app.use(express.json({ limit: '8mb' }));
app.use(session({
  name: 'iassist.sid', secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
function safeUser(row) { return { id: row.id, name: row.name, email: row.email, role: row.role, status: row.status, createdAt: row.created_at }; }
function requireAuth(req, res, next) {
  if (req.session.tempUser) {
    if (req.session.tempUser.expiresAt <= Date.now()) { req.session.destroy(()=>{}); return res.status(401).json({ error: 'Temporary access has expired. Ask Ashish Kochhar for a new code.' }); }
    req.user = { id: null, name: req.session.tempUser.name, email: 'temporary-access@iassist.local', role: req.session.tempUser.role, status: 'approved', created_at: null, isTemporary: true };
    return next();
  }
  if (!req.session.user) return res.status(401).json({ error: 'Please sign in.' });
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.user.id);
  if (!row || row.status !== 'approved') { req.session.destroy(()=>{}); return res.status(401).json({ error: 'Account is not approved.' }); }
  req.user = row; next();
}
function requireOwner(req, res, next) {
  if (!req.user || req.user.email !== OWNER_EMAIL || req.user.role !== 'owner') return res.status(403).json({ error: 'Only the registered owner can perform this action.' });
  next();
}
function requireEditor(req, res, next) {
  if (!['owner','editor','enhanced_editor','full_access'].includes(req.user.role)) return res.status(403).json({ error: 'Your Viewer role is read-only. Ask the owner for editing access.' });
  next();
}
function requireQuickPortal(req, res, next) {
  if (req.user.email === OWNER_EMAIL && req.user.role === 'owner') return next();
  const grant = db.prepare('SELECT user_id FROM quick_portal_access WHERE user_id=?').get(req.user.id);
  if (!grant) return res.status(403).json({ error: 'AK Quick Answer is private. Only the owner can grant access.' });
  next();
}
function requireKey(req, res, next) {
  if (!API_KEY) return res.status(503).json({ error: 'Server is missing OPENAI_API_KEY. Configure it in .env and restart.' });
  next();
}

app.get('/api/health', (req, res) => res.json({ ok: true, aiConfigured: Boolean(API_KEY), emailConfigured: Boolean(mailer), appName: 'iAssist by AK' }));
app.get('/api/auth/me', (req, res) => {
  if (req.session.tempUser) {
    if (req.session.tempUser.expiresAt <= Date.now()) { req.session.destroy(()=>{}); return res.json({ authenticated: false }); }
    return res.json({ authenticated: true, user: { name: req.session.tempUser.name, email: 'temporary-access@iassist.local', role: req.session.tempUser.role, status: 'approved', temporary: true, expiresAt: req.session.tempUser.expiresAt }, isOwner: false, quickAccess: false, temporary: true });
  }
  if (!req.session.user) return res.json({ authenticated: false });
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.user.id);
  if (!row || row.status !== 'approved') return res.json({ authenticated: false });
  const isOwner = row.email === OWNER_EMAIL && row.role === 'owner';
  const quickGrant = isOwner || Boolean(db.prepare('SELECT user_id FROM quick_portal_access WHERE user_id=?').get(row.id));
  res.json({ authenticated: true, user: safeUser(row), isOwner, quickAccess: quickGrant });
});

app.post('/api/auth/signup', async (req, res) => {
  try {
    if (!mailer) return res.status(503).json({ error: 'Registration email delivery is not configured yet. Please contact the owner or configure SMTP before enabling sign-up.' });
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Enter your full name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (password.length < 12) return res.status(400).json({ error: 'Password must contain at least 12 characters.' });
    if (email === OWNER_EMAIL) return res.status(409).json({ error: 'The owner account is provisioned separately. Sign in with the owner credentials.' });
    const exists = db.prepare('SELECT id,status FROM users WHERE email=?').get(email);
    if (exists) return res.status(409).json({ error: exists.status === 'pending' ? 'A registration request for this email is already pending.' : 'This email is already registered.' });
    const hash = await bcrypt.hash(password, 12);
    const result = db.prepare('INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,?,?)').run(name,email,hash,'viewer','pending');
    const userId = Number(result.lastInsertRowid);
    const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const approveUrl = `${base}/?owner=1`;
    const body = `<p>A new user requested access to <b>iAssist by AK</b>.</p><p><b>Name:</b> ${escapeHtml(name)}<br><b>Email:</b> ${escapeHtml(email)}</p><p>Review the request and assign an access level from the owner dashboard:</p><p><a href="${approveUrl}">Review registration request</a></p><p>This link expires in 48 hours. If you did not expect this request, you can ignore this email.</p>`;
    try { await sendMail(OWNER_EMAIL, `iAssist by AK — access request from ${name}`, body); }
    catch (mailErr) { db.prepare('DELETE FROM users WHERE id=?').run(userId); console.error('Approval email failed:', mailErr.message); return res.status(502).json({ error: 'Could not deliver the approval request email. Please try again later.' }); }
    res.status(202).json({ message: 'Registration received. An approval request email has been sent to Ashish Kochhar. You cannot sign in until access is granted.', emailSent: true });
  } catch (err) { res.status(500).json({ error: err.message || 'Could not submit registration.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!row || !(await bcrypt.compare(password, row.password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
  if (row.status !== 'approved') return res.status(403).json({ error: 'Your registration is awaiting owner approval. You will receive an email when access is granted.' });
  req.session.user = { id: row.id };
  const isOwner = row.email === OWNER_EMAIL && row.role === 'owner';
  const quickAccess = isOwner || Boolean(db.prepare('SELECT user_id FROM quick_portal_access WHERE user_id=?').get(row.id));
  res.json({ user: safeUser(row), isOwner, quickAccess });
});
app.post('/api/auth/login-code', (req,res) => {
  const code = String(req.body.code || '').replace(/[^a-zA-Z0-9]/g,'').toUpperCase();
  if (code.length < 8 || code.length > 24) return res.status(400).json({ error: 'Enter the temporary access code supplied by the owner.' });
  const digest = crypto.createHash('sha256').update(code).digest('hex');
  const grant = db.prepare('SELECT * FROM temporary_access_codes WHERE code_hash=? AND redeemed_at IS NULL AND expires_at>?').get(digest, Date.now());
  if (!grant) return res.status(401).json({ error: 'This code is invalid, expired or already used. Request a new code from Ashish Kochhar.' });
  const result = db.prepare('UPDATE temporary_access_codes SET redeemed_at=? WHERE id=? AND redeemed_at IS NULL').run(Date.now(), grant.id);
  if (!result.changes) return res.status(409).json({ error: 'This code has already been redeemed.' });
  const expiresAt = grant.expires_at;
  req.session.cookie.maxAge = Math.max(1000, expiresAt - Date.now());
  req.session.tempUser = { name: 'Temporary Guest', role: grant.role, expiresAt };
  res.json({ user: { name: 'Temporary Guest', email: 'temporary-access@iassist.local', role: grant.role, temporary: true, expiresAt }, isOwner: false, quickAccess: false, temporary: true });
});
app.post('/api/auth/logout', (req,res) => req.session.destroy(()=>res.json({ok:true})));

app.get('/api/owner/pending', requireAuth, requireOwner, (req,res) => {
  const rows = db.prepare("SELECT id,name,email,created_at FROM users WHERE status='pending' ORDER BY created_at").all();
  res.json({ requests: rows });
});
app.post('/api/owner/approve', requireAuth, requireOwner, async (req,res) => {
  try {
    const userId = Number(req.body.userId), role = String(req.body.role || 'viewer');
    if (!ROLES.includes(role)) return res.status(400).json({error:'Invalid access level.'});
    const row = db.prepare("SELECT * FROM users WHERE id=? AND status='pending'").get(userId);
    if (!row) return res.status(404).json({error:'Pending request not found.'});
    db.prepare("UPDATE users SET role=?,status='approved',approved_at=CURRENT_TIMESTAMP WHERE id=?").run(role,userId);
    db.prepare('DELETE FROM approval_tokens WHERE user_id=?').run(userId);
    let emailSent = false;
    try { await sendMail(row.email, 'Your iAssist by AK access has been approved', `<p>Hello ${escapeHtml(row.name)},</p><p>Ashish Kochhar has approved your access to <b>iAssist by AK</b>.</p><p>Your assigned access level is: <b>${escapeHtml(ROLE_LABELS[role])}</b>.</p><p>You can now sign in at <a href="${escapeHtml(process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`)}">iAssist by AK</a>.</p>`); emailSent=true; } catch(e) { console.error('User approval email failed:',e.message); }
    res.json({ok:true,emailSent,role});
  } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/owner/deny', requireAuth, requireOwner, async (req,res) => {
  const id=Number(req.body.userId); const row=db.prepare("SELECT * FROM users WHERE id=? AND status='pending'").get(id);
  if(!row)return res.status(404).json({error:'Pending request not found.'});
  db.prepare('DELETE FROM approval_tokens WHERE user_id=?').run(id);db.prepare('DELETE FROM users WHERE id=?').run(id);
  try{await sendMail(row.email,'iAssist by AK — access request update',`<p>Hello ${escapeHtml(row.name)},</p><p>Your request to access iAssist by AK was not approved at this time. Contact ${escapeHtml(OWNER_EMAIL)} if you have questions.</p>`)}catch(e){console.error(e.message)}
  res.json({ok:true});
});
app.get('/api/owner/users', requireAuth, requireOwner, (req,res)=>{
  const users=db.prepare("SELECT id,name,email,role,status,created_at FROM users WHERE email<>? ORDER BY created_at DESC").all(OWNER_EMAIL);
  res.json({users});
});
app.post('/api/owner/role', requireAuth, requireOwner, (req,res)=>{
  const id=Number(req.body.userId), role=String(req.body.role||'');
  if(!ROLES.includes(role))return res.status(400).json({error:'Invalid role.'});
  const row=db.prepare('SELECT email FROM users WHERE id=?').get(id);
  if(!row||row.email===OWNER_EMAIL)return res.status(403).json({error:'Owner role cannot be changed.'});
  db.prepare('UPDATE users SET role=? WHERE id=? AND status=\'approved\'').run(role,id);res.json({ok:true});
});

app.get('/api/owner/quick-access', requireAuth, requireOwner, (req,res)=>{
  const users=db.prepare(`SELECT u.id,u.name,u.email,CASE WHEN q.user_id IS NULL THEN 0 ELSE 1 END AS has_access
    FROM users u LEFT JOIN quick_portal_access q ON q.user_id=u.id
    WHERE u.email<>? AND u.status='approved' ORDER BY u.name`).all(OWNER_EMAIL);
  res.json({users});
});
app.post('/api/owner/quick-access', requireAuth, requireOwner, (req,res)=>{
  const id=Number(req.body.userId), grant=Boolean(req.body.grant);
  const row=db.prepare("SELECT id,email,status FROM users WHERE id=?").get(id);
  if(!row || row.email===OWNER_EMAIL || row.status!=='approved') return res.status(404).json({error:'Approved non-owner account not found.'});
  if(grant) db.prepare('INSERT OR REPLACE INTO quick_portal_access(user_id,granted_by,granted_at) VALUES(?,?,CURRENT_TIMESTAMP)').run(id,req.user.id);
  else db.prepare('DELETE FROM quick_portal_access WHERE user_id=?').run(id);
  res.json({ok:true,hasAccess:grant});
});

app.get('/api/owner/temporary-codes', requireAuth, requireOwner, (req,res) => {
  const rows = db.prepare('SELECT id,role,expires_at,redeemed_at,created_at FROM temporary_access_codes ORDER BY created_at DESC LIMIT 30').all();
  res.json({ codes: rows.map(x => ({...x, expired: x.expires_at <= Date.now(), status: x.redeemed_at ? 'Redeemed' : (x.expires_at <= Date.now() ? 'Expired' : 'Unused')})) });
});
app.post('/api/owner/temporary-codes', requireAuth, requireOwner, (req,res) => {
  const hours = Number(req.body.hours);
  const role = String(req.body.role || 'viewer');
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) return res.status(400).json({ error: 'Choose a duration from 1 to 168 hours (maximum 7 days).' });
  if (!['viewer','editor'].includes(role)) return res.status(400).json({ error: 'Temporary access can only be Viewer or Editor.' });
  const code = crypto.randomBytes(9).toString('base64url').toUpperCase();
  const expiresAt = Date.now() + hours * 60 * 60 * 1000;
  const digest = crypto.createHash('sha256').update(code).digest('hex');
  db.prepare('INSERT INTO temporary_access_codes(code_hash,role,expires_at,created_by) VALUES(?,?,?,?)').run(digest,role,expiresAt,req.user.id);
  res.status(201).json({ code, role, expiresAt, hours, oneTime: true });
});
app.post('/api/owner/temporary-codes/revoke', requireAuth, requireOwner, (req,res) => {
  const id = Number(req.body.id);
  const result = db.prepare('DELETE FROM temporary_access_codes WHERE id=? AND redeemed_at IS NULL').run(id);
  res.json({ ok: true, revoked: result.changes > 0 });
});

app.post('/api/quick-answer', requireAuth, requireQuickPortal, requireKey, async (req,res)=>{
  try {
    const now=Date.now(), key=String(req.user.id);
    const recent=(quickAnswerHits.get(key)||[]).filter(t=>now-t<60000);
    if(recent.length>=12) return res.status(429).json({error:'Please wait a moment before asking more questions.'});
    recent.push(now); quickAnswerHits.set(key,recent);
    const question=String(req.body.question||'').trim();
    if(question.length<3 || question.length>1200) return res.status(400).json({error:'Question must be between 3 and 1,200 characters.'});
    const response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST', headers:{Authorization:`Bearer ${API_KEY}`,'Content-Type':'application/json'},
      body:JSON.stringify({model:QUICK_ANSWER_MODEL,tools:[{type:'web_search'}],tool_choice:'auto',max_tool_calls:3,
        instructions:'You are AK Quick Answer, a fast research assistant. Answer the spoken question accurately using live web search whenever factual, current, or externally verifiable information would benefit from it. Prioritise primary and authoritative sources. Start with a direct, concise answer suitable to say aloud in 1–3 sentences. Clearly flag uncertainty, conflicting sources, or information that may have changed. Do not invent facts. For medical, legal, or financial matters, give general information and say when an expert is needed. The user wants a nutshell answer, not a long report.',
        input:question})
    });
    const data=await response.json();
    if(!response.ok) return res.status(response.status).json({error:data.error?.message||'Quick research failed.'});
    const messages=(data.output||[]).filter(x=>x.type==='message');
    const answer=messages.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text||'').join('\n').trim() || data.output_text || '';
    const citations=[];
    for(const item of messages) for(const part of (item.content||[])) for(const a of (part.annotations||[])) {
      if(a.type==='url_citation' && a.url && !citations.some(c=>c.url===a.url)) citations.push({title:a.title||a.url,url:a.url});
    }
    if(!answer) return res.status(502).json({error:'The research service returned an empty answer.'});
    res.json({answer,citations,model:QUICK_ANSWER_MODEL});
  } catch(err) { res.status(500).json({error:err.message||'Quick answer failed.'}); }
});

app.post('/api/transcribe', requireAuth, requireEditor, requireKey, upload.single('audio'), async (req,res)=>{
  try {
    if(!req.file)return res.status(400).json({error:'Choose an audio file first.'});
    const form=new FormData();form.append('file',new Blob([req.file.buffer],{type:req.file.mimetype||'application/octet-stream'}),req.file.originalname||'meeting-audio.webm');
    form.append('model','gpt-transcribe');form.append('response_format','json');
    const hints=(req.body.languages||'').split(',').map(x=>x.trim()).filter(Boolean);if(hints.length)form.append('languages',JSON.stringify(hints));
    if(req.body.context)form.append('prompt',String(req.body.context).slice(0,3000));
    const response=await fetch('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:`Bearer ${API_KEY}`},body:form});
    const data=await response.json();if(!response.ok)return res.status(response.status).json({error:data.error?.message||'Transcription failed.'});
    res.json({text:data.text||'',languages:data.languages||[]});
  }catch(err){res.status(500).json({error:err.message||'Transcription failed.'})}
});
app.post('/api/analyse', requireAuth, requireEditor, requireKey, async (req,res)=>{
  try {
    const {transcript,title,participants,meetingDate,language,context}=req.body||{};
    if(!transcript||transcript.trim().length<10)return res.status(400).json({error:'Add a longer transcript before analysis.'});
    const system=`You are a careful professional meeting secretary. Analyse only the supplied transcript. Never invent decisions, names, owners, dates, amounts, deadlines or commitments. Distinguish explicit facts from suggestions and inferences. If a value is absent, use "Not specified" or null. A statement such as "we should" is not automatically an approved decision. Return ONLY valid JSON matching this schema: {"executive_summary":"string","topics":[{"topic":"string","summary":"string","importance":"high|medium|low"}],"key_points":["string"],"decisions":[{"decision":"string","status":"confirmed|proposed|unclear","evidence":"string"}],"actions":[{"task":"string","owner":"string or Not specified","deadline":"string or Not specified","status":"open","evidence":"string"}],"milestones":[{"milestone":"string","date":"string or Not specified","owner":"string or Not specified","dependency":"string"}],"risks":["string"],"open_questions":["string"],"suggested_questions":["string"],"agreements_to_confirm":["string"],"language_notes":"string"}. Preserve dates as spoken; never turn vague dates into exact dates.`;
    const user=`Meeting: ${title||'Untitled'}\nDate: ${meetingDate||'Not specified'}\nParticipants: ${participants||'Not specified'}\nLanguages: ${language||'Auto-detect'}\nContext: ${context||'None'}\nTRANSCRIPT:\n${transcript}`;
    const response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({model:ANALYSIS_MODEL,response_format:{type:'json_object'},messages:[{role:'system',content:system},{role:'user',content:user}]})});
    const data=await response.json();if(!response.ok)return res.status(response.status).json({error:data.error?.message||'Analysis failed.'});
    const content=data.choices?.[0]?.message?.content;if(!content)return res.status(502).json({error:'The AI returned an empty analysis.'});res.json(JSON.parse(content));
  }catch(err){res.status(500).json({error:err.message||'Analysis failed.'})}
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
if (require.main === module) app.listen(PORT,()=>console.log(`iAssist by AK running on port ${PORT}; owner: ${OWNER_EMAIL}`));
module.exports = app;
